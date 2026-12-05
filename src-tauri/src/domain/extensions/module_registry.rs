//! DLWAY optional modules — install from GitHub catalog without bloating the core IDE.

use crate::ide_shell;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{SystemTime, UNIX_EPOCH};

pub const DEFAULT_CATALOG_URL: &str =
    "https://raw.githubusercontent.com/Overproness/DLWAY-IDE/main/catalog/dlway-modules.json";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModuleCategory {
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub icon: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CatalogModule {
    pub id: String,
    pub name: String,
    pub description: String,
    pub category: String,
    pub kind: String,
    #[serde(default)]
    pub component_id: Option<String>,
    #[serde(default)]
    pub repo: Option<String>,
    #[serde(default)]
    pub branch: Option<String>,
    #[serde(default)]
    pub install_script: Option<String>,
    #[serde(default)]
    pub launch_command: Option<String>,
    #[serde(default)]
    pub launch_url: Option<String>,
    #[serde(default)]
    pub size_mb: u32,
    #[serde(default)]
    pub tags: Vec<String>,
    /// True when implemented in Rust inside the IDE (no external runtime).
    #[serde(default)]
    pub native_rust: bool,
    /// Prerequisites checked before install: docker, go, python3, npm, uv, git
    #[serde(default)]
    pub requires: Vec<String>,
    #[serde(default)]
    pub install_script_darwin: Option<String>,
    #[serde(default)]
    pub install_script_windows: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModuleCatalog {
    pub version: u32,
    #[serde(default)]
    pub updated: String,
    #[serde(default)]
    pub catalog_url: String,
    #[serde(default)]
    pub publisher: String,
    #[serde(default)]
    pub categories: Vec<ModuleCategory>,
    pub modules: Vec<CatalogModule>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InstalledModule {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub category: String,
    pub enabled: bool,
    pub installed_at: String,
    #[serde(default)]
    pub version: String,
    #[serde(default)]
    pub install_dir: Option<String>,
    #[serde(default)]
    pub component_id: Option<String>,
    #[serde(default)]
    pub launch_url: Option<String>,
    #[serde(default)]
    pub launch_command: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct ModuleRegistry {
    version: u32,
    catalog_url: String,
    modules: Vec<InstalledModule>,
}

/// Bumped when phantom `hades-module-*` git entries convert to `component` (2) and when retired modules are
/// uninstalled (3: ml-training-ui; 4: pytorch-studio) (see `migrate_registry`).
const CURRENT_REGISTRY_VERSION: u32 = 4;

/// Modules the Studio replaced (docs/mvs/30-consolidation.md X-1, X-4; decision D-23): taken out of the catalog and
/// uninstalled for people who had them.
const RETIRED_MODULES: &[&str] = &["ml-training-ui", "pytorch-studio"];

/// The registry without retired modules, and whether one was removed.
fn without_retired(mut reg: ModuleRegistry) -> (ModuleRegistry, bool) {
    let before = reg.modules.len();
    reg.modules.retain(|m| !RETIRED_MODULES.contains(&m.id.as_str()));
    let changed = reg.modules.len() != before;
    (reg, changed)
}

pub fn modules_home() -> PathBuf {
    ide_shell::dlway_home().join("modules")
}

/// Per-module data directory that survives across a workspace's lifetime,
/// shared by every workspace (connection profiles, downloaded tools, etc.).
pub fn module_data_dir_global(id: &str) -> PathBuf {
    let dir = ide_shell::dlway_home().join("modules").join("data").join(id);
    let _ = fs::create_dir_all(&dir);
    dir
}

/// Per-module, per-workspace data directory (scan results, snapshots, config).
pub fn module_data_dir_workspace(root: &Path, id: &str) -> PathBuf {
    let dir = root.join(".dlway").join("modules").join(id);
    let _ = fs::create_dir_all(&dir);
    dir
}

fn installed_root() -> PathBuf {
    modules_home().join("installed")
}

fn registry_path() -> PathBuf {
    modules_home().join("registry.json")
}

fn bundled_catalog_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../catalog/dlway-modules.json")
}

fn load_registry() -> ModuleRegistry {
    let path = registry_path();
    if !path.is_file() {
        return ModuleRegistry {
            version: CURRENT_REGISTRY_VERSION,
            catalog_url: DEFAULT_CATALOG_URL.to_string(),
            ..Default::default()
        };
    }
    let reg: ModuleRegistry = fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    migrate_registry(reg)
}

/// Rewrites installed records for catalog entries that used to be phantom
/// `kind: "git"` modules (repo never existed) and have since shipped as
/// native `kind: "component"` panels. Best-effort removes their dead clone
/// dirs. Idempotent — a registry already at `CURRENT_REGISTRY_VERSION` is
/// returned unchanged.
fn migrate_registry(reg: ModuleRegistry) -> ModuleRegistry {
    if reg.version >= CURRENT_REGISTRY_VERSION {
        return reg;
    }
    let (mut reg, retired) = without_retired(reg);
    if retired {
        reg.version = CURRENT_REGISTRY_VERSION;
        let _ = save_registry(&reg);
        return migrate_components(reg);
    }
    migrate_components(reg)
}

/// Version 2: phantom git modules that now ship as components.
fn migrate_components(mut reg: ModuleRegistry) -> ModuleRegistry {
    if let Ok(catalog) = load_bundled_catalog() {
        let mut changed = false;
        for m in reg.modules.iter_mut() {
            let Some(entry) = catalog.modules.iter().find(|c| c.id == m.id) else {
                continue;
            };
            if entry.kind == "component" && m.kind != "component" {
                if let Some(dir) = m.install_dir.take() {
                    let path = PathBuf::from(&dir);
                    if path.starts_with(installed_root()) && path.exists() {
                        let _ = fs::remove_dir_all(&path);
                    }
                }
                m.kind = "component".to_string();
                m.component_id = entry.component_id.clone();
                m.launch_url = entry.launch_url.clone();
                m.launch_command = None;
                changed = true;
            }
        }
        if changed {
            reg.version = CURRENT_REGISTRY_VERSION;
            let _ = save_registry(&reg);
            return reg;
        }
    }
    reg.version = CURRENT_REGISTRY_VERSION;
    reg
}

fn save_registry(reg: &ModuleRegistry) -> Result<(), String> {
    fs::create_dir_all(modules_home()).map_err(|e| e.to_string())?;
    let data = serde_json::to_string_pretty(reg).map_err(|e| e.to_string())?;
    fs::write(registry_path(), data).map_err(|e| e.to_string())
}

fn now_iso() -> String {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs().to_string())
        .unwrap_or_else(|_| "0".into())
}

pub fn load_bundled_catalog() -> Result<ModuleCatalog, String> {
    let path = bundled_catalog_path();
    let raw = fs::read_to_string(&path).map_err(|e| format!("bundled catalog: {e}"))?;
    serde_json::from_str(&raw).map_err(|e| e.to_string())
}

pub async fn fetch_catalog(url: Option<String>) -> Result<ModuleCatalog, String> {
    let url = url
        .filter(|u| !u.trim().is_empty())
        .unwrap_or_else(|| {
            load_registry()
                .catalog_url
                .trim()
                .to_string()
                .chars()
                .filter(|c| !c.is_whitespace())
                .collect::<String>()
        });
    let url = if url.is_empty() {
        DEFAULT_CATALOG_URL.to_string()
    } else {
        url
    };

    let client = Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .user_agent("DLWAY-ModuleInstaller/1.0")
        .build()
        .map_err(|e| e.to_string())?;

    match client.get(&url).send().await {
        Ok(resp) if resp.status().is_success() => {
            let body = resp.text().await.map_err(|e| e.to_string())?;
            let catalog: ModuleCatalog = serde_json::from_str(&body).map_err(|e| e.to_string())?;
            let mut reg = load_registry();
            reg.catalog_url = url;
            let _ = save_registry(&reg);
            Ok(catalog)
        }
        Ok(resp) => {
            let status = resp.status();
            load_bundled_catalog().map_err(|e| {
                format!("catalog fetch HTTP {status} and bundled fallback failed: {e}")
            })
        }
        Err(_) => load_bundled_catalog(),
    }
}

pub fn list_installed() -> Result<Vec<InstalledModule>, String> {
    Ok(load_registry().modules)
}

pub fn is_installed(id: &str) -> bool {
    load_registry()
        .modules
        .iter()
        .any(|m| m.id == id)
}

fn find_catalog_entry<'a>(catalog: &'a ModuleCatalog, id: &str) -> Option<&'a CatalogModule> {
    catalog.modules.iter().find(|m| m.id == id)
}

