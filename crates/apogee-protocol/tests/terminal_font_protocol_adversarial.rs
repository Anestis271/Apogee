use apogee_protocol::{
    ApogeeConfig, ApogeeConfigPatch, CURRENT_SCHEMA_VERSION, ClientMessage, ColorThemeMode,
    ColorThemePreset, DaemonCapabilities, ServerMessage, TypographyConfig, WallpaperStatus,
    parse_config_json,
};

fn assert_terminal_font_protocol_invariants(val: &Option<String>, label: &str) {
    if let Some(s) = val {
        assert!(
            !s.is_empty(),
            "[{label}] sanitized terminal_font_family Some(_) must not be empty"
        );
        assert_eq!(
            s.as_str(),
            s.trim(),
            "[{label}] sanitized terminal_font_family must be trimmed: {s:?}"
        );
        assert!(
            !s.bytes().any(|b| b < 0x20 || b == 0x7f),
            "[{label}] sanitized terminal_font_family must not contain control chars: {s:?}"
        );
        assert!(
            s.chars().count() <= 512,
            "[{label}] sanitized terminal_font_family must stay bounded, got {} chars",
            s.chars().count()
        );
    }
}

#[test]
fn typography_terminal_font_family_defaults_and_skip_serializing_when_none() {
    let default_typo = TypographyConfig::default();
    assert_eq!(default_typo.terminal_font_family, None);

    let default_cfg = ApogeeConfig::default();
    assert_eq!(default_cfg.typography.terminal_font_family, None);

    // When None, key MUST be omitted from JSON (skip_serializing_if = "Option::is_none")
    let val = serde_json::to_value(&default_cfg).expect("serialize default ApogeeConfig");
    let typo_obj = val["typography"]
        .as_object()
        .expect("typography must serialize as JSON object");
    assert!(
        !typo_obj.contains_key("terminalFontFamily"),
        "terminalFontFamily must be omitted when None, got {typo_obj:?}"
    );
    assert!(
        !typo_obj.contains_key("terminal_font_family"),
        "snake_case terminal_font_family must never be serialized"
    );

    // When Some, serializes as camelCase terminalFontFamily and round-trips cleanly
    let mut cfg = ApogeeConfig::default();
    cfg.typography.terminal_font_family = Some("Maple Mono NF CN, 思源黑体 CN".to_string());
    let wire = serde_json::to_string(&cfg).expect("serialize ApogeeConfig with terminal font");
    let wire_val: serde_json::Value = serde_json::from_str(&wire).expect("parse wire JSON");
    assert_eq!(
        wire_val["typography"]["terminalFontFamily"].as_str(),
        Some("Maple Mono NF CN, 思源黑体 CN")
    );
    assert!(
        wire_val["typography"]
            .as_object()
            .unwrap()
            .get("terminal_font_family")
            .is_none()
    );

    let reparsed = parse_config_json(&wire);
    assert_eq!(
        reparsed.typography.terminal_font_family.as_deref(),
        Some("Maple Mono NF CN, 思源黑体 CN")
    );
}

#[test]
fn backward_compat_old_schema_v4_json_without_terminal_font_or_system_terminal_font() {
    // Old Schema v4 config JSON completely omitting terminalFontFamily
    let old_v4_config = r#"{
        "schemaVersion": 4,
        "theme": {
            "colorScheme": { "mode": "follow-host", "preset": "nebula" },
            "motion": "reduced",
            "smoothCaret": false,
            "streamingInkFade": false
        },
        "softGlass": { "masterIntensity": 1.8, "pureWhiteLight": true },
        "typography": {
            "preferVfCjk": false,
            "useLocalFonts": true,
            "monoFamily": "JetBrains Mono"
        },
        "wallpaper": {
            "source": { "kind": "none" },
            "readabilityVeil": 0.25,
            "pixelated": false,
            "maxFps": 60
        }
    }"#;

    let cfg = parse_config_json(old_v4_config);
    assert_eq!(cfg.schema_version, CURRENT_SCHEMA_VERSION);
    assert_eq!(cfg.typography.terminal_font_family, None);
    assert_eq!(cfg.typography.mono_family, "JetBrains Mono");
    assert!(!cfg.typography.prefer_vf_cjk);
    assert!(cfg.typography.use_local_fonts);
    assert_eq!(cfg.theme.color_scheme.mode, ColorThemeMode::FollowHost);
    assert_eq!(cfg.theme.color_scheme.preset, ColorThemePreset::Nebula);

    // Direct serde deserialization of TypographyConfig without terminalFontFamily
    let direct_typo: TypographyConfig = serde_json::from_str(
        r#"{"preferVfCjk": true, "useLocalFonts": false, "monoFamily": "Cascadia Code"}"#,
    )
    .expect("old TypographyConfig JSON must deserialize cleanly");
    assert_eq!(direct_typo.terminal_font_family, None);
    assert_eq!(direct_typo.mono_family, "Cascadia Code");

    // Explicit null terminalFontFamily also deserializes to None
    let null_typo: TypographyConfig = serde_json::from_str(
        r#"{"monoFamily": "Cascadia Code", "terminalFontFamily": null}"#,
    )
    .expect("null terminalFontFamily must deserialize to None");
    assert_eq!(null_typo.terminal_font_family, None);

    // Old DaemonCapabilities JSON without systemTerminalFont
    let old_caps_json = r#"{
        "platform": "windows",
        "wallpaperWorkerAvailable": true,
        "weWorkshopSupported": false,
        "weLiveCaptureSupported": false,
        "pureRustDiff": true,
        "subpanelAttachSupported": true
    }"#;
    let caps: DaemonCapabilities =
        serde_json::from_str(old_caps_json).expect("old DaemonCapabilities JSON must deserialize");
    assert_eq!(caps.system_terminal_font, None);
    assert_eq!(caps.platform, "windows");

    // Old ServerMessage::Welcome missing both terminalFontFamily and systemTerminalFont
    let old_welcome = serde_json::json!({
        "type": "welcome",
        "daemon_version": "0.4.0",
        "boot_epoch": 1700000000u64,
        "config": serde_json::from_str::<serde_json::Value>(old_v4_config).unwrap(),
        "capabilities": serde_json::from_str::<serde_json::Value>(old_caps_json).unwrap(),
        "wallpaper": serde_json::to_value(WallpaperStatus::default()).unwrap()
    });
    let welcome: ServerMessage =
        serde_json::from_value(old_welcome).expect("old Welcome JSON must deserialize");
    match welcome {
        ServerMessage::Welcome {
            config,
            capabilities,
            ..
        } => {
            assert_eq!(config.typography.terminal_font_family, None);
            assert_eq!(capabilities.system_terminal_font, None);
        }
        other => panic!("expected Welcome, got {other:?}"),
    }
}

