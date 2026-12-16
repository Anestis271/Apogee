use apogee_protocol::{
    ActivityState, AdaptivePalette, ApogeeConfig, ApogeeConfigPatch, BlurStrategy,
    CURRENT_SCHEMA_VERSION, DualZoneMaterialConfig, GlassStrategy, I18nConfig, MascotConfig,
    MotionTier, PaletteId, PaletteTokenSet, ServerMessage, StageSource, TelemetryConfig,
    ThemeConfig, TypographyConfig, WallpaperConfig, WallpaperSource, WorkbenchConfig,
    migrate_config_json,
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
        accent_soft: format!("rgba(91, 140, 255, 0.16)"),
        hairline: format!("rgba(255, 255, 255, 0.08)"),
        hairline_strong: format!("rgba(255, 255, 255, 0.16)"),
        gradient_start: format!("#{seed}08"),
        gradient_end: format!("#{seed}09"),
    }
}

fn assert_config_invariants(cfg: &ApogeeConfig) {
    assert!(
        cfg.schema_version >= CURRENT_SCHEMA_VERSION,
        "schema_version must be >= {CURRENT_SCHEMA_VERSION}, got {}",
        cfg.schema_version
    );
    assert!(
        cfg.theme.canvas_scrim_opacity.is_finite()
            && (0.0..=1.0).contains(&cfg.theme.canvas_scrim_opacity),
        "canvas_scrim_opacity out of [0, 1]: {}",
        cfg.theme.canvas_scrim_opacity
    );
    assert!(
        cfg.material.well_opacity.is_finite()
            && (0.0..=1.0).contains(&cfg.material.well_opacity),
        "well_opacity out of [0, 1]: {}",
        cfg.material.well_opacity
    );
    assert!(
        cfg.material.well_blur_px <= 48,
        "well_blur_px > 48: {}",
        cfg.material.well_blur_px
    );
    assert!(
        cfg.material.shell_opacity.is_finite()
            && (0.0..=1.0).contains(&cfg.material.shell_opacity),
        "shell_opacity out of [0, 1]: {}",
        cfg.material.shell_opacity
    );
    assert!(
        cfg.material.shell_blur_px <= 48,
        "shell_blur_px > 48: {}",
        cfg.material.shell_blur_px
    );
    assert!(
        cfg.material.surface_opacity.is_finite()
            && (0.0..=1.0).contains(&cfg.material.surface_opacity),
        "surface_opacity out of [0, 1]: {}",
        cfg.material.surface_opacity
    );
    assert!(
        cfg.material.surface_blur_px <= 48,
        "surface_blur_px > 48: {}",
        cfg.material.surface_blur_px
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
        cfg.wallpaper.opacity.is_finite() && (0.0..=1.0).contains(&cfg.wallpaper.opacity),
        "wallpaper.opacity out of [0, 1]: {}",
        cfg.wallpaper.opacity
    );
    assert!(
        cfg.wallpaper.blur_px <= 48,
        "wallpaper.blur_px > 48: {}",
        cfg.wallpaper.blur_px
    );
    assert!(
        (1..=60).contains(&cfg.wallpaper.max_fps),
        "wallpaper.max_fps out of [1, 60]: {}",
        cfg.wallpaper.max_fps
    );
}

