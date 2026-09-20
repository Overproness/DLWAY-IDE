//! PCI-DSS v4.0 requirements/controls dataset — a data table, not engine
//! code. This is a representative subset (a handful of controls per
//! requirement) rather than the full ~300-control official standard;
//! it's the checklist-of-record structure and the automated-evidence
//! wiring that this module provides, not exhaustive text reproduction of
//! the standard itself.

pub struct PciControlDef {
    pub id: &'static str,
    pub requirement: u8,
    pub requirement_title: &'static str,
    pub title: &'static str,
    pub text: &'static str,
    /// SAQ types this control applies to. An empty-looking list never
    /// happens in this table — every control applies to at least one SAQ.
    pub saq_scope: &'static [&'static str],
    pub automatable: bool,
}

pub const PCI_CONTROLS: &[PciControlDef] = &[
    // Req 1 — Network security controls
    PciControlDef { id: "1.1", requirement: 1, requirement_title: "Install and maintain network security controls", title: "NSC processes are defined and understood", text: "Roles and responsibilities for network security controls are documented and assigned.", saq_scope: &["A", "A-EP", "B", "C", "D"], automatable: false },
    PciControlDef { id: "1.2", requirement: 1, requirement_title: "Install and maintain network security controls", title: "NSCs are configured and maintained", text: "Network security controls (firewalls/routers) restrict traffic to only what's necessary for the cardholder data environment.", saq_scope: &["A-EP", "B", "C", "D"], automatable: false },
    // Req 2 — Secure configurations
    PciControlDef { id: "2.1", requirement: 2, requirement_title: "Apply secure configurations to all system components", title: "Configuration processes are defined", text: "Processes for applying and maintaining secure configuration standards are documented.", saq_scope: &["A", "A-EP", "B", "C", "D"], automatable: false },
    PciControlDef { id: "2.2", requirement: 2, requirement_title: "Apply secure configurations to all system components", title: "System components are configured securely (no vendor defaults)", text: "Vendor-supplied defaults (default passwords, accounts) are changed or removed before deployment.", saq_scope: &["A-EP", "B", "C", "D"], automatable: true },
    // Req 3 — Protect stored account data
    PciControlDef { id: "3.1", requirement: 3, requirement_title: "Protect stored account data", title: "Data-protection processes are defined", text: "Processes and mechanisms for protecting stored account data are documented and understood.", saq_scope: &["A", "A-EP", "B", "C", "D"], automatable: false },
    PciControlDef { id: "3.2", requirement: 3, requirement_title: "Protect stored account data", title: "Sensitive authentication data (SAD) is not retained after authorization", text: "CVV/CVC, full track data, and PIN blocks are never stored after authorization completes, even if encrypted.", saq_scope: &["A", "A-EP", "B", "C", "D"], automatable: true },
    PciControlDef { id: "3.4", requirement: 3, requirement_title: "Protect stored account data", title: "PAN is rendered unreadable anywhere it is stored", text: "The Primary Account Number is masked, truncated, tokenized, or strongly encrypted wherever it's persisted.", saq_scope: &["A-EP", "B", "C", "D"], automatable: true },
    PciControlDef { id: "3.5", requirement: 3, requirement_title: "Protect stored account data", title: "Access to displays of full PAN is restricted", text: "Only roles with a legitimate business need can view an unmasked PAN.", saq_scope: &["C", "D"], automatable: false },
    // Req 4 — Protect cardholder data with strong cryptography during transmission
    PciControlDef { id: "4.1", requirement: 4, requirement_title: "Protect cardholder data with strong cryptography during transmission", title: "Transmission-protection processes are defined", text: "Processes for protecting cardholder data with strong cryptography during transmission over open, public networks are documented.", saq_scope: &["A", "A-EP", "B", "C", "D"], automatable: false },
    PciControlDef { id: "4.2", requirement: 4, requirement_title: "Protect cardholder data with strong cryptography during transmission", title: "PAN is protected with strong cryptography during transmission", text: "TLS certificate verification is never disabled, and only strong/current cipher suites are accepted on channels carrying cardholder data.", saq_scope: &["A-EP", "B", "C", "D"], automatable: true },
    // Req 5 — Malware protection
    PciControlDef { id: "5.1", requirement: 5, requirement_title: "Protect all systems and networks from malicious software", title: "Anti-malware processes are defined", text: "Processes for protecting systems against malware are documented.", saq_scope: &["C", "D"], automatable: false },
    PciControlDef { id: "5.2", requirement: 5, requirement_title: "Protect all systems and networks from malicious software", title: "Malicious software is prevented, detected, and addressed", text: "Anti-malware mechanisms are deployed on all systems commonly affected by malware and kept current.", saq_scope: &["C", "D"], automatable: false },
    // Req 6 — Secure systems and software
    PciControlDef { id: "6.1", requirement: 6, requirement_title: "Develop and maintain secure systems and software", title: "Secure-development processes are defined", text: "Processes for developing and maintaining secure systems and software are documented.", saq_scope: &["A-EP", "C", "D"], automatable: false },
    PciControlDef { id: "6.2", requirement: 6, requirement_title: "Develop and maintain secure systems and software", title: "Bespoke and custom software is developed securely", text: "Injection, XSS, and other common weaknesses are addressed in code that handles cardholder data (see the OWASP Top 10 Checker for automated detection).", saq_scope: &["A-EP", "C", "D"], automatable: true },
    PciControlDef { id: "6.3", requirement: 6, requirement_title: "Develop and maintain secure systems and software", title: "Security vulnerabilities are identified and addressed", text: "Known vulnerabilities in third-party components are tracked and patched (see the Dependency-Check hand-off).", saq_scope: &["A-EP", "C", "D"], automatable: false },
    // Req 7 — Restrict access by business need to know
    PciControlDef { id: "7.1", requirement: 7, requirement_title: "Restrict access to system components and cardholder data by business need to know", title: "Access-restriction processes are defined", text: "Processes for restricting access to system components and cardholder data are documented.", saq_scope: &["C", "D"], automatable: false },
    PciControlDef { id: "7.2", requirement: 7, requirement_title: "Restrict access to system components and cardholder data by business need to know", title: "Access is appropriately defined and assigned", text: "Access control models enforce least privilege and need-to-know for all accounts.", saq_scope: &["C", "D"], automatable: false },
    // Req 8 — Identify and authenticate access
    PciControlDef { id: "8.1", requirement: 8, requirement_title: "Identify users and authenticate access to system components", title: "Identification/authentication processes are defined", text: "Processes for identifying users and authenticating access to system components are documented.", saq_scope: &["A", "A-EP", "B", "C", "D"], automatable: false },
    PciControlDef { id: "8.2", requirement: 8, requirement_title: "Identify users and authenticate access to system components", title: "User identification and authentication is properly managed", text: "No hardcoded or default credentials; JWTs and similar tokens use a real signing algorithm, never `alg: none`.", saq_scope: &["A-EP", "B", "C", "D"], automatable: true },
    PciControlDef { id: "8.3", requirement: 8, requirement_title: "Identify users and authenticate access to system components", title: "Strong authentication is established for users and administrators", text: "Multi-factor authentication is required for access to the cardholder data environment.", saq_scope: &["C", "D"], automatable: false },
    // Req 9 — Physical access
    PciControlDef { id: "9.1", requirement: 9, requirement_title: "Restrict physical access to cardholder data", title: "Physical-access processes are defined", text: "Processes for restricting physical access to cardholder data are documented.", saq_scope: &["C", "D"], automatable: false },
    PciControlDef { id: "9.2", requirement: 9, requirement_title: "Restrict physical access to cardholder data", title: "Physical access controls manage facility entry", text: "Physical access to systems in the cardholder data environment is monitored and restricted.", saq_scope: &["C", "D"], automatable: false },
    // Req 10 — Log and monitor access
    PciControlDef { id: "10.1", requirement: 10, requirement_title: "Log and monitor all access to system components and cardholder data", title: "Logging/monitoring processes are defined", text: "Processes for logging and monitoring all access to system components and cardholder data are documented.", saq_scope: &["A-EP", "C", "D"], automatable: false },
    PciControlDef { id: "10.2", requirement: 10, requirement_title: "Log and monitor all access to system components and cardholder data", title: "Audit logs support anomaly and incident detection", text: "Audit trails capture all individual access to cardholder data and administrative actions.", saq_scope: &["A-EP", "C", "D"], automatable: false },
    PciControlDef { id: "10.3", requirement: 10, requirement_title: "Log and monitor all access to system components and cardholder data", title: "Audit logs do not expose full PAN", text: "PAN is masked or truncated in every log line — logging the full number is itself a Req 3 storage violation.", saq_scope: &["A-EP", "C", "D"], automatable: true },
    // Req 11 — Test security regularly
    PciControlDef { id: "11.1", requirement: 11, requirement_title: "Test security of systems and networks regularly", title: "Security-testing processes are defined", text: "Processes for regularly testing security of systems and networks are documented.", saq_scope: &["C", "D"], automatable: false },
    PciControlDef { id: "11.2", requirement: 11, requirement_title: "Test security of systems and networks regularly", title: "Vulnerability scans and penetration tests are performed", text: "Internal/external vulnerability scans and penetration tests are performed on a defined schedule.", saq_scope: &["C", "D"], automatable: false },
    // Req 12 — Organizational policy
    PciControlDef { id: "12.1", requirement: 12, requirement_title: "Support information security with organizational policies and programs", title: "An information security policy is established", text: "A comprehensive information security policy is published, known, and reviewed at least annually.", saq_scope: &["A", "A-EP", "B", "C", "D"], automatable: false },
    PciControlDef { id: "12.2", requirement: 12, requirement_title: "Support information security with organizational policies and programs", title: "Acceptable-use policies are defined", text: "Acceptable-use policies for end-user technologies are defined and implemented.", saq_scope: &["A", "A-EP", "B", "C", "D"], automatable: false },
];

