use crate::http::types::*;
use futures_util::StreamExt;
use reqwest::redirect::Policy;
use std::collections::HashMap;
use std::error::Error;
use std::sync::Mutex;
use std::time::Instant;

const MAX_BODY_BYTES: usize = 50 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS: u64 = 30_000;

/// The largest file that may be attached to a form.
///
/// The file is read into memory to build the part, so this is a real ceiling
/// rather than a policy. Anything larger is refused with a clear message
/// instead of being allowed to exhaust the machine.
const MAX_UPLOAD_BYTES: u64 = 100 * 1024 * 1024;

#[derive(Default)]
pub struct CancelRegistry {
    cancels: Mutex<HashMap<String, tokio::sync::oneshot::Sender<()>>>,
}

impl CancelRegistry {
    pub fn register(&self, id: &str) -> tokio::sync::oneshot::Receiver<()> {
        let (tx, rx) = tokio::sync::oneshot::channel();
        self.cancels.lock().unwrap().insert(id.to_string(), tx);
        rx
    }

    pub fn cancel(&self, id: &str) -> bool {
        let removed = self.cancels.lock().unwrap().remove(id);
        if let Some(tx) = removed {
            let _ = tx.send(());
            true
        } else {
            false
        }
    }

    pub fn remove(&self, id: &str) {
        self.cancels.lock().unwrap().remove(id);
    }
}

/// The two clients a send may need, always built from the same settings.
///
/// They are replaced as a pair: a proxy that applied to one and not the other
/// would make "follow redirects" quietly change which network a request took.
struct Clients {
    follow: reqwest::Client,
    no_redirect: reqwest::Client,
}

pub struct Engine {
    /// Behind a lock because network settings can change while the app runs,
    /// and a proxy or a client certificate can only be applied by building a
    /// new client.
    clients: std::sync::RwLock<Clients>,
    /// Shared by both clients, so a session survives a redirect setting being
    /// toggled mid-session.
    pub cookies: std::sync::Arc<crate::http::cookies::Jar>,
    pub cancels: CancelRegistry,
    /// Bytes of recent binary responses, for the preview and for Save As.
    pub bodies: crate::http::bodies::BodyStore,
}

