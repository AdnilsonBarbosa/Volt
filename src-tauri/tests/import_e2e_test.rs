//! End-to-end proof that an imported request is a working request.
//!
//! The TypeScript importers turn text into a tree; these tests take what that
//! tree becomes on the Rust side — stored rows — and actually send them, so the
//! claim "imported requests execute normally" is demonstrated rather than
//! assumed.
//!
//! The local half runs offline. The public half is `#[ignore]`d:
//!
//! ```text
//! cargo test --test import_e2e_test -- --ignored --nocapture
//! ```

use std::sync::OnceLock;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use volt_lib::auth::{AuthConfig, AuthType};
use volt_lib::http::engine::Engine;
use volt_lib::http::types::{BodySpec, BodyType, KeyValue, RequestSpec};
use volt_lib::prepare::prepare;
use volt_lib::secrets::SecretStore;
use volt_lib::storage::models::*;
use volt_lib::storage::{collections, environments, requests, workspaces, Db};
use volt_lib::variables::VariableSet;

fn store() -> &'static SecretStore {
    static STORE: OnceLock<SecretStore> = OnceLock::new();
    STORE.get_or_init(SecretStore::in_memory)
}

/// Echoes the request back as JSON so assertions can inspect what was sent.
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
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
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

fn kv(key: &str, value: &str) -> StoredKeyValue {
    StoredKeyValue {
        id: new_id(),
        key: key.into(),
        value: value.into(),
        description: None,
        enabled: true,
        kind: None,
    }
}

/// Turns a stored request into the spec the engine executes, exactly as the
/// command layer does.
fn to_spec(saved: &SavedRequest) -> RequestSpec {
    RequestSpec {
        id: saved.id.clone(),
        method: saved.method.clone(),
        url: saved.url.clone(),
        headers: saved
            .headers
            .iter()
            .map(|h| KeyValue {
                key: h.key.clone(),
                value: h.value.clone(),
                enabled: h.enabled,
                kind: None,
            })
            .collect(),
        params: saved
            .params
            .iter()
            .map(|p| KeyValue {
                key: p.key.clone(),
                value: p.value.clone(),
                enabled: p.enabled,
                kind: None,
            })
            .collect(),
        body: BodySpec {
            body_type: match saved.body.body_type.as_str() {
                "json" => BodyType::Json,
                "graphql" => BodyType::GraphQl,
                "text" => BodyType::Text,
                "form" => BodyType::Form,
                "urlencoded" => BodyType::UrlEncoded,
                _ => BodyType::None,
            },
            raw: Some(saved.body.raw.clone()),
            form: Some(
                saved
                    .body
                    .form
                    .iter()
                    .map(|f| KeyValue {
                        key: f.key.clone(),
                        value: f.value.clone(),
                        enabled: f.enabled,
                        kind: None,
                    })
                    .collect(),
            ),
            graphql_variables: Some(saved.body.graphql_variables.clone()),
        },
        timeout_ms: Some(saved.settings.timeout_ms),
        follow_redirects: Some(saved.settings.follow_redirects),
        digest: None,
    }
}

