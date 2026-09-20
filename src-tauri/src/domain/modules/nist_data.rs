//! NIST CSF 2.0 + SP 800-53 Rev.5 datasets — representative subsets (not
//! the full ~106 CSF subcategories or ~1000 800-53 controls), chosen so
//! every control in the 800-53 subset is reachable from at least one CSF
//! subcategory (a real, testable crosswalk) and every control this app can
//! actually produce evidence for (via the other compliance modules' rule
//! ids, or a native repo-hygiene check) is represented. Pure data, no
//! logic — extending coverage means adding a row, never touching
//! `nist.rs`'s derivation logic.

pub struct Control80053 {
    pub id: &'static str,
    pub family: &'static str,
    pub title: &'static str,
    pub baseline: &'static [&'static str],
    /// Which native hygiene check (if any) can produce evidence for this
    /// control independent of the other scanner modules (see `nist_hygiene.rs`).
    pub hygiene_key: Option<&'static str>,
}

pub const CONTROLS_800_53: &[Control80053] = &[
    Control80053 { id: "AC-2", family: "AC", title: "Account Management", baseline: &["low", "moderate", "high"], hygiene_key: None },
    Control80053 { id: "AC-3", family: "AC", title: "Access Enforcement", baseline: &["low", "moderate", "high"], hygiene_key: None },
    Control80053 { id: "AC-6", family: "AC", title: "Least Privilege", baseline: &["moderate", "high"], hygiene_key: Some("branch_protection") },
    Control80053 { id: "AU-2", family: "AU", title: "Event Logging", baseline: &["low", "moderate", "high"], hygiene_key: None },
    Control80053 { id: "AU-3", family: "AU", title: "Content of Audit Records", baseline: &["low", "moderate", "high"], hygiene_key: None },
    Control80053 { id: "AU-6", family: "AU", title: "Audit Record Review, Analysis, and Reporting", baseline: &["moderate", "high"], hygiene_key: None },
    Control80053 { id: "CA-7", family: "CA", title: "Continuous Monitoring", baseline: &["low", "moderate", "high"], hygiene_key: Some("ci_security_scan") },
    Control80053 { id: "CM-6", family: "CM", title: "Configuration Settings", baseline: &["low", "moderate", "high"], hygiene_key: None },
    Control80053 { id: "CM-8", family: "CM", title: "System Component Inventory", baseline: &["low", "moderate", "high"], hygiene_key: Some("dependency_pinning") },
    Control80053 { id: "CM-14", family: "CM", title: "Signed Components", baseline: &["high"], hygiene_key: None },
    Control80053 { id: "CP-9", family: "CP", title: "System Backup", baseline: &["low", "moderate", "high"], hygiene_key: None },
    Control80053 { id: "IA-2", family: "IA", title: "Identification and Authentication (Organizational Users)", baseline: &["low", "moderate", "high"], hygiene_key: None },
    Control80053 { id: "IA-5", family: "IA", title: "Authenticator Management", baseline: &["low", "moderate", "high"], hygiene_key: Some("secret_scanning") },
    Control80053 { id: "IR-4", family: "IR", title: "Incident Handling", baseline: &["low", "moderate", "high"], hygiene_key: None },
    Control80053 { id: "MP-4", family: "MP", title: "Media Storage", baseline: &["moderate", "high"], hygiene_key: None },
    Control80053 { id: "RA-5", family: "RA", title: "Vulnerability Monitoring and Scanning", baseline: &["low", "moderate", "high"], hygiene_key: Some("ci_security_scan") },
    Control80053 { id: "SA-15", family: "SA", title: "Development Process, Standards, and Tools", baseline: &["moderate", "high"], hygiene_key: None },
    Control80053 { id: "SC-7", family: "SC", title: "Boundary Protection", baseline: &["low", "moderate", "high"], hygiene_key: None },
    Control80053 { id: "SC-8", family: "SC", title: "Transmission Confidentiality and Integrity", baseline: &["moderate", "high"], hygiene_key: None },
    Control80053 { id: "SC-13", family: "SC", title: "Cryptographic Protection", baseline: &["low", "moderate", "high"], hygiene_key: None },
    Control80053 { id: "SC-28", family: "SC", title: "Protection of Information at Rest", baseline: &["moderate", "high"], hygiene_key: Some("gitignore_secrets") },
    Control80053 { id: "SI-2", family: "SI", title: "Flaw Remediation", baseline: &["low", "moderate", "high"], hygiene_key: None },
    Control80053 { id: "SI-7", family: "SI", title: "Software, Firmware, and Information Integrity", baseline: &["moderate", "high"], hygiene_key: None },
    Control80053 { id: "SI-10", family: "SI", title: "Information Input Validation", baseline: &["moderate", "high"], hygiene_key: None },
    Control80053 { id: "SR-3", family: "SR", title: "Supply Chain Controls and Processes", baseline: &["moderate", "high"], hygiene_key: Some("dependency_pinning") },
    Control80053 { id: "SR-11", family: "SR", title: "Component Authenticity", baseline: &["high"], hygiene_key: Some("sbom_license") },
];

