use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use apogee_platform::{
    InstalledFontSource, InstalledFontStatus, RECOMMENDED_FONT_CATALOG,
    matches_recommended_font_stem, probe_recommended_fonts, probe_recommended_fonts_in_dirs,
};

static NEXT_TMP_ID: AtomicU64 = AtomicU64::new(0);

struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new(label: &str) -> Self {
        let id = NEXT_TMP_ID.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "apogee-platform-font-adv-{}-{}-{}",
            label,
            std::process::id(),
            id
        ));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).expect("create temp dir");
        Self { path }
    }

    fn path(&self) -> &Path {
        &self.path
    }

    fn write_file(&self, rel: &str, bytes: &[u8]) -> PathBuf {
        let full = self.path.join(rel);
        if let Some(parent) = full.parent() {
            fs::create_dir_all(parent).expect("create parent dirs");
        }
        fs::write(&full, bytes).expect("write test file");
        full
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

fn find_status<'a>(statuses: &'a [InstalledFontStatus], id: &str) -> &'a InstalledFontStatus {
    statuses
        .iter()
        .find(|s| s.id == id)
        .unwrap_or_else(|| panic!("expected font status for id `{id}` in {statuses:?}"))
}

#[test]
fn catalog_contains_expected_recommended_fonts() {
    assert!(
        RECOMMENDED_FONT_CATALOG
            .iter()
            .any(|(id, family, mb)| *id == "maple-mono-nf-cn" && !family.is_empty() && *mb > 0),
        "catalog must include maple-mono-nf-cn with non-empty family and positive size"
    );
    assert!(
        RECOMMENDED_FONT_CATALOG
            .iter()
            .any(|(id, family, mb)| *id == "noto-sans-sc" && !family.is_empty() && *mb > 0),
        "catalog must include noto-sans-sc with non-empty family and positive size"
    );
}

#[test]
fn macos_noto_sans_sc_is_always_not_needed_while_maple_mono_checks_priority() {
    let empty_sys = TempDir::new("macos-empty-sys");
    let empty_local = TempDir::new("macos-empty-local");

    // All dirs and registry empty: noto-sans-sc MUST be NotNeeded, maple-mono-nf-cn MUST be Missing.
    let statuses = probe_recommended_fonts_in_dirs(
        &[empty_sys.path().to_path_buf()],
        &[],
        empty_local.path(),
        true,
    );
    assert_eq!(
        find_status(&statuses, "noto-sans-sc").source,
        InstalledFontSource::NotNeeded,
        "macOS must preserve native PingFang SC and never mark noto-sans-sc Missing"
    );
    assert_eq!(
        find_status(&statuses, "maple-mono-nf-cn").source,
        InstalledFontSource::Missing
    );

    // Even with zero system_dirs and nonexistent local dir, noto-sans-sc stays NotNeeded.
    let missing_local = empty_local.path().join("does-not-exist");
    let statuses_none = probe_recommended_fonts_in_dirs(&[], &[], &missing_local, true);
    assert_eq!(
        find_status(&statuses_none, "noto-sans-sc").source,
        InstalledFontSource::NotNeeded
    );
    assert_eq!(
        find_status(&statuses_none, "maple-mono-nf-cn").source,
        InstalledFontSource::Missing
    );

    // Populate LocalDir with Maple Mono NF CN (and even Noto Sans SC):
    // maple-mono-nf-cn -> LocalDir, noto-sans-sc -> still NotNeeded on macOS.
    empty_local.write_file("MapleMono-NF-CN-Regular.ttf", b"fake-ttf");
    empty_local.write_file("NotoSansSC-VF.ttf", b"fake-ttf");
    let statuses_local = probe_recommended_fonts_in_dirs(
        &[empty_sys.path().to_path_buf()],
        &[],
        empty_local.path(),
        true,
    );
    assert_eq!(
        find_status(&statuses_local, "maple-mono-nf-cn").source,
        InstalledFontSource::LocalDir
    );
    assert_eq!(
        find_status(&statuses_local, "noto-sans-sc").source,
        InstalledFontSource::NotNeeded
    );

    // Populate System dir with Maple Mono NF CN -> System overrides LocalDir on macOS too.
    empty_sys.write_file("MapleMono-NF-CN-Regular.ttf", b"fake-ttf");
    let statuses_sys = probe_recommended_fonts_in_dirs(
        &[empty_sys.path().to_path_buf()],
        &[],
        empty_local.path(),
        true,
    );
    assert_eq!(
        find_status(&statuses_sys, "maple-mono-nf-cn").source,
        InstalledFontSource::System
    );
    assert_eq!(
        find_status(&statuses_sys, "noto-sans-sc").source,
        InstalledFontSource::NotNeeded
    );
}

