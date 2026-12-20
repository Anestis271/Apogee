# Apogee (远地点) Visual Design System

> **English** | [简体中文](./DESIGN_SYSTEM.zh-CN.md)
>
> **Aesthetic Direction: Native Geometry Inheritance + Soft Glass & Adaptive Optics**
> Preserve Antigravity's native geometry (radii, sizing, padding, layout rhythm) while elevating **Palette**, **Full-Bleed Stage Background**, **Soft Glass Materiality (`@apogee/soft-glass`)**, **Cursor Point-Light Finish**, and **Variable Font Typography** — restrained in everyday use (90%), quietly delightful at intentional touchpoints (10%).
>
> **Implementation Status**: Sections are tagged `[Implemented]` or `[Planned M2/M3]` to clearly distinguish current Schema v4 code from remaining Milestone 2–3 features.

---

## 1. Core Design Principles `[Implemented]`

1. **Native Geometry Inheritance (Do Not Break Host Geometry)**:
   - Apogee **never** flattens, distorts, or overrides Antigravity's structural geometry (`border-radius`, control heights, spacing scale, inner corner fillets, or layout flow).
   - Every Apogee-injected surface (`Apogee Console`, `Effort Slider`, `Telemetry HUD`, `Omni Viewer`, etc.) MUST mirror Antigravity's native geometry tokens (panel/card/button radii, font scale, control heights, spacing cadence) via `HostAdapter` token sampling with calibrated static fallbacks so all extensions feel first-party.
   - **Native-Embedded Titlebar Trigger**: `Apogee Console` embeds a single-letter `A` icon button (`-webkit-app-region: no-drag`, matching native `28×28px` circular titlebar button geometry) directly into Antigravity's titlebar action group (rightmost beside `⋮` / Overview toggle, persisting on New Conversation), while the Console drawer `.ap-rail` stays isolated inside Shadow DOM.
2. **Restrained 90% / Signature 10% Rhythm**:
   - **90% Quiet Architecture**: Low-chroma tonal surfaces, optically crisp refraction, WCAG 2.1 AA/AAA text legibility, zero neon marquees, zero rainbow glowing borders, and zero distracting ambient noise over reading surfaces.
   - **10% Intentional Micro-Moments**: Expressive delight is reserved for active user interactions — cursor-tracked Soft Glass bevel light that sleeps at `0 FPS` when still, tactile spring detents and short-arc OKLCH gradient feedback on the **Reasoning Effort Slider** (with a brief restrained pulse at Max/Ultrathink), **Smooth Caret**, subtle **Streaming Ink Fade**, and an optional **Pixel Companion** that sleeps at `0 FPS` during generation.
