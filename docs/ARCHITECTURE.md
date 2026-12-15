# Apogee (远地点) Architecture & Protocol Specification

> **Clean-Room Specification · MIT License · Cross-Platform (Windows / macOS / Linux)**

---

## 1. Non-Negotiable Architectural Principles

1. **Zero Third-Party AI APIs**: Pure local workbench & optical runtime. No external model translation/suggestion relays, no proxy/TUN hacks, no credential storage.
2. **Zero Runtime Compilers**: All TypeScript, SolidJS, and CSS assets are pre-compiled at build time (Rolldown/Vite + Lightning CSS) and embedded into `apogee-daemon` with `ETag` caching.
3. **Two-Boundary Decoupling**:
   - **Out-of-process isolation (OS level)**: Heavy/platform-specific workers (`apogee-wallpaper`) run as independent child processes supervised by `apogee-daemon`. Disabled = process not spawned (`0 B` RAM, `0%` CPU).
   - **In-renderer isolation (Plugin Contract level)**: Every frontend capability is an independent module under `packages/plugins/*` with zero cross-plugin imports, interacting strictly through the `< 15 KB` `kernel` (`HostAdapter`, `DomEventHub`, `PerfGovernor`, `RpcClient`).
4. **Zero Host Binary Patching**: Never modifies `app.asar`, host binaries, or opens host SQLite DBs for write. Connects solely via local loopback CDP (`127.0.0.1` + `--remote-debugging-port=0`).

---

## 2. System Topology

```text
┌───────────────────────────────────────────────────────────────────────────┐
│  apogee-daemon (Single Rust Binary · ~8–15 MB RSS · <10 ms Cold Start)    │
│  ├─ apogee-cdp        : Target discovery, FSM reconnect, 2 KB bootstrap   │
│  ├─ axum Gateway      : 127.0.0.1 ephemeral port, per-boot CSPRNG token   │
│  │    ├─ GET  /assets/*   (ETag cached ESM/CSS/WASM chunks)               │
│  │    ├─ GET  /ws         (Authenticated JSON/Binary RPC + Event Stream)  │
│  │    └─ GET  /media/*    (Zero-copy HTTP 206 Range for Omni/Wallpaper)   │
│  ├─ apogee-protocol   : SSOT Config + RPC types (ts-rs -> generated-types)│
│  ├─ apogee-platform   : Win (windows-rs) / macOS (objc2) / Linux (xdg)    │
│  ├─ apogee-telemetry  : Passive local quota & token readout (numeric HUD) │
│  ├─ apogee-git        : Pure Rust inline diff (gix + similar, 0 git fork) │
│  └─ WorkerSupervisor  : On-demand spawns/kills `apogee-wallpaper`         │
└───────────────┬───────────────────────────────────────────┬───────────────┘
                │ Local Loopback WS + HTTP                  │ Stdio JSON-RPC / Pipe
                ▼                                           ▼
┌───────────────────────────────────────────┐ ┌─────────────────────────────┐
│  Antigravity Electron Renderer            │ │  apogee-wallpaper (Worker)  │
│  ├─ <2 KB Bootstrap (CDP injected once)   │ │  ├─ Static / Video resolver │
│  └─ @apogee/kernel (<15 KB)               │ │  ├─ Pre-blur sidebar map    │
│       ├─ HostAdapter (DOM selector SSOT)  │ │  ├─ WE Scene Baker (MP4/AV1)│
│       ├─ DomEventHub (1 Observer + RO)    │ │  └─ Live Capture:           │
│       ├─ PerfGovernor (Activity FSM)      │ │       Win: WGC (windows-rs) │
│       └─ PluginRegistry (AbortController) │ │       Linux: WE / PipeWire  │
│            ├─ theme-optics   (Tier 0)     │ │       macOS: SCKit / Video  │
│            ├─ console        (Tier 1)     │ └─────────────────────────────┘
│            ├─ host-i18n      (Tier 1)     │
│            ├─ telemetry-hud  (Tier 1)     │
│            ├─ effort-slider  (Tier 1)     │
│            ├─ workbench      (Tier 1)     │
│            ├─ omni-viewer    (Tier 1)     │
│            ├─ chat-mode      (Tier 1)     │
│            ├─ wallpaper      (Tier 2)     │
│            └─ mascot         (Tier 2)     │
└───────────────────────────────────────────┘
```

