use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::Deserialize;

#[derive(Debug, Deserialize, Default)]
pub struct AuthQuery {
    pub token: Option<String>,
    pub path: Option<String>,
}

pub fn constant_time_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn parse_strict_port(raw: &str) -> Option<u16> {
    if raw.is_empty() || !raw.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    raw.parse::<u16>().ok().filter(|&port| port > 0)
}

fn is_valid_loopback_host_header(host: &str, expected_port: u16) -> bool {
    let trimmed = host.trim();
    if trimmed.is_empty()
        || trimmed.contains('/')
        || trimmed.contains('@')
        || trimmed.bytes().any(|b| b.is_ascii_whitespace())
    {
        return false;
    }
    let (hostname, port_str) = if let Some(rest) = trimmed.strip_prefix('[') {
        let Some((ipv6, after_bracket)) = rest.split_once(']') else {
            return false;
        };
        if ipv6 != "::1" {
            return false;
        }
        let Some(p) = after_bracket.strip_prefix(':') else {
            return false;
        };
        ("[::1]", p)
    } else {
        let Some((h, p)) = trimmed.split_once(':') else {
            return false;
        };
        if p.contains(':') {
            return false;
        }
        (h, p)
    };

    let host_ok = hostname.eq_ignore_ascii_case("localhost")
        || hostname == "127.0.0.1"
        || hostname == "[::1]";
    if !host_ok {
        return false;
    }

    parse_strict_port(port_str).is_some_and(|port| port == expected_port)
}

fn is_disallowed_external_origin(origin: &str) -> bool {
    if origin.is_empty() {
        return true;
    }
    // Reject RFC 6454 multi-origin lists, whitespace, or comma-smuggled Origin headers fail-closed.
    if origin.bytes().any(|b| b.is_ascii_whitespace()) || origin.contains(',') {
        return true;
    }

    let lower = origin.to_ascii_lowercase();
    let Some(rest) = lower
        .strip_prefix("http://")
        .or_else(|| lower.strip_prefix("https://"))
    else {
        // Non-HTTP origins are strictly restricted to Electron renderer origins (`null`, `file://`,
        // or a validated trusted local Electron/IDE origin with non-empty authority).
        return !(origin == "null"
            || lower == "file://"
            || is_trusted_local_electron_origin(origin));
    };

    // An HTTP Origin must be strictly `scheme://host[:port]` (no path/query/fragment/userinfo).
    if rest.is_empty()
        || rest.contains(['/', '?', '#', '@'])
    {
        return true;
    }

    let (host, port_part) = if let Some(v6) = rest.strip_prefix('[') {
        let Some((addr, tail)) = v6.split_once(']') else {
            return true;
        };
        if addr != "::1" {
            return true;
        }
        match tail {
            "" => ("::1", None),
            _ => match tail.strip_prefix(':') {
                Some(p) => ("::1", Some(p)),
                None => return true,
            },
        }
    } else if let Some((h, p)) = rest.split_once(':') {
        if p.contains(':') {
            return true;
        }
        (h, Some(p))
    } else {
        (rest, None)
    };

    let host_ok = host == "localhost" || host == "127.0.0.1" || host == "::1";
    if !host_ok {
        return true;
    }
    match port_part {
        None => false,
        Some(p) => parse_strict_port(p).is_none(),
    }
}

fn is_trusted_local_electron_origin(origin: &str) -> bool {
    if origin.is_empty()
        || !origin.bytes().all(|b| b.is_ascii_graphic())
        || origin.contains(',')
    {
        return false;
    }
    let lower = origin.to_ascii_lowercase();
    let Some(authority) = lower
        .strip_prefix("plugin://")
        .or_else(|| lower.strip_prefix("vscode-webview://"))
        .or_else(|| lower.strip_prefix("webview://"))
        .or_else(|| lower.strip_prefix("vscode-file://"))
        .or_else(|| lower.strip_prefix("app://"))
    else {
        return false;
    };
    !authority.is_empty()
        && !authority.contains(['/', '\\', '?', '#', '@', '"', '<', '>', '`', '{', '}', '|', '^'])
}

