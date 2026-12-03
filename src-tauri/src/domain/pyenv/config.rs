//! Which Python a project uses: `<project>/.dlway/studio-desktop.json`, key `python`. Other keys in that file are kept.
//!
//! ```json
//! { "python": { "manager": "venv", "path": ".venv", "version": "3.12.8" } }
//! { "python": { "manager": "existing", "python": "C:\\Python312\\python.exe" } }
//! ```

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::discover::classify;
use super::exec::{python_in, Env};
use super::Kind;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Selection {
    /// `venv`, `conda` or `existing`.
    pub manager: String,
    /// The environment's folder: relative to the project when inside it. For `existing`, empty.
    #[serde(default)]
    pub path: String,
    /// For `existing`: the interpreter.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub python: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
}

pub fn config_path(root: &Path) -> PathBuf {
    root.join(".dlway").join("studio-desktop.json")
}

fn read_json(root: &Path) -> Value {
    fs::read_to_string(config_path(root)).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_else(|| json!({}))
}

pub fn read_selection(root: &Path) -> Option<Selection> {
    serde_json::from_value(read_json(root).get("python")?.clone()).ok()
}

pub fn write_selection(root: &Path, selection: &Selection) -> Result<(), String> {
    let mut document = read_json(root);
    if !document.is_object() {
        document = json!({});
    }
    document["python"] = serde_json::to_value(selection).map_err(|e| e.to_string())?;
    let path = config_path(root);
    fs::create_dir_all(path.parent().unwrap_or(root)).map_err(|e| format!("The project's .dlway folder could not be made: {e}"))?;
    fs::write(&path, serde_json::to_string_pretty(&document).map_err(|e| e.to_string())?).map_err(|e| format!("The Python choice could not be saved: {e}"))
}

pub fn clear_selection(root: &Path) -> Result<(), String> {
    let mut document = read_json(root);
    if let Some(object) = document.as_object_mut() {
        object.remove("python");
        fs::write(config_path(root), serde_json::to_string_pretty(&document).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// A selection for an environment, with the folder written relative to the project when it is inside it.
pub fn selection_for(root: &Path, kind: Kind, prefix: &Path, python: &Path, version: Option<String>) -> Selection {
    let relative = prefix.strip_prefix(root).ok().map(|p| p.to_string_lossy().replace('\\', "/"));
    match (kind, relative) {
        (Kind::Venv, Some(path)) => Selection { manager: "venv".into(), path, python: None, version },
        (Kind::Conda, Some(path)) => Selection { manager: "conda".into(), path, python: None, version },
        (Kind::Venv, None) => Selection { manager: "venv".into(), path: prefix.to_string_lossy().into_owned(), python: None, version },
        (Kind::Conda, None) => Selection { manager: "conda".into(), path: prefix.to_string_lossy().into_owned(), python: None, version },
        (Kind::System, _) => Selection { manager: "existing".into(), path: String::new(), python: Some(python.to_string_lossy().into_owned()), version },
    }
}

/// The environment the project selected, when its interpreter is still there.
pub fn selected_env(root: &Path) -> Option<Env> {
    let selection = read_selection(root)?;
    let env = match selection.manager.as_str() {
        "venv" | "conda" => {
            let kind = if selection.manager == "venv" { Kind::Venv } else { Kind::Conda };
            let prefix = root.join(&selection.path);
            Env { python: python_in(&prefix, kind), prefix, kind }
        }
        "existing" => {
            let python = PathBuf::from(selection.python?);
            let (prefix, kind) = classify(&python);
            Env { prefix, python, kind }
        }
        _ => return None,
    };
    env.python.is_file().then_some(env)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("dlway-pycfg-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn round_trips_and_keeps_other_keys() {
        let root = project();
        fs::create_dir_all(root.join(".dlway")).unwrap();
        fs::write(config_path(&root), r#"{"other":{"keep":true}}"#).unwrap();
        let selection = Selection { manager: "venv".into(), path: ".venv".into(), python: None, version: Some("3.12.8".into()) };
        write_selection(&root, &selection).unwrap();
        assert_eq!(read_selection(&root), Some(selection));
        assert_eq!(read_json(&root)["other"]["keep"], json!(true));
        clear_selection(&root).unwrap();
        assert_eq!(read_selection(&root), None);
        assert_eq!(read_json(&root)["other"]["keep"], json!(true));
    }

    #[test]
    fn a_project_environment_is_written_relative_and_resolved_back() {
        let root = project();
        let prefix = root.join(".venv");
        let python = python_in(&prefix, Kind::Venv);
        fs::create_dir_all(python.parent().unwrap()).unwrap();
        fs::write(&python, b"").unwrap();
        fs::write(prefix.join("pyvenv.cfg"), "home = x").unwrap();
        let selection = selection_for(&root, Kind::Venv, &prefix, &python, None);
        assert_eq!(selection.path, ".venv");
        write_selection(&root, &selection).unwrap();
        let env = selected_env(&root).unwrap();
        assert_eq!(env.python, python);
        assert_eq!(env.kind, Kind::Venv);
    }

    #[test]
    fn a_selection_whose_interpreter_is_gone_is_not_used() {
        let root = project();
        write_selection(&root, &Selection { manager: "venv".into(), path: ".venv".into(), python: None, version: None }).unwrap();
        assert!(selected_env(&root).is_none());
    }
}
