//! What the Python manager does: download Python, create environments, install and remove packages.
//! Every long step reports through [`Emit`] and stops when `cancel` is set. Errors are sentences.

use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};

use super::config::{selection_for, write_selection};
use super::discover::{classify, find_conda, probe_version, MANAGED_MARKER};
use super::exec::{python_in, Env};
use super::parse::{self, Gpu, Package, PythonBuild};
use super::{gpu, uv, Environment, Kind};
use crate::infrastructure::process_ext::CommandExtHidden;

/// Where progress goes: `stream` is `stdout`, `stderr` or `status` (a step the person should read).
pub trait Emit: Send + Sync {
    fn emit(&self, stream: &str, text: &str);
}

pub struct Ctx {
    pub home: PathBuf,
    pub emit: Arc<dyn Emit>,
    pub cancel: Arc<AtomicBool>,
}

impl Ctx {
    pub fn status(&self, text: &str) {
        self.emit.emit("status", text);
    }
}

#[derive(Debug, Default)]
pub struct Output {
    pub code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
}

const CAPTURE_LIMIT: usize = 8 * 1024 * 1024;

async fn read_lines(reader: impl AsyncRead + Unpin, stream: &'static str, emit: Option<Arc<dyn Emit>>) -> String {
    let mut reader = BufReader::new(reader);
    let mut captured = String::new();
    let mut buffer = Vec::new();
    loop {
        buffer.clear();
        match reader.read_until(b'\n', &mut buffer).await {
            Ok(0) | Err(_) => break,
            Ok(_) => {
                let text = String::from_utf8_lossy(&buffer);
                let line = text.trim_end_matches(['\n', '\r']);
                if let Some(emit) = &emit {
                    emit.emit(stream, line);
                }
                if captured.len() < CAPTURE_LIMIT {
                    captured.push_str(&text);
                }
            }
        }
    }
    captured
}

/// Ends a process and everything it started.
pub fn kill_tree(pid: u32) {
    #[cfg(windows)]
    {
        let _ = Command::new("taskkill").args(["/PID", &pid.to_string(), "/T", "/F"]).hidden().output();
    }
    #[cfg(unix)]
    {
        let _ = Command::new("pkill").args(["-TERM", "-P", &pid.to_string()]).output();
        let _ = Command::new("kill").args(["-TERM", &pid.to_string()]).output();
    }
}

/// Runs a command to the end, handing each line to `ctx.emit` when `stream` is set, and keeping the output.
pub async fn run(ctx: &Ctx, command: Command, stream: bool) -> Result<Output, String> {
    let program = command.get_program().to_string_lossy().into_owned();
    let mut command = tokio::process::Command::from(command);
    command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    let mut child = command.spawn().map_err(|e| format!("Could not start {program}: {e}"))?;
    let pid = child.id();
    let emit = stream.then(|| ctx.emit.clone());
    let out = tokio::spawn(read_lines(child.stdout.take().ok_or("No output pipe.")?, "stdout", emit.clone()));
    let err = tokio::spawn(read_lines(child.stderr.take().ok_or("No error pipe.")?, "stderr", emit));
    let started = std::time::Instant::now();
    let mut next_heartbeat = Duration::from_secs(15);
    let status = loop {
        tokio::select! {
            status = child.wait() => break status.map_err(|e| format!("{program} stopped unexpectedly: {e}"))?,
            _ = tokio::time::sleep(Duration::from_millis(150)) => {
                // uv prints no progress when it is not in a terminal; say that it is still working.
                if stream && started.elapsed() >= next_heartbeat {
                    ctx.status(&format!("Still working… {} s (large downloads can take a few minutes on a slow connection)", started.elapsed().as_secs()));
                    next_heartbeat += Duration::from_secs(15);
                }
                if ctx.cancel.load(Ordering::Relaxed) {
                    if let Some(pid) = pid { kill_tree(pid); }
                    let _ = child.kill().await;
                    return Err("Cancelled.".to_string());
                }
            }
        }
    };
    Ok(Output { code: status.code(), stdout: out.await.unwrap_or_default(), stderr: err.await.unwrap_or_default() })
}

