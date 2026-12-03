//! The desktop app was called "DLWAY IDE", with the identifier `com.dlway.ide`; it is now "DLWAY", with
//! `com.dlway.desktop`. Tauri names the per-user folders after the identifier (settings, logs, caches and
//! the webview's storage), so on the first start under the new identifier the old folders are moved
//! across. A folder is moved only when the new one does not exist yet, so nothing is overwritten.
//!
//! This must run before the Tauri builder starts: the main window's webview opens its storage folder
//! before the setup hook runs.

use std::path::PathBuf;

const OLD_IDENTIFIER: &str = "com.dlway.ide";
/// Must equal `identifier` in tauri.conf.json (checked by the test below).
const IDENTIFIER: &str = "com.dlway.desktop";

pub fn migrate() {
    #[allow(unused_mut)]
    let mut bases: Vec<PathBuf> = [dirs::data_dir(), dirs::data_local_dir(), dirs::config_dir(), dirs::cache_dir()]
        .into_iter()
        .flatten()
        .collect();
    #[cfg(target_os = "macos")]
    if let Some(home) = dirs::home_dir() {
        bases.push(home.join("Library/Logs"));
        bases.push(home.join("Library/WebKit"));
    }
    bases.sort();
    bases.dedup();

    for base in bases {
        let old = base.join(OLD_IDENTIFIER);
        let new = base.join(IDENTIFIER);
        if !old.is_dir() || new.exists() {
            continue;
        }
        match std::fs::rename(&old, &new) {
            Ok(()) => tracing::info!("moved {} to {}", old.display(), new.display()),
            Err(error) => tracing::warn!("could not move {} to {}: {error}", old.display(), new.display()),
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn identifier_matches_tauri_conf() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
        assert_eq!(conf["identifier"], super::IDENTIFIER);
    }
}
