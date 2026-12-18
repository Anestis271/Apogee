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
  type SurfaceLiveResizeOptions,
  type SurfaceOptions,
} from './types';
import { GlassPointLightEngine } from './point-light';
import {
  type GpuOctantTapResult,
  SdfMapCache,
  type SdfMapEncodingMode,
  type SdfMaskTileResult,
  buildOpenEdgeRibbonPathData,
  buildShapeClipPathData,
  computeEffectiveRimLensing,
  computeMaxSafeRefractionScale,
  getBlueNoiseDataUrl,
  quantizeDimension,
  resolveOpenEdges,
  serializeShapeKey,
} from './sdf-maps';

const SVG_NS = 'http://www.w3.org/2000/svg';
const BLOOM_LUT_STEPS = 32;
const MAX_FILTER_POOL_ENTRIES = 64;
const MAX_RESIZE_PROXY_POOL_ENTRIES = 8;
const DEFAULT_SDF_CACHE_ENTRIES = 128;
const RESIZE_SETTLE_DELAY_MS = 110;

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
}

interface FilterPoolEntry {
  readonly poolKey: string;
  readonly filterId: string;
  readonly filterEl: SVGElement;
  readonly meta: BuiltFilterMetadata;
  refCount: number;
}

interface TreeScopeContainer {
  readonly root: ScopeRoot;
  readonly isShadow: boolean;
  readonly scopeId: string;
  svgRoot: SVGElement | null;
  defsEl: SVGElement | null;
  readonly filterPool: Map<string, FilterPoolEntry>;
  readonly resizeProxyPool: Map<string, FilterPoolEntry>;
  readonly rimBoostProxyPool: Map<string, FilterPoolEntry>;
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
  pendingWidth: number | null;
  pendingHeight: number | null;
  observingIntersection: boolean;
  culledByViewport: boolean;
  hasBuiltFullFilter: boolean;
  liveResizeProxyActive: boolean;
  liveRimProxyActive: boolean;
  externalLiveResizePinned: boolean;
  resizeSettleTimer: ReturnType<typeof setTimeout> | null;
  queuedForSettleUpgrade: boolean;
  activePoolEntry: FilterPoolEntry | null;
  activeProxyEntry: FilterPoolEntry | null;
  activeRimBoostEntry: FilterPoolEntry | null;
  rimProxyEl: HTMLDivElement | null;
  specProxyEl: HTMLDivElement | null;
  rimProxyMode: 'none' | 'nine-slice' | 'open-edge-ribbon';
  rimProxyMaskKey: string;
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
    `${sizePrefix}|${serializeShapeKey(options.shape)}` +
    `|rm:${options.refractionMode}` +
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

function buildResizeProxyKey(params: SoftGlassParams): string {
  return (
    `rproxy|l${params.linearLight ? 1 : 0}` +
    `|br${fmt(params.blurRadius, 2)}|am${fmt(params.ambientScatterMix, 3)}|ar${fmt(params.ambientScatterRadius, 2)}` +
    `|sa${fmt(params.saturation, 3)}|bn${fmt(params.brightness, 3)}|ct${fmt(params.contrast, 3)}` +
    `|fl${fmt(params.frostLift, 3)}|fg${fmt(params.frostGamma, 2)}` +
    `|tc${params.tintColor}|to${fmt(params.tintOpacity, 3)}` +
    `|bs${fmt(params.bloomStrength, 3)}|bt${fmt(params.bloomThreshold, 3)}|bd${fmt(params.bloomRadius, 2)}` +
    `|no${fmt(params.blueNoiseStrength, 4)}`
  );
}

function buildRimBoostProxyKey(params: SoftGlassParams): string {
  return (
    `rbproxy|rbr${fmt(params.rimBrightness, 3)}|rlf${fmt(params.rimLift, 3)}` +
    `|rsa${fmt(params.rimSaturation, 3)}|rin${fmt(params.rimIntensity, 3)}`
  );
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
  private readonly pointLight: GlassPointLightEngine;
  private readonly surfaces = new Map<HTMLElement, SurfaceRecord>();
  private readonly scopes = new Map<ScopeRoot, TreeScopeContainer>();

  private intersectionObserver: IntersectionObserver | null = null;
  private sharedResizeObserver: ResizeObserver | null = null;
  private readonly pendingResizeRecords = new Set<SurfaceRecord>();
  private pendingResizeRafId: number | null = null;
  private readonly settleUpgradeQueue: SurfaceRecord[] = [];
  private settleUpgradeRafId: number | null = null;
  private activePreset: SoftGlassPresetName;
  private engineParams: SoftGlassParams;
  private surfaceSeq = 0;
  private filterPoolSeq = 0;
  private resizeProxySeq = 0;
  private rimBoostProxySeq = 0;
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
    this.cache = new SdfMapCache(
      this.doc,
      options?.sdfMapMode ?? 'data-url',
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
      refractionMode: options?.refractionMode ?? 'gpu',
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
      pendingWidth: null,
      pendingHeight: null,
      observingIntersection: false,
      culledByViewport: false,
      hasBuiltFullFilter: false,
      liveResizeProxyActive: false,
      liveRimProxyActive: false,
      externalLiveResizePinned: false,
      resizeSettleTimer: null,
      queuedForSettleUpgrade: false,
      activePoolEntry: null,
      activeProxyEntry: null,
      activeRimBoostEntry: null,
      rimProxyEl: null,
      specProxyEl: null,
      rimProxyMode: 'none',
      rimProxyMaskKey: '',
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
        liveResizeProxyActive: false,
        liveRimProxyActive: false,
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
          if (!record.externalLiveResizePinned) {
            this.cancelResizeSettle(record);
            record.liveResizeProxyActive = false;
          }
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

        if (record.culledByViewport) {
          record.diagnostics.width = record.width;
          record.diagnostics.height = record.height;
          record.diagnostics.shapeKind = record.options.shape.kind;
          return;
        }

        const wantLiveProxy =
          Boolean(update.liveResize) &&
          record.hasBuiltFullFilter &&
          record.width >= 2 &&
          record.height >= 2;

        if (wantLiveProxy) {
          record.liveResizeProxyActive = true;
          this.rebuildSurface(record);
          this.scheduleResizeSettle(record);
        } else {
          this.cancelResizeSettle(record);
          if (!record.externalLiveResizePinned) {
            record.liveResizeProxyActive = false;
          }
          this.rebuildSurface(record);
        }
      },
      setLiveResizeActive: (active: boolean, liveOptions?: SurfaceLiveResizeOptions) => {
        if (record.disposed || this.disposed) {
          return;
        }
        if (active) {
          record.externalLiveResizePinned = true;
          this.cancelResizeSettle(record);
          if (
            !record.culledByViewport &&
            record.hasBuiltFullFilter &&
            !record.liveResizeProxyActive &&
            record.width >= 2 &&
            record.height >= 2
          ) {
            record.liveResizeProxyActive = true;
            this.rebuildSurface(record);
          }
        } else {
          record.externalLiveResizePinned = false;
          if (liveOptions?.width !== undefined && Number.isFinite(liveOptions.width) && liveOptions.width >= 2) {
            record.width = roundSubpixel(liveOptions.width);
          }
          if (liveOptions?.height !== undefined && Number.isFinite(liveOptions.height) && liveOptions.height >= 2) {
            record.height = roundSubpixel(liveOptions.height);
          }
          if (record.liveResizeProxyActive && !record.culledByViewport) {
            if (liveOptions?.immediateSettle) {
              this.cancelPendingResize(record);
              if (record.resizeSettleTimer !== null) {
                clearTimeout(record.resizeSettleTimer);
                record.resizeSettleTimer = null;
              }
              this.enqueueSettleUpgrade(record);
            } else {
              this.scheduleResizeSettle(record);
            }
          }
        }
      },
      refresh: () => {
        if (record.disposed || this.disposed) {
          return;
        }
        this.cancelPendingResize(record);
        this.cancelResizeSettle(record);
        if (!record.externalLiveResizePinned) {
          record.liveResizeProxyActive = false;
        }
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
        const activeEntry = record.liveResizeProxyActive
          ? record.activeProxyEntry
          : record.activePoolEntry;
        if (activeEntry) {
          record.diagnostics.sharedFilterRefCount = activeEntry.refCount;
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
      for (const entry of scope.resizeProxyPool.values()) {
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

    if (this.settleUpgradeRafId !== null && typeof caf === 'function') {
      caf.call(win, this.settleUpgradeRafId);
    }
    this.settleUpgradeRafId = null;
    this.settleUpgradeQueue.length = 0;

    if (this.sharedResizeObserver) {
      this.sharedResizeObserver.disconnect();
      this.sharedResizeObserver = null;
    }

    if (this.intersectionObserver) {
      this.intersectionObserver.disconnect();
      this.intersectionObserver = null;
    }

    const allRecords = Array.from(this.surfaces.values());
    for (const record of allRecords) {
      this.disposeSurfaceRecord(record);
    }
    this.surfaces.clear();

    for (const scope of this.scopes.values()) {
      scope.filterPool.clear();
      scope.resizeProxyPool.clear();
      scope.rimBoostProxyPool.clear();
      if (scope.svgRoot && scope.svgRoot.parentNode) {
        scope.svgRoot.parentNode.removeChild(scope.svgRoot);
      }
      scope.svgRoot = null;
      scope.defsEl = null;
      scope.surfaceCount = 0;
    }
    this.scopes.clear();

    this.pointLight.dispose();
    this.cache.dispose();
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
      resizeProxyPool: new Map<string, FilterPoolEntry>(),
      rimBoostProxyPool: new Map<string, FilterPoolEntry>(),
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
    this.evictWarmProxyEntries(scope, 0);
    this.evictWarmRimBoostEntries(scope, 0);
    if (scope.isShadow) {
      if (scope.svgRoot && scope.svgRoot.parentNode) {
        scope.svgRoot.parentNode.removeChild(scope.svgRoot);
      }
      scope.svgRoot = null;
      scope.defsEl = null;
      scope.filterPool.clear();
      scope.resizeProxyPool.clear();
      scope.rimBoostProxyPool.clear();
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
            record.culledByViewport = shouldCull;
            if (!shouldCull && !record.externalLiveResizePinned) {
              this.cancelResizeSettle(record);
              record.liveResizeProxyActive = false;
            }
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

  private cancelPendingResize(record: SurfaceRecord): void {
    this.pendingResizeRecords.delete(record);
    record.pendingWidth = null;
    record.pendingHeight = null;
  }

  private cancelResizeSettle(record: SurfaceRecord): void {
    if (record.resizeSettleTimer !== null) {
      clearTimeout(record.resizeSettleTimer);
      record.resizeSettleTimer = null;
    }
    if (record.queuedForSettleUpgrade) {
      record.queuedForSettleUpgrade = false;
      const idx = this.settleUpgradeQueue.indexOf(record);
      if (idx >= 0) {
        this.settleUpgradeQueue.splice(idx, 1);
      }
    }
  }

  private scheduleResizeSettle(record: SurfaceRecord): void {
    if (record.disposed || this.disposed || record.externalLiveResizePinned) {
      return;
    }
    if (record.resizeSettleTimer !== null) {
      clearTimeout(record.resizeSettleTimer);
      record.resizeSettleTimer = null;
    }
    record.resizeSettleTimer = setTimeout(() => {
      record.resizeSettleTimer = null;
      if (
        record.disposed ||
        this.disposed ||
        record.externalLiveResizePinned ||
        !record.liveResizeProxyActive ||
        record.culledByViewport
      ) {
        return;
      }
      this.enqueueSettleUpgrade(record);
    }, RESIZE_SETTLE_DELAY_MS);
  }

  private enqueueSettleUpgrade(record: SurfaceRecord): void {
    if (record.queuedForSettleUpgrade || record.disposed || this.disposed) {
      return;
    }
    record.queuedForSettleUpgrade = true;
    this.settleUpgradeQueue.push(record);
    this.pumpSettleUpgradeQueue();
  }

  private pumpSettleUpgradeQueue(): void {
    if (this.disposed || this.settleUpgradeRafId !== null || this.settleUpgradeQueue.length === 0) {
      return;
    }
    const win = this.doc.defaultView ?? globalThis;
    const raf = win.requestAnimationFrame ?? globalThis.requestAnimationFrame;

    const stepOne = (): void => {
      this.settleUpgradeRafId = null;
      if (this.disposed) {
        this.settleUpgradeQueue.length = 0;
        return;
      }
      while (this.settleUpgradeQueue.length > 0) {
        const next = this.settleUpgradeQueue.shift()!;
        next.queuedForSettleUpgrade = false;
        if (
          next.disposed ||
          next.culledByViewport ||
          next.externalLiveResizePinned ||
          !next.liveResizeProxyActive
        ) {
          continue;
        }
        // Upgrade strictly 1 surface per animation frame so post-drag full-filter rebuilds
        // never drop a frame even when multiple User Message Bubbles are visible.
        next.liveResizeProxyActive = false;
        this.rebuildSurface(next);
        break;
      }
      if (this.settleUpgradeQueue.length > 0) {
        this.pumpSettleUpgradeQueue();
      }
    };

    if (typeof raf === 'function') {
      this.settleUpgradeRafId = raf.call(win, stepOne);
    } else {
      stepOne();
    }
  }

  private ensureSharedResizeObserver(): ResizeObserver | null {
    if (this.sharedResizeObserver) {
      return this.sharedResizeObserver;
    }
    const RO = this.doc.defaultView?.ResizeObserver ?? globalThis.ResizeObserver;
    if (typeof RO !== 'function') {
      return null;
    }

    this.sharedResizeObserver = new RO((entries) => {
      if (this.disposed) {
        return;
      }
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        const record = this.surfaces.get(entry.target as HTMLElement);
        if (!record || record.disposed) {
          continue;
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

        record.pendingWidth = nextW;
        record.pendingHeight = nextH;
        this.pendingResizeRecords.add(record);
      }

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
    });

    return this.sharedResizeObserver;
  }

  private flushPendingResizes(): void {
    if (this.disposed || this.pendingResizeRecords.size === 0) {
      this.pendingResizeRecords.clear();
      return;
    }

    const batch = Array.from(this.pendingResizeRecords);
    this.pendingResizeRecords.clear();

    this.pointLight.beginBatch();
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
        record.width = w;
        record.height = h;

        // O(1) short-circuit for offscreen viewport-culled surfaces (eliminates O(N^2) long-chat resize storms).
        if (record.culledByViewport) {
          record.diagnostics.width = w;
          record.diagnostics.height = h;
          continue;
        }

        if (w < 2 || h < 2) {
          this.cancelResizeSettle(record);
          if (!record.externalLiveResizePinned) {
            record.liveResizeProxyActive = false;
          }
          this.rebuildSurface(record);
          continue;
        }

        // First non-zero appearance of an initially 0px element builds the full filter immediately.
        if (!record.hasBuiltFullFilter && !record.externalLiveResizePinned) {
          record.liveResizeProxyActive = false;
          this.rebuildSurface(record);
          continue;
        }

        // Active resize: immediately engage the shared zero-PNG objectBoundingBox proxy filter
        // (0 toDataURL, 0 <defs> writes, 180 FPS) and schedule debounced settle upgrade.
        record.liveResizeProxyActive = true;
        this.rebuildSurface(record);
        this.scheduleResizeSettle(record);
      }
    } finally {
      this.pointLight.endBatch();
    }
  }

  private setupResizeObserver(record: SurfaceRecord): void {
    const ro = this.ensureSharedResizeObserver();
    if (!ro || record.observingResize) {
      return;
    }
    ro.observe(record.element);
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
      this.evictWarmPoolEntries(targetScope, MAX_FILTER_POOL_ENTRIES);
    }
  }

  private releaseProxyEntry(record: SurfaceRecord, scope?: TreeScopeContainer): void {
    const prev = record.activeProxyEntry;
    if (!prev) {
      return;
    }
    record.activeProxyEntry = null;
    prev.refCount = Math.max(0, prev.refCount - 1);
    this.detachEntryIfUnused(prev);
    const targetScope = scope ?? this.scopes.get(record.treeScope);
    if (targetScope) {
      this.evictWarmProxyEntries(targetScope, MAX_RESIZE_PROXY_POOL_ENTRIES);
    }
  }

  private releaseRimBoostEntry(record: SurfaceRecord, scope?: TreeScopeContainer): void {
    const prev = record.activeRimBoostEntry;
    if (!prev) {
      return;
    }
    record.activeRimBoostEntry = null;
    prev.refCount = Math.max(0, prev.refCount - 1);
    this.detachEntryIfUnused(prev);
    const targetScope = scope ?? this.scopes.get(record.treeScope);
    if (targetScope) {
      this.evictWarmRimBoostEntries(targetScope, MAX_RESIZE_PROXY_POOL_ENTRIES);
    }
  }

  private evictWarmRimBoostEntries(scope: TreeScopeContainer, maxAllowed: number): void {
    if (scope.rimBoostProxyPool.size <= maxAllowed) {
      return;
    }
    for (const [key, entry] of scope.rimBoostProxyPool.entries()) {
      if (scope.rimBoostProxyPool.size <= maxAllowed) {
        break;
      }
      if (entry.refCount <= 0) {
        scope.rimBoostProxyPool.delete(key);
        if (entry.filterEl.parentNode) {
          entry.filterEl.parentNode.removeChild(entry.filterEl);
        }
      }
    }
  }

  private acquireRimBoostProxyEntry(
    scope: TreeScopeContainer,
    params: SoftGlassParams
  ): { entry: FilterPoolEntry; poolHit: boolean } {
    const boostKey = buildRimBoostProxyKey(params);
    const existing = scope.rimBoostProxyPool.get(boostKey);
    if (existing) {
      if (scope.defsEl && existing.filterEl.parentNode !== scope.defsEl) {
        scope.defsEl.appendChild(existing.filterEl);
      }
      scope.rimBoostProxyPool.delete(boostKey);
      scope.rimBoostProxyPool.set(boostKey, existing);
      existing.refCount += 1;
      return { entry: existing, poolHit: true };
    }

    this.rimBoostProxySeq += 1;
    const filterId = scope.isShadow
      ? `${this.engineId}-${scope.scopeId}-rb${this.rimBoostProxySeq}`
      : `${this.engineId}-rb${this.rimBoostProxySeq}`;

    // Single-primitive (0 extra blur passes!) calibrated live rim boost transforming Branch-A
    // frosted backdrop output directly into Soft Glass Branch-B background-adaptive luminous rim.
    const filterEl = createSvgElement(this.doc, 'filter', {
      id: filterId,
      filterUnits: 'objectBoundingBox',
      primitiveUnits: 'userSpaceOnUse',
      x: '0',
      y: '0',
      width: '1',
      height: '1',
      'color-interpolation-filters': 'sRGB',
    });
    const rimExtraGain = params.rimIntensity > 1 ? params.rimIntensity : 1;
    const relSat = clamp(1 + (params.rimSaturation - 1) * 0.28, 0.8, 1.4);
    const relBrightness = clamp(params.rimBrightness * 1.18 * rimExtraGain, 0.8, 2.2);
    const relLift = clamp(params.rimLift * 0.56 * rimExtraGain, 0, 0.16);
    const alphaScale = clamp(params.rimIntensity, 0, 1);
    filterEl.appendChild(
      createSvgElement(this.doc, 'feColorMatrix', {
        in: 'SourceGraphic',
        type: 'matrix',
        values: buildFusedRimColorMatrixValues(relSat, relBrightness, relLift, alphaScale),
        result: 'rb_out',
      })
    );
    if (scope.defsEl) {
      scope.defsEl.appendChild(filterEl);
    }

    const created: FilterPoolEntry = {
      poolKey: boostKey,
      filterId,
      filterEl,
      meta: {
        quantizedWidth: 0,
        quantizedHeight: 0,
        displacementActive: false,
        chromaticDispersionActive: false,
        rimActive: true,
        bloomActive: false,
        blueNoiseActive: false,
        usedSdfMaps: false,
        cacheHit: false,
      },
      refCount: 1,
    };
    scope.rimBoostProxyPool.set(boostKey, created);
    this.evictWarmRimBoostEntries(scope, MAX_RESIZE_PROXY_POOL_ENTRIES);
    return { entry: created, poolHit: false };
  }

  private teardownLiveRimProxyOverlay(
    record: SurfaceRecord,
    scope?: TreeScopeContainer
  ): void {
    record.liveRimProxyActive = false;
    record.rimProxyMode = 'none';
    record.rimProxyMaskKey = '';
    record.element.removeAttribute('data-apogee-glass-rim-proxy-active');
    if (record.rimProxyEl) {
      record.rimProxyEl.remove();
      record.rimProxyEl = null;
    }
    if (record.specProxyEl) {
      record.specProxyEl.remove();
      record.specProxyEl = null;
    }
    this.releaseRimBoostEntry(record, scope);
  }

  private syncLiveRimProxyOverlay(
    record: SurfaceRecord,
    scope: TreeScopeContainer,
    params: SoftGlassParams,
    width: number,
    height: number
  ): boolean {
    const rimEnabled =
      !record.options.disableRim &&
      params.rimIntensity > 0.005 &&
      params.rimWidth > 0.02;
    const parent = record.element.parentNode;
    if (!rimEnabled || !parent || width < 2 || height < 2) {
      this.teardownLiveRimProxyOverlay(record, scope);
      return false;
    }

    const shape = record.options.shape;
    const oe = resolveOpenEdges(shape);
    const isLeafPlate = record.element.getAttribute('data-apogee-glass-plate') === '1';
    const isClosedRectLeaf = shape.kind === 'rect' && !oe.any && isLeafPlate;
    const isOpenEdgeSurface =
      shape.kind === 'l-panel' || (shape.kind === 'rect' && oe.any);

    if (!isClosedRectLeaf && !isOpenEdgeSurface) {
      this.teardownLiveRimProxyOverlay(record, scope);
      return false;
    }

    if (isClosedRectLeaf) {
      // Strictly cache-only lookup during live resize: guaranteed 0 toDataURL() encodes!
      const masks = this.cache.getNineSliceRimProxyMasks(
        {
          cornerRadius: params.cornerRadius,
          squircleExponent: params.squircleExponent,
          rimWidth: params.rimWidth,
          rimInnerHaloWidth: params.rimInnerHaloWidth,
          rimDirectionalAngle: params.rimDirectionalAngle,
          rimDirectionalBias: params.rimDirectionalBias,
          dilateOuterEdge: record.options.applySquircleClip,
        },
        { cacheOnly: true }
      );
      if (!masks || !masks.rimUrl) {
        this.teardownLiveRimProxyOverlay(record, scope);
        return false;
      }

      const prevBoost = record.activeRimBoostEntry;
      const acquired = this.acquireRimBoostProxyEntry(scope, params);
      if (prevBoost && prevBoost !== acquired.entry) {
        prevBoost.refCount = Math.max(0, prevBoost.refCount - 1);
        this.detachEntryIfUnused(prevBoost);
        this.evictWarmRimBoostEntries(scope, MAX_RESIZE_PROXY_POOL_ENTRIES);
      } else if (prevBoost === acquired.entry) {
        acquired.entry.refCount = Math.max(1, acquired.entry.refCount - 1);
      }
      record.activeRimBoostEntry = acquired.entry;

      if (!record.rimProxyEl || record.rimProxyMode !== 'nine-slice') {
        if (record.rimProxyEl) record.rimProxyEl.remove();
        if (record.specProxyEl) {
          record.specProxyEl.remove();
          record.specProxyEl = null;
        }
        const rimEl = this.doc.createElement('div');
        rimEl.setAttribute('data-apogee-owned', '1');
        rimEl.setAttribute('data-apogee-glass-rim-proxy', '1');
        rimEl.setAttribute('aria-hidden', 'true');
        rimEl.style.setProperty('position', 'absolute');
        rimEl.style.setProperty('inset', '0');
        rimEl.style.setProperty('z-index', '-2');
        rimEl.style.setProperty('pointer-events', 'none');
        rimEl.style.setProperty('background-color', 'rgba(255, 255, 255, 0.002)');
        record.rimProxyEl = rimEl;
        record.rimProxyMode = 'nine-slice';
        record.rimProxyMaskKey = '';
      }

      const rimEl = record.rimProxyEl;
      const radiusVal = record.element.style.getPropertyValue('border-radius');
      const clipVal = record.element.style.getPropertyValue('clip-path');
      const boostUrl = `url(#${acquired.entry.filterId})`;
      const maskKey = `${masks.rimUrl}|${masks.specUrl}|${masks.slicePx}|${radiusVal}|${clipVal}|${boostUrl}|${fmt(params.rimSpecularBoost, 3)}`;

      if (record.rimProxyMaskKey !== maskKey) {
        record.rimProxyMaskKey = maskKey;
        if (radiusVal) rimEl.style.setProperty('border-radius', radiusVal);
        else rimEl.style.removeProperty('border-radius');
        if (clipVal) rimEl.style.setProperty('clip-path', clipVal);
        else rimEl.style.removeProperty('clip-path');
        rimEl.style.setProperty('backdrop-filter', boostUrl);
        rimEl.style.setProperty('-webkit-backdrop-filter', boostUrl);
        rimEl.style.setProperty('-webkit-mask-box-image-source', `url("${masks.rimUrl}")`);
        rimEl.style.setProperty('-webkit-mask-box-image-slice', `${masks.slicePx} fill`);
        rimEl.style.setProperty('-webkit-mask-box-image-width', `${masks.slicePx}px`);
        rimEl.style.setProperty('-webkit-mask-box-image-repeat', 'stretch');
      }

      if (rimEl.parentNode !== parent || rimEl.previousSibling !== record.element) {
        record.element.after(rimEl);
      }

      const specActive = params.rimSpecularBoost > 0.005 && Boolean(masks.specUrl);
      if (specActive) {
        if (!record.specProxyEl) {
          const specEl = this.doc.createElement('div');
          specEl.setAttribute('data-apogee-owned', '1');
          specEl.setAttribute('data-apogee-glass-spec-proxy', '1');
          specEl.setAttribute('aria-hidden', 'true');
          specEl.style.setProperty('position', 'absolute');
          specEl.style.setProperty('inset', '0');
          specEl.style.setProperty('z-index', '-2');
          specEl.style.setProperty('pointer-events', 'none');
          record.specProxyEl = specEl;
        }
        const specEl = record.specProxyEl;
        if (radiusVal) specEl.style.setProperty('border-radius', radiusVal);
        else specEl.style.removeProperty('border-radius');
        if (clipVal) specEl.style.setProperty('clip-path', clipVal);
        else specEl.style.removeProperty('clip-path');
        const specOpacity = clamp(params.rimSpecularBoost, 0, 1);
        specEl.style.setProperty(
          'background-color',
          `rgba(255, 255, 255, ${fmt(specOpacity, 3)})`
        );
        specEl.style.setProperty('-webkit-mask-box-image-source', `url("${masks.specUrl}")`);
        specEl.style.setProperty('-webkit-mask-box-image-slice', `${masks.slicePx} fill`);
        specEl.style.setProperty('-webkit-mask-box-image-width', `${masks.slicePx}px`);
        specEl.style.setProperty('-webkit-mask-box-image-repeat', 'stretch');
        if (specEl.parentNode !== parent || specEl.previousSibling !== rimEl) {
          rimEl.after(specEl);
        }
      } else if (record.specProxyEl) {
        record.specProxyEl.remove();
        record.specProxyEl = null;
      }

      record.liveRimProxyActive = true;
      if (record.element.getAttribute('data-apogee-glass-rim-proxy-active') !== '1') {
        record.element.setAttribute('data-apogee-glass-rim-proxy-active', '1');
      }
      return true;
    }

    // Open-edge L-panel / collapsed topbar / sidebar-only interior seam ribbon (0 PNGs, pure vector clip-path)
    const rimRibbonPath = buildOpenEdgeRibbonPathData(
      width,
      height,
      params.cornerRadius,
      params.squircleExponent,
      shape,
      Math.max(1.8, params.rimWidth * 1.15)
    );
    if (!rimRibbonPath) {
      this.teardownLiveRimProxyOverlay(record, scope);
      return false;
    }

    const prevBoost = record.activeRimBoostEntry;
    const acquired = this.acquireRimBoostProxyEntry(scope, params);
    if (prevBoost && prevBoost !== acquired.entry) {
      prevBoost.refCount = Math.max(0, prevBoost.refCount - 1);
      this.detachEntryIfUnused(prevBoost);
      this.evictWarmRimBoostEntries(scope, MAX_RESIZE_PROXY_POOL_ENTRIES);
    } else if (prevBoost === acquired.entry) {
      acquired.entry.refCount = Math.max(1, acquired.entry.refCount - 1);
    }
    record.activeRimBoostEntry = acquired.entry;

    const syncBoxGeometry = (target: HTMLDivElement): void => {
      const srcStyle = record.element.style;
      target.style.setProperty('position', srcStyle.getPropertyValue('position') || 'fixed');
      target.style.setProperty('top', srcStyle.getPropertyValue('top') || '0px');
      target.style.setProperty('left', srcStyle.getPropertyValue('left') || '0px');
      const rightVal = srcStyle.getPropertyValue('right');
      const bottomVal = srcStyle.getPropertyValue('bottom');
      if (rightVal) target.style.setProperty('right', rightVal);
      else target.style.removeProperty('right');
      if (bottomVal) target.style.setProperty('bottom', bottomVal);
      else target.style.removeProperty('bottom');
      target.style.setProperty('width', srcStyle.getPropertyValue('width') || `${fmt(width, 2)}px`);
      target.style.setProperty('height', srcStyle.getPropertyValue('height') || `${fmt(height, 2)}px`);
      target.style.setProperty('z-index', srcStyle.getPropertyValue('z-index') || '-1');
    };

    if (!record.rimProxyEl || record.rimProxyMode !== 'open-edge-ribbon') {
      if (record.rimProxyEl) record.rimProxyEl.remove();
      if (record.specProxyEl) {
        record.specProxyEl.remove();
        record.specProxyEl = null;
      }
      const rimEl = this.doc.createElement('div');
      rimEl.setAttribute('data-apogee-owned', '1');
      rimEl.setAttribute('data-apogee-glass-rim-proxy', '1');
      rimEl.setAttribute('aria-hidden', 'true');
      rimEl.style.setProperty('pointer-events', 'none');
      rimEl.style.setProperty('background-color', 'rgba(255, 255, 255, 0.002)');
      record.rimProxyEl = rimEl;
      record.rimProxyMode = 'open-edge-ribbon';
      record.rimProxyMaskKey = '';
    }

    const rimEl = record.rimProxyEl;
    syncBoxGeometry(rimEl);
    const boostUrl = `url(#${acquired.entry.filterId})`;
    rimEl.style.setProperty('backdrop-filter', boostUrl);
    rimEl.style.setProperty('-webkit-backdrop-filter', boostUrl);
    rimEl.style.setProperty('clip-path', `path("${rimRibbonPath}")`);
    if (rimEl.parentNode !== parent || rimEl.previousSibling !== record.element) {
      record.element.after(rimEl);
    }

    const specActive = params.rimSpecularBoost > 0.005;
    if (specActive) {
      const specRibbonPath = buildOpenEdgeRibbonPathData(
        width,
        height,
        params.cornerRadius,
        params.squircleExponent,
        shape,
        Math.max(1.0, params.rimWidth * 0.65)
      );
      if (specRibbonPath) {
        if (!record.specProxyEl) {
          const specEl = this.doc.createElement('div');
          specEl.setAttribute('data-apogee-owned', '1');
          specEl.setAttribute('data-apogee-glass-spec-proxy', '1');
          specEl.setAttribute('aria-hidden', 'true');
          specEl.style.setProperty('pointer-events', 'none');
          record.specProxyEl = specEl;
        }
        const specEl = record.specProxyEl;
        syncBoxGeometry(specEl);
        specEl.style.setProperty(
          'background-color',
          `rgba(255, 255, 255, ${fmt(clamp(params.rimSpecularBoost * 0.45, 0, 1), 3)})`
        );
        specEl.style.setProperty('clip-path', `path("${specRibbonPath}")`);
        if (specEl.parentNode !== parent || specEl.previousSibling !== rimEl) {
          rimEl.after(specEl);
        }
      } else if (record.specProxyEl) {
        record.specProxyEl.remove();
        record.specProxyEl = null;
      }
    } else if (record.specProxyEl) {
      record.specProxyEl.remove();
      record.specProxyEl = null;
    }

    record.liveRimProxyActive = true;
    if (record.element.getAttribute('data-apogee-glass-rim-proxy-active') !== '1') {
      record.element.setAttribute('data-apogee-glass-rim-proxy-active', '1');
    }
    return true;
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

  private evictWarmProxyEntries(scope: TreeScopeContainer, maxAllowed: number): void {
    if (scope.resizeProxyPool.size <= maxAllowed) {
      return;
    }
    for (const [key, entry] of scope.resizeProxyPool.entries()) {
      if (scope.resizeProxyPool.size <= maxAllowed) {
        break;
      }
      if (entry.refCount <= 0) {
        scope.resizeProxyPool.delete(key);
        if (entry.filterEl.parentNode) {
          entry.filterEl.parentNode.removeChild(entry.filterEl);
        }
      }
    }
  }

  private acquireResizeProxyEntry(
    scope: TreeScopeContainer,
    params: SoftGlassParams
  ): { entry: FilterPoolEntry; poolHit: boolean } {
    const proxyKey = buildResizeProxyKey(params);
    const existing = scope.resizeProxyPool.get(proxyKey);
    if (existing) {
      if (scope.defsEl && existing.filterEl.parentNode !== scope.defsEl) {
        scope.defsEl.appendChild(existing.filterEl);
      }
      scope.resizeProxyPool.delete(proxyKey);
      scope.resizeProxyPool.set(proxyKey, existing);
      existing.refCount += 1;
      return { entry: existing, poolHit: true };
    }

    this.resizeProxySeq += 1;
    const filterId = scope.isShadow
      ? `${this.engineId}-${scope.scopeId}-rp${this.resizeProxySeq}`
      : `${this.engineId}-rp${this.resizeProxySeq}`;

    const built = this.buildResizeProxyFilterNode(filterId, params);
    if (scope.defsEl) {
      scope.defsEl.appendChild(built.filterEl);
    }

    const created: FilterPoolEntry = {
      poolKey: proxyKey,
      filterId,
      filterEl: built.filterEl,
      meta: built.meta,
      refCount: 1,
    };
    scope.resizeProxyPool.set(proxyKey, created);
    this.evictWarmProxyEntries(scope, MAX_RESIZE_PROXY_POOL_ENTRIES);
    return { entry: created, poolHit: false };
  }

  /**
   * Builds a shared, size-independent (`filterUnits="objectBoundingBox"`,
   * `primitiveUnits="userSpaceOnUse"`) Soft Glass Branch A interior SVG `<filter>`
   * (~8-11 primitives, 0 SDF `<feImage>` PNGs, 0 `toDataURL` calls) for 180 FPS dynamic resizing.
   */
  private buildResizeProxyFilterNode(
    filterId: string,
    params: SoftGlassParams
  ): { filterEl: SVGElement; meta: BuiltFilterMetadata } {
    const colorSpace = params.linearLight ? 'linearRGB' : 'sRGB';
    const srgbChildSpace = params.linearLight ? 'sRGB' : undefined;

    const filterEl = createSvgElement(this.doc, 'filter', {
      id: filterId,
      filterUnits: 'objectBoundingBox',
      primitiveUnits: 'userSpaceOnUse',
      x: '0',
      y: '0',
      width: '1',
      height: '1',
      'color-interpolation-filters': colorSpace,
    });

    const ambientActive =
      params.ambientScatterMix > 0.005 && params.ambientScatterRadius > 0.5;
    const bloomActive = params.bloomStrength > 0.01;
    let currentRef = 'SourceGraphic';

    if (params.blurRadius > 0.01) {
      filterEl.appendChild(
        createSvgElement(this.doc, 'feGaussianBlur', {
          in: currentRef,
          stdDeviation: fmt(params.blurRadius, 3),
          edgeMode: 'duplicate',
          result: 'a_blur',
        })
      );
      currentRef = 'a_blur';
    }

    if (ambientActive) {
      filterEl.appendChild(
        createSvgElement(this.doc, 'feGaussianBlur', {
          in: 'SourceGraphic',
          stdDeviation: fmt(params.ambientScatterRadius, 3),
          edgeMode: 'duplicate',
          'color-interpolation-filters': 'linearRGB',
          result: 'a_wide_lin',
        })
      );
    }

    const preFrostLift = clamp(params.frostLift * 0.44, 0, 0.25);
    if (preFrostLift > 0.001) {
      const frostLut = buildFrostLiftTableValues(preFrostLift, params.frostGamma);
      const frostTransfer = createSvgElement(this.doc, 'feComponentTransfer', {
        in: currentRef,
        'color-interpolation-filters': srgbChildSpace,
        result: 'a_frost_pre',
      });
      frostTransfer.appendChild(createSvgElement(this.doc, 'feFuncR', { type: 'table', tableValues: frostLut }));
      frostTransfer.appendChild(createSvgElement(this.doc, 'feFuncG', { type: 'table', tableValues: frostLut }));
      frostTransfer.appendChild(createSvgElement(this.doc, 'feFuncB', { type: 'table', tableValues: frostLut }));
      frostTransfer.appendChild(createSvgElement(this.doc, 'feFuncA', { type: 'identity' }));
      filterEl.appendChild(frostTransfer);
      currentRef = 'a_frost_pre';
    }

    const m = ambientActive ? clamp(params.ambientScatterMix, 0, 0.92) : 0;
    const wDepth = 0.77;
    const mMul = m * wDepth;
    const T = 0.7677 * params.brightness * params.contrast;
    const c0 =
      params.frostLift * 0.52 * params.brightness + 0.125 * (1 - params.contrast);

    if (ambientActive) {
      const packScale = 0.68;
      filterEl.appendChild(
        createSvgElement(this.doc, 'feColorMatrix', {
          in: currentRef,
          type: 'matrix',
          values: buildScaledSaturateOffsetMatrixValues(params.saturation, packScale, 0),
          'color-interpolation-filters': srgbChildSpace,
          result: 'a_packed',
        })
      );
      const cPW = T * mMul;
      const cP = T * (1 - mMul);
      const cW = 0.165 * m * params.brightness;
      const k1 = cPW / packScale;
      const k2 = cP / packScale;
      const k3 = cW;
      const k4 = c0;
      filterEl.appendChild(
        createSvgElement(this.doc, 'feComposite', {
          in: 'a_packed',
          in2: 'a_wide_lin',
          operator: 'arithmetic',
          k1: fmt(k1, 4),
          k2: fmt(k2, 4),
          k3: fmt(k3, 4),
          k4: fmt(k4, 4),
          'color-interpolation-filters': srgbChildSpace,
          result: 'a_transmittance',
        })
      );
      currentRef = 'a_transmittance';
      if (k1 + k2 + k3 + k4 < 0.999) {
        filterEl.appendChild(
          createSvgElement(this.doc, 'feColorMatrix', {
            in: currentRef,
            type: 'matrix',
            values: '1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 0 1',
            'color-interpolation-filters': srgbChildSpace,
            result: 'a_transmittance_opaque',
          })
        );
        currentRef = 'a_transmittance_opaque';
      }
    } else {
      filterEl.appendChild(
        createSvgElement(this.doc, 'feColorMatrix', {
          in: currentRef,
          type: 'matrix',
          values: buildScaledSaturateOffsetMatrixValues(params.saturation, T, c0),
          'color-interpolation-filters': srgbChildSpace,
          result: 'a_direct_tonal',
        })
      );
      currentRef = 'a_direct_tonal';
    }

    if (bloomActive) {
      const directBloomLut = buildSoftBloomLutTableValues(
        params.bloomStrength,
        params.bloomThreshold,
        params.linearLight
      );
      const directBloom = createSvgElement(this.doc, 'feComponentTransfer', {
        in: currentRef,
        result: 'a_bloom',
      });
      directBloom.appendChild(createSvgElement(this.doc, 'feFuncR', { type: 'table', tableValues: directBloomLut }));
      directBloom.appendChild(createSvgElement(this.doc, 'feFuncG', { type: 'table', tableValues: directBloomLut }));
      directBloom.appendChild(createSvgElement(this.doc, 'feFuncB', { type: 'table', tableValues: directBloomLut }));
      directBloom.appendChild(createSvgElement(this.doc, 'feFuncA', { type: 'identity' }));
      filterEl.appendChild(directBloom);
      currentRef = 'a_bloom';
    }

    if (params.tintOpacity > 0.001) {
      filterEl.appendChild(
        createSvgElement(this.doc, 'feFlood', {
          'flood-color': params.tintColor,
          'flood-opacity': fmt(clamp(params.tintOpacity, 0, 1), 4),
          'color-interpolation-filters': srgbChildSpace,
          result: 'a_tint_flood',
        })
      );
      filterEl.appendChild(
        createSvgElement(this.doc, 'feComposite', {
          in: 'a_tint_flood',
          in2: currentRef,
          operator: 'over',
          'color-interpolation-filters': srgbChildSpace,
          result: 'a_tinted',
        })
      );
      currentRef = 'a_tinted';
    }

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
          createSvgElement(this.doc, 'feTile', {
            in: 'd_noise_tile',
            'color-interpolation-filters': srgbChildSpace,
            result: 'd_noise_tiled',
          })
        );
        filterEl.appendChild(
          createSvgElement(this.doc, 'feComposite', {
            in: currentRef,
            in2: 'd_noise_tiled',
            operator: 'arithmetic',
            k1: '0',
            k2: '1',
            k3: fmt(s, 5),
            k4: fmt(-0.5 * s, 5),
            'color-interpolation-filters': srgbChildSpace,
            result: 'final_out',
          })
        );
        currentRef = 'final_out';
      }
    }

    if (filterEl.childNodes.length === 0) {
      filterEl.appendChild(
        createSvgElement(this.doc, 'feOffset', {
          in: 'SourceGraphic',
          dx: '0',
          dy: '0',
        })
      );
    }

    return {
      filterEl,
      meta: {
        quantizedWidth: 0,
        quantizedHeight: 0,
        displacementActive: false,
        chromaticDispersionActive: false,
        rimActive: false,
        bloomActive,
        blueNoiseActive,
        usedSdfMaps: false,
        cacheHit: false,
      },
    };
  }

