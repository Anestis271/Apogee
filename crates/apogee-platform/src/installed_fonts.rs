use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

/// Installation source/status of a recommended Apogee typography family.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InstalledFontSource {
    System,
    LocalDir,
    NotNeeded,
    Missing,
}

/// Detection result for a single recommended font family.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InstalledFontStatus {
    pub id: String,
    pub family: String,
    pub source: InstalledFontSource,
    pub download_mb: u32,
}

/// Curated recommended typography catalog: `(id, family, approx_download_mb)`.
pub const RECOMMENDED_FONT_CATALOG: &[(&str, &str, u32)] = &[
    ("maple-mono-nf-cn", "Maple Mono NF CN", 152),
    ("noto-sans-sc", "Noto Sans SC", 17),
];

const MAX_SCAN_DEPTH: usize = 3;
const MAX_SCAN_ENTRIES: usize = 65_536;

/// Normalize a font filename stem or OS registry display name into lowercase ASCII alphanumerics
/// and test whether it satisfies the given recommended font catalog ID.
///
/// Uses the same compact stem normalization convention as `apogee-daemon::fonts::infer_font_family`.
pub fn matches_recommended_font_stem(font_id: &str, stem: &str) -> bool {
    let compact: String = stem
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_lowercase())
        .collect();
    if compact.is_empty() {
        return false;
    }
    match font_id {
        "noto-sans-sc" => compact.starts_with("notosanssc") || compact.starts_with("notosanscjksc"),
        "maple-mono-nf-cn" => compact.starts_with("maplemono") && compact.contains("nfcn"),
        _ => false,
    }
}

fn is_system_font_ext(ext: &str) -> bool {
    matches!(ext, "ttf" | "otf" | "ttc" | "otc")
}

fn is_local_font_ext(ext: &str) -> bool {
    matches!(ext, "woff2" | "woff" | "ttf" | "otf")
}

fn scan_dir_for_fonts(
    root: &Path,
    allow_collections: bool,
    target_ids: &[&str],
    found: &mut HashSet<&'static str>,
) {
    if target_ids.iter().all(|id| found.contains(id)) {
        return;
    }
    let Ok(canon_root) = fs::canonicalize(root) else {
        return;
    };
    if !canon_root.is_dir() {
        return;
    }
    let mut visited_dirs = HashSet::new();
    visited_dirs.insert(canon_root.clone());
    let mut seen_entries: usize = 0;

    fn walk(
        dir: &Path,
        depth: usize,
        allow_collections: bool,
        target_ids: &[&str],
        visited_dirs: &mut HashSet<PathBuf>,
        seen_entries: &mut usize,
        found: &mut HashSet<&'static str>,
    ) {
        if depth > MAX_SCAN_DEPTH
            || *seen_entries >= MAX_SCAN_ENTRIES
            || target_ids.iter().all(|id| found.contains(id))
        {
            return;
        }
        let Ok(read_dir) = fs::read_dir(dir) else {
            return;
        };
        for entry in read_dir.flatten() {
            if *seen_entries >= MAX_SCAN_ENTRIES
                || target_ids.iter().all(|id| found.contains(id))
            {
                break;
            }
            *seen_entries += 1;

            let path = entry.path();
            let Ok(meta) = fs::metadata(&path) else {
                continue;
            };
            if meta.is_dir() {
                if depth < MAX_SCAN_DEPTH
                    && let Ok(canon_sub) = fs::canonicalize(&path)
                    && visited_dirs.insert(canon_sub.clone())
                {
                    walk(
                        &canon_sub,
                        depth + 1,
                        allow_collections,
                        target_ids,
                        visited_dirs,
                        seen_entries,
                        found,
                    );
                }
                continue;
            }
            if !meta.is_file() {
                continue;
            }
            let Some(ext) = path
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.to_ascii_lowercase())
            else {
                continue;
            };
            let ext_ok = if allow_collections {
                is_system_font_ext(&ext)
            } else {
                is_local_font_ext(&ext)
            };
            if !ext_ok {
                continue;
            }
            let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            for &(id, _, _) in RECOMMENDED_FONT_CATALOG {
                if target_ids.contains(&id)
                    && !found.contains(id)
                    && matches_recommended_font_stem(id, stem)
                {
                    found.insert(id);
                }
            }
        }
    }

    walk(
        &canon_root,
        0,
        allow_collections,
        target_ids,
        &mut visited_dirs,
        &mut seen_entries,
        found,
    );
}

