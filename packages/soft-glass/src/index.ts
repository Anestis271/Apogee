export * from './types';
export * from './color-parse';
export * from './color-themes';
export * from './cursor-damper';
export * from './optical-transport';
export * from './svg-glass-filter';
export {
  SmoothHeightController,
  attachSmoothHeight,
  observePostSmoothHeightResize,
  registerPostResizeBatchHook,
  type SmoothHeightClipMode,
  type SmoothHeightHandle,
  type SmoothHeightOptions,
} from './smooth-height';
export {
  DEFAULT_POINT_LIGHT_DODGE_Z_INDEX,
  DEFAULT_POINT_LIGHT_LOCAL_UNDERLAY_Z_INDEX,
  DEFAULT_POINT_LIGHT_OVERLAY_Z_INDEX,
  DEFAULT_POINT_LIGHT_ROOT_UNDERLAY_Z_INDEX,
  GlassPointLightEngine,
  buildColorLutBytes,
  type PointLightSurfaceDescriptor,
} from './point-light';
export {
  GPU_GLASS_CANVAS_ID,
  GpuGlassCompositor,
  STAGE_ELEMENT_ID,
  STAGE_FRAME_EVENT,
  clampGpuGlassSurfaceToBounds,
  computeCoverUvTransform,
  sameGpuSurfaceDescriptor,
  type CoverUvTransform,
  type GpuGlassCompositorOptions,
  type GpuScrollGroupUpdateOptions,
} from './gpu-glass-compositor';
export {
  SdfMapCache,
  buildHexagonPathData,
  buildShapeClipPathData,
  buildSquirclePathData,
  clearSoftGlassModuleCaches,
  computeEffectiveBevelWidth,
  computeEffectiveRimLensing,
  computeGpuShellRatios,
  computeMaxSafeRefractionScale,
  computeMinBarThickness,
  computeParametricMaskCap,
  computeParametricWedgeBucket,
  computeSquircleCornerSpan,
  evaluateHexagonSdf,
  evaluateShapeSdf,
  evaluateSquircleSdf,
  getBlueNoiseDataUrl,
  getPointLightNormalBuffer,
  getSharedDataUrlSdfCache,
  quantizeDimension,
  resolveHexagonGeometry,
  resolveHollowGeometry,
  resolveLPanelGeometry,
  resolveOpenEdges,
  resolveParametricLayoutMode,
  resolveParametricRect,
  serializeExcludeRectsKey,
  serializeShapeKey,
  type ClipSdfLookupResult,
  type ClipSdfMapParams,
  type DisplacementMapParams,
  type EffectiveRimLensingGeometry,
  type GpuOctantTapResult,
  type GpuRefractionLookupResult,
  type GpuRefractionMapParams,
  type GpuRefractionShellResult,
  type ParametricAxisAnchor,
  type ParametricGpuRefractionPackParams,
  type ParametricGpuRefractionPackResult,
  type ParametricGpuShellResult,
  type ParametricLayoutMode,
  type ParametricMaskPackResult,
  type ParametricMaskTileResult,
  type ParametricOctantTapResult,
  type ParametricRectSpec,
  type ParametricRimLensingPackParams,
  type ParametricRimLensingPackResult,
  type ParametricRimMaskPackParams,
  type ParametricSpecularMaskPackParams,
  type PointLightNormalBuffer,
  type PointLightNormalBufferParams,
  type ResolvedHexagonGeometry,
  type ResolvedHollowGeometry,
  type ResolvedLPanelGeometry,
  type ResolvedOpenEdges,
  type ResolvedParametricRect,
  type RimLensingLookupResult,
  type RimLensingMapParams,
  type RimMapParams,
  type SdfCacheLookupResult,
  type SdfCacheStats,
  type SdfEvalResult,
  type SdfMapEncodingMode,
  type SdfMaskTileResult,
  type SpecularMapParams,
} from './sdf-maps';

import { GpuGlassCompositor, type GpuScrollGroupUpdateOptions } from './gpu-glass-compositor';
import { SvgGlassFilterEngine } from './svg-glass-filter';
import type { SdfMapEncodingMode } from './sdf-maps';
import {
  POINT_LIGHT_PRESETS,
  SOFT_GLASS_PRESETS,
  isPointLightPresetName,
  mergeSoftGlassParams,
  type FilterPoolStats,
  type GpuGlassClipRect,
  type GpuGlassStats,
  type GpuGlassSurfaceDescriptor,
  type PointLightOccluderRect,
  type PointLightPresetName,
  type PointLightStats,
  type SoftGlassParams,
  type SoftGlassPointLightConfig,
  type SoftGlassPresetName,
  type SurfaceHandle,
  type SurfaceOptions,
} from './types';

