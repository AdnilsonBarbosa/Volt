pub mod auth;
pub mod commands;
pub mod filestore;
pub mod git;
pub mod http;
pub mod license;
pub mod logging;
pub mod oauth;
pub mod paths;
pub mod prepare;
pub mod secrets;
pub mod security;
pub mod storage;
pub mod variables;

use auth::AuthConfig;
use commands::{Secrets, StorageStatus};
use http::engine::Engine;
use http::types::{BodyKind, ErrorInfo, HttpResult, RequestSpec};
use secrets::SecretStore;
use std::sync::Arc;
use storage::Db;
use tauri::State;
use variables::VariableSet;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
pub const CHANNEL: &str = "beta";

pub struct AppState {
    engine: Engine,
    /// OAuth 2.0 tokens obtained during this run. In memory only — a token is
    /// a bearer credential, and this is the one kind Fogo never writes down.
    tokens: oauth::TokenStore,
    /// A separate client for the token endpoint, so an authorization server
    /// never shares cookies or a connection pool with the API under test.
    token_client: reqwest::Client,
}

/// Builds a result that reports a failure without ever having sent anything.
fn refused(spec: &RequestSpec, error: ErrorInfo) -> HttpResult {
    HttpResult {
        request_id: spec.id.clone(),
        status: None,
        status_text: None,
        http_version: None,
        headers: vec![],
        body: String::new(),
        body_bytes: 0,
        truncated: false,
        duration_ms: 0,
        content_type: None,
        final_url: spec.url.clone(),
        error: Some(error),
        // Nothing came back, so there is nothing to view and nothing to name.
        body_kind: BodyKind::Text,
        filename: None,
    }
}

/// What the interface needs to know about network settings it cannot see.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkStatus {
    /// Whether a proxy password is held in the vault. The value itself never
    /// travels back — the form shows a mask and only sends a new one.
    pub has_proxy_password: bool,
}

/// The key the proxy password is filed under. There is only one.
const PROXY_PASSWORD: &str = "proxyPassword";

/// Applies network settings: proxy, client certificate, trust store.
///
/// Rebuilding the HTTP clients is the only way these can take effect, so this
/// does that — and does it atomically, leaving the previous settings in place
/// if the new ones cannot produce a working client.
///
/// The proxy password is treated like every other credential: it goes to the
/// OS vault, and what the caller persists comes back blank.
#[tauri::command]
async fn apply_network_config(
    mut config: http::network::NetworkConfig,
    state: State<'_, AppState>,
    secrets: State<'_, Secrets>,
) -> Result<NetworkStatus, String> {
    let reference = secrets::SecretRef::Network {
        field: PROXY_PASSWORD.into(),
    };

    if config.proxy.password_dirty {
        let result = if config.proxy.password.is_empty() {
            secrets.delete(&reference)
        } else {
            secrets.set(&reference, &config.proxy.password)
        };
        if let Err(e) = result {
            log_warn!("network", "the proxy password could not be stored: {e}");
            return Err("The proxy password could not be saved to the system credential store."
                .to_string());
        }
    } else {
        // The form was showing a mask, not the password. Take the real one.
        config.proxy.password = secrets.get(&reference).ok().flatten().unwrap_or_default();
    }

    state.engine.configure(&config)?;

    let has_proxy_password = !config.proxy.password.is_empty();
    log_info!(
        "network",
        "network settings applied (proxy: {}, client certificate: {}, extra roots: {})",
        if config.proxy.enabled { "on" } else { "off" },
        !config.tls.client_cert_path.trim().is_empty(),
        !config.tls.ca_path.trim().is_empty()
    );

    Ok(NetworkStatus {
        has_proxy_password,
    })
}

/// Every cookie the session is holding. Values are never included.
#[tauri::command]
async fn list_cookies(state: State<'_, AppState>) -> Result<Vec<http::cookies::CookieRecord>, String> {
    Ok(state.engine.cookies.list())
}

/// Throws away cookies — all of them, or one host's.
#[tauri::command]
async fn clear_cookies(host: Option<String>, state: State<'_, AppState>) -> Result<usize, String> {
    match host {
        Some(host) if !host.trim().is_empty() => state.engine.cookies.clear_host(&host),
        _ => state.engine.cookies.clear(),
    }
    Ok(state.engine.cookies.len())
}

/// A value captured from an earlier response, in scope for this send only.
#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeVariable {
    pub name: String,
    pub value: String,
    #[serde(default)]
    pub secret: bool,
}

