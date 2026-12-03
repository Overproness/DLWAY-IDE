//! Checks a proposed Rust file with `cargo check` on a throwaway copy of the project, so the
//! user's files are never touched. Backs the `verify_implementation` tool when it is given
//! `path` and `content`.
//!
//! The copy lives in the temp folder and keeps its own build folder between checks, so only the
//! first check of a project compiles its dependencies. A project whose path dependencies point
//! outside its Cargo workspace cannot be copied this way; the check then reports why it did not run.

use anyhow::{anyhow, bail, Context, Result};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, SystemTime};
use walkdir::WalkDir;

use crate::domain::pyenv::ops::kill_tree;
use crate::infrastructure::process_ext::TokioCommandExtHidden;

const TIMEOUT: Duration = Duration::from_secs(600);
/// Larger files are datasets or models, not source: they are left out of the copy.
const MAX_FILE_BYTES: u64 = 8 * 1024 * 1024;
const MAX_COPY_BYTES: u64 = 256 * 1024 * 1024;
const MAX_DIAGNOSTICS: usize = 50;
const SKIPPED_DIRS: &[&str] = &[".git", "node_modules", ".venv", "__pycache__", ".dlway"];

/// Checks of the same project share a folder, so they take turns.
static ONE_AT_A_TIME: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Diagnostic {
    /// `error` or `warning`.
    pub level: String,
    pub message: String,
    /// Relative to the Cargo workspace.
    pub file: Option<String>,
    pub line: Option<u64>,
    pub column: Option<u64>,
    pub code: Option<String>,
}

#[derive(Debug)]
pub struct Report {
    pub diagnostics: Vec<Diagnostic>,
    /// The file does not exist yet, so it is only compiled if something already declares it.
    pub new_file: bool,
}

/// Compiles the project as it would be if `path` held `content`.
pub async fn check_candidate(project_root: &Path, path: &str, content: &str) -> Result<Report> {
    let relative = safe_relative(project_root, path)?;
    let target_file = project_root.join(&relative);
    let crate_dir = nearest_manifest_dir(project_root, &relative)
        .ok_or_else(|| anyhow!("No Cargo.toml at or above {}", relative.display()))?;
    let workspace = workspace_dir(&crate_dir).await?;
    let in_workspace = canonical(&workspace)
        .and_then(|ws| Ok(canonical_parent_join(&target_file)?.strip_prefix(&ws)?.to_path_buf()))
        .context("The file is not inside its Cargo workspace")?;

    let _turn = ONE_AT_A_TIME.lock().await;
    let base = std::env::temp_dir().join("dlway-compile-check").join(short_hash(&workspace));
    let shadow = base.join("src");
    {
        let (workspace, shadow, content) = (workspace.clone(), shadow.clone(), content.to_string());
        tokio::task::spawn_blocking(move || -> Result<()> {
            if shadow.exists() {
                std::fs::remove_dir_all(&shadow).context("Could not clear the previous copy")?;
            }
            copy_sources(&workspace, &shadow)?;
            let candidate = shadow.join(&in_workspace);
            if let Some(parent) = candidate.parent() {
                std::fs::create_dir_all(parent)?;
            }
            std::fs::write(&candidate, content).context("Could not write the proposed file to the copy")
        })
        .await??;
    }

    let diagnostics = run_cargo_check(&shadow, &base.join("target")).await?;
    Ok(Report { diagnostics, new_file: !target_file.exists() })
}

/// The path the model gave, as a path below the project. Anything that could land outside it is refused.
fn safe_relative(project_root: &Path, path: &str) -> Result<PathBuf> {
    let given = PathBuf::from(path.trim().replace('\\', "/"));
    let given = match given.strip_prefix(project_root) {
        Ok(inside) => inside.to_path_buf(),
        Err(_) => given,
    };
    let mut relative = PathBuf::new();
    for part in given.components() {
        match part {
            Component::Normal(name) => relative.push(name),
            Component::CurDir => {}
            _ => bail!("The path must be inside the open project: {path}"),
        }
    }
    if relative.extension().and_then(|e| e.to_str()) != Some("rs") {
        bail!("Only Rust (.rs) files can be checked");
    }
    // A build script runs during the check, before anyone has seen or approved it.
    if relative.file_name().and_then(|n| n.to_str()) == Some("build.rs") {
        bail!("Build scripts are not checked, because checking one would run it");
    }
    Ok(relative)
}

fn nearest_manifest_dir(project_root: &Path, relative: &Path) -> Option<PathBuf> {
    relative
        .ancestors()
        .skip(1)
        .map(|dir| project_root.join(dir))
        .find(|dir| dir.join("Cargo.toml").is_file())
}