export interface SoftGlassEngineOptions {
  preset?: SoftGlassPresetName;
  params?: Partial<SoftGlassParams>;
  pointLight?: Partial<SoftGlassPointLightConfig> | PointLightPresetName;
  sdfMapMode?: SdfMapEncodingMode;
  maxCacheEntries?: number;
  dodgeZIndex?: number;
  overlayZIndex?: number;
}

export interface GpuGlassLease {
  /** True when Tier-1 WebGL2 GPU Glass is active at acquisition time. */
  readonly active: boolean;
  /**
   * Idempotently releases this caller's GPU Glass ownership and unregisters its
   * availability callback. Disposes the underlying `GpuGlassCompositor` immediately
   * once no GPU Glass leases or legacy enables remain.
   */
  release(): void;
}

export class SoftGlassEngine {
  public readonly document: Document;
  public readonly svg: SvgGlassFilterEngine;

  private preset: SoftGlassPresetName;
  private params: SoftGlassParams;
  private gpuGlass: GpuGlassCompositor | null = null;
  private gpuAvailabilityListeners = new Map<symbol, (active: boolean) => void>();
  private gpuLegacyCallbacks = new Map<(active: boolean) => void, symbol>();
  private gpuSignalCleanups = new Set<() => void>();
  private gpuLeaseRefCount = 0;
  private gpuLegacyEnabled = false;
  private gpuEpoch = 0;
  private sharedClockSnapshot: number | null = null;
  private readonly sharedClock = (): number => this.sharedClockSnapshot ?? this.nowMs();
  private disposed = false;

  public constructor(doc?: Document, options: SoftGlassEngineOptions = {}) {
    const resolvedDoc = doc ?? (typeof document !== 'undefined' ? document : null);
    if (!resolvedDoc) {
      throw new Error('SoftGlassEngine requires a valid Document instance.');
    }
    this.document = resolvedDoc;
    this.preset = options.preset ?? 'soft-glass-default';
    this.params = mergeSoftGlassParams(this.preset, options.params);
    this.svg = new SvgGlassFilterEngine(this.document, {
      preset: this.preset,
      params: options.params,
      pointLight: options.pointLight ?? 'prism-sectoral',
      sdfMapMode: options.sdfMapMode,
      maxCacheEntries: options.maxCacheEntries,
      dodgeZIndex: options.dodgeZIndex,
      overlayZIndex: options.overlayZIndex,
      nowMs: this.sharedClock,
    });
  }

  public attachSurface(el: HTMLElement, options?: SurfaceOptions): SurfaceHandle {
    this.assertNotDisposed();
    return this.svg.attachSurface(el, options);
  }

  public getPreset(): SoftGlassPresetName {
    return this.preset;
  }

  public getParams(): SoftGlassParams {
    return { ...this.params };
  }

  public setPreset(preset: SoftGlassPresetName): void {
    this.assertNotDisposed();
    this.preset = preset;
    this.params = { ...SOFT_GLASS_PRESETS[preset] };
    this.svg.setPreset(preset);
    this.gpuGlass?.updateParams(this.params);
  }

  public updateParams(patch: Partial<SoftGlassParams>): void {
    this.assertNotDisposed();
    this.params = mergeSoftGlassParams(this.params, patch);
    this.svg.updateParams(patch);
    this.gpuGlass?.updateParams(this.params);
  }

  public updatePointLight(
    patch: Partial<SoftGlassPointLightConfig> | PointLightPresetName
  ): void {
    this.assertNotDisposed();
    const resolved: Partial<SoftGlassPointLightConfig> = isPointLightPresetName(patch)
      ? POINT_LIGHT_PRESETS[patch]
      : patch;
    this.svg.updatePointLight(resolved);
    this.gpuGlass?.updatePointLight(resolved);
  }

  public getPointLightConfig(): SoftGlassPointLightConfig {
    return this.svg.getPointLightConfig();
  }

  private nowMs(): number {
    const win = this.document.defaultView ?? globalThis;
    return win.performance && typeof win.performance.now === 'function'
      ? win.performance.now()
      : Date.now();
  }

