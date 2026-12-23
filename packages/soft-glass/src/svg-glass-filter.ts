import {
  POINT_LIGHT_PRESETS,
  SOFT_GLASS_PRESETS,
  isPointLightPresetName,
  mergeSoftGlassParams,
  type FilterPoolStats,
  type PointLightOccluderRect,
  type PointLightPresetName,
  type PointLightStats,
  type SoftGlassExcludeRect,
  type SoftGlassParams,
  type SoftGlassPointLightConfig,
  type SoftGlassPointLightLayer,
  type SoftGlassPresetName,
  type SoftGlassRefractionMode,
  type SoftGlassShape,
  type SurfaceDiagnostics,
  type SurfaceGeometryUpdate,
  type SurfaceHandle,
  type SurfaceOptions,
} from './types';
import { GlassPointLightEngine } from './point-light';
import {
  consumeSmoothHeightFrame0StartHeight,
  observePostSmoothHeightResize,
  registerPostResizeBatchHook,
} from './smooth-height';
import {
  type GpuOctantTapResult,
  type ParametricGpuRefractionPackResult,
  type ParametricMaskPackResult,
  type ParametricMaskTileResult,
  type ParametricOctantTapResult,
  type ParametricRectSpec,
  type ParametricRimLensingPackResult,
  type ResolvedParametricRect,
  SdfMapCache,
  type SdfMapEncodingMode,
  type SdfMaskTileResult,
  buildShapeClipPathData,
  computeEffectiveBevelWidth,
  computeEffectiveRimLensing,
  computeGpuShellRatios,
  computeMaxSafeRefractionScale,
  computeMinBarThickness,
  computeParametricMaskCap,
  computeParametricWedgeBucket,
  computeSquircleCornerSpan,
  getBlueNoiseDataUrl,
  getSharedDataUrlSdfCache,
  quantizeDimension,
  resolveLPanelGeometry,
  resolveOpenEdges,
  resolveParametricLayoutMode,
  resolveParametricRect,
  serializeShapeKey,
} from './sdf-maps';

const SVG_NS = 'http://www.w3.org/2000/svg';
const BLOOM_LUT_STEPS = 32;
const MAX_FILTER_POOL_ENTRIES = 64;
const DEFAULT_SDF_CACHE_ENTRIES = 256;

let globalEngineInstanceSeq = 0;

export interface SvgGlassEngineOptions {
  /** Initial active preset (default: 'soft-glass-default'). */
  preset?: SoftGlassPresetName;
  /** Optional parameter patch applied on top of initial preset. */
  params?: Partial<SoftGlassParams>;
  /** Optional initial 3D virtual point-light configuration or preset (default: 'prism-sectoral'). */
  pointLight?: Partial<SoftGlassPointLightConfig> | PointLightPresetName;
  /** Overlay z-index for the volumetric color-dodge point-light canvas (default: 2147483009). */
  dodgeZIndex?: number;
  /** Overlay z-index for the primary specular hairline point-light canvas (default: 2147483010). */
  overlayZIndex?: number;
  /** SDF texture URL encoding mode for <feImage> (default: 'data-url' for synchronous Chromium compositing). */
  sdfMapMode?: SdfMapEncodingMode;
  /** Maximum LRU entries stored in the SDF PNG texture cache (default: 64). */
  maxCacheEntries?: number;
}

type ScopeRoot = Document | ShadowRoot;

interface SavedElementStyles {
  backdropFilter: string;
  webkitBackdropFilter: string;
  backgroundColor: string;
  clipPath: string;
  borderRadius: string;
  boxShadow: string;
  isolation: string;
}

interface ResolvedSurfaceOptions {
  shape: SoftGlassShape;
  refractionMode: SoftGlassRefractionMode;
  viewportCulling: boolean;
  pointLight: boolean;
  pointLightLayer: SoftGlassPointLightLayer;
  excludeRects: SoftGlassExcludeRect[];
  applySquircleClip: boolean;
  skipFilterSdfClip: boolean;
  applyOuterShadow: boolean;
  disableDisplacement: boolean;
  disableRim: boolean;
  sizeQuantization: number;
  quantizeFilterPool: boolean;
  allowParametric: boolean;
  label?: string;
}

interface BuiltFilterMetadata {
  quantizedWidth: number;
  quantizedHeight: number;
  displacementActive: boolean;
  chromaticDispersionActive: boolean;
  rimActive: boolean;
  bloomActive: boolean;
  blueNoiseActive: boolean;
  usedSdfMaps: boolean;
  cacheHit: boolean;
  parametricActive: boolean;
}

interface ParametricFilterController {
  readonly structuralKey: string;
  readonly mode: 'rect-2d' | 'rect-1d-x' | 'rect-1d-y' | 'l-panel-open' | 'rect-single-edge';
  readonly minSafeW: number;
  readonly minSafeH: number;
  update(
    width: number,
    height: number,
    shape: SoftGlassShape,
    params: SoftGlassParams,
    allowTemporaryStretch?: boolean
  ): void;
}

interface FilterPoolEntry {
  poolKey: string;
  readonly filterId: string;
  readonly filterEl: SVGElement;
  readonly meta: BuiltFilterMetadata;
  readonly parametric: ParametricFilterController | null;
  refCount: number;
}

interface TreeScopeContainer {
  readonly root: ScopeRoot;
  readonly isShadow: boolean;
  readonly scopeId: string;
  svgRoot: SVGElement | null;
  defsEl: SVGElement | null;
  readonly filterPool: Map<string, FilterPoolEntry>;
  readonly unpooledParametricEntries: Set<FilterPoolEntry>;
  surfaceCount: number;
}

interface SurfaceRecord {
  readonly id: string;
  readonly element: HTMLElement;
  readonly savedStyles: SavedElementStyles;
  treeScope: ScopeRoot;
  appliedAntiCullBg: boolean;
  antiCullBgChecked: boolean;
  options: ResolvedSurfaceOptions;
  useEngineBase: boolean;
  baseParams: SoftGlassParams;
  localOverrides: Partial<SoftGlassParams>;
  observingResize: boolean;
  unobserveResize: (() => void) | null;
  pendingWidth: number | null;
  pendingHeight: number | null;
  lastResizeAtMs: number;
  morphSettleTimerId: ReturnType<typeof setTimeout> | null;
  observingIntersection: boolean;
  culledByViewport: boolean;
  filterSuspended: boolean;
  activePoolEntry: FilterPoolEntry | null;
  width: number;
  height: number;
  diagnostics: SurfaceDiagnostics;
  disposed: boolean;
}

function isShadowRootNode(node: Node | null | undefined, doc: Document): node is ShadowRoot {
  if (!node) {
    return false;
  }
  const viewSR = doc.defaultView?.ShadowRoot;
  if (typeof viewSR === 'function' && node instanceof viewSR) {
    return true;
  }
  if (typeof ShadowRoot !== 'undefined' && node instanceof ShadowRoot) {
    return true;
  }
  return node.nodeType === 11 && 'host' in node && Boolean((node as ShadowRoot).host);
}

function resolveTreeScope(el: HTMLElement, fallbackDoc: Document): ScopeRoot {
  const root = typeof el.getRootNode === 'function' ? el.getRootNode() : fallbackDoc;
  if (isShadowRootNode(root, fallbackDoc)) {
    return root;
  }
  return fallbackDoc;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function fmt(v: number, decimals = 4): string {
  const factor = Math.pow(10, decimals);
  const rounded = Math.round(v * factor) / factor;
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

function roundSubpixel(v: number): number {
  return Math.max(0, Math.round(v * 100) / 100);
}

function srgbToLinear(c: number): number {
  const x = clamp(c, 0, 1);
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}

function createSvgElement(
  doc: Document,
  tag: string,
  attrs?: Record<string, string | number | undefined>
): SVGElement {
  const el = doc.createElementNS(SVG_NS, tag);
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      if (value !== undefined) {
        el.setAttribute(key, String(value));
      }
    }
  }
  return el;
}

function buildFrostLiftTableValues(
  frostLift: number,
  frostGamma: number
): string {
  const lift = clamp(frostLift, 0, 0.6);
  const gamma = clamp(frostGamma, 0.5, 6);
  const values: string[] = [];
  let prev = 0;
  for (let i = 0; i <= BLOOM_LUT_STEPS; i++) {
    const x = i / BLOOM_LUT_STEPS;
    const raw = clamp(x + lift * Math.pow(1 - x, gamma), 0, 1);
    const out = raw < prev ? prev : raw;
    prev = out;
    values.push(fmt(out, 4));
  }
  return values.join(' ');
}

function buildBloomThresholdTableValues(
  bloomThreshold: number,
  linearLight: boolean
): string {
  const rawThr = clamp(bloomThreshold, 0, 0.99);
  const thr = linearLight ? srgbToLinear(rawThr) : rawThr;
  const values: string[] = [];

  if (thr <= 0.001) {
    for (let i = 0; i <= BLOOM_LUT_STEPS; i++) {
      values.push(fmt(i / BLOOM_LUT_STEPS, 4));
    }
    return values.join(' ');
  }

  const knee = Math.min(thr, linearLight ? 0.08 : 0.12);
  const invSpan = 1 / Math.max(0.05, 1 - thr);

  for (let i = 0; i <= BLOOM_LUT_STEPS; i++) {
    const x = i / BLOOM_LUT_STEPS;
    let out = 0;
    if (x <= thr - knee) {
      out = 0;
    } else if (x >= thr + knee) {
      out = (x - thr) * invSpan;
    } else {
      const soft = x - (thr - knee);
      out = ((soft * soft) / (4 * knee)) * invSpan;
    }
    values.push(fmt(clamp(out, 0, 1), 4));
  }

  return values.join(' ');
}

/**
 * Single-node zero-blur Soft Highlight Bloom LUT (`bloomRadius <= 0.5`):
 * Applies the exact soft-knee highlight glow (`x + s * hi - 0.35 * s * x * hi`)
 * directly on the already-frosted (`blurRadius` + `ambientScatterRadius`) transmittance field
 * in one `feComponentTransfer` (0 extra `feGaussianBlur` / RenderPass switches -> 180+ FPS on HiDPI).
 */
function buildSoftBloomLutTableValues(
  bloomStrength: number,
  bloomThreshold: number,
  linearLight: boolean
): string {
  const s = clamp(bloomStrength, 0, 1.5);
  const rawThr = clamp(bloomThreshold, 0, 0.99);
  const thr = linearLight ? srgbToLinear(rawThr) : rawThr;
  const knee = Math.min(thr, linearLight ? 0.08 : 0.12);
  const invSpan = 1 / Math.max(0.05, 1 - thr);
  const values: string[] = [];

  for (let i = 0; i <= BLOOM_LUT_STEPS; i++) {
    const x = i / BLOOM_LUT_STEPS;
    let hi = 0;
    if (thr <= 0.001) {
      hi = x;
    } else if (x <= thr - knee) {
      hi = 0;
    } else if (x >= thr + knee) {
      hi = (x - thr) * invSpan;
    } else {
      const soft = x - (thr - knee);
      hi = ((soft * soft) / (4 * knee)) * invSpan;
    }
    hi = clamp(hi, 0, 1);
    const out = clamp(x + s * hi - 0.35 * s * x * hi, 0, 1);
    values.push(fmt(out, 4));
  }

  return values.join(' ');
}

/**
 * Algebraically fuses `scale * sat(saturation) * RGB + offset` (with row 4 `0 0 0 1 0`)
 * into a single 4x5 `feColorMatrix` string (used for zero-offset highlight packing
 * `P_packed = 0.68 * sat * P` and `C^0`-continuous `ambientScatterMix -> 0` direct tonal evaluation).
 */
function buildScaledSaturateOffsetMatrixValues(
  saturation: number,
  scale: number,
  offset: number
): string {
  const s = saturation;
  const k = scale;
  const o = offset;

  const wr = 0.213;
  const wg = 0.715;
  const wb = 0.072;

  const r0 = (wr + (1 - wr) * s) * k;
  const r1 = (wg - wg * s) * k;
  const r2 = (wb - wb * s) * k;

  const g0 = (wr - wr * s) * k;
  const g1 = (wg + (1 - wg) * s) * k;
  const g2 = (wb - wb * s) * k;

  const b0 = (wr - wr * s) * k;
  const b1 = (wg - wg * s) * k;
  const b2 = (wb + (1 - wb) * s) * k;

  return (
    `${fmt(r0, 4)} ${fmt(r1, 4)} ${fmt(r2, 4)} 0 ${fmt(o, 4)}  ` +
    `${fmt(g0, 4)} ${fmt(g1, 4)} ${fmt(g2, 4)} 0 ${fmt(o, 4)}  ` +
    `${fmt(b0, 4)} ${fmt(b1, 4)} ${fmt(b2, 4)} 0 ${fmt(o, 4)}  ` +
    `0 0 0 1 0`
  );
}

/**
 * Algebraically fuses SVG `type="saturate"` (`rimSaturation`), linear
 * `slope=rimBrightness, intercept=rimLift`, and row-4 `rimIntensity` alpha scaling
 * into a single 4x5 `feColorMatrix` string (0 extra intensity node!).
 */
function buildFusedRimColorMatrixValues(
  saturation: number,
  brightness: number,
  lift: number,
  alphaScale = 1
): string {
  const s = saturation;
  const b = brightness;
  const l = lift;

  const wr = 0.213;
  const wg = 0.715;
  const wb = 0.072;

  const r0 = (wr + (1 - wr) * s) * b;
  const r1 = (wg - wg * s) * b;
  const r2 = (wb - wb * s) * b;

  const g0 = (wr - wr * s) * b;
  const g1 = (wg + (1 - wg) * s) * b;
  const g2 = (wb - wb * s) * b;

  const b0 = (wr - wr * s) * b;
  const b1 = (wg - wg * s) * b;
  const b2 = (wb + (1 - wb) * s) * b;

  return (
    `${fmt(r0, 4)} ${fmt(r1, 4)} ${fmt(r2, 4)} 0 ${fmt(l, 4)}  ` +
    `${fmt(g0, 4)} ${fmt(g1, 4)} ${fmt(g2, 4)} 0 ${fmt(l, 4)}  ` +
    `${fmt(b0, 4)} ${fmt(b1, 4)} ${fmt(b2, 4)} 0 ${fmt(l, 4)}  ` +
    `0 0 0 ${fmt(alphaScale, 4)} 0`
  );
}

function buildFilterOpticsSignature(
  params: SoftGlassParams,
  options: ResolvedSurfaceOptions
): string {
  const branchFlags =
    (params.blurRadius > 0.01 ? 1 << 0 : 0) |
    (params.ambientScatterMix > 0.005 ? 1 << 1 : 0) |
    (params.ambientScatterRadius > 0.5 ? 1 << 2 : 0) |
    (clamp(params.frostLift * 0.44, 0, 0.25) > 0.001 ? 1 << 3 : 0) |
    (params.bloomStrength > 0.01 ? 1 << 4 : 0) |
    (params.bloomRadius > 0.5 ? 1 << 5 : 0) |
    (params.tintOpacity > 0.001 ? 1 << 6 : 0) |
    (params.rimIntensity > 0.005 ? 1 << 7 : 0) |
    (params.rimWidth > 0.02 ? 1 << 8 : 0) |
    (params.rimInnerHaloWidth > 0.05 ? 1 << 9 : 0) |
    (params.rimSampleBlur > 0.05 ? 1 << 10 : 0) |
    (params.rimLensingMix > 0.005 ? 1 << 11 : 0) |
    (params.rimAmbientMix > 0.005 ? 1 << 12 : 0) |
    (params.rimSpecularBoost > 0.005 ? 1 << 13 : 0) |
    (params.bevelWidth > 0.25 ? 1 << 14 : 0) |
    (params.chromaticDispersion > 0.05 ? 1 << 15 : 0) |
    (params.blueNoiseStrength > 0.0005 ? 1 << 16 : 0) |
    (params.squircleExponent > 2.05 ? 1 << 17 : 0) |
    (params.cornerRadius > 0.25 ? 1 << 18 : 0);
  return (
    `rm:${options.refractionMode}` +
    `|d${options.disableDisplacement ? 1 : 0}r${options.disableRim ? 1 : 0}sc${options.applySquircleClip ? 1 : 0}sfc${options.skipFilterSdfClip ? 1 : 0}` +
    `|bf${branchFlags.toString(36)}` +
    `|l${params.linearLight ? 1 : 0}` +
    `|br${fmt(params.blurRadius, 2)}|am${fmt(params.ambientScatterMix, 3)}|ar${fmt(params.ambientScatterRadius, 2)}` +
    `|sa${fmt(params.saturation, 3)}|bn${fmt(params.brightness, 3)}|ct${fmt(params.contrast, 3)}` +
    `|fl${fmt(params.frostLift, 3)}|fg${fmt(params.frostGamma, 2)}` +
    `|tc${params.tintColor}|to${fmt(params.tintOpacity, 3)}` +
    `|bs${fmt(params.bloomStrength, 3)}|bt${fmt(params.bloomThreshold, 3)}|bd${fmt(params.bloomRadius, 2)}` +
    `|rw${fmt(params.rimWidth, 2)}|rh${fmt(params.rimInnerHaloWidth, 2)}|rsb${fmt(params.rimSampleBlur, 2)}` +
    `|ris${fmt(params.rimInwardShift, 1)}|rlb${fmt(params.rimLensingBlur, 1)}|rlm${fmt(params.rimLensingMix, 3)}|ram${fmt(params.rimAmbientMix, 3)}` +
    `|rbr${fmt(params.rimBrightness, 3)}|rlf${fmt(params.rimLift, 3)}|rsa${fmt(params.rimSaturation, 3)}` +
    `|rin${fmt(params.rimIntensity, 3)}|rda${fmt(params.rimDirectionalAngle, 1)}|rdb${fmt(params.rimDirectionalBias, 2)}` +
    `|rsp${fmt(params.rimSpecularBoost, 3)}` +
    `|rf${fmt(params.refractionStrength, 2)}|bw${fmt(params.bevelWidth, 2)}|cd${fmt(params.chromaticDispersion, 2)}` +
    `|no${fmt(params.blueNoiseStrength, 4)}|cr${fmt(params.cornerRadius, 2)}|sq${fmt(params.squircleExponent, 2)}`
  );
}

function buildFilterPoolKey(
  exactWStr: string,
  exactHStr: string,
  qW: number,
  qH: number,
  params: SoftGlassParams,
  options: ResolvedSurfaceOptions
): string {
  const sizePrefix = options.quantizeFilterPool
    ? `q${qW}x${qH}|qfp1|sqz${options.sizeQuantization}`
    : `${exactWStr}x${exactHStr}|q${qW}x${qH}|qfp0`;
  const paramFlag = options.allowParametric ? 'ap1' : 'ap0';
  return `${sizePrefix}|${paramFlag}|${serializeShapeKey(options.shape)}|${buildFilterOpticsSignature(params, options)}`;
}

interface ParametricStructuralInfo {
  readonly key: string;
  readonly mode: 'rect-2d' | 'rect-1d-x' | 'rect-1d-y' | 'l-panel-open' | 'rect-single-edge';
  readonly maxCap: number;
}

