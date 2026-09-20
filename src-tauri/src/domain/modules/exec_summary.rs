//! Executive Summary Builder — turns technical findings into a
//! leadership-ready risk posture. See catalog/plans/23-executive-summary.md.
//!
//! Backend scope (deliberately narrow, matching compliance-reports' design
//! split): clustering findings by (module, rule_id), risk-score math,
//! snapshot/trend persistence, and scorecard status from the sibling
//! assessment modules. The **plain-language mapping** (technical cluster
//! -> business title/impact/action sentence) is the frontend's job — it's
//! pure presentation, easily golden-tested in TS without a database. This
//! file never invents business language, only structured `FindingCluster`
//! data for the frontend to translate.
//!
//! Accessibility Checker findings are excluded from risk scoring (same
//! reasoning as the NIST Compliance Tool: a11y issues aren't a security/
//! compliance risk in the sense this module reports on).
//!
//! v1 scope cut (documented, not silent): the plan's optional
//! user-entered asset-value exposure banding isn't implemented — the
//! qualitative risk posture (score/level/verdict/top-risks/trend/
//! scorecard) is the real deliverable.

use crate::domain::extensions::module_registry;
use crate::domain::modules::nist;
use crate::domain::modules::pci;
use crate::findings_store::{self, FindingsFilter};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::Write as _;
use std::path::{Path, PathBuf};

pub const MODULE_ID: &str = "executive-summary";
const EXCLUDED_MODULE: &str = "accessibility-checker";
const TOP_RISK_COUNT: usize = 5;
const SNAPSHOT_MIN_INTERVAL_HOURS: i64 = 24;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExecSummaryConfig {
    pub audience: String,
    pub period: String,
    pub sections: Vec<String>,
}

