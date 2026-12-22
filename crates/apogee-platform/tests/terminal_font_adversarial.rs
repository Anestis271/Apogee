use apogee_platform::{
    parse_alacritty_font, parse_ghostty_font, parse_iterm2_xml_plist_font, parse_kitty_font,
    parse_konsole_font, parse_konsolerc_default_profile, parse_vscode_terminal_font,
    parse_windows_terminal_font, probe_system_terminal_font, sanitize_terminal_font_list,
    strip_jsonc,
};

fn assert_safe_font_output(val: &str, label: &str) {
    assert!(!val.is_empty(), "[{label}] font output must not be empty");
    assert_eq!(
        val,
        val.trim(),
        "[{label}] font output must not have leading/trailing whitespace: {val:?}"
    );
    assert!(
        !val.bytes().any(|b| b < 0x20 || b == 0x7f),
        "[{label}] font output must not contain ASCII control chars: {val:?}"
    );
    for forbidden in [
        ";",
        "{",
        "}",
        "<",
        ">",
        "\\",
        "/*",
        "*/",
        "'",
        "\"",
        "(",
        ")",
    ] {
        assert!(
            !val.contains(forbidden),
            "[{label}] font output must not contain forbidden CSS/HTML token {forbidden:?}: {val:?}"
        );
    }
    let lower = val.to_ascii_lowercase();
    for bad_kw in ["url(", "expression(", "javascript:", "@import", "body"] {
        assert!(
            !lower.contains(bad_kw),
            "[{label}] font output must not leak injection token {bad_kw:?}: {val:?}"
        );
    }
    let parts: Vec<&str> = val.split(',').map(str::trim).collect();
    assert!(
        parts.len() <= 8,
        "[{label}] font output must contain at most 8 families, got {}: {val:?}",
        parts.len()
    );
    for part in parts {
        assert!(!part.is_empty(), "[{label}] empty entry in {val:?}");
        assert!(
            part.chars().count() <= 128,
            "[{label}] family entry exceeded 128 chars ({}): {part:?}",
            part.chars().count()
        );
    }
}

// ============================================================================
// 1. sanitize_terminal_font_list: CSS/xterm injection, bounds, dedup, Unicode
// ============================================================================

#[test]
fn sanitize_rejects_css_and_xterm_injection_payloads() {
    let payloads = [
        "Maple Mono'; } body { display: none; /*",
        "Maple Mono\"; } * { opacity: 0; } /*",
        "url(http://evil.com/f.woff2)",
        "url('https://evil.example/font.ttf')",
        "expression(alert(1))",
        "var(--evil)",
        "@import url(http://evil.com/a.css)",
        "Maple\r\nMono",
        "Maple\n} body { display: none; }",
        "Maple\rMono",
        "Maple\0Mono",
        "Maple\x07Mono",
        "Maple\x1b[31mMono",
        "Maple\x7fMono",
        "Maple'Mono",
        "Maple\"Mono",
        "'Maple Mono\"",
        "\"Maple Mono'",
        "<script>alert(1)</script>",
        "Maple<Mono>",
        "Maple\\Mono",
        r"C:\Windows\Fonts\maple.ttf",
        "Maple;Mono",
        "Maple{Mono}",
        "Maple:Mono",
    ];

    for payload in payloads {
        let out = sanitize_terminal_font_list(payload);
        assert_eq!(
            out, None,
            "malicious/malformed payload {payload:?} must be rejected, got {out:?}"
        );
    }
}

#[test]
fn sanitize_drops_malicious_entries_while_preserving_valid_siblings() {
    let mixed =
        "url(http://evil.com/f.woff2), Maple Mono'; } body { display: none; /*, Maple Mono NF CN, <img src=x>";
    let out = sanitize_terminal_font_list(mixed);
    assert_eq!(
        out.as_deref(),
        Some("Maple Mono NF CN"),
        "only safe sibling entry should survive mixed list, got {out:?}"
    );
    if let Some(s) = &out {
        assert_safe_font_output(s, "mixed-malicious");
    }
}