/// Runs a request through variable resolution, authorization, then the network.
///
/// `environment_id` selects the variables in scope; `auth` comes from the
/// request's Authorization tab; `runtime` carries values captured from earlier
/// responses; `collection_id` says which collection the request belongs to, so
/// an inherited authorization can be found. All of them are optional so a bare
/// request still works exactly as it did before any of this existed.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn execute_request(
    spec: RequestSpec,
    environment_id: Option<String>,
    auth: Option<AuthConfig>,
    runtime: Option<Vec<RuntimeVariable>>,
    collection_id: Option<String>,
    workspace_id: Option<String>,
    state: State<'_, AppState>,
    db: State<'_, Db>,
    secrets: State<'_, Secrets>,
) -> Result<HttpResult, String> {
    let requested = auth.unwrap_or_default();

    // The collection's own authorization, read here rather than in the webview
    // so a token shared by a whole collection never leaves Rust to be sent back.
    // Only loaded when it would actually be used.
    let inherited = match (&collection_id, requested.auth_type) {
        (Some(id), crate::auth::AuthType::Inherit) => {
            let store = secrets.inner().clone();
            let id = id.clone();
            match db
                .call(move |conn| storage::collections::auth_with_secrets(conn, &store, &id))
                .await
            {
                Ok(config) => Some(config),
                Err(e) => {
                    log_warn!("http", "could not load collection auth: {}", e.detail());
                    None
                }
            }
        }
        _ => None,
    };

    let auth_config = crate::auth::effective(requested, inherited);

    // Variables live in the database; secret values come from the OS vault.
    //
    // Four layers, each beating the one before it: globals, the collection's
    // own variables, the selected environment, and then whatever was captured
    // from an earlier response. That is why one active environment is enough —
    // a collection's `baseUrl` belongs to the collection, not to a thing you
    // have to keep switching.
    let mut variables = {
        let store = secrets.inner().clone();
        let workspace = workspace_id.clone();
        let collection = collection_id.clone();
        let environment = environment_id.clone();

        match db
            .call(move |conn| {
                storage::environments::layered_variable_set(
                    conn,
                    &store,
                    workspace.as_deref(),
                    collection.as_deref(),
                    environment.as_deref(),
                )
            })
            .await
        {
            Ok(set) => set,
            Err(e) => {
                log_warn!("http", "could not load variables: {}", e.detail());
                VariableSet::new()
            }
        }
    };

    // Captured values win: a token pulled from the last login should override
    // whatever the environment still holds.
    for variable in runtime.unwrap_or_default() {
        if variable.name.trim().is_empty() {
            continue;
        }
        variables.insert(variable.name.trim(), variable.value, variable.secret);
    }

    // OAuth 2.0 is settled before the request is built: the token exchange is
    // its own HTTP call, and its result is what the Authorization header is
    // made of. Nothing here reaches the webview — the token goes into the
    // header and into the scrub list, and no further.
    let auth_config = match oauth::resolve(
        &state.token_client,
        &state.tokens,
        &auth_config,
        &variables,
    )
    .await
    {
        Ok(config) => config,
        Err(message) => {
            log_warn!("oauth", "could not obtain a token: {message}");
            return Ok(refused(
                &spec,
                ErrorInfo {
                    kind: "oauth".into(),
                    message,
                    hint: Some(
                        "Check the token URL, the client id and the grant on the Authorization tab."
                            .into(),
                    ),
                },
            ));
        }
    };

    let prepared = match prepare::prepare(&spec, &auth_config, &variables) {
        Ok(prepared) => prepared,
        Err(unresolved) => {
            // Nothing is sent: a half-substituted URL would hit the wrong host.
            log_warn!("http", "refused to send: {}", unresolved.message());
            return Ok(refused(
                &spec,
                ErrorInfo {
                    kind: "unresolved_variable".into(),
                    message: unresolved.message(),
                    hint: Some(unresolved.hint()),
                },
            ));
        }
    };

    // The access token is a credential like any other, so it joins the scrub
    // list: an API that echoes the Authorization header back in an error body
    // would otherwise put it on screen in full.
    let mut prepared = prepared;
    if auth_config.auth_type == auth::AuthType::OAuth2 && !auth_config.token.is_empty() {
        prepared.secret_values.push(auth_config.token.clone());
    }

    let mut result = state
        .engine
        .execute_scrubbed(prepared.spec, &prepared.secret_values)
        .await;

    // A token the server no longer accepts is worse than no token: every later
    // send reuses it from the cache and fails the same way. Dropping it means
    // the next attempt fetches a fresh one.
    if result.status == Some(401) {
        if let Some(key) = oauth::key_for(&auth_config, &variables) {
            log_warn!("oauth", "the server rejected the cached token; it was dropped");
            state.tokens.forget(&key);
        }
    }

    // The response can echo a credential back (many APIs do). Scrub before it
    // reaches the window, the log file or the history table.
    if !prepared.secret_values.is_empty() {
        result.final_url = variables::scrub_secrets(&result.final_url, &prepared.secret_values);
    }
    // The result carries the resolved URL; the caller stores the unresolved one.
    result.request_id = spec.id.clone();

    Ok(result)
}

