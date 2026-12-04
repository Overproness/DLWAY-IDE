//! Commands for workspace trust (docs/native-port/13 step 2). The page may ask whether a folder is trusted, ask
//! for trust (Rust shows a native dialog and only the person's click grants it) and stop trusting; it cannot
//! grant trust by itself. Every change is announced on `workspace-trust-changed` as `{ root, trusted }`.

use std::path::PathBuf;

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::domain::workspace::trust;

#[derive(Serialize, Clone)]
struct Changed {
    root: String,
    trusted: bool,
}

fn folder(root: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(root);
    if root.trim().is_empty() || !path.is_dir() {
        return Err("That folder does not exist.".to_string());
    }
    Ok(path)
}

#[tauri::command]
pub fn workspace_trust_status(root: String) -> bool {
    !root.trim().is_empty() && trust::is_trusted(&PathBuf::from(root))
}

#[tauri::command]
pub fn workspace_trust_list() -> Vec<String> {
    trust::list_in(&trust::trust_file())
}

/// Asks the person, in a native dialog, whether they trust the folder; records and returns the answer.
#[tauri::command]
pub async fn workspace_trust_request(app: AppHandle, root: String) -> Result<bool, String> {
    let path = folder(&root)?;
    if trust::is_trusted(&path) {
        return Ok(true);
    }
    let shown = path.display().to_string();
    let asking = app.clone();
    let yes = tauri::async_runtime::spawn_blocking(move || {
        use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
        asking
            .dialog()
            .message(format!(
                "Do you trust the authors of the files in this folder?\n\n{shown}\n\nTrusting it lets DLWAY run its code: its Python environment, scripts, kernels and pipeline schedules. Only trust folders you made or got from someone you trust."
            ))
            .title("Trust this folder?")
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom("Trust Folder".to_string(), "Don't Trust".to_string()))
            .blocking_show()
    })
    .await
    .map_err(|e| e.to_string())?;
    if yes {
        trust::set_trusted(&path, true)?;
        let _ = app.emit("workspace-trust-changed", Changed { root, trusted: true });
    }
    Ok(yes)
}

#[tauri::command]
pub fn workspace_trust_revoke(app: AppHandle, root: String) -> Result<(), String> {
    let path = PathBuf::from(&root);
    trust::set_trusted(&path, false)?;
    let _ = app.emit("workspace-trust-changed", Changed { root, trusted: false });
    Ok(())
}