#[test]
fn sanitize_enforces_length_and_entry_count_limits() {
    // 128 chars exact: valid boundary
    let exact_128 = "A".repeat(128);
    let out_128 = sanitize_terminal_font_list(&exact_128);
    assert_eq!(out_128.as_deref(), Some(exact_128.as_str()));

    // 129 chars and 4096 chars: overlong -> rejected
    let over_129 = "A".repeat(129);
    assert_eq!(
        sanitize_terminal_font_list(&over_129),
        None,
        "129-char family name must be rejected"
    );
    let over_huge = "B".repeat(10_000);
    assert_eq!(
        sanitize_terminal_font_list(&over_huge),
        None,
        "10000-char family name must be rejected"
    );

    // Overlong CJK family name (129 Unicode scalar values, 387 UTF-8 bytes)
    let over_cjk = "思".repeat(129);
    assert_eq!(
        sanitize_terminal_font_list(&over_cjk),
        None,
        "129-char CJK family name must be rejected"
    );

    // Overlong entry mixed with a valid entry must not leak overlong entry
    let mixed_overlong = format!("{over_129}, Maple Mono");
    let out_mixed = sanitize_terminal_font_list(&mixed_overlong);
    assert_eq!(out_mixed.as_deref(), Some("Maple Mono"));

    // >8 comma-separated valid entries capped at 8
    let twelve = (1..=12)
        .map(|i| format!("FontFamily{i}"))
        .collect::<Vec<_>>()
        .join(", ");
    let capped = sanitize_terminal_font_list(&twelve).expect("12 valid fonts should yield Some");
    assert_safe_font_output(&capped, "capped-12");
    let parts: Vec<&str> = capped.split(',').map(str::trim).collect();
    assert_eq!(parts.len(), 8, "must cap at 8 entries, got {parts:?}");
    assert_eq!(parts[0], "FontFamily1");
    assert_eq!(parts[7], "FontFamily8");
}

#[test]
fn sanitize_deduplicates_mixed_case_and_rejects_pure_css_generics_and_empty() {
    // Mixed-case duplicates collapsed preserving first-seen spelling
    let dup = sanitize_terminal_font_list(
        "Maple Mono, maple mono, MAPLE MONO, JetBrains Mono, jetbrains mono, Maple Mono",
    );
    assert_eq!(dup.as_deref(), Some("Maple Mono, JetBrains Mono"));

    // Pure CSS generic keywords and CSS-wide keywords rejected (case-insensitive)
    for generic in [
        "monospace",
        "MONOSPACE",
        "ui-monospace",
        "UI-Monospace",
        "sans-serif",
        "serif",
        "system-ui",
        "cursive",
        "fantasy",
        "inherit",
        "initial",
        "unset",
        "revert",
        "revert-layer",
        "monospace, ui-monospace, sans-serif, inherit, initial, unset",
        "'monospace', \"ui-monospace\"",
    ] {
        assert_eq!(
            sanitize_terminal_font_list(generic),
            None,
            "pure CSS generic {generic:?} must return None"
        );
    }

    // Empty / whitespace-only / comma-only / empty-quotes
    for empty in ["", "   ", "\t\r\n", ",,,", " , , , ", "''", "\"\"", "'   '"] {
        assert_eq!(
            sanitize_terminal_font_list(empty),
            None,
            "empty/blank value {empty:?} must return None"
        );
    }

    // Leading generic before real font must not block real font
    let generic_then_real = sanitize_terminal_font_list("monospace, Maple Mono");
    assert_eq!(
        generic_then_real.as_deref(),
        Some("Maple Mono"),
        "generic keyword should be stripped so real family survives"
    );
}

