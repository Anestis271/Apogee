use axum::body::Body;
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use futures_util::stream;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::fs::File;
use tokio::io::AsyncReadExt;

pub const FONT_STREAM_CHUNK_SIZE: usize = 64 * 1024;
pub const FONT_CACHE_CONTROL: &str = "private, max-age=86400";
const MAX_MANIFEST_DEPTH: usize = 3;
const MAX_MANIFEST_ENTRIES: usize = 256;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedFont {
    pub path: PathBuf,
    pub mime: &'static str,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FontManifestEntry {
    /// Relative POSIX path under the local fonts directory (e.g. `NotoSansSC-VF.woff2`).
    pub name: String,
    /// Gateway-relative URL path (e.g. `/fonts/NotoSansSC-VF.woff2`).
    pub url: String,
    /// Inferred CSS font family name (e.g. `Noto Sans SC`, `Maple Mono`).
    pub family: String,
    /// Lowercase file extension (`woff2`, `woff`, `ttf`, `otf`).
    pub format: String,
    /// File length in bytes.
    pub size_bytes: u64,
    /// Strong ETag computed from `(file_len, modified_unix_nanos)`.
    pub etag: String,
    /// Heuristic indicator for Variable Font builds.
    pub variable: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FontManifest {
    pub fonts: Vec<FontManifestEntry>,
}

/// Allowlisted font file extensions mapped to RFC 8081 MIME types.
pub fn font_mime_type(ext_lower: &str) -> Option<&'static str> {
    match ext_lower {
        "woff2" => Some("font/woff2"),
        "woff" => Some("font/woff"),
        "ttf" => Some("font/ttf"),
        "otf" => Some("font/otf"),
        _ => None,
    }
}

/// Compute a strong ETag from `(file_len, modified_unix_nanos)` without hashing multi-MB font bytes.
pub fn compute_font_etag(file_len: u64, modified: Option<SystemTime>) -> String {
    let nanos: u128 = modified
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("\"{file_len:x}-{nanos:x}\"")
}

/// RFC 9110 §13.1.2 weak-comparison matcher for `If-None-Match`.
pub fn etag_matches_if_none_match(if_none_match: Option<&str>, etag: &str) -> bool {
    let Some(raw) = if_none_match else {
        return false;
    };
    let target = etag.strip_prefix("W/").unwrap_or(etag);
    raw.split(',').any(|item| {
        let trimmed = item.trim();
        if trimmed == "*" {
            return true;
        }
        let candidate = trimmed.strip_prefix("W/").unwrap_or(trimmed);
        candidate == target
    })
}

fn path_ext_lower(path: &Path) -> Option<String> {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
}

/// Validate and resolve a single relative font path strictly inside canonicalized `fonts_dir`.
///
/// Enforces:
/// - Non-empty relative path with zero `..`, `.`, leading/trailing `/`, `\`, `:`, or control chars.
/// - Allowlisted extension (`.woff2`, `.woff`, `.ttf`, `.otf`) on BOTH requested name and resolved target.
/// - Zero symlink escape outside canonicalized `fonts_dir` (including dangling symlinks).
/// - Fail-closed `403 Forbidden` on security/extension violations and `404 Not Found` on missing files.
pub fn resolve_safe_font_path(fonts_dir: &Path, raw_name: &str) -> Result<ResolvedFont, StatusCode> {
    if raw_name.is_empty()
        || raw_name.starts_with('/')
        || raw_name.ends_with('/')
        || raw_name.contains('\\')
        || raw_name.contains(':')
        || raw_name.bytes().any(|b| b < 0x20 || b == 0x7f)
    {
        return Err(StatusCode::FORBIDDEN);
    }

    let mut rel_path = PathBuf::new();
    for seg in raw_name.split('/') {
        if seg.is_empty()
            || seg == "."
            || seg == ".."
            || seg.ends_with('.')
            || seg.ends_with(' ')
        {
            return Err(StatusCode::FORBIDDEN);
        }
        rel_path.push(seg);
    }

    if rel_path.components().next().is_none()
        || !rel_path
            .components()
            .all(|c| matches!(c, Component::Normal(_)))
    {
        return Err(StatusCode::FORBIDDEN);
    }

    if path_ext_lower(&rel_path)
        .as_deref()
        .and_then(font_mime_type)
        .is_none()
    {
        return Err(StatusCode::FORBIDDEN);
    }

    let canon_root = match std::fs::canonicalize(fonts_dir) {
        Ok(p) if p.is_dir() => p,
        Ok(_) => return Err(StatusCode::FORBIDDEN),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(StatusCode::NOT_FOUND),
        Err(_) => return Err(StatusCode::FORBIDDEN),
    };

    let candidate = canon_root.join(&rel_path);
    let canon_file = match std::fs::canonicalize(&candidate) {
        Ok(p) => p,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            // Fail closed with 403 if any path segment is a dangling symlink (prevents escape/existence probing).
            let mut probe = canon_root.clone();
            for comp in rel_path.components() {
                probe.push(comp);
                if std::fs::symlink_metadata(&probe).is_ok_and(|m| m.file_type().is_symlink()) {
                    return Err(StatusCode::FORBIDDEN);
                }
            }
            return Err(StatusCode::NOT_FOUND);
        }
        Err(_) => return Err(StatusCode::FORBIDDEN),
    };

    if !canon_file.starts_with(&canon_root) || canon_file == canon_root {
        return Err(StatusCode::FORBIDDEN);
    }
    if !canon_file.is_file() {
        return Err(StatusCode::FORBIDDEN);
    }

    let Some(mime) = path_ext_lower(&canon_file)
        .as_deref()
        .and_then(font_mime_type)
    else {
        return Err(StatusCode::FORBIDDEN);
    };

    Ok(ResolvedFont {
        path: canon_file,
        mime,
    })
}

