//! Tauri commands for the compliance/quality scanner modules (Track D):
//! Accessibility Checker, and future OWASP/GDPR/PCI/NIST scanners.

use crate::domain::modules::a11y::{self, A11yConfig, A11yScanSummary, ContrastPair};
use crate::domain::modules::compliance_reports::{self, Branding, ReportConfig, ReportModel as ComplianceReportModel};
use crate::domain::modules::exec_summary::{self, ExecSummaryConfig, ExecSummaryModel};
use crate::domain::modules::gdpr::{self, GdprConfig, GdprSummary, PiiCategoryLocations, PiiLocation, RopaRow};
use crate::domain::modules::owasp::{self, OwaspConfig, OwaspScanSummary, SuppressTarget};
use crate::domain::modules::nist::{self, NistAssessment, NistProfile, PoamRow as NistPoamRow, ReportModel as NistReportModel};
use crate::domain::modules::pci::{self, EvidenceScanResult, PciAssessment, ReportModel};
use crate::domain::modules::sca::{self, ScaDetection, ScanSnapshot, ScaSummary};
use crate::domain::modules::sca_licenses::LicenseInventory;
use crate::domain::modules::sca_owasp_dc::DcStatus;
use std::path::Path;

#[tauri::command]
pub fn a11y_scan(root: String) -> Result<A11yScanSummary, String> {
    let config = a11y::config_get(Path::new(&root));
    a11y::scan(Path::new(&root), &config)
}

#[tauri::command]
pub fn a11y_contrast_pairs(root: String) -> Result<Vec<ContrastPair>, String> {
    a11y::contrast_pairs(Path::new(&root))
}

#[tauri::command]
pub fn a11y_contrast_check(fg: String, bg: String) -> Result<f64, String> {
    let fg = a11y::parse_css_color(&fg).ok_or_else(|| format!("couldn't parse color '{fg}'"))?;
    let bg = a11y::parse_css_color(&bg).ok_or_else(|| format!("couldn't parse color '{bg}'"))?;
    Ok(a11y::contrast_ratio(fg, bg))
}

#[tauri::command]
pub fn a11y_parse_axe(root: String, url: String, report_json: String) -> Result<usize, String> {
    let findings = a11y::parse_axe_json(&url, &report_json)?;
    let count = findings.len();
    crate::findings_store::upsert_batch(Path::new(&root), a11y::MODULE_ID, findings)?;
    Ok(count)
}

#[tauri::command]
pub fn a11y_config_get(root: String) -> A11yConfig {
    a11y::config_get(Path::new(&root))
}

#[tauri::command]
pub fn a11y_config_save(root: String, config: A11yConfig) -> Result<(), String> {
    a11y::config_save(Path::new(&root), &config)
}

#[tauri::command]
pub fn owasp_scan(root: String) -> Result<OwaspScanSummary, String> {
    let config = owasp::config_get(Path::new(&root));
    owasp::scan(Path::new(&root), &config)
}

#[tauri::command]
pub fn owasp_secrets_only(root: String) -> Result<i64, String> {
    let config = owasp::config_get(Path::new(&root));
    owasp::secrets_only(Path::new(&root), &config)
}

#[tauri::command]
pub fn owasp_suppress(root: String, finding_id: Option<String>, secret_hash: Option<String>) -> Result<(), String> {
    owasp::suppress(Path::new(&root), SuppressTarget { finding_id, secret_hash })
}

#[tauri::command]
pub fn owasp_a06_available() -> bool {
    owasp::a06_available()
}

#[tauri::command]
pub fn owasp_config_get(root: String) -> OwaspConfig {
    owasp::config_get(Path::new(&root))
}

#[tauri::command]
pub fn owasp_config_save(root: String, config: OwaspConfig) -> Result<(), String> {
    owasp::config_save(Path::new(&root), &config)
}

#[tauri::command]
pub fn gdpr_scan(root: String) -> Result<GdprSummary, String> {
    let config = gdpr::config_get(Path::new(&root));
    gdpr::scan(Path::new(&root), &config)
}

#[tauri::command]
pub fn gdpr_pii_map(root: String) -> Result<Vec<PiiCategoryLocations>, String> {
    gdpr::pii_map(Path::new(&root))
}

#[tauri::command]
pub fn gdpr_where(root: String, category: String) -> Result<Vec<PiiLocation>, String> {
    gdpr::where_is(Path::new(&root), &category)
}

#[tauri::command]
pub fn gdpr_ropa_get(root: String) -> Result<Vec<RopaRow>, String> {
    gdpr::ropa_get(Path::new(&root))
}

#[tauri::command]
pub fn gdpr_ropa_save(root: String, rows: Vec<RopaRow>) -> Result<(), String> {
    gdpr::ropa_save(Path::new(&root), rows)
}

#[tauri::command]
pub fn gdpr_config_get(root: String) -> GdprConfig {
    gdpr::config_get(Path::new(&root))
}

#[tauri::command]
pub fn gdpr_config_save(root: String, config: GdprConfig) -> Result<(), String> {
    gdpr::config_save(Path::new(&root), &config)
}