#[test]
fn sanitize_preserves_valid_unicode_cjk_nerd_font_and_plus_names() {
    let valid_cases = [
        ("思源黑体 CN", "思源黑体 CN"),
        ("Maple Mono NF CN", "Maple Mono NF CN"),
        ("CaskaydiaCove Nerd Font Mono", "CaskaydiaCove Nerd Font Mono"),
        ("JetBrainsMono+NF", "JetBrainsMono+NF"),
        ("  'Maple Mono NF CN', \"思源黑体 CN\", JetBrainsMono+NF  ", "Maple Mono NF CN, 思源黑体 CN, JetBrainsMono+NF"),
    ];

    for (raw, expected) in valid_cases {
        let out = sanitize_terminal_font_list(raw);
        assert_eq!(
            out.as_deref(),
            Some(expected),
            "valid font list {raw:?} should sanitize to {expected:?}, got {out:?}"
        );
        assert_safe_font_output(out.as_deref().unwrap(), raw);
    }
}

// ============================================================================
// 2. strip_jsonc: strings, escapes, comments, trailing commas, BOM
// ============================================================================

#[test]
fn strip_jsonc_preserves_comment_tokens_inside_strings_and_handles_escapes() {
    let input = r#"{
        "url": "https://example.com/a//b",
        "block": "/*not a comment*/",
        "escapedQuote": "still in string \" // not a comment /* also not */",
        "escapedBackslashBeforeEnd": "ends with backslash \\" // real line comment
        ,
        "escapedBackslashBlock": "slash \\" /* real block comment */,
        "commaInString": "keep, trailing, comma,},]", // trailing comment
    }"#;

    let stripped = strip_jsonc(input);
    let parsed: serde_json::Value =
        serde_json::from_str(&stripped).expect("stripped JSONC must be valid JSON");

    assert_eq!(parsed["url"], "https://example.com/a//b");
    assert_eq!(parsed["block"], "/*not a comment*/");
    assert_eq!(
        parsed["escapedQuote"],
        "still in string \" // not a comment /* also not */"
    );
    assert_eq!(parsed["escapedBackslashBeforeEnd"], r"ends with backslash \");
    assert_eq!(parsed["escapedBackslashBlock"], r"slash \");
    assert_eq!(parsed["commaInString"], "keep, trailing, comma,},]");
}

#[test]
fn strip_jsonc_handles_unterminated_block_comment_nested_trailing_commas_and_bom() {
    // Unterminated block comment after valid JSON
    let unterminated = r#"{"ok": true} /* unterminated block comment without closing"#;
    let stripped = strip_jsonc(unterminated);
    let v: serde_json::Value =
        serde_json::from_str(&stripped).expect("unterminated /* comment must strip cleanly");
    assert_eq!(v["ok"], true);

    // Unterminated block comment at start (must not panic)
    let _ = strip_jsonc("/* completely unterminated");

    // Nested trailing commas with interleaved comments
    let nested = r#"{
        "arr": [
            1,
            2,
            {
                "inner": [3, 4, /* comment after comma */ ], // comment
            }, // trailing comma in array
        ], // trailing comma in root
    }"#;
    let stripped_nested = strip_jsonc(nested);
    let v_nested: serde_json::Value =
        serde_json::from_str(&stripped_nested).expect("nested trailing commas must parse");
    assert_eq!(v_nested["arr"][2]["inner"][1], 4);

    // UTF-8 BOM at start of JSONC
    let bom_input = "\u{feff}{\"key\": \"val\", /* comment */}";
    let stripped_bom = strip_jsonc(bom_input);
    let v_bom: serde_json::Value =
        serde_json::from_str(&stripped_bom).expect("UTF-8 BOM JSONC must parse cleanly");
    assert_eq!(v_bom["key"], "val");

    // Block comment edge case: /*/ does NOT close itself; comments containing quotes/slashes
    let slash_star_slash = r#"{"a": 1} /*/ still in comment with "quote" // and line */"#;
    let v_sss: serde_json::Value = serde_json::from_str(&strip_jsonc(slash_star_slash))
        .expect("/*/ must NOT prematurely close block comment");
    assert_eq!(v_sss["a"], 1);

    // Line comment containing unmatched quote and /* must not corrupt following lines
    let tricky_line_comment = "{\n  // \"unclosed quote /* not a block comment\n  \"ok\": true\n}";
    let v_tricky: serde_json::Value = serde_json::from_str(&strip_jsonc(tricky_line_comment))
        .expect("line comment with quote and /* must strip cleanly");
    assert_eq!(v_tricky["ok"], true);

    // Line comment at EOF with no trailing newline and CRLF
    let eof_comment = "{\r\n  \"x\": 1\r\n} // eof no newline";
    let v_eof: serde_json::Value =
        serde_json::from_str(&strip_jsonc(eof_comment)).expect("EOF comment must parse");
    assert_eq!(v_eof["x"], 1);
}

