use apogee_daemon::runtime::{CapabilitiesCache, OrderedConfigPersister};
use apogee_daemon::security::{
    AuthQuery, build_preflight_response, verify_loopback_preflight, verify_loopback_request,
};
use apogee_protocol::{
    ApogeeConfig, DaemonCapabilities, FontInstallSource, RecommendedFontStatus,
};
use axum::Router;
use axum::extract::State;
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Barrier};
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

const PORT: u16 = 54321;
const TOKEN: &str = "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789";

struct TempDirGuard(PathBuf);

impl TempDirGuard {
    fn new(label: &str) -> Self {
        static COUNTER: AtomicUsize = AtomicUsize::new(0);
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "apogee-daemon-adv-{label}-{}-{n}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("create temp test dir");
        Self(dir)
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn make_caps(font: &str) -> DaemonCapabilities {
    DaemonCapabilities {
        platform: "windows".into(),
        wallpaper_worker_available: true,
        we_workshop_supported: false,
        we_live_capture_supported: false,
        pure_rust_diff: true,
        subpanel_attach_supported: true,
        system_terminal_font: Some(font.into()),
        recommended_fonts: None,
    }
}

fn make_preflight_headers(
    host: Option<&str>,
    origin: Option<&str>,
    acrm: Option<&str>,
    sec_fetch_site: Option<&str>,
) -> HeaderMap {
    let mut h = HeaderMap::new();
    if let Some(v) = host {
        h.insert(header::HOST, HeaderValue::from_str(v).unwrap());
    }
    if let Some(v) = origin {
        h.insert(header::ORIGIN, HeaderValue::from_str(v).unwrap());
    }
    if let Some(v) = acrm {
        h.insert(
            header::ACCESS_CONTROL_REQUEST_METHOD,
            HeaderValue::from_str(v).unwrap(),
        );
    }
    if let Some(v) = sec_fetch_site {
        h.insert("sec-fetch-site", HeaderValue::from_str(v).unwrap());
    }
    h
}

// ============================================================================
// 1. CORS OPTIONS Preflight & Loopback Security Hardening
// ============================================================================

#[test]
fn preflight_accepts_all_valid_loopback_hosts_and_allowlisted_origins_without_token() {
    let valid_hosts = [
        format!("127.0.0.1:{PORT}"),
        format!("localhost:{PORT}"),
        format!("LOCALHOST:{PORT}"),
        format!("[::1]:{PORT}"),
    ];
    let valid_origins_and_sites: &[(&str, Option<&str>)] = &[
        ("vscode-file://vscode-app", Some("cross-site")),
        ("vscode-webview://swarm-ui-99", Some("cross-site")),
        ("webview://artifact-pane", Some("cross-site")),
        ("plugin://swarm--board-1234", Some("cross-site")),
        ("app://antigravity", Some("cross-site")),
        ("PLUGIN://UPPER-CASE-SCHEME", Some("cross-site")),
        ("http://127.0.0.1:5173", Some("same-site")),
        ("https://localhost:8443", Some("same-origin")),
        ("http://[::1]:3000", None),
        ("file://", None),
        ("null", None),
    ];

    for host in &valid_hosts {
        for &(origin, sfs) in valid_origins_and_sites {
            for acrm in [None, Some("GET"), Some("OPTIONS"), Some("get"), Some("  OPTIONS  ")] {
                let hdrs = make_preflight_headers(Some(host), Some(origin), acrm, sfs);
                // Must pass WITHOUT any X-Apogee-Token header!
                assert_eq!(
                    verify_loopback_preflight(&hdrs, PORT).as_deref(),
                    Ok(origin),
                    "preflight should allow host={host} origin={origin} acrm={acrm:?} sfs={sfs:?}"
                );

                let resp = build_preflight_response(&hdrs, PORT);
                assert_eq!(resp.status(), StatusCode::NO_CONTENT);
                assert_eq!(
                    resp.headers()
                        .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                        .and_then(|v| v.to_str().ok()),
                    Some(origin),
                    "ACAO must reflect exact verified origin, never '*'"
                );
                assert_eq!(
                    resp.headers()
                        .get(header::ACCESS_CONTROL_ALLOW_METHODS)
                        .and_then(|v| v.to_str().ok()),
                    Some("GET, OPTIONS")
                );
                assert_eq!(
                    resp.headers()
                        .get(header::ACCESS_CONTROL_ALLOW_HEADERS)
                        .and_then(|v| v.to_str().ok()),
                    Some("X-Apogee-Token")
                );
                assert_eq!(
                    resp.headers()
                        .get(header::VARY)
                        .and_then(|v| v.to_str().ok()),
                    Some("Origin")
                );
            }
        }
    }
}

#[test]
fn preflight_fails_closed_on_host_origin_acrm_and_sec_fetch_site_attacks() {
    let valid_host = format!("127.0.0.1:{PORT}");

    // 1. expected_port == 0 fails closed with 403 and zero CORS headers
    let h_zero = make_preflight_headers(
        Some("127.0.0.1:0"),
        Some("vscode-file://vscode-app"),
        Some("GET"),
        None,
    );
    assert_eq!(verify_loopback_preflight(&h_zero, 0), Err(StatusCode::FORBIDDEN));
    let r_zero = build_preflight_response(&h_zero, 0);
    assert_eq!(r_zero.status(), StatusCode::FORBIDDEN);
    assert!(r_zero.headers().get(header::ACCESS_CONTROL_ALLOW_ORIGIN).is_none());

    // 2. Host spoofing / IPv4-IPv6 mismatch / port mismatch / missing Host
    let bad_hosts = [
        None,
        Some(""),
        Some("127.0.0.1"),
        Some("127.0.0.1:54322"),
        Some("127.0.0.1:+54321"),
        Some("localhost:54322"),
        Some("[::1]:54322"),
        Some("[::2]:54321"),
        Some("[::]:54321"),
        Some("127.0.0.2:54321"),
        Some("0.0.0.0:54321"),
        Some("evil.com:54321"),
        Some("localhost.evil.com:54321"),
    ];
    for host in bad_hosts {
        let hdrs = make_preflight_headers(
            host,
            Some("vscode-file://vscode-app"),
            Some("GET"),
            Some("cross-site"),
        );
        assert_eq!(
            verify_loopback_preflight(&hdrs, PORT),
            Err(StatusCode::FORBIDDEN),
            "bad Host {host:?} must fail preflight with 403"
        );
        let resp = build_preflight_response(&hdrs, PORT);
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);
        assert!(resp.headers().get(header::ACCESS_CONTROL_ALLOW_ORIGIN).is_none());
    }

    // 3. Disallowed, wildcard, smuggled, and crafted Electron origins (including backslash/delimiters)
    let bad_origins = [
        None,
        Some(""),
        Some("*"),
        Some("https://evil.com"),
        Some("http://evil.com:54321"),
        Some("http://127.0.0.1:5173, https://evil.com"),
        Some("http://localhost:3000 https://evil.com"),
        Some("plugin://ok, https://evil.com"),
        Some("plugin://ok\thttps://evil.com"),
        Some("plugin://"),
        Some("vscode-file://"),
        Some("vscode-webview://"),
        Some("webview://"),
        Some("app://"),
        // Backslash & URI delimiter smuggling in Electron scheme authorities
        Some("plugin://ok\\evil"),
        Some("vscode-file://vscode-app\\..\\secret"),
        Some("app://host\"quoted"),
        Some("app://host<tag>"),
        Some("plugin://host`tick"),
        Some("plugin://host{brace}"),
        Some("plugin://host|pipe"),
        Some("plugin://host^caret"),
        Some("plugin://ok/path"),
        Some("plugin://ok?q=1"),
        Some("plugin://ok#frag"),
        Some("plugin://user@evil.com"),
        Some("NULL"),
        Some("file:///C:/Windows/win.ini"),
        Some("chrome-extension://abcdefghijklmnop"),
        Some("devtools://devtools"),
    ];
    for origin in bad_origins {
        let hdrs = make_preflight_headers(Some(&valid_host), origin, Some("GET"), None);
        assert_eq!(
            verify_loopback_preflight(&hdrs, PORT),
            Err(StatusCode::FORBIDDEN),
            "bad Origin {origin:?} must fail preflight with 403"
        );
        let resp = build_preflight_response(&hdrs, PORT);
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);
        assert!(resp.headers().get(header::ACCESS_CONTROL_ALLOW_ORIGIN).is_none());

        // Same crafted Electron origins MUST ALSO fail verify_loopback_request even with a valid token!
        if let Some(o) = origin {
            let mut req_hdrs = HeaderMap::new();
            req_hdrs.insert(header::HOST, HeaderValue::from_str(&valid_host).unwrap());
            req_hdrs.insert(header::ORIGIN, HeaderValue::from_str(o).unwrap());
            req_hdrs.insert("x-apogee-token", HeaderValue::from_static(TOKEN));
            assert_eq!(
                verify_loopback_request(&req_hdrs, &AuthQuery::default(), TOKEN, PORT),
                Err(StatusCode::FORBIDDEN),
                "bad Origin {o:?} must fail verify_loopback_request with 403"
            );
        }
    }

