use apogee_daemon::activity::{WindowActivityAggregator, activity_requires_suspension};
use apogee_daemon::fonts::{
    FONT_CACHE_CONTROL, FONT_STREAM_CHUNK_SIZE, FontManifest, build_font_manifest_response,
    build_font_response, list_local_fonts, resolve_safe_font_path,
};
use apogee_protocol::{ActivityState, SurfaceRole, WallpaperConfig};
use axum::http::{StatusCode, header};
use axum::response::Response;
use futures_util::StreamExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

struct TempDirGuard(PathBuf);

impl TempDirGuard {
    fn new(label: &str) -> Self {
        static COUNTER: AtomicUsize = AtomicUsize::new(0);
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "apogee-m1-infra-adv-{label}-{}-{n}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("create temp test dir");
        Self(dir)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn deterministic_bytes(len: usize, seed: u8) -> Vec<u8> {
    (0..len)
        .map(|i| {
            let v = i
                .wrapping_mul(73)
                .wrapping_add((i >> 8).wrapping_mul(19))
                .wrapping_add(usize::from(seed));
            (v & 0xff) as u8
        })
        .collect()
}

async fn read_body_and_max_chunk(resp: Response) -> (Vec<u8>, usize, usize) {
    let mut stream = resp.into_body().into_data_stream();
    let mut out = Vec::new();
    let mut max_chunk = 0usize;
    let mut chunk_count = 0usize;
    while let Some(item) = stream.next().await {
        let bytes = item.expect("response body stream chunk must not error");
        if !bytes.is_empty() {
            chunk_count += 1;
            max_chunk = max_chunk.max(bytes.len());
            out.extend_from_slice(&bytes);
        }
    }
    (out, max_chunk, chunk_count)
}

#[test]
fn platform_fonts_dir_resolves_inside_config_dir() {
    let cfg_dir = apogee_platform::config_dir().expect("config_dir");
    let fonts_dir = apogee_platform::fonts_dir().expect("fonts_dir");
    assert_eq!(fonts_dir, cfg_dir.join("fonts"));
    assert_eq!(
        fonts_dir.file_name().and_then(|s| s.to_str()),
        Some("fonts")
    );
}

#[tokio::test]
async fn fonts_missing_or_empty_dir_returns_empty_manifest_and_404_on_fetch() {
    let base = TempDirGuard::new("missing-empty");
    let missing = base.path().join("does-not-exist");

    // Missing directory -> manifest 200 OK {"fonts":[]}
    let resp = build_font_manifest_response(&missing).await;
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(
        resp.headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok()),
        Some("application/json")
    );
    assert_eq!(
        resp.headers()
            .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
            .and_then(|v| v.to_str().ok()),
        Some("*")
    );
    let (body, _, _) = read_body_and_max_chunk(resp).await;
    let manifest: FontManifest = serde_json::from_slice(&body).expect("valid manifest json");
    assert!(manifest.fonts.is_empty());

    // Missing directory -> valid font fetch returns 404
    let fetch_missing = build_font_response(&missing, "MapleMono-VF.woff2", None).await;
    assert_eq!(fetch_missing.status(), StatusCode::NOT_FOUND);

    // Empty existing directory -> manifest 200 OK {"fonts":[]} and font fetch 404
    let empty_dir = base.path().join("empty-fonts");
    std::fs::create_dir_all(&empty_dir).expect("create empty fonts dir");
    let empty_resp = build_font_manifest_response(&empty_dir).await;
    assert_eq!(empty_resp.status(), StatusCode::OK);
    let (empty_body, _, _) = read_body_and_max_chunk(empty_resp).await;
    let empty_manifest: FontManifest =
        serde_json::from_slice(&empty_body).expect("valid empty manifest json");
    assert!(empty_manifest.fonts.is_empty());

    let fetch_empty = build_font_response(&empty_dir, "NotoSansSC-VF.woff2", None).await;
    assert_eq!(fetch_empty.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn fonts_blocks_path_traversal_control_chars_and_disallowed_extensions() {
    let root = TempDirGuard::new("traversal");
    let fonts_dir = root.path().join("fonts");
    std::fs::create_dir_all(&fonts_dir).expect("create fonts dir");

    // Place a tempting secret outside fonts_dir AND disallowed files inside fonts_dir
    std::fs::write(root.path().join("secret.woff2"), b"OUTSIDE-SECRET").expect("write outside");
    std::fs::write(fonts_dir.join("payload.exe"), b"MZ-EXE").expect("write exe");
    std::fs::write(fonts_dir.join("evil.js"), b"alert(1)").expect("write js");
    std::fs::write(fonts_dir.join("vector.svg"), b"<svg/>").expect("write svg");
    std::fs::write(fonts_dir.join("img.png"), b"PNG").expect("write png");
    std::fs::write(fonts_dir.join("trick.woff2.exe"), b"MZ-DOUBLE").expect("write double ext");
    std::fs::write(fonts_dir.join("noext"), b"RAW").expect("write extensionless");
    std::fs::write(fonts_dir.join(".woff2"), b"DOTFILE").expect("write dotfile");
    std::fs::create_dir_all(fonts_dir.join("dir.woff2")).expect("create dir named .woff2");
    std::fs::write(fonts_dir.join("MapleMono.woff2"), b"REAL-FONT").expect("write legit font");

    let forbidden_names = [
        "",
        ".",
        "..",
        "../secret.woff2",
        "..\\secret.woff2",
        "sub/../../secret.woff2",
        "sub\\..\\..\\secret.woff2",
        "/etc/passwd",
        "/etc/passwd.woff2",
        "C:\\Windows\\win.ini",
        "C:/Windows/font.woff2",
        "MapleMono.woff2:stream",
        "MapleMono.woff2\0.ttf",
        "Maple\0Mono.woff2",
        "Maple\r\nMono.woff2",
        "Maple\x7fMono.woff2",
        "/MapleMono.woff2",
        "MapleMono.woff2/",
        "./MapleMono.woff2",
        "sub//MapleMono.woff2",
        "MapleMono.woff2.",
        "MapleMono.woff2 ",
        "%2e%2e",
        "%2e%2e%2fsecret",
        "payload.exe",
        "evil.js",
        "vector.svg",
        "img.png",
        "trick.woff2.exe",
        "noext",
        ".woff2",
        "dir.woff2",
    ];

    for bad in forbidden_names {
        let resolved = resolve_safe_font_path(&fonts_dir, bad);
        assert_eq!(
            resolved,
            Err(StatusCode::FORBIDDEN),
            "expected 403 FORBIDDEN for adversarial font name {bad:?}, got {resolved:?}"
        );
        let resp = build_font_response(&fonts_dir, bad, None).await;
        assert_eq!(
            resp.status(),
            StatusCode::FORBIDDEN,
            "HTTP response must be 403 FORBIDDEN for {bad:?}"
        );
    }

    // Literal percent-encoded traversal with valid extension must never decode or escape fonts_dir
    for encoded in [
        "%2e%2e/secret.woff2",
        "%2e%2e%2fsecret.woff2",
        "..%2fsecret.woff2",
    ] {
        let resp = build_font_response(&fonts_dir, encoded, None).await;
        assert!(
            matches!(resp.status(), StatusCode::FORBIDDEN | StatusCode::NOT_FOUND),
            "encoded traversal {encoded:?} must be rejected (403/404), got {}",
            resp.status()
        );
    }

    // Manifest must expose ONLY the single legitimate font file (zero disallowed files or dirs)
    let manifest = list_local_fonts(&fonts_dir);
    assert_eq!(manifest.fonts.len(), 1);
    assert_eq!(manifest.fonts[0].name, "MapleMono.woff2");
}

#[tokio::test]
async fn fonts_blocks_symlink_and_junction_escapes_outside_fonts_dir() {
    let root = TempDirGuard::new("symlink-escape");
    let fonts_dir = root.path().join("fonts");
    let outside_dir = root.path().join("outside");
    std::fs::create_dir_all(&fonts_dir).expect("create fonts dir");
    std::fs::create_dir_all(&outside_dir).expect("create outside dir");
    let outside_font = outside_dir.join("secret.woff2");
    std::fs::write(&outside_font, b"SECRET-OUTSIDE-FONT").expect("write outside font");

    // 1. Direct file symlink escaping outside fonts_dir (where OS privileges allow)
    let link_file = fonts_dir.join("escape-file.woff2");
    let file_symlink_created = {
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside_font, &link_file).is_ok()
        }
        #[cfg(windows)]
        {
            std::os::windows::fs::symlink_file(&outside_font, &link_file).is_ok()
        }
    };

    if file_symlink_created {
        assert_eq!(
            resolve_safe_font_path(&fonts_dir, "escape-file.woff2"),
            Err(StatusCode::FORBIDDEN),
            "symlink escaping outside fonts_dir must be 403 FORBIDDEN"
        );
        let resp = build_font_response(&fonts_dir, "escape-file.woff2", None).await;
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);

        // Also test symlink inside fonts_dir pointing to disallowed extension (.txt)
        let inside_txt = fonts_dir.join("secret.txt");
        std::fs::write(&inside_txt, b"PRIVATE-TEXT").expect("write txt");
        let ext_bypass_link = fonts_dir.join("disguised.woff2");
        let ext_link_ok = {
            #[cfg(unix)]
            {
                std::os::unix::fs::symlink(&inside_txt, &ext_bypass_link).is_ok()
            }
            #[cfg(windows)]
            {
                std::os::windows::fs::symlink_file(&inside_txt, &ext_bypass_link).is_ok()
            }
        };
        if ext_link_ok {
            assert_eq!(
                resolve_safe_font_path(&fonts_dir, "disguised.woff2"),
                Err(StatusCode::FORBIDDEN),
                "symlink to disallowed extension must be 403 FORBIDDEN"
            );
        }

        // Dangling symlink must fail closed with 403
        let dangling_link = fonts_dir.join("dangling.woff2");
        let dangling_target = outside_dir.join("nonexistent.woff2");
        let dangling_ok = {
            #[cfg(unix)]
            {
                std::os::unix::fs::symlink(&dangling_target, &dangling_link).is_ok()
            }
            #[cfg(windows)]
            {
                std::os::windows::fs::symlink_file(&dangling_target, &dangling_link).is_ok()
            }
        };
        if dangling_ok {
            assert_eq!(
                resolve_safe_font_path(&fonts_dir, "dangling.woff2"),
                Err(StatusCode::FORBIDDEN),
                "dangling symlink must fail closed with 403 FORBIDDEN"
            );
        }
    }

