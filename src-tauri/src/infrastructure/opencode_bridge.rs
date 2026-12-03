// opencode_bridge.rs — runs the user's own `opencode` CLI as an optional agent backend.
//
// OpenCode (MIT) is not bundled: DLWAY uses the copy the user installed, with the user's own
// OpenCode sign-in and model settings. Each turn is one headless `opencode run --format json`,
// with the prompt on stdin.
//
// PERMISSIONS. A headless run has nobody to ask, OpenCode allows everything by default, and a
// project's own opencode.json can re-allow what environment settings deny. So each run defines
// an agent with a random name (through OPENCODE_CONFIG_CONTENT), puts the permissions on that
// agent, and selects it with `--agent`: a project cannot override a name it cannot know.
// OpenCode falls back to its default agent, which may do anything, when the name is missing, so
// the agent is confirmed with `agent list` before the prompt is sent.
//
// The limits cover the agent's tools. Plugins and MCP servers that a project configures for
// OpenCode start as they would in a terminal.

use crate::domain::pyenv::ops::kill_tree;
use crate::infrastructure::process_ext::TokioCommandExtHidden;
use crate::state::EditorState;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

/// The error text for a run the user stopped. The frontend matches it.
pub const STOPPED: &str = "stopped-by-user";
/// Nothing at all from OpenCode this long: its model is not answering.
const FIRST_OUTPUT_TIMEOUT: Duration = Duration::from_secs(5 * 60);
/// Silence this long in the middle of a run. A tool reports only when it ends, so this is generous.
const IDLE_TIMEOUT: Duration = Duration::from_secs(20 * 60);
const AGENT_LIST_TIMEOUT: Duration = Duration::from_secs(90);
const STDERR_KEPT: usize = 4000;

/// What OpenCode may do in one run.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Access {
    /// Answer only: no tools.
    None,
    /// Read and search the project.
    Read,
    /// Read, and change files. No commands.
    Edit,
    /// Everything, without asking.
    Full,
}

/// OpenCode applies the last matching rule, so `*` stays first. Nothing is ever left at "ask":
/// a headless run would hang on it (1.1) or reject it (1.19).
fn permission_for(access: Access) -> Value {
    // OpenCode's own default is to ask before reading .env files; here that becomes "no".
    let read = json!({ "*": "allow", "*.env": "deny", "*.env.*": "deny", "*.env.example": "allow" });
    match access {
        Access::None => json!({ "*": "deny" }),
        Access::Read => json!({
            "*": "deny", "glob": "allow", "grep": "allow", "list": "allow",
            "read": read, "todoread": "allow", "todowrite": "allow"
        }),
        Access::Edit => json!({
            "*": "deny", "edit": "allow", "glob": "allow", "grep": "allow", "list": "allow",
            "read": read, "todoread": "allow", "todowrite": "allow"
        }),
        // `question` waits for an answer that cannot come.
        Access::Full => json!({ "*": "allow", "question": "deny", "read": read }),
    }
}

/// Adds the run's agent to whatever inline config the environment already carries.
fn config_content(existing: Option<&str>, agent: &str, access: Access) -> String {
    let mut config: Map<String, Value> = existing.and_then(|text| serde_json::from_str(text).ok()).unwrap_or_default();
    let agents = config.entry("agent").or_insert_with(|| json!({}));
    if !agents.is_object() {
        *agents = json!({});
    }
    agents[agent] = json!({ "mode": "primary", "permission": permission_for(access) });
    Value::Object(config).to_string()
}

/// Order: `OPENCODE_BIN`, PATH, the install script's folder, npm's global folder.
fn find_opencode() -> Option<PathBuf> {
    if let Some(bin) = std::env::var_os("OPENCODE_BIN").map(PathBuf::from).filter(|p| p.is_file()) {
        return Some(bin);
    }
    let names: &[&str] = if cfg!(windows) { &["opencode.exe", "opencode.cmd"] } else { &["opencode"] };
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
    if let Some(home) = dirs::home_dir() {
        dirs.push(home.join(".opencode").join("bin"));
    }
    if cfg!(windows) {
        if let Some(appdata) = std::env::var_os("APPDATA") {
            dirs.push(PathBuf::from(appdata).join("npm"));
        }
    }
    dirs.iter().flat_map(|dir| names.iter().map(move |name| dir.join(name))).find(|candidate| candidate.is_file())
}

