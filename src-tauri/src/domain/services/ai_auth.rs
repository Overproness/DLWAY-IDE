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

fn config_dir(app: &tauri::AppHandle) -> std::path::PathBuf {
    use tauri::Manager;
    app.state::<crate::EditorState>().config_dir.clone()
}

/// What Settings shows: addresses and ids as they are, keys as a mask (keys live in the keychain; see ai_keys.rs).
#[tauri::command]
pub async fn get_api_keys(app: tauri::AppHandle) -> Result<Value, String> {
    let dir = config_dir(&app);
    tauri::async_runtime::spawn_blocking(move || super::ai_keys::app_keys(&dir, |keys| {
        keys.migrate();
        Value::Object(keys.for_page())
    }))
    .await
    .map_err(|e| e.to_string())
}

/// Saves several settings: keys to the keychain, the rest to api_keys.json. A masked value is left as it is.
#[tauri::command]
pub async fn save_api_keys(app: tauri::AppHandle, keys: Value) -> Result<Value, String> {
    let dir = config_dir(&app);
    let values = keys.as_object().cloned().ok_or("Settings must be a list of names and values.")?;
    let result = tauri::async_runtime::spawn_blocking(move || super::ai_keys::app_keys(&dir, |store| json!(store.save_all(&values)))).await.map_err(|e| e.to_string())?;
    use tauri::Emitter;
    let _ = app.emit("ai-keys-changed", ());
    Ok(result)
}

/// Saves one setting (Settings → Models & API Keys sends `{ key, value }`).
#[tauri::command]
pub async fn save_api_key(app: tauri::AppHandle, key: String, value: String) -> Result<Value, String> {
    let mut one = serde_json::Map::new();
    one.insert(key, Value::String(value));
    save_api_keys(app, Value::Object(one)).await
}

/// The same as `save_api_keys`, under the name the Account panel uses.
#[tauri::command]
pub async fn set_api_keys(app: tauri::AppHandle, keys: Value) -> Result<Value, String> {
    save_api_keys(app, keys).await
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
