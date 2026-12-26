import type { AuxSplitOverlayDescriptor, BoxRect } from '@apogee/kernel';
import { resolveEffectiveMotionTier } from '@apogee/motion';
import {
  observePostSmoothHeightResize,
  type GpuGlassSurfaceDescriptor,
} from '@apogee/soft-glass';
import {
  ATTR_BACKDROP_UNLOCK,
  ATTR_COMPOSER_FROST,
  ATTR_COMPOSER_OUTER,
  ATTR_COMPOSER_SNOW,
  ATTR_COMPOSER_SNOW_DISMISS,
  ATTR_CONV_VP,
  ATTR_FLOATING_PRESENCE,
  ATTR_FLOATING_WELL,
  ATTR_NO_BG_TRANSITION,
  ATTR_PAGE_STICKY,
  ATTR_REGION_B_BODY,
  ATTR_REVIEW_STICKY_HEADER,
  ATTR_REVIEW_STICKY_INNER,
  ATTR_REVIEW_STICKY_WRAP,
  ATTR_SIDEBAR_STICKY_CLEAR,
  ATTR_SIDE_PANEL_DIVIDER,
  ATTR_SPLIT_OVERLAID,
  ATTR_SPOTLIGHT_BACKDROP,
  ATTR_SPOTLIGHT_STAGE,
  ATTR_SPOTLIGHT_TILE,
  ATTR_STAGE_CLEAR,
  ATTR_STICKY_BANNER,
  ATTR_TOGGLE_GROUP,
  ATTR_TOOLBAR_CLEAR,
  measureHostLayoutBox,
  readResizeEntryBox,
  sameElementList,
} from './attr-registry';
import {
  STAGE_ID,
  type ManagedReviewStickyCanvas,
  type ThemeOpticsRuntime,
} from './runtime-context';

const MIN_BROWSER_HOLE_CUTOUT_PX = 4;
const DEFAULT_SPLIT_SLIDE_DURATION_MS = 500;
const DEFAULT_SPLIT_SLIDE_EASING = 'cubic-bezier(0.16, 1, 0.3, 1)';
const AUX_SPLIT_DEFER_MIN_SAFETY_MS = 650;
const AUX_SPLIT_DEFER_MAX_SAFETY_MS = 1500;
const AUX_SPLIT_TRANSITION_PROPS = new Set(['', 'width', 'height', 'flex-basis', 'transform']);

interface SplitSlideTiming {
  readonly durationMs: number;
  readonly easing: string;
}

const VALID_CSS_EASING_KEYWORDS = new Set([
  'linear',
  'ease',
  'ease-in',
  'ease-out',
  'ease-in-out',
  'step-start',
  'step-end',
]);

function isValidCssTimingFunction(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (VALID_CSS_EASING_KEYWORDS.has(lower)) return true;
  if (
    !(
      (lower.startsWith('cubic-bezier(') ||
        lower.startsWith('steps(') ||
        lower.startsWith('linear(')) &&
      lower.endsWith(')')
    )
  ) {
    return false;
  }
  const openIdx = trimmed.indexOf('(');
  if (openIdx < 0 || trimmed.length - openIdx <= 2) return false;
  let depth = 0;
  for (let i = openIdx; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth < 0) return false;
      if (depth === 0 && i !== trimmed.length - 1) return false;
    }
  }
  return depth === 0;
}

