//! Sentence embeddings (docs/native-port/08 step 2): the same Hugging Face model files transformers.js uses in the
//! page (`<model>/tokenizer.json` and `onnx/model_quantized.onnx`, its default in the browser), tokenised by Hugging
//! Face's own `tokenizers` crate and run by ONNX Runtime; mean pooling over the attention mask, then L2 normalisation,
//! as the page's `feature-extraction` pipeline is called with (`pooling: "mean", normalize: true`).
//!
//! Models are downloaded once into `<DLWAY home>/models/<owner>/<name>/`.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Instant;

use duckdb::types::Value;
use duckdb::Connection;
use ort::session::Session;
use ort::value::TensorRef;
use tokenizers::{PaddingParams, Tokenizer, TruncationParams};

use super::onnx::Device;

/// The model file for a transformers.js dtype (its `DEFAULT_DTYPE_SUFFIX_MAPPING`): `q8`, the page's WebAssembly
/// default, is `onnx/model_quantized.onnx`; `fp32` is `onnx/model.onnx`.
pub fn model_file(dtype: &str) -> Result<&'static str, String> {
    Ok(match dtype {
        "q8" | "" => "onnx/model_quantized.onnx",
        "fp32" => "onnx/model.onnx",
        "fp16" => "onnx/model_fp16.onnx",
        "int8" => "onnx/model_int8.onnx",
        "uint8" => "onnx/model_uint8.onnx",
        "q4" => "onnx/model_q4.onnx",
        other => return Err(format!("DLWAY does not run the {other} form of a model natively yet.")),
    })
}
const TOKENIZER_FILES: [&str; 2] = ["tokenizer.json", "tokenizer_config.json"];

fn text(error: impl std::fmt::Display) -> String {
    error.to_string()
}

/// `owner/name` with the characters Hugging Face allows; nothing that could leave the models folder.
pub fn valid_model_id(id: &str) -> bool {
    let mut parts = id.split('/');
    let ok = |p: Option<&str>| p.map(|p| !p.is_empty() && p != "." && p != ".." && p.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))).unwrap_or(false);
    ok(parts.next()) && ok(parts.next()) && parts.next().is_none()
}

pub fn model_dir(home: &Path, id: &str) -> PathBuf {
    let mut dir = home.join("models");
    for part in id.split('/') {
        dir.push(part);
    }
    dir
}

/// Downloads the model's files from Hugging Face once.
pub async fn ensure_model(home: &Path, id: &str, dtype: &str, report: &(dyn Fn(&str) + Send + Sync)) -> Result<PathBuf, String> {
    if !valid_model_id(id) {
        return Err(format!("{id} is not a Hugging Face model name (owner/name)."));
    }
    let dir = model_dir(home, id);
    let files = [TOKENIZER_FILES[0], TOKENIZER_FILES[1], model_file(dtype)?];
    if files.iter().all(|f| dir.join(f).is_file()) {
        return Ok(dir);
    }
    let client = reqwest::Client::builder().user_agent("DLWAY").connect_timeout(std::time::Duration::from_secs(20)).build().map_err(text)?;
    for file in files {
        let target = dir.join(file);
        if target.is_file() {
            continue;
        }
        report(&format!("Downloading {id}: {file}"));
        let url = format!("https://huggingface.co/{id}/resolve/main/{file}");
        let response = client.get(&url).send().await.map_err(|e| format!("Downloading {id} failed: no network? ({})", e.without_url()))?;
        if !response.status().is_success() {
            return Err(format!("Hugging Face answered {} for {id}/{file}.", response.status().as_u16()));
        }
        let bytes = response.bytes().await.map_err(|e| format!("Downloading {id} failed: {}", e.without_url()))?;
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent).map_err(text)?;
        }
        let temp = target.with_extension("download");
        std::fs::write(&temp, &bytes).map_err(text)?;
        std::fs::rename(&temp, &target).map_err(text)?;
    }
    Ok(dir)
}

pub struct Embedder {
    tokenizer: Tokenizer,
    session: Session,
    /// The model's inputs: `input_ids`, `attention_mask`, and `token_type_ids` for BERT-like models.
    inputs: Vec<String>,
    output: String,
    pub provider: &'static str,
}