#[test]
fn daemon_capabilities_system_terminal_font_skip_serializing_and_roundtrip() {
    let mut caps = DaemonCapabilities {
        platform: "windows".to_string(),
        wallpaper_worker_available: true,
        we_workshop_supported: false,
        we_live_capture_supported: false,
        pure_rust_diff: true,
        subpanel_attach_supported: true,
        system_terminal_font: None,
        recommended_fonts: None,
    };

    // None -> key MUST be omitted
    let val_none = serde_json::to_value(&caps).expect("serialize capabilities without font");
    let obj_none = val_none.as_object().expect("capabilities must be object");
    assert!(
        !obj_none.contains_key("systemTerminalFont"),
        "systemTerminalFont must be omitted when None, got {obj_none:?}"
    );
    assert!(
        !obj_none.contains_key("system_terminal_font"),
        "snake_case system_terminal_font must never be emitted"
    );

    // Some -> camelCase key emitted and round-trips inside ServerMessage::Welcome
    caps.system_terminal_font = Some("Maple Mono NF CN".to_string());
    let val_some = serde_json::to_value(&caps).expect("serialize capabilities with font");
    assert_eq!(
        val_some["systemTerminalFont"].as_str(),
        Some("Maple Mono NF CN")
    );

    let welcome = ServerMessage::Welcome {
        daemon_version: "0.4.0".to_string(),
        boot_epoch: 42,
        config: ApogeeConfig::default(),
        capabilities: caps.clone(),
        wallpaper: WallpaperStatus::default(),
    };
    let wire = serde_json::to_string(&welcome).expect("serialize Welcome");
    let decoded: ServerMessage = serde_json::from_str(&wire).expect("deserialize Welcome");
    match decoded {
        ServerMessage::Welcome { capabilities, .. } => {
            assert_eq!(
                capabilities.system_terminal_font.as_deref(),
                Some("Maple Mono NF CN")
            );
        }
        other => panic!("expected Welcome, got {other:?}"),
    }
}