/// Tested with 1.1 and 1.19. Version 2 changes the permission format this relies on.
fn supported(version: &str) -> bool {
    version.trim().split('.').next() == Some("1")
}

fn strip_ansi(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            // Skip `ESC [ … letter`.
            for next in chars.by_ref() {
                if next.is_ascii_alphabetic() {
                    break;
                }
            }
        } else {
            out.push(c);
        }
    }
    out
}

fn valid_session(id: &str) -> bool {
    id.strip_prefix("ses_").is_some_and(|rest| !rest.is_empty() && rest.chars().all(|c| c.is_ascii_alphanumeric()))
}

fn clip(text: &str, max: usize) -> String {
    match text.char_indices().nth(max) {
        Some((at, _)) => format!("{}…", &text[..at]),
        None => text.to_string(),
    }
}

#[derive(Debug, Default, PartialEq)]
pub struct Outcome {
    pub text: String,
    pub session_id: Option<String>,
    tools: usize,
    error: Option<String>,
}

/// Takes in one line of `--format json` output, and returns what the chat should show for it.
fn read_event(line: &str, outcome: &mut Outcome) -> Option<Value> {
    let event: Value = serde_json::from_str(line).ok()?;
    if let Some(id) = event["sessionID"].as_str().filter(|id| valid_session(id)) {
        outcome.session_id = Some(id.to_string());
    }
    let mut shown = match event["type"].as_str()? {
        "text" => {
            let text = event["part"]["text"].as_str()?.trim();
            if text.is_empty() {
                return None;
            }
            if !outcome.text.is_empty() {
                outcome.text.push_str("\n\n");
            }
            outcome.text.push_str(text);
            json!({ "kind": "text", "text": text })
        }
        "tool_use" => {
            outcome.tools += 1;
            let part = &event["part"];
            let state = &part["state"];
            let title = ["command", "filePath", "pattern", "url"]
                .iter()
                .find_map(|key| state["input"][key].as_str())
                .or_else(|| state["title"].as_str())
                .unwrap_or("");
            json!({
                "kind": "tool",
                "tool": part["tool"].as_str().unwrap_or("tool"),
                "title": clip(title, 160),
                "failed": state["status"] == "error",
                "error": state["error"].as_str().map(|e| clip(e, 300)),
            })
        }
        "error" => {
            let error = &event["error"];
            let message = error["data"]["message"].as_str().or_else(|| error["name"].as_str()).unwrap_or("unknown error");
            outcome.error = Some(clip(message, 600));
            return None;
        }
        // Every event carries the session, so a stopped run can still be continued.
        _ => json!({ "kind": "progress" }),
    };
    shown["sessionId"] = json!(outcome.session_id);
    Some(shown)
}

/// One headless turn.
pub struct RunSpec {
    pub bin: PathBuf,
    pub workdir: PathBuf,
    pub prompt: String,
    /// Continue this OpenCode session.
    pub session_id: Option<String>,
    pub access: Access,
    /// Extra environment for the process (tests isolate OpenCode's own folders with it).
    pub env: Vec<(String, String)>,
}

