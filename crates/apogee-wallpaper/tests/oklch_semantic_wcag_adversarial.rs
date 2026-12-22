use apogee_protocol::{AdaptivePalette, PaletteTokenSet};
use apogee_wallpaper::oklch::{
    SAMPLE_HEIGHT, SAMPLE_RGB24_BYTES, SAMPLE_WIDTH, extract_adaptive_palette,
    oklch_to_srgb_gamut_mapped, parse_hex_rgb, srgb_u8_to_oklch, wcag_contrast_ratio,
};

/// Independent clean-room W3C WCAG 2.1 relative luminance implementation so tests do not
/// rely solely on the crate's own contrast helper.
fn independent_wcag_luminance(rgb: [u8; 3]) -> f64 {
    fn channel(v: u8) -> f64 {
        let s = f64::from(v) / 255.0;
        if s <= 0.04045 {
            s / 12.92
        } else {
            ((s + 0.055) / 1.055).powf(2.4)
        }
    }
    0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2])
}

fn independent_wcag_contrast(a: [u8; 3], b: [u8; 3]) -> f64 {
    let la = independent_wcag_luminance(a);
    let lb = independent_wcag_luminance(b);
    let (hi, lo) = if la >= lb { (la, lb) } else { (lb, la) };
    (hi + 0.05) / (lo + 0.05)
}

fn assert_strict_hex_rrggbb(hex: &str, ctx: &str) -> [u8; 3] {
    assert_eq!(
        hex.len(),
        7,
        "[{ctx}] expected 7-char #rrggbb hex, got {hex:?}"
    );
    assert!(
        hex.starts_with('#'),
        "[{ctx}] expected leading '#', got {hex:?}"
    );
    assert!(
        hex[1..].bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')),
        "[{ctx}] expected lowercase hex digits, got {hex:?}"
    );
    parse_hex_rgb(hex).unwrap_or_else(|| panic!("[{ctx}] failed to parse valid hex {hex:?}"))
}

fn hsl_to_rgb_u8(h_deg: f64, s: f64, l: f64) -> [u8; 3] {
    let h = h_deg.rem_euclid(360.0);
    let c = (1.0 - (2.0 * l - 1.0).abs()) * s;
    let x = c * (1.0 - ((h / 60.0) % 2.0 - 1.0).abs());
    let m = l - 0.5 * c;
    let (r1, g1, b1) = if h < 60.0 {
        (c, x, 0.0)
    } else if h < 120.0 {
        (x, c, 0.0)
    } else if h < 180.0 {
        (0.0, c, x)
    } else if h < 240.0 {
        (0.0, x, c)
    } else if h < 300.0 {
        (x, 0.0, c)
    } else {
        (c, 0.0, x)
    };
    [
        ((r1 + m) * 255.0).round().clamp(0.0, 255.0) as u8,
        ((g1 + m) * 255.0).round().clamp(0.0, 255.0) as u8,
        ((b1 + m) * 255.0).round().clamp(0.0, 255.0) as u8,
    ]
}

fn hsv_to_rgb_u8(h_deg: f64, s: f64, v: f64) -> [u8; 3] {
    let h = h_deg.rem_euclid(360.0);
    let c = v * s;
    let x = c * (1.0 - ((h / 60.0) % 2.0 - 1.0).abs());
    let m = v - c;
    let (r1, g1, b1) = if h < 60.0 {
        (c, x, 0.0)
    } else if h < 120.0 {
        (x, c, 0.0)
    } else if h < 180.0 {
        (0.0, c, x)
    } else if h < 240.0 {
        (0.0, x, c)
    } else if h < 300.0 {
        (x, 0.0, c)
    } else {
        (c, 0.0, x)
    };
    [
        ((r1 + m) * 255.0).round().clamp(0.0, 255.0) as u8,
        ((g1 + m) * 255.0).round().clamp(0.0, 255.0) as u8,
        ((b1 + m) * 255.0).round().clamp(0.0, 255.0) as u8,
    ]
}

fn fill_rgb24(rgb: [u8; 3]) -> Vec<u8> {
    let mut buf = Vec::with_capacity(SAMPLE_RGB24_BYTES);
    for _ in 0..(SAMPLE_WIDTH * SAMPLE_HEIGHT) {
        buf.extend_from_slice(&rgb);
    }
    buf
}

