# Apogee (远地点) — Cross-Platform Adaptation & Debt Register

> **English (SSOT)** | [简体中文](./CROSS_PLATFORM.zh-CN.md)

This document is the single source of truth for **Windows / macOS / Linux** platform parity across Apogee's Rust daemon (`crates/*`) and renderer packages (`packages/*`). Windows is the primary live-verified development platform today; every OS-specific probe, UI assumption, and remaining cross-platform debt item for macOS and Linux is tracked here with exact file references and implementation guidance.

---

## 1. Platform Support Matrix (Current Snapshot)

| Subsystem | Windows | macOS | Linux (X11) | Linux (Wayland) | Source Reference |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **OS Native Window Pointer Stream** (`HostPointerTracker` — drag titlebar, Swarm OOPIF, Built-in Browser, unfocused hover) | **Implemented** (Win32 `GetCursorPos` + `WindowFromPoint` + `GetAncestor(GA_ROOTOWNER)` + `GetClientRect` + `ClientToScreen` + Per-Monitor V2 DPI) | **Not implemented** (`None` -> DOM-only fallback) | **Not implemented** (`None` -> DOM-only fallback) | **Protocol-blocked** (needs `sub-panel` iframe relay fallback) | [apogee-platform/src/lib.rs](../crates/apogee-platform/src/lib.rs), [host-pointer.ts](../packages/kernel/src/host-pointer.ts) |
| **OS Foreground Focus Probe** (`probe_foreground_host_window` — prevents false `blurred` on Built-in Browser click) | **Implemented** (Win32 `GetForegroundWindow` + `QueryFullProcessImageNameW` + `GetWindowTextW`) | **Not implemented** (`None` -> `document.hasFocus()` fallback) | **Not implemented** (`None` -> `document.hasFocus()` fallback) | **Compositor-dependent** (`None` fallback) | [apogee-platform/src/lib.rs](../crates/apogee-platform/src/lib.rs) |
| **Process RSS Telemetry** (`current_rss_kb`) | **Implemented** (`K32GetProcessMemoryInfo`) | **Stub (`0`)** | **Implemented** (`/proc/self/statm`) | **Implemented** (`/proc/self/statm`) | [apogee-platform/src/lib.rs](../crates/apogee-platform/src/lib.rs) |
| **`ffmpeg` Discovery (OKLCH media decode)** | **Implemented** (`PATH` + WinGet fallback scan) | **Partial** (`PATH` / `APOGEE_FFMPEG_PATH` only; misses Homebrew GUI `PATH`) | **Partial** (`PATH` / `APOGEE_FFMPEG_PATH` only) | **Partial** (`PATH` / `APOGEE_FFMPEG_PATH` only) | [apogee-wallpaper/src/oklch.rs](../crates/apogee-wallpaper/src/oklch.rs) |
| **`DevToolsActivePort` & Host Process Matching** | **Live-verified** | **Unverified candidate path** | **Unverified candidate path** (missing `$XDG_CONFIG_HOME` / Flatpak) | **Unverified candidate path** | [apogee-platform/src/lib.rs](../crates/apogee-platform/src/lib.rs) |
| **Config / Cache / Fonts Directories** | **Implemented** (`%APPDATA%` / `%LOCALAPPDATA%`) | **Implemented** (`~/Library/Application Support`, `~/Library/Caches`) | **Partial** (hardcoded `~/.config` & `~/.cache`; ignores `$XDG_*`) | **Partial** (ignores `$XDG_*`) | [apogee-platform/src/lib.rs](../crates/apogee-platform/src/lib.rs) |
| **Window Chrome & Region A Soft Glass Geometry** | **Live-verified** (top-right window controls) | **Unverified** (top-left traffic lights + sidebar inset) | **Unverified** (CSD vs SSD decorations) | **Unverified** (CSD vs SSD decorations) | [host-adapter.ts](../packages/kernel/src/host-adapter.ts), [theme-optics](../packages/plugins/theme-optics/src/index.ts) |
| **Console Global Hotkey (`Alt+Shift+A`)** | **Works** | **Broken (`Option+Shift+A` yields `e.key === 'Å'`)** + label hardcodes `Alt+Shift+A` | **Works** (subject to WM shortcut conflicts) | **Works** (subject to WM shortcut conflicts) | [console/src/index.tsx](../packages/plugins/console/src/index.tsx), [console/src/i18n.ts](../packages/plugins/console/src/i18n.ts) |
| **Typography & CJK Font Stacks** | **Implemented** (`Noto Sans SC` VF + Win fallback) | **Implemented** (preserves native `PingFang SC`) | **Debt** (falls into Windows fallback stack `Segoe UI` / `Microsoft YaHei`) | **Debt** (falls into Windows fallback stack) | [host-adapter.ts](../packages/kernel/src/host-adapter.ts), [font-loader.ts](../packages/kernel/src/font-loader.ts) |
| **OS Installed Font Detection (`probe_recommended_fonts`)** | **Implemented & live-verified** (cycle-safe OS font dirs + zero-dep Win32 `advapi32` Registry FFI `HKLM`/`HKCU` `Fonts`) | **Implemented** (`/System/Library/Fonts`, `/Library/Fonts`, `~/Library/Fonts`; `Noto Sans SC` always `NotNeeded` to preserve `PingFang SC`; unverified) | **Implemented** (`/usr/share/fonts`, `/usr/local/share/fonts`, `$XDG_DATA_HOME/fonts` / `~/.local/share/fonts`, `~/.fonts`; unverified) | **Implemented** (same XDG font dirs; unverified) | [apogee-platform/src/installed_fonts.rs](../crates/apogee-platform/src/installed_fonts.rs), [apogee-daemon/src/font_sync.rs](../crates/apogee-daemon/src/font_sync.rs) |
| **System Terminal Font Probing (`probe_system_terminal_font`)** | **Implemented & live-verified** (Windows Terminal Store/Preview/Unpackaged JSONC + Alacritty + VS Code) | **Partial** (read-only Ghostty, Kitty, Alacritty, iTerm2 XML plist, VS Code; missing `bplist00` iTerm2 & `Terminal.app`; unverified) | **Partial** (read-only XDG Ghostty, Kitty, Alacritty, KDE Konsole INI, VS Code; missing GNOME Terminal / Ptyxis `dconf`/`gsettings`; unverified) | **Partial** (same XDG parsers; missing GNOME Terminal / Ptyxis `dconf`/`gsettings`; unverified) | [apogee-platform/src/terminal_font.rs](../crates/apogee-platform/src/terminal_font.rs), [theme-optics](../packages/plugins/theme-optics/src/index.ts) |
| **Wallpaper Engine / Live Capture (M2)** | **Planned** (WGC + Steam Workshop) | **Planned** (ScreenCaptureKit; no native WE app on macOS) | **Planned** (PipeWire / `linux-wallpaperengine`) | **Planned** (PipeWire / `xdg-desktop-portal`) | [apogee-wallpaper/src/main.rs](../crates/apogee-wallpaper/src/main.rs), [apogee-daemon/src/main.rs](../crates/apogee-daemon/src/main.rs) |