fn canonical(path: &Path) -> Result<PathBuf> {
    // `canonicalize` adds a `\\?\` prefix on Windows; both sides of a comparison get it.
    std::fs::canonicalize(path).with_context(|| format!("Could not resolve {}", path.display()))
}

/// Like `canonicalize`, for a file that may not exist yet.
fn canonical_parent_join(file: &Path) -> Result<PathBuf> {
    let mut missing = Vec::new();
    let mut existing = file;
    while !existing.exists() {
        missing.push(existing.file_name().ok_or_else(|| anyhow!("Bad path"))?.to_owned());
        existing = existing.parent().ok_or_else(|| anyhow!("Bad path"))?;
    }
    let mut resolved = canonical(existing)?;
    resolved.extend(missing.iter().rev());
    Ok(resolved)
}

async fn workspace_dir(crate_dir: &Path) -> Result<PathBuf> {
    let output = tokio::process::Command::new("cargo")
        .args(["locate-project", "--workspace", "--message-format", "plain", "--manifest-path"])
        .arg(crate_dir.join("Cargo.toml"))
        .hidden()
        .output()
        .await
        .context("Could not run cargo")?;
    if !output.status.success() {
        bail!("cargo could not read the project: {}", tail(&output.stderr));
    }
    let manifest = PathBuf::from(String::from_utf8_lossy(&output.stdout).trim());
    manifest.parent().map(Path::to_path_buf).ok_or_else(|| anyhow!("cargo returned no workspace"))
}

fn short_hash(path: &Path) -> String {
    let digest = Sha256::digest(path.to_string_lossy().as_bytes());
    digest.iter().take(8).map(|b| format!("{b:02x}")).collect()
}

fn skipped(entry: &walkdir::DirEntry) -> bool {
    if entry.depth() == 0 || !entry.file_type().is_dir() {
        return false;
    }
    // Cargo marks its build folders with CACHEDIR.TAG, whatever they are named.
    SKIPPED_DIRS.iter().any(|name| entry.file_name() == *name) || entry.path().join("CACHEDIR.TAG").is_file()
}

fn copy_sources(from: &Path, to: &Path) -> Result<()> {
    let mut copied = 0u64;
    let now = SystemTime::now();
    for entry in WalkDir::new(from).follow_links(false).into_iter().filter_entry(|e| !skipped(e)) {
        let entry = entry.context("Could not read the project")?;
        let target = to.join(entry.path().strip_prefix(from)?);
        if entry.file_type().is_dir() {
            std::fs::create_dir_all(&target)?;
        } else if entry.file_type().is_file() {
            let size = entry.metadata()?.len();
            if size > MAX_FILE_BYTES {
                continue;
            }
            copied += size;
            if copied > MAX_COPY_BYTES {
                bail!("The project is too large to copy for a check (over {} MB of files)", MAX_COPY_BYTES / 1024 / 1024);
            }
            std::fs::copy(entry.path(), &target)?;
            // Cargo compares file times with its last build. A copy that kept an older time than the
            // previous proposal would be taken as unchanged, and the proposal's result reused.
            let file = std::fs::File::options().write(true).open(&target);
            if let Ok(file) = file {
                let _ = file.set_modified(now);
            }
        }
    }
    Ok(())
}

