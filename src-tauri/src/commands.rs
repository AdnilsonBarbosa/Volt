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

/// The workspace's globals — the layer under everything, selected never.
///
/// Created on first read: globals are not something a user sets up, they
/// simply exist.
#[tauri::command]
pub async fn get_globals(db: State<'_, Db>, workspace_id: String) -> Result<Environment> {
    db.transaction(move |tx| environments::globals(tx, &workspace_id))
        .await
}

/// A collection's own variables — on for its requests, selected never.
///
/// This is what makes one active environment enough: `baseUrl` belongs to the
/// collection that uses it, instead of to an environment you keep switching.
#[tauri::command]
pub async fn get_collection_variables(
    db: State<'_, Db>,
    collection_id: String,
) -> Result<Environment> {
    db.transaction(move |tx| environments::collection_variables(tx, &collection_id))
        .await
}

/// Remembers the environment a collection works against.
#[tauri::command]
pub async fn set_collection_environment(
    db: State<'_, Db>,
    id: String,
    environment_id: Option<String>,
) -> Result<Collection> {
    db.call(move |conn| collections::set_environment(conn, &id, environment_id.as_deref()))
        .await
}

/// The authorization every request in a collection can inherit, credentials
/// included.
///
/// Handed back for the same narrow reason as [`get_request`]: the editor has to
/// show that a value is there. It is masked on screen and never logged.
#[tauri::command]
pub async fn get_collection_auth(
    db: State<'_, Db>,
    secrets: State<'_, Secrets>,
    id: String,
) -> Result<crate::auth::AuthConfig> {
    let store = secrets.inner().clone();
    db.call(move |conn| collections::auth_with_secrets(conn, &store, &id))
        .await
}

/// Replaces a collection's shared authorization.
#[tauri::command]
pub async fn set_collection_auth(
    db: State<'_, Db>,
    secrets: State<'_, Secrets>,
    id: String,
    auth: crate::auth::AuthConfig,
) -> Result<Collection> {
    let store = secrets.inner().clone();
    db.transaction(move |tx| collections::set_auth(tx, &store, &id, &auth))
        .await
}

/// Persists one value captured from a response into an environment.
///
/// Separate from [`set_environment_variables`] on purpose: this writes a single
/// row without touching the rest, so a capture landing while the environment
/// editor is open cannot discard what the user is typing.
#[tauri::command]
pub async fn capture_to_environment(
    db: State<'_, Db>,
    secrets: State<'_, Secrets>,
    environment_id: String,
    name: String,
    value: String,
    secret: bool,
) -> Result<Environment> {
    let store = secrets.inner().clone();
    db.transaction(move |tx| {
        environments::upsert_variable(tx, &store, &environment_id, &name, &value, secret)
    })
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

/// Writes a collection out as a folder of files, for a repository.
///
/// Not in a transaction, because the database is only read — what is being
/// changed is the filesystem, and a half-written folder is repaired by writing
/// it again rather than by rolling anything back.
#[tauri::command]
pub async fn export_collection_folder(
    db: State<'_, Db>,
    id: String,
    path: String,
) -> Result<crate::filestore::FolderReport> {
    db.call(move |conn| {
        let report = crate::filestore::write_collection(conn, &id, std::path::Path::new(&path))?;
        // Remembered on the way out, so the next save — and everything git
        // does — works on this folder without asking again.
        collections::set_folder_path(conn, &id, &path)?;
        Ok(report)
    })
    .await
}

/// Reads a collection folder back in, as a new collection.
///
/// In a transaction: a folder that turns out to be malformed halfway through
/// must leave no half-built collection in the sidebar.
#[tauri::command]
pub async fn import_collection_folder(
    db: State<'_, Db>,
    secrets: State<'_, Secrets>,
    path: String,
    workspace_id: String,
) -> Result<crate::filestore::FolderReport> {
    let store = secrets.inner().clone();
    db.transaction(move |tx| {
        crate::filestore::read_collection(tx, &store, std::path::Path::new(&path), &workspace_id)
    })
    .await
}

/// Where a collection would be written if nobody chose anywhere.
///
/// Documents rather than the app's own data directory: this folder is meant to
/// be opened, read and committed, and none of those happen comfortably inside
/// `AppData`. `root` overrides it — the user's own repositories folder, say —
/// and empty means "wherever this platform keeps documents".
///
/// The leaf name comes from the same slug the writer uses, so the folder a
/// collection is offered is the folder its files describe.
#[tauri::command]
pub async fn default_collection_folder(
    app: tauri::AppHandle,
    db: State<'_, Db>,
    id: String,
    root: String,
) -> Result<String> {
    use tauri::Manager;

    let collection = db.call(move |conn| collections::get(conn, &id)).await?;

    let base = if root.trim().is_empty() {
        app.path()
            .document_dir()
            .map(|documents| documents.join("Volt Collections"))
            // A machine with no documents directory is unusual but not a
            // reason to fail: the app's own data directory still works, and
            // the user can move it.
            .or_else(|_| app.path().app_data_dir().map(|data| data.join("collections")))
            .map_err(|e| StorageError::Corrupt(format!("no folder to write into: {e}")))?
    } else {
        std::path::PathBuf::from(root.trim())
    };

    Ok(base
        .join(crate::filestore::slug(&collection.name))
        .display()
        .to_string())
}

/// Remembers where a collection lives on disk, so it is asked for once.
#[tauri::command]
pub async fn set_collection_folder(
    db: State<'_, Db>,
    id: String,
    path: String,
) -> Result<Collection> {
    db.call(move |conn| collections::set_folder_path(conn, &id, &path))
        .await
}

// ---------------------------------------------------------------------------
// Git
//
// Every one of these resolves the folder from the collection rather than
// taking a path, so "this collection is not linked to a folder" is answered in
// one place and git is never pointed at a directory nothing chose.
// ---------------------------------------------------------------------------

type GitResult<T> = std::result::Result<T, crate::git::GitError>;

/// The one folder every collection is written into, and the repository git
/// works on.
///
/// One repository rather than one per collection: a team keeps its API
/// collections together, and a folder each would mean a remote each. `root`
/// is the configured collections folder; empty means the platform default.
fn repository_root(app: &tauri::AppHandle, root: &str) -> GitResult<std::path::PathBuf> {
    use tauri::Manager;

    if !root.trim().is_empty() {
        return Ok(std::path::PathBuf::from(root.trim()));
    }

    app.path()
        .document_dir()
        .map(|documents| documents.join("Volt Collections"))
        .or_else(|_| app.path().app_data_dir().map(|data| data.join("collections")))
        .map_err(|_| crate::git::GitError {
            kind: "no_folder".into(),
            message: "There is nowhere to keep collections on this machine.".into(),
            hint: Some("Set a collections folder in Settings → Data.".into()),
        })
}

/// The installed git's version, or null when there is none.
#[tauri::command]
pub async fn git_version() -> std::result::Result<Option<String>, ()> {
    Ok(crate::git::version().await)
}

/// Everything the git screen needs in one round trip.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitOverview {
    /// The folder git is working on, so the screen can show it.
    pub root: String,
    /// False when the folder has never been written to.
    pub exists: bool,
    pub repository: bool,
    /// The `origin` URL, credentials removed. Null when there is no remote.
    pub remote: Option<String>,
    /// Null when the folder is not a repository yet.
    pub status: Option<crate::git::Status>,
}

