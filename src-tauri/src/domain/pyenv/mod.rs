//! Managed Python (docs/mvs/05-managed-python.md): DLWAY downloads Python and its tools into `~/.dlway`
//! and runs every Python command with the environment's folders put first on `PATH` for that process
//! only, the way IntelliJ manages JDKs. Nothing touches the registry or the system `PATH`.
//!
//! No `tauri::` imports here; the commands are in `application/commands/pyenv.rs`.

pub mod accel;
pub mod config;
pub mod discover;
pub mod exec;
pub mod gpu;
pub mod jupyter;
pub mod kernel;
pub mod ops;
pub mod parse;
pub mod project;
pub mod uv;

use serde::{Deserialize, Serialize};

/// What an environment is made of; decides where its programs are.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Venv,
    Conda,
    /// An interpreter that is not an environment of its own (installed Python, pyenv, the Microsoft Store).
    System,
}

/// One Python the person can use.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Environment {
    /// The interpreter's path, which identifies the environment.
    pub id: String,
    pub kind: Kind,
    pub name: String,
    pub prefix: String,
    pub python: String,
    pub version: String,
    /// DLWAY created it and may delete it.
    pub managed: bool,
    /// It lives in the open project.
    pub in_project: bool,
}