impl RunSpec {
    fn command(&self, config: &str, args: &[&str]) -> Command {
        let mut command = Command::new(&self.bin);
        command
            .args(args)
            .current_dir(&self.workdir)
            .envs(self.env.iter().map(|(k, v)| (k, v)))
            // OpenCode 1.19 takes the project from PWD, not from the working directory. An app
            // started from a shell inherits that shell's PWD, which would send it to the wrong folder.
            .env("PWD", &self.workdir)
            .env("OPENCODE_CONFIG_CONTENT", config)
            .env("OPENCODE_DISABLE_AUTOUPDATE", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .hidden();
        // Its own process group, so that stopping it also stops what it started.
        #[cfg(unix)]
        command.process_group(0);
        command
    }
}

fn end_process(pid: Option<u32>) {
    let Some(pid) = pid else { return };
    #[cfg(unix)]
    {
        let _ = std::process::Command::new("kill").args(["-KILL", "--", &format!("-{pid}")]).output();
    }
    kill_tree(pid);
}

async fn confirm_agent(spec: &RunSpec, config: &str, agent: &str, cancel: &CancellationToken) -> Result<(), String> {
    let child = spec.command(config, &["agent", "list"]).spawn().map_err(|e| format!("Could not start OpenCode: {e}"))?;
    let pid = child.id();
    let output = tokio::select! {
        output = tokio::time::timeout(AGENT_LIST_TIMEOUT, child.wait_with_output()) => match output {
            Ok(output) => output.map_err(|e| e.to_string())?,
            Err(_) => {
                end_process(pid);
                return Err("OpenCode did not answer. Run `opencode` in a terminal to see why.".into());
            }
        },
        _ = cancel.cancelled() => {
            end_process(pid);
            return Err(STOPPED.into());
        }
    };
    let listed = strip_ansi(&String::from_utf8_lossy(&output.stdout));
    if listed.lines().any(|line| line.starts_with(&format!("{agent} ("))) {
        return Ok(());
    }
    let why = strip_ansi(&String::from_utf8_lossy(&output.stderr));
    Err(format!(
        "OpenCode did not accept DLWAY's permission settings, so nothing was run. {}",
        clip(why.trim(), 600)
    ))
}

/// Runs the turn, handing each thing to show to `show`.
pub async fn run(spec: RunSpec, cancel: CancellationToken, mut show: impl FnMut(Value)) -> Result<Outcome, String> {
    let agent = format!("dlway-{}", uuid::Uuid::new_v4().simple());
    let existing = std::env::var("OPENCODE_CONFIG_CONTENT").ok();
    let config = config_content(existing.as_deref(), &agent, spec.access);
    confirm_agent(&spec, &config, &agent, &cancel).await?;

    let mut args = vec!["run", "--format", "json", "--agent", agent.as_str()];
    if let Some(id) = spec.session_id.as_deref().filter(|id| valid_session(id)) {
        args.extend(["--session", id]);
    }
    let mut child = spec
        .command(&config, &args)
        .stdin(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Could not start OpenCode: {e}"))?;
    let pid = child.id();

    // Written from its own task: a long prompt must not stall the reading of the output.
    let mut stdin = child.stdin.take().ok_or("No input pipe")?;
    let prompt = spec.prompt.clone();
    tokio::spawn(async move {
        let _ = stdin.write_all(prompt.as_bytes()).await;
        let _ = stdin.shutdown().await;
    });

    // stderr: kept for error messages, and watched for the two things that must end the run.
    let abort = CancellationToken::new();
    let stderr_text = Arc::new(Mutex::new(String::new()));
    let stderr = child.stderr.take().ok_or("No error pipe")?;
    let stderr_task = tokio::spawn({
        let (abort, kept) = (abort.clone(), stderr_text.clone());
        async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let line = strip_ansi(&line);
                if line.contains("Falling back to default agent") || line.contains("Permission required") {
                    abort.cancel();
                }
                let mut kept = kept.lock().unwrap_or_else(|e| e.into_inner());
                kept.push_str(&line);
                kept.push('\n');
                if kept.len() > STDERR_KEPT {
                    let mut from = kept.len() - STDERR_KEPT;
                    while !kept.is_char_boundary(from) {
                        from += 1;
                    }
                    kept.drain(..from);
                }
            }
        }
    });
    let stderr_tail = || stderr_text.lock().unwrap_or_else(|e| e.into_inner()).trim().to_string();

    let mut lines = BufReader::new(child.stdout.take().ok_or("No output pipe")?).lines();
    let mut outcome = Outcome::default();
    let mut heard = false;
    let mut deadline = Instant::now() + FIRST_OUTPUT_TIMEOUT;
    loop {
        let stop_because = tokio::select! {
            biased;
            _ = cancel.cancelled() => STOPPED.to_string(),
            _ = abort.cancelled() => format!("OpenCode would not have kept to DLWAY's permission settings, so it was stopped. {}", stderr_tail()),
            line = lines.next_line() => match line {
                Ok(Some(line)) => {
                    heard = true;
                    deadline = Instant::now() + IDLE_TIMEOUT;
                    if let Some(shown) = read_event(line.trim(), &mut outcome) {
                        show(shown);
                    }
                    continue;
                }
                _ => break,
            },
            _ = tokio::time::sleep_until(deadline) => {
                let minutes = if heard { IDLE_TIMEOUT } else { FIRST_OUTPUT_TIMEOUT }.as_secs() / 60;
                format!("OpenCode sent nothing for {minutes} minutes, so it was stopped. Check its model and sign-in by running `opencode` in a terminal. {}", stderr_tail())
            }
        };
        end_process(pid);
        let _ = child.kill().await;
        return Err(stop_because);
    }

