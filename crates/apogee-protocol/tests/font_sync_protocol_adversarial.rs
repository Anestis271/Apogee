use apogee_protocol::{
    ClientMessage, DaemonCapabilities, FontInstallSource, FontSyncPhase, FontSyncState,
    RecommendedFontStatus, ServerMessage,
};

#[test]
fn daemon_capabilities_legacy_json_without_recommended_fonts_deserializes_and_omits_none() {
    // Legacy DaemonCapabilities payload without recommendedFonts (or systemTerminalFont)
    let legacy_json = r#"{
        "platform": "windows",
        "wallpaperWorkerAvailable": true,
        "weWorkshopSupported": false,
        "weLiveCaptureSupported": false,
        "pureRustDiff": true,
        "subpanelAttachSupported": true
    }"#;

    let caps: DaemonCapabilities =
        serde_json::from_str(legacy_json).expect("legacy DaemonCapabilities must deserialize");
    assert_eq!(caps.platform, "windows");
    assert_eq!(caps.recommended_fonts, None);
    assert_eq!(caps.system_terminal_font, None);

    // Serializing with recommended_fonts = None MUST omit the key completely
    let serialized = serde_json::to_value(&caps).expect("serialize caps");
    let obj = serialized.as_object().expect("JSON object");
    assert!(
        !obj.contains_key("recommendedFonts"),
        "recommendedFonts must be omitted when None, got: {serialized}"
    );
    assert!(
        !obj.contains_key("systemTerminalFont"),
        "systemTerminalFont must be omitted when None, got: {serialized}"
    );

    // Explicit JSON null for recommendedFonts also deserializes cleanly to None
    let null_json = r#"{
        "platform": "macos",
        "wallpaperWorkerAvailable": false,
        "weWorkshopSupported": false,
        "weLiveCaptureSupported": false,
        "pureRustDiff": true,
        "subpanelAttachSupported": true,
        "recommendedFonts": null
    }"#;
    let caps_null: DaemonCapabilities =
        serde_json::from_str(null_json).expect("null recommendedFonts must deserialize");
    assert_eq!(caps_null.recommended_fonts, None);

    // Populated recommendedFonts serializes with camelCase + kebab-case source and roundtrips
    let populated = DaemonCapabilities {
        recommended_fonts: Some(vec![
            RecommendedFontStatus {
                id: "maple-mono-nf-cn".into(),
                family: "Maple Mono NF CN".into(),
                source: FontInstallSource::System,
                download_mb: 18,
            },
            RecommendedFontStatus {
                id: "noto-sans-sc".into(),
                family: "Noto Sans SC".into(),
                source: FontInstallSource::NotNeeded,
                download_mb: 11,
            },
        ]),
        ..caps
    };
    let val = serde_json::to_value(&populated).expect("serialize populated caps");
    let fonts = val
        .get("recommendedFonts")
        .and_then(|v| v.as_array())
        .expect("recommendedFonts array");
    assert_eq!(fonts.len(), 2);
    assert_eq!(fonts[0]["source"], "system");
    assert_eq!(fonts[0]["downloadMb"], 18);
    assert_eq!(fonts[1]["source"], "not-needed");
    assert_eq!(fonts[1]["downloadMb"], 11);

    let roundtripped: DaemonCapabilities =
        serde_json::from_value(val).expect("roundtrip populated caps");
    assert_eq!(roundtripped, populated);
}

