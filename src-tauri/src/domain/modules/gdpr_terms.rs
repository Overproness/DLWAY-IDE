//! PII term dictionary for the GDPR Checker — a data table, not engine
//! code, so adding a term (or a translated variant) never touches
//! `gdpr_detectors.rs`. Term matching is snake_case/camelCase-agnostic:
//! `first_name` compiles to a pattern that also matches `firstName` and
//! `first-name`.

use std::sync::LazyLock;

pub struct PiiTerm {
    pub term: &'static str,
    pub category: &'static str,
    /// Article 9 special-category data (health, biometric, etc.) — a
    /// stricter processing obligation than ordinary personal data.
    pub special: bool,
}

pub const PII_TERMS: &[PiiTerm] = &[
    PiiTerm { term: "email", category: "email", special: false },
    PiiTerm { term: "phone_number", category: "phone", special: false },
    PiiTerm { term: "phone", category: "phone", special: false },
    PiiTerm { term: "ssn", category: "national_id", special: false },
    PiiTerm { term: "social_security", category: "national_id", special: false },
    PiiTerm { term: "national_id", category: "national_id", special: false },
    PiiTerm { term: "passport_number", category: "passport", special: false },
    PiiTerm { term: "passport", category: "passport", special: false },
    PiiTerm { term: "driver_license", category: "drivers_license", special: false },
    PiiTerm { term: "date_of_birth", category: "date_of_birth", special: false },
    PiiTerm { term: "dob", category: "date_of_birth", special: false },
    PiiTerm { term: "first_name", category: "name", special: false },
    PiiTerm { term: "last_name", category: "name", special: false },
    PiiTerm { term: "full_name", category: "name", special: false },
    PiiTerm { term: "street_address", category: "address", special: false },
    PiiTerm { term: "home_address", category: "address", special: false },
    PiiTerm { term: "zip_code", category: "address", special: false },
    PiiTerm { term: "postal_code", category: "address", special: false },
    PiiTerm { term: "ip_address", category: "ip_address", special: false },
    PiiTerm { term: "credit_card", category: "payment_card", special: false },
    PiiTerm { term: "card_number", category: "payment_card", special: false },
    PiiTerm { term: "cvv", category: "payment_card", special: false },
    PiiTerm { term: "iban", category: "bank_account", special: false },
    PiiTerm { term: "bank_account", category: "bank_account", special: false },
    PiiTerm { term: "latitude", category: "geolocation", special: false },
    PiiTerm { term: "longitude", category: "geolocation", special: false },
    PiiTerm { term: "geolocation", category: "geolocation", special: false },
    // Article 9 special categories — health, biometric, and similarly
    // sensitive data with a higher processing obligation.
    PiiTerm { term: "health_conditions", category: "health", special: true },
    PiiTerm { term: "medical_history", category: "health", special: true },
    PiiTerm { term: "diagnosis", category: "health", special: true },
    PiiTerm { term: "disability", category: "health", special: true },
    PiiTerm { term: "race", category: "racial_or_ethnic_origin", special: true },
    PiiTerm { term: "ethnicity", category: "racial_or_ethnic_origin", special: true },
    PiiTerm { term: "religion", category: "religious_belief", special: true },
    PiiTerm { term: "religious_affiliation", category: "religious_belief", special: true },
    PiiTerm { term: "sexual_orientation", category: "sex_life_or_orientation", special: true },
    PiiTerm { term: "biometric_data", category: "biometric", special: true },
    PiiTerm { term: "fingerprint", category: "biometric", special: true },
    PiiTerm { term: "genetic_data", category: "genetic", special: true },
    PiiTerm { term: "political_opinion", category: "political_opinion", special: true },
    PiiTerm { term: "trade_union", category: "trade_union_membership", special: true },
];

/// `"first_name"` -> `"first[_-]?name"` so the compiled alternation matches
/// snake_case, kebab-case, and (via the surrounding `(?i)`) camelCase alike.
fn term_pattern_fragment(term: &str) -> String {
    term.split('_').collect::<Vec<_>>().join("[_-]?")
}

pub static PII_ALTERNATION: LazyLock<String> = LazyLock::new(|| PII_TERMS.iter().map(|t| term_pattern_fragment(t.term)).collect::<Vec<_>>().join("|"));

pub static PII_WORD_RE: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(&format!(r"(?i)\b(?:{})\b", *PII_ALTERNATION)).unwrap());

fn normalize(s: &str) -> String {
    s.to_ascii_lowercase().replace(['_', '-'], "")
}

/// Looks up the dictionary entry for a matched substring (e.g. `"firstName"`
/// or `"first_name"`) regardless of its original separator/casing.
pub fn lookup_term(matched_text: &str) -> Option<&'static PiiTerm> {
    let target = normalize(matched_text);
    PII_TERMS.iter().find(|t| normalize(t.term) == target)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_snake_case_camel_case_and_kebab_case_variants() {
        assert!(PII_WORD_RE.is_match("first_name"));
        assert!(PII_WORD_RE.is_match("firstName"));
        assert!(PII_WORD_RE.is_match("first-name"));
    }

    #[test]
    fn lookup_term_finds_the_dictionary_entry_regardless_of_casing() {
        let term = lookup_term("firstName").expect("should find first_name");
        assert_eq!(term.category, "name");
        assert!(!term.special);
    }

    #[test]
    fn lookup_term_flags_special_category_data() {
        let term = lookup_term("health_conditions").expect("should find health_conditions");
        assert!(term.special);
        assert_eq!(term.category, "health");
    }

    #[test]
    fn does_not_match_unrelated_words() {
        assert!(!PII_WORD_RE.is_match("username_display_widget_helper"));
    }
}
