//! `{{variable}}` resolution.
//!
//! Pure string work with no I/O, so every rule below is directly testable.
//!
//! Two properties matter and are enforced here:
//!
//! * The stored request is never rewritten. Resolution produces a new string;
//!   `{{baseUrl}}/users` stays `{{baseUrl}}/users` on disk.
//! * A missing variable is reported, never silently blanked. Sending
//!   `https:///users` because `baseUrl` was misspelled is worse than refusing.

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

/// How deep a variable may reference another before we call it a cycle.
const MAX_DEPTH: usize = 10;

#[derive(Debug, Clone)]
pub struct Variable {
    pub value: String,
    pub secret: bool,
}

/// The variables in scope for one execution.
#[derive(Debug, Clone, Default)]
pub struct VariableSet {
    entries: HashMap<String, Variable>,
}

impl VariableSet {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn insert(&mut self, name: impl Into<String>, value: impl Into<String>, secret: bool) {
        self.entries.insert(
            name.into(),
            Variable {
                value: value.into(),
                secret,
            },
        );
    }

    pub fn get(&self, name: &str) -> Option<&Variable> {
        self.entries.get(name)
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Values of every secret variable, for scrubbing text before it is logged
    /// or stored.
    pub fn secret_values(&self) -> Vec<String> {
        self.entries
            .values()
            .filter(|v| v.secret && !v.value.is_empty())
            .map(|v| v.value.clone())
            .collect()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Resolution {
    pub text: String,
    /// Names that had no enabled variable behind them, in order of appearance.
    pub unresolved: Vec<String>,
    /// Names of secret variables that were substituted in.
    pub used_secrets: Vec<String>,
}

impl Resolution {
    pub fn is_complete(&self) -> bool {
        self.unresolved.is_empty()
    }
}

/// Finds `{{ name }}` spans. Names are letters, digits, `_`, `-` and `.`, which
/// covers the usual conventions without swallowing arbitrary text.
fn find_placeholder(text: &str, from: usize) -> Option<(usize, usize, String)> {
    let bytes = text.as_bytes();
    let mut i = from;

    while i + 1 < bytes.len() {
        if bytes[i] == b'{' && bytes[i + 1] == b'{' {
            if let Some(end) = text[i + 2..].find("}}") {
                let inner = &text[i + 2..i + 2 + end];
                let name = inner.trim();
                let valid = !name.is_empty()
                    && name
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'));
                if valid {
                    return Some((i, i + 2 + end + 2, name.to_string()));
                }
            }
        }
        i += 1;
    }
    None
}

/// Substitutes every `{{name}}` in `text`.
///
/// Values may themselves contain placeholders; those are expanded too, up to
/// [`MAX_DEPTH`]. A variable that (directly or indirectly) references itself is
/// reported as unresolved rather than expanded forever.
pub fn resolve(text: &str, variables: &VariableSet) -> Resolution {
    let mut unresolved: Vec<String> = Vec::new();
    let mut used_secrets: Vec<String> = Vec::new();
    let text = resolve_inner(
        text,
        variables,
        &mut unresolved,
        &mut used_secrets,
        &mut HashSet::new(),
        0,
    );

    unresolved.dedup();
    used_secrets.dedup();
    Resolution {
        text,
        unresolved,
        used_secrets,
    }
}

fn resolve_inner(
    text: &str,
    variables: &VariableSet,
    unresolved: &mut Vec<String>,
    used_secrets: &mut Vec<String>,
    active: &mut HashSet<String>,
    depth: usize,
) -> String {
    let mut out = String::with_capacity(text.len());
    let mut cursor = 0;

    while let Some((start, end, name)) = find_placeholder(text, cursor) {
        out.push_str(&text[cursor..start]);

        match variables.get(&name) {
            Some(variable) => {
                if variable.secret && !used_secrets.contains(&name) {
                    used_secrets.push(name.clone());
                }

                // A self-referencing value would otherwise recurse forever.
                if depth >= MAX_DEPTH || active.contains(&name) {
                    if !unresolved.contains(&name) {
                        unresolved.push(name.clone());
                    }
                    out.push_str(&text[start..end]);
                } else {
                    active.insert(name.clone());
                    out.push_str(&resolve_inner(
                        &variable.value,
                        variables,
                        unresolved,
                        used_secrets,
                        active,
                        depth + 1,
                    ));
                    active.remove(&name);
                }
            }
            None => {
                if !unresolved.contains(&name) {
                    unresolved.push(name.clone());
                }
                // Left verbatim: the caller refuses to send, and the user can
                // see exactly which placeholder was not filled in.
                out.push_str(&text[start..end]);
            }
        }

        cursor = end;
    }

    out.push_str(&text[cursor..]);
    out
}

/// Names of every placeholder in a string, without resolving anything.
pub fn placeholders(text: &str) -> Vec<String> {
    let mut names = Vec::new();
    let mut cursor = 0;
    while let Some((_, end, name)) = find_placeholder(text, cursor) {
        if !names.contains(&name) {
            names.push(name);
        }
        cursor = end;
    }
    names
}

/// Replaces every occurrence of a secret value with a mask.
///
/// The last line of defence before text reaches a log file or the history
/// table: even if a resolved credential slips into a string, it does not
/// survive this.
pub fn scrub_secrets(text: &str, secrets: &[String]) -> String {
    let mut out = text.to_string();
    for secret in secrets {
        // Very short values would mask unrelated text; those are not
        // credentials worth protecting at the cost of mangling the output.
        if secret.len() < 4 {
            continue;
        }
        if out.contains(secret.as_str()) {
            out = out.replace(secret.as_str(), "••••••");
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vars(pairs: &[(&str, &str)]) -> VariableSet {
        let mut set = VariableSet::new();
        for (name, value) in pairs {
            set.insert(*name, *value, false);
        }
        set
    }

    #[test]
    fn substitutes_a_single_variable() {
        let result = resolve("{{baseUrl}}/users", &vars(&[("baseUrl", "https://api.dev")]));
        assert_eq!(result.text, "https://api.dev/users");
        assert!(result.is_complete());
    }

    #[test]
    fn substitutes_several_variables_in_one_string() {
        let set = vars(&[("baseUrl", "https://api.dev"), ("userId", "42")]);
        let result = resolve("{{baseUrl}}/users/{{userId}}/posts", &set);
        assert_eq!(result.text, "https://api.dev/users/42/posts");
        assert!(result.is_complete());
    }

    #[test]
    fn repeats_the_same_variable_wherever_it_appears() {
        let result = resolve("{{a}}-{{a}}-{{a}}", &vars(&[("a", "x")]));
        assert_eq!(result.text, "x-x-x");
    }

    #[test]
    fn tolerates_whitespace_inside_the_braces() {
        let result = resolve("{{ baseUrl }}/users", &vars(&[("baseUrl", "https://api.dev")]));
        assert_eq!(result.text, "https://api.dev/users");
    }

    #[test]
    fn reports_a_missing_variable_and_leaves_it_visible() {
        let result = resolve("{{baseUrl}}/{{missing}}", &vars(&[("baseUrl", "https://api.dev")]));
        assert_eq!(result.unresolved, vec!["missing"]);
        assert!(!result.is_complete());
        assert_eq!(result.text, "https://api.dev/{{missing}}");
    }

    #[test]
    fn reports_every_missing_name_once() {
        let result = resolve("{{a}}/{{b}}/{{a}}", &VariableSet::new());
        assert_eq!(result.unresolved, vec!["a", "b"]);
    }

    #[test]
    fn leaves_text_without_placeholders_untouched() {
        let result = resolve("https://api.dev/users", &vars(&[("baseUrl", "x")]));
        assert_eq!(result.text, "https://api.dev/users");
        assert!(result.is_complete());
    }

    #[test]
    fn ignores_malformed_placeholders() {
        for input in ["{{}}", "{{ }}", "{ {a} }", "{{a", "a}}", "{{a b}}"] {
            let result = resolve(input, &vars(&[("a", "x")]));
            assert_eq!(result.text, input, "input {input:?} should be left alone");
        }
    }

    #[test]
    fn expands_a_variable_that_references_another() {
        let mut set = VariableSet::new();
        set.insert("protocol", "https", false);
        set.insert("host", "api.dev", false);
        set.insert("baseUrl", "{{protocol}}://{{host}}", false);

        let result = resolve("{{baseUrl}}/users", &set);
        assert_eq!(result.text, "https://api.dev/users");
        assert!(result.is_complete());
    }

    #[test]
    fn a_self_referencing_variable_is_reported_not_expanded_forever() {
        let mut set = VariableSet::new();
        set.insert("loop", "{{loop}}", false);

        let result = resolve("{{loop}}", &set);
        assert!(!result.is_complete(), "a cycle must be reported");
        assert!(result.unresolved.contains(&"loop".to_string()));
    }

    #[test]
    fn a_mutual_cycle_terminates() {
        let mut set = VariableSet::new();
        set.insert("a", "{{b}}", false);
        set.insert("b", "{{a}}", false);

        let result = resolve("{{a}}", &set);
        assert!(!result.is_complete());
    }

    #[test]
    fn an_empty_value_is_a_valid_substitution() {
        let result = resolve("{{prefix}}users", &vars(&[("prefix", "")]));
        assert_eq!(result.text, "users");
        assert!(result.is_complete(), "an empty value is not a missing one");
    }

    #[test]
    fn tracks_which_secrets_were_used() {
        let mut set = VariableSet::new();
        set.insert("token", "s3cret-value", true);
        set.insert("baseUrl", "https://api.dev", false);

        let result = resolve("{{baseUrl}}?t={{token}}", &set);
        assert_eq!(result.used_secrets, vec!["token"]);
        assert_eq!(result.text, "https://api.dev?t=s3cret-value");
    }

    #[test]
    fn placeholders_are_listed_without_resolving() {
        assert_eq!(
            placeholders("{{a}}/{{b}}/{{a}}"),
            vec!["a".to_string(), "b".to_string()]
        );
        assert!(placeholders("no variables here").is_empty());
    }

    #[test]
    fn scrubbing_replaces_secret_values_anywhere_in_the_text() {
        let scrubbed = scrub_secrets(
            "Authorization: Bearer s3cret-value here",
            &["s3cret-value".to_string()],
        );
        assert!(!scrubbed.contains("s3cret-value"));
        assert!(scrubbed.contains("••••••"));
    }

    #[test]
    fn scrubbing_leaves_very_short_values_alone() {
        // Masking "a" would destroy every unrelated word.
        let scrubbed = scrub_secrets("a path with a letter", &["a".to_string()]);
        assert_eq!(scrubbed, "a path with a letter");
    }

    #[test]
    fn a_later_insert_wins() {
        // What captured values rely on: they are inserted over the environment,
        // so a freshly captured token beats a stale stored one.
        let mut set = VariableSet::new();
        set.insert("token", "stale", false);
        set.insert("token", "fresh", true);

        assert_eq!(resolve("{{token}}", &set).text, "fresh");
        assert_eq!(set.secret_values(), vec!["fresh".to_string()]);
    }

    #[test]
    fn scrubbing_handles_text_without_secrets() {
        assert_eq!(scrub_secrets("nothing here", &["value".into()]), "nothing here");
    }
}