/** Splits a comma-separated CSS property list respecting parenthesized functions like `cubic-bezier(...)`. */
function splitCssListTopLevel(raw: string): string[] {
  const items: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      if (depth > 0) depth -= 1;
    } else if (ch === ',' && depth === 0) {
      items.push(raw.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = raw.slice(start).trim();
  if (tail.length > 0) items.push(tail);
  return items;
}

interface ClampedCutoutRect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

function roundCutoutPx(n: number): number {
  return Number(n.toFixed(2));
}

/**
 * Computes a CSS `clip-path: path(evenodd, ...)` string for Plane 0 (`#apogee-bg-stage`) that
 * covers `[0, vw] × [0, vh]` while punching out the exact union of all active browser-hole
 * rectangles. Uses an exact Y-sweep horizontal-strip decomposition so duplicate, nested, or
 * partially overlapping rectangles NEVER invert `evenodd` fill parity.
 *
 * Returns `''` when the viewport is invalid or no non-degenerate (`>= 4×4`) clamped hole exists.
 */
export function buildBrowserHoleCutoutClipPath(
  viewportWidth: number,
  viewportHeight: number,
  holes: readonly BoxRect[]
): string {
  if (
    !Number.isFinite(viewportWidth) ||
    !Number.isFinite(viewportHeight) ||
    viewportWidth <= 0 ||
    viewportHeight <= 0 ||
    holes.length === 0
  ) {
    return '';
  }

  const vw = roundCutoutPx(viewportWidth);
  const vh = roundCutoutPx(viewportHeight);
  const clamped: ClampedCutoutRect[] = [];

  for (let i = 0; i < holes.length; i += 1) {
    const h = holes[i];
    if (
      !h ||
      !Number.isFinite(h.left) ||
      !Number.isFinite(h.top) ||
      !Number.isFinite(h.width) ||
      !Number.isFinite(h.height) ||
      h.width <= 0 ||
      h.height <= 0
    ) {
      continue;
    }
    const right = h.left + h.width;
    const bottom = h.top + h.height;
    if (!Number.isFinite(right) || !Number.isFinite(bottom)) continue;

    const x1 = roundCutoutPx(Math.max(0, Math.min(vw, h.left)));
    const y1 = roundCutoutPx(Math.max(0, Math.min(vh, h.top)));
    const x2 = roundCutoutPx(Math.max(0, Math.min(vw, right)));
    const y2 = roundCutoutPx(Math.max(0, Math.min(vh, bottom)));
    if (x2 - x1 < MIN_BROWSER_HOLE_CUTOUT_PX || y2 - y1 < MIN_BROWSER_HOLE_CUTOUT_PX) continue;
    clamped.push({ x1, y1, x2, y2 });
  }

  if (clamped.length === 0) return '';

  if (clamped.length === 1) {
    const r = clamped[0];
    return `path(evenodd, "M 0 0 H ${vw} V ${vh} H 0 Z M ${r.x1} ${r.y1} H ${r.x2} V ${r.y2} H ${r.x1} Z")`;
  }

  const ySet = new Set<number>();
  for (const r of clamped) {
    ySet.add(r.y1);
    ySet.add(r.y2);
  }
  const ys = Array.from(ySet).sort((a, b) => a - b);

  const strips: ClampedCutoutRect[] = [];
  let prevBand: ClampedCutoutRect[] = [];

  for (let i = 0; i < ys.length - 1; i += 1) {
    const by1 = ys[i];
    const by2 = ys[i + 1];
    if (by2 <= by1) continue;

    const xIntervals: Array<[number, number]> = [];
    for (const r of clamped) {
      if (r.y1 <= by1 && r.y2 >= by2) {
        xIntervals.push([r.x1, r.x2]);
      }
    }
    if (xIntervals.length === 0) {
      prevBand = [];
      continue;
    }

    xIntervals.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const mergedX: Array<[number, number]> = [];
    for (const [ix1, ix2] of xIntervals) {
      const last = mergedX[mergedX.length - 1];
      if (last && ix1 <= last[1]) {
        if (ix2 > last[1]) last[1] = ix2;
      } else {
        mergedX.push([ix1, ix2]);
      }
    }

    const nextBand: ClampedCutoutRect[] = [];
    for (const [mx1, mx2] of mergedX) {
      const match = prevBand.find((p) => p.x1 === mx1 && p.x2 === mx2 && p.y2 === by1);
      if (match) {
        match.y2 = by2;
        nextBand.push(match);
      } else {
        const rect: ClampedCutoutRect = { x1: mx1, y1: by1, x2: mx2, y2: by2 };
        strips.push(rect);
        nextBand.push(rect);
      }
    }
    prevBand = nextBand;
  }

  if (strips.length === 0) return '';

  const parts: string[] = [`M 0 0 H ${vw} V ${vh} H 0 Z`];
  for (const r of strips) {
    parts.push(`M ${r.x1} ${r.y1} H ${r.x2} V ${r.y2} H ${r.x1} Z`);
  }
  return `path(evenodd, "${parts.join(' ')}")`;
}

export interface AuxSplitAndReviewController {
  detachBrowserHoleResizeObservers(): void;
  clearBrowserHoleCutout(): void;
  applyBrowserHoleCutout(
    hasHole: boolean,
    holeEls: readonly HTMLElement[],
    holeRects: readonly BoxRect[]
  ): void;
  scheduleBrowserHoleCutoutSync(): void;
  syncBrowserHoleActiveAttrImmediate(): void;
  applyImmediateFastTargets(records: readonly MutationRecord[]): boolean;
  clearReviewStickyCanvases(): void;
  reconcileReviewStickyCanvases(headers: readonly HTMLElement[]): void;
  syncPrimaryReviewStickyCanvases(immediate?: boolean): void;
  clearAuxSplitOverlayPanes(): void;
  syncAuxSplitOverlayPanes(): void;
  syncSidePanelDividersImmediate(): void;
  deferPrimarySyncUntilSplitSettled(): void;
  flushDeferredPrimarySync(): void;
  cancelDeferredPrimarySync(): void;
  notifyAuxSplitTransitionSettled(): void;
}

export function createAuxSplitAndReviewController(
  rt: ThemeOpticsRuntime
): AuxSplitAndReviewController {
  const {
    ctx,
    signal,
    doc,
    html,
    stamps,
    managedReviewStickyCanvases,
    activeSplitClipAnims,
    managedGpuCards,
  } = rt;

  const stampedSplitOverlaid = stamps.bucket(ATTR_SPLIT_OVERLAID);
  const stampedReviewStickyHeaders = stamps.bucket(ATTR_REVIEW_STICKY_HEADER);
  const stampedPageStickyHeaders = stamps.bucket(ATTR_PAGE_STICKY);

  const collectAllTrackedStickyHeaders = (): HTMLElement[] => {
    const out = new Set<HTMLElement>();
    for (const el of stampedReviewStickyHeaders) {
      if (el.isConnected) out.add(el);
    }
    for (const el of stampedPageStickyHeaders) {
      if (el.isConnected) out.add(el);
    }
    return Array.from(out);
  };

  let observedBrowserHoleResizeEls: HTMLElement[] = [];
  let browserHoleResizeAc: AbortController | null = null;
  let lastBrowserHoleStageEl: HTMLElement | null = null;
  let lastBrowserHoleClipPath: string | null = null;
  let browserHoleSyncQueued = false;
  let reviewStickySeq = 0;

  let primarySyncDeferred = false;
  let splitDeferSafetyTimerId: ReturnType<typeof setTimeout> | null = null;
  let splitDeferTransitionAc: AbortController | null = null;
  let boundSplitDeferTargets: HTMLElement[] = [];
  let activeSplitDeferKey = '';
  let splitDeferFlushMicrotaskQueued = false;

  const detachBrowserHoleResizeObservers = () => {
    browserHoleResizeAc?.abort();
    browserHoleResizeAc = null;
    observedBrowserHoleResizeEls = [];
  };

  const clearBrowserHoleCutout = () => {
    detachBrowserHoleResizeObservers();
    const hadManagedCutout =
      rt.browserHoleActive || lastBrowserHoleStageEl !== null || lastBrowserHoleClipPath !== null;
    rt.browserHoleActive = false;
    if (ctx.surfaceRole !== 'primary') {
      lastBrowserHoleStageEl = null;
      lastBrowserHoleClipPath = null;
      return;
    }
    if (html.hasAttribute('data-apogee-browser-hole-active')) {
      html.removeAttribute('data-apogee-browser-hole-active');
    }
    if (hadManagedCutout) {
      const stageEl = doc.getElementById(STAGE_ID) ?? lastBrowserHoleStageEl;
      if (stageEl) {
        stageEl.style.removeProperty('clip-path');
      }
    }
    rt.softGlassEngine?.setGpuBrowserHoleRects([], '');
    lastBrowserHoleStageEl = null;
    lastBrowserHoleClipPath = null;
  };

  const applyBrowserHoleCutout = (
    hasHole: boolean,
    holeEls: readonly HTMLElement[],
    holeRects: readonly BoxRect[]
  ) => {
    if (signal.aborted || ctx.surfaceRole !== 'primary' || !rt.stageEnabled()) {
      clearBrowserHoleCutout();
      return;
    }

    const active = hasHole || holeRects.length > 0;
    rt.browserHoleActive = active;

    if (active) {
      if (html.getAttribute('data-apogee-browser-hole-active') !== '1') {
        html.setAttribute('data-apogee-browser-hole-active', '1');
      }
    } else if (html.hasAttribute('data-apogee-browser-hole-active')) {
      html.removeAttribute('data-apogee-browser-hole-active');
    }

    const vw = Math.max(doc.defaultView?.innerWidth || 0, html.clientWidth || 0);
    const vh = Math.max(doc.defaultView?.innerHeight || 0, html.clientHeight || 0);
    const nextClip = active ? buildBrowserHoleCutoutClipPath(vw, vh, holeRects) : '';

    const stageEl = doc.getElementById(STAGE_ID);
    if (stageEl) {
      if (stageEl !== lastBrowserHoleStageEl || nextClip !== lastBrowserHoleClipPath) {
        if (nextClip) {
          stageEl.style.clipPath = nextClip;
        } else {
          stageEl.style.removeProperty('clip-path');
        }
        lastBrowserHoleStageEl = stageEl;
        lastBrowserHoleClipPath = nextClip;
      }
    } else if (!active) {
      lastBrowserHoleStageEl = null;
      lastBrowserHoleClipPath = null;
    }

    rt.softGlassEngine?.setGpuBrowserHoleRects(active ? holeRects : [], nextClip);

    const connectedHoleEls = active
      ? holeEls.filter((el): el is HTMLElement => el.isConnected)
      : [];
    if (!sameElementList(observedBrowserHoleResizeEls, connectedHoleEls)) {
      detachBrowserHoleResizeObservers();
      if (connectedHoleEls.length > 0 && !signal.aborted) {
        const ac = new AbortController();
        browserHoleResizeAc = ac;
        observedBrowserHoleResizeEls = [...connectedHoleEls];
        for (const el of connectedHoleEls) {
          ctx.domHub.observeResize(
            el,
            () => {
              if (signal.aborted || !rt.stageEnabled()) return;
              scheduleBrowserHoleCutoutSync();
            },
            ac.signal
          );
        }
      }
    }
  };

  const scheduleBrowserHoleCutoutSync = () => {
    if (signal.aborted || ctx.surfaceRole !== 'primary' || !rt.stageEnabled()) return;
    if (browserHoleSyncQueued) return;
    browserHoleSyncQueued = true;

    ctx.domHub.scheduleRead(() => {
      browserHoleSyncQueued = false;
      if (signal.aborted || !rt.stageEnabled()) return;
      const hasHole = ctx.host.hasActiveBrowserHole();
      const holeEls = ctx.host.collectBrowserHoleElements();
      const holeRects = ctx.host.collectBrowserHoleRects();
      ctx.domHub.scheduleWrite(() => {
        if (signal.aborted || !rt.stageEnabled()) return;
        applyBrowserHoleCutout(hasHole, holeEls, holeRects);
      });
    });
  };

  const syncBrowserHoleActiveAttrImmediate = () => {
    if (signal.aborted || ctx.surfaceRole !== 'primary' || !rt.stageEnabled()) return;
    const active = ctx.host.hasActiveBrowserHole();
    rt.browserHoleActive = active;
    if (active) {
      if (html.getAttribute('data-apogee-browser-hole-active') !== '1') {
        html.setAttribute('data-apogee-browser-hole-active', '1');
      }
    } else {
      if (html.hasAttribute('data-apogee-browser-hole-active')) {
        html.removeAttribute('data-apogee-browser-hole-active');
      }
      const stageEl = doc.getElementById(STAGE_ID) ?? lastBrowserHoleStageEl;
      if (stageEl) {
        stageEl.style.removeProperty('clip-path');
      }
      lastBrowserHoleClipPath = '';
    }
  };

  const clearReviewStickyCanvases = () => {
    for (const entry of managedReviewStickyCanvases.values()) {
      try {
        entry.unobserveResize();
      } catch {
        // Ignore resize unobserve errors.
      }
      if (entry.canvas.parentElement) {
        entry.canvas.remove();
      }
    }
    managedReviewStickyCanvases.clear();
    if (ctx.surfaceRole === 'primary') {
      rt.softGlassEngine?.clearGpuOwnerSurfaces('primary-review-sticky');
    }
  };

  const reconcileReviewStickyCanvases = (headers: readonly HTMLElement[]) => {
    if (
      signal.aborted ||
      ctx.surfaceRole !== 'primary' ||
      !rt.stageEnabled() ||
      !rt.softGlassEngine ||
      rt.softGlassEngine.isDisposed() ||
      !rt.softGlassEngine.isGpuGlassActive()
    ) {
      clearReviewStickyCanvases();
      return;
    }
    const nextSet = new Set<HTMLElement>();
    for (const h of headers) {
      if (h.isConnected) nextSet.add(h);
    }
    for (const [headerEl, entry] of Array.from(managedReviewStickyCanvases.entries())) {
      if (!nextSet.has(headerEl) || !headerEl.isConnected) {
        try {
          entry.unobserveResize();
        } catch {
          // Ignore resize unobserve errors.
        }
        if (entry.canvas.parentElement) {
          entry.canvas.remove();
        }
        managedReviewStickyCanvases.delete(headerEl);
      }
    }
    for (const headerEl of nextSet) {
      let entry = managedReviewStickyCanvases.get(headerEl);
      if (!entry) {
        reviewStickySeq += 1;
        const canvas = doc.createElement('canvas');
        canvas.setAttribute('data-apogee-owned', '1');
        canvas.setAttribute('data-apogee-review-sticky-canvas', '1');
        canvas.setAttribute('aria-hidden', 'true');
        headerEl.prepend(canvas);
        rt.ensureGpuResizeBatchHook();
        const initRect = measureHostLayoutBox(headerEl);
        let entryRef: ManagedReviewStickyCanvas | null = null;
        const unobserveResize = observePostSmoothHeightResize(doc, headerEl, (roEntry) => {
          if (!entryRef || signal.aborted || !headerEl.isConnected) return;
          const box = readResizeEntryBox(headerEl, roEntry);
          if (box.w < 4 || box.h < 4) return;
          if (
            Math.abs(box.w - entryRef.lastObservedW) <= 0.5 &&
            Math.abs(box.h - entryRef.lastObservedH) <= 0.5
          ) {
            return;
          }
          entryRef.lastObservedW = box.w;
          entryRef.lastObservedH = box.h;
          rt.reviewStickyResizeDirty = true;
        });
        entry = {
          id: `review-sticky:${reviewStickySeq}`,
          headerEl,
          canvas,
          lastObservedW: initRect.w,
          lastObservedH: initRect.h,
          unobserveResize,
        };
        entryRef = entry;
        managedReviewStickyCanvases.set(headerEl, entry);
      } else if (entry.canvas.parentElement !== headerEl) {
        headerEl.prepend(entry.canvas);
      }
    }
  };

  const findNearestVerticalScroller = (el: HTMLElement): HTMLElement | null => {
    const view = doc.defaultView;
    if (!view) return null;
    let cur = el.parentElement;
    while (cur && cur !== doc.body && cur !== doc.documentElement) {
      try {
        const ovY = view.getComputedStyle(cur).overflowY;
        if (ovY === 'auto' || ovY === 'scroll') return cur;
      } catch {
        // Ignore restricted style reads.
      }
      cur = cur.parentElement;
    }
    return null;
  };

  const syncPrimaryReviewStickyCanvases = (immediate = false) => {
    if (signal.aborted || ctx.surfaceRole !== 'primary') return;
    if (
      !rt.softGlassEngine ||
      rt.softGlassEngine.isDisposed() ||
      !rt.softGlassEngine.isGpuGlassActive()
    ) {
      return;
    }
    if (managedReviewStickyCanvases.size === 0) {
      rt.softGlassEngine.clearGpuOwnerSurfaces('primary-review-sticky');
      return;
    }
    const view = doc.defaultView;
    const scrollerTopCache = new Map<HTMLElement, number>();
    const next: GpuGlassSurfaceDescriptor[] = [];

    for (const entry of managedReviewStickyCanvases.values()) {
      if (!entry.headerEl.isConnected || !entry.canvas.isConnected) continue;
      let hr: DOMRect;
      try {
        hr = entry.headerEl.getBoundingClientRect();
      } catch {
        continue;
      }
      if (!Number.isFinite(hr.width) || !Number.isFinite(hr.height) || hr.width < 4 || hr.height < 4) {
        continue;
      }
      let stuckTop = hr.top;
      const scroller = findNearestVerticalScroller(entry.headerEl);
      if (scroller) {
        let scBaseTop = scrollerTopCache.get(scroller);
        if (scBaseTop === undefined) {
          try {
            const sr = scroller.getBoundingClientRect();
            const scCs = view?.getComputedStyle(scroller);
            const borderTop = Number.parseFloat(scCs?.borderTopWidth ?? '0') || 0;
            const padTop = Number.parseFloat(scCs?.paddingTop ?? '0') || 0;
            scBaseTop = sr.top + borderTop + padTop;
          } catch {
            scBaseTop = hr.top;
          }
          scrollerTopCache.set(scroller, scBaseTop);
        }
        const readStickyTopOffset = (el: HTMLElement | null): number | null => {
          if (!el || !view) return null;
          try {
            const cs = view.getComputedStyle(el);
            if (cs.position !== 'sticky') return null;
            const parsed = Number.parseFloat(cs.top ?? '');
            return Number.isFinite(parsed) ? parsed : 0;
          } catch {
            return null;
          }
        };
        const wrapEl = entry.headerEl.closest<HTMLElement>('[data-apogee-review-sticky-wrap="1"]');
        const headerTop = readStickyTopOffset(entry.headerEl);
        const wrapTop =
          wrapEl && wrapEl !== entry.headerEl ? readStickyTopOffset(wrapEl) : null;
        let stickyOffset = 0;
        if (headerTop !== null && wrapTop !== null) {
          stickyOffset = Math.max(headerTop, wrapTop);
        } else if (headerTop !== null) {
          stickyOffset = headerTop;
        } else if (wrapTop !== null) {
          stickyOffset = wrapTop;
        }
        stuckTop = scBaseTop + stickyOffset;
      }
      next.push({
        id: entry.id,
        owner: 'primary-review-sticky',
        left: hr.left,
        top: stuckTop,
        width: hr.width,
        height: hr.height,
        blitCanvas: entry.canvas,
        rawStagePassthrough: true,
        pointLight: false,
        zOrder: 1,
      });
    }
    rt.softGlassEngine.replaceGpuOwnerSurfaces('primary-review-sticky', next, undefined, immediate);
  };

  const applyImmediateFastTargets = (records: readonly MutationRecord[]): boolean => {
    const fast = ctx.host.collectImmediateStageFastTargets(records);
    for (const el of fast.stageClear) {
      stamps.stamp(ATTR_STAGE_CLEAR, el);
    }
    for (const el of fast.noBgTransition) {
      stamps.stamp(ATTR_NO_BG_TRANSITION, el);
    }
    for (const el of fast.backdropUnlock) {
      stamps.stamp(ATTR_BACKDROP_UNLOCK, el);
    }
    for (const el of fast.convViewports) {
      stamps.stamp(ATTR_CONV_VP, el);
    }
    for (const el of fast.regionBBodies) {
      stamps.stamp(ATTR_REGION_B_BODY, el);
    }
    for (const el of fast.composerOuters) {
      stamps.stamp(ATTR_COMPOSER_OUTER, el);
    }
    if (fast.composerSnows) {
      for (const el of fast.composerSnows) {
        stamps.stamp(ATTR_COMPOSER_SNOW, el);
      }
    }
    if (fast.composerSnowDismisses) {
      for (const el of fast.composerSnowDismisses) {
        stamps.stamp(ATTR_COMPOSER_SNOW_DISMISS, el);
      }
    }
    if (fast.composerFrosts) {
      for (const el of fast.composerFrosts) {
        stamps.stamp(ATTR_COMPOSER_FROST, el);
      }
    }
    if (fast.floatingPresences) {
      for (const el of fast.floatingPresences) {
        stamps.stamp(ATTR_FLOATING_PRESENCE, el);
      }
    }
    if (fast.reviewStickyWraps) {
      for (const el of fast.reviewStickyWraps) {
        stamps.stamp(ATTR_REVIEW_STICKY_WRAP, el);
      }
    }
    if (fast.reviewStickyHeaders) {
      let addedStickyHeader = false;
      for (const el of fast.reviewStickyHeaders) {
        if (el.getAttribute(ATTR_REVIEW_STICKY_HEADER) !== '1') {
          el.setAttribute(ATTR_REVIEW_STICKY_HEADER, '1');
          addedStickyHeader = true;
        }
        stampedReviewStickyHeaders.add(el);
      }
      if (addedStickyHeader && rt.softGlassEngine?.isGpuGlassActive()) {
        reconcileReviewStickyCanvases(collectAllTrackedStickyHeaders());
        syncPrimaryReviewStickyCanvases(true);
      }
    }
    if (fast.pageStickyHeaders) {
      let addedPageSticky = false;
      for (const el of fast.pageStickyHeaders) {
        if (el.getAttribute(ATTR_PAGE_STICKY) !== '1') {
          el.setAttribute(ATTR_PAGE_STICKY, '1');
          addedPageSticky = true;
        }
        stampedPageStickyHeaders.add(el);
      }
      if (addedPageSticky && rt.softGlassEngine?.isGpuGlassActive()) {
        reconcileReviewStickyCanvases(collectAllTrackedStickyHeaders());
        syncPrimaryReviewStickyCanvases(true);
      }
    }
    if (fast.sidebarStickyClears) {
      for (const el of fast.sidebarStickyClears) {
        stamps.stamp(ATTR_SIDEBAR_STICKY_CLEAR, el);
      }
    }
    if (fast.spotlightStages) {
      for (const el of fast.spotlightStages) {
        stamps.stamp(ATTR_SPOTLIGHT_STAGE, el);
      }
    }
    if (fast.spotlightBackdrops) {
      for (const el of fast.spotlightBackdrops) {
        stamps.stamp(ATTR_SPOTLIGHT_BACKDROP, el);
      }
    }
    if (fast.spotlightTiles) {
      for (const el of fast.spotlightTiles) {
        stamps.stamp(ATTR_SPOTLIGHT_TILE, el);
      }
    }
    if (fast.reviewStickyInners) {
      for (const el of fast.reviewStickyInners) {
        stamps.stamp(ATTR_REVIEW_STICKY_INNER, el);
      }
    }
    if (fast.toolbarClears) {
      for (const el of fast.toolbarClears) {
        stamps.stamp(ATTR_TOOLBAR_CLEAR, el);
      }
    }
    if (fast.floatingWells) {
      for (const el of fast.floatingWells) {
        stamps.stamp(ATTR_FLOATING_WELL, el);
      }
    }
    if (fast.stickyBanners) {
      for (const el of fast.stickyBanners) {
        stamps.stamp(ATTR_STICKY_BANNER, el);
      }
    }
    if (fast.toggleGroups) {
      for (const el of fast.toggleGroups) {
        stamps.stamp(ATTR_TOGGLE_GROUP, el);
      }
    }
    return fast.regionBBodies.length > 0;
  };

  const measureSplitAxisSize = (el: HTMLElement, axis: 'x' | 'y'): number => {
    try {
      const r = el.getBoundingClientRect();
      const raw = axis === 'x' ? r.width : r.height;
      if (Number.isFinite(raw) && raw > 0) return raw;
    } catch {
      // Fallback below.
    }
    const off = axis === 'x' ? el.offsetWidth : el.offsetHeight;
    return Number.isFinite(off) && off > 0 ? off : 0;
  };

  const measureSplitLiveVisiblePx = (
    overlaidPane: HTMLElement,
    slidingPane: HTMLElement | null,
    edge: AuxSplitOverlayDescriptor['fillEdge'],
    fullSizePx: number,
    fallbackPx: number
  ): number => {
    if (slidingPane) {
      try {
        const or = overlaidPane.getBoundingClientRect();
        const sr = slidingPane.getBoundingClientRect();
        let visible: number;
        if (edge === 'right') {
          visible = sr.left - or.left;
        } else if (edge === 'left') {
          visible = or.right - sr.right;
        } else if (edge === 'bottom') {
          visible = sr.top - or.top;
        } else {
          visible = or.bottom - sr.bottom;
        }
        if (Number.isFinite(visible)) {
          return Math.max(0, Math.min(fullSizePx, visible));
        }
      } catch {
        // Fallback below.
      }
    }
    const liveAxis = measureSplitAxisSize(
      overlaidPane,
      edge === 'top' || edge === 'bottom' ? 'y' : 'x'
    );
    if (liveAxis > 0) {
      return Math.max(0, Math.min(fullSizePx, liveAxis));
    }
    return Math.max(0, Math.min(fullSizePx, fallbackPx));
  };

  const sampleSplitSlideTiming = (slidingPane: HTMLElement | null): SplitSlideTiming => {
    if (!slidingPane) {
      return {
        durationMs: DEFAULT_SPLIT_SLIDE_DURATION_MS,
        easing: DEFAULT_SPLIT_SLIDE_EASING,
      };
    }
    try {
      const cs = doc.defaultView?.getComputedStyle(slidingPane);
      const rawProp = cs?.transitionProperty?.trim().toLowerCase() ?? '';
      if (!cs || rawProp === 'none') {
        return { durationMs: 0, easing: DEFAULT_SPLIT_SLIDE_EASING };
      }
      const props = splitCssListTopLevel(rawProp);
      let propIndex = props.findIndex((p) =>
        p === 'width' || p === 'height' || p === 'flex-basis' || p === 'transform' || p === 'all'
      );
      if (propIndex < 0) propIndex = 0;

      // CSS Transitions Level 1 §2.1: shorter duration / timing lists repeat cyclically.
      const durations = splitCssListTopLevel(cs.transitionDuration ?? '');
      const rawDur = durations.length > 0 ? durations[propIndex % durations.length] : '';
      let durationMs = DEFAULT_SPLIT_SLIDE_DURATION_MS;
      if (rawDur.endsWith('ms')) {
        const n = Number.parseFloat(rawDur.slice(0, -2));
        if (Number.isFinite(n) && n >= 0) durationMs = n;
      } else if (rawDur.endsWith('s')) {
        const n = Number.parseFloat(rawDur.slice(0, -1));
        if (Number.isFinite(n) && n >= 0) durationMs = n * 1000;
      }

      const timings = splitCssListTopLevel(cs.transitionTimingFunction ?? '');
      const rawTiming = timings.length > 0 ? timings[propIndex % timings.length] : '';
      const easing = isValidCssTimingFunction(rawTiming)
        ? rawTiming
        : DEFAULT_SPLIT_SLIDE_EASING;
      return { durationMs, easing };
    } catch {
      // Ignore restricted style reads.
    }
    return {
      durationMs: DEFAULT_SPLIT_SLIDE_DURATION_MS,
      easing: DEFAULT_SPLIT_SLIDE_EASING,
    };
  };

  const applySplitClipFreeze = (
    overlaidPane: HTMLElement,
    axis: 'x' | 'y',
    fillEdge: AuxSplitOverlayDescriptor['fillEdge'],
    fullSizePx: number
  ): HTMLElement[] => {
    const frozenChildren: HTMLElement[] = [];
    const kids = Array.from(overlaidPane.children).filter(
      (c): c is HTMLElement =>
        c instanceof HTMLElement && c.getAttribute('data-apogee-owned') !== '1'
    );
    for (const child of kids) {
      const childPx =
        kids.length === 1 ? fullSizePx : measureSplitAxisSize(child, axis) || fullSizePx;
      child.setAttribute('data-apogee-split-clip-inner', '1');
      child.style.setProperty('--apogee-split-clip-size', `${Number(childPx.toFixed(2))}px`);
      frozenChildren.push(child);
    }
    overlaidPane.setAttribute('data-apogee-split-clipping', axis);
    overlaidPane.setAttribute('data-apogee-split-clip-edge', fillEdge);
    return frozenChildren;
  };

  const cleanupSplitClipFreeze = (
    overlaidPane: HTMLElement,
    frozenChildren: readonly HTMLElement[]
  ) => {
    overlaidPane.removeAttribute('data-apogee-split-clipping');
    overlaidPane.removeAttribute('data-apogee-split-clip-edge');
    for (const child of frozenChildren) {
      child.removeAttribute('data-apogee-split-clip-inner');
      child.style.removeProperty('--apogee-split-clip-size');
    }
  };

  const cancelSplitClipAnim = (el: HTMLElement) => {
    const prev = activeSplitClipAnims.get(el);
    if (!prev) return;
    activeSplitClipAnims.delete(el);
    if (prev.anim && !prev.completed) {
      try {
        prev.anim.cancel();
      } catch {
        // Ignore already-cancelled animations.
      }
    }
    cleanupSplitClipFreeze(el, prev.frozenChildren);
  };

  const syncSidePanelDividersImmediate = () => {
    if (signal.aborted || ctx.surfaceRole !== 'primary' || !rt.stageEnabled()) return;
    stamps.sync(ATTR_SIDE_PANEL_DIVIDER, ctx.host.collectSidePanelDividers(), true);
  };

  const cancelDeferredPrimarySync = () => {
    primarySyncDeferred = false;
    activeSplitDeferKey = '';
    splitDeferFlushMicrotaskQueued = false;
    if (splitDeferSafetyTimerId !== null) {
      clearTimeout(splitDeferSafetyTimerId);
      splitDeferSafetyTimerId = null;
    }
    if (splitDeferTransitionAc) {
      splitDeferTransitionAc.abort();
      splitDeferTransitionAc = null;
    }
    boundSplitDeferTargets = [];
  };

  const flushDeferredPrimarySync = () => {
    const wasDeferred = primarySyncDeferred;
    cancelDeferredPrimarySync();
    if (!wasDeferred || signal.aborted || !rt.stageEnabled()) return;
    rt.schedulePrimarySync();
  };

  const notifyAuxSplitTransitionSettled = () => {
    if (!primarySyncDeferred || signal.aborted || !rt.stageEnabled()) return;
    if (!ctx.host.isAuxSplitTransitioning()) {
      flushDeferredPrimarySync();
    }
  };

  const hasRunningSplitTransition = (target: HTMLElement): boolean => {
    if (typeof target.getAnimations !== 'function') return false;
    try {
      return target.getAnimations().some((anim) => {
        if (anim.playState !== 'running') return false;
        const prop = (anim as { transitionProperty?: unknown }).transitionProperty;
        return typeof prop === 'string' ? AUX_SPLIT_TRANSITION_PROPS.has(prop) : true;
      });
    } catch {
      return false;
    }
  };

  const deferPrimarySyncUntilSplitSettled = () => {
    if (signal.aborted || ctx.surfaceRole !== 'primary' || !rt.stageEnabled()) return;
    const wasDeferred = primarySyncDeferred;
    primarySyncDeferred = true;

    const nextKey = ctx.host.getAuxSplitTransitionKey();
    const transitionPhaseChanged = !wasDeferred || (nextKey.length > 0 && nextKey !== activeSplitDeferKey);
    if (nextKey.length > 0) {
      activeSplitDeferKey = nextKey;
    }

    const targets = new Set<HTMLElement>();
    let maxSlideDurationMs = 0;
    for (const desc of ctx.host.collectAuxSplitOverlayPanes()) {
      if (desc.slidingPane && desc.slidingPane.isConnected) {
        targets.add(desc.slidingPane);
        maxSlideDurationMs = Math.max(
          maxSlideDurationMs,
          sampleSplitSlideTiming(desc.slidingPane).durationMs
        );
      }
    }
    if (targets.size === 0) {
      const resizeTargets = ctx.host.getAuxSplitResizeTargets();
      const slidingFallback =
        resizeTargets.length >= 2 ? resizeTargets[resizeTargets.length - 1] : resizeTargets[0];
      if (slidingFallback && slidingFallback.isConnected) {
        targets.add(slidingFallback);
        maxSlideDurationMs = Math.max(
          maxSlideDurationMs,
          sampleSplitSlideTiming(slidingFallback).durationMs
        );
      }
    }

    const nextTargets = Array.from(targets);
    const targetsChanged =
      !splitDeferTransitionAc || !sameElementList(boundSplitDeferTargets, nextTargets);

    if (targetsChanged) {
      if (splitDeferTransitionAc) {
        splitDeferTransitionAc.abort();
        splitDeferTransitionAc = null;
      }
      const ac = new AbortController();
      splitDeferTransitionAc = ac;
      boundSplitDeferTargets = nextTargets;
      signal.addEventListener('abort', () => ac.abort(), { once: true, signal: ac.signal });

      const onSlidingPaneSettled = (ev: Event) => {
        if (signal.aborted || !rt.stageEnabled() || !primarySyncDeferred) return;
        const target = ev.currentTarget;
        if (!(target instanceof HTMLElement) || ev.target !== target) return;
        const prop = (ev as TransitionEvent).propertyName ?? '';
        if (prop && !AUX_SPLIT_TRANSITION_PROPS.has(prop)) return;
        // On rapid double-click reversal, Chromium fires `transitioncancel` while a new split
        // transition is already active; only flush cancel once no split transition remains.
        if (ev.type === 'transitioncancel' && ctx.host.isAuxSplitTransitioning()) {
          return;
        }
        if (splitDeferFlushMicrotaskQueued) return;
        splitDeferFlushMicrotaskQueued = true;
        queueMicrotask(() => {
          splitDeferFlushMicrotaskQueued = false;
          if (signal.aborted || !rt.stageEnabled() || !primarySyncDeferred) return;
          if (ev.type === 'transitionend' && hasRunningSplitTransition(target)) {
            return;
          }
          flushDeferredPrimarySync();
        });
      };

      for (const target of nextTargets) {
        target.addEventListener('transitionend', onSlidingPaneSettled, {
          passive: true,
          signal: ac.signal,
        });
        target.addEventListener('transitioncancel', onSlidingPaneSettled, {
          passive: true,
          signal: ac.signal,
        });
      }
    }

    // Re-arm the bounded safety timeout ONLY on initial deferral or a genuine transition phase
    // reversal (`maximizing` <-> `restoring`), NEVER on unrelated virtualizer mutations within
    // the same stuck phase — preventing both premature mid-reversal flushes and timer starvation.
    if (transitionPhaseChanged || splitDeferSafetyTimerId === null) {
      if (splitDeferSafetyTimerId !== null) {
        clearTimeout(splitDeferSafetyTimerId);
        splitDeferSafetyTimerId = null;
      }
      const safetyMs = Math.min(
        AUX_SPLIT_DEFER_MAX_SAFETY_MS,
        Math.max(AUX_SPLIT_DEFER_MIN_SAFETY_MS, Math.round(maxSlideDurationMs) + 150)
      );
      splitDeferSafetyTimerId = setTimeout(() => {
        splitDeferSafetyTimerId = null;
        flushDeferredPrimarySync();
      }, safetyMs);
    }
  };

  const clearAuxSplitOverlayPanes = () => {
    cancelDeferredPrimarySync();
    for (const el of Array.from(activeSplitClipAnims.keys())) {
      cancelSplitClipAnim(el);
    }
    stamps.sync(ATTR_SPLIT_OVERLAID, [], false);
  };

  const syncAuxSplitOverlayPanes = () => {
    if (signal.aborted || ctx.surfaceRole !== 'primary' || !rt.stageEnabled()) {
      clearAuxSplitOverlayPanes();
      return;
    }
    const descriptors = ctx.host.collectAuxSplitOverlayPanes();
    const activePanes = new Set<HTMLElement>();
    const effectiveTier = resolveEffectiveMotionTier(rt.latestCfg.theme.motion, doc.defaultView);
    let visibilityChanged = false;

    for (const desc of descriptors) {
      const { overlaidPane, slidingPane, fillEdge, transition, overlaid } = desc;
      activePanes.add(overlaidPane);

      if (transition === null) {
        if (overlaid) {
          if (!stampedSplitOverlaid.has(overlaidPane)) {
            overlaidPane.setAttribute('data-apogee-split-overlaid', '1');
            stampedSplitOverlaid.add(overlaidPane);
            visibilityChanged = true;
          }
          cancelSplitClipAnim(overlaidPane);
        } else {
          cancelSplitClipAnim(overlaidPane);
          if (stampedSplitOverlaid.has(overlaidPane)) {
            overlaidPane.removeAttribute('data-apogee-split-overlaid');
            stampedSplitOverlaid.delete(overlaidPane);
            visibilityChanged = true;
          }
        }
        continue;
      }

      const existing = activeSplitClipAnims.get(overlaidPane);
      if (existing && existing.mode === transition) {
        continue;
      }

      const slideTiming = sampleSplitSlideTiming(slidingPane);
      const durationMs = effectiveTier === 'off' ? 0 : slideTiming.durationMs;
      const easing = slideTiming.easing;
      const axis: 'x' | 'y' = fillEdge === 'top' || fillEdge === 'bottom' ? 'y' : 'x';
      const dimProp = axis === 'x' ? 'width' : 'height';
      const fullSizePx = existing ? existing.fullSizePx : measureSplitAxisSize(overlaidPane, axis);
      const canAnimate =
        durationMs > 10 && fullSizePx > 1 && typeof overlaidPane.animate === 'function';

      if (!canAnimate) {
        cancelSplitClipAnim(overlaidPane);
        if (transition === 'maximizing') {
          if (!stampedSplitOverlaid.has(overlaidPane)) {
            overlaidPane.setAttribute('data-apogee-split-overlaid', '1');
            stampedSplitOverlaid.add(overlaidPane);
            visibilityChanged = true;
          }
        } else if (stampedSplitOverlaid.has(overlaidPane)) {
          overlaidPane.removeAttribute('data-apogee-split-overlaid');
          stampedSplitOverlaid.delete(overlaidPane);
          visibilityChanged = true;
        }
        continue;
      }

      if (transition === 'maximizing') {
        const fromPx = stampedSplitOverlaid.has(overlaidPane)
          ? 0
          : existing?.mode === 'restoring'
            ? measureSplitLiveVisiblePx(overlaidPane, slidingPane, fillEdge, fullSizePx, fullSizePx)
            : fullSizePx;
        cancelSplitClipAnim(overlaidPane);
        if (stampedSplitOverlaid.has(overlaidPane)) {
          overlaidPane.removeAttribute('data-apogee-split-overlaid');
          stampedSplitOverlaid.delete(overlaidPane);
          visibilityChanged = true;
        }
        const frozenChildren = applySplitClipFreeze(overlaidPane, axis, fillEdge, fullSizePx);
        const anim = overlaidPane.animate(
          [
            { [dimProp]: `${Number(fromPx.toFixed(2))}px` },
            { [dimProp]: '0px' },
          ],
          {
            duration: durationMs,
            easing,
            fill: 'forwards',
          }
        );
        anim.finished?.catch(() => {});
        activeSplitClipAnims.set(overlaidPane, {
          anim,
          mode: 'maximizing',
          axis,
          fillEdge,
          fullSizePx,
          frozenChildren,
          completed: false,
        });
      } else {
        const fromPx = stampedSplitOverlaid.has(overlaidPane)
          ? 0
          : measureSplitLiveVisiblePx(overlaidPane, slidingPane, fillEdge, fullSizePx, 0);
        if (fromPx >= fullSizePx - 1) {
          cancelSplitClipAnim(overlaidPane);
          if (stampedSplitOverlaid.has(overlaidPane)) {
            overlaidPane.removeAttribute('data-apogee-split-overlaid');
            stampedSplitOverlaid.delete(overlaidPane);
            visibilityChanged = true;
          }
          activeSplitClipAnims.set(overlaidPane, {
            anim: null,
            mode: 'restoring',
            axis,
            fillEdge,
            fullSizePx,
            frozenChildren: [],
            completed: true,
          });
          continue;
        }
        cancelSplitClipAnim(overlaidPane);
        const frozenChildren = applySplitClipFreeze(overlaidPane, axis, fillEdge, fullSizePx);
        const anim = overlaidPane.animate(
          [
            { [dimProp]: `${Number(fromPx.toFixed(2))}px` },
            { [dimProp]: `${Number(fullSizePx.toFixed(2))}px` },
          ],
          {
            duration: durationMs,
            easing,
            fill: 'none',
          }
        );
        anim.finished?.catch(() => {});
        const rec = {
          anim,
          mode: 'restoring' as const,
          axis,
          fillEdge,
          fullSizePx,
          frozenChildren,
          completed: false,
        };
        activeSplitClipAnims.set(overlaidPane, rec);
        anim.addEventListener?.(
          'finish',
          () => {
            if (activeSplitClipAnims.get(overlaidPane) === rec) {
              rec.completed = true;
              cleanupSplitClipFreeze(overlaidPane, rec.frozenChildren);
              rec.frozenChildren = [];
            }
          },
          { once: true }
        );
        if (stampedSplitOverlaid.has(overlaidPane)) {
          overlaidPane.removeAttribute('data-apogee-split-overlaid');
          stampedSplitOverlaid.delete(overlaidPane);
          visibilityChanged = true;
        }
      }
    }

    for (const el of Array.from(activeSplitClipAnims.keys())) {
      if (!activePanes.has(el) || !el.isConnected) {
        cancelSplitClipAnim(el);
      }
    }
    for (const el of Array.from(stampedSplitOverlaid)) {
      if (!activePanes.has(el) || !el.isConnected) {
        el.removeAttribute('data-apogee-split-overlaid');
        stampedSplitOverlaid.delete(el);
        visibilityChanged = true;
      }
    }

    // Keep the vertical right-pane divider synchronized on Frame 0 across maximizing, restoring,
    // rapid double-clicks, and settled maximized transitions (never waiting for deferred primary sync).
    syncSidePanelDividersImmediate();

    if (visibilityChanged) {
      let hasSharedCanvasCard = false;
      for (const card of managedGpuCards.values()) {
        if (!card.blitCanvas) {
          hasSharedCanvasCard = true;
          break;
        }
      }
      if (hasSharedCanvasCard) {
        ctx.domHub.scheduleWrite(() => {
          if (!signal.aborted && rt.stageEnabled()) {
            rt.syncPrimaryGpuCardGeometry(false);
          }
        });
      }
    }
  };

  return {
    detachBrowserHoleResizeObservers,
    clearBrowserHoleCutout,
    applyBrowserHoleCutout,
    scheduleBrowserHoleCutoutSync,
    syncBrowserHoleActiveAttrImmediate,
    applyImmediateFastTargets,
    clearReviewStickyCanvases,
    reconcileReviewStickyCanvases,
    syncPrimaryReviewStickyCanvases,
    clearAuxSplitOverlayPanes,
    syncAuxSplitOverlayPanes,
    syncSidePanelDividersImmediate,
    deferPrimarySyncUntilSplitSettled,
    flushDeferredPrimarySync,
    cancelDeferredPrimarySync,
    notifyAuxSplitTransitionSettled,
  };
}
