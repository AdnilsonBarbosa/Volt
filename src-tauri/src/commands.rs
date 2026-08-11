//! Tauri command surface for persistence.
//!
//! Thin by design: each command validates nothing itself, delegating to the
//! repositories. Anything that touches more than one row runs inside a
//! transaction so a failure leaves no half-written structure behind.

use crate::secrets::SecretStore;
use crate::storage::models::*;
use crate::storage::{
    app_state, collections, environments, folders, history, requests, workspaces, Db, StorageError,
};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::Arc;
use tauri::State;

type Result<T> = std::result::Result<T, StorageError>;

/// The secret vault, shared with the request pipeline.
pub type Secrets = Arc<SecretStore>;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bootstrap {
    pub workspaces: Vec<Workspace>,
    pub active_workspace_id: String,
    pub state: HashMap<String, String>,
    pub database_path: Option<String>,
    pub schema_version: i32,
    /// Set when persistence is degraded (see [`StorageStatus`]).
    pub storage_warning: Option<String>,
    pub environments: Vec<Environment>,
    pub active_environment_id: Option<String>,
    /// Which vault secrets are stored in, for the UI to name honestly.
    pub secret_store: String,
    /// True when secrets will not survive a restart.
    pub secret_store_degraded: bool,
}

/// Explains why storage is not working normally, so the UI can warn instead of
/// pretending everything was saved.
pub struct StorageStatus {
    pub warning: Option<String>,
}

/// Everything the UI needs to draw its first frame.
#[tauri::command]
pub async fn bootstrap(
    db: State<'_, Db>,
    status: State<'_, StorageStatus>,
    secrets: State<'_, Secrets>,
) -> Result<Bootstrap> {
    let database_path = db.path().map(|p| p.display().to_string());
    let storage_warning = status.warning.clone();
    let secret_store = secrets.describe().to_string();
    let secret_store_degraded = secrets.is_degraded();

    db.call(move |conn| {
        let active = workspaces::ensure_default(conn)?;
        let all = workspaces::list(conn)?;
        let state = app_state::all(conn)?;

        // A stored selection that no longer exists must not strand the UI.
        let active_workspace_id = state
            .get("activeWorkspaceId")
            .filter(|id| all.iter().any(|w| &&w.id == id))
            .cloned()
            .unwrap_or(active.id);

        let environments = environments::list(conn, &active_workspace_id)?;
        let active_environment_id = state
            .get("activeEnvironmentId")
            .filter(|id| environments.iter().any(|e| &&e.id == id))
            .cloned();

        Ok(Bootstrap {
            workspaces: all,
            active_workspace_id,
            state,
            database_path,
            schema_version: crate::storage::migrations::latest_version(),
            storage_warning,
            environments,
            active_environment_id,
            secret_store,
            secret_store_degraded,
        })
    })
    .await
}

// ---------------------------------------------------------------------------
// Environments
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn list_environments(
    db: State<'_, Db>,
    workspace_id: String,
) -> Result<Vec<Environment>> {
    db.call(move |conn| environments::list(conn, &workspace_id))
        .await
}

#[tauri::command]
pub async fn create_environment(
    db: State<'_, Db>,
    workspace_id: String,
    name: String,
) -> Result<Environment> {
    db.call(move |conn| environments::create(conn, &workspace_id, &name))
        .await
}

#[tauri::command]
pub async fn rename_environment(
    db: State<'_, Db>,
    id: String,
    name: String,
) -> Result<Environment> {
    db.call(move |conn| environments::rename(conn, &id, &name)).await
}

#[tauri::command]
pub async fn delete_environment(
    db: State<'_, Db>,
    secrets: State<'_, Secrets>,
    id: String,
) -> Result<()> {
    let store = secrets.inner().clone();
    db.transaction(move |tx| environments::delete(tx, &store, &id))
        .await
}

#[tauri::command]
pub async fn duplicate_environment(
    db: State<'_, Db>,
    secrets: State<'_, Secrets>,
    id: String,
) -> Result<Environment> {
    let store = secrets.inner().clone();
    db.transaction(move |tx| environments::duplicate(tx, &store, &id))
        .await
}

