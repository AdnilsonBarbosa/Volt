//! HTTP Digest authentication (RFC 7616, and the RFC 2069 shape servers still
//! emit).
//!
//! Unlike every other scheme Volt supports, Digest cannot be computed from the
//! request alone: the server has to be asked first. The client sends the
//! request, receives `401` with a `WWW-Authenticate: Digest …` challenge, and
//! re-sends it with a response derived from the challenge, the credentials and
//! the request target. That round trip lives in the engine; everything needed
//! to compute the header lives here, as pure functions over strings.
//!
//! The password is used to build a hash and is never returned, logged or
//! placed in any structure that outlives the call.

use md5::Md5;
use sha2::{Digest as _, Sha256, Sha512_256};

/// Which hash the server asked for.
///
/// The `-sess` variants fold the nonces into HA1, which is the only difference
/// between them and the plain form.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Algorithm {
    Md5,
    Md5Sess,
    Sha256,
    Sha256Sess,
    Sha512Trunc256,
    Sha512Trunc256Sess,
}

impl Algorithm {
    fn parse(value: &str) -> Option<Self> {
        match value.trim().to_ascii_uppercase().as_str() {
            "MD5" => Some(Algorithm::Md5),
            "MD5-SESS" => Some(Algorithm::Md5Sess),
            "SHA-256" => Some(Algorithm::Sha256),
            "SHA-256-SESS" => Some(Algorithm::Sha256Sess),
            "SHA-512-256" => Some(Algorithm::Sha512Trunc256),
            "SHA-512-256-SESS" => Some(Algorithm::Sha512Trunc256Sess),
            _ => None,
        }
    }

    /// The name to echo back in the Authorization header.
    fn name(self) -> &'static str {
        match self {
            Algorithm::Md5 => "MD5",
            Algorithm::Md5Sess => "MD5-sess",
            Algorithm::Sha256 => "SHA-256",
            Algorithm::Sha256Sess => "SHA-256-sess",
            Algorithm::Sha512Trunc256 => "SHA-512-256",
            Algorithm::Sha512Trunc256Sess => "SHA-512-256-sess",
        }
    }

    fn is_session(self) -> bool {
        matches!(
            self,
            Algorithm::Md5Sess | Algorithm::Sha256Sess | Algorithm::Sha512Trunc256Sess
        )
    }

    fn hash(self, input: &str) -> String {
        fn hex(bytes: impl AsRef<[u8]>) -> String {
            bytes.as_ref().iter().map(|b| format!("{b:02x}")).collect()
        }

        match self {
            Algorithm::Md5 | Algorithm::Md5Sess => hex(Md5::digest(input.as_bytes())),
            Algorithm::Sha256 | Algorithm::Sha256Sess => hex(Sha256::digest(input.as_bytes())),
            Algorithm::Sha512Trunc256 | Algorithm::Sha512Trunc256Sess => {
                hex(Sha512_256::digest(input.as_bytes()))
            }
        }
    }
}

/// The quality of protection the server offered.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Qop {
    /// `qop=auth`, which is what essentially every server uses.
    Auth,
}

/// A parsed `WWW-Authenticate: Digest …` challenge.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Challenge {
    pub realm: String,
    pub nonce: String,
    pub opaque: Option<String>,
    pub algorithm: Algorithm,
    /// `None` is the RFC 2069 shape: no `qop`, no client nonce, no counter.
    pub qop: Option<Qop>,
    /// The previous nonce expired. The engine may retry once on this.
    pub stale: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DigestError {
    /// The header held no Digest challenge at all.
    NotDigest,
    /// A Digest challenge missing the fields it cannot work without.
    Incomplete,
    /// A hash or a `qop` this build does not implement.
    Unsupported(String),
}

impl DigestError {
    pub fn message(&self) -> String {
        match self {
            DigestError::NotDigest => "The server did not offer Digest authentication.".into(),
            DigestError::Incomplete => {
                "The server's Digest challenge is missing a realm or a nonce.".into()
            }
            DigestError::Unsupported(what) => {
                format!("The server asked for {what}, which Volt does not support.")
            }
        }
    }
}

