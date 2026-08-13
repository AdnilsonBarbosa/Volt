//! Versioned schema migrations.
//!
//! Each migration runs inside its own transaction and bumps `user_version`.
//! A failure rolls that migration back and aborts the run — the database is
//! never dropped, recreated, or "fixed" by deleting the user's data.

use crate::storage::error::StorageError;
use rusqlite::Connection;

pub struct Migration {
    pub version: i32,
    pub name: &'static str,
    pub sql: &'static str,
}

const V1_INITIAL: &str = r#"
CREATE TABLE workspaces (
    id          TEXT    PRIMARY KEY,
    name        TEXT    NOT NULL,
    sort_order  INTEGER NOT NULL DEFAULT 0,
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
);

CREATE TABLE collections (
    id           TEXT    PRIMARY KEY,
    workspace_id TEXT    NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    name         TEXT    NOT NULL,
    description  TEXT    NOT NULL DEFAULT '',
    sort_order   INTEGER NOT NULL DEFAULT 0,
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL
);
CREATE INDEX idx_collections_workspace ON collections(workspace_id, sort_order);

CREATE TABLE folders (
    id               TEXT    PRIMARY KEY,
    collection_id    TEXT    NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
    parent_folder_id TEXT    REFERENCES folders(id) ON DELETE CASCADE,
    name             TEXT    NOT NULL,
    sort_order       INTEGER NOT NULL DEFAULT 0,
    created_at       INTEGER NOT NULL,
    updated_at       INTEGER NOT NULL
);
CREATE INDEX idx_folders_collection ON folders(collection_id, sort_order);
CREATE INDEX idx_folders_parent     ON folders(parent_folder_id);

CREATE TABLE saved_requests (
    id            TEXT    PRIMARY KEY,
    collection_id TEXT    NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
    folder_id     TEXT    REFERENCES folders(id) ON DELETE CASCADE,
    name          TEXT    NOT NULL,
    method        TEXT    NOT NULL,
    url           TEXT    NOT NULL,
    params        TEXT    NOT NULL DEFAULT '[]',
    headers       TEXT    NOT NULL DEFAULT '[]',
    body          TEXT    NOT NULL DEFAULT '{}',
    settings      TEXT    NOT NULL DEFAULT '{}',
    sort_order    INTEGER NOT NULL DEFAULT 0,
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL
);
CREATE INDEX idx_requests_collection ON saved_requests(collection_id, sort_order);
CREATE INDEX idx_requests_folder     ON saved_requests(folder_id, sort_order);

CREATE TABLE history (
    id            TEXT    PRIMARY KEY,
    workspace_id  TEXT    NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    method        TEXT    NOT NULL,
    url           TEXT    NOT NULL,
    status        INTEGER,
    duration_ms   INTEGER NOT NULL DEFAULT 0,
    response_size INTEGER NOT NULL DEFAULT 0,
    error_kind    TEXT,
    executed_at   INTEGER NOT NULL,
    snapshot      TEXT    NOT NULL DEFAULT '{}'
);
CREATE INDEX idx_history_workspace_time ON history(workspace_id, executed_at DESC);
CREATE INDEX idx_history_executed_at    ON history(executed_at DESC);