#[test]
fn non_macos_priority_order_system_overrides_local_overrides_missing() {
    let sys_dir = TempDir::new("prio-sys");
    let local_dir = TempDir::new("prio-local");

    // 1. Both empty -> both Missing
    let s0 = probe_recommended_fonts_in_dirs(
        &[sys_dir.path().to_path_buf()],
        &[],
        local_dir.path(),
        false,
    );
    assert_eq!(
        find_status(&s0, "maple-mono-nf-cn").source,
        InstalledFontSource::Missing
    );
    assert_eq!(
        find_status(&s0, "noto-sans-sc").source,
        InstalledFontSource::Missing
    );

    // 2. Both in LocalDir only -> LocalDir overrides Missing
    local_dir.write_file("MapleMono-NF-CN-Regular.ttf", b"local");
    local_dir.write_file("NotoSansSC[wght].woff2", b"local");
    let s1 = probe_recommended_fonts_in_dirs(
        &[sys_dir.path().to_path_buf()],
        &[],
        local_dir.path(),
        false,
    );
    assert_eq!(
        find_status(&s1, "maple-mono-nf-cn").source,
        InstalledFontSource::LocalDir
    );
    assert_eq!(
        find_status(&s1, "noto-sans-sc").source,
        InstalledFontSource::LocalDir
    );

    // 3. Only maple-mono-nf-cn in System dir -> maple becomes System, noto stays LocalDir
    sys_dir.write_file("MapleMono-NF-CN-Bold.otf", b"sys");
    let s2 = probe_recommended_fonts_in_dirs(
        &[sys_dir.path().to_path_buf()],
        &[],
        local_dir.path(),
        false,
    );
    assert_eq!(
        find_status(&s2, "maple-mono-nf-cn").source,
        InstalledFontSource::System
    );
    assert_eq!(
        find_status(&s2, "noto-sans-sc").source,
        InstalledFontSource::LocalDir
    );

    // 4. Both in System dir -> both System (overrides LocalDir)
    sys_dir.write_file("NotoSansCJKsc-VF.ttf", b"sys");
    let s3 = probe_recommended_fonts_in_dirs(
        &[sys_dir.path().to_path_buf()],
        &[],
        local_dir.path(),
        false,
    );
    assert_eq!(
        find_status(&s3, "maple-mono-nf-cn").source,
        InstalledFontSource::System
    );
    assert_eq!(
        find_status(&s3, "noto-sans-sc").source,
        InstalledFontSource::System
    );
}

#[test]
fn registry_detection_matches_valid_entries_and_rejects_malformed_or_unrelated_values() {
    let empty_local = TempDir::new("reg-local");

    // Malformed, unrelated, and near-miss registry names MUST NOT trigger false positives.
    let noise_registry: Vec<String> = vec![
        String::new(),
        "   ".into(),
        "\0\r\n\t".into(),
        "Segoe UI (TrueType)".into(),
        "Microsoft YaHei & Microsoft YaHei UI (TrueType)".into(),
        "Cascadia Code NF (TrueType)".into(),
        "JetBrains Mono (TrueType)".into(),
        "Maple Mono Regular (TrueType)".into(),
        "Maple Mono VF (TrueType)".into(),
        "Maple Mono NF Regular (TrueType)".into(),
        "Maple Mono CN Regular (TrueType)".into(),
        "Noto Serif SC (TrueType)".into(),
        "Noto Serif CJK SC (OpenType)".into(),
        "Noto Sans JP (TrueType)".into(),
        "Noto Sans TC (TrueType)".into(),
        "Noto Sans HK (TrueType)".into(),
        "Noto Sans KR (TrueType)".into(),
        "Noto Sans CJK JP (OpenType)".into(),
        "Noto Sans (TrueType)".into(),
        "Source Han Sans SC (OpenType)".into(),
    ];
    let s_noise =
        probe_recommended_fonts_in_dirs(&[], &noise_registry, empty_local.path(), false);
    assert_eq!(
        find_status(&s_noise, "maple-mono-nf-cn").source,
        InstalledFontSource::Missing,
        "noise/near-miss registry names must not match maple-mono-nf-cn"
    );
    assert_eq!(
        find_status(&s_noise, "noto-sans-sc").source,
        InstalledFontSource::Missing,
        "noise/near-miss registry names must not match noto-sans-sc"
    );

    // Valid Maple Mono NF CN registry entry with completely empty dirs -> System
    let reg_maple = vec!["Maple Mono NF CN Regular (TrueType)".to_string()];
    let s_maple = probe_recommended_fonts_in_dirs(&[], &reg_maple, empty_local.path(), false);
    assert_eq!(
        find_status(&s_maple, "maple-mono-nf-cn").source,
        InstalledFontSource::System
    );
    assert_eq!(
        find_status(&s_maple, "noto-sans-sc").source,
        InstalledFontSource::Missing
    );

    // Valid Noto Sans SC registry entry with completely empty dirs -> System
    let reg_noto = vec!["Noto Sans CJK SC (OpenType)".to_string()];
    let s_noto = probe_recommended_fonts_in_dirs(&[], &reg_noto, empty_local.path(), false);
    assert_eq!(
        find_status(&s_noto, "maple-mono-nf-cn").source,
        InstalledFontSource::Missing
    );
    assert_eq!(
        find_status(&s_noto, "noto-sans-sc").source,
        InstalledFontSource::System
    );

    // Registry System entry MUST override LocalDir
    empty_local.write_file("MapleMono-NF-CN-Regular.ttf", b"local");
    let s_override =
        probe_recommended_fonts_in_dirs(&[], &reg_maple, empty_local.path(), false);
    assert_eq!(
        find_status(&s_override, "maple-mono-nf-cn").source,
        InstalledFontSource::System
    );
}

