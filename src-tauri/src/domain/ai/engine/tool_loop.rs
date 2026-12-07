//! The agent's tool loop (docs/native-port/14 step 4, 19 part C).
//!
//! `autonomous_loop` had become a single completion, so the agent never saw a tool: the IDE sends its tool schemas
//! (`src/tool_registry.ts`, the `dlway_*` Studio tools among them) and they were dropped. Now the loop is: send the
//! conversation and the tools to the model, stream the text into the chat, run each tool the model calls in the window
//! (`executeToolCall`, through the request queue the IDE polls while the agent runs, since the event stream does not
//! reach the webview), give the results back, and repeat until the model answers without a tool. Tools that change
//! files or run commands ask first, unless the mode accepts everything.
//!
//! One loop, three wire formats (`wire.rs`): a local Ollama on its own API, OpenAI's chat completions (OpenAI, Gemini's
//! compatible endpoint, any `/v1` endpoint) and Anthropic's Messages. Local models have small context windows: they get
//! the tools in `OLLAMA_ESSENTIAL_TOOLS` and the `dlway_*` ones, long tool results are cut short, and `num_ctx` is set
//! from the request's size (in steps, so the model is not reloaded on every turn). Cloud models get every tool the IDE
//! sends and longer results.

use anyhow::{anyhow, Result};
use futures::StreamExt;
use serde_json::{json, Value};
use std::time::Duration;

use super::sentient::{Sentient, OLLAMA_ESSENTIAL_TOOLS};
use super::types::*;
use super::wire::{assistant_turn, cloud_body, history, schema_name, tool_names, tool_results, wire_tool, Call, Piece, Reader, Turn, Wire};
use crate::tool_invoker::{classify_tool, ToolLevel};

/// How many model turns one request may take.
const MAX_TURNS: usize = 24;
/// The longest tool result a local model is given, and a cloud model.
const MAX_RESULT_CHARS: usize = 8_000;
const CLOUD_RESULT_CHARS: usize = 30_000;
/// Tokens a reply may take.
const NUM_PREDICT: i32 = 2_048;
/// How long a tool may take, the person's approval included.
const TOOL_TIMEOUT: Duration = Duration::from_secs(15 * 60);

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

/// The sentence for a reply that was not a success: the provider's own message when it gave one.
fn error_sentence(provider: &str, status: reqwest::StatusCode, body: &str) -> String {
    let said = serde_json::from_str::<Value>(body)
        .ok()
        .and_then(|v| {
            v.pointer("/error/message")
                .or_else(|| v.get("error"))
                .or_else(|| v.get("message"))
                .or_else(|| v.pointer("/0/error/message"))
                .and_then(Value::as_str)
                .map(str::to_owned)
        })
        .unwrap_or_else(|| cut(body.trim(), 400));
    format!("{provider} answered {}: {said}", status.as_u16())
}

/// What a provider is called in a sentence.
fn provider_name(provider: &str) -> &'static str {
    match provider.to_lowercase().as_str() {
        "anthropic" => "Anthropic",
        "google" | "gemini" => "Google",
        "openai" => "OpenAI",
        _ => "Ollama",
    }
}

impl Sentient {
    /// The wire the agent's loop speaks with this request's provider, when it has one. Providers the engine reaches by another path (the gateways that
    /// take the system prompt apart, Claude Opus 4.8 on one) answer in one completion, as before.
    pub(crate) fn wire_for(&self, req: &AiRequest) -> Option<Wire> {
        if is_opus_48_model(&req.model) {
            return None;
        }
        let compatible = req.ollama_url.as_deref().is_some_and(|u| u.trim_end_matches('/').ends_with("/v1"));
        match req.provider.to_lowercase().as_str() {
            "ollama" | "antigravity" => Some(if compatible { Wire::OpenAi } else { Wire::Ollama }),
            "openai" | "google" | "gemini" => Some(Wire::OpenAi),
            "anthropic" => Some(Wire::Anthropic),
            _ => None,
        }
    }

