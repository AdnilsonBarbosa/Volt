//! Secret storage.
//!
//! Secret values never touch the SQLite file. They live in the operating
//! system's own credential vault — Windows Credential Manager, macOS Keychain,
//! Linux Secret Service — reached through the `keyring` crate. No cryptography
//! is implemented here; the platform owns that.
//!
//! The database stores only a *reference* (the secret's key). The frontend is
//! never given a secret value at all: it receives a masked placeholder, and
//! the real value is read on the Rust side moments before a request is sent.

use std::collections::HashMap;
use std::sync::Mutex;

/// Namespace under which every Volt secret is filed in the OS vault.
const SERVICE: &str = "com.volt.api-client";

#[derive(Debug)]
pub enum SecretError {
    /// The platform vault refused or is unavailable.
    Backend(String),
}

impl std::fmt::Display for SecretError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SecretError::Backend(detail) => write!(f, "secret store unavailable: {detail}"),
        }
    }
}

impl std::error::Error for SecretError {}

/// Where a secret lives. Building the key through this type keeps the naming
/// scheme in one place, so entries can always be found again for deletion.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum SecretRef {
    /// A variable marked `secret` inside an environment.
    EnvironmentVariable {
        environment_id: String,
        name: String,
    },
    /// A credential typed directly into a request's Authorization tab.
    RequestAuth { request_id: String, field: String },
}

impl SecretRef {
    pub fn key(&self) -> String {
        match self {
            SecretRef::EnvironmentVariable {
                environment_id,
                name,
            } => format!("env:{environment_id}:{name}"),
            SecretRef::RequestAuth { request_id, field } => {
                format!("auth:{request_id}:{field}")
            }
        }
    }
}

pub trait SecretBackend: Send + Sync {
    fn get(&self, key: &str) -> Result<Option<String>, SecretError>;
    fn set(&self, key: &str, value: &str) -> Result<(), SecretError>;
    fn delete(&self, key: &str) -> Result<(), SecretError>;
    /// Human-readable name of the vault in use, for the About screen and logs.
    fn describe(&self) -> &'static str;
}

// ---------------------------------------------------------------------------
// Platform backend
// ---------------------------------------------------------------------------

pub struct KeyringBackend;

impl KeyringBackend {
    fn entry(key: &str) -> Result<keyring::Entry, SecretError> {
        keyring::Entry::new(SERVICE, key).map_err(|e| SecretError::Backend(e.to_string()))
    }
}

impl SecretBackend for KeyringBackend {
    fn get(&self, key: &str) -> Result<Option<String>, SecretError> {
        match Self::entry(key)?.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(SecretError::Backend(e.to_string())),
        }
    }

    fn set(&self, key: &str, value: &str) -> Result<(), SecretError> {
        Self::entry(key)?
            .set_password(value)
            .map_err(|e| SecretError::Backend(e.to_string()))
    }

    fn delete(&self, key: &str) -> Result<(), SecretError> {
        match Self::entry(key)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(SecretError::Backend(e.to_string())),
        }
    }

    fn describe(&self) -> &'static str {
        if cfg!(windows) {
            "Windows Credential Manager"
        } else if cfg!(target_os = "macos") {
            "macOS Keychain"
        } else {
            "Secret Service"
        }
    }
}

// ---------------------------------------------------------------------------
// In-memory backend
// ---------------------------------------------------------------------------

/// Used by tests, and as a fallback when the platform vault cannot be reached.
///
/// As a fallback it is deliberately non-persistent: secrets are lost when the
/// app closes, which is the honest outcome. Writing them to disk unencrypted
/// to "keep things working" would be worse than losing them.
#[derive(Default)]
pub struct MemoryBackend {
    entries: Mutex<HashMap<String, String>>,
}

impl SecretBackend for MemoryBackend {
    fn get(&self, key: &str) -> Result<Option<String>, SecretError> {
        Ok(self.entries.lock().unwrap().get(key).cloned())
    }

    fn set(&self, key: &str, value: &str) -> Result<(), SecretError> {
        self.entries
            .lock()
            .unwrap()
            .insert(key.to_string(), value.to_string());
        Ok(())
    }

    fn delete(&self, key: &str) -> Result<(), SecretError> {
        self.entries.lock().unwrap().remove(key);
        Ok(())
    }

    fn describe(&self) -> &'static str {
        "in-memory (not persisted)"
    }
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

pub struct SecretStore {
    backend: Box<dyn SecretBackend>,
    /// True when the platform vault was unavailable and secrets are volatile.
    degraded: bool,
}