/// Verifies the shared fail-closed loopback `Host`, `Origin`, and `Sec-Fetch-Site` invariants.
/// Returns the verified single `Origin` header value if one was provided.
fn verify_loopback_headers(
    headers: &HeaderMap,
    expected_port: u16,
) -> Result<Option<String>, StatusCode> {
    if expected_port == 0 {
        return Err(StatusCode::FORBIDDEN);
    }

    // RFC 9112 §3.2: require strictly one valid loopback Host header.
    let mut host_values = headers.get_all(header::HOST).iter();
    let Some(first_host) = host_values.next() else {
        return Err(StatusCode::FORBIDDEN);
    };
    if host_values.next().is_some() {
        return Err(StatusCode::FORBIDDEN);
    }
    let Ok(host_val) = first_host.to_str() else {
        return Err(StatusCode::FORBIDDEN);
    };
    if !is_valid_loopback_host_header(host_val, expected_port) {
        return Err(StatusCode::FORBIDDEN);
    }

    let mut verified_origin: Option<String> = None;
    let mut trusted_local_electron_origin = false;
    for origin_hdr in headers.get_all(header::ORIGIN) {
        if verified_origin.is_some() {
            return Err(StatusCode::FORBIDDEN);
        }
        let Ok(origin) = origin_hdr.to_str() else {
            return Err(StatusCode::FORBIDDEN);
        };
        if is_disallowed_external_origin(origin) {
            return Err(StatusCode::FORBIDDEN);
        }
        trusted_local_electron_origin = is_trusted_local_electron_origin(origin);
        verified_origin = Some(origin.to_string());
    }

    let mut site_headers = headers.get_all("sec-fetch-site").iter();
    if let Some(first_site) = site_headers.next() {
        if site_headers.next().is_some() {
            return Err(StatusCode::FORBIDDEN);
        }
        let Ok(site) = first_site.to_str() else {
            return Err(StatusCode::FORBIDDEN);
        };
        if site.contains(',') {
            return Err(StatusCode::FORBIDDEN);
        }
        if site.trim().eq_ignore_ascii_case("cross-site") && !trusted_local_electron_origin {
            return Err(StatusCode::FORBIDDEN);
        }
    }

    Ok(verified_origin)
}

/// Fail-closed loopback gateway request verification.
///
/// Enforces:
/// 1. Exactly one `Host` header strictly matching `127.0.0.1:<port>`, `localhost:<port>`, or `[::1]:<port>`.
/// 2. Rejection of external, multi-origin, or malformed `Origin` headers (including duplicates).
/// 3. Rejection of duplicate/folded `Sec-Fetch-Site` headers and `Sec-Fetch-Site: cross-site`, except
///    when paired with a single validated trusted local Electron sub-panel `Origin` (`plugin://`,
///    `vscode-webview://`, `webview://`, `vscode-file://`, `app://`) which Chromium classifies as
///    cross-site to `http://127.0.0.1`.
/// 4. Constant-time comparison against the per-boot 256-bit CSPRNG session token.
pub fn verify_loopback_request(
    headers: &HeaderMap,
    query: &AuthQuery,
    expected_token: &str,
    expected_port: u16,
) -> Result<(), StatusCode> {
    if expected_token.is_empty() || expected_port == 0 {
        return Err(StatusCode::UNAUTHORIZED);
    }

    let _ = verify_loopback_headers(headers, expected_port)?;

    let mut token_headers = headers.get_all("x-apogee-token").iter();
    let provided = match (token_headers.next(), token_headers.next()) {
        (Some(_), Some(_)) => return Err(StatusCode::UNAUTHORIZED),
        (Some(hdr), None) => hdr.to_str().map_err(|_| StatusCode::UNAUTHORIZED)?,
        (None, _) => query.token.as_deref().unwrap_or(""),
    };
    if !constant_time_eq(provided, expected_token) {
        return Err(StatusCode::UNAUTHORIZED);
    }
    Ok(())
}

/// Fail-closed CORS `OPTIONS` preflight verification.
///
/// Enforces the exact same loopback `Host`, `Origin`, and `Sec-Fetch-Site` allowlist as
/// `verify_loopback_request` WITHOUT requiring `X-Apogee-Token` on the preflight itself
/// (per Fetch spec, browsers omit custom request headers on `OPTIONS` preflights).
/// Requires a single verified allowlisted `Origin` header (never reflects `*`).
pub fn verify_loopback_preflight(
    headers: &HeaderMap,
    expected_port: u16,
) -> Result<String, StatusCode> {
    let Some(origin) = verify_loopback_headers(headers, expected_port)? else {
        return Err(StatusCode::FORBIDDEN);
    };

    // If the caller declares `Access-Control-Request-Method`, enforce single GET/OPTIONS only.
    let mut acrm_headers = headers
        .get_all(header::ACCESS_CONTROL_REQUEST_METHOD)
        .iter();
    if let Some(first_acrm) = acrm_headers.next() {
        if acrm_headers.next().is_some() {
            return Err(StatusCode::FORBIDDEN);
        }
        let Ok(method) = first_acrm.to_str() else {
            return Err(StatusCode::FORBIDDEN);
        };
        let trimmed = method.trim();
        if !trimmed.eq_ignore_ascii_case("GET") && !trimmed.eq_ignore_ascii_case("OPTIONS") {
            return Err(StatusCode::FORBIDDEN);
        }
    }

    Ok(origin)
}

