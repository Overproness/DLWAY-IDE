//! OWASP Top 10 Checker — a native SAST-lite + secrets engine mapping
//! findings to the OWASP Top 10 (2021) categories, feeding the shared
//! findings store. See catalog/plans/17-owasp-top10.md.
//!
//! This is a defensive tool: every rule detects a weakness in the user's
//! own codebase so it can be fixed — nothing here generates exploits, and
//! secrets are masked before they're ever stored or returned to the UI.
//!
//! Confidence/rule-disable filtering is deliberately a *frontend* display
//! concern, not a scan-time suppression: the shared findings store's
//! `upsert_batch` intentionally preserves triage status across rescans
//! (confirmed by findings_store.rs's own tests), so a finding that stops
//! being emitted gets marked "fixed" by `prune_stale` and does NOT flip
//! back to "open" if the same rule fires again later. Suppressing findings
//! at scan time based on a config toggle would trip that exact hazard the
//! moment the toggle changes back — so `scan()` always emits everything
//! every applicable rule finds; only `ignore_globs` (skipping a file
//! entirely, no different from deleting it) is applied at scan time.

use crate::domain::extensions::module_registry;
use crate::domain::modules::owasp_sast::{
    run_text_rules, scan_dockerfile, scan_env_file_committed, scan_plaintext_password_compare, scan_unpinned_ci_actions, scan_yaml_unsafe_load,
};
use crate::domain::modules::owasp_secrets::scan_secrets;
use crate::findings_store::{self, Finding};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

pub const MODULE_ID: &str = "owasp-top10";

