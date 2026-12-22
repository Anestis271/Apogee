use std::fs;
use std::path::PathBuf;

use apogee_protocol::{
    ApogeeConfig, ApogeeConfigPatch, AuroraFrameRate, AuroraRippleConfig, CURRENT_SCHEMA_VERSION,
    ClientMessage, ColorSchemeConfig, ColorThemeMode, ColorThemePreset, RememberedStageSources,
    ServerMessage, SoftGlassConfig, ThemeConfig, WallpaperConfig, WallpaperSource,
    parse_config_json,
};

fn assert_remembered_invariants(rem: &RememberedStageSources) {
    for (name, val) in [
        ("static_image_path", &rem.static_image_path),
        ("video_loop_path", &rem.video_loop_path),
        ("we_workshop_id", &rem.we_workshop_id),
        ("we_baked_video_path", &rem.we_baked_video_path),
        ("we_scene_title", &rem.we_scene_title),
    ] {
        assert_eq!(
            val.as_str(),
            val.trim(),
            "{name} must not retain leading/trailing whitespace"
        );
        assert!(
            val.len() <= 4096,
            "{name} exceeded 4096 bytes: {}",
            val.len()
        );
        assert!(
            !val.bytes().any(|b| b < 0x20 || b == 0x7f),
            "{name} must not contain control characters"
        );
    }
}

#[test]
fn remembered_sources_defaults_and_camel_case_json_roundtrip() {
    let default_cfg = ApogeeConfig::default();
    assert_eq!(
        default_cfg.wallpaper.remembered_sources,
        RememberedStageSources {
            static_image_path: String::new(),
            video_loop_path: String::new(),
            we_workshop_id: String::new(),
            we_baked_video_path: String::new(),
            we_scene_title: String::new(),
        }
    );

    let mut populated = ApogeeConfig::default();
    populated.wallpaper.source = WallpaperSource::AuroraRipple;
    populated.wallpaper.remembered_sources = RememberedStageSources {
        static_image_path: r"C:\Users\Anestis\My Wallpapers\雪景 01.avif".to_string(),
        video_loop_path: r"\\nas\media\aurora loop.mp4".to_string(),
        we_workshop_id: "2918341201".to_string(),
        we_baked_video_path: "/home/alice/baked/scene_01.webm".to_string(),
        we_scene_title: "Cyber City 🌃 4K".to_string(),
    };

    let serialized = serde_json::to_string(&populated).expect("serialize ApogeeConfig");
    let json_val: serde_json::Value =
        serde_json::from_str(&serialized).expect("parse serialized JSON");

    let rem_obj = json_val["wallpaper"]["rememberedSources"]
        .as_object()
        .expect("wallpaper.rememberedSources must serialize as a camelCase JSON object");
    assert_eq!(rem_obj.len(), 5);
    assert_eq!(
        rem_obj.get("staticImagePath").and_then(|v| v.as_str()),
        Some(r"C:\Users\Anestis\My Wallpapers\雪景 01.avif")
    );
    assert_eq!(
        rem_obj.get("videoLoopPath").and_then(|v| v.as_str()),
        Some(r"\\nas\media\aurora loop.mp4")
    );
    assert_eq!(
        rem_obj.get("weWorkshopId").and_then(|v| v.as_str()),
        Some("2918341201")
    );
    assert_eq!(
        rem_obj.get("weBakedVideoPath").and_then(|v| v.as_str()),
        Some("/home/alice/baked/scene_01.webm")
    );
    assert_eq!(
        rem_obj.get("weSceneTitle").and_then(|v| v.as_str()),
        Some("Cyber City 🌃 4K")
    );
    // Ensure snake_case keys are never emitted
    for forbidden in [
        "static_image_path",
        "video_loop_path",
        "we_workshop_id",
        "we_baked_video_path",
        "we_scene_title",
    ] {
        assert!(
            !rem_obj.contains_key(forbidden),
            "unexpected snake_case key {forbidden} in serialized JSON"
        );
    }

    let via_parse = parse_config_json(&serialized);
    assert_eq!(
        via_parse.wallpaper.remembered_sources,
        populated.wallpaper.remembered_sources
    );

    let via_serde: ApogeeConfig =
        serde_json::from_str(&serialized).expect("deserialize ApogeeConfig");
    assert_eq!(
        via_serde.wallpaper.remembered_sources,
        populated.wallpaper.remembered_sources
    );
}

