//! The AI providers' keys and addresses the person enters in Settings (docs/native-port/13 step 3, 14 step 1).
//!
//! Keys go to the system keychain as `dlway.ai.<name>` and never come back to the page whole: the page sees a mask
//! ("••••••••abcd") that says one is saved. Addresses, voice ids and other values that are not secret stay in
//! `<config>/api_keys.json`, which the agent's tools already read. Rust code that calls a provider asks `secret()`.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde_json::{Map, Value};

use crate::domain::studio::secrets::{SecretStore, SystemStore};

/// Names whose value is a key, checked when the page asks what is saved.
pub const KNOWN_SECRETS: &[&str] = &[
    "anthropic", "openai", "google", "groq", "openrouter", "deepseek", "mimo", "COMMUNITYAI", "highwayapi", "mistral", "xai",
    "cerebras", "alibaba", "nvidia", "elevenlabs_api_key", "ollama", "litellm", "azure", "bedrock", "vllm",
];

/// The start of every masked value; a value sent back that starts like this was not changed.
pub const MASK: &str = "••••••••";

/// Whether a setting is a secret (a key) rather than an address or an id.
pub fn is_secret(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    !["_base_url", "_url", "_voice_id", "_model", "_region", "_project", "_endpoint", "_version", "_mode"].iter().any(|suffix| lower.ends_with(suffix))
}

/// A value the page shows in place of a key it did not change.
pub fn is_masked(value: &str) -> bool {
    value.starts_with('•') || value.starts_with('*')
}

/// The keychain name of a setting; None when the name cannot be one.
pub fn secret_name(name: &str) -> Option<String> {
    let clean = name.trim();
    if clean.is_empty() || clean.len() > 80 || !clean.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.')) {
        return None;
    }
    Some(format!("dlway.ai.{clean}"))
}

/// What the page sees for a saved key: the mask and its last four characters.
pub fn masked(value: &str) -> String {
    let tail: String = value.chars().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect();
    format!("{MASK}{tail}")
}

/// The environment variable that held a provider's key before keys were saved in DLWAY.
fn env_fallback(name: &str) -> Option<&'static str> {
    Some(match name {
        "anthropic" => "ANTHROPIC_API_KEY",
        "openai" => "OPENAI_API_KEY",
        "google" => "GOOGLE_API_KEY",
        "highwayapi" => "HIGHWAY_API_KEY",
        "groq" => "GROQ_API_KEY",
        "openrouter" => "OPENROUTER_API_KEY",
        "deepseek" => "DEEPSEEK_API_KEY",
        "mistral" => "MISTRAL_API_KEY",
        "xai" => "XAI_API_KEY",
        "ollama" => "OLLAMA_API_KEY",
        "elevenlabs_api_key" => "ELEVENLABS_API_KEY",
        _ => return None,
    })
}

/// The name a provider's key is saved under (the engine says "gemini" where Settings says "google").
pub fn provider_key_name(provider: &str) -> String {
    match provider.to_ascii_lowercase().as_str() {
        "gemini" | "google" => "google".to_string(),
        "communityai" => "COMMUNITYAI".to_string(),
        "elevenlabs" => "elevenlabs_api_key".to_string(),
        other => other.to_string(),
    }
}

/// The store keys live in: the keychain in the app, a map in tests.
pub struct AiKeys<'a> {
    store: &'a dyn SecretStore,
    public_file: PathBuf,
}

impl<'a> AiKeys<'a> {
    pub fn new(store: &'a dyn SecretStore, config_dir: &Path) -> Self {
        AiKeys { store, public_file: config_dir.join("api_keys.json") }
    }

    fn read_public(&self) -> Map<String, Value> {
        std::fs::read_to_string(&self.public_file).ok().and_then(|text| serde_json::from_str::<Value>(&text).ok()).and_then(|v| v.as_object().cloned()).unwrap_or_default()
    }

    fn write_public(&self, map: &Map<String, Value>) -> Result<(), String> {
        if let Some(parent) = self.public_file.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        std::fs::write(&self.public_file, serde_json::to_string_pretty(&Value::Object(map.clone())).map_err(|e| e.to_string())?).map_err(|e| format!("Could not save the settings: {e}"))
    }

    /// Saves one setting. An empty value removes it; a masked value is left as it is.
    pub fn save(&self, name: &str, value: &str) -> Result<(), String> {
        let value = value.trim();
        if is_secret(name) {
            if is_masked(value) {
                return Ok(());
            }
            let key = secret_name(name).ok_or_else(|| format!("{name} is not a setting DLWAY keeps."))?;
            // A key an older build wrote into the file is taken out of it.
            let mut public = self.read_public();
            if public.remove(name).is_some() {
                self.write_public(&public)?;
            }
            return if value.is_empty() { self.store.delete(&key) } else { self.store.set(&key, value) };
        }
        let mut public = self.read_public();
        if value.is_empty() {
            public.remove(name);
        } else {
            public.insert(name.to_string(), Value::String(value.to_string()));
        }
        self.write_public(&public)
    }

    /// Saves several settings; returns, per name, "saved" or why not.
    pub fn save_all(&self, values: &Map<String, Value>) -> BTreeMap<String, String> {
        values
            .iter()
            .map(|(name, value)| {
                let text = value.as_str().map(str::to_string).unwrap_or_else(|| if value.is_null() { String::new() } else { value.to_string() });
                (name.clone(), match self.save(name, &text) {
                    Ok(()) => "saved".to_string(),
                    Err(e) => e,
                })
            })
            .collect()
    }

