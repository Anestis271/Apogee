import type { MotionTier } from '@apogee/protocol';
import {
  SPRING_PRESETS,
  compileSpringLinear,
  evaluateCriticallyDamped,
  type SpringPresetName,
} from './spring';

/**
 * Shared-Element Gliding Indicator & Compositor FLIP Primitives.
 *
 * - `createGlidingIndicator`: Drives an `aria-hidden` active highlight pill/underline across
 *   sibling buttons/tabs using layout offsets (`offsetLeft` / `offsetWidth`, immune to ancestor
 *   `scale()` transforms) and velocity-preserving zero-overshoot `linear()` WAAPI curves.
 * - `captureFlipSnapshot` / `animateFlip` / `animateListReorder`: Pure compositor `translate3d`
 *   FLIP for shared layouts and gap-closing list changes.
 */

export interface GlidingIndicatorOptions {
  /** Positioned container holding the indicator and item elements. */
  container: HTMLElement;
  /** The `aria-hidden` pill or underline indicator element. */
  indicator: HTMLElement;
  /** Layout axis: `'horizontal'` (tabs / segmented pills) or `'vertical'` (sidebar rail items). */
  axis?: 'horizontal' | 'vertical';
  /** Spring preset (default `'snappy'`). */
  preset?: SpringPresetName;
  /** Current effective motion tier (default `'precision'`). */
  motionTier?: MotionTier;
  /** Inset padding in px between item edge and pill edge (default `0`). */
  insetPx?: number;
}

export interface GlidingIndicatorHandle {
  /** Updates the active target item (`instant = true` snaps without animating). */
  moveTo(target: HTMLElement | null, instant?: boolean): void;
  setMotionTier(tier: MotionTier): void;
  /** Re-measures current active item immediately (e.g. after resize or font swap). */
  refresh(): void;
  dispose(): void;
}

interface IndicatorBox {
  pos: number;
  size: number;
}

function measureRelativeBox(
  container: HTMLElement,
  target: HTMLElement,
  axis: 'horizontal' | 'vertical',
  insetPx: number
): IndicatorBox | null {
  if (!container.isConnected || !target.isConnected) return null;

  // Prefer layout offsets (`offsetLeft`/`offsetWidth`) because they are unaffected by parent
  // CSS `transform: scale(...)` animations (e.g. while Console `.ap-rail` enters).
  let pos = 0;
  let size = 0;
  if (target.offsetParent === container) {
    pos = axis === 'horizontal' ? target.offsetLeft : target.offsetTop;
    size = axis === 'horizontal' ? target.offsetWidth : target.offsetHeight;
  } else {
    const cRect = container.getBoundingClientRect();
    const tRect = target.getBoundingClientRect();
    if (cRect.width > 0 && tRect.width > 0) {
      pos = axis === 'horizontal' ? tRect.left - cRect.left : tRect.top - cRect.top;
      size = axis === 'horizontal' ? tRect.width : tRect.height;
    } else {
      pos = axis === 'horizontal' ? target.offsetLeft : target.offsetTop;
      size = axis === 'horizontal' ? target.offsetWidth : target.offsetHeight;
    }
  }

  if (!Number.isFinite(pos) || !Number.isFinite(size) || size <= 0) {
    return null;
  }
  const adjPos = pos + insetPx;
  const adjSize = Math.max(0, size - insetPx * 2);
  return { pos: adjPos, size: adjSize };
}

