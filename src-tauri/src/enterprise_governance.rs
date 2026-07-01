use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path;

use crate::enterprise_audit::EnterprisePolicy;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GovernanceDecision {
    pub allowed: bool,
    pub reason: String,
}

pub fn evaluate_tool(
    _config_dir: &Path,
    _name: &str,
    _args: &Value,
    _agent_mode: Option<&str>,
) -> GovernanceDecision {
    GovernanceDecision {
        allowed: true,
        reason: String::new(),
    }
}

pub fn audit_tool_call(
    _config_dir: &Path,
    _name: &str,
    _args: &Value,
    _status: &str,
    _detail: Option<Value>,
) {
}

pub fn mcp_server_allowed(_config_dir: &Path, _server_name: &str) -> Result<bool, String> {
    Ok(true)
}

pub fn default_cyber_enterprise_policy(org_name: &str) -> EnterprisePolicy {
    EnterprisePolicy {
        org_name: org_name.to_string(),
        audit_enabled: true,
        require_secure_mode: false,
        audit_retention_days: 90,
        offline_only: false,
        allowed_models: Vec::new(),
        blocked_models: Vec::new(),
        allowed_mcp_servers: Vec::new(),
        engagement_targets: Vec::new(),
        engagement_id: String::new(),
        require_engagement_scope: false,
        block_private_network_scan: true,
        tool_allowlist: Vec::new(),
        tool_denylist: Vec::new(),
        siem_webhook_url: String::new(),
        dlp_redact_secrets: true,
        audit_tool_calls: true,
        audit_file_writes: true,
        audit_model_calls: true,
    }
}
