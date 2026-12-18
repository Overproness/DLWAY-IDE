use tauri::State;
use crate::EditorState;

#[tauri::command]
pub async fn backend_ping() -> String {
    "PONG".to_string()
}

/// Resolve a pending tool-permission request.
/// Called by the frontend ToolPermissionDialog when the user approves or denies.
#[tauri::command]
pub async fn respond_tool_permission(
    state: State<'_, EditorState>,
    tool_id: String,
    approved: bool,
) -> Result<(), String> {
    let sender = {
        let mut map = state.services.tool_permissions.lock()
            .map_err(|e| format!("Lock error: {}", e))?;
        map.remove(&tool_id)
    };
    if let Some(tx) = sender {
        let _ = tx.send(approved);
    }
    Ok(())
}

#[tauri::command]
pub fn get_config_path(state: State<'_, EditorState>) -> String {
    state.config_dir.to_string_lossy().to_string()
}

/// Open the login flow for a cloud provider. The frontend popover for
/// "☁️ Login to Claude (Browser)" / "💎 Login to Gemini (Browser)" calls into
/// here.
///
/// Modes:
///   - `"api_key"` (default; what we want 99% of the time): opens the
///     provider's API key console in the user's *default browser*. They
///     copy a key from there into the Cloud API Keys section of Settings.
///     This is the only mode that survives modern auth — Anthropic and
///     Google both use httpOnly cookies for chat-product sessions, so the
///     WebView scrape path can't actually see them.
///   - `"webview"`: opens a Tauri WebView pointed at the chat product
///     (claude.ai / gemini.google.com). Kept for the historical "use my
///     paid subscription" scrape; only useful for non-httpOnly cookies.
///
/// Returns the URL that was opened so the caller can echo it in a toast.
#[tauri::command]
pub async fn open_ai_login(
    app: tauri::AppHandle,
    provider: String,
    mode: Option<String>,
) -> Result<String, String> {
    let mode = mode.unwrap_or_else(|| "api_key".to_string());
    match mode.as_str() {
        "api_key" => crate::ai_auth::open_api_key_console(&provider),
        "webview" => {
            crate::ai_auth::open_login_window(app, provider).await?;
            Ok("opened-in-webview".to_string())
        }
        other => Err(format!("Unknown login mode '{}'. Use 'api_key' or 'webview'.", other)),
    }
}

#[tauri::command]
pub fn get_yolo_mode(state: State<'_, EditorState>) -> bool {
    state.ai.engine.is_yolo_mode()
}

#[tauri::command]
pub fn set_yolo_mode(state: State<'_, EditorState>, enabled: bool) {
    state.ai.engine.set_yolo_mode(enabled);
}

/// What kind of install this is, for the anonymous install count (only sent when the person agreed to it).
#[derive(serde::Serialize)]
pub struct InstallInfo {
    os: &'static str,
    arch: &'static str,
    /// nsis, appimage, deb, rpm, pacman or app.
    package: &'static str,
    /// The Linux distribution's id (fedora, ubuntu, arch…), empty elsewhere.
    distro: String,
}

/// The `ID=` of os-release, and the package family its `ID`/`ID_LIKE` name.
fn linux_family(os_release: &str) -> (String, &'static str) {
    let field = |key: &str| os_release.lines().find_map(|l| l.strip_prefix(key)).unwrap_or("").trim_matches('"').to_lowercase();
    let id = field("ID=");
    let family = format!("{} {}", id, field("ID_LIKE="));
    let package = if family.split_whitespace().any(|f| matches!(f, "arch")) {
        "pacman"
    } else if family.split_whitespace().any(|f| matches!(f, "fedora" | "rhel" | "suse" | "opensuse")) {
        "rpm"
    } else {
        "deb"
    };
    (id, package)
}

#[tauri::command]
pub fn install_info() -> InstallInfo {
    let arch = std::env::consts::ARCH;
    if cfg!(target_os = "windows") {
        return InstallInfo { os: "windows", arch, package: "nsis", distro: String::new() };
    }
    if cfg!(target_os = "macos") {
        return InstallInfo { os: "macos", arch, package: "app", distro: String::new() };
    }
    let (distro, family) = linux_family(&std::fs::read_to_string("/etc/os-release").unwrap_or_default());
    let package = if std::env::var_os("APPIMAGE").is_some() { "appimage" } else { family };
    InstallInfo { os: "linux", arch, package, distro }
}

#[cfg(test)]
mod install_info_tests {
    use super::linux_family;

    #[test]
    fn names_the_package_family_of_a_distribution() {
        assert_eq!(linux_family("NAME=Fedora\nID=fedora\n"), ("fedora".into(), "rpm"));
        assert_eq!(linux_family("ID=ubuntu\nID_LIKE=debian\n"), ("ubuntu".into(), "deb"));
        assert_eq!(linux_family("ID=manjaro\nID_LIKE=\"arch\"\n"), ("manjaro".into(), "pacman"));
        assert_eq!(linux_family("ID=\"opensuse-tumbleweed\"\nID_LIKE=\"opensuse suse\"\n").1, "rpm");
    }
}

/// How this copy was installed, for the updater (src/infrastructure/updater/updaterRepository.ts): "deb", "rpm",
/// "appimage", "nsis", "app" and so on, or "unknown" for a package made some other way. The Arch package
/// (packaging/arch/PKGBUILD) marks itself unknown: pacman updates it, not the app.
#[tauri::command]
pub fn installed_bundle_type() -> String {
    match tauri::utils::platform::bundle_type() {
        Some(kind) => format!("{kind:?}").to_lowercase(),
        None => "unknown".to_string(),
    }
}