#[test]
fn v4_backward_compat_missing_remembered_sources_auto_mirrors_each_source_kind() {
    // 1. StaticImage without rememberedSources
    let static_json = r#"{
        "schemaVersion": 4,
        "wallpaper": {
            "source": { "kind": "static-image", "path": "  C:\\wall\\snow.jpg  " }
        }
    }"#;
    let parsed_static = parse_config_json(static_json);
    assert_eq!(
        parsed_static.wallpaper.remembered_sources,
        RememberedStageSources {
            static_image_path: r"C:\wall\snow.jpg".to_string(),
            video_loop_path: String::new(),
            we_workshop_id: String::new(),
            we_baked_video_path: String::new(),
            we_scene_title: String::new(),
        }
    );
    let mut direct_static: ApogeeConfig =
        serde_json::from_str(static_json).expect("deserialize legacy v4 static-image");
    direct_static.sanitize();
    assert_eq!(
        direct_static.wallpaper.remembered_sources,
        parsed_static.wallpaper.remembered_sources
    );

    // 2. VideoLoop without rememberedSources
    let video_json = r#"{
        "schemaVersion": 4,
        "wallpaper": {
            "source": { "kind": "video-loop", "path": "D:\\clips\\loop.mp4" }
        }
    }"#;
    let parsed_video = parse_config_json(video_json);
    assert_eq!(
        parsed_video.wallpaper.remembered_sources,
        RememberedStageSources {
            static_image_path: String::new(),
            video_loop_path: r"D:\clips\loop.mp4".to_string(),
            we_workshop_id: String::new(),
            we_baked_video_path: String::new(),
            we_scene_title: String::new(),
        }
    );

    // 3. WallpaperEngineBaked without rememberedSources
    let we_baked_json = r#"{
        "schemaVersion": 4,
        "wallpaper": {
            "source": {
                "kind": "wallpaper-engine-baked",
                "workshop_id": "12345",
                "baked_video_path": "C:\\baked.mp4"
            }
        }
    }"#;
    let parsed_baked = parse_config_json(we_baked_json);
    assert_eq!(
        parsed_baked.wallpaper.remembered_sources,
        RememberedStageSources {
            static_image_path: String::new(),
            video_loop_path: String::new(),
            we_workshop_id: "12345".to_string(),
            we_baked_video_path: r"C:\baked.mp4".to_string(),
            we_scene_title: String::new(),
        }
    );

    // 4. WallpaperEngineLive without rememberedSources
    let we_live_json = r#"{
        "schemaVersion": 4,
        "wallpaper": {
            "source": {
                "kind": "wallpaper-engine-live",
                "workshop_id": "67890",
                "scene_title": "Cyber City"
            }
        }
    }"#;
    let parsed_live = parse_config_json(we_live_json);
    assert_eq!(
        parsed_live.wallpaper.remembered_sources,
        RememberedStageSources {
            static_image_path: String::new(),
            video_loop_path: String::new(),
            we_workshop_id: "67890".to_string(),
            we_baked_video_path: String::new(),
            we_scene_title: "Cyber City".to_string(),
        }
    );

    // 5. AuroraRipple and None without rememberedSources leave all 5 slots empty
    for kind in ["aurora-ripple", "none"] {
        let json = format!(r#"{{"schemaVersion": 4, "wallpaper": {{"source": {{"kind": "{kind}"}}}}}}"#);
        let parsed = parse_config_json(&json);
        assert_eq!(
            parsed.wallpaper.remembered_sources,
            RememberedStageSources::default(),
            "source kind {kind} without rememberedSources should default all slots to empty"
        );
    }

    // 6. Partial rememberedSources preserves provided fields, defaults omitted ones, and mirrors active source
    let partial_json = r#"{
        "schemaVersion": 4,
        "wallpaper": {
            "source": { "kind": "video-loop", "path": "D:\\new.mp4" },
            "rememberedSources": {
                "staticImagePath": "C:\\kept.png"
            }
        }
    }"#;
    let parsed_partial = parse_config_json(partial_json);
    assert_eq!(
        parsed_partial.wallpaper.remembered_sources,
        RememberedStageSources {
            static_image_path: r"C:\kept.png".to_string(),
            video_loop_path: r"D:\new.mp4".to_string(),
            we_workshop_id: String::new(),
            we_baked_video_path: String::new(),
            we_scene_title: String::new(),
        }
    );
}

