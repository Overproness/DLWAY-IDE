//! Secrets in the operating system's keychain (Windows Credential Manager, the Secret Service on Linux).
//!
//! The WebView can set, test for and delete a secret but never read one back: Rust reads it when it
//! builds a request (`egress`) or opens a database connection. See docs/mvs/03-native-seams.md N-2.

use std::collections::HashMap;
use std::sync::Mutex;

const SERVICE: &str = "DLWAY";

/// Where secrets live. The keychain in the app; a map in tests.
pub trait SecretStore: Send + Sync {
    fn set(&self, name: &str, value: &str) -> Result<(), String>;
    fn get(&self, name: &str) -> Result<Option<String>, String>;
    fn delete(&self, name: &str) -> Result<(), String>;
}

/// A secret name such as `dlway.studio.kaggle` or `dlway.studio.db.<id>`.
pub fn valid_name(name: &str) -> bool {
    !name.is_empty() && name.len() <= 100 && name.starts_with("dlway.") && name.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
}

pub struct Keychain;

impl Keychain {
    fn entry(name: &str) -> Result<keyring::Entry, String> {
        keyring::Entry::new(SERVICE, name).map_err(|e| format!("The system keychain is not available: {e}"))
    }
}

impl SecretStore for Keychain {
    fn set(&self, name: &str, value: &str) -> Result<(), String> {
        Self::entry(name)?.set_password(value).map_err(|e| format!("The system keychain refused to save the secret: {e}"))
    }

    fn get(&self, name: &str) -> Result<Option<String>, String> {
        match Self::entry(name)?.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(format!("The system keychain could not be read: {e}")),
        }
    }

    fn delete(&self, name: &str) -> Result<(), String> {
        match Self::entry(name)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(format!("The system keychain could not remove the secret: {e}")),
        }
    }
}

#[derive(Default)]
pub struct MemoryStore(Mutex<HashMap<String, String>>);

impl SecretStore for MemoryStore {
    fn set(&self, name: &str, value: &str) -> Result<(), String> {
        self.0.lock().unwrap().insert(name.to_string(), value.to_string());
        Ok(())
    }
    fn get(&self, name: &str) -> Result<Option<String>, String> {
        Ok(self.0.lock().unwrap().get(name).cloned())
    }
    fn delete(&self, name: &str) -> Result<(), String> {
        self.0.lock().unwrap().remove(name);
        Ok(())
    }
}

pub struct Secrets {
    store: Box<dyn SecretStore>,
}

impl Secrets {
    pub fn new(store: Box<dyn SecretStore>) -> Self {
        Secrets { store }
    }

    pub fn keychain() -> Self {
        Secrets::new(Box::new(Keychain))
    }

    fn checked(name: &str) -> Result<&str, String> {
        if valid_name(name) {
            Ok(name)
        } else {
            Err("That is not a secret name DLWAY uses.".to_string())
        }
    }

    pub fn set(&self, name: &str, value: &str) -> Result<(), String> {
        if value.is_empty() {
            return Err("A secret cannot be empty.".to_string());
        }
        self.store.set(Self::checked(name)?, value)
    }

    pub fn has(&self, name: &str) -> Result<bool, String> {
        Ok(self.store.get(Self::checked(name)?)?.is_some())
    }

    pub fn delete(&self, name: &str) -> Result<(), String> {
        self.store.delete(Self::checked(name)?)
    }

    /// For Rust code only (requests, database connections); no command hands this to the WebView.
    pub fn get(&self, name: &str) -> Result<Option<String>, String> {
        self.store.get(Self::checked(name)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_must_be_dlway_names() {
        assert!(valid_name("dlway.studio.kaggle"));
        assert!(valid_name("dlway.studio.db.3f2a-9c"));
        assert!(!valid_name(""));
        assert!(!valid_name("kaggle"));
        assert!(!valid_name("dlway.studio kaggle"));
        assert!(!valid_name("dlway.../etc"));
    }

    #[test]
    fn set_has_get_delete() {
        let secrets = Secrets::new(Box::new(MemoryStore::default()));
        assert!(!secrets.has("dlway.studio.hf").unwrap());
        secrets.set("dlway.studio.hf", "hf_abc").unwrap();
        assert!(secrets.has("dlway.studio.hf").unwrap());
        assert_eq!(secrets.get("dlway.studio.hf").unwrap().as_deref(), Some("hf_abc"));
        secrets.delete("dlway.studio.hf").unwrap();
        assert!(!secrets.has("dlway.studio.hf").unwrap());
        assert!(secrets.set("dlway.studio.hf", "").is_err());
        assert!(secrets.set("other", "x").is_err());
    }

    /// Talks to the real keychain; run with `cargo test -- --ignored` on a machine with a logged-in user.
    #[test]
    #[ignore]
    fn the_real_keychain_round_trips() {
        let secrets = Secrets::keychain();
        let name = "dlway.test.roundtrip";
        secrets.set(name, "value-1").unwrap();
        assert_eq!(secrets.get(name).unwrap().as_deref(), Some("value-1"));
        secrets.delete(name).unwrap();
        assert_eq!(secrets.get(name).unwrap(), None);
    }
}
