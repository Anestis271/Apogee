# AGENTS.md — Operational Guide for AI Agents in Apogee (远地点)

## 1. Documentation Priority & Bilingual Sync
- **Read English SSOT docs first** (on demand for your task's domain): `README.md`, `docs/ARCHITECTURE.md`, `docs/DESIGN_SYSTEM.md`. Never use `.zh-CN.md` as the source of truth.
- **Sync Chinese mirrors**: Whenever you edit any of those 3 English docs, update its matching `.zh-CN.md` mirror (`README.zh-CN.md`, `docs/ARCHITECTURE.zh-CN.md`, `docs/DESIGN_SYSTEM.zh-CN.md`) in the same change/commit. `AGENTS.md` is English-only.

## 2. Hard Boundaries (Never Violate)
- **Clean-Room MIT & Offline-First**: Never copy/port GPL-3.0 or GPLv2 code/assets. Zero outbound LLM APIs, proxies, API key vaults, or runtime CDN fetches. Explicitly excluded: all third-party AI features, Context Vial, 3D Keyboard Periodic Model Picker.
- **Strict CDP Allowlist (`crates/apogee-cdp/src/lib.rs`)**: Exact 8 methods only (`Target.{getTargets,setDiscoverTargets,attachToTarget,detachFromTarget}`, `Page.{add,remove}ScriptToEvaluateOnNewDocument`, `Runtime.evaluate`, `Browser.getVersion`). Never touch `Network.*`, `Debugger.*`, `Fetch.*`, `Input.*`, `app.asar`, host binaries, or host SQLite writes. Never inject the loopback `sessionToken` into external `http(s)://` origins, arbitrary `http(s)://localhost:*` pages (only explicit `APOGEE_DEV_HOST_ORIGIN`), `devtools://`, or `chrome*://`.
- **Frontend Static Boundaries (`scripts/check-boundaries.mjs`)**: Zero cross-plugin imports (static or dynamic), zero raw host selectors (`data-testid=` / `.agy-`) outside `packages/kernel/src/host-adapter.ts`, zero `new MutationObserver` outside `packages/kernel/src/dom-hub.ts`, and zero unsafe HTML write sinks in production `packages/` (the linter uses raw regex, so never name forbidden HTML sink identifiers even in comments).
- **Performance & Design Specs**: Never apply live `backdrop-filter` directly onto scrolling conversation lists or chat bubbles, and never read video/canvas pixels on the renderer main thread or mutate `:root` vars on high-frequency timers. Follow `docs/ARCHITECTURE.md` and `docs/DESIGN_SYSTEM.md` for dual-zone materiality, native geometry inheritance, `0 FPS` ambient suspension, and VF typography.

## 3. Adversarial Clean-Context Testing (Mandatory)
- **Top-level agent only**: After implementing or modifying non-trivial logic (protocol, security, CDP, path guards, diff engine, `PerfGovernor`, `GatewayModuleLoader`, `HostAdapter`, `DomEventHub`, `host-i18n`, color math), spawn a **fresh clean-context subagent** using your environment's subagent tool to author adversarial tests. **If you are already a subagent, DO NOT spawn another subagent recursively.** (If the runtime lacks subagents, state so explicitly and write spec-driven black-box tests.)
- **Exemptions**: Pure CSS/styling tweaks, documentation/copy edits, default config values, and `ts-rs` `export_bindings` regeneration.
- **Information firewall**: Pass the test subagent **only** the authoritative spec/invariants (`docs/*.md`), target paths, and public API contracts — never implementation notes or rationalizations.
- **Black-box test placement**: Write Rust adversarial tests in external `crates/<crate>/tests/*.rs` (expose testable core modules via `src/lib.rs` where needed) and frontend tests in `packages/**/__tests__/*.test.ts` (run via `npm test` / Vitest + `happy-dom`).
- **Adversarial vectors**: Attack boundary/malformed inputs, security bypasses (URL/Host/Origin spoofing, disallowed CDP methods, path traversal), lifecycle idempotency/zero-residue teardown, and perf invariants. If a valid adversarial test fails, fix the implementation first — never weaken the test.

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
- **Current Milestone 1 → 2 status**: Milestone 1 core code (`apogee-protocol` schema v2, multi-window `WindowActivityAggregator`, streaming `/fonts/*`, `HostAdapter` native geometry & Zone-A bounds, `LocalFontLoader`, Dual-Zone `theme-optics`, `console` v2, procedural `wallpaper` stages, and adversarial test suites) is implemented on `main`; live Antigravity DOM/stacking calibration and Milestone 2 (`apogee-wallpaper` Wallpaper Engine / OKLCH implementation, currently a stub) remain next — always verify current code before assuming a planned capability exists.