fn uv_command(ctx: &Ctx, uv: &Path, args: &[&str]) -> Command {
    let mut command = Command::new(uv);
    command.args(args);
    command
        .env("UV_CACHE_DIR", ctx.home.join("cache").join("uv"))
        .env("UV_PYTHON_INSTALL_DIR", ctx.home.join("python"))
        // Copying works across drives; hard links do not, and uv warns on every install when they cannot be made.
        .env("UV_LINK_MODE", "copy")
        .env("UV_NO_CONFIG", "1")
        .env("NO_COLOR", "1")
        .hidden();
    command
}

/// The sentence for a failed uv call: its last lines, which hold the reason.
fn failure(what: &str, output: &Output) -> String {
    let text = if output.stderr.trim().is_empty() { &output.stdout } else { &output.stderr };
    let tail: Vec<&str> = text.lines().rev().filter(|l| !l.trim().is_empty()).take(4).collect();
    let tail: Vec<&str> = tail.into_iter().rev().collect();
    format!("{what} failed. {}", tail.join(" ").trim())
}

async fn ensure_uv(ctx: &Ctx) -> Result<PathBuf, String> {
    let emit = ctx.emit.clone();
    uv::ensure_uv(&ctx.home, &move |text| emit.emit("status", text)).await
}

fn valid_version(version: &str) -> bool {
    let parts: Vec<&str> = version.split('.').collect();
    (2..=3).contains(&parts.len()) && parts.iter().all(|p| !p.is_empty() && p.len() <= 3 && p.chars().all(|c| c.is_ascii_digit()))
}

// ── Status ──────────────────────────────────────────────────────────────────

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolInfo {
    pub path: String,
    pub version: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub home: String,
    pub uv: Option<ToolInfo>,
    pub micromamba: Option<ToolInfo>,
    pub conda: Option<ToolInfo>,
    pub gpu: Option<Gpu>,
}

fn tool_info(path: PathBuf, version_args: &[&str]) -> ToolInfo {
    let version = Command::new(&path).args(version_args).hidden().output().ok().filter(|o| o.status.success()).map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).filter(|v| !v.is_empty());
    ToolInfo { path: path.to_string_lossy().into_owned(), version }
}

pub fn status(home: &Path) -> Status {
    Status {
        home: home.to_string_lossy().into_owned(),
        uv: uv::find_uv(home).map(|p| tool_info(p, &["--version"])),
        micromamba: uv::find_micromamba(home).map(|p| tool_info(p, &["--version"])),
        conda: find_conda().map(|p| tool_info(p, &["--version"])),
        gpu: gpu::info(),
    }
}

// ── Python builds ───────────────────────────────────────────────────────────

pub async fn python_available(ctx: &Ctx) -> Result<Vec<PythonBuild>, String> {
    let uv = ensure_uv(ctx).await?;
    let output = run(ctx, uv_command(ctx, &uv, &["python", "list", "--output-format", "json", "--managed-python"]), false).await?;
    if output.code != Some(0) {
        return Err(failure("Listing the Python versions", &output));
    }
    Ok(parse::uv_python_list(&output.stdout))
}

pub async fn python_install(ctx: &Ctx, version: &str) -> Result<(), String> {
    if !valid_version(version) {
        return Err("That is not a Python version.".to_string());
    }
    let uv = ensure_uv(ctx).await?;
    ctx.status(&format!("Downloading Python {version}"));
    let output = run(ctx, uv_command(ctx, &uv, &["python", "install", "--managed-python", version]), true).await?;
    if output.code != Some(0) {
        return Err(failure(&format!("Installing Python {version}"), &output).replace("failed.", "failed. DLWAY needs the internet once to fetch Python."));
    }
    Ok(())
}

