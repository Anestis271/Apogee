# Apogee (远地点) Architecture & Protocol Specification

> **English** | [简体中文](./ARCHITECTURE.zh-CN.md)
>
> **Clean-Room Specification · MIT License · Cross-Platform (Windows / macOS / Linux)**
>
> **Implementation Status**: Sections and topology items are explicitly tagged `[Implemented]`, `[Stub]`, or `[Planned M2/M3/M4]` to distinguish current code from the Milestone 2–4 roadmap.

---

## 1. Non-Negotiable Architectural Principles & Invariants

1. **100% Clean-Room MIT & Offline-First**: Zero third-party AI APIs (no Thought Translator, Prompt Suggester, Prompt Enhancer, outbound LLM proxies, or API key vaults). Never copy GPL-3.0/GPLv2 code or assets (nor bundle GPL-compiled binaries like `ffmpeg`).
2. **Zero Runtime Compilers**: All TypeScript, SolidJS, and CSS assets are pre-compiled at build time (Vite + Lightning CSS) and embedded into `apogee-daemon` via `rust-embed` with `ETag` caching.
3. **Two-Boundary Decoupling**:
   - **Out-of-process isolation (OS level)**: Heavy/platform-specific media & OKLCH color extraction (`apogee-wallpaper`) runs as an independent child process supervised by `apogee-daemon`. Disabled = process not spawned (`0 B` RAM, `0%` CPU).
   - **In-renderer isolation (Plugin Contract level)**: Every frontend capability is an independent module under `packages/plugins/*` with zero cross-plugin imports, interacting with the host strictly through `@apogee/kernel` (`HostAdapter`, `DomEventHub`, `PerfGovernor`, `GatewayModuleLoader`, `PluginRegistry`, `RpcClient`). Shared frontend engines live in workspace packages `@apogee/soft-glass` (`packages/soft-glass`), `@apogee/motion` (`packages/motion` — pure-TS zero-dependency zero-overshoot critically-damped motion engine), and `@apogee/ui-kit` (`packages/ui-kit`), imported by plugins (`theme-optics`, `console`, and future M2–M4 plugins) — **NEVER imported by `@apogee/kernel`** (enforced statically by `scripts/check-boundaries.mjs`) so `kernel.js` stays a single self-contained chunk for CSP Blob bootstrap fallback.
4. **Zero Host Binary Patching**: Never modifies `app.asar`, host binaries, or opens host SQLite DBs for write. Connects solely via local loopback CDP (`127.0.0.1` + `--remote-debugging-port=0`).
5. **Static Boundary Fitness Gate (`node scripts/check-boundaries.mjs`) `[Implemented]`**:
   - **Zero** cross-plugin imports (static, dynamic `import()`, or relative path traversal like `../../other-plugin`).
   - **Zero** raw Antigravity selectors (`data-testid=` / `.agy-`) outside `packages/kernel/src/host-adapter.ts` across all production `.ts`, `.tsx`, and `.css` files under `packages/`.
   - **Zero** `new MutationObserver` outside `packages/kernel/src/dom-hub.ts`.
   - **Zero** unsafe HTML write sinks (`innerHTML` / `outerHTML` / `insertAdjacentHTML`) in production `packages/` (including `@apogee/soft-glass`, where all SVG `<filter>`/`<defs>` nodes use `document.createElementNS`, and even in comments due to raw regex enforcement).
   - **Zero** `@apogee/kernel` imports of `@apogee/soft-glass`, `@apogee/motion`, or `@apogee/ui-kit` (preserving single-chunk `kernel.js` for CSP Blob bootstrap fallback).
6. **Zero Visual Performance Contamination & Strict Non-Nesting**:
   - **Hard Ban on Naive Mass-List Blur & Nested Soft Glass**: Never apply naive `backdrop-filter` across scrolling conversation containers or large unbounded lists. **Nested Soft Glass inside Soft Glass is strictly forbidden** — enforced both structurally (leaf backing plates for menus with DOM-child submenus, Overview Panel `single` vs `cards` mutual exclusion, flat translucent accents on Region A) and by a runtime ancestor guard that refuses attachment inside an existing Soft Glass ancestor. Overlapping floating Soft Glass surfaces (e.g., Model Picker over Prompt Composer, `Thinking effort` submenu beside Model Picker, Console over Region A/Overview) are allowed and resolved cleanly via Plane-3 SDF occlusion.
   - **Permitted Compositor-Locked Bubble Glass**: Verified compositor-locked SVG Soft Glass on User Message Bubbles is explicitly permitted under strict performance guards (`isolation: auto` backdrop-root unlock on scroll ancestors, shared `IntersectionObserver` culling with `rootMargin: '260px 0px'`, exact-box `<filter>` sizing backed by `4px`-quantized `SdfMapCache` PNG deduplication (`sizeQuantization: 4`) so all 4 optical rims align flush with zero bottom/right overhang and minimal `toDataURL` churn, and rAF-coalesced `ResizeObserver` updates). Assistant replies stay flat on Region B.
   - Never read video/canvas pixels on the renderer main thread (`getImageData` strictly forbidden) or animate `:root` CSS vars on a high-frequency timer.
   - Dynamic Plane-0 stages (video, WE, ambient glow, character sea ripple) and mascot drop to `0 FPS` whenever `PerfGovernor` enters `streaming`, `scrolling`, `blurred`, or `hidden` (enabled by default; see §4); Plane-3 `GlassPointLightEngine` auto-sleeps to `0 FPS` when cursor motion settles, pointer leaves, or `PerfGovernor` suspends.

---

## 2. System Topology

```text
┌───────────────────────────────────────────────────────────────────────────┐
│  apogee-daemon (Single Rust Binary · ~8–15 MB RSS · <10 ms Cold Start)    │
│  ├─ apogee-cdp        [Implemented]: Multi-target discovery (Primary +    │
│  │                      SubPanel), flat Browser-WS attach, <1.5 KB boot,  │
│  │                      zero-residue shutdown teardown                    │
│  ├─ axum Gateway      [Implemented]: 127.0.0.1:0, 256-bit CSPRNG token    │
│  │    ├─ GET /assets/*    (ETag cached embedded ESM/CSS)                  │
│  │    ├─ GET /fonts/*     [Implemented] (Streaming external VF fonts)     │
│  │    ├─ GET /ws          (Authenticated JSON RPC + AdaptivePalette replay│
│  │    │                    + Shutdown broadcast)                          │
│  │    └─ GET /media/file  (Constant-64KiB streaming 200 OK & 206 Range)   │
│  ├─ apogee-protocol   [Implemented]: SSOT Config v3 + RPC (ts-rs -> TS)   │
│  ├─ apogee-platform   [Implemented; OS hooks M2/M4]: Paths, atomic write, │
│  │                      RSS probe, media path guard; future Win/Mac/Linux │
│  ├─ apogee-telemetry  [Stub -> M3]: Passive read-only local quota/tokens  │
│  ├─ apogee-git        [Implemented; gix HEAD M3]: Pure Rust Myers diff    │
│  └─ WorkerSupervisor  [Implemented]: Multi-window WindowActivityAggregator│
│                         + on-demand worker lifecycle & palette caching    │
└───────────────┬───────────────────────────────────────────┬───────────────┘
                │ Local Loopback WS + HTTP                  │ Stdio JSON-lines IPC
                ▼                                           ▼
┌───────────────────────────────────────────┐ ┌─────────────────────────────┐
│  Antigravity Electron Renderers           │ │  apogee-wallpaper           │
│  [Primary Workbench + Isolated SubPanels] │ │  [OKLCH Active; WE -> M2]   │
│  ├─ <1.5 KB Bootstrap (role-tagged)       │ │  ├─ Static / Video-frame    │
│  └─ @apogee/kernel [Implemented]          │ │  │   64x36 RGB24 -> Pure-   │
│       │ (NEVER imports @apogee/soft-glass)│ │  │   Rust OKLab/OKLCH       │
│       ├─ GatewayModuleLoader (CSP Blob)   │ │  │   (AdaptivePalette +     │
│       ├─ HostAdapter (DOM + Geom SSOT)    │ │  │    6-stop lightStops)    │
│       ├─ DomEventHub (RO+gBCR, merged MO) │ │  ├─ WE Video / Scene Capture│
│       ├─ PerfGovernor (7-state FSM)       │ │  │   + Cross-fade Loop [M2] │
│       └─ PluginRegistry (AbortController) │ │  └─ Live Capture [M2]:      │
│            ├─ theme-optics   (Tier 0) ◄───┼─┤       Win: WGC (windows-rs) │
│            ├─ console        (Tier 1*)◄─┐ │ │       Linux: linux-we/PW    │
│            │   └── shared @apogee/soft-glass└─────────────────────────────┘
│            │       (SVG filter + WebGL2 Point Light; Primary only)
│            ├─ host-i18n      (Tier 1)     │
│            ├─ telemetry-hud  (Tier 1* M3) │  * Primary surface only;
│            ├─ effort-slider  (Tier 1* M3) │    SubPanel targets (Swarm UI,
│            ├─ workbench      (Tier 1* M3) │    artifact webviews, OOPIFs)
│            ├─ omni-viewer    (Tier 1* M3) │    mount lightweight satellite
│            ├─ chat-mode      (Tier 1* M3) │    `theme-optics` (palette/VF,
│            ├─ wallpaper      (Tier 2*)    │    zero WebGL2 Soft Glass) +
│            └─ mascot         (Tier 2*)    │    optional `host-i18n`.
└───────────────────────────────────────────┘
```

