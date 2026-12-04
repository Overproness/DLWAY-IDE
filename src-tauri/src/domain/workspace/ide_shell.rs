//! DLWAY shell resolver — our own Git Bash / PortableGit (not Hermes subprocess).
//!
//! Bundle layout (same as Git for Windows portable):
//!   `{DLWAY_HOME}/git/bin/bash.exe` + `usr/bin/` on PATH for grep, sed, ssh, etc.
//!
//! DLWAY does not ship Git: when the computer has none, the first launch downloads it to DLWAY_HOME.

use futures::StreamExt;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::io::Write;
use std::path::{Path, PathBuf};

pub fn dlway_home() -> PathBuf {
    if let Ok(h) = std::env::var("DLWAY_HOME") {
        if !h.trim().is_empty() {
            return PathBuf::from(h.trim());
        }
    }
    #[cfg(windows)]
    {
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            return PathBuf::from(local).join("DLWAY");
        }
    }
    if let Ok(home) = std::env::var("USERPROFILE") {
        return PathBuf::from(home).join(".dlway");
    }
    if let Ok(home) = std::env::var("HOME") {
        return PathBuf::from(home).join(".dlway");
    }
    PathBuf::from(".dlway")
}

fn portable_git_root() -> PathBuf {
    if let Ok(p) = std::env::var("DLWAY_PORTABLE_GIT_DIR") {
        if !p.trim().is_empty() {
            return PathBuf::from(p.trim());
        }
    }
    dlway_home().join("git")
}

/// Source Control and checkpoints run plain `git`. When the computer has none, DLWAY's own copy
/// goes at the end of PATH, so that it works and a git the user installs later still wins.
/// Call before any thread starts.
pub fn add_own_git_to_path() {
    if !cfg!(windows) || which::which("git").is_ok() {
        return;
    }
    let path = std::env::var_os("PATH").unwrap_or_default();
    let mut dirs: Vec<PathBuf> = std::env::split_paths(&path).collect();
    // The folder may appear only later: the first launch downloads Git into it.
    dirs.push(portable_git_root().join("cmd"));
    if let Ok(joined) = std::env::join_paths(dirs) {
        std::env::set_var("PATH", joined);
    }
}

fn file_exists(p: &Path) -> bool {
    p.is_file()
}

/// Git for Windows' own portable build, from its release page. DLWAY does not ship it, so the
/// duties of its GPL licence stay with that project.
const GIT_RELEASE: &str = "https://github.com/git-for-windows/git/releases/download/v2.54.0.windows.1";
/// A slow link gets all the time it needs: only silence this long ends an attempt.
const STALL: std::time::Duration = std::time::Duration::from_secs(90);

struct GitDownload {
    url: String,
    sha256: &'static str,
}

fn portable_git_download() -> Option<GitDownload> {
    let (file, sha256) = if cfg!(target_arch = "x86_64") {
        ("PortableGit-2.54.0-64-bit.7z.exe", "bea006a6cc69673f27b1647e84ab3a68e912fbc175ab6320c5987e012897f311")
    } else if cfg!(target_arch = "aarch64") {
        ("PortableGit-2.54.0-arm64.7z.exe", "f8e92cd3359fcbb96998cfd606a536ccc6dbfb23c04e12b29042f9ba45b6b0c7")
    } else {
        return None;
    };
    Some(GitDownload { url: format!("{GIT_RELEASE}/{file}"), sha256 })
}

/// Gets Git when the computer has none. Returns whether it installed it.
pub async fn ensure_portable_git_installed() -> Result<bool, String> {
    static ONE_AT_A_TIME: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _turn = ONE_AT_A_TIME.lock().await;
    let dest = portable_git_root();
    if !cfg!(windows) || dest.join("cmd").join("git.exe").is_file() || which::which("git").is_ok() {
        return Ok(false);
    }
    download_portable_git(dest).await?;
    Ok(true)
}

async fn download_portable_git(dest: PathBuf) -> Result<(), String> {
    let download = portable_git_download().ok_or("There is no Git download for this processor.")?;
    let parent = dest.parent().ok_or("Bad install folder")?;
    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let partial = parent.join("git-download.partial");
    fetch_resumable(&download, &partial).await?;
    tokio::task::spawn_blocking(move || unpack_portable_git(&partial, &dest))
        .await
        .map_err(|e| e.to_string())?
}