    /// True when this request runs the tool loop: it has tools, runs in the foreground, and the provider has a wire.
    pub(crate) fn wants_tool_loop(&self, req: &AiRequest) -> bool {
        req.tools.as_ref().is_some_and(|t| !t.is_empty()) && self.silent_emits.load(std::sync::atomic::Ordering::SeqCst) == 0 && self.wire_for(req).is_some()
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
    async fn model_turn(&self, wire: Wire, request: reqwest::RequestBuilder, body: &Value, provider: &str, silence: Duration) -> Result<Turn> {
        let name = provider_name(provider);
        let response = request.json(body).send().await.map_err(|e| anyhow!("{name} request failed: {e}"))?;
        let status = response.status();
        if !status.is_success() {
            let text = response.text().await.unwrap_or_default();
            return Err(anyhow!("{}", error_sentence(name, status, &text)));
        }
        let mut reader = Reader::new(wire);
        let mut stream = response.bytes_stream();
        // Bytes up to each line ending, so a character split between two chunks is not broken.
        let mut pending: Vec<u8> = Vec::new();
        'stream: loop {
            if self.is_stopped() {
                break;
            }
            let chunk = match tokio::time::timeout(silence, stream.next()).await {
                Ok(Some(Ok(chunk))) => chunk,
                Ok(Some(Err(e))) => return Err(anyhow!("{name} stream error: {e}")),
                Ok(None) => break,
                Err(_) => return Err(anyhow!("{name} sent nothing for {} minutes", silence.as_secs() / 60)),
            };
            pending.extend_from_slice(&chunk);
            while let Some(end) = pending.iter().position(|b| *b == b'\n') {
                let line = String::from_utf8_lossy(&pending[..end]).into_owned();
                pending.drain(..=end);
                for piece in reader.line(&line).map_err(|e| anyhow!("{e}"))? {
                    match piece {
                        Piece::Thinking(thought) => self.emit_event("ai-thinking", json!({ "thought": thought })),
                        Piece::Text(text) => {
                            if let Ok(mut b) = self.chat_stream_buf.lock() {
                                b.push_str(&text);
                            }
                        }
                    }
                }
                if reader.done() {
                    break 'stream;
                }
            }
        }
        // A last line with no line ending.
        if !pending.is_empty() && !reader.done() {
            for piece in reader.line(&String::from_utf8_lossy(&pending)).map_err(|e| anyhow!("{e}"))? {
                if let Piece::Text(text) = piece {
                    if let Ok(mut b) = self.chat_stream_buf.lock() {
                        b.push_str(&text);
                    }
                }
            }
        }
        Ok(reader.finish())
    }

    /// The headers a provider wants.
    fn authorize(&self, request: reqwest::RequestBuilder, provider: &str, key: &str, bearer: &str) -> reqwest::RequestBuilder {
        match provider {
            "anthropic" => request.header("x-api-key", key).header("anthropic-version", "2023-06-01"),
            "google" | "gemini" => request.bearer_auth(key).header("x-goog-api-key", key),
            "ollama" | "antigravity" => {
                if bearer.trim().is_empty() {
                    request
                } else {
                    request.bearer_auth(bearer.trim())
                }
            }
            _ => request.bearer_auth(key),
        }
    }

