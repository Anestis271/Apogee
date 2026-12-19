use apogee_protocol::{
    ActivityState, AdaptivePalette, ApogeeConfig, ApogeeConfigPatch, AuroraFrameRate,
    AuroraPalettePreset, AuroraRippleConfig, CURRENT_SCHEMA_VERSION, ClientMessage, I18nConfig,
    LightGradientPreset, MascotConfig, MotionTier, PaletteId, PaletteTokenSet, ServerMessage,
    SoftGlassConfig, StageSource, TelemetryConfig, ThemeConfig, TypographyConfig, WallpaperConfig,
    WallpaperSource, WallpaperStatus, WorkbenchConfig, migrate_config_json,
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
        cfg.wallpaper.opacity.is_finite() && (0.0..=1.0).contains(&cfg.wallpaper.opacity),
        "wallpaper.opacity out of [0, 1]: {}",
        cfg.wallpaper.opacity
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
fn migrate_v1_full_config_upgrades_to_v3_and_ignores_legacy_frosted_fields() {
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
    assert!(!cfg.theme.smooth_caret);
    assert!(!cfg.theme.streaming_ink_fade);

    // Removed frosted fields do not affect v3 SoftGlass defaults
    assert_eq!(cfg.soft_glass, SoftGlassConfig::default());
    assert!((cfg.soft_glass.master_intensity - 1.08).abs() < 1e-6);
    assert_eq!(
        cfg.soft_glass.light_palette,
        LightGradientPreset::PrismSectoral
    );

    // Preserved wallpaper fields
    assert!(cfg.wallpaper.enabled);
    assert_eq!(
        cfg.wallpaper.source,
        WallpaperSource::VideoLoop {
            path: "C:/Media/bg.mp4".to_string()
        }
    );
    assert!((cfg.wallpaper.opacity - 0.91).abs() < 1e-6);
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
fn migrate_v2_and_unversioned_configs_upgrade_to_v3_and_drop_material() {
    let v2_with_material = r#"{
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
            "surfaceOpacity": 0.72,
            "surfaceBlurPx": 12,
            "blurStrategy": "gpu-downsampled-blur"
        },
        "typography": {
            "preferVfCjk": false,
            "useLocalFonts": true,
            "monoFamily": "Cascadia Code"
        },
        "wallpaper": {
            "enabled": true,
            "blurPx": 48,
            "sidebarGlass": "flat",
            "maxFps": 24
        }
    }"#;

    let cfg = migrate_config_json(v2_with_material);
    assert_config_invariants(&cfg);
    assert_eq!(cfg.schema_version, 3);
    assert_eq!(cfg.theme.palette, PaletteId::Auto);
    assert_eq!(cfg.soft_glass, SoftGlassConfig::default());
    assert!(!cfg.typography.prefer_vf_cjk);
    assert_eq!(cfg.typography.mono_family, "Cascadia Code");
    assert!(cfg.wallpaper.enabled);
    assert_eq!(cfg.wallpaper.max_fps, 24);

    // Unversioned config also upgrades cleanly to schemaVersion 3
    let unversioned = r#"{
        "theme": { "palette": "graphite-warm", "canvasScrimOpacity": 0.55 },
        "material": { "wellOpacity": 0.5 },
        "wallpaper": { "sidebarGlass": "prebaked", "blurPx": 18, "opacity": 0.85 }
    }"#;
    let cfg2 = migrate_config_json(unversioned);
    assert_config_invariants(&cfg2);
    assert_eq!(cfg2.schema_version, 3);
    assert_eq!(cfg2.theme.palette, PaletteId::GraphiteWarm);
    assert_eq!(cfg2.soft_glass, SoftGlassConfig::default());
    assert!((cfg2.wallpaper.opacity - 0.85).abs() < 1e-6);
}

#[test]
fn migrate_v3_soft_glass_config_preserved_and_partial_defaults_applied() {
    let partial_palette = r#"{
        "schemaVersion": 3,
        "softGlass": {
            "lightPalette": "auto-stage"
        }
    }"#;
    let cfg = migrate_config_json(partial_palette);
    assert_config_invariants(&cfg);
    assert_eq!(cfg.schema_version, 3);
    assert!((cfg.soft_glass.master_intensity - 1.08).abs() < 1e-6);
    assert_eq!(cfg.soft_glass.light_palette, LightGradientPreset::AutoStage);

    let partial_intensity = r#"{
        "schemaVersion": 3,
        "softGlass": {
            "masterIntensity": 2.25
        }
    }"#;
    let cfg2 = migrate_config_json(partial_intensity);
    assert_config_invariants(&cfg2);
    assert!((cfg2.soft_glass.master_intensity - 2.25).abs() < 1e-6);
    assert_eq!(
        cfg2.soft_glass.light_palette,
        LightGradientPreset::PrismSectoral
    );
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
        assert_eq!(
            cfg, expected,
            "unexpected result for malformed input: {raw:?}"
        );
    }
}

#[test]
fn migrate_partial_json_and_corrupt_sibling_sections_preserve_valid_sections() {
    let partial_corrupt = r#"{
        "schemaVersion": 2,
        "theme": {
            "palette": "nonexistent-palette-v99"
        },
        "softGlass": {
            "lightPalette": "invalid-preset"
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
    assert_eq!(cfg.theme, ThemeConfig::default());
    assert_eq!(cfg.soft_glass, SoftGlassConfig::default());
    assert_eq!(cfg.wallpaper, WallpaperConfig::default());
    assert_eq!(cfg.mascot, MascotConfig::default());

    // Valid sibling sections survived intact
    assert!(!cfg.typography.prefer_vf_cjk);
    assert!(!cfg.typography.use_local_fonts);
    assert_eq!(cfg.typography.mono_family, "JetBrains Mono");
    assert!(cfg.i18n.enabled);
    assert_eq!(cfg.i18n.locale, "zh-TW");
    assert!(cfg.workbench.chat_mode);
    assert!(cfg.workbench.effort_slider);
}

#[test]
fn migrate_adversarial_numbers_and_blank_mono_family_are_clamped_and_sanitized() {
    let adversarial = r#"{
        "schemaVersion": 3,
        "softGlass": {
            "masterIntensity": 999.0,
            "lightPalette": "aurora-sectoral"
        },
        "typography": {
            "monoFamily": "   \t\n  "
        },
        "wallpaper": {
            "enabled": true,
            "opacity": 1e308,
            "maxFps": 0
        }
    }"#;

    let cfg = migrate_config_json(adversarial);
    assert_config_invariants(&cfg);
    assert_eq!(cfg.soft_glass.master_intensity, 3.0);
    assert_eq!(
        cfg.soft_glass.light_palette,
        LightGradientPreset::AuroraSectoral
    );
    assert_eq!(cfg.typography.mono_family, "Maple Mono");
    assert_eq!(cfg.wallpaper.opacity, 1.0);
    assert_eq!(cfg.wallpaper.max_fps, 1);

    let extremes = r#"{
        "schemaVersion": 3,
        "softGlass": {
            "masterIntensity": -1e308
        },
        "wallpaper": {
            "opacity": -999.0,
            "maxFps": 999
        }
    }"#;
    let cfg2 = migrate_config_json(extremes);
    assert_config_invariants(&cfg2);
    assert_eq!(cfg2.soft_glass.master_intensity, 0.0);
    assert_eq!(cfg2.wallpaper.opacity, 0.0);
    assert_eq!(cfg2.wallpaper.max_fps, 60);
}