pub fn control_800_53_by_id(id: &str) -> Option<&'static Control80053> {
    CONTROLS_800_53.iter().find(|c| c.id == id)
}

pub struct CsfSubcategoryDef {
    pub id: &'static str,
    pub function: &'static str,
    pub category: &'static str,
    pub title: &'static str,
    pub controls_800_53: &'static [&'static str],
}

pub const CSF_SUBCATEGORIES: &[CsfSubcategoryDef] = &[
    CsfSubcategoryDef { id: "GV.OC-01", function: "GV", category: "Organizational Context", title: "The organizational mission is understood and informs cybersecurity risk management", controls_800_53: &[] },
    CsfSubcategoryDef { id: "GV.RM-01", function: "GV", category: "Risk Management Strategy", title: "Risk management objectives are established and agreed to", controls_800_53: &["RA-5"] },
    CsfSubcategoryDef { id: "GV.SC-01", function: "GV", category: "Cybersecurity Supply Chain Risk Management", title: "Supply chain risk management processes are established", controls_800_53: &["SR-3", "SR-11"] },
    CsfSubcategoryDef { id: "ID.AM-01", function: "ID", category: "Asset Management", title: "Hardware and software inventories are maintained", controls_800_53: &["CM-8"] },
    CsfSubcategoryDef { id: "ID.RA-01", function: "ID", category: "Risk Assessment", title: "Vulnerabilities are identified and documented", controls_800_53: &["RA-5", "SI-2"] },
    CsfSubcategoryDef { id: "ID.RA-05", function: "ID", category: "Risk Assessment", title: "Threats, vulnerabilities, likelihood, and impact are used to determine risk", controls_800_53: &["RA-5"] },
    CsfSubcategoryDef { id: "PR.AA-01", function: "PR", category: "Identity Management, Authentication, and Access Control", title: "Identities and credentials are issued, managed, verified, and revoked", controls_800_53: &["IA-2", "IA-5", "AC-2"] },
    CsfSubcategoryDef { id: "PR.AA-05", function: "PR", category: "Identity Management, Authentication, and Access Control", title: "Access permissions/authorizations are managed, incorporating least privilege", controls_800_53: &["AC-3", "AC-6"] },
    CsfSubcategoryDef { id: "PR.DS-01", function: "PR", category: "Data Security", title: "The confidentiality, integrity, and availability of data-at-rest are protected", controls_800_53: &["SC-28", "SC-13", "MP-4"] },
    CsfSubcategoryDef { id: "PR.DS-02", function: "PR", category: "Data Security", title: "The confidentiality, integrity, and availability of data-in-transit are protected", controls_800_53: &["SC-8", "SC-13"] },
    CsfSubcategoryDef { id: "PR.PS-01", function: "PR", category: "Platform Security", title: "Configuration management practices are established and applied", controls_800_53: &["CM-6"] },
    CsfSubcategoryDef { id: "PR.PS-06", function: "PR", category: "Platform Security", title: "Secure software development practices are integrated", controls_800_53: &["SA-15", "SI-10"] },
    CsfSubcategoryDef { id: "PR.IR-01", function: "PR", category: "Technology Infrastructure Resilience", title: "Networks and environments are protected from unauthorized access", controls_800_53: &["SC-7"] },
    CsfSubcategoryDef { id: "DE.CM-01", function: "DE", category: "Continuous Monitoring", title: "Networks and network services are monitored", controls_800_53: &["CA-7"] },
    CsfSubcategoryDef { id: "DE.CM-09", function: "DE", category: "Continuous Monitoring", title: "Computing hardware and software are monitored for unauthorized changes", controls_800_53: &["SI-7", "CM-14"] },
    CsfSubcategoryDef { id: "DE.AE-02", function: "DE", category: "Adverse Event Analysis", title: "Detected events are analyzed to understand attack targets and methods", controls_800_53: &["AU-6"] },
    CsfSubcategoryDef { id: "RS.MA-01", function: "RS", category: "Incident Management", title: "The incident response plan is executed once an incident is declared", controls_800_53: &["IR-4"] },
    CsfSubcategoryDef { id: "RS.AN-03", function: "RS", category: "Incident Analysis", title: "Analysis is performed to establish what has taken place and the root cause", controls_800_53: &["AU-3", "AU-2"] },
    CsfSubcategoryDef { id: "RC.RP-01", function: "RC", category: "Incident Recovery Plan Execution", title: "The recovery portion of the incident response plan is executed", controls_800_53: &["CP-9"] },
];

