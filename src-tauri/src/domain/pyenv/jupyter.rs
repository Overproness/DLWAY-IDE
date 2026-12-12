//! "This computer": the part of the Jupyter server protocol the Studio's Jupyter client uses
//! (`vendor/lib/runtime/remoteRuntimeStore.ts`), served on 127.0.0.1 and answered by DLWAY's own kernel
//! (`kernel.py` in Jupyter mode) running in the project's Python. docs/native-port/06.
//!
//! What the client uses (read from the web code, 4 December 2026):
//! - REST: `GET /api/kernels`, `POST /api/kernels {name}`, `POST /api/kernels/<id>/interrupt` and `/restart`;
//!   `GET|PUT|DELETE /api/contents/<path>` (only for "sync project" and "pull file"). Served too: `GET /api`,
//!   `GET /api/kernelspecs`, `GET|DELETE /api/kernels/<id>`.
//! - WebSocket `/api/kernels/<id>/channels?session_id=…`: it sends `execute_request` (binary frames: a count, an
//!   offset table, then JSON) and waits for `status` busy then idle with its message as the parent, collecting
//!   `stream`, `error`, `display_data` and `execute_result` on the way. Replies here are JSON text frames.
//!   `kernel_info`, `complete`, `inspect`, `is_complete`, `history` and `comm_info` requests get minimal answers;
//!   `input_request` is never sent (the client says `allow_stdin: false`) and comms are not supported.
//!
//! Every request needs the token, which is random per start and never logged. Only the app's own pages may call it
//! (CORS and the WebSocket's `Origin` are checked), and it listens on the loopback address only.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use axum::extract::ws::{Message as WsMessage, WebSocket, WebSocketUpgrade};
use axum::extract::{Path as UrlPath, Query, Request, State};
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::sync::broadcast;

use super::exec::Env;
use super::kernel::{Event, Kernels};

/// The Jupyter server version the client is told it talks to.
const SERVER_VERSION: &str = "2.14.0";
/// Largest message accepted from a page (code to run).
const MAX_REQUEST_BYTES: usize = 16 * 1024 * 1024;

fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

/// A message the kernel sends, already in Jupyter's shape.
fn message(session: &str, msg_type: &str, parent: &Value, content: Value, channel: &str) -> Value {
    json!({
        "header": { "msg_id": new_id(), "username": "dlway", "session": session, "date": now_iso(), "msg_type": msg_type, "version": "5.3" },
        "parent_header": parent,
        "metadata": {},
        "content": content,
        "buffers": [],
        "channel": channel,
    })
}

/// Decodes what a client sends: JSON text, or Jupyter's binary framing (a part count, offsets, then the JSON).
pub fn decode_frame(bytes: &[u8]) -> Option<Value> {
    if bytes.first() == Some(&b'{') {
        return serde_json::from_slice(bytes).ok();
    }
    if bytes.len() < 8 {
        return None;
    }
    let count = u32::from_be_bytes(bytes[0..4].try_into().ok()?) as usize;
    if count < 1 || bytes.len() < 4 + count * 4 {
        return None;
    }
    let start = u32::from_be_bytes(bytes[4..8].try_into().ok()?) as usize;
    let end = if count > 1 { u32::from_be_bytes(bytes[8..12].try_into().ok()?) as usize } else { bytes.len() };
    serde_json::from_slice(bytes.get(start..end)?).ok()
}

/// One kernel: a `kernel.py` process, the clients listening to it, and the requests it is answering.
struct JKernel {
    id: String,
    name: String,
    session: String,
    events: broadcast::Sender<Value>,
    /// Execute requests in progress: their message id → their header (the parent of what the kernel sends).
    parents: Mutex<HashMap<String, Value>>,
    /// The first error of each request in progress, for its reply.
    errors: Mutex<HashMap<String, Value>>,
    state: Mutex<String>,
    connections: AtomicUsize,
    last_activity: Mutex<String>,
    python: Mutex<String>,
}

impl JKernel {
    fn model(&self) -> Value {
        json!({
            "id": self.id,
            "name": self.name,
            "last_activity": *self.last_activity.lock().unwrap(),
            "execution_state": *self.state.lock().unwrap(),
            "connections": self.connections.load(Ordering::Relaxed),
        })
    }

    fn publish(&self, msg_type: &str, parent: &Value, content: Value, channel: &str) {
        *self.last_activity.lock().unwrap() = now_iso();
        let _ = self.events.send(message(&self.session, msg_type, parent, content, channel));
    }

    fn set_state(&self, state: &str, parent: &Value) {
        *self.state.lock().unwrap() = state.to_string();
        self.publish("status", parent, json!({ "execution_state": state }), "iopub");
    }

