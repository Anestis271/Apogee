# Apogee（远地点）架构与协议规范

> [English](./ARCHITECTURE.md) | **简体中文**
>
> **净室规范 · MIT 开源协议 · 跨平台（Windows / macOS / Linux）**
>
> **实现状态说明**：文档各章节与拓扑组件均显式标注 `[Implemented]`、`[Stub]` 或 `[Planned M1/M2/M3/M4]`，严格区分当前已实现代码与 Milestones 1–4 目标架构。

---

## 1. 不可妥协的架构原则与红线

1. **100% 净室 MIT、纯本地离线优先**：零第三方 AI API（不做 Thought Translator、Prompt Suggester、Prompt Enhancer、外发 LLM 代理或 API Key 仓库）。严禁复制任何 GPL-3.0/GPLv2 代码或资源（亦不随包打包 GPL 编译版 `ffmpeg` 等外部二进制）。
2. **零运行时编译器**：全部 TypeScript、SolidJS 与 CSS 资产均在构建期预编译（Vite + Lightning CSS），通过 `rust-embed` 内嵌进 `apogee-daemon` 并配合 `ETag` 缓存。
3. **双边界解耦**：
   - **操作系统级进程隔离**：重型媒体、壁纸与取色工人（`apogee-wallpaper`）作为独立 OS 子进程由 `apogee-daemon` 按需托管。关闭即不启动（`0 B` 内存、`0%` CPU）。
   - **渲染器内插件契约隔离**：每个前端功能都是 `packages/plugins/*` 下的独立模块，零跨插件 import，所有宿主交互严格收敛经由 `@apogee/kernel`（`HostAdapter`、`DomEventHub`、`PerfGovernor`、`GatewayModuleLoader`、`PluginRegistry`、`RpcClient`）。
4. **零宿主二进制补丁**：绝不修改 `app.asar`、绝不改写宿主二进制文件、绝不以写模式打开宿主 SQLite；仅通过本地回环 CDP（`127.0.0.1` + `--remote-debugging-port=0`）挂载。
5. **静态架构边界门禁（`node scripts/check-boundaries.mjs`）`[Implemented]`**：
   - **零**跨插件引用（覆盖静态 `import`、动态 `import()` 以及相对路径跨插件穿透如 `../../other-plugin`）。
   - **零**泄露宿主选择器（`data-testid=` / `.agy-` 仅允许出现在 `packages/kernel/src/host-adapter.ts`，覆盖 `packages/` 下全部生产 `.ts` / `.tsx` / `.css`）。
   - **零**野生 `new MutationObserver`（仅允许出现在 `packages/kernel/src/dom-hub.ts`）。
   - **零**不安全 HTML 写入槽（`innerHTML` / `outerHTML` / `insertAdjacentHTML`，满足 Trusted Types 与 XSS 安全约束）。
6. **零视觉性能污染**：
   - 严禁将实时 `backdrop-filter` 挂在高频滚动的对话容器或包含数十条元素的完整列表上。对极少数可见的 Zone C 高层卡片与用户消息气泡（通常 1–4 项，助手回复平铺在 Zone A 上）启用实时 `surfaceBlurPx` 仅允许在满足**反嵌套与有界气泡模糊规则**时生效（即 Plane 1 `#apogee-plane-well` 通过 `wellBlurPx === 0` 移除自身 `backdrop-filter` 或由 Milestone 2 预烘焙/降采样模糊处理 Plane 1，避免双重实时模糊嵌套），且在 `BlurStrategy::Flat` 或 `surfaceBlurPx === 0` 下必须退化为纯 `surfaceOpacity` 半透明色罩。
   - 严禁在渲染主线程读取视频/画布像素（禁用 `getImageData`），严禁高频定时动画修改 `:root` CSS 变量。
   - 动态背景（视频、WE、引导页光效、字符海波纹）与像素伴侣默认在 `PerfGovernor` 进入 `streaming`、`scrolling`、`blurred` 或 `hidden` 时降至 `0 FPS`（覆盖开关语义见 §4）。

---

## 2. 系统拓扑

