//! The Python processes behind the Studio's code runner: one `kernel.py` per Studio page that asks for
//! Python, kept alive so variables persist between runs. Lines in and out are JSON (see kernel.py).

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use super::exec::{py_command, Env};
use super::ops::kill_tree;

pub const SCRIPT: &str = include_str!("kernel.py");

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Event {
    /// One JSON message from the kernel.
    Message(String),
    /// A line the kernel or a library wrote to its error output (not a protocol message).
    Log(String),
    /// The process ended.
    Exit(Option<i32>),
}

struct Running {
    pid: u32,
    stdin: Mutex<Option<ChildStdin>>,
}

#[derive(Default)]
pub struct Kernels {
    running: Mutex<HashMap<String, Arc<Running>>>,
}

fn script_path(home: &Path) -> Result<std::path::PathBuf, String> {
    let dir = home.join("kernel");
    std::fs::create_dir_all(&dir).map_err(|e| format!("The Python helper folder could not be made: {e}"))?;
    let path = dir.join("dlway_kernel.py");
    if std::fs::read_to_string(&path).map(|existing| existing != SCRIPT).unwrap_or(true) {
        std::fs::write(&path, SCRIPT).map_err(|e| format!("The Python helper could not be saved: {e}"))?;
    }
    Ok(path)
}

impl Kernels {
    pub fn is_running(&self, id: &str) -> bool {
        self.running.lock().unwrap().contains_key(id)
    }

