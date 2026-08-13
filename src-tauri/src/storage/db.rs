use crate::storage::error::StorageError;
use crate::storage::migrations;
use rusqlite::Connection;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

/// Owns the single SQLite connection.
///
/// Every query runs on the blocking pool via [`Db::call`], so no database work
/// ever happens on a thread that the window depends on. Repository functions
/// themselves are plain synchronous code against `&Connection`, which keeps
/// them directly testable without a runtime.
#[derive(Clone)]
pub struct Db {
    conn: Arc<Mutex<Connection>>,
    path: Option<PathBuf>,
}

/// How long to keep trying to put a fresh database into WAL, and how often.
const WAL_ATTEMPTS: u32 = 8;
const WAL_RETRY: std::time::Duration = std::time::Duration::from_millis(25);

fn journal_mode(conn: &Connection) -> Result<String, StorageError> {
    Ok(conn.query_row("PRAGMA journal_mode", [], |row| row.get::<_, String>(0))?)
}

/// Puts the database into WAL, waiting out another instance doing the same.
///
/// Switching journal mode needs an exclusive lock, and — unlike an ordinary
/// statement — this pragma does not go through the busy handler, so
/// `busy_timeout` does not cover it. Two Volt windows started together on a
/// fresh database raced here, and the loser got `SQLITE_BUSY` straight back out
/// of `open`: the second window simply failed to start.
///
/// The mode is recorded in the file header, so it only ever has to be set once
/// by anyone. Losing the race is fine as long as the winner set it, which is
/// what the re-check is for.
fn enable_wal(conn: &Connection) -> Result<(), StorageError> {
    for attempt in 0..WAL_ATTEMPTS {
        match conn.query_row("PRAGMA journal_mode = WAL", [], |row| row.get::<_, String>(0)) {
            Ok(mode) if mode.eq_ignore_ascii_case("wal") => return Ok(()),
            // Reported a different mode without failing: retrying will not
            // change that, and it is not a reason to refuse to start.
            Ok(mode) => {
                crate::log_warn!("storage", "journal mode is {mode}, not WAL");
                return Ok(());
            }
            Err(e) => {
                if !matches!(StorageError::from(e), StorageError::Busy) {
                    return Err(StorageError::Sqlite("could not set journal mode".into()));
                }
                // Whoever holds the lock is either setting WAL or already has.
                if journal_mode(conn)?.eq_ignore_ascii_case("wal") {
                    return Ok(());
                }
                if attempt + 1 < WAL_ATTEMPTS {
                    std::thread::sleep(WAL_RETRY);
                }
            }
        }
    }

    // Rollback journalling is slower under concurrent use but entirely correct,
    // and the next start will set WAL. Refusing to open over this would be the
    // worse outcome.
    crate::log_warn!("storage", "could not switch to WAL; another instance holds the lock");
    Ok(())
}

/// Order matters: `busy_timeout` first, so every statement after it waits for a
/// lock instead of failing on one.
fn configure(conn: &Connection) -> Result<(), StorageError> {
    conn.execute_batch("PRAGMA busy_timeout = 5000;")?;
    enable_wal(conn)?;
    conn.execute_batch(
        "PRAGMA foreign_keys = ON;
         PRAGMA synchronous = NORMAL;",
    )?;
    Ok(())
}

impl Db {
    pub fn open(path: &Path) -> Result<Self, StorageError> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| {
                StorageError::Sqlite(format!("could not create data directory: {e}"))
            })?;
        }

        let mut conn = Connection::open(path)?;
        configure(&conn)?;
        let version = migrations::run(&mut conn)?;
        crate::log_info!(
            "storage",
            "opened database at {} (schema v{})",
            path.display(),
            version
        );

        Ok(Db {
            conn: Arc::new(Mutex::new(conn)),
            path: Some(path.to_path_buf()),
        })
    }

    /// In-memory database with the schema applied — used by the tests.
    pub fn open_in_memory() -> Result<Self, StorageError> {
        let mut conn = Connection::open_in_memory()?;
        conn.execute_batch("PRAGMA foreign_keys = ON;")?;
        migrations::run(&mut conn)?;
        Ok(Db {
            conn: Arc::new(Mutex::new(conn)),
            path: None,
        })
    }

    pub fn path(&self) -> Option<&Path> {
        self.path.as_deref()
    }

    /// Runs a closure against the connection on the blocking pool.
    pub async fn call<T, F>(&self, f: F) -> Result<T, StorageError>
    where
        T: Send + 'static,
        F: FnOnce(&mut Connection) -> Result<T, StorageError> + Send + 'static,
    {
        let conn = self.conn.clone();
        tokio::task::spawn_blocking(move || {
            let mut guard = conn
                .lock()
                .map_err(|_| StorageError::Sqlite("connection lock poisoned".into()))?;
            f(&mut guard)
        })
        .await
        .map_err(|e| StorageError::Sqlite(format!("storage task failed: {e}")))?
    }

    /// Same as [`Db::call`], wrapped in a transaction that rolls back on error.
    pub async fn transaction<T, F>(&self, f: F) -> Result<T, StorageError>
    where
        T: Send + 'static,
        F: FnOnce(&rusqlite::Transaction<'_>) -> Result<T, StorageError> + Send + 'static,
    {
        self.call(move |conn| {
            let tx = conn.transaction()?;
            let value = f(&tx)?;
            tx.commit()?;
            Ok(value)
        })
        .await
    }

    /// Synchronous transaction helper for tests and internal callers that are
    /// already on a blocking thread.
    pub fn with_transaction<T, F>(&self, f: F) -> Result<T, StorageError>
    where
        F: FnOnce(&rusqlite::Transaction<'_>) -> Result<T, StorageError>,
    {
        let mut guard = self
            .conn
            .lock()
            .map_err(|_| StorageError::Sqlite("connection lock poisoned".into()))?;
        let tx = guard.transaction()?;
        let value = f(&tx)?;
        tx.commit()?;
        Ok(value)
    }

    /// Synchronous read helper for tests.
    pub fn with_connection<T, F>(&self, f: F) -> Result<T, StorageError>
    where
        F: FnOnce(&Connection) -> Result<T, StorageError>,
    {
        let guard = self
            .conn
            .lock()
            .map_err(|_| StorageError::Sqlite("connection lock poisoned".into()))?;
        f(&guard)
    }
}