impl SecretStore {
    /// Opens the platform vault, falling back to memory if it cannot be used.
    ///
    /// A round trip is attempted up front: some environments expose the API but
    /// fail on first use, and it is better to learn that at startup than when
    /// the user saves their first token.
    pub fn open() -> Self {
        let backend = KeyringBackend;
        let probe = SecretRef::EnvironmentVariable {
            environment_id: "startup-probe".into(),
            name: "probe".into(),
        }
        .key();

        match backend
            .set(&probe, "ok")
            .and_then(|_| backend.get(&probe))
            .and_then(|value| backend.delete(&probe).map(|_| value))
        {
            Ok(Some(_)) => {
                crate::log_info!("secrets", "using {}", backend.describe());
                SecretStore {
                    backend: Box::new(backend),
                    degraded: false,
                }
            }
            Ok(None) => {
                crate::log_warn!("secrets", "platform vault did not return a stored probe");
                SecretStore::in_memory_degraded()
            }
            Err(e) => {
                crate::log_warn!("secrets", "platform vault unavailable: {e}");
                SecretStore::in_memory_degraded()
            }
        }
    }

    fn in_memory_degraded() -> Self {
        SecretStore {
            backend: Box::new(MemoryBackend::default()),
            degraded: true,
        }
    }

    /// Non-persistent store for tests.
    pub fn in_memory() -> Self {
        SecretStore {
            backend: Box::new(MemoryBackend::default()),
            degraded: false,
        }
    }

    pub fn describe(&self) -> &'static str {
        self.backend.describe()
    }

    pub fn is_degraded(&self) -> bool {
        self.degraded
    }

    pub fn get(&self, reference: &SecretRef) -> Result<Option<String>, SecretError> {
        self.backend.get(&reference.key())
    }

    /// Stores a value, or removes the entry when the value is empty — an empty
    /// secret is the absence of one, not a credential worth keeping.
    pub fn set(&self, reference: &SecretRef, value: &str) -> Result<(), SecretError> {
        if value.is_empty() {
            return self.backend.delete(&reference.key());
        }
        self.backend.set(&reference.key(), value)
    }

    pub fn delete(&self, reference: &SecretRef) -> Result<(), SecretError> {
        self.backend.delete(&reference.key())
    }

    /// Removes every secret belonging to an environment that is being deleted.
    pub fn delete_environment(&self, environment_id: &str, names: &[String]) {
        for name in names {
            let reference = SecretRef::EnvironmentVariable {
                environment_id: environment_id.to_string(),
                name: name.clone(),
            };
            // Best effort: a vault that refuses to delete must not block the
            // database change the user asked for.
            if let Err(e) = self.delete(&reference) {
                crate::log_warn!("secrets", "could not remove a stored secret: {e}");
            }
        }
    }

    /// Removes every secret belonging to a request that is being deleted.
    pub fn delete_request_auth(&self, request_id: &str) {
        for field in crate::auth::SECRET_FIELDS {
            let reference = SecretRef::RequestAuth {
                request_id: request_id.to_string(),
                field: (*field).to_string(),
            };
            if let Err(e) = self.delete(&reference) {
                crate::log_warn!("secrets", "could not remove a stored secret: {e}");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_are_distinct_per_environment_and_name() {
        let a = SecretRef::EnvironmentVariable {
            environment_id: "e1".into(),
            name: "token".into(),
        };
        let b = SecretRef::EnvironmentVariable {
            environment_id: "e2".into(),
            name: "token".into(),
        };
        let c = SecretRef::EnvironmentVariable {
            environment_id: "e1".into(),
            name: "apiKey".into(),
        };

        assert_ne!(a.key(), b.key());
        assert_ne!(a.key(), c.key());
        assert_eq!(a.key(), "env:e1:token");
    }

    #[test]
    fn auth_keys_are_namespaced_away_from_variables() {
        let auth = SecretRef::RequestAuth {
            request_id: "r1".into(),
            field: "password".into(),
        };
        assert_eq!(auth.key(), "auth:r1:password");
        assert!(!auth.key().starts_with("env:"));
    }

    #[test]
    fn values_round_trip() {
        let store = SecretStore::in_memory();
        let reference = SecretRef::EnvironmentVariable {
            environment_id: "e1".into(),
            name: "token".into(),
        };

        store.set(&reference, "s3cret").unwrap();
        assert_eq!(store.get(&reference).unwrap().as_deref(), Some("s3cret"));

        store.delete(&reference).unwrap();
        assert_eq!(store.get(&reference).unwrap(), None);
    }

    #[test]
    fn storing_an_empty_value_removes_the_entry() {
        let store = SecretStore::in_memory();
        let reference = SecretRef::EnvironmentVariable {
            environment_id: "e1".into(),
            name: "token".into(),
        };

        store.set(&reference, "value").unwrap();
        store.set(&reference, "").unwrap();
        assert_eq!(store.get(&reference).unwrap(), None);
    }

    #[test]
    fn a_missing_secret_is_not_an_error() {
        let store = SecretStore::in_memory();
        let reference = SecretRef::EnvironmentVariable {
            environment_id: "nope".into(),
            name: "nope".into(),
        };
        assert_eq!(store.get(&reference).unwrap(), None);
        assert!(store.delete(&reference).is_ok());
    }
}
