//! Turning an editor request into the request that actually goes out.
//!
//! Two steps, in this order:
//!
//! 1. `{{variables}}` are substituted everywhere the user can type.
//! 2. The Authorization tab contributes its header or query parameter.
//!
//! The input is never mutated: the saved request keeps `{{baseUrl}}/users`.
//! If any placeholder has no value, nothing is sent — the caller gets the list
//! of names instead.

use crate::auth::{self, AuthConfig, AuthOutcome};
use crate::http::types::{KeyValue, RequestSpec};
use crate::variables::{self, VariableSet};

#[derive(Debug)]
pub struct Prepared {
    pub spec: RequestSpec,
    /// Resolved values of every secret used, for scrubbing logs and history.
    pub secret_values: Vec<String>,
}

#[derive(Debug)]
pub struct Unresolved {
    pub names: Vec<String>,
}

impl Unresolved {
    pub fn message(&self) -> String {
        match self.names.len() {
            1 => format!("Unresolved variable: {}", self.names[0]),
            _ => format!("Unresolved variables: {}", self.names.join(", ")),
        }
    }

    pub fn hint(&self) -> String {
        "Add the variable to the active environment, or select an environment that defines it."
            .into()
    }
}

/// Collects unresolved names while rewriting each field.
struct Resolver<'a> {
    variables: &'a VariableSet,
    unresolved: Vec<String>,
    used_secrets: Vec<String>,
}

impl<'a> Resolver<'a> {
    fn new(variables: &'a VariableSet) -> Self {
        Resolver {
            variables,
            unresolved: Vec::new(),
            used_secrets: Vec::new(),
        }
    }

    fn text(&mut self, input: &str) -> String {
        let result = variables::resolve(input, self.variables);
        for name in result.unresolved {
            if !self.unresolved.contains(&name) {
                self.unresolved.push(name);
            }
        }
        for name in result.used_secrets {
            if !self.used_secrets.contains(&name) {
                self.used_secrets.push(name);
            }
        }
        result.text
    }

    /// Only enabled rows are resolved; a disabled row is not sent, so an
    /// unresolved placeholder inside it must not block the request.
    fn rows(&mut self, rows: &[KeyValue]) -> Vec<KeyValue> {
        rows.iter()
            .map(|row| {
                if !row.enabled {
                    return row.clone();
                }
                KeyValue {
                    key: self.text(&row.key),
                    // A file row's value is a path, and resolving it is useful:
                    // `{{fixtures}}/avatar.png` should work like anywhere else.
                    value: self.text(&row.value),
                    enabled: row.enabled,
                    kind: row.kind.clone(),
                }
            })
            .collect()
    }
}

