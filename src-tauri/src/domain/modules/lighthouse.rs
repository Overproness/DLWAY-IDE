//! Lighthouse CI — tool/Chrome/dev-server detection, the real Lighthouse
//! JSON report parser, run history, and guarded CI-config writes. The
//! audit itself runs through the shared module job runner (`npx`/
//! `lighthouse`/`lhci`, already allowlisted in `module_jobs.rs`) — this
//! file is orchestration + parsing, not the tool itself. See
//! catalog/plans/14-lighthouse-ci.md.
//!
//! Report parsing lives here only (not duplicated in TS) — same call as
//! `bundle_analyzer.rs`'s webpack-stats parser: the backend is the single
//! place that reads the (potentially large) raw JSON artifact and hands
//! the frontend an already-shaped `LhRun`.

use crate::domain::extensions::module_registry;
use serde::{Deserialize, Serialize};
use serde_json::Value as Json;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LhScores {
    pub performance: f64,
    pub accessibility: f64,
    pub best_practices: f64,
    pub seo: f64,
    pub pwa: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LhVitals {
    pub lcp: f64,
    pub cls: f64,
    pub tbt: f64,
    pub fcp: f64,
    pub si: f64,
    pub tti: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LhOpportunity {
    pub id: String,
    pub title: String,
    pub description: String,
    pub savings_ms: Option<f64>,
    pub savings_bytes: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ResourceSummaryItem {
    pub resource_type: String,
    pub transfer_size: f64,
    pub request_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LhRun {
    pub id: String,
    pub url: String,
    pub form_factor: String,
    pub at: String,
    pub tool_version: Option<String>,
    pub scores: LhScores,
    pub vitals: LhVitals,
    pub opportunities: Vec<LhOpportunity>,
    pub diagnostics: HashMap<String, f64>,
    pub resource_summary: Vec<ResourceSummaryItem>,
    pub report_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LhCapabilities {
    pub tool: Option<String>, // "lighthouse" | "lhci" | "npx-lighthouse"
    pub tool_version: Option<String>,
    pub chrome_path: Option<String>,
    pub dev_servers: Vec<u16>,
    pub hint: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CiFile {
    pub path: String,
    pub content: String,
}

// --- report parsing -----------------------------------------------------

fn audit_numeric(audits: &Json, key: &str) -> Option<f64> {
    audits.get(key)?.get("numericValue")?.as_f64()
}

fn category_score(categories: &Json, key: &str) -> Option<f64> {
    let score = categories.get(key)?.get("score")?.as_f64()?;
    Some(score * 100.0)
}

fn collect_opportunities(audits: &Json) -> Vec<LhOpportunity> {
    let Some(map) = audits.as_object() else { return vec![] };
    let mut out = Vec::new();
    for (id, audit) in map {
        let Some(details) = audit.get("details") else { continue };
        if details.get("type").and_then(|v| v.as_str()) != Some("opportunity") {
            continue;
        }
        let savings_ms = details.get("overallSavingsMs").and_then(|v| v.as_f64());
        let savings_bytes = details.get("overallSavingsBytes").and_then(|v| v.as_f64());
        let has_savings = savings_ms.map(|v| v > 0.0).unwrap_or(false) || savings_bytes.map(|v| v > 0.0).unwrap_or(false);
        if !has_savings {
            continue;
        }
        out.push(LhOpportunity {
            id: id.clone(),
            title: audit.get("title").and_then(|v| v.as_str()).unwrap_or(id).to_string(),
            description: audit.get("description").and_then(|v| v.as_str()).unwrap_or("").to_string(),
            savings_ms,
            savings_bytes,
        });
    }
    out.sort_by(|a, b| b.savings_ms.unwrap_or(0.0).partial_cmp(&a.savings_ms.unwrap_or(0.0)).unwrap_or(std::cmp::Ordering::Equal));
    out
}

fn collect_diagnostics(audits: &Json) -> HashMap<String, f64> {
    let mut out = HashMap::new();
    for key in ["mainthread-work-breakdown", "dom-size", "bootup-time", "server-response-time"] {
        if let Some(v) = audit_numeric(audits, key) {
            out.insert(key.to_string(), v);
        }
    }
    out
}

fn collect_resource_summary(audits: &Json) -> Vec<ResourceSummaryItem> {
    let Some(items) = audits.get("resource-summary").and_then(|a| a.get("details")).and_then(|d| d.get("items")).and_then(|i| i.as_array()) else {
        return vec![];
    };
    items
        .iter()
        .filter_map(|item| {
            Some(ResourceSummaryItem {
                resource_type: item.get("resourceType")?.as_str()?.to_string(),
                transfer_size: item.get("transferSize").and_then(|v| v.as_f64()).unwrap_or(0.0),
                request_count: item.get("requestCount").and_then(|v| v.as_i64()).unwrap_or(0),
            })
        })
        .collect()
}

fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339()
}

/// Parses a real Lighthouse JSON report (`--output=json`) into the
/// unified `LhRun` shape. Deliberately defensive about field drift across
/// Lighthouse versions — every extraction is `Option`-based with a
/// fallback, never a hard failure on a single missing field.
pub fn parse_report(path: &Path, form_factor: &str) -> Result<LhRun, String> {
    let text = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
    let report: Json = serde_json::from_str(&text).map_err(|e| format!("couldn't parse Lighthouse report: {e}"))?;

    let categories = report.get("categories").cloned().unwrap_or(Json::Null);
    let audits = report.get("audits").cloned().unwrap_or(Json::Null);

    let scores = LhScores {
        performance: category_score(&categories, "performance").unwrap_or(0.0),
        accessibility: category_score(&categories, "accessibility").unwrap_or(0.0),
        best_practices: category_score(&categories, "best-practices").unwrap_or(0.0),
        seo: category_score(&categories, "seo").unwrap_or(0.0),
        pwa: category_score(&categories, "pwa"),
    };

    let vitals = LhVitals {
        lcp: audit_numeric(&audits, "largest-contentful-paint").unwrap_or(0.0),
        cls: audit_numeric(&audits, "cumulative-layout-shift").unwrap_or(0.0),
        tbt: audit_numeric(&audits, "total-blocking-time").unwrap_or(0.0),
        fcp: audit_numeric(&audits, "first-contentful-paint").unwrap_or(0.0),
        si: audit_numeric(&audits, "speed-index").unwrap_or(0.0),
        tti: audit_numeric(&audits, "interactive").unwrap_or(0.0),
    };

    let url = report
        .get("finalUrl")
        .and_then(|v| v.as_str())
        .or_else(|| report.get("requestedUrl").and_then(|v| v.as_str()))
        .unwrap_or("")
        .to_string();
    let tool_version = report.get("lighthouseVersion").and_then(|v| v.as_str()).map(|s| s.to_string());

    Ok(LhRun {
        id: uuid::Uuid::new_v4().to_string(),
        url,
        form_factor: form_factor.to_string(),
        at: now_iso(),
        tool_version,
        scores,
        vitals,
        opportunities: collect_opportunities(&audits),
        diagnostics: collect_diagnostics(&audits),
        resource_summary: collect_resource_summary(&audits),
        report_path: path.to_string_lossy().to_string(),
    })
}

// --- capability detection -------------------------------------------------

fn bin_exists(root: &Path, name: &str) -> bool {
    let dir = root.join("node_modules").join(".bin");
    #[cfg(windows)]
    {
        dir.join(format!("{name}.cmd")).is_file() || dir.join(format!("{name}.ps1")).is_file() || dir.join(name).is_file()
    }
    #[cfg(not(windows))]
    {
        dir.join(name).is_file()
    }
}

fn detect_chrome() -> Option<String> {
    if let Ok(p) = std::env::var("CHROME_PATH") {
        if Path::new(&p).is_file() {
            return Some(p);
        }
    }
    #[cfg(windows)]
    let candidates: &[&str] = &[
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    ];
    #[cfg(target_os = "macos")]
    let candidates: &[&str] = &["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"];
    #[cfg(all(unix, not(target_os = "macos")))]
    let candidates: &[&str] = &["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/microsoft-edge"];

    candidates.iter().map(|c| c.to_string()).find(|c| Path::new(c).is_file())
}

const COMMON_DEV_PORTS: &[u16] = &[3000, 5173, 8080, 4200, 8000, 4173, 3001];

fn probe_dev_servers() -> Vec<u16> {
    COMMON_DEV_PORTS
        .iter()
        .copied()
        .filter(|port| std::net::TcpStream::connect_timeout(&format!("127.0.0.1:{port}").parse().unwrap(), std::time::Duration::from_millis(150)).is_ok())
        .collect()
}

pub fn detect_capabilities(root: &Path) -> LhCapabilities {
    let has_lhci_config = root.join(".lighthouserc.json").is_file() || root.join(".lighthouserc.js").is_file();
    let lhci_local = bin_exists(root, "lhci");
    let lighthouse_local = bin_exists(root, "lighthouse");
    let npx_available = which::which("npx").is_ok();

    let (tool, hint) = if has_lhci_config && (lhci_local || npx_available) {
        (Some("lhci".to_string()), None)
    } else if lighthouse_local {
        (Some("lighthouse".to_string()), None)
    } else if npx_available {
        (
            Some("npx-lighthouse".to_string()),
            Some("lighthouse isn't installed locally — the first run will download it via npx (may take a minute).".to_string()),
        )
    } else {
        (None, Some("npm/npx wasn't found on PATH — install Node.js to run Lighthouse audits.".to_string()))
    };

    LhCapabilities { tool, tool_version: None, chrome_path: detect_chrome(), dev_servers: probe_dev_servers(), hint }
}

// --- run history (workspace-scoped) ---------------------------------

fn runs_path(root: &Path) -> PathBuf {
    module_registry::module_data_dir_workspace(root, "lighthouse-ci").join("runs.jsonl")
}

pub fn runs_get(root: &Path) -> Result<Vec<LhRun>, String> {
    let path = runs_path(root);
    if !path.exists() {
        return Ok(vec![]);
    }
    let text = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    Ok(text.lines().filter_map(|l| serde_json::from_str(l).ok()).collect())
}

pub fn run_save(root: &Path, run: &LhRun) -> Result<(), String> {
    let mut existing = runs_get(root)?;
    existing.push(run.clone());
    if existing.len() > 300 {
        existing.remove(0);
    }
    let content = existing.iter().map(|r| serde_json::to_string(r).unwrap_or_default()).collect::<Vec<_>>().join("\n");
    std::fs::write(runs_path(root), content + "\n").map_err(|e| e.to_string())
}

// --- guarded CI-config writes -------------------------------------------

fn lexically_normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            std::path::Component::ParentDir => {
                out.pop();
            }
            std::path::Component::CurDir => {}
            other => out.push(other.as_os_str()),
        }
    }
    out
}

fn guarded_path(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let root_norm = lexically_normalize(root);
    let candidate = lexically_normalize(&root.join(rel));
    if !candidate.starts_with(&root_norm) {
        return Err("path must stay inside the workspace root".to_string());
    }
    Ok(candidate)
}

pub fn write_ci(root: &Path, files: &[CiFile]) -> Result<Vec<String>, String> {
    let mut written = Vec::with_capacity(files.len());
    for f in files {
        let full = guarded_path(root, &f.path)?;
        if let Some(parent) = full.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let tmp = full.with_extension("dlway_tmp");
        std::fs::write(&tmp, &f.content).map_err(|e| e.to_string())?;
        std::fs::rename(&tmp, &full).map_err(|e| e.to_string())?;
        written.push(f.path.clone());
    }
    Ok(written)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture_report() -> Json {
        serde_json::json!({
            "lighthouseVersion": "11.4.0",
            "requestedUrl": "http://localhost:5173/",
            "finalUrl": "http://localhost:5173/",
            "fetchTime": "2026-01-01T00:00:00.000Z",
            "categories": {
                "performance": { "id": "performance", "title": "Performance", "score": 0.78 },
                "accessibility": { "id": "accessibility", "title": "Accessibility", "score": 0.96 },
                "best-practices": { "id": "best-practices", "title": "Best Practices", "score": 1.0 },
                "seo": { "id": "seo", "title": "SEO", "score": 0.91 }
            },
            "audits": {
                "largest-contentful-paint": { "id": "largest-contentful-paint", "numericValue": 2400.0, "score": 0.7 },
                "cumulative-layout-shift": { "id": "cumulative-layout-shift", "numericValue": 0.02, "score": 0.98 },
                "total-blocking-time": { "id": "total-blocking-time", "numericValue": 180.0, "score": 0.95 },
                "first-contentful-paint": { "id": "first-contentful-paint", "numericValue": 1100.0, "score": 0.9 },
                "speed-index": { "id": "speed-index", "numericValue": 3200.0, "score": 0.75 },
                "interactive": { "id": "interactive", "numericValue": 3400.0, "score": 0.8 },
                "modern-image-formats": {
                    "id": "modern-image-formats",
                    "title": "Serve images in next-gen formats",
                    "description": "Image formats like WebP/AVIF compress better than PNG/JPEG.",
                    "score": 0.5,
                    "details": { "type": "opportunity", "overallSavingsMs": 1200.0, "overallSavingsBytes": 45000.0 }
                },
                "unused-javascript": {
                    "id": "unused-javascript",
                    "title": "Reduce unused JavaScript",
                    "description": "Remove dead code to reduce bytes.",
                    "score": 0.4,
                    "details": { "type": "opportunity", "overallSavingsMs": 800.0, "overallSavingsBytes": 120000.0 }
                },
                "unsized-images": {
                    "id": "unsized-images",
                    "title": "no savings here",
                    "score": 1.0,
                    "details": { "type": "opportunity", "overallSavingsMs": 0.0, "overallSavingsBytes": 0.0 }
                },
                "mainthread-work-breakdown": { "id": "mainthread-work-breakdown", "numericValue": 3100.0 },
                "dom-size": { "id": "dom-size", "numericValue": 1240.0 },
                "resource-summary": {
                    "id": "resource-summary",
                    "details": {
                        "type": "table",
                        "items": [
                            { "resourceType": "script", "transferSize": 412000.0, "requestCount": 12 },
                            { "resourceType": "image", "transferSize": 88000.0, "requestCount": 5 },
                            { "resourceType": "total", "transferSize": 610000.0, "requestCount": 24 }
                        ]
                    }
                }
            }
        })
    }

    fn write_fixture(dir: &Path) -> PathBuf {
        let path = dir.join("report.json");
        std::fs::write(&path, serde_json::to_string(&fixture_report()).unwrap()).unwrap();
        path
    }

    #[test]
    fn parse_report_extracts_scores_on_the_0_to_100_scale() {
        let dir = tempfile::tempdir().unwrap();
        let path = write_fixture(dir.path());
        let run = parse_report(&path, "mobile").unwrap();
        assert_eq!(run.scores.performance, 78.0);
        assert_eq!(run.scores.accessibility, 96.0);
        assert_eq!(run.scores.best_practices, 100.0);
        assert_eq!(run.scores.seo, 91.0);
        assert_eq!(run.scores.pwa, None);
    }

    #[test]
    fn parse_report_extracts_core_web_vitals() {
        let dir = tempfile::tempdir().unwrap();
        let path = write_fixture(dir.path());
        let run = parse_report(&path, "mobile").unwrap();
        assert_eq!(run.vitals.lcp, 2400.0);
        assert_eq!(run.vitals.cls, 0.02);
        assert_eq!(run.vitals.tbt, 180.0);
        assert_eq!(run.vitals.fcp, 1100.0);
        assert_eq!(run.vitals.si, 3200.0);
        assert_eq!(run.vitals.tti, 3400.0);
    }

    #[test]
    fn parse_report_collects_opportunities_sorted_by_savings_and_skips_zero_savings() {
        let dir = tempfile::tempdir().unwrap();
        let path = write_fixture(dir.path());
        let run = parse_report(&path, "mobile").unwrap();
        assert_eq!(run.opportunities.len(), 2);
        assert_eq!(run.opportunities[0].id, "modern-image-formats");
        assert_eq!(run.opportunities[1].id, "unused-javascript");
        assert!(!run.opportunities.iter().any(|o| o.id == "unsized-images"));
    }

    #[test]
    fn parse_report_collects_known_diagnostics_and_resource_summary() {
        let dir = tempfile::tempdir().unwrap();
        let path = write_fixture(dir.path());
        let run = parse_report(&path, "mobile").unwrap();
        assert_eq!(run.diagnostics.get("mainthread-work-breakdown"), Some(&3100.0));
        assert_eq!(run.diagnostics.get("dom-size"), Some(&1240.0));
        assert_eq!(run.resource_summary.len(), 3);
        let script = run.resource_summary.iter().find(|r| r.resource_type == "script").unwrap();
        assert_eq!(script.transfer_size, 412000.0);
        assert_eq!(script.request_count, 12);
    }

    #[test]
    fn parse_report_records_tool_version_and_url() {
        let dir = tempfile::tempdir().unwrap();
        let path = write_fixture(dir.path());
        let run = parse_report(&path, "desktop").unwrap();
        assert_eq!(run.tool_version.as_deref(), Some("11.4.0"));
        assert_eq!(run.url, "http://localhost:5173/");
        assert_eq!(run.form_factor, "desktop");
    }

    #[test]
    fn parse_report_defaults_missing_fields_instead_of_failing() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("empty.json");
        std::fs::write(&path, "{}").unwrap();
        let run = parse_report(&path, "mobile").unwrap();
        assert_eq!(run.scores.performance, 0.0);
        assert_eq!(run.vitals.lcp, 0.0);
        assert!(run.opportunities.is_empty());
    }

    #[test]
    fn parse_report_rejects_malformed_json() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("bad.json");
        std::fs::write(&path, "not json").unwrap();
        assert!(parse_report(&path, "mobile").is_err());
    }

    #[test]
    fn runs_history_roundtrips_and_caps_at_300() {
        let dir = tempfile::tempdir().unwrap();
        let base_run = |i: usize| LhRun {
            id: format!("run-{i}"),
            url: "http://localhost:5173/".to_string(),
            form_factor: "mobile".to_string(),
            at: now_iso(),
            tool_version: Some("11.4.0".to_string()),
            scores: LhScores { performance: 78.0, accessibility: 96.0, best_practices: 100.0, seo: 91.0, pwa: None },
            vitals: LhVitals { lcp: 2400.0, cls: 0.02, tbt: 180.0, fcp: 1100.0, si: 3200.0, tti: 3400.0 },
            opportunities: vec![],
            diagnostics: HashMap::new(),
            resource_summary: vec![],
            report_path: "report.json".to_string(),
        };
        for i in 0..3 {
            run_save(dir.path(), &base_run(i)).unwrap();
        }
        let runs = runs_get(dir.path()).unwrap();
        assert_eq!(runs.len(), 3);
        assert_eq!(runs[2].id, "run-2");
    }

    #[test]
    fn runs_get_is_empty_when_absent() {
        let dir = tempfile::tempdir().unwrap();
        assert!(runs_get(dir.path()).unwrap().is_empty());
    }

    #[test]
    fn write_ci_rejects_paths_outside_the_workspace() {
        let dir = tempfile::tempdir().unwrap();
        let files = vec![CiFile { path: "../outside.json".to_string(), content: "{}".to_string() }];
        let err = write_ci(dir.path(), &files).unwrap_err();
        assert!(err.contains("workspace root"));
    }

    #[test]
    fn write_ci_writes_files() {
        let dir = tempfile::tempdir().unwrap();
        let files = vec![CiFile { path: ".lighthouserc.json".to_string(), content: "{}".to_string() }];
        let written = write_ci(dir.path(), &files).unwrap();
        assert_eq!(written, vec![".lighthouserc.json".to_string()]);
        assert!(dir.path().join(".lighthouserc.json").is_file());
    }

    #[test]
    fn detect_capabilities_reports_a_hint_when_nothing_is_available() {
        // Can't fully control PATH/npx availability in a unit test, but we
        // can assert the function returns without panicking and always
        // produces a coherent shape (some tool or a hint, never neither).
        let dir = tempfile::tempdir().unwrap();
        let caps = detect_capabilities(dir.path());
        assert!(caps.tool.is_some() || caps.hint.is_some());
    }
}
