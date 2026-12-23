import type {
  HostPointerSnapshot,
  SubPanelIframeTarget,
  SwarmHiveCellDescriptor,
  SwarmHiveStageDescriptor,
} from '@apogee/kernel';
import {
  buildHexagonPathData,
  type GpuGlassClipRect,
  type GpuGlassEdgeAccent,
  type GpuGlassSurfaceDescriptor,
  type SoftGlassShape,
} from '@apogee/soft-glass';
import {
  ATTR_SWARM_TAB_PANE,
  ATTR_SWARM_TOOLBAR,
  ATTR_SWARM_TOOLBAR_STUCK,
  currentViewportWidths,
  measureHostLayoutBox,
  sameElementList,
  setInlinePropIfChanged,
  toggleAttr,
} from './attr-registry';
import {
  AGY_NATIVE_CIRCULAR_SQUIRCLE,
  SUBPANEL_BRIDGE_FALLBACK_TYPE,
  SUBPANEL_BRIDGE_PROXIMITY_PX,
  SUBPANEL_GLASS_READY_TYPE,
  SUBPANEL_GLASS_SURFACES_TYPE,
  SUBPANEL_GPU_MODE_TYPE,
  SVG_NS,
  type ManagedHiveStage,
  type ManagedSwarmClip,
  type SubPanelPublishedSurface,
  type SwarmClipKind,
  type ThemeOpticsRuntime,
} from './runtime-context';

const INV_SQRT3_HALF = 2 / Math.sqrt(3);
const SQRT3 = Math.sqrt(3);

type ScrollTimelineCtor = new (options: {
  source: Element;
  axis?: 'block' | 'inline' | 'x' | 'y';
}) => AnimationTimeline;

/**
 * Resolves a Soft-Glass-proportioned hexagonal corner radius (`10..20px`, ~`19%` of circumradius)
 * so rounded honeycomb vertices carry RGB dispersion and 3D cursor light smoothly without pinching
 * while preserving flat parallel honeycomb seams and inner bee/label clearance.
 */
function resolveHiveHexCornerRadius(circumradius: number): number {
  if (!Number.isFinite(circumradius) || circumradius <= 0) return 10;
  return Number(Math.max(10, Math.min(20, circumradius * 0.19)).toFixed(2));
}

/**
 * Maps a Swarm Hive cell's progress, status, and selection state into an optical Edge-Lit Prism
 * Rim descriptor (`GpuGlassEdgeAccent`) rendered natively inside the WebGL2 glass bevel.
 */
function resolveHiveCellEdgeAccent(
  cell: SwarmHiveCellDescriptor,
  isLight: boolean,
  accentHex: string,
  semantic?: { success?: string; warning?: string; error?: string }
): GpuGlassEdgeAccent | null {
  const okColor = semantic?.success || (isLight ? '#169c5b' : '#42d98e');
  const warnColor = semantic?.warning || (isLight ? '#b87206' : '#f5b041');
  const badColor = semantic?.error || (isLight ? '#dc2626' : '#f87171');
  const selColor = accentHex || (isLight ? '#2563eb' : '#5b8cff');

  if (cell.selected) {
    return {
      color: selColor,
      progress: 1,
      startAngleDeg: -120,
      intensity: isLight ? 0.92 : 0.96,
      washOpacity: isLight ? 0.07 : 0.055,
      outerHaloOpacity: isLight ? 0.42 : 0.56,
    };
  }

  const prog = Number.isFinite(cell.progress) ? Math.max(0, Math.min(1, cell.progress)) : 0;
  if (prog > 0.001) {
    const settled = prog >= 0.999;
    return {
      color: cell.status === 'bad' ? badColor : okColor,
      progress: Number(prog.toFixed(3)),
      startAngleDeg: -120,
      intensity: settled ? (isLight ? 0.58 : 0.52) : isLight ? 0.88 : 0.94,
      washOpacity: settled
        ? isLight
          ? 0.045
          : 0.028
        : cell.status === 'bad'
          ? isLight
            ? 0.07
            : 0.05
          : cell.status === 'warn'
            ? isLight
              ? 0.065
              : 0.045
            : isLight
              ? 0.04
              : 0.025,
      outerHaloOpacity: settled ? 0 : 0.14,
    };
  }

  if (cell.status === 'bad') {
    return {
      color: badColor,
      progress: 1,
      startAngleDeg: -120,
      intensity: isLight ? 0.72 : 0.68,
      washOpacity: isLight ? 0.075 : 0.055,
      outerHaloOpacity: 0.1,
    };
  }
  if (cell.status === 'warn') {
    return {
      color: warnColor,
      progress: 1,
      startAngleDeg: -120,
      intensity: isLight ? 0.68 : 0.62,
      washOpacity: isLight ? 0.07 : 0.05,
      outerHaloOpacity: 0.08,
    };
  }
  if (cell.status === 'busy') {
    return {
      color: selColor,
      progress: 1,
      startAngleDeg: -120,
      intensity: isLight ? 0.5 : 0.45,
      washOpacity: isLight ? 0.06 : 0.04,
      outerHaloOpacity: 0.06,
    };
  }
  if (cell.status === 'full') {
    return {
      color: okColor,
      progress: 1,
      startAngleDeg: -120,
      intensity: isLight ? 0.58 : 0.52,
      washOpacity: isLight ? 0.045 : 0.028,
      outerHaloOpacity: 0,
    };
  }
  return null;
}

function formatSwarmPx(px: number): string {
  const v = Number.isFinite(px) ? Number(px.toFixed(2)) : 0;
  return `${v === 0 ? 0 : v}px`;
}

function buildSwarmTranslateY(offsetPx: number): string {
  const v = Number.isFinite(offsetPx) ? Number(offsetPx.toFixed(2)) : 0;
  return `translate3d(0, ${v === 0 ? 0 : v}px, 0)`;
}

function buildSwarmTransformKeyframes(maxScroll: number, gap: number): Keyframe[] {
  const safeMax = Number.isFinite(maxScroll) ? Math.max(0, maxScroll) : 0;
  const safeGap = Number.isFinite(gap) ? Math.max(0, gap) : 0;
  const travel = Math.max(0, safeMax - safeGap);
  if (safeGap > 0 && safeMax > safeGap) {
    const stickyOffset = Number(Math.min(1, Math.max(0, safeGap / safeMax)).toFixed(6));
    return [
      { offset: 0, transform: buildSwarmTranslateY(0) },
      { offset: stickyOffset, transform: buildSwarmTranslateY(0) },
      { offset: 1, transform: buildSwarmTranslateY(-travel) },
    ];
  }
  return [
    { offset: 0, transform: buildSwarmTranslateY(0) },
    { offset: 1, transform: buildSwarmTranslateY(-travel) },
  ];
}

export interface SubPanelBridgeController {
  syncAllSubPanelGpuModes(enabled: boolean): void;
  forwardPointerToSubPanels(snap: HostPointerSnapshot): void;
  clearSubPanelPointerBridge(): void;
  refreshSubPanelIframes(): void;
  isSwarmClipOnlyMutation(rec: MutationRecord): boolean;
  clearSwarmStickyClips(): void;
  syncSwarmStickyClips(): void;
  cancelSubPanelPublishRaf(): void;
  postSubPanelClearSurfaces(): void;
  publishSubPanelGlassSurfaces(force?: boolean): void;
  scheduleSubPanelGlassPublish(): void;
  detachSubPanelListeners(): void;
  syncSubPanelListeners(): void;
  clearSwarmHiveGlass(): void;
  syncSwarmHiveGlass(stages: readonly SwarmHiveStageDescriptor[]): void;
  bindPrimaryBridgeMessageListener(): void;
  bindSubPanelBridgeListeners(): void;
}