    // 4. Non-Electron origins (`null`, `file://`, loopback HTTP) with `Sec-Fetch-Site: cross-site` -> 403
    for non_electron in ["null", "file://", "http://127.0.0.1:5173", "http://localhost:3000"] {
        let hdrs = make_preflight_headers(
            Some(&valid_host),
            Some(non_electron),
            Some("GET"),
            Some("cross-site"),
        );
        assert_eq!(
            verify_loopback_preflight(&hdrs, PORT),
            Err(StatusCode::FORBIDDEN),
            "Origin '{non_electron}' + Sec-Fetch-Site: cross-site must fail preflight"
        );
    }

    // 5. Disallowed Access-Control-Request-Method values -> 403
    for bad_method in [
        "",
        "   ",
        "POST",
        "PUT",
        "DELETE",
        "PATCH",
        "HEAD",
        "TRACE",
        "CONNECT",
        "GET, OPTIONS",
        "GET POST",
    ] {
        let hdrs = make_preflight_headers(
            Some(&valid_host),
            Some("vscode-file://vscode-app"),
            Some(bad_method),
            Some("cross-site"),
        );
        assert_eq!(
            verify_loopback_preflight(&hdrs, PORT),
            Err(StatusCode::FORBIDDEN),
            "ACRM '{bad_method}' must fail preflight with 403"
        );
    }

