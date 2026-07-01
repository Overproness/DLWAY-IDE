use super::sentient::Sentient;
use super::types::*;
use serde_json::{json, Value};

impl Sentient {
    pub(crate) fn is_vision_model(model: &str) -> bool {
        let lower = model.to_lowercase();
        lower.contains("vision")
            || lower.contains("llava")
            || lower.contains("moondream")
            || lower.contains("qwen-vl")
            || lower.contains("qwen2.5vl")
    }

    pub(crate) fn build_ollama_messages(
        messages: &[ChatMessage],
        _is_vision: bool,
        _openai_compat: bool,
    ) -> Vec<Value> {
        messages
            .iter()
            .map(|m| {
                json!({
                    "role": m.role,
                    "content": m.content.as_ref().map(|c| c.to_text()).unwrap_or_default(),
                })
            })
            .collect()
    }

    pub(crate) fn ollama_inference_options(_model: &str, temperature: f32, num_predict: i32) -> Value {
        json!({
            "temperature": temperature,
            "num_predict": num_predict,
        })
    }
}
