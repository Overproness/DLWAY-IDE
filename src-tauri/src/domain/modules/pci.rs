//! PCI-DSS Auditor — a structured, SAQ-scoped self-assessment checklist
//! with automated evidence collection for the controls this codebase can
//! actually speak to (PAN storage, sensitive auth data, TLS, hardcoded
//! creds, JWT config). See catalog/plans/19-pci-dss-auditor.md.
//!
//! Scope note (also surfaced as a persistent UI disclaimer): this is a
//! self-assessment aid, not a QSA/ASV audit or a certification. Automated
//! evidence can only prove *non*-compliance (a control stays "not-tested"
//! until a human confirms it, never auto-flips to "compliant" — absence of
//! evidence isn't evidence of absence).
//!
//! PAN/CVV values are masked at detection (`pci_pan.rs`/`pci_terms.rs`)
//! and never persisted, logged, or returned in full — a hard invariant.

use crate::domain::extensions::module_registry;
use crate::domain::modules::owasp_sast::run_text_rules as run_owasp_text_rules;
use crate::domain::modules::pci_pan::{scan_pan_hits, PanHit};
use crate::domain::modules::pci_requirements::{control_by_id, controls_for_saq, PCI_CONTROLS, VALID_SAQ_TYPES};
use crate::domain::modules::pci_terms::scan_sensitive_auth_fields;
use crate::findings_store::{self, Finding, FindingsFilter};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

