# Apogee（远地点）架构与协议规范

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
   - **渲染器内插件契约隔离**：每个前端功能都是 `packages/plugins/*` 下的独立模块，零跨插件 import，所有宿主交互严格收敛经由 `@apogee/kernel`（`HostAdapter`、`DomEventHub`、`PerfGovernor`、`GatewayModuleLoader`、`PluginRegistry`、`RpcClient`）。共享前端引擎位于工作区包 `@apogee/soft-glass`（`packages/soft-glass`）、`@apogee/motion`（`packages/motion`，纯 TS 零依赖零过冲临界阻尼动效引擎）与 `@apogee/ui-kit`（`packages/ui-kit`），供 `theme-optics`、`console` 及后续 M2–M4 插件复用 —— **严禁 `@apogee/kernel` 引入上述共享包**（由 `scripts/check-boundaries.mjs` 静态强制），确保 `kernel.js` 始终保持单 chunk 以兼容 CSP Blob 引导回退。
4. **零宿主二进制补丁**：绝不修改 `app.asar`、绝不改写宿主二进制文件、绝不以写模式打开宿主 SQLite；仅通过本地回环 CDP（`127.0.0.1` + `--remote-debugging-port=0`）挂载。
5. **静态架构边界门禁（`node scripts/check-boundaries.mjs`）`[Implemented]`**：
   - **零**跨插件引用（覆盖静态 `import`、动态 `import()` 以及相对路径跨插件穿透如 `../../other-plugin`）。
   - **零**泄露宿主选择器（`data-testid=` / `.agy-` 仅允许出现在 `packages/kernel/src/host-adapter.ts`，覆盖 `packages/` 下全部生产 `.ts` / `.tsx` / `.css`）。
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
│       ├─ PerfGovernor（7 态状态机）       │ │  │   交叉淡化循环烘焙 [M2]  │
│       └─ PluginRegistry（AbortController）│ │  └─ 实时捕获后端 [M2]：     │
│            ├─ theme-optics   (Tier 0) ◄───┼─┤       Win: WGC (windows-rs) │
│            ├─ console        (Tier 1*)◄─┐ │ │       Linux: linux-we/PW    │
│            │   └── 共享 @apogee/soft-glass└─────────────────────────────┘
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
4. **恒定时间 Token 校验**：拒绝重复 `X-Apogee-Token` 头；Header 严格优先于查询参数 `token`，以 XOR 折叠恒定时间比对每启动 256-bit CSPRNG Token。
5. **流式媒体与路径规范化（`media.rs`）**：`/media/file` 先执行 `canonicalize()` 并拦截凭据/敏感路径（`is_safe_media_path`）；无 `Range` 头时以恒定 64 KiB 分块流式返回完整 `200 OK`（永不截断大图），带单段 `Range` 时返回上限 4 MiB 的 `206 Partial Content`（非法/多段返回 `416`）。

### 3.4 退出零残留生命周期闭环 `[Implemented]`
守护进程追踪每个已挂载目标的 `CdpSession`、可选扁平 `sessionId` 以及 `Page.addScriptToEvaluateOnNewDocument` 返回的 `identifier`。在优雅退出（`Ctrl+C`）时：
1. 停止 CDP 监控协程，不再挂载新目标；
2. 经 `/ws` 广播 `ServerMessage::Shutdown`，所有在线内核立刻取消重连定时器并执行 `__apogeeTeardown()` —— 完整销毁 `SoftGlassEngine` / `GlassPointLightEngine` WebGL2 画布、按 `TreeScope` 挂载的 SVG `<defs>`、`#apogee-region-a-glass`、叶级背板与全部 `data-apogee-owned="1"` 节点，并还原所有内联样式；
3. 并行对全部已挂载目标执行 `Page.removeScriptToEvaluateOnNewDocument`、`Runtime.evaluate(__apogeeTeardown)` 与 `Target.detachFromTarget`（1.5 秒有界超时）；
4. 停止 `apogee-wallpaper` 子进程（退出后 `0 B` 残留）。

