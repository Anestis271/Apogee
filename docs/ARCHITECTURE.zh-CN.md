# Apogee（远地点）架构与协议规范

> [English](./ARCHITECTURE.md) | **简体中文**
>
> **净室规范 · MIT 开源协议 · 跨平台（Windows / macOS / Linux）**

---

## 1. 不可妥协的架构原则与红线

1. **100% 净室 MIT、纯本地离线优先**：零第三方 AI API（不做 Thought Translator、Prompt Suggester、Prompt Enhancer、外发 LLM 代理或 API Key 仓库）。严禁复制任何 GPL-3.0 / GPLv2 主题或工具的源码与资产。
2. **零运行时编译器**：全部 TypeScript、SolidJS 与 CSS 资产均在构建期预编译（Vite + Lightning CSS），通过 `rust-embed` 内嵌进 `apogee-daemon` 并配合 `ETag` 缓存。
3. **双边界解耦**：
   - **操作系统级进程隔离**：重型媒体、壁纸与取色工人（`apogee-wallpaper`）作为独立 OS 子进程由 `apogee-daemon` 按需托管。关闭即不启动（`0 B` 内存、`0%` CPU）。
   - **渲染器内插件契约隔离**：每个前端功能都是 `packages/plugins/*` 下的独立模块，零跨插件 import，所有宿主交互严格收敛经由极薄 `@apogee/kernel`（`HostAdapter`、`DomEventHub`、`PerfGovernor`、`GatewayModuleLoader`、`PluginRegistry`、`RpcClient`）。
4. **零宿主二进制补丁**：绝不修改 `app.asar`、绝不改写宿主二进制文件、绝不以写模式打开宿主 SQLite；仅通过本地回环 CDP（`127.0.0.1` + `--remote-debugging-port=0`）挂载。
5. **静态架构边界门禁（`node scripts/check-boundaries.mjs`）**：
   - **零**跨插件引用（`packages/plugins/A` 严禁 import `packages/plugins/B`）。
   - **零**泄露宿主选择器（`data-testid=` 仅允许出现在 `packages/kernel/src/host-adapter.ts`）。
   - **零**野生 `new MutationObserver`（仅允许出现在 `packages/kernel/src/dom-hub.ts`）。
   - **零**不安全 HTML 写入槽（`innerHTML` / `outerHTML` / `insertAdjacentHTML`，满足 Trusted Types 与 XSS 安全约束）。
6. **零视觉性能污染**：
   - 严禁将实时 `backdrop-filter` 直接挂在高频滚动的对话容器或聊天消息气泡上。
   - 严禁在渲染主线程读取视频像素，严禁高频定时修改 `:root` CSS 变量。
   - 所有动态背景（视频、WE、引导页光效、字符海波纹）与像素伴侣在 `PerfGovernor` 进入 `streaming`、`scrolling`、`blurred` 或 `hidden` 时**必须强制停帧至 `0 FPS`**。

---

## 2. 系统拓扑

