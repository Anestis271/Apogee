import type { ApogeePlugin, PluginContext } from '@apogee/kernel';
import type { ActivityState, ApogeeConfig } from '@apogee/protocol';
import { resolveEffectiveMotionTier, setGlobalSpringClockSuspended } from '@apogee/motion';
import {
  buildUnifiedPointLightPatch,
  getSharedSoftGlassEngine,
  isStageActive,
  releaseSharedSoftGlassEngine,
  resolveColorTheme,
  type GpuGlassLease,
  type SoftGlassEngine,
} from '@apogee/soft-glass';
import {
  ATTR_BACKDROP_UNLOCK,
  ATTR_CODE_HEADER,
  ATTR_CODE_NESTED,
  ATTR_CONV_VP,
  ATTR_FLOATING_PRESENCE,
  ATTR_FLOATING_WELL,
  ATTR_HOST_FROSTED_CLEAR,
  ATTR_HOST_HOME_GLOW_CLEAR,
  ATTR_HOST_WALLPAPER_HIDDEN,
  ATTR_NO_BG_TRANSITION,
  ATTR_PAGE_STICKY,
  ATTR_PAGE_STICKY_STUCK,
  ATTR_REGION_B_BODY,
  ATTR_REGION_B_SHELL,
  ATTR_REVIEW_STICKY_HEADER,
  ATTR_REVIEW_STICKY_INNER,
  ATTR_REVIEW_STICKY_WRAP,
  ATTR_ROW_MASK_CLEAR,
  ATTR_SCRIM_CLEAR,
  ATTR_SIDEBAR_ACCENT,
  ATTR_SIDEBAR_STICKY_CLEAR,
  ATTR_SIDE_PANEL_DIVIDER,
  ATTR_SPOTLIGHT_BACKDROP,
  ATTR_SPOTLIGHT_STAGE,
  ATTR_SPOTLIGHT_TILE,
  ATTR_STAGE_CLEAR,
  ATTR_STICKY_BANNER,
  ATTR_SURFACE,
  ATTR_TERMINAL_TOP_DIVIDER,
  ATTR_TOGGLE_GROUP,
  ATTR_TOOLBAR_CLEAR,
  AttrStampManager,
  isOwnedOnlyChildListMutation,
  sameElementList,
} from './attr-registry';
import {
  buildBrowserHoleCutoutClipPath,
  createAuxSplitAndReviewController,
} from './aux-split-and-review';
import { createComposerAndSidebarController } from './composer-and-sidebar';
import { createConversationFadesController } from './conversation-fades';
import {
  applyRootTokens,
  buildTerminalFontStack,
  clearRootTokens,
  ensureMotionStyleElement,
  ensureStyleElement,
  syncSurfaceBindings,
} from './fonts-and-tokens';
import { createPageScrollViewportsController } from './page-scroll-viewports';
import { createPlane2Reconciler } from './plane2-reconciler';
import { createPopupFadesController } from './popup-fades';
import { computeRegionASidebarArmX, createRegionAController } from './region-a';
import { createSegmentedGlideController } from './segmented-glide';
import {
  MOTION_STYLE_ID,
  STAGE_ID,
  STYLE_ID,
  type ActiveSplitClipAnim,
  type ManagedConvFadeViewport,
  type ManagedGpuCard,
  type ManagedHiveStage,
  type ManagedPageScrollViewport,
  type ManagedPlane2Surface,
  type ManagedPopupFadeHost,
  type ManagedReviewStickyCanvas,
  type ManagedSwarmClip,
  type SubPanelPublishedSurface,
  type ThemeOpticsRuntime,
} from './runtime-context';
import { createSubPanelBridgeController } from './subpanel-bridge';
import { createTerminalFontSyncController } from './terminal-font-sync';

export { buildBrowserHoleCutoutClipPath, buildTerminalFontStack, computeRegionASidebarArmX };

const TEARDOWN_SIMPLE_ATTRS: readonly string[] = [
  ATTR_REVIEW_STICKY_WRAP,
  ATTR_REVIEW_STICKY_HEADER,
  ATTR_REVIEW_STICKY_INNER,
  ATTR_CODE_HEADER,
  ATTR_CODE_NESTED,
  ATTR_TOGGLE_GROUP,
  ATTR_TOOLBAR_CLEAR,
  ATTR_FLOATING_WELL,
  ATTR_STICKY_BANNER,
  ATTR_PAGE_STICKY,
  ATTR_PAGE_STICKY_STUCK,
  ATTR_SPOTLIGHT_STAGE,
  ATTR_SPOTLIGHT_BACKDROP,
  ATTR_SPOTLIGHT_TILE,
  ATTR_STAGE_CLEAR,
  ATTR_NO_BG_TRANSITION,
  ATTR_SCRIM_CLEAR,
  ATTR_HOST_WALLPAPER_HIDDEN,
  ATTR_HOST_FROSTED_CLEAR,
  ATTR_HOST_HOME_GLOW_CLEAR,
  ATTR_REGION_B_SHELL,
  ATTR_REGION_B_BODY,
  ATTR_SIDE_PANEL_DIVIDER,
  ATTR_BACKDROP_UNLOCK,
  ATTR_CONV_VP,
  ATTR_SIDEBAR_ACCENT,
  ATTR_ROW_MASK_CLEAR,
  ATTR_TERMINAL_TOP_DIVIDER,
  ATTR_SIDEBAR_STICKY_CLEAR,
];

/**
 * Tier-0 Core Theme, Soft Glass Four-Plane Engine & VF Typography Plugin (Schema v4).
 *
 * Thin lifecycle orchestrator coordinating:
 * - Unified color theme & VF typography tokens (`fonts-and-tokens.ts`, `terminal-font-sync.ts`).
 * - Plane 1 Region A L-panel / topbar glass (`region-a.ts`).
 * - Plane 2 Tier-1 GPU & Tier-2 SVG Soft Glass (`plane2-reconciler.ts`).
 * - Plane 3 WebGL2 cursor point-light & sub-panel bridge (`subpanel-bridge.ts`).
 * - Conversation fades, composer/sidebar adaptations, aux-split/review/browser-hole cutout,
 *   and popup fade/portal controllers.
 */