// ── Environments ────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateSpec {
    pub root: PathBuf,
    /// `venv` or `conda`.
    pub manager: String,
    /// "3.12" or "3.12.8".
    pub python_version: String,
    /// Relative to the project; `.venv` (venv) or `.dlway/envs/conda` (conda) when empty.
    pub location: Option<String>,
    /// `base`, `minimal` or `none`.
    pub preset: String,
    /// `auto`, `cpu`, `cuda` or `none`.
    pub torch: String,
}

pub const PRESET_BASE: &[&str] = &["numpy", "pandas", "pyarrow", "scipy", "scikit-learn", "matplotlib", "safetensors", "onnx", "onnxruntime", "duckdb", "debugpy"];
pub const PRESET_MINIMAL: &[&str] = &["numpy", "pandas", "matplotlib"];

fn relative_location(location: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(location);
    // A drive letter or a backslash path is not relative on any system, even where the platform would not call it absolute.
    if location.contains(':') || location.starts_with('\\') || path.as_os_str().is_empty() || path.is_absolute() || path.components().any(|c| matches!(c, Component::ParentDir | Component::Prefix(_) | Component::RootDir)) {
        return Err("The environment has to be a folder inside the project.".to_string());
    }
    Ok(path)
}

fn describe_env(root: &Path, env: &Env) -> Environment {
    Environment {
        id: env.python.to_string_lossy().into_owned(),
        kind: env.kind,
        name: env.prefix.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "environment".into()),
        prefix: env.prefix.to_string_lossy().into_owned(),
        python: env.python.to_string_lossy().into_owned(),
        version: probe_version(&env.python).unwrap_or_default(),
        managed: env.prefix.join(MANAGED_MARKER).is_file(),
        in_project: env.prefix.starts_with(root),
    }
}

/// Creates an environment, fills it, and makes it the project's choice.
pub async fn create_env(ctx: &Ctx, spec: &CreateSpec) -> Result<Environment, String> {
    if !valid_version(&spec.python_version) {
        return Err("That is not a Python version.".to_string());
    }
    if !spec.root.is_dir() {
        return Err("Open a folder first: a Python environment belongs to a project.".to_string());
    }
    let (kind, default_location) = match spec.manager.as_str() {
        "venv" => (Kind::Venv, ".venv"),
        "conda" => (Kind::Conda, ".dlway/envs/conda"),
        _ => return Err("The environment manager must be venv or conda.".to_string()),
    };
    let packages: &[&str] = match spec.preset.as_str() {
        "base" => PRESET_BASE,
        "minimal" => PRESET_MINIMAL,
        "none" => &[],
        _ => return Err("The package set must be base, minimal or none.".to_string()),
    };
    if !matches!(spec.torch.as_str(), "auto" | "cpu" | "cuda" | "none") {
        return Err("PyTorch must be auto, cpu, cuda or none.".to_string());
    }
    let location = relative_location(spec.location.as_deref().filter(|l| !l.is_empty()).unwrap_or(default_location))?;
    let prefix = spec.root.join(&location);
    if prefix.join("pyvenv.cfg").is_file() || prefix.join("conda-meta").is_dir() {
        return Err(format!("{} already holds a Python environment. Select it instead of making a new one.", location.display()));
    }
    let steps = 2 + usize::from(!packages.is_empty()) + usize::from(spec.torch != "none");
    let mut step = 0;
    let mut announce = |text: &str| {
        step += 1;
        ctx.status(&format!("Step {step} of {steps}: {text}"));
    };

    let uv = ensure_uv(ctx).await?;
    let env = Env { python: python_in(&prefix, kind), prefix: prefix.clone(), kind };
    match kind {
        Kind::Venv => {
            announce(&format!("Python {} (downloaded once, then reused by every project)", spec.python_version));
            python_install(ctx, &spec.python_version).await?;
            announce(&format!("Creating {}", location.display()));
            let target = prefix.to_string_lossy().into_owned();
            let mut command = uv_command(ctx, &uv, &["venv", "--managed-python", "--seed", "--python", &spec.python_version, &target]);
            command.current_dir(&spec.root);
            let output = run(ctx, command, true).await?;
            if output.code != Some(0) {
                return Err(failure("Creating the environment", &output));
            }
        }
        Kind::Conda => {
            announce(&format!("Creating a conda environment with Python {}", spec.python_version));
            let target = prefix.to_string_lossy().into_owned();
            let python_spec = format!("python={}", spec.python_version);
            let command = match find_conda() {
                Some(conda) => {
                    let mut c = Command::new(conda);
                    c.args(["create", "-y", "-p", &target, "-c", "conda-forge", &python_spec, "pip"]).hidden();
                    c
                }
                None => {
                    let emit = ctx.emit.clone();
                    let mamba = uv::ensure_micromamba(&ctx.home, &move |t| emit.emit("status", t)).await?;
                    let mut c = Command::new(mamba);
                    c.args(["create", "-y", "-p", &target, "-c", "conda-forge", &python_spec, "pip"]).env("MAMBA_ROOT_PREFIX", ctx.home.join("conda")).hidden();
                    c
                }
            };
            let output = run(ctx, command, true).await?;
            if output.code != Some(0) {
                return Err(failure("Creating the conda environment", &output));
            }
        }
        Kind::System => unreachable!("only venv and conda environments are created"),
    }
    if !env.python.is_file() {
        return Err("The environment was created but its Python was not found.".to_string());
    }
    std::fs::write(prefix.join(MANAGED_MARKER), "Created by DLWAY, which may delete this environment.\n").map_err(|e| format!("The environment could not be marked: {e}"))?;

    if !packages.is_empty() {
        announce(&format!("Installing {}", packages.join(", ")));
        install_packages(ctx, &env, &packages.iter().map(|p| p.to_string()).collect::<Vec<_>>(), None).await?;
    }
    if spec.torch != "none" {
        announce("Installing PyTorch (the GPU build when an NVIDIA GPU is found)");
        install_torch(ctx, &env, &spec.torch).await?;
    }
    let version = probe_version(&env.python);
    write_selection(&spec.root, &selection_for(&spec.root, kind, &prefix, &env.python, version))?;
    ctx.status("The environment is ready and selected for this project.");
    Ok(describe_env(&spec.root, &env))
}

