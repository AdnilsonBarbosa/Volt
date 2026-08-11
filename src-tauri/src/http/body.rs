//! Deciding what a response body is, and what it should be called.
//!
//! Pure functions over bytes and headers, so every rule below is directly
//! testable and none of it depends on the network.
//!
//! The guiding rule: **the bytes are never altered**. Classification only
//! decides which viewer the frontend opens. A body that cannot be shown as
//! text is still saved out byte for byte.

use crate::http::types::BodyKind;

/// Magic numbers, checked before any header.
///
/// A `Content-Type` is a claim, and servers get it wrong constantly — Laravel
/// returning `text/html` for a generated report, or a proxy defaulting to
/// `application/octet-stream`. The first bytes of the file do not lie.
const PDF_MAGIC: &[u8] = b"%PDF-";
const PNG_MAGIC: &[u8] = &[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
const GIF_MAGIC: &[u8] = b"GIF8";
const JPEG_MAGIC: &[u8] = &[0xFF, 0xD8, 0xFF];
const WEBP_RIFF: &[u8] = b"RIFF";
const WEBP_TAG: &[u8] = b"WEBP";

fn starts_with(bytes: &[u8], magic: &[u8]) -> bool {
    bytes.len() >= magic.len() && &bytes[..magic.len()] == magic
}

fn is_pdf(bytes: &[u8]) -> bool {
    // Some generators emit a byte-order mark or stray whitespace first, so the
    // marker is looked for just past the start rather than only at offset 0.
    let window = &bytes[..bytes.len().min(1024)];
    window
        .windows(PDF_MAGIC.len())
        .take(64)
        .any(|w| w == PDF_MAGIC)
}

fn is_image(bytes: &[u8]) -> bool {
    if starts_with(bytes, PNG_MAGIC)
        || starts_with(bytes, GIF_MAGIC)
        || starts_with(bytes, JPEG_MAGIC)
    {
        return true;
    }
    // WEBP is a RIFF container with the tag at offset 8.
    starts_with(bytes, WEBP_RIFF) && bytes.len() >= 12 && &bytes[8..12] == WEBP_TAG
}

/// The media type, without parameters, lowercased.
fn essence(content_type: Option<&str>) -> String {
    content_type
        .unwrap_or_default()
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase()
}

/// Classifies a body.
///
/// Content sniffing wins over the declared type, then the declared type is
/// consulted, and only then does a UTF-8 check decide whether the bytes can be
/// shown as text.
pub fn classify(bytes: &[u8], content_type: Option<&str>) -> BodyKind {
    if bytes.is_empty() {
        return BodyKind::Text;
    }

    if is_pdf(bytes) {
        return BodyKind::Pdf;
    }
    if is_image(bytes) {
        return BodyKind::Image;
    }

    let media = essence(content_type);
    if media == "application/pdf" {
        // Claimed as PDF but without the marker: it will not render, and the
        // viewer says so rather than showing bytes.
        return BodyKind::Pdf;
    }
    if media.starts_with("image/") {
        return BodyKind::Image;
    }

    // Text is the default, but only if the bytes really are text: a lossy
    // decode would replace every unmapped byte with U+FFFD and quietly ruin
    // the payload.
    if std::str::from_utf8(bytes).is_ok() {
        BodyKind::Text
    } else {
        BodyKind::Binary
    }
}

/// Reads the filename a server suggested.
///
/// Handles both `filename="report.pdf"` and the RFC 5987 `filename*=UTF-8''…`
/// form, preferring the latter when both are present because it can carry
/// non-ASCII names.
pub fn filename_from_disposition(disposition: Option<&str>) -> Option<String> {
    let raw = disposition?;

    if let Some(extended) = find_param(raw, "filename*") {
        if let Some(decoded) = decode_ext_value(&extended) {
            return sanitize(&decoded);
        }
    }

    find_param(raw, "filename").and_then(|value| sanitize(&value))
}

/// Finds `key=value` in a header, honouring quotes.
fn find_param(header: &str, key: &str) -> Option<String> {
    for part in header.split(';') {
        // The first segment is the disposition itself — `attachment`, with no
        // `=` in it. Skipping it is the point; returning early is not.
        let Some((name, value)) = part.trim().split_once('=') else {
            continue;
        };
        if !name.trim().eq_ignore_ascii_case(key) {
            continue;
        }
        let value = value.trim();
        let unquoted = value
            .strip_prefix('"')
            .and_then(|v| v.strip_suffix('"'))
            .unwrap_or(value);
        return Some(unquoted.to_string());
    }
    None
}

/// `UTF-8''report%20final.pdf` → `report final.pdf`.
fn decode_ext_value(value: &str) -> Option<String> {
    let mut parts = value.splitn(3, '\'');
    let charset = parts.next()?.to_ascii_lowercase();
    let _language = parts.next()?;
    let encoded = parts.next()?;

    if charset != "utf-8" && charset != "us-ascii" && !charset.is_empty() {
        return None;
    }

    let bytes = percent_decode(encoded);
    String::from_utf8(bytes).ok()
}

fn percent_decode(input: &str) -> Vec<u8> {
    let raw = input.as_bytes();
    let mut out = Vec::with_capacity(raw.len());
    let mut i = 0;

    while i < raw.len() {
        if raw[i] == b'%' && i + 2 < raw.len() {
            let hex = std::str::from_utf8(&raw[i + 1..i + 3]).ok();
            if let Some(byte) = hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(byte);
                i += 3;
                continue;
            }
        }
        out.push(raw[i]);
        i += 1;
    }
    out
}