#[tauri::command]
fn cancel_request(request_id: String, state: State<'_, AppState>) -> bool {
    state.engine.cancel(&request_id)
}

/// The bytes of a binary response, base64 encoded for the IPC boundary.
///
/// Base64 is the only way to move bytes through a JSON channel without a
/// lossy text decode. It costs a third more in transit, which is a fair price
/// for the file arriving intact.
#[tauri::command]
fn response_bytes(request_id: String, state: State<'_, AppState>) -> Result<String, String> {
    use base64::Engine as _;

    let bytes = state
        .engine
        .bodies
        .get(&request_id)
        .ok_or_else(|| "That response is no longer available.".to_string())?;

    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}

/// Writes a response body to disk, byte for byte.
///
/// The bytes are taken from the store rather than passed back in from the
/// frontend: a round trip through JavaScript is a chance to change them, and
/// what gets saved has to be exactly what the server sent.
#[tauri::command]
fn save_response(
    request_id: String,
    path: String,
    state: State<'_, AppState>,
) -> Result<u64, String> {
    let bytes = state
        .engine
        .bodies
        .get(&request_id)
        .ok_or_else(|| "That response is no longer available.".to_string())?;

    let size = bytes.len() as u64;
    std::fs::write(&path, &bytes).map_err(|e| match e.kind() {
        std::io::ErrorKind::PermissionDenied => "No permission to write there.".to_string(),
        std::io::ErrorKind::NotFound => "That folder does not exist.".to_string(),
        _ => format!("The file could not be written: {e}"),
    })?;

    log_info!("http", "saved {} bytes to disk", size);
    Ok(size)
}

/// Resolves text for the UI's variable preview.
///
/// Secret values are replaced with a mask before returning, so a preview can
/// never reveal a credential.
#[tauri::command]
async fn preview_variables(
    text: String,
    environment_id: Option<String>,
    runtime: Option<Vec<RuntimeVariable>>,
    collection_id: Option<String>,
    workspace_id: Option<String>,
    db: State<'_, Db>,
    secrets: State<'_, Secrets>,
) -> Result<variables::Resolution, StorageErrorString> {
    // The same layers as a send, in the same order, so a preview cannot
    // disagree with what would actually go out.
    let mut set = {
        let store = secrets.inner().clone();
        db.call(move |conn| {
            storage::environments::layered_variable_set(
                conn,
                &store,
                workspace_id.as_deref(),
                collection_id.as_deref(),
                environment_id.as_deref(),
            )
        })
        .await
        .map_err(|e| StorageErrorString(e.message()))?
    };

    // The same precedence as an actual send, so the preview cannot disagree
    // with what would be sent.
    for variable in runtime.unwrap_or_default() {
        if variable.name.trim().is_empty() {
            continue;
        }
        set.insert(variable.name.trim(), variable.value, variable.secret);
    }

    let mut resolution = variables::resolve(&text, &set);
    resolution.text = variables::scrub_secrets(&resolution.text, &set.secret_values());
    Ok(resolution)
}

/// Thin wrapper so the preview command can fail with a plain message.
pub struct StorageErrorString(String);

impl serde::Serialize for StorageErrorString {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.0)
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub version: &'static str,
    pub channel: &'static str,
    /// Identifies the exact build, for a bug report to be actionable.
    pub build: String,
    pub log_file: Option<String>,
    pub database_file: Option<String>,
    pub secret_store: &'static str,
    pub schema_version: i32,
    pub license: license::LicenseState,
}

#[tauri::command]
fn app_info(db: State<'_, Db>, secrets: State<'_, Secrets>) -> AppInfo {
    AppInfo {
        version: VERSION,
        channel: CHANNEL,
        build: build_id(),
        log_file: logging::log_file_path().map(|p| p.display().to_string()),
        database_file: db.path().map(|p| p.display().to_string()),
        secret_store: secrets.describe(),
        schema_version: storage::migrations::latest_version(),
        license: license::state(),
    }
}