#[test]
fn sanitization_trims_whitespace_and_rejects_control_characters_in_all_slots() {
    // Leading/trailing whitespace is trimmed on all 5 fields
    let mut trimmed_cfg = ApogeeConfig::default();
    trimmed_cfg.wallpaper.remembered_sources = RememberedStageSources {
        static_image_path: "   C:\\a.jpg   ".to_string(),
        video_loop_path: "  D:\\b.mp4  ".to_string(),
        we_workshop_id: "  998877  ".to_string(),
        we_baked_video_path: "  E:\\baked.webm  ".to_string(),
        we_scene_title: "   Neon Horizon   ".to_string(),
    };
    trimmed_cfg.sanitize();
    assert_eq!(trimmed_cfg.wallpaper.remembered_sources.static_image_path, r"C:\a.jpg");
    assert_eq!(trimmed_cfg.wallpaper.remembered_sources.video_loop_path, r"D:\b.mp4");
    assert_eq!(trimmed_cfg.wallpaper.remembered_sources.we_workshop_id, "998877");
    assert_eq!(trimmed_cfg.wallpaper.remembered_sources.we_baked_video_path, r"E:\baked.webm");
    assert_eq!(trimmed_cfg.wallpaper.remembered_sources.we_scene_title, "Neon Horizon");

    // Whitespace-only values normalize to ""
    let mut blank_cfg = ApogeeConfig::default();
    blank_cfg.wallpaper.remembered_sources = RememberedStageSources {
        static_image_path: "     ".to_string(),
        video_loop_path: "\t\r\n ".to_string(),
        we_workshop_id: "   ".to_string(),
        we_baked_video_path: "\u{3000} ".to_string(),
        we_scene_title: "\n\t".to_string(),
    };
    blank_cfg.sanitize();
    assert_eq!(
        blank_cfg.wallpaper.remembered_sources,
        RememberedStageSources::default()
    );

    // Every ASCII control character (0x00..=0x1F and 0x7F) embedded in ANY slot is rejected,
    // without disturbing valid sibling slots.
    let mut control_bytes: Vec<u8> = (0x00u8..=0x1Fu8).collect();
    control_bytes.push(0x7Fu8);

    for byte in control_bytes {
        let ch = char::from(byte);
        let poisoned = format!("prefix{ch}suffix");

        for slot_idx in 0..5 {
            let mut cfg = ApogeeConfig::default();
            cfg.wallpaper.remembered_sources = RememberedStageSources {
                static_image_path: r"C:\valid\img.png".to_string(),
                video_loop_path: r"C:\valid\vid.mp4".to_string(),
                we_workshop_id: "123456".to_string(),
                we_baked_video_path: r"C:\valid\baked.mp4".to_string(),
                we_scene_title: "Valid Scene".to_string(),
            };
            match slot_idx {
                0 => cfg.wallpaper.remembered_sources.static_image_path = poisoned.clone(),
                1 => cfg.wallpaper.remembered_sources.video_loop_path = poisoned.clone(),
                2 => cfg.wallpaper.remembered_sources.we_workshop_id = poisoned.clone(),
                3 => cfg.wallpaper.remembered_sources.we_baked_video_path = poisoned.clone(),
                4 => cfg.wallpaper.remembered_sources.we_scene_title = poisoned.clone(),
                _ => unreachable!(),
            }
            cfg.sanitize();
            assert_remembered_invariants(&cfg.wallpaper.remembered_sources);

            let rem = &cfg.wallpaper.remembered_sources;
            assert_eq!(
                rem.static_image_path,
                if slot_idx == 0 { "" } else { r"C:\valid\img.png" },
                "byte 0x{byte:02x} slot {slot_idx}"
            );
            assert_eq!(
                rem.video_loop_path,
                if slot_idx == 1 { "" } else { r"C:\valid\vid.mp4" },
                "byte 0x{byte:02x} slot {slot_idx}"
            );
            assert_eq!(
                rem.we_workshop_id,
                if slot_idx == 2 { "" } else { "123456" },
                "byte 0x{byte:02x} slot {slot_idx}"
            );
            assert_eq!(
                rem.we_baked_video_path,
                if slot_idx == 3 { "" } else { r"C:\valid\baked.mp4" },
                "byte 0x{byte:02x} slot {slot_idx}"
            );
            assert_eq!(
                rem.we_scene_title,
                if slot_idx == 4 { "" } else { "Valid Scene" },
                "byte 0x{byte:02x} slot {slot_idx}"
            );
        }
    }

    // Leading and trailing non-whitespace control chars (\0, \x01, \x1f, \x7f) must also be rejected
    for bad in [
        "\0C:\\a.jpg",
        "C:\\a.jpg\0",
        "\x01C:\\a.jpg",
        "C:\\a.jpg\x1f",
        "\x7fC:\\a.jpg",
        "C:\\a.jpg\x7f",
    ] {
        let mut cfg = ApogeeConfig::default();
        cfg.wallpaper.remembered_sources = RememberedStageSources {
            static_image_path: bad.to_string(),
            video_loop_path: bad.to_string(),
            we_workshop_id: bad.to_string(),
            we_baked_video_path: bad.to_string(),
            we_scene_title: bad.to_string(),
        };
        cfg.sanitize();
        assert_eq!(
            cfg.wallpaper.remembered_sources,
            RememberedStageSources::default(),
            "leading/trailing control char payload {bad:?} must clear all 5 slots"
        );
    }

    // Active source containing control chars must NEVER poison remembered_sources
    for bad_path in [
        "C:\\wall\0.jpg",
        "C:\\wall\n.jpg",
        "C:\\wall\r.jpg",
        "C:\\wall\t.jpg",
        "C:\\wall\x1f.jpg",
        "C:\\wall\x7f.jpg",
    ] {
        let mut cfg = ApogeeConfig::default();
        cfg.wallpaper.source = WallpaperSource::StaticImage {
            path: bad_path.to_string(),
        };
        cfg.wallpaper.remembered_sources.static_image_path = r"C:\clean.jpg".to_string();
        cfg.sanitize();
        assert_eq!(
            cfg.wallpaper.remembered_sources.static_image_path,
            r"C:\clean.jpg",
            "poisoned active source must not overwrite clean remembered slot"
        );

        let mut empty_rem_cfg = ApogeeConfig::default();
        empty_rem_cfg.wallpaper.source = WallpaperSource::StaticImage {
            path: bad_path.to_string(),
        };
        empty_rem_cfg.sanitize();
        assert_eq!(
            empty_rem_cfg.wallpaper.remembered_sources.static_image_path,
            "",
            "poisoned active source must not populate empty remembered slot"
        );
    }
}

