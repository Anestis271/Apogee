# Apogee 架构与协议规范

> [English](./ARCHITECTURE.md) | **简体中文**
>
> **净室规范 · MIT 开源协议 · 跨平台（Windows / macOS / Linux）**
>
> **实现状态说明**：文档各章节与拓扑组件均显式标注 `[Implemented]`、`[Stub]` 或 `[Planned M2/M3/M4]`，严格区分当前已实现代码与 Milestones 2–4 规划目标。

---

## 1. 不可妥协的架构原则与红线

1. **100% 净室 MIT、纯本地离线优先**：零第三方 AI API（不做 Thought Translator、Prompt Suggester、Prompt Enhancer、外发 LLM 代理或 API Key 仓库）。严禁复制任何 GPL-3.0/GPLv2 代码或资源（亦不随包打包 GPL 编译版 `ffmpeg` 等外部二进制）。
2. **零运行时编译器**：全部 TypeScript、SolidJS 与 CSS 资产均在构建期预编译（Vite + Lightning CSS），通过 `rust-embed` 内嵌进 `apogee-daemon` 并配合 `ETag` 缓存。
3. **双边界解耦**：
   - **操作系统级进程隔离**：重型媒体处理与 OKLCH 取色（`apogee-wallpaper`）作为独立 OS 子进程由 `apogee-daemon` 按需托管。关闭即不启动（`0 B` 内存、`0%` CPU）。
   - **渲染器内插件契约隔离**：每个前端功能都是 `packages/plugins/*` 下的独立模块，零跨插件 import，所有宿主交互严格收敛经由 `@apogee/kernel`（`HostAdapter`、`DomEventHub`、`HostLifecycleStream`、`PerfGovernor`、`GatewayModuleLoader`、`PluginRegistry`、`RpcClient`）。共享前端引擎位于工作区包 `@apogee/soft-glass`（`packages/soft-glass`）、`@apogee/motion`（`packages/motion`，纯 TS 零依赖零过冲临界阻尼动效引擎）与 `@apogee/ui-kit`（`packages/ui-kit`），供 `theme-optics`、`console` 及后续 M2–M4 插件复用 —— **严禁 `@apogee/kernel` 引入上述共享包**（由 `scripts/check-boundaries.mjs` 静态强制），确保 `kernel.js` 始终保持单 chunk 以兼容 CSP Blob 引导回退。
4. **零宿主二进制补丁**：绝不修改 `app.asar`、绝不改写宿主二进制文件、绝不以写模式打开宿主 SQLite；仅通过本地回环 CDP（`127.0.0.1` + `--remote-debugging-port=0`）挂载。
5. **静态架构边界门禁（`node scripts/check-boundaries.mjs`）`[Implemented]`**：
   - **零**跨插件引用（覆盖静态 `import`、动态 `import()` 以及相对路径跨插件穿透如 `../../other-plugin`）。
   - **零**泄露宿主选择器（`data-testid=` / `.agy-` 仅允许出现在 `packages/kernel/src/host-adapter.ts` 与 `packages/kernel/src/host-adapter/*.ts`，覆盖 `packages/` 下全部生产 `.ts` / `.tsx` / `.css`）。
   - **零**野生 `new MutationObserver`（仅允许出现在 `packages/kernel/src/dom-hub.ts`）。
   - **零**不安全 HTML 写入槽（`innerHTML` / `outerHTML` / `insertAdjacentHTML`，同样约束 `@apogee/soft-glass` —— 所有 SVG `<filter>`/`<defs>` 节点均经 `document.createElementNS` 创建；因门禁采用原始正则扫描，连注释中亦不可出现禁用标识）。
   - **零** `@apogee/kernel` 引用 `@apogee/soft-glass`、`@apogee/motion` 或 `@apogee/ui-kit`（保持 `kernel.js` 单 chunk CSP Blob 引导安全）。
6. **零视觉性能污染与严格反嵌套**：
   - **严禁朴素全列表模糊与嵌套柔光玻璃**：严禁将朴素 `backdrop-filter` 挂在高频滚动的对话容器或无界长列表上；**严格禁止柔光玻璃内部再嵌套柔光玻璃** —— 同时由**结构约束**（含 DOM 子菜单的弹窗采用叶级背板、Overview 面板 `single` vs `cards` 互斥、Region A 内部高亮采用平铺半透明填充）与**运行时祖先守卫**双重强制（拒绝在已有柔光玻璃祖先内部再次挂载）。彼此独立悬浮重叠的柔光玻璃（如 Model Picker 浮于 Prompt Composer 之上、`Thinking effort` 子菜单紧邻 Model Picker、Console 浮于 Region A/Overview 之上）合法且由 Plane-3 SDF 遮挡精准裁切。
   - **经验证的合成器锁定气泡玻璃**：在严格性能守卫下明确允许用户消息气泡采用 SVG 柔光玻璃（滚动祖先 `isolation: auto` 解锁 backdrop-root、共享 `IntersectionObserver` 视口剔除 `rootMargin: '260px 0px'`、精确边界 `<filter>` 尺寸配合 `4px` 量化 `SdfMapCache` PNG 复用（`sizeQuantization: 4`）以确保四边光边贴合且避免同步 `toDataURL` 抖动，以及 `rAF` 合并的 `ResizeObserver` 重建）；助手回复保持平铺在 Region B 上。
   - 严禁在渲染主线程读取视频/画布像素（禁用 `getImageData`），严禁高频定时动画修改 `:root` CSS 变量。
   - 动态 Plane-0 背景（视频、WE、引导页光效、字符海波纹）与像素伴侣默认在 `PerfGovernor` 进入 `streaming`、`scrolling`、`blurred` 或 `hidden` 时降至 `0 FPS`（覆盖开关语义见 §4）；Plane-3 `GlassPointLightEngine` 在光标阻尼收敛、指针移出或 `PerfGovernor` 挂起时自动休眠至 `0 FPS`。

---

## 2. 系统拓扑

```text
┌───────────────────────────────────────────────────────────────────────────┐
│  apogee-daemon（单 Rust 二进制 · 约 8–15 MB RSS · <10 ms 冷启动）          │
│  ├─ apogee-cdp        [Implemented]: 多目标发现（Primary + SubPanel）、    │
│  │                      Browser-WS 扁平挂载、<1.5 KB boot、零残留卸载     │
│  ├─ axum 回环网关      [Implemented]: 127.0.0.1:0、256-bit CSPRNG Token   │
│  │    ├─ GET /assets/*    （ETag 缓存内嵌 ESM / CSS）                     │
│  │    ├─ GET /fonts/*     [Implemented]（外置本地 VF 字体流式服务）       │
│  │    ├─ GET /ws          （认证 JSON RPC + AdaptivePalette 缓存重放      │
│  │    │                    + Shutdown 广播）                              │
│  │    └─ GET /media/file  （恒定 64KiB 流式 200 OK & 206 Range）          │
│  ├─ apogee-protocol   [Implemented]: SSOT 配置 v3 与 RPC（ts-rs -> TS）   │
│  ├─ apogee-platform   [Implemented; OS 钩子 M2/M4]: 路径/原子写/RSS/路径  │
│  │                      安全守卫；后续 Win/macOS/Linux 安装器与原生钩子   │
│  ├─ apogee-telemetry  [Stub -> M3]: 被动本地只读额度与 Token 遥测         │
│  ├─ apogee-git        [Implemented; gix HEAD M3]: 纯 Rust Myers Diff      │
│  └─ WorkerSupervisor  [Implemented]: 多窗口 WindowActivityAggregator 仲裁 │
│                         + 按需子进程托管与自适应色板缓存                  │
└───────────────┬───────────────────────────────────────────┬───────────────┘
                │ 本地回环 WS + HTTP                        │ Stdio JSON-lines IPC
                ▼                                           ▼
┌───────────────────────────────────────────┐ ┌─────────────────────────────┐
│  Antigravity Electron 渲染进程            │ │  apogee-wallpaper           │
│  [主工作台 Primary + 独立子面板 SubPanel] │ │  [OKLCH 已落地; WE -> M2]   │
│  ├─ <1.5 KB Bootstrap（带 role 标记）     │ │  ├─ 静态图 / 视频首帧       │
│  └─ @apogee/kernel [Implemented]          │ │  │   64x36 RGB24 -> 纯 Rust │
│       │（绝不引入 @apogee/soft-glass）    │ │  │   OKLab/OKLCH 提取       │
│       ├─ GatewayModuleLoader（CSP Blob）  │ │  │   (AdaptivePalette +     │
│       ├─ HostAdapter（DOM + 几何真源）    │ │  │    6 色标 lightStops)    │
│       ├─ DomEventHub（RO+gBCR, 合并 MO）  │ │  ├─ WE 视频 / 场景捕获 +    │
│       ├─ HostLifecycleStream（根/媒体流） │ │  │   交叉淡化循环烘焙 [M2]  │
│       ├─ PerfGovernor（7 态状态机）       │ │  └─ 实时捕获后端 [M2]：     │
│       └─ PluginRegistry（AbortController）│ │       Win: WGC (windows-rs) │
│            ├─ theme-optics   (Tier 0) ◄───┼─┤       Linux: linux-we/PW    │
│            ├─ console        (Tier 1*)◄─┐ │ └─────────────────────────────┘
│            │   └── 共享 @apogee/soft-glass│
│            │       (SVG 滤镜 + WebGL2 点光源；仅主工作台 Primary)
│            ├─ host-i18n      (Tier 1)     │
│            ├─ telemetry-hud  (Tier 1* M3) │  * 仅主工作台挂载；
│            ├─ effort-slider  (Tier 1* M3) │    独立子面板（Swarm UI、
│            ├─ workbench      (Tier 1* M3) │    Artifact Webview、OOPIF）
│            ├─ omni-viewer    (Tier 1* M3) │    以轻量卫星模式仅挂载
│            ├─ chat-mode      (Tier 1* M3) │    `theme-optics`（色板/字体，
│            ├─ wallpaper      (Tier 2*)    │    不启 WebGL2 柔光玻璃）+
│            └─ mascot         (Tier 2*)    │    可选 `host-i18n`。
└───────────────────────────────────────────┘
```

---

## 3. 引导注入、多目标 CDP、回环安全与零残留退出

### 3.1 严格 CDP 白名单（`crates/apogee-cdp/src/lib.rs`）`[Implemented]`
CDP 调用永久限定在以下 **精确 8 个方法**内：
- `Target.getTargets`、`Target.setDiscoverTargets`、`Target.attachToTarget`、`Target.detachFromTarget`
- `Page.addScriptToEvaluateOnNewDocument`、`Page.removeScriptToEvaluateOnNewDocument`
- `Runtime.evaluate`
- `Browser.getVersion`

严禁调用 `Network.*`、`Debugger.*`、`Fetch.*`、`Input.*`，严禁改动 `app.asar`、宿主二进制或以写模式打开宿主 SQLite。

> **双层嵌套 OOPIF 评审门禁**：若真机联调确认 Swarm UI 或扩展 Webview 采用 `Target.getTargets` 不可见的双层嵌套 OOPIF，将白名单扩展至 9 方法（新增 `Target.setAutoAttach`）必须经过显式安全评审并强制满足：(1) `waitForDebuggerOnStart: false`；(2) 为 `CdpSession` 增加非 RPC 事件分发通道；(3) 在每条 `Target.attachedToTarget` 事件上先执行 `classify_target`，非白名单目标立即 `Target.detachFromTarget` 且绝不注入任何脚本。

### 3.2 多目标挂载与 Token 隔离 `[Implemented]`
- **目标发现**：`apogee-cdp` 同时解析 `DevToolsActivePort` 的端口与可选第 2 行浏览器级 WebSocket 路径（`/devtools/browser/...`），合并 `/json/list` 与浏览器级 `Target.getTargets`。
- **角色分类与严格 `localhost` 排除**：
  - `TargetRole::Primary`：明确宿主协议（`vscode-file://`、`app://`、`file://`）的主工作台 `page` 目标。
  - `TargetRole::SubPanel`：受信任的本地 `webview` / OOPIF `iframe` 目标（`vscode-webview://`、`webview://`、`plugin://`、`plugin:` 或可信宿主协议）。
  - **硬安全排除**：公网来源以及**任意未显式授权的 `http(s)://localhost:*` / `127.0.0.1:*` / `[::1]:*` 页面**默认一律拒绝，防止用户在 Antigravity 内置 `Browser` 面板打开第三方本地开发服务器时泄露 256-bit `sessionToken` 并经 `/media/file` 读取本地文件。本地 HTTP 联调仅允许通过 `APOGEE_DEV_HOST_ORIGIN` 显式授权单一严格回环来源。`devtools://`、`chrome://`、`chrome-extension://`、`about:`、`data:`、`blob:` 与 Apogee 自身网关来源永久拦截。
