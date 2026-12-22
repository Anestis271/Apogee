# Apogee（远地点）— 跨平台适配与技术债清单

> [English (SSOT)](./CROSS_PLATFORM.md) | **简体中文**

本文档统一记录 Apogee 的 Rust 守护进程（`crates/*`）与前端渲染包（`packages/*`）在 **Windows / macOS / Linux** 三个平台上的适配现状、未补齐的原生系统探针及所有历史跨平台技术债，附精确代码位置与落地实现方案。当前主力实机验证平台为 Windows，后续推进 macOS / Linux 适配时请以本文档（英文版为权威真源）作为清单。

---

## 1. 跨平台能力现状总览

| 子系统 | Windows | macOS | Linux (X11) | Linux (Wayland) | 代码位置 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **OS 原生窗口指针流**（`HostPointerTracker` — 覆盖拖动标题栏、Swarm OOPIF、内置浏览器、未聚焦悬停） | **已实现**（Win32 `GetCursorPos` + `WindowFromPoint` + `GetAncestor(GA_ROOTOWNER)` + `GetClientRect` + `ClientToScreen` + Per-Monitor V2 DPI） | **未补原生探针**（返回 `None`，自动降级为纯 DOM 捕获） | **未补原生探针**（返回 `None`，自动降级为纯 DOM 捕获） | **协议限制**（禁止全局查询，需补 `sub-panel` iframe 坐标中继） | [apogee-platform/src/lib.rs](../crates/apogee-platform/src/lib.rs)、[host-pointer.ts](../packages/kernel/src/host-pointer.ts) |
| **OS 前台焦点探针**（`probe_foreground_host_window` — 防止点击内置浏览器误判失焦） | **已实现**（Win32 `GetForegroundWindow` + `QueryFullProcessImageNameW` + `GetWindowTextW`） | **未补原生探针**（返回 `None`，回退 `document.hasFocus()`） | **未补原生探针**（返回 `None`，回退 `document.hasFocus()`） | **合成器受限**（回退 `document.hasFocus()`） | [apogee-platform/src/lib.rs](../crates/apogee-platform/src/lib.rs) |
| **进程内存 RSS 遥测**（`current_rss_kb`） | **已实现**（`K32GetProcessMemoryInfo`） | **空桩（固定返回 `0`）** | **已实现**（`/proc/self/statm`） | **已实现**（`/proc/self/statm`） | [apogee-platform/src/lib.rs](../crates/apogee-platform/src/lib.rs) |
| **`ffmpeg` 路径发现（OKLCH 媒体取色）** | **已实现**（`PATH` + WinGet 自动兜底扫描） | **部分实现**（仅查 `PATH`/`APOGEE_FFMPEG_PATH`，GUI 启动会漏掉 Homebrew 路径） | **部分实现**（仅查 `PATH`/`APOGEE_FFMPEG_PATH`） | **部分实现**（仅查 `PATH`/`APOGEE_FFMPEG_PATH`） | [apogee-wallpaper/src/oklch.rs](../crates/apogee-wallpaper/src/oklch.rs) |
| **`DevToolsActivePort` 与宿主进程识别** | **已实机验证** | **候选路径未实机验证** | **候选路径未实机验证**（未读 `$XDG_CONFIG_HOME` / Flatpak） | **候选路径未实机验证** | [apogee-platform/src/lib.rs](../crates/apogee-platform/src/lib.rs) |
| **配置 / 缓存 / 字体目录** | **已实现**（`%APPDATA%` / `%LOCALAPPDATA%`） | **已实现**（`~/Library/Application Support`、`~/Library/Caches`） | **部分实现**（硬编码 `~/.config` 与 `~/.cache`，未遵循 `$XDG_*`） | **部分实现**（未遵循 `$XDG_*`） | [apogee-platform/src/lib.rs](../crates/apogee-platform/src/lib.rs) |
| **窗口装饰与 Region A 柔光玻璃几何** | **已实机验证**（右上角窗口按钮） | **未实机验证**（左上角红绿灯与侧栏顶距） | **未实机验证**（CSD/SSD 装饰差异） | **未实机验证**（CSD/SSD 装饰差异） | [host-adapter.ts](../packages/kernel/src/host-adapter.ts)、[theme-optics](../packages/plugins/theme-optics/src/index.ts) |
| **控制台全局快捷键（`Alt+Shift+A`）** | **正常** | **存在缺陷（`Option+Shift+A` 产出 `e.key === 'Å'`）**且提示文案写死 `Alt+Shift+A` | **正常**（视桌面快捷键占用而定） | **正常**（视桌面快捷键占用而定） | [console/src/index.tsx](../packages/plugins/console/src/index.tsx)、[console/src/i18n.ts](../packages/plugins/console/src/i18n.ts) |
| **字体体系与中文字体回退栈** | **已实现**（`Noto Sans SC` VF + Win 回退） | **已实现**（保留原生 `PingFang SC`） | **欠债**（错误落入 Windows `Segoe UI` / `Microsoft YaHei` 回退栈） | **欠债**（落入 Windows 回退栈） | [host-adapter.ts](../packages/kernel/src/host-adapter.ts)、[font-loader.ts](../packages/kernel/src/font-loader.ts) |
| **OS 已安装字体探测（`probe_recommended_fonts`）** | **已实现并实机验证**（防环系统字体目录扫描 + 零依赖 Win32 `advapi32` 注册表 FFI `HKLM`/`HKCU` `Fonts`） | **已实现**（`/System/Library/Fonts`、`/Library/Fonts`、`~/Library/Fonts`；`Noto Sans SC` 恒为 `NotNeeded` 以保留 `PingFang SC`；待实机验证） | **已实现**（`/usr/share/fonts`、`/usr/local/share/fonts`、`$XDG_DATA_HOME/fonts` / `~/.local/share/fonts`、`~/.fonts`；待实机验证） | **已实现**（同 XDG 字体目录；待实机验证） | [apogee-platform/src/installed_fonts.rs](../crates/apogee-platform/src/installed_fonts.rs)、[apogee-daemon/src/font_sync.rs](../crates/apogee-daemon/src/font_sync.rs) |
| **系统终端字体探测（`probe_system_terminal_font`）** | **已实现并实机验证**（Windows Terminal Store/Preview/Unpackaged JSONC + Alacritty + VS Code） | **部分实现**（只读解析 Ghostty、Kitty、Alacritty、iTerm2 XML plist、VS Code；缺 `bplist00` iTerm2 与 `Terminal.app`；待实机验证） | **部分实现**（只读 XDG 解析 Ghostty、Kitty、Alacritty、KDE Konsole INI、VS Code；缺 GNOME Terminal / Ptyxis `dconf`/`gsettings`；待实机验证） | **部分实现**（同 XDG 解析器；缺 GNOME Terminal / Ptyxis `dconf`/`gsettings`；待实机验证） | [apogee-platform/src/terminal_font.rs](../crates/apogee-platform/src/terminal_font.rs)、[theme-optics](../packages/plugins/theme-optics/src/index.ts) |
| **Wallpaper Engine / 实时采集（M2）** | **规划中**（WGC + Steam 创意工坊） | **规划中**（ScreenCaptureKit；macOS 无原生 WE） | **规划中**（PipeWire / `linux-wallpaperengine`） | **规划中**（PipeWire / `xdg-desktop-portal`） | [apogee-wallpaper/src/main.rs](../crates/apogee-wallpaper/src/main.rs)、[apogee-daemon/src/main.rs](../crates/apogee-daemon/src/main.rs) |