```text
┌───────────────────────────────────────────────────────────────────────────┐
│  apogee-daemon（单 Rust 二进制 · 约 8–15 MB RSS · <10 ms 冷启动）          │
│  ├─ apogee-cdp        [Implemented]: 多目标发现（Primary + SubPanel）、    │
│  │                      Browser-WS 扁平挂载、<1.5 KB boot、零残留卸载     │
│  ├─ axum 回环网关      [Implemented]: 127.0.0.1:0、256-bit CSPRNG Token   │
│  │    ├─ GET /assets/*    （ETag 缓存内嵌 ESM / CSS）                     │
│  │    ├─ GET /fonts/*     [Planned M1]（外置本地 VF 字体流式服务）        │
│  │    ├─ GET /ws          （认证 JSON RPC + Shutdown 广播）               │
│  │    └─ GET /media/file  （恒定 64KiB 流式 200 OK & 206 Range）          │
│  ├─ apogee-protocol   [Implemented]: SSOT 配置与 RPC（ts-rs -> TS）       │
│  ├─ apogee-platform   [Implemented; OS 钩子 M2/M4]: 路径/原子写/RSS/路径  │
│  │                      安全守卫；后续 Win/macOS/Linux 安装器与原生钩子   │
│  ├─ apogee-telemetry  [Stub -> M3]: 被动本地只读额度与 Token 遥测         │
│  ├─ apogee-git        [Implemented; gix HEAD M3]: 纯 Rust Myers Diff      │
│  └─ WorkerSupervisor  [Implemented]: 按需拉起 / 销毁独立壁纸子进程        │
└───────────────┬───────────────────────────────────────────┬───────────────┘
                │ 本地回环 WS + HTTP                        │ Stdio JSON-RPC / 管道
                ▼                                           ▼
┌───────────────────────────────────────────┐ ┌─────────────────────────────┐
│  Antigravity Electron 渲染进程            │ │  apogee-wallpaper [Stub->M2]│
│  [主工作台 Primary + 独立子面板 SubPanel] │ │  ├─ 静态图 / 视频解析器     │
│  ├─ <1.5 KB Bootstrap（带 role 标记）     │ │  ├─ 纯 Rust OKLCH 取色引擎  │
│  └─ @apogee/kernel [Implemented]          │ │  ├─ 静态图单次预模糊烘焙    │
│       ├─ GatewayModuleLoader（CSP Blob）  │ │  ├─ WE 视频 / 场景捕获 +    │
│       ├─ HostAdapter（DOM + 几何真源）    │ │  │   交叉淡化循环烘焙       │
│       ├─ DomEventHub（RO+gBCR, 合并 MO）  │ │  └─ 实时捕获后端：          │
│       ├─ PerfGovernor（7 态状态机）       │ │       Win: WGC (windows-rs) │
│       └─ PluginRegistry（AbortController）│ │       Linux: linux-we/PW  │
│            ├─ theme-optics   (Tier 0)     │ └─────────────────────────────┘
│            ├─ console        (Tier 1*)    │
│            ├─ host-i18n      (Tier 1)     │  * 仅主工作台挂载；
│            ├─ telemetry-hud  (Tier 1* M3) │    独立子面板（Swarm UI、
│            ├─ effort-slider  (Tier 1* M3) │    Artifact Webview、OOPIF）
│            ├─ workbench      (Tier 1* M3) │    以轻量卫星模式仅挂载
│            ├─ omni-viewer    (Tier 1* M3) │    `theme-optics` + 可选
│            ├─ chat-mode      (Tier 1* M3) │    `host-i18n`。
│            ├─ wallpaper      (Tier 2*)    │
│            └─ mascot         (Tier 2*)    │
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

> **双层嵌套 OOPIF 评审门禁（Milestone 1）**：若真机联调确认 Swarm UI 或扩展 Webview 采用 `Target.getTargets` 不可见的双层嵌套 OOPIF，将白名单扩展至 9 方法（新增 `Target.setAutoAttach`）必须经过显式安全评审并强制满足：(1) `waitForDebuggerOnStart: false`；(2) 为 `CdpSession` 增加非 RPC 事件分发通道；(3) 在每条 `Target.attachedToTarget` 事件上先执行 `classify_target`，非白名单目标立即 `Target.detachFromTarget` 且绝不注入任何脚本。

### 3.2 多目标挂载与 Token 隔离 `[Implemented]`
- **目标发现**：`apogee-cdp` 同时解析 `DevToolsActivePort` 的端口与可选第 2 行浏览器级 WebSocket 路径（`/devtools/browser/...`），合并 `/json/list` 与浏览器级 `Target.getTargets`。
- **角色分类与严格 `localhost` 排除**：
  - `TargetRole::Primary`：明确宿主协议（`vscode-file://`、`app://`、`file://`）的主工作台 `page` 目标。
  - `TargetRole::SubPanel`：受信任的本地 `webview` / OOPIF `iframe` 目标（`vscode-webview://`、`webview://`、`plugin://`、`plugin:` 或可信宿主协议）。
  - **硬安全排除**：公网来源以及**任意未显式授权的 `http(s)://localhost:*` / `127.0.0.1:*` / `[::1]:*` 页面**默认一律拒绝，防止用户在 Antigravity 内置 `Browser` 面板打开第三方本地开发服务器时泄露 256-bit `sessionToken` 并经 `/media/file` 读取本地文件。本地 HTTP 联调仅允许通过 `APOGEE_DEV_HOST_ORIGIN` 显式授权单一严格回环来源。`devtools://`、`chrome://`、`chrome-extension://`、`about:`、`data:`、`blob:` 与 Apogee 自身网关来源永久拦截。
