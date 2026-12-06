//! The native job queue (docs/native-port/17 step J1, `domain::jobs`): listed in the IDE's Jobs panel with the
//! Studio's own jobs, and stopped from there. Each change is sent to the windows as `dlway-job` (the job).

use std::sync::Arc;

use tauri::State;

use crate::domain::jobs::{Job, Jobs};

/// The running and queued jobs, then the finished ones, newest first.
#[tauri::command]
pub async fn jobs_list(jobs: State<'_, Arc<Jobs>>, limit: Option<usize>) -> Result<Vec<Job>, String> {
    let jobs = jobs.inner().clone();
    tauri::async_runtime::spawn_blocking(move || jobs.list(limit.unwrap_or(50).clamp(1, 500))).await.map_err(|e| e.to_string())
}

/// Stops a job of this app. False when it has already ended.
#[tauri::command]
pub async fn jobs_cancel(jobs: State<'_, Arc<Jobs>>, id: String) -> Result<bool, String> {
    Ok(jobs.cancel(&id))
}

/// Forgets the finished jobs.
#[tauri::command]
pub async fn jobs_clear_finished(jobs: State<'_, Arc<Jobs>>) -> Result<(), String> {
    let jobs = jobs.inner().clone();
    tauri::async_runtime::spawn_blocking(move || jobs.clear_finished()).await.map_err(|e| e.to_string())?
}
