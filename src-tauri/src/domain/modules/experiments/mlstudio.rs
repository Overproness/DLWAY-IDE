//! ML Studio (plan 02) runs surfaced as a zero-setup Experiment Tracker
//! backend — reads `.dlway/ml/runs/<run_id>/` with the exact same file
//! names AND live-vs-final precedence `ai::ml_studio` itself uses
//! (`ml_studio_get_run_metrics` prefers `live_metrics.json` over
//! `metrics.json` when both exist), so this view never disagrees with ML
//! Studio's own run list. `config_snapshot.json`'s fields are the real,
//! verified `MlStudioConfig` shape (`domain::ai::ml_studio`); `experiment
//! .json`'s exact shape isn't relied on here beyond what's read generically.

use super::{ArtifactEntry, Experiment, MetricHistory, MetricPoint, Run, TrackerBackend};
use serde::Deserialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

/// The one "experiment" this backend exposes — ML Studio doesn't group
/// runs into named experiments (plan 02 scope), so every run collapses
/// into a single synthetic experiment.
const EXPERIMENT_ID: &str = "ml-studio";

fn runs_dir(root: &str) -> PathBuf {
    Path::new(root).join(".dlway").join("ml").join("runs")
}

pub fn detect(root: &str) -> bool {
    std::fs::read_dir(runs_dir(root))
        .map(|mut it| it.any(|e| e.map(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false)).unwrap_or(false)))
        .unwrap_or(false)
}

pub fn list_experiments(root: &str) -> Vec<Experiment> {
    let Ok(entries) = std::fs::read_dir(runs_dir(root)) else { return vec![] };
    let run_count = entries.flatten().filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false)).count() as i64;
    if run_count == 0 {
        return vec![];
    }
    vec![Experiment { id: EXPERIMENT_ID.to_string(), name: "ML Studio".to_string(), backend: TrackerBackend::MlStudio, run_count }]
}

#[derive(Debug, Deserialize, Default)]
struct ConfigSnapshot {
    epochs: Option<u32>,
    learning_rate: Option<f64>,
    hidden_size: Option<u32>,
    val_ratio: Option<f64>,
    embed_model: Option<String>,
    early_stop_patience: Option<u32>,
    model_template: Option<String>,
    model_source: Option<String>,
}

#[derive(Debug, Deserialize, Default, Clone)]
struct EpochMetric {
    epoch: u32,
    train_loss: f64,
    val_loss: f64,
    val_acc: f64,
}

#[derive(Debug, Deserialize, Default)]
struct RunMetricsFile {
    status: Option<String>,
    best_val_acc: Option<f64>,
    best_val_loss: Option<f64>,
    val_acc: Option<f64>,
    val_loss: Option<f64>,
    #[serde(default)]
    history: Vec<EpochMetric>,
}

