//! OAuth 2.0.
//!
//! Everything here happens in Rust. The webview describes *how* to get a token
//! — the endpoint, the client id, the grant — and never sees the token itself:
//! it is fetched, cached and turned into an `Authorization` header entirely on
//! this side, exactly like a credential read out of the OS vault.
//!
//! Tokens are held in memory for the life of the process and are never written
//! to SQLite. A token is a credential with an expiry; persisting it would put a
//! bearer credential in a file the vault exists to keep it out of, and buy
//! very little, since it usually expires within the hour anyway.
//!
//! The building of each request and the reading of each response are pure
//! functions, so the awkward parts — which fields a grant needs, where the
//! client secret goes, when a token counts as expired — are tested without a
//! network.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Mutex;

/// How a token is obtained.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum Grant {
    /// Machine to machine: the client id and secret are the whole credential.
    #[default]
    ClientCredentials,
    /// A username and password exchanged for a token. Deprecated by the spec,
    /// still what a great many internal APIs offer.
    Password,
    /// The browser redirect flow. The token cannot be fetched implicitly at
    /// send time, because it needs a person; the UI asks for it explicitly.
    AuthorizationCode,
}

/// Where the client credentials go on the token request.
///
/// RFC 6749 §2.3.1 requires a server to accept HTTP Basic and *permits* it to
/// accept the body form. Real servers disagree about which, so this is a
/// choice rather than a guess.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ClientAuth {
    #[default]
    Body,
    Basic,
}

#[derive(Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OAuth2Config {
    #[serde(default)]
    pub grant: Grant,
    #[serde(default)]
    pub token_url: String,
    /// Where the browser is sent for the authorization code grant.
    #[serde(default)]
    pub auth_url: String,
    #[serde(default)]
    pub client_id: String,
    /// Blank in storage — the real value lives in the OS vault.
    #[serde(default)]
    pub client_secret: String,
    #[serde(default)]
    pub scope: String,
    /// Some providers (Auth0 among them) require this to issue a usable token.
    #[serde(default)]
    pub audience: String,
    #[serde(default)]
    pub client_auth: ClientAuth,
    #[serde(default)]
    pub redirect_uri: String,
    /// PKCE, on by default: it costs nothing and a public client without it is
    /// vulnerable to code interception.
    #[serde(default = "default_true")]
    pub pkce: bool,
    /// What precedes the token in the header. Empty means "whatever the server
    /// called it", which is `Bearer` almost everywhere.
    #[serde(default)]
    pub header_prefix: String,
}

fn default_true() -> bool {
    true
}

/// Written by hand because the derived form would print the client secret, and
/// `AuthConfig` — which contains this — derives `Debug`.
impl std::fmt::Debug for OAuth2Config {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("OAuth2Config")
            .field("grant", &self.grant)
            .field("token_url", &self.token_url)
            .field("client_id", &self.client_id)
            .field("client_secret", &redacted(&self.client_secret))
            .field("scope", &self.scope)
            .finish_non_exhaustive()
    }
}

fn redacted(value: &str) -> &'static str {
    if value.is_empty() {
        "<empty>"
    } else {
        "<redacted>"
    }
}

impl OAuth2Config {
    /// A stable name for this configuration, for the token cache.
    ///
    /// Hashed rather than concatenated so the map's keys cannot themselves
    /// become a place a client secret is readable.
    pub fn cache_key(&self, username: &str) -> String {
        use sha2::{Digest, Sha256};
        let mut hasher = Sha256::new();
        for part in [
            format!("{:?}", self.grant),
            self.token_url.clone(),
            self.client_id.clone(),
            self.client_secret.clone(),
            self.scope.clone(),
            self.audience.clone(),
            username.to_string(),
        ] {
            hasher.update(part.as_bytes());
            hasher.update([0]);
        }
        hasher.finalize().iter().map(|b| format!("{b:02x}")).collect()
    }
}

/// A token exactly as the server issued it.
#[derive(Clone, PartialEq)]
pub struct Token {
    pub access_token: String,
    pub token_type: String,
    pub refresh_token: Option<String>,
    /// Epoch milliseconds, or `None` when the server named no lifetime.
    pub expires_at: Option<i64>,
}

