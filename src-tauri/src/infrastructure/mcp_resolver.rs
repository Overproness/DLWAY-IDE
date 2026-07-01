//! Resolve generic MCP server launch commands.

use anyhow::{anyhow, Result};
use std::path::{Path, PathBuf};

use crate::mcp_registry::McpServerConfig;

/// Find an executable on PATH or common install locations (Windows GUI apps often miss user PATH).
pub fn resolve_executable(name: &str) -> Result<String> {
    if cfg!(windows) {
        let candidates = match name {
            "uvx" | "uv" => vec![
                name.to_string(),
                format!("{name}.cmd"),
                format!("{name}.exe"),
            ],
            "npx" | "npm" | "node" => vec![format!("{name}.cmd"), name.to_string()],
            "py" => vec!["py.exe".to_string(), "py".to_string()],
            "python" => vec!["python.exe".to_string(), "python".to_string()],
            _ => vec![name.to_string(), format!("{name}.exe")],
        };
        for c in &candidates {
            if let Ok(p) = which::which(c) {
                return Ok(p.to_string_lossy().to_string());
            }
        }
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            for sub in [
                format!("{local}\\Programs\\uv\\{name}.exe"),
                format!("{local}\\Programs\\Python\\Python314\\{name}.exe"),
            ] {
                if Path::new(&sub).exists() {
                    return Ok(sub);
                }
            }
        }
    } else if let Ok(p) = which::which(name) {
        return Ok(p.to_string_lossy().to_string());
    }
    Err(anyhow!(
        "'{name}' not found on PATH. Install it or add it to your user PATH, then restart the IDE."
    ))
}

/// Absolute writable MCP workspace under app config.
pub fn mcp_workspace_dir(config_dir: &Path, sub: &str) -> PathBuf {
    let dir = config_dir.join("mcp-workspaces").join(sub);
    let _ = std::fs::create_dir_all(&dir);
    dir
}

/// Normalize catalog installs before spawn: resolve common launchers, cwd, and env.
pub fn prepare_server_config(
    config: &McpServerConfig,
    config_dir: &Path,
) -> Result<McpServerConfig> {
    match config {
        McpServerConfig::Http { .. } => Ok(config.clone()),
        McpServerConfig::Stdio {
            command,
            args,
            env,
            cwd,
            enabled,
        } => {
            let mut cmd = command.clone();
            if matches!(cmd.as_str(), "uvx" | "uv" | "npx" | "npm" | "py" | "python") {
                cmd = resolve_executable(&cmd)?;
            }

            let out_env = env
                .iter()
                .filter(|(_, v)| !v.trim().is_empty())
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect();
            let out_cwd = cwd.clone().or_else(|| {
                Some(mcp_workspace_dir(config_dir, "cwd").to_string_lossy().to_string())
            });

            Ok(McpServerConfig::Stdio {
                command: cmd,
                args: args.clone(),
                env: out_env,
                cwd: out_cwd,
                enabled: *enabled,
            })
        }
    }
}
