//! NIST Compliance Tool — maps the workspace's security posture to NIST
//! CSF 2.0 and SP 800-53 Rev.5 by aggregating evidence from the other
//! compliance modules' findings (via a rule-id → control mapping table)
//! plus a handful of native repo-hygiene checks. See
//! catalog/plans/20-nist-compliance.md.
//!
//! This is a **mapper/aggregator**, not a detector: it runs no scans of
//! its own over source code (aside from the hygiene checks) — it reads
//! whatever the other modules have already written to the shared findings
//! store. "not-assessed" is the honest default when no evidence exists yet
//! (no zero-washing): a control only becomes "implemented" from a passing
//! hygiene signal or the explicit absence of open findings where a scanner
//! has actually run.

use crate::domain::extensions::module_registry;
use crate::domain::modules::nist_data::{
    control_800_53_by_id, csf_subcategories_for_control, source_modules_for_control, CsfSubcategoryDef, Control80053, CONTROLS_800_53, CSF_FUNCTIONS, CSF_SUBCATEGORIES, RULE_MAPPINGS,
};
use crate::domain::modules::nist_hygiene;
use crate::findings_store::{self, FindingsFilter};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

pub const MODULE_ID: &str = "nist-compliance";
pub const VALID_BASELINES: &[&str] = &["low", "moderate", "high"];
pub const VALID_FRAMEWORKS: &[&str] = &["csf", "800-53"];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CsfSubcategoryView {
    pub id: String,
    pub function: String,
    pub category: String,
    pub title: String,
    pub controls_800_53: Vec<String>,
    pub state: String,
    pub finding_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Control80053View {
    pub id: String,
    pub family: String,
    pub title: String,
    pub baseline: Vec<String>,
    pub csf_subcategories: Vec<String>,
    pub state: String,
    pub finding_ids: Vec<String>,
    pub source_modules: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GroupCoverage {
    pub pct: f64,
    pub total: i64,
    pub met: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NistCoverage {
    pub framework: String,
    pub baseline: String,
    pub overall: f64,
    pub by_group: HashMap<String, GroupCoverage>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NistAssessment {
    pub coverage: NistCoverage,
    pub csf: Vec<CsfSubcategoryView>,
    pub nist: Vec<Control80053View>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PoamRow {
    pub control_id: String,
    pub weakness: String,
    pub remediation: String,
    #[serde(default)]
    pub owner: Option<String>,
    #[serde(default)]
    pub due: Option<String>,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReportModel {
    pub framework: String,
    pub baseline: String,
    pub generated_at: String,
    pub overall_pct: f64,
    pub gaps: Vec<Control80053View>,
    pub poam: Vec<PoamRow>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NistProfile {
    pub framework: String,
    pub baseline: String,
}

impl Default for NistProfile {
    fn default() -> Self {
        NistProfile { framework: "csf".to_string(), baseline: "moderate".to_string() }
    }
}

fn derive_state(has_high_severity_open: bool, has_any_open: bool, hygiene: Option<bool>) -> &'static str {
    match hygiene {
        Some(true) if !has_any_open => "implemented",
        Some(true) => "partial",
        Some(false) => "gap",
        None => {
            if has_high_severity_open {
                "gap"
            } else if has_any_open {
                "partial"
            } else {
                "not-assessed"
            }
        }
    }
}

struct EvidenceIndex {
    /// 800-53 control id -> (finding ids, any high/critical severity, any at all)
    by_control: HashMap<&'static str, (Vec<String>, bool, bool)>,
}

fn build_evidence_index(root: &Path) -> Result<EvidenceIndex, String> {
    let all = findings_store::query(root, &FindingsFilter::default())?;
    let mut by_control: HashMap<&'static str, (Vec<String>, bool, bool)> = HashMap::new();

    for f in &all {
        if f.status == "false_positive" || f.status == "fixed" {
            continue;
        }
        for mapping in RULE_MAPPINGS {
            if !f.rule_id.starts_with(mapping.rule_prefix) {
                continue;
            }
            for &control_id in mapping.controls {
                let entry = by_control.entry(control_id).or_insert_with(|| (Vec::new(), false, false));
                entry.0.push(f.id.clone());
                entry.1 = entry.1 || matches!(f.severity.as_str(), "critical" | "high");
                entry.2 = true;
            }
        }
    }

    Ok(EvidenceIndex { by_control })
}

fn control_view(def: &Control80053, evidence: &EvidenceIndex, hygiene_signals: &HashMap<&'static str, bool>) -> Control80053View {
    let (finding_ids, has_high, has_any) = evidence.by_control.get(def.id).cloned().unwrap_or((Vec::new(), false, false));
    let hygiene = def.hygiene_key.and_then(|k| hygiene_signals.get(k).copied());
    let state = derive_state(has_high, has_any, hygiene);

    Control80053View {
        id: def.id.to_string(),
        family: def.family.to_string(),
        title: def.title.to_string(),
        baseline: def.baseline.iter().map(|s| s.to_string()).collect(),
        csf_subcategories: csf_subcategories_for_control(def.id).iter().map(|s| s.to_string()).collect(),
        state: state.to_string(),
        finding_ids,
        source_modules: source_modules_for_control(def.id).iter().map(|s| s.to_string()).collect(),
    }
}

fn csf_view(def: &CsfSubcategoryDef, control_views: &HashMap<&'static str, Control80053View>) -> CsfSubcategoryView {
    let mapped: Vec<&Control80053View> = def.controls_800_53.iter().filter_map(|id| control_views.get(id)).collect();
    let state = if mapped.is_empty() {
        "not-assessed"
    } else if mapped.iter().any(|c| c.state == "gap") {
        "gap"
    } else if mapped.iter().any(|c| c.state == "partial") {
        "partial"
    } else if mapped.iter().all(|c| c.state == "implemented") {
        "implemented"
    } else {
        "not-assessed"
    };
    let finding_ids: Vec<String> = mapped.iter().flat_map(|c| c.finding_ids.clone()).collect();

    CsfSubcategoryView {
        id: def.id.to_string(),
        function: def.function.to_string(),
        category: def.category.to_string(),
        title: def.title.to_string(),
        controls_800_53: def.controls_800_53.iter().map(|s| s.to_string()).collect(),
        state: state.to_string(),
        finding_ids,
    }
}

pub fn assess(root: &Path, framework: &str, baseline: &str) -> Result<NistAssessment, String> {
    if !VALID_FRAMEWORKS.contains(&framework) {
        return Err(format!("invalid framework '{framework}': must be one of {VALID_FRAMEWORKS:?}"));
    }
    if !VALID_BASELINES.contains(&baseline) {
        return Err(format!("invalid baseline '{baseline}': must be one of {VALID_BASELINES:?}"));
    }

    let evidence = build_evidence_index(root)?;
    let hygiene_signals = nist_hygiene::run_all(root);

    let control_views_list: Vec<Control80053View> = CONTROLS_800_53.iter().map(|def| control_view(def, &evidence, &hygiene_signals)).collect();
    let control_views: HashMap<&'static str, Control80053View> = CONTROLS_800_53.iter().zip(control_views_list.iter()).map(|(def, view)| (def.id, view.clone())).collect();

    let csf_views: Vec<CsfSubcategoryView> = CSF_SUBCATEGORIES.iter().map(|def| csf_view(def, &control_views)).collect();

    let by_group = match framework {
        "csf" => {
            let mut groups: HashMap<String, GroupCoverage> = HashMap::new();
            for (code, _name) in CSF_FUNCTIONS {
                let subs: Vec<&CsfSubcategoryView> = csf_views.iter().filter(|s| s.function == *code).collect();
                let total = subs.len() as i64;
                let met = subs.iter().filter(|s| s.state == "implemented").count() as i64;
                groups.insert(code.to_string(), GroupCoverage { pct: if total == 0 { 0.0 } else { (met as f64 / total as f64) * 100.0 }, total, met });
            }
            groups
        }
        _ => {
            let scoped: Vec<&Control80053View> = control_views_list.iter().filter(|c| c.baseline.iter().any(|b| b == baseline)).collect();
            let mut groups: HashMap<String, GroupCoverage> = HashMap::new();
            let mut families: Vec<&str> = scoped.iter().map(|c| c.family.as_str()).collect();
            families.sort_unstable();
            families.dedup();
            for family in families {
                let in_family: Vec<&&Control80053View> = scoped.iter().filter(|c| c.family == family).collect();
                let total = in_family.len() as i64;
                let met = in_family.iter().filter(|c| c.state == "implemented").count() as i64;
                groups.insert(family.to_string(), GroupCoverage { pct: if total == 0 { 0.0 } else { (met as f64 / total as f64) * 100.0 }, total, met });
            }
            groups
        }
    };

    let total_sum: i64 = by_group.values().map(|g| g.total).sum();
    let met_sum: i64 = by_group.values().map(|g| g.met).sum();
    let overall = if total_sum == 0 { 0.0 } else { (met_sum as f64 / total_sum as f64) * 100.0 };

    Ok(NistAssessment {
        coverage: NistCoverage { framework: framework.to_string(), baseline: baseline.to_string(), overall, by_group },
        csf: csf_views,
        nist: control_views_list,
    })
}

pub fn crosswalk(id: &str) -> (Vec<String>, Vec<String>) {
    if let Some(sub) = CSF_SUBCATEGORIES.iter().find(|s| s.id == id) {
        return (vec![sub.id.to_string()], sub.controls_800_53.iter().map(|s| s.to_string()).collect());
    }
    if control_800_53_by_id(id).is_some() {
        let csf_ids = csf_subcategories_for_control(id).into_iter().map(|s| s.to_string()).collect();
        return (csf_ids, vec![id.to_string()]);
    }
    (vec![], vec![])
}

// --- POA&M + profile storage --------------------------------------------

fn poam_path(root: &Path) -> PathBuf {
    module_registry::module_data_dir_workspace(root, MODULE_ID).join("poam.json")
}

fn profile_path(root: &Path) -> PathBuf {
    module_registry::module_data_dir_workspace(root, MODULE_ID).join("profile.json")
}

pub fn poam_get(root: &Path) -> Vec<PoamRow> {
    std::fs::read_to_string(poam_path(root)).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

pub fn poam_save(root: &Path, rows: Vec<PoamRow>) -> Result<(), String> {
    let path = poam_path(root);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(&rows).map_err(|e| e.to_string())?;
    std::fs::write(path, json).map_err(|e| e.to_string())
}

pub fn profile_get(root: &Path) -> NistProfile {
    std::fs::read_to_string(profile_path(root)).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

pub fn profile_save(root: &Path, profile: &NistProfile) -> Result<(), String> {
    let path = profile_path(root);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(profile).map_err(|e| e.to_string())?;
    std::fs::write(path, json).map_err(|e| e.to_string())
}

pub fn report(root: &Path) -> Result<ReportModel, String> {
    let profile = profile_get(root);
    let assessment = assess(root, &profile.framework, &profile.baseline)?;
    let gaps: Vec<Control80053View> = assessment.nist.iter().filter(|c| c.state == "gap" && c.baseline.iter().any(|b| b == &profile.baseline)).cloned().collect();
    Ok(ReportModel {
        framework: profile.framework,
        baseline: profile.baseline,
        generated_at: chrono::Utc::now().to_rfc3339(),
        overall_pct: assessment.coverage.overall,
        gaps,
        poam: poam_get(root),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::findings_store::Finding;
    use tempfile::tempdir;

    fn sample_finding(module: &str, rule_id: &str, severity: &str) -> Finding {
        Finding {
            id: String::new(),
            module: module.to_string(),
            rule_id: rule_id.to_string(),
            severity: severity.to_string(),
            title: "title".to_string(),
            detail: String::new(),
            file: Some("a.ts".to_string()),
            line: Some(1),
            evidence: Some("ev".to_string()),
            status: String::new(),
            first_seen: String::new(),
            last_seen: String::new(),
            extra: "{}".to_string(),
        }
    }

    #[test]
    fn assess_rejects_invalid_framework_or_baseline() {
        let dir = tempdir().unwrap();
        assert!(assess(dir.path(), "bogus", "moderate").is_err());
        assert!(assess(dir.path(), "csf", "bogus").is_err());
    }

    #[test]
    fn no_evidence_and_no_hygiene_signal_is_not_assessed_not_zero_washed() {
        let dir = tempdir().unwrap();
        let assessment = assess(dir.path(), "800-53", "moderate").unwrap();
        let ac3 = assessment.nist.iter().find(|c| c.id == "AC-3").unwrap();
        assert_eq!(ac3.state, "not-assessed");
    }

    #[test]
    fn hygiene_signal_present_with_no_findings_is_implemented() {
        let dir = tempdir().unwrap();
        std::fs::write(dir.path().join("CODEOWNERS"), "* @team\n").unwrap();
        let assessment = assess(dir.path(), "800-53", "moderate").unwrap();
        let ac6 = assessment.nist.iter().find(|c| c.id == "AC-6").unwrap();
        assert_eq!(ac6.state, "implemented");
    }

    #[test]
    fn hygiene_signal_absent_is_a_gap() {
        let dir = tempdir().unwrap();
        let assessment = assess(dir.path(), "800-53", "moderate").unwrap();
        let ac6 = assessment.nist.iter().find(|c| c.id == "AC-6").unwrap();
        assert_eq!(ac6.state, "gap");
    }

    #[test]
    fn open_owasp_secret_finding_maps_to_ia5_and_sc28_as_a_gap() {
        let dir = tempdir().unwrap();
        findings_store::upsert_batch(dir.path(), "owasp-top10", vec![sample_finding("owasp-top10", "SECRET-aws-access-key", "critical")]).unwrap();

        let assessment = assess(dir.path(), "800-53", "moderate").unwrap();
        let ia5 = assessment.nist.iter().find(|c| c.id == "IA-5").unwrap();
        assert_eq!(ia5.state, "gap");
        assert_eq!(ia5.finding_ids.len(), 1);
    }

    #[test]
    fn false_positive_findings_are_excluded_from_gap_derivation() {
        let dir = tempdir().unwrap();
        // SI-10 has no hygiene_key, so its state is driven purely by
        // findings-mapped evidence — a clean target for this assertion,
        // unlike IA-5/SC-28 which also carry an independent hygiene signal.
        findings_store::upsert_batch(dir.path(), "owasp-top10", vec![sample_finding("owasp-top10", "A03-eval", "high")]).unwrap();
        let found = findings_store::query(dir.path(), &FindingsFilter::default()).unwrap();
        findings_store::set_status(dir.path(), &[found[0].id.clone()], "false_positive").unwrap();

        let assessment = assess(dir.path(), "800-53", "moderate").unwrap();
        let si10 = assessment.nist.iter().find(|c| c.id == "SI-10").unwrap();
        assert_eq!(si10.state, "not-assessed", "a suppressed finding must not count as evidence of a gap");
    }

    #[test]
    fn accessibility_findings_never_affect_any_control() {
        let dir = tempdir().unwrap();
        findings_store::upsert_batch(dir.path(), "accessibility-checker", vec![sample_finding("accessibility-checker", "img-alt", "high")]).unwrap();

        let assessment = assess(dir.path(), "800-53", "moderate").unwrap();
        assert!(assessment.nist.iter().all(|c| c.finding_ids.is_empty()));
    }

    #[test]
    fn baseline_scoping_changes_the_800_53_denominator() {
        let dir = tempdir().unwrap();
        let low = assess(dir.path(), "800-53", "low").unwrap();
        let high = assess(dir.path(), "800-53", "high").unwrap();
        let low_total: i64 = low.coverage.by_group.values().map(|g| g.total).sum();
        let high_total: i64 = high.coverage.by_group.values().map(|g| g.total).sum();
        assert!(high_total > low_total, "the high baseline should include more controls than low");
    }

    #[test]
    fn csf_subcategory_state_is_worst_of_its_mapped_controls() {
        let dir = tempdir().unwrap();
        findings_store::upsert_batch(dir.path(), "owasp-top10", vec![sample_finding("owasp-top10", "A03-eval", "high")]).unwrap();

        let assessment = assess(dir.path(), "csf", "moderate").unwrap();
        // A03- maps to SI-10, which PR.PS-06 references alongside SA-15.
        let pr_ps_06 = assessment.csf.iter().find(|s| s.id == "PR.PS-06").unwrap();
        assert_eq!(pr_ps_06.state, "gap");
    }

    #[test]
    fn crosswalk_pivots_both_directions() {
        let (csf, nist) = crosswalk("PR.DS-01");
        assert_eq!(csf, vec!["PR.DS-01".to_string()]);
        assert!(nist.contains(&"SC-28".to_string()));

        let (csf2, nist2) = crosswalk("SC-28");
        assert!(csf2.contains(&"PR.DS-01".to_string()));
        assert_eq!(nist2, vec!["SC-28".to_string()]);
    }

    #[test]
    fn crosswalk_returns_empty_for_unknown_id() {
        let (csf, nist) = crosswalk("NOT-A-REAL-ID");
        assert!(csf.is_empty() && nist.is_empty());
    }

    #[test]
    fn poam_roundtrips() {
        let dir = tempdir().unwrap();
        let rows = vec![PoamRow { control_id: "IA-5".to_string(), weakness: "AWS key committed".to_string(), remediation: "Rotate + move to secrets manager".to_string(), owner: Some("security-team".to_string()), due: Some("2026-08-01".to_string()), status: "open".to_string() }];
        poam_save(dir.path(), rows.clone()).unwrap();
        let loaded = poam_get(dir.path());
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].weakness, "AWS key committed");
    }

    #[test]
    fn profile_roundtrips_and_defaults_to_csf_moderate() {
        let dir = tempdir().unwrap();
        let default = profile_get(dir.path());
        assert_eq!(default.framework, "csf");
        assert_eq!(default.baseline, "moderate");

        profile_save(dir.path(), &NistProfile { framework: "800-53".to_string(), baseline: "high".to_string() }).unwrap();
        let loaded = profile_get(dir.path());
        assert_eq!(loaded.framework, "800-53");
        assert_eq!(loaded.baseline, "high");
    }

    #[test]
    fn report_lists_gaps_scoped_to_the_saved_profile_baseline() {
        let dir = tempdir().unwrap();
        profile_save(dir.path(), &NistProfile { framework: "800-53".to_string(), baseline: "moderate".to_string() }).unwrap();
        let report_model = report(dir.path()).unwrap();
        assert_eq!(report_model.baseline, "moderate");
        // AC-6 has no hygiene signal present in this fresh tempdir -> gap.
        assert!(report_model.gaps.iter().any(|c| c.id == "AC-6"));
    }
}
