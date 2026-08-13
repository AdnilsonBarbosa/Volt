//! Persistence tests.
//!
//! Repository functions are synchronous, so these run against a real SQLite
//! database (in memory, or on disk for the restart test) with no runtime and
//! no mocking.

use std::sync::OnceLock;
use volt_lib::secrets::SecretStore;
use volt_lib::storage::models::*;
use volt_lib::storage::{collections, folders, history, requests, workspaces, Db, StorageError};

fn db() -> Db {
    Db::open_in_memory().expect("in-memory database")
}

/// One in-memory vault for the whole test binary.
///
/// Shared rather than per-test so operations that read a secret back â€” copying
/// a request, for instance â€” see what an earlier call wrote. Keys embed random
/// ids, so tests cannot collide.
fn store() -> &'static SecretStore {
    static STORE: OnceLock<SecretStore> = OnceLock::new();
    STORE.get_or_init(SecretStore::in_memory)
}

fn kv(key: &str, value: &str, enabled: bool) -> StoredKeyValue {
    StoredKeyValue {
        id: new_id(),
        key: key.into(),
        value: value.into(),
        description: None,
        enabled,
        kind: None,
    }
}

fn request_input(collection_id: &str, folder_id: Option<&str>, name: &str) -> RequestInput {
    RequestInput {
        collection_id: collection_id.into(),
        folder_id: folder_id.map(str::to_string),
        name: name.into(),
        method: "GET".into(),
        url: "https://api.example.com/users".into(),
        params: vec![kv("page", "1", true)],
        headers: vec![kv("Accept", "application/json", true)],
        body: StoredBody::default(),
        settings: RequestSettings::default(),
        auth: Default::default(),
        tests: Default::default(),
    }
}

/// workspace -> collection, the starting point for most tests.
fn seed(db: &Db) -> (Workspace, Collection) {
    db.with_transaction(|tx| {
        let workspace = workspaces::ensure_default(tx)?;
        let collection = collections::create(tx, &workspace.id, "Test API", "")?;
        Ok((workspace, collection))
    })
    .expect("seed")
}

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

fn names_of(db: &Db, kind: &str) -> Vec<String> {
    db.with_connection(|conn| {
        let mut stmt = conn.prepare(
            "SELECT name FROM sqlite_master
             WHERE type = ?1 AND name NOT LIKE 'sqlite_%'
             ORDER BY name",
        )?;
        let rows = stmt.query_map([kind], |r| r.get::<_, String>(0))?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })
    .unwrap()
}

#[test]
fn the_migration_creates_the_expected_tables() {
    let db = db();
    assert_eq!(
        names_of(&db, "table"),
        vec![
            "app_state",
            "collections",
            "environment_variables",
            "environments",
            "folders",
            "history",
            "saved_requests",
            "schema_migrations",
            "workspaces",
        ]
    );
}

#[test]
fn the_migration_creates_the_indexes_the_queries_rely_on() {
    let db = db();
    assert_eq!(
        names_of(&db, "index"),
        vec![
            "idx_collections_workspace",
            "idx_env_vars_environment",
            "idx_environments_collection",
            "idx_environments_kind",
            "idx_environments_workspace",
            "idx_folders_collection",
            "idx_folders_parent",
            "idx_history_executed_at",
            "idx_history_workspace_time",
            "idx_requests_collection",
            "idx_requests_folder",
        ]
    );
}

#[test]
fn the_schema_version_is_recorded_for_future_upgrades() {
    let db = db();
    let version: i32 = db
        .with_connection(|conn| Ok(conn.query_row("PRAGMA user_version", [], |r| r.get(0))?))
        .unwrap();
    assert_eq!(version, volt_lib::storage::migrations::latest_version());

    let applied: i64 = db
        .with_connection(|conn| {
            Ok(conn.query_row("SELECT COUNT(*) FROM schema_migrations", [], |r| r.get(0))?)
        })
        .unwrap();
    assert_eq!(applied as i32, volt_lib::storage::migrations::latest_version());
}

#[test]
fn foreign_keys_are_enforced() {
    let db = db();
    let err = db
        .with_connection(|conn| {
            Ok(conn.execute(
                "INSERT INTO collections (id, workspace_id, name, description, sort_order, created_at, updated_at)
                 VALUES ('x', 'missing-workspace', 'Bad', '', 0, 0, 0)",
                [],
            )?)
        })
        .unwrap_err();
    assert!(matches!(err, StorageError::InvalidRelation(_)), "got {err:?}");
}

// ---------------------------------------------------------------------------
// Workspaces
// ---------------------------------------------------------------------------

#[test]
fn first_run_creates_a_default_workspace() {
    let db = db();
    let workspace = db.with_connection(|c| workspaces::ensure_default(c)).unwrap();
    assert_eq!(workspace.name, workspaces::DEFAULT_NAME);

    // Calling again must not create a second one.
    let again = db.with_connection(|c| workspaces::ensure_default(c)).unwrap();
    assert_eq!(again.id, workspace.id);
    assert_eq!(db.with_connection(|c| workspaces::count(c)).unwrap(), 1);
}