  private acquirePoolEntry(
    scope: TreeScopeContainer,
    width: number,
    height: number,
    params: SoftGlassParams,
    options: ResolvedSurfaceOptions
  ): { entry: FilterPoolEntry; poolHit: boolean } {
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
    const existing = scope.filterPool.get(poolKey);
    if (existing) {
      if (scope.defsEl && existing.filterEl.parentNode !== scope.defsEl) {
        scope.defsEl.appendChild(existing.filterEl);
      }
      // Refresh LRU recency without mutating <defs> DOM when already connected
      scope.filterPool.delete(poolKey);
      scope.filterPool.set(poolKey, existing);
      existing.refCount += 1;
      return { entry: existing, poolHit: true };
    }

    this.filterPoolSeq += 1;
    const filterId = scope.isShadow
      ? `${this.engineId}-${scope.scopeId}-p${this.filterPoolSeq}`
      : `${this.engineId}-p${this.filterPoolSeq}`;

    // When quantizeFilterPool is enabled, expand the filter primitive box by half the
    // quantization step so every surface rounding into (qW, qH) is 100% covered with zero
    // right/bottom transparent sliver while sharing a single cached <filter> subtree!
    const halfStep =
      options.quantizeFilterPool && options.sizeQuantization > 1
        ? Math.ceil(options.sizeQuantization * 0.5)
        : 0;
    const filterW = options.quantizeFilterPool && qW >= 2 ? qW + halfStep : width;
    const filterH = options.quantizeFilterPool && qH >= 2 ? qH + halfStep : height;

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
      refCount: 1,
    };
    scope.filterPool.set(poolKey, created);
    this.evictWarmPoolEntries(scope, MAX_FILTER_POOL_ENTRIES);
    return { entry: created, poolHit: false };
  }

  private rebuildSurface(record: SurfaceRecord): void {
    const nextScopeRoot = resolveTreeScope(record.element, this.doc);
    if (nextScopeRoot !== record.treeScope) {
      const oldScope = this.scopes.get(record.treeScope);
      if (oldScope) {
        this.releasePoolEntry(record, oldScope);
        this.releaseProxyEntry(record, oldScope);
        this.teardownLiveRimProxyOverlay(record, oldScope);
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

    // 4. Viewport culling, live-resize proxy fast-path, or per-TreeScope full <filter> acquisition
    let filterId = 'culled';
    let sharedRefCount = 0;
    let proxyActive = false;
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
    };

    if (record.culledByViewport) {
      this.cancelResizeSettle(record);
      record.liveResizeProxyActive = false;
      this.releasePoolEntry(record, scope);
      this.releaseProxyEntry(record, scope);
      this.teardownLiveRimProxyOverlay(record, scope);
      record.element.removeAttribute('data-apogee-glass-resizing');
      record.element.style.setProperty('backdrop-filter', 'none');
      record.element.style.setProperty('-webkit-backdrop-filter', 'none');
    } else if (record.liveResizeProxyActive && width >= 2 && height >= 2) {
      this.releasePoolEntry(record, scope);
      const prevProxy = record.activeProxyEntry;
      const acquired = this.acquireResizeProxyEntry(scope, params);
      if (prevProxy && prevProxy !== acquired.entry) {
        prevProxy.refCount = Math.max(0, prevProxy.refCount - 1);
        this.detachEntryIfUnused(prevProxy);
        this.evictWarmProxyEntries(scope, MAX_RESIZE_PROXY_POOL_ENTRIES);
      } else if (prevProxy === acquired.entry) {
        acquired.entry.refCount = Math.max(1, acquired.entry.refCount - 1);
      }
      record.activeProxyEntry = acquired.entry;

      proxyActive = true;
      filterId = acquired.entry.filterId;
      sharedRefCount = acquired.entry.refCount;
      meta = {
        ...acquired.entry.meta,
        quantizedWidth: qW,
        quantizedHeight: qH,
        cacheHit: acquired.poolHit,
      };

      if (record.element.getAttribute('data-apogee-glass-resizing') !== '1') {
        record.element.setAttribute('data-apogee-glass-resizing', '1');
      }
      const filterUrl = `url(#${filterId})`;
      if (record.element.style.getPropertyValue('backdrop-filter') !== filterUrl) {
        record.element.style.setProperty('backdrop-filter', filterUrl);
        record.element.style.setProperty('-webkit-backdrop-filter', filterUrl);
      }
      const liveRimMounted = this.syncLiveRimProxyOverlay(
        record,
        scope,
        params,
        width,
        height
      );
      if (liveRimMounted) {
        meta.rimActive = true;
      }
    } else {
      this.releaseProxyEntry(record, scope);
      this.teardownLiveRimProxyOverlay(record, scope);
      record.element.removeAttribute('data-apogee-glass-resizing');

      const prevEntry = record.activePoolEntry;
      const acquired = this.acquirePoolEntry(
        scope,
        width,
        height,
        params,
        record.options
      );
      if (prevEntry && prevEntry !== acquired.entry) {
        prevEntry.refCount = Math.max(0, prevEntry.refCount - 1);
        this.detachEntryIfUnused(prevEntry);
        this.evictWarmPoolEntries(scope, MAX_FILTER_POOL_ENTRIES);
      } else if (prevEntry === acquired.entry) {
        // Balance acquirePoolEntry increment when re-binding identical poolKey
        acquired.entry.refCount = Math.max(1, acquired.entry.refCount - 1);
      }
      record.activePoolEntry = acquired.entry;
      if (width >= 2 && height >= 2) {
        record.hasBuiltFullFilter = true;
        // Pre-warm the size-independent 9-slice SDF rim/spec mask pair once per unique
        // cornerRadius at rest so live-resize frames stay strictly 0 toDataURL() encodes.
        if (
          !record.options.disableRim &&
          params.rimIntensity > 0.005 &&
          params.rimWidth > 0.02 &&
          record.options.shape.kind === 'rect' &&
          !resolveOpenEdges(record.options.shape).any &&
          record.element.getAttribute('data-apogee-glass-plate') === '1'
        ) {
          this.cache.getNineSliceRimProxyMasks({
            cornerRadius: params.cornerRadius,
            squircleExponent: params.squircleExponent,
            rimWidth: params.rimWidth,
            rimInnerHaloWidth: params.rimInnerHaloWidth,
            rimDirectionalAngle: params.rimDirectionalAngle,
            rimDirectionalBias: params.rimDirectionalBias,
            dilateOuterEdge: record.options.applySquircleClip,
          });
        }
      }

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
      culledByViewport: record.culledByViewport,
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
      liveResizeProxyActive: proxyActive,
      liveRimProxyActive: record.liveRimProxyActive,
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
        },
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

    const ambientActive =
      params.ambientScatterMix > 0.005 && params.ambientScatterRadius > 0.5;
    const bloomActive = params.bloomStrength > 0.01;
    const rimActive =
      !options.disableRim &&
      params.rimIntensity > 0.005 &&
      (params.rimWidth > 0.02 || params.rimInnerHaloWidth > 0.05);

    const rimLensGeom = computeEffectiveRimLensing(
      qW,
      qH,
      params.rimInwardShift,
      params.rimLensingBlur,
      options.shape
    );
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
      qW,
      qH,
      params.refractionStrength,
      params.chromaticDispersion,
      options.shape
    );
    const displacementActive =
      !options.disableDisplacement &&
      effectiveScale > 0.05 &&
      params.bevelWidth > 0.25;
    const isGpuRefract =
      displacementActive && options.refractionMode === 'gpu';
    const isDispRefract =
      displacementActive && options.refractionMode === 'displacement';

    // Opaque guard margin kept alive through post-blur feDisplacementMap ('displacement' mode).
    // In 'gpu' mode, all feOffset taps execute upstream on 'SourceGraphic' BEFORE any blur
    // so 0 feOffset nodes exist downstream of any feGaussianBlur (0 Skia CTM cache misses!).
    const padRefract = isDispRefract
      ? Math.min(
          160,
          Math.ceil(effectiveScale * 0.5 + params.chromaticDispersion * 1.5 + 8)
        )
      : 0;
    const rawPadBlur =
      params.blurRadius > 0.01
        ? Math.min(
            360,
            Math.max(padRefract, Math.ceil(params.blurRadius * 2.5))
          )
        : padRefract;
    const padBlur = isGpuRefract ? Math.max(16, rawPadBlur) : rawPadBlur;
    // Chromium SkiaRenderer binds backdrop-filter SourceGraphic at (0, 0, W, H) with kMirror,
    // so padAmbient = 0 is bit-exact while cutting linearRGB wide-blur area by 5.1x-6.65x!
    const padAmbient = 0;
    const padLocalRim =
      rimActive && params.rimSampleBlur > 0.05
        ? Math.min(360, Math.ceil(params.rimSampleBlur * 2.5))
        : 0;
    const padRim = Math.max(
      padLocalRim,
      rimLensingActive ? rimLensGeom.padRimLens : 0
    );
    const pad = Math.max(padBlur, padAmbient, padRim, padRefract);

    const filterEl = createSvgElement(this.doc, 'filter', {
      id: filterId,
      filterUnits: 'userSpaceOnUse',
      primitiveUnits: 'userSpaceOnUse',
      x: String(-pad),
      y: String(-pad),
      width: String(ceilW + pad * 2),
      height: String(ceilH + pad * 2),
      'color-interpolation-filters': colorSpace,
    });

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

    // -------------------------------------------------------------------------
    // BRANCH A: Creamy Vibrancy Interior (with exact per-primitive subregion crops)
    // -------------------------------------------------------------------------

    // A1. Isolated-Shell Tight-BBox 8-Octant Leaf `<feMerge>` GPU Refraction
    //     ('gpu' mode: EVERY `<feOffset>` reads leaf `'SourceGraphic'` directly — 0 intermediate
    //     or post-blur `feOffset`s, 0 `feColorMatrix` wrappers, ~88% less pixel area per tap,
    //     isolated blur per shell so Shell 2 outer shift never smears into mid-bevel!)
    //     OR Standard Primary Creamy Blur ('displacement' / no-refraction mode).
    let chromaticDispersionActive = false;

    if (isGpuRefract) {
      chromaticDispersionActive = params.chromaticDispersion > 0.05;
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

      // Interior unrefracted blur baseline (output cropped to card box; Skia reads kMirror surround)
      let intBlurRef = 'SourceGraphic';
      if (params.blurRadius > 0.01) {
        filterEl.appendChild(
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
        );
        intBlurRef = 'a_blur_int';
      }

      // Cascade ascending undiluted GPU shells (1..4): leaf-octant feMerge -> isolated blur (cropped output) -> IN gpm_K OVER prev
      currentRef = intBlurRef;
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
    } else if (params.blurRadius > 0.01) {
      filterEl.appendChild(
        createSvgElement(this.doc, 'feGaussianBlur', {
          in: currentRef,
          x: String(-padBlur),
          y: String(-padBlur),
          width: String(ceilW + padBlur * 2),
          height: String(ceilH + padBlur * 2),
          stdDeviation: fmt(params.blurRadius, 3),
          edgeMode: 'duplicate',
          result: 'a_blur',
        })
      );
      currentRef = 'a_blur';
    }

    // A2. Legacy SVG `feDisplacementMap` Post-Blur Refraction ('displacement' mode only)
    //     Runs BEFORE pre-lift packing so packing always crops directly to (0, 0, ceilW, ceilH)!
    if (isDispRefract) {
      const dispLookup = this.cache.getDisplacementMap({
        width: qW,
        height: qH,
        cornerRadius: params.cornerRadius,
        squircleExponent: params.squircleExponent,
        bevelWidth: params.bevelWidth,
        effectiveScale,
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

      const rawDispResult = 'a_refract_raw';
      if (params.chromaticDispersion > 0.05) {
        chromaticDispersionActive = true;
        const sG = effectiveScale;
        const delta = params.chromaticDispersion * 1.5;
        const sR = Math.max(0, sG + delta);
        const sB = Math.max(0, sG - delta);

        filterEl.appendChild(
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
        filterEl.appendChild(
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
        filterEl.appendChild(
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

        filterEl.appendChild(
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
        );
        filterEl.appendChild(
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
        );
        filterEl.appendChild(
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
        );

        filterEl.appendChild(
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
        );
        filterEl.appendChild(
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
        );
      } else {
        filterEl.appendChild(
          createSvgElement(this.doc, 'feDisplacementMap', {
            in: currentRef,
            in2: 'sdf_disp_map',
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            scale: fmt(effectiveScale, 3),
            xChannelSelector: 'R',
            yChannelSelector: 'G',
            'color-interpolation-filters': srgbChildSpace,
            result: rawDispResult,
          })
        );
      }

      filterEl.appendChild(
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
      );
      filterEl.appendChild(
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
      );
      filterEl.appendChild(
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
      );
      currentRef = 'a_refract';
      currentCroppedToBox = true;
    }

    // A2.5. Shared LinearRGB Wide Irradiance Field (`a_wide_lin`, reused by Branch A & Branch B!)
    if (wideLinNeeded) {
      filterEl.appendChild(
        createSvgElement(this.doc, 'feGaussianBlur', {
          in: 'SourceGraphic',
          x: '0',
          y: '0',
          width: ceilWStr,
          height: ceilHStr,
          stdDeviation: fmt(params.ambientScatterRadius, 3),
          edgeMode: 'duplicate',
          'color-interpolation-filters': 'linearRGB',
          result: 'a_wide_lin',
        })
      );
    }

    // A2.8. Pre-Saturation Nonlinear Shadow Frost Lift LUT: x + preLift * (1 - x)^frostGamma
    //       Running the nonlinear dark-floor component BEFORE saturation keeps neutral deep
    //       shadows velvety while preserving pure chroma (zero milky blue wash on vivid greens/reds!).
    const preFrostLift = clamp(params.frostLift * 0.44, 0, 0.25);
    if (preFrostLift > 0.001) {
      const frostLut = buildFrostLiftTableValues(preFrostLift, params.frostGamma);
      const frostTransfer = createSvgElement(this.doc, 'feComponentTransfer', {
        in: currentRef,
        x: '0',
        y: '0',
        width: ceilWStr,
        height: ceilHStr,
        'color-interpolation-filters': srgbChildSpace,
        result: 'a_frost_pre',
      });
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
      );

      const cPW = T * mMul;
      const cP = T * (1 - mMul);
      const cW = 0.165 * m * params.brightness;
      const k1 = cPW / packScale;
      const k2 = cP / packScale;
      const k3 = cW;
      const k4 = c0;

      filterEl.appendChild(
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
      );
      currentRef = 'a_transmittance';
      currentCroppedToBox = true;

      if (k1 + k2 + k3 + k4 < 0.999) {
        filterEl.appendChild(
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
        const directBloom = createSvgElement(this.doc, 'feComponentTransfer', {
          in: currentRef,
          x: '0',
          y: '0',
          width: ceilWStr,
          height: ceilHStr,
          result: 'a_bloom',
        });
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
        const hiExtract = createSvgElement(this.doc, 'feComponentTransfer', {
          in: currentRef,
          x: '0',
          y: '0',
          width: ceilWStr,
          height: ceilHStr,
          result: 'a_bloom_hi',
        });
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
        );

        filterEl.appendChild(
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
        );
        currentRef = 'a_bloom';
        currentCroppedToBox = true;
      }
    }

    // A6. Subtle Interior Tint (perceptual sRGB source-over)
    if (params.tintOpacity > 0.001) {
      filterEl.appendChild(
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
      );
      filterEl.appendChild(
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
      );
      currentRef = 'a_tinted';
      currentCroppedToBox = true;
    }

    // -------------------------------------------------------------------------
    // BRANCH B: Background-Adaptive Grazing-Angle Caustic Lensed Luminous Rim
    // -------------------------------------------------------------------------
    if (rimActive) {
      let wIn = rimLensingActive ? clamp(params.rimLensingMix, 0, 1) : 0;
      let wWide = wideLinNeeded ? clamp(params.rimAmbientMix, 0, 1) : 0;
      const sumInWide = wIn + wWide;
      if (sumInWide > 1) {
        const inv = 1 / sumInWide;
        wIn *= inv;
        wWide *= inv;
      }
      const wLoc = Math.max(0, 1 - wIn - wWide);

      // B1. Localized lightly-blurred live backdrop sample cropped to (-padLocalRim..+padLocalRim)
      let localRimRef = 'SourceGraphic';
      if (params.rimSampleBlur > 0.05 && (wLoc > 0.002 || wIn > 0.005)) {
        filterEl.appendChild(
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
          })
        );
        localRimRef = 'b_rim_blur';
      }

      // B1.5. Pure-GPU Leaf-Octant Grazing-Angle Inward Lensing + One-Way Caustic `feBlend(lighten)`
      //       (0 post-blur `feOffset`s: leaf `feOffset(SourceGraphic)` -> `feMerge` -> 1 `feGaussianBlur`!)
      let causticRef: string | null = null;
      if (wIn > 0.005) {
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
        const pLens = rimLensGeom.padRimLens;
        const minLensX = -pLens;
        const minLensY = -pLens;
        const maxLensX = ceilW + pLens;
        const maxLensY = ceilH + pLens;
        const lX = String(minLensX);
        const lY = String(minLensY);
        const lW = String(ceilW + pLens * 2);
        const lH = String(ceilH + pLens * 2);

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

        let lensPreBlurRef = 'SourceGraphic';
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

        filterEl.appendChild(
          createSvgElement(this.doc, 'feGaussianBlur', {
            in: lensPreBlurRef,
            x: lX,
            y: lY,
            width: lW,
            height: lH,
            stdDeviation: fmt(rimLensGeom.effectiveLensBlur, 3),
            edgeMode: 'duplicate',
            'color-interpolation-filters': srgbChildSpace,
            result: 'b_rim_lensed',
          })
        );

        filterEl.appendChild(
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
      );

      // B3. Load precomputed SDF Rim Mask PNG (shape-aware) and clip lensed rim field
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
      });
      recordLookup(rimLookup.cacheHit);

      appendMaskImageOrTiles(
        filterEl,
        'b_rim_mask',
        rimLookup.url,
        rimLookup.tiles,
        srgbChildSpace
      );

      filterEl.appendChild(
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
      );

      // B4. True physical source-over rim composite onto Branch A
      filterEl.appendChild(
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
      );
      currentRef = 'ab_rim_merged';
      currentCroppedToBox = true;
    }

    // B5. Optional razor-thin directional specular sheen on the outermost chamfer
    if (
      !options.disableRim &&
      params.rimSpecularBoost > 0.005 &&
      params.rimWidth > 0.02
    ) {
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
      });
      recordLookup(specLookup.cacheHit);

      const floodOpacity = clamp(params.rimSpecularBoost, 0, 1);
      const specScale = params.rimSpecularBoost > 1 ? params.rimSpecularBoost : 1;

      appendMaskImageOrTiles(
        filterEl,
        'b_spec_mask',
        specLookup.url,
        specLookup.tiles,
        srgbChildSpace
      );
      filterEl.appendChild(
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
      );
      filterEl.appendChild(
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
      );
      filterEl.appendChild(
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
          createSvgElement(this.doc, 'feTile', {
            in: 'd_noise_tile',
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            'color-interpolation-filters': srgbChildSpace,
            result: 'd_noise_tiled',
          })
        );
        filterEl.appendChild(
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
        createSvgElement(this.doc, 'feOffset', {
          in: 'SourceGraphic',
          x: '0',
          y: '0',
          width: ceilWStr,
          height: ceilHStr,
          dx: '0',
          dy: '0',
        })
      );
    } else if (!currentCroppedToBox && pad > 0) {
      filterEl.appendChild(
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
      );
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
      },
    };
  }

  private disposeSurfaceRecord(record: SurfaceRecord): void {
    if (record.disposed) {
      return;
    }
    record.disposed = true;
    this.cancelPendingResize(record);
    this.cancelResizeSettle(record);
    record.liveResizeProxyActive = false;
    record.externalLiveResizePinned = false;

    if (record.observingResize && this.sharedResizeObserver) {
      try {
        this.sharedResizeObserver.unobserve(record.element);
      } catch {
        // Ignore already-detached element unobserve errors.
      }
      record.observingResize = false;
    }

    if (record.observingIntersection && this.intersectionObserver) {
      this.intersectionObserver.unobserve(record.element);
      record.observingIntersection = false;
    }

    const scope = this.scopes.get(record.treeScope);
    this.releasePoolEntry(record, scope);
    this.releaseProxyEntry(record, scope);
    this.teardownLiveRimProxyOverlay(record, scope);
    this.pointLight.detachSurface(record.element);

    record.element.removeAttribute('data-apogee-glass-resizing');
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