---

## 3. Bootstrap, Authentication & Communication Protocol

### 3.1 Minimal CDP Bootstrap (Eliminating Multi-Hundred-KB `Runtime.evaluate`)
CDP is restricted exclusively to:
- `Target.*` (page discovery & attach)
- `Page.addScriptToEvaluateOnNewDocument` (mount `< 2 KB` loader before app paint)
- `Runtime.evaluate` (one-shot attach for already-open windows + clean teardown)

The `< 2 KB` bootstrap payload carries ONLY:
1. `gatewayOrigin`: `http://127.0.0.1:<ephemeral_port>`
2. `sessionToken`: 256-bit hex CSPRNG token rotated on every daemon boot
3. `bootEpoch`: monotonic integer for idempotent hot-reload teardown

It injects `<script type="module" src="${gatewayOrigin}/assets/kernel.js?v=${bootEpoch}">` (or fetches via loopback with token header when CSP restricts `<script>` URLs, falling back seamlessly to `Blob` URL / CDP script eval of the single tiny kernel entry). All runtime business traffic flows over the authenticated loopback WebSocket (`/ws`), **never** saturating CDP with `Runtime.addBinding` JSON ping-pong.

### 3.2 Loopback Security Contract (`axum` Middleware)
Every HTTP and WebSocket request to `127.0.0.1:<port>` MUST pass fail-closed checks:
1. **Loopback bind only**: Listener strictly binds `127.0.0.1:0` (OS-assigned ephemeral port).
2. **`Host` header validation**: Must match `127.0.0.1:<port>` or `localhost:<port>`.
3. **Cross-site rejection**: Reject requests carrying `Sec-Fetch-Site: cross-site`.
4. **Bearer / Query Token**: Constant-time comparison (`subtle` / XOR fold) against the per-boot 256-bit session token.
5. **Path canonicalization**: `/media/*` resolves `canonicalize()`, blocks system/credential directories, and supports strict `Range` byte serving.

### 3.3 RPC & Event Envelope (`apogee-protocol`)
All Rust structs derive `Serialize`, `Deserialize`, and `ts_rs::TS`. Messages over `/ws` are strictly typed discriminated unions (`#[serde(tag = "type", rename_all = "snake_case")]`):
- **Client → Daemon (`ClientMessage`)**:
  - `hello { window_id, kernel_version }`
  - `get_config` / `patch_config { patch }`
  - `activity_changed { state: ActivityState }` (drives `apogee-wallpaper` pause/resume!)
  - `wallpaper_cmd { cmd: WallpaperCommand }`
  - `request_diff { repo_root, file_path }`
  - `ping { seq }`
- **Daemon → Client (`ServerMessage`)**:
  - `welcome { daemon_version, boot_epoch, config, capabilities }`
  - `config_updated { config, revision }`
  - `telemetry_snapshot { quota, context, daemon_rss_kb }`
  - `wallpaper_state { status: WallpaperStatus }`
  - `diff_result { request_id, hunks }`
  - `pong { seq, daemon_rss_kb }`

---

## 4. `PerfGovernor` State Machine & Zero-Jank Compositing

### 4.1 Explicit Activity FSM (`packages/kernel/src/perf-governor.ts`)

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
       │ wheel/     │     │ 300ms      │ host stream
       │ scroll     │     │ hysteresis │ attribute/rate
       └────────────┴──┬──┴────────────┘
                       ▼
                 ┌───────────┐
                 │   Idle    │ (no input > 5s)
                 └───────────┘
