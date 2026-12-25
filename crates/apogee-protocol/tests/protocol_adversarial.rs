use apogee_protocol::{
    ActivityState, AdaptivePalette, ApogeeConfig, ApogeeConfigPatch, AuroraFrameRate,
    AuroraRippleConfig, CURRENT_SCHEMA_VERSION, ClientMessage, ColorSchemeConfig, ColorThemeMode,
    ColorThemePreset, DaemonCapabilities, MascotConfig, MotionTier, PaletteTokenSet,
    ServerMessage, SoftGlassConfig, StageSource, TelemetryConfig, ThemeConfig, TypographyConfig,
    WallpaperConfig, WallpaperSource, WallpaperStatus, WorkbenchConfig, parse_config_json,
};

fn sample_token_set(seed: &str) -> PaletteTokenSet {
    PaletteTokenSet {
        zone_a: format!("#{seed}01"),
        zone_b: format!("#{seed}02"),
        elevated: format!("#{seed}03"),
        ink: format!("#{seed}04"),
        ink_muted: format!("#{seed}05"),
        accent: format!("#{seed}06"),
        on_accent: format!("#{seed}07"),
        accent_soft: "rgba(91, 140, 255, 0.16)".to_string(),
        hairline: "rgba(255, 255, 255, 0.08)".to_string(),
        hairline_strong: "rgba(255, 255, 255, 0.16)".to_string(),
        gradient_start: format!("#{seed}08"),
        gradient_end: format!("#{seed}09"),
        success: "#42d98e".to_string(),
        warning: "#f5b041".to_string(),
        error: "#f87171".to_string(),
        link: format!("#{seed}06"),
        code_foreground: "#d7e3ff".to_string(),
        ui_gradient_stops: vec![
            format!("#{seed}10"),
            format!("#{seed}11"),
            format!("#{seed}12"),
            format!("#{seed}13"),
            format!("#{seed}14"),
            format!("#{seed}15"),
        ],
    }
}

fn assert_config_invariants(cfg: &ApogeeConfig) {
    assert!(
        cfg.schema_version >= CURRENT_SCHEMA_VERSION,
        "schema_version must be >= {CURRENT_SCHEMA_VERSION}, got {}",
        cfg.schema_version
    );
    assert!(
        cfg.soft_glass.master_intensity.is_finite()
            && (0.0..=3.0).contains(&cfg.soft_glass.master_intensity),
        "soft_glass.master_intensity out of [0, 3]: {}",
        cfg.soft_glass.master_intensity
    );
    assert!(
        !cfg.typography.mono_family.trim().is_empty(),
        "mono_family must not be blank"
    );
    assert_eq!(
        cfg.typography.mono_family,
        cfg.typography.mono_family.trim(),
        "mono_family must not retain leading/trailing whitespace"
    );
    assert!(
        cfg.wallpaper.readability_veil.is_finite()
            && (0.0..=0.85).contains(&cfg.wallpaper.readability_veil),
        "wallpaper.readability_veil out of [0, 0.85]: {}",
        cfg.wallpaper.readability_veil
    );
    assert!(
        (1..=60).contains(&cfg.wallpaper.max_fps),
        "wallpaper.max_fps out of [1, 60]: {}",
        cfg.wallpaper.max_fps
    );
    let ar = &cfg.wallpaper.aurora_ripple;
    assert!(
        ar.aurora_intensity.is_finite() && (0.0..=1.5).contains(&ar.aurora_intensity),
        "aurora_ripple.aurora_intensity out of [0.0, 1.5]: {}",
        ar.aurora_intensity
    );
    assert!(
        ar.dot_wave_intensity.is_finite() && (0.0..=1.5).contains(&ar.dot_wave_intensity),
        "aurora_ripple.dot_wave_intensity out of [0.0, 1.5]: {}",
        ar.dot_wave_intensity
    );
    assert!(
        ar.matrix_opacity.is_finite() && (0.0..=1.0).contains(&ar.matrix_opacity),
        "aurora_ripple.matrix_opacity out of [0.0, 1.0]: {}",
        ar.matrix_opacity
    );
    assert!(
        ar.motion_speed.is_finite() && (0.0..=2.0).contains(&ar.motion_speed),
        "aurora_ripple.motion_speed out of [0.0, 2.0]: {}",
        ar.motion_speed
    );
}

#[test]
fn parse_v4_full_config_preserves_all_active_sections() {
    let v4_json = r#"{
        "schemaVersion": 4,
        "theme": {
            "colorScheme": {
                "mode": "follow-background",
                "preset": "aurora"
            },
            "motion": "reduced",
            "smoothCaret": false,
            "streamingInkFade": false
        },
        "softGlass": {
            "masterIntensity": 2.25,
            "pureWhiteLight": true
        },
        "typography": {
            "preferVfCjk": false,
            "useLocalFonts": true,
            "monoFamily": "Cascadia Code"
        },
        "wallpaper": {
            "source": { "kind": "video-loop", "path": "C:/Media/bg.mp4" },
            "readabilityVeil": 0.35,
            "pixelated": true,
            "maxFps": 45,
            "pauseOnBlur": false,
            "pauseOnStreaming": false
        },
        "mascot": {
            "enabled": true,
            "variant": "kestrel",
            "stackable": false,
            "pauseOnStreaming": false
        },
        "i18n": {
            "enabled": true,
            "locale": "ja-JP",
            "localizeSwarm": false
        },
        "telemetry": {
            "enabled": false,
            "showHomeDashboard": false,
            "showQuotaBar": false
        },
        "workbench": {
            "effortSlider": false,
            "inlineDiff": false,
            "omniViewer": false,
            "chatMode": true,
            "codeFolding": false,
            "railOutline": false,
            "contextMenuBtw": false,
            "composerDraftGuard": false,
            "projectPartitions": true
        }
    }"#;

    let cfg = parse_config_json(v4_json);
    assert_config_invariants(&cfg);

    assert_eq!(cfg.schema_version, CURRENT_SCHEMA_VERSION);
    assert_eq!(cfg.theme.color_scheme.mode, ColorThemeMode::FollowBackground);
    assert_eq!(cfg.theme.color_scheme.preset, ColorThemePreset::Aurora);
    assert_eq!(cfg.theme.motion, MotionTier::Reduced);
    assert!(!cfg.theme.smooth_caret);
    assert!(!cfg.theme.streaming_ink_fade);
    assert!((cfg.soft_glass.master_intensity - 2.25).abs() < 1e-6);
    assert!(cfg.soft_glass.pure_white_light);
    assert!(!cfg.typography.prefer_vf_cjk);
    assert_eq!(cfg.typography.mono_family, "Cascadia Code");
    assert!(cfg.wallpaper.is_stage_active());
    assert_eq!(
        cfg.wallpaper.source,
        WallpaperSource::VideoLoop {
            path: "C:/Media/bg.mp4".to_string()
        }
    );
    assert!((cfg.wallpaper.readability_veil - 0.35).abs() < 1e-6);
    assert!(cfg.wallpaper.pixelated);
    assert_eq!(cfg.wallpaper.max_fps, 45);
    assert!(!cfg.wallpaper.pause_on_blur);
    assert!(!cfg.wallpaper.pause_on_streaming);

    assert_eq!(
        cfg.mascot,
        MascotConfig {
            enabled: true,
            variant: "kestrel".to_string(),
            stackable: false,
            pause_on_streaming: false,
        }
    );
    assert_eq!(
        cfg.telemetry,
        TelemetryConfig {
            enabled: false,
            show_home_dashboard: false,
            show_quota_bar: false,
        }
    );
    assert_eq!(
        cfg.workbench,
        WorkbenchConfig {
            effort_slider: false,
            inline_diff: false,
            omni_viewer: false,
            chat_mode: true,
            code_folding: false,
            rail_outline: false,
            context_menu_btw: false,
            composer_draft_guard: false,
            project_partitions: true,
        }
    );
}

#[test]
fn parse_v4_soft_glass_config_preserved_and_partial_defaults_applied() {
    let partial_white = r#"{
        "schemaVersion": 4,
        "softGlass": {
            "pureWhiteLight": true
        }
    }"#;
    let cfg = parse_config_json(partial_white);
    assert_config_invariants(&cfg);
    assert_eq!(cfg.schema_version, 4);
    assert!((cfg.soft_glass.master_intensity - 1.65).abs() < 1e-6);
    assert!(cfg.soft_glass.pure_white_light);

    let partial_intensity = r#"{
        "schemaVersion": 4,
        "softGlass": {
            "masterIntensity": 2.25
        }
    }"#;
    let cfg2 = parse_config_json(partial_intensity);
    assert_config_invariants(&cfg2);
    assert!((cfg2.soft_glass.master_intensity - 2.25).abs() < 1e-6);
    assert!(!cfg2.soft_glass.pure_white_light);
}

#[test]
fn parse_corrupt_empty_and_non_object_json_falls_back_to_default() {
    let malformed_inputs = [
        "",
        "   \r\n\t  ",
        "null",
        "true",
        "false",
        "42",
        "-3.14",
        "\"not an object\"",
        "[]",
        "[1, 2, 3]",
        "{",
        "{\"schemaVersion\": 4",
        "{invalid json}",
        "NaN",
        "Infinity",
    ];

    let expected = ApogeeConfig::default();
    for raw in malformed_inputs {
        let cfg = parse_config_json(raw);
        assert_config_invariants(&cfg);
        assert_eq!(
            cfg, expected,
            "unexpected result for malformed input: {raw:?}"
        );
    }
}

#[test]
fn parse_partial_json_and_corrupt_sibling_sections_preserve_valid_sections() {
    let partial_corrupt = r#"{
        "schemaVersion": 4,
        "theme": {
            "colorScheme": { "mode": "nonexistent-mode", "preset": "nonexistent-v99" }
        },
        "softGlass": {
            "pureWhiteLight": "not-a-bool"
        },
        "wallpaper": "totally-wrong-type",
        "typography": {
            "preferVfCjk": false,
            "useLocalFonts": false,
            "monoFamily": "  JetBrains Mono  "
        },
        "i18n": {
            "enabled": true,
            "locale": "zh-TW"
        },
        "mascot": 12345,
        "workbench": {
            "chatMode": true
        }
    }"#;

    let cfg = parse_config_json(partial_corrupt);
    assert_config_invariants(&cfg);
    assert_eq!(cfg.schema_version, CURRENT_SCHEMA_VERSION);
    assert_eq!(cfg.theme, ThemeConfig::default());
    assert_eq!(cfg.soft_glass, SoftGlassConfig::default());
    assert_eq!(cfg.wallpaper, WallpaperConfig::default());
    assert_eq!(cfg.mascot, MascotConfig::default());

    // Valid sibling sections survived intact
    assert!(!cfg.typography.prefer_vf_cjk);
    assert!(!cfg.typography.use_local_fonts);
    assert_eq!(cfg.typography.mono_family, "JetBrains Mono");
    assert!(cfg.workbench.chat_mode);
    assert!(cfg.workbench.effort_slider);
}

#[test]
fn parse_adversarial_numbers_and_blank_mono_family_are_clamped_and_sanitized() {
    let adversarial = r#"{
        "schemaVersion": 4,
        "softGlass": {
            "masterIntensity": 999.0,
            "pureWhiteLight": true
        },
        "typography": {
            "monoFamily": "   \t\n  "
        },
        "wallpaper": {
            "source": { "kind": "aurora-ripple" },
            "readabilityVeil": 1e308,
            "maxFps": 0
        }
    }"#;

    let cfg = parse_config_json(adversarial);
    assert_config_invariants(&cfg);
    assert_eq!(cfg.soft_glass.master_intensity, 3.0);
    assert!(cfg.soft_glass.pure_white_light);
    assert_eq!(cfg.typography.mono_family, "Maple Mono");
    assert!((cfg.wallpaper.readability_veil - 0.85).abs() < 1e-6);
    assert_eq!(cfg.wallpaper.max_fps, 1);

    let extremes = r#"{
        "schemaVersion": 4,
        "softGlass": {
            "masterIntensity": -1e308
        },
        "wallpaper": {
            "readabilityVeil": -999.0,
            "maxFps": 999
        }
    }"#;
    let cfg2 = parse_config_json(extremes);
    assert_config_invariants(&cfg2);
    assert_eq!(cfg2.soft_glass.master_intensity, 0.0);
    assert_eq!(cfg2.wallpaper.readability_veil, 0.0);
    assert_eq!(cfg2.wallpaper.max_fps, 60);
}

#[test]
fn parse_ignores_unknown_extra_fields_at_root_and_nested_sections() {
    let raw = r#"{
        "schemaVersion": 4,
        "unknownRootField": { "nested": [1, 2, 3] },
        "thirdPartyAiKey": "should-be-ignored",
        "material": { "wellOpacity": 0.75 },
        "theme": {
            "colorScheme": { "mode": "preset", "preset": "cobalt" },
            "futureThemeFlag": true
        },
        "softGlass": {
            "masterIntensity": 1.75,
            "pureWhiteLight": true,
            "futureOpticsKnob": 42
        },
        "typography": {
            "monoFamily": "Cascadia Code",
            "futureFontFallback": "Comic Sans"
        },
        "wallpaper": {
            "source": { "kind": "aurora-ripple" },
            "futureWallpaperOpt": "abc"
        },
        "mascot": { "enabled": true, "extraMascot": 1 },
        "i18n": { "enabled": true, "extraI18n": "x" },
        "telemetry": { "enabled": false, "extraTelemetry": [] },
        "workbench": { "chatMode": true, "extraWorkbench": {} }
    }"#;

    let cfg = parse_config_json(raw);
    assert_config_invariants(&cfg);
    assert_eq!(cfg.theme.color_scheme.preset, ColorThemePreset::Cobalt);
    assert!((cfg.soft_glass.master_intensity - 1.75).abs() < 1e-6);
    assert!(cfg.soft_glass.pure_white_light);
    assert_eq!(cfg.typography.mono_family, "Cascadia Code");
    assert_eq!(cfg.wallpaper.source, WallpaperSource::AuroraRipple);
    assert!(cfg.mascot.enabled);
    assert!(!cfg.telemetry.enabled);
    assert!(cfg.workbench.chat_mode);
}

#[test]
fn apply_patch_sanitizes_nan_infinity_and_extreme_bounds() {
    let mut cfg = ApogeeConfig::default();

    cfg.apply_patch(ApogeeConfigPatch {
        soft_glass: Some(SoftGlassConfig {
            master_intensity: f32::NAN,
            pure_white_light: true,
        }),
        typography: Some(TypographyConfig {
            prefer_vf_cjk: false,
            use_local_fonts: false,
            mono_family: "   ".to_string(),
            terminal_font_family: None,
        }),
        wallpaper: Some(WallpaperConfig {
            source: WallpaperSource::AuroraRipple,
            readability_veil: f32::NEG_INFINITY,
            max_fps: 0,
            ..WallpaperConfig::default()
        }),
        ..Default::default()
    });

    assert_config_invariants(&cfg);
    assert!((cfg.soft_glass.master_intensity - 1.65).abs() < 1e-6);
    assert!(cfg.soft_glass.pure_white_light);
    assert_eq!(cfg.typography.mono_family, "Maple Mono");
    assert_eq!(cfg.wallpaper.readability_veil, 0.0);
    assert_eq!(cfg.wallpaper.max_fps, 1);

    cfg.apply_patch(ApogeeConfigPatch {
        soft_glass: Some(SoftGlassConfig {
            master_intensity: f32::INFINITY,
            pure_white_light: false,
        }),
        typography: Some(TypographyConfig {
            prefer_vf_cjk: true,
            use_local_fonts: true,
            mono_family: "  Maple Mono NF CN  ".to_string(),
            terminal_font_family: None,
        }),
        wallpaper: Some(WallpaperConfig {
            readability_veil: f32::NAN,
            max_fps: u8::MAX,
            ..WallpaperConfig::default()
        }),
        ..Default::default()
    });

    assert_config_invariants(&cfg);
    assert_eq!(cfg.soft_glass.master_intensity, 3.0);
    assert!(!cfg.soft_glass.pure_white_light);
    assert_eq!(cfg.typography.mono_family, "Maple Mono NF CN");
    assert_eq!(
        cfg.wallpaper.readability_veil,
        WallpaperConfig::default().readability_veil
    );
    assert_eq!(cfg.wallpaper.max_fps, 60);

    cfg.apply_patch(ApogeeConfigPatch {
        soft_glass: Some(SoftGlassConfig {
            master_intensity: f32::NEG_INFINITY,
            pure_white_light: false,
        }),
        ..Default::default()
    });
    assert_config_invariants(&cfg);
    assert_eq!(cfg.soft_glass.master_intensity, 0.0);
}

