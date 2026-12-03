//! Finding the Pythons on this machine: the project's own environments, the ones DLWAY manages, conda,
//! the Windows launcher, `PATH` and pyenv. Each interpreter is asked its version once (cached by path
//! and modification time).

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::SystemTime;

use super::exec::python_in;
use super::parse::{conda_env_list, py_launcher_list};
use super::{Environment, Kind};
use crate::infrastructure::process_ext::CommandExtHidden;

/// The environment an interpreter belongs to: its prefix and what kind it is.
pub fn classify(python: &Path) -> (PathBuf, Kind) {
    let dir = python.parent().map(Path::to_path_buf).unwrap_or_default();
    let name = dir.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
    let prefix = if name == "scripts" || name == "bin" { dir.parent().map(Path::to_path_buf).unwrap_or(dir.clone()) } else { dir.clone() };
    if prefix.join("pyvenv.cfg").is_file() {
        (prefix, Kind::Venv)
    } else if prefix.join("conda-meta").is_dir() {
        (prefix, Kind::Conda)
    } else {
        (prefix, Kind::System)
    }
}

fn cache() -> &'static Mutex<HashMap<(PathBuf, Option<SystemTime>), Option<String>>> {
    static CACHE: OnceLock<Mutex<HashMap<(PathBuf, Option<SystemTime>), Option<String>>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// "3.12.8", asked of the interpreter itself.
pub fn probe_version(python: &Path) -> Option<String> {
    let modified = std::fs::metadata(python).and_then(|m| m.modified()).ok();
    let key = (python.to_path_buf(), modified);
    if let Some(known) = cache().lock().unwrap().get(&key) {
        return known.clone();
    }
    let output = Command::new(python).args(["-c", "import sys; print('.'.join(map(str, sys.version_info[:3])))"]).hidden().output().ok();
    let version = output.filter(|o| o.status.success()).map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).filter(|v| !v.is_empty());
    cache().lock().unwrap().insert(key, version.clone());
    version
}

/// The Microsoft Store's `python.exe` is a stub that opens the Store; it is not a Python.
fn is_store_stub(path: &Path) -> bool {
    path.to_string_lossy().to_lowercase().replace('/', "\\").contains("\\microsoft\\windowsapps\\")
}

/// A file DLWAY writes into an environment it created.
pub const MANAGED_MARKER: &str = ".dlway-managed";

fn describe(python: &Path, root: Option<&Path>) -> Option<Environment> {
    if is_store_stub(python) || !python.is_file() {
        return None;
    }
    let version = probe_version(python)?;
    let (prefix, kind) = classify(python);
    let in_project = root.map(|r| prefix.starts_with(r)).unwrap_or(false);
    // DLWAY marks the environments it creates; only those may be deleted by DLWAY.
    let managed = kind != Kind::System && prefix.join(MANAGED_MARKER).is_file();
    let name = match kind {
        Kind::Venv | Kind::Conda => prefix.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "environment".into()),
        Kind::System => format!("Python {version}"),
    };
    Some(Environment {
        id: python.to_string_lossy().into_owned(),
        kind,
        name,
        prefix: prefix.to_string_lossy().into_owned(),
        python: python.to_string_lossy().into_owned(),
        version,
        managed,
        in_project,
    })
}

fn run_text(program: &str, args: &[&str]) -> Option<String> {
    let output = Command::new(program).args(args).hidden().output().ok()?;
    output.status.success().then(|| String::from_utf8_lossy(&output.stdout).into_owned())
}