// ============================================================================
// 3. Windows Terminal: inheritance, GUID case, legacy forms, BOM, security
// ============================================================================

#[test]
fn windows_terminal_case_insensitive_guid_and_override_precedence() {
    let jsonc = "\u{feff}{
        // Windows Terminal settings with BOM, comments, and trailing commas
        \"defaultProfile\": \"{574E775E-4F2A-5B96-AC1E-A2962A402336}\",
        \"profiles\": {
            \"defaults\": {
                \"font\": {
                    \"face\": \"Cascadia Code\"
                },
            },
            \"list\": [
                {
                    \"guid\": \"{0caa0dad-35be-5f56-a8ff-afceeeaa6101}\",
                    \"font\": { \"face\": \"Consolas\" }
                },
                {
                    \"guid\": \"{574e775e-4f2a-5b96-ac1e-a2962a402336}\",
                    \"font\": { \"face\": \"Maple Mono NF CN\" },
                },
            ],
        },
    }";

    assert_eq!(
        parse_windows_terminal_font(jsonc).as_deref(),
        Some("Maple Mono NF CN")
    );
}

#[test]
fn windows_terminal_fallback_to_defaults_on_null_empty_or_missing_default_profile() {
    // profile.font: null -> falls back to profiles.defaults.font.face
    let null_font = r#"{
        "defaultProfile": "{1111}",
        "profiles": {
            "defaults": { "font": { "face": "JetBrains Mono" } },
            "list": [
                { "guid": "{1111}", "font": null }
            ]
        }
    }"#;
    assert_eq!(
        parse_windows_terminal_font(null_font).as_deref(),
        Some("JetBrains Mono")
    );

    // profile.font.face: "" -> falls back to profiles.defaults.font.face
    let empty_face = r#"{
        "defaultProfile": "{1111}",
        "profiles": {
            "defaults": { "font": { "face": "JetBrains Mono" } },
            "list": [
                { "guid": "{1111}", "font": { "face": "   " } }
            ]
        }
    }"#;
    assert_eq!(
        parse_windows_terminal_font(empty_face).as_deref(),
        Some("JetBrains Mono")
    );

    // Missing defaultProfile -> falls back to profiles.defaults
    let missing_default = r#"{
        "profiles": {
            "defaults": { "font": { "face": "CaskaydiaCove Nerd Font Mono" } },
            "list": [
                { "guid": "{1111}", "font": { "face": "Consolas" } }
            ]
        }
    }"#;
    assert_eq!(
        parse_windows_terminal_font(missing_default).as_deref(),
        Some("CaskaydiaCove Nerd Font Mono")
    );

    // Unknown defaultProfile GUID -> falls back to profiles.defaults
    let unmatched_guid = r#"{
        "defaultProfile": "{9999}",
        "profiles": {
            "defaults": { "fontFace": "Maple Mono" },
            "list": [
                { "guid": "{1111}", "font": { "face": "Consolas" } }
            ]
        }
    }"#;
    assert_eq!(
        parse_windows_terminal_font(unmatched_guid).as_deref(),
        Some("Maple Mono")
    );
}

