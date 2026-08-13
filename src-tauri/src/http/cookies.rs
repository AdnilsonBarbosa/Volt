//! The cookie jar.
//!
//! reqwest already keeps cookies for the life of a client, which is what makes
//! "log in, then call the protected endpoint" work at all. What it does not
//! offer is any way to *see* what it is holding or to throw it away — and a
//! session cookie left over from an earlier login is one of the hardest
//! failures to diagnose, because the request looks identical and the answer is
//! different.
//!
//! So the store is wrapped. The wrapper delegates every decision to reqwest's
//! own jar — parsing, matching, expiry are its business and getting them
//! subtly wrong would be worse than having no list at all — and records what
//! went past, so the interface has something to show and something to clear.
//!
//! **The value is never kept.** A cookie is usually a session credential, and
//! a list of them is exactly the sort of thing that ends up in a screenshot.
//! The name, the host and the flags are what a person needs to reason about a
//! stale session; the value is visible in the response's own `Set-Cookie`
//! header for the one case where it is really wanted.

use reqwest::cookie::CookieStore;
use reqwest::header::HeaderValue;
use serde::Serialize;
use std::sync::{Arc, Mutex};

/// One cookie, as the interface sees it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CookieRecord {
    pub name: String,
    /// The host it was set for. The `Domain` attribute when there was one,
    /// otherwise the host that sent it.
    pub domain: String,
    pub path: String,
    pub secure: bool,
    pub http_only: bool,
    /// `Expires` or `Max-Age` as the server wrote it; empty for a session
    /// cookie, which is the interesting distinction.
    pub expires: String,
    /// Length of the value, so an oversized cookie is visible without the
    /// value itself ever being kept.
    pub size: usize,
}

/// What a single `Set-Cookie` header says.
///
/// Deliberately lenient: this drives a list, and a header this cannot parse
/// must not stop the cookie from being stored — reqwest is still handed the
/// original text either way.
pub fn parse_set_cookie(header: &str, request_host: &str) -> Option<CookieRecord> {
    let mut parts = header.split(';');
    let (name, value) = parts.next()?.trim().split_once('=')?;
    let name = name.trim();
    if name.is_empty() {
        return None;
    }

    let mut record = CookieRecord {
        name: name.to_string(),
        domain: request_host.to_string(),
        path: "/".into(),
        secure: false,
        http_only: false,
        expires: String::new(),
        size: value.trim().len(),
    };

    for attribute in parts {
        let attribute = attribute.trim();
        let (key, value) = match attribute.split_once('=') {
            Some((key, value)) => (key.trim(), value.trim()),
            None => (attribute, ""),
        };

        match key.to_ascii_lowercase().as_str() {
            // A leading dot is the old spelling of "and its subdomains"; the
            // host is what a reader recognises.
            "domain" if !value.is_empty() => {
                record.domain = value.trim_start_matches('.').to_string()
            }
            "path" if !value.is_empty() => record.path = value.to_string(),
            "secure" => record.secure = true,
            "httponly" => record.http_only = true,
            "expires" if record.expires.is_empty() => record.expires = value.to_string(),
            "max-age" => record.expires = format!("{value}s"),
            _ => {}
        }
    }

    Some(record)
}

/// A cookie store that can be listed and emptied.
pub struct Jar {
    /// Swapped wholesale when cookies are cleared, which is the only way to
    /// empty reqwest's jar — it exposes no removal of its own.
    inner: Mutex<Arc<reqwest::cookie::Jar>>,
    seen: Mutex<Vec<CookieRecord>>,
}

impl Default for Jar {
    fn default() -> Self {
        Self::new()
    }
}

impl Jar {
    pub fn new() -> Self {
        Jar {
            inner: Mutex::new(Arc::new(reqwest::cookie::Jar::default())),
            seen: Mutex::new(Vec::new()),
        }
    }

    fn current(&self) -> Arc<reqwest::cookie::Jar> {
        match self.inner.lock() {
            Ok(jar) => jar.clone(),
            // A poisoned lock means another thread panicked mid-write. Losing
            // the jar costs a re-login; failing the request costs more.
            Err(poisoned) => poisoned.into_inner().clone(),
        }
    }

    /// Every cookie held, newest last.
    pub fn list(&self) -> Vec<CookieRecord> {
        self.seen.lock().map(|seen| seen.clone()).unwrap_or_default()
    }