function computeParametricStructuralInfo(
  width: number,
  height: number,
  params: SoftGlassParams,
  options: ResolvedSurfaceOptions
): ParametricStructuralInfo | null {
  if (!options.allowParametric || width < 4 || height < 4) {
    return null;
  }
  const needsFilterSdfClip =
    options.applySquircleClip &&
    !options.skipFilterSdfClip &&
    (options.shape.kind !== 'rect' ||
      (params.squircleExponent > 2.05 && params.cornerRadius > 0.25));
  if (needsFilterSdfClip) {
    return null;
  }

  const oe = resolveOpenEdges(options.shape);
  const isClosedRect = options.shape.kind === 'rect' && !oe.any;
  const isOpenLPanel = options.shape.kind === 'l-panel' && oe.allOuter;
  const singleEdgeMode = resolveParametricLayoutMode(width, height, options.shape, 8);
  const isSingleEdgeRect = singleEdgeMode === 'rect-single-edge';
  if (!isClosedRect && !isOpenLPanel && !isSingleEdgeRect) {
    return null;
  }

  const effectiveScale = computeMaxSafeRefractionScale(
    width,
    height,
    params.refractionStrength,
    params.chromaticDispersion,
    options.shape
  );
  const displacementActive =
    !options.disableDisplacement &&
    effectiveScale > 0.05 &&
    params.bevelWidth > 0.25;
  const isDispMode = options.refractionMode === 'displacement';

  const rimActive =
    !options.disableRim &&
    params.rimIntensity > 0.005 &&
    (params.rimWidth > 0.02 || params.rimInnerHaloWidth > 0.05);
  const specActive =
    !options.disableRim &&
    params.rimSpecularBoost > 0.005 &&
    params.rimWidth > 0.02;
  const rimLensGeom = computeEffectiveRimLensing(
    width,
    height,
    params.rimInwardShift,
    params.rimLensingBlur,
    options.shape
  );
  const rimLensingActive =
    rimActive &&
    params.rimLensingMix > 0.005 &&
    rimLensGeom.effectiveShift > 0.5;

  const minDim = Math.max(1, Math.min(width, height));
  const minBar = computeMinBarThickness(width, height, options.shape);
  const cornerR = Math.max(0, params.cornerRadius);
  const n = clamp(params.squircleExponent, 2, 8);
  const cornerSpan = computeSquircleCornerSpan(
    Math.max(256, cornerR * 4),
    Math.max(256, cornerR * 4),
    cornerR,
    n
  );
  let maxCap = 8;

  let gpuSig = 'g0';
  if (displacementActive) {
    const bevel = computeEffectiveBevelWidth(width, height, params.bevelWidth, options.shape);
    if (bevel <= 0.1) {
      return null;
    }
    if (isDispMode) {
      const dispCap = computeParametricMaskCap(cornerSpan, bevel);
      maxCap = Math.max(maxCap, dispCap);
      gpuSig = `d1:b${fmt(bevel, 2)}:cd${params.chromaticDispersion > 0.05 ? 1 : 0}`;
    } else {
      const rawBaseShift =
        Math.max(0, effectiveScale * 0.5) + Math.max(0, params.chromaticDispersion) * 0.75;
      const maxShift = isClosedRect
        ? Math.min(minDim * 0.47, rawBaseShift * 1.24)
        : rawBaseShift * 1.24;
      const ratios = computeGpuShellRatios(maxShift);
      if (ratios.length === 0) {
        return null;
      }
      const maxSafeWedge = isClosedRect
        ? computeParametricWedgeBucket(minDim, 76)
        : Math.min(76, 0.44 * minBar);
      const padBlur = Math.max(
        16,
        params.blurRadius > 0.01 ? Math.min(360, Math.ceil(params.blurRadius * 2.5)) : 0
      );
      const blurMargin = Math.min(44, Math.max(14, padBlur));
      const maxInward = Math.max(Math.min(bevel, maxSafeWedge), Math.min(maxSafeWedge, bevel + blurMargin));
      const postCap = computeParametricMaskCap(cornerSpan, bevel);
      const octCap = Math.max(8, Math.ceil((Math.max(cornerSpan, maxInward) + 2) / 2) * 2);
      maxCap = Math.max(maxCap, postCap, octCap);
      gpuSig = `g1:b${fmt(bevel, 2)}:sc${ratios.length}:wb${fmt(maxSafeWedge, 1)}:pb${padBlur}`;
    }
  }

  let rlSig = 'rl0';
  if (rimLensingActive) {
    if (isDispMode) {
      const rimBandSpan = Math.max(12, params.rimWidth + params.rimInnerHaloWidth * 2.6 + 4);
      const rldCap = computeParametricMaskCap(cornerSpan, rimBandSpan);
      maxCap = Math.max(maxCap, rldCap);
      rlSig = 'rld1';
    } else {
      const wedgeLim = isClosedRect
        ? computeParametricWedgeBucket(minDim, 76)
        : rimLensGeom.wedgeInwardLimit;
      const octCap = Math.max(8, Math.ceil((Math.max(cornerSpan, wedgeLim) + 2) / 2) * 2);
      maxCap = Math.max(maxCap, octCap);
      rlSig = `rl1:gp${rimLensGeom.padRimLens}:wl${fmt(wedgeLim, 1)}`;
    }
  }

  if (rimActive) {
    const rimMaxD = Math.max(
      params.rimWidth * 2.1 + 2,
      params.rimWidth + params.rimInnerHaloWidth * 2.6 + 2
    );
    const rimCap = computeParametricMaskCap(cornerSpan, rimMaxD);
    maxCap = Math.max(maxCap, rimCap);
  }
  if (specActive) {
    const rw = Math.max(0.5, params.rimWidth);
    const specPeak = Math.min(1.12, Math.max(0.82, rw * 0.49));
    const specMaxD = specPeak + Math.max(0.42, rw * 0.42) * 3.8 + 1;
    const specCap = computeParametricMaskCap(cornerSpan, specMaxD);
    maxCap = Math.max(maxCap, specCap);
  }

  const mode = resolveParametricLayoutMode(width, height, options.shape, maxCap);
  if (!mode) {
    return null;
  }

  let geomSig = mode as string;
  if (mode === 'rect-1d-x') {
    geomSig = `rect-1d-x:h${Math.max(2, Math.round(height))}`;
  } else if (mode === 'rect-1d-y') {
    geomSig = `rect-1d-y:w${Math.max(2, Math.round(width))}`;
  } else if (mode === 'l-panel-open' && options.shape.kind === 'l-panel') {
    const g = resolveLPanelGeometry(
      width,
      height,
      cornerR,
      n,
      options.shape.orientation,
      options.shape.armWidth,
      options.shape.armHeight,
      options.shape.innerCornerRadius,
      options.shape.openEdges,
      options.shape.armWidthPx
    );
    geomSig = `lp:${options.shape.orientation}:if${fmt(Math.min(256, g.innerFilletSpan), 2)}`;
  } else if (mode === 'rect-single-edge') {
    geomSig = `se:t${oe.top ? 1 : 0}r${oe.right ? 1 : 0}b${oe.bottom ? 1 : 0}l${oe.left ? 1 : 0}`;
  }

  return {
    key: `pm|${geomSig}|${gpuSig}|${rlSig}|${buildFilterOpticsSignature(params, options)}`,
    mode,
    maxCap,
  };
}

function computeParametricStructuralKey(
  width: number,
  height: number,
  params: SoftGlassParams,
  options: ResolvedSurfaceOptions
): string | null {
  return computeParametricStructuralInfo(width, height, params, options)?.key ?? null;
}

function resolveParametricPackDims(
  width: number,
  height: number,
  qW: number,
  qH: number,
  sizeQuantization: number
): { packW: number; packH: number } {
  if (sizeQuantization > 1 && Math.min(width, height) < 76) {
    return {
      packW: qW >= 4 ? qW : width,
      packH: qH >= 4 ? qH : height,
    };
  }
  return { packW: width, packH: height };
}

function isRectSpecDynamic(spec: ParametricRectSpec): boolean {
  return (
    spec.xAnchor !== 'start' ||
    spec.x2Anchor !== 'start' ||
    spec.yAnchor !== 'start' ||
    spec.y2Anchor !== 'start'
  );
}

function resolveArmCoords(
  width: number,
  height: number,
  cornerRadius: number,
  squircleExponent: number,
  shape: SoftGlassShape
): { armX: number; armY: number } {
  if (shape.kind !== 'l-panel') {
    return { armX: 0, armY: 0 };
  }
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
  return {
    armX: g.flipX ? width - g.armW : g.armW,
    armY: g.flipY ? g.armH : height - g.armH,
  };
}

function resolveSafeParametricImageRect(
  spec: ParametricRectSpec,
  width: number,
  height: number,
  armX: number,
  armY: number,
  clipPad: number,
  filterPad: number
): ResolvedParametricRect {
  const r = resolveParametricRect(spec, width, height, armX, armY);
  const ceilW = Math.ceil(width);
  const ceilH = Math.ceil(height);
  const eps = 0.01;
  const minBoundX = -filterPad + eps;
  const maxBoundX = Math.max(minBoundX, ceilW + filterPad - eps);
  const minBoundY = -filterPad + eps;
  const maxBoundY = Math.max(minBoundY, ceilH + filterPad - eps);

  let x = r.x;
  let y = r.y;
  let w = r.width;
  let h = r.height;

  // Off-screen / degenerate tiles (e.g. open-back L-panel vertical arm sliding past x <= 0
  // or x >= width): clamp coordinate inside the filter margin and zero span so off-screen
  // tiles never drift outside filter bounds or trigger filter rebuilds / PNG encodes.
  if (w <= 0 || x + w <= -clipPad || x >= ceilW + clipPad) {
    x = clamp(x, minBoundX, maxBoundX);
    w = 0;
  }
  if (h <= 0 || y + h <= -clipPad || y >= ceilH + clipPad) {
    y = clamp(y, minBoundY, maxBoundY);
    h = 0;
  }

  return { x, y, width: w, height: h };
}

function restoreInlineProperty(
  style: CSSStyleDeclaration,
  prop: string,
  savedValue: string
): void {
  if (savedValue) {
    style.setProperty(prop, savedValue);
  } else {
    style.removeProperty(prop);
  }
}

function isTransparentCssColor(colorValue: string): boolean {
  const trimmed = colorValue.trim().toLowerCase();
  if (!trimmed || trimmed === 'transparent') {
    return true;
  }
  const rgbaMatch =
    /^rgba\(\s*\d+(?:\.\d+)?\s*,\s*\d+(?:\.\d+)?\s*,\s*\d+(?:\.\d+)?\s*,\s*([0-9.]+)\s*\)$/.exec(
      trimmed
    );
  if (rgbaMatch) {
    return Number(rgbaMatch[1]) < 0.002;
  }
  const modernMatch = /^rgb\([^/]+\/\s*([0-9.]+)(%?)\s*\)$/.exec(trimmed);
  if (modernMatch) {
    const raw = Number(modernMatch[1]);
    const alpha = modernMatch[2] === '%' ? raw / 100 : raw;
    return alpha < 0.002;
  }
  return false;
}

function cloneShape(shape?: SoftGlassShape): SoftGlassShape {
  if (!shape || shape.kind === 'rect') {
    return shape?.openEdges
      ? { kind: 'rect', openEdges: { ...shape.openEdges } }
      : { kind: 'rect' };
  }
  if (shape.kind === 'hollow-rect') {
    return {
      kind: 'hollow-rect',
      inset:
        typeof shape.inset === 'number' ? shape.inset : { ...shape.inset },
      innerCornerRadius: shape.innerCornerRadius,
    };
  }
  if (shape.kind === 'hexagon') {
    return {
      kind: 'hexagon',
      orientation: shape.orientation,
    };
  }
  return shape.openEdges
    ? { ...shape, openEdges: { ...shape.openEdges } }
    : { ...shape };
}

function measureLocalElementSize(el: HTMLElement): { width: number; height: number } {
  const offW = el.offsetWidth;
  const offH = el.offsetHeight;
  const view = el.ownerDocument?.defaultView;

  if (view && typeof view.getComputedStyle === 'function' && offW > 0 && offH > 0) {
    let cs: CSSStyleDeclaration | null = null;
    try {
      cs = view.getComputedStyle(el);
    } catch {
      cs = null;
    }
    if (cs) {
      let compW = Number.parseFloat(cs.width);
      let compH = Number.parseFloat(cs.height);
      if (Number.isFinite(compW) && Number.isFinite(compH) && compW > 0 && compH > 0) {
        if (cs.boxSizing !== 'border-box') {
          const padX =
            (Number.parseFloat(cs.paddingLeft) || 0) +
            (Number.parseFloat(cs.paddingRight) || 0) +
            (Number.parseFloat(cs.borderLeftWidth) || 0) +
            (Number.parseFloat(cs.borderRightWidth) || 0);
          const padY =
            (Number.parseFloat(cs.paddingTop) || 0) +
            (Number.parseFloat(cs.paddingBottom) || 0) +
            (Number.parseFloat(cs.borderTopWidth) || 0) +
            (Number.parseFloat(cs.borderBottomWidth) || 0);
          compW += padX;
          compH += padY;
        }
        if (Math.abs(compW - offW) <= 1.5 && Math.abs(compH - offH) <= 1.5) {
          return { width: roundSubpixel(compW), height: roundSubpixel(compH) };
        }
      }
    }
  }

  if (offW > 0 && offH > 0) {
    return { width: offW, height: offH };
  }
  const rect = el.getBoundingClientRect();
  if (
    (rect.width < 2 || rect.height < 2) &&
    el.getAttribute('data-apogee-glass-plate') === '1' &&
    el.parentElement
  ) {
    return measureLocalElementSize(el.parentElement);
  }
  return {
    width: roundSubpixel(rect.width),
    height: roundSubpixel(rect.height),
  };
}

/**
 * Foreground Chromium compositor `backdrop-filter: url(#svg-filter)` optical engine
 * implementing the Soft Glass dual-branch optical pipeline with:
 * - Exact per-primitive subregion cropping & fused 4x5 rim matrix (60-100x fill-rate reduction)
 * - Content-addressed ref-counted `<filter>` deduplication pool
 * - `IntersectionObserver` off-screen viewport culling (`rootMargin: '260px 0px'`)
 * - Native compositor `clip-path: path("...")` supporting >180-deg `hollow-rect` ("回") & `l-panel`
 * - Shared WebGL2 3D Virtual Mouse Point Light engine (`GlassPointLightEngine`)
 */
export class SvgGlassFilterEngine {
  private readonly doc: Document;
  private readonly engineId: string;
  private readonly cache: SdfMapCache;
  private readonly ownsCache: boolean;
  private readonly pointLight: GlassPointLightEngine;
  private readonly surfaces = new Map<HTMLElement, SurfaceRecord>();
  private readonly scopes = new Map<ScopeRoot, TreeScopeContainer>();

  private intersectionObserver: IntersectionObserver | null = null;
  private unregisterPostResizeBatchHook: (() => void) | null = null;
  private heightChangedInResizeBatch = false;
  private readonly pendingResizeRecords = new Set<SurfaceRecord>();
  private pendingResizeRafId: number | null = null;
  private activePreset: SoftGlassPresetName;
  private engineParams: SoftGlassParams;
  private surfaceSeq = 0;
  private filterPoolSeq = 0;
  private shadowScopeSeq = 0;
  private disposed = false;

  constructor(doc?: Document, options?: SvgGlassEngineOptions) {
    const resolvedDoc = doc ?? (typeof document !== 'undefined' ? document : null);
    if (!resolvedDoc) {
      throw new Error('SvgGlassFilterEngine requires a valid Document instance.');
    }

    this.doc = resolvedDoc;
    globalEngineInstanceSeq += 1;
    this.engineId = `sg${globalEngineInstanceSeq}`;
    this.activePreset = options?.preset ?? 'soft-glass-default';
    this.engineParams = mergeSoftGlassParams(
      SOFT_GLASS_PRESETS[this.activePreset],
      options?.params
    );
    const resolvedMode = options?.sdfMapMode ?? 'data-url';
    const useSharedCache =
      resolvedMode === 'data-url' && options?.maxCacheEntries === undefined;
    this.ownsCache = !useSharedCache;
    this.cache = useSharedCache
      ? getSharedDataUrlSdfCache(this.doc, DEFAULT_SDF_CACHE_ENTRIES)
      : new SdfMapCache(
          this.doc,
          resolvedMode,
          options?.maxCacheEntries ?? DEFAULT_SDF_CACHE_ENTRIES
        );
    this.pointLight = new GlassPointLightEngine(this.doc, options?.pointLight, {
      dodgeZIndex: options?.dodgeZIndex,
      overlayZIndex: options?.overlayZIndex,
    });
  }

  attachSurface(el: HTMLElement, options?: SurfaceOptions): SurfaceHandle {
    this.assertNotDisposed();

    const existing = this.surfaces.get(el);
    if (existing) {
      this.disposeSurfaceRecord(existing);
    }

    const treeScope = resolveTreeScope(el, this.doc);
    const scope = this.getOrCreateScope(treeScope);
    scope.surfaceCount += 1;
    this.ensureScopeSvgContainer(scope);

    this.surfaceSeq += 1;
    const id = `${this.engineId}-s${this.surfaceSeq}`;
    const resolvedOptions: ResolvedSurfaceOptions = {
      shape: cloneShape(options?.shape),
      refractionMode: options?.refractionMode ?? 'displacement',
      viewportCulling: options?.viewportCulling ?? true,
      pointLight: options?.pointLight ?? true,
      pointLightLayer: options?.pointLightLayer ?? 'overlay',
      excludeRects: options?.excludeRects
        ? options.excludeRects.map((r) => ({ ...r }))
        : [],
      applySquircleClip: options?.applySquircleClip ?? true,
      skipFilterSdfClip: options?.skipFilterSdfClip ?? false,
      applyOuterShadow: options?.applyOuterShadow ?? true,
      disableDisplacement: options?.disableDisplacement ?? false,
      disableRim: options?.disableRim ?? false,
      sizeQuantization: Math.max(1, Math.round(options?.sizeQuantization ?? 4)),
      quantizeFilterPool: options?.quantizeFilterPool ?? false,
      allowParametric: options?.allowParametric ?? true,
      label: options?.label,
    };

    const savedStyles: SavedElementStyles = {
      backdropFilter: el.style.getPropertyValue('backdrop-filter'),
      webkitBackdropFilter: el.style.getPropertyValue('-webkit-backdrop-filter'),
      backgroundColor: el.style.getPropertyValue('background-color'),
      clipPath: el.style.getPropertyValue('clip-path'),
      borderRadius: el.style.getPropertyValue('border-radius'),
      boxShadow: el.style.getPropertyValue('box-shadow'),
      isolation: el.style.getPropertyValue('isolation'),
    };

    const measured = measureLocalElementSize(el);
    const hasCustomPreset = options?.preset !== undefined;
    const baseParams = hasCustomPreset
      ? { ...SOFT_GLASS_PRESETS[options.preset!] }
      : { ...this.engineParams };

    const record: SurfaceRecord = {
      id,
      element: el,
      savedStyles,
      treeScope,
      appliedAntiCullBg: false,
      antiCullBgChecked: false,
      options: resolvedOptions,
      useEngineBase: !hasCustomPreset,
      baseParams,
      localOverrides: options?.params ? { ...options.params } : {},
      observingResize: false,
      unobserveResize: null,
      pendingWidth: null,
      pendingHeight: null,
      lastResizeAtMs: 0,
      morphSettleTimerId: null,
      observingIntersection: false,
      culledByViewport: false,
      filterSuspended: false,
      activePoolEntry: null,
      width: measured.width,
      height: measured.height,
      diagnostics: {
        filterId: '',
        clipPathId: null,
        width: measured.width,
        height: measured.height,
        quantizedWidth: 0,
        quantizedHeight: 0,
        shapeKind: resolvedOptions.shape.kind,
        refractionMode: resolvedOptions.refractionMode,
        culledByViewport: false,
        parametricActive: false,
        sharedFilterRefCount: 0,
        linearRGB: baseParams.linearLight,
        displacementActive: false,
        chromaticDispersionActive: false,
        rimActive: false,
        bloomActive: false,
        blueNoiseActive: false,
        squircleClipActive: false,
        sdfMapMode: 'none',
        cacheHit: false,
        rebuildCount: 0,
      },
      disposed: false,
    };

    this.surfaces.set(el, record);
    this.syncViewportObserverForRecord(record);
    this.rebuildSurface(record);
    this.setupResizeObserver(record);

    const handle: SurfaceHandle = {
      id,
      element: el,
      updateParams: (patch: Partial<SoftGlassParams>) => {
        if (record.disposed || this.disposed) {
          return;
        }
        this.clearMorphSettleTimer(record);
        record.localOverrides = { ...record.localOverrides, ...patch };
        this.rebuildSurface(record);
      },
      setOptions: (patch: Partial<Omit<SurfaceOptions, 'preset' | 'params'>>) => {
        if (record.disposed || this.disposed) {
          return;
        }
        if (patch.shape !== undefined) {
          record.options.shape = cloneShape(patch.shape);
          this.cancelPendingResize(record);
          const nextSize = measureLocalElementSize(record.element);
          record.width = nextSize.width;
          record.height = nextSize.height;
        }
        if (patch.refractionMode !== undefined) {
          record.options.refractionMode = patch.refractionMode;
        }
        if (patch.viewportCulling !== undefined) {
          record.options.viewportCulling = patch.viewportCulling;
          this.syncViewportObserverForRecord(record);
        }
        if (patch.pointLight !== undefined) {
          record.options.pointLight = patch.pointLight;
        }
        if (patch.pointLightLayer !== undefined) {
          record.options.pointLightLayer = patch.pointLightLayer;
        }
        if (patch.excludeRects !== undefined) {
          record.options.excludeRects = patch.excludeRects.map((r) => ({ ...r }));
        }
        if (patch.applySquircleClip !== undefined) {
          record.options.applySquircleClip = patch.applySquircleClip;
        }
        if (patch.skipFilterSdfClip !== undefined) {
          record.options.skipFilterSdfClip = patch.skipFilterSdfClip;
        }
        if (patch.applyOuterShadow !== undefined) {
          record.options.applyOuterShadow = patch.applyOuterShadow;
        }
        if (patch.disableDisplacement !== undefined) {
          record.options.disableDisplacement = patch.disableDisplacement;
        }
        if (patch.disableRim !== undefined) {
          record.options.disableRim = patch.disableRim;
        }
        if (patch.sizeQuantization !== undefined) {
          record.options.sizeQuantization = Math.max(
            1,
            Math.round(patch.sizeQuantization)
          );
        }
        if (patch.quantizeFilterPool !== undefined) {
          record.options.quantizeFilterPool = patch.quantizeFilterPool;
        }
        if (patch.allowParametric !== undefined) {
          record.options.allowParametric = patch.allowParametric;
        }
        if (patch.label !== undefined) {
          record.options.label = patch.label;
        }
        this.rebuildSurface(record);
      },
      updateGeometry: (update: SurfaceGeometryUpdate) => {
        if (record.disposed || this.disposed) {
          return;
        }
        this.cancelPendingResize(record);
        if (update.shape !== undefined) {
          record.options.shape = cloneShape(update.shape);
        }
        if (
          typeof update.width === 'number' &&
          Number.isFinite(update.width) &&
          typeof update.height === 'number' &&
          Number.isFinite(update.height)
        ) {
          record.width = roundSubpixel(update.width);
          record.height = roundSubpixel(update.height);
        } else {
          const nextSize = measureLocalElementSize(record.element);
          record.width = nextSize.width;
          record.height = nextSize.height;
        }

        if (record.culledByViewport || record.filterSuspended) {
          record.diagnostics.width = record.width;
          record.diagnostics.height = record.height;
          record.diagnostics.shapeKind = record.options.shape.kind;
          return;
        }

        this.rebuildSurface(record);
      },
      setFilterSuspended: (suspended: boolean) => {
        if (record.disposed || this.disposed) {
          return;
        }
        const next = Boolean(suspended);
        if (record.filterSuspended === next) {
          return;
        }
        this.clearMorphSettleTimer(record);
        record.filterSuspended = next;
        if (!next) {
          const nextSize = measureLocalElementSize(record.element);
          if (nextSize.width >= 2 && nextSize.height >= 2) {
            record.width = nextSize.width;
            record.height = nextSize.height;
          }
        }
        this.rebuildSurface(record);
      },
      refresh: () => {
        if (record.disposed || this.disposed) {
          return;
        }
        this.cancelPendingResize(record);
        const nextSize = measureLocalElementSize(record.element);
        record.width = nextSize.width;
        record.height = nextSize.height;
        this.rebuildSurface(record);
      },
      notifyPositionChanged: () => {
        if (record.disposed || this.disposed) {
          return;
        }
        this.pointLight.notifyPositionChanged(record.element);
      },
      getDiagnostics: () => {
        if (record.activePoolEntry) {
          record.diagnostics.sharedFilterRefCount = record.activePoolEntry.refCount;
        }
        return { ...record.diagnostics };
      },
      dispose: () => {
        this.disposeSurfaceRecord(record);
      },
    };

    return handle;
  }

