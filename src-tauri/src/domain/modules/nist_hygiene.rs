//! Native repo-hygiene signals — the handful of CSF-relevant checks this
//! module can answer directly from the filesystem, without depending on
//! any other compliance scanner having been run. Each maps to exactly one
//! `Control80053::hygiene_key` in `nist_data.rs`.

use std::collections::HashMap;
use std::path::Path;

fn exists(root: &Path, rel: &str) -> bool {
    root.join(rel).exists()
}

fn any_exists(root: &Path, rels: &[&str]) -> bool {
    rels.iter().any(|r| exists(root, r))
}

fn read(root: &Path, rel: &str) -> Option<String> {
    std::fs::read_to_string(root.join(rel)).ok()
}

fn workflow_files(root: &Path) -> Vec<String> {
    let dir = root.join(".github").join("workflows");
    let Ok(entries) = std::fs::read_dir(&dir) else { return vec![] };
    entries
        .flatten()
        .filter(|e| e.path().extension().and_then(|x| x.to_str()).map(|x| x == "yml" || x == "yaml").unwrap_or(false))
        .filter_map(|e| std::fs::read_to_string(e.path()).ok())
        .collect()
}

/// CODEOWNERS presence is the best statically-checkable proxy for branch
/// protection requiring code review — the actual branch-protection ruleset
/// lives in GitHub's settings, not the repo, so it can't be verified here.
fn check_branch_protection(root: &Path) -> bool {
    any_exists(root, &["CODEOWNERS", ".github/CODEOWNERS", "docs/CODEOWNERS"])
}

const CI_SECURITY_TOOLS: &[&str] = &["codeql", "trivy", "snyk", "dependabot", "npm audit", "cargo audit", "cargo-audit", "bandit", "semgrep"];

fn check_ci_security_scan(root: &Path) -> bool {
    let files = workflow_files(root);
    if files.iter().any(|f| { let lower = f.to_ascii_lowercase(); CI_SECURITY_TOOLS.iter().any(|t| lower.contains(t)) }) {
        return true;
    }
    exists(root, ".github/dependabot.yml") || exists(root, ".github/dependabot.yaml")
}

const SECRET_SCAN_TOOLS: &[&str] = &["gitleaks", "trufflehog", "detect-secrets"];

fn check_secret_scanning(root: &Path) -> bool {
    if exists(root, ".gitleaks.toml") {
        return true;
    }
    let files = workflow_files(root);
    if files.iter().any(|f| { let lower = f.to_ascii_lowercase(); SECRET_SCAN_TOOLS.iter().any(|t| lower.contains(t)) }) {
        return true;
    }
    if let Some(precommit) = read(root, ".pre-commit-config.yaml") {
        let lower = precommit.to_ascii_lowercase();
        return SECRET_SCAN_TOOLS.iter().any(|t| lower.contains(t));
    }
    false
}

const LOCKFILES: &[&str] = &["package-lock.json", "yarn.lock", "pnpm-lock.yaml", "Cargo.lock", "poetry.lock", "Pipfile.lock", "composer.lock", "Gemfile.lock"];

fn check_dependency_pinning(root: &Path) -> bool {
    any_exists(root, LOCKFILES)
}

const LICENSE_FILES: &[&str] = &["LICENSE", "LICENSE.md", "LICENSE.txt", "COPYING"];
const SBOM_FILES: &[&str] = &["sbom.json", "sbom.spdx.json", "bom.json"];

fn check_sbom_license(root: &Path) -> bool {
    any_exists(root, LICENSE_FILES) || any_exists(root, SBOM_FILES)
}

fn check_gitignore_secrets(root: &Path) -> bool {
    read(root, ".gitignore").map(|content| content.lines().any(|l| l.trim() == ".env" || l.trim().starts_with(".env"))).unwrap_or(false)
}

/// Runs every hygiene check once and returns a lookup by the same keys used
/// in `Control80053::hygiene_key`.
pub fn run_all(root: &Path) -> HashMap<&'static str, bool> {
    let mut signals = HashMap::new();
    signals.insert("branch_protection", check_branch_protection(root));
    signals.insert("ci_security_scan", check_ci_security_scan(root));
    signals.insert("secret_scanning", check_secret_scanning(root));
    signals.insert("dependency_pinning", check_dependency_pinning(root));
    signals.insert("sbom_license", check_sbom_license(root));
    signals.insert("gitignore_secrets", check_gitignore_secrets(root));
    signals
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn detects_codeowners_file() {
        let dir = tempdir().unwrap();
        assert!(!check_branch_protection(dir.path()));
        std::fs::write(dir.path().join("CODEOWNERS"), "* @team\n").unwrap();
        assert!(check_branch_protection(dir.path()));
    }

    #[test]
    fn detects_ci_security_scanning_workflow() {
        let dir = tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join(".github/workflows")).unwrap();
        assert!(!check_ci_security_scan(dir.path()));
        std::fs::write(dir.path().join(".github/workflows/ci.yml"), "jobs:\n  scan:\n    steps:\n      - uses: github/codeql-action/analyze@v3\n").unwrap();
        assert!(check_ci_security_scan(dir.path()));
    }

    #[test]
    fn detects_dependabot_config_as_ci_security_signal() {
        let dir = tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join(".github")).unwrap();
        std::fs::write(dir.path().join(".github/dependabot.yml"), "version: 2\n").unwrap();
        assert!(check_ci_security_scan(dir.path()));
    }

    #[test]
    fn detects_gitleaks_config() {
        let dir = tempdir().unwrap();
        assert!(!check_secret_scanning(dir.path()));
        std::fs::write(dir.path().join(".gitleaks.toml"), "[allowlist]\n").unwrap();
        assert!(check_secret_scanning(dir.path()));
    }

    #[test]
    fn detects_lockfiles() {
        let dir = tempdir().unwrap();
        assert!(!check_dependency_pinning(dir.path()));
        std::fs::write(dir.path().join("package-lock.json"), "{}").unwrap();
        assert!(check_dependency_pinning(dir.path()));
    }

    #[test]
    fn detects_license_file() {
        let dir = tempdir().unwrap();
        assert!(!check_sbom_license(dir.path()));
        std::fs::write(dir.path().join("LICENSE"), "MIT\n").unwrap();
        assert!(check_sbom_license(dir.path()));
    }

    #[test]
    fn detects_gitignore_covering_env_files() {
        let dir = tempdir().unwrap();
        assert!(!check_gitignore_secrets(dir.path()));
        std::fs::write(dir.path().join(".gitignore"), "node_modules/\n.env\ndist/\n").unwrap();
        assert!(check_gitignore_secrets(dir.path()));
    }

    #[test]
    fn run_all_returns_every_expected_key() {
        let dir = tempdir().unwrap();
        let signals = run_all(dir.path());
        for key in ["branch_protection", "ci_security_scan", "secret_scanning", "dependency_pinning", "sbom_license", "gitignore_secrets"] {
            assert!(signals.contains_key(key), "missing hygiene signal {key}");
        }
    }
}