- **`SubPanel` 卫星模式**：注入带 `role: "sub-panel"` 的 `< 1.5 KB` bootstrap，仅挂载轻量 `theme-optics`（色板 Token、VF 排版与背景透底 —— **柔光玻璃 SVG/WebGL2 引擎严格限定于 `surfaceRole === 'primary'`**）与（当 `localizeSwarm` 开启时）`host-i18n`。
- **两级 CSP 回退**：
  - *一级回退（Implemented）*：`GatewayModuleLoader` 在原生 ESM `import()` 被阻断时自动降级为带 `X-Apogee-Token` 的 `fetch()` + 递归相对依赖（`./`、`../`）`blob:` 重写，具备按路径 Blob 缓存、并发循环导入防死锁与 `dispose()` 释放。正因 `@apogee/kernel` 绝不引入 `@apogee/soft-glass`，`kernel.js` 保持单 chunk 保障 bootstrap 回退安全；同时 `theme-optics` 与 `console` 即使在 Blob ESM 回退下也命中同一个 `@apogee/soft-glass` 活模块单例。
  - *二级兜底 — 零网络严格 CSP 子面板直推 `[Planned]`*：若沙箱 Webview 彻底封禁 `127.0.0.1` 的 `connect-src`/`ws:`，daemon 在超时未收到 `/ws` `Hello`（或收到 `Runtime.evaluate` 失败信号）后切换为**直推 CSS 模式**：经既有扁平 CDP 会话使用 `document.adoptedStyleSheets`（`new CSSStyleSheet()`，规避 `style-src 'nonce-...'`）注入样式、响应 `config_updated` 增量更新并注册零残留清理钩子。

### 3.3 回环网关安全契约（`crates/apogee-daemon/src/security.rs`）`[Implemented]`
所有发往 `127.0.0.1:<port>` 的 HTTP/WS 请求强制通过 fail-closed 校验：
1. **仅绑定回环地址**：严格绑定 `127.0.0.1:0`（OS 分配临时端口）。
2. **严格单一 `Host` 头**：要求存在且仅存在一个匹配 `127.0.0.1:<port>`、`localhost:<port>` 或 `[::1]:<port>` 的 `Host` 头（RFC 严格纯数字端口，拒绝重复 `Host`、错误端口与 `+port`）。
3. **跨站与 Origin 防护**：拒绝任何 `Sec-Fetch-Site: cross-site`（含重复头与逗号折叠）；拒绝外部、多源（RFC 6454）、畸形或重复的 `http(s)://` `Origin` 头，同时放行标准 Electron 渲染器来源（`vscode-file://`、`vscode-webview://`、`app://`、`file://`、`null` 与严格回环来源）。
4. **恒定时间 Token 校验与 fail-closed CORS 预检**：拒绝重复 `X-Apogee-Token` 头；Header 严格优先于查询参数 `token`，以 XOR 折叠恒定时间比对每启动 256-bit CSPRNG Token。`/assets/*`、`/fonts` 与 `/fonts/*` 的 `OPTIONS` 预检路由按 Fetch 规范不要求携带 Token，但严格执行同等回环 `Host`、必填单一白名单 `Origin`、`Sec-Fetch-Site` 与仅允许 `GET`/`OPTIONS` 的 `Access-Control-Request-Method` fail-closed 校验（合法返回 `204 No Content` 附带反射 `Access-Control-Allow-Origin`、`Access-Control-Allow-Methods: GET, OPTIONS`、`Access-Control-Allow-Headers: X-Apogee-Token` 与 `Vary: Origin`，任意违规返回 `403`）。
5. **流式媒体与路径规范化（`media.rs`）**：`/media/file` 先执行 `canonicalize()` 并拦截凭据/敏感路径（`is_safe_media_path`）；无 `Range` 头时以恒定 64 KiB 分块流式返回完整 `200 OK`（永不截断大图），带单段 `Range` 时返回上限 4 MiB 的 `206 Partial Content`（非法/多段返回 `416`）。

### 3.4 退出零残留生命周期闭环 `[Implemented]`
守护进程追踪每个已挂载目标的 `CdpSession`、可选扁平 `sessionId` 以及 `Page.addScriptToEvaluateOnNewDocument` 返回的 `identifier`。在优雅退出（`Ctrl+C`）时：
1. 停止 CDP 监控协程，不再挂载新目标；
2. 经 `/ws` 广播 `ServerMessage::Shutdown`，所有在线内核立刻取消重连定时器并执行 `__apogeeTeardown()` —— 完整销毁 `SoftGlassEngine` / `GlassPointLightEngine` WebGL2 画布、按 `TreeScope` 挂载的 SVG `<defs>`、`#apogee-region-a-glass`、叶级背板与全部 `data-apogee-owned="1"` 节点，并还原所有内联样式；
3. 并行对全部已挂载目标执行 `Page.removeScriptToEvaluateOnNewDocument`、`Runtime.evaluate(__apogeeTeardown)` 与 `Target.detachFromTarget`（1.5 秒有界超时）；
4. 停止 `apogee-wallpaper` 子进程（退出后 `0 B` 残留）。

### 3.5 RPC、协议与 Schema v4 统一配置（`apogee-protocol`）`[Implemented]`
所有 Rust 结构体均派生 `Serialize`、`Deserialize` 与 `ts_rs::TS`（`cargo test -p apogee-protocol export_bindings` 在重新导出并生成 `index.ts` 前会先清理 `packages/generated-types/src/` 中的陈旧 `.ts` 文件）：
- **客户端 → 守护进程（`ClientMessage`）**：`hello { window_id, kernel_version, surface_role? }`、`get_config`、`patch_config { patch }`、`activity_changed { state }`、`wallpaper_command { command }`、`request_diff { request_id, repo_root, file_path, base_text }`、`sync_fonts { mirror? }`、`ping { seq }`。
- **守护进程 → 客户端（`ServerMessage`）**：`welcome`、`config_updated`、`wallpaper_state`、`adaptive_palette_updated`、`adaptive_palette_cleared`、`telemetry_snapshot`、`diff_result`、`host_focus_changed`、`host_pointer_moved`、`font_sync_status`、`pong`、`error`、`shutdown { reason }`。
- **Schema v4（`CURRENT_SCHEMA_VERSION = 4`）— 统一配色方案、宿主 `/theme` 协同与背景舞台架构**：
  - **统一配色方案（`ThemeConfig.colorScheme`）**：以单一 `ColorSchemeConfig { mode: ColorThemeMode ("preset" | "follow-background" | "follow-host"), preset: ColorThemePreset ("prism" | "aurora" | "cobalt" | "nebula" | "amber" | "mono") }`（默认 `Preset` / `Prism`）彻底替代零散的旧版色板与光效预设；深浅基底 100% 自动跟随 Antigravity 原生设置。新增 `ColorThemeMode::FollowHost`（「跟随宿主主题」），通过 `HostAdapter.readHostThemeTokens()` 实时读取 `html.style` 宿主令牌并自动合成 WCAG AA 语义色、6 色标 `uiGradientStops`、6 色标高亮 `lightStops` 与 `AuroraRipple` 光谱；当 `Stage = none` 或 `mode === 'follow-host'` 时，Apogee 移除 `data-apogee-override-accent="1"`，完全让渡 `--primary` / `--primary-foreground` / `--cta` / `--ring` / `--link` 与选区覆写给宿主原生主题或 `/theme`。
  - **极简柔光玻璃控制（`ApogeeConfig.softGlass`）**：
    - `masterIntensity: f32` —— 指针点光源主强度，钳位在 `0.0..=3.0`（默认 `1.65`，`NaN` 自动规范化为 `1.65`）。
    - `pureWhiteLight: bool`（默认 `false`）—— 可选纯白光源覆写开关，开启后将指针点光源切换为中性柔和白光（`#fffdf7`），同时保持按钮强调色、UI 渐变与 `Aurora Ripple` 舞台继续同步统一配色方案。
  - **统一背景舞台源、媒体可读性护盾、玻璃护盾减免与像素风渲染（`WallpaperConfig`）**：移除冗余的 `wallpaper.enabled` 开关与旧 `wallpaper.opacity`。`WallpaperSource::None` 关闭 Plane-0 舞台并 100% 保留宿主官方 `/theme` 壁纸、首页毛玻璃标题与顶部光晕；`AuroraRipple`（跟随配色方案）、`StaticImage`、`VideoLoop`、`WallpaperEngineBaked` 与 `WallpaperEngineLive` 激活舞台（提供 `is_active()`、`is_media_backed()`、`supports_follow_background()`、`extractable_media_path()`），并仅在舞台激活期通过 `HostAdapter.collectPluginThemeWallpaperTargets()` 干净抑制冲突的 `/theme` 壁纸与装饰光晕。外部媒体舞台提供 `readabilityVeil: f32`（`0.0..=0.85`，默认 `0.0`，5% 步进连续滑块，通过 `effectiveOpacity = 1 - readabilityVeil` 在 `--apogee-zone-b` 底色上无额外 GPU Pass 叠加保护蒙层；`None`/`AuroraRipple` 隐藏该项并恒以 `1.0` 渲染）、`glassVeilRelief: f32`（`0.0..=0.50`，默认 `0.0`，5% 步进相对减免，通过 `effectiveGlassOpacity = 1 - max(0, readabilityVeil - glassVeilRelief)` 仅作用于 Tier-1 柔光玻璃 Pass 0 归一化，裸露阅读背景与 `rawStagePassthrough` 吸顶标题栏继续保持 `effectiveOpacity`）及 `pixelated: bool`（默认 `false`，`image-rendering: pixelated` + `GpuGlassCompositor` `GL_NEAREST` 最近邻采样）。`WallpaperConfig.auroraRipple` 保留 `frameRate`（`"native"` | `"60"` | `"30"`）、强度/速度滑块与交互开关。
  - **扩展 `AdaptivePalette`、WCAG AA 语义状态色、终端与推荐字体能力及清理生命周期**：`PaletteTokenSet` 纳入经 WCAG AA 校验的语义色（`success`、`warning`、`error` `>= 3.2:1`；`link`、`code_foreground` `>= 4.5:1`）及 `ui_gradient_stops`（深/浅各自 6 色标 `#rrggbb`），配套 `AdaptivePalette.is_monochrome`、`DaemonCapabilities.we_workshop_supported`、`DaemonCapabilities.system_terminal_font`（由 `apogee-platform::probe_system_terminal_font()` 只读探测）、`DaemonCapabilities.recommended_fonts`（由 `apogee-platform::probe_recommended_fonts()` 零子进程探测）、`config.json` 可选覆盖项 `TypographyConfig.terminal_font_family`（在 `ApogeeConfig::sanitize()` 中做裁剪与控制字符/长度清洗）、显式按需缺失字体同步协议 `ClientMessage::SyncFonts` / `ServerMessage::FontSyncStatus`，以及 `ServerMessage::AdaptivePaletteCleared`（可取色媒体路径变更或切回 `None`/`AuroraRipple` 时立即清除缓存、广播清零事件并将 `apogee-wallpaper` 停机至 `0 B` 内存）。
- **纯净解析契约（`parse_config_json`）**：配置结构每层标注 `#[serde(default)]`。`parse_config_json()` 直接解析 Schema v4 `config.json`（零历史 v1/v2/v3 迁移分支），自动忽略未知/已移除字段（含旧 `wallpaper.opacity`）、钳位越界或 `NaN` 数值（`readabilityVeil` 钳位至 `0.0..=0.85`、`glassVeilRelief` 钳位至 `0.0..=0.50`）并在字段类型畸形时单字段隔离而不丢失同级 `wallpaper` 配置，并在单一分段畸形时独立保留其余合法配置段（`theme`、`softGlass`、`typography`、`wallpaper`、`mascot`、`i18n`、`telemetry`、`workbench`）。