```

### 4.2 Tiered Arbitration Table

| Plugin Tier | Examples | `Active` | `Typing` | `Scrolling` / `Streaming` | `Idle` | `Blurred` / `Hidden` |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Tier 0 (`core`)** | `theme-optics`, `HostAdapter`, `DomEventHub` | Full | Full | Full | Full | Minimal |
| **Tier 1 (`workbench`)** | `console`, `host-i18n`, `telemetry-hud`, `effort-slider`, `workbench`, `omni`, `chat-mode` | Full | Full | Throttled non-critical reads (`i18n` skips chat body) | Full | Paused timers |
| **Tier 2 (`ambient`)** | `wallpaper`, `mascot`, `horizon-aura` | Normal FPS cap | Normal | **HARD PAUSE (`0 FPS`)** — worker suspends capture | Low FPS / Sleep | **HARD PAUSE (`0 FPS`)** |

---

## 5. Full-Bleed Dynamic Background + Sidebar Frosted Glass (Zero-Jank Design)

The primary cause of global lag in legacy themes is placing a 60fps video/WebGL canvas under a full window covered with dozens of live `backdrop-filter: blur(...)` surfaces and mutating `:root` CSS variables from pixel readbacks.

Apogee solves this with **Three-Plane Compositing Isolation**:

1. **Plane 0 — Full-Bleed Stage (`#apogee-bg-stage`)**:
   - `position: fixed; inset: 0; z-index: 0; pointer-events: none; contain: strict; isolation: isolate; transform: translateZ(0)`.
   - Renders ONE hardware-decoded `<video>` (MP4/WebM/AV1) or `<img>`. **Zero in-renderer WebGL2 multi-pass shaders.**
2. **Plane 1 — Bounded Sidebar Frosted Glass (Two User-Selectable Strategies)**:
   - **`prebaked` (Default for dynamic video / Wallpaper Engine — ~0.1 ms GPU cost)**:
     - The `apogee-wallpaper` worker generates a tiny pre-blurred texture / low-res ambient tint for static media (once on load) or ultra-low-frequency blurred backing (`<= 4 Hz` only while `Active`, `0 Hz` during `Streaming`/`Scrolling`).
     - The sidebar renders this pre-blurred backing clipped strictly to the sidebar rect + a crisp 1px hairline right divider + fine tonal scrim (`rgba(...)`). Visually indistinguishable from frosted glass, with **zero real-time Chromium `backdrop-filter` pass over the video**!
   - **`native-backdrop` (Opt-in on dGPU / Apple Silicon)**:
     - Applies `backdrop-filter: blur(18px) saturate(1.15)` **strictly and exclusively to the single outer sidebar shell** (`contain: layout style paint`), never to nested sidebar rows, never to chat bubbles, never to the scrolling viewport.
3. **Plane 2 — Main Conversation / Reading Canvas**:
   - Uses a **pure alpha-blended translucent scrim** (`--apogee-canvas-scrim`, `0%–100%` configurable) with **`backdrop-filter: none`**.
   - Scrolling and 100-token/sec AI streaming composite via pure single-pass GPU alpha blending at native display refresh rate (120–360 Hz).

### 5.1 Wallpaper Engine Cross-Platform Strategy (`apogee-wallpaper`)
Implemented behind a single Rust trait `WallpaperProvider`:
- **Static & Local Video (Win / macOS / Linux)**: Zero-copy HTTP `206 Range` direct playback + one-shot Rust palette/blur baking.
- **WE Scene → Baked Loop (Recommended Default across Win / macOS / Linux)**: One-shot hardware-encoded seamless loop (10–30 s WebM/HEVC) cached locally. Runtime playback is pure browser `<video>` hardware decode (`< 1%` CPU, zero capture overhead).
- **WE Live Capture (Opt-in for live clocks/audio-reactive scenes)**:
  - **Windows**: `windows-rs` Windows Graphics Capture (WGC) + Direct3D11 + MediaFoundation hardware stream.
  - **Linux**: Bridges `linux-wallpaperengine` / PipeWire offscreen source.
  - **macOS**: `ScreenCaptureKit` or local video/baked pack.
  - **Strict Backpressure**: On `PerfGovernor` entering `Streaming`, `Scrolling`, `Blurred`, or `Hidden`, `apogee-daemon` relays `Pause` over IPC and the worker halts frame capture immediately.

