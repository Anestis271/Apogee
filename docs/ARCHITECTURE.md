# Apogee (远地点) Architecture & Protocol Specification

> **English** | [简体中文](./ARCHITECTURE.zh-CN.md)
>
> **Clean-Room Specification · MIT License · Cross-Platform (Windows / macOS / Linux)**

---

## 1. Non-Negotiable Architectural Principles & Invariants

1. **100% Clean-Room MIT & Offline-First**: Zero third-party AI APIs (no Thought Translator, Prompt Suggester, Prompt Enhancer, outbound LLM proxies, or API key vaults). Never copy GPL-3.0/GPLv2 code or assets from other Antigravity/desktop themes.
2. **Zero Runtime Compilers**: All TypeScript, SolidJS, and CSS assets are pre-compiled at build time (Vite + Lightning CSS) and embedded into `apogee-daemon` via `rust-embed` with `ETag` caching.
3. **Two-Boundary Decoupling**:
   - **Out-of-process isolation (OS level)**: Heavy/platform-specific workers (`apogee-wallpaper`) run as independent child processes supervised by `apogee-daemon`. Disabled = process not spawned (`0 B` RAM, `0%` CPU).
   - **In-renderer isolation (Plugin Contract level)**: Every frontend capability is an independent module under `packages/plugins/*` with zero cross-plugin imports, interacting strictly through the thin `@apogee/kernel` (`HostAdapter`, `DomEventHub`, `PerfGovernor`, `GatewayModuleLoader`, `PluginRegistry`, `RpcClient`).
4. **Zero Host Binary Patching**: Never modifies `app.asar`, host binaries, or opens host SQLite DBs for write. Connects solely via local loopback CDP (`127.0.0.1` + `--remote-debugging-port=0`).
5. **Static Boundary Fitness Gate (`node scripts/check-boundaries.mjs`)**:
   - **Zero** cross-plugin imports (`packages/plugins/A` must NEVER import `packages/plugins/B`).
   - **Zero** raw Antigravity selectors (`data-testid=`) outside `packages/kernel/src/host-adapter.ts`.
   - **Zero** `new MutationObserver` outside `packages/kernel/src/dom-hub.ts`.
   - **Zero** `innerHTML` / `outerHTML` / `insertAdjacentHTML` writes (Trusted Types & XSS safety).
6. **Zero Visual Performance Contamination**:
   - Never apply live `backdrop-filter` directly onto scrolling conversation lists or chat bubbles.
   - Never read video pixels on the renderer main thread or mutate `:root` CSS vars on a high-frequency timer.
   - Dynamic stages (video, WE, ambient glow, character sea ripple) and mascot MUST drop to `0 FPS` whenever `PerfGovernor` enters `streaming`, `scrolling`, `blurred`, or `hidden`.

---

## 2. System Topology

