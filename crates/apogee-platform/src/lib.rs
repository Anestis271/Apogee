use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum PlatformError {
    #[error("unable to resolve home directory")]
    NoHomeDir,
    #[error("i/o error: {0}")]
    Io(#[from] std::io::Error),
}

pub fn platform_id() -> &'static str {
    if cfg!(target_os = "windows") {
        "windows"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else {
        "linux"
    }
}

pub fn home_dir() -> Result<PathBuf, PlatformError> {
    #[cfg(target_os = "windows")]
    {
        if let Some(p) = std::env::var_os("USERPROFILE") {
            return Ok(PathBuf::from(p));
        }
    }
    if let Some(p) = std::env::var_os("HOME") {
        return Ok(PathBuf::from(p));
    }
    Err(PlatformError::NoHomeDir)
}

/// Persistent user configuration directory for Apogee (`~/.config/apogee` or `%APPDATA%\Apogee`).
pub fn config_dir() -> Result<PathBuf, PlatformError> {
    #[cfg(target_os = "windows")]
    {
        if let Some(app_data) = std::env::var_os("APPDATA") {
            return Ok(PathBuf::from(app_data).join("Apogee"));
        }
    }
    #[cfg(target_os = "macos")]
    {
        return Ok(home_dir()?.join("Library/Application Support/Apogee"));
    }
    Ok(home_dir()?.join(".config/apogee"))
}

/// Optional external local font directory (`%APPDATA%\Apogee\fonts`,
/// `~/Library/Application Support/Apogee/fonts`, or `~/.config/apogee/fonts`).
pub fn fonts_dir() -> Result<PathBuf, PlatformError> {
    Ok(config_dir()?.join("fonts"))
}

/// Cache directory for pre-baked wallpaper loops and sidebar pre-blur textures.
pub fn cache_dir() -> Result<PathBuf, PlatformError> {
    #[cfg(target_os = "windows")]
    {
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            return Ok(PathBuf::from(local).join("Apogee").join("cache"));
        }
    }
    #[cfg(target_os = "macos")]
    {
        return Ok(home_dir()?.join("Library/Caches/Apogee"));
    }
    Ok(home_dir()?.join(".cache/apogee"))
}

/// Antigravity native plugin installation target (`~/.gemini/config/plugins/apogee`).
pub fn antigravity_plugin_dir() -> Result<PathBuf, PlatformError> {
    Ok(home_dir()?
        .join(".gemini")
        .join("config")
        .join("plugins")
        .join("apogee"))
}

/// Candidate locations for Chromium/Electron `DevToolsActivePort` written by Antigravity.
pub fn devtools_port_file_candidates() -> Vec<PathBuf> {
    let mut out = Vec::new();
    #[cfg(target_os = "windows")]
    {
        if let Some(app_data) = std::env::var_os("APPDATA") {
            let base = PathBuf::from(app_data);
            out.push(base.join("Antigravity").join("DevToolsActivePort"));
        }
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            let base = PathBuf::from(local);
            out.push(base.join("Antigravity").join("User Data").join("DevToolsActivePort"));
        }
    }
    #[cfg(target_os = "macos")]
    {
        if let Ok(home) = home_dir() {
            out.push(home.join("Library/Application Support/Antigravity/DevToolsActivePort"));
        }
    }
    #[cfg(target_os = "linux")]
    {
        if let Ok(home) = home_dir() {
            out.push(home.join(".config/Antigravity/DevToolsActivePort"));
        }
    }
    out
}

/// Atomic same-directory temp file + rename write with restrictive Unix permissions (`0o600`).
pub fn write_file_atomic(path: &Path, bytes: &[u8]) -> Result<(), PlatformError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp_name = format!(
        ".{}.tmp.{}",
        path.file_name().and_then(|n| n.to_str()).unwrap_or("apogee"),
        std::process::id()
    );
    let tmp_path = path.with_file_name(tmp_name);
    {
        let mut f = fs::File::create(&tmp_path)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = f.set_permissions(fs::Permissions::from_mode(0o600));
        }
        f.write_all(bytes)?;
        f.sync_all()?;
    }
    if path.exists() {
        #[cfg(target_os = "windows")]
        let _ = fs::remove_file(path);
    }
    fs::rename(&tmp_path, path)?;
    Ok(())
}

