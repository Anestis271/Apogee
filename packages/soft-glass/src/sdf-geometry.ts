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
  SoftGlassHexagonOrientation,
  SoftGlassInsetBox,
  SoftGlassLPanelOrientation,
  SoftGlassOpenEdges,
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
  /** Prefer a single 1:1 full-box mask texture (up to 1400px per axis) over multi-tile splitting for fixed non-parametric drawers. */
  singleTexture?: boolean;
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
  /** Prefer a single 1:1 full-box mask texture (up to 1400px per axis) over multi-tile splitting for fixed non-parametric drawers. */
  singleTexture?: boolean;
}

export type ParametricAxisAnchor = 'start' | 'end' | 'arm';

export type ParametricLayoutMode =
  | 'rect-2d'
  | 'rect-1d-x'
  | 'rect-1d-y'
  | 'l-panel-open'
  | 'rect-single-edge';

export interface ParametricRectSpec {
  xAnchor: ParametricAxisAnchor;
  xOffset: number;
  x2Anchor: ParametricAxisAnchor;
  x2Offset: number;
  yAnchor: ParametricAxisAnchor;
  yOffset: number;
  y2Anchor: ParametricAxisAnchor;
  y2Offset: number;
}

export interface ResolvedParametricRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ParametricMaskTileResult {
  url: string;
  spec: ParametricRectSpec;
}

export interface ParametricMaskPackResult {
  mode: ParametricLayoutMode;
  tiles: ParametricMaskTileResult[];
  cacheHit: boolean;
}

export interface ParametricOctantTapResult {
  octant: number;
  /** Unit outward normal X; actual `<feOffset>` is `dx = dirX * shiftPx`. */
  dirX: number;
  /** Unit outward normal Y; actual `<feOffset>` is `dy = dirY * shiftPx`. */
  dirY: number;
  /** Tight subregion spec for `<feOffset>` & `<feComposite operator="in">`. */
  bboxSpec: ParametricRectSpec;
  /** 1 tile (diagonals / open-edge) or 3 strictly disjoint tiles (closed-rect cardinals). */
  maskTiles: ParametricMaskTileResult[];
}

export interface ParametricGpuShellResult {
  /** Shell shift ratio relative to `maxShift` (`shiftPx = shiftRatio * maxShift`). */
  shiftRatio: number;
  taps: ParametricOctantTapResult[];
  postMaskTiles: ParametricMaskTileResult[];
}

export interface ParametricGpuRefractionPackResult {
  mode: ParametricLayoutMode;
  guardPad: number;
  shells: ParametricGpuShellResult[];
  cacheHit: boolean;
}

export interface ParametricRimLensingPackResult {
  mode: ParametricLayoutMode;
  guardPad: number;
  taps: ParametricOctantTapResult[];
  cacheHit: boolean;
}

export interface ParametricRimMaskPackParams {
  width: number;
  height: number;
  cornerRadius: number;
  squircleExponent: number;
  rimWidth: number;
  rimInnerHaloWidth: number;
  rimDirectionalAngle: number;
  rimDirectionalBias: number;
  shape?: SoftGlassShape;
  dilateOuterEdge?: boolean;
}

export interface ParametricSpecularMaskPackParams {
  width: number;
  height: number;
  cornerRadius: number;
  squircleExponent: number;
  rimWidth: number;
  rimDirectionalAngle: number;
  rimDirectionalBias: number;
  shape?: SoftGlassShape;
  dilateOuterEdge?: boolean;
}

export interface RimLensingDisplacementMapParams {
  width: number;
  height: number;
  cornerRadius: number;
  squircleExponent: number;
  rimInwardShift: number;
  rimLensingBlur: number;
  rimWidth?: number;
  rimInnerHaloWidth?: number;
  shape?: SoftGlassShape;
}

export interface ParametricDisplacementPackParams {
  width: number;
  height: number;
  cornerRadius: number;
  squircleExponent: number;
  bevelWidth: number;
  effectiveScale?: number;
  chromaticDispersion?: number;
  shape?: SoftGlassShape;
}

export interface ParametricRimLensingDispPackParams {
  width: number;
  height: number;
  cornerRadius: number;
  squircleExponent: number;
  rimInwardShift: number;
  rimLensingBlur: number;
  rimWidth?: number;
  rimInnerHaloWidth?: number;
  shape?: SoftGlassShape;
}