#[test]
fn sanitize_cleans_whitespace_control_chars_and_overlong_terminal_font_family() {
    // Empty and whitespace-only collapse to None
    for blank in ["", "   ", "\t\r\n  "] {
        let mut cfg = ApogeeConfig::default();
        cfg.typography.terminal_font_family = Some(blank.to_string());
        cfg.sanitize();
        assert_eq!(
            cfg.typography.terminal_font_family, None,
            "blank value {blank:?} must sanitize to None"
        );
    }

    // Trims surrounding whitespace on valid font
    let mut trimmed_cfg = ApogeeConfig::default();
    trimmed_cfg.typography.terminal_font_family = Some("   Maple Mono NF CN  ".to_string());
    trimmed_cfg.sanitize();
    assert_eq!(
        trimmed_cfg.typography.terminal_font_family.as_deref(),
        Some("Maple Mono NF CN")
    );

    // Control chars (NUL, CR, LF, ESC, DEL) and overlong ASCII & multibyte UTF-8
    let adversarial_inputs = [
        ("nul-only", "\0\0\0".to_string()),
        ("ctrl-embedded", "Maple\0\r\n\x1b[31m\x7fMono".to_string()),
        ("overlong-ascii", "A".repeat(4096)),
        ("overlong-cjk-multibyte", "思源黑体".repeat(512)),
        (
            "css-injection",
            "Maple Mono'; } body { display: none; /*".to_string(),
        ),
        (
            "url-injection",
            "url(http://evil.com/f.woff2)".to_string(),
        ),
        ("html-injection", "<script>alert(1)</script>".to_string()),
    ];

    for (label, raw) in adversarial_inputs {
        // Direct sanitize()
        let mut cfg = ApogeeConfig::default();
        cfg.typography.terminal_font_family = Some(raw.clone());
        cfg.sanitize();
        assert_terminal_font_protocol_invariants(&cfg.typography.terminal_font_family, label);

        // Idempotency
        let snap = cfg.typography.terminal_font_family.clone();
        cfg.sanitize();
        assert_eq!(
            cfg.typography.terminal_font_family, snap,
            "[{label}] sanitize() must be idempotent"
        );

        // Via parse_config_json()
        let json = serde_json::json!({
            "schemaVersion": 4,
            "typography": {
                "monoFamily": "Maple Mono",
                "terminalFontFamily": raw
            }
        });
        let parsed = parse_config_json(&json.to_string());
        assert_terminal_font_protocol_invariants(
            &parsed.typography.terminal_font_family,
            &format!("parse-{label}"),
        );
        assert_eq!(parsed.typography.terminal_font_family, snap);

        // Via apply_patch()
        let mut patched = ApogeeConfig::default();
        patched.apply_patch(ApogeeConfigPatch {
            typography: Some(TypographyConfig {
                terminal_font_family: Some(raw),
                ..TypographyConfig::default()
            }),
            ..Default::default()
        });
        assert_terminal_font_protocol_invariants(
            &patched.typography.terminal_font_family,
            &format!("patch-{label}"),
        );
        assert_eq!(patched.typography.terminal_font_family, snap);
    }
}

#[test]
fn patch_config_wire_and_malformed_terminal_font_family_recovery() {
    // Wire ClientMessage::PatchConfig sets and then clears terminalFontFamily
    let mut cfg = ApogeeConfig::default();
    let set_msg: ClientMessage = serde_json::from_value(serde_json::json!({
        "type": "patch_config",
        "patch": {
            "typography": {
                "preferVfCjk": true,
                "useLocalFonts": true,
                "monoFamily": "Maple Mono",
                "terminalFontFamily": "  CaskaydiaCove Nerd Font Mono  "
            }
        }
    }))
    .expect("deserialize set PatchConfig");
    match set_msg {
        ClientMessage::PatchConfig { patch } => cfg.apply_patch(patch),
        other => panic!("expected PatchConfig, got {other:?}"),
    }
    assert_eq!(
        cfg.typography.terminal_font_family.as_deref(),
        Some("CaskaydiaCove Nerd Font Mono")
    );

    let clear_msg: ClientMessage = serde_json::from_value(serde_json::json!({
        "type": "patch_config",
        "patch": {
            "typography": {
                "preferVfCjk": true,
                "useLocalFonts": true,
                "monoFamily": "Maple Mono",
                "terminalFontFamily": null
            }
        }
    }))
    .expect("deserialize clear PatchConfig");
    match clear_msg {
        ClientMessage::PatchConfig { patch } => cfg.apply_patch(patch),
        other => panic!("expected PatchConfig, got {other:?}"),
    }
    assert_eq!(cfg.typography.terminal_font_family, None);

    // Malformed non-string types for terminalFontFamily must be rejected by direct serde
    // and recovered cleanly by parse_config_json without dropping sibling sections
    for bad in [
        serde_json::json!(123),
        serde_json::json!(true),
        serde_json::json!(["Maple Mono"]),
        serde_json::json!({"face": "Maple Mono"}),
    ] {
        assert!(
            serde_json::from_value::<TypographyConfig>(serde_json::json!({
                "terminalFontFamily": bad
            }))
            .is_err(),
            "TypographyConfig serde must reject non-string terminalFontFamily={bad}"
        );

        let raw = serde_json::json!({
            "schemaVersion": 4,
            "theme": { "colorScheme": { "mode": "follow-host", "preset": "aurora" } },
            "softGlass": { "masterIntensity": 2.1, "pureWhiteLight": true },
            "typography": {
                "monoFamily": "JetBrains Mono",
                "terminalFontFamily": bad
            }
        });
        let recovered = parse_config_json(&raw.to_string());
        assert_eq!(recovered.typography.terminal_font_family, None);
        assert_eq!(recovered.theme.color_scheme.mode, ColorThemeMode::FollowHost);
        assert_eq!(recovered.theme.color_scheme.preset, ColorThemePreset::Aurora);
        assert!((recovered.soft_glass.master_intensity - 2.1).abs() < 1e-6);
        assert!(recovered.soft_glass.pure_white_light);
    }
}
