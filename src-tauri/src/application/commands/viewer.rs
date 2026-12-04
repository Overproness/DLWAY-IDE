//! Commands for opening files that are not text in the IDE (docs/native-port/15 item 1). The work is in
//! `domain/editor/viewer.rs`.

use std::path::PathBuf;

use serde_json::Value;
use tauri::ipc::Response;

use crate::domain::editor::viewer::{self, Probe, TablePage};

fn existing(path: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(path);
    if path.is_file() {
        Ok(path)
    } else {
        Err(format!("{} is not a file.", path.display()))
    }
}

#[tauri::command]
pub async fn file_probe(path: String) -> Result<Probe, String> {
    let path = existing(&path)?;
    tauri::async_runtime::spawn_blocking(move || viewer::probe(&path)).await.map_err(|e| e.to_string())?
}

/// The first `max` bytes of a file (at most 200 MB), for the image, PDF, media and hex viewers.
#[tauri::command]
pub async fn file_head(path: String, max: u64) -> Result<Response, String> {
    let path = existing(&path)?;
    let max = max.min(200 * 1024 * 1024) as usize;
    let bytes = tauri::async_runtime::spawn_blocking(move || viewer::head(&path, max)).await.map_err(|e| e.to_string())??;
    Ok(Response::new(bytes))
}

#[tauri::command]
pub async fn table_page(path: String, offset: u64, limit: u64) -> Result<TablePage, String> {
    let path = existing(&path)?;
    tauri::async_runtime::spawn_blocking(move || viewer::table_page(&path, offset, limit)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn model_summary(path: String) -> Result<Value, String> {
    let path = existing(&path)?;
    tauri::async_runtime::spawn_blocking(move || viewer::model_summary(&path)).await.map_err(|e| e.to_string())?
}
