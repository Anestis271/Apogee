/**
 * Procedural Signed Distance Field (SDF) optical maps, >180-deg reflex-corner CSG
 * geometry (hollow-rect "回" & l-panel), 3D bevel normal buffers, and continuous
 * squircle clip-paths for the Soft Glass Chromium optical engine.
 *
 * Strictly uses offscreen canvas createImageData / putImageData -> toDataURL/toBlob
 * and typed Uint8Array buffers (zero canvas readback, zero HTML/SVG string parsing).
 */

import type {
  SoftGlassExcludeRect,
  SoftGlassInsetBox,
  SoftGlassLPanelOrientation,
  SoftGlassShape,
} from './types';

export type SdfMapEncodingMode = 'data-url' | 'blob-url';

export interface SdfEvalResult {
  /** Signed Euclidean-normalized distance in px (< 0 inside glass, 0 on boundary, > 0 outside/hole). */
  distance: number;
  /** Unit outward normal X component (pointing out of glass into surrounding space / hole). */
  nx: number;
  /** Unit outward normal Y component (pointing out of glass into surrounding space / hole). */
  ny: number;
}

export interface RimMapParams {
  width: number;
  height: number;
  cornerRadius: number;
  squircleExponent: number;
  rimWidth: number;
  rimInnerHaloWidth: number;
  rimDirectionalAngle: number;
  rimDirectionalBias: number;
  shape?: SoftGlassShape;
  /** Hold full rim peak plateau out past depth=0 so final silhouette clip cuts cleanly without a dark crust. Default: true. */
  dilateOuterEdge?: boolean;
}

export interface SpecularMapParams {
  width: number;
  height: number;
  cornerRadius: number;
  squircleExponent: number;
  rimWidth: number;
  rimDirectionalAngle: number;
  rimDirectionalBias: number;
  shape?: SoftGlassShape;
  /** Hold full specular peak plateau out past depth=0 so final silhouette clip cuts cleanly without a dark crust. Default: true. */
  dilateOuterEdge?: boolean;
}

export interface NineSliceRimProxyParams {
  cornerRadius: number;
  squircleExponent: number;
  rimWidth: number;
  rimInnerHaloWidth: number;
  rimDirectionalAngle: number;
  rimDirectionalBias: number;
  dilateOuterEdge?: boolean;
}

export interface NineSliceRimProxyLookupResult {
  rimUrl: string;
  specUrl: string;
  slicePx: number;
  sizePx: number;
  cacheHit: boolean;
}

export interface ClipSdfMapParams {
  width: number;
  height: number;
  cornerRadius: number;
  squircleExponent: number;
  shape?: SoftGlassShape;
}

export interface ClipSdfLookupResult {
  url: string;
  /** Half-span of the encoded linear SDF band in CSS px (depth in [-sdfRangePx, +sdfRangePx]). */
  sdfRangePx: number;
  /** Exact normalized Alpha value corresponding to depth === 0 (128 / 255). */
  zeroLevel: number;
  cacheHit: boolean;
}

export interface DisplacementMapParams {
  width: number;
  height: number;
  cornerRadius: number;
  squircleExponent: number;
  bevelWidth: number;
  effectiveScale?: number;
  chromaticDispersion?: number;
  shape?: SoftGlassShape;
}

export interface GpuRefractionMapParams {
  width: number;
  height: number;
  guardPad: number;
  cornerRadius: number;
  squircleExponent: number;
  bevelWidth: number;
  effectiveScale: number;
  chromaticDispersion: number;
  shape?: SoftGlassShape;
}

export interface GpuOctantTapResult {
  octant: number;
  url: string;
  /** Offset dx in userSpaceOnUse (-cos(theta) * shellPx) */
  dx: number;
  /** Offset dy in userSpaceOnUse (-sin(theta) * shellPx) */
  dy: number;
  /** Tight sub-image rect in quantized (qW x qH) logical space */
  qx: number;
  qy: number;
  qw: number;
  qh: number;
}

export interface ResolvedOpenEdges {
  top: boolean;
  right: boolean;
  bottom: boolean;
  left: boolean;
  any: boolean;
  allOuter: boolean;
}

export interface SdfMaskTileResult {
  url: string;
  /** Tile origin X in quantized (qW x qH) logical space */
  x: number;
  /** Tile origin Y in quantized (qW x qH) logical space */
  y: number;
  /** Tile width in quantized (qW x qH) logical space */
  width: number;
  /** Tile height in quantized (qW x qH) logical space */
  height: number;
}

export interface GpuRefractionShellResult {
  shiftPx: number;
  /** Tight-cropped alpha-direct octant tap PNGs (RGB=255, weight in Alpha) in ascending octant order 0..7 */
  taps: GpuOctantTapResult[];
  /** Alpha-direct post-blur bevel isolation mask for this shell over (0, 0, width, height) */
  postMaskUrl: string;
  /** Optional disjoint 1:1 edge tiles (combined additively via arithmetic k2=1,k3=1) when decomposed. */
  postMaskTiles?: SdfMaskTileResult[];
}

export interface GpuRefractionLookupResult {
  /** Ascending-shift undiluted GPU refraction shells (1..4 shells), cascaded via source-over. */
  shells: GpuRefractionShellResult[];
  paddedWidth: number;
  paddedHeight: number;
  guardPad: number;
  cacheHit: boolean;
}

export interface RimLensingMapParams {
  width: number;
  height: number;
  cornerRadius: number;
  squircleExponent: number;
  rimInwardShift: number;
  rimLensingBlur: number;
  shape?: SoftGlassShape;
}

export interface RimLensingLookupResult {
  taps: GpuOctantTapResult[];
  paddedWidth: number;
  paddedHeight: number;
  guardPad: number;
  effectiveShift: number;
  effectiveLensBlur: number;
  cacheHit: boolean;
}

export interface EffectiveRimLensingGeometry {
  effectiveShift: number;
  effectiveLensBlur: number;
  wedgeInwardLimit: number;
  padRimLens: number;
}

export interface PointLightNormalBufferParams {
  width: number;
  height: number;
  cornerRadius: number;
  squircleExponent: number;
  bevelWidth: number;
  shape?: SoftGlassShape;
  excludeRects?: SoftGlassExcludeRect[];
}

export interface PointLightNormalBuffer {
  width: number;
  height: number;
  /** Half-span of the linear Valve-SDF encoded in Alpha (signed depth in [-sdfRangePx, +sdfRangePx]). */
  sdfRangePx: number;
  /** Exact normalized Alpha value corresponding to depth === 0 (128 / 255). */
  zeroLevel: number;
  /**
   * RGBA8 buffer:
   * - R, G: outward 2D unit boundary normal (nx, ny) centered at 127.5 (valid across [-sdfRangePx, +bevel], 128 deep inside)
   * - B: smooth inner bevel sheen decay (255 at edge -> 0 into flat interior)
   * - A: linear Valve-SDF glass depth centered at 128/255 (strict 0.000 outside glass / hollow holes / excludeRects)
   */
  data: Uint8Array;
}

export interface SdfCacheLookupResult {
  url: string;
  /** Optional disjoint 1:1 edge tiles (combined additively via arithmetic k2=1,k3=1) when decomposed. */
  tiles?: SdfMaskTileResult[];
  cacheHit: boolean;
}

export interface SdfCacheStats {
  entries: number;
  activeObjectUrls: number;
}

const SQRT1_2_COMPLEMENT = 1 - Math.SQRT1_2; // ~0.2928932188
// Keep <feImage> dimensions <= 300px (and SDF clip/specular masks <= 256px) to stay below Skia's >320px HiDPI resample cliff
const MAX_RIM_MAP_DIM = 300;
const MAX_SPEC_MAP_DIM = 256;
const MAX_POST_MASK_DIM = 256;
const MAX_CLIP_SDF_DIM = 256;
const CLIP_SDF_ZERO_LEVEL = 128 / 255;
const MAX_DISP_MAP_DIM = 512;
const MAX_GPU_REFRACT_DIM = 96;
const MAX_RIM_LENS_DIM = 84;
const MAX_NORMAL_BUF_DIM = 512;
const BLUE_NOISE_SIZE = 64;

let cachedBlueNoiseField: Float32Array | null = null;
let cachedBlueNoiseDataUrl: string | null = null;
const normalBufferLru = new Map<string, PointLightNormalBuffer>();
const MAX_NORMAL_LRU_ENTRIES = 48;

/**
 * Clears module-level procedural caches (`normalBufferLru`, blue-noise field & data URL)
 * for deterministic test isolation across Vitest runs.
 */