#[test]
fn sanitization_enforces_4096_byte_boundary_including_utf8_on_all_slots() {
    let exact_ascii = "a".repeat(4096);
    let over_ascii = "a".repeat(4097);
    let padded_exact_ascii = format!("  {exact_ascii}  ");
    // '壁' is 3 UTF-8 bytes: 1365 * 3 + 1 = 4096 bytes; 1366 * 3 = 4098 bytes
    let exact_utf8 = format!("{}z", "壁".repeat(1365));
    let over_utf8 = "壁".repeat(1366);
    assert_eq!(exact_utf8.len(), 4096);
    assert_eq!(over_utf8.len(), 4098);

    // 1. Exact 4096 ASCII bytes survives on all 5 fields
    let mut cfg_exact = ApogeeConfig::default();
    cfg_exact.wallpaper.remembered_sources = RememberedStageSources {
        static_image_path: exact_ascii.clone(),
        video_loop_path: padded_exact_ascii.clone(),
        we_workshop_id: exact_utf8.clone(),
        we_baked_video_path: exact_ascii.clone(),
        we_scene_title: exact_utf8.clone(),
    };
    cfg_exact.sanitize();
    assert_remembered_invariants(&cfg_exact.wallpaper.remembered_sources);
    assert_eq!(cfg_exact.wallpaper.remembered_sources.static_image_path, exact_ascii);
    assert_eq!(cfg_exact.wallpaper.remembered_sources.video_loop_path, exact_ascii);
    assert_eq!(cfg_exact.wallpaper.remembered_sources.we_workshop_id, exact_utf8);
    assert_eq!(cfg_exact.wallpaper.remembered_sources.we_baked_video_path, exact_ascii);
    assert_eq!(cfg_exact.wallpaper.remembered_sources.we_scene_title, exact_utf8);

    // 2. 4097 ASCII bytes and 4098-byte UTF-8 (> 4096 bytes despite < 4096 chars) are cleared to "" on all 5 fields
    let mut cfg_over = ApogeeConfig::default();
    cfg_over.wallpaper.remembered_sources = RememberedStageSources {
        static_image_path: over_ascii.clone(),
        video_loop_path: over_utf8.clone(),
        we_workshop_id: over_ascii.clone(),
        we_baked_video_path: over_utf8.clone(),
        we_scene_title: over_ascii.clone(),
    };
    cfg_over.sanitize();
    assert_eq!(
        cfg_over.wallpaper.remembered_sources,
        RememberedStageSources::default()
    );

    // 3. Oversized active source does not mirror oversized bytes into remembered_sources
    let mut cfg_active_over = ApogeeConfig::default();
    cfg_active_over.wallpaper.source = WallpaperSource::VideoLoop { path: over_ascii };
    cfg_active_over.sanitize();
    assert_eq!(cfg_active_over.wallpaper.remembered_sources.video_loop_path, "");
}