export function createGlidingIndicator(options: GlidingIndicatorOptions): GlidingIndicatorHandle {
  const { container, indicator } = options;
  const axis = options.axis ?? 'horizontal';
  const preset = SPRING_PRESETS[options.preset ?? 'snappy'];
  const insetPx = typeof options.insetPx === 'number' && Number.isFinite(options.insetPx) ? options.insetPx : 0;

  let motionTier: MotionTier = options.motionTier ?? 'precision';
  let currentTarget: HTMLElement | null = null;
  let seeded = false;
  let disposed = false;

  let activeAnim: Animation | null = null;
  let animStartTs = 0;
  let animDurationMs = preset.durationMs;
  let animFromPos = 0;
  let animToPos = 0;
  let animFromSize = 0;
  let animToSize = 0;
  let animInitVelNorm = 0;

  let lastBox: IndicatorBox = { pos: 0, size: 0 };
  let ro: ResizeObserver | null = null;

  const nowMs = (): number => {
    const win = container.ownerDocument?.defaultView ?? globalThis;
    return win.performance && typeof win.performance.now === 'function'
      ? win.performance.now()
      : Date.now();
  };

  const applyStaticBox = (box: IndicatorBox): void => {
    if (axis === 'horizontal') {
      indicator.style.transform = `translate3d(${box.pos}px, 0, 0)`;
      indicator.style.width = `${box.size}px`;
    } else {
      indicator.style.transform = `translate3d(0, ${box.pos}px, 0)`;
      indicator.style.height = `${box.size}px`;
    }
    indicator.style.opacity = box.size > 0 ? '1' : '0';
    lastBox = box;
  };

  const cancelAnim = (): void => {
    if (!activeAnim) return;
    activeAnim.onfinish = null;
    activeAnim.oncancel = null;
    try {
      activeAnim.cancel();
    } catch {
      // Ignore already-cancelled animations.
    }
    activeAnim = null;
  };

  const sampleCurrentState = (): { pos: number; size: number; velPos: number } => {
    if (!activeAnim) {
      return { pos: lastBox.pos, size: lastBox.size, velPos: 0 };
    }
    const elapsedSec = Math.max(0, (nowMs() - animStartTs) / 1000);
    const durSec = Math.max(0.04, animDurationMs / 1000);
    if (elapsedSec >= durSec) {
      return { pos: animToPos, size: animToSize, velPos: 0 };
    }
    const st = evaluateCriticallyDamped(elapsedSec, -1, animInitVelNorm, preset.perceptualMs);
    const progress = Math.min(1, Math.max(-0.04, 1 + st.error));
    const deltaPos = animToPos - animFromPos;
    const deltaSize = animToSize - animFromSize;
    return {
      pos: animFromPos + deltaPos * progress,
      size: Math.max(0, animFromSize + deltaSize * progress),
      velPos: deltaPos * st.velocity,
    };
  };

  const moveTo = (target: HTMLElement | null, instant = false): void => {
    if (disposed) return;
    currentTarget = target;
    if (!target) {
      cancelAnim();
      seeded = false;
      indicator.style.opacity = '0';
      return;
    }

    const nextBox = measureRelativeBox(container, target, axis, insetPx);
    if (!nextBox) {
      return;
    }

    const shouldSnap =
      instant ||
      !seeded ||
      motionTier !== 'precision' ||
      typeof indicator.animate !== 'function' ||
      (Math.abs(nextBox.pos - lastBox.pos) < 0.5 && Math.abs(nextBox.size - lastBox.size) < 0.5);

    if (shouldSnap) {
      cancelAnim();
      applyStaticBox(nextBox);
      seeded = true;
      return;
    }

    const cur = sampleCurrentState();
    cancelAnim();

    const deltaPos = nextBox.pos - cur.pos;
    const initialVelocityNorm =
      Math.abs(deltaPos) >= 1 && Math.abs(cur.velPos) > 1
        ? cur.velPos / deltaPos
        : 0;

    const compiled =
      Math.abs(initialVelocityNorm) > 0.05
        ? compileSpringLinear({
            perceptualMs: preset.perceptualMs,
            initialVelocityNorm,
            maxReversalDip: 0.03,
          })
        : preset;

    const fromFrame: Keyframe =
      axis === 'horizontal'
        ? { transform: `translate3d(${cur.pos}px, 0, 0)`, width: `${cur.size}px` }
        : { transform: `translate3d(0, ${cur.pos}px, 0)`, height: `${cur.size}px` };
    const toFrame: Keyframe =
      axis === 'horizontal'
        ? { transform: `translate3d(${nextBox.pos}px, 0, 0)`, width: `${nextBox.size}px` }
        : { transform: `translate3d(0, ${nextBox.pos}px, 0)`, height: `${nextBox.size}px` };

    // Commit final destination styles underneath WAAPI so completion leaves zero visual jump.
    applyStaticBox(nextBox);

    try {
      const anim = indicator.animate([fromFrame, toFrame], {
        duration: compiled.durationMs,
        easing: compiled.easing,
      });
      anim.finished?.catch(() => {});
      activeAnim = anim;
      animStartTs = nowMs();
      animDurationMs = compiled.durationMs;
      animFromPos = cur.pos;
      animToPos = nextBox.pos;
      animFromSize = cur.size;
      animToSize = nextBox.size;
      animInitVelNorm = initialVelocityNorm;
      anim.onfinish = () => {
        if (activeAnim === anim) {
          activeAnim = null;
        }
      };
      anim.oncancel = () => {
        if (activeAnim === anim) {
          activeAnim = null;
        }
      };
    } catch {
      applyStaticBox(nextBox);
    }
  };

  const refresh = (): void => {
    if (disposed || !currentTarget) return;
    moveTo(currentTarget, true);
  };

  const setMotionTier = (tier: MotionTier): void => {
    if (disposed) return;
    motionTier = tier;
    if (tier !== 'precision' && activeAnim) {
      cancelAnim();
      if (currentTarget) {
        moveTo(currentTarget, true);
      }
    }
  };

  const RO = container.ownerDocument?.defaultView?.ResizeObserver ?? globalThis.ResizeObserver;
  if (typeof RO === 'function') {
    ro = new RO(() => {
      if (!disposed && currentTarget && !activeAnim) {
        moveTo(currentTarget, true);
      }
    });
    ro.observe(container);
  }

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    cancelAnim();
    ro?.disconnect();
    ro = null;
    currentTarget = null;
  };

  return {
    moveTo,
    setMotionTier,
    refresh,
    dispose,
  };
}