/// Resolves a request and applies its authorization.
pub fn prepare(
    spec: &RequestSpec,
    auth_config: &AuthConfig,
    variables: &VariableSet,
) -> Result<Prepared, Unresolved> {
    let mut resolver = Resolver::new(variables);

    let mut prepared = spec.clone();
    prepared.url = resolver.text(&spec.url);
    prepared.headers = resolver.rows(&spec.headers);
    prepared.params = resolver.rows(&spec.params);

    if let Some(raw) = &spec.body.raw {
        prepared.body.raw = Some(resolver.text(raw));
    }
    if let Some(form) = &spec.body.form {
        prepared.body.form = Some(resolver.rows(form));
    }
    // The GraphQL variables are a second body document, so `{{userId}}` has to
    // work there exactly as it does in a JSON body.
    if let Some(variables) = &spec.body.graphql_variables {
        prepared.body.graphql_variables = Some(resolver.text(variables));
    }

    // Authorization values are resolved too, so `Bearer {{token}}` works.
    let resolved_auth = AuthConfig {
        auth_type: auth_config.auth_type,
        username: resolver.text(&auth_config.username),
        password: resolver.text(&auth_config.password),
        token: resolver.text(&auth_config.token),
        api_key_name: resolver.text(&auth_config.api_key_name),
        api_key_value: resolver.text(&auth_config.api_key_value),
        api_key_location: auth_config.api_key_location,
        // Already resolved, and already used: the token exchange happens
        // before a request is prepared. Only the header prefix is read from
        // here now.
        oauth2: auth_config.oauth2.clone(),
    };

    if !resolver.unresolved.is_empty() {
        return Err(Unresolved {
            names: resolver.unresolved,
        });
    }

    // Digest is the one scheme that cannot produce a header from the request
    // alone, so the credentials travel to the engine instead. They go no
    // further: `RequestSpec::digest` is skipped by serde in both directions.
    prepared.digest = match resolved_auth.auth_type {
        auth::AuthType::Digest => Some(crate::http::types::DigestCredentials {
            username: resolved_auth.username.clone(),
            password: resolved_auth.password.clone(),
        }),
        _ => None,
    };

    match auth::apply(&resolved_auth) {
        AuthOutcome::None => {}
        AuthOutcome::Header { name, value } => {
            // An explicit header the user typed wins: they may be constructing
            // an unusual scheme by hand, and two Authorization headers is worse
            // than ignoring the tab.
            let already_set = prepared
                .headers
                .iter()
                .any(|h| h.enabled && h.key.trim().eq_ignore_ascii_case(&name));
            if !already_set {
                prepared.headers.push(KeyValue {
                    key: name,
                    value,
                    enabled: true,
                    kind: None,
                });
            }
        }
        AuthOutcome::QueryParam { name, value } => {
            let already_set = prepared
                .params
                .iter()
                .any(|p| p.enabled && p.key.trim() == name);
            if !already_set {
                prepared.params.push(KeyValue {
                    key: name,
                    value,
                    enabled: true,
                    kind: None,
                });
            }
        }
    }

    // Only the secrets that were actually substituted need scrubbing.
    let secret_values = resolver
        .used_secrets
        .iter()
        .filter_map(|name| variables.get(name))
        .map(|variable| variable.value.clone())
        .filter(|value| !value.is_empty())
        .collect();

    Ok(Prepared {
        spec: prepared,
        secret_values,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::{ApiKeyLocation, AuthType};
    use crate::http::types::{BodySpec, BodyType};

    fn spec(url: &str) -> RequestSpec {
        RequestSpec {
            id: "t".into(),
            method: "GET".into(),
            url: url.into(),
            headers: vec![],
            params: vec![],
            body: BodySpec {
                body_type: BodyType::None,
                raw: None,
                form: None,
                graphql_variables: None,
            },
            timeout_ms: Some(30_000),
            follow_redirects: Some(true),
            digest: None,
        }
    }

    fn kv(key: &str, value: &str, enabled: bool) -> KeyValue {
        KeyValue {
            key: key.into(),
            value: value.into(),
            enabled,
            kind: None,
        }
    }

    fn env(pairs: &[(&str, &str)]) -> VariableSet {
        let mut set = VariableSet::new();
        for (name, value) in pairs {
            set.insert(*name, *value, false);
        }
        set
    }

    fn header_of(prepared: &Prepared, name: &str) -> Option<String> {
        prepared
            .spec
            .headers
            .iter()
            .find(|h| h.key.eq_ignore_ascii_case(name))
            .map(|h| h.value.clone())
    }

    #[test]
    fn resolves_the_url() {
        let vars = env(&[("baseUrl", "https://api.dev")]);
        let prepared = prepare(&spec("{{baseUrl}}/users"), &AuthConfig::default(), &vars).unwrap();
        assert_eq!(prepared.spec.url, "https://api.dev/users");
    }

    #[test]
    fn leaves_the_original_request_untouched() {
        let original = spec("{{baseUrl}}/users");
        let vars = env(&[("baseUrl", "https://api.dev")]);
        prepare(&original, &AuthConfig::default(), &vars).unwrap();
        assert_eq!(original.url, "{{baseUrl}}/users", "the source must not be rewritten");
    }

    #[test]
    fn resolves_headers_params_and_body() {
        let mut request = spec("{{baseUrl}}/users");
        request.headers = vec![kv("X-User", "{{userId}}", true)];
        request.params = vec![kv("page", "{{page}}", true)];
        request.body = BodySpec {
            body_type: BodyType::Json,
            raw: Some(r#"{"id":"{{userId}}"}"#.into()),
            form: None,
            graphql_variables: None,
        };

        let vars = env(&[
            ("baseUrl", "https://api.dev"),
            ("userId", "42"),
            ("page", "2"),
        ]);
        let prepared = prepare(&request, &AuthConfig::default(), &vars).unwrap();

        assert_eq!(prepared.spec.headers[0].value, "42");
        assert_eq!(prepared.spec.params[0].value, "2");
        assert_eq!(prepared.spec.body.raw.as_deref(), Some(r#"{"id":"42"}"#));
    }

    #[test]
    fn resolves_form_body_rows() {
        let mut request = spec("https://api.dev");
        request.body = BodySpec {
            body_type: BodyType::UrlEncoded,
            raw: None,
            form: Some(vec![kv("user", "{{userId}}", true)]),
            graphql_variables: None,
        };

        let prepared = prepare(&request, &AuthConfig::default(), &env(&[("userId", "42")])).unwrap();
        assert_eq!(prepared.spec.body.form.unwrap()[0].value, "42");
    }

    #[test]
    fn resolves_variables_in_both_halves_of_a_graphql_body() {
        let mut request = spec("https://api.dev/graphql");
        request.body = BodySpec {
            body_type: BodyType::GraphQl,
            raw: Some("query { user(id: \"{{userId}}\") { name } }".into()),
            form: None,
            graphql_variables: Some(r#"{"page": {{page}}}"#.into()),
        };

        let prepared = prepare(
            &request,
            &AuthConfig::default(),
            &env(&[("userId", "42"), ("page", "2")]),
        )
        .unwrap();

        assert_eq!(
            prepared.spec.body.raw.as_deref(),
            Some("query { user(id: \"42\") { name } }")
        );
        assert_eq!(
            prepared.spec.body.graphql_variables.as_deref(),
            Some(r#"{"page": 2}"#)
        );
    }

    #[test]
    fn a_missing_variable_in_the_graphql_variables_blocks_the_request() {
        let mut request = spec("https://api.dev/graphql");
        request.body = BodySpec {
            body_type: BodyType::GraphQl,
            raw: Some("query { me { id } }".into()),
            form: None,
            graphql_variables: Some(r#"{"id": "{{missing}}"}"#.into()),
        };

        let error = prepare(&request, &AuthConfig::default(), &VariableSet::new()).unwrap_err();
        assert_eq!(error.names, vec!["missing"]);
    }

    #[test]
    fn refuses_to_send_when_a_variable_is_missing() {
        let error = prepare(&spec("{{baseUrl}}/users"), &AuthConfig::default(), &VariableSet::new())
            .unwrap_err();
        assert_eq!(error.names, vec!["baseUrl"]);
        assert_eq!(error.message(), "Unresolved variable: baseUrl");
    }

    #[test]
    fn lists_every_missing_variable_in_the_message() {
        let mut request = spec("{{baseUrl}}/users");
        request.headers = vec![kv("X-Token", "{{token}}", true)];

        let error = prepare(&request, &AuthConfig::default(), &VariableSet::new()).unwrap_err();
        assert_eq!(error.names, vec!["baseUrl", "token"]);
        assert!(error.message().contains("baseUrl"));
        assert!(error.message().contains("token"));
    }

    #[test]
    fn a_disabled_row_with_a_missing_variable_does_not_block_the_request() {
        let mut request = spec("https://api.dev");
        request.headers = vec![kv("X-Old", "{{gone}}", false)];

        let prepared = prepare(&request, &AuthConfig::default(), &VariableSet::new()).unwrap();
        assert_eq!(prepared.spec.headers[0].value, "{{gone}}", "left as typed");
    }

    #[test]
    fn a_disabled_variable_is_reported_as_missing() {
        // `variable_set` omits disabled rows, so this is what the engine sees.
        let error =
            prepare(&spec("{{baseUrl}}/x"), &AuthConfig::default(), &VariableSet::new()).unwrap_err();
        assert_eq!(error.names, vec!["baseUrl"]);
    }

    #[test]
    fn basic_auth_produces_an_authorization_header() {
        let config = AuthConfig {
            auth_type: AuthType::Basic,
            username: "volt".into(),
            password: "s3cret".into(),
            ..Default::default()
        };
        let prepared = prepare(&spec("https://api.dev"), &config, &VariableSet::new()).unwrap();
        assert_eq!(
            header_of(&prepared, "authorization").as_deref(),
            Some("Basic dm9sdDpzM2NyZXQ=")
        );
    }

    #[test]
    fn bearer_auth_resolves_a_variable_token() {
        let mut vars = VariableSet::new();
        vars.insert("token", "test-token", true);

        let config = AuthConfig {
            auth_type: AuthType::Bearer,
            token: "{{token}}".into(),
            ..Default::default()
        };
        let prepared = prepare(&spec("https://api.dev"), &config, &vars).unwrap();

        assert_eq!(
            header_of(&prepared, "authorization").as_deref(),
            Some("Bearer test-token")
        );
        assert_eq!(
            prepared.secret_values,
            vec!["test-token".to_string()],
            "the resolved secret must be reported for scrubbing"
        );
    }

    #[test]
    fn a_missing_auth_variable_blocks_the_request() {
        let config = AuthConfig {
            auth_type: AuthType::Bearer,
            token: "{{token}}".into(),
            ..Default::default()
        };
        let error = prepare(&spec("https://api.dev"), &config, &VariableSet::new()).unwrap_err();
        assert_eq!(error.names, vec!["token"]);
    }

    #[test]
    fn api_key_can_be_added_as_a_header() {
        let config = AuthConfig {
            auth_type: AuthType::ApiKey,
            api_key_name: "X-API-Key".into(),
            api_key_value: "{{apiKey}}".into(),
            api_key_location: ApiKeyLocation::Header,
            ..Default::default()
        };
        let prepared = prepare(&spec("https://api.dev"), &config, &env(&[("apiKey", "k-123")])).unwrap();
        assert_eq!(header_of(&prepared, "x-api-key").as_deref(), Some("k-123"));
    }

    #[test]
    fn api_key_can_be_added_as_a_query_parameter() {
        let config = AuthConfig {
            auth_type: AuthType::ApiKey,
            api_key_name: "api_key".into(),
            api_key_value: "{{apiKey}}".into(),
            api_key_location: ApiKeyLocation::Query,
            ..Default::default()
        };
        let prepared = prepare(&spec("https://api.dev"), &config, &env(&[("apiKey", "k-123")])).unwrap();

        let param = prepared
            .spec
            .params
            .iter()
            .find(|p| p.key == "api_key")
            .expect("the api key parameter");
        assert_eq!(param.value, "k-123");
        assert!(header_of(&prepared, "api_key").is_none());
    }

    #[test]
    fn an_explicit_authorization_header_is_not_overwritten() {
        let mut request = spec("https://api.dev");
        request.headers = vec![kv("Authorization", "Custom scheme", true)];

        let config = AuthConfig {
            auth_type: AuthType::Bearer,
            token: "abc".into(),
            ..Default::default()
        };
        let prepared = prepare(&request, &config, &VariableSet::new()).unwrap();

        let auth_headers: Vec<_> = prepared
            .spec
            .headers
            .iter()
            .filter(|h| h.key.eq_ignore_ascii_case("authorization"))
            .collect();
        assert_eq!(auth_headers.len(), 1, "must not send two Authorization headers");
        assert_eq!(auth_headers[0].value, "Custom scheme");
    }

    #[test]
    fn no_auth_adds_no_header() {
        let prepared =
            prepare(&spec("https://api.dev"), &AuthConfig::default(), &VariableSet::new()).unwrap();
        assert!(prepared.spec.headers.is_empty());
        assert!(prepared.secret_values.is_empty());
    }

    #[test]
    fn switching_environments_changes_only_the_resolved_value() {
        let request = spec("{{baseUrl}}/users");

        let dev = prepare(&request, &AuthConfig::default(), &env(&[("baseUrl", "https://dev.example.com")]))
            .unwrap();
        let prod = prepare(&request, &AuthConfig::default(), &env(&[("baseUrl", "https://api.example.com")]))
            .unwrap();

        assert_eq!(dev.spec.url, "https://dev.example.com/users");
        assert_eq!(prod.spec.url, "https://api.example.com/users");
        assert_eq!(request.url, "{{baseUrl}}/users", "the request itself never changes");
    }
}
