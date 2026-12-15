# Apogee (远地点) Visual Design System

> **Aesthetic Direction: Orbital Precision / Architectural Editorial**
> Anti-pattern explicitly rejected: *nested rounded cards inside rounded cards with glowing double borders*.

---

## 1. Structural Geometry Rules

1. **Hairline Architecture, Not Box Nesting**:
   - Separate sections with crisp `1px solid var(--apogee-border-hairline)` horizontal/vertical dividers on a flat surface rather than wrapping every group in a rounded card box.
   - Maximum **1 level** of surface elevation inside any panel (`surface-0` base rail → `surface-1` active control/hover). Never nest card-in-card.
2. **Disciplined Radii**:
   - Structural rails, drawers, splitters, section dividers: **`0px`**.
   - Buttons, toggles, segmented tabs, inputs: **`2px` – `4px`** (crisp machined chamfers).
   - Outer floating popovers / command palettes: **`6px`** maximum.
3. **Typography & Data Precision**:
   - All telemetry numbers (tokens, quota %, latency, RSS, FPS) MUST use `font-variant-numeric: tabular-nums` and monospace accent labels.
   - Section eyebrows use `10px`–`11px`, uppercase, `+0.08em` tracking, muted ink — zero emoji spam in chrome headers.

## 2. Four Curated Palettes

| Palette ID | Tone | Surface 0 (Rail) | Surface 1 (Canvas) | Primary Accent | Hairline |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `zenith-dark` | Cool obsidian ink | `#090A0D` | `#0E1015` | `#5B8CFF` | `rgba(255,255,255,0.08)` |
| `graphite-warm` | Neutral carbon | `#111110` | `#161614` | `#D99B52` | `rgba(255,255,255,0.085)` |
| `alabaster-light` | Architectural paper | `#EDEBE6` | `#F6F5F0` | `#2D5BFF` | `rgba(18,20,24,0.09)` |
| `porcelain-cool` | Crisp daylight slate | `#E9EEF5` | `#F5F8FC` | `#2463EB` | `rgba(15,23,42,0.09)` |

## 3. Sidebar Frosted Glass Over Full-Bleed Wallpaper

- **Sidebar container** is the **sole glass plane**: translucent tinted backing (`--apogee-sidebar-glass-bg`), crisp `1px` right hairline separating it from the reading canvas, subtle inner top highlight (`rgba(255,255,255,0.06)` in dark mode).
- **Reading canvas** uses a clean, uniform alpha scrim (`--apogee-canvas-scrim`, default `82%` opacity over wallpaper) with **zero `backdrop-filter`** so text legibility remains WCAG AAA and scrolling stays locked at native display refresh rate.
- **Apogee Console** slides flush from the right edge (`0px` outer radius on docked edge, `1px` left hairline, `340px`–`480px` resizable) inside an isolated Shadow DOM root.