#[test]
fn apply_patch_empty_preserves_untouched_sections() {
    let mut cfg = ApogeeConfig::default();
    cfg.theme.color_scheme = ColorSchemeConfig {
        mode: ColorThemeMode::FollowBackground,
        preset: ColorThemePreset::Amber,
    };
    cfg.soft_glass.master_intensity = 2.15;
    cfg.soft_glass.pure_white_light = true;
    cfg.typography.mono_family = "Cascadia Code".to_string();
    cfg.wallpaper.max_fps = 24;

    cfg.apply_patch(ApogeeConfigPatch::default());
    assert_eq!(cfg.theme.color_scheme.mode, ColorThemeMode::FollowBackground);
    assert_eq!(cfg.theme.color_scheme.preset, ColorThemePreset::Amber);
    assert!((cfg.soft_glass.master_intensity - 2.15).abs() < 1e-6);
    assert!(cfg.soft_glass.pure_white_light);
    assert_eq!(cfg.typography.mono_family, "Cascadia Code");
    assert_eq!(cfg.wallpaper.max_fps, 24);
}

#[test]
fn serde_roundtrips_for_v4_enums_unions_and_adaptive_palette_messages() {
    for (variant, expected_json) in [
        (ColorThemePreset::Prism, "\"prism\""),
        (ColorThemePreset::Aurora, "\"aurora\""),
        (ColorThemePreset::Cobalt, "\"cobalt\""),
        (ColorThemePreset::Nebula, "\"nebula\""),
        (ColorThemePreset::Amber, "\"amber\""),
        (ColorThemePreset::Mono, "\"mono\""),
    ] {
        let json = serde_json::to_string(&variant).expect("serialize ColorThemePreset");
        assert_eq!(json, expected_json);
        let decoded: ColorThemePreset =
            serde_json::from_str(&json).expect("deserialize ColorThemePreset");
        assert_eq!(decoded, variant);
    }

    for (variant, expected_json) in [
        (ColorThemeMode::Preset, "\"preset\""),
        (ColorThemeMode::FollowBackground, "\"follow-background\""),
    ] {
        let json = serde_json::to_string(&variant).expect("serialize ColorThemeMode");
        assert_eq!(json, expected_json);
        let decoded: ColorThemeMode =
            serde_json::from_str(&json).expect("deserialize ColorThemeMode");
        assert_eq!(decoded, variant);
    }

    // WallpaperSource / StageSource discriminated union variants
    let sources: Vec<(StageSource, &str)> = vec![
        (WallpaperSource::None, "none"),
        (
            WallpaperSource::StaticImage {
                path: "/wallpapers/zen.png".to_string(),
            },
            "static-image",
        ),
        (
            WallpaperSource::VideoLoop {
                path: "/wallpapers/loop.mp4".to_string(),
            },
            "video-loop",
        ),
        (
            WallpaperSource::WallpaperEngineBaked {
                workshop_id: "123456".to_string(),
                baked_video_path: "/cache/123456.mp4".to_string(),
            },
            "wallpaper-engine-baked",
        ),
        (
            WallpaperSource::WallpaperEngineLive {
                workshop_id: "654321".to_string(),
                scene_title: "Alpine Dusk".to_string(),
            },
            "wallpaper-engine-live",
        ),
        (WallpaperSource::AuroraRipple, "aurora-ripple"),
    ];

    for (src, expected_kind) in sources {
        let val = serde_json::to_value(&src).expect("serialize WallpaperSource");
        assert_eq!(
            val.get("kind").and_then(|v| v.as_str()),
            Some(expected_kind),
            "unexpected discriminated union tag for {src:?}"
        );
        let decoded: WallpaperSource =
            serde_json::from_value(val).expect("deserialize WallpaperSource");
        assert_eq!(decoded, src);
    }

    // AdaptivePalette with uiGradientStops + lightStops + isMonochrome
    let palette = AdaptivePalette {
        dark: sample_token_set("1a2b"),
        light: sample_token_set("e4f5"),
        light_stops: vec![
            "#ff6b8b".to_string(),
            "#ffca64".to_string(),
            "#88f27a".to_string(),
            "#4de8e0".to_string(),
            "#6e9bff".to_string(),
            "#d97bff".to_string(),
        ],
        is_monochrome: false,
    };
    let pal_json = serde_json::to_value(&palette).expect("serialize AdaptivePalette");
    assert!(pal_json.get("dark").and_then(|d| d.get("zoneA")).is_some());
    assert!(pal_json.get("dark").and_then(|d| d.get("uiGradientStops")).is_some());
    assert!(pal_json.get("light").and_then(|l| l.get("onAccent")).is_some());
    assert_eq!(
        pal_json
            .get("lightStops")
            .and_then(|s| s.as_array())
            .map(Vec::len),
        Some(6)
    );
    let pal_decoded: AdaptivePalette =
        serde_json::from_value(pal_json).expect("deserialize AdaptivePalette");
    assert_eq!(pal_decoded, palette);

    // ServerMessage::AdaptivePaletteCleared roundtrip
    let cleared = ServerMessage::AdaptivePaletteCleared;
    let cleared_val = serde_json::to_value(&cleared).expect("serialize AdaptivePaletteCleared");
    assert_eq!(
        cleared_val.get("type").and_then(|v| v.as_str()),
        Some("adaptive_palette_cleared")
    );
    let cleared_decoded: ServerMessage =
        serde_json::from_value(cleared_val).expect("deserialize AdaptivePaletteCleared");
    assert!(matches!(cleared_decoded, ServerMessage::AdaptivePaletteCleared));

    // Back-compat: AdaptivePalette missing lightStops defaults to empty Vec
    let legacy_pal_json = serde_json::json!({
        "dark": sample_token_set("1a2b"),
        "light": sample_token_set("e4f5"),
    });
    let legacy_pal: AdaptivePalette =
        serde_json::from_value(legacy_pal_json).expect("deserialize palette without lightStops");
    assert!(legacy_pal.light_stops.is_empty());

    let msg = ServerMessage::AdaptivePaletteUpdated {
        palette: palette.clone(),
    };
    let msg_val = serde_json::to_value(&msg).expect("serialize ServerMessage");
    assert_eq!(
        msg_val.get("type").and_then(|v| v.as_str()),
        Some("adaptive_palette_updated")
    );
    let msg_decoded: ServerMessage =
        serde_json::from_value(msg_val).expect("deserialize ServerMessage");
    match msg_decoded {
        ServerMessage::AdaptivePaletteUpdated { palette: p } => assert_eq!(p, palette),
        other => panic!("expected AdaptivePaletteUpdated, got {other:?}"),
    }

    // WallpaperStatus omits preblurUrl in v3
    let ws = WallpaperStatus::default();
    let ws_val = serde_json::to_value(&ws).expect("serialize WallpaperStatus");
    assert!(ws_val.get("preblurUrl").is_none());

    // ActivityState::Idle must NOT suspend ambient by default
    assert!(!ActivityState::Idle.should_suspend_ambient());
}

#[test]
fn legacy_frosted_glass_types_are_absent_from_protocol_and_generated_types() {
    let manifest_dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let lib_rs = std::fs::read_to_string(manifest_dir.join("src/lib.rs"))
        .expect("read crates/apogee-protocol/src/lib.rs");

    for forbidden in [
        "DualZoneMaterialConfig",
        "BlurStrategy",
        "GlassStrategy",
        "preblurUrl",
        "preblur_url",
    ] {
        assert!(
            !lib_rs.contains(forbidden),
            "legacy frosted-glass identifier '{forbidden}' must be absent from apogee-protocol/src/lib.rs"
        );
    }

    let gen_dir = manifest_dir.join("../../packages/generated-types/src");
    if gen_dir.is_dir() {
        for forbidden_file in [
            "DualZoneMaterialConfig.ts",
            "BlurStrategy.ts",
            "GlassStrategy.ts",
        ] {
            assert!(
                !gen_dir.join(forbidden_file).exists(),
                "stale generated binding '{forbidden_file}' must be purged"
            );
        }
        for entry in std::fs::read_dir(&gen_dir).expect("read generated-types/src") {
            let path = entry.expect("dir entry").path();
            if path.extension().and_then(|e| e.to_str()) == Some("ts") {
                let text = std::fs::read_to_string(&path).expect("read generated .ts");
                for forbidden in [
                    "DualZoneMaterialConfig",
                    "BlurStrategy",
                    "GlassStrategy",
                    "preblurUrl",
                    "horizonAura",
                ] {
                    assert!(
                        !text.contains(forbidden),
                        "forbidden legacy symbol '{forbidden}' leaked into {}",
                        path.display()
                    );
                }
            }
        }
    }

    let serialized_default =
        serde_json::to_string(&ApogeeConfig::default()).expect("serialize default ApogeeConfig");
    for legacy_key in [
        "material",
        "canvasScrimOpacity",
        "blurPx",
        "sidebarGlass",
        "preblurUrl",
        "wellOpacity",
        "shellBlurPx",
        "horizonAura",
    ] {
        assert!(
            !serialized_default.contains(legacy_key),
            "default v3 ApogeeConfig JSON must not contain legacy key '{legacy_key}'"
        );
    }
}

