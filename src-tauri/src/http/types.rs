use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyValue {
    pub key: String,
    /// For a file row this is the path on disk, never the contents.
    pub value: String,
    #[serde(default = "crate::http::types::enabled_by_default")]
    pub enabled: bool,
    /// `text` or `file`. Absent means text, which is what every row written
    /// before uploads existed is.
    #[serde(default)]
    pub kind: Option<String>,
}

impl KeyValue {
    pub fn is_file(&self) -> bool {
        self.kind.as_deref() == Some("file")
    }
}

pub(crate) fn enabled_by_default() -> bool {
    true
}

/// Wire format matches the TypeScript `BodyType` union exactly:
/// "none" | "json" | "text" | "form" | "urlencoded".
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BodyType {
    None,
    Json,
    Text,
    Form,
    UrlEncoded,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BodySpec {
    /// Named `type` on the wire to match the TypeScript `BodySpec`.
    #[serde(rename = "type")]
    pub body_type: BodyType,
    #[serde(default)]
    pub raw: Option<String>,
    #[serde(default)]
    pub form: Option<Vec<KeyValue>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestSpec {
    pub id: String,
    pub method: String,
    pub url: String,
    #[serde(default)]
    pub headers: Vec<KeyValue>,
    #[serde(default)]
    pub params: Vec<KeyValue>,
    pub body: BodySpec,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
    #[serde(default)]
    pub follow_redirects: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HeaderEntry {
    pub key: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ErrorInfo {
    pub kind: String,
    pub message: String,
    pub hint: Option<String>,
}

/// What kind of thing came back, decided once and used to pick a viewer.
///
/// This is about *presentation*, not correctness: the bytes are kept intact
/// either way. It only says whether showing them as text would be meaningful.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum BodyKind {
    /// Decodes cleanly as UTF-8 — JSON, HTML, XML, plain text.
    Text,
    Pdf,
    Image,
    /// Bytes with no viewer: an archive, a spreadsheet, an unknown type.
    Binary,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpResult {
    pub request_id: String,
    pub status: Option<u16>,
    pub status_text: Option<String>,
    pub http_version: Option<String>,
    pub headers: Vec<HeaderEntry>,
    /// The body as text.
    ///
    /// Empty for anything that is not [`BodyKind::Text`]: a binary body run
    /// through a lossy UTF-8 decode is neither readable nor recoverable, and
    /// sending the damaged version would invite it to be saved back out.
    /// Binary bodies are fetched with `response_bytes` instead.
    pub body: String,
    pub body_bytes: u64,
    pub truncated: bool,
    pub duration_ms: u64,
    pub content_type: Option<String>,
    pub final_url: String,
    pub error: Option<ErrorInfo>,
    /// Which viewer the response deserves.
    pub body_kind: BodyKind,
    /// The name the server suggested, from `Content-Disposition`.
    pub filename: Option<String>,
}
