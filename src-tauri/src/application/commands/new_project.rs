//! "New Project" (docs/native-port/15 item 7): the folder, its template files, Git if asked; the new folder is
//! trusted, since DLWAY made it.

use std::path::PathBuf;

use crate::domain::workspace::{new_project, trust};

#[tauri::command]
pub async fn project_create(parent: String, name: String, template: String, git: bool) -> Result<String, String> {
    let forward = parent.contains('/');
    let root = tauri::async_runtime::spawn_blocking(move || new_project::create(&PathBuf::from(parent), &name, &template, git)).await.map_err(|e| e.to_string())??;
    trust::set_trusted(&root, true)?;
    // The path in the style the page gave it.
    let shown = root.display().to_string();
    Ok(if forward { shown.replace('\\', "/") } else { shown })
}

/// A folder for new projects: `<Documents>/DLWAY Projects`, made when first asked for.
#[tauri::command]
pub fn project_default_parent() -> String {
    let base = dirs::document_dir().or_else(dirs::home_dir).unwrap_or_else(std::env::temp_dir);
    let folder = base.join("DLWAY Projects");
    let _ = std::fs::create_dir_all(&folder);
    folder.display().to_string()
}
