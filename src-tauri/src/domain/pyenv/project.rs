//! Which Python a project uses, for everything that runs one for it: the runner, the portable command line, and the IDE's AutoML, Pipeline Export and Model
//! Serving modules (which used the first `python` on the path, whatever the project had chosen).

use std::path::Path;

use crate::process_ext::hidden_command;

fn python_candidates() -> Vec<&'static str> {
    if cfg!(windows) {
        vec!["python", "py", "python3"]
    } else {
        vec!["python3", "python"]
    }
}

/// The Python the machine has when none is chosen: the first of `python`, `py`, `python3` (`python3`, `python` off Windows) that answers.
pub fn system_python() -> Option<String> {
    for cand in python_candidates() {
        let ok = hidden_command(cand).arg("-c").arg("import sys; print(sys.executable)").output().ok().filter(|o| o.status.success());
        if let Some(out) = ok {
            let path = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if !path.is_empty() {
                return Some(path);
            }
        }
    }
    None
}

/// The Python that runs a project: the one chosen, the project's environment (DLWAY: Manage Python), `DLWAY_PYTHON`, a `.venv`/`venv` in the folder, or the
/// one on the path. Asks nothing about trust: the app's callers do (`application/commands/portable.rs`); the command line is the person's own act on a folder
/// they named (`application/portable_cli.rs`).
pub fn project_python(root: &Path, chosen: Option<&str>) -> Result<String, String> {
    if let Some(chosen) = chosen.filter(|c| !c.trim().is_empty()) {
        return Ok(chosen.to_string());
    }
    // The project's own choice comes before anything the machine happens to have.
    if let Some(env) = super::config::selected_env(root) {
        return Ok(env.python.display().to_string());
    }
    if let Ok(env) = std::env::var("DLWAY_PYTHON") {
        if !env.trim().is_empty() {
            return Ok(env);
        }
    }
    for relative in [".venv/Scripts/python.exe", ".venv/bin/python", "venv/Scripts/python.exe", "venv/bin/python"] {
        let candidate = root.join(relative);
        if candidate.is_file() {
            return Ok(candidate.display().to_string());
        }
    }
    system_python().ok_or_else(|| "Python was not found. Install Python 3.10 or newer, or choose one.".to_string())
}

/// The Python a module detects packages with: the project's when a folder is open, else the machine's. None when there is none.
pub fn module_python(root: Option<&str>) -> Option<String> {
    match root.filter(|r| !r.trim().is_empty()) {
        Some(root) => project_python(Path::new(root), None).ok(),
        None => system_python(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_chosen_python_comes_first_then_the_folders_own() {
        let dir = std::env::temp_dir().join(format!("dlway-project-python-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join(".venv").join("bin")).unwrap();
        std::fs::create_dir_all(dir.join(".venv").join("Scripts")).unwrap();
        std::fs::write(dir.join(".venv").join("bin").join("python"), "").unwrap();
        std::fs::write(dir.join(".venv").join("Scripts").join("python.exe"), "").unwrap();
        // The person's choice is taken as it is, even blank-looking ones are not.
        assert_eq!(project_python(&dir, Some("C:/mine/python.exe")).unwrap(), "C:/mine/python.exe");
        // None chosen: the folder's own environment (unless DLWAY_PYTHON is set, which a test leaves alone).
        if std::env::var("DLWAY_PYTHON").map_or(true, |v| v.trim().is_empty()) && super::super::config::selected_env(&dir).is_none() {
            let found = project_python(&dir, Some("  ")).unwrap();
            assert!(found.contains(".venv"), "{found}");
            assert_eq!(module_python(Some(dir.to_str().unwrap())).unwrap(), found);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}
