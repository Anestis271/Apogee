use std::fs;
use std::path::PathBuf;

use apogee_protocol::{
    ApogeeConfig, ApogeeConfigPatch, AuroraFrameRate, AuroraRippleConfig, CURRENT_SCHEMA_VERSION,
    ClientMessage, ColorSchemeConfig, ColorThemeMode, ColorThemePreset, DaemonCapabilities,
    I18nConfig, MascotConfig, MotionTier, RememberedStageSources, ServerMessage, SoftGlassConfig,
    TelemetryConfig, ThemeConfig, TypographyConfig, WallpaperConfig, WallpaperSource,
    WallpaperStatus, WorkbenchConfig, parse_config_json,
};

fn assert_glass_veil_relief_invariants(cfg: &ApogeeConfig, label: &str) {
    let relief = cfg.wallpaper.glass_veil_relief;
    assert!(
        relief.is_finite(),
        "[{label}] wallpaper.glass_veil_relief must be finite, got {relief:?}"
    );
    assert!(
        (0.0..=0.50).contains(&relief),
        "[{label}] wallpaper.glass_veil_relief must be within [0.0, 0.50], got {relief}"
    );
    let veil = cfg.wallpaper.readability_veil;
    assert!(
        veil.is_finite() && (0.0..=0.85).contains(&veil),
        "[{label}] wallpaper.readability_veil must remain finite within [0.0, 0.85], got {veil:?}"
    );
}

fn populated_config() -> ApogeeConfig {
    ApogeeConfig {
        schema_version: CURRENT_SCHEMA_VERSION,
        theme: ThemeConfig {
            color_scheme: ColorSchemeConfig {
                mode: ColorThemeMode::FollowHost,
                preset: ColorThemePreset::Aurora,
            },
            motion: MotionTier::Reduced,
            smooth_caret: false,
            streaming_ink_fade: false,
        },
        soft_glass: SoftGlassConfig {
            master_intensity: 2.1,
            pure_white_light: true,
        },
        typography: TypographyConfig {
            prefer_vf_cjk: false,
            use_local_fonts: false,
            mono_family: "JetBrains Mono".to_string(),
            terminal_font_family: Some("Maple Mono NF CN".to_string()),
        },
        wallpaper: WallpaperConfig {
            source: WallpaperSource::StaticImage {
                path: r"C:\Walls\aurora-city.avif".to_string(),
            },
            readability_veil: 0.65,
            glass_veil_relief: 0.30,
            pixelated: true,
            max_fps: 45,
            pause_on_blur: true,
            pause_on_streaming: true,
            aurora_ripple: AuroraRippleConfig {
                frame_rate: AuroraFrameRate::Fps60,
                aurora_intensity: 0.95,
                dot_wave_intensity: 0.80,
                matrix_opacity: 0.55,
                motion_speed: 1.4,
                edge_aurora: true,
                click_ripple: false,
                interactive_hover: false,
            },
            remembered_sources: RememberedStageSources {
                static_image_path: r"C:\Walls\aurora-city.avif".to_string(),
                video_loop_path: r"D:\Clips\night.mp4".to_string(),
                we_workshop_id: "2918341201".to_string(),
                we_baked_video_path: r"D:\WE\baked.mp4".to_string(),
                we_scene_title: "Alpine".to_string(),
            },
        },
        mascot: MascotConfig {
            enabled: true,
            variant: "kestrel".to_string(),
            stackable: false,
            pause_on_streaming: false,
        },
        i18n: I18nConfig {
            enabled: false,
            locale: "zh-TW".to_string(),
            localize_swarm: false,
        },
        telemetry: TelemetryConfig {
            enabled: false,
            show_home_dashboard: false,
            show_quota_bar: false,
        },
        workbench: WorkbenchConfig {
            effort_slider: false,
            inline_diff: false,
            omni_viewer: false,
            chat_mode: true,
            code_folding: false,
            rail_outline: false,
            context_menu_btw: false,
            composer_draft_guard: false,
            project_partitions: true,
        },
    }
}

// ============================================================================
// 1. Default, camelCase Wire Serialization & Schema v4 Backwards Compatibility
// ============================================================================

