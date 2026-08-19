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

/// Namespace under which every Fogo secret is filed in the OS vault.
const SERVICE: &str = "com.fogo.api-client";

/// What the vault was called when the application was named Volt.
///
/// A rename cannot be allowed to strand a credential. Unlike the database,
/// which is a file that can be moved, these entries live inside the OS vault
/// under a service name — change the name and they are simply unreachable.
///
/// So the move happens one secret at a time, on read: see [`KeyringBackend::get`].
/// Nothing is enumerated and nothing is done in bulk, because a bulk migration
/// that fails halfway is exactly the outcome worth avoiding here.
const LEGACY_SERVICE: &str = "com.volt.api-client";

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
    /// A credential typed into a collection's Authorization tab, shared by
    /// every request in it that inherits.
    CollectionAuth {
        collection_id: String,
        field: String,
    },
    /// An application-wide network credential — today, the proxy password.
    /// There is only ever one of each, so the field name is the whole key.
    Network { field: String },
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
            SecretRef::CollectionAuth {
                collection_id,
                field,
            } => format!("collauth:{collection_id}:{field}"),
            SecretRef::Network { field } => format!("network:{field}"),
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

    /// A secret still filed under the old name, moved across as it is read.
    ///
    /// Copy first, then remove: an interrupted move leaves the credential in
    /// the old place, where the next read finds it again. Losing it is the one
    /// outcome that has no recovery, so every step here prefers a duplicate to
    /// a gap. A failure to tidy up the old entry is not an error — the value
    /// has already arrived where it belongs.
    fn adopt_legacy(key: &str) -> Option<String> {
        let legacy = keyring::Entry::new(LEGACY_SERVICE, key).ok()?;
        let value = legacy.get_password().ok()?;

        if let Ok(entry) = keyring::Entry::new(SERVICE, key) {
            if entry.set_password(&value).is_ok() {
                let _ = legacy.delete_credential();
            }
        }
        Some(value)
    }
}

impl SecretBackend for KeyringBackend {
    fn get(&self, key: &str) -> Result<Option<String>, SecretError> {
        match Self::entry(key)?.get_password() {
            Ok(value) => Ok(Some(value)),
            // Nothing under the current name: it may predate the rename.
            Err(keyring::Error::NoEntry) => Ok(Self::adopt_legacy(key)),
            Err(e) => Err(SecretError::Backend(e.to_string())),
        }
    }

    fn set(&self, key: &str, value: &str) -> Result<(), SecretError> {
        Self::entry(key)?
            .set_password(value)
            .map_err(|e| SecretError::Backend(e.to_string()))
    }