### 3.6 未来社区主题包安全纵深模板 `[Planned M3/M4 规范]`
未来里程碑若支持用户导入社区主题包或自定义壁纸资源包，解析器与资源加载器必须严格遵循以下安全纵深契约：
1. **清单容量硬上限与未知字段丢弃**：解析 JSON/JSONC 主题清单前实施 **64 KiB**（`65_536` 字节）体积硬上限；反序列化时静默丢弃所有未知字段，严禁将未登记键透传为 CSS 变量或 DOM 属性。
2. **相对路径约束与防符号链接越界**：仅允许主题包根目录内的相对路径；拒绝绝对路径、`..` 路径穿越段与 UNC/设备前缀，并经 `canonicalize()` 校验真实路径绝不通过符号链接或目录联接逃逸出主题包根目录。
3. **零主动执行 SVG 沙箱**：拒绝含 `<!DOCTYPE` / `<!ENTITY`（DTD/XXE/实体扩展）或 `<script>` / `on*=` 事件属性的 SVG 文件；所有合法静态 SVG 素材一律**仅允许**经由隔离的 `<img src="data:image/svg+xml,...">` 渲染（严禁向宿主 DOM 内联注入 `<svg>`）。

---

## 4. `PerfGovernor` 7 态活动状态机与多窗口仲裁 `[Implemented]`

```text
                       ┌───────────┐
                       │  Hidden   │ (document.hidden === true)
                       └─────▲─────┘
                             │ visibilitychange
                       ┌─────┴─────┐
                       │  Blurred  │ (window blur)
                       └─────▲─────┘
                             │ focus / blur
  ┌──────────┐         ┌─────┴─────┐         ┌───────────┐
  │ Scrolling├────────►│  Active   │◄────────┤ Streaming │
  └────▲─────┘         └──▲──▲──┬──┘         └─────▲─────┘
       │ wheel/     ┌─────┘  │  │ 5s 无输入        │ 宿主生成中
       │ scroll     │        │  ▼                  │ 选择器检测
       │      ┌─────┴─────┐  │ ┌───────────┐       │
       │      │  Typing   │  │ │   Idle    │       │
       │      └─────▲─────┘  │ └───────────┘       │
       └────────────┴──keydown─────────────────────┘
```

| 插件层级 | 模块示例 | `Active` | `Typing` | `Scrolling` / `Streaming` | `Idle` | `Blurred` / `Hidden` |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Tier 0（`core`）** | `theme-optics`、`HostAdapter`、`DomEventHub` | 全速 | 全速 | 全速 | 全速 | 最小化 |
| **Tier 1（`workbench`）** | `console`、`host-i18n`、`telemetry-hud`、`effort-slider`、`workbench`、`omni-viewer`、`chat-mode` | 全速 | 全速 | 节流非关键读取（`i18n` 物理跳过正文） | 全速 | 暂停定时器 |
| **Tier 2（`ambient`）** | `wallpaper`（全部 Stage 源）、`mascot` | 按帧率上限 | 正常 | **强制停帧（`0 FPS`）*** | 可选低帧率 / 休眠提示 | **强制停帧（`0 FPS`）*** |

*\*`PerfGovernor` 支持按需在 `scrolling`/`streaming`/`blurred`/`hidden` 期间将 Tier-2 环境层硬停帧至 `0 FPS`：`WallpaperConfig.pauseOnStreaming` / `pauseOnBlur` 默认均为 `false` 以保持持续流畅的动态极光观感（可在控制台按需开启节能停帧），`MascotConfig.pauseOnStreaming` 默认为 `true`。Plane-3 `GlassPointLightEngine` 在 `blurred`（窗口未聚焦）时保持开启以支持未遮挡区域悬停点亮（由 `@apogee/kernel` 双源 `HostPointerHub` 与 `apogee-daemon` 只读 OS `HostPointerTracker` 指针流共同驱动，彻底消除 `-webkit-app-region: drag` 拖动标题栏、Swarm 跨源 `<iframe>` 与内置浏览器 `WebContentsView` 盲区），仅在 `hidden` 或 `theme.motion === 'off'` 时硬挂起，并在光标阻尼收敛或指针离开窗口时自动取消 `requestAnimationFrame` 进入 `0 FPS` 休眠。*

- **多窗口聚合仲裁（`WindowActivityAggregator`）`[Implemented]`**：`apogee-daemon` 按已连接主窗口的 `window_id` 维护独立 `ActivityState`，仅当**所有**活跃主窗口均请求暂停时才向全局 `apogee-wallpaper` 发送 `Pause`，绝不因副窗口失焦冻结前台活跃窗口。

---

## 5. 全窗 Stage、柔光玻璃四平面架构与自适应 OKLCH `[已落地；WE 规划于 M2]`

Apogee 以 **柔光玻璃（`@apogee/soft-glass`）** 架构彻底替代历史 CSS 磨砂玻璃方案，构建**四个严格解耦的光学平面**。

### 5.1 共享工作区包（`packages/soft-glass` / `@apogee/soft-glass`）`[Implemented]`
- **核心模块**：`types.ts`、`color-themes.ts`（统一 6 主题 SSOT、`resolveColorTheme()` 与 `buildUnifiedPointLightPatch()`）、`optical-transport.ts`（倒角变锥角清晰度与 Beer-Lambert 光程吸收的 1:1 解析参考数学）、`sdf-maps.ts`、`svg-glass-filter.ts`、`point-light.ts`、`gpu-glass-compositor.ts`（Tier-1 统一 WebGL2 Dual-Kawase + 融合解析式 Soft Glass 与 3D 点光源合成器）、`smooth-height.ts`、`index.ts`（刻意不移植 Plane-0 舞台渲染器，保持零 `@webgpu/types` 依赖，Plane 0 始终由 `packages/plugins/wallpaper` 独占）。
- **锁定默认光学参数**：完整保留全部 **37 项 `SOFT_GLASS_BASE_OPTICS` 参数** 以及形状无关的 **`prism-sectoral`** 点光源物理默认值（**零额外 UI 旋钮**）；仅在内部按各原生宿主组件适配几何尺寸/圆角/超椭圆/形态，对外仅暴露 `softGlass.masterIntensity`（`0.0..=3.0`，默认 `1.65`）与 `softGlass.pureWhiteLight` 两项控制（点光源色标自动继承统一 `theme.colorScheme`）。
- **多插件单例共享**：导出按 `Document` 引用计数的 `getSharedSoftGlassEngine(doc)` / `releaseSharedSoftGlassEngine(doc)`，使 `theme-optics` 与 `console` 在零跨插件引用的前提下共享唯一 `SoftGlassEngine` 与唯一 `GlassPointLightEngine` WebGL2 覆层，并在最后一个持有插件释放时彻底销毁。
- **边界与生命周期纪律**：所有注入的 `<svg>` 定义容器与点光源 `<canvas>` 均标注 `data-apogee-owned="1"`，全部 SVG 滤镜节点通过 `document.createElementNS` 构造，导出 `clearSoftGlassModuleCaches()` 保障 Vitest 测试隔离，并在无 WebGL2 的 `happy-dom`/无头环境下优雅降级。

### 5.2 四平面光学层叠拓扑

1. **Plane 0 — 全窗背景舞台（`#apogee-bg-stage`）`[Implemented; WE 规划于 M2]`**：
   - 由 `packages/plugins/wallpaper` 独占管理（`position: fixed; inset: 0; pointer-events: none; contain: strict; isolation: isolate; transform: translateZ(0)`）。
   - 承载 5 类 Stage 源之一：`StaticImage`、`VideoLoop`（`<video>` 硬件解码）、`WallpaperEngine`（烘焙/实时，M2）、或统一的净室 **`AuroraRipple`** 单上下文 WebGL2 多遍舞台（全 3 遍全屏绘制共用 1 个空 VAO、0 VBO —— Pass 1：线性光 + 3 通道 TPDF 抗断层的 Quintic 旋转 fBm 涌动底部主极光（`0.245` 基准高度、随高度递减三段色阶与底部不规则 `+20%` 起伏高光焦散条带）与可选开启（`edgeAurora`，默认关闭）的 Region A 左侧栏及 30% 紧凑顶栏极光带，支持多速横向光谱流动与同步点击折射波纹；Pass 2：仅在底部主极光涌动浪峰过渡带显形的单次采样共形透视拉丝半色调点阵 `HALFTONE_DOT_FS`（单格周期向上蒸腾漂移、`sqrt(auroraAlpha)` 零孤点约束与 Nyquist 防摩尔纹衰减）；Pass 3：基于 CFL 稳定 2D 阻尼波动方程的 HiDPI 等宽字符矩阵图集，与底部 fBm 及可开关顶/左极光共享解析受光耦合并在无变化帧上实现零 CPU / 零上传 `cellData` 脏跳过，提供共形透视 2D Canvas 回退），支持独立 `AuroraFrameRate` 档位（默认 `native` 原生满刷 / `60` / `30` FPS，聚焦静止期不降频，`100%` 动画速度按内部 `1.3×` 基准校准）、`MotionTier`（`reduced`/`off` 静态帧）与 `PerfGovernor` `0 FPS` 硬停帧。