### 3.5 RPC、协议与 Schema v4 统一配置（`apogee-protocol`）`[Implemented]`
所有 Rust 结构体均派生 `Serialize`、`Deserialize` 与 `ts_rs::TS`（`cargo test -p apogee-protocol export_bindings` 在重新导出并生成 `index.ts` 前会先清理 `packages/generated-types/src/` 中的陈旧 `.ts` 文件）：
- **客户端 → 守护进程（`ClientMessage`）**：`hello { window_id, kernel_version, surface_role? }`、`get_config`、`patch_config { patch }`、`activity_changed { state }`、`wallpaper_command { command }`、`request_diff { request_id, repo_root, file_path, base_text }`、`ping { seq }`。
- **守护进程 → 客户端（`ServerMessage`）**：`welcome`、`config_updated`、`wallpaper_state`、`adaptive_palette_updated`、`adaptive_palette_cleared`、`telemetry_snapshot`、`diff_result`、`host_focus_changed`、`host_pointer_moved`、`pong`、`error`、`shutdown { reason }`。
- **Schema v4（`CURRENT_SCHEMA_VERSION = 4`）— 统一配色方案与背景舞台架构**：
  - **统一配色方案（`ThemeConfig.colorScheme`）**：以单一 `ColorSchemeConfig { mode: ColorThemeMode ("preset" | "follow-background"), preset: ColorThemePreset ("prism" | "aurora" | "cobalt" | "nebula" | "amber" | "mono") }` 彻底替代零散的 `PaletteId`、`followHostScheme`、`LightGradientPreset` 与 `AuroraPalettePreset`；深浅基底 100% 自动跟随 Antigravity 原生设置。
  - **极简柔光玻璃控制（`ApogeeConfig.softGlass`）**：
    - `masterIntensity: f32` —— 指针点光源主强度，钳位在 `0.0..=3.0`（默认 `1.08`，`NaN` 自动规范化为 `1.08`）。
    - `pureWhiteLight: bool`（默认 `false`）—— 可选纯白光源覆写开关，开启后将指针点光源切换为中性柔和白光（`#fffdf7`），同时保持按钮强调色、UI 渐变与 `Aurora Ripple` 舞台继续同步统一配色方案。
  - **统一背景舞台源（`WallpaperConfig.source`）**：移除冗余的 `wallpaper.enabled` 开关，以 `WallpaperSource::None` 表达关闭舞台，以 `AuroraRipple`（跟随配色方案）、`StaticImage`、`VideoLoop`、`WallpaperEngineBaked` 与 `WallpaperEngineLive` 激活舞台（提供 `is_active()`、`is_media_backed()`、`supports_follow_background()`、`extractable_media_path()` 语义辅助）；`WallpaperConfig.auroraRipple` 移除独立 `palette`，保留 `frameRate`（`"native"` | `"60"` | `"30"`）、强度/速度滑块与交互开关。
  - **扩展 `AdaptivePalette` 与清理生命周期**：新增 `PaletteTokenSet.ui_gradient_stops`（深/浅各自 6 色标 `#rrggbb`）、`AdaptivePalette.is_monochrome`、`DaemonCapabilities.we_workshop_supported` 与 `ServerMessage::AdaptivePaletteCleared`（可取色媒体路径变更或切回 `None`/`AuroraRipple` 时立即清除缓存、广播清零事件并将 `apogee-wallpaper` 停机至 `0 B` 内存）。
- **纯净解析契约（`parse_config_json`）**：配置结构每层标注 `#[serde(default)]`。`parse_config_json()` 直接解析 Schema v4 `config.json`（零历史 v1/v2/v3 迁移分支），自动忽略未知/已移除字段、钳位越界或 `NaN` 数值，并在单一分段畸形时独立保留其余合法配置段（`theme`、`softGlass`、`typography`、`wallpaper`、`mascot`、`i18n`、`telemetry`、`workbench`）。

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

*\*默认策略在 `scrolling`/`streaming`/`blurred`/`hidden` 期间严格将 Tier-2 环境层挂起至 `0 FPS`；`WallpaperConfig`/`MascotConfig` 保留默认开启的 `pauseOnStreaming`/`pauseOnBlur` 开关仅供高级用户显式基准对比。Plane-3 `GlassPointLightEngine` 在 `blurred`（窗口未聚焦）时保持开启以支持未遮挡区域悬停点亮（由 `@apogee/kernel` 双源 `HostPointerHub` 与 `apogee-daemon` 只读 OS `HostPointerTracker` 指针流共同驱动，彻底消除 `-webkit-app-region: drag` 拖动标题栏、Swarm 跨源 `<iframe>` 与内置浏览器 `WebContentsView` 盲区），仅在 `hidden` 或 `theme.motion === 'off'` 时硬挂起，并在光标阻尼收敛或指针离开窗口时自动取消 `requestAnimationFrame` 进入 `0 FPS` 休眠。*

- **多窗口聚合仲裁（`WindowActivityAggregator`）`[Implemented]`**：`apogee-daemon` 按已连接主窗口的 `window_id` 维护独立 `ActivityState`，仅当**所有**活跃主窗口均请求暂停时才向全局 `apogee-wallpaper` 发送 `Pause`，绝不因副窗口失焦冻结前台活跃窗口。

---

## 5. 全窗 Stage、柔光玻璃四平面架构与自适应 OKLCH `[已落地；WE 规划于 M2]`

Apogee 以 **柔光玻璃（`@apogee/soft-glass`）** 架构彻底替代历史 CSS 磨砂玻璃方案，构建**四个严格解耦的光学平面**。

### 5.1 共享工作区包（`packages/soft-glass` / `@apogee/soft-glass`）`[Implemented]`
- **核心模块**：`types.ts`、`color-themes.ts`（统一 6 主题 SSOT、`resolveColorTheme()` 与 `buildUnifiedPointLightPatch()`）、`sdf-maps.ts`、`svg-glass-filter.ts`、`point-light.ts`、`smooth-height.ts`、`index.ts`（刻意不移植 Plane-0 WebGPU 舞台渲染器，实现零 `@webgpu/types` 外部依赖，Plane 0 始终由 `packages/plugins/wallpaper` 独占）。
- **锁定默认光学参数**：完整保留全部 **37 项 `SOFT_GLASS_BASE_OPTICS` 参数** 以及形状无关的 **`prism-sectoral`** 点光源物理默认值（**零额外 UI 旋钮**）；仅在内部按各原生宿主组件适配几何尺寸/圆角/超椭圆/形态，对外仅暴露 `softGlass.masterIntensity`（`0.0..=3.0`，默认 `1.08`）与 `softGlass.pureWhiteLight` 两项控制（点光源色标自动继承统一 `theme.colorScheme`）。
- **多插件单例共享**：导出按 `Document` 引用计数的 `getSharedSoftGlassEngine(doc)` / `releaseSharedSoftGlassEngine(doc)`，使 `theme-optics` 与 `console` 在零跨插件引用的前提下共享唯一 `SoftGlassEngine` 与唯一 `GlassPointLightEngine` WebGL2 覆层，并在最后一个持有插件释放时彻底销毁。
- **边界与生命周期纪律**：所有注入的 `<svg>` 定义容器与点光源 `<canvas>` 均标注 `data-apogee-owned="1"`，全部 SVG 滤镜节点通过 `document.createElementNS` 构造，导出 `clearSoftGlassModuleCaches()` 保障 Vitest 测试隔离，并在无 WebGL2 的 `happy-dom`/无头环境下优雅降级。

