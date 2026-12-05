//! The agent's tool loop for a local Ollama model (docs/native-port/14 step 4).
//!
//! `autonomous_loop` had become a single completion, so the agent never saw a tool: the IDE sends its tool schemas
//! (`src/tool_registry.ts`, the `dlway_*` Studio tools among them) and they were dropped. With a local Ollama model the
//! loop is now: send the conversation and the tools to `/api/chat`, stream the text into the chat, run each tool the
//! model calls in the window (`executeToolCall`, through the request queue the IDE polls while the agent runs, since
//! the event stream does not reach the webview), give the results back, and repeat until the model answers without a
//! tool. Tools that change files or run commands ask first, unless the mode accepts everything.
//!
//! Local models have small context windows: they get the tools in `OLLAMA_ESSENTIAL_TOOLS` and the `dlway_*` ones,
//! long tool results are cut, and `num_ctx` is set from the request's size (in steps, so the model is not reloaded on
//! every turn).

use anyhow::{anyhow, Result};
use futures::StreamExt;
use serde_json::{json, Value};
use std::time::Duration;

use super::sentient::{Sentient, OLLAMA_ESSENTIAL_TOOLS};
use super::types::*;
use crate::tool_invoker::{classify_tool, ToolLevel};

/// How many model turns one request may take.
const MAX_TURNS: usize = 24;
/// The longest tool result a local model is given.
const MAX_RESULT_CHARS: usize = 8_000;
/// Tokens a reply may take.
const NUM_PREDICT: i32 = 2_048;
/// How long a tool may take, the person's approval included.
const TOOL_TIMEOUT: Duration = Duration::from_secs(15 * 60);

/// The name of a tool schema, in the OpenAI (`function.name`) or Anthropic (`name`) shape.
fn schema_name(schema: &Value) -> Option<&str> {
    schema.pointer("/function/name").or_else(|| schema.get("name")).and_then(Value::as_str)
}

/// The tools a local model is given: the essential ones and DLWAY's own.
pub(crate) fn local_tool_set(tools: &[Value]) -> Vec<Value> {
    tools
        .iter()
        .filter(|schema| {
            schema_name(schema).is_some_and(|name| name.starts_with("dlway_") || OLLAMA_ESSENTIAL_TOOLS.contains(&name))
        })
        .cloned()
        .collect()
}

/// Whether a tool asks the person first, and how strongly: "dangerous" runs code or changes history, "caution" writes.
/// `dlway_*` tools that change the project ask in the window themselves (`askToRun`).
pub(crate) fn approval_level(name: &str) -> Option<&'static str> {
    match name {
        "bash" | "git_push" | "mcp_call" | "skill_execute" => return Some("dangerous"),
        "file_write" | "file_edit" | "file_delete" | "notebook_edit" => return Some("caution"),
        _ => {}
    }
    match classify_tool(name) {
        ToolLevel::Dangerous => Some("dangerous"),
        ToolLevel::Caution => Some("caution"),
        ToolLevel::Safe => None,
    }
}

/// `num_ctx` for a request of `chars` characters: about three characters a token, room for the reply and for tool
/// results to come, in steps of 8K so the model is reloaded only when a conversation outgrows its window.
pub(crate) fn context_for(chars: usize) -> usize {
    let wanted = chars / 3 + NUM_PREDICT as usize + MAX_RESULT_CHARS / 3;
    let stepped = wanted.div_ceil(8_192).max(1) * 8_192;
    crate::ollama_offload::clamp_num_ctx(stepped.min(32_768))
}

/// A tool call a small model wrote as text instead of calling it: a JSON object (alone, or in ```json blocks) with the
/// tool's name under "name" or "tool" and its input under "arguments" or "parameters". Only when the call is most of the
/// reply (a reply that shows JSON as an example is not a call); the same call written twice counts once.
pub(crate) fn text_tool_call(content: &str, names: &[String]) -> Option<(String, Value)> {
    let trimmed = content.trim();
    let mut bodies: Vec<&str> = Vec::new();
    let mut outside = 0usize;
    let mut rest = trimmed;
    while let Some(start) = rest.find("```") {
        outside += rest[..start].trim().len();
        let after = &rest[start + 3..];
        let after = after.strip_prefix("json").unwrap_or(after);
        let end = after.find("```")?;
        bodies.push(after[..end].trim());
        rest = &after[end + 3..];
    }
    if bodies.is_empty() {
        bodies.push(trimmed);
    } else {
        outside += rest.trim().len();
    }
    if outside > 300 {
        return None;
    }
    let mut found: Option<(String, Value)> = None;
    for body in bodies {
        if !body.starts_with('{') {
            return None;
        }
        let value: Value = serde_json::from_str(body).ok()?;
        let name = value.get("name").or_else(|| value.get("tool")).and_then(Value::as_str)?;
        if !names.iter().any(|n| n == name) {
            return None;
        }
        let args = value
            .get("arguments")
            .or_else(|| value.get("parameters"))
            .or_else(|| value.get("input"))
            .cloned()
            .unwrap_or_else(|| json!({}));
        let args = match args {
            Value::String(text) => serde_json::from_str(&text).unwrap_or_else(|_| json!({})),
            other => other,
        };
        match &found {
            Some(first) if first.0 != name || first.1 != args => return None,
            Some(_) => {}
            None => found = Some((name.to_string(), args)),
        }
    }
    found
}

