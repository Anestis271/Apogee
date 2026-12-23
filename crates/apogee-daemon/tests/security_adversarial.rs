use apogee_daemon::security::{AuthQuery, constant_time_eq, verify_loopback_request};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};

const VALID_PORT: u16 = 45678;
const VALID_TOKEN: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

fn valid_headers_with_host(host: &str) -> HeaderMap {
    let mut h = HeaderMap::new();
    h.insert(header::HOST, HeaderValue::from_str(host).unwrap());
    h.insert("x-apogee-token", HeaderValue::from_static(VALID_TOKEN));
    h
}

#[test]
fn host_header_fail_closed_rejections() {
    let empty_query = AuthQuery::default();

    // Missing Host header -> 403 FORBIDDEN (even with valid token!)
    let mut no_host = HeaderMap::new();
    no_host.insert("x-apogee-token", HeaderValue::from_static(VALID_TOKEN));
    assert_eq!(
        verify_loopback_request(&no_host, &empty_query, VALID_TOKEN, VALID_PORT),
        Err(StatusCode::FORBIDDEN),
        "missing Host header MUST be rejected with 403"
    );

    // Non-UTF-8 Host header -> 403 FORBIDDEN
    let mut bad_utf8_host = HeaderMap::new();
    bad_utf8_host.insert(
        header::HOST,
        HeaderValue::from_bytes(b"127.0.0.1:\xff").unwrap(),
    );
    bad_utf8_host.insert("x-apogee-token", HeaderValue::from_static(VALID_TOKEN));
    assert_eq!(
        verify_loopback_request(&bad_utf8_host, &empty_query, VALID_TOKEN, VALID_PORT),
        Err(StatusCode::FORBIDDEN)
    );

    let invalid_hosts = [
        "",
        "   ",
        // Missing port
        "127.0.0.1",
        "localhost",
        "[::1]",
        // Wrong port
        "127.0.0.1:45679",
        "127.0.0.1:4567",
        "localhost:8080",
        "[::1]:8080",
        // Invalid port values
        "127.0.0.1:0",
        "localhost:0",
        "[::1]:0",
        "127.0.0.1:99999",
        "127.0.0.1:65536",
        "127.0.0.1:-1",
        "127.0.0.1:",
        "127.0.0.1:abc",
        "[::1]:99999",
        "[::1]:",
        // Non-loopback hosts
        "evil.com:45678",
        "192.168.1.1:45678",
        "10.0.0.1:45678",
        "0.0.0.0:45678",
        "127.0.0.2:45678",
        "[::2]:45678",
        "[::]:45678",
        // Spoofed / malformed hosts
        "localhost.evil.com:45678",
        "127.0.0.1.evil.com:45678",
        "127.0.0.1@evil.com:45678",
        "localhost@evil.com:45678",
        "user:pass@127.0.0.1:45678",
        "127.0.0.1:45678/assets/kernel.js",
        "127.0.0.1:45678:45678",
        "127.0.0.1:45678 evil.com",
        "[::1]:45678:80",
        "[::1]evil:45678",
        "[::1",
        "::1:45678",
        "sub.localhost:45678",
    ];

    for host in invalid_hosts {
        let headers = valid_headers_with_host(host);
        assert_eq!(
            verify_loopback_request(&headers, &empty_query, VALID_TOKEN, VALID_PORT),
            Err(StatusCode::FORBIDDEN),
            "Host '{host}' MUST be rejected with 403"
        );
    }
}

#[test]
fn host_header_rejects_plus_signed_port() {
    let empty_query = AuthQuery::default();
    for host in [
        format!("127.0.0.1:+{VALID_PORT}"),
        format!("localhost:+{VALID_PORT}"),
        format!("[::1]:+{VALID_PORT}"),
    ] {
        let headers = valid_headers_with_host(&host);
        assert_eq!(
            verify_loopback_request(&headers, &empty_query, VALID_TOKEN, VALID_PORT),
            Err(StatusCode::FORBIDDEN),
            "Host '{host}' has RFC-invalid '+' sign in port and MUST be rejected with 403"
        );
    }
}

