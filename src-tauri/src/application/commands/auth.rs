use serde_json::{json, Value};

pub async fn start_oauth_listener(_port: u16, _app: tauri::AppHandle) -> Result<(), String> {
    Ok(())
}

#[tauri::command]
pub async fn start_webui_login(provider: String) -> Result<Value, String> {
    Ok(json!({ "provider": provider, "started": false }))
}

#[tauri::command]
pub async fn list_webui_sessions() -> Result<Value, String> {
    Ok(json!({ "sessions": [] }))
}

#[tauri::command]
pub async fn switch_webui_session(id: String) -> Result<Value, String> {
    Ok(json!({ "id": id, "active": false }))
}

#[tauri::command]
pub async fn delete_webui_session(id: String) -> Result<Value, String> {
    Ok(json!({ "id": id, "deleted": false }))
}

#[tauri::command]
pub async fn check_login_status(provider: String) -> Result<Value, String> {
    Ok(json!({ "provider": provider, "logged_in": false }))
}

#[tauri::command]
pub async fn get_stored_token(provider: String) -> Result<Value, String> {
    Ok(json!({ "provider": provider, "token": null }))
}

#[tauri::command]
pub async fn send_webui_prompt(provider: String, prompt: String) -> Result<Value, String> {
    Ok(json!({ "provider": provider, "prompt": prompt, "sent": false }))
}

#[tauri::command]
pub async fn save_webui_response(provider: String, response: String) -> Result<Value, String> {
    Ok(json!({ "provider": provider, "response": response, "saved": false }))
}

#[tauri::command]
pub async fn webui_agent_run(provider: String, prompt: String) -> Result<Value, String> {
    Ok(json!({ "provider": provider, "prompt": prompt, "status": "disabled" }))
}

#[tauri::command]
pub async fn toggle_webui_window_visibility(provider: String) -> Result<Value, String> {
    Ok(json!({ "provider": provider, "visible": false }))
}