/// Deletes an environment DLWAY created. It must carry DLWAY's marker and be inside the project or `~/.dlway`.
pub fn remove_env(root: Option<&Path>, home: &Path, prefix: &Path) -> Result<(), String> {
    let prefix = std::fs::canonicalize(prefix).map_err(|_| "That environment is already gone.".to_string())?;
    if !prefix.join(MANAGED_MARKER).is_file() {
        return Err("DLWAY only deletes environments it created. Remove this one yourself.".to_string());
    }
    let inside = |base: &Path| std::fs::canonicalize(base).map(|b| prefix.starts_with(&b) && prefix != b).unwrap_or(false);
    if !(root.map(inside).unwrap_or(false) || inside(home)) {
        return Err("That environment is outside the project, so DLWAY will not delete it.".to_string());
    }
    std::fs::remove_dir_all(&prefix).map_err(|e| format!("The environment could not be deleted (is something still using it?): {e}"))
}

// ── Packages ────────────────────────────────────────────────────────────────

fn pip_command(ctx: &Ctx, uv: &Path, env: &Env, verb: &[&str], tail: &[String]) -> Command {
    let python = env.python.to_string_lossy().into_owned();
    let mut args: Vec<&str> = vec!["pip"];
    args.extend_from_slice(verb);
    args.extend_from_slice(&["--python", &python]);
    let mut command = uv_command(ctx, uv, &args);
    command.args(tail);
    command
}

pub async fn list_packages(ctx: &Ctx, env: &Env) -> Result<Vec<Package>, String> {
    let uv = ensure_uv(ctx).await?;
    let output = run(ctx, pip_command(ctx, &uv, env, &["list", "--format", "json"], &[]), false).await?;
    if output.code != Some(0) {
        return Err(failure("Listing the packages", &output));
    }
    Ok(parse::pip_list(&output.stdout))
}