pub const CSF_FUNCTIONS: &[(&str, &str)] = &[
    ("GV", "Govern"),
    ("ID", "Identify"),
    ("PR", "Protect"),
    ("DE", "Detect"),
    ("RS", "Respond"),
    ("RC", "Recover"),
];

pub fn csf_subcategory_by_id(id: &str) -> Option<&'static CsfSubcategoryDef> {
    CSF_SUBCATEGORIES.iter().find(|c| c.id == id)
}

/// 800-53 control id -> CSF subcategory ids that reference it (the reverse
/// direction of `CsfSubcategoryDef::controls_800_53`), computed on demand
/// rather than duplicated as a second static table.
pub fn csf_subcategories_for_control(control_id: &str) -> Vec<&'static str> {
    CSF_SUBCATEGORIES.iter().filter(|s| s.controls_800_53.contains(&control_id)).map(|s| s.id).collect()
}

/// Maps a finding's `rule_id` (via prefix match) to the 800-53 controls it
/// provides evidence for. Deliberately excludes the Accessibility Checker
/// (a11y findings aren't a security control matter) per the plan's own
/// framing.
pub struct RuleMapping {
    pub rule_prefix: &'static str,
    pub source_module: &'static str,
    pub controls: &'static [&'static str],
}

pub const RULE_MAPPINGS: &[RuleMapping] = &[
    RuleMapping { rule_prefix: "SECRET-", source_module: "owasp-top10", controls: &["IA-5", "SC-28"] },
    RuleMapping { rule_prefix: "A02-", source_module: "owasp-top10", controls: &["SC-13", "SC-28"] },
    RuleMapping { rule_prefix: "A03-", source_module: "owasp-top10", controls: &["SI-10"] },
    RuleMapping { rule_prefix: "A05-", source_module: "owasp-top10", controls: &["CM-6"] },
    RuleMapping { rule_prefix: "A07-", source_module: "owasp-top10", controls: &["IA-5"] },
    RuleMapping { rule_prefix: "A08-", source_module: "owasp-top10", controls: &["SI-7", "CM-14"] },
    RuleMapping { rule_prefix: "A09-", source_module: "owasp-top10", controls: &["AU-3"] },
    RuleMapping { rule_prefix: "A10-", source_module: "owasp-top10", controls: &["SC-7"] },
    RuleMapping { rule_prefix: "GDPR-pii-", source_module: "gdpr-checker", controls: &["SC-28"] },
    RuleMapping { rule_prefix: "GDPR-transfer", source_module: "gdpr-checker", controls: &["SC-8"] },
    RuleMapping { rule_prefix: "GDPR-tracker", source_module: "gdpr-checker", controls: &["AC-3"] },
    RuleMapping { rule_prefix: "PCI-3.", source_module: "pci-dss-auditor", controls: &["SC-28", "MP-4"] },
    RuleMapping { rule_prefix: "PCI-4.", source_module: "pci-dss-auditor", controls: &["SC-8", "SC-13"] },
    RuleMapping { rule_prefix: "PCI-2.", source_module: "pci-dss-auditor", controls: &["CM-6"] },
    RuleMapping { rule_prefix: "PCI-8.", source_module: "pci-dss-auditor", controls: &["IA-5", "AC-2"] },
    RuleMapping { rule_prefix: "PCI-10.", source_module: "pci-dss-auditor", controls: &["AU-3"] },
    // plan 21's Dependency-Check SCA isn't built yet — this entry is
    // future-proofing: it activates the moment that module starts writing
    // findings with this rule prefix, with zero changes needed here.
    RuleMapping { rule_prefix: "SCA-", source_module: "dependency-check-sca", controls: &["RA-5", "SI-2"] },
];