    /// Throws away every cookie.
    pub fn clear(&self) {
        if let Ok(mut jar) = self.inner.lock() {
            *jar = Arc::new(reqwest::cookie::Jar::default());
        }
        if let Ok(mut seen) = self.seen.lock() {
            seen.clear();
        }
    }

    /// Throws away the cookies for one host.
    ///
    /// reqwest's jar cannot remove a single entry, so the survivors are
    /// replayed into a fresh one. Their values are gone by then — this is the
    /// price of not keeping them — so what this really offers is "forget this
    /// host", with the rest re-established on the next response that sets
    /// them. Callers are told as much.
    pub fn clear_host(&self, host: &str) {
        let host = host.trim().trim_start_matches('.').to_ascii_lowercase();

        if let Ok(mut seen) = self.seen.lock() {
            seen.retain(|cookie| cookie.domain.to_ascii_lowercase() != host);
        }
        // Without the values there is nothing to replay, so the jar is emptied
        // and rebuilt by the next exchange rather than left inconsistent with
        // the list beside it.
        if let Ok(mut jar) = self.inner.lock() {
            *jar = Arc::new(reqwest::cookie::Jar::default());
        }
    }

    pub fn len(&self) -> usize {
        self.seen.lock().map(|seen| seen.len()).unwrap_or(0)
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Remembers one cookie, replacing an earlier one with the same identity.
    fn record(&self, header: &str, host: &str) {
        let Some(record) = parse_set_cookie(header, host) else {
            return;
        };
        let Ok(mut seen) = self.seen.lock() else {
            return;
        };

        // Name, domain and path together are what makes a cookie the same
        // cookie; a login that issues a new session must replace the old row
        // rather than add a second one beside it.
        seen.retain(|existing| {
            existing.name != record.name
                || existing.domain != record.domain
                || existing.path != record.path
        });
        seen.push(record);
    }
}

impl CookieStore for Jar {
    fn set_cookies(&self, cookie_headers: &mut dyn Iterator<Item = &HeaderValue>, url: &reqwest::Url) {
        // Collected first because the iterator is single-pass and both the
        // record and reqwest's jar need to see every header.
        let headers: Vec<HeaderValue> = cookie_headers.cloned().collect();
        let host = url.host_str().unwrap_or_default();

        for header in &headers {
            if let Ok(text) = header.to_str() {
                self.record(text, host);
            }
        }

        self.current().set_cookies(&mut headers.iter(), url);
    }