/// Reads the Digest challenge out of a `WWW-Authenticate` header value.
///
/// A server may offer several schemes in one header — `Basic realm="x", Digest
/// realm="y", …` — so the parser looks for the Digest one specifically rather
/// than assuming the header is entirely Digest.
pub fn parse_challenge(header: &str) -> Result<Challenge, DigestError> {
    let rest = find_digest(header).ok_or(DigestError::NotDigest)?;
    let params = parse_params(rest);

    let get = |name: &str| {
        params
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.clone())
    };

    let realm = get("realm").ok_or(DigestError::Incomplete)?;
    let nonce = get("nonce").ok_or(DigestError::Incomplete)?;
    if nonce.is_empty() {
        return Err(DigestError::Incomplete);
    }

    // An absent algorithm means MD5, which is what RFC 2069 servers send.
    let algorithm = match get("algorithm") {
        None => Algorithm::Md5,
        Some(value) => {
            Algorithm::parse(&value).ok_or_else(|| DigestError::Unsupported(format!("{value} digests")))?
        }
    };

    // `qop` is a list. `auth-int` hashes the body too, which this does not do,
    // so a server offering both is served with `auth` and one offering only
    // `auth-int` is refused rather than sent a response it will reject.
    let qop = match get("qop") {
        None => None,
        Some(value) => {
            let offered: Vec<String> = value
                .split(',')
                .map(|part| part.trim().to_ascii_lowercase())
                .collect();
            if offered.iter().any(|part| part == "auth") {
                Some(Qop::Auth)
            } else if offered.iter().any(|part| part == "auth-int") {
                return Err(DigestError::Unsupported("qop=auth-int".into()));
            } else {
                None
            }
        }
    };

    Ok(Challenge {
        realm,
        nonce,
        opaque: get("opaque"),
        algorithm,
        qop,
        stale: get("stale")
            .map(|value| value.eq_ignore_ascii_case("true"))
            .unwrap_or(false),
    })
}

/// Positions the parser just after the `Digest` scheme token.
fn find_digest(header: &str) -> Option<&str> {
    let bytes = header.as_bytes();
    let mut from = 0;

    while let Some(found) = header[from..].to_ascii_lowercase().find("digest") {
        let start = from + found;
        let end = start + "digest".len();

        // It must be a whole token: preceded by nothing, whitespace or a comma,
        // and followed by whitespace. Otherwise it is part of a realm or a
        // nonce that happens to contain the word.
        let before_ok = start == 0 || matches!(bytes[start - 1], b' ' | b'\t' | b',');
        let after_ok = bytes.get(end).is_some_and(|b| matches!(b, b' ' | b'\t'));

        if before_ok && after_ok {
            return Some(header[end..].trim_start());
        }
        from = end;
    }
    None
}

/// Reads `key=value` pairs, honouring quoted values that contain commas.
///
/// Stops at a bare token with no `=`, which is where the next authentication
/// scheme begins.
fn parse_params(input: &str) -> Vec<(String, String)> {
    let chars: Vec<char> = input.chars().collect();
    let mut out = Vec::new();
    let mut i = 0;

    while i < chars.len() {
        while i < chars.len() && (chars[i].is_whitespace() || chars[i] == ',') {
            i += 1;
        }
        if i >= chars.len() {
            break;
        }

        let key_start = i;
        while i < chars.len() && chars[i] != '=' && chars[i] != ',' && !chars[i].is_whitespace() {
            i += 1;
        }
        let key: String = chars[key_start..i].iter().collect();

        while i < chars.len() && chars[i].is_whitespace() {
            i += 1;
        }
        if i >= chars.len() || chars[i] != '=' {
            // No value: this is the name of the next scheme, not a parameter.
            break;
        }
        i += 1;
        while i < chars.len() && chars[i].is_whitespace() {
            i += 1;
        }

        let mut value = String::new();
        if i < chars.len() && chars[i] == '"' {
            i += 1;
            while i < chars.len() && chars[i] != '"' {
                if chars[i] == '\\' && i + 1 < chars.len() {
                    i += 1;
                }
                value.push(chars[i]);
                i += 1;
            }
            i += 1; // the closing quote
        } else {
            while i < chars.len() && chars[i] != ',' {
                value.push(chars[i]);
                i += 1;
            }
            value = value.trim_end().to_string();
        }

        if !key.is_empty() {
            out.push((key, value));
        }
    }

    out
}