    // 6. Non-UTF-8 ACRM & non-ASCII Origin -> 403
    let mut bad_utf8_acrm =
        make_preflight_headers(Some(&valid_host), Some("vscode-file://vscode-app"), None, None);
    bad_utf8_acrm.insert(
        header::ACCESS_CONTROL_REQUEST_METHOD,
        HeaderValue::from_bytes(b"GET\xff").unwrap(),
    );
    assert_eq!(
        verify_loopback_preflight(&bad_utf8_acrm, PORT),
        Err(StatusCode::FORBIDDEN)
    );

    // 7. Duplicate Host, Origin, Sec-Fetch-Site, and ACRM headers -> 403
    let mut dup_origin =
        make_preflight_headers(Some(&valid_host), Some("plugin://swarm-a"), Some("GET"), None);
    dup_origin.append(header::ORIGIN, HeaderValue::from_static("plugin://swarm-b"));
    assert_eq!(
        verify_loopback_preflight(&dup_origin, PORT),
        Err(StatusCode::FORBIDDEN)
    );

    let mut dup_host =
        make_preflight_headers(Some(&valid_host), Some("plugin://swarm-a"), Some("GET"), None);
    dup_host.append(header::HOST, HeaderValue::from_str(&valid_host).unwrap());
    assert_eq!(
        verify_loopback_preflight(&dup_host, PORT),
        Err(StatusCode::FORBIDDEN)
    );

    let mut dup_acrm =
        make_preflight_headers(Some(&valid_host), Some("plugin://swarm-a"), Some("GET"), None);
    dup_acrm.append(
        header::ACCESS_CONTROL_REQUEST_METHOD,
        HeaderValue::from_static("OPTIONS"),
    );
    assert_eq!(
        verify_loopback_preflight(&dup_acrm, PORT),
        Err(StatusCode::FORBIDDEN)
    );
}

#[tokio::test]
async fn axum_options_preflight_routes_enforce_contract_over_loopback_http() {
    async fn options_handler(headers: HeaderMap, State(port): State<u16>) -> Response {
        build_preflight_response(&headers, port)
    }
    async fn dummy_get() -> Response {
        StatusCode::OK.into_response()
    }

    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let port = listener.local_addr().unwrap().port();

    let app = Router::new()
        .route("/assets/{*path}", get(dummy_get).options(options_handler))
        .route("/fonts", get(dummy_get).options(options_handler))
        .route("/fonts/{*name}", get(dummy_get).options(options_handler))
        .with_state(port);

    let server = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    async fn send_raw_http(port: u16, req: &str) -> String {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).await.expect("connect");
        stream.write_all(req.as_bytes()).await.expect("write");
        let mut buf = Vec::new();
        stream.read_to_end(&mut buf).await.expect("read");
        String::from_utf8_lossy(&buf).into_owned()
    }

    let routes = [
        "/assets/kernel.js",
        "/assets/plugins/theme-optics.js",
        "/fonts",
        "/fonts/MapleMono-VF.woff2",
    ];

    for route in routes {
        // 1. Valid trusted Electron cross-site preflight -> 204 + exact reflection + Vary: Origin
        let ok_req = format!(
            "OPTIONS {route} HTTP/1.1\r\n\
             Host: 127.0.0.1:{port}\r\n\
             Origin: plugin://swarm--board-42\r\n\
             Sec-Fetch-Site: cross-site\r\n\
             Access-Control-Request-Method: GET\r\n\
             Access-Control-Request-Headers: X-Apogee-Token\r\n\
             Connection: close\r\n\r\n"
        );
        let ok_resp = send_raw_http(port, &ok_req).await;
        let lower = ok_resp.to_ascii_lowercase();
        assert!(
            ok_resp.starts_with("HTTP/1.1 204"),
            "expected 204 on OPTIONS {route}, got:\n{ok_resp}"
        );
        assert!(lower.contains("access-control-allow-origin: plugin://swarm--board-42\r\n"));
        assert!(lower.contains("access-control-allow-methods: get, options\r\n"));
        assert!(lower.contains("access-control-allow-headers: x-apogee-token\r\n"));
        assert!(lower.contains("vary: origin\r\n"));

        // 2. External origin preflight -> 403 Forbidden with ZERO ACAO reflection
        let bad_origin_req = format!(
            "OPTIONS {route} HTTP/1.1\r\n\
             Host: 127.0.0.1:{port}\r\n\
             Origin: https://attacker.example\r\n\
             Access-Control-Request-Method: GET\r\n\
             Connection: close\r\n\r\n"
        );
        let bad_resp = send_raw_http(port, &bad_origin_req).await;
        assert!(
            bad_resp.starts_with("HTTP/1.1 403"),
            "expected 403 on evil Origin OPTIONS {route}, got:\n{bad_resp}"
        );
        assert!(
            !bad_resp
                .to_ascii_lowercase()
                .contains("access-control-allow-origin"),
            "403 preflight MUST NOT emit Access-Control-Allow-Origin"
        );

        // 3. Disallowed POST method preflight -> 403
        let post_req = format!(
            "OPTIONS {route} HTTP/1.1\r\n\
             Host: 127.0.0.1:{port}\r\n\
             Origin: vscode-file://vscode-app\r\n\
             Access-Control-Request-Method: POST\r\n\
             Connection: close\r\n\r\n"
        );
        let post_resp = send_raw_http(port, &post_req).await;
        assert!(
            post_resp.starts_with("HTTP/1.1 403"),
            "expected 403 on POST preflight {route}, got:\n{post_resp}"
        );
    }

    server.abort();
}

