//! Local static-file preview server for generated documentation/reports
//! (rustdoc/typedoc/Sphinx output, compliance report HTML, …). Binds an
//! ephemeral 127.0.0.1 port per call and serves one directory; the
//! consuming panel renders it in an `<iframe>`.
//!
//! Path allowlist: only directories under a given workspace root or under
//! `~/.dlway/modules/` may be served — this is a local dev server, not a
//! general file-serving endpoint.

use crate::ide_shell;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use tokio::net::TcpListener;
use tokio::sync::oneshot;
use tower_http::services::ServeDir;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PreviewServerHandle {
    pub server_id: String,
    pub url: String,
}

struct RunningServer {
    stop_tx: oneshot::Sender<()>,
}

static SERVERS: LazyLock<Mutex<HashMap<String, RunningServer>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

fn is_allowed(dir: &Path, workspace_root: Option<&str>) -> bool {
    let canon = dir.canonicalize().unwrap_or_else(|_| dir.to_path_buf());

    let dlway_home = ide_shell::dlway_home();
    let dlway_canon = dlway_home.canonicalize().unwrap_or(dlway_home);
    if canon.starts_with(&dlway_canon) {
        return true;
    }

    if let Some(root) = workspace_root {
        let root_path = PathBuf::from(root);
        let root_canon = root_path.canonicalize().unwrap_or(root_path);
        if canon.starts_with(&root_canon) {
            return true;
        }
    }
    false
}

pub async fn serve_dir(dir: String, workspace_root: Option<String>) -> Result<PreviewServerHandle, String> {
    let path = PathBuf::from(&dir);
    if !path.is_dir() {
        return Err(format!("preview server: not a directory: {dir}"));
    }
    if !is_allowed(&path, workspace_root.as_deref()) {
        return Err(
            "preview server: path must be inside the workspace root or ~/.dlway/modules/".to_string(),
        );
    }

    let service = ServeDir::new(&path);
    let app = axum::Router::new().fallback_service(service);

    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("preview server bind failed: {e}"))?;
    let addr = listener.local_addr().map_err(|e| e.to_string())?;
    let url = format!("http://{addr}");

    let (stop_tx, stop_rx) = oneshot::channel::<()>();
    let server_id = uuid::Uuid::new_v4().to_string();

    tauri::async_runtime::spawn(async move {
        let _ = axum::serve(listener, app)
            .with_graceful_shutdown(async {
                let _ = stop_rx.await;
            })
            .await;
    });

    SERVERS
        .lock()
        .map_err(|e| e.to_string())?
        .insert(server_id.clone(), RunningServer { stop_tx });

    Ok(PreviewServerHandle { server_id, url })
}

pub fn stop(server_id: &str) -> Result<(), String> {
    let mut servers = SERVERS.lock().map_err(|e| e.to_string())?;
    let server = servers
        .remove(server_id)
        .ok_or_else(|| format!("preview server '{server_id}' not found"))?;
    // The receiving end may already be gone if the task somehow exited —
    // that's fine, the server is already down either way.
    let _ = server.stop_tx.send(());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_directories_outside_the_allowlist() {
        let dir = std::env::temp_dir().join(format!("dlway-preview-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        // No workspace_root given, and temp dir is not under ~/.dlway —
        // must be rejected.
        assert!(!is_allowed(&dir, None));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn allows_directories_under_the_given_workspace_root() {
        let root = std::env::temp_dir().join(format!("dlway-preview-root-{}", uuid::Uuid::new_v4()));
        let sub = root.join("docs").join("api");
        std::fs::create_dir_all(&sub).unwrap();
        assert!(is_allowed(&sub, Some(root.to_str().unwrap())));
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn allows_directories_under_dlway_home() {
        let dir = ide_shell::dlway_home().join("modules").join("preview-test-fixture");
        std::fs::create_dir_all(&dir).unwrap();
        assert!(is_allowed(&dir, None));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn serve_dir_rejects_a_non_directory() {
        let err = serve_dir("/definitely/not/a/real/path/xyz".to_string(), None)
            .await
            .unwrap_err();
        assert!(err.contains("not a directory"));
    }

    #[test]
    fn stop_unknown_server_errors() {
        let err = stop("does-not-exist").unwrap_err();
        assert!(err.contains("not found"));
    }
}
