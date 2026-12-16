# Apogee (远地点) Visual Design System

> **English** | [简体中文](./DESIGN_SYSTEM.zh-CN.md)
>
> **Aesthetic Direction: Native Geometry Inheritance + Elevated Optics & Materiality**
> Preserve Antigravity's native geometry (radii, sizing, padding, layout rhythm) while elevating **Palette**, **Stage Background**, **Three-Tier Materiality**, **Finish**, and **Typography** — restrained in everyday use (90%), quietly delightful at intentional touchpoints (10%).
>
> **Implementation Status**: This document is the authoritative **target visual specification** for Milestones 1–3. Individual sections are tagged `[Implemented]` or `[Planned M1/M2/M3]` so readers and agents never mistake target specs for current Milestone 0 scaffold code.

---

## 1. Core Design Principles `[Planned M1]`

1. **Native Geometry Inheritance (Do Not Break Host Geometry)**:
   - Apogee **never** flattens, distorts, or overrides Antigravity's structural geometry (`border-radius`, control heights, spacing scale, recessed inset corners, or layout flow).
   - Every Apogee-injected surface (`Apogee Console`, `Effort Slider`, `Telemetry HUD`, `Omni Viewer`, etc.) MUST mirror Antigravity's native geometry tokens (panel/card/button radii, font scale, control heights, spacing cadence) via `HostAdapter` token sampling with calibrated static fallbacks so all extensions feel first-party.
   - **Native-Embedded Titlebar Trigger**: `Apogee Console` embeds a single-letter `A` icon button (`-webkit-app-region: no-drag`, matching native `28×28px` circular titlebar button geometry) directly into Antigravity's titlebar action group (rightmost beside `⋮` / Overview toggle, persisting on New Conversation), while the Console drawer itself stays isolated inside Shadow DOM.
2. **Restrained 90% / Signature 10% Rhythm**:
   - **90% Quiet Architecture**: Low-chroma tonal surfaces, crisp subtle separation, WCAG 2.1 AA/AAA text legibility, zero neon marquees, zero rainbow glowing borders, and zero distracting ambient noise over reading surfaces.
   - **10% Intentional Micro-Moments**: Expressive delight is reserved for active user interactions — tactile spring detents and short-arc OKLCH gradient feedback on the **Reasoning Effort Slider** (with a brief restrained pulse at Max/Ultrathink), **Smooth Caret**, subtle **Streaming Ink Fade**, and an optional **Pixel Companion** that sleeps at `0 FPS` during generation.
3. **Four Optical Control Dimensions**:
   - **Palette (配色)**: Curated low-fatigue dark/light palettes plus adaptive background-derived OKLCH themes.
   - **Stage (背景)**: Full-window background media & procedural optical canvases governed by `PerfGovernor`.
   - **Material (材质)**: Three-tier opacity & blur hierarchy separating the recessed content well (Zone A) and outer chrome shell (Zone B) via geometrically mutually exclusive backdrops, topped by unified elevated surface & card glass (Zone C).
   - **Finish (质感)**: Bounded, low-cost surface refinement — `1px` refractive top/inner hairline highlight (`rgba(255,255,255,0.06)` dark / `rgba(255,255,255,0.55)` light), optional static micro-grain overlay (`<= 2%` opacity, zero runtime GPU redraw), and disciplined single-step elevation contrast over translucent stages.

---

## 2. Three-Tier Materiality Model `[M1 — Extending Dual-Zone Materiality]`

The full-bleed **Stage (Plane 0)** spans `100vw × 100vh` across the entire window. Above it, Antigravity's workspace is structured into **three independently tunable material tiers** — two geometrically mutually exclusive Plane-1 backdrops (**Zone A** and **Zone B**) plus a unified Plane-2 elevated surface tier (**Zone C**), stored together in `DualZoneMaterialConfig` (`theme.material`) for backward compatibility:

| Zone / Tier | Workspace Coverage | Native Dark Baseline | Independent Controls |
| :--- | :--- | :--- | :--- |
| **Zone A — Canvas Well (内容深池区)** | Recessed inset content area: primary conversation viewport (including composer dock surround & Welcome/New Conversation sheet) and right-sidecar panes (both plugin `sub-panel` iframes such as Swarm UI and native React sidecar tabs such as `Review`, `Open File`, `Terminal`, `Browser`, `Plugins`, `Background Tasks`, and subagent views); supports single-rect or seamlessly merged adjacent multi-rect unions | Pure black recessed surface with per-corner native outer radii | `wellOpacity` (`0.0`–`1.0`) + `wellBlurPx` (`0px`–`48px`) |
| **Zone B — Chrome Shell (壳体框架区)** | Outer structural chrome frame: top titlebar, left navigation sidebar, and chrome rails (with structural host chrome patches such as `bg-sidebar` sticky headers and `shell-canvas` button strips transparentized for continuous glass) | Charcoal grey outer frame | `shellOpacity` (`0.0`–`1.0`) + `shellBlurPx` (`0px`–`48px`) |
| **Zone C — Elevated Surfaces & Cards (高层表面与卡片区)** | Floating elevated UI surfaces across Plane 2 and mirrored `sub-panel` stylesheets: Prompt Composer card, Swarm UI overview/thread cards, sidebar prominent pills & active rows, user chat bubbles & compact cards, popovers/modals, and Apogee Console rail | Elevated tonal cards & floating interactive surfaces | `surfaceOpacity` (`0.0`–`1.0`, default `0.72`) + `surfaceBlurPx` (`0px`–`48px`, default `12px`) |

### Rendering Physics & Translucent Layer Discipline
- **Geometrically Mutually Exclusive Plane-1 Backdrops & Seamless Edge Merging (Zero Double-Blur, Zero Phantom Seam Corners)**: `#apogee-plane-shell` (Zone B) and `#apogee-plane-well` (Zone A) MUST NOT overlap. `#apogee-plane-shell` cuts out the Zone A geometry via `clip-path: path(evenodd, ...)` or an inverse SVG mask so `wellBlurPx < shellBlurPx` and `wellOpacity < shellOpacity` work with 100% independence. Each Zone A pane samples its actual **per-corner native radii** (`tl`/`tr`/`br`/`bl`); flush adjacent Zone A panes (e.g., conversation viewport + right sidecar) merge seamlessly along their shared edge (zeroing touching inner-seam corners) so true outer corners retain Antigravity's native radii with **zero phantom concave seam corners**. On fractional Windows DPI scaling (`125%`/`150%`/`175%`), mitigate anti-aliased edge seams with a subtle `0.5px` bleed or host `1px` hairline border overlap.
- **Seamless Zone B Chrome & Unified Zone C Elevated Surfaces**: While a stage is active, opaque structural chrome patches (`bg-sidebar` sticky/project headers, `shell-canvas` button strips) are transparentized so Zone B frosted glass stays uniform across the sidebar and titlebar. Floating elevated surfaces in Plane 2 — including the Prompt Composer card (which floats above the Zone A composer dock surround rather than relying on Plane 1 behind scrolling text), Swarm UI overview/thread cards (`sub-panel`), sidebar prominent pills/active rows, user chat bubbles, popovers/modals, and the Apogee Console rail — unify under Zone C (`surfaceOpacity` + `surfaceBlurPx`, stored in `DualZoneMaterialConfig` / `theme.material` with backward-compatible defaults `0.72` / `12`).
- **Zero-Jank Blur, Anti-Nesting & Budgeted Bubble Blur Policy**:
  - **Hard Ban on Scroll-Container / Mass-List Blur**: Never apply live `backdrop-filter` onto scrolling conversation containers or full lists of dozens of elements.
  - **Anti-Nesting & Budgeted Bubble Blur**: In Antigravity, assistant replies sit flat on Zone A and only a small visible subset (typically 1–4 user bubbles / compact cards) carry Zone C card surfaces. Live `surfaceBlurPx` on Zone C cards and user bubbles is permitted **ONLY** when Plane 1 (`#apogee-plane-well`) avoids nested live `backdrop-filter` — either `wellBlurPx === 0` completely removes Plane 1 `backdrop-filter` (`backdrop-filter: none`), or Milestone 2 pre-baked/downsampled blur handles Plane 1. Under `BlurStrategy::Flat` or `surfaceBlurPx === 0`, Zone C surfaces omit `backdrop-filter` and degrade cleanly to a pure `surfaceOpacity` translucent tint.
  - Both `#apogee-plane-shell` and `#apogee-plane-well` sit as direct siblings of `#apogee-bg-stage` with NO intervening `contain: paint` / `isolation: isolate` Backdrop-Root wrapper, synchronized to live viewport coordinates via `DomEventHub` (`ResizeObserver` + rAF `getBoundingClientRect()` + `window.resize`).
  - If Zone A DOM slots cannot be resolved after a host update, degrade gracefully to a single full-window Zone B plane rather than rendering a misaligned cutout.
  - For blur rendering modes: static images support one-shot pre-blur; dynamic stages support **GPU-to-GPU downsampled canvas blur** (e.g. `160×90` `drawImage()` with zero CPU `getImageData` readbacks + CSS blur), benchmarked **`decoupled-backdrop`**, or **`flat`** (`0px` blur).