    // 2. Directory symlink / Windows NTFS junction escaping outside fonts_dir
    //    (NTFS directory junctions work on Windows even without admin/Developer Mode!)
    let link_dir = fonts_dir.join("escape-dir");
    let dir_escape_created = {
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside_dir, &link_dir).is_ok()
        }
        #[cfg(windows)]
        {
            std::process::Command::new("cmd")
                .args(["/C", "mklink", "/J"])
                .arg(&link_dir)
                .arg(&outside_dir)
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status()
                .is_ok_and(|s| s.success())
        }
    };

    assert!(
        file_symlink_created || dir_escape_created,
        "at least one symlink/junction escape fixture must be created to test escape defense"
    );

    if dir_escape_created {
        assert_eq!(
            resolve_safe_font_path(&fonts_dir, "escape-dir/secret.woff2"),
            Err(StatusCode::FORBIDDEN),
            "directory symlink/junction escaping outside fonts_dir must be 403 FORBIDDEN"
        );
        let resp = build_font_response(&fonts_dir, "escape-dir/secret.woff2", None).await;
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);
    }

    // Manifest MUST NOT leak any escaped files
    let manifest = list_local_fonts(&fonts_dir);
    assert!(
        manifest.fonts.is_empty(),
        "manifest must not expose escaped/disallowed fonts, got: {:?}",
        manifest.fonts
    );
}

