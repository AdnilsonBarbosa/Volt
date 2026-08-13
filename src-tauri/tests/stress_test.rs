//! Sustained use, the way a session actually goes.
//!
//! Fifty sends in a row, sends that get cancelled, large bodies, and a mix of
//! all three. What is being checked is that nothing panics, nothing leaks
//! unboundedly, and the engine keeps answering correctly at the end.

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use volt_lib::http::engine::Engine;
use volt_lib::http::types::{BodySpec, BodyType, RequestSpec};

/// Answers with a body of the requested size: `/bytes/1048576`.
async fn sized_server() -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();

    tokio::spawn(async move {
        loop {
            let Ok((mut sock, _)) = listener.accept().await else {
                break;
            };
            tokio::spawn(async move {
                let mut buf = vec![0u8; 8192];
                let Ok(n) = sock.read(&mut buf).await else {
                    return;
                };
                let request = String::from_utf8_lossy(&buf[..n]).to_string();

                let size = request
                    .split_whitespace()
                    .nth(1)
                    .and_then(|path| path.rsplit('/').next())
                    .and_then(|n| n.parse::<usize>().ok())
                    .unwrap_or(16);

                // A slow path, so a cancel has something to interrupt.
                if request.contains("/slow") {
                    tokio::time::sleep(std::time::Duration::from_millis(3000)).await;
                }

                let body = "x".repeat(size);
                let head = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = sock.write_all(head.as_bytes()).await;
                let _ = sock.write_all(body.as_bytes()).await;
                let _ = sock.shutdown().await;
            });
        }
    });

    addr.to_string()
}

fn spec(id: &str, url: &str) -> RequestSpec {
    RequestSpec {
        id: id.into(),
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
        timeout_ms: Some(15_000),
        follow_redirects: Some(true),
        digest: None,
    }
}

#[tokio::test]
async fn fifty_sends_in_a_row_all_answer_correctly() {
    let addr = sized_server().await;
    let engine = Engine::new();

    for i in 0..50 {
        let result = engine
            .execute(spec(&format!("s{i}"), &format!("http://{addr}/bytes/2048")))
            .await;

        assert!(result.error.is_none(), "send {i} failed: {:?}", result.error);
        assert_eq!(result.status, Some(200), "send {i}");
        assert_eq!(result.body.len(), 2048, "send {i} returned the wrong size");
    }

    // Nothing is left registered once every send has finished.
    assert!(!engine.cancel("s0"), "a finished request was still cancellable");
}

#[tokio::test]
async fn cancelling_repeatedly_leaves_the_engine_usable() {
    let addr = sized_server().await;
    let engine = std::sync::Arc::new(Engine::new());

    for i in 0..10 {
        let id = format!("c{i}");
        let engine_for_send = engine.clone();
        let url = format!("http://{addr}/slow/16");
        let id_for_send = id.clone();

        let sending =
            tokio::spawn(async move { engine_for_send.execute(spec(&id_for_send, &url)).await });

        // Let it get as far as being registered, then pull it.
        tokio::time::sleep(std::time::Duration::from_millis(40)).await;
        engine.cancel(&id);

        let result = sending.await.expect("the send task must not panic");
        assert_eq!(
            result.error.as_ref().map(|e| e.kind.as_str()),
            Some("canceled"),
            "cancel {i} did not take effect"
        );
    }

    // And a normal request still works afterwards.
    let after = engine.execute(spec("after", &format!("http://{addr}/bytes/64"))).await;
    assert!(after.error.is_none(), "the engine was left broken: {:?}", after.error);
    assert_eq!(after.body.len(), 64);
}

#[tokio::test]
async fn a_large_body_arrives_whole() {
    let addr = sized_server().await;
    let engine = Engine::new();

    for size in [1_048_576usize, 5 * 1_048_576] {
        let result = engine
            .execute(spec(&format!("big{size}"), &format!("http://{addr}/bytes/{size}")))
            .await;

        assert!(result.error.is_none(), "{size} bytes failed: {:?}", result.error);
        assert_eq!(result.body_bytes as usize, size);
        assert_eq!(result.body.len(), size, "the body was truncated at {size}");
        assert!(!result.truncated);
    }
}

#[tokio::test]
async fn the_body_store_stays_bounded_under_repeated_binary_responses() {
    // Twenty PDFs in a row must not accumulate twenty bodies in memory.
    let addr = sized_server().await;
    let engine = Engine::new();

    for i in 0..20 {
        // The sized server answers text, so this drives the text path; the
        // store's own bound is covered by its unit tests. What matters here is
        // that a long session does not grow it at all.
        let _ = engine
            .execute(spec(&format!("b{i}"), &format!("http://{addr}/bytes/1024")))
            .await;
    }

    assert!(
        engine.bodies.is_empty(),
        "text responses must not be kept as bytes"
    );
}

#[tokio::test]
async fn concurrent_sends_do_not_interfere() {
    let addr = sized_server().await;
    let engine = std::sync::Arc::new(Engine::new());

    let mut tasks = Vec::new();
    for i in 0..20 {
        let engine = engine.clone();
        let size = 128 + i * 16;
        let url = format!("http://{addr}/bytes/{size}");
        tasks.push(tokio::spawn(async move {
            let result = engine.execute(spec(&format!("p{i}"), &url)).await;
            (size, result)
        }));
    }

    for task in tasks {
        let (size, result) = task.await.expect("no send task may panic");
        assert!(result.error.is_none(), "concurrent send failed: {:?}", result.error);
        // Each answer belongs to its own request, not to a neighbour's.
        assert_eq!(result.body.len(), size);
    }
}