#[test]
fn migrate_ignores_unknown_extra_fields_at_root_and_nested_sections() {
    let raw = r#"{
        "schemaVersion": 3,
        "unknownRootField": { "nested": [1, 2, 3] },
        "thirdPartyAiKey": "should-be-ignored",
        "material": { "wellOpacity": 0.75 },
        "theme": {
            "palette": "porcelain-cool",
            "futureThemeFlag": true
        },
        "softGlass": {
            "masterIntensity": 1.75,
            "lightPalette": "warm-gold-solid",
            "futureOpticsKnob": 42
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
    assert!((cfg.soft_glass.master_intensity - 1.75).abs() < 1e-6);
    assert_eq!(
        cfg.soft_glass.light_palette,
        LightGradientPreset::WarmGoldSolid
    );
    assert_eq!(cfg.typography.mono_family, "Cascadia Code");
    assert_eq!(cfg.wallpaper.source, WallpaperSource::AuroraRipple);
    assert!(cfg.mascot.enabled);
    assert!(cfg.i18n.enabled);
    assert!(!cfg.telemetry.enabled);
    assert!(cfg.workbench.chat_mode);
}

#[test]
fn apply_patch_sanitizes_nan_infinity_and_extreme_bounds() {
    let mut cfg = ApogeeConfig::default();

    cfg.apply_patch(ApogeeConfigPatch {
        soft_glass: Some(SoftGlassConfig {
            master_intensity: f32::NAN,
            light_palette: LightGradientPreset::PureWhiteSoftLight,
        }),
        typography: Some(TypographyConfig {
            prefer_vf_cjk: false,
            use_local_fonts: false,
            mono_family: "   ".to_string(),
        }),
        wallpaper: Some(WallpaperConfig {
            enabled: true,
            opacity: f32::NEG_INFINITY,
            max_fps: 0,
            ..WallpaperConfig::default()
        }),
        ..Default::default()
    });

    assert_config_invariants(&cfg);
    assert!((cfg.soft_glass.master_intensity - 1.08).abs() < 1e-6);
    assert_eq!(
        cfg.soft_glass.light_palette,
        LightGradientPreset::PureWhiteSoftLight
    );
    assert_eq!(cfg.typography.mono_family, "Maple Mono");
    assert_eq!(cfg.wallpaper.opacity, 0.0);
    assert_eq!(cfg.wallpaper.max_fps, 1);

    cfg.apply_patch(ApogeeConfigPatch {
        soft_glass: Some(SoftGlassConfig {
            master_intensity: f32::INFINITY,
            light_palette: LightGradientPreset::IceCyanSolid,
        }),
        typography: Some(TypographyConfig {
            prefer_vf_cjk: true,
            use_local_fonts: true,
            mono_family: "  Maple Mono NF CN  ".to_string(),
        }),
        wallpaper: Some(WallpaperConfig {
            opacity: f32::NAN,
            max_fps: u8::MAX,
            ..WallpaperConfig::default()
        }),
        ..Default::default()
    });

    assert_config_invariants(&cfg);
    assert_eq!(cfg.soft_glass.master_intensity, 3.0);
    assert_eq!(
        cfg.soft_glass.light_palette,
        LightGradientPreset::IceCyanSolid
    );
    assert_eq!(cfg.typography.mono_family, "Maple Mono NF CN");
    assert_eq!(cfg.wallpaper.opacity, WallpaperConfig::default().opacity);
    assert_eq!(cfg.wallpaper.max_fps, 60);

    cfg.apply_patch(ApogeeConfigPatch {
        soft_glass: Some(SoftGlassConfig {
            master_intensity: f32::NEG_INFINITY,
            light_palette: LightGradientPreset::PrismSectoral,
        }),
        ..Default::default()
    });
    assert_config_invariants(&cfg);
    assert_eq!(cfg.soft_glass.master_intensity, 0.0);
}

#[test]
fn apply_patch_empty_preserves_untouched_sections() {
    let mut cfg = ApogeeConfig::default();
    cfg.theme.palette = PaletteId::GraphiteWarm;
    cfg.soft_glass.master_intensity = 1.65;
    cfg.soft_glass.light_palette = LightGradientPreset::AutoStage;
    cfg.typography.mono_family = "Cascadia Code".to_string();
    cfg.wallpaper.max_fps = 24;

    cfg.apply_patch(ApogeeConfigPatch::default());
    assert_eq!(cfg.theme.palette, PaletteId::GraphiteWarm);
    assert!((cfg.soft_glass.master_intensity - 1.65).abs() < 1e-6);
    assert_eq!(cfg.soft_glass.light_palette, LightGradientPreset::AutoStage);
    assert_eq!(cfg.typography.mono_family, "Cascadia Code");
    assert_eq!(cfg.wallpaper.max_fps, 24);
}

#[test]
fn serde_roundtrips_for_v3_enums_unions_and_adaptive_palette_message() {
    // LightGradientPreset
    for (variant, expected_json) in [
        (LightGradientPreset::PrismSectoral, "\"prism-sectoral\""),
        (LightGradientPreset::AuroraSectoral, "\"aurora-sectoral\""),
        (LightGradientPreset::WarmGoldSolid, "\"warm-gold-solid\""),
        (LightGradientPreset::IceCyanSolid, "\"ice-cyan-solid\""),
        (
            LightGradientPreset::PureWhiteSoftLight,
            "\"pure-white-soft-light\"",
        ),
        (LightGradientPreset::AutoStage, "\"auto-stage\""),
    ] {
        let json = serde_json::to_string(&variant).expect("serialize LightGradientPreset");
        assert_eq!(json, expected_json);
        let decoded: LightGradientPreset =
            serde_json::from_str(&json).expect("deserialize LightGradientPreset");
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

    // AdaptivePalette with lightStops + ServerMessage::AdaptivePaletteUpdated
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
    };
    let pal_json = serde_json::to_value(&palette).expect("serialize AdaptivePalette");
    assert!(pal_json.get("dark").and_then(|d| d.get("zoneA")).is_some());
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
        (f32::NAN, 1.08_f32),
        (f32::INFINITY, 3.0),
        (f32::NEG_INFINITY, 0.0),
        (-1e-6, 0.0),
        (-999.0, 0.0),
        (0.0, 0.0),
        (1.08, 1.08),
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
        (r#"{"schemaVersion": 0, "theme": {"palette": "graphite-warm"}}"#, 3, PaletteId::GraphiteWarm),
        (r#"{"schemaVersion": -5, "theme": {"palette": "alabaster-light"}}"#, 3, PaletteId::AlabasterLight),
        (r#"{"schemaVersion": "3", "theme": {"palette": "porcelain-cool"}}"#, 3, PaletteId::PorcelainCool),
        (r#"{"schemaVersion": 18446744073709551615, "theme": {"palette": "auto"}}"#, 3, PaletteId::Auto),
    ];
    for (raw, expected_ver, expected_palette) in weird_cases {
        let cfg = migrate_config_json(raw);
        assert_eq!(cfg.schema_version, expected_ver);
        assert_eq!(cfg.theme.palette, expected_palette);
        assert_config_invariants(&cfg);
    }

    // 3. Malformed softGlass field type preserves valid sibling sections
    let bad_soft_glass = r#"{
        "schemaVersion": 3,
        "softGlass": { "masterIntensity": "not-a-number", "lightPalette": 123 },
        "theme": { "palette": "graphite-warm", "smoothCaret": false, "horizonAura": false },
        "wallpaper": { "enabled": true, "maxFps": 240.6 }
    }"#;
    let cfg = migrate_config_json(bad_soft_glass);
    assert_config_invariants(&cfg);
    assert_eq!(cfg.soft_glass, SoftGlassConfig::default());
    assert_eq!(cfg.theme.palette, PaletteId::GraphiteWarm);
    assert!(!cfg.theme.smooth_caret);
    assert!(cfg.wallpaper.enabled);
    assert_eq!(cfg.wallpaper.max_fps, 60);
}

#[test]
fn horizon_aura_permanently_removed_from_protocol_json_and_generated_types() {
    let manifest_dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let lib_rs = std::fs::read_to_string(manifest_dir.join("src/lib.rs"))
        .expect("read crates/apogee-protocol/src/lib.rs");
    for forbidden in ["horizon_aura", "horizonAura"] {
        assert!(
            !lib_rs.contains(forbidden),
            "removed identifier '{forbidden}' must be absent from apogee-protocol/src/lib.rs"
        );
    }

    let custom_theme = ThemeConfig {
        palette: PaletteId::GraphiteWarm,
        follow_host_scheme: false,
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
                "followHostScheme",
                "motion",
                "palette",
                "smoothCaret",
                "streamingInkFade",
            ],
            "ThemeConfig JSON keys must match exact v3 contract without horizonAura"
        );
        let raw = serde_json::to_string(&theme).expect("serialize ThemeConfig string");
        assert!(!raw.contains("horizonAura"));
        assert!(!raw.contains("horizon_aura"));
    }

    let mut custom_cfg = ApogeeConfig::default();
    custom_cfg.theme = custom_theme;
    for cfg in [ApogeeConfig::default(), custom_cfg] {
        let raw = serde_json::to_string(&cfg).expect("serialize ApogeeConfig string");
        assert!(!raw.contains("horizonAura"));
        assert!(!raw.contains("horizon_aura"));
    }

    let gen_dir = manifest_dir.join("../../packages/generated-types/src");
    assert!(
        gen_dir.is_dir(),
        "generated-types/src directory must exist (run export_bindings first)"
    );
    let mut ts_file_count = 0usize;
    for entry in std::fs::read_dir(&gen_dir).expect("read generated-types/src") {
        let path = entry.expect("dir entry").path();
        if path.extension().and_then(|e| e.to_str()) == Some("ts") {
            ts_file_count += 1;
            let text = std::fs::read_to_string(&path).expect("read generated .ts");
            for forbidden in ["horizonAura", "horizon_aura"] {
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
fn migrate_legacy_v1_v2_v3_with_arbitrary_horizon_aura_preserves_valid_theme_fields() {
    let schema_versions: [Option<u32>; 4] = [None, Some(1), Some(2), Some(3)];
    let adversarial_values = [
        serde_json::json!(true),
        serde_json::json!(false),
        serde_json::json!("malformed"),
        serde_json::json!(123),
        serde_json::json!(null),
        serde_json::json!({}),
        serde_json::json!({ "nested": [1, "bad"] }),
        serde_json::json!([true, 42]),
    ];

    for version in schema_versions {
        for raw_horizon in &adversarial_values {
            let mut root = serde_json::json!({
                "theme": {
                    "palette": "graphite-warm",
                    "followHostScheme": false,
                    "motion": "reduced",
                    "smoothCaret": false,
                    "streamingInkFade": false,
                    "horizonAura": raw_horizon,
                    "horizon_aura": raw_horizon,
                },
                "softGlass": {
                    "masterIntensity": 1.6,
                    "lightPalette": "aurora-sectoral"
                }
            });
            if let Some(v) = version {
                root["schemaVersion"] = serde_json::json!(v);
            }

            let raw_str = serde_json::to_string(&root).expect("serialize legacy fixture");
            let cfg = migrate_config_json(&raw_str);
            assert_config_invariants(&cfg);
            assert_eq!(cfg.schema_version, CURRENT_SCHEMA_VERSION);
            assert_eq!(
                cfg.theme,
                ThemeConfig {
                    palette: PaletteId::GraphiteWarm,
                    follow_host_scheme: false,
                    motion: MotionTier::Reduced,
                    smooth_caret: false,
                    streaming_ink_fade: false,
                },
                "migration failed to preserve sibling theme fields for schema={version:?}, horizonAura={raw_horizon}"
            );
            assert!((cfg.soft_glass.master_intensity - 1.6).abs() < 1e-6);
            assert_eq!(
                cfg.soft_glass.light_palette,
                LightGradientPreset::AuroraSectoral
            );

            let reserialized =
                serde_json::to_string(&cfg).expect("reserialize migrated ApogeeConfig");
            assert!(!reserialized.contains("horizonAura"));
            assert!(!reserialized.contains("horizon_aura"));

            // Direct ThemeConfig deserialization with ONLY removed horizonAura yields clean defaults
            let only_horizon = serde_json::json!({ "horizonAura": raw_horizon });
            let theme_only: ThemeConfig = serde_json::from_value(only_horizon)
                .expect("ThemeConfig should ignore removed horizonAura");
            assert_eq!(theme_only, ThemeConfig::default());
        }
    }
}

#[test]
fn apply_patch_with_removed_horizon_aura_applies_valid_fields_without_corrupting_defaults() {
    let adversarial_values = [
        serde_json::json!(true),
        serde_json::json!(false),
        serde_json::json!("malformed"),
        serde_json::json!(123),
        serde_json::json!(null),
        serde_json::json!({}),
    ];

    for raw_horizon in &adversarial_values {
        let mut cfg = ApogeeConfig::default();
        cfg.soft_glass.master_intensity = 1.75;
        cfg.soft_glass.light_palette = LightGradientPreset::WarmGoldSolid;
        cfg.typography.mono_family = "Cascadia Code".to_string();
        cfg.wallpaper.max_fps = 24;

        let patch_json = serde_json::json!({
            "theme": {
                "palette": "alabaster-light",
                "motion": "off",
                "smoothCaret": false,
                "horizonAura": raw_horizon,
            }
        });
        let patch: ApogeeConfigPatch = serde_json::from_value(patch_json)
            .expect("ApogeeConfigPatch with removed horizonAura must deserialize cleanly");
        cfg.apply_patch(patch);

        assert_config_invariants(&cfg);
        assert_eq!(cfg.theme.palette, PaletteId::AlabasterLight);
        assert_eq!(cfg.theme.motion, MotionTier::Off);
        assert!(!cfg.theme.smooth_caret);
        // Omitted theme fields retain clean ThemeConfig defaults
        assert_eq!(
            cfg.theme.follow_host_scheme,
            ThemeConfig::default().follow_host_scheme
        );
        assert_eq!(
            cfg.theme.streaming_ink_fade,
            ThemeConfig::default().streaming_ink_fade
        );
        // Untouched sibling sections remain intact
        assert!((cfg.soft_glass.master_intensity - 1.75).abs() < 1e-6);
        assert_eq!(
            cfg.soft_glass.light_palette,
            LightGradientPreset::WarmGoldSolid
        );
        assert_eq!(cfg.typography.mono_family, "Cascadia Code");
        assert_eq!(cfg.wallpaper.max_fps, 24);

        let reserialized = serde_json::to_string(&cfg).expect("serialize patched ApogeeConfig");
        assert!(!reserialized.contains("horizonAura"));
        assert!(!reserialized.contains("horizon_aura"));
    }

    // Wire ClientMessage::PatchConfig envelope with removed horizonAura alongside valid fields
    let wire_msg = serde_json::json!({
        "type": "patch_config",
        "patch": {
            "theme": {
                "palette": "porcelain-cool",
                "followHostScheme": false,
                "streamingInkFade": false,
                "horizonAura": { "legacy": true }
            }
        }
    });
    let decoded: ClientMessage = serde_json::from_value(wire_msg)
        .expect("ClientMessage::PatchConfig with removed horizonAura must deserialize cleanly");
    let mut cfg = ApogeeConfig::default();
    match decoded {
        ClientMessage::PatchConfig { patch } => cfg.apply_patch(patch),
        other => panic!("expected PatchConfig, got {other:?}"),
    }
    assert_config_invariants(&cfg);
    assert_eq!(cfg.theme.palette, PaletteId::PorcelainCool);
    assert!(!cfg.theme.follow_host_scheme);
    assert_eq!(cfg.theme.motion, MotionTier::Precision);
    assert!(cfg.theme.smooth_caret);
    assert!(!cfg.theme.streaming_ink_fade);

    // Partial theme patch containing ONLY removed horizonAura resets theme cleanly to defaults
    let only_removed_patch: ApogeeConfigPatch =
        serde_json::from_str(r#"{"theme":{"horizonAura":"malformed"}}"#)
            .expect("patch with only horizonAura must deserialize cleanly");
    cfg.apply_patch(only_removed_patch);
    assert_config_invariants(&cfg);
    assert_eq!(cfg.theme, ThemeConfig::default());
}

#[test]
fn aurora_ripple_presets_config_defaults_and_camel_case_serde_roundtrip() {
    for (variant, expected_json) in [
        (AuroraPalettePreset::FollowTheme, "\"follow-theme\""),
        (AuroraPalettePreset::Cobalt, "\"cobalt\""),
        (AuroraPalettePreset::Aurora, "\"aurora\""),
        (AuroraPalettePreset::Nebula, "\"nebula\""),
        (AuroraPalettePreset::Amber, "\"amber\""),
        (AuroraPalettePreset::Monochrome, "\"monochrome\""),
    ] {
        let json = serde_json::to_string(&variant).expect("serialize AuroraPalettePreset");
        assert_eq!(json, expected_json);
        let decoded: AuroraPalettePreset =
            serde_json::from_str(&json).expect("deserialize AuroraPalettePreset");
        assert_eq!(decoded, variant);
    }

    let def = AuroraRippleConfig::default();
    assert_eq!(def.palette, AuroraPalettePreset::FollowTheme);
    assert!((def.aurora_intensity - 1.0).abs() < 1e-6);
    assert!((def.dot_wave_intensity - 0.9).abs() < 1e-6);
    assert!((def.matrix_opacity - 0.38).abs() < 1e-6);
    assert!((def.motion_speed - 1.0).abs() < 1e-6);
    assert!(def.click_ripple);
    assert!(def.interactive_hover);

    let val = serde_json::to_value(&def).expect("serialize AuroraRippleConfig");
    let obj = val
        .as_object()
        .expect("AuroraRippleConfig must serialize as JSON object");
    let mut keys: Vec<&str> = obj.keys().map(String::as_str).collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        vec![
            "auroraIntensity",
            "clickRipple",
            "dotWaveIntensity",
            "frameRate",
            "interactiveHover",
            "matrixOpacity",
            "motionSpeed",
            "palette",
        ]
    );

    // Partial AuroraRippleConfig JSON inherits omitted defaults
    let partial: AuroraRippleConfig = serde_json::from_str(r#"{"palette":"nebula","motionSpeed":0.25}"#)
        .expect("deserialize partial AuroraRippleConfig");
    assert_eq!(partial.palette, AuroraPalettePreset::Nebula);
    assert!((partial.motion_speed - 0.25).abs() < 1e-6);
    assert!((partial.aurora_intensity - 1.0).abs() < 1e-6);
    assert!((partial.dot_wave_intensity - 0.9).abs() < 1e-6);
    assert!((partial.matrix_opacity - 0.38).abs() < 1e-6);
    assert!(partial.click_ripple);
    assert!(partial.interactive_hover);

    // WallpaperConfig omitting auroraRipple defaults cleanly via #[serde(default)]
    let wp: WallpaperConfig = serde_json::from_str(r#"{"enabled":true,"source":{"kind":"aurora-ripple"}}"#)
        .expect("deserialize WallpaperConfig without auroraRipple");
    assert!(wp.enabled);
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
            enabled: true,
            source: WallpaperSource::AuroraRipple,
            aurora_ripple: AuroraRippleConfig {
                palette: AuroraPalettePreset::Nebula,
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
    assert_eq!(cfg.wallpaper.aurora_ripple.palette, AuroraPalettePreset::Nebula);
    assert!((cfg.wallpaper.aurora_ripple.aurora_intensity - def.aurora_intensity).abs() < 1e-6);
    assert!((cfg.wallpaper.aurora_ripple.dot_wave_intensity - def.dot_wave_intensity).abs() < 1e-6);
    assert!((cfg.wallpaper.aurora_ripple.matrix_opacity - def.matrix_opacity).abs() < 1e-6);
    assert!((cfg.wallpaper.aurora_ripple.motion_speed - def.motion_speed).abs() < 1e-6);
    assert!(!cfg.wallpaper.aurora_ripple.click_ripple);
    assert!(!cfg.wallpaper.aurora_ripple.interactive_hover);

    // 2. All 4 floats poisoned with +INFINITY -> clamp to exact upper bounds
    cfg.apply_patch(ApogeeConfigPatch {
        wallpaper: Some(WallpaperConfig {
            enabled: true,
            source: WallpaperSource::AuroraRipple,
            aurora_ripple: AuroraRippleConfig {
                palette: AuroraPalettePreset::Amber,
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
            enabled: true,
            source: WallpaperSource::AuroraRipple,
            aurora_ripple: AuroraRippleConfig {
                palette: AuroraPalettePreset::Monochrome,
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

    // 4. Finite negative and oversized bounds via direct sanitize() and migrate_config_json()
    let mut cfg_bounds = ApogeeConfig::default();
    cfg_bounds.wallpaper.aurora_ripple = AuroraRippleConfig {
        palette: AuroraPalettePreset::Cobalt,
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
        "schemaVersion": 3,
        "wallpaper": {
            "enabled": true,
            "source": { "kind": "aurora-ripple" },
            "auroraRipple": {
                "palette": "aurora",
                "auroraIntensity": 1e308,
                "dotWaveIntensity": 999.5,
                "matrixOpacity": 1e308,
                "motionSpeed": 1e308
            }
        }
    }"#;
    let migrated_high = migrate_config_json(json_extremes_high);
    assert_config_invariants(&migrated_high);
    assert_eq!(migrated_high.wallpaper.aurora_ripple.palette, AuroraPalettePreset::Aurora);
    assert_eq!(migrated_high.wallpaper.aurora_ripple.aurora_intensity, 1.5);
    assert_eq!(migrated_high.wallpaper.aurora_ripple.dot_wave_intensity, 1.5);
    assert_eq!(migrated_high.wallpaper.aurora_ripple.matrix_opacity, 1.0);
    assert_eq!(migrated_high.wallpaper.aurora_ripple.motion_speed, 2.0);

    let json_extremes_low = r#"{
        "schemaVersion": 3,
        "wallpaper": {
            "enabled": true,
            "source": { "kind": "aurora-ripple" },
            "auroraRipple": {
                "palette": "cobalt",
                "auroraIntensity": -1e308,
                "dotWaveIntensity": -5.0,
                "matrixOpacity": -1e308,
                "motionSpeed": -0.5
            }
        }
    }"#;
    let migrated_low = migrate_config_json(json_extremes_low);
    assert_config_invariants(&migrated_low);
    assert_eq!(migrated_low.wallpaper.aurora_ripple.palette, AuroraPalettePreset::Cobalt);
    assert_eq!(migrated_low.wallpaper.aurora_ripple.aurora_intensity, 0.0);
    assert_eq!(migrated_low.wallpaper.aurora_ripple.dot_wave_intensity, 0.0);
    assert_eq!(migrated_low.wallpaper.aurora_ripple.matrix_opacity, 0.0);
    assert_eq!(migrated_low.wallpaper.aurora_ripple.motion_speed, 0.0);
}

#[test]
fn migrate_legacy_procedural_sources_and_recover_malformed_nested_aurora_ripple() {
    // 1. Both legacy procedural source kinds (bare and with arbitrary stray keys) upgrade to AuroraRipple
    let legacy_sources = [
        serde_json::json!({ "kind": "onboarding-ambient-glow" }),
        serde_json::json!({
            "kind": "onboarding-ambient-glow",
            "intensity": 0.9,
            "path": "/stray/ignored.png",
            "nested": { "legacy": [1, 2, 3] }
        }),
        serde_json::json!({ "kind": "character-sea-ripple" }),
        serde_json::json!({
            "kind": "character-sea-ripple",
            "density": 42,
            "speed": 99.5,
            "extraFlag": true
        }),
    ];

    for version in [None, Some(1u32), Some(2u32), Some(3u32)] {
        for raw_source in &legacy_sources {
            let mut root = serde_json::json!({
                "theme": { "palette": "graphite-warm", "followHostScheme": false },
                "wallpaper": {
                    "enabled": true,
                    "source": raw_source,
                    "opacity": 0.82,
                    "maxFps": 45,
                    "pauseOnBlur": false,
                    "pauseOnStreaming": false
                }
            });
            if let Some(v) = version {
                root["schemaVersion"] = serde_json::json!(v);
            }
            let raw = serde_json::to_string(&root).expect("serialize legacy stage fixture");
            let cfg = migrate_config_json(&raw);
            assert_config_invariants(&cfg);
            assert_eq!(cfg.schema_version, CURRENT_SCHEMA_VERSION);
            assert_eq!(cfg.theme.palette, PaletteId::GraphiteWarm);
            assert!(cfg.wallpaper.enabled);
            assert_eq!(cfg.wallpaper.source, WallpaperSource::AuroraRipple);
            assert!((cfg.wallpaper.opacity - 0.82).abs() < 1e-6);
            assert_eq!(cfg.wallpaper.max_fps, 45);
            assert!(!cfg.wallpaper.pause_on_blur);
            assert!(!cfg.wallpaper.pause_on_streaming);
            assert_eq!(cfg.wallpaper.aurora_ripple, AuroraRippleConfig::default());
        }
    }

    // 2. Malformed nested wallpaper.auroraRipple recovers default AuroraRippleConfig while preserving
    //    valid wallpaper fields (including migrated source) AND sibling sections
    let malformed_aurora_blocks = [
        serde_json::json!("not-an-object"),
        serde_json::json!(12345),
        serde_json::json!(true),
        serde_json::json!(null),
        serde_json::json!([1, 2, 3]),
        serde_json::json!({ "palette": "nonexistent-mood" }),
        serde_json::json!({ "auroraIntensity": "very-bright" }),
        serde_json::json!({ "dotWaveIntensity": null }),
        serde_json::json!({ "matrixOpacity": {} }),
        serde_json::json!({ "motionSpeed": [] }),
        serde_json::json!({ "clickRipple": "yes" }),
        serde_json::json!({ "interactiveHover": 1 }),
    ];

    for bad_ar in &malformed_aurora_blocks {
        let raw_doc = serde_json::json!({
            "schemaVersion": 3,
            "theme": { "palette": "porcelain-cool", "motion": "reduced" },
            "softGlass": { "masterIntensity": 1.65, "lightPalette": "auto-stage" },
            "typography": { "monoFamily": "JetBrains Mono", "preferVfCjk": false },
            "wallpaper": {
                "enabled": true,
                "source": { "kind": "character-sea-ripple", "stray": "drop-me" },
                "opacity": 0.77,
                "maxFps": 24,
                "pauseOnBlur": false,
                "pauseOnStreaming": true,
                "auroraRipple": bad_ar
            },
            "mascot": { "enabled": true, "variant": "kestrel" },
            "i18n": { "enabled": true, "locale": "ja-JP" }
        });
        let raw = serde_json::to_string(&raw_doc).expect("serialize malformed auroraRipple fixture");
        let cfg = migrate_config_json(&raw);
        assert_config_invariants(&cfg);

        // Nested auroraRipple recovers cleanly to defaults
        assert_eq!(
            cfg.wallpaper.aurora_ripple,
            AuroraRippleConfig::default(),
            "malformed auroraRipple={bad_ar} must recover defaults"
        );
        // Valid wallpaper sibling fields survive intact
        assert!(cfg.wallpaper.enabled);
        assert_eq!(cfg.wallpaper.source, WallpaperSource::AuroraRipple);
        assert!((cfg.wallpaper.opacity - 0.77).abs() < 1e-6);
        assert_eq!(cfg.wallpaper.max_fps, 24);
        assert!(!cfg.wallpaper.pause_on_blur);
        assert!(cfg.wallpaper.pause_on_streaming);

        // Valid root sibling sections survive intact
        assert_eq!(cfg.theme.palette, PaletteId::PorcelainCool);
        assert_eq!(cfg.theme.motion, MotionTier::Reduced);
        assert!((cfg.soft_glass.master_intensity - 1.65).abs() < 1e-6);
        assert_eq!(cfg.soft_glass.light_palette, LightGradientPreset::AutoStage);
        assert_eq!(cfg.typography.mono_family, "JetBrains Mono");
        assert!(!cfg.typography.prefer_vf_cjk);
        assert!(cfg.mascot.enabled);
        assert_eq!(cfg.mascot.variant, "kestrel");
        assert!(cfg.i18n.enabled);
        assert_eq!(cfg.i18n.locale, "ja-JP");
    }

    // 3. Removed legacy procedural variants must NOT deserialize directly into WallpaperSource
    //    and must be permanently absent from generated TS types
    assert!(
        serde_json::from_str::<WallpaperSource>(r#"{"kind":"onboarding-ambient-glow"}"#).is_err()
    );
    assert!(
        serde_json::from_str::<WallpaperSource>(r#"{"kind":"character-sea-ripple"}"#).is_err()
    );

    let manifest_dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let gen_dir = manifest_dir.join("../../packages/generated-types/src");
    assert!(gen_dir.is_dir(), "generated-types/src must exist");

    let ws_ts = std::fs::read_to_string(gen_dir.join("WallpaperSource.ts"))
        .expect("read packages/generated-types/src/WallpaperSource.ts");
    assert!(
        ws_ts.contains("\"aurora-ripple\""),
        "WallpaperSource.ts must include \"aurora-ripple\""
    );
    for removed in [
        "onboarding-ambient-glow",
        "OnboardingAmbientGlow",
        "character-sea-ripple",
        "CharacterSeaRipple",
    ] {
        assert!(
            !ws_ts.contains(removed),
            "removed variant '{removed}' must be permanently absent from WallpaperSource.ts"
        );
    }

    for entry in std::fs::read_dir(&gen_dir).expect("read generated-types/src") {
        let path = entry.expect("dir entry").path();
        if path.extension().and_then(|e| e.to_str()) == Some("ts") {
            let text = std::fs::read_to_string(&path).expect("read generated .ts");
            for removed in [
                "onboarding-ambient-glow",
                "OnboardingAmbientGlow",
                "character-sea-ripple",
                "CharacterSeaRipple",
            ] {
                assert!(
                    !text.contains(removed),
                    "removed variant '{removed}' leaked into {}",
                    path.display()
                );
            }
        }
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
            "palette": "amber",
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
    assert_eq!(partial.palette, AuroraPalettePreset::Amber);
    assert!((partial.aurora_intensity - 1.35).abs() < 1e-6);
    assert!((partial.dot_wave_intensity - 0.6).abs() < 1e-6);
    assert!((partial.matrix_opacity - 0.55).abs() < 1e-6);
    assert!((partial.motion_speed - 1.25).abs() < 1e-6);
    assert!(!partial.click_ripple);
    assert!(!partial.interactive_hover);

    // 4. Existing config.json files (v1/v2/v3/unversioned) omitting frameRate default to "native"
    //    while preserving all custom auroraRipple and wallpaper sibling fields
    for version in [None, Some(1u32), Some(2u32), Some(3u32)] {
        let mut root = serde_json::json!({
            "wallpaper": {
                "enabled": true,
                "source": { "kind": "aurora-ripple" },
                "opacity": 0.84,
                "maxFps": 45,
                "pauseOnBlur": false,
                "pauseOnStreaming": true,
                "auroraRipple": {
                    "palette": "nebula",
                    "auroraIntensity": 1.2,
                    "dotWaveIntensity": 0.7,
                    "matrixOpacity": 0.48,
                    "motionSpeed": 1.4,
                    "clickRipple": false,
                    "interactiveHover": true
                }
            }
        });
        if let Some(v) = version {
            root["schemaVersion"] = serde_json::json!(v);
        }
        let cfg = migrate_config_json(&serde_json::to_string(&root).unwrap());
        assert_config_invariants(&cfg);
        assert_eq!(cfg.wallpaper.aurora_ripple.frame_rate, AuroraFrameRate::Native);
        assert_eq!(cfg.wallpaper.aurora_ripple.palette, AuroraPalettePreset::Nebula);
        assert!((cfg.wallpaper.aurora_ripple.aurora_intensity - 1.2).abs() < 1e-6);
        assert!((cfg.wallpaper.aurora_ripple.dot_wave_intensity - 0.7).abs() < 1e-6);
        assert!((cfg.wallpaper.aurora_ripple.matrix_opacity - 0.48).abs() < 1e-6);
        assert!((cfg.wallpaper.aurora_ripple.motion_speed - 1.4).abs() < 1e-6);
        assert!(!cfg.wallpaper.aurora_ripple.click_ripple);
        assert!(cfg.wallpaper.aurora_ripple.interactive_hover);
        assert!(cfg.wallpaper.enabled);
        assert_eq!(cfg.wallpaper.source, WallpaperSource::AuroraRipple);
        assert!((cfg.wallpaper.opacity - 0.84).abs() < 1e-6);
        assert_eq!(cfg.wallpaper.max_fps, 45);
        assert!(!cfg.wallpaper.pause_on_blur);
        assert!(cfg.wallpaper.pause_on_streaming);
    }

    // 5. Valid frameRate values migrate intact AND roundtrip through ClientMessage::PatchConfig
    for (raw_rate, expected_rate) in [
        ("native", AuroraFrameRate::Native),
        ("60", AuroraFrameRate::Fps60),
        ("30", AuroraFrameRate::Fps30),
    ] {
        let migrated = migrate_config_json(
            &serde_json::json!({
                "schemaVersion": 3,
                "wallpaper": {
                    "enabled": true,
                    "source": { "kind": "aurora-ripple" },
                    "maxFps": 24,
                    "auroraRipple": {
                        "palette": "cobalt",
                        "frameRate": raw_rate
                    }
                }
            })
            .to_string(),
        );
        assert_config_invariants(&migrated);
        assert_eq!(migrated.wallpaper.aurora_ripple.frame_rate, expected_rate);
        assert_eq!(migrated.wallpaper.aurora_ripple.palette, AuroraPalettePreset::Cobalt);
        assert_eq!(migrated.wallpaper.max_fps, 24);

        let wire = serde_json::json!({
            "type": "patch_config",
            "patch": {
                "wallpaper": {
                    "enabled": true,
                    "source": { "kind": "aurora-ripple" },
                    "auroraRipple": {
                        "palette": "aurora",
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
        assert_eq!(cfg.wallpaper.aurora_ripple.palette, AuroraPalettePreset::Aurora);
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
        (
            serde_json::json!({ "kind": "character-sea-ripple", "stray": true }),
            WallpaperSource::AuroraRipple,
        ),
    ];

    for (raw_source, expected_source) in &source_cases {
        for bad_rate in &malformed_frame_rates {
            let raw_doc = serde_json::json!({
                "schemaVersion": 3,
                "theme": {
                    "palette": "graphite-warm",
                    "followHostScheme": false,
                    "motion": "reduced",
                    "smoothCaret": false,
                    "streamingInkFade": false
                },
                "softGlass": {
                    "masterIntensity": 1.85,
                    "lightPalette": "warm-gold-solid"
                },
                "typography": {
                    "preferVfCjk": false,
                    "useLocalFonts": true,
                    "monoFamily": "Cascadia Code"
                },
                "wallpaper": {
                    "enabled": true,
                    "source": raw_source,
                    "opacity": 0.73,
                    "maxFps": 48,
                    "pauseOnBlur": false,
                    "pauseOnStreaming": false,
                    "auroraRipple": {
                        "palette": "nebula",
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

            let cfg = migrate_config_json(&serde_json::to_string(&raw_doc).unwrap());
            assert_config_invariants(&cfg);

            // Malformed frameRate recovers AuroraRippleConfig::default() (including Native)
            assert_eq!(
                cfg.wallpaper.aurora_ripple,
                AuroraRippleConfig::default(),
                "malformed frameRate={bad_rate} must recover AuroraRippleConfig::default()"
            );
            assert_eq!(
                cfg.wallpaper.aurora_ripple.frame_rate,
                AuroraFrameRate::Native
            );

            // All valid sibling wallpaper fields MUST survive intact
            assert!(
                cfg.wallpaper.enabled,
                "wallpaper.enabled lost for bad frameRate={bad_rate}"
            );
            assert_eq!(
                &cfg.wallpaper.source, expected_source,
                "wallpaper.source lost for bad frameRate={bad_rate}"
            );
            assert!(
                (cfg.wallpaper.opacity - 0.73).abs() < 1e-6,
                "wallpaper.opacity lost for bad frameRate={bad_rate}"
            );
            assert_eq!(
                cfg.wallpaper.max_fps, 48,
                "wallpaper.max_fps lost for bad frameRate={bad_rate}"
            );
            assert!(!cfg.wallpaper.pause_on_blur);
            assert!(!cfg.wallpaper.pause_on_streaming);

            // All valid root sibling sections MUST survive intact
            assert_eq!(cfg.theme.palette, PaletteId::GraphiteWarm);
            assert!(!cfg.theme.follow_host_scheme);
            assert_eq!(cfg.theme.motion, MotionTier::Reduced);
            assert!((cfg.soft_glass.master_intensity - 1.85).abs() < 1e-6);
            assert_eq!(
                cfg.soft_glass.light_palette,
                LightGradientPreset::WarmGoldSolid
            );
            assert_eq!(cfg.typography.mono_family, "Cascadia Code");
            assert!(cfg.mascot.enabled);
            assert_eq!(cfg.i18n.locale, "zh-TW");
            assert!(!cfg.telemetry.enabled);
            assert!(cfg.workbench.chat_mode);
        }
    }
}

#[test]
fn host_focus_changed_wire_format_roundtrip_and_default_title_deserialization() {
    let cases = [
        (true, Some("WebGL2 vs WebGPU Comparis...".to_string())),
        (true, Some("远地点 — Apogee\u{2026}".to_string())),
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
fn i18n_config_defaults_and_camel_case_wire_format() {
    let i18n_default = I18nConfig::default();
    assert!(
        i18n_default.enabled,
        "I18nConfig::default().enabled must be true"
    );
    assert_eq!(
        i18n_default.locale, "auto",
        "I18nConfig::default().locale must be \"auto\""
    );
    assert!(
        i18n_default.localize_swarm,
        "I18nConfig::default().localize_swarm must be true"
    );

    let root_default = ApogeeConfig::default();
    assert_eq!(root_default.i18n, i18n_default);

    let val = serde_json::to_value(&i18n_default).expect("serialize I18nConfig::default()");
    assert_eq!(val.get("enabled").and_then(|v| v.as_bool()), Some(true));
    assert_eq!(val.get("locale").and_then(|v| v.as_str()), Some("auto"));
    assert_eq!(
        val.get("localizeSwarm").and_then(|v| v.as_bool()),
        Some(true)
    );
    assert!(
        val.get("localize_swarm").is_none(),
        "I18nConfig must serialize localizeSwarm in camelCase, got {val}"
    );

    let from_empty: I18nConfig =
        serde_json::from_str("{}").expect("deserialize empty I18nConfig object");
    assert_eq!(from_empty, i18n_default);

    let roundtrip: I18nConfig =
        serde_json::from_value(val).expect("roundtrip I18nConfig::default()");
    assert_eq!(roundtrip, i18n_default);
}

#[test]
fn i18n_locale_sanitization_across_sanitize_apply_patch_and_migrate() {
    // Valid locales (including surrounding whitespace and exact 64-char boundary) MUST be preserved trimmed
    let exact_64 = format!("en-{}", "a".repeat(61));
    assert_eq!(exact_64.len(), 64);

    let valid_cases = [
        ("zh-CN", "zh-CN"),
        ("  zh-CN  ", "zh-CN"),
        ("\tzh-TW\r\n", "zh-TW"),
        ("ja", "ja"),
        ("en", "en"),
        ("es-419", "es-419"),
        ("zh-Hans-CN", "zh-Hans-CN"),
        ("zh-Hant-HK", "zh-Hant-HK"),
        ("pt-BR", "pt-BR"),
        ("a", "a"),
        (exact_64.as_str(), exact_64.as_str()),
        // Case-insensitive "auto" MUST normalize to lowercase "auto"
        ("auto", "auto"),
        ("AUTO", "auto"),
        ("Auto", "auto"),
        ("  aUtO  ", "auto"),
        ("\tAUTO\r\n", "auto"),
    ];

    for (raw, expected) in valid_cases {
        // 1. Direct sanitize()
        let mut cfg = ApogeeConfig::default();
        cfg.i18n.enabled = false;
        cfg.i18n.localize_swarm = false;
        cfg.i18n.locale = raw.to_string();
        cfg.sanitize();
        assert_config_invariants(&cfg);
        assert_eq!(
            cfg.i18n.locale, expected,
            "sanitize() failed for valid/auto locale {raw:?}"
        );
        assert!(!cfg.i18n.enabled, "sanitize() must preserve i18n.enabled");
        assert!(
            !cfg.i18n.localize_swarm,
            "sanitize() must preserve i18n.localize_swarm"
        );
        // Idempotency check
        let snapshot = cfg.clone();
        cfg.sanitize();
        assert_eq!(cfg, snapshot, "sanitize() must be idempotent for {raw:?}");

        // 2. apply_patch()
        let mut patched = ApogeeConfig::default();
        patched.apply_patch(ApogeeConfigPatch {
            i18n: Some(I18nConfig {
                enabled: false,
                locale: raw.to_string(),
                localize_swarm: false,
            }),
            ..Default::default()
        });
        assert_config_invariants(&patched);
        assert_eq!(
            patched.i18n.locale, expected,
            "apply_patch() failed for valid/auto locale {raw:?}"
        );
        assert!(!patched.i18n.enabled);
        assert!(!patched.i18n.localize_swarm);

        // 3. migrate_config_json()
        let json = serde_json::json!({
            "schemaVersion": 3,
            "i18n": {
                "enabled": false,
                "locale": raw,
                "localizeSwarm": false
            }
        })
        .to_string();
        let migrated = migrate_config_json(&json);
        assert_config_invariants(&migrated);
        assert_eq!(
            migrated.i18n.locale, expected,
            "migrate_config_json() failed for valid/auto locale {raw:?}"
        );
        assert!(!migrated.i18n.enabled);
        assert!(!migrated.i18n.localize_swarm);
    }

    // Malformed / adversarial locales MUST ALL sanitize to "auto"
    let over_64 = format!("en-{}", "a".repeat(62));
    assert_eq!(over_64.len(), 65);
    let huge = "a".repeat(512);

    let invalid_locales: Vec<&str> = vec![
        "",
        "   ",
        "\t\r\n",
        over_64.as_str(),
        huge.as_str(),
        // Leading / trailing / double / lone hyphens
        "-",
        "--",
        "-zh",
        "-zh-CN",
        "zh-",
        "zh-CN-",
        "zh--CN",
        "zh-Hans--CN",
        "en---US",
        // Underscores
        "zh_CN",
        "en_US",
        "_en",
        "en_",
        // Path traversal & path separators
        "../zh-CN",
        "../../etc/passwd",
        "zh-CN/../en",
        "zh/CN",
        "/etc/passwd",
        "zh\\CN",
        "..\\..\\Windows\\System32",
        ".",
        "..",
        "zh.CN",
        // Query & fragment injection
        "zh-CN?v=1",
        "zh-CN#frag",
        "en?foo=bar#baz",
        "?v=1",
        "#hash",
        // Internal whitespace
        "zh CN",
        "zh\tCN",
        "zh\nCN",
        "zh\rCN",
        "en US",
        // Control characters
        "zh\0CN",
        "en\x01",
        "en\x1f",
        "zh\x7fCN",
        "en\x08",
        // Encoded / protocol / punctuation / non-ASCII homoglyphs
        "zh%2FCN",
        "..%2F..%2Fetc",
        "http://evil.example/en",
        "zh:CN",
        "zh;CN",
        "zh@CN",
        "中文",
        "zh-ＣＮ",
        "en-é",
    ];

    for bad in invalid_locales {
        // 1. Direct sanitize()
        let mut cfg = ApogeeConfig::default();
        cfg.i18n.enabled = false;
        cfg.i18n.localize_swarm = false;
        cfg.i18n.locale = bad.to_string();
        cfg.sanitize();
        assert_config_invariants(&cfg);
        assert_eq!(
            cfg.i18n.locale, "auto",
            "sanitize() must reject adversarial locale {bad:?} -> \"auto\""
        );
        assert!(
            !cfg.i18n.enabled && !cfg.i18n.localize_swarm,
            "sanitizing bad locale {bad:?} must not clobber explicit i18n booleans"
        );

        // 2. apply_patch()
        let mut patched = ApogeeConfig::default();
        patched.apply_patch(ApogeeConfigPatch {
            i18n: Some(I18nConfig {
                enabled: false,
                locale: bad.to_string(),
                localize_swarm: false,
            }),
            ..Default::default()
        });
        assert_config_invariants(&patched);
        assert_eq!(
            patched.i18n.locale, "auto",
            "apply_patch() must reject adversarial locale {bad:?} -> \"auto\""
        );
        assert!(!patched.i18n.enabled && !patched.i18n.localize_swarm);

        // 3. migrate_config_json()
        let json = serde_json::json!({
            "schemaVersion": 3,
            "i18n": {
                "enabled": false,
                "locale": bad,
                "localizeSwarm": false
            }
        })
        .to_string();
        let migrated = migrate_config_json(&json);
        assert_config_invariants(&migrated);
        assert_eq!(
            migrated.i18n.locale, "auto",
            "migrate_config_json() must reject adversarial locale {bad:?} -> \"auto\""
        );
        assert!(!migrated.i18n.enabled && !migrated.i18n.localize_swarm);
    }
}

#[test]
fn migrate_config_json_preserves_explicit_i18n_disable_and_locales_across_versions() {
    // 1. Existing v1/v2/v3/unversioned configs with explicit enabled: false and valid locales
    for (raw, expected_enabled, expected_locale, expected_swarm) in [
        (
            r#"{"schemaVersion": 1, "i18n": {"enabled": false, "locale": "zh-TW", "localizeSwarm": false}}"#,
            false,
            "zh-TW",
            false,
        ),
        (
            r#"{"schemaVersion": 2, "i18n": {"enabled": false, "locale": "ja"}}"#,
            false,
            "ja",
            true,
        ),
        (
            r#"{"schemaVersion": 3, "i18n": {"enabled": false, "locale": "  es-419  ", "localizeSwarm": true}}"#,
            false,
            "es-419",
            true,
        ),
        (
            r#"{"i18n": {"enabled": true, "locale": "zh-TW", "localizeSwarm": false}}"#,
            true,
            "zh-TW",
            false,
        ),
        (
            r#"{"schemaVersion": 2, "i18n": {"enabled": false}}"#,
            false,
            "auto",
            true,
        ),
    ] {
        let cfg = migrate_config_json(raw);
        assert_config_invariants(&cfg);
        assert_eq!(cfg.schema_version, CURRENT_SCHEMA_VERSION);
        assert_eq!(cfg.i18n.enabled, expected_enabled, "raw={raw}");
        assert_eq!(cfg.i18n.locale, expected_locale, "raw={raw}");
        assert_eq!(cfg.i18n.localize_swarm, expected_swarm, "raw={raw}");
    }

    // 2. Missing i18n section upgrades to default { enabled: true, locale: "auto", localizeSwarm: true }
    let missing_i18n = r#"{"schemaVersion": 2, "theme": {"palette": "graphite-warm"}}"#;
    let cfg_missing = migrate_config_json(missing_i18n);
    assert_config_invariants(&cfg_missing);
    assert_eq!(cfg_missing.i18n, I18nConfig::default());
    assert_eq!(cfg_missing.theme.palette, PaletteId::GraphiteWarm);

    // 3. Corrupt i18n section falls back cleanly to default while preserving valid sibling sections
    for corrupt_i18n in [
        r#"{"schemaVersion": 3, "i18n": "zh-CN", "theme": {"palette": "porcelain-cool"}}"#,
        r#"{"schemaVersion": 3, "i18n": 42, "theme": {"palette": "porcelain-cool"}}"#,
        r#"{"schemaVersion": 3, "i18n": {"enabled": "false", "locale": "ja"}, "theme": {"palette": "porcelain-cool"}}"#,
        r#"{"schemaVersion": 3, "i18n": {"enabled": false, "locale": 123}, "theme": {"palette": "porcelain-cool"}}"#,
    ] {
        let cfg = migrate_config_json(corrupt_i18n);
        assert_config_invariants(&cfg);
        assert_eq!(
            cfg.i18n,
            I18nConfig::default(),
            "corrupt i18n must fall back to default for {corrupt_i18n}"
        );
        assert_eq!(cfg.theme.palette, PaletteId::PorcelainCool);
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
            window_title: Some("Apogee — 远地点 - Antigravity".to_string()),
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
