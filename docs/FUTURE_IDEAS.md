# Apogee (远地点) Future Ideas & Optical R&D Backlog

> **English** | [简体中文](./FUTURE_IDEAS.zh-CN.md)
>
> **Status**: Exploratory backlog (`[Idea / Reserve]`). Nothing here is committed to a milestone yet; every item obeys Apogee's hard boundaries (`AGENTS.md` §2 — clean-room MIT, offline-first, zero third-party AI APIs, zero Context Vial / 3D Keyboard Model Picker, strict 8-method CDP allowlist, 180Hz budget, and `PerfGovernor` `0 FPS` suspension).

---

## 1. Plane-0 Procedural Stage Reserve — Window Raindrops / Liquid Mercury (`Poisson Dome + Sparse Active Tiles`)

- **Origin / Conceptual Inspiration**: Image-based fluid optics (`∇²u = -1` 2D Poisson dome + red-black SOR relaxation + sparse active-cell dispatch + Beer-Lambert thickness absorption + 3-channel RGB refraction) demonstrated by Carter Ogunsola's *Water and glass in WebGPU for Strive Peptides* (clean-room reinterpretation).
- **Why It Fits Apogee**:
  - Produces genuine curved liquid lensing, chromatic dispersion, and specular reflection on Plane 0 (`#apogee-bg-stage`) with **zero 3D meshes** and zero external runtime libraries.
  - Because the height-field dome solve and surface ripples run **strictly on active/wet tiles** (sparse tile culling / bounding boxes), GPU cost scales with droplet coverage rather than full `1920×1080`+ monitor area — preserving 180Hz headroom for Antigravity UI.
  - Naturally feeds into our existing Tier-1 `GpuGlassCompositor` zero-copy Dual-Kawase pyramid (`apogee:stage-frame`) so Region A and in-flow cards refract moving raindrop caustics seamlessly.
- **Architectural Sketch**:
  1. **WebGL2 Baseline First, Optional WebGPU Compute Upgrade**: Implement a compact droplet-pool + ping-pong FBO 2D Poisson dome (`∇²u = -1`, red-black SOR restricted via scissor/active-tile quads) in WebGL2 so it works on 100% of Electron/Chromium hosts; optionally layer a WebGPU compute + indirect-dispatch backend for higher particle counts (e.g., Position-Based Fluids with half-resolution curvature-clamped surface tension $\nabla \cdot \hat{n}$ so resting droplets never jitter).
  2. **Two Restrained Finishes Driven by Unified Color Scheme**:
     - *Clear Rain (Translucent Water)*: 3-channel dispersed ray refraction through the Poisson dome + Beer-Lambert thickness tint derived from `theme.colorScheme`.
     - *Liquid Mercury (Reflective)*: Specular studio-strip reflections tinted by the active 6-stop theme spectrum.
  3. **Hard Performance Guardrails**: Obeys `PerfGovernor` (`0 FPS` hard pause on `streaming` / `scrolling` / `blurred` / `hidden` when configured, and `MotionTier === 'reduced' | 'off'` renders a crisp static raindrop still frame). Zero main-thread `getImageData`.

---

## 2. Sparse Active-Tile Acceleration for `AuroraRipple` Click Wave PDE

- **Origin / Conceptual Inspiration**: Sparse wet-cell indirect dispatch / active-region culling from fluid solvers.
- **Why It Fits Apogee**:
  - `AuroraRipple` currently short-circuits to `0 CPU` when wave energy decays to rest (`cellData` dirty-skip), but while an active click ripple propagates, the 2D damped wave PDE ($\partial^2 h/\partial t^2 = c^2 \nabla^2 h - \gamma \partial h/\partial t$) steps across the entire character grid.
  - Maintaining a compact expanding/contracting active bounding box (`[minCol..maxCol, minRow..maxRow]`) per wave source skips untouched quiescent grid regions on large 4K/ultrawide displays, cutting active-ripple CPU work by `3×–6×` with zero visual change.

---

## 3. Milestone 3 Mascot — 2.5D Optical Transport Sprites (Zero 3D Engine)

- **Origin / Conceptual Inspiration**: Offline-rendered compact optical transport layers (camera-space normals + baked own-light/specular + transmission/alpha + optional Beer-Lambert thickness channel) composited in a single ~0.1–0.2 ms fragment pass.
- **Scope Guardrail**: Strictly for **Milestone 3 Mascot (`packages/plugins/mascot`)** or small static/micro-animated workbench badges — **NEVER** for Context Vial (explicitly excluded in `AGENTS.md` §2) and **NEVER** for dynamically resized UI glass panels (where Apogee's analytical SDF + Dual-Kawase + 9-slice parametric SVG pipeline is strictly superior).
- **Why It Fits Apogee**:
  - Lets optional stylized companions (e.g., frosted-glass or brushed-metal mascot variants alongside pixel sprites) react dynamically to `HostPointerHub`'s 3D cursor light `(uLightPos, uLightZ)` and the active `theme.colorScheme` palette in a single lightweight shader pass — with **zero Three.js / WebGL mesh bundle bloat** and `0 FPS` sleep whenever idle or streaming.

---

## 4. Optional WebGPU Backend Evaluation Gate (Future Trigger Criteria)

- **Current Verdict**: Stay on **WebGL2** for Tier-1 `GpuGlassCompositor`, Plane-3 `GlassPointLightEngine`, and `AuroraRipple`. WebGL2 already achieves `< 0.15 ms` dynamic / `0.00 ms` static pyramid builds, zero-copy `<video>`/`<canvas>`/`<img>` upload, and 100% Electron/Chromium reliability without dual-backend maintenance cost.
- **Re-evaluate WebGPU ONLY when**:
  1. A concrete Plane-0 procedural stage (such as Section 1's 10,000+ particle PBF droplet solver) genuinely requires **Compute Shaders + Indirect Dispatch** that WebGL2 transform feedback / FBO ping-pong cannot express cleanly within 180Hz frame budgets; AND
  2. Automatic transparent fallback to WebGL2 / Canvas 2D is preserved on every unsupported GPU/driver.

---

## 5. Already Absorbed into Production Soft Glass (Reference Log)

For traceability, the three immediately applicable optical transport upgrades from the same R&D review are **already implemented** in `@apogee/soft-glass` (`optical-transport.ts`, `gpu-glass-compositor.ts`, `point-light.ts`):
1. **Depth-Varying Bevel Cone-Spread Pyramid Lookup (`L1 ↔ L2`)**: Reuses the already-bound shared Dual-Kawase pyramid (`uTexRimLocal` $\sigma \approx 6.5$ tapering smoothly into `uTexInterior` $\sigma \approx 15$ by `0.72 × bevelWidth`) for crisper chamfered glass refraction with unchanged interior text frost.
2. **Beer-Lambert Physical Optical-Path Absorption (`exp(-sigma * depth)`)**: Replaces flat linear tint mixing on colored glass tints, Swarm Hive semantic washes, and Edge-Lit Prism subsurface scattering, scaled by beveled slab thickness with calibrated internal scatter (preserving jewel-like clarity over bright backdrops and readability over deep darks).
3. **Cursor-Driven Back-Lit Refracted Caustic Streak**: Evaluates a 3-channel prismatic Gaussian caustic focused onto the exterior backdrop wall (`-5.5 < depth < 0`, strictly inside `uQuadPad = 6`, zero hard clipping) identically across Tier-1 `GpuGlassCompositor` and Plane-3 `GlassPointLightEngine`.
