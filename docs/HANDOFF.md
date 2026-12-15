# Apogee (远地点) — Project Handoff & Context Guide

> **Purpose**: Single self-contained context document for resuming development in a fresh workspace/session inside `D:\Repositories\Apogee`.

---

## 1. Product Identity & Clean-Room Boundaries

- **Name**: **Apogee** (**远地点**)
- **License**: **MIT** ([`LICENSE`](../LICENSE)) — **100% clean-room independent implementation**. Never copy GPL-3.0 code or assets from other Antigravity themes.
- **Target Platforms**: Cross-platform **Windows / macOS / Linux**.
- **Core Goal**: Build a drastically faster, cleaner, strictly decoupled optical UI & workbench enhancement suite for Google Antigravity, powered by a **single native Rust daemon** (zero Node.js runtime dependency via Antigravity `sidecar.json`) + a **pre-compiled TypeScript / SolidJS microkernel**.
- **Design Aesthetic ("Orbital Precision")** — see [`docs/DESIGN_SYSTEM.md`](./DESIGN_SYSTEM.md):
  - Reject nested rounded-cards-inside-rounded-cards and glowing double borders.
  - Use `1px` architectural hairlines, `0px` docked rails, `2px–4px` crisp control chamfers, flat tonal surfaces, and `tabular-nums` monospace telemetry.
  - Curated palettes: `zenith-dark`, `graphite-warm`, `alabaster-light`, `porcelain-cool`.

---

## 2. Explicit Feature Scope & Exclusions

### Explicitly Excluded (Do NOT Implement)
1. **All third-party AI API features** (Thought Translator, Prompt Suggester, Prompt Enhancer, outbound LLM proxies, API key vaults). Apogee stays **100% local & offline-first**.
2. **Context Vial** (liquid flask widget) — replaced by clean numeric/bar telemetry HUD.
3. **3D Keyboard Periodic Model Picker** — keep model selection/controls fast, flat, and uncluttered.

