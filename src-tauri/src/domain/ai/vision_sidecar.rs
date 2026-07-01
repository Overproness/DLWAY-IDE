use serde_json::{json, Value};

pub async fn discover_best_vision_model(base_url: &str, bearer: &str) -> Option<String> {
    let client = reqwest::Client::new();
    let mut request = client.get(format!("{}/api/tags", base_url.trim_end_matches('/')));
    if !bearer.trim().is_empty() {
        request = request.bearer_auth(bearer.trim());
    }
    let value: Value = request.send().await.ok()?.json().await.ok()?;
    let models = value.get("models")?.as_array()?;
    for model in models {
        let name = model.get("name").and_then(|v| v.as_str()).unwrap_or_default();
        let lower = name.to_lowercase();
        if lower.contains("vision")
            || lower.contains("llava")
            || lower.contains("moondream")
            || lower.contains("qwen2.5vl")
            || lower.contains("qwen-vl")
        {
            return Some(name.to_string());
        }
    }
    None
}

#[tauri::command]
pub async fn discover_vision_models_cmd(base_url: Option<String>) -> Result<Value, String> {
    let base = base_url.unwrap_or_else(|| "http://127.0.0.1:11434".to_string());
    Ok(json!({
        "best": discover_best_vision_model(&base, "").await,
    }))
}

#[tauri::command]
pub async fn vision_sidecar_process_attachments(paths: Vec<String>) -> Result<Value, String> {
    Ok(json!({ "processed": paths }))
}
