import type { SegmentedControlDescriptor } from '@apogee/kernel';
import type { MotionTier } from '@apogee/protocol';
import { createGlidingIndicator, type GlidingIndicatorHandle } from '@apogee/motion';
import {
  ATTR_SEG_ACTIVE_ITEM,
  ATTR_SEG_AUTO_Z,
  ATTR_SEG_GLIDE,
  ATTR_SEG_READY,
  ATTR_SEG_STATIC,
  ATTR_TOGGLE_GROUP,
  isOwnedOnlyChildListMutation,
  sameElementList,
  setInlinePropIfChanged,
  toggleAttr,
} from './attr-registry';
import type { ThemeOpticsRuntime } from './runtime-context';

const SEG_VISUAL_VARS = [
  '--apogee-seg-bg',
  '--apogee-seg-bg-image',
  '--apogee-seg-shadow',
  '--apogee-seg-border',
] as const;

interface SampledPillVisual {
  readonly bg: string;
  readonly bgImage: string;
  readonly shadow: string;
  readonly border: string;
}

interface ManagedSegmentedGroup {
  readonly container: HTMLElement;
  axis: 'horizontal' | 'vertical';
  handle: GlidingIndicatorHandle;
  readonly ac: AbortController;
  activeItem: HTMLElement | null;
  hasCommittedBox: boolean;
  visualReady: boolean;
  visualSampledNative: boolean;
  wasStageStyled: boolean;
}

export interface SegmentedGlideController {
  /** Updates effective motion tier and stage state (`off` tears down with zero residue). */
  syncConfig(tier: MotionTier, stageActive: boolean): void;
  /** Re-samples native active pill colors/borders/shadows (e.g. dark/light, `/theme`, Stage switch). */
  refreshAllVisuals(): void;
  /** Coalesced microtask scan for newly mounted or removed segmented pill controls. */
  scheduleScan(): void;
  /** Immediate reconciliation pass (e.g. after portal mount or primary sync). */
  reconcileNow(): void;
  /** Rebinds discovery observers (e.g. after shell remount or portal mount). */
  rebindDiscoveryObservers(): void;
  /** Tears down all indicators, attributes, inline vars, and observers with strict zero residue. */
  disposeAll(): void;
}

/**
 * Zero-DOM-Injection Gliding Indicator Controller for Native Antigravity Segmented Pill Controls.
 *
 * - Drives each eligible segmented pill container's `::before` pseudo-element via `@apogee/motion`
 *   `createGlidingIndicator({ pseudoElement: '::before' })` (critically-damped zero-overshoot
 *   `snappy` spring with velocity-preserving mid-flight interruption on `precision`, zero-travel
 *   `120ms` fade on `reduced`, complete zero-residue teardown on `off` or `AbortSignal`).
 * - Works identically across both `Stage = active` (Soft Glass / Aurora / Wallpaper) and
 *   `Stage = none` (native solid dark/light & official `/theme`) on Primary & Sub-panel surfaces.
 * - Uses per-container surgical `DomEventHub` attribute observers (`0.000ms` idle cost on
 *   unrelated DOM churn, 0-frame synchronous click-to-glide response).
 */
