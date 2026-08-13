//! Authorization defined once on a collection.
//!
//! What is worth holding up here is the same thing that matters for a request's
//! own Authorization tab: the credential must reach the OS vault and nothing
//! but the shape of the auth may reach SQLite. On top of that, a collection
//! outlives any single request, so its secret has to be cleaned up when the
//! collection goes and carried along when it is copied.

use volt_lib::auth::{AuthConfig, AuthType};
use volt_lib::secrets::{SecretRef, SecretStore};
use volt_lib::storage::models::Collection;
use volt_lib::storage::{collections, workspaces, Db};

fn setup() -> (Db, SecretStore, Collection) {
    let db = Db::open_in_memory().expect("database");
    let store = SecretStore::in_memory();
    let collection = db
        .with_connection(|c| {
            let workspace = workspaces::ensure_default(c)?;
            collections::create(c, &workspace.id, "Httpbin", "")
        })
        .expect("collection");
    (db, store, collection)
}

fn bearer(token: &str) -> AuthConfig {
    AuthConfig {
        auth_type: AuthType::Bearer,
        token: token.into(),
        ..Default::default()
    }
}

fn stored_token(store: &SecretStore, collection_id: &str) -> Option<String> {
    store
        .get(&SecretRef::CollectionAuth {
            collection_id: collection_id.to_string(),
            field: "token".into(),
        })
        .expect("vault read")
}

fn raw_auth_column(db: &Db, id: &str) -> String {
    db.with_connection(|conn| {
        Ok(conn.query_row("SELECT auth FROM collections WHERE id = ?1", [id], |r| {
            r.get(0)
        })?)
    })
    .expect("auth column")
}

#[test]
fn a_new_collection_starts_with_no_authorization() {
    let (_db, _store, collection) = setup();
    assert_eq!(collection.auth.auth_type, AuthType::None);
}

#[test]
fn the_shape_of_the_auth_is_stored_and_the_token_is_not() {
    let (db, store, collection) = setup();

    db.with_connection(|c| collections::set_auth(c, &store, &collection.id, &bearer("SENTINEL_42")))
        .expect("set auth");

    let raw = raw_auth_column(&db, &collection.id);
    assert!(raw.contains("bearer"), "the type is stored: {raw}");
    assert!(
        !raw.contains("SENTINEL_42"),
        "the credential must not reach SQLite: {raw}"
    );

    assert_eq!(stored_token(&store, &collection.id).as_deref(), Some("SENTINEL_42"));
}

#[test]
fn reading_it_back_for_a_send_returns_the_real_value() {
    let (db, store, collection) = setup();

    db.with_connection(|c| collections::set_auth(c, &store, &collection.id, &bearer("real-token")))
        .expect("set auth");

    let auth = db
        .with_connection(|c| collections::auth_with_secrets(c, &store, &collection.id))
        .expect("auth");

    assert_eq!(auth.auth_type, AuthType::Bearer);
    assert_eq!(auth.token, "real-token");
}

#[test]
fn the_tree_carries_the_type_without_the_credential() {
    // `list` is what fills the sidebar. It must be able to say "this collection
    // uses a Bearer Token" without handing the token to the webview.
    let (db, store, collection) = setup();

    db.with_connection(|c| collections::set_auth(c, &store, &collection.id, &bearer("SENTINEL_42")))
        .expect("set auth");

    let listed = db
        .with_connection(|c| collections::list(c, &collection.workspace_id))
        .expect("list");

    let found = listed.iter().find(|c| c.id == collection.id).unwrap();
    assert_eq!(found.auth.auth_type, AuthType::Bearer);
    assert_eq!(found.auth.token, "", "the credential stays in the vault");
}

#[test]
fn a_variable_reference_is_not_treated_as_a_credential() {
    // `{{token}}` names a variable; the secret is the variable, stored once in
    // the environment. Moving it to the vault would leave the field empty.
    let (db, store, collection) = setup();

    db.with_connection(|c| collections::set_auth(c, &store, &collection.id, &bearer("{{token}}")))
        .expect("set auth");

    let raw = raw_auth_column(&db, &collection.id);
    assert!(raw.contains("{{token}}"), "the reference is stored as typed");
    assert_eq!(stored_token(&store, &collection.id), None);
}

#[test]
fn replacing_a_literal_with_a_reference_clears_the_stored_credential() {
    let (db, store, collection) = setup();

    db.with_connection(|c| collections::set_auth(c, &store, &collection.id, &bearer("old-literal")))
        .expect("set auth");
    db.with_connection(|c| collections::set_auth(c, &store, &collection.id, &bearer("{{token}}")))
        .expect("set auth");

    assert_eq!(
        stored_token(&store, &collection.id),
        None,
        "a credential nothing points at must not linger in the vault"
    );
}

#[test]
fn deleting_a_collection_removes_its_stored_credential() {
    let (db, store, collection) = setup();

    db.with_connection(|c| collections::set_auth(c, &store, &collection.id, &bearer("doomed")))
        .expect("set auth");
    db.with_connection(|c| collections::delete(c, &store, &collection.id))
        .expect("delete");

    assert_eq!(stored_token(&store, &collection.id), None);
}

#[test]
fn duplicating_a_collection_copies_an_auth_that_still_works() {
    // A copy whose requests inherit an auth with no credential behind it would
    // fail on the first send with nothing on screen to explain it.
    let (db, store, collection) = setup();

    db.with_connection(|c| collections::set_auth(c, &store, &collection.id, &bearer("shared")))
        .expect("set auth");

    let copy = db
        .with_transaction(|tx| collections::duplicate(tx, &store, &collection.id))
        .expect("duplicate");

    let auth = db
        .with_connection(|c| collections::auth_with_secrets(c, &store, &copy.id))
        .expect("auth");
    assert_eq!(auth.token, "shared");

    // And it is its own entry, not a second name for the original's.
    assert_ne!(copy.id, collection.id);
    assert_eq!(stored_token(&store, &collection.id).as_deref(), Some("shared"));
}

#[test]
fn a_collection_written_before_this_existed_reads_back_with_no_auth() {
    let (db, _store, collection) = setup();

    let auth = db
        .with_connection(|c| {
            // What the v4 schema left behind: the column default.
            c.execute(
                "UPDATE collections SET auth = '' WHERE id = ?1",
                [&collection.id],
            )?;
            Ok(collections::get(c, &collection.id)?.auth)
        })
        .expect("collection");

    assert_eq!(auth, AuthConfig::default());
}
