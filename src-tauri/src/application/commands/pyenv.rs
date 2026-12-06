//! Commands for DLWAY's managed Python: Python builds, environments, packages, the GPU, running code, and the
//! kernels behind the Studio's code runner. The work is in `domain/pyenv`; see docs/mvs/05-managed-python.md.
//!
//! Long jobs report on the `pyenv-job` event as `{ jobId, stream, text }` (`stream` is stdout, stderr or
//! status) and stop on `pyenv_cancel`.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use serde::Serialize;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Emitter, State};

use crate::domain::pyenv::config::{self, selection_for, Selection};
use crate::domain::pyenv::exec::{py_command, Env};
use crate::domain::pyenv::jupyter::JupyterServer;
use crate::domain::pyenv::kernel::{Event as KernelEvent, Kernels};
use crate::domain::pyenv::ops::{self, CreateSpec, Ctx, Emit, PackageInfo, Status};
use crate::domain::pyenv::parse::{Gpu, Package, PythonBuild};
use crate::domain::pyenv::{discover, Environment};
use crate::domain::studio::dlway_home;
use crate::domain::workspace::trust;

#[derive(Default)]
pub struct PyenvState {
    pub kernels: Arc<Kernels>,
    /// "This computer": the local Jupyter server for the project (docs/native-port/06).
    pub jupyter: tokio::sync::Mutex<Option<JupyterServer>>,
}

fn jobs() -> &'static Mutex<HashMap<String, Arc<AtomicBool>>> {
    static JOBS: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();
    JOBS.get_or_init(|| Mutex::new(HashMap::new()))
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct JobLine<'a> {
    job_id: &'a str,
    stream: &'a str,
    text: &'a str,
}

struct EmitToApp {
    app: AppHandle,
    job_id: String,
}

impl Emit for EmitToApp {
    fn emit(&self, stream: &str, text: &str) {
        let _ = self.app.emit("pyenv-job", JobLine { job_id: &self.job_id, stream, text });
    }
}

/// A job's context; the job can be stopped with `pyenv_cancel(job_id)`.
fn job(app: &AppHandle, job_id: &str) -> (Ctx, JobGuard) {
    let cancel = Arc::new(AtomicBool::new(false));
    jobs().lock().unwrap().insert(job_id.to_string(), cancel.clone());
    (Ctx { home: dlway_home(), emit: Arc::new(EmitToApp { app: app.clone(), job_id: job_id.to_string() }), cancel }, JobGuard(job_id.to_string()))
}

struct JobGuard(String);
impl Drop for JobGuard {
    fn drop(&mut self) {
        jobs().lock().unwrap().remove(&self.0);
    }
}

#[tauri::command]
pub fn pyenv_cancel(job_id: String) {
    if let Some(flag) = jobs().lock().unwrap().get(&job_id) {
        flag.store(true, Ordering::Relaxed);
    }
}

fn root_path(root: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(root);
    if path.is_dir() {
        Ok(path)
    } else {
        Err("Open a folder first: Python belongs to a project.".to_string())
    }
}

/// The environment to work in: the interpreter named, else the project's choice. An interpreter inside an
/// untrusted folder, or the choice an untrusted folder names, is refused (docs/mvs/decisions.md D-15): asking an
/// interpreter for its version already runs it.
fn env_for(root: Option<&str>, python: Option<&str>) -> Result<Env, String> {
    let folder = root.filter(|r| !r.is_empty()).map(Path::new);
    match python.filter(|p| !p.is_empty()) {
        Some(python) => {
            trust::require_interpreter(Path::new(python), folder)?;
            ops::env_for_python(Path::new(python))
        }
        None => {
            let folder = folder.filter(|f| config::read_selection(f).is_some()).ok_or_else(|| "No Python is set up for this project yet. Choose or create an environment first.".to_string())?;
            trust::require(folder)?;
            config::selected_env(folder).ok_or_else(|| "No Python is set up for this project yet. Choose or create an environment first.".to_string())
        }
    }
}

/// The gate for work that runs code for a folder (installs, runs, kernels): the folder must be trusted.
fn require_trusted(root: Option<&str>) -> Result<(), String> {
    match root.filter(|r| !r.is_empty()) {
        Some(root) => trust::require(Path::new(root)),
        None => Ok(()),
    }
}

// ── Status and discovery ────────────────────────────────────────────────────