#[test]
fn workspaces_can_be_created_renamed_and_deleted() {
    let db = db();
    let first = db.with_connection(|c| workspaces::ensure_default(c)).unwrap();
    let second = db.with_connection(|c| workspaces::create(c, "Work")).unwrap();

    let renamed = db
        .with_connection(|c| workspaces::rename(c, &second.id, "Client Work"))
        .unwrap();
    assert_eq!(renamed.name, "Client Work");

    db.with_connection(|c| workspaces::delete(c, &second.id)).unwrap();
    let all = db.with_connection(|c| workspaces::list(c)).unwrap();
    assert_eq!(all.len(), 1);
    assert_eq!(all[0].id, first.id);
}

#[test]
fn the_last_workspace_cannot_be_deleted() {
    let db = db();
    let only = db.with_connection(|c| workspaces::ensure_default(c)).unwrap();

    let err = db
        .with_connection(|c| workspaces::delete(c, &only.id))
        .unwrap_err();
    assert!(matches!(err, StorageError::InvalidRelation(_)), "got {err:?}");
    assert_eq!(db.with_connection(|c| workspaces::count(c)).unwrap(), 1);
}

#[test]
fn a_workspace_is_not_created_without_a_name() {
    let db = db();
    let err = db.with_connection(|c| workspaces::create(c, "   ")).unwrap_err();
    assert!(matches!(err, StorageError::InvalidRelation(_)));
}

// ---------------------------------------------------------------------------
// Collections and folders
// ---------------------------------------------------------------------------

#[test]
fn collections_belong_to_their_workspace() {
    let db = db();
    let (workspace, collection) = seed(&db);
    assert_eq!(collection.workspace_id, workspace.id);

    let other = db.with_connection(|c| workspaces::create(c, "Other")).unwrap();
    let listed = db
        .with_connection(|c| collections::list(c, &other.id))
        .unwrap();
    assert!(listed.is_empty(), "collections leaked across workspaces");
}

#[test]
fn folders_nest_and_reject_foreign_parents() {
    let db = db();
    let (workspace, collection) = seed(&db);

    let (parent, child) = db
        .with_transaction(|tx| {
            let parent = folders::create(tx, &collection.id, None, "Users")?;
            let child = folders::create(tx, &collection.id, Some(&parent.id), "Admin")?;
            Ok((parent, child))
        })
        .unwrap();

    assert_eq!(child.parent_folder_id.as_deref(), Some(parent.id.as_str()));

    let other_collection = db
        .with_connection(|c| collections::create(c, &workspace.id, "Other", ""))
        .unwrap();
    let err = db
        .with_connection(|c| folders::create(c, &other_collection.id, Some(&parent.id), "Bad"))
        .unwrap_err();
    assert!(matches!(err, StorageError::InvalidRelation(_)), "got {err:?}");
}

#[test]
fn a_folder_cannot_be_moved_inside_itself() {
    let db = db();
    let (_, collection) = seed(&db);
    let folder = db
        .with_connection(|c| folders::create(c, &collection.id, None, "Users"))
        .unwrap();

    let err = db
        .with_connection(|c| folders::move_to(c, &folder.id, &collection.id, Some(&folder.id)))
        .unwrap_err();
    assert!(matches!(err, StorageError::InvalidRelation(_)), "got {err:?}");
}

#[test]
fn a_folder_cannot_be_moved_inside_its_own_descendant() {
    let db = db();
    let (_, collection) = seed(&db);

    let (parent, grandchild) = db
        .with_transaction(|tx| {
            let parent = folders::create(tx, &collection.id, None, "A")?;
            let child = folders::create(tx, &collection.id, Some(&parent.id), "B")?;
            let grandchild = folders::create(tx, &collection.id, Some(&child.id), "C")?;
            Ok((parent, grandchild))
        })
        .unwrap();

    let err = db
        .with_connection(|c| folders::move_to(c, &parent.id, &collection.id, Some(&grandchild.id)))
        .unwrap_err();
    assert!(matches!(err, StorageError::InvalidRelation(_)), "got {err:?}");
}

#[test]
fn deleting_a_folder_removes_its_requests_and_subfolders() {
    let db = db();
    let (_, collection) = seed(&db);

    let parent = db
        .with_transaction(|tx| {
            let parent = folders::create(tx, &collection.id, None, "Users")?;
            let child = folders::create(tx, &collection.id, Some(&parent.id), "Admin")?;
            requests::create(tx, store(), &request_input(&collection.id, Some(&parent.id), "List"))?;
            requests::create(tx, store(), &request_input(&collection.id, Some(&child.id), "Nested"))?;
            Ok(parent)
        })
        .unwrap();

    db.with_transaction(|tx| folders::delete(tx, store(), &parent.id)).unwrap();

    let remaining = db
        .with_connection(|c| requests::list_for_collection(c, &collection.id))
        .unwrap();
    assert!(remaining.is_empty(), "cascade left {} requests", remaining.len());
    assert!(db
        .with_connection(|c| folders::list_for_collection(c, &collection.id))
        .unwrap()
        .is_empty());
}