  updateParams(patch: Partial<SoftGlassParams>): void {
    if (this.disposed) {
      return;
    }
    this.engineParams = mergeSoftGlassParams(this.engineParams, patch);
    this.pointLight.beginBatch();
    try {
      for (const record of this.surfaces.values()) {
        record.baseParams = record.useEngineBase
          ? { ...this.engineParams }
          : mergeSoftGlassParams(record.baseParams, patch);
        this.rebuildSurface(record);
      }
    } finally {
      this.pointLight.endBatch();
    }
  }

  setPreset(preset: SoftGlassPresetName): void {
    if (this.disposed) {
      return;
    }
    this.activePreset = preset;
    this.engineParams = { ...SOFT_GLASS_PRESETS[preset] };
    this.pointLight.beginBatch();
    try {
      for (const record of this.surfaces.values()) {
        record.useEngineBase = true;
        record.baseParams = { ...this.engineParams };
        this.rebuildSurface(record);
      }
    } finally {
      this.pointLight.endBatch();
    }
  }

  updatePointLight(
    patch: Partial<SoftGlassPointLightConfig> | PointLightPresetName
  ): void {
    if (this.disposed) {
      return;
    }
    const resolved = isPointLightPresetName(patch)
      ? POINT_LIGHT_PRESETS[patch]
      : patch;
    this.pointLight.updateConfig(resolved);
  }

  getPointLightConfig(): SoftGlassPointLightConfig {
    return this.pointLight.getConfig();
  }

  setPointLightCursor(
    x: number,
    y: number,
    insideViewport = true,
    immediate = false
  ): void {
    if (this.disposed) {
      return;
    }
    this.pointLight.setCursor(x, y, insideViewport, immediate);
  }

  setExternalPointerControlled(controlled: boolean): void {
    if (this.disposed) {
      return;
    }
    this.pointLight.setExternalPointerControlled(controlled);
  }

  isExternalPointerControlled(): boolean {
    return this.pointLight.isExternalPointerControlled();
  }

  setPointLightOccluderRects(rects: readonly PointLightOccluderRect[]): void {
    if (this.disposed) {
      return;
    }
    this.pointLight.setOccluderRects(rects);
  }

  setPointLightZIndex(overlayZIndex: number, dodgeZIndex?: number): void {
    if (this.disposed) {
      return;
    }
    this.pointLight.setOverlayZIndex(overlayZIndex, dodgeZIndex);
  }

  getPointLightEngine(): GlassPointLightEngine {
    return this.pointLight;
  }

  getPointLightStats(): PointLightStats {
    return this.pointLight.getStats();
  }

  notifySurfacePositionChanged(el?: HTMLElement): void {
    if (this.disposed) {
      return;
    }
    this.pointLight.notifyPositionChanged(el);
  }

  notifySurfaceOrderChanged(): void {
    if (this.disposed) {
      return;
    }
    this.pointLight.notifyOrderChanged();
  }

  setSuspended(suspended: boolean): void {
    if (this.disposed) {
      return;
    }
    this.pointLight.setSuspended(suspended);
  }

  isSuspended(): boolean {
    return this.pointLight.isSuspended();
  }

  getFilterPoolStats(): FilterPoolStats {
    let activeSurfaces = 0;
    let culledSurfaces = 0;
    for (const record of this.surfaces.values()) {
      if (record.culledByViewport) {
        culledSurfaces += 1;
      } else {
        activeSurfaces += 1;
      }
    }
    let activeUniqueFilters = 0;
    for (const scope of this.scopes.values()) {
      for (const entry of scope.filterPool.values()) {
        if (entry.refCount > 0) {
          activeUniqueFilters += 1;
        }
      }
      for (const entry of scope.unpooledParametricEntries.values()) {
        if (entry.refCount > 0) {
          activeUniqueFilters += 1;
        }
      }
    }
    return {
      uniqueFilters: activeUniqueFilters,
      activeSurfaces,
      culledSurfaces,
    };
  }

  getParams(): SoftGlassParams {
    return { ...this.engineParams };
  }

  getPreset(): SoftGlassPresetName {
    return this.activePreset;
  }

  getSurfaceCount(): number {
    return this.surfaces.size;
  }

  getCacheStats(): { entries: number; activeObjectUrls: number } {
    return this.cache.getStats();
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;

    const win = this.doc.defaultView ?? globalThis;
    const caf = win.cancelAnimationFrame ?? globalThis.cancelAnimationFrame;
    if (this.pendingResizeRafId !== null && typeof caf === 'function') {
      caf.call(win, this.pendingResizeRafId);
    }
    this.pendingResizeRafId = null;
    this.pendingResizeRecords.clear();

    if (this.intersectionObserver) {
      this.intersectionObserver.disconnect();
      this.intersectionObserver = null;
    }

    const allRecords = Array.from(this.surfaces.values());
    for (const record of allRecords) {
      this.disposeSurfaceRecord(record);
    }
    this.surfaces.clear();

    if (this.unregisterPostResizeBatchHook) {
      this.unregisterPostResizeBatchHook();
      this.unregisterPostResizeBatchHook = null;
    }

    for (const scope of this.scopes.values()) {
      scope.filterPool.clear();
      scope.unpooledParametricEntries.clear();
      if (scope.svgRoot && scope.svgRoot.parentNode) {
        scope.svgRoot.parentNode.removeChild(scope.svgRoot);
      }
      scope.svgRoot = null;
      scope.defsEl = null;
      scope.surfaceCount = 0;
    }
    this.scopes.clear();

    this.pointLight.dispose();
    if (this.ownsCache) {
      this.cache.dispose();
    }
  }

  private assertNotDisposed(): void {
    if (this.disposed) {
      throw new Error('SvgGlassFilterEngine has been disposed.');
    }
  }

  private getOrCreateScope(root: ScopeRoot): TreeScopeContainer {
    const existing = this.scopes.get(root);
    if (existing) {
      return existing;
    }
    const isShadow = isShadowRootNode(root, this.doc);
    const scopeId = isShadow ? `sr${++this.shadowScopeSeq}` : 'doc';
    const created: TreeScopeContainer = {
      root,
      isShadow,
      scopeId,
      svgRoot: null,
      defsEl: null,
      filterPool: new Map<string, FilterPoolEntry>(),
      unpooledParametricEntries: new Set<FilterPoolEntry>(),
      surfaceCount: 0,
    };
    this.scopes.set(root, created);
    return created;
  }

  private ensureScopeSvgContainer(scope: TreeScopeContainer): SVGElement | null {
    const mountTarget: Node | null = scope.isShadow
      ? (scope.root as ShadowRoot)
      : this.doc.body ?? this.doc.documentElement;
    if (!mountTarget) {
      return null;
    }

    if (scope.svgRoot && scope.defsEl) {
      if (scope.svgRoot.parentNode !== mountTarget) {
        mountTarget.appendChild(scope.svgRoot);
      }
      return scope.defsEl;
    }

    const svgId = scope.isShadow
      ? `${this.engineId}-${scope.scopeId}-defs-host`
      : `${this.engineId}-defs-host`;
    const svg = createSvgElement(this.doc, 'svg', {
      id: svgId,
      'data-apogee-owned': '1',
      'aria-hidden': 'true',
      focusable: 'false',
      width: '0',
      height: '0',
    });

    // IMPORTANT: Never use display:none, which disables SVG <filter> lookup in Chromium.
    svg.style.setProperty('position', 'fixed');
    svg.style.setProperty('top', '0');
    svg.style.setProperty('left', '0');
    svg.style.setProperty('width', '0');
    svg.style.setProperty('height', '0');
    svg.style.setProperty('pointer-events', 'none');
    svg.style.setProperty('overflow', 'hidden');

    const defs = createSvgElement(this.doc, 'defs');
    svg.appendChild(defs);
    mountTarget.appendChild(svg);

    scope.svgRoot = svg;
    scope.defsEl = defs;
    return defs;
  }

  private cleanupScopeIfEmpty(scope: TreeScopeContainer): void {
    if (scope.surfaceCount > 0) {
      return;
    }
    this.evictWarmPoolEntries(scope, 0);
    for (const entry of scope.unpooledParametricEntries) {
      if (entry.filterEl.parentNode) {
        entry.filterEl.parentNode.removeChild(entry.filterEl);
      }
    }
    scope.unpooledParametricEntries.clear();
    if (scope.isShadow) {
      if (scope.svgRoot && scope.svgRoot.parentNode) {
        scope.svgRoot.parentNode.removeChild(scope.svgRoot);
      }
      scope.svgRoot = null;
      scope.defsEl = null;
      scope.filterPool.clear();
      this.scopes.delete(scope.root);
    }
  }

  private ensureIntersectionObserver(): IntersectionObserver | null {
    if (this.intersectionObserver) {
      return this.intersectionObserver;
    }
    const IO =
      this.doc.defaultView?.IntersectionObserver ?? globalThis.IntersectionObserver;
    if (typeof IO !== 'function') {
      return null;
    }

    this.intersectionObserver = new IO(
      (entries) => {
        if (this.disposed) {
          return;
        }
        this.pointLight.beginBatch();
        try {
          for (let i = 0; i < entries.length; i++) {
            const entry = entries[i];
            const record = this.surfaces.get(entry.target as HTMLElement);
            if (!record || record.disposed || !record.options.viewportCulling) {
              continue;
            }
            const shouldCull = !entry.isIntersecting;
            if (shouldCull === record.culledByViewport) {
              continue;
            }
            if (shouldCull) {
              this.cancelPendingResize(record);
            }
            record.culledByViewport = shouldCull;
            this.rebuildSurface(record);
          }
        } finally {
          this.pointLight.endBatch();
        }
      },
      {
        root: null,
        rootMargin: '260px 0px 260px 0px',
        threshold: 0,
      }
    );

    return this.intersectionObserver;
  }

  private syncViewportObserverForRecord(record: SurfaceRecord): void {
    const io = this.ensureIntersectionObserver();
    if (!io) {
      record.culledByViewport = false;
      return;
    }

    if (record.options.viewportCulling) {
      if (!record.observingIntersection) {
        io.observe(record.element);
        record.observingIntersection = true;
      }
    } else {
      if (record.observingIntersection) {
        io.unobserve(record.element);
        record.observingIntersection = false;
      }
      record.culledByViewport = false;
    }
  }

  private clearMorphSettleTimer(record: SurfaceRecord): void {
    if (record.morphSettleTimerId !== null) {
      clearTimeout(record.morphSettleTimerId);
      record.morphSettleTimerId = null;
    }
  }

  private cancelPendingResize(record: SurfaceRecord): void {
    this.clearMorphSettleTimer(record);
    this.pendingResizeRecords.delete(record);
    record.pendingWidth = null;
    record.pendingHeight = null;
  }

  private hasRunningMorphAnimation(el: HTMLElement): boolean {
    const check = (node: Element | null): boolean => {
      if (!node || typeof node.getAnimations !== 'function') {
        return false;
      }
      try {
        return node.getAnimations().some((a) => a.playState === 'running');
      } catch {
        return false;
      }
    };
    return check(el) || check(el.parentElement);
  }

  private applyTemporaryParametricStretch(
    record: SurfaceRecord,
    nextW: number,
    nextH: number,
    params: SoftGlassParams
  ): void {
    const entry = record.activePoolEntry;
    if (!entry?.parametric) {
      return;
    }
    const width = roundSubpixel(nextW);
    const height = roundSubpixel(nextH);
    record.width = width;
    record.height = height;

    const shapeKind = record.options.shape.kind;
    if (record.options.applySquircleClip) {
      const needsPathClip =
        width >= 2 &&
        height >= 2 &&
        (shapeKind !== 'rect' || params.squircleExponent > 2.05);
      if (needsPathClip) {
        if (record.element.style.getPropertyValue('border-radius') !== '0px') {
          record.element.style.setProperty('border-radius', '0px');
        }
        const pathData = buildShapeClipPathData(
          width,
          height,
          params.cornerRadius,
          params.squircleExponent,
          record.options.shape
        );
        const nextClip = `path("${pathData}")`;
        if (record.element.style.getPropertyValue('clip-path') !== nextClip) {
          record.element.style.setProperty('clip-path', nextClip);
        }
      } else {
        const nextRadius = `${fmt(params.cornerRadius, 2)}px`;
        if (record.element.style.getPropertyValue('border-radius') !== nextRadius) {
          record.element.style.setProperty('border-radius', nextRadius);
        }
        restoreInlineProperty(
          record.element.style,
          'clip-path',
          record.savedStyles.clipPath
        );
      }
    }

    entry.parametric.update(width, height, record.options.shape, params, true);

    const qW = width >= 2 ? quantizeDimension(width, record.options.sizeQuantization) : 0;
    const qH = height >= 2 ? quantizeDimension(height, record.options.sizeQuantization) : 0;
    this.pointLight.syncSurface({
      element: record.element,
      enabled: record.options.pointLight,
      pointLightLayer: record.options.pointLightLayer,
      culledByViewport: record.culledByViewport || record.filterSuspended,
      localWidth: width,
      localHeight: height,
      quantizedWidth: Math.max(2, qW || Math.round(width)),
      quantizedHeight: Math.max(2, qH || Math.round(height)),
      cornerRadius: params.cornerRadius,
      squircleExponent: params.squircleExponent,
      bevelWidth: params.bevelWidth,
      shape: record.options.shape,
      excludeRects: record.options.excludeRects,
    });

    record.diagnostics.width = width;
    record.diagnostics.height = height;
    record.diagnostics.quantizedWidth = qW;
    record.diagnostics.quantizedHeight = qH;
  }

  private ensurePostResizeBatchHook(): void {
    if (this.unregisterPostResizeBatchHook) {
      return;
    }
    this.unregisterPostResizeBatchHook = registerPostResizeBatchHook(this.doc, {
      begin: () => {
        if (!this.disposed) {
          this.heightChangedInResizeBatch = false;
          this.pointLight.beginBatch();
        }
      },
      end: () => {
        if (this.disposed) {
          return;
        }
        if (this.heightChangedInResizeBatch && this.surfaces.size > 1) {
          this.pointLight.notifyPositionChanged();
        }
        this.heightChangedInResizeBatch = false;
        // ResizeObserver runs after Layout and immediately before Paint; flush coalesced
        // point-light updates synchronously here so underlay glow canvases stay 0-frame locked.
        this.pointLight.endBatch(true);
        if (this.pendingResizeRecords.size === 0) {
          return;
        }
        const win = this.doc.defaultView ?? globalThis;
        const raf = win.requestAnimationFrame ?? globalThis.requestAnimationFrame;
        if (typeof raf !== 'function') {
          this.flushPendingResizes();
          return;
        }
        if (this.pendingResizeRafId === null) {
          this.pendingResizeRafId = raf.call(win, () => {
            this.pendingResizeRafId = null;
            this.flushPendingResizes();
          });
        }
      },
    });
  }

  private handleObservedResize(record: SurfaceRecord, entry: ResizeObserverEntry): void {
    if (this.disposed || record.disposed) {
      return;
    }

    let nextW = 0;
    let nextH = 0;
    const borderBox = entry.borderBoxSize?.[0];
    if (borderBox && borderBox.inlineSize > 0 && borderBox.blockSize > 0) {
      nextW = roundSubpixel(borderBox.inlineSize);
      nextH = roundSubpixel(borderBox.blockSize);
    } else {
      const measured = measureLocalElementSize(record.element);
      nextW = measured.width;
      nextH = measured.height;
    }

    const smoothStartH = consumeSmoothHeightFrame0StartHeight(record.element, nextH);
    if (smoothStartH !== null) {
      nextH = roundSubpixel(smoothStartH);
    }

    if (nextW < 2 || nextH < 2) {
      this.cancelPendingResize(record);
      return;
    }

    if (
      Math.abs(nextW - record.width) < 0.005 &&
      Math.abs(nextH - record.height) < 0.005
    ) {
      // Cancel any stale pending resize queued on an earlier ResizeObserver pass
      // (e.g. Pass 1 saw natural target height before SmoothHeight snapped back to start height).
      this.cancelPendingResize(record);
      this.pointLight.reconcileSurfaceBoxIfStale(record.element, nextW, nextH);
      return;
    }

    // O(1) short-circuit for offscreen viewport-culled or suspended surfaces (eliminates O(N^2) resize storms).
    const heightChanged = Math.abs(nextH - record.height) >= 0.5;
    if (record.culledByViewport || record.filterSuspended) {
      this.cancelPendingResize(record);
      record.width = nextW;
      record.height = nextH;
      record.diagnostics.width = nextW;
      record.diagnostics.height = nextH;
      if (heightChanged) {
        this.heightChangedInResizeBatch = true;
      }
      return;
    }

    if (heightChanged) {
      this.heightChangedInResizeBatch = true;
    }

    const nowMs =
      typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now();
    const isRapidMorph =
      (record.lastResizeAtMs > 0 && nowMs - record.lastResizeAtMs < 120) ||
      this.hasRunningMorphAnimation(record.element);
    record.lastResizeAtMs = nowMs;

    // Zero-lag synchronous before-paint update for solely-owned parametric surfaces:
    // - Same structural bucket: ~0.05ms in-place attribute mutation (0 encodes, identical filterId).
    // - Rapid morph across incompatible buckets (e.g. pill height sweeping rect-1d-x <-> rect-2d
    //   during WAAPI expand/collapse): stretch live parametric filter in-place (0 toDataURL,
    //   0 <filter> DOM rebuilds) and commit 1 exact settle rebuild once the morph rests.
    // - Discrete single-step cross-bucket resize: synchronous before-paint rebuild (0-frame lag).
    if (
      record.activePoolEntry?.parametric &&
      record.activePoolEntry.refCount === 1 &&
      nextW >= 4 &&
      nextH >= 4
    ) {
      const params = this.getEffectiveParams(record);
      const nextQW = quantizeDimension(nextW, record.options.sizeQuantization);
      const nextQH = quantizeDimension(nextH, record.options.sizeQuantization);
      const { packW: nextPackW, packH: nextPackH } = resolveParametricPackDims(
        nextW,
        nextH,
        nextQW,
        nextQH,
        record.options.sizeQuantization
      );
      const nextInfo = computeParametricStructuralInfo(
        nextPackW,
        nextPackH,
        params,
        record.options
      );
      const nextKey = nextInfo?.key ?? null;
      const prevParametric = record.activePoolEntry.parametric;
      if (nextKey === prevParametric.structuralKey) {
        this.cancelPendingResize(record);
        record.width = nextW;
        record.height = nextH;
        this.rebuildSurface(record);
        return;
      }
      const is1DOrDisplacementBucketShift =
        record.options.refractionMode === 'displacement' ||
        prevParametric.mode === 'rect-1d-x' ||
        prevParametric.mode === 'rect-1d-y' ||
        nextInfo === null ||
        nextInfo.mode === 'rect-1d-x' ||
        nextInfo.mode === 'rect-1d-y';
      if (isRapidMorph && is1DOrDisplacementBucketShift) {
        this.pendingResizeRecords.delete(record);
        record.pendingWidth = null;
        record.pendingHeight = null;
        this.applyTemporaryParametricStretch(record, nextW, nextH, params);
        this.clearMorphSettleTimer(record);
        record.morphSettleTimerId = setTimeout(() => {
          record.morphSettleTimerId = null;
          if (
            this.disposed ||
            record.disposed ||
            record.culledByViewport ||
            record.filterSuspended
          ) {
            return;
          }
          this.pointLight.beginBatch();
          try {
            this.rebuildSurface(record);
          } finally {
            this.pointLight.endBatch(true);
          }
        }, 75);
        return;
      }
      if (nextKey !== null) {
        this.cancelPendingResize(record);
        record.width = nextW;
        record.height = nextH;
        this.rebuildSurface(record);
        return;
      }
    }

    record.pendingWidth = nextW;
    record.pendingHeight = nextH;
    this.pendingResizeRecords.add(record);
  }