```text
┌───────────────────────────────────────────────────────────────────────────┐
│  apogee-daemon（单 Rust 二进制 · 约 8–15 MB RSS · <10 ms 冷启动）          │
│  ├─ apogee-cdp        : 多目标发现（Primary + SubPanel）、Browser-WS 扁平  │
│  │                      挂载、<1.5 KB bootstrap、退出零残留卸载           │
│  ├─ axum 回环网关      : 127.0.0.1 临时端口、每启动 256-bit CSPRNG Token  │
│  │    ├─ GET  /assets/*   （ETag 缓存 ESM / CSS / 本地 VF 字体）          │
│  │    ├─ GET  /ws         （认证 JSON RPC + Shutdown 广播）               │
│  │    └─ GET  /media/*    （零拷贝 HTTP 206 Range 媒体/文件流）           │
│  ├─ apogee-protocol   : SSOT 配置与 RPC 类型（ts-rs -> generated-types）  │
│  ├─ apogee-platform   : Win（windows-rs）/ macOS（objc2）/ Linux（xdg）   │
│  ├─ apogee-telemetry  : 被动本地额度与 Token 遥测（纯数字/进度条 HUD）    │
│  ├─ apogee-git        : 纯 Rust 内联 Diff（gix + similar，0 git 进程fork）│
│  └─ WorkerSupervisor  : 按需拉起 / 销毁 `apogee-wallpaper` 独立子进程     │
└───────────────┬───────────────────────────────────────────┬───────────────┘
                │ 本地回环 WS + HTTP                        │ Stdio JSON-RPC / 管道
                ▼                                           ▼
┌───────────────────────────────────────────┐ ┌─────────────────────────────┐
│  Antigravity Electron 渲染进程            │ │  apogee-wallpaper（子进程） │
│  [主工作台 Primary + 独立子面板 SubPanel] │ │  ├─ 静态图 / 视频解析器     │
│  ├─ <1.5 KB Bootstrap（带 role 标记）     │ │  ├─ OKLCH/HCT 自适应取色    │
│  └─ @apogee/kernel                        │ │  ├─ 双区预烘焙模糊纹理      │
│       ├─ GatewayModuleLoader（CSP Blob）  │ │  ├─ WE 场景硬件循环烘焙     │
│       ├─ HostAdapter（DOM + 几何真源）    │ │  └─ 实时捕获后端：          │
│       ├─ DomEventHub（单 RO + 合并 MO）   │ │       Win: WGC (windows-rs) │
│       ├─ PerfGovernor（7 态活动状态机）   │ │       Linux: WE / PipeWire  │
│       └─ PluginRegistry（AbortController）│ │       macOS: SCKit / Video  │
│            ├─ theme-optics   (Tier 0)     │ └─────────────────────────────┘
│            ├─ console        (Tier 1*)    │
│            ├─ host-i18n      (Tier 1)     │  * 仅主工作台挂载；
│            ├─ telemetry-hud  (Tier 1*)    │    独立子面板（Swarm UI、
│            ├─ effort-slider  (Tier 1*)    │    Artifact Webview、OOPIF）
│            ├─ workbench      (Tier 1*)    │    以轻量卫星模式仅挂载
│            ├─ omni-viewer    (Tier 1*)    │    `theme-optics` + 可选
│            ├─ chat-mode      (Tier 1*)    │    `host-i18n`。
│            ├─ wallpaper      (Tier 2*)    │
│            └─ mascot         (Tier 2*)    │
└───────────────────────────────────────────┘
```

---

## 3. 引导注入、多目标 CDP、回环安全与零残留退出

### 3.1 严格 CDP 白名单（`crates/apogee-cdp/src/lib.rs`）
CDP 调用永久限定在以下方法集合内：
- `Target.*`（`Target.getTargets`、`Target.setDiscoverTargets`、`Target.attachToTarget`、`Target.detachFromTarget`；如遇双层嵌套 OOPIF 可按需启用 `Target.setAutoAttach`）
- `Page.addScriptToEvaluateOnNewDocument` 与 `Page.removeScriptToEvaluateOnNewDocument`
- `Runtime.evaluate`
- `Browser.getVersion`

严禁调用 `Network.*`、`Debugger.*`、`Fetch.*`、`Input.*`，严禁改动 `app.asar` 或以写模式打开宿主 SQLite。

### 3.2 多目标挂载（主工作台 + Swarm UI 等独立子面板）
Antigravity 的扩展/辅助面板（如 Swarm UI、MCP Apps、Artifact 预览）可能位于同源 `<iframe>` 或进程隔离的 `<webview>` / OOPIF `iframe`（`vscode-webview://`、`webview://`、`app://`、`plugin:`、本地回环页）中：
- **目标发现**：`apogee-cdp` 同时解析 `DevToolsActivePort` 的端口与第 2 行浏览器级 WebSocket 路径（`/devtools/browser/...`），合并 `/json/list` 与浏览器级 `Target.getTargets`。
- **角色分类与 Token 安全隔离**：
  - `TargetRole::Primary`：主工作台 `page` 目标。
  - `TargetRole::SubPanel`：受信任的本地 `webview` / OOPIF `iframe` 目标。
  - **硬安全排除**：任何公网来源（`https://...` / 非回环 `http://...`）、`devtools://`、`chrome://`、`chrome-extension://` 以及 Apogee 自身网关来源**绝不挂载**，杜绝 256-bit `sessionToken` 泄露给外部网页。
- **`SubPanel` 卫星模式**：注入带 `role: "sub-panel"` 的 `< 1.5 KB` bootstrap，仅挂载 `theme-optics` 与（当 `localizeSwarm` 开启时）`host-i18n`。
- **严格 CSP 兜底**：
  - 标准 CSP 回退：`GatewayModuleLoader` 在原生 ESM `import()` 被阻断时，自动降级为带 `X-Apogee-Token` 的 `fetch()` + 递归重写相对依赖块（`./`、`../chunks/*`）为 `blob:` URL。
  - 零网络 CSP 兜底（若某沙箱子面板彻底封禁 `127.0.0.1` 的 `connect-src`/`ws:`）：`apogee-daemon` 可复用同一扁平 CDP 会话，通过白名单内的 `Runtime.evaluate` 直接推入编译好的 CSS 文本与 Token 属性，无需新增任何 CDP 域。