export function createSegmentedGlideController(rt: ThemeOpticsRuntime): SegmentedGlideController {
  const { ctx, doc, signal } = rt;

  const tracked = new Map<HTMLElement, ManagedSegmentedGroup>();
  let effectiveTier: MotionTier = 'precision';
  let stageActive = false;
  let scanQueued = false;

  let discoveryAc: AbortController | null = null;
  let observedSubtreeRoots: HTMLElement[] = [];
  let observedDirectRoots: HTMLElement[] = [];

  const view = (): Window => doc.defaultView ?? window;

  const isStageStyledContainer = (container: HTMLElement): boolean =>
    stageActive &&
    (container.getAttribute(ATTR_TOGGLE_GROUP) === '1' ||
      container.getAttribute('data-apogee-glass-role') === 'page-control');

  const hasHostCustomBefore = (container: HTMLElement): boolean => {
    try {
      const content = view().getComputedStyle(container, '::before').content?.trim() ?? '';
      return content.length > 0 && content !== 'none' && content !== 'normal';
    } catch {
      return false;
    }
  };

  const hasVisibleBorderSide = (wRaw: string, styleRaw: string, colorRaw: string): boolean => {
    const w = Number.parseFloat(wRaw);
    if (!Number.isFinite(w) || w <= 0) return false;
    if (!styleRaw || styleRaw === 'none' || styleRaw === 'hidden') return false;
    return ctx.host.parseCssColorAlpha(colorRaw) > 0;
  };

  const sampleNativePillVisual = (activeItem: HTMLElement): SampledPillVisual | null => {
    try {
      const cs = view().getComputedStyle(activeItem);
      const hasBg = ctx.host.parseCssColorAlpha(cs.backgroundColor) > 0;
      const hasBgImage = Boolean(cs.backgroundImage && cs.backgroundImage !== 'none');
      const hasShadow = Boolean(cs.boxShadow && cs.boxShadow !== 'none');
      const hasFullBorder =
        hasVisibleBorderSide(cs.borderTopWidth, cs.borderTopStyle, cs.borderTopColor) &&
        hasVisibleBorderSide(cs.borderRightWidth, cs.borderRightStyle, cs.borderRightColor) &&
        hasVisibleBorderSide(cs.borderBottomWidth, cs.borderBottomStyle, cs.borderBottomColor) &&
        hasVisibleBorderSide(cs.borderLeftWidth, cs.borderLeftStyle, cs.borderLeftColor);

      if (!hasBg && !hasBgImage && !hasShadow && !hasFullBorder) {
        return null;
      }

      return {
        bg: hasBg ? cs.backgroundColor : 'transparent',
        bgImage: hasBgImage ? cs.backgroundImage : 'none',
        shadow: hasShadow ? cs.boxShadow : 'none',
        border: hasFullBorder
          ? `${cs.borderTopWidth} ${cs.borderTopStyle} ${cs.borderTopColor}`
          : 'none',
      };
    } catch {
      return null;
    }
  };

  const applySampledVisualVars = (
    container: HTMLElement,
    visual: SampledPillVisual | null
  ): void => {
    if (!visual) {
      for (const prop of SEG_VISUAL_VARS) {
        container.style.removeProperty(prop);
      }
      return;
    }
    setInlinePropIfChanged(container, '--apogee-seg-bg', visual.bg);
    setInlinePropIfChanged(container, '--apogee-seg-bg-image', visual.bgImage);
    setInlinePropIfChanged(container, '--apogee-seg-shadow', visual.shadow);
    setInlinePropIfChanged(container, '--apogee-seg-border', visual.border);
  };

  const clearItemActiveAttrs = (container: HTMLElement, knownActive: HTMLElement | null): void => {
    if (knownActive) {
      knownActive.removeAttribute(ATTR_SEG_ACTIVE_ITEM);
    }
    try {
      const marked = container.querySelectorAll<HTMLElement>(`[${ATTR_SEG_ACTIVE_ITEM}]`);
      for (let i = 0; i < marked.length; i += 1) {
        marked[i].removeAttribute(ATTR_SEG_ACTIVE_ITEM);
      }
    } catch {
      // Ignore selector failures on detached subtrees.
    }
  };

  const updateReadyAttr = (entry: ManagedSegmentedGroup): void => {
    const ready =
      !signal.aborted &&
      effectiveTier !== 'off' &&
      entry.activeItem !== null &&
      entry.visualReady &&
      entry.hasCommittedBox;
    toggleAttr(entry.container, ATTR_SEG_READY, ready);
  };

  const ensureVisualReady = (
    entry: ManagedSegmentedGroup,
    activeItem: HTMLElement,
    forceResample: boolean
  ): void => {
    const stageStyled = isStageStyledContainer(entry.container);
    if (stageStyled) {
      if (!entry.wasStageStyled || forceResample) {
        applySampledVisualVars(entry.container, null);
      }
      entry.wasStageStyled = true;
      entry.visualSampledNative = false;
      entry.visualReady = true;
      return;
    }

    const needsSample =
      forceResample || entry.wasStageStyled || !entry.visualSampledNative || !entry.visualReady;
    entry.wasStageStyled = false;
    if (!needsSample) return;

    // Temporarily release `data-apogee-seg-ready` synchronously (0ms flicker, same turn before
    // paint) so `getComputedStyle(activeItem)` reads the host's unmasked native active pill style.
    const hadReady = entry.container.hasAttribute(ATTR_SEG_READY);
    if (hadReady) {
      entry.container.removeAttribute(ATTR_SEG_READY);
    }
    const sampled = sampleNativePillVisual(activeItem);
    applySampledVisualVars(entry.container, sampled);
    entry.visualSampledNative = sampled !== null;
    entry.visualReady = sampled !== null;
    if (hadReady && entry.visualReady && entry.hasCommittedBox) {
      entry.container.setAttribute(ATTR_SEG_READY, '1');
    }
  };

  const createHandle = (
    entryRef: { current: ManagedSegmentedGroup | null },
    container: HTMLElement,
    axis: 'horizontal' | 'vertical'
  ): GlidingIndicatorHandle =>
    createGlidingIndicator({
      container,
      pseudoElement: '::before',
      axis,
      preset: 'snappy',
      motionTier: effectiveTier,
      matchTargetRadius: true,
      onBoxCommit: (box) => {
        const entry = entryRef.current;
        if (!entry || signal.aborted || effectiveTier === 'off') return;
        const positive = box.width > 0 && box.height > 0;
        if (entry.hasCommittedBox !== positive) {
          entry.hasCommittedBox = positive;
          updateReadyAttr(entry);
        }
      },
    });

  const detachContainer = (container: HTMLElement): void => {
    const entry = tracked.get(container);
    if (!entry) return;
    tracked.delete(container);
    entry.ac.abort();
    entry.handle.dispose();
    clearItemActiveAttrs(container, entry.activeItem);
    entry.activeItem = null;
    container.removeAttribute(ATTR_SEG_READY);
    container.removeAttribute(ATTR_SEG_GLIDE);
    container.removeAttribute(ATTR_SEG_STATIC);
    container.removeAttribute(ATTR_SEG_AUTO_Z);
    applySampledVisualVars(container, null);
  };

  const syncContainerPositionAttrs = (container: HTMLElement): void => {
    const glassForcedStatic =
      container.getAttribute('data-apogee-gpu-host-static') === '1' ||
      container.getAttribute('data-apogee-leaf-host-static') === '1';
    const glassForcedAutoZ =
      container.getAttribute('data-apogee-gpu-host-auto-z') === '1' ||
      container.getAttribute('data-apogee-leaf-host-auto-z') === '1';

    let isStatic =
      glassForcedStatic || container.getAttribute(ATTR_SEG_STATIC) === '1';
    let isAutoZ =
      glassForcedAutoZ || container.getAttribute(ATTR_SEG_AUTO_Z) === '1';

    if (!isStatic || !isAutoZ) {
      try {
        const cs = view().getComputedStyle(container);
        if (!isStatic) isStatic = cs.position === '' || cs.position === 'static';
        if (!isAutoZ) isAutoZ = cs.zIndex === '' || cs.zIndex === 'auto';
      } catch {
        // Fall back safely without forcing positioning.
      }
    }

    toggleAttr(container, ATTR_SEG_STATIC, isStatic);
    toggleAttr(container, ATTR_SEG_AUTO_Z, isAutoZ);
  };

  const syncGroupState = (
    entry: ManagedSegmentedGroup,
    allowAnimate: boolean,
    forceVisualResample = false,
    refreshIfUnchanged = true
  ): void => {
    if (signal.aborted || effectiveTier === 'off') return;
    const { container } = entry;
    const state = ctx.host.resolveSegmentedControlState(container);
    if (!state) {
      detachContainer(container);
      return;
    }

    if (state.axis !== entry.axis) {
      entry.handle.dispose();
      entry.axis = state.axis;
      entry.hasCommittedBox = false;
      const entryRef = { current: entry };
      entry.handle = createHandle(entryRef, container, state.axis);
    }

    const prevActive = entry.activeItem;

    // Multi-select (`activeCount > 1`) or empty selection (`activeCount === 0`): yield cleanly.
    if (state.activeCount !== 1 || !state.activeItem) {
      clearItemActiveAttrs(container, prevActive);
      entry.activeItem = null;
      entry.hasCommittedBox = false;
      entry.handle.moveTo(null, true);
      updateReadyAttr(entry);
      return;
    }

    const nextActive = state.activeItem;
    if (prevActive && prevActive !== nextActive) {
      prevActive.removeAttribute(ATTR_SEG_ACTIVE_ITEM);
    }
    toggleAttr(nextActive, ATTR_SEG_ACTIVE_ITEM, true);
    entry.activeItem = nextActive;

    ensureVisualReady(entry, nextActive, forceVisualResample);

    if (prevActive !== nextActive) {
      const shouldSnap = !allowAnimate || prevActive === null || !entry.hasCommittedBox;
      entry.handle.moveTo(nextActive, shouldSnap);
    } else if (refreshIfUnchanged) {
      entry.handle.refresh();
    }

    updateReadyAttr(entry);
  };

  const attachDescriptor = (desc: SegmentedControlDescriptor): void => {
    const { container, state } = desc;
    if (tracked.has(container) || !container.isConnected) return;
    if (hasHostCustomBefore(container)) return;

    toggleAttr(container, ATTR_SEG_GLIDE, true);
    syncContainerPositionAttrs(container);

    const ac = new AbortController();
    const entryRef: { current: ManagedSegmentedGroup | null } = { current: null };
    const handle = createHandle(entryRef, container, state.axis);
    const entry: ManagedSegmentedGroup = {
      container,
      axis: state.axis,
      handle,
      ac,
      activeItem: null,
      hasCommittedBox: false,
      visualReady: false,
      visualSampledNative: false,
      wasStageStyled: false,
    };
    entryRef.current = entry;
    tracked.set(container, entry);

    const itemAttrs = ctx.host.getObservedHostAttributes().segmentedItem ?? [];
    ctx.domHub.observeMutations(
      container,
      {
        subtree: true,
        childList: true,
        attributes: true,
        ...(itemAttrs.length > 0 ? { attributeFilter: [...itemAttrs] } : {}),
      },
      (records) => {
        if (signal.aborted || effectiveTier === 'off' || !tracked.has(container)) return;
        const meaningful = records.some((r) => {
          if (r.target instanceof Element && r.target.closest('[data-apogee-owned="1"]') !== null) {
            return false;
          }
          if (r.type === 'childList') {
            return !isOwnedOnlyChildListMutation(r);
          }
          return r.attributeName !== null && !r.attributeName.startsWith('data-apogee-');
        });
        if (!meaningful) return;
        syncGroupState(entry, true, false, true);
      },
      ac.signal
    );

    // Initial mount always snaps cleanly (no fly-in from 0,0).
    syncGroupState(entry, false, false, true);
  };

  const detachDiscoveryObservers = (): void => {
    discoveryAc?.abort();
    discoveryAc = null;
    observedSubtreeRoots = [];
    observedDirectRoots = [];
  };

  const disposeAll = (): void => {
    scanQueued = false;
    detachDiscoveryObservers();
    for (const container of Array.from(tracked.keys())) {
      detachContainer(container);
    }
  };

  const reconcileNow = (): void => {
    if (signal.aborted || effectiveTier === 'off') {
      disposeAll();
      return;
    }

    const descriptors = ctx.host.collectSegmentedControls();
    const nextContainers = new Set<HTMLElement>();
    for (let i = 0; i < descriptors.length; i += 1) {
      nextContainers.add(descriptors[i].container);
    }

    for (const prev of Array.from(tracked.keys())) {
      if (!nextContainers.has(prev) || !prev.isConnected) {
        detachContainer(prev);
      }
    }

    for (let i = 0; i < descriptors.length; i += 1) {
      const desc = descriptors[i];
      const existing = tracked.get(desc.container);
      if (existing) {
        const stageChanged = existing.wasStageStyled !== isStageStyledContainer(desc.container);
        syncGroupState(existing, true, stageChanged, stageChanged);
      } else {
        attachDescriptor(desc);
      }
    }
  };

  const scheduleScan = (): void => {
    if (signal.aborted || effectiveTier === 'off' || scanQueued) return;
    scanQueued = true;
    queueMicrotask(() => {
      scanQueued = false;
      if (signal.aborted || effectiveTier === 'off') return;
      reconcileNow();
    });
  };

  const rebindDiscoveryObservers = (): void => {
    if (signal.aborted || effectiveTier === 'off') {
      detachDiscoveryObservers();
      return;
    }

    const { subtreeRoots, directChildRoots } = ctx.host.getSegmentedObservationRoots(
      ctx.surfaceRole
    );
    if (
      sameElementList(observedSubtreeRoots, subtreeRoots) &&
      sameElementList(observedDirectRoots, directChildRoots)
    ) {
      return;
    }

    detachDiscoveryObservers();
    if (subtreeRoots.length === 0 && directChildRoots.length === 0) return;

    const ac = new AbortController();
    discoveryAc = ac;
    observedSubtreeRoots = [...subtreeRoots];
    observedDirectRoots = [...directChildRoots];

    const discoveryAttrs = ctx.host.getObservedHostAttributes().segmentedDiscovery ?? [];
    for (const rootEl of subtreeRoots) {
      ctx.domHub.observeMutations(
        rootEl,
        {
          childList: true,
          subtree: true,
          attributes: discoveryAttrs.length > 0,
          ...(discoveryAttrs.length > 0 ? { attributeFilter: [...discoveryAttrs] } : {}),
        },
        (records) => {
          if (signal.aborted || effectiveTier === 'off') return;
          if (!ctx.host.hasSegmentedControlMutation(records)) return;
          scheduleScan();
        },
        ac.signal
      );
    }

    for (const directEl of directChildRoots) {
      ctx.domHub.observeMutations(
        directEl,
        {
          childList: true,
          subtree: false,
        },
        (records) => {
          if (signal.aborted || effectiveTier === 'off') return;
          if (records.every(isOwnedOnlyChildListMutation)) return;
          rebindDiscoveryObservers();
          scheduleScan();
        },
        ac.signal
      );
    }

    // Re-measure active pill widths cleanly once async VF fonts finish loading.
    const fontSet = doc.fonts;
    if (fontSet && typeof fontSet.addEventListener === 'function') {
      fontSet.addEventListener(
        'loadingdone',
        () => {
          if (signal.aborted || effectiveTier === 'off') return;
          for (const entry of tracked.values()) {
            entry.handle.refresh();
          }
        },
        { signal: ac.signal }
      );
    }
  };

  const refreshAllVisuals = (): void => {
    if (signal.aborted || effectiveTier === 'off') return;
    for (const entry of Array.from(tracked.values())) {
      if (!entry.container.isConnected) {
        detachContainer(entry.container);
        continue;
      }
      syncGroupState(entry, false, true);
    }
  };

  const syncConfig = (tier: MotionTier, nextStageActive: boolean): void => {
    const prevTier = effectiveTier;
    const prevStage = stageActive;
    effectiveTier = tier;
    stageActive = nextStageActive;

    if (signal.aborted || tier === 'off') {
      disposeAll();
      return;
    }

    if (prevTier !== tier) {
      for (const entry of tracked.values()) {
        entry.handle.setMotionTier(tier);
      }
    }

    rebindDiscoveryObservers();
    reconcileNow();
    if (prevStage !== nextStageActive) {
      if (!nextStageActive) {
        for (const entry of tracked.values()) {
          if (entry.container.isConnected) {
            syncContainerPositionAttrs(entry.container);
          }
        }
      }
      refreshAllVisuals();
    }
  };

  return {
    syncConfig,
    refreshAllVisuals,
    scheduleScan,
    reconcileNow,
    rebindDiscoveryObservers,
    disposeAll,
  };
}
