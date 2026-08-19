//! OAuth 2.0 against a real token endpoint.
//!
//! The endpoint is a local TCP server, so these run offline and deterministically.
//! What the pure unit tests cannot show is here: that a token is actually
//! fetched, cached, refreshed, and dropped when the server stops accepting it.

use std::sync::{Arc, Mutex};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use fogo_lib::auth::{AuthConfig, AuthType};
use fogo_lib::oauth::{self, ClientAuth, Grant, OAuth2Config, TokenStore};
use fogo_lib::variables::VariableSet;

/// Everything the fake authorization server saw, so a test can assert on the
/// request rather than only on the token that came back.
#[derive(Default)]
struct Seen {
    bodies: Vec<String>,
    authorizations: Vec<Option<String>>,
}

type Log = Arc<Mutex<Seen>>;

/// A token endpoint that answers with `answers[n]` for the n-th call, reusing
/// the last one once they run out.
async fn token_server(answers: Vec<(u16, String)>) -> (String, Log) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let log: Log = Arc::new(Mutex::new(Seen::default()));
    let sink = log.clone();

    tokio::spawn(async move {
        let mut call = 0usize;
        loop {
            let Ok((mut sock, _)) = listener.accept().await else {
                break;
            };

            let (status, body) = answers[call.min(answers.len() - 1)].clone();
            call += 1;
            let sink = sink.clone();

            tokio::spawn(async move {
                let mut buf = vec![0u8; 65536];
                let Ok(n) = sock.read(&mut buf).await else {
                    return;
                };
                let request = String::from_utf8_lossy(&buf[..n]).to_string();

                if let Ok(mut seen) = sink.lock() {
                    seen.bodies.push(
                        request
                            .split_once("\r\n\r\n")
                            .map(|(_, b)| b.to_string())
                            .unwrap_or_default(),
                    );
                    seen.authorizations.push(
                        request
                            .lines()
                            .find_map(|line| {
                                line.split_once(':')
                                    .filter(|(k, _)| k.trim().eq_ignore_ascii_case("authorization"))
                            })
                            .map(|(_, v)| v.trim().to_string()),
                    );
                }

                let response = format!(
                    "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = sock.write_all(response.as_bytes()).await;
                let _ = sock.shutdown().await;
            });
        }
    });

    (addr.to_string(), log)
}

fn ok(body: &str) -> (u16, String) {
    (200, body.to_string())
}

fn client() -> reqwest::Client {
    reqwest::Client::builder().build().unwrap()
}

fn auth(addr: &str, patch: impl FnOnce(&mut OAuth2Config)) -> AuthConfig {
    let mut oauth2 = OAuth2Config {
        grant: Grant::ClientCredentials,
        token_url: format!("http://{addr}/token"),
        client_id: "fogo".into(),
        client_secret: "s3cret".into(),
        ..Default::default()
    };
    patch(&mut oauth2);

    AuthConfig {
        auth_type: AuthType::OAuth2,
        oauth2,
        ..Default::default()
    }
}

fn calls(log: &Log) -> usize {
    log.lock().unwrap().bodies.len()
}

#[tokio::test]
async fn a_client_credentials_token_is_fetched_and_used() {
    let (addr, log) = token_server(vec![ok(
        r#"{"access_token":"at-1","token_type":"Bearer","expires_in":3600}"#,
    )])
    .await;

    let store = TokenStore::new();
    let resolved = oauth::resolve(&client(), &store, &auth(&addr, |_| {}), &VariableSet::new())
        .await
        .unwrap();

    assert_eq!(resolved.token, "at-1");
    assert_eq!(calls(&log), 1);

    let body = log.lock().unwrap().bodies[0].clone();
    assert!(body.contains("grant_type=client_credentials"), "got {body}");
    assert!(body.contains("client_id=fogo"));
    assert!(body.contains("client_secret=s3cret"));
}