### Included & Planned Feature Roadmap
| Status | Module / Capability | Owner | Architectural Notes |
| :--- | :--- | :--- | :--- |
| **Scaffolded & Verified** | Single-binary Rust Daemon + Loopback Auth Gateway + CDP Bootstrap | `crates/apogee-daemon`, `crates/apogee-cdp` | `axum` on `127.0.0.1:0`, per-boot CSPRNG token, `ETag` `rust-embed`, HTTP `206 Range` media streaming, `< 1.5 KB` CDP bootstrap |
| **Scaffolded & Verified** | SSOT Protocol & Auto TS Binding Gen | `crates/apogee-protocol` -> `packages/generated-types` | `serde` + `ts-rs`, 24 types generated via `cargo test -p apogee-protocol export_bindings` |
| **Scaffolded & Verified** | Microkernel (`HostAdapter`, `DomEventHub`, `PerfGovernor`, `PluginRegistry`, `RpcClient`) | `packages/kernel` (`11.97 KB` built) | Zero cross-plugin imports; raw selectors locked to `host-adapter.ts`; `AbortController` lossless teardown |
| **Scaffolded & Verified** | SolidJS + Shadow DOM UI Kit & Apogee Console (`Alt+Shift+A`) | `packages/ui-kit`, `packages/plugins/console` (`25.20 KB`) | Flush right-hand architectural inspector rail, live `PerfGovernor` state & daemon RSS |
| **Scaffolded (Phase 1)** | Themes & Three-Plane Compositing (Full-Bleed BG + Sidebar Frosted Glass) | `packages/plugins/theme-optics` (`3.33 KB`) | Plane 0 isolated BG, Plane 1 bounded sidebar glass (`prebaked` / `native-backdrop` / `flat`), Plane 2 zero-blur reading scrim |
| **Scaffolded (Phase 1)** | Physically Isolated Wallpaper Worker & Presenter (Static / Video / Wallpaper Engine) | `crates/apogee-wallpaper` + `packages/plugins/wallpaper` (`1.44 KB`) | Separate OS child process (`0 B` when off), instant `0 FPS` pause on `streaming`/`scrolling`/`blurred`/`hidden` |
| **Scaffolded (Phase 1)** | Pixel Companion / Mascot Rig | `packages/plugins/mascot` (`1.26 KB`) | Isolated `<canvas>` anchored via `DomEventHub` `ResizeObserver`, `0 FPS` pause when busy |
| **Scaffolded (Phase 1)** | Container-Pruned Host Localization (汉化) | `packages/plugins/host-i18n` (`1.18 KB`) | `O(1)` exact `Map`, skips chat bodies/code/inputs (`0 ms` on streaming), `WeakMap` lossless restore |
| **Scaffolded (Core Crate)** | Pure-Rust Inline Diff Engine | `crates/apogee-git` | `similar` Myers diff + repo containment check (zero `git.exe` fork); wire `gix` HEAD blob + frontend renderer next |
| **Scaffolded (Core Crate)** | Numeric Quota & Context Telemetry | `crates/apogee-telemetry` | Add passive host telemetry reader + clean numeric/bar `plugins/telemetry-hud` + Home Dashboard |
| **Next (Phase 2)** | Reasoning Effort Detent Slider | `packages/plugins/effort-slider` | Clean tactile detent track anchored via `HostAdapter.getSlot('modelMenuAnchor')` |
| **Next (Phase 2)** | Workbench Suite (Omni Range File Viewer, Chat Mode, Code Folding, Rail Outline, `/btw`, Composer Drafts, Project Partitions) | `packages/plugins/{workbench,omni-viewer,chat-mode}` | All independent plugins under `packages/plugins/*` |
| **Next (Phase 3)** | Cross-Platform Installer & Native Wallpaper Engine Live/Bake Backends | `crates/apogee-platform`, `crates/apogee-wallpaper` | Win (`windows-rs` WGC + `.lnk` shortcut), Linux (`linux-wallpaperengine`/PipeWire + `.desktop`), macOS (`objc2`/ScreenCaptureKit + LaunchAgent) |

