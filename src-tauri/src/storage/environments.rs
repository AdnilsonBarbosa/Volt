use crate::secrets::{SecretRef, SecretStore};
use crate::storage::error::StorageError;
use crate::storage::models::{new_id, now_millis, Environment, EnvironmentVariable};
use crate::variables::VariableSet;
use rusqlite::{params, Connection, Row};

fn environment_from_row(row: &Row) -> rusqlite::Result<Environment> {
    Ok(Environment {
        id: row.get("id")?,
        workspace_id: row.get("workspace_id")?,
        name: row.get("name")?,
        sort_order: row.get("sort_order")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
        variables: Vec::new(),
    })
}

fn variable_from_row(row: &Row) -> rusqlite::Result<EnvironmentVariable> {
    Ok(EnvironmentVariable {
        id: row.get("id")?,
        name: row.get("name")?,
        value: row.get("value")?,
        secret: row.get::<_, i64>("is_secret")? != 0,
        enabled: row.get::<_, i64>("enabled")? != 0,
        sort_order: row.get("sort_order")?,
        // Values read out of storage are never "newly typed".
        secret_dirty: false,
    })
}

const SELECT_ENV: &str =
    "SELECT id, workspace_id, name, sort_order, created_at, updated_at FROM environments";

pub fn variables_of(
    conn: &Connection,
    environment_id: &str,
) -> Result<Vec<EnvironmentVariable>, StorageError> {
    let mut stmt = conn.prepare(
        "SELECT id, name, value, is_secret, enabled, sort_order
         FROM environment_variables WHERE environment_id = ?1 ORDER BY sort_order, rowid",
    )?;
    let rows = stmt.query_map(params![environment_id], variable_from_row)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// Every environment in a workspace, each with its variables.
///
/// Secret values are *not* included — those rows carry an empty `value` and
/// the UI shows a mask. Only [`variable_set`] reads the real values.
pub fn list(conn: &Connection, workspace_id: &str) -> Result<Vec<Environment>, StorageError> {
    let mut stmt = conn.prepare(&format!(
        "{SELECT_ENV} WHERE workspace_id = ?1 ORDER BY sort_order, created_at"
    ))?;
    let rows = stmt.query_map(params![workspace_id], environment_from_row)?;
    let mut environments = rows.collect::<rusqlite::Result<Vec<_>>>()?;

    for environment in &mut environments {
        environment.variables = variables_of(conn, &environment.id)?;
    }
    Ok(environments)
}

pub fn get(conn: &Connection, id: &str) -> Result<Environment, StorageError> {
    let mut environment = conn
        .query_row(
            &format!("{SELECT_ENV} WHERE id = ?1"),
            params![id],
            environment_from_row,
        )
        .map_err(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => StorageError::NotFound("environment"),
            other => other.into(),
        })?;
    environment.variables = variables_of(conn, id)?;
    Ok(environment)
}

pub fn create(
    conn: &Connection,
    workspace_id: &str,
    name: &str,
) -> Result<Environment, StorageError> {
    let name = name.trim();
    if name.is_empty() {
        return Err(StorageError::InvalidRelation(
            "An environment needs a name.".into(),
        ));
    }
    crate::storage::workspaces::get(conn, workspace_id)?;

    let next_order: i64 = conn.query_row(
        "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM environments WHERE workspace_id = ?1",
        params![workspace_id],
        |r| r.get(0),
    )?;
    let now = now_millis();
    let id = new_id();

    conn.execute(
        "INSERT INTO environments (id, workspace_id, name, sort_order, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![id, workspace_id, name, next_order, now, now],
    )?;

    get(conn, &id)
}

pub fn rename(conn: &Connection, id: &str, name: &str) -> Result<Environment, StorageError> {
    let name = name.trim();
    if name.is_empty() {
        return Err(StorageError::InvalidRelation(
            "An environment needs a name.".into(),
        ));
    }
    let changed = conn.execute(
        "UPDATE environments SET name = ?2, updated_at = ?3 WHERE id = ?1",
        params![id, name, now_millis()],
    )?;
    if changed == 0 {
        return Err(StorageError::NotFound("environment"));
    }
    get(conn, id)
}

/// Deletes an environment and every secret its variables owned.
pub fn delete(
    conn: &Connection,
    store: &SecretStore,
    id: &str,
) -> Result<(), StorageError> {
    let secret_names: Vec<String> = variables_of(conn, id)?
        .into_iter()
        .filter(|v| v.secret)
        .map(|v| v.name)
        .collect();

    let changed = conn.execute("DELETE FROM environments WHERE id = ?1", params![id])?;
    if changed == 0 {
        return Err(StorageError::NotFound("environment"));
    }

    // After the row is gone, so a vault failure cannot block the deletion.
    store.delete_environment(id, &secret_names);
    Ok(())
}

