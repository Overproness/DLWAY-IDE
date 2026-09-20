//! Tauri commands for the Track E ai-ml modules: some wrap a native CLI or
//! do plain file IO (Visual Model Builder, plan 24; DVC Integration, plan
//! 25; Experiment Tracker, plan 26; Model Serving, plan 27; Feature Store,
//! plan 28; AutoML, plan 30; MLOps Pipelines, plan 31); Model Monitoring
//! (plan 29) is pure native Rust computation, no external tool at all.
//! Shape inference/codegen, JobSpec-building, DAG validation/generation,
//! and the pipeline step→sibling-module execution mapping all live in the
//! frontend application layer; training/`dvc`/server-launch/`feast`
//! invocations reuse ML Studio's existing commands (plan 02) and the
//! shared module job runner (`module_job_*`) respectively — this file
//! never spawns a long-lived process itself.

use crate::domain::modules::automl::{self, AutoMlCapabilities, AutoMlConfig, AutoMlRun, LeaderboardEntry};
use crate::domain::modules::dvc::{self, DvcLocalModel, DvcStatus};
use crate::domain::modules::experiments::{self, ArtifactEntry, Experiment, MetricHistory, Run, TrackerBackend};
use crate::domain::modules::feature_store::{self, FeastRegistry, FeastStatus};
use crate::domain::modules::model_builder::{self, ModelGraph, ModelGraphSummary};
use crate::domain::modules::monitoring::{self, Baseline, DriftReport, Monitor, Thresholds};
use crate::domain::modules::pipelines::{self, Pipeline, PipelineRun, PipelinesCapabilities};
use crate::domain::modules::serving::{self, LoadResult, ServeTestResult, ServingCapabilities, ServingSetup};
use std::collections::HashMap;

#[tauri::command]
pub fn mlbuild_graph_get(root: String, name: String) -> Result<Option<ModelGraph>, String> {
    model_builder::graph_get(&root, &name)
}

#[tauri::command]
pub fn mlbuild_graph_save(root: String, name: String, graph: ModelGraph) -> Result<(), String> {
    model_builder::graph_save(&root, &name, &graph)
}

#[tauri::command]
pub fn mlbuild_write_code(root: String, name: String, code: String) -> Result<serde_json::Value, String> {
    let path = model_builder::write_code(&root, &name, &code)?;
    Ok(serde_json::json!({ "path": path }))
}

#[tauri::command]
pub fn mlbuild_list(root: String) -> Result<Vec<ModelGraphSummary>, String> {
    model_builder::list(&root)
}

#[tauri::command]
pub fn dvc_detect(root: String) -> DvcStatus {
    dvc::detect(&root)
}

#[tauri::command]
pub fn dvc_parse_local(root: String) -> DvcLocalModel {
    dvc::parse_local(&root)
}

#[tauri::command]
pub fn dvc_parse_json(kind: String, json: String) -> Result<serde_json::Value, String> {
    dvc::parse_json(&kind, &json)
}

#[tauri::command]
pub fn exp_detect(root: String) -> Vec<TrackerBackend> {
    experiments::detect(&root)
}

#[tauri::command]
pub fn exp_default_sqlite_path(root: String) -> Option<String> {
    experiments::default_sqlite_path(&root)
}

#[tauri::command]
pub fn exp_list_experiments(root: String, backend: TrackerBackend, sqlite_path: Option<String>) -> Result<Vec<Experiment>, String> {
    experiments::list_experiments(&root, backend, sqlite_path.as_deref())
}

#[tauri::command]
pub fn exp_list_runs(root: String, backend: TrackerBackend, experiment_id: String, sqlite_path: Option<String>) -> Result<Vec<Run>, String> {
    experiments::list_runs(&root, backend, &experiment_id, sqlite_path.as_deref())
}

#[tauri::command]
pub fn exp_run_detail(root: String, backend: TrackerBackend, run_id: String, sqlite_path: Option<String>) -> Result<Option<Run>, String> {
    experiments::run_detail(&root, backend, &run_id, sqlite_path.as_deref())
}

