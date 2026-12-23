import type { RegionAFrame } from '@apogee/kernel';
import type { SoftGlassShape, SurfaceHandle } from '@apogee/soft-glass';
import { hasSoftGlassAncestor, sameElementList } from './attr-registry';
import {
  AGY_NATIVE_CIRCULAR_SQUIRCLE,
  REGION_A_GLASS_ID,
  REGION_A_GPU_SURFACE_ID,
  STAGE_ID,
  type ThemeOpticsRuntime,
} from './runtime-context';

function currentDevicePixelRatio(): number {
  const raw = typeof window !== 'undefined' ? Number(window.devicePixelRatio) : 1;
  return Number.isFinite(raw) && raw > 0 ? raw : 1;
}

/** Live native sidebar edge (float CSS px), tolerating legacy frames without `sidebarEdge`. */
function resolveRegionASidebarEdge(frame: RegionAFrame): number {
  const raw = (frame as Partial<RegionAFrame>).sidebarEdge;
  const edge = typeof raw === 'number' && Number.isFinite(raw) ? raw : frame.sidebarWidth;
  return typeof edge === 'number' && Number.isFinite(edge) && edge > 0 ? edge : 0;
}

/** Settled-closed flag, tolerating legacy frames without `sidebarSettledClosed`. */
function resolveRegionASettledClosed(frame: RegionAFrame): boolean {
  const raw = (frame as Partial<RegionAFrame>).sidebarSettledClosed;
  return typeof raw === 'boolean' ? raw : resolveRegionASidebarEdge(frame) <= 0.01;
}

export function sameRegionAFrame(a: RegionAFrame | null, b: RegionAFrame | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.viewportWidth === b.viewportWidth &&
    a.viewportHeight === b.viewportHeight &&
    a.sidebarWidth === b.sidebarWidth &&
    Math.abs(resolveRegionASidebarEdge(a) - resolveRegionASidebarEdge(b)) <=
      0.5 / currentDevicePixelRatio() &&
    resolveRegionASettledClosed(a) === resolveRegionASettledClosed(b) &&
    a.titlebarHeight === b.titlebarHeight &&
    a.innerCornerRadius === b.innerCornerRadius
  );
}

/**
 * C1-continuous knee remap of the live native sidebar edge `W` onto the Region A L-panel arm x
 * (`K = 2r`): identity for `W >= K`, and `W - r * (1 - W / K)^2` below, so the inner corner fillet
 * slides out continuously with the native deceleration, reaching exactly `-r` (fully off-screen)
 * at `W = 0`. Strictly monotone (slope 2 at `W = 0`, slope 1 at `W = K`).
 */
export function computeRegionASidebarArmX(sidebarEdge: number, innerRadius: number): number {
  const w = Number.isFinite(sidebarEdge) ? Math.max(0, sidebarEdge) : 0;
  const r = Number.isFinite(innerRadius) ? Math.max(0, innerRadius) : 0;
  if (r <= 0) return w;
  const k = 2 * r;
  if (w >= k) return w;
  const t = 1 - w / k;
  return w - r * t * t;
}

export interface RegionAController {
  ensureRegionAElement(): HTMLDivElement | null;
  hasRegionAElement(): boolean;
  disposeRegionAGlass(): void;
  syncRegionAGlass(frame: RegionAFrame | null): void;
  scheduleRegionAGeometrySync(): void;
  bindRegionAResizeObservers(): void;
  detachRegionAResizeObservers(): void;
  detachAuxSplitResizeObservers(): void;
}