#[test]
fn host_header_accepts_valid_loopback_forms() {
    let empty_query = AuthQuery::default();
    for host in [
        format!("127.0.0.1:{VALID_PORT}"),
        format!("localhost:{VALID_PORT}"),
        format!("LOCALHOST:{VALID_PORT}"),
        format!("LocalHost:{VALID_PORT}"),
        format!("[::1]:{VALID_PORT}"),
    ] {
        let headers = valid_headers_with_host(&host);
        assert_eq!(
            verify_loopback_request(&headers, &empty_query, VALID_TOKEN, VALID_PORT),
            Ok(()),
            "valid loopback Host '{host}' MUST be accepted"
        );
    }
}

#[test]
fn sec_fetch_site_rejects_cross_site_and_allows_safe_values() {
    let empty_query = AuthQuery::default();

    for forbidden in ["cross-site", "CROSS-SITE", "Cross-Site", "  cross-site  "] {
        let mut headers = valid_headers_with_host(&format!("127.0.0.1:{VALID_PORT}"));
        headers.insert("sec-fetch-site", HeaderValue::from_str(forbidden).unwrap());
        assert_eq!(
            verify_loopback_request(&headers, &empty_query, VALID_TOKEN, VALID_PORT),
            Err(StatusCode::FORBIDDEN),
            "Sec-Fetch-Site '{forbidden}' MUST be rejected with 403"
        );
    }

    // Non-UTF-8 Sec-Fetch-Site -> 403
    let mut bad_utf8 = valid_headers_with_host(&format!("127.0.0.1:{VALID_PORT}"));
    bad_utf8.insert("sec-fetch-site", HeaderValue::from_bytes(b"\xff").unwrap());
    assert_eq!(
        verify_loopback_request(&bad_utf8, &empty_query, VALID_TOKEN, VALID_PORT),
        Err(StatusCode::FORBIDDEN)
    );

    // Allowed values + omitted
    for allowed in [Some("same-origin"), Some("none"), None] {
        let mut headers = valid_headers_with_host(&format!("127.0.0.1:{VALID_PORT}"));
        if let Some(val) = allowed {
            headers.insert("sec-fetch-site", HeaderValue::from_str(val).unwrap());
        }
        assert_eq!(
            verify_loopback_request(&headers, &empty_query, VALID_TOKEN, VALID_PORT),
            Ok(()),
            "Sec-Fetch-Site {allowed:?} MUST be allowed"
        );
    }

    // Trusted local Electron sub-panel origins (e.g. Swarm UI `plugin://`) send
    // `Sec-Fetch-Site: cross-site` to `127.0.0.1` and MUST be permitted when token & Host pass.
    for local_origin in [
        "plugin://swarm--swarm_board-57046",
        "vscode-webview://panel-1",
        "webview://artifact-1",
        "vscode-file://vscode-app",
        "app://antigravity",
    ] {
        let mut headers = valid_headers_with_host(&format!("127.0.0.1:{VALID_PORT}"));
        headers.insert(header::ORIGIN, HeaderValue::from_str(local_origin).unwrap());
        headers.insert("sec-fetch-site", HeaderValue::from_static("cross-site"));
        assert_eq!(
            verify_loopback_request(&headers, &empty_query, VALID_TOKEN, VALID_PORT),
            Ok(()),
            "trusted local Electron Origin '{local_origin}' with Sec-Fetch-Site: cross-site MUST be allowed"
        );
    }

    // Non-Electron origins (`null`, `http(s)://...`, `file://`) with `cross-site` MUST stay 403.
    for untrusted_origin in [
        "null",
        "file://",
        "http://127.0.0.1:5173",
        "https://evil.com",
    ] {
        let mut headers = valid_headers_with_host(&format!("127.0.0.1:{VALID_PORT}"));
        headers.insert(
            header::ORIGIN,
            HeaderValue::from_str(untrusted_origin).unwrap(),
        );
        headers.insert("sec-fetch-site", HeaderValue::from_static("cross-site"));
        assert_eq!(
            verify_loopback_request(&headers, &empty_query, VALID_TOKEN, VALID_PORT),
            Err(StatusCode::FORBIDDEN),
            "Origin '{untrusted_origin}' with Sec-Fetch-Site: cross-site MUST be rejected with 403"
        );
    }
}