  private flushPendingResizes(): void {
    if (this.disposed || this.pendingResizeRecords.size === 0) {
      this.pendingResizeRecords.clear();
      return;
    }

    const batch = Array.from(this.pendingResizeRecords);
    this.pendingResizeRecords.clear();

    this.pointLight.beginBatch();
    let anyHeightChanged = false;
    try {
      for (let i = 0; i < batch.length; i++) {
        const record = batch[i];
        if (record.disposed || this.disposed) {
          record.pendingWidth = null;
          record.pendingHeight = null;
          continue;
        }
        const w = record.pendingWidth;
        const h = record.pendingHeight;
        record.pendingWidth = null;
        record.pendingHeight = null;
        if (w === null || h === null) {
          continue;
        }
        if (
          Math.abs(w - record.width) < 0.005 &&
          Math.abs(h - record.height) < 0.005
        ) {
          continue;
        }
        if (Math.abs(h - record.height) >= 0.5) {
          anyHeightChanged = true;
        }
        record.width = w;
        record.height = h;

        if (record.culledByViewport || record.filterSuspended) {
          record.diagnostics.width = w;
          record.diagnostics.height = h;
          continue;
        }

        this.rebuildSurface(record);
      }
      if (anyHeightChanged && this.surfaces.size > 1) {
        this.pointLight.notifyPositionChanged();
      }
    } finally {
      this.pointLight.endBatch(true);
    }
  }

  private setupResizeObserver(record: SurfaceRecord): void {
    if (record.observingResize) {
      return;
    }
    this.ensurePostResizeBatchHook();
    record.unobserveResize = observePostSmoothHeightResize(
      this.doc,
      record.element,
      (entry) => {
        this.handleObservedResize(record, entry);
      }
    );
    record.observingResize = true;
  }

  private getEffectiveParams(record: SurfaceRecord): SoftGlassParams {
    return mergeSoftGlassParams(record.baseParams, record.localOverrides);
  }

  private detachEntryIfUnused(entry: FilterPoolEntry): void {
    if (entry.refCount <= 0 && entry.filterEl.parentNode) {
      entry.filterEl.parentNode.removeChild(entry.filterEl);
    }
  }

  private releasePoolEntry(record: SurfaceRecord, scope?: TreeScopeContainer): void {
    const prev = record.activePoolEntry;
    if (!prev) {
      return;
    }
    record.activePoolEntry = null;
    prev.refCount = Math.max(0, prev.refCount - 1);
    // Detach idle refCount===0 <filter> subtrees from live <defs> immediately (eliminates 7,700+
    // idle SVG DOM nodes from document.querySelectorAll scans) while keeping them warm in JS LRU.
    this.detachEntryIfUnused(prev);
    const targetScope = scope ?? this.scopes.get(record.treeScope);
    if (targetScope) {
      if (prev.refCount <= 0 && prev.poolKey === '') {
        targetScope.unpooledParametricEntries.delete(prev);
      }
      this.evictWarmPoolEntries(targetScope, MAX_FILTER_POOL_ENTRIES);
    }
  }

  private evictWarmPoolEntries(scope: TreeScopeContainer, maxAllowed: number): void {
    if (scope.filterPool.size <= maxAllowed) {
      return;
    }
    for (const [key, entry] of scope.filterPool.entries()) {
      if (scope.filterPool.size <= maxAllowed) {
        break;
      }
      if (entry.refCount <= 0) {
        scope.filterPool.delete(key);
        if (entry.filterEl.parentNode) {
          entry.filterEl.parentNode.removeChild(entry.filterEl);
        }
      }
    }
  }

  private rekeyLiveParametricEntry(
    scope: TreeScopeContainer,
    entry: FilterPoolEntry,
    nextPoolKey: string
  ): void {
    if (entry.poolKey === nextPoolKey) {
      return;
    }
    if (entry.poolKey !== '' && scope.filterPool.get(entry.poolKey) === entry) {
      scope.filterPool.delete(entry.poolKey);
    }
    scope.unpooledParametricEntries.delete(entry);

    const occupant = scope.filterPool.get(nextPoolKey);
    if (!occupant || occupant === entry) {
      entry.poolKey = nextPoolKey;
      scope.filterPool.set(nextPoolKey, entry);
      return;
    }
    if (occupant.refCount <= 0) {
      scope.filterPool.delete(nextPoolKey);
      if (occupant.filterEl.parentNode) {
        occupant.filterEl.parentNode.removeChild(occupant.filterEl);
      }
      entry.poolKey = nextPoolKey;
      scope.filterPool.set(nextPoolKey, entry);
      return;
    }
    // Another active surface currently owns nextPoolKey; keep this live parametric filter
    // isolated so in-place mutations never collide or overwrite the pooled occupant.
    entry.poolKey = '';
    scope.unpooledParametricEntries.add(entry);
  }

  private acquirePoolEntry(
    scope: TreeScopeContainer,
    width: number,
    height: number,
    params: SoftGlassParams,
    options: ResolvedSurfaceOptions,
    prevOwnedEntry: FilterPoolEntry | null
  ): { entry: FilterPoolEntry; poolHit: boolean; inPlaceUpdated: boolean } {
    const qW =
      width >= 2 ? quantizeDimension(width, options.sizeQuantization) : 0;
    const qH =
      height >= 2 ? quantizeDimension(height, options.sizeQuantization) : 0;
    const exactWStr = fmt(width, 2);
    const exactHStr = fmt(height, 2);

    const poolKey = buildFilterPoolKey(
      exactWStr,
      exactHStr,
      qW,
      qH,
      params,
      options
    );

    const halfStep =
      options.quantizeFilterPool && options.sizeQuantization > 1
        ? Math.ceil(options.sizeQuantization * 0.5)
        : 0;
    const filterW = options.quantizeFilterPool && qW >= 2 ? qW + halfStep : width;
    const filterH = options.quantizeFilterPool && qH >= 2 ? qH + halfStep : height;

    // 1. Zero-PNG in-place parametric mutation when this surface solely owns a structurally
    //    compatible parametric full Soft Glass <filter> (0 toDataURL, 0 DOM nodes, ~0.1ms JS!).
    if (
      prevOwnedEntry &&
      prevOwnedEntry.refCount === 1 &&
      prevOwnedEntry.parametric &&
      filterW >= 4 &&
      filterH >= 4
    ) {
      const { packW, packH } = resolveParametricPackDims(
        filterW,
        filterH,
        qW,
        qH,
        options.sizeQuantization
      );
      const nextStructuralKey = computeParametricStructuralKey(
        packW,
        packH,
        params,
        options
      );
      if (nextStructuralKey === prevOwnedEntry.parametric.structuralKey) {
        if (scope.defsEl && prevOwnedEntry.filterEl.parentNode !== scope.defsEl) {
          scope.defsEl.appendChild(prevOwnedEntry.filterEl);
        }
        prevOwnedEntry.parametric.update(filterW, filterH, options.shape, params);
        prevOwnedEntry.meta.quantizedWidth = qW;
        prevOwnedEntry.meta.quantizedHeight = qH;
        this.rekeyLiveParametricEntry(scope, prevOwnedEntry, poolKey);
        return { entry: prevOwnedEntry, poolHit: true, inPlaceUpdated: true };
      }
    }

    // 2. Exact pool hit (preserves deduplicated refCount sharing across identical surfaces)
    const existing = scope.filterPool.get(poolKey);
    if (existing) {
      if (scope.defsEl && existing.filterEl.parentNode !== scope.defsEl) {
        scope.defsEl.appendChild(existing.filterEl);
      }
      scope.filterPool.delete(poolKey);
      scope.filterPool.set(poolKey, existing);
      existing.refCount += 1;
      return { entry: existing, poolHit: true, inPlaceUpdated: false };
    }

    // 3. Allocate fresh <filter> (reusing cached invariant parametric PNG tile packs with 0 encodes when warm)
    this.filterPoolSeq += 1;
    const filterId = scope.isShadow
      ? `${this.engineId}-${scope.scopeId}-p${this.filterPoolSeq}`
      : `${this.engineId}-p${this.filterPoolSeq}`;

    const built = this.buildFilterNode(
      filterId,
      filterW,
      filterH,
      params,
      options,
      qW,
      qH
    );
    if (scope.defsEl) {
      scope.defsEl.appendChild(built.filterEl);
    }

    const created: FilterPoolEntry = {
      poolKey,
      filterId,
      filterEl: built.filterEl,
      meta: built.meta,
      parametric: built.parametric,
      refCount: 1,
    };
    scope.filterPool.set(poolKey, created);
    this.evictWarmPoolEntries(scope, MAX_FILTER_POOL_ENTRIES);
    return { entry: created, poolHit: false, inPlaceUpdated: false };
  }

  private rebuildSurface(record: SurfaceRecord): void {
    const nextScopeRoot = resolveTreeScope(record.element, this.doc);
    if (nextScopeRoot !== record.treeScope) {
      const oldScope = this.scopes.get(record.treeScope);
      if (oldScope) {
        this.releasePoolEntry(record, oldScope);
        oldScope.surfaceCount = Math.max(0, oldScope.surfaceCount - 1);
        this.cleanupScopeIfEmpty(oldScope);
      }
      record.treeScope = nextScopeRoot;
      const nextScope = this.getOrCreateScope(nextScopeRoot);
      nextScope.surfaceCount += 1;
    }

    const scope = this.getOrCreateScope(record.treeScope);
    const defsEl = this.ensureScopeSvgContainer(scope);
    if (!defsEl) {
      return;
    }

    const params = this.getEffectiveParams(record);
    const width = roundSubpixel(record.width);
    const height = roundSubpixel(record.height);
    const shapeKind = record.options.shape.kind;
    const qW =
      width >= 2 ? quantizeDimension(width, record.options.sizeQuantization) : 0;
    const qH =
      height >= 2 ? quantizeDimension(height, record.options.sizeQuantization) : 0;

    // 1. Native Impl-Thread Compositor Clip (`clip-path: path("...")`)
    //    Eliminates external SVG <clipPath> cross-DOM lag during 180Hz wheel scrolling,
    //    and carves opposite-winding hollow-rect holes + L-panel reflex notches natively.
    let squircleClipActive = false;
    let activeClipId: string | null = null;

    if (record.options.applySquircleClip) {
      const needsPathClip =
        width >= 2 &&
        height >= 2 &&
        (shapeKind !== 'rect' || params.squircleExponent > 2.05);

      if (needsPathClip) {
        if (record.element.style.getPropertyValue('border-radius') !== '0px') {
          record.element.style.setProperty('border-radius', '0px');
        }
        const pathData = buildShapeClipPathData(
          width,
          height,
          params.cornerRadius,
          params.squircleExponent,
          record.options.shape
        );
        const nextClip = `path("${pathData}")`;
        if (record.element.style.getPropertyValue('clip-path') !== nextClip) {
          record.element.style.setProperty('clip-path', nextClip);
        }
        squircleClipActive = true;
        activeClipId = 'inline-path';
      } else {
        const nextRadius = `${fmt(params.cornerRadius, 2)}px`;
        if (record.element.style.getPropertyValue('border-radius') !== nextRadius) {
          record.element.style.setProperty('border-radius', nextRadius);
        }
        restoreInlineProperty(
          record.element.style,
          'clip-path',
          record.savedStyles.clipPath
        );
      }
    } else {
      restoreInlineProperty(
        record.element.style,
        'clip-path',
        record.savedStyles.clipPath
      );
      restoreInlineProperty(
        record.element.style,
        'border-radius',
        record.savedStyles.borderRadius
      );
    }

    // 2. Outer ambient shadow
    if (record.options.applyOuterShadow) {
      if (params.outerShadowOpacity > 0.002) {
        const op = clamp(params.outerShadowOpacity, 0, 1);
        const nextShadow = `0 14px 36px rgba(0, 0, 0, ${fmt(op * 0.65, 3)}), 0 2px 10px rgba(0, 0, 0, ${fmt(op * 0.42, 3)})`;
        if (record.element.style.getPropertyValue('box-shadow') !== nextShadow) {
          record.element.style.setProperty('box-shadow', nextShadow);
        }
      } else if (record.element.style.getPropertyValue('box-shadow') !== 'none') {
        record.element.style.setProperty('box-shadow', 'none');
      }
    } else {
      restoreInlineProperty(
        record.element.style,
        'box-shadow',
        record.savedStyles.boxShadow
      );
    }

    // 3. Anti-cull background safeguard for empty pure-glass overlays (checked once per surface
    //    and skipped on data-apogee-glass-plate="1" whose CSS already sets 0.002 alpha).
    if (record.element.style.getPropertyValue('isolation') !== 'isolate') {
      record.element.style.setProperty('isolation', 'isolate');
    }
    if (!record.antiCullBgChecked) {
      record.antiCullBgChecked = true;
      if (record.element.getAttribute('data-apogee-glass-plate') !== '1') {
        const view = this.doc.defaultView;
        let computedBg = '';
        if (view && typeof view.getComputedStyle === 'function') {
          try {
            computedBg = view.getComputedStyle(record.element).backgroundColor;
          } catch {
            computedBg = '';
          }
        }
        if (!record.appliedAntiCullBg && isTransparentCssColor(computedBg)) {
          record.element.style.setProperty(
            'background-color',
            'rgba(255, 255, 255, 0.002)'
          );
          record.appliedAntiCullBg = true;
        }
      }
    }

    // 4. Viewport culling or per-TreeScope full Soft Glass <filter> (zero-PNG parametric in-place update when eligible)
    let filterId = 'culled';
    let sharedRefCount = 0;
    let meta: BuiltFilterMetadata = {
      quantizedWidth: qW,
      quantizedHeight: qH,
      displacementActive: false,
      chromaticDispersionActive: false,
      rimActive: false,
      bloomActive: false,
      blueNoiseActive: false,
      usedSdfMaps: false,
      cacheHit: false,
      parametricActive: false,
    };

    if (record.culledByViewport || record.filterSuspended) {
      filterId = record.filterSuspended ? 'suspended' : 'culled';
      this.releasePoolEntry(record, scope);
      record.element.style.setProperty('backdrop-filter', 'none');
      record.element.style.setProperty('-webkit-backdrop-filter', 'none');
    } else {
      const prevEntry = record.activePoolEntry;
      const acquired = this.acquirePoolEntry(
        scope,
        width,
        height,
        params,
        record.options,
        prevEntry
      );
      if (!acquired.inPlaceUpdated) {
        if (prevEntry && prevEntry !== acquired.entry) {
          prevEntry.refCount = Math.max(0, prevEntry.refCount - 1);
          this.detachEntryIfUnused(prevEntry);
          if (prevEntry.refCount <= 0 && prevEntry.poolKey === '') {
            scope.unpooledParametricEntries.delete(prevEntry);
          }
          this.evictWarmPoolEntries(scope, MAX_FILTER_POOL_ENTRIES);
        } else if (prevEntry === acquired.entry) {
          // Balance acquirePoolEntry increment when re-binding identical poolKey
          acquired.entry.refCount = Math.max(1, acquired.entry.refCount - 1);
        }
      }
      record.activePoolEntry = acquired.entry;

      filterId = acquired.entry.filterId;
      sharedRefCount = acquired.entry.refCount;
      meta = {
        ...acquired.entry.meta,
        cacheHit: acquired.poolHit || acquired.entry.meta.cacheHit,
      };

      const filterUrl = `url(#${filterId})`;
      if (record.element.style.getPropertyValue('backdrop-filter') !== filterUrl) {
        record.element.style.setProperty('backdrop-filter', filterUrl);
        record.element.style.setProperty('-webkit-backdrop-filter', filterUrl);
      }
    }

    // 5. Sync 3D Virtual Point Light surface descriptor
    this.pointLight.syncSurface({
      element: record.element,
      enabled: record.options.pointLight,
      pointLightLayer: record.options.pointLightLayer,
      culledByViewport: record.culledByViewport || record.filterSuspended,
      localWidth: width,
      localHeight: height,
      quantizedWidth: Math.max(2, qW || Math.round(width)),
      quantizedHeight: Math.max(2, qH || Math.round(height)),
      cornerRadius: params.cornerRadius,
      squircleExponent: params.squircleExponent,
      bevelWidth: params.bevelWidth,
      shape: record.options.shape,
      excludeRects: record.options.excludeRects,
    });

    record.diagnostics = {
      filterId,
      clipPathId: activeClipId,
      width,
      height,
      quantizedWidth: meta.quantizedWidth,
      quantizedHeight: meta.quantizedHeight,
      shapeKind,
      refractionMode: record.options.refractionMode,
      culledByViewport: record.culledByViewport,
      parametricActive: meta.parametricActive,
      sharedFilterRefCount: sharedRefCount,
      linearRGB: params.linearLight,
      displacementActive: meta.displacementActive,
      chromaticDispersionActive: meta.chromaticDispersionActive,
      rimActive: meta.rimActive,
      bloomActive: meta.bloomActive,
      blueNoiseActive: meta.blueNoiseActive,
      squircleClipActive,
      sdfMapMode: meta.usedSdfMaps ? this.cache.getMode() : 'none',
      cacheHit: meta.cacheHit,
      rebuildCount: record.diagnostics.rebuildCount + 1,
    };
  }

