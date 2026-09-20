//! Docs Hub — documentation health dashboard composing plans 03–07 (Track
//! B). Reads each sibling module's domain functions directly (no IPC round
//! trips) and produces one score with linked, actionable deductions.
//! Install-state gating (should a tile even be shown) is a frontend
//! concern — this module always computes honestly from whatever data
//! exists on disk.

use crate::domain::modules::api_docs;
use crate::domain::modules::code_docs;
use crate::domain::modules::knowledge_base;
use crate::domain::modules::onboarding;
use crate::domain::modules::runbooks;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AreaStatus {
    pub ok: bool,
    pub headline: String,
    pub details: Vec<String>,
    pub metric: Option<f64>,
    pub applicable: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Deduction {
    pub points: f64,
    pub reason: String,
    pub area: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DocsHubReport {
    pub score: f64,
    pub partial: bool,
    pub deductions: Vec<Deduction>,
    pub areas: HashMap<String, AreaStatus>,
    pub generated_at: String,
}

fn na(headline: &str) -> AreaStatus {
    AreaStatus { ok: false, headline: headline.to_string(), details: vec![], metric: None, applicable: false }
}

fn area_api(root: &Path) -> (AreaStatus, Vec<Deduction>) {
    let candidates = api_docs::detect(root);
    if candidates.is_empty() {
        return (na("No OpenAPI/Swagger spec found"), vec![]);
    }
    let first = &candidates[0];
    let model = match api_docs::parse_file(root, &first.path) {
        Ok(m) => m,
        Err(e) => return (AreaStatus { ok: false, headline: format!("unavailable: {e}"), details: vec![], metric: None, applicable: true }, vec![]),
    };
    let error_count = model.problems.iter().filter(|p| p.severity == "error").count();
    let status = AreaStatus {
        ok: error_count == 0,
        headline: format!("{} spec(s) · {} lint issue(s)", candidates.len(), model.problems.len()),
        details: model.problems.iter().take(5).map(|p| p.message.clone()).collect(),
        metric: Some(error_count as f64),
        applicable: true,
    };
    let points = (error_count as f64 * 2.0).min(10.0);
    let deductions = if points > 0.0 {
        vec![Deduction { points, reason: format!("{error_count} OpenAPI lint error(s)"), area: "api".to_string() }]
    } else {
        vec![]
    };
    (status, deductions)
}

fn area_code(root: &Path) -> (AreaStatus, Vec<Deduction>) {
    let runners = code_docs::detect(root);
    if runners.is_empty() {
        return (na("No code-doc toolchain detected"), vec![]);
    }
    let coverage = code_docs::coverage(root);
    let (total, documented): (u32, u32) = coverage.iter().fold((0, 0), |(t, d), c| (t + c.total, d + c.documented));
    let pct = if total == 0 { None } else { Some((documented as f64 / total as f64) * 100.0) };
    let ready: Vec<String> = runners.iter().filter(|r| r.tool_available).map(|r| r.id.clone()).collect();
    let status = AreaStatus {
        ok: pct.map(|p| p >= 70.0).unwrap_or(true),
        headline: format!("{} ready · coverage {}", ready.join(", "), pct.map(|p| format!("{p:.0}%")).unwrap_or_else(|| "n/a".to_string())),
        details: vec![],
        metric: pct,
        applicable: true,
    };
    let deductions = match pct {
        Some(p) if p < 70.0 => {
            let points = (20.0 * (70.0 - p) / 70.0).min(20.0);
            vec![Deduction { points, reason: format!("doc coverage {p:.0}% (< 70%)"), area: "code".to_string() }]
        }
        _ => vec![],
    };
    (status, deductions)
}

fn area_runbooks(root: &Path) -> (AreaStatus, Vec<Deduction>) {
    let runbooks = match runbooks::list(root) {
        Ok(r) => r,
        Err(e) => return (AreaStatus { ok: false, headline: format!("unavailable: {e}"), details: vec![], metric: None, applicable: true }, vec![]),
    };
    if runbooks.is_empty() {
        let status = AreaStatus { ok: false, headline: "No runbooks yet".to_string(), details: vec![], metric: Some(0.0), applicable: true };
        return (status, vec![Deduction { points: 10.0, reason: "no runbooks exist".to_string(), area: "runbooks".to_string() }]);
    }
    let warning_count: usize = runbooks.iter().map(|r| r.problems.iter().filter(|p| p.severity == "warning").count()).sum();
    let status = AreaStatus {
        ok: warning_count == 0,
        headline: format!("{} runbook(s) · {} warning(s)", runbooks.len(), warning_count),
        details: vec![],
        metric: Some(warning_count as f64),
        applicable: true,
    };
    let points = (warning_count as f64 * 2.0).min(10.0);
    let deductions = if points > 0.0 {
        vec![Deduction { points, reason: format!("{warning_count} runbook lint warning(s)"), area: "runbooks".to_string() }]
    } else {
        vec![]
    };
    (status, deductions)
}

fn area_onboarding(root: &Path) -> (AreaStatus, Vec<Deduction>) {
    let saved = onboarding::model_get(root).ok().flatten();
    let Some(saved) = saved else {
        let status = AreaStatus { ok: false, headline: "Not yet analyzed".to_string(), details: vec![], metric: None, applicable: true };
        return (status, vec![Deduction { points: 15.0, reason: "onboarding docs never generated".to_string(), area: "onboarding".to_string() }]);
    };
    let fresh = onboarding::analyze(root);
    let stale_count = fresh
        .sections
        .iter()
        .filter(|s| saved.sections.iter().find(|p| p.id == s.id).map(|p| p.input_hash != s.input_hash).unwrap_or(true))
        .count();
    let status = AreaStatus {
        ok: stale_count == 0,
        headline: format!("{stale_count} section(s) stale"),
        details: vec![],
        metric: Some(stale_count as f64),
        applicable: true,
    };
    let deductions = if stale_count > 0 {
        vec![Deduction { points: 8.0, reason: format!("{stale_count} onboarding section(s) stale"), area: "onboarding".to_string() }]
    } else {
        vec![]
    };
    (status, deductions)
}

fn area_wiki(root: &Path) -> (AreaStatus, Vec<Deduction>) {
    let cfg = knowledge_base::read_config(root);
    let index = match knowledge_base::build_index(root, &cfg) {
        Ok(i) => i,
        Err(e) => return (AreaStatus { ok: false, headline: format!("unavailable: {e}"), details: vec![], metric: None, applicable: true }, vec![]),
    };
    if index.pages.is_empty() {
        return (na("No wiki pages yet"), vec![]);
    }
    let linked_targets: std::collections::HashSet<&str> = index.pages.iter().flat_map(|p| p.links_out.iter().map(|s| s.as_str())).collect();
    let orphans = index.pages.iter().filter(|p| !linked_targets.contains(p.path.as_str())).count();
    let status = AreaStatus {
        ok: orphans == 0,
        headline: format!("{} page(s) · {} orphan(s)", index.pages.len(), orphans),
        details: vec![],
        metric: Some(orphans as f64),
        applicable: true,
    };
    let points = (orphans as f64).min(5.0);
    let deductions = if points > 0.0 {
        vec![Deduction { points, reason: format!("{orphans} wiki page(s) with no inbound links"), area: "wiki".to_string() }]
    } else {
        vec![]
    };
    (status, deductions)
}

fn find_date_like_line(text: &str, max_lines: usize) -> Option<String> {
    let date_re_years = ["2020", "2021", "2022", "2023", "2024", "2025", "2026", "2027"];
    text.lines().take(max_lines).find(|l| date_re_years.iter().any(|y| l.contains(y))).map(|s| s.trim().to_string())
}

fn area_basics(root: &Path) -> (AreaStatus, Vec<Deduction>) {
    let mut details = Vec::new();
    let mut deductions = Vec::new();

    let readme = std::fs::read_to_string(root.join("README.md"));
    let readme_ok = match &readme {
        Ok(text) => {
            let lines = text.lines().count();
            details.push(format!("README.md: {lines} lines"));
            if lines < 30 {
                deductions.push(Deduction { points: 8.0, reason: "README.md is very short (< 30 lines)".to_string(), area: "basics".to_string() });
                false
            } else {
                true
            }
        }
        Err(_) => {
            details.push("README.md missing".to_string());
            deductions.push(Deduction { points: 20.0, reason: "no README.md".to_string(), area: "basics".to_string() });
            false
        }
    };

    let changelog = std::fs::read_to_string(root.join("CHANGELOG.md"));
    match &changelog {
        Ok(text) => {
            if find_date_like_line(text, 40).is_some() {
                details.push("CHANGELOG.md: has recent-looking entries".to_string());
            } else {
                details.push("CHANGELOG.md: no recognizable date in the first 40 lines".to_string());
                deductions.push(Deduction { points: 5.0, reason: "CHANGELOG.md looks stale".to_string(), area: "basics".to_string() });
            }
        }
        Err(_) => details.push("CHANGELOG.md not present (not scored)".to_string()),
    }

    let has_license = root.join("LICENSE").exists() || root.join("LICENSE.txt").exists() || root.join("LICENSE.md").exists();
    details.push(format!("LICENSE: {}", if has_license { "present" } else { "not found (info only)" }));

    let status = AreaStatus { ok: readme_ok, headline: format!("README {}", if readme_ok { "OK" } else { "needs attention" }), details, metric: None, applicable: true };
    (status, deductions)
}

pub fn report(root: &Path) -> DocsHubReport {
    let mut areas = HashMap::new();
    let mut all_deductions = Vec::new();
    let mut applicable_max = 0.0f64;
    let mut partial = false;

    let entries: Vec<(&str, f64, (AreaStatus, Vec<Deduction>))> = vec![
        ("api", 10.0, area_api(root)),
        ("code", 20.0, area_code(root)),
        ("runbooks", 10.0, area_runbooks(root)),
        ("onboarding", 15.0, area_onboarding(root)),
        ("wiki", 5.0, area_wiki(root)),
        ("basics", 33.0, area_basics(root)),
    ];

    for (name, max_weight, (status, deductions)) in entries {
        if status.applicable {
            applicable_max += max_weight;
            all_deductions.extend(deductions);
        } else {
            partial = true;
        }
        areas.insert(name.to_string(), status);
    }

    let total_deducted: f64 = all_deductions.iter().map(|d| d.points).sum();
    let score = if applicable_max <= 0.0 {
        100.0
    } else {
        (100.0 - (total_deducted * 100.0 / applicable_max)).clamp(0.0, 100.0)
    };

    DocsHubReport { score, partial, deductions: all_deductions, areas, generated_at: chrono::Utc::now().to_rfc3339() }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn empty_repo_scores_low_but_partial_and_never_crashes() {
        let dir = tempdir().unwrap();
        let report = report(dir.path());
        assert!(report.partial);
        assert!(report.score <= 100.0);
        assert!(report.areas.contains_key("basics"));
    }

    #[test]
    fn missing_readme_deducts_and_is_reported() {
        let dir = tempdir().unwrap();
        let (status, deductions) = area_basics(dir.path());
        assert!(!status.ok);
        assert!(deductions.iter().any(|d| d.reason.contains("no README")));
    }

    #[test]
    fn healthy_readme_scores_full_marks_for_basics_readme_check() {
        let dir = tempdir().unwrap();
        let long_readme = "# Title\n\n".to_string() + &"Some content line.\n".repeat(40);
        std::fs::write(dir.path().join("README.md"), long_readme).unwrap();
        let (status, deductions) = area_basics(dir.path());
        assert!(status.ok);
        assert!(!deductions.iter().any(|d| d.area == "basics" && d.reason.contains("README")));
    }

    #[test]
    fn short_readme_is_flagged_but_not_as_severely_as_missing() {
        let dir = tempdir().unwrap();
        std::fs::write(dir.path().join("README.md"), "# Title\n\nShort.\n").unwrap();
        let (_, deductions) = area_basics(dir.path());
        let d = deductions.iter().find(|d| d.reason.contains("short")).unwrap();
        assert_eq!(d.points, 8.0);
    }

    #[test]
    fn stale_changelog_without_recognizable_date_is_flagged() {
        let dir = tempdir().unwrap();
        std::fs::write(dir.path().join("README.md"), "x\n".repeat(40)).unwrap();
        std::fs::write(dir.path().join("CHANGELOG.md"), "no dates here at all\njust text\n").unwrap();
        let (_, deductions) = area_basics(dir.path());
        assert!(deductions.iter().any(|d| d.reason.contains("stale")));
    }

    #[test]
    fn no_runbooks_deducts_ten_points() {
        let dir = tempdir().unwrap();
        let (status, deductions) = area_runbooks(dir.path());
        assert!(!status.ok);
        assert_eq!(deductions[0].points, 10.0);
    }

    #[test]
    fn no_spec_found_is_marked_not_applicable_not_penalized() {
        let dir = tempdir().unwrap();
        let (status, deductions) = area_api(dir.path());
        assert!(!status.applicable);
        assert!(deductions.is_empty());
    }

    #[test]
    fn score_rescales_by_applicable_weight_when_some_areas_are_na() {
        // A repo with nothing at all: api (spec-less) and wiki (page-less) are
        // genuinely not applicable (weights 10+5 excluded from the pool).
        // runbooks/onboarding/basics ARE applicable even when empty — "zero
        // runbooks" and "never analyzed" are real, actionable gaps, not N/A —
        // so the applicable pool is 10+15+33 = 58, and all three deduct:
        // no runbooks (10) + onboarding never analyzed (15) + no README (20) = 45.
        let dir = tempdir().unwrap();
        let report = report(dir.path());
        assert!(report.partial, "api and wiki should be marked not-applicable");
        let applicable_max: f64 = 10.0 + 15.0 + 33.0;
        let total_deducted: f64 = 10.0 + 15.0 + 20.0;
        let expected: f64 = (100.0 - (total_deducted * 100.0 / applicable_max)).clamp(0.0, 100.0);
        assert!((report.score - expected).abs() < 0.01, "score {} expected {}", report.score, expected);
    }

    #[test]
    fn onboarding_never_analyzed_deducts_fifteen() {
        let dir = tempdir().unwrap();
        let (status, deductions) = area_onboarding(dir.path());
        assert!(!status.ok);
        assert_eq!(deductions[0].points, 15.0);
    }

    #[test]
    fn wiki_with_no_orphans_has_zero_deductions() {
        let dir = tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("docs/wiki")).unwrap();
        std::fs::write(dir.path().join("docs/wiki/a.md"), "# A\n\nSee [[B]].\n").unwrap();
        std::fs::write(dir.path().join("docs/wiki/b.md"), "# B\n\nSee [[A]].\n").unwrap();
        let (status, deductions) = area_wiki(dir.path());
        assert!(status.ok);
        assert!(deductions.is_empty());
    }
}
