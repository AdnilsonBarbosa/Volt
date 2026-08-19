//! Proxy, client certificates and the trust store.
//!
//! Everything here shapes the `reqwest::Client` rather than an individual
//! request, so it is applied when a client is built and again whenever the
//! settings change. That is the whole reason the engine holds its clients
//! behind a lock instead of building them once.
//!
//! The parts that can go wrong without a network — a malformed proxy URL, a
//! certificate file that is not a certificate — are decided by pure functions
//! below, so the message a user sees is written and tested here rather than
//! inferred from whatever the TLS stack said.

use serde::{Deserialize, Serialize};

#[derive(Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProxyConfig {
    #[serde(default)]
    pub enabled: bool,
    /// `http://host:port`, or just `host:port`.
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub username: String,
    /// Blank in storage — the real value lives in the OS vault.
    #[serde(default)]
    pub password: String,
    /// Hosts that bypass the proxy, comma or space separated. `localhost` and
    /// `127.0.0.1` are always bypassed, whatever this says.
    #[serde(default)]
    pub bypass: String,
    /// Set by the UI when the user actually typed a new password.
    ///
    /// Without it, saving any other network setting would overwrite the stored
    /// password with the mask the form was showing.
    #[serde(default, skip_serializing)]
    pub password_dirty: bool,
}

/// Written by hand so a proxy password cannot reach a log line through a
/// derived `Debug` on anything that contains this.
impl std::fmt::Debug for ProxyConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ProxyConfig")
            .field("enabled", &self.enabled)
            .field("url", &self.url)
            .field("username", &self.username)
            .field("password", &if self.password.is_empty() { "<empty>" } else { "<redacted>" })
            .field("bypass", &self.bypass)
            .finish()
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TlsConfig {
    /// A PEM file holding the client certificate. May hold the private key
    /// too, in which case `client_key_path` is left empty.
    #[serde(default)]
    pub client_cert_path: String,
    #[serde(default)]
    pub client_key_path: String,
    /// Extra roots to trust, as a PEM bundle. Added to the system trust store
    /// rather than replacing it.
    #[serde(default)]
    pub ca_path: String,
    /// Accept any server certificate.
    ///
    /// Off by default and deliberately blunt to describe: it turns off the
    /// check that makes HTTPS mean anything. It exists because testing against
    /// a self-signed development server is a real need, and the alternative is
    /// users disabling TLS somewhere far worse.
    #[serde(default)]
    pub allow_invalid_certificates: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NetworkConfig {
    #[serde(default)]
    pub proxy: ProxyConfig,
    #[serde(default)]
    pub tls: TlsConfig,
}

impl NetworkConfig {
    /// Whether anything here changes how a client is built.
    pub fn is_default(&self) -> bool {
        *self == NetworkConfig::default()
    }
}

/// Completes a proxy address the user typed.
///
/// `proxy.corp:3128` is what people write and what every other tool accepts,
/// so it is completed to a URL rather than rejected.
pub fn normalise_proxy_url(input: &str) -> Result<String, String> {
    let text = input.trim();
    if text.is_empty() {
        return Err("The proxy address is empty.".into());
    }

    let with_scheme = if text.contains("://") {
        text.to_string()
    } else {
        format!("http://{text}")
    };

    let parsed = reqwest::Url::parse(&with_scheme)
        .map_err(|_| format!("\"{text}\" is not a valid proxy address."))?;

    match parsed.scheme() {
        "http" | "https" | "socks5" | "socks5h" => {}
        other => return Err(format!("A {other} proxy is not supported. Use http, https or socks5.")),
    }
    if parsed.host_str().unwrap_or_default().is_empty() {
        return Err(format!("\"{text}\" has no host."));
    }

    Ok(with_scheme)
}

/// The bypass list in the form reqwest wants: comma separated, no blanks.
///
/// Loopback is always added. A proxy that swallows requests to a local
/// development server is the single most common way this setting goes wrong,
/// and no one ever means to proxy `localhost`.
pub fn bypass_list(input: &str) -> String {
    let mut hosts: Vec<String> = vec!["localhost".into(), "127.0.0.1".into(), "::1".into()];

    for host in input.split([',', ';', ' ', '\t', '\n']) {
        let host = host.trim();
        if host.is_empty() {
            continue;
        }
        if !hosts.iter().any(|existing| existing == host) {
            hosts.push(host.to_string());
        }
    }

    hosts.join(",")
}

/// Reads a PEM file, saying which file failed rather than only that one did.
fn read_pem(path: &str, what: &str) -> Result<Vec<u8>, String> {
    let bytes = std::fs::read(path).map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => format!("The {what} was not found: {path}"),
        std::io::ErrorKind::PermissionDenied => {
            format!("Fogo is not allowed to read the {what}: {path}")
        }
        _ => format!("The {what} could not be read: {path}"),
    })?;

    // Checked before the TLS stack sees it, because "invalid identity" says
    // nothing about the file having been a .pfx all along.
    if !bytes.windows(11).any(|w| w == b"-----BEGIN ") {
        return Err(format!(
            "The {what} is not in PEM format: {path}. Convert a .pfx or .p12 file to PEM first."
        ));
    }

    Ok(bytes)
}

