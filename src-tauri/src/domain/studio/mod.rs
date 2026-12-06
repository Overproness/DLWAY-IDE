//! What the Studio modules (Data Hub, Model Builder and the rest) need from the machine: files, secrets,
//! network access and databases. No `tauri::` imports here; the commands live in
//! `application/commands/studio.rs`. See docs/mvs/03-native-seams.md.

pub mod convert;
#[cfg(feature = "module-db-optimizer")]
pub mod db;
pub mod egress;
pub mod engine;
pub mod formats;
#[cfg(test)]
mod engine_parity;
pub mod fsx;
pub mod records;
pub mod secrets;
pub mod sync;

use std::path::PathBuf;
use std::sync::Arc;

/// `~/.dlway`, where DLWAY keeps what is not part of a project (managed Python, Studio settings, caches).
pub fn dlway_home() -> PathBuf {
    std::env::var_os("DLWAY_HOME").map(PathBuf::from).or_else(|| dirs::home_dir().map(|h| h.join(".dlway"))).unwrap_or_else(|| std::env::temp_dir().join(".dlway"))
}

/// The pieces the commands share, created once at start-up.
pub struct StudioHost {
    pub fsx: fsx::Fsx,
    pub secrets: Arc<secrets::Secrets>,
    pub egress: egress::Egress,
    pub engine: Arc<engine::Engine>,
    pub records: Arc<records::Records>,
    #[cfg(feature = "module-db-optimizer")]
    pub databases: db::Databases,
}

impl StudioHost {
    pub fn new() -> Self {
        let secrets = Arc::new(secrets::Secrets::keychain());
        StudioHost {
            // The Studio writes the content of in-memory files into the engine's folder.
            fsx: fsx::Fsx::new(&[dlway_home().join("studio"), dlway_home().join("engine")]),
            engine: Arc::new(engine::Engine::new(dlway_home().join("engine"), Some(dlway_home().join("duckdb-extensions")))),
            egress: egress::Egress::new(secrets.clone()),
            #[cfg(feature = "module-db-optimizer")]
            databases: db::Databases::new(secrets.clone()),
            records: Arc::default(),
            secrets,
        }
    }
}

impl Default for StudioHost {
    fn default() -> Self {
        Self::new()
    }
}