fn encode_url_path(rel_posix: &str) -> String {
    let mut out = String::with_capacity(rel_posix.len() + 7);
    out.push_str("/fonts/");
    for (idx, seg) in rel_posix.split('/').enumerate() {
        if idx > 0 {
            out.push('/');
        }
        for &b in seg.as_bytes() {
            if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'~') {
                out.push(b as char);
            } else {
                out.push('%');
                out.push_str(&format!("{b:02X}"));
            }
        }
    }
    out
}

fn is_variable_font_stem(stem: &str) -> bool {
    let lower = stem.to_ascii_lowercase();
    lower.contains("[wght]")
        || lower.contains("[opsz")
        || lower.contains("variable")
        || lower.ends_with("-vf")
        || lower.ends_with("_vf")
        || lower.ends_with(" vf")
        || lower.contains("-vf-")
        || lower.contains("_vf_")
        || lower.contains("-vf.")
}

fn infer_font_family(file_name: &str) -> String {
    let stem = Path::new(file_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(file_name);
    let compact: String = stem
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_lowercase())
        .collect();

    if compact.starts_with("notosanssc") || compact.starts_with("notosanscjksc") {
        return "Noto Sans SC".to_string();
    }
    if compact.starts_with("notoserifsc") || compact.starts_with("notoserifcjksc") {
        return "Noto Serif SC".to_string();
    }
    if compact.starts_with("maplemono") {
        if compact.contains("nfcn") {
            return "Maple Mono NF CN".to_string();
        }
        return "Maple Mono".to_string();
    }
    if compact.starts_with("instrumentserif") {
        return "Instrument Serif".to_string();
    }
    if compact.starts_with("crimsonpro") {
        return "Crimson Pro".to_string();
    }

    let base = stem.split('[').next().unwrap_or(stem);
    let mut cleaned = base.replace('_', " ");
    const SUFFIXES: &[&str] = &[
        "-variable",
        " variable",
        "-vf",
        " vf",
        "-regular",
        "-medium",
        "-semibold",
        "-bold",
        "-light",
        "-italic",
    ];
    loop {
        let lower = cleaned.to_ascii_lowercase();
        let mut stripped = false;
        for suffix in SUFFIXES {
            if lower.ends_with(suffix) && cleaned.len() > suffix.len() {
                cleaned.truncate(cleaned.len() - suffix.len());
                stripped = true;
                break;
            }
        }
        if !stripped {
            break;
        }
    }
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        stem.to_string()
    } else {
        trimmed.to_string()
    }
}

fn collect_fonts_recursive(
    canon_root: &Path,
    current_dir: &Path,
    rel_prefix: &str,
    depth: usize,
    visited_dirs: &mut HashSet<PathBuf>,
    entries: &mut Vec<FontManifestEntry>,
) {
    if depth > MAX_MANIFEST_DEPTH || entries.len() >= MAX_MANIFEST_ENTRIES {
        return;
    }
    let Ok(read_dir) = std::fs::read_dir(current_dir) else {
        return;
    };

    for dir_entry in read_dir.flatten() {
        if entries.len() >= MAX_MANIFEST_ENTRIES {
            break;
        }
        let file_name_os = dir_entry.file_name();
        let Some(file_name) = file_name_os.to_str() else {
            continue;
        };
        if file_name.is_empty()
            || file_name == "."
            || file_name == ".."
            || file_name.ends_with('.')
            || file_name.ends_with(' ')
            || file_name.contains('/')
            || file_name.contains('\\')
            || file_name.contains(':')
            || file_name.bytes().any(|b| b < 0x20 || b == 0x7f)
        {
            continue;
        }
        let rel_name = if rel_prefix.is_empty() {
            file_name.to_string()
        } else {
            format!("{rel_prefix}/{file_name}")
        };

        let path = dir_entry.path();
        let Ok(canon_path) = std::fs::canonicalize(&path) else {
            continue;
        };
        if !canon_path.starts_with(canon_root) || canon_path == canon_root {
            continue;
        }

        if canon_path.is_dir() {
            if visited_dirs.insert(canon_path.clone()) {
                collect_fonts_recursive(
                    canon_root,
                    &canon_path,
                    &rel_name,
                    depth + 1,
                    visited_dirs,
                    entries,
                );
            }
            continue;
        }

        if !canon_path.is_file() {
            continue;
        }

        let Some(req_ext) = path_ext_lower(&path) else {
            continue;
        };
        let Some(canon_ext) = path_ext_lower(&canon_path) else {
            continue;
        };
        if font_mime_type(&req_ext).is_none() || font_mime_type(&canon_ext).is_none() {
            continue;
        }

        let Ok(meta) = std::fs::metadata(&canon_path) else {
            continue;
        };
        let size_bytes = meta.len();
        let etag = compute_font_etag(size_bytes, meta.modified().ok());
        let stem = Path::new(file_name)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or(file_name);

        entries.push(FontManifestEntry {
            url: encode_url_path(&rel_name),
            name: rel_name,
            family: infer_font_family(file_name),
            format: canon_ext,
            size_bytes,
            etag,
            variable: is_variable_font_stem(stem),
        });
    }
}

