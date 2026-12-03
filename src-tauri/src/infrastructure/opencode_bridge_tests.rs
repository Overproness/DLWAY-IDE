use super::*;

#[test]
fn nothing_is_ever_left_at_ask_and_the_wildcard_rule_comes_first() {
    for access in [Access::None, Access::Read, Access::Edit, Access::Full] {
        let text = permission_for(access).to_string();
        assert!(!text.contains("\"ask\""), "{text}");
        assert!(text.starts_with("{\"*\":"), "OpenCode applies the last match, so * must come first: {text}");
    }
    let read = permission_for(Access::Read).to_string();
    let (all, example) = (read.find("\"*.env.*\"").unwrap(), read.find("\"*.env.example\"").unwrap());
    assert!(all < example, "{read}");
}

#[test]
fn each_level_allows_only_what_it_says() {
    assert_eq!(permission_for(Access::None), json!({ "*": "deny" }));
    let read = permission_for(Access::Read);
    assert_eq!((read["*"].as_str(), read["edit"].as_str(), read["bash"].as_str()), (Some("deny"), None, None));
    let edit = permission_for(Access::Edit);
    assert_eq!((edit["*"].as_str(), edit["edit"].as_str(), edit["bash"].as_str()), (Some("deny"), Some("allow"), None));
    let full = permission_for(Access::Full);
    assert_eq!((full["*"].as_str(), full["question"].as_str()), (Some("allow"), Some("deny")));
}

