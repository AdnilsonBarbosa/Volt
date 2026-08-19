//! Where Fogo keeps its data.
//!
//! One module, because the answer has to be the same everywhere: the database,
//! the log and anything added later live under one directory, and that
//! directory is not the one the application is installed into.
//!
//! # Why not `%LOCALAPPDATA%\Fogo`
//!
//! That is where the NSIS installer puts the executable — `INSTDIR` is
//! `$LOCALAPPDATA\<product name>` for a per-user install. Keeping the database
//! there means the data and the program share a folder, so anything that
//! cleans up an installation is one `RMDir /r` away from deleting a user's
//! collections. Nothing does that today; the point is that nothing should be
//! able to.
//!
//! It also left the uninstaller lying. Its *Delete application data* checkbox
//! removes `$LOCALAPPDATA\<bundle id>`, a folder Fogo never wrote to, so
//! ticking it did nothing at all. Writing where that checkbox already points
//! fixes both halves at once.

use std::path::PathBuf;

/// The bundle identifier, which is also the data directory's name.
///
/// Matches `identifier` in `tauri.conf.json`, and therefore the folder the
/// uninstaller offers to delete. The two must not drift apart.
pub const DATA_DIR_NAME: &str = "com.fogo.api-client";

/// The directory holding the database, the log, and nothing installed.
///
/// `%LOCALAPPDATA%\com.fogo.api-client` on Windows. Elsewhere it follows
/// `XDG_DATA_HOME`, then `~/.local/share` — Fogo is Windows-first, but the
/// tests run wherever they are told to.
pub fn data_dir() -> Option<PathBuf> {
    let base = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("XDG_DATA_HOME").map(PathBuf::from))
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/share")))?;
    Some(base.join(DATA_DIR_NAME))
}

/// The parent of both the current and every former data directory.
fn base_dir() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("XDG_DATA_HOME").map(PathBuf::from))
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/share")))
}

/// Every place the data has lived, newest first, with the name the database
/// file had there.
///
/// Two moves have happened. `Volt` was the 0.1.0 Beta directory — also the
/// installation directory, which is why the data left it. `com.volt.api-client`
/// was the fix for that, before the application was renamed to Fogo. A build
/// installed over either one has to find its way home.
const LEGACY_LOCATIONS: &[(&str, &str)] = &[("com.volt.api-client", "volt.db"), ("Volt", "volt.db")];

/// What a move of the old data directory did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Migration {
    /// There was nothing to move.
    NothingToDo,
    /// The database was moved, with its journal files.
    Moved,
    /// Something was in the way and the old data was left alone.
    Skipped,
}