/// The conda executable: on `PATH`, or in the usual install folders.
pub fn find_conda() -> Option<PathBuf> {
    if let Ok(found) = which::which("conda") {
        return Some(found);
    }
    let home = dirs::home_dir()?;
    let names = ["miniconda3", "anaconda3", "miniforge3", "mambaforge"];
    for name in names {
        for base in [home.clone(), PathBuf::from("C:\\ProgramData")] {
            let root = base.join(name);
            let candidate = if cfg!(windows) { root.join("Scripts").join("conda.exe") } else { root.join("bin").join("conda") };
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

/// Every environment worth offering, de-duplicated by interpreter, the project's own first.
pub fn discover(root: Option<&Path>, home: &Path) -> Vec<Environment> {
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Some(root) = root {
        for name in [".venv", "venv", "env"] {
            let prefix = root.join(name);
            if prefix.join("pyvenv.cfg").is_file() {
                candidates.push(python_in(&prefix, Kind::Venv));
            }
        }
        let conda = root.join(".dlway").join("envs").join("conda");
        if conda.join("conda-meta").is_dir() {
            candidates.push(python_in(&conda, Kind::Conda));
        }
    }
    if let Ok(entries) = std::fs::read_dir(home.join("envs")) {
        for entry in entries.flatten() {
            let prefix = entry.path();
            if prefix.join("pyvenv.cfg").is_file() {
                candidates.push(python_in(&prefix, Kind::Venv));
            } else if prefix.join("conda-meta").is_dir() {
                candidates.push(python_in(&prefix, Kind::Conda));
            }
        }
    }
    if cfg!(windows) {
        if let Some(text) = run_text("py", &["-0p"]) {
            candidates.extend(py_launcher_list(&text).into_iter().map(PathBuf::from));
        }
    }
    for name in ["python", "python3"] {
        if let Ok(found) = which::which_all(name) {
            candidates.extend(found);
        }
    }
    if let Some(conda) = find_conda() {
        if let Some(text) = run_text(&conda.to_string_lossy(), &["env", "list", "--json"]) {
            candidates.extend(conda_env_list(&text).into_iter().map(|prefix| python_in(Path::new(&prefix), Kind::Conda)));
        }
    }
    if let Some(user) = dirs::home_dir() {
        let versions = user.join(".pyenv").join("pyenv-win").join("versions");
        if let Ok(entries) = std::fs::read_dir(versions) {
            candidates.extend(entries.flatten().map(|e| e.path().join("python.exe")));
        }
    }

    let mut seen: HashSet<PathBuf> = HashSet::new();
    let mut found: Vec<Environment> = Vec::new();
    for candidate in candidates {
        let key = std::fs::canonicalize(&candidate).unwrap_or_else(|_| candidate.clone());
        if !seen.insert(key) {
            continue;
        }
        if let Some(environment) = describe(&candidate, root) {
            found.push(environment);
        }
    }
    found.sort_by_key(|e| (!e.in_project, e.kind == Kind::System, std::cmp::Reverse(super::parse::version_key(&e.version))));
    found
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn scratch() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("dlway-discover-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn fake_python(prefix: &Path, kind: Kind) -> PathBuf {
        let python = python_in(prefix, kind);
        fs::create_dir_all(python.parent().unwrap()).unwrap();
        fs::write(&python, b"").unwrap();
        python
    }

    #[test]
    fn classifies_venvs_conda_and_plain_interpreters() {
        let root = scratch();
        let venv = root.join(".venv");
        let venv_python = fake_python(&venv, Kind::Venv);
        fs::write(venv.join("pyvenv.cfg"), "home = x").unwrap();
        assert_eq!(classify(&venv_python), (venv.clone(), Kind::Venv));

        let conda = root.join("conda-env");
        let conda_python = fake_python(&conda, Kind::Conda);
        fs::create_dir_all(conda.join("conda-meta")).unwrap();
        assert_eq!(classify(&conda_python), (conda.clone(), Kind::Conda));

        let system = root.join("Python312");
        let system_python = fake_python(&system, Kind::System);
        assert_eq!(classify(&system_python).1, Kind::System);
    }

    #[test]
    fn the_windows_store_stub_is_not_a_python() {
        assert!(is_store_stub(Path::new("C:\\Users\\a\\AppData\\Local\\Microsoft\\WindowsApps\\python.exe")));
        assert!(!is_store_stub(Path::new("C:\\Python312\\python.exe")));
    }

    #[test]
    fn finds_nothing_in_an_empty_project_but_does_not_fail() {
        let root = scratch();
        let home = scratch();
        let found = discover(Some(&root), &home);
        assert!(found.iter().all(|e| !e.in_project));
    }

    /// Uses the machine's real Python; skipped where there is none.
    #[test]
    fn asks_a_real_python_for_its_version() {
        let Ok(python) = which::which("python").or_else(|_| which::which("python3")) else { return };
        if is_store_stub(&python) {
            return;
        }
        if let Some(version) = probe_version(&python) {
            assert!(version.split('.').count() == 3, "{version}");
        }
    }
}
