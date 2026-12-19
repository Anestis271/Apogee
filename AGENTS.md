# AGENTS.md — Operational Guide for AI Agents in Apogee (远地点)

## 1. Documentation Priority & Bilingual Sync
- **Read English SSOT docs first** (on demand for your task's domain): `README.md`, `docs/ARCHITECTURE.md`, `docs/DESIGN_SYSTEM.md`. Never use `.zh-CN.md` as the source of truth.
- **Sync Chinese mirrors**: Whenever you edit any of those 3 English docs, update its matching `.zh-CN.md` mirror (`README.zh-CN.md`, `docs/ARCHITECTURE.zh-CN.md`, `docs/DESIGN_SYSTEM.zh-CN.md`) in the same change/commit. `AGENTS.md` is English-only.

## 2. Hard Boundaries (Never Violate)
- **Clean-Room MIT & Offline-First**: Never copy/port GPL-3.0 or GPLv2 code/assets. Zero outbound LLM APIs, proxies, API key vaults, or runtime CDN fetches. Explicitly excluded: all third-party AI features, Context Vial, 3D Keyboard Periodic Model Picker.
- **Strict CDP Allowlist (`crates/apogee-cdp/src/lib.rs`)**: Exact 8 methods only (`Target.{getTargets,setDiscoverTargets,attachToTarget,detachFromTarget}`, `Page.{add,remove}ScriptToEvaluateOnNewDocument`, `Runtime.evaluate`, `Browser.getVersion`). Never touch `Network.*`, `Debugger.*`, `Fetch.*`, `Input.*`, `app.asar`, host binaries, or host SQLite writes. Never inject the loopback `sessionToken` into external `http(s)://` origins, arbitrary `http(s)://localhost:*` pages (only explicit `APOGEE_DEV_HOST_ORIGIN`), `devtools://`, or `chrome*://`.
- **Frontend Static Boundaries (`scripts/check-boundaries.mjs`)**: Zero cross-plugin imports (static or dynamic), zero raw host selectors (`data-testid=` / `.agy-`) outside `packages/kernel/src/host-adapter.ts`, zero `new MutationObserver` outside `packages/kernel/src/dom-hub.ts`, and zero unsafe HTML write sinks in production `packages/` (the linter uses raw regex, so never name forbidden HTML sink identifiers even in comments). Shared packages `@apogee/soft-glass`, `@apogee/motion`, and `@apogee/ui-kit` may be imported by plugins, but **NEVER by `@apogee/kernel`** (so `kernel.js` stays a single self-contained chunk for CSP Blob bootstrap fallback).
- **Performance, Soft Glass Non-Nesting & Design Specs**:
  - Never apply naive mass-list `backdrop-filter` onto scrolling conversation containers or large unbounded lists, and **strictly forbid nested Soft Glass inside Soft Glass** (enforced both structurally — leaf backing plates for menus with DOM-child submenus, Overview `single` vs `cards` mutual exclusion, flat translucent accents on Region A — and by runtime ancestor guard). Overlapping floating Soft Glass surfaces (e.g. Model Picker over Prompt Composer) are permitted with Plane-3 SDF occlusion.
  - Verified compositor-locked, `IntersectionObserver`-culled, exact-box `SdfMapCache`-pooled SVG Soft Glass on User Message Bubbles (with `isolation: auto` backdrop-root unlock on scroll ancestors) is explicitly permitted; assistant replies remain flat on Region B.
  - **Zero-Overshoot Motion System & `SmoothHeight` Reuse**: Never invent ad-hoc easing curves, bouncy/underdamped springs (`zeta < 1`), magic `ease` durations, custom height animators, or `MutationObserver` resize trackers. Always reuse `@apogee/motion` tokens (`--ap-dur-*` / `--ap-ease-*`), Backdrop-Root-free presence (`createPresence` / `createPresenceController`), gliding indicators / FLIP (`createGlidingIndicator`, `animateFlip`), magnetic detents (`evaluateMagneticDetent`), and `@apogee/soft-glass`'s velocity-preserving `attachSmoothHeight` (backed automatically by `SvgGlassFilterEngine`'s zero-PNG parametric `<filter>` in-place updates; sync settled geometry on `!animating`). Never animate `opacity < 1` or `filter` on a Soft Glass host (transform-only host, child opacity forwarding), never apply press `scale()` to popup/menu/drawer anchor triggers, and honor all 3 `MotionTier`s (`precision` / `reduced` / `off`, see `docs/DESIGN_SYSTEM.md` §6 & `docs/ARCHITECTURE.md` §5.2). Keep sash/split resize listeners decoupled from full DOM collector scans.
  - Never read video/canvas pixels on the renderer main thread (`getImageData` strictly forbidden) or mutate `:root` CSS vars on high-frequency timers. All 37 `SOFT_GLASS_BASE_OPTICS` params and shape-independent `prism-sectoral` point-light params remain locked defaults (zero UI knobs beyond `softGlass.masterIntensity` and `softGlass.lightPalette`). Follow `docs/ARCHITECTURE.md` and `docs/DESIGN_SYSTEM.md` for Soft Glass, native geometry inheritance, `0 FPS` ambient/point-light suspension, and VF typography.

