# Apogee (远地点) Architecture & Protocol Specification

> **English** | [简体中文](./ARCHITECTURE.zh-CN.md)
>
> **Clean-Room Specification · MIT License · Cross-Platform (Windows / macOS / Linux)**
>
> **Implementation Status**: Sections and topology items are explicitly tagged `[Implemented]`, `[Stub]`, or `[Planned M1/M2/M3/M4]` to distinguish current code from the Milestone 1–4 target architecture.

---

## 1. Non-Negotiable Architectural Principles & Invariants

1. **100% Clean-Room MIT & Offline-First**: Zero third-party AI APIs (no Thought Translator, Prompt Suggester, Prompt Enhancer, outbound LLM proxies, or API key vaults). Never copy GPL-3.0/GPLv2 code or assets (nor bundle GPL-compiled binaries like `ffmpeg`).
2. **Zero Runtime Compilers**: All TypeScript, SolidJS, and CSS assets are pre-compiled at build time (Vite + Lightning CSS) and embedded into `apogee-daemon` via `rust-embed` with `ETag` caching.
3. **Two-Boundary Decoupling**:
   - **Out-of-process isolation (OS level)**: Heavy/platform-specific workers (`apogee-wallpaper`) run as independent child processes supervised by `apogee-daemon`. Disabled = process not spawned (`0 B` RAM, `0%` CPU).
   - **In-renderer isolation (Plugin Contract level)**: Every frontend capability is an independent module under `packages/plugins/*` with zero cross-plugin imports, interacting strictly through `@apogee/kernel` (`HostAdapter`, `DomEventHub`, `PerfGovernor`, `GatewayModuleLoader`, `PluginRegistry`, `RpcClient`).
4. **Zero Host Binary Patching**: Never modifies `app.asar`, host binaries, or opens host SQLite DBs for write. Connects solely via local loopback CDP (`127.0.0.1` + `--remote-debugging-port=0`).
5. **Static Boundary Fitness Gate (`node scripts/check-boundaries.mjs`) `[Implemented]`**:
   - **Zero** cross-plugin imports (static, dynamic `import()`, or relative path traversal like `../../other-plugin`).
   - **Zero** raw Antigravity selectors (`data-testid=` / `.agy-`) outside `packages/kernel/src/host-adapter.ts` across all production `.ts`, `.tsx`, and `.css` files under `packages/`.
   - **Zero** `new MutationObserver` outside `packages/kernel/src/dom-hub.ts`.
   - **Zero** unsafe HTML write sinks (`innerHTML` / `outerHTML` / `insertAdjacentHTML`) in production `packages/` (Trusted Types & XSS safety).
