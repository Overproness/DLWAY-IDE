//! PII-site detectors — schema/model/form/log/transfer contexts, all
//! sharing the same term dictionary (`gdpr_terms.rs`) but applied under
//! different structural constraints. Regex-based (not a real per-language
//! AST), same documented v1 simplification as the OWASP checker's SAST
//! engine.

use crate::domain::modules::gdpr::MODULE_ID;
use crate::domain::modules::gdpr_terms::{lookup_term, PII_ALTERNATION, PII_WORD_RE};
use crate::findings_store::Finding;
use std::sync::LazyLock;

fn line_number_at(content: &str, byte_offset: usize) -> i64 {
    1 + content.as_bytes()[..byte_offset.min(content.len())].iter().filter(|&&b| b == b'\n').count() as i64
}

fn line_text_at(content: &str, byte_offset: usize) -> String {
    let start = content[..byte_offset.min(content.len())].rfind('\n').map(|i| i + 1).unwrap_or(0);
    let end = content[start..].find('\n').map(|i| start + i).unwrap_or(content.len());
    content[start..end].to_string()
}

fn article_for(context: &str, special: bool) -> (&'static str, &'static str) {
    if special {
        return ("Art.9", "high");
    }
    match context {
        "schema" | "model" | "form" => ("Art.5", "medium"),
        "log" => ("Art.5", "medium"),
        "transfer" => ("Art.44", "medium"),
        _ => ("Art.5", "low"),
    }
}

#[allow(clippy::too_many_arguments)]
fn make_finding(file: &str, line: i64, rule_id: &str, severity: &str, article: &str, category: &str, special: bool, context: &str, confidence: &str, title: impl Into<String>, extra_merge: serde_json::Value) -> Finding {
    let mut extra = serde_json::json!({ "article": article, "data_category": category, "special": special, "context": context, "confidence": confidence });
    if let (Some(base), Some(add)) = (extra.as_object_mut(), extra_merge.as_object()) {
        for (k, v) in add {
            base.insert(k.clone(), v.clone());
        }
    }
    Finding {
        id: String::new(),
        module: MODULE_ID.to_string(),
        rule_id: rule_id.to_string(),
        severity: severity.to_string(),
        title: title.into(),
        detail: String::new(),
        file: Some(file.to_string()),
        line: Some(line),
        evidence: Some(format!("{rule_id}@{line}:{category}")),
        status: String::new(),
        first_seen: String::new(),
        last_seen: String::new(),
        extra: extra.to_string(),
    }
}

/// Any file whose whole purpose is describing a schema (Prisma models, SQL
/// DDL) — a PII term appearing anywhere in it is a schema-context site, no
/// extra "looks like a field declaration" check needed.
pub fn scan_schema_pii(file: &str, content: &str) -> Vec<Finding> {
    let mut findings = Vec::new();
    for mat in PII_WORD_RE.find_iter(content) {
        let Some(term) = lookup_term(mat.as_str()) else { continue };
        let (article, severity) = article_for("schema", term.special);
        let line = line_number_at(content, mat.start());
        findings.push(make_finding(
            file,
            line,
            "GDPR-pii-schema",
            severity,
            article,
            term.category,
            term.special,
            "schema",
            "high",
            format!("`{}` is a personal-data field ({}{})", mat.as_str(), term.category, if term.special { ", special category" } else { "" }),
            serde_json::json!({}),
        ));
    }
    findings
}

static FORM_NAME_RE: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r#"name\s*=\s*["']([A-Za-z][A-Za-z0-9_-]*)["']"#).unwrap());