const MAX_FILES: usize = 5000;
const CODE_EXTENSIONS: &[&str] = &["js", "jsx", "ts", "tsx", "py", "rs", "vue", "yml", "yaml", "json", "sh", "bash", "md"];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OwaspScanSummary {
    pub total: i64,
    pub by_category: HashMap<String, i64>,
    pub by_severity: HashMap<String, i64>,
    pub secrets: i64,
    pub files_scanned: i64,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OwaspConfig {
    pub min_confidence: String,
    #[serde(default)]
    pub ignore_globs: Vec<String>,
    #[serde(default)]
    pub disabled_rules: Vec<String>,
    /// sha256 hex digests of secret values the user has explicitly
    /// allowlisted — never the secret values themselves.
    #[serde(default)]
    pub allowlist: Vec<String>,
}

impl Default for OwaspConfig {
    fn default() -> Self {
        OwaspConfig { min_confidence: "medium".to_string(), ignore_globs: vec![], disabled_rules: vec![], allowlist: vec![] }
    }
}

// --- incremental mtime cache --------------------------------------------

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct ScanCache {
    files: HashMap<String, CachedFileEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CachedFileEntry {
    mtime: i64,
    findings: Vec<CachedFinding>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CachedFinding {
    rule_id: String,
    severity: String,
    title: String,
    detail: String,
    line: Option<i64>,
    evidence: Option<String>,
    extra: String,
}

impl CachedFinding {
    fn from_finding(f: &Finding) -> Self {
        CachedFinding { rule_id: f.rule_id.clone(), severity: f.severity.clone(), title: f.title.clone(), detail: f.detail.clone(), line: f.line, evidence: f.evidence.clone(), extra: f.extra.clone() }
    }

    fn to_finding(&self, file: &str) -> Finding {
        Finding {
            id: String::new(),
            module: MODULE_ID.to_string(),
            rule_id: self.rule_id.clone(),
            severity: self.severity.clone(),
            title: self.title.clone(),
            detail: self.detail.clone(),
            file: Some(file.to_string()),
            line: self.line,
            evidence: self.evidence.clone(),
            status: String::new(),
            first_seen: String::new(),
            last_seen: String::new(),
            extra: self.extra.clone(),
        }
    }
}

fn cache_path(root: &Path) -> PathBuf {
    module_registry::module_data_dir_workspace(root, MODULE_ID).join("scan-cache.json")
}

fn load_cache(root: &Path) -> ScanCache {
    std::fs::read_to_string(cache_path(root)).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

fn save_cache(root: &Path, cache: &ScanCache) -> Result<(), String> {
    let path = cache_path(root);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string(cache).map_err(|e| e.to_string())?;
    std::fs::write(path, json).map_err(|e| e.to_string())
}

/// Nanosecond-resolution mtime key — second-level resolution is too coarse
/// (two writes to the same file within one wall-clock second, entirely
/// plausible for a quick edit-and-rescan, would otherwise be
/// indistinguishable and the cache would wrongly serve stale findings).
fn file_mtime_unix(path: &Path) -> i64 {
    std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_nanos() as i64)
        .unwrap_or(0)
}

// --- per-file dispatch ---------------------------------------------------

fn should_scan(path: &Path) -> bool {
    let ext = path.extension().and_then(|e| e.to_str()).map(|s| s.to_ascii_lowercase());
    if let Some(ext) = &ext {
        if CODE_EXTENSIONS.contains(&ext.as_str()) {
            return true;
        }
    }
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("").to_ascii_lowercase();
    name.starts_with("dockerfile") || name.starts_with(".env")
}

fn matches_any_glob(rel_path: &str, globs: &[String]) -> bool {
    globs.iter().any(|g| glob::Pattern::new(g).map(|p| p.matches(rel_path)).unwrap_or(false))
}

fn scan_one_file(path: &Path, abs: &str, content: &str, allowlist_hashes: &HashSet<String>) -> Vec<Finding> {
    let mut findings = Vec::new();
    let filename = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    let normalized = abs.replace('\\', "/");

    if filename.to_ascii_lowercase().starts_with("dockerfile") {
        findings.extend(scan_dockerfile(abs, content));
    }
    if let Some(f) = scan_env_file_committed(abs, filename) {
        findings.push(f);
    }

    findings.extend(run_text_rules(abs, &ext, content));

    if matches!(ext.as_str(), "js" | "jsx" | "ts" | "tsx" | "py") {
        findings.extend(scan_plaintext_password_compare(abs, content));
    }
    if ext == "py" {
        findings.extend(scan_yaml_unsafe_load(abs, content));
    }
    if matches!(ext.as_str(), "yml" | "yaml") && normalized.contains(".github/workflows/") {
        findings.extend(scan_unpinned_ci_actions(abs, content));
    }

    findings.extend(scan_secrets(abs, content, allowlist_hashes));
    findings
}

fn walk_and_scan(root: &Path, config: &OwaspConfig, secrets_only: bool) -> Result<(Vec<Finding>, i64, bool), String> {
    let mut cache = load_cache(root);
    let allowlist_hashes: HashSet<String> = config.allowlist.iter().cloned().collect();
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
        if !should_scan(path) {
            continue;
        }
        let rel = path.strip_prefix(root).unwrap_or(path).to_string_lossy().replace('\\', "/");
        if matches_any_glob(&rel, &config.ignore_globs) {
            continue;
        }

        let abs = path.to_string_lossy().replace('\\', "/");
        let Ok(content) = std::fs::read_to_string(path) else { continue };

        let file_findings = if secrets_only {
            scan_secrets(&abs, &content, &allowlist_hashes)
        } else {
            let mtime = file_mtime_unix(path);
            if let Some(cached) = cache.files.get(&abs) {
                if cached.mtime == mtime {
                    cached.findings.iter().map(|c| c.to_finding(&abs)).collect::<Vec<_>>()
                } else {
                    let fresh = scan_one_file(path, &abs, &content, &allowlist_hashes);
                    cache.files.insert(abs.clone(), CachedFileEntry { mtime, findings: fresh.iter().map(CachedFinding::from_finding).collect() });
                    fresh
                }
            } else {
                let fresh = scan_one_file(path, &abs, &content, &allowlist_hashes);
                cache.files.insert(abs.clone(), CachedFileEntry { mtime, findings: fresh.iter().map(CachedFinding::from_finding).collect() });
                fresh
            }
        };

        all_findings.extend(file_findings);
        files_scanned += 1;
    }

    if !secrets_only {
        save_cache(root, &cache)?;
    }

    Ok((all_findings, files_scanned, truncated))
}

fn summarize(root: &Path) -> Result<OwaspScanSummary, String> {
    let all = findings_store::query(root, &findings_store::FindingsFilter { modules: vec![MODULE_ID.to_string()], ..Default::default() })?;
    let mut by_category: HashMap<String, i64> = HashMap::new();
    let mut by_severity: HashMap<String, i64> = HashMap::new();
    let mut secrets = 0i64;
    for f in &all {
        *by_severity.entry(f.severity.clone()).or_insert(0) += 1;
        let extra: serde_json::Value = serde_json::from_str(&f.extra).unwrap_or_default();
        if let Some(cat) = extra.get("owasp_category").and_then(|v| v.as_str()) {
            *by_category.entry(cat.to_string()).or_insert(0) += 1;
        }
        if extra.get("engine").and_then(|v| v.as_str()) == Some("secret") {
            secrets += 1;
        }
    }
    Ok(OwaspScanSummary { total: all.len() as i64, by_category, by_severity, secrets, files_scanned: 0, truncated: false })
}

pub fn scan(root: &Path, config: &OwaspConfig) -> Result<OwaspScanSummary, String> {
    let scan_started_at = chrono::Utc::now().to_rfc3339();
    let (findings, files_scanned, truncated) = walk_and_scan(root, config, false)?;

    findings_store::upsert_batch(root, MODULE_ID, findings)?;
    findings_store::prune_stale(root, MODULE_ID, &scan_started_at)?;

    let mut summary = summarize(root)?;
    summary.files_scanned = files_scanned;
    summary.truncated = truncated;
    Ok(summary)
}

/// Fast secrets-only pass. Deliberately does NOT call `prune_stale` — a
/// partial scan isn't authoritative over the SAST/config findings from the
/// last full scan, so it must not be able to mark them "fixed".
pub fn secrets_only(root: &Path, config: &OwaspConfig) -> Result<i64, String> {
    let (findings, _, _) = walk_and_scan(root, config, true)?;
    let count = findings.len() as i64;
    findings_store::upsert_batch(root, MODULE_ID, findings)?;
    Ok(count)
}

pub fn a06_available() -> bool {
    module_registry::is_installed("dependency-check-sca")
}

pub struct SuppressTarget {
    pub finding_id: Option<String>,
    pub secret_hash: Option<String>,
}

pub fn suppress(root: &Path, target: SuppressTarget) -> Result<(), String> {
    if let Some(id) = target.finding_id {
        findings_store::set_status(root, &[id], "false_positive")?;
    }
    if let Some(hash) = target.secret_hash {
        let mut config = config_get(root);
        if !config.allowlist.contains(&hash) {
            config.allowlist.push(hash);
            config_save(root, &config)?;
        }
    }
    Ok(())
}

// --- config storage -------------------------------------------------

fn config_path(root: &Path) -> PathBuf {
    module_registry::module_data_dir_workspace(root, MODULE_ID).join("config.json")
}

pub fn config_get(root: &Path) -> OwaspConfig {
    std::fs::read_to_string(config_path(root)).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

pub fn config_save(root: &Path, config: &OwaspConfig) -> Result<(), String> {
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
    fn config_roundtrips_and_defaults_to_medium_confidence() {
        let dir = tempdir().unwrap();
        let default = config_get(dir.path());
        assert_eq!(default.min_confidence, "medium");

        let custom = OwaspConfig { min_confidence: "low".to_string(), ignore_globs: vec!["**/*.test.*".into()], disabled_rules: vec![], allowlist: vec!["abc123".into()] };
        config_save(dir.path(), &custom).unwrap();
        let loaded = config_get(dir.path());
        assert_eq!(loaded.min_confidence, "low");
        assert_eq!(loaded.allowlist, vec!["abc123".to_string()]);
    }

    #[test]
    fn scan_walks_workspace_and_persists_to_findings_store() {
        let dir = tempdir().unwrap();
        std::fs::write(dir.path().join("app.js"), "eval(userInput);\nconst key = \"AKIAABCDEFGHIJKLMNOP\";\n").unwrap();

        let summary = scan(dir.path(), &OwaspConfig::default()).unwrap();
        assert!(summary.total >= 2, "expected at least eval + secret findings, got {}", summary.total);
        assert!(summary.secrets >= 1);
        assert_eq!(summary.files_scanned, 1);
        assert!(summary.by_category.contains_key("A03"));
    }

    #[test]
    fn rescanning_an_unchanged_file_reuses_the_mtime_cache() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("app.js");
        std::fs::write(&file, "eval(userInput);\n").unwrap();

        let first = scan(dir.path(), &OwaspConfig::default()).unwrap();
        let second = scan(dir.path(), &OwaspConfig::default()).unwrap();
        assert_eq!(first.total, second.total);

        let cache = load_cache(dir.path());
        assert_eq!(cache.files.len(), 1);
    }

    #[test]
    fn rescanning_after_a_fix_prunes_the_stale_finding() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("app.js");
        std::fs::write(&file, "eval(userInput);\n").unwrap();
        scan(dir.path(), &OwaspConfig::default()).unwrap();

        std::fs::write(&file, "JSON.parse(userInput);\n").unwrap();
        scan(dir.path(), &OwaspConfig::default()).unwrap();

        let open = findings_store::query(
            dir.path(),
            &findings_store::FindingsFilter { modules: vec![MODULE_ID.to_string()], statuses: vec!["open".to_string()], ..Default::default() },
        )
        .unwrap();
        assert!(open.iter().all(|f| f.rule_id != "A03-eval"), "eval finding should no longer be open after the fix");
    }

    #[test]
    fn ignore_globs_skip_matching_files() {
        let dir = tempdir().unwrap();
        std::fs::write(dir.path().join("app.test.js"), "eval(userInput);\n").unwrap();

        let config = OwaspConfig { ignore_globs: vec!["*.test.js".into()], ..OwaspConfig::default() };
        let summary = scan(dir.path(), &config).unwrap();
        assert_eq!(summary.total, 0);
        assert_eq!(summary.files_scanned, 0);
    }

    #[test]
    fn secrets_only_scan_does_not_prune_sast_findings() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("app.js");
        std::fs::write(&file, "eval(userInput);\n").unwrap();
        scan(dir.path(), &OwaspConfig::default()).unwrap();

        // Fix the eval but only run the secrets fast path — the eval
        // finding must NOT be pruned, since a partial scan can't be
        // authoritative for rule categories it didn't look at.
        std::fs::write(&file, "JSON.parse(userInput);\n").unwrap();
        secrets_only(dir.path(), &OwaspConfig::default()).unwrap();

        let all = findings_store::query(dir.path(), &findings_store::FindingsFilter { modules: vec![MODULE_ID.to_string()], ..Default::default() }).unwrap();
        assert!(all.iter().any(|f| f.rule_id == "A03-eval" && f.status == "open"));
    }

    #[test]
    fn suppress_by_finding_id_marks_false_positive() {
        let dir = tempdir().unwrap();
        std::fs::write(dir.path().join("app.js"), "eval(userInput);\n").unwrap();
        scan(dir.path(), &OwaspConfig::default()).unwrap();

        let found = findings_store::query(dir.path(), &findings_store::FindingsFilter { modules: vec![MODULE_ID.to_string()], ..Default::default() }).unwrap();
        let id = found[0].id.clone();
        suppress(dir.path(), SuppressTarget { finding_id: Some(id.clone()), secret_hash: None }).unwrap();

        let after = findings_store::query(dir.path(), &findings_store::FindingsFilter { modules: vec![MODULE_ID.to_string()], ..Default::default() }).unwrap();
        assert_eq!(after.iter().find(|f| f.id == id).unwrap().status, "false_positive");
    }

    #[test]
    fn suppress_by_secret_hash_adds_to_allowlist() {
        let dir = tempdir().unwrap();
        suppress(dir.path(), SuppressTarget { finding_id: None, secret_hash: Some("deadbeef".to_string()) }).unwrap();
        let config = config_get(dir.path());
        assert!(config.allowlist.contains(&"deadbeef".to_string()));
    }

    #[test]
    fn a06_available_reflects_dependency_check_install_state() {
        // Not installed in a fresh test environment.
        assert!(!a06_available());
    }
}