/// Downloads into `partial`, carrying on from what an earlier attempt left there, and keeps the
/// file only if it matches the checksum.
async fn fetch_resumable(download: &GitDownload, partial: &Path) -> Result<(), String> {
    let failed = |e: reqwest::Error| format!("The Git download failed ({}). It carries on at the next start.", e.without_url());
    let silent = || "The Git download stopped answering. It carries on at the next start.".to_string();
    let have = std::fs::metadata(partial).map(|m| m.len()).unwrap_or(0);
    let client = reqwest::Client::builder()
        .user_agent("DLWAY")
        .connect_timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())?;
    let mut request = client.get(&download.url);
    if have > 0 {
        request = request.header(reqwest::header::RANGE, format!("bytes={have}-"));
    }
    let response = tokio::time::timeout(STALL, request.send()).await.map_err(|_| silent())?.map_err(failed)?;
    // 206: the rest. 200: all of it again. 416: nothing is missing, so go straight to the check.
    let file = match response.status().as_u16() {
        206 => Some(std::fs::OpenOptions::new().append(true).open(partial)),
        200 => Some(std::fs::File::create(partial)),
        416 if have > 0 => None,
        status => return Err(format!("The Git download failed: the server answered {status}.")),
    };
    if let Some(file) = file {
        let mut file = file.map_err(|e| e.to_string())?;
        let mut stream = response.bytes_stream();
        while let Some(chunk) = tokio::time::timeout(STALL, stream.next()).await.map_err(|_| silent())? {
            file.write_all(&chunk.map_err(failed)?).map_err(|e| e.to_string())?;
        }
    }
    let bytes = std::fs::read(partial).map_err(|e| e.to_string())?;
    let actual: String = Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect();
    if actual != download.sha256 {
        let _ = std::fs::remove_file(partial);
        return Err("The downloaded Git does not match the expected checksum, so it was not used.".to_string());
    }
    Ok(())
}

/// Runs the self-extracting archive into a folder beside `dest`, then moves that into place: a
/// half-unpacked Git is never used.
fn unpack_portable_git(archive: &Path, dest: &Path) -> Result<(), String> {
    let parent = dest.parent().ok_or("Bad install folder")?;
    let program = parent.join("git-download.exe");
    let unpacked = parent.join("git-unpacking");
    let _ = std::fs::remove_dir_all(&unpacked);
    std::fs::rename(archive, &program).map_err(|e| e.to_string())?;
    let status = crate::infrastructure::process_ext::hidden_command(&program)
        .arg(format!("-o{}", unpacked.display()))
        .arg("-y")
        .status();
    let _ = std::fs::remove_file(&program);
    let status = status.map_err(|e| format!("Could not unpack Git: {e}"))?;
    if !status.success() || !unpacked.join("cmd").join("git.exe").is_file() {
        let _ = std::fs::remove_dir_all(&unpacked);
        return Err(format!("Unpacking Git failed ({status})."));
    }
    if dest.exists() {
        std::fs::remove_dir_all(dest).map_err(|e| e.to_string())?;
    }
    std::fs::rename(&unpacked, dest).map_err(|e| e.to_string())
}

fn rg_exe_name() -> &'static str {
    if cfg!(windows) {
        "rg.exe"
    } else {
        "rg"
    }
}

fn portable_ripgrep_root() -> PathBuf {
    if let Ok(p) = std::env::var("DLWAY_RG_DIR") {
        if !p.trim().is_empty() {
            return PathBuf::from(p.trim());
        }
    }
    dlway_home().join("ripgrep")
}

/// Bundled ripgrep shipped inside the IDE installer (`bundles/ripgrep/rg.exe`).
pub fn installer_ripgrep_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            roots.push(dir.join("bundles").join("ripgrep"));
            roots.push(dir.join("resources").join("bundles").join("ripgrep"));
        }
    }
    if let Ok(manifest) = std::env::var("CARGO_MANIFEST_DIR") {
        roots.push(PathBuf::from(manifest).join("bundles").join("ripgrep"));
    }
    roots
}