fn module_install_dir(id: &str) -> PathBuf {
    installed_root().join(id)
}

fn have_executable(name: &str) -> bool {
    #[cfg(windows)]
    {
        return Command::new("cmd")
            .args(["/C", "where", name])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
    }
    #[cfg(not(windows))]
    {
        Command::new("sh")
            .args(["-lc", &format!("command -v {name}")])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }
}

/// Checks that every prerequisite executable in `requires` is on PATH.
/// Shared with the module job runner (`module_jobs::require_tools`) so a
/// job's tool preflight uses the exact same executable-resolution logic as
/// module installation.
pub fn preflight(requires: &[String]) -> Result<(), String> {
    if requires.is_empty() {
        return Ok(());
    }
    let mut missing = Vec::new();
    for r in requires {
        let ok = match r.as_str() {
            "docker" => have_executable("docker"),
            "go" => have_executable("go"),
            "python3" | "python" => have_executable("python3") || have_executable("python"),
            "pip" => have_executable("pip3") || have_executable("pip"),
            "npm" => have_executable("npm"),
            "uv" => have_executable("uv"),
            "git" => have_executable("git"),
            other => have_executable(other),
        };
        if !ok {
            missing.push(r.clone());
        }
    }
    if missing.is_empty() {
        Ok(())
    } else {
        Err(format!(
            "Missing prerequisites: {} — install them and retry.",
            missing.join(", ")
        ))
    }
}