export function clearSoftGlassModuleCaches(): void {
  normalBufferLru.clear();
  cachedBlueNoiseField = null;
  cachedBlueNoiseDataUrl = null;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function sanitizeDim(v: number): number {
  return Number.isFinite(v) ? Math.max(1, v) : 1;
}

function sanitizeNonNeg(v: number, fallback = 0): number {
  return Number.isFinite(v) ? Math.max(0, v) : fallback;
}

/**
 * Independently clamps each map axis to `[2, maxDim]` so wide horizontal bars
 * (e.g. Prompt Composer, wide User Bubbles, collapsed Region A top bar) retain full
 * short-axis CSS pixel resolution while staying strictly below Skia's >320px resample cliff.
 */
function clampPerAxisMapDims(
  width: number,
  height: number,
  maxDim: number
): { mapW: number; mapH: number } {
  const safeW = sanitizeDim(width);
  const safeH = sanitizeDim(height);
  return {
    mapW: Math.max(2, Math.min(maxDim, Math.ceil(safeW))),
    mapH: Math.max(2, Math.min(maxDim, Math.ceil(safeH))),
  };
}

function roundKey(v: number, decimals = 2): string {
  const factor = Math.pow(10, decimals);
  return String(Math.round(v * factor) / factor);
}

function computeCornerInset(cornerSpan: number, squircleExponent: number): number {
  if (cornerSpan <= 0.25) {
    return 0;
  }
  const n = clamp(squircleExponent, 2, 8);
  return cornerSpan * (1 - Math.pow(2, -1 / n));
}

export function resolveOpenEdges(shape?: SoftGlassShape): ResolvedOpenEdges {
  const oe =
    shape && (shape.kind === 'rect' || shape.kind === 'l-panel')
      ? shape.openEdges
      : undefined;
  const top = Boolean(oe?.top);
  const right = Boolean(oe?.right);
  const bottom = Boolean(oe?.bottom);
  const left = Boolean(oe?.left);
  return {
    top,
    right,
    bottom,
    left,
    any: top || right || bottom || left,
    allOuter: top && right && bottom && left,
  };
}

export function serializeShapeKey(shape?: SoftGlassShape): string {
  const oe = resolveOpenEdges(shape);
  const oeSuffix = oe.any
    ? `:oe${oe.top ? 1 : 0}${oe.right ? 1 : 0}${oe.bottom ? 1 : 0}${oe.left ? 1 : 0}`
    : '';
  if (!shape || shape.kind === 'rect') {
    return `rect${oeSuffix}`;
  }
  if (shape.kind === 'hollow-rect') {
    const ins =
      typeof shape.inset === 'number'
        ? `${roundKey(shape.inset, 1)}`
        : `${roundKey(shape.inset.top, 1)},${roundKey(shape.inset.right, 1)},${roundKey(shape.inset.bottom, 1)},${roundKey(shape.inset.left, 1)}`;
    const ir =
      shape.innerCornerRadius !== undefined
        ? roundKey(shape.innerCornerRadius, 1)
        : 'auto';
    return `hollow:${ins}:ir${ir}`;
  }
  const ir =
    shape.innerCornerRadius !== undefined
      ? roundKey(shape.innerCornerRadius, 1)
      : 'auto';
  return `l:${shape.orientation}:aw${roundKey(shape.armWidth, 2)}:ah${roundKey(shape.armHeight, 2)}:ir${ir}${oeSuffix}`;
}

export function serializeExcludeRectsKey(
  excludeRects?: SoftGlassExcludeRect[]
): string {
  if (!excludeRects || excludeRects.length === 0) {
    return 'none';
  }
  return excludeRects
    .map(
      (r) =>
        `${roundKey(r.x, 1)},${roundKey(r.y, 1)},${roundKey(r.width, 1)},${roundKey(r.height, 1)},${roundKey(r.radius ?? 0, 1)}`
    )
    .join(';');
}

export interface ResolvedHollowGeometry {
  top: number;
  right: number;
  bottom: number;
  left: number;
  holeX: number;
  holeY: number;
  holeW: number;
  holeH: number;
  innerCornerRadius: number;
}

export function resolveHollowGeometry(
  rawWidth: number,
  rawHeight: number,
  rawCornerRadius: number,
  inset: number | SoftGlassInsetBox,
  innerCornerRadius?: number
): ResolvedHollowGeometry {
  const width = sanitizeDim(rawWidth);
  const height = sanitizeDim(rawHeight);
  const cornerRadius = sanitizeNonNeg(rawCornerRadius);
  const raw: SoftGlassInsetBox =
    typeof inset === 'number'
      ? { top: inset, right: inset, bottom: inset, left: inset }
      : inset;

  let left = Math.max(4, sanitizeNonNeg(raw.left, 4));
  let right = Math.max(4, sanitizeNonNeg(raw.right, 4));
  let top = Math.max(4, sanitizeNonNeg(raw.top, 4));
  let bottom = Math.max(4, sanitizeNonNeg(raw.bottom, 4));

  const maxHoriz = Math.max(8, width - 8);
  if (left + right > maxHoriz) {
    const s = maxHoriz / (left + right);
    left *= s;
    right *= s;
  }

  const maxVert = Math.max(8, height - 8);
  if (top + bottom > maxVert) {
    const s = maxVert / (top + bottom);
    top *= s;
    bottom *= s;
  }

  const holeW = Math.max(4, width - left - right);
  const holeH = Math.max(4, height - top - bottom);
  const resolvedInnerR = sanitizeNonNeg(
    innerCornerRadius !== undefined ? innerCornerRadius : cornerRadius * 0.65
  );

  return {
    top,
    right,
    bottom,
    left,
    holeX: left,
    holeY: top,
    holeW,
    holeH,
    innerCornerRadius: resolvedInnerR,
  };
}

export interface ResolvedLPanelGeometry {
  armW: number;
  armH: number;
  notchW: number;
  notchH: number;
  armCornerSpan: number;
  innerFilletSpan: number;
  flipX: boolean;
  flipY: boolean;
}

export function resolveLPanelGeometry(
  rawWidth: number,
  rawHeight: number,
  rawCornerRadius: number,
  rawSquircleExponent: number,
  orientation: SoftGlassLPanelOrientation,
  rawArmWidth: number,
  rawArmHeight: number,
  innerCornerRadius?: number
): ResolvedLPanelGeometry {
  const width = sanitizeDim(rawWidth);
  const height = sanitizeDim(rawHeight);
  const cornerRadius = sanitizeNonNeg(rawCornerRadius);
  const squircleExponent = Number.isFinite(rawSquircleExponent)
    ? clamp(rawSquircleExponent, 2, 8)
    : 2.4;
  const armWidth = sanitizeNonNeg(rawArmWidth);
  const armHeight = sanitizeNonNeg(rawArmHeight);
  const rawArmW = armWidth > 0 && armWidth <= 1 ? armWidth * width : armWidth;
  const rawArmH = armHeight > 0 && armHeight <= 1 ? armHeight * height : armHeight;

  const minW = Math.min(12, width * 0.25);
  const minH = Math.min(12, height * 0.25);
  const armW = clamp(rawArmW, minW, Math.max(minW, width - 8));
  const armH = clamp(rawArmH, minH, Math.max(minH, height - 8));

  const notchW = Math.max(4, width - armW);
  const notchH = Math.max(4, height - armH);

  const rv = computeSquircleCornerSpan(armW, height, cornerRadius, squircleExponent);
  const rh = computeSquircleCornerSpan(width, armH, cornerRadius, squircleExponent);
  const armCornerSpan = Math.min(rv, rh);

  const freeNotchSpan = Math.max(
    0,
    Math.min(notchH - armCornerSpan, notchW - armCornerSpan)
  );
  const rawInnerR = Math.max(
    0,
    innerCornerRadius !== undefined
      ? innerCornerRadius
      : Math.min(cornerRadius * 0.75, freeNotchSpan * 0.48)
  );
  const innerFilletSpan =
    freeNotchSpan <= 0.5
      ? 0
      : Math.min(
          freeNotchSpan * 0.96,
          computeSquircleCornerSpan(
            freeNotchSpan * 2,
            freeNotchSpan * 2,
            rawInnerR,
            squircleExponent
          )
        );

  const flipX = orientation === 'bottom-right' || orientation === 'top-right';
  const flipY = orientation === 'top-left' || orientation === 'top-right';

  return {
    armW,
    armH,
    notchW,
    notchH,
    armCornerSpan,
    innerFilletSpan,
    flipX,
    flipY,
  };
}

export function computeMinBarThickness(
  rawWidth: number,
  rawHeight: number,
  shape?: SoftGlassShape
): number {
  const width = sanitizeDim(rawWidth);
  const height = sanitizeDim(rawHeight);
  const oe = resolveOpenEdges(shape);
  let minBar = Math.min(width, height);
  if (!shape || shape.kind === 'rect') {
    if (oe.any) {
      const effW = oe.left && oe.right ? width * 4 : oe.left || oe.right ? width * 2 : width;
      const effH = oe.top && oe.bottom ? height * 4 : oe.top || oe.bottom ? height * 2 : height;
      minBar = Math.min(effW, effH);
    }
  } else if (shape.kind === 'hollow-rect') {
    const g = resolveHollowGeometry(
      width,
      height,
      0,
      shape.inset,
      shape.innerCornerRadius
    );
    minBar = Math.min(g.top, g.right, g.bottom, g.left, width, height);
  } else if (shape.kind === 'l-panel') {
    const g = resolveLPanelGeometry(
      width,
      height,
      0,
      2.4,
      shape.orientation,
      shape.armWidth,
      shape.armHeight,
      shape.innerCornerRadius
    );
    const openBackX = g.flipX ? oe.right : oe.left;
    const openBackY = g.flipY ? oe.top : oe.bottom;
    const effArmW = openBackX ? g.armW * 2 : g.armW;
    const effArmH = openBackY ? g.armH * 2 : g.armH;
    const effW = oe.left && oe.right ? width * 4 : width;
    const effH = oe.top && oe.bottom ? height * 4 : height;
    minBar = Math.min(effArmW, effArmH, effW, effH);
  }
  return Math.max(1, minBar);
}

export function computeEffectiveRimLensing(
  rawWidth: number,
  rawHeight: number,
  rimInwardShift: number,
  rimLensingBlur: number,
  shape?: SoftGlassShape
): EffectiveRimLensingGeometry {
  const width = sanitizeDim(rawWidth);
  const height = sanitizeDim(rawHeight);
  const safeShift = sanitizeNonNeg(rimInwardShift);
  const safeBlur = sanitizeNonNeg(rimLensingBlur, 2);
  const oe = resolveOpenEdges(shape);
  const isClosedRect = (!shape || shape.kind === 'rect') && !oe.any;
  const minDim = Math.max(1, Math.min(width, height));
  const minBar = computeMinBarThickness(width, height, shape);
  const effectiveShift = isClosedRect
    ? Math.min(safeShift, 0.34 * minDim)
    : oe.any
      ? Math.min(safeShift, 0.52 * minBar)
      : Math.min(safeShift, Math.min(0.34 * minDim, 0.52 * minBar));
  const effectiveLensBlur = Math.min(
    Math.max(2, safeBlur),
    Math.max(4, 0.45 * minBar)
  );
  const wedgeInwardLimit = isClosedRect
    ? Math.min(76, 0.46 * minDim)
    : oe.any
      ? Math.min(76, 0.42 * minBar)
      : Math.min(76, Math.min(0.46 * minDim, 0.42 * minBar));
  const padRimLens = Math.ceil(effectiveLensBlur * 1.8 + 4);
  return {
    effectiveShift,
    effectiveLensBlur,
    wedgeInwardLimit,
    padRimLens,
  };
}

/**
 * Clamps bevelWidth safely against narrow arms/frames (`halfShortAxis * 0.85`) so
 * opposing bevels on thin chat bubbles, hollow-rect frames, or L-panel arms never overlap,
 * while leaving full-size cards (e.g. 410x410 reference card) 100% unchanged.
 */
export function computeEffectiveBevelWidth(
  rawWidth: number,
  rawHeight: number,
  bevelWidth: number,
  shape?: SoftGlassShape
): number {
  const width = sanitizeDim(rawWidth);
  const height = sanitizeDim(rawHeight);
  const rawBevel = sanitizeNonNeg(bevelWidth);
  if (rawBevel <= 0) {
    return 0;
  }
  const halfShortAxis = 0.5 * computeMinBarThickness(width, height, shape);
  return Math.min(rawBevel, Math.max(1, halfShortAxis * 0.85));
}

/**
 * Computes the maximum safe refraction scale (2 * maxShiftPx) bounded by physical
 * glass bar/arm thickness so inner bevel rays on hollow-rect ("回") and l-panel never
 * overshoot through the outer wall into negative OOB coordinates, while leaving full-size
 * `rect` cards (e.g. 409.2x409.2 Tab 5 at scale=185) 100% untouched.
 */
export function computeMaxSafeRefractionScale(
  rawWidth: number,
  rawHeight: number,
  refractionStrength: number,
  chromaticDispersion: number,
  shape?: SoftGlassShape
): number {
  const width = sanitizeDim(rawWidth);
  const height = sanitizeDim(rawHeight);
  const raw = sanitizeNonNeg(refractionStrength);
  const safeCd = sanitizeNonNeg(chromaticDispersion);
  if (raw <= 0) {
    return 0;
  }

  const oe = resolveOpenEdges(shape);
  if ((!shape || shape.kind === 'rect') && !oe.any) {
    const minBar = Math.min(width, height);
    return Math.min(raw, Math.max(0, minBar * 0.92));
  }

  const minBar = computeMinBarThickness(width, height, shape);
  const maxShiftPx = Math.max(0, minBar - 4) * 0.68;
  const cdDelta = safeCd * 1.5;
  const maxSafeScale = Math.max(0, maxShiftPx * 2 - cdDelta);
  return Math.min(raw, maxSafeScale);
}

/**
 * Per-pixel anti-hole-bleed ray clamp for non-convex CSG shapes (`hollow-rect`, `l-panel`):
 * ensures both the refracted sample point and its midpoint remain strictly inside solid
 * frosted glass (`distance <= -1.8`) and closed outer bounds so inner bevel
 * rays never cross into the unblurred central hole or open L-notch.
 */
function clampRefractionWeightToGlass(
  x: number,
  y: number,
  nx: number,
  ny: number,
  rawWeight: number,
  maxTestShiftPx: number,
  width: number,
  height: number,
  cornerRadius: number,
  squircleExponent: number,
  shape: SoftGlassShape
): number {
  if (rawWeight <= 0.001 || maxTestShiftPx <= 0.25) {
    return rawWeight;
  }

  const oe = resolveOpenEdges(shape);
  const minX = 2;
  const maxX = Math.max(minX, width - 2);
  const minY = 2;
  const maxY = Math.max(minY, height - 2);

  const isValidFactor = (w: number): boolean => {
    const shift = w * maxTestShiftPx;
    const sx = x - nx * shift;
    const sy = y - ny * shift;
    if (
      (!oe.left && sx < minX) ||
      (!oe.right && sx > maxX) ||
      (!oe.top && sy < minY) ||
      (!oe.bottom && sy > maxY)
    ) {
      return false;
    }
    const endSdf = evaluateShapeSdf(
      sx,
      sy,
      width,
      height,
      cornerRadius,
      squircleExponent,
      shape
    );
    if (endSdf.distance > -1.6) {
      return false;
    }
    // Check midpoint to prevent diagonal rays from jumping across a concave corner cutout
    const mx = x - nx * (shift * 0.5);
    const my = y - ny * (shift * 0.5);
    const midSdf = evaluateShapeSdf(
      mx,
      my,
      width,
      height,
      cornerRadius,
      squircleExponent,
      shape
    );
    return midSdf.distance <= -1.2;
  };

  if (isValidFactor(rawWeight)) {
    return rawWeight;
  }

  let lo = 0;
  let hi = rawWeight;
  for (let iter = 0; iter < 5; iter++) {
    const mid = (lo + hi) * 0.5;
    if (isValidFactor(mid)) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/**
 * Quantizes a CSS dimension for SDF PNG cache keying.
 * When `step <= 1`, retains 0.01px sub-pixel precision (e.g. 409.19 x 409.21);
 * otherwise rounds to multiples of `step` to maximize cache reuse across resize jitter.
 */
export function quantizeDimension(value: number, step: number): number {
  const safeVal = Math.max(1, value);
  if (step <= 1) {
    return Math.max(1, Math.round(safeVal * 100) / 100);
  }
  const safeStep = Math.round(step);
  return Math.max(safeStep, Math.round(safeVal / safeStep) * safeStep);
}

/**
 * Computes the effective superellipse corner span R so that a continuous G2 squircle
 * of exponent `n` matches the visual 45-degree corner indentation of `cornerRadius`
 * while gracefully capping at `min(width, height) / 2` (pure global superellipse).
 */
export function computeSquircleCornerSpan(
  width: number,
  height: number,
  cornerRadius: number,
  squircleExponent: number
): number {
  const maxSpan = Math.min(width, height) * 0.5;
  if (maxSpan <= 0.5 || cornerRadius <= 0.05) {
    return 0;
  }
  const n = clamp(squircleExponent, 2, 8);
  const clampedR = Math.min(cornerRadius, maxSpan);
  if (n <= 2.001) {
    return clampedR;
  }
  const superellipseDiagComplement = 1 - Math.pow(2, -1 / n);
  const scale = SQRT1_2_COMPLEMENT / Math.max(1e-6, superellipseDiagComplement);
  return Math.min(maxSpan, clampedR * scale);
}

/**
 * Evaluates a first-order gradient-normalized Euclidean SDF and C1-continuous outward
 * unit normal for a rounded-corner superellipse (continuous G2 squircle box).
 *
 * Coordinates (x, y) are in [0, width] x [0, height].
 */
export function evaluateSquircleSdf(
  x: number,
  y: number,
  width: number,
  height: number,
  cornerSpan: number,
  squircleExponent: number
): SdfEvalResult {
  const hx = width * 0.5;
  const hy = height * 0.5;
  const px = x - hx;
  const py = y - hy;
  const ax = Math.abs(px);
  const ay = Math.abs(py);
  const sx = px < 0 ? -1 : 1;
  const sy = py < 0 ? -1 : 1;

  if (cornerSpan <= 0.25) {
    const dx = ax - hx;
    const dy = ay - hy;
    if (dx > 0 && dy > 0) {
      const len = Math.hypot(dx, dy);
      return {
        distance: len,
        nx: sx * (dx / len),
        ny: sy * (dy / len),
      };
    }
    if (dx > dy) {
      return { distance: dx, nx: sx, ny: 0 };
    }
    return { distance: dy, nx: 0, ny: sy };
  }

  const bx = Math.max(0, hx - cornerSpan);
  const by = Math.max(0, hy - cornerSpan);
  const qx = ax - bx;
  const qy = ay - by;

  // Corner quadrant: superellipse Lp norm with Euclidean gradient normalization
  if (qx > 0 && qy > 0) {
    const n = clamp(squircleExponent, 2, 8);
    if (n <= 2.001) {
      const len = Math.hypot(qx, qy);
      const invLen = len > 1e-6 ? 1 / len : 0;
      return {
        distance: len - cornerSpan,
        nx: sx * qx * invLen,
        ny: sy * qy * invLen,
      };
    }

    const qxN = Math.pow(qx, n);
    const qyN = Math.pow(qy, n);
    const sum = qxN + qyN;
    const lp = Math.pow(sum, 1 / n);

    if (lp <= 1e-6) {
      return {
        distance: -cornerSpan,
        nx: sx * Math.SQRT1_2,
        ny: sy * Math.SQRT1_2,
      };
    }

    // Gradient of f(qx, qy) = (qx^n + qy^n)^(1/n)
    const gx = Math.pow(qx / lp, n - 1);
    const gy = Math.pow(qy / lp, n - 1);
    const gradLen = Math.hypot(gx, gy);
    const invGrad = gradLen > 1e-6 ? 1 / gradLen : 1;

    return {
      distance: (lp - cornerSpan) * invGrad,
      nx: sx * gx * invGrad,
      ny: sy * gy * invGrad,
    };
  }

  if (qx > 0) {
    return {
      distance: qx - cornerSpan,
      nx: sx,
      ny: 0,
    };
  }

  if (qy > 0) {
    return {
      distance: qy - cornerSpan,
      nx: 0,
      ny: sy,
    };
  }

  if (qx > qy) {
    return {
      distance: qx - cornerSpan,
      nx: sx,
      ny: 0,
    };
  }
  return {
    distance: qy - cornerSpan,
    nx: 0,
    ny: sy,
  };
}

function blendInteriorIntersectionSdf(
  a: SdfEvalResult,
  b: SdfEvalResult
): SdfEvalResult {
  const dist = Math.max(a.distance, b.distance);
  // Smoothly blend normals right across the deep interior medial ridge (within 2.5px)
  if (a.distance < -1 && b.distance < -1 && Math.abs(a.distance - b.distance) < 2.5) {
    const t = clamp(0.5 + 0.5 * ((b.distance - a.distance) / 2.5), 0, 1);
    const s = t * t * (3 - 2 * t);
    const mx = a.nx * (1 - s) + b.nx * s;
    const my = a.ny * (1 - s) + b.ny * s;
    const len = Math.hypot(mx, my);
    if (len > 1e-4) {
      return { distance: dist, nx: mx / len, ny: my / len };
    }
  }
  return b.distance >= a.distance ? b : a;
}

function evaluateOpenRectSdf(
  x: number,
  y: number,
  width: number,
  height: number,
  cornerSpan: number,
  squircleExponent: number,
  oe: ResolvedOpenEdges
): SdfEvalResult {
  if (!oe.any) {
    return evaluateSquircleSdf(x, y, width, height, cornerSpan, squircleExponent);
  }
  const OPEN_DIST = -1e6;
  const dLeft = oe.left ? OPEN_DIST : -x;
  const dRight = oe.right ? OPEN_DIST : x - width;
  const dTop = oe.top ? OPEN_DIST : -y;
  const dBottom = oe.bottom ? OPEN_DIST : y - height;

  const dx = dRight >= dLeft ? dRight : dLeft;
  const sx = dRight >= dLeft ? 1 : -1;
  const dy = dBottom >= dTop ? dBottom : dTop;
  const sy = dBottom >= dTop ? 1 : -1;

  if (cornerSpan <= 0.25) {
    if (dx > 0 && dy > 0) {
      const len = Math.hypot(dx, dy);
      return {
        distance: len,
        nx: sx * (dx / len),
        ny: sy * (dy / len),
      };
    }
    if (dx > dy) {
      return { distance: dx, nx: sx, ny: 0 };
    }
    return { distance: dy, nx: 0, ny: sy };
  }

  const qx = dx + cornerSpan;
  const qy = dy + cornerSpan;
  if (qx > 0 && qy > 0) {
    const n = clamp(squircleExponent, 2, 8);
    if (n <= 2.001) {
      const len = Math.hypot(qx, qy);
      const invLen = len > 1e-6 ? 1 / len : 0;
      return {
        distance: len - cornerSpan,
        nx: sx * qx * invLen,
        ny: sy * qy * invLen,
      };
    }
    const qMax = Math.max(qx, qy);
    if (qMax <= 1e-6) {
      return {
        distance: -cornerSpan,
        nx: sx * Math.SQRT1_2,
        ny: sy * Math.SQRT1_2,
      };
    }
    const u = qx / qMax;
    const v = qy / qMax;
    const sum = Math.pow(u, n) + Math.pow(v, n);
    const lp = qMax * Math.pow(sum, 1 / n);
    const gx = Math.pow(qx / lp, n - 1);
    const gy = Math.pow(qy / lp, n - 1);
    const gradLen = Math.hypot(gx, gy);
    const invGrad = gradLen > 1e-6 ? 1 / gradLen : 1;
    return {
      distance: (lp - cornerSpan) * invGrad,
      nx: sx * gx * invGrad,
      ny: sy * gy * invGrad,
    };
  }

  if (dx > dy) {
    return { distance: dx, nx: sx, ny: 0 };
  }
  return { distance: dy, nx: 0, ny: sy };
}

/**
 * Evaluates exact CSG Euclidean-normalized SDF and outward unit normal for:
 * - `rect`: continuous G2 squircle (with optional `openEdges` half-space suppression)
 * - `hollow-rect` ("回"): outer squircle minus inner squircle hole (4 x 270-deg reflex corners)
 * - `l-panel`: vertical + horizontal arms with G2 270-deg concave inner reflex superellipse fillet
 *   (with optional `openEdges` so window-flush outer edges carry zero bevel/rim/light optics)
 */
export function evaluateShapeSdf(
  x: number,
  y: number,
  width: number,
  height: number,
  cornerRadius: number,
  squircleExponent: number,
  shape?: SoftGlassShape
): SdfEvalResult {
  const oe = resolveOpenEdges(shape);
  if (!shape || shape.kind === 'rect') {
    const span = computeSquircleCornerSpan(
      width,
      height,
      cornerRadius,
      squircleExponent
    );
    return evaluateOpenRectSdf(x, y, width, height, span, squircleExponent, oe);
  }

  if (shape.kind === 'hollow-rect') {
    const g = resolveHollowGeometry(
      width,
      height,
      cornerRadius,
      shape.inset,
      shape.innerCornerRadius
    );
    const outSpan = computeSquircleCornerSpan(
      width,
      height,
      cornerRadius,
      squircleExponent
    );
    const inSpan = computeSquircleCornerSpan(
      g.holeW,
      g.holeH,
      g.innerCornerRadius,
      squircleExponent
    );

    const dOut = evaluateSquircleSdf(x, y, width, height, outSpan, squircleExponent);
    const dHoleRaw = evaluateSquircleSdf(
      x - g.holeX,
      y - g.holeY,
      g.holeW,
      g.holeH,
      inSpan,
      squircleExponent
    );
    // Flip hole SDF: negative inside glass frame, positive inside central cutout hole,
    // outward normal pointing from glass into the hole!
    const dInnerBoundary: SdfEvalResult = {
      distance: -dHoleRaw.distance,
      nx: -dHoleRaw.nx,
      ny: -dHoleRaw.ny,
    };

    return blendInteriorIntersectionSdf(dOut, dInnerBoundary);
  }

  // L-panel via canonical 'bottom-left' reflection symmetry (left vertical arm + bottom horizontal arm)
  const g = resolveLPanelGeometry(
    width,
    height,
    cornerRadius,
    squircleExponent,
    shape.orientation,
    shape.armWidth,
    shape.armHeight,
    shape.innerCornerRadius
  );

  const u = g.flipX ? width - x : x;
  const v = g.flipY ? height - y : y;
  const n = clamp(squircleExponent, 2, 8);
  const rIn = g.innerFilletSpan;
  const cu = g.armW + rIn;
  const cv = g.notchH - rIn;

  const evalFilletDomain = (): SdfEvalResult => {
    const du = Math.max(0, cu - u);
    const dv = Math.max(0, v - cv);
    if (n <= 2.001) {
      const len = Math.hypot(du, dv);
      if (len <= 1e-6) {
        return {
          distance: rIn,
          nx: Math.SQRT1_2,
          ny: -Math.SQRT1_2,
        };
      }
      return {
        distance: rIn - len,
        nx: du / len,
        ny: -dv / len,
      };
    }
    const sum = Math.pow(du, n) + Math.pow(dv, n);
    const lp = Math.pow(sum, 1 / n);
    if (lp <= 1e-6) {
      return {
        distance: rIn,
        nx: Math.SQRT1_2,
        ny: -Math.SQRT1_2,
      };
    }
    const gx = Math.pow(du / lp, n - 1);
    const gy = -Math.pow(dv / lp, n - 1);
    const gradLen = Math.hypot(gx, gy);
    const invGrad = gradLen > 1e-6 ? 1 / gradLen : 1;
    return {
      distance: (rIn - lp) * invGrad,
      nx: gx * invGrad,
      ny: gy * invGrad,
    };
  };

  let canonical: SdfEvalResult;

  if (oe.any) {
    // Exact C1-continuous interior L-notch + concave fillet SDF (canonical bottom-left:
    // vertical inner wall u = armW with normal (+1, 0), horizontal inner wall v = notchH with normal (0, -1))
    let dInner: SdfEvalResult;
    if (rIn > 0.25 && u <= cu && v >= cv) {
      dInner = evalFilletDomain();
    } else if (u > cu && v >= cv) {
      dInner = { distance: g.notchH - v, nx: 0, ny: -1 };
    } else if (u <= cu && v < cv) {
      dInner = { distance: u - g.armW, nx: 1, ny: 0 };
    } else {
      const duWall = u - g.armW;
      const dvWall = g.notchH - v;
      dInner =
        duWall <= dvWall
          ? { distance: duWall, nx: 1, ny: 0 }
          : { distance: dvWall, nx: 0, ny: -1 };
    }

    if (oe.allOuter) {
      canonical = dInner;
    } else {
      const cOe: ResolvedOpenEdges = {
        top: g.flipY ? oe.bottom : oe.top,
        right: g.flipX ? oe.left : oe.right,
        bottom: g.flipY ? oe.top : oe.bottom,
        left: g.flipX ? oe.right : oe.left,
        any: true,
        allOuter: false,
      };
      const dOuter = evaluateOpenRectSdf(
        u,
        v,
        width,
        height,
        g.armCornerSpan,
        n,
        cOe
      );
      canonical = blendInteriorIntersectionSdf(dOuter, dInner);
    }
  } else if (rIn > 0.25 && u <= cu && v >= cv) {
    // Concave 270-deg inner reflex fillet domain (closed L-panel):
    // Bounded on left/bottom by outer L corner (0, H) and on top-right by concave superellipse arc
    const dOuterLB = evaluateSquircleSdf(
      u,
      v + height,
      width * 2,
      height * 2,
      g.armCornerSpan,
      n
    );
    canonical = blendInteriorIntersectionSdf(dOuterLB, evalFilletDomain());
  } else {
    // Union of left vertical arm [0..armW, 0..H] and bottom horizontal arm [0..W, notchH..H]
    const dVert = evaluateSquircleSdf(u, v, g.armW, height, g.armCornerSpan, n);
    const dHoriz = evaluateSquircleSdf(
      u,
      v - g.notchH,
      width,
      g.armH,
      g.armCornerSpan,
      n
    );
    canonical = dVert.distance <= dHoriz.distance ? dVert : dHoriz;
  }

  return {
    distance: canonical.distance,
    nx: g.flipX ? -canonical.nx : canonical.nx,
    ny: g.flipY ? -canonical.ny : canonical.ny,
  };
}

function buildSquircleVertices(
  offsetX: number,
  offsetY: number,
  width: number,
  height: number,
  cornerRadius: number,
  squircleExponent: number,
  segmentsPerCorner: number,
  counterClockwise: boolean
): Array<[number, number]> {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  const R = computeSquircleCornerSpan(w, h, cornerRadius, squircleExponent);
  const pts: Array<[number, number]> = [];

  if (R <= 0.25) {
    pts.push(
      [offsetX, offsetY],
      [offsetX + w, offsetY],
      [offsetX + w, offsetY + h],
      [offsetX, offsetY + h]
    );
  } else {
    const n = clamp(squircleExponent, 2, 8);
    const power = 2 / n;
    const steps = Math.max(8, segmentsPerCorner);
    const halfPi = Math.PI * 0.5;

    const arcU = new Float64Array(steps + 1);
    const arcV = new Float64Array(steps + 1);
    for (let i = 0; i <= steps; i++) {
      const t = (i / steps) * halfPi;
      const sinT = Math.sin(t);
      const cosT = Math.cos(t);
      arcU[i] = R * (sinT > 0 ? Math.pow(sinT, power) : 0);
      arcV[i] = R * (cosT > 0 ? Math.pow(cosT, power) : 0);
    }

    const trCx = w - R;
    const trCy = R;
    pts.push([offsetX + R, offsetY]);
    if (trCx > R + 0.01) {
      pts.push([offsetX + trCx, offsetY]);
    }
    for (let i = 1; i <= steps; i++) {
      pts.push([offsetX + trCx + arcU[i], offsetY + trCy - arcV[i]]);
    }

    const brCx = w - R;
    const brCy = h - R;
    if (brCy > trCy + 0.01) {
      pts.push([offsetX + w, offsetY + brCy]);
    }
    for (let i = 1; i <= steps; i++) {
      pts.push([offsetX + brCx + arcV[i], offsetY + brCy + arcU[i]]);
    }

    const blCx = R;
    const blCy = h - R;
    if (brCx > blCx + 0.01) {
      pts.push([offsetX + blCx, offsetY + h]);
    }
    for (let i = 1; i <= steps; i++) {
      pts.push([offsetX + blCx - arcU[i], offsetY + blCy + arcV[i]]);
    }

    const tlCx = R;
    const tlCy = R;
    if (blCy > tlCy + 0.01) {
      pts.push([offsetX, offsetY + tlCy]);
    }
    for (let i = 1; i < steps; i++) {
      pts.push([offsetX + tlCx - arcV[i], offsetY + tlCy - arcU[i]]);
    }
  }

  if (counterClockwise) {
    pts.reverse();
  }
  return pts;
}

function serializeClosedContour(pts: ReadonlyArray<[number, number]>): string {
  if (pts.length === 0) {
    return '';
  }
  const parts: string[] = [`M ${pts[0][0].toFixed(2)} ${pts[0][1].toFixed(2)}`];
  for (let i = 1; i < pts.length; i++) {
    parts.push(`L ${pts[i][0].toFixed(2)} ${pts[i][1].toFixed(2)}`);
  }
  parts.push('Z');
  return parts.join(' ');
}

/**
 * Generates an SVG <path> `d` attribute for the exact continuous squircle matching
 * `evaluateSquircleSdf`, using cosine/sine superellipse parameterization for smooth
 * sub-pixel curvature around all 4 corners.
 */
export function buildSquirclePathData(
  width: number,
  height: number,
  cornerRadius: number,
  squircleExponent: number,
  segmentsPerCorner = 48
): string {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  const R = computeSquircleCornerSpan(w, h, cornerRadius, squircleExponent);

  if (R <= 0.25) {
    return `M 0 0 H ${w.toFixed(2)} V ${h.toFixed(2)} H 0 Z`;
  }

  const pts = buildSquircleVertices(
    0,
    0,
    w,
    h,
    cornerRadius,
    squircleExponent,
    segmentsPerCorner,
    false
  );
  return serializeClosedContour(pts);
}

/**
 * Generates an exact CSS `clip-path: path("...")` / SVG `<path d="...">` string matching
 * `evaluateShapeSdf` for `rect`, `hollow-rect` (CW outer + CCW inner hole for opposite-winding
 * nonzero cutout & pointer hit-test passthrough), and `l-panel` (5 convex + 1 concave 270-deg fillet).
 */
export function buildShapeClipPathData(
  width: number,
  height: number,
  cornerRadius: number,
  squircleExponent: number,
  shape?: SoftGlassShape,
  segmentsPerCorner = 48
): string {
  const w = Math.max(1, width);
  const h = Math.max(1, height);

  if (!shape || shape.kind === 'rect') {
    return buildSquirclePathData(w, h, cornerRadius, squircleExponent, segmentsPerCorner);
  }

  if (shape.kind === 'hollow-rect') {
    const g = resolveHollowGeometry(
      w,
      h,
      cornerRadius,
      shape.inset,
      shape.innerCornerRadius
    );
    const outerCw = buildSquircleVertices(
      0,
      0,
      w,
      h,
      cornerRadius,
      squircleExponent,
      segmentsPerCorner,
      false
    );
    const innerCcw = buildSquircleVertices(
      g.holeX,
      g.holeY,
      g.holeW,
      g.holeH,
      g.innerCornerRadius,
      squircleExponent,
      segmentsPerCorner,
      true
    );
    return `${serializeClosedContour(outerCw)} ${serializeClosedContour(innerCcw)}`;
  }

  // L-panel contour in canonical 'bottom-left' CW order, reflected to target orientation
  const g = resolveLPanelGeometry(
    w,
    h,
    cornerRadius,
    squircleExponent,
    shape.orientation,
    shape.armWidth,
    shape.armHeight,
    shape.innerCornerRadius
  );

  const n = clamp(squircleExponent, 2, 8);
  const power = 2 / n;
  const steps = Math.max(8, segmentsPerCorner);
  const halfPi = Math.PI * 0.5;
  const unitU = new Float64Array(steps + 1);
  const unitV = new Float64Array(steps + 1);
  for (let i = 0; i <= steps; i++) {
    const t = (i / steps) * halfPi;
    const sinT = Math.sin(t);
    const cosT = Math.cos(t);
    unitU[i] = sinT > 0 ? Math.pow(sinT, power) : 0;
    unitV[i] = cosT > 0 ? Math.pow(cosT, power) : 0;
  }

  const R = g.armCornerSpan;
  const rIn = g.innerFilletSpan;
  const canonicalPts: Array<[number, number]> = [];
  const push = (u: number, v: number): void => {
    if (canonicalPts.length > 0) {
      const prev = canonicalPts[canonicalPts.length - 1];
      if (Math.abs(prev[0] - u) < 0.005 && Math.abs(prev[1] - v) < 0.005) {
        return;
      }
    }
    canonicalPts.push([u, v]);
  };

  // 1. Top edge of vertical arm -> top-right convex corner (armW, 0)
  push(R, 0);
  if (g.armW - R > R + 0.01) {
    push(g.armW - R, 0);
  }
  if (R > 0.25) {
    const cx = g.armW - R;
    const cy = R;
    for (let i = 1; i <= steps; i++) {
      push(cx + R * unitU[i], cy - R * unitV[i]);
    }
  } else {
    push(g.armW, 0);
  }

  // 2. Inner vertical wall down -> concave 270-deg reflex fillet around (armW + rIn, notchH - rIn)
  if (rIn > 0.25) {
    push(g.armW, g.notchH - rIn);
    const cu = g.armW + rIn;
    const cv = g.notchH - rIn;
    for (let i = 1; i <= steps; i++) {
      push(cu - rIn * unitV[i], cv + rIn * unitU[i]);
    }
  } else {
    push(g.armW, g.notchH);
  }

  // 3. Inner horizontal wall right -> right-top convex corner (w, notchH)
  if (w - R > g.armW + rIn + 0.01) {
    push(w - R, g.notchH);
  }
  if (R > 0.25) {
    const cx = w - R;
    const cy = g.notchH + R;
    for (let i = 1; i <= steps; i++) {
      push(cx + R * unitU[i], cy - R * unitV[i]);
    }
  } else {
    push(w, g.notchH);
  }

  // 4. Right outer wall down -> bottom-right convex corner (w, h)
  if (h - R > g.notchH + R + 0.01) {
    push(w, h - R);
  }
  if (R > 0.25) {
    const cx = w - R;
    const cy = h - R;
    for (let i = 1; i <= steps; i++) {
      push(cx + R * unitV[i], cy + R * unitU[i]);
    }
  } else {
    push(w, h);
  }

  // 5. Bottom outer wall left -> bottom-left convex corner (0, h)
  if (w - R > R + 0.01) {
    push(R, h);
  }
  if (R > 0.25) {
    const cx = R;
    const cy = h - R;
    for (let i = 1; i <= steps; i++) {
      push(cx - R * unitU[i], cy + R * unitV[i]);
    }
  } else {
    push(0, h);
  }

  // 6. Left outer wall up -> top-left convex corner (0, 0)
  if (h - R > R + 0.01) {
    push(0, R);
  }
  if (R > 0.25) {
    const cx = R;
    const cy = R;
    for (let i = 1; i < steps; i++) {
      push(cx - R * unitV[i], cy - R * unitU[i]);
    }
  }

  const mapped: Array<[number, number]> = canonicalPts.map(([u, v]) => [
    g.flipX ? w - u : u,
    g.flipY ? h - v : v,
  ]);
  if (g.flipX !== g.flipY) {
    mapped.reverse();
  }

  return serializeClosedContour(mapped);
}

/**
 * Generates a closed CSS `clip-path: path("...")` ribbon strictly along the interior (non-open)
 * edges of an `l-panel` or open-edge `rect` (e.g. Region A's sidebar right edge + 12px concave
 * inner fillet + titlebar bottom edge) so live-resize proxy frames preserve background-adaptive
 * inner-seam rim optics with zero outer-window border artifacts and zero PNG re-encoding.
 */
export function buildOpenEdgeRibbonPathData(
  width: number,
  height: number,
  cornerRadius: number,
  squircleExponent: number,
  shape: SoftGlassShape | undefined,
  ribbonWidthPx = 4,
  segmentsPerCorner = 24
): string | null {
  if (!shape) {
    return null;
  }
  const safeW = Number.isFinite(width) ? width : 1;
  const safeH = Number.isFinite(height) ? height : 1;
  const safeR = Number.isFinite(cornerRadius) ? cornerRadius : 0;
  const safeN = Number.isFinite(squircleExponent) ? squircleExponent : 2;
  const safeRibbon = Number.isFinite(ribbonWidthPx) ? ribbonWidthPx : 4;
  const safeSegs = Number.isFinite(segmentsPerCorner) ? segmentsPerCorner : 24;
  const w = Math.max(1, safeW);
  const h = Math.max(1, safeH);

  if (shape.kind === 'l-panel') {
    const safeArmW = Number.isFinite(shape.armWidth) ? shape.armWidth : 1;
    const safeArmH = Number.isFinite(shape.armHeight) ? shape.armHeight : 1;
    const safeInnerR =
      shape.innerCornerRadius !== undefined && Number.isFinite(shape.innerCornerRadius)
        ? shape.innerCornerRadius
        : undefined;
    const g = resolveLPanelGeometry(
      w,
      h,
      safeR,
      safeN,
      shape.orientation,
      safeArmW,
      safeArmH,
      safeInnerR
    );
    const rw = clamp(safeRibbon, 0.5, Math.max(0.5, Math.min(g.armW, g.armH) * 0.5));
    const n = clamp(safeN, 2, 8);
    const power = 2 / n;
    const steps = Math.max(8, Math.min(128, Math.round(safeSegs)));
    const halfPi = Math.PI * 0.5;
    const unitU = new Float64Array(steps + 1);
    const unitV = new Float64Array(steps + 1);
    for (let i = 0; i <= steps; i++) {
      const t = (i / steps) * halfPi;
      const sinT = Math.sin(t);
      const cosT = Math.cos(t);
      unitU[i] = sinT > 0 ? Math.pow(sinT, power) : 0;
      unitV[i] = cosT > 0 ? Math.pow(cosT, power) : 0;
    }

    const rIn = g.innerFilletSpan;
    const cu = g.armW + rIn;
    const cv = g.notchH - rIn;
    const rInInner = rIn + rw;
    const canonicalPts: Array<[number, number]> = [];
    const push = (u: number, v: number): void => {
      const clampedU = clamp(u, 0, w);
      const clampedV = clamp(v, 0, h);
      if (canonicalPts.length > 0) {
        const prev = canonicalPts[canonicalPts.length - 1];
        if (Math.abs(prev[0] - clampedU) < 0.005 && Math.abs(prev[1] - clampedV) < 0.005) {
          return;
        }
      }
      canonicalPts.push([clampedU, clampedV]);
    };

    // Outer edge of the interior L-seam (depth = 0): vertical wall -> concave fillet -> horizontal wall
    push(g.armW, 0);
    if (rIn > 0.25) {
      push(g.armW, g.notchH - rIn);
      for (let i = 1; i <= steps; i++) {
        push(cu - rIn * unitV[i], cv + rIn * unitU[i]);
      }
    } else {
      push(g.armW, g.notchH);
    }
    push(w, g.notchH);

    // Inner return edge stepped `rw` px inside the glass interior (depth = rw)
    push(w, g.notchH + rw);
    if (rIn > 0.25) {
      push(g.armW + rIn, g.notchH + rw);
      for (let i = steps - 1; i >= 0; i--) {
        push(cu - rInInner * unitV[i], cv + rInInner * unitU[i]);
      }
    } else {
      push(g.armW - rw, g.notchH + rw);
    }
    push(g.armW - rw, 0);

    const mapped: Array<[number, number]> = canonicalPts.map(([u, v]) => [
      g.flipX ? w - u : u,
      g.flipY ? h - v : v,
    ]);
    if (g.flipX !== g.flipY) {
      mapped.reverse();
    }
    return serializeClosedContour(mapped);
  }

  if (shape.kind === 'rect') {
    const oe = resolveOpenEdges(shape);
    if (!oe.any) {
      return null;
    }
    const rw = clamp(safeRibbon, 0.5, Math.max(0.5, Math.min(w, h) * 0.5));
    const subPaths: string[] = [];
    if (!oe.top) {
      subPaths.push(`M 0 0 H ${w.toFixed(2)} V ${rw.toFixed(2)} H 0 Z`);
    }
    if (!oe.right) {
      subPaths.push(
        `M ${(w - rw).toFixed(2)} 0 H ${w.toFixed(2)} V ${h.toFixed(2)} H ${(w - rw).toFixed(2)} Z`
      );
    }
    if (!oe.bottom) {
      subPaths.push(
        `M 0 ${(h - rw).toFixed(2)} H ${w.toFixed(2)} V ${h.toFixed(2)} H 0 Z`
      );
    }
    if (!oe.left) {
      subPaths.push(`M 0 0 H ${rw.toFixed(2)} V ${h.toFixed(2)} H 0 Z`);
    }
    return subPaths.length > 0 ? subPaths.join(' ') : null;
  }

  return null;
}

function createOffscreenCanvas(
  doc: Document,
  width: number,
  height: number
): HTMLCanvasElement {
  const canvas = doc.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
}

function encodeCanvasSync(
  canvas: HTMLCanvasElement,
  mode: SdfMapEncodingMode,
  doc: Document
): { url: string; isObjectUrl: boolean } {
  let dataUrl = '';
  try {
    dataUrl =
      typeof canvas.toDataURL === 'function' ? canvas.toDataURL('image/png') : '';
  } catch {
    dataUrl = '';
  }
  if (mode !== 'blob-url' || !dataUrl) {
    return { url: dataUrl, isObjectUrl: false };
  }

  const commaIdx = dataUrl.indexOf(',');
  const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : '';
  if (!base64) {
    return { url: dataUrl, isObjectUrl: false };
  }
  const win = doc.defaultView ?? globalThis;
  const atobFn = win.atob ?? globalThis.atob;
  const urlApi = doc.defaultView?.URL ?? globalThis.URL;
  if (typeof atobFn !== 'function' || typeof urlApi?.createObjectURL !== 'function') {
    return { url: dataUrl, isObjectUrl: false };
  }
  try {
    const binary = atobFn(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    const blob = new Blob([bytes], { type: 'image/png' });
    return { url: urlApi.createObjectURL(blob), isObjectUrl: true };
  } catch {
    return { url: dataUrl, isObjectUrl: false };
  }
}

/**
 * Generates an unbiased 127.5-centered SDF inward-normal bevel displacement PNG map
 * with spatial blue-noise quantization across active bevel pixels.
 * - Neutral interior/hole = (128, 128, 0, 255) with B=0 so non-bevel mask is strictly 0.000
 * - R, G encode inward normal (-nx, -ny) around 127.5 with decorrelated blue-noise dither
 * - B encodes smooth bevel blend mask (0 outside glass / inside hole / deep interior)
 */
function renderDisplacementCanvas(
  doc: Document,
  rawParams: DisplacementMapParams
): HTMLCanvasElement {
  const params: DisplacementMapParams = {
    ...rawParams,
    width: sanitizeDim(rawParams.width),
    height: sanitizeDim(rawParams.height),
    cornerRadius: sanitizeNonNeg(rawParams.cornerRadius),
    bevelWidth: sanitizeNonNeg(rawParams.bevelWidth),
  };
  const { mapW, mapH } = clampPerAxisMapDims(
    params.width,
    params.height,
    MAX_DISP_MAP_DIM
  );

  const canvas = createOffscreenCanvas(doc, mapW, mapH);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return canvas;
  }

  const img = ctx.createImageData(mapW, mapH);
  const data = img.data;

  // Fill neutral interior: R=128, G=128 (zero displacement), B=0 (0% bevel mask), A=255
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 128;
    data[i + 1] = 128;
    data[i + 2] = 0;
    data[i + 3] = 255;
  }

  const bevel = computeEffectiveBevelWidth(
    params.width,
    params.height,
    params.bevelWidth,
    params.shape
  );
  if (bevel <= 0.1) {
    ctx.putImageData(img, 0, 0);
    return canvas;
  }

  const oe = resolveOpenEdges(params.shape);
  const isSimpleRect = (!params.shape || params.shape.kind === 'rect') && !oe.any;
  const cornerSpan = computeSquircleCornerSpan(
    params.width,
    params.height,
    params.cornerRadius,
    params.squircleExponent
  );

  const invScaleX = params.width / mapW;
  const invScaleY = params.height / mapH;
  // Fast interior skip box ONLY for simple convex rect (hollow-rect & l-panel have inner edges!)
  const cornerInset = computeCornerInset(cornerSpan, params.squircleExponent);
  const activeSpan = bevel + cornerInset + 3;
  const activeMarginX = Math.ceil(activeSpan / invScaleX);
  const activeMarginY = Math.ceil(activeSpan / invScaleY);
  const skipMinX = activeMarginX;
  const skipMaxX = mapW - activeMarginX;
  const skipMinY = activeMarginY;
  const skipMaxY = mapH - activeMarginY;
  const canSkipInterior =
    isSimpleRect && skipMaxX > skipMinX && skipMaxY > skipMinY;
  const blueNoise = getBlueNoiseField64();
  const noiseMask = BLUE_NOISE_SIZE - 1;
  const effScale = params.effectiveScale ?? 60;
  const cdMargin = Math.max(0, params.chromaticDispersion ?? 0) * 0.75;
  const maxTestShiftPx = effScale * 0.5 + cdMargin + 1.5;

  for (let py = 0; py < mapH; py++) {
    const y = (py + 0.5) * invScaleY;
    const rowInSkipBand = canSkipInterior && py >= skipMinY && py < skipMaxY;
    const rowOffset = py * mapW * 4;
    const noiseRowR = (py & noiseMask) * BLUE_NOISE_SIZE;
    const noiseRowG = ((py + 17) & noiseMask) * BLUE_NOISE_SIZE;

    for (let px = 0; px < mapW; px++) {
      if (rowInSkipBand && px === skipMinX) {
        px = skipMaxX - 1;
        continue;
      }

      const x = (px + 0.5) * invScaleX;
      const sdf = isSimpleRect
        ? evaluateSquircleSdf(
            x,
            y,
            params.width,
            params.height,
            cornerSpan,
            params.squircleExponent
          )
        : evaluateShapeSdf(
            x,
            y,
            params.width,
            params.height,
            params.cornerRadius,
            params.squircleExponent,
            params.shape
          );

      const depth = -sdf.distance;
      // Skip deep interior AND pixels well outside glass / inside hollow-rect hole (>1.5px outside)
      if (depth >= bevel || (!isSimpleRect && depth < -1.5)) {
        continue;
      }

      const u = depth <= 0 ? 0 : depth / bevel;

      // Soft Glass measured 4-edge inward convex-lens bevel decay (matches d=3..14px within +/-1.5px)
      const uEff = u <= 0.135 ? 0 : (u - 0.135) / 0.865;
      let weight = Math.exp(-5.3 * uEff) * (1 - uEff * uEff);

      if (!isSimpleRect && params.shape) {
        weight = clampRefractionWeightToGlass(
          x,
          y,
          sdf.nx,
          sdf.ny,
          weight,
          maxTestShiftPx,
          params.width,
          params.height,
          params.cornerRadius,
          params.squircleExponent,
          params.shape
        );
      }

      let bevelMask = 1;
      if (!isSimpleRect && depth < 0) {
        bevelMask = clamp(depth + 1.0, 0, 1);
      } else if (u > 0.75) {
        const t = clamp((u - 0.75) / 0.25, 0, 1);
        bevelMask = 1 - t * t * (3 - 2 * t);
      }

      const exactR = 127.5 + -sdf.nx * weight * 127.5;
      const exactG = 127.5 + -sdf.ny * weight * 127.5;
      const ditherR = blueNoise[noiseRowR + (px & noiseMask)];
      const ditherG = blueNoise[noiseRowG + ((px + 32) & noiseMask)];
      const rVal = clamp(Math.floor(exactR + ditherR), 0, 255);
      const gVal = clamp(Math.floor(exactG + ditherG), 0, 255);
      const bVal = clamp(Math.round(bevelMask * 255), 0, 255);

      const idx = rowOffset + px * 4;
      data[idx] = rVal;
      data[idx + 1] = gVal;
      data[idx + 2] = bVal;
    }
  }

  ctx.putImageData(img, 0, 0);
  return canvas;
}

const OCTANT_COS = [
  1,
  Math.SQRT1_2,
  0,
  -Math.SQRT1_2,
  -1,
  -Math.SQRT1_2,
  0,
  Math.SQRT1_2,
] as const;

const OCTANT_SIN = [
  0,
  Math.SQRT1_2,
  1,
  Math.SQRT1_2,
  0,
  -Math.SQRT1_2,
  -1,
  -Math.SQRT1_2,
] as const;

interface BuiltOctantTapCanvas {
  octant: number;
  canvas: HTMLCanvasElement;
  dx: number;
  dy: number;
  qx: number;
  qy: number;
  qw: number;
  qh: number;
}

function resolveOctantSlot(
  k: number,
  px: number,
  py: number,
  halfMapW: number,
  halfMapH: number,
  splitHalfPlanes: boolean
): number {
  if (!splitHalfPlanes) {
    return k;
  }
  const proj =
    (px - halfMapW) * OCTANT_COS[k] + (py - halfMapH) * OCTANT_SIN[k];
  return (k << 1) + (proj >= 0 ? 1 : 0);
}

function writeSequentialOctantPair(
  octAlphas: ReadonlyArray<Uint8Array>,
  minPxArr: Int32Array,
  maxPxArr: Int32Array,
  minPyArr: Int32Array,
  maxPyArr: Int32Array,
  px: number,
  py: number,
  halfMapW: number,
  halfMapH: number,
  splitHalfPlanes: boolean,
  ti: number,
  k0: number,
  k1: number,
  f: number,
  w: number
): void {
  if (w <= 0.002) {
    return;
  }
  let firstK: number;
  let secondK: number;
  let cFirst: number;
  let cSecond: number;
  if (k0 < k1) {
    firstK = k0;
    secondK = k1;
    cFirst = w * (1 - f);
    cSecond = w * f;
  } else {
    // Wraparound (k0 = 7, k1 = 0): octant 0 slots (0..1) are merged BEFORE octant 7 slots (14..15)
    firstK = k1;
    secondK = k0;
    cFirst = w * f;
    cSecond = w * (1 - f);
  }

  const aSecond = clamp(cSecond, 0, 1);
  const aFirst = aSecond >= 0.999 ? 0 : clamp(cFirst / (1 - aSecond), 0, 1);

  const bFirst = clamp(Math.round(aFirst * 255), 0, 255);
  if (bFirst > 0) {
    const slotFirst = resolveOctantSlot(
      firstK,
      px,
      py,
      halfMapW,
      halfMapH,
      splitHalfPlanes
    );
    octAlphas[slotFirst][ti] = bFirst;
    if (px < minPxArr[slotFirst]) minPxArr[slotFirst] = px;
    if (px > maxPxArr[slotFirst]) maxPxArr[slotFirst] = px;
    if (py < minPyArr[slotFirst]) minPyArr[slotFirst] = py;
    if (py > maxPyArr[slotFirst]) maxPyArr[slotFirst] = py;
  }

  const bSecond = clamp(Math.round(aSecond * 255), 0, 255);
  if (bSecond > 0) {
    const slotSecond = resolveOctantSlot(
      secondK,
      px,
      py,
      halfMapW,
      halfMapH,
      splitHalfPlanes
    );
    octAlphas[slotSecond][ti] = bSecond;
    if (px < minPxArr[slotSecond]) minPxArr[slotSecond] = px;
    if (px > maxPxArr[slotSecond]) maxPxArr[slotSecond] = px;
    if (py < minPyArr[slotSecond]) minPyArr[slotSecond] = py;
    if (py > maxPyArr[slotSecond]) maxPyArr[slotSecond] = py;
  }
}

function buildCroppedOctantTapCanvases(
  doc: Document,
  mapW: number,
  mapH: number,
  originX: number,
  originY: number,
  invScaleX: number,
  invScaleY: number,
  shellPx: number,
  splitHalfPlanes: boolean,
  octAlphas: ReadonlyArray<Uint8Array>,
  minPxArr: Int32Array,
  maxPxArr: Int32Array,
  minPyArr: Int32Array,
  maxPyArr: Int32Array
): BuiltOctantTapCanvas[] {
  const taps: BuiltOctantTapCanvas[] = [];
  if (shellPx <= 0.05) {
    return taps;
  }

  const bucketCount = octAlphas.length;
  for (let slot = 0; slot < bucketCount; slot++) {
    if (maxPxArr[slot] < minPxArr[slot] || maxPyArr[slot] < minPyArr[slot]) {
      continue;
    }
    const k = splitHalfPlanes ? slot >> 1 : slot;
    // Pad by 1 zero-alpha border texel so Skia bilinear clamp at sub-image edges is bit-exact
    const cPx0 = Math.max(0, minPxArr[slot] - 1);
    const cPy0 = Math.max(0, minPyArr[slot] - 1);
    const cPx1 = Math.min(mapW - 1, maxPxArr[slot] + 1);
    const cPy1 = Math.min(mapH - 1, maxPyArr[slot] + 1);
    const subW = cPx1 - cPx0 + 1;
    const subH = cPy1 - cPy0 + 1;

    const canvas = createOffscreenCanvas(doc, subW, subH);
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const img = ctx.createImageData(subW, subH);
      const data = img.data;
      const src = octAlphas[slot];
      for (let sy = 0; sy < subH; sy++) {
        const srcRow = (cPy0 + sy) * mapW + cPx0;
        const dstRow = sy * subW * 4;
        for (let sx = 0; sx < subW; sx++) {
          const a = src[srcRow + sx];
          if (a > 0) {
            const p = dstRow + sx * 4;
            data[p] = 255;
            data[p + 1] = 255;
            data[p + 2] = 255;
            data[p + 3] = a;
          }
        }
      }
      ctx.putImageData(img, 0, 0);
    }

    taps.push({
      octant: k,
      canvas,
      dx: -OCTANT_COS[k] * shellPx,
      dy: -OCTANT_SIN[k] * shellPx,
      qx: originX + cPx0 * invScaleX,
      qy: originY + cPy0 * invScaleY,
      qw: subW * invScaleX,
      qh: subH * invScaleY,
    });
  }

  return taps;
}

interface BuiltMaskTile {
  canvas: HTMLCanvasElement;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface PlannedMaskTile {
  x: number;
  y: number;
  width: number;
  height: number;
  mapW: number;
  mapH: number;
}

function planDisjointMaskTiles(
  width: number,
  height: number,
  cornerSpan: number,
  activeDepth: number,
  outPad: number,
  maxDim: number,
  shape: SoftGlassShape | undefined,
  squircleExponent: number
): PlannedMaskTile[] {
  const oe = resolveOpenEdges(shape);

  // 1. Open-outer-edge L-panel (e.g. Region A): 3 strictly disjoint 1:1 tiles along the interior boundary
  if (shape && shape.kind === 'l-panel' && oe.allOuter) {
    const g = resolveLPanelGeometry(
      width,
      height,
      0,
      squircleExponent,
      shape.orientation,
      shape.armWidth,
      shape.armHeight,
      shape.innerCornerRadius
    );
    const armX = g.flipX ? width - g.armW : g.armW;
    // Canonical l-panel is 'bottom-left' (horizontal arm at bottom y=height-armH..height).
    // flipY=true ('top-left' / 'top-right') places horizontal arm at top y=0..armH (inner edge at y=armH).
    const armY = g.flipY ? g.armH : height - g.armH;
    const rIn = g.innerFilletSpan;
    const inSpan = Math.ceil(Math.max(2, activeDepth) + 2);
    const oPad = Math.ceil(Math.max(1, outPad) + 1);

    const filletX0 = g.flipX
      ? Math.max(0, Math.floor(armX - Math.max(rIn, oPad)))
      : Math.max(0, Math.floor(armX - inSpan));
    const filletX1 = g.flipX
      ? Math.min(width, Math.ceil(armX + inSpan))
      : Math.min(width, Math.ceil(armX + Math.max(rIn, oPad)));
    const vertX0 = g.flipX
      ? Math.max(0, Math.floor(armX - oPad))
      : filletX0;
    const vertX1 = g.flipX
      ? filletX1
      : Math.min(width, Math.ceil(armX + oPad));

    const filletY0 = g.flipY
      ? Math.max(0, Math.floor(armY - inSpan))
      : Math.max(0, Math.floor(armY - Math.max(rIn, oPad)));
    const filletY1 = g.flipY
      ? Math.min(height, Math.ceil(armY + Math.max(rIn, oPad)))
      : Math.min(height, Math.ceil(armY + inSpan));
    const horizY0 = g.flipY
      ? filletY0
      : Math.max(0, Math.floor(armY - oPad));
    const horizY1 = g.flipY
      ? Math.min(height, Math.ceil(armY + oPad))
      : filletY1;

    const tiles: PlannedMaskTile[] = [];
    const fw = filletX1 - filletX0;
    const fh = filletY1 - filletY0;
    if (fw >= 0.5 && fh >= 0.5) {
      const dims = clampPerAxisMapDims(fw, fh, maxDim);
      tiles.push({ x: filletX0, y: filletY0, width: fw, height: fh, mapW: dims.mapW, mapH: dims.mapH });
    }

    const hx0 = g.flipX ? 0 : filletX1;
    const hx1 = g.flipX ? filletX0 : width;
    const hw = hx1 - hx0;
    const hh = horizY1 - horizY0;
    if (hw >= 0.5 && hh >= 0.5) {
      tiles.push({
        x: hx0,
        y: horizY0,
        width: hw,
        height: hh,
        mapW: 2,
        mapH: Math.max(2, Math.min(maxDim, Math.ceil(hh))),
      });
    }

    const vy0 = g.flipY ? filletY1 : 0;
    const vy1 = g.flipY ? height : filletY0;
    const vw = vertX1 - vertX0;
    const vh = vy1 - vy0;
    if (vw >= 0.5 && vh >= 0.5) {
      tiles.push({
        x: vertX0,
        y: vy0,
        width: vw,
        height: vh,
        mapW: Math.max(2, Math.min(maxDim, Math.ceil(vw))),
        mapH: 2,
      });
    }

    if (tiles.length > 0) {
      return tiles;
    }
  }

  // 2. Rect: 1:1 constant-axis strip when open on both ends, 3-tile cap+strip+cap when wide/tall,
  //    or 8-tile 1:1 perimeter ring when both axes exceed maxDim (e.g. 340x800 Console / Overview)
  if (!shape || shape.kind === 'rect') {
    if (oe.left && oe.right && height <= maxDim) {
      return [
        {
          x: 0,
          y: 0,
          width,
          height,
          mapW: 2,
          mapH: Math.max(2, Math.min(maxDim, Math.ceil(height))),
        },
      ];
    }
    if (oe.top && oe.bottom && width <= maxDim) {
      return [
        {
          x: 0,
          y: 0,
          width,
          height,
          mapW: Math.max(2, Math.min(maxDim, Math.ceil(width))),
          mapH: 2,
        },
      ];
    }

    const capSpan = Math.max(4, Math.ceil(cornerSpan + Math.max(2, activeDepth) + 2));
    if (width > maxDim && height <= maxDim) {
      const leftCapW = oe.left ? 0 : Math.min(maxDim, Math.floor(width * 0.5), capSpan);
      const rightCapW = oe.right ? 0 : Math.min(maxDim, Math.floor(width * 0.5), capSpan);
      const midW = width - leftCapW - rightCapW;
      if (midW >= 2) {
        const mapH = Math.max(2, Math.min(maxDim, Math.ceil(height)));
        const tiles: PlannedMaskTile[] = [];
        if (leftCapW >= 2) {
          tiles.push({ x: 0, y: 0, width: leftCapW, height, mapW: leftCapW, mapH });
        }
        tiles.push({ x: leftCapW, y: 0, width: midW, height, mapW: 2, mapH });
        if (rightCapW >= 2) {
          tiles.push({
            x: width - rightCapW,
            y: 0,
            width: rightCapW,
            height,
            mapW: rightCapW,
            mapH,
          });
        }
        return tiles;
      }
    }

    if (height > maxDim && width <= maxDim) {
      const topCapH = oe.top ? 0 : Math.min(maxDim, Math.floor(height * 0.5), capSpan);
      const botCapH = oe.bottom ? 0 : Math.min(maxDim, Math.floor(height * 0.5), capSpan);
      const midH = height - topCapH - botCapH;
      if (midH >= 2) {
        const mapW = Math.max(2, Math.min(maxDim, Math.ceil(width)));
        const tiles: PlannedMaskTile[] = [];
        if (topCapH >= 2) {
          tiles.push({ x: 0, y: 0, width, height: topCapH, mapW, mapH: topCapH });
        }
        tiles.push({ x: 0, y: topCapH, width, height: midH, mapW, mapH: 2 });
        if (botCapH >= 2) {
          tiles.push({
            x: 0,
            y: height - botCapH,
            width,
            height: botCapH,
            mapW,
            mapH: botCapH,
          });
        }
        return tiles;
      }
    }

    if (width > maxDim && height > maxDim) {
      const leftCapW = oe.left ? 0 : Math.min(maxDim, Math.floor(width * 0.5), capSpan);
      const rightCapW = oe.right ? 0 : Math.min(maxDim, Math.floor(width * 0.5), capSpan);
      const topCapH = oe.top ? 0 : Math.min(maxDim, Math.floor(height * 0.5), capSpan);
      const botCapH = oe.bottom ? 0 : Math.min(maxDim, Math.floor(height * 0.5), capSpan);
      const midW = width - leftCapW - rightCapW;
      const midH = height - topCapH - botCapH;
      const bandDepth = Math.max(4, Math.min(maxDim, Math.ceil(Math.max(2, activeDepth) + 2)));
      if (midW >= 2 && midH >= 2) {
        const tiles: PlannedMaskTile[] = [];
        // Top row: strictly disjoint [0, leftCapW), [leftCapW, width - rightCapW), [width - rightCapW, width)
        if (leftCapW >= 2 && topCapH >= 2) {
          tiles.push({ x: 0, y: 0, width: leftCapW, height: topCapH, mapW: leftCapW, mapH: topCapH });
        }
        if (topCapH >= 2) {
          const stripH = Math.min(topCapH, bandDepth);
          tiles.push({ x: leftCapW, y: 0, width: midW, height: stripH, mapW: 2, mapH: stripH });
        }
        if (rightCapW >= 2 && topCapH >= 2) {
          tiles.push({
            x: width - rightCapW,
            y: 0,
            width: rightCapW,
            height: topCapH,
            mapW: rightCapW,
            mapH: topCapH,
          });
        }
        // Middle row: vertical side strips strictly inside [topCapH, height - botCapH)
        if (leftCapW >= 2) {
          const stripW = Math.min(leftCapW, bandDepth);
          tiles.push({ x: 0, y: topCapH, width: stripW, height: midH, mapW: stripW, mapH: 2 });
        }
        if (rightCapW >= 2) {
          const stripW = Math.min(rightCapW, bandDepth);
          tiles.push({
            x: width - stripW,
            y: topCapH,
            width: stripW,
            height: midH,
            mapW: stripW,
            mapH: 2,
          });
        }
        // Bottom row: strictly disjoint along [height - botCapH, height)
        if (leftCapW >= 2 && botCapH >= 2) {
          tiles.push({
            x: 0,
            y: height - botCapH,
            width: leftCapW,
            height: botCapH,
            mapW: leftCapW,
            mapH: botCapH,
          });
        }
        if (botCapH >= 2) {
          const stripH = Math.min(botCapH, bandDepth);
          tiles.push({
            x: leftCapW,
            y: height - stripH,
            width: midW,
            height: stripH,
            mapW: 2,
            mapH: stripH,
          });
        }
        if (rightCapW >= 2 && botCapH >= 2) {
          tiles.push({
            x: width - rightCapW,
            y: height - botCapH,
            width: rightCapW,
            height: botCapH,
            mapW: rightCapW,
            mapH: botCapH,
          });
        }
        if (tiles.length > 0) {
          return tiles;
        }
      }
    }
  }

  // 3. Default single full-box bitmap (small rects, closed l-panel, hollow-rect)
  const { mapW, mapH } = clampPerAxisMapDims(width, height, maxDim);
  return [{ x: 0, y: 0, width, height, mapW, mapH }];
}

function resolveSingleClosedRectEdge(
  shape: SoftGlassShape | undefined
): 'top' | 'right' | 'bottom' | 'left' | null {
  if (shape && shape.kind !== 'rect') {
    return null;
  }
  const oe = resolveOpenEdges(shape);
  if (!oe.any) {
    return null;
  }
  const closed: Array<'top' | 'right' | 'bottom' | 'left'> = [];
  if (!oe.top) closed.push('top');
  if (!oe.right) closed.push('right');
  if (!oe.bottom) closed.push('bottom');
  if (!oe.left) closed.push('left');
  return closed.length === 1 ? closed[0] : null;
}

function buildStraightEdgeStripTap(
  doc: Document,
  boxX: number,
  boxY: number,
  boxW: number,
  boxH: number,
  horizontalStrip: boolean,
  nx: number,
  ny: number,
  edgeCoord: number,
  inwardLim: number,
  innerFadeSpan: number,
  guardPad: number,
  outerFadeSpan: number,
  shiftPx: number,
  maxDim: number
): BuiltOctantTapCanvas | null {
  if (boxW < 0.5 || boxH < 0.5 || shiftPx <= 0.05) {
    return null;
  }
  const crossSpan = horizontalStrip ? boxH : boxW;
  const crossSteps = Math.max(4, Math.min(maxDim, Math.ceil(crossSpan) + 2));
  const mapW = horizontalStrip ? 2 : crossSteps;
  const mapH = horizontalStrip ? crossSteps : 2;
  const invCross = crossSpan / Math.max(1, crossSteps - 2);
  const alphas = new Uint8Array(mapW * mapH);
  let anyNonZero = false;

  for (let i = 1; i < crossSteps - 1; i++) {
    const coord = (horizontalStrip ? boxY : boxX) + (i - 0.5) * invCross;
    const signedDist = (coord - edgeCoord) * (horizontalStrip ? ny : nx);
    const depth = -signedDist;
    if (depth >= inwardLim || depth <= -guardPad) {
      continue;
    }
    const wInner = clamp((inwardLim - depth) / innerFadeSpan, 0, 1);
    const wOuter = clamp((depth + guardPad) / outerFadeSpan, 0, 1);
    const a = clamp(Math.round(wInner * wOuter * 255), 0, 255);
    if (a > 0) {
      anyNonZero = true;
      if (horizontalStrip) {
        alphas[i * 2] = a;
        alphas[i * 2 + 1] = a;
      } else {
        alphas[i] = a;
        alphas[mapW + i] = a;
      }
    }
  }

  if (!anyNonZero) {
    return null;
  }

  const ang = Math.atan2(-ny, -nx);
  const octant = (Math.round((((ang * (4 / Math.PI)) % 8) + 8) % 8) & 7);
  const padCoord = invCross;
  return {
    octant,
    canvas: fillAlphaDirectCanvas(doc, mapW, mapH, alphas),
    dx: nx * shiftPx,
    dy: ny * shiftPx,
    qx: horizontalStrip ? boxX : boxX - padCoord,
    qy: horizontalStrip ? boxY - padCoord : boxY,
    qw: horizontalStrip ? boxW : boxW + padCoord * 2,
    qh: horizontalStrip ? boxH + padCoord * 2 : boxH,
  };
}

function buildLocalizedOpenEdgeTaps(
  doc: Document,
  width: number,
  height: number,
  cornerRadius: number,
  squircleExponent: number,
  shape: SoftGlassShape | undefined,
  guardPad: number,
  inwardLim: number,
  innerFadeSpan: number,
  outerFadeSpan: number,
  shiftPx: number,
  maxDim: number
): BuiltOctantTapCanvas[] | null {
  const singleEdge = resolveSingleClosedRectEdge(shape);
  if (singleEdge) {
    let tap: BuiltOctantTapCanvas | null = null;
    if (singleEdge === 'bottom') {
      const y0 = Math.max(-guardPad, height - inwardLim);
      const y1 = height + guardPad;
      tap = buildStraightEdgeStripTap(
        doc, -guardPad, y0, width + guardPad * 2, y1 - y0,
        true, 0, 1, height, inwardLim, innerFadeSpan, guardPad, outerFadeSpan, shiftPx, maxDim
      );
    } else if (singleEdge === 'top') {
      const y0 = -guardPad;
      const y1 = Math.min(height + guardPad, inwardLim);
      tap = buildStraightEdgeStripTap(
        doc, -guardPad, y0, width + guardPad * 2, y1 - y0,
        true, 0, -1, 0, inwardLim, innerFadeSpan, guardPad, outerFadeSpan, shiftPx, maxDim
      );
    } else if (singleEdge === 'right') {
      const x0 = Math.max(-guardPad, width - inwardLim);
      const x1 = width + guardPad;
      tap = buildStraightEdgeStripTap(
        doc, x0, -guardPad, x1 - x0, height + guardPad * 2,
        false, 1, 0, width, inwardLim, innerFadeSpan, guardPad, outerFadeSpan, shiftPx, maxDim
      );
    } else {
      const x0 = -guardPad;
      const x1 = Math.min(width + guardPad, inwardLim);
      tap = buildStraightEdgeStripTap(
        doc, x0, -guardPad, x1 - x0, height + guardPad * 2,
        false, -1, 0, 0, inwardLim, innerFadeSpan, guardPad, outerFadeSpan, shiftPx, maxDim
      );
    }
    return tap ? [tap] : [];
  }

  const oe = resolveOpenEdges(shape);
  if (!shape || shape.kind !== 'l-panel' || !oe.allOuter) {
    return null;
  }

  const g = resolveLPanelGeometry(
    width,
    height,
    cornerRadius,
    squircleExponent,
    shape.orientation,
    shape.armWidth,
    shape.armHeight,
    shape.innerCornerRadius
  );
  const armX = g.flipX ? width - g.armW : g.armW;
  // Canonical l-panel is 'bottom-left' (horizontal arm at bottom, inner edge y = height - armH, normal -Y).
  // flipY=true ('top-left' / 'top-right') places horizontal arm at top (inner edge y = armH, normal +Y).
  const armY = g.flipY ? g.armH : height - g.armH;
  const rIn = g.innerFilletSpan;
  const dirX = g.flipX ? -1 : 1;
  const dirY = g.flipY ? 1 : -1;

  // Fillet square spans [armX - inwardLim, armX + rIn] x [armY - inwardLim, armY + rIn] (reflected per orientation),
  // meeting the straight horizontal strip at x = armX + dirX * rIn and the straight vertical strip at y = armY + dirY * rIn.
  const fx0 = g.flipX
    ? Math.max(-guardPad, Math.floor(armX - rIn))
    : Math.max(-guardPad, Math.floor(armX - inwardLim));
  const fx1 = g.flipX
    ? Math.min(width + guardPad, Math.ceil(armX + inwardLim))
    : Math.min(width + guardPad, Math.ceil(armX + rIn));
  const fy0 = g.flipY
    ? Math.max(-guardPad, Math.floor(armY - inwardLim))
    : Math.max(-guardPad, Math.floor(armY - rIn));
  const fy1 = g.flipY
    ? Math.min(height + guardPad, Math.ceil(armY + rIn))
    : Math.min(height + guardPad, Math.ceil(armY + inwardLim));

  const taps: BuiltOctantTapCanvas[] = [];

  // 1. Localized 1:1 diagonal concave fillet tap (single diagonal octant pointing into notch: 5/7/3/1)
  const fw = fx1 - fx0;
  const fh = fy1 - fy0;
  if (fw >= 1 && fh >= 1 && shiftPx > 0.05) {
    const { mapW, mapH } = clampPerAxisMapDims(fw, fh, maxDim);
    const invScaleX = fw / mapW;
    const invScaleY = fh / mapH;
    const alphas = new Uint8Array(mapW * mapH);
    let anyNonZero = false;
    for (let py = 0; py < mapH; py++) {
      const y = fy0 + (py + 0.5) * invScaleY;
      const rowIdx = py * mapW;
      for (let px = 0; px < mapW; px++) {
        const x = fx0 + (px + 0.5) * invScaleX;
        const sdf = evaluateShapeSdf(
          x,
          y,
          width,
          height,
          cornerRadius,
          squircleExponent,
          shape
        );
        const depth = -sdf.distance;
        if (depth >= inwardLim || depth <= -guardPad) {
          continue;
        }
        const wInner = clamp((inwardLim - depth) / innerFadeSpan, 0, 1);
        const wOuter = clamp((depth + guardPad) / outerFadeSpan, 0, 1);
        const a = clamp(Math.round(wInner * wOuter * 255), 0, 255);
        if (a > 0) {
          alphas[rowIdx + px] = a;
          anyNonZero = true;
        }
      }
    }
    if (anyNonZero) {
      const nxDiag = dirX * Math.SQRT1_2;
      const nyDiag = dirY * Math.SQRT1_2;
      const ang = Math.atan2(-nyDiag, -nxDiag);
      const octant = Math.round((((ang * (4 / Math.PI)) % 8) + 8) % 8) & 7;
      taps.push({
        octant,
        canvas: fillAlphaDirectCanvas(doc, mapW, mapH, alphas),
        dx: nxDiag * shiftPx,
        dy: nyDiag * shiftPx,
        qx: fx0,
        qy: fy0,
        qw: fw,
        qh: fh,
      });
    }
  }

  // 2. Horizontal inner edge straight strip (strictly beyond fillet X, with full guardPad across depth=0)
  const hx0 = g.flipX ? -guardPad : fx1;
  const hx1 = g.flipX ? fx0 : width + guardPad;
  const hy0 = g.flipY
    ? Math.max(-guardPad, armY - inwardLim)
    : Math.max(-guardPad, armY - guardPad);
  const hy1 = g.flipY
    ? Math.min(height + guardPad, armY + guardPad)
    : Math.min(height + guardPad, armY + inwardLim);
  const hTap = buildStraightEdgeStripTap(
    doc,
    hx0,
    hy0,
    hx1 - hx0,
    hy1 - hy0,
    true,
    0,
    dirY,
    armY,
    inwardLim,
    innerFadeSpan,
    guardPad,
    outerFadeSpan,
    shiftPx,
    maxDim
  );
  if (hTap) {
    taps.push(hTap);
  }

  // 3. Vertical inner edge straight strip (strictly beyond fillet Y, with full guardPad across depth=0)
  const vx0 = g.flipX
    ? Math.max(-guardPad, armX - guardPad)
    : Math.max(-guardPad, armX - inwardLim);
  const vx1 = g.flipX
    ? Math.min(width + guardPad, armX + inwardLim)
    : Math.min(width + guardPad, armX + guardPad);
  const vy0 = g.flipY ? fy1 : -guardPad;
  const vy1 = g.flipY ? height + guardPad : fy0;
  const vTap = buildStraightEdgeStripTap(
    doc,
    vx0,
    vy0,
    vx1 - vx0,
    vy1 - vy0,
    false,
    dirX,
    0,
    armX,
    inwardLim,
    innerFadeSpan,
    guardPad,
    outerFadeSpan,
    shiftPx,
    maxDim
  );
  if (vTap) {
    taps.push(vTap);
  }

  return taps;
}

function fillAlphaDirectCanvas(
  doc: Document,
  mapW: number,
  mapH: number,
  alphas: Uint8Array
): HTMLCanvasElement {
  const canvas = createOffscreenCanvas(doc, mapW, mapH);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return canvas;
  }
  const img = ctx.createImageData(mapW, mapH);
  const data = img.data;
  for (let i = 0, p = 0; i < alphas.length; i++, p += 4) {
    const a = alphas[i];
    if (a > 0) {
      data[p] = 255;
      data[p + 1] = 255;
      data[p + 2] = 255;
      data[p + 3] = a;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

interface BuiltGpuRefractionShell {
  shiftPx: number;
  taps: BuiltOctantTapCanvas[];
  postMaskTiles: BuiltMaskTile[];
}

/**
 * Generates undiluted multi-shell (1..4 shells) tight-bbox-cropped alpha-direct
 * (RGB=255, weight in Alpha) 8-octant leaf `<feMerge>` refraction tap canvases +
 * isolated post-blur bevel masks (`gpm_s*`).
 *
 * Key physics:
 * - Pre-blur octant wedges extend inward past each shell's post-blur active zone
 *   by the blur support margin (`blurMargin`), preventing `feGaussianBlur` from
 *   diluting the refracted bevel with unshifted interior `SourceGraphic`.
 * - Up to 4 logarithmically spaced shells (`0.20 / 0.45 / 0.74 / 1.00 * maxShift`)
 *   reproduce Soft Glass's steep continuous inward bevel refraction curve with
 *   0 CPU `feDisplacementMap`s and 0 post-blur `feOffset`s.
 */
function renderGpuRefractionCanvases(
  doc: Document,
  rawParams: GpuRefractionMapParams
): {
  shells: BuiltGpuRefractionShell[];
  paddedWidth: number;
  paddedHeight: number;
  guardPad: number;
} {
  const params: GpuRefractionMapParams = {
    ...rawParams,
    width: sanitizeDim(rawParams.width),
    height: sanitizeDim(rawParams.height),
    guardPad: sanitizeNonNeg(rawParams.guardPad),
    cornerRadius: sanitizeNonNeg(rawParams.cornerRadius),
    bevelWidth: sanitizeNonNeg(rawParams.bevelWidth),
    effectiveScale: sanitizeNonNeg(rawParams.effectiveScale),
    chromaticDispersion: sanitizeNonNeg(rawParams.chromaticDispersion),
  };
  const oe = resolveOpenEdges(params.shape);
  const isSimpleRect = (!params.shape || params.shape.kind === 'rect') && !oe.any;
  const guardPad = Math.max(0, Math.round(params.guardPad));
  const paddedWidth = params.width + guardPad * 2;
  const paddedHeight = params.height + guardPad * 2;

  const rawBaseShift =
    Math.max(0, params.effectiveScale * 0.5) +
    Math.max(0, params.chromaticDispersion) * 0.75;
  const maxAllowedRectShift = Math.min(params.width, params.height) * 0.47;
  const maxShift = isSimpleRect
    ? Math.min(maxAllowedRectShift, rawBaseShift * 1.24)
    : rawBaseShift * 1.24;

  const bevel = computeEffectiveBevelWidth(
    params.width,
    params.height,
    params.bevelWidth,
    params.shape
  );

  if (bevel <= 0.1 || maxShift <= 0.05) {
    return {
      shells: [],
      paddedWidth,
      paddedHeight,
      guardPad,
    };
  }

  let candidateShifts: number[];
  if (maxShift <= 28) {
    candidateShifts = [maxShift];
  } else if (maxShift <= 54) {
    candidateShifts = [maxShift * 0.42, maxShift];
  } else if (maxShift <= 84) {
    candidateShifts = [maxShift * 0.26, maxShift * 0.6, maxShift];
  } else {
    // 4-shell exact Soft Glass bevel stops (~24 / 54 / 88 / 119px at default 119px shift):
    // lands directly on inner slope, d=5..6 bright ridge, d=4 concave valley, and d=2..3 outer bevel
    candidateShifts = [
      maxShift * 0.2,
      maxShift * 0.45,
      maxShift * 0.74,
      maxShift,
    ];
  }

  const shellCount = candidateShifts.length;
  const minDim = Math.max(1, Math.min(params.width, params.height));
  const minBar = computeMinBarThickness(params.width, params.height, params.shape);
  const maxSafeWedge = Math.min(
    76,
    isSimpleRect
      ? 0.46 * minDim
      : oe.any
        ? 0.44 * minBar
        : Math.min(0.46 * minDim, 0.44 * minBar)
  );
  const blurMargin = Math.min(44, Math.max(14, guardPad - 4));

  const preInwardLimits: number[] = [];
  const innerFadeSpans: number[] = [];
  let maxPreWedge = bevel;
  for (let s = 0; s < shellCount; s++) {
    let postMaxDepth = bevel;
    if (s > 0) {
      const prevRatio = clamp(candidateShifts[s - 1] / Math.max(0.1, maxShift), 0.01, 0.99);
      const uEffMax = clamp(-Math.log(prevRatio) / 5.3, 0, 1);
      postMaxDepth = bevel * (0.135 + 0.865 * uEffMax) + 2.0;
    }
    const inwardLim = Math.max(
      Math.min(bevel, maxSafeWedge),
      Math.min(maxSafeWedge, postMaxDepth + blurMargin)
    );
    preInwardLimits.push(inwardLim);
    innerFadeSpans.push(Math.min(12, Math.max(2.5, inwardLim * 0.28)));
    if (inwardLim > maxPreWedge) {
      maxPreWedge = inwardLim;
    }
  }

  const cornerSpan = computeSquircleCornerSpan(
    params.width,
    params.height,
    params.cornerRadius,
    params.squircleExponent
  );
  const cornerInset = computeCornerInset(cornerSpan, params.squircleExponent);
  const outerFadeSpan = Math.min(8, Math.max(2, guardPad * 0.15));

  const activeShellCandidates: Array<{
    shiftPx: number;
    taps: BuiltOctantTapCanvas[];
  }> = [];

  // Fast localized 1:1 tap builder for open-outer L-panel (Region A) and single-closed-edge rect (collapsed topbar)
  const useLocalizedOpenTaps =
    (params.shape?.kind === 'l-panel' && oe.allOuter) ||
    resolveSingleClosedRectEdge(params.shape) !== null;

  if (useLocalizedOpenTaps) {
    for (let s = 0; s < shellCount; s++) {
      const locTaps = buildLocalizedOpenEdgeTaps(
        doc,
        params.width,
        params.height,
        params.cornerRadius,
        params.squircleExponent,
        params.shape,
        guardPad,
        preInwardLimits[s],
        innerFadeSpans[s],
        outerFadeSpan,
        candidateShifts[s],
        MAX_GPU_REFRACT_DIM
      );
      if (locTaps && locTaps.length > 0) {
        activeShellCandidates.push({
          shiftPx: candidateShifts[s],
          taps: locTaps,
        });
      }
    }
  } else {
    const { mapW, mapH } = clampPerAxisMapDims(
      paddedWidth,
      paddedHeight,
      MAX_GPU_REFRACT_DIM
    );
    const texelCount = mapW * mapH;
    const invScaleX = paddedWidth / mapW;
    const invScaleY = paddedHeight / mapH;

    // Split !isSimpleRect octants into 2 disjoint half-planes (16 buckets) so opposite outer vs
    // inner hole/arm walls get tight separate strip bboxes instead of bridging across the hole!
    const splitHalfPlanes = !isSimpleRect;
    const bucketCount = splitHalfPlanes ? 16 : 8;
    const halfMapW = mapW * 0.5;
    const halfMapH = mapH * 0.5;

    const octAlphasPerShell: Uint8Array[][] = [];
    const minPxPerShell: Int32Array[] = [];
    const maxPxPerShell: Int32Array[] = [];
    const minPyPerShell: Int32Array[] = [];
    const maxPyPerShell: Int32Array[] = [];

    for (let s = 0; s < shellCount; s++) {
      const octAlphas: Uint8Array[] = [];
      for (let slot = 0; slot < bucketCount; slot++) {
        octAlphas.push(new Uint8Array(texelCount));
      }
      octAlphasPerShell.push(octAlphas);
      minPxPerShell.push(new Int32Array(bucketCount).fill(mapW));
      maxPxPerShell.push(new Int32Array(bucketCount).fill(-1));
      minPyPerShell.push(new Int32Array(bucketCount).fill(mapH));
      maxPyPerShell.push(new Int32Array(bucketCount).fill(-1));
    }

    const activeSpan = guardPad + maxPreWedge + cornerInset + 3;
    const activeMarginX = Math.ceil(activeSpan / invScaleX);
    const activeMarginY = Math.ceil(activeSpan / invScaleY);
    const skipMinX = activeMarginX;
    const skipMaxX = mapW - activeMarginX;
    const skipMinY = activeMarginY;
    const skipMaxY = mapH - activeMarginY;
    const canSkipInterior =
      isSimpleRect && skipMaxX > skipMinX && skipMaxY > skipMinY;

    const invOctStep = 4 / Math.PI;

    for (let py = 0; py < mapH; py++) {
      const y = -guardPad + (py + 0.5) * invScaleY;
      const rowInSkipBand = canSkipInterior && py >= skipMinY && py < skipMaxY;
      const rowIdx = py * mapW;

      for (let px = 0; px < mapW; px++) {
        if (rowInSkipBand && px === skipMinX) {
          px = skipMaxX - 1;
          continue;
        }

        const x = -guardPad + (px + 0.5) * invScaleX;
        const outerSdf = evaluateSquircleSdf(
          x,
          y,
          params.width,
          params.height,
          cornerSpan,
          params.squircleExponent
        );
        const sdf = isSimpleRect
          ? outerSdf
          : evaluateShapeSdf(
              x,
              y,
              params.width,
              params.height,
              params.cornerRadius,
              params.squircleExponent,
              params.shape
            );

        const depth = -sdf.distance;
        if (depth >= maxPreWedge || depth <= -guardPad) {
          continue;
        }

        // For hollow-rect / closed l-panel, do NOT shift inside internal holes/notches
        const isInternalCutout =
          !isSimpleRect && outerSdf.distance < -2.0 && depth < -1.5;
        if (isInternalCutout) {
          continue;
        }

        const nLen = Math.hypot(sdf.nx, sdf.ny);
        if (nLen < 1e-5) {
          continue;
        }

        const wOuter = clamp((depth + guardPad) / outerFadeSpan, 0, 1);
        if (wOuter <= 0.002) {
          continue;
        }

        const ang = Math.atan2(-sdf.ny, -sdf.nx);
        const oct = (((ang * invOctStep) % 8) + 8) % 8;
        const octFloor = Math.floor(oct);
        const k0 = octFloor & 7;
        const k1 = (k0 + 1) & 7;
        const f = oct - octFloor;
        const ti = rowIdx + px;

        const checkX =
          !isSimpleRect && depth < 0
            ? clamp(x - sdf.nx * sdf.distance, 2, params.width - 2)
            : x;
        const checkY =
          !isSimpleRect && depth < 0
            ? clamp(y - sdf.ny * sdf.distance, 2, params.height - 2)
            : y;
        const holeEdgeFade =
          !isSimpleRect && depth < -1.0 && outerSdf.distance <= 0
            ? clamp((depth + 3.0) * 0.5, 0, 1)
            : 1;

        for (let s = 0; s < shellCount; s++) {
          const inwardLim = preInwardLimits[s];
          if (depth >= inwardLim) {
            continue;
          }
          const wInner = clamp((inwardLim - depth) / innerFadeSpans[s], 0, 1);
          let w = wInner * wOuter * holeEdgeFade;
          if (!isSimpleRect && params.shape && w > 0.002) {
            w = clampRefractionWeightToGlass(
              checkX,
              checkY,
              sdf.nx,
              sdf.ny,
              w,
              candidateShifts[s] + 1.5,
              params.width,
              params.height,
              params.cornerRadius,
              params.squircleExponent,
              params.shape
            );
          }
          if (w <= 0.002) {
            continue;
          }

          writeSequentialOctantPair(
            octAlphasPerShell[s],
            minPxPerShell[s],
            maxPxPerShell[s],
            minPyPerShell[s],
            maxPyPerShell[s],
            px,
            py,
            halfMapW,
            halfMapH,
            splitHalfPlanes,
            ti,
            k0,
            k1,
            f,
            w
          );
        }
      }
    }

    for (let s = 0; s < shellCount; s++) {
      const taps = buildCroppedOctantTapCanvases(
        doc,
        mapW,
        mapH,
        -guardPad,
        -guardPad,
        invScaleX,
        invScaleY,
        candidateShifts[s],
        splitHalfPlanes,
        octAlphasPerShell[s],
        minPxPerShell[s],
        maxPxPerShell[s],
        minPyPerShell[s],
        maxPyPerShell[s]
      );
      if (taps.length > 0) {
        activeShellCandidates.push({
          shiftPx: candidateShifts[s],
          taps,
        });
      }
    }
  }

  if (activeShellCandidates.length === 0) {
    return {
      shells: [],
      paddedWidth,
      paddedHeight,
      guardPad,
    };
  }

  // Post-blur bevel isolation masks over [0, 0, width, height] using exact 1:1 disjoint edge tiles
  // when wide/tall or open-outer L-panel (all tiles <= MAX_POST_MASK_DIM = 256)
  const activeCount = activeShellCandidates.length;
  const plannedTiles = planDisjointMaskTiles(
    params.width,
    params.height,
    cornerSpan,
    bevel,
    2,
    MAX_POST_MASK_DIM,
    params.shape,
    params.squircleExponent
  );
  const prevShifts: number[] = [];
  const invShiftSpans: number[] = [];
  const shellTiles: BuiltMaskTile[][] = [];
  const postMaskAny: boolean[] = [];

  for (let s = 0; s < activeCount; s++) {
    const prevS = s === 0 ? 0 : activeShellCandidates[s - 1].shiftPx;
    prevShifts.push(prevS);
    invShiftSpans.push(
      1 / Math.max(0.1, activeShellCandidates[s].shiftPx - prevS)
    );
    shellTiles.push([]);
    postMaskAny.push(false);
  }

  const singleFullBox =
    plannedTiles.length === 1 &&
    plannedTiles[0].x === 0 &&
    plannedTiles[0].y === 0 &&
    plannedTiles[0].width === params.width &&
    plannedTiles[0].height === params.height;

  for (let tIdx = 0; tIdx < plannedTiles.length; tIdx++) {
    const tile = plannedTiles[tIdx];
    const tileAlphas: Uint8Array[] = [];
    const tileHasData: boolean[] = [];
    for (let s = 0; s < activeCount; s++) {
      tileAlphas.push(new Uint8Array(tile.mapW * tile.mapH));
      tileHasData.push(false);
    }

    const invMaskX = tile.width / tile.mapW;
    const invMaskY = tile.height / tile.mapH;
    const maskActiveSpan = bevel + cornerInset + 3;
    const maskActiveMarginX = Math.ceil(maskActiveSpan / invMaskX);
    const maskActiveMarginY = Math.ceil(maskActiveSpan / invMaskY);
    const sMinX = maskActiveMarginX;
    const sMaxX = tile.mapW - maskActiveMarginX;
    const sMinY = maskActiveMarginY;
    const sMaxY = tile.mapH - maskActiveMarginY;
    const canSkipMask =
      singleFullBox && isSimpleRect && sMaxX > sMinX && sMaxY > sMinY;

    for (let py = 0; py < tile.mapH; py++) {
      const y = tile.y + (py + 0.5) * invMaskY;
      const rowSkip = canSkipMask && py >= sMinY && py < sMaxY;
      const rowIdx = py * tile.mapW;
      for (let px = 0; px < tile.mapW; px++) {
        if (rowSkip && px === sMinX) {
          px = sMaxX - 1;
          continue;
        }
        const x = tile.x + (px + 0.5) * invMaskX;
        const sdf = isSimpleRect
          ? evaluateSquircleSdf(
              x,
              y,
              params.width,
              params.height,
              cornerSpan,
              params.squircleExponent
            )
          : evaluateShapeSdf(
              x,
              y,
              params.width,
              params.height,
              params.cornerRadius,
              params.squircleExponent,
              params.shape
            );
        const depth = -sdf.distance;
        if (depth >= bevel || (!isSimpleRect && depth < -1.2)) {
          continue;
        }
        const u0 = depth <= 0 ? 0 : depth / bevel;
        const uEff0 = u0 <= 0.135 ? 0 : (u0 - 0.135) / 0.865;
        const wTotal = Math.exp(-5.3 * uEff0) * (1 - uEff0 * uEff0);
        const desiredShift = wTotal * maxShift;
        const edgeFade = !isSimpleRect && depth < 0 ? clamp(depth + 1.1, 0, 1) : 1;

        for (let s = 0; s < activeCount; s++) {
          const rawPm =
            clamp((desiredShift - prevShifts[s]) * invShiftSpans[s], 0, 1) *
            edgeFade;
          if (rawPm <= 0.002) {
            continue;
          }
          let pm = rawPm;
          if (!isSimpleRect && params.shape && !useLocalizedOpenTaps) {
            pm = clampRefractionWeightToGlass(
              x,
              y,
              sdf.nx,
              sdf.ny,
              pm,
              activeShellCandidates[s].shiftPx + 1.5,
              params.width,
              params.height,
              params.cornerRadius,
              params.squircleExponent,
              params.shape
            );
          }
          const byteVal = clamp(Math.round(pm * 255), 0, 255);
          if (byteVal > 0) {
            tileAlphas[s][rowIdx + px] = byteVal;
            tileHasData[s] = true;
            postMaskAny[s] = true;
          }
        }
      }
    }

    for (let s = 0; s < activeCount; s++) {
      if (tileHasData[s] || singleFullBox) {
        shellTiles[s].push({
          canvas: fillAlphaDirectCanvas(doc, tile.mapW, tile.mapH, tileAlphas[s]),
          x: tile.x,
          y: tile.y,
          width: tile.width,
          height: tile.height,
        });
      }
    }
  }

  const builtShells: BuiltGpuRefractionShell[] = [];
  for (let s = 0; s < activeCount; s++) {
    if (!postMaskAny[s] || shellTiles[s].length === 0) {
      continue;
    }
    builtShells.push({
      shiftPx: activeShellCandidates[s].shiftPx,
      taps: activeShellCandidates[s].taps,
      postMaskTiles: shellTiles[s],
    });
  }

  return {
    shells: builtShells,
    paddedWidth,
    paddedHeight,
    guardPad,
  };
}

/**
 * Generates wide pre-blur grazing-angle inward rim lensing octant tap canvases
 * (`p - effectiveShift * n`) over `depth in [-padRimLens, wedgeInwardLimit]` capped at
 * `MAX_RIM_LENS_DIM = 84` so `feGaussianBlur(effectiveLensBlur)` runs AFTER leaf `<feMerge>`
 * with 0 post-blur `feOffset`s and >95% undiluted lensed texel coverage!
 */
function renderRimLensingCanvases(
  doc: Document,
  rawParams: RimLensingMapParams
): {
  taps: BuiltOctantTapCanvas[];
  paddedWidth: number;
  paddedHeight: number;
  guardPad: number;
  effectiveShift: number;
  effectiveLensBlur: number;
} {
  const params: RimLensingMapParams = {
    ...rawParams,
    width: sanitizeDim(rawParams.width),
    height: sanitizeDim(rawParams.height),
    cornerRadius: sanitizeNonNeg(rawParams.cornerRadius),
    rimInwardShift: sanitizeNonNeg(rawParams.rimInwardShift),
    rimLensingBlur: sanitizeNonNeg(rawParams.rimLensingBlur, 2),
  };
  const oe = resolveOpenEdges(params.shape);
  const isSimpleRect = (!params.shape || params.shape.kind === 'rect') && !oe.any;
  const geom = computeEffectiveRimLensing(
    params.width,
    params.height,
    params.rimInwardShift,
    params.rimLensingBlur,
    params.shape
  );
  const guardPad = geom.padRimLens;
  const paddedWidth = params.width + guardPad * 2;
  const paddedHeight = params.height + guardPad * 2;

  if (geom.effectiveShift <= 0.5 || geom.wedgeInwardLimit <= 0.5) {
    return {
      taps: [],
      paddedWidth,
      paddedHeight,
      guardPad,
      effectiveShift: geom.effectiveShift,
      effectiveLensBlur: geom.effectiveLensBlur,
    };
  }

  const innerFadeSpan = Math.min(
    12,
    Math.max(2, geom.wedgeInwardLimit * 0.35)
  );
  const outerFadeSpan = Math.min(8, Math.max(2, guardPad * 0.15));

  const localizedTaps = buildLocalizedOpenEdgeTaps(
    doc,
    params.width,
    params.height,
    params.cornerRadius,
    params.squircleExponent,
    params.shape,
    guardPad,
    geom.wedgeInwardLimit,
    innerFadeSpan,
    outerFadeSpan,
    geom.effectiveShift,
    MAX_RIM_LENS_DIM
  );
  if (localizedTaps !== null) {
    return {
      taps: localizedTaps,
      paddedWidth,
      paddedHeight,
      guardPad,
      effectiveShift: geom.effectiveShift,
      effectiveLensBlur: geom.effectiveLensBlur,
    };
  }

  const { mapW, mapH } = clampPerAxisMapDims(
    paddedWidth,
    paddedHeight,
    MAX_RIM_LENS_DIM
  );
  const texelCount = mapW * mapH;
  const invScaleX = paddedWidth / mapW;
  const invScaleY = paddedHeight / mapH;

  const splitHalfPlanes = !isSimpleRect;
  const bucketCount = splitHalfPlanes ? 16 : 8;
  const halfMapW = mapW * 0.5;
  const halfMapH = mapH * 0.5;

  const octAlphas: Uint8Array[] = [];
  const minPx = new Int32Array(bucketCount).fill(mapW);
  const maxPx = new Int32Array(bucketCount).fill(-1);
  const minPy = new Int32Array(bucketCount).fill(mapH);
  const maxPy = new Int32Array(bucketCount).fill(-1);

  for (let slot = 0; slot < bucketCount; slot++) {
    octAlphas.push(new Uint8Array(texelCount));
  }

  const cornerSpan = computeSquircleCornerSpan(
    params.width,
    params.height,
    params.cornerRadius,
    params.squircleExponent
  );
  const cornerInset = computeCornerInset(cornerSpan, params.squircleExponent);
  const activeSpan = guardPad + geom.wedgeInwardLimit + cornerInset + 3;
  const activeMarginX = Math.ceil(activeSpan / invScaleX);
  const activeMarginY = Math.ceil(activeSpan / invScaleY);
  const skipMinX = activeMarginX;
  const skipMaxX = mapW - activeMarginX;
  const skipMinY = activeMarginY;
  const skipMaxY = mapH - activeMarginY;
  const canSkipInterior =
    isSimpleRect && skipMaxX > skipMinX && skipMaxY > skipMinY;

  const invOctStep = 4 / Math.PI;

  for (let py = 0; py < mapH; py++) {
    const y = -guardPad + (py + 0.5) * invScaleY;
    const rowInSkipBand = canSkipInterior && py >= skipMinY && py < skipMaxY;
    const rowIdx = py * mapW;

    for (let px = 0; px < mapW; px++) {
      if (rowInSkipBand && px === skipMinX) {
        px = skipMaxX - 1;
        continue;
      }

      const x = -guardPad + (px + 0.5) * invScaleX;
      const outerSdf = evaluateSquircleSdf(
        x,
        y,
        params.width,
        params.height,
        cornerSpan,
        params.squircleExponent
      );
      const sdf = isSimpleRect
        ? outerSdf
        : evaluateShapeSdf(
            x,
            y,
            params.width,
            params.height,
            params.cornerRadius,
            params.squircleExponent,
            params.shape
          );

      const depth = -sdf.distance;
      if (depth >= geom.wedgeInwardLimit || depth <= -guardPad) {
        continue;
      }

      // Skip internal holes / notches on hollow-rect & l-panel
      const isInternalCutout =
        !isSimpleRect && outerSdf.distance < -2.0 && depth < -1.5;
      if (isInternalCutout) {
        continue;
      }

      const nLen = Math.hypot(sdf.nx, sdf.ny);
      if (nLen < 1e-5) {
        continue;
      }

      const wInner = clamp(
        (geom.wedgeInwardLimit - depth) / innerFadeSpan,
        0,
        1
      );
      const wOuter = clamp((depth + guardPad) / outerFadeSpan, 0, 1);
      let w = wInner * wOuter;

      if (!isSimpleRect && params.shape && w > 0.002) {
        const checkX =
          depth < 0 ? clamp(x - sdf.nx * sdf.distance, 2, params.width - 2) : x;
        const checkY =
          depth < 0 ? clamp(y - sdf.ny * sdf.distance, 2, params.height - 2) : y;
        w = clampRefractionWeightToGlass(
          checkX,
          checkY,
          sdf.nx,
          sdf.ny,
          w,
          geom.effectiveShift + 1.5,
          params.width,
          params.height,
          params.cornerRadius,
          params.squircleExponent,
          params.shape
        );
        if (outerSdf.distance < -2.0 && depth < 0) {
          w *= clamp((depth + 1.5) / 1.5, 0, 1);
        }
      }

      if (w <= 0.002) {
        continue;
      }

      const ang = Math.atan2(-sdf.ny, -sdf.nx);
      const oct = (((ang * invOctStep) % 8) + 8) % 8;
      const octFloor = Math.floor(oct);
      const k0 = octFloor & 7;
      const k1 = (k0 + 1) & 7;
      const f = oct - octFloor;

      writeSequentialOctantPair(
        octAlphas,
        minPx,
        maxPx,
        minPy,
        maxPy,
        px,
        py,
        halfMapW,
        halfMapH,
        splitHalfPlanes,
        rowIdx + px,
        k0,
        k1,
        f,
        w
      );
    }
  }

  const taps = buildCroppedOctantTapCanvases(
    doc,
    mapW,
    mapH,
    -guardPad,
    -guardPad,
    invScaleX,
    invScaleY,
    geom.effectiveShift,
    splitHalfPlanes,
    octAlphas,
    minPx,
    maxPx,
    minPy,
    maxPy
  );

  return {
    taps,
    paddedWidth,
    paddedHeight,
    guardPad,
    effectiveShift: geom.effectiveShift,
    effectiveLensBlur: geom.effectiveLensBlur,
  };
}

/**
 * Computes normalized light vector pointing TOWARD the primary light source.
 * Uses CSS angle convention (135deg = top-left light source flowing to bottom-right).
 */
function computeLightSourceVector(angleDeg: number): { lx: number; ly: number } {
  const rad = (angleDeg * Math.PI) / 180;
  return {
    lx: -Math.sin(rad),
    ly: Math.cos(rad),
  };
}

/**
 * Generates disjoint 1:1 SDF Rim Mask PNG tiles (white RGB, optical rim intensity in Alpha)
 * for `rect`, `hollow-rect`, and `l-panel` (including open-outer-edge Region A).
 */
function renderRimMaskTiles(doc: Document, rawParams: RimMapParams): BuiltMaskTile[] {
  const params: RimMapParams = {
    ...rawParams,
    width: sanitizeDim(rawParams.width),
    height: sanitizeDim(rawParams.height),
    cornerRadius: sanitizeNonNeg(rawParams.cornerRadius),
  };

  const rimW = Math.max(0, params.rimWidth);
  const haloW = Math.max(0, params.rimInnerHaloWidth);
  const maxDepth = rimW + haloW * 2.6 + 2.0;

  if (rimW <= 0.02 && haloW <= 0.05) {
    const emptyCanvas = createOffscreenCanvas(doc, 2, 2);
    const ctx = emptyCanvas.getContext('2d');
    if (ctx) {
      ctx.putImageData(ctx.createImageData(2, 2), 0, 0);
    }
    return [{ canvas: emptyCanvas, x: 0, y: 0, width: params.width, height: params.height }];
  }

  const oe = resolveOpenEdges(params.shape);
  const isSimpleRect = (!params.shape || params.shape.kind === 'rect') && !oe.any;
  const cornerSpan = computeSquircleCornerSpan(
    params.width,
    params.height,
    params.cornerRadius,
    params.squircleExponent
  );
  const { lx, ly } = computeLightSourceVector(params.rimDirectionalAngle);
  const bias = clamp(params.rimDirectionalBias, 0, 1);
  const dilateOuter = params.dilateOuterEdge !== false;
  const haloDecay = Math.max(0.5, haloW * 0.44);
  const haloCutoff = rimW + haloW * 2.6;
  const cornerInset = computeCornerInset(cornerSpan, params.squircleExponent);

  const plannedTiles = planDisjointMaskTiles(
    params.width,
    params.height,
    cornerSpan,
    maxDepth,
    dilateOuter ? 4 : 2,
    MAX_RIM_MAP_DIM,
    params.shape,
    params.squircleExponent
  );
  const singleFullBox =
    plannedTiles.length === 1 &&
    plannedTiles[0].x === 0 &&
    plannedTiles[0].y === 0 &&
    plannedTiles[0].width === params.width &&
    plannedTiles[0].height === params.height;

  const built: BuiltMaskTile[] = [];

  for (let tIdx = 0; tIdx < plannedTiles.length; tIdx++) {
    const tile = plannedTiles[tIdx];
    const canvas = createOffscreenCanvas(doc, tile.mapW, tile.mapH);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      built.push({ canvas, x: tile.x, y: tile.y, width: tile.width, height: tile.height });
      continue;
    }

    const img = ctx.createImageData(tile.mapW, tile.mapH);
    const data = img.data;
    const invScaleX = tile.width / tile.mapW;
    const invScaleY = tile.height / tile.mapH;
    const effEdgeInvScale =
      tile.mapW === 2 && tile.width > 4
        ? invScaleY
        : tile.mapH === 2 && tile.height > 4
          ? invScaleX
          : Math.max(invScaleX, invScaleY);
    const dilateMargin = Math.max(3.5, 2.5 * effEdgeInvScale);

    const activeSpan =
      Math.max(maxDepth, dilateOuter ? dilateMargin : 1.5) + cornerInset + 3;
    const activeMarginX = Math.ceil(activeSpan / invScaleX);
    const activeMarginY = Math.ceil(activeSpan / invScaleY);
    const skipMinX = activeMarginX;
    const skipMaxX = tile.mapW - activeMarginX;
    const skipMinY = activeMarginY;
    const skipMaxY = tile.mapH - activeMarginY;
    const canSkipInterior =
      singleFullBox && isSimpleRect && skipMaxX > skipMinX && skipMaxY > skipMinY;

    for (let py = 0; py < tile.mapH; py++) {
      const y = tile.y + (py + 0.5) * invScaleY;
      const rowInSkipBand = canSkipInterior && py >= skipMinY && py < skipMaxY;
      const rowOffset = py * tile.mapW * 4;

      for (let px = 0; px < tile.mapW; px++) {
        if (rowInSkipBand && px === skipMinX) {
          px = skipMaxX - 1;
          continue;
        }

        const x = tile.x + (px + 0.5) * invScaleX;
        const sdf = isSimpleRect
          ? evaluateSquircleSdf(
              x,
              y,
              params.width,
              params.height,
              cornerSpan,
              params.squircleExponent
            )
          : evaluateShapeSdf(
              x,
              y,
              params.width,
              params.height,
              params.cornerRadius,
              params.squircleExponent,
              params.shape
            );

        const depth = -sdf.distance;
        const minDepth = dilateOuter ? -dilateMargin : -1.35;
        if (depth < minDepth || depth > maxDepth) {
          continue;
        }

        const outerFade = dilateOuter
          ? clamp(depth + dilateMargin, 0, 1)
          : clamp(depth + 1.3, 0, 1);
        if (outerFade <= 0.001) {
          continue;
        }

        const peakD = rimW > 0.02 ? Math.min(1.12, Math.max(0.85, rimW * 0.51)) : 0.6;
        let crispEdge = 0;
        if (rimW > 0.02) {
          if (dilateOuter && depth <= peakD) {
            const t = clamp(depth / Math.max(0.4, peakD), 0, 1);
            const s = t * t * (3 - 2 * t);
            crispEdge = 0.62 + 0.33 * s;
          } else {
            const sigmaOut = Math.max(0.45, peakD * 0.63);
            const sigmaIn = Math.max(0.42, rimW * 0.41);
            const delta = depth - peakD;
            const sigma = delta < 0 ? sigmaOut : sigmaIn;
            const ratio = delta / sigma;
            crispEdge = Math.exp(-0.5 * ratio * ratio) * 0.95;
          }
        }

        let innerHalo = 0;
        if (haloW > 0.05 && depth < haloCutoff) {
          const haloRamp = dilateOuter
            ? 0.5 + 0.5 * clamp(depth / Math.max(0.5, peakD), 0, 1)
            : clamp((depth + 0.2) / Math.max(0.6, peakD), 0, 1);
          const haloOffset = Math.max(0, depth - peakD);
          const expFalloff = Math.exp(-haloOffset / haloDecay);
          const windowU = clamp(
            (dilateOuter ? Math.max(0, depth) : depth) / Math.max(1, haloCutoff),
            0,
            1
          );
          const smoothWindow = 1 - windowU * windowU;
          innerHalo = haloRamp * expFalloff * smoothWindow * 0.22;
        }

        const radialAlpha = clamp(
          crispEdge + innerHalo - crispEdge * innerHalo * 0.45,
          0,
          1
        );
        if (radialAlpha <= 0.001) {
          continue;
        }

        const dot = sdf.nx * lx + sdf.ny * ly;
        const pos = dot > 0 ? dot : 0;
        const neg = dot < 0 ? -dot : 0;
        const directionalProfile = clamp(
          0.25 + 0.75 * (Math.pow(pos, 1.75) + 0.78 * Math.pow(neg, 1.65)),
          0,
          1
        );
        const dirWeight = 1 - bias + bias * directionalProfile;

        const finalAlpha = clamp(outerFade * radialAlpha * dirWeight, 0, 1);
        const aByte = Math.round(finalAlpha * 255);
        if (aByte === 0) {
          continue;
        }

        const idx = rowOffset + px * 4;
        data[idx] = 255;
        data[idx + 1] = 255;
        data[idx + 2] = 255;
        data[idx + 3] = aByte;
      }
    }

    ctx.putImageData(img, 0, 0);
    built.push({ canvas, x: tile.x, y: tile.y, width: tile.width, height: tile.height });
  }

  return built;
}

/**
 * Generates disjoint 1:1 directional specular sheen mask PNG tiles concentrated on the
 * outermost chamfer along the primary light axis across all supported shapes.
 */
function renderSpecularMaskTiles(
  doc: Document,
  rawParams: SpecularMapParams
): BuiltMaskTile[] {
  const params: SpecularMapParams = {
    ...rawParams,
    width: sanitizeDim(rawParams.width),
    height: sanitizeDim(rawParams.height),
    cornerRadius: sanitizeNonNeg(rawParams.cornerRadius),
  };

  const specPeak = Math.min(1.16, Math.max(0.85, params.rimWidth * 0.51));
  const sigmaOut = 0.55;
  const sigmaIn = Math.max(0.42, params.rimWidth * 0.43);
  const maxDepth = specPeak + sigmaIn * 3.6 + 1.5;

  const oe = resolveOpenEdges(params.shape);
  const isSimpleRect = (!params.shape || params.shape.kind === 'rect') && !oe.any;
  const cornerSpan = computeSquircleCornerSpan(
    params.width,
    params.height,
    params.cornerRadius,
    params.squircleExponent
  );
  const { lx, ly } = computeLightSourceVector(params.rimDirectionalAngle);
  const bias = clamp(params.rimDirectionalBias, 0, 1);
  const dilateOuter = params.dilateOuterEdge !== false;
  const cornerInset = computeCornerInset(cornerSpan, params.squircleExponent);

  const plannedTiles = planDisjointMaskTiles(
    params.width,
    params.height,
    cornerSpan,
    maxDepth,
    dilateOuter ? 4 : 1,
    MAX_SPEC_MAP_DIM,
    params.shape,
    params.squircleExponent
  );
  const singleFullBox =
    plannedTiles.length === 1 &&
    plannedTiles[0].x === 0 &&
    plannedTiles[0].y === 0 &&
    plannedTiles[0].width === params.width &&
    plannedTiles[0].height === params.height;

  const built: BuiltMaskTile[] = [];

  for (let tIdx = 0; tIdx < plannedTiles.length; tIdx++) {
    const tile = plannedTiles[tIdx];
    const canvas = createOffscreenCanvas(doc, tile.mapW, tile.mapH);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      built.push({ canvas, x: tile.x, y: tile.y, width: tile.width, height: tile.height });
      continue;
    }

    const img = ctx.createImageData(tile.mapW, tile.mapH);
    const data = img.data;
    const invScaleX = tile.width / tile.mapW;
    const invScaleY = tile.height / tile.mapH;
    const effEdgeInvScale =
      tile.mapW === 2 && tile.width > 4
        ? invScaleY
        : tile.mapH === 2 && tile.height > 4
          ? invScaleX
          : Math.max(invScaleX, invScaleY);
    const dilateMargin = Math.max(3.5, 2.5 * effEdgeInvScale);

    const activeSpan =
      Math.max(maxDepth, dilateOuter ? dilateMargin : 1.0) + cornerInset + 3;
    const activeMarginX = Math.ceil(activeSpan / invScaleX);
    const activeMarginY = Math.ceil(activeSpan / invScaleY);
    const skipMinX = activeMarginX;
    const skipMaxX = tile.mapW - activeMarginX;
    const skipMinY = activeMarginY;
    const skipMaxY = tile.mapH - activeMarginY;
    const canSkipInterior =
      singleFullBox && isSimpleRect && skipMaxX > skipMinX && skipMaxY > skipMinY;

    for (let py = 0; py < tile.mapH; py++) {
      const y = tile.y + (py + 0.5) * invScaleY;
      const rowInSkipBand = canSkipInterior && py >= skipMinY && py < skipMaxY;
      const rowOffset = py * tile.mapW * 4;

      for (let px = 0; px < tile.mapW; px++) {
        if (rowInSkipBand && px === skipMinX) {
          px = skipMaxX - 1;
          continue;
        }

        const x = tile.x + (px + 0.5) * invScaleX;
        const sdf = isSimpleRect
          ? evaluateSquircleSdf(
              x,
              y,
              params.width,
              params.height,
              cornerSpan,
              params.squircleExponent
            )
          : evaluateShapeSdf(
              x,
              y,
              params.width,
              params.height,
              params.cornerRadius,
              params.squircleExponent,
              params.shape
            );

        const depth = -sdf.distance;
        const minDepth = dilateOuter ? -dilateMargin : -0.8;
        if (depth < minDepth || depth > maxDepth) {
          continue;
        }

        const outerFade = dilateOuter
          ? clamp(depth + dilateMargin, 0, 1)
          : clamp(depth + 0.75, 0, 1);
        if (outerFade <= 0.001) {
          continue;
        }

        let radial = 1;
        if (dilateOuter && depth <= specPeak) {
          const t = clamp(depth / Math.max(0.4, specPeak), 0, 1);
          const s = t * t * (3 - 2 * t);
          radial = 0.46 + 0.54 * s;
        } else {
          const delta = depth - specPeak;
          const sigma = delta < 0 ? sigmaOut : sigmaIn;
          const ratio = delta / sigma;
          radial = Math.exp(-0.5 * ratio * ratio);
        }

        const dot = sdf.nx * lx + sdf.ny * ly;
        const pos = dot > 0 ? dot : 0;
        const neg = dot < 0 ? -dot : 0;
        const sharpDir = clamp(
          Math.pow(pos, 1.7) + 0.12 * Math.pow(neg, 2.0),
          0,
          1
        );
        const dirWeight = (1 - bias) * 0.55 + bias * sharpDir;

        const aByte = Math.round(clamp(outerFade * radial * dirWeight, 0, 1) * 255);
        if (aByte === 0) {
          continue;
        }

        const idx = rowOffset + px * 4;
        data[idx] = 255;
        data[idx + 1] = 255;
        data[idx + 2] = 255;
        data[idx + 3] = aByte;
      }
    }

    ctx.putImageData(img, 0, 0);
    built.push({ canvas, x: tile.x, y: tile.y, width: tile.width, height: tile.height });
  }

  return built;
}

/**
 * Generates a <=256px Valve-style linear Signed Distance Field (SDF) alpha PNG
 * centered exactly on byte 128 (`CLIP_SDF_ZERO_LEVEL = 128/255` -> `depth === 0`)
 * for resolution-independent physical-pixel anti-aliased clipping inside `<filter>`
 * via `<feComponentTransfer><feFuncA type="linear" .../></feComponentTransfer>`.
 */
function renderClipSdfCanvas(
  doc: Document,
  rawParams: ClipSdfMapParams
): { canvas: HTMLCanvasElement; sdfRangePx: number; zeroLevel: number } {
  const params: ClipSdfMapParams = {
    ...rawParams,
    width: sanitizeDim(rawParams.width),
    height: sanitizeDim(rawParams.height),
    cornerRadius: sanitizeNonNeg(rawParams.cornerRadius),
  };
  const { mapW, mapH } = clampPerAxisMapDims(
    params.width,
    params.height,
    MAX_CLIP_SDF_DIM
  );
  const invScaleX = params.width / mapW;
  const invScaleY = params.height / mapH;
  const maxInvScale = Math.max(invScaleX, invScaleY);
  const minBar = computeMinBarThickness(params.width, params.height, params.shape);
  const sdfRangePx = Math.min(
    Math.max(4.0, maxInvScale * 1.5),
    Math.max(2.0, minBar * 0.45)
  );

  const canvas = createOffscreenCanvas(doc, mapW, mapH);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return { canvas, sdfRangePx, zeroLevel: CLIP_SDF_ZERO_LEVEL };
  }

  const img = ctx.createImageData(mapW, mapH);
  const data = img.data;

  const isSimpleRect = !params.shape || params.shape.kind === 'rect';
  const cornerSpan = computeSquircleCornerSpan(
    params.width,
    params.height,
    params.cornerRadius,
    params.squircleExponent
  );
  const cornerInset = computeCornerInset(cornerSpan, params.squircleExponent);
  const activeSpan = sdfRangePx + cornerInset + 3;
  const activeMarginX = Math.ceil(activeSpan / invScaleX);
  const activeMarginY = Math.ceil(activeSpan / invScaleY);
  const skipMinX = activeMarginX;
  const skipMaxX = mapW - activeMarginX;
  const skipMinY = activeMarginY;
  const skipMaxY = mapH - activeMarginY;
  const canSkipInterior =
    isSimpleRect && skipMaxX > skipMinX && skipMaxY > skipMinY;

  const invSpan = 1 / (2 * sdfRangePx);

  for (let py = 0; py < mapH; py++) {
    const y = (py + 0.5) * invScaleY;
    const rowInSkipBand = canSkipInterior && py >= skipMinY && py < skipMaxY;
    const rowOffset = py * mapW * 4;

    for (let px = 0; px < mapW; px++) {
      if (rowInSkipBand && px === skipMinX) {
        const fillStart = rowOffset + skipMinX * 4;
        const fillEnd = rowOffset + skipMaxX * 4;
        data.fill(255, fillStart, fillEnd);
        px = skipMaxX - 1;
        continue;
      }

      const x = (px + 0.5) * invScaleX;
      const sdf = isSimpleRect
        ? evaluateSquircleSdf(
            x,
            y,
            params.width,
            params.height,
            cornerSpan,
            params.squircleExponent
          )
        : evaluateShapeSdf(
            x,
            y,
            params.width,
            params.height,
            params.cornerRadius,
            params.squircleExponent,
            params.shape
          );

      const depth = -sdf.distance;
      const norm = clamp(CLIP_SDF_ZERO_LEVEL + depth * invSpan, 0, 1);
      const aByte = Math.round(norm * 255);
      if (aByte === 0) {
        continue;
      }

      const idx = rowOffset + px * 4;
      data[idx] = 255;
      data[idx + 1] = 255;
      data[idx + 2] = 255;
      data[idx + 3] = aByte;
    }
  }

  ctx.putImageData(img, 0, 0);
  return { canvas, sdfRangePx, zeroLevel: CLIP_SDF_ZERO_LEVEL };
}

/**
 * Generates (and LRU-caches) an RGBA8 Valve-SDF boundary normal & depth buffer for
 * the Soft Glass dual-layer WebGL2 / Canvas2D 3D Virtual Point Light shader:
 * - R, G: outward 2D unit normal (nx, ny) centered at 127.5 (held unit-length past depth=0 to -sdfRangePx
 *         so bilinear filtering across the outer hairline never shrinks or corrupts the normal)
 * - B: smooth inner chamfer sheen weight (bridging the crisp hairline into the volumetric interior glow)
 * - A: linear Valve-SDF depth centered at byte 128 (`128/255` -> `depth === 0`), intersected with
 *      `excludeRects` so fragment AA matches `<filter>` Valve-SDF clipping with 0.000 leak.
 */
export function getPointLightNormalBuffer(
  rawParams: PointLightNormalBufferParams
): PointLightNormalBuffer {
  const params: PointLightNormalBufferParams = {
    ...rawParams,
    width: sanitizeDim(rawParams.width),
    height: sanitizeDim(rawParams.height),
    cornerRadius: sanitizeNonNeg(rawParams.cornerRadius),
    bevelWidth: sanitizeNonNeg(rawParams.bevelWidth),
  };
  const shapeKey = serializeShapeKey(params.shape);
  const exclKey = serializeExcludeRectsKey(params.excludeRects);
  const key =
    `plnorm2:${roundKey(params.width, 2)}x${roundKey(params.height, 2)}` +
    `:r${roundKey(params.cornerRadius, 1)}:n${roundKey(params.squircleExponent, 2)}` +
    `:b${roundKey(params.bevelWidth, 1)}:${shapeKey}:${exclKey}`;

  const cached = normalBufferLru.get(key);
  if (cached) {
    normalBufferLru.delete(key);
    normalBufferLru.set(key, cached);
    return cached;
  }

  const { mapW, mapH } = clampPerAxisMapDims(
    params.width,
    params.height,
    MAX_NORMAL_BUF_DIM
  );

  const data = new Uint8Array(mapW * mapH * 4);
  const bevel = computeEffectiveBevelWidth(
    params.width,
    params.height,
    params.bevelWidth,
    params.shape
  );
  const invScaleX = params.width / mapW;
  const invScaleY = params.height / mapH;
  const maxInvScale = Math.max(invScaleX, invScaleY);
  const minBar = computeMinBarThickness(params.width, params.height, params.shape);
  const sdfRangePx = Math.min(
    Math.max(6.0, maxInvScale * 2.0),
    Math.max(2.5, minBar * 0.45)
  );
  const invSpan = 1 / (2 * sdfRangePx);

  const oe = resolveOpenEdges(params.shape);
  const isSimpleRect = (!params.shape || params.shape.kind === 'rect') && !oe.any;
  const cornerSpan = computeSquircleCornerSpan(
    params.width,
    params.height,
    params.cornerRadius,
    params.squircleExponent
  );
  const excludeList =
    params.excludeRects && params.excludeRects.length > 0
      ? params.excludeRects
      : null;

  const normalActiveDepth = Math.max(bevel + 2.5, sdfRangePx + 2.5);
  const chamferDecay = Math.max(4.0, bevel * 0.42);

  for (let py = 0; py < mapH; py++) {
    const y = (py + 0.5) * invScaleY;
    const rowOffset = py * mapW * 4;

    for (let px = 0; px < mapW; px++) {
      const x = (px + 0.5) * invScaleX;
      const sdf = isSimpleRect
        ? evaluateSquircleSdf(
            x,
            y,
            params.width,
            params.height,
            cornerSpan,
            params.squircleExponent
          )
        : evaluateShapeSdf(
            x,
            y,
            params.width,
            params.height,
            params.cornerRadius,
            params.squircleExponent,
            params.shape
          );

      const glassDepth = -sdf.distance;
      let signedDepth = glassDepth;
      let nearExclude = false;

      if (excludeList && glassDepth > -sdfRangePx) {
        for (let i = 0; i < excludeList.length; i++) {
          const ex = excludeList[i];
          const exSpan = Math.min(
            Math.max(0, ex.radius ?? 0),
            Math.min(ex.width, ex.height) * 0.5
          );
          const dEx = evaluateSquircleSdf(
            x - ex.x,
            y - ex.y,
            Math.max(1, ex.width),
            Math.max(1, ex.height),
            exSpan,
            2
          );
          if (dEx.distance < signedDepth) {
            signedDepth = dEx.distance;
          }
          if (dEx.distance < 2.0) {
            nearExclude = true;
          }
        }
      }

      const idx = rowOffset + px * 4;
      const normA = clamp(CLIP_SDF_ZERO_LEVEL + signedDepth * invSpan, 0, 1);
      const aByte = Math.round(normA * 255);

      if (aByte === 0) {
        data[idx] = 128;
        data[idx + 1] = 128;
        data[idx + 2] = 0;
        data[idx + 3] = 0;
        continue;
      }

      // Preserve exact unit outward boundary normal across [-sdfRangePx, normalActiveDepth]
      // so bilinear interpolation right on depth === 0 never distorts hairline specular normals.
      if (!nearExclude && glassDepth <= normalActiveDepth) {
        data[idx] = clamp(Math.round(127.5 + sdf.nx * 127.5), 0, 255);
        data[idx + 1] = clamp(Math.round(127.5 + sdf.ny * 127.5), 0, 255);
        const sheen =
          glassDepth >= -1.5 && bevel > 0.1
            ? Math.exp(-Math.max(0, glassDepth) / chamferDecay)
            : 0;
        data[idx + 2] = clamp(Math.round(sheen * 255), 0, 255);
      } else {
        data[idx] = 128;
        data[idx + 1] = 128;
        data[idx + 2] = 0;
      }

      data[idx + 3] = aByte;
    }
  }

  const built: PointLightNormalBuffer = {
    width: mapW,
    height: mapH,
    sdfRangePx,
    zeroLevel: CLIP_SDF_ZERO_LEVEL,
    data,
  };
  normalBufferLru.set(key, built);
  if (normalBufferLru.size > MAX_NORMAL_LRU_ENTRIES) {
    const oldest = normalBufferLru.keys().next().value;
    if (oldest !== undefined) {
      normalBufferLru.delete(oldest);
    }
  }

  return built;
}

/**
 * Returns the cached deterministic, seamless 64x64 toroidal blue-noise float field
 * in [0, 1) with exact mean 0.500000 (shared by both displacement dithering and noise PNG).
 */
function getBlueNoiseField64(): Float32Array {
  if (cachedBlueNoiseField !== null) {
    return cachedBlueNoiseField;
  }

  const N = BLUE_NOISE_SIZE;
  const count = N * N;
  const mask = N - 1;

  let seed = 0x5f3759df;
  const nextRand = (): number => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const field = new Float32Array(count);
  const highPass = new Float32Array(count);
  const indices = new Uint16Array(count);

  for (let i = 0; i < count; i++) {
    field[i] = nextRand();
    indices[i] = i;
  }

  const kernel = [1, 4, 6, 4, 1];
  const temp = new Float32Array(count);

  for (let iter = 0; iter < 3; iter++) {
    for (let y = 0; y < N; y++) {
      const row = y * N;
      for (let x = 0; x < N; x++) {
        let sum = 0;
        for (let k = -2; k <= 2; k++) {
          sum += field[row + ((x + k) & mask)] * kernel[k + 2];
        }
        temp[row + x] = sum * (1 / 16);
      }
    }

    for (let y = 0; y < N; y++) {
      const row = y * N;
      for (let x = 0; x < N; x++) {
        let low = 0;
        for (let k = -2; k <= 2; k++) {
          low += temp[((y + k) & mask) * N + x] * kernel[k + 2];
        }
        low *= 1 / 16;
        highPass[row + x] = field[row + x] - low;
      }
    }

    indices.sort((a, b) => highPass[a] - highPass[b]);
    const invCount = 1 / count;
    for (let rank = 0; rank < count; rank++) {
      field[indices[rank]] = (rank + 0.5) * invCount;
    }
  }

  cachedBlueNoiseField = field;
  return cachedBlueNoiseField;
}

/**
 * Generates a deterministic, seamless 64x64 tileable blue-noise PNG data URL using
 * toroidal iterative high-pass filtering + exact rank histogram equalization.
 * Mean value is exactly 127.5/255 (zero brightness bias when centered around 0.5).
 */
export function getBlueNoiseDataUrl(doc: Document): string {
  if (cachedBlueNoiseDataUrl !== null) {
    return cachedBlueNoiseDataUrl;
  }

  const N = BLUE_NOISE_SIZE;
  const count = N * N;
  const field = getBlueNoiseField64();

  const canvas = createOffscreenCanvas(doc, N, N);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return '';
  }

  const img = ctx.createImageData(N, N);
  const data = img.data;
  for (let i = 0; i < count; i++) {
    const v = clamp(Math.floor(field[i] * 256), 0, 255);
    const p = i * 4;
    data[p] = v;
    data[p + 1] = v;
    data[p + 2] = v;
    data[p + 3] = 255;
  }

  ctx.putImageData(img, 0, 0);
  try {
    const url =
      typeof canvas.toDataURL === 'function' ? canvas.toDataURL('image/png') : '';
    if (url) {
      cachedBlueNoiseDataUrl = url;
    }
    return url;
  } catch {
    return '';
  }
}

