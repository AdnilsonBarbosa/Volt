//! Binary responses: PDFs, images and anything else that is not text.
//!
//! The property being defended here is integrity. A response body must reach
//! disk exactly as the server sent it — every byte, in order. Before this
//! existed the engine ran every body through `String::from_utf8_lossy`, which
//! silently replaced each unmapped byte with U+FFFD and made a saved PDF
//! unopenable. These tests would fail on that version.

use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use fogo_lib::http::body::{classify, fallback_filename, filename_from_disposition};
use fogo_lib::http::engine::Engine;
use fogo_lib::http::types::{BodyKind, BodySpec, BodyType, RequestSpec};

// ---------------------------------------------------------------------------
// A server that answers with exact bytes
// ---------------------------------------------------------------------------

/// Serves one fixed body with one fixed set of headers.
async fn binary_server(body: Vec<u8>, headers: Vec<(&'static str, String)>) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();

    tokio::spawn(async move {
        loop {
            let Ok((mut sock, _)) = listener.accept().await else {
                break;
            };
            let body = body.clone();
            let headers = headers.clone();

            tokio::spawn(async move {
                let mut buf = vec![0u8; 65536];
                if sock.read(&mut buf).await.is_err() {
                    return;
                }

                let mut head = format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n",
                    body.len()
                );
                for (key, value) in &headers {
                    head.push_str(&format!("{key}: {value}\r\n"));
                }
                head.push_str("\r\n");

                let mut out = head.into_bytes();
                out.extend_from_slice(&body);
                let _ = sock.write_all(&out).await;
                let _ = sock.shutdown().await;
            });
        }
    });

    addr.to_string()
}

fn spec(url: &str) -> RequestSpec {
    RequestSpec {
        id: format!("bin-{url}"),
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
        timeout_ms: Some(10_000),
        follow_redirects: Some(true),
        digest: None,
    }
}

fn sha256(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("{:x}", hasher.finalize())
}

/// A small but structurally valid PDF, including bytes that are not valid
/// UTF-8 — which is the whole point of the exercise.
fn sample_pdf() -> Vec<u8> {
    let mut pdf = b"%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n".to_vec();
    // A binary stream: 0x80..0xFF never decodes as standalone UTF-8.
    pdf.extend_from_slice(b"stream\n");
    pdf.extend((0u8..=255u8).rev());
    pdf.extend_from_slice(b"\nendstream\n%%EOF\n");
    pdf
}

// ---------------------------------------------------------------------------
// Integrity
// ---------------------------------------------------------------------------

#[tokio::test]
async fn a_pdf_survives_the_round_trip_byte_for_byte() {
    let pdf = sample_pdf();
    let expected = sha256(&pdf);

    let addr = binary_server(
        pdf.clone(),
        vec![("Content-Type", "application/pdf".into())],
    )
    .await;

    let engine = Engine::new();
    let request = spec(&format!("http://{addr}/report.pdf"));
    let id = request.id.clone();
    let res = engine.execute(request).await;

    assert!(res.error.is_none(), "unexpected error: {:?}", res.error);
    assert_eq!(res.body_kind, BodyKind::Pdf);
    assert_eq!(res.body_bytes, pdf.len() as u64);

    let stored = engine.bodies.get(&id).expect("the bytes must be kept");
    assert_eq!(sha256(&stored), expected, "the saved bytes must match exactly");
    assert_eq!(stored, pdf);
}

#[tokio::test]
async fn a_binary_body_is_never_decoded_into_the_text_field() {
    // The old behaviour: `from_utf8_lossy` filled `body` with replacement
    // characters. Sending that to the frontend invites it to be saved back out
    // as a broken file, so it is left empty instead.
    let addr = binary_server(
        sample_pdf(),
        vec![("Content-Type", "application/pdf".into())],
    )
    .await;

    let res = Engine::new().execute(spec(&format!("http://{addr}/x.pdf"))).await;

    assert_eq!(res.body, "", "a binary body must not be decoded as text");
    assert!(!res.body.contains('\u{FFFD}'));
}