#[tauri::command]
pub async fn set_environment_variables(
    db: State<'_, Db>,
    secrets: State<'_, Secrets>,
    id: String,
    variables: Vec<EnvironmentVariable>,
) -> Result<Environment> {
    let store = secrets.inner().clone();
    db.transaction(move |tx| environments::set_variables(tx, &store, &id, &variables))
        .await
}

// ---------------------------------------------------------------------------
// Workspaces
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn list_workspaces(db: State<'_, Db>) -> Result<Vec<Workspace>> {
    db.call(|conn| workspaces::list(conn)).await
}

#[tauri::command]
pub async fn create_workspace(db: State<'_, Db>, name: String) -> Result<Workspace> {
    db.call(move |conn| workspaces::create(conn, &name)).await
}

#[tauri::command]
pub async fn rename_workspace(db: State<'_, Db>, id: String, name: String) -> Result<Workspace> {
    db.call(move |conn| workspaces::rename(conn, &id, &name)).await
}

#[tauri::command]
pub async fn delete_workspace(db: State<'_, Db>, id: String) -> Result<()> {
    db.transaction(move |tx| workspaces::delete(tx, &id)).await
}

// ---------------------------------------------------------------------------
// Tree
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn load_workspace_tree(db: State<'_, Db>, workspace_id: String) -> Result<WorkspaceTree> {
    db.call(move |conn| crate::storage::workspace_tree(conn, &workspace_id))
        .await
}

// ---------------------------------------------------------------------------
// Collections
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn create_collection(
    db: State<'_, Db>,
    workspace_id: String,
    name: String,
    description: Option<String>,
) -> Result<Collection> {
    db.call(move |conn| {
        collections::create(
            conn,
            &workspace_id,
            &name,
            &description.unwrap_or_default(),
        )
    })
    .await
}

#[tauri::command]
pub async fn rename_collection(db: State<'_, Db>, id: String, name: String) -> Result<Collection> {
    db.call(move |conn| collections::rename(conn, &id, &name)).await
}

/// Cascades to every folder and request inside.
#[tauri::command]
pub async fn delete_collection(
    db: State<'_, Db>,
    secrets: State<'_, Secrets>,
    id: String,
) -> Result<()> {
    let store = secrets.inner().clone();
    db.transaction(move |tx| collections::delete(tx, &store, &id))
        .await
}

/// Deep copy — transactional, so a partial tree can never be committed.
#[tauri::command]
pub async fn duplicate_collection(
    db: State<'_, Db>,
    secrets: State<'_, Secrets>,
    id: String,
) -> Result<Collection> {
    let store = secrets.inner().clone();
    db.transaction(move |tx| collections::duplicate(tx, &store, &id))
        .await
}

#[tauri::command]
pub async fn reorder_collections(db: State<'_, Db>, ordered_ids: Vec<String>) -> Result<()> {
    db.transaction(move |tx| collections::reorder(tx, &ordered_ids))
        .await
}

// ---------------------------------------------------------------------------
// Folders
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn create_folder(
    db: State<'_, Db>,
    collection_id: String,
    parent_folder_id: Option<String>,
    name: String,
) -> Result<Folder> {
    db.call(move |conn| folders::create(conn, &collection_id, parent_folder_id.as_deref(), &name))
        .await
}

#[tauri::command]
pub async fn rename_folder(db: State<'_, Db>, id: String, name: String) -> Result<Folder> {
    db.call(move |conn| folders::rename(conn, &id, &name)).await
}

#[tauri::command]
pub async fn delete_folder(
    db: State<'_, Db>,
    secrets: State<'_, Secrets>,
    id: String,
) -> Result<()> {
    let store = secrets.inner().clone();
    db.transaction(move |tx| folders::delete(tx, &store, &id)).await
}

#[tauri::command]
pub async fn duplicate_folder(
    db: State<'_, Db>,
    secrets: State<'_, Secrets>,
    id: String,
) -> Result<Folder> {
    let store = secrets.inner().clone();
    db.transaction(move |tx| folders::duplicate(tx, &store, &id))
        .await
}