#[test]
fn windows_terminal_legacy_font_face_and_legacy_profiles_array() {
    // Legacy fontFace on profile overrides defaults.font.face
    let legacy_profile_prop = r#"{
        "defaultProfile": "{AAAA}",
        "profiles": {
            "defaults": { "font": { "face": "Consolas" } },
            "list": [
                { "guid": "{aaaa}", "fontFace": "Maple Mono NF CN" }
            ]
        }
    }"#;
    assert_eq!(
        parse_windows_terminal_font(legacy_profile_prop).as_deref(),
        Some("Maple Mono NF CN")
    );

    // Legacy profiles: [...] array format
    let legacy_array = r#"{
        "defaultProfile": "{BBBB}",
        "profiles": [
            { "guid": "{1111}", "fontFace": "Consolas" },
            { "guid": "{bbbb}", "fontFace": "思源黑体 CN" }
        ]
    }"#;
    assert_eq!(
        parse_windows_terminal_font(legacy_array).as_deref(),
        Some("思源黑体 CN")
    );
}

#[test]
fn windows_terminal_malicious_profile_font_never_leaks_and_malformed_json_is_safe() {
    // Malicious font in active profile with valid default
    let malicious_with_default = r#"{
        "defaultProfile": "{1111}",
        "profiles": {
            "defaults": { "font": { "face": "JetBrains Mono" } },
            "list": [
                { "guid": "{1111}", "font": { "face": "Evil'; } body { display: none; /*" } }
            ]
        }
    }"#;
    let res = parse_windows_terminal_font(malicious_with_default);
    if let Some(s) = &res {
        assert_safe_font_output(s, "wt-malicious-with-default");
        assert_eq!(s, "JetBrains Mono");
    }

    // Malicious font with no defaults -> must be None
    let malicious_no_default = r#"{
        "defaultProfile": "{1111}",
        "profiles": {
            "list": [
                { "guid": "{1111}", "font": { "face": "url(http://evil.com/f.woff2)" } }
            ]
        }
    }"#;
    assert_eq!(parse_windows_terminal_font(malicious_no_default), None);

    // Malformed / wrong-type inputs
    for bad in [
        "",
        "not json",
        "{}",
        r#"{"profiles": 123}"#,
        r#"{"profiles": {"list": "bad", "defaults": "bad"}}"#,
        r#"{"defaultProfile": 123, "profiles": {"list": [null, 42]}}"#,
    ] {
        assert_eq!(parse_windows_terminal_font(bad), None);
    }
}

// ============================================================================
// 4. VS Code settings.jsonc
// ============================================================================

#[test]
fn vscode_terminal_font_parses_jsonc_bom_and_ignores_editor_font() {
    let jsonc = "\u{feff}{
        // URL inside string must not break strip_jsonc
        \"http.proxy\": \"http://127.0.0.1:7890\",
        \"editor.fontFamily\": \"Fira Code\",
        /* terminal font with fallback */
        \"terminal.integrated.fontFamily\": \"'Maple Mono NF CN', 'JetBrains Mono', monospace\",
    }";
    let parsed = parse_vscode_terminal_font(jsonc).expect("should parse VS Code terminal font");
    assert_safe_font_output(&parsed, "vscode-valid");
    assert!(parsed.starts_with("Maple Mono NF CN"));

    // Only editor.fontFamily present -> must NOT be used as terminal font
    let editor_only = r#"{ "editor.fontFamily": "Fira Code" }"#;
    assert_eq!(parse_vscode_terminal_font(editor_only), None);

    // Injection / pure generic / non-string
    for bad in [
        r#"{ "terminal.integrated.fontFamily": "monospace" }"#,
        r#"{ "terminal.integrated.fontFamily": "Evil'; } body { display: none; /*" }"#,
        r#"{ "terminal.integrated.fontFamily": 14 }"#,
        r#"{ "terminal.integrated.fontFamily": null }"#,
        r#"{ "terminal.integrated.fontFamily": "" }"#,
    ] {
        assert_eq!(parse_vscode_terminal_font(bad), None);
    }
}

// ============================================================================
// 5. Ghostty, Kitty, Alacritty
// ============================================================================

