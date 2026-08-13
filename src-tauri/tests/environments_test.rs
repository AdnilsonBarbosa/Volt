//! Environments, secrets and the send-time pipeline.
//!
//! These run against a real SQLite database and an in-memory vault, so they
//! cover the seam between the two without touching the OS credential store.

use volt_lib::auth::{ApiKeyLocation, AuthConfig, AuthType};
use volt_lib::http::types::{BodySpec, BodyType, RequestSpec};
use volt_lib::prepare::prepare;
use volt_lib::secrets::{SecretRef, SecretStore};
use volt_lib::storage::models::*;
use volt_lib::storage::{collections, environments, requests, workspaces, Db};

fn setup() -> (Db, SecretStore, Workspace) {
    let db = Db::open_in_memory().expect("database");
    let store = SecretStore::in_memory();
    let workspace = db
        .with_connection(|c| workspaces::ensure_default(c))
        .expect("workspace");
    (db, store, workspace)
}

fn variable(name: &str, value: &str, secret: bool, enabled: bool) -> EnvironmentVariable {
    EnvironmentVariable {
        id: new_id(),
        name: name.into(),
        value: value.into(),
        secret,
        enabled,
        sort_order: 0,
        // A test that supplies a value always means to write it.
        secret_dirty: true,
    }
}

fn spec(url: &str) -> RequestSpec {
    RequestSpec {
        id: "t".into(),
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
        timeout_ms: Some(30_000),
        follow_redirects: Some(true),
        digest: None,
    }
}

// ---------------------------------------------------------------------------
// Environments
// ---------------------------------------------------------------------------

#[test]
fn environments_are_created_renamed_and_listed_per_workspace() {
    let (db, store, workspace) = setup();

    let local = db
        .with_connection(|c| environments::create(c, &workspace.id, "Local"))
        .unwrap();
    db.with_connection(|c| environments::create(c, &workspace.id, "Production"))
        .unwrap();

    let all = db
        .with_connection(|c| environments::list(c, &workspace.id))
        .unwrap();
    assert_eq!(all.len(), 2);
    assert_eq!(all[0].name, "Local");

    let renamed = db
        .with_connection(|c| environments::rename(c, &local.id, "Local Dev"))
        .unwrap();
    assert_eq!(renamed.name, "Local Dev");

    // A second workspace starts empty.
    let other = db.with_connection(|c| workspaces::create(c, "Other")).unwrap();
    assert!(db
        .with_connection(|c| environments::list(c, &other.id))
        .unwrap()
        .is_empty());

    let _ = store;
}

#[test]
fn variables_round_trip_with_their_flags() {
    let (db, store, workspace) = setup();
    let env = db
        .with_connection(|c| environments::create(c, &workspace.id, "Local"))
        .unwrap();

    let saved = db
        .with_transaction(|tx| {
            environments::set_variables(
                tx,
                &store,
                &env.id,
                &[
                    variable("baseUrl", "http://localhost:8080", false, true),
                    variable("userId", "123", false, false),
                ],
            )
        })
        .unwrap();

    assert_eq!(saved.variables.len(), 2);
    assert_eq!(saved.variables[0].name, "baseUrl");
    assert_eq!(saved.variables[0].value, "http://localhost:8080");
    assert!(saved.variables[0].enabled);
    assert!(!saved.variables[1].enabled, "the disabled flag must survive");
}

#[test]
fn unnamed_rows_are_dropped() {
    let (db, store, workspace) = setup();
    let env = db
        .with_connection(|c| environments::create(c, &workspace.id, "Local"))
        .unwrap();

    // The editor always shows a trailing blank row.
    let saved = db
        .with_transaction(|tx| {
            environments::set_variables(
                tx,
                &store,
                &env.id,
                &[
                    variable("baseUrl", "http://localhost", false, true),
                    variable("   ", "", false, true),
                ],
            )
        })
        .unwrap();

    assert_eq!(saved.variables.len(), 1);
}

