//! Native pipeline plans (docs/native-port/17 Part J, `domain::pipelines`): the Studio frame lowers a published
//! pipeline and Rust checks and keeps the plan in the project folder.

use std::sync::Arc;

use tauri::State;

use crate::domain::jobs::Jobs;
use crate::domain::pipelines::plan::{self, Plan};
use crate::domain::pipelines::run;
use crate::domain::studio::StudioHost;

/// Checks and writes a pipeline's plan into the open project folder. False when the plan there already does the same.
#[tauri::command]
pub async fn pipelines_plan_save(host: State<'_, StudioHost>, root: String, plan: Plan) -> Result<bool, String> {
    let root = host.fsx.resolve(&root)?;
    tauri::async_runtime::spawn_blocking(move || plan::save(&root, &plan)).await.map_err(|e| e.to_string())?
}

/// Removes a pipeline's plan (the pipeline was deleted, archived or unpublished). False when it had none.
#[tauri::command]
pub async fn pipelines_plan_remove(host: State<'_, StudioHost>, root: String, pipeline_id: String) -> Result<bool, String> {
    let root = host.fsx.resolve(&root)?;
    tauri::async_runtime::spawn_blocking(move || plan::remove(&root, &pipeline_id)).await.map_err(|e| e.to_string())?
}

/// The plans in the project folder (those that cannot be read are left out).
#[tauri::command]
pub async fn pipelines_plans(host: State<'_, StudioHost>, root: String) -> Result<Vec<Plan>, String> {
    let root = host.fsx.resolve(&root)?;
    tauri::async_runtime::spawn_blocking(move || plan::list(&root).into_iter().flatten().collect()).await.map_err(|e| e.to_string())
}

/// Runs a pipeline's plan now, as a job: the files it saved, or why it did not run.
#[tauri::command]
pub async fn pipelines_plan_run(host: State<'_, StudioHost>, jobs: State<'_, Arc<Jobs>>, root: String, pipeline_id: String) -> Result<run::Report, String> {
    let root = host.fsx.resolve(&root)?;
    let jobs = jobs.inner().clone();
    let imports = crate::domain::studio::dlway_home().join("cache").join("imports");
    tauri::async_runtime::spawn_blocking(move || run::run_as_job(&jobs, &root, &pipeline_id, &imports, |_| {}, |_| {})).await.map_err(|e| e.to_string())?
}