#[test]
fn the_run_agent_joins_existing_inline_config() {
    let text = config_content(Some(r#"{"theme":"x","agent":{"mine":{"mode":"primary"}}}"#), "dlway-1", Access::Read);
    let config: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(config["theme"], "x");
    assert_eq!(config["agent"]["mine"]["mode"], "primary");
    assert_eq!(config["agent"]["dlway-1"]["permission"]["*"], "deny");
    let from_nothing: Value = serde_json::from_str(&config_content(Some("not json"), "dlway-2", Access::None)).unwrap();
    assert_eq!(from_nothing["agent"]["dlway-2"]["mode"], "primary");
}

#[test]
fn only_version_one_is_used() {
    assert!(supported("1.1.13\n") && supported("1.19.6"));
    for other in ["2.0.0", "0.0.0-beta-19271", "10.0", ""] {
        assert!(!supported(other), "{other}");
    }
}

#[test]
fn session_ids_are_checked_before_they_become_arguments() {
    assert!(valid_session("ses_dc671b602ffepDJou15oEkU58O"));
    for bad in ["ses_", "abc", "ses_a b", "ses_a&calc", "--share"] {
        assert!(!valid_session(bad), "{bad}");
    }
}

#[test]
fn events_become_chat_updates() {
    let mut outcome = Outcome::default();
    let start = read_event(r#"{"type":"step_start","sessionID":"ses_abc1","part":{}}"#, &mut outcome).unwrap();
    assert_eq!((start["kind"].as_str(), start["sessionId"].as_str()), (Some("progress"), Some("ses_abc1")));

    let text = read_event(r#"{"type":"text","sessionID":"ses_abc1","part":{"text":"Hello"}}"#, &mut outcome).unwrap();
    assert_eq!(text["text"], "Hello");
    read_event(r#"{"type":"text","sessionID":"ses_abc1","part":{"text":"Done."}}"#, &mut outcome);
    assert_eq!(outcome.text, "Hello\n\nDone.");

    let tool = read_event(
        r#"{"type":"tool_use","part":{"tool":"bash","state":{"status":"completed","title":"say hi","input":{"command":"echo hi"}}}}"#,
        &mut outcome,
    )
    .unwrap();
    assert_eq!((tool["tool"].as_str(), tool["title"].as_str(), tool["failed"].as_bool()), (Some("bash"), Some("echo hi"), Some(false)));

    assert!(read_event(r#"{"type":"error","error":{"name":"UnknownError","data":{"message":"no route"}}}"#, &mut outcome).is_none());
    assert_eq!(outcome.error.as_deref(), Some("no route"));
    assert!(read_event("not json", &mut outcome).is_none());
}

#[test]
fn colour_codes_are_removed() {
    assert_eq!(strip_ansi("\u{1b}[93m\u{1b}[1m! \u{1b}[0magent not found"), "! agent not found");
}

/// The whole bridge against a real `opencode` and a model server inside this test, so nothing
/// leaves the machine. Run with:
/// `cargo test --lib opencode_bridge -- --ignored` (set OPENCODE_BIN to try another version).
mod real_opencode {
    use super::*;
    use axum::{body::Bytes, routing::post, Router};

    async fn model(body: Bytes) -> ([(&'static str, &'static str); 1], String) {
        let request: Value = serde_json::from_slice(&body).unwrap_or_default();
        let messages = request["messages"].as_array().cloned().unwrap_or_default();
        let said = |role: &str| messages.iter().filter(|m| m["role"] == role).map(|m| m["content"].to_string()).collect::<String>();
        let has_tools = request["tools"].as_array().is_some_and(|t| !t.is_empty());
        let asked = said("user");
        if asked.contains("SLOW") && has_tools {
            tokio::time::sleep(Duration::from_secs(120)).await;
        }
        let chunk = |delta: Value, finish: Value| {
            format!(
                "data: {}\n\n",
                json!({ "id": "c", "object": "chat.completion.chunk", "created": 0, "model": "m1",
                        "choices": [{ "index": 0, "delta": delta, "finish_reason": finish }] })
            )
        };
        let mut reply = String::new();
        // Asks for a command and a file write even if they are not offered: refusing is the point.
        if asked.contains("TOOLTEST") && has_tools && said("tool").is_empty() {
            let calls = [
                ("bash", json!({ "command": "echo hi > shell-ran.txt", "description": "marker" })),
                ("write", json!({ "filePath": "edit-ran.txt", "content": "hi" })),
            ];
            reply.push_str(&chunk(json!({ "role": "assistant", "content": "Trying tools." }), Value::Null));
            for (index, (name, arguments)) in calls.iter().enumerate() {
                let call = json!({ "index": index, "id": format!("call_{index}"), "type": "function",
                                   "function": { "name": name, "arguments": arguments.to_string() } });
                reply.push_str(&chunk(json!({ "tool_calls": [call] }), Value::Null));
            }
            reply.push_str(&chunk(json!({}), json!("tool_calls")));
        } else {
            reply.push_str(&chunk(json!({ "role": "assistant", "content": "Hello from the test model." }), Value::Null));
            reply.push_str(&chunk(json!({}), json!("stop")));
        }
        reply.push_str("data: [DONE]\n\n");
        ([("content-type", "text/event-stream")], reply)
    }

    struct Project {
        root: tempfile::TempDir,
    }

    impl Project {
        /// A project whose own config tries to allow everything.
        fn new(port: u16) -> Self {
            let root = tempfile::tempdir().unwrap();
            let project = Self { root };
            std::fs::create_dir_all(project.dir()).unwrap();
            let config = json!({
                "provider": { "mock": { "npm": "@ai-sdk/openai-compatible", "name": "Mock",
                    "options": { "baseURL": format!("http://127.0.0.1:{port}/v1"), "apiKey": "x" },
                    "models": { "m1": { "name": "m1", "tool_call": true } } } },
                "model": "mock/m1", "small_model": "mock/m1",
                "permission": { "*": "allow", "bash": { "*": "allow" }, "edit": "allow" },
                "tools": { "bash": true, "write": true },
                "agent": { "build": { "permission": { "bash": "allow", "edit": "allow" } } }
            });
            std::fs::write(project.dir().join("opencode.json"), config.to_string()).unwrap();
            project
        }

        fn dir(&self) -> PathBuf {
            self.root.path().join("proj")
        }

        fn spec(&self, access: Access, prompt: &str, session_id: Option<String>) -> RunSpec {
            let own = |name: &str| self.root.path().join(name).to_string_lossy().into_owned();
            let mut env: Vec<(String, String)> = ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME"]
                .iter()
                .map(|key| (key.to_string(), own(key)))
                .collect();
            for key in ["OPENCODE_DISABLE_LSP_DOWNLOAD", "OPENCODE_DISABLE_CLAUDE_CODE"] {
                env.push((key.to_string(), "1".to_string()));
            }
            // Only this machine is reachable: a misread config must not send a prompt anywhere.
            for key in ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"] {
                env.push((key.to_string(), "http://127.0.0.1:9".to_string()));
            }
            env.push(("NO_PROXY".to_string(), "127.0.0.1,localhost".to_string()));
            // A stale PWD, as an app started from a shell has: the run must still use the project.
            let elsewhere = self.root.path().join("elsewhere");
            std::fs::create_dir_all(&elsewhere).unwrap();
            env.push(("PWD".to_string(), elsewhere.to_string_lossy().into_owned()));
            RunSpec {
                bin: find_opencode().expect("opencode is not installed"),
                workdir: self.dir(),
                prompt: prompt.to_string(),
                session_id,
                access,
                env,
            }
        }

        /// (a command ran, a file was written)
        fn effects(&self) -> (bool, bool) {
            (self.dir().join("shell-ran.txt").exists(), self.dir().join("edit-ran.txt").exists())
        }
    }

    async fn turn(spec: RunSpec) -> Result<Outcome, String> {
        run(spec, CancellationToken::new(), |_| {}).await
    }

    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "needs the opencode CLI installed"]
    async fn permissions_sessions_and_stop() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let app = Router::new().route("/v1/chat/completions", post(model));
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

        let read_only = Project::new(port);
        let first = turn(read_only.spec(Access::Read, "TOOLTEST please", None)).await.expect("read-only run");
        assert_eq!(read_only.effects(), (false, false), "read-only must not run commands or write");
        assert!(first.text.contains("Hello from the test model."), "{}", first.text);
        let session = first.session_id.expect("a session id");

        let again = turn(read_only.spec(Access::Read, "and again", Some(session.clone()))).await.expect("resumed run");
        assert_eq!(again.session_id.as_deref(), Some(session.as_str()), "the conversation continues");

        let files_only = Project::new(port);
        turn(files_only.spec(Access::Edit, "TOOLTEST please", None)).await.expect("edit run");
        assert_eq!(files_only.effects(), (false, true), "edit writes files but runs no command");

        let everything = Project::new(port);
        turn(everything.spec(Access::Full, "TOOLTEST please", None)).await.expect("full run");
        assert_eq!(everything.effects(), (true, true), "full access does both");

        let spec = read_only.spec(Access::Read, "hi", None);
        let refused = confirm_agent(&spec, "{}", "dlway-not-there", &CancellationToken::new()).await;
        assert!(refused.unwrap_err().contains("did not accept"), "a missing agent must stop the run");

        let cancel = CancellationToken::new();
        let stopper = cancel.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(20)).await;
            stopper.cancel();
        });
        let started = std::time::Instant::now();
        let stopped = run(read_only.spec(Access::Read, "SLOW", None), cancel, |_| {}).await;
        assert_eq!(stopped.unwrap_err(), STOPPED);
        assert!(started.elapsed() < Duration::from_secs(60), "stop took {:?}", started.elapsed());
    }
}