impl Embedder {
    pub fn open(dir: &Path, dtype: &str, device: Device) -> Result<Embedder, String> {
        let mut tokenizer = Tokenizer::from_file(dir.join("tokenizer.json")).map_err(|e| format!("The tokenizer could not be read: {e}"))?;
        // transformers.js pads to the longest text of a batch and truncates at the tokenizer's model_max_length.
        let max_length = std::fs::read(dir.join("tokenizer_config.json"))
            .ok()
            .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
            .and_then(|c| c["model_max_length"].as_f64())
            .filter(|n| *n >= 1.0 && *n <= 1_000_000.0)
            .map(|n| n as usize)
            .unwrap_or(512);
        tokenizer.with_padding(Some(PaddingParams::default()));
        tokenizer.with_truncation(Some(TruncationParams { max_length, ..Default::default() })).map_err(text)?;
        let model = dir.join(model_file(dtype)?);
        let (session, provider) = open_session(&model, device)?;
        let inputs = session.inputs().iter().map(|i| i.name().to_string()).collect();
        let output = session.outputs().first().ok_or("The model has no output.")?.name().to_string();
        Ok(Embedder { tokenizer, session, inputs, output, provider })
    }

    /// One normalised vector per text.
    pub fn embed(&mut self, texts: &[String]) -> Result<Vec<Vec<f32>>, String> {
        if texts.is_empty() {
            return Ok(Vec::new());
        }
        let encodings = self.tokenizer.encode_batch(texts.to_vec(), true).map_err(text)?;
        let batch = encodings.len();
        let length = encodings.iter().map(|e| e.get_ids().len()).max().unwrap_or(0);
        let mut ids = Vec::with_capacity(batch * length);
        let mut mask = Vec::with_capacity(batch * length);
        let mut types = Vec::with_capacity(batch * length);
        for e in &encodings {
            ids.extend(e.get_ids().iter().map(|v| *v as i64));
            mask.extend(e.get_attention_mask().iter().map(|v| *v as i64));
            types.extend(e.get_type_ids().iter().map(|v| *v as i64));
        }
        let shape = [batch, length];
        let mut feed: Vec<(std::borrow::Cow<'_, str>, ort::session::SessionInputValue<'_>)> = Vec::new();
        for name in &self.inputs {
            let data: &[i64] = match name.as_str() {
                "input_ids" => &ids,
                "attention_mask" => &mask,
                "token_type_ids" => &types,
                other => return Err(format!("The model asks for an input DLWAY does not know: {other}.")),
            };
            feed.push((name.as_str().into(), TensorRef::from_array_view((shape, data)).map_err(text)?.into()));
        }
        let outputs = self.session.run(feed).map_err(|e| format!("The model failed: {e}"))?;
        let (out_shape, hidden) = outputs[self.output.as_str()].try_extract_tensor::<f32>().map_err(text)?;
        if out_shape.len() != 3 || out_shape[0] as usize != batch || out_shape[1] as usize != length {
            return Err(format!("The model's output has shape {:?}, not [batch, tokens, size].", &out_shape[..]));
        }
        let size = out_shape[2] as usize;
        Ok((0..batch).map(|b| mean_normalised(&hidden[b * length * size..(b + 1) * length * size], &mask[b * length..(b + 1) * length], size)).collect())
    }
}

/// Mean of the token vectors the mask keeps, then divided by its length (L2).
pub fn mean_normalised(hidden: &[f32], mask: &[i64], size: usize) -> Vec<f32> {
    let mut sum = vec![0f32; size];
    let mut count = 0f32;
    for (t, keep) in mask.iter().enumerate() {
        if *keep == 0 {
            continue;
        }
        count += 1.0;
        for (s, v) in sum.iter_mut().zip(&hidden[t * size..(t + 1) * size]) {
            *s += v;
        }
    }
    let mean: Vec<f32> = sum.iter().map(|s| s / count.max(1.0)).collect();
    let norm = mean.iter().map(|v| v * v).sum::<f32>().sqrt().max(1e-12);
    mean.iter().map(|v| v / norm).collect()
}

fn open_session(model: &Path, device: Device) -> Result<(Session, &'static str), String> {
    let build = |gpu: bool| -> Result<Session, String> {
        let builder = Session::builder().map_err(text)?;
        let mut builder = if gpu {
            builder
                .with_memory_pattern(false)
                .map_err(text)?
                .with_parallel_execution(false)
                .map_err(text)?
                .with_execution_providers([ort::ep::DirectML::default().build().error_on_failure()])
                .map_err(text)?
        } else {
            builder
        };
        builder.commit_from_file(model).map_err(|e| format!("The model could not be opened: {e}"))
    };
    if device != Device::Cpu && cfg!(windows) {
        match build(true) {
            Ok(session) => return Ok((session, "directml")),
            Err(error) if device == Device::Gpu => return Err(error),
            Err(_) => {}
        }
    }
    Ok((build(false)?, "cpu"))
}

/// Opened models, kept between calls (opening one takes a second or more).
static OPEN: Mutex<Option<HashMap<(PathBuf, String), Embedder>>> = Mutex::new(None);