#[tauri::command]
pub async fn pyenv_status() -> Result<Status, String> {
    tauri::async_runtime::spawn_blocking(|| ops::status(&dlway_home())).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn pyenv_gpu() -> Result<Option<Gpu>, String> {
    tauri::async_runtime::spawn_blocking(crate::domain::pyenv::gpu::info).await.map_err(|e| e.to_string())
}

/// An AMD Radeon GPU's name (for PyTorch's ROCm build), or null. Asked once: the adapters do not change while DLWAY runs.
#[tauri::command]
pub async fn pyenv_amd_gpu() -> Result<Option<String>, String> {
    static AMD: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
    if let Some(known) = AMD.get() {
        return Ok(known.clone());
    }
    let found = tauri::async_runtime::spawn_blocking(crate::domain::pyenv::gpu::amd).await.map_err(|e| e.to_string())?;
    Ok(AMD.get_or_init(|| found).clone())
}

#[tauri::command]
pub async fn pyenv_env_list(root: Option<String>) -> Result<Vec<Environment>, String> {
    // The environments inside an untrusted folder are not listed: listing one starts its interpreter.
    let root = root.filter(|r| !r.is_empty() && trust::is_trusted(Path::new(r)));
    tauri::async_runtime::spawn_blocking(move || discover::discover(root.as_deref().map(Path::new), &dlway_home())).await.map_err(|e| e.to_string())
}

/// The project's selected environment, or null.
#[tauri::command]
pub async fn pyenv_env_current(root: String) -> Result<Option<Environment>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = PathBuf::from(root);
        if !trust::is_trusted(&root) {
            // Shown, not started: the version is left empty until the folder is trusted.
            return config::selected_env(&root).map(|env| Environment {
                id: env.python.to_string_lossy().into_owned(),
                kind: env.kind,
                name: env.prefix.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
                prefix: env.prefix.to_string_lossy().into_owned(),
                python: env.python.to_string_lossy().into_owned(),
                version: String::new(),
                managed: false,
                in_project: env.prefix.starts_with(&root),
            });
        }
        config::selected_env(&root).map(|env| {
            let found = discover::discover(Some(&root), &dlway_home());
            found.into_iter().find(|e| Path::new(&e.python) == env.python).unwrap_or(Environment {
                id: env.python.to_string_lossy().into_owned(),
                kind: env.kind,
                name: env.prefix.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
                prefix: env.prefix.to_string_lossy().into_owned(),
                python: env.python.to_string_lossy().into_owned(),
                version: discover::probe_version(&env.python).unwrap_or_default(),
                managed: false,
                in_project: env.prefix.starts_with(&root),
            })
        })
    })
    .await
    .map_err(|e| e.to_string())
}

// ── Python builds and environments ──────────────────────────────────────────

#[tauri::command]
pub async fn pyenv_python_available(app: AppHandle, job_id: String) -> Result<Vec<PythonBuild>, String> {
    let (ctx, _guard) = job(&app, &job_id);
    ops::python_available(&ctx).await
}

#[tauri::command]
pub async fn pyenv_python_install(app: AppHandle, job_id: String, version: String) -> Result<(), String> {
    let (ctx, _guard) = job(&app, &job_id);
    ops::python_install(&ctx, &version).await
}

#[tauri::command]
pub async fn pyenv_env_create(app: AppHandle, job_id: String, spec: CreateSpec) -> Result<Environment, String> {
    trust::require(&spec.root)?;
    let (ctx, _guard) = job(&app, &job_id);
    ops::create_env(&ctx, &spec).await
}

/// Makes an interpreter (found by `pyenv_env_list`, or browsed to) the project's Python.
#[tauri::command]
pub async fn pyenv_env_select(root: String, python: String) -> Result<Environment, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = root_path(&root)?;
        trust::require_interpreter(Path::new(&python), Some(&root))?;
        let env = ops::env_for_python(Path::new(&python))?;
        let version = discover::probe_version(&env.python);
        config::write_selection(&root, &selection_for(&root, env.kind, &env.prefix, &env.python, version.clone()))?;
        Ok(Environment {
            id: env.python.to_string_lossy().into_owned(),
            kind: env.kind,
            name: env.prefix.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
            prefix: env.prefix.to_string_lossy().into_owned(),
            python: env.python.to_string_lossy().into_owned(),
            version: version.unwrap_or_default(),
            managed: env.prefix.join(discover::MANAGED_MARKER).is_file(),
            in_project: env.prefix.starts_with(&root),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn pyenv_env_clear(root: String) -> Result<(), String> {
    config::clear_selection(&root_path(&root)?)
}

#[tauri::command]
pub async fn pyenv_env_remove(root: Option<String>, prefix: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || ops::remove_env(root.as_deref().map(Path::new), &dlway_home(), Path::new(&prefix))).await.map_err(|e| e.to_string())?
}

/// What the project's selection file says, for the UI to show before the environment is checked.
#[tauri::command]
pub fn pyenv_selection(root: String) -> Option<Selection> {
    config::read_selection(Path::new(&root))
}

// ── Packages ────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn pyenv_packages(app: AppHandle, root: Option<String>, python: Option<String>) -> Result<Vec<Package>, String> {
    let env = env_for(root.as_deref(), python.as_deref())?;
    let (ctx, _guard) = job(&app, "pyenv-packages");
    ops::list_packages(&ctx, &env).await
}