#[tauri::command]
pub fn exp_metric_history(root: String, backend: TrackerBackend, run_id: String, key: String, sqlite_path: Option<String>) -> Result<MetricHistory, String> {
    experiments::metric_history(&root, backend, &run_id, &key, sqlite_path.as_deref())
}

#[tauri::command]
pub fn exp_artifacts(root: String, backend: TrackerBackend, run_id: String, sqlite_path: Option<String>) -> Result<Vec<ArtifactEntry>, String> {
    experiments::artifacts(&root, backend, &run_id, sqlite_path.as_deref())
}

#[tauri::command]
pub fn serve_detect() -> ServingCapabilities {
    serving::detect()
}

#[tauri::command]
pub fn serve_package(root: String, name: String, files: HashMap<String, String>) -> Result<serde_json::Value, String> {
    let (dir, files) = serving::package_files(&root, &name, &files)?;
    Ok(serde_json::json!({ "dir": dir, "files": files }))
}

#[tauri::command]
pub async fn serve_health(url: String) -> Result<serde_json::Value, String> {
    let (status_code, latency_ms) = serving::health(&url).await?;
    Ok(serde_json::json!({ "statusCode": status_code, "latencyMs": latency_ms }))
}

#[tauri::command]
pub async fn serve_test(url: String, input: serde_json::Value) -> Result<ServeTestResult, String> {
    serving::test(&url, &input).await
}

#[tauri::command]
pub async fn serve_load(url: String, input: serde_json::Value, n: u32, concurrency: u32) -> Result<LoadResult, String> {
    serving::load(&url, &input, n, concurrency).await
}

#[tauri::command]
pub fn serve_write_deploy(root: String, files: Vec<(String, String)>) -> Result<serde_json::Value, String> {
    let written = serving::write_deploy(&root, &files)?;
    Ok(serde_json::json!({ "written": written }))
}

#[tauri::command]
pub fn serve_setup_save(root: String, setup: ServingSetup) -> Result<(), String> {
    serving::setup_save(&root, &setup)
}

#[tauri::command]
pub fn serve_setup_list(root: String) -> Result<Vec<ServingSetup>, String> {
    serving::setup_list(&root)
}

#[tauri::command]
pub fn serve_setup_delete(root: String, name: String) -> Result<(), String> {
    serving::setup_delete(&root, &name)
}

#[tauri::command]
pub fn feast_detect(root: String) -> FeastStatus {
    feature_store::detect(&root)
}

#[tauri::command]
pub fn feast_registry(root: String) -> FeastRegistry {
    feature_store::parse_registry(&root)
}

#[tauri::command]
pub fn feast_list_definition_files(root: String) -> Vec<String> {
    feature_store::list_definition_files(&root)
}

#[tauri::command]
pub fn feast_read_definition_file(root: String, rel_path: String) -> Result<String, String> {
    feature_store::read_definition_file(&root, &rel_path)
}

#[tauri::command]
pub fn feast_write_definition_file(root: String, rel_path: String, content: String) -> Result<(), String> {
    feature_store::write_definition_file(&root, &rel_path, &content)
}

#[tauri::command]
pub fn feast_write_snippet(root: String, name: String, code: String) -> Result<String, String> {
    feature_store::write_snippet(&root, &name, &code)
}

#[tauri::command]
pub fn mon_create(root: String, name: String, baseline_source: String, target_column: Option<String>, thresholds: Option<Thresholds>) -> Result<Monitor, String> {
    monitoring::create_monitor(&root, &name, &baseline_source, target_column.as_deref(), thresholds.unwrap_or_default())
}

#[tauri::command]
pub fn mon_list(root: String) -> Result<Vec<Monitor>, String> {
    monitoring::list_monitors(&root)
}

#[tauri::command]
pub fn mon_build_baseline(root: String, monitor_id: String, data_path: String, target_col: Option<String>) -> Result<Baseline, String> {
    monitoring::build_baseline(&root, &monitor_id, &data_path, target_col.as_deref())
}

