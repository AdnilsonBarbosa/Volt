use crate::auth::AuthConfig;
use crate::secrets::{SecretRef, SecretStore};
use crate::storage::error::StorageError;
use crate::storage::models::{new_id, now_millis, Collection};
use crate::storage::{folders, requests};
use rusqlite::{params, Connection, Row};
use std::collections::HashMap;

/// A collection written before authorization existed has the column default;
/// an unreadable one is treated as "no auth" rather than failing the whole
/// listing, because a malformed column must not make a collection unopenable.
fn decode_auth(raw: &str) -> AuthConfig {
    if raw.trim().is_empty() {
        return AuthConfig::default();
    }
    serde_json::from_str(raw).unwrap_or_default()
}

fn from_row(row: &Row) -> rusqlite::Result<Collection> {
    let auth_raw: String = row.get("auth")?;
    Ok(Collection {
        id: row.get("id")?,
        workspace_id: row.get("workspace_id")?,
        name: row.get("name")?,
        description: row.get("description")?,
        sort_order: row.get("sort_order")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
        environment_id: row.get("environment_id")?,
        auth: decode_auth(&auth_raw),
        folder_path: row.get("folder_path")?,
    })
}

const SELECT: &str = "SELECT id, workspace_id, name, description, sort_order, created_at,
                             updated_at, environment_id, auth, folder_path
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
        // Nothing chosen yet: the collection uses whatever is active until the
        // user picks one, rather than clearing the selection on first open.
        environment_id: None,
        auth: AuthConfig::default(),
        // Linked the first time the collection is written out as files.
        folder_path: String::new(),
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
    // The collection's own credential outlives the row unless it is removed
    // here: nothing else points at it once the collection is gone.
    store.delete_collection_auth(id);
    Ok(())
}

/// Moves any literal credential in a collection's auth into the OS vault.
///
/// Same rule as a request's Authorization tab: `{{token}}` is a reference and
/// stays in the column, a typed value is a credential and does not.
fn store_auth_secrets(
    store: &SecretStore,
    collection_id: &str,
    auth: &AuthConfig,
) -> Result<(), StorageError> {
    for field in crate::auth::SECRET_FIELDS {
        let reference = SecretRef::CollectionAuth {
            collection_id: collection_id.to_string(),
            field: (*field).to_string(),
        };
        let value = auth
            .secret_field_values()
            .into_iter()
            .find(|(name, _)| name == field)
            .map(|(_, value)| value);

        let result = match value {
            Some(value) => store.set(&reference, &value),
            // No literal value for this field any more.
            None => store.delete(&reference),
        };

        if let Err(e) = result {
            crate::log_warn!("secrets", "could not store a collection credential: {e}");
            return Err(StorageError::Vault(format!("collection auth {field}: {e}")));
        }
    }
    Ok(())
}

/// Reads a collection's stored credentials back into its auth config.
pub fn load_auth_secrets(store: &SecretStore, collection_id: &str, auth: &mut AuthConfig) {
    for field in crate::auth::SECRET_FIELDS {
        let reference = SecretRef::CollectionAuth {
            collection_id: collection_id.to_string(),
            field: (*field).to_string(),
        };
        if let Ok(Some(value)) = store.get(&reference) {
            auth.set_secret_field(field, value);
        }
    }
}

/// The authorization requests in this collection inherit, credentials included.
///
/// This is what the send path uses, moments before the request goes out. The
/// values it returns are the real ones, so nothing outside Rust should call it
/// except the collection's own editor.
pub fn auth_with_secrets(
    conn: &Connection,
    store: &SecretStore,
    id: &str,
) -> Result<AuthConfig, StorageError> {
    let mut auth = get(conn, id)?.auth;
    load_auth_secrets(store, id, &mut auth);
    Ok(auth)
}

/// Replaces the authorization every request in the collection inherits.
pub fn set_auth(
    conn: &Connection,
    store: &SecretStore,
    id: &str,
    auth: &AuthConfig,
) -> Result<Collection, StorageError> {
    get(conn, id)?;
    store_auth_secrets(store, id, auth)?;

    let stored = serde_json::to_string(&auth.without_secrets())?;
    conn.execute(
        "UPDATE collections SET auth = ?2, updated_at = ?3 WHERE id = ?1",
        params![id, stored, now_millis()],
    )?;

    get(conn, id)
}

/// Remembers where a collection is written out as files.
///
/// Empty unlinks it. The folder itself is never touched here — forgetting
/// where a collection was written must not delete what was written.
pub fn set_folder_path(
    conn: &Connection,
    id: &str,
    folder_path: &str,
) -> Result<Collection, StorageError> {
    let changed = conn.execute(
        "UPDATE collections SET folder_path = ?2, updated_at = ?3 WHERE id = ?1",
        params![id, folder_path.trim(), now_millis()],
    )?;
    if changed == 0 {
        return Err(StorageError::NotFound("collection"));
    }
    get(conn, id)
}

/// Remembers which environment a collection works against.
///
/// `None` clears it, which puts the collection back to following whatever is
/// active rather than forcing a choice.
pub fn set_environment(
    conn: &Connection,
    id: &str,
    environment_id: Option<&str>,
) -> Result<Collection, StorageError> {
    // Checked rather than trusted: a stale id from the UI would otherwise be
    // stored and silently resolve to nothing on the next open.
    if let Some(environment_id) = environment_id {
        crate::storage::environments::get(conn, environment_id)?;
    }

    let changed = conn.execute(
        "UPDATE collections SET environment_id = ?2, updated_at = ?3 WHERE id = ?1",
        params![id, environment_id, now_millis()],
    )?;
    if changed == 0 {
        return Err(StorageError::NotFound("collection"));
    }
    get(conn, id)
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

    // Read through the vault so the copy is independently usable: a duplicate
    // whose requests inherit an auth with no credential behind it would fail
    // on the first send with nothing to explain it.
    let auth = auth_with_secrets(conn, store, id)?;
    if auth.is_active() {
        set_auth(conn, store, &copy.id, &auth)?;
    }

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