pub async fn outdated_packages(ctx: &Ctx, env: &Env) -> Result<Vec<Package>, String> {
    let uv = ensure_uv(ctx).await?;
    let output = run(ctx, pip_command(ctx, &uv, env, &["list", "--outdated", "--format", "json"], &[]), false).await?;
    if output.code != Some(0) {
        return Err(failure("Checking for updates", &output));
    }
    Ok(parse::pip_list(&output.stdout))
}

fn valid_index_url(url: &str) -> bool {
    url.starts_with("https://") && url.len() <= 300 && !url.contains(char::is_whitespace) && url::Url::parse(url).map(|u| u.username().is_empty() && u.password().is_none()).unwrap_or(false)
}

pub async fn install_packages(ctx: &Ctx, env: &Env, specs: &[String], index_url: Option<&str>) -> Result<(), String> {
    if specs.is_empty() {
        return Ok(());
    }
    if let Some(bad) = specs.iter().find(|s| !parse::valid_requirement(s)) {
        return Err(format!("\"{bad}\" is not a package name DLWAY can install. Use a name such as pandas or numpy>=1.26."));
    }
    let mut tail: Vec<String> = Vec::new();
    if let Some(index) = index_url {
        if !valid_index_url(index) {
            return Err("The package index must be an https address.".to_string());
        }
        tail.extend(["--index-url".to_string(), index.to_string()]);
    }
    tail.extend(specs.iter().cloned());
    let uv = ensure_uv(ctx).await?;
    let output = run(ctx, pip_command(ctx, &uv, env, &["install"], &tail), true).await?;
    if output.code != Some(0) {
        return Err(failure(&format!("Installing {}", specs.join(", ")), &output));
    }
    Ok(())
}

pub async fn uninstall_packages(ctx: &Ctx, env: &Env, names: &[String]) -> Result<(), String> {
    if let Some(bad) = names.iter().find(|n| !parse::valid_package_name(n)) {
        return Err(format!("\"{bad}\" is not a package name."));
    }
    if names.is_empty() {
        return Ok(());
    }
    let uv = ensure_uv(ctx).await?;
    let output = run(ctx, pip_command(ctx, &uv, env, &["uninstall"], names), true).await?;
    if output.code != Some(0) {
        return Err(failure(&format!("Removing {}", names.join(", ")), &output));
    }
    Ok(())
}

pub async fn install_requirements(ctx: &Ctx, env: &Env, file: &Path) -> Result<(), String> {
    if !file.is_file() {
        return Err("That requirements file was not found.".to_string());
    }
    let uv = ensure_uv(ctx).await?;
    let output = run(ctx, pip_command(ctx, &uv, env, &["install", "-r"], &[file.to_string_lossy().into_owned()]), true).await?;
    if output.code != Some(0) {
        return Err(failure("Installing the requirements", &output));
    }
    Ok(())
}

// ── PyTorch ─────────────────────────────────────────────────────────────────

pub const TORCH_CPU_INDEX: &str = "https://download.pytorch.org/whl/cpu";

async fn index_exists(url: &str) -> bool {
    let Ok(client) = reqwest::Client::builder().timeout(Duration::from_secs(15)).build() else { return false };
    client.head(url).send().await.map(|r| r.status().is_success()).unwrap_or(false)
}

/// The PyTorch index for this machine: the newest CUDA wheels its driver can run, else the CPU wheels.
pub async fn torch_index(mode: &str) -> Result<(String, bool), String> {
    if mode == "cpu" {
        return Ok((TORCH_CPU_INDEX.to_string(), false));
    }
    let cuda = gpu::info().and_then(|g| g.cuda);
    match cuda {
        Some(cuda) => {
            for tag in parse::usable_cuda_wheels(&cuda) {
                let index = format!("https://download.pytorch.org/whl/{tag}");
                if index_exists(&format!("{index}/torch/")).await {
                    return Ok((index, true));
                }
            }
            if mode == "cuda" {
                return Err("No PyTorch build matches this NVIDIA driver. Update the driver, or choose the CPU build.".to_string());
            }
            Ok((TORCH_CPU_INDEX.to_string(), false))
        }
        None if mode == "cuda" => Err("No NVIDIA GPU or driver was found, so the GPU build of PyTorch cannot be used. Choose the CPU build.".to_string()),
        None => Ok((TORCH_CPU_INDEX.to_string(), false)),
    }
}