#[tokio::test]
async fn fonts_nested_subdir_policy_rejects_escape_and_handles_safe_subpaths_consistently() {
    let root = TempDirGuard::new("nested");
    let fonts_dir = root.path().join("fonts");
    let sub = fonts_dir.join("maple");
    std::fs::create_dir_all(&sub).expect("create nested subdir");
    let payload = deterministic_bytes(1024, 9);
    std::fs::write(sub.join("MapleMono-VF.woff2"), &payload).expect("write nested font");
    std::fs::write(root.path().join("outside.woff2"), b"NOPE").expect("write outside");

    // Traversal from inside nested subdir MUST be 403
    assert_eq!(
        resolve_safe_font_path(&fonts_dir, "maple/../../outside.woff2"),
        Err(StatusCode::FORBIDDEN)
    );
    assert_eq!(
        resolve_safe_font_path(&fonts_dir, "maple/./MapleMono-VF.woff2"),
        Err(StatusCode::FORBIDDEN)
    );

    // Valid nested subpath inside fonts_dir streams cleanly and matches manifest entry
    let manifest = list_local_fonts(&fonts_dir);
    assert_eq!(manifest.fonts.len(), 1);
    assert_eq!(manifest.fonts[0].name, "maple/MapleMono-VF.woff2");
    assert_eq!(manifest.fonts[0].url, "/fonts/maple/MapleMono-VF.woff2");

    let resp = build_font_response(&fonts_dir, "maple/MapleMono-VF.woff2", None).await;
    assert_eq!(resp.status(), StatusCode::OK);
    let (body, _, _) = read_body_and_max_chunk(resp).await;
    assert_eq!(body, payload);
}

