use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Debug, Default)]
pub struct AuthState;

impl AuthState {
    pub fn new() -> Self {
        Self
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ApiKeys {
    #[serde(default)]
    pub openai: Option<String>,
    #[serde(default)]
    pub anthropic: Option<String>,
    #[serde(default)]
    pub google: Option<String>,
    #[serde(default)]
    pub highwayapi: Option<String>,
}

pub fn open_api_key_console(provider: &str) -> Result<String, String> {
    Ok(match provider.to_lowercase().as_str() {
        "anthropic" | "claude" => "https://console.anthropic.com/settings/keys",
        "google" | "gemini" => "https://aistudio.google.com/app/apikey",
        "openai" => "https://platform.openai.com/api-keys",
        _ => "about:blank",
    }
    .to_string())
}

pub async fn open_login_window(_app: tauri::AppHandle, provider: String) -> Result<Value, String> {
    Ok(json!({ "provider": provider, "opened": false }))
}

#[tauri::command]
pub async fn get_api_keys() -> Result<Value, String> {
    Ok(json!({}))
}

#[tauri::command]
pub async fn save_api_keys(keys: Value) -> Result<Value, String> {
    Ok(keys)
}

#[tauri::command]
pub async fn save_api_key(provider: String, key: String) -> Result<Value, String> {
    Ok(json!({ "provider": provider, "saved": !key.is_empty() }))
}

#[tauri::command]
pub async fn hunt_api_keys() -> Result<Value, String> {
    Ok(json!({ "keys": [] }))
}

#[tauri::command]
pub async fn save_ai_session(provider: String, session: Value) -> Result<Value, String> {
    Ok(json!({ "provider": provider, "session": session }))
}

#[tauri::command]
pub async fn capture_ai_session(provider: String) -> Result<Value, String> {
    Ok(json!({ "provider": provider, "captured": false }))
}

#[tauri::command]
pub async fn capture_ai_session_now(provider: String) -> Result<Value, String> {
    Ok(json!({ "provider": provider, "captured": false }))
}

#[tauri::command]
pub async fn provider_login_capabilities() -> Result<Value, String> {
    Ok(json!({ "providers": [] }))
}