// ============================================================================
// 2. OrderedConfigPersister Adversarial Concurrency & Ordering
// ============================================================================

#[tokio::test]
async fn ordered_config_persister_rejects_zero_duplicates_and_out_of_order_revisions() {
    let dir = TempDirGuard::new("persister-order");
    let cfg_path = dir.0.join("config.json");
    let persister = OrderedConfigPersister::new();

    // rev 0 is never persisted
    let cfg0 = ApogeeConfig::default();
    assert!(!persister.persist_ordered(cfg_path.clone(), cfg0, 0).await);
    assert!(!cfg_path.exists());
    assert_eq!(persister.last_persisted_rev().await, 0);

    // rev 5 persists
    let mut cfg5 = ApogeeConfig::default();
    cfg5.typography.mono_family = "Rev5".into();
    assert!(persister.persist_ordered(cfg_path.clone(), cfg5.clone(), 5).await);
    assert_eq!(persister.last_persisted_rev().await, 5);
    assert_eq!(persister.highest_seen_rev(), 5);

    // Duplicate rev 5 and stale revs 1..=4 are skipped without overwriting disk
    for stale_rev in [5u64, 4, 3, 2, 1, 0] {
        let mut stale = ApogeeConfig::default();
        stale.typography.mono_family = format!("Stale{stale_rev}");
        assert!(
            !persister.persist_ordered(cfg_path.clone(), stale, stale_rev).await,
            "stale/duplicate rev {stale_rev} must return false"
        );
    }

    let on_disk: ApogeeConfig =
        serde_json::from_slice(&std::fs::read(&cfg_path).unwrap()).unwrap();
    assert_eq!(on_disk.typography.mono_family, "Rev5");

    // Boundary u64::MAX succeeds without overflow
    let mut cfg_max = ApogeeConfig::default();
    cfg_max.typography.mono_family = "RevMax".into();
    assert!(
        persister
            .persist_ordered(cfg_path.clone(), cfg_max, u64::MAX)
            .await
    );
    assert_eq!(persister.last_persisted_rev().await, u64::MAX);
    assert_eq!(persister.highest_seen_rev(), u64::MAX);
}

#[tokio::test]
async fn ordered_config_persister_blocks_delayed_older_rev_after_newer_failure_and_allows_retry_of_same_rev() {
    let dir = TempDirGuard::new("persister-retry");
    let cfg_path = dir.0.join("config.json");
    // Block config.json by making it a directory so rev 10 fails atomically
    std::fs::create_dir_all(&cfg_path).unwrap();

    let persister = OrderedConfigPersister::new();
    let mut cfg10 = ApogeeConfig::default();
    cfg10.typography.mono_family = "Rev10".into();
    assert!(!persister.persist_ordered(cfg_path.clone(), cfg10.clone(), 10).await);
    assert_eq!(persister.highest_seen_rev(), 10);
    assert_eq!(persister.last_persisted_rev().await, 0);

    // Remove the blocking directory
    std::fs::remove_dir(&cfg_path).unwrap();

    // Delayed rev 9 MUST STILL be rejected because highest_seen_rev is 10
    let mut cfg9 = ApogeeConfig::default();
    cfg9.typography.mono_family = "StaleRev9".into();
    assert!(!persister.persist_ordered(cfg_path.clone(), cfg9, 9).await);
    assert!(!cfg_path.exists());

    // Retrying rev 10 itself (same as highest_seen_rev, > last_persisted_rev=0) succeeds cleanly
    assert!(persister.persist_ordered(cfg_path.clone(), cfg10, 10).await);
    assert_eq!(persister.last_persisted_rev().await, 10);
    let persisted: ApogeeConfig =
        serde_json::from_slice(&std::fs::read(&cfg_path).unwrap()).unwrap();
    assert_eq!(persisted.typography.mono_family, "Rev10");
}