fn match_registry_names(
    registry_names: &[String],
    target_ids: &[&str],
    found: &mut HashSet<&'static str>,
) {
    for raw in registry_names {
        if target_ids.iter().all(|id| found.contains(id)) {
            break;
        }
        let stem_candidate = Path::new(raw)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or(raw.as_str());
        for &(id, _, _) in RECOMMENDED_FONT_CATALOG {
            if target_ids.contains(&id)
                && !found.contains(id)
                && (matches_recommended_font_stem(id, raw)
                    || matches_recommended_font_stem(id, stem_candidate))
            {
                found.insert(id);
            }
        }
    }
}

/// Pure, zero-subprocess detection of recommended fonts across explicit OS font directories,
/// optional OS font registry entries, and Apogee's local fonts directory.
///
/// Priority per font:
/// 1. `NotNeeded` (on macOS, `"noto-sans-sc"` is ALWAYS `NotNeeded` to preserve native PingFang SC)
/// 2. `System` (OS registry entries or files in `system_dirs` up to depth 3, cycle-safe)
/// 3. `LocalDir` (allowlisted font files in `local_fonts_dir` up to depth 3, cycle-safe)
/// 4. `Missing`
pub fn probe_recommended_fonts_in_dirs(
    system_dirs: &[PathBuf],
    registry_names: &[String],
    local_fonts_dir: &Path,
    is_macos: bool,
) -> Vec<InstalledFontStatus> {
    let needed_ids: Vec<&'static str> = RECOMMENDED_FONT_CATALOG
        .iter()
        .filter_map(|&(id, _, _)| {
            if is_macos && id == "noto-sans-sc" {
                None
            } else {
                Some(id)
            }
        })
        .collect();

    let mut system_found: HashSet<&'static str> = HashSet::new();
    match_registry_names(registry_names, &needed_ids, &mut system_found);
    for dir in system_dirs {
        if needed_ids.iter().all(|id| system_found.contains(id)) {
            break;
        }
        scan_dir_for_fonts(dir, true, &needed_ids, &mut system_found);
    }

    let remaining_for_local: Vec<&'static str> = needed_ids
        .iter()
        .copied()
        .filter(|id| !system_found.contains(id))
        .collect();
    let mut local_found: HashSet<&'static str> = HashSet::new();
    if !remaining_for_local.is_empty() {
        scan_dir_for_fonts(local_fonts_dir, false, &remaining_for_local, &mut local_found);
    }

    RECOMMENDED_FONT_CATALOG
        .iter()
        .map(|&(id, family, download_mb)| {
            let source = if is_macos && id == "noto-sans-sc" {
                InstalledFontSource::NotNeeded
            } else if system_found.contains(id) {
                InstalledFontSource::System
            } else if local_found.contains(id) {
                InstalledFontSource::LocalDir
            } else {
                InstalledFontSource::Missing
            };
            InstalledFontStatus {
                id: id.to_string(),
                family: family.to_string(),
                source,
                download_mb,
            }
        })
        .collect()
}

fn default_system_font_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    #[cfg(target_os = "windows")]
    {
        let windir = std::env::var_os("WINDIR")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
        dirs.push(windir.join("Fonts"));
        if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA").filter(|v| !v.is_empty()) {
            dirs.push(
                PathBuf::from(local_app_data)
                    .join("Microsoft")
                    .join("Windows")
                    .join("Fonts"),
            );
        }
    }
    #[cfg(target_os = "macos")]
    {
        dirs.push(PathBuf::from("/System/Library/Fonts"));
        dirs.push(PathBuf::from("/Library/Fonts"));
        if let Ok(home) = crate::home_dir() {
            dirs.push(home.join("Library/Fonts"));
        }
    }
    #[cfg(target_os = "linux")]
    {
        dirs.push(PathBuf::from("/usr/share/fonts"));
        dirs.push(PathBuf::from("/usr/local/share/fonts"));
        if let Some(xdg) = std::env::var_os("XDG_DATA_HOME").filter(|v| !v.is_empty()) {
            dirs.push(PathBuf::from(xdg).join("fonts"));
        } else if let Ok(home) = crate::home_dir() {
            dirs.push(home.join(".local/share/fonts"));
        }
        if let Ok(home) = crate::home_dir() {
            dirs.push(home.join(".fonts"));
        }
    }
    dirs
}