#[test]
fn soft_glass_sanitize_and_migrate_edge_cases_recover_cleanly() {
    // 1. Direct sanitize() boundary values
    for (raw, expected) in [
        (f32::NAN, 1.65_f32),
        (f32::INFINITY, 3.0),
        (f32::NEG_INFINITY, 0.0),
        (-1e-6, 0.0),
        (-999.0, 0.0),
        (0.0, 0.0),
        (1.08, 1.08),
        (1.65, 1.65),
        (3.0, 3.0),
        (3.0001, 3.0),
        (1e30, 3.0),
    ] {
        let mut cfg = ApogeeConfig::default();
        cfg.soft_glass.master_intensity = raw;
        cfg.sanitize();
        assert!(cfg.soft_glass.master_intensity.is_finite());
        assert!(
            (cfg.soft_glass.master_intensity - expected).abs() < 1e-6,
            "sanitize({raw}) -> {}, expected {expected}",
            cfg.soft_glass.master_intensity
        );
    }

    // 2. Weird schemaVersion variants & malformed softGlass field types
    let weird_cases = [
        (r#"{"schemaVersion": 0, "theme": {"colorScheme": {"mode": "preset", "preset": "amber"}}}"#, 4, ColorThemePreset::Amber),
        (r#"{"schemaVersion": -5, "theme": {"colorScheme": {"mode": "preset", "preset": "aurora"}}}"#, 4, ColorThemePreset::Aurora),
        (r#"{"schemaVersion": "4", "theme": {"colorScheme": {"mode": "preset", "preset": "cobalt"}}}"#, 4, ColorThemePreset::Cobalt),
        (r#"{"schemaVersion": 18446744073709551615, "theme": {"colorScheme": {"mode": "follow-background", "preset": "mono"}}}"#, 4, ColorThemePreset::Mono),
    ];
    for (raw, expected_ver, expected_preset) in weird_cases {
        let cfg = parse_config_json(raw);
        assert_eq!(cfg.schema_version, expected_ver);
        assert_eq!(cfg.theme.color_scheme.preset, expected_preset);
        assert_config_invariants(&cfg);
    }

    // 3. Malformed softGlass field type preserves valid sibling sections
    let bad_soft_glass = r#"{
        "schemaVersion": 4,
        "softGlass": { "masterIntensity": "not-a-number", "pureWhiteLight": 123 },
        "theme": { "colorScheme": {"mode": "preset", "preset": "amber"}, "smoothCaret": false },
        "wallpaper": { "source": {"kind": "aurora-ripple"}, "maxFps": 240.6 }
    }"#;
    let cfg = parse_config_json(bad_soft_glass);
    assert_config_invariants(&cfg);
    assert_eq!(cfg.soft_glass, SoftGlassConfig::default());
    assert_eq!(cfg.theme.color_scheme.preset, ColorThemePreset::Amber);
    assert!(!cfg.theme.smooth_caret);
    assert!(cfg.wallpaper.is_stage_active());
    assert_eq!(cfg.wallpaper.max_fps, 60);
}

#[test]
fn removed_v3_and_horizon_aura_symbols_are_permanently_absent_from_protocol_and_generated_types() {
    let manifest_dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let lib_rs = std::fs::read_to_string(manifest_dir.join("src/lib.rs"))
        .expect("read crates/apogee-protocol/src/lib.rs");
    for forbidden in [
        "horizon_aura",
        "horizonAura",
        "PaletteId",
        "LightGradientPreset",
        "AuroraPalettePreset",
        "follow_host_scheme",
        "followHostScheme",
    ] {
        assert!(
            !lib_rs.contains(forbidden),
            "removed identifier '{forbidden}' must be absent from apogee-protocol/src/lib.rs"
        );
    }

    let custom_theme = ThemeConfig {
        color_scheme: ColorSchemeConfig {
            mode: ColorThemeMode::FollowBackground,
            preset: ColorThemePreset::Amber,
        },
        motion: MotionTier::Reduced,
        smooth_caret: false,
        streaming_ink_fade: false,
    };
    for theme in [ThemeConfig::default(), custom_theme.clone()] {
        let val = serde_json::to_value(&theme).expect("serialize ThemeConfig");
        let obj = val.as_object().expect("ThemeConfig must serialize as JSON object");
        let mut keys: Vec<&str> = obj.keys().map(String::as_str).collect();
        keys.sort_unstable();
        assert_eq!(
            keys,
            vec![
                "colorScheme",
                "motion",
                "smoothCaret",
                "streamingInkFade",
            ],
            "ThemeConfig JSON keys must match exact v4 contract"
        );
    }

    let gen_dir = manifest_dir.join("../../packages/generated-types/src");
    assert!(
        gen_dir.is_dir(),
        "generated-types/src directory must exist (run export_bindings first)"
    );
    for stale in [
        "PaletteId.ts",
        "LightGradientPreset.ts",
        "AuroraPalettePreset.ts",
    ] {
        assert!(
            !gen_dir.join(stale).exists(),
            "stale generated binding '{stale}' must be purged"
        );
    }
    let mut ts_file_count = 0usize;
    for entry in std::fs::read_dir(&gen_dir).expect("read generated-types/src") {
        let path = entry.expect("dir entry").path();
        if path.extension().and_then(|e| e.to_str()) == Some("ts") {
            ts_file_count += 1;
            let text = std::fs::read_to_string(&path).expect("read generated .ts");
            for forbidden in ["horizonAura", "horizon_aura", "followHostScheme", "lightPalette"] {
                assert!(
                    !text.contains(forbidden),
                    "removed identifier '{forbidden}' must be absent from {}",
                    path.display()
                );
            }
        }
    }
    assert!(ts_file_count > 0, "expected generated .ts bindings");
}

#[test]
fn apply_patch_ignores_stray_removed_fields_without_corrupting_defaults() {
    let mut cfg = ApogeeConfig::default();
    cfg.soft_glass.master_intensity = 1.75;
    cfg.soft_glass.pure_white_light = true;
    cfg.typography.mono_family = "Cascadia Code".to_string();
    cfg.wallpaper.max_fps = 24;

    let patch_json = serde_json::json!({
        "theme": {
            "colorScheme": { "mode": "preset", "preset": "nebula" },
            "motion": "off",
            "smoothCaret": false,
            "horizonAura": "ignored"
        }
    });
    let patch: ApogeeConfigPatch = serde_json::from_value(patch_json)
        .expect("ApogeeConfigPatch with stray removed field must deserialize cleanly");
    cfg.apply_patch(patch);

    assert_config_invariants(&cfg);
    assert_eq!(cfg.theme.color_scheme.preset, ColorThemePreset::Nebula);
    assert_eq!(cfg.theme.motion, MotionTier::Off);
    assert!(!cfg.theme.smooth_caret);
    assert!((cfg.soft_glass.master_intensity - 1.75).abs() < 1e-6);
    assert!(cfg.soft_glass.pure_white_light);
    assert_eq!(cfg.typography.mono_family, "Cascadia Code");
    assert_eq!(cfg.wallpaper.max_fps, 24);
}

#[test]
fn aurora_ripple_config_defaults_and_camel_case_serde_roundtrip() {
    let def = AuroraRippleConfig::default();
    assert_eq!(def.frame_rate, AuroraFrameRate::Native);
    assert!((def.aurora_intensity - 0.30).abs() < 1e-6);
    assert!((def.dot_wave_intensity - 0.35).abs() < 1e-6);
    assert!((def.matrix_opacity - 0.40).abs() < 1e-6);
    assert!((def.motion_speed - 1.0).abs() < 1e-6);
    assert!(!def.edge_aurora);
    assert!(def.click_ripple);
    assert!(def.interactive_hover);

    let val = serde_json::to_value(&def).expect("serialize AuroraRippleConfig");
    let obj = val
        .as_object()
        .expect("AuroraRippleConfig must serialize as JSON object");
    assert!(obj.get("dotMode").is_none());
    assert!(obj.get("dot_mode").is_none());
    let mut keys: Vec<&str> = obj.keys().map(String::as_str).collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        vec![
            "auroraIntensity",
            "clickRipple",
            "dotWaveIntensity",
            "edgeAurora",
            "frameRate",
            "interactiveHover",
            "matrixOpacity",
            "motionSpeed",
        ]
    );

    // Partial AuroraRippleConfig JSON inherits omitted calibrated defaults
    let partial: AuroraRippleConfig = serde_json::from_str(r#"{"motionSpeed":0.25}"#)
        .expect("deserialize partial AuroraRippleConfig");
    assert_eq!(partial.frame_rate, AuroraFrameRate::Native);
    assert!((partial.motion_speed - 0.25).abs() < 1e-6);
    assert!((partial.aurora_intensity - 0.30).abs() < 1e-6);
    assert!((partial.dot_wave_intensity - 0.35).abs() < 1e-6);
    assert!((partial.matrix_opacity - 0.40).abs() < 1e-6);
    assert!(!partial.edge_aurora);
    assert!(partial.click_ripple);
    assert!(partial.interactive_hover);

    // WallpaperConfig omitting auroraRipple defaults cleanly via #[serde(default)]
    let wp: WallpaperConfig = serde_json::from_str(r#"{"source":{"kind":"aurora-ripple"}}"#)
        .expect("deserialize WallpaperConfig without auroraRipple");
    assert!(wp.is_stage_active());
    assert_eq!(wp.source, WallpaperSource::AuroraRipple);
    assert_eq!(wp.aurora_ripple, AuroraRippleConfig::default());
}

#[test]
fn aurora_ripple_sanitize_and_apply_patch_clamp_nan_infinity_and_out_of_bounds_floats() {
    let def = AuroraRippleConfig::default();

    // 1. All 4 floats poisoned with NaN -> revert to exact defaults
    let mut cfg = ApogeeConfig::default();
    cfg.apply_patch(ApogeeConfigPatch {
        wallpaper: Some(WallpaperConfig {
            source: WallpaperSource::AuroraRipple,
            aurora_ripple: AuroraRippleConfig {
                aurora_intensity: f32::NAN,
                dot_wave_intensity: f32::NAN,
                matrix_opacity: f32::NAN,
                motion_speed: f32::NAN,
                click_ripple: false,
                interactive_hover: false,
                ..AuroraRippleConfig::default()
            },
            ..WallpaperConfig::default()
        }),
        ..Default::default()
    });
    assert_config_invariants(&cfg);
    assert!((cfg.wallpaper.aurora_ripple.aurora_intensity - 0.30).abs() < 1e-6);
    assert!((cfg.wallpaper.aurora_ripple.dot_wave_intensity - 0.35).abs() < 1e-6);
    assert!((cfg.wallpaper.aurora_ripple.matrix_opacity - 0.40).abs() < 1e-6);
    assert!((cfg.wallpaper.aurora_ripple.motion_speed - 1.0).abs() < 1e-6);
    assert!((cfg.wallpaper.aurora_ripple.aurora_intensity - def.aurora_intensity).abs() < 1e-6);
    assert!((cfg.wallpaper.aurora_ripple.dot_wave_intensity - def.dot_wave_intensity).abs() < 1e-6);
    assert!((cfg.wallpaper.aurora_ripple.matrix_opacity - def.matrix_opacity).abs() < 1e-6);
    assert!((cfg.wallpaper.aurora_ripple.motion_speed - def.motion_speed).abs() < 1e-6);
    assert!(!cfg.wallpaper.aurora_ripple.click_ripple);
    assert!(!cfg.wallpaper.aurora_ripple.interactive_hover);

    // 2. All 4 floats poisoned with +INFINITY -> clamp to exact upper bounds
    cfg.apply_patch(ApogeeConfigPatch {
        wallpaper: Some(WallpaperConfig {
            source: WallpaperSource::AuroraRipple,
            aurora_ripple: AuroraRippleConfig {
                aurora_intensity: f32::INFINITY,
                dot_wave_intensity: f32::INFINITY,
                matrix_opacity: f32::INFINITY,
                motion_speed: f32::INFINITY,
                click_ripple: true,
                interactive_hover: true,
                ..AuroraRippleConfig::default()
            },
            ..WallpaperConfig::default()
        }),
        ..Default::default()
    });
    assert_config_invariants(&cfg);
    assert_eq!(cfg.wallpaper.aurora_ripple.aurora_intensity, 1.5);
    assert_eq!(cfg.wallpaper.aurora_ripple.dot_wave_intensity, 1.5);
    assert_eq!(cfg.wallpaper.aurora_ripple.matrix_opacity, 1.0);
    assert_eq!(cfg.wallpaper.aurora_ripple.motion_speed, 2.0);

    // 3. All 4 floats poisoned with -INFINITY -> clamp to exact lower bounds (0.0)
    cfg.apply_patch(ApogeeConfigPatch {
        wallpaper: Some(WallpaperConfig {
            source: WallpaperSource::AuroraRipple,
            aurora_ripple: AuroraRippleConfig {
                aurora_intensity: f32::NEG_INFINITY,
                dot_wave_intensity: f32::NEG_INFINITY,
                matrix_opacity: f32::NEG_INFINITY,
                motion_speed: f32::NEG_INFINITY,
                click_ripple: true,
                interactive_hover: false,
                ..AuroraRippleConfig::default()
            },
            ..WallpaperConfig::default()
        }),
        ..Default::default()
    });
    assert_config_invariants(&cfg);
    assert_eq!(cfg.wallpaper.aurora_ripple.aurora_intensity, 0.0);
    assert_eq!(cfg.wallpaper.aurora_ripple.dot_wave_intensity, 0.0);
    assert_eq!(cfg.wallpaper.aurora_ripple.matrix_opacity, 0.0);
    assert_eq!(cfg.wallpaper.aurora_ripple.motion_speed, 0.0);

    // 4. Finite negative and oversized bounds via direct sanitize() and parse_config_json()
    let mut cfg_bounds = ApogeeConfig::default();
    cfg_bounds.wallpaper.aurora_ripple = AuroraRippleConfig {
        aurora_intensity: 1.5001,
        dot_wave_intensity: -0.0001,
        matrix_opacity: 42.0,
        motion_speed: -999.0,
        click_ripple: true,
        interactive_hover: true,
        ..AuroraRippleConfig::default()
    };
    cfg_bounds.sanitize();
    assert_config_invariants(&cfg_bounds);
    assert_eq!(cfg_bounds.wallpaper.aurora_ripple.aurora_intensity, 1.5);
    assert_eq!(cfg_bounds.wallpaper.aurora_ripple.dot_wave_intensity, 0.0);
    assert_eq!(cfg_bounds.wallpaper.aurora_ripple.matrix_opacity, 1.0);
    assert_eq!(cfg_bounds.wallpaper.aurora_ripple.motion_speed, 0.0);

    let json_extremes_high = r#"{
        "schemaVersion": 4,
        "wallpaper": {
            "source": { "kind": "aurora-ripple" },
            "auroraRipple": {
                "auroraIntensity": 1e308,
                "dotWaveIntensity": 999.5,
                "matrixOpacity": 1e308,
                "motionSpeed": 1e308
            }
        }
    }"#;
    let parsed_high = parse_config_json(json_extremes_high);
    assert_config_invariants(&parsed_high);
    assert_eq!(parsed_high.wallpaper.aurora_ripple.aurora_intensity, 1.5);
    assert_eq!(parsed_high.wallpaper.aurora_ripple.dot_wave_intensity, 1.5);
    assert_eq!(parsed_high.wallpaper.aurora_ripple.matrix_opacity, 1.0);
    assert_eq!(parsed_high.wallpaper.aurora_ripple.motion_speed, 2.0);

    let json_extremes_low = r#"{
        "schemaVersion": 4,
        "wallpaper": {
            "source": { "kind": "aurora-ripple" },
            "auroraRipple": {
                "auroraIntensity": -1e308,
                "dotWaveIntensity": -5.0,
                "matrixOpacity": -1e308,
                "motionSpeed": -0.5
            }
        }
    }"#;
    let parsed_low = parse_config_json(json_extremes_low);
    assert_config_invariants(&parsed_low);
    assert_eq!(parsed_low.wallpaper.aurora_ripple.aurora_intensity, 0.0);
    assert_eq!(parsed_low.wallpaper.aurora_ripple.dot_wave_intensity, 0.0);
    assert_eq!(parsed_low.wallpaper.aurora_ripple.matrix_opacity, 0.0);
    assert_eq!(parsed_low.wallpaper.aurora_ripple.motion_speed, 0.0);
}

#[test]
fn parse_recovers_malformed_nested_aurora_ripple_while_preserving_siblings() {
    let malformed_aurora_blocks = [
        serde_json::json!("not-an-object"),
        serde_json::json!(12345),
        serde_json::json!(true),
        serde_json::json!(null),
        serde_json::json!([1, 2, 3]),
        serde_json::json!({ "auroraIntensity": "very-bright" }),
        serde_json::json!({ "dotWaveIntensity": null }),
        serde_json::json!({ "matrixOpacity": {} }),
        serde_json::json!({ "motionSpeed": [] }),
        serde_json::json!({ "edgeAurora": "yes" }),
        serde_json::json!({ "edgeAurora": 1 }),
        serde_json::json!({ "edgeAurora": null }),
        serde_json::json!({ "clickRipple": "yes" }),
        serde_json::json!({ "interactiveHover": 1 }),
    ];

    for bad_ar in &malformed_aurora_blocks {
        let raw_doc = serde_json::json!({
            "schemaVersion": 4,
            "theme": { "colorScheme": { "mode": "preset", "preset": "cobalt" }, "motion": "reduced" },
            "softGlass": { "masterIntensity": 1.65, "pureWhiteLight": true },
            "typography": { "monoFamily": "JetBrains Mono", "preferVfCjk": false },
            "wallpaper": {
                "source": { "kind": "aurora-ripple" },
                "readabilityVeil": 0.23,
                "maxFps": 24,
                "pauseOnBlur": false,
                "pauseOnStreaming": true,
                "auroraRipple": bad_ar
            },
            "mascot": { "enabled": true, "variant": "kestrel" },
            "i18n": { "enabled": true, "locale": "ja-JP" }
        });
        let raw = serde_json::to_string(&raw_doc).expect("serialize malformed auroraRipple fixture");
        let cfg = parse_config_json(&raw);
        assert_config_invariants(&cfg);
        assert_eq!(cfg.wallpaper.aurora_ripple, AuroraRippleConfig::default());
        assert_eq!(cfg.wallpaper.source, WallpaperSource::AuroraRipple);
        assert!((cfg.wallpaper.readability_veil - 0.23).abs() < 1e-6);
        assert_eq!(cfg.wallpaper.max_fps, 24);
        assert!(!cfg.wallpaper.pause_on_blur);
        assert!(cfg.wallpaper.pause_on_streaming);
        assert_eq!(cfg.theme.color_scheme.preset, ColorThemePreset::Cobalt);
        assert_eq!(cfg.theme.motion, MotionTier::Reduced);
        assert!((cfg.soft_glass.master_intensity - 1.65).abs() < 1e-6);
        assert!(cfg.soft_glass.pure_white_light);
        assert_eq!(cfg.typography.mono_family, "JetBrains Mono");
        assert!(!cfg.typography.prefer_vf_cjk);
        assert!(cfg.mascot.enabled);
        assert_eq!(cfg.mascot.variant, "kestrel");
    }
}

#[test]
fn aurora_frame_rate_serde_defaults_legacy_omission_and_patch_roundtrip() {
    // 1. Default and exact kebab/string serde roundtrips for all 3 AuroraFrameRate variants
    assert_eq!(AuroraFrameRate::default(), AuroraFrameRate::Native);
    assert_eq!(
        AuroraRippleConfig::default().frame_rate,
        AuroraFrameRate::Native
    );

    for (variant, expected_json) in [
        (AuroraFrameRate::Native, "\"native\""),
        (AuroraFrameRate::Fps60, "\"60\""),
        (AuroraFrameRate::Fps30, "\"30\""),
    ] {
        let serialized = serde_json::to_string(&variant).expect("serialize AuroraFrameRate");
        assert_eq!(serialized, expected_json);
        let decoded: AuroraFrameRate =
            serde_json::from_str(&serialized).expect("deserialize AuroraFrameRate");
        assert_eq!(decoded, variant);

        // Inside AuroraRippleConfig -> exact camelCase "frameRate"
        let ar = AuroraRippleConfig {
            frame_rate: variant,
            ..AuroraRippleConfig::default()
        };
        let ar_val = serde_json::to_value(&ar).expect("serialize AuroraRippleConfig");
        assert_eq!(
            ar_val.get("frameRate"),
            Some(&serde_json::from_str::<serde_json::Value>(expected_json).unwrap())
        );
        assert!(ar_val.get("frame_rate").is_none());
        let ar_decoded: AuroraRippleConfig =
            serde_json::from_value(ar_val).expect("deserialize AuroraRippleConfig");
        assert_eq!(ar_decoded.frame_rate, variant);
    }

    // 2. Direct deserialization of AuroraFrameRate rejects all invalid strings, numbers, bools, null
    for bad_raw in [
        "\"120\"",
        "\"144\"",
        "\"180\"",
        "\"240\"",
        "\"0\"",
        "\"-30\"",
        "\"\"",
        "\" \"",
        "\"Native\"",
        "\"NATIVE\"",
        "\"60fps\"",
        "\"fps60\"",
        "\"Fps60\"",
        "\"30 \"",
        "\" native\"",
        "\"native\\n\"",
        "60",
        "30",
        "120",
        "0",
        "null",
        "true",
        "false",
        "{}",
        "[]",
    ] {
        assert!(
            serde_json::from_str::<AuroraFrameRate>(bad_raw).is_err(),
            "AuroraFrameRate must reject invalid JSON input {bad_raw}"
        );
    }

    // 3. Partial AuroraRippleConfig omitting frameRate defaults to Native while preserving other fields
    let partial: AuroraRippleConfig = serde_json::from_str(
        r#"{
            "auroraIntensity": 1.35,
            "dotWaveIntensity": 0.6,
            "matrixOpacity": 0.55,
            "motionSpeed": 1.25,
            "clickRipple": false,
            "interactiveHover": false
        }"#,
    )
    .expect("deserialize AuroraRippleConfig omitting frameRate");
    assert_eq!(partial.frame_rate, AuroraFrameRate::Native);
    assert!((partial.aurora_intensity - 1.35).abs() < 1e-6);
    assert!((partial.dot_wave_intensity - 0.6).abs() < 1e-6);
    assert!((partial.matrix_opacity - 0.55).abs() < 1e-6);
    assert!((partial.motion_speed - 1.25).abs() < 1e-6);
    assert!(!partial.click_ripple);
    assert!(!partial.interactive_hover);

    // 4. Valid frameRate values parse intact AND roundtrip through ClientMessage::PatchConfig
    for (raw_rate, expected_rate) in [
        ("native", AuroraFrameRate::Native),
        ("60", AuroraFrameRate::Fps60),
        ("30", AuroraFrameRate::Fps30),
    ] {
        let parsed = parse_config_json(
            &serde_json::json!({
                "schemaVersion": 4,
                "wallpaper": {
                    "source": { "kind": "aurora-ripple" },
                    "maxFps": 24,
                    "auroraRipple": {
                        "frameRate": raw_rate
                    }
                }
            })
            .to_string(),
        );
        assert_config_invariants(&parsed);
        assert_eq!(parsed.wallpaper.aurora_ripple.frame_rate, expected_rate);
        assert_eq!(parsed.wallpaper.max_fps, 24);

        let wire = serde_json::json!({
            "type": "patch_config",
            "patch": {
                "wallpaper": {
                    "source": { "kind": "aurora-ripple" },
                    "auroraRipple": {
                        "frameRate": raw_rate
                    }
                }
            }
        });
        let decoded: ClientMessage =
            serde_json::from_value(wire).expect("deserialize PatchConfig with frameRate");
        let mut cfg = ApogeeConfig::default();
        match decoded {
            ClientMessage::PatchConfig { patch } => cfg.apply_patch(patch),
            other => panic!("expected PatchConfig, got {other:?}"),
        }
        assert_config_invariants(&cfg);
        assert_eq!(cfg.wallpaper.aurora_ripple.frame_rate, expected_rate);
    }

    // 6. Generated TypeScript bindings export AuroraFrameRate and AuroraRippleConfig.frameRate
    let manifest_dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let gen_dir = manifest_dir.join("../../packages/generated-types/src");
    assert!(gen_dir.is_dir(), "generated-types/src must exist");
    let fr_ts = std::fs::read_to_string(gen_dir.join("AuroraFrameRate.ts"))
        .expect("read AuroraFrameRate.ts");
    for token in ["\"native\"", "\"60\"", "\"30\""] {
        assert!(
            fr_ts.contains(token),
            "AuroraFrameRate.ts missing expected literal {token}"
        );
    }
    let ar_ts = std::fs::read_to_string(gen_dir.join("AuroraRippleConfig.ts"))
        .expect("read AuroraRippleConfig.ts");
    assert!(
        ar_ts.contains("frameRate: AuroraFrameRate"),
        "AuroraRippleConfig.ts must declare frameRate: AuroraFrameRate"
    );
}

#[test]
fn migrate_malformed_aurora_frame_rate_recovers_aurora_defaults_while_preserving_wallpaper_siblings()
{
    let malformed_frame_rates = [
        serde_json::json!("120"),
        serde_json::json!("144"),
        serde_json::json!("180"),
        serde_json::json!("240"),
        serde_json::json!("0"),
        serde_json::json!("-30"),
        serde_json::json!(""),
        serde_json::json!("   "),
        serde_json::json!("Native"),
        serde_json::json!("NATIVE"),
        serde_json::json!("60fps"),
        serde_json::json!("30 FPS"),
        serde_json::json!("Fps60"),
        serde_json::json!("Fps30"),
        serde_json::json!("native\n"),
        serde_json::json!("60 "),
        serde_json::json!(60),
        serde_json::json!(30),
        serde_json::json!(120),
        serde_json::json!(0),
        serde_json::json!(-1),
        serde_json::json!(59.94),
        serde_json::json!(null),
        serde_json::json!(true),
        serde_json::json!(false),
        serde_json::json!({}),
        serde_json::json!([]),
        serde_json::json!({ "fps": 60 }),
    ];

    let source_cases = [
        (
            serde_json::json!({ "kind": "aurora-ripple" }),
            WallpaperSource::AuroraRipple,
        ),
        (
            serde_json::json!({ "kind": "static-image", "path": "D:/Walls/peak.avif" }),
            WallpaperSource::StaticImage {
                path: "D:/Walls/peak.avif".to_string(),
            },
        ),
        (
            serde_json::json!({ "kind": "video-loop", "path": "D:/Clips/loop.mp4" }),
            WallpaperSource::VideoLoop {
                path: "D:/Clips/loop.mp4".to_string(),
            },
        ),
    ];

    for (raw_source, expected_source) in &source_cases {
        for bad_rate in &malformed_frame_rates {
            let raw_doc = serde_json::json!({
                "schemaVersion": 4,
                "theme": {
                    "colorScheme": { "mode": "preset", "preset": "amber" },
                    "motion": "reduced",
                    "smoothCaret": false,
                    "streamingInkFade": false
                },
                "softGlass": {
                    "masterIntensity": 1.85,
                    "pureWhiteLight": true
                },
                "typography": {
                    "preferVfCjk": false,
                    "useLocalFonts": true,
                    "monoFamily": "Cascadia Code"
                },
                "wallpaper": {
                    "source": raw_source,
                    "readabilityVeil": 0.27,
                    "maxFps": 48,
                    "pauseOnBlur": false,
                    "pauseOnStreaming": false,
                    "auroraRipple": {
                        "frameRate": bad_rate,
                        "auroraIntensity": 1.4,
                        "dotWaveIntensity": 0.5,
                        "matrixOpacity": 0.75,
                        "motionSpeed": 1.5,
                        "clickRipple": false,
                        "interactiveHover": false
                    }
                },
                "mascot": { "enabled": true, "variant": "kestrel" },
                "i18n": { "enabled": true, "locale": "zh-TW" },
                "telemetry": { "enabled": false },
                "workbench": { "chatMode": true }
            });

            let cfg = parse_config_json(&serde_json::to_string(&raw_doc).unwrap());
            assert_config_invariants(&cfg);

            assert_eq!(
                cfg.wallpaper.aurora_ripple,
                AuroraRippleConfig::default(),
                "malformed frameRate={bad_rate} must recover AuroraRippleConfig::default()"
            );
            assert_eq!(
                cfg.wallpaper.aurora_ripple.frame_rate,
                AuroraFrameRate::Native
            );
            assert!(cfg.wallpaper.is_stage_active());
            assert_eq!(&cfg.wallpaper.source, expected_source);
            assert!((cfg.wallpaper.readability_veil - 0.27).abs() < 1e-6);
            assert_eq!(cfg.wallpaper.max_fps, 48);
            assert!(!cfg.wallpaper.pause_on_blur);
            assert!(!cfg.wallpaper.pause_on_streaming);
            assert_eq!(cfg.theme.color_scheme.preset, ColorThemePreset::Amber);
            assert_eq!(cfg.theme.motion, MotionTier::Reduced);
            assert!((cfg.soft_glass.master_intensity - 1.85).abs() < 1e-6);
            assert!(cfg.soft_glass.pure_white_light);
            assert_eq!(cfg.typography.mono_family, "Cascadia Code");
            assert!(cfg.mascot.enabled);
            assert!(!cfg.telemetry.enabled);
            assert!(cfg.workbench.chat_mode);
        }
    }
}

#[test]
fn host_focus_changed_wire_format_roundtrip_and_default_title_deserialization() {
    let cases = [
        (true, Some("WebGL2 vs WebGPU Comparis...".to_string())),
        (true, Some("工作区 — Apogee\u{2026}".to_string())),
        (true, Some(String::new())),
        (true, None),
        (false, None),
        (false, Some("Secondary Window - Antigravity".to_string())),
    ];

    for (expected_focused, expected_title) in cases {
        let msg = ServerMessage::HostFocusChanged {
            focused: expected_focused,
            foreground_title: expected_title.clone(),
        };
        let val = serde_json::to_value(&msg).expect("serialize HostFocusChanged");

        assert_eq!(
            val.get("type").and_then(|v| v.as_str()),
            Some("host_focus_changed"),
            "unexpected serde tag for HostFocusChanged: {val}"
        );
        assert_eq!(
            val.get("focused").and_then(|v| v.as_bool()),
            Some(expected_focused),
            "unexpected focused flag in serialized HostFocusChanged: {val}"
        );
        assert!(
            val.get("foregroundTitle").is_none(),
            "HostFocusChanged must use snake_case foreground_title, not camelCase: {val}"
        );
        match &expected_title {
            Some(title) => {
                assert_eq!(
                    val.get("foreground_title").and_then(|v| v.as_str()),
                    Some(title.as_str()),
                    "serialized HostFocusChanged missing expected foreground_title: {val}"
                );
            }
            None => {
                assert!(
                    matches!(val.get("foreground_title"), None | Some(serde_json::Value::Null)),
                    "None foreground_title must serialize as omitted or null, got: {val}"
                );
            }
        }

        let decoded: ServerMessage =
            serde_json::from_value(val.clone()).expect("roundtrip HostFocusChanged");
        match decoded {
            ServerMessage::HostFocusChanged {
                focused,
                foreground_title,
            } => {
                assert_eq!(focused, expected_focused);
                assert_eq!(foreground_title, expected_title);
            }
            other => panic!("expected HostFocusChanged after roundtrip, got {other:?}"),
        }
    }

    // Explicit deserialization matrix: present string, explicit null, omitted field, extra unknown key
    let decode_cases = [
        (
            r#"{"type":"host_focus_changed","focused":true,"foreground_title":"WebGL2 vs WebGPU Comparis..."}"#,
            true,
            Some("WebGL2 vs WebGPU Comparis...".to_string()),
        ),
        (
            r#"{"type":"host_focus_changed","focused":true,"foreground_title":null}"#,
            true,
            None,
        ),
        (
            r#"{"type":"host_focus_changed","focused":false,"foreground_title":null}"#,
            false,
            None,
        ),
        (
            r#"{"type":"host_focus_changed","focused":true}"#,
            true,
            None,
        ),
        (
            r#"{"type":"host_focus_changed","focused":false}"#,
            false,
            None,
        ),
        (
            r#"{"type":"host_focus_changed","focused":true,"foreground_title":"Apogee - Antigravity","future_meta":42}"#,
            true,
            Some("Apogee - Antigravity".to_string()),
        ),
    ];

    for (raw, expected_focused, expected_title) in decode_cases {
        let decoded: ServerMessage = serde_json::from_str(raw)
            .unwrap_or_else(|e| panic!("failed to deserialize {raw}: {e}"));
        match decoded {
            ServerMessage::HostFocusChanged {
                focused,
                foreground_title,
            } => {
                assert_eq!(focused, expected_focused, "mismatch for raw={raw}");
                assert_eq!(foreground_title, expected_title, "mismatch for raw={raw}");
            }
            other => panic!("expected HostFocusChanged for raw={raw}, got {other:?}"),
        }
    }
}

#[test]
fn host_focus_changed_rejects_malformed_wire_payloads_and_exports_ts_binding() {
    let invalid_payloads = [
        // Missing required focused field
        r#"{"type":"host_focus_changed"}"#,
        r#"{"type":"host_focus_changed","foreground_title":"Apogee"}"#,
        // Invalid focused types
        r#"{"type":"host_focus_changed","focused":"true"}"#,
        r#"{"type":"host_focus_changed","focused":"false"}"#,
        r#"{"type":"host_focus_changed","focused":1}"#,
        r#"{"type":"host_focus_changed","focused":0}"#,
        r#"{"type":"host_focus_changed","focused":null}"#,
        r#"{"type":"host_focus_changed","focused":{}}"#,
        r#"{"type":"host_focus_changed","focused":[]}"#,
        // Invalid foreground_title types
        r#"{"type":"host_focus_changed","focused":true,"foreground_title":123}"#,
        r#"{"type":"host_focus_changed","focused":true,"foreground_title":true}"#,
        r#"{"type":"host_focus_changed","focused":true,"foreground_title":{}}"#,
        r#"{"type":"host_focus_changed","focused":true,"foreground_title":["a"]}"#,
        // Wrong tag casing / format
        r#"{"type":"HostFocusChanged","focused":true}"#,
        r#"{"type":"hostFocusChanged","focused":true}"#,
        r#"{"type":"host-focus-changed","focused":true}"#,
    ];

    for raw in invalid_payloads {
        assert!(
            serde_json::from_str::<ServerMessage>(raw).is_err(),
            "ServerMessage must reject malformed host_focus_changed payload: {raw}"
        );
    }

    let manifest_dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let server_msg_ts = manifest_dir.join("../../packages/generated-types/src/ServerMessage.ts");
    if server_msg_ts.is_file() {
        let text = std::fs::read_to_string(&server_msg_ts).expect("read ServerMessage.ts");
        assert!(
            text.contains("\"host_focus_changed\""),
            "ServerMessage.ts must export the host_focus_changed variant"
        );
        assert!(
            text.contains("foreground_title"),
            "ServerMessage.ts must include foreground_title field"
        );
    }
}

#[test]
fn host_pointer_moved_wire_format_roundtrip_defaults_rejection_and_ts_binding() {
    // 1. Canonical serialization & deserialization roundtrips (inside + outside + extreme bounds + Unicode title)
    let valid_cases = [
        ServerMessage::HostPointerMoved {
            inside: true,
            client_x_phys: 640,
            client_y_phys: 360,
            client_w_phys: 2560,
            client_h_phys: 1440,
            window_title: Some("Apogee — 工作区 - Antigravity".to_string()),
        },
        ServerMessage::HostPointerMoved {
            inside: false,
            client_x_phys: 0,
            client_y_phys: 0,
            client_w_phys: 0,
            client_h_phys: 0,
            window_title: None,
        },
        ServerMessage::HostPointerMoved {
            inside: true,
            client_x_phys: i32::MIN,
            client_y_phys: i32::MAX,
            client_w_phys: u32::MAX,
            client_h_phys: 1,
            window_title: Some(String::new()),
        },
    ];

    for msg in valid_cases {
        let val = serde_json::to_value(&msg).expect("serialize HostPointerMoved");
        assert_eq!(
            val.get("type").and_then(|v| v.as_str()),
            Some("host_pointer_moved"),
            "HostPointerMoved must serialize with exact snake_case tag 'host_pointer_moved'"
        );
        let decoded: ServerMessage =
            serde_json::from_value(val.clone()).expect("deserialize HostPointerMoved");
        match (&msg, &decoded) {
            (
                ServerMessage::HostPointerMoved {
                    inside: i1,
                    client_x_phys: x1,
                    client_y_phys: y1,
                    client_w_phys: w1,
                    client_h_phys: h1,
                    window_title: t1,
                },
                ServerMessage::HostPointerMoved {
                    inside: i2,
                    client_x_phys: x2,
                    client_y_phys: y2,
                    client_w_phys: w2,
                    client_h_phys: h2,
                    window_title: t2,
                },
            ) => {
                assert_eq!((i1, x1, y1, w1, h1, t1), (i2, x2, y2, w2, h2, t2));
            }
            _ => panic!("expected HostPointerMoved roundtrip, got {decoded:?}"),
        }
    }

    // 2. Omitted or explicit-null `window_title` MUST default to None
    for raw in [
        r#"{"type":"host_pointer_moved","inside":true,"client_x_phys":12,"client_y_phys":34,"client_w_phys":1920,"client_h_phys":1080}"#,
        r#"{"type":"host_pointer_moved","inside":true,"client_x_phys":12,"client_y_phys":34,"client_w_phys":1920,"client_h_phys":1080,"window_title":null}"#,
    ] {
        let decoded: ServerMessage =
            serde_json::from_str(raw).expect("omitted or null window_title must deserialize");
        match decoded {
            ServerMessage::HostPointerMoved {
                inside,
                client_x_phys,
                client_y_phys,
                client_w_phys,
                client_h_phys,
                window_title,
            } => {
                assert!(inside);
                assert_eq!(client_x_phys, 12);
                assert_eq!(client_y_phys, 34);
                assert_eq!(client_w_phys, 1920);
                assert_eq!(client_h_phys, 1080);
                assert_eq!(window_title, None);
            }
            other => panic!("expected HostPointerMoved, got {other:?}"),
        }
    }

    // 3. Adversarial malformed payloads MUST be rejected cleanly
    let invalid_payloads = [
        // Missing required fields
        r#"{"type":"host_pointer_moved"}"#,
        r#"{"type":"host_pointer_moved","client_x_phys":0,"client_y_phys":0,"client_w_phys":100,"client_h_phys":100}"#,
        r#"{"type":"host_pointer_moved","inside":true,"client_y_phys":0,"client_w_phys":100,"client_h_phys":100}"#,
        r#"{"type":"host_pointer_moved","inside":true,"client_x_phys":0,"client_w_phys":100,"client_h_phys":100}"#,
        r#"{"type":"host_pointer_moved","inside":true,"client_x_phys":0,"client_y_phys":0,"client_h_phys":100}"#,
        r#"{"type":"host_pointer_moved","inside":true,"client_x_phys":0,"client_y_phys":0,"client_w_phys":100}"#,
        // Invalid `inside` types
        r#"{"type":"host_pointer_moved","inside":"true","client_x_phys":0,"client_y_phys":0,"client_w_phys":100,"client_h_phys":100}"#,
        r#"{"type":"host_pointer_moved","inside":1,"client_x_phys":0,"client_y_phys":0,"client_w_phys":100,"client_h_phys":100}"#,
        r#"{"type":"host_pointer_moved","inside":null,"client_x_phys":0,"client_y_phys":0,"client_w_phys":100,"client_h_phys":100}"#,
        r#"{"type":"host_pointer_moved","inside":{},"client_x_phys":0,"client_y_phys":0,"client_w_phys":100,"client_h_phys":100}"#,
        // Invalid `client_x_phys` / `client_y_phys` (strings, null, floats, bools, i32 overflow)
        r#"{"type":"host_pointer_moved","inside":true,"client_x_phys":"10","client_y_phys":0,"client_w_phys":100,"client_h_phys":100}"#,
        r#"{"type":"host_pointer_moved","inside":true,"client_x_phys":null,"client_y_phys":0,"client_w_phys":100,"client_h_phys":100}"#,
        r#"{"type":"host_pointer_moved","inside":true,"client_x_phys":10.5,"client_y_phys":0,"client_w_phys":100,"client_h_phys":100}"#,
        r#"{"type":"host_pointer_moved","inside":true,"client_x_phys":2147483648,"client_y_phys":0,"client_w_phys":100,"client_h_phys":100}"#,
        r#"{"type":"host_pointer_moved","inside":true,"client_x_phys":-2147483649,"client_y_phys":0,"client_w_phys":100,"client_h_phys":100}"#,
        r#"{"type":"host_pointer_moved","inside":true,"client_x_phys":0,"client_y_phys":"20","client_w_phys":100,"client_h_phys":100}"#,
        r#"{"type":"host_pointer_moved","inside":true,"client_x_phys":0,"client_y_phys":false,"client_w_phys":100,"client_h_phys":100}"#,
        r#"{"type":"host_pointer_moved","inside":true,"client_x_phys":0,"client_y_phys":20.25,"client_w_phys":100,"client_h_phys":100}"#,
        // Invalid `client_w_phys` / `client_h_phys` (negatives for u32, overflow, strings, null, floats)
        r#"{"type":"host_pointer_moved","inside":true,"client_x_phys":0,"client_y_phys":0,"client_w_phys":-1,"client_h_phys":100}"#,
        r#"{"type":"host_pointer_moved","inside":true,"client_x_phys":0,"client_y_phys":0,"client_w_phys":100,"client_h_phys":-1}"#,
        r#"{"type":"host_pointer_moved","inside":true,"client_x_phys":0,"client_y_phys":0,"client_w_phys":4294967296,"client_h_phys":100}"#,
        r#"{"type":"host_pointer_moved","inside":true,"client_x_phys":0,"client_y_phys":0,"client_w_phys":100,"client_h_phys":4294967296}"#,
        r#"{"type":"host_pointer_moved","inside":true,"client_x_phys":0,"client_y_phys":0,"client_w_phys":"1920","client_h_phys":1080}"#,
        r#"{"type":"host_pointer_moved","inside":true,"client_x_phys":0,"client_y_phys":0,"client_w_phys":null,"client_h_phys":1080}"#,
        r#"{"type":"host_pointer_moved","inside":true,"client_x_phys":0,"client_y_phys":0,"client_w_phys":1920,"client_h_phys":1080.5}"#,
        // Invalid `window_title` types
        r#"{"type":"host_pointer_moved","inside":true,"client_x_phys":0,"client_y_phys":0,"client_w_phys":100,"client_h_phys":100,"window_title":123}"#,
        r#"{"type":"host_pointer_moved","inside":true,"client_x_phys":0,"client_y_phys":0,"client_w_phys":100,"client_h_phys":100,"window_title":true}"#,
        r#"{"type":"host_pointer_moved","inside":true,"client_x_phys":0,"client_y_phys":0,"client_w_phys":100,"client_h_phys":100,"window_title":{}}"#,
        r#"{"type":"host_pointer_moved","inside":true,"client_x_phys":0,"client_y_phys":0,"client_w_phys":100,"client_h_phys":100,"window_title":["Apogee"]}"#,
        // Wrong tag casing / kebab / camel
        r#"{"type":"HostPointerMoved","inside":true,"client_x_phys":0,"client_y_phys":0,"client_w_phys":100,"client_h_phys":100}"#,
        r#"{"type":"hostPointerMoved","inside":true,"client_x_phys":0,"client_y_phys":0,"client_w_phys":100,"client_h_phys":100}"#,
        r#"{"type":"host-pointer-moved","inside":true,"client_x_phys":0,"client_y_phys":0,"client_w_phys":100,"client_h_phys":100}"#,
    ];

    for raw in invalid_payloads {
        assert!(
            serde_json::from_str::<ServerMessage>(raw).is_err(),
            "ServerMessage must reject malformed host_pointer_moved payload: {raw}"
        );
    }

    // 4. Generated TypeScript binding in `packages/generated-types/src/ServerMessage.ts` MUST contain exact union member
    let manifest_dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let server_msg_ts = manifest_dir.join("../../packages/generated-types/src/ServerMessage.ts");
    assert!(
        server_msg_ts.is_file(),
        "expected generated ServerMessage.ts at {}",
        server_msg_ts.display()
    );
    let text = std::fs::read_to_string(&server_msg_ts).expect("read ServerMessage.ts");
    let expected_member = r#"{ "type": "host_pointer_moved", inside: boolean, client_x_phys: number, client_y_phys: number, client_w_phys: number, client_h_phys: number, window_title?: string, }"#;
    assert!(
        text.contains(expected_member),
        "ServerMessage.ts must contain exact host_pointer_moved union member:\n  expected: {expected_member}\n  actual:   {text}"
    );
}

#[test]
fn schema_v4_rejects_legacy_migration_resurrection_and_verifies_clean_ts_bindings() {
    assert_eq!(CURRENT_SCHEMA_VERSION, 4);

    // 1. Removed symbols & migration entrypoint MUST be absent from Rust protocol and generated TS bindings.
    let manifest_dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let lib_rs = std::fs::read_to_string(manifest_dir.join("src/lib.rs"))
        .expect("read crates/apogee-protocol/src/lib.rs");
    for forbidden in [
        "migrate_config_json",
        "PaletteId",
        "LightGradientPreset",
        "AuroraPalettePreset",
        "follow_host_scheme",
        "followHostScheme",
        "light_palette",
        "lightPalette",
    ] {
        assert!(
            !lib_rs.contains(forbidden),
            "legacy v1/v2/v3 symbol '{forbidden}' must not exist in crates/apogee-protocol/src/lib.rs"
        );
    }

    let gen_dir = manifest_dir.join("../../packages/generated-types/src");
    assert!(gen_dir.is_dir(), "generated-types/src must exist");

    // Verify removed files do not exist and exact v4 fields exist in generated TS files.
    for removed_file in [
        "PaletteId.ts",
        "LightGradientPreset.ts",
        "AuroraPalettePreset.ts",
    ] {
        assert!(
            !gen_dir.join(removed_file).exists(),
            "removed binding '{removed_file}' must not exist"
        );
    }

    let theme_ts = std::fs::read_to_string(gen_dir.join("ThemeConfig.ts")).expect("ThemeConfig.ts");
    assert!(theme_ts.contains("colorScheme: ColorSchemeConfig"));
    assert!(!theme_ts.contains("palette:"));
    assert!(!theme_ts.contains("followHostScheme"));

    let sg_ts =
        std::fs::read_to_string(gen_dir.join("SoftGlassConfig.ts")).expect("SoftGlassConfig.ts");
    assert!(sg_ts.contains("masterIntensity: number"));
    assert!(sg_ts.contains("pureWhiteLight: boolean"));
    assert!(!sg_ts.contains("lightPalette"));

    let wp_ts =
        std::fs::read_to_string(gen_dir.join("WallpaperConfig.ts")).expect("WallpaperConfig.ts");
    assert!(wp_ts.contains("source: WallpaperSource"));
    assert!(!wp_ts.contains("enabled:"));

    let ar_ts = std::fs::read_to_string(gen_dir.join("AuroraRippleConfig.ts"))
        .expect("AuroraRippleConfig.ts");
    assert!(!ar_ts.contains("palette:"));

    let pts_ts =
        std::fs::read_to_string(gen_dir.join("PaletteTokenSet.ts")).expect("PaletteTokenSet.ts");
    assert!(pts_ts.contains("uiGradientStops: Array<string>"));

    let ap_ts =
        std::fs::read_to_string(gen_dir.join("AdaptivePalette.ts")).expect("AdaptivePalette.ts");
    assert!(ap_ts.contains("isMonochrome: boolean"));
    assert!(ap_ts.contains("lightStops: Array<string>"));

    let caps_ts = std::fs::read_to_string(gen_dir.join("DaemonCapabilities.ts"))
        .expect("DaemonCapabilities.ts");
    assert!(caps_ts.contains("weWorkshopSupported: boolean"));

    let srv_ts =
        std::fs::read_to_string(gen_dir.join("ServerMessage.ts")).expect("ServerMessage.ts");
    assert!(srv_ts.contains(r#"{ "type": "adaptive_palette_cleared" }"#));

    // 2. Legacy v1/v2/v3 payloads MUST be safely ignored without resurrecting legacy migration branches.
    for old_ver in [1, 2, 3] {
        let legacy_json = serde_json::json!({
            "schemaVersion": old_ver,
            "theme": {
                "palette": "graphite-warm",
                "followHostScheme": false,
                "motion": "reduced"
            },
            "softGlass": {
                "masterIntensity": 1.4,
                "lightPalette": "pure-white-soft"
            },
            "wallpaper": {
                "enabled": true,
                "source": { "kind": "none" },
                "auroraRipple": {
                    "palette": "violet-drift",
                    "motionSpeed": 0.5
                }
            }
        })
        .to_string();

        let cfg = parse_config_json(&legacy_json);
        assert_config_invariants(&cfg);
        assert_eq!(cfg.schema_version, 4);
        // Legacy theme.palette must NOT migrate into colorScheme.preset (remains Prism default)
        assert_eq!(cfg.theme.color_scheme.mode, ColorThemeMode::Preset);
        assert_eq!(cfg.theme.color_scheme.preset, ColorThemePreset::Prism);
        assert_eq!(cfg.theme.motion, MotionTier::Reduced);
        // Legacy softGlass.lightPalette: "pure-white-soft" must NOT migrate into pureWhiteLight: true
        assert!(!cfg.soft_glass.pure_white_light);
        assert!((cfg.soft_glass.master_intensity - 1.4).abs() < 1e-6);
        // Legacy wallpaper.enabled: true with source: none must NOT activate stage
        assert!(!cfg.wallpaper.is_stage_active());
        assert_eq!(cfg.wallpaper.source, WallpaperSource::None);
        assert!((cfg.wallpaper.aurora_ripple.motion_speed - 0.5).abs() < 1e-6);
    }

    // Conversely, legacy wallpaper.enabled: false MUST NOT deactivate an explicit v4 non-none source!
    let legacy_disabled_flag = r#"{
        "schemaVersion": 3,
        "wallpaper": {
            "enabled": false,
            "source": { "kind": "aurora-ripple" }
        }
    }"#;
    let cfg_active = parse_config_json(legacy_disabled_flag);
    assert_config_invariants(&cfg_active);
    assert_eq!(cfg_active.schema_version, 4);
    assert!(cfg_active.wallpaper.is_stage_active());
    assert_eq!(cfg_active.wallpaper.source, WallpaperSource::AuroraRipple);
}

#[test]
fn wallpaper_source_helpers_enforce_exact_v4_invariants_across_all_variants_and_whitespace() {
    let matrix: Vec<(WallpaperSource, bool, bool, bool, Option<&str>)> = vec![
        // (source, is_active, is_media_backed, supports_follow_background, extractable_media_path)
        (WallpaperSource::None, false, false, false, None),
        (WallpaperSource::AuroraRipple, true, false, false, None),
        (
            WallpaperSource::StaticImage {
                path: "  C:/Walls/hero.avif \t".to_string(),
            },
            true,
            true,
            true,
            Some("C:/Walls/hero.avif"),
        ),
        (
            WallpaperSource::StaticImage {
                path: "".to_string(),
            },
            true,
            true,
            true,
            None,
        ),
        (
            WallpaperSource::StaticImage {
                path: "   \t\r\n  ".to_string(),
            },
            true,
            true,
            true,
            None,
        ),
        (
            WallpaperSource::VideoLoop {
                path: "\n/mnt/media/loop.mp4  ".to_string(),
            },
            true,
            true,
            true,
            Some("/mnt/media/loop.mp4"),
        ),
        (
            WallpaperSource::VideoLoop {
                path: " \t ".to_string(),
            },
            true,
            true,
            true,
            None,
        ),
        (
            WallpaperSource::WallpaperEngineBaked {
                workshop_id: "123456789".to_string(),
                baked_video_path: "  D:\\WE\\baked.mp4\r\n".to_string(),
            },
            true,
            true,
            true,
            Some("D:\\WE\\baked.mp4"),
        ),
        (
            WallpaperSource::WallpaperEngineBaked {
                workshop_id: "123456789".to_string(),
                baked_video_path: "".to_string(),
            },
            true,
            true,
            true,
            None,
        ),
        (
            WallpaperSource::WallpaperEngineBaked {
                workshop_id: "123456789".to_string(),
                baked_video_path: "   \t\n ".to_string(),
            },
            true,
            true,
            true,
            None,
        ),
        // WallpaperEngineLive MUST NEVER return an extractable media path, even with path-like strings!
        (
            WallpaperSource::WallpaperEngineLive {
                workshop_id: "C:/fake/id.mp4".to_string(),
                scene_title: "D:/fake/scene.png".to_string(),
            },
            true,
            true,
            true,
            None,
        ),
        (
            WallpaperSource::WallpaperEngineLive {
                workshop_id: "".to_string(),
                scene_title: "".to_string(),
            },
            true,
            true,
            true,
            None,
        ),
    ];

    for (src, exp_active, exp_media, exp_follow, exp_path) in matrix {
        assert_eq!(
            src.is_active(),
            exp_active,
            "is_active() mismatch for {src:?}"
        );
        assert_eq!(
            src.is_media_backed(),
            exp_media,
            "is_media_backed() mismatch for {src:?}"
        );
        assert_eq!(
            src.supports_follow_background(),
            exp_follow,
            "supports_follow_background() mismatch for {src:?}"
        );
        assert_eq!(
            src.extractable_media_path(),
            exp_path,
            "extractable_media_path() mismatch for {src:?}"
        );

        let wp_cfg = WallpaperConfig {
            source: src.clone(),
            ..WallpaperConfig::default()
        };
        assert_eq!(
            wp_cfg.is_stage_active(),
            exp_active,
            "WallpaperConfig::is_stage_active() mismatch for {src:?}"
        );
    }
}

#[test]
fn v4_color_scheme_partial_json_unknown_variants_and_wire_messages_strictly_validated() {
    // 1. Default values
    assert_eq!(ColorThemePreset::default(), ColorThemePreset::Prism);
    assert_eq!(ColorThemeMode::default(), ColorThemeMode::Preset);
    assert_eq!(
        ColorSchemeConfig::default(),
        ColorSchemeConfig {
            mode: ColorThemeMode::Preset,
            preset: ColorThemePreset::Prism,
        }
    );
    assert!((SoftGlassConfig::default().master_intensity - 1.65).abs() < 1e-6);
    assert!(!SoftGlassConfig::default().pure_white_light);

    // 2. Partial ColorSchemeConfig inherits missing field defaults
    let only_mode: ColorSchemeConfig =
        serde_json::from_str(r#"{"mode":"follow-background"}"#).expect("partial mode");
    assert_eq!(only_mode.mode, ColorThemeMode::FollowBackground);
    assert_eq!(only_mode.preset, ColorThemePreset::Prism);

    let only_preset: ColorSchemeConfig =
        serde_json::from_str(r#"{"preset":"mono"}"#).expect("partial preset");
    assert_eq!(only_preset.mode, ColorThemeMode::Preset);
    assert_eq!(only_preset.preset, ColorThemePreset::Mono);

    // 3. Reject unknown / miscased enum values for ColorThemeMode & ColorThemePreset
    for bad_mode in [
        "\"Preset\"",
        "\"FollowBackground\"",
        "\"followBackground\"",
        "\"follow_background\"",
        "\"auto\"",
        "\"\"",
        "null",
        "0",
    ] {
        assert!(
            serde_json::from_str::<ColorThemeMode>(bad_mode).is_err(),
            "ColorThemeMode must reject {bad_mode}"
        );
    }
    for bad_preset in [
        "\"Prism\"",
        "\"AURORA\"",
        "\"zenith-dark\"",
        "\"prism-sectoral\"",
        "\"cobalt \"",
        "\"\"",
        "null",
        "42",
    ] {
        assert!(
            serde_json::from_str::<ColorThemePreset>(bad_preset).is_err(),
            "ColorThemePreset must reject {bad_preset}"
        );
    }

    // 4. Malformed WallpaperSource (unknown kind or missing required fields) isolates only wallpaper section
    for bad_source in [
        serde_json::json!({ "kind": "unknown-stage" }),
        serde_json::json!({ "kind": "static-image" }),
        serde_json::json!({ "kind": "video-loop", "path": 123 }),
        serde_json::json!({ "kind": "wallpaper-engine-baked", "workshop_id": "1" }),
        serde_json::json!({ "kind": "wallpaper-engine-live", "workshop_id": "1" }),
        serde_json::json!("aurora-ripple"),
    ] {
        let raw = serde_json::json!({
            "schemaVersion": 4,
            "theme": { "colorScheme": { "mode": "preset", "preset": "nebula" } },
            "softGlass": { "masterIntensity": 1.9, "pureWhiteLight": true },
            "wallpaper": { "source": bad_source }
        })
        .to_string();
        let cfg = parse_config_json(&raw);
        assert_config_invariants(&cfg);
        assert_eq!(cfg.wallpaper, WallpaperConfig::default());
        assert_eq!(cfg.theme.color_scheme.preset, ColorThemePreset::Nebula);
        assert!(cfg.soft_glass.pure_white_light);
        assert!((cfg.soft_glass.master_intensity - 1.9).abs() < 1e-6);
    }

    // 5. ServerMessage::AdaptivePaletteCleared exact JSON string & malformed tag rejection
    let cleared_str =
        serde_json::to_string(&ServerMessage::AdaptivePaletteCleared).expect("serialize cleared");
    assert_eq!(cleared_str, r#"{"type":"adaptive_palette_cleared"}"#);
    let cleared_back: ServerMessage =
        serde_json::from_str(&cleared_str).expect("deserialize cleared");
    assert!(matches!(cleared_back, ServerMessage::AdaptivePaletteCleared));
    for bad_cleared in [
        r#"{"type":"AdaptivePaletteCleared"}"#,
        r#"{"type":"adaptive-palette-cleared"}"#,
        r#"{"type":"adaptivePaletteCleared"}"#,
    ] {
        assert!(serde_json::from_str::<ServerMessage>(bad_cleared).is_err());
    }

    // 6. AdaptivePalette isMonochrome default=false & true roundtrip; uiGradientStops default=[]
    let minimal_pal_json = serde_json::json!({
        "dark": {
            "zoneA": "#000000",
            "zoneB": "#111111",
            "elevated": "#222222",
            "ink": "#ffffff",
            "inkMuted": "#cccccc",
            "accent": "#5b8cff",
            "onAccent": "#000000",
            "accentSoft": "rgba(91,140,255,0.16)",
            "hairline": "rgba(255,255,255,0.1)",
            "hairlineStrong": "rgba(255,255,255,0.2)",
            "gradientStart": "#5b8cff",
            "gradientEnd": "#8a6bff"
        },
        "light": {
            "zoneA": "#ffffff",
            "zoneB": "#f0f0f0",
            "elevated": "#ffffff",
            "ink": "#111111",
            "inkMuted": "#555555",
            "accent": "#2563eb",
            "onAccent": "#ffffff",
            "accentSoft": "rgba(37,99,235,0.12)",
            "hairline": "rgba(0,0,0,0.1)",
            "hairlineStrong": "rgba(0,0,0,0.2)",
            "gradientStart": "#2563eb",
            "gradientEnd": "#4f46e5"
        }
    });
    let minimal_pal: AdaptivePalette =
        serde_json::from_value(minimal_pal_json).expect("deserialize minimal AdaptivePalette");
    assert!(!minimal_pal.is_monochrome);
    assert!(minimal_pal.dark.ui_gradient_stops.is_empty());
    assert!(minimal_pal.light.ui_gradient_stops.is_empty());

    let mono_pal = AdaptivePalette {
        dark: sample_token_set("1122"),
        light: sample_token_set("eeff"),
        light_stops: vec!["#e5e7eb".to_string(); 6],
        is_monochrome: true,
    };
    let mono_val = serde_json::to_value(&mono_pal).expect("serialize mono AdaptivePalette");
    assert_eq!(mono_val.get("isMonochrome"), Some(&serde_json::json!(true)));
    let mono_back: AdaptivePalette = serde_json::from_value(mono_val).expect("roundtrip mono");
    assert!(mono_back.is_monochrome);
    assert_eq!(mono_back.dark.ui_gradient_stops.len(), 6);
    assert_eq!(mono_back.light.ui_gradient_stops.len(), 6);

    // 7. DaemonCapabilities includes weWorkshopSupported roundtrip
    for supported in [true, false] {
        let caps = DaemonCapabilities {
            platform: if supported { "windows" } else { "macos" }.to_string(),
            wallpaper_worker_available: true,
            we_workshop_supported: supported,
            we_live_capture_supported: supported,
            pure_rust_diff: true,
            subpanel_attach_supported: true,
            system_terminal_font: None,
            recommended_fonts: None,
        };
        let v = serde_json::to_value(&caps).expect("serialize DaemonCapabilities");
        assert_eq!(
            v.get("weWorkshopSupported").and_then(|x| x.as_bool()),
            Some(supported)
        );
        let back: DaemonCapabilities =
            serde_json::from_value(v).expect("roundtrip DaemonCapabilities");
        assert_eq!(back, caps);
    }
}

#[test]
fn aurora_edge_aurora_malformed_fallback_partial_default_and_patch_toggle() {
    // 1. Default & camelCase JSON wire format + generated TS binding check
    let def = AuroraRippleConfig::default();
    assert!(!def.edge_aurora, "AuroraRippleConfig::default().edge_aurora must be false");

    for flag in [true, false] {
        let ar = AuroraRippleConfig {
            edge_aurora: flag,
            ..AuroraRippleConfig::default()
        };
        let val = serde_json::to_value(&ar).expect("serialize AuroraRippleConfig");
        assert_eq!(val.get("edgeAurora").and_then(|v| v.as_bool()), Some(flag));
        assert!(
            val.get("edge_aurora").is_none(),
            "AuroraRippleConfig must serialize camelCase edgeAurora, not snake_case"
        );
        let decoded: AuroraRippleConfig =
            serde_json::from_value(val).expect("deserialize AuroraRippleConfig");
        assert_eq!(decoded.edge_aurora, flag);
    }

    let manifest_dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let ar_ts = std::fs::read_to_string(
        manifest_dir.join("../../packages/generated-types/src/AuroraRippleConfig.ts"),
    )
    .expect("read generated AuroraRippleConfig.ts");
    assert!(
        ar_ts.contains("edgeAurora: boolean"),
        "AuroraRippleConfig.ts must declare edgeAurora: boolean"
    );

    // 2. Partial JSON omitting edgeAurora defaults to false while preserving all sibling fields
    //    (and unknown snake_case `edge_aurora: true` is ignored rather than overriding default)
    for raw_partial in [
        serde_json::json!({
            "schemaVersion": 4,
            "theme": { "colorScheme": { "mode": "preset", "preset": "nebula" }, "motion": "reduced" },
            "wallpaper": {
                "source": { "kind": "aurora-ripple" },
                "readabilityVeil": 0.16,
                "maxFps": 45,
                "pauseOnBlur": false,
                "pauseOnStreaming": false,
                "auroraRipple": {
                    "frameRate": "60",
                    "auroraIntensity": 1.35,
                    "dotWaveIntensity": 0.45,
                    "matrixOpacity": 0.72,
                    "motionSpeed": 1.6,
                    "clickRipple": false,
                    "interactiveHover": false
                }
            }
        }),
        serde_json::json!({
            "schemaVersion": 4,
            "theme": { "colorScheme": { "mode": "preset", "preset": "nebula" }, "motion": "reduced" },
            "wallpaper": {
                "source": { "kind": "aurora-ripple" },
                "readabilityVeil": 0.16,
                "maxFps": 45,
                "pauseOnBlur": false,
                "pauseOnStreaming": false,
                "auroraRipple": {
                    "frameRate": "60",
                    "auroraIntensity": 1.35,
                    "dotWaveIntensity": 0.45,
                    "matrixOpacity": 0.72,
                    "motionSpeed": 1.6,
                    "edge_aurora": true,
                    "clickRipple": false,
                    "interactiveHover": false
                }
            }
        }),
    ] {
        let cfg = parse_config_json(&raw_partial.to_string());
        assert_config_invariants(&cfg);
        assert!(
            !cfg.wallpaper.aurora_ripple.edge_aurora,
            "omitting edgeAurora must default to false: {raw_partial}"
        );
        assert_eq!(cfg.wallpaper.aurora_ripple.frame_rate, AuroraFrameRate::Fps60);
        assert!((cfg.wallpaper.aurora_ripple.aurora_intensity - 1.35).abs() < 1e-6);
        assert!((cfg.wallpaper.aurora_ripple.dot_wave_intensity - 0.45).abs() < 1e-6);
        assert!((cfg.wallpaper.aurora_ripple.matrix_opacity - 0.72).abs() < 1e-6);
        assert!((cfg.wallpaper.aurora_ripple.motion_speed - 1.6).abs() < 1e-6);
        assert!(!cfg.wallpaper.aurora_ripple.click_ripple);
        assert!(!cfg.wallpaper.aurora_ripple.interactive_hover);
        assert!((cfg.wallpaper.readability_veil - 0.16).abs() < 1e-6);
        assert_eq!(cfg.wallpaper.max_fps, 45);
        assert!(!cfg.wallpaper.pause_on_blur);
        assert!(!cfg.wallpaper.pause_on_streaming);
        assert_eq!(cfg.theme.color_scheme.preset, ColorThemePreset::Nebula);
        assert_eq!(cfg.theme.motion, MotionTier::Reduced);
    }

    // 3. Malformed non-boolean edgeAurora values fall back cleanly during parse_config_json
    //    while preserving ALL valid sibling wallpaper fields and root sections
    let bad_edge_aurora_values = [
        serde_json::json!("yes"),
        serde_json::json!("true"),
        serde_json::json!("false"),
        serde_json::json!(""),
        serde_json::json!(1),
        serde_json::json!(0),
        serde_json::json!(-1),
        serde_json::json!(1.5),
        serde_json::json!(null),
        serde_json::json!({}),
        serde_json::json!([]),
        serde_json::json!({ "enabled": false }),
    ];

    for bad_val in &bad_edge_aurora_values {
        let raw_doc = serde_json::json!({
            "schemaVersion": 4,
            "theme": {
                "colorScheme": { "mode": "preset", "preset": "aurora" },
                "motion": "reduced",
                "smoothCaret": false,
                "streamingInkFade": false
            },
            "softGlass": {
                "masterIntensity": 1.92,
                "pureWhiteLight": true
            },
            "typography": {
                "preferVfCjk": false,
                "useLocalFonts": true,
                "monoFamily": "Cascadia Code"
            },
            "wallpaper": {
                "source": { "kind": "aurora-ripple" },
                "readabilityVeil": 0.21,
                "maxFps": 48,
                "pauseOnBlur": false,
                "pauseOnStreaming": false,
                "rememberedSources": {
                    "staticImagePath": "D:/Walls/alpine.avif"
                },
                "auroraRipple": {
                    "frameRate": "30",
                    "auroraIntensity": 1.4,
                    "dotWaveIntensity": 0.5,
                    "matrixOpacity": 0.65,
                    "motionSpeed": 1.5,
                    "edgeAurora": bad_val,
                    "clickRipple": false,
                    "interactiveHover": false
                }
            },
            "mascot": { "enabled": true, "variant": "kestrel" },
            "i18n": { "enabled": true, "locale": "zh-TW", "localizeSwarm": false },
            "telemetry": { "enabled": false },
            "workbench": { "chatMode": true }
        });

        let cfg = parse_config_json(&raw_doc.to_string());
        assert_config_invariants(&cfg);
        assert_eq!(
            cfg.wallpaper.aurora_ripple,
            AuroraRippleConfig::default(),
            "malformed edgeAurora={bad_val} must fall back cleanly to AuroraRippleConfig::default()"
        );
        assert!(!cfg.wallpaper.aurora_ripple.edge_aurora);
        // Valid sibling fields inside wallpaper & all other sections MUST survive intact
        assert_eq!(cfg.wallpaper.source, WallpaperSource::AuroraRipple);
        assert!((cfg.wallpaper.readability_veil - 0.21).abs() < 1e-6);
        assert_eq!(cfg.wallpaper.max_fps, 48);
        assert!(!cfg.wallpaper.pause_on_blur);
        assert!(!cfg.wallpaper.pause_on_streaming);
        assert_eq!(
            cfg.wallpaper.remembered_sources.static_image_path,
            "D:/Walls/alpine.avif"
        );
        assert_eq!(cfg.theme.color_scheme.preset, ColorThemePreset::Aurora);
        assert_eq!(cfg.theme.motion, MotionTier::Reduced);
        assert!(!cfg.theme.smooth_caret);
        assert!(!cfg.theme.streaming_ink_fade);
        assert!((cfg.soft_glass.master_intensity - 1.92).abs() < 1e-6);
        assert!(cfg.soft_glass.pure_white_light);
        assert_eq!(cfg.typography.mono_family, "Cascadia Code");
        assert!(!cfg.typography.prefer_vf_cjk);
        assert!(cfg.mascot.enabled);
        assert_eq!(cfg.mascot.variant, "kestrel");
        assert!(!cfg.telemetry.enabled);
        assert!(cfg.workbench.chat_mode);
    }

    // 4. apply_patch toggles edgeAurora: false <-> true preserving ALL sibling fields & sections
    let mut cfg = ApogeeConfig::default();
    cfg.theme.color_scheme = ColorSchemeConfig {
        mode: ColorThemeMode::Preset,
        preset: ColorThemePreset::Cobalt,
    };
    cfg.theme.motion = MotionTier::Reduced;
    cfg.soft_glass = SoftGlassConfig {
        master_intensity: 1.75,
        pure_white_light: true,
    };
    cfg.typography.mono_family = "JetBrains Mono".to_string();
    cfg.mascot.enabled = true;
    cfg.telemetry.enabled = false;
    cfg.workbench.chat_mode = true;
    cfg.wallpaper.source = WallpaperSource::AuroraRipple;
    cfg.wallpaper.readability_veil = 0.14;
    cfg.wallpaper.max_fps = 42;
    cfg.wallpaper.pause_on_blur = false;
    cfg.wallpaper.pause_on_streaming = false;
    cfg.wallpaper.remembered_sources.static_image_path = "C:/Walls/peak.png".to_string();
    cfg.wallpaper.aurora_ripple = AuroraRippleConfig {
        frame_rate: AuroraFrameRate::Fps60,
        aurora_intensity: 1.32,
        dot_wave_intensity: 0.48,
        matrix_opacity: 0.66,
        motion_speed: 1.45,
        edge_aurora: true,
        click_ripple: false,
        interactive_hover: false,
    };

    let baseline = cfg.clone();

    // Toggle true -> false via apply_patch
    let mut wp_off = cfg.wallpaper.clone();
    wp_off.aurora_ripple.edge_aurora = false;
    cfg.apply_patch(ApogeeConfigPatch {
        wallpaper: Some(wp_off),
        ..Default::default()
    });
    assert_config_invariants(&cfg);
    assert!(!cfg.wallpaper.aurora_ripple.edge_aurora);
    assert_eq!(cfg.wallpaper.aurora_ripple.frame_rate, baseline.wallpaper.aurora_ripple.frame_rate);
    assert_eq!(
        cfg.wallpaper.aurora_ripple.aurora_intensity,
        baseline.wallpaper.aurora_ripple.aurora_intensity
    );
    assert_eq!(
        cfg.wallpaper.aurora_ripple.dot_wave_intensity,
        baseline.wallpaper.aurora_ripple.dot_wave_intensity
    );
    assert_eq!(
        cfg.wallpaper.aurora_ripple.matrix_opacity,
        baseline.wallpaper.aurora_ripple.matrix_opacity
    );
    assert_eq!(
        cfg.wallpaper.aurora_ripple.motion_speed,
        baseline.wallpaper.aurora_ripple.motion_speed
    );
    assert_eq!(cfg.wallpaper.aurora_ripple.click_ripple, baseline.wallpaper.aurora_ripple.click_ripple);
    assert_eq!(
        cfg.wallpaper.aurora_ripple.interactive_hover,
        baseline.wallpaper.aurora_ripple.interactive_hover
    );
    assert_eq!(
        cfg.wallpaper.readability_veil,
        baseline.wallpaper.readability_veil
    );
    assert_eq!(cfg.wallpaper.max_fps, baseline.wallpaper.max_fps);
    assert_eq!(cfg.wallpaper.pause_on_blur, baseline.wallpaper.pause_on_blur);
    assert_eq!(cfg.wallpaper.pause_on_streaming, baseline.wallpaper.pause_on_streaming);
    assert_eq!(cfg.wallpaper.remembered_sources, baseline.wallpaper.remembered_sources);
    assert_eq!(cfg.theme, baseline.theme);
    assert_eq!(cfg.soft_glass, baseline.soft_glass);
    assert_eq!(cfg.typography, baseline.typography);
    assert_eq!(cfg.mascot, baseline.mascot);
    assert_eq!(cfg.telemetry, baseline.telemetry);
    assert_eq!(cfg.workbench, baseline.workbench);

    // Toggle false -> true via ClientMessage::PatchConfig wire deserialization
    let wire_on = serde_json::json!({
        "type": "patch_config",
        "patch": {
            "wallpaper": {
                "source": { "kind": "aurora-ripple" },
                "readabilityVeil": baseline.wallpaper.readability_veil,
                "maxFps": baseline.wallpaper.max_fps,
                "pauseOnBlur": baseline.wallpaper.pause_on_blur,
                "pauseOnStreaming": baseline.wallpaper.pause_on_streaming,
                "rememberedSources": baseline.wallpaper.remembered_sources,
                "auroraRipple": {
                    "frameRate": "60",
                    "auroraIntensity": baseline.wallpaper.aurora_ripple.aurora_intensity,
                    "dotWaveIntensity": baseline.wallpaper.aurora_ripple.dot_wave_intensity,
                    "matrixOpacity": baseline.wallpaper.aurora_ripple.matrix_opacity,
                    "motionSpeed": baseline.wallpaper.aurora_ripple.motion_speed,
                    "edgeAurora": true,
                    "clickRipple": false,
                    "interactiveHover": false
                }
            }
        }
    });
    let msg: ClientMessage =
        serde_json::from_value(wire_on).expect("deserialize PatchConfig with edgeAurora: true");
    match msg {
        ClientMessage::PatchConfig { patch } => cfg.apply_patch(patch),
        other => panic!("expected PatchConfig, got {other:?}"),
    }
    assert_config_invariants(&cfg);
    assert_eq!(cfg, baseline);
}

#[test]
fn aurora_dot_mode_permanently_removed_and_legacy_dot_mode_silently_ignored() {
    // 1. AuroraDotMode & dot_mode / dotMode MUST be permanently absent from Rust protocol,
    //    serialized defaults, and generated TypeScript bindings.
    let manifest_dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let lib_rs = std::fs::read_to_string(manifest_dir.join("src/lib.rs"))
        .expect("read crates/apogee-protocol/src/lib.rs");
    for forbidden in ["AuroraDotMode", "dot_mode", "dotMode"] {
        assert!(
            !lib_rs.contains(forbidden),
            "removed symbol '{forbidden}' must be permanently absent from crates/apogee-protocol/src/lib.rs"
        );
    }

    let gen_dir = manifest_dir.join("../../packages/generated-types/src");
    assert!(gen_dir.is_dir(), "generated-types/src must exist");
    assert!(
        !gen_dir.join("AuroraDotMode.ts").exists(),
        "stale generated binding AuroraDotMode.ts must not exist"
    );

    let ar_ts = std::fs::read_to_string(gen_dir.join("AuroraRippleConfig.ts"))
        .expect("read generated AuroraRippleConfig.ts");
    for forbidden in ["AuroraDotMode", "dotMode", "dot_mode"] {
        assert!(
            !ar_ts.contains(forbidden),
            "AuroraRippleConfig.ts must not reference removed '{forbidden}'"
        );
    }

    let index_ts =
        std::fs::read_to_string(gen_dir.join("index.ts")).expect("read generated index.ts");
    assert!(
        !index_ts.contains("AuroraDotMode"),
        "generated-types/src/index.ts must not re-export AuroraDotMode"
    );

    for entry in std::fs::read_dir(&gen_dir).expect("read generated-types/src") {
        let path = entry.expect("dir entry").path();
        if path.extension().and_then(|e| e.to_str()) == Some("ts") {
            let text = std::fs::read_to_string(&path).expect("read generated .ts");
            for forbidden in ["AuroraDotMode", "dotMode", "dot_mode"] {
                assert!(
                    !text.contains(forbidden),
                    "removed identifier '{forbidden}' leaked into {}",
                    path.display()
                );
            }
        }
    }

    let default_json =
        serde_json::to_string(&ApogeeConfig::default()).expect("serialize default ApogeeConfig");
    assert!(!default_json.contains("dotMode"));
    assert!(!default_json.contains("dot_mode"));

    // 2. Backward compatibility: persisted Schema v4 JSON carrying legacy or arbitrary `"dotMode"`
    //    (or `"dot_mode"`) MUST be silently ignored while preserving ALL custom non-default
    //    sibling fields in `auroraRipple`, `wallpaper`, and every root section.
    let legacy_dot_mode_values = [
        serde_json::json!("spindle"),
        serde_json::json!("perspective"),
        serde_json::json!("circle"),
        serde_json::json!("Spindle"),
        serde_json::json!("CIRCLE"),
        serde_json::json!("dots"),
        serde_json::json!(""),
        serde_json::json!(123),
        serde_json::json!(0),
        serde_json::json!(-1),
        serde_json::json!(null),
        serde_json::json!(true),
        serde_json::json!(false),
        serde_json::json!({}),
        serde_json::json!([]),
        serde_json::json!({ "nested": "spindle" }),
    ];

    let source_cases = [
        (
            serde_json::json!({ "kind": "aurora-ripple" }),
            WallpaperSource::AuroraRipple,
        ),
        (
            serde_json::json!({ "kind": "static-image", "path": "D:/Walls/peak.avif" }),
            WallpaperSource::StaticImage {
                path: "D:/Walls/peak.avif".to_string(),
            },
        ),
    ];

    for (raw_source, expected_source) in &source_cases {
        for legacy_val in &legacy_dot_mode_values {
            let raw_doc = serde_json::json!({
                "schemaVersion": 4,
                "theme": {
                    "colorScheme": { "mode": "preset", "preset": "aurora" },
                    "motion": "reduced",
                    "smoothCaret": false,
                    "streamingInkFade": false
                },
                "softGlass": {
                    "masterIntensity": 1.92,
                    "pureWhiteLight": true
                },
                "typography": {
                    "preferVfCjk": false,
                    "useLocalFonts": false,
                    "monoFamily": "Cascadia Code"
                },
                "wallpaper": {
                    "source": raw_source,
                    "readabilityVeil": 0.21,
                    "maxFps": 48,
                    "pauseOnBlur": false,
                    "pauseOnStreaming": false,
                    "rememberedSources": {
                        "staticImagePath": "D:/Walls/alpine.avif",
                        "videoLoopPath": "D:/Clips/loop.mp4"
                    },
                    "auroraRipple": {
                        "frameRate": "30",
                        "auroraIntensity": 1.4,
                        "dotWaveIntensity": 0.5,
                        "dotMode": legacy_val,
                        "dot_mode": "circle",
                        "matrixOpacity": 0.65,
                        "motionSpeed": 1.5,
                        "edgeAurora": false,
                        "clickRipple": false,
                        "interactiveHover": false
                    }
                },
                "mascot": { "enabled": true, "variant": "kestrel" },
                "i18n": { "enabled": false, "locale": "zh-TW", "localizeSwarm": false },
                "telemetry": { "enabled": false },
                "workbench": { "chatMode": true }
            });

            let cfg = parse_config_json(&raw_doc.to_string());
            assert_config_invariants(&cfg);

            // ALL custom auroraRipple sibling fields MUST survive intact (NOT reset to defaults!)
            assert_eq!(
                cfg.wallpaper.aurora_ripple,
                AuroraRippleConfig {
                    frame_rate: AuroraFrameRate::Fps30,
                    aurora_intensity: 1.4,
                    dot_wave_intensity: 0.5,
                    matrix_opacity: 0.65,
                    motion_speed: 1.5,
                    edge_aurora: false,
                    click_ripple: false,
                    interactive_hover: false,
                },
                "legacy dotMode={legacy_val} must be silently ignored while preserving auroraRipple siblings"
            );

            // Sibling wallpaper fields & all root sections MUST survive intact
            assert_eq!(&cfg.wallpaper.source, expected_source);
            assert!((cfg.wallpaper.readability_veil - 0.21).abs() < 1e-6);
            assert_eq!(cfg.wallpaper.max_fps, 48);
            assert!(!cfg.wallpaper.pause_on_blur);
            assert!(!cfg.wallpaper.pause_on_streaming);
            let expected_static_remembered = match expected_source {
                WallpaperSource::StaticImage { path } => path.as_str(),
                _ => "D:/Walls/alpine.avif",
            };
            assert_eq!(
                cfg.wallpaper.remembered_sources.static_image_path,
                expected_static_remembered
            );
            assert_eq!(
                cfg.wallpaper.remembered_sources.video_loop_path,
                "D:/Clips/loop.mp4"
            );
            assert_eq!(cfg.theme.color_scheme.preset, ColorThemePreset::Aurora);
            assert_eq!(cfg.theme.motion, MotionTier::Reduced);
            assert!(!cfg.theme.smooth_caret);
            assert!(!cfg.theme.streaming_ink_fade);
            assert!((cfg.soft_glass.master_intensity - 1.92).abs() < 1e-6);
            assert!(cfg.soft_glass.pure_white_light);
            assert_eq!(cfg.typography.mono_family, "Cascadia Code");
            assert!(!cfg.typography.prefer_vf_cjk);
            assert!(!cfg.typography.use_local_fonts);
            assert!(cfg.mascot.enabled);
            assert_eq!(cfg.mascot.variant, "kestrel");
            assert!(!cfg.telemetry.enabled);
            assert!(cfg.workbench.chat_mode);
        }
    }

    // 3. Direct AuroraRippleConfig & ClientMessage::PatchConfig with legacy `dotMode`
    //    also silently ignore it while applying all valid fields cleanly.
    for legacy_val in [
        serde_json::json!("spindle"),
        serde_json::json!("circle"),
        serde_json::json!(123),
        serde_json::json!(null),
    ] {
        let only_dot_mode: AuroraRippleConfig =
            serde_json::from_value(serde_json::json!({ "dotMode": legacy_val }))
                .expect("AuroraRippleConfig with only legacy dotMode must deserialize to default");
        assert_eq!(only_dot_mode, AuroraRippleConfig::default());

        let wire_msg = serde_json::json!({
            "type": "patch_config",
            "patch": {
                "wallpaper": {
                    "source": { "kind": "aurora-ripple" },
                    "auroraRipple": {
                        "frameRate": "60",
                        "auroraIntensity": 0.85,
                        "dotWaveIntensity": 0.72,
                        "dotMode": legacy_val,
                        "matrixOpacity": 0.55,
                        "motionSpeed": 1.35,
                        "edgeAurora": false,
                        "clickRipple": false,
                        "interactiveHover": true
                    }
                }
            }
        });
        let msg: ClientMessage = serde_json::from_value(wire_msg)
            .expect("PatchConfig carrying legacy dotMode must deserialize cleanly");
        let mut cfg = ApogeeConfig::default();
        match msg {
            ClientMessage::PatchConfig { patch } => cfg.apply_patch(patch),
            other => panic!("expected PatchConfig, got {other:?}"),
        }
        assert_config_invariants(&cfg);
        assert_eq!(
            cfg.wallpaper.aurora_ripple,
            AuroraRippleConfig {
                frame_rate: AuroraFrameRate::Fps60,
                aurora_intensity: 0.85,
                dot_wave_intensity: 0.72,
                matrix_opacity: 0.55,
                motion_speed: 1.35,
                edge_aurora: false,
                click_ripple: false,
                interactive_hover: true,
            }
        );
    }
}

#[test]
fn protocol_v4_calibrated_defaults_and_isolated_nan_bounds_sanitization() {
    // 1. Exact calibrated defaults contract
    let sg = SoftGlassConfig::default();
    assert!((sg.master_intensity - 1.65).abs() < 1e-6);
    assert!(!sg.pure_white_light);

    let ar = AuroraRippleConfig::default();
    assert_eq!(ar.frame_rate, AuroraFrameRate::Native);
    assert!((ar.aurora_intensity - 0.30).abs() < 1e-6);
    assert!((ar.dot_wave_intensity - 0.35).abs() < 1e-6);
    assert!((ar.matrix_opacity - 0.40).abs() < 1e-6);
    assert!((ar.motion_speed - 1.0).abs() < 1e-6);
    assert!(!ar.edge_aurora);
    assert!(ar.click_ripple);
    assert!(ar.interactive_hover);

    let wp_def = WallpaperConfig::default();
    assert!(!wp_def.pause_on_blur);
    assert!(!wp_def.pause_on_streaming);

    // 2. Single-field NaN recovery MUST recover ONLY the poisoned field to its exact calibrated
    //    default while leaving all valid non-default sibling floats untouched.
    let custom_ar = AuroraRippleConfig {
        frame_rate: AuroraFrameRate::Fps60,
        aurora_intensity: 1.15,
        dot_wave_intensity: 0.85,
        matrix_opacity: 0.75,
        motion_speed: 1.65,
        edge_aurora: false,
        click_ripple: false,
        interactive_hover: false,
    };

    // auroraIntensity = NaN -> 0.30
    {
        let mut cfg = ApogeeConfig::default();
        cfg.soft_glass.master_intensity = 2.4;
        cfg.wallpaper.aurora_ripple = AuroraRippleConfig {
            aurora_intensity: f32::NAN,
            ..custom_ar.clone()
        };
        cfg.sanitize();
        assert_config_invariants(&cfg);
        assert!((cfg.wallpaper.aurora_ripple.aurora_intensity - 0.30).abs() < 1e-6);
        assert!((cfg.wallpaper.aurora_ripple.dot_wave_intensity - 0.85).abs() < 1e-6);
        assert!((cfg.wallpaper.aurora_ripple.matrix_opacity - 0.75).abs() < 1e-6);
        assert!((cfg.wallpaper.aurora_ripple.motion_speed - 1.65).abs() < 1e-6);
        assert!((cfg.soft_glass.master_intensity - 2.4).abs() < 1e-6);
    }

    // dotWaveIntensity = NaN -> 0.35
    {
        let mut cfg = ApogeeConfig::default();
        cfg.soft_glass.master_intensity = 2.4;
        cfg.wallpaper.aurora_ripple = AuroraRippleConfig {
            dot_wave_intensity: f32::NAN,
            ..custom_ar.clone()
        };
        cfg.sanitize();
        assert_config_invariants(&cfg);
        assert!((cfg.wallpaper.aurora_ripple.aurora_intensity - 1.15).abs() < 1e-6);
        assert!((cfg.wallpaper.aurora_ripple.dot_wave_intensity - 0.35).abs() < 1e-6);
        assert!((cfg.wallpaper.aurora_ripple.matrix_opacity - 0.75).abs() < 1e-6);
        assert!((cfg.wallpaper.aurora_ripple.motion_speed - 1.65).abs() < 1e-6);
        assert!((cfg.soft_glass.master_intensity - 2.4).abs() < 1e-6);
    }

    // matrixOpacity = NaN -> 0.40
    {
        let mut cfg = ApogeeConfig::default();
        cfg.soft_glass.master_intensity = 2.4;
        cfg.wallpaper.aurora_ripple = AuroraRippleConfig {
            matrix_opacity: f32::NAN,
            ..custom_ar.clone()
        };
        cfg.sanitize();
        assert_config_invariants(&cfg);
        assert!((cfg.wallpaper.aurora_ripple.aurora_intensity - 1.15).abs() < 1e-6);
        assert!((cfg.wallpaper.aurora_ripple.dot_wave_intensity - 0.85).abs() < 1e-6);
        assert!((cfg.wallpaper.aurora_ripple.matrix_opacity - 0.40).abs() < 1e-6);
        assert!((cfg.wallpaper.aurora_ripple.motion_speed - 1.65).abs() < 1e-6);
        assert!((cfg.soft_glass.master_intensity - 2.4).abs() < 1e-6);
    }

    // motionSpeed = NaN -> 1.0
    {
        let mut cfg = ApogeeConfig::default();
        cfg.soft_glass.master_intensity = 2.4;
        cfg.wallpaper.aurora_ripple = AuroraRippleConfig {
            motion_speed: f32::NAN,
            ..custom_ar.clone()
        };
        cfg.sanitize();
        assert_config_invariants(&cfg);
        assert!((cfg.wallpaper.aurora_ripple.aurora_intensity - 1.15).abs() < 1e-6);
        assert!((cfg.wallpaper.aurora_ripple.dot_wave_intensity - 0.85).abs() < 1e-6);
        assert!((cfg.wallpaper.aurora_ripple.matrix_opacity - 0.75).abs() < 1e-6);
        assert!((cfg.wallpaper.aurora_ripple.motion_speed - 1.0).abs() < 1e-6);
        assert!((cfg.soft_glass.master_intensity - 2.4).abs() < 1e-6);
    }

    // softGlass.masterIntensity = NaN -> 1.65
    {
        let mut cfg = ApogeeConfig::default();
        cfg.soft_glass.master_intensity = f32::NAN;
        cfg.soft_glass.pure_white_light = true;
        cfg.wallpaper.aurora_ripple = custom_ar.clone();
        cfg.sanitize();
        assert_config_invariants(&cfg);
        assert!((cfg.soft_glass.master_intensity - 1.65).abs() < 1e-6);
        assert!(cfg.soft_glass.pure_white_light);
        assert_eq!(cfg.wallpaper.aurora_ripple, custom_ar);
    }
}

#[test]
fn host_i18n_permanently_removed_and_legacy_i18n_payloads_silently_ignored() {
    use apogee_protocol::PluginId;

    // 1. I18nConfig, PluginId::HostI18n, localize_swarm, sanitize_i18n_locale, and "host-i18n"
    //    MUST be permanently absent from apogee-protocol/src/lib.rs, serialized defaults,
    //    and generated TypeScript bindings.
    let manifest_dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let lib_rs = std::fs::read_to_string(manifest_dir.join("src/lib.rs"))
        .expect("read crates/apogee-protocol/src/lib.rs");
    for forbidden in [
        "I18nConfig",
        "HostI18n",
        "localize_swarm",
        "sanitize_i18n_locale",
        "host-i18n",
    ] {
        assert!(
            !lib_rs.contains(forbidden),
            "removed host-i18n identifier '{forbidden}' must be permanently absent from crates/apogee-protocol/src/lib.rs"
        );
    }

    // Serialized default ApogeeConfig & ApogeeConfigPatch must contain zero i18n keys.
    let default_val =
        serde_json::to_value(&ApogeeConfig::default()).expect("serialize default ApogeeConfig");
    let default_obj = default_val
        .as_object()
        .expect("ApogeeConfig must serialize as JSON object");
    assert!(
        !default_obj.contains_key("i18n"),
        "default ApogeeConfig JSON must not contain removed 'i18n' key"
    );
    let default_json = serde_json::to_string(&default_val).expect("stringify default ApogeeConfig");
    for forbidden in ["I18nConfig", "HostI18n", "host-i18n", "localizeSwarm", "\"i18n\""] {
        assert!(
            !default_json.contains(forbidden),
            "default ApogeeConfig JSON must not contain '{forbidden}'"
        );
    }

    let patch_json = serde_json::to_string(&ApogeeConfigPatch::default())
        .expect("serialize default ApogeeConfigPatch");
    assert!(!patch_json.contains("i18n"));

    // Generated TypeScript bindings must purge I18nConfig.ts and omit all host-i18n symbols.
    let gen_dir = manifest_dir.join("../../packages/generated-types/src");
    assert!(gen_dir.is_dir(), "generated-types/src must exist");
    assert!(
        !gen_dir.join("I18nConfig.ts").exists(),
        "stale generated binding I18nConfig.ts must not exist"
    );

    let plugin_id_ts = std::fs::read_to_string(gen_dir.join("PluginId.ts"))
        .expect("read generated PluginId.ts");
    assert!(
        !plugin_id_ts.contains("host-i18n"),
        "PluginId.ts must not contain \"host-i18n\""
    );

    for entry in std::fs::read_dir(&gen_dir).expect("read generated-types/src") {
        let path = entry.expect("dir entry").path();
        if path.extension().and_then(|e| e.to_str()) == Some("ts") {
            let text = std::fs::read_to_string(&path).expect("read generated .ts");
            for forbidden in [
                "I18nConfig",
                "HostI18n",
                "host-i18n",
                "localizeSwarm",
                "localize_swarm",
                "sanitize_i18n_locale",
            ] {
                assert!(
                    !text.contains(forbidden),
                    "removed host-i18n identifier '{forbidden}' leaked into {}",
                    path.display()
                );
            }
        }
    }

    // 2. Deserializing "host-i18n" (and case/punctuation variants) as PluginId MUST fail cleanly.
    for bad_plugin_id in [
        "\"host-i18n\"",
        "\"HostI18n\"",
        "\"host_i18n\"",
        "\"HOST-I18N\"",
        "\" host-i18n\"",
        "\"host-i18n \"",
        "\"i18n\"",
    ] {
        let res = serde_json::from_str::<PluginId>(bad_plugin_id);
        assert!(
            res.is_err(),
            "deserializing removed PluginId {bad_plugin_id} must return Err, got {res:?}"
        );
    }

    // All remaining valid PluginId variants roundtrip cleanly and never serialize as "host-i18n".
    for valid_wire in [
        "\"theme-optics\"",
        "\"console\"",
        "\"telemetry-hud\"",
        "\"effort-slider\"",
        "\"workbench\"",
        "\"omni-viewer\"",
        "\"chat-mode\"",
        "\"wallpaper\"",
        "\"mascot\"",
    ] {
        let decoded: PluginId = serde_json::from_str(valid_wire)
            .unwrap_or_else(|e| panic!("expected valid PluginId {valid_wire}: {e}"));
        let reencoded = serde_json::to_string(&decoded).expect("re-encode PluginId");
        assert_eq!(reencoded, valid_wire);
        assert_ne!(reencoded, "\"host-i18n\"");
    }

    // 3. parse_config_json MUST silently ignore legacy, malformed, deeply nested, and adversarial
    //    "i18n" JSON payloads while preserving every non-default sibling section and schemaVersion == 4.
    let mut deeply_nested = serde_json::json!({ "locale": "../../../etc/passwd", "enabled": true });
    for depth in 0..24 {
        deeply_nested = serde_json::json!({ format!("level_{depth}"): deeply_nested });
    }

    let adversarial_i18n_payloads = [
        serde_json::json!({ "enabled": true, "locale": "zh-CN", "localizeSwarm": true }),
        serde_json::json!({ "enabled": false, "locale": "auto", "localizeSwarm": false }),
        serde_json::json!({ "enabled": true, "locale": "../../../etc/passwd", "localizeSwarm": true }),
        serde_json::json!({ "enabled": true, "locale": "..\\..\\Windows\\System32\\cmd.exe" }),
        serde_json::json!({ "enabled": "yes", "locale": "en\u{0000}\r\n<script>alert(1)</script>", "localizeSwarm": 999 }),
        serde_json::json!({ "locale": "a".repeat(4096) }),
        serde_json::json!(42),
        serde_json::json!(-3.14),
        serde_json::json!("zh-TW"),
        serde_json::json!(""),
        serde_json::json!(["zh-CN", true, null, { "locale": "ja" }]),
        serde_json::json!(null),
        serde_json::json!(true),
        serde_json::json!(false),
        deeply_nested.clone(),
    ];

    for payload in &adversarial_i18n_payloads {
        let raw_doc = serde_json::json!({
            "schemaVersion": 4,
            "theme": {
                "colorScheme": { "mode": "follow-background", "preset": "nebula" },
                "motion": "reduced",
                "smoothCaret": false,
                "streamingInkFade": false
            },
            "softGlass": {
                "masterIntensity": 2.15,
                "pureWhiteLight": true
            },
            "typography": {
                "preferVfCjk": false,
                "useLocalFonts": true,
                "monoFamily": "JetBrains Mono",
                "terminalFontFamily": "Maple Mono NF CN"
            },
            "wallpaper": {
                "source": { "kind": "static-image", "path": "D:/Walls/aurora.png" },
                "readabilityVeil": 0.40,
                "glassVeilRelief": 0.15,
                "pixelated": true,
                "maxFps": 45,
                "pauseOnBlur": true,
                "pauseOnStreaming": true
            },
            "mascot": {
                "enabled": true,
                "variant": "kestrel",
                "stackable": false,
                "pauseOnStreaming": false
            },
            "telemetry": {
                "enabled": false,
                "showHomeDashboard": false,
                "showQuotaBar": false
            },
            "workbench": {
                "effortSlider": false,
                "inlineDiff": false,
                "omniViewer": false,
                "chatMode": true,
                "codeFolding": false,
                "railOutline": false,
                "contextMenuBtw": false,
                "composerDraftGuard": false,
                "projectPartitions": true
            },
            "i18n": payload
        });

        let cfg = parse_config_json(&raw_doc.to_string());
        assert_config_invariants(&cfg);
        assert_eq!(cfg.schema_version, CURRENT_SCHEMA_VERSION);
        assert_eq!(cfg.schema_version, 4);

        // Every sibling section MUST remain completely intact
        assert_eq!(cfg.theme.color_scheme.mode, ColorThemeMode::FollowBackground);
        assert_eq!(cfg.theme.color_scheme.preset, ColorThemePreset::Nebula);
        assert_eq!(cfg.theme.motion, MotionTier::Reduced);
        assert!(!cfg.theme.smooth_caret);
        assert!(!cfg.theme.streaming_ink_fade);

        assert!((cfg.soft_glass.master_intensity - 2.15).abs() < 1e-6);
        assert!(cfg.soft_glass.pure_white_light);

        assert!(!cfg.typography.prefer_vf_cjk);
        assert!(cfg.typography.use_local_fonts);
        assert_eq!(cfg.typography.mono_family, "JetBrains Mono");
        assert_eq!(
            cfg.typography.terminal_font_family.as_deref(),
            Some("Maple Mono NF CN")
        );

        assert_eq!(
            cfg.wallpaper.source,
            WallpaperSource::StaticImage {
                path: "D:/Walls/aurora.png".to_string()
            }
        );
        assert!((cfg.wallpaper.readability_veil - 0.40).abs() < 1e-6);
        assert!((cfg.wallpaper.glass_veil_relief - 0.15).abs() < 1e-6);
        assert!(cfg.wallpaper.pixelated);
        assert_eq!(cfg.wallpaper.max_fps, 45);
        assert!(cfg.wallpaper.pause_on_blur);
        assert!(cfg.wallpaper.pause_on_streaming);

        assert!(cfg.mascot.enabled);
        assert_eq!(cfg.mascot.variant, "kestrel");
        assert!(!cfg.mascot.stackable);
        assert!(!cfg.mascot.pause_on_streaming);

        assert!(!cfg.telemetry.enabled);
        assert!(!cfg.telemetry.show_home_dashboard);
        assert!(!cfg.telemetry.show_quota_bar);

        assert!(!cfg.workbench.effort_slider);
        assert!(cfg.workbench.chat_mode);
        assert!(cfg.workbench.project_partitions);

        // 4. ClientMessage::PatchConfig carrying legacy/adversarial "i18n" (both standalone and
        //    alongside real sibling patches) MUST deserialize cleanly and apply without corrupting
        //    any sibling fields or schemaVersion.
        let standalone_patch_wire = serde_json::json!({
            "type": "patch_config",
            "patch": {
                "i18n": payload
            }
        });
        let standalone_msg: ClientMessage = serde_json::from_value(standalone_patch_wire)
            .unwrap_or_else(|e| panic!("PatchConfig with only i18n={payload} must succeed: {e}"));
        let mut patched_only_i18n = cfg.clone();
        match standalone_msg {
            ClientMessage::PatchConfig { patch } => patched_only_i18n.apply_patch(patch),
            other => panic!("expected PatchConfig, got {other:?}"),
        }
        assert_eq!(patched_only_i18n, cfg);
        assert_eq!(patched_only_i18n.schema_version, 4);

        let mixed_patch_wire = serde_json::json!({
            "type": "patch_config",
            "patch": {
                "i18n": payload,
                "softGlass": {
                    "masterIntensity": 1.25,
                    "pureWhiteLight": false
                },
                "theme": {
                    "colorScheme": { "mode": "preset", "preset": "cobalt" },
                    "motion": "precision",
                    "smoothCaret": true,
                    "streamingInkFade": true
                }
            }
        });
        let mixed_msg: ClientMessage = serde_json::from_value(mixed_patch_wire)
            .unwrap_or_else(|e| panic!("PatchConfig with i18n={payload} + siblings must succeed: {e}"));
        let mut patched_mixed = cfg.clone();
        match mixed_msg {
            ClientMessage::PatchConfig { patch } => patched_mixed.apply_patch(patch),
            other => panic!("expected PatchConfig, got {other:?}"),
        }
        assert_config_invariants(&patched_mixed);
        assert_eq!(patched_mixed.schema_version, 4);
        assert!((patched_mixed.soft_glass.master_intensity - 1.25).abs() < 1e-6);
        assert!(!patched_mixed.soft_glass.pure_white_light);
        assert_eq!(patched_mixed.theme.color_scheme.preset, ColorThemePreset::Cobalt);
        // Untouched siblings MUST survive intact
        assert_eq!(patched_mixed.typography, cfg.typography);
        assert_eq!(patched_mixed.wallpaper, cfg.wallpaper);
        assert_eq!(patched_mixed.mascot, cfg.mascot);
        assert_eq!(patched_mixed.telemetry, cfg.telemetry);
        assert_eq!(patched_mixed.workbench, cfg.workbench);
    }
}