fn collect_error_chain(err: &(dyn Error + 'static)) -> Vec<String> {
    let mut chain = Vec::new();
    let mut current: &dyn Error = err;
    chain.push(err.to_string());
    while let Some(source) = current.source() {
        chain.push(source.to_string());
        current = source;
    }
    chain
}

/// Merge enabled params into the URL query string.
///
/// The merge is idempotent: setting a key that already holds the same value
/// leaves the URL untouched, so it is safe for the UI to keep the URL and the
/// params table in sync and still send both.
pub fn apply_params(url: &mut reqwest::Url, params: &[KeyValue]) {
    let enabled: Vec<&KeyValue> = params
        .iter()
        .filter(|p| p.enabled && !p.key.trim().is_empty())
        .collect();
    if enabled.is_empty() {
        return;
    }

    // Keep any existing pairs that the params table does not own, preserving order.
    let owned: Vec<String> = enabled.iter().map(|p| p.key.trim().to_string()).collect();
    let existing: Vec<(String, String)> = url
        .query_pairs()
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .filter(|(k, _)| !owned.contains(k))
        .collect();

    let mut serializer = url.query_pairs_mut();
    serializer.clear();
    for (k, v) in &existing {
        serializer.append_pair(k, v);
    }
    for p in enabled {
        serializer.append_pair(p.key.trim(), &p.value);
    }
    serializer.finish();
    drop(serializer);

    // An empty serializer leaves a trailing "?"; normalise it away.
    if url.query() == Some("") {
        url.set_query(None);
    }
}

fn tls_error(chain_lower: &str) -> Option<ErrorInfo> {
    let is_tls = chain_lower.contains("certificate")
        || chain_lower.contains("tls")
        || chain_lower.contains("handshake")
        || chain_lower.contains("unknownissuer")
        || chain_lower.contains("self-signed");
    if !is_tls {
        return None;
    }
    let message = if chain_lower.contains("expired") {
        "The server's TLS certificate has expired."
    } else if chain_lower.contains("unknownissuer") || chain_lower.contains("self-signed") {
        "The server's TLS certificate is not trusted."
    } else if chain_lower.contains("notvalidforname") || chain_lower.contains("hostname") {
        "The server's TLS certificate does not match the host name."
    } else {
        "The TLS connection could not be established."
    };
    Some(ErrorInfo {
        kind: "tls".into(),
        message: message.into(),
        hint: Some(
            "Check the certificate of the server. Self-signed certificates must be installed in the system trust store."
                .into(),
        ),
    })
}

fn friendly_connect_error(err: &reqwest::Error) -> ErrorInfo {
    // The raw chain can embed the full URL — including a resolved credential in
    // a query string — so it never leaves a developer build.
    if cfg!(debug_assertions) {
        crate::log_debug!("http", "reqwest error chain: {}", collect_error_chain(err).join(" | "));
    }

    if err.is_timeout() {
        return ErrorInfo {
            kind: "timeout".into(),
            message: "Request timed out.".into(),
            hint: Some(
                "The server did not respond within the configured timeout. Check if the server is slow, the URL is reachable, or increase the timeout.".into(),
            ),
        };
    }
    if err.is_redirect() {
        return ErrorInfo {
            kind: "redirect".into(),
            message: "Too many redirects or invalid redirect.".into(),
            hint: Some("Check the redirect configuration of the endpoint or disable following redirects.".into()),
        };
    }
    let joined = collect_error_chain(err).join(" | ").to_lowercase();

    // An unsupported scheme is a user mistake, not a network failure. Detect it
    // before anything else so it is never reported as a DNS problem.
    if joined.contains("scheme is not http") || joined.contains("unsupported scheme") {
        return ErrorInfo {
            kind: "unsupported_scheme".into(),
            message: "Only http:// and https:// URLs are supported.".into(),
            hint: Some("Change the URL scheme to http or https.".into()),
        };
    }

    if err.is_connect() {
        if let Some(tls) = tls_error(&joined) {
            return tls;
        }
        if joined.contains("refused") {
            return ErrorInfo {
                kind: "connection_refused".into(),
                message: "Connection refused.".into(),
                hint: Some("The server is not running, the port is wrong, or a firewall is blocking the connection.".into()),
            };
        }
        if joined.contains("dns")
            || joined.contains("failed to lookup")
            || joined.contains("resolve")
            || joined.contains("name or service not known")
            || joined.contains("no such host")
        {
            return ErrorInfo {
                kind: "dns".into(),
                message: "Unable to resolve the host name.".into(),
                hint: Some("Check if the URL is correct and DNS resolution works for this host.".into()),
            };
        }
        if joined.contains("timed out") || joined.contains("connect timeout") {
            return ErrorInfo {
                kind: "connection_timeout".into(),
                message: "Connection timed out.".into(),
                hint: Some("The server did not accept the connection in time. Check the address and any firewall rules.".into()),
            };
        }
        return ErrorInfo {
            kind: "connection".into(),
            message: "Unable to connect to the server.".into(),
            hint: Some("Check the server address, the port and any firewall rules.".into()),
        };
    }
    if err.is_request() {
        if let Some(tls) = tls_error(&joined) {
            return tls;
        }
        return ErrorInfo {
            kind: "request".into(),
            message: "The request could not be sent.".into(),
            hint: Some("Check the URL, the headers and the body of the request.".into()),
        };
    }
    if err.is_builder() {
        return ErrorInfo {
            kind: "invalid_url".into(),
            message: "Invalid URL.".into(),
            hint: Some("Make sure the URL is complete and well formed (for example https://api.example.com/users).".into()),
        };
    }
    if err.is_body() {
        return ErrorInfo {
            kind: "body".into(),
            message: "Failed to read the response body.".into(),
            hint: None,
        };
    }
    ErrorInfo {
        kind: "unknown".into(),
        message: err.to_string(),
        hint: None,
    }
}

/// Guesses a content type from the file extension.
///
/// Only the handful an API client actually meets. Anything unrecognised is
/// sent as `application/octet-stream`, which every server understands.
fn content_type_for(path: &std::path::Path) -> &'static str {
    let extension = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();

    match extension.as_str() {
        "json" => "application/json",
        "xml" => "application/xml",
        "txt" | "log" | "md" => "text/plain",
        "csv" => "text/csv",
        "html" | "htm" => "text/html",
        "pdf" => "application/pdf",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "zip" => "application/zip",
        "gz" => "application/gzip",
        "mp4" => "video/mp4",
        "mp3" => "audio/mpeg",
        _ => "application/octet-stream",
    }
}