    fn cookies(&self, url: &reqwest::Url) -> Option<HeaderValue> {
        self.current().cookies(url)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn header(text: &str) -> HeaderValue {
        HeaderValue::from_str(text).unwrap()
    }

    fn url(text: &str) -> reqwest::Url {
        reqwest::Url::parse(text).unwrap()
    }

    // -----------------------------------------------------------------------
    // Parsing
    // -----------------------------------------------------------------------

    #[test]
    fn reads_a_plain_cookie() {
        let record = parse_set_cookie("session=abc123", "api.example.com").unwrap();
        assert_eq!(record.name, "session");
        assert_eq!(record.domain, "api.example.com");
        assert_eq!(record.path, "/");
        assert_eq!(record.size, 6);
        assert!(!record.secure);
        assert!(record.expires.is_empty(), "a session cookie has no expiry");
    }

    #[test]
    fn never_keeps_the_value() {
        let record = parse_set_cookie("session=super-secret-token", "api.example.com").unwrap();
        let printed = format!("{record:?}");
        assert!(!printed.contains("super-secret-token"));
        assert!(!serde_json::to_string(&record).unwrap().contains("super-secret-token"));
    }

    #[test]
    fn reads_the_attributes() {
        let record = parse_set_cookie(
            "id=x; Domain=.example.com; Path=/api; Secure; HttpOnly; Expires=Wed, 21 Oct 2026 07:28:00 GMT",
            "api.example.com",
        )
        .unwrap();

        assert_eq!(record.domain, "example.com", "the leading dot is dropped");
        assert_eq!(record.path, "/api");
        assert!(record.secure);
        assert!(record.http_only);
        assert_eq!(record.expires, "Wed, 21 Oct 2026 07:28:00 GMT");
    }

    #[test]
    fn attribute_names_are_case_insensitive() {
        let record = parse_set_cookie("id=x; SECURE; httponly; PATH=/y", "h").unwrap();
        assert!(record.secure);
        assert!(record.http_only);
        assert_eq!(record.path, "/y");
    }

    #[test]
    fn max_age_counts_as_an_expiry() {
        let record = parse_set_cookie("id=x; Max-Age=3600", "h").unwrap();
        assert_eq!(record.expires, "3600s");
    }

    #[test]
    fn an_expires_value_containing_a_comma_survives() {
        // The date format has a comma in it, which is why the header is split
        // on semicolons and not on commas.
        let record = parse_set_cookie("id=x; Expires=Wed, 21 Oct 2026 07:28:00 GMT", "h").unwrap();
        assert!(record.expires.contains("21 Oct 2026"));
    }

    #[test]
    fn an_empty_value_is_still_a_cookie() {
        // This is how a server deletes one.
        let record = parse_set_cookie("session=; Max-Age=0", "h").unwrap();
        assert_eq!(record.name, "session");
        assert_eq!(record.size, 0);
    }

    #[test]
    fn a_header_that_is_not_a_cookie_is_ignored() {
        assert!(parse_set_cookie("", "h").is_none());
        assert!(parse_set_cookie("nonsense", "h").is_none());
        assert!(parse_set_cookie("=value", "h").is_none());
    }

    // -----------------------------------------------------------------------
    // The jar
    // -----------------------------------------------------------------------

    #[test]
    fn stores_a_cookie_and_sends_it_back() {
        let jar = Jar::new();
        let site = url("https://api.example.com/login");

        jar.set_cookies(&mut [header("session=abc123; Path=/")].iter(), &site);

        let sent = jar.cookies(&url("https://api.example.com/orders")).unwrap();
        assert!(sent.to_str().unwrap().contains("session=abc123"));
    }

    #[test]
    fn lists_what_it_is_holding() {
        let jar = Jar::new();
        jar.set_cookies(
            &mut [header("session=abc; HttpOnly"), header("theme=dark")].iter(),
            &url("https://api.example.com/login"),
        );

        let listed = jar.list();
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[0].name, "session");
        assert!(listed[0].http_only);
        assert_eq!(listed[1].name, "theme");
    }

    #[test]
    fn a_new_session_replaces_the_old_row() {
        let jar = Jar::new();
        let site = url("https://api.example.com/login");

        jar.set_cookies(&mut [header("session=first")].iter(), &site);
        jar.set_cookies(&mut [header("session=second")].iter(), &site);

        assert_eq!(jar.len(), 1, "two logins must not read as two cookies");
    }

    #[test]
    fn the_same_name_on_two_hosts_is_two_cookies() {
        let jar = Jar::new();
        jar.set_cookies(&mut [header("session=a")].iter(), &url("https://one.example.com/"));
        jar.set_cookies(&mut [header("session=b")].iter(), &url("https://two.example.com/"));

        assert_eq!(jar.len(), 2);
    }

    #[test]
    fn clearing_empties_the_jar_and_the_list() {
        let jar = Jar::new();
        let site = url("https://api.example.com/login");
        jar.set_cookies(&mut [header("session=abc")].iter(), &site);

        jar.clear();

        assert!(jar.is_empty());
        assert_eq!(jar.cookies(&site), None, "a cleared cookie must not be sent");
    }

    #[test]
    fn clearing_one_host_leaves_the_others_listed() {
        let jar = Jar::new();
        jar.set_cookies(&mut [header("a=1")].iter(), &url("https://one.example.com/"));
        jar.set_cookies(&mut [header("b=2")].iter(), &url("https://two.example.com/"));

        jar.clear_host("one.example.com");

        let listed = jar.list();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].name, "b");
    }

    #[test]
    fn clearing_a_host_matches_the_domain_attribute() {
        let jar = Jar::new();
        jar.set_cookies(
            &mut [header("a=1; Domain=.example.com")].iter(),
            &url("https://api.example.com/"),
        );

        jar.clear_host(".example.com");
        assert!(jar.is_empty());
    }

    #[test]
    fn a_response_with_no_cookies_records_nothing() {
        let jar = Jar::new();
        jar.set_cookies(&mut [].iter(), &url("https://api.example.com/"));
        assert!(jar.is_empty());
    }
}