#[test]
fn migrate_v1_full_config_preserves_all_sections_and_maps_legacy_material_fields() {
    let v1_json = r#"{
        "schemaVersion": 1,
        "theme": {
            "palette": "alabaster-light",
            "followHostScheme": false,
            "motion": "reduced",
            "horizonAura": false,
            "smoothCaret": false,
            "streamingInkFade": false,
            "canvasScrimOpacity": 0.63
        },
        "wallpaper": {
            "enabled": true,
            "source": { "kind": "video-loop", "path": "C:/Media/bg.mp4" },
            "sidebarGlass": "flat",
            "opacity": 0.91,
            "blurPx": 34,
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

    let cfg = migrate_config_json(v1_json);
    assert_config_invariants(&cfg);

    assert_eq!(cfg.schema_version, CURRENT_SCHEMA_VERSION);
    assert_eq!(cfg.theme.palette, PaletteId::AlabasterLight);
    assert!(!cfg.theme.follow_host_scheme);
    assert_eq!(cfg.theme.motion, MotionTier::Reduced);
    assert!(!cfg.theme.horizon_aura);
    assert!(!cfg.theme.smooth_caret);
    assert!(!cfg.theme.streaming_ink_fade);
    assert!((cfg.theme.canvas_scrim_opacity - 0.63).abs() < 1e-6);

    // Migrated dual-zone material fields
    assert!((cfg.material.well_opacity - 0.63).abs() < 1e-6);
    assert_eq!(cfg.material.shell_blur_px, 34);
    assert_eq!(cfg.material.blur_strategy, BlurStrategy::Flat);
    // Unmapped v2 material fields receive calibrated defaults
    let def_mat = DualZoneMaterialConfig::default();
    assert_eq!(cfg.material.well_blur_px, def_mat.well_blur_px);
    assert_eq!(cfg.material.shell_opacity, def_mat.shell_opacity);

    // Preserved wallpaper fields
    assert!(cfg.wallpaper.enabled);
    assert_eq!(
        cfg.wallpaper.source,
        WallpaperSource::VideoLoop {
            path: "C:/Media/bg.mp4".to_string()
        }
    );
    assert_eq!(cfg.wallpaper.sidebar_glass, GlassStrategy::Flat);
    assert!((cfg.wallpaper.opacity - 0.91).abs() < 1e-6);
    assert_eq!(cfg.wallpaper.blur_px, 34);
    assert_eq!(cfg.wallpaper.max_fps, 45);
    assert!(!cfg.wallpaper.pause_on_blur);
    assert!(!cfg.wallpaper.pause_on_streaming);

    // Preserved mascot, i18n, telemetry, workbench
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
        cfg.i18n,
        I18nConfig {
            enabled: true,
            locale: "ja-JP".to_string(),
            localize_swarm: false,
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
    assert_eq!(cfg.typography, TypographyConfig::default());
}

#[test]
fn migrate_v1_maps_all_legacy_sidebar_glass_variants_and_unversioned_configs() {
    let cases = [
        ("prebaked", BlurStrategy::GpuDownsampledBlur),
        ("native-backdrop", BlurStrategy::DecoupledBackdrop),
        ("flat", BlurStrategy::Flat),
    ];

    for (raw_glass, expected_strategy) in cases {
        // Omit schemaVersion entirely to test unversioned legacy configs
        let raw = format!(
            r#"{{
                "theme": {{ "canvasScrimOpacity": 0.55 }},
                "wallpaper": {{ "sidebarGlass": "{raw_glass}", "blurPx": 18 }}
            }}"#
        );
        let cfg = migrate_config_json(&raw);
        assert_config_invariants(&cfg);
        assert_eq!(cfg.schema_version, CURRENT_SCHEMA_VERSION);
        assert_eq!(cfg.material.blur_strategy, expected_strategy);
        assert_eq!(cfg.material.shell_blur_px, 18);
        assert!((cfg.material.well_opacity - 0.55).abs() < 1e-6);
    }
}

#[test]
fn migrate_v1_does_not_overwrite_explicit_material_keys() {
    let mixed = r#"{
        "schemaVersion": 1,
        "theme": { "canvasScrimOpacity": 0.11 },
        "wallpaper": { "blurPx": 44, "sidebarGlass": "native-backdrop" },
        "material": {
            "wellOpacity": 0.92,
            "shellBlurPx": 6,
            "blurStrategy": "flat"
        }
    }"#;

    let cfg = migrate_config_json(mixed);
    assert_config_invariants(&cfg);
    assert_eq!(cfg.schema_version, CURRENT_SCHEMA_VERSION);
    assert!((cfg.material.well_opacity - 0.92).abs() < 1e-6);
    assert_eq!(cfg.material.shell_blur_px, 6);
    assert_eq!(cfg.material.blur_strategy, BlurStrategy::Flat);
}