fn install_script_for(entry: &CatalogModule) -> Option<String> {
    #[cfg(target_os = "windows")]
    {
        if let Some(s) = entry.install_script_windows.as_ref().filter(|s| !s.trim().is_empty()) {
            return Some(s.clone());
        }
    }
    #[cfg(target_os = "macos")]
    {
        if let Some(s) = entry.install_script_darwin.as_ref().filter(|s| !s.trim().is_empty()) {
            return Some(s.clone());
        }
    }
    entry.install_script.clone()
}

fn run_shell_in(dir: &Path, script: &str) -> Result<(), String> {
    if script.trim().is_empty() {
        return Ok(());
    }
    #[cfg(windows)]
    {
        let status = Command::new("cmd")
            .args(["/C", script])
            .current_dir(dir)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .status()
            .map_err(|e| format!("install script: {e}"))?;
        if !status.success() {
            return Err(format!("install script failed (exit {status})"));
        }
    }
    #[cfg(not(windows))]
    {
        let status = Command::new("sh")
            .args(["-lc", script])
            .current_dir(dir)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .status()
            .map_err(|e| format!("install script: {e}"))?;
        if !status.success() {
            return Err(format!("install script failed (exit {status})"));
        }
    }
    Ok(())
}

fn git_shallow_clone(repo: &str, branch: &str, dest: &Path) -> Result<(), String> {
    if dest.exists() {
        fs::remove_dir_all(dest).map_err(|e| e.to_string())?;
    }
    fs::create_dir_all(dest.parent().unwrap_or(dest)).map_err(|e| e.to_string())?;
    let url = if repo.starts_with("http") {
        repo.to_string()
    } else {
        format!("https://github.com/{repo}.git")
    };
    let status = Command::new("git")
        .args([
            "clone",
            "--depth",
            "1",
            "--branch",
            branch,
            &url,
            &dest.to_string_lossy(),
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .status()
        .map_err(|e| format!("git clone: {e} — install Git and retry"))?;
    if !status.success() {
        return Err(format!("git clone failed for {repo} (exit {status})"));
    }
    Ok(())
}

pub async fn install_module(id: String, catalog_url: Option<String>) -> Result<InstalledModule, String> {
    let catalog = fetch_catalog(catalog_url).await?;
    let entry = find_catalog_entry(&catalog, &id)
        .ok_or_else(|| format!("Module '{id}' not found in catalog"))?;

    if is_installed(&id) {
        return Err(format!("Module '{id}' is already installed"));
    }

    preflight(&entry.requires)?;

    let install_dir = match entry.kind.as_str() {
        "component" => None,
        "git" => {
            let repo = entry
                .repo
                .as_deref()
                .ok_or_else(|| format!("Module '{id}' missing repo"))?;
            let branch = entry.branch.as_deref().unwrap_or("main");
            let dir = module_install_dir(&id);
            git_shallow_clone(repo, branch, &dir)?;
            if let Some(script) = install_script_for(entry) {
                if !script.trim().is_empty() && !script.starts_with("echo ") {
                    run_shell_in(&dir, &script)?;
                }
            }
            Some(dir.to_string_lossy().to_string())
        }
        other => return Err(format!("Unsupported module kind: {other}")),
    };

    let installed = InstalledModule {
        id: entry.id.clone(),
        name: entry.name.clone(),
        kind: entry.kind.clone(),
        category: entry.category.clone(),
        enabled: true,
        installed_at: now_iso(),
        version: "1.0.0".into(),
        install_dir: install_dir.clone(),
        component_id: entry.component_id.clone(),
        launch_url: entry.launch_url.clone(),
        launch_command: entry.launch_command.clone(),
    };

    let mut reg = load_registry();
    reg.modules.push(installed.clone());
    save_registry(&reg)?;

    Ok(installed)
}

pub fn uninstall_module(id: String) -> Result<(), String> {
    let mut reg = load_registry();
    let idx = reg
        .modules
        .iter()
        .position(|m| m.id == id)
        .ok_or_else(|| format!("Module '{id}' is not installed"))?;
    let removed = reg.modules.remove(idx);
    save_registry(&reg)?;

    if let Some(dir) = removed.install_dir {
        let path = PathBuf::from(dir);
        if path.starts_with(&installed_root()) && path.exists() {
            let _ = fs::remove_dir_all(path);
        }
    }
    Ok(())
}

pub fn set_module_enabled(id: String, enabled: bool) -> Result<InstalledModule, String> {
    let mut reg = load_registry();
    let m = reg
        .modules
        .iter_mut()
        .find(|m| m.id == id)
        .ok_or_else(|| format!("Module '{id}' is not installed"))?;
    m.enabled = enabled;
    let out = m.clone();
    save_registry(&reg)?;
    Ok(out)
}

pub fn launch_module(id: String) -> Result<Value, String> {
    let reg = load_registry();
    let m = reg
        .modules
        .iter()
        .find(|m| m.id == id)
        .ok_or_else(|| format!("Module '{id}' is not installed"))?;

    if m.kind == "component" {
        return Ok(json!({
            "ok": true,
            "mode": "component",
            "component_id": m.component_id,
            "launch_url": m.launch_url,
        }));
    }

    let dir = m
        .install_dir
        .as_ref()
        .map(PathBuf::from)
        .ok_or_else(|| "Module has no install directory".to_string())?;
    if !dir.is_dir() {
        return Err(format!("Install dir missing: {}", dir.display()));
    }

    let launch_cmd = m.launch_command.clone().unwrap_or_else(|| {
        load_bundled_catalog()
            .ok()
            .and_then(|c| find_catalog_entry(&c, &id).and_then(|e| e.launch_command.clone()))
            .unwrap_or_else(|| "npm start".to_string())
    });

    let requires = load_bundled_catalog()
        .ok()
        .and_then(|c| {
            find_catalog_entry(&c, &id).map(|e| e.requires.clone())
        })
        .unwrap_or_default();
    preflight(&requires)?;

    #[cfg(windows)]
    let child = Command::new("cmd")
        .args(["/C", "start", "", "cmd", "/C", &launch_cmd])
        .current_dir(&dir)
        .spawn()
        .map_err(|e| format!("launch: {e}"))?;

    #[cfg(not(windows))]
    let child = Command::new("sh")
        .args(["-lc", &launch_cmd])
        .current_dir(&dir)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("launch: {e}"))?;

    Ok(json!({
        "ok": true,
        "mode": "process",
        "pid": child.id(),
        "launch_url": m.launch_url,
        "install_dir": dir.to_string_lossy(),
    }))
}

pub fn merge_catalog_with_installed(catalog: &ModuleCatalog) -> Value {
    let reg = load_registry();
    let installed_ids: std::collections::HashSet<_> =
        reg.modules.iter().map(|m| m.id.as_str()).collect();

    let modules: Vec<Value> = catalog
        .modules
        .iter()
        .map(|m| {
            let inst = reg.modules.iter().find(|i| i.id == m.id);
            json!({
                "id": m.id,
                "name": m.name,
                "description": m.description,
                "category": m.category,
                "kind": m.kind,
                "component_id": m.component_id,
                "repo": m.repo,
                "size_mb": m.size_mb,
                "tags": m.tags,
                "native_rust": m.native_rust,
                "requires": m.requires,
                "installed": installed_ids.contains(m.id.as_str()),
                "enabled": inst.map(|i| i.enabled).unwrap_or(false),
                "installed_at": inst.map(|i| i.installed_at.clone()).unwrap_or_default(),
                "launch_url": m.launch_url,
            })
        })
        .collect();

    json!({
        "version": catalog.version,
        "updated": catalog.updated,
        "publisher": catalog.publisher,
        "catalog_url": catalog.catalog_url,
        "categories": catalog.categories,
        "modules": modules,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bundled_catalog_parses() {
        let cat = load_bundled_catalog().expect("catalog");
        assert!(!cat.modules.is_empty());
        assert!(cat.modules.iter().any(|m| m.id == "architecture-visualizer"));
        assert!(cat.modules.iter().any(|m| m.id == "portable-projects"));
        assert!(cat.modules.iter().any(|m| m.id == "dependency-check-sca"));
    }

    #[test]
    fn bundled_catalog_ids_are_unique() {
        let cat = load_bundled_catalog().expect("catalog");
        let mut ids: Vec<&str> = cat.modules.iter().map(|m| m.id.as_str()).collect();
        ids.sort_unstable();
        let mut deduped = ids.clone();
        deduped.dedup();
        assert_eq!(ids.len(), deduped.len(), "duplicate module ids in catalog");
    }

    #[test]
    fn bundled_catalog_entries_are_well_formed() {
        let cat = load_bundled_catalog().expect("catalog");
        for m in &cat.modules {
            match m.kind.as_str() {
                "git" => assert!(
                    m.repo.is_some(),
                    "module '{}' is kind=git but has no repo",
                    m.id
                ),
                "component" => assert!(
                    m.component_id.is_some(),
                    "module '{}' is kind=component but has no component_id",
                    m.id
                ),
                other => panic!("module '{}' has unknown kind '{other}'", m.id),
            }
        }
    }

    #[test]
    fn catalog_categories_cover_all_modules() {
        let cat = load_bundled_catalog().expect("catalog");
        let cat_ids: std::collections::HashSet<&str> =
            cat.categories.iter().map(|c| c.id.as_str()).collect();
        for m in &cat.modules {
            assert!(
                cat_ids.contains(m.category.as_str()),
                "module '{}' references undeclared category '{}'",
                m.id,
                m.category
            );
        }
    }

    #[test]
    fn retired_modules_are_uninstalled_and_left_out_of_the_catalog() {
        let keep = InstalledModule {
            id: "dvc-integration".to_string(),
            name: "DVC".to_string(),
            kind: "component".to_string(),
            category: "ai-ml".to_string(),
            enabled: true,
            installed_at: "0".to_string(),
            version: "1.0.0".to_string(),
            install_dir: None,
            component_id: Some("dvc-integration".to_string()),
            launch_url: None,
            launch_command: None,
        };
        let retired = InstalledModule { id: "ml-training-ui".to_string(), name: "Visual Model Builder".to_string(), ..keep.clone() };
        let reg = ModuleRegistry { version: 2, catalog_url: DEFAULT_CATALOG_URL.to_string(), modules: vec![keep, retired] };
        let (after, changed) = without_retired(reg);
        assert!(changed);
        assert_eq!(after.modules.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["dvc-integration"]);
        let catalog = load_bundled_catalog().expect("catalog");
        for id in RETIRED_MODULES {
            assert!(catalog.modules.iter().all(|m| m.id != *id), "{id} is still in the catalog");
        }
    }

    #[test]
    fn migrate_registry_converts_git_to_component_and_drops_install_dir() {
        let catalog = load_bundled_catalog().expect("catalog");
        let entry = catalog
            .modules
            .iter()
            .find(|m| m.kind == "component")
            .expect("at least one component module in catalog");

        let stale = InstalledModule {
            id: entry.id.clone(),
            name: entry.name.clone(),
            kind: "git".to_string(),
            category: entry.category.clone(),
            enabled: true,
            installed_at: "0".to_string(),
            version: "1.0.0".to_string(),
            install_dir: Some("/nonexistent/dead-clone-dir".to_string()),
            component_id: None,
            launch_url: None,
            launch_command: Some("npm start".to_string()),
        };
        let reg = ModuleRegistry {
            version: 1,
            catalog_url: DEFAULT_CATALOG_URL.to_string(),
            modules: vec![stale],
        };

        let migrated = migrate_registry(reg);
        assert_eq!(migrated.version, CURRENT_REGISTRY_VERSION);
        let m = &migrated.modules[0];
        assert_eq!(m.kind, "component");
        assert_eq!(m.component_id.as_deref(), entry.component_id.as_deref());
        assert!(m.install_dir.is_none());

        // Idempotent: re-running migration on an already-migrated registry
        // is a no-op.
        let twice = migrate_registry(migrated.clone());
        assert_eq!(twice.version, migrated.version);
        assert_eq!(twice.modules[0].kind, migrated.modules[0].kind);
    }
}

