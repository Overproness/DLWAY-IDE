//! MLflow's local filesystem tracking store (`mlruns/`) — parsed directly,
//! no `mlflow` install needed. Layout is stable across MLflow versions:
//! `mlruns/<experiment_id>/meta.yaml`, `mlruns/<experiment_id>/<run_id>/
//! {meta.yaml, params/<key>, metrics/<key>, tags/<key>, artifacts/}`, where
//! each `params/<key>`/`tags/<key>` file's content IS the value (the
//! filename is the key), and each `metrics/<key>` line is
//! `<timestamp_ms> <value> [<step>]`.

use super::{ArtifactEntry, Experiment, MetricHistory, MetricPoint, Run, TrackerBackend};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

fn mlruns_dir(root: &str) -> PathBuf {
    Path::new(root).join("mlruns")
}

pub fn detect(root: &str) -> bool {
    mlruns_dir(root).is_dir()
}

fn yaml_str(value: &serde_yaml::Value, key: &str) -> Option<String> {
    value.get(key).and_then(|v| match v {
        serde_yaml::Value::String(s) => Some(s.clone()),
        serde_yaml::Value::Number(n) => Some(n.to_string()),
        _ => None,
    })
}

fn yaml_i64(value: &serde_yaml::Value, key: &str) -> Option<i64> {
    value.get(key).and_then(|v| v.as_i64())
}

fn is_experiment_dir_name(name: &str) -> bool {
    name != ".trash" && !name.starts_with('.')
}

pub fn list_experiments(root: &str) -> Vec<Experiment> {
    let dir = mlruns_dir(root);
    let Ok(entries) = std::fs::read_dir(&dir) else { return vec![] };
    let mut out = vec![];
    for entry in entries.flatten() {
        if !entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            continue;
        }
        let exp_id = entry.file_name().to_string_lossy().to_string();
        if !is_experiment_dir_name(&exp_id) {
            continue;
        }
        let exp_dir = entry.path();
        let name = std::fs::read_to_string(exp_dir.join("meta.yaml"))
            .ok()
            .and_then(|t| serde_yaml::from_str::<serde_yaml::Value>(&t).ok())
            .and_then(|v| yaml_str(&v, "name"))
            .unwrap_or_else(|| exp_id.clone());
        let run_count = std::fs::read_dir(&exp_dir)
            .map(|it| it.flatten().filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false)).count())
            .unwrap_or(0) as i64;
        out.push(Experiment { id: exp_id, name, backend: TrackerBackend::MlflowLocal, run_count });
    }
    out
}

fn read_kv_dir(dir: &Path) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let Ok(entries) = std::fs::read_dir(dir) else { return out };
    for entry in entries.flatten() {
        if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
            continue;
        }
        let key = entry.file_name().to_string_lossy().to_string();
        if let Ok(value) = std::fs::read_to_string(entry.path()) {
            out.insert(key, value.trim().to_string());
        }
    }
    out
}

/// Each line: `<timestamp_ms> <value> [<step>]` — `step` defaults to 0 for
/// very old MLflow versions that didn't record it.
fn parse_metric_file(path: &Path) -> Option<Vec<MetricPoint>> {
    let text = std::fs::read_to_string(path).ok()?;
    let mut points: Vec<MetricPoint> = text
        .lines()
        .filter_map(|line| {
            let parts: Vec<&str> = line.split_whitespace().collect();
            if parts.len() < 2 {
                return None;
            }
            let ts = parts[0].parse::<i64>().ok();
            let value = parts[1].parse::<f64>().ok()?;
            let step = parts.get(2).and_then(|s| s.parse::<i64>().ok()).unwrap_or(0);
            Some(MetricPoint { step, value, ts })
        })
        .collect();
    points.sort_by_key(|p| p.step);
    Some(points)
}

fn read_metrics_dir(dir: &Path) -> HashMap<String, f64> {
    // Latest (highest-step) value per key — MLflow's own runs-table "final
    // value" semantics.
    let mut out = HashMap::new();
    let Ok(entries) = std::fs::read_dir(dir) else { return out };
    for entry in entries.flatten() {
        if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
            continue;
        }
        let key = entry.file_name().to_string_lossy().to_string();
        if let Some(points) = parse_metric_file(&entry.path()) {
            if let Some(last) = points.last() {
                out.insert(key, last.value);
            }
        }
    }
    out
}

fn normalize_status(raw: &str) -> String {
    match raw {
        // A handful of pre-1.0 MLflow versions stored numeric status codes.
        "1" => "RUNNING",
        "2" => "SCHEDULED",
        "3" => "FINISHED",
        "4" => "FAILED",
        "5" => "KILLED",
        other => other,
    }
    .to_string()
}

