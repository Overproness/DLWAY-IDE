#[cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
fn main() {
    // Ensure loopback connections are never sent through proxy settings.
    // Some VPNs/proxies set HTTP_PROXY/HTTPS_PROXY/ALL_PROXY without excluding localhost.
    const LOOPBACK: [&str; 3] = ["127.0.0.1", "localhost", "::1"];

    let upsert = |key: &str| {
        let mut items = std::env::var(key)
            .unwrap_or_default()
            .split(',')
            .map(|v| v.trim())
            .filter(|v| !v.is_empty())
            .map(|v| v.to_string())
            .collect::<Vec<_>>();

        for host in LOOPBACK {
            if items.iter().any(|v| v.eq_ignore_ascii_case(host)) {
                continue;
            }
            items.push(host.to_string());
        }

        // Safety: called during startup before any threads are spawned.
        unsafe { std::env::set_var(key, items.join(",")) };
    };

    upsert("NO_PROXY");
    upsert("no_proxy");

    #[cfg(target_os = "linux")]
    {
        if let Some(backend_note) = configure_display_backend() {
            eprintln!("{backend_note}");
        }
    }

    // Call the lib runner which initializes everything properly
    dlway_lib::run();
}

/// Linux/WebKitGTK display hardening. Newer WebKitGTK (2.42+) with several GPU
/// drivers (Nvidia proprietary, some Intel/Mesa combos) renders a blank/black
/// window unless DMA-BUF and accelerated compositing are disabled. We set these
/// only when the user hasn't already chosen, so power users keep control.
/// Returns a human-readable note describing what was applied (or `None`).
/// True when running inside Windows Subsystem for Linux (shown through WSLg).
#[cfg(target_os = "linux")]
fn is_wsl() -> bool {
    std::env::var_os("WSL_DISTRO_NAME").is_some()
        || std::env::var_os("WSL_INTEROP").is_some()
        // Env vars can be dropped by sudo/su; the kernel release string can't.
        || std::fs::read_to_string("/proc/sys/kernel/osrelease")
            .map(|s| s.to_ascii_lowercase().contains("microsoft"))
            .unwrap_or(false)
}

/// Whether accelerated compositing must be off for the window to draw at all: NVIDIA's proprietary driver (its module is
/// loaded), WSLg, or no GPU render node to draw with.
#[cfg(target_os = "linux")]
fn needs_software_compositing() -> bool {
    let nvidia = std::path::Path::new("/sys/module/nvidia").exists() || std::path::Path::new("/proc/driver/nvidia").exists();
    let render_node = std::fs::read_dir("/dev/dri")
        .map(|entries| entries.flatten().any(|e| e.file_name().to_string_lossy().starts_with("renderD")))
        .unwrap_or(false);
    nvidia || is_wsl() || !render_node
}

#[cfg(target_os = "linux")]
fn configure_display_backend() -> Option<String> {
    fn set_if_unset(key: &str, value: &str) -> bool {
        if std::env::var_os(key).is_some() {
            return false;
        }
        // Safety: called during startup before any threads are spawned.
        unsafe { std::env::set_var(key, value) };
        true
    }

    let mut applied: Vec<&str> = Vec::new();
    if set_if_unset("WEBKIT_DISABLE_DMABUF_RENDERER", "1") {
        applied.push("WEBKIT_DISABLE_DMABUF_RENDERER=1");
    }
    // Without accelerated compositing every animation, transition and scroll is painted by the CPU, frame by frame, which is
    // what made the window feel slow. It is turned off only where it is known to leave the window blank: NVIDIA's own driver,
    // WSLg, and a machine with no GPU render node (software rendering). Export WEBKIT_DISABLE_COMPOSITING_MODE=1 to force it off.
    if needs_software_compositing() && set_if_unset("WEBKIT_DISABLE_COMPOSITING_MODE", "1") {
        applied.push("WEBKIT_DISABLE_COMPOSITING_MODE=1");
    }
    // WSLg (Windows' bridge for Linux GUI apps) takes the taskbar icon from an
    // X11 window's _NET_WM_ICON, else from a /usr/share/applications .desktop
    // entry, else shows its generic penguin. A Wayland window has no
    // _NET_WM_ICON, so under WSL run through XWayland: the DLWAY window icon
    // Tauri sets then reaches the Windows taskbar. Export GDK_BACKEND=wayland
    // to opt out.
    if is_wsl() && set_if_unset("GDK_BACKEND", "x11") {
        applied.push("GDK_BACKEND=x11 (WSLg taskbar icon)");
    }

    let session = std::env::var("XDG_SESSION_TYPE").unwrap_or_default();
    if applied.is_empty() {
        None
    } else {
        Some(format!(
            "[display] {} session — applied {} (override by exporting these yourself)",
            if session.is_empty() { "unknown" } else { &session },
            applied.join(", ")
        ))
    }
}