/// Mirrors what the cURL importer produces for a POST with bearer auth, then
/// stores it — the same rows the UI would write.
#[tokio::test]
async fn an_imported_curl_request_executes() {
    let addr = echo_server().await;
    let db = Db::open_in_memory().unwrap();

    let (saved, env_id) = db
        .with_transaction(|tx| {
            let workspace = workspaces::ensure_default(tx)?;
            let collection = collections::create(tx, &workspace.id, "Imported", "")?;

            // The importer writes {{baseUrl}} style URLs and configured auth.
            let environment = environments::create(tx, &workspace.id, "Imported env")?;
            environments::set_variables(
                tx,
                store(),
                &environment.id,
                &[
                    EnvironmentVariable {
                        id: new_id(),
                        name: "baseUrl".into(),
                        value: format!("http://{addr}"),
                        secret: false,
                        enabled: true,
                        sort_order: 0,
                        secret_dirty: false,
                    },
                    EnvironmentVariable {
                        id: new_id(),
                        name: "token".into(),
                        value: "imported-token".into(),
                        secret: true,
                        enabled: true,
                        sort_order: 1,
                        secret_dirty: true,
                    },
                ],
            )?;

            let saved = requests::create(
                tx,
                store(),
                &RequestInput {
                    collection_id: collection.id.clone(),
                    folder_id: None,
                    name: "Create user".into(),
                    method: "POST".into(),
                    url: "{{baseUrl}}/users".into(),
                    params: vec![],
                    headers: vec![kv("Content-Type", "application/json")],
                    body: StoredBody {
                        body_type: "json".into(),
                        raw: r#"{"name":"Test"}"#.into(),
                        form: vec![],
                        graphql_variables: String::new(),
                    },
                    settings: RequestSettings::default(),
                    auth: AuthConfig {
                        auth_type: AuthType::Bearer,
                        token: "{{token}}".into(),
                        ..Default::default()
                    },
                    tests: Default::default(),
                },
            )?;

            Ok((saved, environment.id))
        })
        .unwrap();

    // Reload from storage, the way opening the request in the editor would.
    let reloaded = db.with_connection(|c| requests::get(c, &saved.id)).unwrap();
    assert_eq!(reloaded.method, "POST");
    assert_eq!(reloaded.url, "{{baseUrl}}/users");

    let variables = db
        .with_connection(|c| environments::variable_set(c, store(), &env_id))
        .unwrap();

    let prepared = prepare(&to_spec(&reloaded), &reloaded.auth, &variables)
        .expect("every variable should resolve");

    let result = Engine::new()
        .execute_scrubbed(prepared.spec, &prepared.secret_values)
        .await;

    assert!(result.error.is_none(), "the imported request failed: {:?}", result.error);
    assert_eq!(result.status, Some(200));

    let echo: serde_json::Value = serde_json::from_str(&result.body).unwrap();
    assert!(
        echo["requestLine"].as_str().unwrap().starts_with("POST /users"),
        "request line: {}",
        echo["requestLine"]
    );
    // The token was sent — the server saw an Authorization header — but the
    // engine masks a secret's value on the way back, so the echoed body shows
    // the mask rather than the credential. That masking is the point of
    // `secret_leak_test`; here it is enough that the header arrived at all.
    let authorization = echo["headers"]["authorization"].as_str().unwrap();
    assert!(
        authorization.starts_with("Bearer "),
        "the imported token was not sent: {authorization}"
    );
    assert!(
        !authorization.contains("imported-token"),
        "a secret must not survive into the response shown to the user"
    );

    assert_eq!(echo["headers"]["content-type"], "application/json");
    assert_eq!(echo["body"], r#"{"name":"Test"}"#);
}

/// An OpenAPI import produces `{{baseUrl}}/path` plus a query parameter table.
#[tokio::test]
async fn an_imported_openapi_request_executes() {
    let addr = echo_server().await;
    let db = Db::open_in_memory().unwrap();

    let (saved, env_id) = db
        .with_transaction(|tx| {
            let workspace = workspaces::ensure_default(tx)?;
            let collection = collections::create(tx, &workspace.id, "Items API", "")?;
            let environment = environments::create(tx, &workspace.id, "Items env")?;

            environments::set_variables(
                tx,
                store(),
                &environment.id,
                &[EnvironmentVariable {
                    id: new_id(),
                    name: "baseUrl".into(),
                    value: format!("http://{addr}"),
                    secret: false,
                    enabled: true,
                    sort_order: 0,
                    secret_dirty: false,
                }],
            )?;

            let saved = requests::create(
                tx,
                store(),
                &RequestInput {
                    collection_id: collection.id.clone(),
                    folder_id: None,
                    name: "List items".into(),
                    method: "GET".into(),
                    url: "{{baseUrl}}/items".into(),
                    params: vec![kv("page", "2")],
                    headers: vec![],
                    body: StoredBody::default(),
                    settings: RequestSettings::default(),
                    auth: AuthConfig::default(),
                    tests: Default::default(),
                },
            )?;

            Ok((saved, environment.id))
        })
        .unwrap();

    let reloaded = db.with_connection(|c| requests::get(c, &saved.id)).unwrap();
    let variables = db
        .with_connection(|c| environments::variable_set(c, store(), &env_id))
        .unwrap();

    let prepared = prepare(&to_spec(&reloaded), &reloaded.auth, &variables).unwrap();
    let result = Engine::new().execute(prepared.spec).await;

    assert!(result.error.is_none(), "unexpected error: {:?}", result.error);
    let echo: serde_json::Value = serde_json::from_str(&result.body).unwrap();
    let line = echo["requestLine"].as_str().unwrap();
    assert!(line.starts_with("GET /items?"), "request line: {line}");
    assert!(line.contains("page=2"), "request line: {line}");
}

/// A Postman import with an API key in the query string.
#[tokio::test]
async fn an_imported_request_with_an_api_key_executes() {
    let addr = echo_server().await;
    let db = Db::open_in_memory().unwrap();

    let saved = db
        .with_transaction(|tx| {
            let workspace = workspaces::ensure_default(tx)?;
            let collection = collections::create(tx, &workspace.id, "Shop", "")?;

            requests::create(
                tx,
                store(),
                &RequestInput {
                    collection_id: collection.id.clone(),
                    folder_id: None,
                    name: "List products".into(),
                    method: "GET".into(),
                    url: format!("http://{addr}/products"),
                    params: vec![],
                    headers: vec![],
                    body: StoredBody::default(),
                    settings: RequestSettings::default(),
                    auth: AuthConfig {
                        auth_type: AuthType::ApiKey,
                        api_key_name: "api_key".into(),
                        api_key_value: "k-123".into(),
                        api_key_location: volt_lib::auth::ApiKeyLocation::Query,
                        ..Default::default()
                    },
                    tests: Default::default(),
                },
            )
        })
        .unwrap();

    let reloaded = db.with_connection(|c| requests::get(c, &saved.id)).unwrap();

    // The literal key went to the vault, so load it back before sending.
    let mut auth = reloaded.auth.clone();
    requests::load_auth_secrets(store(), &reloaded.id, &mut auth);

    let prepared = prepare(&to_spec(&reloaded), &auth, &VariableSet::new()).unwrap();
    let result = Engine::new()
        .execute_scrubbed(prepared.spec, &prepared.secret_values)
        .await;

    assert!(result.error.is_none(), "unexpected error: {:?}", result.error);
    let echo: serde_json::Value = serde_json::from_str(&result.body).unwrap();
    assert!(
        echo["requestLine"].as_str().unwrap().contains("api_key=k-123"),
        "request line: {}",
        echo["requestLine"]
    );
}

/// The reported scenario: a Postman collection using `{{tipoDocumentoId}}`.
///
/// Proves the fix end to end — the stored request keeps its template, and the
/// bytes that reach the socket carry the resolved value.
#[tokio::test]
async fn a_postman_style_template_resolves_on_the_wire() {
    let addr = echo_server().await;
    let db = Db::open_in_memory().unwrap();

    let (saved, env_id) = db
        .with_transaction(|tx| {
            let workspace = workspaces::ensure_default(tx)?;
            let collection = collections::create(tx, &workspace.id, "Documentos", "")?;

            // What the Postman importer writes: collection variables as an
            // environment, requests still holding their templates.
            let environment = environments::create(tx, &workspace.id, "Documentos variables")?;
            environments::set_variables(
                tx,
                store(),
                &environment.id,
                &[
                    EnvironmentVariable {
                        id: new_id(),
                        name: "baseUrl".into(),
                        value: format!("http://{addr}"),
                        secret: false,
                        enabled: true,
                        sort_order: 0,
                        secret_dirty: false,
                    },
                    EnvironmentVariable {
                        id: new_id(),
                        name: "tipoDocumentoId".into(),
                        value: "10".into(),
                        secret: false,
                        enabled: true,
                        sort_order: 1,
                        secret_dirty: false,
                    },
                ],
            )?;

            let saved = requests::create(
                tx,
                store(),
                &RequestInput {
                    collection_id: collection.id.clone(),
                    folder_id: None,
                    name: "Get tipo documento".into(),
                    method: "POST".into(),
                    url: "{{baseUrl}}/tipos-documento/{{tipoDocumentoId}}".into(),
                    params: vec![kv("tipo", "{{tipoDocumentoId}}")],
                    headers: vec![
                        kv("X-Tipo-Documento", "{{tipoDocumentoId}}"),
                        kv("Content-Type", "application/json"),
                    ],
                    body: StoredBody {
                        body_type: "json".into(),
                        raw: r#"{"tipoDocumento":"{{tipoDocumentoId}}"}"#.into(),
                        form: vec![],
                        graphql_variables: String::new(),
                    },
                    settings: RequestSettings::default(),
                    auth: AuthConfig::default(),
                    tests: Default::default(),
                },
            )?;

            Ok((saved, environment.id))
        })
        .unwrap();

    // The stored row must still hold the template.
    let reloaded = db.with_connection(|c| requests::get(c, &saved.id)).unwrap();
    assert_eq!(
        reloaded.url, "{{baseUrl}}/tipos-documento/{{tipoDocumentoId}}",
        "the saved request must keep its template"
    );
    assert_eq!(reloaded.headers[0].value, "{{tipoDocumentoId}}");

    let variables = db
        .with_connection(|c| environments::variable_set(c, store(), &env_id))
        .unwrap();

    let prepared = prepare(&to_spec(&reloaded), &reloaded.auth, &variables)
        .expect("every variable must resolve");
    let result = Engine::new().execute(prepared.spec).await;

    assert!(result.error.is_none(), "unexpected error: {:?}", result.error);

    let echo: serde_json::Value = serde_json::from_str(&result.body).unwrap();
    let request_line = echo["requestLine"].as_str().unwrap();
    let sent = format!("{} {} {}", request_line, echo["headers"], echo["body"]);

    // Nothing that went out may still be a template.
    assert!(
        !sent.contains("{{"),
        "a template reached the network: {sent}"
    );

    assert!(
        request_line.contains("/tipos-documento/10"),
        "the path did not resolve: {request_line}"
    );
    assert!(request_line.contains("tipo=10"), "the param did not resolve: {request_line}");
    assert_eq!(echo["headers"]["x-tipo-documento"], "10");
    assert_eq!(echo["body"], r#"{"tipoDocumento":"10"}"#);
}

/// A referenced variable that nothing defines must stop the request, not go out
/// as literal text.
#[tokio::test]
async fn an_undefined_template_is_refused_rather_than_sent() {
    let db = Db::open_in_memory().unwrap();

    let (saved, env_id) = db
        .with_transaction(|tx| {
            let workspace = workspaces::ensure_default(tx)?;
            let collection = collections::create(tx, &workspace.id, "Documentos", "")?;
            let environment = environments::create(tx, &workspace.id, "Partial")?;

            environments::set_variables(
                tx,
                store(),
                &environment.id,
                &[EnvironmentVariable {
                    id: new_id(),
                    name: "baseUrl".into(),
                    value: "http://127.0.0.1:59999".into(),
                    secret: false,
                    enabled: true,
                    sort_order: 0,
                    secret_dirty: false,
                }],
            )?;

            let saved = requests::create(
                tx,
                store(),
                &RequestInput {
                    collection_id: collection.id.clone(),
                    folder_id: None,
                    name: "Missing variable".into(),
                    method: "GET".into(),
                    url: "{{baseUrl}}/tipos/{{tipoDocumentoId}}".into(),
                    params: vec![],
                    headers: vec![],
                    body: StoredBody::default(),
                    settings: RequestSettings::default(),
                    auth: AuthConfig::default(),
                    tests: Default::default(),
                },
            )?;

            Ok((saved, environment.id))
        })
        .unwrap();

    let reloaded = db.with_connection(|c| requests::get(c, &saved.id)).unwrap();
    let variables = db
        .with_connection(|c| environments::variable_set(c, store(), &env_id))
        .unwrap();

    let error = prepare(&to_spec(&reloaded), &reloaded.auth, &variables)
        .expect_err("an undefined variable must stop the request");

    assert_eq!(error.names, vec!["tipoDocumentoId"]);
    assert!(error.message().contains("tipoDocumentoId"));
}

/// The same flow against a public endpoint, for a genuine network check.
#[tokio::test]
#[ignore = "requires internet"]
async fn an_imported_request_executes_against_a_public_api() {
    let db = Db::open_in_memory().unwrap();

    let (saved, env_id) = db
        .with_transaction(|tx| {
            let workspace = workspaces::ensure_default(tx)?;
            let collection = collections::create(tx, &workspace.id, "Imported", "")?;
            let environment = environments::create(tx, &workspace.id, "Public")?;

            environments::set_variables(
                tx,
                store(),
                &environment.id,
                &[
                    EnvironmentVariable {
                        id: new_id(),
                        name: "baseUrl".into(),
                        value: "https://httpbin.org".into(),
                        secret: false,
                        enabled: true,
                        sort_order: 0,
                        secret_dirty: false,
                    },
                    EnvironmentVariable {
                        id: new_id(),
                        name: "token".into(),
                        value: "imported-token".into(),
                        secret: true,
                        enabled: true,
                        sort_order: 1,
                        secret_dirty: true,
                    },
                ],
            )?;

            let saved = requests::create(
                tx,
                store(),
                &RequestInput {
                    collection_id: collection.id.clone(),
                    folder_id: None,
                    name: "Bearer check".into(),
                    method: "GET".into(),
                    url: "{{baseUrl}}/bearer".into(),
                    params: vec![],
                    headers: vec![],
                    body: StoredBody::default(),
                    settings: RequestSettings::default(),
                    auth: AuthConfig {
                        auth_type: AuthType::Bearer,
                        token: "{{token}}".into(),
                        ..Default::default()
                    },
                    tests: Default::default(),
                },
            )?;

            Ok((saved, environment.id))
        })
        .unwrap();

    let reloaded = db.with_connection(|c| requests::get(c, &saved.id)).unwrap();
    let variables = db
        .with_connection(|c| environments::variable_set(c, store(), &env_id))
        .unwrap();

    let prepared = prepare(&to_spec(&reloaded), &reloaded.auth, &variables).unwrap();
    let result = Engine::new()
        .execute_scrubbed(prepared.spec, &prepared.secret_values)
        .await;

    assert!(result.error.is_none(), "request failed: {:?}", result.error);
    assert_eq!(result.status, Some(200), "body: {}", result.body);

    // httpbin echoes the token it received, proving the header went out.
    assert!(
        result.body.contains("imported-token"),
        "the bearer token did not reach the server: {}",
        result.body
    );
    println!("public API returned {:?} for an imported request", result.status);
}