impl std::fmt::Debug for Token {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Token")
            .field("access_token", &redacted(&self.access_token))
            .field("token_type", &self.token_type)
            .field("refresh_token", &self.refresh_token.as_deref().map(redacted))
            .field("expires_at", &self.expires_at)
            .finish()
    }
}

/// How long before the stated expiry a token is treated as spent.
///
/// A token that expires while the request is in flight fails with a 401 that
/// looks like a configuration mistake. Giving up on it slightly early costs one
/// extra token call and removes that entire class of confusing failure.
pub const EXPIRY_SKEW_MS: i64 = 30_000;

impl Token {
    pub fn is_usable(&self, now_ms: i64) -> bool {
        match self.expires_at {
            None => true,
            Some(at) => now_ms + EXPIRY_SKEW_MS < at,
        }
    }
}

/// One request to the token endpoint, described rather than performed.
#[derive(Debug, Clone, PartialEq)]
pub struct TokenRequest {
    pub url: String,
    pub form: Vec<(String, String)>,
    /// Set when the client credentials belong in an HTTP Basic header.
    pub basic: Option<(String, String)>,
}

fn base_request(config: &OAuth2Config) -> Result<TokenRequest, String> {
    let url = config.token_url.trim();
    if url.is_empty() {
        return Err("No token URL is set for this OAuth 2.0 configuration.".into());
    }
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err("The OAuth 2.0 token URL must start with http:// or https://.".into());
    }

    Ok(TokenRequest {
        url: url.to_string(),
        form: Vec::new(),
        basic: None,
    })
}

/// Adds the client credentials where this configuration says they go.
fn with_client(mut request: TokenRequest, config: &OAuth2Config) -> TokenRequest {
    let id = config.client_id.trim();
    let secret = config.client_secret.trim();

    match config.client_auth {
        ClientAuth::Basic => {
            request.basic = Some((id.to_string(), secret.to_string()));
        }
        ClientAuth::Body => {
            if !id.is_empty() {
                request.form.push(("client_id".into(), id.to_string()));
            }
            // A public client has no secret at all; sending an empty one makes
            // some servers reject the request outright.
            if !secret.is_empty() {
                request.form.push(("client_secret".into(), secret.to_string()));
            }
        }
    }
    request
}

fn with_optional(request: &mut TokenRequest, name: &str, value: &str) {
    let value = value.trim();
    if !value.is_empty() {
        request.form.push((name.into(), value.to_string()));
    }
}

/// The request that obtains a token without a browser.
///
/// `username` and `password` are the top-level Authorization fields, used only
/// by the password grant.
pub fn token_request(
    config: &OAuth2Config,
    username: &str,
    password: &str,
) -> Result<TokenRequest, String> {
    let mut request = base_request(config)?;

    match config.grant {
        Grant::ClientCredentials => {
            request.form.push(("grant_type".into(), "client_credentials".into()));
            if config.client_id.trim().is_empty() {
                return Err("The client credentials grant needs a client id.".into());
            }
        }
        Grant::Password => {
            request.form.push(("grant_type".into(), "password".into()));
            if username.trim().is_empty() {
                return Err("The password grant needs a username.".into());
            }
            request.form.push(("username".into(), username.to_string()));
            request.form.push(("password".into(), password.to_string()));
        }
        Grant::AuthorizationCode => {
            return Err(
                "The authorization code grant needs a browser. Use Get New Access Token.".into(),
            )
        }
    }

    with_optional(&mut request, "scope", &config.scope);
    with_optional(&mut request, "audience", &config.audience);
    Ok(with_client(request, config))
}

/// The request that trades a refresh token for a new access token.
pub fn refresh_request(config: &OAuth2Config, refresh_token: &str) -> Result<TokenRequest, String> {
    let mut request = base_request(config)?;
    request.form.push(("grant_type".into(), "refresh_token".into()));
    request.form.push(("refresh_token".into(), refresh_token.to_string()));
    with_optional(&mut request, "scope", &config.scope);
    Ok(with_client(request, config))
}