#[test]
fn ghostty_font_comments_multiple_lines_and_variant_keys() {
    // Inline comment + ignore bold/italic/commented lines
    let conf = r#"
# font-family = ShouldBeIgnored
font-family-bold = BoldOnly
font-family-italic = ItalicOnly
font-family-bold-italic = BoldItalicOnly
font-family = Maple Mono # inline comment
font-size = 13
"#;
    assert_eq!(parse_ghostty_font(conf).as_deref(), Some("Maple Mono"));

    // Multiple font-family lines in Ghostty (fallback chain)
    let multi = r#"
font-family = Maple Mono NF CN
font-family = "思源黑体 CN"
"#;
    let out = parse_ghostty_font(multi).expect("multiple font-family lines must parse");
    assert_safe_font_output(&out, "ghostty-multi");
    assert_eq!(
        out, "Maple Mono NF CN, 思源黑体 CN",
        "multiple Ghostty font-family lines should build fallback chain"
    );

    // Only bold/italic variants -> None
    let variants_only = "font-family-bold = JetBrains Mono\nfont-family-italic = Fira Code\n";
    assert_eq!(parse_ghostty_font(variants_only), None);

    // Injection / pure generic
    assert_eq!(
        parse_ghostty_font("font-family = Evil'; } body { display: none; /*"),
        None
    );
    assert_eq!(parse_ghostty_font("font-family = monospace"), None);
}

