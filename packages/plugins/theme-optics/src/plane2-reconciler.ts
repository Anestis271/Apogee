import type { SoftGlassTargetDescriptor, SoftGlassTargetRole } from '@apogee/kernel';
import type { MotionTier } from '@apogee/protocol';
import { SPRING_PRESETS, resolveEffectiveMotionTier } from '@apogee/motion';
import {
  attachSmoothHeight,
  observePostSmoothHeightResize,
  registerPostResizeBatchHook,
  type GpuGlassClipRect,
  type GpuGlassSurfaceDescriptor,
  type SmoothHeightHandle,
  type SoftGlassEngine,
  type SurfaceHandle,
} from '@apogee/soft-glass';
import {
  ATTR_FLOATING_PRESENCE,
  currentViewportWidths,
  hasSoftGlassAncestor,
  hasSoftGlassDescendant,
  isFloatingOverlayRole,
  measureHostLayoutBox,
  readResizeEntryBox,
  sameElementList,
  sortTargetsAncestorsFirst,
  toggleAttr,
} from './attr-registry';
import { computeVpEdgeFades } from './conversation-fades';
import { createDialogExitGhostController } from './dialog-exit-ghost';
import {
  AGY_NATIVE_CIRCULAR_SQUIRCLE,
  type ManagedConvFadeViewport,
  type ManagedGpuCard,
  type ManagedPlane2Surface,
  type ThemeOpticsRuntime,
} from './runtime-context';

const OVERVIEW_SMOOTH_HEIGHT_PERCEPTUAL_MS = SPRING_PRESETS.smooth.perceptualMs;

const VIEWPORT_CULLED_ROLES: ReadonlySet<SoftGlassTargetRole> = new Set([
  'user-bubble',
  'changed-files-card',
  'artifact-card',
  'step-plan',
  'code-block',
  'swarm-card',
  'page-card',
]);

function compensateSeedWidthForScrollbarGutter(
  prevDims: { w: number; h: number; innerW: number; clientW: number } | undefined,
  vpW: { innerW: number; clientW: number }
): number | undefined {
  let seedWidthPx = prevDims?.w;
  if (
    prevDims &&
    prevDims.innerW > 0 &&
    vpW.innerW > 0 &&
    Math.abs(vpW.innerW - prevDims.innerW) <= 1.5 &&
    prevDims.clientW > 0 &&
    vpW.clientW > 0
  ) {
    const scrollbarDelta = prevDims.clientW - vpW.clientW;
    if (Math.abs(scrollbarDelta) > 0 && Math.abs(scrollbarDelta) <= 24) {
      seedWidthPx = prevDims.w - scrollbarDelta;
    }
  }
  return seedWidthPx;
}

export interface Plane2Reconciler {
  releaseGpuResizeBatchHook(): void;
  ensureGpuResizeBatchHook(): void;
  detachOverflowUnlockObservers(): void;
  bindOverflowUnlockObservers(): void;
  syncPrimaryGpuCardGeometry(immediate?: boolean): void;
  detachAllGpuCards(): void;
  detachAllPlane2Surfaces(): void;
  reconcilePlane2SoftGlass(
    targets: readonly SoftGlassTargetDescriptor[],
    options?: { deferUnchangedGpuGeom?: boolean }
  ): boolean;
  clearDialogExitGhosts(): void;
}