    /// Turns one line from `kernel.py` into Jupyter messages.
    fn on_line(&self, line: &str) {
        let Ok(event) = serde_json::from_str::<Value>(line) else { return };
        let id = event["id"].as_str().map(str::to_string).or_else(|| event["id"].as_i64().map(|n| n.to_string())).unwrap_or_default();
        let parent = self.parents.lock().unwrap().get(&id).cloned().unwrap_or_else(|| json!({}));
        match event["type"].as_str().unwrap_or("") {
            "ready" => {
                *self.python.lock().unwrap() = event["python"].as_str().unwrap_or("").to_string();
                self.set_state("idle", &json!({}));
            }
            "jcomplete-result" => {
                self.parents.lock().unwrap().remove(&id);
                self.publish("complete_reply", &parent, json!({ "status": "ok", "matches": event["matches"], "cursor_start": event["start"], "cursor_end": event["end"], "metadata": { "types": event["types"] } }), "shell");
            }
            "jstream" => self.publish("stream", &parent, json!({ "name": event["name"], "text": event["text"] }), "iopub"),
            "jdisplay" => {
                if event["result"].as_bool().unwrap_or(false) {
                    self.publish("execute_result", &parent, json!({ "execution_count": event["count"], "data": event["data"], "metadata": {} }), "iopub");
                } else {
                    self.publish("display_data", &parent, json!({ "data": event["data"], "metadata": {}, "transient": {} }), "iopub");
                }
            }
            "jerror" => {
                let content = json!({ "ename": event["ename"], "evalue": event["evalue"], "traceback": event["traceback"] });
                self.errors.lock().unwrap().entry(id.clone()).or_insert_with(|| content.clone());
                self.publish("error", &parent, content, "iopub");
            }
            "done" => {
                if self.parents.lock().unwrap().remove(&id).is_none() {
                    return;
                }
                let error = self.errors.lock().unwrap().remove(&id);
                let count = event["count"].clone();
                let reply = match error {
                    Some(error) => json!({ "status": "error", "execution_count": count, "ename": error["ename"], "evalue": error["evalue"], "traceback": error["traceback"] }),
                    None => json!({ "status": "ok", "execution_count": count, "user_expressions": {}, "payload": [] }),
                };
                self.publish("execute_reply", &parent, reply, "shell");
                self.set_state("idle", &parent);
            }
            _ => {}
        }
    }

    /// The process ended: every request in progress is answered, so no client waits forever.
    fn on_exit(&self, code: Option<i32>) {
        let pending: Vec<(String, Value)> = self.parents.lock().unwrap().drain().collect();
        for (_, parent) in pending {
            let content = json!({ "ename": "DeadKernelError", "evalue": format!("Python stopped (exit code {}).", code.map(|c| c.to_string()).unwrap_or_else(|| "unknown".into())), "traceback": [] });
            self.publish("error", &parent, content.clone(), "iopub");
            self.publish("execute_reply", &parent, json!({ "status": "error", "execution_count": null, "ename": content["ename"], "evalue": content["evalue"], "traceback": [] }), "shell");
            self.publish("status", &parent, json!({ "execution_state": "idle" }), "iopub");
        }
        self.set_state("dead", &json!({}));
    }
}

struct ServerState {
    token: String,
    root: PathBuf,
    env: Env,
    home: PathBuf,
    display_name: String,
    /// The environment is one DLWAY made: code may install into it. In the person's own environment it may not
    /// (kernel.py refuses `pip install` and says what is missing).
    allow_install: bool,
    processes: Arc<Kernels>,
    kernels: Mutex<HashMap<String, Arc<JKernel>>>,
}

impl ServerState {
    fn kernel(&self, id: &str) -> Option<Arc<JKernel>> {
        self.kernels.lock().unwrap().get(id).cloned()
    }

    fn start_process(&self, kernel: &Arc<JKernel>) -> Result<(), String> {
        *kernel.state.lock().unwrap() = "starting".into();
        let listener = Arc::clone(kernel);
        self.processes.start(&kernel.id, &self.env, &self.home, &self.root, move |event| match event {
            Event::Message(line) => listener.on_line(&line),
            Event::Log(_) => {}
            Event::Exit(code) => listener.on_exit(code),
        })
    }

    fn create(&self, name: &str) -> Result<Arc<JKernel>, String> {
        let (events, _) = broadcast::channel(1024);
        let kernel = Arc::new(JKernel {
            id: new_id(),
            name: name.to_string(),
            session: new_id(),
            events,
            parents: Mutex::new(HashMap::new()),
            errors: Mutex::new(HashMap::new()),
            state: Mutex::new("starting".into()),
            connections: AtomicUsize::new(0),
            last_activity: Mutex::new(now_iso()),
            python: Mutex::new(String::new()),
        });
        self.start_process(&kernel)?;
        self.kernels.lock().unwrap().insert(kernel.id.clone(), kernel.clone());
        Ok(kernel)
    }

    fn remove(&self, id: &str) -> bool {
        let removed = self.kernels.lock().unwrap().remove(id);
        self.processes.stop(id);
        removed.is_some()
    }

    fn send(&self, kernel: &JKernel, request: Value) -> Result<(), String> {
        self.processes.send(&kernel.id, &request.to_string())
    }
}

/// A running server; dropping it stops the server and its kernels.
pub struct JupyterServer {
    pub port: u16,
    pub token: String,
    pub root: PathBuf,
    pub python: PathBuf,
    state: Arc<ServerState>,
    shutdown: Option<tokio::sync::oneshot::Sender<()>>,
}

