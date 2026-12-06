//! The wire formats the agent's tool loop speaks (docs/native-port/19 part C).
//!
//! The loop (`tool_loop.rs`) is the same for every model: send the conversation and the tools, stream the answer, run what
//! the model called, give the results back. What differs is how each provider writes that down, and that is all in this
//! file, with nothing of the network or the window in it, so each format is tested against recorded streams.
//!
//! | wire | providers | tools | a tool call in the stream | a result goes back as |
//! |---|---|---|---|---|
//! | `Ollama` | a local Ollama on its own API (`/api/chat`) | `{type:"function", function}` | whole, in `message.tool_calls` | `role:"tool"` with `tool_name` |
//! | `OpenAi` | OpenAI; Gemini's OpenAI-compatible endpoint; any `/v1` endpoint (Ollama's, LM Studio's, a gateway) | `{type:"function", function}` | `delta.tool_calls` pieces by `index`, the arguments as text | `role:"tool"` with `tool_call_id` |
//! | `Anthropic` | Anthropic's Messages API | `{name, description, input_schema}` | a `tool_use` block, the input as `input_json_delta` text | a user turn of `tool_result` blocks |

use serde_json::{json, Value};

use super::types::{ChatMessage, MessageContent};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Wire {
    Ollama,
    OpenAi,
    Anthropic,
}

/// A tool the model called.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Call {
    pub id: String,
    pub name: String,
    pub args: Value,
}

/// One model turn, read from its stream.
#[derive(Debug, Default, PartialEq)]
pub(crate) struct Turn {
    pub text: String,
    pub calls: Vec<Call>,
    /// Why the model stopped, as the provider says (`stop`, `tool_calls`, `end_turn`, `tool_use`, `length`, `max_tokens`…).
    pub finish: Option<String>,
    /// Tokens of the prompt, where the provider tells (Ollama).
    pub prompt_tokens: Option<u64>,
}

/// What a line of the stream carried to show while it is read.
#[derive(Debug, PartialEq)]
pub(crate) enum Piece {
    Text(String),
    Thinking(String),
}

/// A tool call being assembled from pieces.
struct Partial {
    index: i64,
    id: String,
    name: String,
    arguments: String,
    /// Arguments that came whole, as a value (Ollama).
    whole: Option<Value>,
}

/// Reads one model turn, a line of the response at a time.
pub(crate) struct Reader {
    wire: Wire,
    text: String,
    partials: Vec<Partial>,
    finish: Option<String>,
    prompt_tokens: Option<u64>,
    done: bool,
}

fn error_text(error: &Value) -> String {
    error
        .get("message")
        .and_then(Value::as_str)
        .or_else(|| error.as_str())
        .map(str::to_owned)
        .unwrap_or_else(|| error.to_string())
}

impl Reader {
    pub(crate) fn new(wire: Wire) -> Self {
        Reader { wire, text: String::new(), partials: Vec::new(), finish: None, prompt_tokens: None, done: false }
    }

    /// The model has said all it will.
    pub(crate) fn done(&self) -> bool {
        self.done
    }

    /// One line of the response, without its line ending. What it showed, or the provider's error.
    pub(crate) fn line(&mut self, line: &str) -> Result<Vec<Piece>, String> {
        let line = line.trim();
        if line.is_empty() {
            return Ok(Vec::new());
        }
        // Server-sent events: `event: name` lines say nothing the data does not (Anthropic repeats the type in it).
        let payload = match self.wire {
            Wire::Ollama => line,
            _ => {
                if line.starts_with("event:") || line.starts_with(':') || line.starts_with("id:") || line.starts_with("retry:") {
                    return Ok(Vec::new());
                }
                let data = line.strip_prefix("data:").map(str::trim).unwrap_or(line);
                if data == "[DONE]" {
                    self.done = true;
                    return Ok(Vec::new());
                }
                data
            }
        };
        let Ok(value) = serde_json::from_str::<Value>(payload) else { return Ok(Vec::new()) };
        match self.wire {
            Wire::Ollama => self.ollama(&value),
            Wire::OpenAi => self.openai(&value),
            Wire::Anthropic => self.anthropic(&value),
        }
    }