### 5.2 四平面光学层叠拓扑

1. **Plane 0 — 全窗背景舞台（`#apogee-bg-stage`）`[Implemented; WE 规划于 M2]`**：
   - 由 `packages/plugins/wallpaper` 独占管理（`position: fixed; inset: 0; pointer-events: none; contain: strict; isolation: isolate; transform: translateZ(0)`）。
   - 承载 5 类 Stage 源之一：`StaticImage`、`VideoLoop`（`<video>` 硬件解码）、`WallpaperEngine`（烘焙/实时，M2）、或统一的净室 **`AuroraRipple`** 单上下文 WebGL2 多遍舞台（Pass 1：线性光 + 3 通道 TPDF 抗断层底部地平线体积极光；Pass 2：`128×56` 3D 透视粒子点阵波浪海，支持 4 槽点击扩散环与阻尼指针微澜；Pass 3：基于 CFL 稳定 2D 阻尼波动方程的 HiDPI 等宽字符矩阵图集，与底部极光耦合照亮并在无变化帧上实现零 CPU / 零上传 `cellData` 脏跳过，提供 Canvas 2D 回退），支持独立 `AuroraFrameRate` 档位（默认 `native` 原生满刷 / `60` / `30` FPS，聚焦静止期不降频）、`MotionTier`（`reduced`/`off` 静态帧）与 `PerfGovernor` `0 FPS` 硬停帧。
2. **Plane 1 — Region A L 形柔光玻璃（`#apogee-region-a-glass`）`[Implemented]`**：
   - 覆盖**顶部标题栏 + 左侧导航栏**的单一全窗 L 形柔光玻璃表面（`shape: 'l-panel'`、`orientation: 'top-left'`、`innerCornerRadius: 12`、`cornerRadius: 0`、`skipFilterSdfClip: true`，直接使用锐利 CSS `clip-path: path(...)` 替代低分 Valve-SDF 裁切贴图）。
   - **窗口外缘开放裁切（`openEdges`）、有符号 `armWidthPx` 连续收起与 `1:1` 内界高精光学**：在 L 形面板上启用 `openEdges: { top: true, right: true, bottom: true, left: true }`（收起侧边栏退化为顶部栏 `rect` 时启用 `{ top: true, right: true, left: true }`，无标题栏纯侧边栏时启用 `{ top: true, bottom: true, left: true }`），使贴合窗口外框的四条边表现为被视口裁切的平面，**彻底抑制**外缘玻璃倒角折射、边缘光带、镜面高光与 WebGL2 点光源边缘光；仅在 Region A ↔ Region B 内部交界（侧边栏右缘、12px 270° 内倒角、标题栏底缘）通过严格不相交的 `1:1` 三瓦片 SVG 掩膜（`fillet + horizStrip + vertStrip`，以 `feComposite[operator="arithmetic"][k2="1"][k3="1"]` 无缝拼接）、局部 `1–2 px/texel` 内缘折射/透镜采样与单侧开放边 `minBar` 解锁（以 `max(0, armW)` 兜底并对开放外缘翻倍，令 L 面板与收起后的顶部栏光学参数完全一致、开关侧栏无跳变）呈现全强度边缘背景响应。当侧栏对应外背边处于 `openEdges`（`top-left`/`bottom-left` 为 `left`，`top-right`/`bottom-right` 为 `right`）时，显式有符号 `l-panel.armWidthPx` 绕过 `armWidth` 的 `(0, 1]` 比例简写并合法延伸至 `-innerCornerRadius`，使 `buildShapeClipPathData` 轮廓绝不自交（仅在视口内暴露剩余内倒角宽度 `max(0, armW + innerR)`）、离屏垂直臂参数化瓦片干净钳位于滤镜边距内（全程 `0` 次 PNG 编码且复用同一 `filterId`），并将有符号 `armW` 直接传入解析 GLSL `evalLPanelSdf`，令 Region A 侧栏与内倒角连续无跳变滑出屏幕后再于静止态切换为收起顶部栏 `rect`。
   - 严格锚定在 **Region B（中央对话画布）之下**，确保对话滚动与流式输出永不触发 Region A 玻璃失效重绘。
   - **Region B 贴边几何**：通过 `--card-gap: 0px` 使 Region B 紧贴窗口右侧与底部，并干净移除其原生 `0.5px` `--card-edge` 发丝边框（`--card-edge: transparent` / 抑制 `[data-main-content-body]::after` 边框），仅在 Region A 与 Region B 交界处留下唯一锐利的 `12px` 270° 内倒角；同步透底化 Region A 内不透明宿主结构色块（`bg-sidebar`、`shell-canvas` 顶角簇、行悬停渐变遮罩），令 Plane 0 背景自然穿透 Region A 玻璃。