  public setPointLightCursor(
    x: number,
    y: number,
    insideViewport = true,
    immediate = false
  ): void {
    this.assertNotDisposed();
    this.sharedClockSnapshot = this.nowMs();
    try {
      this.svg.setPointLightCursor(x, y, insideViewport, immediate);
      this.gpuGlass?.setCursor(x, y, insideViewport, immediate);
    } finally {
      this.sharedClockSnapshot = null;
    }
  }

  public setExternalPointerControlled(controlled: boolean): void {
    if (this.disposed) {
      return;
    }
    this.svg.setExternalPointerControlled(controlled);
  }

  public isExternalPointerControlled(): boolean {
    return this.svg.isExternalPointerControlled();
  }

  public setPointLightOccluderRects(rects: readonly PointLightOccluderRect[]): void {
    if (this.disposed) {
      return;
    }
    this.svg.setPointLightOccluderRects(rects);
  }

  public setPointLightZIndex(overlayZIndex: number, dodgeZIndex?: number): void {
    if (this.disposed) {
      return;
    }
    this.svg.setPointLightZIndex(overlayZIndex, dodgeZIndex);
  }

  public getPointLightStats(): PointLightStats {
    return this.svg.getPointLightStats();
  }

  public getFilterPoolStats(): FilterPoolStats {
    return this.svg.getFilterPoolStats();
  }

  public notifySurfacePositionChanged(el?: HTMLElement): void {
    if (this.disposed) {
      return;
    }
    this.svg.notifySurfacePositionChanged(el);
  }

  public notifySurfaceOrderChanged(): void {
    if (this.disposed) {
      return;
    }
    this.svg.notifySurfaceOrderChanged();
  }

  public setSuspended(suspended: boolean): void {
    if (this.disposed) {
      return;
    }
    this.sharedClockSnapshot = this.nowMs();
    try {
      this.svg.setSuspended(suspended);
      this.gpuGlass?.setSuspended(suspended);
    } finally {
      this.sharedClockSnapshot = null;
    }
  }

  public isSuspended(): boolean {
    return this.svg.isSuspended();
  }

  private ensureGpuGlassInstance(): GpuGlassCompositor {
    if (!this.gpuGlass) {
      const instanceEpoch = this.gpuEpoch;
      this.gpuGlass = new GpuGlassCompositor(this.document, {
        params: this.params,
        pointLight: this.svg.getPointLightConfig(),
        nowMs: this.sharedClock,
        onAvailabilityChange: (active) => {
          const keys = [...this.gpuAvailabilityListeners.keys()];
          for (const key of keys) {
            if (this.disposed || this.gpuEpoch !== instanceEpoch) {
              break;
            }
            const cb = this.gpuAvailabilityListeners.get(key);
            if (!cb) {
              continue;
            }
            try {
              cb(active);
            } catch {
              // Ignore listener errors.
            }
          }
        },
      });
      this.gpuGlass.setSuspended(this.svg.isSuspended());
    }
    return this.gpuGlass;
  }

  private teardownGpuGlassInstance(): void {
    this.gpuEpoch += 1;
    for (const detachSignal of [...this.gpuSignalCleanups]) {
      try {
        detachSignal();
      } catch {
        // Ignore signal cleanup errors.
      }
    }
    this.gpuSignalCleanups.clear();
    if (this.gpuGlass) {
      this.gpuGlass.dispose();
      this.gpuGlass = null;
    }
    this.gpuAvailabilityListeners.clear();
    this.gpuLegacyCallbacks.clear();
    this.gpuLeaseRefCount = 0;
    this.gpuLegacyEnabled = false;
  }

