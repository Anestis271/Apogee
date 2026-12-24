export type SoftGlassPresetName =
  | 'soft-glass-default'
  | 'ide-dark-card'
  | 'ide-popover'
  | 'ide-bubble';

export interface SoftGlassParams {
  // Blur, Ambient Scatter & Vibrancy
  blurRadius: number;
  ambientScatterMix: number;
  ambientScatterRadius: number;
  linearLight: boolean;
  saturation: number;
  brightness: number;
  contrast: number;

  // Soft Frost Lift & Tint
  frostLift: number;
  frostGamma: number;
  tintColor: string;
  tintOpacity: number;

  // Highlight Bloom
  bloomStrength: number;
  bloomThreshold: number;
  bloomRadius: number;

  // Background-Adaptive Luminous Rim
  rimWidth: number;
  rimInnerHaloWidth: number;
  rimSampleBlur: number;
  rimInwardShift: number;
  rimLensingBlur: number;
  rimLensingMix: number;
  rimAmbientMix: number;
  rimBrightness: number;
  rimLift: number;
  rimSaturation: number;
  rimIntensity: number;
  rimDirectionalAngle: number;
  rimDirectionalBias: number;
  rimSpecularBoost: number;

  // Restrained Edge Micro-Refraction
  refractionStrength: number;
  bevelWidth: number;
  chromaticDispersion: number;

  // Surface Finishing & Squircle Geometry
  blueNoiseStrength: number;
  cornerRadius: number;
  squircleExponent: number;
  outerShadowOpacity: number;

  // Backdrop Stage Calibration Parameters (preserved verbatim from Soft Glass core)
  webgpuBlurPasses: number;
  webgpuBlurOffset: number;
  webgpuVibrancy: number;
  webgpuBloomStrength: number;
}

/**
 * Shared calibrated Soft Glass optical core (all 37 non-shape parameters:
 * LinearRGB Multiplicative Wide-Irradiance Transmittance + Grazing-Angle Caustic Rim Lensing).
 * IDE presets inherit 100% identical optical physics and differ only in cornerRadius & squircleExponent.
 */
export const SOFT_GLASS_BASE_OPTICS: Omit<
  SoftGlassParams,
  'cornerRadius' | 'squircleExponent'
> = Object.freeze({
  blurRadius: 15.0,
  ambientScatterMix: 0.8,
  ambientScatterRadius: 140,
  linearLight: false,
  saturation: 1.44,
  brightness: 1.05,
  contrast: 1.0,
  frostLift: 0.102,
  frostGamma: 2.0,
  tintColor: '#ffffff',
  tintOpacity: 0,
  bloomStrength: 0.1,
  bloomThreshold: 0.56,
  bloomRadius: 0,
  rimWidth: 2.02,
  rimInnerHaloWidth: 3.0,
  rimSampleBlur: 6.5,
  rimInwardShift: 125,
  rimLensingBlur: 32,
  rimLensingMix: 0.74,
  rimAmbientMix: 0.16,
  rimBrightness: 1.3,
  rimLift: 0.05,
  rimSaturation: 1.36,
  rimIntensity: 0.96,
  rimDirectionalAngle: 145,
  rimDirectionalBias: 1,
  rimSpecularBoost: 0.34,
  refractionStrength: 185,
  bevelWidth: 24,
  chromaticDispersion: 4.5,
  blueNoiseStrength: 0.008,
  outerShadowOpacity: 0,
  webgpuBlurPasses: 4,
  webgpuBlurOffset: 1.65,
  webgpuVibrancy: 1.35,
  webgpuBloomStrength: 0.32,
});