2. **Plane 1 与 Tier-1 统一 WebGL2 柔光玻璃合成器（`#apogee-gpu-glass-canvas`，`z-index: -1`）`[Implemented]`**：
   - 将所有**仅背靠 Plane 0**（背后无 live DOM）的柔光玻璃表面（**Region A** 左上角 `l-panel` / 收起顶栏 `rect` 含有符号 `armWidthPx`、**新建对话上下文胶囊**、`autoscroll-viewport` 垂直流内的**内联对话卡片** —— **用户消息/已继续处理/回退气泡**、**已更改文件卡片**、**产物/计划卡片**、**步骤清单卡片**与**对话内联代码块/Mermaid 图表** —— 精选**自动化（`/sidecars`）与插件（`/customizations*`）页面控件与主推卡片**（`page-card`、`page-control`，在 `HostAdapter` 中按外层 DOM 祖先优先排序确保严格反嵌套，并彻底排除无界 `[data-testid="customization-card"]` 列表、实色主按钮、对话框与 `.settings-modal-container`），以及经认证跨进程 `postMessage` 桥接的 **Swarm 概览卡片** 与 **Swarm 蜂巢 5–19 枚六边形细胞**）从冗余的逐表面 Chromium `backdrop-filter: url(#...)` SVG 回读迁入单一 WebGL2 合成器，严格锚定于 `#apogee-bg-stage`（`z-index: -2`）之后、`#root`（`z-index: 0+`）之前：
     - **零拷贝 Plane-0 采集与共享 5 级 Dual-Kawase 模糊金字塔**：`wallpaper` 标注 `data-apogee-stage-kind` / `data-apogee-stage-opacity`（媒体源为 `1 - readabilityVeil`，`AuroraRipple` 恒为 `1`）/ `data-apogee-stage-glass-opacity`（媒体源为 `1 - max(0, readabilityVeil - glassVeilRelief)`，`AuroraRipple` 恒为 `1`）/ `data-apogee-stage-pixelated`，为媒体设置 `crossOrigin = 'anonymous'`、为 `AuroraRipple` 启用 `preserveDrawingBuffer: true` 并广播 `apogee:stage-frame`（极光绘制、静态图加载、视频 `requestVideoFrameCallback` 或护盾/减免/像素开关变更时触发）。`GpuGlassCompositor` 全程 GPU-to-GPU 上传（`texImage2D`，零 CPU `getImageData`），按 `pixelated` 切换 `GL_NEAREST` / `GL_LINEAR` 采样并按精确 `object-fit: cover` UV 与单调 `glassOpacity`（`>= opacity`）叠加于 `--apogee-zone-b` 生成 `L0`（同时保持 `rawStagePassthrough` 吸顶直通严格对齐 `opacity`），随后**每 Stage 帧仅计算一次**共享 5 级 Dual-Kawase 金字塔（`L1` $\sigma\approx 6.5$、`L2` $\sigma\approx 15$、`L3` $\sigma\approx 32$、`L4` $\sigma\approx 140$ `linearRGB`），动态舞台 `< 0.15 ms`，**静态壁纸/停帧态 `0.00 ms`**。
     - **单遍融合解析式柔光玻璃 + 3D 点光源着色器、光学棱边浸润、合成器零果冻内流 GPU 拷贝、`rawStagePassthrough` 直通与 `O(1)` 滚动组**：在单次片元着色器中完整复现全部 37 项锁定 `SOFT_GLASS_BASE_OPTICS` 参数 —— 全形态解析 SDF（支持有符号 `armWidthPx` 的 `l-panel`、`rect`、`hexagon`、`hollow-rect` 与 `uOpenEdges`）、4× RGSS 边缘抗锯齿、逐像素连续 Snell 倒角折射与 3 通道 RGB 色散并搭配**倒角变锥角粗糙度金字塔采样**（外缘斜边由 `L1` $\sigma \approx 6.5$ 平滑过渡至 `0.72 × bevelWidth` 处 `L2` $\sigma \approx 15$ 柔光腹心）、宽幅 `linearRGB` 乘法透射率、**Beer-Lambert 物理光程吸收**（`exp(-sigma * depth)` + 标定内部散射，按倒角厚度剖面作用于有色玻璃染色、Swarm 语义底晕与棱边次表面散射）、掠射边缘焦散透镜、定向高光丝带、可选 **光学棱边浸润（`edgeAccent`）**（沿顺时针周长将进度/状态直接注入 RGSS4 玻璃高光倒角 + Beer-Lambert 内向次表面散射 + 推进端羽化微光头 + 极轻内部语义底晕 + 外扩选中微光，深浅色自适应且零双描边冲突）、融合 Plane-3 3D 指针点光源（`gl.ONE, gl.ONE_MINUS_SRC_ALPHA` 预乘硬件叠加与 6px 外扩微光）以及面向视口固定表面的单调线性顶/底解析式渐隐（`uEdgeFade`）。同时提供 **`rawStagePassthrough: true`**（原生 DPR 直采 `uSourceTex` 的零模糊 Plane-0 直通路径：`0px` 外扩、`alpha = 1.0`、精确对齐 `object-fit: cover` / `readabilityVeil` / `pixelated` 与浏览器挖孔，在非信任子面板钳位时自动剥离，并按 `(stageRenderGen, viewport, rect, opacity, holes)` 缓存使光标移动期执行 `0` 次重绘与拷贝），并在 `upsertSurface`/`replaceOwnerSurfaces` 内置**结构化等值差分（`sameGpuSurfaceDescriptor`，`<= 0.05px` 容差）**，使未发生几何变更的重扫保持 `0.00ms` WebGL2/D3D11 开销。对话流内联滚动卡片（`user-bubble`、`changed-files-card`、`artifact-card`、`step-plan`、`code-block`）共享 `O(1)` `scrollGroupId`（`setGpuScrollGroupState`），并在各自宿主内挂载一张**无 `backdrop-filter`** 的内流 `<canvas data-apogee-gpu-glass-plate="1">`（`inset: -6px; z-index: -1`；Pass 1 通过 `uDrawOffset` 将 `±240px` 预渲染区内的可见卡片以真实世界坐标单批次 2D Shelf Atlas 打包绘制并一次性 `drawImage` 拷贝，约 `~0.025ms`，随后 Pass 2 清屏照常绘制视口固定的 Region A 与 Swarm 表面）。每个 `ManagedGpuCard`（含 `user-bubble`、`composer-context-bar` 与托管 Swarm 概览卡片）及每条代码审查吸顶文件标题（`managedReviewStickyCanvases`）均直接订阅按 `Document` 共享的 `ResizeObserver` 批处理枢纽（`@apogee/soft-glass` 再导出的 `observePostSmoothHeightResize` + 单一合并 `registerPostResizeBatchHook`），在全部 3 档 `MotionTier`（`precision`、`reduced`、`off`）下实现绘制前 `0` 帧滞后画布缩放/重拷贝与下方偏移兄弟 `top` 同步（在 `replaceGpuOwnerSurfaces(..., immediate)` 前以 `deferBlitOnly: true` 合并滚动组与几何更新为单次渲染）。`applyComposerAdaptation` 在 `deviceProjectBarVisible` 为真时同步监听 `outer`、`card`、`deviceProjectWrapper` 与 `deviceProjectBar`（且在存在 `composer-context-bar` GPU 卡片时联动 Tier-2 `composer` `SmoothHeight` 回调），`bindOverflowUnlockObservers` 亦同步纳管 `managedGpuCards`。当 `scrollGroupId` 内全部卡片均位于 `±240px` 预渲染区/视口之外（如纯文本对话区滚动）时，`setScrollGroupState` 直接以 `O(1)` 隐藏离屏拷贝画布并完全跳过 WebGL2 绘制（`0` 次绘制、`0` 次清屏、`0` 次 `rAF` 唤醒）；仅内流拷贝卡片可见时由 `theme-optics` 传入 `{ deferBlitOnly: true }` 将滚动、极光与光标合并至同帧单次 `rAF` 渲染。由于内流 `<canvas>` 与卡片文字同属 Chromium 同一条合成器滚动层且不含 `backdrop-filter`，且 `theme-optics` 在 Tier-1 GPU 视口下恢复原生 `isolation: isolate`（`data-apogee-conv-gpu-isolated="1"` 与 `[data-apogee-conv-fade-vp='top'|'bottom'|'both']`，Tier-2 回退路径仍维持 `isolation: auto`）并即时释放 Antigravity 残留在块级 `<li>` 上的 `fade-in` `fill-mode: both` 透明合成层（`[data-apogee-conv-vp='1'] li[style*='fade-in'] { animation-fill-mode: backwards !important; }`，零视觉差异），玻璃边框、高光、6px 外扩微光、Markdown 标题/段落/列表与 **100% 硬件合成器原生 CSS `mask-image`**（中段滚动 `0` 回流、`0` 样式写入）实现 **`0.000px` 零果冻焊死同步**（自动对超大卡片分块拷贝至 `4096px` 上限，并在 `webglcontextlost` 时无缝回退 Tier-2 SVG）。
     - **认证跨进程 Swarm 几何桥接（`plugin://` ↔ 主窗）**：主窗严格核验 `ev.source` 匹配已跟踪的 `SubPanelIframeTarget.iframe.contentWindow`，将所有来报矩形（含经净化的 `edgeAccent` 光学棱边描述）钳位在 iframe 实时边界与 Swarm 吸顶头部 `clipTopPx` / `.hv-view` 视口交集内（Swarm 滚动时同步直发且主窗收到即刻同步绘制以消除多余 `rAF` 延迟，分栏拖拽时即时重投影本地缓存坐标实现 `0ms` 跟随），切页/隐藏/`pagehide`/卸载时原子清理零残留；Swarm 概览卡片保留本地 `SmoothHeight`（同步锁步上报），蜂巢升级为与柔光玻璃同比例的饱满圆角六边形（`cornerRadius = clamp(10, 20, R * 0.19)`）并在 WebGL2 着色器内原生渲染 **光学棱边浸润** 进度/状态/选中微光（GPU 托管态下清空本地 `z=1` SVG 叠加层彻底消除双描边冲突，保留 `z=2` `.hv-svg` + `z=3` `.hv-bees`、Swarm 进程内 **`0` SVG `<filter>` 与 `0` 本地 WebGL2 上下文**，无 WebGL2 时无缝回退至几何同心柔化 SVG 方案）。
   - **Region A 外缘开放裁切与 Region B 贴边几何**：Region A 通过 `openEdges` 抑制贴窗外缘光学并支持低至 `-innerCornerRadius` 的有符号 `armWidthPx` 连续收起；Region B 经 `--card-gap: 0px` 紧贴右/底边并移除原生外边框，透底化 Region A 结构色块。
