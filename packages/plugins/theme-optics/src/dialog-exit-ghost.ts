import type { MotionTier } from '@apogee/protocol';
import { CUBIC_PRESETS, REDUCED_FADE_MS } from '@apogee/motion';
import type { SurfaceHandle } from '@apogee/soft-glass';
import {
  AGY_NATIVE_CIRCULAR_SQUIRCLE,
  type ManagedPlane2Surface,
  type ThemeOpticsRuntime,
} from './runtime-context';

interface DialogBackdropSnapshot {
  readonly backgroundColor: string | null;
  readonly backgroundImage: string | null;
  readonly backdropFilter: string | null;
  readonly opacity: number;
  readonly zIndex: string | null;
}

interface DialogSnapshotMeta {
  rect: { top: number; left: number; width: number; height: number };
  zIndex: string;
  backdrop: DialogBackdropSnapshot | null;
  backdropEl: HTMLElement | null;
}

interface ActiveDialogExitGhost {
  readonly layerEl: HTMLDivElement;
  readonly ghostEl: HTMLElement | null;
  readonly backdropEl: HTMLDivElement | null;
  readonly handle: SurfaceHandle | null;
  rafId: number | null;
  timerId: ReturnType<typeof setTimeout> | null;
  ac: AbortController | null;
  disposed: boolean;
}

