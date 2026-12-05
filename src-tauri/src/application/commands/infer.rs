//! Native inference (docs/native-port/08): ONNX Runtime's state, and scoring an engine query with an ONNX model into
//! a new engine table. The logic is in `domain/infer`.

use std::sync::Mutex;

use tauri::{AppHandle, Emitter, State};

use crate::domain::infer::embed::{self, EmbedTableResult, EmbedTableSpec};
use crate::domain::infer::onnx::{self, Device, ScoreResult, ScoreSpec, Scorer};
use crate::domain::infer::runtime::{self, RuntimeStatus};
use crate::domain::studio::{dlway_home, StudioHost};

/// One scoring at a time: a model on the GPU takes its memory, and two would only slow each other.
static SCORING: Mutex<()> = Mutex::new(());

/// The device asked for, or the hardware-acceleration setting's (plan 12): "CPU only" keeps inference off the GPU.
fn device_or_setting(device: Option<Device>) -> Device {
    device.unwrap_or_else(|| match crate::domain::pyenv::accel::read_choice(&dlway_home()) {
        crate::domain::pyenv::accel::Acceleration::CpuOnly => Device::Cpu,
        _ => Device::Auto,
    })
}

#[tauri::command]
pub fn infer_runtime() -> RuntimeStatus {
    runtime::status(&dlway_home())
}

/// Downloads ONNX Runtime when it is not there yet, reporting progress as `infer-status` events.
#[tauri::command]
pub async fn infer_runtime_install(app: AppHandle) -> Result<RuntimeStatus, String> {
    let report = move |line: &str| {
        let _ = app.emit("infer-status", line.to_string());
    };
    runtime::ensure(&dlway_home(), &report).await?;
    Ok(runtime::status(&dlway_home()))
}

/// Scores `spec.sql` (run on engine connection `session`) with the ONNX model at `model` and writes the predictions to
/// the engine table `spec.table`. The model must be in a folder the Studio may read (the project).
#[tauri::command]
pub async fn infer_score(app: AppHandle, host: State<'_, StudioHost>, session: u64, model: String, spec: ScoreSpec, device: Option<Device>) -> Result<ScoreResult, String> {
    let model = host.fsx.resolve(&model)?;
    if !model.is_file() {
        return Err(format!("{} is not there.", model.display()));
    }
    let report = move |line: &str| {
        let _ = app.emit("infer-status", line.to_string());
    };
    let library = runtime::ensure(&dlway_home(), &report).await?;
    let engine = host.engine.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _one = SCORING.lock().unwrap_or_else(|p| p.into_inner());
        runtime::load(&library)?;
        let mut scorer = Scorer::open(&model, device_or_setting(device))?;
        engine.with_session(session, |connection, rewrite| onnx::score_table(connection, rewrite, &mut scorer, &spec))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Embedded {
    pub vectors: Vec<Vec<f32>>,
    pub provider: &'static str,
    pub millis: u64,
}

/// Sentence embeddings of `texts` with a Hugging Face model (`owner/name`), downloaded once (docs/native-port/08 step 2).
/// `dtype` picks the ONNX file as transformers.js does; fp32 by default, the form whose vectors equal the page's.
#[tauri::command]
pub async fn infer_embed(app: AppHandle, model: String, texts: Vec<String>, dtype: Option<String>, device: Option<Device>) -> Result<Embedded, String> {
    let dtype = dtype.unwrap_or_else(|| "fp32".to_string());
    let report = move |line: &str| {
        let _ = app.emit("infer-status", line.to_string());
    };
    let library = runtime::ensure(&dlway_home(), &report).await?;
    let dir = embed::ensure_model(&dlway_home(), &model, &dtype, &report).await?;
    tauri::async_runtime::spawn_blocking(move || {
        runtime::load(&library)?;
        let started = std::time::Instant::now();
        embed::with_embedder(&dir, &dtype, device_or_setting(device), |embedder| {
            let vectors = embedder.embed(&texts)?;
            Ok(Embedded { vectors, provider: embedder.provider, millis: started.elapsed().as_millis() as u64 })
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Embeds a text column of an engine query into a new engine table (`row_index`, `embedding FLOAT[]`).
#[tauri::command]
pub async fn infer_embed_table(app: AppHandle, host: State<'_, StudioHost>, session: u64, model: String, spec: EmbedTableSpec, dtype: Option<String>, device: Option<Device>) -> Result<EmbedTableResult, String> {
    let dtype = dtype.unwrap_or_else(|| "fp32".to_string());
    let report = move |line: &str| {
        let _ = app.emit("infer-status", line.to_string());
    };
    let library = runtime::ensure(&dlway_home(), &report).await?;
    let dir = embed::ensure_model(&dlway_home(), &model, &dtype, &report).await?;
    let engine = host.engine.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _one = SCORING.lock().unwrap_or_else(|p| p.into_inner());
        runtime::load(&library)?;
        embed::with_embedder(&dir, &dtype, device_or_setting(device), |embedder| engine.with_session(session, |connection, rewrite| embed::embed_table(connection, rewrite, embedder, &spec)))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Trains a Model Builder classical algorithm natively (docs/native-port/02 section C) on rows given as records, and
/// returns what the website's training script reports. For the comparison runner and for small datasets.
#[tauri::command]
pub async fn classical_train_records(headers: Vec<String>, rows: Vec<serde_json::Value>, config: crate::domain::ml::classical::ClassicalConfig) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let records = crate::domain::ml::classical::records_from_json(headers, &rows);
        crate::domain::ml::classical::train(&records, &config)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Serves an ONNX model on this computer (docs/native-port/10 step 2): `GET /` describes it, `POST /predict` answers.
#[tauri::command]
pub async fn serve_onnx_start(app: AppHandle, model: String, port: Option<u16>, device: Option<Device>) -> Result<crate::domain::infer::serve::Served, String> {
    let model = crate::domain::infer::serve::model_path(&model)?;
    let report = move |line: &str| {
        let _ = app.emit("infer-status", line.to_string());
    };
    let library = runtime::ensure(&dlway_home(), &report).await?;
    runtime::load(&library)?;
    crate::domain::infer::serve::start(&model, port.unwrap_or(0), device_or_setting(device)).await
}

#[tauri::command]
pub fn serve_onnx_stop(id: String) -> bool {
    crate::domain::infer::serve::stop(&id)
}

#[tauri::command]
pub fn serve_onnx_list() -> Vec<crate::domain::infer::serve::Served> {
    crate::domain::infer::serve::list()
}