#[tauri::command]
pub async fn pyenv_outdated(app: AppHandle, job_id: String, root: Option<String>, python: Option<String>) -> Result<Vec<Package>, String> {
    let env = env_for(root.as_deref(), python.as_deref())?;
    let (ctx, _guard) = job(&app, &job_id);
    ops::outdated_packages(&ctx, &env).await
}

#[tauri::command]
pub async fn pyenv_install(app: AppHandle, job_id: String, root: Option<String>, python: Option<String>, specs: Vec<String>, index_url: Option<String>) -> Result<(), String> {
    require_trusted(root.as_deref())?;
    let env = env_for(root.as_deref(), python.as_deref())?;
    let (ctx, _guard) = job(&app, &job_id);
    ops::install_packages(&ctx, &env, &specs, index_url.as_deref()).await
}

#[tauri::command]
pub async fn pyenv_uninstall(app: AppHandle, job_id: String, root: Option<String>, python: Option<String>, names: Vec<String>) -> Result<(), String> {
    require_trusted(root.as_deref())?;
    let env = env_for(root.as_deref(), python.as_deref())?;
    let (ctx, _guard) = job(&app, &job_id);
    ops::uninstall_packages(&ctx, &env, &names).await
}

#[tauri::command]
pub async fn pyenv_install_requirements(app: AppHandle, job_id: String, root: Option<String>, python: Option<String>, file: String) -> Result<(), String> {
    require_trusted(root.as_deref())?;
    let env = env_for(root.as_deref(), python.as_deref())?;
    let (ctx, _guard) = job(&app, &job_id);
    ops::install_requirements(&ctx, &env, Path::new(&file)).await
}

/// Installs PyTorch: `auto` (the GPU build when an NVIDIA GPU is found), `cuda`, `cpu` or `rocm` (an AMD GPU). Returns
/// whether GPU wheels were used.
#[tauri::command]
pub async fn pyenv_install_torch(app: AppHandle, job_id: String, root: Option<String>, python: Option<String>, mode: String) -> Result<bool, String> {
    if !matches!(mode.as_str(), "auto" | "cuda" | "cpu" | "rocm") {
        return Err("PyTorch must be auto, cuda, cpu or rocm.".to_string());
    }
    require_trusted(root.as_deref())?;
    let env = env_for(root.as_deref(), python.as_deref())?;
    let (ctx, _guard) = job(&app, &job_id);
    ops::install_torch(&ctx, &env, &mode).await
}

#[tauri::command]
pub async fn pyenv_package_info(name: String) -> Result<PackageInfo, String> {
    ops::package_info(&name).await
}

// ── Running Python ──────────────────────────────────────────────────────────

/// Runs `python <args>` (a file, `-m module`, `-c code`) in the project's environment and streams its output.
/// Returns the exit code.
#[tauri::command]
pub async fn pyenv_run(app: AppHandle, job_id: String, root: String, python: Option<String>, args: Vec<String>, cwd: Option<String>) -> Result<Option<i32>, String> {
    let project = root_path(&root)?;
    trust::require(&project)?;
    let env = env_for(Some(&root), python.as_deref())?;
    let (ctx, _guard) = job(&app, &job_id);
    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let mut command = py_command(&env, "python", &arg_refs, &ctx.home);
    command.current_dir(cwd.map(PathBuf::from).filter(|c| c.is_dir()).unwrap_or(project)).env("PYTHONUNBUFFERED", "1");
    Ok(ops::run(&ctx, command, true).await?.code)
}

// ── Kernels for the Studio ──────────────────────────────────────────────────