#[test]
fn deleting_a_collection_removes_everything_inside() {
    let db = db();
    let (workspace, collection) = seed(&db);

    db.with_transaction(|tx| {
        let folder = folders::create(tx, &collection.id, None, "Users")?;
        requests::create(tx, store(), &request_input(&collection.id, Some(&folder.id), "List"))?;
        requests::create(tx, store(), &request_input(&collection.id, None, "Root"))?;
        Ok(())
    })
    .unwrap();

    db.with_transaction(|tx| collections::delete(tx, store(), &collection.id)).unwrap();

    assert!(db
        .with_connection(|c| collections::list(c, &workspace.id))
        .unwrap()
        .is_empty());
    assert!(db
        .with_connection(|c| requests::list_for_collection(c, &collection.id))
        .unwrap()
        .is_empty());
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

#[test]
fn a_saved_request_round_trips_every_field() {
    let db = db();
    let (_, collection) = seed(&db);

    let mut input = request_input(&collection.id, None, "List Users");
    input.method = "POST".into();
    input.params = vec![kv("page", "2", true), kv("draft", "1", false)];
    input.headers = vec![kv("X-Token", "abc", true)];
    input.body = StoredBody {
        body_type: "json".into(),
        raw: r#"{"name":"volt"}"#.into(),
        form: vec![],
        graphql_variables: String::new(),
    };
    input.settings = RequestSettings {
        timeout_ms: 12_000,
        follow_redirects: false,
    };

    let saved = db.with_connection(|c| requests::create(c, store(), &input)).unwrap();
    let loaded = db.with_connection(|c| requests::get(c, &saved.id)).unwrap();

    assert_eq!(loaded.name, "List Users");
    assert_eq!(loaded.method, "POST");
    assert_eq!(loaded.params.len(), 2);
    assert_eq!(loaded.params[1].enabled, false, "disabled row must survive");
    assert_eq!(loaded.headers[0].key, "X-Token");
    assert_eq!(loaded.body.body_type, "json");
    assert_eq!(loaded.body.raw, r#"{"name":"volt"}"#);
    assert_eq!(loaded.settings.timeout_ms, 12_000);
    assert_eq!(loaded.settings.follow_redirects, false);
}

#[test]
fn a_graphql_body_keeps_its_query_and_its_variables() {
    // The two halves are separate columns of one JSON blob; storing only the
    // query is how a request comes back with its variables silently emptied.
    let db = db();
    let (_, collection) = seed(&db);

    let mut input = request_input(&collection.id, None, "Search");
    input.body = StoredBody {
        body_type: "graphql".into(),
        raw: "query($term: String!) { search(term: $term) { id } }".into(),
        form: vec![],
        graphql_variables: r#"{"term": "volt"}"#.into(),
    };

    let saved = db.with_connection(|c| requests::create(c, store(), &input)).unwrap();
    let loaded = db.with_connection(|c| requests::get(c, &saved.id)).unwrap();

    assert_eq!(loaded.body.body_type, "graphql");
    assert_eq!(
        loaded.body.raw,
        "query($term: String!) { search(term: $term) { id } }"
    );
    assert_eq!(loaded.body.graphql_variables, r#"{"term": "volt"}"#);
}

#[test]
fn a_body_stored_before_graphql_existed_still_loads() {
    // The column holds JSON written by an older build, with no
    // `graphqlVariables` key at all. Serde must default it rather than refuse
    // the row and make the request unopenable.
    let stored: StoredBody =
        serde_json::from_str(r#"{"type":"json","raw":"{}","form":[]}"#).unwrap();

    assert_eq!(stored.body_type, "json");
    assert_eq!(stored.graphql_variables, "");
}

#[test]
fn updating_a_request_keeps_its_id_and_creation_time() {
    let db = db();
    let (_, collection) = seed(&db);
    let saved = db
        .with_connection(|c| requests::create(c, store(), &request_input(&collection.id, None, "List")))
        .unwrap();

    let mut input = request_input(&collection.id, None, "List Users v2");
    input.url = "https://api.example.com/v2/users".into();

    let updated = db
        .with_connection(|c| requests::update(c, store(), &saved.id, &input))
        .unwrap();

    assert_eq!(updated.id, saved.id);
    assert_eq!(updated.created_at, saved.created_at);
    assert_eq!(updated.name, "List Users v2");
    assert_eq!(updated.url, "https://api.example.com/v2/users");
}

#[test]
fn updating_a_deleted_request_reports_not_found() {
    let db = db();
    let (_, collection) = seed(&db);
    let saved = db
        .with_connection(|c| requests::create(c, store(), &request_input(&collection.id, None, "List")))
        .unwrap();
    db.with_connection(|c| requests::delete(c, store(), &saved.id)).unwrap();

    let err = db
        .with_connection(|c| {
            requests::update(c, store(), &saved.id, &request_input(&collection.id, None, "List"))
        })
        .unwrap_err();
    assert!(matches!(err, StorageError::NotFound(_)), "got {err:?}");
}

#[test]
fn duplicating_a_request_copies_the_payload_under_a_new_id() {
    let db = db();
    let (_, collection) = seed(&db);
    let saved = db
        .with_connection(|c| requests::create(c, store(), &request_input(&collection.id, None, "List")))
        .unwrap();

    let copy = db.with_transaction(|tx| requests::duplicate(tx, store(), &saved.id)).unwrap();

    assert_ne!(copy.id, saved.id, "ids must not be reused");
    assert_eq!(copy.name, "List Copy");
    assert_eq!(copy.url, saved.url);
    assert_eq!(copy.params.len(), saved.params.len());
    assert_eq!(
        db.with_connection(|c| requests::list_for_collection(c, &collection.id))
            .unwrap()
            .len(),
        2
    );
}

#[test]
fn a_request_moves_between_folders_and_collections() {
    let db = db();
    let (workspace, collection) = seed(&db);

    let (folder, other_collection, saved) = db
        .with_transaction(|tx| {
            let folder = folders::create(tx, &collection.id, None, "Users")?;
            let other = collections::create(tx, &workspace.id, "Other API", "")?;
            let saved = requests::create(tx, store(), &request_input(&collection.id, None, "List"))?;
            Ok((folder, other, saved))
        })
        .unwrap();

    let moved = db
        .with_transaction(|tx| requests::move_to(tx, &saved.id, &collection.id, Some(&folder.id)))
        .unwrap();
    assert_eq!(moved.folder_id.as_deref(), Some(folder.id.as_str()));

    let moved_again = db
        .with_transaction(|tx| requests::move_to(tx, &saved.id, &other_collection.id, None))
        .unwrap();
    assert_eq!(moved_again.collection_id, other_collection.id);
    assert!(moved_again.folder_id.is_none());
}

#[test]
fn a_request_cannot_be_moved_into_a_folder_of_another_collection() {
    let db = db();
    let (workspace, collection) = seed(&db);

    let (foreign_folder, saved) = db
        .with_transaction(|tx| {
            let other = collections::create(tx, &workspace.id, "Other", "")?;
            let folder = folders::create(tx, &other.id, None, "Elsewhere")?;
            let saved = requests::create(tx, store(), &request_input(&collection.id, None, "List"))?;
            Ok((folder, saved))
        })
        .unwrap();

    let err = db
        .with_transaction(|tx| {
            requests::move_to(tx, &saved.id, &collection.id, Some(&foreign_folder.id))
        })
        .unwrap_err();
    assert!(matches!(err, StorageError::InvalidRelation(_)), "got {err:?}");
}

#[test]
fn requests_keep_the_order_they_were_added_in() {
    let db = db();
    let (_, collection) = seed(&db);

    db.with_transaction(|tx| {
        for name in ["First", "Second", "Third"] {
            requests::create(tx, store(), &request_input(&collection.id, None, name))?;
        }
        Ok(())
    })
    .unwrap();

    let names: Vec<String> = db
        .with_connection(|c| requests::list_for_collection(c, &collection.id))
        .unwrap()
        .into_iter()
        .map(|r| r.name)
        .collect();
    assert_eq!(names, ["First", "Second", "Third"]);

    // An explicit reorder wins over insertion order.
    let ids: Vec<String> = db
        .with_connection(|c| requests::list_for_collection(c, &collection.id))
        .unwrap()
        .into_iter()
        .map(|r| r.id)
        .rev()
        .collect();
    db.with_transaction(|tx| requests::reorder(tx, &ids)).unwrap();

    let reordered: Vec<String> = db
        .with_connection(|c| requests::list_for_collection(c, &collection.id))
        .unwrap()
        .into_iter()
        .map(|r| r.name)
        .collect();
    assert_eq!(reordered, ["Third", "Second", "First"]);
}

// ---------------------------------------------------------------------------
// Deep copies
// ---------------------------------------------------------------------------

#[test]
fn duplicating_a_collection_copies_the_whole_tree_with_new_ids() {
    let db = db();
    let (workspace, collection) = seed(&db);

    db.with_transaction(|tx| {
        let users = folders::create(tx, &collection.id, None, "Users")?;
        let admin = folders::create(tx, &collection.id, Some(&users.id), "Admin")?;
        requests::create(tx, store(), &request_input(&collection.id, Some(&users.id), "List"))?;
        requests::create(tx, store(), &request_input(&collection.id, Some(&admin.id), "Promote"))?;
        requests::create(tx, store(), &request_input(&collection.id, None, "Ping"))?;
        Ok(())
    })
    .unwrap();

    let copy = db
        .with_transaction(|tx| collections::duplicate(tx, store(), &collection.id))
        .unwrap();

    assert_eq!(copy.name, "Test API Copy");
    assert_ne!(copy.id, collection.id);

    let copied_folders = db
        .with_connection(|c| folders::list_for_collection(c, &copy.id))
        .unwrap();
    let copied_requests = db
        .with_connection(|c| requests::list_for_collection(c, &copy.id))
        .unwrap();

    assert_eq!(copied_folders.len(), 2);
    assert_eq!(copied_requests.len(), 3);

    // Nesting survived: Admin still sits under Users, with remapped ids.
    let users = copied_folders.iter().find(|f| f.name == "Users").unwrap();
    let admin = copied_folders.iter().find(|f| f.name == "Admin").unwrap();
    assert_eq!(admin.parent_folder_id.as_deref(), Some(users.id.as_str()));

    // Nothing points back at the original.
    assert!(copied_folders.iter().all(|f| f.collection_id == copy.id));
    assert!(copied_requests.iter().all(|r| r.collection_id == copy.id));

    // The original is untouched.
    assert_eq!(
        db.with_connection(|c| requests::list_for_collection(c, &collection.id))
            .unwrap()
            .len(),
        3
    );
    assert_eq!(
        db.with_connection(|c| collections::list(c, &workspace.id))
            .unwrap()
            .len(),
        2
    );
}

#[test]
fn duplicating_a_folder_copies_its_subtree() {
    let db = db();
    let (_, collection) = seed(&db);

    let users = db
        .with_transaction(|tx| {
            let users = folders::create(tx, &collection.id, None, "Users")?;
            let admin = folders::create(tx, &collection.id, Some(&users.id), "Admin")?;
            requests::create(tx, store(), &request_input(&collection.id, Some(&admin.id), "Promote"))?;
            Ok(users)
        })
        .unwrap();

    let copy = db.with_transaction(|tx| folders::duplicate(tx, store(), &users.id)).unwrap();
    assert_eq!(copy.name, "Users Copy");

    let all = db
        .with_connection(|c| folders::list_for_collection(c, &collection.id))
        .unwrap();
    assert_eq!(all.len(), 4, "expected original pair plus the copied pair");

    let copied_admin = all
        .iter()
        .find(|f| f.name == "Admin" && f.parent_folder_id.as_deref() == Some(copy.id.as_str()))
        .expect("copied subfolder");
    assert_eq!(
        db.with_connection(|c| requests::list_for_folder(c, &copied_admin.id))
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn a_failed_duplicate_leaves_nothing_behind() {
    let db = db();
    let (workspace, collection) = seed(&db);
    db.with_transaction(|tx| {
        folders::create(tx, &collection.id, None, "Users")?;
        Ok(())
    })
    .unwrap();

    // Abort after the copy has already written rows.
    let result: Result<(), StorageError> = db.with_transaction(|tx| {
        collections::duplicate(tx, store(), &collection.id)?;
        Err(StorageError::Sqlite("simulated failure".into()))
    });
    assert!(result.is_err());

    assert_eq!(
        db.with_connection(|c| collections::list(c, &workspace.id))
            .unwrap()
            .len(),
        1,
        "rolled-back duplicate left a collection behind"
    );
}

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

fn history_input(workspace_id: &str, url: &str, status: Option<i64>) -> HistoryInput {
    HistoryInput {
        workspace_id: workspace_id.into(),
        method: "GET".into(),
        url: url.into(),
        status,
        duration_ms: 143,
        response_size: 512,
        error_kind: None,
        snapshot: HistorySnapshot {
            method: "GET".into(),
            url: url.into(),
            params: vec![],
            headers: vec![],
            body: StoredBody::default(),
            settings: RequestSettings::default(),
            redacted: false,
        },
    }
}

#[test]
fn executing_a_request_records_history() {
    let db = db();
    let (workspace, _) = seed(&db);

    let entry = db
        .with_transaction(|tx| {
            history::record(tx, &history_input(&workspace.id, "https://a.dev/users", Some(200)))
        })
        .unwrap();

    assert_eq!(entry.status, Some(200));
    assert_eq!(entry.duration_ms, 143);
    assert_eq!(entry.response_size, 512);
    assert!(entry.executed_at > 0);
    assert_eq!(db.with_connection(|c| history::count(c, &workspace.id)).unwrap(), 1);
}

#[test]
fn history_never_stores_credentials() {
    let db = db();
    let (workspace, _) = seed(&db);

    let mut input = history_input(&workspace.id, "https://a.dev/users?api_key=SECRET123", Some(200));
    input.snapshot.url = input.url.clone();
    input.snapshot.headers = vec![
        kv("Authorization", "Bearer SECRET-TOKEN", true),
        kv("Accept", "application/json", true),
    ];
    input.snapshot.params = vec![kv("api_key", "SECRET123", true), kv("page", "2", true)];

    let entry = db
        .with_transaction(|tx| history::record(tx, &input))
        .unwrap();

    let serialized = serde_json::to_string(&entry).unwrap();
    assert!(!serialized.contains("SECRET-TOKEN"), "token stored: {serialized}");
    assert!(!serialized.contains("SECRET123"), "api key stored: {serialized}");

    // Names survive so the entry is still readable and reopenable.
    assert_eq!(entry.snapshot.headers[0].key, "Authorization");
    assert_eq!(entry.snapshot.headers[0].value, "");
    assert_eq!(entry.snapshot.headers[1].value, "application/json");
    assert!(entry.snapshot.redacted, "entry must be flagged as redacted");
    assert!(entry.url.contains("page=2") || entry.url.contains("api_key="));
}

#[test]
fn a_clean_request_is_not_flagged_as_redacted() {
    let db = db();
    let (workspace, _) = seed(&db);

    let entry = db
        .with_transaction(|tx| {
            history::record(tx, &history_input(&workspace.id, "https://a.dev/users", Some(200)))
        })
        .unwrap();
    assert!(!entry.snapshot.redacted);
}

#[test]
fn history_lists_newest_first_and_pages() {
    let db = db();
    let (workspace, _) = seed(&db);

    db.with_transaction(|tx| {
        for i in 0..5 {
            history::record(tx, &history_input(&workspace.id, &format!("https://a.dev/{i}"), Some(200)))?;
        }
        Ok(())
    })
    .unwrap();

    let page = db
        .with_connection(|c| {
            history::list(
                c,
                &HistoryQuery {
                    workspace_id: Some(workspace.id.clone()),
                    limit: Some(2),
                    ..Default::default()
                },
            )
        })
        .unwrap();
    assert_eq!(page.len(), 2, "limit was ignored");

    let second_page = db
        .with_connection(|c| {
            history::list(
                c,
                &HistoryQuery {
                    workspace_id: Some(workspace.id.clone()),
                    limit: Some(2),
                    offset: Some(2),
                    ..Default::default()
                },
            )
        })
        .unwrap();
    assert_eq!(second_page.len(), 2);
    assert!(second_page.iter().all(|e| !page.iter().any(|p| p.id == e.id)));
}

#[test]
fn history_can_be_searched_by_url_method_and_status() {
    let db = db();
    let (workspace, _) = seed(&db);

    db.with_transaction(|tx| {
        history::record(tx, &history_input(&workspace.id, "https://a.dev/users", Some(200)))?;
        history::record(tx, &history_input(&workspace.id, "https://a.dev/orders", Some(404)))?;
        let mut post = history_input(&workspace.id, "https://a.dev/users", Some(201));
        post.method = "POST".into();
        history::record(tx, &post)?;
        Ok(())
    })
    .unwrap();

    let by_url = db
        .with_connection(|c| {
            history::list(
                c,
                &HistoryQuery {
                    workspace_id: Some(workspace.id.clone()),
                    search: Some("orders".into()),
                    ..Default::default()
                },
            )
        })
        .unwrap();
    assert_eq!(by_url.len(), 1);

    let by_method = db
        .with_connection(|c| {
            history::list(
                c,
                &HistoryQuery {
                    workspace_id: Some(workspace.id.clone()),
                    method: Some("post".into()),
                    ..Default::default()
                },
            )
        })
        .unwrap();
    assert_eq!(by_method.len(), 1);

    let failures = db
        .with_connection(|c| {
            history::list(
                c,
                &HistoryQuery {
                    workspace_id: Some(workspace.id.clone()),
                    status_class: Some(4),
                    ..Default::default()
                },
            )
        })
        .unwrap();
    assert_eq!(failures.len(), 1);
    assert_eq!(failures[0].status, Some(404));
}

#[test]
fn history_search_treats_wildcards_literally() {
    let db = db();
    let (workspace, _) = seed(&db);
    db.with_transaction(|tx| {
        history::record(tx, &history_input(&workspace.id, "https://a.dev/users", Some(200)))?;
        Ok(())
    })
    .unwrap();

    let results = db
        .with_connection(|c| {
            history::list(
                c,
                &HistoryQuery {
                    workspace_id: Some(workspace.id.clone()),
                    search: Some("%".into()),
                    ..Default::default()
                },
            )
        })
        .unwrap();
    assert!(results.is_empty(), "a literal % must not match everything");
}

#[test]
fn history_is_trimmed_to_the_configured_limit() {
    let db = db();
    let (workspace, _) = seed(&db);

    db.with_transaction(|tx| {
        for i in 0..10 {
            history::record(tx, &history_input(&workspace.id, &format!("https://a.dev/{i}"), Some(200)))?;
        }
        history::prune(tx, &workspace.id, 4)?;
        Ok(())
    })
    .unwrap();

    assert_eq!(db.with_connection(|c| history::count(c, &workspace.id)).unwrap(), 4);

    // The survivors are the most recent ones.
    let remaining = db
        .with_connection(|c| {
            history::list(
                c,
                &HistoryQuery {
                    workspace_id: Some(workspace.id.clone()),
                    ..Default::default()
                },
            )
        })
        .unwrap();
    assert!(remaining.iter().any(|e| e.url.ends_with("/9")));
    assert!(!remaining.iter().any(|e| e.url.ends_with("/0")));
}

#[test]
fn history_can_be_deleted_individually_and_cleared() {
    let db = db();
    let (workspace, _) = seed(&db);

    let entry = db
        .with_transaction(|tx| {
            history::record(tx, &history_input(&workspace.id, "https://a.dev/1", Some(200)))?;
            history::record(tx, &history_input(&workspace.id, "https://a.dev/2", Some(200)))
        })
        .unwrap();

    db.with_connection(|c| history::delete(c, &entry.id)).unwrap();
    assert_eq!(db.with_connection(|c| history::count(c, &workspace.id)).unwrap(), 1);

    db.with_transaction(|tx| history::clear(tx, &workspace.id)).unwrap();
    assert_eq!(db.with_connection(|c| history::count(c, &workspace.id)).unwrap(), 0);
}

#[test]
fn history_stays_inside_its_workspace() {
    let db = db();
    let (first, _) = seed(&db);
    let second = db.with_connection(|c| workspaces::create(c, "Second")).unwrap();

    db.with_transaction(|tx| {
        history::record(tx, &history_input(&first.id, "https://a.dev/first", Some(200)))?;
        history::record(tx, &history_input(&second.id, "https://a.dev/second", Some(200)))?;
        Ok(())
    })
    .unwrap();

    let listed = db
        .with_connection(|c| {
            history::list(
                c,
                &HistoryQuery {
                    workspace_id: Some(second.id.clone()),
                    ..Default::default()
                },
            )
        })
        .unwrap();
    assert_eq!(listed.len(), 1);
    assert!(listed[0].url.ends_with("/second"));
}

// ---------------------------------------------------------------------------
// Persistence across restarts
// ---------------------------------------------------------------------------

#[test]
fn data_survives_closing_and_reopening_the_database() {
    let path = std::env::temp_dir().join(format!("volt-test-{}.db", new_id()));

    let (workspace_id, collection_id, folder_id, request_id) = {
        let db = Db::open(&path).expect("open");
        let result = db
            .with_transaction(|tx| {
                let workspace = workspaces::ensure_default(tx)?;
                let collection = collections::create(tx, &workspace.id, "Test API", "")?;
                let folder = folders::create(tx, &collection.id, None, "Users")?;
                let mut input = request_input(&collection.id, Some(&folder.id), "List Users");
                input.url = "https://api.example.com/users".into();
                let request = requests::create(tx, store(), &input)?;
                history::record(tx, &history_input(&workspace.id, "https://a.dev/x", Some(200)))?;
                Ok((workspace.id, collection.id, folder.id, request.id))
            })
            .unwrap();
        result
        // `db` is dropped here â€” the connection closes.
    };

    // Reopen exactly as a fresh launch would.
    let db = Db::open(&path).expect("reopen");

    let tree = db
        .with_connection(|c| volt_lib::storage::workspace_tree(c, &workspace_id))
        .unwrap();
    assert_eq!(tree.collections.len(), 1);
    assert_eq!(tree.collections[0].name, "Test API");
    assert_eq!(tree.folders.len(), 1);
    assert_eq!(tree.folders[0].name, "Users");
    assert_eq!(tree.requests.len(), 1);
    assert_eq!(tree.requests[0].name, "List Users");

    let request = db.with_connection(|c| requests::get(c, &request_id)).unwrap();
    assert_eq!(request.collection_id, collection_id);
    assert_eq!(request.folder_id.as_deref(), Some(folder_id.as_str()));
    assert_eq!(request.url, "https://api.example.com/users");

    assert_eq!(db.with_connection(|c| history::count(c, &workspace_id)).unwrap(), 1);

    drop(db);
    let _ = std::fs::remove_file(&path);
}

#[test]
fn reopening_an_existing_database_does_not_rerun_migrations() {
    let path = std::env::temp_dir().join(format!("volt-test-{}.db", new_id()));

    let workspace_id = {
        let db = Db::open(&path).expect("open");
        db.with_connection(|c| workspaces::ensure_default(c)).unwrap().id
    };

    // A second open must find the same data, not a fresh schema.
    let db = Db::open(&path).expect("reopen");
    let all = db.with_connection(|c| workspaces::list(c)).unwrap();
    assert_eq!(all.len(), 1);
    assert_eq!(all[0].id, workspace_id);

    drop(db);
    let _ = std::fs::remove_file(&path);
}

#[test]
fn ui_state_survives_a_restart() {
    use volt_lib::storage::app_state;
    let path = std::env::temp_dir().join(format!("volt-test-{}.db", new_id()));

    {
        let db = Db::open(&path).expect("open");
        db.with_connection(|c| {
            app_state::set(c, "sidebarWidth", "312")?;
            app_state::set(c, "activeWorkspaceId", "ws-1")
        })
        .unwrap();
    }

    let db = Db::open(&path).expect("reopen");
    let stored = db.with_connection(|c| app_state::all(c)).unwrap();
    assert_eq!(stored.get("sidebarWidth").map(String::as_str), Some("312"));
    assert_eq!(stored.get("activeWorkspaceId").map(String::as_str), Some("ws-1"));

    drop(db);
    let _ = std::fs::remove_file(&path);
}


// ---------------------------------------------------------------------------
// Assertions and captures
// ---------------------------------------------------------------------------

fn tests_fixture() -> StoredTests {
    StoredTests {
        assertions: vec![StoredAssertion {
            id: "a1".into(),
            enabled: true,
            source: "status".into(),
            path: String::new(),
            operator: "equals".into(),
            expected: "200".into(),
        }],
        captures: vec![StoredCapture {
            id: "c1".into(),
            enabled: true,
            source: "json".into(),
            path: "data.token".into(),
            variable: "token".into(),
            secret: true,
        }],
        capture_target: "env-dev".into(),
    }
}

#[test]
fn a_requests_assertions_and_captures_survive_a_round_trip() {
    let db = db();
    let saved = db
        .with_connection(|conn| {
            let workspace = workspaces::ensure_default(conn)?;
            let collection = collections::create(conn, &workspace.id, "API", "")?;

            let mut input = request_input(&collection.id, None, "Login");
            input.tests = tests_fixture();
            requests::create(conn, store(), &input)
        })
        .unwrap();

    let reloaded = db
        .with_connection(|conn| requests::get(conn, &saved.id))
        .unwrap();

    assert_eq!(reloaded.tests, tests_fixture());
}

#[test]
fn the_environment_a_capture_writes_to_survives_a_round_trip() {
    // Dropping this on the way to storage is invisible until the next send:
    // the rule still runs, the value still lands in memory, and the
    // environment variable the user pointed it at is never written.
    let db = db();
    let saved = db
        .with_connection(|conn| {
            let workspace = workspaces::ensure_default(conn)?;
            let collection = collections::create(conn, &workspace.id, "API", "")?;

            let mut input = request_input(&collection.id, None, "Login");
            input.tests = tests_fixture();
            let saved = requests::create(conn, store(), &input)?;
            requests::get(conn, &saved.id)
        })
        .unwrap();

    assert_eq!(saved.tests.capture_target, "env-dev");
}

#[test]
fn a_capture_stores_its_rule_but_never_a_value() {
    // The column holds the rule only. Nothing in the schema can hold a captured
    // credential, which is the point.
    let db = db();
    let saved = db
        .with_connection(|conn| {
            let workspace = workspaces::ensure_default(conn)?;
            let collection = collections::create(conn, &workspace.id, "API", "")?;
            let mut input = request_input(&collection.id, None, "Login");
            input.tests = tests_fixture();
            requests::create(conn, store(), &input)
        })
        .unwrap();

    let raw: String = db
        .with_connection(|conn| {
            Ok(conn.query_row(
                "SELECT tests FROM saved_requests WHERE id = ?1",
                [&saved.id],
                |r| r.get(0),
            )?)
        })
        .unwrap();

    assert!(raw.contains("data.token"), "the rule is stored");
    assert!(raw.contains("\"secret\":true"));
    assert!(!raw.contains("value"), "a capture has no value to store");
}

#[test]
fn duplicating_a_request_copies_its_tests() {
    let db = db();
    let copy = db
        .with_connection(|conn| {
            let workspace = workspaces::ensure_default(conn)?;
            let collection = collections::create(conn, &workspace.id, "API", "")?;
            let mut input = request_input(&collection.id, None, "Login");
            input.tests = tests_fixture();
            let saved = requests::create(conn, store(), &input)?;
            requests::duplicate(conn, store(), &saved.id)
        })
        .unwrap();

    assert_eq!(copy.tests, tests_fixture());
}

#[test]
fn a_request_written_before_tests_existed_reads_back_empty() {
    let db = db();
    let saved = db
        .with_connection(|conn| {
            let workspace = workspaces::ensure_default(conn)?;
            let collection = collections::create(conn, &workspace.id, "API", "")?;
            let input = request_input(&collection.id, None, "Old");
            let saved = requests::create(conn, store(), &input)?;

            // What the v2 schema left behind: the column default.
            conn.execute(
                "UPDATE saved_requests SET tests = '' WHERE id = ?1",
                [&saved.id],
            )?;
            requests::get(conn, &saved.id)
        })
        .unwrap();

    assert_eq!(saved.tests, StoredTests::default());
}