3. **Plane 2 — 原生 Antigravity DOM 柔光玻璃表面与 Shadow DOM 控制台 `[Implemented]`**：
   - 100% 保留原生几何尺寸、圆角与布局节奏，并严格守住**零嵌套柔光玻璃不变量**（结构约束 + 运行时祖先守卫）。全部 Plane 2 表面统一采用**叶级背板（Leaf Backing Plate）**（`position: absolute; inset: 0; z-index: -2; pointer-events: none`），承载于非 Backdrop Root 的局部层叠上下文容器（`isolation: auto; overflow: visible`，原生 `z-index: auto` 时自动补齐 `z-index: 0`）之内，令 SVG `backdrop-filter` 玻璃背板（`z-index: -2`）及其紧邻的 `local-underlay` 点光源画布（`z-index: -1`）严格处于**玻璃之上、所有 UI 文字/光标/图标及更高层级宿主控件（如滚动到底部 `↓` 按钮、Tooltip）之下**。单轴超出上限的宽/高圆角矩形表面（如 Prompt 输入框、长用户消息气泡）将 `b_rim_mask`、`b_spec_mask` 与 `gpm_1..K` 分解为 3 块严格不相交的 `1:1` 边缘瓦片（`cap + 2×H / W×2 midStrip + cap`），双轴超限的大型面板（如 Console 抽屉、Overview 面板）采用 8 瓦片 `1:1` 环形边框分解（4 块 `1:1` 圆角盖帽 + 4 条直边带，省略零值内芯），均以 `feComposite[operator="arithmetic"][k2="1"][k3="1"]` 无缝合并，确保圆角弧段恒定 `1:1` 像素精度：
     - **扁平化单层 Prompt 输入框**：将 Antigravity 原生双层输入框扁平化为匹配外层轮廓的单一 `.surface-composer-card` 柔光玻璃叶背板宿主；隐藏原生 `holiday-frost-overlay`；偏移适配 `holiday-snow-overlay` 贴合扁平化上缘；在新建对话（无上下文）视图下，设备/项目选择条以独立紧凑左对齐的柔光玻璃胶囊悬浮于积雪层与输入框上方，且**不做任何 DOM 重挂（零 DOM Reparenting）**以确保 React 协调安全。
     - **用户消息气泡**：采用合成器锁定 SVG 柔光玻璃叶背板（外层气泡开放 `overflow: visible` 以保留完整外扩微光，内层 `[data-testid="user-message-content"]` 保留原生 `max-h-[9em] overflow-hidden` 文本裁剪），配合滚动祖先 `isolation: auto` 解锁 backdrop-root、共享 `IntersectionObserver` 视口剔除（`rootMargin: '260px 0px'`）、精确边界 `<filter>` 尺寸与 `4px` 量化 `SdfMapCache` PNG 复用（`sizeQuantization: 4`）以及 `rAF` 合并的 `ResizeObserver` 更新；助手回复保持平铺在 Region B 上。
     - **Overview 面板**：强制执行 `single` vs `cards` 互斥 —— 仅允许外层面板或内部卡片之一启用柔光玻璃，绝不双层嵌套。
     - **Model Picker + `Thinking effort` 子菜单、权限选择器与 Context Viewer**：所有菜单与 Base UI 弹出层统一使用叶级背板（`isolation: auto; overflow: visible`），使作为 DOM 子节点渲染的 `Thinking effort`（及三级 Context Window）子菜单免受裁切、不破坏 `position: fixed` 包含块，并保持非嵌套柔光玻璃兄弟关系。
     - **弹出层零闪烁首帧挂载、方向来源零过冲弹簧与无 Backdrop Root 淡入淡出转发**：由于任何祖先节点一旦处于 `opacity < 1` 或 `will-change: opacity` 即会触发 Chromium Backdrop Root、导致子级叶背板 `backdrop-filter: url(#...)` 失效，由 `HostAdapter.collectPopupFadeHosts()` 与 `theme-optics` 将弹出层动画宿主（Overview `single`/`cards` 外层宿主、菜单、Popover 及紧邻的 Portal 动画包装器）锁定为 `opacity: 1; transition-property: transform; will-change: auto`，对无内联 Floating UI 定位变换的宿主接入 `@apogee/motion` 临界阻尼 `linear()` 弹簧（弹出层 `snappy` `230ms` / Overview `smooth` `320ms`，等比 `scale(0.975)`/`scale(0.98)` + 方向 `side` 微滑，非对称快退场 `115ms` / `165ms` 并完整保留 Base UI `transitionend` 卸载生命周期），并将同步透明度过渡转发至非嵌套直接子节点（叶背板 + 局部点光源 + 内容节点）；结合 `MutationObserver` 微任务同步快路径（`HostAdapter.hasPopupMutation()`）与完整 `MotionTier`（`precision` / `reduced` / `off`）三档降级，实现弹出控件从 `t = 0ms` 起全程柔光玻璃平滑进退场。
     - **Shadow DOM Apogee 控制台（`.ap-rail`）**：隔离于 Shadow DOM（`#apogee-console-host`）内；`.ap-rail`（`isolation: auto; overflow: visible`）依次承载 `.ap-rail-glass-plate`（`z-index: -2`）、`local-underlay` 点光源画布（`z-index: -1`）与 `.ap-rail-inner`（`z-index: 0; overflow: hidden`），由 `@apogee/ui-kit` 的无 Backdrop Root `createPresence` 驱动进退场（`smooth` `320ms` 入场 / `165ms` 非对称退场，支持中途重开无缝折返且不重建滤镜），配合 `createGlidingIndicator` 滑动胶囊/Tab 指示条、临界阻尼开关与 `Motion` 三档切换器；`SvgGlassFilterEngine` 按 `TreeScope`（`el.getRootNode()`）在对应 `ShadowRoot` 内独立挂载并引用计数管理隐藏 `<svg><defs>`（`data-apogee-owned="1"`）。
     - **悬浮圆形与胶囊操作按钮（`role: 'floating-button'`）**：主对话滚动跳转按钮（`.agy-scroll-bottom`，涵盖主窗与子代理窗格的 `↑` 回顶与 `↓` 回底按钮）与 Swarm 的 `#jump-latest`（`↓ Latest`）胶囊按钮采用 `leaf-plate` 柔光玻璃，通过 `data-apogee-floating-btn-hidden` 与定向按钮属性观察器将透明度过渡转发至直接子节点（锁定宿主 `opacity: 1`，杜绝原生 `opacity-0` 切换产生 Backdrop Root 闪黑，且隐藏态零 GPU 开销）。
     - **Swarm 子面板有界卡片与蜂巢六边形柔光玻璃**：在本地跨源 Swarm 子面板（`plugin://`）内，`theme-optics` 仅在存在活跃柔光玻璃目标时惰性获取共享 `SoftGlassEngine`（保持非 Swarm 或空子面板零 WebGL2 上下文），仅对有界 Swarm 卡片（`.o2-goal`、`.o2-prog`、`.o2-run`、`.o2-stall`、`.o2-th`、`.o2-lead`、`.o2-card`、`.o2-reel`、`.hv-card`、`.gif-modal-card`、`.toast` —— 严格排除无界列表 `.feed .msg` / `.o2-mrow` 与嵌套子节点）挂载 `leaf-plate` 柔光玻璃，并通过带稳定语义键的 `initialHeightPx` / `initialWidthPx` 支持跨子树重绘的 `SmoothHeight` 平滑折展；针对 Swarm 图谱蜂巢（`.hv-stage`），`@apogee/soft-glass` 新增一等 **`hexagon`** 几何形态（`flat-top` / `pointy-top` 精确解析欧氏 SDF、保形圆角六边形 SVG 路径、同半径细胞共享单一池化 `<filter>` 与 WebGL2 `uShapeKind == 4` 指针点光源），以自有兄弟层严格挂载于 `.hv-svg` 之后（`z=0` 六边形玻璃层 → `z=1` 方案 A 内缩 `~4.5px` 保形圆角六边形翡翠绿任务进度光丝、未完成暗槽、`~5–8%` 内部语义微染与强调色选中外晕 → `z=2` 原生 `.hv-svg` 文本/连线/点击命中 → `z=3` `.hv-bees` 像素蜜蜂），并硬性受限于 `mode !== 'tiny' && 1 <= cells <= 19 && R >= 36px`。
     - **柔光玻璃上的高亮强调项**：位于 Region A 内的侧边栏活跃对话行与 `+ New Conversation` 按钮严格保持**平铺半透明强调填充 + 原生内嵌发丝边框**（绝不嵌套柔光玻璃）。