#[test]
fn glass_veil_relief_default_camelcase_and_v4_backwards_compatibility() {
    let wp = WallpaperConfig::default();
    assert_eq!(wp.glass_veil_relief, 0.0);

    let default_cfg = ApogeeConfig::default();
    assert_eq!(default_cfg.wallpaper.glass_veil_relief, 0.0);
    assert_glass_veil_relief_invariants(&default_cfg, "default");

    // Serialized JSON MUST use camelCase `glassVeilRelief` and NEVER `glass_veil_relief`
    let val = serde_json::to_value(&default_cfg).expect("serialize default ApogeeConfig");
    let wp_obj = val["wallpaper"]
        .as_object()
        .expect("wallpaper must be JSON object");
    assert_eq!(
        wp_obj.get("glassVeilRelief").and_then(|v| v.as_f64()),
        Some(0.0)
    );
    assert!(
        !wp_obj.contains_key("glass_veil_relief"),
        "snake_case `glass_veil_relief` must never be serialized"
    );

    // Schema v4 backwards compatibility: existing v4 JSON omitting `glassVeilRelief`
    let legacy_v4_without_relief = r#"{
        "schemaVersion": 4,
        "wallpaper": {
            "source": { "kind": "static-image", "path": "C:\\Walls\\old.png" },
            "readabilityVeil": 0.60,
            "pixelated": true,
            "maxFps": 45
        }
    }"#;
    let parsed_legacy = parse_config_json(legacy_v4_without_relief);
    assert_eq!(parsed_legacy.schema_version, CURRENT_SCHEMA_VERSION);
    assert_eq!(parsed_legacy.wallpaper.glass_veil_relief, 0.0);
    assert!((parsed_legacy.wallpaper.readability_veil - 0.60).abs() < 1e-6);
    assert!(parsed_legacy.wallpaper.pixelated);
    assert_eq!(parsed_legacy.wallpaper.max_fps, 45);
    assert_eq!(
        parsed_legacy.wallpaper.source,
        WallpaperSource::StaticImage {
            path: r"C:\Walls\old.png".to_string()
        }
    );

    // Direct WallpaperConfig serde with snake_case `glass_veil_relief` must NOT bind
    let snake_wp: WallpaperConfig = serde_json::from_value(serde_json::json!({
        "source": { "kind": "static-image", "path": "C:/a.png" },
        "glass_veil_relief": 0.40
    }))
    .expect("unknown snake_case field ignored cleanly");
    assert_eq!(
        snake_wp.glass_veil_relief, 0.0,
        "snake_case `glass_veil_relief` must not populate camelCase `glassVeilRelief`"
    );

    // Wire round-trip across ApogeeConfig, ClientMessage::PatchConfig, ServerMessage::{Welcome, ConfigUpdated}
    let cfg = populated_config();
    let cfg_wire = serde_json::to_string(&cfg).expect("serialize populated config");
    assert!(cfg_wire.contains("\"glassVeilRelief\""));
    assert!(!cfg_wire.contains("\"glass_veil_relief\""));
    let cfg_back = parse_config_json(&cfg_wire);
    assert_eq!(cfg_back, cfg);

    let patch_wire = serde_json::json!({
        "type": "patch_config",
        "patch": {
            "wallpaper": {
                "source": { "kind": "video-loop", "path": "D:/loop.mp4" },
                "readabilityVeil": 0.70,
                "glassVeilRelief": 0.35,
                "pixelated": false
            }
        }
    });
    let client_msg: ClientMessage =
        serde_json::from_value(patch_wire).expect("deserialize PatchConfig");
    let mut patched = ApogeeConfig::default();
    match client_msg {
        ClientMessage::PatchConfig { patch } => patched.apply_patch(patch),
        other => panic!("expected PatchConfig, got {other:?}"),
    }
    assert!((patched.wallpaper.readability_veil - 0.70).abs() < 1e-6);
    assert!((patched.wallpaper.glass_veil_relief - 0.35).abs() < 1e-6);

    let welcome = ServerMessage::Welcome {
        daemon_version: "0.4.0".to_string(),
        boot_epoch: 1700000001,
        config: cfg.clone(),
        capabilities: DaemonCapabilities {
            platform: "windows".to_string(),
            wallpaper_worker_available: true,
            we_workshop_supported: false,
            we_live_capture_supported: false,
            pure_rust_diff: true,
            subpanel_attach_supported: true,
            system_terminal_font: None,
            recommended_fonts: None,
        },
        wallpaper: WallpaperStatus::default(),
    };
    let welcome_back: ServerMessage = serde_json::from_str(
        &serde_json::to_string(&welcome).expect("serialize Welcome"),
    )
    .expect("deserialize Welcome");
    match welcome_back {
        ServerMessage::Welcome { config, .. } => {
            assert!((config.wallpaper.glass_veil_relief - 0.30).abs() < 1e-6);
        }
        other => panic!("expected Welcome, got {other:?}"),
    }

    let updated = ServerMessage::ConfigUpdated {
        config: cfg.clone(),
        revision: 9,
    };
    let updated_back: ServerMessage = serde_json::from_str(
        &serde_json::to_string(&updated).expect("serialize ConfigUpdated"),
    )
    .expect("deserialize ConfigUpdated");
    match updated_back {
        ServerMessage::ConfigUpdated { config, revision } => {
            assert_eq!(revision, 9);
            assert!((config.wallpaper.glass_veil_relief - 0.30).abs() < 1e-6);
        }
        other => panic!("expected ConfigUpdated, got {other:?}"),
    }
}

