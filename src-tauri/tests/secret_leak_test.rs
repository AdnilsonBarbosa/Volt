//! Where a credential must never end up.
//!
//! One sentinel string is pushed through every path a real secret takes —
//! environment variable, request auth, an actual HTTP request, the history
//! table — and then the bytes of the database file itself are searched for it.
//!
//! Searching the *file* rather than the API is deliberate. A repository can
//! return a redacted row while the raw value still sits in the page it was
//! written to; only reading the bytes proves it was never stored.

use std::io::Read;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use volt_lib::auth::{AuthConfig, AuthType};
use volt_lib::http::engine::Engine;
use volt_lib::http::types::{BodySpec, BodyType, RequestSpec};
use volt_lib::secrets::SecretStore;
use volt_lib::storage::models::*;
use volt_lib::storage::{collections, environments, history, requests, workspaces, Db};

/// The string that must not appear anywhere it should not.
const SENTINEL: &str = "VOLT_SECRET_RELEASE_TEST_918273";

/// Reads a whole file as bytes, so a search is not fooled by encoding.
fn read_bytes(path: &std::path::Path) -> Vec<u8> {
    let mut buffer = Vec::new();
    if let Ok(mut file) = std::fs::File::open(path) {
        let _ = file.read_to_end(&mut buffer);
    }
    buffer
}

fn contains(haystack: &[u8], needle: &str) -> bool {
    haystack
        .windows(needle.len())
        .any(|window| window == needle.as_bytes())
}

fn temp_db_path(name: &str) -> std::path::PathBuf {
    use std::sync::atomic::{AtomicU32, Ordering};
    static N: AtomicU32 = AtomicU32::new(0);
    std::env::temp_dir().join(format!(
        "volt-leak-{}-{}-{name}.db",
        std::process::id(),
        N.fetch_add(1, Ordering::Relaxed)
    ))
}

/// Removes a database and the files SQLite keeps beside it.
fn remove_db(path: &std::path::Path) {
    let _ = std::fs::remove_file(path);
    for suffix in ["-wal", "-shm"] {
        let mut sidecar = path.as_os_str().to_os_string();
        sidecar.push(suffix);
        let _ = std::fs::remove_file(std::path::PathBuf::from(sidecar));
    }
}

#[test]
fn a_secret_environment_variable_never_reaches_the_database_file() {
    let path = temp_db_path("env");
    let store = SecretStore::in_memory();

    {
        let db = Db::open(&path).expect("open");
        db.with_connection(|conn| {
            let workspace = workspaces::ensure_default(conn)?;
            let environment = environments::create(conn, &workspace.id, "Production")?;

            environments::set_variables(
                conn,
                &store,
                &environment.id,
                &[EnvironmentVariable {
                    id: "v1".into(),
                    name: "token".into(),
                    value: SENTINEL.into(),
                    secret: true,
                    enabled: true,
                    sort_order: 0,
                    secret_dirty: true,
                }],
            )?;

            // Reading it back must still work — the value lives in the vault.
            let set = environments::variable_set(conn, &store, &environment.id)?;
            assert_eq!(
                set.get("token").map(|v| v.value.as_str()),
                Some(SENTINEL),
                "the secret must still be usable"
            );
            Ok(())
        })
        .unwrap();
        // Dropped here so SQLite flushes and checkpoints.
    }

    let bytes = read_bytes(&path);
    remove_db(&path);

    assert!(
        !contains(&bytes, SENTINEL),
        "a secret variable's value was written into the database file"
    );
}

#[test]
fn a_request_credential_never_reaches_the_database_file() {
    let path = temp_db_path("auth");
    let store = SecretStore::in_memory();

    {
        let db = Db::open(&path).expect("open");
        db.with_connection(|conn| {
            let workspace = workspaces::ensure_default(conn)?;
            let collection = collections::create(conn, &workspace.id, "API", "")?;

            let mut input = RequestInput {
                collection_id: collection.id.clone(),
                folder_id: None,
                name: "Secured".into(),
                method: "GET".into(),
                url: "https://api.example.com/me".into(),
                params: vec![],
                headers: vec![],
                body: StoredBody::default(),
                settings: RequestSettings::default(),
                auth: AuthConfig {
                    auth_type: AuthType::Bearer,
                    token: SENTINEL.into(),
                    ..Default::default()
                },
                tests: StoredTests::default(),
            };

            let saved = requests::create(conn, &store, &input)?;

            // The stored row keeps the shape but not the value.
            let reloaded = requests::get(conn, &saved.id)?;
            assert_eq!(reloaded.auth.auth_type, AuthType::Bearer);
            assert_eq!(reloaded.auth.token, "", "the token must not be in the row");

            // And updating does not smuggle it in either.
            input.name = "Renamed".into();
            requests::update(conn, &store, &saved.id, &input)?;
            Ok(())
        })
        .unwrap();
    }

    let bytes = read_bytes(&path);
    remove_db(&path);

    assert!(
        !contains(&bytes, SENTINEL),
        "a request credential was written into the database file"
    );
}

