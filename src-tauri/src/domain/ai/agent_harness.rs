use anyhow::Result;
use serde_json::{json, Value};

pub async fn run_agent(_request: Value) -> Result<Value> {
    Ok(json!({ "status": "disabled" }))
}
