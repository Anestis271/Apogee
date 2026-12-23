import type { PageScrollViewportDescriptor } from '@apogee/kernel';
import { ATTR_PAGE_STICKY_STUCK, sameElementList } from './attr-registry';
import type { ManagedPageScrollViewport, ThemeOpticsRuntime } from './runtime-context';

export interface PageScrollViewportsController {
  getObservedPageViewports(): readonly ManagedPageScrollViewport[];
  detachPageScrollViewportObservers(): void;
  clearPageScrollViewports(): void;
  bindPageScrollViewportObservers(descriptors: readonly PageScrollViewportDescriptor[]): void;
}

/**
 * Manages `O(1)` Tier-1 GPU scroll-group tracking and sticky-header stuck-state toggling for
 * Automation (`/sidecars`) and Plugins (`/customizations*`) vertical scroll viewports,
 * strictly decoupled from conversation `mask-image` edge fades.
 */
export function createPageScrollViewportsController(
  rt: ThemeOpticsRuntime
): PageScrollViewportsController {
  const { ctx, signal, managedPageViewports } = rt;

  let observedScrollers: HTMLElement[] = [];
  let pageObserverAc: AbortController | null = null;
  let pageViewportSeq = 0;

  const setStickyStuckAttr = (header: HTMLElement | null, stuck: boolean): void => {
    if (!header) return;
    if (stuck && header.isConnected) {
      if (header.getAttribute(ATTR_PAGE_STICKY_STUCK) !== '1') {
        header.setAttribute(ATTR_PAGE_STICKY_STUCK, '1');
      }
    } else if (header.hasAttribute(ATTR_PAGE_STICKY_STUCK)) {
      header.removeAttribute(ATTR_PAGE_STICKY_STUCK);
    }
  };

  const resolveContentElement = (
    scroller: HTMLElement,
    stickyHeader: HTMLElement | null
  ): HTMLElement | null => {
    for (let i = scroller.children.length - 1; i >= 0; i -= 1) {
      const child = scroller.children[i];
      if (
        child instanceof HTMLElement &&
        child !== stickyHeader &&
        child.getAttribute('data-apogee-owned') !== '1'
      ) {
        return child;
      }
    }
    return scroller.firstElementChild instanceof HTMLElement &&
      scroller.firstElementChild !== stickyHeader
      ? scroller.firstElementChild
      : null;
  };

  const syncViewportState = (meta: ManagedPageScrollViewport): void => {
    if (!meta.scroller.isConnected) {
      setStickyStuckAttr(meta.stickyHeader, false);
      meta.stuck = false;
      meta.scrollTop = 0;
      rt.softGlassEngine?.setGpuScrollGroupState(meta.groupId, 0, 0, 0, { deferBlitOnly: true });
      return;
    }
    const raw = meta.scroller.scrollTop || 0;
    const scrollTop = Number.isFinite(raw) ? Math.max(0, raw) : 0;
    const stuck = scrollTop > 0.5;
    meta.scrollTop = scrollTop;
    meta.stuck = stuck;
    setStickyStuckAttr(meta.stickyHeader, stuck);
    rt.softGlassEngine?.setGpuScrollGroupState(meta.groupId, scrollTop, 0, 0, {
      deferBlitOnly: true,
    });
  };

  const detachPageScrollViewportObservers = () => {
    pageObserverAc?.abort();
    pageObserverAc = null;
    observedScrollers = [];
  };

  const clearPageScrollViewports = () => {
    detachPageScrollViewportObservers();
    for (const meta of managedPageViewports.values()) {
      setStickyStuckAttr(meta.stickyHeader, false);
      rt.softGlassEngine?.clearGpuScrollGroup(meta.groupId);
    }
    managedPageViewports.clear();
  };

  const bindPageScrollViewportObservers = (
    descriptors: readonly PageScrollViewportDescriptor[]
  ) => {
    if (signal.aborted || ctx.surfaceRole !== 'primary' || !rt.stageEnabled()) {
      clearPageScrollViewports();
      return;
    }
    const connected = descriptors.filter((d) => d.scroller.isConnected);
    const nextByScroller = new Map<HTMLElement, HTMLElement | null>();
    for (const desc of connected) {
      nextByScroller.set(
        desc.scroller,
        desc.stickyHeader && desc.stickyHeader.isConnected ? desc.stickyHeader : null
      );
    }

    for (const [scroller, meta] of Array.from(managedPageViewports.entries())) {
      if (!nextByScroller.has(scroller) || !scroller.isConnected) {
        setStickyStuckAttr(meta.stickyHeader, false);
        rt.softGlassEngine?.clearGpuScrollGroup(meta.groupId);
        managedPageViewports.delete(scroller);
      }
    }

    const nextScrollers = Array.from(nextByScroller.keys());
    let topologyMatches = sameElementList(observedScrollers, nextScrollers);

    for (const scroller of nextScrollers) {
      const nextSticky = nextByScroller.get(scroller) ?? null;
      const nextContent = resolveContentElement(scroller, nextSticky);
      let meta = managedPageViewports.get(scroller);
      if (!meta) {
        pageViewportSeq += 1;
        meta = {
          scroller,
          stickyHeader: nextSticky,
          groupId: `page-vp-${pageViewportSeq}`,
          scrollTop: 0,
          contentEl: nextContent,
          stuck: false,
        };
        managedPageViewports.set(scroller, meta);
        topologyMatches = false;
      } else {
        if (meta.stickyHeader !== nextSticky) {
          setStickyStuckAttr(meta.stickyHeader, false);
          meta.stickyHeader = nextSticky;
          topologyMatches = false;
        }
        if (meta.contentEl !== nextContent) {
          meta.contentEl = nextContent;
          topologyMatches = false;
        }
      }
      syncViewportState(meta);
    }

    if (topologyMatches) return;
    detachPageScrollViewportObservers();
    if (nextScrollers.length === 0) return;

    const ac = new AbortController();
    pageObserverAc = ac;
    observedScrollers = [...nextScrollers];

    for (const scroller of nextScrollers) {
      const meta = managedPageViewports.get(scroller);
      if (!meta) continue;
      scroller.addEventListener(
        'scroll',
        () => {
          if (signal.aborted || !rt.stageEnabled()) return;
          syncViewportState(meta);
        },
        { passive: true, signal: ac.signal }
      );
      const onResized = () => {
        if (signal.aborted || !rt.stageEnabled()) return;
        syncViewportState(meta);
        rt.syncPrimaryGpuCardGeometry(false);
        rt.syncPrimaryReviewStickyCanvases(false);
      };
      ctx.domHub.observeResize(scroller, onResized, ac.signal);
      if (meta.stickyHeader && meta.stickyHeader !== scroller) {
        ctx.domHub.observeResize(meta.stickyHeader, onResized, ac.signal);
      }
      if (meta.contentEl && meta.contentEl !== scroller && meta.contentEl !== meta.stickyHeader) {
        ctx.domHub.observeResize(meta.contentEl, onResized, ac.signal);
      }
    }
  };

  return {
    getObservedPageViewports: () => Array.from(managedPageViewports.values()),
    detachPageScrollViewportObservers,
    clearPageScrollViewports,
    bindPageScrollViewportObservers,
  };
}