fn repo_bundles_ripgrep() -> Option<PathBuf> {
    let mut roots = installer_ripgrep_roots();
    if let Ok(manifest) = std::env::var("CARGO_MANIFEST_DIR") {
        if let Some(root) = PathBuf::from(manifest).parent() {
            roots.push(root.to_path_buf());
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        roots.push(cwd.clone());
        if let Some(p) = cwd.parent() {
            roots.push(p.to_path_buf());
        }
    }
    for root in roots {
        let cand = root.join("bundles").join("ripgrep");
        if cand.join(rg_exe_name()).is_file() {
            return Some(cand);
        }
        if root.ends_with("ripgrep") && root.join(rg_exe_name()).is_file() {
            return Some(root);
        }
        let cand2 = root.join("src-tauri").join("bundles").join("ripgrep");
        if cand2.join(rg_exe_name()).is_file() {
            return Some(cand2);
        }
    }
    None
}

/// Copy bundled `rg` into `%LOCALAPPDATA%\\DLWAY\\ripgrep` on first launch.
pub fn ensure_ripgrep_installed() -> Result<bool, String> {
    let dest_dir = portable_ripgrep_root();
    let dest = dest_dir.join(rg_exe_name());
    if dest.is_file() {
        return Ok(false);
    }
    let Some(src_dir) = repo_bundles_ripgrep() else {
        return Ok(false);
    };
    let src = src_dir.join(rg_exe_name());
    if !src.is_file() {
        return Ok(false);
    }
    std::fs::create_dir_all(dlway_home()).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dest_dir).map_err(|e| e.to_string())?;
    std::fs::copy(&src, &dest).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(meta) = std::fs::metadata(&dest) {
            let mut perms = meta.permissions();
            perms.set_mode(0o755);
            let _ = std::fs::set_permissions(&dest, perms);
        }
    }
    Ok(true)
}

/// Resolve bundled or installed ripgrep — preferred over system PATH.
pub fn resolve_rg_exe() -> Option<PathBuf> {
    if let Ok(p) = std::env::var("DLWAY_RG_PATH") {
        let pb = PathBuf::from(p.trim());
        if file_exists(&pb) {
            return Some(pb);
        }
    }
    let installed = portable_ripgrep_root().join(rg_exe_name());
    if file_exists(&installed) {
        return Some(installed);
    }
    if let Some(dir) = repo_bundles_ripgrep() {
        let bundled = dir.join(rg_exe_name());
        if file_exists(&bundled) {
            return Some(bundled);
        }
    }
    which::which("rg").ok().or_else(|| which::which("rg.exe").ok())
}

/// Resolve Git Bash executable for agent + IDE terminal.
pub fn resolve_git_bash_exe() -> Option<PathBuf> {
    if let Ok(p) = std::env::var("DLWAY_GIT_BASH_PATH") {
        let pb = PathBuf::from(p.trim());
        if file_exists(&pb) {
            return Some(pb);
        }
    }

    let root = portable_git_root();
    for sub in ["bin/bash.exe", "usr/bin/bash.exe", "bin/sh.exe", "usr/bin/sh.exe"] {
        let cand = root.join(sub);
        if file_exists(&cand) {
            return Some(cand);
        }
    }

    for path in [
        r"C:\Program Files\Git\bin\bash.exe",
        r"C:\Program Files (x86)\Git\bin\bash.exe",
        r"C:\Program Files\Git\usr\bin\bash.exe",
    ] {
        let cand = PathBuf::from(path);
        if file_exists(&cand) {
            return Some(cand);
        }
    }

    if let Ok(path) = which::which("bash.exe") {
        return Some(path);
    }
    if let Ok(path) = which::which("bash") {
        return Some(path);
    }
    None
}

pub fn resolve_sh_exe() -> Option<PathBuf> {
    if let Some(bash) = resolve_git_bash_exe() {
        return Some(bash);
    }
    for path in [
        r"C:\Program Files\Git\bin\sh.exe",
        r"C:\Program Files (x86)\Git\bin\sh.exe",
        r"C:\Program Files\Git\usr\bin\sh.exe",
    ] {
        let cand = PathBuf::from(path);
        if file_exists(&cand) {
            return Some(cand);
        }
    }
    which::which("sh.exe").ok().or_else(|| which::which("sh").ok())
}