#[test]
fn client_message_sync_fonts_roundtrips_with_and_without_mirror() {
    // Without mirror: omits `mirror` key
    let msg_no_mirror = ClientMessage::SyncFonts { mirror: None };
    let val_no_mirror = serde_json::to_value(&msg_no_mirror).expect("serialize SyncFonts none");
    assert_eq!(val_no_mirror["type"], "sync_fonts");
    assert!(
        val_no_mirror.get("mirror").is_none(),
        "mirror key must be omitted when None, got: {val_no_mirror}"
    );

    let decoded_none: ClientMessage =
        serde_json::from_str(r#"{"type":"sync_fonts"}"#).expect("deserialize SyncFonts without mirror");
    match decoded_none {
        ClientMessage::SyncFonts { mirror } => assert_eq!(mirror, None),
        other => panic!("expected SyncFonts, got {other:?}"),
    }

    let decoded_null: ClientMessage = serde_json::from_str(r#"{"type":"sync_fonts","mirror":null}"#)
        .expect("deserialize SyncFonts with null mirror");
    match decoded_null {
        ClientMessage::SyncFonts { mirror } => assert_eq!(mirror, None),
        other => panic!("expected SyncFonts, got {other:?}"),
    }

    // With mirror: preserves exact mirror string
    let msg_with_mirror = ClientMessage::SyncFonts {
        mirror: Some("https://ghfast.top".into()),
    };
    let val_with_mirror =
        serde_json::to_value(&msg_with_mirror).expect("serialize SyncFonts with mirror");
    assert_eq!(val_with_mirror["type"], "sync_fonts");
    assert_eq!(val_with_mirror["mirror"], "https://ghfast.top");

    let decoded_mirror: ClientMessage =
        serde_json::from_value(val_with_mirror).expect("roundtrip SyncFonts with mirror");
    match decoded_mirror {
        ClientMessage::SyncFonts { mirror } => {
            assert_eq!(mirror.as_deref(), Some("https://ghfast.top"));
        }
        other => panic!("expected SyncFonts, got {other:?}"),
    }

    // Malformed mirror field type must fail deserialization cleanly
    assert!(
        serde_json::from_str::<ClientMessage>(r#"{"type":"sync_fonts","mirror":42}"#).is_err()
    );
}

#[test]
fn server_message_font_sync_status_roundtrips_all_phases_sources_and_omits_optional_none() {
    let all_sources = [
        (FontInstallSource::System, "system"),
        (FontInstallSource::LocalDir, "local-dir"),
        (FontInstallSource::NotNeeded, "not-needed"),
        (FontInstallSource::Missing, "missing"),
    ];

    let sample_fonts: Vec<RecommendedFontStatus> = all_sources
        .iter()
        .enumerate()
        .map(|(idx, (src, label))| RecommendedFontStatus {
            id: format!("font-{idx}"),
            family: format!("Family {label}"),
            source: *src,
            download_mb: (idx as u32) + 5,
        })
        .collect();

    let all_phases = [
        (FontSyncPhase::Idle, "idle"),
        (FontSyncPhase::Downloading, "downloading"),
        (FontSyncPhase::Verifying, "verifying"),
        (FontSyncPhase::Extracting, "extracting"),
        (FontSyncPhase::Completed, "completed"),
        (FontSyncPhase::Failed, "failed"),
    ];

    for (phase, expected_wire) in all_phases {
        // Optional fields None -> MUST be omitted from wire JSON
        let state_minimal = FontSyncState {
            phase,
            active_font_id: None,
            bytes_downloaded: 0,
            bytes_total: 12_345_678,
            error: None,
            fonts: sample_fonts.clone(),
        };
        let msg = ServerMessage::FontSyncStatus(state_minimal.clone());
        let val = serde_json::to_value(&msg).expect("serialize minimal FontSyncStatus");

        assert_eq!(val["type"], "font_sync_status");
        assert_eq!(val["phase"], expected_wire);
        assert_eq!(val["bytesDownloaded"], 0);
        assert_eq!(val["bytesTotal"], 12_345_678);
        assert!(
            val.get("activeFontId").is_none(),
            "activeFontId must be omitted when None for phase {expected_wire}: {val}"
        );
        assert!(
            val.get("error").is_none(),
            "error must be omitted when None for phase {expected_wire}: {val}"
        );

        let wire_fonts = val["fonts"].as_array().expect("fonts array");
        assert_eq!(wire_fonts.len(), all_sources.len());
        for (idx, (_, src_wire)) in all_sources.iter().enumerate() {
            assert_eq!(wire_fonts[idx]["source"], *src_wire);
            assert_eq!(wire_fonts[idx]["downloadMb"], (idx as u32) + 5);
        }

        let decoded: ServerMessage =
            serde_json::from_value(val).expect("roundtrip minimal FontSyncStatus");
        match decoded {
            ServerMessage::FontSyncStatus(inner) => assert_eq!(inner, state_minimal),
            other => panic!("expected FontSyncStatus, got {other:?}"),
        }

        // Optional fields Some -> MUST serialize as camelCase and roundtrip identically
        let state_full = FontSyncState {
            phase,
            active_font_id: Some("maple-mono-nf-cn".into()),
            bytes_downloaded: 9_876_543,
            bytes_total: 12_345_678,
            error: Some("sha256 mismatch".into()),
            fonts: sample_fonts.clone(),
        };
        let val_full = serde_json::to_value(ServerMessage::FontSyncStatus(state_full.clone()))
            .expect("serialize full FontSyncStatus");
        assert_eq!(val_full["activeFontId"], "maple-mono-nf-cn");
        assert_eq!(val_full["error"], "sha256 mismatch");

        let decoded_full: ServerMessage =
            serde_json::from_value(val_full).expect("roundtrip full FontSyncStatus");
        match decoded_full {
            ServerMessage::FontSyncStatus(inner) => assert_eq!(inner, state_full),
            other => panic!("expected FontSyncStatus, got {other:?}"),
        }
    }
}

#[test]
fn font_sync_protocol_rejects_invalid_enum_wire_casings() {
    // Reject wrong casing for FontSyncPhase
    for bad_phase in ["Idle", "DOWNLOADING", "not_a_phase", ""] {
        let json = format!(
            r#"{{"type":"font_sync_status","phase":"{bad_phase}","bytesDownloaded":0,"bytesTotal":0,"fonts":[]}}"#
        );
        assert!(
            serde_json::from_str::<ServerMessage>(&json).is_err(),
            "invalid phase `{bad_phase}` must be rejected"
        );
    }

    // Reject wrong casing for FontInstallSource
    for bad_source in ["LocalDir", "local_dir", "NotNeeded", "not_needed", "SYSTEM", ""] {
        let json = format!(
            r#"{{"id":"x","family":"X","source":"{bad_source}","downloadMb":1}}"#
        );
        assert!(
            serde_json::from_str::<RecommendedFontStatus>(&json).is_err(),
            "invalid FontInstallSource `{bad_source}` must be rejected"
        );
    }
}