    fn ollama(&mut self, value: &Value) -> Result<Vec<Piece>, String> {
        if let Some(error) = value.get("error") {
            return Err(format!("Ollama: {}", error_text(error)));
        }
        let mut pieces = Vec::new();
        if let Some(thinking) = value.pointer("/message/thinking").and_then(Value::as_str).filter(|t| !t.is_empty()) {
            pieces.push(Piece::Thinking(thinking.to_owned()));
        }
        if let Some(content) = value.pointer("/message/content").and_then(Value::as_str).filter(|t| !t.is_empty()) {
            self.text.push_str(content);
            pieces.push(Piece::Text(content.to_owned()));
        }
        if let Some(calls) = value.pointer("/message/tool_calls").and_then(Value::as_array) {
            for call in calls {
                let Some(function) = call.get("function") else { continue };
                let Some(name) = function.get("name").and_then(Value::as_str) else { continue };
                let index = self.partials.len() as i64;
                self.partials.push(Partial {
                    index,
                    id: call.get("id").and_then(Value::as_str).unwrap_or_default().to_owned(),
                    name: name.to_owned(),
                    arguments: String::new(),
                    whole: function.get("arguments").cloned(),
                });
            }
        }
        if value.get("done").and_then(Value::as_bool) == Some(true) {
            self.done = true;
            self.finish = value.get("done_reason").and_then(Value::as_str).map(str::to_owned).or_else(|| self.finish.take());
            self.prompt_tokens = value.get("prompt_eval_count").and_then(Value::as_u64);
        }
        Ok(pieces)
    }

    fn openai(&mut self, value: &Value) -> Result<Vec<Piece>, String> {
        if let Some(error) = value.get("error").filter(|e| !e.is_null()) {
            return Err(error_text(error));
        }
        let mut pieces = Vec::new();
        let Some(choice) = value.pointer("/choices/0") else { return Ok(pieces) };
        let delta = choice.get("delta").or_else(|| choice.get("message"));
        if let Some(delta) = delta {
            for key in ["reasoning_content", "reasoning"] {
                if let Some(thinking) = delta.get(key).and_then(Value::as_str).filter(|t| !t.is_empty()) {
                    pieces.push(Piece::Thinking(thinking.to_owned()));
                    break;
                }
            }
            if let Some(content) = delta.get("content").and_then(Value::as_str).filter(|t| !t.is_empty()) {
                self.text.push_str(content);
                pieces.push(Piece::Text(content.to_owned()));
            }
            if let Some(calls) = delta.get("tool_calls").and_then(Value::as_array) {
                for call in calls {
                    let index = call.get("index").and_then(Value::as_i64);
                    let id = call.get("id").and_then(Value::as_str).unwrap_or_default();
                    let name = call.pointer("/function/name").and_then(Value::as_str).unwrap_or_default();
                    let arguments = match call.pointer("/function/arguments") {
                        Some(Value::String(text)) => text.clone(),
                        Some(Value::Null) | None => String::new(),
                        Some(other) => other.to_string(),
                    };
                    self.piece_of_call(index, id, name, &arguments);
                }
            }
        }
        if let Some(reason) = choice.get("finish_reason").and_then(Value::as_str) {
            self.finish = Some(reason.to_owned());
        }
        Ok(pieces)
    }

    /// A piece of a call: it belongs to the call with its index (and id, where both name one, for providers that number every call 0), or starts a new one;
    /// without an index, a piece with a name starts a call and one without goes on with the last.
    fn piece_of_call(&mut self, index: Option<i64>, id: &str, name: &str, arguments: &str) {
        let at = match index {
            Some(index) => self.partials.iter().position(|p| p.index == index && (id.is_empty() || p.id.is_empty() || p.id == id)),
            None if name.is_empty() => self.partials.len().checked_sub(1),
            None => None,
        };
        let at = at.unwrap_or_else(|| {
            let index = index.unwrap_or(self.partials.len() as i64);
            self.partials.push(Partial { index, id: String::new(), name: String::new(), arguments: String::new(), whole: None });
            self.partials.len() - 1
        });
        let partial = &mut self.partials[at];
        if partial.id.is_empty() {
            partial.id = id.to_owned();
        }
        if partial.name.is_empty() {
            partial.name = name.to_owned();
        }
        partial.arguments.push_str(arguments);
    }