- **`SubPanel` 卫星模式**：注入带 `role: "sub-panel"` 的 `< 1.5 KB` bootstrap，仅挂载 `theme-optics` 与（当 `localizeSwarm` 开启时）`host-i18n`。
- **两级 CSP 回退**：
  - *一级回退（Implemented）*：`GatewayModuleLoader` 在原生 ESM `import()` 被阻断时自动降级为带 `X-Apogee-Token` 的 `fetch()` + 递归相对依赖（`./`、`../`）`blob:` 重写，具备并发循环导入防死锁与 `dispose()` 释放。*（bootstrap 自身对 `kernel.js` 的回退依赖 `kernel.js` 保持单 chunk 无外部共享依赖。）*
  - *二级兜底 — 零网络严格 CSP 子面板直推 `[Planned M1]`*：若沙箱 Webview 彻底封禁 `127.0.0.1` 的 `connect-src`/`ws:`，daemon 在超时未收到 `/ws` `Hello`（或收到 `Runtime.evaluate` 失败信号）后切换为**直推 CSS 模式**：通过既有扁平 CDP 会话使用 `document.adoptedStyleSheets`（`new CSSStyleSheet()`，无 `<style>` 标签，规避 `style-src 'nonce-...'`）注入样式，记录目标以便 `config_updated` 增量更新与退出清理，断网模式下默认停用动态 `host-i18n`（或仅推送静态精简词典）。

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
2. 经 `/ws` 广播 `ServerMessage::Shutdown`，所有在线内核立刻取消重连定时器并执行 `__apogeeTeardown()`；
3. 并行对全部已挂载目标执行 `Page.removeScriptToEvaluateOnNewDocument`、`Runtime.evaluate(__apogeeTeardown)` 与 `Target.detachFromTarget`（1.5 秒有界超时）；
4. 停止 `apogee-wallpaper` 子进程（退出后 `0 B` 残留）。

### 3.5 RPC、协议演进与配置迁移（`apogee-protocol`）
所有 Rust 结构体均派生 `Serialize`、`Deserialize` 与 `ts_rs::TS`（`cargo test -p apogee-protocol export_bindings` → `packages/generated-types`）：
- **客户端 → 守护进程（`ClientMessage`）`[Implemented]`**：`hello { window_id, kernel_version, surface_role? }`、`get_config`、`patch_config { patch }`、`activity_changed { state }`、`wallpaper_command { command }`、`request_diff { request_id, repo_root, file_path, base_text }`、`ping { seq }`。
- **守护进程 → 客户端（`ServerMessage`）`[Implemented]`**：`welcome`、`config_updated`、`wallpaper_state`、`telemetry_snapshot`、`diff_result`、`pong`、`error`、`shutdown { reason }`。
- **协议扩展 `[M1/M2]`**：`DualZoneMaterialConfig`（`theme.material`：`wellOpacity`、`wellBlurPx`、`shellOpacity`、`shellBlurPx`，外加向后兼容的 Zone C 参数 `surfaceOpacity` 默认 `0.72` 与 `surfaceBlurPx` 默认 `12`，以及 `blurStrategy`）、扩展 `StageSource`（`OnboardingAmbientGlow`、`CharacterSeaRipple`）、`PaletteId::Auto`、`AdaptivePalette { dark, light }`（经 `ServerMessage::AdaptivePaletteUpdated` 推送）与字体偏好配置。
- **Schema 迁移契约 `[Planned M1]`**：配置结构每层必须标注 `#[serde(default)]`，并在 `load_or_default_config()` 中提供 `schema_version` 迁移逻辑（如 `1 → 2`），确保版本升级平滑迁移而非静默清空用户配置。

