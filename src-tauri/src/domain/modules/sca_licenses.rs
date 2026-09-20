//! License inventory — a bonus feature over `node_modules/*/package.json`'s
//! `license` field (npm's only realistic source for this without adding a
//! full SPDX-parsing dependency). Cargo/pip license inventories aren't
//! implemented in v1 (documented gap, same spirit as the lockfile
//! coverage notes).

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LicenseInventory {
    pub counts: HashMap<String, i64>,
    pub copyleft: Vec<String>,
}

const COPYLEFT_LICENSES: &[&str] = &["GPL-2.0", "GPL-3.0", "AGPL-3.0", "LGPL-2.1", "LGPL-3.0", "GPL-2.0-only", "GPL-3.0-only", "AGPL-3.0-only"];

fn license_string_of(pkg_json: &serde_json::Value) -> Option<String> {
    if let Some(s) = pkg_json.get("license").and_then(|v| v.as_str()) {
        return Some(s.to_string());
    }
    // Legacy `licenses: [{ type: "MIT" }]` array form.
    pkg_json.get("licenses").and_then(|v| v.as_array()).and_then(|arr| arr.first()).and_then(|l| l.get("type")).and_then(|v| v.as_str()).map(|s| s.to_string())
}

pub fn scan_node_modules_licenses(root: &Path) -> LicenseInventory {
    let mut counts: HashMap<String, i64> = HashMap::new();
    let node_modules = root.join("node_modules");

    if let Ok(entries) = std::fs::read_dir(&node_modules) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            if let Some(scope) = name.strip_prefix('@') {
                let _ = scope;
                if let Ok(scoped_entries) = std::fs::read_dir(&path) {
                    for scoped in scoped_entries.flatten() {
                        record_license(&scoped.path(), &mut counts);
                    }
                }
                continue;
            }
            record_license(&path, &mut counts);
        }
    }

    let copyleft: Vec<String> = counts.keys().filter(|l| COPYLEFT_LICENSES.contains(&l.as_str())).cloned().collect();
    LicenseInventory { counts, copyleft }
}

fn record_license(package_dir: &Path, counts: &mut HashMap<String, i64>) {
    let Ok(content) = std::fs::read_to_string(package_dir.join("package.json")) else { return };
    let Ok(json) = serde_json::from_str::<serde_json::Value>(&content) else { return };
    let license = license_string_of(&json).unwrap_or_else(|| "unknown".to_string());
    *counts.entry(license).or_insert(0) += 1;
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn write_package(dir: &Path, name: &str, license_json: &str) {
        let pkg_dir = dir.join("node_modules").join(name);
        std::fs::create_dir_all(&pkg_dir).unwrap();
        std::fs::write(pkg_dir.join("package.json"), license_json).unwrap();
    }

    #[test]
    fn counts_licenses_across_packages() {
        let dir = tempdir().unwrap();
        write_package(dir.path(), "a", r#"{"name":"a","license":"MIT"}"#);
        write_package(dir.path(), "b", r#"{"name":"b","license":"MIT"}"#);
        write_package(dir.path(), "c", r#"{"name":"c","license":"GPL-3.0"}"#);

        let inventory = scan_node_modules_licenses(dir.path());
        assert_eq!(inventory.counts.get("MIT"), Some(&2));
        assert_eq!(inventory.counts.get("GPL-3.0"), Some(&1));
        assert!(inventory.copyleft.contains(&"GPL-3.0".to_string()));
    }

    #[test]
    fn handles_scoped_packages() {
        let dir = tempdir().unwrap();
        let scoped_dir = dir.path().join("node_modules").join("@babel").join("core");
        std::fs::create_dir_all(&scoped_dir).unwrap();
        std::fs::write(scoped_dir.join("package.json"), r#"{"name":"@babel/core","license":"MIT"}"#).unwrap();

        let inventory = scan_node_modules_licenses(dir.path());
        assert_eq!(inventory.counts.get("MIT"), Some(&1));
    }

    #[test]
    fn missing_license_field_counts_as_unknown() {
        let dir = tempdir().unwrap();
        write_package(dir.path(), "no-license-pkg", r#"{"name":"no-license-pkg"}"#);

        let inventory = scan_node_modules_licenses(dir.path());
        assert_eq!(inventory.counts.get("unknown"), Some(&1));
    }

    #[test]
    fn no_node_modules_directory_returns_empty_inventory() {
        let dir = tempdir().unwrap();
        let inventory = scan_node_modules_licenses(dir.path());
        assert!(inventory.counts.is_empty());
    }

    #[test]
    fn supports_legacy_licenses_array_form() {
        let dir = tempdir().unwrap();
        write_package(dir.path(), "old-style", r#"{"name":"old-style","licenses":[{"type":"Apache-2.0"}]}"#);
        let inventory = scan_node_modules_licenses(dir.path());
        assert_eq!(inventory.counts.get("Apache-2.0"), Some(&1));
    }
}