---

## 3. Bootstrap, Multi-Target CDP, Security & Shutdown Lifecycle

### 3.1 Strict CDP Allowlist (`crates/apogee-cdp/src/lib.rs`) `[Implemented]`
CDP is permanently restricted to the **exact 8 methods** below:
- `Target.getTargets`, `Target.setDiscoverTargets`, `Target.attachToTarget`, `Target.detachFromTarget`
- `Page.addScriptToEvaluateOnNewDocument`, `Page.removeScriptToEvaluateOnNewDocument`
- `Runtime.evaluate`
- `Browser.getVersion`

Never touch `Network.*`, `Debugger.*`, `Fetch.*`, `Input.*`, `app.asar`, host binaries, or host SQLite write locks.

> **Nested Dual-Layer OOPIF Review Gate**: If live Antigravity inspection confirms that Swarm UI or extension webviews use nested dual-layer OOPIFs invisible to `Target.getTargets`, expanding the allowlist to 9 methods (`Target.setAutoAttach`) requires an explicit security review enforcing: (1) `waitForDebuggerOnStart: false`, (2) adding a non-RPC event dispatch channel to `CdpSession`, (3) running `classify_target` on every `Target.attachedToTarget` event and immediately calling `Target.detachFromTarget` for every non-allowlisted target without injecting scripts.

### 3.2 Multi-Target Attachment & Token Isolation `[Implemented]`
- **Discovery**: `apogee-cdp` parses both port and optional Browser WebSocket path (line 2: `/devtools/browser/...`) from `DevToolsActivePort`, merging `/json/list` with browser-level `Target.getTargets`.
- **Classification & Strict `localhost` Exclusion**:
  - `TargetRole::Primary`: Main workbench `page` targets using explicit Electron/host schemes (`vscode-file://`, `app://`, `file://`).
  - `TargetRole::SubPanel`: Local trusted `webview` / OOPIF `iframe` targets (`vscode-webview://`, `webview://`, `plugin://`, `plugin:`, or trusted host schemes).
  - **Hard Security Exclusion**: External internet origins AND **arbitrary `http(s)://localhost:*` / `127.0.0.1:*` / `[::1]:*` pages** are REJECTED by default so opening a local dev server inside Antigravity's built-in `Browser` pane can NEVER steal the 256-bit `sessionToken` or read local files via `/media/file`. Local HTTP workbench testing requires explicit opt-in via `APOGEE_DEV_HOST_ORIGIN` (strictly validated loopback origin). `devtools://`, `chrome://`, `chrome-extension://`, `about:`, `data:`, `blob:`, and Apogee's own gateway origin are always blocked.
- **Satellite Mode on `SubPanel`**: Receives the `< 1.5 KB` bootstrap tagged with `role: "sub-panel"`. Only lightweight `theme-optics` (palette tokens, VF typography, transparent stage passthrough — **Soft Glass SVG/WebGL2 initialization is strictly gated to `surfaceRole === 'primary'`**) and (when `localizeSwarm` is enabled) `host-i18n` mount.
- **CSP Fallback Tiers**:
  - *Tier 1 (Implemented)*: `GatewayModuleLoader` falls back from native ESM `import()` to authenticated `fetch()` (`X-Apogee-Token`) + recursive relative-chunk (`./`, `../`) `blob:` URL rewriting with per-path Blob caching, concurrent cycle-deadlock prevention, and `dispose()` cleanup. Because `@apogee/kernel` never imports `@apogee/soft-glass`, `kernel.js` stays a single self-contained chunk for bootstrap's fallback, while `theme-optics` and `console` resolve the exact same live `@apogee/soft-glass` chunk singleton even under Blob ESM fallback.
  - *Tier 2 — Zero-Network Strict-CSP Sub-Panel Contingency `[Planned]`*: If a sandboxed webview blocks `127.0.0.1` in `connect-src`/`ws:`, daemon detects missing `/ws` `Hello` after timeout (or explicit error from `Runtime.evaluate`), switches that target to **Direct CSS Push Mode** over its flat CDP session via `document.adoptedStyleSheets` (`new CSSStyleSheet()`, bypassing `style-src 'nonce-...'`), pushes updated CSS tokens on `config_updated`, and registers a zero-residue teardown hook.

### 3.3 Loopback Security Contract (`crates/apogee-daemon/src/security.rs`) `[Implemented]`
Every HTTP and WebSocket request to `127.0.0.1:<port>` passes fail-closed checks:
1. **Loopback bind only**: Strictly binds `127.0.0.1:0` (OS-assigned ephemeral port).
2. **Strict single `Host` header**: Requires exactly ONE `Host` header matching `127.0.0.1:<port>`, `localhost:<port>`, or `[::1]:<port>` (RFC-strict digits-only port, rejecting duplicates, wrong ports, and `+port`).
3. **Cross-site & Origin defense**: Rejects any `Sec-Fetch-Site: cross-site` header (including duplicates/comma lists) and rejects external, multi-origin, malformed, or duplicate `http(s)://` `Origin` headers while allowing Electron renderer origins (`vscode-file://`, `vscode-webview://`, `app://`, `file://`, `null`, strict loopback).
4. **Constant-time Token Check**: Rejects duplicate `X-Apogee-Token` headers; compares header (taking strict precedence over query `token`) using XOR-fold constant-time equality against the per-boot 256-bit CSPRNG token.
5. **Media Streaming & Path Canonicalization (`media.rs`)**: `/media/file` resolves `canonicalize()`, blocks credential/secret trees (`is_safe_media_path`), streams full `200 OK` responses in constant 64 KiB chunks (never truncating large static wallpapers), and serves single-range `206 Partial Content` chunks capped at 4 MiB (`416` on invalid/multi-range).