/// A short identifier for this binary.
///
/// Derived from the executable's modification time, which changes with every
/// build without needing a build script or a git dependency.
fn build_id() -> String {
    let stamp = std::env::current_exe()
        .and_then(|path| path.metadata())
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);

    if cfg!(debug_assertions) {
        format!("dev.{stamp}")
    } else {
        format!("{stamp}")
    }
}

/// Opens the database, falling back to memory rather than refusing to start.
///
/// A user whose database is locked or corrupt should still get a working
/// window and a clear explanation — not a process that dies on launch. The
/// existing file is never deleted or recreated to "fix" the problem.
fn open_storage() -> (Db, StorageStatus) {
    // Before anything opens the file: 0.1.0 Beta kept the database in the
    // installation directory, and this moves it out. A no-op on every run but
    // the first after upgrading.
    match paths::migrate_legacy_data() {
        paths::Migration::Moved => {
            log_info!("storage", "moved the database out of the installation directory")
        }
        paths::Migration::Skipped => log_warn!(
            "storage",
            "a database already exists in the data directory; the older one was left in place"
        ),
        paths::Migration::NothingToDo => {}
    }

    let path = match storage::default_path() {
        Some(path) => path,
        None => {
            log_error!("storage", "no writable data directory; running in memory");
            return (
                Db::open_in_memory().expect("in-memory database must open"),
                StorageStatus {
                    warning: Some(
                        "No writable data folder was found. Nothing will be saved this session."
                            .into(),
                    ),
                },
            );
        }
    };

    match Db::open(&path) {
        Ok(db) => (db, StorageStatus { warning: None }),
        Err(err) => {
            log_error!("storage", "cannot open {}: {}", path.display(), err.detail());
            let db = Db::open_in_memory().expect("in-memory database must open");
            (
                db,
                StorageStatus {
                    warning: Some(format!(
                        "{} Your existing file was left untouched; changes made now will not be saved.",
                        err.message()
                    )),
                },
            )
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    log_info!("app", "Fogo {} ({}) starting", VERSION, CHANNEL);

    // A panic anywhere must leave a trace instead of vanishing silently.
    let previous_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        log_error!("panic", "{info}");
        previous_hook(info);
    }));

    let (db, storage_status) = open_storage();
    let secrets: Secrets = Arc::new(SecretStore::open());

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState {
            engine: Engine::new(),
            tokens: oauth::TokenStore::new(),
            token_client: reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(30))
                .user_agent(concat!("Fogo/", env!("CARGO_PKG_VERSION")))
                .build()
                .expect("failed to build the OAuth client"),
        })
        .manage(db)
        .manage(storage_status)
        .manage(secrets)
        .invoke_handler(tauri::generate_handler![
            execute_request,
            cancel_request,
            apply_network_config,
            list_cookies,
            clear_cookies,
            response_bytes,
            save_response,
            preview_variables,
            app_info,
            commands::bootstrap,
            commands::list_workspaces,
            commands::create_workspace,
            commands::rename_workspace,
            commands::delete_workspace,
            commands::load_workspace_tree,
            commands::list_environments,
            commands::create_environment,
            commands::rename_environment,
            commands::delete_environment,
            commands::duplicate_environment,
            commands::set_environment_variables,
            commands::get_globals,
            commands::get_collection_variables,
            commands::capture_to_environment,
            commands::set_collection_environment,
            commands::get_collection_auth,
            commands::set_collection_auth,
            commands::create_collection,
            commands::rename_collection,
            commands::delete_collection,
            commands::duplicate_collection,
            commands::export_collection_folder,
            commands::import_collection_folder,
            commands::set_collection_folder,
            commands::default_collection_folder,
            commands::git_version,
            commands::git_overview,
            commands::git_init,
            commands::git_commit,
            commands::git_diff,
            commands::git_pull,
            commands::git_push,
            commands::git_set_remote,
            commands::git_push_upstream,
            commands::reorder_collections,
            commands::create_folder,
            commands::rename_folder,
            commands::delete_folder,
            commands::duplicate_folder,
            commands::move_folder,
            commands::reorder_folders,
            commands::get_request,
            commands::create_request,
            commands::update_request,
            commands::rename_request,
            commands::delete_request,
            commands::duplicate_request,
            commands::move_request,
            commands::reorder_requests,
            commands::record_history,
            commands::list_history,
            commands::get_history_entry,
            commands::delete_history_entry,
            commands::clear_history,
            commands::count_history,
            commands::set_app_state,
            commands::get_app_state,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Fogo");
}
