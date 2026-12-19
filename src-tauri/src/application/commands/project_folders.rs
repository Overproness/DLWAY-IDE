//! A project's folder, for the project switcher and the recent projects (src/application/workspace/projects.ts): show it in the
//! system's file manager, and move it to the Trash (never deleted outright: the person can take it back from there).

use std::path::{Component, Path, PathBuf};

/// Opens the system's file manager on the folder, with it selected.
#[tauri::command]
pub fn project_reveal(path: String) -> Result<(), String> {
    let folder = PathBuf::from(&path);
    if !folder.exists() {
        return Err(format!("{path} is not there any more."));
    }
    tauri_plugin_opener::reveal_item_in_dir(&folder).map_err(|e| e.to_string())
}

/// Moves a project folder to the Trash. Refused for anything that is not plainly a project: a relative path, a file, the home
/// folder or a folder above it, a top-level system folder, or DLWAY's own data.
#[tauri::command]
pub async fn project_move_to_trash(path: String) -> Result<(), String> {
    let folder = PathBuf::from(&path);
    refuse_unsafe(&folder)?;
    tauri::async_runtime::spawn_blocking(move || trash::delete(&folder).map_err(|e| format!("Could not move it to the Trash: {e}")))
        .await
        .map_err(|e| e.to_string())?
}

fn refuse_unsafe(folder: &Path) -> Result<(), String> {
    if !folder.is_absolute() {
        return Err("Only a project's full path can be moved to the Trash.".into());
    }
    let resolved = std::fs::canonicalize(folder).map_err(|_| format!("{} is not there any more.", folder.display()))?;
    if !resolved.is_dir() {
        return Err("Only a project folder can be moved to the Trash.".into());
    }
    let depth = resolved.components().filter(|c| matches!(c, Component::Normal(_))).count();
    if depth < 2 {
        return Err(format!("{} is a system folder, not a project.", resolved.display()));
    }
    if let Some(home) = dirs::home_dir().and_then(|h| std::fs::canonicalize(h).ok()) {
        if home.starts_with(&resolved) {
            return Err("Your home folder, or a folder that holds it, is not a project.".into());
        }
    }
    let data = std::fs::canonicalize(crate::domain::studio::dlway_home()).ok();
    if data.as_ref().is_some_and(|d| d.starts_with(&resolved) || resolved.starts_with(d)) {
        return Err("That folder holds DLWAY's own data.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_what_is_not_a_project() {
        assert!(refuse_unsafe(Path::new("relative/project")).is_err());
        assert!(refuse_unsafe(Path::new("/")).is_err());
        assert!(refuse_unsafe(Path::new("/usr")).is_err());
        if let Some(home) = dirs::home_dir() {
            assert!(refuse_unsafe(&home).is_err());
        }
        let scratch = std::env::temp_dir().join(format!("dlway-trash-check-{}", std::process::id()));
        std::fs::create_dir_all(scratch.join("inner")).unwrap();
        assert!(refuse_unsafe(&scratch.join("inner")).is_ok());
        let file = scratch.join("file.txt");
        std::fs::write(&file, "x").unwrap();
        assert!(refuse_unsafe(&file).is_err());
        std::fs::remove_dir_all(&scratch).ok();
    }
}