```text
┌───────────────────────────────────────────────────────────────────────────┐
│  apogee-daemon (Single Rust Binary · ~8–15 MB RSS · <10 ms Cold Start)    │
│  ├─ apogee-cdp        : Multi-target discovery (Primary + SubPanel),      │
│  │                      flat Browser-WS attach, <1.5 KB bootstrap,        │
│  │                      zero-residue shutdown teardown                    │
│  ├─ axum Gateway      : 127.0.0.1 ephemeral port, per-boot CSPRNG token   │
│  │    ├─ GET  /assets/*   (ETag cached ESM/CSS/VF fonts)                  │
│  │    ├─ GET  /ws         (Authenticated JSON RPC + Shutdown broadcast)   │
│  │    └─ GET  /media/*    (Zero-copy HTTP 206 Range for Omni/Stage)       │
│  ├─ apogee-protocol   : SSOT Config + RPC types (ts-rs -> generated-types)│
│  ├─ apogee-platform   : Win (windows-rs) / macOS (objc2) / Linux (xdg)    │
│  ├─ apogee-telemetry  : Passive local quota & token readout (numeric HUD) │
│  ├─ apogee-git        : Pure Rust inline diff (gix + similar, 0 git fork) │
│  └─ WorkerSupervisor  : On-demand spawns/kills `apogee-wallpaper`         │
└───────────────┬───────────────────────────────────────────┬───────────────┘
                │ Local Loopback WS + HTTP                  │ Stdio JSON-RPC / Pipe
                ▼                                           ▼
┌───────────────────────────────────────────┐ ┌─────────────────────────────┐
│  Antigravity Electron Renderers           │ │  apogee-wallpaper (Worker)  │
│  [Primary Workbench + Isolated SubPanels] │ │  ├─ Static / Video resolver │
│  ├─ <1.5 KB Bootstrap (role-tagged)       │ │  ├─ OKLCH/HCT Palette Gen   │
│  └─ @apogee/kernel                        │ │  ├─ Dual-zone Pre-blur map  │
│       ├─ GatewayModuleLoader (CSP Blob)   │ │  ├─ WE Scene Baker (MP4/AV1)│
│       ├─ HostAdapter (DOM + Geom SSOT)    │ │  └─ Live Capture:           │
│       ├─ DomEventHub (1 RO + merged MO)   │ │       Win: WGC (windows-rs) │
│       ├─ PerfGovernor (Activity FSM)      │ │       Linux: WE / PipeWire  │
│       └─ PluginRegistry (AbortController) │ │       macOS: SCKit / Video  │
│            ├─ theme-optics   (Tier 0)     │ └─────────────────────────────┘
│            ├─ console        (Tier 1*)    │
│            ├─ host-i18n      (Tier 1)     │  * Primary surface only;
│            ├─ telemetry-hud  (Tier 1*)    │    SubPanel targets (Swarm UI,
│            ├─ effort-slider  (Tier 1*)    │    artifact webviews, OOPIFs)
│            ├─ workbench      (Tier 1*)    │    mount satellite `theme-optics`
│            ├─ omni-viewer    (Tier 1*)    │    + optional `host-i18n` only.
│            ├─ chat-mode      (Tier 1*)    │
│            ├─ wallpaper      (Tier 2*)    │
│            └─ mascot         (Tier 2*)    │
└───────────────────────────────────────────┘
```

---

## 3. Bootstrap, Multi-Target CDP, Security & Shutdown Lifecycle

### 3.1 Strict CDP Allowlist (`crates/apogee-cdp/src/lib.rs`)
CDP is permanently restricted to:
- `Target.*` (`Target.getTargets`, `Target.setDiscoverTargets`, `Target.attachToTarget`, `Target.detachFromTarget`; `Target.setAutoAttach` if needed for nested dual-layer OOPIFs)
- `Page.addScriptToEvaluateOnNewDocument` & `Page.removeScriptToEvaluateOnNewDocument`
- `Runtime.evaluate`
- `Browser.getVersion`

Never touch `Network.*`, `Debugger.*`, `Fetch.*`, `Input.*`, `app.asar`, or host SQLite write locks.

### 3.2 Multi-Target Attachment (Primary Workbench + Isolated Sub-Panels)
Antigravity renders auxiliary panels (such as Swarm UI, MCP Apps, or artifact webviews) either inside same-origin `<iframe>`s or inside process-isolated `<webview>` / OOPIF `iframe` targets (`vscode-webview://`, `webview://`, `app://`, `plugin:`, loopback URLs).
- **Discovery**: `apogee-cdp` parses both port and Browser WebSocket path (`/devtools/browser/...`) from `DevToolsActivePort`, merging `/json/list` with browser-level `Target.getTargets`.
- **Classification & Token Safety**:
  - `TargetRole::Primary`: Main workbench `page` targets.
  - `TargetRole::SubPanel`: Local trusted `webview` / OOPIF `iframe` targets.
  - **Hard Security Exclusion**: External internet origins (`https://...` / non-loopback `http://...`), `devtools://`, `chrome://`, `chrome-extension://`, and Apogee's own gateway origin are NEVER attached so the per-boot 256-bit `sessionToken` can never leak to third-party web pages.
- **Satellite Mode on `SubPanel`**: Receives the same `< 1.5 KB` bootstrap tagged with `role: "sub-panel"`. Only `theme-optics` and (when `localizeSwarm` is enabled) `host-i18n` mount.
- **Strict-CSP Sub-Panel Contingency**:
  - Standard CSP fallback: `GatewayModuleLoader` transparently falls back from native ESM `import()` to authenticated `fetch()` + recursive relative-chunk `blob:` URL rewriting.
  - Zero-network CSP fallback (if a sandboxed webview blocks all `127.0.0.1` `connect-src`/`ws:`): `apogee-daemon` can push compiled CSS + token attributes directly over the existing flat CDP session via `Runtime.evaluate` without adding any new CDP domain.