/// Builds the `Authorization: Digest …` header value.
///
/// `uri` is the request target exactly as it goes on the request line — path
/// and query, not the full URL — because that is what the server hashes.
///
/// `cnonce` and `nc` are supplied rather than generated here so the whole
/// computation stays deterministic and can be checked against the worked
/// example in RFC 7616.
pub fn authorization(
    challenge: &Challenge,
    username: &str,
    password: &str,
    method: &str,
    uri: &str,
    cnonce: &str,
    nc: u32,
) -> String {
    let algorithm = challenge.algorithm;

    let mut ha1 = algorithm.hash(&format!("{username}:{}:{password}", challenge.realm));
    if algorithm.is_session() {
        ha1 = algorithm.hash(&format!("{ha1}:{}:{cnonce}", challenge.nonce));
    }

    let ha2 = algorithm.hash(&format!("{method}:{uri}"));
    let nc_text = format!("{nc:08x}");

    let response = match challenge.qop {
        Some(Qop::Auth) => algorithm.hash(&format!(
            "{ha1}:{}:{nc_text}:{cnonce}:auth:{ha2}",
            challenge.nonce
        )),
        // RFC 2069: no counter, no client nonce.
        None => algorithm.hash(&format!("{ha1}:{}:{ha2}", challenge.nonce)),
    };

    let mut parts = vec![
        format!("username=\"{}\"", quote(username)),
        format!("realm=\"{}\"", quote(&challenge.realm)),
        format!("nonce=\"{}\"", quote(&challenge.nonce)),
        format!("uri=\"{}\"", quote(uri)),
    ];

    if challenge.qop.is_some() {
        parts.push(format!("algorithm={}", algorithm.name()));
        parts.push("qop=auth".to_string());
        parts.push(format!("nc={nc_text}"));
        parts.push(format!("cnonce=\"{}\"", quote(cnonce)));
    } else if challenge.algorithm != Algorithm::Md5 {
        // An RFC 2069 server never sent an algorithm, so echoing MD5 back at
        // one would be noise; anything else is worth stating.
        parts.push(format!("algorithm={}", algorithm.name()));
    }

    parts.push(format!("response=\"{response}\""));
    if let Some(opaque) = &challenge.opaque {
        parts.push(format!("opaque=\"{}\"", quote(opaque)));
    }

    format!("Digest {}", parts.join(", "))
}

/// Escapes what a quoted-string cannot hold literally.
fn quote(value: &str) -> String {
    value.replace('\\', "\\\\").replace('"', "\\\"")
}

#[cfg(test)]
mod tests {
    use super::*;

    // -----------------------------------------------------------------------
    // The worked example from RFC 7616 §3.9.1
    // -----------------------------------------------------------------------

    const RFC_HEADER: &str = concat!(
        "Digest realm=\"http-auth@example.org\", ",
        "qop=\"auth, auth-int\", ",
        "algorithm=MD5, ",
        "nonce=\"7ypf/xlj9XXwfDPEoM4URrv/xwf94BcCAzFZH4GiTo0v\", ",
        "opaque=\"FQhe/qaU925kfnzjCev0ciny7QMkPqMAFRtzCUYo5tdS\""
    );
    const RFC_CNONCE: &str = "f2/wE4q74E6zIJEtWaHKaf5wv/H5QzzpXusqGemxURZJ";

    fn response_of(header: &str) -> String {
        header
            .split(", ")
            .find_map(|part| part.strip_prefix("response=\""))
            .and_then(|value| value.strip_suffix('"'))
            .expect("a response parameter")
            .to_string()
    }

    #[test]
    fn matches_the_rfc_7616_md5_example() {
        let challenge = parse_challenge(RFC_HEADER).unwrap();
        let header = authorization(
            &challenge,
            "Mufasa",
            "Circle of Life",
            "GET",
            "/dir/index.html",
            RFC_CNONCE,
            1,
        );
        assert_eq!(response_of(&header), "8ca523f5e9506fed4657c9700eebdbec");
    }

    #[test]
    fn matches_the_rfc_7616_sha_256_example() {
        let challenge = parse_challenge(&RFC_HEADER.replace("algorithm=MD5", "algorithm=SHA-256")).unwrap();
        let header = authorization(
            &challenge,
            "Mufasa",
            "Circle of Life",
            "GET",
            "/dir/index.html",
            RFC_CNONCE,
            1,
        );
        assert_eq!(
            response_of(&header),
            "753927fa0e85d155564e2e272a28d1802ca10daf4496794697cf8db5856cb6c1"
        );
    }

