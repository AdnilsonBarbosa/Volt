//! A collection written to a folder, and read back.
//!
//! Against a real filesystem in a temporary directory: what matters here is
//! what ends up on disk, and a mocked one would not answer that.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use fogo_lib::auth::{AuthConfig, AuthType};
use fogo_lib::filestore::{read_collection, slug, write_collection};
use fogo_lib::secrets::SecretStore;
use fogo_lib::storage::models::*;
use fogo_lib::storage::{collections, environments, folders, requests, workspaces, Db};

fn db() -> Db {
    Db::open_in_memory().expect("in-memory database")
}

fn store() -> &'static SecretStore {
    static STORE: OnceLock<SecretStore> = OnceLock::new();
    STORE.get_or_init(SecretStore::in_memory)
}

/// A directory that is removed when the test ends.
struct TempDir(PathBuf);

impl TempDir {
    fn new(label: &str) -> Self {
        use std::sync::atomic::{AtomicU32, Ordering};
        static COUNTER: AtomicU32 = AtomicU32::new(0);

        let path = std::env::temp_dir().join(format!(
            "fogo-files-{}-{}-{label}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&path).expect("temp dir");
        TempDir(path)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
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

fn request_input(collection_id: &str, folder_id: Option<&str>, name: &str) -> RequestInput {
    RequestInput {
        collection_id: collection_id.into(),
        folder_id: folder_id.map(str::to_string),
        name: name.into(),
        method: "GET".into(),
        url: "{{baseUrl}}/users".into(),
        params: vec![],
        headers: vec![],
        body: StoredBody::default(),
        settings: RequestSettings::default(),
        auth: AuthConfig::default(),
        tests: StoredTests::default(),
    }
}

/// A collection with a folder, three requests and an environment.
fn seed(db: &Db) -> (String, String) {
    db.with_connection(|conn| {
        let workspace = workspaces::ensure_default(conn).unwrap().id;
        let collection = collections::create(conn, &workspace, "Test API", "The one we test").unwrap();
        let folder = folders::create_raw(conn, &collection.id, None, "Users", 0).unwrap();

        let mut ping = request_input(&collection.id, None, "Ping");
        ping.url = "{{baseUrl}}/ping".into();
        ping.headers = vec![kv("Accept", "application/json")];
        requests::create(conn, store(), &ping).unwrap();

        requests::create(conn, store(), &request_input(&collection.id, Some(&folder.id), "List users"))
            .unwrap();

        let mut create = request_input(&collection.id, Some(&folder.id), "Create user");
        create.method = "POST".into();
        create.body = StoredBody {
            body_type: "json".into(),
            raw: r#"{"name":"{{name}}"}"#.into(),
            form: vec![],
            graphql_variables: String::new(),
        };
        requests::create(conn, store(), &create).unwrap();

        let environment = environments::create(conn, &workspace, "Dev").unwrap();
        environments::set_variables(
            conn,
            store(),
            &environment.id,
            &[
                EnvironmentVariable {
                    id: new_id(),
                    name: "baseUrl".into(),
                    value: "https://api.dev".into(),
                    secret: false,
                    enabled: true,
                    sort_order: 0,
                    secret_dirty: false,
                },
                EnvironmentVariable {
                    id: new_id(),
                    name: "token".into(),
                    value: "super-secret-token".into(),
                    secret: true,
                    enabled: true,
                    sort_order: 1,
                    secret_dirty: true,
                },
            ],
        )
        .unwrap();

        Ok::<_, fogo_lib::storage::StorageError>((workspace, collection.id))
    })
    .unwrap()
}

fn read(path: &Path) -> String {
    std::fs::read_to_string(path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

#[test]
fn a_collection_becomes_a_readable_folder() {
    let db = db();
    let (_, collection_id) = seed(&db);
    let dir = TempDir::new("write");

    let report = db
        .with_connection(|conn| write_collection(conn, &collection_id, dir.path()))
        .unwrap();

    assert_eq!(report.collection, "Test API");
    assert_eq!(report.requests, 3);
    assert_eq!(report.folders, 1);
    assert_eq!(report.environments, 1);

    // The layout a person would expect to find in a repository.
    assert!(dir.path().join("fogo.json").is_file());
    assert!(dir.path().join("01-ping.json").is_file());
    assert!(dir.path().join("02-users").is_dir());
    assert!(dir.path().join("02-users/folder.json").is_file());
    assert!(dir.path().join("02-users/01-list-users.json").is_file());
    assert!(dir.path().join("02-users/02-create-user.json").is_file());
    assert!(dir.path().join("environments/dev.json").is_file());
}

#[test]
fn every_file_is_json_a_person_can_read() {
    let db = db();
    let (_, collection_id) = seed(&db);
    let dir = TempDir::new("readable");

    db.with_connection(|conn| write_collection(conn, &collection_id, dir.path()))
        .unwrap();

    let ping = read(&dir.path().join("01-ping.json"));
    let parsed: serde_json::Value = serde_json::from_str(&ping).unwrap();

    assert_eq!(parsed["name"], "Ping");
    assert_eq!(parsed["url"], "{{baseUrl}}/ping", "the URL stays as written");
    assert_eq!(parsed["headers"][0]["key"], "Accept");
    // Indented and newline-terminated: the two things that make a diff read.
    assert!(ping.contains("\n  "));
    assert!(ping.ends_with('\n'));
}

#[test]
fn no_credential_reaches_the_folder() {
    let db = db();
    let (_, collection_id) = seed(&db);

    // A literal token on the collection, and a secret environment variable —
    // the two ways a credential could travel.
    db.with_connection(|conn| {
        collections::set_auth(
            conn,
            store(),
            &collection_id,
            &AuthConfig {
                auth_type: AuthType::Bearer,
                token: "literal-collection-token".into(),
                ..Default::default()
            },
        )
    })
    .unwrap();

    let dir = TempDir::new("secrets");
    db.with_connection(|conn| write_collection(conn, &collection_id, dir.path()))
        .unwrap();

    let mut all = String::new();
    for entry in walk(dir.path()) {
        all.push_str(&read(&entry));
    }

    assert!(!all.contains("literal-collection-token"), "a collection token was written out");
    assert!(!all.contains("super-secret-token"), "a secret variable's value was written out");

    // The shape survives, so a colleague sees what to supply.
    let manifest: serde_json::Value = serde_json::from_str(&read(&dir.path().join("fogo.json"))).unwrap();
    assert_eq!(manifest["auth"]["type"], "bearer");
    assert_eq!(manifest["auth"]["token"], "");

    let environment: serde_json::Value =
        serde_json::from_str(&read(&dir.path().join("environments/dev.json"))).unwrap();
    let token = environment["variables"]
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["name"] == "token")
        .unwrap();
    assert_eq!(token["secret"], true);
    assert_eq!(token["value"], "");
}

#[test]
fn a_variable_reference_is_kept_because_it_is_not_a_credential() {
    let db = db();
    let (_, collection_id) = seed(&db);

    db.with_connection(|conn| {
        collections::set_auth(
            conn,
            store(),
            &collection_id,
            &AuthConfig {
                auth_type: AuthType::Bearer,
                token: "{{token}}".into(),
                ..Default::default()
            },
        )
    })
    .unwrap();

    let dir = TempDir::new("reference");
    db.with_connection(|conn| write_collection(conn, &collection_id, dir.path()))
        .unwrap();

    let manifest: serde_json::Value = serde_json::from_str(&read(&dir.path().join("fogo.json"))).unwrap();
    assert_eq!(manifest["auth"]["token"], "{{token}}");
}

#[test]
fn writing_again_leaves_no_trace_of_a_deleted_request() {
    let db = db();
    let (_, collection_id) = seed(&db);
    let dir = TempDir::new("rewrite");

    db.with_connection(|conn| write_collection(conn, &collection_id, dir.path()))
        .unwrap();
    assert!(dir.path().join("01-ping.json").is_file());

    // Remove the first request and write again.
    let ping = db
        .with_connection(|conn| requests::list_for_collection(conn, &collection_id))
        .unwrap()
        .into_iter()
        .find(|r| r.name == "Ping")
        .unwrap();
    db.with_connection(|conn| requests::delete(conn, store(), &ping.id)).unwrap();

    db.with_connection(|conn| write_collection(conn, &collection_id, dir.path()))
        .unwrap();

    assert!(
        !dir.path().join("01-ping.json").is_file(),
        "a deleted request must disappear from the folder, or the repository lies"
    );
    assert!(dir.path().join("01-users").is_dir(), "the folder took the first slot");
}

#[test]
fn a_file_fogo_did_not_write_is_left_alone() {
    let db = db();
    let (_, collection_id) = seed(&db);
    let dir = TempDir::new("readme");

    db.with_connection(|conn| write_collection(conn, &collection_id, dir.path()))
        .unwrap();

    std::fs::write(dir.path().join("README.md"), "# Our API").unwrap();
    std::fs::write(dir.path().join(".gitignore"), "*.log").unwrap();

    db.with_connection(|conn| write_collection(conn, &collection_id, dir.path()))
        .unwrap();

    assert_eq!(read(&dir.path().join("README.md")), "# Our API");
    assert!(dir.path().join(".gitignore").is_file());
}

#[test]
fn a_folder_holding_something_else_is_refused() {
    let db = db();
    let (_, collection_id) = seed(&db);
    let dir = TempDir::new("occupied");
    std::fs::write(dir.path().join("important.txt"), "do not delete").unwrap();

    let error = db
        .with_connection(|conn| write_collection(conn, &collection_id, dir.path()))
        .unwrap_err();

    assert!(error.detail().contains("empty folder"), "got {}", error.detail());
    assert!(dir.path().join("important.txt").is_file(), "nothing may be touched");
}

#[test]
fn a_collection_named_like_a_path_cannot_escape_the_folder() {
    let db = db();
    let (workspace, _) = seed(&db);

    let collection = db
        .with_connection(|conn| collections::create(conn, &workspace, "../escape", ""))
        .unwrap();
    db.with_connection(|conn| {
        requests::create(conn, store(), &request_input(&collection.id, None, "../../etc/passwd"))
    })
    .unwrap();

    let dir = TempDir::new("escape");
    db.with_connection(|conn| write_collection(conn, &collection.id, dir.path()))
        .unwrap();

    for entry in walk(dir.path()) {
        assert!(
            entry.starts_with(dir.path()),
            "{} escaped the chosen folder",
            entry.display()
        );
    }
    assert_eq!(slug("../../etc/passwd"), "etc-passwd");
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

#[test]
fn a_folder_round_trips_into_the_same_collection() {
    let db = db();
    let (workspace, collection_id) = seed(&db);
    let dir = TempDir::new("roundtrip");

    db.with_connection(|conn| write_collection(conn, &collection_id, dir.path()))
        .unwrap();

    let report = db
        .with_connection(|conn| read_collection(conn, store(), dir.path(), &workspace))
        .unwrap();

    assert_eq!(report.collection, "Test API");
    assert_eq!(report.requests, 3);
    assert_eq!(report.folders, 1);
    assert!(report.warnings.is_empty(), "{:?}", report.warnings);

    // A second collection, not a merge into the first.
    let all = db.with_connection(|conn| collections::list(conn, &workspace)).unwrap();
    let imported = all.iter().find(|c| c.id != collection_id).expect("the imported collection");
    assert_eq!(imported.description, "The one we test");

    let imported_requests = db
        .with_connection(|conn| requests::list_for_collection(conn, &imported.id))
        .unwrap();
    assert_eq!(imported_requests.len(), 3);

    let ping = imported_requests.iter().find(|r| r.name == "Ping").unwrap();
    assert_eq!(ping.url, "{{baseUrl}}/ping");
    assert_eq!(ping.headers[0].key, "Accept");

    let create = imported_requests.iter().find(|r| r.name == "Create user").unwrap();
    assert_eq!(create.method, "POST");
    assert_eq!(create.body.raw, r#"{"name":"{{name}}"}"#);
}

#[test]
fn the_filename_order_is_the_order_that_comes_back() {
    let db = db();
    let (workspace, collection_id) = seed(&db);
    let dir = TempDir::new("order");

    db.with_connection(|conn| write_collection(conn, &collection_id, dir.path()))
        .unwrap();

    // Reorder by renaming, which is what a person editing files would do.
    std::fs::rename(
        dir.path().join("02-users/01-list-users.json"),
        dir.path().join("02-users/09-list-users.json"),
    )
    .unwrap();

    let imported = db
        .with_connection(|conn| {
            read_collection(conn, store(), dir.path(), &workspace)?;
            let all = collections::list(conn, &workspace)?;
            let imported = all.into_iter().find(|c| c.id != collection_id).unwrap();
            requests::list_for_collection(conn, &imported.id)
        })
        .unwrap();

    let in_folder: Vec<&str> = imported
        .iter()
        .filter(|r| r.folder_id.is_some())
        .map(|r| r.name.as_str())
        .collect();

    assert_eq!(in_folder, vec!["Create user", "List users"]);
}

#[test]
fn a_secret_variable_arrives_named_but_empty() {
    let db = db();
    let (workspace, collection_id) = seed(&db);
    let dir = TempDir::new("env");

    db.with_connection(|conn| write_collection(conn, &collection_id, dir.path()))
        .unwrap();
    db.with_connection(|conn| read_collection(conn, store(), dir.path(), &workspace))
        .unwrap();

    let environments = db.with_connection(|conn| environments::list(conn, &workspace)).unwrap();
    let imported = environments.iter().filter(|e| e.name == "Dev").last().unwrap();

    let token = imported.variables.iter().find(|v| v.name == "token").unwrap();
    assert!(token.secret, "it must still be marked secret");
    assert_eq!(token.value, "", "and it must arrive with no value to fill in");

    let base = imported.variables.iter().find(|v| v.name == "baseUrl").unwrap();
    assert_eq!(base.value, "https://api.dev", "a plain variable travels intact");
}

#[test]
fn a_folder_that_is_not_a_collection_is_refused() {
    let db = db();
    let (workspace, _) = seed(&db);
    let dir = TempDir::new("notours");
    std::fs::write(dir.path().join("something.json"), "{}").unwrap();

    let error = db
        .with_connection(|conn| read_collection(conn, store(), dir.path(), &workspace))
        .unwrap_err();

    assert!(error.detail().contains("fogo.json"), "got {}", error.detail());
}

#[test]
fn the_manifest_does_not_call_itself_a_single_file_export() {
    // The two formats shared one marker in the first build, which made the
    // import dialog claim a folder manifest with full confidence and produce
    // an empty collection. They must never be confusable again.
    let db = db();
    let (_, collection_id) = seed(&db);
    let dir = TempDir::new("marker");

    db.with_connection(|conn| write_collection(conn, &collection_id, dir.path()))
        .unwrap();

    let manifest: serde_json::Value =
        serde_json::from_str(&read(&dir.path().join("fogo.json"))).unwrap();

    assert_eq!(manifest["format"], "fogo.collection.folder");
    assert_ne!(
        manifest["format"], "fogo.collection",
        "that marker belongs to the single-file export"
    );
}

#[test]
fn a_folder_written_by_the_first_build_still_opens() {
    // Folders with the old marker exist on disk. Refusing them would be a
    // regression of our own making.
    let db = db();
    let (workspace, collection_id) = seed(&db);
    let dir = TempDir::new("legacy");

    db.with_connection(|conn| write_collection(conn, &collection_id, dir.path()))
        .unwrap();

    let path = dir.path().join("fogo.json");
    let downgraded = read(&path).replace("fogo.collection.folder", "fogo.collection");
    std::fs::write(&path, downgraded).unwrap();

    let report = db
        .with_connection(|conn| read_collection(conn, store(), dir.path(), &workspace))
        .unwrap();

    assert_eq!(report.requests, 3);
}

#[test]
fn a_single_file_export_is_not_mistaken_for_a_folder() {
    let db = db();
    let (workspace, _) = seed(&db);
    let dir = TempDir::new("singlefile");

    // What `core/export/fogo.ts` writes, dropped into a folder by hand.
    std::fs::write(
        dir.path().join("fogo.json"),
        r#"{"format":"fogo.collection","version":1,"collection":{"name":"Billing","requests":[]}}"#,
    )
    .unwrap();

    let error = db
        .with_connection(|conn| read_collection(conn, store(), dir.path(), &workspace))
        .unwrap_err();

    assert!(
        error.detail().contains("written by something else"),
        "got {}",
        error.detail()
    );
}

#[test]
fn a_collection_from_a_newer_fogo_is_refused_rather_than_half_read() {
    let db = db();
    let (workspace, _) = seed(&db);
    let dir = TempDir::new("newer");
    std::fs::write(
        dir.path().join("fogo.json"),
        r#"{"format":"fogo.collection","version":99,"name":"Future"}"#,
    )
    .unwrap();

    let error = db
        .with_connection(|conn| read_collection(conn, store(), dir.path(), &workspace))
        .unwrap_err();

    assert!(error.detail().contains("newer version"), "got {}", error.detail());
}

#[test]
fn one_unreadable_file_costs_one_warning_rather_than_the_whole_import() {
    let db = db();
    let (workspace, collection_id) = seed(&db);
    let dir = TempDir::new("broken");

    db.with_connection(|conn| write_collection(conn, &collection_id, dir.path()))
        .unwrap();
    std::fs::write(dir.path().join("01-ping.json"), "{ not json").unwrap();

    let report = db
        .with_connection(|conn| read_collection(conn, store(), dir.path(), &workspace))
        .unwrap();

    assert_eq!(report.requests, 2, "the rest still came in");
    assert_eq!(report.warnings.len(), 1);
    assert!(report.warnings[0].contains("01-ping.json"));
}

#[test]
fn a_hand_written_file_without_a_prefix_is_still_imported() {
    let db = db();
    let (workspace, collection_id) = seed(&db);
    let dir = TempDir::new("noprefix");

    db.with_connection(|conn| write_collection(conn, &collection_id, dir.path()))
        .unwrap();
    std::fs::rename(dir.path().join("01-ping.json"), dir.path().join("ping.json")).unwrap();

    let report = db
        .with_connection(|conn| read_collection(conn, store(), dir.path(), &workspace))
        .unwrap();

    assert_eq!(report.requests, 3, "it sorts last, but it is not dropped");
}

// ---------------------------------------------------------------------------
// Folders written before the application was renamed
//
// A collection folder lives in somebody's repository. Renaming the product
// must not make yesterday's checkout unreadable — that would be a failure of
// ours charged to them.
// ---------------------------------------------------------------------------

/// Turns a folder this build wrote back into one the previous name wrote.
fn rewind_to_the_old_name(root: &Path) {
    let manifest = read(&root.join("fogo.json")).replace("fogo.collection", "volt.collection");
    std::fs::write(root.join("volt.json"), manifest).unwrap();
    std::fs::remove_file(root.join("fogo.json")).unwrap();
}

#[test]
fn a_folder_written_under_the_old_name_still_opens() {
    let db = db();
    let (workspace, collection_id) = seed(&db);
    seed_collection_variables(&db, &collection_id);
    let dir = TempDir::new("oldname");

    db.with_connection(|conn| write_collection(conn, &collection_id, dir.path()))
        .unwrap();
    rewind_to_the_old_name(dir.path());

    let report = db
        .with_connection(|conn| read_collection(conn, store(), dir.path(), &workspace))
        .unwrap();

    assert_eq!(report.requests, 3);
    assert!(report.warnings.is_empty(), "got {:?}", report.warnings);

    // Including what the collection itself defines: the variables travel in
    // the manifest, so an old manifest that is read at all must yield them.
    let imported = db
        .with_connection(|conn| collections::list(conn, &workspace))
        .unwrap()
        .into_iter()
        .find(|c| c.id != collection_id)
        .expect("an imported collection");
    let layer = db
        .with_connection(|conn| environments::collection_variables(conn, &imported.id))
        .unwrap();
    assert_eq!(
        layer.variables.iter().find(|v| v.name == "baseUrl").unwrap().value,
        "https://a.dev"
    );
}

#[test]
fn writing_over_an_old_folder_leaves_one_manifest_behind() {
    let db = db();
    let (_, collection_id) = seed(&db);
    let dir = TempDir::new("oldname-rewrite");

    db.with_connection(|conn| write_collection(conn, &collection_id, dir.path()))
        .unwrap();
    rewind_to_the_old_name(dir.path());

    // Saving again must not refuse the folder as somebody else's, and must
    // not leave two manifests each claiming to describe the collection.
    db.with_connection(|conn| write_collection(conn, &collection_id, dir.path()))
        .unwrap();

    assert!(dir.path().join("fogo.json").is_file());
    assert!(
        !dir.path().join("volt.json").exists(),
        "the old manifest was left beside the new one"
    );
}

// ---------------------------------------------------------------------------
// The collection's own variables
//
// They travel with the collection, not in the environments folder: a clone
// whose requests all say `{{baseUrl}}` and whose repository never said what
// that is has imported nothing anybody can send.
// ---------------------------------------------------------------------------

/// Sets the collection's own variables, one plain and one secret.
fn seed_collection_variables(db: &Db, collection_id: &str) {
    db.with_connection(|conn| {
        let layer = environments::collection_variables(conn, collection_id)?;
        environments::set_variables(
            conn,
            store(),
            &layer.id,
            &[
                EnvironmentVariable {
                    id: new_id(),
                    name: "baseUrl".into(),
                    value: "https://a.dev".into(),
                    secret: false,
                    enabled: true,
                    sort_order: 0,
                    secret_dirty: false,
                },
                EnvironmentVariable {
                    id: new_id(),
                    name: "apiKey".into(),
                    value: "the-real-key".into(),
                    secret: true,
                    enabled: true,
                    sort_order: 1,
                    secret_dirty: true,
                },
            ],
        )
    })
    .unwrap();
}

#[test]
fn the_collections_own_variables_are_written_beside_it() {
    let db = db();
    let (_, collection_id) = seed(&db);
    seed_collection_variables(&db, &collection_id);
    let dir = TempDir::new("collvars");

    db.with_connection(|conn| write_collection(conn, &collection_id, dir.path()))
        .unwrap();

    let manifest = read(&dir.path().join("fogo.json"));
    assert!(manifest.contains("baseUrl"), "got {manifest}");
    assert!(manifest.contains("https://a.dev"));
    // The name of a secret is useful in a repository; its value is not there.
    assert!(manifest.contains("apiKey"));
    assert!(!manifest.contains("the-real-key"), "a secret reached the file: {manifest}");
}

#[test]
fn a_cloned_collection_still_knows_its_own_base_url() {
    let db = db();
    let (workspace, collection_id) = seed(&db);
    seed_collection_variables(&db, &collection_id);
    let dir = TempDir::new("collvars-back");

    db.with_connection(|conn| write_collection(conn, &collection_id, dir.path()))
        .unwrap();
    db.with_connection(|conn| read_collection(conn, store(), dir.path(), &workspace))
        .unwrap();

    // The imported one is the second collection in the workspace.
    let imported = db
        .with_connection(|conn| collections::list(conn, &workspace))
        .unwrap()
        .into_iter()
        .find(|c| c.id != collection_id)
        .expect("an imported collection");

    let layer = db
        .with_connection(|conn| environments::collection_variables(conn, &imported.id))
        .unwrap();

    let base = layer.variables.iter().find(|v| v.name == "baseUrl").expect("baseUrl");
    assert_eq!(base.value, "https://a.dev");

    let key = layer.variables.iter().find(|v| v.name == "apiKey").expect("apiKey");
    assert!(key.secret, "still marked secret, so it is asked for and not guessed");
    assert_eq!(key.value, "", "and it arrived without a value, because none travelled");
}

#[test]
fn the_layer_does_not_turn_up_in_the_environments_list() {
    let db = db();
    let (workspace, collection_id) = seed(&db);
    seed_collection_variables(&db, &collection_id);
    let dir = TempDir::new("collvars-list");

    db.with_connection(|conn| write_collection(conn, &collection_id, dir.path()))
        .unwrap();

    // Only "Dev" is an environment; the collection's variables are not one, so
    // the folder must not offer them as something to select.
    let files = walk(&dir.path().join("environments"));
    assert_eq!(files.len(), 1, "got {files:?}");
    assert!(files[0].to_string_lossy().contains("dev"));

    db.with_connection(|conn| read_collection(conn, store(), dir.path(), &workspace))
        .unwrap();
    let listed = db
        .with_connection(|conn| environments::list(conn, &workspace))
        .unwrap();
    assert!(
        listed.iter().all(|e| e.name != "Collection variables"),
        "got {:?}",
        listed.iter().map(|e| &e.name).collect::<Vec<_>>()
    );
}

/// Every file under a directory, recursively.
fn walk(root: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let Ok(entries) = std::fs::read_dir(root) else {
        return out;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            out.extend(walk(&path));
        } else {
            out.push(path);
        }
    }
    out
}