### 3.3 回环网关安全契约（`axum` 中间件）
所有发往 `127.0.0.1:<port>` 的 HTTP/WS 请求均强制通过 fail-closed 校验：
1. **仅绑定回环地址**：严格绑定 `127.0.0.1:0`（OS 分配临时端口）。
2. **`Host` 头校验**：只允许 `127.0.0.1:<port>` 或 `localhost:<port>`。
3. **跨站拦截**：拒绝携带 `Sec-Fetch-Site: cross-site` 的请求。
4. **恒定时间 Token 比对**：对每启动轮换的 256-bit CSPRNG Token 做 XOR 折叠恒定时间校验（`X-Apogee-Token` 请求头或查询参数）。
5. **路径规范化**：`/media/file` 先执行 `canonicalize()`，拦截敏感目录/凭据文件，并强制分块 HTTP `206 Range` 字节流输出。

### 3.4 退出零残留生命周期闭环
守护进程追踪每一个已挂载目标的 `CdpSession`、扁平 `sessionId` 以及 `Page.addScriptToEvaluateOnNewDocument` 返回的 `identifier`。在 `apogee-daemon` 优雅退出（`Ctrl+C` / 停止）时：
1. 停止 CDP 监控协程，不再挂载新目标；
2. 经 `/ws` 广播 `ServerMessage::Shutdown`，所有在线内核立刻取消重连定时器并执行 `__apogeeTeardown()`；
3. 并行对全部已挂载目标执行 `Page.removeScriptToEvaluateOnNewDocument`、`Runtime.evaluate(__apogeeTeardown)` 与 `Target.detachFromTarget`（1.5 秒有界超时）；
4. 停止 `apogee-wallpaper` 子进程（退出后 `0 B` 残留）。

### 3.5 RPC 与事件协议（`apogee-protocol`）
所有 Rust 结构体均派生 `Serialize`、`Deserialize` 与 `ts_rs::TS`（通过 `cargo test -p apogee-protocol export_bindings` 自动导出到 `packages/generated-types`）：
- **客户端 → 守护进程（`ClientMessage`）**：`hello { window_id, kernel_version, surface_role? }`、`get_config`、`patch_config { patch }`、`activity_changed { state }`、`wallpaper_command { command }`、`request_diff { request_id, repo_root, file_path, base_text }`、`ping { seq }`。
- **守护进程 → 客户端（`ServerMessage`）**：`welcome`、`config_updated`、`wallpaper_state`、`telemetry_snapshot`、`diff_result`、`pong`、`error`、`shutdown { reason }`。

---

## 4. `PerfGovernor` 活动状态机与分级仲裁

```text
                 ┌───────────┐
                 │  Hidden   │ (document.hidden === true)
                 └─────▲─────┘
                       │ visibilitychange
                 ┌─────┴─────┐
                 │  Blurred  │ (window blur)
                 └─────▲─────┘
                       │ focus / blur
  ┌──────────┐   ┌─────┴─────┐   ┌───────────┐
  │ Scrolling├───►   Active  ◄───┤ Streaming │
  └────▲─────┘   └──▲─────┬──┘   └─────▲─────┘
       │ wheel/     │     │ 滞回 260–  │ 宿主生成中
       │ scroll     │     │ 350ms      │ 选择器检测
       └────────────┴──┬──┴────────────┘
                       ▼
                 ┌───────────┐
                 │   Idle    │ (无输入 > 5s)
                 └───────────┘
```

| 插件层级 | 模块示例 | `Active` | `Typing` | `Scrolling` / `Streaming` | `Idle` | `Blurred` / `Hidden` |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Tier 0（`core`）** | `theme-optics`、`HostAdapter`、`DomEventHub` | 全速 | 全速 | 全速 | 全速 | 最小化 |
| **Tier 1（`workbench`）** | `console`、`host-i18n`、`telemetry-hud`、`effort-slider`、`workbench`、`omni-viewer`、`chat-mode` | 全速 | 全速 | 节流非关键读取（`i18n` 物理跳过正文） | 全速 | 暂停定时器 |
| **Tier 2（`ambient`）** | `wallpaper`（全部 Stage 源）、`mascot`、`horizon-aura` | 按帧率上限 | 正常 | **强制停帧（`0 FPS`）** —— 子进程与画布挂起 | 低帧率 / 休眠 | **强制停帧（`0 FPS`）** |

---

## 5. 全窗 Stage、双区解耦材质背板与自适应取色