/// Replaces an environment's variables wholesale.
///
/// The UI edits the table as a unit, so this diffs against what is stored:
/// secrets whose rows disappeared are removed from the vault, and a secret
/// whose value the user left masked keeps its existing stored value.
pub fn set_variables(
    conn: &Connection,
    store: &SecretStore,
    environment_id: &str,
    incoming: &[EnvironmentVariable],
) -> Result<Environment, StorageError> {
    get(conn, environment_id)?;
    let existing = variables_of(conn, environment_id)?;

    conn.execute(
        "DELETE FROM environment_variables WHERE environment_id = ?1",
        params![environment_id],
    )?;

    let mut stmt = conn.prepare(
        "INSERT INTO environment_variables
         (id, environment_id, name, value, is_secret, enabled, sort_order)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
    )?;

    for (index, variable) in incoming.iter().enumerate() {
        let name = variable.name.trim();
        // Unnamed rows are the empty trailing row the editor always shows.
        if name.is_empty() {
            continue;
        }

        // A secret's value lives in the vault; the column stays empty.
        let stored_value = if variable.secret { "" } else { &variable.value };

        stmt.execute(params![
            new_id(),
            environment_id,
            name,
            stored_value,
            variable.secret as i64,
            variable.enabled as i64,
            index as i64,
        ])?;

        let reference = SecretRef::EnvironmentVariable {
            environment_id: environment_id.to_string(),
            name: name.to_string(),
        };

        if variable.secret {
            match variable.secret_dirty {
                // The user typed a new value.
                true => {
                    if let Err(e) = store.set(&reference, &variable.value) {
                        crate::log_warn!("secrets", "could not store a secret: {e}");
                        return Err(StorageError::Sqlite(
                            "The secret could not be saved to the system credential store.".into(),
                        ));
                    }
                }
                // Left masked: keep whatever is already in the vault.
                false => {}
            }
        } else if existing.iter().any(|v| v.name == name && v.secret) {
            // Downgraded from secret to plain: the stored credential is stale.
            let _ = store.delete(&reference);
        }
    }
    drop(stmt);

    // Rows removed entirely take their secrets with them.
    for old in &existing {
        let still_present = incoming
            .iter()
            .any(|v| v.name.trim() == old.name && v.secret);
        if old.secret && !still_present {
            let _ = store.delete(&SecretRef::EnvironmentVariable {
                environment_id: environment_id.to_string(),
                name: old.name.clone(),
            });
        }
    }

    conn.execute(
        "UPDATE environments SET updated_at = ?2 WHERE id = ?1",
        params![environment_id, now_millis()],
    )?;

    get(conn, environment_id)
}

/// Copies an environment, including the values of its secrets.
pub fn duplicate(
    conn: &Connection,
    store: &SecretStore,
    id: &str,
) -> Result<Environment, StorageError> {
    let source = get(conn, id)?;
    let copy = create(conn, &source.workspace_id, &format!("{} Copy", source.name))?;

    let mut variables = source.variables.clone();
    for variable in &mut variables {
        if variable.secret {
            // Read through so the copy is independently usable.
            let value = store
                .get(&SecretRef::EnvironmentVariable {
                    environment_id: source.id.clone(),
                    name: variable.name.clone(),
                })
                .unwrap_or(None)
                .unwrap_or_default();
            variable.value = value;
            variable.secret_dirty = true;
        }
    }

    set_variables(conn, store, &copy.id, &variables)
}

/// Builds the variables in scope for one execution, reading secret values from
/// the vault. Disabled rows are left out entirely, so referencing one reports
/// an unresolved variable rather than silently using a stale value.
pub fn variable_set(
    conn: &Connection,
    store: &SecretStore,
    environment_id: &str,
) -> Result<VariableSet, StorageError> {
    let mut set = VariableSet::new();

    for variable in variables_of(conn, environment_id)? {
        if !variable.enabled || variable.name.trim().is_empty() {
            continue;
        }

        let value = if variable.secret {
            store
                .get(&SecretRef::EnvironmentVariable {
                    environment_id: environment_id.to_string(),
                    name: variable.name.clone(),
                })
                .unwrap_or(None)
                .unwrap_or_default()
        } else {
            variable.value.clone()
        };

        set.insert(variable.name, value, variable.secret);
    }

    Ok(set)
}