fn read_json<T: Default + for<'de> Deserialize<'de>>(path: &Path) -> T {
    std::fs::read_to_string(path).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

/// Mirrors `ai::ml_studio::ml_studio_get_run_metrics`'s own precedence.
fn metrics_path(run_dir: &Path) -> Option<PathBuf> {
    let live = run_dir.join("live_metrics.json");
    let final_m = run_dir.join("metrics.json");
    if live.exists() {
        Some(live)
    } else if final_m.exists() {
        Some(final_m)
    } else {
        None
    }
}

fn parse_run(root: &str, run_id: &str) -> Run {
    let run_dir = runs_dir(root).join(run_id);
    let snap: ConfigSnapshot = read_json(&run_dir.join("config_snapshot.json"));
    let mut params = HashMap::new();
    if let Some(v) = snap.epochs {
        params.insert("epochs".to_string(), v.to_string());
    }
    if let Some(v) = snap.learning_rate {
        params.insert("learning_rate".to_string(), v.to_string());
    }
    if let Some(v) = snap.hidden_size {
        params.insert("hidden_size".to_string(), v.to_string());
    }
    if let Some(v) = snap.val_ratio {
        params.insert("val_ratio".to_string(), v.to_string());
    }
    if let Some(v) = snap.embed_model {
        params.insert("embed_model".to_string(), v);
    }
    if let Some(v) = snap.early_stop_patience {
        params.insert("early_stop_patience".to_string(), v.to_string());
    }
    if let Some(v) = snap.model_template {
        params.insert("model_template".to_string(), v);
    }
    if let Some(v) = snap.model_source {
        params.insert("model_source".to_string(), v);
    }

    let mut metrics = HashMap::new();
    let mut status = "incomplete".to_string();
    if let Some(mp) = metrics_path(&run_dir) {
        let m: RunMetricsFile = read_json(&mp);
        if let Some(s) = m.status {
            status = s;
        }
        if let Some(v) = m.best_val_acc.or(m.val_acc) {
            metrics.insert("val_acc".to_string(), v);
        }
        if let Some(v) = m.best_val_loss.or(m.val_loss) {
            metrics.insert("val_loss".to_string(), v);
        }
        if let Some(last) = m.history.last() {
            metrics.entry("train_loss".to_string()).or_insert(last.train_loss);
        }
    }

    let started_at = std::fs::metadata(&run_dir)
        .and_then(|md| md.created().or_else(|_| md.modified()))
        .ok()
        .map(|t| chrono::DateTime::<chrono::Utc>::from(t).to_rfc3339())
        .unwrap_or_default();

    Run {
        id: run_id.to_string(),
        experiment_id: EXPERIMENT_ID.to_string(),
        name: run_id.to_string(),
        status,
        started_at,
        duration_ms: None,
        params,
        metrics,
        tags: HashMap::new(),
    }
}

pub fn list_runs(root: &str) -> Vec<Run> {
    let Ok(entries) = std::fs::read_dir(runs_dir(root)) else { return vec![] };
    let mut out: Vec<Run> = entries
        .flatten()
        .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false))
        .map(|e| parse_run(root, &e.file_name().to_string_lossy()))
        .collect();
    out.sort_by(|a, b| b.started_at.cmp(&a.started_at));
    out
}

pub fn run_detail(root: &str, run_id: &str) -> Option<Run> {
    runs_dir(root).join(run_id).is_dir().then(|| parse_run(root, run_id))
}

pub fn metric_history(root: &str, run_id: &str, key: &str) -> MetricHistory {
    let run_dir = runs_dir(root).join(run_id);
    let points = metrics_path(&run_dir)
        .map(|mp| {
            let m: RunMetricsFile = read_json(&mp);
            m.history
                .iter()
                .filter_map(|e| {
                    let value = match key {
                        "train_loss" => Some(e.train_loss),
                        "val_loss" => Some(e.val_loss),
                        "val_acc" => Some(e.val_acc),
                        _ => None,
                    }?;
                    Some(MetricPoint { step: e.epoch as i64, value, ts: None })
                })
                .collect()
        })
        .unwrap_or_default();
    MetricHistory { key: key.to_string(), points }
}

