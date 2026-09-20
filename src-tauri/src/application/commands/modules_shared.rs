//! Tauri commands shared across DLWAY modules:
//! - the job runner (subprocess spawn/cancel/status/tail) — see `module_jobs`.
//! - the findings store (compliance/quality scanner results) — see `findings_store`.

use crate::domain::services::preview_server::{self, PreviewServerHandle};
use crate::findings_store::{self, Finding, FindingsFilter, FindingsStats};
use crate::module_jobs::{self, JobHandle, JobRecord, JobSpec};
use std::path::Path;
use tauri::AppHandle;

#[tauri::command]
pub async fn module_job_start(app: AppHandle, spec: JobSpec) -> Result<JobHandle, String> {
    module_jobs::start(app, spec).await
}

#[tauri::command]
pub fn module_job_cancel(job_id: String) -> Result<(), String> {
    module_jobs::cancel(&job_id)
}

#[tauri::command]
pub fn module_job_status(job_id: String) -> Result<JobRecord, String> {
    module_jobs::status(&job_id)
}

#[tauri::command]
pub fn module_job_list(module_id: String) -> Result<Vec<JobRecord>, String> {
    module_jobs::list(&module_id)
}

#[tauri::command]
pub fn module_job_tail(job_id: String, lines: usize) -> Result<Vec<String>, String> {
    module_jobs::tail(&job_id, lines)
}

#[tauri::command]
pub fn findings_query(root: String, filter: FindingsFilter) -> Result<Vec<Finding>, String> {
    findings_store::query(Path::new(&root), &filter)
}

#[tauri::command]
pub fn findings_set_status(root: String, ids: Vec<String>, status: String) -> Result<usize, String> {
    findings_store::set_status(Path::new(&root), &ids, &status)
}

#[tauri::command]
pub fn findings_stats(root: String) -> Result<FindingsStats, String> {
    findings_store::stats(Path::new(&root))
}

#[tauri::command]
pub fn findings_export(root: String, filter: FindingsFilter) -> Result<String, String> {
    findings_store::export_json(Path::new(&root), &filter)
}

#[tauri::command]
pub async fn preview_serve_dir(dir: String, workspace_root: Option<String>) -> Result<PreviewServerHandle, String> {
    preview_server::serve_dir(dir, workspace_root).await
}

#[tauri::command]
pub fn preview_stop(server_id: String) -> Result<(), String> {
    preview_server::stop(&server_id)
}