pub const MODULE_ID: &str = "pci-dss-auditor";
const MAX_FILES: usize = 5000;
const SCANNED_EXTENSIONS: &[&str] = &["js", "jsx", "ts", "tsx", "py", "rs", "json", "yaml", "yml", "sql", "env"];
const DEFAULT_SAQ: &str = "D";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PciControl {
    pub id: String,
    pub requirement: u8,
    pub requirement_title: String,
    pub title: String,
    pub text: String,
    pub saq_scope: Vec<String>,
    pub automatable: bool,
    pub status: String,
    pub owner: Option<String>,
    pub notes: Option<String>,
    pub evidence_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PciAssessment {
    pub saq_type: String,
    pub controls: Vec<PciControl>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EvidenceSummary {
    pub pan_hits: i64,
    pub sensitive_auth_hits: i64,
    pub tls_hits: i64,
    pub cred_hits: i64,
    pub files_scanned: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EvidenceScanResult {
    pub hits: Vec<PanHit>,
    pub summary: EvidenceSummary,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReportModel {
    pub saq_type: String,
    pub generated_at: String,
    pub total_controls: i64,
    pub compliant: i64,
    pub non_compliant: i64,
    pub not_applicable: i64,
    pub in_progress: i64,
    pub not_tested: i64,
    pub gaps: Vec<PciControl>,
}

// --- persisted assessment storage ---------------------------------------

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct ControlOverride {
    #[serde(default)]
    status: Option<String>,
    #[serde(default)]
    owner: Option<String>,
    #[serde(default)]
    notes: Option<String>,
    #[serde(default)]
    evidence_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredAssessment {
    #[serde(default = "default_saq")]
    saq_type: String,
    #[serde(default)]
    overrides: HashMap<String, ControlOverride>,
}

fn default_saq() -> String {
    DEFAULT_SAQ.to_string()
}

impl Default for StoredAssessment {
    fn default() -> Self {
        StoredAssessment { saq_type: default_saq(), overrides: HashMap::new() }
    }
}

fn assessment_path(root: &Path) -> PathBuf {
    module_registry::module_data_dir_workspace(root, MODULE_ID).join("assessment.json")
}

fn load_stored(root: &Path) -> StoredAssessment {
    std::fs::read_to_string(assessment_path(root)).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

fn save_stored(root: &Path, stored: &StoredAssessment) -> Result<(), String> {
    let path = assessment_path(root);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(stored).map_err(|e| e.to_string())?;
    std::fs::write(path, json).map_err(|e| e.to_string())
}

/// Builds the full merged view for a given SAQ type: static control
/// definitions + persisted overrides, with out-of-scope-for-`saq_type`
/// controls shown as "not-applicable" (their override is preserved
/// untouched, so switching SAQ type back later restores the real status).
/// Takes `saq_type` as a parameter (rather than always using the stored
/// one) so `report()` can compute a what-if view for a different SAQ
/// without mutating or depending on the persisted assessment's scope.
fn build_assessment(stored: &StoredAssessment, saq_type: &str) -> PciAssessment {
    let in_scope_ids: Vec<&str> = controls_for_saq(saq_type).iter().map(|c| c.id).collect();

    let controls = PCI_CONTROLS
        .iter()
        .map(|def| {
            let override_ = stored.overrides.get(def.id);
            let in_scope = in_scope_ids.contains(&def.id);
            let status = if !in_scope {
                "not-applicable".to_string()
            } else {
                override_.and_then(|o| o.status.clone()).unwrap_or_else(|| "not-tested".to_string())
            };
            PciControl {
                id: def.id.to_string(),
                requirement: def.requirement,
                requirement_title: def.requirement_title.to_string(),
                title: def.title.to_string(),
                text: def.text.to_string(),
                saq_scope: def.saq_scope.iter().map(|s| s.to_string()).collect(),
                automatable: def.automatable,
                status,
                owner: override_.and_then(|o| o.owner.clone()),
                notes: override_.and_then(|o| o.notes.clone()),
                evidence_ids: override_.map(|o| o.evidence_ids.clone()).unwrap_or_default(),
            }
        })
        .collect();

    PciAssessment { saq_type: saq_type.to_string(), controls, updated_at: chrono::Utc::now().to_rfc3339() }
}

pub fn assessment_get(root: &Path) -> PciAssessment {
    let stored = load_stored(root);
    let saq_type = stored.saq_type.clone();
    build_assessment(&stored, &saq_type)
}

pub fn assessment_save(root: &Path, assessment: PciAssessment) -> Result<(), String> {
    if !VALID_SAQ_TYPES.contains(&assessment.saq_type.as_str()) {
        return Err(format!("invalid SAQ type '{}': must be one of {:?}", assessment.saq_type, VALID_SAQ_TYPES));
    }
    let mut stored = load_stored(root);
    stored.saq_type = assessment.saq_type;
    for control in assessment.controls {
        // "not-applicable" is a derived display state for out-of-scope
        // controls, not a real user decision — never persist it as an
        // override (that would incorrectly survive a later SAQ change).
        if control.status == "not-applicable" {
            continue;
        }
        stored.overrides.insert(control.id.clone(), ControlOverride { status: Some(control.status), owner: control.owner, notes: control.notes, evidence_ids: control.evidence_ids });
    }
    save_stored(root, &stored)
}

// --- automated evidence scan --------------------------------------------

static LOG_CALL_RE: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"(?i)(console\.(log|error|warn|info)|logger\.\w+|log::\w+!|print)\s*\(").unwrap());

fn line_text_at(content: &str, line_no: i64) -> String {
    content.lines().nth((line_no - 1).max(0) as usize).unwrap_or("").to_string()
}

fn pan_hit_to_finding(hit: &PanHit) -> Finding {
    let severity = if hit.known_test_card { "low" } else if hit.confidence == "high" { "critical" } else { "high" };
    Finding {
        id: String::new(),
        module: MODULE_ID.to_string(),
        rule_id: "PCI-3.4".to_string(),
        severity: severity.to_string(),
        title: format!("Possible {} PAN found: {}{}", hit.brand, hit.masked, if hit.known_test_card { " (known test card)" } else { "" }),
        detail: "The Primary Account Number must be masked, truncated, tokenized, or strongly encrypted wherever it's stored.".to_string(),
        file: Some(hit.file.clone()),
        line: Some(hit.line),
        evidence: Some(format!("PCI-3.4@{}:{}", hit.line, hit.masked)),
        status: String::new(),
        first_seen: String::new(),
        last_seen: String::new(),
        extra: serde_json::json!({ "requirement": "3.4", "sensitive_type": "PAN", "masked": hit.masked, "confidence": hit.confidence, "known_test_card": hit.known_test_card }).to_string(),
    }
}

fn pan_hit_to_log_finding(hit: &PanHit) -> Finding {
    Finding {
        id: String::new(),
        module: MODULE_ID.to_string(),
        rule_id: "PCI-10.3".to_string(),
        severity: "critical".to_string(),
        title: format!("PAN appears to be written to a log: {}", hit.masked),
        detail: "Audit logs must never contain a full or unmasked PAN.".to_string(),
        file: Some(hit.file.clone()),
        line: Some(hit.line),
        evidence: Some(format!("PCI-10.3@{}:{}", hit.line, hit.masked)),
        status: String::new(),
        first_seen: String::new(),
        last_seen: String::new(),
        extra: serde_json::json!({ "requirement": "10.3", "sensitive_type": "PAN", "masked": hit.masked, "confidence": hit.confidence }).to_string(),
    }
}

fn remap_owasp_finding(f: &Finding, new_rule_id: &str, requirement: &str) -> Finding {
    Finding {
        id: String::new(),
        module: MODULE_ID.to_string(),
        rule_id: new_rule_id.to_string(),
        severity: f.severity.clone(),
        title: f.title.clone(),
        detail: f.detail.clone(),
        file: f.file.clone(),
        line: f.line,
        evidence: Some(format!("{new_rule_id}@{}", f.line.unwrap_or(0))),
        status: String::new(),
        first_seen: String::new(),
        last_seen: String::new(),
        extra: serde_json::json!({ "requirement": requirement, "confidence": "high", "source_rule": f.rule_id }).to_string(),
    }
}

pub fn scan_evidence(root: &Path) -> Result<EvidenceScanResult, String> {
    let scan_started_at = chrono::Utc::now().to_rfc3339();
    let mut all_findings = Vec::new();
    let mut all_hits = Vec::new();
    let mut tls_hits = 0i64;
    let mut cred_hits = 0i64;
    let mut files_scanned = 0i64;

    let walker = ignore::WalkBuilder::new(root).standard_filters(true).max_depth(Some(20)).build();
    for entry in walker.flatten() {
        if files_scanned as usize >= MAX_FILES {
            break;
        }
        if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
            continue;
        }
        let path = entry.path();
        let ext = path.extension().and_then(|e| e.to_str()).map(|s| s.to_ascii_lowercase()).unwrap_or_default();
        let filename = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
        if !SCANNED_EXTENSIONS.contains(&ext.as_str()) && !filename.to_ascii_lowercase().starts_with(".env") {
            continue;
        }
        let Ok(content) = std::fs::read_to_string(path) else { continue };
        let abs = path.to_string_lossy().replace('\\', "/");

        let hits = scan_pan_hits(&abs, &content);
        for hit in &hits {
            all_findings.push(pan_hit_to_finding(hit));
            if LOG_CALL_RE.is_match(&line_text_at(&content, hit.line)) {
                all_findings.push(pan_hit_to_log_finding(hit));
            }
        }
        all_hits.extend(hits);

        all_findings.extend(scan_sensitive_auth_fields(MODULE_ID, &abs, &content));

        if matches!(ext.as_str(), "js" | "jsx" | "ts" | "tsx" | "py" | "rs") {
            for f in run_owasp_text_rules(&abs, &ext, &content) {
                match f.rule_id.as_str() {
                    "A02-tls-verify-disabled-js" | "A02-tls-verify-disabled-py" | "A02-tls-verify-disabled-rs" => {
                        tls_hits += 1;
                        all_findings.push(remap_owasp_finding(&f, "PCI-4.2", "4.2"));
                    }
                    "A05-hardcoded-default-creds" => {
                        cred_hits += 1;
                        all_findings.push(remap_owasp_finding(&f, "PCI-2.2", "2.2"));
                    }
                    "A07-jwt-alg-none" => {
                        cred_hits += 1;
                        all_findings.push(remap_owasp_finding(&f, "PCI-8.2", "8.2"));
                    }
                    _ => {}
                }
            }
        }
        files_scanned += 1;
    }

    let sensitive_auth_hits = all_findings.iter().filter(|f| f.rule_id == "PCI-3.2").count() as i64;
    let pan_hit_count = all_hits.len() as i64;

    findings_store::upsert_batch(root, MODULE_ID, all_findings)?;
    findings_store::prune_stale(root, MODULE_ID, &scan_started_at)?;

    Ok(EvidenceScanResult {
        hits: all_hits,
        summary: EvidenceSummary { pan_hits: pan_hit_count, sensitive_auth_hits, tls_hits, cred_hits, files_scanned },
    })
}

/// Links current evidence (this module's own findings + a cross-module
/// read of `owasp-top10`'s injection findings for control 6.2, if that
/// module has been scanned) to their controls and flips automatable
/// controls to "non-compliant" — **never** to "compliant": absence of
/// evidence isn't evidence of absence, so a clean scan leaves a
/// "not-tested" control exactly as it was.
pub fn apply_evidence(root: &Path) -> Result<i64, String> {
    let own = findings_store::query(root, &FindingsFilter { modules: vec![MODULE_ID.to_string()], statuses: vec!["open".to_string(), "acknowledged".to_string()], ..Default::default() })?;
    let mut by_control: HashMap<String, Vec<String>> = HashMap::new();
    for f in &own {
        let extra: serde_json::Value = serde_json::from_str(&f.extra).unwrap_or_default();
        if let Some(req) = extra.get("requirement").and_then(|v| v.as_str()) {
            by_control.entry(req.to_string()).or_default().push(f.id.clone());
        }
    }

    // Cross-module hand-off: control 6.2 (secure bespoke software) is
    // evidenced by the OWASP Top 10 Checker's own injection findings, if
    // that module has been run — no duplicate detection here.
    let owasp_injection = findings_store::query(root, &FindingsFilter { modules: vec!["owasp-top10".to_string()], ..Default::default() })?
        .into_iter()
        .filter(|f| f.rule_id.starts_with("A03") && (f.status == "open" || f.status == "acknowledged"))
        .map(|f| f.id)
        .collect::<Vec<_>>();
    if !owasp_injection.is_empty() {
        by_control.entry("6.2".to_string()).or_default().extend(owasp_injection);
    }

    let mut stored = load_stored(root);
    let mut updated = 0i64;
    for (control_id, finding_ids) in by_control {
        let Some(def) = control_by_id(&control_id) else { continue };
        if !def.automatable {
            continue;
        }
        let entry = stored.overrides.entry(control_id).or_default();
        if entry.status.as_deref() != Some("non-compliant") {
            entry.status = Some("non-compliant".to_string());
            updated += 1;
        }
        entry.evidence_ids = finding_ids;
    }
    save_stored(root, &stored)?;
    Ok(updated)
}

// --- report ---------------------------------------------------------

pub fn report(root: &Path, saq_type: &str) -> PciAssessment {
    let stored = load_stored(root);
    build_assessment(&stored, saq_type)
}

pub fn build_report_model(assessment: &PciAssessment) -> ReportModel {
    let in_scope: Vec<&PciControl> = assessment.controls.iter().filter(|c| c.status != "not-applicable").collect();
    let count = |status: &str| in_scope.iter().filter(|c| c.status == status).count() as i64;
    let gaps: Vec<PciControl> = in_scope.iter().filter(|c| c.status == "non-compliant").map(|c| (*c).clone()).collect();

    ReportModel {
        saq_type: assessment.saq_type.clone(),
        generated_at: chrono::Utc::now().to_rfc3339(),
        total_controls: in_scope.len() as i64,
        compliant: count("compliant"),
        non_compliant: count("non-compliant"),
        not_applicable: (assessment.controls.len() - in_scope.len()) as i64,
        in_progress: count("in-progress"),
        not_tested: count("not-tested"),
        gaps,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn assessment_get_defaults_to_saq_d_and_not_tested() {
        let dir = tempdir().unwrap();
        let assessment = assessment_get(dir.path());
        assert_eq!(assessment.saq_type, "D");
        let control_3_4 = assessment.controls.iter().find(|c| c.id == "3.4").unwrap();
        assert_eq!(control_3_4.status, "not-tested");
    }

    #[test]
    fn saq_a_marks_out_of_scope_controls_not_applicable() {
        let dir = tempdir().unwrap();
        let mut assessment = assessment_get(dir.path());
        assessment.saq_type = "A".to_string();
        assessment_save(dir.path(), assessment).unwrap();

        let reloaded = assessment_get(dir.path());
        // 3.4 (PAN storage) is out of scope for SAQ A (fully outsourced, no PAN storage).
        let control_3_4 = reloaded.controls.iter().find(|c| c.id == "3.4").unwrap();
        assert_eq!(control_3_4.status, "not-applicable");
    }

    #[test]
    fn saq_rescoping_preserves_status_for_controls_still_in_scope() {
        let dir = tempdir().unwrap();
        let mut assessment = assessment_get(dir.path());
        for c in assessment.controls.iter_mut() {
            if c.id == "3.4" {
                c.status = "in-progress".to_string();
            }
        }
        assessment.saq_type = "D".to_string();
        assessment_save(dir.path(), assessment).unwrap();

        // Switch to SAQ A (3.4 becomes N/A), then back to D.
        let mut a_scoped = assessment_get(dir.path());
        a_scoped.saq_type = "A".to_string();
        assessment_save(dir.path(), a_scoped).unwrap();

        let mut d_scoped = assessment_get(dir.path());
        d_scoped.saq_type = "D".to_string();
        assessment_save(dir.path(), d_scoped).unwrap();

        let final_state = assessment_get(dir.path());
        let control_3_4 = final_state.controls.iter().find(|c| c.id == "3.4").unwrap();
        assert_eq!(control_3_4.status, "in-progress", "status should survive an out-of-scope round trip");
    }

    #[test]
    fn assessment_save_rejects_invalid_saq_type() {
        let dir = tempdir().unwrap();
        let mut assessment = assessment_get(dir.path());
        assessment.saq_type = "Z".to_string();
        let err = assessment_save(dir.path(), assessment).unwrap_err();
        assert!(err.contains("invalid SAQ type"));
    }

    #[test]
    fn scan_evidence_finds_pan_and_writes_findings() {
        let dir = tempdir().unwrap();
        std::fs::write(dir.path().join("checkout.ts"), "const card = \"4111 1111 1111 1111\";\nconst cvv = req.body.cvv;\n").unwrap();

        let result = scan_evidence(dir.path()).unwrap();
        assert_eq!(result.hits.len(), 1);
        assert!(result.summary.sensitive_auth_hits >= 1);

        let stored = findings_store::query(dir.path(), &FindingsFilter { modules: vec![MODULE_ID.to_string()], ..Default::default() }).unwrap();
        assert!(stored.iter().any(|f| f.rule_id == "PCI-3.4"));
        assert!(stored.iter().any(|f| f.rule_id == "PCI-3.2"));
    }

    #[test]
    fn scan_evidence_reuses_owasp_tls_and_creds_rules() {
        let dir = tempdir().unwrap();
        std::fs::write(dir.path().join("app.js"), "https.request(url, { rejectUnauthorized: false });\nconst password = \"admin\";\n").unwrap();

        scan_evidence(dir.path()).unwrap();
        let stored = findings_store::query(dir.path(), &FindingsFilter { modules: vec![MODULE_ID.to_string()], ..Default::default() }).unwrap();
        assert!(stored.iter().any(|f| f.rule_id == "PCI-4.2"));
        assert!(stored.iter().any(|f| f.rule_id == "PCI-2.2"));
    }

    #[test]
    fn apply_evidence_flips_automatable_controls_to_non_compliant_only() {
        let dir = tempdir().unwrap();
        std::fs::write(dir.path().join("checkout.ts"), "const card = \"4111 1111 1111 1111\";\n").unwrap();
        scan_evidence(dir.path()).unwrap();

        let updated = apply_evidence(dir.path()).unwrap();
        assert!(updated >= 1);

        let assessment = assessment_get(dir.path());
        let control_3_4 = assessment.controls.iter().find(|c| c.id == "3.4").unwrap();
        assert_eq!(control_3_4.status, "non-compliant");
        assert!(!control_3_4.evidence_ids.is_empty());

        // A control with zero evidence must stay "not-tested" — never auto-"compliant".
        let control_4_2 = assessment.controls.iter().find(|c| c.id == "4.2").unwrap();
        assert_eq!(control_4_2.status, "not-tested");
    }

    #[test]
    fn apply_evidence_never_overwrites_an_already_worse_or_equal_status() {
        let dir = tempdir().unwrap();
        std::fs::write(dir.path().join("checkout.ts"), "const card = \"4111 1111 1111 1111\";\n").unwrap();
        scan_evidence(dir.path()).unwrap();
        apply_evidence(dir.path()).unwrap();

        // Re-running apply_evidence with the same evidence shouldn't
        // report additional "updates" for a control already non-compliant.
        let second_run_updates = apply_evidence(dir.path()).unwrap();
        assert_eq!(second_run_updates, 0);
    }

    #[test]
    fn build_report_model_counts_only_in_scope_controls() {
        let dir = tempdir().unwrap();
        let assessment = report(dir.path(), "A");
        let report_model = build_report_model(&assessment);
        assert!(report_model.not_applicable > 0);
        assert_eq!(report_model.total_controls, (assessment.controls.len() as i64) - report_model.not_applicable);
    }

    #[test]
    fn report_reflects_the_requested_saq_type_independent_of_the_stored_one() {
        let dir = tempdir().unwrap();
        // Nothing saved yet, so storage defaults to SAQ D — but a report
        // for SAQ A must still scope its controls to A, not D.
        let report_for_a = report(dir.path(), "A");
        let report_for_d = report(dir.path(), "D");
        let model_a = build_report_model(&report_for_a);
        let model_d = build_report_model(&report_for_d);
        assert!(model_a.not_applicable > model_d.not_applicable);
    }

    #[test]
    fn masking_invariant_full_pan_never_appears_in_evidence_output() {
        let dir = tempdir().unwrap();
        std::fs::write(dir.path().join("checkout.ts"), "const card = \"4111111111111111\";\n").unwrap();
        let result = scan_evidence(dir.path()).unwrap();
        let json = serde_json::to_string(&result).unwrap();
        assert!(!json.contains("4111111111111111"), "full PAN must never appear in the scan result");

        let stored = findings_store::query(dir.path(), &FindingsFilter { modules: vec![MODULE_ID.to_string()], ..Default::default() }).unwrap();
        let stored_json = serde_json::to_string(&stored).unwrap();
        assert!(!stored_json.contains("4111111111111111"), "full PAN must never appear in stored findings");
    }
}