#[tauri::command]
pub async fn move_folder(
    db: State<'_, Db>,
    id: String,
    collection_id: String,
    parent_folder_id: Option<String>,
) -> Result<Folder> {
    db.transaction(move |tx| {
        folders::move_to(tx, &id, &collection_id, parent_folder_id.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn reorder_folders(db: State<'_, Db>, ordered_ids: Vec<String>) -> Result<()> {
    db.transaction(move |tx| folders::reorder(tx, &ordered_ids)).await
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

/// Loads a request, including the credentials held in the OS vault.
///
/// This is the one place a stored secret is handed back, and only so the
/// Authorization tab can show that a value exists; the UI masks it.
#[tauri::command]
pub async fn get_request(
    db: State<'_, Db>,
    secrets: State<'_, Secrets>,
    id: String,
) -> Result<SavedRequest> {
    let store = secrets.inner().clone();
    db.call(move |conn| {
        let mut request = requests::get(conn, &id)?;
        requests::load_auth_secrets(&store, &id, &mut request.auth);
        Ok(request)
    })
    .await
}

#[tauri::command]
pub async fn create_request(
    db: State<'_, Db>,
    secrets: State<'_, Secrets>,
    input: RequestInput,
) -> Result<SavedRequest> {
    let store = secrets.inner().clone();
    db.transaction(move |tx| requests::create(tx, &store, &input))
        .await
}

#[tauri::command]
pub async fn update_request(
    db: State<'_, Db>,
    secrets: State<'_, Secrets>,
    id: String,
    input: RequestInput,
) -> Result<SavedRequest> {
    let store = secrets.inner().clone();
    db.transaction(move |tx| requests::update(tx, &store, &id, &input))
        .await
}

#[tauri::command]
pub async fn rename_request(db: State<'_, Db>, id: String, name: String) -> Result<SavedRequest> {
    db.call(move |conn| requests::rename(conn, &id, &name)).await
}

#[tauri::command]
pub async fn delete_request(
    db: State<'_, Db>,
    secrets: State<'_, Secrets>,
    id: String,
) -> Result<()> {
    let store = secrets.inner().clone();
    db.call(move |conn| requests::delete(conn, &store, &id)).await
}

#[tauri::command]
pub async fn duplicate_request(
    db: State<'_, Db>,
    secrets: State<'_, Secrets>,
    id: String,
) -> Result<SavedRequest> {
    let store = secrets.inner().clone();
    db.transaction(move |tx| requests::duplicate(tx, &store, &id))
        .await
}

#[tauri::command]
pub async fn move_request(
    db: State<'_, Db>,
    id: String,
    collection_id: String,
    folder_id: Option<String>,
) -> Result<SavedRequest> {
    db.transaction(move |tx| requests::move_to(tx, &id, &collection_id, folder_id.as_deref()))
        .await
}

#[tauri::command]
pub async fn reorder_requests(db: State<'_, Db>, ordered_ids: Vec<String>) -> Result<()> {
    db.transaction(move |tx| requests::reorder(tx, &ordered_ids)).await
}

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn record_history(db: State<'_, Db>, input: HistoryInput) -> Result<HistoryEntry> {
    db.transaction(move |tx| history::record(tx, &input)).await
}

#[tauri::command]
pub async fn list_history(db: State<'_, Db>, query: HistoryQuery) -> Result<Vec<HistoryEntry>> {
    db.call(move |conn| history::list(conn, &query)).await
}

#[tauri::command]
pub async fn get_history_entry(db: State<'_, Db>, id: String) -> Result<HistoryEntry> {
    db.call(move |conn| history::get(conn, &id)).await
}

#[tauri::command]
pub async fn delete_history_entry(db: State<'_, Db>, id: String) -> Result<()> {
    db.call(move |conn| history::delete(conn, &id)).await
}

#[tauri::command]
pub async fn clear_history(db: State<'_, Db>, workspace_id: String) -> Result<usize> {
    db.transaction(move |tx| history::clear(tx, &workspace_id)).await
}

#[tauri::command]
pub async fn count_history(db: State<'_, Db>, workspace_id: String) -> Result<i64> {
    db.call(move |conn| history::count(conn, &workspace_id)).await
}

// ---------------------------------------------------------------------------
// UI state
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn set_app_state(db: State<'_, Db>, key: String, value: String) -> Result<()> {
    db.call(move |conn| app_state::set(conn, &key, &value)).await
}

#[tauri::command]
pub async fn get_app_state(db: State<'_, Db>, key: String) -> Result<Option<String>> {
    db.call(move |conn| app_state::get(conn, &key)).await
}