interface CacheEntry {
  url: string;
  isObjectUrl: boolean;
}

interface CachedOctantTap {
  octant: number;
  entry: CacheEntry;
  dx: number;
  dy: number;
  qx: number;
  qy: number;
  qw: number;
  qh: number;
}

interface CachedMaskTile {
  entry: CacheEntry;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface CachedTiledMaskEntry {
  tiles: CachedMaskTile[];
  fullWidth: number;
  fullHeight: number;
}

interface CachedGpuRefractionShell {
  shiftPx: number;
  taps: CachedOctantTap[];
  postMaskTiles: CachedMaskTile[];
  fullWidth: number;
  fullHeight: number;
}

interface GpuRefractionCacheEntry {
  shells: CachedGpuRefractionShell[];
  paddedWidth: number;
  paddedHeight: number;
  guardPad: number;
}

interface RimLensingCacheEntry {
  taps: CachedOctantTap[];
  paddedWidth: number;
  paddedHeight: number;
  guardPad: number;
  effectiveShift: number;
  effectiveLensBlur: number;
}

interface ClipSdfCacheEntry {
  entry: CacheEntry;
  sdfRangePx: number;
  zeroLevel: number;
}

interface NineSliceRimProxyCacheEntry {
  readonly rim: CacheEntry;
  readonly spec: CacheEntry;
  readonly slicePx: number;
  readonly sizePx: number;
}

/**
 * LRU cache for procedurally generated SDF PNG textures (displacement, GPU shell maps,
 * rim lensing maps, rim mask, specular mask, Valve-SDF clip mask, 9-slice resize rim proxies).
 */
export class SdfMapCache {
  private readonly doc: Document;
  private readonly mode: SdfMapEncodingMode;
  private readonly maxEntries: number;
  private readonly map = new Map<string, CacheEntry>();
  private readonly tiledMap = new Map<string, CachedTiledMaskEntry>();
  private readonly gpuRefractMap = new Map<string, GpuRefractionCacheEntry>();
  private readonly rimLensMap = new Map<string, RimLensingCacheEntry>();
  private readonly clipSdfMap = new Map<string, ClipSdfCacheEntry>();
  private readonly nineSliceRimMap = new Map<string, NineSliceRimProxyCacheEntry>();
  private activeObjectUrls = 0;