---

## 3. Full-Bleed Stage Sources `[Static/Video Stub; Glow/Ripple/WE Planned M2]`

All Stage sources live exclusively in **Plane 0 (`#apogee-bg-stage`)** and obey `PerfGovernor` `0 FPS` suspension during `streaming`, `scrolling`, `blurred`, and `hidden` (enabled by default):

1. **None**: Clean solid/tonal palette surfaces (zero stage overhead).
2. **Static Image**: Local image served via constant-memory streaming `/media/file`.
3. **Video Loop**: Local MP4/WebM/AV1 via HTTP `206 Range` hardware decode.
4. **Wallpaper Engine (Video Pass-Through / Scene Capture Bake / Live Capture)**: Steam Workshop scanning (`431960`); WE Video wallpapers stream/remux directly, while WE Scene (`.pkg`) wallpapers capture frames via OS capture (`windows-rs` WGC / `linux-wallpaperengine`) and encode a cross-faded loop using user-installed `ffmpeg` (`PATH`) or OS native hardware encoders (never bundling GPL `ffmpeg`). Native WE is unavailable on macOS (macOS uses local Static/Video/Procedural stages).
5. **Onboarding Ambient Glow (原生引导页光效)**: 100% clean-room atmospheric light & anti-banded tonal wave inspired by **Google Antigravity's native onboarding screen** (zero GPL code or assets copied). Rendered via a minimal low-frequency canvas/worker stage that freezes cleanly at `0 FPS` when busy.
6. **Character Sea Ripple (字符海波纹)**: 100% clean-room `OffscreenCanvas` typographic/ASCII wave-ripple field inspired by MIT **`Nwflower/dsh-claude-style`**, rendered in muted low-contrast glyphs aligned to the active palette accent and immediately paused at `0 FPS` during activity.

---

## 4. Color System & Adaptive OKLCH Palette Engine `[Presets M1; Auto M2]`

### 4.1 Curated Built-In Presets
All presets satisfy Zone A/B perceptual lightness separation, automatic dark/light pairing when `followHostScheme` is enabled, and **WCAG 2.1 AA (`>= 4.5:1`)** contrast on accent buttons via explicit `--apogee-on-accent` foreground tokens:

| Palette ID | Tone | Zone A (Canvas Well) | Zone B (Chrome Shell) | Primary Accent | On-Accent Ink | Hairline |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `zenith-dark` | Cool obsidian ink | `#090A0D` ($L\approx0.144$) | `#12141A` ($L\approx0.193$) | `#5B8CFF` | `#090A0D` | `rgba(255,255,255,0.08)` |
| `graphite-warm` | Restrained warm carbon | `#0C0C0B` ($L\approx0.145$) | `#171614` ($L\approx0.201$) | `#D99B52` | `#0C0C0B` | `rgba(255,255,255,0.085)` |
| `alabaster-light` | Archival warm paper | `#FAF9F5` ($L\approx0.982$) | `#EEECE6` ($L\approx0.944$) | `#2D5BFF` | `#FFFFFF` | `rgba(18,20,24,0.09)` |
| `porcelain-cool` | Crisp daylight slate | `#F7FAFE` ($L\approx0.985$) | `#E9EEF5` ($L\approx0.946$) | `#2463EB` | `#FFFFFF` | `rgba(15,23,42,0.09)` |