CREATE TABLE app_state (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"#;

/// Environments, their variables, and per-request authorization.
///
/// Secret variable values are deliberately absent: `is_secret` marks a row as
/// living in the OS credential vault, and `value` stays empty for those rows.
const V2_ENVIRONMENTS: &str = r#"
CREATE TABLE environments (
    id           TEXT    PRIMARY KEY,
    workspace_id TEXT    NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    name         TEXT    NOT NULL,
    sort_order   INTEGER NOT NULL DEFAULT 0,
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL
);
CREATE INDEX idx_environments_workspace ON environments(workspace_id, sort_order);

CREATE TABLE environment_variables (
    id             TEXT    PRIMARY KEY,
    environment_id TEXT    NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
    name           TEXT    NOT NULL,
    value          TEXT    NOT NULL DEFAULT '',
    is_secret      INTEGER NOT NULL DEFAULT 0,
    enabled        INTEGER NOT NULL DEFAULT 1,
    sort_order     INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_env_vars_environment ON environment_variables(environment_id, sort_order);

ALTER TABLE saved_requests ADD COLUMN auth TEXT NOT NULL DEFAULT '{}';
"#;

/// Per-request assertions and captures.
///
/// One column rather than two tables: these are a small list the editor loads
/// and saves whole, and they are meaningless apart from the request that owns
/// them. Captured *values* are never stored — only the rule that produces them.
const V3_TESTS: &str = r#"
ALTER TABLE saved_requests ADD COLUMN tests TEXT NOT NULL DEFAULT '{}';
"#;

/// The environment a collection works against.
///
/// Opening any request in a collection selects it, so the environment follows
/// the work instead of being chosen by hand each time. Nullable, because a
/// collection that has never picked one should keep using whatever is active
/// rather than clearing it.
///
/// `ON DELETE SET NULL` so deleting an environment leaves collections pointing
/// at nothing rather than at an id that no longer resolves.
const V4_COLLECTION_ENVIRONMENT: &str = r#"
ALTER TABLE collections
    ADD COLUMN environment_id TEXT REFERENCES environments(id) ON DELETE SET NULL;
"#;

/// Authorization defined once on a collection.
///
/// A request whose auth type is `inherit` takes this instead of carrying its
/// own copy of the token — the same shape Postman uses, and the reason a
/// collection of forty endpoints needs the credential entered once.
///
/// Literal credentials are stripped before the column is written, exactly as
/// they are for a request: what is stored here is the shape of the auth, never
/// the secret.
const V5_COLLECTION_AUTH: &str = r#"
ALTER TABLE collections ADD COLUMN auth TEXT NOT NULL DEFAULT '{}';
"#;

/// Where a collection is written out as files.
///
/// Remembered rather than asked for each time: without it every commit would
/// begin with a folder picker, and git integration on top of that would be
/// unusable. Empty means the collection is not linked to a folder.
const V6_COLLECTION_FOLDER: &str = r#"
ALTER TABLE collections ADD COLUMN folder_path TEXT NOT NULL DEFAULT '';
"#;

/// Variable layers: globals, and variables that belong to a collection.
///
/// One active environment is only a constraint when it is the *only* place a
/// value can live. Postman and Bruno both have exactly one active environment
/// and make it workable with layers underneath, and this is that.
///
/// Built on the environments table rather than beside it: the value, the
/// enabled flag and — the part that matters — moving a secret into the OS
/// vault are all already written and tested there. A second implementation of
/// that would be a second place for a credential to leak.
///
/// `kind` keeps them apart so the environment picker still lists only
/// environments. `collection_id` is set only for `collection` rows.
const V7_VARIABLE_LAYERS: &str = r#"
ALTER TABLE environments ADD COLUMN kind TEXT NOT NULL DEFAULT 'environment';
ALTER TABLE environments ADD COLUMN collection_id TEXT REFERENCES collections(id) ON DELETE CASCADE;
CREATE INDEX idx_environments_kind ON environments(workspace_id, kind);
CREATE UNIQUE INDEX idx_environments_collection ON environments(collection_id) WHERE collection_id IS NOT NULL;
"#;

pub const MIGRATIONS: &[Migration] = &[
    Migration {
        version: 1,
        name: "initial schema",
        sql: V1_INITIAL,
    },
    Migration {
        version: 2,
        name: "environments and authorization",
        sql: V2_ENVIRONMENTS,
    },
    Migration {
        version: 3,
        name: "request assertions and captures",
        sql: V3_TESTS,
    },
    Migration {
        version: 4,
        name: "collection environment",
        sql: V4_COLLECTION_ENVIRONMENT,
    },
    Migration {
        version: 5,
        name: "collection authorization",
        sql: V5_COLLECTION_AUTH,
    },
    Migration {
        version: 6,
        name: "collection folder path",
        sql: V6_COLLECTION_FOLDER,
    },
    Migration {
        version: 7,
        name: "global and collection variables",
        sql: V7_VARIABLE_LAYERS,
    },
];

pub fn latest_version() -> i32 {
    MIGRATIONS.iter().map(|m| m.version).max().unwrap_or(0)
}

fn current_version(conn: &Connection) -> Result<i32, StorageError> {
    Ok(conn.query_row("PRAGMA user_version", [], |row| row.get(0))?)
}

/// Applies every migration newer than the stored `user_version`.
pub fn run(conn: &mut Connection) -> Result<i32, StorageError> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
            version    INTEGER PRIMARY KEY,
            name       TEXT    NOT NULL,
            applied_at INTEGER NOT NULL
        )",
    )?;

    let mut version = current_version(conn)?;
    let target = latest_version();

    if version > target {
        return Err(StorageError::Migration(format!(
            "database schema is version {version}, but this build only understands {target}"
        )));
    }

    let start = version;
    for migration in MIGRATIONS.iter().filter(|m| m.version > start) {
        // Immediate, so the write lock is taken at BEGIN rather than at the
        // first statement. A deferred transaction would let a second instance
        // read the version, queue behind the first, and then run a migration
        // that had already been applied while it waited.
        let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;

        // Re-read under that lock: the version checked before the loop is what
        // *was* true. Two instances starting together both see 0 there, and
        // only this decides which of them actually applies the migration.
        let current: i32 = tx.query_row("PRAGMA user_version", [], |row| row.get(0))?;
        if current >= migration.version {
            version = current;
            continue;
        }

        tx.execute_batch(migration.sql).map_err(|e| {
            StorageError::Migration(format!(
                "migration {} ({}) failed: {e}",
                migration.version, migration.name
            ))
        })?;

        tx.execute(
            "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?1, ?2, ?3)",
            rusqlite::params![
                migration.version,
                migration.name,
                crate::storage::models::now_millis()
            ],
        )?;

        // PRAGMA cannot be parameterised; the value is a compile-time constant.
        tx.execute_batch(&format!("PRAGMA user_version = {}", migration.version))?;
        tx.commit()?;

        crate::log_info!(
            "storage",
            "applied migration {} ({})",
            migration.version,
            migration.name
        );
        version = migration.version;
    }

    Ok(version)
}