    fn anthropic(&mut self, value: &Value) -> Result<Vec<Piece>, String> {
        let kind = value.get("type").and_then(Value::as_str).unwrap_or_default();
        let index = value.get("index").and_then(Value::as_i64).unwrap_or(0);
        let mut pieces = Vec::new();
        match kind {
            "error" => return Err(value.get("error").map(error_text).unwrap_or_else(|| "Anthropic sent an error.".to_owned())),
            "content_block_start" => {
                if let Some(block) = value.get("content_block") {
                    match block.get("type").and_then(Value::as_str) {
                        Some("tool_use") => self.partials.push(Partial {
                            index,
                            id: block.get("id").and_then(Value::as_str).unwrap_or_default().to_owned(),
                            name: block.get("name").and_then(Value::as_str).unwrap_or_default().to_owned(),
                            arguments: String::new(),
                            whole: None,
                        }),
                        Some("text") => {
                            if let Some(text) = block.get("text").and_then(Value::as_str).filter(|t| !t.is_empty()) {
                                self.text.push_str(text);
                                pieces.push(Piece::Text(text.to_owned()));
                            }
                        }
                        _ => {}
                    }
                }
            }
            "content_block_delta" => {
                let Some(delta) = value.get("delta") else { return Ok(pieces) };
                match delta.get("type").and_then(Value::as_str) {
                    Some("text_delta") => {
                        if let Some(text) = delta.get("text").and_then(Value::as_str).filter(|t| !t.is_empty()) {
                            self.text.push_str(text);
                            pieces.push(Piece::Text(text.to_owned()));
                        }
                    }
                    Some("input_json_delta") => {
                        if let (Some(part), Some(partial)) = (delta.get("partial_json").and_then(Value::as_str), self.partials.iter_mut().rev().find(|p| p.index == index)) {
                            partial.arguments.push_str(part);
                        }
                    }
                    Some("thinking_delta") => {
                        if let Some(thought) = delta.get("thinking").and_then(Value::as_str).filter(|t| !t.is_empty()) {
                            pieces.push(Piece::Thinking(thought.to_owned()));
                        }
                    }
                    _ => {}
                }
            }
            "message_delta" => {
                if let Some(reason) = value.pointer("/delta/stop_reason").and_then(Value::as_str) {
                    self.finish = Some(reason.to_owned());
                }
            }
            "message_stop" => self.done = true,
            _ => {}
        }
        Ok(pieces)
    }

    /// The turn: its text and the calls, with each call's arguments read as JSON (a call whose arguments are not JSON, as when the answer was cut
    /// short, has none, and the tool says what it is missing).
    pub(crate) fn finish(self) -> Turn {
        let wire = self.wire;
        let calls = self
            .partials
            .into_iter()
            .enumerate()
            .filter(|(_, p)| !p.name.is_empty())
            .map(|(n, p)| {
                let args = match p.whole {
                    Some(Value::String(text)) => serde_json::from_str(&text).unwrap_or_else(|_| json!({})),
                    Some(Value::Null) | None => {
                        if p.arguments.trim().is_empty() {
                            json!({})
                        } else {
                            serde_json::from_str(&p.arguments).unwrap_or_else(|_| json!({}))
                        }
                    }
                    Some(other) => other,
                };
                let id = if p.id.is_empty() { format!("call_{}_{n}", if wire == Wire::Ollama { "ollama" } else { "model" }) } else { p.id };
                Call { id, name: p.name, args }
            })
            .collect();
        Turn { text: self.text, calls, finish: self.finish, prompt_tokens: self.prompt_tokens }
    }
}

// ── What goes out ───────────────────────────────────────────────────────────────────────────────────────────────────

/// The name of a tool schema, in the OpenAI (`function.name`) or Anthropic (`name`) shape.
pub(crate) fn schema_name(schema: &Value) -> Option<&str> {
    schema.pointer("/function/name").or_else(|| schema.get("name")).and_then(Value::as_str)
}

/// Keys a provider's schema dialect does not take, removed all the way down (Gemini's OpenAPI subset has no `additionalProperties` or `$schema`).
fn strip_keys(value: &mut Value, keys: &[&str]) {
    match value {
        Value::Object(map) => {
            for key in keys {
                map.remove(*key);
            }
            for item in map.values_mut() {
                strip_keys(item, keys);
            }
        }
        Value::Array(items) => items.iter_mut().for_each(|item| strip_keys(item, keys)),
        _ => {}
    }
}