/// Every unique source module referenced by the mapping table — used to
/// tell the user which scanner to run/install for a control's missing evidence.
pub fn source_modules_for_control(control_id: &str) -> Vec<&'static str> {
    let mut modules: Vec<&'static str> = RULE_MAPPINGS.iter().filter(|m| m.controls.contains(&control_id)).map(|m| m.source_module).collect();
    modules.sort_unstable();
    modules.dedup();
    modules
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_800_53_control_is_reachable_from_at_least_one_csf_subcategory() {
        for c in CONTROLS_800_53 {
            assert!(!csf_subcategories_for_control(c.id).is_empty(), "control {} has no CSF subcategory mapping", c.id);
        }
    }

    #[test]
    fn every_csf_function_has_at_least_one_subcategory() {
        for (code, _name) in CSF_FUNCTIONS {
            assert!(CSF_SUBCATEGORIES.iter().any(|s| s.function == *code), "function {code} has no subcategories");
        }
    }

    #[test]
    fn every_control_referenced_by_a_csf_subcategory_exists_in_the_800_53_table() {
        for s in CSF_SUBCATEGORIES {
            for control_id in s.controls_800_53 {
                assert!(control_800_53_by_id(control_id).is_some(), "subcategory {} references unknown control {control_id}", s.id);
            }
        }
    }

    #[test]
    fn every_rule_mapping_references_real_controls() {
        for m in RULE_MAPPINGS {
            for control_id in m.controls {
                assert!(control_800_53_by_id(control_id).is_some(), "rule mapping {} references unknown control {control_id}", m.rule_prefix);
            }
        }
    }

    #[test]
    fn accessibility_checker_is_never_mapped_to_a_security_control() {
        assert!(RULE_MAPPINGS.iter().all(|m| m.source_module != "accessibility-checker"));
    }

    #[test]
    fn source_modules_for_control_finds_all_contributing_modules() {
        let modules = source_modules_for_control("SC-28");
        assert!(modules.contains(&"owasp-top10"));
        assert!(modules.contains(&"gdpr-checker"));
        assert!(modules.contains(&"pci-dss-auditor"));
    }

    #[test]
    fn control_ids_are_unique() {
        let mut ids: Vec<&str> = CONTROLS_800_53.iter().map(|c| c.id).collect();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), CONTROLS_800_53.len());
    }

    #[test]
    fn csf_subcategory_ids_are_unique() {
        let mut ids: Vec<&str> = CSF_SUBCATEGORIES.iter().map(|c| c.id).collect();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), CSF_SUBCATEGORIES.len());
    }
}