#[tokio::test]
async fn the_resolved_config_produces_a_bearer_header() {
    let (addr, _) = token_server(vec![ok(r#"{"access_token":"at-1","expires_in":3600}"#)]).await;
    let store = TokenStore::new();

    let resolved = oauth::resolve(&client(), &store, &auth(&addr, |_| {}), &VariableSet::new())
        .await
        .unwrap();

    assert_eq!(
        fogo_lib::auth::apply(&resolved),
        fogo_lib::auth::AuthOutcome::Header {
            name: "Authorization".into(),
            value: "Bearer at-1".into(),
        }
    );
}

#[tokio::test]
async fn a_cached_token_is_reused_rather_than_fetched_again() {
    let (addr, log) = token_server(vec![ok(r#"{"access_token":"at-1","expires_in":3600}"#)]).await;
    let store = TokenStore::new();
    let config = auth(&addr, |_| {});

    for _ in 0..3 {
        let resolved = oauth::resolve(&client(), &store, &config, &VariableSet::new())
            .await
            .unwrap();
        assert_eq!(resolved.token, "at-1");
    }

    assert_eq!(calls(&log), 1, "the token endpoint should be called once");
}

#[tokio::test]
async fn an_expired_token_is_refreshed_with_its_refresh_token() {
    let (addr, log) = token_server(vec![
        ok(r#"{"access_token":"at-1","expires_in":0,"refresh_token":"rt-1"}"#),
        ok(r#"{"access_token":"at-2","expires_in":3600}"#),
    ])
    .await;

    let store = TokenStore::new();
    let config = auth(&addr, |_| {});

    let first = oauth::resolve(&client(), &store, &config, &VariableSet::new())
        .await
        .unwrap();
    assert_eq!(first.token, "at-1");

    let second = oauth::resolve(&client(), &store, &config, &VariableSet::new())
        .await
        .unwrap();
    assert_eq!(second.token, "at-2", "the expired token must not be reused");

    assert_eq!(calls(&log), 2);
    let refresh_body = log.lock().unwrap().bodies[1].clone();
    assert!(refresh_body.contains("grant_type=refresh_token"), "got {refresh_body}");
    assert!(refresh_body.contains("refresh_token=rt-1"));
}

#[tokio::test]
async fn a_refresh_token_the_server_did_not_reissue_is_kept() {
    // Servers commonly omit `refresh_token` on a refresh, meaning "keep yours".
    // Dropping it would force a fresh sign-in on the next expiry.
    let (addr, log) = token_server(vec![
        ok(r#"{"access_token":"at-1","expires_in":0,"refresh_token":"rt-1"}"#),
        ok(r#"{"access_token":"at-2","expires_in":0}"#),
        ok(r#"{"access_token":"at-3","expires_in":3600}"#),
    ])
    .await;

    let store = TokenStore::new();
    let config = auth(&addr, |_| {});

    for _ in 0..3 {
        oauth::resolve(&client(), &store, &config, &VariableSet::new())
            .await
            .unwrap();
    }

    assert_eq!(calls(&log), 3);
    let third = log.lock().unwrap().bodies[2].clone();
    assert!(third.contains("refresh_token=rt-1"), "got {third}");
}

#[tokio::test]
async fn an_expired_token_without_a_refresh_token_is_fetched_afresh() {
    let (addr, log) = token_server(vec![
        ok(r#"{"access_token":"at-1","expires_in":0}"#),
        ok(r#"{"access_token":"at-2","expires_in":3600}"#),
    ])
    .await;

    let store = TokenStore::new();
    let config = auth(&addr, |_| {});

    oauth::resolve(&client(), &store, &config, &VariableSet::new())
        .await
        .unwrap();
    let second = oauth::resolve(&client(), &store, &config, &VariableSet::new())
        .await
        .unwrap();

    assert_eq!(second.token, "at-2");
    let body = log.lock().unwrap().bodies[1].clone();
    assert!(body.contains("grant_type=client_credentials"), "got {body}");
}

#[tokio::test]
async fn basic_client_authentication_puts_the_secret_in_the_header() {
    let (addr, log) = token_server(vec![ok(r#"{"access_token":"at-1","expires_in":3600}"#)]).await;
    let store = TokenStore::new();

    oauth::resolve(
        &client(),
        &store,
        &auth(&addr, |c| c.client_auth = ClientAuth::Basic),
        &VariableSet::new(),
    )
    .await
    .unwrap();

    let seen = log.lock().unwrap();
    // "fogo:s3cret" in base64.
    assert_eq!(seen.authorizations[0].as_deref(), Some("Basic Zm9nbzpzM2NyZXQ="));
    assert!(!seen.bodies[0].contains("client_secret"));
}

#[tokio::test]
async fn the_password_grant_sends_the_users_credentials() {
    let (addr, log) = token_server(vec![ok(r#"{"access_token":"at-1","expires_in":3600}"#)]).await;
    let store = TokenStore::new();

    let mut config = auth(&addr, |c| c.grant = Grant::Password);
    config.username = "ana".into();
    config.password = "hunter2".into();

    let resolved = oauth::resolve(&client(), &store, &config, &VariableSet::new())
        .await
        .unwrap();

    assert_eq!(resolved.token, "at-1");
    let body = log.lock().unwrap().bodies[0].clone();
    assert!(body.contains("grant_type=password"), "got {body}");
    assert!(body.contains("username=ana"));
    assert!(body.contains("password=hunter2"));
}

#[tokio::test]
async fn variables_are_resolved_in_the_oauth_settings() {
    let (addr, log) = token_server(vec![ok(r#"{"access_token":"at-1","expires_in":3600}"#)]).await;
    let store = TokenStore::new();

    let mut variables = VariableSet::new();
    variables.insert("authHost", &addr, false);
    variables.insert("clientSecret", "from-the-vault", true);

    let config = auth(&addr, |c| {
        c.token_url = "http://{{authHost}}/token".into();
        c.client_secret = "{{clientSecret}}".into();
    });

    let resolved = oauth::resolve(&client(), &store, &config, &variables)
        .await
        .unwrap();

    assert_eq!(resolved.token, "at-1");
    assert_eq!(calls(&log), 1);
    assert!(log.lock().unwrap().bodies[0].contains("client_secret=from-the-vault"));
}

#[tokio::test]
async fn an_undefined_variable_is_refused_before_the_token_call() {
    let (addr, log) = token_server(vec![ok(r#"{"access_token":"at-1"}"#)]).await;
    let store = TokenStore::new();

    let config = auth(&addr, |c| c.client_secret = "{{missing}}".into());
    let error = oauth::resolve(&client(), &store, &config, &VariableSet::new())
        .await
        .unwrap_err();

    assert!(error.contains("missing"), "got {error}");
    assert_eq!(calls(&log), 0, "nothing should have been sent");
}

#[tokio::test]
async fn a_refused_token_request_reports_the_servers_reason() {
    let (addr, _) = token_server(vec![(
        400,
        r#"{"error":"invalid_client","error_description":"Wrong secret"}"#.to_string(),
    )])
    .await;

    let store = TokenStore::new();
    let error = oauth::resolve(&client(), &store, &auth(&addr, |_| {}), &VariableSet::new())
        .await
        .unwrap_err();

    assert!(error.contains("invalid_client"), "got {error}");
    assert!(error.contains("Wrong secret"));
}

#[tokio::test]
async fn a_failed_token_request_is_not_cached() {
    let (addr, log) = token_server(vec![
        (400, r#"{"error":"temporarily_unavailable"}"#.to_string()),
        ok(r#"{"access_token":"at-1","expires_in":3600}"#),
    ])
    .await;

    let store = TokenStore::new();
    let config = auth(&addr, |_| {});

    assert!(oauth::resolve(&client(), &store, &config, &VariableSet::new())
        .await
        .is_err());
    assert!(store.is_empty(), "a failure must not poison the cache");

    let second = oauth::resolve(&client(), &store, &config, &VariableSet::new())
        .await
        .unwrap();
    assert_eq!(second.token, "at-1");
    assert_eq!(calls(&log), 2);
}

#[tokio::test]
async fn two_different_clients_do_not_share_a_token() {
    let (addr, log) = token_server(vec![
        ok(r#"{"access_token":"at-a","expires_in":3600}"#),
        ok(r#"{"access_token":"at-b","expires_in":3600}"#),
    ])
    .await;

    let store = TokenStore::new();
    let first = oauth::resolve(&client(), &store, &auth(&addr, |_| {}), &VariableSet::new())
        .await
        .unwrap();
    let second = oauth::resolve(
        &client(),
        &store,
        &auth(&addr, |c| c.client_id = "other".into()),
        &VariableSet::new(),
    )
    .await
    .unwrap();

    assert_eq!(first.token, "at-a");
    assert_eq!(second.token, "at-b");
    assert_eq!(calls(&log), 2);
    assert_eq!(store.len(), 2);
}

#[tokio::test]
async fn the_authorization_code_grant_asks_for_a_sign_in_rather_than_guessing() {
    let (addr, log) = token_server(vec![ok(r#"{"access_token":"at-1"}"#)]).await;
    let store = TokenStore::new();

    let error = oauth::resolve(
        &client(),
        &store,
        &auth(&addr, |c| c.grant = Grant::AuthorizationCode),
        &VariableSet::new(),
    )
    .await
    .unwrap_err();

    assert!(error.contains("Get New Access Token"), "got {error}");
    assert_eq!(calls(&log), 0);
}

#[tokio::test]
async fn a_non_oauth_config_is_handed_straight_back() {
    let store = TokenStore::new();
    let bearer = AuthConfig {
        auth_type: AuthType::Bearer,
        token: "typed-by-hand".into(),
        ..Default::default()
    };

    let resolved = oauth::resolve(&client(), &store, &bearer, &VariableSet::new())
        .await
        .unwrap();

    assert_eq!(resolved, bearer);
    assert!(store.is_empty());
}

#[tokio::test]
async fn a_token_dropped_after_a_rejection_is_fetched_again() {
    // What `execute_request` does when the API answers 401: forget the cached
    // token so the next send does not repeat the same failure forever.
    let (addr, log) = token_server(vec![
        ok(r#"{"access_token":"at-1","expires_in":3600}"#),
        ok(r#"{"access_token":"at-2","expires_in":3600}"#),
    ])
    .await;

    let store = TokenStore::new();
    let config = auth(&addr, |_| {});
    let variables = VariableSet::new();

    oauth::resolve(&client(), &store, &config, &variables).await.unwrap();

    let key = oauth::key_for(&config, &variables).expect("an oauth config has a cache key");
    store.forget(&key);

    let again = oauth::resolve(&client(), &store, &config, &variables)
        .await
        .unwrap();
    assert_eq!(again.token, "at-2");
    assert_eq!(calls(&log), 2);
}
