use anyhow::Result;
use futures::StreamExt;
use serde_json::Value;
use std::sync::Arc;

use super::sentient::Sentient;
use super::types::*;

impl Sentient {
    pub async fn autonomous_loop(
        self: Arc<Self>,
        req: AiRequest,
        on_chunk: Option<Arc<dyn Fn(&str) + Send + Sync>>,
    ) -> Result<String> {
        // The person's AI choice and a business policy are checked before any model is asked (domain/ai/access.rs).
        crate::domain::ai::access::check(&req.provider, req.ollama_url.as_deref()).map_err(anyhow::Error::msg)?;
        if self.wants_tool_loop(&req) {
            return self.agent_tool_loop(req).await;
        }
        let resp = self.single_shot_completion(req).await?;
        if let Some(cb) = on_chunk {
            cb(&resp);
        }
        Ok(resp)
    }

    pub(crate) async fn stream_openai_compat_response(
        &self,
        response: reqwest::Response,
        on_chunk: Option<Arc<dyn Fn(&str) + Send + Sync>>,
    ) -> Result<String> {
        let mut full = String::new();
        let mut stream = response.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let text = String::from_utf8_lossy(&chunk?).to_string();
            if let Some(cb) = &on_chunk {
                cb(&text);
            }
            full.push_str(&text);
        }
        Ok(full)
    }

    pub(crate) fn extract_openai_message(value: &Value) -> String {
        value
            .pointer("/choices/0/message/content")
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_string()
    }
}