为同时实现**Zone A（内容深池区）与 Zone B（壳体框架区）各自独立调节不透明度与模糊半径**，又保证滚动与高速流式输出绝对零掉帧，Apogee 采用 **解耦静态材质背板架构**：

1. **Plane 0 — 全窗背景舞台（`#apogee-bg-stage`）**：
   - `position: fixed; inset: 0; z-index: 0; pointer-events: none; contain: strict; isolation: isolate; transform: translateZ(0)`。
   - 承载 6 类 Stage 源之一：静态图、本地视频（`<video>` 硬件解码）、WE 烘焙循环/实时捕获、净室**原生引导页光效**、或净室**字符海波纹**（`OffscreenCanvas` Worker）。
2. **Plane 1 — 双区解耦静态材质背板（`z-index: 1; pointer-events: none; contain: strict`）**：
   - **Zone B 壳体背板（`#apogee-plane-shell`）**：覆盖左侧边栏、顶部标题栏与底部输入区域，独立受 `shellOpacity` 与 `shellBlurPx` 控制。
   - **Zone A 内容深池背板（`#apogee-plane-well`）**：位于主对话视口 + 右侧副面板背后，仅在窗口缩放/分割线拖拽时由 `DomEventHub` 的单 `ResizeObserver` 同步矩形与原生内凹圆角，独立受 `wellOpacity` 与 `wellBlurPx` 控制。
   - **三种模糊策略**：
     - `prebaked` *（动态视频 / WE 默认）*：`apogee-wallpaper` 在 Rust 侧预生成低清模糊底图（仅 `Active` 时 `<= 4 Hz`，`Scrolling`/`Streaming`/`Blurred` 时 `0 Hz`），GPU 开销约 `0.1 ms`，零 Chromium 实时模糊。
     - `decoupled-backdrop` *（高精度可选）*：仅作用于两块**完全静止、不参与文本排版的背景兄弟层**，绝不挂在滚动聊天容器上；配合 `PerfGovernor` 0 FPS 停帧，GPU 模糊纹理在滚动与吐字期间保持命中缓存，文字层以纯单次 Alpha 混合跑满 120–360 Hz。
     - `flat`：纯色/纯半透明层次（`blur = 0px`）。
3. **Plane 2 — 原生交互宿主 UI**：
   - 完整保留 Antigravity 原生圆角、尺寸与布局，仅调整背景通透度与语义配色，确保文字对比度始终满足 WCAG AA/AAA。

### 5.1 独立 Stage 与自适应色彩工人（`apogee-wallpaper`）
隐藏在统一的 Rust `WallpaperProvider` Trait 之后：
- **静态图与本地视频（Win / macOS / Linux）**：零拷贝 HTTP `206 Range` 播放 + Rust 侧单次模糊纹理与 OKLCH/HCT 色板计算。
- **WE 场景 → 硬件烘焙循环（默认推荐）**：扫描 Steam 创意工坊（`workshop/content/431960`）+ `ffmpeg` 硬件编码（NVENC/VideoToolbox/VAAPI）单次烘焙无缝 WebM/MP4/HEVC/AV1 本地缓存，运行期 CPU `< 1%`。
- **WE 实时捕获（可选）**：Windows（`windows-rs` WGC + D3D11 + MediaFoundation）、Linux（`linux-wallpaperengine` / PipeWire）、macOS（`ScreenCaptureKit`），收到 `PerfGovernor` 挂起指令立即停采。
- **自适应主题取色器**：在 Rust 进程内用 MIT/Apache-2.0 色彩库（`quantette` / `okolors` / `palette` / `material-colors`）对 `64×64` 缩略图做感知量化，按克制彩度走廊输出 Zone A/B 色阶与短弧渐变，带 ΔE 滞回防抖推送前端。

---

## 6. 核心子系统解耦契约

1. **`HostAdapter`（`packages/kernel/src/host-adapter.ts`）**：全仓唯一的 Antigravity DOM 选择器真源，覆盖主工作台与 Swarm UI 槽位、同源 `<iframe>` 发现、宿主原生几何/字体 Token 镜像（保证 `@apogee/ui-kit` 与 AGY 几何同源）及 `inspectDiagnostics()` 实机诊断。
2. **`DomEventHub`（`packages/kernel/src/dom-hub.ts`）**：全局唯一 `ResizeObserver` 几何缓存、支持选项自动并集的容器级 `MutationObserver` 复用槽，以及单帧内 `read()` → `write()` 分批调度。
3. **排版与字体（`theme-optics` + `/assets/fonts/*`）**：在 `Google Sans` 后补充 **Noto Sans SC / CJK（优先 VF 版）** 替代 Windows 微软雅黑降级；预留 **Noto Serif SC（VF）**、**Instrument Serif** 与 **Crimson Pro（VF）** 供后续场景使用；数字遥测强制 `tabular-nums`。
4. **像素伴侣（`packages/plugins/mascot`）**：独立 `OffscreenCanvas` Worker / `<canvas>` 锚定输入框上方，繁忙/失焦立即 0 FPS 停帧。
5. **宿主汉化（`packages/plugins/host-i18n`）**：按活跃语言按需加载词典，`O(1)` 精确 `Map` + 前缀分桶模板匹配，容器剪枝跳过对话正文/代码块/Monaco/输入区（流式输出 `0 ms` 开销），`WeakMap` 无损还原，同时支持主工作台与 Swarm UI 子面板。

