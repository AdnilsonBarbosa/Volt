//! Tests that need real internet access.
//!
//! Marked `#[ignore]` so the default `cargo test` run stays hermetic and
//! offline. Run them explicitly:
//!
//! ```text
//! cargo test --test network_test -- --ignored --nocapture
//! ```

use fogo_lib::http::engine::Engine;
use fogo_lib::http::types::{BodySpec, BodyType, KeyValue, RequestSpec};

fn spec(method: &str, url: &str) -> RequestSpec {
    RequestSpec {
        id: "net-1".into(),
        method: method.into(),
        url: url.into(),
        headers: vec![],
        params: vec![],
        body: BodySpec {
            body_type: BodyType::None,
            raw: None,
            form: None,
            graphql_variables: None,
        },
        timeout_ms: Some(20_000),
        follow_redirects: Some(true),
        digest: None,
    }
}

#[tokio::test]
#[ignore = "requires internet"]
async fn https_get_works() {
    let engine = Engine::new();
    let res = engine.execute(spec("GET", "https://httpbin.org/get")).await;

    assert!(res.error.is_none(), "HTTPS failed: {:?}", res.error);
    assert_eq!(res.status, Some(200));
    assert!(res.body.contains("httpbin.org"), "body: {}", res.body);
    println!("HTTPS GET -> {:?} {:?}", res.status, res.http_version);
}

#[tokio::test]
#[ignore = "requires internet"]
async fn https_negotiates_http2() {
    let engine = Engine::new();
    let res = engine.execute(spec("GET", "https://www.cloudflare.com/robots.txt")).await;

    assert!(res.error.is_none(), "HTTPS failed: {:?}", res.error);
    assert_eq!(
        res.http_version.as_deref(),
        Some("HTTP/2.0"),
        "expected ALPN to negotiate HTTP/2"
    );
}

#[tokio::test]
#[ignore = "requires internet"]
async fn https_post_json_round_trips() {
    let engine = Engine::new();
    let mut req = spec("POST", "https://httpbin.org/post");
    req.headers = vec![KeyValue {
        key: "X-Fogo-Test".into(),
        value: "phase1".into(),
        enabled: true,
        kind: None,
    }];
    req.body = BodySpec {
        body_type: BodyType::Json,
        raw: Some(r#"{"name":"fogo","phase":1}"#.into()),
        form: None,
        graphql_variables: None,
    };

    let res = engine.execute(req).await;
    assert!(res.error.is_none(), "HTTPS POST failed: {:?}", res.error);
    assert_eq!(res.status, Some(200));
    assert!(res.body.contains("\"phase\": 1") || res.body.contains("\"phase\":1"), "body: {}", res.body);
    assert!(res.body.contains("phase1"), "custom header was not received");
}

#[tokio::test]
#[ignore = "requires internet"]
async fn gzip_is_decompressed_transparently() {
    let engine = Engine::new();
    let res = engine.execute(spec("GET", "https://httpbin.org/gzip")).await;

    assert!(res.error.is_none(), "request failed: {:?}", res.error);
    assert!(res.body.contains("\"gzipped\""), "body was not decompressed: {}", res.body);
}

#[tokio::test]
#[ignore = "requires internet"]
async fn expired_certificate_is_reported_as_tls_error() {
    let engine = Engine::new();
    let res = engine.execute(spec("GET", "https://expired.badssl.com/")).await;

    let err = res.error.expect("an expired certificate must fail");
    assert_eq!(err.kind, "tls", "got: {err:?}");
}

#[tokio::test]
#[ignore = "requires internet"]
async fn self_signed_certificate_is_reported_as_tls_error() {
    let engine = Engine::new();
    let res = engine.execute(spec("GET", "https://self-signed.badssl.com/")).await;

    let err = res.error.expect("a self-signed certificate must fail");
    assert_eq!(err.kind, "tls", "got: {err:?}");
}

#[tokio::test]
#[ignore = "requires internet"]
async fn unknown_host_is_reported_as_dns() {
    let engine = Engine::new();
    let res = engine
        .execute(spec("GET", "https://this-host-does-not-exist-fogo-xyz.invalid/"))
        .await;

    let err = res.error.expect("error expected");
    assert_eq!(err.kind, "dns", "got: {err:?}");
}