/// The request that exchanges an authorization code for a token.
pub fn code_request(
    config: &OAuth2Config,
    code: &str,
    verifier: Option<&str>,
    redirect_uri: &str,
) -> Result<TokenRequest, String> {
    let mut request = base_request(config)?;
    request.form.push(("grant_type".into(), "authorization_code".into()));
    request.form.push(("code".into(), code.to_string()));
    request.form.push(("redirect_uri".into(), redirect_uri.to_string()));
    if let Some(verifier) = verifier {
        request.form.push(("code_verifier".into(), verifier.to_string()));
    }
    Ok(with_client(request, config))
}

/// Reads what the token endpoint answered.
///
/// An OAuth error response is a `400` with a JSON body naming the problem, so
/// the body is worth reading either way — `invalid_client` is far more useful
/// to a reader than "400 Bad Request".
pub fn parse_token(body: &str, now_ms: i64) -> Result<Token, String> {
    let value: serde_json::Value = serde_json::from_str(body)
        .map_err(|_| "The token endpoint did not return JSON.".to_string())?;

    if let Some(error) = value.get("error").and_then(|e| e.as_str()) {
        let detail = value
            .get("error_description")
            .and_then(|d| d.as_str())
            .unwrap_or_default();
        return Err(if detail.is_empty() {
            format!("The token endpoint refused the request: {error}.")
        } else {
            format!("The token endpoint refused the request: {error} — {detail}")
        });
    }

    let access_token = value
        .get("access_token")
        .and_then(|t| t.as_str())
        .unwrap_or_default()
        .to_string();
    if access_token.is_empty() {
        return Err("The token endpoint returned no access token.".into());
    }

    // `expires_in` is specified as a number and sent as a string by enough
    // servers that both have to be read.
    let expires_in = value.get("expires_in").and_then(|v| match v {
        serde_json::Value::Number(n) => n.as_i64(),
        serde_json::Value::String(s) => s.parse::<i64>().ok(),
        _ => None,
    });

    Ok(Token {
        access_token,
        token_type: value
            .get("token_type")
            .and_then(|t| t.as_str())
            .unwrap_or("Bearer")
            .to_string(),
        refresh_token: value
            .get("refresh_token")
            .and_then(|t| t.as_str())
            .filter(|t| !t.is_empty())
            .map(|t| t.to_string()),
        expires_at: expires_in.map(|seconds| now_ms + seconds * 1000),
    })
}

/// The `Authorization` header value for a token.
pub fn authorization_value(config: &OAuth2Config, token: &Token) -> String {
    let prefix = if !config.header_prefix.trim().is_empty() {
        config.header_prefix.trim().to_string()
    } else {
        // `bearer` and `BEARER` are both seen; the header is conventionally
        // capitalised, and a few servers are strict about it.
        match token.token_type.to_ascii_lowercase().as_str() {
            "" | "bearer" => "Bearer".to_string(),
            other => {
                let mut chars = other.chars();
                match chars.next() {
                    Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
                    None => "Bearer".to_string(),
                }
            }
        }
    };

    format!("{prefix} {}", token.access_token)
}

// ---------------------------------------------------------------------------
// The cache
// ---------------------------------------------------------------------------

/// Tokens obtained during this run.
///
/// Nothing here reaches disk. A poisoned lock loses the cache rather than
/// taking a request down with it: the worst outcome is one extra token call.
#[derive(Default)]
pub struct TokenStore {
    tokens: Mutex<HashMap<String, Token>>,
}

impl TokenStore {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn get(&self, key: &str) -> Option<Token> {
        self.tokens.lock().ok()?.get(key).cloned()
    }

    pub fn put(&self, key: &str, token: Token) {
        if let Ok(mut tokens) = self.tokens.lock() {
            tokens.insert(key.to_string(), token);
        }
    }

    pub fn forget(&self, key: &str) {
        if let Ok(mut tokens) = self.tokens.lock() {
            tokens.remove(key);
        }
    }

    /// Drops every token. Used when the user asks to sign out of everything.
    pub fn clear(&self) {
        if let Ok(mut tokens) = self.tokens.lock() {
            tokens.clear();
        }
    }