/// HTML/JSX form input `name` attributes.
pub fn scan_form_pii(file: &str, content: &str) -> Vec<Finding> {
    let mut findings = Vec::new();
    for mat in FORM_NAME_RE.captures_iter(content) {
        let Some(value) = mat.get(1) else { continue };
        let Some(term) = lookup_term(value.as_str()) else { continue };
        let (article, severity) = article_for("form", term.special);
        let line = line_number_at(content, value.start());
        findings.push(make_finding(
            file,
            line,
            "GDPR-pii-form",
            severity,
            article,
            term.category,
            term.special,
            "form",
            "medium",
            format!("Form field `{}` collects personal data ({})", value.as_str(), term.category),
            serde_json::json!({}),
        ));
    }
    findings
}

static MODEL_FIELD_RE: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(&format!(r"(?i)\b(?:{})\b\s*[:=]", *PII_ALTERNATION)).unwrap());

/// Object-literal/class-field/DTO-style `<field><colon-or-equals>` in
/// application code (not schema files).
pub fn scan_model_pii(file: &str, content: &str) -> Vec<Finding> {
    let mut findings = Vec::new();
    for mat in MODEL_FIELD_RE.find_iter(content) {
        let word_end = mat.as_str().trim_end_matches([':', '=', ' ', '\t']).len();
        let word = &mat.as_str()[..word_end];
        let Some(term) = lookup_term(word) else { continue };
        let (article, severity) = article_for("model", term.special);
        let line = line_number_at(content, mat.start());
        findings.push(make_finding(
            file,
            line,
            "GDPR-pii-model",
            severity,
            article,
            term.category,
            term.special,
            "model",
            "medium",
            format!("`{}` field holds personal data ({})", word, term.category),
            serde_json::json!({}),
        ));
    }
    findings
}

static LOG_CALL_RE: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"(?i)(console\.(log|error|warn|info)|logger\.\w+|log::\w+!|print)\s*\(").unwrap());

/// A PII identifier passed as an argument to a logging call.
pub fn scan_log_pii(file: &str, content: &str) -> Vec<Finding> {
    let mut findings = Vec::new();
    for call in LOG_CALL_RE.find_iter(content) {
        let line_text = line_text_at(content, call.start());
        let Some(pii_mat) = PII_WORD_RE.find(&line_text) else { continue };
        let Some(term) = lookup_term(pii_mat.as_str()) else { continue };
        let (article, severity) = article_for("log", term.special);
        let line = line_number_at(content, call.start());
        findings.push(make_finding(
            file,
            line,
            "GDPR-pii-logged",
            severity,
            article,
            term.category,
            term.special,
            "log",
            "medium",
            format!("Personal data ({}) appears to be written to a log", term.category),
            serde_json::json!({}),
        ));
    }
    findings
}

/// Known third-party analytics/tracking/ad domains — used both for the
/// transfer heuristic here and for tracker detection in `gdpr_trackers.rs`.
pub const KNOWN_THIRD_PARTY_DOMAINS: &[(&str, &str)] = &[
    ("google-analytics.com", "US"),
    ("googletagmanager.com", "US"),
    ("facebook.com", "US"),
    ("facebook.net", "US"),
    ("segment.io", "US"),
    ("segment.com", "US"),
    ("hotjar.com", "EU"),
    ("mixpanel.com", "US"),
    ("amplitude.com", "US"),
    ("intercom.io", "US"),
    ("fullstory.com", "US"),
];

static DOMAIN_ALTERNATION: LazyLock<regex::Regex> = LazyLock::new(|| {
    let alt = KNOWN_THIRD_PARTY_DOMAINS.iter().map(|(d, _)| regex::escape(d)).collect::<Vec<_>>().join("|");
    regex::Regex::new(&format!(r"(?:{alt})")).unwrap()
});