/// Starts a Python kernel for a Studio page. Every message it sends arrives on `events` as `{"type":...}` JSON;
/// lines it writes to its error output as `{"type":"log","text":...}`; and `{"type":"exit","code":n}` when it ends.
#[tauri::command]
pub async fn kernel_start(state: State<'_, PyenvState>, root: String, python: Option<String>, kernel_id: String, events: Channel<InvokeResponseBody>) -> Result<(), String> {
    let project = root_path(&root)?;
    trust::require(&project)?;
    let env = env_for(Some(&root), python.as_deref())?;
    let kernels = state.kernels.clone();
    let id = kernel_id.clone();
    let sender = events.clone();
    kernels.clone().start(&kernel_id, &env, &dlway_home(), &project, move |event| {
        let json = match event {
            KernelEvent::Message(line) => line,
            KernelEvent::Log(text) => serde_json::json!({ "type": "log", "text": text }).to_string(),
            KernelEvent::Exit(code) => serde_json::json!({ "type": "exit", "code": code }).to_string(),
        };
        // The page is gone (a reload): nothing is listening, so stop the process.
        if sender.send(InvokeResponseBody::Json(json)).is_err() {
            kernels.stop(&id);
        }
    })
}

#[tauri::command]
pub fn kernel_send(state: State<'_, PyenvState>, kernel_id: String, line: String) -> Result<(), String> {
    state.kernels.send(&kernel_id, &line)
}

#[tauri::command]
pub fn kernel_stop(state: State<'_, PyenvState>, kernel_id: String) {
    state.kernels.stop(&kernel_id);
}

// ── "This computer" for the Studio's Jupyter client ─────────────────────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JupyterInfo {
    /// `http://127.0.0.1:<port>`.
    pub url: String,
    /// Random per start; kept in memory only.
    pub token: String,
    pub python: String,
    /// "Python 3.12.4 (.venv)", for the Studio to show.
    pub display_name: String,
}

/// Starts (or returns the running) local Jupyter server for the project's Python: the Studio connects to it as
/// "This computer" (docs/native-port/06). Fails when the folder is untrusted or has no Python set up.
#[tauri::command]
pub async fn jupyter_start(state: State<'_, PyenvState>, root: String, python: Option<String>) -> Result<JupyterInfo, String> {
    let project = root_path(&root)?;
    trust::require(&project)?;
    let env = env_for(Some(&root), python.as_deref())?;
    let mut slot = state.jupyter.lock().await;
    if let Some(server) = slot.as_ref() {
        if server.root == project && server.python == env.python {
            return Ok(JupyterInfo { url: server.url(), token: server.token.clone(), python: env.python.display().to_string(), display_name: display_name(&env) });
        }
    }
    if let Some(old) = slot.take() {
        old.stop();
    }
    let name = display_name(&env);
    let server = JupyterServer::start(&project, &env, &dlway_home(), &name).await?;
    let info = JupyterInfo { url: server.url(), token: server.token.clone(), python: env.python.display().to_string(), display_name: name };
    *slot = Some(server);
    Ok(info)
}

/// Stops the local Jupyter server and its kernels (project closed or switched).
#[tauri::command]
pub async fn jupyter_stop(state: State<'_, PyenvState>) -> Result<(), String> {
    if let Some(server) = state.jupyter.lock().await.take() {
        server.stop();
    }
    Ok(())
}

fn display_name(env: &Env) -> String {
    let version = discover::probe_version(&env.python).unwrap_or_default();
    let name = env.prefix.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    match (version.is_empty(), name.is_empty()) {
        (false, false) => format!("Python {version} ({name})"),
        (false, true) => format!("Python {version}"),
        _ => "Python".to_string(),
    }
}

// ── Hardware acceleration (docs/native-port/12) ─────────────────────────────

use crate::domain::pyenv::accel::{self, Acceleration, AccelStatus};

#[tauri::command]
pub fn accel_get() -> Acceleration {
    accel::read_choice(&dlway_home())
}

#[tauri::command]
pub fn accel_set(choice: Acceleration) -> Result<(), String> {
    accel::write_choice(&dlway_home(), choice)
}

/// The choice, the GPU found, and what the project's PyTorch can use (only asked in a trusted folder).
#[tauri::command]
pub async fn accel_status(root: Option<String>) -> Result<AccelStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let gpu = crate::domain::pyenv::gpu::info();
        let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1);
        let probe = root
            .filter(|r| !r.is_empty() && trust::is_trusted(Path::new(r)))
            .and_then(|r| config::selected_env(Path::new(&r)).map(|env| (r, env)))
            .and_then(|(r, env)| {
                let output = crate::infrastructure::process_ext::hidden_command(&env.python).args(["-c", accel::TORCH_PROBE]).current_dir(&r).output().ok()?;
                accel::parse_probe(&String::from_utf8_lossy(&output.stdout))
            });
        accel::status(accel::read_choice(&dlway_home()), gpu, probe, threads)
    })
    .await
    .map_err(|e| e.to_string())
}