export function createRegionAController(rt: ThemeOpticsRuntime): RegionAController {
  const { ctx, signal, doc } = rt;

  let regionAEl: HTMLDivElement | null = null;
  let regionAHandle: SurfaceHandle | null = null;
  let lastRegionAFrame: RegionAFrame | null = null;
  let lastRegionAShapeKind: 'l-panel' | 'rect' | null = null;

  let observedRegionAResizeEls: HTMLElement[] = [];
  let regionAResizeAc: AbortController | null = null;
  let observedAuxSplitResizeEls: HTMLElement[] = [];
  let auxSplitResizeAc: AbortController | null = null;
  let regionAGeomSyncQueued = false;
  let auxPosSyncQueued = false;
  let auxMainPaneResized = false;

  const ensureRegionAElement = (): HTMLDivElement | null => {
    if (!doc.body) return null;
    if (!regionAEl) {
      regionAEl = doc.createElement('div');
      regionAEl.id = REGION_A_GLASS_ID;
      regionAEl.setAttribute('data-apogee-owned', '1');
      regionAEl.setAttribute('aria-hidden', 'true');
    }
    const stage = doc.getElementById(STAGE_ID);
    if (stage && stage.parentNode === doc.body) {
      if (regionAEl.previousSibling !== stage) {
        stage.after(regionAEl);
      }
    } else if (regionAEl.parentNode !== doc.body) {
      doc.body.prepend(regionAEl);
    }
    return regionAEl;
  };

  const disposeRegionAGlass = () => {
    if (regionAHandle) {
      try {
        regionAHandle.dispose();
      } catch {
        // Ignore already disposed handle.
      }
      regionAHandle = null;
    }
    if (regionAEl) {
      regionAEl.removeAttribute('data-apogee-glass-attached');
      regionAEl.remove();
      regionAEl = null;
    }
    rt.softGlassEngine?.removeGpuSurface(REGION_A_GPU_SURFACE_ID);
    lastRegionAFrame = null;
    lastRegionAShapeKind = null;
  };

  const syncRegionAGlass = (frame: RegionAFrame | null) => {
    const engine = rt.ensureSoftGlassEngine();
    const sidebarEdge = frame ? resolveRegionASidebarEdge(frame) : 0;
    if (!engine || !frame || (sidebarEdge <= 0.01 && frame.titlebarHeight <= 0)) {
      disposeRegionAGlass();
      return;
    }

    const useGpu = engine.isGpuGlassActive();
    const frameChanged = !sameRegionAFrame(lastRegionAFrame, frame);
    if (!frameChanged && (useGpu ? regionAHandle === null : regionAHandle !== null)) {
      return;
    }
    lastRegionAFrame = frame;

    const innerRadius = Number.isFinite(frame.innerCornerRadius)
      ? Math.max(0, frame.innerCornerRadius)
      : 0;
    // Swap to the collapsed top-bar rect ONLY once the native slide has fully settled closed
    // (the L-panel arm already sits at -r, i.e. invisibly off-screen, so the swap never pops).
    const settledClosed =
      resolveRegionASettledClosed(frame) || (sidebarEdge <= 0.01 && innerRadius <= 0);

    let shape: SoftGlassShape;
    let targetW: number;
    let targetH: number;
    let shapeKind: 'l-panel' | 'rect';
    if (frame.titlebarHeight > 0 && !settledClosed) {
      let armX = computeRegionASidebarArmX(sidebarEdge, innerRadius);
      // Expand pre-warm: first L-panel frame after the collapsed rect starts from the canonical
      // invisible arm (-r) so the rebuild lands on a frame with nothing visible, then updates in place.
      if (
        lastRegionAShapeKind === 'rect' &&
        (regionAHandle || useGpu) &&
        armX <= -innerRadius + 1.5
      ) {
        armX = -innerRadius;
      }
      targetW = frame.viewportWidth;
      targetH = frame.viewportHeight;
      shapeKind = 'l-panel';
      shape = {
        kind: 'l-panel',
        orientation: 'top-left',
        armWidth: Math.max(0, armX),
        armWidthPx: armX,
        armHeight: frame.titlebarHeight,
        innerCornerRadius: frame.innerCornerRadius,
        openEdges: { top: true, right: true, bottom: true, left: true },
      };
    } else if (frame.titlebarHeight > 0) {
      targetW = frame.viewportWidth;
      targetH = frame.titlebarHeight;
      shapeKind = 'rect';
      shape = {
        kind: 'rect',
        openEdges: { top: true, right: true, left: true },
      };
    } else {
      targetW = sidebarEdge;
      targetH = frame.viewportHeight;
      shapeKind = 'rect';
      shape = {
        kind: 'rect',
        openEdges: { top: true, bottom: true, left: true },
      };
    }
    lastRegionAShapeKind = shapeKind;

    // Tier-1 Unified WebGL2 GPU Glass fast path: eliminates full-viewport SVG blur & separate root-underlay canvas.
    if (useGpu) {
      if (regionAHandle) {
        try {
          regionAHandle.dispose();
        } catch {
          // Ignore already-disposed handle.
        }
        regionAHandle = null;
      }
      if (regionAEl) {
        regionAEl.removeAttribute('data-apogee-glass-attached');
        regionAEl.remove();
        regionAEl = null;
      }
      engine.upsertGpuSurface({
        id: REGION_A_GPU_SURFACE_ID,
        owner: 'primary',
        left: 0,
        top: 0,
        width: targetW,
        height: targetH,
        shape,
        cornerRadius: 0,
        squircleExponent: AGY_NATIVE_CIRCULAR_SQUIRCLE,
        pointLight: true,
        zOrder: 0,
      });
      return;
    }

    // Tier-2 SVG fallback when WebGL2 GPU Glass is unavailable or context-lost.
    const el = ensureRegionAElement();
    if (!el) return;
    el.style.top = '0px';
    el.style.left = '0px';
    el.style.right = frame.titlebarHeight > 0 ? '0px' : 'auto';
    el.style.bottom = frame.titlebarHeight > 0 && settledClosed ? 'auto' : '0px';
    el.style.width = `${targetW}px`;
    el.style.height = `${targetH}px`;

    if (!regionAHandle) {
      if (hasSoftGlassAncestor(el)) return;
      el.setAttribute('data-apogee-glass-attached', '1');
      regionAHandle = engine.attachSurface(el, {
        shape,
        params: { cornerRadius: 0, squircleExponent: AGY_NATIVE_CIRCULAR_SQUIRCLE },
        skipFilterSdfClip: true,
        viewportCulling: false,
        pointLightLayer: 'root-underlay',
        label: 'region-a',
      });
      engine.notifySurfaceOrderChanged();
    } else {
      regionAHandle.updateGeometry({
        shape,
        width: targetW,
        height: targetH,
      });
    }
  };

  const detachRegionAResizeObservers = () => {
    regionAResizeAc?.abort();
    regionAResizeAc = null;
    observedRegionAResizeEls = [];
  };

  const detachAuxSplitResizeObservers = () => {
    auxSplitResizeAc?.abort();
    auxSplitResizeAc = null;
    observedAuxSplitResizeEls = [];
  };

  const scheduleRegionAGeometrySync = () => {
    if (signal.aborted || ctx.surfaceRole !== 'primary' || !rt.stageEnabled()) return;
    if (regionAGeomSyncQueued) return;
    regionAGeomSyncQueued = true;

    ctx.domHub.scheduleRead(() => {
      regionAGeomSyncQueued = false;
      if (signal.aborted || !rt.stageEnabled()) return;
      const regionAFrame = ctx.host.measureRegionAFrame();
      const auxTransitioning = ctx.host.isAuxSplitTransitioning();
      if (auxTransitioning && sameRegionAFrame(regionAFrame, lastRegionAFrame)) {
        // Auxiliary split slide (`maximizing`/`restoring`) never alters Region A geometry;
        // skip redundant GPU card re-blits & full point-light invalidations when unchanged.
        return;
      }
      rt.refreshSubPanelIframes();
      const syncHole = rt.browserHoleActive;
      const hasHole = syncHole ? ctx.host.hasActiveBrowserHole() : false;
      const holeEls = syncHole ? ctx.host.collectBrowserHoleElements() : [];
      const holeRects = syncHole ? ctx.host.collectBrowserHoleRects() : [];
      ctx.domHub.scheduleWrite(() => {
        if (signal.aborted || !rt.stageEnabled()) return;
        syncRegionAGlass(regionAFrame);
        rt.syncPrimaryGpuCardGeometry();
        rt.syncPrimaryReviewStickyCanvases();
        if (syncHole) {
          rt.applyBrowserHoleCutout(hasHole, holeEls, holeRects);
        }
        rt.softGlassEngine?.notifySurfacePositionChanged();
      });
    });
  };

  const bindRegionAResizeObservers = () => {
    if (ctx.surfaceRole !== 'primary' || signal.aborted || !rt.stageEnabled()) {
      detachRegionAResizeObservers();
      detachAuxSplitResizeObservers();
      return;
    }
    const candidates = ctx.host
      .getRegionAResizeTargets()
      .filter((el): el is HTMLElement => el.isConnected);
    if (!sameElementList(observedRegionAResizeEls, candidates)) {
      detachRegionAResizeObservers();
      if (candidates.length > 0) {
        const ac = new AbortController();
        regionAResizeAc = ac;
        observedRegionAResizeEls = [...candidates];
        for (const el of candidates) {
          ctx.domHub.observeResize(
            el,
            () => {
              if (signal.aborted || !rt.stageEnabled()) return;
              scheduleRegionAGeometrySync();
            },
            ac.signal
          );
          const onLayoutTransitionSettled = (ev: Event) => {
            if (ev.target !== el || signal.aborted || !rt.stageEnabled()) return;
            scheduleRegionAGeometrySync();
            rt.schedulePrimarySync();
          };
          el.addEventListener('transitionend', onLayoutTransitionSettled, {
            passive: true,
            signal: ac.signal,
          });
          el.addEventListener('transitioncancel', onLayoutTransitionSettled, {
            passive: true,
            signal: ac.signal,
          });
        }
      }
    }

    // Right auxiliary split resizes never alter Region A or DOM topology; notify point-light
    // positions only (eliminates full 12-collector DOM scans on every drag frame).
    // During active overlay `data-split-transition` (maximize/restore), skip redundant main-pane
    // GPU card & full-document point-light invalidations when only the overlaid side panel resizes.
    const auxCandidates = ctx.host
      .getAuxSplitResizeTargets()
      .filter((el): el is HTMLElement => el.isConnected);
    if (!sameElementList(observedAuxSplitResizeEls, auxCandidates)) {
      detachAuxSplitResizeObservers();
      if (auxCandidates.length > 0) {
        const ac = new AbortController();
        auxSplitResizeAc = ac;
        observedAuxSplitResizeEls = [...auxCandidates];
        const primaryAuxChild = auxCandidates.length >= 2 ? auxCandidates[0] : null;
        const scheduleAuxPosSync = (isMainPaneResize: boolean, settled = false) => {
          if (signal.aborted || !rt.stageEnabled()) return;
          if (isMainPaneResize || settled) auxMainPaneResized = true;
          if (auxPosSyncQueued) return;
          auxPosSyncQueued = true;
          ctx.domHub.scheduleRead(() => {
            const mainMoved = auxMainPaneResized;
            auxMainPaneResized = false;
            auxPosSyncQueued = false;
            if (signal.aborted || !rt.stageEnabled()) return;
            const auxTransitioning = ctx.host.isAuxSplitTransitioning();
            if (auxTransitioning && !mainMoved) {
              if (rt.cachedSubPanelIframes.length > 0) {
                rt.refreshSubPanelIframes();
              }
              if (rt.managedReviewStickyCanvases.size > 0) {
                rt.syncPrimaryReviewStickyCanvases(false);
              }
              for (const entry of rt.managedPlane2.values()) {
                if (entry.isFloatingComposer) {
                  rt.softGlassEngine?.notifySurfacePositionChanged(entry.glassEl);
                }
              }
              if (rt.browserHoleActive) {
                rt.scheduleBrowserHoleCutoutSync();
              }
              return;
            }
            rt.refreshSubPanelIframes();
            rt.syncPrimaryGpuCardGeometry();
            rt.syncPrimaryReviewStickyCanvases();
            rt.softGlassEngine?.notifySurfacePositionChanged();
            if (rt.browserHoleActive) {
              rt.scheduleBrowserHoleCutoutSync();
            }
          });
        };
        for (const el of auxCandidates) {
          const isPrimaryAuxChild = primaryAuxChild === null || el === primaryAuxChild;
          ctx.domHub.observeResize(
            el,
            () => scheduleAuxPosSync(isPrimaryAuxChild && !rt.activeSplitClipAnims.has(el), false),
            ac.signal
          );
          const onAuxTransitionSettled = (ev: Event) => {
            if (ev.target !== el) return;
            const prop = (ev as TransitionEvent).propertyName ?? '';
            if (
              prop &&
              prop !== 'width' &&
              prop !== 'height' &&
              prop !== 'flex-basis' &&
              prop !== 'transform'
            ) {
              return;
            }
            if (ev.type === 'transitioncancel' && ctx.host.isAuxSplitTransitioning()) {
              return;
            }
            scheduleAuxPosSync(true, true);
            rt.notifyAuxSplitTransitionSettled();
          };
          el.addEventListener('transitionend', onAuxTransitionSettled, {
            passive: true,
            signal: ac.signal,
          });
          el.addEventListener('transitioncancel', onAuxTransitionSettled, {
            passive: true,
            signal: ac.signal,
          });
        }
      }
    }
  };

  return {
    ensureRegionAElement,
    hasRegionAElement: () => regionAEl !== null,
    disposeRegionAGlass,
    syncRegionAGlass,
    scheduleRegionAGeometrySync,
    bindRegionAResizeObservers,
    detachRegionAResizeObservers,
    detachAuxSplitResizeObservers,
  };
}
