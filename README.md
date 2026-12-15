# Apogee (远地点)

> **English** | [简体中文](./README.zh-CN.md)

**High-performance, strictly decoupled optical UI & workbench suite for Google Antigravity — 100% clean-room MIT implementation in Rust + TypeScript (SolidJS), cross-platform (Windows / macOS / Linux).**

---

## Core Philosophy

1. **100% Local & Offline-First**: Zero third-party AI APIs, zero outbound LLM proxies, zero API key vaults.
2. **Native Geometry, Elevated Optics & Materiality**: Respects Antigravity's native geometry (radii, sizing, layout rhythm) while upgrading **Palette**, **Full-Bleed Stage Background** (static/video/Wallpaper Engine/onboarding ambient glow/character sea ripple), **Dual-Zone Materiality** (independent opacity & blur for Canvas Well vs. Chrome Shell), **OKLCH Adaptive Colors**, and **Variable Font Typography** (`Maple Mono` monospace + `Noto Sans SC` VF on Win/Linux + native `PingFang SC` on macOS).
3. **Single Native Binary Core (Zero Node.js Runtime Dependency)**: One Rust daemon (`apogee-daemon`, ~8–15 MiB RSS) manages multi-target CDP attachment (Primary workbench + isolated Sub-Panels like Swarm UI), authenticated loopback HTTP/WS gateway, telemetry, pure-Rust Git inline diff (`similar`, with `gix` HEAD planned for M3), and native sidecar lifecycle via Antigravity's `sidecar.json`.
4. **True Process & Runtime Isolation (`0 FPS` Suspension)**: Heavy visual/media work (`apogee-wallpaper`) runs in an **isolated OS child process** (`0 B` RAM and `0%` CPU when off) and drops immediately to **`0 FPS`** during streaming, scrolling, blur, or hide via `PerfGovernor`.
5. **Restrained 90% / Delightful 10%**: Quiet, distraction-free everyday workspace paired with tactile micro-moments (e.g., Reasoning Effort detent slider, smooth caret, streaming ink fade, optional pixel companion). Explicitly excludes Context Vial and 3D Keyboard Model Picker.

---

## Documentation

- [Architecture & Protocol Specification](./docs/ARCHITECTURE.md) ([中文版](./docs/ARCHITECTURE.zh-CN.md)) — system topology, multi-target CDP, dual-zone decoupled backdrops, `PerfGovernor`, OKLCH adaptive color pipeline, invariants, and Milestones 1–4.
- [Visual Design System](./docs/DESIGN_SYSTEM.md) ([中文版](./docs/DESIGN_SYSTEM.zh-CN.md)) — native geometry inheritance, dual-zone materiality (Zone A Canvas Well vs. Zone B Chrome Shell), Stage sources, adaptive color corridors, and Variable Font typography spec.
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

### Local Network Mirror Notes (China UTC+8 Environment)
- **Cargo (`crates.io` sparse mirror)**:
  ```powershell
  cargo --config 'source.crates-io.replace-with="rsproxy-sparse"' --config 'source.rsproxy-sparse.registry="sparse+https://rsproxy.cn/index/"' build --workspace
  ```
- **npm (Tencent Cloud mirror)**:
  ```powershell
  npm ci --registry=https://mirrors.cloud.tencent.com/npm/ --no-audit --no-fund
  ```

---

## License

Released under the [MIT License](./LICENSE) — 100% clean-room independent implementation.