#[test]
fn origin_header_rejects_external_http_origins_and_allows_trusted_origins() {
    let empty_query = AuthQuery::default();

    let blocked_origins = [
        "https://evil.com",
        "http://evil.com",
        "HTTPS://EVIL.COM",
        "  https://evil.com  ",
        "http://localhost.evil.com",
        "https://localhost.evil.com:45678",
        "http://127.0.0.1.evil.com",
        "http://localhost@evil.com",
        "https://127.0.0.1@evil.com",
        "http://user:pass@127.0.0.1:5173",
        "http://[::2]:8080",
        "http://192.168.1.1:8080",
        "http://0.0.0.0:45678",
        "http://127.0.0.2:45678",
        "http://",
        "https://",
        "http://[::1",
        "http://[::1]evil:8080",
    ];

    for origin in blocked_origins {
        let mut headers = valid_headers_with_host(&format!("127.0.0.1:{VALID_PORT}"));
        headers.insert(header::ORIGIN, HeaderValue::from_str(origin).unwrap());
        assert_eq!(
            verify_loopback_request(&headers, &empty_query, VALID_TOKEN, VALID_PORT),
            Err(StatusCode::FORBIDDEN),
            "external/malformed Origin '{origin}' MUST be rejected with 403"
        );
    }

    // Non-UTF-8 Origin -> 403
    let mut bad_utf8 = valid_headers_with_host(&format!("127.0.0.1:{VALID_PORT}"));
    bad_utf8.insert(
        header::ORIGIN,
        HeaderValue::from_bytes(b"https://evil.\xff").unwrap(),
    );
    assert_eq!(
        verify_loopback_request(&bad_utf8, &empty_query, VALID_TOKEN, VALID_PORT),
        Err(StatusCode::FORBIDDEN)
    );

    let allowed_origins = [
        "vscode-file://vscode-app",
        "vscode-webview://panel-1",
        "app://antigravity",
        "file://",
        "null",
        "http://127.0.0.1:5173",
        "http://localhost:3000",
        "https://localhost:8443",
        "http://[::1]:5173",
    ];

    for origin in allowed_origins {
        let mut headers = valid_headers_with_host(&format!("127.0.0.1:{VALID_PORT}"));
        headers.insert(header::ORIGIN, HeaderValue::from_str(origin).unwrap());
        assert_eq!(
            verify_loopback_request(&headers, &empty_query, VALID_TOKEN, VALID_PORT),
            Ok(()),
            "trusted Origin '{origin}' MUST be allowed"
        );
    }
}

#[test]
fn origin_header_rejects_smuggled_multi_origin_lists_and_invalid_ports() {
    let empty_query = AuthQuery::default();
    let smuggled_origins = [
        // RFC 6454 space-separated origin-list smuggling an external origin after localhost
        "http://localhost:3000 https://evil.com",
        "http://127.0.0.1:5173 https://evil.com",
        // Comma-separated multi-origin header folding
        "http://localhost:3000, https://evil.com",
        "http://127.0.0.1:5173,https://evil.com",
        // Malformed / non-numeric / out-of-range port suffixes on loopback origins
        "http://localhost:evil",
        "http://127.0.0.1:99999",
        "http://127.0.0.1:0",
        "http://[::1]:evil",
        "http://[::1]:99999",
    ];

    for origin in smuggled_origins {
        let mut headers = valid_headers_with_host(&format!("127.0.0.1:{VALID_PORT}"));
        headers.insert(header::ORIGIN, HeaderValue::from_str(origin).unwrap());
        assert_eq!(
            verify_loopback_request(&headers, &empty_query, VALID_TOKEN, VALID_PORT),
            Err(StatusCode::FORBIDDEN),
            "smuggled/malformed Origin '{origin}' MUST be rejected with 403"
        );
    }
}