#[test]
fn migrate_v1_partial_material_only_backfills_missing_keys() {
    let partial = r#"{
        "schemaVersion": 1,
        "theme": { "canvasScrimOpacity": 0.40 },
        "wallpaper": { "blurPx": 30, "sidebarGlass": "native-backdrop" },
        "material": {
            "wellOpacity": 0.77
        }
    }"#;

    let cfg = migrate_config_json(partial);
    assert_config_invariants(&cfg);
    assert!((cfg.material.well_opacity - 0.77).abs() < 1e-6);
    assert_eq!(cfg.material.shell_blur_px, 30);
    assert_eq!(cfg.material.blur_strategy, BlurStrategy::DecoupledBackdrop);
}

#[test]
fn migrate_v2_config_is_never_overwritten_by_legacy_fields() {
    let v2_with_legacy = r#"{
        "schemaVersion": 2,
        "theme": {
            "palette": "auto",
            "canvasScrimOpacity": 0.12
        },
        "material": {
            "wellOpacity": 0.95,
            "wellBlurPx": 4,
            "shellOpacity": 0.64,
            "shellBlurPx": 12,
            "blurStrategy": "gpu-downsampled-blur"
        },
        "wallpaper": {
            "blurPx": 48,
            "sidebarGlass": "flat"
        }
    }"#;

    let cfg = migrate_config_json(v2_with_legacy);
    assert_config_invariants(&cfg);
    assert_eq!(cfg.schema_version, 2);
    assert_eq!(cfg.theme.palette, PaletteId::Auto);
    assert!((cfg.material.well_opacity - 0.95).abs() < 1e-6);
    assert_eq!(cfg.material.well_blur_px, 4);
    assert!((cfg.material.shell_opacity - 0.64).abs() < 1e-6);
    assert_eq!(cfg.material.shell_blur_px, 12);
    assert!((cfg.material.surface_opacity - 0.72).abs() < 1e-6);
    assert_eq!(cfg.material.surface_blur_px, 12);
    assert_eq!(cfg.material.blur_strategy, BlurStrategy::GpuDownsampledBlur);

    // Even when `material` is completely omitted in a v2 config, legacy fields MUST NOT hijack defaults
    let v2_omitted_material = r#"{
        "schemaVersion": 2,
        "theme": { "canvasScrimOpacity": 0.10 },
        "wallpaper": { "blurPx": 46, "sidebarGlass": "flat" }
    }"#;
    let cfg2 = migrate_config_json(v2_omitted_material);
    assert_config_invariants(&cfg2);
    assert_eq!(cfg2.schema_version, 2);
    assert_eq!(cfg2.material, DualZoneMaterialConfig::default());
}

#[test]
fn migrate_corrupt_empty_and_non_object_json_falls_back_to_default() {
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
        "{\"schemaVersion\": 1",
        "{invalid json}",
        "NaN",
        "Infinity",
    ];

    let expected = ApogeeConfig::default();
    for raw in malformed_inputs {
        let cfg = migrate_config_json(raw);
        assert_config_invariants(&cfg);
        assert_eq!(cfg, expected, "unexpected result for malformed input: {raw:?}");
    }
}