---

## 2. Priority 1 — Missing Native OS Probes (macOS & Linux)

### 2.1 Native OS Window Pointer Probe (`HostPointerTracker`)
- **Where**: [crates/apogee-platform/src/lib.rs](../crates/apogee-platform/src/lib.rs) (`HostPointerTracker`, `init_process_dpi_awareness`, `project_screen_point_to_client`), [crates/apogee-daemon/src/main.rs](../crates/apogee-daemon/src/main.rs), [packages/kernel/src/host-pointer.ts](../packages/kernel/src/host-pointer.ts).
- **Current Fallback Behavior on macOS & Linux**:
  - `HostPointerTracker::is_supported()` returns `false` and `poll()` returns `None`.
  - `apogee-daemon` does not spawn the pointer polling task (`0%` overhead), and `HostPointerHub` automatically runs in capture-phase DOM-only mode (`nativeActive = false`).
  - **User-visible gap**: Cursor Soft Glass point light and `Aurora Ripple` hover parallax go blind whenever the pointer moves over `-webkit-app-region: drag` titlebar regions, cross-origin OOPIF `<iframe>` panels (Swarm UI), or native Electron `WebContentsView` overlays (Built-in Browser), and unfocused hover only works over normal DOM regions where Chromium emits `pointermove`.
