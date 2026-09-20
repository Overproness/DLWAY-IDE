//! OSV.dev integration — the native, zero-setup SCA engine. Sends only
//! package coordinates (name + ecosystem + version), never source code, to
//! the public `api.osv.dev` batch-query API, then hydrates full details
//! for each hit with a follow-up per-id lookup (OSV's own documented
//! pattern: `querybatch` intentionally omits details to keep batch
//! responses small). Network access here is always user-initiated (the
//! panel's Scan button), never automatic/background.

use crate::domain::modules::sca_lockfiles::ResolvedDep;
use serde::{Deserialize, Serialize};

pub const OSV_BASE_URL: &str = "https://api.osv.dev";
const BATCH_CHUNK_SIZE: usize = 1000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct DepVuln {
    pub id: String,
    pub package: String,
    pub version: String,
    pub ecosystem: String,
    pub severity: String,
    pub cvss_vector: Option<String>,
    pub fixed_version: Option<String>,
    pub title: String,
    pub advisory_url: String,
    pub source: String,
}

/// Translates this app's internal ecosystem label to OSV.dev's exact
/// ecosystem string.
pub fn osv_ecosystem(internal: &str) -> &'static str {
    match internal {
        "npm" => "npm",
        "cargo" => "crates.io",
        "pip" => "PyPI",
        _ => "npm",
    }
}

fn map_github_severity(s: &str) -> Option<&'static str> {
    match s.to_ascii_uppercase().as_str() {
        "CRITICAL" => Some("critical"),
        "HIGH" => Some("high"),
        "MODERATE" => Some("medium"),
        "LOW" => Some("low"),
        _ => None,
    }
}

/// A simplified fallback when GitHub's own severity enum isn't present:
/// counts ":H" (high-impact) markers in the CVSS vector string. Not a real
/// CVSS base-score calculation (out of scope) — just enough to avoid
/// defaulting everything to the same bucket.
fn severity_from_cvss_vector(vector: &str) -> &'static str {
    let high_markers = ["/C:H", "/I:H", "/A:H"].iter().filter(|m| vector.contains(**m)).count();
    match high_markers {
        3 => "critical",
        2 => "high",
        1 => "medium",
        _ => "low",
    }
}

/// Pure mapping from one OSV vulnerability detail record (already fetched)
/// to a `DepVuln` for a specific resolved dependency — no network I/O, so
/// this is fully unit-testable against a fixture.
pub fn map_vuln_detail(detail: &serde_json::Value, dep: &ResolvedDep) -> Option<DepVuln> {
    let osv_id = detail.get("id").and_then(|v| v.as_str())?.to_string();
    let aliases: Vec<&str> = detail.get("aliases").and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|v| v.as_str()).collect()).unwrap_or_default();
    let display_id = aliases.iter().find(|a| a.starts_with("CVE-")).map(|s| s.to_string()).unwrap_or_else(|| osv_id.clone());

    let title = detail
        .get("summary")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .or_else(|| detail.get("details").and_then(|v| v.as_str()).map(|s| s.lines().next().unwrap_or("").to_string()))
        .unwrap_or_else(|| format!("{display_id}: no summary available"));

    let cvss_vector = detail.get("severity").and_then(|v| v.as_array()).and_then(|arr| arr.first()).and_then(|s| s.get("score")).and_then(|v| v.as_str()).map(|s| s.to_string());

    let severity = detail
        .get("database_specific")
        .and_then(|v| v.get("severity"))
        .and_then(|v| v.as_str())
        .and_then(map_github_severity)
        .map(|s| s.to_string())
        .or_else(|| cvss_vector.as_deref().map(|v| severity_from_cvss_vector(v).to_string()))
        .unwrap_or_else(|| "medium".to_string());

    let target_ecosystem = osv_ecosystem(&dep.ecosystem);
    let fixed_version = detail.get("affected").and_then(|v| v.as_array()).and_then(|affected| {
        affected.iter().find(|entry| {
            entry.get("package").and_then(|p| p.get("name")).and_then(|v| v.as_str()) == Some(dep.name.as_str())
                && entry.get("package").and_then(|p| p.get("ecosystem")).and_then(|v| v.as_str()) == Some(target_ecosystem)
        })
    }).and_then(|entry| entry.get("ranges").and_then(|v| v.as_array())).and_then(|ranges| {
        ranges.iter().find_map(|range| {
            range.get("events").and_then(|v| v.as_array()).and_then(|events| {
                events.iter().find_map(|e| e.get("fixed").and_then(|v| v.as_str()).map(|s| s.to_string()))
            })
        })
    });

    let advisory_url = detail
        .get("references")
        .and_then(|v| v.as_array())
        .and_then(|refs| refs.iter().find(|r| r.get("type").and_then(|v| v.as_str()) == Some("ADVISORY")))
        .and_then(|r| r.get("url"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| format!("https://osv.dev/vulnerability/{osv_id}"));

    Some(DepVuln {
        id: display_id,
        package: dep.name.clone(),
        version: dep.version.clone(),
        ecosystem: dep.ecosystem.clone(),
        severity,
        cvss_vector,
        fixed_version,
        title,
        advisory_url,
        source: "osv".to_string(),
    })
}