  constructor(doc: Document, mode: SdfMapEncodingMode = 'data-url', maxEntries = 64) {
    this.doc = doc;
    this.mode = mode;
    this.maxEntries = Math.max(8, maxEntries);
  }

  getMode(): SdfMapEncodingMode {
    return this.mode;
  }

  getDisplacementMap(params: DisplacementMapParams): SdfCacheLookupResult {
    const isRect = !params.shape || params.shape.kind === 'rect';
    const rayKey = isRect
      ? ''
      : `:es${roundKey(params.effectiveScale ?? 60, 1)}:cd${roundKey(params.chromaticDispersion ?? 0, 1)}`;
    const key =
      `disp:${roundKey(params.width, 2)}x${roundKey(params.height, 2)}` +
      `:r${roundKey(params.cornerRadius, 1)}` +
      `:n${roundKey(params.squircleExponent, 2)}` +
      `:b${roundKey(params.bevelWidth, 1)}` +
      `:${serializeShapeKey(params.shape)}${rayKey}`;
    return this.getOrCreate(key, () => renderDisplacementCanvas(this.doc, params));
  }

  getGpuRefractionMaps(params: GpuRefractionMapParams): GpuRefractionLookupResult {
    const key =
      `gpuref:${roundKey(params.width, 2)}x${roundKey(params.height, 2)}` +
      `:gp${Math.round(params.guardPad)}` +
      `:r${roundKey(params.cornerRadius, 1)}` +
      `:n${roundKey(params.squircleExponent, 2)}` +
      `:b${roundKey(params.bevelWidth, 1)}` +
      `:es${roundKey(params.effectiveScale, 1)}` +
      `:cd${roundKey(params.chromaticDispersion, 1)}` +
      `:${serializeShapeKey(params.shape)}`;

    const toTapResult = (t: CachedOctantTap): GpuOctantTapResult => ({
      octant: t.octant,
      url: t.entry.url,
      dx: t.dx,
      dy: t.dy,
      qx: t.qx,
      qy: t.qy,
      qw: t.qw,
      qh: t.qh,
    });

    const toTileResult = (t: CachedMaskTile): SdfMaskTileResult => ({
      url: t.entry.url,
      x: t.x,
      y: t.y,
      width: t.width,
      height: t.height,
    });

    const isSubOrMultiTile = (
      tiles: ReadonlyArray<CachedMaskTile>,
      fullW: number,
      fullH: number
    ): boolean => {
      if (tiles.length !== 1) return true;
      const t = tiles[0];
      return (
        Math.abs(t.x) > 1e-3 ||
        Math.abs(t.y) > 1e-3 ||
        Math.abs(t.width - fullW) > 1e-3 ||
        Math.abs(t.height - fullH) > 1e-3
      );
    };

    const toShellResult = (s: CachedGpuRefractionShell): GpuRefractionShellResult => ({
      shiftPx: s.shiftPx,
      taps: s.taps.map(toTapResult),
      postMaskUrl: s.postMaskTiles[0]?.entry.url ?? '',
      postMaskTiles: isSubOrMultiTile(s.postMaskTiles, s.fullWidth, s.fullHeight)
        ? s.postMaskTiles.map(toTileResult)
        : undefined,
    });

    const existing = this.gpuRefractMap.get(key);
    if (existing) {
      this.gpuRefractMap.delete(key);
      this.gpuRefractMap.set(key, existing);
      return {
        shells: existing.shells.map(toShellResult),
        paddedWidth: existing.paddedWidth,
        paddedHeight: existing.paddedHeight,
        guardPad: existing.guardPad,
        cacheHit: true,
      };
    }

    const built = renderGpuRefractionCanvases(this.doc, params);
    const encCanvas = (c: HTMLCanvasElement): CacheEntry => {
      const e = encodeCanvasSync(c, this.mode, this.doc);
      if (e.isObjectUrl) {
        this.activeObjectUrls += 1;
      }
      return e;
    };
    const encTap = (t: BuiltOctantTapCanvas): CachedOctantTap => ({
      octant: t.octant,
      entry: encCanvas(t.canvas),
      dx: t.dx,
      dy: t.dy,
      qx: t.qx,
      qy: t.qy,
      qw: t.qw,
      qh: t.qh,
    });
    const encTile = (t: BuiltMaskTile): CachedMaskTile => ({
      entry: encCanvas(t.canvas),
      x: t.x,
      y: t.y,
      width: t.width,
      height: t.height,
    });
    const safeFullW = sanitizeDim(params.width);
    const safeFullH = sanitizeDim(params.height);

    const entry: GpuRefractionCacheEntry = {
      shells: built.shells.map((s) => ({
        shiftPx: s.shiftPx,
        taps: s.taps.map(encTap),
        postMaskTiles: s.postMaskTiles.map(encTile),
        fullWidth: safeFullW,
        fullHeight: safeFullH,
      })),
      paddedWidth: built.paddedWidth,
      paddedHeight: built.paddedHeight,
      guardPad: built.guardPad,
    };
    this.gpuRefractMap.set(key, entry);

    const maxGpuTuples = Math.max(8, Math.floor(this.maxEntries / 2));
    if (this.gpuRefractMap.size > maxGpuTuples) {
      const oldestKey = this.gpuRefractMap.keys().next().value;
      if (oldestKey !== undefined) {
        const evicted = this.gpuRefractMap.get(oldestKey);
        this.gpuRefractMap.delete(oldestKey);
        if (evicted) {
          this.revokeGpuTupleUrls(evicted);
        }
      }
    }

    return {
      shells: entry.shells.map(toShellResult),
      paddedWidth: entry.paddedWidth,
      paddedHeight: entry.paddedHeight,
      guardPad: entry.guardPad,
      cacheHit: false,
    };
  }