/// Builds one multipart part from a file on disk.
///
/// The read happens on the blocking pool: a large file would otherwise stall
/// the async runtime, and with it every other request in flight.
///
/// The contents are never logged, never stored and never echoed back — only
/// the path and the size ever leave this function.
async fn file_part(path: &str) -> Result<reqwest::multipart::Part, ErrorInfo> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err(ErrorInfo {
            kind: "file_missing".into(),
            message: "A file field has no file chosen.".into(),
            hint: Some("Pick a file for it, or remove the row.".into()),
        });
    }

    let owned = trimmed.to_string();
    let read = tokio::task::spawn_blocking(move || {
        let path = std::path::PathBuf::from(&owned);

        let metadata = std::fs::metadata(&path)?;
        if !metadata.is_file() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "not a file",
            ));
        }
        if metadata.len() > MAX_UPLOAD_BYTES {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "too large",
            ));
        }

        let bytes = std::fs::read(&path)?;
        Ok((bytes, path))
    })
    .await;

    let (bytes, path) = match read {
        Ok(Ok(value)) => value,
        Ok(Err(e)) => return Err(file_error(trimmed, &e)),
        // The blocking task panicked, which is a bug rather than a bad file.
        Err(_) => {
            return Err(ErrorInfo {
                kind: "file_unreadable".into(),
                message: format!("The file could not be read: {trimmed}"),
                hint: None,
            })
        }
    };

    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file")
        .to_string();
    let mime = content_type_for(&path);

    reqwest::multipart::Part::bytes(bytes)
        .file_name(name)
        .mime_str(mime)
        .map_err(|_| ErrorInfo {
            kind: "file_unreadable".into(),
            message: format!("The file type could not be determined: {trimmed}"),
            hint: None,
        })
}

/// Turns a filesystem failure into something a person can act on.
fn file_error(path: &str, error: &std::io::Error) -> ErrorInfo {
    match error.kind() {
        std::io::ErrorKind::NotFound => ErrorInfo {
            kind: "file_not_found".into(),
            message: format!("File not found: {path}"),
            hint: Some("It may have been moved, renamed or deleted since it was chosen.".into()),
        },
        std::io::ErrorKind::PermissionDenied => ErrorInfo {
            kind: "file_unreadable".into(),
            message: format!("No permission to read: {path}"),
            hint: Some("Check the file's permissions, or choose another file.".into()),
        },
        std::io::ErrorKind::InvalidData => ErrorInfo {
            kind: "file_too_large".into(),
            message: format!(
                "That file is larger than {} MB: {path}",
                MAX_UPLOAD_BYTES / 1024 / 1024
            ),
            hint: Some("Volt reads the file into memory to send it.".into()),
        },
        std::io::ErrorKind::InvalidInput => ErrorInfo {
            kind: "file_unreadable".into(),
            message: format!("That is a folder, not a file: {path}"),
            hint: None,
        },
        _ => ErrorInfo {
            kind: "file_unreadable".into(),
            message: format!("The file could not be read: {path}"),
            hint: Some(error.to_string()),
        },
    }
}

fn error_result(spec: &RequestSpec, error: ErrorInfo) -> HttpResult {
    HttpResult {
        request_id: spec.id.clone(),
        status: None,
        status_text: None,
        http_version: None,
        headers: vec![],
        body: String::new(),
        body_bytes: 0,
        truncated: false,
        duration_ms: 0,
        content_type: None,
        final_url: spec.url.clone(),
        error: Some(error),
        // Nothing came back, so there is nothing to view and nothing to name.
        body_kind: BodyKind::Text,
        filename: None,
    }
}

