//! "Run on this computer" for a model (docs/mvs/decisions.md D-35): an ONNX model served on 127.0.0.1 through ONNX
//! Runtime, to try a model as an API before deploying it anywhere. Only this computer can reach it.
//!
//!   GET  /          what the model takes and gives
//!   POST /predict   {"inputs": [[…], …]} → {"outputs": [[…], …], "milliseconds": n}

use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{json, Value};

use super::onnx::{Device, Scorer};

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Served {
    pub id: String,
    pub url: String,
    pub model: String,
    pub inputs: Vec<String>,
    pub outputs: Vec<String>,
    pub provider: &'static str,
}

struct Server {
    info: Served,
    stop: Option<tokio::sync::oneshot::Sender<()>>,
}

fn servers() -> &'static Mutex<HashMap<String, Server>> {
    static SERVERS: std::sync::OnceLock<Mutex<HashMap<String, Server>>> = std::sync::OnceLock::new();
    SERVERS.get_or_init(|| Mutex::new(HashMap::new()))
}

struct Shared {
    scorer: Mutex<Scorer>,
    info: Served,
}

async fn describe(State(shared): State<Arc<Shared>>) -> Json<Value> {
    Json(json!({
        "model": shared.info.model,
        "inputs": shared.info.inputs,
        "outputs": shared.info.outputs,
        "provider": shared.info.provider,
        "usage": "POST /predict with {\"inputs\": [[number, …], …]}: one list of numbers per row, the model's features in order.",
    }))
}

async fn predict(State(shared): State<Arc<Shared>>, Json(body): Json<Value>) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let bad = |message: String| (StatusCode::BAD_REQUEST, Json(json!({ "error": message })));
    let rows = body.get("inputs").and_then(Value::as_array).ok_or_else(|| bad("Send {\"inputs\": [[…], …]}.".into()))?;
    if rows.is_empty() {
        return Ok(Json(json!({ "outputs": [], "milliseconds": 0 })));
    }
    let width = rows[0].as_array().map(Vec::len).unwrap_or(0);
    let mut x: Vec<f32> = Vec::with_capacity(rows.len() * width);
    for (i, row) in rows.iter().enumerate() {
        let cells = row.as_array().filter(|r| r.len() == width).ok_or_else(|| bad(format!("Row {i} does not have {width} numbers like the first.")))?;
        for cell in cells {
            x.push(cell.as_f64().ok_or_else(|| bad(format!("Row {i} has something that is not a number.")))? as f32);
        }
    }
    let shared = shared.clone();
    let n = rows.len();
    let outcome = tokio::task::spawn_blocking(move || {
        let started = Instant::now();
        let mut scorer = shared.scorer.lock().unwrap_or_else(|p| p.into_inner());
        scorer.run(&x, n, width).map(|(y, w)| (y, w, started.elapsed().as_millis() as u64))
    })
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e.to_string() }))))?;
    let (y, out_width, ms) = outcome.map_err(|e| (StatusCode::UNPROCESSABLE_ENTITY, Json(json!({ "error": e }))))?;
    let outputs: Vec<Vec<f64>> = y.chunks(out_width.max(1)).map(|c| c.iter().map(|v| f64::from(*v)).collect()).collect();
    Ok(Json(json!({ "outputs": outputs, "milliseconds": ms })))
}

/// Serves `model` on 127.0.0.1 (`port` 0: any free port). The runtime must already be loaded (runtime::load).
pub async fn start(model: &Path, port: u16, device: Device) -> Result<Served, String> {
    let scorer = Scorer::open(model, device)?;
    let (inputs, outputs) = scorer.names();
    let listener = tokio::net::TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], port))).await.map_err(|e| format!("The port could not be opened: {e}"))?;
    let address = listener.local_addr().map_err(|e| e.to_string())?;
    let id = uuid::Uuid::new_v4().to_string();
    let info = Served {
        id: id.clone(),
        url: format!("http://127.0.0.1:{}", address.port()),
        model: model.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
        inputs,
        outputs,
        provider: scorer.provider,
    };
    let shared = Arc::new(Shared { scorer: Mutex::new(scorer), info: info.clone() });
    let app = Router::new().route("/", get(describe)).route("/predict", post(predict)).with_state(shared);
    let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).with_graceful_shutdown(async move {
            let _ = stopped.await;
        }).await;
    });
    servers().lock().unwrap_or_else(|p| p.into_inner()).insert(id, Server { info: info.clone(), stop: Some(stop) });
    Ok(info)
}

pub fn stop(id: &str) -> bool {
    let server = servers().lock().unwrap_or_else(|p| p.into_inner()).remove(id);
    match server {
        Some(mut s) => {
            if let Some(stop) = s.stop.take() {
                let _ = stop.send(());
            }
            true
        }
        None => false,
    }
}

pub fn list() -> Vec<Served> {
    servers().lock().unwrap_or_else(|p| p.into_inner()).values().map(|s| s.info.clone()).collect()
}

/// A model path as a served model's name.
pub fn model_path(raw: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(raw);
    if !path.is_file() {
        return Err(format!("{raw} is not there."));
    }
    if path.extension().map(|e| e.eq_ignore_ascii_case("onnx")).unwrap_or(false) {
        Ok(path)
    } else {
        Err("Only ONNX models (.onnx) can be served this way.".into())
    }
}