  /**
   * Acquires a ref-counted ownership lease on the single-context Tier-1 WebGL2 GPU Glass
   * Compositor (intended strictly for Primary workbench surfaces with `#apogee-bg-stage`).
   * Calling `lease.release()` (or aborting `signal`) unregisters `onAvailabilityChange` and
   * immediately disposes the underlying `GpuGlassCompositor` once the final GPU lease releases,
   * even if other non-GPU consumers (such as Console) still retain the shared `SoftGlassEngine`.
   */
  public acquireGpuGlass(
    onAvailabilityChange?: (active: boolean) => void,
    signal?: AbortSignal
  ): GpuGlassLease {
    if (this.disposed || signal?.aborted) {
      return { active: false, release: () => {} };
    }
    const gpu = this.ensureGpuGlassInstance();
    const epoch = this.gpuEpoch;
    const listenerKey = onAvailabilityChange ? Symbol('gpu-glass-availability') : null;
    if (listenerKey && onAvailabilityChange) {
      this.gpuAvailabilityListeners.set(listenerKey, onAvailabilityChange);
    }
    this.gpuLeaseRefCount += 1;

    let released = false;
    let detachSignalCleanup: (() => void) | null = null;
    const release = (): void => {
      if (released) {
        return;
      }
      released = true;
      if (detachSignalCleanup) {
        detachSignalCleanup();
        detachSignalCleanup = null;
      }
      if (this.gpuEpoch !== epoch) {
        return;
      }
      if (listenerKey) {
        this.gpuAvailabilityListeners.delete(listenerKey);
      }
      this.gpuLeaseRefCount = Math.max(0, this.gpuLeaseRefCount - 1);
      if (this.gpuLeaseRefCount === 0 && !this.gpuLegacyEnabled) {
        this.teardownGpuGlassInstance();
      }
    };

    if (signal) {
      const cleanup = (): void => {
        signal.removeEventListener('abort', release);
        this.gpuSignalCleanups.delete(cleanup);
      };
      detachSignalCleanup = cleanup;
      this.gpuSignalCleanups.add(cleanup);
      signal.addEventListener('abort', release, { once: true });
    }

    return {
      active: gpu.isActive(),
      release,
    };
  }

  /**
   * Lazily initializes the single-context Tier-1 WebGL2 GPU Glass Compositor on this document
   * (intended strictly for Primary workbench surfaces with `#apogee-bg-stage`). Returns `true`
   * when WebGL2 GPU Glass is active, or `false` if unavailable (caller should fall back to SVG).
   *
   * Pass an `AbortSignal` (or prefer `acquireGpuGlass()`) so the callback and compositor ownership
   * are cleanly released when the caller tears down without disposing the shared `SoftGlassEngine`.
   */
  public enableGpuGlass(
    onAvailabilityChange?: (active: boolean) => void,
    signal?: AbortSignal
  ): boolean {
    if (this.disposed) {
      return false;
    }
    if (signal !== undefined) {
      return this.acquireGpuGlass(onAvailabilityChange, signal).active;
    }
    this.gpuLegacyEnabled = true;
    if (onAvailabilityChange && !this.gpuLegacyCallbacks.has(onAvailabilityChange)) {
      const key = Symbol('gpu-glass-legacy-availability');
      this.gpuLegacyCallbacks.set(onAvailabilityChange, key);
      this.gpuAvailabilityListeners.set(key, onAvailabilityChange);
    }
    const gpu = this.ensureGpuGlassInstance();
    return gpu.isActive();
  }

  public getGpuGlassRefCount(): number {
    if (this.disposed) {
      return 0;
    }
    return this.gpuLeaseRefCount + (this.gpuLegacyEnabled ? 1 : 0);
  }

  public isGpuGlassActive(): boolean {
    return !this.disposed && Boolean(this.gpuGlass?.isActive());
  }

  public upsertGpuSurface(descriptor: GpuGlassSurfaceDescriptor): void {
    if (this.disposed || !this.gpuGlass) {
      return;
    }
    this.gpuGlass.upsertSurface(descriptor);
  }

  public removeGpuSurface(id: string): void {
    if (this.disposed || !this.gpuGlass) {
      return;
    }
    this.gpuGlass.removeSurface(id);
  }

  public replaceGpuOwnerSurfaces(
    owner: string,
    surfaces: readonly GpuGlassSurfaceDescriptor[],
    boundsRect?: GpuGlassClipRect,
    immediate = false
  ): void {
    if (this.disposed || !this.gpuGlass) {
      return;
    }
    this.gpuGlass.replaceOwnerSurfaces(owner, surfaces, boundsRect, immediate);
  }

  public clearGpuOwnerSurfaces(owner: string): void {
    if (this.disposed || !this.gpuGlass) {
      return;
    }
    this.gpuGlass.clearOwnerSurfaces(owner);
  }

  public setGpuScrollGroupState(
    groupId: string,
    offsetY: number,
    edgeFadeTopPx?: number,
    edgeFadeBottomPx?: number,
    options?: GpuScrollGroupUpdateOptions
  ): void {
    if (this.disposed || !this.gpuGlass) {
      return;
    }
    this.gpuGlass.setScrollGroupState(groupId, offsetY, edgeFadeTopPx, edgeFadeBottomPx, options);
  }

