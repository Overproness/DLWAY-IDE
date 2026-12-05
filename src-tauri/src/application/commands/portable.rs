//! Portable DLWAY projects: the Desktop's side of "Open in Desktop" / "Scale to GPU" (M3, contract D-1 to D-7).
//!
//! The logic is in `domain::portable` (pure and tested on its own). This file is the commands the page calls and the two things that need the app: the process that trains and the
//! `dlway://` link that arrives from the web Studio.
//!
//! What this side never does (D-7): it writes inside the run folders it makes, and it updates `dlway.json` only to record a finished run. It never touches `graph.json`, `ir.json`,
//! `model.py`, the dataset files or the runner, which belong to the web Studio.

use crate::domain::portable::{self, DeepLink, PreparedRun, ProjectInfo, RegistryEntry, RunInfo};
use crate::ide_shell;
use crate::infrastructure::process_ext::{hidden_command, TokioCommandExtHidden};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use tauri::{AppHandle, Emitter, Manager};

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn registry_file() -> PathBuf {
    ide_shell::dlway_home().join("portable-projects.json")
}

fn project_root(path: &str) -> Result<PathBuf, String> {
    let root = PathBuf::from(path);
    if !root.is_dir() {
        return Err(format!("{path} is not a folder."));
    }
    Ok(root)
}

// ── D-1, D-2 ───────────────────────────────────────────────────────────────────────────────────

/// Opens a project folder: checks it (D-1) and remembers where it is (D-2).
#[tauri::command]
pub fn portable_open(path: String) -> Result<ProjectInfo, String> {
    let project = portable::read_project(&project_root(&path)?)?;
    portable::registry::remember(&registry_file(), &project, now_ms())?;
    Ok(project)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RememberedProject {
    pub id: String,
    pub path: String,
    pub name: String,
    pub last_opened: i64,
}

/// A folder picker that only picks: unlike `open_folder` it does not make the folder the IDE's workspace.
#[tauri::command]
pub async fn portable_pick_folder(app: AppHandle) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::{DialogExt, FilePath};
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog().file().set_title("Choose a DLWAY project folder (the one that holds dlway.json)").pick_folder(move |folder| {
        let _ = tx.send(folder);
    });
    let picked = rx.await.map_err(|e| e.to_string())?;
    Ok(picked.and_then(|folder| match folder {
        FilePath::Path(path) => Some(path.display().to_string()),
        _ => None,
    }))
}

/// Opens a `.dlway-project.zip`: unpacks it next to itself (D-1) and opens the folder it made.
#[tauri::command]
pub fn portable_open_zip(path: String) -> Result<ProjectInfo, String> {
    let zip = PathBuf::from(&path);
    if !zip.is_file() {
        return Err(format!("{path} is not a file."));
    }
    let folder = portable::extract_project_zip(&zip)?;
    portable_open(folder.display().to_string())
}

/// A file picker for a project zip.
#[tauri::command]
pub async fn portable_pick_zip(app: AppHandle) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::{DialogExt, FilePath};
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog().file().set_title("Choose a project zip downloaded from the web Studio").add_filter("DLWAY project", &["zip"]).pick_file(move |file| {
        let _ = tx.send(file);
    });
    let picked = rx.await.map_err(|e| e.to_string())?;
    Ok(picked.and_then(|file| match file {
        FilePath::Path(path) => Some(path.display().to_string()),
        _ => None,
    }))
}

#[tauri::command]
pub fn portable_registry_list() -> Vec<RememberedProject> {
    portable::registry::list(&registry_file())
        .into_iter()
        .map(|(id, RegistryEntry { path, name, last_opened })| RememberedProject { id, path, name, last_opened })
        .collect()
}

/// The folder a project id is at, when the registry knows and the folder is still that project; otherwise null and the page asks for the folder.
#[tauri::command]
pub fn portable_resolve(project_id: String) -> Option<String> {
    portable::registry::lookup(&registry_file(), &project_id).map(|p| p.display().to_string())
}

#[tauri::command]
pub fn portable_forget(project_id: String) -> Result<(), String> {
    portable::registry::forget(&registry_file(), &project_id)
}