impl JupyterServer {
    pub fn url(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    /// Starts the server for a project, its kernels running `env`'s Python in `root`.
    pub async fn start(root: &Path, env: &Env, home: &Path, display_name: &str) -> Result<JupyterServer, String> {
        let token = format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple());
        let state = Arc::new(ServerState {
            token: token.clone(),
            root: root.to_path_buf(),
            env: env.clone(),
            home: home.to_path_buf(),
            display_name: display_name.to_string(),
            allow_install: env.prefix.join(super::discover::MANAGED_MARKER).is_file(),
            processes: Arc::new(Kernels::default()),
            kernels: Mutex::new(HashMap::new()),
        });
        let listener = tokio::net::TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0))).await.map_err(|e| format!("The local Python server could not start: {e}"))?;
        let port = listener.local_addr().map_err(|e| e.to_string())?.port();
        let app = router(state.clone());
        let (shutdown, stopped) = tokio::sync::oneshot::channel::<()>();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).with_graceful_shutdown(async {
                let _ = stopped.await;
            })
            .await;
        });
        Ok(JupyterServer { port, token, root: root.to_path_buf(), python: env.python.clone(), state, shutdown: Some(shutdown) })
    }

    pub fn kernel_count(&self) -> usize {
        self.state.kernels.lock().unwrap().len()
    }

    pub fn stop(mut self) {
        self.shutdown_now();
    }

    fn shutdown_now(&mut self) {
        if let Some(shutdown) = self.shutdown.take() {
            let _ = shutdown.send(());
        }
        self.state.kernels.lock().unwrap().clear();
        self.state.processes.stop_all();
    }
}

impl Drop for JupyterServer {
    fn drop(&mut self) {
        self.shutdown_now();
    }
}

// ── HTTP ───────────────────────────────────────────────────────────────────────────────────────

/// Pages of the app itself: the packaged app, a development server on this computer.
fn allowed_origin(origin: &str) -> bool {
    let origin = origin.to_ascii_lowercase();
    origin == "tauri://localhost"
        || origin == "http://tauri.localhost"
        || origin == "https://tauri.localhost"
        || origin.starts_with("http://localhost:")
        || origin.starts_with("http://127.0.0.1:")
        || origin == "http://localhost"
}

fn token_of(headers: &HeaderMap, query: Option<&str>) -> Option<String> {
    if let Some(value) = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()) {
        let value = value.trim();
        for scheme in ["token ", "Token ", "Bearer ", "bearer "] {
            if let Some(rest) = value.strip_prefix(scheme) {
                return Some(rest.trim().to_string());
            }
        }
    }
    query.and_then(|q| url::form_urlencoded::parse(q.as_bytes()).find(|(k, _)| k == "token").map(|(_, v)| v.into_owned()))
}

/// Constant-time comparison, so the token cannot be guessed from timings.
fn same_token(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

async fn guard(State(state): State<Arc<ServerState>>, request: Request, next: Next) -> Response {
    let origin = request.headers().get(header::ORIGIN).and_then(|v| v.to_str().ok()).map(str::to_string);
    if let Some(origin) = &origin {
        if !allowed_origin(origin) {
            return (StatusCode::FORBIDDEN, "This server answers DLWAY only.").into_response();
        }
    }
    let mut response = if request.method() == Method::OPTIONS {
        StatusCode::NO_CONTENT.into_response()
    } else {
        let given = token_of(request.headers(), request.uri().query());
        if !given.map(|t| same_token(&t, &state.token)).unwrap_or(false) {
            return with_cors((StatusCode::FORBIDDEN, Json(json!({ "message": "Forbidden", "reason": "A valid token is needed." }))).into_response(), origin.as_deref());
        }
        next.run(request).await
    };
    response = with_cors(response, origin.as_deref());
    response
}

fn with_cors(mut response: Response, origin: Option<&str>) -> Response {
    if let Some(origin) = origin.and_then(|o| HeaderValue::from_str(o).ok()) {
        let headers = response.headers_mut();
        headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
        headers.insert(header::ACCESS_CONTROL_ALLOW_METHODS, HeaderValue::from_static("GET, POST, PUT, PATCH, DELETE, OPTIONS"));
        headers.insert(header::ACCESS_CONTROL_ALLOW_HEADERS, HeaderValue::from_static("Authorization, Content-Type, Accept"));
        headers.insert(header::VARY, HeaderValue::from_static("Origin"));
    }
    response
}

fn router(state: Arc<ServerState>) -> Router {
    Router::new()
        .route("/api", get(|| async { Json(json!({ "version": SERVER_VERSION })) }))
        .route("/api/kernelspecs", get(kernelspecs))
        .route("/api/kernels", get(list_kernels).post(create_kernel))
        .route("/api/kernels/:id", get(get_kernel).delete(delete_kernel))
        .route("/api/kernels/:id/interrupt", post(interrupt_kernel))
        .route("/api/kernels/:id/restart", post(restart_kernel))
        .route("/api/kernels/:id/channels", get(channels))
        .route("/api/contents", get(contents_get).put(contents_put).delete(contents_delete))
        .route("/api/contents/*path", get(contents_get).put(contents_put).delete(contents_delete))
        .layer(middleware::from_fn_with_state(state.clone(), guard))
        .with_state(state)
}

fn not_found(what: &str) -> Response {
    (StatusCode::NOT_FOUND, Json(json!({ "message": format!("{what} not found"), "reason": "Not Found" }))).into_response()
}

async fn kernelspecs(State(state): State<Arc<ServerState>>) -> Json<Value> {
    Json(json!({
        "default": "python3",
        "kernelspecs": { "python3": { "name": "python3", "spec": { "display_name": state.display_name, "language": "python", "argv": [], "env": {}, "metadata": {} }, "resources": {} } },
    }))
}

async fn list_kernels(State(state): State<Arc<ServerState>>) -> Json<Value> {
    let kernels: Vec<Value> = state.kernels.lock().unwrap().values().map(|k| k.model()).collect();
    Json(Value::Array(kernels))
}

async fn create_kernel(State(state): State<Arc<ServerState>>, body: Option<Json<Value>>) -> Response {
    let name = body.as_ref().and_then(|b| b["name"].as_str()).filter(|n| !n.is_empty()).unwrap_or("python3").to_string();
    let worker = state.clone();
    match tokio::task::spawn_blocking(move || worker.create(&name)).await {
        Ok(Ok(kernel)) => (StatusCode::CREATED, Json(kernel.model())).into_response(),
        Ok(Err(error)) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "message": error, "reason": "Python could not start" }))).into_response(),
        Err(error) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "message": error.to_string() }))).into_response(),
    }
}