## 3. Adversarial Clean-Context Testing (Mandatory)
- **Top-level agent only**: After implementing or modifying non-trivial logic (protocol, security, CDP, path guards, diff engine, `PerfGovernor`, `GatewayModuleLoader`, `HostAdapter`, `DomEventHub`, `host-i18n`, `@apogee/motion` physics/presence/FLIP/detents, `@apogee/soft-glass` guards/occlusion/SDF math, OKLCH color math), spawn a **fresh clean-context subagent** using your environment's subagent tool to author adversarial tests. **If you are already a subagent, DO NOT spawn another subagent recursively.** (If the runtime lacks subagents, state so explicitly and write spec-driven black-box tests.)
- **Exemptions**: Pure CSS/styling tweaks, documentation/copy edits, default config values, and `ts-rs` `export_bindings` regeneration.
- **Information firewall**: Pass the test subagent **only** the authoritative spec/invariants (`docs/*.md`), target paths, and public API contracts — never implementation notes or rationalizations.
- **Black-box test placement**: Write Rust adversarial tests in external `crates/<crate>/tests/*.rs` (expose testable core modules via `src/lib.rs` where needed) and frontend tests in `packages/**/__tests__/*.test.ts` (run via `npm test` / Vitest + `happy-dom`).
- **Adversarial vectors**: Attack boundary/malformed inputs, security bypasses (URL/Host/Origin spoofing, disallowed CDP methods, path traversal), nested-glass/ShadowRoot TreeScope/occlusion regressions, lifecycle idempotency/zero-residue teardown, and perf invariants. If a valid adversarial test fails, fix the implementation first — never weaken the test.

## 4. Build Order, Gotchas & Verification Gate
No CI workflow exists yet; the local gate below is the sole defense and **must pass with `0` errors and `0` Rust warnings** before finishing or committing:

```powershell
# 1. Required before TS commands on a fresh checkout or any `crates/apogee-protocol` change
cargo test -p apogee-protocol export_bindings

# 2. Frontend typecheck, unit/adversarial tests, production bundle + boundary gate
npm run typecheck
npm test
npm run build

# 3. Full Rust workspace tests with warnings denied (embeds freshly built embedded-dist/)
$env:RUSTFLAGS="-D warnings"; cargo test --workspace
```

**Critical Repo Gotchas**:
- **Build-order dependency**: `packages/generated-types/src/*.ts` and `crates/apogee-daemon/embedded-dist/*` are gitignored. Always run `export_bindings` before `typecheck`/`test`, and `npm run build` before `cargo test`/`cargo build` so `rust-embed` packs current assets.
- **Sibling worker binary**: `apogee-daemon` resolves `apogee-wallpaper[.exe]` beside `current_exe()`; use `cargo build --workspace` (not `-p apogee-daemon`) for live testing.
- **Toolchain & env**: Rust `edition = "2024"`, `resolver = "3"`. Useful dev env vars: `APOGEE_ASSETS_DIR`, `APOGEE_PORT`, `APOGEE_DEV_TOKEN`, `APOGEE_CDP_PORT`, `APOGEE_CDP_BROWSER_PATH`, `APOGEE_DEV_HOST_ORIGIN`. China network mirrors are documented in `README.md`.
- **`.gitkeep` line endings**: Vite's `apogee-preserve-gitkeep` writes LF to `crates/apogee-daemon/embedded-dist/.gitkeep`; avoid committing CRLF/LF-only noise on it.
- **Current Milestone 1 → 2 status**: Schema v3 (`apogee-protocol` `SoftGlassConfig`, `LightGradientPreset`, `AdaptivePalette.lightStops`), `@apogee/soft-glass` Soft Glass (Plane 1 `#apogee-region-a-glass` `l-panel`, Plane 2 native Antigravity surfaces + Shadow DOM Console per-`TreeScope` active-only SVG `<defs>`, zero-PNG parametric invariant-tile full Soft Glass `<filter>` in-place resize & reusable `SmoothHeightController`, Plane 3 frame-coalesced WebGL2 `GlassPointLightEngine` with analytical `l-panel` SDF & native-stacking under-content compositing), out-of-process Rust static-image/video-frame OKLCH extractor in `apogee-wallpaper` + daemon WS replay, multi-window `WindowActivityAggregator`, streaming `/fonts/*`, `LocalFontLoader`, procedural `wallpaper` stages, and adversarial test suites are implemented; Wallpaper Engine Steam Workshop scanning / Scene capture baking / live capture (Milestone 2) and Milestone 3+ workbench/i18n/telemetry/mascot features remain next — always verify current code before assuming a planned capability exists.