#[test]
fn switching_sources_mirrors_and_preserves_siblings_without_clobber() {
    let mut cfg = ApogeeConfig::default();

    // Start with StaticImage -> auto-mirrors static_image_path
    cfg.apply_patch(ApogeeConfigPatch {
        wallpaper: Some(WallpaperConfig {
            source: WallpaperSource::StaticImage {
                path: r"C:\a.jpg".to_string(),
            },
            ..cfg.wallpaper.clone()
        }),
        ..Default::default()
    });
    assert_eq!(cfg.wallpaper.remembered_sources.static_image_path, r"C:\a.jpg");

    // Switch to AuroraRipple -> preserves static_image_path
    cfg.apply_patch(ApogeeConfigPatch {
        wallpaper: Some(WallpaperConfig {
            source: WallpaperSource::AuroraRipple,
            ..cfg.wallpaper.clone()
        }),
        ..Default::default()
    });
    assert_eq!(cfg.wallpaper.source, WallpaperSource::AuroraRipple);
    assert_eq!(cfg.wallpaper.remembered_sources.static_image_path, r"C:\a.jpg");

    // Switch to None -> still preserves static_image_path
    cfg.apply_patch(ApogeeConfigPatch {
        wallpaper: Some(WallpaperConfig {
            source: WallpaperSource::None,
            ..cfg.wallpaper.clone()
        }),
        ..Default::default()
    });
    assert_eq!(cfg.wallpaper.source, WallpaperSource::None);
    assert_eq!(cfg.wallpaper.remembered_sources.static_image_path, r"C:\a.jpg");

    // Switch to VideoLoop -> mirrors video_loop_path without clobbering static_image_path
    cfg.apply_patch(ApogeeConfigPatch {
        wallpaper: Some(WallpaperConfig {
            source: WallpaperSource::VideoLoop {
                path: r"C:\loop.mp4".to_string(),
            },
            ..cfg.wallpaper.clone()
        }),
        ..Default::default()
    });
    assert_eq!(cfg.wallpaper.remembered_sources.static_image_path, r"C:\a.jpg");
    assert_eq!(cfg.wallpaper.remembered_sources.video_loop_path, r"C:\loop.mp4");

    // Switch to WallpaperEngineBaked -> mirrors we_workshop_id & we_baked_video_path
    cfg.apply_patch(ApogeeConfigPatch {
        wallpaper: Some(WallpaperConfig {
            source: WallpaperSource::WallpaperEngineBaked {
                workshop_id: "12345".to_string(),
                baked_video_path: r"C:\baked.mp4".to_string(),
            },
            ..cfg.wallpaper.clone()
        }),
        ..Default::default()
    });
    assert_eq!(cfg.wallpaper.remembered_sources.static_image_path, r"C:\a.jpg");
    assert_eq!(cfg.wallpaper.remembered_sources.video_loop_path, r"C:\loop.mp4");
    assert_eq!(cfg.wallpaper.remembered_sources.we_workshop_id, "12345");
    assert_eq!(cfg.wallpaper.remembered_sources.we_baked_video_path, r"C:\baked.mp4");
    assert_eq!(cfg.wallpaper.remembered_sources.we_scene_title, "");

    // Switch to WallpaperEngineLive -> mirrors we_scene_title without clobbering we_baked_video_path
    cfg.apply_patch(ApogeeConfigPatch {
        wallpaper: Some(WallpaperConfig {
            source: WallpaperSource::WallpaperEngineLive {
                workshop_id: "12345".to_string(),
                scene_title: "Cyber City".to_string(),
            },
            ..cfg.wallpaper.clone()
        }),
        ..Default::default()
    });
    assert_eq!(
        cfg.wallpaper.remembered_sources,
        RememberedStageSources {
            static_image_path: r"C:\a.jpg".to_string(),
            video_loop_path: r"C:\loop.mp4".to_string(),
            we_workshop_id: "12345".to_string(),
            we_baked_video_path: r"C:\baked.mp4".to_string(),
            we_scene_title: "Cyber City".to_string(),
        }
    );

    // Active non-empty StaticImage updates its own remembered slot without touching siblings
    cfg.apply_patch(ApogeeConfigPatch {
        wallpaper: Some(WallpaperConfig {
            source: WallpaperSource::StaticImage {
                path: r"C:\updated.avif".to_string(),
            },
            ..cfg.wallpaper.clone()
        }),
        ..Default::default()
    });
    assert_eq!(cfg.wallpaper.remembered_sources.static_image_path, r"C:\updated.avif");
    assert_eq!(cfg.wallpaper.remembered_sources.video_loop_path, r"C:\loop.mp4");
    assert_eq!(cfg.wallpaper.remembered_sources.we_workshop_id, "12345");
    assert_eq!(cfg.wallpaper.remembered_sources.we_baked_video_path, r"C:\baked.mp4");
    assert_eq!(cfg.wallpaper.remembered_sources.we_scene_title, "Cyber City");

    // sanitize() is strictly idempotent
    let snapshot = cfg.clone();
    cfg.sanitize();
    assert_eq!(cfg, snapshot);
}