async fn get_kernel(State(state): State<Arc<ServerState>>, UrlPath(id): UrlPath<String>) -> Response {
    state.kernel(&id).map(|k| Json(k.model()).into_response()).unwrap_or_else(|| not_found("Kernel"))
}

async fn delete_kernel(State(state): State<Arc<ServerState>>, UrlPath(id): UrlPath<String>) -> Response {
    if state.remove(&id) {
        StatusCode::NO_CONTENT.into_response()
    } else {
        not_found("Kernel")
    }
}

async fn interrupt_kernel(State(state): State<Arc<ServerState>>, UrlPath(id): UrlPath<String>) -> Response {
    let Some(kernel) = state.kernel(&id) else { return not_found("Kernel") };
    match state.send(&kernel, json!({ "type": "interrupt" })) {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(error) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "message": error }))).into_response(),
    }
}

async fn restart_kernel(State(state): State<Arc<ServerState>>, UrlPath(id): UrlPath<String>) -> Response {
    let Some(kernel) = state.kernel(&id) else { return not_found("Kernel") };
    kernel.set_state("restarting", &json!({}));
    let worker = state.clone();
    let restarting = kernel.clone();
    let started = tokio::task::spawn_blocking(move || {
        worker.processes.stop(&restarting.id);
        // Requests of the old process will never be answered by it.
        restarting.on_exit(None);
        worker.start_process(&restarting)
    })
    .await;
    match started {
        Ok(Ok(())) => Json(kernel.model()).into_response(),
        Ok(Err(error)) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "message": error }))).into_response(),
        Err(error) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "message": error.to_string() }))).into_response(),
    }
}

// ── Contents (inside the project only) ────────────────────────────────────────────────────────

/// A path the client names, as a file inside the project; None when it would leave the project.
fn inside(root: &Path, path: &str) -> Option<PathBuf> {
    let relative = Path::new(path.trim_matches('/'));
    if relative.components().any(|c| !matches!(c, Component::Normal(_))) {
        return None;
    }
    Some(root.join(relative))
}

#[derive(serde::Deserialize, Default)]
struct ContentQuery {
    content: Option<String>,
    format: Option<String>,
}

fn file_model(relative: &str, path: &Path, with_content: bool) -> Value {
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    if path.is_dir() {
        let entries: Vec<Value> = if with_content {
            std::fs::read_dir(path).map(|it| it.flatten().map(|e| file_model(&format!("{}/{}", relative.trim_matches('/'), e.file_name().to_string_lossy()).trim_start_matches('/').to_string(), &e.path(), false)).collect()).unwrap_or_default()
        } else {
            Vec::new()
        };
        return json!({ "name": name, "path": relative, "type": "directory", "format": if with_content { json!("json") } else { Value::Null }, "content": if with_content { Value::Array(entries) } else { Value::Null }, "mimetype": null, "writable": true });
    }
    let content = if with_content { std::fs::read_to_string(path).ok().map(Value::String).unwrap_or(Value::Null) } else { Value::Null };
    json!({ "name": name, "path": relative, "type": "file", "format": if with_content { json!("text") } else { Value::Null }, "content": content, "mimetype": "text/plain", "writable": true })
}

async fn contents_get(State(state): State<Arc<ServerState>>, path: Option<UrlPath<String>>, Query(query): Query<ContentQuery>) -> Response {
    let relative = path.map(|UrlPath(p)| p).unwrap_or_default();
    let Some(file) = inside(&state.root, &relative) else { return (StatusCode::FORBIDDEN, Json(json!({ "message": "Outside the project." }))).into_response() };
    if !file.exists() {
        return not_found("File");
    }
    if query.format.as_deref().map(|f| f != "text").unwrap_or(false) && file.is_file() {
        return (StatusCode::BAD_REQUEST, Json(json!({ "message": "Only text files are served." }))).into_response();
    }
    let with_content = query.content.as_deref().map(|c| c != "0").unwrap_or(true);
    Json(file_model(&relative, &file, with_content)).into_response()
}

