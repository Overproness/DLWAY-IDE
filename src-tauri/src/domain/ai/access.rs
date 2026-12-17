//! Which AI may be used, checked on every model request (the engine's `autonomous_loop` and
//! `single_shot_completion`), so nothing in the app can reach a model the person turned off.
//!
//! - The person's choice (Settings → AI access, or the first-run setup) arrives through `set_ai_access`.
//! - A business installation's enterprise policy (`offline_only`, kept in `enterprise_policy.json` and set by IT)
//!   blocks cloud AI for good: it is read at start-up and whenever the policy is saved.
//!
//! Local means a model on this computer or a server on the person's own network (Ollama, llama.cpp, the Apple Neural
//! Engine); everything else is cloud. The rules mirror `src/domain/ai/aiAccess.ts`.

use std::net::Ipv4Addr;
use std::sync::atomic::{AtomicBool, Ordering};

static LOCAL_ALLOWED: AtomicBool = AtomicBool::new(true);
static CLOUD_ALLOWED: AtomicBool = AtomicBool::new(true);
static CLOUD_BLOCKED_BY_POLICY: AtomicBool = AtomicBool::new(false);

pub fn set_choice(local: bool, cloud: bool) {
    LOCAL_ALLOWED.store(local, Ordering::SeqCst);
    CLOUD_ALLOWED.store(cloud, Ordering::SeqCst);
}

pub fn set_policy_blocks_cloud(blocked: bool) {
    CLOUD_BLOCKED_BY_POLICY.store(blocked, Ordering::SeqCst);
}

pub fn local_allowed() -> bool {
    LOCAL_ALLOWED.load(Ordering::SeqCst)
}

pub fn cloud_allowed() -> bool {
    CLOUD_ALLOWED.load(Ordering::SeqCst) && !CLOUD_BLOCKED_BY_POLICY.load(Ordering::SeqCst)
}

/// A loopback or private-network address. No address means the local default.
pub fn is_private_address(url: Option<&str>) -> bool {
    let Some(url) = url.map(str::trim).filter(|u| !u.is_empty()) else { return true };
    let without_scheme = url.split("://").nth(1).unwrap_or(url);
    let authority = without_scheme.split('/').next().unwrap_or("");
    let host = if authority.starts_with('[') {
        authority.trim_start_matches('[').split(']').next().unwrap_or("")
    } else {
        authority.rsplit_once(':').map(|(h, _)| h).unwrap_or(authority)
    }
    .to_ascii_lowercase();
    if host == "localhost" || host.ends_with(".local") || host == "::1" || host == "0.0.0.0" {
        return true;
    }
    match host.parse::<Ipv4Addr>() {
        Ok(ip) => ip.is_loopback() || ip.is_private(),
        Err(_) => false,
    }
}

pub fn is_local_provider(provider: &str, ollama_url: Option<&str>) -> bool {
    match provider.trim().to_ascii_lowercase().as_str() {
        "ollama" | "antigravity" => is_private_address(ollama_url),
        "llama-cpp" | "llamacpp" | "deepseek-ane" | "ane" | "lmstudio" | "vllm" | "localai" => true,
        _ => false,
    }
}

/// Refuses a request the person's choice or the organisation's policy does not allow.
pub fn check(provider: &str, ollama_url: Option<&str>) -> Result<(), String> {
    if is_local_provider(provider, ollama_url) {
        if local_allowed() {
            return Ok(());
        }
        return Err("AI on this computer is turned off. Turn it on in Settings → AI access.".into());
    }
    if cloud_allowed() {
        return Ok(());
    }
    if CLOUD_BLOCKED_BY_POLICY.load(Ordering::SeqCst) {
        return Err("Cloud AI is turned off by your organization.".into());
    }
    Err("Cloud AI is turned off. Turn it on in Settings → AI access.".into())
}

/// The person's choice, from the app.
#[tauri::command]
pub fn set_ai_access(local: bool, cloud: bool) {
    set_choice(local, cloud);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_and_cloud_addresses() {
        assert!(is_private_address(None));
        assert!(is_private_address(Some("http://127.0.0.1:11434")));
        assert!(is_private_address(Some("http://localhost:11434/")));
        assert!(is_private_address(Some("http://192.168.1.4:11434")));
        assert!(is_private_address(Some("http://[::1]:11434")));
        assert!(!is_private_address(Some("https://ollama.example.com")));
        assert!(is_local_provider("Ollama", Some("http://127.0.0.1:11434")));
        assert!(!is_local_provider("ollama", Some("https://gateway.example.com")));
        assert!(!is_local_provider("anthropic", None));
    }

    // One test changes the shared switches, so the cases run in order in it.
    #[test]
    fn choices_and_policy() {
        set_policy_blocks_cloud(false);
        set_choice(false, false);
        assert!(check("ollama", Some("http://127.0.0.1:11434")).is_err());
        assert!(check("openai", None).is_err());

        set_choice(false, true);
        assert!(check("openai", None).is_ok());
        assert!(check("ollama", None).is_err());

        set_choice(true, true);
        set_policy_blocks_cloud(true);
        assert!(check("ollama", None).is_ok());
        assert_eq!(check("anthropic", None).unwrap_err(), "Cloud AI is turned off by your organization.");

        set_policy_blocks_cloud(false);
        assert!(check("anthropic", None).is_ok());
    }
}