// ============================================================================
// 2. Clamping [0.0, 0.50] via apply_patch, sanitize, and parse_config_json
// ============================================================================

#[test]
fn glass_veil_relief_clamping_exhaustive_via_apply_patch_and_sanitize() {
    let cases: &[(&str, f32, f32)] = &[
        ("neg-999", -999.0_f32, 0.0),
        ("neg-0.001", -0.001_f32, 0.0),
        ("neg-zero", -0.0_f32, 0.0),
        ("exact-zero", 0.0_f32, 0.0),
        ("mid-0.25", 0.25_f32, 0.25),
        ("exact-max-0.50", 0.50_f32, 0.50),
        ("just-above-max-0.5001", 0.5001_f32, 0.50),
        ("one", 1.0_f32, 0.50),
        ("huge-1e9", 1e9_f32, 0.50),
        ("f32-max", f32::MAX, 0.50),
        ("f32-min", f32::MIN, 0.0),
        ("nan", f32::NAN, 0.0),
        ("neg-nan", -f32::NAN, 0.0),
        ("pos-inf", f32::INFINITY, 0.50),
        ("neg-inf", f32::NEG_INFINITY, 0.0),
    ];

    for &(label, input, expected) in cases {
        let mut cfg = populated_config();
        let mut wp = cfg.wallpaper.clone();
        wp.glass_veil_relief = input;

        cfg.apply_patch(ApogeeConfigPatch {
            wallpaper: Some(wp),
            ..Default::default()
        });

        assert_glass_veil_relief_invariants(&cfg, label);
        assert!(
            (cfg.wallpaper.glass_veil_relief - expected).abs() < 1e-6,
            "[{label}] apply_patch(glass_veil_relief={input:?}) -> {}, expected {expected}",
            cfg.wallpaper.glass_veil_relief
        );
        // Sibling fields untouched
        assert!((cfg.wallpaper.readability_veil - 0.65).abs() < 1e-6);
        assert!(cfg.wallpaper.pixelated);
        assert_eq!(cfg.wallpaper.max_fps, 45);
        assert_eq!(cfg.theme.color_scheme.mode, ColorThemeMode::FollowHost);

        // sanitize() is idempotent
        let snap = cfg.wallpaper.glass_veil_relief;
        cfg.sanitize();
        assert_eq!(cfg.wallpaper.glass_veil_relief, snap);
    }

    // Independent range: relief > readability_veil is NOT clipped down to readability_veil in config
    let mut cfg = populated_config();
    cfg.wallpaper.readability_veil = 0.15;
    cfg.wallpaper.glass_veil_relief = 0.50;
    cfg.sanitize();
    assert!((cfg.wallpaper.readability_veil - 0.15).abs() < 1e-6);
    assert!((cfg.wallpaper.glass_veil_relief - 0.50).abs() < 1e-6);
}

