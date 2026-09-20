//! Lockfile parsers — one function per ecosystem, each resolving to a flat
//! `(name, version, ecosystem, direct)` list. Covers npm (package-lock.json
//! v2/v3), yarn classic (yarn.lock v1), Cargo (Cargo.lock, cross-referenced
//! against Cargo.toml for direct/transitive), and Python (requirements.txt
//! exact pins, poetry.lock). pnpm and go.sum are documented v1 gaps — same
//! spirit as db_optimizer.rs's MySQL-unsupported decision: an honest scope
//! cut, not silently wrong output.

use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ResolvedDep {
    pub name: String,
    pub version: String,
    /// Internal ecosystem label: "npm" | "cargo" | "pip". Translate to
    /// OSV.dev's exact ecosystem strings at query time (see `sca_osv.rs`).
    pub ecosystem: String,
    pub direct: bool,
}

pub fn parse_npm_lock(content: &str) -> Result<Vec<ResolvedDep>, String> {
    let json: serde_json::Value = serde_json::from_str(content).map_err(|e| format!("invalid package-lock.json: {e}"))?;
    let packages = json.get("packages").and_then(|v| v.as_object()).ok_or_else(|| "not a v2/v3 package-lock.json (missing top-level 'packages' map)".to_string())?;

    let mut direct_names: HashSet<String> = HashSet::new();
    if let Some(root) = packages.get("") {
        for key in ["dependencies", "devDependencies", "optionalDependencies"] {
            if let Some(obj) = root.get(key).and_then(|v| v.as_object()) {
                direct_names.extend(obj.keys().cloned());
            }
        }
    }

    let mut deps = Vec::new();
    for (path, info) in packages {
        if path.is_empty() {
            continue; // the root package itself
        }
        let Some(version) = info.get("version").and_then(|v| v.as_str()) else { continue };
        let name = path.rsplit("node_modules/").next().unwrap_or(path).to_string();
        let direct = direct_names.contains(&name);
        deps.push(ResolvedDep { name, version: version.to_string(), ecosystem: "npm".to_string(), direct });
    }
    Ok(deps)
}

/// Yarn classic (v1) lockfile — a custom, non-JSON/TOML/YAML format: blocks
/// separated by blank lines, each starting with one or more comma-separated
/// `name@range` specs followed by an indented body containing `version "X"`.
pub fn parse_yarn_lock(content: &str) -> Result<Vec<ResolvedDep>, String> {
    let mut deps = Vec::new();
    let mut current_name: Option<String> = None;

    for line in content.lines() {
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if !line.starts_with(' ') && !line.starts_with('\t') {
            // A new block header, e.g. `lodash@^4.17.19, lodash@^4.17.0:` or
            // a quoted scoped spec like `"@babel/core@^7.0.0":`.
            let first_spec = line.trim_end_matches(':').split(',').next().unwrap_or("").trim().trim_matches('"');
            // Package name is everything before the LAST '@' (scoped
            // packages like `@babel/core@^7.0.0` have a leading '@' too).
            let name = if let Some(rest) = first_spec.strip_prefix('@') {
                rest.rfind('@').map(|i| format!("@{}", &rest[..i])).unwrap_or_default()
            } else {
                first_spec.rfind('@').map(|i| first_spec[..i].to_string()).unwrap_or_default()
            };
            current_name = if name.is_empty() { None } else { Some(name) };
        } else if let Some(rest) = line.trim().strip_prefix("version ") {
            if let Some(name) = current_name.take() {
                let version = rest.trim_matches('"').to_string();
                deps.push(ResolvedDep { name, version, ecosystem: "npm".to_string(), direct: false });
            }
        }
    }
    Ok(deps)
}

/// Shared parser for the `[[package]]` / `name` / `version` shape common to
/// both Cargo.lock and poetry.lock.
fn parse_toml_package_list(content: &str, ecosystem: &str) -> Result<Vec<ResolvedDep>, String> {
    let value: toml::Value = toml::from_str(content).map_err(|e| format!("invalid TOML lockfile: {e}"))?;
    let packages = value.get("package").and_then(|v| v.as_array()).ok_or_else(|| "no [[package]] entries found".to_string())?;

    let mut deps = Vec::new();
    for pkg in packages {
        let (Some(name), Some(version)) = (pkg.get("name").and_then(|v| v.as_str()), pkg.get("version").and_then(|v| v.as_str())) else { continue };
        deps.push(ResolvedDep { name: name.to_string(), version: version.to_string(), ecosystem: ecosystem.to_string(), direct: false });
    }
    Ok(deps)
}

/// Cargo.lock, cross-referenced against the sibling `Cargo.toml` (if
/// found at `manifest_dir`) so direct dependencies are correctly flagged
/// rather than defaulting every entry to transitive.
pub fn parse_cargo_lock(content: &str, manifest_dir: Option<&Path>) -> Result<Vec<ResolvedDep>, String> {
    let mut deps = parse_toml_package_list(content, "cargo")?;

    let direct_names: HashSet<String> = manifest_dir
        .and_then(|dir| std::fs::read_to_string(dir.join("Cargo.toml")).ok())
        .and_then(|s| s.parse::<toml::Value>().ok())
        .map(|manifest| {
            let mut names = HashSet::new();
            for key in ["dependencies", "dev-dependencies", "build-dependencies"] {
                if let Some(table) = manifest.get(key).and_then(|v| v.as_table()) {
                    names.extend(table.keys().cloned());
                }
            }
            names
        })
        .unwrap_or_default();

    if !direct_names.is_empty() {
        for dep in &mut deps {
            dep.direct = direct_names.contains(&dep.name);
        }
    }
    Ok(deps)
}

