//! Wire-contract tests.
//!
//! These pin the exact JSON the TypeScript layer sends over Tauri's IPC. A
//! silent rename on either side breaks every request at runtime, which is
//! precisely the failure these tests exist to catch.

use volt_lib::http::types::{BodyType, RequestSpec};

/// Byte-for-byte the payload produced by `src/core/api.ts` for a JSON POST.
const FRONTEND_JSON_POST: &str = r#"{
  "id": "aBc123XyZ0",
  "name": "Create user",
  "method": "POST",
  "url": "https://api.example.com/users",
  "headers": [
    { "id": "h1", "key": "Content-Type", "value": "application/json", "enabled": true },
    { "id": "h2", "key": "X-Disabled", "value": "nope", "enabled": false }
  ],
  "params": [
    { "id": "p1", "key": "verbose", "value": "1", "enabled": true }
  ],
  "body": {
    "type": "json",
    "raw": "{\"name\":\"volt\"}",
    "form": []
  },
  "timeoutMs": 30000,
  "followRedirects": true
}"#;

#[test]
fn frontend_payload_deserializes() {
    let spec: RequestSpec =
        serde_json::from_str(FRONTEND_JSON_POST).expect("frontend payload must deserialize");

    assert_eq!(spec.method, "POST");
    assert_eq!(spec.url, "https://api.example.com/users");
    assert_eq!(spec.headers.len(), 2);
    assert_eq!(spec.headers[0].key, "Content-Type");
    assert!(!spec.headers[1].enabled);
    assert_eq!(spec.params.len(), 1);
    assert_eq!(spec.timeout_ms, Some(30_000));
    assert_eq!(spec.follow_redirects, Some(true));
    assert_eq!(spec.body.body_type, BodyType::Json);
    assert_eq!(spec.body.raw.as_deref(), Some(r#"{"name":"volt"}"#));
}

/// Every value of the TypeScript `BodyType` union must map to a Rust variant.
#[test]
fn every_body_type_from_the_typescript_union_is_accepted() {
    let cases = [
        ("none", BodyType::None),
        ("json", BodyType::Json),
        ("text", BodyType::Text),
        ("form", BodyType::Form),
        ("urlencoded", BodyType::UrlEncoded),
    ];

    for (wire, expected) in cases {
        let json = format!(r#"{{ "type": "{wire}", "raw": "", "form": [] }}"#);
        let body: volt_lib::http::types::BodySpec = serde_json::from_str(&json)
            .unwrap_or_else(|e| panic!("body type {wire:?} must deserialize: {e}"));
        assert_eq!(body.body_type, expected, "wire value {wire:?}");
    }
}

/// Unknown fields added by the frontend must never break an older backend.
#[test]
fn unknown_frontend_fields_are_ignored() {
    let json = r#"{
      "id": "1", "name": "x", "method": "GET", "url": "http://localhost/",
      "headers": [], "params": [],
      "body": { "type": "none", "raw": "", "form": [] },
      "timeoutMs": 1000, "followRedirects": false,
      "someFutureField": { "nested": true }
    }"#;
    let spec: RequestSpec = serde_json::from_str(json).expect("must tolerate unknown fields");
    assert_eq!(spec.follow_redirects, Some(false));
}

/// A body with only `type` (no raw/form) is valid — the UI omits them for "none".
#[test]
fn body_without_raw_or_form_is_valid() {
    let spec: RequestSpec = serde_json::from_str(
        r#"{ "id":"1","name":"x","method":"GET","url":"http://localhost/",
             "headers":[],"params":[],"body":{"type":"none"} }"#,
    )
    .expect("minimal body must deserialize");
    assert_eq!(spec.body.body_type, BodyType::None);
    assert!(spec.body.raw.is_none());
}
