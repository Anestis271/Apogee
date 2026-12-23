import {
  POINT_LIGHT_PRESETS,
  SOFT_GLASS_PRESETS,
  isPointLightPresetName,
  mergeSoftGlassParams,
  type FilterPoolStats,
  type PointLightOccluderRect,
  type PointLightPresetName,
  type PointLightStats,
  type SoftGlassParams,
  type SoftGlassPointLightConfig,
  type SoftGlassPresetName,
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
  SdfMapCache,
  type SdfMapEncodingMode,
  buildShapeClipPathData,
  getSharedDataUrlSdfCache,
  quantizeDimension,
} from './sdf-maps';
import {
  buildFilterPoolKey,
  buildSvgGlassFilterNode,
  clamp,
  computeParametricStructuralInfo,
  computeParametricStructuralKey,
  createSvgElement,
  fmt,
  resolveParametricPackDims,
  roundSubpixel,
  type BuiltFilterMetadata,
  type ParametricFilterController,
  type ResolvedSurfaceOptions,
} from './svg-filter-builder';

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
  /** Optional shared monotonic millisecond clock provider for lockstep dual-engine damping. */
  nowMs?: () => number;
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

function resolveIsBackdropPlate(el: HTMLElement, explicit?: boolean): boolean {
  return explicit !== undefined
    ? explicit
    : el.getAttribute('data-apogee-glass-plate') === '1';
}

function measureLocalElementSize(
  el: HTMLElement,
  isBackdropPlate?: boolean
): { width: number; height: number } {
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
    resolveIsBackdropPlate(el, isBackdropPlate) &&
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
      nowMs: options?.nowMs,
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
      isBackdropPlate: options?.isBackdropPlate,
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

    const measured = measureLocalElementSize(el, resolvedOptions.isBackdropPlate);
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
        let plateModeChanged = false;
        let nextIsPlate = resolveIsBackdropPlate(
          record.element,
          record.options.isBackdropPlate
        );
        if (patch.isBackdropPlate !== undefined) {
          const prevIsPlate = nextIsPlate;
          record.options.isBackdropPlate = patch.isBackdropPlate;
          nextIsPlate = resolveIsBackdropPlate(
            record.element,
            record.options.isBackdropPlate
          );
          if (prevIsPlate !== nextIsPlate) {
            plateModeChanged = true;
            record.antiCullBgChecked = false;
            if (nextIsPlate && record.appliedAntiCullBg) {
              restoreInlineProperty(
                record.element.style,
                'background-color',
                record.savedStyles.backgroundColor
              );
              record.appliedAntiCullBg = false;
            }
          }
        }
        if (patch.shape !== undefined) {
          record.options.shape = cloneShape(patch.shape);
          this.cancelPendingResize(record);
          const nextSize = measureLocalElementSize(record.element, record.options.isBackdropPlate);
          record.width = nextSize.width;
          record.height = nextSize.height;
        } else if (plateModeChanged && nextIsPlate && (record.width < 2 || record.height < 2)) {
          this.cancelPendingResize(record);
          const nextSize = measureLocalElementSize(record.element, record.options.isBackdropPlate);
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
          const nextSize = measureLocalElementSize(record.element, record.options.isBackdropPlate);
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
          const nextSize = measureLocalElementSize(record.element, record.options.isBackdropPlate);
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
        const nextSize = measureLocalElementSize(record.element, record.options.isBackdropPlate);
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
      const measured = measureLocalElementSize(record.element, record.options.isBackdropPlate);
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
      if (!resolveIsBackdropPlate(record.element, record.options.isBackdropPlate)) {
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
    return buildSvgGlassFilterNode(
      this.doc,
      this.cache,
      filterId,
      width,
      height,
      params,
      options,
      quantizedWidthOverride,
      quantizedHeightOverride
    );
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