#[test]
fn glass_veil_relief_clamping_exhaustive_via_parse_config_json() {
    let numeric_cases: &[(&str, &str, f32)] = &[
        ("neg-999", "-999.0", 0.0),
        ("neg-0.001", "-0.001", 0.0),
        ("neg-zero", "-0.0", 0.0),
        ("exact-zero", "0.0", 0.0),
        ("mid-0.25", "0.25", 0.25),
        ("exact-max-0.50", "0.50", 0.50),
        ("just-above-max-0.5001", "0.5001", 0.50),
        ("one", "1.0", 0.50),
        ("f32-overflow-pos-inf", "1e308", 0.50),
        ("f32-overflow-neg-inf", "-1e308", 0.0),
    ];

    for &(label, raw_num, expected) in numeric_cases {
        let raw = format!(
            r#"{{
                "schemaVersion": 4,
                "theme": {{ "colorScheme": {{ "mode": "follow-host", "preset": "cobalt" }} }},
                "wallpaper": {{
                    "source": {{ "kind": "static-image", "path": "C:/bg.avif" }},
                    "readabilityVeil": 0.65,
                    "glassVeilRelief": {raw_num},
                    "pixelated": true,
                    "maxFps": 45
                }}
            }}"#
        );
        let cfg = parse_config_json(&raw);
        assert_glass_veil_relief_invariants(&cfg, label);
        assert!(
            (cfg.wallpaper.glass_veil_relief - expected).abs() < 1e-6,
            "[{label}] parse_config_json(glassVeilRelief={raw_num}) -> {}, expected {expected}",
            cfg.wallpaper.glass_veil_relief
        );
        assert!((cfg.wallpaper.readability_veil - 0.65).abs() < 1e-6);
        assert!(cfg.wallpaper.pixelated);
        assert_eq!(cfg.wallpaper.max_fps, 45);
        assert_eq!(cfg.theme.color_scheme.mode, ColorThemeMode::FollowHost);
    }

    // Non-standard JSON numeric tokens must never panic and recover cleanly to 0.0
    for token in [
        "NaN",
        "Infinity",
        "+Infinity",
        "-Infinity",
        "+inf",
        "-inf",
        "1e400",
        "-1e400",
    ] {
        let raw = format!(
            r#"{{"schemaVersion": 4, "wallpaper": {{"glassVeilRelief": {token}}}}}"#
        );
        let cfg = parse_config_json(&raw);
        assert_glass_veil_relief_invariants(&cfg, token);
        assert_eq!(
            cfg.wallpaper.glass_veil_relief, 0.0,
            "non-JSON token {token} must recover glass_veil_relief to 0.0"
        );
    }
}

// ============================================================================
// 3. Sibling Fault Isolation in parse_config_json
// ============================================================================

#[test]
fn parse_config_json_isolates_malformed_glass_veil_relief_preserving_all_wallpaper_siblings() {
    let malformed_values = [
        serde_json::json!("bad"),
        serde_json::json!("0.25"),
        serde_json::json!("NaN"),
        serde_json::json!("Infinity"),
        serde_json::json!(null),
        serde_json::json!(true),
        serde_json::json!(false),
        serde_json::json!({ "value": 0.25 }),
        serde_json::json!([0.25]),
        serde_json::json!({}),
        serde_json::json!([]),
    ];

    for bad in &malformed_values {
        // Direct WallpaperConfig serde MUST reject malformed non-number values
        assert!(
            serde_json::from_value::<WallpaperConfig>(serde_json::json!({
                "glassVeilRelief": bad
            }))
            .is_err(),
            "WallpaperConfig serde must reject malformed glassVeilRelief={bad}"
        );

        let raw = serde_json::json!({
            "schemaVersion": 4,
            "theme": {
                "colorScheme": { "mode": "follow-host", "preset": "nebula" },
                "motion": "reduced"
            },
            "softGlass": { "masterIntensity": 2.3, "pureWhiteLight": true },
            "wallpaper": {
                "source": { "kind": "static-image", "path": "C:\\Walls\\hero.avif" },
                "readabilityVeil": 0.65,
                "glassVeilRelief": bad,
                "pixelated": true,
                "maxFps": 45,
                "pauseOnBlur": true,
                "pauseOnStreaming": true,
                "auroraRipple": {
                    "frameRate": "60",
                    "auroraIntensity": 0.9,
                    "dotWaveIntensity": 0.75,
                    "matrixOpacity": 0.5,
                    "motionSpeed": 1.3,
                    "edgeAurora": true,
                    "clickRipple": false,
                    "interactiveHover": false
                },
                "rememberedSources": {
                    "staticImagePath": "C:\\Walls\\hero.avif",
                    "videoLoopPath": "D:\\Clips\\loop.mp4",
                    "weWorkshopId": "2918341201",
                    "weBakedVideoPath": "D:\\WE\\baked.mp4",
                    "weSceneTitle": "Rain"
                }
            }
        });

        let cfg = parse_config_json(&raw.to_string());
        assert_glass_veil_relief_invariants(&cfg, &format!("bad-relief-{bad}"));
        assert_eq!(
            cfg.wallpaper.glass_veil_relief, 0.0,
            "malformed glassVeilRelief={bad} must recover strictly to 0.0"
        );

        // Every sibling field inside `wallpaper` MUST be preserved intact
        assert_eq!(
            cfg.wallpaper.source,
            WallpaperSource::StaticImage {
                path: r"C:\Walls\hero.avif".to_string()
            }
        );
        assert!(
            (cfg.wallpaper.readability_veil - 0.65).abs() < 1e-6,
            "valid readabilityVeil must survive malformed glassVeilRelief={bad}"
        );
        assert!(cfg.wallpaper.pixelated);
        assert_eq!(cfg.wallpaper.max_fps, 45);
        assert!(cfg.wallpaper.pause_on_blur);
        assert!(cfg.wallpaper.pause_on_streaming);
        assert_eq!(cfg.wallpaper.aurora_ripple.frame_rate, AuroraFrameRate::Fps60);
        assert!((cfg.wallpaper.aurora_ripple.aurora_intensity - 0.9).abs() < 1e-6);
        assert!((cfg.wallpaper.aurora_ripple.dot_wave_intensity - 0.75).abs() < 1e-6);
        assert!((cfg.wallpaper.aurora_ripple.matrix_opacity - 0.5).abs() < 1e-6);
        assert!((cfg.wallpaper.aurora_ripple.motion_speed - 1.3).abs() < 1e-6);
        assert!(cfg.wallpaper.aurora_ripple.edge_aurora);
        assert!(!cfg.wallpaper.aurora_ripple.click_ripple);
        assert!(!cfg.wallpaper.aurora_ripple.interactive_hover);
        assert_eq!(
            cfg.wallpaper.remembered_sources.static_image_path,
            r"C:\Walls\hero.avif"
        );
        assert_eq!(
            cfg.wallpaper.remembered_sources.video_loop_path,
            r"D:\Clips\loop.mp4"
        );
        assert_eq!(cfg.wallpaper.remembered_sources.we_workshop_id, "2918341201");
        assert_eq!(
            cfg.wallpaper.remembered_sources.we_baked_video_path,
            r"D:\WE\baked.mp4"
        );
        assert_eq!(cfg.wallpaper.remembered_sources.we_scene_title, "Rain");

        // Non-wallpaper sibling sections also survive
        assert_eq!(cfg.theme.color_scheme.mode, ColorThemeMode::FollowHost);
        assert_eq!(cfg.theme.color_scheme.preset, ColorThemePreset::Nebula);
        assert!((cfg.soft_glass.master_intensity - 2.3).abs() < 1e-6);
        assert!(cfg.soft_glass.pure_white_light);
    }
}