---

## 2. 优先级 P1 — macOS / Linux 缺失的原生系统探针

### 2.1 OS 原生窗口指针探针（`HostPointerTracker`）
- **代码位置**：[crates/apogee-platform/src/lib.rs](../crates/apogee-platform/src/lib.rs)（`HostPointerTracker`、`init_process_dpi_awareness`、`project_screen_point_to_client`）、[crates/apogee-daemon/src/main.rs](../crates/apogee-daemon/src/main.rs)、[packages/kernel/src/host-pointer.ts](../packages/kernel/src/host-pointer.ts)。
- **macOS / Linux 当前降级行为**：
  - `HostPointerTracker::is_supported()` 返回 `false`，`poll()` 返回 `None`。
  - `apogee-daemon` 不会启动指针采样协程（零额外开销），前端 `HostPointerHub` 自动退化为捕获阶段纯 DOM 监听模式（`nativeActive = false`）。
  - **可感知缺陷**：鼠标进入 `-webkit-app-region: drag` 标题栏拖动区、Swarm 跨源 OOPIF `<iframe>` 或内置浏览器 `WebContentsView` 时，柔光玻璃鼠标光源与 `Aurora Ripple` 悬停微澜仍会失去追踪；窗口未聚焦时仅在 Chromium 正常派发 `pointermove` 的普通 DOM 区域生效。