#[tokio::test]
async fn ordered_config_persister_rapid_concurrent_storm_leaves_highest_valid_snapshot() {
    let dir = TempDirGuard::new("persister-storm");
    let cfg_path = dir.0.join("config.json");
    let persister = Arc::new(OrderedConfigPersister::new());

    // Launch 32 concurrent tasks in shuffled order
    let revs: Vec<u64> = (1..=32).map(|i| ((i * 19) % 32) + 1).collect();
    let mut handles = Vec::with_capacity(revs.len());
    for rev in revs {
        let p = Arc::clone(&persister);
        let path = cfg_path.clone();
        handles.push(tokio::spawn(async move {
            let mut cfg = ApogeeConfig::default();
            cfg.typography.mono_family = format!("StormFont-{rev}");
            cfg.soft_glass.master_intensity = (rev as f32) * 0.05;
            p.persist_ordered(path, cfg, rev).await
        }));
    }

    let mut write_count = 0usize;
    for h in handles {
        if h.await.unwrap() {
            write_count += 1;
        }
    }

    assert!(write_count >= 1);
    assert_eq!(persister.highest_seen_rev(), 32);
    assert_eq!(persister.last_persisted_rev().await, 32);
    let persisted: ApogeeConfig =
        serde_json::from_slice(&std::fs::read(&cfg_path).unwrap()).unwrap();
    assert_eq!(persister.last_persisted_rev().await, 32);
    assert_eq!(persister.highest_seen_rev(), 32);
    assert_eq!(persisted.typography.mono_family, "StormFont-32");
}

// ============================================================================
// 3. CapabilitiesCache Concurrency & Invalidation Race Defense
// ============================================================================

#[tokio::test]
async fn capabilities_cache_invalidate_mid_flight_blocks_stale_repopulation_for_get_or_build_and_refresh() {
    let cache = Arc::new(CapabilitiesCache::new());

    // 1. Mid-flight invalidate during `get_or_build`:
    //    Builder A starts probing stale "OldFont", pauses on barrier; meanwhile `invalidate()` runs.
    //    When Builder A completes, it MUST NOT poison `cached` with "OldFont"!
    let started_barrier = Arc::new(Barrier::new(2));
    let release_barrier = Arc::new(Barrier::new(2));

    let c1 = Arc::clone(&cache);
    let sb1 = Arc::clone(&started_barrier);
    let rb1 = Arc::clone(&release_barrier);
    let inflight_build = tokio::spawn(async move {
        c1.get_or_build(move || {
            sb1.wait();
            rb1.wait();
            make_caps("StaleOldFont")
        })
        .await
    });

    // Deterministically wait until Builder A is inside `spawn_blocking`
    tokio::task::spawn_blocking({
        let sb = Arc::clone(&started_barrier);
        move || sb.wait()
    })
    .await
    .unwrap();

    // Invalidate while Builder A is mid-flight
    cache.invalidate().await;

    // Release Builder A
    tokio::task::spawn_blocking({
        let rb = Arc::clone(&release_barrier);
        move || rb.wait()
    })
    .await
    .unwrap();

    let returned_a = inflight_build.await.unwrap();
    assert_eq!(returned_a.system_terminal_font.as_deref(), Some("StaleOldFont"));

    // Cache MUST remain empty (not poisoned by pre-invalidation Builder A)!
    assert!(
        cache.get_cached().await.is_none(),
        "stale pre-invalidation get_or_build MUST NOT repopulate CapabilitiesCache"
    );

    // Subsequent get_or_build MUST probe fresh "FreshFontV2"
    let fresh = cache.get_or_build(|| make_caps("FreshFontV2")).await;
    assert_eq!(fresh.system_terminal_font.as_deref(), Some("FreshFontV2"));
    assert_eq!(
        cache
            .get_cached()
            .await
            .and_then(|c| c.system_terminal_font),
        Some("FreshFontV2".to_string())
    );

    // 2. Mid-flight invalidate during `refresh`:
    let started_r = Arc::new(Barrier::new(2));
    let release_r = Arc::new(Barrier::new(2));
    let c2 = Arc::clone(&cache);
    let sr1 = Arc::clone(&started_r);
    let rr1 = Arc::clone(&release_r);
    let inflight_refresh = tokio::spawn(async move {
        c2.refresh(move || {
            sr1.wait();
            rr1.wait();
            make_caps("StaleRefreshFont")
        })
        .await
    });

    tokio::task::spawn_blocking({
        let sr = Arc::clone(&started_r);
        move || sr.wait()
    })
    .await
    .unwrap();

    cache.invalidate().await;

    tokio::task::spawn_blocking({
        let rr = Arc::clone(&release_r);
        move || rr.wait()
    })
    .await
    .unwrap();

    let _ = inflight_refresh.await.unwrap();
    assert!(
        cache.get_cached().await.is_none(),
        "stale pre-invalidation refresh MUST NOT repopulate CapabilitiesCache"
    );

    // Next get_or_build probes fresh V3
    let v3 = cache.get_or_build(|| make_caps("FreshFontV3")).await;
    assert_eq!(v3.system_terminal_font.as_deref(), Some("FreshFontV3"));
}

