//! Secrets sub-engine — the high-signal part of the OWASP Top 10 checker.
//! Provider-format regexes (AWS, GitHub, Stripe, Slack, private keys, JWT)
//! plus a generic Shannon-entropy check on suspicious-looking assignments.
//! Secrets are masked before they ever leave this module — the full value
//! is never stored, logged, or returned to the frontend.

use crate::findings_store::Finding;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::sync::LazyLock;

pub struct SecretRule {
    pub id: &'static str,
    pub label: &'static str,
    pub pattern: &'static str,
    pub confidence: &'static str,
    pub severity: &'static str,
}

pub const SECRET_RULES: &[SecretRule] = &[
    SecretRule { id: "SECRET-aws-access-key", label: "AWS Access Key ID", pattern: r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b", confidence: "high", severity: "critical" },
    SecretRule { id: "SECRET-github-token", label: "GitHub token", pattern: r"\bgh[pousr]_[A-Za-z0-9]{36,}\b", confidence: "high", severity: "critical" },
    SecretRule { id: "SECRET-stripe-key", label: "Stripe secret key", pattern: r"\bsk_live_[0-9a-zA-Z]{24,}\b", confidence: "high", severity: "critical" },
    SecretRule { id: "SECRET-slack-token", label: "Slack token", pattern: r"\bxox[baprs]-[0-9A-Za-z-]{10,}\b", confidence: "high", severity: "critical" },
    SecretRule { id: "SECRET-private-key", label: "Private key", pattern: r"-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----", confidence: "high", severity: "critical" },
    SecretRule { id: "SECRET-jwt", label: "JWT", pattern: r"\bey[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b", confidence: "medium", severity: "medium" },
];

/// Known publicly-documented example/placeholder secrets that must never be
/// flagged (AWS's own docs use this exact key in every code sample).
const KNOWN_EXAMPLE_SECRETS: &[&str] = &["AKIAIOSFODNN7EXAMPLE"];

const GENERIC_ENTROPY_MIN_LEN: usize = 16;
const GENERIC_ENTROPY_THRESHOLD: f64 = 3.5;

static GENERIC_ASSIGNMENT_RE: LazyLock<regex::Regex> = LazyLock::new(|| {
    regex::Regex::new(r#"(?i)(secret|password|token|api_?key|access_?key)\w*\s*[:=]\s*["']([A-Za-z0-9+/=_-]{16,})["']"#).unwrap()
});

/// Shannon entropy in bits per character.
pub fn shannon_entropy(s: &str) -> f64 {
    if s.is_empty() {
        return 0.0;
    }
    let mut counts = std::collections::HashMap::new();
    for c in s.chars() {
        *counts.entry(c).or_insert(0u32) += 1;
    }
    let len = s.chars().count() as f64;
    counts.values().map(|&c| {
        let p = c as f64 / len;
        -p * p.log2()
    }).sum()
}

/// First 4 + last 4 characters kept, the middle replaced with bullets. Short
/// values are masked entirely — never partially reveal something too short
/// to have a safe unmasked remainder.
pub fn mask_secret(s: &str) -> String {
    let chars: Vec<char> = s.chars().collect();
    let n = chars.len();
    if n <= 8 {
        return "\u{2022}".repeat(n.max(4));
    }
    let head: String = chars[..4].iter().collect();
    let tail: String = chars[n - 4..].iter().collect();
    format!("{head}{}{tail}", "\u{2022}".repeat((n - 8).min(24)))
}

pub fn sha256_hex(s: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(s.as_bytes());
    let digest = hasher.finalize();
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

fn line_at(content: &str, byte_offset: usize) -> (i64, String) {
    let mut line_no = 1i64;
    let mut line_start = 0usize;
    for (i, b) in content.as_bytes().iter().enumerate() {
        if i >= byte_offset {
            break;
        }
        if *b == b'\n' {
            line_no += 1;
            line_start = i + 1;
        }
    }
    let line_end = content[line_start..].find('\n').map(|i| line_start + i).unwrap_or(content.len());
    (line_no, content[line_start..line_end].to_string())
}

fn is_suppressed(line_text: &str) -> bool {
    line_text.contains("dlway-ignore-secret")
}

/// Scans one file's text for secrets. `allowlist_hashes` are sha256 hex
/// digests of secret values the user has explicitly allowlisted (config);
/// matches whose hash is present are skipped entirely, not just masked.
pub fn scan_secrets(file: &str, content: &str, allowlist_hashes: &HashSet<String>) -> Vec<Finding> {
    let mut findings = Vec::new();

    for rule in SECRET_RULES {
        let re = regex::Regex::new(rule.pattern).expect("static secret regex must compile");
        for mat in re.find_iter(content) {
            let value = mat.as_str();
            if KNOWN_EXAMPLE_SECRETS.contains(&value) {
                continue;
            }
            let hash = sha256_hex(value);
            if allowlist_hashes.contains(&hash) {
                continue;
            }
            let (line, line_text) = line_at(content, mat.start());
            if is_suppressed(&line_text) {
                continue;
            }
            let masked = mask_secret(value);
            let entropy = shannon_entropy(value);
            findings.push(Finding {
                id: String::new(),
                module: crate::domain::modules::owasp::MODULE_ID.to_string(),
                rule_id: rule.id.to_string(),
                severity: rule.severity.to_string(),
                title: format!("{} found", rule.label),
                detail: format!("Masked value: {masked} — rotate this credential and remove it from source control."),
                file: Some(file.to_string()),
                line: Some(line),
                evidence: Some(hash.clone()),
                status: String::new(),
                first_seen: String::new(),
                last_seen: String::new(),
                extra: serde_json::json!({
                    "owasp_category": "A07",
                    "cwe": "CWE-798",
                    "confidence": rule.confidence,
                    "engine": "secret",
                    "snippet": masked,
                    "secret_hash": hash,
                    "entropy": entropy,
                })
                .to_string(),
            });
        }
    }

    for mat in GENERIC_ASSIGNMENT_RE.captures_iter(content) {
        let Some(value_match) = mat.get(2) else { continue };
        let value = value_match.as_str();
        if value.len() < GENERIC_ENTROPY_MIN_LEN || KNOWN_EXAMPLE_SECRETS.contains(&value) {
            continue;
        }
        let entropy = shannon_entropy(value);
        if entropy < GENERIC_ENTROPY_THRESHOLD {
            continue;
        }
        let hash = sha256_hex(value);
        if allowlist_hashes.contains(&hash) {
            continue;
        }
        let (line, line_text) = line_at(content, value_match.start());
        if is_suppressed(&line_text) {
            continue;
        }
        let masked = mask_secret(value);
        findings.push(Finding {
            id: String::new(),
            module: crate::domain::modules::owasp::MODULE_ID.to_string(),
            rule_id: "SECRET-generic-high-entropy".to_string(),
            severity: "medium".to_string(),
            title: "High-entropy value assigned to a secret-looking variable".to_string(),
            detail: format!("Masked value: {masked} (entropy {entropy:.1} bits/char) — verify this isn't a real credential."),
            file: Some(file.to_string()),
            line: Some(line),
            evidence: Some(hash.clone()),
            status: String::new(),
            first_seen: String::new(),
            last_seen: String::new(),
            extra: serde_json::json!({
                "owasp_category": "A07",
                "cwe": "CWE-798",
                "confidence": "low",
                "engine": "secret",
                "snippet": masked,
                "secret_hash": hash,
            })
            .to_string(),
        });
    }

    findings
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn shannon_entropy_is_zero_for_a_repeated_character() {
        assert_eq!(shannon_entropy("aaaaaaaa"), 0.0);
    }

    #[test]
    fn shannon_entropy_is_high_for_random_looking_base64() {
        let entropy = shannon_entropy("k3F9zQ2mP8xR7vL1nW4tY6cA0bD5eH");
        assert!(entropy > 3.5, "expected high entropy, got {entropy}");
    }

    #[test]
    fn mask_secret_keeps_head_and_tail_only() {
        let masked = mask_secret("AKIAABCDEFGHIJKLMNOP");
        assert!(masked.starts_with("AKIA"));
        assert!(masked.ends_with("MNOP"));
        assert!(masked.contains('\u{2022}'));
        assert!(!masked.contains("BCDEFGHIJKL"));
    }

    #[test]
    fn mask_secret_fully_masks_short_values() {
        let masked = mask_secret("short1");
        assert!(!masked.contains("short1"));
    }

    #[test]
    fn detects_a_planted_aws_key() {
        let content = "const key = \"AKIAABCDEFGHIJKLMNOP\";\n";
        let findings = scan_secrets("config.js", content, &HashSet::new());
        assert_eq!(findings.len(), 1);
        assert_eq!(findings[0].rule_id, "SECRET-aws-access-key");
        assert!(!findings[0].detail.contains("AKIAABCDEFGHIJKLMNOP"), "full secret must never appear in output");
        assert!(findings[0].detail.contains("AKIA"));
    }

    #[test]
    fn does_not_flag_the_known_aws_example_key() {
        let content = "const key = \"AKIAIOSFODNN7EXAMPLE\";\n";
        let findings = scan_secrets("config.js", content, &HashSet::new());
        assert!(findings.is_empty());
    }

    #[test]
    fn detects_a_planted_github_token() {
        let content = "GITHUB_TOKEN=ghp_1234567890abcdefghijklmnopqrstuvwxyz12\n";
        let findings = scan_secrets(".env", content, &HashSet::new());
        assert_eq!(findings.len(), 1);
        assert_eq!(findings[0].rule_id, "SECRET-github-token");
    }

    #[test]
    fn detects_a_planted_private_key_header() {
        let content = "-----BEGIN RSA PRIVATE KEY-----\nMIIExampleKeyMaterial\n-----END RSA PRIVATE KEY-----\n";
        let findings = scan_secrets("id_rsa", content, &HashSet::new());
        assert_eq!(findings.len(), 1);
        assert_eq!(findings[0].rule_id, "SECRET-private-key");
    }

    #[test]
    fn true_negative_no_secrets_in_ordinary_code() {
        let content = "function add(a, b) {\n  return a + b;\n}\n";
        let findings = scan_secrets("math.js", content, &HashSet::new());
        assert!(findings.is_empty());
    }

    #[test]
    fn allowlisted_hash_suppresses_the_finding() {
        let content = "const key = \"AKIAABCDEFGHIJKLMNOP\";\n";
        let hash = sha256_hex("AKIAABCDEFGHIJKLMNOP");
        let mut allowlist = HashSet::new();
        allowlist.insert(hash);
        let findings = scan_secrets("config.js", content, &allowlist);
        assert!(findings.is_empty());
    }

    #[test]
    fn inline_suppression_comment_hides_the_finding() {
        let content = "const key = \"AKIAABCDEFGHIJKLMNOP\"; // dlway-ignore-secret\n";
        let findings = scan_secrets("config.js", content, &HashSet::new());
        assert!(findings.is_empty());
    }

    #[test]
    fn generic_high_entropy_assignment_is_flagged_as_low_confidence() {
        let content = "const apiKeyValue = \"k3F9zQ2mP8xR7vL1nW4tY6cA0bD5eH\";\n";
        let findings = scan_secrets("config.js", content, &HashSet::new());
        assert!(findings.iter().any(|f| f.rule_id == "SECRET-generic-high-entropy"));
    }

    #[test]
    fn generic_rule_does_not_flag_a_short_low_entropy_placeholder() {
        let content = "const password = \"changeme\";\n";
        let findings = scan_secrets("config.js", content, &HashSet::new());
        assert!(findings.iter().all(|f| f.rule_id != "SECRET-generic-high-entropy"));
    }

    #[test]
    fn detects_a_planted_jwt() {
        let content = "const token = \"eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dQw4w9WgXcQ_dQw4w9WgXcQdQw4w9WgXc\";\n";
        let findings = scan_secrets("token.js", content, &HashSet::new());
        assert!(findings.iter().any(|f| f.rule_id == "SECRET-jwt"));
    }
}