fn assert_semantic_token_set_wcag(tok: &PaletteTokenSet, label: &str, scheme: &str) {
    let ctx = format!("{label}/{scheme}");
    let zone_a = assert_strict_hex_rrggbb(&tok.zone_a, &format!("{ctx}.zone_a"));
    let zone_b = assert_strict_hex_rrggbb(&tok.zone_b, &format!("{ctx}.zone_b"));
    let accent = assert_strict_hex_rrggbb(&tok.accent, &format!("{ctx}.accent"));
    let on_accent = assert_strict_hex_rrggbb(&tok.on_accent, &format!("{ctx}.on_accent"));
    let ink = assert_strict_hex_rrggbb(&tok.ink, &format!("{ctx}.ink"));

    let success = assert_strict_hex_rrggbb(&tok.success, &format!("{ctx}.success"));
    let warning = assert_strict_hex_rrggbb(&tok.warning, &format!("{ctx}.warning"));
    let error = assert_strict_hex_rrggbb(&tok.error, &format!("{ctx}.error"));
    let link = assert_strict_hex_rrggbb(&tok.link, &format!("{ctx}.link"));
    let code_fg = assert_strict_hex_rrggbb(&tok.code_foreground, &format!("{ctx}.code_foreground"));

    // Cross-check crate wcag_contrast_ratio against independent W3C WCAG 2.1 formula
    let check_pair = |fg_name: &str, fg_hex: &str, fg: [u8; 3], bg_name: &str, bg_hex: &str, bg: [u8; 3], min_ratio: f64| {
        let ind = independent_wcag_contrast(fg, bg);
        let lib = wcag_contrast_ratio(fg, bg);
        assert!(
            (ind - lib).abs() < 1e-6,
            "[{ctx}] wcag_contrast_ratio mismatch for {fg_name} vs {bg_name}: ind={ind:.6}, lib={lib:.6}"
        );
        assert!(
            ind >= min_ratio,
            "[{ctx}] {fg_name} ({fg_hex}) vs {bg_name} ({bg_hex}) contrast {ind:.4}:1 < required {min_ratio:.1}:1"
        );
    };

    // Semantic status tokens >= 3.2:1 against BOTH zone_b and zone_a
    check_pair("success", &tok.success, success, "zone_b", &tok.zone_b, zone_b, 3.2);
    check_pair("success", &tok.success, success, "zone_a", &tok.zone_a, zone_a, 3.2);
    check_pair("warning", &tok.warning, warning, "zone_b", &tok.zone_b, zone_b, 3.2);
    check_pair("warning", &tok.warning, warning, "zone_a", &tok.zone_a, zone_a, 3.2);
    check_pair("error", &tok.error, error, "zone_b", &tok.zone_b, zone_b, 3.2);
    check_pair("error", &tok.error, error, "zone_a", &tok.zone_a, zone_a, 3.2);

    // Semantic text/link tokens >= 4.5:1 against BOTH zone_b and zone_a
    check_pair("link", &tok.link, link, "zone_b", &tok.zone_b, zone_b, 4.5);
    check_pair("link", &tok.link, link, "zone_a", &tok.zone_a, zone_a, 4.5);
    check_pair(
        "code_foreground",
        &tok.code_foreground,
        code_fg,
        "zone_b",
        &tok.zone_b,
        zone_b,
        4.5,
    );
    check_pair(
        "code_foreground",
        &tok.code_foreground,
        code_fg,
        "zone_a",
        &tok.zone_a,
        zone_a,
        4.5,
    );

    // Core accent / on_accent / ink WCAG-AA >= 4.5:1
    check_pair("on_accent", &tok.on_accent, on_accent, "accent", &tok.accent, accent, 4.5);
    check_pair("accent", &tok.accent, accent, "zone_a", &tok.zone_a, zone_a, 4.5);
    check_pair("ink", &tok.ink, ink, "zone_a", &tok.zone_a, zone_a, 4.5);
    check_pair("ink", &tok.ink, ink, "zone_b", &tok.zone_b, zone_b, 4.5);

    // Status tokens MUST be semantically distinct & sit in their intended hue families
    // (guards against trivial white/black degenerate semantic outputs)
    assert_ne!(
        tok.success, tok.warning,
        "[{ctx}] success and warning must be distinct colors"
    );
    assert_ne!(
        tok.warning, tok.error,
        "[{ctx}] warning and error must be distinct colors"
    );
    assert_ne!(
        tok.success, tok.error,
        "[{ctx}] success and error must be distinct colors"
    );

    let suc_lch = srgb_u8_to_oklch(success[0], success[1], success[2]);
    let warn_lch = srgb_u8_to_oklch(warning[0], warning[1], warning[2]);
    let err_lch = srgb_u8_to_oklch(error[0], error[1], error[2]);
    assert!(
        suc_lch.c >= 0.05 && (120.0..=185.0).contains(&suc_lch.h_deg),
        "[{ctx}] success ({}) should be chromatic green-family, got {suc_lch:?}",
        tok.success
    );
    assert!(
        warn_lch.c >= 0.05 && (50.0..=105.0).contains(&warn_lch.h_deg),
        "[{ctx}] warning ({}) should be chromatic amber/yellow-family, got {warn_lch:?}",
        tok.warning
    );
    assert!(
        err_lch.c >= 0.05 && (err_lch.h_deg <= 45.0 || err_lch.h_deg >= 340.0),
        "[{ctx}] error ({}) should be chromatic red-family, got {err_lch:?}",
        tok.error
    );
}

