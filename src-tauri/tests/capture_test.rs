//! Persisting a value captured from a response into an environment.
//!
//! The rules this covers are the ones a user notices when they break: capturing
//! the same variable twice must not grow a second row, a captured secret must
//! not land in the database, and a capture must not disturb the variables
//! sitting beside it.

use volt_lib::secrets::{SecretRef, SecretStore};
use volt_lib::storage::models::*;
use volt_lib::storage::{environments, workspaces, Db};

fn setup() -> (Db, SecretStore, Environment) {
    let db = Db::open_in_memory().expect("database");
    let store = SecretStore::in_memory();
    let workspace = db
        .with_connection(|c| workspaces::ensure_default(c))
        .expect("workspace");
    let environment = db
        .with_connection(|c| environments::create(c, &workspace.id, "Dev"))
        .expect("environment");
    (db, store, environment)
}

fn variable(name: &str, value: &str, secret: bool) -> EnvironmentVariable {
    EnvironmentVariable {
        id: new_id(),
        name: name.into(),
        value: value.into(),
        secret,
        enabled: true,
        sort_order: 0,
        secret_dirty: true,
    }
}

fn upsert(
    db: &Db,
    store: &SecretStore,
    env: &str,
    name: &str,
    value: &str,
    secret: bool,
) -> Environment {
    db.with_connection(|c| environments::upsert_variable(c, store, env, name, value, secret))
        .expect("upsert")
}

#[test]
fn capturing_a_new_variable_adds_it() {
    let (db, store, env) = setup();

    let updated = upsert(&db, &store, &env.id, "token", "ABC123", false);

    let found = updated.variables.iter().find(|v| v.name == "token").unwrap();
    assert_eq!(found.value, "ABC123");
    assert!(found.enabled, "a captured variable must be usable at once");
}

#[test]
fn capturing_the_same_name_twice_updates_one_row() {
    let (db, store, env) = setup();

    upsert(&db, &store, &env.id, "token", "first", false);
    upsert(&db, &store, &env.id, "token", "second", false);
    let updated = upsert(&db, &store, &env.id, "token", "third", false);

    let matching: Vec<_> = updated.variables.iter().filter(|v| v.name == "token").collect();
    assert_eq!(matching.len(), 1, "captures must not accumulate duplicates");
    assert_eq!(matching[0].value, "third");
}

#[test]
fn a_captured_secret_never_reaches_the_database() {
    let (db, store, env) = setup();

    let updated = upsert(&db, &store, &env.id, "token", "SENTINEL_TOKEN_42", true);

    let row = updated.variables.iter().find(|v| v.name == "token").unwrap();
    assert!(row.secret);
    assert_eq!(row.value, "", "the column must stay empty for a secret");

    // The real value is in the vault, and only there.
    let stored = store
        .get(&SecretRef::EnvironmentVariable {
            environment_id: env.id.clone(),
            name: "token".into(),
        })
        .expect("vault read");
    assert_eq!(stored.as_deref(), Some("SENTINEL_TOKEN_42"));
}

#[test]
fn re_capturing_a_secret_replaces_the_stored_value() {
    let (db, store, env) = setup();

    upsert(&db, &store, &env.id, "token", "old", true);
    upsert(&db, &store, &env.id, "token", "new", true);

    let stored = store
        .get(&SecretRef::EnvironmentVariable {
            environment_id: env.id.clone(),
            name: "token".into(),
        })
        .expect("vault read");
    assert_eq!(stored.as_deref(), Some("new"));
}

#[test]
fn downgrading_a_secret_to_plain_clears_the_vault_entry() {
    let (db, store, env) = setup();

    upsert(&db, &store, &env.id, "token", "secret-value", true);
    upsert(&db, &store, &env.id, "token", "plain-value", false);

    let reference = SecretRef::EnvironmentVariable {
        environment_id: env.id.clone(),
        name: "token".into(),
    };
    assert_eq!(
        store.get(&reference).expect("vault read"),
        None,
        "a stale credential must not survive the downgrade"
    );

    let updated = db
        .with_connection(|c| environments::get(c, &env.id))
        .expect("environment");
    let row = updated.variables.iter().find(|v| v.name == "token").unwrap();
    assert!(!row.secret);
    assert_eq!(row.value, "plain-value");
}

#[test]
fn capturing_leaves_the_other_variables_untouched() {
    let (db, store, env) = setup();

    db.with_connection(|c| {
        environments::set_variables(
            c,
            &store,
            &env.id,
            &[
                variable("baseUrl", "http://localhost:8087/api", false),
                variable("apiKey", "KEEP-ME", true),
            ],
        )
    })
    .expect("seed");

    let updated = upsert(&db, &store, &env.id, "token", "captured", false);

    let base = updated.variables.iter().find(|v| v.name == "baseUrl").unwrap();
    assert_eq!(base.value, "http://localhost:8087/api");

    // The untouched secret keeps its vault value rather than being blanked.
    let kept = store
        .get(&SecretRef::EnvironmentVariable {
            environment_id: env.id.clone(),
            name: "apiKey".into(),
        })
        .expect("vault read");
    assert_eq!(kept.as_deref(), Some("KEEP-ME"));
    assert_eq!(updated.variables.len(), 3);
}

#[test]
fn a_capture_with_a_blank_name_is_refused() {
    let (db, store, env) = setup();

    let outcome = db.with_connection(|c| {
        environments::upsert_variable(c, &store, &env.id, "   ", "value", false)
    });
    assert!(outcome.is_err(), "a nameless variable must not be created");
}

#[test]
fn the_name_is_trimmed_so_spacing_does_not_create_a_second_row() {
    let (db, store, env) = setup();

    upsert(&db, &store, &env.id, "token", "first", false);
    let updated = upsert(&db, &store, &env.id, "  token  ", "second", false);

    let matching: Vec<_> = updated.variables.iter().filter(|v| v.name == "token").collect();
    assert_eq!(matching.len(), 1);
    assert_eq!(matching[0].value, "second");
}

#[test]
fn capturing_into_a_deleted_environment_fails_rather_than_creating_one() {
    let (db, store, env) = setup();

    db.with_connection(|c| environments::delete(c, &store, &env.id))
        .expect("delete");

    let outcome =
        db.with_connection(|c| environments::upsert_variable(c, &store, &env.id, "t", "v", false));
    assert!(outcome.is_err());
}
