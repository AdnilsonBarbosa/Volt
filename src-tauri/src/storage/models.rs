//! Persistence entities.
//!
//! These mirror the TypeScript models one-for-one (camelCase on the wire) and
//! are deliberately separate from `http::types`: the HTTP layer describes what
//! goes on the network, this layer describes what is stored. A request keeps
//! row ids and descriptions that the network never sees.

use serde::{Deserialize, Serialize};
use std::time::{SystemTime, UNIX_EPOCH};

pub fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

/// A key/value row exactly as the editor holds it, so opening a saved request
/// restores the table including disabled rows and descriptions.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StoredKeyValue {
    pub id: String,
    pub key: String,
    /// For a file row this is the path on disk. The contents are read at send
    /// time and never stored.
    pub value: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub enabled: bool,
    /// `text` or `file`; absent means text.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StoredBody {
    #[serde(rename = "type")]
    pub body_type: String,
    /// The JSON or text body, and — for a GraphQL body — the query document.
    #[serde(default)]
    pub raw: String,
    #[serde(default)]
    pub form: Vec<StoredKeyValue>,
    /// The GraphQL variables document. Empty for every other body type, and
    /// for anything stored before GraphQL existed.
    #[serde(default)]
    pub graphql_variables: String,
}

impl Default for StoredBody {
    fn default() -> Self {
        StoredBody {
            body_type: "none".into(),
            raw: String::new(),
            form: Vec::new(),
            graphql_variables: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RequestSettings {
    pub timeout_ms: u64,
    pub follow_redirects: bool,
}

impl Default for RequestSettings {
    fn default() -> Self {
        RequestSettings {
            timeout_ms: 30_000,
            follow_redirects: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    pub id: String,
    pub name: String,
    pub sort_order: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Collection {
    pub id: String,
    pub workspace_id: String,
    pub name: String,
    pub description: String,
    pub sort_order: i64,
    pub created_at: i64,
    pub updated_at: i64,
    /// The environment this collection works against, selected automatically
    /// when one of its requests is opened. `None` means it follows whatever is
    /// already active.
    #[serde(default)]
    pub environment_id: Option<String>,
    /// Authorization every request in the collection can inherit, so one token
    /// is entered once instead of on each request. Literal credentials are
    /// blank here — the real values live in the OS vault.
    #[serde(default)]
    pub auth: crate::auth::AuthConfig,
    /// Where this collection is written out as a folder of files, and the
    /// directory git operates on. Empty when it is not linked to one.
    #[serde(default)]
    pub folder_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    pub id: String,
    pub collection_id: String,
    pub parent_folder_id: Option<String>,
    pub name: String,
    pub sort_order: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Environment {
    pub id: String,
    pub workspace_id: String,
    pub name: String,
    pub sort_order: i64,
    pub created_at: i64,
    pub updated_at: i64,
    pub variables: Vec<EnvironmentVariable>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvironmentVariable {
    pub id: String,
    pub name: String,
    /// Empty for secrets read out of storage — the real value lives in the OS
    /// vault and is never sent to the frontend.
    #[serde(default)]
    pub value: String,
    #[serde(default)]
    pub secret: bool,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub sort_order: i64,
    /// Set by the UI when the user actually typed a new secret value. Without
    /// it, saving an environment would overwrite every secret with the mask.
    #[serde(default, skip_serializing)]
    pub secret_dirty: bool,
}

fn default_true() -> bool {
    true
}

/// One assertion, exactly as the editor holds it.
///
/// Rust stores and returns these; the evaluation itself happens in the
/// frontend, where the response body already is. Keeping the shape typed here
/// means a malformed payload is rejected at the boundary rather than being
/// written back as whatever JSON arrived.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StoredAssertion {
    pub id: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    pub source: String,
    #[serde(default)]
    pub path: String,
    pub operator: String,
    #[serde(default)]
    pub expected: String,
}

/// A rule that copies part of a response into a variable.
///
/// Only the rule lives here. The captured value stays in memory in the running
/// app — writing a token into the database in plain text is what the OS
/// credential store exists to prevent.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StoredCapture {
    pub id: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    pub source: String,
    #[serde(default)]
    pub path: String,
    pub variable: String,
    #[serde(default)]
    pub secret: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct StoredTests {
    #[serde(default)]
    pub assertions: Vec<StoredAssertion>,
    #[serde(default)]
    pub captures: Vec<StoredCapture>,
    /// Where the captured values are written: an environment id, or empty for
    /// session-only.
    ///
    /// It has to be stored with the rules. Without it the choice survived only
    /// until the request was reopened, and a capture the user had pointed at an
    /// environment quietly went back to memory-only — the value never reached
    /// the variable, and nothing said so.
    #[serde(default)]
    pub capture_target: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedRequest {
    pub id: String,
    pub collection_id: String,
    pub folder_id: Option<String>,
    pub name: String,
    pub method: String,
    pub url: String,
    pub params: Vec<StoredKeyValue>,
    pub headers: Vec<StoredKeyValue>,
    pub body: StoredBody,
    pub settings: RequestSettings,
    #[serde(default)]
    pub auth: crate::auth::AuthConfig,
    #[serde(default)]
    pub tests: StoredTests,
    pub sort_order: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

/// What the UI sends when creating or updating a request. Ids, ordering and
/// timestamps are owned by the storage layer, never by the caller.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestInput {
    pub collection_id: String,
    #[serde(default)]
    pub folder_id: Option<String>,
    pub name: String,
    pub method: String,
    pub url: String,
    #[serde(default)]
    pub params: Vec<StoredKeyValue>,
    #[serde(default)]
    pub headers: Vec<StoredKeyValue>,
    #[serde(default)]
    pub body: StoredBody,
    #[serde(default)]
    pub settings: RequestSettings,
    #[serde(default)]
    pub auth: crate::auth::AuthConfig,
    #[serde(default)]
    pub tests: StoredTests,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub id: String,
    pub workspace_id: String,
    pub method: String,
    pub url: String,
    pub status: Option<i64>,
    pub duration_ms: i64,
    pub response_size: i64,
    pub error_kind: Option<String>,
    pub executed_at: i64,
    /// Enough of the request to reopen it in the editor. Credentials are
    /// stripped before this is written — see `history::sanitize`.
    pub snapshot: HistorySnapshot,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HistorySnapshot {
    pub method: String,
    pub url: String,
    #[serde(default)]
    pub params: Vec<StoredKeyValue>,
    #[serde(default)]
    pub headers: Vec<StoredKeyValue>,
    #[serde(default)]
    pub body: StoredBody,
    #[serde(default)]
    pub settings: RequestSettings,
    /// True when at least one header value was withheld for security.
    #[serde(default)]
    pub redacted: bool,
}

/// What the UI sends after running a request.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryInput {
    pub workspace_id: String,
    pub method: String,
    pub url: String,
    pub status: Option<i64>,
    pub duration_ms: i64,
    pub response_size: i64,
    #[serde(default)]
    pub error_kind: Option<String>,
    pub snapshot: HistorySnapshot,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryQuery {
    #[serde(default)]
    pub workspace_id: Option<String>,
    /// Free text matched against the URL.
    #[serde(default)]
    pub search: Option<String>,
    #[serde(default)]
    pub method: Option<String>,
    /// 2 matches 2xx, 4 matches 4xx, and so on.
    #[serde(default)]
    pub status_class: Option<i64>,
    #[serde(default)]
    pub limit: Option<i64>,
    #[serde(default)]
    pub offset: Option<i64>,
}

/// The whole tree for one workspace, fetched in a single round trip.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceTree {
    pub collections: Vec<Collection>,
    pub folders: Vec<Folder>,
    pub requests: Vec<RequestSummary>,
}

/// Tree rows omit the payload: a sidebar with thousands of requests should not
/// drag every body and header table into memory.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestSummary {
    pub id: String,
    pub collection_id: String,
    pub folder_id: Option<String>,
    pub name: String,
    pub method: String,
    pub url: String,
    pub sort_order: i64,
}