export function createSubPanelBridgeController(
  rt: ThemeOpticsRuntime
): SubPanelBridgeController {
  const {
    ctx,
    signal,
    doc,
    stamps,
    managedPlane2,
    managedGpuCards,
    managedHiveStages,
    managedSwarmClips,
    cachedSubPanelPayloads,
  } = rt;

  const bridgedIframeActive = new WeakMap<HTMLIFrameElement, boolean>();
  const bridgedIframeGpuMode = new WeakMap<HTMLIFrameElement, boolean>();
  const iframeOwnerIds = new WeakMap<HTMLIFrameElement, string>();
  let iframeOwnerSeq = 0;

  let swarmTimeline: AnimationTimeline | null = null;
  let swarmTimelineSource: Element | null = null;
  let swarmScrollAc: AbortController | null = null;
  let swarmResizeAc: AbortController | null = null;
  let observedSwarmResizeEls: HTMLElement[] = [];

  let subPanelPublishRafId: number | null = null;
  let subPanelScrollAc: AbortController | null = null;
  let subPanelInteractionAc: AbortController | null = null;

  const getIframeOwnerId = (iframe: HTMLIFrameElement): string => {
    let id = iframeOwnerIds.get(iframe);
    if (!id) {
      iframeOwnerSeq += 1;
      id = `subpanel-${iframeOwnerSeq}`;
      iframeOwnerIds.set(iframe, id);
    }
    return id;
  };

  const postGpuModeToSubPanel = (target: SubPanelIframeTarget, enabled: boolean) => {
    if (!target.iframe.isConnected) return;
    const win = target.iframe.contentWindow;
    if (!win) return;
    try {
      win.postMessage(
        { type: SUBPANEL_GPU_MODE_TYPE, enabled: Boolean(enabled) },
        target.targetOrigin
      );
      bridgedIframeGpuMode.set(target.iframe, Boolean(enabled));
    } catch {
      // Ignore cross-origin / torn-down frame postMessage errors.
    }
  };

  const projectSubPanelSurfacesToGpu = (
    target: SubPanelIframeTarget,
    payload: { clipTopPx: number; surfaces: SubPanelPublishedSurface[] },
    immediate = false
  ) => {
    if (
      !rt.softGlassEngine ||
      rt.softGlassEngine.isDisposed() ||
      !rt.softGlassEngine.isGpuGlassActive()
    ) {
      return;
    }
    const ownerId = getIframeOwnerId(target.iframe);
    const ir = target.rect;
    if (ir.width <= 0 || ir.height <= 0 || payload.surfaces.length === 0) {
      rt.softGlassEngine.clearGpuOwnerSurfaces(ownerId);
      return;
    }
    const clipTop = Number.isFinite(payload.clipTopPx) ? Math.max(0, payload.clipTopPx) : 0;
    const iframeBounds: GpuGlassClipRect = {
      left: ir.left,
      top: ir.top + clipTop,
      right: ir.left + ir.width,
      bottom: ir.top + ir.height,
    };
    const projected: GpuGlassSurfaceDescriptor[] = [];
    for (let i = 0; i < payload.surfaces.length; i += 1) {
      const s = payload.surfaces[i];
      let clipRect: GpuGlassClipRect | null = iframeBounds;
      if (s.clipRect) {
        clipRect = {
          left: Math.max(iframeBounds.left, ir.left + s.clipRect.left),
          top: Math.max(iframeBounds.top, ir.top + s.clipRect.top),
          right: Math.min(iframeBounds.right, ir.left + s.clipRect.right),
          bottom: Math.min(iframeBounds.bottom, ir.top + s.clipRect.bottom),
        };
      }
      projected.push({
        id: `${ownerId}:${s.id}`,
        owner: ownerId,
        left: ir.left + s.left,
        top: ir.top + s.top,
        width: s.width,
        height: s.height,
        shape: s.shape,
        cornerRadius: s.cornerRadius,
        squircleExponent: s.squircleExponent,
        clipRect,
        pointLight: true,
        zOrder: s.zOrder ?? 5,
        edgeAccent: s.edgeAccent ?? null,
      });
    }
    rt.softGlassEngine.replaceGpuOwnerSurfaces(ownerId, projected, iframeBounds, immediate);
  };

  const syncAllSubPanelGpuModes = (enabled: boolean) => {
    if (ctx.surfaceRole !== 'primary') return;
    for (let i = 0; i < rt.cachedSubPanelIframes.length; i += 1) {
      const target = rt.cachedSubPanelIframes[i];
      postGpuModeToSubPanel(target, enabled);
      if (enabled) {
        const cached = cachedSubPanelPayloads.get(target.iframe);
        if (cached) {
          projectSubPanelSurfacesToGpu(target, cached);
        }
      } else {
        rt.softGlassEngine?.clearGpuOwnerSurfaces(getIframeOwnerId(target.iframe));
      }
    }
  };

  const postPointerToSubPanelIframe = (
    target: SubPanelIframeTarget,
    x: number,
    y: number,
    inside: boolean
  ) => {
    if (!target.iframe.isConnected) return;
    const win = target.iframe.contentWindow;
    if (!win) return;
    try {
      win.postMessage(
        {
          type: ctx.pointer?.bridgeMessageType ?? SUBPANEL_BRIDGE_FALLBACK_TYPE,
          x,
          y,
          inside,
        },
        target.targetOrigin
      );
    } catch {
      // Ignore cross-origin / torn-down frame postMessage errors.
    }
  };

  const forwardPointerToSubPanels = (snap: HostPointerSnapshot) => {
    if (ctx.surfaceRole !== 'primary' || rt.cachedSubPanelIframes.length === 0) return;
    for (let i = 0; i < rt.cachedSubPanelIframes.length; i += 1) {
      const target = rt.cachedSubPanelIframes[i];
      if (!target.iframe.isConnected) continue;
      const localX = snap.x - target.rect.left;
      const localY = snap.y - target.rect.top;
      const inProx =
        snap.inside &&
        Number.isFinite(localX) &&
        Number.isFinite(localY) &&
        localX >= -SUBPANEL_BRIDGE_PROXIMITY_PX &&
        localX <= target.rect.width + SUBPANEL_BRIDGE_PROXIMITY_PX &&
        localY >= -SUBPANEL_BRIDGE_PROXIMITY_PX &&
        localY <= target.rect.height + SUBPANEL_BRIDGE_PROXIMITY_PX;
      const wasActive = bridgedIframeActive.get(target.iframe) === true;
      if (inProx) {
        bridgedIframeActive.set(target.iframe, true);
        postPointerToSubPanelIframe(target, localX, localY, true);
      } else if (wasActive) {
        bridgedIframeActive.set(target.iframe, false);
        postPointerToSubPanelIframe(target, localX, localY, false);
      }
    }
  };

  const clearSubPanelPointerBridge = () => {
    for (let i = 0; i < rt.cachedSubPanelIframes.length; i += 1) {
      const target = rt.cachedSubPanelIframes[i];
      if (bridgedIframeActive.get(target.iframe) === true) {
        bridgedIframeActive.set(target.iframe, false);
        postPointerToSubPanelIframe(target, -9999, -9999, false);
      }
      if (bridgedIframeGpuMode.get(target.iframe) === true) {
        postGpuModeToSubPanel(target, false);
      }
      rt.softGlassEngine?.clearGpuOwnerSurfaces(getIframeOwnerId(target.iframe));
    }
    rt.cachedSubPanelIframes = [];
  };

  const refreshSubPanelIframes = () => {
    if (signal.aborted || ctx.surfaceRole !== 'primary' || !rt.stageEnabled()) {
      clearSubPanelPointerBridge();
      return;
    }
    const next = ctx.host.collectSubPanelIframes();
    const nextSet = new Set(next.map((t) => t.iframe));
    for (let i = 0; i < rt.cachedSubPanelIframes.length; i += 1) {
      const prev = rt.cachedSubPanelIframes[i];
      if (!nextSet.has(prev.iframe)) {
        if (bridgedIframeActive.get(prev.iframe) === true) {
          bridgedIframeActive.set(prev.iframe, false);
          postPointerToSubPanelIframe(prev, -9999, -9999, false);
        }
        rt.softGlassEngine?.clearGpuOwnerSurfaces(getIframeOwnerId(prev.iframe));
        cachedSubPanelPayloads.delete(prev.iframe);
      }
    }
    rt.cachedSubPanelIframes = next;
    const gpuActive = Boolean(rt.softGlassEngine?.isGpuGlassActive());
    for (let i = 0; i < next.length; i += 1) {
      const target = next[i];
      const prevMode = bridgedIframeGpuMode.get(target.iframe);
      if (gpuActive) {
        if (prevMode !== true) {
          postGpuModeToSubPanel(target, true);
        }
        const cached = cachedSubPanelPayloads.get(target.iframe);
        if (cached) {
          projectSubPanelSurfacesToGpu(target, cached);
        }
      } else if (prevMode === true) {
        postGpuModeToSubPanel(target, false);
      }
    }
    if (ctx.pointer && ctx.pointer.state.inside && next.length > 0) {
      forwardPointerToSubPanels(ctx.pointer.state);
    }
  };

  // ---- Swarm board (sub-panel) GPU-composited sticky-viewport scissor clipping ----
  const measureSwarmBoxHeight = (el: HTMLElement | null | undefined): number => {
    if (!el || !el.isConnected) return 0;
    try {
      const rectH = el.getBoundingClientRect().height;
      if (Number.isFinite(rectH) && rectH > 0) return rectH;
    } catch {
      // Ignore restricted layout reads.
    }
    const offH = el.offsetHeight;
    return Number.isFinite(offH) && offH > 0 ? offH : 0;
  };

  const isSwarmTargetHidden = (el: HTMLElement): boolean => {
    let cur: HTMLElement | null = el;
    while (cur && cur !== doc.body) {
      if (cur.hidden) return true;
      try {
        if (getComputedStyle(cur).display === 'none') return true;
      } catch {
        // Ignore restricted style reads.
      }
      cur = cur.parentElement;
    }
    return false;
  };

  const isSwarmClipInternalNode = (node: Node): boolean => {
    if (!(node instanceof HTMLElement)) return false;
    return (
      node.getAttribute('data-apogee-swarm-clip-track') === '1' ||
      node.getAttribute('data-apogee-swarm-clip-viewport') === '1' ||
      managedSwarmClips.has(node)
    );
  };

  const isSwarmClipOnlyMutation = (rec: MutationRecord): boolean => {
    if (rec.type === 'attributes') {
      return (
        rec.attributeName === 'style' &&
        rec.target instanceof HTMLElement &&
        isSwarmClipInternalNode(rec.target)
      );
    }
    if (rec.type === 'childList') {
      if (rec.addedNodes.length === 0 && rec.removedNodes.length === 0) return true;
      for (let i = 0; i < rec.addedNodes.length; i += 1) {
        if (!isSwarmClipInternalNode(rec.addedNodes[i])) return false;
      }
      for (let i = 0; i < rec.removedNodes.length; i += 1) {
        if (!isSwarmClipInternalNode(rec.removedNodes[i])) return false;
      }
      return true;
    }
    return false;
  };

  const cancelSwarmEntryAnimation = (entry: ManagedSwarmClip) => {
    if (entry.animation) {
      try {
        entry.animation.cancel();
      } catch {
        // Ignore already-cancelled animations.
      }
      entry.animation = null;
    }
    setInlinePropIfChanged(entry.el, 'will-change', '');
    setInlinePropIfChanged(entry.el, 'transform', '');
  };

  const ensureSwarmClipWrappers = (entry: ManagedSwarmClip) => {
    if (
      entry.track &&
      entry.viewport &&
      entry.track.isConnected &&
      entry.viewport.parentNode === entry.track &&
      entry.el.parentNode === entry.viewport
    ) {
      return;
    }
    if (entry.track) {
      if (entry.track.parentNode && entry.viewport && entry.el.parentNode === entry.viewport) {
        entry.track.parentNode.insertBefore(entry.el, entry.track);
      }
      entry.track.remove();
      entry.track = null;
      entry.viewport = null;
    }
    const parent = entry.el.parentNode;
    if (!parent || entry.el.querySelector('iframe') !== null) return;
    const track = doc.createElement('div');
    track.setAttribute('data-apogee-swarm-clip-track', '1');
    const viewport = doc.createElement('div');
    viewport.setAttribute('data-apogee-swarm-clip-viewport', '1');
    parent.insertBefore(track, entry.el);
    viewport.appendChild(entry.el);
    track.appendChild(viewport);
    entry.track = track;
    entry.viewport = viewport;
  };

  const detachSwarmClip = (entry: ManagedSwarmClip) => {
    cancelSwarmEntryAnimation(entry);
    entry.el.style.removeProperty('clip-path');
    entry.el.removeAttribute('data-apogee-swarm-clip');
    if (entry.track) {
      const trackParent = entry.track.parentNode;
      if (trackParent && entry.viewport && entry.el.parentNode === entry.viewport) {
        trackParent.insertBefore(entry.el, entry.track);
      }
      entry.track.remove();
      entry.track = null;
      entry.viewport = null;
    }
  };

  const detachSwarmResizeObservers = () => {
    swarmResizeAc?.abort();
    swarmResizeAc = null;
    observedSwarmResizeEls = [];
  };

  const clearSwarmStickyClips = () => {
    for (const entry of managedSwarmClips.values()) detachSwarmClip(entry);
    managedSwarmClips.clear();
    swarmScrollAc?.abort();
    swarmScrollAc = null;
    detachSwarmResizeObservers();
    swarmTimeline = null;
    swarmTimelineSource = null;
    stamps.sync(ATTR_SWARM_TOOLBAR, [], false);
    stamps.sync(ATTR_SWARM_TOOLBAR_STUCK, [], false);
    stamps.sync(ATTR_SWARM_TAB_PANE, [], false);
  };

  const computeSwarmFallbackTransform = (kind: SwarmClipKind, scrollY: number): string => {
    const gap = kind === 'header' ? rt.swarmHeaderGapPx : 0;
    if (!Number.isFinite(scrollY) || scrollY <= gap) return '';
    return buildSwarmTranslateY(-Math.max(0, scrollY - gap));
  };

  const applySwarmFallbackClip = (entry: ManagedSwarmClip) => {
    if (entry.animation) return;
    if (!entry.track || !entry.viewport || isSwarmTargetHidden(entry.el)) {
      setInlinePropIfChanged(entry.el, 'transform', '');
      return;
    }
    const view = doc.defaultView ?? window;
    const next = computeSwarmFallbackTransform(entry.kind, view.scrollY || 0);
    setInlinePropIfChanged(entry.el, 'transform', next);
  };

  const ensureSwarmFallbackScrollListener = () => {
    if (swarmScrollAc) return;
    const ac = new AbortController();
    swarmScrollAc = ac;
    (doc.defaultView ?? window).addEventListener(
      'scroll',
      () => {
        if (signal.aborted || !rt.stageEnabled()) return;
        for (const entry of managedSwarmClips.values()) applySwarmFallbackClip(entry);
      },
      { passive: true, signal: ac.signal }
    );
  };

  const syncSwarmStickyClips = () => {
    if (signal.aborted || ctx.surfaceRole !== 'sub-panel' || !rt.stageEnabled()) {
      clearSwarmStickyClips();
      return;
    }
    const {
      headerClipTargets,
      toolbarClipTargets,
      headerGapPx,
      headerEl,
      mainPaddingBottomPx,
      tabPanes,
    } = ctx.host.collectSwarmStickyClipTargets();
    rt.swarmLastHeaderEl = headerEl ?? null;
    stamps.sync(ATTR_SWARM_TAB_PANE, tabPanes ?? [], true);
    const swarmToolbars = ctx.host.collectSwarmToolbars();
    stamps.sync(
      ATTR_SWARM_TOOLBAR,
      swarmToolbars.map((t) => t.element),
      true
    );
    stamps.sync(
      ATTR_SWARM_TOOLBAR_STUCK,
      swarmToolbars.filter((t) => t.stuck).map((t) => t.element),
      true
    );
    rt.swarmHeaderGapPx = Number.isFinite(headerGapPx) && headerGapPx >= 0 ? headerGapPx : 12;
    const padBottom =
      typeof mainPaddingBottomPx === 'number' &&
      Number.isFinite(mainPaddingBottomPx) &&
      mainPaddingBottomPx >= 0
        ? mainPaddingBottomPx
        : 32;
    const primaryToolbarEl = swarmToolbars[0]?.element ?? null;

    const next = new Map<HTMLElement, SwarmClipKind>();
    for (const el of headerClipTargets) if (el.isConnected) next.set(el, 'header');
    for (const el of toolbarClipTargets) if (el.isConnected) next.set(el, 'toolbar');

    for (const [el, entry] of Array.from(managedSwarmClips.entries())) {
      if (next.get(el) !== entry.kind || !el.isConnected) {
        detachSwarmClip(entry);
        managedSwarmClips.delete(el);
      }
    }

    if (next.size === 0) {
      for (const entry of managedSwarmClips.values()) detachSwarmClip(entry);
      managedSwarmClips.clear();
      swarmScrollAc?.abort();
      swarmScrollAc = null;
      detachSwarmResizeObservers();
      swarmTimeline = null;
      swarmTimelineSource = null;
      return;
    }

    const view = doc.defaultView ?? window;
    const scroller = doc.scrollingElement ?? doc.documentElement;
    const headerH = measureSwarmBoxHeight(headerEl);
    const toolbarH = measureSwarmBoxHeight(primaryToolbarEl);
    const initialClientH =
      (scroller && scroller.clientHeight > 0 ? scroller.clientHeight : view.innerHeight) || 0;

    // Pass 1: mount/reuse GPU sticky-viewport wrappers and size outer tracks so native
    // document scrollHeight stays pixel-identical before measuring settled `maxScroll`.
    const visibleEntries: ManagedSwarmClip[] = [];
    for (const [el, kind] of next) {
      let entry = managedSwarmClips.get(el);
      if (!entry) {
        entry = { el, kind, track: null, viewport: null, animation: null, key: '' };
        managedSwarmClips.set(el, entry);
      }
      if (el.getAttribute('data-apogee-swarm-clip') !== kind) {
        el.setAttribute('data-apogee-swarm-clip', kind);
      }

      if (isSwarmTargetHidden(el)) {
        cancelSwarmEntryAnimation(entry);
        if (entry.track) {
          setInlinePropIfChanged(entry.track, 'height', '');
          setInlinePropIfChanged(entry.track, 'margin-bottom', '');
        }
        if (entry.viewport) {
          setInlinePropIfChanged(entry.viewport, 'top', '');
          setInlinePropIfChanged(entry.viewport, 'height', '');
        }
        entry.key = 'hidden';
        continue;
      }

      ensureSwarmClipWrappers(entry);
      if (!entry.track || !entry.viewport) {
        // Target could not be wrapped safely (e.g. contains a pre-existing live iframe);
        // never apply counter-scroll transform without a matching sticky clip viewport.
        cancelSwarmEntryAnimation(entry);
        entry.key = 'unwrapped';
        continue;
      }
      const clipTop = kind === 'toolbar' ? headerH + toolbarH : headerH;
      const contentH = measureSwarmBoxHeight(el);
      setInlinePropIfChanged(entry.viewport, 'top', formatSwarmPx(clipTop));
      if (contentH > 0) {
        const trackH = contentH + padBottom;
        const vpH =
          initialClientH > clipTop ? Math.min(trackH, initialClientH - clipTop) : trackH;
        setInlinePropIfChanged(entry.track, 'height', formatSwarmPx(trackH));
        setInlinePropIfChanged(
          entry.track,
          'margin-bottom',
          padBottom > 0 ? formatSwarmPx(-padBottom) : ''
        );
        setInlinePropIfChanged(entry.viewport, 'height', formatSwarmPx(vpH));
      } else {
        setInlinePropIfChanged(entry.track, 'height', '');
        setInlinePropIfChanged(entry.track, 'margin-bottom', '');
        setInlinePropIfChanged(entry.viewport, 'height', '');
      }
      visibleEntries.push(entry);
    }

    // Pass 2: measure settled scroller range (`scrollHeight - clientHeight`, never `innerHeight`)
    // and bind GPU-composited `ScrollTimeline` `transform: translate3d(...)` counter-scroll.
    const TimelineCtor = (view as unknown as { ScrollTimeline?: unknown }).ScrollTimeline;
    const canTimeline = typeof TimelineCtor === 'function' && doc.scrollingElement !== null;
    const settledClientH =
      (scroller && scroller.clientHeight > 0 ? scroller.clientHeight : view.innerHeight) || 0;
    const maxScroll = scroller ? Math.max(0, scroller.scrollHeight - settledClientH) : 0;

    if (canTimeline && (swarmTimeline === null || swarmTimelineSource !== doc.scrollingElement)) {
      try {
        swarmTimeline = new (TimelineCtor as ScrollTimelineCtor)({
          source: doc.scrollingElement as Element,
          axis: 'block',
        });
        swarmTimelineSource = doc.scrollingElement;
      } catch {
        swarmTimeline = null;
        swarmTimelineSource = null;
      }
    }

    let needsFallback = false;
    for (const entry of visibleEntries) {
      const { el, kind } = entry;
      const gap = kind === 'header' ? rt.swarmHeaderGapPx : 0;
      if (swarmTimeline && typeof el.animate === 'function') {
        if (maxScroll <= gap) {
          cancelSwarmEntryAnimation(entry);
          entry.key = 'none';
          continue;
        }
        const keyframes = buildSwarmTransformKeyframes(maxScroll, gap);
        const key = `${maxScroll}|${gap}`;
        if (entry.animation && entry.key === key) continue;
        setInlinePropIfChanged(el, 'transform', '');
        setInlinePropIfChanged(el, 'will-change', 'transform');
        const effect = entry.animation?.effect;
        if (
          entry.animation &&
          effect &&
          typeof (effect as KeyframeEffect).setKeyframes === 'function'
        ) {
          (effect as KeyframeEffect).setKeyframes(keyframes);
        } else {
          try {
            entry.animation?.cancel();
          } catch {
            // Ignore.
          }
          entry.animation = el.animate(keyframes, { timeline: swarmTimeline, fill: 'both' });
        }
        entry.key = key;
      } else {
        if (entry.animation) {
          try {
            entry.animation.cancel();
          } catch {
            // Ignore.
          }
          entry.animation = null;
        }
        setInlinePropIfChanged(el, 'will-change', '');
        entry.key = 'fallback';
        needsFallback = true;
        applySwarmFallbackClip(entry);
      }
    }

    if (needsFallback) {
      ensureSwarmFallbackScrollListener();
    } else if (swarmScrollAc) {
      swarmScrollAc.abort();
      swarmScrollAc = null;
    }

    // Refresh track heights, sticky offsets, and maxScroll whenever viewport, header,
    // toolbar (e.g. Filter drawer toggle), or board content resizes.
    const resizeSet = new Set<HTMLElement>();
    if (doc.documentElement) resizeSet.add(doc.documentElement);
    if (doc.body) resizeSet.add(doc.body);
    if (headerEl?.isConnected) resizeSet.add(headerEl);
    if (primaryToolbarEl?.isConnected) resizeSet.add(primaryToolbarEl);
    for (const el of next.keys()) resizeSet.add(el);
    const resizeEls = Array.from(resizeSet);
    if (!sameElementList(observedSwarmResizeEls, resizeEls)) {
      detachSwarmResizeObservers();
      const ac = new AbortController();
      swarmResizeAc = ac;
      observedSwarmResizeEls = [...resizeEls];
      for (const el of resizeEls) {
        ctx.domHub.observeResize(
          el,
          () => {
            if (signal.aborted || !rt.stageEnabled()) return;
            rt.scheduleSubPanelSync();
          },
          ac.signal
        );
      }
    }
  };

  const snapshotSwarmCardHeights = () => {
    if (signal.aborted || ctx.surfaceRole !== 'sub-panel') return;
    const vpW = currentViewportWidths(doc);
    const captureEntry = (entry: {
      hostEl: HTMLElement;
      smoothHeightKey?: string;
      lastLayoutW: number;
      lastLayoutH: number;
      lastViewportInnerW: number;
      lastDocClientW: number;
    }) => {
      if (!entry.smoothHeightKey || !entry.hostEl.isConnected) return;
      // Prefer getBoundingClientRect() when animating so mid-flight clicks glide seamlessly
      // from the exact current visual height rather than snapping to a stale rest height.
      let w = 0;
      let h = 0;
      try {
        const r = entry.hostEl.getBoundingClientRect();
        if (Number.isFinite(r.width) && Number.isFinite(r.height) && r.width >= 8 && r.height >= 8) {
          w = r.width;
          h = r.height;
        }
      } catch {
        // Fallback below.
      }
      if (w < 8 || h < 8) {
        const box = measureHostLayoutBox(entry.hostEl);
        w = box.w;
        h = box.h;
      }
      if (w >= 8 && h >= 8) {
        entry.lastLayoutW = w;
        entry.lastLayoutH = h;
        entry.lastViewportInnerW = vpW.innerW;
        entry.lastDocClientW = vpW.clientW;
      }
    };
    for (const entry of managedPlane2.values()) captureEntry(entry);
    for (const entry of managedGpuCards.values()) captureEntry(entry);
  };

  const cancelSubPanelPublishRaf = () => {
    if (subPanelPublishRafId !== null) {
      const view = doc.defaultView ?? window;
      const caf = view.cancelAnimationFrame ?? cancelAnimationFrame;
      if (typeof caf === 'function') {
        caf.call(view, subPanelPublishRafId);
      }
      subPanelPublishRafId = null;
    }
  };

  const postSubPanelSurfacesToParent = (
    clipTopPx: number,
    surfaces: SubPanelPublishedSurface[]
  ) => {
    if (ctx.surfaceRole !== 'sub-panel') return;
    const view = doc.defaultView ?? window;
    const parentWin = view.parent;
    if (!parentWin || parentWin === view) return;
    try {
      parentWin.postMessage(
        {
          type: SUBPANEL_GLASS_SURFACES_TYPE,
          clipTopPx,
          surfaces,
        },
        '*'
      );
    } catch {
      // Ignore cross-origin / torn-down parent postMessage errors.
    }
  };

  const postSubPanelClearSurfaces = () => {
    cancelSubPanelPublishRaf();
    if (rt.lastPublishedSubPanelSig !== 'empty') {
      rt.lastPublishedSubPanelSig = 'empty';
      postSubPanelSurfacesToParent(0, []);
    }
  };

  const publishSubPanelGlassSurfaces = (force = false) => {
    if (signal.aborted || ctx.surfaceRole !== 'sub-panel') return;
    if (!rt.stageEnabled() || !rt.subPanelGpuDelegated) {
      postSubPanelClearSurfaces();
      return;
    }

    const headerBottom =
      rt.swarmLastHeaderEl && rt.swarmLastHeaderEl.isConnected
        ? Math.max(0, rt.swarmLastHeaderEl.getBoundingClientRect().bottom)
        : 0;
    const clipTopPx = Math.round(headerBottom * 2) / 2;
    const surfaces: SubPanelPublishedSurface[] = [];
    const sigParts: string[] = [`c:${clipTopPx}`];

    // 1. Delegated Swarm Overview cards
    for (const card of managedGpuCards.values()) {
      if (!card.hostEl.isConnected) continue;
      if (!card.blitCanvas && card.hostEl.closest('[data-apogee-split-overlaid="1"]') !== null) {
        continue;
      }
      let r: DOMRect;
      try {
        r = card.hostEl.getBoundingClientRect();
      } catch {
        continue;
      }
      if (!Number.isFinite(r.width) || !Number.isFinite(r.height) || r.width < 8 || r.height < 8) {
        continue;
      }
      const left = Math.round(r.left * 2) / 2;
      const top = Math.round(r.top * 2) / 2;
      const width = Math.round(r.width * 2) / 2;
      const height = Math.round(r.height * 2) / 2;
      surfaces.push({
        id: card.id,
        left,
        top,
        width,
        height,
        cornerRadius: card.radiusPx,
        squircleExponent: AGY_NATIVE_CIRCULAR_SQUIRCLE,
        shape: { kind: 'rect' },
        zOrder: 4,
      });
      sigParts.push(`${card.id}:${left},${top},${width},${height},${card.radiusPx}`);
    }

    // 2. Delegated Swarm Honeycomb Hive hexagonal cells
    for (const managed of managedHiveStages.values()) {
      if (!managed.gpuDelegated || !managed.stageEl.isConnected || managed.lastCells.length === 0) {
        continue;
      }
      let stageRect: DOMRect;
      try {
        stageRect = managed.stageEl.getBoundingClientRect();
      } catch {
        continue;
      }
      let viewClip: GpuGlassClipRect | null = null;
      if (managed.viewEl && managed.viewEl.isConnected) {
        try {
          const vr = managed.viewEl.getBoundingClientRect();
          if (
            Number.isFinite(vr.width) &&
            Number.isFinite(vr.height) &&
            vr.width > 0 &&
            vr.height > 0
          ) {
            viewClip = {
              left: Math.round(vr.left * 2) / 2,
              top: Math.round(vr.top * 2) / 2,
              right: Math.round(vr.right * 2) / 2,
              bottom: Math.round(vr.bottom * 2) / 2,
            };
          }
        } catch {
          viewClip = null;
        }
      }

      const isLightScheme = doc.documentElement?.getAttribute('data-apogee-scheme') === 'light';
      const rootSt = doc.documentElement?.style;
      const accentHex = (rootSt?.getPropertyValue('--apogee-accent') ?? '').trim();
      const hiveSemantic = {
        success: (rootSt?.getPropertyValue('--apogee-success') ?? '').trim(),
        warning: (rootSt?.getPropertyValue('--apogee-warning') ?? '').trim(),
        error: (rootSt?.getPropertyValue('--apogee-error') ?? '').trim(),
      };

      for (const cell of managed.lastCells) {
        const outerCornerR = resolveHiveHexCornerRadius(cell.circumradius);
        const left = Math.round((stageRect.left + cell.cx - cell.width * 0.5) * 2) / 2;
        const top = Math.round((stageRect.top + cell.cy - cell.height * 0.5) * 2) / 2;
        const width = Math.round(cell.width * 2) / 2;
        const height = Math.round(cell.height * 2) / 2;
        const id = `hive:${cell.cellKey}`;
        const edgeAccent = resolveHiveCellEdgeAccent(cell, isLightScheme, accentHex, hiveSemantic);
        surfaces.push({
          id,
          left,
          top,
          width,
          height,
          cornerRadius: outerCornerR,
          squircleExponent: AGY_NATIVE_CIRCULAR_SQUIRCLE,
          shape: { kind: 'hexagon', orientation: 'flat-top' },
          clipRect: viewClip,
          zOrder: 5,
          edgeAccent,
        });
        const eaSig = edgeAccent
          ? `${edgeAccent.color}|${edgeAccent.progress}|${edgeAccent.intensity ?? 1}|${edgeAccent.washOpacity ?? 0}|${edgeAccent.outerHaloOpacity ?? 0}`
          : '0';
        sigParts.push(
          `${id}:${left},${top},${width},${height},${outerCornerR},${viewClip ? `${viewClip.left},${viewClip.top},${viewClip.right},${viewClip.bottom}` : 'n'},${eaSig}`
        );
      }
    }

    const nextSig = surfaces.length === 0 ? 'empty' : sigParts.join(';');
    if (!force && nextSig === rt.lastPublishedSubPanelSig) return;
    rt.lastPublishedSubPanelSig = nextSig;
    postSubPanelSurfacesToParent(clipTopPx, surfaces);
  };

  const scheduleSubPanelGlassPublish = () => {
    if (signal.aborted || ctx.surfaceRole !== 'sub-panel' || !rt.subPanelGpuDelegated) return;
    if (subPanelPublishRafId !== null) return;
    const view = doc.defaultView ?? window;
    const raf = view.requestAnimationFrame ?? requestAnimationFrame;
    if (typeof raf === 'function') {
      subPanelPublishRafId = raf.call(view, () => {
        subPanelPublishRafId = null;
        publishSubPanelGlassSurfaces(false);
      });
    } else {
      publishSubPanelGlassSurfaces(false);
    }
  };

  const detachSubPanelListeners = () => {
    subPanelScrollAc?.abort();
    subPanelScrollAc = null;
    subPanelInteractionAc?.abort();
    subPanelInteractionAc = null;
  };

  const syncSubPanelListeners = () => {
    if (signal.aborted || ctx.surfaceRole !== 'sub-panel' || !rt.stageEnabled()) {
      detachSubPanelListeners();
      return;
    }
    const hasGlass =
      managedPlane2.size > 0 || managedGpuCards.size > 0 || managedHiveStages.size > 0;
    if (!hasGlass) {
      detachSubPanelListeners();
      return;
    }
    if (!subPanelScrollAc) {
      const ac = new AbortController();
      subPanelScrollAc = ac;
      (doc.defaultView ?? window).addEventListener(
        'scroll',
        () => {
          if (signal.aborted || !rt.stageEnabled()) return;
          rt.softGlassEngine?.notifySurfacePositionChanged();
          if (rt.subPanelGpuDelegated) {
            // Publish synchronously on scroll (0 extra sub-panel rAF hop before postMessage).
            cancelSubPanelPublishRaf();
            publishSubPanelGlassSurfaces(false);
          }
        },
        { passive: true, signal: ac.signal }
      );
    }
    if (!subPanelInteractionAc) {
      const ac = new AbortController();
      subPanelInteractionAc = ac;
      doc.addEventListener('pointerdown', snapshotSwarmCardHeights, {
        capture: true,
        passive: true,
        signal: ac.signal,
      });
      doc.addEventListener('keydown', snapshotSwarmCardHeights, {
        capture: true,
        passive: true,
        signal: ac.signal,
      });
    }
  };

  const detachManagedHiveStage = (managed: ManagedHiveStage) => {
    managed.scrollAc?.abort();
    managed.scrollAc = null;
    for (const cell of managed.cells.values()) {
      try {
        cell.handle.dispose();
      } catch {
        // Ignore already-disposed handle.
      }
      cell.plateEl.removeAttribute('data-apogee-glass-attached');
      cell.hostEl.remove();
    }
    managed.cells.clear();
    managed.glassLayerEl.remove();
    managed.progOverlayEl.remove();
    managed.stageEl.removeAttribute('data-apogee-hive-glass-active');
    managed.svgEl.removeAttribute('data-apogee-hive-svg');
    managed.beesEl?.removeAttribute('data-apogee-hive-bees');
    for (const el of managed.stampedClearCells) {
      el.removeAttribute('data-apogee-hive-cell-clear');
    }
    managed.stampedClearCells.clear();
    for (const el of managed.stampedHiddenProgs) {
      el.removeAttribute('data-apogee-hive-prog-hidden');
    }
    managed.stampedHiddenProgs.clear();
    if (managed.stampedSelRing) {
      managed.stampedSelRing.removeAttribute('data-apogee-hive-sel-hidden');
      managed.stampedSelRing = null;
    }
  };

  const clearSwarmHiveGlass = () => {
    for (const managed of managedHiveStages.values()) {
      detachManagedHiveStage(managed);
    }
    managedHiveStages.clear();
  };

  const syncSwarmHiveGlass = (stages: readonly SwarmHiveStageDescriptor[]) => {
    if (signal.aborted || ctx.surfaceRole !== 'sub-panel' || !rt.stageEnabled()) {
      clearSwarmHiveGlass();
      return;
    }

    const nextEligible = new Map<HTMLElement, SwarmHiveStageDescriptor>();
    for (const stage of stages) {
      if (stage.eligible && stage.stageEl.isConnected && stage.svgEl.isConnected) {
        nextEligible.set(stage.stageEl, stage);
      }
    }

    for (const [stageEl, managed] of Array.from(managedHiveStages.entries())) {
      if (!nextEligible.has(stageEl) || !stageEl.isConnected) {
        detachManagedHiveStage(managed);
        managedHiveStages.delete(stageEl);
      }
    }

    if (nextEligible.size === 0) return;

    const useGpuDelegation = rt.subPanelGpuDelegated;
    const engine = useGpuDelegation ? null : rt.ensureSoftGlassEngine();
    if (!useGpuDelegation && !engine) {
      clearSwarmHiveGlass();
      return;
    }

    let anyTopologyChanged = false;

    for (const [stageEl, stage] of nextEligible) {
      let managed = managedHiveStages.get(stageEl);
      if (!managed) {
        const glassLayerEl = doc.createElement('div');
        glassLayerEl.setAttribute('data-apogee-owned', '1');
        glassLayerEl.setAttribute('data-apogee-hive-glass-layer', '1');
        glassLayerEl.setAttribute('aria-hidden', 'true');

        const progOverlayEl = doc.createElementNS(SVG_NS, 'svg');
        progOverlayEl.setAttribute('data-apogee-owned', '1');
        progOverlayEl.setAttribute('data-apogee-hive-prog-overlay', '1');
        progOverlayEl.setAttribute('aria-hidden', 'true');

        managed = {
          stageEl,
          svgEl: stage.svgEl,
          beesEl: stage.beesEl,
          viewEl: null,
          glassLayerEl,
          progOverlayEl,
          cells: new Map(),
          stampedClearCells: new Set(),
          stampedHiddenProgs: new Set(),
          stampedSelRing: null,
          scrollAc: null,
          overlayKey: '',
          gpuDelegated: useGpuDelegation,
          lastCells: [],
        };
        managedHiveStages.set(stageEl, managed);
      }

      managed.gpuDelegated = useGpuDelegation;
      managed.lastCells = stage.cells;

      if (managed.svgEl !== stage.svgEl) {
        managed.svgEl.removeAttribute('data-apogee-hive-svg');
        managed.svgEl = stage.svgEl;
      }
      if (managed.beesEl !== stage.beesEl) {
        managed.beesEl?.removeAttribute('data-apogee-hive-bees');
        managed.beesEl = stage.beesEl;
      }

      // Maintain exact sibling order strictly behind .hv-svg:
      // [glassLayerEl (z=0, SVG fallback only)] -> [progOverlayEl (z=1)] -> [.hv-svg (z=2)] -> [.hv-bees (z=3)].
      if (managed.progOverlayEl.nextSibling !== stage.svgEl) {
        stageEl.insertBefore(managed.progOverlayEl, stage.svgEl);
      }
      if (useGpuDelegation) {
        if (managed.glassLayerEl.parentNode) {
          managed.glassLayerEl.remove();
        }
      } else if (managed.glassLayerEl.nextSibling !== managed.progOverlayEl) {
        stageEl.insertBefore(managed.glassLayerEl, managed.progOverlayEl);
      }

      toggleAttr(stageEl, 'data-apogee-hive-glass-active', true);
      if (stage.svgEl.getAttribute('data-apogee-hive-svg') !== '1') {
        stage.svgEl.setAttribute('data-apogee-hive-svg', '1');
      }
      if (stage.beesEl) {
        toggleAttr(stage.beesEl, 'data-apogee-hive-bees', true);
      }

      // Sync zoomed `.hv-view` scroll listener so panned/scrolled hex cells update point-light / GPU rects.
      if (managed.viewEl !== stage.viewEl) {
        managed.scrollAc?.abort();
        managed.scrollAc = null;
        managed.viewEl = stage.viewEl;
        if (stage.viewEl && stage.viewEl.isConnected) {
          const ac = new AbortController();
          managed.scrollAc = ac;
          stage.viewEl.addEventListener(
            'scroll',
            () => {
              if (signal.aborted || !rt.stageEnabled()) return;
              rt.softGlassEngine?.notifySurfacePositionChanged();
              if (rt.subPanelGpuDelegated) {
                scheduleSubPanelGlassPublish();
              }
            },
            { passive: true, signal: ac.signal }
          );
        }
      }

      // Transparentize native `.hv-cell` fills (preserving hit-testing) and hide native `.hv-prog`/`.hv-selring`.
      const nextClearCells = new Set<SVGElement>();
      const nextHiddenProgs = new Set<SVGElement>();
      for (const cell of stage.cells) {
        nextClearCells.add(cell.cellEl);
        if (cell.progEl) nextHiddenProgs.add(cell.progEl);
      }
      for (const prev of Array.from(managed.stampedClearCells)) {
        if (!nextClearCells.has(prev)) {
          prev.removeAttribute('data-apogee-hive-cell-clear');
          managed.stampedClearCells.delete(prev);
        }
      }
      for (const el of nextClearCells) {
        if (el.getAttribute('data-apogee-hive-cell-clear') !== '1') {
          el.setAttribute('data-apogee-hive-cell-clear', '1');
        }
        managed.stampedClearCells.add(el);
      }

      for (const prev of Array.from(managed.stampedHiddenProgs)) {
        if (!nextHiddenProgs.has(prev)) {
          prev.removeAttribute('data-apogee-hive-prog-hidden');
          managed.stampedHiddenProgs.delete(prev);
        }
      }
      for (const el of nextHiddenProgs) {
        if (el.getAttribute('data-apogee-hive-prog-hidden') !== '1') {
          el.setAttribute('data-apogee-hive-prog-hidden', '1');
        }
        managed.stampedHiddenProgs.add(el);
      }

      if (managed.stampedSelRing !== stage.selRingEl) {
        managed.stampedSelRing?.removeAttribute('data-apogee-hive-sel-hidden');
        managed.stampedSelRing = stage.selRingEl;
      }
      if (stage.selRingEl && stage.selRingEl.getAttribute('data-apogee-hive-sel-hidden') !== '1') {
        stage.selRingEl.setAttribute('data-apogee-hive-sel-hidden', '1');
      }

      if (useGpuDelegation) {
        for (const cellEntry of managed.cells.values()) {
          try {
            cellEntry.handle.dispose();
          } catch {
            // Ignore already-disposed handle.
          }
          cellEntry.plateEl.removeAttribute('data-apogee-glass-attached');
          cellEntry.hostEl.remove();
        }
        managed.cells.clear();
      } else {
        const nextCellKeys = new Set(stage.cells.map((c) => c.cellKey));
        for (const [key, cellEntry] of Array.from(managed.cells.entries())) {
          if (!nextCellKeys.has(key) || !cellEntry.hostEl.isConnected) {
            try {
              cellEntry.handle.dispose();
            } catch {
              // Ignore already-disposed handle.
            }
            cellEntry.plateEl.removeAttribute('data-apogee-glass-attached');
            cellEntry.hostEl.remove();
            managed.cells.delete(key);
            anyTopologyChanged = true;
          }
        }
      }

      const overlayKeyParts: string[] = [
        `${stage.stageWidth.toFixed(1)}x${stage.stageHeight.toFixed(1)}`,
      ];

      for (const cell of stage.cells) {
        const outerCornerR = resolveHiveHexCornerRadius(cell.circumradius);
        const left = cell.cx - cell.width * 0.5;
        const top = cell.cy - cell.height * 0.5;
        const width = cell.width;
        const height = cell.height;
        const geomKey = `${left.toFixed(1)}|${top.toFixed(1)}|${width.toFixed(1)}|${height.toFixed(1)}|${outerCornerR}`;
        overlayKeyParts.push(
          `${cell.cellKey}:${cell.cx.toFixed(1)},${cell.cy.toFixed(1)},${cell.circumradius.toFixed(1)},${cell.progress.toFixed(3)},${cell.status},${cell.selected ? 1 : 0}`
        );

        if (useGpuDelegation || !engine) continue;

        const existing = managed.cells.get(cell.cellKey);
        if (existing) {
          if (existing.geomKey !== geomKey) {
            existing.hostEl.style.left = `${left.toFixed(2)}px`;
            existing.hostEl.style.top = `${top.toFixed(2)}px`;
            existing.hostEl.style.width = `${width.toFixed(2)}px`;
            existing.hostEl.style.height = `${height.toFixed(2)}px`;
            if (Math.abs(existing.cornerRadius - outerCornerR) >= 0.25) {
              existing.cornerRadius = outerCornerR;
              existing.handle.updateParams({ cornerRadius: outerCornerR });
            }
            if (
              Math.abs(existing.width - width) >= 0.5 ||
              Math.abs(existing.height - height) >= 0.5
            ) {
              existing.width = width;
              existing.height = height;
              existing.handle.updateGeometry({ width, height });
            }
            existing.geomKey = geomKey;
            anyTopologyChanged = true;
          }
        } else {
          const hostEl = doc.createElement('div');
          hostEl.setAttribute('data-apogee-owned', '1');
          hostEl.setAttribute('data-apogee-hive-hex-host', '1');
          hostEl.setAttribute('data-apogee-hive-cell-key', cell.cellKey);
          hostEl.setAttribute('aria-hidden', 'true');
          hostEl.style.left = `${left.toFixed(2)}px`;
          hostEl.style.top = `${top.toFixed(2)}px`;
          hostEl.style.width = `${width.toFixed(2)}px`;
          hostEl.style.height = `${height.toFixed(2)}px`;

          const plateEl = doc.createElement('div');
          plateEl.setAttribute('data-apogee-owned', '1');
          plateEl.setAttribute('data-apogee-glass-plate', '1');
          plateEl.setAttribute('data-apogee-glass-attached', '1');
          hostEl.appendChild(plateEl);
          managed.glassLayerEl.appendChild(hostEl);

          const handle = engine.attachSurface(plateEl, {
            shape: { kind: 'hexagon', orientation: 'flat-top' },
            params: {
              cornerRadius: outerCornerR,
              squircleExponent: AGY_NATIVE_CIRCULAR_SQUIRCLE,
            },
            viewportCulling: true,
            sizeQuantization: 4,
            pointLightLayer: 'local-underlay',
            label: 'swarm-hive-cell',
          });

          managed.cells.set(cell.cellKey, {
            cellKey: cell.cellKey,
            hostEl,
            plateEl,
            handle,
            geomKey,
            cornerRadius: outerCornerR,
            width,
            height,
          });
          anyTopologyChanged = true;
        }
      }

      if (useGpuDelegation) {
        if (managed.overlayKey !== 'gpu-delegated') {
          managed.overlayKey = 'gpu-delegated';
          managed.progOverlayEl.replaceChildren();
        }
      } else {
        const nextOverlayKey = overlayKeyParts.join(';');
        if (managed.overlayKey !== nextOverlayKey) {
          managed.overlayKey = nextOverlayKey;
          const vbW = Math.max(1, stage.stageWidth);
          const vbH = Math.max(1, stage.stageHeight);
          managed.progOverlayEl.setAttribute('viewBox', `0 0 ${vbW} ${vbH}`);
          managed.progOverlayEl.replaceChildren();

          const appendPath = (attrs: Record<string, string>) => {
            const p = doc.createElementNS(SVG_NS, 'path');
            for (const [k, v] of Object.entries(attrs)) {
              p.setAttribute(k, v);
            }
            managed!.progOverlayEl.appendChild(p);
          };

          for (const cell of stage.cells) {
            const outerCornerR = resolveHiveHexCornerRadius(cell.circumradius);

            // 1. Restrained inner semantic tint wash (inset 1.5px so outer glass bevel stays crisp)
            if (cell.selected || cell.status !== 'default') {
              const washR = Math.max(8, cell.circumradius - 1.5 * INV_SQRT3_HALF);
              const washW = washR * 2;
              const washH = washR * SQRT3;
              const washCornerR = Math.max(2, outerCornerR - 1.5);
              const washD = buildHexagonPathData(washW, washH, washCornerR, 'flat-top', 0);
              appendPath({
                d: washD,
                transform: `translate(${(cell.cx - washW * 0.5).toFixed(2)} ${(cell.cy - washH * 0.5).toFixed(2)})`,
                'data-apogee-hive-wash': cell.selected ? 'sel' : cell.status,
              });
            }

            // 2. Concentric rounded-hex optical task-progress filament (exact 1:1 fillet offset)
            if (cell.progress > 0.001) {
              const insetPx = Math.max(4.0, Math.min(5.5, cell.circumradius * 0.075));
              const innerR = Math.max(8, cell.circumradius - insetPx * INV_SQRT3_HALF);
              const innerW = innerR * 2;
              const innerH = innerR * SQRT3;
              const innerCornerR = Math.max(2, outerCornerR - insetPx);
              const filamentD = buildHexagonPathData(
                innerW,
                innerH,
                innerCornerR,
                'flat-top',
                -120
              );
              const translate = `translate(${(cell.cx - innerW * 0.5).toFixed(2)} ${(cell.cy - innerH * 0.5).toFixed(2)})`;
              const settled = cell.progress >= 0.999;

              if (!settled) {
                appendPath({
                  d: filamentD,
                  transform: translate,
                  'data-apogee-hive-track': '1',
                });
              }

              const dash = `${Math.min(1, cell.progress).toFixed(3)} 1`;
              appendPath({
                d: filamentD,
                transform: translate,
                pathLength: '1',
                'stroke-dasharray': dash,
                'data-apogee-hive-filament-glow': '1',
                ...(settled ? { 'data-apogee-hive-settled': '1' } : {}),
              });
              appendPath({
                d: filamentD,
                transform: translate,
                pathLength: '1',
                'stroke-dasharray': dash,
                'data-apogee-hive-filament': '1',
                ...(settled ? { 'data-apogee-hive-settled': '1' } : {}),
              });
            }

            // 3. Outer accent selection halo (concentric offset inside the inter-cell gap)
            if (cell.selected) {
              const selOffset = 1.75;
              const selR = cell.circumradius + selOffset * INV_SQRT3_HALF;
              const selW = selR * 2;
              const selH = selR * SQRT3;
              const selCornerR = outerCornerR + selOffset;
              const selD = buildHexagonPathData(selW, selH, selCornerR, 'flat-top', 0);
              const selTranslate = `translate(${(cell.cx - selW * 0.5).toFixed(2)} ${(cell.cy - selH * 0.5).toFixed(2)})`;
              appendPath({
                d: selD,
                transform: selTranslate,
                'data-apogee-hive-sel-glow': '1',
              });
              appendPath({
                d: selD,
                transform: selTranslate,
                'data-apogee-hive-sel-halo': '1',
              });
            }
          }
        }
      }
    }

    if (anyTopologyChanged && engine) {
      engine.notifySurfaceOrderChanged();
      engine.notifySurfacePositionChanged();
    }
    if (useGpuDelegation) {
      publishSubPanelGlassSurfaces(false);
    }
  };

  const bindPrimaryBridgeMessageListener = () => {
    // Authenticated Primary receiver for Swarm sub-panel Tier-1 GPU Glass geometry bridge.
    // Strictly validates ev.source against tracked local sub-panel iframe contentWindows.
    window.addEventListener(
      'message',
      (ev: MessageEvent) => {
        if (signal.aborted || !rt.stageEnabled()) return;
        if (!ev.source) return;
        const data = ev.data as {
          type?: unknown;
          clipTopPx?: unknown;
          surfaces?: unknown;
        } | null;
        if (!data || typeof data !== 'object') return;
        if (
          data.type !== SUBPANEL_GLASS_READY_TYPE &&
          data.type !== SUBPANEL_GLASS_SURFACES_TYPE
        ) {
          return;
        }
        let matched = rt.cachedSubPanelIframes.find(
          (t) => t.iframe.contentWindow !== null && t.iframe.contentWindow === ev.source
        );
        if (!matched) {
          refreshSubPanelIframes();
          matched = rt.cachedSubPanelIframes.find(
            (t) => t.iframe.contentWindow !== null && t.iframe.contentWindow === ev.source
          );
        }
        if (!matched || !matched.iframe.isConnected) return;

        if (data.type === SUBPANEL_GLASS_READY_TYPE) {
          const eng = rt.ensureSoftGlassEngine();
          postGpuModeToSubPanel(matched, Boolean(eng?.isGpuGlassActive()));
          return;
        }

        if (!Array.isArray(data.surfaces)) return;
        const clipTopPx =
          typeof data.clipTopPx === 'number' && Number.isFinite(data.clipTopPx)
            ? Math.max(0, data.clipTopPx)
            : 0;
        const cleanSurfaces: SubPanelPublishedSurface[] = [];
        const maxCount = Math.min(64, data.surfaces.length);
        for (let i = 0; i < maxCount; i += 1) {
          const raw = data.surfaces[i] as Partial<SubPanelPublishedSurface> | null;
          if (
            !raw ||
            typeof raw !== 'object' ||
            typeof raw.id !== 'string' ||
            raw.id.length === 0 ||
            !Number.isFinite(raw.left) ||
            !Number.isFinite(raw.top) ||
            !Number.isFinite(raw.width) ||
            !Number.isFinite(raw.height) ||
            (raw.width as number) < 2 ||
            (raw.height as number) < 2
          ) {
            continue;
          }
          let shape: SoftGlassShape | undefined;
          if (raw.shape && typeof raw.shape === 'object') {
            if (raw.shape.kind === 'hexagon') {
              shape = {
                kind: 'hexagon',
                orientation: raw.shape.orientation === 'pointy-top' ? 'pointy-top' : 'flat-top',
              };
            } else if (raw.shape.kind === 'rect') {
              shape = { kind: 'rect' };
            }
          }
          let clipRect: GpuGlassClipRect | null = null;
          if (
            raw.clipRect &&
            typeof raw.clipRect === 'object' &&
            Number.isFinite(raw.clipRect.left) &&
            Number.isFinite(raw.clipRect.top) &&
            Number.isFinite(raw.clipRect.right) &&
            Number.isFinite(raw.clipRect.bottom)
          ) {
            clipRect = {
              left: raw.clipRect.left,
              top: raw.clipRect.top,
              right: raw.clipRect.right,
              bottom: raw.clipRect.bottom,
            };
          }
          let edgeAccent: GpuGlassEdgeAccent | null = null;
          if (raw.edgeAccent && typeof raw.edgeAccent === 'object') {
            const ea = raw.edgeAccent as Partial<GpuGlassEdgeAccent>;
            const color = typeof ea.color === 'string' ? ea.color.trim().slice(0, 64) : '';
            const progress =
              typeof ea.progress === 'number' && Number.isFinite(ea.progress)
                ? Math.max(0, Math.min(1, ea.progress))
                : 0;
            const intensity =
              typeof ea.intensity === 'number' && Number.isFinite(ea.intensity)
                ? Math.max(0, Math.min(1.5, ea.intensity))
                : 1;
            const washOpacity =
              typeof ea.washOpacity === 'number' && Number.isFinite(ea.washOpacity)
                ? Math.max(0, Math.min(0.25, ea.washOpacity))
                : 0;
            const outerHaloOpacity =
              typeof ea.outerHaloOpacity === 'number' && Number.isFinite(ea.outerHaloOpacity)
                ? Math.max(0, Math.min(1, ea.outerHaloOpacity))
                : 0;
            const startAngleDeg =
              typeof ea.startAngleDeg === 'number' && Number.isFinite(ea.startAngleDeg)
                ? ea.startAngleDeg
                : -120;
            if (
              color.length > 0 &&
              ((progress > 0.001 && intensity > 0.001) || washOpacity > 0.001)
            ) {
              edgeAccent = {
                color,
                progress,
                startAngleDeg,
                intensity,
                washOpacity,
                outerHaloOpacity,
              };
            }
          }
          cleanSurfaces.push({
            id: raw.id,
            left: raw.left as number,
            top: raw.top as number,
            width: raw.width as number,
            height: raw.height as number,
            cornerRadius:
              typeof raw.cornerRadius === 'number' && Number.isFinite(raw.cornerRadius)
                ? Math.max(0, Math.min(64, raw.cornerRadius))
                : 10,
            squircleExponent:
              typeof raw.squircleExponent === 'number' && Number.isFinite(raw.squircleExponent)
                ? Math.max(2, Math.min(8, raw.squircleExponent))
                : AGY_NATIVE_CIRCULAR_SQUIRCLE,
            shape,
            clipRect,
            zOrder:
              typeof raw.zOrder === 'number' && Number.isFinite(raw.zOrder) ? raw.zOrder : 5,
            edgeAccent,
          });
        }

        const payload = { clipTopPx, surfaces: cleanSurfaces };
        cachedSubPanelPayloads.set(matched.iframe, payload);
        projectSubPanelSurfacesToGpu(matched, payload, true);
      },
      { signal }
    );
  };

  const bindSubPanelBridgeListeners = () => {
    // Authenticated Sub-Panel receiver for Primary's Tier-1 GPU Glass delegation toggle.
    window.addEventListener(
      'message',
      (ev: MessageEvent) => {
        if (signal.aborted) return;
        if (!ev.source || window.parent === window || ev.source !== window.parent) return;
        const data = ev.data as { type?: unknown; enabled?: unknown } | null;
        if (!data || typeof data !== 'object' || data.type !== SUBPANEL_GPU_MODE_TYPE) {
          return;
        }
        const next = Boolean(data.enabled);
        if (next === rt.subPanelGpuDelegated) {
          if (next && rt.stageEnabled()) {
            publishSubPanelGlassSurfaces(true);
          }
          return;
        }
        rt.subPanelGpuDelegated = next;
        rt.lastPublishedSubPanelSig = '';
        if (!next) {
          postSubPanelClearSurfaces();
        }
        if (rt.stageEnabled()) {
          rt.scheduleSubPanelSync();
        }
      },
      { signal }
    );
    window.addEventListener(
      'pagehide',
      () => {
        postSubPanelClearSurfaces();
      },
      { passive: true, signal }
    );
    if (window.parent && window.parent !== window) {
      try {
        window.parent.postMessage({ type: SUBPANEL_GLASS_READY_TYPE }, '*');
      } catch {
        // Ignore cross-origin / detached parent errors.
      }
    }
  };

  return {
    syncAllSubPanelGpuModes,
    forwardPointerToSubPanels,
    clearSubPanelPointerBridge,
    refreshSubPanelIframes,
    isSwarmClipOnlyMutation,
    clearSwarmStickyClips,
    syncSwarmStickyClips,
    cancelSubPanelPublishRaf,
    postSubPanelClearSurfaces,
    publishSubPanelGlassSurfaces,
    scheduleSubPanelGlassPublish,
    detachSubPanelListeners,
    syncSubPanelListeners,
    clearSwarmHiveGlass,
    syncSwarmHiveGlass,
    bindPrimaryBridgeMessageListener,
    bindSubPanelBridgeListeners,
  };
}