pub fn parse_poetry_lock(content: &str) -> Result<Vec<ResolvedDep>, String> {
    parse_toml_package_list(content, "pip")
}

/// `requirements.txt` exact pins (`name==version`) — range specifiers
/// (`>=`, `~=`, etc.) are ambiguous without a resolved lock, so they're
/// skipped rather than guessed at (matches the plan's documented edge
/// case: version ranges need a real lockfile for accuracy).
pub fn parse_requirements_txt(content: &str) -> Vec<ResolvedDep> {
    let mut deps = Vec::new();
    for raw_line in content.lines() {
        let line = raw_line.split('#').next().unwrap_or("").trim();
        if line.is_empty() || line.starts_with('-') {
            continue;
        }
        if let Some((name, version)) = line.split_once("==") {
            let name = name.trim().to_string();
            let version = version.trim().split(&[';', ' '][..]).next().unwrap_or("").to_string();
            if !name.is_empty() && !version.is_empty() {
                deps.push(ResolvedDep { name, version, ecosystem: "pip".to_string(), direct: true });
            }
        }
    }
    deps
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn parses_npm_v3_lockfile_and_flags_direct_deps() {
        let content = r#"{
            "name": "app",
            "lockfileVersion": 3,
            "packages": {
                "": { "dependencies": { "lodash": "^4.17.21" } },
                "node_modules/lodash": { "version": "4.17.21" },
                "node_modules/lodash/node_modules/nested-thing": { "version": "1.0.0" }
            }
        }"#;
        let deps = parse_npm_lock(content).unwrap();
        assert_eq!(deps.len(), 2);
        let lodash = deps.iter().find(|d| d.name == "lodash").unwrap();
        assert_eq!(lodash.version, "4.17.21");
        assert!(lodash.direct);
        let nested = deps.iter().find(|d| d.name == "nested-thing").unwrap();
        assert!(!nested.direct);
    }

    #[test]
    fn rejects_a_v1_lockfile_missing_packages_map() {
        let content = r#"{ "name": "app", "lockfileVersion": 1, "dependencies": {} }"#;
        assert!(parse_npm_lock(content).is_err());
    }

    #[test]
    fn parses_yarn_classic_lockfile() {
        let content = "# yarn lockfile v1\n\n\nlodash@^4.17.19, lodash@^4.17.0:\n  version \"4.17.21\"\n  resolved \"https://registry.yarnpkg.com/lodash/-/lodash-4.17.21.tgz\"\n  integrity sha512-abc\n\n\"@babel/core@^7.0.0\":\n  version \"7.20.0\"\n  resolved \"https://registry.yarnpkg.com/@babel/core/-/core-7.20.0.tgz\"\n";
        let deps = parse_yarn_lock(content).unwrap();
        assert_eq!(deps.len(), 2);
        assert!(deps.iter().any(|d| d.name == "lodash" && d.version == "4.17.21"));
        assert!(deps.iter().any(|d| d.name == "@babel/core" && d.version == "7.20.0"));
    }

    #[test]
    fn parses_cargo_lock_without_manifest_all_transitive() {
        let content = "[[package]]\nname = \"serde\"\nversion = \"1.0.100\"\n\n[[package]]\nname = \"libc\"\nversion = \"0.2.100\"\n";
        let deps = parse_cargo_lock(content, None).unwrap();
        assert_eq!(deps.len(), 2);
        assert!(deps.iter().all(|d| !d.direct && d.ecosystem == "cargo"));
    }

    #[test]
    fn parses_cargo_lock_and_flags_direct_deps_from_cargo_toml() {
        let dir = tempdir().unwrap();
        std::fs::write(dir.path().join("Cargo.toml"), "[package]\nname = \"app\"\nversion = \"0.1.0\"\n\n[dependencies]\nserde = \"1\"\n").unwrap();
        let lock = "[[package]]\nname = \"serde\"\nversion = \"1.0.100\"\n\n[[package]]\nname = \"libc\"\nversion = \"0.2.100\"\n";
        let deps = parse_cargo_lock(lock, Some(dir.path())).unwrap();
        let serde = deps.iter().find(|d| d.name == "serde").unwrap();
        assert!(serde.direct);
        let libc = deps.iter().find(|d| d.name == "libc").unwrap();
        assert!(!libc.direct);
    }

    #[test]
    fn parses_poetry_lock() {
        let content = "[[package]]\nname = \"requests\"\nversion = \"2.28.0\"\n";
        let deps = parse_poetry_lock(content).unwrap();
        assert_eq!(deps, vec![ResolvedDep { name: "requests".to_string(), version: "2.28.0".to_string(), ecosystem: "pip".to_string(), direct: false }]);
    }

    #[test]
    fn parses_requirements_txt_exact_pins_and_skips_ranges() {
        let content = "# a comment\nrequests==2.28.0\nflask>=2.0\nnumpy==1.24.0 ; python_version >= '3.8'\n-e ./local-pkg\n";
        let deps = parse_requirements_txt(content);
        assert_eq!(deps.len(), 2);
        assert!(deps.iter().any(|d| d.name == "requests" && d.version == "2.28.0"));
        assert!(deps.iter().any(|d| d.name == "numpy" && d.version == "1.24.0"));
        assert!(deps.iter().all(|d| d.direct));
    }
}