#[test]
fn parse_config_json_isolates_malformed_readability_veil_preserving_glass_veil_relief_and_siblings() {
    let malformed_values = [
        serde_json::json!("bad"),
        serde_json::json!(null),
        serde_json::json!(true),
        serde_json::json!({}),
        serde_json::json!([]),
    ];

    for bad in &malformed_values {
        let raw = serde_json::json!({
            "schemaVersion": 4,
            "wallpaper": {
                "source": { "kind": "video-loop", "path": "D:\\Clips\\loop.mp4" },
                "readabilityVeil": bad,
                "glassVeilRelief": 0.35,
                "pixelated": true,
                "maxFps": 42,
                "auroraRipple": {
                    "frameRate": "30",
                    "auroraIntensity": 1.1
                },
                "rememberedSources": {
                    "staticImagePath": "C:\\Walls\\saved.png",
                    "videoLoopPath": "D:\\Clips\\loop.mp4"
                }
            }
        });

        let cfg = parse_config_json(&raw.to_string());
        assert_glass_veil_relief_invariants(&cfg, &format!("bad-veil-{bad}"));
        assert_eq!(
            cfg.wallpaper.readability_veil, 0.0,
            "malformed readabilityVeil={bad} must recover strictly to 0.0"
        );
        assert!(
            (cfg.wallpaper.glass_veil_relief - 0.35).abs() < 1e-6,
            "valid glassVeilRelief must survive malformed readabilityVeil={bad}"
        );
        assert_eq!(
            cfg.wallpaper.source,
            WallpaperSource::VideoLoop {
                path: r"D:\Clips\loop.mp4".to_string()
            }
        );
        assert!(cfg.wallpaper.pixelated);
        assert_eq!(cfg.wallpaper.max_fps, 42);
        assert_eq!(cfg.wallpaper.aurora_ripple.frame_rate, AuroraFrameRate::Fps30);
        assert!((cfg.wallpaper.aurora_ripple.aurora_intensity - 1.1).abs() < 1e-6);
        assert_eq!(
            cfg.wallpaper.remembered_sources.static_image_path,
            r"C:\Walls\saved.png"
        );
        assert_eq!(
            cfg.wallpaper.remembered_sources.video_loop_path,
            r"D:\Clips\loop.mp4"
        );
    }

    // Both veil fields malformed simultaneously -> both recover to 0.0 while preserving siblings
    let both_bad = serde_json::json!({
        "schemaVersion": 4,
        "wallpaper": {
            "source": { "kind": "static-image", "path": "C:\\Walls\\both.png" },
            "readabilityVeil": "corrupt",
            "glassVeilRelief": [1, 2],
            "pixelated": true,
            "maxFps": 50,
            "auroraRipple": { "motionSpeed": 1.7 },
            "rememberedSources": { "weWorkshopId": "998877" }
        }
    });
    let recovered = parse_config_json(&both_bad.to_string());
    assert_eq!(recovered.wallpaper.readability_veil, 0.0);
    assert_eq!(recovered.wallpaper.glass_veil_relief, 0.0);
    assert!(recovered.wallpaper.pixelated);
    assert_eq!(recovered.wallpaper.max_fps, 50);
    assert!((recovered.wallpaper.aurora_ripple.motion_speed - 1.7).abs() < 1e-6);
    assert_eq!(recovered.wallpaper.remembered_sources.we_workshop_id, "998877");
    assert_eq!(
        recovered.wallpaper.source,
        WallpaperSource::StaticImage {
            path: r"C:\Walls\both.png".to_string()
        }
    );
}