  private buildFilterNode(
    filterId: string,
    width: number,
    height: number,
    params: SoftGlassParams,
    options: ResolvedSurfaceOptions,
    quantizedWidthOverride?: number,
    quantizedHeightOverride?: number
  ): {
    filterEl: SVGElement;
    meta: BuiltFilterMetadata;
    parametric: ParametricFilterController | null;
  } {
    const colorSpace = params.linearLight ? 'linearRGB' : 'sRGB';
    // Only emit explicit sRGB override on child <fe*> nodes when parent <filter> is linearRGB
    // (omitting redundant child sRGB attributes avoids per-node Skia color-space checks for +16% FPS).
    const srgbChildSpace = params.linearLight ? 'sRGB' : undefined;

    if (width < 2 || height < 2) {
      const fallbackFilter = createSvgElement(this.doc, 'filter', {
        id: filterId,
        filterUnits: 'objectBoundingBox',
        x: '0',
        y: '0',
        width: '1',
        height: '1',
        'color-interpolation-filters': colorSpace,
      });
      if (params.blurRadius > 0.01) {
        fallbackFilter.appendChild(
          createSvgElement(this.doc, 'feGaussianBlur', {
            in: 'SourceGraphic',
            stdDeviation: fmt(params.blurRadius, 3),
            edgeMode: 'duplicate',
          })
        );
      } else {
        fallbackFilter.appendChild(
          createSvgElement(this.doc, 'feOffset', {
            in: 'SourceGraphic',
            dx: '0',
            dy: '0',
          })
        );
      }
      return {
        filterEl: fallbackFilter,
        meta: {
          quantizedWidth: 0,
          quantizedHeight: 0,
          displacementActive: false,
          chromaticDispersionActive: false,
          rimActive: false,
          bloomActive: false,
          blueNoiseActive: false,
          usedSdfMaps: false,
          cacheHit: false,
          parametricActive: false,
        },
        parametric: null,
      };
    }

    const qW =
      quantizedWidthOverride && quantizedWidthOverride >= 2
        ? quantizedWidthOverride
        : quantizeDimension(width, options.sizeQuantization);
    const qH =
      quantizedHeightOverride && quantizedHeightOverride >= 2
        ? quantizedHeightOverride
        : quantizeDimension(height, options.sizeQuantization);
    const ceilW = Math.ceil(width);
    const ceilH = Math.ceil(height);
    const ceilWStr = String(ceilW);
    const ceilHStr = String(ceilH);
    const exactWStr = fmt(width, 2);
    const exactHStr = fmt(height, 2);
    const maskScaleX = width / Math.max(1, qW);
    const maskScaleY = height / Math.max(1, qH);

    // Parametric live-binding accumulators (populated ONLY when parametricActive === true)
    const boxCropEls: SVGElement[] = [];
    const paddedCropEls: Array<{ el: SVGElement; pad: number }> = [];
    const rectImageBindings: Array<{
      el: SVGElement;
      spec: ParametricRectSpec;
      clipPad: number;
      dynamic: boolean;
    }> = [];
    const clampedBboxBindings: Array<{
      els: SVGElement[];
      spec: ParametricRectSpec;
      pad: number;
      dynamic: boolean;
    }> = [];
    const gpuOffsetBindings: Array<{
      el: SVGElement;
      dirX: number;
      dirY: number;
      shiftRatio: number;
    }> = [];
    const dispScaleBindings: Array<{
      el: SVGElement;
      delta: number;
    }> = [];
    const rimLensOffsetBindings: Array<{
      el: SVGElement;
      dirX: number;
      dirY: number;
    }> = [];
    let rimLensDispEl: SVGElement | null = null;
    let rimLensBlurEl: SVGElement | null = null;
    let wideBlurEl: SVGElement | null = null;

    const ambientActive =
      params.ambientScatterMix > 0.005 && params.ambientScatterRadius > 0.5;
    const bloomActive = params.bloomStrength > 0.01;
    const rimActive =
      !options.disableRim &&
      params.rimIntensity > 0.005 &&
      (params.rimWidth > 0.02 || params.rimInnerHaloWidth > 0.05);
    const specActive =
      !options.disableRim &&
      params.rimSpecularBoost > 0.005 &&
      params.rimWidth > 0.02;

    const { packW, packH } = resolveParametricPackDims(
      width,
      height,
      qW,
      qH,
      options.sizeQuantization
    );
    const structuralInfo = computeParametricStructuralInfo(packW, packH, params, options);
    const structuralKey = structuralInfo?.key ?? null;
    const dimWForPhysics = structuralKey !== null ? packW : qW;
    const dimHForPhysics = structuralKey !== null ? packH : qH;

    const rimLensGeom = computeEffectiveRimLensing(
      dimWForPhysics,
      dimHForPhysics,
      params.rimInwardShift,
      params.rimLensingBlur,
      options.shape
    );
    const rimLensGeomLive =
      structuralKey !== null
        ? computeEffectiveRimLensing(
            width,
            height,
            params.rimInwardShift,
            params.rimLensingBlur,
            options.shape
          )
        : rimLensGeom;
    const rimLensingActive =
      rimActive &&
      params.rimLensingMix > 0.005 &&
      rimLensGeom.effectiveShift > 0.5;
    const wideLinNeeded =
      ambientActive ||
      (rimActive &&
        params.rimAmbientMix > 0.005 &&
        params.ambientScatterRadius > 0.5);

    const effectiveScale = computeMaxSafeRefractionScale(
      dimWForPhysics,
      dimHForPhysics,
      params.refractionStrength,
      params.chromaticDispersion,
      options.shape
    );
    const displacementActive =
      !options.disableDisplacement &&
      effectiveScale > 0.05 &&
      params.bevelWidth > 0.25;
    const isDispMode = options.refractionMode === 'displacement';
    const isGpuRefract =
      displacementActive && options.refractionMode === 'gpu';
    const isDispRefract =
      displacementActive && isDispMode;

    // Tight-bounds optimization for 'displacement' mode:
    // Both Branch A bevel Snell refraction and Branch B rim lensing displace strictly INWARD
    // into `[0, 0, ceilW, ceilH]`, while Skia's `feGaussianBlur(edgeMode="duplicate")` expands
    // its upstream backdrop readback automatically. Cropping `<filter>` and every primitive to
    // `(0, 0, ceilW, ceilH)` cuts Skia RenderTarget pixel area by 40%-82% with 0px optical loss.
    const padRefract = 0;
    const rawPadBlur =
      !isDispMode && params.blurRadius > 0.01
        ? Math.min(360, Math.ceil(params.blurRadius * 2.5))
        : 0;
    const padBlur = isGpuRefract ? Math.max(16, rawPadBlur) : rawPadBlur;
    const padAmbient = 0;
    const padLocalRim =
      !isDispMode && rimActive && params.rimSampleBlur > 0.05
        ? Math.min(360, Math.ceil(params.rimSampleBlur * 2.5))
        : 0;
    const padRim = isDispMode
      ? 0
      : Math.max(padLocalRim, rimLensingActive ? rimLensGeom.padRimLens : 0);
    const openLPanelPad =
      isDispMode && options.shape.kind === 'l-panel'
        ? Math.ceil(
            Math.max(
              params.bevelWidth,
              params.rimWidth + params.rimInnerHaloWidth * 2.6 + 6,
              options.shape.innerCornerRadius ?? 12
            )
          ) + 16
        : 0;
    const pad = isDispMode ? openLPanelPad : Math.max(padBlur, padAmbient, padRim, padRefract);

    // Precompute Branch B weights so we know whether rim lensing pack is needed
    let wIn = rimLensingActive ? clamp(params.rimLensingMix, 0, 1) : 0;
    let wWide = wideLinNeeded ? clamp(params.rimAmbientMix, 0, 1) : 0;
    const sumInWide = wIn + wWide;
    if (sumInWide > 1) {
      const inv = 1 / sumInWide;
      wIn *= inv;
      wWide *= inv;
    }
    const wLoc = Math.max(0, 1 - wIn - wWide);

    // Resolve size-invariant parametric tile packs upfront; falls back cleanly to static build
    // if any active feature is ineligible (e.g. hollow-rect or tiny <2*cap box).
    let parametricGpuPack: ParametricGpuRefractionPackResult | null = null;
    let parametricDispPack: ParametricMaskPackResult | null = null;
    let parametricRimLensPack: ParametricRimLensingPackResult | null = null;
    let parametricRimLensDispPack: ParametricMaskPackResult | null = null;
    let parametricRimMaskPack: ParametricMaskPackResult | null = null;
    let parametricSpecMaskPack: ParametricMaskPackResult | null = null;
    let parametricActive = structuralKey !== null;

    if (parametricActive && isGpuRefract) {
      parametricGpuPack = this.cache.getParametricGpuRefractionPack({
        width: packW,
        height: packH,
        guardPad: padBlur + 4,
        cornerRadius: params.cornerRadius,
        squircleExponent: params.squircleExponent,
        bevelWidth: params.bevelWidth,
        effectiveScale,
        chromaticDispersion: params.chromaticDispersion,
        shape: options.shape,
      });
      if (!parametricGpuPack) {
        parametricActive = false;
      }
    }
    if (parametricActive && isDispRefract) {
      parametricDispPack = this.cache.getParametricDisplacementPack({
        width: packW,
        height: packH,
        cornerRadius: params.cornerRadius,
        squircleExponent: params.squircleExponent,
        bevelWidth: params.bevelWidth,
        effectiveScale,
        chromaticDispersion: params.chromaticDispersion,
        shape: options.shape,
      });
      if (!parametricDispPack) {
        parametricActive = false;
      }
    }
    if (parametricActive && rimActive && wIn > 0.005) {
      if (isDispMode) {
        parametricRimLensDispPack = this.cache.getParametricRimLensingDispPack({
          width: packW,
          height: packH,
          cornerRadius: params.cornerRadius,
          squircleExponent: params.squircleExponent,
          rimInwardShift: params.rimInwardShift,
          rimLensingBlur: params.rimLensingBlur,
          rimWidth: params.rimWidth,
          rimInnerHaloWidth: params.rimInnerHaloWidth,
          shape: options.shape,
        });
        if (!parametricRimLensDispPack) {
          parametricActive = false;
        }
      } else {
        parametricRimLensPack = this.cache.getParametricRimLensingPack({
          width: packW,
          height: packH,
          cornerRadius: params.cornerRadius,
          squircleExponent: params.squircleExponent,
          rimInwardShift: params.rimInwardShift,
          rimLensingBlur: params.rimLensingBlur,
          shape: options.shape,
        });
        if (!parametricRimLensPack) {
          parametricActive = false;
        }
      }
    }
    if (parametricActive && rimActive) {
      parametricRimMaskPack = this.cache.getParametricRimMaskPack({
        width: packW,
        height: packH,
        cornerRadius: params.cornerRadius,
        squircleExponent: params.squircleExponent,
        rimWidth: params.rimWidth,
        rimInnerHaloWidth: params.rimInnerHaloWidth,
        rimDirectionalAngle: params.rimDirectionalAngle,
        rimDirectionalBias: params.rimDirectionalBias,
        shape: options.shape,
        dilateOuterEdge: options.applySquircleClip,
      });
      if (!parametricRimMaskPack) {
        parametricActive = false;
      }
    }
    if (parametricActive && specActive) {
      parametricSpecMaskPack = this.cache.getParametricSpecularMaskPack({
        width: packW,
        height: packH,
        cornerRadius: params.cornerRadius,
        squircleExponent: params.squircleExponent,
        rimWidth: params.rimWidth,
        rimDirectionalAngle: params.rimDirectionalAngle,
        rimDirectionalBias: params.rimDirectionalBias,
        shape: options.shape,
        dilateOuterEdge: options.applySquircleClip,
      });
      if (!parametricSpecMaskPack) {
        parametricActive = false;
      }
    }

    const { armX: initArmX, armY: initArmY } = resolveArmCoords(
      width,
      height,
      params.cornerRadius,
      params.squircleExponent,
      options.shape
    );

    const trackBox = (el: SVGElement): SVGElement => {
      if (parametricActive) {
        boxCropEls.push(el);
      }
      return el;
    };
    const trackPadded = (el: SVGElement, padPx: number): SVGElement => {
      if (parametricActive) {
        paddedCropEls.push({ el, pad: padPx });
      }
      return el;
    };

    const appendParametricRgbaDispTiles = (
      targetFilter: SVGElement,
      resultId: string,
      tiles: ReadonlyArray<ParametricMaskTileResult>,
      colorInterp?: string
    ): void => {
      const bgId = `${resultId}_bg`;
      targetFilter.appendChild(
        trackBox(
          createSvgElement(this.doc, 'feFlood', {
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            'flood-color': '#808000',
            'flood-opacity': '1',
            'color-interpolation-filters': colorInterp,
            result: tiles.length === 0 ? resultId : bgId,
          })
        )
      );
      if (tiles.length === 0) {
        return;
      }
      const tileIds: string[] = [];
      for (let i = 0; i < tiles.length; i++) {
        const t = tiles[i];
        const tileId = `${resultId}_t${i}`;
        const r = resolveSafeParametricImageRect(
          t.spec,
          width,
          height,
          initArmX,
          initArmY,
          0,
          pad
        );
        const imgEl = createSvgElement(this.doc, 'feImage', {
          href: t.url,
          x: fmt(r.x, 2),
          y: fmt(r.y, 2),
          width: fmt(r.width, 2),
          height: fmt(r.height, 2),
          preserveAspectRatio: 'none',
          'color-interpolation-filters': colorInterp,
          result: tileId,
        });
        rectImageBindings.push({
          el: imgEl,
          spec: t.spec,
          clipPad: 0,
          dynamic: isRectSpecDynamic(t.spec),
        });
        targetFilter.appendChild(imgEl);
        tileIds.push(tileId);
      }
      const mergeEl = trackBox(
        createSvgElement(this.doc, 'feMerge', {
          x: '0',
          y: '0',
          width: ceilWStr,
          height: ceilHStr,
          'color-interpolation-filters': colorInterp,
          result: resultId,
        })
      );
      mergeEl.appendChild(createSvgElement(this.doc, 'feMergeNode', { in: bgId }));
      for (let i = 0; i < tileIds.length; i++) {
        mergeEl.appendChild(createSvgElement(this.doc, 'feMergeNode', { in: tileIds[i] }));
      }
      targetFilter.appendChild(mergeEl);
    };

    const appendParametricMaskTiles = (
      targetFilter: SVGElement,
      resultId: string,
      tiles: ReadonlyArray<ParametricMaskTileResult>,
      colorInterp?: string
    ): void => {
      if (tiles.length === 0) {
        targetFilter.appendChild(
          trackBox(
            createSvgElement(this.doc, 'feFlood', {
              x: '0',
              y: '0',
              width: ceilWStr,
              height: ceilHStr,
              'flood-color': '#000000',
              'flood-opacity': '0',
              'color-interpolation-filters': colorInterp,
              result: resultId,
            })
          )
        );
        return;
      }
      if (tiles.length === 1) {
        const t = tiles[0];
        const r = resolveSafeParametricImageRect(
          t.spec,
          width,
          height,
          initArmX,
          initArmY,
          0,
          pad
        );
        const imgEl = createSvgElement(this.doc, 'feImage', {
          href: t.url,
          x: fmt(r.x, 2),
          y: fmt(r.y, 2),
          width: fmt(r.width, 2),
          height: fmt(r.height, 2),
          preserveAspectRatio: 'none',
          'color-interpolation-filters': colorInterp,
          result: resultId,
        });
        rectImageBindings.push({
          el: imgEl,
          spec: t.spec,
          clipPad: 0,
          dynamic: isRectSpecDynamic(t.spec),
        });
        targetFilter.appendChild(imgEl);
        return;
      }

      interface PlacedMaskTile {
        tileId: string;
        rect: { x: number; y: number; width: number; height: number };
        fixedBothAxes: boolean;
      }

      const placed: PlacedMaskTile[] = [];
      for (let i = 0; i < tiles.length; i++) {
        const t = tiles[i];
        const tileId = `${resultId}_t${i}`;
        const r = resolveSafeParametricImageRect(
          t.spec,
          width,
          height,
          initArmX,
          initArmY,
          0,
          pad
        );
        const imgEl = createSvgElement(this.doc, 'feImage', {
          href: t.url,
          x: fmt(r.x, 2),
          y: fmt(r.y, 2),
          width: fmt(r.width, 2),
          height: fmt(r.height, 2),
          preserveAspectRatio: 'none',
          'color-interpolation-filters': colorInterp,
          result: tileId,
        });
        rectImageBindings.push({
          el: imgEl,
          spec: t.spec,
          clipPad: 0,
          dynamic: isRectSpecDynamic(t.spec),
        });
        targetFilter.appendChild(imgEl);
        placed.push({
          tileId,
          rect: r,
          fixedBothAxes:
            t.spec.xAnchor === t.spec.x2Anchor && t.spec.yAnchor === t.spec.y2Anchor,
        });
      }

      // Bipartite 2-color disjoint tile merge:
      // Fixed corner/fillet tiles (Group A) never touch each other, and stretching edge
      // strips (Group B) never share a positive-length boundary edge with each other.
      // Merging each mutually-disjoint group in a single `feMerge` and joining Group A +
      // Group B via one exact additive `feComposite(arithmetic, k2=1, k3=1)` preserves
      // zero-seam partition-of-unity across every fractional DPR (1.0/1.25/1.5/2.0)
      // while cutting 8-tile mask compositing from 7 arithmetic passes to 2 feMerge + 1 arithmetic.
      const isGroupEdgeDisjoint = (group: ReadonlyArray<PlacedMaskTile>): boolean => {
        for (let i = 0; i < group.length; i++) {
          const a = group[i].rect;
          const ax1 = a.x + a.width;
          const ay1 = a.y + a.height;
          for (let j = i + 1; j < group.length; j++) {
            const b = group[j].rect;
            const bx1 = b.x + b.width;
            const by1 = b.y + b.height;
            const overlapX = Math.min(ax1, bx1) - Math.max(a.x, b.x);
            const overlapY = Math.min(ay1, by1) - Math.max(a.y, b.y);
            // Reject if tiles overlap in area or touch within 1px along a positive-length edge.
            // (Corner-to-corner 0-length diagonal vertices have overlapX <= 0 && overlapY <= 0.)
            if ((overlapX > 0 && overlapY > -1) || (overlapY > 0 && overlapX > -1)) {
              return false;
            }
          }
        }
        return true;
      };

      const groupA = placed.filter((p) => p.fixedBothAxes);
      const groupB = placed.filter((p) => !p.fixedBothAxes);
      if (
        groupA.length > 0 &&
        groupB.length > 0 &&
        (groupA.length >= 2 || groupB.length >= 2) &&
        isGroupEdgeDisjoint(groupA) &&
        isGroupEdgeDisjoint(groupB)
      ) {
        const mergeDisjointGroup = (
          group: ReadonlyArray<PlacedMaskTile>,
          groupId: string
        ): string => {
          if (group.length === 1) {
            return group[0].tileId;
          }
          const mergeEl = trackBox(
            createSvgElement(this.doc, 'feMerge', {
              x: '0',
              y: '0',
              width: ceilWStr,
              height: ceilHStr,
              'color-interpolation-filters': colorInterp,
              result: groupId,
            })
          );
          for (let i = 0; i < group.length; i++) {
            mergeEl.appendChild(
              createSvgElement(this.doc, 'feMergeNode', { in: group[i].tileId })
            );
          }
          targetFilter.appendChild(mergeEl);
          return groupId;
        };

        const refA = mergeDisjointGroup(groupA, `${resultId}_gA`);
        const refB = mergeDisjointGroup(groupB, `${resultId}_gB`);
        targetFilter.appendChild(
          trackBox(
            createSvgElement(this.doc, 'feComposite', {
              in: refA,
              in2: refB,
              x: '0',
              y: '0',
              width: ceilWStr,
              height: ceilHStr,
              operator: 'arithmetic',
              k1: '0',
              k2: '1',
              k3: '1',
              k4: '0',
              'color-interpolation-filters': colorInterp,
              result: resultId,
            })
          )
        );
        return;
      }

      let accRef = placed[0].tileId;
      for (let i = 1; i < placed.length; i++) {
        const isLast = i === placed.length - 1;
        const outId = isLast ? resultId : `${resultId}_m${i}`;
        targetFilter.appendChild(
          trackBox(
            createSvgElement(this.doc, 'feComposite', {
              in: accRef,
              in2: placed[i].tileId,
              x: '0',
              y: '0',
              width: ceilWStr,
              height: ceilHStr,
              operator: 'arithmetic',
              k1: '0',
              k2: '1',
              k3: '1',
              k4: '0',
              'color-interpolation-filters': colorInterp,
              result: outId,
            })
          )
        );
        accRef = outId;
      }
    };

    const appendMaskImageOrTiles = (
      targetFilter: SVGElement,
      resultId: string,
      singleUrl: string,
      tiles: ReadonlyArray<SdfMaskTileResult> | undefined,
      colorInterp?: string
    ): void => {
      if (!tiles || tiles.length === 0) {
        targetFilter.appendChild(
          createSvgElement(this.doc, 'feImage', {
            href: singleUrl,
            x: '0',
            y: '0',
            width: exactWStr,
            height: exactHStr,
            preserveAspectRatio: 'none',
            'color-interpolation-filters': colorInterp,
            result: resultId,
          })
        );
        return;
      }

      if (tiles.length === 1) {
        const t = tiles[0];
        const x0 = Math.round(t.x * maskScaleX * 100) / 100;
        const y0 = Math.round(t.y * maskScaleY * 100) / 100;
        const x1 = Math.round((t.x + t.width) * maskScaleX * 100) / 100;
        const y1 = Math.round((t.y + t.height) * maskScaleY * 100) / 100;
        targetFilter.appendChild(
          createSvgElement(this.doc, 'feImage', {
            href: t.url,
            x: fmt(x0, 2),
            y: fmt(y0, 2),
            width: fmt(Math.max(0.01, x1 - x0), 2),
            height: fmt(Math.max(0.01, y1 - y0), 2),
            preserveAspectRatio: 'none',
            'color-interpolation-filters': colorInterp,
            result: resultId,
          })
        );
        return;
      }

      let accRef = '';
      for (let i = 0; i < tiles.length; i++) {
        const t = tiles[i];
        const tileId = `${resultId}_t${i}`;
        const x0 = Math.round(t.x * maskScaleX * 100) / 100;
        const y0 = Math.round(t.y * maskScaleY * 100) / 100;
        const x1 = Math.round((t.x + t.width) * maskScaleX * 100) / 100;
        const y1 = Math.round((t.y + t.height) * maskScaleY * 100) / 100;
        targetFilter.appendChild(
          createSvgElement(this.doc, 'feImage', {
            href: t.url,
            x: fmt(x0, 2),
            y: fmt(y0, 2),
            width: fmt(Math.max(0.01, x1 - x0), 2),
            height: fmt(Math.max(0.01, y1 - y0), 2),
            preserveAspectRatio: 'none',
            'color-interpolation-filters': colorInterp,
            result: tileId,
          })
        );
        if (i === 0) {
          accRef = tileId;
        } else {
          const isLast = i === tiles.length - 1;
          const outId = isLast ? resultId : `${resultId}_m${i}`;
          // Premultiplied additive partition-of-unity merge for strictly disjoint tiles:
          // t*a + (1-t)*a === a at any fractional DPR (1.0 / 1.25 / 1.5 / 2.0) with zero seam.
          targetFilter.appendChild(
            createSvgElement(this.doc, 'feComposite', {
              in: accRef,
              in2: tileId,
              x: '0',
              y: '0',
              width: ceilWStr,
              height: ceilHStr,
              operator: 'arithmetic',
              k1: '0',
              k2: '1',
              k3: '1',
              k4: '0',
              'color-interpolation-filters': colorInterp,
              result: outId,
            })
          );
          accRef = outId;
        }
      }
    };

    const filterEl = trackPadded(
      createSvgElement(this.doc, 'filter', {
        id: filterId,
        filterUnits: 'userSpaceOnUse',
        primitiveUnits: 'userSpaceOnUse',
        x: String(-pad),
        y: String(-pad),
        width: String(ceilW + pad * 2),
        height: String(ceilH + pad * 2),
        'color-interpolation-filters': colorSpace,
      }),
      pad
    );

    let currentRef = 'SourceGraphic';
    let currentCroppedToBox = false;
    let usedSdfMaps = false;
    let allLookupsHit = true;
    let anyLookupDone = false;

    const recordLookup = (hit: boolean): void => {
      usedSdfMaps = true;
      anyLookupDone = true;
      if (!hit) {
        allLookupsHit = false;
      }
    };

    const appendParametricOctantMerge = (
      idPrefix: string,
      taps: ReadonlyArray<ParametricOctantTapResult>,
      shiftPx: number,
      shiftRatioForGpu: number | null,
      domainPad: number,
      mergeId: string
    ): string => {
      const minDomX = -domainPad;
      const minDomY = -domainPad;
      const maxDomX = ceilW + domainPad;
      const maxDomY = ceilH + domainPad;
      const activeResultIds: string[] = [];

      for (let i = 0; i < taps.length; i++) {
        const tap = taps[i];
        if (tap.maskTiles.length === 0) {
          continue;
        }
        const br = resolveParametricRect(tap.bboxSpec, width, height, initArmX, initArmY);
        const bx0 = clamp(Math.floor(br.x), minDomX, maxDomX);
        const by0 = clamp(Math.floor(br.y), minDomY, maxDomY);
        const bx1 = clamp(Math.ceil(br.x + br.width), minDomX, maxDomX);
        const by1 = clamp(Math.ceil(br.y + br.height), minDomY, maxDomY);
        const bw = Math.max(0, bx1 - bx0);
        const bh = Math.max(0, by1 - by0);
        const bxStr = String(bx0);
        const byStr = String(by0);
        const bwStr = String(bw);
        const bhStr = String(bh);

        const maskId = `${idPrefix}m_${i}`;
        const offId = `${idPrefix}o_${i}`;
        const tapId = `${idPrefix}t_${i}`;
        const bboxBoundEls: SVGElement[] = [];

        if (tap.maskTiles.length === 1) {
          const mt = tap.maskTiles[0];
          const mr = resolveSafeParametricImageRect(
            mt.spec,
            width,
            height,
            initArmX,
            initArmY,
            domainPad,
            pad
          );
          const imgEl = createSvgElement(this.doc, 'feImage', {
            href: mt.url,
            x: fmt(mr.x, 2),
            y: fmt(mr.y, 2),
            width: fmt(mr.width, 2),
            height: fmt(mr.height, 2),
            preserveAspectRatio: 'none',
            result: maskId,
          });
          rectImageBindings.push({
            el: imgEl,
            spec: mt.spec,
            clipPad: domainPad,
            dynamic: isRectSpecDynamic(mt.spec),
          });
          filterEl.appendChild(imgEl);
        } else {
          let accRef = '';
          for (let j = 0; j < tap.maskTiles.length; j++) {
            const mt = tap.maskTiles[j];
            const partId = `${maskId}_p${j}`;
            const mr = resolveSafeParametricImageRect(
              mt.spec,
              width,
              height,
              initArmX,
              initArmY,
              domainPad,
              pad
            );
            const imgEl = createSvgElement(this.doc, 'feImage', {
              href: mt.url,
              x: fmt(mr.x, 2),
              y: fmt(mr.y, 2),
              width: fmt(mr.width, 2),
              height: fmt(mr.height, 2),
              preserveAspectRatio: 'none',
              result: partId,
            });
            rectImageBindings.push({
              el: imgEl,
              spec: mt.spec,
              clipPad: domainPad,
              dynamic: isRectSpecDynamic(mt.spec),
            });
            filterEl.appendChild(imgEl);
            if (j === 0) {
              accRef = partId;
            } else {
              const outId = j === tap.maskTiles.length - 1 ? maskId : `${maskId}_c${j}`;
              const compEl = createSvgElement(this.doc, 'feComposite', {
                in: accRef,
                in2: partId,
                x: bxStr,
                y: byStr,
                width: bwStr,
                height: bhStr,
                operator: 'arithmetic',
                k1: '0',
                k2: '1',
                k3: '1',
                k4: '0',
                result: outId,
              });
              filterEl.appendChild(compEl);
              bboxBoundEls.push(compEl);
              accRef = outId;
            }
          }
        }

        const offEl = createSvgElement(this.doc, 'feOffset', {
          in: 'SourceGraphic',
          x: bxStr,
          y: byStr,
          width: bwStr,
          height: bhStr,
          dx: fmt(tap.dirX * shiftPx, 3),
          dy: fmt(tap.dirY * shiftPx, 3),
          result: offId,
        });
        filterEl.appendChild(offEl);
        bboxBoundEls.push(offEl);

        if (shiftRatioForGpu !== null) {
          gpuOffsetBindings.push({
            el: offEl,
            dirX: tap.dirX,
            dirY: tap.dirY,
            shiftRatio: shiftRatioForGpu,
          });
        } else {
          rimLensOffsetBindings.push({
            el: offEl,
            dirX: tap.dirX,
            dirY: tap.dirY,
          });
        }

        const inCompEl = createSvgElement(this.doc, 'feComposite', {
          in: offId,
          in2: maskId,
          x: bxStr,
          y: byStr,
          width: bwStr,
          height: bhStr,
          operator: 'in',
          result: tapId,
        });
        filterEl.appendChild(inCompEl);
        bboxBoundEls.push(inCompEl);

        clampedBboxBindings.push({
          els: bboxBoundEls,
          spec: tap.bboxSpec,
          pad: domainPad,
          dynamic: isRectSpecDynamic(tap.bboxSpec),
        });
        activeResultIds.push(tapId);
      }

      if (activeResultIds.length === 0) {
        return 'SourceGraphic';
      }

      const mergeEl = trackPadded(
        createSvgElement(this.doc, 'feMerge', {
          x: String(minDomX),
          y: String(minDomY),
          width: String(ceilW + domainPad * 2),
          height: String(ceilH + domainPad * 2),
          result: mergeId,
        }),
        domainPad
      );
      mergeEl.appendChild(createSvgElement(this.doc, 'feMergeNode', { in: 'SourceGraphic' }));
      for (let i = 0; i < activeResultIds.length; i++) {
        mergeEl.appendChild(createSvgElement(this.doc, 'feMergeNode', { in: activeResultIds[i] }));
      }
      filterEl.appendChild(mergeEl);
      return mergeId;
    };

    // -------------------------------------------------------------------------
    // BRANCH A: Creamy Vibrancy Interior (with exact per-primitive subregion crops)
    // -------------------------------------------------------------------------

    // A1. Isolated-Shell Tight-BBox 8-Octant Leaf `<feMerge>` GPU Refraction
    //     ('gpu' mode: EVERY `<feOffset>` reads leaf `'SourceGraphic'` directly — 0 intermediate
    //     or post-blur `feOffset`s, 0 `feColorMatrix` wrappers, ~88% less pixel area per tap,
    //     isolated blur per shell so Shell 2 outer shift never smears into mid-bevel!)
    //     OR Standard Primary Creamy Blur ('displacement' / no-refraction mode).
    let chromaticDispersionActive = false;
    let initialGpuMaxShift = 0;

    if (isGpuRefract) {
      chromaticDispersionActive = params.chromaticDispersion > 0.05;

      // Interior unrefracted blur baseline (output cropped to card box; Skia reads kMirror surround)
      let intBlurRef = 'SourceGraphic';
      if (params.blurRadius > 0.01) {
        filterEl.appendChild(
          trackBox(
            createSvgElement(this.doc, 'feGaussianBlur', {
              in: 'SourceGraphic',
              x: '0',
              y: '0',
              width: ceilWStr,
              height: ceilHStr,
              stdDeviation: fmt(params.blurRadius, 3),
              edgeMode: 'duplicate',
              result: 'a_blur_int',
            })
          )
        );
        intBlurRef = 'a_blur_int';
      }

      currentRef = intBlurRef;

      if (parametricActive && parametricGpuPack) {
        recordLookup(parametricGpuPack.cacheHit);
        const liveEffScale = computeMaxSafeRefractionScale(
          width,
          height,
          params.refractionStrength,
          params.chromaticDispersion,
          options.shape
        );
        const rawBaseShift =
          Math.max(0, liveEffScale * 0.5) +
          Math.max(0, params.chromaticDispersion) * 0.75;
        const oeLocal = resolveOpenEdges(options.shape);
        const isClosedRectLocal = options.shape.kind === 'rect' && !oeLocal.any;
        initialGpuMaxShift = isClosedRectLocal
          ? Math.min(Math.min(width, height) * 0.47, rawBaseShift * 1.24)
          : rawBaseShift * 1.24;

        for (let sIdx = 0; sIdx < parametricGpuPack.shells.length; sIdx++) {
          const shell = parametricGpuPack.shells[sIdx];
          const shellNum = sIdx + 1;
          if (shell.taps.length === 0) {
            continue;
          }
          const mergedRef = appendParametricOctantMerge(
            `g_s${shellNum}_`,
            shell.taps,
            shell.shiftRatio * initialGpuMaxShift,
            shell.shiftRatio,
            padBlur,
            `gmrg_s${shellNum}`
          );
          if (mergedRef === 'SourceGraphic') {
            continue;
          }
          let blurredRef = mergedRef;
          if (params.blurRadius > 0.01) {
            const blurId = `gbl_s${shellNum}`;
            filterEl.appendChild(
              trackBox(
                createSvgElement(this.doc, 'feGaussianBlur', {
                  in: mergedRef,
                  x: '0',
                  y: '0',
                  width: ceilWStr,
                  height: ceilHStr,
                  stdDeviation: fmt(params.blurRadius, 3),
                  edgeMode: 'duplicate',
                  result: blurId,
                })
              )
            );
            blurredRef = blurId;
          }
          const postMaskId = `gpm_${shellNum}`;
          const maskedId = `g_s${shellNum}_masked`;
          const afterId = `g_after_s${shellNum}`;
          appendParametricMaskTiles(filterEl, postMaskId, shell.postMaskTiles);
          filterEl.appendChild(
            trackBox(
              createSvgElement(this.doc, 'feComposite', {
                in: blurredRef,
                in2: postMaskId,
                x: '0',
                y: '0',
                width: ceilWStr,
                height: ceilHStr,
                operator: 'in',
                result: maskedId,
              })
            )
          );
          filterEl.appendChild(
            trackBox(
              createSvgElement(this.doc, 'feComposite', {
                in: maskedId,
                in2: currentRef,
                x: '0',
                y: '0',
                width: ceilWStr,
                height: ceilHStr,
                operator: 'over',
                result: afterId,
              })
            )
          );
          currentRef = afterId;
          currentCroppedToBox = true;
        }
      } else {
        const requestedGuardPad = padBlur + 4;
        const gpuLookup = this.cache.getGpuRefractionMaps({
          width: qW,
          height: qH,
          guardPad: requestedGuardPad,
          cornerRadius: params.cornerRadius,
          squircleExponent: params.squircleExponent,
          bevelWidth: params.bevelWidth,
          effectiveScale,
          chromaticDispersion: params.chromaticDispersion,
          shape: options.shape,
        });
        recordLookup(gpuLookup.cacheHit);

        const scaleToExactX = width / Math.max(1, qW);
        const scaleToExactY = height / Math.max(1, qH);
        const minDomX = -padBlur;
        const minDomY = -padBlur;
        const maxDomX = ceilW + padBlur;
        const maxDomY = ceilH + padBlur;
        const pX = String(minDomX);
        const pY = String(minDomY);
        const pW = String(ceilW + padBlur * 2);
        const pH = String(ceilH + padBlur * 2);

        const appendOctantShellMerge = (
          shellIdx: number,
          taps: ReadonlyArray<GpuOctantTapResult>
        ): string => {
          const activeResultIds: string[] = [];
          for (let i = 0; i < taps.length; i++) {
            const tap = taps[i];
            const fx = tap.qx * scaleToExactX;
            const fy = tap.qy * scaleToExactY;
            const fw = tap.qw * scaleToExactX;
            const fh = tap.qh * scaleToExactY;

            const bx0 = Math.max(minDomX, Math.floor(fx));
            const by0 = Math.max(minDomY, Math.floor(fy));
            const bx1 = Math.min(maxDomX, Math.ceil(fx + fw));
            const by1 = Math.min(maxDomY, Math.ceil(fy + fh));
            const bw = bx1 - bx0;
            const bh = by1 - by0;
            if (bw <= 0 || bh <= 0) {
              continue;
            }

            const maskId = `gm_s${shellIdx}_${i}`;
            const offId = `go_s${shellIdx}_${i}`;
            const tapId = `gt_s${shellIdx}_${i}`;
            const bxStr = String(bx0);
            const byStr = String(by0);
            const bwStr = String(bw);
            const bhStr = String(bh);

            filterEl.appendChild(
              createSvgElement(this.doc, 'feImage', {
                href: tap.url,
                x: fmt(fx, 2),
                y: fmt(fy, 2),
                width: fmt(fw, 2),
                height: fmt(fh, 2),
                preserveAspectRatio: 'none',
                result: maskId,
              })
            );
            filterEl.appendChild(
              createSvgElement(this.doc, 'feOffset', {
                in: 'SourceGraphic',
                x: bxStr,
                y: byStr,
                width: bwStr,
                height: bhStr,
                dx: fmt(tap.dx, 3),
                dy: fmt(tap.dy, 3),
                result: offId,
              })
            );
            filterEl.appendChild(
              createSvgElement(this.doc, 'feComposite', {
                in: offId,
                in2: maskId,
                x: bxStr,
                y: byStr,
                width: bwStr,
                height: bhStr,
                operator: 'in',
                result: tapId,
              })
            );
            activeResultIds.push(tapId);
          }

          if (activeResultIds.length === 0) {
            return 'SourceGraphic';
          }

          const mergeId = `gmrg_s${shellIdx}`;
          const mergeEl = createSvgElement(this.doc, 'feMerge', {
            x: pX,
            y: pY,
            width: pW,
            height: pH,
            result: mergeId,
          });
          mergeEl.appendChild(
            createSvgElement(this.doc, 'feMergeNode', {
              in: 'SourceGraphic',
            })
          );
          for (let i = 0; i < activeResultIds.length; i++) {
            mergeEl.appendChild(
              createSvgElement(this.doc, 'feMergeNode', {
                in: activeResultIds[i],
              })
            );
          }
          filterEl.appendChild(mergeEl);
          return mergeId;
        };

        for (let sIdx = 0; sIdx < gpuLookup.shells.length; sIdx++) {
          const shell = gpuLookup.shells[sIdx];
          const shellNum = sIdx + 1;
          if (shell.taps.length === 0) {
            continue;
          }
          const mergedRef = appendOctantShellMerge(shellNum, shell.taps);
          if (mergedRef === 'SourceGraphic') {
            continue;
          }
          let blurredRef = mergedRef;
          if (params.blurRadius > 0.01) {
            const blurId = `gbl_s${shellNum}`;
            filterEl.appendChild(
              createSvgElement(this.doc, 'feGaussianBlur', {
                in: mergedRef,
                x: '0',
                y: '0',
                width: ceilWStr,
                height: ceilHStr,
                stdDeviation: fmt(params.blurRadius, 3),
                edgeMode: 'duplicate',
                result: blurId,
              })
            );
            blurredRef = blurId;
          }
          const postMaskId = `gpm_${shellNum}`;
          const maskedId = `g_s${shellNum}_masked`;
          const afterId = `g_after_s${shellNum}`;
          appendMaskImageOrTiles(
            filterEl,
            postMaskId,
            shell.postMaskUrl,
            shell.postMaskTiles
          );
          filterEl.appendChild(
            createSvgElement(this.doc, 'feComposite', {
              in: blurredRef,
              in2: postMaskId,
              x: '0',
              y: '0',
              width: ceilWStr,
              height: ceilHStr,
              operator: 'in',
              result: maskedId,
            })
          );
          filterEl.appendChild(
            createSvgElement(this.doc, 'feComposite', {
              in: maskedId,
              in2: currentRef,
              x: '0',
              y: '0',
              width: ceilWStr,
              height: ceilHStr,
              operator: 'over',
              result: afterId,
            })
          );
          currentRef = afterId;
          currentCroppedToBox = true;
        }
      }
    } else if (params.blurRadius > 0.01) {
      filterEl.appendChild(
        trackPadded(
          createSvgElement(this.doc, 'feGaussianBlur', {
            in: currentRef,
            x: String(-padBlur),
            y: String(-padBlur),
            width: String(ceilW + padBlur * 2),
            height: String(ceilH + padBlur * 2),
            stdDeviation: fmt(params.blurRadius, 3),
            edgeMode: 'duplicate',
            result: 'a_blur',
          }),
          padBlur
        )
      );
      currentRef = 'a_blur';
    }

    // A2. Tight-Bounds Continuous 360-deg Snell & RGB-Dispersive `feDisplacementMap` ('displacement' mode)
    //     Runs strictly inside `(0, 0, ceilW, ceilH)` with 1 shared `a_blur` pass (0 extra blurs, 0 octant cascades).
    if (isDispRefract) {
      const liveEffScale = computeMaxSafeRefractionScale(
        width,
        height,
        params.refractionStrength,
        params.chromaticDispersion,
        options.shape
      );
      if (parametricActive && parametricDispPack) {
        recordLookup(parametricDispPack.cacheHit);
        appendParametricRgbaDispTiles(
          filterEl,
          'sdf_disp_map',
          parametricDispPack.tiles,
          srgbChildSpace
        );
      } else {
        const dispLookup = this.cache.getDisplacementMap({
          width: qW,
          height: qH,
          cornerRadius: params.cornerRadius,
          squircleExponent: params.squircleExponent,
          bevelWidth: params.bevelWidth,
          effectiveScale: liveEffScale,
          chromaticDispersion: params.chromaticDispersion,
          shape: options.shape,
        });
        recordLookup(dispLookup.cacheHit);

        filterEl.appendChild(
          createSvgElement(this.doc, 'feImage', {
            href: dispLookup.url,
            x: '0',
            y: '0',
            width: exactWStr,
            height: exactHStr,
            preserveAspectRatio: 'none',
            'color-interpolation-filters': srgbChildSpace,
            result: 'sdf_disp_map',
          })
        );
      }

      const rawDispResult = 'a_refract_raw';
      if (params.chromaticDispersion > 0.05) {
        chromaticDispersionActive = true;
        const sG = liveEffScale;
        const delta = params.chromaticDispersion * 1.5;
        const sR = Math.max(0, sG + delta);
        const sB = Math.max(0, sG - delta);

        const dispR = trackBox(
          createSvgElement(this.doc, 'feDisplacementMap', {
            in: currentRef,
            in2: 'sdf_disp_map',
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            scale: fmt(sR, 3),
            xChannelSelector: 'R',
            yChannelSelector: 'G',
            'color-interpolation-filters': srgbChildSpace,
            result: 'a_disp_r_raw',
          })
        );
        const dispG = trackBox(
          createSvgElement(this.doc, 'feDisplacementMap', {
            in: currentRef,
            in2: 'sdf_disp_map',
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            scale: fmt(sG, 3),
            xChannelSelector: 'R',
            yChannelSelector: 'G',
            'color-interpolation-filters': srgbChildSpace,
            result: 'a_disp_g_raw',
          })
        );
        const dispB = trackBox(
          createSvgElement(this.doc, 'feDisplacementMap', {
            in: currentRef,
            in2: 'sdf_disp_map',
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            scale: fmt(sB, 3),
            xChannelSelector: 'R',
            yChannelSelector: 'G',
            'color-interpolation-filters': srgbChildSpace,
            result: 'a_disp_b_raw',
          })
        );
        dispScaleBindings.push(
          { el: dispR, delta },
          { el: dispG, delta: 0 },
          { el: dispB, delta: -delta }
        );
        filterEl.appendChild(dispR);
        filterEl.appendChild(dispG);
        filterEl.appendChild(dispB);

        filterEl.appendChild(
          trackBox(
            createSvgElement(this.doc, 'feColorMatrix', {
              in: 'a_disp_r_raw',
              x: '0',
              y: '0',
              width: ceilWStr,
              height: ceilHStr,
              type: 'matrix',
              values: '1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0',
              'color-interpolation-filters': srgbChildSpace,
              result: 'a_chan_r',
            })
          )
        );
        filterEl.appendChild(
          trackBox(
            createSvgElement(this.doc, 'feColorMatrix', {
              in: 'a_disp_g_raw',
              x: '0',
              y: '0',
              width: ceilWStr,
              height: ceilHStr,
              type: 'matrix',
              values: '0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0',
              'color-interpolation-filters': srgbChildSpace,
              result: 'a_chan_g',
            })
          )
        );
        filterEl.appendChild(
          trackBox(
            createSvgElement(this.doc, 'feColorMatrix', {
              in: 'a_disp_b_raw',
              x: '0',
              y: '0',
              width: ceilWStr,
              height: ceilHStr,
              type: 'matrix',
              values: '0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0',
              'color-interpolation-filters': srgbChildSpace,
              result: 'a_chan_b',
            })
          )
        );

        filterEl.appendChild(
          trackBox(
            createSvgElement(this.doc, 'feComposite', {
              in: 'a_chan_r',
              in2: 'a_chan_g',
              x: '0',
              y: '0',
              width: ceilWStr,
              height: ceilHStr,
              operator: 'arithmetic',
              k1: '0',
              k2: '1',
              k3: '1',
              k4: '0',
              'color-interpolation-filters': srgbChildSpace,
              result: 'a_chan_rg',
            })
          )
        );
        filterEl.appendChild(
          trackBox(
            createSvgElement(this.doc, 'feComposite', {
              in: 'a_chan_rg',
              in2: 'a_chan_b',
              x: '0',
              y: '0',
              width: ceilWStr,
              height: ceilHStr,
              operator: 'arithmetic',
              k1: '0',
              k2: '1',
              k3: '1',
              k4: '0',
              'color-interpolation-filters': srgbChildSpace,
              result: 'a_refract_raw',
            })
          )
        );
      } else {
        const dispSingle = trackBox(
          createSvgElement(this.doc, 'feDisplacementMap', {
            in: currentRef,
            in2: 'sdf_disp_map',
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            scale: fmt(liveEffScale, 3),
            xChannelSelector: 'R',
            yChannelSelector: 'G',
            'color-interpolation-filters': srgbChildSpace,
            result: rawDispResult,
          })
        );
        dispScaleBindings.push({ el: dispSingle, delta: 0 });
        filterEl.appendChild(dispSingle);
      }

      filterEl.appendChild(
        trackBox(
          createSvgElement(this.doc, 'feColorMatrix', {
            in: 'sdf_disp_map',
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            type: 'matrix',
            values: '0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 1 0 0',
            'color-interpolation-filters': srgbChildSpace,
            result: 'a_bevel_mask',
          })
        )
      );
      filterEl.appendChild(
        trackBox(
          createSvgElement(this.doc, 'feComposite', {
            in: rawDispResult,
            in2: 'a_bevel_mask',
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            operator: 'in',
            'color-interpolation-filters': srgbChildSpace,
            result: 'a_bevel_only',
          })
        )
      );
      filterEl.appendChild(
        trackBox(
          createSvgElement(this.doc, 'feComposite', {
            in: 'a_bevel_only',
            in2: currentRef,
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            operator: 'over',
            result: 'a_refract',
          })
        )
      );
      currentRef = 'a_refract';
      currentCroppedToBox = true;
    }

    // A2.5. Shared LinearRGB Wide Irradiance Field (`a_wide_lin`, reused by Branch A & Branch B!)
    //       Geometry-bounded sigma avoids allocating 588x588 Skia buffers for tiny 28px pills
    //       while keeping >= 165px surfaces at the exact locked 140px ambient scatter radius.
    let lastWideBlur = 0;
    if (wideLinNeeded) {
      const effectiveWideBlur = Math.min(
        params.ambientScatterRadius,
        Math.max(24, Math.max(width, height) * 0.85)
      );
      lastWideBlur = effectiveWideBlur;
      wideBlurEl = trackBox(
        createSvgElement(this.doc, 'feGaussianBlur', {
          in: 'SourceGraphic',
          x: '0',
          y: '0',
          width: ceilWStr,
          height: ceilHStr,
          stdDeviation: fmt(effectiveWideBlur, 3),
          edgeMode: 'duplicate',
          'color-interpolation-filters': 'linearRGB',
          result: 'a_wide_lin',
        })
      );
      filterEl.appendChild(wideBlurEl);
    }

    // A2.8. Pre-Saturation Nonlinear Shadow Frost Lift LUT: x + preLift * (1 - x)^frostGamma
    //       Running the nonlinear dark-floor component BEFORE saturation keeps neutral deep
    //       shadows velvety while preserving pure chroma (zero milky blue wash on vivid greens/reds!).
    const preFrostLift = clamp(params.frostLift * 0.44, 0, 0.25);
    if (preFrostLift > 0.001) {
      const frostLut = buildFrostLiftTableValues(preFrostLift, params.frostGamma);
      const frostTransfer = trackBox(
        createSvgElement(this.doc, 'feComponentTransfer', {
          in: currentRef,
          x: '0',
          y: '0',
          width: ceilWStr,
          height: ceilHStr,
          'color-interpolation-filters': srgbChildSpace,
          result: 'a_frost_pre',
        })
      );
      frostTransfer.appendChild(
        createSvgElement(this.doc, 'feFuncR', {
          type: 'table',
          tableValues: frostLut,
        })
      );
      frostTransfer.appendChild(
        createSvgElement(this.doc, 'feFuncG', {
          type: 'table',
          tableValues: frostLut,
        })
      );
      frostTransfer.appendChild(
        createSvgElement(this.doc, 'feFuncB', {
          type: 'table',
          tableValues: frostLut,
        })
      );
      frostTransfer.appendChild(
        createSvgElement(this.doc, 'feFuncA', { type: 'identity' })
      );
      filterEl.appendChild(frostTransfer);
      currentRef = 'a_frost_pre';
      currentCroppedToBox = true;
    }

    // A3/A4. Soft Glass Soft-Floored Multiplicative Wide-Irradiance Transmittance
    //        Uses W_eff = (1 - wDepth) + wDepth * W_lin (wDepth = 0.77) so bright/midtone
    //        glass stays luminous even under Chromium backdrop-filter kMirror or dark UI surrounds.
    //        Zero-offset highlight packing (0.68 * sat(x)) preserves super-unit saturated highs up to
    //        1.47x while clamping unphysical negative RGB chroma cleanly to 0 (zero blue crush).
    const m = ambientActive ? clamp(params.ambientScatterMix, 0, 0.92) : 0;
    const wDepth = 0.77;
    const mMul = m * wDepth;
    const T = 0.7677 * params.brightness * params.contrast;
    const c0 =
      params.frostLift * 0.52 * params.brightness + 0.125 * (1 - params.contrast);

    if (ambientActive) {
      const packScale = 0.68;
      const packedMatrix = buildScaledSaturateOffsetMatrixValues(
        params.saturation,
        packScale,
        0
      );
      filterEl.appendChild(
        trackBox(
          createSvgElement(this.doc, 'feColorMatrix', {
            in: currentRef,
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            type: 'matrix',
            values: packedMatrix,
            'color-interpolation-filters': srgbChildSpace,
            result: 'a_packed',
          })
        )
      );

      const cPW = T * mMul;
      const cP = T * (1 - mMul);
      const cW = 0.165 * m * params.brightness;
      const k1 = cPW / packScale;
      const k2 = cP / packScale;
      const k3 = cW;
      const k4 = c0;

      filterEl.appendChild(
        trackBox(
          createSvgElement(this.doc, 'feComposite', {
            in: 'a_packed',
            in2: 'a_wide_lin',
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            operator: 'arithmetic',
            k1: fmt(k1, 4),
            k2: fmt(k2, 4),
            k3: fmt(k3, 4),
            k4: fmt(k4, 4),
            'color-interpolation-filters': srgbChildSpace,
            result: 'a_transmittance',
          })
        )
      );
      currentRef = 'a_transmittance';
      currentCroppedToBox = true;

      if (k1 + k2 + k3 + k4 < 0.999) {
        filterEl.appendChild(
          trackBox(
            createSvgElement(this.doc, 'feColorMatrix', {
              in: currentRef,
              x: '0',
              y: '0',
              width: ceilWStr,
              height: ceilHStr,
              type: 'matrix',
              values: '1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 0 1',
              'color-interpolation-filters': srgbChildSpace,
              result: 'a_transmittance_opaque',
            })
          )
        );
        currentRef = 'a_transmittance_opaque';
      }
    } else {
      const directMatrix = buildScaledSaturateOffsetMatrixValues(
        params.saturation,
        T,
        c0
      );
      filterEl.appendChild(
        trackBox(
          createSvgElement(this.doc, 'feColorMatrix', {
            in: currentRef,
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            type: 'matrix',
            values: directMatrix,
            'color-interpolation-filters': srgbChildSpace,
            result: 'a_direct_tonal',
          })
        )
      );
      currentRef = 'a_direct_tonal';
      currentCroppedToBox = true;
    }

    // A5. Soft Highlight Bloom cropped strictly to (0, 0, ceilW, ceilH).
    //     When `bloomRadius <= 0.5`, runs as a 0-blur single-node `feComponentTransfer` LUT on the
    //     already-frosted (`blurRadius` + `ambientScatterRadius`) field (0 extra blur passes -> 180+ FPS).
    //     When `bloomRadius > 0.5`, runs the explicit spatial `feGaussianBlur` bloom branch.
    if (bloomActive) {
      if (params.bloomRadius <= 0.5) {
        const directBloomLut = buildSoftBloomLutTableValues(
          params.bloomStrength,
          params.bloomThreshold,
          params.linearLight
        );
        const directBloom = trackBox(
          createSvgElement(this.doc, 'feComponentTransfer', {
            in: currentRef,
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            result: 'a_bloom',
          })
        );
        directBloom.appendChild(
          createSvgElement(this.doc, 'feFuncR', {
            type: 'table',
            tableValues: directBloomLut,
          })
        );
        directBloom.appendChild(
          createSvgElement(this.doc, 'feFuncG', {
            type: 'table',
            tableValues: directBloomLut,
          })
        );
        directBloom.appendChild(
          createSvgElement(this.doc, 'feFuncB', {
            type: 'table',
            tableValues: directBloomLut,
          })
        );
        directBloom.appendChild(
          createSvgElement(this.doc, 'feFuncA', { type: 'identity' })
        );
        filterEl.appendChild(directBloom);
        currentRef = 'a_bloom';
        currentCroppedToBox = true;
      } else {
        const bloomLut = buildBloomThresholdTableValues(
          params.bloomThreshold,
          params.linearLight
        );
        const hiExtract = trackBox(
          createSvgElement(this.doc, 'feComponentTransfer', {
            in: currentRef,
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            result: 'a_bloom_hi',
          })
        );
        hiExtract.appendChild(
          createSvgElement(this.doc, 'feFuncR', {
            type: 'table',
            tableValues: bloomLut,
          })
        );
        hiExtract.appendChild(
          createSvgElement(this.doc, 'feFuncG', {
            type: 'table',
            tableValues: bloomLut,
          })
        );
        hiExtract.appendChild(
          createSvgElement(this.doc, 'feFuncB', {
            type: 'table',
            tableValues: bloomLut,
          })
        );
        hiExtract.appendChild(
          createSvgElement(this.doc, 'feFuncA', { type: 'identity' })
        );
        filterEl.appendChild(hiExtract);

        filterEl.appendChild(
          trackBox(
            createSvgElement(this.doc, 'feGaussianBlur', {
              in: 'a_bloom_hi',
              x: '0',
              y: '0',
              width: ceilWStr,
              height: ceilHStr,
              stdDeviation: fmt(params.bloomRadius, 3),
              edgeMode: 'duplicate',
              result: 'a_bloom_blur',
            })
          )
        );

        filterEl.appendChild(
          trackBox(
            createSvgElement(this.doc, 'feComposite', {
              in: currentRef,
              in2: 'a_bloom_blur',
              x: '0',
              y: '0',
              width: ceilWStr,
              height: ceilHStr,
              operator: 'arithmetic',
              k1: fmt(-0.35 * params.bloomStrength, 4),
              k2: '1',
              k3: fmt(params.bloomStrength, 4),
              k4: '0',
              result: 'a_bloom',
            })
          )
        );
        currentRef = 'a_bloom';
        currentCroppedToBox = true;
      }
    }

    // A6. Subtle Interior Tint (perceptual sRGB source-over)
    if (params.tintOpacity > 0.001) {
      filterEl.appendChild(
        trackBox(
          createSvgElement(this.doc, 'feFlood', {
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            'flood-color': params.tintColor,
            'flood-opacity': fmt(clamp(params.tintOpacity, 0, 1), 4),
            'color-interpolation-filters': srgbChildSpace,
            result: 'a_tint_flood',
          })
        )
      );
      filterEl.appendChild(
        trackBox(
          createSvgElement(this.doc, 'feComposite', {
            in: 'a_tint_flood',
            in2: currentRef,
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            operator: 'over',
            'color-interpolation-filters': srgbChildSpace,
            result: 'a_tinted',
          })
        )
      );
      currentRef = 'a_tinted';
      currentCroppedToBox = true;
    }

    // -------------------------------------------------------------------------
    // BRANCH B: Background-Adaptive Grazing-Angle Caustic Lensed Luminous Rim
    // -------------------------------------------------------------------------
    if (rimActive) {
      // B1. Localized lightly-blurred live backdrop sample cropped to (-padLocalRim..+padLocalRim)
      let localRimRef = 'SourceGraphic';
      if (params.rimSampleBlur > 0.05 && (wLoc > 0.002 || wIn > 0.005)) {
        filterEl.appendChild(
          trackPadded(
            createSvgElement(this.doc, 'feGaussianBlur', {
              in: 'SourceGraphic',
              x: String(-padLocalRim),
              y: String(-padLocalRim),
              width: String(ceilW + padLocalRim * 2),
              height: String(ceilH + padLocalRim * 2),
              stdDeviation: fmt(params.rimSampleBlur, 3),
              edgeMode: 'duplicate',
              'color-interpolation-filters': srgbChildSpace,
              result: 'b_rim_blur',
            }),
            padLocalRim
          )
        );
        localRimRef = 'b_rim_blur';
      }

      // B1.5. Grazing-Angle Inward Lensing + One-Way Caustic `feBlend(lighten)`
      //       - 'displacement' mode (default): tight-bounds 360-deg continuous `feDisplacementMap`
      //         on `b_rim_lens_blur` (2 primitives, 0 octants, 180 FPS x3 giant panels).
      //       - 'gpu' mode (legacy opt-in): leaf-octant `feOffset` -> `feMerge` -> `feGaussianBlur`.
      let causticRef: string | null = null;
      if (wIn > 0.005) {
        if (isDispMode) {
          const lensBlurNode = trackBox(
            createSvgElement(this.doc, 'feGaussianBlur', {
              in: 'SourceGraphic',
              x: '0',
              y: '0',
              width: ceilWStr,
              height: ceilHStr,
              stdDeviation: fmt(
                parametricActive ? rimLensGeomLive.effectiveLensBlur : rimLensGeom.effectiveLensBlur,
                3
              ),
              edgeMode: 'duplicate',
              'color-interpolation-filters': srgbChildSpace,
              result: 'b_rim_lens_blur',
            })
          );
          rimLensBlurEl = lensBlurNode;
          filterEl.appendChild(lensBlurNode);

          if (parametricActive && parametricRimLensDispPack) {
            recordLookup(parametricRimLensDispPack.cacheHit);
            appendParametricRgbaDispTiles(
              filterEl,
              'b_rim_lens_disp',
              parametricRimLensDispPack.tiles,
              srgbChildSpace
            );
          } else {
            const rlDispLookup = this.cache.getRimLensingDisplacementMap({
              width: qW,
              height: qH,
              cornerRadius: params.cornerRadius,
              squircleExponent: params.squircleExponent,
              rimInwardShift: params.rimInwardShift,
              rimLensingBlur: params.rimLensingBlur,
              rimWidth: params.rimWidth,
              rimInnerHaloWidth: params.rimInnerHaloWidth,
              shape: options.shape,
            });
            recordLookup(rlDispLookup.cacheHit);
            filterEl.appendChild(
              createSvgElement(this.doc, 'feImage', {
                href: rlDispLookup.url,
                x: '0',
                y: '0',
                width: exactWStr,
                height: exactHStr,
                preserveAspectRatio: 'none',
                'color-interpolation-filters': srgbChildSpace,
                result: 'b_rim_lens_disp',
              })
            );
          }

          const liveLensShift = parametricActive
            ? rimLensGeomLive.effectiveShift
            : rimLensGeom.effectiveShift;
          rimLensDispEl = trackBox(
            createSvgElement(this.doc, 'feDisplacementMap', {
              in: 'b_rim_lens_blur',
              in2: 'b_rim_lens_disp',
              x: '0',
              y: '0',
              width: ceilWStr,
              height: ceilHStr,
              scale: fmt(liveLensShift * 2, 3),
              xChannelSelector: 'R',
              yChannelSelector: 'G',
              'color-interpolation-filters': srgbChildSpace,
              result: 'b_rim_lensed',
            })
          );
          filterEl.appendChild(rimLensDispEl);
        } else {
          const pLens = rimLensGeom.padRimLens;
          const lX = String(-pLens);
          const lY = String(-pLens);
          const lW = String(ceilW + pLens * 2);
          const lH = String(ceilH + pLens * 2);
          let lensPreBlurRef = 'SourceGraphic';

          if (parametricActive && parametricRimLensPack) {
            recordLookup(parametricRimLensPack.cacheHit);
            lensPreBlurRef = appendParametricOctantMerge(
              'b_rl_',
              parametricRimLensPack.taps,
              rimLensGeomLive.effectiveShift,
              null,
              pLens,
              'bmrg_rl'
            );
          } else {
            const lensLookup = this.cache.getRimLensingMaps({
              width: qW,
              height: qH,
              cornerRadius: params.cornerRadius,
              squircleExponent: params.squircleExponent,
              rimInwardShift: params.rimInwardShift,
              rimLensingBlur: params.rimLensingBlur,
              shape: options.shape,
            });
            recordLookup(lensLookup.cacheHit);

            const scaleToExactX = width / Math.max(1, qW);
            const scaleToExactY = height / Math.max(1, qH);
            const minLensX = -pLens;
            const minLensY = -pLens;
            const maxLensX = ceilW + pLens;
            const maxLensY = ceilH + pLens;

            const activeLensTapIds: string[] = [];
            for (let i = 0; i < lensLookup.taps.length; i++) {
              const tap = lensLookup.taps[i];
              const fx = tap.qx * scaleToExactX;
              const fy = tap.qy * scaleToExactY;
              const fw = tap.qw * scaleToExactX;
              const fh = tap.qh * scaleToExactY;

              const bx0 = Math.max(minLensX, Math.floor(fx));
              const by0 = Math.max(minLensY, Math.floor(fy));
              const bx1 = Math.min(maxLensX, Math.ceil(fx + fw));
              const by1 = Math.min(maxLensY, Math.ceil(fy + fh));
              const bw = bx1 - bx0;
              const bh = by1 - by0;
              if (bw <= 0 || bh <= 0) {
                continue;
              }

              const maskId = `bm_rl_${i}`;
              const offId = `bo_rl_${i}`;
              const tapId = `bt_rl_${i}`;
              const bxStr = String(bx0);
              const byStr = String(by0);
              const bwStr = String(bw);
              const bhStr = String(bh);

              filterEl.appendChild(
                createSvgElement(this.doc, 'feImage', {
                  href: tap.url,
                  x: fmt(fx, 2),
                  y: fmt(fy, 2),
                  width: fmt(fw, 2),
                  height: fmt(fh, 2),
                  preserveAspectRatio: 'none',
                  result: maskId,
                })
              );
              filterEl.appendChild(
                createSvgElement(this.doc, 'feOffset', {
                  in: 'SourceGraphic',
                  x: bxStr,
                  y: byStr,
                  width: bwStr,
                  height: bhStr,
                  dx: fmt(tap.dx, 3),
                  dy: fmt(tap.dy, 3),
                  result: offId,
                })
              );
              filterEl.appendChild(
                createSvgElement(this.doc, 'feComposite', {
                  in: offId,
                  in2: maskId,
                  x: bxStr,
                  y: byStr,
                  width: bwStr,
                  height: bhStr,
                  operator: 'in',
                  result: tapId,
                })
              );
              activeLensTapIds.push(tapId);
            }

            if (activeLensTapIds.length > 0) {
              const mergeEl = createSvgElement(this.doc, 'feMerge', {
                x: lX,
                y: lY,
                width: lW,
                height: lH,
                result: 'bmrg_rl',
              });
              mergeEl.appendChild(
                createSvgElement(this.doc, 'feMergeNode', {
                  in: 'SourceGraphic',
                })
              );
              for (let i = 0; i < activeLensTapIds.length; i++) {
                mergeEl.appendChild(
                  createSvgElement(this.doc, 'feMergeNode', {
                    in: activeLensTapIds[i],
                  })
                );
              }
              filterEl.appendChild(mergeEl);
              lensPreBlurRef = 'bmrg_rl';
            }
          }

          const lensBlurNode = trackPadded(
            createSvgElement(this.doc, 'feGaussianBlur', {
              in: lensPreBlurRef,
              x: lX,
              y: lY,
              width: lW,
              height: lH,
              stdDeviation: fmt(
                parametricActive ? rimLensGeomLive.effectiveLensBlur : rimLensGeom.effectiveLensBlur,
                3
              ),
              edgeMode: 'duplicate',
              'color-interpolation-filters': srgbChildSpace,
              result: 'b_rim_lensed',
            }),
            pLens
          );
          rimLensBlurEl = lensBlurNode;
          filterEl.appendChild(lensBlurNode);
        }

        filterEl.appendChild(
          trackBox(
            createSvgElement(this.doc, 'feBlend', {
              in: localRimRef,
              in2: 'b_rim_lensed',
              mode: 'lighten',
              x: '0',
              y: '0',
              width: ceilWStr,
              height: ceilHStr,
              'color-interpolation-filters': srgbChildSpace,
              result: 'b_rim_caustic',
            })
          )
        );
        causticRef = 'b_rim_caustic';
      }

      // B1.8. Opaque-Alpha 3-Way Feed Mix (`k2 + k3 = 1` at each step -> 8-bit `A === 1.000`,
      //       reusing `a_wide_lin` from Branch A in sRGB space for 0 extra wide blur!)
      let rimFeedRef = localRimRef;
      const sumLocIn = wLoc + (causticRef ? wIn : 0);

      if (causticRef && sumLocIn > 0.0001) {
        if (wLoc <= 0.002) {
          rimFeedRef = causticRef;
        } else {
          const kLoc = wLoc / sumLocIn;
          const kCaust = 1 - kLoc;
          filterEl.appendChild(
            trackBox(
              createSvgElement(this.doc, 'feComposite', {
                in: localRimRef,
                in2: causticRef,
                x: '0',
                y: '0',
                width: ceilWStr,
                height: ceilHStr,
                operator: 'arithmetic',
                k1: '0',
                k2: fmt(kLoc, 4),
                k3: fmt(kCaust, 4),
                k4: '0',
                'color-interpolation-filters': srgbChildSpace,
                result: 'b_rim_loc_caust',
              })
            )
          );
          rimFeedRef = 'b_rim_loc_caust';
        }
      }

      if (wWide > 0.002 && wideLinNeeded) {
        if (sumLocIn <= 0.002) {
          rimFeedRef = 'a_wide_lin';
        } else {
          const totalFeed = sumLocIn + wWide;
          const kBase = sumLocIn / totalFeed;
          const kWide = 1 - kBase;
          filterEl.appendChild(
            trackBox(
              createSvgElement(this.doc, 'feComposite', {
                in: rimFeedRef,
                in2: 'a_wide_lin',
                x: '0',
                y: '0',
                width: ceilWStr,
                height: ceilHStr,
                operator: 'arithmetic',
                k1: '0',
                k2: fmt(kBase, 4),
                k3: fmt(kWide, 4),
                k4: '0',
                'color-interpolation-filters': srgbChildSpace,
                result: 'b_rim_feed',
              })
            )
          );
          rimFeedRef = 'b_rim_feed';
        }
      }

      // B2. Single fused 4x5 feColorMatrix combining rimSaturation + rimBrightness + rimLift
      //     + row-4 rimIntensity alpha scaling (0 extra intensity node!)
      const rimAlphaScale = clamp(params.rimIntensity, 0, 1);
      const rimExtraGain = params.rimIntensity > 1 ? params.rimIntensity : 1;
      const fusedRimMatrix = buildFusedRimColorMatrixValues(
        params.rimSaturation,
        params.rimBrightness * rimExtraGain,
        params.rimLift * rimExtraGain,
        rimAlphaScale
      );
      filterEl.appendChild(
        trackBox(
          createSvgElement(this.doc, 'feColorMatrix', {
            in: rimFeedRef,
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            type: 'matrix',
            values: fusedRimMatrix,
            'color-interpolation-filters': srgbChildSpace,
            result: 'b_rim_color',
          })
        )
      );

      // B3. Load precomputed SDF Rim Mask PNG (parametric invariant tiles or exact static tiles)
      if (parametricActive && parametricRimMaskPack) {
        recordLookup(parametricRimMaskPack.cacheHit);
        appendParametricMaskTiles(
          filterEl,
          'b_rim_mask',
          parametricRimMaskPack.tiles,
          srgbChildSpace
        );
      } else {
        const rimLookup = this.cache.getRimMask({
          width: qW,
          height: qH,
          cornerRadius: params.cornerRadius,
          squircleExponent: params.squircleExponent,
          rimWidth: params.rimWidth,
          rimInnerHaloWidth: params.rimInnerHaloWidth,
          rimDirectionalAngle: params.rimDirectionalAngle,
          rimDirectionalBias: params.rimDirectionalBias,
          shape: options.shape,
          dilateOuterEdge: options.applySquircleClip,
          singleTexture: isDispMode && options.allowParametric === false,
        });
        recordLookup(rimLookup.cacheHit);

        appendMaskImageOrTiles(
          filterEl,
          'b_rim_mask',
          rimLookup.url,
          rimLookup.tiles,
          srgbChildSpace
        );
      }

      filterEl.appendChild(
        trackBox(
          createSvgElement(this.doc, 'feComposite', {
            in: 'b_rim_color',
            in2: 'b_rim_mask',
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            operator: 'in',
            'color-interpolation-filters': srgbChildSpace,
            result: 'b_rim_masked',
          })
        )
      );

      // B4. True physical source-over rim composite onto Branch A
      filterEl.appendChild(
        trackBox(
          createSvgElement(this.doc, 'feComposite', {
            in: 'b_rim_masked',
            in2: currentRef,
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            operator: 'over',
            'color-interpolation-filters': srgbChildSpace,
            result: 'ab_rim_merged',
          })
        )
      );
      currentRef = 'ab_rim_merged';
      currentCroppedToBox = true;
    }

    // B5. Optional razor-thin directional specular sheen on the outermost chamfer
    if (specActive) {
      const floodOpacity = clamp(params.rimSpecularBoost, 0, 1);
      const specScale = params.rimSpecularBoost > 1 ? params.rimSpecularBoost : 1;

      if (parametricActive && parametricSpecMaskPack) {
        recordLookup(parametricSpecMaskPack.cacheHit);
        appendParametricMaskTiles(
          filterEl,
          'b_spec_mask',
          parametricSpecMaskPack.tiles,
          srgbChildSpace
        );
      } else {
        const specLookup = this.cache.getSpecularMask({
          width: qW,
          height: qH,
          cornerRadius: params.cornerRadius,
          squircleExponent: params.squircleExponent,
          rimWidth: params.rimWidth,
          rimDirectionalAngle: params.rimDirectionalAngle,
          rimDirectionalBias: params.rimDirectionalBias,
          shape: options.shape,
          dilateOuterEdge: options.applySquircleClip,
          singleTexture: isDispMode && options.allowParametric === false,
        });
        recordLookup(specLookup.cacheHit);

        appendMaskImageOrTiles(
          filterEl,
          'b_spec_mask',
          specLookup.url,
          specLookup.tiles,
          srgbChildSpace
        );
      }
      filterEl.appendChild(
        trackBox(
          createSvgElement(this.doc, 'feFlood', {
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            'flood-color': '#ffffff',
            'flood-opacity': fmt(floodOpacity, 4),
            'color-interpolation-filters': srgbChildSpace,
            result: 'b_spec_flood',
          })
        )
      );
      filterEl.appendChild(
        trackBox(
          createSvgElement(this.doc, 'feComposite', {
            in: 'b_spec_flood',
            in2: 'b_spec_mask',
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            operator: 'in',
            'color-interpolation-filters': srgbChildSpace,
            result: 'b_spec_masked',
          })
        )
      );
      filterEl.appendChild(
        trackBox(
          createSvgElement(this.doc, 'feComposite', {
            in: currentRef,
            in2: 'b_spec_masked',
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            operator: 'arithmetic',
            k1: fmt(-0.65 * specScale, 4),
            k2: '1',
            k3: fmt(specScale, 4),
            k4: '0',
            'color-interpolation-filters': srgbChildSpace,
            result: 'ab_spec_merged',
          })
        )
      );
      currentRef = 'ab_spec_merged';
      currentCroppedToBox = true;
    }

    // -------------------------------------------------------------------------
    // FINAL STAGE: Anti-Banding 64x64 Tileable Blue Noise Micro-Dither
    // -------------------------------------------------------------------------
    let blueNoiseActive = false;
    if (params.blueNoiseStrength > 0.0005) {
      const noiseUrl = getBlueNoiseDataUrl(this.doc);
      if (noiseUrl) {
        blueNoiseActive = true;
        const s = params.blueNoiseStrength;
        filterEl.appendChild(
          createSvgElement(this.doc, 'feImage', {
            href: noiseUrl,
            x: '0',
            y: '0',
            width: '64',
            height: '64',
            preserveAspectRatio: 'none',
            'color-interpolation-filters': srgbChildSpace,
            result: 'd_noise_tile',
          })
        );
        filterEl.appendChild(
          trackBox(
            createSvgElement(this.doc, 'feTile', {
              in: 'd_noise_tile',
              x: '0',
              y: '0',
              width: ceilWStr,
              height: ceilHStr,
              'color-interpolation-filters': srgbChildSpace,
              result: 'd_noise_tiled',
            })
          )
        );
        filterEl.appendChild(
          trackBox(
            createSvgElement(this.doc, 'feComposite', {
              in: currentRef,
              in2: 'd_noise_tiled',
              x: '0',
              y: '0',
              width: ceilWStr,
              height: ceilHStr,
              operator: 'arithmetic',
              k1: '0',
              k2: '1',
              k3: fmt(s, 5),
              k4: fmt(-0.5 * s, 5),
              'color-interpolation-filters': srgbChildSpace,
              result: 'final_out',
            })
          )
        );
        currentRef = 'final_out';
        currentCroppedToBox = true;
      }
    }

    // -------------------------------------------------------------------------
    // FINAL SILHOUETTE STAGE: <=256px Valve-SDF Resolution-Independent AA Clip
    // Runs strictly after blue-noise dither so exterior/hole alpha stays 0.000
    // and Chromium backdrop-filter never falls back to circular border-radius.
    // -------------------------------------------------------------------------
    const needsFilterSdfClip =
      options.applySquircleClip &&
      !options.skipFilterSdfClip &&
      (options.shape.kind !== 'rect' ||
        (params.squircleExponent > 2.05 && params.cornerRadius > 0.25));
    if (needsFilterSdfClip) {
      const clipLookup = this.cache.getClipSdfMap({
        width: qW,
        height: qH,
        cornerRadius: params.cornerRadius,
        squircleExponent: params.squircleExponent,
        shape: options.shape,
      });
      recordLookup(clipLookup.cacheHit);

      const aaWidthPx = 0.85;
      const slope = (2 * clipLookup.sdfRangePx) / aaWidthPx;
      const intercept = 0.5 - clipLookup.zeroLevel * slope;

      filterEl.appendChild(
        createSvgElement(this.doc, 'feImage', {
          href: clipLookup.url,
          x: '0',
          y: '0',
          width: exactWStr,
          height: exactHStr,
          preserveAspectRatio: 'none',
          'color-interpolation-filters': srgbChildSpace,
          result: 'c_clip_sdf',
        })
      );
      const clipTransfer = createSvgElement(this.doc, 'feComponentTransfer', {
        in: 'c_clip_sdf',
        x: '0',
        y: '0',
        width: ceilWStr,
        height: ceilHStr,
        'color-interpolation-filters': srgbChildSpace,
        result: 'c_clip_mask',
      });
      clipTransfer.appendChild(
        createSvgElement(this.doc, 'feFuncA', {
          type: 'linear',
          slope: fmt(slope, 4),
          intercept: fmt(intercept, 4),
        })
      );
      filterEl.appendChild(clipTransfer);
      filterEl.appendChild(
        createSvgElement(this.doc, 'feComposite', {
          in: currentRef,
          in2: 'c_clip_mask',
          x: '0',
          y: '0',
          width: ceilWStr,
          height: ceilHStr,
          operator: 'in',
          'color-interpolation-filters': srgbChildSpace,
          result: 'final_clipped',
        })
      );
      currentRef = 'final_clipped';
      currentCroppedToBox = true;
    }

    if (filterEl.childNodes.length === 0) {
      filterEl.appendChild(
        trackBox(
          createSvgElement(this.doc, 'feOffset', {
            in: 'SourceGraphic',
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            dx: '0',
            dy: '0',
          })
        )
      );
    } else if (!currentCroppedToBox && pad > 0) {
      filterEl.appendChild(
        trackBox(
          createSvgElement(this.doc, 'feColorMatrix', {
            in: currentRef,
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            type: 'saturate',
            values: '1',
            result: 'final_crop',
          })
        )
      );
    }

    let parametricController: ParametricFilterController | null = null;
    if (parametricActive && structuralKey !== null && structuralInfo !== null) {
      const minSafeW =
        structuralInfo.mode === 'rect-2d' || structuralInfo.mode === 'rect-1d-x'
          ? structuralInfo.maxCap * 2
          : 0;
      const minSafeH =
        structuralInfo.mode === 'rect-2d' || structuralInfo.mode === 'rect-1d-y'
          ? structuralInfo.maxCap * 2
          : 0;
      let lastCeilW = ceilW;
      let lastCeilH = ceilH;
      let lastMaxShift = initialGpuMaxShift;
      let lastDispScale = computeMaxSafeRefractionScale(
        width,
        height,
        params.refractionStrength,
        params.chromaticDispersion,
        options.shape
      );
      let lastRimShift = rimLensGeomLive.effectiveShift;
      let lastRimBlur = rimLensGeomLive.effectiveLensBlur;
      let wasProportionallyScaled = false;

      parametricController = {
        structuralKey,
        mode: structuralInfo.mode,
        minSafeW,
        minSafeH,
        update: (
          nextW: number,
          nextH: number,
          nextShape: SoftGlassShape,
          nextParams: SoftGlassParams,
          allowTemporaryStretch = false
        ) => {
          const nextCeilW = Math.ceil(nextW);
          const nextCeilH = Math.ceil(nextH);
          const wChanged = nextCeilW !== lastCeilW;
          const hChanged = nextCeilH !== lastCeilH;
          if (wChanged || hChanged) {
            const nextCeilWStr = String(nextCeilW);
            const nextCeilHStr = String(nextCeilH);
            for (let i = 0; i < boxCropEls.length; i++) {
              const el = boxCropEls[i];
              if (wChanged) el.setAttribute('width', nextCeilWStr);
              if (hChanged) el.setAttribute('height', nextCeilHStr);
            }
            for (let i = 0; i < paddedCropEls.length; i++) {
              const item = paddedCropEls[i];
              if (wChanged) item.el.setAttribute('width', String(nextCeilW + item.pad * 2));
              if (hChanged) item.el.setAttribute('height', String(nextCeilH + item.pad * 2));
            }
            lastCeilW = nextCeilW;
            lastCeilH = nextCeilH;
          }

          // During rapid cross-bucket temporary stretch (e.g. rect-2d shrinking transiently below
          // 2*cap during a collapse morph), resolve tile rects at minSafe dims and scale
          // proportionally so additive arithmetic masks keep exact partition-of-unity (0 overlap).
          const resolveW =
            allowTemporaryStretch && minSafeW > 0 && nextW < minSafeW ? minSafeW : nextW;
          const resolveH =
            allowTemporaryStretch && minSafeH > 0 && nextH < minSafeH ? minSafeH : nextH;
          const scaleX = resolveW > nextW && resolveW > 0 ? nextW / resolveW : 1;
          const scaleY = resolveH > nextH && resolveH > 0 ? nextH / resolveH : 1;
          const isScaled = scaleX !== 1 || scaleY !== 1;
          const includeStaticTiles = isScaled || wasProportionallyScaled;

          const { armX, armY } = resolveArmCoords(
            resolveW,
            resolveH,
            nextParams.cornerRadius,
            nextParams.squircleExponent,
            nextShape
          );

          for (let i = 0; i < rectImageBindings.length; i++) {
            const b = rectImageBindings[i];
            if (!b.dynamic && !includeStaticTiles) continue;
            const r = resolveSafeParametricImageRect(
              b.spec,
              resolveW,
              resolveH,
              armX,
              armY,
              b.clipPad,
              pad
            );
            const rx = scaleX !== 1 ? r.x * scaleX : r.x;
            const ry = scaleY !== 1 ? r.y * scaleY : r.y;
            const rw = scaleX !== 1 ? r.width * scaleX : r.width;
            const rh = scaleY !== 1 ? r.height * scaleY : r.height;
            const xStr = fmt(rx, 2);
            const yStr = fmt(ry, 2);
            const wStr = fmt(rw, 2);
            const hStr = fmt(rh, 2);
            if (b.el.getAttribute('x') !== xStr) b.el.setAttribute('x', xStr);
            if (b.el.getAttribute('y') !== yStr) b.el.setAttribute('y', yStr);
            if (b.el.getAttribute('width') !== wStr) b.el.setAttribute('width', wStr);
            if (b.el.getAttribute('height') !== hStr) b.el.setAttribute('height', hStr);
          }

          for (let i = 0; i < clampedBboxBindings.length; i++) {
            const b = clampedBboxBindings[i];
            if (!b.dynamic && !includeStaticTiles) continue;
            const r = resolveParametricRect(b.spec, resolveW, resolveH, armX, armY);
            const rx = scaleX !== 1 ? r.x * scaleX : r.x;
            const ry = scaleY !== 1 ? r.y * scaleY : r.y;
            const rw = scaleX !== 1 ? r.width * scaleX : r.width;
            const rh = scaleY !== 1 ? r.height * scaleY : r.height;
            const minX = -b.pad;
            const maxX = nextCeilW + b.pad;
            const minY = -b.pad;
            const maxY = nextCeilH + b.pad;
            const bx0 = clamp(Math.floor(rx), minX, maxX);
            const by0 = clamp(Math.floor(ry), minY, maxY);
            const bx1 = clamp(Math.ceil(rx + rw), minX, maxX);
            const by1 = clamp(Math.ceil(ry + rh), minY, maxY);
            const bxStr = String(bx0);
            const byStr = String(by0);
            const bwStr = String(Math.max(0, bx1 - bx0));
            const bhStr = String(Math.max(0, by1 - by0));
            for (let j = 0; j < b.els.length; j++) {
              const el = b.els[j];
              if (el.getAttribute('x') !== bxStr) el.setAttribute('x', bxStr);
              if (el.getAttribute('y') !== byStr) el.setAttribute('y', byStr);
              if (el.getAttribute('width') !== bwStr) el.setAttribute('width', bwStr);
              if (el.getAttribute('height') !== bhStr) el.setAttribute('height', bhStr);
            }
          }
          wasProportionallyScaled = isScaled;

          if (gpuOffsetBindings.length > 0) {
            const nextEffScale = computeMaxSafeRefractionScale(
              nextW,
              nextH,
              nextParams.refractionStrength,
              nextParams.chromaticDispersion,
              nextShape
            );
            const nextRawBase =
              Math.max(0, nextEffScale * 0.5) +
              Math.max(0, nextParams.chromaticDispersion) * 0.75;
            const nextOe = resolveOpenEdges(nextShape);
            const nextIsClosedRect = nextShape.kind === 'rect' && !nextOe.any;
            const nextMaxShift = nextIsClosedRect
              ? Math.min(Math.min(nextW, nextH) * 0.47, nextRawBase * 1.24)
              : nextRawBase * 1.24;
            if (Math.abs(nextMaxShift - lastMaxShift) > 1e-4) {
              lastMaxShift = nextMaxShift;
              for (let i = 0; i < gpuOffsetBindings.length; i++) {
                const o = gpuOffsetBindings[i];
                const sPx = o.shiftRatio * nextMaxShift;
                o.el.setAttribute('dx', fmt(o.dirX * sPx, 3));
                o.el.setAttribute('dy', fmt(o.dirY * sPx, 3));
              }
            }
          }

          if (dispScaleBindings.length > 0) {
            const nextEffScale = computeMaxSafeRefractionScale(
              nextW,
              nextH,
              nextParams.refractionStrength,
              nextParams.chromaticDispersion,
              nextShape
            );
            if (Math.abs(nextEffScale - lastDispScale) > 1e-4) {
              lastDispScale = nextEffScale;
              for (let i = 0; i < dispScaleBindings.length; i++) {
                const b = dispScaleBindings[i];
                b.el.setAttribute('scale', fmt(Math.max(0, nextEffScale + b.delta), 3));
              }
            }
          }

          if (wideBlurEl) {
            const nextWideBlur = Math.min(
              nextParams.ambientScatterRadius,
              Math.max(24, Math.max(nextW, nextH) * 0.85)
            );
            if (Math.abs(nextWideBlur - lastWideBlur) > 0.05) {
              lastWideBlur = nextWideBlur;
              wideBlurEl.setAttribute('stdDeviation', fmt(nextWideBlur, 3));
            }
          }

          if (rimLensOffsetBindings.length > 0 || rimLensDispEl || rimLensBlurEl) {
            const nextLens = computeEffectiveRimLensing(
              nextW,
              nextH,
              nextParams.rimInwardShift,
              nextParams.rimLensingBlur,
              nextShape
            );
            if (Math.abs(nextLens.effectiveShift - lastRimShift) > 1e-4) {
              lastRimShift = nextLens.effectiveShift;
              for (let i = 0; i < rimLensOffsetBindings.length; i++) {
                const o = rimLensOffsetBindings[i];
                o.el.setAttribute('dx', fmt(o.dirX * nextLens.effectiveShift, 3));
                o.el.setAttribute('dy', fmt(o.dirY * nextLens.effectiveShift, 3));
              }
              if (rimLensDispEl) {
                rimLensDispEl.setAttribute('scale', fmt(nextLens.effectiveShift * 2, 3));
              }
            }
            if (rimLensBlurEl && Math.abs(nextLens.effectiveLensBlur - lastRimBlur) > 1e-4) {
              lastRimBlur = nextLens.effectiveLensBlur;
              rimLensBlurEl.setAttribute('stdDeviation', fmt(nextLens.effectiveLensBlur, 3));
            }
          }
        },
      };
    }

    return {
      filterEl,
      meta: {
        quantizedWidth: qW,
        quantizedHeight: qH,
        displacementActive,
        chromaticDispersionActive,
        rimActive,
        bloomActive,
        blueNoiseActive,
        usedSdfMaps,
        cacheHit: anyLookupDone && allLookupsHit,
        parametricActive,
      },
      parametric: parametricController,
    };
  }