### 3.3 Loopback Security Contract (`axum` Middleware)
Every HTTP and WebSocket request to `127.0.0.1:<port>` passes fail-closed checks:
1. **Loopback bind only**: Strictly binds `127.0.0.1:0` (OS-assigned ephemeral port).
2. **`Host` header validation**: Must match `127.0.0.1:<port>` or `localhost:<port>`.
3. **Cross-site rejection**: Rejects requests carrying `Sec-Fetch-Site: cross-site`.
4. **Constant-time Token Check**: XOR-fold verification against the per-boot 256-bit CSPRNG token (`X-Apogee-Token` or query param).
5. **Path canonicalization**: `/media/file` resolves `canonicalize()`, blocks credential/secret directories, and enforces bounded HTTP `206 Range` byte serving.

### 3.4 Zero-Residue Teardown Lifecycle
Every attached target stores its `CdpSession`, optional flat `sessionId`, and `Page.addScriptToEvaluateOnNewDocument` script `identifier`. On graceful daemon shutdown (`Ctrl+C` / exit):
1. CDP supervisor stops accepting new targets.
2. Daemon broadcasts `ServerMessage::Shutdown` over `/ws` so connected kernels immediately abort reconnect timers and run `__apogeeTeardown()`.
3. Daemon invokes `Page.removeScriptToEvaluateOnNewDocument`, `Runtime.evaluate(__apogeeTeardown)`, and `Target.detachFromTarget` in parallel across all attached targets (1.5s bounded timeout).
4. `WallpaperSupervisor` stops `apogee-wallpaper` (`0 B` residual).

### 3.5 RPC & Event Envelope (`apogee-protocol`)
All Rust structs derive `Serialize`, `Deserialize`, and `ts_rs::TS` (`cargo test -p apogee-protocol export_bindings` -> `packages/generated-types`):
- **Client → Daemon (`ClientMessage`)**: `hello { window_id, kernel_version, surface_role? }`, `get_config`, `patch_config { patch }`, `activity_changed { state }`, `wallpaper_command { command }`, `request_diff { request_id, repo_root, file_path, base_text }`, `ping { seq }`.
- **Daemon → Client (`ServerMessage`)**: `welcome`, `config_updated`, `wallpaper_state`, `telemetry_snapshot`, `diff_result`, `pong`, `error`, `shutdown { reason }`.

---

## 4. `PerfGovernor` State Machine & Tiered Arbitration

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
       │ wheel/     │     │ hysteresis │ host stream
       │ scroll     │     │ 260–350ms  │ selector
       └────────────┴──┬──┴────────────┘
                       ▼
                 ┌───────────┐
                 │   Idle    │ (no input > 5s)
                 └───────────┘
```

| Plugin Tier | Examples | `Active` | `Typing` | `Scrolling` / `Streaming` | `Idle` | `Blurred` / `Hidden` |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Tier 0 (`core`)** | `theme-optics`, `HostAdapter`, `DomEventHub` | Full | Full | Full | Full | Minimal |
| **Tier 1 (`workbench`)** | `console`, `host-i18n`, `telemetry-hud`, `effort-slider`, `workbench`, `omni-viewer`, `chat-mode` | Full | Full | Throttled non-critical reads (`i18n` skips chat body) | Full | Paused timers |
| **Tier 2 (`ambient`)** | `wallpaper` (all Stage sources), `mascot`, `horizon-aura` | Normal FPS cap | Normal | **HARD PAUSE (`0 FPS`)** — worker & canvas suspend | Low FPS / Sleep | **HARD PAUSE (`0 FPS`)** |

---

## 5. Full-Bleed Stage, Dual-Zone Decoupled Materiality & Adaptive Color

To support **independent opacity and blur on BOTH Zone A (Canvas Well) and Zone B (Chrome Shell)** over a full-bleed animated Stage without scroll or streaming lag, Apogee uses **Decoupled Static Backdrop Planes**:

1. **Plane 0 — Full-Bleed Stage (`#apogee-bg-stage`)**:
   - `position: fixed; inset: 0; z-index: 0; pointer-events: none; contain: strict; isolation: isolate; transform: translateZ(0)`.
   - Hosts one active Stage source: `StaticImage`, `VideoLoop` (`<video>` hardware decode), `WallpaperEngineBaked` / `WallpaperEngineLive`, clean-room **Onboarding Ambient Glow**, or clean-room **Character Sea Ripple** (`OffscreenCanvas` worker).