    #[test]
    fn the_rfc_example_header_carries_every_parameter_the_server_needs() {
        let challenge = parse_challenge(RFC_HEADER).unwrap();
        let header = authorization(
            &challenge,
            "Mufasa",
            "Circle of Life",
            "GET",
            "/dir/index.html",
            RFC_CNONCE,
            1,
        );

        assert!(header.starts_with("Digest "));
        assert!(header.contains("username=\"Mufasa\""));
        assert!(header.contains("realm=\"http-auth@example.org\""));
        assert!(header.contains("uri=\"/dir/index.html\""));
        assert!(header.contains("qop=auth"));
        assert!(header.contains("nc=00000001"));
        assert!(header.contains(&format!("cnonce=\"{RFC_CNONCE}\"")));
        assert!(header.contains("opaque=\"FQhe/qaU925kfnzjCev0ciny7QMkPqMAFRtzCUYo5tdS\""));
    }

    #[test]
    fn the_password_never_appears_in_the_header() {
        let challenge = parse_challenge(RFC_HEADER).unwrap();
        let header = authorization(
            &challenge,
            "Mufasa",
            "Circle of Life",
            "GET",
            "/dir/index.html",
            RFC_CNONCE,
            1,
        );
        assert!(!header.contains("Circle of Life"));
    }

    // -----------------------------------------------------------------------
    // Parsing
    // -----------------------------------------------------------------------

    #[test]
    fn reads_the_fields_of_a_challenge() {
        let challenge = parse_challenge(RFC_HEADER).unwrap();
        assert_eq!(challenge.realm, "http-auth@example.org");
        assert_eq!(challenge.nonce, "7ypf/xlj9XXwfDPEoM4URrv/xwf94BcCAzFZH4GiTo0v");
        assert_eq!(challenge.algorithm, Algorithm::Md5);
        assert_eq!(challenge.qop, Some(Qop::Auth));
        assert!(!challenge.stale);
    }

    #[test]
    fn finds_the_digest_challenge_beside_another_scheme() {
        let header = "Basic realm=\"legacy\", Digest realm=\"api\", nonce=\"abc\"";
        let challenge = parse_challenge(header).unwrap();
        assert_eq!(challenge.realm, "api");
        assert_eq!(challenge.nonce, "abc");
    }

    #[test]
    fn a_quoted_value_may_contain_a_comma() {
        // `qop="auth, auth-int"` is the common case, and splitting the header
        // on commas is exactly how a parser gets it wrong.
        let challenge =
            parse_challenge("Digest realm=\"a, b\", nonce=\"n\", qop=\"auth, auth-int\"").unwrap();
        assert_eq!(challenge.realm, "a, b");
        assert_eq!(challenge.qop, Some(Qop::Auth));
    }