3. **Plane 2 — Tier-2 紧边界连续 `'displacement'` SVG `backdrop-filter` 表面（仅遮盖真实 DOM 的浮层）`[Implemented]`**：
   - 严格收敛于背后确实存在滚动/动态 DOM 内容的浮层表面（令主窗口常驻 Tier-2 数量恒定为 **`1`** —— 仅 Prompt 输入框 —— 为 180Hz 渲染保留 `3×+` GPU 余量），继续通过结构约束与跨 Tier-1（`data-apogee-gpu-glass-host="1"`）/ Tier-2（`leaf-plate`）统一外层优先反嵌套守卫双重阻断嵌套。默认启用紧边界（`[0, 0, ceilW, ceilH]`）360° 连续 **`refractionMode: 'displacement'`** 折射引擎（3 通道真 RGB 色散 `feDisplacementMap` + 2 图元 360° 连续 Branch B 边缘透镜 `feDisplacementMap`，固定 **`4`** 遍模糊且 `0` 八分象限 `feOffset`：微小控件单图 `allowParametric: false` 静态仅 **`36` 图元**、`rect-1d-x` 参数化 **`52` 图元**、9-Slice `rect-2d` 经二部图二染色不相交掩膜合并后仅 **`74` 图元** —— 非相邻圆角/直边各自单次 `feMerge` 再由唯一 `feComposite(arithmetic, k2=1, k3=1)` 拼接，保持分数 DPR 严格零接缝，相较旧版 `104–327` 图元 / `6–8` 遍模糊大幅压缩；显式 `refractionMode: 'gpu'` 仍作为可选分支保留）。全部 Tier-2 表面均采用叶级背板（`z-index: -2`）+ `local-underlay` 点光源（`z-index: -1`）：
     - **扁平化单层 Prompt 输入框、最大化侧栏悬浮输入框、排队消息 / 输入区托盘卡片与输入区接管/已终止横幅**：因 Antigravity 的 `autoscroll-viewport` 与最大化代码审查/侧边面板向下延伸至输入框背后，保留在 Tier-2 SVG 以确保滚动消息/Diff 在输入框背后呈现真实折射模糊（`52–74` 图元 9-Slice 参数化 + `SmoothHeight` 零 PNG 编码）；隐藏原生 `holiday-frost-overlay` 与 `holiday-frost-dismiss-button` 关闭按钮、适配 `holiday-snow-overlay` 位置偏移 —— 且三者（`holiday-snow-overlay` / `holiday-frost-dismiss-button` / `holiday-frost-overlay`）均在 `HostAdapter.collectImmediateStageFastTargets()` 与 `theme-optics` 的 `applyImmediateFastTargets()` 中于首次绘制前同步预打标（即使 `isAuxSplitTransitioning()` 正在延迟 `schedulePrimarySync()` 亦立即生效），彻底消除侧栏收起恢复重挂覆层期间 5px 积雪悬空缝隙 —— 新建对话设备/项目胶囊在 GPU 活跃时自动走 **Tier-1 GPU 玻璃**（零 DOM 重挂）。**排队消息与输入区托盘卡片**（`composer-tray-card` 角色，覆盖 `[data-testid="queued-messages-card"]`、`[data-testid="input-box-notification-card"]`、`[data-testid="dictation-native-audio-prompt"]` 以及位于 `.surface-composer` 上方的 `AgentInputCard`/`AgentInputBanner` 兄弟卡片）采用严格非嵌套 Tier-2 `leaf-plate` 柔光玻璃，显式设置 `disableSmoothHeight: true` 以保留宿主原生 `grid-template-rows` 折展动效、在 `theme.css` 中以 `animation: none !important` 抑制 Backdrop Root，并在宿主自身可滚动时通过 `.text-foreground` `scrollBodyElement` 保留内层滚动。最大化侧栏悬浮输入框（`[data-testid="aux-pane-floating-composer"]`，覆盖收起态 `.agy-floating-composer-pill` 与展开态 `.agy-floating-composer-expanded`）将统一 `leaf-plate` 挂载至外层 `.surface-composer` 壳体（`data-apogee-floating-composer="1"`、`disableSmoothHeight: true` 避让宿主原生 WAAPI 宽高形变），通过 `data-apogee-glass-inner-clear="1"` 透底 `.surface-composer-card`、通过 `data-apogee-floating-shelf="1"` 在状态条 `[data-open="true"]` 时呈现 `1px` 内部分隔细线、通过 `data-apogee-floating-presence="1"` 中和 `.agy-floating-composer-presence` 显隐 Backdrop Root（锁外层 `opacity: 1`，显式声明 `transform` 与 `0s` 显形 `visibility` 双项过渡并向叶背板子元素转发渐隐，确保第 0 帧即同步挂上柔光玻璃零原始材质闪现），配套 `leaf-plate` 临时内联 `position: relative` 清除自愈守卫并允许 `/`、`@` 补全浮层非嵌套共存。最大化辅助侧栏（`[data-testid="aux-pane-split"][data-split-three-layer-slide="true"]`）通过透底 `[data-split-sized] > .browser-hole-ancestor` 完整保留 Plane 0 舞台可见性，同时对被覆盖的主对话面板 `[data-split-fill-edge]` 在 `maximizing`/`restoring` 期间运行与原生 `500ms cubic-bezier(0.16, 1, 0.3, 1)` 严格同频的**无 Backdrop Root `overflow: clip` + 冻结内层子容器（`data-apogee-split-clipping="x"|"y"` + `data-apogee-split-clip-inner="1"`）WAAPI `width`/`height` 擦除**（彻底避免 `clip-path` 触发 Chromium Backdrop Root 导致 Prompt 输入框与 `.agy-scroll-bottom` 动效期间失去模糊变纯透明，同时冻结内层尺寸零重排并屏蔽自身裁切引发的 `ResizeObserver` 误触发）；`syncAuxSplitOverlayPanes()` 在 WAAPI `finish` 后于 `activeSplitClipAnims` 中保留已落地的 `completed: true` 记录直至宿主移除 `data-split-transition`（辅以 `fromPx >= fullSizePx - 1` 纵深守卫），彻底杜绝 WAAPI 结束与 React 清除 `data-split-transition="restoring"` 之间因误算 `fromPx = 0` 触发的收尾闪烁；并在落地后以 `data-apogee-split-overlaid="1"`（`opacity: 0; pointer-events: none` 非继承 O(1) 合成层开关，避免 Blink 继承属性 `visibility` 触发万级对话节点重排卡顿，保留滚动位置与已挂柔光玻璃实现零闪烁无重建恢复，且跳过隐藏态共享画布 GPU 玻璃绘制）隔绝底层对话穿透；代码审查虚拟化吸顶文件标题栏（`[data-side-panel-body] .bg-background.sticky`）在流内保持 100% 透底，仅对顶部唯一吸顶项通过纯 CSS `@container scroll-state(stuck: top)` 显示预拷贝至固定吸顶视口坐标的 `rawStagePassthrough` `<canvas data-apogee-review-sticky-canvas="1">`（位于隔离吸顶标题 `z-index: -1`，滚动期 `0` 重绘），无缝延续精确背景壁纸/视频/极光并 100% 遮挡下方 Diff 代码（无 WebGL2 环境下自动回退 `color-mix` 纯色衬底，零传统 CSS `backdrop-filter: blur(...)`）。输入区接管与已终止子智能体横幅（`.agy-takeover-frame > .agy-takeover-card`、`[data-testid="archived-chat-banner"]`）同样将 `leaf-plate` 挂载在外框并透底内层卡片，保留原生 `overflow-y: auto` 滚动与 `SmoothHeight`。
     - **Overview 面板（`single` vs `cards` 互斥）**、**Model Picker + DOM 子菜单 / 权限选择器 / Context Viewer / Base UI 下拉菜单（`[data-select-popup]`）/ 输入框 `/` 与 `@` 补全浮层（`[role="listbox"][data-mention-menu]` 叶级背板 + `[role="listbox"][data-chat-mention-menu]` 保滚动 `direct` 模式，严格排除悬停卡片内无 `role="listbox"` 的 `[data-mention-menu]`）/ 悬停卡片与运行中子智能体/任务弹出层（`[data-hover-card-popup]`，通过 `data-apogee-glass-scroll-body="1"` 保留内层有界滚动）/ 评论输入与评论线程弹出层（覆盖图片框选、图片标记、Markdown/产物/Webview 内联与气泡浮层、PDF 批注及代码审查/文件/日志评论行的 `[data-testid="comment-box"]` 与 `[data-testid="comment-card"]` —— 采用 `leaf-plate` + `disableSmoothHeight: true`、浮动输入区半透明凹槽 `data-apogee-comment-editor="1"`、`[data-testid="commentable-content"]` 的 Backdrop Root 解锁 `data-apogee-comment-container="1"`、作用域化 Floating UI `style` 监听以及保留 Floating UI `transform` 的浮动入场渐显）**、**浮动模态对话框、整窗单层设置窗与快捷面板（`.agy-dialog`、居中圆角 `.agy-dialog.settings-modal-container:not([class*="rounded-none"])`、打开文件/搜索对话 FastPick `[data-testid="fastpick"]` / `.agy-fastpick` 及 `.quick-input-widget`，排除贴边全屏 `rounded-none` 壳体及一切嵌套于 `.settings-modal-container` 内的子对话框/卡片，中和居中包装器与外层壳体 Backdrop Root（`data-apogee-modal-wrapper="1"`、`data-apogee-dialog-shell="1"`），并统一接管压暗遮罩层发现与进退场过渡（`data-apogee-dialog-backdrop="ancestor"|"sibling"`，识别 `[data-testid="modal-backdrop"]` 与 presentation `[data-modal-shell]` 遮罩，跨 Base UI/Radix 焦点守卫与中间居中容器覆盖 `fixed`/`absolute` 遮罩及 CSS Color 4 透明度/渐变/滤镜 —— 祖先遮罩锁定 `opacity: 1` 并通过零 `@keyframes` `background-color` 实现无 Backdrop Root 进退场淡变、兄弟遮罩统一清除宿主 `forwards` 入场关键帧并以纯 `@apogee/motion` `opacity` 过渡驱动 `150ms` 入场与 Frame 0 `[data-ending-style]`/`exiting` `165ms` 退场（`reduced` `120ms`，规避 Blink `forwards` 关键帧阻断退场过渡并通过 `--apogee-dialog-backdrop-opacity` 保留实色半透遮罩目标不透明度），并在兄弟遮罩先于活体对话框同步卸载时派生置于对话框下方的纯遮罩退场残影），外层 `[role="dialog"]` 遮挡排除与 `[data-closed]`/`[data-ending-style]` 感知、零 `@keyframes` 纯 `transform` 弹簧入场与非对称 `@apogee/motion` `exit-panel` 退场（`165ms` / `reduced` `120ms` / `off` 与 `[data-instant]` `0ms`，同时覆盖原生 Base UI `[data-ending-style]` 退场与 React 同步卸载时的保留滚动/表单值且净化 ID 的自有退场残影 `dialog-exit-ghost.ts`）、常规对话框与 FastPick 启用 `SmoothHeight` 而设置窗禁用 `disableSmoothHeight: true`，并为设置窗内层主体配备同心 `clip-path` 可读性薄纱 `data-apogee-settings-body="1"`、平铺半透明左侧栏 `data-apogee-settings-sidebar="1"` + `1px` 分隔线、防穿帮 `position: static` 搜索条 `data-apogee-settings-sidebar-sticky="1"` 以及 Portal 首帧 `[data-slot="toggle-group"]` 快路径预打标）**、**Shadow DOM Apogee 控制台（`.ap-rail`，按 `TreeScope` 挂载 `<defs>`，启用紧边界 9-Slice 参数化 `'displacement'` 与二部图掩膜合并 —— `74` 图元且全部 `feImage` 源像素总量仅 `~13K`，较整幅抽屉位图 `1.59M` 锐减 `119×`，根治 Chromium Viz 每帧重传大 `feImage` 位图开销，实现 180Hz 稳锁与窗口拉高零 PNG 重编码）** 以及 **Swarm 浮层卡片（`.hv-card`、`.gif-modal-card`、`.toast`）**：保持在 Tier-2 紧边界连续 `'displacement'` SVG，配套 `@apogee/motion` 无 Backdrop Root 零闪烁弹簧动效。
     - **页面滚动视口、吸顶头部直通与 Spotlight 装饰层（`自动化`与`插件`页面）**：`HostAdapter.collectPageScrollViewports()`、`collectSpotlightChrome()` 与 `collectImmediateStageFastTargets()` 在首帧绘制前零回流预打标自动化页（`/sidecars`、`new-sidecar-modal`）及插件页（`/customizations*`、`plugin-detail`）的 `.bg-background` 透底根容器、吸顶 `.bg-background` 头部（`data-apogee-page-sticky="1"`）及 Spotlight 主推卡子层（`data-apogee-spotlight-stage` / `backdrop` / `tile`）。`theme-optics/src/page-scroll-viewports.ts` 为页面滚动容器绑定 `O(1)` Tier-1 GPU 滚动组（`page-vp-N`）、被动滚动监听与 `ResizeObserver`，在 `scrollTop > 0.5` 时切换 `data-apogee-page-sticky-stuck="1"`，经 `collectAllTrackedStickyHeaders()` 与代码审查吸顶标题共享 `rawStagePassthrough` 直通画布调谐器避免互相驱逐，将下方滚动的 `page-card` 严格裁切于 `Math.max(scroller.top, stickyHeader.bottom)` 之下，并令吸顶顶栏内的 `page-control` 控件保持视口固定绘制在直通画布上方（全程零嵌套柔光玻璃）。
     - **对话内联卡片与精选页面卡片无 WebGL2 回退路径**：当 Tier-1 GPU 玻璃不可用或 `webglcontextlost` 时，用户消息气泡、已更改文件卡片、产物/计划卡片、步骤清单卡片、对话内联代码块/Mermaid 图表（`.md-code-surface`、`.mermaid-wrapper`，严格限定于 `autoscroll-viewport` 内，排除侧栏查看器与嵌套块）以及自动化与插件页精选 `page-card` / `page-control` 宿主（完整保留自动化指令文本框包裹层的 `innerClearElement` 清理）自动无缝回退至 Tier-2 紧边界 `'displacement'` SVG（`isolation: auto` 滚动祖先解锁、`IntersectionObserver` 视口剔除 `rootMargin: '260px 0px'`、`4px` 量化缓存与子元素 28px 顶/底渐隐转发）；`HostAdapter.collectCodeBlockChrome()` 为外层代码块头部标注 `data-apogee-code-header="1"`、为被拒绝的嵌套块（如 Markdown 预览或其他玻璃宿主内部）标注平铺半透明 `data-apogee-code-nested="1"`，并为非设置弹窗内的分段切换胶囊标注 `data-apogee-toggle-group="1"`（以 `backdrop-filter: none !important` 在深浅主题下覆盖 Onyx 不透明色槽）；助手正文回复始终保持平铺在 Region B。
     - **查看器铬条透底与 PDF SDK 令牌**：仅在 `:root[data-apogee-active='1'][data-apogee-stage-active='1']` 激活态下（`Stage = none` 与官方 `/theme` 完全保持原生），`HostAdapter.collectViewerChromeTargets()` 与 `collectImmediateStageFastTargets()` 在首帧绘制前同步预打标 `data-apogee-toolbar-clear="1"`（`[data-testid="media-viewport-toolbar"]` `bg-background/95` 与 `[data-testid="agent-browser-cross-window-banner"]` `bg-muted/80` → 透底 + 发丝分隔线 + 深浅色 `aria-pressed` 对比度）、`data-apogee-floating-well="1"`（`[data-testid="media-zoom-controls"]` → 半透明凹槽）及 `data-apogee-sticky-banner="1"`（`[data-testid="file-viewer-reconnecting-banner"]`，自 `review-sticky` 排除 → 半透明吸顶横幅），同时保留 `side-panel-link-drop-indicator`、模态遮罩与水平 `code-gutter` 等预期遮挡层。`theme.css` 同步将 PDF 查看器 SDK 的 `--sdk-background-viewport` / `--sdk-scrollbar-bg` 透底，并将 `--sdk-toolbar-bg` / `--sdk-sidebar-bg` 设为深浅色半透明填充（完整保留 `--sdk-background-primary` / `.pdf-canvas` 页面与弹出层可读性）。
     - **悬浮圆形与胶囊操作按钮（`.agy-scroll-bottom` `↑`/`↓` 与 Swarm `#jump-latest`）**：保留在 Tier-2 SVG 以模糊背后滚动的对话/`#feed` 文本，采用紧凑单图非参数化掩膜（`allowParametric: false`，`36` 图元）、几何比例限幅宽散射（`min(140, max(24, max(W,H)*0.85))`），并在隐藏淡出结束时由 `transitionend`（辅以 `130ms` 有界安全回退）驱动调用 **`SurfaceHandle.setFilterSuspended(true)`** 彻底释放 `backdrop-filter` 与 `<defs>` 引用计数（重新显示前同步恢复、零闪黑），令隐藏态按钮严格归零（`0` `<fe*>`、`0` GPU 模糊）。
     - **Swarm OOPIF Viz 内联修复（`scrollbar-width: none`）**：在透传态 Swarm 跨源 OOPIF 根部移除 Chromium 原生合成滚动条层（`cc::PaintedScrollbarLayer`），保留滚轮/触控板/键盘滚动且卸载零残留，防止 Chromium Viz `SurfaceAggregator` 将 OOPIF 隔离至 `alpha = 0` RenderPass，从根源恢复 `#jump-latest` 与浮层弹窗对 Plane 0 与 `#feed` 文本的完整 Soft Glass 模糊。
     - **柔光玻璃上的高亮强调项**：位于 Region A 内的侧边栏活跃对话行与 `+ New Conversation` 按钮严格保持**平铺半透明强调填充 + 原生内嵌发丝边框**（绝不嵌套柔光玻璃）。
