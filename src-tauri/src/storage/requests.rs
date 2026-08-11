use crate::secrets::{SecretRef, SecretStore};
use crate::storage::error::StorageError;
use crate::storage::models::{
    new_id, now_millis, RequestInput, RequestSettings, RequestSummary, SavedRequest, StoredBody,
    StoredKeyValue, StoredTests,
};
use rusqlite::{params, Connection, Row};

const SELECT: &str = "SELECT id, collection_id, folder_id, name, method, url,
                             params, headers, body, settings, auth, tests, sort_order,
                             created_at, updated_at
                      FROM saved_requests";

fn decode<T: serde::de::DeserializeOwned + Default>(raw: &str) -> Result<T, StorageError> {
    if raw.trim().is_empty() {
        return Ok(T::default());
    }
    serde_json::from_str(raw).map_err(StorageError::from)
}

fn from_row(row: &Row) -> Result<SavedRequest, StorageError> {
    let params_raw: String = row.get("params")?;
    let headers_raw: String = row.get("headers")?;
    let body_raw: String = row.get("body")?;
    let settings_raw: String = row.get("settings")?;
    let auth_raw: String = row.get("auth")?;
    let tests_raw: String = row.get("tests")?;

    Ok(SavedRequest {
        id: row.get("id")?,
        collection_id: row.get("collection_id")?,
        folder_id: row.get("folder_id")?,
        name: row.get("name")?,
        method: row.get("method")?,
        url: row.get("url")?,
        params: decode::<Vec<StoredKeyValue>>(&params_raw)?,
        headers: decode::<Vec<StoredKeyValue>>(&headers_raw)?,
        body: decode::<StoredBody>(&body_raw)?,
        settings: decode::<RequestSettings>(&settings_raw)?,
        auth: decode::<crate::auth::AuthConfig>(&auth_raw)?,
        tests: decode::<StoredTests>(&tests_raw)?,
        sort_order: row.get("sort_order")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

/// Rows are read into memory first so a single corrupt payload can be reported
/// with its own error instead of aborting the whole listing mid-iteration.
fn collect(mut stmt: rusqlite::Statement, args: &[&dyn rusqlite::ToSql]) -> Result<Vec<SavedRequest>, StorageError> {
    let mut rows = stmt.query(args)?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        out.push(from_row(row)?);
    }
    Ok(out)
}

pub fn list_for_collection(
    conn: &Connection,
    collection_id: &str,
) -> Result<Vec<SavedRequest>, StorageError> {
    let stmt = conn.prepare(&format!(
        "{SELECT} WHERE collection_id = ?1 ORDER BY sort_order, created_at"
    ))?;
    collect(stmt, &[&collection_id])
}

pub fn list_for_folder(
    conn: &Connection,
    folder_id: &str,
) -> Result<Vec<SavedRequest>, StorageError> {
    let stmt = conn.prepare(&format!(
        "{SELECT} WHERE folder_id = ?1 ORDER BY sort_order, created_at"
    ))?;
    collect(stmt, &[&folder_id])
}

/// Sidebar rows: identity and ordering only, no payloads.
pub fn list_summaries_for_workspace(
    conn: &Connection,
    workspace_id: &str,
) -> Result<Vec<RequestSummary>, StorageError> {
    let mut stmt = conn.prepare(
        "SELECT r.id, r.collection_id, r.folder_id, r.name, r.method, r.url, r.sort_order
         FROM saved_requests r
         JOIN collections c ON c.id = r.collection_id
         WHERE c.workspace_id = ?1
         ORDER BY r.sort_order, r.created_at",
    )?;
    let rows = stmt.query_map(params![workspace_id], |row| {
        Ok(RequestSummary {
            id: row.get("id")?,
            collection_id: row.get("collection_id")?,
            folder_id: row.get("folder_id")?,
            name: row.get("name")?,
            method: row.get("method")?,
            url: row.get("url")?,
            sort_order: row.get("sort_order")?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

pub fn get(conn: &Connection, id: &str) -> Result<SavedRequest, StorageError> {
    let stmt = conn.prepare(&format!("{SELECT} WHERE id = ?1"))?;
    collect(stmt, &[&id])?
        .into_iter()
        .next()
        .ok_or(StorageError::NotFound("request"))
}

/// A folder must live in the collection the request claims to be in.
fn validate_placement(
    conn: &Connection,
    collection_id: &str,
    folder_id: Option<&str>,
) -> Result<(), StorageError> {
    crate::storage::collections::get(conn, collection_id)?;
    if let Some(folder_id) = folder_id {
        let folder = crate::storage::folders::get(conn, folder_id)?;
        if folder.collection_id != collection_id {
            return Err(StorageError::InvalidRelation(
                "That folder belongs to a different collection.".into(),
            ));
        }
    }
    Ok(())
}

fn next_sort_order(
    conn: &Connection,
    collection_id: &str,
    folder_id: Option<&str>,
) -> Result<i64, StorageError> {
    Ok(match folder_id {
        Some(folder) => conn.query_row(
            "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM saved_requests WHERE folder_id = ?1",
            params![folder],
            |r| r.get(0),
        )?,
        None => conn.query_row(
            "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM saved_requests
             WHERE collection_id = ?1 AND folder_id IS NULL",
            params![collection_id],
            |r| r.get(0),
        )?,
    })
}

/// The JSON payload columns, prepared together so insert and copy cannot drift.
struct Payload {
    params: String,
    headers: String,
    body: String,
    settings: String,
    auth: String,
    tests: String,
}

fn encode_payload(
    params: &[StoredKeyValue],
    headers: &[StoredKeyValue],
    body: &StoredBody,
    settings: &RequestSettings,
    auth: &crate::auth::AuthConfig,
    tests: &StoredTests,
) -> Result<Payload, StorageError> {
    Ok(Payload {
        params: serde_json::to_string(params)?,
        headers: serde_json::to_string(headers)?,
        body: serde_json::to_string(body)?,
        settings: serde_json::to_string(settings)?,
        // Literal credentials are stripped before the row is written; they go
        // to the OS vault instead.
        auth: serde_json::to_string(&auth.without_secrets())?,
        // Only the rules. A captured value never reaches this table.
        tests: serde_json::to_string(tests)?,
    })
}

#[allow(clippy::too_many_arguments)]
fn insert(
    conn: &Connection,
    id: &str,
    collection_id: &str,
    folder_id: Option<&str>,
    name: &str,
    method: &str,
    url: &str,
    payload: &Payload,
    sort_order: i64,
) -> Result<(), StorageError> {
    let now = now_millis();
    conn.execute(
        "INSERT INTO saved_requests
         (id, collection_id, folder_id, name, method, url, params, headers, body, settings, auth,
          tests, sort_order, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
        params![
            id,
            collection_id,
            folder_id,
            name,
            method,
            url,
            payload.params,
            payload.headers,
            payload.body,
            payload.settings,
            payload.auth,
            payload.tests,
            sort_order,
            now,
            now
        ],
    )?;
    Ok(())
}

/// Moves any literal credential in an auth config into the OS vault, keyed by
/// the request that owns it.
fn store_auth_secrets(
    store: &SecretStore,
    request_id: &str,
    auth: &crate::auth::AuthConfig,
) -> Result<(), StorageError> {
    for field in crate::auth::SECRET_FIELDS {
        let reference = SecretRef::RequestAuth {
            request_id: request_id.to_string(),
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
            crate::log_warn!("secrets", "could not store a request credential: {e}");
            return Err(StorageError::Sqlite(
                "The credential could not be saved to the system credential store.".into(),
            ));
        }
    }
    Ok(())
}

/// Reads a request's stored credentials back into its auth config.
pub fn load_auth_secrets(
    store: &SecretStore,
    request_id: &str,
    auth: &mut crate::auth::AuthConfig,
) {
    for field in crate::auth::SECRET_FIELDS {
        let reference = SecretRef::RequestAuth {
            request_id: request_id.to_string(),
            field: (*field).to_string(),
        };
        if let Ok(Some(value)) = store.get(&reference) {
            auth.set_secret_field(field, value);
        }
    }
}

pub fn create(
    conn: &Connection,
    store: &SecretStore,
    input: &RequestInput,
) -> Result<SavedRequest, StorageError> {
    let name = input.name.trim();
    if name.is_empty() {
        return Err(StorageError::InvalidRelation("A request needs a name.".into()));
    }
    validate_placement(conn, &input.collection_id, input.folder_id.as_deref())?;

    let id = new_id();
    let sort_order = next_sort_order(conn, &input.collection_id, input.folder_id.as_deref())?;
    let payload = encode_payload(
        &input.params,
        &input.headers,
        &input.body,
        &input.settings,
        &input.auth,
        &input.tests,
    )?;

    insert(
        conn,
        &id,
        &input.collection_id,
        input.folder_id.as_deref(),
        name,
        &input.method,
        &input.url,
        &payload,
        sort_order,
    )?;
    store_auth_secrets(store, &id, &input.auth)?;

    get(conn, &id)
}

pub fn update(
    conn: &Connection,
    store: &SecretStore,
    id: &str,
    input: &RequestInput,
) -> Result<SavedRequest, StorageError> {
    let name = input.name.trim();
    if name.is_empty() {
        return Err(StorageError::InvalidRelation("A request needs a name.".into()));
    }
    // Confirm the row exists before touching relations, so a deleted request
    // reports "not found" rather than a confusing relation error.
    get(conn, id)?;
    validate_placement(conn, &input.collection_id, input.folder_id.as_deref())?;

    let payload = encode_payload(
        &input.params,
        &input.headers,
        &input.body,
        &input.settings,
        &input.auth,
        &input.tests,
    )?;

    conn.execute(
        "UPDATE saved_requests
         SET collection_id = ?2, folder_id = ?3, name = ?4, method = ?5, url = ?6,
             params = ?7, headers = ?8, body = ?9, settings = ?10, auth = ?11, tests = ?12,
             updated_at = ?13
         WHERE id = ?1",
        params![
            id,
            input.collection_id,
            input.folder_id,
            name,
            input.method,
            input.url,
            payload.params,
            payload.headers,
            payload.body,
            payload.settings,
            payload.auth,
            payload.tests,
            now_millis()
        ],
    )?;
    store_auth_secrets(store, id, &input.auth)?;

    get(conn, id)
}

pub fn rename(conn: &Connection, id: &str, name: &str) -> Result<SavedRequest, StorageError> {
    let name = name.trim();
    if name.is_empty() {
        return Err(StorageError::InvalidRelation("A request needs a name.".into()));
    }
    let changed = conn.execute(
        "UPDATE saved_requests SET name = ?2, updated_at = ?3 WHERE id = ?1",
        params![id, name, now_millis()],
    )?;
    if changed == 0 {
        return Err(StorageError::NotFound("request"));
    }
    get(conn, id)
}

pub fn delete(
    conn: &Connection,
    store: &SecretStore,
    id: &str,
) -> Result<(), StorageError> {
    let changed = conn.execute("DELETE FROM saved_requests WHERE id = ?1", params![id])?;
    if changed == 0 {
        return Err(StorageError::NotFound("request"));
    }
    store.delete_request_auth(id);
    Ok(())
}

/// Writes an existing request into a new location under a fresh id.
///
/// Credentials follow the copy: they are read from the source's vault entries
/// and written under the new id, so the duplicate works on its own.
pub fn copy_into(
    conn: &Connection,
    store: &SecretStore,
    source: &SavedRequest,
    collection_id: &str,
    folder_id: Option<&str>,
    name: &str,
) -> Result<SavedRequest, StorageError> {
    let id = new_id();
    let sort_order = next_sort_order(conn, collection_id, folder_id)?;

    let mut auth = source.auth.clone();
    load_auth_secrets(store, &source.id, &mut auth);

    let payload = encode_payload(
        &source.params,
        &source.headers,
        &source.body,
        &source.settings,
        &auth,
        &source.tests,
    )?;

    insert(
        conn,
        &id,
        collection_id,
        folder_id,
        name,
        &source.method,
        &source.url,
        &payload,
        sort_order,
    )?;
    store_auth_secrets(store, &id, &auth)?;

    get(conn, &id)
}

pub fn duplicate(
    conn: &Connection,
    store: &SecretStore,
    id: &str,
) -> Result<SavedRequest, StorageError> {
    let source = get(conn, id)?;
    copy_into(
        conn,
        store,
        &source,
        &source.collection_id,
        source.folder_id.as_deref(),
        &format!("{} Copy", source.name),
    )
}

pub fn move_to(
    conn: &Connection,
    id: &str,
    collection_id: &str,
    folder_id: Option<&str>,
) -> Result<SavedRequest, StorageError> {
    get(conn, id)?;
    validate_placement(conn, collection_id, folder_id)?;

    let sort_order = next_sort_order(conn, collection_id, folder_id)?;
    conn.execute(
        "UPDATE saved_requests
         SET collection_id = ?2, folder_id = ?3, sort_order = ?4, updated_at = ?5
         WHERE id = ?1",
        params![id, collection_id, folder_id, sort_order, now_millis()],
    )?;

    get(conn, id)
}

pub fn reorder(conn: &Connection, ordered_ids: &[String]) -> Result<(), StorageError> {
    let mut stmt = conn.prepare("UPDATE saved_requests SET sort_order = ?2 WHERE id = ?1")?;
    for (index, id) in ordered_ids.iter().enumerate() {
        stmt.execute(params![id, index as i64])?;
    }
    Ok(())
}