---

## 4. `PerfGovernor` 7 态活动状态机与多窗口仲裁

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
| **Tier 2（`ambient`）** | `wallpaper`（全部 Stage 源）、`mascot`、`horizon-aura` | 按帧率上限 | 正常 | **强制停帧（`0 FPS`）*** | 可选低帧率 / 休眠提示 | **强制停帧（`0 FPS`）*** |

*\*默认策略在 `scrolling`/`streaming`/`blurred`/`hidden` 期间严格将 Tier-2 环境层挂起至 `0 FPS`；`WallpaperConfig`/`MascotConfig` 保留默认开启的 `pauseOnStreaming`/`pauseOnBlur` 开关仅供高级用户显式基准对比。*

- **多窗口聚合仲裁 `[Planned M1]`**：Antigravity 支持同时打开多个主窗口。`apogee-daemon` 必须按已连接主窗口的 `window_id` 维护独立 `ActivityState`，仅当**所有**活跃主窗口均请求暂停时才向全局 `apogee-wallpaper` 发送 `Pause`，绝不因副窗口失焦冻结前台活跃窗口。

---

## 5. 全窗 Stage、三层解耦材质与自适应取色 `[M1/M2]`

为同时支持 **Zone A（内容深池区）、Zone B（壳体框架区）与 Zone C（高层表面与卡片区）各自独立调节不透明度与模糊半径**，又保证滚动与高速流式输出零掉帧，Apogee 将 **Plane-1 几何互斥解耦背板** 与 **Plane-2 反嵌套有界 Zone C 表面** 结合：

1. **Plane 0 — 全窗背景舞台（`#apogee-bg-stage`）**：
   - `position: fixed; inset: 0; pointer-events: none; contain: strict; isolation: isolate; transform: translateZ(0)`。
   - 承载 6 类 Stage 源之一：`StaticImage`、`VideoLoop`（`<video>` 硬件解码）、`WallpaperEngine`（视频/烘焙/实时）、净室**原生引导页光效**、或净室**字符海波纹**（`OffscreenCanvas` Worker）。
2. **Plane 1 — 几何互斥 Zone A / Zone B 背板（`pointer-events: none`）**：
   - 作为 `#apogee-bg-stage` 的直接兄弟节点（严禁外层包裹 `contain: paint`/`isolation: isolate` 切断 `backdrop-filter` 采样）。
   - **Zone B 壳体背板（`#apogee-plane-shell`）**：覆盖外部壳体（顶部标题栏、左侧边栏、外框轨道），并通过 `clip-path: path(evenodd, ...)` 或 SVG 反向遮罩精确抠除 Zone A 实时区域与外轮廓四角圆角，独立应用 `shellOpacity` 与 `shellBlurPx`。
   - **Zone A 内容深池背板（`#apogee-plane-well`）**：覆盖主对话视口（含输入框停靠围栏与 Welcome / 新建对话画布）及右侧副面板（同时覆盖 Swarm UI 等插件 `sub-panel` iframe 与原生 React 副标签页），经由 `DomEventHub` + `HostAdapter` 实时同步视口坐标与**四角独立原生圆角**，并将贴合的相邻 Zone A 面板沿公共边无缝合并（**零幽灵内凹接缝圆角**），独立应用 `wellOpacity` 与 `wellBlurPx`。当 `wellBlurPx === 0` 或 `blurStrategy === 'flat'` 时彻底移除 `#apogee-plane-well` 的 `backdrop-filter`（`backdrop-filter: none`），确保 Plane-2 Zone C 表面不触发实时模糊嵌套。若 Zone A 槽位失配，自动降级为全窗单层 Zone B。
   - **三种材质模糊策略**：
     - `gpu-downsampled-blur` *（动态 Stage 默认）*：静态图由 Rust 单次预模糊；动态 Video / WE / 光效 / 波纹由渲染器内轻量 GPU-to-GPU 降采样 `<canvas>`（`~160×90` `drawImage()`，零 CPU `getImageData` 回读）经低成本 CSS `filter: blur()` 按区裁剪渲染 —— 彻底避免跨进程视频帧失步与 4K 实时 `backdrop-filter` 带宽开销。
     - `decoupled-backdrop` *（独显 / Apple Silicon 可选）*：作用于两块静止不参与排版的 Plane-1 背景兄弟层，并在严格无 Plane-1 模糊嵌套前提下作用于有界的 Plane-2 Zone C 表面（严禁挂在滚动聊天容器或长列表上），需在真机 Antigravity 上经 Chromium Perfetto / Layer Borders 实测验证。
     - `flat`：纯色/纯半透明层次（`blur = 0px`），Zone C 表面优雅退化为纯 `surfaceOpacity` 半透明色罩。
