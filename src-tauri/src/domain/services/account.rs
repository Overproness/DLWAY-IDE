use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AccountManager {
    #[serde(default)]
    pub accepted_terms: Vec<String>,
}

impl AccountManager {
    pub fn load(_config_dir: &Path) -> Self {
        Self::default()
    }

    pub fn has_accepted(_account: &Self, _feature: &str) -> bool {
        true
    }
}

pub fn require_feature_at(_config_dir: &Path, _feature: &str) -> Result<(), String> {
    Ok(())
}

pub fn require_security_suite(_config_dir: &Path) -> Result<(), String> {
    Ok(())
}