async fn contents_put(State(state): State<Arc<ServerState>>, path: Option<UrlPath<String>>, Json(body): Json<Value>) -> Response {
    let relative = path.map(|UrlPath(p)| p).unwrap_or_default();
    let Some(file) = inside(&state.root, &relative).filter(|p| p != &state.root) else { return (StatusCode::FORBIDDEN, Json(json!({ "message": "Outside the project." }))).into_response() };
    let result = match body["type"].as_str() {
        Some("directory") => std::fs::create_dir_all(&file),
        _ => {
            let Some(text) = body["content"].as_str() else { return (StatusCode::BAD_REQUEST, Json(json!({ "message": "Only text content is accepted." }))).into_response() };
            if text.len() > MAX_REQUEST_BYTES {
                return (StatusCode::PAYLOAD_TOO_LARGE, Json(json!({ "message": "Too large." }))).into_response();
            }
            file.parent().map(std::fs::create_dir_all).transpose().and_then(|_| std::fs::write(&file, text))
        }
    };
    match result {
        Ok(()) => (StatusCode::CREATED, Json(file_model(&relative, &file, false))).into_response(),
        Err(error) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "message": error.to_string() }))).into_response(),
    }
}

async fn contents_delete(State(state): State<Arc<ServerState>>, path: Option<UrlPath<String>>) -> Response {
    let relative = path.map(|UrlPath(p)| p).unwrap_or_default();
    let Some(file) = inside(&state.root, &relative).filter(|p| p != &state.root) else { return (StatusCode::FORBIDDEN, Json(json!({ "message": "Outside the project." }))).into_response() };
    if !file.exists() {
        return not_found("File");
    }
    // Files only: a client asking to remove a folder of the project is refused.
    match if file.is_file() { std::fs::remove_file(&file) } else { Err(std::io::Error::other("Folders are not removed.")) } {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(error) => (StatusCode::BAD_REQUEST, Json(json!({ "message": error.to_string() }))).into_response(),
    }
}

// ── The kernel's channels ─────────────────────────────────────────────────────────────────────

async fn channels(State(state): State<Arc<ServerState>>, UrlPath(id): UrlPath<String>, upgrade: WebSocketUpgrade) -> Response {
    let Some(kernel) = state.kernel(&id) else { return not_found("Kernel") };
    upgrade.max_message_size(MAX_REQUEST_BYTES).on_upgrade(move |socket| serve_socket(state, kernel, socket))
}

async fn serve_socket(state: Arc<ServerState>, kernel: Arc<JKernel>, socket: WebSocket) {
    kernel.connections.fetch_add(1, Ordering::Relaxed);
    let (mut sink, mut stream) = socket.split();
    let mut events = kernel.events.subscribe();
    let forward = tokio::spawn(async move {
        loop {
            match events.recv().await {
                Ok(message) => {
                    if sink.send(WsMessage::Text(message.to_string())).await.is_err() {
                        break;
                    }
                }
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(broadcast::error::RecvError::Closed) => break,
            }
        }
    });
    while let Some(Ok(frame)) = stream.next().await {
        let request = match frame {
            WsMessage::Text(text) => serde_json::from_str::<Value>(&text).ok(),
            WsMessage::Binary(bytes) => decode_frame(&bytes),
            WsMessage::Close(_) => break,
            _ => None,
        };
        if let Some(request) = request {
            handle_request(&state, &kernel, request);
        }
    }
    forward.abort();
    kernel.connections.fetch_sub(1, Ordering::Relaxed);
}

