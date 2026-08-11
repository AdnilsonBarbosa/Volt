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
        let tx = conn.transaction()?;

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