#[test]
fn migrate_partial_json_and_corrupt_sibling_sections_preserve_valid_sections() {
    let partial_corrupt = r#"{
        "schemaVersion": 1,
        "theme": {
            "palette": "nonexistent-palette-v99",
            "canvasScrimOpacity": 0.67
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

    let cfg = migrate_config_json(partial_corrupt);
    assert_config_invariants(&cfg);
    assert_eq!(cfg.schema_version, CURRENT_SCHEMA_VERSION);
    // Corrupt theme fell back to defaults, but canvasScrimOpacity was still salvaged into material
    assert_eq!(cfg.theme, ThemeConfig::default());
    assert!((cfg.material.well_opacity - 0.67).abs() < 1e-6);
    // Corrupt wallpaper/mascot fell back to defaults
    assert_eq!(cfg.wallpaper, WallpaperConfig::default());
    assert_eq!(cfg.mascot, MascotConfig::default());
    // Valid sibling sections survived intact
    assert!(!cfg.typography.prefer_vf_cjk);
    assert!(!cfg.typography.use_local_fonts);
    assert_eq!(cfg.typography.mono_family, "JetBrains Mono");
    assert!(cfg.i18n.enabled);
    assert_eq!(cfg.i18n.locale, "zh-TW");
    assert!(cfg.workbench.chat_mode);
    // Missing fields inside valid partial section got defaults
    assert!(cfg.workbench.effort_slider);
}

#[test]
fn migrate_adversarial_numbers_and_blank_mono_family_are_clamped_and_sanitized() {
    let adversarial = r#"{
        "schemaVersion": 2,
        "theme": {
            "canvasScrimOpacity": -999.0
        },
        "material": {
            "wellOpacity": 999.0,
            "wellBlurPx": 999,
            "shellOpacity": -999.0,
            "shellBlurPx": -42
        },
        "typography": {
            "monoFamily": "   \t\n  "
        },
        "wallpaper": {
            "enabled": true,
            "opacity": 1e308,
            "blurPx": 999.7,
            "maxFps": 0
        }
    }"#;

    let cfg = migrate_config_json(adversarial);
    assert_config_invariants(&cfg);
    assert_eq!(cfg.theme.canvas_scrim_opacity, 0.0);
    assert_eq!(cfg.material.well_opacity, 1.0);
    assert_eq!(cfg.material.well_blur_px, 48);
    assert_eq!(cfg.material.shell_opacity, 0.0);
    assert_eq!(cfg.material.shell_blur_px, 0);
    assert_eq!(cfg.typography.mono_family, "Maple Mono");
    assert_eq!(cfg.wallpaper.opacity, 1.0);
    assert_eq!(cfg.wallpaper.blur_px, 48);
    assert_eq!(cfg.wallpaper.max_fps, 1);

    let max_fps_overflow = r#"{
        "schemaVersion": 2,
        "material": {
            "wellOpacity": -1e308,
            "shellOpacity": 1e308,
            "wellBlurPx": 49,
            "shellBlurPx": 1000000
        },
        "wallpaper": {
            "opacity": -999.0,
            "blurPx": 49,
            "maxFps": 999
        }
    }"#;
    let cfg2 = migrate_config_json(max_fps_overflow);
    assert_config_invariants(&cfg2);
    assert_eq!(cfg2.material.well_opacity, 0.0);
    assert_eq!(cfg2.material.shell_opacity, 1.0);
    assert_eq!(cfg2.material.well_blur_px, 48);
    assert_eq!(cfg2.material.shell_blur_px, 48);
    assert_eq!(cfg2.wallpaper.opacity, 0.0);
    assert_eq!(cfg2.wallpaper.blur_px, 48);
    assert_eq!(cfg2.wallpaper.max_fps, 60);
}

#[test]
fn migrate_v1_preserves_explicit_zero_legacy_values() {
    let raw = r#"{
        "schemaVersion": 1,
        "theme": { "canvasScrimOpacity": 0.0 },
        "wallpaper": { "blurPx": 0 }
    }"#;
    let cfg = migrate_config_json(raw);
    assert_config_invariants(&cfg);
    assert_eq!(cfg.schema_version, CURRENT_SCHEMA_VERSION);
    assert_eq!(cfg.material.well_opacity, 0.0);
    assert_eq!(cfg.material.shell_blur_px, 0);
}