async fn run_cargo_check(project: &Path, target_dir: &Path) -> Result<Vec<Diagnostic>> {
    let child = tokio::process::Command::new("cargo")
        .args(["check", "--all-targets", "--message-format=json"])
        .current_dir(project)
        .env("CARGO_TARGET_DIR", target_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .hidden()
        .spawn()
        .context("Could not run cargo")?;
    let pid = child.id();
    let wait = child.wait_with_output();
    tokio::pin!(wait);
    let output = match tokio::time::timeout(TIMEOUT, &mut wait).await {
        Ok(output) => output?,
        Err(_) => {
            if let Some(pid) = pid {
                kill_tree(pid);
            }
            bail!("cargo check took more than {} minutes", TIMEOUT.as_secs() / 60);
        }
    };
    let diagnostics = parse_messages(&String::from_utf8_lossy(&output.stdout));
    if !output.status.success() && !diagnostics.iter().any(|d| d.level == "error") {
        bail!("cargo check could not run: {}", tail(&output.stderr));
    }
    Ok(diagnostics)
}

/// Errors first, then warnings, each once.
fn parse_messages(stdout: &str) -> Vec<Diagnostic> {
    let mut found: Vec<Diagnostic> = Vec::new();
    for line in stdout.lines() {
        let Ok(value) = serde_json::from_str::<Value>(line) else { continue };
        if value["reason"] != "compiler-message" {
            continue;
        }
        let message = &value["message"];
        let level = message["level"].as_str().unwrap_or("");
        let level = if level.starts_with("error") { "error" } else if level == "warning" { "warning" } else { continue };
        let text = message["message"].as_str().unwrap_or("").to_string();
        let span = message["spans"].as_array().and_then(|spans| spans.iter().find(|s| s["is_primary"] == true));
        // rustc's closing summaries ("aborting due to…", "2 warnings emitted") carry no location.
        if span.is_none() && (text.starts_with("aborting due to") || text.ends_with("emitted")) {
            continue;
        }
        let diagnostic = Diagnostic {
            level: level.to_string(),
            message: text,
            file: span.and_then(|s| s["file_name"].as_str()).map(|f| f.replace('\\', "/")),
            line: span.and_then(|s| s["line_start"].as_u64()),
            column: span.and_then(|s| s["column_start"].as_u64()),
            code: message["code"]["code"].as_str().map(str::to_string),
        };
        // `--all-targets` compiles a library twice (alone and with its tests).
        if !found.contains(&diagnostic) {
            found.push(diagnostic);
        }
    }
    found.sort_by_key(|d| d.level != "error");
    found.truncate(MAX_DIAGNOSTICS);
    found
}

fn tail(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes);
    let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    lines[lines.len().saturating_sub(8)..].join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn message(level: &str, text: &str, line: Option<u64>) -> String {
        let spans = match line {
            Some(n) => serde_json::json!([{ "is_primary": true, "file_name": "src\\lib.rs", "line_start": n, "column_start": 5 }]),
            None => serde_json::json!([]),
        };
        serde_json::json!({ "reason": "compiler-message", "message": { "level": level, "message": text, "spans": spans, "code": { "code": "E0308" } } })
            .to_string()
    }

    #[test]
    fn messages_are_deduplicated_errors_first_without_summaries() {
        let stdout = [
            message("warning", "unused variable", Some(2)),
            message("error", "mismatched types", Some(3)),
            message("error", "mismatched types", Some(3)),
            message("error", "aborting due to 1 previous error", None),
            message("warning", "1 warning emitted", None),
            r#"{"reason":"build-finished","success":false}"#.to_string(),
        ]
        .join("\n");
        let found = parse_messages(&stdout);
        assert_eq!(found.len(), 2);
        assert_eq!(found[0].level, "error");
        assert_eq!(found[0].file.as_deref(), Some("src/lib.rs"));
        assert_eq!(found[0].line, Some(3));
        assert_eq!(found[1].level, "warning");
    }

    #[test]
    fn paths_that_leave_the_project_are_refused() {
        let root = Path::new("/work/project");
        for bad in ["../other/src/lib.rs", "src/../../x.rs", "/etc/x.rs", "build.rs", "crates/a/build.rs", "src/main.py", ""] {
            assert!(safe_relative(root, bad).is_err(), "{bad} should be refused");
        }
        assert_eq!(safe_relative(root, "./src\\lib.rs").unwrap(), PathBuf::from("src/lib.rs"));
        assert_eq!(safe_relative(root, "/work/project/src/lib.rs").unwrap(), PathBuf::from("src/lib.rs"));
    }

    #[tokio::test]
    async fn checks_the_proposal_without_touching_the_project() {
        let project = tempfile::tempdir().unwrap();
        let root = project.path();
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::write(
            root.join("Cargo.toml"),
            "[package]\nname = \"candidate_probe\"\nversion = \"0.1.0\"\nedition = \"2021\"\n\n[dependencies]\n",
        )
        .unwrap();
        let original = "pub fn answer() -> u32 { 42 }\n";
        std::fs::write(root.join("src/lib.rs"), original).unwrap();

        let broken = check_candidate(root, "src/lib.rs", "pub fn answer() -> u32 { \"no\" }\n").await.unwrap();
        assert!(broken.diagnostics.iter().any(|d| d.level == "error" && d.code.as_deref() == Some("E0308")), "{:?}", broken.diagnostics);
        assert!(!broken.new_file);
        assert_eq!(std::fs::read_to_string(root.join("src/lib.rs")).unwrap(), original);

        // The broken proposal must not leak into the next check of the unchanged project.
        let fine = check_candidate(root, "src/lib.rs", original).await.unwrap();
        assert!(fine.diagnostics.iter().all(|d| d.level != "error"), "{:?}", fine.diagnostics);

        let unreferenced = check_candidate(root, "src/extra.rs", "pub fn unused() {}\n").await.unwrap();
        assert!(unreferenced.new_file);
        assert!(!root.join("src/extra.rs").exists());

        let shadow = std::env::temp_dir().join("dlway-compile-check").join(short_hash(&workspace_dir(root).await.unwrap()));
        let _ = std::fs::remove_dir_all(shadow);
    }
}