/// PyTorch's ROCm indexes for Linux, newest first (the first one the server has is used).
const TORCH_ROCM_TAGS: &[&str] = &["rocm7.2", "rocm7.1", "rocm7.0", "rocm6.4", "rocm6.3", "rocm6.2"];

/// AMD's ROCm build of PyTorch for Windows (Radeon RX 7000/9000 and Ryzen AI; Python 3.12 only), as AMD's guide installs
/// it: the ROCm SDK wheels, then torch, torchvision and torchaudio built against them.
/// https://rocm.docs.amd.com/projects/radeon-ryzen/en/latest/docs/install/installrad/windows/install-pytorch.html
const ROCM_WINDOWS: &str = "https://repo.radeon.com/rocm/windows/rocm-rel-7.2.1";
const ROCM_WINDOWS_SDK: &[&str] = &[
    "rocm_sdk_core-7.2.1-py3-none-win_amd64.whl",
    "rocm_sdk_devel-7.2.1-py3-none-win_amd64.whl",
    "rocm_sdk_libraries_custom-7.2.1-py3-none-win_amd64.whl",
    "rocm-7.2.1.tar.gz",
];
const ROCM_WINDOWS_TORCH: &[&str] = &[
    "torch-2.9.1%2Brocm7.2.1-cp312-cp312-win_amd64.whl",
    "torchaudio-2.9.1%2Brocm7.2.1-cp312-cp312-win_amd64.whl",
    "torchvision-0.24.1%2Brocm7.2.1-cp312-cp312-win_amd64.whl",
];

/// PyTorch for an AMD GPU (ROCm): AMD's Windows wheels, or PyTorch's ROCm index on Linux.
async fn install_torch_rocm(ctx: &Ctx, env: &Env) -> Result<(), String> {
    if cfg!(target_os = "macos") {
        return Err("PyTorch has no ROCm build for macOS; it uses the GPU through Metal (MPS) in the ordinary build.".to_string());
    }
    let uv = ensure_uv(ctx).await?;
    if cfg!(windows) {
        let version = probe_version(&env.python).unwrap_or_default();
        if !version.starts_with("3.12.") {
            return Err(format!(
                "AMD's ROCm build of PyTorch for Windows needs Python 3.12, and this environment has {}. Create a Python 3.12 environment (Python view, New environment) and install it there.",
                if version.is_empty() { "another version".to_string() } else { format!("Python {version}") }
            ));
        }
        for (what, files) in [("the ROCm SDK", ROCM_WINDOWS_SDK), ("PyTorch for ROCm", ROCM_WINDOWS_TORCH)] {
            ctx.status(&format!("Installing {what} from AMD (repo.radeon.com)"));
            let urls: Vec<String> = files.iter().map(|f| format!("{ROCM_WINDOWS}/{f}")).collect();
            let output = run(ctx, pip_command(ctx, &uv, env, &["install"], &urls), true).await?;
            if output.code != Some(0) {
                return Err(failure(&format!("Installing {what}"), &output));
            }
        }
        return Ok(());
    }
    for tag in TORCH_ROCM_TAGS {
        let index = format!("https://download.pytorch.org/whl/{tag}");
        if index_exists(&format!("{index}/torch/")).await {
            ctx.status(&format!("Installing PyTorch for ROCm ({tag})"));
            return install_packages(ctx, env, &["torch".to_string(), "torchvision".to_string()], Some(&index)).await;
        }
    }
    Err("PyTorch's ROCm builds could not be reached. Check the connection, or install PyTorch for ROCm by hand (pytorch.org).".to_string())
}

