//! Experiment Tracker (plan 26): browse MLflow (local filesystem store or
//! a SQLite backend) and the runs the retired ML Studio left (D-23) from one
//! panel. **MLflow's tracking-server REST API and Weights & Biases are
//! not implemented in this version** — both require a live, reachable
//! service (a running `mlflow server` / a real W&B account+key) this
//! environment can't meaningfully exercise or verify. `TrackerBackend`
//! still reserves their variants for forward compatibility (matching the
//! plan's own data model exactly), `detect` never reports them available,
//! and every dispatch function below returns a clear "not implemented"
//! error for them rather than silently no-op'ing.

pub mod mlflow_fs;
pub mod mlflow_sqlite;
pub mod mlstudio;

use serde::{Deserialize, Serialize};
use std::collections::HashMap;

pub const MODULE_ID: &str = "mlflow-tracker";

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "kebab-case")]
pub enum TrackerBackend {
    MlflowLocal,
    MlflowServer,
    MlflowSqlite,
    Wandb,
    MlStudio,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Experiment {
    pub id: String,
    pub name: String,
    pub backend: TrackerBackend,
    pub run_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    pub id: String,
    pub experiment_id: String,
    pub name: String,
    pub status: String,
    pub started_at: String,
    pub duration_ms: Option<i64>,
    pub params: HashMap<String, String>,
    pub metrics: HashMap<String, f64>,
    pub tags: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MetricPoint {
    pub step: i64,
    pub value: f64,
    pub ts: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MetricHistory {
    pub key: String,
    pub points: Vec<MetricPoint>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactEntry {
    pub path: String,
    pub size_bytes: Option<u64>,
    pub is_dir: bool,
}

fn not_implemented(backend: TrackerBackend) -> String {
    format!("{backend:?} isn't implemented in this version — see catalog/plans/26-mlflow-tracker.md's documented v1 scope.")
}

/// Which backends have real, locally-detectable data in this workspace.
/// `mlflow-server`/`wandb` are never included (they require explicit
/// configuration this version doesn't collect).
pub fn detect(root: &str) -> Vec<TrackerBackend> {
    let mut out = vec![];
    if mlstudio::detect(root) {
        out.push(TrackerBackend::MlStudio);
    }
    if mlflow_fs::detect(root) {
        out.push(TrackerBackend::MlflowLocal);
    }
    if default_sqlite_path(root).is_some() {
        out.push(TrackerBackend::MlflowSqlite);
    }
    out
}

/// Looks for a SQLite-backed MLflow store at the two conventional
/// locations (`mlflow.db` at the workspace root, or `.mlflow/mlflow.db`)
/// and confirms it actually has the MLflow schema before reporting it —
/// so the sqlite backend is zero-config too, no path entry required.
pub fn default_sqlite_path(root: &str) -> Option<String> {
    for candidate in [".mlflow/mlflow.db", "mlflow.db"] {
        let path = std::path::Path::new(root).join(candidate);
        let Some(path_str) = path.to_str() else { continue };
        if path.is_file() && mlflow_sqlite::detect(path_str) {
            return Some(path_str.to_string());
        }
    }
    None
}

/// `sqlite_path` is required only for the `MlflowSqlite` backend (the
/// frontend passes whatever `.db` file it found/was told about); ignored
/// otherwise.
pub fn list_experiments(root: &str, backend: TrackerBackend, sqlite_path: Option<&str>) -> Result<Vec<Experiment>, String> {
    match backend {
        TrackerBackend::MlStudio => Ok(mlstudio::list_experiments(root)),
        TrackerBackend::MlflowLocal => Ok(mlflow_fs::list_experiments(root)),
        TrackerBackend::MlflowSqlite => mlflow_sqlite::list_experiments(sqlite_path.ok_or("mlflow-sqlite requires a sqlite_path")?),
        other => Err(not_implemented(other)),
    }
}

pub fn list_runs(root: &str, backend: TrackerBackend, experiment_id: &str, sqlite_path: Option<&str>) -> Result<Vec<Run>, String> {
    match backend {
        TrackerBackend::MlStudio => Ok(mlstudio::list_runs(root)),
        TrackerBackend::MlflowLocal => Ok(mlflow_fs::list_runs(root, experiment_id)),
        TrackerBackend::MlflowSqlite => mlflow_sqlite::list_runs(sqlite_path.ok_or("mlflow-sqlite requires a sqlite_path")?, experiment_id),
        other => Err(not_implemented(other)),
    }
}

pub fn run_detail(root: &str, backend: TrackerBackend, run_id: &str, sqlite_path: Option<&str>) -> Result<Option<Run>, String> {
    match backend {
        TrackerBackend::MlStudio => Ok(mlstudio::run_detail(root, run_id)),
        TrackerBackend::MlflowLocal => Ok(mlflow_fs::run_detail(root, run_id)),
        TrackerBackend::MlflowSqlite => mlflow_sqlite::run_detail(sqlite_path.ok_or("mlflow-sqlite requires a sqlite_path")?, run_id),
        other => Err(not_implemented(other)),
    }
}

pub fn metric_history(root: &str, backend: TrackerBackend, run_id: &str, key: &str, sqlite_path: Option<&str>) -> Result<MetricHistory, String> {
    match backend {
        TrackerBackend::MlStudio => Ok(mlstudio::metric_history(root, run_id, key)),
        TrackerBackend::MlflowLocal => Ok(mlflow_fs::metric_history(root, run_id, key)),
        TrackerBackend::MlflowSqlite => mlflow_sqlite::metric_history(sqlite_path.ok_or("mlflow-sqlite requires a sqlite_path")?, run_id, key),
        other => Err(not_implemented(other)),
    }
}

pub fn artifacts(root: &str, backend: TrackerBackend, run_id: &str, sqlite_path: Option<&str>) -> Result<Vec<ArtifactEntry>, String> {
    match backend {
        TrackerBackend::MlStudio => Ok(mlstudio::artifacts(root, run_id)),
        TrackerBackend::MlflowLocal => Ok(mlflow_fs::artifacts(root, run_id)),
        TrackerBackend::MlflowSqlite => Ok(mlflow_sqlite::artifacts(sqlite_path.unwrap_or_default(), run_id)),
        other => Err(not_implemented(other)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detect_is_empty_for_a_workspace_with_no_experiment_data() {
        let dir = tempfile::TempDir::new().unwrap();
        assert!(detect(dir.path().to_str().unwrap()).is_empty());
    }

    #[test]
    fn dispatch_rejects_server_and_wandb_backends_with_a_clear_message() {
        let dir = tempfile::TempDir::new().unwrap();
        let root = dir.path().to_str().unwrap();
        let err = list_experiments(root, TrackerBackend::MlflowServer, None).unwrap_err();
        assert!(err.contains("isn't implemented"));
        let err = list_experiments(root, TrackerBackend::Wandb, None).unwrap_err();
        assert!(err.contains("isn't implemented"));
    }

    #[test]
    fn dispatch_requires_a_sqlite_path_for_the_sqlite_backend() {
        let dir = tempfile::TempDir::new().unwrap();
        let root = dir.path().to_str().unwrap();
        let err = list_experiments(root, TrackerBackend::MlflowSqlite, None).unwrap_err();
        assert!(err.contains("sqlite_path"));
    }

    #[test]
    fn default_sqlite_path_finds_a_real_mlflow_db_at_the_root() {
        let dir = tempfile::TempDir::new().unwrap();
        let root = dir.path().to_str().unwrap();
        assert!(default_sqlite_path(root).is_none());

        let db_path = dir.path().join("mlflow.db");
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE experiments (experiment_id INTEGER PRIMARY KEY, name TEXT, lifecycle_stage TEXT);
             CREATE TABLE runs (run_uuid TEXT PRIMARY KEY, name TEXT, status TEXT, start_time INTEGER, end_time INTEGER, experiment_id INTEGER);",
        )
        .unwrap();

        assert!(default_sqlite_path(root).is_some());
        assert!(detect(root).contains(&TrackerBackend::MlflowSqlite));
    }

    #[test]
    fn default_sqlite_path_ignores_a_db_file_without_the_mlflow_schema() {
        let dir = tempfile::TempDir::new().unwrap();
        let root = dir.path().to_str().unwrap();
        rusqlite::Connection::open(dir.path().join("mlflow.db")).unwrap();
        assert!(default_sqlite_path(root).is_none());
    }

    #[test]
    fn tracker_backend_serializes_to_the_exact_kebab_case_strings_the_ts_domain_type_expects() {
        assert_eq!(serde_json::to_string(&TrackerBackend::MlflowLocal).unwrap(), "\"mlflow-local\"");
        assert_eq!(serde_json::to_string(&TrackerBackend::MlflowServer).unwrap(), "\"mlflow-server\"");
        assert_eq!(serde_json::to_string(&TrackerBackend::MlflowSqlite).unwrap(), "\"mlflow-sqlite\"");
        assert_eq!(serde_json::to_string(&TrackerBackend::Wandb).unwrap(), "\"wandb\"");
        assert_eq!(serde_json::to_string(&TrackerBackend::MlStudio).unwrap(), "\"ml-studio\"");
    }
}