    pub fn len(&self) -> usize {
        self.tokens.lock().map(|t| t.len()).unwrap_or(0)
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

/// Performs one token request.
///
/// Separate from the store so the store stays a plain cache and this stays the
/// only place that touches the network.
pub async fn fetch(client: &reqwest::Client, request: &TokenRequest) -> Result<Token, String> {
    let mut builder = client.post(&request.url).form(&request.form);
    if let Some((id, secret)) = &request.basic {
        builder = builder.basic_auth(id, Some(secret));
    }

    let response = builder
        .send()
        .await
        // The error chain can carry the URL, which for a token endpoint is not
        // itself secret — but the form body never appears in it either way.
        .map_err(|e| format!("The token endpoint could not be reached: {}", short(&e)))?;

    let status = response.status();
    let body = response
        .text()
        .await
        .map_err(|_| "The token endpoint's answer could not be read.".to_string())?;

    match parse_token(&body, crate::storage::models::now_millis()) {
        Ok(token) => Ok(token),
        // A non-JSON body on a failing status is far better reported by the
        // status than by "did not return JSON".
        Err(message) if !status.is_success() => Err(format!(
            "The token endpoint answered {}. {message}",
            status.as_u16()
        )),
        Err(message) => Err(message),
    }
}

/// Fills in the token an OAuth 2.0 config needs, fetching one if necessary.
///
/// Returns a copy of the config with `token` set, which is the shape the rest
/// of the send path understands. A cached token is used when it is still good;
/// an expired one is refreshed if the server issued a refresh token, and
/// fetched afresh otherwise.
///
/// Anything other than OAuth 2.0 is handed straight back — this is on the path
/// of every request, so it has to be cheap when it has nothing to do.
pub async fn resolve(
    client: &reqwest::Client,
    store: &TokenStore,
    auth: &crate::auth::AuthConfig,
    variables: &crate::variables::VariableSet,
) -> Result<crate::auth::AuthConfig, String> {
    if auth.auth_type != crate::auth::AuthType::OAuth2 {
        return Ok(auth.clone());
    }

    // `{{clientId}}` and friends have to work here as everywhere else. An
    // unresolved one is refused rather than sent literally to the token
    // endpoint, which would answer with a confusing `invalid_client`.
    let mut missing: Vec<String> = Vec::new();
    let mut text = |input: &str| -> String {
        let result = crate::variables::resolve(input, variables);
        for name in result.unresolved {
            if !missing.contains(&name) {
                missing.push(name);
            }
        }
        result.text
    };

    let config = OAuth2Config {
        grant: auth.oauth2.grant,
        token_url: text(&auth.oauth2.token_url),
        auth_url: text(&auth.oauth2.auth_url),
        client_id: text(&auth.oauth2.client_id),
        client_secret: text(&auth.oauth2.client_secret),
        scope: text(&auth.oauth2.scope),
        audience: text(&auth.oauth2.audience),
        client_auth: auth.oauth2.client_auth,
        redirect_uri: text(&auth.oauth2.redirect_uri),
        pkce: auth.oauth2.pkce,
        header_prefix: text(&auth.oauth2.header_prefix),
    };
    let username = text(&auth.username);
    let password = text(&auth.password);

    if !missing.is_empty() {
        return Err(format!(
            "The OAuth 2.0 settings use variables that are not defined: {}",
            missing.join(", ")
        ));
    }

    let key = config.cache_key(&username);
    let now = crate::storage::models::now_millis();

    let cached = store.get(&key);
    if let Some(token) = &cached {
        if token.is_usable(now) {
            return Ok(with_token(auth, &config, &token.access_token));
        }
    }

    // Expired, but the server gave us the means to renew it without the user.
    if let Some(refresh) = cached.as_ref().and_then(|t| t.refresh_token.clone()) {
        if let Ok(request) = refresh_request(&config, &refresh) {
            match fetch(client, &request).await {
                Ok(mut token) => {
                    // A server that omits a new refresh token means "keep the
                    // one you have"; dropping it would force a fresh sign-in.
                    if token.refresh_token.is_none() {
                        token.refresh_token = Some(refresh);
                    }
                    let value = token.access_token.clone();
                    store.put(&key, token);
                    return Ok(with_token(auth, &config, &value));
                }
                Err(e) => {
                    crate::log_warn!("oauth", "refresh failed, asking for a new token: {e}");
                    store.forget(&key);
                }
            }
        }
    }

    // The browser flow cannot be started from here: it needs a person.
    if config.grant == Grant::AuthorizationCode {
        return Err(
            "No access token yet. Use Get New Access Token to sign in, then send the request."
                .into(),
        );
    }

    let request = token_request(&config, &username, &password)?;
    let token = fetch(client, &request).await?;
    let value = token.access_token.clone();
    store.put(&key, token);

    Ok(with_token(auth, &config, &value))
}

/// The cache key for a config, so a stale token can be dropped after a 401.
pub fn key_for(
    auth: &crate::auth::AuthConfig,
    variables: &crate::variables::VariableSet,
) -> Option<String> {
    if auth.auth_type != crate::auth::AuthType::OAuth2 {
        return None;
    }
    let text = |input: &str| crate::variables::resolve(input, variables).text;

    let config = OAuth2Config {
        grant: auth.oauth2.grant,
        token_url: text(&auth.oauth2.token_url),
        client_id: text(&auth.oauth2.client_id),
        client_secret: text(&auth.oauth2.client_secret),
        scope: text(&auth.oauth2.scope),
        audience: text(&auth.oauth2.audience),
        ..Default::default()
    };
    Some(config.cache_key(&text(&auth.username)))
}

fn with_token(
    auth: &crate::auth::AuthConfig,
    config: &OAuth2Config,
    access_token: &str,
) -> crate::auth::AuthConfig {
    let mut resolved = auth.clone();
    resolved.token = access_token.to_string();
    resolved.oauth2 = config.clone();
    resolved
}

fn short(error: &reqwest::Error) -> String {
    if error.is_timeout() {
        "timed out".into()
    } else if error.is_connect() {
        "could not connect".into()
    } else {
        "the request failed".into()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config() -> OAuth2Config {
        OAuth2Config {
            grant: Grant::ClientCredentials,
            token_url: "https://auth.example.com/oauth/token".into(),
            client_id: "volt".into(),
            client_secret: "s3cret".into(),
            ..Default::default()
        }
    }

    fn field<'a>(request: &'a TokenRequest, name: &str) -> Option<&'a str> {
        request
            .form
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.as_str())
    }

