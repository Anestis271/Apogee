import { ATTR_BOTTOM_FADE, ATTR_TOP_FADE, sameElementList } from './attr-registry';
import type { ManagedConvFadeViewport, ThemeOpticsRuntime } from './runtime-context';

const TOP_FADE_DEFAULT_PX = 28;
const TOP_FADE_MASK_PX_RE =
  /transparent\s*,\s*(?:black|#000(?:000)?|rgb\(\s*0\s*,\s*0\s*,\s*0\s*\))\s+(\d+(?:\.\d+)?)px/i;

function parseTopFadeSpanPx(vp: HTMLElement): number {
  const raw = vp.style.maskImage || vp.style.webkitMaskImage || '';
  const m = TOP_FADE_MASK_PX_RE.exec(raw);
  if (m) {
    const parsed = Number.parseFloat(m[1]);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.max(12, Math.min(64, parsed));
    }
  }
  return TOP_FADE_DEFAULT_PX;
}

function roundHalfPx(v: number): number {
  return Math.round(v * 2) / 2;
}

function clearTopFadeEl(el: HTMLElement): void {
  el.removeAttribute('data-apogee-top-fade');
  el.style.removeProperty('--apogee-top-fade-start');
  el.style.removeProperty('--apogee-top-fade-end');
}

function clearBottomFadeEl(el: HTMLElement): void {
  el.removeAttribute('data-apogee-bottom-fade');
  el.style.removeProperty('--apogee-bottom-fade-start');
  el.style.removeProperty('--apogee-bottom-fade-end');
}

function clearNativeConvFadeVp(vp: HTMLElement, meta?: ManagedConvFadeViewport): void {
  if (vp.hasAttribute('data-apogee-conv-gpu-isolated')) {
    vp.removeAttribute('data-apogee-conv-gpu-isolated');
  }
  if (vp.hasAttribute('data-apogee-conv-fade-vp')) {
    vp.removeAttribute('data-apogee-conv-fade-vp');
  }
  if (vp.style.getPropertyValue('--apogee-vp-fade-top')) {
    vp.style.removeProperty('--apogee-vp-fade-top');
  }
  if (vp.style.getPropertyValue('--apogee-vp-fade-bottom')) {
    vp.style.removeProperty('--apogee-vp-fade-bottom');
  }
  if (meta) {
    meta.gpuIsolated = false;
    meta.mode = '';
    meta.topVal = '';
    meta.bottomVal = '';
    meta.effTopPx = 0;
    meta.effBottomPx = 0;
  }
}

export function computeVpEdgeFades(
  vp: HTMLElement,
  targetFadePx: number
): { scrollTop: number; effTopFadePx: number; effBottomFadePx: number } | null {
  const rawScrollTop = vp.scrollTop || 0;
  if (!Number.isFinite(rawScrollTop)) return null;
  const scrollTop = Math.max(0, rawScrollTop);
  let clientHeight = vp.clientHeight || 0;
  if (clientHeight <= 0) {
    const vpRect = vp.getBoundingClientRect();
    if (vpRect.height <= 0 || vpRect.width <= 0) return null;
    clientHeight = vpRect.height;
  }
  const rawTopFadePx = scrollTop > 0.5 ? Math.min(targetFadePx, scrollTop) : 0;
  const scrollHeight = vp.scrollHeight || 0;
  const maxScrollTop =
    Number.isFinite(scrollHeight) &&
    Number.isFinite(clientHeight) &&
    scrollHeight > clientHeight
      ? scrollHeight - clientHeight
      : 0;
  const remainingBottom = Math.max(0, maxScrollTop - scrollTop);
  const rawBottomFadePx = remainingBottom > 0.5 ? Math.min(targetFadePx, remainingBottom) : 0;
  const bothActive = rawTopFadePx > 0.5 && rawBottomFadePx > 0.5;
  const maxSpan = bothActive ? clientHeight * 0.5 : clientHeight;
  const effTopFadePx = rawTopFadePx > 0.5 ? Math.min(rawTopFadePx, maxSpan) : 0;
  const effBottomFadePx = rawBottomFadePx > 0.5 ? Math.min(rawBottomFadePx, maxSpan) : 0;
  return { scrollTop, effTopFadePx, effBottomFadePx };
}

