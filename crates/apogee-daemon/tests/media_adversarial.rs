use apogee_daemon::media::{ByteRangeSpec, build_media_response, parse_byte_range};
use axum::http::{StatusCode, header};
use axum::response::Response;
use futures_util::StreamExt;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};

const FOUR_MIB: u64 = 4 * 1024 * 1024;
const STREAM_CHUNK_LIMIT: usize = 64 * 1024;

fn unique_temp_dir(label: &str) -> PathBuf {
    static COUNTER: AtomicUsize = AtomicUsize::new(0);
    let n = COUNTER.fetch_add(1, Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!(
        "apogee-media-adv-{label}-{}-{n}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("create temp test dir");
    dir
}

/// Deterministic position-dependent byte pattern so any offset mismatch, duplication,
/// or silent truncation is immediately caught.
fn deterministic_payload(len: usize) -> Vec<u8> {
    (0..len)
        .map(|i| {
            let v = i
                .wrapping_mul(131)
                .wrapping_add((i >> 8).wrapping_mul(17))
                .wrapping_add((i >> 16).wrapping_mul(7));
            (v & 0xff) as u8
        })
        .collect()
}

async fn read_body_and_max_chunk(resp: Response) -> (Vec<u8>, usize) {
    let mut stream = resp.into_body().into_data_stream();
    let mut out = Vec::new();
    let mut max_chunk = 0usize;
    while let Some(chunk) = stream.next().await {
        let bytes = chunk.expect("media body stream chunk must not error");
        max_chunk = max_chunk.max(bytes.len());
        out.extend_from_slice(&bytes);
    }
    (out, max_chunk)
}

#[tokio::test]
async fn omitted_range_on_over_8mib_file_streams_full_200_ok_without_truncation() {
    let dir = unique_temp_dir("full-9mib");
    let file_path = dir.join("wallpaper-4k.png");
    let total_len: usize = 9 * 1024 * 1024 + 12_345; // > 8 MiB and non-chunk-aligned
    let payload = deterministic_payload(total_len);
    std::fs::write(&file_path, &payload).expect("write 9 MiB temp file");

    let resp = build_media_response(&file_path, None).await;
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(
        resp.headers()
            .get(header::CONTENT_LENGTH)
            .and_then(|v| v.to_str().ok()),
        Some(total_len.to_string().as_str()),
        "Content-Length MUST equal full file byte length"
    );
    assert_eq!(
        resp.headers()
            .get(header::ACCEPT_RANGES)
            .and_then(|v| v.to_str().ok()),
        Some("bytes")
    );
    assert!(
        resp.headers().get(header::CONTENT_RANGE).is_none(),
        "200 OK full response must not carry Content-Range"
    );
    assert_eq!(
        resp.headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok()),
        Some("image/png")
    );

    let (body, max_chunk) = read_body_and_max_chunk(resp).await;
    let _ = std::fs::remove_dir_all(&dir);

    assert!(
        max_chunk > 0 && max_chunk <= STREAM_CHUNK_LIMIT,
        "expected constant-memory <= 64 KiB streaming chunks, saw max chunk {max_chunk} bytes"
    );
    assert_eq!(
        body.len(),
        payload.len(),
        "full 200 OK response MUST NOT truncate files > 8 MiB"
    );
    assert_eq!(body, payload, "streamed bytes MUST match file contents intact");
}

#[tokio::test]
async fn empty_file_returns_200_with_zero_length_or_416_on_range() {
    let dir = unique_temp_dir("empty");
    let file_path = dir.join("empty.bin");
    std::fs::write(&file_path, b"").expect("write 0-byte temp file");

    // Unit-level range checks on 0-byte length
    assert_eq!(parse_byte_range(None, 0), Ok(ByteRangeSpec::Full));
    for range in ["bytes=0-0", "bytes=0-", "bytes=-1", "bytes=-0"] {
        assert_eq!(
            parse_byte_range(Some(range), 0),
            Err(StatusCode::RANGE_NOT_SATISFIABLE),
            "Range '{range}' on 0-byte file MUST return 416"
        );
    }

    // Omitted Range -> 200 OK, Content-Length: 0, empty body
    let full_resp = build_media_response(&file_path, None).await;
    assert_eq!(full_resp.status(), StatusCode::OK);
    assert_eq!(
        full_resp
            .headers()
            .get(header::CONTENT_LENGTH)
            .and_then(|v| v.to_str().ok()),
        Some("0")
    );
    assert_eq!(
        full_resp
            .headers()
            .get(header::ACCEPT_RANGES)
            .and_then(|v| v.to_str().ok()),
        Some("bytes")
    );
    let (body, _) = read_body_and_max_chunk(full_resp).await;
    assert!(body.is_empty());

    // Any Range header on 0-byte file -> 416 with Content-Range: bytes */0
    for range in ["bytes=0-0", "bytes=0-", "bytes=-1"] {
        let range_resp = build_media_response(&file_path, Some(range)).await;
        assert_eq!(
            range_resp.status(),
            StatusCode::RANGE_NOT_SATISFIABLE,
            "Range '{range}' on 0-byte file MUST return 416"
        );
        assert_eq!(
            range_resp
                .headers()
                .get(header::CONTENT_RANGE)
                .and_then(|v| v.to_str().ok()),
            Some("bytes */0"),
            "416 on 0-byte file MUST include Content-Range: bytes */0"
        );
    }

    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn valid_single_ranges_return_206_bounded_at_4mib_with_exact_slices() {
    let dir = unique_temp_dir("valid-ranges");
    let large_path = dir.join("clip.mp4");
    let small_path = dir.join("tiny.bin");

    let large_len: usize = 9 * 1024 * 1024; // 9 MiB = 9,437,184 bytes
    let large_payload = deterministic_payload(large_len);
    std::fs::write(&large_path, &large_payload).expect("write 9 MiB temp file");

    let small_len: usize = 1024;
    let small_payload = deterministic_payload(small_len);
    std::fs::write(&small_path, &small_payload).expect("write 1 KiB temp file");

    let large_len_u64 = large_len as u64;
    let small_len_u64 = small_len as u64;

    // Cases against the 9 MiB file
    let large_cases: &[(&str, u64, u64)] = &[
        // Exact prefix range
        ("bytes=0-1023", 0, 1023),
        // Trimmed surrounding whitespace
        ("  bytes=0-15  ", 0, 15),
        // Open-ended range MUST cap at 4 MiB per chunk
        ("bytes=100-", 100, 100 + FOUR_MIB - 1),
        // Explicit range > 4 MiB MUST cap at 4 MiB per chunk
        ("bytes=0-9437183", 0, FOUR_MIB - 1),
        // End beyond EOF MUST clamp and cap at 4 MiB
        ("bytes=0-99999999", 0, FOUR_MIB - 1),
        // Suffix range (last 256 bytes)
        ("bytes=-256", large_len_u64 - 256, large_len_u64 - 1),
        // Huge suffix exceeding file size clamps to start 0 and caps at 4 MiB
        ("bytes=-99999999", 0, FOUR_MIB - 1),
        // Exact single last byte
        (
            "bytes=9437183-9437183",
            large_len_u64 - 1,
            large_len_u64 - 1,
        ),
        // Exact single first byte
        ("bytes=0-0", 0, 0),
    ];

    for &(header_val, expected_start, expected_end) in large_cases {
        assert_eq!(
            parse_byte_range(Some(header_val), large_len_u64),
            Ok(ByteRangeSpec::Partial {
                start: expected_start,
                end: expected_end,
            }),
            "parse_byte_range mismatch for '{header_val}'"
        );

        let expected_len = expected_end - expected_start + 1;
        assert!(
            expected_len <= FOUR_MIB,
            "206 chunk length must never exceed 4 MiB"
        );

        let resp = build_media_response(&large_path, Some(header_val)).await;
        assert_eq!(
            resp.status(),
            StatusCode::PARTIAL_CONTENT,
            "expected 206 for '{header_val}'"
        );
        assert_eq!(
            resp.headers()
                .get(header::ACCEPT_RANGES)
                .and_then(|v| v.to_str().ok()),
            Some("bytes")
        );
        assert_eq!(
            resp.headers()
                .get(header::CONTENT_RANGE)
                .and_then(|v| v.to_str().ok()),
            Some(format!("bytes {expected_start}-{expected_end}/{large_len_u64}").as_str()),
            "Content-Range mismatch for '{header_val}'"
        );
        assert_eq!(
            resp.headers()
                .get(header::CONTENT_LENGTH)
                .and_then(|v| v.to_str().ok()),
            Some(expected_len.to_string().as_str()),
            "Content-Length mismatch for '{header_val}'"
        );

        let (body, max_chunk) = read_body_and_max_chunk(resp).await;
        assert!(max_chunk <= STREAM_CHUNK_LIMIT);
        assert_eq!(
            body.as_slice(),
            &large_payload[expected_start as usize..=expected_end as usize],
            "206 slice bytes mismatch for '{header_val}'"
        );
    }

    // Cases against the 1024-byte file (verifying small-file clamping to start 0 .. total_len - 1)
    let small_cases: &[(&str, u64, u64)] = &[
        ("bytes=100-", 100, 1023),
        ("bytes=-256", 768, 1023),
        ("bytes=-99999999", 0, 1023),
        ("bytes=1023-1023", 1023, 1023),
        ("bytes=500-99999999", 500, 1023),
    ];

    for &(header_val, expected_start, expected_end) in small_cases {
        assert_eq!(
            parse_byte_range(Some(header_val), small_len_u64),
            Ok(ByteRangeSpec::Partial {
                start: expected_start,
                end: expected_end,
            }),
            "parse_byte_range small-file mismatch for '{header_val}'"
        );

        let resp = build_media_response(&small_path, Some(header_val)).await;
        assert_eq!(resp.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(
            resp.headers()
                .get(header::CONTENT_RANGE)
                .and_then(|v| v.to_str().ok()),
            Some(format!("bytes {expected_start}-{expected_end}/{small_len_u64}").as_str())
        );

        let (body, _) = read_body_and_max_chunk(resp).await;
        assert_eq!(
            body.as_slice(),
            &small_payload[expected_start as usize..=expected_end as usize],
            "small-file 206 slice bytes mismatch for '{header_val}'"
        );
    }

    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn adversarial_and_malformed_ranges_return_416_range_not_satisfiable() {
    let dir = unique_temp_dir("malformed-ranges");
    let file_path = dir.join("sample.bin");
    let total_len: usize = 1024;
    std::fs::write(&file_path, deterministic_payload(total_len)).expect("write sample file");

    let invalid_ranges = [
        // Multi-range requests MUST be rejected cleanly
        "bytes=0-10, 20-30",
        "bytes=0-10,20-30",
        "bytes=0-10,",
        "bytes=,0-10",
        // start >= total_len
        "bytes=1024-1024",
        "bytes=1024-",
        "bytes=1025-2000",
        "bytes=18446744073709551615-",
        // end < start
        "bytes=10-5",
        "bytes=1023-0",
        // Suffix zero
        "bytes=-0",
        "bytes=-0000",
        // Leading '+' signs on start/end (RFC 9110 forbids non-DIGIT signs)
        "bytes=+0-10",
        "bytes=0-+10",
        "bytes=+0-+10",
        // Negative / non-numeric / extra hyphens / whitespace injection
        "bytes=-abc",
        "bytes=abc-def",
        "bytes=0-abc",
        "bytes=abc-10",
        "bytes=--10",
        "bytes=-10-20",
        "bytes=0-10-20",
        "bytes=-",
        "bytes= 0-10",
        "bytes=0 - 10",
        "bytes=0-10 20",
        "bytes= -10",
        "bytes=- 10",
        // Wrong unit / missing prefix / missing hyphen / empty
        "items=0-10",
        "kilobytes=0-10",
        "0-10",
        "bytes=100",
        "bytes=",
        "",
        "   ",
        // u64 overflow
        "bytes=18446744073709551616-",
        "bytes=0-18446744073709551616",
        "bytes=-18446744073709551616",
    ];

    for bad in invalid_ranges {
        assert_eq!(
            parse_byte_range(Some(bad), total_len as u64),
            Err(StatusCode::RANGE_NOT_SATISFIABLE),
            "parse_byte_range MUST reject malformed/unsatisfiable Range '{bad}' with 416"
        );

        let resp = build_media_response(&file_path, Some(bad)).await;
        assert_eq!(
            resp.status(),
            StatusCode::RANGE_NOT_SATISFIABLE,
            "build_media_response MUST return 416 for Range '{bad}'"
        );
        assert_eq!(
            resp.headers()
                .get(header::CONTENT_RANGE)
                .and_then(|v| v.to_str().ok()),
            Some("bytes */1024"),
            "416 response for '{bad}' MUST include Content-Range: bytes */1024"
        );
    }

    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn suffix_range_rejects_leading_plus_sign() {
    // RFC 9110 §14.1.2: suffix-length = 1*DIGIT (leading '+' is invalid syntax even though
    // Rust's `u64::from_str` accepts `+`).
    let dir = unique_temp_dir("suffix-plus");
    let file_path = dir.join("sample.bin");
    let total_len: usize = 1024;
    std::fs::write(&file_path, deterministic_payload(total_len)).expect("write sample file");

    for bad in ["bytes=-+10", "bytes=-+1", "bytes=-+0"] {
        assert_eq!(
            parse_byte_range(Some(bad), total_len as u64),
            Err(StatusCode::RANGE_NOT_SATISFIABLE),
            "parse_byte_range MUST reject plus-signed suffix Range '{bad}' with 416"
        );

        let resp = build_media_response(&file_path, Some(bad)).await;
        assert_eq!(
            resp.status(),
            StatusCode::RANGE_NOT_SATISFIABLE,
            "build_media_response MUST return 416 for plus-signed suffix Range '{bad}'"
        );
        assert_eq!(
            resp.headers()
                .get(header::CONTENT_RANGE)
                .and_then(|v| v.to_str().ok()),
            Some("bytes */1024")
        );
    }

    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn missing_file_returns_404_not_found() {
    let dir = unique_temp_dir("missing");
    let missing_path = dir.join("does-not-exist.mp4");

    let resp_full = build_media_response(&missing_path, None).await;
    assert_eq!(resp_full.status(), StatusCode::NOT_FOUND);

    let resp_range = build_media_response(&missing_path, Some("bytes=0-10")).await;
    assert_eq!(resp_range.status(), StatusCode::NOT_FOUND);

    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn explicit_modern_image_mime_types_for_avif_webp_and_jxl() {
    let dir = unique_temp_dir("modern-mimes");
    for (filename, expected_mime) in [
        ("wallpaper.avif", "image/avif"),
        ("WALLPAPER.AVIF", "image/avif"),
        ("stage.webp", "image/webp"),
        ("photo.jxl", "image/jxl"),
    ] {
        let p = dir.join(filename);
        std::fs::write(&p, b"fake-image-bytes").expect("write temp image");
        let resp = build_media_response(&p, None).await;
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()),
            Some(expected_mime),
            "expected explicit Content-Type '{expected_mime}' for '{filename}'"
        );
    }
    let _ = std::fs::remove_dir_all(&dir);
}
