//! Authorization.
//!
//! Turns an [`AuthConfig`] into the header or query parameter it implies. Pure
//! functions over already-resolved strings: variable substitution happens
//! before this runs, so `{{token}}` never reaches the wire.

use base64::Engine as _;
use serde::{Deserialize, Serialize};

/// Auth fields whose values are credentials and belong in the OS vault rather
/// than in SQLite. Used when saving and when deleting a request.
pub const SECRET_FIELDS: &[&str] = &["password", "token", "apiKeyValue"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum AuthType {
    #[default]
    None,
    /// Take whatever the parent collection or folder defines.
    Inherit,
    Basic,
    Bearer,
    ApiKey,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ApiKeyLocation {
    #[default]
    Header,
    Query,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AuthConfig {
    #[serde(rename = "type", default)]
    pub auth_type: AuthType,

    #[serde(default)]
    pub username: String,
    /// Empty in storage when the real value lives in the secret vault.
    #[serde(default)]
    pub password: String,

    #[serde(default)]
    pub token: String,

    #[serde(default)]
    pub api_key_name: String,
    #[serde(default)]
    pub api_key_value: String,
    #[serde(default)]
    pub api_key_location: ApiKeyLocation,
}

impl AuthConfig {
    pub fn is_active(&self) -> bool {
        !matches!(self.auth_type, AuthType::None)
    }

    /// Whether a field holds a literal credential worth moving to the vault.
    ///
    /// A value that is only a variable reference (`{{token}}`) is not itself a
    /// secret — the secret is the variable, stored separately.
    pub fn secret_field_values(&self) -> Vec<(&'static str, String)> {
        let mut out = Vec::new();
        let literal = |value: &str| -> bool {
            !value.is_empty() && crate::variables::placeholders(value).is_empty()
        };

        match self.auth_type {
            AuthType::Basic if literal(&self.password) => {
                out.push(("password", self.password.clone()))
            }
            AuthType::Bearer if literal(&self.token) => out.push(("token", self.token.clone())),
            AuthType::ApiKey if literal(&self.api_key_value) => {
                out.push(("apiKeyValue", self.api_key_value.clone()))
            }
            _ => {}
        }
        out
    }

    /// Copy with every literal credential blanked, safe to write to SQLite.
    pub fn without_secrets(&self) -> AuthConfig {
        let mut copy = self.clone();
        for (field, _) in self.secret_field_values() {
            match field {
                "password" => copy.password = String::new(),
                "token" => copy.token = String::new(),
                "apiKeyValue" => copy.api_key_value = String::new(),
                _ => {}
            }
        }
        copy
    }

    pub fn set_secret_field(&mut self, field: &str, value: String) {
        match field {
            "password" => self.password = value,
            "token" => self.token = value,
            "apiKeyValue" => self.api_key_value = value,
            _ => {}
        }
    }
}

/// What applying an auth config produces.
#[derive(Debug, Clone, PartialEq)]
pub enum AuthOutcome {
    /// Nothing to add.
    None,
    Header { name: String, value: String },
    QueryParam { name: String, value: String },
}

/// Builds the header or query parameter for a config whose values are already
/// resolved.
///
/// A config missing the field it needs produces [`AuthOutcome::None`] rather
/// than an empty `Authorization:` header, which servers treat as malformed.
pub fn apply(config: &AuthConfig) -> AuthOutcome {
    match config.auth_type {
        // `Inherit` is resolved by the caller before reaching here; an
        // unresolved one contributes nothing.
        AuthType::None | AuthType::Inherit => AuthOutcome::None,

        AuthType::Basic => {
            if config.username.is_empty() && config.password.is_empty() {
                return AuthOutcome::None;
            }
            let raw = format!("{}:{}", config.username, config.password);
            let encoded = base64::engine::general_purpose::STANDARD.encode(raw);
            AuthOutcome::Header {
                name: "Authorization".into(),
                value: format!("Basic {encoded}"),
            }
        }

        AuthType::Bearer => {
            let token = config.token.trim();
            if token.is_empty() {
                return AuthOutcome::None;
            }
            AuthOutcome::Header {
                name: "Authorization".into(),
                // A token pasted straight from a `Bearer x` header keeps working.
                value: if token.to_ascii_lowercase().starts_with("bearer ") {
                    token.to_string()
                } else {
                    format!("Bearer {token}")
                },
            }
        }

        AuthType::ApiKey => {
            let name = config.api_key_name.trim();
            if name.is_empty() {
                return AuthOutcome::None;
            }
            match config.api_key_location {
                ApiKeyLocation::Header => AuthOutcome::Header {
                    name: name.to_string(),
                    value: config.api_key_value.clone(),
                },
                ApiKeyLocation::Query => AuthOutcome::QueryParam {
                    name: name.to_string(),
                    value: config.api_key_value.clone(),
                },
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn basic(username: &str, password: &str) -> AuthConfig {
        AuthConfig {
            auth_type: AuthType::Basic,
            username: username.into(),
            password: password.into(),
            ..Default::default()
        }
    }

    #[test]
    fn no_auth_adds_nothing() {
        assert_eq!(apply(&AuthConfig::default()), AuthOutcome::None);
    }

    #[test]
    fn basic_auth_encodes_the_credentials() {
        // "volt:s3cret" in base64.
        assert_eq!(
            apply(&basic("volt", "s3cret")),
            AuthOutcome::Header {
                name: "Authorization".into(),
                value: "Basic dm9sdDpzM2NyZXQ=".into(),
            }
        );
    }

    #[test]
    fn basic_auth_handles_non_ascii_and_colons_in_the_password() {
        let outcome = apply(&basic("user", "pa:ss wörd"));
        let AuthOutcome::Header { value, .. } = outcome else {
            panic!("expected a header");
        };
        let encoded = value.strip_prefix("Basic ").unwrap();
        let decoded = base64::engine::general_purpose::STANDARD.decode(encoded).unwrap();
        assert_eq!(String::from_utf8(decoded).unwrap(), "user:pa:ss wörd");
    }

    #[test]
    fn basic_auth_with_nothing_filled_in_adds_nothing() {
        assert_eq!(apply(&basic("", "")), AuthOutcome::None);
    }

    #[test]
    fn bearer_prefixes_the_token() {
        let config = AuthConfig {
            auth_type: AuthType::Bearer,
            token: "abc.def".into(),
            ..Default::default()
        };
        assert_eq!(
            apply(&config),
            AuthOutcome::Header {
                name: "Authorization".into(),
                value: "Bearer abc.def".into(),
            }
        );
    }

    #[test]
    fn bearer_does_not_double_the_prefix() {
        let config = AuthConfig {
            auth_type: AuthType::Bearer,
            token: "Bearer abc.def".into(),
            ..Default::default()
        };
        let AuthOutcome::Header { value, .. } = apply(&config) else {
            panic!("expected a header");
        };
        assert_eq!(value, "Bearer abc.def");
    }

    #[test]
    fn an_empty_bearer_token_adds_nothing() {
        let config = AuthConfig {
            auth_type: AuthType::Bearer,
            token: "   ".into(),
            ..Default::default()
        };
        assert_eq!(apply(&config), AuthOutcome::None);
    }

    #[test]
    fn api_key_can_go_in_a_header() {
        let config = AuthConfig {
            auth_type: AuthType::ApiKey,
            api_key_name: "X-API-Key".into(),
            api_key_value: "k-123".into(),
            api_key_location: ApiKeyLocation::Header,
            ..Default::default()
        };
        assert_eq!(
            apply(&config),
            AuthOutcome::Header {
                name: "X-API-Key".into(),
                value: "k-123".into(),
            }
        );
    }

    #[test]
    fn api_key_can_go_in_the_query_string() {
        let config = AuthConfig {
            auth_type: AuthType::ApiKey,
            api_key_name: "api_key".into(),
            api_key_value: "k-123".into(),
            api_key_location: ApiKeyLocation::Query,
            ..Default::default()
        };
        assert_eq!(
            apply(&config),
            AuthOutcome::QueryParam {
                name: "api_key".into(),
                value: "k-123".into(),
            }
        );
    }

    #[test]
    fn an_api_key_without_a_name_adds_nothing() {
        let config = AuthConfig {
            auth_type: AuthType::ApiKey,
            api_key_value: "k-123".into(),
            ..Default::default()
        };
        assert_eq!(apply(&config), AuthOutcome::None);
    }

    #[test]
    fn literal_credentials_are_recognised_as_secrets() {
        let config = AuthConfig {
            auth_type: AuthType::Bearer,
            token: "literal-token".into(),
            ..Default::default()
        };
        assert_eq!(
            config.secret_field_values(),
            vec![("token", "literal-token".to_string())]
        );
    }

    #[test]
    fn a_variable_reference_is_not_treated_as_a_literal_secret() {
        // The secret is the variable itself, stored once in the environment.
        let config = AuthConfig {
            auth_type: AuthType::Bearer,
            token: "{{token}}".into(),
            ..Default::default()
        };
        assert!(config.secret_field_values().is_empty());
        assert_eq!(config.without_secrets().token, "{{token}}");
    }

    #[test]
    fn stripping_secrets_leaves_the_rest_of_the_config_intact() {
        let config = AuthConfig {
            auth_type: AuthType::Basic,
            username: "volt".into(),
            password: "s3cret".into(),
            ..Default::default()
        };
        let stored = config.without_secrets();
        assert_eq!(stored.username, "volt");
        assert_eq!(stored.password, "", "the password must not reach SQLite");
        assert_eq!(stored.auth_type, AuthType::Basic);
    }
}
