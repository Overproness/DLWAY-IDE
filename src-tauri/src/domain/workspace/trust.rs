//! Workspace trust: which folders may run their own code (docs/mvs/decisions.md D-15).
//!
//! A folder received from someone else can carry a Python environment (`.venv`), a Python selection
//! (`.dlway/studio-desktop.json`), scripts and pipelines. Nothing from such a folder runs until the person has
//! said they trust it. The answer is kept in the app's own data (`<DLWAY home>/trusted-folders.json`), never in
//! the folder, and only Rust grants it, after a native dialog the page cannot answer for the person. The gate is
//! checked by every Rust command that would start code for a folder (`require`), so no page code can skip it.
//!
//! Trusting a folder trusts what is inside it, as in VS Code.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

#[derive(Default, Serialize, Deserialize)]
struct TrustFile {
    #[serde(default)]
    trusted: Vec<String>,
}

/// One lock for every read-modify-write of the file in this process.
static LOCK: Mutex<()> = Mutex::new(());

/// The file the app keeps the list in.
pub fn trust_file() -> PathBuf {
    crate::domain::studio::dlway_home().join("trusted-folders.json")
}

/// A folder as it is compared: absolute, resolved where it exists, forward slashes, no trailing slash, and
/// lower case on Windows (where paths are not case sensitive).
pub fn normalize(path: &Path) -> String {
    let resolved = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let mut text = resolved.to_string_lossy().replace('\\', "/");
    for prefix in ["//?/UNC/", "//?/"] {
        if let Some(rest) = text.strip_prefix(prefix) {
            text = if prefix == "//?/UNC/" { format!("//{rest}") } else { rest.to_string() };
        }
    }
    while text.len() > 1 && text.ends_with('/') && !text.ends_with(":/") {
        text.pop();
    }
    if cfg!(windows) {
        text = text.to_lowercase();
    }
    text
}

/// Whether `child` is `folder` or inside it (both already normalised).
fn within(child: &str, folder: &str) -> bool {
    child == folder || (child.starts_with(folder) && (folder.ends_with('/') || child[folder.len()..].starts_with('/')))
}

/// Whether `path` is `folder` or inside it.
pub fn is_inside(path: &Path, folder: &Path) -> bool {
    within(&normalize(path), &normalize(folder))
}

fn read(file: &Path) -> TrustFile {
    std::fs::read_to_string(file).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default()
}

fn write(file: &Path, data: &TrustFile) -> Result<(), String> {
    if let Some(parent) = file.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("Could not keep the trusted folders: {e}"))?;
    }
    let text = serde_json::to_string_pretty(data).map_err(|e| e.to_string())?;
    let temp = file.with_extension("json.tmp");
    std::fs::write(&temp, text).map_err(|e| format!("Could not keep the trusted folders: {e}"))?;
    std::fs::rename(&temp, file).map_err(|e| format!("Could not keep the trusted folders: {e}"))
}

/// Whether the folder (or a folder that holds it) is trusted, according to `file`.
pub fn is_trusted_in(file: &Path, folder: &Path) -> bool {
    let wanted = normalize(folder);
    read(file).trusted.iter().any(|trusted| within(&wanted, trusted))
}

/// Trusts or stops trusting a folder, in `file`. Stopping also removes trust given to folders inside it.
pub fn set_trusted_in(file: &Path, folder: &Path, trusted: bool) -> Result<(), String> {
    let _guard = LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let wanted = normalize(folder);
    let mut data = read(file);
    if trusted {
        if data.trusted.iter().any(|t| within(&wanted, t)) {
            return Ok(());
        }
        // Folders inside the new one are covered by it.
        data.trusted.retain(|t| !within(t, &wanted));
        data.trusted.push(wanted);
    } else {
        // Stopping trust in a folder stops it everywhere inside it too; a folder that holds this one keeps its own.
        data.trusted.retain(|t| !within(t, &wanted) && t != &wanted);
    }
    data.trusted.sort();
    write(file, &data)
}

/// The trusted folders, as stored.
pub fn list_in(file: &Path) -> Vec<String> {
    read(file).trusted
}