// ── D-3 ────────────────────────────────────────────────────────────────────────────────────────

static PENDING_LINK: LazyLock<Mutex<Option<String>>> = LazyLock::new(|| Mutex::new(None));

/// A `dlway://` link has arrived (the app was started by it, or a second launch handed it over). The page may not be listening yet, so the link is kept until it asks.
pub fn handle_link(app: &AppHandle, url: &str) {
    if portable::parse_deep_link(url).is_err() {
        tracing::warn!("ignored a link DLWAY does not understand");
        return;
    }
    if let Ok(mut pending) = PENDING_LINK.lock() {
        *pending = Some(url.to_string());
    }
    let _ = app.emit("portable-link", url);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// A `dlway://` link made inside the app (the Studio's "Train on GPU"), handled as if the operating system had delivered it.
#[tauri::command]
pub fn portable_deliver_link(app: AppHandle, url: String) -> Result<(), String> {
    portable::parse_deep_link(&url)?;
    handle_link(&app, &url);
    Ok(())
}

/// Whether a link is waiting, without taking it: the shell opens the panel for it, and the panel takes it.
#[tauri::command]
pub fn portable_peek_link() -> bool {
    PENDING_LINK.lock().map(|pending| pending.is_some()).unwrap_or(false)
}

/// The link that opened the app, once. The page calls this when it starts and again when it hears `portable-link`.
#[tauri::command]
pub fn portable_take_link() -> Option<String> {
    PENDING_LINK.lock().ok().and_then(|mut pending| pending.take())
}

#[tauri::command]
pub fn portable_parse_link(url: String) -> Result<DeepLink, String> {
    portable::parse_deep_link(&url)
}

/// The address that opens a project in the web Studio (D-6, "Open in Web Studio"). The Studio asks for the folder when it does not hold its handle.
#[tauri::command]
pub fn portable_web_url(project_id: String, base: Option<String>) -> Result<String, String> {
    if !portable::is_safe_id(&project_id) {
        return Err("That project id is not safe to use.".to_string());
    }
    let base = base.unwrap_or_else(|| "https://dlway.app".to_string());
    let parsed = url::Url::parse(&base).map_err(|_| "That is not an address.".to_string())?;
    if !matches!(parsed.scheme(), "https" | "http") {
        return Err("The Studio's address must start with https://".to_string());
    }
    Ok(format!("{}/studio?openProject={project_id}", base.trim_end_matches('/')))
}

// ── D-6 ────────────────────────────────────────────────────────────────────────────────────────

#[tauri::command]
pub fn portable_runs(path: String) -> Result<Vec<RunInfo>, String> {
    Ok(portable::scan_runs(&project_root(&path)?, now_ms()))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EventsChunk {
    pub events: Vec<Value>,
    pub offset: u64,
}

/// The lines added to a run's event log since `offset` (0 the first time).
#[tauri::command]
pub fn portable_events(path: String, run_id: String, offset: u64) -> Result<EventsChunk, String> {
    if !portable::is_safe_id(&run_id) {
        return Err("That run id is not safe to use.".to_string());
    }
    let file = portable::inside(&project_root(&path)?, &format!("dlway/runs/{run_id}/events.jsonl"))?;
    let (events, offset) = portable::tail_events(&file, offset)?;
    Ok(EventsChunk { events, offset })
}

// ── D-4: the environment ───────────────────────────────────────────────────────────────────────

/// The Python to run the runner with: the one the person chose, the project's selected environment, `DLWAY_PYTHON`, a `.venv` in the project, then the one on the path.
fn python_for(root: &Path, chosen: Option<&str>) -> Result<String, String> {
    // Everything that asks for a Python here runs the project's own files (the runner, its requirements, a probe
    // started in the folder), so the folder must be trusted (docs/native-port/13 step 2).
    crate::domain::workspace::trust::require(root)?;
    project_python(root, chosen)
}

/// The Python that trains a project: the one chosen, the project's environment, `DLWAY_PYTHON`, a `.venv`/`venv` in the
/// folder, or one on PATH. Asks nothing about trust: `python_for` does for the app; the command line is the person's
/// own act on a folder they named (`application/portable_cli.rs`).
pub fn project_python(root: &Path, chosen: Option<&str>) -> Result<String, String> {
    if let Some(chosen) = chosen.filter(|c| !c.trim().is_empty()) {
        return Ok(chosen.to_string());
    }
    // The project's own choice (DLWAY: Manage Python) comes before anything the machine happens to have.
    if let Some(env) = crate::domain::pyenv::config::selected_env(root) {
        return Ok(env.python.display().to_string());
    }
    if let Ok(env) = std::env::var("DLWAY_PYTHON") {
        if !env.trim().is_empty() {
            return Ok(env);
        }
    }
    for relative in [".venv/Scripts/python.exe", ".venv/bin/python", "venv/Scripts/python.exe", "venv/bin/python"] {
        let candidate = root.join(relative);
        if candidate.is_file() {
            return Ok(candidate.display().to_string());
        }
    }
    crate::application::commands::pytorch::resolve_python().ok_or_else(|| "Python was not found. Install Python 3.10 or newer, or choose one.".to_string())
}

const ENV_PROBE: &str = r#"
import importlib, json, sys
out = {"python": sys.executable, "version": "%d.%d.%d" % sys.version_info[:3], "packages": {}}
for name in ["numpy", "pandas", "pyarrow", "safetensors", "torch"]:
    try:
        module = importlib.import_module(name)
        out["packages"][name] = getattr(module, "__version__", "?")
    except Exception:
        out["packages"][name] = None
try:
    import torch
    out["torch"] = {"version": torch.__version__, "cudaBuild": torch.version.cuda, "cudaAvailable": bool(torch.cuda.is_available())}
    if torch.cuda.is_available():
        p = torch.cuda.get_device_properties(0)
        out["device"] = {"name": p.name, "memoryBytes": int(p.total_memory), "capability": "%d.%d" % (p.major, p.minor)}
    mps = getattr(torch.backends, "mps", None)
    out["mps"] = bool(mps and mps.is_available())
except Exception:
    pass
print(json.dumps(out))
"#;

/// What the runner will find: the Python, the packages it needs, and the device a run would use. `recommend` says what to do next in a word the page turns into a sentence:
/// `ready`, `install-requirements`, `install-cuda-torch` (a graphics card is there and torch cannot use it) or `cpu-only`.
#[tauri::command]
pub async fn portable_env_check(path: String, python: Option<String>) -> Result<Value, String> {
    let root = project_root(&path)?;
    let python = python_for(&root, python.as_deref())?;
    tokio::task::spawn_blocking(move || {
        let output = hidden_command(&python).args(["-c", ENV_PROBE]).current_dir(&root).output().map_err(|e| format!("Could not start {python}: {e}"))?;
        if !output.status.success() {
            return Err(format!("{python} failed: {}", String::from_utf8_lossy(&output.stderr).trim()));
        }
        let mut report: Value = serde_json::from_str(String::from_utf8_lossy(&output.stdout).trim()).map_err(|e| format!("Could not read what {python} said: {e}"))?;
        let packages = report["packages"].as_object().cloned().unwrap_or_default();
        let missing: Vec<String> = packages.iter().filter(|(_, v)| v.is_null()).map(|(k, _)| k.clone()).collect();
        let cuda = report.pointer("/torch/cudaAvailable").and_then(Value::as_bool).unwrap_or(false);
        let nvidia = nvidia_gpu_name();
        let recommend = if !missing.is_empty() {
            "install-requirements"
        } else if cuda || report["mps"].as_bool().unwrap_or(false) {
            "ready"
        } else if nvidia.is_some() {
            "install-cuda-torch"
        } else {
            "cpu-only"
        };
        report["missing"] = json!(missing);
        report["nvidiaGpu"] = json!(nvidia);
        report["recommend"] = json!(recommend);
        report["pythonPath"] = json!(python);
        Ok(report)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn nvidia_gpu_name() -> Option<String> {
    let out = hidden_command("nvidia-smi").args(["--query-gpu=name", "--format=csv,noheader"]).output().ok().filter(|o| o.status.success())?;
    String::from_utf8_lossy(&out.stdout).lines().next().map(|l| l.trim().to_string()).filter(|l| !l.is_empty())
}

/// `pip install -r` the design's requirements (torch is a range, so a torch that is already there is kept).
#[tauri::command]
pub async fn portable_env_install(path: String, design_id: Option<String>, python: Option<String>) -> Result<Value, String> {
    let root = project_root(&path)?;
    let python = python_for(&root, python.as_deref())?;
    let index = portable::read_index(&root)?;
    let design = index["designs"]
        .as_array()
        .and_then(|designs| designs.iter().find(|d| design_id.as_deref().map(|id| d["id"] == id).unwrap_or(true)))
        .ok_or("The project has no design.")?
        .clone();
    let design_path = design["path"].as_str().unwrap_or_default().to_string();
    let requirements = portable::inside(&root, &format!("{design_path}/pytorch/requirements.txt"))?;
    if !requirements.is_file() {
        return Err("This design has no requirements.txt.".to_string());
    }
    tokio::task::spawn_blocking(move || {
        let output = hidden_command(&python).args(["-m", "pip", "install", "-r"]).arg(&requirements).output().map_err(|e| format!("pip failed to start: {e}"))?;
        let stdout = String::from_utf8_lossy(&output.stdout).to_string();
        let stderr = String::from_utf8_lossy(&output.stderr).to_string();
        if !output.status.success() {
            return Err(format!("{stdout}\n{stderr}"));
        }
        Ok(json!({ "ok": true, "stdout": stdout, "stderr": stderr }))
    })
    .await
    .map_err(|e| e.to_string())?
}

// ── D-5: the run ───────────────────────────────────────────────────────────────────────────────

static RUNNING: LazyLock<Mutex<HashMap<String, u32>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

fn running_key(root: &Path, run_id: &str) -> String {
    format!("{}::{run_id}", root.display())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartedRun {
    pub run: PreparedRun,
    pub pid: u32,
    pub device: String,
    pub command: String,
}

/// Starts `runner/train.py` for a run: the one the web Studio prepared (`run_id`), or a new one made from the design's last config. The process writes `events.jsonl` and, when it ends, `run.json`;
/// this side then records the run in `dlway.json` and tells the page (`portable-run-exit`). `resume` continues a stopped or incomplete run from its checkpoint.
#[tauri::command]
pub async fn portable_run_start(app: AppHandle, path: String, design_id: Option<String>, run_id: Option<String>, device: String, resume: bool, python: Option<String>) -> Result<StartedRun, String> {
    if !matches!(device.as_str(), "auto" | "cuda" | "cpu" | "mps") {
        return Err("The device must be auto, cuda, cpu or mps.".to_string());
    }
    let root = project_root(&path)?;
    let python = python_for(&root, python.as_deref())?;
    // "CPU only" in Settings → Hardware acceleration wins over what the page asked for (docs/native-port/12).
    let device = if crate::domain::pyenv::accel::read_choice(&crate::domain::studio::dlway_home()) == crate::domain::pyenv::accel::Acceleration::CpuOnly { "cpu".to_string() } else { device };
    // a start that names a run uses the one the web Studio prepared (and says why when it cannot be started); a start without a name makes a new one
    let existing = if resume { None } else { run_id.as_deref() };
    let prepared = if resume {
        let id = run_id.as_deref().ok_or("A resume needs the run to resume.")?;
        if !portable::is_safe_id(id) || !root.join("dlway/runs").join(id).join("checkpoint.pt").is_file() {
            return Err("That run has no checkpoint to resume from.".to_string());
        }
        let index = portable::read_index(&root)?;
        let design = index["designs"].as_array().and_then(|d| d.iter().find(|d| design_id.as_deref().map(|want| d["id"] == want).unwrap_or(true))).ok_or("The project has no design.")?;
        let design_path = design["path"].as_str().unwrap_or_default();
        PreparedRun { run_id: id.to_string(), design_slug: design["slug"].as_str().unwrap_or_default().to_string(), run_path: format!("dlway/runs/{id}"), train_script: format!("{design_path}/pytorch/runner/train.py"), reused: true }
    } else {
        portable::prepare_run(&root, design_id.as_deref(), existing, now_ms())?
    };
    let key = running_key(&root, &prepared.run_id);
    if RUNNING.lock().map(|running| running.contains_key(&key)).unwrap_or(false) {
        return Err("That run is already running.".to_string());
    }

    let run_dir = root.join("dlway").join("runs").join(&prepared.run_id);
    let log = std::fs::OpenOptions::new().create(true).append(true).open(run_dir.join("desktop.log")).map_err(|e| format!("Could not open the run's log: {e}"))?;
    let log_err = log.try_clone().map_err(|e| e.to_string())?;

    let mut args = vec![prepared.train_script.clone(), "--run".to_string(), prepared.run_path.clone(), "--device".to_string(), device.clone()];
    if resume {
        args.push("--resume".to_string());
    }
    let mut command = tokio::process::Command::new(&python);
    command.args(&args).current_dir(&root).env("PYTHONUNBUFFERED", "1").env("PYTHONIOENCODING", "utf-8");
    command.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::from(log)).stderr(std::process::Stdio::from(log_err));
    command.hidden_sidecar();
    command.kill_on_drop(false);
    let mut child = command.spawn().map_err(|e| format!("Could not start {python}: {e}"))?;
    let pid = child.id().unwrap_or(0);
    if let Ok(mut running) = RUNNING.lock() {
        running.insert(key.clone(), pid);
    }

    let (root_for_task, run_id_for_task) = (root.clone(), prepared.run_id.clone());
    let task_app = app.clone();
    tokio::spawn(async move {
        let code = child.wait().await.ok().and_then(|status| status.code());
        if let Ok(mut running) = RUNNING.lock() {
            running.remove(&running_key(&root_for_task, &run_id_for_task));
        }
        let recorded = portable::record_run(&root_for_task, &run_id_for_task, now_ms()).unwrap_or(false);
        let _ = task_app.emit("portable-run-exit", json!({ "path": root_for_task.display().to_string(), "runId": run_id_for_task, "exitCode": code, "recorded": recorded }));
    });

    let command_line = format!("{python} {}", args.join(" "));
    Ok(StartedRun { run: prepared, pid, device, command: command_line })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DebugRun {
    pub run: PreparedRun,
    /// What `train.py` is given: `--run <folder> --device <device>`.
    pub args: Vec<String>,
}

/// Prepares a run without starting it, for the IDE's debugger to start `train.py` with these arguments (Model
/// Builder's "Debug the next run in the IDE", docs/native-port/16 step 4). The device follows Settings → Hardware
/// acceleration as `portable_run_start`'s does; `portable_run_record` records the run when it has ended.
#[tauri::command]
pub fn portable_run_prepare(path: String, design_id: Option<String>, run_id: Option<String>) -> Result<DebugRun, String> {
    let root = project_root(&path)?;
    let cpu_only = crate::domain::pyenv::accel::read_choice(&crate::domain::studio::dlway_home()) == crate::domain::pyenv::accel::Acceleration::CpuOnly;
    let prepared = portable::prepare_run(&root, design_id.as_deref(), run_id.as_deref(), now_ms())?;
    let args = vec!["--run".to_string(), prepared.run_path.clone(), "--device".to_string(), if cpu_only { "cpu" } else { "auto" }.to_string()];
    Ok(DebugRun { run: prepared, args })
}

/// Measures the GPU memory a prepared run's design takes at several batch sizes (`runner/probe_memory.py`), for Model
/// Builder's "Measure GPU memory" (docs/native-port/16 step 4, the user's VRAM check). The run is prepared for the probe
/// only and never trained: its folder is removed afterwards when it holds nothing but what preparing it wrote.
#[tauri::command]
pub async fn portable_probe_memory(path: String, design_id: Option<String>, run_id: String, sizes: Option<Vec<u32>>) -> Result<Value, String> {
    if !portable::is_safe_id(&run_id) {
        return Err("That run id is not safe to use.".to_string());
    }
    let root = project_root(&path)?;
    let python = python_for(&root, None)?;
    let prepared = portable::prepare_run(&root, design_id.as_deref(), Some(&run_id), now_ms())?;
    let probe = prepared.train_script.replace("train.py", "probe_memory.py");
    if !root.join(&probe).is_file() {
        return Err("This project's runner has no memory probe yet: train once with this version of DLWAY to update it.".to_string());
    }
    let cpu_only = crate::domain::pyenv::accel::read_choice(&crate::domain::studio::dlway_home()) == crate::domain::pyenv::accel::Acceleration::CpuOnly;
    let mut args = vec![probe, "--run".to_string(), prepared.run_path.clone(), "--device".to_string(), if cpu_only { "cpu" } else { "auto" }.to_string()];
    if let Some(sizes) = sizes.filter(|s| !s.is_empty()) {
        args.push("--sizes".to_string());
        args.push(sizes.iter().map(|s| s.to_string()).collect::<Vec<_>>().join(","));
    }
    let mut command = tokio::process::Command::new(&python);
    command.args(&args).current_dir(&root).env("PYTHONUNBUFFERED", "1").env("PYTHONIOENCODING", "utf-8");
    command.stdin(std::process::Stdio::null());
    command.hidden_sidecar();
    command.kill_on_drop(true);
    let output = tokio::time::timeout(std::time::Duration::from_secs(600), command.output())
        .await
        .map_err(|_| "The memory probe took more than ten minutes and was stopped.".to_string())?
        .map_err(|e| format!("Could not start {python}: {e}"))?;
    // Preparing the run wrote its config only; a probe never starts it, so nothing else should be there.
    let run_dir = root.join("dlway").join("runs").join(&prepared.run_id);
    let only_config = std::fs::read_dir(&run_dir).map(|entries| entries.flatten().all(|e| e.file_name() == "config.json")).unwrap_or(false);
    if only_config {
        let _ = std::fs::remove_dir_all(&run_dir);
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let last = stdout.lines().rev().find(|line| line.trim_start().starts_with('{'));
    match (output.status.success(), last) {
        (true, Some(line)) => serde_json::from_str(line).map_err(|e| format!("The memory probe's answer could not be read: {e}")),
        _ => {
            let stderr = String::from_utf8_lossy(&output.stderr);
            let reason = stderr.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("it ended without an answer");
            Err(format!("The memory probe failed: {reason}"))
        }
    }
}

/// Records a run that ended outside `portable_run_start` (under the IDE's debugger) in `dlway.json`.
#[tauri::command]
pub fn portable_run_record(path: String, run_id: String) -> Result<bool, String> {
    if !portable::is_safe_id(&run_id) {
        return Err("That run id is not safe to use.".to_string());
    }
    portable::record_run(&project_root(&path)?, &run_id, now_ms())
}

/// Asks a run to stop at its next batch: the runner finishes the batch, writes the weights after the last whole epoch and `run.json` with `status: "stopped"`.
#[tauri::command]
pub fn portable_run_stop(path: String, run_id: String) -> Result<(), String> {
    if !portable::is_safe_id(&run_id) {
        return Err("That run id is not safe to use.".to_string());
    }
    let root = project_root(&path)?;
    portable::request_stop(&root.join("dlway").join("runs").join(&run_id))
}

/// Ends the process of a run that did not answer a stop request. The run is left without a `run.json` (an incomplete run, which `--resume` can continue from its last checkpoint).
#[tauri::command]
pub fn portable_run_kill(path: String, run_id: String) -> Result<bool, String> {
    let root = project_root(&path)?;
    let pid = RUNNING.lock().ok().and_then(|running| running.get(&running_key(&root, &run_id)).copied());
    match pid {
        Some(pid) if pid > 0 => {
            #[cfg(windows)]
            {
                let _ = hidden_command("taskkill").args(["/PID", &pid.to_string(), "/T", "/F"]).output();
            }
            #[cfg(not(windows))]
            {
                let _ = std::process::Command::new("kill").args(["-9", &pid.to_string()]).output();
            }
            Ok(true)
        }
        _ => Ok(false),
    }
}

/// The runs this app started that have not ended.
#[tauri::command]
pub fn portable_running() -> Vec<String> {
    RUNNING.lock().map(|running| running.keys().cloned().collect()).unwrap_or_default()
}