  getRimLensingMaps(params: RimLensingMapParams): RimLensingLookupResult {
    const key =
      `rimlens:${roundKey(params.width, 2)}x${roundKey(params.height, 2)}` +
      `:r${roundKey(params.cornerRadius, 1)}` +
      `:n${roundKey(params.squircleExponent, 2)}` +
      `:is${roundKey(params.rimInwardShift, 1)}` +
      `:lb${roundKey(params.rimLensingBlur, 1)}` +
      `:${serializeShapeKey(params.shape)}`;

    const toTapResult = (t: CachedOctantTap): GpuOctantTapResult => ({
      octant: t.octant,
      url: t.entry.url,
      dx: t.dx,
      dy: t.dy,
      qx: t.qx,
      qy: t.qy,
      qw: t.qw,
      qh: t.qh,
    });

    const existing = this.rimLensMap.get(key);
    if (existing) {
      this.rimLensMap.delete(key);
      this.rimLensMap.set(key, existing);
      return {
        taps: existing.taps.map(toTapResult),
        paddedWidth: existing.paddedWidth,
        paddedHeight: existing.paddedHeight,
        guardPad: existing.guardPad,
        effectiveShift: existing.effectiveShift,
        effectiveLensBlur: existing.effectiveLensBlur,
        cacheHit: true,
      };
    }

    const built = renderRimLensingCanvases(this.doc, params);
    const encTap = (t: BuiltOctantTapCanvas): CachedOctantTap => {
      const e = encodeCanvasSync(t.canvas, this.mode, this.doc);
      if (e.isObjectUrl) {
        this.activeObjectUrls += 1;
      }
      return {
        octant: t.octant,
        entry: e,
        dx: t.dx,
        dy: t.dy,
        qx: t.qx,
        qy: t.qy,
        qw: t.qw,
        qh: t.qh,
      };
    };

    const entry: RimLensingCacheEntry = {
      taps: built.taps.map(encTap),
      paddedWidth: built.paddedWidth,
      paddedHeight: built.paddedHeight,
      guardPad: built.guardPad,
      effectiveShift: built.effectiveShift,
      effectiveLensBlur: built.effectiveLensBlur,
    };
    this.rimLensMap.set(key, entry);

    const maxLensTuples = Math.max(8, Math.floor(this.maxEntries / 2));
    if (this.rimLensMap.size > maxLensTuples) {
      const oldestKey = this.rimLensMap.keys().next().value;
      if (oldestKey !== undefined) {
        const evicted = this.rimLensMap.get(oldestKey);
        this.rimLensMap.delete(oldestKey);
        if (evicted) {
          this.revokeRimLensUrls(evicted);
        }
      }
    }

    return {
      taps: entry.taps.map(toTapResult),
      paddedWidth: entry.paddedWidth,
      paddedHeight: entry.paddedHeight,
      guardPad: entry.guardPad,
      effectiveShift: entry.effectiveShift,
      effectiveLensBlur: entry.effectiveLensBlur,
      cacheHit: false,
    };
  }

