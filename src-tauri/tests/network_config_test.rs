//! Proxy and cookie behaviour, end to end.
//!
//! Both are settings on the client rather than on a request, so the only way
//! to know they took effect is to watch what a server receives. Everything
//! here runs against local TCP servers.

use std::sync::{Arc, Mutex};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use volt_lib::http::engine::Engine;
use volt_lib::http::network::{NetworkConfig, ProxyConfig};
use volt_lib::http::types::{BodySpec, BodyType, RequestSpec};

type Log = Arc<Mutex<Vec<String>>>;

/// A server that records the first line of every request and answers with
/// whatever `respond` produces from the request it received.
async fn recording_server(respond: fn(&str) -> String) -> (String, Log) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let log: Log = Arc::new(Mutex::new(Vec::new()));
    let sink = log.clone();

    tokio::spawn(async move {
        loop {
            let Ok((mut sock, _)) = listener.accept().await else {
                break;
            };
            let sink = sink.clone();
            tokio::spawn(async move {
                let mut buf = vec![0u8; 65536];
                let Ok(n) = sock.read(&mut buf).await else {
                    return;
                };
                let request = String::from_utf8_lossy(&buf[..n]).to_string();

                if let Ok(mut seen) = sink.lock() {
                    seen.push(request.lines().next().unwrap_or_default().to_string());
                }

                let _ = sock.write_all(respond(&request).as_bytes()).await;
                let _ = sock.shutdown().await;
            });
        }
    });

    (addr.to_string(), log)
}

fn json_response(payload: &str) -> String {
    format!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}",
        payload.len()
    )
}

/// Answers everything with `{"ok":true}` — enough for "did it arrive".
fn always_ok(_request: &str) -> String {
    json_response(r#"{"ok":true}"#)
}

/// Sets a cookie on `/login` and echoes the `Cookie` header everywhere else.
fn session_server(request: &str) -> String {
    let path = request
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .unwrap_or_default()
        .to_string();

    if path.starts_with("/login") {
        let payload = r#"{"loggedIn":true}"#;
        return format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nSet-Cookie: session=abc123; Path=/\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}",
            payload.len()
        );
    }

    let cookie = request
        .lines()
        .find_map(|line| line.split_once(':').filter(|(k, _)| k.trim().eq_ignore_ascii_case("cookie")))
        .map(|(_, v)| v.trim().to_string())
        .unwrap_or_default();

    json_response(&serde_json::json!({ "cookie": cookie }).to_string())
}

fn spec(url: &str) -> RequestSpec {
    RequestSpec {
        id: "n1".into(),
        method: "GET".into(),
        url: url.into(),
        headers: vec![],
        params: vec![],
        body: BodySpec {
            body_type: BodyType::None,
            raw: None,
            form: None,
            graphql_variables: None,
        },
        timeout_ms: Some(10_000),
        follow_redirects: Some(true),
        digest: None,
    }
}

fn proxied(addr: &str, bypass: &str) -> NetworkConfig {
    NetworkConfig {
        proxy: ProxyConfig {
            enabled: true,
            url: format!("http://{addr}"),
            username: String::new(),
            password: String::new(),
            bypass: bypass.into(),
            password_dirty: false,
        },
        ..Default::default()
    }
}

// ---------------------------------------------------------------------------
// Proxy
// ---------------------------------------------------------------------------

#[tokio::test]
async fn a_request_goes_through_the_configured_proxy() {
    let (proxy_addr, seen) = recording_server(always_ok).await;
    let engine = Engine::with_config(&proxied(&proxy_addr, "")).unwrap();

    let result = engine.execute(spec("http://api.example.invalid/users")).await;

    assert!(result.error.is_none(), "unexpected error: {:?}", result.error);
    assert_eq!(result.status, Some(200));

    // A proxy receives the absolute URL on the request line; a direct
    // connection receives only the path. This is the difference.
    let line = seen.lock().unwrap()[0].clone();
    assert!(
        line.contains("http://api.example.invalid/users"),
        "the proxy should have seen an absolute URL, got {line}"
    );
}

#[tokio::test]
async fn a_bypassed_host_does_not_go_through_the_proxy() {
    let (proxy_addr, proxy_seen) = recording_server(always_ok).await;
    let (direct_addr, direct_seen) = recording_server(always_ok).await;

    let engine = Engine::with_config(&proxied(&proxy_addr, "127.0.0.1")).unwrap();
    let result = engine.execute(spec(&format!("http://{direct_addr}/users"))).await;

    assert_eq!(result.status, Some(200));
    assert_eq!(direct_seen.lock().unwrap().len(), 1, "the server should have been reached");
    assert!(proxy_seen.lock().unwrap().is_empty(), "the proxy should have been skipped");
}