2. **Plane 1 — Decoupled Dual-Zone Material Backdrops (`z-index: 1; pointer-events: none; contain: strict`)**:
   - **Zone B Backdrop (`#apogee-plane-shell`)**: Spans the outer chrome frame (sidebar, titlebar, composer tray) with independent `shellOpacity` and `shellBlurPx`.
   - **Zone A Backdrop (`#apogee-plane-well`)**: Positioned behind the recessed content well (conversation viewport + right auxiliary pane), matching its live bounding rect & native inset radius via `DomEventHub`'s single `ResizeObserver`, with independent `wellOpacity` and `wellBlurPx`.
   - **Two Blur Strategies**:
     - `prebaked` *(Default for dynamic video/WE)*: `apogee-wallpaper` pre-blurs a low-resolution backing texture (`<= 4 Hz` only while `Active`, `0 Hz` during `Scrolling`/`Streaming`/`Blurred`) — ~0.1 ms GPU cost, zero live Chromium `backdrop-filter` over video.
     - `decoupled-backdrop` *(Opt-in / high-precision)*: Applies `backdrop-filter` strictly to the two **static non-scrolling backdrop siblings** behind the UI, NEVER to scrolling chat containers. Because Plane 0 pauses at `0 FPS` on scroll/stream and text DOM changes never invalidate the sibling behind it, GPU blur stays cached and scrolling composites at native 120–360 Hz.
     - `flat`: Pure tinted translucent/opaque surfaces (`blur = 0px`).
3. **Plane 2 — Interactive Host UI**:
   - Preserves Antigravity's native geometry (radii, sizes, spacing) verbatim, setting container backgrounds transparent/tinted so Planes 0 & 1 shine through cleanly while text contrast stays WCAG AA/AAA.

### 5.1 Out-of-Process Stage & Adaptive Palette Worker (`apogee-wallpaper`)
Implemented behind a unified Rust `WallpaperProvider` trait:
- **Static & Local Video (Win / macOS / Linux)**: Zero-copy HTTP `206 Range` playback + one-shot Rust blur & OKLCH/HCT palette baking.
- **WE Scene → Baked Loop (Default)**: Steam Workshop scanning (`workshop/content/431960`) + one-shot `ffmpeg` hardware loop baking (NVENC/VideoToolbox/VAAPI -> seamless WebM/MP4/HEVC/AV1 loop cached locally, `< 1%` runtime CPU).
- **WE Live Capture (Opt-in)**: Win (`windows-rs` WGC + D3D11 + MediaFoundation), Linux (`linux-wallpaperengine` / PipeWire), macOS (`ScreenCaptureKit`), with immediate IPC `Pause` on `PerfGovernor` suspension.
- **Adaptive Theme Extractor**: Samples `64×64` frames in Rust (`quantette` / `okolors` / `palette` / `material-colors`, MIT/Apache-2.0), maps dominant hues into restrained OKLCH/HCT Zone A/B corridors + short-arc gradients, and emits palette updates over IPC/WS with ΔE hysteresis (zero main-thread pixel reads).

---

## 6. Decoupling Contracts for Major Subsystems