#[tauri::command]
pub fn pci_scan_evidence(root: String) -> Result<EvidenceScanResult, String> {
    pci::scan_evidence(Path::new(&root))
}

#[tauri::command]
pub fn pci_assessment_get(root: String) -> PciAssessment {
    pci::assessment_get(Path::new(&root))
}

#[tauri::command]
pub fn pci_assessment_save(root: String, assessment: PciAssessment) -> Result<(), String> {
    pci::assessment_save(Path::new(&root), assessment)
}

#[tauri::command]
pub fn pci_apply_evidence(root: String) -> Result<i64, String> {
    pci::apply_evidence(Path::new(&root))
}

#[tauri::command]
pub fn pci_report(root: String, saq_type: String) -> ReportModel {
    let assessment = pci::report(Path::new(&root), &saq_type);
    pci::build_report_model(&assessment)
}

#[derive(serde::Serialize)]
pub struct NistCrosswalkResult {
    pub csf: Vec<String>,
    pub nist: Vec<String>,
}

#[tauri::command]
pub fn nist_assess(root: String, framework: String, baseline: String) -> Result<NistAssessment, String> {
    nist::assess(Path::new(&root), &framework, &baseline)
}

#[tauri::command]
pub fn nist_crosswalk(control_id: String) -> NistCrosswalkResult {
    let (csf, nist) = nist::crosswalk(&control_id);
    NistCrosswalkResult { csf, nist }
}

#[tauri::command]
pub fn nist_poam_get(root: String) -> Vec<NistPoamRow> {
    nist::poam_get(Path::new(&root))
}

#[tauri::command]
pub fn nist_poam_save(root: String, rows: Vec<NistPoamRow>) -> Result<(), String> {
    nist::poam_save(Path::new(&root), rows)
}

#[tauri::command]
pub fn nist_report(root: String) -> Result<NistReportModel, String> {
    nist::report(Path::new(&root))
}

#[tauri::command]
pub fn nist_profile_get(root: String) -> NistProfile {
    nist::profile_get(Path::new(&root))
}

#[tauri::command]
pub fn nist_profile_save(root: String, profile: NistProfile) -> Result<(), String> {
    nist::profile_save(Path::new(&root), &profile)
}

#[tauri::command]
pub fn sca_detect(root: String) -> ScaDetection {
    sca::detect(Path::new(&root))
}

#[tauri::command]
pub async fn sca_scan(root: String) -> Result<ScaSummary, String> {
    sca::scan(Path::new(&root)).await
}

#[tauri::command]
pub fn sca_licenses(root: String) -> LicenseInventory {
    sca::licenses(Path::new(&root))
}

#[tauri::command]
pub fn sca_dc_status() -> DcStatus {
    sca::dc_status()
}

#[tauri::command]
pub fn sca_dc_parse(root: String, report_path: String) -> Result<usize, String> {
    sca::parse_dc_report(Path::new(&root), &report_path)
}

#[tauri::command]
pub fn sca_snapshots(root: String) -> Result<Vec<ScanSnapshot>, String> {
    sca::snapshots(Path::new(&root))
}

#[tauri::command]
pub fn report_build_model(root: String, config: ReportConfig) -> Result<ComplianceReportModel, String> {
    compliance_reports::build_model(Path::new(&root), &config)
}

#[derive(serde::Serialize)]
pub struct ReportWriteResult {
    pub path: String,
}

#[tauri::command]
pub fn report_write(root: String, path: String, html: String) -> Result<ReportWriteResult, String> {
    compliance_reports::write_report(Path::new(&root), &path, &html).map(|path| ReportWriteResult { path })
}

#[tauri::command]
pub fn report_config_get(root: String) -> ReportConfig {
    compliance_reports::config_get(Path::new(&root))
}

#[tauri::command]
pub fn report_config_save(root: String, config: ReportConfig) -> Result<(), String> {
    compliance_reports::config_save(Path::new(&root), &config)
}

#[tauri::command]
pub fn report_branding_get(root: String) -> Branding {
    compliance_reports::branding_get(Path::new(&root))
}

#[tauri::command]
pub fn report_branding_save(root: String, branding: Branding) -> Result<(), String> {
    compliance_reports::branding_save(Path::new(&root), &branding)
}

#[tauri::command]
pub fn execsum_build(root: String, config: ExecSummaryConfig) -> Result<ExecSummaryModel, String> {
    exec_summary::build(Path::new(&root), &config)
}

#[tauri::command]
pub fn execsum_snapshot(root: String, risk_score: f64, criticals: i64) -> Result<(), String> {
    exec_summary::append_snapshot(Path::new(&root), risk_score, criticals)
}

#[tauri::command]
pub fn execsum_config_get(root: String) -> ExecSummaryConfig {
    exec_summary::config_get(Path::new(&root))
}

#[tauri::command]
pub fn execsum_config_save(root: String, config: ExecSummaryConfig) -> Result<(), String> {
    exec_summary::config_save(Path::new(&root), &config)
}

#[tauri::command]
pub fn execsum_write(root: String, path: String, content: String) -> Result<String, String> {
    exec_summary::write_summary(Path::new(&root), &path, &content)
}