4. **Plane 3 — 下沉原生层叠 WebGL2 `GlassPointLightEngine` `[Implemented]`**：
   - 将指针点光源从全局顶层彻底下沉至**每块玻璃自身的「玻璃之上、文字与上层控件之下」**（Apogee 运行时 `document.body` 上**零**顶层 `z-index: 2147483009/2147483010` 覆层画布；独立 `'overlay'` 模式仅保留给库级调用者惰性启用），从根本上消除光晕压盖原生控件与文字抗锯齿发粗/发虚问题：
     - **Plane 1 根级底层（`pointLightLayer: 'root-underlay'`）**：紧跟 `#apogee-region-a-glass` 之后在 `z-index: -1`（严格位于 `#root` `z-index: 0+` 之前）挂载**单一**全视口 WebGL2 画布（`sg-point-light-root-overlay`，`mix-blend-mode: normal`），执行与 Plane 2 / Console **完全一致的单遍 `uRenderRole == 3` 预乘硬件叠加着色器**（彻底消除 `color-dodge` 在纯黑/亮灰背景下的明暗反转差异、减少 1 个全屏 WebGL2 上下文、零 `backdrop-filter` 失效且彻底隔绝侧栏/标题栏文字与悬浮 Tooltip）。
     - **Plane 2 与 Shadow DOM 局部底层（`pointLightLayer: 'local-underlay'`）**：由**全局唯一 1 个离屏共享 WebGL2 渲染器**（绝不触碰 Chromium 8–16 个 WebGL 上下文上限）以单遍 `uRenderRole == 3` 预乘硬件叠加模式（`mix-blend-mode: normal`，`RGB > 0, A = 0` —— 绝不触发非根层叠上下文内 Blink 的 `kIsolateCompositedDescendants` 隐式 Backdrop Root 破坏 `backdrop-filter`）同步 GPU-to-GPU 拷贝至仅处于光标半径内的 1–3 块面板的兄弟 `<canvas class="sg-point-light-local">`（`z-index: -1`，离场即 `display: none` 零合成器开销）；所有上层控件（`↓` 滚动到底部按钮、Tooltip、菜单、模态框）自动通过 Chromium 原生 DOM 层叠顺序实现像素级精确遮挡。
   - 默认运行锁定物理参数的 **`prism-sectoral`** 物理核，由 `softGlass.masterIntensity`（`0.0..=3.0`，默认 `1.08`）、`softGlass.pureWhiteLight`（纯白柔和光源覆写开关）以及当前统一 `theme.colorScheme` 的 6 色标扇区光谱（内置主题或媒体自适应 `AdaptivePalette.lightStops`，`< 1 ms` 重建 `256×16` 扇区 LUT）共同驱动。
   - **全形态解析 GLSL SDF、统一局部 `(dn, dt)` 3D 准直、内部 TIR 导光与 4× RGSS 外扩微光**：在 WebGL2 片元着色器中逐像素解析计算 `rect`（`uShapeKind == 3`）、`hollow-rect`（`uShapeKind == 1`）、`l-panel`（`uShapeKind == 2`，支持开放背边有符号 `armW` 低至 `-innerFilletSpan`）与圆角正六边形 **`hexagon`**（`uShapeKind == 4`，`flat-top` / `pointy-top`）的精确 SDF、外法线与 `uOpenEdges`；在 `root-underlay` 与 `local-underlay` 两条管线中对**全部形态**（`l-panel`、`hollow-rect`、`openEdges`、`rect`、`hexagon`）统一绑定 `uCollimation`，并以形状与尺寸无关的局部 `(dn, dt)` 3D 抬升准直模型（`colLever = uCollimation * uLightZ * 0.85`）彻底取代依赖卡片尺寸的中心向量，搭配各向异性 3D 越边峰桥接（`sigN`/`sigT`）、`uLightInside` 门控的近缘玻璃内部全反射导光、局部对边偶极反射 `rimOpp` 与抑制迎光面自暗化的统一 `orthBell`（`1 - smoothstep(0, 12, dn)`），实现跨平面严格光学对称、零对边串光、零缩放跳变与零 45° 内角割迹跳点；并在轮廓 $\pm 3\text{px}$ 窄带启用 4× RGSS 解析超采样、`peakD = 0.85` / `fwidth` 抗锯齿与 `6px` 纯色外扩微光（`uQuadPad = 6`），在 `dpr = 1.0` 下彻底消除圆角光照锯齿。
   - **OS + DOM 双源统一指针追踪、跨分割线子面板桥接与 `0 FPS` 静止休眠**：在 `primary` 与 `sub-panel` 两侧均由 `@apogee/kernel` 的 `HostPointerHub` 统一驱动（`setExternalPointerControlled(true)`，零重复 DOM 监听、彻底移除旧 `window.blur` 熄灭）。主工作台侧在 `0ms` 捕获阶段 DOM `pointermove` 与 `apogee-daemon` 只读 OS 窗口指针流（`HostPointerTracker` -> `watch` 合并通道 -> `ServerMessage::HostPointerMoved`，无主窗 `0 Hz` 休眠、静默 `30 Hz`、活跃位移 `120 Hz` 差量推送；Windows Win32 FFI 已落地，macOS/Linux 原生探针缺口见 [CROSS_PLATFORM.zh-CN.md](./CROSS_PLATFORM.zh-CN.md)）之间无缝仲裁，并由 `theme-optics` 将坐标投影到缓存的可见本地 `plugin://` / `vscode-webview://` / `webview://` iframe 视口内（`520px` 邻域内向精确 `targetOrigin` 发送 `apogee:subpanel-pointer`）；子面板侧由 `installSubPanelPointerBridgeListener` 严格校验 `ev.source === window.parent` 后写入 `HostPointerHub.setBridgedPointer()`（保留局部 DOM 优先权，同时允许跨分割线负 `x` 坐标，使光标靠近主窗口右分割线时无缝照亮 Swarm 左缘卡片与蜂巢）。自动屏蔽进入 `-webkit-app-region: drag` 标题栏、Swarm 跨源 `<iframe>` 与内置浏览器 `WebContentsView` 时的虚假 `pointerleave`/`mouseout`，支持窗口未聚焦悬停点亮，并通过指数阻尼（`damping: 18`）在光标趋稳、移出窗口或 `hidden`/`motion: off` 挂起时自动取消 `requestAnimationFrame`（`0 FPS`）。