#[tauri::command]
pub async fn git_overview(app: tauri::AppHandle, root: String) -> GitResult<GitOverview> {
    let path = repository_root(&app, &root)?;
    let exists = path.is_dir();

    if !exists {
        return Ok(GitOverview {
            root: path.display().to_string(),
            exists: false,
            repository: false,
            remote: None,
            status: None,
        });
    }

    let repository = crate::git::is_repository(&path).await;
    Ok(GitOverview {
        root: path.display().to_string(),
        exists: true,
        repository,
        remote: if repository { crate::git::remote(&path).await } else { None },
        status: if repository {
            Some(crate::git::status(&path).await?)
        } else {
            None
        },
    })
}

#[tauri::command]
pub async fn git_init(app: tauri::AppHandle, root: String) -> GitResult<()> {
    let path = repository_root(&app, &root)?;
    // Created rather than refused: a repository for collections that have not
    // been written out yet is a perfectly reasonable starting point.
    std::fs::create_dir_all(&path).map_err(|e| crate::git::GitError {
        kind: "no_folder".into(),
        message: format!("That folder could not be created: {e}"),
        hint: None,
    })?;
    crate::git::init(&path).await
}

#[tauri::command]
pub async fn git_commit(
    app: tauri::AppHandle,
    root: String,
    message: String,
) -> GitResult<crate::git::CommitOutcome> {
    crate::git::commit(&repository_root(&app, &root)?, &message).await
}

#[tauri::command]
pub async fn git_diff(
    app: tauri::AppHandle,
    root: String,
    file: Option<String>,
) -> GitResult<String> {
    crate::git::diff(&repository_root(&app, &root)?, file.as_deref()).await
}

#[tauri::command]
pub async fn git_pull(app: tauri::AppHandle, root: String) -> GitResult<String> {
    crate::git::pull(&repository_root(&app, &root)?).await
}

#[tauri::command]
pub async fn git_push(app: tauri::AppHandle, root: String) -> GitResult<String> {
    crate::git::push(&repository_root(&app, &root)?).await
}

/// Points the folder at a GitHub repository.
#[tauri::command]
pub async fn git_set_remote(
    app: tauri::AppHandle,
    root: String,
    url: String,
) -> GitResult<()> {
    crate::git::set_remote(&repository_root(&app, &root)?, &url).await
}

/// The first push, which is also what tells someone the repository is missing.
#[tauri::command]
pub async fn git_push_upstream(app: tauri::AppHandle, root: String) -> GitResult<String> {
    crate::git::push_upstream(&repository_root(&app, &root)?).await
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
