//! What counts as a secret, in one place.
//!
//! Used by the logger (never print a credential) and by the history recorder
//! (never store one). Keeping the predicates together means a header that is
//! considered sensitive for logs is automatically sensitive for storage.

const SENSITIVE_HEADERS: &[&str] = &[
    "authorization",
    "proxy-authorization",
    "cookie",
    "set-cookie",
    "x-api-key",
    "api-key",
    "x-auth-token",
    "x-access-token",
    "x-csrf-token",
    "x-amz-security-token",
];

/// Substrings that make any header or parameter name sensitive.
const SENSITIVE_FRAGMENTS: &[&str] = &[
    "token",
    "secret",
    "password",
    "passwd",
    "apikey",
    "api_key",
    "api-key",
    "access_key",
    "private_key",
    "credential",
    "signature",
    "session",
];

fn contains_sensitive_fragment(lower: &str) -> bool {
    SENSITIVE_FRAGMENTS.iter().any(|f| lower.contains(f))
}

pub fn is_sensitive_header(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    SENSITIVE_HEADERS.contains(&lower.as_str()) || contains_sensitive_fragment(&lower)
}

/// Query-string parameters can carry credentials just as easily as headers.
pub fn is_sensitive_param(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    contains_sensitive_fragment(&lower) || lower == "key" || lower == "auth"
}

/// Sensitive headers are replaced wholesale rather than partially masked —
/// a prefix of a token is still a leak.
pub fn redact_header(name: &str, value: &str) -> String {
    if is_sensitive_header(name) {
        return "<redacted>".to_string();
    }
    if value.len() > 256 {
        format!("{}…", &value[..256])
    } else {
        value.to_string()
    }
}

/// Strips credentials and the whole query string. For logs only — storage uses
/// [`redact_url_query`], which keeps the non-sensitive parameters.
pub fn redact_url(url: &str) -> String {
    match reqwest::Url::parse(url) {
        Ok(mut u) => {
            let _ = u.set_username("");
            let _ = u.set_password(None);
            if u.query().is_some() {
                // Plain token: `set_query` percent-encodes anything fancier.
                u.set_query(Some("redacted"));
            }
            u.to_string()
        }
        Err(_) => "<unparseable url>".to_string(),
    }
}

/// Blanks the values of sensitive query parameters and any embedded
/// credentials, keeping everything else intact so the URL stays recognisable.
///
/// Returns the cleaned URL and whether anything was removed.
pub fn redact_url_query(url: &str) -> (String, bool) {
    let Ok(mut parsed) = reqwest::Url::parse(url) else {
        return (url.to_string(), false);
    };

    let mut redacted = false;
    if !parsed.username().is_empty() || parsed.password().is_some() {
        let _ = parsed.set_username("");
        let _ = parsed.set_password(None);
        redacted = true;
    }

    let pairs: Vec<(String, String)> = parsed
        .query_pairs()
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();

    if pairs.iter().any(|(k, _)| is_sensitive_param(k)) {
        redacted = true;
        let cleaned: Vec<(String, String)> = pairs
            .into_iter()
            .map(|(k, v)| {
                if is_sensitive_param(&k) {
                    (k, String::new())
                } else {
                    (k, v)
                }
            })
            .collect();

        let mut serializer = parsed.query_pairs_mut();
        serializer.clear();
        for (k, v) in &cleaned {
            serializer.append_pair(k, v);
        }
        serializer.finish();
        drop(serializer);
    }

    (parsed.to_string(), redacted)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sensitive_headers_are_replaced_entirely() {
        assert_eq!(redact_header("Authorization", "Bearer abc.def"), "<redacted>");
        assert_eq!(redact_header("X-Api-Key", "k-123"), "<redacted>");
        assert_eq!(redact_header("x-refresh-token", "t"), "<redacted>");
        assert_eq!(redact_header("Accept", "application/json"), "application/json");
    }

    #[test]
    fn urls_lose_credentials_and_query_in_logs() {
        assert_eq!(
            redact_url("https://user:pw@api.example.com/v1/users?token=secret"),
            "https://api.example.com/v1/users?redacted"
        );
        assert_eq!(redact_url("https://api.example.com/v1"), "https://api.example.com/v1");
    }

    #[test]
    fn storage_keeps_harmless_query_parameters() {
        let (url, redacted) = redact_url_query("https://api.example.com/s?page=2&api_key=abc");
        assert!(redacted);
        assert!(url.contains("page=2"), "url: {url}");
        assert!(!url.contains("abc"), "secret survived: {url}");
    }

    #[test]
    fn storage_leaves_a_clean_url_untouched() {
        let (url, redacted) = redact_url_query("https://api.example.com/s?page=2");
        assert!(!redacted);
        assert_eq!(url, "https://api.example.com/s?page=2");
    }

    #[test]
    fn storage_strips_embedded_credentials() {
        let (url, redacted) = redact_url_query("https://user:pw@api.example.com/v1");
        assert!(redacted);
        assert!(!url.contains("pw"), "url: {url}");
    }
}