pub async fn install_torch(ctx: &Ctx, env: &Env, mode: &str) -> Result<bool, String> {
    if mode == "rocm" {
        install_torch_rocm(ctx, env).await?;
        return Ok(true);
    }
    let (index, cuda) = torch_index(mode).await?;
    ctx.status(if cuda { "Installing PyTorch with CUDA (no CUDA toolkit is needed, only the NVIDIA driver)" } else { "Installing PyTorch (CPU)" });
    install_packages(ctx, env, &["torch".to_string(), "torchvision".to_string()], Some(&index)).await?;
    Ok(cuda)
}

// ── PyPI ────────────────────────────────────────────────────────────────────

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PackageInfo {
    pub name: String,
    pub version: String,
    pub summary: String,
    pub requires_python: Option<String>,
}

pub async fn package_info(name: &str) -> Result<PackageInfo, String> {
    if !parse::valid_package_name(name) {
        return Err("That is not a package name.".to_string());
    }
    let client = reqwest::Client::builder().timeout(Duration::from_secs(20)).user_agent("DLWAY").build().map_err(|e| e.to_string())?;
    let response = client.get(format!("https://pypi.org/pypi/{name}/json")).send().await.map_err(|e| format!("PyPI could not be reached: {}", e.without_url()))?;
    if response.status().as_u16() == 404 {
        return Err(format!("PyPI has no package called {name}."));
    }
    if !response.status().is_success() {
        return Err(format!("PyPI answered {}.", response.status().as_u16()));
    }
    let json: serde_json::Value = response.json().await.map_err(|_| "PyPI sent an answer DLWAY could not read.".to_string())?;
    let info = &json["info"];
    Ok(PackageInfo {
        name: info["name"].as_str().unwrap_or(name).to_string(),
        version: info["version"].as_str().unwrap_or_default().to_string(),
        summary: info["summary"].as_str().unwrap_or_default().to_string(),
        requires_python: info["requires_python"].as_str().map(str::to_string),
    })
}

