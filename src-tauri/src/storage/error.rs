use serde::ser::{Serialize, SerializeStruct, Serializer};

/// Storage failures the UI has to be able to explain to a person.
///
/// Every variant carries enough context for a friendly message; the raw SQLite
/// text is kept for the log file, never for the window.
#[derive(Debug)]
pub enum StorageError {
    /// Another connection holds the write lock.
    Busy,
    /// A migration could not be applied — the database is left untouched.
    Migration(String),
    NotFound(&'static str),
    /// A relation that cannot exist: a folder inside itself, a missing parent.
    InvalidRelation(String),
    /// The file is not a usable database.
    Corrupt(String),
    /// Stored JSON no longer matches the model.
    Decode(String),
    /// The OS credential vault refused a write. Distinct from [`Self::Sqlite`]
    /// because "the change could not be saved" sends the reader looking at the
    /// database, and the database was never the problem.
    Vault(String),
    Sqlite(String),
}

impl StorageError {
    pub fn kind(&self) -> &'static str {
        match self {
            StorageError::Busy => "database_busy",
            StorageError::Migration(_) => "migration_failed",
            StorageError::NotFound(_) => "not_found",
            StorageError::InvalidRelation(_) => "invalid_relation",
            StorageError::Corrupt(_) => "corrupted_data",
            StorageError::Decode(_) => "corrupted_data",
            StorageError::Vault(_) => "vault_failed",
            StorageError::Sqlite(_) => "storage_failed",
        }
    }

    pub fn message(&self) -> String {
        match self {
            StorageError::Busy => "The database is in use by another operation.".into(),
            StorageError::Migration(_) => "The database could not be upgraded.".into(),
            StorageError::NotFound(what) => format!("This {what} no longer exists."),
            StorageError::InvalidRelation(detail) => detail.clone(),
            StorageError::Corrupt(_) | StorageError::Decode(_) => {
                "Some stored data could not be read.".into()
            }
            StorageError::Vault(_) => {
                "The credential could not be saved to the system credential store.".into()
            }
            StorageError::Sqlite(_) => "The change could not be saved.".into(),
        }
    }

    pub fn hint(&self) -> Option<String> {
        match self {
            StorageError::Busy => {
                Some("Another window may be using Fogo. Try again in a moment.".into())
            }
            StorageError::Migration(_) => Some(
                "Your data was left untouched. Check the log file and report the version you are upgrading from."
                    .into(),
            ),
            StorageError::NotFound(_) => {
                Some("It may have been deleted in another window. Refresh to see the current state.".into())
            }
            StorageError::Corrupt(_) | StorageError::Decode(_) => {
                Some("The rest of your data is still available. Check the log file for details.".into())
            }
            StorageError::Vault(_) => Some(
                "Nothing was changed. The value is still usable for this session. Check the log file for what the vault reported."
                    .into(),
            ),
            StorageError::Sqlite(_) => Some("Check the log file for details.".into()),
            StorageError::InvalidRelation(_) => None,
        }
    }

    /// Full technical detail — for logs only.
    pub fn detail(&self) -> String {
        match self {
            StorageError::Busy => "database is locked".into(),
            StorageError::Migration(d)
            | StorageError::InvalidRelation(d)
            | StorageError::Corrupt(d)
            | StorageError::Decode(d)
            | StorageError::Vault(d)
            | StorageError::Sqlite(d) => d.clone(),
            StorageError::NotFound(w) => format!("{w} not found"),
        }
    }
}

impl std::fmt::Display for StorageError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.kind(), self.detail())
    }
}

impl std::error::Error for StorageError {}

/// Serialised in the same shape as the HTTP `ErrorInfo`, so the UI has one way
/// of rendering a failure regardless of where it came from.
impl Serialize for StorageError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut s = serializer.serialize_struct("StorageError", 3)?;
        s.serialize_field("kind", self.kind())?;
        s.serialize_field("message", &self.message())?;
        s.serialize_field("hint", &self.hint())?;
        s.end()
    }
}

impl From<rusqlite::Error> for StorageError {
    fn from(err: rusqlite::Error) -> Self {
        use rusqlite::ffi::ErrorCode;

        if let rusqlite::Error::SqliteFailure(inner, _) = &err {
            match inner.code {
                ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked => return StorageError::Busy,
                ErrorCode::DatabaseCorrupt | ErrorCode::NotADatabase => {
                    return StorageError::Corrupt(err.to_string())
                }
                ErrorCode::ConstraintViolation => {
                    return StorageError::InvalidRelation(
                        "That change would break a relation between items.".into(),
                    )
                }
                _ => {}
            }
        }

        if matches!(err, rusqlite::Error::QueryReturnedNoRows) {
            return StorageError::NotFound("item");
        }

        StorageError::Sqlite(err.to_string())
    }
}

impl From<serde_json::Error> for StorageError {
    fn from(err: serde_json::Error) -> Self {
        StorageError::Decode(err.to_string())
    }
}