#[tokio::test]
async fn fonts_manifest_handles_vf_brackets_spaces_file_root_and_dir_loop() {
    let root = TempDirGuard::new("vf-names-and-loop");

    // Passing a regular file as fonts_dir -> empty manifest (200) and 403 on font fetch
    let not_a_dir = root.path().join("not-a-dir.txt");
    std::fs::write(&not_a_dir, b"plain").expect("write file");
    let manifest_resp = build_font_manifest_response(&not_a_dir).await;
    assert_eq!(manifest_resp.status(), StatusCode::OK);
    let (body, _, _) = read_body_and_max_chunk(manifest_resp).await;
    let parsed: FontManifest = serde_json::from_slice(&body).expect("manifest json");
    assert!(parsed.fonts.is_empty());
    assert_eq!(
        resolve_safe_font_path(&not_a_dir, "MapleMono.woff2"),
        Err(StatusCode::FORBIDDEN)
    );

    // Filenames with VF axis brackets and spaces
    let fonts_dir = root.path().join("fonts");
    std::fs::create_dir_all(&fonts_dir).expect("create fonts dir");
    let vf_bytes = deterministic_bytes(2048, 42);
    let spaced_bytes = deterministic_bytes(1024, 43);
    std::fs::write(fonts_dir.join("NotoSansSC[wght].woff2"), &vf_bytes).expect("write vf");
    std::fs::write(fonts_dir.join("Maple Mono VF.woff2"), &spaced_bytes).expect("write spaced");

    // Self-referential directory loop inside fonts_dir must terminate cleanly without hanging
    let loop_dir = fonts_dir.join("loop");
    let _ = {
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&fonts_dir, &loop_dir)
        }
        #[cfg(windows)]
        {
            std::process::Command::new("cmd")
                .args(["/C", "mklink", "/J"])
                .arg(&loop_dir)
                .arg(&fonts_dir)
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status()
        }
    };

    let manifest = list_local_fonts(&fonts_dir);
    assert_eq!(manifest.fonts.len(), 2);

    let maple = manifest
        .fonts
        .iter()
        .find(|f| f.name == "Maple Mono VF.woff2")
        .expect("maple entry");
    assert_eq!(maple.family, "Maple Mono");
    assert_eq!(maple.url, "/fonts/Maple%20Mono%20VF.woff2");
    assert!(maple.variable);

    let noto = manifest
        .fonts
        .iter()
        .find(|f| f.name == "NotoSansSC[wght].woff2")
        .expect("noto entry");
    assert_eq!(noto.family, "Noto Sans SC");
    assert_eq!(noto.url, "/fonts/NotoSansSC%5Bwght%5D.woff2");
    assert!(noto.variable);

    let resp = build_font_response(&fonts_dir, "NotoSansSC[wght].woff2", None).await;
    assert_eq!(resp.status(), StatusCode::OK);
    let (served, _, _) = read_body_and_max_chunk(resp).await;
    assert_eq!(served, vf_bytes);
}

