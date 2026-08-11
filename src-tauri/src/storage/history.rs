use crate::security;
use crate::storage::error::StorageError;
use crate::storage::models::{
    new_id, now_millis, HistoryEntry, HistoryInput, HistoryQuery, HistorySnapshot, StoredKeyValue,
};
use rusqlite::{params_from_iter, types::Value, Connection, Row};

/// Rows kept per workspace before the oldest are discarded.
pub const MAX_ENTRIES: i64 = 5_000;

/// Default page size for the sidebar list.
pub const DEFAULT_LIMIT: i64 = 50;
const MAX_LIMIT: i64 = 500;

fn from_row(row: &Row) -> Result<HistoryEntry, StorageError> {
    let snapshot_raw: String = row.get("snapshot")?;
    let snapshot: HistorySnapshot = if snapshot_raw.trim().is_empty() {
        HistorySnapshot::default()
    } else {
        serde_json::from_str(&snapshot_raw)?
    };

    Ok(HistoryEntry {
        id: row.get("id")?,
        workspace_id: row.get("workspace_id")?,
        method: row.get("method")?,
        url: row.get("url")?,
        status: row.get("status")?,
        duration_ms: row.get("duration_ms")?,
        response_size: row.get("response_size")?,
        error_kind: row.get("error_kind")?,
        executed_at: row.get("executed_at")?,
        snapshot,
    })
}

const SELECT: &str = "SELECT id, workspace_id, method, url, status, duration_ms, response_size,
                             error_kind, executed_at, snapshot
                      FROM history";

/// Removes credentials from everything that is about to be written.
///
/// Header and parameter *names* are kept so the entry stays readable and can be
/// reopened; only the values go. Callers learn through `redacted` that the
/// entry cannot be replayed as-is.
fn sanitize(input: &HistoryInput) -> (String, HistorySnapshot) {
    let mut snapshot = input.snapshot.clone();
    let mut redacted = false;

    let scrub = |rows: &mut Vec<StoredKeyValue>, is_sensitive: &dyn Fn(&str) -> bool| -> bool {
        let mut hit = false;
        for row in rows.iter_mut() {
            if is_sensitive(&row.key) && !row.value.is_empty() {
                row.value = String::new();
                hit = true;
            }
        }
        hit
    };

    redacted |= scrub(&mut snapshot.headers, &security::is_sensitive_header);
    redacted |= scrub(&mut snapshot.params, &security::is_sensitive_param);

    let (clean_url, url_redacted) = security::redact_url_query(&input.url);
    redacted |= url_redacted;

    let (clean_snapshot_url, snapshot_url_redacted) = security::redact_url_query(&snapshot.url);
    snapshot.url = clean_snapshot_url;
    redacted |= snapshot_url_redacted;

    snapshot.redacted = redacted;
    (clean_url, snapshot)
}

/// Records one execution and trims the workspace back to [`MAX_ENTRIES`].
pub fn record(conn: &Connection, input: &HistoryInput) -> Result<HistoryEntry, StorageError> {
    let (url, snapshot) = sanitize(input);
    let id = new_id();

    conn.execute(
        "INSERT INTO history
         (id, workspace_id, method, url, status, duration_ms, response_size, error_kind,
          executed_at, snapshot)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        rusqlite::params![
            id,
            input.workspace_id,
            input.method,
            url,
            input.status,
            input.duration_ms,
            input.response_size,
            input.error_kind,
            now_millis(),
            serde_json::to_string(&snapshot)?
        ],
    )?;

    prune(conn, &input.workspace_id, MAX_ENTRIES)?;
    get(conn, &id)
}

pub fn get(conn: &Connection, id: &str) -> Result<HistoryEntry, StorageError> {
    let mut stmt = conn.prepare(&format!("{SELECT} WHERE id = ?1"))?;
    let mut rows = stmt.query(rusqlite::params![id])?;
    match rows.next()? {
        Some(row) => from_row(row),
        None => Err(StorageError::NotFound("history entry")),
    }
}

/// Paged, filtered listing — newest first.
///
/// The sidebar never asks for everything; `limit` is clamped so a bad caller
/// cannot pull the whole table into memory.
pub fn list(conn: &Connection, query: &HistoryQuery) -> Result<Vec<HistoryEntry>, StorageError> {
    let mut sql = format!("{SELECT} WHERE 1 = 1");
    let mut args: Vec<Value> = Vec::new();

    if let Some(workspace_id) = &query.workspace_id {
        sql.push_str(" AND workspace_id = ?");
        args.push(Value::Text(workspace_id.clone()));
    }
    if let Some(search) = query.search.as_ref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        sql.push_str(" AND url LIKE ? ESCAPE '\\'");
        args.push(Value::Text(format!("%{}%", escape_like(search))));
    }
    if let Some(method) = query.method.as_ref().map(|m| m.trim()).filter(|m| !m.is_empty()) {
        sql.push_str(" AND method = ?");
        args.push(Value::Text(method.to_ascii_uppercase()));
    }
    if let Some(class) = query.status_class {
        sql.push_str(" AND status >= ? AND status < ?");
        args.push(Value::Integer(class * 100));
        args.push(Value::Integer((class + 1) * 100));
    }

    let limit = query.limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT);
    let offset = query.offset.unwrap_or(0).max(0);
    sql.push_str(" ORDER BY executed_at DESC LIMIT ? OFFSET ?");
    args.push(Value::Integer(limit));
    args.push(Value::Integer(offset));

    let mut stmt = conn.prepare(&sql)?;
    let mut rows = stmt.query(params_from_iter(args))?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        out.push(from_row(row)?);
    }
    Ok(out)
}

fn escape_like(input: &str) -> String {
    input
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
}

pub fn count(conn: &Connection, workspace_id: &str) -> Result<i64, StorageError> {
    Ok(conn.query_row(
        "SELECT COUNT(*) FROM history WHERE workspace_id = ?1",
        rusqlite::params![workspace_id],
        |r| r.get(0),
    )?)
}

pub fn delete(conn: &Connection, id: &str) -> Result<(), StorageError> {
    let changed = conn.execute("DELETE FROM history WHERE id = ?1", rusqlite::params![id])?;
    if changed == 0 {
        return Err(StorageError::NotFound("history entry"));
    }
    Ok(())
}

pub fn clear(conn: &Connection, workspace_id: &str) -> Result<usize, StorageError> {
    Ok(conn.execute(
        "DELETE FROM history WHERE workspace_id = ?1",
        rusqlite::params![workspace_id],
    )?)
}

/// Drops the oldest entries beyond `limit` for one workspace.
pub fn prune(conn: &Connection, workspace_id: &str, limit: i64) -> Result<usize, StorageError> {
    Ok(conn.execute(
        "DELETE FROM history
         WHERE workspace_id = ?1
           AND id NOT IN (
               SELECT id FROM history
               WHERE workspace_id = ?1
               ORDER BY executed_at DESC, rowid DESC
               LIMIT ?2
           )",
        rusqlite::params![workspace_id, limit],
    )?)
}
