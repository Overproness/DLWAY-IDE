use serde_json::{json, Value};
use std::path::Path;

pub fn supabase_config(_config_dir: &Path) -> (String, String) {
    (String::new(), String::new())
}

#[tauri::command]
pub async fn auth_sign_up(email: String, _password: String) -> Result<Value, String> {
    Ok(json!({ "email": email, "status": "disabled" }))
}

#[tauri::command]
pub async fn auth_sign_in(email: String, _password: String) -> Result<Value, String> {
    Ok(json!({ "email": email, "status": "disabled" }))
}

#[tauri::command]
pub async fn auth_session() -> Result<Value, String> {
    Ok(json!({ "session": null }))
}

#[tauri::command]
pub async fn auth_sign_out() -> Result<Value, String> {
    Ok(json!({ "signed_out": true }))
}