#[cfg(target_os = "windows")]
fn read_windows_registry_font_names() -> Vec<String> {
    // Win32 predefined HKEY handles are sign-extended 32-bit values on x64 (`(HKEY)(ULONG_PTR)(LONG)0x8000000x`).
    const HKEY_CURRENT_USER: isize = 0x8000_0001u32 as i32 as isize;
    const HKEY_LOCAL_MACHINE: isize = 0x8000_0002u32 as i32 as isize;
    const KEY_READ: u32 = 0x0002_0019;
    const ERROR_SUCCESS: i32 = 0;
    const ERROR_MORE_DATA: i32 = 234;
    const ERROR_NO_MORE_ITEMS: i32 = 259;
    const REG_SZ: u32 = 1;
    const MAX_REG_VALUES: u32 = 32_768;

    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn RegOpenKeyExW(
            hkey: isize,
            lp_sub_key: *const u16,
            ul_options: u32,
            sam_desired: u32,
            phk_result: *mut isize,
        ) -> i32;
        fn RegEnumValueW(
            hkey: isize,
            dw_index: u32,
            lp_value_name: *mut u16,
            lpcch_value_name: *mut u32,
            lp_reserved: *mut u32,
            lp_type: *mut u32,
            lp_data: *mut u8,
            lpcb_data: *mut u32,
        ) -> i32;
        fn RegCloseKey(hkey: isize) -> i32;
    }

    let subkey_utf16: Vec<u16> = "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts\0"
        .encode_utf16()
        .collect();

    let mut out = Vec::new();
    for root in [HKEY_LOCAL_MACHINE, HKEY_CURRENT_USER] {
        let mut hkey: isize = 0;
        let open_rc = unsafe {
            RegOpenKeyExW(root, subkey_utf16.as_ptr(), 0, KEY_READ, &mut hkey)
        };
        if open_rc != ERROR_SUCCESS || hkey == 0 {
            continue;
        }

        let mut name_buf = vec![0u16; 512];
        let mut data_buf = vec![0u16; 512];

        for index in 0..MAX_REG_VALUES {
            let mut name_len = name_buf.len() as u32;
            let mut value_type: u32 = 0;
            let mut data_bytes = (data_buf.len() * std::mem::size_of::<u16>()) as u32;

            let mut rc = unsafe {
                RegEnumValueW(
                    hkey,
                    index,
                    name_buf.as_mut_ptr(),
                    &mut name_len,
                    std::ptr::null_mut(),
                    &mut value_type,
                    data_buf.as_mut_ptr() as *mut u8,
                    &mut data_bytes,
                )
            };

            if rc == ERROR_MORE_DATA {
                // Retry reading value name only if data payload exceeded buffer.
                name_len = name_buf.len() as u32;
                value_type = 0;
                data_bytes = 0;
                rc = unsafe {
                    RegEnumValueW(
                        hkey,
                        index,
                        name_buf.as_mut_ptr(),
                        &mut name_len,
                        std::ptr::null_mut(),
                        &mut value_type,
                        std::ptr::null_mut(),
                        std::ptr::null_mut(),
                    )
                };
            }

            if rc == ERROR_NO_MORE_ITEMS {
                break;
            }
            if rc != ERROR_SUCCESS {
                continue;
            }

            let name_clamped = (name_len as usize).min(name_buf.len());
            if name_clamped > 0 {
                let name = String::from_utf16_lossy(&name_buf[..name_clamped]);
                let trimmed = name.trim();
                if !trimmed.is_empty() {
                    out.push(trimmed.to_string());
                }
            }

            if value_type == REG_SZ && data_bytes >= 2 {
                let u16_len = ((data_bytes as usize) / 2).min(data_buf.len());
                let slice = &data_buf[..u16_len];
                let end = slice.iter().position(|&c| c == 0).unwrap_or(slice.len());
                if end > 0 {
                    let data_str = String::from_utf16_lossy(&slice[..end]);
                    let trimmed = data_str.trim();
                    if !trimmed.is_empty() {
                        out.push(trimmed.to_string());
                    }
                }
            }
        }

        unsafe {
            let _ = RegCloseKey(hkey);
        }
    }
    out
}

#[cfg(not(target_os = "windows"))]
fn read_windows_registry_font_names() -> Vec<String> {
    Vec::new()
}