---

## 6. Decoupling Contracts for Major Subsystems

### 6.1 `HostAdapter` (`packages/kernel/src/host-adapter.ts`)
The **ONLY** file in the entire repository permitted to contain Antigravity DOM selectors (`[data-testid=...]`, layout class hooks). Exposes semantic handles:
- `getShell()`, `getSidebar()`, `getConversationViewport()`, `getComposer()`, `getComposerFooter()`, `getModelMenuAnchor()`, `isStreamingActive()`.
When Antigravity ships a DOM change, only `host-adapter.ts` is updated.

### 6.2 `DomEventHub` (`packages/kernel/src/dom-hub.ts`)
- Owns the **single** `ResizeObserver` (caches element rects, eliminating scattered `getBoundingClientRect()` forced reflows).
- Owns scoped `MutationObserver` slots bound to specific `HostAdapter` containers — never attaches an unfiltered `subtree: true` observer to `document.body` per plugin.
- Batches DOM reads and writes in two separated phases (`read()` → `write()`) within a single animation frame.

### 6.3 Mascot Plugin (`packages/plugins/mascot`)
- Runs sprite animation & stacking physics inside a dedicated **`OffscreenCanvas` Web Worker** (graceful fallback to a single low-overhead `<canvas>` anchored above the composer via `ResizeObserver` cached bounds — zero DOM node churn per frame).
- Subscribes to `PerfGovernor`: immediately transitions to sleep/0fps on `Streaming`, `Scrolling`, `Blurred`, or `Hidden`.

### 6.4 Host Localization Plugin (`packages/plugins/host-i18n`)
- Fetches ONLY the active locale's compact dictionary from `apogee-daemon` (HTTP cached).
- Exact strings (`> 90%` of UI) use native V8 `Map.get()` (`O(1)`).
- Dynamic parameterized templates use a pre-bucketed prefix matcher / optional Rust WASM `RegexSet` (`O(L)` single-pass scan).
- **Container Pruning**: Subscribes only to UI chrome regions from `DomEventHub`; physically skips conversation markdown bodies, code blocks, Monaco editors, and user inputs (`0 ms` cost during AI streaming).

---

## 7. Feature Scope Matrix

| Category | Status in Apogee | Architecture Owner |
| :--- | :--- | :--- |
| Architectural Themes (4 presets) & Optical Surfaces | **Included (Redesigned)** | `plugins/theme-optics` |
| Full-Bleed Dynamic Background + Sidebar Frosted Glass + WE | **Included (Process-Isolated)** | `apogee-wallpaper` + `plugins/wallpaper` |
| Pixel Companions / Mascot Stacking | **Included (Worker-Isolated)** | `plugins/mascot` |
| Host & Swarm Localization (汉化 / i18n) | **Included (Pruned O(1)+Automaton)** | `plugins/host-i18n` |
| Precision Control Center (`Apogee Console`) | **Included (Flat Hairline Redesign)** | `plugins/console` (SolidJS + Shadow DOM) |
| Quota & Context Telemetry HUD + Home Dashboard | **Included (Numeric/Bar — NO Vial)** | `apogee-telemetry` + `plugins/telemetry-hud` |
| Reasoning Effort Detent Slider | **Included (Precision Redesign)** | `plugins/effort-slider` |
| Workbench Suite (Rust `gix` Diff, Omni Viewer, Chat Mode, Code Fold, `/btw`, Drafts, Partitions) | **Included** | `apogee-git` + `plugins/workbench` / `omni-viewer` / `chat-mode` |
| Third-Party AI API Features (Thought Translator / Suggester / Enhancer) | **Excluded** | — |
| Context Vial (Liquid Flask) | **Excluded** | — |
| 3D Keyboard Periodic Model Picker | **Excluded** | — |