/// The environment for an interpreter path (an "existing interpreter" choice).
pub fn env_for_python(python: &Path) -> Result<Env, String> {
    if !python.is_file() {
        return Err("That Python was not found.".to_string());
    }
    if probe_version(python).is_none() {
        return Err("That file did not answer as a Python interpreter.".to_string());
    }
    let (prefix, kind) = classify(python);
    Ok(Env { prefix, python: python.to_path_buf(), kind })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    #[derive(Default)]
    struct Lines(Mutex<Vec<(String, String)>>);
    impl Emit for Lines {
        fn emit(&self, stream: &str, text: &str) {
            self.0.lock().unwrap().push((stream.to_string(), text.to_string()));
        }
    }

    fn ctx(lines: Arc<Lines>) -> Ctx {
        Ctx { home: std::env::temp_dir().join("dlway-ops-home"), emit: lines, cancel: Arc::new(AtomicBool::new(false)) }
    }

    fn python() -> Option<PathBuf> {
        let found = which::which("python").or_else(|_| which::which("python3")).ok()?;
        (!found.to_string_lossy().to_lowercase().contains("windowsapps")).then_some(found)
    }

    #[test]
    fn versions_and_locations_are_checked() {
        assert!(valid_version("3.12") && valid_version("3.12.8"));
        for bad in ["", "3", "3.12.8.1", "3.x", "3.12; rm", "../3.12"] {
            assert!(!valid_version(bad), "{bad}");
        }
        assert!(relative_location(".venv").is_ok());
        assert!(relative_location(".dlway/envs/conda").is_ok());
        for bad in ["", "../outside", "/abs/path", "C:\\abs", "a/../../b"] {
            assert!(relative_location(bad).is_err(), "{bad}");
        }
        assert!(valid_index_url("https://download.pytorch.org/whl/cu124"));
        assert!(!valid_index_url("http://insecure.example/simple"));
        assert!(!valid_index_url("https://user:pw@example.com/simple"));
        assert!(!valid_index_url("https://example.com/a b"));
    }

    #[tokio::test]
    async fn streams_the_lines_a_process_prints_and_keeps_them() {
        let Some(python) = python() else { return };
        let lines = Arc::new(Lines::default());
        let ctx = ctx(lines.clone());
        let mut command = Command::new(python);
        command.args(["-c", "print('one'); import sys; print('two', file=sys.stderr)"]).hidden();
        let output = run(&ctx, command, true).await.unwrap();
        assert_eq!(output.code, Some(0));
        assert_eq!(output.stdout.trim(), "one");
        assert_eq!(output.stderr.trim(), "two");
        let seen = lines.0.lock().unwrap().clone();
        assert!(seen.contains(&("stdout".to_string(), "one".to_string())));
        assert!(seen.contains(&("stderr".to_string(), "two".to_string())));
    }

    #[tokio::test]
    async fn cancelling_stops_a_running_process() {
        let Some(python) = python() else { return };
        let lines = Arc::new(Lines::default());
        let ctx = ctx(lines);
        let cancel = ctx.cancel.clone();
        let mut command = Command::new(python);
        command.args(["-c", "import time; time.sleep(60)"]).hidden();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(400)).await;
            cancel.store(true, Ordering::Relaxed);
        });
        let started = std::time::Instant::now();
        let result = run(&ctx, command, false).await;
        assert_eq!(result.unwrap_err(), "Cancelled.");
        assert!(started.elapsed() < Duration::from_secs(10));
    }

    #[test]
    fn only_dlway_made_environments_inside_the_project_can_be_deleted() {
        let root = std::env::temp_dir().join(format!("dlway-rm-{}", uuid::Uuid::new_v4()));
        let home = std::env::temp_dir().join(format!("dlway-rm-home-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join(".venv")).unwrap();
        std::fs::create_dir_all(&home).unwrap();
        assert!(remove_env(Some(&root), &home, &root.join(".venv")).unwrap_err().contains("only deletes environments it created"));
        std::fs::write(root.join(".venv").join(MANAGED_MARKER), "x").unwrap();
        let other = std::env::temp_dir().join(format!("dlway-rm-other-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&other).unwrap();
        std::fs::write(other.join(MANAGED_MARKER), "x").unwrap();
        assert!(remove_env(Some(&root), &home, &other).unwrap_err().contains("outside the project"));
        assert!(remove_env(Some(&root), &home, &root).unwrap_err().contains("only deletes"));
        remove_env(Some(&root), &home, &root.join(".venv")).unwrap();
        assert!(!root.join(".venv").exists());
    }

    /// Creates a real environment with the real uv. Needs the internet; run with `cargo test -- --ignored`.
    #[tokio::test]
    #[ignore]
    async fn creates_a_venv_installs_a_package_and_runs_python_in_it() {
        let root = std::env::temp_dir().join(format!("dlway-real-project-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let lines = Arc::new(Lines::default());
        let mut ctx = ctx(lines.clone());
        ctx.home = std::env::temp_dir().join(format!("dlway-real-home-{}", uuid::Uuid::new_v4()));
        let spec = CreateSpec { root: root.clone(), manager: "venv".into(), python_version: "3.12".into(), location: None, preset: "none".into(), torch: "none".into() };
        let env = create_env(&ctx, &spec).await.unwrap();
        assert!(env.version.starts_with("3.12"), "{env:?}");
        assert!(env.managed && env.in_project);
        let selected = super::super::config::selected_env(&root).unwrap();
        install_packages(&ctx, &selected, &["tomli".to_string()], None).await.unwrap();
        let packages = list_packages(&ctx, &selected).await.unwrap();
        assert!(packages.iter().any(|p| p.name == "tomli"));
        let mut command = super::super::exec::py_command(&selected, "python", &["-c", "import tomli, sys; print(sys.prefix)"], &ctx.home);
        command.current_dir(&root);
        let output = run(&ctx, command, false).await.unwrap();
        assert_eq!(output.code, Some(0), "{}", output.stderr);
        assert!(output.stdout.trim().to_lowercase().replace('\\', "/").contains(".venv"), "{}", output.stdout);
        remove_env(Some(&root), &ctx.home, Path::new(&env.prefix)).unwrap();
    }
}