/// A tool as a wire states it, from the IDE's schema in either shape. `gemini` removes what Gemini's schema dialect refuses.
pub(crate) fn wire_tool(wire: Wire, schema: &Value, gemini: bool) -> Option<Value> {
    if wire == Wire::Ollama {
        return Some(schema.clone());
    }
    let name = schema_name(schema)?;
    let description = schema.pointer("/function/description").or_else(|| schema.get("description")).and_then(Value::as_str).unwrap_or_default();
    let mut parameters = schema
        .pointer("/function/parameters")
        .or_else(|| schema.get("input_schema"))
        .or_else(|| schema.get("parameters"))
        .cloned()
        .filter(Value::is_object)
        .unwrap_or_else(|| json!({}));
    if let Some(map) = parameters.as_object_mut() {
        map.entry("type").or_insert_with(|| json!("object"));
        map.entry("properties").or_insert_with(|| json!({}));
    }
    if gemini {
        strip_keys(&mut parameters, &["additionalProperties", "$schema"]);
    }
    Some(match wire {
        Wire::Anthropic => json!({ "name": name, "description": description, "input_schema": parameters }),
        _ => json!({ "type": "function", "function": { "name": name, "description": description, "parameters": parameters } }),
    })
}

fn text_of(message: &ChatMessage) -> String {
    message.content.as_ref().map(MessageContent::to_text).unwrap_or_default()
}

/// The conversation so far as the IDE sent it (plain turns: the tool calls of earlier requests are in the text), as a wire states it, and the system
/// prompt for a wire that has it apart (Anthropic). The IDE's empty assistant placeholder at the end is dropped.
pub(crate) fn history(wire: Wire, messages: &[ChatMessage]) -> (String, Vec<Value>) {
    let mut system: Vec<String> = Vec::new();
    // (role, text) with a tool turn given as the user's: the provider has no call for it to answer.
    let mut turns: Vec<(&str, String)> = Vec::new();
    for message in messages {
        let text = text_of(message);
        match message.role.to_lowercase().as_str() {
            "system" => {
                if wire == Wire::Anthropic {
                    if !text.trim().is_empty() {
                        system.push(text);
                    }
                } else {
                    turns.push(("system", text));
                }
            }
            "assistant" => turns.push(("assistant", text)),
            "tool" => turns.push(("user", format!("Result of a tool:\n{text}"))),
            _ => turns.push(("user", text)),
        }
    }
    while turns.last().is_some_and(|(role, text)| *role == "assistant" && text.trim().is_empty()) {
        turns.pop();
    }
    let mut out: Vec<Value> = Vec::new();
    if wire == Wire::Anthropic {
        // Turns alternate, and the first is the user's.
        let mut merged: Vec<(&str, String)> = Vec::new();
        for (role, text) in turns {
            if text.trim().is_empty() {
                continue;
            }
            match merged.last_mut() {
                Some((last, joined)) if *last == role => {
                    joined.push_str("\n\n");
                    joined.push_str(&text);
                }
                _ => merged.push((role, text)),
            }
        }
        while merged.first().is_some_and(|(role, _)| *role != "user") {
            merged.remove(0);
        }
        out.extend(merged.into_iter().map(|(role, text)| json!({ "role": role, "content": text })));
    } else {
        out.extend(turns.into_iter().map(|(role, text)| json!({ "role": role, "content": text })));
    }
    (system.join("\n\n"), out)
}

/// The model's turn as the next request repeats it: its text and its calls.
pub(crate) fn assistant_turn(wire: Wire, text: &str, calls: &[Call]) -> Value {
    match wire {
        Wire::Ollama => json!({
            "role": "assistant",
            "content": text,
            "tool_calls": calls.iter().map(|c| json!({ "function": { "name": c.name, "arguments": c.args } })).collect::<Vec<_>>(),
        }),
        Wire::OpenAi => json!({
            "role": "assistant",
            "content": if text.is_empty() { Value::Null } else { json!(text) },
            "tool_calls": calls.iter().map(|c| json!({ "id": c.id, "type": "function", "function": { "name": c.name, "arguments": c.args.to_string() } })).collect::<Vec<_>>(),
        }),
        Wire::Anthropic => {
            let mut blocks: Vec<Value> = Vec::new();
            if !text.trim().is_empty() {
                blocks.push(json!({ "type": "text", "text": text }));
            }
            blocks.extend(calls.iter().map(|c| json!({ "type": "tool_use", "id": c.id, "name": c.name, "input": c.args })));
            json!({ "role": "assistant", "content": blocks })
        }
    }
}

/// What the tools answered, as the messages that follow the model's turn (one message for each on most wires, one for all on Anthropic's).
pub(crate) fn tool_results(wire: Wire, results: &[(Call, String)]) -> Vec<Value> {
    match wire {
        Wire::Ollama => results.iter().map(|(c, text)| json!({ "role": "tool", "content": text, "tool_name": c.name })).collect(),
        Wire::OpenAi => results.iter().map(|(c, text)| json!({ "role": "tool", "tool_call_id": c.id, "content": text })).collect(),
        Wire::Anthropic => vec![json!({
            "role": "user",
            "content": results.iter().map(|(c, text)| json!({ "type": "tool_result", "tool_use_id": c.id, "content": text })).collect::<Vec<_>>(),
        })],
    }
}