/// Builds the client identity from the configured certificate files.
pub fn identity(config: &TlsConfig) -> Result<Option<reqwest::Identity>, String> {
    let cert_path = config.client_cert_path.trim();
    if cert_path.is_empty() {
        return Ok(None);
    }

    let mut pem = read_pem(cert_path, "client certificate")?;

    let key_path = config.client_key_path.trim();
    if !key_path.is_empty() {
        // Two files, joined: the PEM parser wants the key and the certificate
        // in one buffer, in either order.
        let mut key = read_pem(key_path, "client private key")?;
        pem.push(b'\n');
        pem.append(&mut key);
    }

    reqwest::Identity::from_pem(&pem)
        .map(Some)
        .map_err(|_| {
            format!(
                "The client certificate could not be used: {cert_path}. \
                 It must be a PEM file containing both the certificate and its private key."
            )
        })
}

/// Extra roots to trust, read from a PEM bundle.
pub fn extra_roots(config: &TlsConfig) -> Result<Vec<reqwest::Certificate>, String> {
    let path = config.ca_path.trim();
    if path.is_empty() {
        return Ok(Vec::new());
    }

    let pem = read_pem(path, "certificate authority bundle")?;
    reqwest::Certificate::from_pem_bundle(&pem)
        .map_err(|_| format!("The certificate authority bundle could not be read: {path}"))
}