/// A PII term and a known third-party domain co-occurring on the same
/// line — a best-effort heuristic for "personal data flows to a
/// third party", not real taint analysis.
pub fn scan_transfer_pii(file: &str, content: &str) -> Vec<Finding> {
    let mut findings = Vec::new();
    let mut offset = 0usize;
    for line in content.split_inclusive('\n') {
        let trimmed = line.trim_end_matches('\n');
        let line_start = offset;
        offset += line.len();

        let Some(domain_mat) = DOMAIN_ALTERNATION.find(trimmed) else { continue };
        let Some(pii_mat) = PII_WORD_RE.find(trimmed) else { continue };
        let Some(term) = lookup_term(pii_mat.as_str()) else { continue };
        let domain = domain_mat.as_str();
        let region = KNOWN_THIRD_PARTY_DOMAINS.iter().find(|(d, _)| *d == domain).map(|(_, r)| *r).unwrap_or("unknown");
        let line_no = line_number_at(content, line_start);
        findings.push(make_finding(
            file,
            line_no,
            "GDPR-transfer",
            "medium",
            "Art.44",
            term.category,
            term.special,
            "transfer",
            "low",
            format!("Personal data ({}) may be sent to {} ({region} region — verify a transfer mechanism is in place)", term.category, domain),
            serde_json::json!({ "third_party": domain, "transfer_region": region }),
        ));
    }
    findings
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn schema_pii_true_positive_and_negative() {
        let prisma = "model User {\n  id Int @id\n  email String @unique\n  healthConditions String?\n}\n";
        let findings = scan_schema_pii("schema.prisma", prisma);
        assert!(findings.iter().any(|f| f.rule_id == "GDPR-pii-schema" && f.title.contains("email")));
        assert!(findings.iter().any(|f| f.severity == "high"), "special-category health field should be high severity");

        let negative = "model Product {\n  id Int @id\n  price Float\n  name String\n}\n";
        // "name" alone (not first_name/last_name) is not in the dictionary.
        assert!(scan_schema_pii("schema.prisma", negative).iter().all(|f| f.rule_id != "GDPR-pii-schema"));
    }

    #[test]
    fn form_pii_true_positive_and_negative() {
        let positive = r#"<input type="text" name="email" />"#;
        let negative = r#"<input type="submit" name="submitButton" />"#;
        assert_eq!(scan_form_pii("Form.tsx", positive).len(), 1);
        assert!(scan_form_pii("Form.tsx", negative).is_empty());
    }

    #[test]
    fn model_pii_true_positive_and_negative() {
        let positive = "const dto = { firstName: input.firstName, age: 30 };\n";
        let negative = "const dto = { productName: input.name, price: 30 };\n";
        assert!(scan_model_pii("dto.ts", positive).iter().any(|f| f.rule_id == "GDPR-pii-model"));
        assert!(scan_model_pii("dto.ts", negative).iter().all(|f| f.rule_id != "GDPR-pii-model"));
    }

    #[test]
    fn log_pii_true_positive_and_negative() {
        let positive = "logger.info(user.email);\n";
        let negative = "logger.info('user logged in');\n";
        assert_eq!(scan_log_pii("auth.ts", positive).len(), 1);
        assert!(scan_log_pii("auth.ts", negative).is_empty());
    }

    #[test]
    fn transfer_pii_true_positive_and_negative() {
        let positive = "fetch('https://api.segment.io/v1/track', { body: JSON.stringify({ email }) });\n";
        let negative = "fetch('https://api.segment.io/v1/track', { body: JSON.stringify({ event: 'click' }) });\n";
        assert!(scan_transfer_pii("analytics.ts", positive).iter().any(|f| f.rule_id == "GDPR-transfer"));
        assert!(scan_transfer_pii("analytics.ts", negative).iter().all(|f| f.rule_id != "GDPR-transfer"));
    }

    #[test]
    fn no_findings_never_contain_masking_gaps_field_names_only() {
        // Detail/title only ever reference the field NAME, never a value —
        // there is no code path here that reads an actual data value.
        let content = "const user = { email: 'realuser@example.com' };\n";
        let findings = scan_model_pii("u.ts", content);
        assert!(findings.iter().all(|f| !f.title.contains("realuser@example.com")));
    }
}