/// Extra PATH dirs so `grep`, `git`, `curl`, etc. work in Git Bash sessions.
pub fn git_bash_path_extensions() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    let mut roots: Vec<PathBuf> = vec![portable_git_root()];
    if let Some(bash) = resolve_git_bash_exe() {
        if let Some(git_root) = bash.parent().and_then(|p| p.parent()) {
            roots.push(git_root.to_path_buf());
        }
    }
    for root in roots {
        for sub in ["bin", "usr/bin", "cmd", "mingw64/bin"] {
            let d = root.join(sub);
            if d.is_dir() {
                dirs.push(d);
            }
        }
    }
    // Bundled ripgrep — `rg` in Git Bash + agent without manual install
    let rg_installed = portable_ripgrep_root();
    if rg_installed.is_dir() {
        dirs.push(rg_installed);
    }
    if let Some(rg_bundle) = repo_bundles_ripgrep() {
        dirs.push(rg_bundle);
    }
    dirs.sort();
    dirs.dedup();
    dirs
}

pub fn augmented_path_for_git_bash() -> Option<String> {
    let extras: Vec<String> = git_bash_path_extensions()
        .iter()
        .map(|p| p.to_string_lossy().to_string())
        .collect();
    if extras.is_empty() {
        return None;
    }
    let base = std::env::var("PATH").unwrap_or_default();
    Some(format!("{};{}", extras.join(";"), base))
}

#[tauri::command]
pub fn ide_shell_status() -> Result<Value, String> {
    let git_bash = resolve_git_bash_exe();
    let sh = resolve_sh_exe();
    let home = dlway_home();
    let bundle = portable_git_root();
    let rg = resolve_rg_exe();
    let rg_bundle = repo_bundles_ripgrep();
    Ok(json!({
        "dlwayHome": home.to_string_lossy(),
        "portableGitDir": bundle.to_string_lossy(),
        "ripgrepDir": portable_ripgrep_root().to_string_lossy(),
        "gitBash": git_bash.as_ref().map(|p| p.to_string_lossy().to_string()),
        "sh": sh.as_ref().map(|p| p.to_string_lossy().to_string()),
        "rg": rg.as_ref().map(|p| p.to_string_lossy().to_string()),
        "ready": git_bash.is_some(),
        "ripgrepReady": rg.is_some(),
        "ripgrepBundledSource": rg_bundle.as_ref().map(|p| p.to_string_lossy().to_string()),
        "pathExtensions": git_bash_path_extensions().iter().map(|p| p.to_string_lossy().to_string()).collect::<Vec<_>>(),
        "installHint": "When the computer has no Git, DLWAY downloads it to %LOCALAPPDATA%\\DLWAY\\git on first launch (needs internet)."
    }))
}

#[tauri::command]
pub fn ide_git_bash_path() -> Result<Value, String> {
    Ok(json!({
        "path": resolve_git_bash_exe().map(|p| p.to_string_lossy().to_string()),
        "dlwayHome": dlway_home().to_string_lossy(),
    }))
}

#[tauri::command]
pub fn ide_ensure_ripgrep() -> Result<Value, String> {
    let installed = ensure_ripgrep_installed()?;
    Ok(json!({
        "installed": installed,
        "ready": resolve_rg_exe().is_some(),
        "rg": resolve_rg_exe().map(|p| p.to_string_lossy().to_string()),
        "dir": portable_ripgrep_root().to_string_lossy(),
    }))
}

/// Which Git the IDE uses, for the first-run setup (docs/native-port/15 item 8): the one on PATH (DLWAY's own copy
/// sits at the end of PATH when the computer has none), its version, and whether it is DLWAY's copy.
#[tauri::command]
pub async fn ide_git_info() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let Ok(git) = which::which("git") else {
            return json!({ "found": false, "downloading": cfg!(windows) });
        };
        use crate::process_ext::CommandExtHidden;
        let version = std::process::Command::new(&git)
            .arg("--version")
            .hidden()
            .output()
            .ok()
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().trim_start_matches("git version ").to_string());
        let own = git.starts_with(portable_git_root());
        json!({ "found": true, "path": git.to_string_lossy(), "version": version, "own": own })
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn ide_ensure_portable_git() -> Result<Value, String> {
    let installed = ensure_portable_git_installed().await?;
    Ok(json!({
        "installed": installed,
        "ready": resolve_git_bash_exe().is_some(),
        "gitBash": resolve_git_bash_exe().map(|p| p.to_string_lossy().to_string()),
    }))
}