#[tokio::test]
async fn loopback_bypasses_the_proxy_without_being_listed() {
    // The most common way this setting goes wrong is a proxy swallowing calls
    // to a local development server, so loopback is always exempt.
    let (proxy_addr, proxy_seen) = recording_server(always_ok).await;
    let (direct_addr, direct_seen) = recording_server(always_ok).await;

    let engine = Engine::with_config(&proxied(&proxy_addr, "")).unwrap();
    engine.execute(spec(&format!("http://{direct_addr}/users"))).await;

    assert_eq!(direct_seen.lock().unwrap().len(), 1);
    assert!(proxy_seen.lock().unwrap().is_empty());
}

#[tokio::test]
async fn settings_can_be_changed_while_the_engine_is_running() {
    let (proxy_addr, proxy_seen) = recording_server(always_ok).await;
    let (direct_addr, direct_seen) = recording_server(always_ok).await;

    let engine = Engine::new();
    engine.execute(spec(&format!("http://{direct_addr}/first"))).await;
    assert_eq!(direct_seen.lock().unwrap().len(), 1);

    // Nothing is bypassed now, so even loopback goes through the proxy — which
    // is what proves the new client replaced the old one.
    engine.configure(&proxied(&proxy_addr, "")).unwrap();
    let result = engine.execute(spec("http://api.example.invalid/second")).await;

    assert_eq!(result.status, Some(200));
    assert_eq!(proxy_seen.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn a_broken_proxy_setting_leaves_the_working_one_running() {
    let (direct_addr, direct_seen) = recording_server(always_ok).await;
    let engine = Engine::new();

    let broken = NetworkConfig {
        proxy: ProxyConfig {
            enabled: true,
            url: "not a proxy at all".into(),
            ..Default::default()
        },
        ..Default::default()
    };
    assert!(engine.configure(&broken).is_err());

    // Still usable: a typo in a settings field must not leave Volt unable to
    // send anything at all.
    let result = engine.execute(spec(&format!("http://{direct_addr}/still-works"))).await;
    assert_eq!(result.status, Some(200));
    assert_eq!(direct_seen.lock().unwrap().len(), 1);
}

// ---------------------------------------------------------------------------
// Cookies
// ---------------------------------------------------------------------------

#[tokio::test]
async fn a_cookie_set_by_one_response_is_sent_with_the_next_request() {
    let (addr, _) = recording_server(session_server).await;
    let engine = Engine::new();

    engine.execute(spec(&format!("http://{addr}/login"))).await;
    let result = engine.execute(spec(&format!("http://{addr}/me"))).await;

    let body: serde_json::Value = serde_json::from_str(&result.body).unwrap();
    assert_eq!(body["cookie"], "session=abc123");
}

#[tokio::test]
async fn the_cookie_is_listed_without_its_value() {
    let (addr, _) = recording_server(session_server).await;
    let engine = Engine::new();

    engine.execute(spec(&format!("http://{addr}/login"))).await;

    let listed = engine.cookies.list();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].name, "session");
    assert_eq!(listed[0].path, "/");
    assert!(
        !serde_json::to_string(&listed).unwrap().contains("abc123"),
        "a cookie value must never leave Rust"
    );
}

#[tokio::test]
async fn clearing_the_cookies_signs_the_session_out() {
    let (addr, _) = recording_server(session_server).await;
    let engine = Engine::new();

    engine.execute(spec(&format!("http://{addr}/login"))).await;
    engine.cookies.clear();

    let result = engine.execute(spec(&format!("http://{addr}/me"))).await;
    let body: serde_json::Value = serde_json::from_str(&result.body).unwrap();

    assert_eq!(body["cookie"], "", "the cleared cookie must not be sent");
    assert!(engine.cookies.is_empty());
}

#[tokio::test]
async fn cookies_survive_a_change_of_network_settings() {
    // The jar is shared by the clients rather than owned by one, so applying a
    // proxy setting must not silently sign the user out.
    let (addr, _) = recording_server(session_server).await;
    let engine = Engine::new();

    engine.execute(spec(&format!("http://{addr}/login"))).await;
    engine.configure(&NetworkConfig::default()).unwrap();

    let result = engine.execute(spec(&format!("http://{addr}/me"))).await;
    let body: serde_json::Value = serde_json::from_str(&result.body).unwrap();
    assert_eq!(body["cookie"], "session=abc123");
}

#[tokio::test]
async fn a_request_that_does_not_follow_redirects_shares_the_same_session() {
    let (addr, _) = recording_server(session_server).await;
    let engine = Engine::new();

    engine.execute(spec(&format!("http://{addr}/login"))).await;

    let mut req = spec(&format!("http://{addr}/me"));
    req.follow_redirects = Some(false);
    let result = engine.execute(req).await;

    let body: serde_json::Value = serde_json::from_str(&result.body).unwrap();
    assert_eq!(
        body["cookie"], "session=abc123",
        "the two clients must share one jar"
    );
}
