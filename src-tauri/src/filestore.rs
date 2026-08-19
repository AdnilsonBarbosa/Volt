//! A collection as a folder of files, for git.
//!
//! The database is fast and it is private to one machine. Neither of those
//! helps a team: a collection nobody can review, merge or roll back is a
//! collection that drifts. So a collection can also be written out as a folder
//! of small text files, committed like any other source, and read back.
//!
//! ```text
//! my-api/
//!   fogo.json                  the collection: name, description, auth
//!   environments/
//!     dev.json
//!   01-ping.json               a request at the top level
//!   02-users/                  a folder
//!     folder.json
//!     01-list-users.json
//!     02-create-user.json
//! ```
//!
//! Three decisions worth stating:
//!
//! * **JSON, not a new language.** A bespoke format would read a little
//!   better and cost a parser, a serialiser and every bug in both. JSON diffs
//!   cleanly, and every model here is already tested through it.
//! * **The filename decides the order.** The numeric prefix is the only place
//!   ordering lives, so reordering a collection is a rename — visible in a
//!   diff, and something a person can do in the file tree.
//! * **No credentials, ever.** Literal passwords and tokens are blanked, and
//!   secret variables are written with their names and no values. What goes in
//!   the folder is what may go in a repository.

use crate::auth::AuthConfig;
use crate::secrets::SecretStore;
use crate::storage::error::StorageError;
use crate::storage::models::*;
use crate::storage::{collections, environments, folders, requests};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

/// Bumped only when the layout changes in a way an older reader cannot handle.
pub const FORMAT_VERSION: u32 = 1;

/// What `fogo.json` calls itself.
///
/// Distinct from the single-file export's `fogo.collection`, and deliberately
/// so: the two have nothing in common but a name. Sharing one marker made the
/// import dialog claim a folder manifest with full confidence and produce an
/// empty collection without a word of warning.
const MARKER: &str = "fogo.collection.folder";

/// The marker the first build wrote, before the two formats were told apart.
///
/// Still read, because folders written by that build exist on people's disks
/// and refusing them would be a regression of our own making. Never written.
const LEGACY_MARKER: &str = "fogo.collection";

/// The same two markers from before the application was renamed.
///
/// A collection folder is a thing that lives in someone's repository. Renaming
/// the application must not make yesterday's checkout unreadable, so both of
/// these are still recognised. Neither is ever written.
const RENAMED_MARKERS: [&str; 2] = ["volt.collection.folder", "volt.collection"];

const COLLECTION_FILE: &str = "fogo.json";

/// What the manifest was called before the rename.
///
/// Read, never written: a folder already in git keeps opening, and the next
/// write puts `fogo.json` beside it — see [`remove_managed`], which knows to
/// clear the old one so a folder does not end up claiming to be both.
const LEGACY_COLLECTION_FILE: &str = "volt.json";
const FOLDER_FILE: &str = "folder.json";
const ENVIRONMENTS_DIR: &str = "environments";

/// What a read or a write did, for the message the user sees.
#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FolderReport {
    pub collection: String,
    pub path: String,
    pub folders: usize,
    pub requests: usize,
    pub environments: usize,
    /// Anything skipped, named so it is not silently missing.
    pub warnings: Vec<String>,
}