/// Moves a 0.1.0 Beta database into the new directory, once.
///
/// Called before the database is opened, so nothing holds the files. The three
/// SQLite files move together — a `fogo.db` separated from its `-wal` loses
/// whatever had not been checkpointed yet.
///
/// Deliberately conservative: if the new location already has a database, the
/// old one is left exactly where it is rather than overwritten. Two databases
/// on disk is a puzzle; one overwritten database is lost work.
pub fn migrate_legacy_data() -> Migration {
    let (Some(base), Some(new)) = (base_dir(), data_dir()) else {
        return Migration::NothingToDo;
    };
    let new_db = new.join("fogo.db");

    for (directory, file) in LEGACY_LOCATIONS {
        let old = base.join(directory);
        if old == new {
            continue;
        }

        let old_db = old.join(file);
        if !old_db.is_file() {
            continue;
        }
        // Something is already here. Leave the older copy alone rather than
        // write over work: two databases on disk is a puzzle someone can
        // solve, an overwritten one is not.
        if new_db.exists() {
            return Migration::Skipped;
        }
        if std::fs::create_dir_all(&new).is_err() {
            return Migration::Skipped;
        }

        // The journal first, the database last. While the main file is still
        // in the old place the data is whole there, so an interruption leaves
        // something that opens rather than something that half-exists.
        for suffix in ["-wal", "-shm"] {
            let from = old.join(format!("{file}{suffix}"));
            if from.is_file()
                && std::fs::rename(&from, new.join(format!("fogo.db{suffix}"))).is_err()
            {
                return Migration::Skipped;
            }
        }

        if std::fs::rename(&old_db, &new_db).is_err() {
            return Migration::Skipped;
        }

        // The old logs stay behind. They describe a version that is no longer
        // running, and moving them would mix two histories in one file.
        return Migration::Moved;
    }

    Migration::NothingToDo
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Points the data directory somewhere private, for one test.
    ///
    /// The environment is process-wide, so these run one at a time — a shared
    /// lock rather than a sprinkling of hope.
    struct Sandbox {
        root: PathBuf,
        _guard: std::sync::MutexGuard<'static, ()>,
    }

    impl Sandbox {
        fn new(label: &str) -> Self {
            use std::sync::atomic::{AtomicU32, Ordering};
            static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
            static COUNTER: AtomicU32 = AtomicU32::new(0);

            let guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
            let root = std::env::temp_dir().join(format!(
                "fogo-paths-{}-{}-{label}",
                std::process::id(),
                COUNTER.fetch_add(1, Ordering::Relaxed)
            ));
            std::fs::create_dir_all(&root).expect("sandbox");

            std::env::set_var("LOCALAPPDATA", &root);
            std::env::remove_var("XDG_DATA_HOME");
            Sandbox { root, _guard: guard }
        }

        /// Where 0.1.0 Beta kept the database — also the install directory.
        fn old(&self) -> PathBuf {
            self.root.join("Volt")
        }

        /// Where it went next, before the application was renamed.
        fn renamed_from(&self) -> PathBuf {
            self.root.join("com.volt.api-client")
        }

        /// Where the installer puts the executable today.
        fn install_dir(&self) -> PathBuf {
            self.root.join("Fogo")
        }

        fn new_dir(&self) -> PathBuf {
            self.root.join(DATA_DIR_NAME)
        }
    }

    impl Drop for Sandbox {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn the_data_directory_is_not_the_installation_directory() {
        let sandbox = Sandbox::new("distinct");
        // `%LOCALAPPDATA%\Fogo` is INSTDIR. The data must not be in it.
        assert_eq!(data_dir().unwrap(), sandbox.new_dir());
        assert_ne!(data_dir().unwrap(), sandbox.install_dir());
    }

    /// The rename left a second former home, and a build installed over that
    /// one has to find the database just as surely as over the first.
    #[test]
    fn a_database_left_by_the_previous_name_is_moved_too() {
        let sandbox = Sandbox::new("renamed");
        std::fs::create_dir_all(sandbox.renamed_from()).unwrap();
        std::fs::write(sandbox.renamed_from().join("volt.db"), b"pre-rename").unwrap();
        std::fs::write(sandbox.renamed_from().join("volt.db-wal"), b"journal").unwrap();

        assert_eq!(migrate_legacy_data(), Migration::Moved);

        // Renamed on the way across: the file is `fogo.db` at the far end.
        assert_eq!(
            std::fs::read(sandbox.new_dir().join("fogo.db")).unwrap(),
            b"pre-rename"
        );
        assert_eq!(
            std::fs::read(sandbox.new_dir().join("fogo.db-wal")).unwrap(),
            b"journal"
        );
        assert!(!sandbox.renamed_from().join("volt.db").exists());
    }

    /// Both former homes holding a database is not a case anyone should hit,
    /// but picking the newer one is the only defensible answer if they do.
    #[test]
    fn the_more_recent_of_two_old_homes_wins() {
        let sandbox = Sandbox::new("both");
        std::fs::create_dir_all(sandbox.old()).unwrap();
        std::fs::create_dir_all(sandbox.renamed_from()).unwrap();
        std::fs::write(sandbox.old().join("volt.db"), b"oldest").unwrap();
        std::fs::write(sandbox.renamed_from().join("volt.db"), b"newer").unwrap();

        assert_eq!(migrate_legacy_data(), Migration::Moved);

        assert_eq!(std::fs::read(sandbox.new_dir().join("fogo.db")).unwrap(), b"newer");
        // And the one not taken is left where it is, rather than deleted.
        assert_eq!(std::fs::read(sandbox.old().join("volt.db")).unwrap(), b"oldest");
    }

    #[test]
    fn the_directory_is_the_one_the_uninstaller_offers_to_delete() {
        // If these drift apart, the uninstaller's checkbox silently does
        // nothing again — which is the bug this module exists to fix.
        let identifier = include_str!("../tauri.conf.json")
            .lines()
            .find(|line| line.contains("\"identifier\""))
            .and_then(|line| line.split('"').nth(3))
            .expect("an identifier in tauri.conf.json");
        assert_eq!(identifier, DATA_DIR_NAME);
    }

    #[test]
    fn a_beta_database_is_moved_with_its_journal() {
        let sandbox = Sandbox::new("move");
        std::fs::create_dir_all(sandbox.old()).unwrap();
        std::fs::write(sandbox.old().join("volt.db"), b"database").unwrap();
        std::fs::write(sandbox.old().join("volt.db-wal"), b"journal").unwrap();

        assert_eq!(migrate_legacy_data(), Migration::Moved);

        assert_eq!(
            std::fs::read(sandbox.new_dir().join("fogo.db")).unwrap(),
            b"database"
        );
        assert_eq!(
            std::fs::read(sandbox.new_dir().join("fogo.db-wal")).unwrap(),
            b"journal",
            "a database without its journal has lost whatever was uncheckpointed"
        );
        assert!(!sandbox.old().join("volt.db").exists(), "and it moved, rather than being copied");
    }

    #[test]
    fn a_fresh_install_has_nothing_to_move() {
        let _sandbox = Sandbox::new("fresh");
        assert_eq!(migrate_legacy_data(), Migration::NothingToDo);
    }

    #[test]
    fn an_existing_database_is_never_overwritten() {
        let sandbox = Sandbox::new("collide");
        std::fs::create_dir_all(sandbox.old()).unwrap();
        std::fs::create_dir_all(sandbox.new_dir()).unwrap();
        std::fs::write(sandbox.old().join("volt.db"), b"old").unwrap();
        std::fs::write(sandbox.new_dir().join("fogo.db"), b"current").unwrap();

        assert_eq!(migrate_legacy_data(), Migration::Skipped);

        // Both survive. Losing a user's collections to be tidy is not a trade.
        assert_eq!(std::fs::read(sandbox.new_dir().join("fogo.db")).unwrap(), b"current");
        assert_eq!(std::fs::read(sandbox.old().join("volt.db")).unwrap(), b"old");
    }

    #[test]
    fn running_it_twice_is_harmless() {
        let sandbox = Sandbox::new("twice");
        std::fs::create_dir_all(sandbox.old()).unwrap();
        std::fs::write(sandbox.old().join("volt.db"), b"database").unwrap();

        assert_eq!(migrate_legacy_data(), Migration::Moved);
        assert_eq!(migrate_legacy_data(), Migration::NothingToDo);
        assert_eq!(
            std::fs::read(sandbox.new_dir().join("fogo.db")).unwrap(),
            b"database"
        );
    }
}
