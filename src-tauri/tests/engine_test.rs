//! HTTP engine tests.
//!
//! Everything here runs against a local TCP server, so the suite is
//! deterministic and needs no internet access. Tests that require real
//! network are in `network_test.rs` and are marked `#[ignore]`.

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use volt_lib::http::engine::{apply_params, Engine};
use volt_lib::http::types::{BodySpec, BodyType, KeyValue, RequestSpec};

// ---------------------------------------------------------------------------
// Local echo server: reflects method, path and every request header as JSON.
// ---------------------------------------------------------------------------

fn build_echo_response(raw_request: &str) -> Vec<u8> {
    let (head, body) = match raw_request.find("\r\n\r\n") {
        Some(i) => (&raw_request[..i], &raw_request[i + 4..]),
        None => (raw_request, ""),
    };

    let mut lines = head.lines();
    let request_line = lines.next().unwrap_or_default();
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or_default().to_string();
    let path = parts.next().unwrap_or_default().to_string();

    let mut headers = serde_json::Map::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(
                k.trim().to_ascii_lowercase(),
                serde_json::Value::String(v.trim().to_string()),
            );
        }
    }

    // A redirect target lets us exercise the redirect policy.
    if path.starts_with("/redirect") {
        return b"HTTP/1.1 302 Found\r\nLocation: /final\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            .to_vec();
    }

    let payload = serde_json::json!({
        "method": method,
        "path": path,
        "headers": headers,
        "body": body,
    })
    .to_string();

    format!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nX-Test-Header: volt-ok\r\nConnection: close\r\n\r\n{}",
        payload.len(),
        payload
    )
    .into_bytes()
}

/// Spawns an echo server on an ephemeral port and returns its `host:port`.
async fn echo_server(delay_ms: u64) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        loop {
            let Ok((mut sock, _)) = listener.accept().await else {
                break;
            };
            tokio::spawn(async move {
                if delay_ms > 0 {
                    tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
                }
                let mut buf = vec![0u8; 65536];
                let Ok(n) = sock.read(&mut buf).await else {
                    return;
                };
                let request = String::from_utf8_lossy(&buf[..n]).to_string();
                let _ = sock.write_all(&build_echo_response(&request)).await;
                let _ = sock.shutdown().await;
            });
        }
    });
    addr.to_string()
}

fn spec(method: &str, url: &str) -> RequestSpec {
    RequestSpec {
        id: "test-1".into(),
        method: method.into(),
        url: url.into(),
        headers: vec![],
        params: vec![],
        body: BodySpec {
            body_type: BodyType::None,
            raw: None,
            form: None,
        },
        timeout_ms: Some(10_000),
        follow_redirects: Some(true),
    }
}

fn kv(key: &str, value: &str, enabled: bool) -> KeyValue {
    KeyValue {
        key: key.into(),
        value: value.into(),
        enabled,
        kind: None,
    }
}

/// A form row that attaches a file from disk.
fn file_kv(key: &str, path: &str) -> KeyValue {
    KeyValue {
        key: key.into(),
        value: path.into(),
        enabled: true,
        kind: Some("file".into()),
    }
}

/// Writes a temporary file and returns its path. Cleaned up by the caller.
///
/// The name carries the process id and a counter so parallel tests, and
/// repeated runs, cannot collide on the same file.
fn temp_file(name: &str, contents: &[u8]) -> std::path::PathBuf {
    use std::sync::atomic::{AtomicU32, Ordering};
    static COUNTER: AtomicU32 = AtomicU32::new(0);

    let unique = COUNTER.fetch_add(1, Ordering::Relaxed);
    let path = std::env::temp_dir().join(format!(
        "volt-upload-{}-{unique}-{name}",
        std::process::id()
    ));
    std::fs::write(&path, contents).expect("write temp file");
    path
}

fn echoed(res: &volt_lib::http::types::HttpResult) -> serde_json::Value {
    serde_json::from_str(&res.body)
        .unwrap_or_else(|e| panic!("response body is not JSON ({e}): {}", res.body))
}