- **macOS 待补实现方案**：
  - 通过 CoreGraphics / AppKit 读取全局指针位置（`CGEventCreate(NULL)` -> `CGEventGetLocation` 顶左原点坐标，或 `NSEvent.mouseLocation` 做主屏高度 Y 轴翻转）。
  - 调用 `CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID)` 按从前到后的真实 Z 序查找鼠标命中的最顶层非遮挡窗口（无需任何全局事件钩子）。
  - 通过 `kCGWindowOwnerPID` + `proc_pidpath` 校验宿主进程并过滤 `kCGWindowLayer == 0`，再结合 `kCGWindowBounds` 投影出窗口客户区相对坐标（前端 `HostPointerHub` 采用 `(client_x_phys / client_w_phys) * innerWidth` 比例换算，只要指针与 `kCGWindowBounds` 同属一套坐标系即可天然兼容 Retina 2x 与页面缩放）。
  - **权限注意**：读取 `kCGWindowName` 需要 macOS「屏幕录制」权限（无权限时返回 `nil`）；`HostPointerHub` 已允许 `window_title: None`，因此 macOS 实现应以 `kCGWindowOwnerPID` + `kCGWindowBounds` 为主，避免触发系统录屏权限弹窗。
- **Linux 待补实现方案**：
  - **X11**：使用 `XQueryPointer` 获取全局光标，逆序遍历 `_NET_CLIENT_LIST_STACKING`（自顶向下 Z 序）结合 `_NET_WM_PID` + `/proc/<pid>/exe` + `XTranslateCoordinates` 判断命中与遮挡，并读取 `_NET_WM_NAME` / `WM_NAME`。
  - **Wayland**：Wayland 协议从安全设计上禁止普通进程查询全局鼠标坐标与跨窗口几何。核心交互不应依赖特定合成器私有扩展，推荐补充轻量 **`sub-panel`（`plugin://`）-> `apogee-daemon` -> `primary` 相对坐标中继**（结合主窗口 `iframe.getBoundingClientRect()` 偏移换算），在 Wayland 下优先消除 Swarm UI 等已挂载本地子面板的光源盲区（拖动标题栏与未注入的外部 `WebContentsView` 在 Wayland 下仍受协议约束）。

### 2.2 OS 前台窗口焦点探针（`probe_foreground_host_window`）
- **代码位置**：[crates/apogee-platform/src/lib.rs](../crates/apogee-platform/src/lib.rs)（`probe_foreground_host_window`）、[crates/apogee-daemon/src/main.rs](../crates/apogee-daemon/src/main.rs)、[packages/kernel/src/perf-governor.ts](../packages/kernel/src/perf-governor.ts)。
- **macOS / Linux 当前降级行为**：
  - 返回 `None`，前端退回 `document.hasFocus()`。
  - **可感知缺陷**：点击 Antigravity 内置浏览器（独立 `WebContentsView`）时，主渲染器触发 `window.blur` 且 `document.hasFocus()` 变 `false`，导致 `PerfGovernor` 误判窗口失焦并挂起壁纸（`pauseOnBlur: true` 时）。
- **待补实现方案**：
  - **macOS**：查询 `NSWorkspace.sharedWorkspace.frontmostApplication`（`processIdentifier` + `proc_pidpath` / `bundleIdentifier` / `localizedName`），无需申请辅助功能权限即可识别进程级前台归属。
  - **Linux (X11)**：读取根窗口 `_NET_ACTIVE_WINDOW` -> `_NET_WM_PID` -> `/proc/<pid>/exe` + `_NET_WM_NAME`。
  - **Linux (Wayland)**：无通用非特权前台窗口查询 API，保持 `document.hasFocus()` 安全降级。

