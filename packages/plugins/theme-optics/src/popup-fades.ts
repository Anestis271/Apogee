import type { PopupFadeHostDescriptor } from '@apogee/kernel';
import type { MotionTier } from '@apogee/protocol';
import { CUBIC_PRESETS, SPRING_PRESETS, resolveEffectiveMotionTier } from '@apogee/motion';
import {
  ATTR_TOGGLE_GROUP,
  isOwnedOnlyChildListMutation,
  sameElementList,
  toggleAttr,
} from './attr-registry';
import type {
  ManagedPlane2Surface,
  ManagedPopupFadeHost,
  ThemeOpticsRuntime,
} from './runtime-context';

/**
 * Bounded safety fallback for suspending floating-button Soft Glass backdrop-filter
 * when `transitionend` does not fire (e.g. headless DOM or cancelled transition).
 * Derived directly from the micro opacity fade token (`CUBIC_PRESETS.micro.durationMs`).
 */
const FLOATING_BTN_SUSPEND_FALLBACK_MS = CUBIC_PRESETS.micro.durationMs + 20;

export interface PopupFadesController {
  detachFloatingButtonObservers(): void;
  clearFloatingButtonSuspendTimer(entry: ManagedPlane2Surface): void;
  syncFloatingButtonHiddenAttr(entry: ManagedPlane2Surface, hidden: boolean): void;
  bindFloatingButtonObservers(): void;
  detachAllPopupFadeHosts(): void;
  syncPopupFadeHosts(descriptors: readonly PopupFadeHostDescriptor[]): void;
  syncPopupsNow(): void;
  schedulePortalSync(): void;
  detachPortalObservers(): void;
  bindPortalObservers(): void;
}