    // -----------------------------------------------------------------------
    // Building the request
    // -----------------------------------------------------------------------

    #[test]
    fn the_client_credentials_grant_sends_what_the_spec_requires() {
        let request = token_request(&config(), "", "").unwrap();

        assert_eq!(request.url, "https://auth.example.com/oauth/token");
        assert_eq!(field(&request, "grant_type"), Some("client_credentials"));
        assert_eq!(field(&request, "client_id"), Some("volt"));
        assert_eq!(field(&request, "client_secret"), Some("s3cret"));
        assert_eq!(request.basic, None);
    }

    #[test]
    fn basic_client_authentication_keeps_the_secret_out_of_the_body() {
        let mut config = config();
        config.client_auth = ClientAuth::Basic;
        let request = token_request(&config, "", "").unwrap();

        assert_eq!(request.basic, Some(("volt".into(), "s3cret".into())));
        assert_eq!(field(&request, "client_secret"), None);
        assert_eq!(field(&request, "client_id"), None);
    }

    #[test]
    fn a_public_client_sends_no_empty_secret() {
        // An empty `client_secret=` is rejected outright by several servers.
        let mut config = config();
        config.client_secret = String::new();
        let request = token_request(&config, "", "").unwrap();

        assert_eq!(field(&request, "client_id"), Some("volt"));
        assert_eq!(field(&request, "client_secret"), None);
    }

    #[test]
    fn the_password_grant_carries_the_credentials() {
        let mut config = config();
        config.grant = Grant::Password;
        let request = token_request(&config, "ana", "hunter2").unwrap();

        assert_eq!(field(&request, "grant_type"), Some("password"));
        assert_eq!(field(&request, "username"), Some("ana"));
        assert_eq!(field(&request, "password"), Some("hunter2"));
    }

    #[test]
    fn the_password_grant_without_a_username_is_refused_before_sending() {
        let mut config = config();
        config.grant = Grant::Password;
        assert!(token_request(&config, "  ", "hunter2").is_err());
    }