#[tokio::test]
async fn fonts_valid_extensions_case_insensitive_streaming_headers_and_etag_304_flow() {
    let root = TempDirGuard::new("valid-stream");
    let fonts_dir = root.path().join("fonts");
    std::fs::create_dir_all(&fonts_dir).expect("create fonts dir");

    // Multi-chunk (> 3x 64 KiB, non-aligned) WOFF2 + uppercase TTF + mixed-case OTF
    let woff2_bytes = deterministic_bytes(FONT_STREAM_CHUNK_SIZE * 3 + 1234, 1);
    let ttf_bytes = deterministic_bytes(FONT_STREAM_CHUNK_SIZE + 77, 2);
    let otf_bytes = deterministic_bytes(4096, 3);

    let woff2_path = fonts_dir.join("NotoSansSC-VF.woff2");
    let ttf_path = fonts_dir.join("MapleMono.TTF");
    let otf_path = fonts_dir.join("CrimsonPro-Variable.OtF");

    std::fs::write(&woff2_path, &woff2_bytes).expect("write woff2");
    std::fs::write(&ttf_path, &ttf_bytes).expect("write ttf");
    std::fs::write(&otf_path, &otf_bytes).expect("write otf");

    let cases: [(&str, &str, &[u8], usize); 3] = [
        ("NotoSansSC-VF.woff2", "font/woff2", &woff2_bytes, 4),
        ("MapleMono.TTF", "font/ttf", &ttf_bytes, 2),
        ("CrimsonPro-Variable.OtF", "font/otf", &otf_bytes, 1),
    ];

    for (name, expected_mime, expected_bytes, min_chunks) in cases {
        let resp = build_font_response(&fonts_dir, name, None).await;
        assert_eq!(resp.status(), StatusCode::OK, "expected 200 for {name}");
        assert_eq!(
            resp.headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()),
            Some(expected_mime)
        );
        assert_eq!(
            resp.headers()
                .get(header::CONTENT_LENGTH)
                .and_then(|v| v.to_str().ok()),
            Some(expected_bytes.len().to_string().as_str())
        );
        assert_eq!(
            resp.headers()
                .get(header::CACHE_CONTROL)
                .and_then(|v| v.to_str().ok()),
            Some(FONT_CACHE_CONTROL)
        );
        assert_eq!(
            resp.headers()
                .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                .and_then(|v| v.to_str().ok()),
            Some("*")
        );
        let etag = resp
            .headers()
            .get(header::ETAG)
            .and_then(|v| v.to_str().ok())
            .expect("ETag header must be present")
            .to_string();
        assert!(
            etag.starts_with('"') && etag.ends_with('"') && etag.len() > 2,
            "ETag must be a non-empty quoted tag, got {etag:?}"
        );

        let (body, max_chunk, chunk_count) = read_body_and_max_chunk(resp).await;
        assert!(
            max_chunk > 0 && max_chunk <= FONT_STREAM_CHUNK_SIZE,
            "streaming chunks for {name} must be <= 64 KiB, got {max_chunk}"
        );
        assert!(
            chunk_count >= min_chunks,
            "expected at least {min_chunks} streamed chunks for {name}, got {chunk_count}"
        );
        assert_eq!(body, expected_bytes, "exact byte fidelity failed for {name}");

        // Exact ETag -> 304 Not Modified with empty body
        let r304_exact = build_font_response(&fonts_dir, name, Some(&etag)).await;
        assert_eq!(r304_exact.status(), StatusCode::NOT_MODIFIED);
        assert_eq!(
            r304_exact
                .headers()
                .get(header::ETAG)
                .and_then(|v| v.to_str().ok()),
            Some(etag.as_str())
        );
        assert_eq!(
            r304_exact
                .headers()
                .get(header::CACHE_CONTROL)
                .and_then(|v| v.to_str().ok()),
            Some(FONT_CACHE_CONTROL)
        );
        assert_eq!(
            r304_exact
                .headers()
                .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                .and_then(|v| v.to_str().ok()),
            Some("*")
        );
        let (empty_exact, _, _) = read_body_and_max_chunk(r304_exact).await;
        assert!(empty_exact.is_empty(), "304 response must have empty body");

        // Quoted comma-separated list -> 304 Not Modified
        let list_header = format!("\"stale-1\", {etag}, \"stale-2\"");
        let r304_list = build_font_response(&fonts_dir, name, Some(&list_header)).await;
        assert_eq!(r304_list.status(), StatusCode::NOT_MODIFIED);
        let (empty_list, _, _) = read_body_and_max_chunk(r304_list).await;
        assert!(empty_list.is_empty());

        // Weak ETag form -> 304 Not Modified
        let weak_header = format!("W/{etag}");
        let r304_weak = build_font_response(&fonts_dir, name, Some(&weak_header)).await;
        assert_eq!(r304_weak.status(), StatusCode::NOT_MODIFIED);

        // Wildcard `*` -> 304 Not Modified
        let r304_star = build_font_response(&fonts_dir, name, Some("*")).await;
        assert_eq!(r304_star.status(), StatusCode::NOT_MODIFIED);
        let (empty_star, _, _) = read_body_and_max_chunk(r304_star).await;
        assert!(empty_star.is_empty());

        // Mismatched ETag -> 200 OK with full body
        let r200_mismatch = build_font_response(&fonts_dir, name, Some("\"mismatched-0\"")).await;
        assert_eq!(r200_mismatch.status(), StatusCode::OK);
        let (body_mismatch, _, _) = read_body_and_max_chunk(r200_mismatch).await;
        assert_eq!(body_mismatch, expected_bytes);
    }

    // Mutate file size/content -> ETag MUST change and old ETag MUST return 200 OK with new bytes
    let first_resp = build_font_response(&fonts_dir, "NotoSansSC-VF.woff2", None).await;
    let old_etag = first_resp
        .headers()
        .get(header::ETAG)
        .and_then(|v| v.to_str().ok())
        .unwrap()
        .to_string();

    let updated_bytes = deterministic_bytes(woff2_bytes.len() + 512, 99);
    std::fs::write(&woff2_path, &updated_bytes).expect("rewrite woff2");

    let after_update =
        build_font_response(&fonts_dir, "NotoSansSC-VF.woff2", Some(&old_etag)).await;
    assert_eq!(
        after_update.status(),
        StatusCode::OK,
        "stale ETag after file mutation must return 200 OK"
    );
    let new_etag = after_update
        .headers()
        .get(header::ETAG)
        .and_then(|v| v.to_str().ok())
        .unwrap()
        .to_string();
    assert_ne!(
        old_etag, new_etag,
        "ETag must change when file size/content changes"
    );
    let (new_body, _, _) = read_body_and_max_chunk(after_update).await;
    assert_eq!(new_body, updated_bytes);
}