#### 参数化不变瓦片动态缩放管线与可复用 `SmoothHeight` 高度过渡原语 `[Implemented]`
为在持续拖拽分栏、侧边栏滑动、窗口缩放及容器高度变化期间维持原生 180Hz 流畅度，同时**零视觉妥协**（缩放每一帧均完整运行 100% 全量柔光玻璃 SVG `<filter>`，零代理层、运动期零 `toDataURL` 编码）：
- **参数化尺寸无关瓦片全量柔光玻璃 SVG `<filter>`（`SdfMapCache` + `SvgGlassFilterEngine`）**：彻底抛弃缩放期降级代理与逐尺寸重编码 PNG SDF 贴图（`canvas.toDataURL`），改由 `SdfMapCache` 按圆角曲率/光学参数/分桶而非 `(width, height)` 构建**尺寸无关的参数化瓦片包**（`getParametricRimMaskPack`、`getParametricSpecularMaskPack`、`getParametricGpuRefractionPack`、`getParametricRimLensingPack`，配套 `computeParametricMaskCap`、`computeParametricWedgeBucket`、`computeGpuShellRatios` 与 `resolveParametricLayoutMode`）：
  - **5 种参数化布局模式**：`rect-2d`（8 瓦片圆角盖帽 + `2px` 直边带，覆盖 Overview、菜单、弹出层、Console、Prompt 输入框与多行用户消息气泡）、`rect-1d-x`（3 瓦片水平盖帽 + `2px` 中带，覆盖单行用户消息气泡与设备/项目胶囊在横向分栏拖拽时的定高缩放）、`rect-1d-y`（3 瓦片纵向盖帽 + `2px` 中带）、`l-panel-open`（3 瓦片 `fillet + horizStrip + vertStrip` 锚定 `'arm'` 与 `'start'`/`'end'`，覆盖 Region A 侧栏滑移与窗口缩放），以及 `rect-single-edge`（单瓦片拉伸边带，覆盖收起态 Region A 顶栏/纯侧栏）；不适用形态（`hollow-rect`、闭合 `l-panel`、极小 `< 2*cap + 2` 块、`'displacement'` 模式）自动无感回退至静态滤镜构建。
  - **代数尺寸不变性与零编码原地变更**：由于 `maxShift` 在 GPU 折射壳层权重 `((wTotal - ratio[s-1]) / (ratio[s] - ratio[s-1]))` 中代数约去，且每块瓦片均携带 `'start' | 'end' | 'arm'` 锚点元数据（`ParametricRectSpec`），独占持有（`refCount === 1`）同一结构桶参数化 `<filter>` 的表面在缩放时仅原地更新 `<filter>` / `<feImage>` / `<feOffset>` / `<feComposite>` / `<feGaussianBlur>` 坐标与位移属性（`~0.1 ms` JS、**`0` 次 `toDataURL` 编码**、**复用同一 `filterId` 与 DOM 节点**、`parametricActive: true`、Chromium GPU `SkImage` 显存 100% 命中）。
  - **绘制前同步 `ResizeObserver` 快路径、Copy-on-Mutate 池化隔离与防碰撞重键**：在 W3C 事件循环中 `ResizeObserver` 严格执行于 WAAPI 布局之后、浏览器绘制之前，独占兼容参数化滤镜直接在此阶段同步原地变更，实现相对 `SmoothHeight` 与分栏拖拽的真正 `0` 帧滞后；多表面共享滤镜（`refCount > 1`）走 Copy-on-Mutate 隔离（复用热缓存参数化瓦片包、`0` 次 PNG 编码，绝不污染静止兄弟）；原地重键遇到已被活跃表面占用的目标池键时自动转入 `unpooledParametricEntries` 隔离直至释放。`GlassPointLightEngine` 将 `local-underlay` 与 `root-underlay` 画布直接紧贴背板之后锚定，零代理兄弟节点。