### 3.4 Zero-Residue Teardown Lifecycle `[Implemented]`
Every attached target tracks its `CdpSession`, optional flat `sessionId`, and `Page.addScriptToEvaluateOnNewDocument` script `identifier`. On graceful daemon shutdown (`Ctrl+C`):
1. CDP supervisor stops accepting new targets.
2. Daemon broadcasts `ServerMessage::Shutdown` over `/ws` so connected kernels immediately cancel reconnect timers and invoke `__apogeeTeardown()` — disposing `SoftGlassEngine` / `GlassPointLightEngine` WebGL2 canvases, per-`TreeScope` SVG `<defs>`, `#apogee-region-a-glass`, leaf backing plates, `data-apogee-owned="1"` nodes, and restoring all original inline styles.
3. Daemon runs `Page.removeScriptToEvaluateOnNewDocument`, `Runtime.evaluate(__apogeeTeardown)`, and `Target.detachFromTarget` in parallel across all attached targets (1.5s bounded timeout).
4. `WallpaperSupervisor` stops `apogee-wallpaper` (`0 B` residual).

### 3.5 RPC, Protocol & Config Schema v4 (`apogee-protocol`) `[Implemented]`
All Rust structs derive `Serialize`, `Deserialize`, and `ts_rs::TS` (`cargo test -p apogee-protocol export_bindings` purges stale `.ts` files in `packages/generated-types/src/` before regenerating bindings and `index.ts`):
- **Client → Daemon (`ClientMessage`)**: `hello { window_id, kernel_version, surface_role? }`, `get_config`, `patch_config { patch }`, `activity_changed { state }`, `wallpaper_command { command }`, `request_diff { request_id, repo_root, file_path, base_text }`, `ping { seq }`.
- **Daemon → Client (`ServerMessage`)**: `welcome`, `config_updated`, `wallpaper_state`, `adaptive_palette_updated`, `adaptive_palette_cleared`, `telemetry_snapshot`, `diff_result`, `host_focus_changed`, `host_pointer_moved`, `pong`, `error`, `shutdown { reason }`.
- **Schema v4 (`CURRENT_SCHEMA_VERSION = 4`) — Unified Color Scheme & Stage Architecture**:
  - **Unified Color Scheme (`ThemeConfig.colorScheme`)**: Replaced fragmented `PaletteId`, `followHostScheme`, `LightGradientPreset`, and `AuroraPalettePreset` with `ColorSchemeConfig { mode: ColorThemeMode ("preset" | "follow-background"), preset: ColorThemePreset ("prism" | "aurora" | "cobalt" | "nebula" | "amber" | "mono") }`. Dark/light base always follows Antigravity's native setting automatically.
  - **Minimal Soft Glass Controls (`ApogeeConfig.softGlass`)**:
    - `masterIntensity: f32` — cursor point-light master intensity clamped to `0.0..=3.0` (default `1.65`, NaN sanitized to `1.65`).
    - `pureWhiteLight: bool` (default `false`) — optional override switching cursor point-light to neutral soft white (`#fffdf7`) while keeping accents, UI gradients, and `Aurora Ripple` synchronized with the Color Scheme.
  - **Unified Stage Source (`WallpaperConfig.source`)**: Removed redundant `wallpaper.enabled` boolean; `WallpaperSource::None` cleanly disables Plane-0 stage, while `AuroraRipple` ("Follow Color Scheme"), `StaticImage`, `VideoLoop`, `WallpaperEngineBaked`, and `WallpaperEngineLive` activate it (`is_active()`, `is_media_backed()`, `supports_follow_background()`, `extractable_media_path()`). `WallpaperConfig.auroraRipple` drops `palette` and keeps `frameRate` (`"native"` | `"60"` | `"30"`), intensity/motion sliders, and interaction toggles.
  - **Extended `AdaptivePalette` & Lifecycle**: Added `PaletteTokenSet.ui_gradient_stops` (6 scheme-calibrated `#rrggbb` stops per dark/light set), `AdaptivePalette.is_monochrome`, `DaemonCapabilities.we_workshop_supported`, and `ServerMessage::AdaptivePaletteCleared` (broadcast whenever extractable media disappears or changes path, while stopping `apogee-wallpaper` to `0 B` RAM on `None`/`AuroraRipple`).
- **Clean Parser Contract (`parse_config_json`)**: Config structs use `#[serde(default)]` at every level. `parse_config_json()` parses Schema v4 `config.json` cleanly (zero legacy v1/v2/v3 migration branches), ignores unknown/removed keys, clamps extreme/NaN numeric fields, and recovers valid sibling sections (`theme`, `softGlass`, `typography`, `wallpaper`, `mascot`, `i18n`, `telemetry`, `workbench`) independently if a single section is malformed.

---

## 4. `PerfGovernor` 7-State FSM & Multi-Window Arbitration `[Implemented]`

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
       │ wheel/     ┌─────┘  │  │ 5s no input      │ host stream
       │ scroll     │        │  ▼                  │ selector
       │      ┌─────┴─────┐  │ ┌───────────┐       │
       │      │  Typing   │  │ │   Idle    │       │
       │      └─────▲─────┘  │ └───────────┘       │
       └────────────┴──keydown─────────────────────┘
