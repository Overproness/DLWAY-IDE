//! CDN Configurator — cache policy storage, parsing of existing configs
//! (`_headers`, `vercel.json`) into the shared rule model with lint
//! findings, guarded file writes, and an opt-in live header check.
//!
//! Generation (policy -> `_headers`/Cloudflare Transform Rules/VCL/
//! `vercel.json` text) deliberately lives in the frontend (pure TS,
//! `application/modules/cdnConfigurator/service.ts`) — it's string
//! templating with zero I/O, so it belongs in the fastest edit loop. This
//! file only does the things that need the backend: file I/O, parsing,
//! and network. See catalog/plans/13-cdn-configurator.md.

use crate::domain::extensions::module_registry;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
pub struct CacheRule {
    pub pattern: String,
    pub visibility: String, // "public" | "private"
    pub no_store: bool,
    pub no_cache: bool,
    pub max_age: Option<i64>,
    pub s_maxage: Option<i64>,
    pub immutable: bool,
    pub stale_while_revalidate: Option<i64>,
    pub vary: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct CachePolicy {
    pub rules: Vec<CacheRule>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GeneratedFile {
    pub target: String,
    pub path: String,
    pub content: String,
    pub language: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HeaderLint {
    pub rule: String,
    pub severity: String, // "warning" | "info"
    pub message: String,
    pub line: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ParsedExisting {
    pub rules: Vec<CacheRule>,
    pub lint: Vec<HeaderLint>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LiveCheckResult {
    pub url: String,
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub cache_state: Option<String>,
}

// --- policy storage (workspace-scoped, committable) ---------------------

fn policy_path(root: &Path) -> PathBuf {
    module_registry::module_data_dir_workspace(root, "cdn-configurator").join("policy.json")
}

pub fn policy_get(root: &Path) -> CachePolicy {
    std::fs::read_to_string(policy_path(root)).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

pub fn policy_save(root: &Path, policy: &CachePolicy) -> Result<(), String> {
    let path = policy_path(root);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(policy).map_err(|e| e.to_string())?;
    std::fs::write(path, json).map_err(|e| e.to_string())
}

// --- guarded file writes -------------------------------------------------

fn lexically_normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            std::path::Component::ParentDir => {
                out.pop();
            }
            std::path::Component::CurDir => {}
            other => out.push(other.as_os_str()),
        }
    }
    out
}

fn guarded_path(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let root_norm = lexically_normalize(root);
    let candidate = lexically_normalize(&root.join(rel));
    if !candidate.starts_with(&root_norm) {
        return Err("path must stay inside the workspace root".to_string());
    }
    Ok(candidate)
}

/// Reads an existing config file (guarded to the workspace) and parses it
/// as `vercel.json` (`.json` extension) or a Netlify/Cloudflare-Pages
/// `_headers` file (anything else).
pub fn read_existing(root: &Path, path: &str) -> Result<ParsedExisting, String> {
    let full = guarded_path(root, path)?;
    let text = std::fs::read_to_string(&full).map_err(|e| e.to_string())?;
    if path.ends_with(".json") {
        parse_vercel_json(&text)
    } else {
        Ok(parse_headers_file(&text))
    }
}

/// Writes generated files atomically (temp file + rename), confined to the
/// workspace. The frontend is responsible for the diff-confirmation UX
/// before calling this — by the time this runs, the user has approved it.
pub fn write_files(root: &Path, files: &[GeneratedFile]) -> Result<Vec<String>, String> {
    let mut written = Vec::with_capacity(files.len());
    for f in files {
        let full = guarded_path(root, &f.path)?;
        if let Some(parent) = full.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let tmp = full.with_extension("dlway_tmp");
        std::fs::write(&tmp, &f.content).map_err(|e| e.to_string())?;
        std::fs::rename(&tmp, &full).map_err(|e| e.to_string())?;
        written.push(f.path.clone());
    }
    Ok(written)
}

// --- parsing existing configs -------------------------------------------

fn cache_rule_from_directives(pattern: &str, value: &str) -> CacheRule {
    let mut rule = CacheRule { pattern: pattern.to_string(), visibility: "public".to_string(), ..Default::default() };
    for part in value.split(',') {
        let part = part.trim();
        let lower = part.to_ascii_lowercase();
        if lower == "public" {
            rule.visibility = "public".to_string();
        } else if lower == "private" {
            rule.visibility = "private".to_string();
        } else if lower == "no-store" {
            rule.no_store = true;
        } else if lower == "no-cache" {
            rule.no_cache = true;
        } else if lower == "immutable" {
            rule.immutable = true;
        } else if let Some(v) = lower.strip_prefix("max-age=") {
            rule.max_age = v.parse().ok();
        } else if let Some(v) = lower.strip_prefix("s-maxage=") {
            rule.s_maxage = v.parse().ok();
        } else if let Some(v) = lower.strip_prefix("stale-while-revalidate=") {
            rule.stale_while_revalidate = v.parse().ok();
        }
    }
    rule
}

/// Parses a Netlify/Cloudflare-Pages style `_headers` file: blank-line
/// separated blocks, an unindented path pattern line followed by indented
/// `Header: value` lines.
pub fn parse_headers_file(text: &str) -> ParsedExisting {
    let mut rules = Vec::new();
    let mut current_pattern: Option<String> = None;
    let mut current_vary: Vec<String> = Vec::new();
    let mut current_cache_control: Option<String> = None;

    let flush = |pattern: &Option<String>, cache_control: &Option<String>, vary: &[String], rules: &mut Vec<CacheRule>| {
        if let Some(p) = pattern {
            if let Some(cc) = cache_control {
                let mut rule = cache_rule_from_directives(p, cc);
                if !vary.is_empty() {
                    rule.vary = Some(vary.to_vec());
                }
                rules.push(rule);
            }
        }
    };

    for raw_line in text.lines() {
        let line = raw_line.trim_end();
        if line.trim().is_empty() {
            flush(&current_pattern, &current_cache_control, &current_vary, &mut rules);
            current_pattern = None;
            current_cache_control = None;
            current_vary.clear();
            continue;
        }
        if !raw_line.starts_with(' ') && !raw_line.starts_with('\t') {
            flush(&current_pattern, &current_cache_control, &current_vary, &mut rules);
            current_cache_control = None;
            current_vary.clear();
            current_pattern = Some(line.trim().to_string());
            continue;
        }
        if let Some((key, value)) = line.trim().split_once(':') {
            if key.trim().eq_ignore_ascii_case("cache-control") {
                current_cache_control = Some(value.trim().to_string());
            } else if key.trim().eq_ignore_ascii_case("vary") {
                current_vary = value.split(',').map(|s| s.trim().to_string()).collect();
            }
        }
    }
    flush(&current_pattern, &current_cache_control, &current_vary, &mut rules);

    let lint = lint_rules(&rules);
    ParsedExisting { rules, lint }
}

/// Parses a `vercel.json` `headers` array into the same rule model.
pub fn parse_vercel_json(text: &str) -> Result<ParsedExisting, String> {
    let value: serde_json::Value = serde_json::from_str(text).map_err(|e| format!("couldn't parse vercel.json: {e}"))?;
    let mut rules = Vec::new();
    if let Some(entries) = value.get("headers").and_then(|v| v.as_array()) {
        for entry in entries {
            let Some(source) = entry.get("source").and_then(|v| v.as_str()) else { continue };
            let Some(header_list) = entry.get("headers").and_then(|v| v.as_array()) else { continue };
            let mut cache_control = None;
            let mut vary = Vec::new();
            for h in header_list {
                let key = h.get("key").and_then(|v| v.as_str()).unwrap_or_default();
                let val = h.get("value").and_then(|v| v.as_str()).unwrap_or_default();
                if key.eq_ignore_ascii_case("cache-control") {
                    cache_control = Some(val.to_string());
                } else if key.eq_ignore_ascii_case("vary") {
                    vary = val.split(',').map(|s| s.trim().to_string()).collect();
                }
            }
            if let Some(cc) = cache_control {
                let mut rule = cache_rule_from_directives(source, &cc);
                if !vary.is_empty() {
                    rule.vary = Some(vary);
                }
                rules.push(rule);
            }
        }
    }
    let lint = lint_rules(&rules);
    Ok(ParsedExisting { rules, lint })
}

// --- lint -----------------------------------------------------------

fn pattern_stem(pattern: &str) -> &str {
    pattern.split('*').next().unwrap_or(pattern)
}

fn patterns_overlap(a: &str, b: &str) -> bool {
    if a == b {
        return false; // exact duplicates aren't a shadowing concern here
    }
    let sa = pattern_stem(a);
    let sb = pattern_stem(b);
    !sa.is_empty() && (sa.starts_with(sb) || sb.starts_with(sa))
}

fn looks_like_html(pattern: &str) -> bool {
    pattern.ends_with(".html") || pattern.ends_with('/') || pattern == "/*"
}

fn looks_compressible(pattern: &str) -> bool {
    [".js", ".css", ".html", ".json", ".svg"].iter().any(|ext| pattern.ends_with(ext))
}

/// Rule-level lint: overlapping/shadowed patterns, contradictory
/// no-store+max-age, immutable on a non-wildcarded (likely non-hashed)
/// path, long TTL on HTML, and missing `Vary: Accept-Encoding` on
/// compressible types.
pub fn lint_rules(rules: &[CacheRule]) -> Vec<HeaderLint> {
    let mut out = Vec::new();

    for i in 0..rules.len() {
        for j in (i + 1)..rules.len() {
            if patterns_overlap(&rules[i].pattern, &rules[j].pattern) {
                out.push(HeaderLint {
                    rule: rules[j].pattern.clone(),
                    severity: "warning".to_string(),
                    message: format!("pattern `{}` may be shadowed by the earlier rule `{}` — order matters", rules[j].pattern, rules[i].pattern),
                    line: Some(j as i64),
                });
            }
        }
    }

    for (i, rule) in rules.iter().enumerate() {
        if rule.no_store && (rule.max_age.is_some() || rule.s_maxage.is_some()) {
            out.push(HeaderLint {
                rule: rule.pattern.clone(),
                severity: "warning".to_string(),
                message: "no-store combined with max-age is contradictory — no-store wins but the max-age is misleading".to_string(),
                line: Some(i as i64),
            });
        }
        if rule.immutable && !rule.pattern.contains('*') {
            out.push(HeaderLint {
                rule: rule.pattern.clone(),
                severity: "info".to_string(),
                message: "immutable requires content-hashed filenames to be safe — this pattern doesn't look wildcarded".to_string(),
                line: Some(i as i64),
            });
        }
        if looks_like_html(&rule.pattern) {
            if let Some(max_age) = rule.max_age {
                if max_age > 300 && !rule.no_cache {
                    out.push(HeaderLint {
                        rule: rule.pattern.clone(),
                        severity: "warning".to_string(),
                        message: format!("long TTL ({max_age}s) on an HTML path may serve a stale page after a deploy"),
                        line: Some(i as i64),
                    });
                }
            }
        }
        if looks_compressible(&rule.pattern) {
            let has_vary_accept_encoding = rule.vary.as_ref().map(|v| v.iter().any(|h| h.eq_ignore_ascii_case("Accept-Encoding"))).unwrap_or(false);
            if !has_vary_accept_encoding {
                out.push(HeaderLint {
                    rule: rule.pattern.clone(),
                    severity: "info".to_string(),
                    message: "consider `Vary: Accept-Encoding` on compressible content so cached Brotli/gzip variants aren't served to clients that don't accept them".to_string(),
                    line: Some(i as i64),
                });
            }
        }
    }

    out
}

// --- live check -----------------------------------------------------

const CACHE_HEADER_NAMES: &[&str] = &["cache-control", "age", "etag", "vary", "cf-cache-status", "x-cache", "surrogate-control"];

/// Fetches a URL (HEAD, falling back to a ranged GET if HEAD isn't
/// supported) and reports the cache-relevant response headers. User-
/// initiated, http(s)-only, limited redirects — same trust model as the
/// API Docs module's "try it" console (no private-IP/DNS-rebinding guard
/// beyond that; this is a developer tool operating on a URL the user
/// already chose, not an untrusted-input surface).
pub async fn live_check(url: &str) -> Result<LiveCheckResult, String> {
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err("only http:// and https:// URLs are allowed".to_string());
    }

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::limited(5))
        .build()
        .map_err(|e| e.to_string())?;

    let head_result = client.head(url).send().await;
    let needs_get_fallback = matches!(&head_result, Err(_)) || head_result.as_ref().map(|r| r.status() == reqwest::StatusCode::METHOD_NOT_ALLOWED).unwrap_or(false);

    let resp = if needs_get_fallback {
        client.get(url).header("Range", "bytes=0-0").send().await.map_err(|e| e.to_string())?
    } else {
        head_result.map_err(|e| e.to_string())?
    };

    let status = resp.status().as_u16();
    let headers: Vec<(String, String)> = resp
        .headers()
        .iter()
        .filter(|(k, _)| CACHE_HEADER_NAMES.contains(&k.as_str().to_ascii_lowercase().as_str()))
        .map(|(k, v)| (k.to_string(), v.to_str().unwrap_or("").to_string()))
        .collect();

    let cache_state = headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case("cf-cache-status"))
        .or_else(|| headers.iter().find(|(k, _)| k.eq_ignore_ascii_case("x-cache")))
        .map(|(_, v)| v.clone());