#[test]
fn activity_zero_primary_windows_always_pauses() {
    let agg = WindowActivityAggregator::new();
    let default_cfg = WallpaperConfig::default();
    let permissive_cfg = WallpaperConfig {
        pause_on_blur: false,
        pause_on_streaming: false,
        ..WallpaperConfig::default()
    };

    assert_eq!(agg.primary_window_count(), 0);
    assert!(agg.should_suspend(&default_cfg));
    assert!(agg.should_suspend(&permissive_cfg));
    assert!(agg.should_suspend_default());
    assert_eq!(agg.effective_activity(&default_cfg), ActivityState::Hidden);
}

#[test]
fn activity_multi_window_arbitration_never_freezes_active_foreground_window() {
    let mut agg = WindowActivityAggregator::new();
    let cfg = WallpaperConfig {
        pause_on_blur: true,
        pause_on_streaming: true,
        ..WallpaperConfig::default()
    };

    let g1 = agg.register_window("w1", SurfaceRole::Primary);
    let g2 = agg.register_window("w2", SurfaceRole::Primary);
    assert!(g1 > 0 && g2 > g1);
    assert_eq!(agg.primary_window_count(), 2);
    assert!(!agg.should_suspend(&cfg));
    assert_eq!(agg.effective_activity(&cfg), ActivityState::Active);

    // W1 blurred, W2 still active -> MUST NOT pause
    assert!(agg.update_activity("w1", ActivityState::Blurred));
    assert!(!agg.should_suspend(&cfg));
    assert!(!agg.should_suspend_default());
    assert_eq!(agg.effective_activity(&cfg), ActivityState::Active);

    // W2 switches to Scrolling -> BOTH require suspension -> MUST pause
    assert!(agg.update_activity("w2", ActivityState::Scrolling));
    assert!(agg.should_suspend(&cfg));
    assert!(agg.should_suspend_default());
    assert_eq!(agg.effective_activity(&cfg), ActivityState::Blurred);

    // W2 switches to Streaming -> STILL paused
    assert!(agg.update_activity("w2", ActivityState::Streaming));
    assert!(agg.should_suspend(&cfg));
    assert_eq!(agg.effective_activity(&cfg), ActivityState::Blurred);

    // W2 returns to Active -> MUST resume
    assert!(agg.update_activity("w2", ActivityState::Active));
    assert!(!agg.should_suspend(&cfg));
    assert_eq!(agg.effective_activity(&cfg), ActivityState::Active);

    // W2 switches to Typing or Idle while W1 is Hidden -> still MUST NOT pause
    assert!(agg.update_activity("w1", ActivityState::Hidden));
    assert!(agg.update_activity("w2", ActivityState::Typing));
    assert!(!agg.should_suspend(&cfg));
    assert!(agg.update_activity("w2", ActivityState::Idle));
    assert!(!agg.should_suspend(&cfg));
}

