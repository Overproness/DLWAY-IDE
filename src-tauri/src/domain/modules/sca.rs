//! Dependency Scanner (SCA) — native, zero-setup OSV.dev lockfile scanning
//! by default, with an optional OWASP Dependency-Check report-import path
//! for users who already have the real Java tool. See
//! catalog/plans/21-dependency-check-sca.md.
//!
//! v1 scope decisions (both documented, neither silent): pnpm-lock.yaml
//! and go.sum aren't parsed yet (five other formats across three
//! ecosystems are); Dependency-Check's automatic download/checksum-verify
//! isn't implemented (pinning a release URL into source is a maintenance
//! liability, and the module is fully useful on OSV alone) — but its JSON
//! report parser is real and already-installed instances can be run
//! through the shared job runner.
//!
//! "By Package" is a flat grouping of findings by package, not a full
//! transitive-dependency tree — building real parent-child edges from
//! lockfiles is possible but out of scope for v1 (documented simplification).

use crate::domain::extensions::module_registry;
use crate::domain::modules::sca_lockfiles::{self, ResolvedDep};
use crate::domain::modules::sca_licenses::{self, LicenseInventory};
use crate::domain::modules::sca_osv::{self, DepVuln};
use crate::domain::modules::sca_owasp_dc::{self, DcStatus};
use crate::findings_store::{self, Finding, FindingsFilter};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::Write as _;
use std::path::{Path, PathBuf};

pub const MODULE_ID: &str = "dependency-check-sca";

