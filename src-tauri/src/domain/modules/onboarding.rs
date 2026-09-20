//! Onboarding Docs — generates a new-developer guide from what the repo
//! actually contains: toolchains, setup commands, directory map, owners
//! from git history, CI summary, and glossary candidates. Facts only —
//! markdown rendering happens in the frontend so regeneration is instant.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MachineCheck {
    pub tool: String,
    pub available: bool,
    pub version: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnapshotFacts {
    pub name: Option<String>,
    pub description: Option<String>,
    pub languages: Vec<(String, u32)>, // (extension, file count)
    pub loc_estimate: u64,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PrereqFacts {
    pub node_engine: Option<String>,
    pub has_rust: bool,
    pub has_python: bool,
    pub has_docker_compose: bool,
    pub machine_checks: Vec<MachineCheck>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EnvVarFact {
    pub key: String,
    pub comment: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SetupFacts {
    pub install_commands: Vec<String>,
    pub env_vars: Vec<EnvVarFact>,
    pub compose_services: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunFacts {
    pub npm_scripts: Vec<(String, String)>, // (name, command)
    pub cargo_aliases: Vec<String>,
    pub make_targets: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DirFact {
    pub dir: String,
    pub purpose: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DirmapFacts {
    pub dirs: Vec<DirFact>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OwnerFact {
    pub dir: String,
    pub top_committers: Vec<String>, // "name (n commits)", no emails by default
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OwnersFacts {
    pub available: bool,
    pub owners: Vec<OwnerFact>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkflowFact {
    pub name: String,
    pub on: Vec<String>,
    pub jobs: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CicdFacts {
    pub workflows: Vec<WorkflowFact>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GlossaryFacts {
    pub terms: Vec<(String, u32)>, // (term, occurrence count)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "id")]
pub enum SectionFacts {
    #[serde(rename = "snapshot")]
    Snapshot(SnapshotFacts),
    #[serde(rename = "prereqs")]
    Prereqs(PrereqFacts),
    #[serde(rename = "setup")]
    Setup(SetupFacts),
    #[serde(rename = "run")]
    Run(RunFacts),
    #[serde(rename = "dirmap")]
    Dirmap(DirmapFacts),
    #[serde(rename = "owners")]
    Owners(OwnersFacts),
    #[serde(rename = "cicd")]
    Cicd(CicdFacts),
    #[serde(rename = "glossary")]
    Glossary(GlossaryFacts),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OnboardingSection {
    pub id: String,
    pub input_hash: String,
    pub facts: SectionFacts,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OnboardingModel {
    pub analyzed_at: String,
    pub sections: Vec<OnboardingSection>,
}

fn hash_of(parts: &[&[u8]]) -> String {
    let mut hasher = Sha256::new();
    for p in parts {
        hasher.update(p);
    }
    let digest = hasher.finalize();
    digest.iter().take(10).map(|b| format!("{b:02x}")).collect()
}

fn which(name: &str) -> bool {
    #[cfg(windows)]
    {
        Command::new("cmd").args(["/C", "where", name]).stdout(Stdio::null()).stderr(Stdio::null()).status().map(|s| s.success()).unwrap_or(false)
    }
    #[cfg(not(windows))]
    {
        Command::new("sh").args(["-lc", &format!("command -v {name}")]).stdout(Stdio::null()).stderr(Stdio::null()).status().map(|s| s.success()).unwrap_or(false)
    }
}

fn version_of(program: &str, args: &[&str]) -> Option<String> {
    let out = Command::new(program).args(args).stdout(Stdio::piped()).stderr(Stdio::piped()).output().ok()?;
    let text = if out.status.success() { String::from_utf8_lossy(&out.stdout) } else { return None };
    let trimmed = text.trim();
    if trimmed.is_empty() { None } else { Some(trimmed.lines().next().unwrap_or("").to_string()) }
}

const IGNORED_DIRS: &[&str] = &["node_modules", "target", ".git", "dist", "build", ".next", "vendor", ".dlway"];
const MAX_FILES: usize = 20_000;

struct WalkResult {
    files: Vec<PathBuf>,
    truncated: bool,
}

fn walk_source(root: &Path) -> WalkResult {
    let mut files = Vec::new();
    let mut truncated = false;
    for entry in walkdir::WalkDir::new(root)
        .into_iter()
        .filter_entry(|e| {
            let n = e.file_name().to_string_lossy();
            !IGNORED_DIRS.contains(&n.as_ref())
        })
        .filter_map(|e| e.ok())
    {
        if !entry.path().is_file() {
            continue;
        }
        if files.len() >= MAX_FILES {
            truncated = true;
            break;
        }
        files.push(entry.into_path());
    }
    WalkResult { files, truncated }
}

fn collect_snapshot(root: &Path, files: &[PathBuf], truncated: bool) -> (SnapshotFacts, Vec<u8>) {
    let mut name = None;
    let mut description = None;
    let mut hash_input = Vec::new();

    if let Ok(text) = std::fs::read_to_string(root.join("package.json")) {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
            name = v.get("name").and_then(|n| n.as_str()).map(String::from);
            description = v.get("description").and_then(|d| d.as_str()).map(String::from);
        }
        hash_input.extend_from_slice(text.as_bytes());
    } else if let Ok(text) = std::fs::read_to_string(root.join("Cargo.toml")) {
        if let Some(line) = text.lines().find(|l| l.trim_start().starts_with("name")) {
            name = line.splitn(2, '=').nth(1).map(|s| s.trim().trim_matches('"').to_string());
        }
        hash_input.extend_from_slice(text.as_bytes());
    }

    let mut lang_counts: HashMap<String, u32> = HashMap::new();
    let mut loc_estimate: u64 = 0;
    for f in files {
        let ext = f.extension().and_then(|s| s.to_str()).unwrap_or("").to_lowercase();
        if ext.is_empty() {
            continue;
        }
        *lang_counts.entry(ext.clone()).or_insert(0) += 1;
        if matches!(ext.as_str(), "rs" | "ts" | "tsx" | "js" | "jsx" | "py" | "go" | "java" | "c" | "cpp") {
            if let Ok(content) = std::fs::read_to_string(f) {
                loc_estimate += content.lines().count() as u64;
            }
        }
    }
    let mut languages: Vec<(String, u32)> = lang_counts.into_iter().collect();
    languages.sort_by(|a, b| b.1.cmp(&a.1));
    languages.truncate(10);

    (
        SnapshotFacts { name, description, languages, loc_estimate, truncated },
        hash_input,
    )
}

fn collect_prereqs(root: &Path) -> (PrereqFacts, Vec<u8>) {
    let mut hash_input = Vec::new();
    let node_engine = std::fs::read_to_string(root.join("package.json")).ok().and_then(|text| {
        hash_input.extend_from_slice(text.as_bytes());
        serde_json::from_str::<serde_json::Value>(&text)
            .ok()
            .and_then(|v| v.get("engines").and_then(|e| e.get("node")).and_then(|n| n.as_str()).map(String::from))
    });
    let has_rust = root.join("Cargo.toml").exists();
    let has_python = root.join("pyproject.toml").exists() || root.join("requirements.txt").exists() || root.join("setup.py").exists();
    let has_docker_compose = root.join("docker-compose.yml").exists() || root.join("docker-compose.yaml").exists();
    hash_input.push(has_rust as u8);
    hash_input.push(has_python as u8);
    hash_input.push(has_docker_compose as u8);

    let machine_checks = vec![
        MachineCheck { tool: "node".to_string(), available: which("node"), version: version_of("node", &["--version"]) },
        MachineCheck { tool: "npm".to_string(), available: which("npm"), version: version_of("npm", &["--version"]) },
        MachineCheck { tool: "cargo".to_string(), available: which("cargo"), version: version_of("cargo", &["--version"]) },
        MachineCheck { tool: "python".to_string(), available: which("python") || which("python3"), version: version_of("python3", &["--version"]).or_else(|| version_of("python", &["--version"])) },
        MachineCheck { tool: "docker".to_string(), available: which("docker"), version: version_of("docker", &["--version"]) },
        MachineCheck { tool: "git".to_string(), available: which("git"), version: version_of("git", &["--version"]) },
    ];

    (PrereqFacts { node_engine, has_rust, has_python, has_docker_compose, machine_checks }, hash_input)
}

fn collect_setup(root: &Path) -> (SetupFacts, Vec<u8>) {
    let mut hash_input = Vec::new();
    let mut install_commands = Vec::new();
    if root.join("package.json").exists() {
        install_commands.push("npm install".to_string());
    }
    if root.join("Cargo.toml").exists() {
        install_commands.push("cargo build".to_string());
    }
    if root.join("requirements.txt").exists() {
        install_commands.push("pip install -r requirements.txt".to_string());
    }
    if root.join("pyproject.toml").exists() {
        install_commands.push("pip install -e .".to_string());
    }

    let mut env_vars = Vec::new();
    if let Ok(text) = std::fs::read_to_string(root.join(".env.example")) {
        hash_input.extend_from_slice(text.as_bytes());
        let mut pending_comment: Option<String> = None;
        for line in text.lines() {
            let trimmed = line.trim();
            if let Some(c) = trimmed.strip_prefix('#') {
                pending_comment = Some(c.trim().to_string());
                continue;
            }
            if let Some(eq) = trimmed.find('=') {
                let key = trimmed[..eq].trim().to_string();
                if !key.is_empty() {
                    env_vars.push(EnvVarFact { key, comment: pending_comment.take() });
                }
            }
            pending_comment = None;
        }
    }

    let mut compose_services = Vec::new();
    for candidate in ["docker-compose.yml", "docker-compose.yaml"] {
        if let Ok(text) = std::fs::read_to_string(root.join(candidate)) {
            hash_input.extend_from_slice(text.as_bytes());
            if let Ok(value) = serde_yaml::from_str::<serde_json::Value>(&text) {
                if let Some(services) = value.get("services").and_then(|s| s.as_object()) {
                    compose_services = services.keys().cloned().collect();
                }
            }
            break;
        }
    }

    (SetupFacts { install_commands, env_vars, compose_services }, hash_input)
}

fn collect_run(root: &Path) -> (RunFacts, Vec<u8>) {
    let mut hash_input = Vec::new();
    let mut npm_scripts = Vec::new();
    if let Ok(text) = std::fs::read_to_string(root.join("package.json")) {
        hash_input.extend_from_slice(text.as_bytes());
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
            if let Some(scripts) = v.get("scripts").and_then(|s| s.as_object()) {
                for (name, cmd) in scripts {
                    npm_scripts.push((name.clone(), cmd.as_str().unwrap_or("").to_string()));
                }
            }
        }
    }

    // Simple line-based alias scan: collect keys under a `[alias]` section
    // (avoids pulling in a full TOML parser for one small, well-known shape).
    let mut cargo_aliases = Vec::new();
    if let Ok(text) = std::fs::read_to_string(root.join(".cargo").join("config.toml")) {
        hash_input.extend_from_slice(text.as_bytes());
        let mut in_alias = false;
        for line in text.lines() {
            let t = line.trim();
            if t.starts_with('[') {
                in_alias = t == "[alias]";
                continue;
            }
            if in_alias {
                if let Some(eq) = t.find('=') {
                    cargo_aliases.push(t[..eq].trim().to_string());
                }
            }
        }
    }

    let mut make_targets = Vec::new();
    for candidate in ["Makefile", "makefile", "justfile"] {
        if let Ok(text) = std::fs::read_to_string(root.join(candidate)) {
            hash_input.extend_from_slice(text.as_bytes());
            for line in text.lines() {
                if let Some(colon) = line.find(':') {
                    let name = &line[..colon];
                    if !name.is_empty() && !name.contains(' ') && !name.starts_with('\t') && !name.starts_with('.') {
                        make_targets.push(name.to_string());
                    }
                }
            }
            break;
        }
    }

    (RunFacts { npm_scripts, cargo_aliases, make_targets }, hash_input)
}

fn classify_dir(name: &str) -> String {
    match name {
        "src" => "Application source".to_string(),
        "src-tauri" => "Rust/Tauri backend".to_string(),
        "docs" => "Documentation".to_string(),
        "scripts" => "Build/dev scripts".to_string(),
        "tests" | "test" | "__tests__" => "Tests".to_string(),
        "public" | "static" | "assets" => "Static assets".to_string(),
        ".github" => "CI/CD workflows".to_string(),
        other => format!("({other})"),
    }
}

fn collect_dirmap(root: &Path) -> (DirmapFacts, Vec<u8>) {
    let mut dirs = Vec::new();
    let mut hash_input = Vec::new();
    if let Ok(entries) = std::fs::read_dir(root) {
        let mut names: Vec<String> = entries
            .filter_map(|e| e.ok())
            .filter(|e| e.path().is_dir())
            .filter_map(|e| e.file_name().to_str().map(String::from))
            .filter(|n| !n.starts_with('.') || n == ".github")
            .collect();
        names.sort();
        for name in names {
            hash_input.extend_from_slice(name.as_bytes());
            dirs.push(DirFact { dir: name.clone(), purpose: classify_dir(&name) });
        }
    }
    (DirmapFacts { dirs }, hash_input)
}

fn collect_owners(root: &Path) -> (OwnersFacts, Vec<u8>) {
    if !which("git") || !root.join(".git").exists() {
        return (OwnersFacts { available: false, owners: vec![] }, vec![]);
    }
    let mut owners = Vec::new();
    let top_dirs: Vec<String> = std::fs::read_dir(root)
        .ok()
        .map(|entries| {
            entries
                .filter_map(|e| e.ok())
                .filter(|e| e.path().is_dir())
                .filter_map(|e| e.file_name().to_str().map(String::from))
                .filter(|n| !n.starts_with('.'))
                .collect()
        })
        .unwrap_or_default();

    for dir in &top_dirs {
        let out = Command::new("git")
            .args(["shortlog", "-sne", "--since=12.months", "--", dir])
            .current_dir(root)
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .output();
        let Ok(out) = out else { continue };
        if !out.status.success() {
            continue;
        }
        let text = String::from_utf8_lossy(&out.stdout);
        let top: Vec<String> = text
            .lines()
            .take(3)
            .filter_map(|line| {
                let trimmed = line.trim();
                let count_end = trimmed.find('\t')?;
                let count = trimmed[..count_end].trim();
                let rest = &trimmed[count_end + 1..];
                let name_end = rest.find('<').unwrap_or(rest.len());
                let name = rest[..name_end].trim();
                if name.is_empty() {
                    None
                } else {
                    Some(format!("{name} ({count} commits)"))
                }
            })
            .collect();
        if !top.is_empty() {
            owners.push(OwnerFact { dir: dir.clone(), top_committers: top });
        }
    }
    (OwnersFacts { available: true, owners }, vec![])
}

fn collect_cicd(root: &Path) -> (CicdFacts, Vec<u8>) {
    let mut workflows = Vec::new();
    let mut hash_input = Vec::new();
    let dir = root.join(".github").join("workflows");
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.filter_map(|e| e.ok()) {
            let path = entry.path();
            if path.extension().and_then(|s| s.to_str()) != Some("yml") && path.extension().and_then(|s| s.to_str()) != Some("yaml") {
                continue;
            }
            let Ok(text) = std::fs::read_to_string(&path) else { continue };
            hash_input.extend_from_slice(text.as_bytes());
            let Ok(value) = serde_yaml::from_str::<serde_json::Value>(&text) else { continue };
            let name = value.get("name").and_then(|n| n.as_str()).unwrap_or("unnamed").to_string();
            let on: Vec<String> = match value.get("on") {
                Some(serde_json::Value::String(s)) => vec![s.clone()],
                Some(serde_json::Value::Array(a)) => a.iter().filter_map(|v| v.as_str().map(String::from)).collect(),
                Some(serde_json::Value::Object(o)) => o.keys().cloned().collect(),
                _ => vec![],
            };
            let jobs: Vec<String> = value.get("jobs").and_then(|j| j.as_object()).map(|o| o.keys().cloned().collect()).unwrap_or_default();
            workflows.push(WorkflowFact { name, on, jobs });
        }
    }
    (CicdFacts { workflows }, hash_input)
}

const COMMON_WORDS: &[&str] = &["The", "This", "That", "With", "From", "Return", "True", "False", "None", "Self", "Import", "Export", "Function", "Class", "Interface", "Type", "Const", "Public", "Private"];

fn collect_glossary(files: &[PathBuf]) -> (GlossaryFacts, Vec<u8>) {
    let mut term_counts: HashMap<String, u32> = HashMap::new();
    let mut term_dirs: HashMap<String, std::collections::HashSet<String>> = HashMap::new();

    for f in files.iter().take(3000) {
        let ext = f.extension().and_then(|s| s.to_str()).unwrap_or("");
        if !matches!(ext, "rs" | "ts" | "tsx" | "js" | "jsx" | "py") {
            continue;
        }
        let Ok(content) = std::fs::read_to_string(f) else { continue };
        if content.len() > 256 * 1024 {
            continue;
        }
        let dir = f.parent().map(|p| p.to_string_lossy().to_string()).unwrap_or_default();
        for word in content.split(|c: char| !c.is_alphanumeric()) {
            if word.len() < 4 || word.len() > 30 {
                continue;
            }
            let first = word.chars().next().unwrap();
            if !first.is_uppercase() {
                continue;
            }
            if COMMON_WORDS.contains(&word) {
                continue;
            }
            // Require at least one lowercase letter after the first (excludes ALLCAPS constants) and a later uppercase (CamelCase-ish) or just accept TitleCase words too.
            if !word.chars().skip(1).any(|c| c.is_lowercase()) {
                continue;
            }
            *term_counts.entry(word.to_string()).or_insert(0) += 1;
            term_dirs.entry(word.to_string()).or_default().insert(dir.clone());
        }
    }

    let mut terms: Vec<(String, u32)> = term_counts
        .into_iter()
        .filter(|(term, count)| *count >= 8 && term_dirs.get(term).map(|d| d.len() >= 2).unwrap_or(false))
        .collect();
    terms.sort_by(|a, b| b.1.cmp(&a.1));
    terms.truncate(20);

    (GlossaryFacts { terms }, vec![])
}

pub fn analyze(root: &Path) -> OnboardingModel {
    let walk = walk_source(root);

    let (snapshot, snapshot_hash) = collect_snapshot(root, &walk.files, walk.truncated);
    let (prereqs, prereqs_hash) = collect_prereqs(root);
    let (setup, setup_hash) = collect_setup(root);
    let (run, run_hash) = collect_run(root);
    let (dirmap, dirmap_hash) = collect_dirmap(root);
    let (owners, _) = collect_owners(root);
    let (cicd, cicd_hash) = collect_cicd(root);
    let (glossary, _) = collect_glossary(&walk.files);

    let sections = vec![
        OnboardingSection { id: "snapshot".to_string(), input_hash: hash_of(&[&snapshot_hash]), facts: SectionFacts::Snapshot(snapshot) },
        OnboardingSection { id: "prereqs".to_string(), input_hash: hash_of(&[&prereqs_hash]), facts: SectionFacts::Prereqs(prereqs) },
        OnboardingSection { id: "setup".to_string(), input_hash: hash_of(&[&setup_hash]), facts: SectionFacts::Setup(setup) },
        OnboardingSection { id: "run".to_string(), input_hash: hash_of(&[&run_hash]), facts: SectionFacts::Run(run) },
        OnboardingSection { id: "dirmap".to_string(), input_hash: hash_of(&[&dirmap_hash]), facts: SectionFacts::Dirmap(dirmap) },
        OnboardingSection { id: "owners".to_string(), input_hash: hash_of(&[b"owners"]), facts: SectionFacts::Owners(owners) },
        OnboardingSection { id: "cicd".to_string(), input_hash: hash_of(&[&cicd_hash]), facts: SectionFacts::Cicd(cicd) },
        OnboardingSection { id: "glossary".to_string(), input_hash: hash_of(&[b"glossary"]), facts: SectionFacts::Glossary(glossary) },
    ];

    OnboardingModel { analyzed_at: chrono::Utc::now().to_rfc3339(), sections }
}

fn module_dir(root: &Path) -> PathBuf {
    root.join(".dlway").join("modules").join("onboarding-docs")
}

fn model_path(root: &Path) -> PathBuf {
    module_dir(root).join("model.json")
}

pub fn model_get(root: &Path) -> Result<Option<OnboardingModel>, String> {
    let path = model_path(root);
    if !path.exists() {
        return Ok(None);
    }
    let text = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    serde_json::from_str(&text).map(Some).map_err(|e| e.to_string())
}

pub fn model_save(root: &Path, model: &OnboardingModel) -> Result<(), String> {
    std::fs::create_dir_all(module_dir(root)).map_err(|e| e.to_string())?;
    std::fs::write(model_path(root), serde_json::to_string_pretty(model).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}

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

/// Reads the existing `docs/ONBOARDING.md` if present, for the frontend's
/// marker-merge (preserves hand-edited content outside generated blocks).
pub fn read_existing(root: &Path) -> Result<Option<String>, String> {
    let path = root.join("docs").join("ONBOARDING.md");
    if !path.exists() {
        return Ok(None);
    }
    std::fs::read_to_string(&path).map(Some).map_err(|e| e.to_string())
}

pub fn write_files(root: &Path, files: &[(String, String)]) -> Result<Vec<String>, String> {
    let mut written = Vec::new();
    for (path, content) in files {
        if path != "docs/ONBOARDING.md" && !path.starts_with("docs/onboarding/") {
            return Err(format!("onboarding write path must be docs/ONBOARDING.md or under docs/onboarding/, got '{path}'"));
        }
        let full = lexically_normalize(&root.join(path));
        let root_norm = lexically_normalize(root);
        if !full.starts_with(&root_norm) {
            return Err("write path must stay inside the workspace root".to_string());
        }
        if let Some(parent) = full.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        std::fs::write(&full, content).map_err(|e| e.to_string())?;
        written.push(path.clone());
    }
    Ok(written)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn collects_snapshot_name_and_description_from_package_json() {
        let dir = tempdir().unwrap();
        std::fs::write(dir.path().join("package.json"), r#"{"name":"my-app","description":"does things"}"#).unwrap();
        let (facts, _) = collect_snapshot(dir.path(), &[], false);
        assert_eq!(facts.name.as_deref(), Some("my-app"));
        assert_eq!(facts.description.as_deref(), Some("does things"));
    }

    #[test]
    fn collects_snapshot_name_from_cargo_toml_when_no_package_json() {
        let dir = tempdir().unwrap();
        std::fs::write(dir.path().join("Cargo.toml"), "[package]\nname = \"my-crate\"\nversion = \"0.1.0\"\n").unwrap();
        let (facts, _) = collect_snapshot(dir.path(), &[], false);
        assert_eq!(facts.name.as_deref(), Some("my-crate"));
    }

    #[test]
    fn collects_prereqs_node_engine_and_flags() {
        let dir = tempdir().unwrap();
        std::fs::write(dir.path().join("package.json"), r#"{"engines":{"node":">=20"}}"#).unwrap();
        std::fs::write(dir.path().join("Cargo.toml"), "[package]\nname=\"x\"").unwrap();
        let (facts, _) = collect_prereqs(dir.path());
        assert_eq!(facts.node_engine.as_deref(), Some(">=20"));
        assert!(facts.has_rust);
        assert!(!facts.has_python);
    }

    #[test]
    fn env_example_parser_captures_keys_and_preceding_comments() {
        let dir = tempdir().unwrap();
        std::fs::write(dir.path().join(".env.example"), "# The API key for the widget service\nWIDGET_API_KEY=\n\nPORT=3000\n").unwrap();
        let (facts, _) = collect_setup(dir.path());
        assert_eq!(facts.env_vars.len(), 2);
        assert_eq!(facts.env_vars[0].key, "WIDGET_API_KEY");
        assert_eq!(facts.env_vars[0].comment.as_deref(), Some("The API key for the widget service"));
        assert_eq!(facts.env_vars[1].key, "PORT");
        assert!(facts.env_vars[1].comment.is_none());
    }

    #[test]
    fn env_example_never_captures_values() {
        let dir = tempdir().unwrap();
        std::fs::write(dir.path().join(".env.example"), "SECRET_TOKEN=sk-should-not-appear-anywhere\n").unwrap();
        let (facts, _) = collect_setup(dir.path());
        assert_eq!(facts.env_vars[0].key, "SECRET_TOKEN");
        // The struct has no value field at all — structurally impossible to leak it.
    }

    #[test]
    fn collects_npm_scripts() {
        let dir = tempdir().unwrap();
        std::fs::write(dir.path().join("package.json"), r#"{"scripts":{"dev":"vite","build":"vite build"}}"#).unwrap();
        let (facts, _) = collect_run(dir.path());
        assert_eq!(facts.npm_scripts.len(), 2);
        assert!(facts.npm_scripts.iter().any(|(n, c)| n == "dev" && c == "vite"));
    }

    #[test]
    fn collects_makefile_targets_excluding_recipe_lines() {
        let dir = tempdir().unwrap();
        std::fs::write(dir.path().join("Makefile"), "build:\n\tcargo build\n\ntest: build\n\tcargo test\n").unwrap();
        let (facts, _) = collect_run(dir.path());
        assert_eq!(facts.make_targets, vec!["build".to_string(), "test".to_string()]);
    }

    #[test]
    fn dirmap_classifies_known_directories() {
        let dir = tempdir().unwrap();
        std::fs::create_dir(dir.path().join("src")).unwrap();
        std::fs::create_dir(dir.path().join("weirdname")).unwrap();
        let (facts, _) = collect_dirmap(dir.path());
        let src = facts.dirs.iter().find(|d| d.dir == "src").unwrap();
        assert_eq!(src.purpose, "Application source");
        let weird = facts.dirs.iter().find(|d| d.dir == "weirdname").unwrap();
        assert_eq!(weird.purpose, "(weirdname)");
    }

    #[test]
    fn owners_unavailable_without_git_repo() {
        let dir = tempdir().unwrap();
        let (facts, _) = collect_owners(dir.path());
        assert!(!facts.available);
        assert!(facts.owners.is_empty());
    }

    #[test]
    fn cicd_parses_workflow_name_triggers_and_jobs() {
        let dir = tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join(".github/workflows")).unwrap();
        std::fs::write(
            dir.path().join(".github/workflows/ci.yml"),
            "name: CI\non: [push, pull_request]\njobs:\n  test:\n    runs-on: ubuntu-latest\n  build:\n    runs-on: ubuntu-latest\n",
        )
        .unwrap();
        let (facts, _) = collect_cicd(dir.path());
        assert_eq!(facts.workflows.len(), 1);
        assert_eq!(facts.workflows[0].name, "CI");
        assert_eq!(facts.workflows[0].on, vec!["push".to_string(), "pull_request".to_string()]);
        assert_eq!(facts.workflows[0].jobs.len(), 2);
    }

    #[test]
    fn glossary_requires_min_occurrences_and_multiple_dirs() {
        let dir = tempdir().unwrap();
        std::fs::create_dir(dir.path().join("a")).unwrap();
        std::fs::create_dir(dir.path().join("b")).unwrap();
        let repeated = "KairosSuggestion ".repeat(10);
        std::fs::write(dir.path().join("a/x.ts"), &repeated).unwrap();
        std::fs::write(dir.path().join("b/y.ts"), &repeated).unwrap();
        std::fs::write(dir.path().join("a/z.ts"), "TheOnlyOnce ").unwrap();
        let walk = walk_source(dir.path());
        let (facts, _) = collect_glossary(&walk.files);
        assert!(facts.terms.iter().any(|(t, _)| t == "KairosSuggestion"));
        assert!(!facts.terms.iter().any(|(t, _)| t == "TheOnlyOnce"));
    }

    #[test]
    fn read_existing_returns_none_when_no_file() {
        let dir = tempdir().unwrap();
        assert!(read_existing(dir.path()).unwrap().is_none());
    }

    #[test]
    fn read_existing_returns_content_when_present() {
        let dir = tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("docs")).unwrap();
        std::fs::write(dir.path().join("docs/ONBOARDING.md"), "# Hi\n").unwrap();
        assert_eq!(read_existing(dir.path()).unwrap().as_deref(), Some("# Hi\n"));
    }

    #[test]
    fn write_files_rejects_paths_outside_the_allowed_set() {
        let dir = tempdir().unwrap();
        let err = write_files(dir.path(), &[("docs/other.md".to_string(), "x".to_string())]).unwrap_err();
        assert!(err.contains("must be docs/ONBOARDING.md"));
    }

    #[test]
    fn write_files_accepts_the_allowed_paths() {
        let dir = tempdir().unwrap();
        let written = write_files(
            dir.path(),
            &[
                ("docs/ONBOARDING.md".to_string(), "# Onboarding\n".to_string()),
                ("docs/onboarding/setup.md".to_string(), "# Setup\n".to_string()),
            ],
        )
        .unwrap();
        assert_eq!(written.len(), 2);
        assert!(dir.path().join("docs/ONBOARDING.md").exists());
    }

    #[test]
    fn model_save_and_get_roundtrip() {
        let dir = tempdir().unwrap();
        let model = analyze(dir.path());
        model_save(dir.path(), &model).unwrap();
        let loaded = model_get(dir.path()).unwrap().unwrap();
        assert_eq!(loaded.sections.len(), model.sections.len());
    }

    #[test]
    fn model_get_returns_none_when_never_analyzed() {
        let dir = tempdir().unwrap();
        assert!(model_get(dir.path()).unwrap().is_none());
    }

    #[test]
    fn analyze_produces_all_eight_sections() {
        let dir = tempdir().unwrap();
        let model = analyze(dir.path());
        let ids: Vec<&str> = model.sections.iter().map(|s| s.id.as_str()).collect();
        assert_eq!(ids, vec!["snapshot", "prereqs", "setup", "run", "dirmap", "owners", "cicd", "glossary"]);
    }
}