---

## 7. 功能范围总表

| 功能模块 | 状态 | 架构归属 |
| :--- | :--- | :--- |
| 原生几何主题、双区材质与 VF 字体栈 | **纳入** | `plugins/theme-optics` + `ui-kit` |
| 全窗 Stage（静态/视频/WE/引导页光效/字符海波纹）+ OKLCH 自适应取色 | **纳入（独立进程隔离）** | `apogee-wallpaper` + `plugins/wallpaper` |
| 像素伴侣 / 可堆叠桌面吉祥物 | **纳入（Worker 隔离）** | `plugins/mascot` |
| 宿主与 Swarm 汉化（i18n） | **纳入（容器剪枝 O(1)+模板）** | `plugins/host-i18n` |
| Apogee 控制中心（`Alt+Shift+A`） | **纳入（原生几何 Shadow DOM）** | `plugins/console` |
| 额度与上下文遥测 HUD + Home Dashboard | **纳入（纯数字/进度条，无液柱）** | `apogee-telemetry` + `plugins/telemetry-hud` |
| 推理深度（Effort）阻尼滑块（交互微惊喜） | **纳入** | `plugins/effort-slider` |
| 工作台套件（Rust `gix` 内联 Diff、Omni 查看器、Chat Mode、代码折叠、`/btw`、草稿防丢、项目分区） | **纳入** | `apogee-git` + `plugins/{workbench,omni-viewer,chat-mode}` |
| 一切第三方 AI API 功能（思路翻译 / 提示建议 / 提示增强 / LLM 代理） | **明确排除** | — |
| Context Vial 液柱组件 | **明确排除** | — |
| 3D 键盘元素周期表模型选择器 | **明确排除** | — |

---

## 8. 实施里程碑（Milestones 1–4）

1. **Milestone 1 — Antigravity 实机挂载、原生几何对齐与双区材质落地**
   - 调整 `apogee-protocol` 与 `theme-optics` 支持双区独立 `opacity`/`blur`、移除强改宿主圆角规则、接入 `Noto Sans SC`（VF 优先）字体栈与预留衬线 Token。
   - 实机挂载 `apogee-daemon`（`APOGEE_ASSETS_DIR` 热重载），摸底真实 DOM 槽位与 Swarm UI 目标层级（按需补齐 `Target.setAutoAttach` 与严苛 CSP 直推 CSS 兜底），校准 `HostAdapter`、宿主 Token 与 `@apogee/ui-kit` 几何标尺。
2. **Milestone 2 — Stage 引擎、Wallpaper Engine 与 OKLCH 自适应色板**
   - 实现 Steam 创意工坊扫描（`431960`）、`ffmpeg` 单次硬件循环烘焙（NVENC/VideoToolbox/VAAPI）、Rust 侧双区预烘焙模糊底图、OKLCH/HCT 自适应主题取色器（`quantette`/`palette`/`material-colors`）、Windows `windows-rs` WGC 实时捕获，以及净室**原生引导页光效**与**字符海波纹** Stage 渲染器。
3. **Milestone 3 — 高价值工作台、交互微惊喜与完整汉化**
   - 完成 `host-i18n` 完整词典与前缀分桶模板引擎、本地被动遥测 + `plugins/telemetry-hud` + Home Dashboard、阻尼微惊喜 `plugins/effort-slider`、`plugins/workbench`（接入 `apogee-git` + `gix`）、`plugins/omni-viewer`、`plugins/chat-mode` 及精灵图版 `plugins/mascot`。
4. **Milestone 4 — 跨平台安装器与 CI 自动发布**
   - 实现 `apogee-daemon install / uninstall`（Windows `.lnk` 快捷方式注入 `--remote-debugging-port=0`、macOS `LaunchAgent`、Linux `.desktop` / `systemd --user`）及 GitHub Actions 跨平台发布矩阵。