---

## 3. 优先级 P2 — 守护进程遥测、工具链与文件系统技术债

### 3.1 macOS 进程内存 RSS 探针（`current_rss_kb`）
- **代码位置**：[crates/apogee-platform/src/lib.rs](../crates/apogee-platform/src/lib.rs)（`current_rss_kb` 的 `#[cfg(target_os = "macos")]` 当前直接返回 `0`）。
- **修复方案**：通过极简 `libSystem` FFI 调用 `task_info(mach_task_self(), MACH_TASK_BASIC_INFO, ...)` 返回 `resident_size / 1024`（零子进程、零重型依赖，与 Windows `K32GetProcessMemoryInfo` / Linux `/proc/self/statm` 一致），并同步放开单测 `rss_probe_runs_without_panic` 在 macOS 上的 `rss > 0` 断言。

### 3.2 macOS / Linux 的 `ffmpeg` 兜底路径扫描
- **代码位置**：[crates/apogee-wallpaper/src/oklch.rs](../crates/apogee-wallpaper/src/oklch.rs)（`find_windows_fallback_ffmpeg`）。
- **技术债**：目前仅在 Windows 上兜底扫描 `WinGet\Links\ffmpeg.exe` 与 `WinGet\Packages\*ffmpeg*\bin\ffmpeg.exe`；macOS/Linux 直接返回 `None`。
- **实际影响**：macOS 从 Finder / Spotlight / LaunchServices 启动 GUI 应用时，`PATH` 会被精简为 `/usr/bin:/bin:/usr/sbin:/sbin`，**Homebrew 安装的 `ffmpeg`（Apple Silicon `/opt/homebrew/bin/ffmpeg`、Intel `/usr/local/bin/ffmpeg`、MacPorts `/opt/local/bin/ffmpeg`）完全找不到**，导致静图/视频的 OKLCH 自适应取色静默降级（除非手动配置 `APOGEE_FFMPEG_PATH`）。
- **修复方案**：抽象为 `find_platform_fallback_ffmpeg()`：
  - **macOS**：依次探测 `/opt/homebrew/bin/ffmpeg`、`/usr/local/bin/ffmpeg`、`/opt/local/bin/ffmpeg`。
  - **Linux**：依次探测 `/usr/bin/ffmpeg`、`/usr/local/bin/ffmpeg`、`/snap/bin/ffmpeg`。

### 3.3 Linux XDG 标准目录遵循与 `DevToolsActivePort` 实机路径核验
- **代码位置**：[crates/apogee-platform/src/lib.rs](../crates/apogee-platform/src/lib.rs)（`config_dir`、`cache_dir`、`devtools_port_file_candidates`）。
- **技术债**：
  - Linux 下 `config_dir()` 与 `cache_dir()` 直接硬编码 `~/.config/apogee` 与 `~/.cache/apogee`，未优先读取 `$XDG_CONFIG_HOME` / `$XDG_CACHE_HOME`。
  - `devtools_port_file_candidates()` 中的 macOS（`~/Library/Application Support/Antigravity/DevToolsActivePort`）与 Linux（`~/.config/Antigravity/DevToolsActivePort`）路径尚未在真实 macOS/Linux 客户端上核验，且未覆盖 `$XDG_CONFIG_HOME/Antigravity/DevToolsActivePort`、Flatpak 沙盒路径与 `User Data/` 变体。
  - `is_matching_host_process_image` 需在实机上核对 macOS `.app` 包内主进程名（`Antigravity.app/Contents/MacOS/...`）及 Linux `/proc/<pid>/exe` 目标名。