fn response_header(res: &volt_lib::http::types::HttpResult, key: &str) -> Option<String> {
    res.headers
        .iter()
        .find(|h| h.key.eq_ignore_ascii_case(key))
        .map(|h| h.value.clone())
}

// ---------------------------------------------------------------------------
// Core request/response
// ---------------------------------------------------------------------------

#[tokio::test]
async fn get_returns_status_body_headers_and_timing() {
    let addr = echo_server(0).await;
    let engine = Engine::new();
    let res = engine.execute(spec("GET", &format!("http://{addr}/users"))).await;

    assert!(res.error.is_none(), "unexpected error: {:?}", res.error);
    assert_eq!(res.status, Some(200));
    assert_eq!(res.status_text.as_deref(), Some("OK"));
    assert_eq!(res.http_version.as_deref(), Some("HTTP/1.1"));
    assert!(res.body_bytes > 0, "body should not be empty");
    assert_eq!(res.body_bytes as usize, res.body.len());
    assert_eq!(response_header(&res, "x-test-header").as_deref(), Some("volt-ok"));
    assert_eq!(echoed(&res)["method"], "GET");
    assert_eq!(echoed(&res)["path"], "/users");
}

#[tokio::test]
async fn post_json_sends_body_and_defaults_content_type() {
    let addr = echo_server(0).await;
    let engine = Engine::new();
    let mut req = spec("POST", &format!("http://{addr}/post"));
    req.body = BodySpec {
        body_type: BodyType::Json,
        raw: Some(r#"{"name":"volt"}"#.into()),
        form: None,
    };

    let res = engine.execute(req).await;
    assert!(res.error.is_none(), "unexpected error: {:?}", res.error);

    let echo = echoed(&res);
    assert_eq!(echo["method"], "POST");
    assert_eq!(echo["body"], r#"{"name":"volt"}"#);
    assert_eq!(echo["headers"]["content-type"], "application/json");
}

#[tokio::test]
async fn explicit_content_type_is_not_overridden() {
    let addr = echo_server(0).await;
    let engine = Engine::new();
    let mut req = spec("POST", &format!("http://{addr}/post"));
    req.headers = vec![kv("Content-Type", "application/vnd.api+json", true)];
    req.body = BodySpec {
        body_type: BodyType::Json,
        raw: Some("{}".into()),
        form: None,
    };

    let res = engine.execute(req).await;
    assert_eq!(echoed(&res)["headers"]["content-type"], "application/vnd.api+json");
}

#[tokio::test]
async fn custom_header_is_actually_sent() {
    let addr = echo_server(0).await;
    let engine = Engine::new();
    let mut req = spec("GET", &format!("http://{addr}/h"));
    req.headers = vec![kv("X-Custom-Token", "abc123", true)];

    let res = engine.execute(req).await;
    assert_eq!(echoed(&res)["headers"]["x-custom-token"], "abc123");
}

#[tokio::test]
async fn disabled_header_is_not_sent() {
    let addr = echo_server(0).await;
    let engine = Engine::new();
    let mut req = spec("GET", &format!("http://{addr}/h"));
    req.headers = vec![kv("X-Skip", "yes", false)];

    let res = engine.execute(req).await;
    assert!(
        echoed(&res)["headers"].get("x-skip").is_none(),
        "disabled header leaked into the request"
    );
}

#[tokio::test]
async fn urlencoded_body_is_encoded_with_the_right_content_type() {
    let addr = echo_server(0).await;
    let engine = Engine::new();
    let mut req = spec("POST", &format!("http://{addr}/form"));
    req.body = BodySpec {
        body_type: BodyType::UrlEncoded,
        raw: None,
        form: Some(vec![
            kv("name", "volt client", true),
            kv("skipped", "x", false),
        ]),
    };

    let res = engine.execute(req).await;
    let echo = echoed(&res);
    assert_eq!(
        echo["headers"]["content-type"],
        "application/x-www-form-urlencoded"
    );
    assert_eq!(echo["body"], "name=volt+client");
}

#[tokio::test]
async fn multipart_form_sets_boundary_content_type() {
    let addr = echo_server(0).await;
    let engine = Engine::new();
    let mut req = spec("POST", &format!("http://{addr}/multipart"));
    req.body = BodySpec {
        body_type: BodyType::Form,
        raw: None,
        form: Some(vec![kv("field", "value", true)]),
    };

    let res = engine.execute(req).await;
    let echo = echoed(&res);
    let ct = echo["headers"]["content-type"].as_str().unwrap_or_default();
    assert!(ct.starts_with("multipart/form-data; boundary="), "content-type: {ct}");
    assert!(echo["body"].as_str().unwrap_or_default().contains("value"));
}

#[tokio::test]
async fn head_request_returns_no_body() {
    let addr = echo_server(0).await;
    let engine = Engine::new();
    let res = engine.execute(spec("HEAD", &format!("http://{addr}/x"))).await;

    assert_eq!(res.status, Some(200));
    assert_eq!(res.body_bytes, 0);
    assert_eq!(res.body, "");
}

#[tokio::test]
async fn redirects_are_followed_by_default() {
    let addr = echo_server(0).await;
    let engine = Engine::new();
    let res = engine.execute(spec("GET", &format!("http://{addr}/redirect"))).await;

    assert_eq!(res.status, Some(200));
    assert_eq!(echoed(&res)["path"], "/final");
    assert!(res.final_url.ends_with("/final"), "final_url: {}", res.final_url);
}

#[tokio::test]
async fn redirects_can_be_disabled() {
    let addr = echo_server(0).await;
    let engine = Engine::new();
    let mut req = spec("GET", &format!("http://{addr}/redirect"));
    req.follow_redirects = Some(false);

    let res = engine.execute(req).await;
    assert_eq!(res.status, Some(302));
    assert_eq!(response_header(&res, "location").as_deref(), Some("/final"));
}

// ---------------------------------------------------------------------------
// Params
// ---------------------------------------------------------------------------

#[tokio::test]
async fn enabled_params_reach_the_query_string() {
    let addr = echo_server(0).await;
    let engine = Engine::new();
    let mut req = spec("GET", &format!("http://{addr}/search"));
    req.params = vec![
        kv("q", "volt", true),
        kv("page", "2", true),
        kv("draft", "1", false),
    ];

    let res = engine.execute(req).await;
    let path = echoed(&res)["path"].as_str().unwrap_or_default().to_string();
    assert!(path.contains("q=volt"), "path: {path}");
    assert!(path.contains("page=2"), "path: {path}");
    assert!(!path.contains("draft"), "disabled param leaked: {path}");
}

#[test]
fn apply_params_is_idempotent_with_the_url_bar() {
    // The UI keeps the URL and the params table in sync, so the same pair
    // arrives twice. Applying it must not duplicate the key.
    let mut url = reqwest::Url::parse("http://localhost/search?q=volt").unwrap();
    apply_params(&mut url, &[kv("q", "volt", true)]);
    assert_eq!(url.as_str(), "http://localhost/search?q=volt");
}

#[test]
fn apply_params_overrides_a_stale_value_in_the_url() {
    let mut url = reqwest::Url::parse("http://localhost/s?q=old&keep=yes").unwrap();
    apply_params(&mut url, &[kv("q", "new", true)]);
    let pairs: Vec<(String, String)> = url
        .query_pairs()
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    assert!(pairs.contains(&("keep".into(), "yes".into())), "pairs: {pairs:?}");
    assert!(pairs.contains(&("q".into(), "new".into())), "pairs: {pairs:?}");
    assert_eq!(pairs.iter().filter(|(k, _)| k == "q").count(), 1);
}

#[test]
fn apply_params_encodes_special_characters() {
    let mut url = reqwest::Url::parse("http://localhost/s").unwrap();
    apply_params(&mut url, &[kv("filter", "a b&c=d", true)]);
    assert_eq!(url.query(), Some("filter=a+b%26c%3Dd"));
}

#[test]
fn apply_params_with_nothing_enabled_leaves_the_url_untouched() {
    let mut url = reqwest::Url::parse("http://localhost/s?existing=1").unwrap();
    apply_params(&mut url, &[kv("skip", "x", false), kv("", "y", true)]);
    assert_eq!(url.as_str(), "http://localhost/s?existing=1");
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

#[tokio::test]
async fn invalid_url_returns_friendly_error() {
    let engine = Engine::new();
    let res = engine.execute(spec("GET", "not a url at all")).await;
    let err = res.error.expect("error expected");
    assert_eq!(err.kind, "invalid_url");
    assert!(err.hint.is_some());
}

#[tokio::test]
async fn unsupported_scheme_is_reported_as_such() {
    let engine = Engine::new();
    let res = engine.execute(spec("GET", "ftp://example.com/file")).await;
    let err = res.error.expect("error expected");
    assert_eq!(err.kind, "unsupported_scheme", "message: {}", err.message);
}

#[tokio::test]
async fn connection_refused_returns_friendly_error() {
    let engine = Engine::new();
    let res = engine.execute(spec("GET", "http://127.0.0.1:59999/nope")).await;
    let err = res.error.expect("error expected");
    assert_eq!(err.kind, "connection_refused");
    assert!(!err.message.contains("os error"), "raw OS error leaked to the UI");
}

#[tokio::test]
async fn timeout_is_reported() {
    let addr = echo_server(1500).await;
    let engine = Engine::new();
    let mut req = spec("GET", &format!("http://{addr}/slow"));
    req.timeout_ms = Some(300);

    let res = engine.execute(req).await;
    let err = res.error.expect("error expected");
    assert_eq!(err.kind, "timeout");
}

#[tokio::test]
async fn in_flight_request_can_be_canceled() {
    let addr = echo_server(3000).await;
    let engine = Engine::new();
    let mut req = spec("GET", &format!("http://{addr}/slow"));
    req.id = "cancel-me".into();
    req.timeout_ms = Some(10_000);

    let (res, canceled) = tokio::join!(engine.execute(req), async {
        tokio::time::sleep(std::time::Duration::from_millis(150)).await;
        engine.cancel("cancel-me")
    });

    assert!(canceled, "cancel() should find the in-flight request");
    let err = res.error.expect("error expected");
    assert_eq!(err.kind, "canceled");
    assert!(res.duration_ms < 2000, "cancel should return early, took {} ms", res.duration_ms);
}

#[tokio::test]
async fn canceling_an_unknown_request_is_harmless() {
    let engine = Engine::new();
    assert!(!engine.cancel("does-not-exist"));
}

// ---------------------------------------------------------------------------
// File uploads
// ---------------------------------------------------------------------------

#[tokio::test]
async fn a_multipart_form_attaches_the_file_contents() {
    let file = temp_file("hello.txt", b"file contents here");
    let addr = echo_server(0).await;
    let engine = Engine::new();

    let mut req = spec("POST", &format!("http://{addr}/upload"));
    req.body = BodySpec {
        body_type: BodyType::Form,
        raw: None,
        form: Some(vec![
            kv("caption", "A greeting", true),
            file_kv("attachment", file.to_str().unwrap()),
        ]),
    };

    let res = engine.execute(req).await;
    let _ = std::fs::remove_file(&file);

    assert!(res.error.is_none(), "unexpected error: {:?}", res.error);
    let body = echoed(&res)["body"].as_str().unwrap_or_default().to_string();

    // The contents travel, not the path.
    assert!(body.contains("file contents here"), "file contents missing: {body}");
    assert!(
        !body.contains(file.to_str().unwrap()),
        "the path must not be sent as the value: {body}"
    );

    // The file's own name is sent, not the directories above it.
    let name = file.file_name().unwrap().to_str().unwrap();
    assert!(
        body.contains(&format!("filename=\"{name}\"")),
        "the file name should be sent: {body}"
    );
    // Text fields still work alongside it.
    assert!(body.contains("A greeting"));
    assert!(body.contains("name=\"attachment\""));
}

#[tokio::test]
async fn an_uploaded_file_gets_a_content_type_from_its_extension() {
    let file = temp_file("data.json", b"{\"a\":1}");
    let addr = echo_server(0).await;
    let engine = Engine::new();

    let mut req = spec("POST", &format!("http://{addr}/upload"));
    req.body = BodySpec {
        body_type: BodyType::Form,
        raw: None,
        form: Some(vec![file_kv("payload", file.to_str().unwrap())]),
    };

    let res = engine.execute(req).await;
    let _ = std::fs::remove_file(&file);

    let body = echoed(&res)["body"].as_str().unwrap_or_default().to_string();
    assert!(
        body.contains("Content-Type: application/json"),
        "expected a JSON part content type: {body}"
    );
}

#[tokio::test]
async fn a_missing_file_refuses_to_send_rather_than_uploading_nothing() {
    let addr = echo_server(0).await;
    let engine = Engine::new();

    let mut req = spec("POST", &format!("http://{addr}/upload"));
    req.body = BodySpec {
        body_type: BodyType::Form,
        raw: None,
        form: Some(vec![file_kv("attachment", "C:/definitely/not/here.png")]),
    };

    let res = engine.execute(req).await;

    // Sending an empty field would let the server accept a broken upload.
    let error = res.error.expect("a missing file must be an error");
    assert_eq!(error.kind, "file_not_found");
    assert!(error.message.contains("not/here.png"));
    assert_eq!(res.status, None, "nothing should have been sent");
}

#[tokio::test]
async fn a_file_row_with_no_file_chosen_is_reported() {
    let addr = echo_server(0).await;
    let engine = Engine::new();

    let mut req = spec("POST", &format!("http://{addr}/upload"));
    req.body = BodySpec {
        body_type: BodyType::Form,
        raw: None,
        form: Some(vec![file_kv("attachment", "   ")]),
    };

    let res = engine.execute(req).await;
    let error = res.error.expect("an empty path must be an error");
    assert_eq!(error.kind, "file_missing");
}

#[tokio::test]
async fn a_folder_is_not_accepted_as_a_file() {
    let addr = echo_server(0).await;
    let engine = Engine::new();

    let mut req = spec("POST", &format!("http://{addr}/upload"));
    req.body = BodySpec {
        body_type: BodyType::Form,
        raw: None,
        form: Some(vec![file_kv(
            "attachment",
            std::env::temp_dir().to_str().unwrap(),
        )]),
    };

    let res = engine.execute(req).await;
    let error = res.error.expect("a folder must be an error");
    assert_eq!(error.kind, "file_unreadable");
    assert!(error.message.contains("folder"));
}

#[tokio::test]
async fn a_disabled_file_row_is_skipped_entirely() {
    let addr = echo_server(0).await;
    let engine = Engine::new();

    let mut missing = file_kv("attachment", "C:/definitely/not/here.png");
    missing.enabled = false;

    let mut req = spec("POST", &format!("http://{addr}/upload"));
    req.body = BodySpec {
        body_type: BodyType::Form,
        raw: None,
        form: Some(vec![kv("caption", "text only", true), missing]),
    };

    let res = engine.execute(req).await;

    // A row that is switched off is not sent, so its file is never read.
    assert!(res.error.is_none(), "unexpected error: {:?}", res.error);
    assert_eq!(res.status, Some(200));
}

#[tokio::test]
async fn a_url_encoded_body_sends_a_file_row_as_text() {
    // url-encoded cannot carry a file, and the UI does not offer one there.
    // If a row arrives marked as a file anyway, its path is sent as the value
    // rather than the request failing.
    let addr = echo_server(0).await;
    let engine = Engine::new();

    let mut req = spec("POST", &format!("http://{addr}/form"));
    req.body = BodySpec {
        body_type: BodyType::UrlEncoded,
        raw: None,
        form: Some(vec![file_kv("path", "C:/somewhere/file.png")]),
    };

    let res = engine.execute(req).await;
    assert!(res.error.is_none(), "unexpected error: {:?}", res.error);
    let body = echoed(&res)["body"].as_str().unwrap_or_default().to_string();
    assert!(body.contains("path="), "expected the row as a field: {body}");
}
