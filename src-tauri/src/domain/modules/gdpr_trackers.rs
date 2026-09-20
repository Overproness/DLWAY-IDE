//! Tracker/cookie/consent detection. Consent-gating is checked with a
//! deliberately weak, honest heuristic (does the word "consent" appear
//! anywhere in the same file?) — real consent-management flows are too
//! varied to verify statically, so findings are always framed as "verify
//! consent gating", never "consent violation" (see plan §8's documented
//! limitation).

use serde::{Deserialize, Serialize};
use std::sync::LazyLock;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CookieInfo {
    pub name: String,
    pub expiry: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Tracker {
    pub name: String,
    pub domain: String,
    pub sdk: Option<String>,
    pub consent_gated: bool,
    pub file: String,
    pub line: i64,
    pub cookies: Vec<CookieInfo>,
}

struct TrackerSignature {
    name: &'static str,
    domain: &'static str,
    pattern: &'static str,
}

const TRACKER_SIGNATURES: &[TrackerSignature] = &[
    TrackerSignature { name: "Google Analytics", domain: "google-analytics.com", pattern: r"\bgtag\s*\(|\bga\s*\(\s*['\x22]|googletagmanager\.com" },
    TrackerSignature { name: "Meta Pixel", domain: "facebook.com", pattern: r"\bfbq\s*\(|connect\.facebook\.net" },
    TrackerSignature { name: "Segment", domain: "segment.io", pattern: r"analytics\.(track|identify|page)\s*\(|segment\.(io|com)" },
    TrackerSignature { name: "Hotjar", domain: "hotjar.com", pattern: r"hotjar\.com|\bhj\s*\(" },
    TrackerSignature { name: "Mixpanel", domain: "mixpanel.com", pattern: r"mixpanel\.(track|identify)\s*\(" },
];

fn line_number_at(content: &str, byte_offset: usize) -> i64 {
    1 + content.as_bytes()[..byte_offset.min(content.len())].iter().filter(|&&b| b == b'\n').count() as i64
}

static COOKIE_SET_RE: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r#"document\.cookie\s*=\s*["']([^=;"']+)=[^"';]*(?:;\s*expires=([^;"']+))?"#).unwrap());

fn find_cookies(content: &str) -> Vec<CookieInfo> {
    COOKIE_SET_RE
        .captures_iter(content)
        .map(|c| CookieInfo { name: c.get(1).map(|m| m.as_str().trim().to_string()).unwrap_or_default(), expiry: c.get(2).map(|m| m.as_str().trim().to_string()) })
        .collect()
}

/// Scans one file for known tracker SDK signatures. Consent-gating is
/// file-scoped (not proximity-scoped): if "consent" appears anywhere in the
/// file, every tracker found in it is marked `consent_gated: true` — a
/// coarse but honest heuristic, never asserted as a violation either way.
pub fn scan_trackers(file: &str, content: &str) -> Vec<Tracker> {
    let consent_present = content.to_ascii_lowercase().contains("consent");
    let cookies = find_cookies(content);
    let mut trackers = Vec::new();

    for sig in TRACKER_SIGNATURES {
        let Ok(re) = regex::Regex::new(sig.pattern) else { continue };
        if let Some(mat) = re.find(content) {
            let line = line_number_at(content, mat.start());
            trackers.push(Tracker {
                name: sig.name.to_string(),
                domain: sig.domain.to_string(),
                sdk: Some(sig.name.to_string()),
                consent_gated: consent_present,
                file: file.to_string(),
                line,
                cookies: cookies.clone(),
            });
        }
    }
    trackers
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_google_analytics_and_meta_pixel() {
        let content = "gtag('config', 'UA-XXXX');\nfbq('track', 'PageView');\n";
        let trackers = scan_trackers("analytics.js", content);
        assert!(trackers.iter().any(|t| t.name == "Google Analytics"));
        assert!(trackers.iter().any(|t| t.name == "Meta Pixel"));
    }

    #[test]
    fn true_negative_no_trackers_in_ordinary_code() {
        let content = "function add(a, b) { return a + b; }\n";
        assert!(scan_trackers("math.js", content).is_empty());
    }

    #[test]
    fn marks_consent_gated_when_consent_keyword_present_in_file() {
        let gated = "if (userConsent.analytics) { gtag('config', 'UA-XXXX'); }\n";
        let ungated = "gtag('config', 'UA-XXXX');\n";
        assert!(scan_trackers("a.js", gated)[0].consent_gated);
        assert!(!scan_trackers("a.js", ungated)[0].consent_gated);
    }

    #[test]
    fn extracts_cookie_name_and_expiry() {
        let content = r#"document.cookie = "sid=abc123; expires=Fri, 31 Dec 2027 23:59:59 GMT";"#;
        let trackers_context = find_cookies(content);
        assert_eq!(trackers_context.len(), 1);
        assert_eq!(trackers_context[0].name, "sid");
        assert!(trackers_context[0].expiry.is_some());
    }
}
