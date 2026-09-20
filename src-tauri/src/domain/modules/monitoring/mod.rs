//! Model Monitoring (plan 29): native drift detection, data-quality
//! checks, and performance-decay tracking — no external monitoring
//! service, fully offline. `stats.rs` holds the pure, heavily-tested
//! statistics (PSI/KS/Wasserstein/chi-square); this file is CSV IO +
//! baseline/batch orchestration + storage
//! (`.dlway/modules/model-monitoring/<monitor>/`).
//!
//! Only summary statistics (histograms/quantiles/category proportions)
//! are ever persisted for a baseline — never raw rows — matching the
//! plan's privacy requirement. A scored batch's raw file is read once,
//! compared against the baseline's stored summary, and then only the
//! resulting `DriftReport` (also summary-level) is persisted.

pub mod stats;

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

pub const MODULE_ID: &str = "model-monitoring";

/// A data-quality score below this is itself worth an alert — the plan's
/// `Thresholds` type only covers PSI/decay, so this is a documented fixed
/// constant rather than a per-monitor setting.
const DATA_QUALITY_ALERT_BAR: f64 = 0.8;
const DATA_QUALITY_WARN_BAR: f64 = 0.95;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Dtype {
    Num,
    Cat,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Thresholds {
    pub psi_warn: f64,
    pub psi_alert: f64,
    pub decay_pct: f64,
}

impl Default for Thresholds {
    fn default() -> Self {
        // Standard PSI bands (0.1 moderate / 0.2 significant) shifted
        // slightly per the plan's own mockup (warn at 0.2, alert at 0.25).
        Thresholds { psi_warn: 0.2, psi_alert: 0.25, decay_pct: 0.05 }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Monitor {
    pub id: String,
    pub name: String,
    pub baseline_source: String,
    #[serde(default)]
    pub target_column: Option<String>,
    #[serde(default)]
    pub thresholds: Thresholds,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeatureBaseline {
    pub name: String,
    pub dtype: Dtype,
    #[serde(default)]
    pub quantiles: Vec<f64>,
    #[serde(default)]
    pub histogram: Vec<f64>,
    #[serde(default)]
    pub bin_edges: Vec<f64>,
    pub mean: Option<f64>,
    pub variance: Option<f64>,
    #[serde(default)]
    pub categories: HashMap<String, f64>,
    pub missing_rate: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Baseline {
    pub features: Vec<FeatureBaseline>,
    pub schema: Vec<String>,
    #[serde(default)]
    pub perf: HashMap<String, f64>,
    pub row_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeatureDrift {
    pub name: String,
    pub psi: Option<f64>,
    pub ks: Option<f64>,
    pub wasserstein: Option<f64>,
    /// Extends the plan's own `FeatureDrift` type — categorical drift gets
    /// its own chi-square statistic alongside the PSI already computed for
    /// both dtypes, matching §1's "categorical: PSI ... chi-square" line.
    #[serde(default)]
    pub chi_square: Option<f64>,
    #[serde(default)]
    pub new_categories: Vec<String>,
    /// Same bin order as the baseline's own `histogram` — lets the UI
    /// render a baseline▸current overlay without re-deriving anything.
    /// Numeric features only (empty for categorical).
    #[serde(default)]
    pub current_histogram: Vec<f64>,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Alert {
    pub metric: String,
    pub value: f64,
    pub threshold: f64,
    pub severity: String,
    #[serde(default)]
    pub feature: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriftReport {
    pub batch_id: String,
    pub at: String,
    pub dataset_drift: f64,
    pub features: Vec<FeatureDrift>,
    pub data_quality: f64,
    #[serde(default)]
    pub performance: HashMap<String, f64>,
    pub alerts: Vec<Alert>,
    #[serde(default)]
    pub schema_added: Vec<String>,
    #[serde(default)]
    pub schema_dropped: Vec<String>,
}

// --- storage ---------------------------------------------------------

fn module_dir(root: &str) -> PathBuf {
    Path::new(root).join(".dlway").join("modules").join("model-monitoring")
}

fn monitors_path(root: &str) -> PathBuf {
    module_dir(root).join("monitors.json")
}

fn monitor_dir(root: &str, monitor_id: &str) -> PathBuf {
    module_dir(root).join(monitor_id)
}

pub fn list_monitors(root: &str) -> Result<Vec<Monitor>, String> {
    let path = monitors_path(root);
    if !path.exists() {
        return Ok(vec![]);
    }
    let text = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    serde_json::from_str(&text).map_err(|e| e.to_string())
}

fn write_monitors(root: &str, monitors: &[Monitor]) -> Result<(), String> {
    let dir = module_dir(root);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let text = serde_json::to_string_pretty(monitors).map_err(|e| e.to_string())?;
    std::fs::write(monitors_path(root), text).map_err(|e| e.to_string())
}

pub fn create_monitor(root: &str, name: &str, baseline_source: &str, target_column: Option<&str>, thresholds: Thresholds) -> Result<Monitor, String> {
    let monitor = Monitor {
        id: uuid::Uuid::new_v4().to_string(),
        name: name.to_string(),
        baseline_source: baseline_source.to_string(),
        target_column: target_column.map(|s| s.to_string()),
        thresholds,
        created_at: chrono::Utc::now().to_rfc3339(),
    };
    let mut monitors = list_monitors(root)?;
    monitors.push(monitor.clone());
    write_monitors(root, &monitors)?;
    Ok(monitor)
}

fn get_monitor(root: &str, monitor_id: &str) -> Result<Monitor, String> {
    list_monitors(root)?.into_iter().find(|m| m.id == monitor_id).ok_or_else(|| format!("no such monitor: {monitor_id}"))
}

fn baseline_path(root: &str, monitor_id: &str) -> PathBuf {
    monitor_dir(root, monitor_id).join("baseline.json")
}

fn read_baseline(root: &str, monitor_id: &str) -> Result<Baseline, String> {
    let text = std::fs::read_to_string(baseline_path(root, monitor_id)).map_err(|_| format!("no baseline built yet for monitor {monitor_id}"))?;
    serde_json::from_str(&text).map_err(|e| e.to_string())
}

/// Reads the already-persisted baseline (e.g. for the Feature Drift
/// view's baseline▸current overlay) without re-parsing any reference CSV.
pub fn get_baseline(root: &str, monitor_id: &str) -> Result<Baseline, String> {
    read_baseline(root, monitor_id)
}

fn write_baseline(root: &str, monitor_id: &str, baseline: &Baseline) -> Result<(), String> {
    let dir = monitor_dir(root, monitor_id);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let text = serde_json::to_string_pretty(baseline).map_err(|e| e.to_string())?;
    std::fs::write(baseline_path(root, monitor_id), text).map_err(|e| e.to_string())
}

fn batches_path(root: &str, monitor_id: &str) -> PathBuf {
    monitor_dir(root, monitor_id).join("batches.jsonl")
}

pub fn list_batches(root: &str, monitor_id: &str) -> Result<Vec<DriftReport>, String> {
    let path = batches_path(root, monitor_id);
    if !path.exists() {
        return Ok(vec![]);
    }
    let text = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    text.lines().filter(|l| !l.trim().is_empty()).map(|l| serde_json::from_str(l).map_err(|e| e.to_string())).collect()
}

fn append_batch(root: &str, monitor_id: &str, report: &DriftReport) -> Result<(), String> {
    let dir = monitor_dir(root, monitor_id);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let line = serde_json::to_string(report).map_err(|e| e.to_string())?;
    let mut file = std::fs::OpenOptions::new().create(true).append(true).open(batches_path(root, monitor_id)).map_err(|e| e.to_string())?;
    use std::io::Write;
    writeln!(file, "{line}").map_err(|e| e.to_string())
}

fn append_alerts_log(root: &str, monitor_id: &str, report: &DriftReport) -> Result<(), String> {
    if report.alerts.is_empty() {
        return Ok(());
    }
    let dir = monitor_dir(root, monitor_id);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let mut text = format!("\n## Batch `{}` — {}\n\n", report.batch_id, report.at);
    for alert in &report.alerts {
        let feature_note = alert.feature.as_deref().map(|f| format!(" ({f})")).unwrap_or_default();
        text.push_str(&format!("- **{}**{}: {:.4} > {:.4} — {}\n", alert.metric, feature_note, alert.value, alert.threshold, alert.severity));
    }
    let mut file = std::fs::OpenOptions::new().create(true).append(true).open(monitor_dir(root, monitor_id).join("alerts.md")).map_err(|e| e.to_string())?;
    use std::io::Write;
    write!(file, "{text}").map_err(|e| e.to_string())
}

// --- CSV IO ------------------------------------------------------------

fn read_csv_columns(path: &Path) -> Result<(Vec<String>, HashMap<String, Vec<String>>), String> {
    let mut rdr = csv::ReaderBuilder::new().has_headers(true).from_path(path).map_err(|e| e.to_string())?;
    let headers: Vec<String> = rdr.headers().map_err(|e| e.to_string())?.iter().map(|s| s.to_string()).collect();
    let mut columns: HashMap<String, Vec<String>> = headers.iter().map(|h| (h.clone(), Vec::new())).collect();
    for result in rdr.records() {
        let record = result.map_err(|e| e.to_string())?;
        for (i, field) in record.iter().enumerate() {
            if let Some(h) = headers.get(i) {
                columns.get_mut(h).unwrap().push(field.to_string());
            }
        }
    }
    Ok((headers, columns))
}

/// A single-column CSV (labels or predictions) — just the values, in row order.
fn read_csv_single_column(path: &Path) -> Result<Vec<String>, String> {
    let mut rdr = csv::ReaderBuilder::new().has_headers(true).from_path(path).map_err(|e| e.to_string())?;
    let mut out = vec![];
    for result in rdr.records() {
        let record = result.map_err(|e| e.to_string())?;
        if let Some(first) = record.iter().next() {
            out.push(first.to_string());
        }
    }
    Ok(out)
}

// --- baseline ------------------------------------------------------------

const PERCENTILE_POINTS_COUNT: usize = 101;

fn percentile_points() -> Vec<f64> {
    (0..PERCENTILE_POINTS_COUNT).map(|i| i as f64).collect()
}

pub fn build_baseline(root: &str, monitor_id: &str, data_path: &str, target_col: Option<&str>) -> Result<Baseline, String> {
    let (headers, columns) = read_csv_columns(Path::new(data_path))?;
    let points = percentile_points();
    let mut features = vec![];

    for name in &headers {
        if Some(name.as_str()) == target_col {
            continue;
        }
        let raw = &columns[name];
        let non_empty: Vec<&String> = raw.iter().filter(|s| !s.trim().is_empty()).collect();
        let missing_rate = if raw.is_empty() { 0.0 } else { 1.0 - (non_empty.len() as f64 / raw.len() as f64) };
        let numeric_values: Vec<f64> = non_empty.iter().filter_map(|s| s.trim().parse::<f64>().ok()).collect();
        let is_numeric = !non_empty.is_empty() && numeric_values.len() == non_empty.len();

        if is_numeric {
            let mut sorted = numeric_values;
            sorted.sort_by(|a, b| a.partial_cmp(b).unwrap());
            let bin_edges = stats::decile_edges(&sorted);
            let histogram = stats::histogram_proportions(&sorted, &bin_edges);
            let quantiles = stats::quantiles_at(&sorted, &points);
            features.push(FeatureBaseline {
                name: name.clone(),
                dtype: Dtype::Num,
                quantiles,
                histogram,
                bin_edges,
                mean: Some(stats::mean(&sorted)),
                variance: Some(stats::variance(&sorted)),
                categories: HashMap::new(),
                missing_rate,
            });
        } else {
            let mut counts: HashMap<String, usize> = HashMap::new();
            for v in &non_empty {
                *counts.entry((*v).clone()).or_insert(0) += 1;
            }
            let total = non_empty.len().max(1) as f64;
            let categories = counts.into_iter().map(|(k, v)| (k, v as f64 / total)).collect();
            features.push(FeatureBaseline {
                name: name.clone(),
                dtype: Dtype::Cat,
                quantiles: vec![],
                histogram: vec![],
                bin_edges: vec![],
                mean: None,
                variance: None,
                categories,
                missing_rate,
            });
        }
    }

    let row_count = columns.values().next().map(|v| v.len()).unwrap_or(0);
    let baseline = Baseline { features, schema: headers, perf: HashMap::new(), row_count };
    write_baseline(root, monitor_id, &baseline)?;
    Ok(baseline)
}

// --- scoring a batch -----------------------------------------------------

fn status_for_psi(psi: f64, thresholds: &Thresholds) -> &'static str {
    if psi > thresholds.psi_alert {
        "alert"
    } else if psi > thresholds.psi_warn {
        "warn"
    } else {
        "ok"
    }
}

pub fn score_batch(root: &str, monitor_id: &str, data_path: &str, labels_path: Option<&str>, preds_path: Option<&str>) -> Result<DriftReport, String> {
    let monitor = get_monitor(root, monitor_id)?;
    let baseline = read_baseline(root, monitor_id)?;
    let (headers, columns) = read_csv_columns(Path::new(data_path))?;
    let points = percentile_points();

    let target = monitor.target_column.as_deref();
    let baseline_names: HashSet<&str> = baseline.features.iter().map(|f| f.name.as_str()).collect();
    let current_names: HashSet<&str> = headers.iter().map(|s| s.as_str()).filter(|h| Some(*h) != target).collect();
    let mut schema_added: Vec<String> = current_names.difference(&baseline_names).map(|s| s.to_string()).collect();
    let mut schema_dropped: Vec<String> = baseline_names.difference(&current_names).map(|s| s.to_string()).collect();
    schema_added.sort();
    schema_dropped.sort();

    let mut feature_drifts = vec![];
    let mut alerts = vec![];
    let mut quality_issue_total = 0usize;
    let mut quality_cell_total = 0usize;
    let mut psi_values = vec![];

    for fb in &baseline.features {
        let Some(raw) = columns.get(&fb.name) else { continue };
        quality_cell_total += raw.len();
        let non_empty: Vec<&String> = raw.iter().filter(|s| !s.trim().is_empty()).collect();
        quality_issue_total += raw.len() - non_empty.len();

        match fb.dtype {
            Dtype::Num => {
                let mut numeric = vec![];
                let mut type_mismatch = 0usize;
                for s in &non_empty {
                    match s.trim().parse::<f64>() {
                        Ok(v) => numeric.push(v),
                        Err(_) => type_mismatch += 1,
                    }
                }
                quality_issue_total += type_mismatch;
                if numeric.is_empty() {
                    feature_drifts.push(FeatureDrift {
                        name: fb.name.clone(),
                        psi: None,
                        ks: None,
                        wasserstein: None,
                        chi_square: None,
                        new_categories: vec![],
                        current_histogram: vec![],
                        status: "warn".to_string(),
                    });
                    continue;
                }
                numeric.sort_by(|a, b| a.partial_cmp(b).unwrap());
                let current_hist = stats::histogram_proportions(&numeric, &fb.bin_edges);
                let psi_val = stats::psi(&fb.histogram, &current_hist);
                let ks = stats::ks_statistic(&fb.quantiles, &numeric);
                let current_quantiles = stats::quantiles_at(&numeric, &points);
                let wasserstein = stats::wasserstein_1d(&fb.quantiles, &current_quantiles);
                let status = status_for_psi(psi_val, &monitor.thresholds);
                if status != "ok" {
                    alerts.push(Alert {
                        metric: "psi".to_string(),
                        value: psi_val,
                        threshold: if status == "alert" { monitor.thresholds.psi_alert } else { monitor.thresholds.psi_warn },
                        severity: status.to_string(),
                        feature: Some(fb.name.clone()),
                    });
                }
                psi_values.push(psi_val);
                feature_drifts.push(FeatureDrift {
                    name: fb.name.clone(),
                    psi: Some(psi_val),
                    ks: Some(ks),
                    wasserstein: Some(wasserstein),
                    chi_square: None,
                    new_categories: vec![],
                    current_histogram: current_hist,
                    status: status.to_string(),
                });
            }
            Dtype::Cat => {
                let mut counts: HashMap<String, usize> = HashMap::new();
                for s in &non_empty {
                    *counts.entry((*s).clone()).or_insert(0) += 1;
                }
                let mut new_categories: Vec<String> = counts.keys().filter(|k| !fb.categories.contains_key(*k)).cloned().collect();
                new_categories.sort();

                let all_cats: HashSet<&String> = fb.categories.keys().chain(counts.keys()).collect();
                let total = non_empty.len().max(1) as f64;
                let baseline_props: Vec<f64> = all_cats.iter().map(|c| *fb.categories.get(*c).unwrap_or(&0.0)).collect();
                let current_props: Vec<f64> = all_cats.iter().map(|c| *counts.get(*c).unwrap_or(&0) as f64 / total).collect();
                let psi_val = stats::psi(&baseline_props, &current_props);
                let chi2 = stats::chi_square(&fb.categories, &counts, non_empty.len());

                let mut status = status_for_psi(psi_val, &monitor.thresholds);
                if !new_categories.is_empty() && status == "ok" {
                    status = "warn";
                }
                if status != "ok" {
                    alerts.push(Alert {
                        metric: if new_categories.is_empty() { "psi".to_string() } else { "new_categories".to_string() },
                        value: psi_val,
                        threshold: if status == "alert" { monitor.thresholds.psi_alert } else { monitor.thresholds.psi_warn },
                        severity: status.to_string(),
                        feature: Some(fb.name.clone()),
                    });
                }
                psi_values.push(psi_val);
                feature_drifts.push(FeatureDrift {
                    name: fb.name.clone(),
                    psi: Some(psi_val),
                    ks: None,
                    wasserstein: None,
                    chi_square: Some(chi2),
                    new_categories,
                    current_histogram: vec![],
                    status: status.to_string(),
                });
            }
        }
    }

    for col in &schema_added {
        alerts.push(Alert { metric: "schema_added".to_string(), value: 1.0, threshold: 0.0, severity: "warn".to_string(), feature: Some(col.clone()) });
    }
    for col in &schema_dropped {
        alerts.push(Alert { metric: "schema_dropped".to_string(), value: 1.0, threshold: 0.0, severity: "warn".to_string(), feature: Some(col.clone()) });
    }

    let dataset_drift = if psi_values.is_empty() { 0.0 } else { stats::mean(&psi_values) };
    let data_quality = if quality_cell_total == 0 { 1.0 } else { 1.0 - (quality_issue_total as f64 / quality_cell_total as f64) };
    if data_quality < DATA_QUALITY_ALERT_BAR {
        alerts.push(Alert { metric: "data_quality".to_string(), value: data_quality, threshold: DATA_QUALITY_ALERT_BAR, severity: "alert".to_string(), feature: None });
    } else if data_quality < DATA_QUALITY_WARN_BAR {
        alerts.push(Alert { metric: "data_quality".to_string(), value: data_quality, threshold: DATA_QUALITY_WARN_BAR, severity: "warn".to_string(), feature: None });
    }

    let mut performance = HashMap::new();
    if let (Some(labels_path), Some(preds_path)) = (labels_path, preds_path) {
        let labels = read_csv_single_column(Path::new(labels_path))?;
        let preds = read_csv_single_column(Path::new(preds_path))?;
        performance = stats::classification_metrics(&labels, &preds);

        // Decay reference: the most recent prior batch that itself had
        // performance recorded (baseline perf isn't captured in this
        // version's `build_baseline` — its own IPC contract has no
        // predictions input — so a rolling prior-batch comparison is the
        // practical, honest "decay" signal instead).
        if let Some(prior_acc) = list_batches(root, monitor_id)?.iter().rev().find_map(|b| b.performance.get("accuracy").copied()) {
            if let Some(&current_acc) = performance.get("accuracy") {
                let drop = prior_acc - current_acc;
                if drop > monitor.thresholds.decay_pct {
                    alerts.push(Alert { metric: "performance_decay".to_string(), value: drop, threshold: monitor.thresholds.decay_pct, severity: "alert".to_string(), feature: None });
                }
            }
        }
    }

    let report = DriftReport {
        batch_id: uuid::Uuid::new_v4().to_string(),
        at: chrono::Utc::now().to_rfc3339(),
        dataset_drift,
        features: feature_drifts,
        data_quality,
        performance,
        alerts,
        schema_added,
        schema_dropped,
    };

    append_batch(root, monitor_id, &report)?;
    append_alerts_log(root, monitor_id, &report)?;
    write_findings(root, &monitor, &report)?;
    Ok(report)
}

/// Optional cross-module visibility: alert-level drift/quality/decay
/// findings are mirrored into the shared findings store (same one OWASP/
/// GDPR/PCI/NIST write to) so Exec Summary / Compliance Reports can
/// surface "model health" as a risk if that module happens to be
/// installed — never required for this module's own functioning.
fn write_findings(root: &str, monitor: &Monitor, report: &DriftReport) -> Result<(), String> {
    let findings: Vec<crate::domain::modules::findings_store::Finding> = report
        .alerts
        .iter()
        .filter(|a| a.severity == "alert")
        .map(|a| {
            let title = match a.feature.as_deref() {
                Some(f) => format!("{} drift/quality alert on '{}' ({})", monitor.name, f, a.metric),
                None => format!("{} {} alert", monitor.name, a.metric),
            };
            crate::domain::modules::findings_store::Finding {
                id: String::new(),
                module: MODULE_ID.to_string(),
                rule_id: format!("drift-{}", a.metric),
                severity: "high".to_string(),
                title,
                detail: format!("value {:.4} exceeded threshold {:.4} (batch {})", a.value, a.threshold, report.batch_id),
                file: None,
                line: None,
                evidence: a.feature.clone(),
                status: "open".to_string(),
                first_seen: String::new(),
                last_seen: String::new(),
                extra: String::new(),
            }
        })
        .collect();
    if findings.is_empty() {
        return Ok(());
    }
    crate::domain::modules::findings_store::upsert_batch(Path::new(root), MODULE_ID, findings).map(|_| ())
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
    fn create_and_list_monitors_round_trips() {
        let dir = TempDir::new().unwrap();
        let root = dir.path().to_str().unwrap();
        assert!(list_monitors(root).unwrap().is_empty());
        let monitor = create_monitor(root, "churn-model", "reference.csv", Some("churned"), Thresholds::default()).unwrap();
        let monitors = list_monitors(root).unwrap();
        assert_eq!(monitors.len(), 1);
        assert_eq!(monitors[0].id, monitor.id);
        assert_eq!(monitors[0].name, "churn-model");
    }

    fn seed_reference_csv(dir: &TempDir) -> String {
        let mut rows = vec!["tenure,region,churned".to_string()];
        for i in 0..100 {
            let tenure = i % 50;
            let region = if i % 2 == 0 { "north" } else { "south" };
            let churned = if i % 3 == 0 { "yes" } else { "no" };
            rows.push(format!("{tenure},{region},{churned}"));
        }
        write(dir, "reference.csv", &rows.join("\n"));
        dir.path().join("reference.csv").to_string_lossy().to_string()
    }

    #[test]
    fn build_baseline_infers_numeric_and_categorical_dtypes() {
        let dir = TempDir::new().unwrap();
        let root = dir.path().to_str().unwrap();
        let csv_path = seed_reference_csv(&dir);
        let baseline = build_baseline(root, "m1", &csv_path, Some("churned")).unwrap();
        // "churned" is the target column, excluded from features.
        assert_eq!(baseline.features.len(), 2);
        let tenure = baseline.features.iter().find(|f| f.name == "tenure").unwrap();
        assert_eq!(tenure.dtype, Dtype::Num);
        assert_eq!(tenure.quantiles.len(), 101);
        assert_eq!(tenure.bin_edges.len(), 11);
        let region = baseline.features.iter().find(|f| f.name == "region").unwrap();
        assert_eq!(region.dtype, Dtype::Cat);
        assert!(region.categories.contains_key("north"));
    }

    #[test]
    fn build_baseline_persists_to_disk_and_is_readable() {
        let dir = TempDir::new().unwrap();
        let root = dir.path().to_str().unwrap();
        let csv_path = seed_reference_csv(&dir);
        build_baseline(root, "m1", &csv_path, Some("churned")).unwrap();
        assert!(read_baseline(root, "m1").is_ok());
    }

    fn seed_identical_batch(dir: &TempDir) -> String {
        let mut rows = vec!["tenure,region,churned".to_string()];
        for i in 0..100 {
            let tenure = i % 50;
            let region = if i % 2 == 0 { "north" } else { "south" };
            rows.push(format!("{tenure},{region},yes"));
        }
        write(dir, "batch_identical.csv", &rows.join("\n"));
        dir.path().join("batch_identical.csv").to_string_lossy().to_string()
    }

    fn seed_shifted_batch(dir: &TempDir) -> String {
        let mut rows = vec!["tenure,region,churned".to_string()];
        for i in 0..100 {
            // Heavily shifted tenure values + a brand-new region category.
            let tenure = 200 + (i % 50);
            let region = "east";
            rows.push(format!("{tenure},{region},yes"));
        }
        write(dir, "batch_shifted.csv", &rows.join("\n"));
        dir.path().join("batch_shifted.csv").to_string_lossy().to_string()
    }

    #[test]
    fn score_batch_reports_low_drift_for_a_near_identical_batch() {
        let dir = TempDir::new().unwrap();
        let root = dir.path().to_str().unwrap();
        let ref_path = seed_reference_csv(&dir);
        create_monitor(root, "m", "reference.csv", Some("churned"), Thresholds::default()).unwrap();
        let monitors = list_monitors(root).unwrap();
        let id = &monitors[0].id;
        build_baseline(root, id, &ref_path, Some("churned")).unwrap();

        let batch_path = seed_identical_batch(&dir);
        let report = score_batch(root, id, &batch_path, None, None).unwrap();
        let tenure = report.features.iter().find(|f| f.name == "tenure").unwrap();
        assert!(tenure.psi.unwrap() < 0.1, "expected low PSI for a near-identical batch, got {:?}", tenure.psi);
        assert_eq!(tenure.status, "ok");
    }

    #[test]
    fn score_batch_flags_drift_and_new_categories_for_a_shifted_batch() {
        let dir = TempDir::new().unwrap();
        let root = dir.path().to_str().unwrap();
        let ref_path = seed_reference_csv(&dir);
        create_monitor(root, "m", "reference.csv", Some("churned"), Thresholds::default()).unwrap();
        let monitors = list_monitors(root).unwrap();
        let id = &monitors[0].id;
        build_baseline(root, id, &ref_path, Some("churned")).unwrap();

        let batch_path = seed_shifted_batch(&dir);
        let report = score_batch(root, id, &batch_path, None, None).unwrap();
        let tenure = report.features.iter().find(|f| f.name == "tenure").unwrap();
        assert_eq!(tenure.status, "alert");
        let region = report.features.iter().find(|f| f.name == "region").unwrap();
        assert_eq!(region.new_categories, vec!["east".to_string()]);
        assert!(report.dataset_drift > 0.2);
        assert!(!report.alerts.is_empty());
    }

    #[test]
    fn score_batch_detects_schema_drift() {
        let dir = TempDir::new().unwrap();
        let root = dir.path().to_str().unwrap();
        let ref_path = seed_reference_csv(&dir);
        create_monitor(root, "m", "reference.csv", None, Thresholds::default()).unwrap();
        let monitors = list_monitors(root).unwrap();
        let id = &monitors[0].id;
        build_baseline(root, id, &ref_path, None).unwrap();

        write(&dir, "batch_missing_col.csv", "tenure,churned\n1,yes\n2,no\n");
        let path = dir.path().join("batch_missing_col.csv").to_string_lossy().to_string();
        let report = score_batch(root, id, &path, None, None).unwrap();
        assert_eq!(report.schema_dropped, vec!["region".to_string()]);
    }

    #[test]
    fn score_batch_appends_to_batches_jsonl_and_is_listable() {
        let dir = TempDir::new().unwrap();
        let root = dir.path().to_str().unwrap();
        let ref_path = seed_reference_csv(&dir);
        create_monitor(root, "m", "reference.csv", Some("churned"), Thresholds::default()).unwrap();
        let monitors = list_monitors(root).unwrap();
        let id = &monitors[0].id;
        build_baseline(root, id, &ref_path, Some("churned")).unwrap();

        let batch_path = seed_identical_batch(&dir);
        score_batch(root, id, &batch_path, None, None).unwrap();
        score_batch(root, id, &batch_path, None, None).unwrap();
        assert_eq!(list_batches(root, id).unwrap().len(), 2);
    }

    #[test]
    fn score_batch_computes_performance_when_labels_and_preds_are_given() {
        let dir = TempDir::new().unwrap();
        let root = dir.path().to_str().unwrap();
        let ref_path = seed_reference_csv(&dir);
        create_monitor(root, "m", "reference.csv", Some("churned"), Thresholds::default()).unwrap();
        let monitors = list_monitors(root).unwrap();
        let id = &monitors[0].id;
        build_baseline(root, id, &ref_path, Some("churned")).unwrap();
        let batch_path = seed_identical_batch(&dir);

        write(&dir, "labels.csv", "label\nyes\nno\nyes\nno\n");
        write(&dir, "preds.csv", "pred\nyes\nno\nyes\nyes\n");
        let labels_path = dir.path().join("labels.csv").to_string_lossy().to_string();
        let preds_path = dir.path().join("preds.csv").to_string_lossy().to_string();

        let report = score_batch(root, id, &batch_path, Some(&labels_path), Some(&preds_path)).unwrap();
        assert!((report.performance["accuracy"] - 0.75).abs() < 1e-9);
    }

    #[test]
    fn score_batch_flags_performance_decay_against_the_prior_batch() {
        let dir = TempDir::new().unwrap();
        let root = dir.path().to_str().unwrap();
        let ref_path = seed_reference_csv(&dir);
        create_monitor(root, "m", "reference.csv", Some("churned"), Thresholds::default()).unwrap();
        let monitors = list_monitors(root).unwrap();
        let id = &monitors[0].id;
        build_baseline(root, id, &ref_path, Some("churned")).unwrap();
        let batch_path = seed_identical_batch(&dir);

        write(&dir, "labels_good.csv", "label\nyes\nno\nyes\nno\n");
        write(&dir, "preds_good.csv", "pred\nyes\nno\nyes\nno\n");
        let l1 = dir.path().join("labels_good.csv").to_string_lossy().to_string();
        let p1 = dir.path().join("preds_good.csv").to_string_lossy().to_string();
        score_batch(root, id, &batch_path, Some(&l1), Some(&p1)).unwrap();

        write(&dir, "labels_bad.csv", "label\nyes\nno\nyes\nno\n");
        write(&dir, "preds_bad.csv", "pred\nno\nyes\nno\nyes\n");
        let l2 = dir.path().join("labels_bad.csv").to_string_lossy().to_string();
        let p2 = dir.path().join("preds_bad.csv").to_string_lossy().to_string();
        let report2 = score_batch(root, id, &batch_path, Some(&l2), Some(&p2)).unwrap();

        assert!(report2.alerts.iter().any(|a| a.metric == "performance_decay"));
    }

    #[test]
    fn score_batch_writes_alert_findings_to_the_shared_store() {
        let dir = TempDir::new().unwrap();
        let root = dir.path().to_str().unwrap();
        let ref_path = seed_reference_csv(&dir);
        create_monitor(root, "churn-model", "reference.csv", Some("churned"), Thresholds::default()).unwrap();
        let monitors = list_monitors(root).unwrap();
        let id = &monitors[0].id;
        build_baseline(root, id, &ref_path, Some("churned")).unwrap();

        let batch_path = seed_shifted_batch(&dir);
        score_batch(root, id, &batch_path, None, None).unwrap();

        let stats = crate::domain::modules::findings_store::stats(Path::new(root)).unwrap();
        assert!(stats.total > 0);
    }
}