#[test]
fn matches_recommended_font_stem_handles_separators_case_and_rejects_false_positives() {
    // Maple Mono NF CN valid stems (case, hyphens, underscores, spaces, brackets)
    let maple_valid = [
        "MapleMono-NF-CN-Regular",
        "maple_mono_nf_cn_bold",
        "MAPLE-MONO-NF-CN-ITALIC",
        "Maple Mono NF CN",
        "Maple Mono NF CN SemiBold (TrueType)",
        "MapleMono-NF-CN[wght]",
        "MapleMonoNFCN-Regular",
        "MapleMono_NF-CN_LightItalic",
    ];
    for stem in maple_valid {
        assert!(
            matches_recommended_font_stem("maple-mono-nf-cn", stem),
            "expected maple-mono-nf-cn to accept `{stem}`"
        );
        assert!(
            !matches_recommended_font_stem("noto-sans-sc", stem),
            "noto-sans-sc must not accept maple stem `{stem}`"
        );
    }

    // Maple Mono NF CN false-positive traps
    let maple_invalid = [
        "",
        "   ",
        "MapleMono-Regular",
        "MapleMono-Bold",
        "MapleMono-VF",
        "MapleMono[wght]",
        "MapleMono-NF-Regular",
        "MapleMono-NF-Bold",
        "MapleMono-CN-Regular",
        "Maple-NF-CN-Regular",
        "JetBrainsMono-NF-CN",
        "FiraCode-NF-CN",
        "nf-cn",
        "MapleMono",
    ];
    for stem in maple_invalid {
        assert!(
            !matches_recommended_font_stem("maple-mono-nf-cn", stem),
            "maple-mono-nf-cn MUST reject false positive `{stem}`"
        );
    }

    // Noto Sans SC valid stems
    let noto_valid = [
        "NotoSansSC[wght]",
        "NotoSansSC-VF",
        "NotoSansSC-Regular",
        "NotoSansCJKsc-VF",
        "NotoSansCJKsc-Regular",
        "Noto Sans SC",
        "noto_sans_sc_medium",
        "NOTO-SANS-CJK-SC-BOLD",
        "Noto Sans CJK SC (OpenType)",
    ];
    for stem in noto_valid {
        assert!(
            matches_recommended_font_stem("noto-sans-sc", stem),
            "expected noto-sans-sc to accept `{stem}`"
        );
        assert!(
            !matches_recommended_font_stem("maple-mono-nf-cn", stem),
            "maple-mono-nf-cn must not accept noto stem `{stem}`"
        );
    }

    // Noto Sans SC false-positive traps
    let noto_invalid = [
        "",
        "   ",
        "NotoSerifSC-VF",
        "NotoSerifSC-Regular",
        "NotoSerifCJKsc-Regular",
        "NotoSansJP-VF",
        "NotoSansTC-VF",
        "NotoSansHK-VF",
        "NotoSansKR-VF",
        "NotoSansCJKjp-VF",
        "NotoSansCJKtc-Regular",
        "NotoSansCJKkr-Bold",
        "NotoSans-Regular",
        "NotoSans[wght]",
        "NotoSansMono-Regular",
        "SourceHanSansSC-Regular",
        "PingFangSC-Regular",
    ];
    for stem in noto_invalid {
        assert!(
            !matches_recommended_font_stem("noto-sans-sc", stem),
            "noto-sans-sc MUST reject false positive `{stem}`"
        );
    }

    // Unknown font IDs must always return false
    for unknown_id in ["", "unknown-font", "maple-mono", "MAPLE-MONO-NF-CN", "noto-serif-sc"] {
        assert!(
            !matches_recommended_font_stem(unknown_id, "MapleMono-NF-CN-Regular"),
            "unknown font id `{unknown_id}` must return false"
        );
        assert!(
            !matches_recommended_font_stem(unknown_id, "NotoSansSC-VF"),
            "unknown font id `{unknown_id}` must return false"
        );
    }
}

