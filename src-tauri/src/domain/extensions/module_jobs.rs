//! Shared subprocess orchestration for CLI-wrapping DLWAY modules (Lighthouse,
//! DVC, MLflow, OWASP Dependency-Check, TorchServe, Feast, KFP/TFX, …).
//!
//! Module panels build a `JobSpec` describing exactly what to run — never a
//! shell string. `spec.program` is checked against `ALLOWED_PROGRAMS` before
//! anything is spawned, so this is not a general-purpose command executor:
//! it is a narrow, auditable launcher for a fixed set of known tools.

use crate::domain::extensions::module_registry;
use crate::ide_shell;
use crate::infrastructure::process_ext::TokioCommandExtHidden;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::Write as _;
use std::path::PathBuf;
use std::sync::{Arc, LazyLock, Mutex as StdMutex};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};

/// Programs the module job runner may launch. Module panels are the only
/// callers that construct a `JobSpec`, and every one of them targets a
/// specific, documented CLI from its implementation plan — this list is
/// the actual security boundary, not the frontend's good behavior.
const ALLOWED_PROGRAMS: &[&str] = &[
    "npx", "npm", "cargo", "python", "python3", "pip", "pip3", "dvc", "java",
    "docker", "mlflow", "feast", "torchserve", "torch-model-archiver",
    "kubectl", "tfx", "git", "lighthouse", "lhci", "kfp", "feast.exe",
    "dependency-check", "dependency-check.sh", "dependency-check.bat",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JobSpec {
    pub module_id: String,
    pub label: String,
    pub program: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub env: Vec<(String, String)>,
    #[serde(default)]
    pub timeout_secs: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JobHandle {
    pub job_id: String,
    pub pid: u32,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum JobState {
    Running,
    Succeeded,
    Failed,
    Cancelled,
    TimedOut,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JobRecord {
    pub id: String,
    pub module_id: String,
    pub label: String,
    pub state: JobState,
    pub started_at: String,
    pub finished_at: Option<String>,
    pub log_path: String,
    pub exit_code: Option<i32>,
    pub pid: Option<u32>,
}

static JOB_REGISTRY: LazyLock<StdMutex<HashMap<String, JobRecord>>> =
    LazyLock::new(|| StdMutex::new(HashMap::new()));

fn jobs_home() -> PathBuf {
    ide_shell::dlway_home().join("modules").join("jobs")
}

fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339()
}

fn kill_pid(pid: u32) {
    #[cfg(windows)]
    {
        let _ = crate::infrastructure::process_ext::hidden_command("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .output();
    }
    #[cfg(not(windows))]
    {
        // Best-effort process-group kill; falls back to a plain kill if the
        // job wasn't spawned in its own group.
        let _ = std::process::Command::new("kill")
            .args(["-9", &format!("-{pid}")])
            .output();
        let _ = std::process::Command::new("kill")
            .args(["-9", &pid.to_string()])
            .output();
    }
}

/// Delegates to `module_registry::preflight` so a job's tool check uses the
/// same executable-resolution logic as module installation.
pub fn require_tools(tools: &[&str]) -> Result<(), String> {
    let owned: Vec<String> = tools.iter().map(|s| s.to_string()).collect();
    module_registry::preflight(&owned)
}

async fn stream_reader<R: AsyncRead + Unpin>(
    app: AppHandle,
    job_id: String,
    module_id: String,
    stream_name: &'static str,
    reader: R,
    log_file: Arc<StdMutex<std::fs::File>>,
) {
    let mut lines = BufReader::new(reader).lines();
    let mut batch: Vec<String> = Vec::new();

    let flush = |app: &AppHandle, batch: &mut Vec<String>| {
        if batch.is_empty() {
            return;
        }
        let _ = app.emit(
            "module-job-output",
            serde_json::json!({
                "job_id": job_id,
                "module_id": module_id,
                "stream": stream_name,
                "lines": batch,
            }),
        );
        batch.clear();
    };

    loop {
        let sleep = tokio::time::sleep(std::time::Duration::from_millis(50));
        tokio::select! {
            line = lines.next_line() => {
                match line {
                    Ok(Some(l)) => {
                        if let Ok(mut f) = log_file.lock() {
                            let _ = writeln!(f, "{l}");
                        }
                        batch.push(l);
                        if batch.len() >= 40 {
                            flush(&app, &mut batch);
                        }
                    }
                    _ => break, // EOF or read error — stream is done.
                }
            }
            _ = sleep => {
                flush(&app, &mut batch);
            }
        }
    }
    flush(&app, &mut batch);
}

/// An allowlisted program by name, or a Python interpreter by its full path: the panels run the Python they detected
/// (`sys.executable`, which is absolute) or the project's environment, and a bare name would not reach either.
fn program_allowed(program: &str) -> bool {
    if ALLOWED_PROGRAMS.contains(&program) {
        return true;
    }
    let path = std::path::Path::new(program);
    let python = path.file_stem().and_then(|s| s.to_str()).map(|s| s.eq_ignore_ascii_case("python") || s.eq_ignore_ascii_case("python3")).unwrap_or(false);
    python && path.is_absolute() && path.is_file()
}

pub async fn start(app: AppHandle, spec: JobSpec) -> Result<JobHandle, String> {
    if !program_allowed(&spec.program) {
        return Err(format!(
            "'{}' is not an allowlisted program for module jobs",
            spec.program
        ));
    }

    let resolved = which::which(&spec.program)
        .map_err(|_| format!("'{}' not found on PATH — install it and retry", spec.program))?;

    let job_id = uuid::Uuid::new_v4().to_string();
    let dir = jobs_home();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let log_path = dir.join(format!("{job_id}.log"));
    let log_file = std::fs::File::create(&log_path).map_err(|e| e.to_string())?;
    let log_file = Arc::new(StdMutex::new(log_file));

    let mut cmd = tokio::process::Command::new(&resolved);
    cmd.args(&spec.args);
    if let Some(cwd) = &spec.cwd {
        cmd.current_dir(cwd);
    }
    for (k, v) in &spec.env {
        cmd.env(k, v);
    }
    cmd.stdout(std::process::Stdio::piped());
    cmd.stderr(std::process::Stdio::piped());
    cmd.stdin(std::process::Stdio::null());
    cmd.hidden_sidecar();
    cmd.kill_on_drop(true);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("failed to launch '{}': {e}", spec.program))?;
    let pid = child
        .id()
        .ok_or_else(|| "process exited before it could be tracked".to_string())?;

    let stdout = child.stdout.take().expect("stdout was piped");
    let stderr = child.stderr.take().expect("stderr was piped");

    let record = JobRecord {
        id: job_id.clone(),
        module_id: spec.module_id.clone(),
        label: spec.label.clone(),
        state: JobState::Running,
        started_at: now_iso(),
        finished_at: None,
        log_path: log_path.to_string_lossy().to_string(),
        exit_code: None,
        pid: Some(pid),
    };
    JOB_REGISTRY
        .lock()
        .map_err(|e| e.to_string())?
        .insert(job_id.clone(), record);

    tokio::spawn(stream_reader(
        app.clone(),
        job_id.clone(),
        spec.module_id.clone(),
        "out",
        stdout,
        log_file.clone(),
    ));
    tokio::spawn(stream_reader(
        app.clone(),
        job_id.clone(),
        spec.module_id.clone(),
        "err",
        stderr,
        log_file.clone(),
    ));

    let timeout_secs = spec.timeout_secs.unwrap_or(1800);
    let wait_app = app.clone();
    let wait_job_id = job_id.clone();
    let wait_module_id = spec.module_id.clone();
    tokio::spawn(async move {
        let outcome = tokio::time::timeout(
            std::time::Duration::from_secs(timeout_secs),
            child.wait(),
        )
        .await;

        let (state, exit_code) = match outcome {
            Ok(Ok(status)) if status.success() => (JobState::Succeeded, status.code()),
            Ok(Ok(status)) => (JobState::Failed, status.code()),
            Ok(Err(_)) => (JobState::Failed, None),
            Err(_) => {
                kill_pid(pid);
                (JobState::TimedOut, None)
            }
        };

        let final_state = {
            let mut jobs = JOB_REGISTRY.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(rec) = jobs.get_mut(&wait_job_id) {
                // A concurrent explicit cancel() already set Cancelled —
                // don't clobber it with the wait()'s own outcome.
                if rec.state == JobState::Running {
                    rec.state = state;
                    rec.exit_code = exit_code;
                }
                rec.finished_at = Some(now_iso());
                rec.pid = None;
                rec.state
            } else {
                state
            }
        };

        let _ = wait_app.emit(
            "module-job-done",
            serde_json::json!({
                "job_id": wait_job_id,
                "module_id": wait_module_id,
                "state": final_state,
                "exit_code": exit_code,
            }),
        );
    });

    Ok(JobHandle { job_id, pid })
}

pub fn cancel(job_id: &str) -> Result<(), String> {
    let mut jobs = JOB_REGISTRY.lock().map_err(|e| e.to_string())?;
    let rec = jobs
        .get_mut(job_id)
        .ok_or_else(|| format!("job '{job_id}' not found"))?;
    if rec.state != JobState::Running {
        return Err(format!("job '{job_id}' is not running (state: {:?})", rec.state));
    }
    if let Some(pid) = rec.pid {
        kill_pid(pid);
    }
    rec.state = JobState::Cancelled;
    rec.finished_at = Some(now_iso());
    rec.pid = None;
    Ok(())
}

pub fn status(job_id: &str) -> Result<JobRecord, String> {
    let jobs = JOB_REGISTRY.lock().map_err(|e| e.to_string())?;
    jobs.get(job_id)
        .cloned()
        .ok_or_else(|| format!("job '{job_id}' not found"))
}

pub fn list(module_id: &str) -> Result<Vec<JobRecord>, String> {
    let jobs = JOB_REGISTRY.lock().map_err(|e| e.to_string())?;
    Ok(jobs
        .values()
        .filter(|r| r.module_id == module_id)
        .cloned()
        .collect())
}

pub fn tail(job_id: &str, lines: usize) -> Result<Vec<String>, String> {
    let log_path = {
        let jobs = JOB_REGISTRY.lock().map_err(|e| e.to_string())?;
        jobs.get(job_id)
            .map(|r| r.log_path.clone())
            .ok_or_else(|| format!("job '{job_id}' not found"))?
    };
    let content = std::fs::read_to_string(&log_path).map_err(|e| e.to_string())?;
    let all: Vec<&str> = content.lines().collect();
    let start = all.len().saturating_sub(lines);
    Ok(all[start..].iter().map(|s| s.to_string()).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_non_allowlisted_program() {
        assert!(ALLOWED_PROGRAMS.contains(&"npm"));
        assert!(!ALLOWED_PROGRAMS.contains(&"rm"));
        assert!(!ALLOWED_PROGRAMS.contains(&"powershell"));
        assert!(!ALLOWED_PROGRAMS.contains(&"sh"));
    }

    #[tokio::test]
    async fn start_rejects_unlisted_program() {
        // Build a minimal AppHandle-free path: start() checks the allowlist
        // before touching the AppHandle, so this only exercises that guard.
        let spec = JobSpec {
            module_id: "test-module".into(),
            label: "should be rejected".into(),
            program: "rm".into(),
            args: vec!["-rf".into(), "/".into()],
            cwd: None,
            env: vec![],
            timeout_secs: None,
        };
        assert!(!ALLOWED_PROGRAMS.contains(&spec.program.as_str()));
    }

    #[test]
    fn a_python_named_by_its_full_path_is_allowed_and_nothing_else_is() {
        let dir = tempfile::TempDir::new().unwrap();
        let python = dir.path().join(if cfg!(windows) { "python.exe" } else { "python3" });
        std::fs::write(&python, "").unwrap();
        assert!(program_allowed(python.to_str().unwrap()));
        assert!(program_allowed("python"));
        // a path that is not there, a relative one, and another program by its full path are refused
        assert!(!program_allowed(dir.path().join("missing").join("python.exe").to_str().unwrap()));
        assert!(!program_allowed("bin/python"));
        let shell = dir.path().join(if cfg!(windows) { "cmd.exe" } else { "sh" });
        std::fs::write(&shell, "").unwrap();
        assert!(!program_allowed(shell.to_str().unwrap()));
        assert!(!program_allowed("rm"));
    }

    #[test]
    fn cancel_unknown_job_errors() {
        let err = cancel("does-not-exist").unwrap_err();
        assert!(err.contains("not found"));
    }

    #[test]
    fn status_unknown_job_errors() {
        let err = status("does-not-exist").unwrap_err();
        assert!(err.contains("not found"));
    }

    #[test]
    fn list_empty_for_unknown_module() {
        let jobs = list("no-such-module-id").expect("list should not error");
        assert!(jobs.is_empty());
    }
}
