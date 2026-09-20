//! OWASP Dependency-Check (the real `jeremylong/DependencyCheck` tool) —
//! the optional "deep" engine. This module implements Java detection and
//! the JSON report parser (both real, fully testable). It deliberately
//! does **not** implement the download-and-checksum-verify-a-pinned-
//! release-ZIP automation the full plan describes: that requires pinning
//! a specific release URL/checksum into source (a maintenance liability
//! that goes stale) and downloading a large Java tool during a scan,
//! neither of which can be meaningfully verified here. The module works
//! fully on the native OSV engine without it; a user who already has
//! `dependency-check` on their PATH can still run it through the shared
//! job runner and have its report parsed here — that path is real today.

use serde::{Deserialize, Serialize};

use crate::domain::modules::sca_osv::DepVuln;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DcStatus {
    pub java_available: bool,
    pub java_version: Option<String>,
    pub dc_available: bool,
}

pub fn detect() -> DcStatus {
    let java_available = which::which("java").is_ok();
    let java_version = if java_available { java_version_string() } else { None };
    let dc_available = which::which("dependency-check").is_ok() || which::which("dependency-check.sh").is_ok() || which::which("dependency-check.bat").is_ok();
    DcStatus { java_available, java_version, dc_available }
}

fn java_version_string() -> Option<String> {
    // `java -version` writes to stderr, not stdout.
    let output = std::process::Command::new("java").arg("-version").output().ok()?;
    let text = String::from_utf8_lossy(&output.stderr);
    text.lines().next().map(|s| s.to_string())
}

fn parse_purl(purl: &str) -> Option<(String, String, String)> {
    // pkg:npm/lodash@4.17.20  |  pkg:maven/org.apache/commons@1.0
    let rest = purl.strip_prefix("pkg:")?;
    let (ecosystem_raw, path) = rest.split_once('/')?;
    let (name, version) = path.rsplit_once('@')?;
    let ecosystem = match ecosystem_raw {
        "npm" => "npm",
        "cargo" => "cargo",
        "pypi" => "pip",
        other => other,
    };
    Some((name.to_string(), version.to_string(), ecosystem.to_string()))
}

fn severity_of(vuln: &serde_json::Value) -> String {
    let from_cvss = vuln
        .get("cvssv3")
        .and_then(|v| v.get("baseSeverity"))
        .or_else(|| vuln.get("cvssv2").and_then(|v| v.get("severity")))
        .and_then(|v| v.as_str());
    let raw = from_cvss.or_else(|| vuln.get("severity").and_then(|v| v.as_str())).unwrap_or("MEDIUM");
    match raw.to_ascii_uppercase().as_str() {
        "CRITICAL" => "critical",
        "HIGH" => "high",
        "MEDIUM" | "MODERATE" => "medium",
        "LOW" => "low",
        _ => "medium",
    }
    .to_string()
}