#[test]
fn duplicate_security_headers_fail_closed() {
    let empty_query = AuthQuery::default();

    // 1. Duplicate Host headers (first valid, second external) -> MUST reject 403
    let mut dup_host = valid_headers_with_host(&format!("127.0.0.1:{VALID_PORT}"));
    dup_host.append(
        header::HOST,
        HeaderValue::from_str(&format!("evil.com:{VALID_PORT}")).unwrap(),
    );
    assert_eq!(
        verify_loopback_request(&dup_host, &empty_query, VALID_TOKEN, VALID_PORT),
        Err(StatusCode::FORBIDDEN),
        "duplicate Host headers MUST be rejected fail-closed with 403"
    );

    // 2. Duplicate Origin headers (first loopback, second external) -> MUST reject 403
    let mut dup_origin = valid_headers_with_host(&format!("127.0.0.1:{VALID_PORT}"));
    dup_origin.append(
        header::ORIGIN,
        HeaderValue::from_static("http://127.0.0.1:5173"),
    );
    dup_origin.append(header::ORIGIN, HeaderValue::from_static("https://evil.com"));
    assert_eq!(
        verify_loopback_request(&dup_origin, &empty_query, VALID_TOKEN, VALID_PORT),
        Err(StatusCode::FORBIDDEN),
        "second external Origin header MUST NOT be ignored"
    );

    // 3. Duplicate Sec-Fetch-Site headers (first same-origin, second cross-site) -> MUST reject 403
    let mut dup_sfs = valid_headers_with_host(&format!("127.0.0.1:{VALID_PORT}"));
    dup_sfs.append("sec-fetch-site", HeaderValue::from_static("same-origin"));
    dup_sfs.append("sec-fetch-site", HeaderValue::from_static("cross-site"));
    assert_eq!(
        verify_loopback_request(&dup_sfs, &empty_query, VALID_TOKEN, VALID_PORT),
        Err(StatusCode::FORBIDDEN),
        "second Sec-Fetch-Site: cross-site header MUST NOT be ignored"
    );
}

#[test]
fn token_auth_fail_closed_and_header_precedence() {
    let host_str = format!("127.0.0.1:{VALID_PORT}");

    // Empty expected_token -> 401 even if caller sends empty token
    let mut h_empty = HeaderMap::new();
    h_empty.insert(header::HOST, HeaderValue::from_str(&host_str).unwrap());
    h_empty.insert("x-apogee-token", HeaderValue::from_static(""));
    assert_eq!(
        verify_loopback_request(&h_empty, &AuthQuery::default(), "", VALID_PORT),
        Err(StatusCode::UNAUTHORIZED)
    );

    // expected_port == 0 -> 401 even with matching token
    let h_port0 = valid_headers_with_host("127.0.0.1:0");
    assert_eq!(
        verify_loopback_request(&h_port0, &AuthQuery::default(), VALID_TOKEN, 0),
        Err(StatusCode::UNAUTHORIZED)
    );

    // Missing token (no header, no query) -> 401
    let mut h_no_tok = HeaderMap::new();
    h_no_tok.insert(header::HOST, HeaderValue::from_str(&host_str).unwrap());
    assert_eq!(
        verify_loopback_request(&h_no_tok, &AuthQuery::default(), VALID_TOKEN, VALID_PORT),
        Err(StatusCode::UNAUTHORIZED)
    );

    // Wrong-length and off-by-one tokens -> 401
    let mut off_first = VALID_TOKEN.to_string();
    off_first.replace_range(0..1, "f");
    let mut off_mid = VALID_TOKEN.to_string();
    off_mid.replace_range(31..32, "0");
    let mut off_last = VALID_TOKEN.to_string();
    off_last.replace_range(63..64, "0");
    let shorter = &VALID_TOKEN[..63];
    let longer = format!("{VALID_TOKEN}0");

    for bad_tok in [
        "",
        shorter,
        longer.as_str(),
        off_first.as_str(),
        off_mid.as_str(),
        off_last.as_str(),
    ] {
        let mut h = HeaderMap::new();
        h.insert(header::HOST, HeaderValue::from_str(&host_str).unwrap());
        h.insert("x-apogee-token", HeaderValue::from_str(bad_tok).unwrap());
        assert_eq!(
            verify_loopback_request(&h, &AuthQuery::default(), VALID_TOKEN, VALID_PORT),
            Err(StatusCode::UNAUTHORIZED),
            "header token '{bad_tok}' MUST fail with 401"
        );

        let q = AuthQuery {
            token: Some(bad_tok.to_string()),
            path: None,
        };
        assert_eq!(
            verify_loopback_request(&h_no_tok, &q, VALID_TOKEN, VALID_PORT),
            Err(StatusCode::UNAUTHORIZED),
            "query token '{bad_tok}' MUST fail with 401"
        );
    }

    // Valid token via query only -> Ok
    let valid_query = AuthQuery {
        token: Some(VALID_TOKEN.to_string()),
        path: None,
    };
    assert_eq!(
        verify_loopback_request(&h_no_tok, &valid_query, VALID_TOKEN, VALID_PORT),
        Ok(())
    );

    // Valid token via X-Apogee-Token header only -> Ok
    let valid_hdr = valid_headers_with_host(&host_str);
    assert_eq!(
        verify_loopback_request(&valid_hdr, &AuthQuery::default(), VALID_TOKEN, VALID_PORT),
        Ok(())
    );

    // Header precedence: WRONG X-Apogee-Token header + VALID query token MUST fail with 401!
    for invalid_hdr_bytes in [b"wrong-token".as_slice(), b"".as_slice(), b"\xff\xfe".as_slice()] {
        let mut h = HeaderMap::new();
        h.insert(header::HOST, HeaderValue::from_str(&host_str).unwrap());
        h.insert(
            "x-apogee-token",
            HeaderValue::from_bytes(invalid_hdr_bytes).unwrap(),
        );
        assert_eq!(
            verify_loopback_request(&h, &valid_query, VALID_TOKEN, VALID_PORT),
            Err(StatusCode::UNAUTHORIZED),
            "explicit invalid X-Apogee-Token header MUST NOT fall back to query token"
        );
    }

    // Valid header + wrong query token -> Ok (header takes precedence)
    let wrong_query = AuthQuery {
        token: Some("wrong-query-token".to_string()),
        path: None,
    };
    assert_eq!(
        verify_loopback_request(&valid_hdr, &wrong_query, VALID_TOKEN, VALID_PORT),
        Ok(())
    );
}