    #[test]
    fn an_escaped_quote_inside_a_value_survives() {
        let challenge = parse_challenge(r#"Digest realm="say \"hi\"", nonce="n""#).unwrap();
        assert_eq!(challenge.realm, r#"say "hi""#);
    }

    #[test]
    fn a_missing_algorithm_means_md5() {
        let challenge = parse_challenge("Digest realm=\"r\", nonce=\"n\"").unwrap();
        assert_eq!(challenge.algorithm, Algorithm::Md5);
        assert_eq!(challenge.qop, None, "no qop is the RFC 2069 shape");
    }

    #[test]
    fn a_basic_only_challenge_is_not_digest() {
        assert_eq!(
            parse_challenge("Basic realm=\"x\"").unwrap_err(),
            DigestError::NotDigest
        );
    }

    #[test]
    fn the_word_digest_inside_a_realm_is_not_a_scheme() {
        assert_eq!(
            parse_challenge("Basic realm=\"digestive\"").unwrap_err(),
            DigestError::NotDigest
        );
    }

    #[test]
    fn a_challenge_without_a_nonce_is_incomplete() {
        assert_eq!(
            parse_challenge("Digest realm=\"r\"").unwrap_err(),
            DigestError::Incomplete
        );
    }

    #[test]
    fn auth_int_alone_is_refused_rather_than_answered_wrongly() {
        let error = parse_challenge("Digest realm=\"r\", nonce=\"n\", qop=\"auth-int\"").unwrap_err();
        assert_eq!(error, DigestError::Unsupported("qop=auth-int".into()));
        assert!(error.message().contains("auth-int"));
    }

    #[test]
    fn an_unknown_hash_is_refused_rather_than_answered_with_md5() {
        let error = parse_challenge("Digest realm=\"r\", nonce=\"n\", algorithm=SHA-1").unwrap_err();
        assert!(matches!(error, DigestError::Unsupported(_)));
    }

    #[test]
    fn a_stale_nonce_is_reported() {
        let challenge = parse_challenge("Digest realm=\"r\", nonce=\"n\", stale=TRUE").unwrap();
        assert!(challenge.stale);
    }

    #[test]
    fn unquoted_values_are_read_too() {
        // Some servers omit the quotes the grammar allows them to omit.
        let challenge = parse_challenge("Digest realm=api, nonce=abc123, algorithm=MD5").unwrap();
        assert_eq!(challenge.realm, "api");
        assert_eq!(challenge.nonce, "abc123");
    }

    // -----------------------------------------------------------------------
    // The variants
    // -----------------------------------------------------------------------

    #[test]
    fn the_session_variant_folds_the_nonces_into_ha1() {
        let plain = parse_challenge("Digest realm=\"r\", nonce=\"n\", qop=\"auth\"").unwrap();
        let session =
            parse_challenge("Digest realm=\"r\", nonce=\"n\", qop=\"auth\", algorithm=MD5-sess")
                .unwrap();

        let a = authorization(&plain, "u", "p", "GET", "/x", "c", 1);
        let b = authorization(&session, "u", "p", "GET", "/x", "c", 1);
        assert_ne!(response_of(&a), response_of(&b));
        assert!(b.contains("algorithm=MD5-sess"));
    }

    #[test]
    fn the_rfc_2069_shape_sends_no_counter_and_no_client_nonce() {
        let challenge = parse_challenge("Digest realm=\"r\", nonce=\"n\"").unwrap();
        let header = authorization(&challenge, "u", "p", "GET", "/x", "c", 1);

        assert!(!header.contains("qop="));
        assert!(!header.contains("nc="));
        assert!(!header.contains("cnonce="));
        assert!(header.contains("response=\""));
    }

    #[test]
    fn the_counter_changes_the_response() {
        // A replayed nc is what a server rejects, so it has to be part of the
        // hash rather than decoration on the header.
        let challenge = parse_challenge("Digest realm=\"r\", nonce=\"n\", qop=\"auth\"").unwrap();
        let first = authorization(&challenge, "u", "p", "GET", "/x", "c", 1);
        let second = authorization(&challenge, "u", "p", "GET", "/x", "c", 2);
        assert_ne!(response_of(&first), response_of(&second));
        assert!(second.contains("nc=00000002"));
    }

    #[test]
    fn the_method_and_the_target_are_part_of_the_hash() {
        let challenge = parse_challenge("Digest realm=\"r\", nonce=\"n\", qop=\"auth\"").unwrap();
        let get = authorization(&challenge, "u", "p", "GET", "/x", "c", 1);
        let post = authorization(&challenge, "u", "p", "POST", "/x", "c", 1);
        let other = authorization(&challenge, "u", "p", "GET", "/y", "c", 1);

        assert_ne!(response_of(&get), response_of(&post));
        assert_ne!(response_of(&get), response_of(&other));
    }

    #[test]
    fn a_username_containing_a_quote_is_escaped() {
        let challenge = parse_challenge("Digest realm=\"r\", nonce=\"n\", qop=\"auth\"").unwrap();
        let header = authorization(&challenge, r#"a"b"#, "p", "GET", "/x", "c", 1);
        assert!(header.contains(r#"username="a\"b""#));
    }

    #[test]
    fn every_supported_algorithm_produces_a_hash_of_the_right_length() {
        for (name, length) in [
            ("MD5", 32),
            ("SHA-256", 64),
            ("SHA-512-256", 64),
        ] {
            let challenge =
                parse_challenge(&format!("Digest realm=\"r\", nonce=\"n\", qop=\"auth\", algorithm={name}"))
                    .unwrap();
            let header = authorization(&challenge, "u", "p", "GET", "/x", "c", 1);
            assert_eq!(response_of(&header).len(), length, "{name}");
        }
    }
}