/// The collection itself.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FileCollection {
    format: String,
    version: u32,
    name: String,
    #[serde(default)]
    description: String,
    /// Credentials blanked; `{{variable}}` references kept.
    #[serde(default)]
    auth: AuthConfig,
    /// The collection's own variables, which travel with it.
    ///
    /// Without these a clone gets requests full of `{{baseUrl}}` and nothing
    /// defining it — the collection layer is where that value now belongs.
    /// Secret values stay in each developer's vault, as everywhere else.
    #[serde(default)]
    variables: Vec<FileVariable>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FileFolder {
    name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FileRequest {
    name: String,
    method: String,
    url: String,
    #[serde(default)]
    params: Vec<StoredKeyValue>,
    #[serde(default)]
    headers: Vec<StoredKeyValue>,
    #[serde(default)]
    body: StoredBody,
    #[serde(default)]
    settings: RequestSettings,
    #[serde(default)]
    auth: AuthConfig,
    #[serde(default)]
    tests: StoredTests,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FileEnvironment {
    name: String,
    variables: Vec<FileVariable>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FileVariable {
    name: String,
    /// Always empty for a secret. The name is the useful part in a repository;
    /// the value belongs in each developer's own credential vault.
    #[serde(default)]
    value: String,
    #[serde(default)]
    secret: bool,
    #[serde(default = "yes")]
    enabled: bool,
}

fn yes() -> bool {
    true
}

/// Variables read from a file, ready to be stored.
///
/// A secret arrives with no value — it never travelled — so nothing is written
/// to the vault for it and the name is left for its owner to fill in.
fn stored_variables(variables: &[FileVariable]) -> Vec<EnvironmentVariable> {
    variables
        .iter()
        .enumerate()
        .map(|(index, variable)| EnvironmentVariable {
            id: new_id(),
            name: variable.name.clone(),
            value: variable.value.clone(),
            secret: variable.secret,
            enabled: variable.enabled,
            sort_order: index as i64,
            secret_dirty: false,
        })
        .collect()
}

/// One stored variable as it goes into a file.
///
/// A secret's value never leaves the vault, so there is nothing here to
/// withhold — it was never read. The blank is written deliberately, so a
/// repository records that the variable exists and each developer supplies it.
fn file_variable(variable: &EnvironmentVariable) -> FileVariable {
    FileVariable {
        name: variable.name.clone(),
        value: if variable.secret { String::new() } else { variable.value.clone() },
        secret: variable.secret,
        enabled: variable.enabled,
    }
}

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

/// Windows refuses these as filenames whatever the extension.
const RESERVED: &[&str] = &[
    "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8",
    "com9", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
];

/// Turns a name into something safe to put on disk.
///
/// The result can never contain a separator, a `..`, or anything Windows
/// refuses — this is the only thing standing between a collection called
/// `../../etc` and a write outside the folder the user chose.
pub fn slug(name: &str) -> String {
    let mut out = String::new();
    let mut last_dash = false;

    for character in name.trim().chars() {
        if character.is_ascii_alphanumeric() {
            out.push(character.to_ascii_lowercase());
            last_dash = false;
        } else if !last_dash && !out.is_empty() {
            out.push('-');
            last_dash = true;
        }
    }

    let trimmed = out.trim_matches('-').to_string();
    let capped: String = trimmed.chars().take(60).collect();
    let capped = capped.trim_matches('-').to_string();

    if capped.is_empty() {
        return "untitled".into();
    }
    if RESERVED.contains(&capped.as_str()) {
        return format!("{capped}-");
    }
    capped
}

/// `03-create-user.json` → 3. Anything else sorts last, in name order.
fn order_of(file_name: &str) -> (u32, String) {
    let stem = file_name.strip_suffix(".json").unwrap_or(file_name);
    match stem.split_once('-') {
        Some((prefix, _)) => match prefix.parse::<u32>() {
            Ok(number) => (number, stem.to_string()),
            Err(_) => (u32::MAX, stem.to_string()),
        },
        None => (u32::MAX, stem.to_string()),
    }
}

/// `01-`, `02-`, … Two digits up to 99, then as many as it takes; the width
/// keeps a directory listing in the same order a person reads it.
fn prefix(index: usize) -> String {
    format!("{:02}-", index + 1)
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

fn io(path: &Path, error: std::io::Error) -> StorageError {
    StorageError::Corrupt(format!("{}: {error}", path.display()))
}

fn write_json<T: Serialize>(path: &Path, value: &T) -> Result<(), StorageError> {
    let text = serde_json::to_string_pretty(value)?;
    // A trailing newline: every diff tool and every editor expects one, and
    // without it every change to the last line shows as two.
    std::fs::write(path, format!("{text}\n")).map_err(|e| io(path, e))
}

/// Writes a collection into `root`.
///
/// The folder must be empty or hold a collection Fogo wrote before. Anything
/// else is refused rather than merged into: a folder chosen by mistake is a
/// folder full of somebody's work.
pub fn write_collection(
    conn: &Connection,
    collection_id: &str,
    root: &Path,
) -> Result<FolderReport, StorageError> {
    let collection = collections::get(conn, collection_id)?;

    std::fs::create_dir_all(root).map_err(|e| io(root, e))?;
    ensure_writable(root)?;
    remove_managed(root)?;

    let mut report = FolderReport {
        collection: collection.name.clone(),
        path: root.display().to_string(),
        ..Default::default()
    };

    // The collection's own credential stays in the vault. Only the shape of
    // its authorization travels, so a colleague sees "Bearer {{token}}" and
    // supplies their own.
    // The collection's own variables, which are what make one shared
    // environment enough. Read straight from the row, so secret values are the
    // blanks the database holds and not the vault's contents.
    let variables = environments::collection_variables(conn, collection_id)
        .map(|layer| layer.variables.iter().map(file_variable).collect())
        .unwrap_or_default();

    write_json(
        &root.join(COLLECTION_FILE),
        &FileCollection {
            format: MARKER.into(),
            version: FORMAT_VERSION,
            name: collection.name.clone(),
            description: collection.description.clone(),
            auth: collection.auth.without_secrets(),
            variables,
        },
    )?;

    let all_folders = folders::list_for_collection(conn, collection_id)?;
    let all_requests = requests::list_for_collection(conn, collection_id)?;

    // Where each folder ends up, filled parent-first so a child always finds
    // its parent's directory already made.
    let mut paths: HashMap<String, PathBuf> = HashMap::new();
    write_level(root, None, &all_folders, &all_requests, &mut paths, &mut report, 0)?;

    for environment in environments::list(conn, &collection.workspace_id)? {
        let directory = root.join(ENVIRONMENTS_DIR);
        std::fs::create_dir_all(&directory).map_err(|e| io(&directory, e))?;

        write_json(
            &directory.join(format!("{}.json", slug(&environment.name))),
            &FileEnvironment {
                name: environment.name.clone(),
                variables: environment.variables.iter().map(file_variable).collect(),
            },
        )?;
        report.environments += 1;
    }

    Ok(report)
}

#[allow(clippy::too_many_arguments)]
fn write_level(
    directory: &Path,
    parent: Option<&str>,
    all_folders: &[Folder],
    all_requests: &[SavedRequest],
    paths: &mut HashMap<String, PathBuf>,
    report: &mut FolderReport,
    depth: usize,
) -> Result<(), StorageError> {
    // A malformed tree could nest without end; the filesystem would give up
    // first, with a far less useful message.
    if depth > 20 {
        report.warnings.push("Folders nested more than 20 deep were skipped.".into());
        return Ok(());
    }

    let mut here: Vec<Entry> = Vec::new();

    for request in all_requests
        .iter()
        .filter(|r| r.folder_id.as_deref() == parent)
    {
        here.push(Entry::Request(request));
    }
    for folder in all_folders
        .iter()
        .filter(|f| f.parent_folder_id.as_deref() == parent)
    {
        here.push(Entry::Folder(folder));
    }

    // Requests before subfolders at each level, which is the order the sidebar
    // shows and the order a run follows.
    here.sort_by_key(|entry| match entry {
        Entry::Request(request) => (0, request.sort_order),
        Entry::Folder(folder) => (1, folder.sort_order),
    });

    for (index, entry) in here.iter().enumerate() {
        match entry {
            Entry::Request(request) => {
                let name = format!("{}{}.json", prefix(index), slug(&request.name));
                // The listing already carries the payload, and it carries the
                // auth config as SQLite holds it — with literal credentials
                // already blank, because those live in the vault. Calling
                // `without_secrets` anyway costs nothing and states the rule
                // where a reader will look for it.
                write_json(
                    &directory.join(name),
                    &FileRequest {
                        name: request.name.clone(),
                        method: request.method.clone(),
                        url: request.url.clone(),
                        params: request.params.clone(),
                        headers: request.headers.clone(),
                        body: request.body.clone(),
                        settings: request.settings.clone(),
                        auth: request.auth.without_secrets(),
                        tests: request.tests.clone(),
                    },
                )?;
                report.requests += 1;
            }
            Entry::Folder(folder) => {
                let child = directory.join(format!("{}{}", prefix(index), slug(&folder.name)));
                std::fs::create_dir_all(&child).map_err(|e| io(&child, e))?;
                write_json(&child.join(FOLDER_FILE), &FileFolder { name: folder.name.clone() })?;
                paths.insert(folder.id.clone(), child.clone());
                report.folders += 1;

                write_level(
                    &child,
                    Some(&folder.id),
                    all_folders,
                    all_requests,
                    paths,
                    report,
                    depth + 1,
                )?;
            }
        }
    }

    Ok(())
}

enum Entry<'a> {
    Request(&'a SavedRequest),
    Folder(&'a Folder),
}

/// Refuses a folder that holds something other than a Fogo collection.
fn ensure_writable(root: &Path) -> Result<(), StorageError> {
    // Either name means this folder is ours already, so a checkout made before
    // the rename is not mistaken for somebody else's directory.
    if root.join(COLLECTION_FILE).is_file() || root.join(LEGACY_COLLECTION_FILE).is_file() {
        return Ok(());
    }

    let mut entries = std::fs::read_dir(root).map_err(|e| io(root, e))?;
    let occupied = entries.any(|entry| {
        entry
            .map(|entry| !entry.file_name().to_string_lossy().starts_with('.'))
            .unwrap_or(false)
    });

    if occupied {
        return Err(StorageError::InvalidRelation(format!(
            "{} already holds something that is not a Fogo collection. Choose an empty folder.",
            root.display()
        )));
    }
    Ok(())
}

/// Removes what a previous write put here, and nothing else.
///
/// Recognised by shape rather than by a manifest: a `NN-name.json` file, a
/// directory holding a `folder.json`, and `environments/`. A README, a
/// `.gitignore` or anything else a person added is left where it is — the
/// alternative is a tool that eats work it did not create.
fn remove_managed(root: &Path) -> Result<(), StorageError> {
    let Ok(entries) = std::fs::read_dir(root) else {
        return Ok(());
    };

    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();

        if path.is_dir() {
            if name == ENVIRONMENTS_DIR || path.join(FOLDER_FILE).is_file() {
                std::fs::remove_dir_all(&path).map_err(|e| io(&path, e))?;
            }
            continue;
        }

        // The old manifest counts as ours, so rewriting a folder from before
        // the rename clears it instead of leaving two manifests side by side,
        // each claiming to describe the collection.
        let managed = name == COLLECTION_FILE
            || name == LEGACY_COLLECTION_FILE
            || (name.ends_with(".json") && order_of(&name).0 != u32::MAX);
        if managed {
            std::fs::remove_file(&path).map_err(|e| io(&path, e))?;
        }
    }

    Ok(())
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

fn read_json<T: for<'de> Deserialize<'de>>(path: &Path) -> Result<T, StorageError> {
    // Read as bytes and decoded explicitly: a file written on another machine
    // may carry a byte order mark, and serde refuses one.
    let bytes = std::fs::read(path).map_err(|e| io(path, e))?;
    let text = String::from_utf8_lossy(&bytes);
    let text = text.strip_prefix('\u{feff}').unwrap_or(&text);

    serde_json::from_str(text).map_err(|e| {
        StorageError::Corrupt(format!("{}: {e}", path.display()))
    })
}

/// Reads a collection folder into the workspace, as a new collection.
///
/// Always a new one: merging into an existing collection needs an identity
/// this format deliberately does not carry, and guessing at it would silently
/// overwrite somebody's work.
pub fn read_collection(
    conn: &Connection,
    store: &SecretStore,
    root: &Path,
    workspace_id: &str,
) -> Result<FolderReport, StorageError> {
    // The current name first, then the one used before the rename, so a
    // repository cloned last month still opens.
    let manifest_path = [COLLECTION_FILE, LEGACY_COLLECTION_FILE]
        .iter()
        .map(|name| root.join(name))
        .find(|path| path.is_file())
        .ok_or_else(|| {
            StorageError::InvalidRelation(format!(
                "{} is not a Fogo collection — it has no {COLLECTION_FILE}.",
                root.display()
            ))
        })?;

    // Read loosely first, because telling a folder manifest from a single-file
    // export needs the shape and not just the marker: the first build gave
    // both the same one, and a single-file export dropped in here would
    // otherwise be read as a folder with no requests in it.
    let raw: serde_json::Value = read_json(&manifest_path)?;
    let format = raw.get("format").and_then(|v| v.as_str()).unwrap_or_default();

    // A manifest that names itself the way an older build did is still a
    // folder manifest; only the word changed.
    let names_a_folder = format == MARKER || format == RENAMED_MARKERS[0];
    let names_the_shared_marker = format == LEGACY_MARKER || format == RENAMED_MARKERS[1];

    let looks_like_a_folder = names_a_folder
        || (names_the_shared_marker
            && raw.get("collection").is_none()
            && raw.get("name").and_then(|v| v.as_str()).is_some_and(|n| !n.is_empty()));

    if !looks_like_a_folder {
        return Err(StorageError::InvalidRelation(format!(
            "{} was written by something else. A collection folder's {COLLECTION_FILE} names the collection directly; \
             an exported .fogo.json nests it under \"collection\" and is opened with Import instead.",
            manifest_path.display()
        )));
    }

    let manifest: FileCollection = read_json(&manifest_path)?;
    if manifest.version > FORMAT_VERSION {
        return Err(StorageError::InvalidRelation(format!(
            "That collection was written by a newer version of Fogo (format {}). Update Fogo to open it.",
            manifest.version
        )));
    }

    let collection = collections::create(conn, workspace_id, &manifest.name, &manifest.description)?;
    let mut report = FolderReport {
        collection: collection.name.clone(),
        path: root.display().to_string(),
        ..Default::default()
    };

    if manifest.auth.is_active() {
        collections::set_auth(conn, store, &collection.id, &manifest.auth)?;
    }

    // The collection's own variables come back onto the collection, not into
    // the environments list: they are what the requests here resolve against
    // whichever environment the person who cloned this happens to have.
    if !manifest.variables.is_empty() {
        let layer = environments::collection_variables(conn, &collection.id)?;
        let variables = stored_variables(&manifest.variables);
        environments::set_variables(conn, store, &layer.id, &variables)?;
    }

    read_level(conn, store, root, &collection.id, None, &mut report, 0)?;

    let environments_dir = root.join(ENVIRONMENTS_DIR);
    if environments_dir.is_dir() {
        for path in sorted_json_files(&environments_dir) {
            match read_json::<FileEnvironment>(&path) {
                Ok(file) => {
                    let environment = environments::create(conn, workspace_id, &file.name)?;
                    let variables = stored_variables(&file.variables);
                    environments::set_variables(conn, store, &environment.id, &variables)?;
                    report.environments += 1;
                }
                Err(e) => report
                    .warnings
                    .push(format!("{} was skipped: {}", path.display(), e.detail())),
            }
        }
    }

    Ok(report)
}

fn read_level(
    conn: &Connection,
    store: &SecretStore,
    directory: &Path,
    collection_id: &str,
    parent: Option<&str>,
    report: &mut FolderReport,
    depth: usize,
) -> Result<(), StorageError> {
    if depth > 20 {
        report.warnings.push("Folders nested more than 20 deep were skipped.".into());
        return Ok(());
    }

    let Ok(entries) = std::fs::read_dir(directory) else {
        return Ok(());
    };

    // The filename prefix is the order, so the listing is sorted by it before
    // anything is created — a directory listing is not ordered on its own.
    let mut here: Vec<(u32, String, PathBuf, bool)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();

        if path.is_dir() {
            if name == ENVIRONMENTS_DIR || !path.join(FOLDER_FILE).is_file() {
                continue;
            }
            let (order, stem) = order_of(&name);
            here.push((order, stem, path, true));
        // The manifest under either name is not a request. Without the second
        // check, reading a folder from before the rename tried to parse its
        // own manifest as a request and reported a warning for it.
        } else if name.ends_with(".json")
            && name != COLLECTION_FILE
            && name != LEGACY_COLLECTION_FILE
            && name != FOLDER_FILE
        {
            let (order, stem) = order_of(&name);
            here.push((order, stem, path, false));
        }
    }
    here.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(&b.1)));

    for (_, _, path, is_folder) in here {
        if is_folder {
            let file: FileFolder = match read_json(&path.join(FOLDER_FILE)) {
                Ok(file) => file,
                Err(e) => {
                    report
                        .warnings
                        .push(format!("{} was skipped: {}", path.display(), e.detail()));
                    continue;
                }
            };

            let created = folders::create_raw(
                conn,
                collection_id,
                parent,
                &file.name,
                report.folders as i64,
            )?;
            report.folders += 1;

            read_level(conn, store, &path, collection_id, Some(&created.id), report, depth + 1)?;
        } else {
            match read_json::<FileRequest>(&path) {
                Ok(file) => {
                    requests::create(
                        conn,
                        store,
                        &RequestInput {
                            collection_id: collection_id.to_string(),
                            folder_id: parent.map(str::to_string),
                            name: file.name,
                            method: file.method,
                            url: file.url,
                            params: file.params,
                            headers: file.headers,
                            body: file.body,
                            settings: file.settings,
                            auth: file.auth,
                            tests: file.tests,
                        },
                    )?;
                    report.requests += 1;
                }
                Err(e) => report
                    .warnings
                    .push(format!("{} was skipped: {}", path.display(), e.detail())),
            }
        }
    }

    Ok(())
}

fn sorted_json_files(directory: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(directory) else {
        return Vec::new();
    };
    let mut files: Vec<PathBuf> = entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.is_file() && path.extension().is_some_and(|e| e == "json"))
        .collect();
    files.sort();
    files
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_becomes_a_filename() {
        assert_eq!(slug("Create User"), "create-user");
        assert_eq!(slug("List  users!!"), "list-users");
        assert_eq!(slug("GET /pedido/{{id}}"), "get-pedido-id");
    }

    #[test]
    fn a_name_can_never_escape_the_folder() {
        // The one thing standing between a collection called `../../etc` and a
        // write outside the folder the user chose.
        for name in ["../../etc", "..", "a/b", "a\\b", "C:\\windows"] {
            let slug = slug(name);
            assert!(!slug.contains('/'), "{name} -> {slug}");
            assert!(!slug.contains('\\'), "{name} -> {slug}");
            assert!(!slug.contains(".."), "{name} -> {slug}");
        }
    }

    #[test]
    fn a_name_windows_refuses_is_changed() {
        assert_eq!(slug("CON"), "con-");
        assert_eq!(slug("nul"), "nul-");
        assert_eq!(slug("console"), "console", "only the exact names are reserved");
    }

    #[test]
    fn a_name_with_nothing_usable_in_it_still_gets_one() {
        assert_eq!(slug("   "), "untitled");
        assert_eq!(slug("###"), "untitled");
        assert_eq!(slug(""), "untitled");
    }

    #[test]
    fn a_very_long_name_is_capped() {
        let slug = slug(&"a".repeat(400));
        assert!(slug.len() <= 60);
    }

    #[test]
    fn accented_names_still_produce_something_readable() {
        // Non-ASCII is dropped rather than transliterated: a filename that
        // differs by filesystem is worse than one that is a little terser.
        assert_eq!(slug("Pedido Equivalência"), "pedido-equival-ncia");
    }

    #[test]
    fn the_prefix_orders_a_directory_listing() {
        assert_eq!(prefix(0), "01-");
        assert_eq!(prefix(9), "10-");
        assert_eq!(prefix(99), "100-");
    }

    #[test]
    fn the_order_is_read_back_from_the_filename() {
        assert_eq!(order_of("01-ping.json").0, 1);
        assert_eq!(order_of("12-create-user.json").0, 12);
        assert_eq!(order_of("02-users").0, 2);
    }

    #[test]
    fn a_file_without_a_prefix_sorts_last_rather_than_being_dropped() {
        // Someone will add `notes.json` by hand; it must not vanish and must
        // not claim to be first.
        assert_eq!(order_of("notes.json").0, u32::MAX);
        assert_eq!(order_of("hello.json").1, "hello");
    }
}