export const SOFT_GLASS_PRESETS: Record<SoftGlassPresetName, SoftGlassParams> = Object.freeze({
  'soft-glass-default': Object.freeze({
    ...SOFT_GLASS_BASE_OPTICS,
    cornerRadius: 62.1,
    squircleExponent: 2.4,
  }),
  'ide-dark-card': Object.freeze({
    ...SOFT_GLASS_BASE_OPTICS,
    cornerRadius: 20,
    squircleExponent: 3.2,
  }),
  'ide-popover': Object.freeze({
    ...SOFT_GLASS_BASE_OPTICS,
    cornerRadius: 14,
    squircleExponent: 3.0,
  }),
  'ide-bubble': Object.freeze({
    ...SOFT_GLASS_BASE_OPTICS,
    cornerRadius: 18,
    squircleExponent: 3.4,
  }),
});

export interface SoftGlassInsetBox {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export type SoftGlassLPanelOrientation =
  | 'bottom-left'
  | 'bottom-right'
  | 'top-left'
  | 'top-right';

export interface SoftGlassOpenEdges {
  /** Suppress outer glass edge optics along y = 0 (virtually extended past top viewport edge). */
  readonly top?: boolean;
  /** Suppress outer glass edge optics along x = width (virtually extended past right viewport edge). */
  readonly right?: boolean;
  /** Suppress outer glass edge optics along y = height (virtually extended past bottom viewport edge). */
  readonly bottom?: boolean;
  /** Suppress outer glass edge optics along x = 0 (virtually extended past left viewport edge). */
  readonly left?: boolean;
}

export type SoftGlassHexagonOrientation = 'flat-top' | 'pointy-top';

export type SoftGlassShape =
  | {
      kind: 'rect';
      openEdges?: SoftGlassOpenEdges;
    }
  | {
      kind: 'hollow-rect';
      inset: number | SoftGlassInsetBox;
      innerCornerRadius?: number;
    }
  | {
      kind: 'l-panel';
      orientation: SoftGlassLPanelOrientation;
      armWidth: number;
      /**
       * Optional explicit signed pixel width for the vertical arm, bypassing the `(0, 1]`
       * fractional shorthand of `armWidth`. Legal down to `-innerRadius` (the resolved inner
       * fillet radius) when the corresponding outer back edge (`'left'` for `top-left` /
       * `bottom-left`, `'right'` for `top-right` / `bottom-right`) is marked open in
       * `openEdges`, enabling continuous off-screen sidebar + concave fillet collapse.
       */
      readonly armWidthPx?: number;
      armHeight: number;
      innerCornerRadius?: number;
      openEdges?: SoftGlassOpenEdges;
    }
  | {
      kind: 'hexagon';
      /** Flat-top (horizontal top/bottom edges, default) or pointy-top regular hexagon. */
      orientation?: SoftGlassHexagonOrientation;
    };

export interface SoftGlassExcludeRect {
  x: number;
  y: number;
  width: number;
  height: number;
  radius?: number;
}

export interface PointLightOccluderRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export type SoftGlassRefractionMode = 'gpu' | 'displacement';

/**
 * Point-light compositing plane for an attached Soft Glass surface:
 * - `'overlay'` (default): top-level full-viewport dual-layer WebGL2 canvases (`dodgeZIndex` / `overlayZIndex`).
 * - `'root-underlay'`: root-level dual-layer WebGL2 canvases mounted immediately after the surface at
 *   `z-index: -1` (keeps true `color-dodge` + specular rim strictly behind `#root` UI & portals, ideal for Plane 1 Region A).
 * - `'local-underlay'`: per-surface sibling `<canvas>` mounted immediately after a `leaf-plate` element at
 *   `z-index: -1` with `mix-blend-mode: normal` premultiplied hardware-additive blending fed GPU-to-GPU from
 *   a single shared offscreen WebGL2 renderer (strictly behind UI text/icons, zero Backdrop Root isolation,
 *   100% native Chromium DOM stacking occlusion).
 */
export type SoftGlassPointLightLayer = 'overlay' | 'root-underlay' | 'local-underlay';

export interface SurfaceOptions {
  /** Initial preset name (defaults to engine active preset). */
  preset?: SoftGlassPresetName;
  /** Surface-specific parameter overrides merged onto preset/engine defaults. */
  params?: Partial<SoftGlassParams>;
  /** Surface topology (default: { kind: 'rect' }). Supports >180-deg reflex hollow-rect & l-panel shapes. */
  shape?: SoftGlassShape;
  /** Bevel refraction execution path: tight-bounds continuous 360-deg Snell + RGB dispersion ('displacement', default) or legacy cascaded 8-octant shells ('gpu'). */
  refractionMode?: SoftGlassRefractionMode;
  /** Automatically cull backdrop-filter via IntersectionObserver when off-screen. Default: true. */
  viewportCulling?: boolean;
  /** Enable 3D virtual mouse point-light specular bevel & frosted scatter layer. Default: true. */
  pointLight?: boolean;
  /** Point-light compositing plane for this surface. Default: `'overlay'`. */
  pointLightLayer?: SoftGlassPointLightLayer;
  /** Local sub-rectangles masked out from point-light scatter (e.g. embedded opaque media/cutouts). */
  excludeRects?: SoftGlassExcludeRect[];
  /** Apply superellipse / CSG clip-path matching shape, cornerRadius & squircleExponent. Default: true. */
  applySquircleClip?: boolean;
  /**
   * Skip the <=256px downsampled Valve-SDF clip map inside `<filter>` and rely solely on crisp
   * CSS `clip-path: path(...)` (essential for full-window Region A `l-panel`). Default: false.
   */
  skipFilterSdfClip?: boolean;
  /** Apply outer box-shadow derived from outerShadowOpacity. Default: true. */
  applyOuterShadow?: boolean;
  /** Diagnostic toggle: bypass SDF displacement/refraction branch. Default: false. */
  disableDisplacement?: boolean;
  /** Diagnostic toggle: bypass background-adaptive rim branch. Default: false. */
  disableRim?: boolean;
  /** Pixel quantization step for SDF map cache keys (default: 4). */
  sizeQuantization?: number;
  /**
   * Key the `<filter>` deduplication pool on quantized `qW x qH` instead of exact 2-decimal dimensions,
   * enabling variable-height scrolling surfaces (e.g. User Message Bubbles) to share cached filters
   * without synchronous PNG re-encoding churn. Default: false.
   */
  quantizeFilterPool?: boolean;
  /**
   * Enable size-invariant parametric multi-tile SVG `<filter>` packs for zero-PNG live resize
   * (`SmoothHeight` / sash drag). Set to `false` on non-resizing small Tier-2 surfaces (e.g.
   * floating buttons, compact bubbles) to emit compact single-image static masks. Default: true.
   */
  allowParametric?: boolean;
  /**
   * Explicit hint indicating this element is a pure backdrop leaf-plate whose CSS already provides
   * an anti-cull background alpha and whose zero-size layout fallback should defer to its parent.
   * When omitted, falls back to inspecting the legacy `data-apogee-glass-plate="1"` attribute.
   */
  isBackdropPlate?: boolean;
  /** Optional debug label stored in diagnostics. */
  label?: string;
}

export interface SurfaceDiagnostics {
  filterId: string;
  clipPathId: string | null;
  width: number;
  height: number;
  quantizedWidth: number;
  quantizedHeight: number;
  shapeKind: SoftGlassShape['kind'];
  refractionMode: SoftGlassRefractionMode;
  culledByViewport: boolean;
  /** True when the surface uses a zero-PNG parametric invariant-tile full Soft Glass `<filter>`. */
  parametricActive: boolean;
  sharedFilterRefCount: number;
  linearRGB: boolean;
  displacementActive: boolean;
  chromaticDispersionActive: boolean;
  rimActive: boolean;
  bloomActive: boolean;
  blueNoiseActive: boolean;
  squircleClipActive: boolean;
  sdfMapMode: 'data-url' | 'blob-url' | 'none';
  cacheHit: boolean;
  rebuildCount: number;
}

export interface SurfaceGeometryUpdate {
  shape?: SoftGlassShape;
  width?: number;
  height?: number;
}

export interface FilterPoolStats {
  uniqueFilters: number;
  activeSurfaces: number;
  culledSurfaces: number;
}

export interface SurfaceHandle {
  readonly id: string;
  readonly element: HTMLElement;
  updateParams(patch: Partial<SoftGlassParams>): void;
  setOptions(patch: Partial<Omit<SurfaceOptions, 'preset' | 'params'>>): void;
  /** Atomic geometry/shape update using zero-PNG parametric in-place `<filter>` mutation when eligible. */
  updateGeometry(update: SurfaceGeometryUpdate): void;
  /** Zero-reflow position invalidation hook for rAF translate3d dragging. */
  notifyPositionChanged(): void;
  /**
   * Temporarily detaches `backdrop-filter` and releases active `<defs>` refcount while hidden
   * (e.g., hidden floating scroll buttons after fade-out) for strict 0-GPU idle cost, restoring
   * synchronously on `setFilterSuspended(false)`.
   */
  setFilterSuspended(suspended: boolean): void;
  refresh(): void;
  getDiagnostics(): SurfaceDiagnostics;
  dispose(): void;
}

export interface GpuGlassClipRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface GpuGlassEdgeAccent {
  /** Primary optical color infused into the glass bevel & subsurface rim (CSS `#hex` / `rgb()`). */
  color: string;
  /**
   * Normalized clockwise perimeter progress `[0..1]` (`1` = full continuous prism rim, `0` = off).
   * Measured clockwise from `startAngleDeg` around the surface center.
   */
  progress: number;
  /**
   * Start angle in degrees in CSS screen coordinates (`0` = right, `-90` = top, `-120` = top-left
   * flat-top hex vertex; default `-120`).
   */
  startAngleDeg?: number;
  /**
   * Optical rim energy scale `[0..1.5]` (default `1`). Callers can pass a calmer intensity for
   * settled `100%` complete states vs brighter intensity while actively in progress.
   */
  intensity?: number;
  /**
   * Subtle interior subsurface wash opacity `[0..0.25]` blended smoothly inside the glass body
   * before the Branch B bevel rim (default `0`).
   */
  washOpacity?: number;
  /**
   * Optional outward optical micro-bloom opacity `[0..1]` along the outer edge (e.g. selection
   * focus halo without any hard SVG stroke; default `0`).
   */
  outerHaloOpacity?: number;
}

export interface GpuGlassSurfaceDescriptor {
  id: string;
  /** Optional owner group tag (e.g. `'primary'` or authenticated iframe id) for atomic pruning. */
  owner?: string;
  /** Viewport-space bounding rect in CSS px. */
  left: number;
  top: number;
  width: number;
  height: number;
  /** Shape topology (`rect`, `l-panel`, `hexagon`, `hollow-rect`, with optional `openEdges`). */
  shape?: SoftGlassShape;
  cornerRadius?: number;
  squircleExponent?: number;
  /** Optional viewport-space clip rectangle (e.g. Swarm iframe rect + sticky header top, or conversation viewport). */
  clipRect?: GpuGlassClipRect | null;
  /** Optional linear alpha fade span (CSS px) inward from `clipRect.top` (e.g. 28px conversation fade). */
  edgeFadeTopPx?: number;
  /** Optional linear alpha fade span (CSS px) inward from `clipRect.bottom` (e.g. 28px conversation fade). */
  edgeFadeBottomPx?: number;
  /**
   * Optional scroll-container group ID. When set, `top` is treated as unscrolled viewport-aligned
   * coordinate (`rect.top + container.scrollTop`) and shifted by `-scrollGroup.offsetY` at draw time
   * in O(1) without DOM re-measurement.
   */
  scrollGroupId?: string;
  /** Surface opacity multiplier `[0..1]` (default: 1). */
  opacity?: number;
  /** Enable fused 3D virtual cursor point-light on this surface (default: true). */
  pointLight?: boolean;
  /** Ascending draw order (back-to-front; default: 0). */
  zOrder?: number;
  /** Optional surface-local exclude rects (up to 4). */
  excludeRects?: SoftGlassExcludeRect[];
  /**
   * Optional edge-lit optical prism rim infusion (subsurface bevel color + clockwise progress arc
   * + subtle interior wash + outward selection micro-bloom) rendered directly inside the WebGL2
   * Soft Glass fragment shader with zero double-border clash.
   */
  edgeAccent?: GpuGlassEdgeAccent | null;
  /**
   * Optional in-flow `<canvas>` target owned by a scrolling host element (`position: absolute;
   * inset: -6px; z-index: -1; pointer-events: none;`, zero `backdrop-filter`). When provided and
   * connected within the 4096px texture cap, `GpuGlassCompositor` renders this surface at local
   * origin using its true world coordinates for Plane-0 refraction & 3D cursor light, GPU-blits
   * it via `drawImage` into `blitCanvas`, and skips double-drawing it onto the viewport-fixed
   * `#apogee-gpu-glass-canvas`. This welds glass borders, specular rims, 6px micro-bloom, text,
   * and native CSS `mask-image` fades onto the exact same Chromium Compositor scroll layer
   * (`0.000px` jelly lag).
   */
  blitCanvas?: HTMLCanvasElement | null;
  /**
   * Optional host CSS `border-left-width` in CSS px used to align an in-flow `blitCanvas`
   * (`position: absolute`) from the host's padding-box origin onto its border-box origin.
   */
  borderLeftPx?: number;
  /**
   * Optional host CSS `border-top-width` in CSS px used to align an in-flow `blitCanvas`
   * (`position: absolute`) from the host's padding-box origin onto its border-box origin.
   */
  borderTopPx?: number;
  /**
   * When `true`, renders an unblurred, native-DPR pixel-exact Plane-0 Stage passthrough
   * (exact `object-fit: cover` crop, bare `readabilityVeil` opacity blend over `--apogee-zone-b`
   * without `glassVeilRelief`, `pixelated` filtering, and browser-hole cutouts) with `0px` quad
   * pad, zero bevel/rim/blur, and `alpha = 1.0` — ideal for occluding scrolling content beneath
   * sticky headers seamlessly over static, video, or Aurora Ripple stages. Ignored on untrusted
   * sub-panel clamped surfaces.
   */
  rawStagePassthrough?: boolean;
}

export interface GpuGlassStats {
  active: boolean;
  contextLost: boolean;
  surfaceCount: number;
  renderedSurfaces: number;
  pyramidBuilds: number;
  frameRenders: number;
  running: boolean;
  stageKind: string;
  stageSourceReady: boolean;
}

export interface PointLightColorStop {
  angleDeg: number;
  color: string;
}

export type PointLightPresetName =
  | 'pure-white-soft'
  | 'aurora-sectoral'
  | 'prism-sectoral'
  | 'warm-gold-solid'
  | 'ice-cyan-solid';

export interface SoftGlassPointLightConfig {
  enabled: boolean;
  zHeight: number;
  radius: number;
  intensity: number;
  bevelSpecular: number;
  bevelRoughness: number;
  frostedScatter: number;
  rimWidth: number;
  collimation: number;
  orthogonalDim: number;
  volumetricDodge: number;
  colorMode: 'sectoral' | 'solid';
  solidColor: string;
  sectorStops: PointLightColorStop[];
  sectorRotationDeg: number;
  damping: number;
}

export interface PointLightEngineOptions {
  /** Initial 3D virtual point-light configuration or preset (default: 'prism-sectoral'). */
  config?: Partial<SoftGlassPointLightConfig> | PointLightPresetName;
  /** Overlay z-index for the volumetric color-dodge canvas (default: 2147483009). */
  dodgeZIndex?: number;
  /** Overlay z-index for the primary specular hairline rim canvas (default: 2147483010). */
  overlayZIndex?: number;
}

export interface PointLightStats {
  active: boolean;
  visibleLitSurfaces: number;
  currentX: number;
  currentY: number;
  envelope: number;
  fps: number;
  backend: 'webgl2' | 'canvas2d' | 'none';
}

const SOFT_LIGHT_BASE_CONFIG: SoftGlassPointLightConfig = {
  enabled: true,
  zHeight: 96,
  radius: 460,
  intensity: 1.0,
  bevelSpecular: 1.1,
  bevelRoughness: 0.28,
  frostedScatter: 0.62,
  rimWidth: 2.0,
  collimation: 1.2,
  orthogonalDim: 0.18,
  volumetricDodge: 0.85,
  colorMode: 'solid',
  solidColor: '#fffdf7',
  sectorStops: [
    { angleDeg: 0, color: '#7cf7c8' },
    { angleDeg: 90, color: '#64b8ff' },
    { angleDeg: 180, color: '#c48cff' },
    { angleDeg: 270, color: '#ffb36b' },
  ],
  sectorRotationDeg: 0,
  damping: 18,
};

function freezePointLightConfig(cfg: SoftGlassPointLightConfig): SoftGlassPointLightConfig {
  return Object.freeze({
    ...cfg,
    sectorStops: Object.freeze(cfg.sectorStops.map((stop) => Object.freeze({ ...stop }))) as PointLightColorStop[],
  });
}

export const POINT_LIGHT_PRESETS: Record<PointLightPresetName, SoftGlassPointLightConfig> = Object.freeze({
  'pure-white-soft': freezePointLightConfig({
    ...SOFT_LIGHT_BASE_CONFIG,
    sectorStops: SOFT_LIGHT_BASE_CONFIG.sectorStops.map((stop) => ({ ...stop })),
  }),
  'aurora-sectoral': freezePointLightConfig({
    ...SOFT_LIGHT_BASE_CONFIG,
    bevelSpecular: 1.15,
    bevelRoughness: 0.26,
    frostedScatter: 0.56,
    rimWidth: 2.1,
    collimation: 0.8,
    orthogonalDim: 0.12,
    volumetricDodge: 0.8,
    colorMode: 'sectoral',
    sectorStops: SOFT_LIGHT_BASE_CONFIG.sectorStops.map((stop) => ({ ...stop })),
  }),
  'prism-sectoral': freezePointLightConfig({
    ...SOFT_LIGHT_BASE_CONFIG,
    intensity: 1.65,
    bevelSpecular: 1.25,
    bevelRoughness: 0.22,
    frostedScatter: 0.56,
    rimWidth: 2.1,
    collimation: 0.8,
    orthogonalDim: 0.12,
    volumetricDodge: 0.8,
    colorMode: 'sectoral',
    sectorStops: [
      { angleDeg: 0, color: '#ff6b8b' },
      { angleDeg: 60, color: '#ffca64' },
      { angleDeg: 120, color: '#88f27a' },
      { angleDeg: 180, color: '#4de8e0' },
      { angleDeg: 240, color: '#6e9bff' },
      { angleDeg: 300, color: '#d97bff' },
    ],
  }),
  'warm-gold-solid': freezePointLightConfig({
    ...SOFT_LIGHT_BASE_CONFIG,
    bevelSpecular: 1.12,
    bevelRoughness: 0.28,
    frostedScatter: 0.6,
    colorMode: 'solid',
    solidColor: '#fff2d6',
    sectorStops: SOFT_LIGHT_BASE_CONFIG.sectorStops.map((stop) => ({ ...stop })),
  }),
  'ice-cyan-solid': freezePointLightConfig({
    ...SOFT_LIGHT_BASE_CONFIG,
    bevelSpecular: 1.15,
    bevelRoughness: 0.26,
    frostedScatter: 0.58,
    colorMode: 'solid',
    solidColor: '#dcf5ff',
    sectorStops: SOFT_LIGHT_BASE_CONFIG.sectorStops.map((stop) => ({ ...stop })),
  }),
});

/**
 * Default cursor point-light configuration for Apogee: verbatim `POINT_LIGHT_PRESETS['prism-sectoral']`.
 */
export const DEFAULT_POINT_LIGHT_CONFIG: SoftGlassPointLightConfig = freezePointLightConfig({
  ...POINT_LIGHT_PRESETS['prism-sectoral'],
  sectorStops: POINT_LIGHT_PRESETS['prism-sectoral'].sectorStops.map((stop) => ({ ...stop })),
});

type NumericParamKey = Exclude<keyof SoftGlassParams, 'linearLight' | 'tintColor'>;

const NUMERIC_BOUNDS: Record<NumericParamKey, readonly [number, number, boolean?]> = {
  blurRadius: [0, 80],
  ambientScatterMix: [0, 0.92],
  ambientScatterRadius: [0, 260],
  saturation: [0, 3],
  brightness: [0.2, 2.5],
  contrast: [0.2, 2.5],
  frostLift: [0, 0.6],
  frostGamma: [0.5, 6],
  tintOpacity: [0, 1],
  bloomStrength: [0, 1.5],
  bloomThreshold: [0, 1],
  bloomRadius: [0, 96],
  rimWidth: [0, 12],
  rimInnerHaloWidth: [0, 48],
  rimSampleBlur: [0, 32],
  rimInwardShift: [0, 260],
  rimLensingBlur: [2, 80],
  rimLensingMix: [0, 1],
  rimAmbientMix: [0, 1],
  rimBrightness: [0, 3],
  rimLift: [0, 1],
  rimSaturation: [0, 3],
  rimIntensity: [0, 2],
  rimDirectionalAngle: [-360, 360],
  rimDirectionalBias: [0, 1],
  rimSpecularBoost: [0, 1.5],
  refractionStrength: [0, 220],
  bevelWidth: [0, 64],
  chromaticDispersion: [0, 6],
  blueNoiseStrength: [0, 0.12],
  cornerRadius: [0, 200],
  squircleExponent: [2, 8],
  outerShadowOpacity: [0, 1],
  webgpuBlurPasses: [1, 6, true],
  webgpuBlurOffset: [0.25, 5],
  webgpuVibrancy: [0, 3],
  webgpuBloomStrength: [0, 2],
};

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

function clampNumber(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
  integer?: boolean
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  const clamped = Math.min(max, Math.max(min, value));
  return integer ? Math.round(clamped) : clamped;
}

function sanitizeColor(value: unknown, fallback: string): string {
  if (typeof value === 'string' && HEX_COLOR_RE.test(value.trim())) {
    return value.trim().toLowerCase();
  }
  return fallback;
}

export function isSoftGlassPresetName(value: unknown): value is SoftGlassPresetName {
  return (
    value === 'soft-glass-default' ||
    value === 'ide-dark-card' ||
    value === 'ide-popover' ||
    value === 'ide-bubble'
  );
}

export function isPointLightPresetName(value: unknown): value is PointLightPresetName {
  return (
    value === 'pure-white-soft' ||
    value === 'aurora-sectoral' ||
    value === 'prism-sectoral' ||
    value === 'warm-gold-solid' ||
    value === 'ice-cyan-solid'
  );
}

export function clonePointLightConfig(config: SoftGlassPointLightConfig): SoftGlassPointLightConfig {
  return {
    ...config,
    sectorStops: config.sectorStops.map((stop) => ({ ...stop })),
  };
}

export function mergePointLightConfig(
  base: SoftGlassPointLightConfig | PointLightPresetName,
  patch?: Partial<SoftGlassPointLightConfig> | null
): SoftGlassPointLightConfig {
  const source: SoftGlassPointLightConfig =
    typeof base === 'string'
      ? clonePointLightConfig(POINT_LIGHT_PRESETS[base])
      : clonePointLightConfig(base);

  if (!patch) {
    return source;
  }

  const next: SoftGlassPointLightConfig = clonePointLightConfig(source);

  if (typeof patch.enabled === 'boolean') {
    next.enabled = patch.enabled;
  }
  if (patch.colorMode === 'sectoral' || patch.colorMode === 'solid') {
    next.colorMode = patch.colorMode;
  }
  if (patch.solidColor !== undefined) {
    next.solidColor = sanitizeColor(patch.solidColor, source.solidColor);
  }

  next.zHeight = clampNumber(patch.zHeight, source.zHeight, 15, 600);
  next.radius = clampNumber(patch.radius, source.radius, 60, 1600);
  next.intensity = clampNumber(patch.intensity, source.intensity, 0, 4);
  next.bevelSpecular = clampNumber(patch.bevelSpecular, source.bevelSpecular, 0, 5);
  next.bevelRoughness = clampNumber(patch.bevelRoughness, source.bevelRoughness, 0.04, 1);
  next.frostedScatter = clampNumber(patch.frostedScatter, source.frostedScatter, 0, 1.5);
  next.rimWidth = clampNumber(patch.rimWidth, source.rimWidth, 0.6, 8);
  next.collimation = clampNumber(patch.collimation, source.collimation, 0, 1.8);
  next.orthogonalDim = clampNumber(patch.orthogonalDim, source.orthogonalDim, 0, 0.35);
  next.volumetricDodge = clampNumber(patch.volumetricDodge, source.volumetricDodge, 0, 1);
  next.sectorRotationDeg = clampNumber(
    patch.sectorRotationDeg,
    source.sectorRotationDeg,
    -360,
    360
  );
  next.damping = clampNumber(patch.damping, source.damping, 1, 80);

  if (Array.isArray(patch.sectorStops) && patch.sectorStops.length > 0) {
    const validStops: PointLightColorStop[] = [];
    for (const candidate of patch.sectorStops) {
      if (candidate && typeof candidate === 'object') {
        const angle = clampNumber(candidate.angleDeg, 0, -360, 720);
        const color = sanitizeColor(candidate.color, '#ffffff');
        validStops.push({ angleDeg: ((angle % 360) + 360) % 360, color });
      }
    }
    if (validStops.length > 0) {
      validStops.sort((a, b) => a.angleDeg - b.angleDeg);
      next.sectorStops = validStops;
    }
  }

  return next;
}

export function mergeSoftGlassParams(
  base: SoftGlassParams | SoftGlassPresetName,
  patch?: Partial<SoftGlassParams> | null
): SoftGlassParams {
  const source: SoftGlassParams =
    typeof base === 'string' ? { ...SOFT_GLASS_PRESETS[base] } : { ...base };

  if (!patch) {
    return source;
  }

  const next: SoftGlassParams = { ...source };

  if (typeof patch.linearLight === 'boolean') {
    next.linearLight = patch.linearLight;
  }
  if (patch.tintColor !== undefined) {
    next.tintColor = sanitizeColor(patch.tintColor, source.tintColor);
  }

  const numericKeys = Object.keys(NUMERIC_BOUNDS) as NumericParamKey[];
  for (const key of numericKeys) {
    if (patch[key] !== undefined) {
      const [min, max, integer] = NUMERIC_BOUNDS[key];
      next[key] = clampNumber(patch[key], source[key], min, max, integer);
    }
  }

  return next;
}

export function serializeSoftGlassParams(params: SoftGlassParams, pretty = true): string {
  const sanitized = mergeSoftGlassParams(SOFT_GLASS_PRESETS['soft-glass-default'], params);
  return JSON.stringify(sanitized, null, pretty ? 2 : 0);
}

export function parseSoftGlassParams(
  json: string,
  base: SoftGlassParams | SoftGlassPresetName = 'soft-glass-default'
): SoftGlassParams {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid SoftGlassParams JSON: ${message}`);
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('SoftGlassParams JSON must be a plain object');
  }

  const candidate = parsed as Partial<SoftGlassParams> & {
    preset?: unknown;
    params?: unknown;
  };

  // Support both raw SoftGlassParams objects and { preset, params } envelopes
  const baseParams = isSoftGlassPresetName(candidate.preset)
    ? SOFT_GLASS_PRESETS[candidate.preset]
    : base;
  const patchObj =
    candidate.params && typeof candidate.params === 'object' && !Array.isArray(candidate.params)
      ? (candidate.params as Partial<SoftGlassParams>)
      : candidate;

  return mergeSoftGlassParams(baseParams, patchObj);
}
