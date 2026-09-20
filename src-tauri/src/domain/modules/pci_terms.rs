//! Sensitive authentication data (SAD) field detection — CVV/CVC, track
//! data, and PIN block field names. PCI-DSS Req 3.2/3.3 forbid retaining
//! this data after authorization at all (unlike PAN, which may be stored
//! if rendered unreadable) — any field name match is a critical finding on
//! its own, no value inspection needed.

use crate::findings_store::Finding;
use std::sync::LazyLock;

static SENSITIVE_AUTH_FIELD_RE: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"(?i)\b(cvv2?|cvc2?|cid|track[12]|pin(?:block)?)\b\s*[:=]").unwrap());

fn line_number_at(content: &str, byte_offset: usize) -> i64 {
    1 + content.as_bytes()[..byte_offset.min(content.len())].iter().filter(|&&b| b == b'\n').count() as i64
}

fn sensitive_type_for(matched_word: &str) -> &'static str {
    let lower = matched_word.to_ascii_lowercase();
    if lower.starts_with("track") {
        "track"
    } else if lower.starts_with("pin") {
        "PIN"
    } else {
        "CVV"
    }
}

pub fn scan_sensitive_auth_fields(module_id: &str, file: &str, content: &str) -> Vec<Finding> {
    let mut findings = Vec::new();
    for mat in SENSITIVE_AUTH_FIELD_RE.captures_iter(content) {
        let Some(whole) = mat.get(0) else { continue };
        let Some(word) = mat.get(1) else { continue };
        let sensitive_type = sensitive_type_for(word.as_str());
        let line = line_number_at(content, whole.start());
        findings.push(Finding {
            id: String::new(),
            module: module_id.to_string(),
            rule_id: "PCI-3.2".to_string(),
            severity: "critical".to_string(),
            title: format!("Sensitive authentication data field `{}` found ({sensitive_type})", word.as_str()),
            detail: "Sensitive authentication data (CVV/CVC, track data, PIN) must never be retained after authorization, even encrypted.".to_string(),
            file: Some(file.to_string()),
            line: Some(line),
            evidence: Some(format!("PCI-3.2@{line}:{sensitive_type}")),
            status: String::new(),
            first_seen: String::new(),
            last_seen: String::new(),
            extra: serde_json::json!({ "requirement": "3.2", "sensitive_type": sensitive_type, "confidence": "medium" }).to_string(),
        });
    }
    findings
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn true_positive_cvv_field() {
        let content = "const payload = { cvv: req.body.cvv };\n";
        let findings = scan_sensitive_auth_fields("pci-dss-auditor", "checkout.ts", content);
        assert_eq!(findings.len(), 1);
        assert_eq!(findings[0].rule_id, "PCI-3.2");
    }

    #[test]
    fn true_positive_track_and_pin() {
        // Only field-assignment context (name followed by `:`/`=`) counts.
        let findings = scan_sensitive_auth_fields("pci-dss-auditor", "pos.ts", "track2: data, pinblock: cipher");
        assert!(findings.iter().any(|f| f.title.contains("track")));
        assert!(findings.iter().any(|f| f.title.contains("PIN")));
    }

    #[test]
    fn true_negative_no_sensitive_fields() {
        let content = "const payload = { amount: 4999, currency: 'usd' };\n";
        assert!(scan_sensitive_auth_fields("pci-dss-auditor", "checkout.ts", content).is_empty());
    }

    #[test]
    fn does_not_flag_cvv_mentioned_without_field_assignment_context() {
        // A comment mentioning CVV without an assignment shouldn't fire —
        // this rule looks for `cvv:`/`cvv=`-style field declarations only.
        let content = "// Never log the CVV value the user enters.\n";
        assert!(scan_sensitive_auth_fields("pci-dss-auditor", "notes.ts", content).is_empty());
    }
}