// ============================================================================
// 4. Persistence Across Stage Source Switching (Media <-> None / AuroraRipple)
// ============================================================================

#[test]
fn glass_veil_relief_persists_across_switching_to_none_aurora_and_back_to_media_sources() {
    let mut cfg = populated_config();
    cfg.wallpaper.readability_veil = 0.70;
    cfg.wallpaper.glass_veil_relief = 0.40;

    let sequence = [
        WallpaperSource::None,
        WallpaperSource::AuroraRipple,
        WallpaperSource::StaticImage {
            path: r"C:\Walls\aurora-city.avif".to_string(),
        },
        WallpaperSource::None,
        WallpaperSource::VideoLoop {
            path: r"D:\Clips\night.mp4".to_string(),
        },
        WallpaperSource::AuroraRipple,
        WallpaperSource::WallpaperEngineBaked {
            workshop_id: "2918341201".to_string(),
            baked_video_path: r"D:\WE\baked.mp4".to_string(),
        },
        WallpaperSource::None,
        WallpaperSource::WallpaperEngineLive {
            workshop_id: "2918341201".to_string(),
            scene_title: "Alpine".to_string(),
        },
    ];

    for next_source in sequence {
        let mut next_wp = cfg.wallpaper.clone();
        next_wp.source = next_source.clone();
        cfg.apply_patch(ApogeeConfigPatch {
            wallpaper: Some(next_wp),
            ..Default::default()
        });

        assert_eq!(cfg.wallpaper.source, next_source);
        assert!(
            (cfg.wallpaper.glass_veil_relief - 0.40).abs() < 1e-6,
            "glass_veil_relief must persist after switching to {next_source:?}"
        );
        assert!((cfg.wallpaper.readability_veil - 0.70).abs() < 1e-6);

        // JSON persistence round-trip at every step
        let wire = serde_json::to_string(&cfg).expect("serialize after switch");
        let reparsed = parse_config_json(&wire);
        assert_eq!(reparsed.wallpaper.source, next_source);
        assert!((reparsed.wallpaper.glass_veil_relief - 0.40).abs() < 1e-6);
    }
}

// ============================================================================
// 5. Generated TypeScript Binding Contract
// ============================================================================

#[test]
fn generated_wallpaper_config_ts_exports_glass_veil_relief_number() {
    let wp_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../packages/generated-types/src/WallpaperConfig.ts");
    assert!(
        wp_path.is_file(),
        "expected generated TypeScript binding at {}",
        wp_path.display()
    );
    let content = fs::read_to_string(&wp_path).expect("read WallpaperConfig.ts");
    assert!(
        content.contains("glassVeilRelief: number"),
        "WallpaperConfig.ts must export `glassVeilRelief: number`"
    );
    assert!(
        !content.contains("glass_veil_relief:"),
        "WallpaperConfig.ts must declare camelCase `glassVeilRelief:`, not snake_case `glass_veil_relief:`"
    );
}