3. **Plane 2 — 原生交互宿主 UI 与 Zone C 高层表面**：
   - 完整保留 Antigravity 原生几何，仅透底化 Zone A 目标区域（含 Welcome / 新建对话视图与原生 React 副面板）以及 Zone B 宿主结构色块（`bg-sidebar` 吸顶栏、`shell-canvas` 按钮条），确保 Zone B 毛玻璃连续无缝；Plane 0/1 与 Plane 2 的层叠锚点对齐 Antigravity 真实根容器，避免引发宿主弹窗/Tooltip 层叠上下文冲突。
   - **Zone C — 高层表面与卡片（`surfaceOpacity` + `surfaceBlurPx`）**：Plane 2 内的浮动高层表面（悬浮于 Zone A 输入框围栏上的 Prompt 输入框卡片、同步至 `sub-panel` 的 Swarm UI 总览/线程卡片、侧边栏高亮胶囊按钮与活跃行、用户消息气泡、弹出层/模态框以及 Apogee Console 侧栏）统一采用 `DualZoneMaterialConfig`（`theme.material`）中的 `surfaceOpacity`（默认 `0.72`）与 `surfaceBlurPx`（默认 `12`）。严格执行**反嵌套与有界气泡模糊规则**：助手回复平铺在 Zone A 上，滚动容器与海量列表禁用 `backdrop-filter`，极少数可见用户气泡/紧凑卡片（通常 1–4 项）仅当 Plane 1（`#apogee-plane-well`）未启用实时 `backdrop-filter`（`wellBlurPx === 0` 或 Milestone 2 预烘焙/降采样模糊）时启用实时 `surfaceBlurPx`，在 `BlurStrategy::Flat` 或 `surfaceBlurPx === 0` 下干净退化为纯 `surfaceOpacity` 半透明色罩。

### 5.1 独立媒体与纯 Rust OKLCH 取色工人（`apogee-wallpaper`）`[Stub -> M2]`
隐藏在统一的 Rust `WallpaperProvider` Trait 之后：
- **静态图与本地视频（Win / macOS / Linux）**：恒定内存流式 `/media/file`（`200 OK` / `206 Range`）+ Rust 单次静态预模糊与 OKLCH 取色。
- **Wallpaper Engine 管线**：
  - *WE Video*：扫描 Steam 创意工坊（`workshop/content/431960`）→ 直接流式播放或无损重封装。
  - *WE Scene（`.pkg`）*：`ffmpeg` 无法直接解析专有 `.pkg` 工程，需经由系统捕获后端（Win `windows-rs` WGC / Linux `linux-wallpaperengine` 离屏渲染）采帧后，管道送入用户 `PATH` 中的 `ffmpeg` 或 OS 原生硬件编码器（MediaFoundation / VAAPI）烘焙缓存的**首尾交叉淡化循环**（严禁打包 GPL `ffmpeg`）。macOS 不支持原生 WE。
  - *WE 实时捕获（可选）*：Windows（`windows-rs` WGC + D3D11 + MediaFoundation）与 Linux（`linux-wallpaperengine` / PipeWire），服从多窗口 `PerfGovernor` 暂停指令。