/// Models that take no `temperature` (OpenAI's reasoning models).
fn fixed_temperature(model: &str) -> bool {
    let name = model.to_lowercase();
    let name = name.rsplit('/').next().unwrap_or(&name);
    ["o1", "o3", "o4", "gpt-5"].iter().any(|prefix| name.starts_with(prefix))
}

/// Tokens a cloud reply may take (Anthropic needs the number; OpenAI's default is the model's).
pub(crate) const CLOUD_MAX_TOKENS: u32 = 8_192;

/// The request body for a cloud wire: the conversation, the tools, a streamed reply. (The Ollama body has its own options, and is made in the loop.)
pub(crate) fn cloud_body(wire: Wire, model: &str, system: &str, messages: &[Value], tools: &[Value], temperature: Option<f32>) -> Value {
    let mut body = json!({ "model": model, "stream": true });
    match wire {
        Wire::Anthropic => {
            body["max_tokens"] = json!(CLOUD_MAX_TOKENS);
            body["messages"] = json!(messages);
            if !system.trim().is_empty() {
                body["system"] = json!(system);
            }
            if !tools.is_empty() {
                body["tools"] = json!(tools);
            }
            if let Some(t) = temperature {
                body["temperature"] = json!(t.clamp(0.0, 1.0));
            }
        }
        _ => {
            let mut all: Vec<Value> = Vec::new();
            if !system.trim().is_empty() {
                all.push(json!({ "role": "system", "content": system }));
            }
            all.extend(messages.iter().cloned());
            body["messages"] = json!(all);
            if !tools.is_empty() {
                body["tools"] = json!(tools);
            }
            if let (Some(t), false) = (temperature, fixed_temperature(model)) {
                body["temperature"] = json!(t);
            }
        }
    }
    body
}

