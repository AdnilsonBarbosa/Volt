//! Keeping the bytes of recent binary responses.
//!
//! A PDF or an image cannot travel through the IPC boundary as a string, so it
//! stays here and the frontend asks for it by request id. That also means Save
//! As writes the bytes the server actually sent, rather than a re-encoded
//! approximation of them.
//!
//! Bounded on purpose. A response can be 50 MB, and a session can make
//! hundreds of requests; keeping them all would be a memory leak with a
//! friendly name. Only the most recent few survive.

use std::collections::VecDeque;
use std::sync::Mutex;

/// How many binary responses are kept.
///
/// Small: the viewer only ever shows the current response, and a couple of
/// spares cover switching between tabs.
const MAX_ENTRIES: usize = 4;

/// The most this will hold across all entries.
///
/// Reached before the count limit whenever the responses are large, which is
/// exactly when the count alone would not protect the machine.
const MAX_TOTAL_BYTES: usize = 120 * 1024 * 1024;

struct Entry {
    request_id: String,
    bytes: Vec<u8>,
}

/// A small, bounded store of response bodies, newest last.
pub struct BodyStore {
    entries: Mutex<VecDeque<Entry>>,
}

impl Default for BodyStore {
    fn default() -> Self {
        Self::new()
    }
}

impl BodyStore {
    pub fn new() -> Self {
        BodyStore {
            entries: Mutex::new(VecDeque::new()),
        }
    }

    /// Stores one body, evicting the oldest until both limits hold.
    pub fn remember(&self, request_id: &str, bytes: Vec<u8>) {
        let Ok(mut entries) = self.entries.lock() else {
            // A poisoned lock means another thread panicked mid-write. Losing
            // a preview is acceptable; taking the request down is not.
            return;
        };

        // Re-sending the same request replaces its previous body.
        entries.retain(|entry| entry.request_id != request_id);

        entries.push_back(Entry {
            request_id: request_id.to_string(),
            bytes,
        });

        while entries.len() > MAX_ENTRIES {
            entries.pop_front();
        }

        let mut total: usize = entries.iter().map(|entry| entry.bytes.len()).sum();
        while total > MAX_TOTAL_BYTES && entries.len() > 1 {
            if let Some(dropped) = entries.pop_front() {
                total -= dropped.bytes.len();
            }
        }
    }

    /// The bytes for one request, if they are still held.
    pub fn get(&self, request_id: &str) -> Option<Vec<u8>> {
        let entries = self.entries.lock().ok()?;
        entries
            .iter()
            .find(|entry| entry.request_id == request_id)
            .map(|entry| entry.bytes.clone())
    }

    /// Number of bodies held, for tests and diagnostics.
    pub fn len(&self) -> usize {
        self.entries.lock().map(|e| e.len()).unwrap_or(0)
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn returns_exactly_what_was_stored() {
        let store = BodyStore::new();
        let bytes = vec![0x00, 0xFF, 0x7F, 0x80, b'%', b'P', b'D', b'F'];
        store.remember("r1", bytes.clone());

        assert_eq!(store.get("r1"), Some(bytes));
    }

    #[test]
    fn knows_nothing_about_a_request_it_never_saw() {
        let store = BodyStore::new();
        assert_eq!(store.get("missing"), None);
    }

    #[test]
    fn resending_replaces_the_previous_body() {
        let store = BodyStore::new();
        store.remember("r1", vec![1, 2, 3]);
        store.remember("r1", vec![9]);

        assert_eq!(store.get("r1"), Some(vec![9]));
        assert_eq!(store.len(), 1, "the old body must not linger");
    }

    #[test]
    fn keeps_only_the_most_recent_few() {
        let store = BodyStore::new();
        for i in 0..(MAX_ENTRIES + 3) {
            store.remember(&format!("r{i}"), vec![i as u8]);
        }

        assert_eq!(store.len(), MAX_ENTRIES);
        assert_eq!(store.get("r0"), None, "the oldest must have been evicted");
        assert!(store.get(&format!("r{}", MAX_ENTRIES + 2)).is_some());
    }

    #[test]
    fn drops_older_bodies_to_stay_under_the_size_limit() {
        let store = BodyStore::new();
        let big = vec![0u8; MAX_TOTAL_BYTES / 2 + 1];

        store.remember("a", big.clone());
        store.remember("b", big.clone());
        store.remember("c", big);

        // Two of those would already exceed the cap, so only the newest is left.
        assert_eq!(store.len(), 1);
        assert!(store.get("c").is_some());
    }

    #[test]
    fn a_single_oversized_body_is_still_kept() {
        // Evicting it would leave the user looking at a response they cannot
        // preview or save, which is worse than holding it for a moment.
        let store = BodyStore::new();
        store.remember("only", vec![0u8; MAX_TOTAL_BYTES + 1]);
        assert_eq!(store.len(), 1);
    }
}