/// Parses a real `dependency-check --format JSON` report into the same
/// `DepVuln` shape the OSV engine produces, so both engines render
/// identically in the shared findings table.
pub fn parse_report(json_text: &str) -> Result<Vec<DepVuln>, String> {
    let report: serde_json::Value = serde_json::from_str(json_text).map_err(|e| format!("invalid Dependency-Check JSON report: {e}"))?;
    let dependencies = report.get("dependencies").and_then(|v| v.as_array()).ok_or_else(|| "report has no 'dependencies' array".to_string())?;

    let mut vulns = Vec::new();
    for dep in dependencies {
        let purl = dep.get("packages").and_then(|v| v.as_array()).and_then(|p| p.first()).and_then(|p| p.get("id")).and_then(|v| v.as_str());
        let (package, version, ecosystem) = purl.and_then(parse_purl).unwrap_or_else(|| {
            let file_name = dep.get("fileName").and_then(|v| v.as_str()).unwrap_or("unknown").to_string();
            (file_name, "unknown".to_string(), "unknown".to_string())
        });

        let Some(dep_vulns) = dep.get("vulnerabilities").and_then(|v| v.as_array()) else { continue };
        for v in dep_vulns {
            let Some(id) = v.get("name").and_then(|x| x.as_str()) else { continue };
            let title = v.get("description").and_then(|x| x.as_str()).map(|s| s.lines().next().unwrap_or(s).to_string()).unwrap_or_else(|| id.to_string());
            let advisory_url = v
                .get("references")
                .and_then(|x| x.as_array())
                .and_then(|refs| refs.first())
                .and_then(|r| r.get("url"))
                .and_then(|x| x.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| format!("https://nvd.nist.gov/vuln/detail/{id}"));

            vulns.push(DepVuln {
                id: id.to_string(),
                package: package.clone(),
                version: version.clone(),
                ecosystem: ecosystem.clone(),
                severity: severity_of(v),
                cvss_vector: None,
                // Dependency-Check's NVD-sourced data doesn't reliably
                // report a "fixed in" version the way GHSA advisories do.
                fixed_version: None,
                title,
                advisory_url,
                source: "owasp-dc".to_string(),
            });
        }
    }
    Ok(vulns)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_report() -> &'static str {
        r#"{
            "reportSchema": "1.1",
            "dependencies": [
                {
                    "fileName": "lodash-4.17.20.tgz",
                    "packages": [{ "id": "pkg:npm/lodash@4.17.20" }],
                    "vulnerabilities": [
                        {
                            "source": "NVD",
                            "name": "CVE-2020-28500",
                            "severity": "MEDIUM",
                            "cvssv3": { "baseScore": 5.3, "baseSeverity": "MEDIUM" },
                            "description": "ReDoS in lodash.\nMore detail here.",
                            "references": [{ "source": "NVD", "url": "https://nvd.nist.gov/vuln/detail/CVE-2020-28500", "name": "CVE-2020-28500" }]
                        }
                    ]
                },
                {
                    "fileName": "clean-package-1.0.0.tgz",
                    "packages": [{ "id": "pkg:npm/clean-package@1.0.0" }]
                }
            ]
        }"#
    }

    #[test]
    fn parse_purl_extracts_name_version_and_ecosystem() {
        assert_eq!(parse_purl("pkg:npm/lodash@4.17.20"), Some(("lodash".to_string(), "4.17.20".to_string(), "npm".to_string())));
        assert_eq!(parse_purl("pkg:pypi/requests@2.28.0"), Some(("requests".to_string(), "2.28.0".to_string(), "pip".to_string())));
    }

    #[test]
    fn parse_purl_rejects_malformed_input() {
        assert_eq!(parse_purl("not-a-purl"), None);
    }

    #[test]
    fn parse_report_extracts_vulnerabilities_with_correct_fields() {
        let vulns = parse_report(sample_report()).unwrap();
        assert_eq!(vulns.len(), 1);
        assert_eq!(vulns[0].id, "CVE-2020-28500");
        assert_eq!(vulns[0].package, "lodash");
        assert_eq!(vulns[0].version, "4.17.20");
        assert_eq!(vulns[0].severity, "medium");
        assert_eq!(vulns[0].source, "owasp-dc");
        assert_eq!(vulns[0].advisory_url, "https://nvd.nist.gov/vuln/detail/CVE-2020-28500");
    }

    #[test]
    fn parse_report_skips_dependencies_with_no_vulnerabilities() {
        let vulns = parse_report(sample_report()).unwrap();
        assert!(vulns.iter().all(|v| v.package != "clean-package"));
    }

    #[test]
    fn parse_report_rejects_invalid_json() {
        assert!(parse_report("not json").is_err());
    }

    #[test]
    fn detect_runs_without_panicking() {
        // We can't assert Java is/isn't installed on the test machine, but
        // this must never panic and must return a coherent struct.
        let status = detect();
        if !status.java_available {
            assert!(status.java_version.is_none());
        }
    }
}