/// A map of the names of a request's tools to their schemas, for fitting a call's arguments.
pub(crate) fn tool_names(tools: &[Value]) -> Vec<String> {
    tools.iter().filter_map(|t| schema_name(t).map(str::to_owned)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(wire: Wire, lines: &[&str]) -> (Turn, Vec<Piece>) {
        let mut reader = Reader::new(wire);
        let mut shown = Vec::new();
        for line in lines {
            shown.extend(reader.line(line).unwrap());
        }
        (reader.finish(), shown)
    }

    #[test]
    fn ollama_a_reply_with_a_tool_call_whole() {
        let (turn, shown) = read(
            Wire::Ollama,
            &[
                r#"{"message":{"role":"assistant","content":"Let me look. "}}"#,
                r#"{"message":{"role":"assistant","content":"","tool_calls":[{"function":{"name":"dlway_inventory","arguments":{"asset_type":"dataset"}}}]}}"#,
                r#"{"message":{"content":""},"done":true,"done_reason":"stop","prompt_eval_count":812}"#,
            ],
        );
        assert_eq!(turn.text, "Let me look. ");
        assert_eq!(turn.calls.len(), 1);
        assert_eq!((turn.calls[0].name.as_str(), &turn.calls[0].args), ("dlway_inventory", &json!({ "asset_type": "dataset" })));
        assert!(turn.calls[0].id.starts_with("call_ollama_"));
        assert_eq!((turn.finish.as_deref(), turn.prompt_tokens), (Some("stop"), Some(812)));
        assert_eq!(shown, [Piece::Text("Let me look. ".into())]);
        // Arguments as a string (some templates), two calls, thinking, and an error line.
        let (two, shown) = read(
            Wire::Ollama,
            &[
                r#"{"message":{"thinking":"hm"}}"#,
                r#"{"message":{"tool_calls":[{"function":{"name":"a","arguments":"{\"x\":1}"}},{"function":{"name":"b"}}]}}"#,
                r#"{"done":true}"#,
            ],
        );
        assert_eq!(two.calls.iter().map(|c| (c.name.as_str(), c.args.clone())).collect::<Vec<_>>(), [("a", json!({ "x": 1 })), ("b", json!({}))]);
        assert_eq!(shown, [Piece::Thinking("hm".into())]);
        assert_ne!(two.calls[0].id, two.calls[1].id);
        assert_eq!(Reader::new(Wire::Ollama).line(r#"{"error":"model not found"}"#), Err("Ollama: model not found".to_string()));
    }

    #[test]
    fn openai_a_call_split_across_chunks_and_two_calls_in_one_turn() {
        let (turn, shown) = read(
            Wire::OpenAi,
            &[
                r#"data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"I will "}}]}"#,
                "",
                r#"data: {"choices":[{"index":0,"delta":{"content":"check."}}]}"#,
                r#"data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_a","type":"function","function":{"name":"dlway_inventory","arguments":""}}]}}]}"#,
                r#"data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\"asset_"}}]}}]}"#,
                r#"data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"type\":\"dataset\"}"}}]}}]}"#,
                r#"data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":1,"id":"call_b","type":"function","function":{"name":"file_read","arguments":"{\"path\":\"a.py\"}"}}]}}]}"#,
                r#"data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}"#,
                "data: [DONE]",
            ],
        );
        assert_eq!(turn.text, "I will check.");
        assert_eq!(
            turn.calls,
            [
                Call { id: "call_a".into(), name: "dlway_inventory".into(), args: json!({ "asset_type": "dataset" }) },
                Call { id: "call_b".into(), name: "file_read".into(), args: json!({ "path": "a.py" }) },
            ]
        );
        assert_eq!(turn.finish.as_deref(), Some("tool_calls"));
        assert_eq!(shown, [Piece::Text("I will ".into()), Piece::Text("check.".into())]);
    }

    #[test]
    fn openai_a_call_with_no_arguments_an_error_and_the_providers_that_number_every_call_zero() {
        let (turn, _) = read(
            Wire::OpenAi,
            &[
                r#"data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"git_status"}}]},"finish_reason":"tool_calls"}]}"#,
                "data: [DONE]",
            ],
        );
        assert_eq!(turn.calls, [Call { id: "c1".into(), name: "git_status".into(), args: json!({}) }]);
        let mut reader = Reader::new(Wire::OpenAi);
        assert_eq!(reader.line(r#"data: {"error":{"message":"Rate limit reached","type":"requests"}}"#), Err("Rate limit reached".to_string()));
        // Gemini's compatible endpoint (and some gateways): every call is index 0, told apart by id, or arriving whole with no index at all.
        let (zero, _) = read(
            Wire::OpenAi,
            &[
                r#"data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"x1","function":{"name":"a","arguments":"{\"k\":1}"}},{"index":0,"id":"x2","function":{"name":"b","arguments":"{}"}}]}}]}"#,
                "data: [DONE]",
            ],
        );
        assert_eq!(zero.calls.iter().map(|c| (c.id.as_str(), c.name.as_str())).collect::<Vec<_>>(), [("x1", "a"), ("x2", "b")]);
        let (none, _) = read(
            Wire::OpenAi,
            &[
                r#"data: {"choices":[{"delta":{"tool_calls":[{"function":{"name":"a","arguments":"{\"k\":"}}]}}]}"#,
                r#"data: {"choices":[{"delta":{"tool_calls":[{"function":{"arguments":"1}"}}]}}]}"#,
                r#"data: {"choices":[{"delta":{"tool_calls":[{"function":{"name":"b","arguments":"{}"}}]}}]}"#,
            ],
        );
        assert_eq!(none.calls.iter().map(|c| (c.name.as_str(), c.args.clone())).collect::<Vec<_>>(), [("a", json!({ "k": 1 })), ("b", json!({}))]);
        // Cut short mid-argument: the call stays, with no arguments, and the tool says what it lacks.
        let (cut, _) = read(Wire::OpenAi, &[r#"data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c","function":{"name":"file_write","arguments":"{\"path\":\"a"}}]},"finish_reason":"length"}]}"#]);
        assert_eq!((cut.calls[0].args.clone(), cut.finish.as_deref()), (json!({}), Some("length")));
    }

    #[test]
    fn anthropic_text_then_a_tool_use_whose_input_arrives_as_text() {
        let (turn, shown) = read(
            Wire::Anthropic,
            &[
                "event: message_start",
                r#"data: {"type":"message_start","message":{"id":"m","role":"assistant","content":[]}}"#,
                "event: content_block_start",
                r#"data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}"#,
                r#"data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Looking"}}"#,
                r#"data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":" now."}}"#,
                r#"data: {"type":"content_block_stop","index":0}"#,
                r#"data: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_1","name":"dlway_inventory","input":{}}}"#,
                r#"data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":""}}"#,
                r#"data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\"asset_type\": "}}"#,
                r#"data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"\"dataset\"}"}}"#,
                r#"data: {"type":"content_block_stop","index":1}"#,
                r#"data: {"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"toolu_2","name":"git_status","input":{}}}"#,
                r#"data: {"type":"content_block_stop","index":2}"#,
                r#"data: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":40}}"#,
                r#"data: {"type":"message_stop"}"#,
            ],
        );
        assert_eq!(turn.text, "Looking now.");
        assert_eq!(
            turn.calls,
            [
                Call { id: "toolu_1".into(), name: "dlway_inventory".into(), args: json!({ "asset_type": "dataset" }) },
                Call { id: "toolu_2".into(), name: "git_status".into(), args: json!({}) },
            ]
        );
        assert_eq!(turn.finish.as_deref(), Some("tool_use"));
        assert_eq!(shown, [Piece::Text("Looking".into()), Piece::Text(" now.".into())]);
        let mut reader = Reader::new(Wire::Anthropic);
        assert_eq!(reader.line(r#"data: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}"#), Err("Overloaded".to_string()));
        assert!(!reader.done());
        reader.line(r#"data: {"type":"message_stop"}"#).unwrap();
        assert!(reader.done());
    }

    #[test]
    fn a_reader_stops_when_the_stream_says_so() {
        let mut reader = Reader::new(Wire::OpenAi);
        assert!(!reader.done());
        reader.line("data: [DONE]").unwrap();
        assert!(reader.done());
        let mut ollama = Reader::new(Wire::Ollama);
        ollama.line(r#"{"done":true}"#).unwrap();
        assert!(ollama.done());
        // Lines that are not data are ignored, as are data that are not JSON (a keep-alive).
        let mut other = Reader::new(Wire::Anthropic);
        for line in [": ping", "event: ping", "data: not json", ""] {
            assert_eq!(other.line(line), Ok(vec![]));
        }
    }

    fn schema() -> Value {
        json!({ "type": "function", "function": { "name": "file_read", "description": "Reads a file", "parameters": {
            "type": "object", "$schema": "x", "properties": { "path": { "type": "string" }, "range": { "type": "object", "additionalProperties": false, "properties": {} } },
            "required": ["path"], "additionalProperties": false } } })
    }

    #[test]
    fn tools_are_stated_as_each_wire_has_them() {
        let openai = wire_tool(Wire::OpenAi, &schema(), false).unwrap();
        assert_eq!(openai["function"]["name"], "file_read");
        assert_eq!(openai["function"]["parameters"]["additionalProperties"], false);
        let anthropic = wire_tool(Wire::Anthropic, &schema(), false).unwrap();
        assert_eq!((anthropic["name"].as_str(), anthropic["description"].as_str()), (Some("file_read"), Some("Reads a file")));
        assert_eq!(anthropic["input_schema"]["required"], json!(["path"]));
        // Gemini's dialect has neither of those keys, at any depth.
        let gemini = wire_tool(Wire::OpenAi, &schema(), true).unwrap();
        let text = gemini.to_string();
        assert!(!text.contains("additionalProperties") && !text.contains("$schema"), "{text}");
        // A tool the IDE wrote in Anthropic's shape, or with no parameters at all, still goes to both.
        let theirs = json!({ "name": "git_status", "description": "Status", "input_schema": { "properties": {} } });
        assert_eq!(wire_tool(Wire::OpenAi, &theirs, false).unwrap()["function"]["parameters"], json!({ "type": "object", "properties": {} }));
        assert_eq!(wire_tool(Wire::Anthropic, &json!({ "type": "function", "function": { "name": "n" } }), false).unwrap()["input_schema"], json!({ "type": "object", "properties": {} }));
        assert!(wire_tool(Wire::OpenAi, &json!({ "description": "no name" }), false).is_none());
        // Ollama's go as they are.
        assert_eq!(wire_tool(Wire::Ollama, &schema(), false).unwrap(), schema());
        assert_eq!(tool_names(&[schema(), theirs]), ["file_read", "git_status"]);
    }

    fn turn(role: &str, text: &str) -> ChatMessage {
        ChatMessage { role: role.into(), content: Some(MessageContent::Text(text.into())), ..Default::default() }
    }

    #[test]
    fn the_conversation_is_put_as_each_wire_wants_it() {
        let messages = [turn("system", "You are DLWAY."), turn("user", "Hi"), turn("assistant", "Hello"), turn("tool", "42"), turn("user", "And?"), turn("assistant", "")];
        let (system, openai) = history(Wire::OpenAi, &messages);
        assert_eq!(system, "");
        assert_eq!(openai.iter().map(|m| m["role"].as_str().unwrap()).collect::<Vec<_>>(), ["system", "user", "assistant", "user", "user"]);
        assert_eq!(openai[3]["content"], "Result of a tool:\n42");
        let (system, anthropic) = history(Wire::Anthropic, &messages);
        assert_eq!(system, "You are DLWAY.");
        // Turns alternate: the tool result and the question that follows are one user turn.
        assert_eq!(anthropic.iter().map(|m| m["role"].as_str().unwrap()).collect::<Vec<_>>(), ["user", "assistant", "user"]);
        assert_eq!(anthropic[2]["content"], "Result of a tool:\n42\n\nAnd?");
        // Starting with the assistant: dropped up to the first user turn.
        let (_, leading) = history(Wire::Anthropic, &[turn("assistant", "Welcome"), turn("user", "Hi")]);
        assert_eq!(leading, [json!({ "role": "user", "content": "Hi" })]);
    }

    #[test]
    fn a_turn_with_calls_and_their_results_go_back_as_each_wire_writes_them() {
        let calls = [Call { id: "c1".into(), name: "file_read".into(), args: json!({ "path": "a.py" }) }, Call { id: "c2".into(), name: "git_status".into(), args: json!({}) }];
        let openai = assistant_turn(Wire::OpenAi, "", &calls);
        assert_eq!(openai["content"], Value::Null);
        assert_eq!(openai["tool_calls"][0], json!({ "id": "c1", "type": "function", "function": { "name": "file_read", "arguments": "{\"path\":\"a.py\"}" } }));
        let anthropic = assistant_turn(Wire::Anthropic, "Reading.", &calls);
        assert_eq!(anthropic["content"][0], json!({ "type": "text", "text": "Reading." }));
        assert_eq!(anthropic["content"][2], json!({ "type": "tool_use", "id": "c2", "name": "git_status", "input": {} }));
        assert_eq!(assistant_turn(Wire::Ollama, "x", &calls)["tool_calls"][0]["function"]["arguments"], json!({ "path": "a.py" }));

        let results = [(calls[0].clone(), "print(1)".to_string()), (calls[1].clone(), "clean".to_string())];
        let openai = tool_results(Wire::OpenAi, &results);
        assert_eq!((openai.len(), openai[1].clone()), (2, json!({ "role": "tool", "tool_call_id": "c2", "content": "clean" })));
        let anthropic = tool_results(Wire::Anthropic, &results);
        assert_eq!(anthropic.len(), 1);
        assert_eq!(anthropic[0]["content"][0], json!({ "type": "tool_result", "tool_use_id": "c1", "content": "print(1)" }));
        assert_eq!(tool_results(Wire::Ollama, &results)[0], json!({ "role": "tool", "content": "print(1)", "tool_name": "file_read" }));
    }

    #[test]
    fn the_request_bodies_for_the_cloud() {
        let tools = [wire_tool(Wire::Anthropic, &schema(), false).unwrap()];
        let messages = [json!({ "role": "user", "content": "Hi" })];
        let anthropic = cloud_body(Wire::Anthropic, "claude-sonnet-5-5", "Be brief.", &messages, &tools, Some(0.3));
        assert_eq!((anthropic["stream"].clone(), anthropic["max_tokens"].clone(), anthropic["system"].clone()), (json!(true), json!(CLOUD_MAX_TOKENS), json!("Be brief.")));
        assert_eq!(anthropic["messages"], json!(messages));
        assert_eq!(cloud_body(Wire::Anthropic, "m", "", &messages, &[], Some(3.0))["temperature"], json!(1.0));
        let openai = cloud_body(Wire::OpenAi, "gpt-4o", "Be brief.", &messages, &[wire_tool(Wire::OpenAi, &schema(), false).unwrap()], Some(0.5));
        assert_eq!(openai["messages"][0], json!({ "role": "system", "content": "Be brief." }));
        assert_eq!(openai["messages"].as_array().unwrap().len(), 2);
        assert_eq!(openai["temperature"], json!(0.5));
        // OpenAI's reasoning models take none.
        for model in ["o3-mini", "gpt-5", "openai/gpt-5-mini"] {
            assert!(cloud_body(Wire::OpenAi, model, "", &messages, &[], Some(0.3)).get("temperature").is_none(), "{model}");
        }
        assert!(cloud_body(Wire::OpenAi, "gpt-4o", "", &messages, &[], None).get("tools").is_none());
    }
}