#[test]
fn explicit_clear_persists_empty_and_never_resurrects_across_all_slots() {
    let mut cfg = ApogeeConfig::default();
    cfg.wallpaper.remembered_sources = RememberedStageSources {
        static_image_path: r"C:\wall\snow.jpg".to_string(),
        video_loop_path: r"C:\wall\loop.mp4".to_string(),
        we_workshop_id: "12345".to_string(),
        we_baked_video_path: r"C:\baked.mp4".to_string(),
        we_scene_title: "Cyber City".to_string(),
    };

    // 1. Explicit clear static_image_path
    cfg.apply_patch(ApogeeConfigPatch {
        wallpaper: Some(WallpaperConfig {
            source: WallpaperSource::StaticImage {
                path: String::new(),
            },
            remembered_sources: RememberedStageSources {
                static_image_path: String::new(),
                ..cfg.wallpaper.remembered_sources.clone()
            },
            ..cfg.wallpaper.clone()
        }),
        ..Default::default()
    });
    let rt = parse_config_json(&serde_json::to_string(&cfg).expect("serialize"));
    assert_eq!(rt.wallpaper.remembered_sources.static_image_path, "");
    assert_eq!(rt.wallpaper.remembered_sources.video_loop_path, r"C:\wall\loop.mp4");
    assert_eq!(rt.wallpaper.remembered_sources.we_workshop_id, "12345");
    assert_eq!(rt.wallpaper.remembered_sources.we_baked_video_path, r"C:\baked.mp4");
    assert_eq!(rt.wallpaper.remembered_sources.we_scene_title, "Cyber City");

    // 2. Explicit clear video_loop_path (even if active path is whitespace-only)
    cfg.apply_patch(ApogeeConfigPatch {
        wallpaper: Some(WallpaperConfig {
            source: WallpaperSource::VideoLoop {
                path: "   ".to_string(),
            },
            remembered_sources: RememberedStageSources {
                video_loop_path: String::new(),
                ..cfg.wallpaper.remembered_sources.clone()
            },
            ..cfg.wallpaper.clone()
        }),
        ..Default::default()
    });
    assert_eq!(cfg.wallpaper.remembered_sources.video_loop_path, "");
    assert_eq!(cfg.wallpaper.remembered_sources.we_workshop_id, "12345");

    // 3. Explicit clear we_workshop_id while keeping we_baked_video_path
    cfg.apply_patch(ApogeeConfigPatch {
        wallpaper: Some(WallpaperConfig {
            source: WallpaperSource::WallpaperEngineBaked {
                workshop_id: String::new(),
                baked_video_path: r"C:\baked.mp4".to_string(),
            },
            remembered_sources: RememberedStageSources {
                we_workshop_id: String::new(),
                ..cfg.wallpaper.remembered_sources.clone()
            },
            ..cfg.wallpaper.clone()
        }),
        ..Default::default()
    });
    assert_eq!(cfg.wallpaper.remembered_sources.we_workshop_id, "");
    assert_eq!(cfg.wallpaper.remembered_sources.we_baked_video_path, r"C:\baked.mp4");

    // 4. Explicit clear we_baked_video_path while setting workshop_id
    cfg.apply_patch(ApogeeConfigPatch {
        wallpaper: Some(WallpaperConfig {
            source: WallpaperSource::WallpaperEngineBaked {
                workshop_id: "77777".to_string(),
                baked_video_path: String::new(),
            },
            remembered_sources: RememberedStageSources {
                we_workshop_id: "77777".to_string(),
                we_baked_video_path: String::new(),
                ..cfg.wallpaper.remembered_sources.clone()
            },
            ..cfg.wallpaper.clone()
        }),
        ..Default::default()
    });
    assert_eq!(cfg.wallpaper.remembered_sources.we_workshop_id, "77777");
    assert_eq!(cfg.wallpaper.remembered_sources.we_baked_video_path, "");
    assert_eq!(cfg.wallpaper.remembered_sources.we_scene_title, "Cyber City");

    // 5. Explicit clear we_scene_title while preserving we_workshop_id
    cfg.apply_patch(ApogeeConfigPatch {
        wallpaper: Some(WallpaperConfig {
            source: WallpaperSource::WallpaperEngineLive {
                workshop_id: "77777".to_string(),
                scene_title: String::new(),
            },
            remembered_sources: RememberedStageSources {
                we_scene_title: String::new(),
                ..cfg.wallpaper.remembered_sources.clone()
            },
            ..cfg.wallpaper.clone()
        }),
        ..Default::default()
    });
    assert_eq!(cfg.wallpaper.remembered_sources.we_scene_title, "");
    assert_eq!(cfg.wallpaper.remembered_sources.we_workshop_id, "77777");

    let final_rt = parse_config_json(&serde_json::to_string(&cfg).expect("serialize final"));
    assert_eq!(final_rt.wallpaper.remembered_sources, cfg.wallpaper.remembered_sources);
}

