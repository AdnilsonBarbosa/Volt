use crate::storage::error::StorageError;
use crate::storage::models::{new_id, now_millis, Collection};
use crate::storage::{folders, requests};
use rusqlite::{params, Connection, Row};
use std::collections::HashMap;

fn from_row(row: &Row) -> rusqlite::Result<Collection> {
    Ok(Collection {
        id: row.get("id")?,
        workspace_id: row.get("workspace_id")?,
        name: row.get("name")?,
        description: row.get("description")?,
        sort_order: row.get("sort_order")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

const SELECT: &str = "SELECT id, workspace_id, name, description, sort_order, created_at, updated_at
                      FROM collections";

pub fn list(conn: &Connection, workspace_id: &str) -> Result<Vec<Collection>, StorageError> {
    let mut stmt = conn.prepare(&format!(
        "{SELECT} WHERE workspace_id = ?1 ORDER BY sort_order, created_at"
    ))?;
    let rows = stmt.query_map(params![workspace_id], from_row)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

pub fn get(conn: &Connection, id: &str) -> Result<Collection, StorageError> {
    conn.query_row(&format!("{SELECT} WHERE id = ?1"), params![id], from_row)
        .map_err(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => StorageError::NotFound("collection"),
            other => other.into(),
        })
}

pub fn create(
    conn: &Connection,
    workspace_id: &str,
    name: &str,
    description: &str,
) -> Result<Collection, StorageError> {
    let name = name.trim();
    if name.is_empty() {
        return Err(StorageError::InvalidRelation(
            "A collection needs a name.".into(),
        ));
    }
    // Fail loudly rather than orphaning a row under a workspace that is gone.
    crate::storage::workspaces::get(conn, workspace_id)?;

    let next_order: i64 = conn.query_row(
        "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM collections WHERE workspace_id = ?1",
        params![workspace_id],
        |r| r.get(0),
    )?;
    let now = now_millis();
    let collection = Collection {
        id: new_id(),
        workspace_id: workspace_id.to_string(),
        name: name.to_string(),
        description: description.to_string(),
        sort_order: next_order,
        created_at: now,
        updated_at: now,
    };

    conn.execute(
        "INSERT INTO collections (id, workspace_id, name, description, sort_order, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            collection.id,
            collection.workspace_id,
            collection.name,
            collection.description,
            collection.sort_order,
            collection.created_at,
            collection.updated_at
        ],
    )?;

    Ok(collection)
}

pub fn rename(conn: &Connection, id: &str, name: &str) -> Result<Collection, StorageError> {
    let name = name.trim();
    if name.is_empty() {
        return Err(StorageError::InvalidRelation(
            "A collection needs a name.".into(),
        ));
    }
    let changed = conn.execute(
        "UPDATE collections SET name = ?2, updated_at = ?3 WHERE id = ?1",
        params![id, name, now_millis()],
    )?;
    if changed == 0 {
        return Err(StorageError::NotFound("collection"));
    }
    get(conn, id)
}

/// Removes the collection; folders and requests go with it through the
/// `ON DELETE CASCADE` foreign keys.
///
/// The cascade cannot reach the OS credential vault, so any credentials the
/// deleted requests owned are removed here first.
pub fn delete(
    conn: &Connection,
    store: &crate::secrets::SecretStore,
    id: &str,
) -> Result<(), StorageError> {
    let doomed: Vec<String> = requests::list_for_collection(conn, id)?
        .into_iter()
        .map(|r| r.id)
        .collect();

    let changed = conn.execute("DELETE FROM collections WHERE id = ?1", params![id])?;
    if changed == 0 {
        return Err(StorageError::NotFound("collection"));
    }

    for request_id in doomed {
        store.delete_request_auth(&request_id);
    }
    Ok(())
}

pub fn reorder(conn: &Connection, ordered_ids: &[String]) -> Result<(), StorageError> {
    let mut stmt = conn.prepare("UPDATE collections SET sort_order = ?2 WHERE id = ?1")?;
    for (index, id) in ordered_ids.iter().enumerate() {
        stmt.execute(params![id, index as i64])?;
    }
    Ok(())
}

/// Deep-copies a collection: every folder and request is recreated with fresh
/// ids while the nesting is preserved.
///
/// Must run inside a transaction — a half-copied tree is worse than none.
pub fn duplicate(
    conn: &Connection,
    store: &crate::secrets::SecretStore,
    id: &str,
) -> Result<Collection, StorageError> {
    let source = get(conn, id)?;
    let copy = create(
        conn,
        &source.workspace_id,
        &format!("{} Copy", source.name),
        &source.description,
    )?;

    // Old folder id -> new folder id, filled parent-first so a child always
    // finds its parent already remapped.
    let mut remapped: HashMap<String, String> = HashMap::new();
    let source_folders = folders::list_for_collection(conn, id)?;

    let mut pending = source_folders;
    // Folders are stored flat, so walk repeatedly until every parent resolves.
    while !pending.is_empty() {
        let mut progressed = false;
        let mut still_pending = Vec::new();

        for folder in pending {
            let new_parent = match &folder.parent_folder_id {
                None => None,
                Some(parent) => match remapped.get(parent) {
                    Some(mapped) => Some(mapped.clone()),
                    None => {
                        still_pending.push(folder);
                        continue;
                    }
                },
            };

            let created = folders::create_raw(
                conn,
                &copy.id,
                new_parent.as_deref(),
                &folder.name,
                folder.sort_order,
            )?;
            remapped.insert(folder.id.clone(), created.id);
            progressed = true;
        }

        if !progressed && !still_pending.is_empty() {
            return Err(StorageError::Corrupt(
                "collection contains folders with unreachable parents".into(),
            ));
        }
        pending = still_pending;
    }

    for request in requests::list_for_collection(conn, id)? {
        let new_folder = match &request.folder_id {
            None => None,
            Some(folder_id) => Some(remapped.get(folder_id).cloned().ok_or_else(|| {
                StorageError::Corrupt("request points at a folder outside its collection".into())
            })?),
        };
        requests::copy_into(
            conn,
            store,
            &request,
            &copy.id,
            new_folder.as_deref(),
            &request.name,
        )?;
    }

    get(conn, &copy.id)
}