const LOCKFILE_ECOSYSTEMS: &[(&str, &str)] = &[("package-lock.json", "npm"), ("yarn.lock", "npm"), ("Cargo.lock", "cargo"), ("requirements.txt", "pip"), ("poetry.lock", "pip")];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LockfileInfo {
    pub ecosystem: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScaDetection {
    pub lockfiles: Vec<LockfileInfo>,
    pub java_available: bool,
    pub dc_available: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScaSummary {
    pub total_deps: i64,
    pub vulnerable: i64,
    pub by_severity: HashMap<String, i64>,
    pub fixable: i64,
    pub files_scanned: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScanSnapshot {
    pub at: String,
    pub total_deps: i64,
    pub vulnerable: i64,
}

pub fn detect(root: &Path) -> ScaDetection {
    let lockfiles = LOCKFILE_ECOSYSTEMS
        .iter()
        .filter(|(rel, _)| root.join(rel).exists())
        .map(|(rel, ecosystem)| LockfileInfo { ecosystem: ecosystem.to_string(), path: rel.to_string() })
        .collect();
    let dc = sca_owasp_dc::detect();
    ScaDetection { lockfiles, java_available: dc.java_available, dc_available: dc.dc_available }
}

fn collect_resolved_deps(root: &Path) -> (Vec<ResolvedDep>, i64) {
    let mut all_deps = Vec::new();
    let mut files_scanned = 0i64;

    if let Ok(content) = std::fs::read_to_string(root.join("package-lock.json")) {
        if let Ok(deps) = sca_lockfiles::parse_npm_lock(&content) {
            all_deps.extend(deps);
            files_scanned += 1;
        }
    }
    if let Ok(content) = std::fs::read_to_string(root.join("yarn.lock")) {
        if let Ok(deps) = sca_lockfiles::parse_yarn_lock(&content) {
            all_deps.extend(deps);
            files_scanned += 1;
        }
    }
    if let Ok(content) = std::fs::read_to_string(root.join("Cargo.lock")) {
        if let Ok(deps) = sca_lockfiles::parse_cargo_lock(&content, Some(root)) {
            all_deps.extend(deps);
            files_scanned += 1;
        }
    }
    if let Ok(content) = std::fs::read_to_string(root.join("requirements.txt")) {
        all_deps.extend(sca_lockfiles::parse_requirements_txt(&content));
        files_scanned += 1;
    }
    if let Ok(content) = std::fs::read_to_string(root.join("poetry.lock")) {
        if let Ok(deps) = sca_lockfiles::parse_poetry_lock(&content) {
            all_deps.extend(deps);
            files_scanned += 1;
        }
    }

    all_deps.sort_by(|a, b| (&a.name, &a.version, &a.ecosystem).cmp(&(&b.name, &b.version, &b.ecosystem)));
    all_deps.dedup_by(|a, b| a.name == b.name && a.version == b.version && a.ecosystem == b.ecosystem);

    (all_deps, files_scanned)
}

fn dep_vuln_to_finding(v: &DepVuln) -> Finding {
    let detail = match &v.fixed_version {
        Some(fv) => format!("{}@{} — fixed in {fv}", v.package, v.version),
        None => format!("{}@{} — no fixed version published yet", v.package, v.version),
    };
    Finding {
        id: String::new(),
        module: MODULE_ID.to_string(),
        rule_id: v.id.clone(),
        severity: v.severity.clone(),
        title: v.title.clone(),
        detail,
        file: None,
        line: None,
        evidence: Some(format!("{}:{}@{}", v.ecosystem, v.package, v.version)),
        status: String::new(),
        first_seen: String::new(),
        last_seen: String::new(),
        extra: serde_json::json!({
            "ecosystem": v.ecosystem,
            "package": v.package,
            "version": v.version,
            "fixed_version": v.fixed_version,
            "cvss_vector": v.cvss_vector,
            "advisory_url": v.advisory_url,
            "source": v.source,
        })
        .to_string(),
    }
}

pub async fn scan(root: &Path) -> Result<ScaSummary, String> {
    let scan_started_at = chrono::Utc::now().to_rfc3339();
    let (deps, files_scanned) = collect_resolved_deps(root);
    let total_deps = deps.len() as i64;

    let vulns = sca_osv::scan_dependencies(sca_osv::OSV_BASE_URL, &deps).await?;
    let findings: Vec<Finding> = vulns.iter().map(dep_vuln_to_finding).collect();

    findings_store::upsert_batch(root, MODULE_ID, findings)?;
    findings_store::prune_stale(root, MODULE_ID, &scan_started_at)?;

    append_snapshot(root, total_deps, vulns.len() as i64)?;
    summarize(root, total_deps, files_scanned)
}

fn summarize(root: &Path, total_deps: i64, files_scanned: i64) -> Result<ScaSummary, String> {
    let all = findings_store::query(root, &FindingsFilter { modules: vec![MODULE_ID.to_string()], ..Default::default() })?;
    let mut by_severity: HashMap<String, i64> = HashMap::new();
    let mut fixable = 0i64;
    for f in &all {
        if f.status == "fixed" || f.status == "false_positive" {
            continue;
        }
        *by_severity.entry(f.severity.clone()).or_insert(0) += 1;
        let extra: serde_json::Value = serde_json::from_str(&f.extra).unwrap_or_default();
        if extra.get("fixed_version").and_then(|v| v.as_str()).is_some() {
            fixable += 1;
        }
    }
    let vulnerable = by_severity.values().sum();
    Ok(ScaSummary { total_deps, vulnerable, by_severity, fixable, files_scanned })
}

pub fn parse_dc_report(root: &Path, report_path: &str) -> Result<usize, String> {
    let content = std::fs::read_to_string(report_path).map_err(|e| format!("couldn't read {report_path}: {e}"))?;
    let vulns = sca_owasp_dc::parse_report(&content)?;
    let findings: Vec<Finding> = vulns.iter().map(dep_vuln_to_finding).collect();
    let count = findings.len();
    // No prune_stale here (mirrors owasp-top10's secrets_only): a partial,
    // single-engine import can't be authoritative over the OSV engine's
    // own findings.
    findings_store::upsert_batch(root, MODULE_ID, findings)?;
    Ok(count)
}

pub fn dc_status() -> DcStatus {
    sca_owasp_dc::detect()
}

pub fn licenses(root: &Path) -> LicenseInventory {
    sca_licenses::scan_node_modules_licenses(root)
}

// --- snapshots -----------------------------------------------------

fn snapshots_path(root: &Path) -> PathBuf {
    module_registry::module_data_dir_workspace(root, MODULE_ID).join("scans.jsonl")
}

fn append_snapshot(root: &Path, total_deps: i64, vulnerable: i64) -> Result<(), String> {
    let path = snapshots_path(root);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let snapshot = ScanSnapshot { at: chrono::Utc::now().to_rfc3339(), total_deps, vulnerable };
    let line = serde_json::to_string(&snapshot).map_err(|e| e.to_string())? + "\n";
    let mut file = std::fs::OpenOptions::new().create(true).append(true).open(&path).map_err(|e| e.to_string())?;
    file.write_all(line.as_bytes()).map_err(|e| e.to_string())
}

pub fn snapshots(root: &Path) -> Result<Vec<ScanSnapshot>, String> {
    let content = std::fs::read_to_string(snapshots_path(root)).unwrap_or_default();
    Ok(content.lines().filter_map(|l| serde_json::from_str(l).ok()).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn detect_finds_present_lockfiles_and_ignores_absent_ones() {
        let dir = tempdir().unwrap();
        std::fs::write(dir.path().join("package-lock.json"), "{}").unwrap();
        std::fs::write(dir.path().join("Cargo.lock"), "").unwrap();

        let detection = detect(dir.path());
        let ecosystems: Vec<&str> = detection.lockfiles.iter().map(|l| l.ecosystem.as_str()).collect();
        assert!(ecosystems.contains(&"npm"));
        assert!(ecosystems.contains(&"cargo"));
        assert!(!detection.lockfiles.iter().any(|l| l.path == "poetry.lock"));
    }

    #[test]
    fn collect_resolved_deps_dedupes_across_multiple_lockfiles() {
        let dir = tempdir().unwrap();
        std::fs::write(
            dir.path().join("package-lock.json"),
            r#"{"packages": {"": {}, "node_modules/lodash": {"version": "4.17.21"}}}"#,
        )
        .unwrap();
        std::fs::write(dir.path().join("yarn.lock"), "lodash@^4.17.0:\n  version \"4.17.21\"\n").unwrap();

        let (deps, files_scanned) = collect_resolved_deps(dir.path());
        assert_eq!(files_scanned, 2);
        assert_eq!(deps.iter().filter(|d| d.name == "lodash").count(), 1, "the same name/version/ecosystem from two lockfiles should dedupe to one");
    }

    #[test]
    fn dep_vuln_to_finding_never_sets_file_or_line() {
        let vuln = DepVuln { id: "CVE-2020-28500".to_string(), package: "lodash".to_string(), version: "4.17.20".to_string(), ecosystem: "npm".to_string(), severity: "medium".to_string(), cvss_vector: None, fixed_version: Some("4.17.21".to_string()), title: "ReDoS".to_string(), advisory_url: "https://example.com".to_string(), source: "osv".to_string() };
        let finding = dep_vuln_to_finding(&vuln);
        assert!(finding.file.is_none());
        assert!(finding.line.is_none());
        assert!(finding.detail.contains("fixed in 4.17.21"));
    }

    #[test]
    fn parse_dc_report_writes_findings_without_pruning_osv_findings() {
        let dir = tempdir().unwrap();
        // Seed an OSV-sourced finding first.
        let osv_vuln = DepVuln { id: "CVE-2099-0001".to_string(), package: "example".to_string(), version: "1.0.0".to_string(), ecosystem: "npm".to_string(), severity: "high".to_string(), cvss_vector: None, fixed_version: None, title: "example vuln".to_string(), advisory_url: "https://example.com".to_string(), source: "osv".to_string() };
        findings_store::upsert_batch(dir.path(), MODULE_ID, vec![dep_vuln_to_finding(&osv_vuln)]).unwrap();

        let report = r#"{"dependencies": [{"fileName": "x", "packages": [{"id": "pkg:npm/other-pkg@2.0.0"}], "vulnerabilities": [{"name": "CVE-2099-0002", "severity": "HIGH"}]}]}"#;
        let report_path = dir.path().join("dc-report.json");
        std::fs::write(&report_path, report).unwrap();

        let added = parse_dc_report(dir.path(), report_path.to_str().unwrap()).unwrap();
        assert_eq!(added, 1);

        let all = findings_store::query(dir.path(), &FindingsFilter { modules: vec![MODULE_ID.to_string()], ..Default::default() }).unwrap();
        assert_eq!(all.len(), 2, "the DC import must not prune the earlier OSV finding");
        assert!(all.iter().any(|f| f.rule_id == "CVE-2099-0001" && f.status == "open"));
    }

    #[test]
    fn snapshots_roundtrip_across_multiple_appends() {
        let dir = tempdir().unwrap();
        append_snapshot(dir.path(), 100, 5).unwrap();
        append_snapshot(dir.path(), 102, 3).unwrap();

        let snaps = snapshots(dir.path()).unwrap();
        assert_eq!(snaps.len(), 2);
        assert_eq!(snaps[0].total_deps, 100);
        assert_eq!(snaps[1].vulnerable, 3);
    }

    #[test]
    fn licenses_wraps_the_node_modules_scan() {
        let dir = tempdir().unwrap();
        let pkg_dir = dir.path().join("node_modules").join("a");
        std::fs::create_dir_all(&pkg_dir).unwrap();
        std::fs::write(pkg_dir.join("package.json"), r#"{"license":"MIT"}"#).unwrap();

        let inventory = licenses(dir.path());
        assert_eq!(inventory.counts.get("MIT"), Some(&1));
    }
}