3. **Four Optical Control Dimensions**:
   - **Color Scheme (配色方案)**: Host-automatic dark/light base (100% synced with Antigravity's native theme setting, zero duplicate toggle) paired with 6 unified built-in accent + 6-stop gradient themes (`Prism`, `Aurora`, `Cobalt`, `Nebula`, `Amber`, `Mono`) or out-of-process Rust OKLCH `Follow Background` extraction for media-backed stages.
   - **Stage (背景)**: Full-window background media & color-scheme-driven procedural optical canvases in Plane 0 (`None`, `Follow Color Scheme` / `Aurora Ripple`, `Static Image`, `Video Loop`, `Wallpaper Engine`) governed by `PerfGovernor`.
   - **Material (材质 — Soft Glass)**: Shared `@apogee/soft-glass` SVG refractive glass with **all 37 `SOFT_GLASS_BASE_OPTICS` parameters locked as defaults (zero cluttering material sliders)**, strictly non-nested across Plane 1 (Region A L-panel) and Plane 2 (native Antigravity surfaces + Shadow DOM Console).
   - **Finish (质感 — Under-Content Cursor Point-Light & Flat Accents)**: Native-stacking WebGL2 `GlassPointLightEngine` (Plane 3) illuminating Soft Glass chamfers and interiors strictly **behind UI text, carets, icons, and higher-z host controls**, automatically inheriting the unified Color Scheme's 6-stop luminous spectrum with only two user controls (`masterIntensity` + `pureWhiteLight` override), paired with crisp flat translucent + native hairline accents for controls resting on Soft Glass.

---

## 2. Soft Glass Materiality Model (`@apogee/soft-glass`) `[Implemented — Schema v4]`

Legacy CSS frosted-glass backdrops are completely replaced by the **Soft Glass** four-plane optical architecture. All optical physics live in shared workspace package `@apogee/soft-glass` (imported by `theme-optics` and `console`, never by `@apogee/kernel`).

### 2.1 Four Optical Planes

| Plane | Element / Owner | Visual Role & Geometry | Performance & Nesting Contract |
| :--- | :--- | :--- | :--- |
| **Plane 0 — Full-Bleed Stage** | `#apogee-bg-stage` (`wallpaper`) | Full-window `100vw × 100vh` Stage media or unified procedural canvas (`StaticImage`, `VideoLoop`, `WallpaperEngine`, `AuroraRipple`) | `contain: strict; isolation: isolate`; `PerfGovernor` hard-suspends to `0 FPS` during `streaming`, `scrolling`, `blurred`, `hidden` |
| **Plane 1 — Region A L-Panel Glass** | `#apogee-region-a-glass` (`theme-optics` + `@apogee/soft-glass`) | Single L-shaped Soft Glass frame spanning Top Titlebar + Left Sidebar (`shape: 'l-panel'`, `orientation: 'top-left'`, `innerCornerRadius: 12`, `cornerRadius: 0`, `skipFilterSdfClip: true`, window-clipped outer `openEdges: { top, right, bottom, left }`, plus signed `armWidthPx` down to `-innerCornerRadius` for continuous off-screen sidebar + fillet collapse) | Anchored strictly **below Region B** (chat canvas flush to right/bottom with `--card-gap: 0px` and native `0.5px` `--card-edge` hairline border removed); `1:1` 3-tile inner-boundary masks + localized taps keep glass edges strictly on the interior Region A/B boundary and track signed `armWidthPx` in-place (`0` PNG encodes); chat scrolling/streaming never invalidates Plane 1 |
| **Plane 2 — Native DOM & Console Soft Glass** | Native Antigravity surfaces + Shadow DOM Console `.ap-rail` | Unified leaf backing plate (`z-index: -2`) preserving native geometry verbatim across Prompt Composer, New Conversation Device/Project pill, User Message Bubbles, Overview Panel, Model Picker (+ submenus), Permission Selector, Context Viewer, and Console `.ap-rail` | **Strict non-nesting** (structural + runtime ancestor guard); `isolation: auto; overflow: visible` on hosts keeps `backdrop-filter` unlocked and outward micro-bloom unclipped; wide/tall rects use `1:1` 3-tile / 8-tile perimeter disjoint edge masks (`arithmetic k2=1, k3=1`); Console uses per-`TreeScope` SVG `<defs>` inside ShadowRoot |
| **Plane 3 — Under-Content Native-Stacking Point Light** | `GlassPointLightEngine` (`root-underlay` `z-index: -1` after Region A + single shared offscreen WebGL2 → per-surface `local-underlay` `z-index: -1`) | Illuminated Soft Glass bevels, 4× RGSS anti-aliased rims, 6px outward pure-chroma micro-bloom, and interior scatter strictly **above glass plates and below UI text/controls** (`prism-sectoral` default; zero top-level `2147483009/10` overlays) | **Unified single-pass `uRenderRole=3` premultiplied hardware-additive (`mix-blend-mode: normal`) across BOTH Plane 1 Region A and Plane 2 / Console** — 100% identical luminance response on pure-black and bright backgrounds (zero `color-dodge` inversion), zero Backdrop Root break, 2 WebGL2 contexts total, 100% native Chromium DOM stacking occlusion, unified shape- & size-invariant local `(dn, dt)` 3D-elevated collimation + anisotropic overhead crest, inside-glass TIR waveguide, `uOpenEdges`, and `0 FPS` idle sleep |

### 2.2 Surface-by-Surface Adoption & Native Geometry Calibration

- **Region A Chrome Transparentization, Window-Clipped Outer Edges & Region B Flush Canvas**: Opaque host patches inside Region A (`bg-sidebar`, `shell-canvas` top corner clusters, opaque hover row-action gradients) are transparentized so Plane 0 shines cleanly through `#apogee-region-a-glass`. Region A marks its outer window-flush borders via `openEdges` (`{ top, right, bottom, left }` on L-panel; `{ top, right, left }` on collapsed topbar; `{ top, bottom, left }` on sidebar-only) so **no** outer window border exhibits glass-edge caustics, refraction, or point-light rim glow — only the interior Region A ↔ Region B boundary (sidebar right edge, `12px` 270° concave inner fillet, titlebar bottom edge) renders full-resolution `1:1` edge optics. Region B sits flush to the right and bottom edges (`--card-gap: 0px`) with its native `0.5px` `--card-edge` hairline border suppressed.
- **Unified Plane-2 Leaf Backing Plates (`z-index: -2`) + Local Point-Light Underlays (`z-index: -1`)**: All Plane-2 hosts (Flattened Prompt Composer, standalone New Conversation Device/Project pill, User Message Bubbles, Overview Panel, Model Picker + DOM-child submenus, Permission Selector, Context Viewer, and Shadow DOM Console `.ap-rail`) mount their SVG Soft Glass `backdrop-filter` onto an owned leaf backing plate (`z-index: -2`) and their cursor point-light canvas directly after it (`z-index: -1`, `mix-blend-mode: normal` premultiplied additive) inside a non-Backdrop-Root local stacking context (`isolation: auto; overflow: visible`). UI text, carets, icons, and higher-z host controls (scroll-to-bottom `↓`, tooltips, popovers, dialogs) always paint strictly above the glow with zero text AA bloating and pixel-exact native occlusion.
- **Flattened Single-Layer Prompt Composer**: Native two-layer composer chrome is flattened into a single Soft Glass leaf-plate host on `.surface-composer-card` matching the outer composer footprint. Native `holiday-frost-overlay` is hidden; `holiday-snow-overlay` (`z-index: 2`) tracks the flattened top edge cleanly above the composer (`z-index: 1`). On New Conversation (no-context view), the Device/Project bar renders as a **standalone compact left-aligned Soft Glass pill** floating above the snow overlay and composer **without DOM reparenting** (preserving React reconciliation safety).
- **User Message Bubbles**: Adopt compositor-locked SVG Soft Glass leaf-plates (`overflow: visible` on the outer bubble while inner `[data-testid="user-message-content"]` retains native `max-h-[9em] overflow-hidden` clipping) with `isolation: auto` backdrop-root unlock on scroll ancestors, shared `IntersectionObserver` culling (`rootMargin: '260px 0px'`), exact-box `<filter>` sizing backed by `4px`-quantized `SdfMapCache` PNG deduplication (`sizeQuantization: 4`), and rAF-coalesced `ResizeObserver` updates. Assistant replies stay flat on Region B for distraction-free reading.
- **Overview Panel (`single` vs `cards` Mutual Exclusion)**: Either the outer Overview panel shell OR its inner cards receive Soft Glass — never both.
- **Menus & Base UI Popovers (Model Picker + DOM-Child Submenus, Permission Selector, Context Viewer)**: Leaf backing plates (`isolation: auto; overflow: visible`) prevent `clip-path` clipping of fixed DOM-child submenus (`Thinking effort` and 3rd-level Context Window), preserve `position: fixed` viewport anchoring, and keep submenus non-nested Soft Glass siblings.
- **Zero-Flash Popup Enter/Exit Fade**: Popup animation hosts (`Overview`, `Menus`, `Popovers`, and immediate portal wrappers) stay locked at `opacity: 1; transition-property: transform; will-change: auto` so host opacity snaps immediately to `1.0` without ever creating a Backdrop Root during native `150ms–400ms` transitions; native `transform` motion runs verbatim while CSS `opacity` transitions forward cleanly to direct non-nested children (plate + local point-light + content), paired with synchronous microtask mount before first paint and `[data-ending-style]` exit retention.
- **Shadow DOM Apogee Console (`.ap-rail`)**: Hosts `.ap-rail-glass-plate` (`z-index: -2`), its `local-underlay` point-light canvas (`z-index: -1`), and `.ap-rail-inner` (`z-index: 0; overflow: hidden`) inside `#apogee-console-host`'s `ShadowRoot` with **per-`TreeScope` SVG `<defs>`** (`el.getRootNode()`), allowing Chromium to resolve `backdrop-filter: url(#...)` cleanly inside Shadow DOM with scoped filter-pool refcounting and unclipped 6px outward corner micro-bloom.
- **Floating Circular & Pill Action Buttons (`.agy-scroll-bottom` `↑`/`↓` & Swarm `#jump-latest`)**: Adopt `leaf-plate` Soft Glass with Backdrop-Root-free child-opacity forwarding (`opacity: 1` locked on host; `data-apogee-floating-btn-hidden` fades glass plate + local point-light + icon simultaneously over `110ms` with zero black flash and `0 GPU` cost at rest).
- **Swarm Bounded Cards & Honeycomb Hive Hexagonal Soft Glass**: Inside Swarm's cross-origin `plugin://` sub-panel, bounded Overview/Graph/modal cards (`.o2-goal`, `.o2-prog`, `.o2-run`, `.o2-stall`, `.o2-th`, `.o2-lead`, `.o2-card`, `.o2-reel`, `.hv-card`, `.gif-modal-card`, `.toast`) adopt `leaf-plate` Soft Glass with cross-re-render `SmoothHeight` and cross-divider OS cursor lighting, while unbounded lists (`.feed .msg`, `.o2-mrow`) and nested inner badges remain flat. Swarm Graph's Honeycomb Hive (`.hv-stage`, when `mode !== 'tiny' && 1 <= cells <= 19 && R >= 36px`) upgrades each cell to a first-class rounded **`hexagon`** Soft Glass plate (`flat-top`, single shared pooled `<filter>` across equal-radius cells, analytical WebGL2 `uShapeKind == 4` chamfer point light) paired with an **inner-inset (`~4.5px`) conformal rounded-hex emerald optical filament** (plus a `1.15px` recessed unfinished track when `0 < progress < 1`, subtle `~5–8%` inner semantic tint wash, and outer accent selection halo) strictly beneath native `.hv-svg` labels/beams and `.hv-bees`, leaving the outer glass chamfer and 3D point-light completely unobstructed.
- **Accents on Soft Glass (Sidebar Active Row & `+ New Conversation`)**: Controls resting inside Region A Soft Glass MUST NEVER adopt nested Soft Glass — they stay **flat translucent accent fills + native inset hairline borders**.

### 2.3 Locked Optical Defaults, Minimal Controls & Strict Non-Nesting

- **Locked Optical Parameters (Zero UI Clutter)**: All **37 `SOFT_GLASS_BASE_OPTICS` parameters** (refraction, rim lensing, chamfer sheen, dispersion, blue-noise dither, etc.) and all shape-independent **`prism-sectoral`** point-light physics (`bevelSpecular: 1.25`, `bevelRoughness: 0.22`, `frostedScatter: 0.56`, `rimWidth: 2.1`, unified shape- & size-invariant local `(dn, dt)` 3D `collimation: 0.8` across all shapes including `l-panel` / `hollow-rect` / `openEdges` / `rect`, `orthogonalDim: 0.12`, `volumetricDodge: 0.8`, `damping: 18`) remain **locked defaults with zero UI sliders**. ONLY per-surface native geometry (dimensions, corner radii, squircle curvature, shape) varies internally.
- **Minimal User Controls (`ApogeeConfig.softGlass` in `schemaVersion: 4` & Apogee Console)**:
  1. **`masterIntensity`**: Cursor point-light master intensity (`0.0..=3.0`, default `1.08`).
  2. **`pureWhiteLight` (`boolean`, default `false`)**: Optional override switching the cursor point-light from the active unified Color Scheme's 6-stop sectoral spectrum to neutral Soft Glass soft white (`#fffdf7`), while keeping buttons, links, gradients, and `Aurora Ripple` synchronized with the Color Scheme.
- **Overlapping Allowed, Nesting Strictly Forbidden**: Floating Soft Glass popovers/panels may overlap lower Soft Glass surfaces (e.g., Model Picker over Prompt Composer, `Thinking effort` beside Model Picker, Console over Region A/Overview) and higher-z non-glass controls (scroll-to-bottom `↓`, tooltips, dialogs) cleanly occlude lower glass glows automatically via Chromium's native DOM stacking order. **Nested Soft Glass inside Soft Glass is strictly forbidden**, enforced both structurally and by a runtime ancestor guard.

### 2.4 Zero-Compromise Dynamic Resize Fidelity & Reusable `SmoothHeight` Motion `[Implemented]`

- **100% Full Soft Glass Fidelity During Motion (`Parametric Invariant-Tile SVG <filter>`)**: During continuous layout drags (sidebar slide, aux split drag, window resize) and `SmoothHeight` animations, active Soft Glass surfaces **never** degrade to simplified proxy filters or proxy sibling overlays. Instead, `SvgGlassFilterEngine` mutates each surface's **full Soft Glass SVG `<filter>`** (multi-shell GPU octant bevel refraction, `125px`/`blur 32` caustic rim lensing, `blur 140` ambient scatter, `1:1` rim & specular masks, and blue-noise dither) **in-place** using size-invariant parametric tile packs (`rect-2d`, `rect-1d-x`, `rect-1d-y`, `l-panel-open`, `rect-single-edge`) synchronously inside `ResizeObserver` before paint — achieving **0% visual jump** from start to mid-glide to settle, **`0` PNG encodes during live resize**, and locked 180Hz frame pacing.
- **Reusable `SmoothHeight` Motion Language (`attachSmoothHeight` / `SmoothHeightController` in `@apogee/soft-glass`)**:
  - **Trigger & Easing**: Animates discrete, width-invariant height changes (`>= 4px`, `|ΔW| <= 1.5px`) along Antigravity's native `--ease-expo-out` curve (`cubic-bezier(0.16, 1, 0.3, 1)`), leaving CSS `height: auto` untouched at rest. Any simultaneous width change (sash/window drag) immediately cancels the glide for `0ms` 1:1 tracking, and `theme.motion === 'off'` disables smooth height transitions immediately.
  - **Current Opt-In Containers**:
    - **Prompt Composer** (`190ms`, `clipMode: 'composer-flex'`): Anchors the bottom footer cleanly while line wraps and image attachments grow/shrink smoothly upward alongside the snow overlay and Soft Glass plate.
    - **Menus & Popovers** (`190ms`, `clipMode: 'overflow-clip'`): Smoothly glides collapsible menu sections (e.g., Customize Sidebar `Advanced` expansion) using Backdrop-Root-free temporary `overflow: clip`.
    - **Overview Panel** (`210ms`, `clipMode: 'overflow-clip'`): Smoothly glides collapsible sections (`Background Tasks`, `Subagents`, `Artifacts`) across both `single` and `cards` layouts while respecting popup enter/exit fade suppression.
    - **Swarm Collapsible Cards** (`morph` `210ms` perceptual, `clipMode: 'overflow-clip'`, seeded via `initialHeightPx` / `initialWidthPx`): Smoothly glides Swarm Overview progress/thread drawers (`.o2-prog`, `.o2-th`, `.o2-run`) and Graph detail cards (`.hv-card`) even across full host subtree replacements.
  - **Reuse Standard**: Non-opted-in surfaces (Region A, scrolling User Message Bubbles) remain direct 1:1 geometry. Any future collapsible, expandable, or multi-line Soft Glass container MUST reuse `attachSmoothHeight` from `@apogee/soft-glass` (relying on `@apogee/soft-glass`'s automatic synchronous parametric in-place `<filter>` tracking, with final settled `SurfaceHandle.updateGeometry()` on `!animating`) rather than introducing ad-hoc CSS transitions or custom resize observers.

---

## 3. Full-Bleed Stage Sources `[Static/Video/AuroraRipple Implemented; WE Planned M2]`

All Stage sources live exclusively in **Plane 0 (`#apogee-bg-stage`)** and obey `PerfGovernor` `0 FPS` suspension during `streaming`, `scrolling`, `blurred`, and `hidden` (enabled by default):

1. **None (`none`)**: Clean solid native workspace (zero stage overhead; disables Plane-0 stage without a separate boolean toggle).
2. **Follow Color Scheme — `Aurora Ripple` (`aurora-ripple`)**: 100% clean-room single-context WebGL2 multi-pass procedural stage unifying three coupled optical layers (with Canvas 2D fallback), driven directly by the active unified **Color Scheme** (no separate palette sub-picker):
   - *Volumetric Bottom-Horizon Aurora*: Linear-light multi-lobe horizon glow + sweeping caustic ribbon with full horizontal 6-stop spectral dispersion (`uSpectrum[6]` + `uSpectrumFlow`, so `Prism` flows continuously across the full spectrum), 3-channel TPDF dithering (zero 8-bit banding), and automatic dual dark/light tone mapping.
   - *3D Perspective Dotted Particle Ocean*: `128×56` perspective wave mesh undulating across the lower horizon with spectral crest tinting, depth fog, lateral vignette fade, synchronized 4-slot click ring waves, and optional damped cursor wake.
   - *Alphanumeric Character Matrix & 2D Damped Wave PDE*: Crisp HiDPI monospace cipher field (`0-9a-zA-Z`, `7×15 px` grid) modulated by drifting fractal-noise clouds and horizon-coupled spectral backlighting; primary clicks outside the Console drawer launch physical 2D damped waves ($\partial^2 h/\partial t^2 = c^2 \nabla^2 h - \gamma \partial h/\partial t$) that decay automatically to `0 CPU` at rest.
   - *Restrained Controls (`WallpaperConfig.auroraRipple`)*: `frameRate` (`Native` VSync default / `60 FPS` / `30 FPS`, zero `idle` throttling while focused, with zero-CPU `cellData` dirty-skip on unchanged frames), `auroraIntensity` (`0–150%`), `dotWaveIntensity` (`0–150%`), `matrixOpacity` (`0–100%`), `motionSpeed` (`0–200%`), `clickRipple`, and `interactiveHover`, plus shared `wallpaper.opacity`.
3. **Static Image (`static-image`)**: Local image served via constant-memory streaming `/media/file`; enables `Follow Background` OKLCH extraction.
4. **Video Loop (`video-loop`)**: Local MP4/WebM/AV1 via HTTP `206 Range` hardware decode; enables `Follow Background` OKLCH extraction from the decoded frame.
5. **Wallpaper Engine (`wallpaper-engine-baked` / `wallpaper-engine-live`) `[UI & Schema Ready; Capture Engine Planned M2]`**: Segmented sub-mode (`Baked Loop` vs `Live Capture`), Workshop ID + optional pre-baked loop path, Steam Workshop scanning (`431960`); WE Video wallpapers stream/remux directly, while WE Scene (`.pkg`) wallpapers capture frames via OS capture (`windows-rs` WGC / `linux-wallpaperengine`) and encode a cross-faded loop using user-installed `ffmpeg` (`PATH`) or OS native hardware encoders (never bundling GPL `ffmpeg`). Native WE is unavailable on macOS (macOS displays an explicit notice and uses local Static/Video/Follow Color Scheme stages).

---

## 4. Unified Color Scheme & Adaptive OKLCH Engine `[Implemented — Schema v4; WE Live Planned M2]`

### 4.1 Automatic Host Dark/Light Base + Unified 6-Theme Catalog (`@apogee/soft-glass/color-themes.ts`)
Apogee **never** exposes a duplicate dark/light toggle — it automatically tracks Antigravity's live native theme (`document.body` classes, `html` attributes/`style.colorScheme`, and `prefers-color-scheme` fallback) and resolves every built-in theme with dual dark/light **WCAG 2.1 AA (`>= 4.5:1`)** semantic accents (`--primary`, `--cta`, `--ring`, `--link`, `--vscode-button-*`, `--editor-selection-background` injected via lossless `!important` stylesheet rules), scheme-calibrated 6-stop UI gradients (`--apogee-gradient`, `--apogee-gradient-stop-0..5` for future Effort Slider & swatch previews), 6-stop luminous cursor point-light spectra (`--apogee-light-stop-0..5`), and synchronized `Aurora Ripple` stage recipes:

| Preset ID | Character | Dark Accent / On-Accent | Light Accent / On-Accent | Spectrum Flow (`Aurora Ripple`) |
| :--- | :--- | :--- | :--- | :--- |
| `prism` *(default)* | Full-spectrum optical prism | `#5B8CFF` / `#090A0D` | `#2563EB` / `#FFFFFF` | `1.00` (full 6-stop horizontal rainbow dispersion) |
| `aurora` | Polar cyan-emerald-violet | `#38D9C0` / `#071316` | `#0F766E` / `#FFFFFF` | `0.88` (teal → sky → violet → magenta) |
| `cobalt` | Deep sapphire monochrome-blue | `#5B8CFF` / `#090A0D` | `#2463EB` / `#FFFFFF` | `0.55` (cobalt → azure → ice blue) |
| `nebula` | Cosmic indigo-orchid-peach | `#A78BFA` / `#0D0A16` | `#7C3AED` / `#FFFFFF` | `0.85` (indigo → orchid → coral → sky) |
| `amber` | Warm honey-copper carbon | `#E8A855` / `#120D07` | `#B45309` / `#FFFFFF` | `0.55` (warm amber → gold → copper) |
| `mono` | Achromatic neutral slate | `#CBD5E1` / `#0B0D11` | `#334155` / `#FFFFFF` | `0.35` (neutral silver-slate) |

### 4.2 `Follow Background` Mode & Out-of-Process OKLCH Engine `[Static/Video-Frame Implemented; WE Live Planned M2]`
To derive unified accents, UI gradients, and cursor point-light spectra from external media without garish neon artifacts, circular dependencies, or main-thread stalls:

- **Strict Media-Backed Eligibility & Accessible Disabled UX**:
  - `Follow Background` (`ColorThemeMode::FollowBackground`) is eligible **only** when the active Stage is media-backed (`static-image`, `video-loop`, `wallpaper-engine-baked`, `wallpaper-engine-live`).
  - When the Stage is `none` or `aurora-ripple` ("Follow Color Scheme"), `resolveColorTheme()` deterministically falls back to `colorScheme.preset` (zero circular color dependency, even if stale adaptive data exists), and Apogee Console renders the `Follow Background` swatch with `aria-disabled="true"` (preserving hover/focus/click access), muted dashed styling, a hover/focus `role="tooltip"` explanation, and a click-triggered inline guide with a one-click `Choose Stage →` / `前往选择背景 →` jump button that switches to the Stage tab and highlights the Stage Source group.
  - When eligible but awaiting a valid wallpaper (`adaptive === null`), Apogee smoothly falls back to `colorScheme.preset` and surfaces a subtle inline awaiting notice; when `adaptive.isMonochrome === true`, Apogee emits neutral high-contrast tokens and displays an informational monochrome notice.
- **Zero Renderer Pixel Readbacks**: All sampling and quantization executes inside the out-of-process `apogee-wallpaper` Rust worker using a clean-room **pure-Rust Oklab/OKLCH** implementation (Björn Ottosson exact matrices, zero heavy external color crate stack):
  - *Static image / Video first frame / Pre-baked WE loop `[Implemented]`*: Out-of-process `64×36` RGB24 decode (via user `PATH` `ffmpeg`, graceful fallback if absent) → pure-Rust OKLab/OKLCH extraction (`< 1 ms` analysis) cached in `apogee-daemon` and broadcast/replayed over `/ws` via `ServerMessage::AdaptivePaletteUpdated`. Whenever the extractable media path changes or switches to a non-media stage (`none`/`aurora-ripple`), `apogee-daemon` clears cached state and broadcasts `ServerMessage::AdaptivePaletteCleared` (and stops `apogee-wallpaper` to `0 B` RAM).
  - *WE Live Capture `[Planned M2]`*: Low-frequency `2–3 s` sample strictly while `PerfGovernor === 'active'`, gated by a perceptual ΔE hysteresis threshold.
- **Unified Multi-Channel Output — Accents + Dual UI Gradients + 6-Stop Luminous Point-Light**:
  - Extract salient chroma-weighted clusters in Oklab, discarding extreme shadows, blown highlights, and near-achromatic noise. For monochrome/grayscale wallpapers (zero chromatic clusters), deterministically set `isMonochrome: true` and fall back to neutral chroma ($C = 0$) with high-contrast monochrome accents and stops.
  - **Dual Light/Dark Workspace Tokens & `uiGradientStops`**: `apogee-wallpaper` emits BOTH `dark` and `light` validated `PaletteTokenSet`s (each with 6 scheme-calibrated `uiGradientStops` — lighter luminous stops for dark mode, deeper readable stops for light mode) in a single `AdaptivePalette` payload so host dark/light switching is instant (`0 ms`).
  - **6-Stop `lightStops` for Cursor Point-Light**: Emits 6 smooth, vivid, gamut-mapped `#rrggbb` stops ordered around the OKLCH hue wheel (`0°, 60°, 120°, 180°, 240°, 300°`, targeting OKLCH $L \approx 0.74\text{–}0.84,\; C \approx 0.14\text{–}0.20$), fed directly into `GlassPointLightEngine`'s `256×16` linear-RGB sectoral LUT (`< 1 ms` rebuild, zero GPU stalls) unless `softGlass.pureWhiteLight` is enabled.
  - **Strict Corridors + Mandatory sRGB Gamut Mapping**: Every generated OKLCH color MUST be gamut-mapped into sRGB by reducing chroma $C \le C_{\max}(L, H)$ (preserving hue $H$ and lightness $L$):
    - **Dark Mode**: Reading canvas tinted charcoal ($L \in [0.12, 0.15],\; C \le 0.012$), outer frame lifted charcoal ($L \in [0.17, 0.21],\; C \le 0.016$), Accent target $L \approx 0.68,\; C \le \min(0.15, C_{\max})$.
    - **Light Mode**: Reading canvas ($L \in [0.96, 0.985],\; C \le 0.008$), outer frame ($L \in [0.93, 0.955],\; C \le 0.012$), Accent target $L \approx 0.50,\; C \le \min(0.15, C_{\max})$.
    - **Contrast Guarantee**: Dynamically select `--apogee-on-accent` (dark ink vs `#FFFFFF`) and adjust Accent $L$ until Accent-on-Canvas and On-Accent-on-Accent both satisfy **WCAG 2.1 `>= 4.5:1`** (especially critical for yellow/cyan hues).
  - **Short-Arc OKLCH Gradients & Zero `:root` Animation Storm**: Gradients for intentional micro-moments (Effort Slider track, focus highlights) consume `--apogee-gradient` / `--apogee-gradient-stop-0..5`. Never animate `:root` CSS custom properties with `@property` on high-frequency timers — apply palette updates discretely after ΔE hysteresis.

---

## 5. Typography & Variable Font (VF) Specification `[Implemented]`

On Windows, native Antigravity uses **Google Sans** for Latin UI text while CJK glyphs fall back to **Microsoft YaHei (微软雅黑)**, causing metric and weight mismatch. Apogee defines a clean, platform-aware, offline-first font hierarchy (**Variable Font / VF builds preferred whenever available**):

| Role | Font Family Stack (Priority Order) | Platform & Status |
| :--- | :--- | :--- |
| **Primary UI & Chat Sans** | **Windows / Linux**: `'Google Sans', 'Google Sans Text', 'Noto Sans SC', 'Noto Sans CJK SC', system-ui, sans-serif`<br>**macOS**: `'Google Sans', 'Google Sans Text', -apple-system, 'PingFang SC', system-ui, sans-serif` | **Implemented**. Supplements **Noto Sans SC / CJK (VF preferred)** on Win/Linux to eliminate Microsoft YaHei fallback; **preserves native `PingFang SC` on macOS** without overriding it. |
| **Monospace & Telemetry** | `'Maple Mono', 'Maple Mono NF CN', 'JetBrains Mono', 'Cascadia Code', ui-monospace, SFMono-Regular, monospace` | **Implemented**. Prefers **Maple Mono** (VF/NF CN preferred), falling back cleanly to JetBrains Mono / Cascadia Code / system monospace. Mandatory `font-variant-numeric: tabular-nums` on all numeric telemetry. |
| **CJK Serif (Reserved)** | `'Noto Serif SC', 'Noto Serif CJK SC', serif` | **Reserved** for upcoming editorial / reading surfaces (VF preferred). |
| **Latin Display Serif (Reserved)** | `'Instrument Serif', 'Noto Serif SC', Georgia, serif` | **Reserved** for display headings (e.g., Home Dashboard headers). Inactive in default chrome today. |
| **Latin Editorial Body Serif (Reserved)** | `'Crimson Pro', 'Noto Serif SC', Georgia, serif` | **Reserved** (VF preferred) for long-form editorial reading / pull quotes. Inactive in default chrome today. |

### Offline Font Delivery Rules `[Implemented]`
- **Never embed CJK VF fonts via `rust-embed`**: `Noto Sans SC` / `Noto Serif SC` VF WOFF2 files are 8–16 MB each and would blow past `apogee-daemon`'s `8–15 MB RSS` and compact binary budget.
- **Prefer OS-installed VF fonts first** (avoiding `local()` weight mismatches on static Windows installs via explicit weight descriptors).
- **Optional External Local Font Directory**: Serve user-placed offline WOFF2 VF bundles from `~/.config/apogee/fonts/` (`%APPDATA%\Apogee\fonts\`) via a dedicated constant-memory streaming `/fonts/*` route with pre-computed ETag caching — **zero external CDN calls**.
- **CSP-Safe Loading (`LocalFontLoader`)**: Load optional local fonts via `fetch()` (with `X-Apogee-Token` header) → `ArrayBuffer` → `new FontFace(...)` + `document.fonts.add(...)` so font loading works cleanly even under strict `font-src` CSP and never busts browser caches with rotating `?token=` query strings in static CSS.

---

## 6. Zero-Overshoot Motion System (`@apogee/motion`) `[Implemented]`

Apogee uses a single, physically unified, **strictly zero-overshoot ($\zeta \ge 1.0$, bounce $= 0$)** motion system across all host popups, Soft Glass morphs, Shadow DOM UI controls, and Milestone 2–4 workbench features.

### 6.1 Critically-Damped Physics & Velocity-Preserving Interruption
- **Apple Perceptual Duration Parameterization**: Every spatial spring is defined by a single human perceptual duration $\tau$ (in seconds) at critical damping $\zeta = 1.0$ (normalized mass $m = 1$):
  $$\omega_0 = \frac{2\pi}{\tau}, \qquad k = \omega_0^2, \qquad c = 2\omega_0$$
  At $t = \tau$, displacement reaches $98.64\%$; at settling time $T_{\text{settle}} \approx 1.35\,\tau$, residual error is $< 0.2\%$ (sub-0.4 px on 200 px travel).
- **Zero-Overshoot Inward-Velocity Guarantee**: Closed-form analytical evaluation $e(t) = (e_0 + (v_0 + \omega_0 e_0)t)e^{-\omega_0 t}$ preserves mid-flight momentum across rapid interruptions and reversals while clamping inward velocity toward the target to $|v_{\text{in}}| \le 0.95\,\omega_0 |e_0|$ so no trajectory can ever overshoot its target (`0%` overshoot).
- **Zero-`rAF` CSS `linear()` Compilation**: `compileSpringLinear()` samples the closed-form solution and applies Ramer–Douglas–Peucker simplification ($\varepsilon = 0.0012$) into compact native CSS `linear(0, ..., 1)` curves (~18–24 stops) for pure compositor CSS transitions and WAAPI (`Element.animate()`). Continuous/drag-driven springs (`SpringValue` / `SpringGroup`) share a single per-`Window` `rAF` clock that hard-stops at **`0 FPS`** immediately upon convergence or `PerfGovernor` suspension.

### 6.2 Canonical Semantic Motion Tokens
All tokens are static CSS custom properties injected identically into Light DOM (`#apogee-motion-tokens-css`) and Shadow DOM (`@apogee/ui-kit` `mountShadowSolid`) — never animated on `:root` timers:

| Token | CSS Custom Properties | Curve / Physics | Perceptual $\tau$ | Settling Duration | Role & Use Cases |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`micro`** | `--ap-dur-micro` / `--ap-ease-micro` | `cubic-bezier(0.2, 0, 0, 1)` | — | `110 ms` | Hover fills, borders, focus rings, chip & ink transitions |
| **`press`** | `--ap-dur-press` / `--ap-ease-press` | Critically damped `linear()` ($\zeta = 1$) | `140 ms` | `190 ms` | `ToggleRow` switch thumb, disclosure chevron, non-anchor tactile press (`scale(0.97)`), Smooth Caret, magnetic detent snap |
| **`snappy`** | `--ap-dur-snappy` / `--ap-ease-snappy` | Critically damped `linear()` ($\zeta = 1$) | `170 ms` | `230 ms` | Menus/Submenus/Popovers enter (`scale(0.975)` + 5 px origin glide), `Segmented` & Tab gliding indicators, `AnimatedNumber` |
| **`morph`** | `--ap-dur-morph` / `--ap-ease-morph` | Critically damped `linear()` ($\zeta = 1$) | `210 ms` | `280 ms` | Velocity-preserving `SmoothHeight` (Prompt Composer, collapsible Menus, Overview), shared-element FLIP, list reorder, code folding / diff expansion |
| **`smooth`** | `--ap-dur-smooth` / `--ap-ease-smooth` | Critically damped `linear()` ($\zeta = 1$) | `240 ms` | `320 ms` | Large floating panels & drawers enter (Overview Panel, Apogee Console `.ap-rail`, Omni Viewer sheets) |
| **`exit-fast`** | `--ap-dur-exit-fast` / `--ap-ease-exit` | `cubic-bezier(0.32, 0, 0.24, 1)` | — | `115 ms` | Asymmetric crisp exit for menus, submenus, popovers, tooltips |
| **`exit-panel`** | `--ap-dur-exit-panel` / `--ap-ease-exit` | `cubic-bezier(0.32, 0, 0.24, 1)` | — | `165 ms` | Asymmetric exit for Overview Panel, Console `.ap-rail`, drawers |
| **`stagger`** | `--ap-stagger-step` / `--ap-stagger-cap` | Deterministic linear cap | — | `18 ms` / item, **`90 ms` hard cap** | Newly mounted finite rows/lists (never delays unbounded lists) |

### 6.3 Backdrop-Root-Free Soft Glass Motion Contract & Interaction Rules
1. **Transform-Only Glass Hosts**: Any Soft Glass `leaf-plate` host or ancestor wrapper MUST stay locked at `opacity: 1; will-change: auto` and animate compositor `transform` only. Synchronized opacity fades forward strictly onto direct non-nested children (glass plate + local point-light + inner content, excluding DOM-child submenu hosts). Never apply `filter: blur(...)` or host `opacity < 1` during popup/drawer motion.
2. **Uniform Optical Scaling & Origin Continuity**: Floating popups use uniform `scale(0.975)` (never non-uniform `scaleY(0.95)` / `scaleX(0.95)` squashing) paired with a 5–8 px glide from their anchor `side` (`top | bottom | left | right | top-right`), and never overwrite inline Floating UI / Base UI positioning transforms.
3. **Asymmetric Exit & Immediate Pointer Release**: Exits run ~2× faster than entrances (`115 ms` overlay / `165 ms` panel), immediately set `pointer-events: none` so clicks pass through at once, and allow interruptible mid-flight reopen without unmounting or rebuilding SVG `<filter>` graphs.
4. **Anchor Trigger Restraint**: Never apply press `scale(...)` to popup/menu/drawer anchor triggers (prevents shifting Floating UI / Base UI anchor rects). Tactile `scale(0.97)` press feedback is reserved exclusively for non-anchor buttons and chips.
5. **Three-Tier `MotionTier` Discipline**:
   - `precision` (default): Full critically-damped springs, uniform origin glides, FLIP morphs, velocity-preserving `SmoothHeight`, magnetic detents, and rolling `tabular-nums`.
   - `reduced` (or OS `prefers-reduced-motion: reduce`): Zero spatial travel, zero scaling, zero FLIP/height interpolation, zero stagger — replaced with restrained `120 ms` opacity crossfades and instant geometry updates.
   - `off`: `0 ms` instant state transitions everywhere; Soft Glass point-light suspended (`0 FPS`).

---

## 7. Clean-Room MIT & Permissive Ecosystem References

All references below serve strictly as conceptual inspiration for our 100% clean-room MIT implementation (never copy GPL-3.0/GPLv2 or proprietary code/assets):
- **Motion Physics & Choreography Concepts**: Apple WWDC18 Fluid Interfaces (`UISpringTimingParameters` perceptual duration + `bounce = 0` model), CSS `linear()` critically-damped spring compilation (MIT `kvin.me/css-springs` / Motion concepts), Emil Kowalski (`animations.dev` / Vaul / Sonner asymmetric exit & restraint concepts), `uiarc.dev` (conceptual cause-and-effect motion discipline, magnetic detent & shared-indicator choreography — 100% clean-room MIT implementation).
- **Color Science**: Oklab/OKLCH perceptual color space (Björn Ottosson, public domain/MIT), Google Material Color Utilities tonal separation concepts (Apache-2.0), `wallust` (MIT), Radix Colors 12-step semantic scale (MIT).
- **Restrained Workspace Palettes, Character Ripple & Aurora Moods**: `Nwflower/dsh-claude-style` (MIT — warm charcoal/parchment restraint, 2D damped wave equation & WebGL2 glyph-atlas character ripple concept), `0DNANCY/agy-claude-style` (MIT — dark-atmospheric cloud valley floor & click-ripple tuning), `hippone/dsh-aurora-background` (MIT — switchable dark/light aurora mood presets & drift toggle concept), Flexoki / Vesper / Catppuccin / Rosé Pine (MIT).
- **Antigravity Native Light Reference**: Google Antigravity's native onboarding ambient light & anti-banded glow field (100% clean-room implementation).
- **Typography**: Maple Mono (OFL-1.1), Noto Sans/Serif CJK (OFL-1.1), Instrument Serif (OFL-1.1), Crimson Pro (OFL-1.1).
- **Interactive Micro-Moments & Workbench Concepts**: `LLYSH-HANNARI/antigravity-Codex-Claude-effort-slider`, `Microqian2th/dsh-codex-effort-slider`, `mobius/dsh-performance-slider`, `ATtacK030130/antigrative-dashboard`, `yiheng8023/antigravity-chinese`, `wp3171216237/dsh-TUI`, `claudenoshujin/claude-web`.