#[test]
fn deleting_an_environment_removes_its_secrets_from_the_vault() {
    let (db, store, workspace) = setup();
    let env = db
        .with_connection(|c| environments::create(c, &workspace.id, "Local"))
        .unwrap();

    db.with_transaction(|tx| {
        environments::set_variables(tx, &store, &env.id, &[variable("token", "s3cret", true, true)])
    })
    .unwrap();

    let reference = SecretRef::EnvironmentVariable {
        environment_id: env.id.clone(),
        name: "token".into(),
    };
    assert_eq!(store.get(&reference).unwrap().as_deref(), Some("s3cret"));

    db.with_transaction(|tx| environments::delete(tx, &store, &env.id))
        .unwrap();
    assert_eq!(store.get(&reference).unwrap(), None, "the secret outlived its environment");
}

#[test]
fn duplicating_an_environment_copies_its_secret_values() {
    let (db, store, workspace) = setup();
    let env = db
        .with_connection(|c| environments::create(c, &workspace.id, "Local"))
        .unwrap();

    db.with_transaction(|tx| {
        environments::set_variables(
            tx,
            &store,
            &env.id,
            &[
                variable("baseUrl", "http://localhost", false, true),
                variable("token", "s3cret", true, true),
            ],
        )
    })
    .unwrap();

    let copy = db
        .with_transaction(|tx| environments::duplicate(tx, &store, &env.id))
        .unwrap();

    assert_eq!(copy.name, "Local Copy");
    assert_ne!(copy.id, env.id);

    let copied = store
        .get(&SecretRef::EnvironmentVariable {
            environment_id: copy.id.clone(),
            name: "token".into(),
        })
        .unwrap();
    assert_eq!(copied.as_deref(), Some("s3cret"), "the copy must be usable on its own");
}

// ---------------------------------------------------------------------------
// Secrets
// ---------------------------------------------------------------------------

