use apogee_platform::{
    ForegroundHostWindow, is_matching_host_process_image, probe_foreground_host_window,
};

#[test]
fn is_matching_host_process_image_accepts_valid_windows_posix_and_case_variants() {
    let valid_paths = [
        r"C:\Users\Me\AppData\Local\Programs\Antigravity\Antigravity.exe",
        r"C:\Program Files\Antigravity\antigravity.exe",
        r"D:\Apps\ANTIGRAVITY.EXE",
        "D:/Apps/ANTIGRAVITY.EXE",
        r"C:\Users/Me\Programs/Antigravity.ExE",
        r"\\server\share\Antigravity\Antigravity.exe",
        r"\\?\C:\Program Files\Antigravity\Antigravity.exe",
        r"\Device\HarddiskVolume3\Users\Me\AppData\Local\Programs\Antigravity\Antigravity.exe",
        r"C:\Program Files (x86)\Antigravity.v2\Antigravity.exe",
        "/opt/antigravity/antigravity",
        "/opt/antigravity.bak/ANTIGRAVITY",
        "/Applications/Antigravity.app/Contents/MacOS/Antigravity",
        "/usr/local/bin/antigravity.exe",
        "antigravity",
        "ANTIGRAVITY",
        "antigravity.exe",
        "antigravity.Exe",
        "AnTiGrAvItY.eXe",
    ];

    for stem in ["antigravity", "Antigravity", "ANTIGRAVITY", "aNtIgRaViTy"] {
        for path in valid_paths {
            assert!(
                is_matching_host_process_image(path, stem),
                "expected match for path={path:?} stem={stem:?}"
            );
        }
    }

    // Non-Antigravity custom stem with hyphen and deeply nested path
    let deep_prefix = "dir/".repeat(256);
    let deep_win = format!(r"C:\{}\Code-Insiders.EXE", deep_prefix.replace('/', r"\"));
    let deep_posix = format!("/{deep_prefix}code-insiders");
    assert!(is_matching_host_process_image(&deep_win, "code-insiders"));
    assert!(is_matching_host_process_image(&deep_posix, "Code-Insiders"));
}

#[test]
fn is_matching_host_process_image_rejects_prefix_suffix_substring_and_extension_spoofing() {
    let spoofed_paths = [
        // Parent directory name matches, executable does not
        r"C:\Antigravity\evil.exe",
        r"C:\Antigravity.exe\evil.exe",
        "/opt/antigravity/helper",
        "/opt/antigravity.exe/other",
        // Prefix spoofing
        r"C:\Apps\AntigravityHelper.exe",
        r"C:\Apps\Antigravity-Updater.exe",
        r"C:\Apps\Antigravity_crashpad.exe",
        r"C:\Apps\Antigravity2.exe",
        "/opt/antigravity-agent",
        // Suffix spoofing
        r"C:\Apps\my-antigravity.exe",
        r"C:\Apps\fake_antigravity.exe",
        r"C:\Apps\notantigravity.exe",
        "/opt/sub-antigravity",
        // Substring spoofing
        r"C:\Apps\pre-antigravity-post.exe",
        r"C:\Apps\xAntigravityy.exe",
        // Double extension & alternate extension spoofing
        r"C:\Apps\Antigravity.exe.bak",
        r"C:\Apps\Antigravity.exe.exe",
        r"C:\Apps\Antigravity.EXE.exe",
        r"C:\Apps\Antigravity.bat",
        r"C:\Apps\Antigravity.cmd",
        r"C:\Apps\Antigravity.com",
        r"C:\Apps\Antigravity.dll",
        r"C:\Apps\Antigravity.scr",
        r"C:\Apps\Antigravity.ps1",
        r"C:\Apps\Antigravity.ex",
        r"C:\Apps\Antigravity.exee",
        r"C:\Apps\Antigravity.",
        r"C:\Apps\.antigravity.exe",
        // Internal whitespace in filename
        r"C:\Apps\ Antigravity.exe",
        r"C:\Apps\Antigravity .exe",
        // Directory / trailing separator / path traversal segments
        r"C:\Apps\Antigravity\",
        r"C:\Apps\Antigravity.exe\",
        "/opt/antigravity/",
        "/opt/antigravity.exe/",
        r"\",
        "/",
        r"C:\Apps\Antigravity\.",
        r"C:\Apps\Antigravity\..",
        r"C:\Apps\Antigravity.exe\..\evil.exe",
        // NTFS alternate data stream & NUL byte spoofing
        r"C:\Apps\Antigravity.exe:evil.exe",
        r"C:\Apps\Antigravity:stream",
        "C:\\Apps\\Antigravity.exe\0evil",
        "C:\\Apps\\Antigravity\0.exe",
        // Cyrillic capital 'А' (U+0410) homoglyph spoofing
        "C:\\Apps\\\u{0410}ntigravity.exe",
        // Deeply nested wrong binary
        "/a/b/c/antigravity/d/e/f/evil.exe",
    ];

    for path in spoofed_paths {
        assert!(
            !is_matching_host_process_image(path, "antigravity"),
            "must strictly reject spoofed path={path:?}"
        );
    }
}

#[test]
fn is_matching_host_process_image_rejects_empty_and_whitespace_inputs() {
    let blank_paths = ["", " ", "   ", "\t\r\n", ".exe", ".EXE", r"C:\Apps\.exe", "/bin/.exe"];
    for path in blank_paths {
        assert!(
            !is_matching_host_process_image(path, "antigravity"),
            "must reject blank/extension-only path={path:?}"
        );
    }

    let blank_stems = ["", " ", "   ", "\t\r\n"];
    let candidate_paths = [
        r"C:\Users\Me\Antigravity.exe",
        "/opt/antigravity/antigravity",
        "",
        "   ",
        ".exe",
        r"C:\Apps\.exe",
        r"C:\Apps\   .exe",
        r"C:\Apps\Antigravity\",
        "/",
    ];
    for stem in blank_stems {
        for path in candidate_paths {
            assert!(
                !is_matching_host_process_image(path, stem),
                "must reject blank expected_stem={stem:?} for path={path:?}"
            );
        }
    }
}

#[test]
fn probe_foreground_host_window_never_panics_and_upholds_platform_invariants() {
    for _ in 0..5 {
        let probed: Option<ForegroundHostWindow> = probe_foreground_host_window();

        #[cfg(target_os = "windows")]
        {
            let fw = probed.expect("Windows probe_foreground_host_window must return Some(...)");
            let ForegroundHostWindow { focused, title } = fw;
            if !focused {
                assert!(
                    title.is_none(),
                    "unfocused Windows probe must not report a title, got {title:?}"
                );
            }
            if let Some(ref t) = title {
                assert!(!t.is_empty(), "reported foreground title must be non-empty");
                assert_eq!(
                    t.as_str(),
                    t.trim(),
                    "reported foreground title must be trimmed, got {t:?}"
                );
                assert!(
                    !t.contains('\0'),
                    "reported foreground title must not contain embedded NUL bytes: {t:?}"
                );
            }
        }

        #[cfg(not(target_os = "windows"))]
        {
            assert!(
                probed.is_none(),
                "non-Windows probe_foreground_host_window must return None, got {probed:?}"
            );
        }
    }
}