#[tokio::test]
async fn capabilities_cache_update_recommended_fonts_and_concurrent_waiters() {
    let cache = Arc::new(CapabilitiesCache::new());

    // update_recommended_fonts on empty cache is a safe no-op
    let font_list = vec![RecommendedFontStatus {
        id: "maple-mono".into(),
        family: "Maple Mono".into(),
        source: FontInstallSource::LocalDir,
        download_mb: 8,
    }];
    cache.update_recommended_fonts(font_list.clone()).await;
    assert!(cache.get_cached().await.is_none());

    // 16 concurrent callers coalesce onto a single blocking build
    let probe_count = Arc::new(AtomicUsize::new(0));
    let mut tasks = Vec::new();
    for _ in 0..16 {
        let c = Arc::clone(&cache);
        let cnt = Arc::clone(&probe_count);
        tasks.push(tokio::spawn(async move {
            c.get_or_build(move || {
                cnt.fetch_add(1, Ordering::SeqCst);
                std::thread::sleep(Duration::from_millis(10));
                make_caps("CoalescedFont")
            })
            .await
        }));
    }
    for t in tasks {
        let caps = t.await.unwrap();
        assert_eq!(caps.system_terminal_font.as_deref(), Some("CoalescedFont"));
    }
    assert_eq!(probe_count.load(Ordering::SeqCst), 1);

    // Patch recommended_fonts in place
    cache.update_recommended_fonts(font_list.clone()).await;
    let patched = cache.get_cached().await.expect("cached");
    assert_eq!(patched.recommended_fonts, Some(font_list));

    // Invalidate drops patched snapshot cleanly
    cache.invalidate().await;
    assert!(cache.get_cached().await.is_none());
}

#[tokio::test]
async fn capabilities_cache_update_recommended_fonts_is_not_clobbered_by_inflight_get_or_build_or_refresh() {
    let cache = Arc::new(CapabilitiesCache::new());
    let stale_fonts = vec![RecommendedFontStatus {
        id: "maple-mono".into(),
        family: "Maple Mono".into(),
        source: FontInstallSource::Missing,
        download_mb: 8,
    }];
    let fresh_fonts = vec![RecommendedFontStatus {
        id: "maple-mono".into(),
        family: "Maple Mono".into(),
        source: FontInstallSource::LocalDir,
        download_mb: 8,
    }];

    // 1. Race `update_recommended_fonts` during cold `get_or_build`
    let started_b = Arc::new(Barrier::new(2));
    let release_b = Arc::new(Barrier::new(2));
    let c1 = Arc::clone(&cache);
    let sb1 = Arc::clone(&started_b);
    let rb1 = Arc::clone(&release_b);
    let stale_for_build = stale_fonts.clone();
    let inflight_build = tokio::spawn(async move {
        c1.get_or_build(move || {
            sb1.wait();
            rb1.wait();
            let mut caps = make_caps("TermA");
            caps.recommended_fonts = Some(stale_for_build);
            caps
        })
        .await
    });

    tokio::task::spawn_blocking({
        let sb = Arc::clone(&started_b);
        move || sb.wait()
    })
    .await
    .unwrap();

    // Font sync finishes while cold get_or_build is still probing stale disk state
    cache.update_recommended_fonts(fresh_fonts.clone()).await;

    tokio::task::spawn_blocking({
        let rb = Arc::clone(&release_b);
        move || rb.wait()
    })
    .await
    .unwrap();

    let built = inflight_build.await.unwrap();
    assert_eq!(built.system_terminal_font.as_deref(), Some("TermA"));
    assert_eq!(
        built.recommended_fonts,
        Some(fresh_fonts.clone()),
        "in-flight cold get_or_build MUST NOT clobber fresher update_recommended_fonts"
    );
    assert_eq!(
        cache.get_cached().await.and_then(|c| c.recommended_fonts),
        Some(fresh_fonts.clone())
    );

    // 2. Race `update_recommended_fonts` during warm `refresh`
    let newer_fonts = vec![
        RecommendedFontStatus {
            id: "maple-mono".into(),
            family: "Maple Mono".into(),
            source: FontInstallSource::LocalDir,
            download_mb: 8,
        },
        RecommendedFontStatus {
            id: "noto-sans-sc".into(),
            family: "Noto Sans SC".into(),
            source: FontInstallSource::LocalDir,
            download_mb: 16,
        },
    ];
    let started_r = Arc::new(Barrier::new(2));
    let release_r = Arc::new(Barrier::new(2));
    let c2 = Arc::clone(&cache);
    let sr1 = Arc::clone(&started_r);
    let rr1 = Arc::clone(&release_r);
    let inflight_refresh = tokio::spawn(async move {
        c2.refresh(move || {
            sr1.wait();
            rr1.wait();
            let mut caps = make_caps("TermB");
            caps.recommended_fonts = Some(stale_fonts);
            caps
        })
        .await
    });

    tokio::task::spawn_blocking({
        let sr = Arc::clone(&started_r);
        move || sr.wait()
    })
    .await
    .unwrap();

    cache.update_recommended_fonts(newer_fonts.clone()).await;

    tokio::task::spawn_blocking({
        let rr = Arc::clone(&release_r);
        move || rr.wait()
    })
    .await
    .unwrap();

    let refreshed = inflight_refresh.await.unwrap();
    assert_eq!(refreshed.system_terminal_font.as_deref(), Some("TermB"));
    assert_eq!(
        refreshed.recommended_fonts,
        Some(newer_fonts.clone()),
        "in-flight refresh MUST preserve fresher recommended_fonts while updating other fields"
    );
    let final_cached = cache.get_cached().await.expect("cached after refresh");
    assert_eq!(final_cached.system_terminal_font.as_deref(), Some("TermB"));
    assert_eq!(final_cached.recommended_fonts, Some(newer_fonts));
}