#[test]
fn activity_subpanel_never_affects_primary_pause_decision() {
    let mut agg = WindowActivityAggregator::new();
    let cfg = WallpaperConfig {
        pause_on_blur: true,
        pause_on_streaming: true,
        ..WallpaperConfig::default()
    };

    // Only a SubPanel connected -> still 0 primary windows -> paused
    assert_eq!(agg.register_window("swarm-sub-1", SurfaceRole::SubPanel), 0);
    assert_eq!(agg.primary_window_count(), 0);
    assert!(agg.should_suspend(&cfg));
    assert!(!agg.update_activity("swarm-sub-1", ActivityState::Active));
    assert!(agg.should_suspend(&cfg));

    // Sole primary window is Blurred while SubPanel exists / tries reporting Active -> MUST STILL pause!
    let _g1 = agg.register_window("primary-1", SurfaceRole::Primary);
    assert!(agg.update_activity("primary-1", ActivityState::Blurred));
    assert_eq!(agg.register_window("swarm-sub-2", SurfaceRole::SubPanel), 0);
    assert!(!agg.update_activity("swarm-sub-2", ActivityState::Active));
    assert!(
        agg.should_suspend(&cfg),
        "Active SubPanel MUST NOT keep shared wallpaper awake when sole Primary is Blurred"
    );

    // Primary becomes Active while SubPanel tries reporting Blurred / Streaming -> MUST NOT pause
    assert!(agg.update_activity("primary-1", ActivityState::Active));
    assert!(!agg.update_activity("swarm-sub-1", ActivityState::Blurred));
    assert!(!agg.update_activity("swarm-sub-2", ActivityState::Streaming));
    assert!(!agg.should_suspend(&cfg));
    assert_eq!(agg.primary_window_count(), 1);
}

#[test]
fn activity_respects_wallpaper_config_override_flags() {
    let mut agg = WindowActivityAggregator::new();
    agg.register_window("w1", SurfaceRole::Primary);

    let no_blur_pause = WallpaperConfig {
        pause_on_blur: false,
        pause_on_streaming: true,
        ..WallpaperConfig::default()
    };
    let no_stream_pause = WallpaperConfig {
        pause_on_blur: true,
        pause_on_streaming: false,
        ..WallpaperConfig::default()
    };
    let neither_pause = WallpaperConfig {
        pause_on_blur: false,
        pause_on_streaming: false,
        ..WallpaperConfig::default()
    };

    // Blurred / Hidden with pause_on_blur = false -> MUST NOT pause
    for state in [ActivityState::Blurred, ActivityState::Hidden] {
        agg.update_activity("w1", state);
        assert!(!activity_requires_suspension(state, &no_blur_pause));
        assert!(!agg.should_suspend(&no_blur_pause));
        assert_eq!(agg.effective_activity(&no_blur_pause), ActivityState::Active);
        // But pauses when pause_on_blur = true
        assert!(agg.should_suspend(&no_stream_pause));
    }

    // Streaming / Scrolling with pause_on_streaming = false -> MUST NOT pause
    for state in [ActivityState::Streaming, ActivityState::Scrolling] {
        agg.update_activity("w1", state);
        assert!(!activity_requires_suspension(state, &no_stream_pause));
        assert!(!agg.should_suspend(&no_stream_pause));
        assert_eq!(agg.effective_activity(&no_stream_pause), ActivityState::Active);
        // But pauses when pause_on_streaming = true
        assert!(agg.should_suspend(&no_blur_pause));
    }

    // Both flags disabled -> never pauses while a primary window is connected
    for state in [
        ActivityState::Active,
        ActivityState::Typing,
        ActivityState::Idle,
        ActivityState::Scrolling,
        ActivityState::Streaming,
        ActivityState::Blurred,
        ActivityState::Hidden,
    ] {
        agg.update_activity("w1", state);
        assert!(!agg.should_suspend(&neither_pause));
    }

    // Mixed multi-window: W1 Blurred + W2 Streaming with pause_on_blur = false -> W1 keeps it alive
    let both_pause = WallpaperConfig {
        pause_on_blur: true,
        pause_on_streaming: true,
        ..WallpaperConfig::default()
    };
    agg.register_window("w2", SurfaceRole::Primary);
    agg.update_activity("w1", ActivityState::Blurred);
    agg.update_activity("w2", ActivityState::Streaming);
    assert!(!agg.should_suspend(&no_blur_pause));
    assert!(!agg.should_suspend(&no_stream_pause));
    assert!(!agg.should_suspend(&WallpaperConfig::default()));
    assert!(agg.should_suspend(&both_pause));
}