#[test]
fn migrate_v1_clamps_out_of_range_legacy_blur_and_scrim() {
    let raw = r#"{
        "schemaVersion": 1,
        "theme": { "canvasScrimOpacity": 999.0 },
        "wallpaper": { "blurPx": 500, "maxFps": 999 }
    }"#;
    let cfg = migrate_config_json(raw);
    assert_config_invariants(&cfg);
    assert_eq!(cfg.material.well_opacity, 1.0);
    assert_eq!(cfg.material.shell_blur_px, 48);
    assert_eq!(cfg.wallpaper.blur_px, 48);
    assert_eq!(cfg.wallpaper.max_fps, 60);
}

#[test]
fn migrate_ignores_unknown_extra_fields_at_root_and_nested_sections() {
    let raw = r#"{
        "schemaVersion": 2,
        "unknownRootField": { "nested": [1, 2, 3] },
        "thirdPartyAiKey": "should-be-ignored",
        "theme": {
            "palette": "porcelain-cool",
            "futureThemeFlag": true
        },
        "material": {
            "wellOpacity": 0.75,
            "futureMaterialSlider": 123
        },
        "typography": {
            "monoFamily": "Cascadia Code",
            "futureFontFallback": "Comic Sans"
        },
        "wallpaper": {
            "enabled": true,
            "source": { "kind": "onboarding-ambient-glow" },
            "futureWallpaperOpt": "abc"
        },
        "mascot": { "enabled": true, "extraMascot": 1 },
        "i18n": { "enabled": true, "extraI18n": "x" },
        "telemetry": { "enabled": false, "extraTelemetry": [] },
        "workbench": { "chatMode": true, "extraWorkbench": {} }
    }"#;

    let cfg = migrate_config_json(raw);
    assert_config_invariants(&cfg);
    assert_eq!(cfg.theme.palette, PaletteId::PorcelainCool);
    assert!((cfg.material.well_opacity - 0.75).abs() < 1e-6);
    assert_eq!(cfg.typography.mono_family, "Cascadia Code");
    assert_eq!(cfg.wallpaper.source, WallpaperSource::OnboardingAmbientGlow);
    assert!(cfg.mascot.enabled);
    assert!(cfg.i18n.enabled);
    assert!(!cfg.telemetry.enabled);
    assert!(cfg.workbench.chat_mode);
}