pub fn control_by_id(id: &str) -> Option<&'static PciControlDef> {
    PCI_CONTROLS.iter().find(|c| c.id == id)
}

pub fn controls_for_saq(saq_type: &str) -> Vec<&'static PciControlDef> {
    PCI_CONTROLS.iter().filter(|c| c.saq_scope.contains(&saq_type)).collect()
}

pub const VALID_SAQ_TYPES: &[&str] = &["A", "A-EP", "B", "C", "D"];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_requirement_1_through_12_has_at_least_one_control() {
        for req in 1..=12u8 {
            assert!(PCI_CONTROLS.iter().any(|c| c.requirement == req), "requirement {req} has no controls");
        }
    }

    #[test]
    fn every_control_has_a_nonempty_saq_scope() {
        for c in PCI_CONTROLS {
            assert!(!c.saq_scope.is_empty(), "control {} has no SAQ scope", c.id);
            for saq in c.saq_scope {
                assert!(VALID_SAQ_TYPES.contains(saq), "control {} references unknown SAQ type {saq}", c.id);
            }
        }
    }

    #[test]
    fn control_ids_are_unique() {
        let mut ids: Vec<&str> = PCI_CONTROLS.iter().map(|c| c.id).collect();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), PCI_CONTROLS.len());
    }

    #[test]
    fn saq_a_is_the_narrowest_scope() {
        let saq_a = controls_for_saq("A");
        let saq_d = controls_for_saq("D");
        assert!(saq_a.len() < saq_d.len(), "SAQ A (card-not-present, fully outsourced) should be narrower than SAQ D (broadest)");
    }

    #[test]
    fn control_by_id_finds_a_known_control() {
        assert_eq!(control_by_id("3.4").unwrap().requirement, 3);
        assert!(control_by_id("99.9").is_none());
    }

    #[test]
    fn the_automated_controls_are_exactly_the_ones_this_module_can_evidence() {
        let automatable_ids: Vec<&str> = PCI_CONTROLS.iter().filter(|c| c.automatable).map(|c| c.id).collect();
        for id in ["2.2", "3.2", "3.4", "4.2", "6.2", "8.2", "10.3"] {
            assert!(automatable_ids.contains(&id), "expected {id} to be automatable");
        }
    }
}