#[test]
fn constant_time_eq_handles_boundaries_and_subtle_differences() {
    assert!(constant_time_eq("", ""));
    assert!(constant_time_eq(VALID_TOKEN, VALID_TOKEN));
    assert!(constant_time_eq("abc\0def", "abc\0def"));
    assert!(constant_time_eq("中文令牌-apogee", "中文令牌-apogee"));

    assert!(!constant_time_eq("", "a"));
    assert!(!constant_time_eq("a", ""));
    assert!(!constant_time_eq("abc", "abcd"));
    assert!(!constant_time_eq("Abc", "abc"));
    assert!(!constant_time_eq("abc\0def", "abc\0deg"));
    assert!(!constant_time_eq("测试点", "测试占"));

    // Flip every single bit of the 64-byte token independently
    let bytes = VALID_TOKEN.as_bytes();
    for i in 0..bytes.len() {
        let mut mutated = bytes.to_vec();
        mutated[i] ^= 0x01;
        if let Ok(s) = std::str::from_utf8(&mutated) {
            assert!(
                !constant_time_eq(VALID_TOKEN, s),
                "single-bit flip at byte {i} must return false"
            );
        }
    }
}

#[test]
fn sec_fetch_site_cross_site_rejects_external_null_loopback_and_smuggled_origins() {
    let empty_query = AuthQuery::default();
    let valid_host = format!("127.0.0.1:{VALID_PORT}");

    let rejected_with_cross_site = [
        "https://evil.com",
        "http://attacker.local",
        "http://evil.com:45678",
        "null",
        "NULL",
        "file://",
        "http://localhost:3000",
        "http://localhost:45678",
        "https://localhost:8443",
        "http://127.0.0.1:5173",
        "http://127.0.0.1:45678",
        "http://[::1]:5173",
        // Multi-origin smuggling
        "plugin://ok https://evil.com",
        "plugin://ok,https://evil.com",
        "https://evil.com plugin://ok",
        "vscode-webview://panel-1, https://evil.com",
        "vscode-webview://panel-1 plugin://ok",
    ];

    for origin in rejected_with_cross_site {
        let mut headers = valid_headers_with_host(&valid_host);
        headers.insert(header::ORIGIN, HeaderValue::from_str(origin).unwrap());
        headers.insert("sec-fetch-site", HeaderValue::from_static("cross-site"));
        assert_eq!(
            verify_loopback_request(&headers, &empty_query, VALID_TOKEN, VALID_PORT),
            Err(StatusCode::FORBIDDEN),
            "Origin '{origin}' with Sec-Fetch-Site: cross-site MUST be rejected with 403"
        );
    }

    // Multi-origin smuggling with trusted scheme must also fail when Sec-Fetch-Site is omitted
    for smuggled in [
        "plugin://ok https://evil.com",
        "plugin://ok,https://evil.com",
        "vscode-webview://panel-1, plugin://ok",
    ] {
        let mut headers = valid_headers_with_host(&valid_host);
        headers.insert(header::ORIGIN, HeaderValue::from_str(smuggled).unwrap());
        assert_eq!(
            verify_loopback_request(&headers, &empty_query, VALID_TOKEN, VALID_PORT),
            Err(StatusCode::FORBIDDEN),
            "multi-origin '{smuggled}' MUST be rejected even without Sec-Fetch-Site"
        );
    }

    // Duplicate Host / Origin / Sec-Fetch-Site MUST fail closed even with a trusted Electron Origin
    let mut dup_host = valid_headers_with_host(&valid_host);
    dup_host.append(header::HOST, HeaderValue::from_str(&valid_host).unwrap());
    dup_host.insert(header::ORIGIN, HeaderValue::from_static("plugin://swarm-ui"));
    dup_host.insert("sec-fetch-site", HeaderValue::from_static("cross-site"));
    assert_eq!(
        verify_loopback_request(&dup_host, &empty_query, VALID_TOKEN, VALID_PORT),
        Err(StatusCode::FORBIDDEN),
        "duplicate Host with trusted Origin MUST be rejected"
    );

    let mut dup_origin = valid_headers_with_host(&valid_host);
    dup_origin.append(header::ORIGIN, HeaderValue::from_static("plugin://swarm-ui"));
    dup_origin.append(
        header::ORIGIN,
        HeaderValue::from_static("vscode-webview://panel-1"),
    );
    dup_origin.insert("sec-fetch-site", HeaderValue::from_static("cross-site"));
    assert_eq!(
        verify_loopback_request(&dup_origin, &empty_query, VALID_TOKEN, VALID_PORT),
        Err(StatusCode::FORBIDDEN),
        "duplicate Origin headers MUST be rejected even when both look local"
    );

    for sfs_pair in [
        ["same-origin", "cross-site"],
        ["cross-site", "same-origin"],
        ["same-origin", "same-site"],
    ] {
        let mut dup_sfs = valid_headers_with_host(&valid_host);
        dup_sfs.insert(header::ORIGIN, HeaderValue::from_static("plugin://swarm-ui"));
        dup_sfs.append("sec-fetch-site", HeaderValue::from_static(sfs_pair[0]));
        dup_sfs.append("sec-fetch-site", HeaderValue::from_static(sfs_pair[1]));
        assert_eq!(
            verify_loopback_request(&dup_sfs, &empty_query, VALID_TOKEN, VALID_PORT),
            Err(StatusCode::FORBIDDEN),
            "duplicate Sec-Fetch-Site ({sfs_pair:?}) MUST be rejected"
        );
    }

    for folded_sfs in ["same-origin, cross-site", "cross-site, same-origin"] {
        let mut folded = valid_headers_with_host(&valid_host);
        folded.insert(header::ORIGIN, HeaderValue::from_static("plugin://swarm-ui"));
        folded.insert("sec-fetch-site", HeaderValue::from_str(folded_sfs).unwrap());
        assert_eq!(
            verify_loopback_request(&folded, &empty_query, VALID_TOKEN, VALID_PORT),
            Err(StatusCode::FORBIDDEN),
            "comma-folded Sec-Fetch-Site '{folded_sfs}' MUST be rejected"
        );
    }
}