export function createPopupFadesController(rt: ThemeOpticsRuntime): PopupFadesController {
  const { ctx, signal, doc, managedPlane2, managedPopupFadeHosts } = rt;

  let observedFloatingBtnEls: HTMLElement[] = [];
  let floatingBtnObserverAc: AbortController | null = null;
  let observedPortalRoots: HTMLElement[] = [];
  let portalObserverAc: AbortController | null = null;
  let portalSyncQueued = false;
  let syncingPopupsNow = false;

  const detachFloatingButtonObservers = () => {
    floatingBtnObserverAc?.abort();
    floatingBtnObserverAc = null;
    observedFloatingBtnEls = [];
  };

  const clearFloatingButtonSuspendTimer = (entry: ManagedPlane2Surface) => {
    if (entry.suspendTimerId !== null) {
      clearTimeout(entry.suspendTimerId);
      entry.suspendTimerId = null;
    }
    if (entry.suspendAc) {
      entry.suspendAc.abort();
      entry.suspendAc = null;
    }
  };

  const syncFloatingButtonHiddenAttr = (entry: ManagedPlane2Surface, hidden: boolean) => {
    const next = Boolean(hidden);
    if (entry.hiddenByOpacity === next) {
      toggleAttr(entry.hostEl, 'data-apogee-floating-btn-hidden', next);
      return;
    }
    clearFloatingButtonSuspendTimer(entry);
    entry.hiddenByOpacity = next;
    if (!next) {
      // Restore SVG backdrop-filter synchronously BEFORE removing hidden attr so Frame 0
      // enters with full Soft Glass (zero black flash).
      entry.handle.setFilterSuspended(false);
      toggleAttr(entry.hostEl, 'data-apogee-floating-btn-hidden', false);
    } else {
      toggleAttr(entry.hostEl, 'data-apogee-floating-btn-hidden', true);
      const effectiveTier = resolveEffectiveMotionTier(rt.latestCfg.theme.motion, doc.defaultView);
      if (effectiveTier === 'off') {
        entry.handle.setFilterSuspended(true);
      } else {
        const settleSuspend = () => {
          clearFloatingButtonSuspendTimer(entry);
          if (!signal.aborted && entry.hiddenByOpacity && managedPlane2.get(entry.hostEl) === entry) {
            entry.handle.setFilterSuspended(true);
          }
        };
        const suspendAc = new AbortController();
        entry.suspendAc = suspendAc;
        signal.addEventListener('abort', () => clearFloatingButtonSuspendTimer(entry), {
          once: true,
          signal: suspendAc.signal,
        });
        const onFadeTransitionDone = (ev: Event) => {
          const prop = (ev as TransitionEvent).propertyName;
          if (prop && prop !== 'opacity') return;
          const target = ev.target;
          if (
            target === entry.hostEl ||
            target === entry.glassEl ||
            (target instanceof Element && target.parentElement === entry.hostEl)
          ) {
            settleSuspend();
          }
        };
        entry.hostEl.addEventListener('transitionend', onFadeTransitionDone, {
          passive: true,
          signal: suspendAc.signal,
        });
        entry.hostEl.addEventListener('transitioncancel', onFadeTransitionDone, {
          passive: true,
          signal: suspendAc.signal,
        });
        entry.suspendTimerId = setTimeout(settleSuspend, FLOATING_BTN_SUSPEND_FALLBACK_MS);
      }
    }
    if (!signal.aborted && rt.stageEnabled()) {
      rt.softGlassEngine?.notifySurfacePositionChanged();
    }
  };

  const bindFloatingButtonObservers = () => {
    if (signal.aborted || !rt.stageEnabled()) {
      detachFloatingButtonObservers();
      return;
    }
    const btns: HTMLElement[] = [];
    for (const entry of managedPlane2.values()) {
      if (entry.role === 'floating-button' && entry.hostEl.isConnected) {
        btns.push(entry.hostEl);
      }
    }
    if (sameElementList(observedFloatingBtnEls, btns)) return;
    detachFloatingButtonObservers();
    if (btns.length === 0) return;

    const ac = new AbortController();
    floatingBtnObserverAc = ac;
    observedFloatingBtnEls = [...btns];
    const floatingBtnAttrs = [...ctx.host.getObservedHostAttributes().floatingButton];
    for (const btn of btns) {
      ctx.domHub.observeMutations(
        btn,
        { attributes: true, attributeFilter: floatingBtnAttrs },
        () => {
          if (signal.aborted || !rt.stageEnabled()) return;
          const entry = managedPlane2.get(btn);
          if (!entry || entry.role !== 'floating-button') return;
          syncFloatingButtonHiddenAttr(entry, ctx.host.isElementFadedOut(btn));
        },
        ac.signal
      );
    }
  };

  const clearPopupFadeSettle = (entry: ManagedPopupFadeHost) => {
    if (entry.enterRafId !== null) {
      const view = doc.defaultView ?? window;
      const caf = view.cancelAnimationFrame ?? cancelAnimationFrame;
      if (typeof caf === 'function') {
        caf.call(view, entry.enterRafId);
      }
      entry.enterRafId = null;
    }
    if (entry.timerId !== null) {
      clearTimeout(entry.timerId);
      entry.timerId = null;
    }
    if (entry.settleAc) {
      entry.settleAc.abort();
      entry.settleAc = null;
    }
  };

  const detachPopupFadeHost = (entry: ManagedPopupFadeHost) => {
    clearPopupFadeSettle(entry);
    entry.element.removeAttribute('data-apogee-popup-fade-host');
    entry.element.removeAttribute('data-apogee-popup-timing');
    entry.element.removeAttribute('data-apogee-popup-side');
    entry.element.removeAttribute('data-apogee-popup-motion');
    entry.element.removeAttribute('data-apogee-popup-phase');
  };

  const detachAllPopupFadeHosts = () => {
    for (const entry of managedPopupFadeHosts.values()) {
      detachPopupFadeHost(entry);
    }
    managedPopupFadeHosts.clear();
  };

  const applyPopupPhaseTransition = (
    entry: ManagedPopupFadeHost,
    el: HTMLElement,
    rawPhase: 'starting' | 'ending' | 'steady',
    instant: boolean,
    timing: 'overview' | 'overlay',
    mode: 'self' | 'ancestor',
    effectiveMotion: MotionTier
  ) => {
    if (instant || effectiveMotion === 'off') {
      clearPopupFadeSettle(entry);
      entry.phase = 'steady';
      if (el.hasAttribute('data-apogee-popup-phase')) {
        el.removeAttribute('data-apogee-popup-phase');
      }
      return;
    }

    if (rawPhase === 'starting') {
      clearPopupFadeSettle(entry);
      entry.phase = 'starting';
      if (el.getAttribute('data-apogee-popup-phase') !== 'starting') {
        el.setAttribute('data-apogee-popup-phase', 'starting');
      }
      return;
    }

    if (rawPhase === 'ending') {
      clearPopupFadeSettle(entry);
      entry.phase = 'ending';
      if (el.getAttribute('data-apogee-popup-phase') !== 'ending') {
        el.setAttribute('data-apogee-popup-phase', 'ending');
      }
      return;
    }

    // rawPhase === 'steady'
    if (entry.phase === 'starting') {
      clearPopupFadeSettle(entry);
      entry.phase = 'entering';
      el.setAttribute('data-apogee-popup-phase', 'entering');

      const activeEntry = entry;
      const settle = () => {
        if (managedPopupFadeHosts.get(el) !== activeEntry) return;
        clearPopupFadeSettle(activeEntry);
        if (activeEntry.phase !== 'entering') return;
        activeEntry.phase = 'steady';
        if (el.isConnected && el.getAttribute('data-apogee-popup-phase') === 'entering') {
          el.removeAttribute('data-apogee-popup-phase');
        }
        if (!signal.aborted && rt.stageEnabled()) {
          rt.softGlassEngine?.notifySurfacePositionChanged();
        }
      };

      const settleAc = new AbortController();
      activeEntry.settleAc = settleAc;
      el.addEventListener(
        'transitionend',
        (ev: Event) => {
          const prop = (ev as TransitionEvent).propertyName;
          const isHostTransform = ev.target === el && (!prop || prop === 'transform');
          const isPlateOpacity =
            ev.target instanceof Element &&
            ev.target.getAttribute('data-apogee-glass-plate') === '1' &&
            (!prop || prop === 'opacity') &&
            (mode === 'self'
              ? ev.target.parentElement === el
              : ev.target.closest('[data-apogee-popup-fade-host]') === el);
          if (isHostTransform || isPlateOpacity) {
            settle();
          }
        },
        { passive: true, signal: settleAc.signal }
      );
      const fallbackMs =
        effectiveMotion === 'reduced'
          ? 160
          : timing === 'overview'
            ? SPRING_PRESETS.smooth.durationMs + 40
            : SPRING_PRESETS.snappy.durationMs + 40;
      activeEntry.timerId = setTimeout(settle, fallbackMs);

      // Kick point-light out of any Frame-0 `starting` effectiveOpacity=0 cache immediately.
      rt.softGlassEngine?.notifySurfacePositionChanged();
    } else if (entry.phase !== 'entering') {
      clearPopupFadeSettle(entry);
      entry.phase = 'steady';
      if (el.hasAttribute('data-apogee-popup-phase')) {
        el.removeAttribute('data-apogee-popup-phase');
      }
    }
  };

  /**
   * Zero-reflow pre-sync of already-tracked popup fade hosts BEFORE any `getBoundingClientRect()`
   * or `getComputedStyle()` call can force a Blink style recalc. Delegates raw host phase
   * evaluation to `HostAdapter.evaluatePopupPhase()` (SSOT) so transient mismatch between host
   * transition mutations and `data-apogee-popup-phase` never cancels transitions mid-microtask.
   */
  const preSyncTrackedPopupPhases = () => {
    if (managedPopupFadeHosts.size === 0) return;
    const effectiveMotion = resolveEffectiveMotionTier(rt.latestCfg.theme.motion, doc.defaultView);
    for (const [el, entry] of managedPopupFadeHosts.entries()) {
      if (!el.isConnected) continue;
      const evalPhase = ctx.host.evaluatePopupPhase(el);
      if (entry.enterRafId !== null && !evalPhase.instant && effectiveMotion !== 'off') {
        continue;
      }
      const timing: 'overview' | 'overlay' =
        el.getAttribute('data-apogee-popup-timing') === 'overview' ? 'overview' : 'overlay';
      const mode: 'self' | 'ancestor' =
        el.getAttribute('data-apogee-popup-fade-host') === 'ancestor' ? 'ancestor' : 'self';
      applyPopupPhaseTransition(
        entry,
        el,
        evalPhase.phase,
        evalPhase.instant,
        timing,
        mode,
        effectiveMotion
      );
    }
  };

  const syncPopupFadeHosts = (descriptors: readonly PopupFadeHostDescriptor[]) => {
    if (signal.aborted || ctx.surfaceRole !== 'primary' || !rt.stageEnabled()) {
      detachAllPopupFadeHosts();
      return;
    }

    const nextByEl = new Map<HTMLElement, PopupFadeHostDescriptor>();
    for (const desc of descriptors) {
      nextByEl.set(desc.element, desc);
    }

    for (const [el, entry] of Array.from(managedPopupFadeHosts.entries())) {
      if (!nextByEl.has(el) || !el.isConnected) {
        detachPopupFadeHost(entry);
        managedPopupFadeHosts.delete(el);
      }
    }

    const effectiveMotion = resolveEffectiveMotionTier(rt.latestCfg.theme.motion, doc.defaultView);

    for (const desc of descriptors) {
      const el = desc.element;
      if (!el.isConnected) continue;

      if (el.getAttribute('data-apogee-popup-fade-host') !== desc.mode) {
        el.setAttribute('data-apogee-popup-fade-host', desc.mode);
      }
      if (el.getAttribute('data-apogee-popup-timing') !== desc.timing) {
        el.setAttribute('data-apogee-popup-timing', desc.timing);
      }
      if (el.getAttribute('data-apogee-popup-side') !== desc.side) {
        el.setAttribute('data-apogee-popup-side', desc.side);
      }
      const canUpgradeMotion =
        !desc.hasInlinePositionTransform && (desc.mode === 'self' || desc.timing === 'overview');
      if (canUpgradeMotion) {
        if (el.getAttribute('data-apogee-popup-motion') !== '1') {
          el.setAttribute('data-apogee-popup-motion', '1');
        }
      } else if (el.hasAttribute('data-apogee-popup-motion')) {
        el.removeAttribute('data-apogee-popup-motion');
      }

      let entry = managedPopupFadeHosts.get(el);
      const isFreshMount = !entry;
      if (!entry) {
        entry = {
          element: el,
          phase: 'steady',
          enterRafId: null,
          timerId: null,
          settleAc: null,
        };
        managedPopupFadeHosts.set(el, entry);
      }

      if (
        isFreshMount &&
        desc.enterOnMount &&
        desc.phase === 'steady' &&
        !desc.instant &&
        effectiveMotion !== 'off'
      ) {
        const view = doc.defaultView ?? window;
        const raf = view.requestAnimationFrame ?? requestAnimationFrame;
        if (typeof raf === 'function') {
          applyPopupPhaseTransition(
            entry,
            el,
            'starting',
            false,
            desc.timing,
            desc.mode,
            effectiveMotion
          );
          const mountEntry = entry;
          mountEntry.enterRafId = raf.call(view, () => {
            mountEntry.enterRafId = null;
            if (
              signal.aborted ||
              !rt.stageEnabled() ||
              managedPopupFadeHosts.get(el) !== mountEntry ||
              !el.isConnected
            ) {
              return;
            }
            const liveTier = resolveEffectiveMotionTier(
              rt.latestCfg.theme.motion,
              doc.defaultView
            );
            const liveInstant = ctx.host.evaluatePopupPhase(el).instant;
            if (liveTier === 'off' || liveInstant) {
              applyPopupPhaseTransition(
                mountEntry,
                el,
                'steady',
                true,
                desc.timing,
                desc.mode,
                liveTier
              );
              return;
            }
            // Commit starting pose before transitioning to `entering`.
            void el.offsetWidth;
            applyPopupPhaseTransition(
              mountEntry,
              el,
              'steady',
              false,
              desc.timing,
              desc.mode,
              liveTier
            );
          });
          continue;
        }
      }

      if (entry.enterRafId !== null && !desc.instant && effectiveMotion !== 'off') {
        continue;
      }

      applyPopupPhaseTransition(
        entry,
        el,
        desc.phase,
        desc.instant,
        desc.timing,
        desc.mode,
        effectiveMotion
      );
    }
  };

  const syncPopupsNow = () => {
    if (
      signal.aborted ||
      ctx.surfaceRole !== 'primary' ||
      !rt.stageEnabled() ||
      syncingPopupsNow
    ) {
      return;
    }
    syncingPopupsNow = true;
    try {
      // Mirror phase transitions on already-tracked hosts BEFORE any layout/style reads below
      // so forced style recalculation never starts a mismatched transition.
      preSyncTrackedPopupPhases();
      const targets = ctx.host.collectSoftGlassTargets();
      const fadeHosts = ctx.host.collectPopupFadeHosts();
      const occluders = ctx.host.collectNonGlassModalOccluders();
      const engine = rt.ensureSoftGlassEngine();
      const auxTransitioning = ctx.host.isAuxSplitTransitioning();
      const changed = rt.reconcilePlane2SoftGlass(targets, {
        deferUnchangedGpuGeom: auxTransitioning,
      });
      if (changed || rt.stamps.bucket(ATTR_TOGGLE_GROUP).size > 0) {
        rt.stamps.sync(ATTR_TOGGLE_GROUP, ctx.host.collectCodeBlockChrome().toggleGroups, true);
        rt.reconcileSegmentedControls();
      }
      syncPopupFadeHosts(fadeHosts);
      if (engine) {
        engine.setPointLightOccluderRects(occluders);
        if (!auxTransitioning || changed) {
          engine.notifySurfacePositionChanged();
        }
      }
    } finally {
      syncingPopupsNow = false;
    }
  };

  const detachPortalObservers = () => {
    portalObserverAc?.abort();
    portalObserverAc = null;
    observedPortalRoots = [];
  };

  const schedulePortalSync = () => {
    if (signal.aborted || ctx.surfaceRole !== 'primary' || !rt.stageEnabled()) return;
    if (portalSyncQueued) return;
    portalSyncQueued = true;

    ctx.domHub.scheduleRead(() => {
      portalSyncQueued = false;
      if (signal.aborted || !rt.stageEnabled()) return;
      const targets = ctx.host.collectSoftGlassTargets();
      const fadeHosts = ctx.host.collectPopupFadeHosts();
      const occluders = ctx.host.collectNonGlassModalOccluders();
      ctx.domHub.scheduleWrite(() => {
        if (signal.aborted || !rt.stageEnabled()) return;
        const changed = rt.reconcilePlane2SoftGlass(targets);
        if (changed || rt.stamps.bucket(ATTR_TOGGLE_GROUP).size > 0) {
          rt.stamps.sync(ATTR_TOGGLE_GROUP, ctx.host.collectCodeBlockChrome().toggleGroups, true);
          rt.reconcileSegmentedControls();
        }
        syncPopupFadeHosts(fadeHosts);
        rt.softGlassEngine?.setPointLightOccluderRects(occluders);
      });
    });
  };

  const bindPortalObservers = () => {
    if (ctx.surfaceRole !== 'primary' || signal.aborted || !rt.stageEnabled()) {
      detachPortalObservers();
      return;
    }
    const roots = ctx.host.getPortalObservationRoots();
    if (sameElementList(observedPortalRoots, roots)) return;
    detachPortalObservers();
    if (roots.length === 0) return;

    const ac = new AbortController();
    portalObserverAc = ac;
    observedPortalRoots = [...roots];

    const portalAttrs = [...ctx.host.getObservedHostAttributes().portal];

    for (const rootEl of roots) {
      ctx.domHub.observeMutations(
        rootEl,
        {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: portalAttrs,
        },
        (records) => {
          if (signal.aborted || !rt.stageEnabled()) return;
          const relevantRecords: MutationRecord[] = [];
          for (const rec of records) {
            if (rec.target instanceof HTMLElement && rec.target.closest('[data-apogee-owned="1"]')) {
              continue;
            }
            if (isOwnedOnlyChildListMutation(rec)) continue;
            relevantRecords.push(rec);
          }
          if (relevantRecords.length === 0) return;
          if (relevantRecords.some((r) => r.type === 'childList' && r.addedNodes.length > 0)) {
            rt.applyImmediateFastTargets(relevantRecords);
            if (ctx.host.hasSidebarContainerMutation(relevantRecords)) {
              ctx.host.invalidateCache();
              rt.schedulePrimarySync();
            }
          }
          // Synchronously reconcile popup mounts/transitions in the microtask BEFORE Chromium's
          // first paint; defer unrelated portal noise (e.g. tooltip style moves) to rAF.
          if (ctx.host.hasPopupMutation(relevantRecords)) {
            syncPopupsNow();
          } else {
            schedulePortalSync();
          }
        },
        ac.signal
      );
    }
  };

  return {
    detachFloatingButtonObservers,
    clearFloatingButtonSuspendTimer,
    syncFloatingButtonHiddenAttr,
    bindFloatingButtonObservers,
    detachAllPopupFadeHosts,
    syncPopupFadeHosts,
    syncPopupsNow,
    schedulePortalSync,
    detachPortalObservers,
    bindPortalObservers,
  };
}