    let status = tokio::time::timeout(Duration::from_secs(30), child.wait()).await;
    if status.is_err() {
        end_process(pid);
    }
    let _ = tokio::time::timeout(Duration::from_secs(5), stderr_task).await;
    if let Some(error) = outcome.error.take() {
        return Err(error);
    }
    let failed = matches!(status, Ok(Ok(s)) if !s.success());
    // Some failures (a model that does not exist) exit with 0 and only write to stderr.
    if failed || (outcome.text.is_empty() && outcome.tools == 0) {
        let why = stderr_tail();
        if failed || !why.is_empty() {
            return Err(format!("OpenCode failed. {why}"));
        }
    }
    Ok(outcome)
}

/// The run in progress, if any.
static RUNNING: Mutex<Option<CancellationToken>> = Mutex::new(None);

/// Ends the run in progress. Part of the app's Stop button.
pub fn stop_current() {
    if let Some(token) = RUNNING.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
        token.cancel();
    }
}

#[tauri::command]
pub async fn opencode_status() -> Result<Value, String> {
    let Some(bin) = find_opencode() else {
        return Ok(json!({
            "available": false,
            "reason": "OpenCode is not installed. Install it (npm install -g opencode-ai), sign in with `opencode auth login`, then check again. Or set OPENCODE_BIN to its path.",
        }));
    };
    let mut command = Command::new(&bin);
    command.arg("--version").stdin(Stdio::null()).kill_on_drop(true).hidden();
    let path = bin.to_string_lossy().into_owned();
    let version = match tokio::time::timeout(Duration::from_secs(30), command.output()).await {
        Ok(Ok(out)) if out.status.success() => String::from_utf8_lossy(&out.stdout).trim().to_string(),
        _ => return Ok(json!({ "available": false, "path": path, "reason": "OpenCode was found but did not report a version." })),
    };
    if !supported(&version) {
        return Ok(json!({
            "available": false, "path": path, "version": version,
            "reason": format!("DLWAY works with OpenCode 1.x; this is {version}."),
        }));
    }
    Ok(json!({ "available": true, "path": path, "version": version }))
}

fn project_dir(root: Option<PathBuf>) -> Result<PathBuf, String> {
    root.filter(|r| Path::new(r).is_dir())
        .ok_or_else(|| "Open a folder first: OpenCode works inside a project.".to_string())
}

/// Runs one turn in the open project, streaming `opencode-stream` events to the frontend.
#[tauri::command]
pub async fn opencode_run(
    app: AppHandle,
    state: State<'_, EditorState>,
    prompt: String,
    session_id: Option<String>,
    access: Access,
) -> Result<Value, String> {
    let status = opencode_status().await?;
    if status["available"] != true {
        return Err(status["reason"].as_str().unwrap_or("OpenCode is not available").to_string());
    }
    let bin = PathBuf::from(status["path"].as_str().ok_or("OpenCode is not available")?);
    let workdir = project_dir(state.editor.active_root.lock().await.clone())?;

    let cancel = CancellationToken::new();
    {
        let mut running = RUNNING.lock().unwrap_or_else(|e| e.into_inner());
        if running.as_ref().is_some_and(|t| !t.is_cancelled()) {
            return Err("OpenCode is still working on the previous request.".into());
        }
        *running = Some(cancel.clone());
    }
    let spec = RunSpec { bin, workdir, prompt, session_id, access, env: Vec::new() };
    let result = run(spec, cancel.clone(), |event| {
        let _ = app.emit("opencode-stream", event);
    })
    .await;
    // Marks this run as over, whichever way it ended.
    cancel.cancel();
    result.map(|o| json!({ "text": o.text, "sessionId": o.session_id }))
}

#[tauri::command]
pub fn opencode_stop() {
    stop_current();
}

#[cfg(test)]
#[path = "opencode_bridge_tests.rs"]
mod tests;