### 4.2 Adaptive Background Palette & Gradient Engine (`Auto from Stage`) `[Planned M2]`
To derive restrained, high-legibility themes and subtle gradients from static wallpapers, videos, or live scenes without garish neon artifacts or main-thread stalls:

- **Zero Renderer Pixel Readbacks**: All sampling and quantization executes inside the out-of-process `apogee-wallpaper` Rust worker using a lean clean-room **pure-Rust Oklab/OKLCH** implementation (`< 0.3 ms` on `64×64` thumbnails, zero heavy external color crate stack):
  - *Static image*: One-shot `64×64` downsample on load (`< 1 ms`).
  - *Video / WE Baked Loop*: Sample 5–8 evenly spaced `64×64` keyframes once during bake/load and cache the derived palette JSON (`0` runtime pixel reads during playback).
  - *WE Live Capture (opt-in)*: Low-frequency `2–3 s` sample strictly while `PerfGovernor === 'active'`, gated by a perceptual ΔE hysteresis threshold.
  - *Procedural Stages (#5 Onboarding Glow / #6 Character Sea Ripple)*: Skip pixel sampling to prevent circular color dependencies; pair with the user's selected curated palette or the stage's static seed hue.
- **Pure OKLCH Mapping, Gamut Clamping & Contrast Verification**:
  - Extract 1 primary seed hue ($H_1$) and 1 companion hue ($H_2$) in Oklab, discarding extreme shadows, blown highlights, and near-achromatic noise. For monochrome/grayscale wallpapers (zero chromatic clusters), deterministically fall back to neutral chroma ($C = 0$) with the active baseline preset's accent hue.
  - **Dual Light/Dark Output**: `apogee-wallpaper` emits BOTH `dark` and `light` validated token sets in a single `AdaptivePalette` payload so frontend `followHostScheme` switching is instant (`0 ms`).
  - **Strict Corridors + Mandatory sRGB Gamut Mapping**: Raw extracted colors are never painted directly. Every generated OKLCH color MUST be gamut-mapped into sRGB by reducing chroma $C \le C_{\max}(L, H)$ (preserving hue $H$ and lightness $L$):
    - **Dark Mode**: Zone A tinted charcoal ($L \in [0.12, 0.15],\; C \le 0.012$), Zone B lifted shell ($L \in [0.17, 0.21],\; C \le 0.016$), Accent target $L \approx 0.68,\; C \le \min(0.15, C_{\max})$.
    - **Light Mode**: Zone A ($L \in [0.96, 0.985],\; C \le 0.008$), Zone B ($L \in [0.93, 0.955],\; C \le 0.012$), Accent target $L \approx 0.50,\; C \le \min(0.15, C_{\max})$.
    - **Contrast Guarantee**: Dynamically select `--apogee-on-accent` (dark ink vs `#FFFFFF`) and adjust Accent $L$ until Accent-on-ZoneA and On-Accent-on-Accent both satisfy **WCAG 2.1 `>= 4.5:1`** (especially critical for yellow/cyan hues).
  - **Short-Arc OKLCH Gradients**: Gradients for intentional micro-moments (Effort Slider track, Horizon Aura, focus highlights) interpolate in OKLCH space ($H_1 \to H_2$ or $H_1 \to H_1 + 28^\circ$).
  - **No `:root` Variable Animation Storm**: Never animate `:root` CSS custom properties with `@property` over `1.5s–2.5s` (which triggers 120–360 Hz full-DOM style recalc). Apply live palette updates discretely after ΔE hysteresis, limiting smooth transitions strictly to Plane 1 backdrop surfaces.

---

## 5. Typography & Variable Font (VF) Specification `[UI-Kit Mono Updated; Full Stack Planned M1]`

On Windows, native Antigravity uses **Google Sans** for Latin UI text while CJK glyphs fall back to **Microsoft YaHei (微软雅黑)**, causing metric and weight mismatch. Apogee defines a clean, platform-aware, offline-first font hierarchy (**Variable Font / VF builds preferred whenever available**):

| Role | Font Family Stack (Priority Order) | Platform & Status |
| :--- | :--- | :--- |
| **Primary UI & Chat Sans** | **Windows / Linux**: `'Google Sans', 'Google Sans Text', 'Noto Sans SC', 'Noto Sans CJK SC', system-ui, sans-serif`<br>**macOS**: `'Google Sans', 'Google Sans Text', -apple-system, 'PingFang SC', system-ui, sans-serif` | **Active target (M1)**. Supplements **Noto Sans SC / CJK (VF preferred)** on Win/Linux to eliminate Microsoft YaHei fallback; **preserves native `PingFang SC` on macOS** without overriding it. |
| **Monospace & Telemetry** | `'Maple Mono', 'Maple Mono NF CN', 'JetBrains Mono', 'Cascadia Code', ui-monospace, SFMono-Regular, monospace` | **Active default**. Prefers **Maple Mono** (VF/NF CN preferred), falling back cleanly to JetBrains Mono / Cascadia Code / system monospace. Mandatory `font-variant-numeric: tabular-nums` on all numeric telemetry. |
| **CJK Serif (Reserved)** | `'Noto Serif SC', 'Noto Serif CJK SC', serif` | **Reserved** for upcoming editorial / reading surfaces (VF preferred). |
| **Latin Display Serif (Reserved)** | `'Instrument Serif', 'Noto Serif SC', Georgia, serif` | **Reserved** for display headings (e.g., Home Dashboard headers). Inactive in default chrome today. |
| **Latin Editorial Body Serif (Reserved)** | `'Crimson Pro', 'Noto Serif SC', Georgia, serif` | **Reserved** (VF preferred) for long-form editorial reading / pull quotes. Inactive in default chrome today. |

### Offline Font Delivery Rules `[Planned M1/M2]`
- **Never embed CJK VF fonts via `rust-embed`**: `Noto Sans SC` / `Noto Serif SC` VF WOFF2 files are 8–16 MB each and would blow past `apogee-daemon`'s `8–15 MB RSS` and compact binary budget.
- **Prefer OS-installed VF fonts first** (avoiding `local()` weight mismatches on static Windows installs via explicit weight descriptors).
- **Optional External Local Font Directory**: Serve user-placed offline WOFF2 VF bundles from `~/.config/apogee/fonts/` (`%APPDATA%\Apogee\fonts\`) via a dedicated constant-memory streaming `/fonts/*` route with pre-computed ETag caching — **zero external CDN calls**.
- **CSP-Safe Loading**: Load optional local fonts via `fetch()` (with `X-Apogee-Token` header) → `ArrayBuffer` → `new FontFace(...)` + `document.fonts.add(...)` so font loading works cleanly even under strict `font-src` CSP and never busts browser caches with rotating `?token=` query strings in static CSS.

---

## 6. Clean-Room MIT & Permissive Ecosystem References

All references below serve strictly as conceptual inspiration for our 100% clean-room MIT implementation (never copy GPL-3.0/GPLv2 code or assets):
- **Color Science**: Oklab/OKLCH perceptual color space (Björn Ottosson, public domain/MIT), Google Material Color Utilities tonal separation concepts (Apache-2.0), `wallust` (MIT), Radix Colors 12-step semantic scale (MIT).
- **Restrained Workspace Palettes & Stage Ripples**: `Nwflower/dsh-claude-style` (MIT — warm charcoal/parchment restraint & character sea ripple concept), `0DNANCY/agy-claude-style` (MIT), Flexoki / Vesper / Catppuccin / Rosé Pine (MIT).
- **Antigravity Native Light Reference**: Google Antigravity's native onboarding ambient light & anti-banded glow field (100% clean-room implementation).
- **Typography**: Maple Mono (OFL-1.1), Noto Sans/Serif CJK (OFL-1.1), Instrument Serif (OFL-1.1), Crimson Pro (OFL-1.1).
- **Interactive Micro-Moments & Workbench Concepts**: `LLYSH-HANNARI/antigravity-Codex-Claude-effort-slider`, `Microqian2th/dsh-codex-effort-slider`, `mobius/dsh-performance-slider`, `ATtacK030130/antigrative-dashboard`, `yiheng8023/antigravity-chinese`, `wp3171216237/dsh-TUI`, `claudenoshujin/claude-web`.