/// Read current process Resident Set Size in KiB (lightweight OS probe, zero subprocesses).
pub fn current_rss_kb() -> u64 {
    #[cfg(target_os = "linux")]
    {
        if let Ok(statm) = fs::read_to_string("/proc/self/statm") {
            if let Some(pages) = statm.split_whitespace().nth(1).and_then(|s| s.parse::<u64>().ok()) {
                return pages * 4;
            }
        }
        0
    }
    #[cfg(target_os = "windows")]
    {
        // Minimal Win32 FFI for GetProcessMemoryInfo (avoids pulling entire windows crate into platform base).
        #[repr(C)]
        struct ProcessMemoryCounters {
            cb: u32,
            page_fault_count: u32,
            peak_working_set_size: usize,
            working_set_size: usize,
            quota_peak_paged_pool_usage: usize,
            quota_paged_pool_usage: usize,
            quota_peak_non_paged_pool_usage: usize,
            quota_non_paged_pool_usage: usize,
            pagefile_usage: usize,
            peak_pagefile_usage: usize,
        }
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn GetCurrentProcess() -> isize;
        }
        #[link(name = "psapi")]
        unsafe extern "system" {
            fn K32GetProcessMemoryInfo(
                process: isize,
                ppsmem_counters: *mut ProcessMemoryCounters,
                cb: u32,
            ) -> i32;
        }
        let mut counters = std::mem::MaybeUninit::<ProcessMemoryCounters>::zeroed();
        let cb = std::mem::size_of::<ProcessMemoryCounters>() as u32;
        unsafe {
            (*counters.as_mut_ptr()).cb = cb;
            if K32GetProcessMemoryInfo(GetCurrentProcess(), counters.as_mut_ptr(), cb) != 0 {
                return (counters.assume_init().working_set_size / 1024) as u64;
            }
        }
        0
    }
    #[cfg(target_os = "macos")]
    {
        0
    }
}

/// Sensitive path guard for `/media/*` streaming endpoint (blocks credential & OS secret trees).
pub fn is_safe_media_path(path: &Path) -> bool {
    let Ok(canon) = fs::canonicalize(path) else {
        return false;
    };
    if !canon.is_file() {
        return false;
    }
    let lowered = canon.to_string_lossy().to_ascii_lowercase().replace('\\', "/");
    const BLOCKED_SEGMENTS: &[&str] = &[
        "/.ssh/",
        "/.aws/",
        "/.gnupg/",
        "/.kube/",
        "/credentials",
        "/state.vscdb",
        "/cookies",
        "/login data",
        "/.env",
    ];
    !BLOCKED_SEGMENTS.iter().any(|seg| lowered.contains(seg))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rss_probe_runs_without_panic() {
        let rss = current_rss_kb();
        #[cfg(any(target_os = "windows", target_os = "linux"))]
        assert!(rss > 0, "expected non-zero RSS on Windows/Linux");
        let _ = rss;
    }

    #[test]
    fn atomic_write_roundtrip() {
        let dir = std::env::temp_dir().join(format!("apogee-platform-test-{}", std::process::id()));
        let target = dir.join("config.json");
        write_file_atomic(&target, br#"{"ok":true}"#).expect("atomic write");
        assert_eq!(fs::read_to_string(&target).unwrap(), r#"{"ok":true}"#);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn fonts_dir_is_child_of_config_dir() {
        let cfg = config_dir().expect("config_dir");
        let fonts = fonts_dir().expect("fonts_dir");
        assert_eq!(fonts, cfg.join("fonts"));
    }
}