#[tokio::test]
async fn a_json_body_still_arrives_as_text() {
    let addr = binary_server(
        br#"{"ok":true}"#.to_vec(),
        vec![("Content-Type", "application/json".into())],
    )
    .await;

    let request = spec(&format!("http://{addr}/api"));
    let id = request.id.clone();
    let engine = Engine::new();
    let res = engine.execute(request).await;

    assert_eq!(res.body_kind, BodyKind::Text);
    assert_eq!(res.body, r#"{"ok":true}"#);
    // Text needs no byte store: the string is the whole content.
    assert!(engine.bodies.get(&id).is_none());
}

#[tokio::test]
async fn a_pdf_is_recognised_even_when_the_server_mislabels_it() {
    // `return response($pdf)` without an explicit header is common in Laravel.
    let pdf = sample_pdf();
    let addr = binary_server(pdf.clone(), vec![("Content-Type", "text/html".into())]).await;

    let res = Engine::new().execute(spec(&format!("http://{addr}/report"))).await;

    assert_eq!(res.body_kind, BodyKind::Pdf, "the marker beats the header");
}

#[tokio::test]
async fn an_attachment_is_previewable_and_keeps_its_name() {
    // `response()->download()` sends `attachment`. That is a hint about intent,
    // not an instruction to hide the content.
    let pdf = sample_pdf();
    let addr = binary_server(
        pdf,
        vec![
            ("Content-Type", "application/pdf".into()),
            (
                "Content-Disposition",
                r#"attachment; filename="certificado.pdf""#.into(),
            ),
        ],
    )
    .await;

    let res = Engine::new().execute(spec(&format!("http://{addr}/d"))).await;

    assert_eq!(res.body_kind, BodyKind::Pdf);
    assert_eq!(res.filename.as_deref(), Some("certificado.pdf"));
}

#[tokio::test]
async fn an_inline_disposition_works_the_same_way() {
    // `response()->file()` sends `inline`.
    let addr = binary_server(
        sample_pdf(),
        vec![
            ("Content-Type", "application/pdf".into()),
            ("Content-Disposition", "inline; filename=report.pdf".into()),
        ],
    )
    .await;

    let res = Engine::new().execute(spec(&format!("http://{addr}/f"))).await;

    assert_eq!(res.body_kind, BodyKind::Pdf);
    assert_eq!(res.filename.as_deref(), Some("report.pdf"));
}

#[tokio::test]
async fn a_pdf_without_a_filename_falls_back_to_the_url() {
    let addr = binary_server(
        sample_pdf(),
        vec![("Content-Type", "application/pdf".into())],
    )
    .await;

    let res = Engine::new()
        .execute(spec(&format!("http://{addr}/reports/summary")))
        .await;

    assert_eq!(res.filename, None, "the server suggested none");
    assert_eq!(
        fallback_filename(res.body_kind, &res.final_url),
        "summary.pdf"
    );
}

#[tokio::test]
async fn an_image_is_recognised_and_kept() {
    // A one-pixel PNG, header and all.
    let png: Vec<u8> = vec![
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1F,
        0x15, 0xC4, 0x89,
    ];
    let expected = sha256(&png);

    let addr = binary_server(png.clone(), vec![("Content-Type", "image/png".into())]).await;
    let request = spec(&format!("http://{addr}/pixel.png"));
    let id = request.id.clone();

    let engine = Engine::new();
    let res = engine.execute(request).await;

    assert_eq!(res.body_kind, BodyKind::Image);
    assert_eq!(sha256(&engine.bodies.get(&id).unwrap()), expected);
}

#[tokio::test]
async fn an_unknown_binary_type_is_kept_without_a_viewer() {
    let zip = vec![0x50, 0x4B, 0x03, 0x04, 0x00, 0xFF, 0xFE, 0x01];
    let addr = binary_server(zip.clone(), vec![("Content-Type", "application/zip".into())]).await;
    let request = spec(&format!("http://{addr}/archive.zip"));
    let id = request.id.clone();

    let engine = Engine::new();
    let res = engine.execute(request).await;

    assert_eq!(res.body_kind, BodyKind::Binary);
    assert_eq!(engine.bodies.get(&id), Some(zip));
}

#[tokio::test]
async fn an_invalid_pdf_is_still_reported_as_a_pdf_so_the_viewer_can_say_so() {
    // Declared as a PDF but not one. The viewer explains it cannot render it;
    // Save As still works, because the bytes are whatever the server sent.
    let junk = vec![0x00, 0x01, 0x02, 0xFF, 0xFE];
    let addr = binary_server(junk.clone(), vec![("Content-Type", "application/pdf".into())]).await;
    let request = spec(&format!("http://{addr}/broken.pdf"));
    let id = request.id.clone();

    let engine = Engine::new();
    let res = engine.execute(request).await;

    assert_eq!(res.body_kind, BodyKind::Pdf);
    assert_eq!(engine.bodies.get(&id), Some(junk));
}

// ---------------------------------------------------------------------------
// Classification, without a server
// ---------------------------------------------------------------------------

#[test]
fn classification_covers_the_shapes_a_report_endpoint_returns() {
    assert_eq!(classify(b"%PDF-1.7", None), BodyKind::Pdf);
    assert_eq!(classify(b"{}", Some("application/json")), BodyKind::Text);
    assert_eq!(classify(&[0xFF, 0xD8, 0xFF], None), BodyKind::Image);
    assert_eq!(classify(&[0x00, 0xFF], None), BodyKind::Binary);
}

#[test]
fn a_disposition_cannot_smuggle_a_path_into_the_save_dialog() {
    assert_eq!(
        filename_from_disposition(Some(r#"attachment; filename="../../secrets.env""#)),
        Some("secrets.env".into())
    );
}
