//! Full backend chain: the JSON the frontend sends -> serde -> engine -> a real
//! socket -> the result the frontend receives.
//!
//! `contract_test` proves the payload parses and `engine_test` proves the engine
//! behaves; this one proves the two halves line up when joined.

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use volt_lib::http::engine::Engine;
use volt_lib::http::types::RequestSpec;

async fn echo_server() -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        while let Ok((mut sock, _)) = listener.accept().await {
            tokio::spawn(async move {
                let mut buf = vec![0u8; 65536];
                let Ok(n) = sock.read(&mut buf).await else { return };
                let raw = String::from_utf8_lossy(&buf[..n]).to_string();

                let (head, body) = match raw.find("\r\n\r\n") {
                    Some(i) => (&raw[..i], &raw[i + 4..]),
                    None => (raw.as_str(), ""),
                };
                let mut lines = head.lines();
                let request_line = lines.next().unwrap_or_default().to_string();
                let mut headers = serde_json::Map::new();
                for line in lines {
                    if let Some((k, v)) = line.split_once(':') {
                        headers.insert(
                            k.trim().to_ascii_lowercase(),
                            serde_json::Value::String(v.trim().to_string()),
                        );
                    }
                }

                let payload = serde_json::json!({
                    "requestLine": request_line,
                    "headers": headers,
                    "body": body,
                })
                .to_string();

                let response = format!(
                    "HTTP/1.1 201 Created\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    payload.len(),
                    payload
                );
                let _ = sock.write_all(response.as_bytes()).await;
                let _ = sock.shutdown().await;
            });
        }
    });
    addr.to_string()
}

/// Mirrors exactly what `useRequestRunner` hands to `invoke("execute_request")`.
fn frontend_payload(addr: &str) -> String {
    format!(
        r#"{{
          "id": "tab-1",
          "name": "Create user",
          "method": "POST",
          "url": "http://{addr}/users",
          "headers": [
            {{ "id": "h1", "key": "X-Client", "value": "volt", "enabled": true }},
            {{ "id": "h2", "key": "X-Off", "value": "no", "enabled": false }}
          ],
          "params": [
            {{ "id": "p1", "key": "notify", "value": "true", "enabled": true }},
            {{ "id": "p2", "key": "hidden", "value": "x", "enabled": false }}
          ],
          "body": {{
            "type": "json",
            "raw": "{{\"name\":\"volt\"}}",
            "form": []
          }},
          "timeoutMs": 10000,
          "followRedirects": true
        }}"#
    )
}

#[tokio::test]
async fn frontend_payload_travels_end_to_end() {
    let addr = echo_server().await;
    let spec: RequestSpec =
        serde_json::from_str(&frontend_payload(&addr)).expect("payload must deserialize");

    let result = Engine::new().execute(spec).await;

    assert!(result.error.is_none(), "unexpected error: {:?}", result.error);
    assert_eq!(result.status, Some(201));
    assert_eq!(result.status_text.as_deref(), Some("Created"));
    assert!(result.duration_ms < 5_000);

    let echo: serde_json::Value = serde_json::from_str(&result.body).expect("echo must be JSON");

    // Method and the enabled param reached the wire; the disabled one did not.
    let request_line = echo["requestLine"].as_str().unwrap_or_default();
    assert!(request_line.starts_with("POST /users?"), "request line: {request_line}");
    assert!(request_line.contains("notify=true"), "request line: {request_line}");
    assert!(!request_line.contains("hidden"), "disabled param leaked: {request_line}");

    // Enabled header sent, disabled header withheld, JSON content type defaulted.
    assert_eq!(echo["headers"]["x-client"], "volt");
    assert!(echo["headers"].get("x-off").is_none(), "disabled header leaked");
    assert_eq!(echo["headers"]["content-type"], "application/json");

    // The body survived the round trip byte for byte.
    assert_eq!(echo["body"], r#"{"name":"volt"}"#);

    // And the result is serialisable back to the frontend shape.
    let wire = serde_json::to_value(&result).expect("result must serialise");
    assert_eq!(wire["status"], 201);
    assert!(wire["bodyBytes"].as_u64().unwrap() > 0);
    assert!(wire["durationMs"].is_number());
    assert!(wire["finalUrl"].as_str().unwrap().contains("/users"));
}
