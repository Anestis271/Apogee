use apogee_protocol::AdaptivePalette;
use apogee_wallpaper::oklch::{
    SAMPLE_HEIGHT, SAMPLE_RGB24_BYTES, SAMPLE_WIDTH, extract_adaptive_palette,
    extract_adaptive_palette_from_file, oklch_to_srgb_gamut_mapped, parse_hex_rgb,
    relative_luminance, srgb_u8_to_oklch, wcag_contrast_ratio,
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

fn fill_rgb24(rgb: [u8; 3]) -> Vec<u8> {
    let mut buf = Vec::with_capacity(SAMPLE_RGB24_BYTES);
    for _ in 0..(SAMPLE_WIDTH * SAMPLE_HEIGHT) {
        buf.extend_from_slice(&rgb);
    }
    buf
}

fn assert_v4_adaptive_palette_contract(pal: &AdaptivePalette, label: &str) {
    assert_adaptive_palette_invariants(pal, label);

    // 1. Both dark.ui_gradient_stops and light.ui_gradient_stops MUST have exactly 6 valid #rrggbb stops
    assert_eq!(
        pal.dark.ui_gradient_stops.len(),
        6,
        "[{label}] dark.ui_gradient_stops must have 6 stops, got {:?}",
        pal.dark.ui_gradient_stops
    );
    assert_eq!(
        pal.light.ui_gradient_stops.len(),
        6,
        "[{label}] light.ui_gradient_stops must have 6 stops, got {:?}",
        pal.light.ui_gradient_stops
    );

    let mut dark_l_sum = 0.0_f64;
    let mut light_l_sum = 0.0_f64;
    let mut dark_lum_sum = 0.0_f64;
    let mut light_lum_sum = 0.0_f64;
    for i in 0..6 {
        let d_rgb = assert_strict_hex_rrggbb(&pal.dark.ui_gradient_stops[i]);
        let l_rgb = assert_strict_hex_rrggbb(&pal.light.ui_gradient_stops[i]);
        let d_lch = srgb_u8_to_oklch(d_rgb[0], d_rgb[1], d_rgb[2]);
        let l_lch = srgb_u8_to_oklch(l_rgb[0], l_rgb[1], l_rgb[2]);
        assert!(
            d_lch.l.is_finite() && d_lch.c.is_finite() && d_lch.h_deg.is_finite(),
            "[{label}] non-finite dark ui_gradient_stops[{i}]"
        );
        assert!(
            l_lch.l.is_finite() && l_lch.c.is_finite() && l_lch.h_deg.is_finite(),
            "[{label}] non-finite light ui_gradient_stops[{i}]"
        );
        assert!(
            d_lch.l > l_lch.l,
            "[{label}] dark.ui_gradient_stops[{i}] ({}, L={:.3}) must be perceptually lighter than light.ui_gradient_stops[{i}] ({}, L={:.3})",
            pal.dark.ui_gradient_stops[i],
            d_lch.l,
            pal.light.ui_gradient_stops[i],
            l_lch.l
        );
        dark_l_sum += d_lch.l;
        light_l_sum += l_lch.l;
        dark_lum_sum += relative_luminance(d_rgb);
        light_lum_sum += relative_luminance(l_rgb);
    }
    assert!(
        dark_l_sum / 6.0 > light_l_sum / 6.0 + 0.08,
        "[{label}] dark UI gradient mean L ({:.3}) must be meaningfully higher than light UI gradient mean L ({:.3})",
        dark_l_sum / 6.0,
        light_l_sum / 6.0
    );
    assert!(
        dark_lum_sum / 6.0 > light_lum_sum / 6.0,
        "[{label}] dark UI gradient mean relative luminance ({:.3}) must exceed light ({:.3})",
        dark_lum_sum / 6.0,
        light_lum_sum / 6.0
    );

    // 2. light_stops must be 6 valid luminous #rrggbb stops
    for (i, stop) in pal.light_stops.iter().enumerate() {
        let rgb = assert_strict_hex_rrggbb(stop);
        let lch = srgb_u8_to_oklch(rgb[0], rgb[1], rgb[2]);
        assert!(
            lch.l >= 0.65,
            "[{label}] light_stops[{i}] ({stop}) should be luminous (OKLCH L >= 0.65), got L={:.3}",
            lch.l
        );
    }

    // 3. WCAG 2.1 AA (>= 4.5:1) for BOTH dark and light: accent vs on_accent, ink vs zone_a, ink vs zone_b
    for (scheme_name, tok) in [("dark", &pal.dark), ("light", &pal.light)] {
        let zone_a = assert_strict_hex_rrggbb(&tok.zone_a);
        let zone_b = assert_strict_hex_rrggbb(&tok.zone_b);
        let ink = assert_strict_hex_rrggbb(&tok.ink);
        let accent = assert_strict_hex_rrggbb(&tok.accent);
        let on_accent = assert_strict_hex_rrggbb(&tok.on_accent);

        let r_accent = wcag_contrast_ratio(accent, on_accent);
        assert!(
            r_accent >= 4.5,
            "[{label}/{scheme_name}] accent vs on_accent failed WCAG AA: {r_accent:.3}"
        );
        let r_ink_a = wcag_contrast_ratio(ink, zone_a);
        assert!(
            r_ink_a >= 4.5,
            "[{label}/{scheme_name}] ink {} vs zone_a {} failed WCAG AA: {r_ink_a:.3}",
            tok.ink,
            tok.zone_a
        );
        let r_ink_b = wcag_contrast_ratio(ink, zone_b);
        assert!(
            r_ink_b >= 4.5,
            "[{label}/{scheme_name}] ink {} vs zone_b {} failed WCAG AA: {r_ink_b:.3}",
            tok.ink,
            tok.zone_b
        );
    }
}

#[test]
fn oklch_v4_monochrome_images_emit_is_monochrome_neutral_stops_and_wcag_aa() {
    let mut checkerboard = Vec::with_capacity(SAMPLE_RGB24_BYTES);
    for i in 0..(SAMPLE_WIDTH * SAMPLE_HEIGHT) {
        let v = if i % 2 == 0 { 24 } else { 232 };
        checkerboard.extend_from_slice(&[v, v, v]);
    }

    let mut grayscale_gradient = Vec::with_capacity(SAMPLE_RGB24_BYTES);
    for i in 0..(SAMPLE_WIDTH * SAMPLE_HEIGHT) {
        let v = ((i * 255) / (SAMPLE_WIDTH * SAMPLE_HEIGHT - 1)) as u8;
        grayscale_gradient.extend_from_slice(&[v, v, v]);
    }

    let mono_cases: Vec<(&str, Vec<u8>)> = vec![
        ("pure-black", fill_rgb24([0, 0, 0])),
        ("pure-white", fill_rgb24([255, 255, 255])),
        ("dark-gray", fill_rgb24([32, 32, 32])),
        ("mid-gray", fill_rgb24([128, 128, 128])),
        ("light-gray", fill_rgb24([220, 220, 220])),
        ("low-chroma-cool-gray", fill_rgb24([120, 122, 125])),
        ("low-chroma-warm-gray", fill_rgb24([130, 127, 124])),
        ("mono-checkerboard", checkerboard),
        ("mono-gradient", grayscale_gradient),
        ("empty-fallback", vec![]),
        ("truncated-fallback", vec![128, 128]),
    ];

    for (name, buf) in mono_cases {
        let pal = extract_adaptive_palette(&buf);
        assert_v4_adaptive_palette_contract(&pal, name);
        assert!(
            pal.is_monochrome,
            "[{name}] monochrome/achromatic image MUST set is_monochrome == true"
        );

        // All ui_gradient_stops (dark & light) and light_stops MUST be neutral low-chroma
        for (group, stops) in [
            ("dark.ui_gradient_stops", &pal.dark.ui_gradient_stops),
            ("light.ui_gradient_stops", &pal.light.ui_gradient_stops),
            ("light_stops", &pal.light_stops),
        ] {
            for (i, hex) in stops.iter().enumerate() {
                let rgb = assert_strict_hex_rrggbb(hex);
                let lch = srgb_u8_to_oklch(rgb[0], rgb[1], rgb[2]);
                assert!(
                    lch.c <= 0.035,
                    "[{name}] monochrome {group}[{i}] ({hex}) must stay neutral low-chroma (C <= 0.035), got C={:.4}",
                    lch.c
                );
            }
        }
    }
}

#[test]
fn oklch_v4_vivid_chromatic_and_rainbow_images_set_not_monochrome_and_satisfy_full_wcag_and_gradient_order()
{
    let mut rainbow = Vec::with_capacity(SAMPLE_RGB24_BYTES);
    let total = SAMPLE_WIDTH * SAMPLE_HEIGHT;
    for i in 0..total {
        let hue = (i as f64 / total as f64) * 360.0;
        let rgb = oklch_to_srgb_gamut_mapped(0.66, 0.22, hue);
        rainbow.extend_from_slice(&rgb);
    }

    let vivid_cases: Vec<(&str, Vec<u8>)> = vec![
        ("pure-red", fill_rgb24([255, 0, 0])),
        ("pure-green", fill_rgb24([0, 255, 0])),
        ("pure-blue", fill_rgb24([0, 0, 255])),
        ("pure-yellow", fill_rgb24([255, 255, 0])),
        ("pure-cyan", fill_rgb24([0, 255, 255])),
        ("pure-magenta", fill_rgb24([255, 0, 255])),
        ("vivid-orange", fill_rgb24([255, 118, 12])),
        ("vivid-violet", fill_rgb24([145, 42, 235])),
        ("vivid-teal", fill_rgb24([0, 185, 165])),
        ("full-rainbow", rainbow.clone()),
    ];

    for (name, buf) in vivid_cases {
        let pal = extract_adaptive_palette(&buf);
        assert_v4_adaptive_palette_contract(&pal, name);
        assert!(
            !pal.is_monochrome,
            "[{name}] vivid chromatic image MUST set is_monochrome == false"
        );
        // Determinism: second extraction produces identical palette
        assert_eq!(
            extract_adaptive_palette(&buf),
            pal,
            "[{name}] extraction must be deterministic"
        );
    }

    // Full 36-hue sweep around the OKLCH hue wheel (every 10 degrees)
    for step in 0..36 {
        let hue = f64::from(step * 10);
        let rgb = oklch_to_srgb_gamut_mapped(0.62, 0.20, hue);
        let buf = fill_rgb24(rgb);
        let label = format!("hue-{hue:.0}");
        let pal = extract_adaptive_palette(&buf);
        assert_v4_adaptive_palette_contract(&pal, &label);
        assert!(
            !pal.is_monochrome,
            "[{label}] chromatic hue sweep image MUST set is_monochrome == false"
        );
    }
}
