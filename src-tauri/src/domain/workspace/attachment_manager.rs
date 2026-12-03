use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};
use base64::{engine::general_purpose, Engine as _};
use tauri_plugin_dialog::DialogExt;
use std::path::PathBuf;

use tokio::sync::Mutex;

use super::attachment_gist::{image_gist, text_gist};

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AttachmentInfo {
    pub path: String,
    pub name: String,
    pub gist: Option<String>, // Short readable note: outline, columns, or what the image is
    pub thumbnail: Option<String>, // Base64 data URL for preview
    pub data: Option<String>, // Textual summary or content
}

pub struct AttachmentManager {
    pub processing_lock: Mutex<()>,
}

impl AttachmentManager {
    pub fn new() -> Self {
        Self {
            processing_lock: Mutex::new(()),
        }
    }

    pub async fn process_file(&self, path: PathBuf) -> Result<AttachmentInfo, String> {
        let _lock = self.processing_lock.lock().await;
        
        let name = path.file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        
        let extension = path.extension()
            .map(|ext| ext.to_string_lossy().to_lowercase())
            .unwrap_or_default();
            
        let is_image = extension == "png" || extension == "jpg" || extension == "jpeg" || extension == "webp";

        if is_image {
             println!("[DEBUG] Visual Asset detected. Checking for Ollama vision models...");
             
             // 1. Find a vision-capable model (local Ollama)
             let vision_model = crate::vision_sidecar::discover_best_vision_model(
                 "http://127.0.0.1:11434",
                 "",
             )
             .await;
             let mut visual_summary = String::new();
             
             if let Some(vm) = vision_model {
                 println!("[DEBUG] Using vision model: {} to describe the image.", vm);
                 match self.generate_visual_summary(&path, &vm).await {
                     Ok(summary) => {
                         visual_summary = summary;
                         println!("[DEBUG] Visual Summary generated ({} chars).", visual_summary.len());
                     },
                     Err(e) => {
                         println!("[WARN] Visual summary failed: {}", e);
                     }
                 }
             }

             let size = std::fs::metadata(&path)
                 .map_err(|e| format!("Failed to read file: {}", e))?
                 .len();
             return Ok(AttachmentInfo {
                 path: path.to_string_lossy().into_owned(),
                 gist: Some(image_gist(&name, size, !visual_summary.is_empty())),
                 name,
                 thumbnail: None,
                 data: if visual_summary.is_empty() { None } else { Some(visual_summary) },
             });
        }

        let content = std::fs::read_to_string(&path)
            .map_err(|e| format!("Failed to read file: {}", e))?;

        Ok(AttachmentInfo {
            path: path.to_string_lossy().into_owned(),
            gist: text_gist(&name, &content),
            name,
            thumbnail: None,
            data: Some(content),
        })
    }

    async fn generate_visual_summary(&self, image_path: &std::path::Path, model: &str) -> Result<String, String> {
        let img_bytes = std::fs::read(image_path).map_err(|e| e.to_string())?;
        let b64_img = general_purpose::STANDARD.encode(img_bytes);
        
        let client = reqwest::Client::new();
        let payload = serde_json::json!({
            "model": model,
            "prompt": "Describe this image in detail, focusing on UI elements, code structures, or relevant visual context for a software developer. Be concise but thorough.",
            "images": [b64_img],
            "stream": false,
            "keep_alive": 0 // Force GPU free after call
        });

        let res = client.post("http://127.0.0.1:11434/api/generate")
            .json(&payload)
            .send()
            .await
            .map_err(|e| e.to_string())?;

        let json: serde_json::Value = res.json().await.map_err(|e| e.to_string())?;
        json.get("response")
            .and_then(|r| r.as_str())
            .map(|s| s.to_string())
            .ok_or_else(|| "Failed to get response from vision model".to_string())
    }
    
    pub async fn unload_model(&self, model: &str) -> Result<(), String> {
        let client = reqwest::Client::new();
        println!("[DEBUG] Requesting Ollama to unload model: {}", model);
        let payload = serde_json::json!({
            "model": model,
            "keep_alive": 0
        });
        
        let _ = client.post("http://127.0.0.1:11434/api/generate")
            .json(&payload)
            .send()
            .await;
            
        Ok(())
    }
}

use std::sync::Arc;

#[tauri::command]
pub async fn select_and_process_attachment(
    app: AppHandle,
    manager: tauri::State<'_, Arc<AttachmentManager>>,
) -> Result<Vec<AttachmentInfo>, String> {
    println!("[DEBUG] select_and_process_attachment (multi) called");
    let (tx, rx) = tokio::sync::oneshot::channel();
    
    app.dialog()
        .file()
        .pick_files(move |paths| {
            println!("[DEBUG] pick_files callback triggered with {:?} items", paths.as_ref().map(|p| p.len()));
            let _ = tx.send(paths);
        });

    let paths = rx.await
        .map_err(|e| {
            println!("[ERROR] oneshot recv error: {:?}", e);
            e.to_string()
        })?
        .ok_or_else(|| {
            println!("[DEBUG] Selection cancelled by user");
            "No files selected".to_string()
        })?;

    let mut results = Vec::new();
    for path in paths {
        println!("[DEBUG] Processing attachment: {:?}", path);
        let path_buf = PathBuf::from(path.to_string());
        match manager.process_file(path_buf).await {
            Ok(info) => {
                // Broadcast update for each file
                let _ = app.emit("memory-gist-updated", &info);
                results.push(info);
            },
            Err(e) => {
                println!("[ERROR] Failed to process {:?}: {}", path, e);
                // Continue to next file
            }
        }
    }
    
    Ok(results)
}