#[test]
fn a_secret_value_is_never_written_to_the_database() {
    let (db, store, workspace) = setup();
    let env = db
        .with_connection(|c| environments::create(c, &workspace.id, "Local"))
        .unwrap();

    db.with_transaction(|tx| {
        environments::set_variables(
            tx,
            &store,
            &env.id,
            &[variable("token", "super-secret-value", true, true)],
        )
    })
    .unwrap();

    // Straight at the column: nothing else is trustworthy here.
    let stored: String = db
        .with_connection(|conn| {
            Ok(conn.query_row(
                "SELECT value FROM environment_variables WHERE name = 'token'",
                [],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(stored, "", "the secret was written to SQLite");

    // And it is not handed to the frontend either.
    let listed = db
        .with_connection(|c| environments::get(c, &env.id))
        .unwrap();
    let serialized = serde_json::to_string(&listed).unwrap();
    assert!(
        !serialized.contains("super-secret-value"),
        "the secret reached the UI payload: {serialized}"
    );
    assert!(listed.variables[0].secret);
}

#[test]
fn saving_without_retyping_keeps_the_stored_secret() {
    let (db, store, workspace) = setup();
    let env = db
        .with_connection(|c| environments::create(c, &workspace.id, "Local"))
        .unwrap();

    db.with_transaction(|tx| {
        environments::set_variables(tx, &store, &env.id, &[variable("token", "original", true, true)])
    })
    .unwrap();

    // The UI sends back the masked row: same name, empty value, not dirty.
    let mut untouched = variable("token", "", true, true);
    untouched.secret_dirty = false;
    db.with_transaction(|tx| environments::set_variables(tx, &store, &env.id, &[untouched]))
        .unwrap();

    let value = store
        .get(&SecretRef::EnvironmentVariable {
            environment_id: env.id.clone(),
            name: "token".into(),
        })
        .unwrap();
    assert_eq!(
        value.as_deref(),
        Some("original"),
        "an untouched secret must not be blanked by saving the environment"
    );
}

#[test]
fn removing_a_variable_removes_its_secret() {
    let (db, store, workspace) = setup();
    let env = db
        .with_connection(|c| environments::create(c, &workspace.id, "Local"))
        .unwrap();

    db.with_transaction(|tx| {
        environments::set_variables(tx, &store, &env.id, &[variable("token", "s3cret", true, true)])
    })
    .unwrap();
    db.with_transaction(|tx| environments::set_variables(tx, &store, &env.id, &[]))
        .unwrap();

    let value = store
        .get(&SecretRef::EnvironmentVariable {
            environment_id: env.id.clone(),
            name: "token".into(),
        })
        .unwrap();
    assert_eq!(value, None);
}

// ---------------------------------------------------------------------------
// The send-time pipeline
// ---------------------------------------------------------------------------

#[test]
fn the_variable_set_reflects_enabled_rows_and_reads_secrets() {
    let (db, store, workspace) = setup();
    let env = db
        .with_connection(|c| environments::create(c, &workspace.id, "Local"))
        .unwrap();

    db.with_transaction(|tx| {
        environments::set_variables(
            tx,
            &store,
            &env.id,
            &[
                variable("baseUrl", "http://localhost:8080", false, true),
                variable("token", "s3cret", true, true),
                variable("unused", "x", false, false),
            ],
        )
    })
    .unwrap();

    let set = db
        .with_connection(|c| environments::variable_set(c, &store, &env.id))
        .unwrap();

    assert_eq!(set.get("baseUrl").unwrap().value, "http://localhost:8080");
    assert_eq!(set.get("token").unwrap().value, "s3cret", "secrets resolve at send time");
    assert!(set.get("token").unwrap().secret);
    assert!(set.get("unused").is_none(), "a disabled variable is out of scope");
}

#[test]
fn a_request_resolves_against_the_active_environment() {
    let (db, store, workspace) = setup();
    let env = db
        .with_connection(|c| environments::create(c, &workspace.id, "Local"))
        .unwrap();
    db.with_transaction(|tx| {
        environments::set_variables(
            tx,
            &store,
            &env.id,
            &[
                variable("baseUrl", "http://localhost:8080", false, true),
                variable("userId", "123", false, true),
            ],
        )
    })
    .unwrap();

    let set = db
        .with_connection(|c| environments::variable_set(c, &store, &env.id))
        .unwrap();
    let prepared = prepare(
        &spec("{{baseUrl}}/api/users/{{userId}}"),
        &AuthConfig::default(),
        &set,
    )
    .unwrap();

    assert_eq!(prepared.spec.url, "http://localhost:8080/api/users/123");
}

#[test]
fn switching_environments_changes_the_resolved_url_only() {
    let (db, store, workspace) = setup();

    let dev = db
        .with_connection(|c| environments::create(c, &workspace.id, "Development"))
        .unwrap();
    let prod = db
        .with_connection(|c| environments::create(c, &workspace.id, "Production"))
        .unwrap();

    db.with_transaction(|tx| {
        environments::set_variables(
            tx,
            &store,
            &dev.id,
            &[variable("baseUrl", "https://dev.example.com", false, true)],
        )?;
        environments::set_variables(
            tx,
            &store,
            &prod.id,
            &[variable("baseUrl", "https://api.example.com", false, true)],
        )
    })
    .unwrap();

    let request = spec("{{baseUrl}}/users");

    let dev_set = db
        .with_connection(|c| environments::variable_set(c, &store, &dev.id))
        .unwrap();
    let prod_set = db
        .with_connection(|c| environments::variable_set(c, &store, &prod.id))
        .unwrap();

    assert_eq!(
        prepare(&request, &AuthConfig::default(), &dev_set).unwrap().spec.url,
        "https://dev.example.com/users"
    );
    assert_eq!(
        prepare(&request, &AuthConfig::default(), &prod_set).unwrap().spec.url,
        "https://api.example.com/users"
    );
    assert_eq!(request.url, "{{baseUrl}}/users", "the request text is untouched");
}

#[test]
fn a_bearer_token_from_a_secret_variable_reaches_the_header() {
    let (db, store, workspace) = setup();
    let env = db
        .with_connection(|c| environments::create(c, &workspace.id, "Local"))
        .unwrap();
    db.with_transaction(|tx| {
        environments::set_variables(tx, &store, &env.id, &[variable("token", "test-token", true, true)])
    })
    .unwrap();

    let set = db
        .with_connection(|c| environments::variable_set(c, &store, &env.id))
        .unwrap();
    let config = AuthConfig {
        auth_type: AuthType::Bearer,
        token: "{{token}}".into(),
        ..Default::default()
    };

    let prepared = prepare(&spec("https://api.dev/users"), &config, &set).unwrap();
    let header = prepared
        .spec
        .headers
        .iter()
        .find(|h| h.key.eq_ignore_ascii_case("authorization"))
        .expect("an Authorization header");

    assert_eq!(header.value, "Bearer test-token");
    assert_eq!(
        prepared.secret_values,
        vec!["test-token".to_string()],
        "the resolved token must be flagged for scrubbing"
    );
}

#[test]
fn an_api_key_variable_reaches_the_query_string() {
    let (db, store, workspace) = setup();
    let env = db
        .with_connection(|c| environments::create(c, &workspace.id, "Local"))
        .unwrap();
    db.with_transaction(|tx| {
        environments::set_variables(tx, &store, &env.id, &[variable("apiKey", "k-secret", true, true)])
    })
    .unwrap();

    let set = db
        .with_connection(|c| environments::variable_set(c, &store, &env.id))
        .unwrap();
    let config = AuthConfig {
        auth_type: AuthType::ApiKey,
        api_key_name: "api_key".into(),
        api_key_value: "{{apiKey}}".into(),
        api_key_location: ApiKeyLocation::Query,
        ..Default::default()
    };

    let prepared = prepare(&spec("https://api.dev/users"), &config, &set).unwrap();
    let param = prepared
        .spec
        .params
        .iter()
        .find(|p| p.key == "api_key")
        .expect("the api key parameter");
    assert_eq!(param.value, "k-secret");
}

#[test]
fn an_unknown_variable_stops_the_request() {
    let (db, store, workspace) = setup();
    let env = db
        .with_connection(|c| environments::create(c, &workspace.id, "Local"))
        .unwrap();
    let set = db
        .with_connection(|c| environments::variable_set(c, &store, &env.id))
        .unwrap();

    let error = prepare(&spec("{{unknownVariable}}/x"), &AuthConfig::default(), &set).unwrap_err();
    assert_eq!(error.names, vec!["unknownVariable"]);
    assert_eq!(error.message(), "Unresolved variable: unknownVariable");
}

// ---------------------------------------------------------------------------
// Request auth storage
// ---------------------------------------------------------------------------

fn request_with_auth(collection_id: &str, auth: AuthConfig) -> RequestInput {
    RequestInput {
        collection_id: collection_id.into(),
        folder_id: None,
        name: "Secured".into(),
        method: "GET".into(),
        url: "https://api.dev/users".into(),
        params: vec![],
        headers: vec![],
        body: StoredBody::default(),
        settings: RequestSettings::default(),
        auth,
        tests: Default::default(),
    }
}

#[test]
fn a_literal_password_goes_to_the_vault_not_the_database() {
    let (db, store, workspace) = setup();
    let collection = db
        .with_connection(|c| collections::create(c, &workspace.id, "Test API", ""))
        .unwrap();

    let auth = AuthConfig {
        auth_type: AuthType::Basic,
        username: "volt".into(),
        password: "literal-password".into(),
        ..Default::default()
    };
    let saved = db
        .with_transaction(|tx| requests::create(tx, &store, &request_with_auth(&collection.id, auth)))
        .unwrap();

    let stored_column: String = db
        .with_connection(|conn| {
            Ok(conn.query_row(
                "SELECT auth FROM saved_requests WHERE id = ?1",
                rusqlite::params![saved.id],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    assert!(
        !stored_column.contains("literal-password"),
        "the password was written to SQLite: {stored_column}"
    );
    assert!(stored_column.contains("volt"), "the username should still be stored");

    // It is recoverable from the vault when the request is opened.
    let mut auth = saved.auth.clone();
    requests::load_auth_secrets(&store, &saved.id, &mut auth);
    assert_eq!(auth.password, "literal-password");
}

#[test]
fn a_variable_reference_in_auth_stays_in_the_database() {
    let (db, store, workspace) = setup();
    let collection = db
        .with_connection(|c| collections::create(c, &workspace.id, "Test API", ""))
        .unwrap();

    let auth = AuthConfig {
        auth_type: AuthType::Bearer,
        token: "{{token}}".into(),
        ..Default::default()
    };
    let saved = db
        .with_transaction(|tx| requests::create(tx, &store, &request_with_auth(&collection.id, auth)))
        .unwrap();

    // `{{token}}` is a reference, not a credential: it belongs in the row.
    assert_eq!(saved.auth.token, "{{token}}");
}

#[test]
fn deleting_a_request_removes_its_stored_credential() {
    let (db, store, workspace) = setup();
    let collection = db
        .with_connection(|c| collections::create(c, &workspace.id, "Test API", ""))
        .unwrap();

    let auth = AuthConfig {
        auth_type: AuthType::Bearer,
        token: "literal-token".into(),
        ..Default::default()
    };
    let saved = db
        .with_transaction(|tx| requests::create(tx, &store, &request_with_auth(&collection.id, auth)))
        .unwrap();

    let reference = SecretRef::RequestAuth {
        request_id: saved.id.clone(),
        field: "token".into(),
    };
    assert!(store.get(&reference).unwrap().is_some());

    db.with_connection(|c| requests::delete(c, &store, &saved.id))
        .unwrap();
    assert_eq!(store.get(&reference).unwrap(), None);
}

#[test]
fn deleting_a_collection_removes_the_credentials_inside_it() {
    let (db, store, workspace) = setup();
    let collection = db
        .with_connection(|c| collections::create(c, &workspace.id, "Test API", ""))
        .unwrap();

    let auth = AuthConfig {
        auth_type: AuthType::Bearer,
        token: "literal-token".into(),
        ..Default::default()
    };
    let saved = db
        .with_transaction(|tx| requests::create(tx, &store, &request_with_auth(&collection.id, auth)))
        .unwrap();

    let reference = SecretRef::RequestAuth {
        request_id: saved.id.clone(),
        field: "token".into(),
    };
    assert!(store.get(&reference).unwrap().is_some());

    db.with_transaction(|tx| collections::delete(tx, &store, &collection.id))
        .unwrap();
    assert_eq!(
        store.get(&reference).unwrap(),
        None,
        "the cascade left an orphaned credential in the vault"
    );
}

#[test]
fn duplicating_a_request_copies_its_credential() {
    let (db, store, workspace) = setup();
    let collection = db
        .with_connection(|c| collections::create(c, &workspace.id, "Test API", ""))
        .unwrap();

    let auth = AuthConfig {
        auth_type: AuthType::Bearer,
        token: "literal-token".into(),
        ..Default::default()
    };
    let saved = db
        .with_transaction(|tx| requests::create(tx, &store, &request_with_auth(&collection.id, auth)))
        .unwrap();

    let copy = db
        .with_transaction(|tx| requests::duplicate(tx, &store, &saved.id))
        .unwrap();

    let copied = store
        .get(&SecretRef::RequestAuth {
            request_id: copy.id.clone(),
            field: "token".into(),
        })
        .unwrap();
    assert_eq!(copied.as_deref(), Some("literal-token"));
}

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

#[test]
fn environments_survive_reopening_the_database() {
    let path = std::env::temp_dir().join(format!("volt-env-{}.db", new_id()));
    let store = SecretStore::in_memory();

    let (workspace_id, env_id) = {
        let db = Db::open(&path).expect("open");
        let ids = db
            .with_transaction(|tx| {
                let workspace = workspaces::ensure_default(tx)?;
                let env = environments::create(tx, &workspace.id, "Local")?;
                environments::set_variables(
                    tx,
                    &store,
                    &env.id,
                    &[
                        variable("baseUrl", "http://localhost:8080", false, true),
                        variable("token", "s3cret", true, true),
                    ],
                )?;
                crate_app_state_set(tx, &env.id)?;
                Ok((workspace.id, env.id))
            })
            .unwrap();
        ids
    };

    let db = Db::open(&path).expect("reopen");
    let all = db
        .with_connection(|c| environments::list(c, &workspace_id))
        .unwrap();

    assert_eq!(all.len(), 1);
    assert_eq!(all[0].name, "Local");
    assert_eq!(all[0].variables.len(), 2);
    assert_eq!(all[0].variables[0].value, "http://localhost:8080");
    assert!(all[0].variables[1].secret);
    assert_eq!(all[0].variables[1].value, "", "the secret stays out of SQLite");

    // The active selection is restored too.
    let active = db
        .with_connection(|c| volt_lib::storage::app_state::get(c, "activeEnvironmentId"))
        .unwrap();
    assert_eq!(active.as_deref(), Some(env_id.as_str()));

    drop(db);
    let _ = std::fs::remove_file(&path);
}

fn crate_app_state_set(
    conn: &rusqlite::Connection,
    env_id: &str,
) -> Result<(), volt_lib::storage::StorageError> {
    volt_lib::storage::app_state::set(conn, "activeEnvironmentId", env_id)
}

// ---------------------------------------------------------------------------
// Variable layers
//
// One active environment is only a constraint when it is the only place a
// value can live. These hold the order that makes it enough.
// ---------------------------------------------------------------------------

/// A workspace with two collections, for the case the layers exist to solve.
fn two_collections() -> (Db, SecretStore, String, String, String) {
    let (db, store, workspace) = setup();
    let a = db
        .with_connection(|c| collections::create(c, &workspace.id, "Collection A", ""))
        .unwrap();
    let b = db
        .with_connection(|c| collections::create(c, &workspace.id, "Collection B", ""))
        .unwrap();
    (db, store, workspace.id, a.id, b.id)
}

/// Sets one layer's variables from plain pairs.
fn put(db: &Db, store: &SecretStore, environment_id: &str, pairs: &[(&str, &str)]) {
    let variables: Vec<EnvironmentVariable> = pairs
        .iter()
        .enumerate()
        .map(|(index, (name, value))| EnvironmentVariable {
            id: new_id(),
            name: (*name).into(),
            value: (*value).into(),
            secret: false,
            enabled: true,
            sort_order: index as i64,
            secret_dirty: false,
        })
        .collect();

    db.with_connection(|c| environments::set_variables(c, store, environment_id, &variables))
        .unwrap();
}

#[test]
fn one_environment_is_enough_once_there_are_layers() {
    // Two collections, each with its own baseUrl, one shared environment, and
    // nothing to switch between them. This is the whole point.
    let (db, store, workspace, a, b) = two_collections();

    let globals = db.with_connection(|c| environments::globals(c, &workspace)).unwrap();
    put(&db, &store, &globals.id, &[("timeout", "30"), ("baseUrl", "https://fallback")]);

    let vars_a = db.with_connection(|c| environments::collection_variables(c, &a)).unwrap();
    put(&db, &store, &vars_a.id, &[("baseUrl", "https://a.dev")]);

    let vars_b = db.with_connection(|c| environments::collection_variables(c, &b)).unwrap();
    put(&db, &store, &vars_b.id, &[("baseUrl", "https://b.dev")]);

    let dev = db.with_connection(|c| environments::create(c, &workspace, "Dev")).unwrap();
    put(&db, &store, &dev.id, &[("token", "t-123")]);

    let resolve = |collection: &str| {
        db.with_connection(|c| {
            environments::layered_variable_set(
                c,
                &store,
                Some(&workspace),
                Some(collection),
                Some(&dev.id),
            )
        })
        .unwrap()
    };

    let for_a = resolve(&a);
    let for_b = resolve(&b);

    assert_eq!(for_a.get("baseUrl").unwrap().value, "https://a.dev");
    assert_eq!(for_b.get("baseUrl").unwrap().value, "https://b.dev");

    // And what is shared reaches both.
    assert_eq!(for_a.get("token").unwrap().value, "t-123");
    assert_eq!(for_b.get("token").unwrap().value, "t-123");
    assert_eq!(for_a.get("timeout").unwrap().value, "30");
}

#[test]
fn the_environment_beats_the_collection_which_beats_the_globals() {
    let (db, store, workspace, collection, _) = two_collections();

    let globals = db.with_connection(|c| environments::globals(c, &workspace)).unwrap();
    put(&db, &store, &globals.id, &[("who", "globals")]);

    let layer = db
        .with_connection(|c| environments::collection_variables(c, &collection))
        .unwrap();
    put(&db, &store, &layer.id, &[("who", "collection")]);

    let dev = db.with_connection(|c| environments::create(c, &workspace, "Dev")).unwrap();
    put(&db, &store, &dev.id, &[("who", "environment")]);

    let who = |c: Option<&str>, e: Option<&str>| {
        db.with_connection(|conn| {
            environments::layered_variable_set(conn, &store, Some(&workspace), c, e)
        })
        .unwrap()
        .get("who")
        .unwrap()
        .value
        .clone()
    };

    assert_eq!(who(None, None), "globals");
    assert_eq!(who(Some(&collection), None), "collection");
    assert_eq!(who(Some(&collection), Some(&dev.id)), "environment");
    assert_eq!(who(None, Some(&dev.id)), "environment");
}

#[test]
fn a_layer_that_was_never_used_contributes_nothing() {
    // A request sent before any of this was set up must still go out.
    let (db, store, workspace, collection, _) = two_collections();

    let set = db
        .with_connection(|c| {
            environments::layered_variable_set(c, &store, Some(&workspace), Some(&collection), None)
        })
        .unwrap();

    assert!(set.get("anything").is_none());
}

#[test]
fn the_layers_never_appear_in_the_environment_picker() {
    // They are layers under the selection, not things to select.
    let (db, _store, workspace, collection, _) = two_collections();

    db.with_connection(|c| environments::globals(c, &workspace)).unwrap();
    db.with_connection(|c| environments::collection_variables(c, &collection)).unwrap();
    db.with_connection(|c| environments::create(c, &workspace, "Dev")).unwrap();

    let listed = db.with_connection(|c| environments::list(c, &workspace)).unwrap();

    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].name, "Dev");
}

#[test]
fn asking_for_a_layer_twice_returns_the_same_one() {
    // Created on demand, so a second call must not make a second row and lose
    // whatever the first one held.
    let (db, store, workspace, collection, _) = two_collections();

    let first = db.with_connection(|c| environments::globals(c, &workspace)).unwrap();
    put(&db, &store, &first.id, &[("kept", "yes")]);
    let second = db.with_connection(|c| environments::globals(c, &workspace)).unwrap();

    assert_eq!(first.id, second.id);
    assert_eq!(second.variables.len(), 1);

    let a = db.with_connection(|c| environments::collection_variables(c, &collection)).unwrap();
    let b = db.with_connection(|c| environments::collection_variables(c, &collection)).unwrap();
    assert_eq!(a.id, b.id);
}

#[test]
fn a_secret_in_a_layer_still_comes_from_the_vault() {
    let (db, store, workspace, _, _) = two_collections();

    let globals = db.with_connection(|c| environments::globals(c, &workspace)).unwrap();
    db.with_connection(|c| {
        environments::set_variables(
            c,
            &store,
            &globals.id,
            &[EnvironmentVariable {
                id: new_id(),
                name: "apiKey".into(),
                value: "k-secret".into(),
                secret: true,
                enabled: true,
                sort_order: 0,
                secret_dirty: true,
            }],
        )
    })
    .unwrap();

    let stored = db.with_connection(|c| environments::variables_of(c, &globals.id)).unwrap();
    assert_eq!(stored[0].value, "", "a secret must not be in the database");

    let set = db
        .with_connection(|c| {
            environments::layered_variable_set(c, &store, Some(&workspace), None, None)
        })
        .unwrap();
    assert_eq!(set.get("apiKey").unwrap().value, "k-secret");
    assert!(set.get("apiKey").unwrap().secret);
}