- **Planned macOS Implementation**:
  - Query global pointer via CoreGraphics / AppKit (`CGEventCreate(NULL)` -> `CGEventGetLocation` in top-left global display coordinates, or `NSEvent.mouseLocation` with primary-screen height Y-flip).
  - Enumerate visible on-screen windows in front-to-back Z-order via `CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID)` so overlapping windows occlude Antigravity accurately without a global event tap.
  - Match the top-most window containing the cursor by `kCGWindowOwnerPID` (verified via `proc_pidpath` against expected host binary stem) and `kCGWindowLayer == 0`.
  - Compute client-relative coordinates from `kCGWindowBounds` (respecting display backing scale factor vs Chromium `innerWidth`/`innerHeight`; note `HostPointerHub`'s ratio projection `(client_x_phys / client_w_phys) * innerWidth` handles Retina 2x automatically as long as cursor and window bounds share the same coordinate space!).
  - **Permission caveat**: `kCGWindowName` requires macOS Screen Recording permission (returns `nil` otherwise); `HostPointerHub` already accepts `window_title: None` gracefully, so macOS should match strictly via `kCGWindowOwnerPID` + `kCGWindowBounds` without forcing Screen Recording prompts.
- **Planned Linux Implementation**:
  - **X11**: Query root pointer via `XQueryPointer`, walk `_NET_CLIENT_LIST_STACKING` in reverse (top-to-bottom Z-order) checking `_NET_WM_PID` + `/proc/<pid>/exe` + window geometry + `XTranslateCoordinates`, and read `_NET_WM_NAME` / `WM_NAME`.
  - **Wayland**: Wayland intentionally forbids unprivileged clients from reading global pointer coordinates or foreign window geometry. Do **not** depend on compositor-specific hacks for core UX; instead add a lightweight **`sub-panel` (`plugin://`) -> `apogee-daemon` -> `primary` pointer relay** (converting child iframe `(clientX, clientY)` via primary's `iframe.getBoundingClientRect()` offset) so Swarm UI and other attached local sub-panels stay lit seamlessly on Wayland! (Titlebar `-webkit-app-region: drag` and unattached external `WebContentsView` remain OS/Electron-constrained under Wayland.)

### 2.2 Native OS Foreground Window Focus Probe (`probe_foreground_host_window`)
- **Where**: [crates/apogee-platform/src/lib.rs](../crates/apogee-platform/src/lib.rs) (`probe_foreground_host_window`), [crates/apogee-daemon/src/main.rs](../crates/apogee-daemon/src/main.rs), [packages/kernel/src/perf-governor.ts](../packages/kernel/src/perf-governor.ts).
- **Current Fallback Behavior on macOS & Linux**:
  - Returns `None`; renderers fall back to `document.hasFocus()`.
  - **User-visible gap**: Clicking inside Antigravity's Built-in Browser (`WebContentsView`, a separate native view inside the same Antigravity window) fires `window.blur` and flips `document.hasFocus()` to `false`, causing `PerfGovernor` to falsely enter `blurred` and pause `wallpaper` (`pauseOnBlur: true`).
- **Planned Implementations**:
  - **macOS**: Query `NSWorkspace.sharedWorkspace.frontmostApplication` (`processIdentifier` + `proc_pidpath` / `bundleIdentifier` / `localizedName`), avoiding Accessibility permissions unless window title disambiguation for multi-window setups is explicitly desired.
  - **Linux (X11)**: Read root window `_NET_ACTIVE_WINDOW` property -> `_NET_WM_PID` -> `/proc/<pid>/exe` + `_NET_WM_NAME`.
  - **Linux (Wayland)**: No portable unprivileged global active-window API; keep `document.hasFocus()` fallback cleanly.

---

## 3. Priority 2 — Daemon Telemetry, Tooling & Filesystem Debt

### 3.1 macOS Process RSS Probe (`current_rss_kb`)
- **Where**: [crates/apogee-platform/src/lib.rs](../crates/apogee-platform/src/lib.rs) (`current_rss_kb`, `#[cfg(target_os = "macos")]` currently returns `0`).
- **Fix**: Call Mach `task_info(mach_task_self(), MACH_TASK_BASIC_INFO, ...)` (returning `resident_size / 1024`) via minimal `libc` / `libSystem` FFI (zero extra heavy crate dependencies), matching the Windows (`K32GetProcessMemoryInfo`) and Linux (`/proc/self/statm`) zero-subprocess pattern. Also expand the unit test `rss_probe_runs_without_panic` to assert `rss > 0` on macOS too.

### 3.2 `ffmpeg` Fallback Discovery on macOS & Linux
- **Where**: [crates/apogee-wallpaper/src/oklch.rs](../crates/apogee-wallpaper/src/oklch.rs) (`find_windows_fallback_ffmpeg`).
- **Debt**: Windows checks `WinGet\Links\ffmpeg.exe` and `WinGet\Packages\*ffmpeg*\bin\ffmpeg.exe` when `ffmpeg` is missing from `PATH`. macOS and Linux return `None`.
- **Why it matters**: When Antigravity spawns `apogee-daemon` from Finder / Spotlight / macOS LaunchServices (GUI session), `PATH` is stripped to `/usr/bin:/bin:/usr/sbin:/sbin` — **Homebrew `ffmpeg` (`/opt/homebrew/bin/ffmpeg` on Apple Silicon, `/usr/local/bin/ffmpeg` on Intel, `/opt/local/bin/ffmpeg` for MacPorts) is invisible**, causing OKLCH adaptive palette extraction on static images and videos to silently fail unless `APOGEE_FFMPEG_PATH` is set!
- **Fix**: Generalize into `find_platform_fallback_ffmpeg()`:
  - **macOS**: probe `/opt/homebrew/bin/ffmpeg`, `/usr/local/bin/ffmpeg`, `/opt/local/bin/ffmpeg`.
  - **Linux**: probe `/usr/bin/ffmpeg`, `/usr/local/bin/ffmpeg`, `/snap/bin/ffmpeg`.

### 3.3 Linux XDG Base Directory Compliance & Unverified `DevToolsActivePort` Paths
- **Where**: [crates/apogee-platform/src/lib.rs](../crates/apogee-platform/src/lib.rs) (`config_dir`, `cache_dir`, `devtools_port_file_candidates`).
- **Debt**:
  - `config_dir()` and `cache_dir()` hardcode `~/.config/apogee` and `~/.cache/apogee` on Linux instead of honoring `$XDG_CONFIG_HOME` and `$XDG_CACHE_HOME` first.
  - `devtools_port_file_candidates()` lists `~/Library/Application Support/Antigravity/DevToolsActivePort` (macOS) and `~/.config/Antigravity/DevToolsActivePort` (Linux), neither of which has been live-verified against official macOS/Linux Antigravity builds (nor `$XDG_CONFIG_HOME/Antigravity/DevToolsActivePort`, Flatpak `~/.var/app/...`, or macOS `User Data/` variants).
  - `is_matching_host_process_image` should be verified against actual macOS `.app` bundle executable names (`Antigravity.app/Contents/MacOS/...`) and Linux `/proc/<pid>/exe` targets.

### 3.4 Platform-Specific Sensitive Path Guard & Atomic Writes
- **Where**: [crates/apogee-platform/src/lib.rs](../crates/apogee-platform/src/lib.rs) (`is_safe_media_path`, `write_file_atomic`).
- **Debt**:
  - `is_safe_media_path` should expand `BLOCKED_SEGMENTS` to also block macOS/Linux credential stores (`/.local/share/keyrings/`, `/library/keychains/`, `/library/cookies/`, `/.netrc`, `/.git-credentials`).
  - `write_file_atomic` on Windows currently removes the target file before `fs::rename` (small crash window); consider `MoveFileExW(MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)` on Windows for true OS-level atomic replacement.

### 3.5 System Terminal Font Probing (`probe_system_terminal_font`)
- **Where**: [crates/apogee-platform/src/terminal_font.rs](../crates/apogee-platform/src/terminal_font.rs) (`probe_system_terminal_font`), [crates/apogee-daemon/src/main.rs](../crates/apogee-daemon/src/main.rs) (`DaemonCapabilities.system_terminal_font`), [packages/plugins/theme-optics/src/index.ts](../packages/plugins/theme-optics/src/index.ts) (`buildTerminalFontStack`).
- **Current Status & Parity Debt**:
  - **Windows**: **Implemented & live-verified** — bounded `512 KiB` read-only, zero-subprocess parsers covering Windows Terminal (Store / Preview / Unpackaged JSONC), Alacritty, and VS Code `settings.json`.
  - **macOS**: **Implemented read-only parsers** for Ghostty, Kitty, Alacritty, iTerm2 XML plist, and VS Code. **Remaining parity debt**: binary `bplist00` iTerm2 plists (macOS default plist serialization format) and `Terminal.app` `NSKeyedArchiver` plists are not yet parsed, and macOS live verification is pending.
  - **Linux**: **Implemented read-only XDG parsers** for Ghostty, Kitty, Alacritty, KDE Konsole INI (`konsolerc` default profile), and VS Code. **Remaining parity debt**: GNOME Terminal / Ptyxis `dconf`/`gsettings` probing is not yet implemented, and Linux live verification is pending.

---

## 4. Priority 3 — Frontend UI, Shortcuts, Chrome Geometry & Typography Debt

### 4.1 macOS Console Hotkey (`Alt+Shift+A` -> `Option+Shift+A` Produces `'Å'`)
- **Where**: [packages/plugins/console/src/index.tsx](../packages/plugins/console/src/index.tsx) (`e.altKey && e.shiftKey && e.key.toLowerCase() === 'a'`) & [packages/plugins/console/src/i18n.ts](../packages/plugins/console/src/i18n.ts) (`triggerTitle` hardcodes `Alt+Shift+A`).
- **Debt**: On macOS keyboard layouts, holding `Option+Shift+A` produces `e.key === 'Å'` (not `'a'`), so the keyboard shortcut to toggle Apogee Console **fails silently on macOS**!
- **Fix**: Match `e.altKey && e.shiftKey && (e.code === 'KeyA' || e.key.toLowerCase() === 'a')` and render platform-aware shortcut hints (`⌥⇧A` on macOS via `isMacPlatform()`, `Alt+Shift+A` on Windows/Linux).

### 4.2 macOS Traffic-Light Window Controls & Linux CSD/SSD Chrome Geometry
- **Where**: [packages/kernel/src/host-adapter.ts](../packages/kernel/src/host-adapter.ts) (`measureRegionAFrame`, `collectOpaqueChromePatches`), [packages/plugins/theme-optics/src/index.ts](../packages/plugins/theme-optics/src/index.ts), [packages/plugins/console/src/styles.ts](../packages/plugins/console/src/styles.ts).
- **Debt**:
  - Windows places minimize/maximize/close buttons at **top-right** (`window-controls-reserve`, `custom-window-controls`), which Apogee transparentizes and avoids overlapping with the Console drawer.
  - macOS places native traffic-light controls at **top-left** inside the titlebar/sidebar header (`titlebarHeight` and left padding differ when fullscreen vs windowed). Region A's L-panel `clip-path`, collapsed-sidebar topbar mode, and `collectOpaqueChromePatches()` selectors have not yet been live-inspected on macOS.
  - Linux window managers vary between Client-Side Decorations (CSD) and Server-Side Decorations (SSD), which can affect titlebar presence (`titlebarHeight === 0` vs `46px`), `-webkit-app-region: drag`, and `innerHeight` offsets.

### 4.3 Linux System Font Stack Fallback
- **Where**: [packages/kernel/src/host-adapter.ts](../packages/kernel/src/host-adapter.ts) (`DEFAULT_FONT_SANS_WIN` vs `DEFAULT_FONT_SANS_MAC`), [packages/plugins/theme-optics/src/index.ts](../packages/plugins/theme-optics/src/index.ts) (`buildFontSansStack`).
- **Debt**: Currently there is only a binary `isMacPlatform()` check; Linux falls into the Windows fallback list (`Segoe UI`, `Microsoft YaHei UI`), which do not exist on Linux systems.
- **Fix**: Introduce a 3-way platform detector (`'windows' | 'macos' | 'linux'`) with a clean Linux sans/CJK fallback stack (`'Noto Sans CJK SC', 'Source Han Sans SC', 'WenQuanYi Micro Hei', 'Ubuntu', 'Cantarell', 'DejaVu Sans', sans-serif`) and monospace fallback (`'Maple Mono NF CN', 'Maple Mono', 'JetBrains Mono', 'Noto Sans Mono', monospace`).

---

## 5. Priority 4 — Milestone 2 Wallpaper Engine & Live Capture Backends

- **Where**: [crates/apogee-daemon/src/main.rs](../crates/apogee-daemon/src/main.rs) (`build_capabilities().we_live_capture_supported`), [crates/apogee-wallpaper/src/main.rs](../crates/apogee-wallpaper/src/main.rs).
- **Debt**:
  - `DaemonCapabilities.we_live_capture_supported` currently returns `true` unconditionally across Windows/macOS/Linux as a Milestone 2 placeholder, even though live capture backends are not yet implemented.
  - **Per-OS M2 targets**:
    - **Windows**: Steam Workshop scanning (`libraryfolders.vdf` -> `steamapps/workshop/content/431960`), `Windows.Graphics.Capture` (WGC) + Direct3D11 scene capture/baking, hardware MediaFoundation encode option.
    - **Linux**: Steam Workshop (`~/.local/share/Steam/steamapps/workshop/content/431960`), `PipeWire` / `xdg-desktop-portal` ScreenCast + `linux-wallpaperengine` offscreen capture, VAAPI encode option.
    - **macOS**: `ScreenCaptureKit` (`SCStream`) if live window/screen capture is offered; note **Wallpaper Engine has no native macOS application**, so `we_live_capture_supported` should accurately reflect availability rather than advertising unsupported WE Scene capture on macOS.

---

## 6. Bring-Up Verification Checklist (When Porting to macOS / Linux)

Before claiming parity on macOS or Linux, verify every item on real hardware:
1. `cargo test --workspace` with `RUSTFLAGS="-D warnings"` compiles and passes cleanly on the target OS (`x86_64`/`aarch64`).
2. `apogee-daemon status` resolves real `DevToolsActivePort`, reports non-zero `daemonRssKb`, and attaches to both Primary workbench and Swarm `sub-panel`.
3. `apogee-wallpaper` discovers `ffmpeg` from a GUI-launched session (not just an interactive shell) and emits `AdaptivePaletteUpdated` on a local `.png`/`.mp4`.
4. Console toggles reliably via hotkey (`Option+Shift+A` on macOS, `Alt+Shift+A` on Linux) and opens clear of native window controls.
5. Soft Glass point light tracks continuously across `-webkit-app-region: drag` titlebar, Swarm `<iframe>`, Built-in Browser, and unfocused hover (on X11/macOS; Swarm relay verified on Wayland) and sleeps at `0 FPS` once cursor exits.
6. Clicking inside Swarm UI and Built-in Browser does not falsely suspend `wallpaper` when `pauseOnBlur: true`.
7. Region A L-panel glass aligns cleanly around macOS traffic lights (windowed & fullscreen) and Linux CSD/SSD titlebars with zero opaque chrome patches or double borders.