fn canceled_result(spec: &RequestSpec) -> HttpResult {
    error_result(
        spec,
        ErrorInfo {
            kind: "canceled".into(),
            message: "Request was canceled.".into(),
            hint: None,
        },
    )
}

/// Builds one client from the network settings.
fn build_client(
    config: &crate::http::network::NetworkConfig,
    cookies: std::sync::Arc<crate::http::cookies::Jar>,
    follow_redirects: bool,
) -> Result<reqwest::Client, String> {
    let mut builder = reqwest::Client::builder()
        .gzip(true)
        .brotli(true)
        .cookie_provider(cookies)
        .http2_adaptive_window(true)
        .user_agent(concat!("Volt/", env!("CARGO_PKG_VERSION")));

    if !follow_redirects {
        builder = builder.redirect(Policy::none());
    }

    crate::http::network::apply(builder, config)?
        .build()
        .map_err(|e| format!("The HTTP client could not be built: {e}"))
}

impl Engine {
    pub fn new() -> Self {
        // The default configuration touches nothing the platform would refuse,
        // so a failure here is a broken build rather than a bad setting.
        Self::with_config(&crate::http::network::NetworkConfig::default())
            .expect("failed to build http client")
    }

    pub fn with_config(config: &crate::http::network::NetworkConfig) -> Result<Self, String> {
        let cookies = std::sync::Arc::new(crate::http::cookies::Jar::new());
        Ok(Engine {
            clients: std::sync::RwLock::new(Clients {
                follow: build_client(config, cookies.clone(), true)?,
                no_redirect: build_client(config, cookies.clone(), false)?,
            }),
            cookies,
            cancels: CancelRegistry::default(),
            bodies: crate::http::bodies::BodyStore::new(),
        })
    }

    /// Applies new network settings.
    ///
    /// Both clients are built before either is installed, so a certificate
    /// path that turns out to be wrong leaves the previous settings running
    /// rather than an engine with no client at all.
    pub fn configure(&self, config: &crate::http::network::NetworkConfig) -> Result<(), String> {
        let next = Clients {
            follow: build_client(config, self.cookies.clone(), true)?,
            no_redirect: build_client(config, self.cookies.clone(), false)?,
        };

        match self.clients.write() {
            Ok(mut clients) => {
                *clients = next;
                Ok(())
            }
            Err(_) => Err("The HTTP client is in an unusable state; restart Volt.".into()),
        }
    }

    /// The client for one request. Cloning is cheap — a `reqwest::Client` is a
    /// handle — and it keeps the lock from being held across the network call.
    fn client_for(&self, follow_redirects: bool) -> reqwest::Client {
        let clients = match self.clients.read() {
            Ok(clients) => clients,
            Err(poisoned) => poisoned.into_inner(),
        };
        if follow_redirects {
            clients.follow.clone()
        } else {
            clients.no_redirect.clone()
        }
    }

    pub fn cancel(&self, id: &str) -> bool {
        self.cancels.cancel(id)
    }

    pub async fn execute(&self, spec: RequestSpec) -> HttpResult {
        self.execute_scrubbed(spec, &[]).await
    }

