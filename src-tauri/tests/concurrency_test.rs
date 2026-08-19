//! Two copies of Fogo open at once.
//!
//! Nothing stops a user launching the app twice, so the question is not whether
//! it happens but what happens when it does. The database is opened in WAL
//! mode with a busy timeout, which should mean concurrent readers, serialised
//! writers, and no corruption — this checks that rather than trusting it.

use std::sync::Arc;
use std::thread;
use fogo_lib::secrets::SecretStore;
use fogo_lib::storage::models::*;
use fogo_lib::storage::{collections, requests, workspaces, Db};

fn temp_db_path(name: &str) -> std::path::PathBuf {
    use std::sync::atomic::{AtomicU32, Ordering};
    static N: AtomicU32 = AtomicU32::new(0);
    std::env::temp_dir().join(format!(
        "fogo-conc-{}-{}-{name}.db",
        std::process::id(),
        N.fetch_add(1, Ordering::Relaxed)
    ))
}

fn remove_db(path: &std::path::Path) {
    let _ = std::fs::remove_file(path);
    for suffix in ["-wal", "-shm"] {
        let mut sidecar = path.as_os_str().to_os_string();
        sidecar.push(suffix);
        let _ = std::fs::remove_file(std::path::PathBuf::from(sidecar));
    }
}

fn store() -> &'static SecretStore {
    use std::sync::OnceLock;
    static STORE: OnceLock<SecretStore> = OnceLock::new();
    STORE.get_or_init(SecretStore::in_memory)
}

fn request_input(collection_id: &str, name: &str) -> RequestInput {
    RequestInput {
        collection_id: collection_id.into(),
        folder_id: None,
        name: name.into(),
        method: "GET".into(),
        url: "https://api.example.com/x".into(),
        params: vec![],
        headers: vec![],
        body: StoredBody::default(),
        settings: RequestSettings::default(),
        auth: Default::default(),
        tests: Default::default(),
    }
}

#[test]
fn two_instances_can_write_at_the_same_time_without_corrupting_anything() {
    let path = temp_db_path("two-writers");

    // The first instance sets the database up.
    let collection_id = {
        let db = Db::open(&path).expect("first instance opens");
        db.with_connection(|conn| {
            let workspace = workspaces::ensure_default(conn)?;
            let collection = collections::create(conn, &workspace.id, "Shared", "")?;
            Ok(collection.id)
        })
        .unwrap()
    };

    // Two more, writing to the same file at once.
    let path_a = Arc::new(path.clone());
    let path_b = Arc::new(path.clone());
    let id_a = collection_id.clone();
    let id_b = collection_id.clone();

    let a = thread::spawn(move || {
        let db = Db::open(&path_a).expect("instance A opens");
        for i in 0..25 {
            db.with_connection(|conn| requests::create(conn, store(), &request_input(&id_a, &format!("A{i}"))))
                .expect("instance A writes");
        }
    });

    let b = thread::spawn(move || {
        let db = Db::open(&path_b).expect("instance B opens");
        for i in 0..25 {
            db.with_connection(|conn| requests::create(conn, store(), &request_input(&id_b, &format!("B{i}"))))
                .expect("instance B writes");
        }
    });

    a.join().expect("instance A finished");
    b.join().expect("instance B finished");

    // A third instance reads what both wrote.
    let db = Db::open(&path).expect("reopen");
    let (rows, integrity) = db
        .with_connection(|conn| {
            let rows = requests::list_for_collection(conn, &collection_id)?;
            let integrity: String =
                conn.query_row("PRAGMA integrity_check", [], |row| row.get(0))?;
            Ok((rows, integrity))
        })
        .unwrap();

    drop(db);
    remove_db(&path);

    assert_eq!(integrity, "ok", "the database reported damage");
    assert_eq!(rows.len(), 50, "one instance's writes were lost");

    // Both sets survived, so neither overwrote the other.
    assert_eq!(rows.iter().filter(|r| r.name.starts_with('A')).count(), 25);
    assert_eq!(rows.iter().filter(|r| r.name.starts_with('B')).count(), 25);
}

#[test]
fn a_second_instance_sees_what_the_first_one_wrote() {
    let path = temp_db_path("read-across");

    let first = Db::open(&path).expect("first opens");
    let collection_id = first
        .with_connection(|conn| {
            let workspace = workspaces::ensure_default(conn)?;
            let collection = collections::create(conn, &workspace.id, "Shared", "")?;
            requests::create(conn, store(), &request_input(&collection.id, "Written by one"))?;
            Ok(collection.id)
        })
        .unwrap();

    // Opened while the first is still holding the file.
    let second = Db::open(&path).expect("second opens alongside the first");
    let rows = second
        .with_connection(|conn| requests::list_for_collection(conn, &collection_id))
        .unwrap();

    drop(first);
    drop(second);
    remove_db(&path);

    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].name, "Written by one");
}

#[test]
fn migrations_do_not_run_twice_when_two_instances_start_together() {
    // Both would try to migrate a fresh database at the same moment. Running a
    // migration twice, or half of one, is how a schema gets wrecked.
    let path = temp_db_path("race-migrations");
    let path_a = Arc::new(path.clone());
    let path_b = Arc::new(path.clone());

    let a = thread::spawn(move || Db::open(&path_a).map(|_| ()));
    let b = thread::spawn(move || Db::open(&path_b).map(|_| ()));

    let version_a = a.join().unwrap();
    let version_b = b.join().unwrap();

    let db = Db::open(&path).expect("reopen");
    let applied: i64 = db
        .with_connection(|conn| {
            Ok(conn.query_row("SELECT COUNT(*) FROM schema_migrations", [], |r| r.get(0))?)
        })
        .unwrap();
    let integrity: String = db
        .with_connection(|conn| Ok(conn.query_row("PRAGMA integrity_check", [], |r| r.get(0))?))
        .unwrap();

    drop(db);
    remove_db(&path);

    assert!(
        version_a.is_ok() && version_b.is_ok(),
        "one instance failed to open: {version_a:?} / {version_b:?}"
    );
    assert_eq!(integrity, "ok");
    assert_eq!(
        applied as i32,
        fogo_lib::storage::migrations::latest_version(),
        "each migration must be recorded exactly once"
    );
}
