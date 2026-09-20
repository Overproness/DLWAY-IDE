//! PAN (Primary Account Number) detection — the PCI-DSS auditor's
//! highest-value automated control. A manual digit-run scanner (not a
//! single regex: variable-length runs of digits interleaved with single
//! space/dash separators aren't expressible as a fixed-width pattern)
//! finds 13-19-digit candidates, strips separators, and only treats a
//! candidate as a real PAN if it passes the Luhn checksum. Masking (first
//! 6 + •••• + last 4, PCI's own display convention) is applied before a
//! `PanHit` is ever constructed — there is no code path that returns or
//! logs a full PAN.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct PanHit {
    pub file: String,
    pub line: i64,
    pub masked: String,
    pub luhn_valid: bool,
    pub brand: String,
    pub known_test_card: bool,
    pub confidence: String,
}

/// Canonical test PANs used by every payment gateway's sandbox docs — these
/// ARE Luhn-valid (that's the point), so they still get flagged (a test PAN
/// committed to a repo is still a hygiene issue) but tagged distinctly with
/// lower severity, per the plan's documented edge case.
const KNOWN_TEST_CARDS: &[&str] = &[
    "4111111111111111",
    "4012888888881881",
    "4222222222222",
    "5555555555554444",
    "5105105105105100",
    "378282246310005",
    "371449635398431",
    "6011111111111117",
    "6011000990139424",
    "30569309025904",
];

pub fn is_known_test_card(digits: &str) -> bool {
    KNOWN_TEST_CARDS.contains(&digits)
}

pub fn luhn_valid(digits: &str) -> bool {
    let nums: Vec<u32> = digits.chars().filter_map(|c| c.to_digit(10)).collect();
    if nums.len() < 2 {
        return false;
    }
    let mut sum = 0u32;
    let mut double = false;
    for &d in nums.iter().rev() {
        let mut val = d;
        if double {
            val *= 2;
            if val > 9 {
                val -= 9;
            }
        }
        sum += val;
        double = !double;
    }
    sum % 10 == 0
}

pub fn detect_brand(digits: &str) -> &'static str {
    if digits.starts_with('4') {
        return "Visa";
    }
    if let Some(p2) = digits.get(..2).and_then(|s| s.parse::<u32>().ok()) {
        if (51..=55).contains(&p2) {
            return "Mastercard";
        }
    }
    if let Some(p4) = digits.get(..4).and_then(|s| s.parse::<u32>().ok()) {
        if (2221..=2720).contains(&p4) {
            return "Mastercard";
        }
    }
    if digits.starts_with("34") || digits.starts_with("37") {
        return "American Express";
    }
    if digits.starts_with("6011") || digits.starts_with("65") {
        return "Discover";
    }
    "Unknown"
}

/// PCI's own display convention: first 6 (the IIN/BIN) + a fixed four
/// bullets + last 4. Values too short to safely mask this way are masked
/// entirely instead.
pub fn mask_pan(digits: &str) -> String {
    if digits.len() < 10 {
        return "\u{2022}".repeat(digits.len().max(4));
    }
    let first6 = &digits[..6];
    let last4 = &digits[digits.len() - 4..];
    format!("{first6}\u{2022}\u{2022}\u{2022}\u{2022}{last4}")
}

fn line_number_at(content: &str, byte_offset: usize) -> i64 {
    1 + content.as_bytes()[..byte_offset.min(content.len())].iter().filter(|&&b| b == b'\n').count() as i64
}

fn line_text_at(content: &str, byte_offset: usize) -> String {
    let start = content[..byte_offset.min(content.len())].rfind('\n').map(|i| i + 1).unwrap_or(0);
    let end = content[start..].find('\n').map(|i| start + i).unwrap_or(content.len());
    content[start..end].to_string()
}

const CONTEXT_KEYWORDS: &[&str] = &["card", "pan", "payment", "cc_number", "cardnumber", "credit_card"];