  getRimMask(params: RimMapParams): SdfCacheLookupResult {
    const dilateFlag = params.dilateOuterEdge !== false ? 1 : 0;
    const key =
      `rim:${roundKey(params.width, 2)}x${roundKey(params.height, 2)}` +
      `:r${roundKey(params.cornerRadius, 1)}` +
      `:n${roundKey(params.squircleExponent, 2)}` +
      `:rw${roundKey(params.rimWidth, 2)}` +
      `:rh${roundKey(params.rimInnerHaloWidth, 1)}` +
      `:da${roundKey(params.rimDirectionalAngle, 1)}` +
      `:db${roundKey(params.rimDirectionalBias, 2)}` +
      `:dl${dilateFlag}` +
      `:${serializeShapeKey(params.shape)}`;
    return this.getOrCreateTiled(
      key,
      sanitizeDim(params.width),
      sanitizeDim(params.height),
      () => renderRimMaskTiles(this.doc, params)
    );
  }

  getSpecularMask(params: SpecularMapParams): SdfCacheLookupResult {
    const dilateFlag = params.dilateOuterEdge !== false ? 1 : 0;
    const key =
      `spec:${roundKey(params.width, 2)}x${roundKey(params.height, 2)}` +
      `:r${roundKey(params.cornerRadius, 1)}` +
      `:n${roundKey(params.squircleExponent, 2)}` +
      `:rw${roundKey(params.rimWidth, 2)}` +
      `:da${roundKey(params.rimDirectionalAngle, 1)}` +
      `:db${roundKey(params.rimDirectionalBias, 2)}` +
      `:dl${dilateFlag}` +
      `:${serializeShapeKey(params.shape)}`;
    return this.getOrCreateTiled(
      key,
      sanitizeDim(params.width),
      sanitizeDim(params.height),
      () => renderSpecularMaskTiles(this.doc, params)
    );
  }