/// Answers anything, echoing the Authorization header it was given.
async fn echo_auth_server() -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();

    tokio::spawn(async move {
        loop {
            let Ok((mut sock, _)) = listener.accept().await else {
                break;
            };
            tokio::spawn(async move {
                let mut buf = vec![0u8; 32768];
                let Ok(n) = sock.read(&mut buf).await else {
                    return;
                };
                let request = String::from_utf8_lossy(&buf[..n]).to_string();
                // Deliberately hostile: the server reflects the credential back,
                // which many real APIs do in an error body.
                let body = format!("{{\"saw\":\"{}\"}}", request.replace('"', "'"));
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = sock.write_all(response.as_bytes()).await;
                let _ = sock.shutdown().await;
            });
        }
    });

    addr.to_string()
}

#[tokio::test]
async fn history_never_stores_a_credential_that_was_actually_sent() {
    let path = temp_db_path("history");
    let addr = echo_auth_server().await;

    // Send for real, with the sentinel in the header.
    let engine = Engine::new();
    let spec = RequestSpec {
        id: "leak-1".into(),
        method: "GET".into(),
        url: format!("http://{addr}/me?api_key={SENTINEL}"),
        headers: vec![volt_lib::http::types::KeyValue {
            key: "Authorization".into(),
            value: format!("Bearer {SENTINEL}"),
            enabled: true,
            kind: None,
        }],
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
    };

    let result = engine.execute_scrubbed(spec.clone(), &[SENTINEL.to_string()]).await;
    assert!(result.error.is_none(), "unexpected error: {:?}", result.error);

    {
        let db = Db::open(&path).expect("open");
        db.with_connection(|conn| {
            let workspace = workspaces::ensure_default(conn)?;
            history::record(
                conn,
                &HistoryInput {
                    workspace_id: workspace.id.clone(),
                    method: "GET".into(),
                    url: spec.url.clone(),
                    status: result.status.map(|s| s as i64),
                    duration_ms: result.duration_ms as i64,
                    response_size: result.body_bytes as i64,
                    error_kind: None,
                    snapshot: HistorySnapshot {
                        method: "GET".into(),
                        url: spec.url.clone(),
                        params: vec![],
                        headers: vec![StoredKeyValue {
                            id: "h1".into(),
                            key: "Authorization".into(),
                            value: format!("Bearer {SENTINEL}"),
                            description: None,
                            enabled: true,
                            kind: None,
                        }],
                        body: StoredBody::default(),
                        settings: RequestSettings::default(),
                        redacted: false,
                    },
                },
            )?;
            Ok(())
        })
        .unwrap();
    }

    let bytes = read_bytes(&path);
    remove_db(&path);

    assert!(
        !contains(&bytes, SENTINEL),
        "history stored a credential — either in the header snapshot or the URL"
    );
}

#[tokio::test]
async fn a_response_that_echoes_a_credential_is_scrubbed_before_it_is_returned() {
    // Plenty of APIs put the Authorization header into an error message. That
    // response goes to the window, the log and possibly the history table.
    let addr = echo_auth_server().await;

    let engine = Engine::new();
    let spec = RequestSpec {
        id: "leak-2".into(),
        method: "GET".into(),
        url: format!("http://{addr}/echo"),
        headers: vec![volt_lib::http::types::KeyValue {
            key: "Authorization".into(),
            value: format!("Bearer {SENTINEL}"),
            enabled: true,
            kind: None,
        }],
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
    };

    let result = engine
        .execute_scrubbed(spec, &[SENTINEL.to_string()])
        .await;

    assert!(
        !result.body.contains(SENTINEL),
        "the response body still contained the credential the server echoed back"
    );
    assert!(!result.final_url.contains(SENTINEL));
}

#[test]
fn the_sentinel_search_can_actually_find_something() {
    // Guards the tests above: a search that never matches would pass on an
    // empty file and prove nothing at all.
    let path = temp_db_path("control");
    std::fs::write(&path, format!("prefix {SENTINEL} suffix")).unwrap();

    let bytes = read_bytes(&path);
    remove_db(&path);

    assert!(contains(&bytes, SENTINEL), "the search itself is broken");
}