const themeOpticsPlugin: ApogeePlugin = {
  id: 'theme-optics',
  tier: 'core',

  mount(ctx: PluginContext, signal: AbortSignal): void {
    if (signal.aborted) return;
    const doc = document;
    const html = doc.documentElement;
    const motionStyleEl = ensureMotionStyleElement(doc);
    const styleEl = ensureStyleElement(doc);

    const stamps = new AttrStampManager(signal);
    const lifecycle = ctx.lifecycle;
    const sidebarModifierAttr = ctx.host.getSidebarModifierHeldAttribute();
    const observedHostAttrs = ctx.host.getObservedHostAttributes();
    const browserHoleAttrSet = new Set(observedHostAttrs.browserHole);
    const splitTransitionAttrSet = new Set(observedHostAttrs.splitTransition);
    const sidePanelStateAttrSet = new Set(observedHostAttrs.sidePanelState);

    let pointerSubAc: AbortController | null = null;
    let gpuGlassLease: GpuGlassLease | null = null;
    let observedLayoutRoots: HTMLElement[] = [];
    let layoutObserverAc: AbortController | null = null;
    let primarySyncQueued = false;
    let subPanelSyncQueued = false;
    let observedShellEls: HTMLElement[] = [];
    let shellObserverAc: AbortController | null = null;

    const rt: ThemeOpticsRuntime = {
      ctx,
      signal,
      doc,
      html,
      stamps,
      sidebarModifierAttr,

      managedPlane2: new Map<HTMLElement, ManagedPlane2Surface>(),
      managedGpuCards: new Map<HTMLElement, ManagedGpuCard>(),
      managedHiveStages: new Map<HTMLElement, ManagedHiveStage>(),
      managedPopupFadeHosts: new Map<HTMLElement, ManagedPopupFadeHost>(),
      managedConvViewports: new Map<HTMLElement, ManagedConvFadeViewport>(),
      managedPageViewports: new Map<HTMLElement, ManagedPageScrollViewport>(),
      managedReviewStickyCanvases: new Map<HTMLElement, ManagedReviewStickyCanvas>(),
      managedSwarmClips: new Map<HTMLElement, ManagedSwarmClip>(),
      activeSplitClipAnims: new Map<HTMLElement, ActiveSplitClipAnim>(),
      mirroredDocs: new Set<Document>(),
      cachedSubPanelPayloads: new WeakMap<
        HTMLIFrameElement,
        { clipTopPx: number; surfaces: SubPanelPublishedSurface[] }
      >(),

      latestCfg: ctx.getConfig(),
      latestActivity: ctx.perf.state,
      latestAdaptive: ctx.getAdaptivePalette(),
      lastObservedHostScheme: ctx.host.detectHostColorScheme(),

      softGlassEngine: null,
      ownsEngineRef: false,
      lastPointLightPatchKey: null,

      cachedSubPanelIframes: [],
      subPanelGpuDelegated: false,
      lastPublishedSubPanelSig: '',
      swarmLastHeaderEl: null,
      swarmHeaderGapPx: 12,

      browserHoleActive: false,

      gpuCardResizeDirty: false,
      reviewStickyResizeDirty: false,

      // Cross-controller dispatchers wired immediately after controller instantiation below.
      stageEnabled: (cfg: ApogeeConfig = rt.latestCfg): boolean =>
        isStageActive(cfg.wallpaper?.source),
      ensureSoftGlassEngine: () => ensureSoftGlassEngine(),
      schedulePrimarySync: () => schedulePrimarySync(),
      scheduleSubPanelSync: () => scheduleSubPanelSync(),
      notifyAuxSplitTransitionSettled: () => auxSplitAndReview.notifyAuxSplitTransitionSettled(),
      syncSidePanelDividersImmediate: () => auxSplitAndReview.syncSidePanelDividersImmediate(),
      refreshSubPanelIframes: () => subpanelBridge.refreshSubPanelIframes(),
      syncPrimaryGpuCardGeometry: (immediate) => plane2.syncPrimaryGpuCardGeometry(immediate),
      syncPrimaryReviewStickyCanvases: (immediate) =>
        auxSplitAndReview.syncPrimaryReviewStickyCanvases(immediate),
      ensureGpuResizeBatchHook: () => plane2.ensureGpuResizeBatchHook(),
      releaseGpuResizeBatchHook: () => plane2.releaseGpuResizeBatchHook(),
      applyBrowserHoleCutout: (hasHole, holeEls, holeRects) =>
        auxSplitAndReview.applyBrowserHoleCutout(hasHole, holeEls, holeRects),
      scheduleBrowserHoleCutoutSync: () => auxSplitAndReview.scheduleBrowserHoleCutoutSync(),
      scheduleSubPanelGlassPublish: () => subpanelBridge.scheduleSubPanelGlassPublish(),
      publishSubPanelGlassSurfaces: (force) => subpanelBridge.publishSubPanelGlassSurfaces(force),
      ensureConvFadeViewportMeta: (vp) => convFades.ensureConvFadeViewportMeta(vp),
      syncConversationTopFades: (viewports, refreshGlassCache) =>
        convFades.syncConversationTopFades(viewports, refreshGlassCache),
      getObservedTopFadeViewports: () => convFades.getObservedTopFadeViewports(),
      getObservedPageViewports: () => pageScrollViewports.getObservedPageViewports(),
      cancelSubPanelPublishRaf: () => subpanelBridge.cancelSubPanelPublishRaf(),
      clearFloatingButtonSuspendTimer: (entry) =>
        popupFades.clearFloatingButtonSuspendTimer(entry),
      syncFloatingButtonHiddenAttr: (entry, hidden) =>
        popupFades.syncFloatingButtonHiddenAttr(entry, hidden),
      detachFloatingButtonObservers: () => popupFades.detachFloatingButtonObservers(),
      bindFloatingButtonObservers: () => popupFades.bindFloatingButtonObservers(),
      bindOverflowUnlockObservers: () => plane2.bindOverflowUnlockObservers(),
      bindPortalObservers: () => popupFades.bindPortalObservers(),
      reconcilePlane2SoftGlass: (targets, options) =>
        plane2.reconcilePlane2SoftGlass(targets, options),
      clearDialogExitGhosts: () => plane2.clearDialogExitGhosts(),
      syncPopupFadeHosts: (descriptors) => popupFades.syncPopupFadeHosts(descriptors),
      syncPopupsNow: () => popupFades.syncPopupsNow(),
      schedulePortalSync: () => popupFades.schedulePortalSync(),
      applyImmediateFastTargets: (records) => auxSplitAndReview.applyImmediateFastTargets(records),
      syncBrowserHoleActiveAttrImmediate: () =>
        auxSplitAndReview.syncBrowserHoleActiveAttrImmediate(),
      scheduleTerminalFontSync: (forceRemeasure) =>
        terminalFontSync.scheduleTerminalFontSync(forceRemeasure),
      hasPendingTerminalRefit: () => terminalFontSync.hasPendingTerminalRefit(),
      syncRegionAGlass: (frame) => regionA.syncRegionAGlass(frame),
      ensureRegionAElement: () => regionA.ensureRegionAElement(),
      scheduleRegionAGeometrySync: () => regionA.scheduleRegionAGeometrySync(),
      reconcileSegmentedControls: () => segmentedGlide.reconcileNow(),
    };

    const terminalFontSync = createTerminalFontSyncController(rt);
    const segmentedGlide = createSegmentedGlideController(rt);
    const regionA = createRegionAController(rt);
    const convFades = createConversationFadesController(rt);
    const pageScrollViewports = createPageScrollViewportsController(rt);
    const composerAndSidebar = createComposerAndSidebarController(rt);
    const auxSplitAndReview = createAuxSplitAndReviewController(rt);
    const popupFades = createPopupFadesController(rt);
    const subpanelBridge = createSubPanelBridgeController(rt);
    const plane2 = createPlane2Reconciler(rt);

    const detachPointerSub = () => {
      pointerSubAc?.abort();
      pointerSubAc = null;
      if (rt.softGlassEngine && !rt.softGlassEngine.isDisposed()) {
        rt.softGlassEngine.setExternalPointerControlled(false);
      }
    };

    const syncGpuGlassActiveRootAttr = (active: boolean) => {
      if (ctx.surfaceRole !== 'primary') return;
      const shouldSet = active && rt.stageEnabled() && !signal.aborted;
      if (shouldSet) {
        if (html.getAttribute('data-apogee-gpu-glass-active') !== '1') {
          html.setAttribute('data-apogee-gpu-glass-active', '1');
        }
      } else if (html.hasAttribute('data-apogee-gpu-glass-active')) {
        html.removeAttribute('data-apogee-gpu-glass-active');
      }
    };

    const ensureSoftGlassEngine = (): SoftGlassEngine | null => {
      if (
        signal.aborted ||
        (ctx.surfaceRole !== 'primary' && ctx.surfaceRole !== 'sub-panel') ||
        !rt.stageEnabled()
      ) {
        return null;
      }
      if (!rt.softGlassEngine || rt.softGlassEngine.isDisposed()) {
        detachPointerSub();
        gpuGlassLease?.release();
        gpuGlassLease = null;
        rt.softGlassEngine = getSharedSoftGlassEngine(doc);
        rt.ownsEngineRef = true;
        if (ctx.surfaceRole === 'primary') {
          gpuGlassLease = rt.softGlassEngine.acquireGpuGlass((active) => {
            syncGpuGlassActiveRootAttr(active);
            if (signal.aborted || !rt.stageEnabled()) return;
            subpanelBridge.syncAllSubPanelGpuModes(active);
            schedulePrimarySync();
          }, signal);
          syncGpuGlassActiveRootAttr(rt.softGlassEngine.isGpuGlassActive());
          const zoneB = doc.documentElement?.style.getPropertyValue('--apogee-zone-b');
          if (zoneB) {
            rt.softGlassEngine.setGpuStageBackdropColor(zoneB);
          }
        }
        if (ctx.pointer) {
          rt.softGlassEngine.setExternalPointerControlled(true);
          const pAc = new AbortController();
          pointerSubAc = pAc;
          ctx.pointer.subscribe((snap) => {
            if (signal.aborted || !rt.softGlassEngine || rt.softGlassEngine.isDisposed()) return;
            rt.softGlassEngine.setPointLightCursor(snap.x, snap.y, snap.inside, false);
            if (ctx.surfaceRole === 'primary') {
              subpanelBridge.forwardPointerToSubPanels(snap);
            }
          }, pAc.signal);
          const initSnap = ctx.pointer.state;
          if (initSnap.inside) {
            rt.softGlassEngine.setPointLightCursor(initSnap.x, initSnap.y, true, false);
            if (ctx.surfaceRole === 'primary') {
              subpanelBridge.forwardPointerToSubPanels(initSnap);
            }
          }
        }
      }
      return rt.softGlassEngine;
    };

    const syncMotionClockSuspension = () => {
      if (signal.aborted) return;
      const shouldSuspendSprings =
        rt.latestCfg.theme.motion === 'off' ||
        rt.latestActivity === 'blurred' ||
        rt.latestActivity === 'hidden';
      const shouldSuspendPointLight =
        rt.latestCfg.theme.motion === 'off' || rt.latestActivity === 'hidden';
      setGlobalSpringClockSuspended(shouldSuspendSprings, doc.defaultView ?? undefined);
      if (rt.softGlassEngine && !rt.softGlassEngine.isDisposed()) {
        rt.softGlassEngine.setSuspended(shouldSuspendPointLight);
      }
    };

    const syncEnginePointLight = (hostScheme: 'dark' | 'light') => {
      if (!rt.softGlassEngine || rt.softGlassEngine.isDisposed()) return;
      const patch = buildUnifiedPointLightPatch(
        rt.latestCfg,
        hostScheme,
        rt.latestAdaptive,
        ctx.host.readHostThemeTokens()
      );
      const patchKey = JSON.stringify(patch);
      if (patchKey !== rt.lastPointLightPatchKey) {
        rt.lastPointLightPatchKey = patchKey;
        rt.softGlassEngine.updatePointLight(patch);
      }
      // Keep point light active during unfocused ('blurred') hover over unoccluded window areas;
      // when the cursor leaves, HostPointerHub emits `inside: false` and the engine returns to 0 FPS.
      const shouldSuspend =
        rt.latestCfg.theme.motion === 'off' || rt.latestActivity === 'hidden';
      rt.softGlassEngine.setSuspended(shouldSuspend);
    };

    const releaseSubPanelEngineIfIdle = () => {
      if (ctx.surfaceRole !== 'sub-panel') return;
      let hasSvgHiveCells = false;
      for (const managed of rt.managedHiveStages.values()) {
        if (!managed.gpuDelegated && managed.cells.size > 0) {
          hasSvgHiveCells = true;
          break;
        }
      }
      if (rt.managedPlane2.size > 0 || hasSvgHiveCells) return;
      detachPointerSub();
      gpuGlassLease?.release();
      gpuGlassLease = null;
      if (rt.ownsEngineRef) {
        rt.ownsEngineRef = false;
        rt.softGlassEngine = null;
        rt.lastPointLightPatchKey = null;
        releaseSharedSoftGlassEngine(doc);
      } else {
        rt.softGlassEngine = null;
        rt.lastPointLightPatchKey = null;
      }
    };

    const teardownSoftGlassPipeline = () => {
      auxSplitAndReview.cancelDeferredPrimarySync();
      regionA.detachRegionAResizeObservers();
      regionA.detachAuxSplitResizeObservers();
      composerAndSidebar.detachComposerResizeObservers();
      popupFades.detachPortalObservers();
      popupFades.detachFloatingButtonObservers();
      plane2.detachOverflowUnlockObservers();
      subpanelBridge.detachSubPanelListeners();
      subpanelBridge.clearSubPanelPointerBridge();
      auxSplitAndReview.clearBrowserHoleCutout();
      composerAndSidebar.clearComposerAdaptation();
      popupFades.detachAllPopupFadeHosts();
      subpanelBridge.clearSwarmHiveGlass();
      plane2.detachAllGpuCards();
      subpanelBridge.postSubPanelClearSurfaces();
      plane2.detachAllPlane2Surfaces();
      regionA.disposeRegionAGlass();

      stamps.sync(ATTR_FLOATING_PRESENCE, [], false);
      auxSplitAndReview.clearAuxSplitOverlayPanes();
      auxSplitAndReview.clearReviewStickyCanvases();
      plane2.releaseGpuResizeBatchHook();
      stamps.clearAttrs(TEARDOWN_SIMPLE_ATTRS);
      composerAndSidebar.clearAllRowFades();
      convFades.clearConversationTopFades();
      pageScrollViewports.clearPageScrollViewports();
      syncGpuGlassActiveRootAttr(false);
      composerAndSidebar.detachSidebarModifierObservers();
      composerAndSidebar.detachSidebarStickyObservers();
      composerAndSidebar.clearSidebarModifierMirrors();

      detachPointerSub();
      gpuGlassLease?.release();
      gpuGlassLease = null;
      if (rt.ownsEngineRef) {
        rt.ownsEngineRef = false;
        rt.softGlassEngine = null;
        rt.lastPointLightPatchKey = null;
        releaseSharedSoftGlassEngine(doc);
      } else {
        rt.softGlassEngine = null;
        rt.lastPointLightPatchKey = null;
      }
    };

    const detachLayoutObservers = () => {
      layoutObserverAc?.abort();
      layoutObserverAc = null;
      observedLayoutRoots = [];
    };

    const bindLayoutObservers = () => {
      if (ctx.surfaceRole !== 'primary' || signal.aborted) return;
      const roots = ctx.host.getLayoutObservationRoots();
      if (sameElementList(observedLayoutRoots, roots)) return;
      detachLayoutObservers();
      if (roots.length === 0) return;

      const ac = new AbortController();
      layoutObserverAc = ac;
      observedLayoutRoots = [...roots];

      const layoutAttrs = [...observedHostAttrs.layout];
      const layoutAttrSet = new Set(layoutAttrs);

      for (const rootEl of roots) {
        ctx.domHub.observeMutations(
          rootEl,
          {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: layoutAttrs,
          },
          (records) => {
            if (signal.aborted) return;
            if (
              ctx.host.hasTerminalMutation(records) ||
              terminalFontSync.hasPendingTerminalRefit()
            ) {
              terminalFontSync.scheduleTerminalFontSync(false);
            }
            if (!rt.stageEnabled()) return;
            const relevantRecords: MutationRecord[] = [];
            let hasChildList = false;
            let hasBrowserHoleAttr = false;
            let hasSplitTransitionAttr = false;
            let hasSidePanelStateAttr = false;
            for (const rec of records) {
              if (
                rec.type === 'attributes' &&
                (!rec.attributeName ||
                  rec.attributeName === sidebarModifierAttr ||
                  !layoutAttrSet.has(rec.attributeName))
              ) {
                // Only reconcile layout attributes requested by this observer; sidebar
                // modifier/sticky observers handle their own attribute slices independently.
                continue;
              }
              if (rec.target instanceof HTMLElement && rec.target.closest('[data-apogee-owned="1"]')) {
                continue;
              }
              if (isOwnedOnlyChildListMutation(rec)) continue;
              if (ctx.host.isIgnorableStreamingMutationRecord(rec)) {
                continue;
              }
              relevantRecords.push(rec);
              if (rec.type === 'childList') hasChildList = true;
              if (rec.type === 'attributes' && rec.attributeName) {
                if (browserHoleAttrSet.has(rec.attributeName)) {
                  hasBrowserHoleAttr = true;
                }
                if (splitTransitionAttrSet.has(rec.attributeName)) {
                  hasSplitTransitionAttr = true;
                }
                if (sidePanelStateAttrSet.has(rec.attributeName)) {
                  hasSidePanelStateAttr = true;
                }
              }
            }
            if (relevantRecords.length === 0) return;
            if (hasChildList) ctx.host.invalidateCache();
            // Zero-reflow synchronous microtask pre-stamp BEFORE Chromium First Paint:
            // prevents 1-2 frame opaque black flashes & 150ms `transition-colors` black fades
            // on newly mounted conversation views, Forked banners, sidecar slots, browser panes,
            // floating composer presence wrappers, sticky Review file headers, and composers.
            const hasNewRegionBBody = auxSplitAndReview.applyImmediateFastTargets(relevantRecords);
            if (hasSplitTransitionAttr) {
              auxSplitAndReview.syncAuxSplitOverlayPanes();
            } else if (hasSidePanelStateAttr || hasNewRegionBBody) {
              auxSplitAndReview.syncSidePanelDividersImmediate();
            }
            if (hasBrowserHoleAttr) {
              auxSplitAndReview.syncBrowserHoleActiveAttrImmediate();
              auxSplitAndReview.scheduleBrowserHoleCutoutSync();
            }
            if (ctx.host.hasPopupMutation(relevantRecords)) {
              if (hasChildList) popupFades.bindPortalObservers();
              popupFades.syncPopupsNow();
            }
            const auxTransitioning = ctx.host.isAuxSplitTransitioning();
            if (auxTransitioning) {
              // Defer heavy 18-collector primary syncs while the auxiliary split pane animates
              // width (`maximizing`/`restoring`/`opening`/`closing`) so diff virtualizer &
              // side-panel mutations never force synchronous layouts mid-slide.
              auxSplitAndReview.deferPrimarySyncUntilSplitSettled();
              return;
            }
            auxSplitAndReview.cancelDeferredPrimarySync();
            schedulePrimarySync();
          },
          ac.signal
        );
      }
    };

    // Sub-panel iframes (e.g. background Swarm tabs) have `display: none` where Chromium suspends
    // `requestAnimationFrame()` indefinitely (`0 Hz`). Coalesce via microtask instead of rAF so
    // transparentization and Soft Glass reconciliation complete BEFORE first paint (0ms flash).
    const scheduleSubPanelSync = () => {
      if (signal.aborted || ctx.surfaceRole !== 'sub-panel' || !rt.stageEnabled()) return;
      if (subPanelSyncQueued) return;
      subPanelSyncQueued = true;

      queueMicrotask(() => {
        subPanelSyncQueued = false;
        if (signal.aborted || !rt.stageEnabled()) return;
        const clearTargets = ctx.host.collectCanvasBackdropClearTargets('sub-panel');
        stamps.sync(ATTR_STAGE_CLEAR, clearTargets, true);
        subpanelBridge.syncSwarmStickyClips();
        const subTargets = ctx.host.collectSoftGlassTargets('sub-panel');
        const hiveStages = ctx.host.collectSwarmHiveStages();
        plane2.reconcilePlane2SoftGlass(subTargets);
        subpanelBridge.syncSwarmHiveGlass(hiveStages);
        segmentedGlide.reconcileNow();
        if (rt.subPanelGpuDelegated) {
          subpanelBridge.publishSubPanelGlassSurfaces(false);
        }
        subpanelBridge.syncSubPanelListeners();
        releaseSubPanelEngineIfIdle();
        if (rt.softGlassEngine && !rt.softGlassEngine.isDisposed()) {
          syncEnginePointLight(rt.lastObservedHostScheme);
          rt.softGlassEngine.notifySurfacePositionChanged();
        }
      });
    };

    const schedulePrimarySync = () => {
      if (signal.aborted || ctx.surfaceRole !== 'primary' || !rt.stageEnabled()) return;
      if (primarySyncQueued) return;
      primarySyncQueued = true;

      ctx.domHub.scheduleRead(() => {
        primarySyncQueued = false;
        if (signal.aborted || !rt.stageEnabled()) return;

        const hostScheme = ctx.host.detectHostColorScheme();
        rt.lastObservedHostScheme = hostScheme;
        const regionAFrame = ctx.host.measureRegionAFrame();
        subpanelBridge.refreshSubPanelIframes();
        const clearTargets = ctx.host.collectCanvasBackdropClearTargets('primary');
        const noBgTransitionTargets = ctx.host.collectStageNoBgTransitionTargets();
        const scrimTargets = ctx.host.collectStageScrimOverlays();
        const pluginThemeTargets = ctx.host.collectPluginThemeWallpaperTargets();
        const regionBTargets = ctx.host.collectRegionBBorderTargets();
        const unlockScrollers = ctx.host.collectBackdropUnlockScrollers();
        const topFadeViewports = ctx.host.collectConversationTopFadeViewports();
        const composerPartsList = ctx.host.collectComposerParts();
        const floatingPresences = ctx.host.collectFloatingComposerPresences();
        const sidebarTargets = ctx.host.collectSidebarAccentHighlights();
        const rowFades = ctx.host.collectSidebarRowFades();
        const stickyHeaders = ctx.host.collectSidebarStickyHeaders();
        const reviewStickyHeaders = ctx.host.collectSidePanelStickyHeaders();
        const pageViewports = ctx.host.collectPageScrollViewports();
        const spotlightChrome = ctx.host.collectSpotlightChrome();
        const codeBlockChrome = ctx.host.collectCodeBlockChrome();
        const viewerChrome = ctx.host.collectViewerChromeTargets();
        const modifierScopes = ctx.host.collectSidebarModifierScopes();
        const softGlassTargets = ctx.host.collectSoftGlassTargets();
        const popupFadeHosts = ctx.host.collectPopupFadeHosts();
        const occluders = ctx.host.collectNonGlassModalOccluders();
        const hasBrowserHole = ctx.host.hasActiveBrowserHole();
        const browserHoleEls = ctx.host.collectBrowserHoleElements();
        const browserHoleRects = ctx.host.collectBrowserHoleRects();

        regionA.bindRegionAResizeObservers();
        bindShellObserver();
        bindLayoutObservers();
        popupFades.bindPortalObservers();
        composerAndSidebar.bindSidebarModifierObservers(modifierScopes);
        composerAndSidebar.bindSidebarStickyObservers();

        ctx.domHub.scheduleWrite(() => {
          if (signal.aborted || !rt.stageEnabled()) return;
          const engine = ensureSoftGlassEngine();
          syncSurfaceBindings(rt);
          stamps.sync(ATTR_STAGE_CLEAR, clearTargets, true);
          stamps.sync(ATTR_NO_BG_TRANSITION, noBgTransitionTargets, true);
          stamps.sync(ATTR_SCRIM_CLEAR, scrimTargets, true);
          stamps.sync(ATTR_HOST_WALLPAPER_HIDDEN, pluginThemeTargets.wallpapers, true);
          stamps.sync(ATTR_HOST_FROSTED_CLEAR, pluginThemeTargets.homeFrostedPills, true);
          stamps.sync(ATTR_HOST_HOME_GLOW_CLEAR, pluginThemeTargets.homeGlowSheets, true);
          stamps.sync(ATTR_REGION_B_SHELL, regionBTargets.insetShells, true);
          stamps.sync(ATTR_REGION_B_BODY, regionBTargets.bodies, true);
          stamps.sync(ATTR_SIDE_PANEL_DIVIDER, regionBTargets.sidePanelDividers ?? [], true);
          stamps.sync(ATTR_BACKDROP_UNLOCK, unlockScrollers, true);
          stamps.sync(ATTR_CONV_VP, topFadeViewports, true);
          stamps.sync(ATTR_SIDEBAR_ACCENT, sidebarTargets.accents, true);
          stamps.sync(ATTR_ROW_MASK_CLEAR, sidebarTargets.rowMasks, true);
          stamps.sync(ATTR_TERMINAL_TOP_DIVIDER, regionBTargets.terminalTopDividers ?? [], true);
          stamps.sync(ATTR_SIDEBAR_STICKY_CLEAR, stickyHeaders, true);
          stamps.sync(ATTR_REVIEW_STICKY_WRAP, reviewStickyHeaders.wraps, true);
          stamps.sync(ATTR_REVIEW_STICKY_HEADER, reviewStickyHeaders.headers, true);
          stamps.sync(ATTR_REVIEW_STICKY_INNER, reviewStickyHeaders.inners, true);
          const pageStickyHeaders = pageViewports
            .map((v) => v.stickyHeader)
            .filter((el): el is HTMLElement => el !== null);
          stamps.sync(ATTR_PAGE_STICKY, pageStickyHeaders, true);
          stamps.sync(ATTR_SPOTLIGHT_STAGE, spotlightChrome.stages, true);
          stamps.sync(ATTR_SPOTLIGHT_BACKDROP, spotlightChrome.backdrops, true);
          stamps.sync(ATTR_SPOTLIGHT_TILE, spotlightChrome.tiles, true);
          stamps.sync(ATTR_CODE_HEADER, codeBlockChrome.headers, true);
          stamps.sync(ATTR_CODE_NESTED, codeBlockChrome.nestedSurfaces, true);
          stamps.sync(ATTR_TOGGLE_GROUP, codeBlockChrome.toggleGroups, true);
          stamps.sync(ATTR_TOOLBAR_CLEAR, viewerChrome.toolbarClears, true);
          stamps.sync(ATTR_FLOATING_WELL, viewerChrome.floatingWells, true);
          stamps.sync(ATTR_STICKY_BANNER, viewerChrome.stickyBanners, true);
          auxSplitAndReview.reconcileReviewStickyCanvases([
            ...reviewStickyHeaders.headers,
            ...pageStickyHeaders,
          ]);
          auxSplitAndReview.syncPrimaryReviewStickyCanvases(false);
          auxSplitAndReview.syncAuxSplitOverlayPanes();
          composerAndSidebar.applySidebarRowFades(rowFades);
          composerAndSidebar.syncSidebarModifierMirrors(modifierScopes);
          auxSplitAndReview.applyBrowserHoleCutout(hasBrowserHole, browserHoleEls, browserHoleRects);
          stamps.sync(ATTR_FLOATING_PRESENCE, floatingPresences, true);
          composerAndSidebar.applyComposerAdaptation(composerPartsList);
          regionA.syncRegionAGlass(regionAFrame);
          convFades.bindConversationTopFadeObservers(topFadeViewports);
          pageScrollViewports.bindPageScrollViewportObservers(pageViewports);
          plane2.reconcilePlane2SoftGlass(softGlassTargets);
          segmentedGlide.reconcileNow();
          convFades.syncConversationTopFades(topFadeViewports, true);
          popupFades.syncPopupFadeHosts(popupFadeHosts);
          if (engine) {
            syncEnginePointLight(hostScheme);
            engine.setPointLightOccluderRects(occluders);
            engine.notifySurfacePositionChanged();
          }
        });
      });
    };

    const applyVisualTargets = (cfg: ApogeeConfig, activity: ActivityState = rt.latestActivity) => {
      rt.latestCfg = cfg;
      rt.latestActivity = activity;
      syncMotionClockSuspension();

      if (cfg.typography.useLocalFonts && ctx.surfaceRole === 'primary') {
        void Promise.resolve(ctx.fontLoader.loadAll()).then((loaded) => {
          if (!signal.aborted && Array.isArray(loaded) && loaded.length > 0) {
            terminalFontSync.scheduleTerminalFontSync(true);
          }
        });
      }

      if (ctx.surfaceRole === 'primary') {
        bindLayoutObservers();
        terminalFontSync.syncCapabilitySnapshot();
        terminalFontSync.scheduleTerminalFontSync(false);
      }

      const runWrite = () => {
        if (signal.aborted) return;
        const hostScheme = ctx.host.detectHostColorScheme();
        rt.lastObservedHostScheme = hostScheme;
        const hostTokens = ctx.host.readHostThemeTokens();
        const resolved = resolveColorTheme(cfg, hostScheme, rt.latestAdaptive, hostTokens);
        const active = rt.stageEnabled(cfg);
        const stageActive = ctx.surfaceRole === 'primary' && active;
        const effectiveTier = resolveEffectiveMotionTier(cfg.theme.motion, doc.defaultView);

        applyRootTokens(rt, doc, cfg, resolved, ctx.surfaceRole, stageActive);
        syncSurfaceBindings(rt);

        if (stageActive) {
          ensureSoftGlassEngine();
          syncEnginePointLight(hostScheme);
          if (effectiveTier === 'off') {
            plane2.clearDialogExitGhosts();
          }
          for (const entry of rt.managedPlane2.values()) {
            entry.smoothHeight?.setMotionTier(effectiveTier);
            entry.smoothHeight?.setDisabled(effectiveTier !== 'precision');
          }
          for (const entry of rt.managedGpuCards.values()) {
            entry.smoothHeight?.setMotionTier(effectiveTier);
            entry.smoothHeight?.setDisabled(effectiveTier !== 'precision');
          }
          schedulePrimarySync();
        } else if (ctx.surfaceRole === 'sub-panel' && active) {
          stamps.sync(
            ATTR_STAGE_CLEAR,
            ctx.host.collectCanvasBackdropClearTargets('sub-panel'),
            true
          );
          subpanelBridge.syncSwarmStickyClips();
          plane2.reconcilePlane2SoftGlass(ctx.host.collectSoftGlassTargets('sub-panel'));
          subpanelBridge.syncSwarmHiveGlass(ctx.host.collectSwarmHiveStages());
          if (rt.subPanelGpuDelegated) {
            subpanelBridge.publishSubPanelGlassSurfaces(false);
          }
          subpanelBridge.syncSubPanelListeners();
          releaseSubPanelEngineIfIdle();
          for (const entry of rt.managedGpuCards.values()) {
            entry.smoothHeight?.setMotionTier(effectiveTier);
            entry.smoothHeight?.setDisabled(effectiveTier !== 'precision');
          }
          if (rt.softGlassEngine && !rt.softGlassEngine.isDisposed()) {
            syncEnginePointLight(hostScheme);
            for (const entry of rt.managedPlane2.values()) {
              entry.smoothHeight?.setMotionTier(effectiveTier);
              entry.smoothHeight?.setDisabled(effectiveTier !== 'precision');
            }
          }
        } else {
          teardownSoftGlassPipeline();
          subpanelBridge.clearSwarmStickyClips();
        }

        // Native segmented pill gliding indicator runs whenever `motion !== 'off'`
        // across both Stage-active and Stage = none modes (Primary & Sub-panel).
        segmentedGlide.syncConfig(
          effectiveTier,
          stageActive || (ctx.surfaceRole === 'sub-panel' && active)
        );
        if (effectiveTier !== 'off') {
          segmentedGlide.refreshAllVisuals();
        }

        // Mirror lightweight palette + typography into accessible same-origin embedded iframes.
        for (const subDoc of ctx.host.discoverSameOriginFrames()) {
          ensureMotionStyleElement(subDoc);
          ensureStyleElement(subDoc);
          applyRootTokens(rt, subDoc, cfg, resolved, 'sub-panel', false);
          rt.mirroredDocs.add(subDoc);
        }
      };

      // In `sub-panel` cross-origin iframes (which may be `display: none` in background tabs),
      // Chromium suspends `requestAnimationFrame()` indefinitely (`0 Hz`). Apply satellite root
      // tokens and stage passthrough synchronously so hidden Swarm/plugin frames are already
      // transparent BEFORE their very first visible paint.
      if (ctx.surfaceRole === 'sub-panel') {
        runWrite();
      } else {
        ctx.domHub.scheduleWrite(runWrite);
      }
    };

    terminalFontSync.bindExternalWatchers();

    // Observe shell layout changes to re-stamp slots and refresh Soft Glass topology.
    // Rebindable so React locale remounts (`<Fragment key={locale}>`) never leave an orphaned observer.
    const detachShellObserver = () => {
      shellObserverAc?.abort();
      shellObserverAc = null;
      observedShellEls = [];
    };

    const bindShellObserver = () => {
      if (signal.aborted) return;
      const nextShells = ctx.host
        .getShellObservationRoots()
        .filter((el) => el.isConnected);
      if (sameElementList(observedShellEls, nextShells)) return;
      detachShellObserver();
      if (nextShells.length === 0) return;
      const ac = new AbortController();
      shellObserverAc = ac;
      observedShellEls = [...nextShells];
      const onShellRecords = (records: MutationRecord[]) => {
        if (records.every((r) => r.type !== 'childList' || isOwnedOnlyChildListMutation(r))) return;
        ctx.host.invalidateCache();
        if (
          ctx.surfaceRole === 'primary' &&
          rt.stageEnabled() &&
          records.some((r) => r.type === 'childList' && r.addedNodes.length > 0)
        ) {
          auxSplitAndReview.applyImmediateFastTargets(records);
        }
        applyVisualTargets(rt.latestCfg, rt.latestActivity);
      };
      for (const shellEl of nextShells) {
        ctx.domHub.observeMutations(
          shellEl,
          { childList: true, subtree: false },
          onShellRecords,
          ac.signal
        );
      }
    };

    bindShellObserver();

    // Observe document.body childList to keep Plane 1 right after #apogee-bg-stage and
    // immediately bind scoped portal observers when Base UI / Radix portals mount.
    if (ctx.surfaceRole === 'primary' && doc.body) {
      ctx.domHub.observeMutations(
        doc.body,
        { childList: true, subtree: false },
        (records) => {
          if (signal.aborted) return;
          if (ctx.host.hasTerminalMutation(records)) {
            terminalFontSync.scheduleTerminalFontSync(false);
          }
          if (!rt.stageEnabled()) return;
          const hasStageMount = records.some(
            (r) =>
              Array.from(r.addedNodes).some((n) => n instanceof Element && n.id === STAGE_ID) ||
              Array.from(r.removedNodes).some((n) => n instanceof Element && n.id === STAGE_ID)
          );
          if (!hasStageMount && records.every(isOwnedOnlyChildListMutation)) return;
          popupFades.bindPortalObservers();
          if (hasStageMount) {
            if (regionA.hasRegionAElement()) {
              ctx.domHub.scheduleWrite(() => {
                if (signal.aborted || !rt.stageEnabled()) return;
                regionA.ensureRegionAElement();
              });
            }
            auxSplitAndReview.scheduleBrowserHoleCutoutSync();
          }
          if (records.some((r) => r.type === 'childList' && r.addedNodes.length > 0)) {
            auxSplitAndReview.applyImmediateFastTargets(records);
            if (ctx.host.hasSidebarContainerMutation(records)) {
              ctx.host.invalidateCache();
              schedulePrimarySync();
            }
          }
          if (ctx.host.hasPopupMutation(records)) {
            popupFades.syncPopupsNow();
          } else {
            popupFades.schedulePortalSync();
          }
        },
        signal
      );
    }

    // Subscribe to unified kernel HostLifecycleStream (single root <html>/<body> theme fingerprint,
    // OS prefers-color-scheme & prefers-reduced-motion watchers, and #root shell-remount stream).
    lifecycle.onShellRemount(() => {
      if (signal.aborted) return;
      ctx.host.invalidateCache();
      bindShellObserver();
      if (ctx.surfaceRole === 'primary') {
        bindLayoutObservers();
        popupFades.bindPortalObservers();
      }
      applyVisualTargets(rt.latestCfg, rt.latestActivity);
      if (ctx.surfaceRole === 'primary' && rt.stageEnabled()) {
        schedulePrimarySync();
      }
    }, signal);

    lifecycle.onThemeChange((ev) => {
      if (signal.aborted || !ev.hostThemeChanged) return;
      if (
        ev.hostAttrChanged ||
        ev.schemeChanged ||
        (ev.tokensChanged &&
          (rt.latestCfg.theme.colorScheme?.mode === 'follow-host' || !rt.stageEnabled()))
      ) {
        applyVisualTargets(rt.latestCfg, rt.latestActivity);
      }
    }, signal);

    lifecycle.onReducedMotionChange(() => {
      if (!signal.aborted) {
        applyVisualTargets(rt.latestCfg, rt.latestActivity);
      }
    }, signal);

    if (ctx.surfaceRole === 'primary' && doc.body) {
      ctx.domHub.observeMutations(
        doc.body,
        {
          attributes: true,
          attributeFilter: [...observedHostAttrs.browserHole],
        },
        (records) => {
          if (signal.aborted || !rt.stageEnabled()) return;
          if (
            records.some(
              (r) =>
                r.type === 'attributes' &&
                r.attributeName !== null &&
                browserHoleAttrSet.has(r.attributeName)
            )
          ) {
            auxSplitAndReview.applyImmediateFastTargets(records);
            auxSplitAndReview.syncBrowserHoleActiveAttrImmediate();
            auxSplitAndReview.scheduleBrowserHoleCutoutSync();
            schedulePrimarySync();
          }
        },
        signal
      );
    }

    if (ctx.surfaceRole === 'primary') {
      bindLayoutObservers();
      popupFades.bindPortalObservers();
      window.addEventListener('resize', () => schedulePrimarySync(), {
        passive: true,
        signal,
      });
      subpanelBridge.bindPrimaryBridgeMessageListener();
    } else if (ctx.surfaceRole === 'sub-panel' && doc.body) {
      subpanelBridge.bindSubPanelBridgeListeners();
      ctx.domHub.observeMutations(
        doc.body,
        {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: [...observedHostAttrs.subPanelBody],
        },
        (records) => {
          const relevant = records.filter((r) => {
            if (r.target instanceof Element && r.target.closest('[data-apogee-owned="1"]') !== null) {
              return false;
            }
            if (isOwnedOnlyChildListMutation(r) || subpanelBridge.isSwarmClipOnlyMutation(r)) {
              return false;
            }
            if (
              r.type === 'attributes' &&
              r.attributeName === 'style' &&
              r.target instanceof HTMLElement &&
              (rt.managedPlane2.has(r.target) || rt.managedGpuCards.has(r.target)) &&
              r.target.style.display !== 'none'
            ) {
              return false;
            }
            return true;
          });
          if (relevant.length === 0) return;
          if (rt.stageEnabled()) {
            scheduleSubPanelSync();
          }
        },
        signal
      );
      window.addEventListener(
        'resize',
        () => {
          if (!signal.aborted && rt.stageEnabled()) {
            scheduleSubPanelSync();
          }
        },
        { passive: true, signal }
      );
      doc.addEventListener('visibilitychange', () => scheduleSubPanelSync(), {
        passive: true,
        signal,
      });
    }

    this.onConfig = (nextCfg) => {
      if (signal.aborted) return;
      applyVisualTargets(nextCfg, rt.latestActivity);
    };
    this.onActivity = (nextActivity) => {
      if (signal.aborted) return;
      rt.latestActivity = nextActivity;
      syncMotionClockSuspension();
    };
    this.onWallpaperStatus = () => {
      if (signal.aborted) return;
      if (rt.stageEnabled() && ctx.surfaceRole === 'primary') {
        schedulePrimarySync();
      }
    };
    this.onAdaptivePalette = (palette) => {
      if (signal.aborted) return;
      rt.latestAdaptive = palette;
      applyVisualTargets(rt.latestCfg, rt.latestActivity);
    };

    applyVisualTargets(rt.latestCfg, rt.latestActivity);

    signal.addEventListener(
      'abort',
      () => {
        this.onConfig = undefined;
        this.onActivity = undefined;
        this.onWallpaperStatus = undefined;
        this.onAdaptivePalette = undefined;

        setGlobalSpringClockSuspended(false, doc.defaultView ?? undefined);
        detachShellObserver();
        detachLayoutObservers();
        segmentedGlide.disposeAll();
        terminalFontSync.restoreAllTrackedTerminalFonts();
        teardownSoftGlassPipeline();
        subpanelBridge.clearSwarmStickyClips();
        clearRootTokens(rt, doc);

        stamps.clearAttr(ATTR_SURFACE);

        for (const subDoc of rt.mirroredDocs) {
          try {
            clearRootTokens(rt, subDoc);
            subDoc.getElementById(MOTION_STYLE_ID)?.remove();
            subDoc.getElementById(STYLE_ID)?.remove();
          } catch {
            // Frame may already be detached.
          }
        }
        rt.mirroredDocs.clear();
        motionStyleEl.remove();
        styleEl.remove();
      },
      { once: true }
    );
  },
};

export default themeOpticsPlugin;