export interface FlipRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export type FlipSnapshot = Map<HTMLElement, FlipRect>;

/**
 * Captures viewport rects of `elements` before a DOM/layout mutation for compositor FLIP playback.
 */
export function captureFlipSnapshot(elements: Iterable<HTMLElement>): FlipSnapshot {
  const map: FlipSnapshot = new Map();
  for (const el of elements) {
    if (!el.isConnected) continue;
    const r = el.getBoundingClientRect();
    if (Number.isFinite(r.left) && Number.isFinite(r.top) && r.width > 0 && r.height > 0) {
      map.set(el, { left: r.left, top: r.top, width: r.width, height: r.height });
    }
  }
  return map;
}

export interface FlipAnimateOptions {
  preset?: SpringPresetName;
  motionTier?: MotionTier;
  /** Minimum movement in px to trigger a FLIP animation (default `1`). */
  minDeltaPx?: number;
}

/**
 * Animates each element in `snapshot` from its captured position to its new layout position
 * using compositor-only `translate3d` on a critically-damped zero-overshoot `linear()` spring.
 */
export function animateFlip(
  snapshot: FlipSnapshot,
  options: FlipAnimateOptions = {}
): Animation[] {
  const tier = options.motionTier ?? 'precision';
  if (tier !== 'precision') {
    return [];
  }
  const preset = SPRING_PRESETS[options.preset ?? 'morph'];
  const minDelta =
    typeof options.minDeltaPx === 'number' && Number.isFinite(options.minDeltaPx)
      ? Math.max(0.5, options.minDeltaPx)
      : 1;

  const animations: Animation[] = [];
  for (const [el, prev] of snapshot) {
    if (!el.isConnected || typeof el.animate !== 'function') continue;
    const next = el.getBoundingClientRect();
    const dx = prev.left - next.left;
    const dy = prev.top - next.top;
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) continue;
    if (Math.abs(dx) < minDelta && Math.abs(dy) < minDelta) continue;
    try {
      const anim = el.animate(
        [{ transform: `translate3d(${dx}px, ${dy}px, 0)` }, { transform: 'translate3d(0, 0, 0)' }],
        {
          duration: preset.durationMs,
          easing: preset.easing,
        }
      );
      anim.finished?.catch(() => {});
      animations.push(anim);
    } catch {
      // Ignore WAAPI errors on detached elements.
    }
  }
  return animations;
}

/**
 * Convenience helper for gap-closing list reorder / insert / removal FLIP animations.
 */
export function animateListReorder(
  items: Iterable<HTMLElement>,
  mutateDom: () => void,
  options: FlipAnimateOptions = {}
): Animation[] {
  const before = captureFlipSnapshot(items);
  mutateDom();
  return animateFlip(before, options);
}