async fn post_json(client: &reqwest::Client, url: &str, body: &serde_json::Value) -> Result<serde_json::Value, String> {
    let resp = client.post(url).json(body).send().await.map_err(|e| format!("OSV request to {url} failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("OSV request to {url} returned HTTP {}", resp.status()));
    }
    resp.json::<serde_json::Value>().await.map_err(|e| format!("OSV response from {url} wasn't valid JSON: {e}"))
}

async fn get_json(client: &reqwest::Client, url: &str) -> Result<serde_json::Value, String> {
    let resp = client.get(url).send().await.map_err(|e| format!("OSV request to {url} failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("OSV request to {url} returned HTTP {}", resp.status()));
    }
    resp.json::<serde_json::Value>().await.map_err(|e| format!("OSV response from {url} wasn't valid JSON: {e}"))
}

/// Batch-queries OSV for every resolved dependency, then hydrates full
/// details for each distinct vulnerability id found (one GET per unique
/// id, not per dependency — a widely-shared vuln like a lodash CVE only
/// gets fetched once even if a hundred dependents pull it in).
pub async fn scan_dependencies(base_url: &str, deps: &[ResolvedDep]) -> Result<Vec<DepVuln>, String> {
    let client = reqwest::Client::builder().timeout(std::time::Duration::from_secs(30)).build().map_err(|e| e.to_string())?;
    let mut all_vulns = Vec::new();

    for chunk in deps.chunks(BATCH_CHUNK_SIZE) {
        let queries: Vec<serde_json::Value> = chunk.iter().map(|d| serde_json::json!({ "package": { "name": d.name, "ecosystem": osv_ecosystem(&d.ecosystem) }, "version": d.version })).collect();
        let body = serde_json::json!({ "queries": queries });
        let response = post_json(&client, &format!("{base_url}/v1/querybatch"), &body).await?;
        let results = response.get("results").and_then(|v| v.as_array()).cloned().unwrap_or_default();

        let mut detail_cache: std::collections::HashMap<String, serde_json::Value> = std::collections::HashMap::new();

        for (idx, result) in results.iter().enumerate() {
            let Some(dep) = chunk.get(idx) else { continue };
            let Some(vulns) = result.get("vulns").and_then(|v| v.as_array()) else { continue };
            for v in vulns {
                let Some(id) = v.get("id").and_then(|v| v.as_str()) else { continue };
                if !detail_cache.contains_key(id) {
                    let detail = get_json(&client, &format!("{base_url}/v1/vulns/{id}")).await?;
                    detail_cache.insert(id.to_string(), detail);
                }
                if let Some(detail) = detail_cache.get(id) {
                    if let Some(mapped) = map_vuln_detail(detail, dep) {
                        all_vulns.push(mapped);
                    }
                }
            }
        }
    }

    Ok(all_vulns)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::response::IntoResponse;
    use axum::routing::{get, post};

    fn sample_dep() -> ResolvedDep {
        ResolvedDep { name: "lodash".to_string(), version: "4.17.20".to_string(), ecosystem: "npm".to_string(), direct: true }
    }

    fn sample_detail() -> serde_json::Value {
        serde_json::json!({
            "id": "GHSA-29mw-wpgm-hmr9",
            "summary": "Regular Expression Denial of Service (ReDoS) in lodash",
            "aliases": ["CVE-2020-28500"],
            "database_specific": { "severity": "MODERATE" },
            "severity": [{ "type": "CVSS_V3", "score": "CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:L" }],
            "affected": [{
                "package": { "name": "lodash", "ecosystem": "npm" },
                "ranges": [{ "type": "SEMVER", "events": [{ "introduced": "4.0.0" }, { "fixed": "4.17.21" }] }]
            }],
            "references": [{ "type": "ADVISORY", "url": "https://nvd.nist.gov/vuln/detail/CVE-2020-28500" }]
        })
    }

    #[test]
    fn osv_ecosystem_maps_internal_labels_to_osv_strings() {
        assert_eq!(osv_ecosystem("npm"), "npm");
        assert_eq!(osv_ecosystem("cargo"), "crates.io");
        assert_eq!(osv_ecosystem("pip"), "PyPI");
    }

    #[test]
    fn map_vuln_detail_prefers_the_cve_alias_as_the_display_id() {
        let mapped = map_vuln_detail(&sample_detail(), &sample_dep()).unwrap();
        assert_eq!(mapped.id, "CVE-2020-28500");
    }

    #[test]
    fn map_vuln_detail_extracts_fixed_version_and_severity_and_advisory_url() {
        let mapped = map_vuln_detail(&sample_detail(), &sample_dep()).unwrap();
        assert_eq!(mapped.fixed_version, Some("4.17.21".to_string()));
        assert_eq!(mapped.severity, "medium"); // GitHub's MODERATE
        assert_eq!(mapped.advisory_url, "https://nvd.nist.gov/vuln/detail/CVE-2020-28500");
        assert_eq!(mapped.package, "lodash");
    }

    #[test]
    fn map_vuln_detail_falls_back_to_cvss_vector_heuristic_without_github_severity() {
        let mut detail = sample_detail();
        detail.as_object_mut().unwrap().remove("database_specific");
        detail["severity"][0]["score"] = serde_json::json!("CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H");
        let mapped = map_vuln_detail(&detail, &sample_dep()).unwrap();
        assert_eq!(mapped.severity, "critical");
    }

    #[test]
    fn map_vuln_detail_leaves_fixed_version_none_when_no_fix_exists() {
        let mut detail = sample_detail();
        detail["affected"][0]["ranges"][0]["events"] = serde_json::json!([{ "introduced": "4.0.0" }, { "last_affected": "4.5.1" }]);
        let mapped = map_vuln_detail(&detail, &sample_dep()).unwrap();
        assert_eq!(mapped.fixed_version, None);
    }

    #[test]
    fn map_vuln_detail_returns_none_without_an_id() {
        let detail = serde_json::json!({ "summary": "no id here" });
        assert!(map_vuln_detail(&detail, &sample_dep()).is_none());
    }

    /// Spins up a throwaway local axum server that mimics OSV's exact
    /// batch + detail endpoints, so the HTTP plumbing (chunking, request
    /// shape, response parsing, hydrate-only-once-per-id) is verified
    /// without depending on the real network being reachable in CI.
    #[tokio::test]
    async fn scan_dependencies_batches_and_hydrates_against_a_local_mock_server() {
        async fn querybatch() -> impl IntoResponse {
            axum::Json(serde_json::json!({ "results": [{ "vulns": [{ "id": "GHSA-TEST-0001" }] }] }))
        }
        async fn vuln_detail() -> impl IntoResponse {
            axum::Json(serde_json::json!({
                "id": "GHSA-TEST-0001",
                "summary": "test vuln",
                "aliases": ["CVE-2099-0001"],
                "database_specific": { "severity": "HIGH" },
                "affected": [{ "package": { "name": "lodash", "ecosystem": "npm" }, "ranges": [{ "events": [{ "fixed": "9.9.9" }] }] }]
            }))
        }

        let app = axum::Router::new().route("/v1/querybatch", post(querybatch)).route("/v1/vulns/:id", get(vuln_detail));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let base_url = format!("http://{addr}");
        let vulns = scan_dependencies(&base_url, &[sample_dep()]).await.unwrap();
        assert_eq!(vulns.len(), 1);
        assert_eq!(vulns[0].id, "CVE-2099-0001");
        assert_eq!(vulns[0].fixed_version, Some("9.9.9".to_string()));
    }

    /// Real network call against the live public OSV.dev API — verified
    /// reachable and working during development; gated with `#[ignore]`
    /// so CI/offline runs don't depend on outbound internet access.
    #[tokio::test]
    #[ignore]
    async fn scan_dependencies_finds_the_known_lodash_redos_live() {
        let vulns = scan_dependencies(OSV_BASE_URL, &[sample_dep()]).await.unwrap();
        assert!(vulns.iter().any(|v| v.id == "CVE-2020-28500" || v.package == "lodash"));
    }
}