// ============================================================================
// 4. End-to-End Live `apogee-daemon` Binary HTTP Route & CORS Preflight Smoke Test
// ============================================================================

struct ChildKillGuard(Child);

impl Drop for ChildKillGuard {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn extract_loopback_port(line: &str) -> Option<u16> {
    let idx = line.find("http://127.0.0.1:")?;
    let digits: String = line[idx + "http://127.0.0.1:".len()..]
        .chars()
        .take_while(|c| c.is_ascii_digit())
        .collect();
    digits.parse::<u16>().ok().filter(|&p| p > 0)
}

#[tokio::test]
async fn live_daemon_binary_enforces_cors_preflight_and_auth_routes_end_to_end() {
    let tmp = TempDirGuard::new("live-bin");
    let assets_dir = tmp.0.join("assets");
    let fonts_dir = tmp.0.join("fonts");
    std::fs::create_dir_all(&assets_dir).unwrap();
    std::fs::create_dir_all(&fonts_dir).unwrap();
    std::fs::write(assets_dir.join("kernel.js"), b"export function bootApogee() {}\n").unwrap();
    std::fs::write(fonts_dir.join("MapleMono-VF.woff2"), b"wOF2dummyfontbytes").unwrap();

    let exe = env!("CARGO_BIN_EXE_apogee-daemon");
    let mut child = Command::new(exe)
        .env("APOGEE_PORT", "0")
        .env("APOGEE_DEV_TOKEN", TOKEN)
        .env("APOGEE_ASSETS_DIR", &assets_dir)
        .env("APOGEE_FONTS_DIR", &fonts_dir)
        // Isolate from any live desktop Antigravity DevToolsActivePort file during tests.
        .env("APOGEE_CDP_PORT", "1")
        .env("NO_COLOR", "1")
        .env("RUST_LOG", "info")
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn apogee-daemon binary");

    let stdout = child.stdout.take().expect("piped stdout");
    let _guard = ChildKillGuard(child);

    // Read bound ephemeral port from tracing startup output off the async reactor.
    let port = tokio::time::timeout(
        Duration::from_secs(10),
        tokio::task::spawn_blocking(move || {
            let reader = BufReader::new(stdout);
            let deadline = Instant::now() + Duration::from_secs(10);
            for line in reader.lines() {
                if Instant::now() > deadline {
                    break;
                }
                let Ok(line) = line else {
                    break;
                };
                if let Some(p) = extract_loopback_port(&line) {
                    return Some(p);
                }
            }
            None
        }),
    )
    .await
    .expect("timed out waiting for apogee-daemon startup")
    .expect("reader task")
    .expect("parsed ephemeral loopback port from apogee-daemon logs");

    async fn send_raw_http(port: u16, req: &str) -> String {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).await.expect("connect");
        stream.write_all(req.as_bytes()).await.expect("write");
        let mut buf = Vec::new();
        stream.read_to_end(&mut buf).await.expect("read");
        String::from_utf8_lossy(&buf).into_owned()
    }

