//! The Phase 2 acceptance scenario, run against the real application database.
//!
//! Marked `#[ignore]` because it writes to `%LOCALAPPDATA%\Fogo\fogo.db` â€” the
//! same file the installed app uses. Run it deliberately:
//!
//! ```text
//! cargo test --test acceptance_test -- --ignored --nocapture
//! ```
//!
//! It leaves the scenario in place on purpose, so the app can be opened
//! afterwards to confirm the same rows are visible in the sidebar.

use std::sync::OnceLock;
use fogo_lib::secrets::SecretStore;
use fogo_lib::storage::models::*;
use fogo_lib::storage::{collections, folders, history, requests, workspaces, Db};

/// The scenario uses no secrets, so an in-memory vault is enough here and
/// keeps the run from touching the real credential store.
fn store() -> &'static SecretStore {
    static STORE: OnceLock<SecretStore> = OnceLock::new();
    STORE.get_or_init(SecretStore::in_memory)
}

#[test]
#[ignore = "writes to the real application database"]
fn create_close_reopen_keeps_everything() {
    let path = fogo_lib::storage::default_path().expect("a data directory");
    println!("database: {}", path.display());

    // --- Session one: create the structure -------------------------------
    let (workspace_id, request_id) = {
        let db = Db::open(&path).expect("open");

        let ids = db
            .with_transaction(|tx| {
                let workspace = workspaces::ensure_default(tx)?;

                // Start from a clean slate if a previous run left the scenario.
                for existing in collections::list(tx, &workspace.id)? {
                    if existing.name == "Test API" {
                        collections::delete(tx, store(), &existing.id)?;
                    }
                }

                let collection = collections::create(tx, &workspace.id, "Test API", "")?;
                let folder = folders::create(tx, &collection.id, None, "Users")?;

                let request = requests::create(
                    tx,
                    store(),
                    &RequestInput {
                        collection_id: collection.id.clone(),
                        folder_id: Some(folder.id.clone()),
                        name: "List Users".into(),
                        method: "GET".into(),
                        url: "https://httpbin.org/get".into(),
                        params: vec![],
                        headers: vec![StoredKeyValue {
                            id: new_id(),
                            key: "Accept".into(),
                            value: "application/json".into(),
                            description: None,
                            enabled: true,
                            kind: None,
                        }],
                        body: StoredBody::default(),
                        settings: RequestSettings::default(),
                        auth: Default::default(),
                        tests: Default::default(),
                    },
                )?;

                history::record(
                    tx,
                    &HistoryInput {
                        workspace_id: workspace.id.clone(),
                        method: "GET".into(),
                        url: "https://httpbin.org/get".into(),
                        status: Some(200),
                        duration_ms: 143,
                        response_size: 512,
                        error_kind: None,
                        snapshot: HistorySnapshot {
                            method: "GET".into(),
                            url: "https://httpbin.org/get".into(),
                            ..Default::default()
                        },
                    },
                )?;

                Ok((workspace.id, request.id))
            })
            .expect("create the scenario");

        println!("session 1: created Test API / Users / List Users");
        ids
        // `db` drops here: the connection closes, exactly like quitting the app.
    };

    // --- Session two: reopen and verify ----------------------------------
    let db = Db::open(&path).expect("reopen");

    let tree = db
        .with_connection(|c| fogo_lib::storage::workspace_tree(c, &workspace_id))
        .expect("tree");

    let collection = tree
        .collections
        .iter()
        .find(|c| c.name == "Test API")
        .expect("Test API survived the restart");
    let folder = tree
        .folders
        .iter()
        .find(|f| f.name == "Users" && f.collection_id == collection.id)
        .expect("Users survived the restart");
    let summary = tree
        .requests
        .iter()
        .find(|r| r.name == "List Users")
        .expect("List Users survived the restart");

    assert_eq!(summary.folder_id.as_deref(), Some(folder.id.as_str()));

    let request = db
        .with_connection(|c| requests::get(c, &request_id))
        .expect("request loads");
    assert_eq!(request.url, "https://httpbin.org/get");
    assert_eq!(request.headers.len(), 1);
    assert_eq!(request.headers[0].key, "Accept");

    let entries = db
        .with_connection(|c| {
            history::list(
                c,
                &HistoryQuery {
                    workspace_id: Some(workspace_id.clone()),
                    ..Default::default()
                },
            )
        })
        .expect("history loads");
    assert!(!entries.is_empty(), "history survived the restart");

    println!(
        "session 2: found {} / {} / {} and {} history entries",
        collection.name,
        folder.name,
        summary.name,
        entries.len()
    );

    // --- Session three: edit, reopen, verify the edit ---------------------
    {
        let mut input = RequestInput {
            collection_id: request.collection_id.clone(),
            folder_id: request.folder_id.clone(),
            name: request.name.clone(),
            method: request.method.clone(),
            url: request.url.clone(),
            params: request.params.clone(),
            headers: request.headers.clone(),
            body: request.body.clone(),
            settings: request.settings.clone(),
            auth: request.auth.clone(),
            tests: request.tests.clone(),
        };
        input.url = "https://httpbin.org/anything".into();

        db.with_transaction(|tx| requests::update(tx, store(), &request_id, &input))
            .expect("update");
    }
    drop(db);

    let db = Db::open(&path).expect("reopen after edit");
    let reloaded = db
        .with_connection(|c| requests::get(c, &request_id))
        .expect("request loads");
    assert_eq!(reloaded.url, "https://httpbin.org/anything");
    assert_eq!(reloaded.id, request_id, "editing must not change the id");

    println!("session 3: the edited URL persisted as {}", reloaded.url);
}

