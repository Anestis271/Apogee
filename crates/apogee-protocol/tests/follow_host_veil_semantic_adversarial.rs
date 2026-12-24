use std::fs;
use std::path::PathBuf;

use apogee_protocol::{
    AdaptivePalette, ApogeeConfig, ApogeeConfigPatch, AuroraFrameRate, AuroraRippleConfig,
    CURRENT_SCHEMA_VERSION, ClientMessage, ColorSchemeConfig, ColorThemeMode, ColorThemePreset,
    DaemonCapabilities, I18nConfig, MascotConfig, MotionTier, PaletteTokenSet, ServerMessage,
    SoftGlassConfig, TelemetryConfig, ThemeConfig, TypographyConfig, WallpaperConfig,
    WallpaperSource, WallpaperStatus, WorkbenchConfig, parse_config_json,
};

fn assert_readability_veil_invariants(cfg: &ApogeeConfig, label: &str) {
    let v = cfg.wallpaper.readability_veil;
    assert!(
        v.is_finite(),
        "[{label}] wallpaper.readability_veil must be finite, got {v:?}"
    );
    assert!(
        (0.0..=0.85).contains(&v),
        "[{label}] wallpaper.readability_veil must be within [0.0, 0.85], got {v}"
    );
}

fn populated_non_default_config() -> ApogeeConfig {
    ApogeeConfig {
        schema_version: CURRENT_SCHEMA_VERSION,
        theme: ThemeConfig {
            color_scheme: ColorSchemeConfig {
                mode: ColorThemeMode::FollowHost,
                preset: ColorThemePreset::Nebula,
            },
            motion: MotionTier::Reduced,
            smooth_caret: false,
            streaming_ink_fade: false,
        },
        soft_glass: SoftGlassConfig {
            master_intensity: 2.2,
            pure_white_light: true,
        },
        typography: TypographyConfig {
            prefer_vf_cjk: false,
            use_local_fonts: false,
            mono_family: "JetBrains Mono".to_string(),
            terminal_font_family: None,
        },
        wallpaper: WallpaperConfig {
            source: WallpaperSource::StaticImage {
                path: r"C:\Walls\pixel-city.png".to_string(),
            },
            readability_veil: 0.45,
            glass_veil_relief: 0.0,
            pixelated: true,
            max_fps: 48,
            pause_on_blur: true,
            pause_on_streaming: true,
            aurora_ripple: AuroraRippleConfig {
                frame_rate: AuroraFrameRate::Fps60,
                aurora_intensity: 0.9,
                dot_wave_intensity: 0.7,
                matrix_opacity: 0.6,
                motion_speed: 1.4,
                edge_aurora: true,
                click_ripple: false,
                interactive_hover: false,
            },
            remembered_sources: apogee_protocol::RememberedStageSources {
                static_image_path: r"C:\Walls\pixel-city.png".to_string(),
                video_loop_path: r"D:\Clips\loop.mp4".to_string(),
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
// 1. ColorThemeMode::FollowHost ("follow-host")
// ============================================================================

#[test]
fn color_theme_mode_follow_host_defaults_and_json_roundtrip() {
    // Defaults MUST remain Preset / Prism across all layers
    assert_eq!(ColorThemeMode::default(), ColorThemeMode::Preset);
    assert_eq!(ColorThemePreset::default(), ColorThemePreset::Prism);
    assert_eq!(
        ColorSchemeConfig::default(),
        ColorSchemeConfig {
            mode: ColorThemeMode::Preset,
            preset: ColorThemePreset::Prism,
        }
    );
    let default_cfg = ApogeeConfig::default();
    assert_eq!(default_cfg.theme.color_scheme.mode, ColorThemeMode::Preset);
    assert_eq!(default_cfg.theme.color_scheme.preset, ColorThemePreset::Prism);

    // Exact kebab-case JSON round-trip for all 3 modes
    for (variant, expected_json) in [
        (ColorThemeMode::Preset, "\"preset\""),
        (ColorThemeMode::FollowBackground, "\"follow-background\""),
        (ColorThemeMode::FollowHost, "\"follow-host\""),
    ] {
        let serialized = serde_json::to_string(&variant).expect("serialize ColorThemeMode");
        assert_eq!(serialized, expected_json);
        let decoded: ColorThemeMode =
            serde_json::from_str(&serialized).expect("deserialize ColorThemeMode");
        assert_eq!(decoded, variant);
    }

    // Partial ColorSchemeConfig JSON with only mode="follow-host" keeps default preset=Prism
    let partial_mode: ColorSchemeConfig =
        serde_json::from_str(r#"{"mode": "follow-host"}"#).expect("deserialize partial mode");
    assert_eq!(partial_mode.mode, ColorThemeMode::FollowHost);
    assert_eq!(partial_mode.preset, ColorThemePreset::Prism);

    // Partial ColorSchemeConfig JSON with only preset keeps default mode=Preset
    let partial_preset: ColorSchemeConfig =
        serde_json::from_str(r#"{"preset": "amber"}"#).expect("deserialize partial preset");
    assert_eq!(partial_preset.mode, ColorThemeMode::Preset);
    assert_eq!(partial_preset.preset, ColorThemePreset::Amber);

    // Full ApogeeConfig + parse_config_json round-trip with FollowHost
    let mut cfg = populated_non_default_config();
    cfg.theme.color_scheme = ColorSchemeConfig {
        mode: ColorThemeMode::FollowHost,
        preset: ColorThemePreset::Aurora,
    };
    let wire = serde_json::to_string(&cfg).expect("serialize ApogeeConfig with FollowHost");
    let json_val: serde_json::Value = serde_json::from_str(&wire).expect("parse wire JSON");
    assert_eq!(
        json_val["theme"]["colorScheme"]["mode"].as_str(),
        Some("follow-host")
    );
    assert_eq!(
        json_val["theme"]["colorScheme"]["preset"].as_str(),
        Some("aurora")
    );
    let reparsed = parse_config_json(&wire);
    assert_eq!(reparsed.theme.color_scheme, cfg.theme.color_scheme);
    assert_eq!(reparsed, cfg);

    // ServerMessage::Welcome and ConfigUpdated round-trip carrying FollowHost
    let welcome = ServerMessage::Welcome {
        daemon_version: "0.4.0".to_string(),
        boot_epoch: 1700000000,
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
    let welcome_json = serde_json::to_string(&welcome).expect("serialize Welcome");
    let welcome_decoded: ServerMessage =
        serde_json::from_str(&welcome_json).expect("deserialize Welcome");
    match welcome_decoded {
        ServerMessage::Welcome { config, .. } => {
            assert_eq!(config.theme.color_scheme.mode, ColorThemeMode::FollowHost);
            assert_eq!(config.theme.color_scheme.preset, ColorThemePreset::Aurora);
        }
        other => panic!("expected Welcome, got {other:?}"),
    }

    let updated = ServerMessage::ConfigUpdated {
        config: cfg.clone(),
        revision: 42,
    };
    let updated_json = serde_json::to_string(&updated).expect("serialize ConfigUpdated");
    let updated_decoded: ServerMessage =
        serde_json::from_str(&updated_json).expect("deserialize ConfigUpdated");
    match updated_decoded {
        ServerMessage::ConfigUpdated { config, revision } => {
            assert_eq!(revision, 42);
            assert_eq!(config.theme.color_scheme.mode, ColorThemeMode::FollowHost);
        }
        other => panic!("expected ConfigUpdated, got {other:?}"),
    }
}

#[test]
fn color_theme_mode_apply_patch_all_transitions_preserve_siblings_and_preset() {
    let mut cfg = populated_non_default_config();
    cfg.theme.color_scheme = ColorSchemeConfig {
        mode: ColorThemeMode::Preset,
        preset: ColorThemePreset::Cobalt,
    };

    let expected_soft_glass = cfg.soft_glass.clone();
    let expected_typography = cfg.typography.clone();
    let expected_wallpaper = cfg.wallpaper.clone();
    let expected_mascot = cfg.mascot.clone();
    let expected_i18n = cfg.i18n.clone();
    let expected_telemetry = cfg.telemetry.clone();
    let expected_workbench = cfg.workbench.clone();

    // Traverse EVERY directed edge in the 3-state graph:
    // Preset -> FollowHost -> FollowBackground -> FollowHost -> Preset -> FollowBackground -> Preset -> FollowHost -> FollowHost
    let transition_sequence = [
        (ColorThemeMode::FollowHost, ColorThemePreset::Cobalt),
        (ColorThemeMode::FollowBackground, ColorThemePreset::Cobalt),
        (ColorThemeMode::FollowHost, ColorThemePreset::Amber),
        (ColorThemeMode::Preset, ColorThemePreset::Amber),
        (ColorThemeMode::FollowBackground, ColorThemePreset::Mono),
        (ColorThemeMode::Preset, ColorThemePreset::Prism),
        (ColorThemeMode::FollowHost, ColorThemePreset::Nebula),
        (ColorThemeMode::FollowHost, ColorThemePreset::Aurora),
    ];

    for (idx, (next_mode, next_preset)) in transition_sequence.into_iter().enumerate() {
        // Alternate direct Rust apply_patch and wire ClientMessage::PatchConfig JSON deserialization
        if idx % 2 == 0 {
            cfg.apply_patch(ApogeeConfigPatch {
                theme: Some(ThemeConfig {
                    color_scheme: ColorSchemeConfig {
                        mode: next_mode,
                        preset: next_preset,
                    },
                    ..cfg.theme.clone()
                }),
                ..Default::default()
            });
        } else {
            let mode_str = match next_mode {
                ColorThemeMode::Preset => "preset",
                ColorThemeMode::FollowBackground => "follow-background",
                ColorThemeMode::FollowHost => "follow-host",
            };
            let preset_str = match next_preset {
                ColorThemePreset::Prism => "prism",
                ColorThemePreset::Aurora => "aurora",
                ColorThemePreset::Cobalt => "cobalt",
                ColorThemePreset::Nebula => "nebula",
                ColorThemePreset::Amber => "amber",
                ColorThemePreset::Mono => "mono",
            };
            let wire = serde_json::json!({
                "type": "patch_config",
                "patch": {
                    "theme": {
                        "colorScheme": {
                            "mode": mode_str,
                            "preset": preset_str
                        },
                        "motion": "reduced",
                        "smoothCaret": false,
                        "streamingInkFade": false
                    }
                }
            });
            let msg: ClientMessage =
                serde_json::from_value(wire).expect("deserialize wire PatchConfig");
            match msg {
                ClientMessage::PatchConfig { patch } => cfg.apply_patch(patch),
                other => panic!("expected PatchConfig, got {other:?}"),
            }
        }

        assert_eq!(
            cfg.theme.color_scheme.mode, next_mode,
            "transition step {idx} failed mode assertion"
        );
        assert_eq!(
            cfg.theme.color_scheme.preset, next_preset,
            "transition step {idx} failed preset assertion"
        );
        assert_eq!(cfg.soft_glass, expected_soft_glass);
        assert_eq!(cfg.typography, expected_typography);
        assert_eq!(cfg.wallpaper, expected_wallpaper);
        assert_eq!(cfg.mascot, expected_mascot);
        assert_eq!(cfg.i18n, expected_i18n);
        assert_eq!(cfg.telemetry, expected_telemetry);
        assert_eq!(cfg.workbench, expected_workbench);
    }
}

#[test]
fn color_theme_mode_malformed_values_rejected_by_serde_and_recovered_by_parse_config_json() {
    let malformed_modes = [
        serde_json::json!("follow_host"),
        serde_json::json!("followHost"),
        serde_json::json!("FollowHost"),
        serde_json::json!("FOLLOW-HOST"),
        serde_json::json!("follow-host "),
        serde_json::json!(" follow-host"),
        serde_json::json!("host"),
        serde_json::json!("native"),
        serde_json::json!("auto"),
        serde_json::json!(""),
        serde_json::json!(null),
        serde_json::json!(0),
        serde_json::json!(1),
        serde_json::json!(true),
        serde_json::json!(false),
        serde_json::json!({}),
        serde_json::json!([]),
        serde_json::json!(["follow-host"]),
    ];

    for bad_mode in &malformed_modes {
        assert!(
            serde_json::from_value::<ColorThemeMode>(bad_mode.clone()).is_err(),
            "ColorThemeMode must reject malformed value {bad_mode}"
        );

        let raw = serde_json::json!({
            "schemaVersion": 4,
            "theme": {
                "colorScheme": {
                    "mode": bad_mode,
                    "preset": "aurora"
                },
                "motion": "off",
                "smoothCaret": false
            },
            "softGlass": {
                "masterIntensity": 2.4,
                "pureWhiteLight": true
            },
            "typography": {
                "preferVfCjk": false,
                "useLocalFonts": false,
                "monoFamily": "Cascadia Code"
            },
            "wallpaper": {
                "source": { "kind": "static-image", "path": "C:/Walls/ok.png" },
                "readabilityVeil": 0.55,
                "pixelated": true,
                "maxFps": 45
            },
            "mascot": { "enabled": true, "variant": "kestrel" },
            "i18n": { "enabled": false, "locale": "ja-JP", "localizeSwarm": false },
            "telemetry": { "enabled": false },
            "workbench": { "chatMode": true }
        });

        let cfg = parse_config_json(&raw.to_string());
        // Theme recovers cleanly to default Preset / Prism
        assert_eq!(
            cfg.theme,
            ThemeConfig::default(),
            "malformed mode {bad_mode} must recover theme section to default"
        );
        assert_eq!(cfg.theme.color_scheme.mode, ColorThemeMode::Preset);
        assert_eq!(cfg.theme.color_scheme.preset, ColorThemePreset::Prism);

        // ALL sibling sections MUST survive intact
        assert!((cfg.soft_glass.master_intensity - 2.4).abs() < 1e-6);
        assert!(cfg.soft_glass.pure_white_light);
        assert_eq!(cfg.typography.mono_family, "Cascadia Code");
        assert!(!cfg.typography.prefer_vf_cjk);
        assert!((cfg.wallpaper.readability_veil - 0.55).abs() < 1e-6);
        assert!(cfg.wallpaper.pixelated);
        assert_eq!(cfg.wallpaper.max_fps, 45);
        assert!(cfg.mascot.enabled);
        assert_eq!(cfg.i18n.locale, "ja-JP");
        assert!(!cfg.telemetry.enabled);
        assert!(cfg.workbench.chat_mode);
    }

    // Malformed preset alongside valid mode="follow-host" also recovers theme cleanly without dropping siblings
    let bad_preset = serde_json::json!({
        "schemaVersion": 4,
        "theme": {
            "colorScheme": { "mode": "follow-host", "preset": "nonexistent-preset" }
        },
        "wallpaper": {
            "source": { "kind": "none" },
            "readabilityVeil": 0.55,
            "pixelated": true
        }
    });
    let recovered_preset = parse_config_json(&bad_preset.to_string());
    assert_eq!(recovered_preset.theme, ThemeConfig::default());
    assert!((recovered_preset.wallpaper.readability_veil - 0.55).abs() < 1e-6);
    assert!(recovered_preset.wallpaper.pixelated);
}

#[test]
fn wallpaper_veil_and_pixelated_persist_across_non_media_sources_and_old_schema_versions() {
    for src in [
        serde_json::json!({ "kind": "none" }),
        serde_json::json!({ "kind": "aurora-ripple" }),
    ] {
        let raw = serde_json::json!({
            "schemaVersion": 3,
            "theme": { "colorScheme": { "mode": "follow-host", "preset": "mono" } },
            "wallpaper": {
                "source": src,
                "opacity": 0.9,
                "readabilityVeil": 0.60,
                "pixelated": true
            }
        });
        let cfg = parse_config_json(&raw.to_string());
        assert_eq!(cfg.schema_version, CURRENT_SCHEMA_VERSION);
        assert_eq!(cfg.theme.color_scheme.mode, ColorThemeMode::FollowHost);
        assert_eq!(cfg.theme.color_scheme.preset, ColorThemePreset::Mono);
        assert!((cfg.wallpaper.readability_veil - 0.60).abs() < 1e-6);
        assert!(cfg.wallpaper.pixelated);
    }
}

// ============================================================================
// 2. WallpaperConfig.readability_veil & pixelated + legacy "opacity" ignore
// ============================================================================

#[test]
fn wallpaper_readability_veil_and_pixelated_defaults() {
    let wp = WallpaperConfig::default();
    assert_eq!(wp.readability_veil, 0.0);
    assert!(!wp.pixelated);

    let cfg = ApogeeConfig::default();
    assert_eq!(cfg.wallpaper.readability_veil, 0.0);
    assert!(!cfg.wallpaper.pixelated);

    // Empty JSON object produces exact defaults
    let empty_cfg = parse_config_json("{}");
    assert_eq!(empty_cfg.wallpaper.readability_veil, 0.0);
    assert!(!empty_cfg.wallpaper.pixelated);

    // Serialized JSON uses camelCase readabilityVeil + pixelated and NEVER emits legacy opacity
    let val = serde_json::to_value(&cfg).expect("serialize default ApogeeConfig");
    let wp_obj = val["wallpaper"]
        .as_object()
        .expect("wallpaper must be object");
    assert_eq!(wp_obj.get("readabilityVeil").and_then(|v| v.as_f64()), Some(0.0));
    assert_eq!(wp_obj.get("pixelated").and_then(|v| v.as_bool()), Some(false));
    assert!(
        !wp_obj.contains_key("opacity"),
        "legacy `opacity` key must never be serialized on WallpaperConfig"
    );
    assert!(
        !wp_obj.contains_key("readability_veil"),
        "snake_case `readability_veil` must never be serialized on WallpaperConfig"
    );
}

#[test]
fn wallpaper_readability_veil_clamping_and_adversarial_values_via_apply_patch() {
    // Exhaustive finite, signed-zero, out-of-range, and non-finite inputs
    let cases: &[(&str, f32, f32)] = &[
        ("neg-zero", -0.0_f32, 0.0),
        ("neg-999", -999.0_f32, 0.0),
        ("neg-tiny", -1e-7_f32, 0.0),
        ("exact-zero", 0.0_f32, 0.0),
        ("mid-0.55", 0.55_f32, 0.55),
        ("exact-max-0.85", 0.85_f32, 0.85),
        ("just-above-max-0.8501", 0.8501_f32, 0.85),
        ("one", 1.0_f32, 0.85),
        ("1e9", 1e9_f32, 0.85),
        ("f32-max", f32::MAX, 0.85),
        ("f32-min", f32::MIN, 0.0),
        ("nan", f32::NAN, 0.0),
        ("neg-nan", -f32::NAN, 0.0),
        ("neg-inf", f32::NEG_INFINITY, 0.0),
        // Consistent with clamp_range across master_intensity / aurora_ripple and protocol_adversarial.rs:
        // +INFINITY clamps to the upper bound 0.85 (finite, strictly inside [0.0, 0.85]).
        ("pos-inf", f32::INFINITY, 0.85),
    ];

    for &(label, input, expected) in cases {
        let mut cfg = populated_non_default_config();
        let mut next_wp = cfg.wallpaper.clone();
        next_wp.readability_veil = input;

        cfg.apply_patch(ApogeeConfigPatch {
            wallpaper: Some(next_wp),
            ..Default::default()
        });

        assert_readability_veil_invariants(&cfg, label);
        assert!(
            (cfg.wallpaper.readability_veil - expected).abs() < 1e-6,
            "[{label}] apply_patch(readability_veil={input:?}) -> {}, expected {expected}",
            cfg.wallpaper.readability_veil
        );
        // Sibling wallpaper fields and non-wallpaper sections remain untouched
        assert!(cfg.wallpaper.pixelated);
        assert_eq!(cfg.wallpaper.max_fps, 48);
        assert_eq!(cfg.theme.color_scheme.mode, ColorThemeMode::FollowHost);
        assert!((cfg.soft_glass.master_intensity - 2.2).abs() < 1e-6);

        // sanitize() is idempotent
        let snap = cfg.wallpaper.readability_veil;
        cfg.sanitize();
        assert_eq!(cfg.wallpaper.readability_veil, snap);
    }
}

#[test]
fn wallpaper_readability_veil_clamping_and_adversarial_values_via_parse_config_json() {
    // 1. Valid JSON numeric values (including -0.0, 1e9, 1e308/+inf overflow, -1e308/-inf overflow)
    let numeric_cases: &[(&str, &str, f32)] = &[
        ("neg-zero", "-0.0", 0.0),
        ("neg-999", "-999.0", 0.0),
        ("exact-zero", "0.0", 0.0),
        ("mid-0.55", "0.55", 0.55),
        ("exact-max-0.85", "0.85", 0.85),
        ("just-above-max-0.8501", "0.8501", 0.85),
        ("one", "1.0", 0.85),
        ("1e9", "1e9", 0.85),
        ("f32-overflow-pos-inf", "1e308", 0.85),
        ("f32-overflow-neg-inf", "-1e308", 0.0),
    ];

    for &(label, raw_num, expected) in numeric_cases {
        let raw = format!(
            r#"{{
                "schemaVersion": 4,
                "theme": {{ "colorScheme": {{ "mode": "follow-host", "preset": "amber" }} }},
                "wallpaper": {{
                    "source": {{ "kind": "static-image", "path": "C:/bg.png" }},
                    "readabilityVeil": {raw_num},
                    "pixelated": true,
                    "maxFps": 45
                }}
            }}"#
        );
        let cfg = parse_config_json(&raw);
        assert_readability_veil_invariants(&cfg, label);
        assert!(
            (cfg.wallpaper.readability_veil - expected).abs() < 1e-6,
            "[{label}] parse_config_json(readabilityVeil={raw_num}) -> {}, expected {expected}",
            cfg.wallpaper.readability_veil
        );
        assert!(cfg.wallpaper.pixelated);
        assert_eq!(cfg.wallpaper.max_fps, 45);
        assert_eq!(cfg.theme.color_scheme.mode, ColorThemeMode::FollowHost);
    }

    // 2. Non-standard JSON tokens (NaN, Infinity, +Infinity, -Infinity, +inf, -inf, f64 overflow 1e400)
    //    must recover cleanly to default 0.0 without panicking
    for non_json_token in [
        "NaN",
        "+Infinity",
        "-Infinity",
        "Infinity",
        "+inf",
        "-inf",
        "1e400",
        "-1e400",
    ] {
        let raw = format!(
            r#"{{"schemaVersion": 4, "wallpaper": {{"readabilityVeil": {non_json_token}}}}}"#
        );
        let cfg = parse_config_json(&raw);
        assert_readability_veil_invariants(&cfg, non_json_token);
        assert_eq!(
            cfg.wallpaper.readability_veil, 0.0,
            "non-JSON token {non_json_token} must recover readability_veil to default 0.0"
        );
    }

    // 3. Stringified non-finite / wrong-type values inside valid JSON recover wallpaper to default 0.0
    //    while preserving all valid sibling root sections
    for bad_val in [
        serde_json::json!("NaN"),
        serde_json::json!("+inf"),
        serde_json::json!("-inf"),
        serde_json::json!("Infinity"),
        serde_json::json!("-Infinity"),
        serde_json::json!("0.55"),
        serde_json::json!(null),
        serde_json::json!(true),
        serde_json::json!({}),
        serde_json::json!([]),
    ] {
        let raw = serde_json::json!({
            "schemaVersion": 4,
            "theme": { "colorScheme": { "mode": "follow-host", "preset": "cobalt" } },
            "softGlass": { "masterIntensity": 2.0, "pureWhiteLight": true },
            "wallpaper": {
                "source": { "kind": "static-image", "path": "C:/bg.png" },
                "readabilityVeil": bad_val,
                "pixelated": true
            }
        });
        let cfg = parse_config_json(&raw.to_string());
        assert_readability_veil_invariants(&cfg, &bad_val.to_string());
        assert_eq!(
            cfg.wallpaper.readability_veil, 0.0,
            "malformed readabilityVeil={bad_val} must recover to default 0.0"
        );
        assert_eq!(cfg.theme.color_scheme.mode, ColorThemeMode::FollowHost);
        assert_eq!(cfg.theme.color_scheme.preset, ColorThemePreset::Cobalt);
        assert!((cfg.soft_glass.master_intensity - 2.0).abs() < 1e-6);
        assert!(cfg.soft_glass.pure_white_light);
    }
}

#[test]
fn legacy_wallpaper_opacity_is_silently_ignored_without_poisoning_readability_veil_or_siblings() {
    let legacy_opacity_values = [
        serde_json::json!(0.0),
        serde_json::json!(0.25),
        serde_json::json!(0.5),
        serde_json::json!(0.85),
        serde_json::json!(1.0),
        serde_json::json!(-999.0),
        serde_json::json!(9999.0),
        serde_json::json!("0.5"),
        serde_json::json!("corrupt-string"),
        serde_json::json!(null),
        serde_json::json!(true),
        serde_json::json!(false),
        serde_json::json!({ "nested": 0.3 }),
        serde_json::json!([0.5, 1.0]),
    ];

    for legacy_opacity in &legacy_opacity_values {
        // Case A: legacy `opacity` present alongside explicit `readabilityVeil`
        let with_veil = serde_json::json!({
            "schemaVersion": 4,
            "theme": { "colorScheme": { "mode": "follow-host", "preset": "aurora" } },
            "softGlass": { "masterIntensity": 1.9, "pureWhiteLight": true },
            "wallpaper": {
                "source": { "kind": "static-image", "path": "C:/Walls/hero.avif" },
                "opacity": legacy_opacity,
                "readabilityVeil": 0.35,
                "pixelated": true,
                "maxFps": 42,
                "pauseOnBlur": true,
                "pauseOnStreaming": true,
                "auroraRipple": {
                    "frameRate": "60",
                    "auroraIntensity": 0.85
                }
            }
        });
        let cfg_a = parse_config_json(&with_veil.to_string());
        assert_readability_veil_invariants(&cfg_a, "legacy-opacity-with-veil");
        assert!(
            (cfg_a.wallpaper.readability_veil - 0.35).abs() < 1e-6,
            "legacy opacity={legacy_opacity} must not alter explicit readabilityVeil 0.35, got {}",
            cfg_a.wallpaper.readability_veil
        );
        assert!(cfg_a.wallpaper.pixelated);
        assert_eq!(cfg_a.wallpaper.max_fps, 42);
        assert!(cfg_a.wallpaper.pause_on_blur);
        assert!(cfg_a.wallpaper.pause_on_streaming);
        assert_eq!(cfg_a.wallpaper.aurora_ripple.frame_rate, AuroraFrameRate::Fps60);
        assert!((cfg_a.wallpaper.aurora_ripple.aurora_intensity - 0.85).abs() < 1e-6);
        assert_eq!(
            cfg_a.wallpaper.source,
            WallpaperSource::StaticImage {
                path: "C:/Walls/hero.avif".to_string()
            }
        );
        assert_eq!(cfg_a.theme.color_scheme.mode, ColorThemeMode::FollowHost);
        assert!((cfg_a.soft_glass.master_intensity - 1.9).abs() < 1e-6);

        // Case B: legacy `opacity` present WITHOUT `readabilityVeil` -> readability_veil MUST stay 0.0
        let without_veil = serde_json::json!({
            "schemaVersion": 4,
            "wallpaper": {
                "source": { "kind": "video-loop", "path": "D:/loop.mp4" },
                "opacity": legacy_opacity,
                "pixelated": true,
                "maxFps": 36
            }
        });
        let cfg_b = parse_config_json(&without_veil.to_string());
        assert_readability_veil_invariants(&cfg_b, "legacy-opacity-without-veil");
        assert_eq!(
            cfg_b.wallpaper.readability_veil, 0.0,
            "legacy opacity={legacy_opacity} must NEVER map into or poison readability_veil"
        );
        assert!(cfg_b.wallpaper.pixelated);
        assert_eq!(cfg_b.wallpaper.max_fps, 36);
        assert_eq!(
            cfg_b.wallpaper.source,
            WallpaperSource::VideoLoop {
                path: "D:/loop.mp4".to_string()
            }
        );

        // Case C: direct WallpaperConfig and ClientMessage::PatchConfig serde also ignore `opacity`
        let direct_wp: WallpaperConfig = serde_json::from_value(serde_json::json!({
            "source": { "kind": "static-image", "path": "C:/a.png" },
            "opacity": legacy_opacity,
            "readabilityVeil": 0.25,
            "pixelated": true
        }))
        .expect("WallpaperConfig with legacy opacity must deserialize cleanly");
        assert!((direct_wp.readability_veil - 0.25).abs() < 1e-6);
        assert!(direct_wp.pixelated);

        let patch_msg: ClientMessage = serde_json::from_value(serde_json::json!({
            "type": "patch_config",
            "patch": {
                "wallpaper": {
                    "source": { "kind": "static-image", "path": "C:/b.png" },
                    "opacity": legacy_opacity,
                    "readabilityVeil": 0.65,
                    "pixelated": false
                }
            }
        }))
        .expect("PatchConfig carrying legacy opacity must deserialize cleanly");
        let mut patched = ApogeeConfig::default();
        match patch_msg {
            ClientMessage::PatchConfig { patch } => patched.apply_patch(patch),
            other => panic!("expected PatchConfig, got {other:?}"),
        }
        assert!((patched.wallpaper.readability_veil - 0.65).abs() < 1e-6);
        assert!(!patched.wallpaper.pixelated);
    }
}

#[test]
fn wallpaper_pixelated_roundtrip_toggle_and_malformed_type_recovery() {
    // 1. Boolean round-trip for both false and true via serde, parse_config_json, and apply_patch
    for flag in [false, true] {
        let mut cfg = ApogeeConfig::default();
        cfg.wallpaper.source = WallpaperSource::StaticImage {
            path: "C:/pixel.png".to_string(),
        };
        cfg.wallpaper.readability_veil = 0.2;
        cfg.wallpaper.pixelated = flag;

        let json = serde_json::to_string(&cfg).expect("serialize config with pixelated");
        let reparsed = parse_config_json(&json);
        assert_eq!(reparsed.wallpaper.pixelated, flag);
        assert!((reparsed.wallpaper.readability_veil - 0.2).abs() < 1e-6);

        let mut target = ApogeeConfig::default();
        target.wallpaper.pixelated = !flag;
        target.apply_patch(ApogeeConfigPatch {
            wallpaper: Some(cfg.wallpaper.clone()),
            ..Default::default()
        });
        assert_eq!(target.wallpaper.pixelated, flag);
    }

    // 2. Malformed non-boolean types for `pixelated` must be rejected by WallpaperConfig serde
    //    and recovered cleanly to default `false` by parse_config_json without dropping sibling sections
    let bad_pixelated_values = [
        serde_json::json!("true"),
        serde_json::json!("false"),
        serde_json::json!("1"),
        serde_json::json!("yes"),
        serde_json::json!(1),
        serde_json::json!(0),
        serde_json::json!(-1),
        serde_json::json!(1.5),
        serde_json::json!(null),
        serde_json::json!({}),
        serde_json::json!([]),
        serde_json::json!([true]),
    ];

    for bad_val in &bad_pixelated_values {
        assert!(
            serde_json::from_value::<WallpaperConfig>(serde_json::json!({
                "pixelated": bad_val
            }))
            .is_err(),
            "WallpaperConfig serde must reject non-bool pixelated={bad_val}"
        );

        let raw = serde_json::json!({
            "schemaVersion": 4,
            "theme": { "colorScheme": { "mode": "follow-host", "preset": "nebula" } },
            "softGlass": { "masterIntensity": 1.85, "pureWhiteLight": true },
            "typography": { "monoFamily": "Cascadia Code" },
            "wallpaper": {
                "source": { "kind": "static-image", "path": "C:/art.png" },
                "readabilityVeil": 0.4,
                "pixelated": bad_val
            },
            "i18n": { "enabled": true, "locale": "zh-CN" }
        });
        let cfg = parse_config_json(&raw.to_string());
        assert!(
            !cfg.wallpaper.pixelated,
            "malformed pixelated={bad_val} must recover to default false"
        );
        assert_readability_veil_invariants(&cfg, &format!("bad-pixelated-{bad_val}"));
        // Valid sibling sections survive intact
        assert_eq!(cfg.theme.color_scheme.mode, ColorThemeMode::FollowHost);
        assert_eq!(cfg.theme.color_scheme.preset, ColorThemePreset::Nebula);
        assert!((cfg.soft_glass.master_intensity - 1.85).abs() < 1e-6);
        assert!(cfg.soft_glass.pure_white_light);
        assert_eq!(cfg.typography.mono_family, "Cascadia Code");
        assert_eq!(cfg.i18n.locale, "zh-CN");
    }
}

// ============================================================================
// 3. PaletteTokenSet WCAG-AA semantic tokens serde & camelCase contract
// ============================================================================

#[test]
fn palette_token_set_deserializes_with_omitted_semantic_fields_and_serializes_camel_case() {
    // 1. Legacy/minimal JSON omitting ALL 5 semantic tokens AND uiGradientStops succeeds cleanly
    let omitted_all = serde_json::json!({
        "zoneA": "#12141a",
        "zoneB": "#1b1e27",
        "elevated": "#232733",
        "ink": "#eef1f6",
        "inkMuted": "#a4adbe",
        "accent": "#5b8cff",
        "onAccent": "#090a0d",
        "accentSoft": "rgba(91, 140, 255, 0.16)",
        "hairline": "rgba(255, 255, 255, 0.08)",
        "hairlineStrong": "rgba(255, 255, 255, 0.16)",
        "gradientStart": "#5b8cff",
        "gradientEnd": "#7fa8ff"
    });
    let decoded_omitted: PaletteTokenSet = serde_json::from_value(omitted_all.clone())
        .expect("PaletteTokenSet must deserialize when all semantic fields are omitted");
    assert_eq!(decoded_omitted.zone_a, "#12141a");
    assert_eq!(decoded_omitted.zone_b, "#1b1e27");
    assert_eq!(decoded_omitted.accent, "#5b8cff");
    assert_eq!(decoded_omitted.success, "");
    assert_eq!(decoded_omitted.warning, "");
    assert_eq!(decoded_omitted.error, "");
    assert_eq!(decoded_omitted.link, "");
    assert_eq!(decoded_omitted.code_foreground, "");
    assert!(decoded_omitted.ui_gradient_stops.is_empty());

    // 2. Partial omission (only subset provided) preserves provided tokens and defaults the rest
    let partial_semantic = serde_json::json!({
        "zoneA": "#12141a",
        "zoneB": "#1b1e27",
        "elevated": "#232733",
        "ink": "#eef1f6",
        "inkMuted": "#a4adbe",
        "accent": "#5b8cff",
        "onAccent": "#090a0d",
        "accentSoft": "rgba(91, 140, 255, 0.16)",
        "hairline": "rgba(255, 255, 255, 0.08)",
        "hairlineStrong": "rgba(255, 255, 255, 0.16)",
        "gradientStart": "#5b8cff",
        "gradientEnd": "#7fa8ff",
        "success": "#42d98e",
        "codeForeground": "#d7e3ff"
    });
    let decoded_partial: PaletteTokenSet = serde_json::from_value(partial_semantic)
        .expect("PaletteTokenSet must deserialize with partial semantic fields");
    assert_eq!(decoded_partial.success, "#42d98e");
    assert_eq!(decoded_partial.warning, "");
    assert_eq!(decoded_partial.error, "");
    assert_eq!(decoded_partial.link, "");
    assert_eq!(decoded_partial.code_foreground, "#d7e3ff");

    // 3. Snake-case `code_foreground` MUST NOT bind to `code_foreground` (enforces camelCase wire contract)
    let snake_case_attempt = serde_json::json!({
        "zoneA": "#12141a",
        "zoneB": "#1b1e27",
        "elevated": "#232733",
        "ink": "#eef1f6",
        "inkMuted": "#a4adbe",
        "accent": "#5b8cff",
        "onAccent": "#090a0d",
        "accentSoft": "rgba(91, 140, 255, 0.16)",
        "hairline": "rgba(255, 255, 255, 0.08)",
        "hairlineStrong": "rgba(255, 255, 255, 0.16)",
        "gradientStart": "#5b8cff",
        "gradientEnd": "#7fa8ff",
        "code_foreground": "#ff00ff"
    });
    let decoded_snake: PaletteTokenSet = serde_json::from_value(snake_case_attempt)
        .expect("unknown snake_case field ignored cleanly");
    assert_eq!(
        decoded_snake.code_foreground, "",
        "snake_case `code_foreground` must not deserialize into camelCase `codeForeground`"
    );

    // 4. Populated PaletteTokenSet serializes exact camelCase `codeForeground` + semantic fields
    let full = PaletteTokenSet {
        zone_a: "#12141a".to_string(),
        zone_b: "#1b1e27".to_string(),
        elevated: "#232733".to_string(),
        ink: "#eef1f6".to_string(),
        ink_muted: "#a4adbe".to_string(),
        accent: "#5b8cff".to_string(),
        on_accent: "#090a0d".to_string(),
        accent_soft: "rgba(91, 140, 255, 0.16)".to_string(),
        hairline: "rgba(255, 255, 255, 0.08)".to_string(),
        hairline_strong: "rgba(255, 255, 255, 0.16)".to_string(),
        gradient_start: "#5b8cff".to_string(),
        gradient_end: "#7fa8ff".to_string(),
        success: "#42d98e".to_string(),
        warning: "#f5b041".to_string(),
        error: "#f87171".to_string(),
        link: "#73a0ff".to_string(),
        code_foreground: "#d7e3ff".to_string(),
        ui_gradient_stops: vec![
            "#ff6b8b".to_string(),
            "#ffca64".to_string(),
            "#88f27a".to_string(),
            "#4de8e0".to_string(),
            "#6e9bff".to_string(),
            "#d97bff".to_string(),
        ],
    };

    let serialized_val = serde_json::to_value(&full).expect("serialize full PaletteTokenSet");
    let obj = serialized_val
        .as_object()
        .expect("PaletteTokenSet must serialize as JSON object");
    assert_eq!(obj.get("success").and_then(|v| v.as_str()), Some("#42d98e"));
    assert_eq!(obj.get("warning").and_then(|v| v.as_str()), Some("#f5b041"));
    assert_eq!(obj.get("error").and_then(|v| v.as_str()), Some("#f87171"));
    assert_eq!(obj.get("link").and_then(|v| v.as_str()), Some("#73a0ff"));
    assert_eq!(
        obj.get("codeForeground").and_then(|v| v.as_str()),
        Some("#d7e3ff")
    );
    assert!(
        !obj.contains_key("code_foreground"),
        "PaletteTokenSet must serialize `codeForeground`, never `code_foreground`"
    );

    let roundtripped: PaletteTokenSet =
        serde_json::from_value(serialized_val).expect("roundtrip full PaletteTokenSet");
    assert_eq!(roundtripped, full);

    // 5. ServerMessage::AdaptivePaletteUpdated wire round-trip (both full and omitted-semantics)
    let legacy_msg_json = serde_json::json!({
        "type": "adaptive_palette_updated",
        "palette": {
            "dark": omitted_all,
            "light": omitted_all
        }
    });
    let legacy_msg: ServerMessage = serde_json::from_value(legacy_msg_json)
        .expect("AdaptivePaletteUpdated with omitted semantic fields must deserialize");
    match legacy_msg {
        ServerMessage::AdaptivePaletteUpdated { palette } => {
            assert_eq!(palette.dark.code_foreground, "");
            assert_eq!(palette.light.success, "");
            assert!(palette.light_stops.is_empty());
            assert!(!palette.is_monochrome);
        }
        other => panic!("expected AdaptivePaletteUpdated, got {other:?}"),
    }

    let full_msg = ServerMessage::AdaptivePaletteUpdated {
        palette: AdaptivePalette {
            dark: full.clone(),
            light: full.clone(),
            light_stops: full.ui_gradient_stops.clone(),
            is_monochrome: false,
        },
    };
    let full_wire = serde_json::to_string(&full_msg).expect("serialize AdaptivePaletteUpdated");
    assert!(full_wire.contains("\"codeForeground\""));
    assert!(!full_wire.contains("\"code_foreground\""));
    let full_decoded: ServerMessage =
        serde_json::from_str(&full_wire).expect("deserialize AdaptivePaletteUpdated");
    match full_decoded {
        ServerMessage::AdaptivePaletteUpdated { palette } => {
            assert_eq!(palette.dark, full);
            assert_eq!(palette.light, full);
        }
        other => panic!("expected AdaptivePaletteUpdated, got {other:?}"),
    }
}

#[test]
fn generated_ts_bindings_reflect_follow_host_veil_pixelated_and_semantic_tokens() {
    let gen_dir =
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../packages/generated-types/src");
    if !gen_dir.is_dir() {
        return;
    }

    let mode_path = gen_dir.join("ColorThemeMode.ts");
    if mode_path.is_file() {
        let mode_ts = fs::read_to_string(&mode_path).expect("read ColorThemeMode.ts");
        assert!(
            mode_ts.contains("\"follow-host\""),
            "ColorThemeMode.ts must include \"follow-host\""
        );
    }

    let wp_path = gen_dir.join("WallpaperConfig.ts");
    if wp_path.is_file() {
        let wp_ts = fs::read_to_string(&wp_path).expect("read WallpaperConfig.ts");
        assert!(
            wp_ts.contains("readabilityVeil: number"),
            "WallpaperConfig.ts must declare readabilityVeil: number"
        );
        assert!(
            wp_ts.contains("pixelated: boolean"),
            "WallpaperConfig.ts must declare pixelated: boolean"
        );
        assert!(
            !wp_ts.contains("opacity:"),
            "WallpaperConfig.ts must not expose removed legacy opacity field"
        );
    }

    let pal_path = gen_dir.join("PaletteTokenSet.ts");
    if pal_path.is_file() {
        let pal_ts = fs::read_to_string(&pal_path).expect("read PaletteTokenSet.ts");
        for field in [
            "success: string",
            "warning: string",
            "error: string",
            "link: string",
            "codeForeground: string",
        ] {
            assert!(
                pal_ts.contains(field),
                "PaletteTokenSet.ts missing expected field `{field}`"
            );
        }
        assert!(
            !pal_ts.contains("code_foreground"),
            "PaletteTokenSet.ts must use camelCase codeForeground"
        );
    }
}