fn assert_full_semantic_palette_contract(pal: &AdaptivePalette, label: &str) {
    assert_semantic_token_set_wcag(&pal.dark, label, "dark");
    assert_semantic_token_set_wcag(&pal.light, label, "light");
    assert_eq!(pal.light_stops.len(), 6, "[{label}] expected 6 light_stops");
    assert_eq!(
        pal.dark.ui_gradient_stops.len(),
        6,
        "[{label}] expected 6 dark ui_gradient_stops"
    );
    assert_eq!(
        pal.light.ui_gradient_stops.len(),
        6,
        "[{label}] expected 6 light ui_gradient_stops"
    );
}

#[test]
fn oklch_360_degree_oklch_hsl_and_rgb_wheel_sweeps_satisfy_all_semantic_wcag_aa() {
    // 0. Exhaustive 1-degree OKLCH sweep across all 360 integer hues
    for deg in 0..360 {
        let rgb = oklch_to_srgb_gamut_mapped(0.60, 0.18, f64::from(deg));
        let buf = fill_rgb24(rgb);
        let label = format!("oklch-1deg-h{deg}");
        let pal = extract_adaptive_palette(&buf);
        assert_full_semantic_palette_contract(&pal, &label);
        assert!(
            !pal.is_monochrome,
            "[{label}] chromatic OKLCH 1-deg swatch {rgb:?} must not collapse to monochrome"
        );
    }

    // 1. Exhaustive OKLCH hue sweep every 15 degrees across 4 lightness/chroma tiers
    for deg in (0..360).step_by(15) {
        let h = f64::from(deg);
        for (tier, l, c) in [
            ("deep", 0.36, 0.14),
            ("mid", 0.62, 0.20),
            ("bright", 0.84, 0.12),
            ("max-gamut", 0.72, 0.35),
        ] {
            let rgb = oklch_to_srgb_gamut_mapped(l, c, h);
            let buf = fill_rgb24(rgb);
            let label = format!("oklch-{tier}-h{deg}");
            let pal = extract_adaptive_palette(&buf);
            assert_full_semantic_palette_contract(&pal, &label);
            assert!(
                !pal.is_monochrome,
                "[{label}] chromatic OKLCH swatch {rgb:?} must not collapse to monochrome"
            );
        }
    }

    // 2. Exhaustive 360-degree HSL hue sweep every 15 degrees across saturated, pastel, and deep tiers
    for deg in (0..360).step_by(15) {
        let h = f64::from(deg);
        for (tier, s, l) in [
            ("vivid", 1.0, 0.50),
            ("pastel", 0.75, 0.76),
            ("deep", 0.90, 0.28),
        ] {
            let rgb = hsl_to_rgb_u8(h, s, l);
            let buf = fill_rgb24(rgb);
            let label = format!("hsl-{tier}-h{deg}");
            let pal = extract_adaptive_palette(&buf);
            assert_full_semantic_palette_contract(&pal, &label);
            assert!(
                !pal.is_monochrome,
                "[{label}] chromatic HSL swatch {rgb:?} must set is_monochrome == false"
            );
        }
    }

    // 3. Exhaustive 360-degree HSV / RGB hue sweep every 15 degrees + pure primary/secondary extremes
    for deg in (0..360).step_by(15) {
        let rgb = hsv_to_rgb_u8(f64::from(deg), 1.0, 1.0);
        let buf = fill_rgb24(rgb);
        let label = format!("hsv-max-h{deg}");
        let pal = extract_adaptive_palette(&buf);
        assert_full_semantic_palette_contract(&pal, &label);
        assert!(
            !pal.is_monochrome,
            "[{label}] pure HSV swatch {rgb:?} must set is_monochrome == false"
        );
    }

    let saturated_primaries: &[(&str, [u8; 3])] = &[
        ("pure-red", [255, 0, 0]),
        ("pure-orange", [255, 128, 0]),
        ("pure-yellow", [255, 255, 0]),
        ("pure-chartreuse", [128, 255, 0]),
        ("pure-green", [0, 255, 0]),
        ("pure-spring-green", [0, 255, 128]),
        ("pure-cyan", [0, 255, 255]),
        ("pure-azure", [0, 128, 255]),
        ("pure-blue", [0, 0, 255]),
        ("pure-violet", [128, 0, 255]),
        ("pure-magenta", [255, 0, 255]),
        ("pure-rose", [255, 0, 128]),
        ("neon-yellow-high-l", [255, 250, 20]),
        ("electric-cyan-high-l", [20, 255, 245]),
        ("deep-navy-low-l", [0, 16, 120]),
        ("deep-crimson-low-l", [125, 4, 18]),
    ];

    for &(name, rgb) in saturated_primaries {
        let buf = fill_rgb24(rgb);
        let pal = extract_adaptive_palette(&buf);
        assert_full_semantic_palette_contract(&pal, name);
        assert!(
            !pal.is_monochrome,
            "[{name}] saturated primary {rgb:?} must set is_monochrome == false"
        );
    }
}