#[test]
fn apply_patch_sanitizes_nan_infinity_and_extreme_bounds() {
    let mut cfg = ApogeeConfig::default();

    cfg.apply_patch(ApogeeConfigPatch {
        theme: Some(ThemeConfig {
            canvas_scrim_opacity: f32::NAN,
            ..ThemeConfig::default()
        }),
        material: Some(DualZoneMaterialConfig {
            well_opacity: f32::NAN,
            well_blur_px: u8::MAX,
            shell_opacity: f32::INFINITY,
            shell_blur_px: 49,
            surface_opacity: f32::NAN,
            surface_blur_px: 99,
            blur_strategy: BlurStrategy::Flat,
        }),
        typography: Some(TypographyConfig {
            prefer_vf_cjk: false,
            use_local_fonts: false,
            mono_family: "   ".to_string(),
        }),
        wallpaper: Some(WallpaperConfig {
            enabled: true,
            opacity: f32::NEG_INFINITY,
            blur_px: u8::MAX,
            max_fps: 0,
            ..WallpaperConfig::default()
        }),
        ..Default::default()
    });

    assert_config_invariants(&cfg);
    assert_eq!(
        cfg.theme.canvas_scrim_opacity,
        ThemeConfig::default().canvas_scrim_opacity
    );
    assert_eq!(
        cfg.material.well_opacity,
        DualZoneMaterialConfig::default().well_opacity
    );
    assert_eq!(cfg.material.well_blur_px, 48);
    assert_eq!(cfg.material.shell_opacity, 1.0);
    assert_eq!(cfg.material.shell_blur_px, 48);
    assert_eq!(
        cfg.material.surface_opacity,
        DualZoneMaterialConfig::default().surface_opacity
    );
    assert_eq!(cfg.material.surface_blur_px, 48);
    assert_eq!(cfg.typography.mono_family, "Maple Mono");
    assert_eq!(cfg.wallpaper.opacity, 0.0);
    assert_eq!(cfg.wallpaper.blur_px, 48);
    assert_eq!(cfg.wallpaper.max_fps, 1);

    // Second patch with opposite extremes & trimmed mono_family
    cfg.apply_patch(ApogeeConfigPatch {
        theme: Some(ThemeConfig {
            canvas_scrim_opacity: f32::NEG_INFINITY,
            ..ThemeConfig::default()
        }),
        material: Some(DualZoneMaterialConfig {
            well_opacity: -999.0,
            well_blur_px: 0,
            shell_opacity: f32::NAN,
            shell_blur_px: 48,
            surface_opacity: -5.0,
            surface_blur_px: 0,
            blur_strategy: BlurStrategy::DecoupledBackdrop,
        }),
        typography: Some(TypographyConfig {
            prefer_vf_cjk: true,
            use_local_fonts: true,
            mono_family: "  Maple Mono NF CN  ".to_string(),
        }),
        wallpaper: Some(WallpaperConfig {
            opacity: f32::NAN,
            blur_px: 0,
            max_fps: u8::MAX,
            ..WallpaperConfig::default()
        }),
        ..Default::default()
    });

    assert_config_invariants(&cfg);
    assert_eq!(cfg.theme.canvas_scrim_opacity, 0.0);
    assert_eq!(cfg.material.well_opacity, 0.0);
    assert_eq!(cfg.material.well_blur_px, 0);
    assert_eq!(
        cfg.material.shell_opacity,
        DualZoneMaterialConfig::default().shell_opacity
    );
    assert_eq!(cfg.material.shell_blur_px, 48);
    assert_eq!(cfg.material.surface_opacity, 0.0);
    assert_eq!(cfg.material.surface_blur_px, 0);
    assert_eq!(cfg.typography.mono_family, "Maple Mono NF CN");
    assert_eq!(cfg.wallpaper.opacity, WallpaperConfig::default().opacity);
    assert_eq!(cfg.wallpaper.blur_px, 0);
    assert_eq!(cfg.wallpaper.max_fps, 60);
}

#[test]
fn apply_patch_empty_preserves_untouched_sections() {
    let mut cfg = ApogeeConfig::default();
    cfg.theme.palette = PaletteId::GraphiteWarm;
    cfg.material.well_opacity = 0.5;
    cfg.typography.mono_family = "Cascadia Code".to_string();
    cfg.wallpaper.max_fps = 24;

    cfg.apply_patch(ApogeeConfigPatch::default());
    assert_eq!(cfg.theme.palette, PaletteId::GraphiteWarm);
    assert!((cfg.material.well_opacity - 0.5).abs() < 1e-6);
    assert_eq!(cfg.typography.mono_family, "Cascadia Code");
    assert_eq!(cfg.wallpaper.max_fps, 24);
}