pub fn artifacts(root: &str, run_id: &str) -> Vec<ArtifactEntry> {
    let run_dir = runs_dir(root).join(run_id);
    let mut out = vec![];
    for name in ["model.pt", "checkpoint.pt"] {
        let p = run_dir.join(name);
        if p.is_file() {
            let size = std::fs::metadata(&p).ok().map(|m| m.len());
            out.push(ArtifactEntry { path: name.to_string(), size_bytes: size, is_dir: false });
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn write(dir: &TempDir, rel: &str, content: &str) {
        let path = dir.path().join(rel);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, content).unwrap();
    }

    #[test]
    fn detect_is_false_when_runs_dir_is_absent() {
        let dir = TempDir::new().unwrap();
        assert!(!detect(dir.path().to_str().unwrap()));
    }

    #[test]
    fn detect_is_true_when_at_least_one_run_dir_exists() {
        let dir = TempDir::new().unwrap();
        write(&dir, ".dlway/ml/runs/run1/config_snapshot.json", "{}");
        assert!(detect(dir.path().to_str().unwrap()));
    }

    #[test]
    fn list_experiments_returns_one_synthetic_experiment_with_the_run_count() {
        let dir = TempDir::new().unwrap();
        write(&dir, ".dlway/ml/runs/run1/config_snapshot.json", "{}");
        write(&dir, ".dlway/ml/runs/run2/config_snapshot.json", "{}");
        let exps = list_experiments(dir.path().to_str().unwrap());
        assert_eq!(exps.len(), 1);
        assert_eq!(exps[0].run_count, 2);
        assert_eq!(exps[0].backend, TrackerBackend::MlStudio);
    }

    #[test]
    fn list_experiments_is_empty_when_no_runs_exist() {
        let dir = TempDir::new().unwrap();
        assert!(list_experiments(dir.path().to_str().unwrap()).is_empty());
    }

    #[test]
    fn parse_run_reads_config_snapshot_into_params() {
        let dir = TempDir::new().unwrap();
        write(
            &dir,
            ".dlway/ml/runs/run1/config_snapshot.json",
            r#"{"epochs":20,"learning_rate":0.001,"hidden_size":64,"val_ratio":0.2,"embed_model":"nomic-embed-text","early_stop_patience":3,"model_template":"tabular_mlp","model_source":"builtin"}"#,
        );
        let run = run_detail(dir.path().to_str().unwrap(), "run1").unwrap();
        assert_eq!(run.params.get("epochs").unwrap(), "20");
        assert_eq!(run.params.get("model_source").unwrap(), "builtin");
    }

    #[test]
    fn parse_run_prefers_live_metrics_over_final_metrics_when_both_exist() {
        let dir = TempDir::new().unwrap();
        write(&dir, ".dlway/ml/runs/run1/config_snapshot.json", "{}");
        write(&dir, ".dlway/ml/runs/run1/metrics.json", r#"{"status":"done","val_acc":0.5}"#);
        write(&dir, ".dlway/ml/runs/run1/live_metrics.json", r#"{"status":"training","val_acc":0.9}"#);
        let run = run_detail(dir.path().to_str().unwrap(), "run1").unwrap();
        assert_eq!(run.status, "training");
        assert_eq!(run.metrics.get("val_acc"), Some(&0.9));
    }

    #[test]
    fn parse_run_falls_back_to_incomplete_when_no_metrics_file_exists() {
        let dir = TempDir::new().unwrap();
        write(&dir, ".dlway/ml/runs/run1/config_snapshot.json", "{}");
        let run = run_detail(dir.path().to_str().unwrap(), "run1").unwrap();
        assert_eq!(run.status, "incomplete");
    }

    #[test]
    fn run_detail_returns_none_for_an_unknown_run_id() {
        let dir = TempDir::new().unwrap();
        assert!(run_detail(dir.path().to_str().unwrap(), "ghost").is_none());
    }

    #[test]
    fn metric_history_extracts_the_requested_key_from_epoch_history() {
        let dir = TempDir::new().unwrap();
        write(
            &dir,
            ".dlway/ml/runs/run1/metrics.json",
            r#"{"status":"done","history":[{"epoch":0,"train_loss":1.0,"val_loss":0.9,"val_acc":0.5},{"epoch":1,"train_loss":0.8,"val_loss":0.7,"val_acc":0.6}]}"#,
        );
        let hist = metric_history(dir.path().to_str().unwrap(), "run1", "val_acc");
        assert_eq!(hist.points.len(), 2);
        assert_eq!(hist.points[1].value, 0.6);
        assert_eq!(hist.points[1].step, 1);
    }

    #[test]
    fn metric_history_is_empty_for_an_unrecognized_key() {
        let dir = TempDir::new().unwrap();
        write(&dir, ".dlway/ml/runs/run1/metrics.json", r#"{"status":"done","history":[{"epoch":0,"train_loss":1.0,"val_loss":0.9,"val_acc":0.5}]}"#);
        let hist = metric_history(dir.path().to_str().unwrap(), "run1", "nonexistent");
        assert!(hist.points.is_empty());
    }

    #[test]
    fn artifacts_lists_model_and_checkpoint_files_when_present() {
        let dir = TempDir::new().unwrap();
        write(&dir, ".dlway/ml/runs/run1/model.pt", "fake-weights");
        let arts = artifacts(dir.path().to_str().unwrap(), "run1");
        assert_eq!(arts.len(), 1);
        assert_eq!(arts[0].path, "model.pt");
    }
}