4. **Plane 3 — 下沉原生层叠 WebGL2 `GlassPointLightEngine` `[Implemented]`**：
   - 将指针点光源从全局顶层彻底下沉至**每块玻璃自身的「玻璃之上、文字与上层控件之下」**（Apogee 运行时 `document.body` 上**零**顶层 `z-index: 2147483009/2147483010` 覆层画布；独立 `'overlay'` 模式仅保留给库级调用者惰性启用），从根本上消除光晕压盖原生控件与文字抗锯齿发粗/发虚问题：
     - **Plane 1 根级底层（`pointLightLayer: 'root-underlay'`）**：紧跟 `#apogee-region-a-glass` 之后在 `z-index: -1`（严格位于 `#root` `z-index: 0+` 之前）挂载**单一**全视口 WebGL2 画布（`sg-point-light-root-overlay`，`mix-blend-mode: normal`），执行与 Plane 2 / Console **完全一致的单遍 `uRenderRole == 3` 预乘硬件叠加着色器**（彻底消除 `color-dodge` 在纯黑/亮灰背景下的明暗反转差异、减少 1 个全屏 WebGL2 上下文、零 `backdrop-filter` 失效且彻底隔绝侧栏/标题栏文字与悬浮 Tooltip）。
     - **Plane 2 与 Shadow DOM 局部底层（`pointLightLayer: 'local-underlay'`）**：由**全局唯一 1 个离屏共享 WebGL2 渲染器**（绝不触碰 Chromium 8–16 个 WebGL 上下文上限）以单遍 `uRenderRole == 3` 预乘硬件叠加模式（`mix-blend-mode: normal`，`RGB > 0, A = 0` —— 绝不触发非根层叠上下文内 Blink 的 `kIsolateCompositedDescendants` 隐式 Backdrop Root 破坏 `backdrop-filter`）同步 GPU-to-GPU 拷贝至仅处于光标半径内的 1–3 块面板的兄弟 `<canvas class="sg-point-light-local">`（`z-index: -1`，离场即 `display: none` 零合成器开销）；所有上层控件（`↓` 滚动到底部按钮、Tooltip、菜单、模态框）自动通过 Chromium 原生 DOM 层叠顺序实现像素级精确遮挡。
   - 默认运行锁定物理参数的 **`prism-sectoral`** 物理核，由 `softGlass.masterIntensity`（`0.0..=3.0`，默认 `1.65`）、`softGlass.pureWhiteLight`（纯白柔和光源覆写开关）以及当前统一 `theme.colorScheme` 的 6 色标扇区光谱（内置主题或媒体自适应 `AdaptivePalette.lightStops`，`< 1 ms` 重建 `256×16` 扇区 LUT）共同驱动。
   - **全形态解析 GLSL SDF、统一局部 `(dn, dt)` 3D 准直、内部 TIR 导光与 4× RGSS 外扩微光**：在 WebGL2 片元着色器中逐像素解析计算 `rect`（`uShapeKind == 3`）、`hollow-rect`（`uShapeKind == 1`）、`l-panel`（`uShapeKind == 2`，支持开放背边有符号 `armW` 低至 `-innerFilletSpan`）与圆角正六边形 **`hexagon`**（`uShapeKind == 4`，`flat-top` / `pointy-top`）的精确 SDF、外法线与 `uOpenEdges`；在 `root-underlay` 与 `local-underlay` 两条管线中对**全部形态**（`l-panel`、`hollow-rect`、`openEdges`、`rect`、`hexagon`）统一绑定 `uCollimation`，并以形状与尺寸无关的局部 `(dn, dt)` 3D 抬升准直模型（`colLever = uCollimation * uLightZ * 0.85`）彻底取代依赖卡片尺寸的中心向量，搭配各向异性 3D 越边峰桥接（`sigN`/`sigT`）、`uLightInside` 门控的近缘玻璃内部全反射导光、局部对边偶极反射 `rimOpp` 与抑制迎光面自暗化的统一 `orthBell`（`1 - smoothstep(0, 12, dn)`），实现跨平面严格光学对称、零对边串光、零缩放跳变与零 45° 内角割迹跳点；并在轮廓 $\pm 3\text{px}$ 窄带启用 4× RGSS 解析超采样、`peakD = 0.85` / `fwidth` 抗锯齿与 `6px` 纯色外扩微光（`uQuadPad = 6`），在 `dpr = 1.0` 下彻底消除圆角光照锯齿。
   - **OS + DOM 双源统一指针追踪、跨分割线子面板桥接与 `0 FPS` 静止休眠**：在 `primary` 与 `sub-panel` 两侧均由 `@apogee/kernel` 的 `HostPointerHub` 统一驱动（`setExternalPointerControlled(true)`，零重复 DOM 监听、彻底移除旧 `window.blur` 熄灭）。主工作台侧在 `0ms` 捕获阶段 DOM `pointermove` 与 `apogee-daemon` 只读 OS 窗口指针流（`HostPointerTracker` -> `watch` 合并通道 -> `ServerMessage::HostPointerMoved`，无主窗 `0 Hz` 休眠、静默 `30 Hz`、活跃位移 `120 Hz` 差量推送；Windows Win32 FFI 已落地，macOS/Linux 原生探针缺口见 [CROSS_PLATFORM.zh-CN.md](./CROSS_PLATFORM.zh-CN.md)）之间无缝仲裁，并由 `theme-optics` 将坐标投影到缓存的可见本地 `plugin://` / `vscode-webview://` / `webview://` iframe 视口内（`520px` 邻域内向精确 `targetOrigin` 发送 `apogee:subpanel-pointer`）；子面板侧由 `installSubPanelPointerBridgeListener` 严格校验 `ev.source === window.parent` 后写入 `HostPointerHub.setBridgedPointer()`（保留局部 DOM 优先权，同时允许跨分割线负 `x` 坐标，使光标靠近主窗口右分割线时无缝照亮 Swarm 左缘卡片与蜂巢）。自动屏蔽进入 `-webkit-app-region: drag` 标题栏、Swarm 跨源 `<iframe>` 与内置浏览器 `WebContentsView` 时的虚假 `pointerleave`/`mouseout`，支持窗口未聚焦悬停点亮，并通过指数阻尼（`damping: 18`）在光标趋稳、移出窗口或 `hidden`/`motion: off` 挂起时自动取消 `requestAnimationFrame`（`0 FPS`）。

#### 参数化不变瓦片动态缩放管线与可复用 `SmoothHeight` 高度过渡原语 `[Implemented]`
为在持续拖拽分栏、侧边栏滑动、窗口缩放及容器高度变化期间维持原生 180Hz 流畅度，同时**零视觉妥协**（缩放每一帧均完整运行 100% 全量柔光玻璃 SVG `<filter>`，零代理层、运动期零 `toDataURL` 编码）：
- **参数化尺寸无关瓦片全量柔光玻璃 SVG `<filter>`（`SdfMapCache` + `SvgGlassFilterEngine`）**：彻底抛弃缩放期降级代理与逐尺寸重编码 PNG SDF 贴图（`canvas.toDataURL`），改由 `SdfMapCache` 按圆角曲率/光学参数/分桶而非 `(width, height)` 构建**尺寸无关的参数化瓦片包**（`getParametricRimMaskPack`、`getParametricSpecularMaskPack`、`getParametricDisplacementPack`、`getParametricRimLensingDispPack`，并保留显式 `refractionMode: 'gpu'` 所需的 `getParametricGpuRefractionPack` 与 `getParametricRimLensingPack`，配套 `computeParametricMaskCap`、`computeParametricWedgeBucket` 与 `resolveParametricLayoutMode`）：
  - **5 种参数化布局模式**：`rect-2d`（8 瓦片圆角盖帽 + `2px` 直边带 + `#808000` 内部 `feFlood` + 二部图二染色不相交掩膜合并，覆盖 Overview、控制台 `.ap-rail`、菜单、弹出层、多行 Prompt 输入框与回退气泡，默认 `'displacement'` 模式下共 **`74` 图元** / 固定 `4` 遍模糊 / `0` 八分象限 `feOffset` / 仅 `~13K` 源 `feImage` 像素）、`rect-1d-x`（3 瓦片水平盖帽 + `2px` 中带，`52` 图元）、`rect-1d-y`（3 瓦片纵向盖帽 + `2px` 中带，`52` 图元）、`l-panel-open`（3 瓦片 `fillet + horizStrip + vertStrip` 锚定 `'arm'` 与 `'start'`/`'end'`，覆盖回退态 Region A 侧栏滑移），以及 `rect-single-edge`（单瓦片拉伸边带，覆盖回退态收起 Region A 顶栏/纯侧栏）；不适用形态（`hollow-rect`、闭合 `l-panel`、极小 `< 2*cap + 2` 块）或显式 `allowParametric: false`（微小圆形/胶囊悬浮按钮，单图 1:1 掩膜直通 **`36` 图元** / `4` 遍模糊）走紧凑静态紧边界滤镜构建。
  - **代数尺寸不变性与零编码原地变更**：由于每块参数化瓦片均携带 `'start' | 'end' | 'arm'` 锚点元数据（`ParametricRectSpec`），独占持有（`refCount === 1`）同一结构桶参数化 `<filter>` 的表面在缩放时仅原地更新 `<filter>` / `<feImage>` / `<feDisplacementMap>` / `<feOffset>` / `<feComposite>` / `<feGaussianBlur>` 坐标与位移/缩放属性（`~0.1 ms` JS、**`0` 次 `toDataURL` 编码**、**复用同一 `filterId` 与 DOM 节点**、`parametricActive: true`、Chromium GPU `SkImage` 显存 100% 命中）。
  - **绘制前同步 `ResizeObserver` 快路径、跨桶高频形变原地拉伸、Copy-on-Mutate 池化隔离与防碰撞重键**：在 W3C 事件循环中 `ResizeObserver` 严格执行于 WAAPI 布局之后、浏览器绘制之前，独占兼容参数化滤镜直接在此阶段同步原地变更，实现相对 `SmoothHeight` 与分栏拖拽的真正 `0` 帧滞后；在默认 `'displacement'` 模式下发生高频连续帧或 WAAPI 跨 `rect-1d-x` / `rect-1d-y` / `rect-2d` 桶形变（如悬浮输入框展开/收起）时，`SvgGlassFilterEngine` 直接原地拉伸当前参数化 `<filter>`（运动期 **`0` 次 `toDataURL`、`0` 次 `<filter>` DOM 重建**，缩至低于 `minSafeW`/`minSafeH` 时按比例缩放以确保加法算术掩膜严格零重叠），并在动作静止 `75ms` 后防抖提交一次精确落地重建（单步离散缩放与显式 `'gpu'` 模式 2↔3 壳层切换保持绘制前同步）；多表面共享滤镜（`refCount > 1`）走 Copy-on-Mutate 隔离（复用热缓存参数化瓦片包、`0` 次 PNG 编码，绝不污染静止兄弟）；原地重键遇到已被活跃表面占用的目标池键时自动转入 `unpooledParametricEntries` 隔离直至释放。`GlassPointLightEngine` 将 `local-underlay` 与 `root-underlay` 画布直接紧贴背板之后锚定，零代理兄弟节点，并将 `onDocumentScroll(ev)` 严格按 `ev.target` 子树作用域化（无关容器滚动时零 `getBoundingClientRect()` 脏标与 rAF 唤醒）。