/// Scans one file's text for Luhn-valid 13-19-digit runs. Confidence is
/// raised to "high" when the line also mentions a payment-card keyword —
/// an isolated Luhn-valid number (which happens by chance more often than
/// intuition suggests) stays "medium".
pub fn scan_pan_hits(file: &str, content: &str) -> Vec<PanHit> {
    let mut hits = Vec::new();
    let bytes = content.as_bytes();
    let mut i = 0usize;

    while i < bytes.len() {
        if !bytes[i].is_ascii_digit() {
            i += 1;
            continue;
        }
        let start = i;
        let mut digits = String::new();
        let mut j = i;
        while j < bytes.len() {
            let c = bytes[j] as char;
            if c.is_ascii_digit() {
                digits.push(c);
                j += 1;
            } else if (c == ' ' || c == '-') && j + 1 < bytes.len() && (bytes[j + 1] as char).is_ascii_digit() {
                j += 1;
            } else {
                break;
            }
        }

        if digits.len() >= 13 && digits.len() <= 19 && luhn_valid(&digits) {
            let line_text = line_text_at(content, start).to_ascii_lowercase();
            let confidence = if CONTEXT_KEYWORDS.iter().any(|k| line_text.contains(k)) { "high" } else { "medium" };
            hits.push(PanHit {
                file: file.to_string(),
                line: line_number_at(content, start),
                masked: mask_pan(&digits),
                luhn_valid: true,
                brand: detect_brand(&digits).to_string(),
                known_test_card: is_known_test_card(&digits),
                confidence: confidence.to_string(),
            });
        }

        i = j.max(i + 1);
    }

    hits
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn luhn_validates_real_test_cards() {
        assert!(luhn_valid("4111111111111111"));
        assert!(luhn_valid("5555555555554444"));
        assert!(luhn_valid("378282246310005"));
    }

    #[test]
    fn luhn_rejects_an_arbitrary_16_digit_number() {
        assert!(!luhn_valid("1234567890123456"));
    }

    #[test]
    fn detects_brand_by_iin_prefix() {
        assert_eq!(detect_brand("4111111111111111"), "Visa");
        assert_eq!(detect_brand("5555555555554444"), "Mastercard");
        assert_eq!(detect_brand("378282246310005"), "American Express");
        assert_eq!(detect_brand("6011111111111117"), "Discover");
    }

    #[test]
    fn mask_pan_keeps_first_6_and_last_4_with_fixed_bullets() {
        assert_eq!(mask_pan("4111111111111111"), "411111\u{2022}\u{2022}\u{2022}\u{2022}1111");
    }

    #[test]
    fn mask_pan_never_contains_the_full_original_number() {
        let full = "4111111111111111";
        let masked = mask_pan(full);
        assert!(!masked.contains(full));
    }

    #[test]
    fn scan_pan_hits_true_positive_with_spaces_and_dashes() {
        let content = "const card = \"4111 1111 1111 1111\";\n";
        let hits = scan_pan_hits("checkout.ts", content);
        assert_eq!(hits.len(), 1);
        assert!(hits[0].luhn_valid);
        assert_eq!(hits[0].brand, "Visa");
        assert_eq!(hits[0].masked, "411111\u{2022}\u{2022}\u{2022}\u{2022}1111");
        assert_eq!(hits[0].confidence, "high"); // "card" keyword on the line
    }

    #[test]
    fn scan_pan_hits_true_negative_on_non_luhn_16_digit_number() {
        let content = "const orderId = \"1234567890123456\";\n";
        assert!(scan_pan_hits("orders.ts", content).is_empty());
    }

    #[test]
    fn scan_pan_hits_tags_known_test_cards() {
        let content = "const testCard = \"4111111111111111\";\n";
        let hits = scan_pan_hits("fixtures.ts", content);
        assert_eq!(hits.len(), 1);
        assert!(hits[0].known_test_card);
    }

    #[test]
    fn scan_pan_hits_lowers_confidence_without_payment_context() {
        let isolated = "const x = \"4012888888881881\";\n";
        let hits = scan_pan_hits("data.ts", isolated);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].confidence, "medium");
    }

    #[test]
    fn does_not_flag_a_phone_number() {
        let content = "const phone = \"+1-555-123-4567\";\n";
        assert!(scan_pan_hits("contact.ts", content).is_empty());
    }
}
