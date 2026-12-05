//! The paths of files the person drops on the window or chooses in a file input (docs/native-port/03 step 2b).
//!
//! The WebView hands the page `File` objects without their paths, so the Studio would read a dropped file's bytes and
//! send them back to Rust. On Windows, WebView2 tells the host the path of a `File` the page posts with
//! `chrome.webview.postMessageWithAdditionalObjects`, when that file came from the disk (a drop, a file input); the
//! page cannot make up the path. The Studio posts the files of every drop and file input it sees
//! (`src/studio/desktop/platform/fs/pickedPaths.ts`). This handler allows each file as one the person picked (fsx and
//! the asset protocol) and answers with its path and stat in the `studio-file-paths` event. The page then treats the
//! file as read from that path: the engine and the project store copy it there, and a very large text table is
//! converted natively.
//!
//! wry's own IPC handler sees the same message first, and WebView2 calls no later handler once one fails, which
//! wry's does for any message that is not a string. So the page posts a string, shaped as a Tauri request whose
//! invoke key is not Tauri's: Tauri drops it, with one line on the app's standard error (a malformed message would
//! print an error in the page instead).
//!
//! Tauri's own drag and drop (`dragDropEnabled`) would also give paths, but on Windows it turns off the page's HTML
//! drag and drop, which the IDE and the Studio use throughout.

use serde::Serialize;

use crate::domain::studio::fsx::Stat;

/// The invoke key the page's request carries, which Tauri does not take as its own.
pub const REQUEST_KEY: &str = "dlway-file-paths";

/// The id of the page's request: `{"cmd":"dlway|file-paths", …, "payload":{"id":<n>}, "__TAURI_INVOKE_KEY__":"dlway-file-paths"}`.
pub fn request_id(message: &str) -> Option<u64> {
    let value: serde_json::Value = serde_json::from_str(message).ok()?;
    if value.get("__TAURI_INVOKE_KEY__")?.as_str()? != REQUEST_KEY {
        return None;
    }
    value.get("payload")?.get("id")?.as_u64()
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PickedFile {
    pub path: String,
    pub stat: Stat,
}

#[derive(Debug, Clone, Serialize)]
pub struct Answer {
    pub id: u64,
    /// One entry per posted object, in order: null when it has no path (a file the page made) or cannot be allowed.
    pub files: Vec<Option<PickedFile>>,
}

/// Allows a dropped or chosen file (or folder) and reads its stat.
fn allow(app: &tauri::AppHandle, path: &str) -> Option<PickedFile> {
    use tauri::Manager;
    let host = app.state::<crate::domain::studio::StudioHost>();
    let is_dir = std::fs::metadata(path).ok()?.is_dir();
    if is_dir {
        host.fsx.allow(path).ok()?;
    } else {
        host.fsx.allow_file(path).ok()?;
    }
    let full = host.fsx.resolve(path).ok()?;
    let scope = app.asset_protocol_scope();
    let _ = if is_dir { scope.allow_directory(&full, true) } else { scope.allow_file(&full) };
    Some(PickedFile { path: path.to_string(), stat: host.fsx.stat(path).ok()? })
}

#[cfg(windows)]
pub fn install(window: &tauri::WebviewWindow) {
    use tauri::{Emitter, Manager};
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2File, ICoreWebView2FileSystemHandle, ICoreWebView2ObjectCollectionView, ICoreWebView2WebMessageReceivedEventArgs2,
    };
    use webview2_com::{take_pwstr, WebMessageReceivedEventHandler};
    use windows_core::{Interface, PWSTR};

    unsafe fn paths_of(objects: &ICoreWebView2ObjectCollectionView) -> Vec<Option<String>> {
        let mut count = 0u32;
        if unsafe { objects.Count(&mut count) }.is_err() {
            return Vec::new();
        }
        (0..count)
            .map(|i| {
                let item = unsafe { objects.GetValueAtIndex(i) }.ok()?;
                let mut path = PWSTR::null();
                if let Ok(file) = item.cast::<ICoreWebView2File>() {
                    unsafe { file.Path(&mut path) }.ok()?;
                } else if let Ok(handle) = item.cast::<ICoreWebView2FileSystemHandle>() {
                    unsafe { handle.Path(&mut path) }.ok()?;
                } else {
                    return None;
                }
                let path = take_pwstr(path);
                (!path.is_empty()).then_some(path)
            })
            .collect()
    }

    let app = window.app_handle().clone();
    let label = window.label().to_string();
    let scheduled = window.with_webview(move |webview| unsafe {
        let core = match webview.controller().CoreWebView2() {
            Ok(core) => core,
            Err(error) => {
                tracing::warn!("picked paths: no WebView2 core: {error}");
                return;
            }
        };
        let handler = WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut text = PWSTR::null();
            if args.TryGetWebMessageAsString(&mut text).is_err() {
                return Ok(());
            }
            let Some(id) = request_id(&take_pwstr(text)) else { return Ok(()) };
            let paths = match args.cast::<ICoreWebView2WebMessageReceivedEventArgs2>().and_then(|a| a.AdditionalObjects()) {
                Ok(objects) => paths_of(&objects),
                Err(_) => Vec::new(),
            };
            tracing::debug!("picked paths: request {id}, {} file(s), {} with a path", paths.len(), paths.iter().flatten().count());
            let files = paths.into_iter().map(|path| path.and_then(|path| allow(&app, &path))).collect();
            if let Err(error) = app.emit_to(label.as_str(), "studio-file-paths", Answer { id, files }) {
                tracing::warn!("picked paths: could not answer: {error}");
            }
            Ok(())
        }));
        let mut token = 0i64;
        if let Err(error) = core.add_WebMessageReceived(&handler, &mut token) {
            tracing::warn!("picked paths: could not listen for page messages: {error}");
        }
    });
    if let Err(error) = scheduled {
        tracing::warn!("picked paths: could not reach the WebView: {error}");
    }
}

/// Elsewhere the page keeps reading the files it is given (WebKitGTK and WKWebView do not tell the host their paths).
#[cfg(not(windows))]
pub fn install(_window: &tauri::WebviewWindow) {}

#[cfg(test)]
mod tests {
    use super::request_id;

    #[test]
    fn only_the_file_paths_request_is_answered() {
        let request = r#"{"cmd":"dlway|file-paths","callback":0,"error":0,"payload":{"id":7},"options":null,"__TAURI_INVOKE_KEY__":"dlway-file-paths"}"#;
        assert_eq!(request_id(request), Some(7));
        // Tauri's own requests, and anything else.
        assert_eq!(request_id(r#"{"cmd":"fsx_stat","callback":1,"error":2,"payload":{"id":7},"__TAURI_INVOKE_KEY__":"123"}"#), None);
        assert_eq!(request_id(r#"{"dlway":"file-paths","id":7}"#), None);
        assert_eq!(request_id("not json"), None);
    }

    /// The request must reach Tauri as a well-formed message (else Tauri prints an error in the page), which it then
    /// drops for its invoke key.
    #[test]
    fn the_request_is_a_well_formed_tauri_message() {
        let request = r#"{"cmd":"dlway|file-paths","callback":0,"error":0,"payload":{"id":7},"options":null,"__TAURI_INVOKE_KEY__":"dlway-file-paths"}"#;
        let value: serde_json::Value = serde_json::from_str(request).unwrap();
        for field in ["cmd", "callback", "error", "payload", "__TAURI_INVOKE_KEY__"] {
            assert!(value.get(field).is_some(), "{field}");
        }
        assert_ne!(value["__TAURI_INVOKE_KEY__"], serde_json::Value::Null);
    }
}