- **纯 Rust OKLCH 自适应色板提取器**：在 Rust 进程内对 `64×64` 缩略图做零重型依赖量化（`< 0.3 ms`），执行 sRGB 降彩度色域映射与 WCAG `>= 4.5:1` 对比度校验（含 `--apogee-on-accent`），带 ΔE 滞回经 IPC/WS 一次性下发 `dark` + `light` 双套 `AdaptivePalette`（渲染主线程零像素读取）。

---

## 6. 核心子系统解耦契约

1. **`HostAdapter`（`packages/kernel/src/host-adapter.ts`）`[Implemented]`**：全仓唯一的 Antigravity DOM 选择器真源（工作台、Welcome/新建对话、原生 React 与 `sub-panel` iframe 副面板、Swarm UI、标题栏操作锚点、结构性壳体色块与 Zone C 表面目标）、Apogee 自有节点排除（`[data-apogee-owned="1"]`）、Zone A 四角圆角与视口边界采样、同源 `<iframe>` 发现、`inspectDiagnostics()` 实机诊断，以及宿主原生几何/字体 Token 采样镜像（发布 `--ap-host-*` 供 Shadow DOM 继承）。
2. **`DomEventHub`（`packages/kernel/src/dom-hub.ts`）`[Implemented]`**：全局唯一 `ResizeObserver` 结合 rAF 分批 `getBoundingClientRect()` 返回真实视口坐标（并监听 `window.resize`）、支持完整选项并集（保留 `attributeOldValue`/`characterDataOldValue`/`attributeFilter` 并在扩权时干净重挂）的容器级 `MutationObserver` 复用槽，以及单帧 `read()` → `write()` 分批调度。
3. **排版与外置本地字体（`theme-optics` + `/fonts/*`）`[Planned M1/M2]`**：等宽与遥测首选 **`Maple Mono`**（强制 `tabular-nums`）；Win/Linux 在 `Google Sans` 后补充 **`Noto Sans SC`（优先 VF）**，macOS 保留系统原生 **`PingFang SC`**；预留 `Noto Serif SC`（VF）、`Instrument Serif` 与 `Crimson Pro`（VF）；可选本地字体包存放在 `~/.config/apogee/fonts/` 经流式 `/fonts/*` + JS `FontFace` API 加载（严禁 `rust-embed` 内嵌 10–30 MB CJK 字体）。
4. **像素伴侣（`packages/plugins/mascot`）`[Stub -> M3]`**：独立 `OffscreenCanvas` Worker / `<canvas>` 通过 `DomEventHub` 视口坐标锚定输入框上方，繁忙/失焦 `0 FPS` 停帧。
5. **宿主汉化（`packages/plugins/host-i18n`）`[Stub -> M3]`**：按活跃语言加载词典，`O(1)` 精确 `Map` + 前缀分桶模板匹配，容器剪枝跳过对话正文/代码块/Monaco/全部可编辑输入区（`[contenteditable]:not([contenteditable="false"])`），`WeakMap` 无损还原，支持主工作台与 `SubPanel`（Swarm UI）。
6. **被动本地遥测（`crates/apogee-telemetry`）`[Stub -> M3]`**：严格只读本地采集（本地宿主状态/日志只读快照或经 `HostAdapter` 的被动 DOM 读取 —— 严禁写锁宿主 SQLite，严禁使用 `Network.*` CDP）。
7. **原生嵌入式标题栏触发按钮与 Shadow DOM 控制台（`packages/plugins/console`）`[Implemented]`**：在 Antigravity 标题栏右侧操作组中嵌入单字母 `A` 图标按钮（`-webkit-app-region: no-drag`，对齐原生 `28×28px` 圆形按钮样式，位于 `⋮` / Overview 开关最右侧，并通过 `HostAdapter` 锚点定位与 `DomEventHub` 变更重挂在新建对话视图保持存在，仅在锚点缺失时降级为 `no-drag` 固定按钮）；Console 抽屉面板本身隔离在 Shadow DOM 内，并在卸载时零残留移除全部注入节点。

---

## 7. 功能范围总表