#[cfg(test)]
mod git_download_tests {
    use super::*;
    use axum::{http::{header, HeaderMap, StatusCode}, routing::get, Router};
    use std::sync::{Arc, Mutex};

    const FILE: &[u8] = b"pretend this is a sixty megabyte archive";

    /// A local server that honours `Range`, and records what was asked.
    async fn server() -> (String, Arc<Mutex<Vec<Option<String>>>>) {
        let asked: Arc<Mutex<Vec<Option<String>>>> = Arc::default();
        let log = asked.clone();
        let app = Router::new().route(
            "/git",
            get(move |headers: HeaderMap| {
                let range = headers.get(header::RANGE).and_then(|v| v.to_str().ok()).map(str::to_string);
                log.lock().unwrap().push(range.clone());
                async move {
                    match range.and_then(|r| r.strip_prefix("bytes=")?.strip_suffix('-')?.parse::<usize>().ok()) {
                        Some(from) if from >= FILE.len() => (StatusCode::RANGE_NOT_SATISFIABLE, Vec::new()),
                        Some(from) => (StatusCode::PARTIAL_CONTENT, FILE[from..].to_vec()),
                        None => (StatusCode::OK, FILE.to_vec()),
                    }
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/git", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        (url, asked)
    }

    fn checksum() -> &'static str {
        Box::leak(Sha256::digest(FILE).iter().map(|b| format!("{b:02x}")).collect::<String>().into_boxed_str())
    }

    #[tokio::test]
    async fn a_download_carries_on_where_it_stopped() {
        let (url, asked) = server().await;
        let download = GitDownload { url, sha256: checksum() };
        let folder = tempfile::tempdir().unwrap();
        let partial = folder.path().join("git.partial");

        std::fs::write(&partial, &FILE[..10]).unwrap();
        fetch_resumable(&download, &partial).await.unwrap();
        assert_eq!(std::fs::read(&partial).unwrap(), FILE);

        // Already complete: nothing is fetched again.
        fetch_resumable(&download, &partial).await.unwrap();
        assert_eq!(std::fs::read(&partial).unwrap(), FILE);

        assert_eq!(*asked.lock().unwrap(), vec![Some("bytes=10-".to_string()), Some(format!("bytes={}-", FILE.len()))]);
    }

    #[tokio::test]
    async fn a_damaged_download_is_thrown_away() {
        let (url, _) = server().await;
        let download = GitDownload { url, sha256: checksum() };
        let folder = tempfile::tempdir().unwrap();
        let partial = folder.path().join("git.partial");
        std::fs::write(&partial, b"WRONG start").unwrap();
        assert!(fetch_resumable(&download, &partial).await.unwrap_err().contains("checksum"));
        assert!(!partial.exists(), "the next attempt must start clean");
        fetch_resumable(&download, &partial).await.unwrap();
        assert_eq!(std::fs::read(&partial).unwrap(), FILE);
    }

    /// `cargo test --lib git_download -- --ignored`: about 60 MB from the Git for Windows release.
    #[tokio::test]
    #[ignore = "downloads Git for Windows"]
    async fn downloads_verifies_and_unpacks_git() {
        let folder = tempfile::tempdir().unwrap();
        let dest = folder.path().join("git");
        download_portable_git(dest.clone()).await.unwrap();
        let version = std::process::Command::new(dest.join("cmd").join("git.exe")).arg("--version").output().unwrap();
        assert!(String::from_utf8_lossy(&version.stdout).starts_with("git version 2.54.0"));
        assert!(dest.join("bin").join("bash.exe").is_file());
        for leftover in ["git-unpacking", "git-download.exe", "git-download.partial"] {
            assert!(!folder.path().join(leftover).exists(), "{leftover} left behind");
        }
    }
}