### Independent MIT Design / Ecosystem References
For conceptual inspiration (all upstream MIT projects; implement cleanly from scratch in Apogee's Rust + SolidJS architecture):
- Minimalist workspace palettes & composer framing: `Nwflower/dsh-claude-style`, `0DNANCY/agy-claude-style`
- Quota & token telemetry modeling: `ATtacK030130/antigrative-dashboard`
- Effort detent track & motion curves: `LLYSH-HANNARI/antigravity-Codex-Claude-effort-slider`, `Microqian2th/dsh-codex-effort-slider`, `mobius/dsh-performance-slider`
- Host Chinese localization conventions: `yiheng8023/antigravity-chinese`
- Pixel whale / stackable companion concepts: `wp3171216237/dsh-TUI`, `claudenoshujin/claude-web`

---

## 3. Non-Negotiable Engineering Invariants (Keep Always Green)

1. **Boundary Fitness Gate (`node scripts/check-boundaries.mjs`)**:
   - **Zero** cross-plugin imports (`packages/plugins/A` must NEVER import `packages/plugins/B`).
   - **Zero** raw Antigravity selectors (`data-testid=`) outside `packages/kernel/src/host-adapter.ts`.
   - **Zero** `new MutationObserver` outside `packages/kernel/src/dom-hub.ts`.
   - **Zero** `innerHTML` / `outerHTML` / `insertAdjacentHTML` writes (Trusted Types & XSS safety).
2. **Strict CDP Allowlist (`crates/apogee-cdp/src/lib.rs`)**:
   - Only `Target.*`, `Page.addScriptToEvaluateOnNewDocument`, `Page.removeScriptToEvaluateOnNewDocument`, `Runtime.evaluate`, `Browser.getVersion`. Never touch `Network.*`, `Debugger.*`, `Fetch.*`, `Input.*`, `app.asar`, or host SQLite write locks.
3. **Zero Wallpaper Performance Contamination**:
   - Never apply live `backdrop-filter` to scrolling conversation containers or chat bubbles.
   - Never read video pixels on the renderer main thread or mutate `:root` CSS vars on a timer.
   - Dynamic wallpaper & mascot MUST drop to `0 FPS` whenever `PerfGovernor` enters `streaming`, `scrolling`, `blurred`, or `hidden`.

---

## 4. Verified Phase 1 Baseline & Build Commands

Verified on Windows (`rustc 1.100.1`, `node v26.13.0`, `npm 11.20.0`):
- **Rust**: `10/10` workspace unit tests pass, `0` warnings; `apogee-daemon.exe` debug RSS measured at **7.7 MiB (`7904 KB`)** and automatically discovers live Antigravity `DevToolsActivePort`.
- **Frontend**: `tsc --noEmit` clean; `vite build` completes in **215 ms** producing embedded ESM modules (`kernel.js` `11.97 KB`, `console.js` `25.20 KB`, `theme-optics.js` `3.33 KB`, `wallpaper.js` `1.44 KB`, `mascot.js` `1.26 KB`, `host-i18n.js` `1.18 KB`).

### Standard Build Order
```powershell
# 1. Regenerate Rust -> TS protocol bindings whenever crates/apogee-protocol changes
cargo test -p apogee-protocol export_bindings

# 2. Typecheck, build frontend bundles into crates/apogee-daemon/embedded-dist/, and run boundary gate
npm run typecheck
npm run build

# 3. Compile & test Rust workspace (embeds freshly built frontend assets via rust-embed)
cargo test --workspace
cargo build --release
```

### Local Network Mirror Notes (China UTC+8 Environment)
- If `static.crates.io` stalls, pass Cargo's `rsproxy` sparse mirror:
  ```powershell
  cargo --config 'source.crates-io.replace-with="rsproxy-sparse"' --config 'source.rsproxy-sparse.registry="sparse+https://rsproxy.cn/index/"' build --workspace
  ```
- If `registry.npmjs.org` or `registry.npmmirror.com` stalls on large `vite` packuments, use Tencent Cloud npm mirror:
  ```powershell
  npm install --registry=https://mirrors.cloud.tencent.com/npm/ --no-audit --no-fund
  ```

---

## 5. Recommended Next Milestones

1. **Milestone 1 — Live Antigravity Attach & Visual Polish**:
   - Verify live `apogee-daemon run` injection against a running Antigravity window (`APOGEE_ASSETS_DIR` hot-reload workflow), refine real Antigravity DOM selectors in `packages/kernel/src/host-adapter.ts`, and polish the 4 architectural palettes + sidebar frosted glass + Apogee Console visuals.
2. **Milestone 2 — Wallpaper Engine & Pre-Blurred Sidebar Backing**:
   - Implement Steam Workshop scanning (`workshop/content/431960`), one-shot hardware loop baking (video/WE scene -> cached WebM/MP4 loop), Rust-side low-res blurred sidebar backing texture generation for `GlassStrategy::Prebaked`, and Windows `windows-rs` WGC live capture in `crates/apogee-wallpaper`.
3. **Milestone 3 — High-Value Workbench & Localization Modules**:
   - Complete full `host-i18n` dictionary loading & prefix-bucketed template engine, passive local telemetry + `plugins/telemetry-hud` (bar/numeric HUD + Home Dashboard), `plugins/effort-slider`, `plugins/workbench` (wired to `crates/apogee-git` + `gix`), `plugins/omni-viewer`, `plugins/chat-mode`, and sprite-based `plugins/mascot`.
4. **Milestone 4 — Cross-Platform Installer & Release CI**:
   - Implement `apogee-daemon install / uninstall` across Windows (`.lnk` shortcut `--remote-debugging-port=0`), macOS (`LaunchAgent`), and Linux (`.desktop` / `systemd --user`), plus GitHub Actions release matrix.