#[tauri::command]
pub fn mon_get_baseline(root: String, monitor_id: String) -> Result<Baseline, String> {
    monitoring::get_baseline(&root, &monitor_id)
}

#[tauri::command]
pub fn mon_score_batch(root: String, monitor_id: String, data_path: String, labels_path: Option<String>, preds_path: Option<String>) -> Result<DriftReport, String> {
    monitoring::score_batch(&root, &monitor_id, &data_path, labels_path.as_deref(), preds_path.as_deref())
}

#[tauri::command]
pub fn mon_batches(root: String, monitor_id: String) -> Result<Vec<DriftReport>, String> {
    monitoring::list_batches(&root, &monitor_id)
}

#[tauri::command]
pub fn automl_detect() -> AutoMlCapabilities {
    automl::detect()
}

#[tauri::command]
pub fn automl_create_run(root: String, config: AutoMlConfig) -> Result<AutoMlRun, String> {
    automl::create_run(&root, config)
}

#[tauri::command]
pub fn automl_runs(root: String) -> Result<Vec<AutoMlRun>, String> {
    automl::list_runs(&root)
}

#[tauri::command]
pub fn automl_run(root: String, run_id: String) -> Result<AutoMlRun, String> {
    automl::get_run(&root, &run_id)
}

#[tauri::command]
pub fn automl_write_script(root: String, run_id: String, code: String) -> Result<String, String> {
    automl::write_script(&root, &run_id, &code)
}

#[tauri::command]
pub fn automl_read_native_hpo_results(root: String) -> Result<Vec<LeaderboardEntry>, String> {
    automl::read_native_hpo_results(&root)
}

#[tauri::command]
pub fn automl_read_generic_leaderboard(path: String) -> Result<Vec<LeaderboardEntry>, String> {
    automl::read_generic_leaderboard(&path)
}

#[tauri::command]
pub fn automl_save_leaderboard(root: String, run_id: String, leaderboard: Vec<LeaderboardEntry>) -> Result<AutoMlRun, String> {
    automl::save_leaderboard(&root, &run_id, leaderboard)
}

#[tauri::command]
pub fn automl_promote(root: String, run_id: String, model_id: String) -> Result<serde_json::Value, String> {
    automl::promote(&root, &run_id, &model_id)
}

#[tauri::command]
pub fn pipe_detect() -> PipelinesCapabilities {
    pipelines::detect()
}

#[tauri::command]
pub fn pipe_save(root: String, pipeline: Pipeline) -> Result<(), String> {
    pipelines::save_pipeline(&root, &pipeline)
}

#[tauri::command]
pub fn pipe_get(root: String, pipeline_id: String) -> Result<Pipeline, String> {
    pipelines::get_pipeline(&root, &pipeline_id)
}

#[tauri::command]
pub fn pipe_list(root: String) -> Result<Vec<Pipeline>, String> {
    pipelines::list_pipelines(&root)
}

#[tauri::command]
pub fn pipe_delete(root: String, pipeline_id: String) -> Result<(), String> {
    pipelines::delete_pipeline(&root, &pipeline_id)
}

#[tauri::command]
pub fn pipe_write_generated_code(root: String, pipeline_id: String, filename: String, code: String) -> Result<String, String> {
    pipelines::write_generated_code(&root, &pipeline_id, &filename, &code)
}

#[tauri::command]
pub fn pipe_save_run(root: String, run: PipelineRun) -> Result<(), String> {
    pipelines::save_run(&root, &run)
}

#[tauri::command]
pub fn pipe_runs(root: String, pipeline_id: String) -> Result<Vec<PipelineRun>, String> {
    pipelines::list_runs(&root, &pipeline_id)
}

#[tauri::command]
pub fn pipe_run(root: String, pipeline_id: String, run_id: String) -> Result<PipelineRun, String> {
    pipelines::get_run(&root, &pipeline_id, &run_id)
}