#[test]
fn activity_reconnect_generation_race_prevents_stale_eviction_or_state_clobber() {
    let mut agg = WindowActivityAggregator::new();
    let cfg = WallpaperConfig {
        pause_on_blur: true,
        pause_on_streaming: true,
        ..WallpaperConfig::default()
    };

    // W1 connects (gen 1) and enters Blurred
    let gen1 = agg.register_window("w1", SurfaceRole::Primary);
    assert!(agg.update_activity_generation("w1", gen1, ActivityState::Blurred));
    assert!(agg.should_suspend(&cfg));

    // W1 reconnects with same window_id (gen 2, resets to Active)
    let gen2 = agg.register_window("w1", SurfaceRole::Primary);
    assert!(gen2 > gen1);
    assert_eq!(agg.primary_window_count(), 1);
    assert_eq!(agg.window_state("w1"), Some(ActivityState::Active));
    assert!(!agg.should_suspend(&cfg));

    // Late activity update from stale gen 1 MUST be ignored
    assert!(!agg.update_activity_generation("w1", gen1, ActivityState::Hidden));
    assert_eq!(agg.window_state("w1"), Some(ActivityState::Active));
    assert!(!agg.should_suspend(&cfg));

    // Stale gen 1 disconnects -> MUST NOT remove gen 2 or falsely pause!
    assert!(!agg.remove_window_generation("w1", gen1));
    assert_eq!(agg.primary_window_count(), 1);
    assert_eq!(agg.window_state("w1"), Some(ActivityState::Active));
    assert!(!agg.should_suspend(&cfg));

    // Zero generation token must never evict active primary window
    assert!(!agg.remove_window_generation("w1", 0));
    assert_eq!(agg.primary_window_count(), 1);

    // Legitimate gen 2 disconnect removes window and flips to paused
    assert!(agg.remove_window_generation("w1", gen2));
    assert_eq!(agg.primary_window_count(), 0);
    assert_eq!(agg.window_state("w1"), None);
    assert!(agg.should_suspend(&cfg));

    // Second disconnect is idempotent
    assert!(!agg.remove_window_generation("w1", gen2));
}

#[test]
fn activity_disconnecting_last_active_primary_flips_aggregate_to_paused() {
    let mut agg = WindowActivityAggregator::new();
    let cfg = WallpaperConfig {
        pause_on_blur: true,
        pause_on_streaming: true,
        ..WallpaperConfig::default()
    };

    let _g1 = agg.register_window("w1", SurfaceRole::Primary);
    let g2 = agg.register_window("w2", SurfaceRole::Primary);

    assert!(agg.update_activity("w1", ActivityState::Blurred));
    assert!(agg.update_activity("w2", ActivityState::Active));
    assert!(!agg.should_suspend(&cfg));

    // Disconnect the last active primary window (w2) while blurred w1 remains
    assert!(agg.remove_window_generation("w2", g2));
    assert_eq!(agg.primary_window_count(), 1);
    assert!(
        agg.should_suspend(&cfg),
        "disconnecting last active primary window while blurred primary remains must flip to paused"
    );
    assert_eq!(agg.effective_activity(&cfg), ActivityState::Blurred);
}