/// Enumerate allowlisted local font files strictly inside canonicalized `fonts_dir`.
/// Returns an empty manifest if `fonts_dir` does not exist.
pub fn list_local_fonts(fonts_dir: &Path) -> FontManifest {
    let Ok(canon_root) = std::fs::canonicalize(fonts_dir) else {
        return FontManifest::default();
    };
    if !canon_root.is_dir() {
        return FontManifest::default();
    }
    let mut visited_dirs = HashSet::new();
    visited_dirs.insert(canon_root.clone());
    let mut entries = Vec::new();
    collect_fonts_recursive(
        &canon_root,
        &canon_root,
        "",
        0,
        &mut visited_dirs,
        &mut entries,
    );
    entries.sort_by(|a, b| a.name.cmp(&b.name));
    FontManifest { fonts: entries }
}

/// Build the `GET /fonts` manifest JSON response.
pub async fn build_font_manifest_response(fonts_dir: &Path) -> Response {
    let dir = fonts_dir.to_path_buf();
    let manifest = tokio::task::spawn_blocking(move || list_local_fonts(&dir))
        .await
        .unwrap_or_default();
    let body = serde_json::to_vec(&manifest).unwrap_or_else(|_| br#"{"fonts":[]}"#.to_vec());
    let mut resp = Response::new(Body::from(body));
    resp.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json"),
    );
    resp.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    resp.headers_mut().insert(
        header::ACCESS_CONTROL_ALLOW_ORIGIN,
        HeaderValue::from_static("*"),
    );
    resp
}

/// Build a hardened constant-64KiB streaming response for `GET /fonts/{*name}` with ETag + `304`.
pub async fn build_font_response(
    fonts_dir: &Path,
    raw_name: &str,
    if_none_match: Option<&str>,
) -> Response {
    let dir = fonts_dir.to_path_buf();
    let owned_name = raw_name.to_string();
    let resolved = match tokio::task::spawn_blocking(move || {
        resolve_safe_font_path(&dir, &owned_name)
    })
    .await
    {
        Ok(Ok(r)) => r,
        Ok(Err(status)) => return status.into_response(),
        Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    };

    let file = match File::open(&resolved.path).await {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return StatusCode::NOT_FOUND.into_response();
        }
        Err(_) => return StatusCode::FORBIDDEN.into_response(),
    };
    let Ok(meta) = file.metadata().await else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    if !meta.is_file() {
        return StatusCode::FORBIDDEN.into_response();
    }

    let file_len = meta.len();
    let etag = compute_font_etag(file_len, meta.modified().ok());

    if etag_matches_if_none_match(if_none_match, &etag) {
        let mut resp = StatusCode::NOT_MODIFIED.into_response();
        if let Ok(val) = HeaderValue::from_str(&etag) {
            resp.headers_mut().insert(header::ETAG, val);
        }
        resp.headers_mut().insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static(FONT_CACHE_CONTROL),
        );
        resp.headers_mut().insert(
            header::ACCESS_CONTROL_ALLOW_ORIGIN,
            HeaderValue::from_static("*"),
        );
        return resp;
    }

    let body_stream = stream::try_unfold((file, file_len), |(mut f, left)| async move {
        if left == 0 {
            return Ok::<_, std::io::Error>(None);
        }
        let to_read = (left as usize).min(FONT_STREAM_CHUNK_SIZE);
        let mut buf = vec![0u8; to_read];
        let n = f.read(&mut buf).await?;
        if n == 0 {
            return Ok(None);
        }
        buf.truncate(n);
        Ok(Some((buf, (f, left - n as u64))))
    });

    let mut resp = Response::new(Body::from_stream(body_stream));
    resp.headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_static(resolved.mime));
    if let Ok(cl) = HeaderValue::from_str(&file_len.to_string()) {
        resp.headers_mut().insert(header::CONTENT_LENGTH, cl);
    }
    if let Ok(val) = HeaderValue::from_str(&etag) {
        resp.headers_mut().insert(header::ETAG, val);
    }
    resp.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static(FONT_CACHE_CONTROL),
    );
    resp.headers_mut().insert(
        header::ACCESS_CONTROL_ALLOW_ORIGIN,
        HeaderValue::from_static("*"),
    );
    resp
}