fn parse_run(root: &str, experiment_id: &str, run_id: &str) -> Run {
    let run_dir = mlruns_dir(root).join(experiment_id).join(run_id);
    let meta = std::fs::read_to_string(run_dir.join("meta.yaml")).ok().and_then(|t| serde_yaml::from_str::<serde_yaml::Value>(&t).ok());

    let status = meta
        .as_ref()
        .and_then(|m| yaml_str(m, "status"))
        .map(|s| normalize_status(&s))
        .unwrap_or_else(|| "incomplete".to_string());
    let start_time = meta.as_ref().and_then(|m| yaml_i64(m, "start_time"));
    let end_time = meta.as_ref().and_then(|m| yaml_i64(m, "end_time"));
    let duration_ms = match (start_time, end_time) {
        (Some(s), Some(e)) if e >= s => Some(e - s),
        _ => None,
    };
    let started_at = start_time
        .and_then(chrono::DateTime::from_timestamp_millis)
        .map(|dt| dt.to_rfc3339())
        .unwrap_or_default();
    let tags = read_kv_dir(&run_dir.join("tags"));
    let name = tags
        .get("mlflow.runName")
        .cloned()
        .or_else(|| meta.as_ref().and_then(|m| yaml_str(m, "run_name")))
        .unwrap_or_else(|| run_id.to_string());

    Run {
        id: run_id.to_string(),
        experiment_id: experiment_id.to_string(),
        name,
        status,
        started_at,
        duration_ms,
        params: read_kv_dir(&run_dir.join("params")),
        metrics: read_metrics_dir(&run_dir.join("metrics")),
        tags,
    }
}

pub fn list_runs(root: &str, experiment_id: &str) -> Vec<Run> {
    let exp_dir = mlruns_dir(root).join(experiment_id);
    let Ok(entries) = std::fs::read_dir(&exp_dir) else { return vec![] };
    let mut out: Vec<Run> = entries
        .flatten()
        .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false))
        .map(|e| parse_run(root, experiment_id, &e.file_name().to_string_lossy()))
        .collect();
    out.sort_by(|a, b| b.started_at.cmp(&a.started_at));
    out
}

/// The experiment id isn't known from a bare run id, so every experiment
/// dir is searched for it.
pub fn run_detail(root: &str, run_id: &str) -> Option<Run> {
    let dir = mlruns_dir(root);
    let entries = std::fs::read_dir(&dir).ok()?;
    for entry in entries.flatten() {
        if !entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            continue;
        }
        let exp_id = entry.file_name().to_string_lossy().to_string();
        if !is_experiment_dir_name(&exp_id) {
            continue;
        }
        if entry.path().join(run_id).is_dir() {
            return Some(parse_run(root, &exp_id, run_id));
        }
    }
    None
}

pub fn metric_history(root: &str, run_id: &str, key: &str) -> MetricHistory {
    let Some(run) = run_detail(root, run_id) else { return MetricHistory { key: key.to_string(), points: vec![] } };
    let path = mlruns_dir(root).join(&run.experiment_id).join(run_id).join("metrics").join(key);
    MetricHistory { key: key.to_string(), points: parse_metric_file(&path).unwrap_or_default() }
}

pub fn artifacts(root: &str, run_id: &str) -> Vec<ArtifactEntry> {
    let Some(run) = run_detail(root, run_id) else { return vec![] };
    let dir = mlruns_dir(root).join(&run.experiment_id).join(run_id).join("artifacts");
    let mut out = vec![];
    collect_artifacts(&dir, &dir, &mut out);
    out
}

