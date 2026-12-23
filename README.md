<p align="center">
  <img src="./assets/wordmark.svg" alt="Apogee" width="300" />
</p>

<p align="center">
  <strong>English</strong> &nbsp;|&nbsp; <a href="./README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <strong>High-performance, strictly decoupled optical UI &amp; workbench suite for Google Antigravity</strong><br />
  100% clean-room MIT implementation in Rust + TypeScript (SolidJS), cross-platform (Windows / macOS / Linux).
</p>

---

## Core Philosophy

1. **100% Local & Offline-First**: Zero third-party AI APIs, zero outbound LLM proxies, zero API key vaults.
2. **Native Geometry, Soft Glass & Adaptive Optics**: Preserves Antigravity's native geometry (radii, sizing, layout rhythm) while upgrading **Palette**, **Full-Bleed Stage Background** (static/video/Wallpaper Engine/onboarding ambient glow/character sea ripple), **Soft Glass Materiality (`@apogee/soft-glass`)** (four-plane architecture: full-bleed Stage, Region A L-panel chrome glass, native-geometry Soft Glass surfaces + Shadow DOM Console with locked optical defaults and strict non-nesting, and a top-most WebGL2 `GlassPointLightEngine` with `0 FPS` idle sleep), **Out-of-Process Rust OKLCH Adaptive Colors & Point-Light Stops**, and **Variable Font Typography** (`Maple Mono` monospace + `Noto Sans SC` VF on Win/Linux + native `PingFang SC` on macOS).
3. **Single Native Binary Core (Zero Node.js Runtime Dependency)**: One Rust daemon (`apogee-daemon`, ~8–15 MiB RSS) manages multi-target CDP attachment (Primary workbench + isolated Sub-Panels like Swarm UI), authenticated loopback HTTP/WS gateway, telemetry, pure-Rust Git inline diff (`similar`, with `gix` HEAD planned for M3), and native sidecar lifecycle via Antigravity's `sidecar.json`.
4. **True Process & Runtime Isolation (`0 FPS` Suspension)**: Heavy visual/media work and OKLCH palette extraction (`apogee-wallpaper`) run in an **isolated OS child process** (`0 B` RAM and `0%` CPU when off, zero renderer pixel readbacks), and dynamic stages drop immediately to **`0 FPS`** during streaming, scrolling, blur, or hide via `PerfGovernor`.
5. **Restrained 90% / Delightful 10%**: Quiet, distraction-free everyday workspace paired with tactile micro-moments (e.g., cursor-tracked Soft Glass bevel light, Reasoning Effort detent slider, smooth caret, streaming ink fade, optional pixel companion). Explicitly excludes Context Vial and 3D Keyboard Model Picker.

---

## Documentation

- [Architecture & Protocol Specification](./docs/ARCHITECTURE.md) ([中文版](./docs/ARCHITECTURE.zh-CN.md)) — system topology, multi-target CDP, Soft Glass four-plane architecture (`@apogee/soft-glass`), `PerfGovernor`, out-of-process Rust OKLCH adaptive color/light pipeline, protocol schema v3, invariants, and Milestones 1–4.
- [Visual Design System](./docs/DESIGN_SYSTEM.md) ([中文版](./docs/DESIGN_SYSTEM.zh-CN.md)) — native geometry inheritance, Soft Glass materiality, locked optical defaults & minimal cursor-light controls, strict non-nesting rules, Stage sources, adaptive OKLCH color corridors, and Variable Font typography spec.
- [Cross-Platform Adaptation & Debt Register](./docs/CROSS_PLATFORM.md) ([中文版](./docs/CROSS_PLATFORM.zh-CN.md)) — Windows / macOS / Linux feature parity matrix, missing macOS/Linux native OS probes (pointer & foreground focus), telemetry/tooling/UI/hotkey/font/M2 capture backlog, and bring-up verification checklist.
- [AGENTS.md](./AGENTS.md) — operating constitution for AI coding agents (English-first SSOT reading, bilingual sync rule, invariants, and clean-context adversarial testing discipline).

---

## Build & Verification

Every frontend or backend change MUST keep all verification gates green (`cargo test --workspace` with `-D warnings`, `npm run typecheck`, `npm test`, `npm run build` including `scripts/check-boundaries.mjs`):

```powershell
# 1. Regenerate Rust -> TypeScript protocol bindings whenever crates/apogee-protocol changes
cargo test -p apogee-protocol export_bindings

# 2. Install frontend dependencies (first-time setup)
npm ci --no-audit --no-fund

# 3. Typecheck, run frontend tests, build embedded ESM bundles into crates/apogee-daemon/embedded-dist/, and run boundary gate
npm run typecheck
npm test
npm run build

# 4. Run Rust workspace tests (warnings denied) and build release binaries
$env:RUSTFLAGS="-D warnings"; cargo test --workspace
cargo build --release
```

### Optional On-Demand Missing Font Sync (Offline-First)
Apogee never embeds multi-megabyte CJK fonts in `apogee-daemon` and performs **zero network requests** when your OS already has the recommended fonts installed (and **zero renderer CDN fetches** at all times). If `Maple Mono NF CN` or `Noto Sans SC` (Windows/Linux; `NotNeeded` on macOS to preserve native `PingFang SC`) is missing, Apogee shows a conditional prompt inside the Console (strictly hidden when already installed) or lets you sync explicitly via CLI:

```powershell
# Inspect OS + local Apogee font status (zero network)
apogee-daemon fonts status

# Download & verify pinned SIL OFL-1.1 releases (SHA-256 verified before install)
apogee-daemon fonts sync [--mirror <https-url>] [--force]
```

### Local Network Mirror Notes (China UTC+8 Environment)
- **Cargo (`crates.io` sparse mirror)**:
  ```powershell
  cargo --config 'source.crates-io.replace-with="rsproxy-sparse"' --config 'source.rsproxy-sparse.registry="sparse+https://rsproxy.cn/index/"' build --workspace
  ```
- **npm (Tencent Cloud mirror)**:
  ```powershell
  npm ci --registry=https://mirrors.cloud.tencent.com/npm/ --no-audit --no-fund
  ```
- **Font Sync (`APOGEE_FONT_MIRROR`)**: Set `APOGEE_FONT_MIRROR=https://<your-https-mirror>` (or pass `--mirror <https-url>`) to accelerate `apogee-daemon fonts sync`; HTTPS-only and pinned SHA-256 verification remain strictly enforced.

---

## License

Released under the [MIT License](./LICENSE) — 100% clean-room independent implementation.