impl Default for ExecSummaryConfig {
    fn default() -> Self {
        ExecSummaryConfig { audience: "board".to_string(), period: "vs-last-snapshot".to_string(), sections: vec!["top-risks".to_string(), "trend".to_string(), "scorecard".to_string(), "actions".to_string()] }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FindingCluster {
    pub module: String,
    pub rule_id: String,
    pub count: i64,
    pub max_severity: String,
    pub sample_finding_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Metrics {
    pub open_critical: i64,
    pub open_high: i64,
    pub coverage_pct: Option<f64>,
    pub delta_critical: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TrendPoint {
    pub at: String,
    pub risk_score: f64,
    pub criticals: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScorecardEntry {
    pub framework: String,
    pub status: String,
    pub installed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExecSummaryModel {
    pub generated_at: String,
    pub period: String,
    pub audience: String,
    pub risk_level: String,
    pub risk_score: f64,
    pub score_delta: Option<f64>,
    pub verdict: String,
    pub metrics: Metrics,
    pub clusters: Vec<FindingCluster>,
    pub trend: Vec<TrendPoint>,
    pub scorecard: Vec<ScorecardEntry>,
    pub unscanned: bool,
}

fn severity_rank(severity: &str) -> i64 {
    match severity {
        "critical" => 4,
        "high" => 3,
        "medium" => 2,
        "low" => 1,
        _ => 0,
    }
}

fn confidence_of(extra_json: &str) -> String {
    serde_json::from_str::<serde_json::Value>(extra_json)
        .ok()
        .and_then(|v| v.get("confidence").and_then(|c| c.as_str()).map(|s| s.to_string()))
        .unwrap_or_else(|| "high".to_string())
}

pub fn risk_level_for_score(score: f64) -> &'static str {
    if score >= 80.0 {
        "critical"
    } else if score >= 50.0 {
        "high"
    } else if score >= 20.0 {
        "medium"
    } else {
        "low"
    }
}

pub fn compute_risk_score(open_critical: i64, open_high: i64, open_medium: i64) -> f64 {
    (open_critical as f64 * 15.0 + open_high as f64 * 5.0 + open_medium as f64 * 1.0).min(100.0)
}

fn verdict_for(risk_level: &str, open_critical: i64, open_high: i64, unscanned: bool) -> String {
    if unscanned {
        return "No scans have been run yet — this posture is not yet representative of actual risk. Run the OWASP, GDPR, PCI, or SCA scanners to populate it.".to_string();
    }
    if open_critical == 0 && open_high == 0 {
        return "No open critical or high-severity findings across scanned areas — current posture looks clean.".to_string();
    }
    match risk_level {
        "critical" => format!("{open_critical} critical and {open_high} high-severity issue(s) require immediate attention."),
        "high" => format!("{open_critical} critical and {open_high} high-severity issue(s) require prompt attention."),
        _ => format!("{open_critical} critical and {open_high} high-severity issue(s) are open; posture is manageable but should be tracked."),
    }
}

fn cluster_findings(findings: &[findings_store::Finding]) -> Vec<FindingCluster> {
    struct Accum {
        count: i64,
        max_severity: String,
        sample_ids: Vec<String>,
        all_low_confidence: bool,
    }
    let mut map: HashMap<(String, String), Accum> = HashMap::new();

    for f in findings {
        let key = (f.module.clone(), f.rule_id.clone());
        let confidence = confidence_of(&f.extra);
        let entry = map.entry(key).or_insert_with(|| Accum { count: 0, max_severity: "info".to_string(), sample_ids: Vec::new(), all_low_confidence: true });
        entry.count += 1;
        if severity_rank(&f.severity) > severity_rank(&entry.max_severity) {
            entry.max_severity = f.severity.clone();
        }
        if entry.sample_ids.len() < 3 {
            entry.sample_ids.push(f.id.clone());
        }
        if confidence != "low" {
            entry.all_low_confidence = false;
        }
    }

    let mut clusters: Vec<FindingCluster> = map
        .into_iter()
        .filter(|(_, acc)| !acc.all_low_confidence)
        .map(|((module, rule_id), acc)| FindingCluster { module, rule_id, count: acc.count, max_severity: acc.max_severity, sample_finding_ids: acc.sample_ids })
        .collect();

    clusters.sort_by(|a, b| {
        let weight_a = severity_rank(&a.max_severity) * a.count;
        let weight_b = severity_rank(&b.max_severity) * b.count;
        weight_b.cmp(&weight_a)
    });
    clusters.truncate(TOP_RISK_COUNT);
    clusters
}

fn scorecard_for_root(root: &Path) -> Vec<ScorecardEntry> {
    let mut entries = Vec::new();

    let pci_installed = module_registry::is_installed("pci-dss-auditor");
    entries.push(if pci_installed {
        let assessment = pci::assessment_get(root);
        let report = pci::build_report_model(&assessment);
        ScorecardEntry { framework: "pci-dss-auditor".to_string(), status: format!("{}/{} controls compliant", report.compliant, report.total_controls), installed: true }
    } else {
        ScorecardEntry { framework: "pci-dss-auditor".to_string(), status: "not assessed".to_string(), installed: false }
    });

    let nist_installed = module_registry::is_installed("nist-compliance");
    entries.push(if nist_installed {
        match nist::report(root) {
            Ok(report) => ScorecardEntry { framework: "nist-compliance".to_string(), status: format!("{:.0}% coverage", report.overall_pct), installed: true },
            Err(_) => ScorecardEntry { framework: "nist-compliance".to_string(), status: "not assessed".to_string(), installed: true },
        }
    } else {
        ScorecardEntry { framework: "nist-compliance".to_string(), status: "not assessed".to_string(), installed: false }
    });

    let gdpr_installed = module_registry::is_installed("gdpr-checker");
    entries.push(if gdpr_installed {
        let count = findings_store::query(root, &FindingsFilter { modules: vec!["gdpr-checker".to_string()], statuses: vec!["open".to_string(), "acknowledged".to_string()], ..Default::default() }).map(|f| f.len()).unwrap_or(0);
        ScorecardEntry { framework: "gdpr-checker".to_string(), status: if count == 0 { "no open findings".to_string() } else { format!("{count} open findings") }, installed: true }
    } else {
        ScorecardEntry { framework: "gdpr-checker".to_string(), status: "not assessed".to_string(), installed: false }
    });

    entries
}

// --- snapshots (trend + Δ) -----------------------------------------

fn snapshots_path(root: &Path) -> PathBuf {
    module_registry::module_data_dir_workspace(root, MODULE_ID).join("snapshots.jsonl")
}

fn load_snapshots(root: &Path) -> Vec<TrendPoint> {
    let content = std::fs::read_to_string(snapshots_path(root)).unwrap_or_default();
    content.lines().filter_map(|l| serde_json::from_str(l).ok()).collect()
}

pub fn append_snapshot(root: &Path, risk_score: f64, criticals: i64) -> Result<(), String> {
    let path = snapshots_path(root);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let point = TrendPoint { at: chrono::Utc::now().to_rfc3339(), risk_score, criticals };
    let line = serde_json::to_string(&point).map_err(|e| e.to_string())? + "\n";
    let mut file = std::fs::OpenOptions::new().create(true).append(true).open(&path).map_err(|e| e.to_string())?;
    file.write_all(line.as_bytes()).map_err(|e| e.to_string())
}

fn should_auto_snapshot(snapshots: &[TrendPoint]) -> bool {
    let Some(last) = snapshots.last() else { return true };
    let Ok(last_at) = chrono::DateTime::parse_from_rfc3339(&last.at) else { return true };
    let elapsed = chrono::Utc::now().signed_duration_since(last_at.with_timezone(&chrono::Utc));
    elapsed.num_hours() >= SNAPSHOT_MIN_INTERVAL_HOURS
}

// --- build ---------------------------------------------------------

pub fn build(root: &Path, config: &ExecSummaryConfig) -> Result<ExecSummaryModel, String> {
    let all = findings_store::query(root, &FindingsFilter { statuses: vec!["open".to_string(), "acknowledged".to_string()], ..Default::default() })?;
    let findings: Vec<findings_store::Finding> = all.into_iter().filter(|f| f.module != EXCLUDED_MODULE).collect();

    let open_critical = findings.iter().filter(|f| f.severity == "critical").count() as i64;
    let open_high = findings.iter().filter(|f| f.severity == "high").count() as i64;
    let open_medium = findings.iter().filter(|f| f.severity == "medium").count() as i64;

    let risk_score = compute_risk_score(open_critical, open_high, open_medium);
    let risk_level = risk_level_for_score(risk_score).to_string();

    let snapshots = load_snapshots(root);
    let overall_stats = findings_store::stats(root)?;
    let non_a11y_total: i64 = overall_stats.by_module.iter().filter(|(m, _)| m.as_str() != EXCLUDED_MODULE).map(|(_, c)| *c).sum();
    let unscanned = non_a11y_total == 0 && snapshots.is_empty();

    let score_delta = snapshots.last().map(|last| risk_score - last.risk_score);
    let verdict = verdict_for(&risk_level, open_critical, open_high, unscanned);

    let clusters = cluster_findings(&findings);
    let scorecard = scorecard_for_root(root);
    let coverage_pct = scorecard.iter().find(|s| s.framework == "nist-compliance" && s.installed).and_then(|s| s.status.trim_end_matches("% coverage").parse::<f64>().ok());

    if should_auto_snapshot(&snapshots) {
        append_snapshot(root, risk_score, open_critical)?;
    }
    let trend = load_snapshots(root);

    Ok(ExecSummaryModel {
        generated_at: chrono::Utc::now().to_rfc3339(),
        period: config.period.clone(),
        audience: config.audience.clone(),
        risk_level,
        risk_score,
        score_delta,
        verdict,
        metrics: Metrics { open_critical, open_high, coverage_pct, delta_critical: snapshots.last().map(|last| open_critical - last.criticals) },
        clusters,
        trend,
        scorecard,
        unscanned,
    })
}

// --- config / write --------------------------------------------------

fn config_path(root: &Path) -> PathBuf {
    module_registry::module_data_dir_workspace(root, MODULE_ID).join("config.json")
}

pub fn config_get(root: &Path) -> ExecSummaryConfig {
    std::fs::read_to_string(config_path(root)).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

pub fn config_save(root: &Path, config: &ExecSummaryConfig) -> Result<(), String> {
    let path = config_path(root);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(path, serde_json::to_string_pretty(config).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}

pub fn write_summary(root: &Path, relative_path: &str, content: &str) -> Result<String, String> {
    let normalized = relative_path.replace('\\', "/");
    if !normalized.starts_with("docs/compliance/") {
        return Err("executive summaries may only be written under docs/compliance/".to_string());
    }
    if normalized.contains("..") {
        return Err("path must not contain '..'".to_string());
    }
    let full_path = root.join(&normalized);
    if let Some(parent) = full_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&full_path, content).map_err(|e| e.to_string())?;
    Ok(full_path.to_string_lossy().replace('\\', "/"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::findings_store::Finding;
    use tempfile::tempdir;

    fn sample_finding(module: &str, rule_id: &str, severity: &str, confidence: &str) -> Finding {
        Finding {
            id: format!("{module}:{rule_id}:{severity}"),
            module: module.to_string(),
            rule_id: rule_id.to_string(),
            severity: severity.to_string(),
            title: "a finding".to_string(),
            detail: String::new(),
            file: Some("a.ts".to_string()),
            line: Some(1),
            evidence: Some(format!("{module}{rule_id}{severity}")),
            status: String::new(),
            first_seen: String::new(),
            last_seen: String::new(),
            extra: serde_json::json!({ "confidence": confidence }).to_string(),
        }
    }

    #[test]
    fn risk_level_thresholds_match_the_documented_bands() {
        assert_eq!(risk_level_for_score(68.0), "high");
        assert_eq!(risk_level_for_score(85.0), "critical");
        assert_eq!(risk_level_for_score(30.0), "medium");
        assert_eq!(risk_level_for_score(5.0), "low");
    }

    #[test]
    fn compute_risk_score_weights_criticals_highest_and_caps_at_100() {
        assert_eq!(compute_risk_score(1, 0, 0), 15.0);
        assert_eq!(compute_risk_score(10, 10, 10), 100.0); // would be 210 uncapped
    }

    #[test]
    fn unscanned_workspace_is_distinguished_from_a_clean_scanned_one() {
        let dir = tempdir().unwrap();
        let model = build(dir.path(), &ExecSummaryConfig::default()).unwrap();
        assert!(model.unscanned);
        assert!(model.verdict.contains("No scans have been run yet"));
    }

    #[test]
    fn clean_scan_is_reported_positively_not_alarmingly() {
        let dir = tempdir().unwrap();
        findings_store::upsert_batch(dir.path(), "owasp-top10", vec![sample_finding("owasp-top10", "A02-weak-hash", "low", "high")]).unwrap();
        let model = build(dir.path(), &ExecSummaryConfig::default()).unwrap();
        assert!(!model.unscanned);
        assert_eq!(model.metrics.open_critical, 0);
        assert_eq!(model.metrics.open_high, 0);
    }

    #[test]
    fn clusters_by_module_and_rule_id_with_counts_and_max_severity() {
        let dir = tempdir().unwrap();
        findings_store::upsert_batch(
            dir.path(),
            "owasp-top10",
            vec![
                Finding { id: "f1".to_string(), evidence: Some("f1".to_string()), ..sample_finding("owasp-top10", "SECRET-aws-access-key", "critical", "high") },
                Finding { id: "f2".to_string(), evidence: Some("f2".to_string()), ..sample_finding("owasp-top10", "SECRET-aws-access-key", "high", "high") },
            ],
        )
        .unwrap();
        let model = build(dir.path(), &ExecSummaryConfig::default()).unwrap();
        let cluster = model.clusters.iter().find(|c| c.rule_id == "SECRET-aws-access-key").unwrap();
        assert_eq!(cluster.count, 2);
        assert_eq!(cluster.max_severity, "critical");
    }

    #[test]
    fn all_low_confidence_clusters_are_excluded_from_top_risks() {
        let dir = tempdir().unwrap();
        findings_store::upsert_batch(dir.path(), "owasp-top10", vec![sample_finding("owasp-top10", "SECRET-generic-high-entropy", "medium", "low")]).unwrap();
        let model = build(dir.path(), &ExecSummaryConfig::default()).unwrap();
        assert!(model.clusters.iter().all(|c| c.rule_id != "SECRET-generic-high-entropy"));
    }

    #[test]
    fn accessibility_findings_never_affect_risk_score_or_clusters() {
        let dir = tempdir().unwrap();
        findings_store::upsert_batch(dir.path(), "accessibility-checker", vec![sample_finding("accessibility-checker", "img-alt", "high", "high")]).unwrap();
        let model = build(dir.path(), &ExecSummaryConfig::default()).unwrap();
        assert_eq!(model.risk_score, 0.0);
        assert!(model.clusters.is_empty());
    }

    #[test]
    fn scorecard_shows_not_assessed_for_uninstalled_frameworks() {
        let dir = tempdir().unwrap();
        let model = build(dir.path(), &ExecSummaryConfig::default()).unwrap();
        assert!(model.scorecard.iter().all(|s| s.status == "not assessed" || s.installed));
    }

    #[test]
    fn snapshot_and_trend_roundtrip() {
        let dir = tempdir().unwrap();
        append_snapshot(dir.path(), 42.0, 2).unwrap();
        append_snapshot(dir.path(), 55.0, 3).unwrap();
        let trend = load_snapshots(dir.path());
        assert_eq!(trend.len(), 2);
        assert_eq!(trend[1].risk_score, 55.0);
    }

    #[test]
    fn config_roundtrips_and_defaults_to_board_audience() {
        let dir = tempdir().unwrap();
        let default = config_get(dir.path());
        assert_eq!(default.audience, "board");

        let custom = ExecSummaryConfig { audience: "ciso".to_string(), period: "30-days".to_string(), sections: vec!["top-risks".to_string()] };
        config_save(dir.path(), &custom).unwrap();
        assert_eq!(config_get(dir.path()).audience, "ciso");
    }

    #[test]
    fn write_summary_rejects_paths_outside_docs_compliance() {
        let dir = tempdir().unwrap();
        let err = write_summary(dir.path(), "elsewhere/exec.md", "content").unwrap_err();
        assert!(err.contains("docs/compliance"));
    }

    #[test]
    fn write_summary_writes_inside_docs_compliance() {
        let dir = tempdir().unwrap();
        let path = write_summary(dir.path(), "docs/compliance/exec-summary.md", "# Summary").unwrap();
        assert!(std::fs::read_to_string(&path).unwrap().contains("Summary"));
    }
}