/// Answers one message a client sent on the channels socket.
fn handle_request(state: &ServerState, kernel: &JKernel, request: Value) {
    let header = request["header"].clone();
    let msg_type = header["msg_type"].as_str().unwrap_or("").to_string();
    let content = &request["content"];
    let reply = |kind: &str, body: Value, channel: &str| kernel.publish(kind, &header, body, channel);
    match msg_type.as_str() {
        "execute_request" => {
            let msg_id = header["msg_id"].as_str().unwrap_or("").to_string();
            let code = content["code"].as_str().unwrap_or("").to_string();
            kernel.parents.lock().unwrap().insert(msg_id.clone(), header.clone());
            kernel.set_state("busy", &header);
            reply("execute_input", json!({ "code": code, "execution_count": null }), "iopub");
            if let Err(error) = state.send(kernel, json!({ "type": "jrun", "id": msg_id, "code": code, "allowInstall": state.allow_install })) {
                kernel.parents.lock().unwrap().remove(&msg_id);
                reply("error", json!({ "ename": "DeadKernelError", "evalue": error, "traceback": [] }), "iopub");
                reply("execute_reply", json!({ "status": "error", "execution_count": null, "ename": "DeadKernelError", "evalue": error, "traceback": [] }), "shell");
                kernel.set_state("idle", &header);
            }
        }
        "kernel_info_request" => {
            kernel.set_state("busy", &header);
            let version = kernel.python.lock().unwrap().clone();
            reply(
                "kernel_info_reply",
                json!({
                    "status": "ok",
                    "protocol_version": "5.3",
                    "implementation": "dlway",
                    "implementation_version": env!("CARGO_PKG_VERSION"),
                    "language_info": { "name": "python", "version": version, "mimetype": "text/x-python", "file_extension": ".py", "pygments_lexer": "ipython3", "codemirror_mode": { "name": "ipython", "version": 3 }, "nbconvert_exporter": "python" },
                    "banner": format!("DLWAY · {}", state.display_name),
                    "help_links": [],
                }),
                "shell",
            );
            kernel.set_state("idle", &header);
        }
        "complete_request" => {
            let msg_id = header["msg_id"].as_str().unwrap_or("").to_string();
            let cursor = content["cursor_pos"].clone();
            kernel.parents.lock().unwrap().insert(msg_id.clone(), header.clone());
            if state.send(kernel, json!({ "type": "jcomplete", "id": msg_id, "code": content["code"], "cursor": cursor })).is_err() {
                kernel.parents.lock().unwrap().remove(&msg_id);
                reply("complete_reply", json!({ "status": "ok", "matches": [], "cursor_start": cursor, "cursor_end": cursor, "metadata": {} }), "shell");
            }
        }
        "inspect_request" => reply("inspect_reply", json!({ "status": "ok", "found": false, "data": {}, "metadata": {} }), "shell"),
        "is_complete_request" => reply("is_complete_reply", json!({ "status": "unknown" }), "shell"),
        "history_request" => reply("history_reply", json!({ "status": "ok", "history": [] }), "shell"),
        "comm_info_request" => reply("comm_info_reply", json!({ "status": "ok", "comms": {} }), "shell"),
        "interrupt_request" => {
            let _ = state.send(kernel, json!({ "type": "interrupt" }));
            reply("interrupt_reply", json!({ "status": "ok" }), "control");
        }
        "shutdown_request" => {
            reply("shutdown_reply", json!({ "status": "ok", "restart": false }), "control");
            state.remove(&kernel.id);
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio_tungstenite::tungstenite::Message as Client;

    fn system_env() -> Option<Env> {
        let python = which::which("python").or_else(|_| which::which("python3")).ok()?;
        if python.to_string_lossy().to_lowercase().contains("windowsapps") {
            return None;
        }
        let (prefix, _) = super::super::discover::classify(&python);
        Some(Env { prefix, python, kind: super::super::Kind::System })
    }

    fn frame(message: &Value) -> Vec<u8> {
        let json = message.to_string().into_bytes();
        let mut out = Vec::with_capacity(json.len() + 8);
        out.extend_from_slice(&1u32.to_be_bytes());
        out.extend_from_slice(&8u32.to_be_bytes());
        out.extend_from_slice(&json);
        out
    }

    fn execute(code: &str, msg_id: &str) -> Value {
        json!({ "channel": "shell", "header": { "msg_id": msg_id, "msg_type": "execute_request", "session": "s", "username": "t", "version": "5.3" }, "parent_header": {}, "metadata": {}, "content": { "code": code, "silent": false, "store_history": true, "user_expressions": {}, "allow_stdin": false, "stop_on_error": true } })
    }

    #[test]
    fn decodes_both_framings() {
        let message = json!({ "header": { "msg_id": "x" } });
        assert_eq!(decode_frame(&frame(&message)).unwrap()["header"]["msg_id"], "x");
        assert_eq!(decode_frame(message.to_string().as_bytes()).unwrap()["header"]["msg_id"], "x");
        assert!(decode_frame(&[0, 0, 0, 0, 0, 0, 0, 8]).is_none());
    }

    #[test]
    fn paths_stay_inside_the_project() {
        let root = Path::new("/project");
        assert_eq!(inside(root, "a/b.txt"), Some(root.join("a/b.txt")));
        assert!(inside(root, "../x").is_none());
        assert!(inside(root, "a/../../x").is_none());
        assert!(inside(root, "/etc/passwd").map(|p| p.starts_with(root)).unwrap_or(true));
    }

    #[test]
    fn origins_of_the_app_only() {
        assert!(allowed_origin("http://tauri.localhost"));
        assert!(allowed_origin("http://localhost:5199"));
        assert!(!allowed_origin("https://evil.example"));
        assert!(!allowed_origin("http://localhost.evil.example"));
    }

    /// Runs code the way the Studio's client does and collects what came back for it, up to idle.
    async fn run(url: &str, token: &str, kernel: &str, code: &str) -> Vec<Value> {
        let ws = format!("ws://{}/api/kernels/{kernel}/channels?session_id=s&token={token}", url.trim_start_matches("http://"));
        let (mut socket, _) = tokio_tungstenite::connect_async(ws).await.expect("the channels open");
        let id = new_id();
        socket.send(Client::Binary(frame(&execute(code, &id)))).await.unwrap();
        let mut seen = Vec::new();
        let mut busy = false;
        while let Some(Ok(Client::Text(text))) = tokio::time::timeout(std::time::Duration::from_secs(30), socket.next()).await.expect("an answer in time") {
            let message: Value = serde_json::from_str(&text).unwrap();
            if message["parent_header"]["msg_id"] != id {
                continue;
            }
            let kind = message["header"]["msg_type"].as_str().unwrap().to_string();
            let state = message["content"]["execution_state"].as_str().unwrap_or("").to_string();
            seen.push(message);
            if kind == "status" && state == "busy" {
                busy = true;
            }
            if kind == "status" && state == "idle" && busy {
                break;
            }
        }
        seen
    }

    fn of_type<'a>(messages: &'a [Value], kind: &str) -> Vec<&'a Value> {
        messages.iter().filter(|m| m["header"]["msg_type"] == kind).collect()
    }

    #[tokio::test]
    async fn a_matplotlib_figure_comes_back_as_a_png() {
        let Some(env) = system_env() else { return };
        let has_matplotlib = std::process::Command::new(&env.python).args(["-c", "import matplotlib"]).output().map(|o| o.status.success()).unwrap_or(false);
        if !has_matplotlib {
            return;
        }
        let home = std::env::temp_dir().join(format!("dlway-jupyter-home-{}", new_id()));
        let root = std::env::temp_dir().join(format!("dlway-jupyter-root-{}", new_id()));
        std::fs::create_dir_all(&root).unwrap();
        let server = JupyterServer::start(&root, &env, &home, "Python (test)").await.unwrap();
        let http = reqwest::Client::new();
        let kernel: Value = http.post(format!("{}/api/kernels", server.url())).header("Authorization", format!("token {}", server.token)).json(&json!({})).send().await.unwrap().json().await.unwrap();
        let id = kernel["id"].as_str().unwrap();
        // plt.show() during the run, and a figure left open at the end, both arrive as images.
        let messages = run(&server.url(), &server.token, id, "import matplotlib.pyplot as plt\nplt.plot([1, 2, 3])\nplt.show()\nplt.figure()\nplt.bar([1], [2])").await;
        let images: Vec<&Value> = of_type(&messages, "display_data").into_iter().filter(|m| m["content"]["data"]["image/png"].is_string()).collect();
        assert_eq!(images.len(), 2, "{messages:#?}");
        let png = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, images[0]["content"]["data"]["image/png"].as_str().unwrap()).unwrap();
        assert_eq!(&png[1..4], b"PNG");
        server.stop();
        let _ = std::fs::remove_dir_all(root);
        let _ = std::fs::remove_dir_all(home);
    }

    #[tokio::test]
    async fn the_studio_client_runs_code_gets_errors_and_can_interrupt() {
        let Some(env) = system_env() else { return };
        let home = std::env::temp_dir().join(format!("dlway-jupyter-home-{}", new_id()));
        let root = std::env::temp_dir().join(format!("dlway-jupyter-root-{}", new_id()));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("notes.txt"), "hello file").unwrap();
        let server = JupyterServer::start(&root, &env, &home, "Python (test)").await.unwrap();
        let url = server.url();
        let http = reqwest::Client::new();

        // Without the token: refused.
        assert_eq!(http.get(format!("{url}/api/kernels")).send().await.unwrap().status(), 403);
        // A page from elsewhere: refused even with the token.
        assert_eq!(http.get(format!("{url}/api/kernels")).header("Origin", "https://evil.example").header("Authorization", format!("token {}", server.token)).send().await.unwrap().status(), 403);

        let auth = format!("token {}", server.token);
        let list: Value = http.get(format!("{url}/api/kernels")).header("Authorization", &auth).send().await.unwrap().json().await.unwrap();
        assert_eq!(list, json!([]));
        let created = http.post(format!("{url}/api/kernels")).header("Authorization", &auth).json(&json!({ "name": "python3" })).send().await.unwrap();
        assert_eq!(created.status(), 201);
        let kernel: Value = created.json().await.unwrap();
        let id = kernel["id"].as_str().unwrap().to_string();

        let messages = run(&url, &server.token, &id, "x = 40\nprint('hello')\nx + 2").await;
        let streams: Vec<String> = of_type(&messages, "stream").iter().map(|m| m["content"]["text"].as_str().unwrap().to_string()).collect();
        assert_eq!(streams.concat(), "hello\n");
        assert_eq!(of_type(&messages, "execute_result")[0]["content"]["data"]["text/plain"], "42");
        assert_eq!(of_type(&messages, "execute_reply")[0]["content"]["status"], "ok");

        let messages = run(&url, &server.token, &id, "1 / 0").await;
        let error = of_type(&messages, "error")[0];
        assert_eq!(error["content"]["ename"], "ZeroDivisionError");
        assert_eq!(of_type(&messages, "execute_reply")[0]["content"]["status"], "error");

        // Variables persist; the working folder is the project.
        let messages = run(&url, &server.token, &id, "import os\nprint(x, open('notes.txt').read())").await;
        assert_eq!(of_type(&messages, "stream")[0]["content"]["text"], "40 hello file\n");

        // An interrupt stops a long run and the kernel keeps working.
        let (url2, token2, id2) = (url.clone(), server.token.clone(), id.clone());
        let long = tokio::spawn(async move { run(&url2, &token2, &id2, "import time\nwhile True:\n    time.sleep(0.05)").await });
        tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
        assert_eq!(http.post(format!("{url}/api/kernels/{id}/interrupt")).header("Authorization", &auth).send().await.unwrap().status(), 204);
        let messages = long.await.unwrap();
        assert_eq!(of_type(&messages, "error")[0]["content"]["ename"], "KeyboardInterrupt");
        let messages = run(&url, &server.token, &id, "print('still here')").await;
        assert_eq!(of_type(&messages, "stream")[0]["content"]["text"], "still here\n");

        // The person's own environment: code cannot install packages by itself.
        let messages = run(&url, &server.token, &id, "import subprocess, sys\nsubprocess.check_call([sys.executable, '-m', 'pip', 'install', 'surely-not-a-real-package-zz'])").await;
        let error = of_type(&messages, "error")[0];
        assert_eq!(error["content"]["ename"], "PermissionError", "{messages:#?}");
        let messages = run(&url, &server.token, &id, "import subprocess, sys\nprint(subprocess.run([sys.executable, '-c', 'print(3)'], capture_output=True, text=True).stdout.strip())").await;
        assert_eq!(of_type(&messages, "stream")[0]["content"]["text"], "3\n");

        // Contents: inside the project only.
        let model: Value = http.get(format!("{url}/api/contents/notes.txt?content=1&format=text")).header("Authorization", &auth).send().await.unwrap().json().await.unwrap();
        assert_eq!(model["content"], "hello file");
        assert_eq!(http.get(format!("{url}/api/contents/..%2Fx")).header("Authorization", &auth).send().await.unwrap().status(), 403);

        // Restart forgets variables.
        assert_eq!(http.post(format!("{url}/api/kernels/{id}/restart")).header("Authorization", &auth).send().await.unwrap().status(), 200);
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        let messages = run(&url, &server.token, &id, "print('x' in globals())").await;
        assert_eq!(of_type(&messages, "stream")[0]["content"]["text"], "False\n");

        assert_eq!(http.delete(format!("{url}/api/kernels/{id}")).header("Authorization", &auth).send().await.unwrap().status(), 204);
        assert_eq!(server.kernel_count(), 0);
        server.stop();
        let _ = std::fs::remove_dir_all(root);
        let _ = std::fs::remove_dir_all(home);
    }

    /// What the notebook editor needs beyond running cells: completion from the running kernel, and IPython's
    /// `%magics` and `!commands`.
    #[tokio::test]
    async fn a_notebook_gets_completions_and_runs_magics() {
        let Some(env) = system_env() else { return };
        let home = std::env::temp_dir().join(format!("dlway-jupyter-home-{}", new_id()));
        let root = std::env::temp_dir().join(format!("dlway-jupyter-root-{}", new_id()));
        std::fs::create_dir_all(&root).unwrap();
        let server = JupyterServer::start(&root, &env, &home, "Python (test)").await.unwrap();
        let http = reqwest::Client::new();
        let kernel: Value = http.post(format!("{}/api/kernels", server.url())).header("Authorization", format!("token {}", server.token)).json(&json!({})).send().await.unwrap().json().await.unwrap();
        let id = kernel["id"].as_str().unwrap();

        // A magic is skipped, a shell line runs and its output comes back with the cell's.
        let messages = run(&server.url(), &server.token, id, "%matplotlib inline\n!echo from-the-shell\nalpha_value = 1").await;
        let text: String = of_type(&messages, "stream").iter().map(|m| m["content"]["text"].as_str().unwrap().to_string()).collect();
        assert_eq!(text.trim(), "from-the-shell", "{messages:#?}");
        assert_eq!(of_type(&messages, "execute_reply")[0]["content"]["status"], "ok");

        let ws = format!("ws://{}/api/kernels/{id}/channels?session_id=s&token={}", server.url().trim_start_matches("http://"), server.token);
        let (mut socket, _) = tokio_tungstenite::connect_async(ws).await.expect("the channels open");
        let msg_id = new_id();
        let request = json!({ "channel": "shell", "header": { "msg_id": msg_id, "msg_type": "complete_request", "session": "s", "username": "t", "version": "5.3" }, "parent_header": {}, "metadata": {}, "content": { "code": "alpha_", "cursor_pos": 6 } });
        socket.send(Client::Binary(frame(&request))).await.unwrap();
        let reply = loop {
            let Some(Ok(Client::Text(text))) = tokio::time::timeout(std::time::Duration::from_secs(30), socket.next()).await.expect("an answer in time") else { panic!("the channel closed") };
            let message: Value = serde_json::from_str(&text).unwrap();
            if message["header"]["msg_type"] == "complete_reply" && message["parent_header"]["msg_id"] == msg_id {
                break message;
            }
        };
        assert!(reply["content"]["matches"].as_array().unwrap().iter().any(|m| m == "alpha_value"), "{reply:#?}");
        assert_eq!(reply["content"]["cursor_start"], 0);
        server.stop();
        let _ = std::fs::remove_dir_all(root);
        let _ = std::fs::remove_dir_all(home);
    }
}