/// Strips any path a header tried to smuggle in.
///
/// A `Content-Disposition` is attacker-controlled in the general case, and
/// this name reaches a Save dialog. `../../etc/passwd` must become `passwd`.
fn sanitize(name: &str) -> Option<String> {
    let base = name
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(name)
        .trim()
        .trim_matches('.')
        .trim();

    if base.is_empty() {
        return None;
    }

    let cleaned: String = base
        .chars()
        .filter(|c| !matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*' | '\0'))
        .take(120)
        .collect();

    let cleaned = cleaned.trim().to_string();
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

/// A name to save under when the server suggested none.
pub fn fallback_filename(kind: BodyKind, url: &str) -> String {
    // The last path segment is usually meaningful — `/reports/2026/summary`.
    // The host is not: `https://api.dev/` must not save as `api.dev`.
    let path = url.split('?').next().unwrap_or(url);
    let after_scheme = path.split("://").nth(1).unwrap_or(path);
    let from_url = after_scheme
        .split_once('/')
        .map(|(_host, rest)| rest)
        .unwrap_or("")
        .rsplit('/')
        .find(|segment| !segment.is_empty())
        .and_then(sanitize);

    let extension = match kind {
        BodyKind::Pdf => "pdf",
        BodyKind::Image => "img",
        BodyKind::Text => "txt",
        BodyKind::Binary => "bin",
    };

    match from_url {
        Some(name) if name.contains('.') => name,
        Some(name) => format!("{name}.{extension}"),
        None => format!("response.{extension}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pdf_is_recognised_by_its_marker() {
        assert_eq!(classify(b"%PDF-1.7\n...", None), BodyKind::Pdf);
    }

    #[test]
    fn a_pdf_wins_over_a_wrong_content_type() {
        // Laravel serving a report as text/html is exactly this case.
        assert_eq!(
            classify(b"%PDF-1.4 body", Some("text/html; charset=utf-8")),
            BodyKind::Pdf
        );
    }

    #[test]
    fn a_pdf_marker_after_a_byte_order_mark_still_counts() {
        let mut bytes = vec![0xEF, 0xBB, 0xBF];
        bytes.extend_from_slice(b"%PDF-1.5");
        assert_eq!(classify(&bytes, None), BodyKind::Pdf);
    }

    #[test]
    fn a_content_type_of_pdf_is_trusted_when_the_marker_is_missing() {
        // Reported as a PDF so the viewer can say it cannot render it, rather
        // than dumping bytes into a text pane.
        assert_eq!(classify(b"not really a pdf", Some("application/pdf")), BodyKind::Pdf);
    }

    #[test]
    fn images_are_recognised_by_their_magic_numbers() {
        assert_eq!(classify(PNG_MAGIC, None), BodyKind::Image);
        assert_eq!(classify(&[0xFF, 0xD8, 0xFF, 0xE0], None), BodyKind::Image);
        assert_eq!(classify(b"GIF89a", None), BodyKind::Image);

        let mut webp = b"RIFF".to_vec();
        webp.extend_from_slice(&[0, 0, 0, 0]);
        webp.extend_from_slice(b"WEBP");
        assert_eq!(classify(&webp, None), BodyKind::Image);
    }

    #[test]
    fn riff_that_is_not_webp_is_not_an_image() {
        // A real WAV carries sample data, which is not valid UTF-8.
        let mut wav = b"RIFF".to_vec();
        wav.extend_from_slice(&[0, 0, 0, 0]);
        wav.extend_from_slice(b"WAVE");
        wav.extend_from_slice(&[0xFF, 0xFE, 0x80]);
        assert_eq!(classify(&wav, None), BodyKind::Binary);
    }

    #[test]
    fn json_is_text() {
        assert_eq!(
            classify(br#"{"ok":true}"#, Some("application/json")),
            BodyKind::Text
        );
    }

    #[test]
    fn text_is_decided_by_the_bytes_not_the_header() {
        // Invalid UTF-8 declared as JSON is still binary: decoding it would
        // replace bytes with U+FFFD and destroy the payload.
        assert_eq!(
            classify(&[0xFF, 0xFE, 0x00, 0x01], Some("application/json")),
            BodyKind::Binary
        );
    }

    #[test]
    fn an_empty_body_is_text() {
        assert_eq!(classify(b"", Some("application/pdf")), BodyKind::Text);
    }

    #[test]
    fn utf8_text_with_accents_stays_text() {
        assert_eq!(classify("Pedido Equivalência".as_bytes(), None), BodyKind::Text);
    }

    // -----------------------------------------------------------------------
    // Filenames
    // -----------------------------------------------------------------------

    #[test]
    fn reads_a_quoted_filename() {
        assert_eq!(
            filename_from_disposition(Some(r#"attachment; filename="report.pdf""#)),
            Some("report.pdf".into())
        );
    }

    #[test]
    fn reads_an_unquoted_filename() {
        assert_eq!(
            filename_from_disposition(Some("inline; filename=report.pdf")),
            Some("report.pdf".into())
        );
    }

    #[test]
    fn prefers_the_extended_form_which_can_carry_accents() {
        let header = "attachment; filename=\"certificado.pdf\"; filename*=UTF-8''certificado%20equival%C3%AAncia.pdf";
        assert_eq!(
            filename_from_disposition(Some(header)),
            Some("certificado equivalência.pdf".into())
        );
    }

    #[test]
    fn strips_any_path_a_header_tries_to_smuggle_in() {
        assert_eq!(
            filename_from_disposition(Some(r#"attachment; filename="../../etc/passwd""#)),
            Some("passwd".into())
        );
        assert_eq!(
            filename_from_disposition(Some(r#"attachment; filename="C:\windows\system32\x.dll""#)),
            Some("x.dll".into())
        );
    }

    #[test]
    fn drops_characters_a_filesystem_would_refuse() {
        // Removed rather than replaced: the name stays close to what the
        // server meant, and no filesystem will refuse it.
        assert_eq!(
            filename_from_disposition(Some(r#"attachment; filename="re<port>:x.pdf""#)),
            Some("reportx.pdf".into())
        );
    }

    #[test]
    fn reports_no_name_rather_than_an_empty_one() {
        assert_eq!(filename_from_disposition(None), None);
        assert_eq!(filename_from_disposition(Some("attachment")), None);
        assert_eq!(filename_from_disposition(Some(r#"attachment; filename="""#)), None);
        assert_eq!(filename_from_disposition(Some(r#"attachment; filename="..""#)), None);
    }

    #[test]
    fn falls_back_to_the_last_url_segment() {
        assert_eq!(
            fallback_filename(BodyKind::Pdf, "https://api.dev/reports/summary"),
            "summary.pdf"
        );
        assert_eq!(
            fallback_filename(BodyKind::Pdf, "https://api.dev/reports/summary.pdf?v=2"),
            "summary.pdf"
        );
        assert_eq!(fallback_filename(BodyKind::Binary, "https://api.dev/"), "response.bin");
    }
}