```

| Plugin Tier | Examples | `Active` | `Typing` | `Scrolling` / `Streaming` | `Idle` | `Blurred` / `Hidden` |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Tier 0 (`core`)** | `theme-optics`, `HostAdapter`, `DomEventHub` | Full | Full | Full | Full | Minimal |
| **Tier 1 (`workbench`)** | `console`, `host-i18n`, `telemetry-hud`, `effort-slider`, `workbench`, `omni-viewer`, `chat-mode` | Full | Full | Throttled non-critical reads (`i18n` skips chat body) | Full | Paused timers |
| **Tier 2 (`ambient`)** | `wallpaper` (all Stage sources), `mascot` | Normal FPS cap | Normal | **HARD PAUSE (`0 FPS`)*** | Optional low-FPS cap / sleep hint | **HARD PAUSE (`0 FPS`)*** |

*\*`PerfGovernor` supports hard-suspending Tier-2 ambient rendering to `0 FPS` on `scrolling`/`streaming`/`blurred`/`hidden` via explicit flags (`WallpaperConfig.pauseOnStreaming` / `WallpaperConfig.pauseOnBlur`, both default `false` for continuous ambient motion; `MascotConfig.pauseOnStreaming`, default `true`). Plane-3 `GlassPointLightEngine` stays active on `blurred` so unfocused hover over unoccluded window regions illuminates Soft Glass smoothly (driven by `@apogee/kernel`'s dual-source `HostPointerHub` + `apogee-daemon`'s read-only OS `HostPointerTracker` stream, eliminating `-webkit-app-region: drag`, Swarm OOPIF `<iframe>`, and Built-in Browser `WebContentsView` blind spots), hard-suspends on `hidden` or `theme.motion === 'off'`, and auto-sleeps (`cancelAnimationFrame`, `0 FPS`) whenever cursor damping converges or the pointer leaves the window.*

- **Multi-Window Aggregation (`WindowActivityAggregator`) `[Implemented]`**: Tracks `ActivityState` per connected primary `window_id` in `apogee-daemon` and suspends the shared `apogee-wallpaper` worker ONLY when **every** connected primary window requests suspension (never letting an unfocused secondary window freeze an active foreground window).

---

## 5. Full-Bleed Stage, Soft Glass Four-Plane Architecture & Adaptive OKLCH `[Implemented; WE Planned M2]`

Apogee replaces legacy CSS frosted-glass backdrops with the **Soft Glass (`@apogee/soft-glass`)** architecture across **four strictly decoupled optical planes**.

### 5.1 Shared Workspace Package (`packages/soft-glass` / `@apogee/soft-glass`) `[Implemented]`
- **Modules**: `types.ts`, `color-themes.ts` (SSOT 6-theme catalog + `resolveColorTheme()` + `buildUnifiedPointLightPatch()`), `sdf-maps.ts`, `svg-glass-filter.ts`, `point-light.ts`, `gpu-glass-compositor.ts` (Tier-1 Unified WebGL2 Dual-Kawase + Fused Analytical Soft Glass & 3D Point-Light Compositor), `smooth-height.ts`, `index.ts` (deliberately omits any Plane-0 stage renderer so zero `@webgpu/types` dependency is required and Plane 0 remains solely owned by `packages/plugins/wallpaper`).
- **Locked Optical Defaults**: Preserves all **37 `SOFT_GLASS_BASE_OPTICS` parameters** and all shape-independent **`prism-sectoral`** point-light physics defaults verbatim with **zero UI knobs**; ONLY per-surface native geometry (dimensions, border/inner corner radii, squircle exponent, shape) varies internally, and ONLY `softGlass.masterIntensity` (`0.0..=3.0`, default `1.65`) + `softGlass.pureWhiteLight` are user-configurable (colors derive automatically from `theme.colorScheme`).
- **Multi-Plugin Singleton Sharing**: Exports ref-counted `getSharedSoftGlassEngine(doc)` / `releaseSharedSoftGlassEngine(doc)` per `Document` so `theme-optics` and `console` share one live `SoftGlassEngine` and one `GlassPointLightEngine` WebGL2 overlay while maintaining zero cross-plugin imports, disposing completely when the last plugin releases.
- **Boundary & Lifecycle Discipline**: Stamps `data-apogee-owned="1"` on every injected `<svg>` defs host and point-light `<canvas>`, builds all SVG filter subtrees via `document.createElementNS`, exports `clearSoftGlassModuleCaches()` for clean Vitest isolation, and degrades cleanly in `happy-dom`/headless environments without WebGL2.

### 5.2 Four-Plane Optical Stacking Topology

1. **Plane 0 — Full-Bleed Stage (`#apogee-bg-stage`) `[Implemented; WE Planned M2]`**:
   - Owned exclusively by `packages/plugins/wallpaper` (`position: fixed; inset: 0; pointer-events: none; contain: strict; isolation: isolate; transform: translateZ(0)`).
   - Hosts one active Stage source: `StaticImage`, `VideoLoop` (`<video>` hardware decode), `WallpaperEngine` (Baked/Live, M2), or the unified clean-room **`AuroraRipple`** single-context WebGL2 multi-pass stage (zero VBOs, 1 empty VAO across all 3 fullscreen passes — Pass 1: anti-banded linear-light + 3-channel TPDF Quintic rotated-fBm billowing bottom aurora (`0.245` base reach, height-graduated 3-zone ramp with irregular undulating `+20%` lower caustic peak ribbon) + opt-in (`edgeAurora`, default `false`) compact Left sidebar & 30%-height Top titlebar Region A perimeter bands with multi-speed horizontal spectral flow and synchronized click refraction; Pass 2: single-eval conformal perspective fan-radial halftone dot matrix `HALFTONE_DOT_FS` strictly inside the bottom aurora's billowing crest transition band with upward evaporation drift, `sqrt(auroraAlpha)` zero-orphan constraint, and Nyquist anti-moire fade; Pass 3: HiDPI monospace alphanumeric glyph atlas driven by a CFL-safe 2D damped wave PDE with shared fBm bottom/perimeter aurora backlighting and zero-CPU / zero-upload `cellData` dirty-skip on unchanged frames, plus conformal perspective Canvas 2D fallback), running at selectable `AuroraFrameRate` (`native` VSync default, `60`, or `30` FPS with zero `idle` down-throttling while focused; `100%` `motionSpeed` calibrated to `1.3×` internal simulation rate), `MotionTier` (`reduced`/`off` static frame), and `PerfGovernor` `0 FPS` suspension.
2. **Plane 1 & Tier-1 Unified WebGL2 GPU Glass Compositor (`#apogee-gpu-glass-canvas`, `z-index: -1`) `[Implemented]`**:
   - Replaces redundant per-surface Chromium `backdrop-filter: url(#...)` SVG readbacks for all **Plane-0-only** Soft Glass surfaces (**Region A** top-left `l-panel` / collapsed topbar `rect` with signed `armWidthPx`, **New Conversation Context Pill**, and authenticated `postMessage`-bridged **Swarm Overview cards** & **Swarm Honeycomb Hive 5–19 hexagons**) with a single-context WebGL2 compositor mounted strictly after `#apogee-bg-stage` (`z-index: -2`) and strictly before `#root` (`z-index: 0+`):
     - **Zero-Copy Plane-0 Capture & Shared 5-Level Dual-Kawase Pyramid**: `wallpaper` stamps `data-apogee-stage-kind` / `data-apogee-stage-opacity`, sets `crossOrigin = 'anonymous'` on media + `preserveDrawingBuffer: true` on `AuroraRipple`, and broadcasts `apogee:stage-frame` (on Aurora draw, image load, and `requestVideoFrameCallback`). `GpuGlassCompositor` uploads Plane 0 strictly GPU-to-GPU (`texImage2D`, zero CPU `getImageData`), normalizes `object-fit: cover` UV & `wallpaper.opacity` over `--apogee-zone-b` (`L0`), and builds a shared 5-level Dual-Kawase pyramid (`L1` $\sigma\approx 6.5$, `L2` $\sigma\approx 15$, `L3` $\sigma\approx 32$, `L4` $\sigma\approx 140$ in `linearRGB`) **once per Stage frame** (`< 0.15 ms` dynamic; **`0.00 ms` static image / paused stage**).
     - **Fused Single-Pass Analytical Soft Glass + 3D Point-Light Shader**: Evaluates all 37 locked `SOFT_GLASS_BASE_OPTICS` defaults in one fragment pass — analytical SDF (`l-panel` with signed `armWidthPx`, `rect`, `hexagon`, `hollow-rect`, `uOpenEdges`), 4× RGSS edge AA, continuous per-pixel Snell bevel refraction + 3-channel RGB chromatic dispersion, wide `linearRGB` multiplicative transmittance, grazing caustic rim lensing, directional specular sheen, and fused Plane-3 3D Cursor Point-Light (premultiplied hardware-additive `gl.ONE, gl.ONE_MINUS_SRC_ALPHA` with 6px outward micro-bloom), respecting Browser Hole cutouts (CSS `clip-path` + GPU fragment discard) and sleeping at strict `0 FPS` when Stage & cursor damping settle. Transparently falls back to SVG `#apogee-region-a-glass` / local Swarm SVG whenever WebGL2 is unavailable or context-lost, and auto-restores on `webglcontextrestored`.
     - **Authenticated Cross-Process Swarm Geometry Bridge (`plugin://` ↔ Primary)**: Primary validates `ev.source` strictly against tracked `SubPanelIframeTarget.iframe.contentWindow` instances, clamps every incoming descriptor to the live iframe bounds intersected with Swarm's sticky header `clipTopPx` / `.hv-view` viewport rect (re-projecting cached iframe-local coordinates immediately on split drag with `0ms` lag), and prunes surfaces atomically on tab switch, hide, `pagehide`, or teardown. Delegated Swarm Overview cards retain local `SmoothHeight` (with lockstep `onAnimationFrame` publishing) and Hive retains `z=1` inner-inset emerald progress filaments + `z=2` `.hv-svg` + `z=3` `.hv-bees` while running **0 SVG `<filter>` nodes & 0 local WebGL2 contexts** in Swarm.
   - **Region A Open-Outer Edges & Region B Flush Geometry**: Region A passes `openEdges: { top, right, bottom, left }` on the full L-panel (`{ top, right, left }` on collapsed topbar; `{ top, bottom, left }` on sidebar-only) with signed `armWidthPx` down to `-innerCornerRadius` so outer window borders stay clean while the interior Region A ↔ Region B boundary renders crisp edge optics; Region B sits flush (`--card-gap: 0px`) with native outer `--card-edge` removed and opaque Region A chrome transparentized.
3. **Plane 2 — Tier-2 Lean SVG `backdrop-filter` Surfaces (DOM-Overlapping Overlays & Compositor-Locked Bubbles) `[Implemented]`**:
   - Reserved exclusively for surfaces that overlap live DOM content or require 0-frame hardware compositor scroll lock, strictly enforcing the **Non-Nesting Invariant** (structural + runtime ancestor guard across both Tier-1 `data-apogee-gpu-glass-host="1"` and Tier-2 `leaf-plate` hosts). Every Tier-2 surface uses a unified **leaf backing plate** (`position: absolute; inset: 0; z-index: -2; pointer-events: none`) inside a non-Backdrop-Root local stacking context (`isolation: auto; overflow: visible`; numeric `z-index: 0` when originally `auto`) paired with its `local-underlay` point-light canvas (`z-index: -1`):
     - **Flattened Single-Layer Prompt Composer**: Remains on Tier-2 Lean SVG because Antigravity's `autoscroll-viewport` extends behind the composer (`top: 46 .. bottom`), preserving genuine refractive blurring of scrolling chat messages underneath (`1` card `< 0.6 ms`) with `SmoothHeight`; native `holiday-frost-overlay` is hidden, `holiday-snow-overlay` is offset-adapted, and the New Conversation Device/Project pill routes to **Tier-1 GPU Glass** when active (zero DOM reparenting).
     - **User Message Bubbles**: Remain on compositor-locked Tier-2 Lean SVG (`overflow: visible` outer bubble, native `max-h-[9em] overflow-hidden` inner content, `isolation: auto` scroll-ancestor unlock, `IntersectionObserver` culling `rootMargin: '260px 0px'`, `4px`-quantized `SdfMapCache` + parametric sash-drag support) for 0-frame hardware wheel scroll lock; only 1–3 bubbles are ever active on screen, and assistant replies stay flat on Region B.
     - **Overview Panel (`single` vs `cards` mutual exclusion)**, **Model Picker + DOM-Child Submenus / Permission Selector / Context Viewer**, **Shadow DOM Apogee Console (`.ap-rail`, per-`TreeScope` `<defs>`)**, and **Swarm Floating Overlays (`.hv-card`, `.gif-modal-card`, `.toast`)**: Remain on Tier-2 Lean SVG with Backdrop-Root-free zero-flash popup enter/exit motion (`@apogee/motion` `snappy`/`smooth` springs + child opacity forwarding).
     - **Floating Circular & Pill Action Buttons (`.agy-scroll-bottom` `↑`/`↓` & Swarm `#jump-latest`)**: Remain on Tier-2 Lean SVG to blur scrolling chat / `#feed` messages behind them, using compact single-image non-parametric masks (`allowParametric: false`), geometry-bounded wide scatter (`min(140, max(24, max(W,H)*0.85))`), and **`SurfaceHandle.setFilterSuspended(true)`** `130ms` after hide (restored synchronously before unhide for 0-flash entry) so hidden buttons incur strict **`0` `<fe*>` nodes & `0` GPU blurs**.
     - **Swarm OOPIF Viz Inlining Fix (`scrollbar-width: none`)**: Suppresses Chromium's native composited `cc::PaintedScrollbarLayer` on the cross-origin Swarm OOPIF root while stage passthrough is active (preserving full wheel/trackpad/keyboard scrolling and zero-residue teardown), preventing Chromium Viz `SurfaceAggregator` from isolating the OOPIF into an `alpha = 0` RenderPass and restoring full Soft Glass blur of both Plane 0 and `#feed` text behind `#jump-latest` and floating modals.
     - **Accents on Soft Glass**: Sidebar active conversation row and `+ New Conversation` button sit inside Region A and stay **flat translucent accent fill + native inset hairline border** (never nested Soft Glass).
4. **Plane 3 — Under-Content Native-Stacking WebGL2 `GlassPointLightEngine` `[Implemented]`**:
   - Eliminates top-level overlay z-fighting and text anti-aliasing bloat by placing cursor point-light **strictly above each glass plate and strictly below UI text, carets, icons, and higher-z host controls** (leaving zero top-level `z-index: 2147483009/2147483010` canvases mounted in Apogee; standalone `'overlay'` mode remains lazily available for library callers):
     - **Plane-1 Root Underlay (`pointLightLayer: 'root-underlay'`)**: Mounts a single full-viewport WebGL2 canvas (`sg-point-light-root-overlay`, `mix-blend-mode: normal`) immediately after `#apogee-region-a-glass` at `z-index: -1` (strictly before `#root` at `z-index: 0+`), executing the **exact same single-pass `uRenderRole == 3` premultiplied hardware-additive shader** as Plane 2 & Console (`0` `color-dodge` luminance inversion between dark and light backgrounds, 1 fewer WebGL2 context, zero `backdrop-filter` invalidation, and zero light bleed over sidebar/titlebar text or tooltips).
     - **Plane-2 & Shadow DOM Local Underlay (`pointLightLayer: 'local-underlay'`)**: Runs **one single shared detached offscreen WebGL2 renderer** (never hitting Chromium's 8–16 WebGL context cap) in single-pass `uRenderRole == 3` premultiplied hardware-additive mode (`mix-blend-mode: normal`, `RGB > 0, A = 0` — never triggers Blink's `kIsolateCompositedDescendants` Backdrop Root break inside non-root `z-index` ancestors!) and synchronously GPU-blits ONLY the 1–3 lit surfaces within cursor range into per-surface `<canvas class="sg-point-light-local">` siblings at `z-index: -1` (hidden at `display: none` when unlit for zero compositor overhead). Native Chromium DOM stacking order automatically occludes lower glass glows behind upper controls (scroll-to-bottom `↓` button, tooltips, menus, dialogs) at pixel-exact shape.
   - Runs locked **`prism-sectoral`** physics by default, driven by `softGlass.masterIntensity` (`0.0..=3.0`, default `1.65`), `softGlass.pureWhiteLight` (solid neutral soft white override), and the active unified `theme.colorScheme`'s 6-stop sectoral spectrum (preset or media-backed OKLCH `AdaptivePalette.lightStops`, rebuilding the `256×16` LUT in `< 1 ms`).
   - **Analytical GLSL SDF, Unified Local `(dn, dt)` 3D Collimation, Inside-Glass TIR & 4× RGSS Micro-Bloom**: Evaluates exact analytical SDF + outward unit normals directly per GPU fragment for `rect` (`uShapeKind == 3`), `hollow-rect` (`uShapeKind == 1`), `l-panel` (`uShapeKind == 2`, supporting signed open-back `armW` down to `-innerFilletSpan`), and rounded regular **`hexagon`** (`uShapeKind == 4`, `flat-top` / `pointy-top`) with `uOpenEdges` support; binds `uCollimation` uniformly across **all** shapes (`l-panel`, `hollow-rect`, `openEdges`, `rect`, `hexagon`) in both `root-underlay` and `local-underlay` paths and replaces card-dimension-dependent center vectors with a shape- & size-invariant local `(dn, dt)` 3D-elevated collimation model (`colLever = uCollimation * uLightZ * 0.85`) paired with an anisotropic 3D overhead crest (`sigN`/`sigT`), `uLightInside`-gated near-edge internal TIR waveguide, local dipole `rimOpp`, and facing-wall-safe `orthBell` (`1 - smoothstep(0, 12, dn)`) — guaranteeing exact cross-plane optical symmetry, zero opposing-edge bleed, zero resize jump, and zero 45° cut-locus pop; and applies 4× RGSS analytic edge supersampling (`abs(depth) < 3.0`), `peakD = 0.85` / `fwidth` AA, and `6px` outward pure-chroma diffraction micro-bloom (`uQuadPad = 6`) for alias-free rounded corners even at `dpr = 1.0`.
   - **Unified OS + DOM Pointer Tracking, Cross-Divider Sub-Panel Bridge & `0 FPS` Idle Sleep**: Driven exclusively via `@apogee/kernel`'s `HostPointerHub` (`setExternalPointerControlled(true)` — zero duplicate DOM listeners, zero `window.blur` kill) on **both** `primary` and `sub-panel` surfaces. On `primary`, `HostPointerHub` arbitrates `0ms` capture-phase DOM `pointermove` against `apogee-daemon`'s read-only OS window pointer stream (`HostPointerTracker` -> coalesced `watch` channel -> `ServerMessage::HostPointerMoved`, parked at `0 Hz` with no primary window, `30 Hz` idle, `120 Hz` active delta-only; Windows Win32 FFI implemented, macOS/Linux parity tracked in [CROSS_PLATFORM.md](./CROSS_PLATFORM.md)), and `theme-optics` projects those coordinates into cached visible local `plugin://` / `vscode-webview://` / `webview://` iframe rects within `520px` proximity (`postMessage` `apogee:subpanel-pointer` targeting the iframe's exact origin). On `sub-panel`, `installSubPanelPointerBridgeListener` authenticates strictly via `ev.source === window.parent` and feeds `HostPointerHub.setBridgedPointer()` (preserving local DOM priority while allowing negative cross-divider `x` so cursor light illuminates Swarm cards seamlessly from across the main split divider). Suppresses false DOM `pointerleave`/`mouseout` across `-webkit-app-region: drag` titlebars, Swarm OOPIF `<iframe>`s, and Built-in Browser `WebContentsView`s, supports unfocused unoccluded hover, exponentially damps cursor motion (`damping: 18`), and cancels `requestAnimationFrame` (`0 FPS`) once converged, cursor leaves, or `hidden`/`motion: off` suspends.

#### Parametric Invariant-Tile Dynamic Resize Pipeline & Reusable `SmoothHeight` Primitive `[Implemented]`
To sustain native 180Hz responsiveness during continuous sash drags, sidebar slides, window resizes, and dynamic container height changes with **zero visual compromise** (100% full Soft Glass SVG `<filter>` active on every single resizing frame — zero proxy layers, zero `toDataURL` encodes during motion):
- **Parametric Invariant-Tile Full Soft Glass SVG `<filter>` (`SdfMapCache` + `SvgGlassFilterEngine`)**: Rather than dropping down to simplified resize proxies or re-encoding per-size PNG SDF maps (`canvas.toDataURL`), `SdfMapCache` builds **size-invariant parametric tile packs** keyed by curvature/optics/bucket instead of `(width, height)` (`getParametricRimMaskPack`, `getParametricSpecularMaskPack`, `getParametricGpuRefractionPack`, `getParametricRimLensingPack`, backed by `computeParametricMaskCap`, `computeParametricWedgeBucket`, `computeGpuShellRatios`, and `resolveParametricLayoutMode`):
  - **5 Parametric Layout Modes**: `rect-2d` (8-tile perimeter caps + `2px` straight strips for Overview, Menus, Popovers, Console, Prompt Composer, multi-line User Bubbles), `rect-1d-x` (3-tile horizontal caps + `2px` strip for short fixed-height bars like 1-line User Bubbles and Device/Project pill during horizontal sash drag), `rect-1d-y` (3-tile vertical caps + `2px` strip), `l-panel-open` (3-tile `fillet + horizStrip + vertStrip` anchored to `'arm'` + `'start'`/`'end'` for Region A sidebar slides & window resizes), and `rect-single-edge` (1-tile stretched edge strip for collapsed Region A topbar / sidebar-only strip). Ineligible shapes (`hollow-rect`, closed `l-panel`, tiny `< 2*cap + 2` squares, `'displacement'` mode) fall back seamlessly to the static filter builder.
  - **Algebraic Size Invariance & Exact `0`-Encode In-Place Mutation**: Because `maxShift` cancels algebraically out of GPU shell ratio weights `((wTotal - ratio[s-1]) / (ratio[s] - ratio[s-1]))` and every tile carries `'start' | 'end' | 'arm'` anchor metadata (`ParametricRectSpec`), resizing a solely-owned (`refCount === 1`) parametric `<filter>` within the same structural bucket mutates ONLY its SVG `<filter>` / `<feImage>` / `<feOffset>` / `<feComposite>` / `<feGaussianBlur>` coordinates & shift attributes in-place (`~0.1 ms` JS, **`0` `toDataURL` encodes**, **identical `filterId` & DOM node**, `parametricActive: true`, Chromium GPU `SkImage` VRAM cache 100% hit).
  - **Synchronous Before-Paint `ResizeObserver` Fast-Path, Copy-on-Mutate Pooling & Collision-Proof Re-Keying**: Inside `ResizeObserver` (which fires after WAAPI layout and strictly before paint in the W3C event loop), solely-owned compatible parametric filters update synchronously for true `0`-frame lag behind `SmoothHeight` and sash drags. Shared pooled filters (`refCount > 1`) undergo Copy-on-Mutate isolation (reusing cached parametric packs with `0` PNG encodes so stationary siblings are never mutated), and live re-keying keeps colliding active target keys isolated in `unpooledParametricEntries` until release. `GlassPointLightEngine` anchors `local-underlay` and `root-underlay` canvases directly after each glass plate with zero proxy sibling nodes.
- **Active-Only `<defs>`, Shared `ResizeObserver`, `O(1)` Culled Short-Circuit & Frame-Coalesced Point Light**: Unused `<filter>` elements (`refCount === 0`) are detached immediately from live SVG `<defs>` while kept warm in JS LRU `Map` (cutting live SVG DOM nodes from ~7,700+ to only active surfaces so `querySelectorAll` and `PerfGovernor` stay fast); one shared `ResizeObserver` tracks all surfaces per `Document`; offscreen culled surfaces (`culledByViewport === true`) record new dimensions in `O(1)` with zero DOM, style, or WebGL work; `GlassPointLightEngine.beginBatch()`/`endBatch()` coalesces multi-surface resize updates into at most **1 deferred `rAF` draw** without marking `orderDirty`/`ancestorsDirty` on dimension changes; and `HostAdapter` separates `getRegionAResizeTargets()` from `getAuxSplitResizeTargets()` so `aux-pane-split` drags skip full 12-collector scans and `sidebar-split` slides update Region A via a single zero-PNG `updateGeometry` pass.
- **Reusable Velocity-Preserving `SmoothHeight` Primitive (`attachSmoothHeight` / `SmoothHeightController` in `@apogee/soft-glass`, powered by `@apogee/motion`)**:
  - **API & Contract**: `attachSmoothHeight(element, { perceptualMs?, durationMs?, easing?, minDeltaPx?, maxWidthDeltaPx?, clipMode?, motionTier?, disabled?, initialHeightPx?, initialWidthPx?, onAnimationStateChange? }) -> SmoothHeightHandle` (`setDisabled`, `setMotionTier`, `reset`, `isAnimating`, `dispose`). Zero `MutationObserver` (uses a single shared per-`Document` `ResizeObserver` + passive capture `input`/`click` listeners for mid-flight retargeting; optional `initialHeightPx` / `initialWidthPx` enables seamless cross-subtree-replacement gliding on host panels such as Swarm Overview collapsible cards).
  - **Zero-Overshoot Velocity-Preserving WAAPI**: Uses `@apogee/motion`'s critically-damped `morph` `linear(...)` spring (`210ms` perceptual / `280ms` settling, `zeta = 1.0`) on fresh starts, and on mid-flight interruption computes analytical height + instantaneous velocity $v(t)$ to compile a velocity-preserving zero-overshoot `linear(...)` continuation curve with zero JS `rAF` loop. Measures layout box dimensions (`borderBoxSize` / `offsetWidth` / `offsetHeight`, adjusting for `box-sizing: content-box`) — never transformed `getBoundingClientRect()` — leaving CSS `height: auto` untouched at rest and zero attributes/styles on `dispose()` or non-`precision` motion tiers (`reduced`/`off`).
  - **Guards & Clip Modes**: Immediately cancels and tracks 1:1 with `0ms` lag whenever width changes (sash/window drag); suppresses animation while the element or any ancestor holds `data-starting-style`, `data-ending-style`, or `data-apogee-popup-phase="starting"|"ending"`; pairs automatically with `SvgGlassFilterEngine`'s synchronous parametric before-paint `ResizeObserver` fast-path (updating settled `SurfaceHandle.updateGeometry` + point-light coordinates on `!animating`); supports `'composer-flex'` (bottom-anchored Prompt Composer), `'overflow-clip'` (Backdrop-Root-free temporary `overflow: clip` for Menus/Popovers and Overview Panel), and `'none'`. **All future collapsible or multi-line Soft Glass panels MUST reuse `attachSmoothHeight` instead of writing bespoke height animators.**
- **Shared Motion Engine (`packages/motion` / `@apogee/motion`) `[Implemented]`**:
  - Pure-TS zero-dependency engine exporting `spring.ts` (analytical $\zeta \ge 1.0$ solver, inward-velocity zero-overshoot clamp, RDP CSS `linear()` compiler, canonical `SPRING_PRESETS`/`CUBIC_PRESETS`), `tokens.ts` (Light/Shadow DOM CSS token sheets + OS `prefers-reduced-motion` resolver), `driver.ts` (shared `0 FPS` auto-sleeping `SpringValue` / `SpringGroup` + `PerfGovernor` suspension), `presence.ts` (Backdrop-Root-free Soft Glass mount/unmount FSM), `layout-morph.ts` (`createGlidingIndicator` + compositor FLIP / `animateListReorder`), `detent.ts` (monotonic magnetic detent field & release spring for M3 Effort Slider), and `data-motion.ts` (`createAnimatedNumber`, `createSmoothCaretFollower`, capped `computeStaggerDelayMs`).

### 5.3 Out-of-Process Media & Pure-Rust OKLCH Worker (`apogee-wallpaper`) `[OKLCH Active; WE Planned M2]`
Implemented behind a unified Rust `WallpaperProvider` trait (zero renderer main-thread `getImageData` readbacks):
- **Static Image, Video-Frame & Pre-Baked Loop OKLCH Extractor `[Implemented]`**: When `WallpaperSource::extractable_media_path()` yields a non-empty canonicalized safe media path (`StaticImage`, `VideoLoop`, or `WallpaperEngineBaked`), `apogee-wallpaper` decodes a single `64×36` RGB24 frame out-of-process (via user `PATH` `ffmpeg`, failing gracefully without crash if unavailable) and runs clean-room pure-Rust **sRGB → Linear RGB → OKLab/OKLCH** analysis (Björn Ottosson exact matrices):
  - Extracts salient chromatic clusters (weighted by chroma, filtering extreme shadows/highlights), detects monochrome/grayscale sources (`isMonochrome`), performs sRGB gamut clamping + WCAG `>= 4.5:1` contrast verification (`onAccent`), and emits BOTH `dark` & `light` `PaletteTokenSet`s (each with 6 scheme-calibrated `uiGradientStops`) plus **`lightStops`** (6 smooth, vivid, hue-ordered `#rrggbb` stops at `0°, 60°, 120°, 180°, 240°, 300°` for `GlassPointLightEngine`'s sectoral LUT).
  - Sends `AdaptivePalette` over stdio JSON-lines IPC to `apogee-daemon`, which caches `latest_adaptive_palette`, broadcasts `ServerMessage::AdaptivePaletteUpdated` to all connected WS clients, and replays it to newly connecting clients. When the active source changes away from the extracted path or stops being media-backed (`None`/`AuroraRipple`), `apogee-daemon` clears cached state, broadcasts `ServerMessage::AdaptivePaletteCleared`, and stops `apogee-wallpaper` (`0 B` RAM).
- **Static & Local Video Streaming `[Implemented]`**: Constant-memory streaming `/media/file` (`200 OK` / `206 Range`).
- **Wallpaper Engine Pipeline `[Planned M2]`**:
  - *WE Video*: Steam Workshop scanning (`workshop/content/431960`) → direct stream or lossless container remux.
  - *WE Scene (`.pkg`)*: Captures live frames via OS capture backend (Win `windows-rs` WGC / Linux `linux-wallpaperengine` offscreen) and pipes into user-installed `ffmpeg` (`PATH`) or OS native hardware encoders (MediaFoundation / VAAPI) to produce a cached cross-faded loop (never bundling GPL `ffmpeg`). Native WE is unsupported on macOS.
  - *WE Live Capture (Opt-in)*: Windows (`windows-rs` WGC + D3D11 + MediaFoundation) and Linux (`linux-wallpaperengine` / PipeWire), obeying multi-window `PerfGovernor` pause signals.

---

## 6. Decoupling Contracts for Major Subsystems

1. **`HostAdapter` (`packages/kernel/src/host-adapter.ts`) `[Implemented]`**: Single Source of Truth for all Antigravity DOM selectors (Region A L-panel frame & chrome transparentization targets, Region B `--card-gap: 0px` & `--card-edge` hairline suppression, flattened Prompt Composer `.surface-composer-card` + holiday overlays + New Conversation Device/Project pill, User Message Bubbles + scroll-ancestor `isolation: auto` unlock, Overview Panel, Model Picker & DOM-child submenus, Permission Selector, Context Viewer, sidebar accent targets, titlebar `A` anchor), Apogee-owned element exclusion (`[data-apogee-owned="1"]`), same-origin `<iframe>` discovery, live diagnostics (`inspectDiagnostics()`), and native geometry/font token mirroring (`--ap-host-*`).
2. **`DomEventHub` (`packages/kernel/src/dom-hub.ts`) `[Implemented]`**: Single `ResizeObserver` backed by rAF-batched `getBoundingClientRect()` (returning true viewport `top`/`left`/`width`/`height`, refreshed on `window.resize`), merged-option scoped `MutationObserver` slots per container (preserving `attributeOldValue`/`characterDataOldValue`/`attributeFilter` and cleanly re-attaching on option widening), and two-phase `read()` → `write()` rAF batching.
3. **Typography & External Local Fonts (`theme-optics` + `LocalFontLoader` + `/fonts/*`) `[Implemented]`**: Prefers **`Maple Mono`** for monospace/telemetry (`tabular-nums`), pairs **`Noto Sans SC` (VF preferred)** after `Google Sans` on Windows/Linux while preserving native **`PingFang SC`** on macOS, reserves `Noto Serif SC` (VF), `Instrument Serif`, and `Crimson Pro` (VF), and serves optional local font bundles from `~/.config/apogee/fonts/` via streaming `/fonts/*` + JS `FontFace` API (never embedding 10–30 MB CJK fonts in `rust-embed`).
4. **Mascot (`packages/plugins/mascot`) `[Stub -> M3]`**: Isolated `OffscreenCanvas` worker / `<canvas>` anchored above the composer via `DomEventHub` viewport rects; `0 FPS` pause when busy.
5. **Host Localization (`packages/plugins/host-i18n` + `@apogee/kernel/host-locale`) `[Implemented]`**: Defaults to OS-following (`i18n.enabled = true`, `i18n.locale = "auto"`, `localizeSwarm = true`) with strict BCP-47 locale sanitization. On `Primary` targets, structurally discovers Antigravity's built-in React `useSyncExternalStore` `i18n` controller (zero minified identifiers, zero `app.asar` patching, zero host storage writes), fetches Antigravity's same-origin `/i18n/<locale>.json?v=...` official 29-language catalogs, and losslessly bridges `window.chrome.i18n` + locale snapshots while keeping native Settings language controls hidden (`enabled: false`, Option B); if Antigravity officially enables `enable-i18n` in a future release (`officialEnabled === true`), Apogee automatically yields host control, hides Console's language controls, and tracks the official host locale. Apogee's own UI (`console` + `sub-panel` Swarm UI container-pruned `WeakMap` translator skipping `.msg-body`/`.md`/code/Monaco/inputs) provides `zh-CN` / `zh-TW` / `en` dictionaries and falls back cleanly to English (`en`) for other host languages; `theme-optics` and `console` observe `html[lang]` to seamlessly rebind Soft Glass and the titlebar `A` button across React locale remounts.
6. **Passive Local Telemetry (`crates/apogee-telemetry`) `[Stub -> M3]`**: Strictly read-only local data collection (read-only snapshot of local host state/logs or passive DOM readout via `HostAdapter` — never opening host SQLite for write and never using `Network.*` CDP).
7. **Native-Embedded Titlebar Trigger & Shadow DOM Soft Glass Console (`packages/plugins/console`) `[Implemented]`**: Embeds a single-letter `A` icon button (`-webkit-app-region: no-drag`, native `28×28px` circular button style) into Antigravity's titlebar action group (rightmost beside `⋮` / Overview toggle, persisting on New Conversation via `HostAdapter` anchor lookup and `DomEventHub` re-attachment, with a `no-drag` fixed fallback only if the anchor is absent). The Console drawer `.ap-rail` stays isolated inside Shadow DOM, adopts Soft Glass via the shared `@apogee/soft-glass` engine (per-`TreeScope` SVG `<defs>` inside ShadowRoot), exposes the unified 6-theme + `Follow Background` swatch picker (with accessible `aria-disabled` tooltip & one-click Stage jump guide on non-media stages), minimal Soft Glass controls (`masterIntensity` + `pureWhiteLight`), 5-source Stage selector (with Wallpaper Engine Baked/Live sub-mode), typography, and localization settings, and removes all injected nodes cleanly on teardown.

---

## 7. Feature Scope Matrix

| Category | Implementation Status | Architecture Owner |
| :--- | :--- | :--- |
| Native-Geometry Themes, Unified Color Scheme, Soft Glass (`@apogee/soft-glass`) & VF Typography | **Implemented (Schema v4)** | `packages/soft-glass` + `plugins/theme-optics` + `ui-kit` |
| Out-of-Process Rust Static/Video-Frame OKLCH Adaptive Palette & 6-Stop Point-Light / UI Gradient LUT | **Implemented (M2 Core)** | `apogee-wallpaper` + `apogee-daemon` + `plugins/theme-optics` |
| Full-Bleed Stage (`None`, Full-Spectrum `Aurora Ripple`, `Static Image`, `Video Loop`) | **Implemented** | `apogee-wallpaper` + `plugins/wallpaper` |
| Wallpaper Engine (Steam Workshop Scan / Scene Capture Bake / Live Capture) | **UI/Schema Ready; Capture Planned (M2)** | `apogee-wallpaper` + `plugins/wallpaper` |
| Apogee Control Center (`Alt+Shift+A` & Titlebar `A` Trigger, Shadow DOM Soft Glass) | **Implemented (Schema v4)** | `plugins/console` + `packages/soft-glass` |
| Pixel Companions / Mascot Stacking | **Stub (M3 Sprite/Worker)** | `plugins/mascot` |
| Host & Swarm Localization (汉化 / i18n) | **Implemented (Official Entry Bridge + Swarm Dict)** | `packages/kernel/host-locale` + `plugins/host-i18n` + `plugins/console` |
| Quota & Context Telemetry HUD + Home Dashboard | **Stub Backend (M3 Frontend)** | `apogee-telemetry` + `plugins/telemetry-hud` |
| Reasoning Effort Detent Slider (Tactile Micro-Surprise) | **Planned (M3)** | `plugins/effort-slider` |
| Workbench Suite (Rust `similar`+`gix` Diff, Omni Viewer, Chat Mode, Code Fold, `/btw`, Drafts, Partitions) | **Diff Core Ready (M3)** | `apogee-git` + `plugins/{workbench,omni-viewer,chat-mode}` |
| Third-Party AI API Features (Thought Translator / Suggester / Enhancer / LLM Proxies) | **Explicitly Excluded** | — |
| Context Vial (Liquid Flask) | **Explicitly Excluded** | — |
| 3D Keyboard Periodic Model Picker | **Explicitly Excluded** | — |

---

## 8. Implementation Milestones

1. **Milestone 1 — Live Antigravity Attach, Schema v4 Unified Color/Stage & Soft Glass Architecture `[Implemented]`**:
   - Upgraded `apogee-protocol` to `schemaVersion: 4` (`ColorSchemeConfig`, `ColorThemePreset`, `ColorThemeMode`, `SoftGlassConfig` with `masterIntensity` & `pureWhiteLight`, unified `WallpaperSource` without `wallpaper.enabled`, `PaletteTokenSet.ui_gradient_stops`, `AdaptivePalette.is_monochrome`, `ServerMessage::AdaptivePaletteCleared`, clean `parse_config_json`, stale-binding purge in `export_bindings`), built shared `@apogee/soft-glass` (SSOT `color-themes.ts`, locked 37-param `SOFT_GLASS_BASE_OPTICS`, per-`TreeScope` ShadowRoot SVG `<defs>`, under-content native-stacking WebGL2 `GlassPointLightEngine`, parametric invariant-tile `<filter>` in-place resize, `SmoothHeightController`, `0 FPS` idle sleep), migrated `theme-optics` (automatic host dark/light detection + lossless `!important` native accent overrides) + `console` + `HostAdapter` to the four-plane Soft Glass topology, multi-window `WindowActivityAggregator`, streaming `/fonts/*` + `LocalFontLoader`, and full-spectrum `Aurora Ripple` procedural stage.
2. **Milestone 2 — Out-of-Process OKLCH Extraction `[Implemented]` & Wallpaper Engine Pipeline `[Remaining]`**:
   - *Implemented*: Out-of-process Rust `64×36` RGB24 pure-Rust OKLab/OKLCH extraction in `apogee-wallpaper` producing dual `dark`/`light` `PaletteTokenSet` (including 6-stop `uiGradientStops`), `isMonochrome`, and 6-stop `lightStops` with `apogee-daemon` WS broadcast/replay/clear (`AdaptivePaletteCleared`) for `ColorThemeMode::FollowBackground`.
   - *Remaining*: Steam Workshop scanning (`431960`), WE Video streaming & WE Scene WGC/`linux-wallpaperengine` capture + cross-fade loop baking via user `PATH` `ffmpeg` / OS native hardware encoders, and opt-in WE Live Capture.
3. **Milestone 3 — High-Value Workbench, Micro-Moments & Localization**:
   - *Implemented*: Official Antigravity runtime `i18n` entry bridge (`packages/kernel/src/host-locale.ts` + `packages/plugins/host-i18n`), OS-default `auto` locale, automatic handoff when official `enable-i18n` ships, Swarm sub-panel container-pruned translator, `html[lang]` locale-remount rebinding for Soft Glass & Console trigger, and full `zh-CN`/`zh-TW`/`en` Console localization (with English fallback for other host languages).
   - *Remaining*: Passive local telemetry + `plugins/telemetry-hud` + Home Dashboard, tactile `plugins/effort-slider`, `plugins/workbench` (add `gix` HEAD blob reading to `apogee-git`), `plugins/omni-viewer`, `plugins/chat-mode`, and sprite-based `plugins/mascot`.
4. **Milestone 4 — Cross-Platform Installer & Release CI**:
   - Implement `apogee-daemon install / uninstall` across Windows (`.lnk` shortcut `--remote-debugging-port=0`), macOS (`LaunchAgent`, plus real macOS RSS probe), and Linux (`.desktop` / `systemd --user`), plus GitHub Actions cross-platform release matrix.