/// Probe the current host OS font directories, OS font registry (Windows), and Apogee's local
/// fonts directory for recommended Apogee typography families (zero subprocesses, zero network).
pub fn probe_recommended_fonts(local_fonts_dir: &Path) -> Vec<InstalledFontStatus> {
    let system_dirs = default_system_font_dirs();
    let registry_names = read_windows_registry_font_names();
    probe_recommended_fonts_in_dirs(
        &system_dirs,
        &registry_names,
        local_fonts_dir,
        cfg!(target_os = "macos"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stem_matcher_accepts_expected_and_rejects_unrelated_families() {
        assert!(matches_recommended_font_stem("noto-sans-sc", "NotoSansSC-VF"));
        assert!(matches_recommended_font_stem("noto-sans-sc", "NotoSansSC[wght]"));
        assert!(matches_recommended_font_stem("noto-sans-sc", "Noto Sans SC (TrueType)"));
        assert!(matches_recommended_font_stem("noto-sans-sc", "NotoSansCJKsc-Regular"));
        assert!(!matches_recommended_font_stem("noto-sans-sc", "NotoSerifSC-Regular"));
        assert!(!matches_recommended_font_stem("noto-sans-sc", "NotoSansJP-VF"));

        assert!(matches_recommended_font_stem("maple-mono-nf-cn", "MapleMono-NF-CN-Regular"));
        assert!(matches_recommended_font_stem("maple-mono-nf-cn", "Maple Mono NF CN Bold (TrueType)"));
        assert!(!matches_recommended_font_stem("maple-mono-nf-cn", "MapleMono-Regular"));
        assert!(!matches_recommended_font_stem("maple-mono-nf-cn", "MapleMono-NF-Regular"));
        assert!(!matches_recommended_font_stem("maple-mono-nf-cn", "MapleMono-CN-Regular"));
        assert!(!matches_recommended_font_stem("unknown-id", "MapleMono-NF-CN-Regular"));
    }

    #[test]
    fn probe_in_dirs_enforces_priority_depth_and_macos_rule() {
        let base = std::env::temp_dir().join(format!(
            "apogee-installed-fonts-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let sys_dir = base.join("sys");
        let local_dir = base.join("local");
        fs::create_dir_all(sys_dir.join("a/b/c")).unwrap();
        fs::create_dir_all(sys_dir.join("a/b/c/too_deep")).unwrap();
        fs::create_dir_all(&local_dir).unwrap();

        // Depth 3 inside sys_dir -> detected as System
        fs::write(sys_dir.join("a/b/c/MapleMono-NF-CN-Regular.ttf"), b"stub").unwrap();
        // Depth 4 inside sys_dir -> ignored
        fs::write(sys_dir.join("a/b/c/too_deep/NotoSansSC-VF.ttf"), b"stub").unwrap();
        // Local dir has NotoSansSC-VF.ttf -> detected as LocalDir on non-macOS
        fs::write(local_dir.join("NotoSansSC-VF.ttf"), b"stub").unwrap();

        let non_mac = probe_recommended_fonts_in_dirs(&[sys_dir.clone()], &[], &local_dir, false);
        assert_eq!(non_mac.len(), 2);
        assert_eq!(non_mac[0].id, "maple-mono-nf-cn");
        assert_eq!(non_mac[0].source, InstalledFontSource::System);
        assert_eq!(non_mac[0].download_mb, 152);
        assert_eq!(non_mac[1].id, "noto-sans-sc");
        assert_eq!(non_mac[1].source, InstalledFontSource::LocalDir);
        assert_eq!(non_mac[1].download_mb, 17);

        // macOS always marks noto-sans-sc as NotNeeded even when present in system/local
        let mac = probe_recommended_fonts_in_dirs(
            &[sys_dir.clone()],
            &["Noto Sans SC (TrueType)".to_string()],
            &local_dir,
            true,
        );
        assert_eq!(mac[0].source, InstalledFontSource::System);
        assert_eq!(mac[1].source, InstalledFontSource::NotNeeded);

        // Registry detection marks System even when system_dirs is empty
        let reg_only = probe_recommended_fonts_in_dirs(
            &[],
            &["Noto Sans SC VF (TrueType)".to_string()],
            &local_dir,
            false,
        );
        assert_eq!(reg_only[0].source, InstalledFontSource::Missing);
        assert_eq!(reg_only[1].source, InstalledFontSource::System);

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn live_host_probe_returns_catalog_without_panic() {
        let empty_local = std::env::temp_dir().join(format!(
            "apogee-live-font-probe-empty-{}",
            std::process::id()
        ));
        let statuses = probe_recommended_fonts(&empty_local);
        assert_eq!(statuses.len(), 2);
        assert_eq!(statuses[0].id, "maple-mono-nf-cn");
        assert_eq!(statuses[1].id, "noto-sans-sc");
        for s in &statuses {
            eprintln!("live host font probe: {} ({}) => {:?}", s.id, s.family, s.source);
        }
    }
}