export interface DialogExitGhostController {
  trackDialog(entry: ManagedPlane2Surface, backdropEl?: HTMLElement | null): void;
  refreshDialogSnapshot(entry: ManagedPlane2Surface, backdropEl?: HTMLElement | null): void;
  untrackDialog(hostEl: HTMLElement): void;
  spawnExitGhost(entry: ManagedPlane2Surface, effectiveTier: MotionTier): boolean;
  spawnBackdropExitOnly(entry: ManagedPlane2Surface, effectiveTier: MotionTier): boolean;
  clearAll(): void;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const FALLBACK_MODAL_Z_INDEX = '50';

function parseElementZIndex(doc: Document, el: HTMLElement): string | null {
  const view = doc.defaultView ?? window;
  try {
    const rawZ = view.getComputedStyle(el).zIndex?.trim() ?? '';
    if (!rawZ || rawZ === 'auto') return null;
    const parsed = Number.parseInt(rawZ, 10);
    return Number.isFinite(parsed) ? String(parsed) : null;
  } catch {
    return null;
  }
}

function captureDialogStackZIndex(doc: Document, el: HTMLElement): string {
  let bestZ: number | null = null;
  let cur: HTMLElement | null = el;
  while (cur && cur !== doc.body && cur !== doc.documentElement) {
    const zStr = parseElementZIndex(doc, cur);
    if (zStr !== null) {
      const parsed = Number.parseInt(zStr, 10);
      if (bestZ === null || parsed > bestZ) {
        bestZ = parsed;
      }
    }
    cur = cur.parentElement;
  }
  return bestZ !== null ? String(bestZ) : FALLBACK_MODAL_Z_INDEX;
}

function measureLiveDialogRect(
  el: HTMLElement
): { top: number; left: number; width: number; height: number } | null {
  if (!el.isConnected) return null;
  try {
    const r = el.getBoundingClientRect();
    if (
      Number.isFinite(r.top) &&
      Number.isFinite(r.left) &&
      Number.isFinite(r.width) &&
      Number.isFinite(r.height) &&
      r.width >= 8 &&
      r.height >= 8
    ) {
      return { top: r.top, left: r.left, width: r.width, height: r.height };
    }
  } catch {
    // Ignore layout read errors.
  }
  return null;
}

function buildOwnedExitBackdrop(doc: Document, snapshot: DialogBackdropSnapshot): HTMLDivElement {
  const backdropEl = doc.createElement('div');
  backdropEl.setAttribute('data-apogee-owned', '1');
  backdropEl.setAttribute('data-apogee-dialog-exit-backdrop', '1');
  backdropEl.style.position = 'fixed';
  backdropEl.style.inset = '0';
  backdropEl.style.pointerEvents = 'none';
  if (snapshot.backgroundColor) {
    backdropEl.style.backgroundColor = snapshot.backgroundColor;
  }
  if (snapshot.backgroundImage) {
    backdropEl.style.backgroundImage = snapshot.backgroundImage;
  }
  if (snapshot.backdropFilter) {
    backdropEl.style.backdropFilter = snapshot.backdropFilter;
  }
  backdropEl.style.setProperty('--apogee-dialog-backdrop-opacity', String(snapshot.opacity));
  return backdropEl;
}

function findDirectBodyChildAncestor(doc: Document, el: HTMLElement): HTMLElement | null {
  if (!doc.body || !el.isConnected) return null;
  let cur: HTMLElement | null = el;
  while (cur && cur.parentElement && cur.parentElement !== doc.body) {
    cur = cur.parentElement;
  }
  return cur && cur.parentElement === doc.body ? cur : null;
}

/**
 * Manages Backdrop-Root-free Soft Glass exit transitions for dialogs (and dimming backdrops)
 * that unmount synchronously from React (`parent.removeChild(...)` without Base UI
 * `[data-ending-style]`).
 *
 * Guarantees:
 * - Zero host DOM reparenting (clones detached tree strictly into an owned fixed layer).
 * - Preserves live scroll positions (via one passive capture listener), live form values, and
 *   settled dimming backdrop appearance (CSS Color 4 alpha, opacity, gradient, backdrop filter).
 * - Strips non-SVG `id`s, radio `name`s, ARIA dialog roles, and local point-light canvases
 *   so rapid reopen never causes ID or state collisions.
 * - Reuses the hot `<filter>` cache entry (`pointLight: false`) with zero PNG re-encodes.
 * - Supports hybrid backdrop-only exit ghosts when a sibling backdrop unmounts synchronously
 *   while a live dialog stays mounted playing `[data-ending-style]`.
 * - Immediately cancels & cleans up on `Stage = none`, `motion = 'off'`, new dialog mount,
 *   reopen, or plugin `AbortSignal`.
 */
export function createDialogExitGhostController(
  rt: ThemeOpticsRuntime
): DialogExitGhostController {
  const { doc, signal } = rt;
  const activeGhosts = new Set<ActiveDialogExitGhost>();
  const dialogMeta = new WeakMap<HTMLElement, DialogSnapshotMeta>();
  const scrollSnapshots = new WeakMap<
    HTMLElement,
    WeakMap<HTMLElement, { top: number; left: number }>
  >();
  const scrollListenerAcs = new WeakMap<HTMLElement, AbortController>();
  const backdropListenerAcs = new WeakMap<
    HTMLElement,
    { el: HTMLElement; ac: AbortController }
  >();

  const captureBackdropSnapshot = (
    el: HTMLElement | null | undefined,
    prev: DialogBackdropSnapshot | null,
    dialogPhase: ManagedPlane2Surface['dialogPhase']
  ): DialogBackdropSnapshot | null => {
    if (!el || !el.isConnected) return prev;
    const view = doc.defaultView ?? window;
    let cs: CSSStyleDeclaration;
    try {
      cs = view.getComputedStyle(el);
    } catch {
      return prev;
    }

    const bgRaw = cs.backgroundColor?.trim() ?? '';
    const bgAlpha = rt.ctx.host.parseCssColorAlpha(bgRaw);
    const backgroundColor = bgAlpha > 0.01 ? bgRaw : null;
    const bgImgRaw = cs.backgroundImage?.trim() ?? '';
    const backgroundImage = bgImgRaw && bgImgRaw !== 'none' ? bgImgRaw : null;
    const bfRaw = (
      cs.backdropFilter ||
      (cs as unknown as { webkitBackdropFilter?: string }).webkitBackdropFilter ||
      ''
    ).trim();
    const backdropFilter = bfRaw && bfRaw !== 'none' ? bfRaw : null;

    const isAncestorControlled =
      el.getAttribute('data-apogee-modal-wrapper') === '1' ||
      el.getAttribute('data-apogee-dialog-backdrop') === 'ancestor';
    const isSiblingControlled = el.getAttribute('data-apogee-dialog-backdrop') === 'sibling';
    const isEnteringControlled =
      (isAncestorControlled || isSiblingControlled) &&
      (dialogPhase === 'starting' || dialogPhase === 'entering');

    if (isEnteringControlled && prev) {
      return prev;
    }

    if (!backgroundColor && !backgroundImage && !backdropFilter) {
      return isEnteringControlled || dialogPhase === 'starting' || dialogPhase === 'entering'
        ? prev
        : null;
    }

    const rawOp = Number.parseFloat(cs.opacity ?? '1');
    const clampedOp = Number.isFinite(rawOp) ? Math.min(1, Math.max(0, rawOp)) : 1;
    let opacity = isAncestorControlled ? 1 : clampedOp;
    if (isSiblingControlled && opacity <= 0.01) {
      const targetOpVar = Number.parseFloat(
        el.style.getPropertyValue('--apogee-dialog-backdrop-opacity').trim()
      );
      if (Number.isFinite(targetOpVar) && targetOpVar > 0.01) {
        opacity = Math.min(1, targetOpVar);
      }
    }

    const zIndex = parseElementZIndex(doc, el);

    if (opacity <= 0.01) {
      if (prev && prev.opacity > 0.01) {
        opacity = prev.opacity;
      } else if (
        (dialogPhase === 'starting' ||
          dialogPhase === 'entering' ||
          rt.ctx.host.evaluatePopupPhase(el).phase === 'starting') &&
        ((backgroundColor !== null && bgAlpha < 0.99) ||
          backgroundImage !== null ||
          backdropFilter !== null)
      ) {
        opacity = 1;
      } else {
        return null;
      }
    }

    return { backgroundColor, backgroundImage, backdropFilter, opacity, zIndex };
  };

  const disposeGhost = (ghost: ActiveDialogExitGhost): void => {
    if (ghost.disposed) return;
    ghost.disposed = true;
    activeGhosts.delete(ghost);
    if (ghost.rafId !== null) {
      const view = doc.defaultView ?? window;
      const caf = view.cancelAnimationFrame ?? cancelAnimationFrame;
      if (typeof caf === 'function') {
        caf.call(view, ghost.rafId);
      }
      ghost.rafId = null;
    }
    if (ghost.timerId !== null) {
      clearTimeout(ghost.timerId);
      ghost.timerId = null;
    }
    if (ghost.ac) {
      ghost.ac.abort();
      ghost.ac = null;
    }
    try {
      ghost.handle?.dispose();
    } catch {
      // Ignore already-disposed handle.
    }
    ghost.layerEl.remove();
  };

  const clearAll = (): void => {
    for (const ghost of Array.from(activeGhosts)) {
      disposeGhost(ghost);
    }
    activeGhosts.clear();
  };

  const unbindBackdropListeners = (hostEl: HTMLElement): void => {
    const existing = backdropListenerAcs.get(hostEl);
    if (existing) {
      existing.ac.abort();
      backdropListenerAcs.delete(hostEl);
    }
  };

  const untrackDialog = (hostEl: HTMLElement): void => {
    const ac = scrollListenerAcs.get(hostEl);
    if (ac) {
      ac.abort();
      scrollListenerAcs.delete(hostEl);
    }
    unbindBackdropListeners(hostEl);
  };

  const bindBackdropSettleListeners = (
    entry: ManagedPlane2Surface,
    backdropEl: HTMLElement | null
  ): void => {
    const existing = backdropListenerAcs.get(entry.hostEl);
    if (!backdropEl || !backdropEl.isConnected) {
      if (existing) {
        existing.ac.abort();
        backdropListenerAcs.delete(entry.hostEl);
      }
      return;
    }
    if (existing && existing.el === backdropEl) return;
    if (existing) {
      existing.ac.abort();
      backdropListenerAcs.delete(entry.hostEl);
    }
    const ac = new AbortController();
    backdropListenerAcs.set(entry.hostEl, { el: backdropEl, ac });
    const onSettled = () => {
      if (signal.aborted || !entry.hostEl.isConnected || entry.dialogPhase === 'exiting') return;
      refreshDialogSnapshot(entry, backdropEl);
    };
    backdropEl.addEventListener('animationend', onSettled, { passive: true, signal: ac.signal });
    backdropEl.addEventListener('transitionend', onSettled, { passive: true, signal: ac.signal });
    signal.addEventListener('abort', () => unbindBackdropListeners(entry.hostEl), {
      once: true,
      signal: ac.signal,
    });
  };

  const refreshDialogSnapshot = (
    entry: ManagedPlane2Surface,
    backdropEl?: HTMLElement | null
  ): void => {
    if (!entry.hostEl.isConnected) return;
    const rect = measureLiveDialogRect(entry.hostEl);
    if (!rect) return;
    const prevMeta = dialogMeta.get(entry.hostEl);
    const zIndex = captureDialogStackZIndex(doc, entry.hostEl);
    const candidateBackdrop =
      backdropEl ?? entry.dialogBackdropEl ?? entry.modalWrapperEl ?? null;
    const backdrop = candidateBackdrop
      ? captureBackdropSnapshot(candidateBackdrop, prevMeta?.backdrop ?? null, entry.dialogPhase)
      : null;
    dialogMeta.set(entry.hostEl, {
      rect,
      zIndex,
      backdrop,
      backdropEl: candidateBackdrop,
    });
    bindBackdropSettleListeners(entry, candidateBackdrop);
  };

  const trackDialog = (entry: ManagedPlane2Surface, backdropEl?: HTMLElement | null): void => {
    refreshDialogSnapshot(entry, backdropEl);
    if (scrollListenerAcs.has(entry.hostEl)) return;
    const ac = new AbortController();
    scrollListenerAcs.set(entry.hostEl, ac);
    let scrollMap = scrollSnapshots.get(entry.hostEl);
    if (!scrollMap) {
      scrollMap = new WeakMap<HTMLElement, { top: number; left: number }>();
      scrollSnapshots.set(entry.hostEl, scrollMap);
    }
    const capturedMap = scrollMap;
    entry.hostEl.addEventListener(
      'scroll',
      (ev: Event) => {
        const target = ev.target;
        if (target instanceof HTMLElement) {
          capturedMap.set(target, { top: target.scrollTop, left: target.scrollLeft });
        }
      },
      { capture: true, passive: true, signal: ac.signal }
    );
    signal.addEventListener('abort', () => untrackDialog(entry.hostEl), {
      once: true,
      signal: ac.signal,
    });
  };

  const spawnBackdropExitOnly = (
    entry: ManagedPlane2Surface,
    effectiveTier: MotionTier
  ): boolean => {
    if (
      signal.aborted ||
      !rt.stageEnabled() ||
      effectiveTier === 'off' ||
      entry.role !== 'dialog' ||
      !entry.dialogEnteredOnce ||
      !doc.body
    ) {
      return false;
    }

    const meta = dialogMeta.get(entry.hostEl);
    if (!meta?.backdrop) {
      return false;
    }
    // Never double-darken if the original backdrop is still connected in the DOM.
    if (meta.backdropEl && meta.backdropEl.isConnected) {
      return false;
    }

    clearAll();

    const layerEl = doc.createElement('div');
    layerEl.setAttribute('data-apogee-owned', '1');
    layerEl.setAttribute('data-apogee-dialog-exit-layer', '1');
    layerEl.setAttribute('data-apogee-dialog-exit-backdrop-only', '1');
    layerEl.setAttribute('aria-hidden', 'true');
    layerEl.style.position = 'fixed';
    layerEl.style.inset = '0';
    layerEl.style.pointerEvents = 'none';
    layerEl.style.isolation = 'auto';

    const dialogZ = Number.parseInt(meta.zIndex, 10);
    const backdropZ = meta.backdrop.zIndex !== null ? Number.parseInt(meta.backdrop.zIndex, 10) : NaN;
    if (Number.isFinite(backdropZ) && (!Number.isFinite(dialogZ) || backdropZ <= dialogZ)) {
      layerEl.style.zIndex = String(backdropZ);
    } else {
      layerEl.style.zIndex = meta.zIndex;
    }

    const backdropEl = buildOwnedExitBackdrop(doc, meta.backdrop);
    layerEl.appendChild(backdropEl);

    const dialogBodyChild = findDirectBodyChildAncestor(doc, entry.hostEl);
    if (dialogBodyChild && dialogBodyChild.parentElement === doc.body) {
      doc.body.insertBefore(layerEl, dialogBodyChild);
    } else {
      doc.body.appendChild(layerEl);
    }

    const ghost: ActiveDialogExitGhost = {
      layerEl,
      ghostEl: null,
      backdropEl,
      handle: null,
      rafId: null,
      timerId: null,
      ac: null,
      disposed: false,
    };
    activeGhosts.add(ghost);

    const exitMs =
      effectiveTier === 'reduced' ? REDUCED_FADE_MS : CUBIC_PRESETS.exitPanel.durationMs;

    const beginExit = () => {
      if (ghost.disposed || signal.aborted || !rt.stageEnabled()) {
        disposeGhost(ghost);
        return;
      }
      void backdropEl.offsetWidth;
      layerEl.setAttribute('data-apogee-dialog-phase', 'exiting');

      const ac = new AbortController();
      ghost.ac = ac;
      backdropEl.addEventListener(
        'transitionend',
        (ev: Event) => {
          if (ghost.disposed) return;
          const prop = (ev as TransitionEvent).propertyName;
          if (ev.target === backdropEl && (!prop || prop === 'opacity')) {
            disposeGhost(ghost);
          }
        },
        { passive: true, signal: ac.signal }
      );
      ghost.timerId = setTimeout(() => {
        disposeGhost(ghost);
      }, exitMs + 48);
    };

    const view = doc.defaultView ?? window;
    const raf = view.requestAnimationFrame ?? requestAnimationFrame;
    if (typeof raf === 'function') {
      ghost.rafId = raf.call(view, () => {
        ghost.rafId = null;
        beginExit();
      });
    } else {
      beginExit();
    }

    return true;
  };

  const spawnExitGhost = (entry: ManagedPlane2Surface, effectiveTier: MotionTier): boolean => {
    if (
      signal.aborted ||
      !rt.stageEnabled() ||
      effectiveTier === 'off' ||
      entry.role !== 'dialog' ||
      entry.mountMode !== 'leaf-plate' ||
      entry.hostEl.isConnected ||
      entry.dialogPhase === 'exiting' ||
      !entry.dialogEnteredOnce ||
      !doc.body
    ) {
      return false;
    }

    const meta = dialogMeta.get(entry.hostEl);
    if (!meta || meta.rect.width < 8 || meta.rect.height < 8) {
      return false;
    }

    // Never stack overlapping exit ghosts across rapid close/reopen bursts.
    clearAll();

    let clone: HTMLElement;
    try {
      clone = entry.hostEl.cloneNode(true) as HTMLElement;
    } catch {
      return false;
    }

    const scrollMap = scrollSnapshots.get(entry.hostEl);
    const scrollRestores: Array<{ el: HTMLElement; top: number; left: number }> = [];
    const lightCanvasesToRemove: Element[] = [];
    let clonedPlate: HTMLElement | null = null;

    const observedAttrs = rt.ctx.host.getObservedHostAttributes();
    const hostStripAttrs = observedAttrs.dialogCloneStrip ?? observedAttrs.portal;

    // Single parallel walk over original detached tree & clone: preserve live scroll/form state
    // and sanitize IDs, radio names, ARIA/focus attrs, host portal attrs, and point-light canvases
    // across BOTH root and every descendant.
    const stack: Array<[Element, Element]> = [[entry.hostEl, clone]];
    while (stack.length > 0) {
      const pair = stack.pop()!;
      const [origEl, cloneEl] = pair;

      if (cloneEl.getAttribute('data-apogee-glass-light') === '1') {
        lightCanvasesToRemove.push(cloneEl);
        continue;
      }

      if (
        cloneEl instanceof HTMLElement &&
        cloneEl.parentElement === clone &&
        cloneEl.getAttribute('data-apogee-glass-plate') === '1'
      ) {
        clonedPlate = cloneEl;
      }

      if (cloneEl.namespaceURI !== SVG_NS && cloneEl.hasAttribute('id')) {
        cloneEl.removeAttribute('id');
      }

      cloneEl.removeAttribute('role');
      cloneEl.removeAttribute('aria-modal');
      cloneEl.removeAttribute('aria-labelledby');
      cloneEl.removeAttribute('aria-describedby');
      cloneEl.removeAttribute('tabindex');
      for (const hostAttr of hostStripAttrs) {
        if (hostAttr !== 'style') {
          cloneEl.removeAttribute(hostAttr);
        }
      }

      if (origEl instanceof HTMLElement && cloneEl instanceof HTMLElement) {
        const savedScroll = scrollMap?.get(origEl);
        if (savedScroll && (savedScroll.top !== 0 || savedScroll.left !== 0)) {
          scrollRestores.push({ el: cloneEl, top: savedScroll.top, left: savedScroll.left });
        }
        if (origEl.tagName === 'INPUT' && cloneEl.tagName === 'INPUT') {
          const origIn = origEl as HTMLInputElement;
          const cloneIn = cloneEl as HTMLInputElement;
          cloneIn.value = origIn.value;
          cloneIn.checked = origIn.checked;
          if (cloneIn.type === 'radio') {
            cloneIn.removeAttribute('name');
          }
        } else if (origEl.tagName === 'TEXTAREA' && cloneEl.tagName === 'TEXTAREA') {
          (cloneEl as HTMLTextAreaElement).value = (origEl as HTMLTextAreaElement).value;
        } else if (origEl.tagName === 'SELECT' && cloneEl.tagName === 'SELECT') {
          (cloneEl as HTMLSelectElement).selectedIndex = (origEl as HTMLSelectElement).selectedIndex;
        }
      }

      const origChildren = origEl.children;
      const cloneChildren = cloneEl.children;
      const count = Math.min(origChildren.length, cloneChildren.length);
      for (let i = count - 1; i >= 0; i -= 1) {
        stack.push([origChildren[i], cloneChildren[i]]);
      }
    }

    for (const lightCanvas of lightCanvasesToRemove) {
      lightCanvas.remove();
    }

    clone.removeAttribute('data-apogee-dialog-phase');
    clone.setAttribute('data-apogee-owned', '1');
    clone.setAttribute('data-apogee-dialog-exit-ghost', '1');
    clone.setAttribute('aria-hidden', 'true');

    clone.style.position = 'fixed';
    clone.style.top = `${meta.rect.top}px`;
    clone.style.left = `${meta.rect.left}px`;
    clone.style.width = `${meta.rect.width}px`;
    clone.style.height = `${meta.rect.height}px`;
    clone.style.margin = '0';
    clone.style.pointerEvents = 'none';

    const layerEl = doc.createElement('div');
    layerEl.setAttribute('data-apogee-owned', '1');
    layerEl.setAttribute('data-apogee-dialog-exit-layer', '1');
    layerEl.setAttribute('aria-hidden', 'true');
    layerEl.style.position = 'fixed';
    layerEl.style.inset = '0';
    layerEl.style.pointerEvents = 'none';
    layerEl.style.isolation = 'auto';

    const dialogZ = Number.parseInt(meta.zIndex, 10);
    const backdropZ =
      meta.backdrop?.zIndex !== null && meta.backdrop?.zIndex !== undefined
        ? Number.parseInt(meta.backdrop.zIndex, 10)
        : NaN;
    layerEl.style.zIndex =
      Number.isFinite(backdropZ) && (!Number.isFinite(dialogZ) || backdropZ > dialogZ)
        ? String(backdropZ)
        : meta.zIndex;

    let backdropEl: HTMLDivElement | null = null;
    const hostBackdropStillConnected = Boolean(meta.backdropEl && meta.backdropEl.isConnected);
    if (meta.backdrop && !hostBackdropStillConnected) {
      backdropEl = buildOwnedExitBackdrop(doc, meta.backdrop);
      layerEl.appendChild(backdropEl);
    }

    layerEl.appendChild(clone);
    doc.body.appendChild(layerEl);

    // Restore exact scrolled positions synchronously before first paint.
    for (const item of scrollRestores) {
      item.el.scrollTop = item.top;
      item.el.scrollLeft = item.left;
    }

    // Re-bind cloned leaf plate to hot cached Soft Glass filter BEFORE original handle disposes.
    let ghostHandle: SurfaceHandle | null = null;
    const activeEngine = rt.softGlassEngine;
    if (clonedPlate && activeEngine && !activeEngine.isDisposed()) {
      clonedPlate.removeAttribute('data-apogee-glass-attached');
      clonedPlate.style.backdropFilter = '';
      clonedPlate.setAttribute('data-apogee-glass-attached', '1');
      try {
        ghostHandle = activeEngine.attachSurface(clonedPlate, {
          shape: { kind: 'rect' },
          params: {
            cornerRadius: entry.radiusPx,
            squircleExponent: AGY_NATIVE_CIRCULAR_SQUIRCLE,
          },
          viewportCulling: false,
          pointLight: false,
          sizeQuantization: 4,
          allowParametric: true,
          label: 'dialog-exit',
        });
        ghostHandle.updateGeometry({
          width: meta.rect.width,
          height: meta.rect.height,
        });
      } catch {
        ghostHandle = null;
      }
    }

    const ghost: ActiveDialogExitGhost = {
      layerEl,
      ghostEl: clone,
      backdropEl,
      handle: ghostHandle,
      rafId: null,
      timerId: null,
      ac: null,
      disposed: false,
    };
    activeGhosts.add(ghost);

    const exitMs =
      effectiveTier === 'reduced' ? REDUCED_FADE_MS : CUBIC_PRESETS.exitPanel.durationMs;

    const beginExit = () => {
      if (ghost.disposed || signal.aborted || !rt.stageEnabled()) {
        disposeGhost(ghost);
        return;
      }
      // Force steady Frame-0 pose commit before applying `exiting` target styles.
      void clone.offsetWidth;
      layerEl.setAttribute('data-apogee-dialog-phase', 'exiting');
      clone.setAttribute('data-apogee-dialog-phase', 'exiting');

      const ac = new AbortController();
      ghost.ac = ac;
      clone.addEventListener(
        'transitionend',
        (ev: Event) => {
          if (ghost.disposed) return;
          const prop = (ev as TransitionEvent).propertyName;
          const isHostTransform = ev.target === clone && (!prop || prop === 'transform');
          const isHostVisibility = ev.target === clone && (!prop || prop === 'visibility');
          const isDirectChildOpacity =
            ev.target instanceof Element &&
            ev.target.parentElement === clone &&
            (!prop || prop === 'opacity');
          if (
            effectiveTier === 'reduced'
              ? isHostVisibility || isDirectChildOpacity
              : isHostTransform
          ) {
            disposeGhost(ghost);
          }
        },
        { passive: true, signal: ac.signal }
      );
      ghost.timerId = setTimeout(() => {
        disposeGhost(ghost);
      }, exitMs + 48);
    };

    const view = doc.defaultView ?? window;
    const raf = view.requestAnimationFrame ?? requestAnimationFrame;
    if (typeof raf === 'function') {
      ghost.rafId = raf.call(view, () => {
        ghost.rafId = null;
        beginExit();
      });
    } else {
      beginExit();
    }

    return true;
  };

  return {
    trackDialog,
    refreshDialogSnapshot,
    untrackDialog,
    spawnExitGhost,
    spawnBackdropExitOnly,
    clearAll,
  };
}