pub fn is_trusted(folder: &Path) -> bool {
    is_trusted_in(&trust_file(), folder)
}

pub fn set_trusted(folder: &Path, trusted: bool) -> Result<(), String> {
    set_trusted_in(&trust_file(), folder, trusted)
}

/// The error a refused command returns: `untrusted|<folder>|<message>`, so the page can recognise it, offer to
/// trust that folder, and show only the message.
pub fn untrusted_error(folder: &Path) -> String {
    format!("untrusted|{}|This folder is not trusted, so DLWAY does not run its code or its Python. Trust the folder first (the banner at the top of the window).", folder.display())
}

/// The gate: an error unless the folder is trusted.
pub fn require(folder: &Path) -> Result<(), String> {
    if is_trusted(folder) {
        Ok(())
    } else {
        Err(untrusted_error(folder))
    }
}

/// The gate for an interpreter: one inside an untrusted folder may not even be started to ask its version.
pub fn require_interpreter(python: &Path, folder: Option<&Path>) -> Result<(), String> {
    match folder {
        Some(folder) if is_inside(python, folder) => require(folder),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("dlway-trust-{}-{}", std::process::id(), rand_suffix()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn rand_suffix() -> u128 {
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
    }

    #[test]
    fn nothing_is_trusted_until_said_so_and_trust_covers_what_is_inside() {
        let dir = scratch();
        let file = dir.join("trusted-folders.json");
        let project = dir.join("Project");
        let inner = project.join("data");
        std::fs::create_dir_all(&inner).unwrap();
        assert!(!is_trusted_in(&file, &project));
        set_trusted_in(&file, &project, true).unwrap();
        assert!(is_trusted_in(&file, &project));
        assert!(is_trusted_in(&file, &inner));
        assert!(!is_trusted_in(&file, &dir), "a folder that holds a trusted one is not trusted by it");
        // A sibling whose name starts the same is not inside.
        let sibling = dir.join("Project2");
        std::fs::create_dir_all(&sibling).unwrap();
        assert!(!is_trusted_in(&file, &sibling));
        set_trusted_in(&file, &project, false).unwrap();
        assert!(!is_trusted_in(&file, &inner));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn trusting_a_parent_replaces_the_folders_inside_it_and_untrusting_removes_them() {
        let dir = scratch();
        let file = dir.join("t.json");
        let a = dir.join("a");
        let b = a.join("b");
        std::fs::create_dir_all(&b).unwrap();
        set_trusted_in(&file, &b, true).unwrap();
        set_trusted_in(&file, &a, true).unwrap();
        assert_eq!(list_in(&file), vec![normalize(&a)]);
        set_trusted_in(&file, &a, false).unwrap();
        assert!(list_in(&file).is_empty());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn interpreters_inside_an_untrusted_folder_are_refused() {
        let dir = scratch();
        let project = dir.join("p");
        std::fs::create_dir_all(project.join(".venv").join("Scripts")).unwrap();
        let python = project.join(".venv").join("Scripts").join("python.exe");
        // `require_interpreter` reads the app's own file; check the pure parts here.
        assert!(is_inside(&python, &project));
        assert!(!is_inside(&dir.join("elsewhere").join("python.exe"), &project));
        assert!(require_interpreter(&dir.join("elsewhere").join("python.exe"), Some(&project)).is_ok());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_damaged_file_trusts_nothing() {
        let dir = scratch();
        let file = dir.join("t.json");
        std::fs::write(&file, "{not json").unwrap();
        assert!(!is_trusted_in(&file, &dir));
        set_trusted_in(&file, &dir, true).unwrap();
        assert!(is_trusted_in(&file, &dir));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn paths_compare_the_same_however_they_are_written() {
        let dir = scratch();
        let written = format!("{}/", dir.display());
        assert_eq!(normalize(Path::new(&written)), normalize(&dir));
        if cfg!(windows) {
            assert_eq!(normalize(Path::new(&dir.display().to_string().to_uppercase())), normalize(&dir));
        }
        let _ = std::fs::remove_dir_all(dir);
    }
}