fn collect_artifacts(base: &Path, dir: &Path, out: &mut Vec<ArtifactEntry>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        let rel = path.strip_prefix(base).unwrap_or(&path).to_string_lossy().replace('\\', "/");
        let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
        let size_bytes = if is_dir { None } else { std::fs::metadata(&path).ok().map(|m| m.len()) };
        out.push(ArtifactEntry { path: rel, size_bytes, is_dir });
        if is_dir {
            collect_artifacts(base, &path, out);
        }
    }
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

    fn seed_experiment(dir: &TempDir) {
        write(dir, "mlruns/1/meta.yaml", "experiment_id: '1'\nname: my-experiment\nlifecycle_stage: active\n");
        write(
            dir,
            "mlruns/1/abc123/meta.yaml",
            "run_id: abc123\nexperiment_id: '1'\nstatus: FINISHED\nstart_time: 1700000000000\nend_time: 1700000005000\nlifecycle_stage: active\n",
        );
        write(dir, "mlruns/1/abc123/params/lr", "0.001\n");
        write(dir, "mlruns/1/abc123/tags/mlflow.runName", "bold-fox-14\n");
        write(dir, "mlruns/1/abc123/metrics/acc", "1700000001000 0.5 0\n1700000002000 0.8 1\n1700000003000 0.91 2\n");
    }

    #[test]
    fn detect_is_true_only_when_mlruns_exists() {
        let dir = TempDir::new().unwrap();
        assert!(!detect(dir.path().to_str().unwrap()));
        write(&dir, "mlruns/.keep", "");
        assert!(detect(dir.path().to_str().unwrap()));
    }

    #[test]
    fn list_experiments_reads_name_from_meta_yaml_and_counts_runs() {
        let dir = TempDir::new().unwrap();
        seed_experiment(&dir);
        let exps = list_experiments(dir.path().to_str().unwrap());
        assert_eq!(exps.len(), 1);
        assert_eq!(exps[0].name, "my-experiment");
        assert_eq!(exps[0].run_count, 1);
    }

    #[test]
    fn list_experiments_skips_the_trash_directory() {
        let dir = TempDir::new().unwrap();
        seed_experiment(&dir);
        write(&dir, "mlruns/.trash/2/meta.yaml", "name: deleted\n");
        let exps = list_experiments(dir.path().to_str().unwrap());
        assert_eq!(exps.len(), 1);
    }

    #[test]
    fn list_runs_reads_status_params_tags_and_final_metrics() {
        let dir = TempDir::new().unwrap();
        seed_experiment(&dir);
        let runs = list_runs(dir.path().to_str().unwrap(), "1");
        assert_eq!(runs.len(), 1);
        let run = &runs[0];
        assert_eq!(run.status, "FINISHED");
        assert_eq!(run.name, "bold-fox-14");
        assert_eq!(run.params.get("lr").unwrap(), "0.001");
        assert_eq!(run.metrics.get("acc"), Some(&0.91));
        assert_eq!(run.duration_ms, Some(5000));
    }

    #[test]
    fn a_run_missing_meta_yaml_is_listed_as_incomplete_not_dropped() {
        let dir = TempDir::new().unwrap();
        write(&dir, "mlruns/1/meta.yaml", "name: exp\n");
        write(&dir, "mlruns/1/crashed_run/params/lr", "0.01\n");
        let runs = list_runs(dir.path().to_str().unwrap(), "1");
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].status, "incomplete");
    }

    #[test]
    fn normalize_status_maps_legacy_numeric_codes() {
        assert_eq!(normalize_status("3"), "FINISHED");
        assert_eq!(normalize_status("FINISHED"), "FINISHED");
    }

    #[test]
    fn run_detail_finds_a_run_by_id_without_knowing_its_experiment() {
        let dir = TempDir::new().unwrap();
        seed_experiment(&dir);
        let run = run_detail(dir.path().to_str().unwrap(), "abc123").unwrap();
        assert_eq!(run.experiment_id, "1");
    }

    #[test]
    fn run_detail_returns_none_for_an_unknown_run() {
        let dir = TempDir::new().unwrap();
        seed_experiment(&dir);
        assert!(run_detail(dir.path().to_str().unwrap(), "ghost").is_none());
    }

    #[test]
    fn metric_history_parses_timestamp_value_step_lines_sorted_by_step() {
        let dir = TempDir::new().unwrap();
        seed_experiment(&dir);
        let hist = metric_history(dir.path().to_str().unwrap(), "abc123", "acc");
        assert_eq!(hist.points.len(), 3);
        assert_eq!(hist.points[2].value, 0.91);
        assert_eq!(hist.points[2].step, 2);
    }

    #[test]
    fn metric_history_is_empty_for_an_unknown_run() {
        let dir = TempDir::new().unwrap();
        let hist = metric_history(dir.path().to_str().unwrap(), "ghost", "acc");
        assert!(hist.points.is_empty());
    }

    #[test]
    fn artifacts_walks_the_run_artifacts_directory_recursively() {
        let dir = TempDir::new().unwrap();
        seed_experiment(&dir);
        write(&dir, "mlruns/1/abc123/artifacts/model/model.pkl", "weights");
        write(&dir, "mlruns/1/abc123/artifacts/plots/loss.png", "img");
        let arts = artifacts(dir.path().to_str().unwrap(), "abc123");
        let paths: Vec<&str> = arts.iter().map(|a| a.path.as_str()).collect();
        assert!(paths.contains(&"model/model.pkl"));
        assert!(paths.contains(&"plots/loss.png"));
    }
}