1. **`HostAdapter` (`packages/kernel/src/host-adapter.ts`)**: Single Source of Truth for all Antigravity DOM selectors, semantic slots (workbench + Swarm UI), same-origin `<iframe>` discovery, host geometry/font token mirroring (so `@apogee/ui-kit` matches AGY's exact native radii & typography), and live diagnostics (`inspectDiagnostics()`).
2. **`DomEventHub` (`packages/kernel/src/dom-hub.ts`)**: Single `ResizeObserver` caching rects, merged-option scoped `MutationObserver` slots per container, and two-phase `read()` → `write()` rAF batching.
3. **Typography (`theme-optics` + `/assets/fonts/*`)**: Supplements `Google Sans` with **Noto Sans SC / CJK (VF preferred)** to eliminate Windows Microsoft YaHei fallback; reserves **Noto Serif SC (VF)**, **Instrument Serif**, and **Crimson Pro (VF)** for upcoming editorial/display surfaces; enforces `tabular-nums` on all numeric telemetry.
4. **Mascot (`packages/plugins/mascot`)**: Isolated `OffscreenCanvas` worker / `<canvas>` anchored above the composer via `ResizeObserver` bounds; `0 FPS` pause when busy.
5. **Host Localization (`packages/plugins/host-i18n`)**: Compact active-locale dictionary, `O(1)` V8 `Map` exact lookups + prefix-bucketed template matcher, container pruning skipping chat bodies/code/Monaco/inputs (`0 ms` on streaming), `WeakMap` lossless restore, works on both `Primary` and `SubPanel` (Swarm UI) targets.

---

## 7. Feature Scope Matrix

| Category | Status in Apogee | Architecture Owner |
| :--- | :--- | :--- |
| Native-Geometry Themes, Dual-Zone Materiality & VF Typography | **Included** | `plugins/theme-optics` + `ui-kit` |
| Full-Bleed Stage (Static / Video / WE / Onboarding Glow / Char Sea Ripple) + OKLCH Adaptive Colors | **Included (Process-Isolated)** | `apogee-wallpaper` + `plugins/wallpaper` |
| Pixel Companions / Mascot Stacking | **Included (Worker-Isolated)** | `plugins/mascot` |
| Host & Swarm Localization (汉化 / i18n) | **Included (Pruned O(1)+Templates)** | `plugins/host-i18n` |
| Apogee Control Center (`Alt+Shift+A`) | **Included (Native-Geometry Shadow DOM)** | `plugins/console` |
| Quota & Context Telemetry HUD + Home Dashboard | **Included (Numeric/Bar — NO Vial)** | `apogee-telemetry` + `plugins/telemetry-hud` |
| Reasoning Effort Detent Slider (Tactile Micro-Surprise) | **Included** | `plugins/effort-slider` |
| Workbench Suite (Rust `gix` Diff, Omni Viewer, Chat Mode, Code Fold, `/btw`, Drafts, Partitions) | **Included** | `apogee-git` + `plugins/{workbench,omni-viewer,chat-mode}` |
| Third-Party AI API Features (Thought Translator / Suggester / Enhancer / LLM Proxies) | **Explicitly Excluded** | — |
| Context Vial (Liquid Flask) | **Explicitly Excluded** | — |
| 3D Keyboard Periodic Model Picker | **Explicitly Excluded** | — |

---

## 8. Implementation Milestones

1. **Milestone 1 — Live Antigravity Attach, Native Geometry & Dual-Zone Materiality**:
   - Align `apogee-protocol` & `theme-optics` to the Dual-Zone Materiality model (Zone A Canvas Well + Zone B Chrome Shell independent opacity/blur), remove host geometry overrides, and wire VF font stack (`Noto Sans SC` + reserved serif tokens).
   - Live-attach `apogee-daemon` against Antigravity (`APOGEE_ASSETS_DIR` hot-reload), inspect real DOM slots, Swarm UI target topology (`Target.setAutoAttach` / strict-CSP CSS push fallback if required), calibrate `HostAdapter` + host CSS tokens, and align `@apogee/ui-kit` geometry to AGY.
2. **Milestone 2 — Stage Engine, Wallpaper Engine & OKLCH Adaptive Palette**:
   - Implement Steam Workshop scanning (`431960`), one-shot `ffmpeg` hardware loop baking (NVENC/VideoToolbox/VAAPI), Rust-side pre-blurred dual-zone backing textures, OKLCH/HCT adaptive palette & gradient extractor (`quantette`/`palette`/`material-colors`), Windows `windows-rs` WGC live capture, plus clean-room **Onboarding Ambient Glow** and **Character Sea Ripple** Stage renderers.
3. **Milestone 3 — High-Value Workbench, Micro-Moments & Localization**:
   - Complete `host-i18n` full dictionary + prefix-bucketed template engine, passive local telemetry + `plugins/telemetry-hud` + Home Dashboard, tactile `plugins/effort-slider`, `plugins/workbench` (wired to `apogee-git` + `gix`), `plugins/omni-viewer`, `plugins/chat-mode`, and sprite-based `plugins/mascot`.
4. **Milestone 4 — Cross-Platform Installer & Release CI**:
   - Implement `apogee-daemon install / uninstall` across Windows (`.lnk` shortcut `--remote-debugging-port=0`), macOS (`LaunchAgent`), and Linux (`.desktop` / `systemd --user`), plus GitHub Actions cross-platform release matrix.
