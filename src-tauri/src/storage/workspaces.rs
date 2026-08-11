use crate::storage::error::StorageError;
use crate::storage::models::{new_id, now_millis, Workspace};
use rusqlite::{params, Connection, Row};

pub const DEFAULT_NAME: &str = "Local Workspace";

fn from_row(row: &Row) -> rusqlite::Result<Workspace> {
    Ok(Workspace {
        id: row.get("id")?,
        name: row.get("name")?,
        sort_order: row.get("sort_order")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

pub fn list(conn: &Connection) -> Result<Vec<Workspace>, StorageError> {
    let mut stmt = conn.prepare(
        "SELECT id, name, sort_order, created_at, updated_at
         FROM workspaces ORDER BY sort_order, created_at",
    )?;
    let rows = stmt.query_map([], from_row)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

pub fn get(conn: &Connection, id: &str) -> Result<Workspace, StorageError> {
    conn.query_row(
        "SELECT id, name, sort_order, created_at, updated_at FROM workspaces WHERE id = ?1",
        params![id],
        from_row,
    )
    .map_err(|e| match e {
        rusqlite::Error::QueryReturnedNoRows => StorageError::NotFound("workspace"),
        other => other.into(),
    })
}

pub fn count(conn: &Connection) -> Result<i64, StorageError> {
    Ok(conn.query_row("SELECT COUNT(*) FROM workspaces", [], |r| r.get(0))?)
}

pub fn create(conn: &Connection, name: &str) -> Result<Workspace, StorageError> {
    let name = name.trim();
    if name.is_empty() {
        return Err(StorageError::InvalidRelation(
            "A workspace needs a name.".into(),
        ));
    }

    let next_order: i64 = conn.query_row(
        "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM workspaces",
        [],
        |r| r.get(0),
    )?;
    let now = now_millis();
    let workspace = Workspace {
        id: new_id(),
        name: name.to_string(),
        sort_order: next_order,
        created_at: now,
        updated_at: now,
    };

    conn.execute(
        "INSERT INTO workspaces (id, name, sort_order, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![
            workspace.id,
            workspace.name,
            workspace.sort_order,
            workspace.created_at,
            workspace.updated_at
        ],
    )?;

    Ok(workspace)
}

pub fn rename(conn: &Connection, id: &str, name: &str) -> Result<Workspace, StorageError> {
    let name = name.trim();
    if name.is_empty() {
        return Err(StorageError::InvalidRelation(
            "A workspace needs a name.".into(),
        ));
    }

    let changed = conn.execute(
        "UPDATE workspaces SET name = ?2, updated_at = ?3 WHERE id = ?1",
        params![id, name, now_millis()],
    )?;
    if changed == 0 {
        return Err(StorageError::NotFound("workspace"));
    }
    get(conn, id)
}

/// Deletes a workspace and, by cascade, everything inside it.
///
/// The last workspace is never removed: the app would have nowhere to put the
/// user's next collection.
pub fn delete(conn: &Connection, id: &str) -> Result<(), StorageError> {
    if count(conn)? <= 1 {
        return Err(StorageError::InvalidRelation(
            "The last workspace cannot be deleted. Create another one first.".into(),
        ));
    }

    let changed = conn.execute("DELETE FROM workspaces WHERE id = ?1", params![id])?;
    if changed == 0 {
        return Err(StorageError::NotFound("workspace"));
    }
    Ok(())
}

/// Guarantees the app always has somewhere to work on first launch.
pub fn ensure_default(conn: &Connection) -> Result<Workspace, StorageError> {
    if let Some(first) = list(conn)?.into_iter().next() {
        return Ok(first);
    }
    create(conn, DEFAULT_NAME)
}