  public clearGpuScrollGroup(groupId: string): void {
    if (this.disposed || !this.gpuGlass) {
      return;
    }
    this.gpuGlass.clearScrollGroup(groupId);
  }

  public setGpuBrowserHoleRects(
    rects: readonly PointLightOccluderRect[],
    clipPathCss = ''
  ): void {
    if (this.disposed || !this.gpuGlass) {
      return;
    }
    this.gpuGlass.setBrowserHoleRects(rects, clipPathCss);
  }

  public setGpuStageBackdropColor(cssColor: string): void {
    if (this.disposed || !this.gpuGlass) {
      return;
    }
    this.gpuGlass.setStageBackdropColor(cssColor);
  }

  public notifyGpuStageDirty(): void {
    if (this.disposed || !this.gpuGlass) {
      return;
    }
    this.gpuGlass.notifyStageDirty();
  }

  public getGpuGlassStats(): GpuGlassStats | null {
    if (this.disposed || !this.gpuGlass) {
      return null;
    }
    return this.gpuGlass.getStats();
  }

  public disposeGpuGlass(): void {
    this.teardownGpuGlassInstance();
  }

  public getSurfaceCount(): number {
    return this.svg.getSurfaceCount();
  }

  public getCacheStats(): { entries: number; activeObjectUrls: number } {
    return this.svg.getCacheStats();
  }

  public isDisposed(): boolean {
    return this.disposed;
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.disposeGpuGlass();
    this.svg.dispose();
  }

  private assertNotDisposed(): void {
    if (this.disposed) {
      throw new Error('SoftGlassEngine instance has already been disposed');
    }
  }
}

export function createSoftGlassEngine(
  doc?: Document,
  options?: SoftGlassEngineOptions
): SoftGlassEngine {
  return new SoftGlassEngine(doc, options);
}

interface SharedEngineRecord {
  engine: SoftGlassEngine;
  refCount: number;
}

const sharedEnginesByDocument = new WeakMap<Document, SharedEngineRecord>();

function resolveTargetDocument(doc?: Document): Document {
  const target = doc ?? (typeof document !== 'undefined' ? document : null);
  if (!target) {
    throw new Error('Shared SoftGlassEngine requires a valid Document instance.');
  }
  return target;
}

/**
 * Acquires (or creates) the ref-counted shared `SoftGlassEngine` for `doc`, allowing independent
 * Apogee plugins (`theme-optics`, `console`) to share a single live WebGL2 `GlassPointLightEngine`
 * overlay and SDF cache without cross-plugin imports.
 */
export function getSharedSoftGlassEngine(
  doc?: Document,
  options?: SoftGlassEngineOptions
): SoftGlassEngine {
  const targetDoc = resolveTargetDocument(doc);
  const existing = sharedEnginesByDocument.get(targetDoc);
  if (existing && !existing.engine.isDisposed()) {
    existing.refCount += 1;
    return existing.engine;
  }

  const engine = createSoftGlassEngine(targetDoc, options);
  sharedEnginesByDocument.set(targetDoc, { engine, refCount: 1 });
  return engine;
}

/**
 * Releases one reference to the shared `SoftGlassEngine` for `doc`. When the final holder
 * releases, the engine is disposed cleanly with zero DOM or WebGL2 residue. Idempotent when
 * called with no active reference.
 */
export function releaseSharedSoftGlassEngine(doc?: Document): void {
  const targetDoc = doc ?? (typeof document !== 'undefined' ? document : null);
  if (!targetDoc) {
    return;
  }
  const existing = sharedEnginesByDocument.get(targetDoc);
  if (!existing) {
    return;
  }
  existing.refCount -= 1;
  if (existing.refCount <= 0) {
    sharedEnginesByDocument.delete(targetDoc);
    existing.engine.dispose();
  }
}

/**
 * Returns the active reference count for the shared `SoftGlassEngine` bound to `doc` (0 if none).
 */
export function getSharedSoftGlassRefCount(doc?: Document): number {
  const targetDoc = doc ?? (typeof document !== 'undefined' ? document : null);
  if (!targetDoc) {
    return 0;
  }
  const existing = sharedEnginesByDocument.get(targetDoc);
  if (!existing || existing.engine.isDisposed()) {
    return 0;
  }
  return existing.refCount;
}