/// A call's arguments fitted to the tool's schema: a call wrapped again (`{"tool": name, "arguments": {...}}` as the
/// arguments) unwrapped, and a required key given under a shorter or longer name (`path` for `file_path`) renamed.
pub(crate) fn fit_arguments(name: &str, args: Value, schema: Option<&Value>) -> Value {
    let mut args = match args {
        Value::Object(map) => map,
        other => return other,
    };
    let wrapped_name = args.get("tool").or_else(|| args.get("name")).and_then(Value::as_str) == Some(name);
    let inner = args.get("arguments").or_else(|| args.get("parameters")).filter(|v| v.is_object()).cloned();
    if wrapped_name {
        if let Some(Value::Object(inner)) = inner {
            args = inner;
        }
    }
    let Some(parameters) = schema.and_then(|s| s.pointer("/function/parameters").or_else(|| s.get("input_schema"))) else {
        return Value::Object(args);
    };
    let properties: Vec<String> = parameters
        .get("properties")
        .and_then(Value::as_object)
        .map(|p| p.keys().cloned().collect())
        .unwrap_or_default();
    let required: Vec<String> = parameters
        .get("required")
        .and_then(Value::as_array)
        .map(|r| r.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
        .unwrap_or_default();
    let squash = |k: &str| k.replace(['_', '-'], "").to_lowercase();
    for key in required {
        if args.contains_key(&key) {
            continue;
        }
        let alias = args.keys().find(|given| {
            !properties.contains(given)
                && (key.ends_with(&format!("_{given}")) || given.ends_with(&format!("_{key}")) || squash(given) == squash(&key))
        });
        if let Some(alias) = alias.cloned() {
            if let Some(value) = args.remove(&alias) {
                args.insert(key, value);
            }
        }
    }
    Value::Object(args)
}

fn cut(text: &str, limit: usize) -> String {
    if text.chars().count() <= limit {
        return text.to_string();
    }
    let kept: String = text.chars().take(limit).collect();
    format!("{kept}\n… (cut: the result had {} characters)", text.chars().count())
}

/// A tool call as Ollama returns it: name and arguments (an object, or a JSON string from some templates).
fn parse_call(call: &Value) -> Option<(String, Value)> {
    let function = call.get("function")?;
    let name = function.get("name")?.as_str()?.to_string();
    let args = match function.get("arguments").cloned().unwrap_or_else(|| json!({})) {
        Value::String(text) => serde_json::from_str(&text).unwrap_or_else(|_| json!({})),
        Value::Null => json!({}),
        other => other,
    };
    Some((name, args))
}

impl Sentient {
    /// True when this request runs the tool loop: a local Ollama model on its own API, with tools, in the foreground.
    pub(crate) fn wants_tool_loop(&self, req: &AiRequest) -> bool {
        let provider = req.provider.to_lowercase();
        let ollama = provider == "ollama" || provider == "antigravity";
        let openai_compat = req.ollama_url.as_deref().is_some_and(|u| u.trim_end_matches('/').ends_with("/v1"));
        ollama
            && !openai_compat
            && req.tools.as_ref().is_some_and(|t| !t.is_empty())
            && self.silent_emits.load(std::sync::atomic::Ordering::SeqCst) == 0
    }

    /// Runs one tool in the window and waits for its result (or Stop, or the timeout).
    async fn run_in_window(&self, name: &str, args: &Value, level: Option<&str>, read_only: bool) -> String {
        let call_id = format!("tool-{}", uuid::Uuid::new_v4());
        let (tx, rx) = tokio::sync::oneshot::channel::<String>();
        if let Ok(mut senders) = self.tool_results.lock() {
            senders.insert(call_id.clone(), tx);
        }
        if let Ok(mut queue) = self.tool_requests.lock() {
            queue.push(json!({ "callId": call_id, "name": name, "arguments": args, "level": level, "readOnly": read_only }));
        }
        self.log_activity("ai-tool-call", json!({ "name": name, "args": args, "call_id": call_id }));
        let mut rx = rx;
        let started = std::time::Instant::now();
        let result = loop {
            tokio::select! {
                answer = &mut rx => break answer.unwrap_or_else(|_| "Error: the window did not answer".to_string()),
                _ = tokio::time::sleep(Duration::from_millis(250)) => {
                    if self.is_stopped() {
                        break "Stopped by the user.".to_string();
                    }
                    if started.elapsed() > TOOL_TIMEOUT {
                        break format!("Error: {name} did not finish within {} minutes", TOOL_TIMEOUT.as_secs() / 60);
                    }
                }
            }
        };
        if let Ok(mut senders) = self.tool_results.lock() {
            senders.remove(&call_id);
        }
        if let Ok(mut queue) = self.tool_requests.lock() {
            queue.retain(|r| r.get("callId").and_then(Value::as_str) != Some(call_id.as_str()));
        }
        self.log_activity("ai-tool-result", json!({ "name": name, "result": cut(&result, 2_000), "call_id": call_id }));
        result
    }

    /// The activity feed the IDE polls (`agent_activity_drain`), without the window event (the IDE shows the step).
    fn log_activity(&self, kind: &str, payload: Value) {
        if let Ok(mut log) = self.activity_log.lock() {
            if let Ok(line) = serde_json::to_string(&json!({ "kind": kind, "payload": payload })) {
                log.push(line);
                if log.len() > 1000 {
                    let drop = log.len() - 1000;
                    log.drain(0..drop);
                }
            }
        }
    }

    /// One streamed model turn: its text (also streamed into the chat) and the tools it called.
    async fn ollama_turn(&self, endpoint: &str, bearer: &str, body: &Value) -> Result<(String, Vec<Value>, Value)> {
        let mut request = self.client.post(endpoint).json(body);
        if !bearer.trim().is_empty() {
            request = request.bearer_auth(bearer.trim());
        }
        let response = request.send().await.map_err(|e| anyhow!("Ollama request failed: {e}"))?;
        if !response.status().is_success() {
            let text = response.text().await.unwrap_or_default();
            return Err(anyhow!("Ollama answered: {text}"));
        }
        let mut text = String::new();
        let mut calls = Vec::new();
        let mut last = Value::Null;
        let mut stream = response.bytes_stream();
        let mut line_buf = String::new();
        'stream: loop {
            if self.is_stopped() {
                break;
            }
            let chunk = match tokio::time::timeout(Duration::from_secs(300), stream.next()).await {
                Ok(Some(Ok(chunk))) => chunk,
                Ok(Some(Err(e))) => return Err(anyhow!("Ollama stream error: {e}")),
                Ok(None) => break,
                Err(_) => return Err(anyhow!("Ollama sent nothing for five minutes")),
            };
            line_buf.push_str(&String::from_utf8_lossy(&chunk));
            while let Some(pos) = line_buf.find('\n') {
                let line = line_buf[..pos].trim().to_string();
                line_buf.drain(..=pos);
                let Ok(value) = serde_json::from_str::<Value>(&line) else { continue };
                if let Some(error) = value.get("error").and_then(Value::as_str) {
                    return Err(anyhow!("Ollama: {error}"));
                }
                if let Some(thinking) = value.pointer("/message/thinking").and_then(Value::as_str) {
                    if !thinking.is_empty() {
                        self.emit_event("ai-thinking", json!({ "thought": thinking }));
                    }
                }
                if let Some(content) = value.pointer("/message/content").and_then(Value::as_str) {
                    if !content.is_empty() {
                        text.push_str(content);
                        if let Ok(mut b) = self.chat_stream_buf.lock() {
                            b.push_str(content);
                        }
                    }
                }
                if let Some(list) = value.pointer("/message/tool_calls").and_then(Value::as_array) {
                    calls.extend(list.iter().cloned());
                }
                if value.get("done").and_then(Value::as_bool) == Some(true) {
                    last = value;
                    break 'stream;
                }
            }
        }
        Ok((text, calls, last))
    }

    /// The agent's loop with a local Ollama model and the IDE's tools.
    pub(crate) async fn ollama_tool_loop(&self, req: AiRequest) -> Result<String> {
        self.reset_stop_signal();
        if let Ok(mut b) = self.chat_stream_buf.lock() {
            b.clear();
        }
        let endpoint = self.get_endpoint(&req.provider, &req);
        let base = normalize_ollama_base_url(&match req.ollama_url.clone() {
            Some(url) => url,
            None => self.ollama_url.lock().await.clone(),
        });
        let bearer = if req.provider.eq_ignore_ascii_case("ollama") { self.ollama_bearer_for_base(&base) } else { String::new() };
        let tools = local_tool_set(req.tools.as_deref().unwrap_or_default());
        let names: Vec<String> = tools.iter().filter_map(|t| schema_name(t).map(str::to_string)).collect();
        let read_only = matches!(
            req.mode.as_deref().map(|m| m.trim().to_lowercase()).as_deref(),
            Some("chat") | Some("planning") | Some("planning (source control)")
        );
        let mut messages = Self::build_ollama_messages(&req.messages, false, false);
        // The IDE's streaming placeholder: an empty assistant turn at the end.
        while messages.last().is_some_and(|m| {
            m["role"] == "assistant" && m["content"].as_str().unwrap_or("").trim().is_empty() && m.get("tool_calls").is_none()
        }) {
            messages.pop();
        }
        let tools_chars = serde_json::to_string(&tools).map(|s| s.len()).unwrap_or(0);
        let temperature = req.temperature.unwrap_or(0.3);
        let mut num_ctx = 0usize;
        // Everything the model wrote, turn by turn: the chat shows it as it streams, and the final reply (which replaces
        // the streamed text in the chat) is all of it.
        let mut said: Vec<String> = Vec::new();

        for turn in 0..MAX_TURNS {
            if let Some(message) = self.stopped_message() {
                said.push(message);
                return Ok(said.join("\n\n"));
            }
            let chars = serde_json::to_string(&messages).map(|s| s.len()).unwrap_or(0) + tools_chars;
            num_ctx = num_ctx.max(context_for(chars));
            let body = json!({
                "model": req.model,
                "messages": messages,
                "tools": tools,
                "stream": true,
                "keep_alive": crate::ollama_offload::keep_alive(),
                "options": { "temperature": temperature, "num_predict": NUM_PREDICT, "num_ctx": num_ctx },
            });
            let _permit = self.ollama_http_permit().await;
            let (text, mut calls, done) = self.ollama_turn(&endpoint, &bearer, &body).await?;
            drop(_permit);
            eprintln!(
                "[agent tool loop] turn {turn}: {} chars, {} tool calls, prompt {} tokens of {num_ctx}",
                text.len(),
                calls.len(),
                done.get("prompt_eval_count").and_then(Value::as_u64).unwrap_or(0)
            );
            let mut parsed: Vec<(String, Value)> = calls.iter().filter_map(parse_call).collect();
            let mut shown_text = text.clone();
            if parsed.is_empty() {
                if let Some(call) = text_tool_call(&text, &names) {
                    parsed.push(call);
                    shown_text.clear();
                    calls = vec![json!({ "function": { "name": parsed[0].0, "arguments": parsed[0].1 } })];
                }
            }
            if parsed.is_empty() {
                said.push(text);
                break;
            }
            if !shown_text.trim().is_empty() {
                said.push(shown_text.clone());
            }
            let mut assistant = json!({ "role": "assistant", "content": shown_text });
            assistant["tool_calls"] = json!(calls);
            messages.push(assistant);
            for (name, args) in parsed {
                let schema = tools.iter().find(|t| schema_name(t) == Some(name.as_str()));
                let args = fit_arguments(&name, args, schema);
                let level = approval_level(&name);
                let result = if !names.contains(&name) {
                    format!("Error: there is no tool called {name}. The tools are: {}", names.join(", "))
                } else {
                    self.run_in_window(&name, &args, level, read_only).await
                };
                messages.push(json!({ "role": "tool", "content": cut(&result, MAX_RESULT_CHARS), "tool_name": name }));
                if self.is_stopped() {
                    break;
                }
            }
            if let Ok(mut b) = self.chat_stream_buf.lock() {
                if !shown_text.trim().is_empty() {
                    b.push_str("\n\n");
                }
            }
            if turn + 1 == MAX_TURNS {
                let note = format!("Stopped after {MAX_TURNS} steps without a final answer.");
                if let Ok(mut b) = self.chat_stream_buf.lock() {
                    b.push_str(&note);
                }
                said.push(note);
            }
        }
        Ok(said.iter().map(|t| t.trim()).filter(|t| !t.is_empty()).collect::<Vec<_>>().join("\n\n"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_models_get_the_essential_and_dlway_tools() {
        let tools = vec![
            json!({ "type": "function", "function": { "name": "file_read" } }),
            json!({ "type": "function", "function": { "name": "dlway_inventory" } }),
            json!({ "type": "function", "function": { "name": "ai_pr_review" } }),
            json!({ "name": "dlway_open" }),
        ];
        let kept: Vec<_> = local_tool_set(&tools).iter().filter_map(|t| schema_name(t).map(str::to_string)).collect();
        assert_eq!(kept, ["file_read", "dlway_inventory", "dlway_open"]);
    }

    #[test]
    fn tools_that_change_things_ask() {
        assert_eq!(approval_level("bash"), Some("dangerous"));
        assert_eq!(approval_level("run_command"), Some("dangerous"));
        assert_eq!(approval_level("file_write"), Some("caution"));
        assert_eq!(approval_level("replace_file_content"), Some("caution"));
        assert_eq!(approval_level("file_read"), None);
        assert_eq!(approval_level("dlway_inventory"), None);
    }

    #[test]
    fn context_grows_in_steps() {
        let small = context_for(3_000);
        assert!(small >= 8_192 && small % 8_192 == 0);
        assert!(context_for(40_000) >= crate::ollama_offload::clamp_num_ctx(16_384));
        assert!(context_for(10_000_000) <= 32_768);
    }

    #[test]
    fn reads_a_tool_call_written_as_text() {
        let names = vec!["dlway_inventory".to_string()];
        let block = "```json\n{\"tool\": \"dlway_inventory\", \"arguments\": {\"asset_type\": \"dataset\"}}\n```";
        let (name, args) = text_tool_call(block, &names).unwrap();
        assert_eq!(name, "dlway_inventory");
        assert_eq!(args["asset_type"], "dataset");
        let plain = r#"{"name": "dlway_inventory", "parameters": "{\"kind\": \"design\"}"}"#;
        assert_eq!(text_tool_call(plain, &names).unwrap().1["kind"], "design");
        assert!(text_tool_call("{\"name\": \"rm_everything\"}", &names).is_none());
        assert!(text_tool_call("The datasets are Iris and MNIST.", &names).is_none());
        let explained = format!("Here is how a call looks, for reference, when you write your own agent. {}\n{block}\nThat is all; the rest of this answer explains it at some length so the block is only a small part.", "x".repeat(300));
        assert!(text_tool_call(&explained, &names).is_none());
    }

    #[test]
    fn reads_the_same_call_written_twice_once() {
        let names = vec!["file_write".to_string()];
        let call = "```json\n{\"name\": \"file_write\", \"arguments\": {\"file_path\": \"a.txt\", \"content\": \"hi\"}}\n```";
        let twice = format!("The tool name was wrong. Let's use file_write.\n\n{call}\n\nLet's try this again.\n{call}");
        assert_eq!(text_tool_call(&twice, &names).unwrap().1["file_path"], "a.txt");
        let other = call.replace("a.txt", "b.txt");
        assert!(text_tool_call(&format!("{call}\n{other}"), &names).is_none());
    }

    #[test]
    fn fits_arguments_to_the_schema() {
        let schema = json!({ "type": "function", "function": { "name": "file_write", "parameters": {
            "properties": { "file_path": {}, "content": {} }, "required": ["file_path", "content"] } } });
        let wrapped = json!({ "tool": "file_write", "arguments": { "file_path": "a.txt", "content": "hi" } });
        assert_eq!(fit_arguments("file_write", wrapped, Some(&schema)), json!({ "file_path": "a.txt", "content": "hi" }));
        let short = json!({ "path": "a.txt", "content": "hi" });
        assert_eq!(fit_arguments("file_write", short, Some(&schema)), json!({ "file_path": "a.txt", "content": "hi" }));
        let right = json!({ "file_path": "a.txt", "content": "hi", "path": "b.txt" });
        assert_eq!(fit_arguments("file_write", right.clone(), Some(&schema)), right);
        let camel = json!({ "datasetid": "iris" });
        let profile = json!({ "function": { "name": "p", "parameters": { "properties": { "datasetId": {} }, "required": ["datasetId"] } } });
        assert_eq!(fit_arguments("p", camel, Some(&profile)), json!({ "datasetId": "iris" }));
    }

    #[test]
    fn reads_ollama_tool_calls() {
        let call = json!({ "function": { "name": "dlway_profile_dataset", "arguments": { "datasetId": "iris" } } });
        assert_eq!(parse_call(&call).unwrap(), ("dlway_profile_dataset".to_string(), json!({ "datasetId": "iris" })));
        let stringy = json!({ "function": { "name": "file_read", "arguments": "{\"path\": \"a.py\"}" } });
        assert_eq!(parse_call(&stringy).unwrap().1["path"], "a.py");
    }
}