export interface ConversationFadesController {
  ensureConvFadeViewportMeta(vp: HTMLElement): ManagedConvFadeViewport;
  getObservedTopFadeViewports(): readonly HTMLElement[];
  detachConversationTopFadeObservers(): void;
  clearConversationTopFades(): void;
  syncConversationTopFades(
    viewports?: readonly HTMLElement[],
    refreshGlassCache?: boolean
  ): void;
  bindConversationTopFadeObservers(viewports: readonly HTMLElement[]): void;
}

export function createConversationFadesController(
  rt: ThemeOpticsRuntime
): ConversationFadesController {
  const { ctx, signal, managedConvViewports, managedPlane2 } = rt;
  const stampedTopFadeEls = rt.stamps.bucket(ATTR_TOP_FADE);
  const stampedBottomFadeEls = rt.stamps.bucket(ATTR_BOTTOM_FADE);

  let observedTopFadeViewports: HTMLElement[] = [];
  let topFadeObserverAc: AbortController | null = null;
  let cachedVpGlassHosts: HTMLElement[] = [];
  let convViewportSeq = 0;

  const ensureConvFadeViewportMeta = (vp: HTMLElement): ManagedConvFadeViewport => {
    let meta = managedConvViewports.get(vp);
    if (!meta) {
      convViewportSeq += 1;
      meta = {
        vp,
        groupId: `conv-vp-${convViewportSeq}`,
        targetFadePx: parseTopFadeSpanPx(vp),
        gpuIsolated: false,
        mode: '',
        topVal: '',
        bottomVal: '',
        effTopPx: 0,
        effBottomPx: 0,
        scrollTop: 0,
        contentEl: vp.firstElementChild instanceof HTMLElement ? vp.firstElementChild : null,
      };
      managedConvViewports.set(vp, meta);
    }
    return meta;
  };

  const hasTier2SurfaceInsideVp = (vp: HTMLElement): boolean => {
    for (const entry of managedPlane2.values()) {
      if (entry.hostEl.isConnected && vp.contains(entry.hostEl)) {
        return true;
      }
    }
    return false;
  };

  const applyNativeConvFadeForVp = (meta: ManagedConvFadeViewport): boolean => {
    const { vp } = meta;
    if (!vp.isConnected) {
      clearNativeConvFadeVp(vp, meta);
      return false;
    }
    const metrics = computeVpEdgeFades(vp, meta.targetFadePx);
    if (!metrics) {
      clearNativeConvFadeVp(vp, meta);
      rt.softGlassEngine?.setGpuScrollGroupState(meta.groupId, 0, 0, 0, { deferBlitOnly: true });
      return false;
    }
    if (!meta.gpuIsolated) {
      meta.gpuIsolated = true;
      if (vp.getAttribute('data-apogee-conv-gpu-isolated') !== '1') {
        vp.setAttribute('data-apogee-conv-gpu-isolated', '1');
      }
    }
    const { scrollTop, effTopFadePx, effBottomFadePx } = metrics;
    const nextMode: '' | 'top' | 'bottom' | 'both' =
      effTopFadePx > 0.5 && effBottomFadePx > 0.5
        ? 'both'
        : effTopFadePx > 0.5
          ? 'top'
          : effBottomFadePx > 0.5
            ? 'bottom'
            : '';
    const nextTopVal = effTopFadePx > 0.5 ? `${roundHalfPx(effTopFadePx)}px` : '';
    const nextBottomVal = effBottomFadePx > 0.5 ? `${roundHalfPx(effBottomFadePx)}px` : '';

    // Zero DOM mutations mid-scroll when already at full 28px top/bottom steady state.
    if (meta.mode !== nextMode) {
      meta.mode = nextMode;
      if (nextMode) {
        vp.setAttribute('data-apogee-conv-fade-vp', nextMode);
      } else {
        vp.removeAttribute('data-apogee-conv-fade-vp');
      }
    }
    if (meta.topVal !== nextTopVal) {
      meta.topVal = nextTopVal;
      if (nextTopVal) {
        vp.style.setProperty('--apogee-vp-fade-top', nextTopVal);
      } else {
        vp.style.removeProperty('--apogee-vp-fade-top');
      }
    }
    if (meta.bottomVal !== nextBottomVal) {
      meta.bottomVal = nextBottomVal;
      if (nextBottomVal) {
        vp.style.setProperty('--apogee-vp-fade-bottom', nextBottomVal);
      } else {
        vp.style.removeProperty('--apogee-vp-fade-bottom');
      }
    }
    meta.effTopPx = effTopFadePx;
    meta.effBottomPx = effBottomFadePx;
    meta.scrollTop = scrollTop;
    rt.softGlassEngine?.setGpuScrollGroupState(
      meta.groupId,
      scrollTop,
      effTopFadePx,
      effBottomFadePx,
      { deferBlitOnly: true }
    );
    return true;
  };

  const detachConversationTopFadeObservers = () => {
    topFadeObserverAc?.abort();
    topFadeObserverAc = null;
    observedTopFadeViewports = [];
    cachedVpGlassHosts = [];
  };

  const clearConversationTopFades = () => {
    detachConversationTopFadeObservers();
    for (const meta of managedConvViewports.values()) {
      clearNativeConvFadeVp(meta.vp, meta);
      rt.softGlassEngine?.clearGpuScrollGroup(meta.groupId);
    }
    managedConvViewports.clear();
    for (const el of stampedTopFadeEls) {
      clearTopFadeEl(el);
    }
    stampedTopFadeEls.clear();
    for (const el of stampedBottomFadeEls) {
      clearBottomFadeEl(el);
    }
    stampedBottomFadeEls.clear();
  };

  const refreshCachedVpGlassHosts = (viewports: readonly HTMLElement[]) => {
    const hosts = new Set<HTMLElement>();
    for (const entry of managedPlane2.values()) {
      if (entry.hostEl.isConnected) hosts.add(entry.hostEl);
    }
    for (const vp of viewports) {
      if (!vp.isConnected) continue;
      try {
        for (const el of vp.querySelectorAll<HTMLElement>(
          '[data-apogee-glass-host="leaf-plate"], [data-apogee-glass-attached="1"]'
        )) {
          if (el.isConnected) hosts.add(el);
        }
      } catch {
        // Ignore query failures.
      }
    }
    cachedVpGlassHosts = Array.from(hosts);
  };

  const buildGlassAncestorSet = (vp: HTMLElement): Set<HTMLElement> => {
    const ancestors = new Set<HTMLElement>();
    const addChain = (leaf: HTMLElement) => {
      if (!leaf.isConnected) return;
      let cur = leaf.parentElement;
      while (cur && cur !== vp) {
        if (ancestors.has(cur)) break;
        ancestors.add(cur);
        cur = cur.parentElement;
      }
    };
    for (const entry of managedPlane2.values()) addChain(entry.hostEl);
    for (const host of cachedVpGlassHosts) addChain(host);
    return ancestors;
  };

  const collectStraddlingEdgeFadeTargets = (
    parent: HTMLElement,
    bandStart: number,
    bandEnd: number,
    glassAncestors: ReadonlySet<HTMLElement>,
    out: Array<{ el: HTMLElement; rectTop: number }>
  ): void => {
    const kids = parent.children;
    for (let i = 0; i < kids.length; i += 1) {
      const child = kids[i];
      if (!(child instanceof HTMLElement)) continue;
      if (child.getAttribute('data-apogee-owned') === '1') continue;
      const r = child.getBoundingClientRect();
      if (r.height <= 0 || r.width <= 0) continue;
      if (r.bottom <= bandStart || r.top >= bandEnd) continue;

      if (child.getAttribute('data-apogee-glass-host') === 'leaf-plate') {
        // NEVER mask a Soft Glass leaf-plate host (would create a Backdrop Root blinding
        // its child glass plate). Forward the edge fade strictly onto straddling direct children.
        const hostKids = child.children;
        for (let j = 0; j < hostKids.length; j += 1) {
          const hk = hostKids[j];
          if (!(hk instanceof HTMLElement)) continue;
          const hr = hk.getBoundingClientRect();
          if (hr.height <= 0 || hr.width <= 0 || hr.bottom <= bandStart || hr.top >= bandEnd) {
            continue;
          }
          out.push({ el: hk, rectTop: hr.top });
        }
        continue;
      }

      if (child.getAttribute('data-apogee-glass-attached') !== '1' && glassAncestors.has(child)) {
        collectStraddlingEdgeFadeTargets(child, bandStart, bandEnd, glassAncestors, out);
      } else {
        out.push({ el: child, rectTop: r.top });
      }
    }
  };

  const syncConversationTopFades = (
    viewports: readonly HTMLElement[] = observedTopFadeViewports,
    refreshGlassCache = false
  ) => {
    if (signal.aborted || ctx.surfaceRole !== 'primary' || !rt.stageEnabled()) {
      for (const meta of managedConvViewports.values()) {
        clearNativeConvFadeVp(meta.vp, meta);
      }
      for (const el of stampedTopFadeEls) clearTopFadeEl(el);
      stampedTopFadeEls.clear();
      for (const el of stampedBottomFadeEls) clearBottomFadeEl(el);
      stampedBottomFadeEls.clear();
      return;
    }

    const gpuActive = Boolean(
      rt.softGlassEngine &&
        !rt.softGlassEngine.isDisposed() &&
        rt.softGlassEngine.isGpuGlassActive()
    );
    if (refreshGlassCache) {
      refreshCachedVpGlassHosts(viewports);
    }

    const nextTopTargets = new Map<
      HTMLElement,
      { startVal: string; endVal: string; endPx: number }
    >();
    const nextBottomTargets = new Map<HTMLElement, { startVal: string; endVal: string }>();

    for (const vp of viewports) {
      if (!vp.isConnected) continue;
      const meta = ensureConvFadeViewportMeta(vp);
      if (refreshGlassCache) {
        meta.targetFadePx = parseTopFadeSpanPx(vp);
      }

      // Fast GPU path: zero Tier-2 SVG backdrop-filter descendants inside `vp` ->
      // 100% hardware-composited native CSS mask-image + GLSL `uEdgeFade` (0 layout reads).
      if (gpuActive && !hasTier2SurfaceInsideVp(vp)) {
        applyNativeConvFadeForVp(meta);
        continue;
      }

      // Fallback path (WebGL2 unavailable / context-lost / Tier-2 leaf inside `vp`):
      // strictly clear native viewport mask so no Backdrop Root blinds child SVG glass,
      // then forward edge fades onto straddling leaf content blocks.
      clearNativeConvFadeVp(vp, meta);

      const rawScrollTop = vp.scrollTop || 0;
      if (!Number.isFinite(rawScrollTop)) continue;
      const scrollTop = Math.max(0, rawScrollTop);
      const vpRect = vp.getBoundingClientRect();
      if (vpRect.height <= 0 || vpRect.width <= 0) continue;

      const targetFadePx = parseTopFadeSpanPx(vp);
      const rawTopFadePx = scrollTop > 0.5 ? Math.min(targetFadePx, scrollTop) : 0;

      const scrollHeight = vp.scrollHeight || 0;
      const clientHeight = vp.clientHeight > 0 ? vp.clientHeight : vpRect.height;
      const maxScrollTop =
        Number.isFinite(scrollHeight) &&
        Number.isFinite(clientHeight) &&
        scrollHeight > clientHeight
          ? scrollHeight - clientHeight
          : 0;
      const remainingBottom = Math.max(0, maxScrollTop - scrollTop);
      const rawBottomFadePx = remainingBottom > 0.5 ? Math.min(targetFadePx, remainingBottom) : 0;

      if (rawTopFadePx <= 0.5 && rawBottomFadePx <= 0.5) continue;

      const bothActive = rawTopFadePx > 0.5 && rawBottomFadePx > 0.5;
      const maxSpan = bothActive ? vpRect.height * 0.5 : vpRect.height;
      const effTopFadePx = rawTopFadePx > 0.5 ? Math.min(rawTopFadePx, maxSpan) : 0;
      const effBottomFadePx = rawBottomFadePx > 0.5 ? Math.min(rawBottomFadePx, maxSpan) : 0;

      const glassAncestors = buildGlassAncestorSet(vp);

      if (effTopFadePx > 0.5) {
        const straddlingTop: Array<{ el: HTMLElement; rectTop: number }> = [];
        collectStraddlingEdgeFadeTargets(
          vp,
          vpRect.top,
          vpRect.top + effTopFadePx,
          glassAncestors,
          straddlingTop
        );
        for (const item of straddlingTop) {
          const startPx = roundHalfPx(vpRect.top - item.rectTop);
          const endPx = roundHalfPx(startPx + effTopFadePx);
          nextTopTargets.set(item.el, {
            startVal: `${startPx}px`,
            endVal: `${endPx}px`,
            endPx,
          });
        }
      }

      if (effBottomFadePx > 0.5) {
        const bottomBandStart = vpRect.bottom - effBottomFadePx;
        const straddlingBottom: Array<{ el: HTMLElement; rectTop: number }> = [];
        collectStraddlingEdgeFadeTargets(
          vp,
          bottomBandStart,
          vpRect.bottom,
          glassAncestors,
          straddlingBottom
        );
        for (const item of straddlingBottom) {
          const endPx = roundHalfPx(vpRect.bottom - item.rectTop);
          let startPx = roundHalfPx(endPx - effBottomFadePx);
          const topEntry = nextTopTargets.get(item.el);
          if (topEntry && startPx < topEntry.endPx) {
            startPx = Math.min(endPx, topEntry.endPx);
          }
          nextBottomTargets.set(item.el, {
            startVal: `${startPx}px`,
            endVal: `${endPx}px`,
          });
        }
      }
    }

    if (stampedTopFadeEls.size > 0) {
      for (const prev of Array.from(stampedTopFadeEls)) {
        if (!nextTopTargets.has(prev) || !prev.isConnected) {
          clearTopFadeEl(prev);
          stampedTopFadeEls.delete(prev);
        }
      }
    }

    if (stampedBottomFadeEls.size > 0) {
      for (const prev of Array.from(stampedBottomFadeEls)) {
        if (!nextBottomTargets.has(prev) || !prev.isConnected) {
          clearBottomFadeEl(prev);
          stampedBottomFadeEls.delete(prev);
        }
      }
    }

    for (const [el, vals] of nextTopTargets) {
      if (el.getAttribute('data-apogee-top-fade') !== '1') {
        el.setAttribute('data-apogee-top-fade', '1');
      }
      if (el.style.getPropertyValue('--apogee-top-fade-start') !== vals.startVal) {
        el.style.setProperty('--apogee-top-fade-start', vals.startVal);
      }
      if (el.style.getPropertyValue('--apogee-top-fade-end') !== vals.endVal) {
        el.style.setProperty('--apogee-top-fade-end', vals.endVal);
      }
      stampedTopFadeEls.add(el);
    }

    for (const [el, vals] of nextBottomTargets) {
      if (el.getAttribute('data-apogee-bottom-fade') !== '1') {
        el.setAttribute('data-apogee-bottom-fade', '1');
      }
      if (el.style.getPropertyValue('--apogee-bottom-fade-start') !== vals.startVal) {
        el.style.setProperty('--apogee-bottom-fade-start', vals.startVal);
      }
      if (el.style.getPropertyValue('--apogee-bottom-fade-end') !== vals.endVal) {
        el.style.setProperty('--apogee-bottom-fade-end', vals.endVal);
      }
      stampedBottomFadeEls.add(el);
    }
  };

  const bindConversationTopFadeObservers = (viewports: readonly HTMLElement[]) => {
    if (signal.aborted || ctx.surfaceRole !== 'primary' || !rt.stageEnabled()) {
      clearConversationTopFades();
      return;
    }
    const connected = viewports.filter((v) => v.isConnected);
    const nextSet = new Set(connected);
    for (const [vp, meta] of Array.from(managedConvViewports.entries())) {
      if (!nextSet.has(vp) || !vp.isConnected) {
        clearNativeConvFadeVp(vp, meta);
        rt.softGlassEngine?.clearGpuScrollGroup(meta.groupId);
        managedConvViewports.delete(vp);
      }
    }
    let contentChildrenMatch = sameElementList(observedTopFadeViewports, connected);
    if (contentChildrenMatch) {
      for (const vp of connected) {
        const meta = managedConvViewports.get(vp);
        const curContent = vp.firstElementChild instanceof HTMLElement ? vp.firstElementChild : null;
        if (!meta || meta.contentEl !== curContent) {
          contentChildrenMatch = false;
          break;
        }
      }
    }
    if (contentChildrenMatch) return;
    detachConversationTopFadeObservers();
    if (connected.length === 0) return;

    const ac = new AbortController();
    topFadeObserverAc = ac;
    observedTopFadeViewports = [...connected];
    for (const vp of connected) {
      const meta = ensureConvFadeViewportMeta(vp);
      const contentEl = vp.firstElementChild instanceof HTMLElement ? vp.firstElementChild : null;
      meta.contentEl = contentEl;
      vp.addEventListener(
        'scroll',
        () => {
          if (signal.aborted || !rt.stageEnabled()) return;
          const gpuActive = Boolean(
            rt.softGlassEngine &&
              !rt.softGlassEngine.isDisposed() &&
              rt.softGlassEngine.isGpuGlassActive()
          );
          if (gpuActive && !hasTier2SurfaceInsideVp(vp)) {
            applyNativeConvFadeForVp(meta);
            if (stampedTopFadeEls.size > 0) {
              for (const el of Array.from(stampedTopFadeEls)) {
                if (!el.isConnected || vp.contains(el)) {
                  clearTopFadeEl(el);
                  stampedTopFadeEls.delete(el);
                }
              }
            }
            if (stampedBottomFadeEls.size > 0) {
              for (const el of Array.from(stampedBottomFadeEls)) {
                if (!el.isConnected || vp.contains(el)) {
                  clearBottomFadeEl(el);
                  stampedBottomFadeEls.delete(el);
                }
              }
            }
            return;
          }
          syncConversationTopFades(observedTopFadeViewports);
        },
        { passive: true, signal: ac.signal }
      );
      const onVpResized = () => {
        if (signal.aborted || !rt.stageEnabled()) return;
        meta.targetFadePx = parseTopFadeSpanPx(vp);
        rt.syncPrimaryGpuCardGeometry(false);
        syncConversationTopFades(observedTopFadeViewports);
      };
      const onContentResized = () => {
        if (signal.aborted || !rt.stageEnabled()) return;
        rt.syncPrimaryGpuCardGeometry(false);
        syncConversationTopFades(observedTopFadeViewports);
      };
      ctx.domHub.observeResize(vp, onVpResized, ac.signal);
      if (contentEl && contentEl !== vp) {
        ctx.domHub.observeResize(contentEl, onContentResized, ac.signal);
      }
    }
  };

  return {
    ensureConvFadeViewportMeta,
    getObservedTopFadeViewports: () => observedTopFadeViewports,
    detachConversationTopFadeObservers,
    clearConversationTopFades,
    syncConversationTopFades,
    bindConversationTopFadeObservers,
  };
}
