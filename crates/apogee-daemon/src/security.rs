use axum::http::{HeaderMap, StatusCode, header};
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
    if origin.is_empty() || origin.bytes().any(|b| b.is_ascii_whitespace()) || origin.contains(',')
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
    !authority.is_empty() && !authority.contains(['/', '?', '#', '@'])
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

    let mut origin_count = 0usize;
    let mut trusted_local_electron_origin = false;
    for origin_hdr in headers.get_all(header::ORIGIN) {
        origin_count += 1;
        if origin_count > 1 {
            return Err(StatusCode::FORBIDDEN);
        }
        let Ok(origin) = origin_hdr.to_str() else {
            return Err(StatusCode::FORBIDDEN);
        };
        if is_disallowed_external_origin(origin) {
            return Err(StatusCode::FORBIDDEN);
        }
        trusted_local_electron_origin = is_trusted_local_electron_origin(origin);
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