- **仅挂在用 `<defs>`、单例共享 `ResizeObserver`、离屏 `O(1)` 短路与帧合并点光源**：闲置滤镜（`refCount === 0`）即刻从活跃 SVG `<defs>` DOM 中摘除但保留于 JS LRU `Map` 热缓存（将常驻 SVG DOM 节点由 ~7,700+ 骤降至仅在用表面，令 `querySelectorAll` 与 `PerfGovernor` 保持高速）；同 `Document` 所有表面复用唯一 `ResizeObserver`；视口外已剔除表面（`culledByViewport === true`）缩放时走 `O(1)` 短路（零 DOM/样式/WebGL 开销）；`GlassPointLightEngine.beginBatch()`/`endBatch()` 将单帧内多表面尺寸变更合并为最多 **1 次延迟 `rAF` 绘制**且尺寸变更不再置脏 `orderDirty`/`ancestorsDirty`；`HostAdapter` 拆分 `getRegionAResizeTargets()` 与 `getAuxSplitResizeTargets()`，使右侧辅助栏拖拽完全跳过全页 12 个采集器扫描，左侧栏滑移通过单次零编码 `updateGeometry` 原地完成 Region A 更新。
- **可复用速度继承 `SmoothHeight` 高度平滑原语（`@apogee/soft-glass` 导出，由 `@apogee/motion` 驱动）**：
  - **API 与契约**：`attachSmoothHeight(element, { perceptualMs?, durationMs?, easing?, minDeltaPx?, maxWidthDeltaPx?, clipMode?, motionTier?, disabled?, initialHeightPx?, initialWidthPx?, onAnimationStateChange? }) -> SmoothHeightHandle`（提供 `setDisabled`、`setMotionTier`、`reset`、`isAnimating`、`dispose`）。零 `MutationObserver`（复用按 `Document` 共享的单一 `ResizeObserver` + 被动捕获 `input`/`click` 监听实现飞行中无缝重定目标；可选 `initialHeightPx` / `initialWidthPx` 支持 Swarm 概览可折叠卡片等跨子树重绘场景的丝滑衔接）。
  - **零过冲速度继承 WAAPI 与布局盒测量**：默认采用 `@apogee/motion` 临界阻尼 `morph` `linear(...)` 弹簧（`210ms` 感知 / `280ms` 结算，$\zeta = 1.0$），飞行中途被打断时由解析闭式解计算当前高度与瞬时速度 $v(t)$ 并现场编译速度继承的零过冲续接 `linear(...)` 曲线（全程零 JS `rAF` 循环）；严格读取布局盒尺寸（`borderBoxSize` / `offsetWidth` / `offsetHeight`，扣减 `content-box` 纵向 padding/border），静止时 `height: auto` 零篡改，`dispose()` 或非 `precision` 动效档位（`reduced`/`off`）时零属性与内联样式残留。
  - **防误触守卫与裁切模式**：宽度同步变化（分栏/窗口拖拽）时立即取消动画实现 `0ms` 1:1 跟手；自身或任意祖先携带 `data-starting-style`、`data-ending-style` 或 `data-apogee-popup-phase="starting"|"ending"` 时自动抑制以避开弹出层进退场；天然与 `SvgGlassFilterEngine` 的绘制前同步参数化 `ResizeObserver` 快路径衔接（并在 `!animating` 落地时同步最终 `SurfaceHandle.updateGeometry` 与点光源坐标）；提供 `'composer-flex'`（底部锚定 Prompt 输入框）、`'overflow-clip'`（无 Backdrop Root 临时 `overflow: clip`，用于菜单/弹出层与 Overview 面板）与 `'none'` 三种裁切模式。**后续所有可折叠或多行动态高度的柔光玻璃容器均必须直接复用 `attachSmoothHeight`，禁止重复造轮子。**
- **共享零过冲动效引擎（`packages/motion` / `@apogee/motion`）`[Implemented]`**：
  - 纯 TS 零第三方依赖共享包，提供 `spring.ts`（$\zeta \ge 1.0$ 闭式解、向心初速零过冲钳位、RDP CSS `linear()` 编译器、规范 `SPRING_PRESETS`/`CUBIC_PRESETS`）、`tokens.ts`（Light/Shadow DOM Token 样式表与系统 `prefers-reduced-motion` 解析）、`driver.ts`（共享 `0 FPS` 自动休眠 `SpringValue`/`SpringGroup` 与 `PerfGovernor` 挂起联动）、`presence.ts`（无 Backdrop Root 柔光玻璃显隐状态机）、`layout-morph.ts`（`createGlidingIndicator` 滑动指示器与纯合成器 FLIP / `animateListReorder`）、`detent.ts`（单调磁吸档位场与松手弹簧，直供 M3 Effort 滑块）及 `data-motion.ts`（`createAnimatedNumber`、`createSmoothCaretFollower`、封顶 `computeStaggerDelayMs`）。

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