    fn delete(&self, key: &str) -> Result<(), SecretError> {
        // The old entry goes too. Without this, deleting a secret that had not
        // yet been read would leave the pre-rename copy behind for the next
        // read to adopt — a deleted credential coming back to life.
        if let Ok(legacy) = keyring::Entry::new(LEGACY_SERVICE, key) {
            let _ = legacy.delete_credential();
        }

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
// Long values
// ---------------------------------------------------------------------------

/// How much of a value goes in one vault entry, in UTF-16 code units.
///
/// Windows Credential Manager refuses a blob over 2560 bytes of UTF-16 — 1280
/// code units — and a real access token goes past that easily. The whole point
/// of this store is to hold exactly those tokens, so a value that does not fit
/// is split rather than rejected.
///
/// Deliberately under the ceiling: the limit is a platform detail that differs
/// per vault, and one extra piece costs nothing next to a token that refuses to
/// save.
const CHUNK_UNITS: usize = 1000;

/// Stands in for a value kept in pieces, followed by how many. The leading
/// control character cannot begin a credential anybody typed.
const CHUNK_MARKER: &str = "\u{1}fogo-chunks:";

fn chunk_key(key: &str, index: usize) -> String {
    format!("{key}#{index}")
}

/// Reads a marker, or `None` for an ordinary value — including every value
/// stored before this existed.
fn chunk_count(raw: &str) -> Option<usize> {
    raw.strip_prefix(CHUNK_MARKER)?.parse().ok()
}

/// Splits on character boundaries, measured in UTF-16 units because that is
/// what the platform counts. A character is never cut in half, so each piece
/// is valid text on its own and the join is exact.
fn split_chunks(value: &str) -> Vec<String> {
    let mut chunks = Vec::new();
    let mut current = String::new();
    let mut units = 0usize;

    for ch in value.chars() {
        let width = ch.len_utf16();
        if units + width > CHUNK_UNITS && !current.is_empty() {
            chunks.push(std::mem::take(&mut current));
            units = 0;
        }
        current.push(ch);
        units += width;
    }

    if !current.is_empty() || chunks.is_empty() {
        chunks.push(current);
    }
    chunks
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

    /// Reassembles a value that was stored in pieces; a plain one comes back
    /// as it went in.
    pub fn get(&self, reference: &SecretRef) -> Result<Option<String>, SecretError> {
        let key = reference.key();
        let Some(raw) = self.backend.get(&key)? else {
            return Ok(None);
        };

        let Some(count) = chunk_count(&raw) else {
            return Ok(Some(raw));
        };

        let mut value = String::new();
        for index in 0..count {
            match self.backend.get(&chunk_key(&key, index))? {
                Some(chunk) => value.push_str(&chunk),
                // Half a token is not a token. Report nothing rather than
                // something that will fail on the wire with no explanation.
                None => return Ok(None),
            }
        }
        Ok(Some(value))
    }

    /// Stores a value, or removes the entry when the value is empty — an empty
    /// secret is the absence of one, not a credential worth keeping.
    ///
    /// A value too long for one vault entry is split across several. That is
    /// not a rare case: Windows caps a credential at 2560 bytes of UTF-16, and
    /// the access tokens this store exists to hold routinely exceed it.
    pub fn set(&self, reference: &SecretRef, value: &str) -> Result<(), SecretError> {
        if value.is_empty() {
            return self.delete(reference);
        }

        let key = reference.key();
        let previous = self.stored_chunk_count(&key);
        let chunks = split_chunks(value);
        // A value that reads like a marker is stored in pieces whatever its
        // length, so it can never be mistaken for one when read back.
        let in_pieces = chunks.len() > 1 || chunk_count(value).is_some();

        if in_pieces {
            // Pieces first, marker last: a write cut short then leaves the old
            // marker pointing at pieces that no longer agree, and `get` reports
            // nothing — rather than a value spliced from two different tokens.
            for (index, chunk) in chunks.iter().enumerate() {
                self.backend.set(&chunk_key(&key, index), chunk)?;
            }
            self.backend
                .set(&key, &format!("{CHUNK_MARKER}{}", chunks.len()))?;
        } else {
            self.backend.set(&key, value)?;
        }

        // Pieces a now-shorter value no longer uses.
        let kept = if in_pieces { chunks.len() } else { 0 };
        for index in kept..previous {
            let _ = self.backend.delete(&chunk_key(&key, index));
        }
        Ok(())
    }

    pub fn delete(&self, reference: &SecretRef) -> Result<(), SecretError> {
        let key = reference.key();
        for index in 0..self.stored_chunk_count(&key) {
            let _ = self.backend.delete(&chunk_key(&key, index));
        }
        self.backend.delete(&key)
    }

    /// How many pieces the stored value occupies; zero when it is a plain one
    /// or absent. A vault that cannot be read is treated as empty — this only
    /// decides what to clean up, and `set` will fail on its own if the vault
    /// is truly unavailable.
    fn stored_chunk_count(&self, key: &str) -> usize {
        match self.backend.get(key) {
            Ok(Some(raw)) => chunk_count(&raw).unwrap_or(0),
            _ => 0,
        }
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

    /// Removes every secret belonging to a collection that is being deleted.
    pub fn delete_collection_auth(&self, collection_id: &str) {
        for field in crate::auth::SECRET_FIELDS {
            let reference = SecretRef::CollectionAuth {
                collection_id: collection_id.to_string(),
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

    // -----------------------------------------------------------------------
    // Values too long for one vault entry
    // -----------------------------------------------------------------------

    /// What Windows actually does: refuse a credential over 2560 bytes of
    /// UTF-16. The in-memory backend has no limit, so without this the tests
    /// below would pass whether or not anything was split.
    struct LimitedBackend {
        inner: MemoryBackend,
    }

    /// The platform's ceiling, in UTF-16 code units.
    const WINDOWS_LIMIT: usize = 1280;

    impl SecretBackend for LimitedBackend {
        fn get(&self, key: &str) -> Result<Option<String>, SecretError> {
            self.inner.get(key)
        }

        fn set(&self, key: &str, value: &str) -> Result<(), SecretError> {
            if value.encode_utf16().count() > WINDOWS_LIMIT {
                return Err(SecretError::Backend(
                    "Attribute 'password encoded as UTF-16' is longer than platform limit"
                        .into(),
                ));
            }
            self.inner.set(key, value)
        }

        fn delete(&self, key: &str) -> Result<(), SecretError> {
            self.inner.delete(key)
        }

        fn describe(&self) -> &'static str {
            "limited (test)"
        }
    }

    fn limited() -> SecretStore {
        SecretStore {
            backend: Box::new(LimitedBackend {
                inner: MemoryBackend::default(),
            }),
            degraded: false,
        }
    }

    fn token(reference: &str) -> SecretRef {
        SecretRef::EnvironmentVariable {
            environment_id: "e1".into(),
            name: reference.into(),
        }
    }

    /// A JWT-shaped value comfortably past the platform limit.
    fn long_value(units: usize) -> String {
        "eyJhbGciOiJIUzI1NiJ9."
            .chars()
            .cycle()
            .take(units)
            .collect()
    }

    #[test]
    fn a_token_longer_than_the_platform_limit_is_stored_and_read_back() {
        // The failure this exists for: a real access token would not save at
        // all, and the error arrived after the value had already been captured
        // into the session — so it looked saved and was not.
        let store = limited();
        let value = long_value(5000);

        store.set(&token("access"), &value).unwrap();
        assert_eq!(store.get(&token("access")).unwrap().as_deref(), Some(value.as_str()));
    }

    #[test]
    fn a_value_that_fits_is_still_stored_whole() {
        // One entry per secret for the ordinary case: pieces are a cost paid
        // only by the values that need them.
        let store = limited();
        store.set(&token("short"), "s3cret").unwrap();

        assert_eq!(store.backend.get("env:e1:short").unwrap().as_deref(), Some("s3cret"));
        assert_eq!(store.backend.get("env:e1:short#0").unwrap(), None);
    }

    #[test]
    fn shortening_a_long_value_leaves_no_pieces_behind() {
        let store = limited();
        store.set(&token("access"), &long_value(5000)).unwrap();
        store.set(&token("access"), "now-short").unwrap();

        assert_eq!(store.get(&token("access")).unwrap().as_deref(), Some("now-short"));
        assert_eq!(
            store.backend.get("env:e1:access#0").unwrap(),
            None,
            "a piece nothing points at is a credential left in the vault"
        );
    }

    #[test]
    fn deleting_a_long_value_removes_every_piece() {
        let store = limited();
        store.set(&token("access"), &long_value(5000)).unwrap();
        store.delete(&token("access")).unwrap();

        assert_eq!(store.get(&token("access")).unwrap(), None);
        assert_eq!(store.backend.get("env:e1:access#0").unwrap(), None);
        assert_eq!(store.backend.get("env:e1:access#1").unwrap(), None);
    }

    #[test]
    fn a_piece_that_went_missing_reports_nothing_rather_than_half_a_token() {
        let store = limited();
        store.set(&token("access"), &long_value(5000)).unwrap();
        store.backend.delete("env:e1:access#1").unwrap();

        assert_eq!(store.get(&token("access")).unwrap(), None);
    }

    #[test]
    fn a_value_stored_before_splitting_existed_still_reads_back() {
        let store = limited();
        store.backend.set("env:e1:legacy", "written-by-an-older-build").unwrap();

        assert_eq!(
            store.get(&token("legacy")).unwrap().as_deref(),
            Some("written-by-an-older-build")
        );
    }

    #[test]
    fn a_value_that_looks_like_a_marker_survives_the_round_trip() {
        let store = limited();
        let value = format!("{CHUNK_MARKER}9");

        store.set(&token("odd"), &value).unwrap();
        assert_eq!(store.get(&token("odd")).unwrap().as_deref(), Some(value.as_str()));
    }

    #[test]
    fn splitting_never_cuts_a_character_in_half() {
        // Measured in UTF-16 units because that is what the platform counts,
        // but split on characters — an emoji is two units and one character.
        let value: String = "🔐é".chars().cycle().take(4000).collect();
        let joined: String = split_chunks(&value).concat();

        assert_eq!(joined, value);
        for chunk in split_chunks(&value) {
            assert!(chunk.encode_utf16().count() <= CHUNK_UNITS);
        }
    }
}