/// Builds a fail-closed `204 No Content` CORS preflight response for `/assets/*`, `/fonts`,
/// and `/fonts/*`, reflecting strictly the verified allowed `Origin` with `Vary: Origin`,
/// or returning `403 Forbidden` for disallowed/missing `Host`/`Origin`.
pub fn build_preflight_response(headers: &HeaderMap, expected_port: u16) -> Response {
    let origin = match verify_loopback_preflight(headers, expected_port) {
        Ok(origin) => origin,
        Err(code) => return code.into_response(),
    };
    let Ok(origin_val) = HeaderValue::from_str(&origin) else {
        return StatusCode::FORBIDDEN.into_response();
    };
    let mut resp = StatusCode::NO_CONTENT.into_response();
    let h = resp.headers_mut();
    h.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin_val);
    h.insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        HeaderValue::from_static("GET, OPTIONS"),
    );
    h.insert(
        header::ACCESS_CONTROL_ALLOW_HEADERS,
        HeaderValue::from_static("X-Apogee-Token"),
    );
    h.insert(header::VARY, HeaderValue::from_static("Origin"));
    resp
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preflight_reflects_verified_allowed_origins_and_fails_closed() {
        let port = 45678;
        for (origin, sfs) in [
            ("vscode-file://vscode-app", Some("cross-site")),
            ("plugin://swarm-board", Some("cross-site")),
            ("http://127.0.0.1:5173", Some("same-site")),
            ("null", None),
        ] {
            let mut h = HeaderMap::new();
            h.insert(header::HOST, HeaderValue::from_static("127.0.0.1:45678"));
            h.insert(header::ORIGIN, HeaderValue::from_str(origin).unwrap());
            h.insert(
                header::ACCESS_CONTROL_REQUEST_METHOD,
                HeaderValue::from_static("GET"),
            );
            if let Some(site) = sfs {
                h.insert("sec-fetch-site", HeaderValue::from_static(site));
            }
            let resp = build_preflight_response(&h, port);
            assert_eq!(resp.status(), StatusCode::NO_CONTENT);
            assert_eq!(
                resp.headers().get(header::ACCESS_CONTROL_ALLOW_ORIGIN).unwrap(),
                origin
            );
            assert_eq!(
                resp.headers().get(header::ACCESS_CONTROL_ALLOW_METHODS).unwrap(),
                "GET, OPTIONS"
            );
            assert_eq!(
                resp.headers().get(header::ACCESS_CONTROL_ALLOW_HEADERS).unwrap(),
                "X-Apogee-Token"
            );
            assert_eq!(resp.headers().get(header::VARY).unwrap(), "Origin");
        }

        // Missing Origin -> 403
        let mut no_origin = HeaderMap::new();
        no_origin.insert(header::HOST, HeaderValue::from_static("127.0.0.1:45678"));
        assert_eq!(
            verify_loopback_preflight(&no_origin, port),
            Err(StatusCode::FORBIDDEN)
        );

        // External Origin -> 403
        let mut ext = HeaderMap::new();
        ext.insert(header::HOST, HeaderValue::from_static("127.0.0.1:45678"));
        ext.insert(header::ORIGIN, HeaderValue::from_static("https://evil.com"));
        assert_eq!(
            verify_loopback_preflight(&ext, port),
            Err(StatusCode::FORBIDDEN)
        );

        // Non-GET/OPTIONS ACRM -> 403
        let mut post_req = HeaderMap::new();
        post_req.insert(header::HOST, HeaderValue::from_static("127.0.0.1:45678"));
        post_req.insert(
            header::ORIGIN,
            HeaderValue::from_static("vscode-file://vscode-app"),
        );
        post_req.insert(
            header::ACCESS_CONTROL_REQUEST_METHOD,
            HeaderValue::from_static("POST"),
        );
        assert_eq!(
            verify_loopback_preflight(&post_req, port),
            Err(StatusCode::FORBIDDEN)
        );

        // Duplicate ACRM -> 403
        let mut dup_acrm = HeaderMap::new();
        dup_acrm.insert(header::HOST, HeaderValue::from_static("127.0.0.1:45678"));
        dup_acrm.insert(
            header::ORIGIN,
            HeaderValue::from_static("vscode-file://vscode-app"),
        );
        dup_acrm.append(
            header::ACCESS_CONTROL_REQUEST_METHOD,
            HeaderValue::from_static("GET"),
        );
        dup_acrm.append(
            header::ACCESS_CONTROL_REQUEST_METHOD,
            HeaderValue::from_static("POST"),
        );
        assert_eq!(
            verify_loopback_preflight(&dup_acrm, port),
            Err(StatusCode::FORBIDDEN)
        );

        // Non-ASCII electron origin -> 403
        let mut bad = HeaderMap::new();
        bad.insert(header::HOST, HeaderValue::from_static("127.0.0.1:45678"));
        bad.insert(
            header::ORIGIN,
            HeaderValue::from_bytes(b"plugin://swarm\x80").unwrap(),
        );
        assert_eq!(
            verify_loopback_preflight(&bad, port),
            Err(StatusCode::FORBIDDEN)
        );
    }
}