#[test]
fn serde_roundtrips_for_m1_enums_unions_and_adaptive_palette_message() {
    // BlurStrategy
    for (variant, expected_json) in [
        (BlurStrategy::GpuDownsampledBlur, "\"gpu-downsampled-blur\""),
        (BlurStrategy::DecoupledBackdrop, "\"decoupled-backdrop\""),
        (BlurStrategy::Flat, "\"flat\""),
    ] {
        let json = serde_json::to_string(&variant).expect("serialize BlurStrategy");
        assert_eq!(json, expected_json);
        let decoded: BlurStrategy = serde_json::from_str(&json).expect("deserialize BlurStrategy");
        assert_eq!(decoded, variant);
    }

    // PaletteId::Auto + built-ins
    for (variant, expected_json) in [
        (PaletteId::ZenithDark, "\"zenith-dark\""),
        (PaletteId::GraphiteWarm, "\"graphite-warm\""),
        (PaletteId::AlabasterLight, "\"alabaster-light\""),
        (PaletteId::PorcelainCool, "\"porcelain-cool\""),
        (PaletteId::Auto, "\"auto\""),
    ] {
        let json = serde_json::to_string(&variant).expect("serialize PaletteId");
        assert_eq!(json, expected_json);
        let decoded: PaletteId = serde_json::from_str(&json).expect("deserialize PaletteId");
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
        (
            WallpaperSource::OnboardingAmbientGlow,
            "onboarding-ambient-glow",
        ),
        (WallpaperSource::CharacterSeaRipple, "character-sea-ripple"),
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

    // AdaptivePalette + ServerMessage::AdaptivePaletteUpdated
    let palette = AdaptivePalette {
        dark: sample_token_set("1a2b"),
        light: sample_token_set("e4f5"),
    };
    let pal_json = serde_json::to_value(&palette).expect("serialize AdaptivePalette");
    assert!(pal_json.get("dark").and_then(|d| d.get("zoneA")).is_some());
    assert!(pal_json.get("light").and_then(|l| l.get("onAccent")).is_some());
    let pal_decoded: AdaptivePalette =
        serde_json::from_value(pal_json).expect("deserialize AdaptivePalette");
    assert_eq!(pal_decoded, palette);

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

    // ActivityState::Idle must NOT suspend ambient by default (spec §4)
    assert!(!ActivityState::Idle.should_suspend_ambient());
}

#[test]
fn surface_opacity_and_blur_defaults_and_v2_backward_compat() {
    let def_mat = DualZoneMaterialConfig::default();
    assert!((def_mat.surface_opacity - 0.72).abs() < 1e-6);
    assert_eq!(def_mat.surface_blur_px, 12);

    // Direct deserialization of partial DualZoneMaterialConfig omitting surfaceOpacity & surfaceBlurPx
    let partial_mat: DualZoneMaterialConfig =
        serde_json::from_str(r#"{"wellOpacity": 0.5, "shellBlurPx": 16}"#)
            .expect("partial DualZoneMaterialConfig should deserialize with defaults");
    assert!((partial_mat.well_opacity - 0.5).abs() < 1e-6);
    assert_eq!(partial_mat.shell_blur_px, 16);
    assert!((partial_mat.surface_opacity - 0.72).abs() < 1e-6);
    assert_eq!(partial_mat.surface_blur_px, 12);

    // Existing schemaVersion: 2 JSON omitting surfaceOpacity only
    let v2_only_blur = r#"{
        "schemaVersion": 2,
        "material": {
            "wellOpacity": 0.80,
            "wellBlurPx": 6,
            "shellOpacity": 0.70,
            "shellBlurPx": 18,
            "surfaceBlurPx": 20,
            "blurStrategy": "decoupled-backdrop"
        }
    }"#;
    let cfg_only_blur = migrate_config_json(v2_only_blur);
    assert_config_invariants(&cfg_only_blur);
    assert!((cfg_only_blur.material.surface_opacity - 0.72).abs() < 1e-6);
    assert_eq!(cfg_only_blur.material.surface_blur_px, 20);
    assert_eq!(
        cfg_only_blur.material.blur_strategy,
        BlurStrategy::DecoupledBackdrop
    );

    // Existing schemaVersion: 2 JSON omitting surfaceBlurPx only
    let v2_only_opacity = r#"{
        "schemaVersion": 2,
        "material": {
            "wellOpacity": 0.80,
            "wellBlurPx": 6,
            "shellOpacity": 0.70,
            "shellBlurPx": 18,
            "surfaceOpacity": 0.45,
            "blurStrategy": "flat"
        }
    }"#;
    let cfg_only_opacity = migrate_config_json(v2_only_opacity);
    assert_config_invariants(&cfg_only_opacity);
    assert!((cfg_only_opacity.material.surface_opacity - 0.45).abs() < 1e-6);
    assert_eq!(cfg_only_opacity.material.surface_blur_px, 12);
    assert_eq!(cfg_only_opacity.material.blur_strategy, BlurStrategy::Flat);

    // schemaVersion: 1 JSON omitting material receives Zone C defaults cleanly
    let v1_json = r#"{
        "schemaVersion": 1,
        "theme": { "canvasScrimOpacity": 0.50 },
        "wallpaper": { "blurPx": 22 }
    }"#;
    let cfg_v1 = migrate_config_json(v1_json);
    assert_config_invariants(&cfg_v1);
    assert!((cfg_v1.material.surface_opacity - 0.72).abs() < 1e-6);
    assert_eq!(cfg_v1.material.surface_blur_px, 12);
}