6. **Zero Visual Performance Contamination**:
   - Never apply live `backdrop-filter` onto scrolling conversation containers or full lists of dozens of elements. Live `surfaceBlurPx` on the small visible subset of Zone C elevated cards / user chat bubbles (typically 1–4 items while assistant replies stay flat on Zone A) is permitted ONLY under the **Anti-Nesting & Budgeted Bubble Blur** rule (when Plane 1 `#apogee-plane-well` avoids nested live `backdrop-filter` via `wellBlurPx === 0` removing Plane 1 blur or Milestone 2 pre-baked/downsampled Plane 1 blur) and MUST degrade to pure `surfaceOpacity` tint under `BlurStrategy::Flat` or `surfaceBlurPx === 0`.
   - Never read video/canvas pixels on the renderer main thread (`getImageData` strictly forbidden) or animate `:root` CSS vars on a high-frequency timer.
   - Dynamic stages (video, WE, ambient glow, character sea ripple) and mascot drop to `0 FPS` whenever `PerfGovernor` enters `streaming`, `scrolling`, `blurred`, or `hidden` (enabled by default; see §4 for override semantics).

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
│  │    ├─ GET /fonts/*     [Planned M1] (Streaming external VF fonts)      │
│  │    ├─ GET /ws          (Authenticated JSON RPC + Shutdown broadcast)   │
│  │    └─ GET /media/file  (Constant-64KiB streaming 200 OK & 206 Range)   │
│  ├─ apogee-protocol   [Implemented]: SSOT Config + RPC (ts-rs -> TS)      │
│  ├─ apogee-platform   [Implemented; OS hooks M2/M4]: Paths, atomic write, │
│  │                      RSS probe, media path guard; future Win/Mac/Linux │
│  ├─ apogee-telemetry  [Stub -> M3]: Passive read-only local quota/tokens  │
│  ├─ apogee-git        [Implemented; gix HEAD M3]: Pure Rust Myers diff    │
│  └─ WorkerSupervisor  [Implemented]: On-demand spawns/kills worker        │
└───────────────┬───────────────────────────────────────────┬───────────────┘
                │ Local Loopback WS + HTTP                  │ Stdio JSON-RPC / Pipe
                ▼                                           ▼
┌───────────────────────────────────────────┐ ┌─────────────────────────────┐
│  Antigravity Electron Renderers           │ │  apogee-wallpaper [Stub->M2]│
│  [Primary Workbench + Isolated SubPanels] │ │  ├─ Static / Video resolver │
│  ├─ <1.5 KB Bootstrap (role-tagged)       │ │  ├─ Pure-Rust OKLCH Palette │
│  └─ @apogee/kernel [Implemented]          │ │  ├─ Static Pre-blur baker   │
│       ├─ GatewayModuleLoader (CSP Blob)   │ │  ├─ WE Video / Scene Capture│
│       ├─ HostAdapter (DOM + Geom SSOT)    │ │  │   + Cross-fade Loop Bake │
│       ├─ DomEventHub (RO+gBCR, merged MO) │ │  └─ Live Capture:           │
│       ├─ PerfGovernor (7-state FSM)       │ │       Win: WGC (windows-rs) │
│       └─ PluginRegistry (AbortController) │ │       Linux: linux-we/PW    │
│            ├─ theme-optics   (Tier 0)     │ └─────────────────────────────┘
│            ├─ console        (Tier 1*)    │
│            ├─ host-i18n      (Tier 1)     │  * Primary surface only;
│            ├─ telemetry-hud  (Tier 1* M3) │    SubPanel targets (Swarm UI,
│            ├─ effort-slider  (Tier 1* M3) │    artifact webviews, OOPIFs)
│            ├─ workbench      (Tier 1* M3) │    mount satellite `theme-optics`
│            ├─ omni-viewer    (Tier 1* M3) │    + optional `host-i18n` only.
│            ├─ chat-mode      (Tier 1* M3) │
│            ├─ wallpaper      (Tier 2*)    │
│            └─ mascot         (Tier 2*)    │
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

> **Nested Dual-Layer OOPIF Review Gate (Milestone 1)**: If live Antigravity inspection confirms that Swarm UI or extension webviews use nested dual-layer OOPIFs invisible to `Target.getTargets`, expanding the allowlist to 9 methods (`Target.setAutoAttach`) requires an explicit security review enforcing: (1) `waitForDebuggerOnStart: false`, (2) adding a non-RPC event dispatch channel to `CdpSession`, (3) running `classify_target` on every `Target.attachedToTarget` event and immediately calling `Target.detachFromTarget` for every non-allowlisted target without injecting scripts.

### 3.2 Multi-Target Attachment & Token Isolation `[Implemented]`
- **Discovery**: `apogee-cdp` parses both port and optional Browser WebSocket path (line 2: `/devtools/browser/...`) from `DevToolsActivePort`, merging `/json/list` with browser-level `Target.getTargets`.
- **Classification & Strict `localhost` Exclusion**:
  - `TargetRole::Primary`: Main workbench `page` targets using explicit Electron/host schemes (`vscode-file://`, `app://`, `file://`).
  - `TargetRole::SubPanel`: Local trusted `webview` / OOPIF `iframe` targets (`vscode-webview://`, `webview://`, `plugin://`, `plugin:`, or trusted host schemes).
  - **Hard Security Exclusion**: External internet origins AND **arbitrary `http(s)://localhost:*` / `127.0.0.1:*` / `[::1]:*` pages** are REJECTED by default so opening a local dev server inside Antigravity's built-in `Browser` pane can NEVER steal the 256-bit `sessionToken` or read local files via `/media/file`. Local HTTP workbench testing requires explicit opt-in via `APOGEE_DEV_HOST_ORIGIN` (strictly validated loopback origin). `devtools://`, `chrome://`, `chrome-extension://`, `about:`, `data:`, `blob:`, and Apogee's own gateway origin are always blocked.
- **Satellite Mode on `SubPanel`**: Receives the `< 1.5 KB` bootstrap tagged with `role: "sub-panel"`. Only `theme-optics` and (when `localizeSwarm` is enabled) `host-i18n` mount.
- **CSP Fallback Tiers**:
  - *Tier 1 (Implemented)*: `GatewayModuleLoader` falls back from native ESM `import()` to authenticated `fetch()` (`X-Apogee-Token`) + recursive relative-chunk (`./`, `../`) `blob:` URL rewriting with concurrent cycle-deadlock prevention and `dispose()` cleanup. *(Bootstrap's own `kernel.js` fallback relies on `kernel.js` staying a single self-contained chunk with zero shared-chunk imports.)*
  - *Tier 2 — Zero-Network Strict-CSP Sub-Panel Contingency `[Planned M1]`*: If a sandboxed webview blocks `127.0.0.1` in `connect-src`/`ws:`, daemon detects missing `/ws` `Hello` after timeout (or explicit error from `Runtime.evaluate`), switches that target to **Direct CSS Push Mode** over its flat CDP session: injects styles via `document.adoptedStyleSheets` (`new CSSStyleSheet()`, bypassing `style-src 'nonce-...'` without `<style>` tags), tracks the target in daemon state to push updated CSS tokens on `config_updated`, registers a cleanup hook for zero-residue teardown, and disables live `host-i18n` on disconnected sub-panels unless a static mini-dictionary is pushed.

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
2. Daemon broadcasts `ServerMessage::Shutdown` over `/ws` so connected kernels immediately cancel reconnect timers and invoke `__apogeeTeardown()`.
3. Daemon runs `Page.removeScriptToEvaluateOnNewDocument`, `Runtime.evaluate(__apogeeTeardown)`, and `Target.detachFromTarget` in parallel across all attached targets (1.5s bounded timeout).
4. `WallpaperSupervisor` stops `apogee-wallpaper` (`0 B` residual).

### 3.5 RPC, Protocol & Config Migration (`apogee-protocol`)
All Rust structs derive `Serialize`, `Deserialize`, and `ts_rs::TS` (`cargo test -p apogee-protocol export_bindings` → `packages/generated-types`):
- **Client → Daemon (`ClientMessage`) `[Implemented]`**: `hello { window_id, kernel_version, surface_role? }`, `get_config`, `patch_config { patch }`, `activity_changed { state }`, `wallpaper_command { command }`, `request_diff { request_id, repo_root, file_path, base_text }`, `ping { seq }`.
- **Daemon → Client (`ServerMessage`) `[Implemented]`**: `welcome`, `config_updated`, `wallpaper_state`, `telemetry_snapshot`, `diff_result`, `pong`, `error`, `shutdown { reason }`.
- **Protocol Extensions `[M1/M2]`**: `DualZoneMaterialConfig` (`theme.material`: `wellOpacity`, `wellBlurPx`, `shellOpacity`, `shellBlurPx`, plus backward-compatible Zone C `surfaceOpacity` defaulting to `0.72` and `surfaceBlurPx` defaulting to `12`, and `blurStrategy`), extended `StageSource` (`OnboardingAmbientGlow`, `CharacterSeaRipple`), `PaletteId::Auto`, `AdaptivePalette { dark, light }` pushed via `ServerMessage::AdaptivePaletteUpdated`, and typography preferences.
- **Schema Evolution Contract `[Planned M1]`**: Config structs MUST use `#[serde(default)]` at every level and explicit `schema_version` migration hooks in `load_or_default_config()` so upgrading `schema_version` (e.g., `1 → 2`) migrates valid user settings instead of silently resetting `config.json`.

---

## 4. `PerfGovernor` 7-State FSM & Multi-Window Arbitration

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
| **Tier 2 (`ambient`)** | `wallpaper` (all Stage sources), `mascot`, `horizon-aura` | Normal FPS cap | Normal | **HARD PAUSE (`0 FPS`)*** | Optional low-FPS cap / sleep hint | **HARD PAUSE (`0 FPS`)*** |

*\*Default policy strictly suspends Tier-2 ambient rendering to `0 FPS` on `scrolling`/`streaming`/`blurred`/`hidden`. Explicit user override flags (`pauseOnStreaming`, `pauseOnBlur`) exist in `WallpaperConfig` / `MascotConfig` for opt-out benchmarking only and default to `true`.*

- **Multi-Window Aggregation `[Planned M1]`**: Antigravity supports multiple concurrent primary windows. `apogee-daemon` MUST track `ActivityState` per connected primary `window_id` and suspend the shared `apogee-wallpaper` worker ONLY when **every** connected primary window requests suspension (never letting an unfocused secondary window freeze an active foreground window).

---

## 5. Full-Bleed Stage, Three-Tier Decoupled Materiality & Adaptive Color `[M1/M2]`

To support **independent opacity and blur across Zone A (Canvas Well), Zone B (Chrome Shell), and Zone C (Elevated Surfaces & Cards)** over a full-bleed animated Stage without scroll or streaming lag, Apogee pairs **Geometrically Mutually Exclusive Plane-1 Decoupled Backdrops** with **Anti-Nested, Budgeted Plane-2 Zone C Surfaces**:

1. **Plane 0 — Full-Bleed Stage (`#apogee-bg-stage`)**:
   - `position: fixed; inset: 0; pointer-events: none; contain: strict; isolation: isolate; transform: translateZ(0)`.
   - Hosts one active Stage source: `StaticImage`, `VideoLoop` (`<video>` hardware decode), `WallpaperEngine` (Video/Baked/Live), clean-room **Onboarding Ambient Glow**, or clean-room **Character Sea Ripple** (`OffscreenCanvas` worker).
2. **Plane 1 — Mutually Exclusive Zone A & Zone B Backdrops (`pointer-events: none`)**:
   - Direct siblings of `#apogee-bg-stage` (NO shared `contain: paint`/`isolation: isolate` wrapper that would sever `backdrop-filter` from Plane 0).
   - **Zone B Backdrop (`#apogee-plane-shell`)**: Covers the outer chrome shell (top titlebar, left sidebar, chrome rails) with a precise geometric cutout (`clip-path: path(evenodd, ...)` or inverse SVG mask) excluding Zone A's live rect(s) and outer per-corner radii; independently applies `shellOpacity` and `shellBlurPx`.
   - **Zone A Backdrop (`#apogee-plane-well`)**: Covers the primary conversation viewport (including composer dock surround & Welcome/New Conversation sheet) and right-sidecar panes (both plugin `sub-panel` iframes such as Swarm UI and native React sidecar tabs), tracking live viewport coordinates and **per-corner native radii** via `DomEventHub` + `HostAdapter`, seamlessly merging flush adjacent Zone A panes along shared edges (**zero phantom inner seam corners**), and independently applying `wellOpacity` and `wellBlurPx`. When `wellBlurPx === 0` or `blurStrategy === 'flat'`, `#apogee-plane-well` removes `backdrop-filter` completely (`backdrop-filter: none`) so Plane-2 Zone C surfaces never nest live blur passes. If Zone A slots fail to match, cleanly falls back to a full-window Zone B plane.
   - **Three Material Blur Strategies**:
     - `gpu-downsampled-blur` *(Default for dynamic stages)*: For static images, one-shot Rust pre-blur; for dynamic Video / WE / Glow / Ripple stages, a lightweight renderer-side GPU-to-GPU downsampled `<canvas>` (`~160×90`, `drawImage()` with zero CPU `getImageData` readbacks) blurred via cheap CSS `filter: blur()` and clipped per zone — completely avoiding cross-process frame-timestamp desync and live 4K `backdrop-filter` readback overhead.
     - `decoupled-backdrop` *(Opt-in on dGPU / Apple Silicon)*: Applies `backdrop-filter` to the two static non-scrolling Plane-1 backdrop siblings and (strictly without nested Plane-1 blur) to budgeted Plane-2 Zone C surfaces, never onto scrolling chat containers or large lists. Must be benchmarked on live Antigravity via Chromium Perfetto / Layer Borders.
     - `flat`: Pure tinted translucent/opaque surfaces (`blur = 0px`), cleanly degrading Zone C surfaces to pure `surfaceOpacity` translucent tint.
3. **Plane 2 — Interactive Host UI & Zone C Elevated Surfaces**:
   - Preserves Antigravity's native geometry verbatim while transparentizing Zone A target fills (including Welcome/New Conversation views and native React sidecar tabs) and structural Zone B host chrome patches (`bg-sidebar` sticky headers, `shell-canvas` button strips) so Zone B frosted glass remains seamless. Stacking order between Planes 0/1 and Plane 2 is anchored to Antigravity's real root container without trapping host modals/tooltips in conflicting stacking contexts.
   - **Zone C — Elevated Surfaces & Cards (`surfaceOpacity` + `surfaceBlurPx`)**: Floating elevated UI surfaces (Prompt Composer card floating over the Zone A composer dock surround, Swarm UI overview/thread cards mirrored into `sub-panel`, sidebar prominent pills & active rows, user chat bubbles, popovers/modals, and Apogee Console rail) unify under `surfaceOpacity` (default `0.72`) and `surfaceBlurPx` (default `12`) in `DualZoneMaterialConfig` (`theme.material`). Enforces the **Anti-Nesting & Budgeted Bubble Blur** rule: assistant replies remain flat on Zone A, scrolling containers and mass lists never receive `backdrop-filter`, and live `surfaceBlurPx` on the small visible subset (typically 1–4 user bubbles / compact cards) is permitted ONLY when Plane 1 (`#apogee-plane-well`) has no live `backdrop-filter` (`wellBlurPx === 0` or Milestone 2 pre-baked/downsampled blur), degrading cleanly to pure `surfaceOpacity` tint under `BlurStrategy::Flat` or `surfaceBlurPx === 0`.

### 5.1 Out-of-Process Media & OKLCH Worker (`apogee-wallpaper`) `[Stub -> M2]`
Implemented behind a unified Rust `WallpaperProvider` trait:
- **Static & Local Video (Win / macOS / Linux)**: Constant-memory streaming `/media/file` (`200 OK` / `206 Range`) + one-shot Rust static pre-blur & OKLCH palette extraction.
- **Wallpaper Engine Pipeline**:
  - *WE Video*: Steam Workshop scanning (`workshop/content/431960`) → direct stream or lossless container remux.
  - *WE Scene (`.pkg`)*: Cannot be parsed directly by `ffmpeg`. Requires capturing live frames via OS capture backend (Win `windows-rs` WGC / Linux `linux-wallpaperengine` offscreen) and piping into user-installed `ffmpeg` (`PATH`) or OS native hardware encoders (MediaFoundation / VAAPI) to produce a cached cross-faded loop (never bundling GPL `ffmpeg`). Native WE is unsupported on macOS.
  - *WE Live Capture (Opt-in)*: Windows (`windows-rs` WGC + D3D11 + MediaFoundation) and Linux (`linux-wallpaperengine` / PipeWire), obeying multi-window `PerfGovernor` pause signals.
- **Pure-Rust OKLCH Adaptive Palette Extractor**: Samples `64×64` thumbnails in Rust (`< 0.3 ms`, zero heavy external crate stack), performs sRGB gamut clamping + WCAG `>= 4.5:1` contrast verification (`--apogee-on-accent`), and emits dual `dark` + `light` `AdaptivePalette` sets over IPC/WS with ΔE hysteresis (zero renderer pixel reads).

---

## 6. Decoupling Contracts for Major Subsystems

1. **`HostAdapter` (`packages/kernel/src/host-adapter.ts`) `[Implemented]`**: Single Source of Truth for all Antigravity DOM selectors (workbench, Welcome/New Conversation, native React & `sub-panel` iframe sidecars, Swarm UI, titlebar action anchor, structural chrome patches, and Zone C surface targets), Apogee-owned element exclusion (`[data-apogee-owned="1"]`), per-corner Zone A bounds/radii sampling, same-origin `<iframe>` discovery, live diagnostics (`inspectDiagnostics()`), and native geometry/font token mirroring (publishing `--ap-host-*` custom properties onto Shadow DOM hosts).
2. **`DomEventHub` (`packages/kernel/src/dom-hub.ts`) `[Implemented]`**: Single `ResizeObserver` backed by rAF-batched `getBoundingClientRect()` (returning true viewport `top`/`left`/`width`/`height`, refreshed on `window.resize`), merged-option scoped `MutationObserver` slots per container (preserving `attributeOldValue`/`characterDataOldValue`/`attributeFilter` and cleanly re-attaching on option widening), and two-phase `read()` → `write()` rAF batching.
3. **Typography & External Local Fonts (`theme-optics` + `/fonts/*`) `[Planned M1/M2]`**: Prefers **`Maple Mono`** for monospace/telemetry (`tabular-nums`), pairs **`Noto Sans SC` (VF preferred)** after `Google Sans` on Windows/Linux while preserving native **`PingFang SC`** on macOS, reserves `Noto Serif SC` (VF), `Instrument Serif`, and `Crimson Pro` (VF), and serves optional local font bundles from `~/.config/apogee/fonts/` via streaming `/fonts/*` + JS `FontFace` API (never embedding 10–30 MB CJK fonts in `rust-embed`).
4. **Mascot (`packages/plugins/mascot`) `[Stub -> M3]`**: Isolated `OffscreenCanvas` worker / `<canvas>` anchored above the composer via `DomEventHub` viewport rects; `0 FPS` pause when busy.
5. **Host Localization (`packages/plugins/host-i18n`) `[Stub -> M3]`**: Active-locale dictionary, `O(1)` V8 `Map` exact lookups + prefix-bucketed template matcher, container pruning skipping chat bodies/code/Monaco/all editable inputs (`[contenteditable]:not([contenteditable="false"])`), `WeakMap` lossless restore, runs on both `Primary` and `SubPanel` (Swarm UI) targets.
6. **Passive Local Telemetry (`crates/apogee-telemetry`) `[Stub -> M3]`**: Strictly read-only local data collection (read-only snapshot of local host state/logs or passive DOM readout via `HostAdapter` — never opening host SQLite for write and never using `Network.*` CDP).
7. **Native-Embedded Titlebar Trigger & Console Drawer (`packages/plugins/console`) `[Implemented]`**: Embeds a single-letter `A` icon button (`-webkit-app-region: no-drag`, native `28×28px` circular button style) into Antigravity's titlebar action group (rightmost beside `⋮` / Overview toggle, persisting on New Conversation via `HostAdapter` anchor lookup and `DomEventHub` re-attachment, with a `no-drag` fixed fallback only if the anchor is absent), while the Console drawer itself remains isolated inside Shadow DOM and removes all injected nodes cleanly on teardown.

---

## 7. Feature Scope Matrix

| Category | Implementation Status | Architecture Owner |
| :--- | :--- | :--- |
| Native-Geometry Themes, Three-Tier Materiality & VF Typography | **Implemented (M1 Calibrated)** | `plugins/theme-optics` + `ui-kit` |
| Full-Bleed Stage (Static/Video/WE/Onboarding Glow/Char Sea Ripple) + OKLCH Adaptive Colors | **Stub (M2 Implementation)** | `apogee-wallpaper` + `plugins/wallpaper` |
| Pixel Companions / Mascot Stacking | **Stub (M3 Sprite/Worker)** | `plugins/mascot` |
| Host & Swarm Localization (汉化 / i18n) | **Stub (M3 Full Dict)** | `plugins/host-i18n` |
| Apogee Control Center (`Alt+Shift+A` & Titlebar `A` Trigger) | **Implemented (M1 Native Trigger)** | `plugins/console` |
| Quota & Context Telemetry HUD + Home Dashboard | **Stub Backend (M3 Frontend)** | `apogee-telemetry` + `plugins/telemetry-hud` |
| Reasoning Effort Detent Slider (Tactile Micro-Surprise) | **Planned (M3)** | `plugins/effort-slider` |
| Workbench Suite (Rust `similar`+`gix` Diff, Omni Viewer, Chat Mode, Code Fold, `/btw`, Drafts, Partitions) | **Diff Core Ready (M3)** | `apogee-git` + `plugins/{workbench,omni-viewer,chat-mode}` |
| Third-Party AI API Features (Thought Translator / Suggester / Enhancer / LLM Proxies) | **Explicitly Excluded** | — |
| Context Vial (Liquid Flask) | **Explicitly Excluded** | — |
| 3D Keyboard Periodic Model Picker | **Explicitly Excluded** | — |

---

## 8. Implementation Milestones

1. **Milestone 1 — Live Antigravity Attach, Native Geometry & Three-Tier Materiality**:
   - Upgrade `apogee-protocol` (`schema_version: 2` with backwards-compatible field defaults, `DualZoneMaterialConfig` extended with Zone C `surfaceOpacity`/`surfaceBlurPx`, `StageSource`, `PaletteId::Auto`, `AdaptivePalette`) and migrate `theme-optics` + `ui-kit` to Native Geometry Inheritance, Three-Tier Materiality (mutually exclusive Zone A/B backdrops with per-corner radii & seamless adjacent-pane edge merging, seamless Zone B chrome-patch clearing, and unified Zone C elevated surfaces), native-embedded `A` titlebar trigger, and `Maple Mono` + `Noto Sans SC` / macOS `PingFang SC` typography.
   - Add multi-window `PerfGovernor` aggregation in `apogee-daemon` and external `/fonts/*` streaming route.
   - Live-attach `apogee-daemon` against Antigravity (`APOGEE_ASSETS_DIR` hot-reload), inspect real DOM slots, stacking contexts, and Swarm UI target topology (reviewing `Target.setAutoAttach` + direct CSS push contingency only if live inspection demands it), calibrate `HostAdapter` + geometry token mirroring, and benchmark `gpu-downsampled-blur` vs `decoupled-backdrop`.
2. **Milestone 2 — Stage Engine, Wallpaper Engine & Pure-Rust OKLCH Adaptive Palette**:
   - Implement Steam Workshop scanning (`431960`), WE Video streaming & WE Scene WGC/`linux-wallpaperengine` capture + cross-fade loop baking via user `PATH` `ffmpeg` / OS native encoder, one-shot static pre-blur + GPU-downsampled dynamic blur, pure-Rust OKLCH gamut-mapped `AdaptivePalette`, plus clean-room **Onboarding Ambient Glow** and **Character Sea Ripple** Stage renderers.
3. **Milestone 3 — High-Value Workbench, Micro-Moments & Localization**:
   - Complete `host-i18n` full dictionary + prefix-bucketed template engine, passive local telemetry + `plugins/telemetry-hud` + Home Dashboard, tactile `plugins/effort-slider`, `plugins/workbench` (add `gix` HEAD blob reading to `apogee-git`), `plugins/omni-viewer`, `plugins/chat-mode`, and sprite-based `plugins/mascot`.
4. **Milestone 4 — Cross-Platform Installer & Release CI**:
   - Implement `apogee-daemon install / uninstall` across Windows (`.lnk` shortcut `--remote-debugging-port=0`), macOS (`LaunchAgent`, plus real macOS RSS probe), and Linux (`.desktop` / `systemd --user`), plus GitHub Actions cross-platform release matrix.
