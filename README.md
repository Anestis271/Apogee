# Apogee (远地点)

**High-performance, strictly decoupled optical UI & workbench suite for Antigravity — built clean-room in Rust + TypeScript (SolidJS), cross-platform (Windows / macOS / Linux), MIT Licensed.**

---

## Core Philosophy

1. **100% Local & Offline-First**: Zero third-party AI API features, zero outbound LLM proxies, zero API key vaults.
2. **Single Native Binary Core (Zero Node.js Runtime Dependency)**: One Rust daemon (`apogee-daemon`) handles CDP lifecycle, local HTTP/WS gateway, cross-platform installation/shortcut management, telemetry, Git inline diff (`gix`), and process supervision via Antigravity's native `sidecar.json`.
3. **True Process & Runtime Isolation**: Heavy visual subsystems (such as `apogee-wallpaper` for static/video/Wallpaper Engine) run in an **isolated OS worker process** — `0 MB` RAM and `0%` CPU when disabled, instant `0 FPS` suspension during chat streaming/scrolling/blur via `PerfGovernor`.
4. **Architectural Precision Aesthetics**: Crisp 1px hairlines, flat tonal hierarchy, tabular telemetry, bounded sidebar frosted glass over full-bleed dynamic backgrounds — zero nested rounded-card clutter, no context vial, no 3D keyboard periodic table.

## Documentation

- [Architecture & Protocol Specification](./docs/ARCHITECTURE.md)
- [Visual Design System](./docs/DESIGN_SYSTEM.md)
- [Project Handoff & Context Guide](./docs/HANDOFF.md)

## Quick Build

```bash
# 1. Export Rust -> TypeScript protocol bindings (ts-rs)
cargo test -p apogee-protocol export_bindings

# 2. Build frontend microkernel, UI kit & decoupled plugins
npm install
npm run build

# 3. Build Rust workspace (daemon + isolated wallpaper worker)
cargo build --release
```

## License

Released under the [MIT License](./LICENSE).