#[test]
fn non_font_extensions_and_directories_are_ignored() {
    let sys_dir = TempDir::new("ext-sys");
    let local_dir = TempDir::new("ext-local");

    let non_font_names = [
        "MapleMono-NF-CN-Regular.txt",
        "MapleMono-NF-CN-Regular.exe",
        "MapleMono-NF-CN-Regular.ttf.bak",
        "MapleMono-NF-CN-Regular.woff2.tmp",
        "MapleMono-NF-CN-Regular.zip",
        "MapleMono-NF-CN-Regular",
        "NotoSansSC-VF.txt",
        "NotoSansSC-VF.exe",
        "NotoSansSC-VF.ttf.bak",
        "NotoSansSC-VF.json",
        "NotoSansSC-VF.dll",
        "NotoSansSC-VF",
    ];

    for name in non_font_names {
        sys_dir.write_file(name, b"not-a-font");
        local_dir.write_file(name, b"not-a-font");
    }

    // Directory masquerading as a .ttf file must also be ignored
    fs::create_dir_all(sys_dir.path().join("MapleMono-NF-CN-Regular.ttf"))
        .expect("create dir named like ttf");
    fs::create_dir_all(local_dir.path().join("NotoSansSC-VF.ttf"))
        .expect("create dir named like ttf");

    let statuses = probe_recommended_fonts_in_dirs(
        &[sys_dir.path().to_path_buf()],
        &[],
        local_dir.path(),
        false,
    );
    assert_eq!(
        find_status(&statuses, "maple-mono-nf-cn").source,
        InstalledFontSource::Missing,
        "non-font files and directories must never satisfy maple-mono-nf-cn"
    );
    assert_eq!(
        find_status(&statuses, "noto-sans-sc").source,
        InstalledFontSource::Missing,
        "non-font files and directories must never satisfy noto-sans-sc"
    );

    // Uppercase valid font extension (.TTF / .WOFF2) SHOULD be recognized
    local_dir.write_file("MapleMono-NF-CN-Regular.TTF", b"real-font");
    local_dir.write_file("NotoSansSC-VF.WOFF2", b"real-font");
    let statuses_valid = probe_recommended_fonts_in_dirs(
        &[sys_dir.path().to_path_buf()],
        &[],
        local_dir.path(),
        false,
    );
    assert_eq!(
        find_status(&statuses_valid, "maple-mono-nf-cn").source,
        InstalledFontSource::LocalDir
    );
    assert_eq!(
        find_status(&statuses_valid, "noto-sans-sc").source,
        InstalledFontSource::LocalDir
    );
}

#[test]
fn deep_directories_and_missing_directories_never_panic() {
    let deep_sys = TempDir::new("deep-sys");
    let deep_local = TempDir::new("deep-local");

    // Create depth > 3 nested paths (depth 6) in both system and local dirs
    deep_sys.write_file("a/b/c/d/e/f/MapleMono-NF-CN-Regular.ttf", b"deep");
    deep_local.write_file("1/2/3/4/5/6/NotoSansSC-VF.ttf", b"deep");

    let nonexistent_sys = deep_sys.path().join("no-such-sys-dir");
    let nonexistent_local = deep_local.path().join("no-such-local-dir");

    // Probing deep dirs never panics
    let s_deep = probe_recommended_fonts_in_dirs(
        &[deep_sys.path().to_path_buf(), nonexistent_sys.clone()],
        &[],
        deep_local.path(),
        false,
    );
    assert_eq!(s_deep.len(), RECOMMENDED_FONT_CATALOG.len());

    // Probing nonexistent dirs never panics and returns Missing (non-macOS)
    let s_missing =
        probe_recommended_fonts_in_dirs(&[nonexistent_sys], &[], &nonexistent_local, false);
    assert_eq!(s_missing.len(), RECOMMENDED_FONT_CATALOG.len());
    assert_eq!(
        find_status(&s_missing, "maple-mono-nf-cn").source,
        InstalledFontSource::Missing
    );
    assert_eq!(
        find_status(&s_missing, "noto-sans-sc").source,
        InstalledFontSource::Missing
    );

    // Public OS wrapper probe_recommended_fonts also never panics on nonexistent local dir
    let os_probe = probe_recommended_fonts(&nonexistent_local);
    assert_eq!(os_probe.len(), RECOMMENDED_FONT_CATALOG.len());
}