| 功能模块 | 实现状态 | 架构归属 |
| :--- | :--- | :--- |
| 原生几何主题、三层材质与 VF 字体栈 | **已实现（M1 校准）** | `plugins/theme-optics` + `ui-kit` |
| 全窗 Stage（静态/视频/WE/引导页光效/字符海波纹）+ OKLCH 自适应取色 | **空桩（M2 实现）** | `apogee-wallpaper` + `plugins/wallpaper` |
| 像素伴侣 / 可堆叠桌面吉祥物 | **空桩（M3 精灵/Worker）** | `plugins/mascot` |
| 宿主与 Swarm 汉化（i18n） | **空桩（M3 完整词典）** | `plugins/host-i18n` |
| Apogee 控制中心（`Alt+Shift+A` 与标题栏 `A` 按钮） | **已实现（M1 原生触发）** | `plugins/console` |
| 额度与上下文遥测 HUD + Home Dashboard | **后端桩（M3 前端）** | `apogee-telemetry` + `plugins/telemetry-hud` |
| 推理深度（Effort）阻尼滑块（交互微惊喜） | **规划中（M3）** | `plugins/effort-slider` |
| 工作台套件（Rust `similar`+`gix` Diff、Omni 查看器、Chat Mode、代码折叠、`/btw`、草稿防丢、项目分区） | **Diff 核心就绪（M3）** | `apogee-git` + `plugins/{workbench,omni-viewer,chat-mode}` |
| 一切第三方 AI API 功能（思路翻译 / 提示建议 / 提示增强 / LLM 代理） | **明确排除** | — |
| Context Vial 液柱组件 | **明确排除** | — |
| 3D 键盘元素周期表模型选择器 | **明确排除** | — |

---

## 8. 实施里程碑（Milestones 1–4）

1. **Milestone 1 — Antigravity 实机挂载、原生几何对齐与三层材质落地**
   - 升级 `apogee-protocol`（`schema_version: 2` 含向后兼容字段默认值、`DualZoneMaterialConfig` 扩展 Zone C `surfaceOpacity`/`surfaceBlurPx`、`StageSource`、`PaletteId::Auto`、`AdaptivePalette`），将 `theme-optics` + `ui-kit` 迁移至原生几何继承、三层材质（含四角独立圆角与相邻面板无缝拼接的几何互斥 Zone A/B 背板、无缝 Zone B 壳体色块透底化与统一 Zone C 高层表面）、原生嵌入式标题栏 `A` 触发按钮与 `Maple Mono` + `Noto Sans SC` / macOS `PingFang SC` 字体栈。
   - 在 `apogee-daemon` 中补齐多窗口 `PerfGovernor` 聚合仲裁与外置 `/fonts/*` 流式路由。
   - 实机挂载 `apogee-daemon`（`APOGEE_ASSETS_DIR` 热重载），摸底真实 DOM 槽位、层叠上下文与 Swarm UI 目标拓扑（仅当实机确需时评审启用 `Target.setAutoAttach` 与严格 CSP 直推 CSS 兜底），校准 `HostAdapter` + 几何 Token 镜像，并实测对比 `gpu-downsampled-blur` 与 `decoupled-backdrop` 性能。
2. **Milestone 2 — Stage 引擎、Wallpaper Engine 与纯 Rust OKLCH 自适应色板**
   - 实现 Steam 创意工坊扫描（`431960`）、WE Video 直通播放与 WE Scene WGC/`linux-wallpaperengine` 捕帧 + 用户 `PATH` `ffmpeg`/原生硬件编码器交叉淡化烘焙、静态单次预模糊 + 动态 GPU 降采样模糊、纯 Rust OKLCH 色域映射 `AdaptivePalette`，以及净室**原生引导页光效**与**字符海波纹** Stage 渲染器。
3. **Milestone 3 — 高价值工作台、交互微惊喜与完整汉化**
   - 完成 `host-i18n` 完整词典与前缀分桶模板引擎、本地被动只读遥测 + `plugins/telemetry-hud` + Home Dashboard、阻尼微惊喜 `plugins/effort-slider`、`plugins/workbench`（为 `apogee-git` 接入 `gix` 读取 HEAD Blob）、`plugins/omni-viewer`、`plugins/chat-mode` 及精灵图版 `plugins/mascot`。
4. **Milestone 4 — 跨平台安装器与 CI 自动发布**
   - 实现 `apogee-daemon install / uninstall`（Windows `.lnk` 快捷方式注入 `--remote-debugging-port=0`、macOS `LaunchAgent` 并补齐 macOS 真实 RSS 探测、Linux `.desktop` / `systemd --user`）及 GitHub Actions 跨平台发布矩阵。