    // 1. Live OPTIONS routes (/assets/*, /fonts, /fonts/*) enforce fail-closed CORS preflight
    for route in ["/assets/kernel.js", "/fonts", "/fonts/MapleMono-VF.woff2"] {
        let ok_req = format!(
            "OPTIONS {route} HTTP/1.1\r\n\
             Host: 127.0.0.1:{port}\r\n\
             Origin: plugin://swarm--board-99\r\n\
             Sec-Fetch-Site: cross-site\r\n\
             Access-Control-Request-Method: GET\r\n\
             Access-Control-Request-Headers: X-Apogee-Token\r\n\
             Connection: close\r\n\r\n"
        );
        let ok_resp = send_raw_http(port, &ok_req).await;
        let lower = ok_resp.to_ascii_lowercase();
        assert!(
            ok_resp.starts_with("HTTP/1.1 204"),
            "live daemon OPTIONS {route} expected 204, got:\n{ok_resp}"
        );
        assert!(lower.contains("access-control-allow-origin: plugin://swarm--board-99\r\n"));
        assert!(lower.contains("access-control-allow-methods: get, options\r\n"));
        assert!(lower.contains("access-control-allow-headers: x-apogee-token\r\n"));
        assert!(lower.contains("vary: origin\r\n"));

        let evil_req = format!(
            "OPTIONS {route} HTTP/1.1\r\n\
             Host: 127.0.0.1:{port}\r\n\
             Origin: https://evil.example\r\n\
             Access-Control-Request-Method: GET\r\n\
             Connection: close\r\n\r\n"
        );
        let evil_resp = send_raw_http(port, &evil_req).await;
        assert!(
            evil_resp.starts_with("HTTP/1.1 403"),
            "live daemon evil OPTIONS {route} expected 403, got:\n{evil_resp}"
        );
        assert!(
            !evil_resp
                .to_ascii_lowercase()
                .contains("access-control-allow-origin")
        );
    }

    // 2. Non-preflight routes (/media/file, /ws) MUST NOT accept OPTIONS with 204/ACAO
    for route in ["/media/file", "/ws"] {
        let req = format!(
            "OPTIONS {route} HTTP/1.1\r\n\
             Host: 127.0.0.1:{port}\r\n\
             Origin: vscode-file://vscode-app\r\n\
             Access-Control-Request-Method: GET\r\n\
             Connection: close\r\n\r\n"
        );
        let resp = send_raw_http(port, &req).await;
        assert!(
            resp.starts_with("HTTP/1.1 405"),
            "live daemon OPTIONS {route} must return 405 Method Not Allowed, got:\n{resp}"
        );
        assert!(
            !resp
                .to_ascii_lowercase()
                .contains("access-control-allow-origin")
        );
    }

    // 3. Authenticated GET /assets/kernel.js & /fonts enforce token, header-over-query precedence, and origin checks
    let ok_asset = send_raw_http(
        port,
        &format!(
            "GET /assets/kernel.js HTTP/1.1\r\n\
             Host: 127.0.0.1:{port}\r\n\
             Origin: vscode-file://vscode-app\r\n\
             X-Apogee-Token: {TOKEN}\r\n\
             Connection: close\r\n\r\n"
        ),
    )
    .await;
    assert!(ok_asset.starts_with("HTTP/1.1 200"));
    assert!(ok_asset.contains("export function bootApogee()"));

    // Wrong X-Apogee-Token header MUST override valid ?token= query -> 401
    let bad_hdr_valid_query = send_raw_http(
        port,
        &format!(
            "GET /assets/kernel.js?token={TOKEN} HTTP/1.1\r\n\
             Host: 127.0.0.1:{port}\r\n\
             X-Apogee-Token: wrong-token\r\n\
             Connection: close\r\n\r\n"
        ),
    )
    .await;
    assert!(
        bad_hdr_valid_query.starts_with("HTTP/1.1 401"),
        "X-Apogee-Token header must take strict precedence over query token, got:\n{bad_hdr_valid_query}"
    );

    // Evil Origin with valid token -> 403 Forbidden
    let evil_get = send_raw_http(
        port,
        &format!(
            "GET /fonts HTTP/1.1\r\n\
             Host: 127.0.0.1:{port}\r\n\
             Origin: https://evil.example\r\n\
             X-Apogee-Token: {TOKEN}\r\n\
             Connection: close\r\n\r\n"
        ),
    )
    .await;
    assert!(evil_get.starts_with("HTTP/1.1 403"));

    let ok_fonts = send_raw_http(
        port,
        &format!(
            "GET /fonts HTTP/1.1\r\n\
             Host: 127.0.0.1:{port}\r\n\
             X-Apogee-Token: {TOKEN}\r\n\
             Connection: close\r\n\r\n"
        ),
    )
    .await;
    assert!(ok_fonts.starts_with("HTTP/1.1 200"));
    assert!(ok_fonts.contains("MapleMono-VF.woff2"));
}