    #[test]
    fn scope_and_audience_are_sent_only_when_set() {
        let bare = token_request(&config(), "", "").unwrap();
        assert_eq!(field(&bare, "scope"), None);
        assert_eq!(field(&bare, "audience"), None);

        let mut config = config();
        config.scope = "read:users write:users".into();
        config.audience = "https://api.example.com".into();
        let full = token_request(&config, "", "").unwrap();

        assert_eq!(field(&full, "scope"), Some("read:users write:users"));
        assert_eq!(field(&full, "audience"), Some("https://api.example.com"));
    }

    #[test]
    fn a_missing_token_url_is_refused_with_a_reason() {
        let mut config = config();
        config.token_url = "   ".into();
        assert!(token_request(&config, "", "").unwrap_err().contains("token URL"));
    }

    #[test]
    fn a_token_url_that_is_not_http_is_refused() {
        let mut config = config();
        config.token_url = "file:///etc/passwd".into();
        assert!(token_request(&config, "", "").is_err());
    }

    #[test]
    fn the_authorization_code_grant_cannot_be_fetched_without_a_browser() {
        let mut config = config();
        config.grant = Grant::AuthorizationCode;
        let error = token_request(&config, "", "").unwrap_err();
        assert!(error.contains("Get New Access Token"));
    }

    #[test]
    fn refreshing_sends_the_refresh_token_and_the_client() {
        let request = refresh_request(&config(), "r-123").unwrap();
        assert_eq!(field(&request, "grant_type"), Some("refresh_token"));
        assert_eq!(field(&request, "refresh_token"), Some("r-123"));
        assert_eq!(field(&request, "client_id"), Some("volt"));
    }

    #[test]
    fn exchanging_a_code_sends_the_verifier_when_pkce_is_used() {
        let with = code_request(&config(), "c-1", Some("v-1"), "http://127.0.0.1:9/cb").unwrap();
        assert_eq!(field(&with, "grant_type"), Some("authorization_code"));
        assert_eq!(field(&with, "code"), Some("c-1"));
        assert_eq!(field(&with, "code_verifier"), Some("v-1"));
        assert_eq!(field(&with, "redirect_uri"), Some("http://127.0.0.1:9/cb"));

        let without = code_request(&config(), "c-1", None, "http://127.0.0.1:9/cb").unwrap();
        assert_eq!(field(&without, "code_verifier"), None);
    }

    // -----------------------------------------------------------------------
    // Reading the answer
    // -----------------------------------------------------------------------

    #[test]
    fn reads_a_token_response() {
        let token = parse_token(
            r#"{"access_token":"at-1","token_type":"Bearer","expires_in":3600,"refresh_token":"rt-1"}"#,
            1_000,
        )
        .unwrap();

        assert_eq!(token.access_token, "at-1");
        assert_eq!(token.token_type, "Bearer");
        assert_eq!(token.refresh_token.as_deref(), Some("rt-1"));
        assert_eq!(token.expires_at, Some(1_000 + 3_600_000));
    }