/// Runs `work` with the embedder for a model folder and device, opening it the first time.
pub fn with_embedder<R>(dir: &Path, dtype: &str, device: Device, work: impl FnOnce(&mut Embedder) -> Result<R, String>) -> Result<R, String> {
    let mut slot = OPEN.lock().unwrap_or_else(|p| p.into_inner());
    let open = slot.get_or_insert_with(HashMap::new);
    let key = (dir.to_path_buf(), format!("{dtype}/{device:?}"));
    if !open.contains_key(&key) {
        open.insert(key.clone(), Embedder::open(dir, dtype, device)?);
    }
    work(open.get_mut(&key).expect("just opened"))
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmbedTableSpec {
    /// The rows: a query the engine runs.
    pub sql: String,
    /// The text column to embed.
    pub column: String,
    /// The engine table written: `row_index`, `embedding FLOAT[]`.
    pub table: String,
    #[serde(default)]
    pub batch_size: Option<usize>,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EmbedTableResult {
    pub rows: u64,
    pub dimensions: usize,
    pub provider: &'static str,
    pub millis: u64,
}

/// Embeds every row's text into a new engine table, a batch at a time.
pub fn embed_table(connection: &Connection, rewrite: &dyn Fn(&str) -> String, embedder: &mut Embedder, spec: &EmbedTableSpec) -> Result<EmbedTableResult, String> {
    let started = Instant::now();
    let quoted = |name: &str| format!("\"{}\"", name.replace('"', "\"\""));
    let sql = format!("SELECT CAST({} AS VARCHAR) FROM ({}) AS dlway_rows", quoted(&spec.column), rewrite(spec.sql.trim().trim_end_matches(';')));
    // DuckDB's appender takes no lists: the vectors go in as text, then become FLOAT[] in one statement.
    let staging = format!("{}__staging", spec.table);
    connection.execute_batch(&format!("CREATE OR REPLACE TABLE {} (row_index BIGINT, embedding VARCHAR)", quoted(&staging))).map_err(text)?;
    let mut statement = connection.prepare(&sql).map_err(text)?;
    let mut rows = statement.query([]).map_err(text)?;
    let writer = connection.try_clone().map_err(text)?;
    let mut appender = writer.appender(&staging).map_err(text)?;
    let batch = spec.batch_size.unwrap_or(64).clamp(1, 4096);
    let mut pending: Vec<String> = Vec::with_capacity(batch);
    let mut index: i64 = 0;
    let mut dimensions = 0;
    let mut flush = |pending: &mut Vec<String>, index: &mut i64| -> Result<(), String> {
        if pending.is_empty() {
            return Ok(());
        }
        for vector in embedder.embed(pending)? {
            dimensions = vector.len();
            let list = format!("[{}]", vector.iter().map(|v| v.to_string()).collect::<Vec<_>>().join(","));
            appender.append_row(duckdb::appender_params_from_iter([Value::BigInt(*index), Value::Text(list)])).map_err(text)?;
            *index += 1;
        }
        pending.clear();
        Ok(())
    };
    while let Some(row) = rows.next().map_err(text)? {
        let value: Option<String> = row.get(0).map_err(text)?;
        pending.push(value.unwrap_or_default());
        if pending.len() == batch {
            flush(&mut pending, &mut index)?;
        }
    }
    flush(&mut pending, &mut index)?;
    drop(flush);
    appender.flush().map_err(text)?;
    drop(appender);
    connection
        .execute_batch(&format!(
            "CREATE OR REPLACE TABLE {t} AS SELECT row_index, CAST(embedding AS FLOAT[]) AS embedding FROM {s} ORDER BY row_index; DROP TABLE {s};",
            t = quoted(&spec.table),
            s = quoted(&staging)
        ))
        .map_err(text)?;
    Ok(EmbedTableResult { rows: index as u64, dimensions, provider: embedder.provider, millis: started.elapsed().as_millis() as u64 })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_names_cannot_leave_the_models_folder() {
        assert!(valid_model_id("Xenova/all-MiniLM-L6-v2"));
        assert!(!valid_model_id("../secrets"));
        assert!(!valid_model_id("a/../b"));
        assert!(!valid_model_id("a/b/c"));
        assert!(!valid_model_id("a"));
        assert!(!valid_model_id("a\\b/c"));
        let dir = model_dir(Path::new("/home"), "Xenova/all-MiniLM-L6-v2");
        assert!(dir.ends_with("models/Xenova/all-MiniLM-L6-v2") || dir.ends_with("models\\Xenova\\all-MiniLM-L6-v2"));
    }

    #[test]
    fn pooling_keeps_only_masked_tokens_and_normalises() {
        // Two tokens of size 2; the second is padding.
        let v = mean_normalised(&[3.0, 4.0, 100.0, 100.0], &[1, 0], 2);
        assert!((v[0] - 0.6).abs() < 1e-6 && (v[1] - 0.8).abs() < 1e-6);
    }
}
