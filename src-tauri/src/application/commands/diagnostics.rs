//! Logs, "Report Issue" and recovery of unsaved files (docs/native-port/15 item 6). The work is in
//! `domain/services/diagnostics.rs`.

use crate::domain::services::diagnostics::{self, Backup};
use crate::domain::studio::dlway_home;

/// An error or warning from the window, kept in the log file.
#[tauri::command]
pub fn log_write(level: String, message: String) {
    let message: String = message.chars().take(4000).collect();
    match level.as_str() {
        "error" => tracing::error!(target: "window", "{message}"),
        "warn" => tracing::warn!(target: "window", "{message}"),
        _ => tracing::info!(target: "window", "{message}"),
    }
}

#[tauri::command]
pub fn logs_tail(lines: usize) -> String {
    diagnostics::tail(&dlway_home(), lines.min(500))
}

#[tauri::command]
pub fn logs_folder() -> String {
    diagnostics::logs_dir(&dlway_home()).display().to_string()
}

#[tauri::command]
pub fn backup_write(path: String, content: String) -> Result<(), String> {
    diagnostics::write_backup(&dlway_home(), &path, &content)
}

#[tauri::command]
pub fn backup_remove(path: String) {
    diagnostics::remove_backup(&dlway_home(), &path)
}

#[tauri::command]
pub fn backup_list() -> Vec<Backup> {
    diagnostics::list_backups(&dlway_home())
}

#[tauri::command]
pub fn backup_clear() {
    diagnostics::clear_backups(&dlway_home())
}

/// Shows the logs folder in the system's file manager.
#[tauri::command]
pub fn logs_open() -> Result<(), String> {
    let dir = diagnostics::logs_dir(&dlway_home());
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let program = if cfg!(windows) { "explorer" } else if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
    std::process::Command::new(program).arg(&dir).spawn().map(|_| ()).map_err(|e| format!("The folder could not be opened: {e}"))
}