#[test]
fn kitty_font_auto_structured_family_and_comments() {
    // font_family auto MUST return None
    for auto_case in [
        "font_family auto",
        "font_family AUTO",
        "font_family   auto   # default",
    ] {
        assert_eq!(
            parse_kitty_font(auto_case),
            None,
            "kitty {auto_case:?} must return None"
        );
    }

    // Modern kitty family="..." syntax (with extra traits)
    assert_eq!(
        parse_kitty_font(r#"font_family family="Maple Mono NF" style=Regular"#).as_deref(),
        Some("Maple Mono NF")
    );
    assert_eq!(
        parse_kitty_font(r#"font_family family='CaskaydiaCove Nerd Font Mono'"#).as_deref(),
        Some("CaskaydiaCove Nerd Font Mono")
    );

    // Classic kitty font_family with inline comment + unrelated bold_font
    let classic = r#"
# font_family CommentedOut
bold_font JetBrains Mono Bold
italic_font JetBrains Mono Italic
font_family Maple Mono NF CN # my terminal font
"#;
    assert_eq!(
        parse_kitty_font(classic).as_deref(),
        Some("Maple Mono NF CN")
    );

    // Only bold_font -> None
    assert_eq!(parse_kitty_font("bold_font Maple Mono Bold"), None);

    // Injection
    assert_eq!(
        parse_kitty_font("font_family url(http://evil.com/f.woff2)"),
        None
    );
}

#[test]
fn alacritty_font_respects_normal_section_and_ignores_bold_italic() {
    // MUST NOT grab [font.bold] when [font.normal] is absent
    let bold_only = r#"
[font.bold]
family = "BoldTrapFont"

[font.italic]
family = "ItalicTrapFont"

[font.bold_italic]
family = "BoldItalicTrapFont"
"#;
    assert_eq!(
        parse_alacritty_font(bold_only),
        None,
        "Alacritty parser must NEVER grab [font.bold] or [font.italic]"
    );

    // [font.bold] placed BEFORE [font.normal] must still pick [font.normal]
    let bold_before_normal = r#"
[font.bold]
family = "BoldTrapFont"

[font.normal]
family = "Maple Mono NF CN" # comment
style = "Regular"
"#;
    assert_eq!(
        parse_alacritty_font(bold_before_normal).as_deref(),
        Some("Maple Mono NF CN")
    );

    // [font.bold] placed AFTER [font.normal] must NEVER overwrite [font.normal]
    let normal_then_bold = r#"
[font.normal] # normal font section
family = 'Maple Mono NF'
style = "Regular"

[font.bold]
family = "BoldOverwriteTrap"
"#;
    assert_eq!(
        parse_alacritty_font(normal_then_bold).as_deref(),
        Some("Maple Mono NF"),
        "[font.bold] after [font.normal] must not overwrite [font.normal]"
    );

    // [window] with a family key must be ignored
    let wrong_section = "[window]\nfamily = \"WindowFake\"\n";
    assert_eq!(parse_alacritty_font(wrong_section), None);

    // Inline table under [font]
    let inline_normal = r#"
[font]
bold = { family = "BoldTrap" }
normal = { family = "JetBrainsMono+NF", style = "Regular" }
"#;
    assert_eq!(
        parse_alacritty_font(inline_normal).as_deref(),
        Some("JetBrainsMono+NF")
    );

    // Malicious family in [font.normal]
    let malicious = "[font.normal]\nfamily = \"Evil'; } body { display: none; /*\"\n";
    assert_eq!(parse_alacritty_font(malicious), None);
}

// ============================================================================
// 6. Konsole: konsolerc path traversal & profile Font=
// ============================================================================

#[test]
fn konsole_default_profile_blocks_path_traversal_and_accepts_valid_name() {
    let valid_rc = "[Desktop Entry]\nDefaultProfile=Apogee.profile\n";
    assert_eq!(
        parse_konsolerc_default_profile(valid_rc).as_deref(),
        Some("Apogee.profile")
    );

    let traversal_payloads = [
        "[Desktop Entry]\nDefaultProfile=../../etc/passwd\n",
        "[Desktop Entry]\nDefaultProfile=..\\..\\Windows\\win.ini\n",
        "[Desktop Entry]\nDefaultProfile=/etc/passwd\n",
        "[Desktop Entry]\nDefaultProfile=sub/dir/evil.profile\n",
        "[Desktop Entry]\nDefaultProfile=C:\\evil.profile\n",
        "[Desktop Entry]\nDefaultProfile=..\n",
        "[Desktop Entry]\nDefaultProfile=.\n",
        "[Desktop Entry]\nDefaultProfile=foo\0bar.profile\n",
        "[Desktop Entry]\nDefaultProfile=\n",
        "[Desktop Entry]\nDefaultProfile=   \n",
        "# DefaultProfile=Commented.profile\n",
    ];

    for rc in traversal_payloads {
        let out = parse_konsolerc_default_profile(rc);
        assert_eq!(
            out, None,
            "path-traversal/invalid konsolerc {rc:?} must be rejected, got {out:?}"
        );
    }
}

#[test]
fn konsole_profile_font_extracts_family_and_rejects_malicious() {
    let profile = r#"
[Appearance]
ColorScheme=Breeze
Font=Maple Mono NF CN,12,-1,5,50,0,0,0,0,0

[General]
Name=Apogee
"#;
    assert_eq!(
        parse_konsole_font(profile).as_deref(),
        Some("Maple Mono NF CN")
    );

    // Unrelated section should not be mistakenly parsed if outside [Appearance]
    let malicious = "[Appearance]\nFont=Evil'; } body { display: none; /*,12,-1,5,50,0,0,0,0,0\n";
    assert_eq!(parse_konsole_font(malicious), None);

    let generic = "[Appearance]\nFont=monospace,11,-1,5,50,0,0,0,0,0\n";
    assert_eq!(parse_konsole_font(generic), None);
}

// ============================================================================
// 7. iTerm2 XML plist: Default Bookmark Guid matching, size strip, binary/DoS
// ============================================================================

#[test]
fn iterm2_xml_plist_matches_second_bookmark_and_strips_trailing_point_size() {
    // Realistic iTerm2 plist: nested color <dict> inside bookmarks, and Default Bookmark Guid
    // appearing both before and after New Bookmarks.
    let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Default Bookmark Guid</key>
    <string>SECOND-GUID-2222</string>
    <key>New Bookmarks</key>
    <array>
        <dict>
            <key>Background Color</key>
            <dict>
                <key>Red Component</key>
                <real>0.1</real>
            </dict>
            <key>Guid</key>
            <string>FIRST-GUID-1111</string>
            <key>Normal Font</key>
            <string>Monaco 12</string>
        </dict>
        <dict>
            <key>Ansi 0 Color</key>
            <dict>
                <key>Guid</key>
                <string>NESTED-FAKE-GUID</string>
            </dict>
            <key>Guid</key>
            <string>SECOND-GUID-2222</string>
            <key>Normal Font</key>
            <string>MesloLGS NF 13</string>
        </dict>
    </array>
</dict>
</plist>"#;

    assert_eq!(
        parse_iterm2_xml_plist_font(xml).as_deref(),
        Some("MesloLGS NF")
    );

    // Default Bookmark Guid placed AFTER New Bookmarks (plist dicts are unordered)
    let xml_guid_after = r#"<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
    <key>New Bookmarks</key>
    <array>
        <dict>
            <key>Guid</key>
            <string>FIRST-GUID-1111</string>
            <key>Normal Font</key>
            <string>Monaco 12</string>
        </dict>
        <dict>
            <key>Guid</key>
            <string>SECOND-GUID-2222</string>
            <key>Normal Font</key>
            <string>MesloLGS NF 13</string>
        </dict>
    </array>
    <key>Default Bookmark Guid</key>
    <string>SECOND-GUID-2222</string>
</dict>
</plist>"#;
    assert_eq!(
        parse_iterm2_xml_plist_font(xml_guid_after).as_deref(),
        Some("MesloLGS NF"),
        "Default Bookmark Guid after New Bookmarks must still match second bookmark"
    );

    // Fractional point size stripping
    let fractional = xml.replace("MesloLGS NF 13", "CaskaydiaCove Nerd Font Mono 13.5");
    assert_eq!(
        parse_iterm2_xml_plist_font(&fractional).as_deref(),
        Some("CaskaydiaCove Nerd Font Mono")
    );

    // Malicious font inside plist
    let malicious = xml.replace("MesloLGS NF 13", "Evil'; } body { display: none; /* 13");
    assert_eq!(parse_iterm2_xml_plist_font(&malicious), None);
}

#[test]
fn iterm2_xml_plist_handles_binary_bplist_and_pathological_garbage_without_panicking() {
    // Binary plist header + NUL / control bytes
    let bplist = "bplist00\x00\x01\x02\x03\x04\x05\x06\x07Normal Font\x00MesloLGS NF 13";
    assert_eq!(
        parse_iterm2_xml_plist_font(bplist),
        None,
        "binary bplist00 input must fail gracefully returning None"
    );

    // Deeply nested XML tags (DoS / stack-overflow probe)
    let mut deeply_nested = String::with_capacity(64 * 1024);
    for _ in 0..3000 {
        deeply_nested.push_str("<dict><array>");
    }
    for _ in 0..3000 {
        deeply_nested.push_str("</array></dict>");
    }
    assert_eq!(parse_iterm2_xml_plist_font(&deeply_nested), None);

    // Huge unclosed / garbage input (~512 KB)
    let huge_garbage = "<key>New Bookmarks</key><string>".repeat(16_000);
    assert_eq!(parse_iterm2_xml_plist_font(&huge_garbage), None);

    // Empty / truncated
    for bad in ["", "<plist>", "<dict><key>Normal Font</key><string>"] {
        assert_eq!(parse_iterm2_xml_plist_font(bad), None);
    }
}

// ============================================================================
// 8. Live probe_system_terminal_font safety & idempotency
// ============================================================================

#[test]
fn probe_system_terminal_font_is_safe_and_idempotent() {
    if let Some(font) = probe_system_terminal_font() {
        assert_safe_font_output(&font, "live-probe");
        assert_eq!(
            sanitize_terminal_font_list(&font).as_deref(),
            Some(font.as_str()),
            "probe_system_terminal_font output must already be cleanly sanitized"
        );
    }
}