- **仅挂在用 `<defs>`、单例共享 `ResizeObserver`、离屏 `O(1)` 短路、流式输出变更剪枝、辅助分栏动画期延迟同步与帧合并点光源**：闲置滤镜（`refCount === 0`）即刻从活跃 SVG `<defs>` DOM 中摘除但保留于 JS LRU `Map` 热缓存（将常驻 SVG DOM 节点由 ~7,700+ 骤降至仅在用表面，令 `querySelectorAll` 与 `PerfGovernor` 保持高速）；同 `Document` 所有表面复用唯一 `ResizeObserver`（任一 Tier-2 表面高度变更 `>= 0.5px` 且 `this.surfaces.size > 1` 时，`SvgGlassFilterEngine` 在当前批内触发 `this.pointLight.notifyPositionChanged()` 以保持下方兄弟点光源对齐）；视口外已剔除表面（`culledByViewport === true`）缩放时走 `O(1)` 短路（零 DOM/样式/WebGL 开销）；`GlassPointLightEngine.beginBatch()`/`endBatch()` 将单帧内多表面尺寸变更合并为最多 **1 次延迟 `rAF` 绘制**且尺寸变更不再置脏 `orderDirty`/`ancestorsDirty`；`HostAdapter` 拆分 `getRegionAResizeTargets()`（严格排除 `aux-pane-split` 后代）与 `getAuxSplitResizeTargets()`，在 `getLayoutObservationRoots()` 中去重祖先/后代重叠根（杜绝子面板变更被重复监听与双次重扫），在 `collectStageScrimOverlays()` 中按受保护/代码/Diff 子树 `O(1)` 剪枝，通过 `isIgnorableStreamingMutationRecord()` 过滤高频流式 Markdown（`[data-markdown-root]`、`[data-testid="tool-group-elapsed"]`）及 `[data-testid="agent-response"]` 内的非结构 `childList` 抖动（同时对话内容区 `ResizeObserver` 以 `immediate: false` 合并几何同步并叠加 `sameGpuSurfaceDescriptor` 差分短路，彻底消除流式输出期间每帧 22 路全量扫描与冗余 WebGL2/D3D11 同步拷贝），并提供 `O(1)` 缓存的 `isAuxSplitTransitioning()`，令 `theme-optics` 与 `console` 在 `data-split-transition` 全屏/收起滑动期间延迟重型全量采集、跳过未变更的 Region A 同步与无关 Diff 虚拟化变更（落地后单次补扫，同时保留 `0` 帧微任务弹窗/悬浮输入框挂载）。
- **可复用速度继承 `SmoothHeight` 高度平滑原语（`@apogee/soft-glass` 导出，由 `@apogee/motion` 驱动）**：
  - **API 与契约**：`attachSmoothHeight(element, { perceptualMs?, durationMs?, easing?, minDeltaPx?, maxWidthDeltaPx?, clipMode?, motionTier?, disabled?, initialHeightPx?, initialWidthPx?, onAnimationStateChange? }) -> SmoothHeightHandle`（提供 `setDisabled`、`setMotionTier`、`reset`、`isAnimating`、`dispose`）。零 `MutationObserver`（复用按 `Document` 共享的单一 `ResizeObserver` + 被动捕获 `input`/`click` 监听实现飞行中无缝重定目标；可选 `initialHeightPx` / `initialWidthPx` 支持 Swarm 概览可折叠卡片等跨子树重绘场景的丝滑衔接）。
  - **零过冲速度继承 WAAPI 与布局盒测量**：默认采用 `@apogee/motion` 临界阻尼 `morph` `linear(...)` 弹簧（`210ms` 感知 / `280ms` 结算，$\zeta = 1.0$），飞行中途被打断时由解析闭式解计算当前高度与瞬时速度 $v(t)$ 并现场编译速度继承的零过冲续接 `linear(...)` 曲线（全程零 JS `rAF` 循环）；严格读取布局盒尺寸（`borderBoxSize` / `offsetWidth` / `offsetHeight`，扣减 `content-box` 纵向 padding/border），静止时 `height: auto` 零篡改，`dispose()` 或非 `precision` 动效档位（`reduced`/`off`）时零属性与内联样式残留。
  - **防误触守卫与裁切模式**：宽度同步变化（分栏/窗口拖拽）时立即取消动画实现 `0ms` 1:1 跟手；自身或任意祖先携带 `data-starting-style`、`data-ending-style` 或 `data-apogee-popup-phase="starting"|"ending"` 时自动抑制以避开弹出层进退场；天然与 `SvgGlassFilterEngine` 的绘制前同步参数化 `ResizeObserver` 快路径衔接（并在 `!animating` 落地时同步最终 `SurfaceHandle.updateGeometry` 与点光源坐标）；提供 `'composer-flex'`（底部锚定 Prompt 输入框）、`'overflow-clip'`（无 Backdrop Root 临时 `overflow: clip`，用于菜单/弹出层与 Overview 面板）与 `'none'` 三种裁切模式。**后续所有可折叠或多行动态高度的柔光玻璃容器均必须直接复用 `attachSmoothHeight`，禁止重复造轮子。**
- **共享零过冲动效引擎（`packages/motion` / `@apogee/motion`）`[Implemented]`**：
  - 纯 TS 零第三方依赖共享包，提供 `spring.ts`（$\zeta \ge 1.0$ 闭式解、向心初速零过冲钳位、RDP CSS `linear()` 编译器、规范 `SPRING_PRESETS`/`CUBIC_PRESETS`）、`tokens.ts`（Light/Shadow DOM Token 样式表与系统 `prefers-reduced-motion` 解析）、`driver.ts`（共享 `0 FPS` 自动休眠 `SpringValue`/`SpringGroup` 与 `PerfGovernor` 挂起联动）、`presence.ts`（无 Backdrop Root 柔光玻璃显隐状态机）、`layout-morph.ts`（`createGlidingIndicator` 同时支持 DOM 指示器节点与基于 `--ap-glide-*` CSS 变量 + `clientLeft`/`clientTop` 边框补偿的零 DOM 注入 2D `pseudoElement: '::before' | '::after'` WAAPI 驱动，以及纯合成器 FLIP / `animateListReorder`）、`detent.ts`（单调磁吸档位场与松手弹簧，直供 M3 Effort 滑块）及 `data-motion.ts`（`createAnimatedNumber`、`createSmoothCaretFollower`、封顶 `computeStaggerDelayMs`）。
- **原生分段胶囊滑动控制器（`packages/kernel/src/host-adapter/segmented-controls.ts` + `packages/plugins/theme-optics/src/segmented-glide.ts`）`[Implemented]`**：
  - `HostAdapter` 暴露 `collectSegmentedControls()`、`resolveSegmentedControlState()`、`getSegmentedObservationRoots()` 与 `hasSegmentedControlMutation()`，统一收口显式胶囊（`[data-slot="toggle-group"]`、`code-block-preview-toggle`、`plugins-tabs`、`customizations-environment-switcher`）与紧凑语义胶囊（`tablist`/`radiogroup`/`group`）识别，严格排除多行卡片网格、单按钮下拉触发器、纯下划线标签栏、编辑器标签栏、已关闭弹窗、自有/浏览器洞子树及嵌套分组。
  - `segmented-glide.ts` 只要 `theme.motion !== 'off'` 即在 Primary 与 Sub-panel 同步生效（含 `Stage = none`，且不向 React 容器注入 `[data-apogee-owned="1"]` 子节点），自动避让宿主已有 `::before` 内容，为每个胶囊绑定独立的 `DomEventHub` 精细属性监听实现 0 帧点击即滑（无关 DOM 变更 `0.000ms` 零开销），在多选状态（`activeCount > 1`）自动退让，随深浅/官方 `/theme`/Stage 切换无闪烁实时重采样原生活跃样式，并在 `motion === 'off'` 或插件中止时保证绝对零残留卸载。

### 5.3 独立媒体与纯 Rust OKLCH 取色工人（`apogee-wallpaper`）`[OKLCH 已落地；WE 规划于 M2]`
隐藏在统一的 Rust `WallpaperProvider` Trait 之后（渲染主线程零 `getImageData` 回读）：
- **静态图、视频首帧与预烘焙循环 OKLCH 提取器 `[Implemented]`**：当 `WallpaperSource::extractable_media_path()` 解析到非空规范化安全媒体路径（`StaticImage`、`VideoLoop` 或 `WallpaperEngineBaked`）时，`apogee-wallpaper` 在进程外解码单帧 `64×36` RGB24（调用用户 `PATH` 中的 `ffmpeg`，若缺失或解码失败则优雅降级不崩溃），并运行净室纯 Rust **sRGB → 线性 RGB → OKLab/OKLCH** 分析（Björn Ottosson 精确矩阵）：
  - 提取按彩度加权的显著色簇（过滤极暗/极亮噪点），识别纯黑白/低彩灰度壁纸（`isMonochrome`），执行 sRGB 色域映射与 WCAG `>= 4.5:1` 对比度校验（`onAccent`），同时输出 `dark` 与 `light` 两套 `PaletteTokenSet`（各带 6 个适配深浅底色的 `uiGradientStops`）以及按色相环 `0°, 60°, 120°, 180°, 240°, 300°` 排序的 6 色标 **`lightStops`**（供 `GlassPointLightEngine` 扇区 LUT 使用）。
  - 经 Stdio JSON-lines IPC 发回 `apogee-daemon` 缓存为 `latest_adaptive_palette`，向全部在线 WS 客户端广播 `ServerMessage::AdaptivePaletteUpdated` 并向新连入客户端自动重放；当背景切离已取色媒体路径或切至非媒体源（`None`/`AuroraRipple`）时，`apogee-daemon` 立即清除缓存、广播 `ServerMessage::AdaptivePaletteCleared` 并将 `apogee-wallpaper` 停机至 `0 B` 内存。
- **静态图与本地视频流式服务 `[Implemented]`**：恒定内存流式 `/media/file`（`200 OK` / `206 Range`）。
- **Wallpaper Engine 管线 `[Planned M2]`**：
  - *WE Video*：扫描 Steam 创意工坊（`workshop/content/431960`）→ 直接流式播放或无损重封装。
  - *WE Scene（`.pkg`）*：经由系统捕获后端（Win `windows-rs` WGC / Linux `linux-wallpaperengine` 离屏渲染）采帧，管道送入用户 `PATH` 中的 `ffmpeg` 或 OS 原生硬件编码器（MediaFoundation / VAAPI）烘焙缓存的**首尾交叉淡化循环**（严禁打包 GPL `ffmpeg`）。macOS 不支持原生 WE。
  - *WE 实时捕获（可选）*：Windows（`windows-rs` WGC + D3D11 + MediaFoundation）与 Linux（`linux-wallpaperengine` / PipeWire），服从多窗口 `PerfGovernor` 暂停指令。

---

## 6. 核心子系统解耦契约