  private disposeSurfaceRecord(record: SurfaceRecord): void {
    if (record.disposed) {
      return;
    }
    record.disposed = true;
    this.cancelPendingResize(record);

    if (record.observingResize) {
      record.unobserveResize?.();
      record.unobserveResize = null;
      record.observingResize = false;
    }

    if (record.observingIntersection && this.intersectionObserver) {
      this.intersectionObserver.unobserve(record.element);
      record.observingIntersection = false;
    }

    const scope = this.scopes.get(record.treeScope);
    this.releasePoolEntry(record, scope);
    this.pointLight.detachSurface(record.element);

    const style = record.element.style;
    restoreInlineProperty(style, 'backdrop-filter', record.savedStyles.backdropFilter);
    restoreInlineProperty(
      style,
      '-webkit-backdrop-filter',
      record.savedStyles.webkitBackdropFilter
    );
    if (record.appliedAntiCullBg) {
      restoreInlineProperty(
        style,
        'background-color',
        record.savedStyles.backgroundColor
      );
      record.appliedAntiCullBg = false;
    }
    restoreInlineProperty(style, 'clip-path', record.savedStyles.clipPath);
    restoreInlineProperty(style, 'border-radius', record.savedStyles.borderRadius);
    restoreInlineProperty(style, 'box-shadow', record.savedStyles.boxShadow);
    restoreInlineProperty(style, 'isolation', record.savedStyles.isolation);

    this.surfaces.delete(record.element);
    if (scope) {
      scope.surfaceCount = Math.max(0, scope.surfaceCount - 1);
      this.cleanupScopeIfEmpty(scope);
    }
  }
}