  /**
   * Generates or retrieves size-independent 9-slice SDF rim & specular mask PNGs keyed solely on
   * corner curvature and rim parameters (NOT surface width/height). Because straight edges have
   * constant outward normals and corners are invariant to (W, H), these tiny (~46x46) masks are
   * mathematically exact across all dynamically resizing rect dimensions with 0 per-frame encodes.
   */
  getNineSliceRimProxyMasks(
    params: NineSliceRimProxyParams,
    options?: { cacheOnly?: boolean }
  ): NineSliceRimProxyLookupResult | null {
    const clampedR = clamp(Number.isFinite(params.cornerRadius) ? params.cornerRadius : 0, 0, 64);
    const n = clamp(Number.isFinite(params.squircleExponent) ? params.squircleExponent : 2, 2, 8);
    const rimW = clamp(Number.isFinite(params.rimWidth) ? params.rimWidth : 0, 0, 14);
    const haloW = clamp(
      Number.isFinite(params.rimInnerHaloWidth) ? params.rimInnerHaloWidth : 0,
      0,
      24
    );
    const dirAngle = Number.isFinite(params.rimDirectionalAngle) ? params.rimDirectionalAngle : 145;
    const dirBias = clamp(
      Number.isFinite(params.rimDirectionalBias) ? params.rimDirectionalBias : 0,
      0,
      1
    );
    const dilateFlag = params.dilateOuterEdge !== false ? 1 : 0;
    const key =
      `9slice:r${roundKey(clampedR, 1)}` +
      `:n${roundKey(n, 2)}` +
      `:rw${roundKey(rimW, 2)}` +
      `:rh${roundKey(haloW, 1)}` +
      `:da${roundKey(dirAngle, 1)}` +
      `:db${roundKey(dirBias, 2)}` +
      `:dl${dilateFlag}`;

    const existing = this.nineSliceRimMap.get(key);
    if (existing) {
      this.nineSliceRimMap.delete(key);
      this.nineSliceRimMap.set(key, existing);
      return {
        rimUrl: existing.rim.url,
        specUrl: existing.spec.url,
        slicePx: existing.slicePx,
        sizePx: existing.sizePx,
        cacheHit: true,
      };
    }

    if (options?.cacheOnly) {
      return null;
    }

    const haloCutoff = rimW + haloW * 2.6;
    const cornerSpan = computeSquircleCornerSpan(
      Math.max(128, clampedR * 4),
      Math.max(128, clampedR * 4),
      clampedR,
      n
    );
    const slicePx = Math.max(
      8,
      Math.ceil(Math.max(cornerSpan, rimW + 2) + Math.max(haloCutoff, 4) + 2)
    );
    const sizePx = slicePx * 2 + 2;

    const rimTiles = renderRimMaskTiles(this.doc, {
      width: sizePx,
      height: sizePx,
      cornerRadius: clampedR,
      squircleExponent: n,
      rimWidth: rimW,
      rimInnerHaloWidth: haloW,
      rimDirectionalAngle: dirAngle,
      rimDirectionalBias: dirBias,
      dilateOuterEdge: params.dilateOuterEdge,
    });
    const specTiles = renderSpecularMaskTiles(this.doc, {
      width: sizePx,
      height: sizePx,
      cornerRadius: clampedR,
      squircleExponent: n,
      rimWidth: rimW,
      rimDirectionalAngle: dirAngle,
      rimDirectionalBias: dirBias,
      dilateOuterEdge: params.dilateOuterEdge,
    });

    const rimEncoded = encodeCanvasSync(
      rimTiles[0]?.canvas ?? createOffscreenCanvas(this.doc, 2, 2),
      this.mode,
      this.doc
    );
    const specEncoded = encodeCanvasSync(
      specTiles[0]?.canvas ?? createOffscreenCanvas(this.doc, 2, 2),
      this.mode,
      this.doc
    );
    if (rimEncoded.isObjectUrl) {
      this.activeObjectUrls += 1;
    }
    if (specEncoded.isObjectUrl) {
      this.activeObjectUrls += 1;
    }

    const created: NineSliceRimProxyCacheEntry = {
      rim: rimEncoded,
      spec: specEncoded,
      slicePx,
      sizePx,
    };
    this.nineSliceRimMap.set(key, created);

    const maxNineSliceEntries = Math.max(
      1,
      Math.min(this.maxEntries, Math.max(16, Math.floor(this.maxEntries / 2)))
    );
    if (this.nineSliceRimMap.size > maxNineSliceEntries) {
      const oldestKey = this.nineSliceRimMap.keys().next().value;
      if (oldestKey !== undefined) {
        const evicted = this.nineSliceRimMap.get(oldestKey);
        this.nineSliceRimMap.delete(oldestKey);
        if (evicted) {
          const urlApi = this.doc.defaultView?.URL ?? URL;
          if (evicted.rim.isObjectUrl) {
            urlApi.revokeObjectURL(evicted.rim.url);
            this.activeObjectUrls = Math.max(0, this.activeObjectUrls - 1);
          }
          if (evicted.spec.isObjectUrl) {
            urlApi.revokeObjectURL(evicted.spec.url);
            this.activeObjectUrls = Math.max(0, this.activeObjectUrls - 1);
          }
        }
      }
    }

    return {
      rimUrl: created.rim.url,
      specUrl: created.spec.url,
      slicePx: created.slicePx,
      sizePx: created.sizePx,
      cacheHit: false,
    };
  }