    /// Executes a request, masking `secret_values` anywhere they would be
    /// logged.
    ///
    /// The URL is already redacted before logging, but a resolved credential
    /// can also appear in a path segment or an error message, which the
    /// header-name-based rules cannot catch. This is the backstop.
    pub async fn execute_scrubbed(
        &self,
        spec: RequestSpec,
        secret_values: &[String],
    ) -> HttpResult {
        let start = Instant::now();
        let safe_url = |url: &str| {
            crate::variables::scrub_secrets(&crate::logging::redact_url(url), secret_values)
        };

        crate::log_debug!(
            "http",
            "{} {} (headers: {})",
            spec.method,
            safe_url(&spec.url),
            spec.headers
                .iter()
                .filter(|h| h.enabled && !h.key.trim().is_empty())
                .map(|h| {
                    let value = crate::logging::redact_header(&h.key, &h.value);
                    format!("{}={}", h.key, crate::variables::scrub_secrets(&value, secret_values))
                })
                .collect::<Vec<_>>()
                .join(", ")
        );

        let mut result = self.run(spec.clone()).await;
        self.cancels.remove(&spec.id);
        result.duration_ms = start.elapsed().as_millis() as u64;

        match (&result.error, result.status) {
            (Some(err), _) => crate::log_warn!(
                "http",
                "{} {} failed after {} ms: [{}] {}",
                spec.method,
                safe_url(&spec.url),
                result.duration_ms,
                err.kind,
                crate::variables::scrub_secrets(&err.message, secret_values)
            ),
            (None, Some(status)) => crate::log_info!(
                "http",
                "{} {} -> {} in {} ms ({} bytes)",
                spec.method,
                safe_url(&spec.url),
                status,
                result.duration_ms,
                result.body_bytes
            ),
            _ => {}
        }

        // A server that echoes the credential back — a validation error naming
        // the header, a debug endpoint reflecting the request — would otherwise
        // put it on screen in plain text, where it reaches a screen share, a
        // screenshot, or a bug report pasted into a ticket.
        //
        // Text only: a binary body is not decoded here, so there is nothing to
        // rewrite and nothing that could be corrupted. `body_bytes` keeps the
        // true size from the wire.
        if !secret_values.is_empty() && !result.body.is_empty() {
            result.body = crate::variables::scrub_secrets(&result.body, secret_values);
        }

        result
    }

    /// Builds one `reqwest::Request` from the spec.
    ///
    /// Split out of `run` because Digest needs the very same request built
    /// twice: once to draw the challenge out of the server, once carrying the
    /// answer. `authorization` is that answer, and nothing else ever sets it —
    /// every other scheme has already put its header into `spec.headers`.
    async fn build_request(
        &self,
        spec: &RequestSpec,
        client: &reqwest::Client,
        url: &reqwest::Url,
        method: &reqwest::Method,
        authorization: Option<&str>,
    ) -> Result<reqwest::Request, ErrorInfo> {
        let mut has_content_type = false;
        let mut has_accept = false;

        let mut builder = client
            .request(method.clone(), url.clone())
            .timeout(std::time::Duration::from_millis(
                spec.timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS),
            ));

        for kv in &spec.headers {
            if !kv.enabled || kv.key.trim().is_empty() {
                continue;
            }
            let k = kv.key.trim();
            builder = builder.header(k, &kv.value);
            if k.eq_ignore_ascii_case("content-type") {
                has_content_type = true;
            }
            if k.eq_ignore_ascii_case("accept") {
                has_accept = true;
            }
        }

        if let Some(value) = authorization {
            builder = builder.header("authorization", value);
        }

        match &spec.body.body_type {
            BodyType::None => {}
            BodyType::Json => {
                let raw = spec.body.raw.clone().unwrap_or_default();
                if !has_content_type {
                    builder = builder.header("content-type", "application/json");
                }
                if !has_accept {
                    builder = builder.header("accept", "application/json");
                }
                builder = builder.body(raw);
            }
            BodyType::GraphQl => {
                let query = spec.body.raw.clone().unwrap_or_default();
                let variables = spec.body.graphql_variables.clone().unwrap_or_default();

                // Refused here rather than on the wire: a server answering a
                // malformed document says "syntax error" and nothing about
                // which of the two panes was wrong.
                let payload = crate::http::graphql::payload(&query, &variables)?;

                if !has_content_type {
                    builder = builder.header("content-type", "application/json");
                }
                if !has_accept {
                    builder = builder.header("accept", "application/json");
                }
                builder = builder.body(payload);
            }
            BodyType::Text => {
                let raw = spec.body.raw.clone().unwrap_or_default();
                if !has_content_type {
                    builder = builder.header("content-type", "text/plain");
                }
                builder = builder.body(raw);
            }
            BodyType::Form => {
                let entries = spec.body.form.clone().unwrap_or_default();
                let mut form = reqwest::multipart::Form::new();

                for kv in entries.iter().filter(|k| k.enabled && !k.key.trim().is_empty()) {
                    if kv.is_file() {
                        // A missing attachment must not be sent as an empty
                        // field: the server would accept a silently broken
                        // upload and the user would never know.
                        form = form.part(kv.key.clone(), file_part(&kv.value).await?);
                    } else {
                        form = form.text(kv.key.clone(), kv.value.clone());
                    }
                }

                builder = builder.multipart(form);
            }
            BodyType::UrlEncoded => {
                let entries = spec.body.form.clone().unwrap_or_default();
                let mut pairs: Vec<(String, String)> = Vec::new();
                for kv in entries.iter().filter(|k| k.enabled && !k.key.trim().is_empty()) {
                    pairs.push((kv.key.clone(), kv.value.clone()));
                }
                if !has_content_type {
                    builder = builder.header(
                        "content-type",
                        "application/x-www-form-urlencoded",
                    );
                }
                builder = builder.form(&pairs);
            }
        }

