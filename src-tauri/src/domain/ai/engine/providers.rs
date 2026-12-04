use anyhow::{anyhow, Result};
use serde_json::{json, Value};

use super::sentient::Sentient;
use super::types::{normalize_ollama_base_url, AiRequest};

impl Sentient {
    pub(crate) fn get_endpoint(&self, provider: &str, req: &AiRequest) -> String {
        match provider.to_lowercase().as_str() {
            "ollama" | "antigravity" => {
                let base = req
                    .ollama_url
                    .as_deref()
                    .map(normalize_ollama_base_url)
                    .unwrap_or_else(|| "http://127.0.0.1:11434".to_string());
                if base.ends_with("/v1") {
                    format!("{}/chat/completions", base)
                } else {
                    format!("{}/api/chat", base.trim_end_matches('/'))
                }
            }
            "anthropic" => "https://api.anthropic.com/v1/messages".to_string(),
            "google" | "gemini" => {
                "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions".to_string()
            }
            _ => "https://api.openai.com/v1/chat/completions".to_string(),
        }
    }

    /// The key saved in Settings (system keychain), else the environment variable that used to hold it.
    pub(crate) fn get_key_for_provider(&self, provider: &str) -> String {
        let lower = provider.to_lowercase();
        let name = match lower.as_str() {
            "anthropic" => "anthropic",
            "google" | "gemini" => "google",
            "highwayapi" => "highwayapi",
            other if crate::domain::services::ai_keys::KNOWN_SECRETS.iter().any(|k| k.eq_ignore_ascii_case(other)) => other,
            _ => "openai",
        };
        crate::domain::services::ai_keys::provider_secret(self.brain_dir.parent(), name).unwrap_or_default()
    }

    pub(crate) async fn ollama_use_openai_compat_endpoint(
        &self,
        req: &AiRequest,
        _model: &str,
    ) -> bool {
        req.ollama_url
            .as_deref()
            .map(|u| u.trim_end_matches('/').ends_with("/v1"))
            .unwrap_or(false)
    }

    pub(crate) fn ollama_bearer_for_base(&self, _base: &str) -> String {
        crate::domain::services::ai_keys::provider_secret(self.brain_dir.parent(), "ollama").unwrap_or_default()
    }

    pub async fn check_ollama_status(&self) -> Result<bool> {
        let base = self.ollama_url.lock().await.clone();
        let url = format!("{}/api/tags", normalize_ollama_base_url(&base).trim_end_matches('/'));
        Ok(self.client.get(url).send().await.map(|r| r.status().is_success()).unwrap_or(false))
    }

    pub async fn pull_model(&self, name: &str) -> Result<()> {
        let base = self.ollama_url.lock().await.clone();
        let url = format!("{}/api/pull", normalize_ollama_base_url(&base).trim_end_matches('/'));
        let resp = self
            .client
            .post(url)
            .json(&json!({ "name": name, "stream": false }))
            .send()
            .await?;
        if resp.status().is_success() {
            Ok(())
        } else {
            Err(anyhow!("Ollama pull failed: {}", resp.text().await.unwrap_or_default()))
        }
    }

    pub async fn diagnose_ollama(&self) -> Value {
        let base = self.ollama_url.lock().await.clone();
        let url = format!("{}/api/tags", normalize_ollama_base_url(&base).trim_end_matches('/'));
        match self.client.get(&url).send().await {
            Ok(resp) => {
                let status = resp.status().as_u16();
                let body = resp.text().await.unwrap_or_default();
                json!({ "url": url, "status": status, "body": body })
            }
            Err(e) => json!({ "url": url, "error": e.to_string() }),
        }
    }

    pub async fn list_models(&self, provider: &str) -> Result<Vec<String>> {
        if provider.eq_ignore_ascii_case("ollama") {
            let base = self.ollama_url.lock().await.clone();
            let url = format!("{}/api/tags", normalize_ollama_base_url(&base).trim_end_matches('/'));
            let value: Value = self.client.get(url).send().await?.json().await?;
            let models = value
                .get("models")
                .and_then(|v| v.as_array())
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|m| m.get("name").and_then(|v| v.as_str()).map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();
            return Ok(models);
        }
        Ok(Vec::new())
    }

    pub async fn ollama_native_get(&self, path: String) -> Result<Value> {
        let base = self.ollama_url.lock().await.clone();
        let path = path.trim_start_matches('/');
        Ok(self
            .client
            .get(format!("{}/{}", normalize_ollama_base_url(&base).trim_end_matches('/'), path))
            .send()
            .await?
            .json()
            .await?)
    }

    pub async fn ollama_native_post(&self, path: String, body: Value) -> Result<Value> {
        let base = self.ollama_url.lock().await.clone();
        let path = path.trim_start_matches('/');
        Ok(self
            .client
            .post(format!("{}/{}", normalize_ollama_base_url(&base).trim_end_matches('/'), path))
            .json(&body)
            .send()
            .await?
            .json()
            .await?)
    }
}
