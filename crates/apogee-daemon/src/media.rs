use axum::body::Body;
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use futures_util::stream;
use std::path::Path;
use tokio::fs::File;
use tokio::io::{AsyncReadExt, AsyncSeekExt};

const MAX_RANGE_CHUNK_BYTES: u64 = 4 * 1024 * 1024;
const STREAM_CHUNK_SIZE: usize = 64 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ByteRangeSpec {
    Full,
    Partial { start: u64, end: u64 },
}

/// Parse an optional HTTP `Range` header (`bytes=start-[end]`) against `total_len`.
///
/// - Omitted `Range` header serves the entire file via streaming `200 OK` (never silently truncated).
/// - Valid single `Range` serves a bounded `206 Partial Content` chunk (up to 4 MiB per request).
/// - Invalid / unsatisfiable `Range` returns `416 Range Not Satisfiable`.
pub fn parse_byte_range(
    range_header: Option<&str>,
    total_len: u64,
) -> Result<ByteRangeSpec, StatusCode> {
    let Some(raw) = range_header else {
        return Ok(ByteRangeSpec::Full);
    };
    if total_len == 0 {
        return Err(StatusCode::RANGE_NOT_SATISFIABLE);
    }
    let Some(spec) = raw.trim().strip_prefix("bytes=") else {
        return Err(StatusCode::RANGE_NOT_SATISFIABLE);
    };
    // Reject multi-range requests (e.g. `bytes=0-10, 20-30`) cleanly.
    if spec.contains(',') {
        return Err(StatusCode::RANGE_NOT_SATISFIABLE);
    }
    let Some((start_str, end_str)) = spec.split_once('-') else {
        return Err(StatusCode::RANGE_NOT_SATISFIABLE);
    };

    let (start, end) = if start_str.is_empty() {
        // Suffix range: `bytes=-N` (last N bytes, digits only per RFC 9110)
        if end_str.is_empty() || !end_str.bytes().all(|b| b.is_ascii_digit()) {
            return Err(StatusCode::RANGE_NOT_SATISFIABLE);
        }
        let suffix: u64 = end_str
            .parse()
            .map_err(|_| StatusCode::RANGE_NOT_SATISFIABLE)?;
        if suffix == 0 {
            return Err(StatusCode::RANGE_NOT_SATISFIABLE);
        }
        let s = total_len.saturating_sub(suffix);
        let max_e = s
            .saturating_add(MAX_RANGE_CHUNK_BYTES - 1)
            .min(total_len - 1);
        (s, max_e)
    } else {
        if !start_str.bytes().all(|b| b.is_ascii_digit()) {
            return Err(StatusCode::RANGE_NOT_SATISFIABLE);
        }
        let s: u64 = start_str
            .parse()
            .map_err(|_| StatusCode::RANGE_NOT_SATISFIABLE)?;
        if s >= total_len {
            return Err(StatusCode::RANGE_NOT_SATISFIABLE);
        }
        let max_chunk_end = s
            .saturating_add(MAX_RANGE_CHUNK_BYTES - 1)
            .min(total_len - 1);
        let e = if end_str.is_empty() {
            max_chunk_end
        } else {
            if !end_str.bytes().all(|b| b.is_ascii_digit()) {
                return Err(StatusCode::RANGE_NOT_SATISFIABLE);
            }
            let parsed_end: u64 = end_str
                .parse()
                .map_err(|_| StatusCode::RANGE_NOT_SATISFIABLE)?;
            if parsed_end < s {
                return Err(StatusCode::RANGE_NOT_SATISFIABLE);
            }
            parsed_end.min(max_chunk_end)
        };
        (s, e)
    };

    Ok(ByteRangeSpec::Partial { start, end })
}

fn resolve_media_mime(path: &Path) -> std::borrow::Cow<'static, str> {
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        if ext.eq_ignore_ascii_case("avif") {
            return std::borrow::Cow::Borrowed("image/avif");
        }
        if ext.eq_ignore_ascii_case("webp") {
            return std::borrow::Cow::Borrowed("image/webp");
        }
        if ext.eq_ignore_ascii_case("jxl") {
            return std::borrow::Cow::Borrowed("image/jxl");
        }
    }
    std::borrow::Cow::Owned(
        mime_guess::from_path(path)
            .first_or_octet_stream()
            .to_string(),
    )
}

/// Stream a file with constant 64 KiB memory for full `200 OK` responses or bounded `206 Partial Content`.
pub async fn build_media_response(path: &Path, range_header: Option<&str>) -> Response {
    let Ok(mut file) = File::open(path).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let Ok(meta) = file.metadata().await else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    let total_len = meta.len();
    let mime = resolve_media_mime(path);

    let spec = match parse_byte_range(range_header, total_len) {
        Ok(s) => s,
        Err(status) => {
            let mut resp = status.into_response();
            if status == StatusCode::RANGE_NOT_SATISFIABLE
                && let Ok(cr) = HeaderValue::from_str(&format!("bytes */{total_len}"))
            {
                resp.headers_mut().insert(header::CONTENT_RANGE, cr);
            }
            return resp;
        }
    };

    let (status, start, remaining, content_range) = match spec {
        ByteRangeSpec::Full => (StatusCode::OK, 0, total_len, None),
        ByteRangeSpec::Partial { start, end } => (
            StatusCode::PARTIAL_CONTENT,
            start,
            end - start + 1,
            Some(format!("bytes {start}-{end}/{total_len}")),
        ),
    };

    if start > 0 && file.seek(std::io::SeekFrom::Start(start)).await.is_err() {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    }

    let body_stream = stream::try_unfold((file, remaining), |(mut f, left)| async move {
        if left == 0 {
            return Ok::<_, std::io::Error>(None);
        }
        let to_read = (left as usize).min(STREAM_CHUNK_SIZE);
        let mut buf = vec![0u8; to_read];
        let n = f.read(&mut buf).await?;
        if n == 0 {
            return Ok(None);
        }
        buf.truncate(n);
        Ok(Some((buf, (f, left - n as u64))))
    });

    let mut resp = Response::new(Body::from_stream(body_stream));
    *resp.status_mut() = status;
    resp.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(mime.as_ref())
            .unwrap_or(HeaderValue::from_static("application/octet-stream")),
    );
    resp.headers_mut()
        .insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    resp.headers_mut().insert(
        header::ACCESS_CONTROL_ALLOW_ORIGIN,
        HeaderValue::from_static("*"),
    );
    resp.headers_mut().insert(
        header::HeaderName::from_static("cross-origin-resource-policy"),
        HeaderValue::from_static("cross-origin"),
    );
    if let Ok(cl) = HeaderValue::from_str(&remaining.to_string()) {
        resp.headers_mut().insert(header::CONTENT_LENGTH, cl);
    }
    if let Some(cr_str) = content_range
        && let Ok(cr) = HeaderValue::from_str(&cr_str)
    {
        resp.headers_mut().insert(header::CONTENT_RANGE, cr);
    }
    resp
}