1. **`HostAdapter`（`packages/kernel/src/host-adapter.ts` + `host-adapter/*.ts`）`[Implemented]`**：全仓唯一的 Antigravity DOM 选择器真源（Region A L 形外框与壳体透底目标、Region B `--card-gap: 0px` 与 `--card-edge` 发丝边框移除、扁平化 Prompt 输入框 `.surface-composer-card` + 节日覆层 + 新建对话设备/项目胶囊 + `.surface-composer` 上方 `composer-tray-card` 兄弟卡片、用户消息气泡 + 滚动祖先 `isolation: auto` 解锁、Overview 面板、Model Picker 与 DOM 子菜单、权限选择器、Context Viewer、侧边栏高亮目标、标题栏 `A` 锚点、浏览器遮挡标记助手 `setBrowserOccluder`、实时 `/theme` 内联样式读取 `readHostThemeTokens()`、`/theme` 壁纸/毛玻璃/首页光晕识别 `collectPluginThemeWallpaperTargets()`，以及 React Fiber xterm/PTY 发现 `collectTerminalHandles()`）、Apogee 自有节点排除（`[data-apogee-owned="1"]`）、同源 `<iframe>` 发现、`inspectDiagnostics()` 实机诊断，以及宿主原生几何/字体 Token 采样镜像（发布 `--ap-host-*` 供 Shadow DOM 继承）。
2. **`DomEventHub` 与 `HostLifecycleStream`（`packages/kernel/src/dom-hub.ts`、`host-lifecycle.ts`）`[Implemented]`**：全局唯一 `ResizeObserver` 结合 rAF 分批 `getBoundingClientRect()` 返回真实视口坐标（并监听 `window.resize`）、支持完整选项并集（保留 `attributeOldValue`/`characterDataOldValue`/`attributeFilter`，扩权时干净重挂并在订阅者退订后自动收窄至剩余最小并集）的容器级 `MutationObserver` 复用槽、单帧 `read()` → `write()` 分批调度，以及按需启停的 `HostLifecycleStream`（统一收敛根级 `<html>`/`<body>` 主题与宿主令牌指纹过滤 `--apogee-*` 自写、`prefers-reduced-motion` 及 `#root`/`html[lang]` 壳体重挂流）。
3. **排版、外置本地字体、按需缺失字体同步与系统终端字体无感自动同步（`theme-optics` + `LocalFontLoader` + `/fonts/*` + `apogee-platform` + `apogee-daemon::font_sync`）`[Implemented]`**：等宽与遥测首选 **`Maple Mono`**（强制 `tabular-nums`）；Win/Linux 在 `Google Sans` 后补充 **`Noto Sans SC`（优先 VF）**，macOS 保留系统原生 **`PingFang SC`**；预留 `Noto Serif SC`（VF）、`Instrument Serif` 与 `Crimson Pro`（VF）；可选本地字体包存放在 `~/.config/apogee/fonts/` 经流式 `/fonts/*` + JS `FontFace` API 加载（严禁 `rust-embed` 内嵌 10–30 MB CJK 字体）。启动时 `apogee-daemon` 通过 `apogee-platform::probe_recommended_fonts()` 执行零子进程 OS/本地推荐字体探测（有界深度系统字体目录扫描 + Windows 零依赖 `advapi32` 注册表 FFI 读取 `HKLM`/`HKCU` `Fonts`；macOS 对 `Noto Sans SC` 恒标 `NotNeeded`）并下发 `DaemonCapabilities.recommended_fonts`；当存在缺失字体时，用户可通过 CLI（`apogee-daemon fonts status` / `apogee-daemon fonts sync [--mirror <https-url>] [--force]`）或 WS（`ClientMessage::SyncFonts` -> `ServerMessage::FontSyncStatus`）显式调用 `apogee-daemon::font_sync`（严格强制 HTTPS + 防回环/内网/链路本地 SSRF 的重定向校验、锁定 SIL OFL-1.1 SHA-256 校验通过后执行原子临时文件+`sync_all`+重命名安装或白名单扁平 zip 解压、以及 `AtomicBool` 单飞并发守卫），同步 `Completed` 后前端自动触发 `LocalFontLoader.loadAll()` 热重载生效。针对内置 xterm.js 终端，`apogee-daemon` 通过 `apogee-platform::probe_system_terminal_font()` 跨平台只读探测系统终端字体并下发 `DaemonCapabilities.system_terminal_font`（支持在 `config.json` 中通过可选 `TypographyConfig.terminal_font_family` 覆写）；`theme-optics` 通过 `buildTerminalFontStack()` 构造 Canvas2D 安全的具体字体栈（零 `var(...)`，将 `'Maple Mono NF CN'` 与等宽字体置于 CJK 回退之前），经 `HostAdapter.collectTerminalHandles()` React Fiber 发现实时终端与 PTY 句柄，运行时写入 `terminal.options.fontFamily` + 监听 `document.fonts` 重测（`_core._charSizeService.measure()` / `handleCharSizeChanged()` 含尾随空格回退）+ 可见性守卫的 `dFc` 等价重算（`>= 32×24`、新挂载延后 1 帧、隐藏 `0×0` 标签页走 `pendingRefit`）+ PTY `process.resize(cols, rows)`，全程零 `app.asar` 修改且卸载无损还原。
4. **像素伴侣（`packages/plugins/mascot`）`[Stub -> M3]`**：独立 `OffscreenCanvas` Worker / `<canvas>` 通过 `DomEventHub` 视口坐标锚定输入框上方，繁忙/失焦 `0 FPS` 停帧。
5. **宿主汉化（`packages/plugins/host-i18n` + `@apogee/kernel/host-locale`）`[Implemented]`**：全新安装默认跟随操作系统语言（`i18n.enabled = true`、`i18n.locale = "auto"`、`localizeSwarm = true`）并对 `locale` 执行严格 BCP-47 安全清洗。在 `Primary` 主工作台通过零混淆名依赖的结构化发现定位 Antigravity 内置 React `useSyncExternalStore` `i18n` 控制器（零 `app.asar` 修改、零宿主存储写入），同源拉取宿主官方 `/i18n/<locale>.json?v=...` 29 语言完整词典并无损桥接 `window.chrome.i18n` 与语言快照（保持原生设置页语言入口隐藏，方案 B）；一旦未来官方开启 `enable-i18n`（`officialEnabled === true`），Apogee 自动退让并隐藏控制台语言控制、全程跟随官方语言。Apogee 自有界面（控制台 + `SubPanel` Swarm UI 容器剪枝 `WeakMap` 译者，跳过 `.msg-body`/`.md`/代码块/Monaco/输入区）内置 `zh-CN`/`zh-TW`/`en` 词典，其余宿主语种统一回退为英语；`theme-optics` 与 `console` 监听 `html[lang]`，在 React 切语言重挂载后自动无缝重绑柔光玻璃与标题栏 `A` 按钮。
6. **被动本地遥测（`crates/apogee-telemetry`）`[Stub -> M3]`**：严格只读本地采集（本地宿主状态/日志只读快照或经 `HostAdapter` 的被动 DOM 读取 —— 严禁写锁宿主 SQLite，严禁使用 `Network.*` CDP）。
7. **原生嵌入式标题栏触发按钮与 Shadow DOM 柔光玻璃控制台（`packages/plugins/console`）`[Implemented]`**：在 Antigravity 标题栏右侧操作组中嵌入单字母 `A` 图标按钮（`-webkit-app-region: no-drag`，对齐原生 `28×28px` 圆形按钮样式，位于 `⋮` / Overview 开关最右侧，并通过 `HostAdapter` 锚点定位与 `DomEventHub` 变更重挂在新建对话视图保持存在，仅在锚点缺失时降级为 `no-drag` 固定按钮）；Console 抽屉 `.ap-rail` 隔离于 Shadow DOM 内，经共享 `@apogee/soft-glass` 引擎（ShadowRoot 内按 `TreeScope` 挂载 SVG `<defs>`）呈现柔光玻璃，提供对称 4×2 统一色卡网格（6 套内置主题 + `跟随宿主主题` + `跟随背景`，非媒体背景时对后者提供无障碍 `aria-disabled` 提示与一键跳转舞台引导）、极简点光源控件（`masterIntensity` 与 `pureWhiteLight`）、5 源背景选择器（媒体源专属 `可读性护盾` `0–85%` 滑块与 `像素风锐利渲染` 开关，及 Wallpaper Engine 烘焙/实时子模式）、排版与汉化设置，并在卸载时零残留移除全部注入节点。

---

## 7. 功能范围总表

| 功能模块 | 实现状态 | 架构归属 |
| :--- | :--- | :--- |
| 原生几何主题、统一配色方案、柔光玻璃（`@apogee/soft-glass`）与 VF 字体栈 | **已实现（Schema v4）** | `packages/soft-glass` + `plugins/theme-optics` + `ui-kit` |
| 进程外纯 Rust 静态图/视频帧 OKLCH 自适应色板与 6 色标点光源 / UI 渐变 LUT | **已实现（M2 核心）** | `apogee-wallpaper` + `apogee-daemon` + `plugins/theme-optics` |
| 全窗 Stage（`无背景` / 全光谱 `Aurora Ripple` / `静态壁纸` / `本地视频`） | **已实现** | `apogee-wallpaper` + `plugins/wallpaper` |
| Wallpaper Engine（创意工坊扫描 / 场景捕获烘焙 / 实时捕获） | **UI 与协议就绪；捕获规划中（M2）** | `apogee-wallpaper` + `plugins/wallpaper` |
| Apogee 控制中心（`Alt+Shift+A` 与标题栏 `A` 按钮，Shadow DOM 柔光玻璃） | **已实现（Schema v4）** | `plugins/console` + `packages/soft-glass` |
| 像素伴侣 / 可堆叠桌面吉祥物 | **空桩（M3 精灵/Worker）** | `plugins/mascot` |
| 宿主与 Swarm 汉化（i18n） | **已实现（官方入口桥接 + Swarm 词典）** | `packages/kernel/host-locale` + `plugins/host-i18n` + `plugins/console` |
| 额度与上下文遥测 HUD + Home Dashboard | **后端桩（M3 前端）** | `apogee-telemetry` + `plugins/telemetry-hud` |
| 推理深度（Effort）阻尼滑块（交互微惊喜） | **规划中（M3）** | `plugins/effort-slider` |
| 工作台套件（Rust `similar`+`gix` Diff、Omni 查看器、Chat Mode、代码折叠、`/btw`、草稿防丢、项目分区） | **Diff 核心就绪（M3）** | `apogee-git` + `plugins/{workbench,omni-viewer,chat-mode}` |
| 一切第三方 AI API 功能（思路翻译 / 提示建议 / 提示增强 / LLM 代理） | **明确排除** | — |
| Context Vial 液柱组件 | **明确排除** | — |
| 3D 键盘元素周期表模型选择器 | **明确排除** | — |

---

## 8. 实施里程碑（Milestones 1–4）

1. **Milestone 1 — Antigravity 实机挂载、Schema v4 统一配色/背景与柔光玻璃架构 `[Implemented]`**
   - 将 `apogee-protocol` 升级至 `schemaVersion: 4`（`ColorSchemeConfig`、`ColorThemePreset`、`ColorThemeMode`、`SoftGlassConfig` 含 `masterIntensity` 与 `pureWhiteLight`、移除冗余 `wallpaper.enabled` 的统一 `WallpaperSource`、`PaletteTokenSet.ui_gradient_stops`、`AdaptivePalette.is_monochrome`、`ServerMessage::AdaptivePaletteCleared`、纯净 `parse_config_json`、`export_bindings` 清理陈旧绑定）；落地共享包 `@apogee/soft-glass`（统一 6 主题真源 `color-themes.ts`、锁定 37 项 `SOFT_GLASS_BASE_OPTICS`、按 `TreeScope` 挂载的 ShadowRoot SVG `<defs>`、下沉原生层叠 WebGL2 `GlassPointLightEngine`、参数化不变瓦片原地缩放与 `SmoothHeightController`、`0 FPS` 静止休眠）；将 `theme-optics`（自动追踪宿主深浅设置 + 无损 `!important` 宿主原生强调色覆写）+ `console` + `HostAdapter` 迁移至四平面柔光玻璃拓扑，并落地多窗口 `WindowActivityAggregator`、流式 `/fonts/*` + `LocalFontLoader` 与全光谱 `Aurora Ripple` 程序化舞台。
2. **Milestone 2 — 进程外 OKLCH 提取 `[Implemented]` 与 Wallpaper Engine 管线 `[Remaining]`**
   - *已实现*：`apogee-wallpaper` 进程外 `64×36` RGB24 纯 Rust OKLab/OKLCH 提取器，生成 `dark`/`light` 双套 `PaletteTokenSet`（含 6 色标 `uiGradientStops`）、`isMonochrome` 与 6 色标 `lightStops`，经 `apogee-daemon` WS 广播/重放/清零（`AdaptivePaletteCleared`）驱动 `ColorThemeMode::FollowBackground`。
   - *待完成*：Steam 创意工坊扫描（`431960`）、WE Video 直通播放与 WE Scene WGC/`linux-wallpaperengine` 捕帧 + 用户 `PATH` `ffmpeg`/原生硬件编码器交叉淡化烘焙，以及可选 WE 实时捕获。
3. **Milestone 3 — 高价值工作台、交互微惊喜与完整汉化**
   - *已实现*：Antigravity 官方运行期 `i18n` 入口桥接（`packages/kernel/src/host-locale.ts` + `packages/plugins/host-i18n`）、默认 `auto` 跟随系统语言、官方开启 `enable-i18n` 后自动退让、Swarm 子面板容器剪枝翻译、`html[lang]` 切语言重挂载自动重绑柔光玻璃与控制台触发按钮，以及完整 `zh-CN`/`zh-TW`/`en` 控制台多语言（其余宿主语种回退英语）。
   - *待完成*：本地被动只读遥测 + `plugins/telemetry-hud` + Home Dashboard、阻尼微惊喜 `plugins/effort-slider`、`plugins/workbench`（为 `apogee-git` 接入 `gix` 读取 HEAD Blob）、`plugins/omni-viewer`、`plugins/chat-mode` 及精灵图版 `plugins/mascot`。
4. **Milestone 4 — 跨平台安装器与 CI 自动发布**
   - 实现 `apogee-daemon install / uninstall`（Windows `.lnk` 快捷方式注入 `--remote-debugging-port=0`、macOS `LaunchAgent` 并补齐 macOS 真实 RSS 探测、Linux `.desktop` / `systemd --user`）及 GitHub Actions 跨平台发布矩阵。