#[test]
fn trusted_electron_origin_rejects_malformed_spoofed_and_smuggled_schemes() {
    let empty_query = AuthQuery::default();
    let valid_host = format!("127.0.0.1:{VALID_PORT}");

    // Valid single trusted Electron origins (including uppercase scheme) with cross-site + valid auth
    for valid_origin in [
        "plugin://swarm--swarm_board-57046",
        "PLUGIN://swarm--swarm_board-57046",
        "vscode-webview://panel-1",
        "webview://artifact-1",
        "vscode-file://vscode-app",
        "app://antigravity",
    ] {
        let mut hdrs = valid_headers_with_host(&valid_host);
        hdrs.insert(header::ORIGIN, HeaderValue::from_str(valid_origin).unwrap());
        hdrs.insert("sec-fetch-site", HeaderValue::from_static("cross-site"));
        assert_eq!(
            verify_loopback_request(&hdrs, &empty_query, VALID_TOKEN, VALID_PORT),
            Ok(()),
            "valid trusted local origin '{valid_origin}' MUST pass"
        );

        // Wrong Host port with trusted origin + cross-site -> 403
        let mut bad_host = valid_headers_with_host("127.0.0.1:45679");
        bad_host.insert(header::ORIGIN, HeaderValue::from_str(valid_origin).unwrap());
        bad_host.insert("sec-fetch-site", HeaderValue::from_static("cross-site"));
        assert_eq!(
            verify_loopback_request(&bad_host, &empty_query, VALID_TOKEN, VALID_PORT),
            Err(StatusCode::FORBIDDEN)
        );

        // Invalid token with trusted origin + cross-site -> 401
        let mut bad_tok = HeaderMap::new();
        bad_tok.insert(header::HOST, HeaderValue::from_str(&valid_host).unwrap());
        bad_tok.insert(header::ORIGIN, HeaderValue::from_str(valid_origin).unwrap());
        bad_tok.insert("sec-fetch-site", HeaderValue::from_static("cross-site"));
        bad_tok.insert("x-apogee-token", HeaderValue::from_static("wrong-token"));
        assert_eq!(
            verify_loopback_request(&bad_tok, &empty_query, VALID_TOKEN, VALID_PORT),
            Err(StatusCode::UNAUTHORIZED)
        );
    }

    // Malformed / spoofed / smuggled scheme tricks MUST be rejected BOTH with and without cross-site
    let malformed_or_spoofed = [
        // Empty authority
        "plugin://",
        "PLUGIN://",
        "PlUgIn://",
        "vscode-webview://",
        "webview://",
        "vscode-file://",
        "app://",
        // Whitespace / tab smuggling
        "plugin://a b",
        "plugin://a\tb",
        "vscode-webview://panel 1",
        " plugin://ok",
        "plugin://ok ",
        // Userinfo @ smuggling
        "plugin://foo@bar",
        "plugin://trusted@evil.com",
        "PlUgIn://foo@bar",
        "vscode-webview://user:pass@evil.com",
        "app://user@evil.com",
        // Path / query / fragment smuggling
        "plugin://ok/evil",
        "plugin://ok?leak=1",
        "plugin://ok#frag",
        "vscode-file://vscode-app/../../etc",
        // Missing // (opaque scheme)
        "plugin:evil",
        "Plugin:evil",
        "vscode-webview:evil",
        "app:evil",
        "http:evil.com",
        "https:evil.com",
        // Prefix / suffix spoofing
        "plugin-evil://x",
        "PLUGIN-EVIL://x",
        "vscode-webview-evil://x",
        "webview-evil://x",
        "vscode-file-evil://x",
        "app-evil://x",
        "evil-plugin://x",
        "xplugin://y",
        "evil://attacker",
    ];

    for bad_origin in malformed_or_spoofed {
        let mut with_cross_site = valid_headers_with_host(&valid_host);
        with_cross_site.insert(header::ORIGIN, HeaderValue::from_str(bad_origin).unwrap());
        with_cross_site.insert("sec-fetch-site", HeaderValue::from_static("cross-site"));
        assert_eq!(
            verify_loopback_request(&with_cross_site, &empty_query, VALID_TOKEN, VALID_PORT),
            Err(StatusCode::FORBIDDEN),
            "malformed/spoofed Origin '{bad_origin}' with cross-site MUST be rejected with 403"
        );

        let mut without_cross_site = valid_headers_with_host(&valid_host);
        without_cross_site.insert(header::ORIGIN, HeaderValue::from_str(bad_origin).unwrap());
        assert_eq!(
            verify_loopback_request(&without_cross_site, &empty_query, VALID_TOKEN, VALID_PORT),
            Err(StatusCode::FORBIDDEN),
            "malformed/spoofed Origin '{bad_origin}' without cross-site MUST be rejected with 403"
        );
    }

    // CRLF / LF header injection values cannot even be constructed as valid HeaderValues
    assert!(HeaderValue::from_str("plugin://foo\r\n").is_err());
    assert!(HeaderValue::from_str("plugin://foo\nX-Bypass: 1").is_err());
}