### 3.4 敏感路径黑名单补全与 Windows 原子写加固
- **代码位置**：[crates/apogee-platform/src/lib.rs](../crates/apogee-platform/src/lib.rs)（`is_safe_media_path`、`write_file_atomic`）。
- **技术债**：
  - `is_safe_media_path` 应补全 macOS/Linux 凭证目录拦截（`/.local/share/keyrings/`、`/library/keychains/`、`/library/cookies/`、`/.netrc`、`/.git-credentials`）。
  - Windows 的 `write_file_atomic` 目前在 `rename` 前先 `remove_file`（存在极短崩溃窗口），后续可改用 `MoveFileExW(MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)` 实现真正 OS 级原子替换。

### 3.5 系统终端字体探测（`probe_system_terminal_font`）
- **代码位置**：[crates/apogee-platform/src/terminal_font.rs](../crates/apogee-platform/src/terminal_font.rs)（`probe_system_terminal_font`）、[crates/apogee-daemon/src/main.rs](../crates/apogee-daemon/src/main.rs)（`DaemonCapabilities.system_terminal_font`）、[packages/plugins/theme-optics/src/index.ts](../packages/plugins/theme-optics/src/index.ts)（`buildTerminalFontStack`）。
- **现状与跨平台技术债**：
  - **Windows**：**已实现并实机验证** —— `512 KiB` 有界只读、零子进程解析，覆盖 Windows Terminal（Store / Preview / Unpackaged JSONC）、Alacritty 与 VS Code `settings.json`。
  - **macOS**：**已实现只读解析器**，覆盖 Ghostty、Kitty、Alacritty、iTerm2 XML plist 与 VS Code。**剩余对等技术债**：尚未解析二进制 `bplist00` 格式的 iTerm2 plist（macOS 默认存储格式）及 `Terminal.app` 的 `NSKeyedArchiver` plist，且待 macOS 实机验证。
  - **Linux**：**已实现只读 XDG 解析器**，覆盖 Ghostty、Kitty、Alacritty、KDE Konsole INI（`konsolerc` 默认配置）与 VS Code。**剩余对等技术债**：尚未实现 GNOME Terminal / Ptyxis 的 `dconf`/`gsettings` 探测，且待 Linux 实机验证。

---

## 4. 优先级 P3 — 前端交互、快捷键、窗口几何与字体栈技术债

### 4.1 macOS 控制台快捷键失效（`Option+Shift+A` 产出 `'Å'`）
- **代码位置**：[packages/plugins/console/src/index.tsx](../packages/plugins/console/src/index.tsx)（`e.altKey && e.shiftKey && e.key.toLowerCase() === 'a'`）与 [packages/plugins/console/src/i18n.ts](../packages/plugins/console/src/i18n.ts)（`triggerTitle` 写死 `Alt+Shift+A`）。
- **技术债**：macOS 键盘布局下按 `Option+Shift+A` 时 `e.key` 是 `'Å'` 而非 `'a'`，会导致控制台快捷键在 macOS 上静默失效。
- **修复方案**：改为判断 `e.altKey && e.shiftKey && (e.code === 'KeyA' || e.key.toLowerCase() === 'a')`，并按 `isMacPlatform()` 在提示文案中展示 `⌥⇧A`（macOS）或 `Alt+Shift+A`（Windows/Linux）。

### 4.2 macOS 左上角红绿灯与 Linux CSD/SSD 窗口装饰适配
- **代码位置**：[packages/kernel/src/host-adapter.ts](../packages/kernel/src/host-adapter.ts)（`measureRegionAFrame`、`collectOpaqueChromePatches`）、[packages/plugins/theme-optics/src/index.ts](../packages/plugins/theme-optics/src/index.ts)、[packages/plugins/console/src/styles.ts](../packages/plugins/console/src/styles.ts)。
- **技术债**：
  - Windows 的最小化/最大化/关闭按钮在**右上角**（`window-controls-reserve`、`custom-window-controls`），当前 Region A 透底规则与 Console 抽屉安全边距均按 Windows 实机调试。
  - macOS 的原生红绿灯在**左上角**（窗口态与全屏态的顶栏高度与左侧留白均不同），Region A L 形 `clip-path`、收起侧栏顶栏态及 `collectOpaqueChromePatches()` 选择器尚未在 macOS 实机核验。
  - Linux 不同桌面环境的 CSD（客户端装饰）与 SSD（服务端装饰）会导致原生标题栏有无、`-webkit-app-region: drag` 区域与 `innerHeight` 偏移存在差异。