#[test]
fn sanitize_and_migrate_adversarial_surface_material_bounds() {
    // Direct ApogeeConfig::sanitize() on NaN, +Inf, -Inf, negative, > 1.0, and > 48
    let mut cfg = ApogeeConfig::default();
    cfg.material.surface_opacity = f32::NAN;
    cfg.material.surface_blur_px = 255;
    cfg.sanitize();
    assert_config_invariants(&cfg);
    assert!((cfg.material.surface_opacity - 0.72).abs() < 1e-6);
    assert_eq!(cfg.material.surface_blur_px, 48);

    cfg.material.surface_opacity = f32::INFINITY;
    cfg.material.surface_blur_px = 49;
    cfg.sanitize();
    assert_config_invariants(&cfg);
    assert_eq!(cfg.material.surface_opacity, 1.0);
    assert_eq!(cfg.material.surface_blur_px, 48);

    cfg.material.surface_opacity = f32::NEG_INFINITY;
    cfg.material.surface_blur_px = 0;
    cfg.sanitize();
    assert_config_invariants(&cfg);
    assert_eq!(cfg.material.surface_opacity, 0.0);
    assert_eq!(cfg.material.surface_blur_px, 0);

    cfg.material.surface_opacity = -0.001;
    cfg.sanitize();
    assert_eq!(cfg.material.surface_opacity, 0.0);

    cfg.material.surface_opacity = 1.001;
    cfg.sanitize();
    assert_eq!(cfg.material.surface_opacity, 1.0);

    // JSON migration with extreme / negative / float / overflow surfaceOpacity & surfaceBlurPx
    let cases = [
        (r#"{"schemaVersion":2,"material":{"wellOpacity":0.5,"surfaceOpacity":-99.5,"surfaceBlurPx":255}}"#, 0.0_f32, 48_u8),
        (r#"{"schemaVersion":2,"material":{"wellOpacity":0.5,"surfaceOpacity":99.5,"surfaceBlurPx":100000}}"#, 1.0_f32, 48_u8),
        (r#"{"schemaVersion":2,"material":{"wellOpacity":0.5,"surfaceOpacity":-1e308,"surfaceBlurPx":-15}}"#, 0.0_f32, 0_u8),
        (r#"{"schemaVersion":2,"material":{"wellOpacity":0.5,"surfaceOpacity":1e308,"surfaceBlurPx":48.7}}"#, 1.0_f32, 48_u8),
        (r#"{"schemaVersion":2,"material":{"wellOpacity":0.5,"surfaceOpacity":0.0,"surfaceBlurPx":1e30}}"#, 0.0_f32, 48_u8),
    ];

    for (raw, expected_opacity, expected_blur) in cases {
        let migrated = migrate_config_json(raw);
        assert_config_invariants(&migrated);
        assert!((migrated.material.well_opacity - 0.5).abs() < 1e-6);
        assert!(
            (migrated.material.surface_opacity - expected_opacity).abs() < 1e-6,
            "unexpected surface_opacity for {raw}: got {}",
            migrated.material.surface_opacity
        );
        assert_eq!(
            migrated.material.surface_blur_px, expected_blur,
            "unexpected surface_blur_px for {raw}"
        );
    }
}