#[test]
fn parse_config_json_isolates_malformed_remembered_sources_containers_and_fields() {
    // 1. Malformed container types for wallpaper.rememberedSources
    let bad_containers = [
        "null",
        "123",
        "-45.5",
        "true",
        "false",
        r#""not-an-object""#,
        "[]",
        r#"["C:\\a.jpg"]"#,
    ];

    for bad_container in bad_containers {
        let raw = format!(
            r#"{{
                "schemaVersion": 4,
                "theme": {{
                    "colorScheme": {{ "mode": "follow-background", "preset": "nebula" }}
                }},
                "softGlass": {{
                    "masterIntensity": 1.65,
                    "pureWhiteLight": true
                }},
                "wallpaper": {{
                    "source": {{ "kind": "static-image", "path": "C:\\keep\\bg.avif" }},
                    "readabilityVeil": 0.28,
                    "pixelated": true,
                    "maxFps": 45,
                    "pauseOnBlur": false,
                    "pauseOnStreaming": false,
                    "auroraRipple": {{
                        "frameRate": "60",
                        "auroraIntensity": 1.2,
                        "dotWaveIntensity": 0.75,
                        "matrixOpacity": 0.5,
                        "motionSpeed": 1.4,
                        "clickRipple": false,
                        "interactiveHover": false
                    }},
                    "rememberedSources": {bad_container}
                }}
            }}"#
        );

        let cfg = parse_config_json(&raw);
        assert_eq!(cfg.schema_version, CURRENT_SCHEMA_VERSION);
        assert_eq!(
            cfg.theme.color_scheme,
            ColorSchemeConfig {
                mode: ColorThemeMode::FollowBackground,
                preset: ColorThemePreset::Nebula,
            },
            "bad container {bad_container} must not clobber theme"
        );
        assert_eq!(
            cfg.soft_glass,
            SoftGlassConfig {
                master_intensity: 1.65,
                pure_white_light: true,
            },
            "bad container {bad_container} must not clobber softGlass"
        );
        assert!(
            (cfg.wallpaper.readability_veil - 0.28).abs() < 1e-6,
            "bad container {bad_container} must preserve wallpaper.readability_veil"
        );
        assert!(cfg.wallpaper.pixelated);
        assert_eq!(cfg.wallpaper.max_fps, 45);
        assert!(!cfg.wallpaper.pause_on_blur);
        assert!(!cfg.wallpaper.pause_on_streaming);
        assert_eq!(cfg.wallpaper.aurora_ripple.frame_rate, AuroraFrameRate::Fps60);
        assert!((cfg.wallpaper.aurora_ripple.aurora_intensity - 1.2).abs() < 1e-6);
        assert!(!cfg.wallpaper.aurora_ripple.click_ripple);
        assert_eq!(
            cfg.wallpaper.source,
            WallpaperSource::StaticImage {
                path: r"C:\keep\bg.avif".to_string()
            }
        );
        // Active source still auto-mirrors even when rememberedSources container was corrupt
        assert_eq!(
            cfg.wallpaper.remembered_sources.static_image_path,
            r"C:\keep\bg.avif",
            "bad container {bad_container} must still auto-mirror active source"
        );
        assert_eq!(cfg.wallpaper.remembered_sources.video_loop_path, "");
    }

    // 2. Individual malformed field values inside rememberedSources object
    let field_keys = [
        "staticImagePath",
        "videoLoopPath",
        "weWorkshopId",
        "weBakedVideoPath",
        "weSceneTitle",
    ];
    let bad_field_values = ["123", "null", "true", "{}", r#"["arr"]"#];

    for (target_idx, target_key) in field_keys.iter().enumerate() {
        for bad_val in bad_field_values {
            let mut entries = vec![
                ("staticImagePath", r#""C:\\valid\\s.jpg""#),
                ("videoLoopPath", r#""C:\\valid\\v.mp4""#),
                ("weWorkshopId", r#""54321""#),
                ("weBakedVideoPath", r#""C:\\valid\\b.mp4""#),
                ("weSceneTitle", r#""Valid Title""#),
            ];
            entries[target_idx].1 = bad_val;
            let rem_body = entries
                .iter()
                .map(|(k, v)| format!(r#""{k}": {v}"#))
                .collect::<Vec<_>>()
                .join(", ");

            let raw = format!(
                r#"{{
                    "schemaVersion": 4,
                    "wallpaper": {{
                        "source": {{ "kind": "aurora-ripple" }},
                        "readabilityVeil": 0.15,
                        "auroraRipple": {{
                            "frameRate": "30",
                            "auroraIntensity": 0.6
                        }},
                        "rememberedSources": {{
                            {rem_body},
                            "unknownExtraField": 999
                        }}
                    }}
                }}"#
            );

            let cfg = parse_config_json(&raw);
            assert!(
                (cfg.wallpaper.readability_veil - 0.15).abs() < 1e-6,
                "malformed {target_key}={bad_val} must preserve wallpaper.readability_veil"
            );
            assert_eq!(
                cfg.wallpaper.aurora_ripple.frame_rate,
                AuroraFrameRate::Fps30,
                "malformed {target_key}={bad_val} must preserve wallpaper.auroraRipple"
            );
            assert_eq!(
                cfg.wallpaper.source,
                WallpaperSource::AuroraRipple,
                "malformed {target_key}={bad_val} must preserve wallpaper.source"
            );

            let rem = &cfg.wallpaper.remembered_sources;
            assert_eq!(
                rem.static_image_path,
                if target_idx == 0 { "" } else { r"C:\valid\s.jpg" },
                "malformed {target_key}={bad_val}"
            );
            assert_eq!(
                rem.video_loop_path,
                if target_idx == 1 { "" } else { r"C:\valid\v.mp4" },
                "malformed {target_key}={bad_val}"
            );
            assert_eq!(
                rem.we_workshop_id,
                if target_idx == 2 { "" } else { "54321" },
                "malformed {target_key}={bad_val}"
            );
            assert_eq!(
                rem.we_baked_video_path,
                if target_idx == 3 { "" } else { r"C:\valid\b.mp4" },
                "malformed {target_key}={bad_val}"
            );
            assert_eq!(
                rem.we_scene_title,
                if target_idx == 4 { "" } else { "Valid Title" },
                "malformed {target_key}={bad_val}"
            );
        }
    }

    // 3. Combined fault isolation: corrupt auroraRipple + corrupt rememberedSources field + out-of-range maxFps
    let combined_corrupt = r#"{
        "schemaVersion": 4,
        "theme": { "colorScheme": { "mode": "preset", "preset": "amber" } },
        "wallpaper": {
            "source": { "kind": "video-loop", "path": "D:\\loop.mp4" },
            "readabilityVeil": 0.35,
            "maxFps": 9999,
            "auroraRipple": { "frameRate": "bogus-fps" },
            "rememberedSources": {
                "staticImagePath": "C:\\still-here.png",
                "videoLoopPath": { "corrupt": true },
                "weWorkshopId": 999
            }
        }
    }"#;
    let recovered = parse_config_json(combined_corrupt);
    assert_eq!(recovered.theme, ThemeConfig {
        color_scheme: ColorSchemeConfig {
            mode: ColorThemeMode::Preset,
            preset: ColorThemePreset::Amber,
        },
        ..ThemeConfig::default()
    });
    assert!((recovered.wallpaper.readability_veil - 0.35).abs() < 1e-6);
    assert_eq!(recovered.wallpaper.max_fps, 60);
    assert_eq!(recovered.wallpaper.aurora_ripple, AuroraRippleConfig::default());
    assert_eq!(
        recovered.wallpaper.remembered_sources.static_image_path,
        r"C:\still-here.png"
    );
    // Corrupt videoLoopPath field was stripped, then active VideoLoop auto-mirrored cleanly
    assert_eq!(
        recovered.wallpaper.remembered_sources.video_loop_path,
        r"D:\loop.mp4"
    );
    assert_eq!(recovered.wallpaper.remembered_sources.we_workshop_id, "");
}

#[test]
fn generated_ts_bindings_export_remembered_stage_sources_and_wallpaper_field() {
    let gen_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../packages/generated-types/src");

    let rem_ts = fs::read_to_string(gen_dir.join("RememberedStageSources.ts"))
        .expect("read generated RememberedStageSources.ts");
    assert!(
        rem_ts.contains("export type RememberedStageSources"),
        "RememberedStageSources.ts must export type RememberedStageSources"
    );
    for field in [
        "staticImagePath: string",
        "videoLoopPath: string",
        "weWorkshopId: string",
        "weBakedVideoPath: string",
        "weSceneTitle: string",
    ] {
        assert!(
            rem_ts.contains(field),
            "RememberedStageSources.ts missing expected field `{field}`"
        );
    }

    let wp_ts = fs::read_to_string(gen_dir.join("WallpaperConfig.ts"))
        .expect("read generated WallpaperConfig.ts");
    assert!(
        wp_ts.contains("RememberedStageSources"),
        "WallpaperConfig.ts must import RememberedStageSources"
    );
    assert!(
        wp_ts.contains("rememberedSources: RememberedStageSources"),
        "WallpaperConfig.ts must expose rememberedSources: RememberedStageSources"
    );

    let index_ts =
        fs::read_to_string(gen_dir.join("index.ts")).expect("read generated index.ts");
    assert!(
        index_ts.contains("export type * from './RememberedStageSources';"),
        "index.ts must re-export RememberedStageSources"
    );
    assert!(
        index_ts.contains("export type * from './WallpaperConfig';"),
        "index.ts must re-export WallpaperConfig"
    );
}

#[test]
fn wire_messages_preserve_remembered_sources_across_patch_and_config_updated() {
    let mut cfg = ApogeeConfig::default();
    cfg.wallpaper.source = WallpaperSource::WallpaperEngineBaked {
        workshop_id: "12345".to_string(),
        baked_video_path: r"C:\baked.mp4".to_string(),
    };
    cfg.wallpaper.remembered_sources = RememberedStageSources {
        static_image_path: r"C:\wall\snow.jpg".to_string(),
        video_loop_path: r"C:\wall\loop.mp4".to_string(),
        we_workshop_id: "12345".to_string(),
        we_baked_video_path: r"C:\baked.mp4".to_string(),
        we_scene_title: "Cyber City".to_string(),
    };

    let client_msg = ClientMessage::PatchConfig {
        patch: ApogeeConfigPatch {
            wallpaper: Some(cfg.wallpaper.clone()),
            ..Default::default()
        },
    };
    let wire_client = serde_json::to_string(&client_msg).expect("serialize PatchConfig");
    let decoded_client: ClientMessage =
        serde_json::from_str(&wire_client).expect("deserialize PatchConfig");
    match decoded_client {
        ClientMessage::PatchConfig { patch } => {
            let wp = patch.wallpaper.expect("wallpaper patch present");
            assert_eq!(wp.remembered_sources, cfg.wallpaper.remembered_sources);
        }
        other => panic!("expected PatchConfig, got {other:?}"),
    }

    let server_msg = ServerMessage::ConfigUpdated {
        config: cfg.clone(),
        revision: 7,
    };
    let wire_server = serde_json::to_string(&server_msg).expect("serialize ConfigUpdated");
    let decoded_server: ServerMessage =
        serde_json::from_str(&wire_server).expect("deserialize ConfigUpdated");
    match decoded_server {
        ServerMessage::ConfigUpdated { config, revision } => {
            assert_eq!(revision, 7);
            assert_eq!(
                config.wallpaper.remembered_sources,
                cfg.wallpaper.remembered_sources
            );
        }
        other => panic!("expected ConfigUpdated, got {other:?}"),
    }
}