  getClipSdfMap(params: ClipSdfMapParams): ClipSdfLookupResult {
    const key =
      `clipsdf:${roundKey(params.width, 2)}x${roundKey(params.height, 2)}` +
      `:r${roundKey(params.cornerRadius, 1)}` +
      `:n${roundKey(params.squircleExponent, 2)}` +
      `:${serializeShapeKey(params.shape)}`;

    const existing = this.clipSdfMap.get(key);
    if (existing) {
      this.clipSdfMap.delete(key);
      this.clipSdfMap.set(key, existing);
      return {
        url: existing.entry.url,
        sdfRangePx: existing.sdfRangePx,
        zeroLevel: existing.zeroLevel,
        cacheHit: true,
      };
    }

    const built = renderClipSdfCanvas(this.doc, params);
    const encoded = encodeCanvasSync(built.canvas, this.mode, this.doc);
    if (encoded.isObjectUrl) {
      this.activeObjectUrls += 1;
    }

    const created: ClipSdfCacheEntry = {
      entry: encoded,
      sdfRangePx: built.sdfRangePx,
      zeroLevel: built.zeroLevel,
    };
    this.clipSdfMap.set(key, created);

    if (this.clipSdfMap.size > this.maxEntries) {
      const oldestKey = this.clipSdfMap.keys().next().value;
      if (oldestKey !== undefined) {
        const evicted = this.clipSdfMap.get(oldestKey);
        this.clipSdfMap.delete(oldestKey);
        if (evicted?.entry.isObjectUrl) {
          const urlApi = this.doc.defaultView?.URL ?? URL;
          urlApi.revokeObjectURL(evicted.entry.url);
          this.activeObjectUrls = Math.max(0, this.activeObjectUrls - 1);
        }
      }
    }

    return {
      url: created.entry.url,
      sdfRangePx: created.sdfRangePx,
      zeroLevel: created.zeroLevel,
      cacheHit: false,
    };
  }

  getStats(): SdfCacheStats {
    return {
      entries:
        this.map.size +
        this.tiledMap.size +
        this.gpuRefractMap.size +
        this.rimLensMap.size +
        this.clipSdfMap.size +
        this.nineSliceRimMap.size,
      activeObjectUrls: this.activeObjectUrls,
    };
  }

  dispose(): void {
    const urlApi = this.doc.defaultView?.URL ?? URL;
    for (const entry of this.map.values()) {
      if (entry.isObjectUrl) {
        urlApi.revokeObjectURL(entry.url);
      }
    }
    this.map.clear();
    for (const tiled of this.tiledMap.values()) {
      this.revokeTiledEntryUrls(tiled);
    }
    this.tiledMap.clear();
    for (const tuple of this.gpuRefractMap.values()) {
      this.revokeGpuTupleUrls(tuple);
    }
    this.gpuRefractMap.clear();
    for (const lens of this.rimLensMap.values()) {
      this.revokeRimLensUrls(lens);
    }
    this.rimLensMap.clear();
    for (const clip of this.clipSdfMap.values()) {
      if (clip.entry.isObjectUrl) {
        urlApi.revokeObjectURL(clip.entry.url);
      }
    }
    this.clipSdfMap.clear();
    for (const ns of this.nineSliceRimMap.values()) {
      if (ns.rim.isObjectUrl) {
        urlApi.revokeObjectURL(ns.rim.url);
      }
      if (ns.spec.isObjectUrl) {
        urlApi.revokeObjectURL(ns.spec.url);
      }
    }
    this.nineSliceRimMap.clear();
    this.activeObjectUrls = 0;
  }

  private revokeTiledEntryUrls(entry: CachedTiledMaskEntry): void {
    const urlApi = this.doc.defaultView?.URL ?? URL;
    for (let i = 0; i < entry.tiles.length; i++) {
      const item = entry.tiles[i].entry;
      if (item.isObjectUrl) {
        urlApi.revokeObjectURL(item.url);
        this.activeObjectUrls = Math.max(0, this.activeObjectUrls - 1);
      }
    }
  }

  private revokeRimLensUrls(tuple: RimLensingCacheEntry): void {
    const urlApi = this.doc.defaultView?.URL ?? URL;
    for (let i = 0; i < tuple.taps.length; i++) {
      const item = tuple.taps[i].entry;
      if (item.isObjectUrl) {
        urlApi.revokeObjectURL(item.url);
        this.activeObjectUrls = Math.max(0, this.activeObjectUrls - 1);
      }
    }
  }

  private revokeGpuTupleUrls(tuple: GpuRefractionCacheEntry): void {
    const urlApi = this.doc.defaultView?.URL ?? URL;
    const revokeItem = (item: CacheEntry | null): void => {
      if (item?.isObjectUrl) {
        urlApi.revokeObjectURL(item.url);
        this.activeObjectUrls = Math.max(0, this.activeObjectUrls - 1);
      }
    };
    for (let s = 0; s < tuple.shells.length; s++) {
      const shell = tuple.shells[s];
      for (let i = 0; i < shell.taps.length; i++) {
        revokeItem(shell.taps[i].entry);
      }
      for (let i = 0; i < shell.postMaskTiles.length; i++) {
        revokeItem(shell.postMaskTiles[i].entry);
      }
    }
  }

  private getOrCreateTiled(
    key: string,
    fullWidth: number,
    fullHeight: number,
    renderFn: () => BuiltMaskTile[]
  ): SdfCacheLookupResult {
    const toLookup = (
      entry: CachedTiledMaskEntry,
      cacheHit: boolean
    ): SdfCacheLookupResult => {
      const singleFull =
        entry.tiles.length === 1 &&
        Math.abs(entry.tiles[0].x) <= 1e-3 &&
        Math.abs(entry.tiles[0].y) <= 1e-3 &&
        Math.abs(entry.tiles[0].width - entry.fullWidth) <= 1e-3 &&
        Math.abs(entry.tiles[0].height - entry.fullHeight) <= 1e-3;
      return {
        url: entry.tiles[0]?.entry.url ?? '',
        tiles: singleFull
          ? undefined
          : entry.tiles.map((t) => ({
              url: t.entry.url,
              x: t.x,
              y: t.y,
              width: t.width,
              height: t.height,
            })),
        cacheHit,
      };
    };

    const existing = this.tiledMap.get(key);
    if (existing) {
      this.tiledMap.delete(key);
      this.tiledMap.set(key, existing);
      return toLookup(existing, true);
    }

    const built = renderFn();
    const tiles: CachedMaskTile[] = [];
    for (let i = 0; i < built.length; i++) {
      const t = built[i];
      const encoded = encodeCanvasSync(t.canvas, this.mode, this.doc);
      if (encoded.isObjectUrl) {
        this.activeObjectUrls += 1;
      }
      tiles.push({
        entry: encoded,
        x: t.x,
        y: t.y,
        width: t.width,
        height: t.height,
      });
    }
    const created: CachedTiledMaskEntry = { tiles, fullWidth, fullHeight };
    this.tiledMap.set(key, created);

    if (this.tiledMap.size > this.maxEntries) {
      const oldestKey = this.tiledMap.keys().next().value;
      if (oldestKey !== undefined) {
        const evicted = this.tiledMap.get(oldestKey);
        this.tiledMap.delete(oldestKey);
        if (evicted) {
          this.revokeTiledEntryUrls(evicted);
        }
      }
    }

    return toLookup(created, false);
  }

  private getOrCreate(
    key: string,
    renderFn: () => HTMLCanvasElement
  ): SdfCacheLookupResult {
    const existing = this.map.get(key);
    if (existing) {
      this.map.delete(key);
      this.map.set(key, existing);
      return { url: existing.url, cacheHit: true };
    }

    const canvas = renderFn();
    const encoded = encodeCanvasSync(canvas, this.mode, this.doc);
    this.map.set(key, encoded);
    if (encoded.isObjectUrl) {
      this.activeObjectUrls += 1;
    }

    if (this.map.size > this.maxEntries) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey !== undefined) {
        const evicted = this.map.get(oldestKey);
        this.map.delete(oldestKey);
        if (evicted?.isObjectUrl) {
          const urlApi = this.doc.defaultView?.URL ?? URL;
          urlApi.revokeObjectURL(evicted.url);
          this.activeObjectUrls = Math.max(0, this.activeObjectUrls - 1);
        }
      }
    }

    return { url: encoded.url, cacheHit: false };
  }
}
