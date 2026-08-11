//! Persistence layer.
//!
//! Repository functions are synchronous and take a `&Connection`, so they work
//! identically inside a transaction and are directly testable. [`Db`] provides
//! the async wrapper the Tauri commands use, which keeps every query off the
//! threads the window depends on.

pub mod app_state;
pub mod collections;
pub mod db;
pub mod environments;
pub mod error;
pub mod folders;
pub mod history;
pub mod migrations;
pub mod models;
pub mod requests;
pub mod workspaces;

pub use db::Db;
pub use error::StorageError;

use models::WorkspaceTree;
use rusqlite::Connection;

/// The whole sidebar for one workspace in a single round trip.
pub fn workspace_tree(
    conn: &Connection,
    workspace_id: &str,
) -> Result<WorkspaceTree, StorageError> {
    Ok(WorkspaceTree {
        collections: collections::list(conn, workspace_id)?,
        folders: folders::list_for_workspace(conn, workspace_id)?,
        requests: requests::list_summaries_for_workspace(conn, workspace_id)?,
    })
}

/// Default location of the database file.
pub fn default_path() -> Option<std::path::PathBuf> {
    let base = std::env::var_os("LOCALAPPDATA")
        .map(std::path::PathBuf::from)
        .or_else(|| std::env::var_os("XDG_DATA_HOME").map(std::path::PathBuf::from))
        .or_else(|| {
            std::env::var_os("HOME").map(|h| std::path::PathBuf::from(h).join(".local/share"))
        })?;
    Some(base.join("Volt").join("volt.db"))
}
