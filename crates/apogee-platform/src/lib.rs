mod installed_fonts;
mod terminal_font;

pub use installed_fonts::{
    InstalledFontSource, InstalledFontStatus, RECOMMENDED_FONT_CATALOG,
    matches_recommended_font_stem, probe_recommended_fonts, probe_recommended_fonts_in_dirs,
};
pub use terminal_font::{
    parse_alacritty_font, parse_ghostty_font, parse_iterm2_xml_plist_font, parse_kitty_font,
    parse_konsole_font, parse_konsolerc_default_profile, parse_vscode_terminal_font,
    parse_windows_terminal_font, probe_system_terminal_font, sanitize_terminal_font_list,
    strip_jsonc,
};

use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
#[cfg(target_os = "windows")]
use std::time::Duration;
use std::time::Instant;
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

/// Snapshot of whether the host IDE (`Antigravity`) currently owns the OS foreground window.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ForegroundHostWindow {
    pub focused: bool,
    pub title: Option<String>,
}

/// Snapshot of the OS cursor projected into a visible, unoccluded host IDE (`Antigravity`)
/// window's physical client coordinates (whether focused or unfocused).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostPointerSample {
    pub inside: bool,
    pub client_x_phys: i32,
    pub client_y_phys: i32,
    pub client_w_phys: u32,
    pub client_h_phys: u32,
    pub window_title: Option<String>,
}

impl HostPointerSample {
    pub const fn outside() -> Self {
        Self {
            inside: false,
            client_x_phys: 0,
            client_y_phys: 0,
            client_w_phys: 0,
            client_h_phys: 0,
            window_title: None,
        }
    }
}

/// Pure geometric projection of an OS screen-space cursor `(cursor_x, cursor_y)` into a host
/// window's client rect anchored at screen-space `(origin_x, origin_y)` with size
/// `(client_w, client_h)`. Safe across multi-monitor negative coordinates and overflow edges.
pub fn project_screen_point_to_client(
    cursor_x: i32,
    cursor_y: i32,
    origin_x: i32,
    origin_y: i32,
    client_w: i32,
    client_h: i32,
    window_title: Option<String>,
) -> HostPointerSample {
    if client_w <= 0 || client_h <= 0 {
        return HostPointerSample::outside();
    }
    let dx = i64::from(cursor_x) - i64::from(origin_x);
    let dy = i64::from(cursor_y) - i64::from(origin_y);
    if dx < 0 || dy < 0 || dx >= i64::from(client_w) || dy >= i64::from(client_h) {
        return HostPointerSample::outside();
    }
    let sanitized_title = window_title.and_then(|raw| {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    });
    HostPointerSample {
        inside: true,
        client_x_phys: dx as i32,
        client_y_phys: dy as i32,
        client_w_phys: client_w as u32,
        client_h_phys: client_h as u32,
        window_title: sanitized_title,
    }
}

/// Opt the current process into Per-Monitor V2 DPI awareness on Windows so Win32 cursor and
/// client-rect APIs return exact physical pixels across mixed-DPI multi-monitor layouts.
/// No-op on platforms without a Win32 DPI context.
pub fn init_process_dpi_awareness() {
    #[cfg(target_os = "windows")]
    {
        // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 == (DPI_AWARENESS_CONTEXT)-4
        const DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2: isize = -4;
        #[link(name = "user32")]
        unsafe extern "system" {
            fn SetProcessDpiAwarenessContext(value: isize) -> i32;
            fn SetProcessDPIAware() -> i32;
        }
        unsafe {
            if SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) == 0 {
                let _ = SetProcessDPIAware();
            }
        }
    }
}

/// Pure basename stem matcher for OS executable paths (Windows `\` & POSIX `/` separators,
/// case-insensitive, strips optional `.exe` suffix).
pub fn is_matching_host_process_image(path_str: &str, expected_stem: &str) -> bool {
    let trimmed_expected = expected_stem.trim();
    if trimmed_expected.is_empty() {
        return false;
    }
    let normalized = path_str.trim();
    if normalized.is_empty() {
        return false;
    }
    let basename = normalized
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or(normalized);
    if basename.is_empty() {
        return false;
    }
    let stem = basename
        .strip_suffix(".exe")
        .or_else(|| basename.strip_suffix(".EXE"))
        .or_else(|| {
            if basename.len() > 4 && basename[basename.len() - 4..].eq_ignore_ascii_case(".exe") {
                Some(&basename[..basename.len() - 4])
            } else {
                None
            }
        })
        .unwrap_or(basename);
    stem.eq_ignore_ascii_case(trimmed_expected)
}

#[cfg(target_os = "windows")]
mod win32_host {
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    pub const GA_ROOT: u32 = 2;
    pub const GA_ROOTOWNER: u32 = 3;

    #[repr(C)]
    #[derive(Copy, Clone, Default)]
    pub struct Point {
        pub x: i32,
        pub y: i32,
    }

    #[repr(C)]
    #[derive(Copy, Clone, Default)]
    pub struct Rect {
        pub left: i32,
        pub top: i32,
        pub right: i32,
        pub bottom: i32,
    }

