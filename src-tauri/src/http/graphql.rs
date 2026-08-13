//! Turning a GraphQL query and its variables into the body that goes on the wire.
//!
//! A GraphQL request is an ordinary HTTP POST carrying one JSON document:
//!
//! ```json
//! { "query": "query { me { id } }", "variables": { "id": 7 } }
//! ```
//!
//! The editor keeps the two halves apart, which is the only way to edit either
//! of them sanely, so they are joined here — once, in Rust, immediately before
//! sending. Building the JSON with `serde_json` rather than string formatting
//! is what makes a query containing quotes, backslashes or newlines survive:
//! hand-rolled interpolation is exactly how a body ends up malformed for the
//! one query that has a `"` in a string argument.
//!
//! Pure and synchronous, so every rule below is directly testable.

use crate::http::types::ErrorInfo;

/// Builds the JSON document a GraphQL endpoint expects.
///
/// `variables` is the raw text of the variables editor. Empty means no
/// variables, which is sent as `{}` — the shape every server accepts, and the
/// one that keeps a server from having to distinguish "absent" from "empty".
pub fn payload(query: &str, variables: &str) -> Result<String, ErrorInfo> {
    let query = query.trim();
    if query.is_empty() {
        return Err(ErrorInfo {
            kind: "graphql_empty_query".into(),
            message: "The GraphQL query is empty.".into(),
            hint: Some("Write a query or a mutation in the Query pane.".into()),
        });
    }

    let variables = parse_variables(variables)?;

    serde_json::to_string(&serde_json::json!({
        "query": query,
        "variables": variables,
    }))
    .map_err(|e| ErrorInfo {
        kind: "graphql_body".into(),
        message: "The GraphQL body could not be built.".into(),
        hint: Some(e.to_string()),
    })
}

/// Reads the variables pane.
///
/// The GraphQL spec requires variables to be a map, so an array or a bare
/// number is refused here rather than being sent for the server to reject with
/// something far less specific.
fn parse_variables(text: &str) -> Result<serde_json::Value, ErrorInfo> {
    if text.trim().is_empty() {
        return Ok(serde_json::json!({}));
    }

    let parsed: serde_json::Value = serde_json::from_str(text).map_err(|e| ErrorInfo {
        kind: "graphql_variables".into(),
        message: format!("The GraphQL variables are not valid JSON: {e}"),
        // The message carries a line and column; the value itself never does,
        // because a variables document routinely holds a token or a password.
        hint: Some("Fix the JSON in the Variables pane, or leave it empty.".into()),
    })?;

    if !parsed.is_object() {
        return Err(ErrorInfo {
            kind: "graphql_variables".into(),
            message: "The GraphQL variables must be a JSON object.".into(),
            hint: Some("Wrap them in braces, for example {\"id\": 7}.".into()),
        });
    }

    Ok(parsed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn json(text: &str) -> serde_json::Value {
        serde_json::from_str(text).expect("the payload must be valid JSON")
    }

    #[test]
    fn builds_a_query_with_no_variables() {
        let body = payload("query { me { id } }", "").unwrap();
        assert_eq!(
            json(&body),
            serde_json::json!({ "query": "query { me { id } }", "variables": {} })
        );
    }

    #[test]
    fn carries_the_variables_through_as_json() {
        let body = payload("query($id: ID!) { user(id: $id) { name } }", r#"{"id": 7}"#).unwrap();
        assert_eq!(json(&body)["variables"]["id"], serde_json::json!(7));
    }

    #[test]
    fn a_query_containing_quotes_survives() {
        // The reason this is built with serde rather than format!: a query with
        // a string argument in it would otherwise produce malformed JSON.
        let query = r#"query { search(term: "o\"brien") { id } }"#;
        let body = payload(query, "").unwrap();
        assert_eq!(json(&body)["query"], serde_json::json!(query));
    }

    #[test]
    fn a_multi_line_query_keeps_its_newlines() {
        let query = "query {\n  me {\n    id\n  }\n}";
        let body = payload(query, "").unwrap();
        assert_eq!(json(&body)["query"], serde_json::json!(query));
    }

    #[test]
    fn surrounding_whitespace_is_trimmed_from_the_query() {
        let body = payload("\n  query { me { id } }\n ", "").unwrap();
        assert_eq!(json(&body)["query"], serde_json::json!("query { me { id } }"));
    }

    #[test]
    fn whitespace_only_variables_count_as_none() {
        let body = payload("query { me { id } }", "   \n ").unwrap();
        assert_eq!(json(&body)["variables"], serde_json::json!({}));
    }

    #[test]
    fn an_empty_query_is_refused_before_anything_is_sent() {
        let error = payload("   ", "{}").unwrap_err();
        assert_eq!(error.kind, "graphql_empty_query");
    }

    #[test]
    fn invalid_variables_are_refused_with_a_reason() {
        let error = payload("query { me { id } }", "{ id: 7 }").unwrap_err();
        assert_eq!(error.kind, "graphql_variables");
        assert!(error.message.contains("not valid JSON"));
    }

    #[test]
    fn variables_that_are_not_an_object_are_refused() {
        // The spec says variables is a map. Sending a list would fail at the
        // server with a message that says nothing about which pane was wrong.
        let error = payload("query { me { id } }", "[1, 2]").unwrap_err();
        assert_eq!(error.kind, "graphql_variables");
        assert!(error.message.contains("must be a JSON object"));
    }

    #[test]
    fn a_variables_error_never_quotes_the_value() {
        // Variables routinely hold a token or a password, and this message
        // reaches the response pane and the log.
        let error = payload("query { me { id } }", r#"{"password": "hunter2",}"#).unwrap_err();
        assert!(!error.message.contains("hunter2"));
        assert!(!error.hint.unwrap_or_default().contains("hunter2"));
    }

    #[test]
    fn nested_variables_are_preserved_exactly() {
        let vars = r#"{"filter": {"tags": ["a", "b"], "limit": 10, "active": true, "cursor": null}}"#;
        let body = payload("query { x }", vars).unwrap();
        assert_eq!(json(&body)["variables"], json(vars));
    }
}