### 4.3 Linux 原生系统字体回退栈缺失
- **代码位置**：[packages/kernel/src/host-adapter.ts](../packages/kernel/src/host-adapter.ts)（`DEFAULT_FONT_SANS_WIN` vs `DEFAULT_FONT_SANS_MAC`）、[packages/plugins/theme-optics/src/index.ts](../packages/plugins/theme-optics/src/index.ts)（`buildFontSansStack`）。
- **技术债**：目前只有 `isMacPlatform()` 二元分支，Linux 会直接落入 Windows 字体栈（`Segoe UI`、`Microsoft YaHei UI`）。
- **修复方案**：扩展为三端识别（`'windows' | 'macos' | 'linux'`），为 Linux 提供原生无衬线/CJK 回退栈（`'Noto Sans CJK SC', 'Source Han Sans SC', 'WenQuanYi Micro Hei', 'Ubuntu', 'Cantarell', 'DejaVu Sans', sans-serif`）及等宽回退栈（`'Maple Mono NF CN', 'Maple Mono', 'JetBrains Mono', 'Noto Sans Mono', monospace`）。

---

## 5. 优先级 P4 — M2 Wallpaper Engine 与系统实时采集后端

- **代码位置**：[crates/apogee-daemon/src/main.rs](../crates/apogee-daemon/src/main.rs)（`build_capabilities().we_live_capture_supported`）、[crates/apogee-wallpaper/src/main.rs](../crates/apogee-wallpaper/src/main.rs)。
- **技术债**：
  - `DaemonCapabilities.we_live_capture_supported` 当前在三端均作为 M2 占位返回 `true`，但各平台实时采集后端尚未真正接入。
  - **三端 M2 目标**：
    - **Windows**：Steam 创意工坊扫描（`libraryfolders.vdf` -> `steamapps/workshop/content/431960`）、`Windows.Graphics.Capture`（WGC）+ Direct3D11 场景捕获/烘焙、MediaFoundation 硬件编码选项。
    - **Linux**：Steam 创意工坊（`~/.local/share/Steam/steamapps/workshop/content/431960`）、`PipeWire` / `xdg-desktop-portal` ScreenCast + `linux-wallpaperengine` 离屏捕获、VAAPI 硬件编码选项。
    - **macOS**：如需实时窗口捕获可接入 `ScreenCaptureKit`（`SCStream`）；但 **Wallpaper Engine 无原生 macOS 版本**，后续应将 `we_live_capture_supported` 按真实可用能力汇报，避免在 macOS 误报支持 WE Scene 实时捕获。

---

## 6. macOS / Linux 实机验收清单

在声明 macOS 或 Linux 达到完整对等支持前，需在目标平台真机逐项通过以下验证：
1. 目标平台（`x86_64` / `aarch64`）运行 `RUSTFLAGS="-D warnings" cargo test --workspace` 零警告全绿。
2. `apogee-daemon status` 正确解析真实 `DevToolsActivePort`、汇报非零 `daemonRssKb`，并成功同时挂载主工作台与 Swarm `sub-panel`。
3. 从 GUI 桌面会话（非交互式终端）启动时，`apogee-wallpaper` 能自动找到 `ffmpeg` 并对本地 `.png`/`.mp4` 产出 `AdaptivePaletteUpdated`。
4. 控制台快捷键（macOS `Option+Shift+A` / Linux `Alt+Shift+A`）开关正常，且面板不与原生窗口控制按钮重叠。
5. 柔光玻璃鼠标光源跨 `-webkit-app-region: drag` 标题栏、Swarm `<iframe>`、内置浏览器与未聚焦悬停时全程连续响应（macOS / X11 原生探针；Wayland 核验 Swarm 坐标中继），指针离开后归零 `0 FPS`。
6. 点击 Swarm UI 与内置浏览器内部不会在 `pauseOnBlur: true` 下误暂停壁纸。
7. Region A L 形柔光玻璃在 macOS 窗口态/全屏态红绿灯区域及 Linux CSD/SSD 标题栏下对齐无错位、无黑块、无双边框。