1. **`HostAdapter`（`packages/kernel/src/host-adapter.ts`）`[Implemented]`**：全仓唯一的 Antigravity DOM 选择器真源（Region A L 形外框与壳体透底目标、Region B `--card-gap: 0px` 与 `--card-edge` 发丝边框移除、扁平化 Prompt 输入框 `.surface-composer-card` + 节日覆层 + 新建对话设备/项目胶囊、用户消息气泡 + 滚动祖先 `isolation: auto` 解锁、Overview 面板、Model Picker 与 DOM 子菜单、权限选择器、Context Viewer、侧边栏高亮目标、标题栏 `A` 锚点）、Apogee 自有节点排除（`[data-apogee-owned="1"]`）、同源 `<iframe>` 发现、`inspectDiagnostics()` 实机诊断，以及宿主原生几何/字体 Token 采样镜像（发布 `--ap-host-*` 供 Shadow DOM 继承）。
2. **`DomEventHub`（`packages/kernel/src/dom-hub.ts`）`[Implemented]`**：全局唯一 `ResizeObserver` 结合 rAF 分批 `getBoundingClientRect()` 返回真实视口坐标（并监听 `window.resize`）、支持完整选项并集（保留 `attributeOldValue`/`characterDataOldValue`/`attributeFilter` 并在扩权时干净重挂）的容器级 `MutationObserver` 复用槽，以及单帧 `read()` → `write()` 分批调度。
3. **排版与外置本地字体（`theme-optics` + `LocalFontLoader` + `/fonts/*`）`[Implemented]`**：等宽与遥测首选 **`Maple Mono`**（强制 `tabular-nums`）；Win/Linux 在 `Google Sans` 后补充 **`Noto Sans SC`（优先 VF）**，macOS 保留系统原生 **`PingFang SC`**；预留 `Noto Serif SC`（VF）、`Instrument Serif` 与 `Crimson Pro`（VF）；可选本地字体包存放在 `~/.config/apogee/fonts/` 经流式 `/fonts/*` + JS `FontFace` API 加载（严禁 `rust-embed` 内嵌 10–30 MB CJK 字体）。
4. **像素伴侣（`packages/plugins/mascot`）`[Stub -> M3]`**：独立 `OffscreenCanvas` Worker / `<canvas>` 通过 `DomEventHub` 视口坐标锚定输入框上方，繁忙/失焦 `0 FPS` 停帧。
5. **宿主汉化（`packages/plugins/host-i18n` + `@apogee/kernel/host-locale`）`[Implemented]`**：全新安装默认跟随操作系统语言（`i18n.enabled = true`、`i18n.locale = "auto"`、`localizeSwarm = true`）并对 `locale` 执行严格 BCP-47 安全清洗。在 `Primary` 主工作台通过零混淆名依赖的结构化发现定位 Antigravity 内置 React `useSyncExternalStore` `i18n` 控制器（零 `app.asar` 修改、零宿主存储写入），同源拉取宿主官方 `/i18n/<locale>.json?v=...` 29 语言完整词典并无损桥接 `window.chrome.i18n` 与语言快照（保持原生设置页语言入口隐藏，方案 B）；一旦未来官方开启 `enable-i18n`（`officialEnabled === true`），Apogee 自动退让并隐藏控制台语言控制、全程跟随官方语言。Apogee 自有界面（控制台 + `SubPanel` Swarm UI 容器剪枝 `WeakMap` 译者，跳过 `.msg-body`/`.md`/代码块/Monaco/输入区）内置 `zh-CN`/`zh-TW`/`en` 词典，其余宿主语种统一回退为英语；`theme-optics` 与 `console` 监听 `html[lang]`，在 React 切语言重挂载后自动无缝重绑柔光玻璃与标题栏 `A` 按钮。
6. **被动本地遥测（`crates/apogee-telemetry`）`[Stub -> M3]`**：严格只读本地采集（本地宿主状态/日志只读快照或经 `HostAdapter` 的被动 DOM 读取 —— 严禁写锁宿主 SQLite，严禁使用 `Network.*` CDP）。
7. **原生嵌入式标题栏触发按钮与 Shadow DOM 柔光玻璃控制台（`packages/plugins/console`）`[Implemented]`**：在 Antigravity 标题栏右侧操作组中嵌入单字母 `A` 图标按钮（`-webkit-app-region: no-drag`，对齐原生 `28×28px` 圆形按钮样式，位于 `⋮` / Overview 开关最右侧，并通过 `HostAdapter` 锚点定位与 `DomEventHub` 变更重挂在新建对话视图保持存在，仅在锚点缺失时降级为 `no-drag` 固定按钮）；Console 抽屉 `.ap-rail` 隔离于 Shadow DOM 内，经共享 `@apogee/soft-glass` 引擎（ShadowRoot 内按 `TreeScope` 挂载 SVG `<defs>`）呈现 柔光玻璃，提供统一 6 主题 + `跟随背景` 色卡面板（非媒体背景时提供无障碍 `aria-disabled` 提示与一键跳转舞台引导）、极简点光源控件（`masterIntensity` 与 `pureWhiteLight`）、5 源背景选择器（含 Wallpaper Engine 烘焙/实时子模式）、排版与汉化设置，并在卸载时零残留移除全部注入节点。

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