#[test]
fn oklch_monochrome_gradients_extremes_and_degenerate_inputs_set_monochrome_with_valid_wcag_semantics()
{
    // Horizontal grayscale gradient (0..=255 across width)
    let mut horiz_grad = Vec::with_capacity(SAMPLE_RGB24_BYTES);
    for _y in 0..SAMPLE_HEIGHT {
        for x in 0..SAMPLE_WIDTH {
            let v = ((x * 255) / (SAMPLE_WIDTH - 1)) as u8;
            horiz_grad.extend_from_slice(&[v, v, v]);
        }
    }

    // Vertical grayscale gradient (255..=0 across height)
    let mut vert_grad = Vec::with_capacity(SAMPLE_RGB24_BYTES);
    for y in 0..SAMPLE_HEIGHT {
        let v = (255 - (y * 255) / (SAMPLE_HEIGHT - 1)) as u8;
        for _x in 0..SAMPLE_WIDTH {
            vert_grad.extend_from_slice(&[v, v, v]);
        }
    }

    // High-contrast monochrome checkerboard
    let mut checker = Vec::with_capacity(SAMPLE_RGB24_BYTES);
    for y in 0..SAMPLE_HEIGHT {
        for x in 0..SAMPLE_WIDTH {
            let v = if (x + y) % 2 == 0 { 0 } else { 255 };
            checker.extend_from_slice(&[v, v, v]);
        }
    }

    // Subtle 1-pixel chromatic speck (< 0.5% threshold out of 2304 pixels) in pure gray field
    let mut speck_gray = fill_rgb24([128, 128, 128]);
    speck_gray[0] = 255;
    speck_gray[1] = 0;
    speck_gray[2] = 0;

    let mono_cases: Vec<(&str, Vec<u8>)> = vec![
        ("pure-black", fill_rgb24([0, 0, 0])),
        ("pure-white", fill_rgb24([255, 255, 255])),
        ("near-black-gray", fill_rgb24([12, 12, 12])),
        ("dark-gray", fill_rgb24([48, 48, 48])),
        ("mid-gray", fill_rgb24([128, 128, 128])),
        ("light-gray", fill_rgb24([212, 212, 212])),
        ("near-white-gray", fill_rgb24([246, 246, 246])),
        ("sub-chroma-cool-gray", fill_rgb24([120, 123, 127])),
        ("sub-chroma-warm-gray", fill_rgb24([132, 128, 124])),
        ("crushed-shadow-tint", fill_rgb24([2, 0, 4])),
        ("blown-highlight-tint", fill_rgb24([255, 253, 246])),
        ("horiz-mono-gradient", horiz_grad),
        ("vert-mono-gradient", vert_grad),
        ("mono-checkerboard", checker),
        ("sub-threshold-single-speck", speck_gray),
        ("empty-buffer", vec![]),
        ("truncated-1-byte", vec![42]),
        ("truncated-2-bytes", vec![200, 100]),
        ("single-pixel-black", vec![0, 0, 0]),
        ("single-pixel-white", vec![255, 255, 255]),
        ("single-pixel-mid-gray", vec![128, 128, 128]),
    ];

    for (name, buf) in mono_cases {
        let pal = extract_adaptive_palette(&buf);
        assert!(
            pal.is_monochrome,
            "[{name}] monochrome/degenerate input MUST set is_monochrome == true"
        );
        assert_full_semantic_palette_contract(&pal, name);

        // Verify deterministic extraction & clean camelCase JSON serialization
        assert_eq!(extract_adaptive_palette(&buf), pal);
        let wire = serde_json::to_value(&pal).expect("serialize monochrome AdaptivePalette");
        assert_eq!(
            wire["dark"]["codeForeground"].as_str(),
            Some(pal.dark.code_foreground.as_str())
        );
        assert_eq!(
            wire["light"]["codeForeground"].as_str(),
            Some(pal.light.code_foreground.as_str())
        );
        assert!(wire["dark"].get("code_foreground").is_none());
        assert!(wire["light"].get("code_foreground").is_none());
    }
}

