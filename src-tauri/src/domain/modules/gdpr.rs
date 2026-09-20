//! GDPR Checker — a data-privacy scanner over the user's own codebase:
//! PII discovery (schema/form/model/log/transfer contexts), cookie/tracker
//! + consent-gating detection, and a draftable Record-of-Processing-
//! Activities (RoPA). See catalog/plans/18-gdpr-checker.md.
//!
//! Scope note (also surfaced in the UI as a persistent disclaimer): this is
//! a heuristic assistant, not legal advice or a compliance guarantee.
//! Findings are framed as "verify" wherever the underlying heuristic is
//! weak (consent-gating in particular), never as an asserted violation.
//!
//! Privacy-of-the-privacy-tool: only field/column *names* and file:line are
//! ever recorded — actual PII *values* are never read, stored, or returned.

use crate::domain::extensions::module_registry;
use crate::domain::modules::gdpr_detectors::{scan_form_pii, scan_log_pii, scan_model_pii, scan_schema_pii, scan_transfer_pii};
use crate::domain::modules::gdpr_trackers::{scan_trackers, Tracker};
use crate::findings_store::{self, Finding};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

pub const MODULE_ID: &str = "gdpr-checker";
const MAX_FILES: usize = 5000;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GdprSummary {
    pub pii_sites: i64,
    pub special_category: i64,
    pub trackers: i64,
    pub transfers: i64,
    pub by_article: HashMap<String, i64>,
    pub files_scanned: i64,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PiiLocation {
    pub file: String,
    pub line: i64,
    pub context: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PiiCategoryLocations {
    pub category: String,
    pub special: bool,
    pub locations: Vec<PiiLocation>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RopaRow {
    pub data_category: String,
    pub special: bool,
    pub purpose: String,
    pub storage: String,
    pub recipients: Vec<String>,
    pub retention: String,
    pub lawful_basis: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct GdprConfig {
    #[serde(default)]
    pub custom_pii_terms: Vec<String>,
    #[serde(default)]
    pub ignore_globs: Vec<String>,
    #[serde(default)]
    pub ropa_overrides: Vec<RopaRow>,
}

// --- scanning -------------------------------------------------------

fn should_scan(ext: &str) -> bool {
    matches!(ext, "prisma" | "sql" | "html" | "htm" | "jsx" | "tsx" | "vue" | "js" | "ts" | "py" | "graphql" | "gql")
}

fn tracker_to_finding(t: &Tracker) -> Finding {
    let cookies_json: Vec<serde_json::Value> = t.cookies.iter().map(|c| serde_json::json!({ "name": c.name, "expiry": c.expiry })).collect();
    Finding {
        id: String::new(),
        module: MODULE_ID.to_string(),
        rule_id: "GDPR-tracker".to_string(),
        severity: if t.consent_gated { "low".to_string() } else { "medium".to_string() },
        title: format!("{} tracker detected{}", t.name, if t.consent_gated { "" } else { " — verify consent gating" }),
        detail: String::new(),
        file: Some(t.file.clone()),
        line: Some(t.line),
        evidence: Some(format!("GDPR-tracker@{}:{}", t.line, t.domain)),
        status: String::new(),
        first_seen: String::new(),
        last_seen: String::new(),
        extra: serde_json::json!({
            "article": "Art.13",
            "context": "tracker",
            "confidence": "low",
            "tracker_name": t.name,
            "domain": t.domain,
            "sdk": t.sdk,
            "consent_gated": t.consent_gated,
            "cookies": cookies_json,
        })
        .to_string(),
    }
}

fn scan_one_file(ext: &str, abs: &str, content: &str) -> Vec<Finding> {
    let mut findings = Vec::new();
    if matches!(ext, "prisma" | "sql") {
        findings.extend(scan_schema_pii(abs, content));
    }
    if matches!(ext, "html" | "htm" | "jsx" | "tsx" | "vue") {
        findings.extend(scan_form_pii(abs, content));
    }
    if matches!(ext, "js" | "ts" | "jsx" | "tsx" | "py") {
        findings.extend(scan_model_pii(abs, content));
        findings.extend(scan_log_pii(abs, content));
        findings.extend(scan_transfer_pii(abs, content));
    }
    if matches!(ext, "js" | "jsx" | "ts" | "tsx" | "html" | "htm" | "vue") {
        findings.extend(scan_trackers(abs, content).iter().map(tracker_to_finding));
    }
    findings
}

fn matches_any_glob(rel_path: &str, globs: &[String]) -> bool {
    globs.iter().any(|g| glob::Pattern::new(g).map(|p| p.matches(rel_path)).unwrap_or(false))
}

pub fn scan(root: &Path, config: &GdprConfig) -> Result<GdprSummary, String> {
    let scan_started_at = chrono::Utc::now().to_rfc3339();
    let mut all_findings = Vec::new();
    let mut files_scanned = 0i64;
    let mut truncated = false;

    let walker = ignore::WalkBuilder::new(root).standard_filters(true).max_depth(Some(20)).build();
    for entry in walker.flatten() {
        if files_scanned as usize >= MAX_FILES {
            truncated = true;
            break;
        }
        if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
            continue;
        }
        let path = entry.path();
        let ext = path.extension().and_then(|e| e.to_str()).map(|s| s.to_ascii_lowercase()).unwrap_or_default();
        if !should_scan(&ext) {
            continue;
        }
        let rel = path.strip_prefix(root).unwrap_or(path).to_string_lossy().replace('\\', "/");
        if matches_any_glob(&rel, &config.ignore_globs) {
            continue;
        }
        let Ok(content) = std::fs::read_to_string(path) else { continue };
        let abs = path.to_string_lossy().replace('\\', "/");

        all_findings.extend(scan_one_file(&ext, &abs, &content));
        files_scanned += 1;
    }

    findings_store::upsert_batch(root, MODULE_ID, all_findings)?;
    findings_store::prune_stale(root, MODULE_ID, &scan_started_at)?;

    summarize(root, files_scanned, truncated)
}

fn extra_of(f: &Finding) -> serde_json::Value {
    serde_json::from_str(&f.extra).unwrap_or_default()
}

fn summarize(root: &Path, files_scanned: i64, truncated: bool) -> Result<GdprSummary, String> {
    let all = findings_store::query(root, &findings_store::FindingsFilter { modules: vec![MODULE_ID.to_string()], ..Default::default() })?;
    let mut by_article: HashMap<String, i64> = HashMap::new();
    let mut pii_sites = 0i64;
    let mut special_category = 0i64;
    let mut trackers = 0i64;
    let mut transfers = 0i64;

    for f in &all {
        let extra = extra_of(f);
        if let Some(article) = extra.get("article").and_then(|v| v.as_str()) {
            *by_article.entry(article.to_string()).or_insert(0) += 1;
        }
        match extra.get("context").and_then(|v| v.as_str()) {
            Some("tracker") => trackers += 1,
            Some("transfer") => transfers += 1,
            Some(_) => {
                pii_sites += 1;
                if extra.get("special").and_then(|v| v.as_bool()).unwrap_or(false) {
                    special_category += 1;
                }
            }
            None => {}
        }
    }

    Ok(GdprSummary { pii_sites, special_category, trackers, transfers, by_article, files_scanned, truncated })
}

// --- PII map / DSAR ---------------------------------------------------

pub fn pii_map(root: &Path) -> Result<Vec<PiiCategoryLocations>, String> {
    let all = findings_store::query(root, &findings_store::FindingsFilter { modules: vec![MODULE_ID.to_string()], ..Default::default() })?;
    let mut grouped: HashMap<String, (bool, Vec<PiiLocation>)> = HashMap::new();

    for f in &all {
        let extra = extra_of(f);
        let context = extra.get("context").and_then(|v| v.as_str()).unwrap_or("");
        if matches!(context, "tracker" | "transfer") {
            continue;
        }
        let Some(category) = extra.get("data_category").and_then(|v| v.as_str()) else { continue };
        let special = extra.get("special").and_then(|v| v.as_bool()).unwrap_or(false);
        let entry = grouped.entry(category.to_string()).or_insert((special, Vec::new()));
        entry.1.push(PiiLocation { file: f.file.clone().unwrap_or_default(), line: f.line.unwrap_or(0), context: context.to_string() });
    }

    let mut out: Vec<PiiCategoryLocations> = grouped.into_iter().map(|(category, (special, locations))| PiiCategoryLocations { category, special, locations }).collect();
    out.sort_by(|a, b| a.category.cmp(&b.category));
    Ok(out)
}

pub fn where_is(root: &Path, category: &str) -> Result<Vec<PiiLocation>, String> {
    let map = pii_map(root)?;
    Ok(map.into_iter().find(|c| c.category == category).map(|c| c.locations).unwrap_or_default())
}

// --- RoPA -------------------------------------------------------------

/// Auto-seeds one draft row per discovered PII category (purpose/storage/
/// retention left as "TBD" for the user to fill in) unless overrides
/// already exist in config.
pub fn ropa_get(root: &Path) -> Result<Vec<RopaRow>, String> {
    let config = config_get(root);
    if !config.ropa_overrides.is_empty() {
        return Ok(config.ropa_overrides);
    }
    let map = pii_map(root)?;
    Ok(map
        .into_iter()
        .map(|c| RopaRow { data_category: c.category, special: c.special, purpose: "TBD".to_string(), storage: "TBD".to_string(), recipients: vec![], retention: "TBD".to_string(), lawful_basis: None })
        .collect())
}

pub fn ropa_save(root: &Path, rows: Vec<RopaRow>) -> Result<(), String> {
    let mut config = config_get(root);
    config.ropa_overrides = rows;
    config_save(root, &config)
}

// --- config storage -------------------------------------------------

fn config_path(root: &Path) -> PathBuf {
    module_registry::module_data_dir_workspace(root, MODULE_ID).join("config.json")
}

pub fn config_get(root: &Path) -> GdprConfig {
    std::fs::read_to_string(config_path(root)).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

pub fn config_save(root: &Path, config: &GdprConfig) -> Result<(), String> {
    let path = config_path(root);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(config).map_err(|e| e.to_string())?;
    std::fs::write(path, json).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn scan_walks_workspace_and_persists_to_findings_store() {
        let dir = tempdir().unwrap();
        std::fs::write(dir.path().join("schema.prisma"), "model User {\n  id Int @id\n  email String\n  healthConditions String?\n}\n").unwrap();
        std::fs::write(dir.path().join("analytics.js"), "gtag('config', 'UA-XXXX');\n").unwrap();

        let summary = scan(dir.path(), &GdprConfig::default()).unwrap();
        assert!(summary.pii_sites >= 2, "expected email + health findings, got {}", summary.pii_sites);
        assert_eq!(summary.special_category, 1);
        assert_eq!(summary.trackers, 1);
        assert_eq!(summary.files_scanned, 2);
    }

    #[test]
    fn pii_map_groups_locations_by_category_excluding_trackers_and_transfers() {
        let dir = tempdir().unwrap();
        std::fs::write(dir.path().join("schema.prisma"), "model User {\n  email String\n  phone String\n}\n").unwrap();
        scan(dir.path(), &GdprConfig::default()).unwrap();

        let map = pii_map(dir.path()).unwrap();
        assert!(map.iter().any(|c| c.category == "email"));
        assert!(map.iter().any(|c| c.category == "phone"));
        assert!(map.iter().all(|c| c.category != "tracker"));
    }

    #[test]
    fn where_is_returns_locations_for_one_category() {
        let dir = tempdir().unwrap();
        std::fs::write(dir.path().join("schema.prisma"), "model User {\n  email String\n}\n").unwrap();
        scan(dir.path(), &GdprConfig::default()).unwrap();

        let locations = where_is(dir.path(), "email").unwrap();
        assert_eq!(locations.len(), 1);
        assert_eq!(locations[0].file, dir.path().join("schema.prisma").to_string_lossy().replace('\\', "/"));
    }

    #[test]
    fn ropa_auto_seeds_from_pii_map_when_no_overrides_exist() {
        let dir = tempdir().unwrap();
        std::fs::write(dir.path().join("schema.prisma"), "model User {\n  email String\n}\n").unwrap();
        scan(dir.path(), &GdprConfig::default()).unwrap();

        let rows = ropa_get(dir.path()).unwrap();
        assert!(rows.iter().any(|r| r.data_category == "email" && r.purpose == "TBD"));
    }

    #[test]
    fn ropa_save_persists_and_is_returned_verbatim_thereafter() {
        let dir = tempdir().unwrap();
        let rows = vec![RopaRow { data_category: "email".to_string(), special: false, purpose: "Account login".to_string(), storage: "Postgres (eu-west-1)".to_string(), recipients: vec!["SendGrid".to_string()], retention: "3 years".to_string(), lawful_basis: Some("Contract".to_string()) }];
        ropa_save(dir.path(), rows.clone()).unwrap();

        let loaded = ropa_get(dir.path()).unwrap();
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].purpose, "Account login");
        assert_eq!(loaded[0].lawful_basis, Some("Contract".to_string()));
    }

    #[test]
    fn config_roundtrips() {
        let dir = tempdir().unwrap();
        let custom = GdprConfig { custom_pii_terms: vec!["nachname".to_string()], ignore_globs: vec!["**/*.test.*".into()], ropa_overrides: vec![] };
        config_save(dir.path(), &custom).unwrap();
        let loaded = config_get(dir.path());
        assert_eq!(loaded.custom_pii_terms, vec!["nachname".to_string()]);
    }

    #[test]
    fn ignore_globs_skip_matching_files() {
        let dir = tempdir().unwrap();
        std::fs::write(dir.path().join("seed.prisma"), "model User {\n  email String\n}\n").unwrap();
        let config = GdprConfig { ignore_globs: vec!["seed.prisma".into()], ..GdprConfig::default() };
        let summary = scan(dir.path(), &config).unwrap();
        assert_eq!(summary.files_scanned, 0);
    }

    #[test]
    fn rescanning_after_a_fix_prunes_the_stale_finding() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("analytics.js");
        std::fs::write(&file, "gtag('config', 'UA-XXXX');\n").unwrap();
        scan(dir.path(), &GdprConfig::default()).unwrap();

        std::fs::write(&file, "console.log('no trackers here');\n").unwrap();
        scan(dir.path(), &GdprConfig::default()).unwrap();

        let open = findings_store::query(dir.path(), &findings_store::FindingsFilter { modules: vec![MODULE_ID.to_string()], statuses: vec!["open".to_string()], ..Default::default() }).unwrap();
        assert!(open.iter().all(|f| f.rule_id != "GDPR-tracker"));
    }
}
