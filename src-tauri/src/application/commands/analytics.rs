//! The web's analytics ported to Rust (`domain::analytics`, docs/native-port/05 and 17 Part A), for the Studio frame:
//! the text steps over a large column, a picture step on one picture, and any ported function by the web's module and
//! name.

use serde_json::Value;
use tauri::ipc::{InvokeBody, Request, Response};

use crate::domain::analytics::text::batch;
use crate::domain::analytics::vision::{self, Raster, Tables};

/// A text kernel over a column (`domain::analytics::text::batch::rows`). The request (`kernel`, `options`, `count`)
/// is URI-encoded JSON in the `x-request` header; the body is the texts, separated by NUL.
#[tauri::command]
pub async fn analytics_text_rows(request: Request<'_>) -> Result<Response, String> {
    let header = request.headers().get("x-request").and_then(|v| v.to_str().ok()).ok_or_else(|| "The text kernel has no request.".to_string())?;
    let header: Value = serde_json::from_str(&urlencoding::decode(header).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    let kernel = header.get("kernel").and_then(Value::as_str).unwrap_or_default().to_string();
    let options = header.get("options").and_then(Value::as_object).cloned().unwrap_or_default();
    let count = header.get("count").and_then(Value::as_u64).unwrap_or(0) as usize;
    let body = match request.body() {
        InvokeBody::Raw(bytes) => bytes.clone(),
        InvokeBody::Json(_) => return Err("The texts must come as bytes.".to_string()),
    };
    let out = tauri::async_runtime::spawn_blocking(move || batch::rows(&kernel, &options, count, &body)).await.map_err(|e| e.to_string())??;
    Ok(Response::new(out))
}

/// A ported function by the web's module under `lib/` and its name, on the web's JSON arguments (numbers JSON cannot
/// hold as `{"$f": …}`). A text call that would split words the page must split itself is refused with "page".
#[tauri::command]
pub async fn analytics_call(module: String, name: String, args: Vec<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if batch::needs_page(&module, &name, &args) {
            return Err("page".to_string());
        }
        crate::domain::analytics::call(&module, &name, &args)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// A picture step on one picture (`domain::analytics::vision::apply_step`). The body is a little-endian u32, that many
/// bytes of JSON (`width`, `height`, `channels`, `step`, and `kernel`: how many f64 values of the page's Gaussian kernel
/// follow), the kernel, then the pixels. The answer is the result's channel count (one byte) and its pixels, or nothing
/// when the operation is one the page runs.
#[tauri::command]
pub async fn analytics_vision_step(request: Request<'_>) -> Result<Response, String> {
    let body = match request.body() {
        InvokeBody::Raw(bytes) => bytes.clone(),
        InvokeBody::Json(_) => return Err("The picture must come as bytes.".to_string()),
    };
    tauri::async_runtime::spawn_blocking(move || -> Result<Response, String> {
        let bad = || "The picture request is malformed.".to_string();
        let length = u32::from_le_bytes(body.get(0..4).ok_or_else(bad)?.try_into().map_err(|_| bad())?) as usize;
        let header: Value = serde_json::from_slice(body.get(4..4 + length).ok_or_else(bad)?).map_err(|e| e.to_string())?;
        let size = |key: &str| header.get(key).and_then(Value::as_u64).map(|v| v as usize).ok_or_else(bad);
        let (width, height, channels, kernel_len) = (size("width")?, size("height")?, size("channels")?, size("kernel")?);
        let step = header.get("step").and_then(Value::as_object).ok_or_else(bad)?;
        let mut at = 4 + length;
        let kernel = if kernel_len > 0 {
            let bytes = body.get(at..at + kernel_len * 8).ok_or_else(bad)?;
            at += kernel_len * 8;
            Some(bytes.chunks_exact(8).map(|c| f64::from_le_bytes(c.try_into().unwrap())).collect())
        } else {
            None
        };
        let data = body.get(at..).ok_or_else(bad)?.to_vec();
        if !(channels == 1 || channels == 4) || data.len() != width * height * channels {
            return Err(bad());
        }
        let image = Raster { width, height, channels, data };
        Ok(match vision::apply_step(&image, step, &Tables { kernel, ..Tables::default() })? {
            Some(out) => {
                let mut bytes = Vec::with_capacity(out.data.len() + 1);
                bytes.push(out.channels as u8);
                bytes.extend_from_slice(&out.data);
                Response::new(bytes)
            }
            None => Response::new(Vec::new()),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}