    #[link(name = "user32")]
    unsafe extern "system" {
        pub fn GetForegroundWindow() -> isize;
        pub fn GetWindowThreadProcessId(hwnd: isize, lpdw_process_id: *mut u32) -> u32;
        pub fn GetWindowTextW(hwnd: isize, lp_string: *mut u16, n_max_count: i32) -> i32;
        pub fn GetCursorPos(lp_point: *mut Point) -> i32;
        pub fn WindowFromPoint(point: Point) -> isize;
        pub fn GetAncestor(hwnd: isize, ga_flags: u32) -> isize;
        pub fn IsWindowVisible(hwnd: isize) -> i32;
        pub fn IsIconic(hwnd: isize) -> i32;
        pub fn GetClientRect(hwnd: isize, lp_rect: *mut Rect) -> i32;
        pub fn ClientToScreen(hwnd: isize, lp_point: *mut Point) -> i32;
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn OpenProcess(
            dw_desired_access: u32,
            b_inherit_handle: i32,
            dw_process_id: u32,
        ) -> isize;
        fn QueryFullProcessImageNameW(
            h_process: isize,
            dw_flags: u32,
            lp_exe_name: *mut u16,
            lpdw_size: *mut u32,
        ) -> i32;
        fn CloseHandle(h_object: isize) -> i32;
    }

    pub fn expected_host_process_stem() -> String {
        std::env::var("APOGEE_HOST_PROCESS_NAME")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(|| "antigravity".to_string())
    }

    pub fn query_process_image_path(pid: u32) -> Option<String> {
        if pid == 0 {
            return None;
        }
        let proc_handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if proc_handle == 0 {
            return None;
        }
        let mut path_buf = [0u16; 1024];
        let mut path_len = path_buf.len() as u32;
        let queried = unsafe {
            let ok = QueryFullProcessImageNameW(
                proc_handle,
                0,
                path_buf.as_mut_ptr(),
                &mut path_len,
            );
            let _ = CloseHandle(proc_handle);
            ok
        };
        if queried == 0 || path_len == 0 {
            return None;
        }
        let clamped_len = (path_len as usize).min(path_buf.len());
        Some(String::from_utf16_lossy(&path_buf[..clamped_len]))
    }

    pub fn read_window_title(hwnd: isize) -> Option<String> {
        if hwnd == 0 {
            return None;
        }
        let mut title_buf = [0u16; 512];
        let title_len =
            unsafe { GetWindowTextW(hwnd, title_buf.as_mut_ptr(), title_buf.len() as i32) };
        if title_len <= 0 {
            return None;
        }
        let clamped = (title_len as usize).min(title_buf.len());
        let raw = String::from_utf16_lossy(&title_buf[..clamped]);
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    }
}

/// Probe whether the OS foreground window currently belongs to the host IDE (`Antigravity`),
/// together with its native window title when focused.
///
/// - Returns `Some(ForegroundHostWindow)` on Windows using minimal zero-dependency Win32 FFI
///   (`GetForegroundWindow`, `GetWindowThreadProcessId`, `QueryFullProcessImageNameW`, `GetWindowTextW`).
/// - Returns `None` on platforms without a native foreground probe so renderers fall back cleanly
///   to `document.hasFocus()`.
pub fn probe_foreground_host_window() -> Option<ForegroundHostWindow> {
    #[cfg(target_os = "windows")]
    {
        let expected_stem = win32_host::expected_host_process_stem();
        let hwnd = unsafe { win32_host::GetForegroundWindow() };
        if hwnd == 0 {
            return Some(ForegroundHostWindow {
                focused: false,
                title: None,
            });
        }

        let mut pid: u32 = 0;
        let _ = unsafe { win32_host::GetWindowThreadProcessId(hwnd, &mut pid) };
        let Some(exe_path) = win32_host::query_process_image_path(pid) else {
            return Some(ForegroundHostWindow {
                focused: false,
                title: None,
            });
        };
        if !is_matching_host_process_image(&exe_path, &expected_stem) {
            return Some(ForegroundHostWindow {
                focused: false,
                title: None,
            });
        }

        Some(ForegroundHostWindow {
            focused: true,
            title: win32_host::read_window_title(hwnd),
        })
    }
    #[cfg(not(target_os = "windows"))]
    {
        None
    }
}

/// Stateful, read-only OS window pointer tracker (Windows Win32 FFI; no-op returning `None`
/// on macOS/Linux until native probes are implemented).
///
/// Resolves the top-most visible, unoccluded window under the cursor via `WindowFromPoint` ->
/// `GetAncestor(GA_ROOTOWNER)` so pointer tracking works seamlessly across:
/// - `-webkit-app-region: drag` (`HTCAPTION`) titlebar regions,
/// - cross-origin OOPIF `<iframe>` panels (e.g. Swarm UI),
/// - native Electron `WebContentsView` overlays (e.g. Built-in Browser),
/// - unfocused (yet unoccluded) Antigravity windows,
/// while automatically returning `inside: false` whenever another OS window covers Antigravity.
pub struct HostPointerTracker {
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    expected_stem: String,
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    pid_cache: HashMap<u32, (bool, Instant)>,
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    last_cursor: Option<(i32, i32)>,
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    last_probe_at: Option<Instant>,
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    last_sample: Option<HostPointerSample>,
}