        builder.build().map_err(|e| friendly_connect_error(&e))
    }

    /// Answers a `401` with a Digest response, when the server offered one.
    ///
    /// `Ok(None)` means the challenge was not Digest at all, in which case the
    /// `401` is the real answer and is returned to the user untouched.
    fn answer_digest(
        response: &reqwest::Response,
        url: &reqwest::Url,
        method: &reqwest::Method,
        credentials: &crate::http::types::DigestCredentials,
    ) -> Result<Option<String>, ErrorInfo> {
        use crate::http::digest::{self, DigestError};

        // A server may send one header per scheme, so every one is tried
        // before concluding that none of them was Digest.
        let mut outcome = Err(DigestError::NotDigest);
        for value in response.headers().get_all(http::header::WWW_AUTHENTICATE) {
            let Ok(text) = value.to_str() else { continue };
            outcome = digest::parse_challenge(text);
            if outcome.is_ok() {
                break;
            }
        }

        let challenge = match outcome {
            Ok(challenge) => challenge,
            // Not a Digest server: hand the 401 back rather than inventing an
            // error message about a scheme it never offered.
            Err(DigestError::NotDigest) => return Ok(None),
            Err(error) => {
                return Err(ErrorInfo {
                    kind: "digest".into(),
                    message: error.message(),
                    hint: Some("Use Basic auth, or a token, against this server.".into()),
                })
            }
        };

        // What the server hashes is the request target from the request line,
        // not the whole URL.
        let target = match url.query() {
            Some(query) => format!("{}?{}", url.path(), query),
            None => url.path().to_string(),
        };

        // A fresh client nonce per attempt. The counter stays at 1 because the
        // challenge is answered once and never replayed.
        let cnonce = uuid::Uuid::new_v4().simple().to_string();

        Ok(Some(digest::authorization(
            &challenge,
            &credentials.username,
            &credentials.password,
            method.as_str(),
            &target,
            &cnonce,
            1,
        )))
    }

    async fn run(&self, spec: RequestSpec) -> HttpResult {
        let mut url = match reqwest::Url::parse(&spec.url) {
            Ok(u) => u,
            Err(_) => {
                return error_result(
                    &spec,
                    ErrorInfo {
                        kind: "invalid_url".into(),
                        message: "Invalid URL.".into(),
                        hint: Some("Make sure the URL is complete and well formed.".into()),
                    },
                );
            }
        };

        if !matches!(url.scheme(), "http" | "https") {
            return error_result(
                &spec,
                ErrorInfo {
                    kind: "unsupported_scheme".into(),
                    message: "Only http:// and https:// URLs are supported.".into(),
                    hint: Some("Change the URL scheme to http or https.".into()),
                },
            );
        }

        apply_params(&mut url, &spec.params);

        let method = match reqwest::Method::from_bytes(spec.method.as_bytes()) {
            Ok(m) => m,
            Err(_) => {
                return error_result(
                    &spec,
                    ErrorInfo {
                        kind: "invalid_method".into(),
                        message: format!("Unsupported HTTP method: {}", spec.method),
                        hint: None,
                    },
                );
            }
        };

        let follow = spec.follow_redirects.unwrap_or(true);
        let client = &self.client_for(follow);

        let request = match self.build_request(&spec, client, &url, &method, None).await {
            Ok(request) => request,
            Err(error) => return error_result(&spec, error),
        };

        // Race the request against a cancellation channel so Cancel works from
        // the UI. Registered once and reused, because Digest may send twice.
        let cancel_rx = self.cancels.register(&spec.id);
        let mut cancel_rx = std::pin::pin!(cancel_rx);

        let mut response = tokio::select! {
            biased;
            _ = &mut cancel_rx => return canceled_result(&spec),
            res = self.client_execute(client, request) => match res {
                Ok(r) => r,
                Err(e) => {
                    return error_result(&spec, friendly_connect_error(&e));
                }
            },
        };

        // Digest is challenge-response: the first 401 is not a failure, it is
        // the server telling us how to authenticate. Exactly one retry, so a
        // server that answers every attempt with a fresh nonce cannot make
        // this loop.
        if response.status() == reqwest::StatusCode::UNAUTHORIZED {
            if let Some(credentials) = &spec.digest {
                match Self::answer_digest(&response, &url, &method, credentials) {
                    Ok(Some(header)) => {
                        let retry = match self
                            .build_request(&spec, client, &url, &method, Some(&header))
                            .await
                        {
                            Ok(request) => request,
                            Err(error) => return error_result(&spec, error),
                        };

                        response = tokio::select! {
                            biased;
                            _ = &mut cancel_rx => return canceled_result(&spec),
                            res = self.client_execute(client, retry) => match res {
                                Ok(r) => r,
                                Err(e) => return error_result(&spec, friendly_connect_error(&e)),
                            },
                        };
                    }
                    // The server offered no Digest challenge, so its 401 is the
                    // real answer and belongs on screen unaltered.
                    Ok(None) => {}
                    Err(error) => return error_result(&spec, error),
                }
            }
        }

        let status = response.status();
        let status_text = status.canonical_reason().unwrap_or("").to_string();
        let http_version = format!("{:?}", response.version());
        let content_type = response
            .headers()
            .get(http::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(|s| s.to_string());
        let final_url = response.url().to_string();

        let mut resp_headers: Vec<HeaderEntry> = Vec::new();
        for (k, v) in response.headers() {
            if let Ok(val) = v.to_str() {
                resp_headers.push(HeaderEntry {
                    key: k.to_string(),
                    value: val.to_string(),
                });
            }
        }

        // Stream the body incrementally, with a size cap to keep memory sane.
        let mut bytes: Vec<u8> = Vec::new();
        let mut truncated = false;
        let mut stream = response.bytes_stream();
        while let Some(chunk) = stream.next().await {
            match chunk {
                Ok(c) => {
                    if bytes.len() + c.len() > MAX_BODY_BYTES {
                        truncated = true;
                        break;
                    }
                    bytes.extend_from_slice(&c);
                }
                Err(_e) => {
                    break;
                }
            }
        }

        let body_kind = crate::http::body::classify(&bytes, content_type.as_deref());

        // Only text is decoded. Running a PDF through a lossy UTF-8 decode
        // replaces every unmapped byte with U+FFFD, and the result can never be
        // turned back into the file the server sent — so binary bodies travel
        // as bytes and are fetched separately by whichever viewer wants them.
        let body = match body_kind {
            BodyKind::Text => String::from_utf8_lossy(&bytes).to_string(),
            _ => String::new(),
        };

        let filename = crate::http::body::filename_from_disposition(
            resp_headers
                .iter()
                .find(|h| h.key.eq_ignore_ascii_case("content-disposition"))
                .map(|h| h.value.as_str()),
        );

        // The bytes outlive the response so the viewer and Save As can reach
        // them; the store keeps only the most recent few.
        if body_kind != BodyKind::Text && !bytes.is_empty() {
            self.bodies.remember(&spec.id, bytes.clone());
        }

        HttpResult {
            request_id: spec.id.clone(),
            status: Some(status.as_u16()),
            status_text: Some(status_text),
            http_version: Some(http_version),
            headers: resp_headers,
            body,
            body_bytes: bytes.len() as u64,
            truncated,
            duration_ms: 0,
            content_type,
            final_url,
            error: None,
            body_kind,
            filename,
        }
    }

    async fn client_execute(
        &self,
        client: &reqwest::Client,
        req: reqwest::Request,
    ) -> Result<reqwest::Response, reqwest::Error> {
        client.execute(req).await
    }
}