export function createPlane2Reconciler(rt: ThemeOpticsRuntime): Plane2Reconciler {
  const { ctx, signal, doc, stamps, managedPlane2, managedGpuCards } = rt;
  const stampedFloatingPresences = stamps.bucket(ATTR_FLOATING_PRESENCE);
  const dialogExitGhost = createDialogExitGhostController(rt);

  let unregisterGpuResizeBatchHook: (() => void) | null = null;
  let observedOverflowUnlockEls: HTMLElement[] = [];
  let overflowUnlockObserverAc: AbortController | null = null;
  let gpuCardSeq = 0;

  const shouldSuppressSmoothHeight = (el: HTMLElement): boolean => {
    let cur: HTMLElement | null = el;
    while (cur) {
      const apogeePhase = cur.getAttribute('data-apogee-popup-phase');
      if (apogeePhase === 'starting' || apogeePhase === 'ending') {
        return true;
      }
      const dialogPhase = cur.getAttribute('data-apogee-dialog-phase');
      if (dialogPhase === 'starting' || dialogPhase === 'exiting') {
        return true;
      }
      const rawPhase = ctx.host.evaluatePopupPhase(cur).phase;
      if (rawPhase === 'starting' || rawPhase === 'ending') {
        return true;
      }
      cur = cur.parentElement;
    }
    return false;
  };

  const releaseGpuResizeBatchHook = () => {
    if (unregisterGpuResizeBatchHook) {
      try {
        unregisterGpuResizeBatchHook();
      } catch {
        // Ignore already-unregistered batch hook.
      }
      unregisterGpuResizeBatchHook = null;
    }
    rt.gpuCardResizeDirty = false;
    rt.reviewStickyResizeDirty = false;
  };

  const ensureGpuResizeBatchHook = () => {
    if (unregisterGpuResizeBatchHook || signal.aborted) return;
    unregisterGpuResizeBatchHook = registerPostResizeBatchHook(doc, {
      begin: () => {
        rt.gpuCardResizeDirty = false;
        rt.reviewStickyResizeDirty = false;
      },
      end: () => {
        const cardDirty = rt.gpuCardResizeDirty;
        const stickyDirty = rt.reviewStickyResizeDirty;
        rt.gpuCardResizeDirty = false;
        rt.reviewStickyResizeDirty = false;
        if (signal.aborted || !rt.stageEnabled()) return;
        if (cardDirty) {
          if (ctx.surfaceRole === 'primary') {
            syncPrimaryGpuCardGeometry(true);
            rt.syncConversationTopFades(rt.getObservedTopFadeViewports());
            if (managedPlane2.size > 0) {
              rt.softGlassEngine?.notifySurfacePositionChanged();
            }
          } else if (ctx.surfaceRole === 'sub-panel' && rt.subPanelGpuDelegated) {
            rt.cancelSubPanelPublishRaf();
            rt.publishSubPanelGlassSurfaces(false);
          }
        }
        if (stickyDirty && ctx.surfaceRole === 'primary') {
          rt.syncPrimaryReviewStickyCanvases(true);
        }
      },
    });
  };

  const detachOverflowUnlockObservers = () => {
    overflowUnlockObserverAc?.abort();
    overflowUnlockObserverAc = null;
    observedOverflowUnlockEls = [];
  };

  const bindOverflowUnlockObservers = () => {
    if (signal.aborted || ctx.surfaceRole !== 'primary' || !rt.stageEnabled()) {
      detachOverflowUnlockObservers();
      return;
    }
    const seenEls = new Set<HTMLElement>();
    for (const entry of managedPlane2.values()) {
      if (entry.overflowUnlockEl && entry.overflowUnlockEl.isConnected) {
        seenEls.add(entry.overflowUnlockEl);
      }
    }
    for (const entry of managedGpuCards.values()) {
      if (entry.overflowUnlockEl && entry.overflowUnlockEl.isConnected) {
        seenEls.add(entry.overflowUnlockEl);
      }
    }
    const nextEls = Array.from(seenEls);
    if (sameElementList(observedOverflowUnlockEls, nextEls)) return;
    detachOverflowUnlockObservers();
    if (nextEls.length === 0) return;

    const ac = new AbortController();
    overflowUnlockObserverAc = ac;
    observedOverflowUnlockEls = [...nextEls];
    for (const el of nextEls) {
      ctx.domHub.observeMutations(
        el,
        { attributes: true, attributeFilter: ['class', 'style'] },
        () => {
          if (signal.aborted || !rt.stageEnabled()) return;
          rt.schedulePrimarySync();
        },
        ac.signal
      );
    }
  };

  const syncPrimaryGpuCardGeometry = (immediate = false) => {
    if (signal.aborted || ctx.surfaceRole !== 'primary') return;
    if (
      !rt.softGlassEngine ||
      rt.softGlassEngine.isDisposed() ||
      !rt.softGlassEngine.isGpuGlassActive()
    ) {
      return;
    }
    if (managedGpuCards.size === 0) {
      rt.softGlassEngine.clearGpuOwnerSurfaces('primary-cards');
      return;
    }

    // Measure each active conversation scroll viewport ONCE so all in-flow conversation
    // cards inside it share O(1) delta scroll translation + analytical 28px GLSL edge fade.
    const vpSnapshots = new Map<
      HTMLElement,
      {
        meta: ManagedConvFadeViewport;
        clipRect: GpuGlassClipRect;
        scrollTop: number;
        effTopPx: number;
        effBottomPx: number;
      }
    >();
    for (const vp of rt.getObservedTopFadeViewports()) {
      if (!vp.isConnected) continue;
      let vr: DOMRect;
      try {
        vr = vp.getBoundingClientRect();
      } catch {
        continue;
      }
      if (!Number.isFinite(vr.width) || !Number.isFinite(vr.height) || vr.width <= 0 || vr.height <= 0) {
        continue;
      }
      const meta = rt.ensureConvFadeViewportMeta(vp);
      const metrics = computeVpEdgeFades(vp, meta.targetFadePx);
      const scrollTop = metrics?.scrollTop ?? Math.max(0, vp.scrollTop || 0);
      const effTopPx = metrics?.effTopFadePx ?? 0;
      const effBottomPx = metrics?.effBottomFadePx ?? 0;
      meta.scrollTop = scrollTop;
      meta.effTopPx = effTopPx;
      meta.effBottomPx = effBottomPx;
      vpSnapshots.set(vp, {
        meta,
        clipRect: {
          left: vr.left,
          top: vr.top,
          right: vr.right,
          bottom: vr.bottom,
        },
        scrollTop,
        effTopPx,
        effBottomPx,
      });
    }

    const pageVpSnapshots: Array<{
      scroller: HTMLElement;
      stickyHeader: HTMLElement | null;
      groupId: string;
      clipRect: GpuGlassClipRect;
      scrollTop: number;
    }> = [];
    for (const meta of rt.getObservedPageViewports()) {
      if (!meta.scroller.isConnected) continue;
      let sr: DOMRect;
      try {
        sr = meta.scroller.getBoundingClientRect();
      } catch {
        continue;
      }
      if (
        !Number.isFinite(sr.width) ||
        !Number.isFinite(sr.height) ||
        sr.width <= 0 ||
        sr.height <= 0
      ) {
        continue;
      }
      let clipTop = sr.top;
      if (meta.stickyHeader && meta.stickyHeader.isConnected) {
        try {
          const shr = meta.stickyHeader.getBoundingClientRect();
          if (Number.isFinite(shr.bottom) && shr.bottom > clipTop) {
            clipTop = Math.min(sr.bottom, shr.bottom);
          }
        } catch {
          // Ignore detached sticky rect reads.
        }
      }
      const rawScroll = meta.scroller.scrollTop || 0;
      const scrollTop = Number.isFinite(rawScroll) ? Math.max(0, rawScroll) : 0;
      meta.scrollTop = scrollTop;
      pageVpSnapshots.push({
        scroller: meta.scroller,
        stickyHeader: meta.stickyHeader,
        groupId: meta.groupId,
        clipRect: {
          left: sr.left,
          top: clipTop,
          right: sr.right,
          bottom: sr.bottom,
        },
        scrollTop,
      });
    }

    const next: GpuGlassSurfaceDescriptor[] = [];
    const usedScrollGroups = new Map<
      string,
      { scrollTop: number; effTopPx: number; effBottomPx: number }
    >();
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
      let enclosingVp:
        | {
            meta: ManagedConvFadeViewport;
            clipRect: GpuGlassClipRect;
            scrollTop: number;
            effTopPx: number;
            effBottomPx: number;
          }
        | undefined;
      for (const [vp, snap] of vpSnapshots.entries()) {
        if (vp.contains(card.hostEl)) {
          enclosingVp = snap;
          break;
        }
      }
      if (enclosingVp) {
        usedScrollGroups.set(enclosingVp.meta.groupId, {
          scrollTop: enclosingVp.scrollTop,
          effTopPx: enclosingVp.effTopPx,
          effBottomPx: enclosingVp.effBottomPx,
        });
        next.push({
          id: card.id,
          owner: 'primary-cards',
          left: r.left,
          // Store unscrolled reference Y so scroll events translate at O(1) via scrollGroup.offsetY.
          top: r.top + enclosingVp.scrollTop,
          width: r.width,
          height: r.height,
          shape: { kind: 'rect' },
          cornerRadius: card.radiusPx,
          squircleExponent: AGY_NATIVE_CIRCULAR_SQUIRCLE,
          clipRect: enclosingVp.clipRect,
          edgeFadeTopPx: enclosingVp.effTopPx,
          edgeFadeBottomPx: enclosingVp.effBottomPx,
          scrollGroupId: enclosingVp.meta.groupId,
          blitCanvas: card.blitCanvas,
          borderLeftPx: card.borderLeftPx > 0 ? card.borderLeftPx : undefined,
          borderTopPx: card.borderTopPx > 0 ? card.borderTopPx : undefined,
          pointLight: true,
          zOrder: 6,
        });
      } else {
        let enclosingPageVp:
          | {
              scroller: HTMLElement;
              stickyHeader: HTMLElement | null;
              groupId: string;
              clipRect: GpuGlassClipRect;
              scrollTop: number;
            }
          | undefined;
        for (const snap of pageVpSnapshots) {
          if (
            snap.scroller.contains(card.hostEl) &&
            !(snap.stickyHeader && snap.stickyHeader.contains(card.hostEl))
          ) {
            enclosingPageVp = snap;
            break;
          }
        }
        if (enclosingPageVp) {
          usedScrollGroups.set(enclosingPageVp.groupId, {
            scrollTop: enclosingPageVp.scrollTop,
            effTopPx: 0,
            effBottomPx: 0,
          });
          next.push({
            id: card.id,
            owner: 'primary-cards',
            left: r.left,
            top: r.top + enclosingPageVp.scrollTop,
            width: r.width,
            height: r.height,
            shape: { kind: 'rect' },
            cornerRadius: card.radiusPx,
            squircleExponent: AGY_NATIVE_CIRCULAR_SQUIRCLE,
            clipRect: enclosingPageVp.clipRect,
            edgeFadeTopPx: 0,
            edgeFadeBottomPx: 0,
            scrollGroupId: enclosingPageVp.groupId,
            blitCanvas: card.blitCanvas,
            borderLeftPx: card.borderLeftPx > 0 ? card.borderLeftPx : undefined,
            borderTopPx: card.borderTopPx > 0 ? card.borderTopPx : undefined,
            pointLight: true,
            zOrder: 6,
          });
        } else {
          next.push({
            id: card.id,
            owner: 'primary-cards',
            left: r.left,
            top: r.top,
            width: r.width,
            height: r.height,
            shape: { kind: 'rect' },
            cornerRadius: card.radiusPx,
            squircleExponent: AGY_NATIVE_CIRCULAR_SQUIRCLE,
            blitCanvas: card.blitCanvas,
            borderLeftPx: card.borderLeftPx > 0 ? card.borderLeftPx : undefined,
            borderTopPx: card.borderTopPx > 0 ? card.borderTopPx : undefined,
            pointLight: true,
            zOrder: 10,
          });
        }
      }
    }
    for (const [groupId, g] of usedScrollGroups) {
      // Defer scroll-group render here so `replaceGpuOwnerSurfaces(..., immediate)` performs
      // one authoritative render with both updated scroll state and updated surface geometry.
      rt.softGlassEngine.setGpuScrollGroupState(groupId, g.scrollTop, g.effTopPx, g.effBottomPx, {
        deferBlitOnly: true,
      });
    }
    rt.softGlassEngine.replaceGpuOwnerSurfaces('primary-cards', next, undefined, immediate);
  };

  const releaseGpuInnerClear = (el: HTMLElement | null, excluding?: ManagedGpuCard) => {
    if (!el) return;
    for (const other of managedGpuCards.values()) {
      if (other !== excluding && other.innerClearEl === el) return;
    }
    for (const other of managedPlane2.values()) {
      if (other.innerClearEl === el) return;
    }
    el.removeAttribute('data-apogee-glass-inner-clear');
  };

  const releaseGpuOverflowUnlock = (el: HTMLElement | null, excluding?: ManagedGpuCard) => {
    if (!el) return;
    for (const other of managedGpuCards.values()) {
      if (other !== excluding && other.overflowUnlockEl === el) return;
    }
    for (const other of managedPlane2.values()) {
      if (other.overflowUnlockEl === el) return;
    }
    el.removeAttribute('data-apogee-glass-overflow-unlock');
  };

  const detachManagedGpuCard = (entry: ManagedGpuCard) => {
    try {
      entry.unobserveResize();
    } catch {
      // Ignore already-unobserved element.
    }
    try {
      entry.smoothHeight?.dispose();
    } catch {
      // Ignore already-disposed SmoothHeight handle.
    }
    releaseGpuInnerClear(entry.innerClearEl, entry);
    releaseGpuOverflowUnlock(entry.overflowUnlockEl, entry);
    entry.innerClearEl = null;
    if (entry.blitCanvas && entry.blitCanvas.parentElement) {
      entry.blitCanvas.remove();
    }
    entry.hostEl.removeAttribute('data-apogee-gpu-glass-blitted');
    entry.hostEl.removeAttribute('data-apogee-gpu-host-static');
    entry.hostEl.removeAttribute('data-apogee-gpu-host-auto-z');
    entry.hostEl.removeAttribute('data-apogee-gpu-glass-host');
    entry.hostEl.removeAttribute('data-apogee-glass-role');
  };

  const detachAllGpuCards = () => {
    for (const entry of managedGpuCards.values()) {
      detachManagedGpuCard(entry);
    }
    managedGpuCards.clear();
    if (ctx.surfaceRole === 'primary') {
      rt.softGlassEngine?.clearGpuOwnerSurfaces('primary-cards');
    }
  };

  const clearDialogEnterTimers = (entry: ManagedPlane2Surface) => {
    if (entry.dialogEnterRafId !== null) {
      const view = doc.defaultView ?? window;
      const caf = view.cancelAnimationFrame ?? cancelAnimationFrame;
      if (typeof caf === 'function') {
        caf.call(view, entry.dialogEnterRafId);
      }
      entry.dialogEnterRafId = null;
    }
    if (entry.dialogEnterTimerId !== null) {
      clearTimeout(entry.dialogEnterTimerId);
      entry.dialogEnterTimerId = null;
    }
    if (entry.dialogEnterAc) {
      entry.dialogEnterAc.abort();
      entry.dialogEnterAc = null;
    }
  };

  const isAncestorBackdrop = (backdropEl: HTMLElement | null, hostEl: HTMLElement): boolean =>
    backdropEl !== null && backdropEl !== hostEl && backdropEl.contains(hostEl);

  /**
   * Preserves native sub-1 resting opacity on opaque-fill sibling scrims (e.g. `bg-black opacity-50`)
   * before neutralizing host `@keyframes` with `opacity: var(--apogee-dialog-backdrop-opacity, 1)`.
   * Never captures transient `0` or mid-keyframe opacity on translucent fills (e.g. `bg-black/30`).
   */
  const clearBackdropOpacityVar = (el: HTMLElement) => {
    if (el.style.getPropertyValue('--apogee-dialog-backdrop-opacity')) {
      el.style.removeProperty('--apogee-dialog-backdrop-opacity');
    }
  };

  const stampDialogBackdrop = (backdropEl: HTMLElement, isAncestor: boolean) => {
    if (!isAncestor) {
      const view = doc.defaultView;
      try {
        const cs = view?.getComputedStyle(backdropEl);
        if (cs) {
          const bgAlpha = ctx.host.parseCssColorAlpha(cs.backgroundColor);
          const rawOp = Number.parseFloat(cs.opacity ?? '1');
          const hasAnim = Boolean(cs.animationName && cs.animationName !== 'none');
          if (bgAlpha >= 0.99 && !hasAnim && Number.isFinite(rawOp) && rawOp > 0.01 && rawOp < 0.99) {
            const nextVal = String(rawOp);
            if (backdropEl.style.getPropertyValue('--apogee-dialog-backdrop-opacity') !== nextVal) {
              backdropEl.style.setProperty('--apogee-dialog-backdrop-opacity', nextVal);
            }
          } else {
            clearBackdropOpacityVar(backdropEl);
          }
        }
      } catch {
        // Ignore style read errors on detached backdrops.
      }
    } else {
      clearBackdropOpacityVar(backdropEl);
    }
    backdropEl.setAttribute('data-apogee-dialog-backdrop', isAncestor ? 'ancestor' : 'sibling');
  };

  const clearDialogEnterState = (entry: ManagedPlane2Surface) => {
    clearDialogEnterTimers(entry);
    entry.dialogPhase = 'steady';
    entry.hostEl.removeAttribute('data-apogee-dialog-phase');
    if (entry.modalWrapperEl) {
      entry.modalWrapperEl.removeAttribute('data-apogee-dialog-phase');
    }
    if (entry.dialogBackdropEl) {
      entry.dialogBackdropEl.removeAttribute('data-apogee-dialog-phase');
    }
  };

  const startDialogEntering = (entry: ManagedPlane2Surface, liveTier: MotionTier) => {
    clearDialogEnterTimers(entry);
    if (
      signal.aborted ||
      !rt.stageEnabled() ||
      managedPlane2.get(entry.hostEl) !== entry ||
      !entry.hostEl.isConnected ||
      ctx.host.isDialogClosed(entry.hostEl) ||
      liveTier === 'off'
    ) {
      clearDialogEnterState(entry);
      return;
    }
    // Force prior pose style commit before transitioning to `entering`.
    void entry.hostEl.offsetWidth;
    entry.dialogPhase = 'entering';
    entry.dialogEnteredOnce = true;
    entry.hostEl.setAttribute('data-apogee-dialog-phase', 'entering');
    if (entry.modalWrapperEl) {
      entry.modalWrapperEl.removeAttribute('data-apogee-dialog-phase');
    }
    if (entry.dialogBackdropEl) {
      entry.dialogBackdropEl.removeAttribute('data-apogee-dialog-phase');
    }
    const settleDialogEnter = () => {
      if (managedPlane2.get(entry.hostEl) !== entry || entry.dialogPhase !== 'entering') return;
      clearDialogEnterState(entry);
      entry.smoothHeight?.reset();
      dialogExitGhost.refreshDialogSnapshot(entry, entry.dialogBackdropEl);
      if (!signal.aborted && rt.stageEnabled()) {
        rt.softGlassEngine?.notifySurfacePositionChanged();
      }
    };
    const enterAc = new AbortController();
    entry.dialogEnterAc = enterAc;
    entry.hostEl.addEventListener(
      'transitionend',
      (ev: Event) => {
        const prop = (ev as TransitionEvent).propertyName;
        const isHostTransform =
          ev.target === entry.hostEl && (!prop || prop === 'transform');
        const isPlateOpacity =
          ev.target === entry.plateEl && (!prop || prop === 'opacity');
        if (isHostTransform || isPlateOpacity) {
          settleDialogEnter();
        }
      },
      { passive: true, signal: enterAc.signal }
    );
    const fallbackMs =
      liveTier === 'reduced' ? 160 : SPRING_PRESETS.smooth.durationMs + 40;
    entry.dialogEnterTimerId = setTimeout(settleDialogEnter, fallbackMs);
    rt.softGlassEngine?.notifySurfacePositionChanged();
  };

  const computeSettingsBodyRadiusPx = (host: HTMLElement, radiusPx: number): number => {
    const cs = doc.defaultView?.getComputedStyle(host);
    const bL = cs ? Number.parseFloat(cs.borderLeftWidth || '0') || 0 : 0;
    const inset = Number.isFinite(bL) && bL > 0 && bL <= 4 ? bL : 0;
    return Number(Math.max(0, radiusPx - inset).toFixed(2));
  };

  const releaseSurfaceAuxAttr = (
    el: HTMLElement | null,
    attr:
      | 'data-apogee-glass-inner-clear'
      | 'data-apogee-modal-wrapper'
      | 'data-apogee-dialog-shell'
      | 'data-apogee-dialog-backdrop'
      | 'data-apogee-glass-scroll-body'
      | 'data-apogee-glass-overflow-unlock'
      | 'data-apogee-floating-shelf'
      | 'data-apogee-floating-presence'
      | 'data-apogee-comment-editor'
      | 'data-apogee-comment-container'
      | 'data-apogee-settings-body'
      | 'data-apogee-settings-sidebar'
      | 'data-apogee-settings-sidebar-sticky',
    field:
      | 'innerClearEl'
      | 'modalWrapperEl'
      | 'dialogShellEl'
      | 'dialogBackdropEl'
      | 'scrollBodyEl'
      | 'overflowUnlockEl'
      | 'floatingShelfEl'
      | 'floatingPresenceEl'
      | 'commentEditorEl'
      | 'commentContainerEl'
      | 'settingsBodyEl'
      | 'settingsSidebarEl'
      | 'settingsSidebarStickyEl',
    excluding: ManagedPlane2Surface
  ) => {
    if (!el) return;
    if (field === 'floatingPresenceEl' && stampedFloatingPresences.has(el) && el.isConnected) {
      return;
    }
    for (const other of managedPlane2.values()) {
      if (other !== excluding && other[field] === el) return;
    }
    if (field === 'innerClearEl') {
      for (const other of managedGpuCards.values()) {
        if (other.innerClearEl === el) return;
      }
    }
    if (field === 'overflowUnlockEl') {
      for (const other of managedGpuCards.values()) {
        if (other.overflowUnlockEl === el) return;
      }
    }
    el.removeAttribute(attr);
    if (field === 'scrollBodyEl') {
      el.style.removeProperty('--apogee-glass-scroll-radius');
    } else if (field === 'settingsBodyEl') {
      el.style.removeProperty('--apogee-settings-radius');
    } else if (field === 'dialogBackdropEl') {
      clearBackdropOpacityVar(el);
    }
  };

  const detachManagedSurface = (entry: ManagedPlane2Surface) => {
    rt.clearFloatingButtonSuspendTimer(entry);
    dialogExitGhost.untrackDialog(entry.hostEl);
    clearDialogEnterState(entry);
    releaseSurfaceAuxAttr(entry.innerClearEl, 'data-apogee-glass-inner-clear', 'innerClearEl', entry);
    releaseSurfaceAuxAttr(entry.modalWrapperEl, 'data-apogee-modal-wrapper', 'modalWrapperEl', entry);
    releaseSurfaceAuxAttr(entry.dialogShellEl, 'data-apogee-dialog-shell', 'dialogShellEl', entry);
    releaseSurfaceAuxAttr(
      entry.dialogBackdropEl,
      'data-apogee-dialog-backdrop',
      'dialogBackdropEl',
      entry
    );
    releaseSurfaceAuxAttr(
      entry.scrollBodyEl,
      'data-apogee-glass-scroll-body',
      'scrollBodyEl',
      entry
    );
    releaseSurfaceAuxAttr(
      entry.overflowUnlockEl,
      'data-apogee-glass-overflow-unlock',
      'overflowUnlockEl',
      entry
    );
    releaseSurfaceAuxAttr(
      entry.floatingShelfEl,
      'data-apogee-floating-shelf',
      'floatingShelfEl',
      entry
    );
    releaseSurfaceAuxAttr(
      entry.floatingPresenceEl,
      'data-apogee-floating-presence',
      'floatingPresenceEl',
      entry
    );
    releaseSurfaceAuxAttr(
      entry.commentEditorEl,
      'data-apogee-comment-editor',
      'commentEditorEl',
      entry
    );
    releaseSurfaceAuxAttr(
      entry.commentContainerEl,
      'data-apogee-comment-container',
      'commentContainerEl',
      entry
    );
    releaseSurfaceAuxAttr(
      entry.settingsBodyEl,
      'data-apogee-settings-body',
      'settingsBodyEl',
      entry
    );
    releaseSurfaceAuxAttr(
      entry.settingsSidebarEl,
      'data-apogee-settings-sidebar',
      'settingsSidebarEl',
      entry
    );
    releaseSurfaceAuxAttr(
      entry.settingsSidebarStickyEl,
      'data-apogee-settings-sidebar-sticky',
      'settingsSidebarStickyEl',
      entry
    );
    entry.innerClearEl = null;
    entry.modalWrapperEl = null;
    entry.dialogShellEl = null;
    entry.dialogBackdropEl = null;
    entry.dialogBackdropIsAncestor = false;
    entry.scrollBodyEl = null;
    entry.overflowUnlockEl = null;
    entry.overflowUnlockMode = null;
    entry.floatingShelfEl = null;
    entry.floatingPresenceEl = null;
    entry.commentEditorEl = null;
    entry.commentContainerEl = null;
    entry.settingsBodyEl = null;
    entry.settingsSidebarEl = null;
    entry.settingsSidebarStickyEl = null;
    try {
      entry.smoothHeight?.dispose();
    } catch {
      // Ignore already-disposed SmoothHeight handle.
    }
    try {
      entry.handle.dispose();
    } catch {
      // Ignore already-disposed handle.
    }
    entry.glassEl.removeAttribute('data-apogee-glass-attached');
    entry.hostEl.removeAttribute('data-apogee-floating-btn-hidden');
    entry.hostEl.removeAttribute('data-apogee-floating-composer');
    if (entry.plateEl) {
      entry.plateEl.remove();
      entry.hostEl.removeAttribute('data-apogee-glass-host');
      entry.hostEl.removeAttribute('data-apogee-glass-role');
      entry.hostEl.removeAttribute('data-apogee-leaf-host-static');
      entry.hostEl.removeAttribute('data-apogee-leaf-host-auto-z');
      entry.hostEl.removeAttribute('data-apogee-hive-detail-card');
    } else {
      entry.hostEl.removeAttribute('data-apogee-glass-role');
      entry.hostEl.removeAttribute('data-apogee-hive-detail-card');
    }
  };

  const detachAllPlane2Surfaces = () => {
    dialogExitGhost.clearAll();
    rt.detachFloatingButtonObservers();
    detachOverflowUnlockObservers();
    for (const entry of managedPlane2.values()) {
      detachManagedSurface(entry);
    }
    managedPlane2.clear();
  };

  const reconcilePlane2SoftGlass = (
    targets: readonly SoftGlassTargetDescriptor[],
    options?: { deferUnchangedGpuGeom?: boolean }
  ): boolean => {
    const canUseGpuForTarget = (target: SoftGlassTargetDescriptor): boolean => {
      if (!target.gpuGlassEligible) return false;
      if (ctx.surfaceRole === 'primary') {
        return Boolean(rt.softGlassEngine?.isGpuGlassActive());
      }
      if (ctx.surfaceRole === 'sub-panel') {
        return rt.subPanelGpuDelegated;
      }
      return false;
    };

    const gpuTargetsRaw: SoftGlassTargetDescriptor[] = [];
    const svgTargetsRaw: SoftGlassTargetDescriptor[] = [];
    for (const target of targets) {
      if (canUseGpuForTarget(target)) {
        gpuTargetsRaw.push(target);
      } else {
        svgTargetsRaw.push(target);
      }
    }
    // Always attach outer DOM ancestors strictly before deeper descendants across BOTH
    // Tier-1 GPU and Tier-2 SVG so a nested GPU-eligible inline card can never invert
    // anti-nesting priority over an enclosing Tier-2 host (composer / dialog / overview).
    const orderedTargets = sortTargetsAncestorsFirst(targets);
    const gpuTargets = gpuTargetsRaw;
    const svgTargets = svgTargetsRaw;

    const vpW = currentViewportWidths(doc);
    const replacedCardDims = new Map<
      string,
      { w: number; h: number; innerW: number; clientW: number }
    >();

    const nextAllSmoothKeys = new Set<string>();
    for (const target of targets) {
      if (target.smoothHeightKey) {
        nextAllSmoothKeys.add(target.smoothHeightKey);
      }
    }

    const captureReplacedDims = (entry: {
      hostEl: HTMLElement;
      smoothHeightKey?: string;
      lastLayoutW: number;
      lastLayoutH: number;
      lastViewportInnerW: number;
      lastDocClientW: number;
    }) => {
      if (!entry.smoothHeightKey || !nextAllSmoothKeys.has(entry.smoothHeightKey)) return;
      let prevW = entry.lastLayoutW;
      let prevH = entry.lastLayoutH;
      let prevInnerW = entry.lastViewportInnerW;
      let prevClientW = entry.lastDocClientW;
      if (entry.hostEl.isConnected) {
        const live = measureHostLayoutBox(entry.hostEl);
        if (live.w >= 8 && live.h >= 8) {
          prevW = live.w;
          prevH = live.h;
          prevInnerW = vpW.innerW;
          prevClientW = vpW.clientW;
        }
      }
      if (prevW >= 8 && prevH >= 8) {
        replacedCardDims.set(entry.smoothHeightKey, {
          w: prevW,
          h: prevH,
          innerW: prevInnerW,
          clientW: prevClientW,
        });
      }
    };

    // --- A. Reconcile Tier-1 GPU Glass cards (`composer-context-bar` & delegated Swarm Overview cards) ---
    const nextGpuByHost = new Map<HTMLElement, SoftGlassTargetDescriptor>();
    for (const target of gpuTargets) {
      nextGpuByHost.set(target.element, target);
    }
    let gpuTopologyChanged = false;
    for (const [hostEl, entry] of Array.from(managedGpuCards.entries())) {
      const next = nextGpuByHost.get(hostEl);
      const nextSmoothAllowed = Boolean(next && !next.disableSmoothHeight);
      if (
        !next ||
        !hostEl.isConnected ||
        next.role !== entry.role ||
        nextSmoothAllowed !== entry.smoothHeightAllowed
      ) {
        captureReplacedDims(entry);
        detachManagedGpuCard(entry);
        managedGpuCards.delete(hostEl);
        gpuTopologyChanged = true;
      }
    }

    // First detach any SVG surfaces that migrated to GPU (or disappeared) BEFORE attaching GPU hosts
    const nextSvgByHost = new Map<HTMLElement, SoftGlassTargetDescriptor>();
    for (const target of svgTargets) {
      nextSvgByHost.set(target.element, target);
    }

    const reconcileEffectiveTier = resolveEffectiveMotionTier(
      rt.latestCfg.theme.motion,
      doc.defaultView
    );
    let topologyChanged = false;

    // 1. Detach removed, disconnected, migrated, or mode-changed Tier-2 SVG surfaces
    for (const [hostEl, entry] of Array.from(managedPlane2.entries())) {
      const next = nextSvgByHost.get(hostEl);
      const nextSmoothAllowed = Boolean(next && !next.disableSmoothHeight);
      const cancelDialogEnding = Boolean(
        next?.dialogEnding &&
          (reconcileEffectiveTier === 'off' || !entry.dialogEnteredOnce)
      );
      if (
        !next ||
        !hostEl.isConnected ||
        next.mountMode !== entry.mountMode ||
        next.role !== entry.role ||
        nextSmoothAllowed !== entry.smoothHeightAllowed ||
        (entry.plateEl && !entry.plateEl.isConnected) ||
        cancelDialogEnding
      ) {
        if (!hostEl.isConnected && entry.role === 'dialog') {
          dialogExitGhost.spawnExitGhost(entry, reconcileEffectiveTier);
        }
        captureReplacedDims(entry);
        detachManagedSurface(entry);
        managedPlane2.delete(hostEl);
        topologyChanged = true;
      }
    }

    // Resolve Tier-2 SVG engine lazily without allocating a sub-panel context when idle.
    let engine: SoftGlassEngine | null = null;
    if (ctx.surfaceRole === 'sub-panel' && svgTargets.length === 0) {
      detachAllPlane2Surfaces();
    } else {
      engine = svgTargets.length > 0 ? rt.ensureSoftGlassEngine() : rt.softGlassEngine;
      if (!engine) {
        detachAllPlane2Surfaces();
      }
    }

    const attachOrUpdateGpuTarget = (target: SoftGlassTargetDescriptor) => {
      const wantsInFlowBlit =
        ctx.surfaceRole === 'primary' &&
        (target.role === 'user-bubble' ||
          target.role === 'changed-files-card' ||
          target.role === 'artifact-card' ||
          target.role === 'step-plan' ||
          target.role === 'code-block' ||
          target.role === 'page-card' ||
          target.role === 'page-control');

      const existing = managedGpuCards.get(target.element);
      if (existing) {
        if (Math.abs(existing.radiusPx - target.radiusPx) >= 0.5) {
          existing.radiusPx = target.radiusPx;
        }
        const nextInnerClear = target.innerClearElement ?? null;
        if (existing.innerClearEl !== nextInnerClear) {
          releaseGpuInnerClear(existing.innerClearEl, existing);
          existing.innerClearEl = nextInnerClear;
          if (nextInnerClear) {
            nextInnerClear.setAttribute('data-apogee-glass-inner-clear', '1');
          }
        }
        if (wantsInFlowBlit) {
          const nextOverflowUnlock = target.overflowUnlockElement ?? null;
          const nextOverflowMode = nextOverflowUnlock
            ? (target.overflowUnlockMode ?? 'visible')
            : null;
          if (
            existing.overflowUnlockEl !== nextOverflowUnlock ||
            existing.overflowUnlockMode !== nextOverflowMode
          ) {
            if (existing.overflowUnlockEl !== nextOverflowUnlock) {
              releaseGpuOverflowUnlock(existing.overflowUnlockEl, existing);
            }
            existing.overflowUnlockEl = nextOverflowUnlock;
            existing.overflowUnlockMode = nextOverflowMode;
            if (nextOverflowUnlock && nextOverflowMode) {
              if (
                nextOverflowUnlock.getAttribute('data-apogee-glass-overflow-unlock') !==
                nextOverflowMode
              ) {
                nextOverflowUnlock.setAttribute(
                  'data-apogee-glass-overflow-unlock',
                  nextOverflowMode
                );
              }
            }
          }
        }
        if (existing.smoothHeightKey && !existing.smoothHeight?.isAnimating()) {
          const box = measureHostLayoutBox(existing.hostEl);
          if (box.w >= 8 && box.h >= 8) {
            existing.lastLayoutW = box.w;
            existing.lastLayoutH = box.h;
            existing.lastViewportInnerW = vpW.innerW;
            existing.lastDocClientW = vpW.clientW;
          }
        }
        return;
      }

      if (
        hasSoftGlassAncestor(target.element, target.role) ||
        hasSoftGlassDescendant(target.element)
      ) {
        return;
      }

      target.element.setAttribute('data-apogee-gpu-glass-host', '1');
      target.element.setAttribute('data-apogee-glass-role', target.role);

      let blitCanvas: HTMLCanvasElement | null = null;
      let borderLeftPx = 0;
      let borderTopPx = 0;
      let overflowUnlockEl: HTMLElement | null = null;
      let overflowUnlockMode: 'visible' | 'clip-x' | null = null;
      if (wantsInFlowBlit) {
        const cs = doc.defaultView?.getComputedStyle(target.element);
        const isStatic =
          !cs ||
          cs.position === '' ||
          cs.position === 'static' ||
          target.element.getAttribute('data-apogee-seg-static') === '1';
        const isAutoZ =
          !cs ||
          cs.zIndex === '' ||
          cs.zIndex === 'auto' ||
          target.element.getAttribute('data-apogee-seg-auto-z') === '1';
        target.element.setAttribute('data-apogee-gpu-glass-blitted', '1');
        if (isStatic) {
          target.element.setAttribute('data-apogee-gpu-host-static', '1');
        } else {
          target.element.removeAttribute('data-apogee-gpu-host-static');
        }
        if (isAutoZ) {
          target.element.setAttribute('data-apogee-gpu-host-auto-z', '1');
        } else {
          target.element.removeAttribute('data-apogee-gpu-host-auto-z');
        }
        overflowUnlockEl = target.overflowUnlockElement ?? null;
        overflowUnlockMode = overflowUnlockEl ? (target.overflowUnlockMode ?? 'visible') : null;
        if (overflowUnlockEl && overflowUnlockMode) {
          overflowUnlockEl.setAttribute('data-apogee-glass-overflow-unlock', overflowUnlockMode);
        }
        blitCanvas = doc.createElement('canvas');
        blitCanvas.setAttribute('data-apogee-owned', '1');
        blitCanvas.setAttribute('data-apogee-gpu-glass-plate', '1');
        const bL = cs ? Number.parseFloat(cs.borderLeftWidth || '0') || 0 : 0;
        const bT = cs ? Number.parseFloat(cs.borderTopWidth || '0') || 0 : 0;
        borderLeftPx = Number.isFinite(bL) && bL > 0 ? bL : 0;
        borderTopPx = Number.isFinite(bT) && bT > 0 ? bT : 0;
        target.element.prepend(blitCanvas);
      }

      const innerClearEl = target.innerClearElement ?? null;
      if (innerClearEl) {
        innerClearEl.setAttribute('data-apogee-glass-inner-clear', '1');
      }

      const smoothHeightAllowed = !target.disableSmoothHeight;
      const wantsSmoothHeight =
        smoothHeightAllowed &&
        (target.role === 'swarm-card' ||
          target.role === 'changed-files-card' ||
          target.role === 'artifact-card' ||
          target.role === 'step-plan' ||
          target.role === 'code-block' ||
          target.role === 'page-card');
      let entryRef: ManagedGpuCard | null = null;
      let smoothHeight: SmoothHeightHandle | null = null;

      if (wantsSmoothHeight) {
        const effectiveTier: MotionTier = resolveEffectiveMotionTier(
          rt.latestCfg.theme.motion,
          doc.defaultView
        );
        const prevDims = target.smoothHeightKey
          ? replacedCardDims.get(target.smoothHeightKey)
          : undefined;
        const seedWidthPx = compensateSeedWidthForScrollbarGutter(prevDims, vpW);
        smoothHeight = attachSmoothHeight(target.element, {
          perceptualMs: SPRING_PRESETS.morph.perceptualMs,
          clipMode: 'overflow-clip',
          motionTier: effectiveTier,
          disabled: effectiveTier !== 'precision',
          initialHeightPx: prevDims?.h,
          initialWidthPx: seedWidthPx,
          shouldSuppress: shouldSuppressSmoothHeight,
          onAnimationFrame: () => {
            if (signal.aborted || !rt.stageEnabled()) return;
            if (ctx.surfaceRole === 'sub-panel') {
              rt.cancelSubPanelPublishRaf();
              rt.publishSubPanelGlassSurfaces(false);
            } else if (ctx.surfaceRole === 'primary') {
              syncPrimaryGpuCardGeometry(true);
            }
          },
          onAnimationStateChange: (animating) => {
            if (signal.aborted || !rt.stageEnabled()) return;
            if (ctx.surfaceRole === 'sub-panel') {
              rt.cancelSubPanelPublishRaf();
              rt.publishSubPanelGlassSurfaces(false);
              if (!animating) {
                const settled = measureHostLayoutBox(target.element);
                if (entryRef && settled.w >= 8 && settled.h >= 8) {
                  const settledVp = currentViewportWidths(doc);
                  entryRef.lastLayoutW = settled.w;
                  entryRef.lastLayoutH = settled.h;
                  entryRef.lastViewportInnerW = settledVp.innerW;
                  entryRef.lastDocClientW = settledVp.clientW;
                }
                rt.scheduleSubPanelSync();
              }
            } else if (ctx.surfaceRole === 'primary') {
              syncPrimaryGpuCardGeometry(true);
              if (!animating) {
                const settled = measureHostLayoutBox(target.element);
                if (entryRef && settled.w >= 8 && settled.h >= 8) {
                  const settledVp = currentViewportWidths(doc);
                  entryRef.lastLayoutW = settled.w;
                  entryRef.lastLayoutH = settled.h;
                  entryRef.lastViewportInnerW = settledVp.innerW;
                  entryRef.lastDocClientW = settledVp.clientW;
                }
                rt.syncConversationTopFades(rt.getObservedTopFadeViewports());
              }
            }
          },
        });
      }

      gpuCardSeq += 1;
      const initBox = measureHostLayoutBox(target.element);
      ensureGpuResizeBatchHook();
      const unobserveResize = observePostSmoothHeightResize(doc, target.element, (roEntry) => {
        if (!entryRef || signal.aborted || !target.element.isConnected) return;
        const box = readResizeEntryBox(target.element, roEntry);
        if (box.w < 2 || box.h < 2) return;
        const widthChanged = Math.abs(box.w - entryRef.lastObservedW) > 0.5;
        const heightChanged = Math.abs(box.h - entryRef.lastObservedH) > 0.5;
        if (!widthChanged && !heightChanged) return;
        entryRef.lastObservedW = box.w;
        entryRef.lastObservedH = box.h;
        // While SmoothHeight is actively pumping WAAPI height frames on an invariant width,
        // its own `onAnimationFrame`/`onAnimationStateChange` handles lockstep GPU syncing.
        if (!widthChanged && entryRef.smoothHeight?.isAnimating()) {
          return;
        }
        rt.gpuCardResizeDirty = true;
      });
      const gpuEntry: ManagedGpuCard = {
        id: target.smoothHeightKey
          ? `card:${target.smoothHeightKey}`
          : `card:${target.role}-${gpuCardSeq}`,
        hostEl: target.element,
        role: target.role,
        blitCanvas,
        borderLeftPx,
        borderTopPx,
        innerClearEl,
        overflowUnlockEl,
        overflowUnlockMode,
        smoothHeightAllowed,
        smoothHeightKey: target.smoothHeightKey,
        radiusPx: target.radiusPx,
        lastLayoutW: initBox.w,
        lastLayoutH: initBox.h,
        lastObservedW: initBox.w,
        lastObservedH: initBox.h,
        lastViewportInnerW: vpW.innerW,
        lastDocClientW: vpW.clientW,
        smoothHeight,
        unobserveResize,
      };
      entryRef = gpuEntry;
      managedGpuCards.set(target.element, gpuEntry);
      gpuTopologyChanged = true;
    };

    const attachOrUpdateSvgTarget = (
      target: SoftGlassTargetDescriptor,
      activeEngine: SoftGlassEngine
    ) => {
      const existing = managedPlane2.get(target.element);
      if (existing) {
        if (Math.abs(existing.radiusPx - target.radiusPx) >= 0.5) {
          existing.radiusPx = target.radiusPx;
          existing.handle.updateParams({ cornerRadius: target.radiusPx });
          if (existing.scrollBodyEl) {
            existing.scrollBodyEl.style.setProperty(
              '--apogee-glass-scroll-radius',
              `${Math.max(0, target.radiusPx)}px`
            );
          }
          if (existing.settingsBodyEl) {
            existing.settingsBodyEl.style.setProperty(
              '--apogee-settings-radius',
              `${computeSettingsBodyRadiusPx(existing.hostEl, target.radiusPx)}px`
            );
          }
        }
        if (existing.role === 'floating-button') {
          rt.syncFloatingButtonHiddenAttr(existing, Boolean(target.hiddenByOpacity));
        }
        const nextInnerClear = target.innerClearElement ?? null;
        if (existing.innerClearEl !== nextInnerClear) {
          releaseSurfaceAuxAttr(
            existing.innerClearEl,
            'data-apogee-glass-inner-clear',
            'innerClearEl',
            existing
          );
          existing.innerClearEl = nextInnerClear;
          if (nextInnerClear) {
            nextInnerClear.setAttribute('data-apogee-glass-inner-clear', '1');
          }
        }
        const nextModalWrapper = target.modalWrapper ?? null;
        if (existing.modalWrapperEl !== nextModalWrapper) {
          if (existing.modalWrapperEl) {
            existing.modalWrapperEl.removeAttribute('data-apogee-dialog-phase');
          }
          releaseSurfaceAuxAttr(
            existing.modalWrapperEl,
            'data-apogee-modal-wrapper',
            'modalWrapperEl',
            existing
          );
          existing.modalWrapperEl = nextModalWrapper;
          if (nextModalWrapper) {
            nextModalWrapper.setAttribute('data-apogee-modal-wrapper', '1');
            if (existing.dialogPhase === 'exiting') {
              nextModalWrapper.setAttribute('data-apogee-dialog-phase', 'exiting');
            }
          }
        }
        const nextDialogShell = target.dialogShellElement ?? null;
        if (existing.dialogShellEl !== nextDialogShell) {
          releaseSurfaceAuxAttr(
            existing.dialogShellEl,
            'data-apogee-dialog-shell',
            'dialogShellEl',
            existing
          );
          existing.dialogShellEl = nextDialogShell;
          if (nextDialogShell) {
            nextDialogShell.setAttribute('data-apogee-dialog-shell', '1');
          }
        }
        const prevDialogBackdrop = existing.dialogBackdropEl;
        const prevDialogBackdropIsAncestor = existing.dialogBackdropIsAncestor;
        const nextDialogBackdrop = target.dialogBackdropElement ?? null;
        const nextDialogBackdropIsAncestor = isAncestorBackdrop(nextDialogBackdrop, existing.hostEl);
        if (
          existing.dialogBackdropEl !== nextDialogBackdrop ||
          existing.dialogBackdropIsAncestor !== nextDialogBackdropIsAncestor
        ) {
          if (existing.dialogBackdropEl && existing.dialogBackdropEl !== nextDialogBackdrop) {
            existing.dialogBackdropEl.removeAttribute('data-apogee-dialog-phase');
            releaseSurfaceAuxAttr(
              existing.dialogBackdropEl,
              'data-apogee-dialog-backdrop',
              'dialogBackdropEl',
              existing
            );
          }
          existing.dialogBackdropEl = nextDialogBackdrop;
          existing.dialogBackdropIsAncestor = nextDialogBackdropIsAncestor;
          if (nextDialogBackdrop) {
            stampDialogBackdrop(nextDialogBackdrop, nextDialogBackdropIsAncestor);
            if (existing.dialogPhase === 'exiting') {
              nextDialogBackdrop.setAttribute('data-apogee-dialog-phase', 'exiting');
            }
          }
        }
        if (existing.role === 'dialog') {
          if (target.dialogEnding) {
            if (existing.dialogPhase !== 'exiting') {
              clearDialogEnterTimers(existing);
              existing.smoothHeight?.reset();
              existing.dialogPhase = 'exiting';
              existing.hostEl.setAttribute('data-apogee-dialog-phase', 'exiting');
              if (existing.modalWrapperEl) {
                existing.modalWrapperEl.setAttribute('data-apogee-dialog-phase', 'exiting');
              }
              if (existing.dialogBackdropEl) {
                existing.dialogBackdropEl.setAttribute('data-apogee-dialog-phase', 'exiting');
              } else if (
                prevDialogBackdrop &&
                !prevDialogBackdropIsAncestor &&
                !prevDialogBackdrop.isConnected
              ) {
                dialogExitGhost.spawnBackdropExitOnly(existing, reconcileEffectiveTier);
              }
              rt.softGlassEngine?.notifySurfacePositionChanged();
            } else if (
              !existing.dialogBackdropEl &&
              prevDialogBackdrop &&
              !prevDialogBackdropIsAncestor &&
              !prevDialogBackdrop.isConnected
            ) {
              dialogExitGhost.spawnBackdropExitOnly(existing, reconcileEffectiveTier);
            } else if (
              existing.dialogBackdropEl &&
              existing.dialogBackdropEl.getAttribute('data-apogee-dialog-phase') !== 'exiting'
            ) {
              existing.dialogBackdropEl.setAttribute('data-apogee-dialog-phase', 'exiting');
            }
          } else {
            if (existing.dialogPhase === 'exiting') {
              // Interruptible mid-flight reopen: cancel any backdrop-only ghost and smoothly
              // reverse straight into `entering`.
              dialogExitGhost.clearAll();
              existing.smoothHeight?.reset();
              startDialogEntering(existing, reconcileEffectiveTier);
            }
            dialogExitGhost.refreshDialogSnapshot(existing, existing.dialogBackdropEl);
          }
        }
        const nextScrollBody = target.scrollBodyElement ?? null;
        if (existing.scrollBodyEl !== nextScrollBody) {
          releaseSurfaceAuxAttr(
            existing.scrollBodyEl,
            'data-apogee-glass-scroll-body',
            'scrollBodyEl',
            existing
          );
          existing.scrollBodyEl = nextScrollBody;
          if (nextScrollBody) {
            nextScrollBody.setAttribute('data-apogee-glass-scroll-body', '1');
            nextScrollBody.style.setProperty(
              '--apogee-glass-scroll-radius',
              `${Math.max(0, existing.radiusPx)}px`
            );
          }
        }
        const nextOverflowUnlock = target.overflowUnlockElement ?? null;
        const nextOverflowMode = nextOverflowUnlock
          ? (target.overflowUnlockMode ?? 'visible')
          : null;
        if (
          existing.overflowUnlockEl !== nextOverflowUnlock ||
          existing.overflowUnlockMode !== nextOverflowMode
        ) {
          if (existing.overflowUnlockEl !== nextOverflowUnlock) {
            releaseSurfaceAuxAttr(
              existing.overflowUnlockEl,
              'data-apogee-glass-overflow-unlock',
              'overflowUnlockEl',
              existing
            );
          }
          existing.overflowUnlockEl = nextOverflowUnlock;
          existing.overflowUnlockMode = nextOverflowMode;
          if (nextOverflowUnlock && nextOverflowMode) {
            if (
              nextOverflowUnlock.getAttribute('data-apogee-glass-overflow-unlock') !==
              nextOverflowMode
            ) {
              nextOverflowUnlock.setAttribute(
                'data-apogee-glass-overflow-unlock',
                nextOverflowMode
              );
            }
          }
        }
        const nextFloatingShelf = target.floatingShelfElement ?? null;
        if (existing.floatingShelfEl !== nextFloatingShelf) {
          releaseSurfaceAuxAttr(
            existing.floatingShelfEl,
            'data-apogee-floating-shelf',
            'floatingShelfEl',
            existing
          );
          existing.floatingShelfEl = nextFloatingShelf;
          if (nextFloatingShelf) {
            nextFloatingShelf.setAttribute('data-apogee-floating-shelf', '1');
          }
        }
        const nextFloatingPresence = target.floatingPresenceElement ?? null;
        if (existing.floatingPresenceEl !== nextFloatingPresence) {
          releaseSurfaceAuxAttr(
            existing.floatingPresenceEl,
            'data-apogee-floating-presence',
            'floatingPresenceEl',
            existing
          );
          existing.floatingPresenceEl = nextFloatingPresence;
          if (nextFloatingPresence) {
            nextFloatingPresence.setAttribute('data-apogee-floating-presence', '1');
          }
        }
        const nextCommentEditor = target.commentEditorElement ?? null;
        if (existing.commentEditorEl !== nextCommentEditor) {
          releaseSurfaceAuxAttr(
            existing.commentEditorEl,
            'data-apogee-comment-editor',
            'commentEditorEl',
            existing
          );
          existing.commentEditorEl = nextCommentEditor;
          if (nextCommentEditor) {
            nextCommentEditor.setAttribute('data-apogee-comment-editor', '1');
          }
        }
        const nextCommentContainer = target.commentContainerElement ?? null;
        if (existing.commentContainerEl !== nextCommentContainer) {
          releaseSurfaceAuxAttr(
            existing.commentContainerEl,
            'data-apogee-comment-container',
            'commentContainerEl',
            existing
          );
          existing.commentContainerEl = nextCommentContainer;
          if (nextCommentContainer) {
            nextCommentContainer.setAttribute('data-apogee-comment-container', '1');
          }
        }
        const nextSettingsBody = target.settingsBodyElement ?? null;
        if (existing.settingsBodyEl !== nextSettingsBody) {
          releaseSurfaceAuxAttr(
            existing.settingsBodyEl,
            'data-apogee-settings-body',
            'settingsBodyEl',
            existing
          );
          existing.settingsBodyEl = nextSettingsBody;
          if (nextSettingsBody) {
            nextSettingsBody.setAttribute('data-apogee-settings-body', '1');
          }
        }
        if (existing.settingsBodyEl) {
          const nextSettingsRadius = `${computeSettingsBodyRadiusPx(
            existing.hostEl,
            existing.radiusPx
          )}px`;
          if (
            existing.settingsBodyEl.style.getPropertyValue('--apogee-settings-radius') !==
            nextSettingsRadius
          ) {
            existing.settingsBodyEl.style.setProperty(
              '--apogee-settings-radius',
              nextSettingsRadius
            );
          }
        }
        const nextSettingsSidebar = target.settingsSidebarElement ?? null;
        if (existing.settingsSidebarEl !== nextSettingsSidebar) {
          releaseSurfaceAuxAttr(
            existing.settingsSidebarEl,
            'data-apogee-settings-sidebar',
            'settingsSidebarEl',
            existing
          );
          existing.settingsSidebarEl = nextSettingsSidebar;
          if (nextSettingsSidebar) {
            nextSettingsSidebar.setAttribute('data-apogee-settings-sidebar', '1');
          }
        }
        const nextSettingsSidebarSticky = target.settingsSidebarStickyElement ?? null;
        if (existing.settingsSidebarStickyEl !== nextSettingsSidebarSticky) {
          releaseSurfaceAuxAttr(
            existing.settingsSidebarStickyEl,
            'data-apogee-settings-sidebar-sticky',
            'settingsSidebarStickyEl',
            existing
          );
          existing.settingsSidebarStickyEl = nextSettingsSidebarSticky;
          if (nextSettingsSidebarSticky) {
            nextSettingsSidebarSticky.setAttribute('data-apogee-settings-sidebar-sticky', '1');
          }
        }
        const nextIsFloatingComposer = Boolean(target.isFloatingComposer);
        if (existing.isFloatingComposer !== nextIsFloatingComposer) {
          existing.isFloatingComposer = nextIsFloatingComposer;
          toggleAttr(existing.hostEl, 'data-apogee-floating-composer', nextIsFloatingComposer);
        }
        if (
          existing.mountMode === 'leaf-plate' &&
          existing.mountedWithInlineRelative &&
          existing.hostEl.style.position === ''
        ) {
          existing.mountedWithInlineRelative = false;
          const liveCs = doc.defaultView?.getComputedStyle(existing.hostEl);
          if (!liveCs || liveCs.position === '' || liveCs.position === 'static') {
            existing.hostEl.setAttribute('data-apogee-leaf-host-static', '1');
          }
        }
        if (existing.smoothHeightKey && !existing.smoothHeight?.isAnimating()) {
          const box = measureHostLayoutBox(existing.hostEl);
          if (box.w >= 8 && box.h >= 8) {
            existing.lastLayoutW = box.w;
            existing.lastLayoutH = box.h;
            existing.lastViewportInnerW = vpW.innerW;
            existing.lastDocClientW = vpW.clientW;
          }
        }
        return;
      }

      if (target.mountMode === 'leaf-plate') {
        if (target.role === 'dialog' && target.dialogEnding) {
          return;
        }
        const allowsChildSubmenus =
          isFloatingOverlayRole(target.role) || Boolean(target.isFloatingComposer);
        if (
          hasSoftGlassAncestor(target.element, target.role) ||
          hasSoftGlassDescendant(target.element, allowsChildSubmenus)
        ) {
          return;
        }
        if (target.role === 'dialog') {
          // Cancel any in-flight exit ghost immediately so reopening never overlaps two modals.
          dialogExitGhost.clearAll();
        }
        const cs = doc.defaultView?.getComputedStyle(target.element);
        const isStatic =
          !cs ||
          cs.position === '' ||
          cs.position === 'static' ||
          target.element.getAttribute('data-apogee-seg-static') === '1';
        const mountedWithInlineRelative =
          !isStatic && target.element.style.position === 'relative';
        const isAutoZ =
          !cs ||
          cs.zIndex === '' ||
          cs.zIndex === 'auto' ||
          target.element.getAttribute('data-apogee-seg-auto-z') === '1';
        const initialHidden =
          target.role === 'floating-button' ? Boolean(target.hiddenByOpacity) : false;

        target.element.setAttribute('data-apogee-glass-host', 'leaf-plate');
        target.element.setAttribute('data-apogee-glass-role', target.role);
        if (target.isFloatingComposer) {
          target.element.setAttribute('data-apogee-floating-composer', '1');
        }
        if (isStatic) {
          target.element.setAttribute('data-apogee-leaf-host-static', '1');
        } else {
          target.element.removeAttribute('data-apogee-leaf-host-static');
        }
        if (isAutoZ) {
          target.element.setAttribute('data-apogee-leaf-host-auto-z', '1');
        } else {
          target.element.removeAttribute('data-apogee-leaf-host-auto-z');
        }
        if (target.role === 'floating-button') {
          toggleAttr(target.element, 'data-apogee-floating-btn-hidden', initialHidden);
        }
        if (target.role === 'swarm-card' && target.smoothHeightKey === 'hv-card') {
          target.element.setAttribute('data-apogee-hive-detail-card', '1');
        }
        const innerClearEl = target.innerClearElement ?? null;
        if (innerClearEl) {
          innerClearEl.setAttribute('data-apogee-glass-inner-clear', '1');
        }
        const modalWrapperEl = target.modalWrapper ?? null;
        if (modalWrapperEl) {
          modalWrapperEl.setAttribute('data-apogee-modal-wrapper', '1');
        }
        const dialogShellEl = target.dialogShellElement ?? null;
        if (dialogShellEl) {
          dialogShellEl.setAttribute('data-apogee-dialog-shell', '1');
        }
        const dialogBackdropEl = target.dialogBackdropElement ?? null;
        const dialogBackdropIsAncestor = isAncestorBackdrop(dialogBackdropEl, target.element);
        if (dialogBackdropEl) {
          stampDialogBackdrop(dialogBackdropEl, dialogBackdropIsAncestor);
        }
        const scrollBodyEl = target.scrollBodyElement ?? null;
        if (scrollBodyEl) {
          scrollBodyEl.setAttribute('data-apogee-glass-scroll-body', '1');
          scrollBodyEl.style.setProperty(
            '--apogee-glass-scroll-radius',
            `${Math.max(0, target.radiusPx)}px`
          );
        }
        const overflowUnlockEl = target.overflowUnlockElement ?? null;
        const overflowUnlockMode = overflowUnlockEl
          ? (target.overflowUnlockMode ?? 'visible')
          : null;
        if (overflowUnlockEl && overflowUnlockMode) {
          overflowUnlockEl.setAttribute('data-apogee-glass-overflow-unlock', overflowUnlockMode);
        }
        const floatingShelfEl = target.floatingShelfElement ?? null;
        if (floatingShelfEl) {
          floatingShelfEl.setAttribute('data-apogee-floating-shelf', '1');
        }
        const floatingPresenceEl = target.floatingPresenceElement ?? null;
        if (floatingPresenceEl) {
          floatingPresenceEl.setAttribute('data-apogee-floating-presence', '1');
        }
        const commentEditorEl = target.commentEditorElement ?? null;
        if (commentEditorEl) {
          commentEditorEl.setAttribute('data-apogee-comment-editor', '1');
        }
        const commentContainerEl = target.commentContainerElement ?? null;
        if (commentContainerEl) {
          commentContainerEl.setAttribute('data-apogee-comment-container', '1');
        }
        const settingsBodyEl = target.settingsBodyElement ?? null;
        if (settingsBodyEl) {
          settingsBodyEl.setAttribute('data-apogee-settings-body', '1');
          settingsBodyEl.style.setProperty(
            '--apogee-settings-radius',
            `${computeSettingsBodyRadiusPx(target.element, target.radiusPx)}px`
          );
        }
        const settingsSidebarEl = target.settingsSidebarElement ?? null;
        if (settingsSidebarEl) {
          settingsSidebarEl.setAttribute('data-apogee-settings-sidebar', '1');
        }
        const settingsSidebarStickyEl = target.settingsSidebarStickyElement ?? null;
        if (settingsSidebarStickyEl) {
          settingsSidebarStickyEl.setAttribute('data-apogee-settings-sidebar-sticky', '1');
        }

        const plate = doc.createElement('div');
        plate.setAttribute('data-apogee-owned', '1');
        plate.setAttribute('data-apogee-glass-plate', '1');
        target.element.prepend(plate);

        plate.setAttribute('data-apogee-glass-attached', '1');

        const smoothHeightAllowed = !target.disableSmoothHeight;
        const wantsSmoothHeight =
          smoothHeightAllowed &&
          (target.role === 'composer' ||
            target.role === 'takeover-card' ||
            target.role === 'changed-files-card' ||
            target.role === 'artifact-card' ||
            target.role === 'step-plan' ||
            target.role === 'code-block' ||
            target.role === 'page-card' ||
            target.role === 'dialog' ||
            target.role === 'menu' ||
            target.role === 'popover' ||
            target.role === 'overview' ||
            target.role === 'swarm-card');

        let handle: SurfaceHandle | null = null;
        let entryRef: ManagedPlane2Surface | null = null;
        let smoothHeight: SmoothHeightHandle | null = null;
        const effectiveTier: MotionTier = resolveEffectiveMotionTier(
          rt.latestCfg.theme.motion,
          doc.defaultView
        );

        if (wantsSmoothHeight) {
          const prevDims = target.smoothHeightKey
            ? replacedCardDims.get(target.smoothHeightKey)
            : undefined;
          const seedWidthPx = compensateSeedWidthForScrollbarGutter(prevDims, vpW);
          const hasContextBarGpuCard = (): boolean => {
            for (const card of managedGpuCards.values()) {
              if (card.role === 'composer-context-bar' && card.hostEl.isConnected) {
                return true;
              }
            }
            return false;
          };
          smoothHeight = attachSmoothHeight(target.element, {
            perceptualMs:
              target.role === 'overview'
                ? OVERVIEW_SMOOTH_HEIGHT_PERCEPTUAL_MS
                : SPRING_PRESETS.morph.perceptualMs,
            clipMode: target.role === 'composer' ? 'composer-flex' : 'overflow-clip',
            motionTier: effectiveTier,
            disabled: effectiveTier !== 'precision',
            initialHeightPx: prevDims?.h,
            initialWidthPx: seedWidthPx,
            shouldSuppress: shouldSuppressSmoothHeight,
            ...(target.role === 'composer' && ctx.surfaceRole === 'primary'
              ? {
                  onAnimationFrame: () => {
                    if (!signal.aborted && rt.stageEnabled() && hasContextBarGpuCard()) {
                      syncPrimaryGpuCardGeometry(true);
                    }
                  },
                }
              : {}),
            onAnimationStateChange: (animating) => {
              if (!animating) {
                const settledW = plate.offsetWidth || target.element.offsetWidth;
                const settledH = plate.offsetHeight || target.element.offsetHeight;
                if (settledW >= 2 && settledH >= 2) {
                  handle?.updateGeometry({ width: settledW, height: settledH });
                  if (entryRef) {
                    const settledVp = currentViewportWidths(doc);
                    entryRef.lastLayoutW = settledW;
                    entryRef.lastLayoutH = settledH;
                    entryRef.lastViewportInnerW = settledVp.innerW;
                    entryRef.lastDocClientW = settledVp.clientW;
                  }
                }
                if (!signal.aborted && rt.stageEnabled()) {
                  if (
                    target.role === 'composer' &&
                    ctx.surfaceRole === 'primary' &&
                    hasContextBarGpuCard()
                  ) {
                    syncPrimaryGpuCardGeometry(true);
                  }
                  rt.softGlassEngine?.notifySurfacePositionChanged();
                  if (ctx.surfaceRole === 'sub-panel') {
                    rt.scheduleSubPanelSync();
                  }
                }
              }
            },
          });
        }

        const useViewportCulling = VIEWPORT_CULLED_ROLES.has(target.role);
        const allowParametric = target.role !== 'floating-button';
        handle = activeEngine.attachSurface(plate, {
          shape: { kind: 'rect' },
          params: {
            cornerRadius: target.radiusPx,
            squircleExponent: AGY_NATIVE_CIRCULAR_SQUIRCLE,
          },
          viewportCulling: useViewportCulling,
          sizeQuantization: 4,
          allowParametric,
          pointLightLayer: 'local-underlay',
          label: target.role,
        });
        if (target.role === 'floating-button' && initialHidden) {
          // Hidden floating buttons start strictly suspended (0 SVG blurs / 0 GPU cost).
          handle.setFilterSuspended(true);
        }

        const initBox = measureHostLayoutBox(target.element);
        const entry: ManagedPlane2Surface = {
          hostEl: target.element,
          glassEl: plate,
          plateEl: plate,
          role: target.role,
          mountMode: 'leaf-plate',
          smoothHeightAllowed,
          smoothHeightKey: target.smoothHeightKey,
          radiusPx: target.radiusPx,
          hiddenByOpacity: initialHidden,
          suspendTimerId: null,
          suspendAc: null,
          innerClearEl,
          modalWrapperEl,
          dialogShellEl,
          dialogBackdropEl,
          dialogBackdropIsAncestor,
          scrollBodyEl,
          overflowUnlockEl,
          overflowUnlockMode,
          floatingShelfEl,
          floatingPresenceEl,
          commentEditorEl,
          commentContainerEl,
          settingsBodyEl,
          settingsSidebarEl,
          settingsSidebarStickyEl,
          isFloatingComposer: Boolean(target.isFloatingComposer),
          mountedWithInlineRelative,
          dialogPhase: 'steady',
          dialogEnteredOnce: true,
          dialogEnterRafId: null,
          dialogEnterTimerId: null,
          dialogEnterAc: null,
          lastLayoutW: initBox.w,
          lastLayoutH: initBox.h,
          lastViewportInnerW: vpW.innerW,
          lastDocClientW: vpW.clientW,
          handle,
          smoothHeight,
        };
        entryRef = entry;
        managedPlane2.set(target.element, entry);
        if (target.role === 'dialog') {
          // Snapshot live backdrop appearance BEFORE applying Frame-0 `starting` transparency.
          dialogExitGhost.trackDialog(entry, dialogBackdropEl);
        }
        if (
          target.role === 'dialog' &&
          effectiveTier !== 'off' &&
          !ctx.host.isDialogClosed(target.element)
        ) {
          const view = doc.defaultView ?? window;
          const raf = view.requestAnimationFrame ?? requestAnimationFrame;
          if (typeof raf === 'function') {
            entry.dialogPhase = 'starting';
            entry.dialogEnteredOnce = false;
            target.element.setAttribute('data-apogee-dialog-phase', 'starting');
            if (dialogBackdropEl) {
              dialogBackdropEl.setAttribute('data-apogee-dialog-phase', 'starting');
            }
            entry.dialogEnterRafId = raf.call(view, () => {
              entry.dialogEnterRafId = null;
              const liveTier = resolveEffectiveMotionTier(
                rt.latestCfg.theme.motion,
                doc.defaultView
              );
              startDialogEntering(entry, liveTier);
            });
          }
        }
        topologyChanged = true;
      } else {
        // Runtime ancestor + descendant anti-nesting guard for direct surfaces
        if (
          hasSoftGlassAncestor(target.element, target.role) ||
          hasSoftGlassDescendant(target.element)
        ) {
          return;
        }
        target.element.setAttribute('data-apogee-glass-role', target.role);
        target.element.setAttribute('data-apogee-glass-attached', '1');

        const useViewportCulling = VIEWPORT_CULLED_ROLES.has(target.role);
        const handle = activeEngine.attachSurface(target.element, {
          shape: { kind: 'rect' },
          params: {
            cornerRadius: target.radiusPx,
            squircleExponent: AGY_NATIVE_CIRCULAR_SQUIRCLE,
          },
          viewportCulling: useViewportCulling,
          sizeQuantization: 4,
          label: target.role,
        });
        const initBox = measureHostLayoutBox(target.element);
        managedPlane2.set(target.element, {
          hostEl: target.element,
          glassEl: target.element,
          plateEl: null,
          role: target.role,
          mountMode: 'direct',
          smoothHeightAllowed: !target.disableSmoothHeight,
          smoothHeightKey: target.smoothHeightKey,
          radiusPx: target.radiusPx,
          hiddenByOpacity: false,
          suspendTimerId: null,
          suspendAc: null,
          innerClearEl: null,
          modalWrapperEl: null,
          dialogShellEl: null,
          dialogBackdropEl: null,
          dialogBackdropIsAncestor: false,
          scrollBodyEl: null,
          overflowUnlockEl: null,
          overflowUnlockMode: null,
          floatingShelfEl: null,
          floatingPresenceEl: null,
          commentEditorEl: null,
          commentContainerEl: null,
          settingsBodyEl: null,
          settingsSidebarEl: null,
          settingsSidebarStickyEl: null,
          isFloatingComposer: false,
          mountedWithInlineRelative: false,
          dialogPhase: 'steady',
          dialogEnteredOnce: true,
          dialogEnterRafId: null,
          dialogEnterTimerId: null,
          dialogEnterAc: null,
          lastLayoutW: initBox.w,
          lastLayoutH: initBox.h,
          lastViewportInnerW: vpW.innerW,
          lastDocClientW: vpW.clientW,
          handle,
          smoothHeight: null,
        });
        topologyChanged = true;
      }
    };

    // Unified outer-ancestor-first pass across Tier-1 GPU & Tier-2 SVG targets.
    for (const target of orderedTargets) {
      if (canUseGpuForTarget(target)) {
        attachOrUpdateGpuTarget(target);
      } else if (engine) {
        attachOrUpdateSvgTarget(target, engine);
      }
    }

    if (ctx.surfaceRole === 'primary') {
      const deferGpuGeom = Boolean(options?.deferUnchangedGpuGeom) && !gpuTopologyChanged;
      if (!deferGpuGeom) {
        syncPrimaryGpuCardGeometry(gpuTopologyChanged);
      }
    } else if (ctx.surfaceRole === 'sub-panel' && rt.subPanelGpuDelegated) {
      rt.publishSubPanelGlassSurfaces(false);
    }

    if (engine) {
      rt.bindFloatingButtonObservers();
      bindOverflowUnlockObservers();
      if (topologyChanged) {
        engine.notifySurfaceOrderChanged();
      }
    }
    return topologyChanged || gpuTopologyChanged;
  };

  return {
    releaseGpuResizeBatchHook,
    ensureGpuResizeBatchHook,
    detachOverflowUnlockObservers,
    bindOverflowUnlockObservers,
    syncPrimaryGpuCardGeometry,
    detachAllGpuCards,
    detachAllPlane2Surfaces,
    reconcilePlane2SoftGlass,
    clearDialogExitGhosts: () => dialogExitGhost.clearAll(),
  };
}