impl Default for HostPointerTracker {
    fn default() -> Self {
        Self::new()
    }
}

impl HostPointerTracker {
    #[cfg(target_os = "windows")]
    const PID_CACHE_TTL: Duration = Duration::from_secs(5);
    #[cfg(target_os = "windows")]
    const PID_CACHE_MAX: usize = 128;
    #[cfg(target_os = "windows")]
    const STATIONARY_RECHECK_INTERVAL: Duration = Duration::from_millis(250);

    pub fn new() -> Self {
        let expected_stem = std::env::var("APOGEE_HOST_PROCESS_NAME")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(|| "antigravity".to_string());
        Self {
            expected_stem,
            pid_cache: HashMap::new(),
            last_cursor: None,
            last_probe_at: None,
            last_sample: None,
        }
    }

    pub const fn is_supported() -> bool {
        cfg!(target_os = "windows")
    }

    #[cfg(target_os = "windows")]
    fn is_host_pid(&mut self, pid: u32, now: Instant) -> bool {
        if pid == 0 {
            return false;
        }
        if let Some(&(matched, cached_at)) = self.pid_cache.get(&pid)
            && now.duration_since(cached_at) < Self::PID_CACHE_TTL
        {
            return matched;
        }
        if self.pid_cache.len() >= Self::PID_CACHE_MAX {
            self.pid_cache
                .retain(|_, &mut (_, cached_at)| now.duration_since(cached_at) < Self::PID_CACHE_TTL);
            if self.pid_cache.len() >= Self::PID_CACHE_MAX {
                self.pid_cache.clear();
            }
        }
        let matched = win32_host::query_process_image_path(pid)
            .is_some_and(|exe| is_matching_host_process_image(&exe, &self.expected_stem));
        self.pid_cache.insert(pid, (matched, now));
        matched
    }

    pub fn poll(&mut self) -> Option<HostPointerSample> {
        #[cfg(target_os = "windows")]
        {
            let mut pt = win32_host::Point::default();
            if unsafe { win32_host::GetCursorPos(&mut pt) } == 0 {
                let outside = HostPointerSample::outside();
                self.last_cursor = None;
                self.last_probe_at = Some(Instant::now());
                self.last_sample = Some(outside.clone());
                return Some(outside);
            }

            let now = Instant::now();
            if self.last_cursor == Some((pt.x, pt.y))
                && let Some(prev_at) = self.last_probe_at
                && now.duration_since(prev_at) < Self::STATIONARY_RECHECK_INTERVAL
                && let Some(cached) = &self.last_sample
            {
                return Some(cached.clone());
            }

            self.last_cursor = Some((pt.x, pt.y));
            self.last_probe_at = Some(now);

            let sample = self.probe_point(pt, now);
            self.last_sample = Some(sample.clone());
            Some(sample)
        }
        #[cfg(not(target_os = "windows"))]
        {
            let _ = (&self.expected_stem, &self.pid_cache, &self.last_cursor, &self.last_probe_at, &self.last_sample);
            None
        }
    }

    #[cfg(target_os = "windows")]
    fn probe_point(&mut self, pt: win32_host::Point, now: Instant) -> HostPointerSample {
        let raw_hwnd = unsafe { win32_host::WindowFromPoint(pt) };
        if raw_hwnd == 0 {
            return HostPointerSample::outside();
        }
        let root_hwnd = unsafe {
            let owner = win32_host::GetAncestor(raw_hwnd, win32_host::GA_ROOTOWNER);
            if owner != 0 {
                owner
            } else {
                let root = win32_host::GetAncestor(raw_hwnd, win32_host::GA_ROOT);
                if root != 0 { root } else { raw_hwnd }
            }
        };
        if root_hwnd == 0 {
            return HostPointerSample::outside();
        }
        if unsafe { win32_host::IsWindowVisible(root_hwnd) } == 0
            || unsafe { win32_host::IsIconic(root_hwnd) } != 0
        {
            return HostPointerSample::outside();
        }

        let mut pid: u32 = 0;
        let _ = unsafe { win32_host::GetWindowThreadProcessId(root_hwnd, &mut pid) };
        if !self.is_host_pid(pid, now) {
            return HostPointerSample::outside();
        }

        let mut cr = win32_host::Rect::default();
        if unsafe { win32_host::GetClientRect(root_hwnd, &mut cr) } == 0 {
            return HostPointerSample::outside();
        }
        let mut origin = win32_host::Point::default();
        if unsafe { win32_host::ClientToScreen(root_hwnd, &mut origin) } == 0 {
            return HostPointerSample::outside();
        }

        let title = win32_host::read_window_title(root_hwnd);
        project_screen_point_to_client(
            pt.x,
            pt.y,
            origin.x,
            origin.y,
            cr.right - cr.left,
            cr.bottom - cr.top,
            title,
        )
    }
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