    /// Starts a kernel with `env`'s Python, in `cwd`. `on_event` is called from reader threads.
    pub fn start(self: &Arc<Self>, id: &str, env: &Env, home: &Path, cwd: &Path, on_event: impl Fn(Event) + Send + Sync + 'static) -> Result<(), String> {
        self.stop(id);
        let script = script_path(home)?;
        let script = script.to_string_lossy().into_owned();
        let mut command = py_command(env, "python", &["-u", "-X", "utf8", &script], home);
        command.current_dir(cwd).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut child: Child = command.spawn().map_err(|e| format!("Python could not be started ({}): {e}", env.python.display()))?;
        let stdin = child.stdin.take();
        let stdout = child.stdout.take().ok_or("The Python process has no output.")?;
        let stderr = child.stderr.take().ok_or("The Python process has no error output.")?;
        let running = Arc::new(Running { pid: child.id(), stdin: Mutex::new(stdin) });
        self.running.lock().unwrap().insert(id.to_string(), running.clone());

        let on_event = Arc::new(on_event);
        let out_events = on_event.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if !line.is_empty() {
                    out_events(Event::Message(line));
                }
            }
        });
        let err_events = on_event.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                err_events(Event::Log(line));
            }
        });
        let this = Arc::clone(self);
        let id = id.to_string();
        std::thread::spawn(move || {
            let code = loop {
                match child.try_wait() {
                    Ok(Some(status)) => break status.code(),
                    Ok(None) => std::thread::sleep(Duration::from_millis(200)),
                    Err(_) => break None,
                }
            };
            // Only forget the kernel if it is still this one (a restart may have replaced it).
            let mut map = this.running.lock().unwrap();
            if map.get(&id).map(|r| Arc::ptr_eq(r, &running)).unwrap_or(false) {
                map.remove(&id);
            }
            drop(map);
            on_event(Event::Exit(code));
        });
        Ok(())
    }

    /// Sends one JSON request.
    pub fn send(&self, id: &str, json_line: &str) -> Result<(), String> {
        let running = self.running.lock().unwrap().get(id).cloned().ok_or("Python is not running. Start it again.")?;
        let mut stdin = running.stdin.lock().unwrap();
        let pipe = stdin.as_mut().ok_or("Python is shutting down.")?;
        pipe.write_all(json_line.trim_end().as_bytes()).and_then(|_| pipe.write_all(b"\n")).and_then(|_| pipe.flush()).map_err(|_| "Python stopped and cannot take more work. Start it again.".to_string())
    }

    pub fn stop(&self, id: &str) {
        if let Some(running) = self.running.lock().unwrap().remove(id) {
            running.stdin.lock().unwrap().take();
            kill_tree(running.pid);
        }
    }

    pub fn stop_all(&self) {
        let ids: Vec<String> = self.running.lock().unwrap().keys().cloned().collect();
        for id in ids {
            self.stop(&id);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::Kind;
    use std::sync::mpsc;

    fn system_env() -> Option<Env> {
        let python = which::which("python").or_else(|_| which::which("python3")).ok()?;
        if python.to_string_lossy().to_lowercase().contains("windowsapps") {
            return None;
        }
        let (prefix, kind) = super::super::discover::classify(&python);
        let _ = kind;
        Some(Env { prefix, python, kind: Kind::System })
    }

    struct Session {
        kernels: Arc<Kernels>,
        messages: mpsc::Receiver<serde_json::Value>,
    }

    impl Session {
        fn start() -> Option<Session> {
            let env = system_env()?;
            let home = std::env::temp_dir().join(format!("dlway-kernel-home-{}", uuid::Uuid::new_v4()));
            let (tx, rx) = mpsc::channel();
            let kernels = Arc::new(Kernels::default());
            let tx = Mutex::new(tx);
            kernels
                .start("t", &env, &home, &std::env::temp_dir(), move |event| {
                    if let Event::Message(line) = event {
                        if let Ok(value) = serde_json::from_str(&line) {
                            let _ = tx.lock().unwrap().send(value);
                        }
                    }
                })
                .unwrap();
            let session = Session { kernels, messages: rx };
            assert_eq!(session.next()["type"], "ready");
            Some(session)
        }

        fn next(&self) -> serde_json::Value {
            self.messages.recv_timeout(Duration::from_secs(20)).expect("the kernel answered")
        }

        /// Messages up to and including the first one of `kind` for request `id`.
        fn until(&self, kind: &str) -> Vec<serde_json::Value> {
            let mut seen = Vec::new();
            loop {
                let message = self.next();
                let done = message["type"] == kind;
                seen.push(message);
                if done {
                    return seen;
                }
            }
        }

        fn send(&self, json: serde_json::Value) {
            self.kernels.send("t", &json.to_string()).unwrap();
        }
    }

    impl Drop for Session {
        fn drop(&mut self) {
            self.kernels.stop("t");
        }
    }

    #[test]
    fn runs_code_keeps_variables_and_reports_errors() {
        let Some(session) = Session::start() else { return };
        session.send(serde_json::json!({"type": "run", "id": 1, "code": "x = 40\nprint('hello')\nprint(x + 2)"}));
        let messages = session.until("done");
        let output: Vec<&str> = messages.iter().filter(|m| m["type"] == "output").map(|m| m["text"].as_str().unwrap()).collect();
        assert_eq!(output, vec!["hello", "42"]);

        session.send(serde_json::json!({"type": "run", "id": 2, "code": "print(x * 2)", "captureVar": "x"}));
        let messages = session.until("done");
        assert!(messages.iter().any(|m| m["type"] == "output" && m["text"] == "80"));
        let data = messages.iter().find(|m| m["type"] == "data-result").unwrap();
        assert_eq!(data["data"], 40);

        session.send(serde_json::json!({"type": "run", "id": 3, "code": "1 / 0"}));
        let messages = session.until("done");
        let error = messages.iter().find(|m| m["type"] == "error").unwrap()["text"].as_str().unwrap();
        assert!(error.contains("ZeroDivisionError"), "{error}");
        assert!(!error.contains("dlway_kernel.py"), "the helper's own frame is hidden: {error}");
    }

    #[test]
    fn top_level_await_works_and_streams_carry_no_run_id() {
        let Some(session) = Session::start() else { return };
        session.send(serde_json::json!({"type": "run", "id": 5, "code": "import asyncio\nasync def f():\n    await asyncio.sleep(0.01)\n    return 7\nprint(await f())"}));
        let messages = session.until("done");
        let printed = messages.iter().find(|m| m["type"] == "output").unwrap();
        assert_eq!(printed["text"], "7");
        assert!(printed.get("id").is_none(), "output is not tied to a run, as in the Pyodide worker");
        assert_eq!(messages.last().unwrap()["id"], 5);
    }

    #[test]
    fn data_in_and_data_out_round_trip() {
        let Some(session) = Session::start() else { return };
        session.send(serde_json::json!({"type": "run", "id": 1, "code": "out = [r['a'] * 2 for r in df]", "dataIn": [{"a": 1}, {"a": 2}], "dataInName": "df", "captureVar": "out"}));
        let messages = session.until("done");
        assert_eq!(messages.iter().find(|m| m["type"] == "data-result").unwrap()["data"], serde_json::json!([2, 4]));
    }

    #[test]
    fn checks_syntax_and_finds_missing_modules_while_idle() {
        let Some(session) = Session::start() else { return };
        session.send(serde_json::json!({"type": "check-syntax", "id": 7, "code": "def f(:\n  pass"}));
        let reply = session.until("syntax-check-result").pop().unwrap();
        assert_eq!(reply["id"], 7);
        assert_eq!(reply["error"]["line"], 1);
        session.send(serde_json::json!({"type": "check-syntax", "id": 8, "code": "x = 1"}));
        assert!(session.until("syntax-check-result").pop().unwrap()["error"].is_null());
        session.send(serde_json::json!({"type": "missing", "id": 9, "code": "import json\nimport os.path\nimport dlway_surely_not_installed_zz\nfrom another_missing_zz import y"}));
        let reply = session.until("missing-result").pop().unwrap();
        assert_eq!(reply["missing"], serde_json::json!(["another_missing_zz", "dlway_surely_not_installed_zz"]));
    }

    /// On Windows a pending read of the stdin pipe blocked every subprocess start (they duplicate the standard
    /// handles), so `import numpy` hung; the kernel now reads a private copy of the pipe.
    #[test]
    fn code_that_starts_a_subprocess_does_not_hang() {
        let Some(session) = Session::start() else { return };
        session.send(serde_json::json!({"type": "run", "id": 1, "code": "import subprocess, sys\nprint(subprocess.run([sys.executable, '-c', 'print(5)'], capture_output=True, text=True).stdout.strip())"}));
        let messages = session.until("done");
        assert!(messages.iter().any(|m| m["type"] == "output" && m["text"] == "5"), "{messages:?}");
    }

    #[test]
    fn an_interrupt_stops_running_code_and_the_kernel_keeps_working() {
        let Some(session) = Session::start() else { return };
        session.send(serde_json::json!({"type": "run", "id": 1, "code": "import time\nprint('started', flush=True)\nwhile True:\n    time.sleep(0.05)"}));
        loop {
            if session.next()["text"] == "started" {
                break;
            }
        }
        session.send(serde_json::json!({"type": "interrupt"}));
        let messages = session.until("done");
        assert!(messages.iter().any(|m| m["type"] == "error" && m["text"].as_str().unwrap_or("").contains("KeyboardInterrupt")));
        session.send(serde_json::json!({"type": "run", "id": 2, "code": "print('still alive')"}));
        assert!(session.until("done").iter().any(|m| m["text"] == "still alive"));
    }

    #[test]
    fn stopping_ends_the_process_and_reports_the_exit() {
        let Some(env) = system_env() else { return };
        let home = std::env::temp_dir().join(format!("dlway-kernel-home-{}", uuid::Uuid::new_v4()));
        let (tx, rx) = mpsc::channel();
        let tx = Mutex::new(tx);
        let kernels = Arc::new(Kernels::default());
        kernels.start("k", &env, &home, &std::env::temp_dir(), move |event| {
            let _ = tx.lock().unwrap().send(event);
        }).unwrap();
        assert!(kernels.is_running("k"));
        loop {
            if matches!(rx.recv_timeout(Duration::from_secs(20)).unwrap(), Event::Message(_)) {
                break;
            }
        }
        kernels.stop("k");
        assert!(!kernels.is_running("k"));
        let mut exited = false;
        while let Ok(event) = rx.recv_timeout(Duration::from_secs(10)) {
            if matches!(event, Event::Exit(_)) {
                exited = true;
                break;
            }
        }
        assert!(exited, "the exit was reported");
        assert!(kernels.send("k", "{}").is_err());
    }
}