    #[test]
    fn reads_an_expiry_sent_as_a_string() {
        let token = parse_token(r#"{"access_token":"at","expires_in":"60"}"#, 0).unwrap();
        assert_eq!(token.expires_at, Some(60_000));
    }

    #[test]
    fn a_token_with_no_stated_lifetime_never_expires_on_its_own() {
        let token = parse_token(r#"{"access_token":"at"}"#, 0).unwrap();
        assert_eq!(token.expires_at, None);
        assert!(token.is_usable(i64::MAX - 1));
    }

    #[test]
    fn a_token_is_spent_slightly_before_it_actually_expires() {
        let token = parse_token(r#"{"access_token":"at","expires_in":60}"#, 0).unwrap();
        assert!(token.is_usable(0));
        assert!(token.is_usable(60_000 - EXPIRY_SKEW_MS - 1));
        assert!(
            !token.is_usable(60_000 - EXPIRY_SKEW_MS),
            "a token about to expire must be refreshed, not sent"
        );
        assert!(!token.is_usable(120_000));
    }

    #[test]
    fn an_oauth_error_response_is_reported_with_its_reason() {
        let error = parse_token(
            r#"{"error":"invalid_client","error_description":"Client authentication failed"}"#,
            0,
        )
        .unwrap_err();

        assert!(error.contains("invalid_client"));
        assert!(error.contains("Client authentication failed"));
    }

    #[test]
    fn an_answer_without_a_token_is_an_error_rather_than_an_empty_header() {
        assert!(parse_token(r#"{"token_type":"Bearer"}"#, 0).is_err());
        assert!(parse_token(r#"{"access_token":""}"#, 0).is_err());
    }

    #[test]
    fn a_non_json_answer_is_reported_rather_than_parsed_loosely() {
        assert!(parse_token("<html>gateway error</html>", 0).is_err());
    }

    #[test]
    fn an_empty_refresh_token_is_treated_as_absent() {
        let token = parse_token(r#"{"access_token":"at","refresh_token":""}"#, 0).unwrap();
        assert_eq!(token.refresh_token, None);
    }

    // -----------------------------------------------------------------------
    // The header
    // -----------------------------------------------------------------------

    #[test]
    fn the_header_uses_bearer_by_default() {
        let token = parse_token(r#"{"access_token":"at-1"}"#, 0).unwrap();
        assert_eq!(authorization_value(&config(), &token), "Bearer at-1");
    }

    #[test]
    fn a_lowercase_token_type_is_capitalised() {
        let token = parse_token(r#"{"access_token":"at-1","token_type":"bearer"}"#, 0).unwrap();
        assert_eq!(authorization_value(&config(), &token), "Bearer at-1");
    }

    #[test]
    fn an_unusual_token_type_is_honoured() {
        let token = parse_token(r#"{"access_token":"at-1","token_type":"MAC"}"#, 0).unwrap();
        assert_eq!(authorization_value(&config(), &token), "Mac at-1");
    }

    #[test]
    fn an_explicit_prefix_overrides_the_server() {
        let mut config = config();
        config.header_prefix = "Token".into();
        let token = parse_token(r#"{"access_token":"at-1","token_type":"bearer"}"#, 0).unwrap();
        assert_eq!(authorization_value(&config, &token), "Token at-1");
    }

    // -----------------------------------------------------------------------
    // The cache and the secrets
    // -----------------------------------------------------------------------

    #[test]
    fn two_configurations_do_not_share_a_cached_token() {
        let mut other = config();
        other.client_id = "other".into();
        assert_ne!(config().cache_key(""), other.cache_key(""));
    }

    #[test]
    fn the_same_configuration_always_produces_the_same_key() {
        assert_eq!(config().cache_key("ana"), config().cache_key("ana"));
        assert_ne!(config().cache_key("ana"), config().cache_key("bea"));
    }

    #[test]
    fn a_cache_key_does_not_contain_the_secret() {
        let key = config().cache_key("");
        assert!(!key.contains("s3cret"));
        assert!(!key.contains("volt"));
    }

    #[test]
    fn the_store_holds_and_forgets_tokens() {
        let store = TokenStore::new();
        let token = parse_token(r#"{"access_token":"at"}"#, 0).unwrap();

        assert!(store.is_empty());
        store.put("k", token.clone());
        assert_eq!(store.get("k"), Some(token));

        store.forget("k");
        assert_eq!(store.get("k"), None);

        store.put("k", parse_token(r#"{"access_token":"at"}"#, 0).unwrap());
        store.clear();
        assert!(store.is_empty());
    }

    #[test]
    fn debugging_a_config_never_prints_the_secret() {
        // `AuthConfig` derives Debug and contains this, so a single `{:?}`
        // anywhere would otherwise put a client secret in the log file.
        let printed = format!("{:?}", config());
        assert!(!printed.contains("s3cret"));
        assert!(printed.contains("<redacted>"));
    }

    #[test]
    fn debugging_a_token_never_prints_it() {
        let token = parse_token(r#"{"access_token":"at-1","refresh_token":"rt-1"}"#, 0).unwrap();
        let printed = format!("{token:?}");
        assert!(!printed.contains("at-1"));
        assert!(!printed.contains("rt-1"));
    }
}