    /// The agent's loop with a model and the IDE's tools, on the wire the provider speaks.
    pub(crate) async fn agent_tool_loop(&self, req: AiRequest) -> Result<String> {
        let wire = self.wire_for(&req).ok_or_else(|| anyhow!("{} has no tool calling here.", req.provider))?;
        self.reset_stop_signal();
        if let Ok(mut b) = self.chat_stream_buf.lock() {
            b.clear();
        }
        let provider = req.provider.to_lowercase();
        let ollama_family = provider == "ollama" || provider == "antigravity";
        let endpoint = self.get_endpoint(&req.provider, &req);
        let (bearer, key) = if ollama_family {
            let base = normalize_ollama_base_url(&match req.ollama_url.clone() {
                Some(url) => url,
                None => self.ollama_url.lock().await.clone(),
            });
            (if provider == "ollama" { self.ollama_bearer_for_base(&base) } else { String::new() }, String::new())
        } else {
            let key = self.get_key_for_provider(&provider).trim().to_string();
            if key.is_empty() {
                return Err(anyhow!("There is no {} API key. Add one in Settings, under AI.", provider_name(&provider)));
            }
            (String::new(), key)
        };
        let given: &[Value] = req.tools.as_deref().unwrap_or_default();
        let chosen: Vec<Value> = if ollama_family { local_tool_set(given) } else { given.to_vec() };
        let gemini = matches!(provider.as_str(), "google" | "gemini");
        let tools: Vec<Value> = chosen.iter().filter_map(|t| wire_tool(wire, t, gemini)).collect();
        let names = tool_names(&tools);
        let read_only = matches!(
            req.mode.as_deref().map(|m| m.trim().to_lowercase()).as_deref(),
            Some("chat") | Some("planning") | Some("planning (source control)")
        );
        let (system, mut messages) = if wire == Wire::Ollama {
            let mut messages = Self::build_ollama_messages(&req.messages, false, false);
            // The IDE's streaming placeholder: an empty assistant turn at the end.
            while messages.last().is_some_and(|m| {
                m["role"] == "assistant" && m["content"].as_str().unwrap_or("").trim().is_empty() && m.get("tool_calls").is_none()
            }) {
                messages.pop();
            }
            (String::new(), messages)
        } else {
            history(wire, &req.messages)
        };
        let max_result = if ollama_family { MAX_RESULT_CHARS } else { CLOUD_RESULT_CHARS };
        let silence = if ollama_family { Duration::from_secs(300) } else { Duration::from_secs(120) };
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
            let body = if wire == Wire::Ollama {
                let chars = serde_json::to_string(&messages).map(|s| s.len()).unwrap_or(0) + tools_chars;
                num_ctx = num_ctx.max(context_for(chars));
                json!({
                    "model": req.model,
                    "messages": messages,
                    "tools": tools,
                    "stream": true,
                    "keep_alive": crate::ollama_offload::keep_alive(),
                    "options": { "temperature": temperature, "num_predict": NUM_PREDICT, "num_ctx": num_ctx },
                })
            } else {
                cloud_body(wire, &req.model, &system, &messages, &tools, Some(temperature))
            };
            let request = self.authorize(self.client.post(&endpoint), &provider, &key, &bearer);
            // A shared Ollama server is asked one thing at a time from this seat.
            let permit = if ollama_family { Some(self.ollama_http_permit().await) } else { None };
            let answered = self.model_turn(wire, request, &body, &req.provider, silence).await;
            drop(permit);
            let Turn { text, mut calls, finish, prompt_tokens } = answered?;
            eprintln!("[agent tool loop] {wire:?} turn {turn}: {} chars, {} tool calls, prompt {} tokens, finish {}", text.len(), calls.len(), prompt_tokens.unwrap_or(0), finish.as_deref().unwrap_or("-"));
            let mut shown_text = text.clone();
            if calls.is_empty() && ollama_family {
                // A small model may write its call as text instead of calling it.
                if let Some((name, args)) = text_tool_call(&text, &names) {
                    calls.push(Call { id: format!("call_text_{turn}"), name, args });
                    shown_text.clear();
                }
            }
            if calls.is_empty() {
                said.push(text);
                if matches!(finish.as_deref(), Some("length") | Some("max_tokens")) {
                    let note = "The reply was cut off at the model's length limit.".to_string();
                    if let Ok(mut b) = self.chat_stream_buf.lock() {
                        b.push_str(&format!("\n\n{note}"));
                    }
                    said.push(note);
                }
                break;
            }
            if !shown_text.trim().is_empty() {
                said.push(shown_text.clone());
            }
            messages.push(assistant_turn(wire, &shown_text, &calls));
            let mut results: Vec<(Call, String)> = Vec::new();
            for call in calls {
                let schema = tools.iter().find(|t| schema_name(t) == Some(call.name.as_str()));
                let args = fit_arguments(&call.name, call.args.clone(), schema);
                let level = approval_level(&call.name);
                let result = if !names.contains(&call.name) {
                    format!("Error: there is no tool called {}. The tools are: {}", call.name, names.join(", "))
                } else {
                    self.run_in_window(&call.name, &args, level, read_only).await
                };
                results.push((Call { args, ..call }, cut(&result, max_result)));
                if self.is_stopped() {
                    break;
                }
            }
            messages.extend(tool_results(wire, &results));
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
    fn an_error_reply_is_told_in_the_providers_words() {
        use reqwest::StatusCode;
        let openai = r#"{"error":{"message":"Incorrect API key provided: sk-…abcd.","type":"invalid_request_error"}}"#;
        assert_eq!(error_sentence("OpenAI", StatusCode::UNAUTHORIZED, openai), "OpenAI answered 401: Incorrect API key provided: sk-…abcd.");
        let anthropic = r#"{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}"#;
        assert_eq!(error_sentence("Anthropic", StatusCode::from_u16(529).unwrap(), anthropic), "Anthropic answered 529: Overloaded");
        let ollama = r#"{"error":"model 'qwen9' not found"}"#;
        assert_eq!(error_sentence("Ollama", StatusCode::NOT_FOUND, ollama), "Ollama answered 404: model 'qwen9' not found");
        let gemini = r#"[{"error":{"code":400,"message":"Unable to submit request because the function declarations are invalid."}}]"#;
        assert!(error_sentence("Google", StatusCode::BAD_REQUEST, gemini).ends_with("function declarations are invalid."));
        assert_eq!(error_sentence("OpenAI", StatusCode::BAD_GATEWAY, "<html>bad gateway</html>"), "OpenAI answered 502: <html>bad gateway</html>");
        assert_eq!(provider_name("GEMINI"), "Google");
    }

    /// The replies the three cloud servers really gave on 7 December 2026 to a request with a made-up key (no key was available for a full run): the sentence a person reads.
    #[test]
    fn the_real_servers_replies_to_a_wrong_key_are_told_in_their_words() {
        use reqwest::StatusCode;
        let openai = "{\n  \"error\": {\n    \"message\": \"Incorrect API key provided: sk-inval*******-key. You can find your API key at https://platform.openai.com/account/api-keys.\",\n    \"type\": \"invalid_request_error\",\n    \"code\": \"invalid_api_key\",\n    \"param\": null\n  },\n  \"status\": 401\n}\n";
        assert!(error_sentence("OpenAI", StatusCode::UNAUTHORIZED, openai).starts_with("OpenAI answered 401: Incorrect API key provided: sk-inval*******-key."));
        let anthropic = r#"{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"},"request_id":"req_011Chn1AQDzJetP6VJfrm2b4"}"#;
        assert_eq!(error_sentence("Anthropic", StatusCode::UNAUTHORIZED, anthropic), "Anthropic answered 401: invalid x-api-key");
        let google = "[{\n  \"error\": {\n    \"code\": 400,\n    \"message\": \"Please pass a valid API key\",\n    \"status\": \"INVALID_ARGUMENT\"\n  }\n}\n]\n";
        assert_eq!(error_sentence("Google", StatusCode::BAD_REQUEST, google), "Google answered 400: Please pass a valid API key");
    }
}