    Ok(LiveCheckResult { url: url.to_string(), status, headers, cache_state })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_headers_file_reads_pattern_and_cache_control() {
        let text = "/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n\n/*.html\n  Cache-Control: no-cache\n";
        let parsed = parse_headers_file(text);
        assert_eq!(parsed.rules.len(), 2);
        assert_eq!(parsed.rules[0].pattern, "/assets/*");
        assert_eq!(parsed.rules[0].max_age, Some(31536000));
        assert!(parsed.rules[0].immutable);
        assert!(parsed.rules[1].no_cache);
    }

    #[test]
    fn parse_headers_file_reads_vary() {
        let text = "/api/*\n  Cache-Control: private, no-store\n  Vary: Accept-Encoding, Origin\n";
        let parsed = parse_headers_file(text);
        assert_eq!(parsed.rules[0].vary, Some(vec!["Accept-Encoding".to_string(), "Origin".to_string()]));
    }

    #[test]
    fn parse_headers_file_ignores_blocks_without_cache_control() {
        let text = "/foo\n  X-Custom: 1\n";
        let parsed = parse_headers_file(text);
        assert!(parsed.rules.is_empty());
    }

    #[test]
    fn parse_vercel_json_reads_headers_array() {
        let text = r#"{
            "headers": [
                { "source": "/assets/(.*)", "headers": [{ "key": "Cache-Control", "value": "public, max-age=31536000, immutable" }] }
            ]
        }"#;
        let parsed = parse_vercel_json(text).unwrap();
        assert_eq!(parsed.rules.len(), 1);
        assert_eq!(parsed.rules[0].pattern, "/assets/(.*)");
        assert!(parsed.rules[0].immutable);
    }

    #[test]
    fn parse_vercel_json_rejects_malformed_json() {
        assert!(parse_vercel_json("not json").is_err());
    }

    #[test]
    fn lint_flags_the_four_seeded_anti_patterns() {
        let rules = vec![
            CacheRule { pattern: "/assets/*".to_string(), visibility: "public".to_string(), max_age: Some(31536000), immutable: true, ..Default::default() },
            CacheRule { pattern: "/assets/*.js".to_string(), visibility: "public".to_string(), max_age: Some(31536000), ..Default::default() },
            CacheRule { pattern: "/logo.png".to_string(), visibility: "public".to_string(), immutable: true, ..Default::default() },
            CacheRule { pattern: "/api/*".to_string(), visibility: "private".to_string(), no_store: true, max_age: Some(60), ..Default::default() },
            CacheRule { pattern: "/*.html".to_string(), visibility: "public".to_string(), max_age: Some(86400), ..Default::default() },
        ];
        let lint = lint_rules(&rules);

        assert!(lint.iter().any(|l| l.message.contains("shadowed")), "expected an overlap warning: {lint:?}");
        assert!(lint.iter().any(|l| l.rule == "/logo.png" && l.message.contains("hashed")), "expected an immutable-without-hash info: {lint:?}");
        assert!(lint.iter().any(|l| l.rule == "/api/*" && l.message.contains("contradictory")), "expected a no-store+max-age warning: {lint:?}");
        assert!(lint.iter().any(|l| l.rule == "/*.html" && l.message.contains("stale")), "expected an HTML long-TTL warning: {lint:?}");
    }

    #[test]
    fn lint_flags_missing_vary_on_compressible_types() {
        let rules = vec![CacheRule { pattern: "/*.css".to_string(), visibility: "public".to_string(), max_age: Some(3600), ..Default::default() }];
        let lint = lint_rules(&rules);
        assert!(lint.iter().any(|l| l.message.contains("Vary")));
    }

    #[test]
    fn lint_does_not_flag_a_clean_policy() {
        let rules = vec![CacheRule {
            pattern: "/assets/*".to_string(),
            visibility: "public".to_string(),
            max_age: Some(31536000),
            immutable: true,
            vary: Some(vec!["Accept-Encoding".to_string()]),
            ..Default::default()
        }];
        assert!(lint_rules(&rules).is_empty());
    }

    #[test]
    fn read_existing_rejects_paths_outside_the_workspace() {
        let dir = tempfile::tempdir().unwrap();
        let err = read_existing(dir.path(), "../outside/_headers").unwrap_err();
        assert!(err.contains("workspace root"));
    }

    #[test]
    fn read_existing_dispatches_by_extension() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("_headers"), "/*\n  Cache-Control: no-cache\n").unwrap();
        std::fs::write(dir.path().join("vercel.json"), r#"{"headers":[{"source":"/*","headers":[{"key":"Cache-Control","value":"no-cache"}]}]}"#).unwrap();

        let headers_parsed = read_existing(dir.path(), "_headers").unwrap();
        assert_eq!(headers_parsed.rules.len(), 1);
        let json_parsed = read_existing(dir.path(), "vercel.json").unwrap();
        assert_eq!(json_parsed.rules.len(), 1);
    }

    #[test]
    fn write_files_rejects_paths_outside_the_workspace() {
        let dir = tempfile::tempdir().unwrap();
        let files = vec![GeneratedFile { target: "headers".to_string(), path: "../outside.txt".to_string(), content: "x".to_string(), language: "text".to_string() }];
        let err = write_files(dir.path(), &files).unwrap_err();
        assert!(err.contains("workspace root"));
    }

    #[test]
    fn write_files_writes_and_creates_parent_dirs() {
        let dir = tempfile::tempdir().unwrap();
        let files = vec![GeneratedFile { target: "headers".to_string(), path: "public/_headers".to_string(), content: "/* \n  Cache-Control: no-cache\n".to_string(), language: "text".to_string() }];
        let written = write_files(dir.path(), &files).unwrap();
        assert_eq!(written, vec!["public/_headers".to_string()]);
        assert!(dir.path().join("public/_headers").is_file());
    }

    #[test]
    fn policy_roundtrips_through_disk() {
        let dir = tempfile::tempdir().unwrap();
        let policy = CachePolicy { rules: vec![CacheRule { pattern: "/*".to_string(), visibility: "public".to_string(), ..Default::default() }] };
        policy_save(dir.path(), &policy).unwrap();
        let loaded = policy_get(dir.path());
        assert_eq!(loaded.rules.len(), 1);
        assert_eq!(loaded.rules[0].pattern, "/*");
    }

    #[test]
    fn policy_get_is_empty_when_absent() {
        let dir = tempfile::tempdir().unwrap();
        assert!(policy_get(dir.path()).rules.is_empty());
    }

    #[test]
    fn live_check_rejects_non_http_schemes() {
        let result = tokio::runtime::Runtime::new().unwrap().block_on(live_check("ftp://example.com"));
        assert!(result.is_err());
    }

    // Spins up a throwaway local axum server returning crafted cache
    // headers, then exercises the real HTTP client path against it — no
    // external network access needed, so this runs by default (not
    // `#[ignore]`d).
    #[tokio::test]
    async fn live_check_extracts_cache_headers_from_a_local_server() {
        use axum::response::IntoResponse;
        use axum::routing::get;

        async fn handler() -> impl IntoResponse {
            let mut headers = axum::http::HeaderMap::new();
            headers.insert("Cache-Control", "public, max-age=31536000, immutable".parse().unwrap());
            headers.insert("CF-Cache-Status", "HIT".parse().unwrap());
            headers.insert("Vary", "Accept-Encoding".parse().unwrap());
            headers.insert("X-Unrelated", "should-not-appear".parse().unwrap());
            (headers, "ok")
        }

        let app = axum::Router::new().route("/asset.js", get(handler));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let url = format!("http://{addr}/asset.js");
        let result = live_check(&url).await.unwrap();

        assert_eq!(result.status, 200);
        assert_eq!(result.cache_state.as_deref(), Some("HIT"));
        assert!(result.headers.iter().any(|(k, v)| k.eq_ignore_ascii_case("cache-control") && v.contains("immutable")));
        assert!(!result.headers.iter().any(|(k, _)| k.eq_ignore_ascii_case("x-unrelated")));
    }
}