/// Applies a configuration to a client under construction.
///
/// Returns the reason as a sentence rather than a TLS error, because the user
/// chose a file and the useful answer names that file.
pub fn apply(
    mut builder: reqwest::ClientBuilder,
    config: &NetworkConfig,
) -> Result<reqwest::ClientBuilder, String> {
    if config.proxy.enabled {
        let url = normalise_proxy_url(&config.proxy.url)?;
        let mut proxy = reqwest::Proxy::all(&url)
            .map_err(|_| format!("The proxy could not be used: {url}"))?;

        if !config.proxy.username.trim().is_empty() {
            proxy = proxy.basic_auth(config.proxy.username.trim(), &config.proxy.password);
        }
        proxy = proxy.no_proxy(reqwest::NoProxy::from_string(&bypass_list(&config.proxy.bypass)));

        builder = builder.proxy(proxy);
    } else {
        // Explicitly off, rather than falling back to the environment: a stale
        // HTTP_PROXY in the user's shell is not something they chose here.
        builder = builder.no_proxy();
    }

    for certificate in extra_roots(&config.tls)? {
        builder = builder.add_root_certificate(certificate);
    }

    if let Some(identity) = identity(&config.tls)? {
        builder = builder.identity(identity);
    }

    if config.tls.allow_invalid_certificates {
        crate::log_warn!(
            "http",
            "TLS certificate verification is disabled — responses cannot be trusted"
        );
        builder = builder.danger_accept_invalid_certs(true);
    }

    Ok(builder)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_bare_host_and_port_becomes_a_url() {
        assert_eq!(normalise_proxy_url("proxy.corp:3128").unwrap(), "http://proxy.corp:3128");
    }

    #[test]
    fn a_full_url_is_kept() {
        assert_eq!(
            normalise_proxy_url("https://proxy.corp:8443").unwrap(),
            "https://proxy.corp:8443"
        );
        assert_eq!(
            normalise_proxy_url("socks5://127.0.0.1:1080").unwrap(),
            "socks5://127.0.0.1:1080"
        );
    }

    #[test]
    fn surrounding_whitespace_is_ignored() {
        assert_eq!(normalise_proxy_url("  proxy:3128 ").unwrap(), "http://proxy:3128");
    }

    #[test]
    fn an_empty_proxy_address_is_refused() {
        assert!(normalise_proxy_url("   ").unwrap_err().contains("empty"));
    }

    #[test]
    fn an_unsupported_scheme_is_named_in_the_message() {
        let error = normalise_proxy_url("ftp://proxy.corp").unwrap_err();
        assert!(error.contains("ftp"), "got {error}");
    }

    #[test]
    fn loopback_always_bypasses_the_proxy() {
        // A proxy that swallows requests to a local development server is the
        // most common way this setting goes wrong.
        let list = bypass_list("");
        assert!(list.contains("localhost"));
        assert!(list.contains("127.0.0.1"));
        assert!(list.contains("::1"));
    }

    #[test]
    fn the_bypass_list_accepts_the_separators_people_actually_use() {
        let list = bypass_list("api.internal, *.corp\nbuild-server;10.0.0.1");
        for host in ["api.internal", "*.corp", "build-server", "10.0.0.1"] {
            assert!(list.contains(host), "{host} missing from {list}");
        }
        assert!(!list.contains(",,"), "no empty entries: {list}");
    }

    #[test]
    fn a_host_is_not_repeated() {
        let list = bypass_list("localhost, localhost, api.internal");
        assert_eq!(list.matches("localhost").count(), 1);
    }

    #[test]
    fn a_default_configuration_changes_nothing() {
        assert!(NetworkConfig::default().is_default());

        let mut config = NetworkConfig::default();
        config.proxy.enabled = true;
        assert!(!config.is_default());
    }

    #[test]
    fn no_certificate_configured_means_no_identity() {
        assert!(identity(&TlsConfig::default()).unwrap().is_none());
        assert!(extra_roots(&TlsConfig::default()).unwrap().is_empty());
    }

    #[test]
    fn a_missing_certificate_file_is_named_in_the_message() {
        let config = TlsConfig {
            client_cert_path: "C:/definitely/not/here.pem".into(),
            ..Default::default()
        };
        let error = identity(&config).unwrap_err();
        assert!(error.contains("not found"), "got {error}");
        assert!(error.contains("here.pem"));
    }

    #[test]
    fn a_pfx_file_is_refused_with_advice_rather_than_a_tls_error() {
        // A .pfx is what Windows hands out, and "invalid identity" would send
        // the reader looking at the wrong thing entirely.
        let path = std::env::temp_dir().join(format!("fogo-test-{}.pfx", std::process::id()));
        std::fs::write(&path, [0x30, 0x82, 0x04, 0x00]).unwrap();

        let config = TlsConfig {
            client_cert_path: path.to_string_lossy().into_owned(),
            ..Default::default()
        };
        let error = identity(&config).unwrap_err();

        assert!(error.contains("PEM"), "got {error}");
        assert!(error.contains(".pfx"), "got {error}");
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn a_proxy_password_never_appears_in_a_debug_print() {
        let config = ProxyConfig {
            enabled: true,
            url: "http://proxy:3128".into(),
            username: "fogo".into(),
            password: "s3cret".into(),
            bypass: String::new(),
            password_dirty: false,
        };
        let printed = format!("{config:?}");
        assert!(!printed.contains("s3cret"));
        assert!(printed.contains("<redacted>"));
    }

    #[test]
    fn a_default_configuration_builds_a_client() {
        let builder = apply(reqwest::Client::builder(), &NetworkConfig::default());
        assert!(builder.is_ok());
        assert!(builder.unwrap().build().is_ok());
    }

    #[test]
    fn a_proxy_configuration_builds_a_client() {
        let config = NetworkConfig {
            proxy: ProxyConfig {
                enabled: true,
                url: "proxy.corp:3128".into(),
                username: "fogo".into(),
                password: "s3cret".into(),
                bypass: "api.internal".into(),
                password_dirty: false,
            },
            ..Default::default()
        };
        assert!(apply(reqwest::Client::builder(), &config).unwrap().build().is_ok());
    }

    #[test]
    fn a_broken_proxy_address_stops_the_client_from_being_built() {
        let config = NetworkConfig {
            proxy: ProxyConfig {
                enabled: true,
                url: "not a url at all".into(),
                ..Default::default()
            },
            ..Default::default()
        };
        assert!(apply(reqwest::Client::builder(), &config).is_err());
    }

    #[test]
    fn a_disabled_proxy_is_off_rather_than_left_to_the_environment() {
        // A stale HTTP_PROXY in the user's shell is not a choice they made in
        // Fogo, and silently honouring it is how requests vanish.
        let config = NetworkConfig::default();
        assert!(!config.proxy.enabled);
        assert!(apply(reqwest::Client::builder(), &config).unwrap().build().is_ok());
    }
}