    /// A key for Rust code: the keychain, then the environment variable that used to hold it.
    pub fn secret(&self, name: &str) -> Option<String> {
        let from_store = secret_name(name).and_then(|key| self.store.get(&key).ok().flatten()).filter(|v| !v.is_empty());
        from_store.or_else(|| {
            // A key an older build left in the file still works until it is saved again.
            self.read_public().get(name).and_then(Value::as_str).filter(|v| !v.is_empty()).map(str::to_string)
        }).or_else(|| env_fallback(name).and_then(|var| std::env::var(var).ok()).filter(|v| !v.trim().is_empty()))
    }

    /// What the page may see: every setting that is not secret, and a mask for each saved key.
    pub fn for_page(&self) -> Map<String, Value> {
        let mut out = Map::new();
        for (name, value) in self.read_public() {
            if is_secret(&name) {
                if let Some(text) = value.as_str().filter(|t| !t.is_empty()) {
                    out.insert(name, Value::String(masked(text)));
                }
            } else {
                out.insert(name, value);
            }
        }
        for name in KNOWN_SECRETS {
            if let Some(key) = secret_name(name).and_then(|key| self.store.get(&key).ok().flatten()).filter(|v| !v.is_empty()) {
                out.insert((*name).to_string(), Value::String(masked(&key)));
            }
        }
        out
    }

    /// Everything, keys included, for Rust code that reads the file's shape (the agent's tools).
    pub fn everything(&self) -> Map<String, Value> {
        let mut out = self.read_public();
        for name in KNOWN_SECRETS {
            if let Some(key) = self.secret(name) {
                out.insert((*name).to_string(), Value::String(key));
            }
        }
        out
    }

    /// Moves keys an older build wrote into the file into the keychain. Returns how many moved.
    pub fn migrate(&self) -> usize {
        let mut public = self.read_public();
        let secrets: Vec<(String, String)> = public.iter().filter(|(name, _)| is_secret(name)).filter_map(|(name, value)| value.as_str().filter(|v| !v.is_empty()).map(|v| (name.clone(), v.to_string()))).collect();
        let mut moved = 0;
        for (name, value) in secrets {
            if let Some(key) = secret_name(&name) {
                if self.store.set(&key, &value).is_ok() {
                    public.remove(&name);
                    moved += 1;
                }
            }
        }
        if moved > 0 {
            let _ = self.write_public(&public);
        }
        moved
    }
}

/// The app's keys: the system keychain and the app's config folder.
pub fn app_keys(config_dir: &Path, run: impl FnOnce(&AiKeys) -> Value) -> Value {
    let keychain = SystemStore::new();
    run(&AiKeys::new(&keychain, config_dir))
}

/// A provider's key for Rust code, from the keychain (or the old environment variable).
pub fn provider_secret(config_dir: Option<&Path>, provider: &str) -> Option<String> {
    let keychain = SystemStore::new();
    let dir = config_dir.map(Path::to_path_buf).unwrap_or_else(std::env::temp_dir);
    AiKeys::new(&keychain, &dir).secret(&provider_key_name(provider))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::studio::secrets::MemoryStore;

    fn scratch() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("dlway-aikeys-{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn keys_go_to_the_keychain_and_the_page_sees_only_a_mask() {
        let dir = scratch();
        let store = MemoryStore::default();
        let keys = AiKeys::new(&store, &dir);
        keys.save("anthropic", "sk-ant-123456789").unwrap();
        keys.save("anthropic_base_url", "https://proxy.example/v1").unwrap();
        let file = std::fs::read_to_string(dir.join("api_keys.json")).unwrap();
        assert!(!file.contains("sk-ant"), "the key is not in the file");
        assert!(file.contains("proxy.example"));
        let page = keys.for_page();
        assert_eq!(page["anthropic"], Value::String(format!("{MASK}6789")));
        assert_eq!(page["anthropic_base_url"], Value::String("https://proxy.example/v1".into()));
        assert_eq!(keys.secret("anthropic").as_deref(), Some("sk-ant-123456789"));
        // A mask sent back changes nothing; an empty value removes the key.
        keys.save("anthropic", &format!("{MASK}6789")).unwrap();
        assert_eq!(keys.secret("anthropic").as_deref(), Some("sk-ant-123456789"));
        keys.save("anthropic", "").unwrap();
        assert!(keys.for_page().get("anthropic").is_none());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn keys_an_older_build_wrote_into_the_file_move_to_the_keychain() {
        let dir = scratch();
        std::fs::write(dir.join("api_keys.json"), r#"{"openai":"sk-old-abcd","openai_base_url":"https://x","elevenlabs_voice_id":"v1"}"#).unwrap();
        let store = MemoryStore::default();
        let keys = AiKeys::new(&store, &dir);
        assert_eq!(keys.migrate(), 1);
        let file = std::fs::read_to_string(dir.join("api_keys.json")).unwrap();
        assert!(!file.contains("sk-old"));
        assert!(file.contains("elevenlabs_voice_id"));
        assert_eq!(keys.secret("openai").as_deref(), Some("sk-old-abcd"));
        assert_eq!(keys.everything()["openai"], Value::String("sk-old-abcd".into()));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn settings_are_told_apart_and_names_are_checked() {
        assert!(is_secret("anthropic"));
        assert!(is_secret("elevenlabs_api_key"));
        assert!(!is_secret("openai_base_url"));
        assert!(!is_secret("elevenlabs_voice_id"));
        assert_eq!(secret_name("COMMUNITYAI").as_deref(), Some("dlway.ai.COMMUNITYAI"));
        assert!(secret_name("../x").is_none());
        assert!(secret_name("a b").is_none());
        assert_eq!(provider_key_name("Gemini"), "google");
    }
}