#[test]
fn oklch_multimodal_split_and_adversarial_buffers_preserve_semantic_wcag_aa_and_camel_case_wire() {
    // 1. Complementary split pairs (yellow+blue, red+cyan, green+magenta)
    let split_pairs: &[(&str, [u8; 3], [u8; 3])] = &[
        ("yellow-blue-split", [255, 240, 20], [20, 75, 255]),
        ("red-cyan-split", [245, 30, 50], [15, 235, 240]),
        ("green-magenta-split", [25, 230, 75], [235, 35, 225]),
        ("black-with-yellow-accent", [6, 6, 6], [250, 225, 25]),
        ("white-with-cyan-accent", [252, 252, 252], [10, 215, 230]),
    ];

    for &(name, top_rgb, bot_rgb) in split_pairs {
        let mut buf = Vec::with_capacity(SAMPLE_RGB24_BYTES);
        for y in 0..SAMPLE_HEIGHT {
            let rgb = if y < SAMPLE_HEIGHT / 2 {
                top_rgb
            } else {
                bot_rgb
            };
            for _x in 0..SAMPLE_WIDTH {
                buf.extend_from_slice(&rgb);
            }
        }
        let pal = extract_adaptive_palette(&buf);
        assert!(!pal.is_monochrome, "[{name}] chromatic split must not be monochrome");
        assert_full_semantic_palette_contract(&pal, name);
    }

    // 2. Full-spectrum rainbow + unaligned pseudo-random byte buffer
    let mut rainbow = Vec::with_capacity(SAMPLE_RGB24_BYTES);
    let total = SAMPLE_WIDTH * SAMPLE_HEIGHT;
    for i in 0..total {
        let hue = (i as f64 / total as f64) * 360.0;
        let rgb = oklch_to_srgb_gamut_mapped(0.68, 0.24, hue);
        rainbow.extend_from_slice(&rgb);
    }
    let pal_rainbow = extract_adaptive_palette(&rainbow);
    assert!(!pal_rainbow.is_monochrome);
    assert_full_semantic_palette_contract(&pal_rainbow, "full-rainbow");

    let corrupt_unaligned: Vec<u8> = (0..(SAMPLE_RGB24_BYTES + 1))
        .map(|i| ((i.wrapping_mul(197) ^ (i >> 2).wrapping_mul(53)) & 0xff) as u8)
        .collect();
    let pal_corrupt = extract_adaptive_palette(&corrupt_unaligned);
    assert_full_semantic_palette_contract(&pal_corrupt, "corrupt-unaligned");

    // Near-threshold ultra-dark chromatic tint (OKLCH L ~0.084, C ~0.035)
    let pal_ultra_dark = extract_adaptive_palette(&fill_rgb24([4, 0, 10]));
    assert_full_semantic_palette_contract(&pal_ultra_dark, "near-threshold-ultra-dark");

    // 3. Round-trip extracted AdaptivePalette through serde_json verifying camelCase semantic keys
    let json = serde_json::to_string(&pal_rainbow).expect("serialize rainbow AdaptivePalette");
    assert!(json.contains("\"codeForeground\""));
    assert!(json.contains("\"success\""));
    assert!(json.contains("\"warning\""));
    assert!(json.contains("\"error\""));
    assert!(json.contains("\"link\""));
    assert!(!json.contains("\"code_foreground\""));
    let roundtripped: AdaptivePalette =
        serde_json::from_str(&json).expect("deserialize rainbow AdaptivePalette");
    assert_eq!(roundtripped, pal_rainbow);
}
