use apogee_protocol::AdaptivePalette;
use apogee_wallpaper::oklch::{
    SAMPLE_HEIGHT, SAMPLE_RGB24_BYTES, SAMPLE_WIDTH, extract_adaptive_palette,
    extract_adaptive_palette_from_file, oklch_to_srgb_gamut_mapped, parse_hex_rgb,
    srgb_u8_to_oklch, wcag_contrast_ratio,
};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

struct TempDirGuard(PathBuf);

impl TempDirGuard {
    fn new(label: &str) -> Self {
        static COUNTER: AtomicUsize = AtomicUsize::new(0);
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "apogee-oklch-adv-{label}-{}-{n}",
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

fn assert_strict_hex_rrggbb(hex: &str) -> [u8; 3] {
    assert_eq!(hex.len(), 7, "expected #rrggbb hex, got {hex:?}");
    assert!(hex.starts_with('#'), "missing # prefix: {hex:?}");
    assert!(
        hex[1..].bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')),
        "expected lowercase hex digits, got {hex:?}"
    );
    parse_hex_rgb(hex).expect("parse valid #rrggbb hex")
}

fn assert_adaptive_palette_invariants(pal: &AdaptivePalette, label: &str) {
    assert_eq!(
        pal.light_stops.len(),
        6,
        "[{label}] must emit exactly 6 light_stops, got {:?}",
        pal.light_stops
    );

    let mut prev_h = -1.0_f64;
    for stop in &pal.light_stops {
        let rgb = assert_strict_hex_rrggbb(stop);
        let lch = srgb_u8_to_oklch(rgb[0], rgb[1], rgb[2]);
        assert!(
            lch.l.is_finite() && lch.c.is_finite() && lch.h_deg.is_finite(),
            "[{label}] NaN/Inf in light_stop {stop}: {lch:?}"
        );
        assert!(
            lch.h_deg >= prev_h,
            "[{label}] light_stops must be sorted ascending around hue wheel: prev={prev_h}, cur={}, stops={:?}",
            lch.h_deg,
            pal.light_stops
        );
        prev_h = lch.h_deg;
    }

    for (scheme_name, tok) in [("dark", &pal.dark), ("light", &pal.light)] {
        let zone_a = assert_strict_hex_rrggbb(&tok.zone_a);
        let _zone_b = assert_strict_hex_rrggbb(&tok.zone_b);
        let _elevated = assert_strict_hex_rrggbb(&tok.elevated);
        let _ink = assert_strict_hex_rrggbb(&tok.ink);
        let _ink_muted = assert_strict_hex_rrggbb(&tok.ink_muted);
        let accent = assert_strict_hex_rrggbb(&tok.accent);
        let on_accent = assert_strict_hex_rrggbb(&tok.on_accent);
        let _grad_start = assert_strict_hex_rrggbb(&tok.gradient_start);
        let _grad_end = assert_strict_hex_rrggbb(&tok.gradient_end);

        let on_accent_ratio = wcag_contrast_ratio(on_accent, accent);
        assert!(
            on_accent_ratio >= 4.5,
            "[{label}/{scheme_name}] on_accent {} vs accent {} failed WCAG AA (>= 4.5): {on_accent_ratio:.3}",
            tok.on_accent,
            tok.accent
        );

        let accent_zone_ratio = wcag_contrast_ratio(accent, zone_a);
        assert!(
            accent_zone_ratio >= 4.5,
            "[{label}/{scheme_name}] accent {} vs zone_a {} failed WCAG AA (>= 4.5): {accent_zone_ratio:.3}",
            tok.accent,
            tok.zone_a
        );
    }
}

#[test]
fn oklch_extract_handles_degenerate_truncated_single_mono_and_saturated_buffers() {
    let filled = |rgb: [u8; 3]| -> Vec<u8> {
        let mut buf = Vec::with_capacity(SAMPLE_RGB24_BYTES);
        for _ in 0..(SAMPLE_WIDTH * SAMPLE_HEIGHT) {
            buf.extend_from_slice(&rgb);
        }
        buf
    };

    // Corrupt pseudo-random byte pattern (non-multiple-of-3 length)
    let corrupt_buf: Vec<u8> = (0..(SAMPLE_RGB24_BYTES + 2))
        .map(|i| ((i.wrapping_mul(251) ^ (i >> 3).wrapping_mul(97)) & 0xff) as u8)
        .collect();

    // Monochrome checkerboard
    let mut mono_checker = vec![0u8; SAMPLE_RGB24_BYTES];
    for (i, px) in mono_checker.chunks_exact_mut(3).enumerate() {
        let v = if i % 2 == 0 { 16 } else { 235 };
        px.copy_from_slice(&[v, v, v]);
    }

    let cases: Vec<(&str, Vec<u8>)> = vec![
        ("empty", vec![]),
        ("truncated-1-byte", vec![128]),
        ("truncated-2-bytes", vec![255, 0]),
        ("single-pixel-plus-trailing-1", vec![24, 180, 235, 99]),
        ("single-pixel-black", vec![0, 0, 0]),
        ("single-pixel-white", vec![255, 255, 255]),
        ("single-pixel-chromatic", vec![255, 64, 128]),
        ("all-black", filled([0, 0, 0])),
        ("all-white", filled([255, 255, 255])),
        ("monochrome-gray", filled([127, 127, 127])),
        ("monochrome-checker", mono_checker),
        ("saturated-red", filled([255, 0, 0])),
        ("saturated-green", filled([0, 255, 0])),
        ("saturated-blue", filled([0, 0, 255])),
        ("saturated-yellow", filled([255, 255, 0])),
        ("saturated-cyan", filled([0, 255, 255])),
        ("saturated-magenta", filled([255, 0, 255])),
        ("corrupt-unaligned", corrupt_buf),
    ];

    for (name, buf) in cases {
        let pal = extract_adaptive_palette(&buf);
        assert_adaptive_palette_invariants(&pal, name);
    }
}

#[test]
fn oklch_gamut_mapping_clamps_extreme_chroma_and_handles_non_finite_inputs() {
    for deg in 0..360 {
        for l_step in [0.05, 0.25, 0.50, 0.78, 0.95] {
            let rgb = oklch_to_srgb_gamut_mapped(l_step, 1.5, f64::from(deg));
            let round = srgb_u8_to_oklch(rgb[0], rgb[1], rgb[2]);
            assert!(round.l.is_finite() && round.c.is_finite() && round.h_deg.is_finite());
        }
    }

    // Adversarial non-finite and out-of-range inputs must never produce NaN or panic
    for (l, c, h) in [
        (f64::NAN, 0.2, 120.0),
        (0.5, f64::NAN, 120.0),
        (0.5, 0.2, f64::NAN),
        (f64::INFINITY, f64::INFINITY, f64::INFINITY),
        (f64::NEG_INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY),
        (-10.0, -5.0, -720.0),
        (10.0, 50.0, 1440.0),
    ] {
        let rgb = oklch_to_srgb_gamut_mapped(l, c, h);
        let lch = srgb_u8_to_oklch(rgb[0], rgb[1], rgb[2]);
        assert!(lch.l.is_finite() && lch.c.is_finite() && lch.h_deg.is_finite());
    }
}

#[tokio::test]
async fn extract_from_file_rejects_traversal_disallowed_extensions_missing_and_urls() {
    let guard = TempDirGuard::new("path-validation");
    let sub = guard.path().join("sub");
    std::fs::create_dir_all(&sub).expect("create subdir");

    let valid_png = sub.join("wallpaper.png");
    std::fs::write(&valid_png, b"not-a-real-png-but-valid-ext").expect("write valid.png");

    let disallowed_files = [
        guard.path().join("secret.txt"),
        guard.path().join("config.json"),
        guard.path().join("payload.exe"),
        guard.path().join("vector.svg"),
        guard.path().join("script.sh"),
        guard.path().join("extensionless"),
        guard.path().join(".env"),
        guard.path().join("trick.png.exe"),
    ];
    for p in &disallowed_files {
        std::fs::write(p, b"BLOCKED").expect("write disallowed fixture");
        let err = extract_adaptive_palette_from_file(p)
            .await
            .expect_err("disallowed extension/file MUST be rejected");
        assert!(
            err.contains("rejected"),
            "expected path-guard rejection before ffmpeg for {}, got: {err}",
            p.display()
        );
    }

    // Directory masquerading with .png extension MUST be rejected before ffmpeg
    let dir_png = guard.path().join("folder.png");
    std::fs::create_dir_all(&dir_png).expect("create dir.png");
    let dir_err = extract_adaptive_palette_from_file(&dir_png)
        .await
        .expect_err("directory with .png suffix MUST be rejected");
    assert!(dir_err.contains("rejected"), "expected rejection, got: {dir_err}");

    // Path traversal ('..') MUST be rejected even when resolving to an existing .png!
    let traversal_existing = sub.join("..").join("sub").join("wallpaper.png");
    let traversal_cases = [
        traversal_existing,
        PathBuf::from("../secret.png"),
        PathBuf::from("sub/../../outside.avif"),
        PathBuf::from("..\\secret.png"),
    ];
    for bad in traversal_cases {
        let err = extract_adaptive_palette_from_file(&bad)
            .await
            .expect_err("path traversal MUST be rejected");
        assert!(
            err.contains("rejected"),
            "expected traversal rejection before ffmpeg for {}, got: {err}",
            bad.display()
        );
    }

    // Missing media file MUST fail cleanly
    let missing = guard.path().join("missing-wallpaper.avif");
    assert!(extract_adaptive_palette_from_file(&missing).await.is_err());

    // Arbitrary URLs / ffmpeg protocols / control chars MUST be rejected before fs/ffmpeg
    let protocol_cases = [
        "http://127.0.0.1:8080/wallpaper.png",
        "https://evil.example/bg.avif",
        "file:///C:/Windows/win.ini.png",
        "rtsp://127.0.0.1:554/stream.mp4",
        "pipe:0",
        "concat:a.png|b.png",
        "data:image/png;base64,AAAA",
        "blob:https://example.com/1234",
        "wallpaper.png:hidden-stream",
        "wallpaper\0.png",
        "   ",
        "",
    ];
    for url in protocol_cases {
        let err = extract_adaptive_palette_from_file(Path::new(url))
            .await
            .expect_err("URL/protocol/control path MUST be rejected");
        assert!(
            err.contains("rejected"),
            "expected pre-ffmpeg rejection for {url:?}, got: {err}"
        );
    }

    // Symlink disguising a disallowed .txt target as .png MUST be rejected (where OS allows symlinks)
    let target_txt = guard.path().join("secret.txt");
    let link_png = guard.path().join("disguised.png");
    let link_ok = {
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&target_txt, &link_png).is_ok()
        }
        #[cfg(windows)]
        {
            std::os::windows::fs::symlink_file(&target_txt, &link_png).is_ok()
        }
    };
    if link_ok {
        let err = extract_adaptive_palette_from_file(&link_png)
            .await
            .expect_err("symlink from .png to .txt MUST be rejected");
        assert!(
            err.contains("rejected"),
            "expected symlink extension rejection, got: {err}"
        );
    }
}
