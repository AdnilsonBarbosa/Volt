use crate::storage::error::StorageError;
use crate::storage::models::{new_id, now_millis, Folder};
use crate::storage::requests;
use rusqlite::{params, Connection, Row};
use std::collections::HashMap;

fn from_row(row: &Row) -> rusqlite::Result<Folder> {
    Ok(Folder {
        id: row.get("id")?,
        collection_id: row.get("collection_id")?,
        parent_folder_id: row.get("parent_folder_id")?,
        name: row.get("name")?,
        sort_order: row.get("sort_order")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

const SELECT: &str = "SELECT id, collection_id, parent_folder_id, name, sort_order, created_at, updated_at
                      FROM folders";

pub fn list_for_collection(
    conn: &Connection,
    collection_id: &str,
) -> Result<Vec<Folder>, StorageError> {
    let mut stmt = conn.prepare(&format!(
        "{SELECT} WHERE collection_id = ?1 ORDER BY sort_order, created_at"
    ))?;
    let rows = stmt.query_map(params![collection_id], from_row)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

pub fn list_for_workspace(
    conn: &Connection,
    workspace_id: &str,
) -> Result<Vec<Folder>, StorageError> {
    let mut stmt = conn.prepare(
        "SELECT f.id, f.collection_id, f.parent_folder_id, f.name, f.sort_order,
                f.created_at, f.updated_at
         FROM folders f
         JOIN collections c ON c.id = f.collection_id
         WHERE c.workspace_id = ?1
         ORDER BY f.sort_order, f.created_at",
    )?;
    let rows = stmt.query_map(params![workspace_id], from_row)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

pub fn get(conn: &Connection, id: &str) -> Result<Folder, StorageError> {
    conn.query_row(&format!("{SELECT} WHERE id = ?1"), params![id], from_row)
        .map_err(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => StorageError::NotFound("folder"),
            other => other.into(),
        })
}

/// The folder itself plus every folder nested beneath it.
pub fn subtree_ids(conn: &Connection, id: &str) -> Result<Vec<String>, StorageError> {
    let mut stmt = conn.prepare(
        "WITH RECURSIVE sub(id) AS (
             SELECT id FROM folders WHERE id = ?1
             UNION ALL
             SELECT f.id FROM folders f JOIN sub ON f.parent_folder_id = sub.id
         )
         SELECT id FROM sub",
    )?;
    let rows = stmt.query_map(params![id], |r| r.get::<_, String>(0))?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// Creates a folder with an explicit sort order, skipping the "next order"
/// lookup. Used when copying an existing tree.
pub fn create_raw(
    conn: &Connection,
    collection_id: &str,
    parent_folder_id: Option<&str>,
    name: &str,
    sort_order: i64,
) -> Result<Folder, StorageError> {
    let now = now_millis();
    let folder = Folder {
        id: new_id(),
        collection_id: collection_id.to_string(),
        parent_folder_id: parent_folder_id.map(str::to_string),
        name: name.to_string(),
        sort_order,
        created_at: now,
        updated_at: now,
    };

    conn.execute(
        "INSERT INTO folders (id, collection_id, parent_folder_id, name, sort_order, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            folder.id,
            folder.collection_id,
            folder.parent_folder_id,
            folder.name,
            folder.sort_order,
            folder.created_at,
            folder.updated_at
        ],
    )?;

    Ok(folder)
}

pub fn create(
    conn: &Connection,
    collection_id: &str,
    parent_folder_id: Option<&str>,
    name: &str,
) -> Result<Folder, StorageError> {
    let name = name.trim();
    if name.is_empty() {
        return Err(StorageError::InvalidRelation("A folder needs a name.".into()));
    }
    crate::storage::collections::get(conn, collection_id)?;

    if let Some(parent) = parent_folder_id {
        let parent_folder = get(conn, parent)?;
        if parent_folder.collection_id != collection_id {
            return Err(StorageError::InvalidRelation(
                "The parent folder belongs to a different collection.".into(),
            ));
        }
    }

    let next_order: i64 = match parent_folder_id {
        Some(parent) => conn.query_row(
            "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM folders WHERE parent_folder_id = ?1",
            params![parent],
            |r| r.get(0),
        )?,
        None => conn.query_row(
            "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM folders
             WHERE collection_id = ?1 AND parent_folder_id IS NULL",
            params![collection_id],
            |r| r.get(0),
        )?,
    };

    create_raw(conn, collection_id, parent_folder_id, name, next_order)
}

pub fn rename(conn: &Connection, id: &str, name: &str) -> Result<Folder, StorageError> {
    let name = name.trim();
    if name.is_empty() {
        return Err(StorageError::InvalidRelation("A folder needs a name.".into()));
    }
    let changed = conn.execute(
        "UPDATE folders SET name = ?2, updated_at = ?3 WHERE id = ?1",
        params![id, name, now_millis()],
    )?;
    if changed == 0 {
        return Err(StorageError::NotFound("folder"));
    }
    get(conn, id)
}

/// Removes a folder and everything under it. Credentials belonging to the
/// deleted requests are cleared from the OS vault, which the SQL cascade
/// cannot reach.
pub fn delete(
    conn: &Connection,
    store: &crate::secrets::SecretStore,
    id: &str,
) -> Result<(), StorageError> {
    let mut doomed: Vec<String> = Vec::new();
    for folder_id in subtree_ids(conn, id)? {
        doomed.extend(
            requests::list_for_folder(conn, &folder_id)?
                .into_iter()
                .map(|r| r.id),
        );
    }

    let changed = conn.execute("DELETE FROM folders WHERE id = ?1", params![id])?;
    if changed == 0 {
        return Err(StorageError::NotFound("folder"));
    }

    for request_id in doomed {
        store.delete_request_auth(&request_id);
    }
    Ok(())
}

/// Moves a folder under a new parent, possibly in another collection.
///
/// Refuses the two moves that would corrupt the tree: into itself, or into one
/// of its own descendants.
pub fn move_to(
    conn: &Connection,
    id: &str,
    target_collection_id: &str,
    target_parent_id: Option<&str>,
) -> Result<Folder, StorageError> {
    let folder = get(conn, id)?;
    crate::storage::collections::get(conn, target_collection_id)?;

    if let Some(parent) = target_parent_id {
        if parent == id {
            return Err(StorageError::InvalidRelation(
                "A folder cannot be moved into itself.".into(),
            ));
        }

        let parent_folder = get(conn, parent)?;
        if parent_folder.collection_id != target_collection_id {
            return Err(StorageError::InvalidRelation(
                "The destination folder belongs to a different collection.".into(),
            ));
        }

        if subtree_ids(conn, id)?.iter().any(|sub| sub == parent) {
            return Err(StorageError::InvalidRelation(
                "A folder cannot be moved into one of its own subfolders.".into(),
            ));
        }
    }

    let now = now_millis();

    // Everything beneath the folder follows it into the new collection.
    if folder.collection_id != target_collection_id {
        for descendant in subtree_ids(conn, id)? {
            conn.execute(
                "UPDATE folders SET collection_id = ?2, updated_at = ?3 WHERE id = ?1",
                params![descendant, target_collection_id, now],
            )?;
            conn.execute(
                "UPDATE saved_requests SET collection_id = ?2, updated_at = ?3 WHERE folder_id = ?1",
                params![descendant, target_collection_id, now],
            )?;
        }
    }

    conn.execute(
        "UPDATE folders SET collection_id = ?2, parent_folder_id = ?3, updated_at = ?4 WHERE id = ?1",
        params![id, target_collection_id, target_parent_id, now],
    )?;

    get(conn, id)
}

pub fn reorder(conn: &Connection, ordered_ids: &[String]) -> Result<(), StorageError> {
    let mut stmt = conn.prepare("UPDATE folders SET sort_order = ?2 WHERE id = ?1")?;
    for (index, id) in ordered_ids.iter().enumerate() {
        stmt.execute(params![id, index as i64])?;
    }
    Ok(())
}

/// Deep-copies a folder and everything under it, next to the original.
pub fn duplicate(
    conn: &Connection,
    store: &crate::secrets::SecretStore,
    id: &str,
) -> Result<Folder, StorageError> {
    let source = get(conn, id)?;
    let root_copy = create(
        conn,
        &source.collection_id,
        source.parent_folder_id.as_deref(),
        &format!("{} Copy", source.name),
    )?;

    let mut remapped: HashMap<String, String> = HashMap::new();
    remapped.insert(source.id.clone(), root_copy.id.clone());

    let all = list_for_collection(conn, &source.collection_id)?;
    let in_subtree = subtree_ids(conn, id)?;

    let mut pending: Vec<Folder> = all
        .into_iter()
        .filter(|f| f.id != source.id && in_subtree.contains(&f.id))
        .collect();

    while !pending.is_empty() {
        let mut progressed = false;
        let mut still_pending = Vec::new();

        for folder in pending {
            let parent = folder.parent_folder_id.clone().unwrap_or_default();
            match remapped.get(&parent) {
                Some(mapped) => {
                    let created = create_raw(
                        conn,
                        &root_copy.collection_id,
                        Some(mapped),
                        &folder.name,
                        folder.sort_order,
                    )?;
                    remapped.insert(folder.id.clone(), created.id);
                    progressed = true;
                }
                None => still_pending.push(folder),
            }
        }

        if !progressed && !still_pending.is_empty() {
            return Err(StorageError::Corrupt(
                "folder subtree contains unreachable parents".into(),
            ));
        }
        pending = still_pending;
    }

    for folder_id in &in_subtree {
        let target_folder = remapped.get(folder_id).ok_or(StorageError::Corrupt(
            "folder copy is missing a mapping".into(),
        ))?;
        for request in requests::list_for_folder(conn, folder_id)? {
            requests::copy_into(
                conn,
                store,
                &request,
                &root_copy.collection_id,
                Some(target_folder),
                &request.name,
            )?;
        }
    }

    get(conn, &root_copy.id)
}