export interface ParametricGpuRefractionPackParams {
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

export interface ParametricRimLensingPackParams {
  width: number;
  height: number;
  cornerRadius: number;
  squircleExponent: number;
  rimInwardShift: number;
  rimLensingBlur: number;
  shape?: SoftGlassShape;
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
const SQRT3 = Math.sqrt(3);
const SQRT3_2 = SQRT3 * 0.5; // ~0.8660254038
const INV_SQRT3 = 1 / SQRT3; // ~0.5773502692

export interface ResolvedHexagonGeometry {
  cx: number;
  cy: number;
  inradius: number;
  circumradius: number;
  cornerRadius: number;
  orientation: SoftGlassHexagonOrientation;
}

/**
 * Resolves the maximal inscribed regular hexagon inside `[0, width] x [0, height]`
 * together with a clamped fillet radius (`0 <= cornerRadius <= inradius * 0.35`).
 */
export function resolveHexagonGeometry(
  rawWidth: number,
  rawHeight: number,
  rawCornerRadius: number,
  orientation: SoftGlassHexagonOrientation = 'flat-top'
): ResolvedHexagonGeometry {
  const width = sanitizeDim(rawWidth);
  const height = sanitizeDim(rawHeight);
  const resolvedOrientation: SoftGlassHexagonOrientation =
    orientation === 'pointy-top' ? 'pointy-top' : 'flat-top';
  const inradius = Math.max(
    0.5,
    resolvedOrientation === 'pointy-top'
      ? Math.min(width * 0.5, height * 0.5 * SQRT3_2)
      : Math.min(height * 0.5, width * 0.5 * SQRT3_2)
  );
  const circumradius = inradius / SQRT3_2;
  const cornerRadius = clamp(sanitizeNonNeg(rawCornerRadius, 0), 0, inradius * 0.35);
  return {
    cx: width * 0.5,
    cy: height * 0.5,
    inradius,
    circumradius,
    cornerRadius,
    orientation: resolvedOrientation,
  };
}
// Keep <feImage> dimensions <= 300px (and SDF clip/specular masks <= 256px) to stay below Skia's >320px HiDPI resample cliff
export const MAX_RIM_MAP_DIM = 300;
export const MAX_SPEC_MAP_DIM = 256;
export const MAX_POST_MASK_DIM = 256;
export const MAX_CLIP_SDF_DIM = 256;
export const CLIP_SDF_ZERO_LEVEL = 128 / 255;
export const MAX_DISP_MAP_DIM = 512;
export const MAX_GPU_REFRACT_DIM = 96;
export const MAX_RIM_LENS_DIM = 84;
export const MAX_NORMAL_BUF_DIM = 512;
export const BLUE_NOISE_SIZE = 64;

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function sanitizeDim(v: number): number {
  return Number.isFinite(v) ? Math.max(1, v) : 1;
}

export function sanitizeNonNeg(v: number, fallback = 0): number {
  return Number.isFinite(v) ? Math.max(0, v) : fallback;
}

/**
 * Independently clamps each map axis to `[2, maxDim]` so wide horizontal bars
 * (e.g. Prompt Composer, wide User Bubbles, collapsed Region A top bar) retain full
 * short-axis CSS pixel resolution while staying strictly below Skia's >320px resample cliff.
 */
export function clampPerAxisMapDims(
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

export function roundKey(v: number, decimals = 2): string {
  const factor = Math.pow(10, decimals);
  return String(Math.round(v * factor) / factor);
}

export function computeCornerInset(cornerSpan: number, squircleExponent: number): number {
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
  if (shape.kind === 'hexagon') {
    return shape.orientation === 'pointy-top' ? 'hex:p' : 'hex:f';
  }
  const ir =
    shape.innerCornerRadius !== undefined
      ? roundKey(shape.innerCornerRadius, 1)
      : 'auto';
  const awPart =
    typeof shape.armWidthPx === 'number' && Number.isFinite(shape.armWidthPx)
      ? `awp${roundKey(shape.armWidthPx, 2)}`
      : `aw${roundKey(shape.armWidth, 2)}`;
  return `l:${shape.orientation}:${awPart}:ah${roundKey(shape.armHeight, 2)}:ir${ir}${oeSuffix}`;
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
  innerCornerRadius?: number,
  openEdges?: SoftGlassOpenEdges,
  rawArmWidthPx?: number
): ResolvedLPanelGeometry {
  const width = sanitizeDim(rawWidth);
  const height = sanitizeDim(rawHeight);
  const cornerRadius = sanitizeNonNeg(rawCornerRadius);
  const squircleExponent = Number.isFinite(rawSquircleExponent)
    ? clamp(rawSquircleExponent, 2, 8)
    : 2.4;
  const hasExplicitArmWidthPx =
    typeof rawArmWidthPx === 'number' && Number.isFinite(rawArmWidthPx);
  const armWidth = sanitizeNonNeg(rawArmWidth);
  const armHeight = sanitizeNonNeg(rawArmHeight);
  const rawArmW = hasExplicitArmWidthPx
    ? rawArmWidthPx
    : armWidth > 0 && armWidth <= 1
      ? armWidth * width
      : armWidth;
  const rawArmH = armHeight > 0 && armHeight <= 1 ? armHeight * height : armHeight;

  const flipX = orientation === 'bottom-right' || orientation === 'top-right';
  const flipY = orientation === 'top-left' || orientation === 'top-right';
  const openBackX = Boolean(openEdges && (flipX ? openEdges.right : openEdges.left));
  const openBackY = Boolean(openEdges && (flipY ? openEdges.top : openEdges.bottom));

  // Closed L-panels keep a 12px structural arm floor so opposing glass walls stay non-degenerate.
  // Open-outer-edge arms (e.g. Region A sidebar sliding off the viewport edge) allow continuous
  // collapse down to 1px (legacy `armWidth`) or down to `-innerR` (explicit signed `armWidthPx`)
  // so the vertical glass wall and its concave fillet slide completely off-screen with zero pop.
  const minH = openBackY ? Math.min(1, height * 0.25) : Math.min(12, height * 0.25);
  const armH = clamp(rawArmH, minH, Math.max(minH, height - 8));
  const notchH = Math.max(4, height - armH);
  const rh = computeSquircleCornerSpan(width, armH, cornerRadius, squircleExponent);

  let minW: number;
  if (hasExplicitArmWidthPx && openBackX) {
    const collapsedFreeNotch = Math.max(0, Math.min(notchH, width));
    const collapsedRawInnerR =
      innerCornerRadius !== undefined
        ? sanitizeNonNeg(innerCornerRadius, 0)
        : Math.min(cornerRadius * 0.75, collapsedFreeNotch * 0.48);
    const collapsedInnerFillet =
      collapsedFreeNotch <= 0.5
        ? 0
        : Math.min(
            collapsedFreeNotch * 0.96,
            computeSquircleCornerSpan(
              collapsedFreeNotch * 2,
              collapsedFreeNotch * 2,
              collapsedRawInnerR,
              squircleExponent
            )
          );
    minW = -collapsedInnerFillet;
  } else {
    minW = openBackX ? Math.min(1, width * 0.25) : Math.min(12, width * 0.25);
  }
  const armW = clamp(rawArmW, minW, Math.max(minW, width - 8));

  const visibleNotchW = Math.max(0, width - Math.max(0, armW));
  const notchW = Math.max(4, visibleNotchW);

  const rv = computeSquircleCornerSpan(
    Math.max(0, armW),
    height,
    cornerRadius,
    squircleExponent
  );
  const armCornerSpan = Math.min(rv, rh);

  const freeNotchSpan = Math.max(
    0,
    Math.min(notchH - armCornerSpan, visibleNotchW - armCornerSpan)
  );
  const rawInnerR =
    innerCornerRadius !== undefined
      ? sanitizeNonNeg(innerCornerRadius, 0)
      : Math.min(cornerRadius * 0.75, freeNotchSpan * 0.48);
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
      shape.innerCornerRadius,
      shape.openEdges,
      shape.armWidthPx
    );
    const openBackX = g.flipX ? oe.right : oe.left;
    const openBackY = g.flipY ? oe.top : oe.bottom;
    const safeArmW = Math.max(0, g.armW);
    const safeArmH = Math.max(0, g.armH);
    const rawEffArmW = openBackX ? safeArmW * 2 : safeArmW;
    const rawEffArmH = openBackY ? safeArmH * 2 : safeArmH;
    // When both outer backs are open (Region A sliding off the viewport edge), a collapsing
    // vertical arm has no opposing outer wall and must never choke the surviving horizontal
    // arm's optical bevel/lensing scale or trigger per-pixel parametric filter rebuilds.
    const effArmW =
      openBackX && openBackY ? Math.max(rawEffArmW, rawEffArmH) : rawEffArmW;
    const effArmH = rawEffArmH;
    const effW = oe.left && oe.right ? width * 4 : width;
    const effH = oe.top && oe.bottom ? height * 4 : height;
    minBar = Math.min(effArmW, effArmH, effW, effH);
  } else if (shape.kind === 'hexagon') {
    const g = resolveHexagonGeometry(width, height, 0, shape.orientation);
    minBar = g.inradius * 2;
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
export function clampRefractionWeightToGlass(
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
/**
 * Evaluates the exact Euclidean signed distance and C1-continuous outward unit normal
 * for a rounded regular hexagon (`flat-top` or `pointy-top`) inscribed inside
 * `[0, width] x [0, height]`.
 */
export function evaluateHexagonSdf(
  x: number,
  y: number,
  width: number,
  height: number,
  cornerRadius: number,
  orientation: SoftGlassHexagonOrientation = 'flat-top'
): SdfEvalResult {
  const g = resolveHexagonGeometry(width, height, cornerRadius, orientation);
  const swap = g.orientation === 'pointy-top';
  const rawDx = x - g.cx;
  const rawDy = y - g.cy;
  const dx = swap ? rawDy : rawDx;
  const dy = swap ? rawDx : rawDy;

  const sx = dx < 0 ? -1 : 1;
  const sy = dy < 0 ? -1 : 1;
  let px = Math.abs(dx);
  let py = Math.abs(dy);

  // Reflect across the 60-deg symmetry axis k = (-sqrt(3)/2, 0.5) when dot(k, p) < 0.
  const kx = -SQRT3_2;
  const ky = 0.5;
  const dotK = kx * px + ky * py;
  const reflected = dotK < 0;
  if (reflected) {
    const dRef = 2 * dotK;
    px -= dRef * kx;
    py -= dRef * ky;
  }

  const r = g.cornerRadius;
  const rEff = Math.max(0.5, g.inradius - r);
  const halfEdge = rEff * INV_SQRT3;
  const qx = px - clamp(px, -halfEdge, halfEdge);
  const qy = py - rEff;

  let distance: number;
  let fnx = 0;
  let fny = 1;
  if (qy <= 0 && Math.abs(qx) <= 1e-6) {
    distance = qy - r;
    fnx = 0;
    fny = 1;
  } else {
    const len = Math.hypot(qx, qy);
    if (len > 1e-6) {
      distance = (qy < 0 ? -len : len) - r;
      const signFlip = qy < 0 ? -1 : 1;
      fnx = (qx / len) * signFlip;
      fny = (qy / len) * signFlip;
    } else {
      distance = -r;
      fnx = 0;
      fny = 1;
    }
  }

  if (reflected) {
    const nd = 2 * (kx * fnx + ky * fny);
    fnx -= nd * kx;
    fny -= nd * ky;
  }

  const ux = sx * fnx;
  const uy = sy * fny;
  return {
    distance,
    nx: swap ? uy : ux,
    ny: swap ? ux : uy,
  };
}

/**
 * Generates an exact rounded regular hexagon SVG path (`M/L/A...Z`) matching
 * `evaluateHexagonSdf` to sub-pixel precision.
 *
 * `startAngleDeg` defaults to `0` (`flat-top` right vertex) or `-90` (`pointy-top` top vertex);
 * callers such as Swarm Hive progress rings can pass `-120` to start clockwise from top-left.
 */
export function buildHexagonPathData(
  width: number,
  height: number,
  cornerRadius: number,
  orientation: SoftGlassHexagonOrientation = 'flat-top',
  startAngleDeg?: number
): string {
  const g = resolveHexagonGeometry(width, height, cornerRadius, orientation);
  const baseAngle =
    typeof startAngleDeg === 'number' && Number.isFinite(startAngleDeg)
      ? startAngleDeg
      : g.orientation === 'pointy-top'
        ? -90
        : 0;
  const verts: Array<readonly [number, number]> = [];
  for (let i = 0; i < 6; i++) {
    const rad = ((baseAngle + i * 60) * Math.PI) / 180;
    verts.push([
      g.cx + g.circumradius * Math.cos(rad),
      g.cy + g.circumradius * Math.sin(rad),
    ]);
  }

  const fmtPt = (n: number) => Number(n.toFixed(2));
  const r = g.cornerRadius;
  if (r <= 0.05) {
    const parts = verts.map(
      ([vx, vy], idx) => `${idx === 0 ? 'M' : 'L'}${fmtPt(vx)} ${fmtPt(vy)}`
    );
    return `${parts.join(' ')} Z`;
  }

  // Tangent pullback along each edge from the 120-deg corner vertex: r * tan(30deg) = r / sqrt(3).
  const pullback = r * INV_SQRT3;
  const rStr = fmtPt(r);
  const segs: string[] = [];
  for (let i = 0; i < 6; i++) {
    const prev = verts[(i + 5) % 6];
    const curr = verts[i];
    const next = verts[(i + 1) % 6];

    const inDx = prev[0] - curr[0];
    const inDy = prev[1] - curr[1];
    const inLen = Math.hypot(inDx, inDy) || 1;
    const tIn = Math.min(pullback, inLen * 0.45);
    const inX = curr[0] + (inDx / inLen) * tIn;
    const inY = curr[1] + (inDy / inLen) * tIn;

    const outDx = next[0] - curr[0];
    const outDy = next[1] - curr[1];
    const outLen = Math.hypot(outDx, outDy) || 1;
    const tOut = Math.min(pullback, outLen * 0.45);
    const outX = curr[0] + (outDx / outLen) * tOut;
    const outY = curr[1] + (outDy / outLen) * tOut;

    if (i === 0) {
      segs.push(`M${fmtPt(inX)} ${fmtPt(inY)}`);
    } else {
      segs.push(`L${fmtPt(inX)} ${fmtPt(inY)}`);
    }
    segs.push(`A${rStr} ${rStr} 0 0 1 ${fmtPt(outX)} ${fmtPt(outY)}`);
  }
  return `${segs.join(' ')} Z`;
}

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

  if (shape.kind === 'hexagon') {
    return evaluateHexagonSdf(x, y, width, height, cornerRadius, shape.orientation);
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
    shape.innerCornerRadius,
    shape.openEdges,
    shape.armWidthPx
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

  if (shape.kind === 'hexagon') {
    return buildHexagonPathData(w, h, cornerRadius, shape.orientation);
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
    shape.innerCornerRadius,
    shape.openEdges,
    shape.armWidthPx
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

  if (g.armW <= 0) {
    // Open-back vertical arm slid to <= 0px (down to -rIn): anchor canonical outer-left edge
    // at u0 = g.armW so the closed contour never self-intersects, while its visible intersection
    // with u >= 0 exposes ONLY the remaining concave fillet width max(0, armW + rIn) + horizontal arm.
    const u0 = g.armW;
    if (rIn > 0.25) {
      push(u0, g.notchH - rIn);
      const cu = g.armW + rIn;
      const cv = g.notchH - rIn;
      for (let i = 1; i <= steps; i++) {
        push(cu - rIn * unitV[i], cv + rIn * unitU[i]);
      }
    } else {
      push(u0, g.notchH);
    }
    push(w, g.notchH);
    push(w, h);
    push(u0, h);
  } else {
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

export function resolveParametricRect(
  spec: ParametricRectSpec,
  width: number,
  height: number,
  armX = 0,
  armY = 0
): ResolvedParametricRect {
  const safeW = Number.isFinite(width) ? Math.max(0, width) : 0;
  const safeH = Number.isFinite(height) ? Math.max(0, height) : 0;
  const safeArmX = Number.isFinite(armX) ? armX : 0;
  const safeArmY = Number.isFinite(armY) ? armY : 0;
  const resolveAxis = (
    anchor: ParametricAxisAnchor,
    offset: number,
    span: number,
    arm: number
  ): number => {
    const safeOffset = Number.isFinite(offset) ? offset : 0;
    return anchor === 'end' ? span + safeOffset : anchor === 'arm' ? arm + safeOffset : safeOffset;
  };
  const x0 = resolveAxis(spec.xAnchor, spec.xOffset, safeW, safeArmX);
  const x1 = resolveAxis(spec.x2Anchor, spec.x2Offset, safeW, safeArmX);
  const y0 = resolveAxis(spec.yAnchor, spec.yOffset, safeH, safeArmY);
  const y1 = resolveAxis(spec.y2Anchor, spec.y2Offset, safeH, safeArmY);
  return {
    x: x0,
    y: y0,
    width: Math.max(0, x1 - x0),
    height: Math.max(0, y1 - y0),
  };
}

export function computeGpuShellRatios(maxShift: number): readonly number[] {
  if (!Number.isFinite(maxShift) || maxShift <= 0.05) {
    return [];
  }
  if (maxShift <= 28) {
    return [1.0];
  }
  if (maxShift <= 54) {
    return [0.42, 1.0];
  }
  if (maxShift <= 84) {
    return [0.26, 0.6, 1.0];
  }
  return [0.2, 0.45, 0.74, 1.0];
}

export function computeParametricMaskCap(
  cornerSpan: number,
  activeDepth: number
): number {
  return Math.max(8, Math.ceil(Math.max(sanitizeNonNeg(cornerSpan), sanitizeNonNeg(activeDepth)) + 2));
}

export function computeParametricWedgeBucket(
  minDim: number,
  rawMaxWedge: number
): number {
  const safeMin = sanitizeDim(minDim);
  const safeMax = sanitizeNonNeg(rawMaxWedge);
  if (safeMax <= 0.5) {
    return 0;
  }
  if (safeMin >= 170) {
    return Math.min(safeMax, 76);
  }
  if (safeMin >= 76) {
    return Math.min(safeMax, 34);
  }
  if (safeMin >= 56) {
    return Math.min(safeMax, 24);
  }
  return Math.max(4, Math.min(safeMax, Math.floor(safeMin * 0.42)));
}

export function resolveParametricLayoutMode(
  width: number,
  height: number,
  shape: SoftGlassShape | undefined,
  capPx: number
): ParametricLayoutMode | null {
  const w = sanitizeDim(width);
  const h = sanitizeDim(height);
  if (w < 4 || h < 4) {
    return null;
  }
  const oe = resolveOpenEdges(shape);
  if (shape?.kind === 'l-panel' && oe.allOuter) {
    return 'l-panel-open';
  }
  if (resolveSingleClosedRectEdge(shape) !== null) {
    return 'rect-single-edge';
  }
  if ((!shape || shape.kind === 'rect') && !oe.any) {
    const safeCap = Math.max(4, Math.ceil(sanitizeNonNeg(capPx, 8)));
    const minSpan = safeCap * 2 + 2;
    if (w >= minSpan && h >= minSpan) {
      return 'rect-2d';
    }
    if (w >= minSpan) {
      return 'rect-1d-x';
    }
    if (h >= minSpan) {
      return 'rect-1d-y';
    }
    return null;
  }
  return null;
}

export function createOffscreenCanvas(
  doc: Document,
  width: number,
  height: number
): HTMLCanvasElement {
  const canvas = doc.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
}

export function encodeCanvasSync(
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

export const OCTANT_COS = [
  1,
  Math.SQRT1_2,
  0,
  -Math.SQRT1_2,
  -1,
  -Math.SQRT1_2,
  0,
  Math.SQRT1_2,
] as const;

export const OCTANT_SIN = [
  0,
  Math.SQRT1_2,
  1,
  Math.SQRT1_2,
  0,
  -Math.SQRT1_2,
  -1,
  -Math.SQRT1_2,
] as const;

export interface BuiltOctantTapCanvas {
  octant: number;
  canvas: HTMLCanvasElement;
  dx: number;
  dy: number;
  qx: number;
  qy: number;
  qw: number;
  qh: number;
}

export function resolveOctantSlot(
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

export function writeSequentialOctantPair(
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

export function resolveSingleClosedRectEdge(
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

export function fillAlphaDirectCanvas(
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

/**
 * Computes normalized light vector pointing TOWARD the primary light source.
 * Uses CSS angle convention (135deg = top-left light source flowing to bottom-right).
 */
export function computeLightSourceVector(angleDeg: number): { lx: number; ly: number } {
  const rad = (angleDeg * Math.PI) / 180;
  return {
    lx: -Math.sin(rad),
    ly: Math.cos(rad),
  };
}
