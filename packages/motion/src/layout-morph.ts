import type { MotionTier } from '@apogee/protocol';
import {
  REDUCED_FADE_MS,
  SPRING_PRESETS,
  compileSpringLinear,
  evaluateCriticallyDamped,
  type SpringPresetName,
} from './spring';

/**
 * Shared-Element Gliding Indicator & Compositor FLIP Primitives.
 *
 * - `createGlidingIndicator`: Drives an `aria-hidden` active highlight pill/underline (or a
 *   zero-DOM-injection `::before` / `::after` pseudo-element) across sibling buttons/tabs using
 *   layout offsets (`offsetLeft` / `offsetTop` / `offsetWidth` / `offsetHeight`, immune to ancestor
 *   `scale()` transforms) and velocity-preserving zero-overshoot `linear()` WAAPI curves.
 * - `captureFlipSnapshot` / `animateFlip` / `animateListReorder`: Pure compositor `translate3d`
 *   FLIP for shared layouts and gap-closing list changes.
 */

export type GlidingIndicatorPseudoElement = '::before' | '::after';

export interface GlidingIndicatorBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly radius: string | null;
}

export interface GlidingIndicatorOptions {
  /** Positioned container holding the indicator and item elements. */
  container: HTMLElement;
  /**
   * The `aria-hidden` pill or underline indicator element.
   * Omit when using `pseudoElement` (`'::before'` / `'::after'`) zero-DOM-injection mode.
   */
  indicator?: HTMLElement;
  /**
   * Optional zero-DOM-injection pseudo-element target (`'::before'` or `'::after'`).
   * Commits resting 2D geometry to `--ap-glide-{x,y,w,h,r,op}` CSS custom properties on
   * `container` and runs WAAPI on `container.animate(..., { pseudoElement })`.
   */
  pseudoElement?: GlidingIndicatorPseudoElement;
  /** Layout axis: `'horizontal'` (tabs / segmented pills) or `'vertical'` (sidebar rail items). */
  axis?: 'horizontal' | 'vertical';
  /** Spring preset (default `'snappy'`). */
  preset?: SpringPresetName;
  /** Current effective motion tier (default `'precision'`). */
  motionTier?: MotionTier;
  /** Inset padding in px between item edge and pill edge (default `0`). */
  insetPx?: number;
  /**
   * When true (default in `pseudoElement` mode), samples `target`'s computed `borderRadius`
   * into `--ap-glide-r`.
   */
  matchTargetRadius?: boolean;
  /** Optional callback invoked whenever a valid positive box is committed. */
  onBoxCommit?: (box: GlidingIndicatorBox) => void;
}

export interface GlidingIndicatorHandle {
  /** Updates the active target item (`instant = true` snaps without animating). */
  moveTo(target: HTMLElement | null, instant?: boolean): void;
  setMotionTier(tier: MotionTier): void;
  /** Re-measures current active item immediately (e.g. after resize or font swap). */
  refresh(): void;
  dispose(): void;
}

const GLIDE_CSS_VARS = [
  '--ap-glide-x',
  '--ap-glide-y',
  '--ap-glide-w',
  '--ap-glide-h',
  '--ap-glide-r',
  '--ap-glide-op',
] as const;

function formatPxNum(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return `${Object.is(rounded, -0) ? 0 : rounded}px`;
}

function readTargetBorderRadius(target: HTMLElement): string | null {
  const win = target.ownerDocument?.defaultView ?? globalThis;
  if (typeof win.getComputedStyle !== 'function') return null;
  try {
    const raw = win.getComputedStyle(target).borderRadius?.trim() ?? '';
    return raw.length > 0 ? raw : null;
  } catch {
    return null;
  }
}

function resolveContainerRectScale(
  container: HTMLElement,
  cRect: DOMRect
): { scaleX: number; scaleY: number } {
  const ow = container.offsetWidth;
  const oh = container.offsetHeight;
  const hasX =
    ow > 0 && cRect.width > 0 && Number.isFinite(cRect.width) && Math.abs(cRect.width - ow) > 0.6;
  const hasY =
    oh > 0 && cRect.height > 0 && Number.isFinite(cRect.height) && Math.abs(cRect.height - oh) > 0.6;
  let scaleX = hasX ? cRect.width / ow : 1;
  let scaleY = hasY ? cRect.height / oh : 1;
  if (
    hasX &&
    !hasY &&
    oh > 0 &&
    cRect.height > 0 &&
    Number.isFinite(cRect.height) &&
    Math.abs(cRect.height - oh * scaleX) <= 0.6
  ) {
    scaleY = scaleX;
  } else if (
    hasY &&
    !hasX &&
    ow > 0 &&
    cRect.width > 0 &&
    Number.isFinite(cRect.width) &&
    Math.abs(cRect.width - ow * scaleY) <= 0.6
  ) {
    scaleX = scaleY;
  }
  return {
    scaleX: Number.isFinite(scaleX) && scaleX > 0 ? scaleX : 1,
    scaleY: Number.isFinite(scaleY) && scaleY > 0 ? scaleY : 1,
  };
}

function measureRelativeBox(
  container: HTMLElement,
  target: HTMLElement,
  axis: 'horizontal' | 'vertical',
  insetPx: number,
  require2D: boolean,
  sampleRadius: boolean
): GlidingIndicatorBox | null {
  if (!container.isConnected || !target.isConnected) return null;

  // Prefer layout offsets (`offsetLeft`/`offsetTop`/`offsetWidth`/`offsetHeight`) because they
  // are unaffected by parent CSS `transform: scale(...)` animations (e.g. Console `.ap-rail`
  // or Settings modal entrance). Fall back to `getBoundingClientRect()` (adjusting for
  // `container.clientLeft/clientTop` border inset) when `offsetParent !== container` or offsets
  // are unmeasured.
  let x = 0;
  let y = 0;
  let width = 0;
  let height = 0;

  const useOffsets =
    target.offsetParent === container &&
    (require2D
      ? target.offsetWidth > 0 && target.offsetHeight > 0
      : (axis === 'horizontal' ? target.offsetWidth : target.offsetHeight) > 0);

  if (useOffsets) {
    x = target.offsetLeft;
    y = target.offsetTop;
    width = target.offsetWidth;
    height = target.offsetHeight;

    // Refine integer-rounded `offsetLeft`/`offsetWidth` with scale-compensated sub-pixel
    // `getBoundingClientRect()` precision when both agree within 1px (eliminates ±1px
    // cumulative rounding drift on fractional grid columns while staying immune to ancestor
    // CSS `transform: scale(...)` animations and offset-only unit test mocks).
    const cRect = container.getBoundingClientRect();
    const tRect = target.getBoundingClientRect();
    const { scaleX, scaleY } = resolveContainerRectScale(container, cRect);
    if (
      cRect.width > 0 &&
      container.offsetWidth > 0 &&
      tRect.width > 0 &&
      Number.isFinite(cRect.width) &&
      Number.isFinite(tRect.width)
    ) {
      const borderLeft = Number.isFinite(container.clientLeft) ? container.clientLeft : 0;
      const rx = (tRect.left - cRect.left) / scaleX - borderLeft;
      const rw = tRect.width / scaleX;
      if (Math.abs(rx - x) <= 1.0 && Math.abs(rw - width) <= 1.0) {
        x = Math.round(rx * 100) / 100;
        width = Math.round(rw * 100) / 100;
      }
    }
    if (
      cRect.height > 0 &&
      container.offsetHeight > 0 &&
      tRect.height > 0 &&
      Number.isFinite(cRect.height) &&
      Number.isFinite(tRect.height)
    ) {
      const borderTop = Number.isFinite(container.clientTop) ? container.clientTop : 0;
      const ry = (tRect.top - cRect.top) / scaleY - borderTop;
      const rh = tRect.height / scaleY;
      if (Math.abs(ry - y) <= 1.0 && Math.abs(rh - height) <= 1.0) {
        y = Math.round(ry * 100) / 100;
        height = Math.round(rh * 100) / 100;
      }
    }
  } else {
    const cRect = container.getBoundingClientRect();
    const tRect = target.getBoundingClientRect();
    const rectValid = require2D
      ? cRect.width > 0 && cRect.height > 0 && tRect.width > 0 && tRect.height > 0
      : cRect.width > 0 && (axis === 'horizontal' ? tRect.width > 0 : tRect.height > 0);
    if (rectValid) {
      const { scaleX, scaleY } = resolveContainerRectScale(container, cRect);
      const borderLeft = Number.isFinite(container.clientLeft) ? container.clientLeft : 0;
      const borderTop = Number.isFinite(container.clientTop) ? container.clientTop : 0;
      x = Math.round(((tRect.left - cRect.left) / scaleX - borderLeft) * 100) / 100;
      y = Math.round(((tRect.top - cRect.top) / scaleY - borderTop) * 100) / 100;
      width = Math.round((tRect.width / scaleX) * 100) / 100;
      height = Math.round((tRect.height / scaleY) * 100) / 100;
    } else {
      x = target.offsetLeft;
      y = target.offsetTop;
      width = target.offsetWidth;
      height = target.offsetHeight;
    }
  }

  const primarySize = axis === 'horizontal' ? width : height;
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    primarySize <= 0 ||
    (require2D && (width <= 0 || height <= 0))
  ) {
    return null;
  }

  const adjX = x + insetPx;
  const adjY = y + insetPx;
  const adjW = Math.max(0, width - insetPx * 2);
  const adjH = Math.max(0, height - insetPx * 2);
  const radius = sampleRadius ? readTargetBorderRadius(target) : null;
  return { x: adjX, y: adjY, width: adjW, height: adjH, radius };
}

export function createGlidingIndicator(options: GlidingIndicatorOptions): GlidingIndicatorHandle {
  const { container, indicator, pseudoElement } = options;
  const usePseudo = !indicator && Boolean(pseudoElement);
  const axis = options.axis ?? 'horizontal';
  const preset = SPRING_PRESETS[options.preset ?? 'snappy'];
  const insetPx =
    typeof options.insetPx === 'number' && Number.isFinite(options.insetPx) ? options.insetPx : 0;
  const matchTargetRadius = options.matchTargetRadius ?? usePseudo;

  let motionTier: MotionTier = options.motionTier ?? 'precision';
  let currentTarget: HTMLElement | null = null;
  let seeded = false;
  let disposed = false;

  let activeAnim: Animation | null = null;
  let activeAnimIsSpatial = false;
  let animStartTs = 0;
  let animDurationMs = preset.durationMs;
  let animFromBox: GlidingIndicatorBox = { x: 0, y: 0, width: 0, height: 0, radius: null };
  let animToBox: GlidingIndicatorBox = { x: 0, y: 0, width: 0, height: 0, radius: null };
  let animInitVelNorm = 0;

  let lastBox: GlidingIndicatorBox = { x: 0, y: 0, width: 0, height: 0, radius: null };
  let ro: ResizeObserver | null = null;

  const nowMs = (): number => {
    const win = container.ownerDocument?.defaultView ?? globalThis;
    return win.performance && typeof win.performance.now === 'function'
      ? win.performance.now()
      : Date.now();
  };

  const setOpacityHidden = (): void => {
    if (indicator) {
      indicator.style.opacity = '0';
    } else if (usePseudo) {
      container.style.setProperty('--ap-glide-op', '0');
    }
  };

  const applyStaticBox = (box: GlidingIndicatorBox): void => {
    if (indicator) {
      if (axis === 'horizontal') {
        indicator.style.transform = `translate3d(${box.x}px, 0, 0)`;
        indicator.style.width = `${box.width}px`;
        indicator.style.opacity = box.width > 0 ? '1' : '0';
      } else {
        indicator.style.transform = `translate3d(0, ${box.y}px, 0)`;
        indicator.style.height = `${box.height}px`;
        indicator.style.opacity = box.height > 0 ? '1' : '0';
      }
    } else if (usePseudo) {
      container.style.setProperty('--ap-glide-x', formatPxNum(box.x));
      container.style.setProperty('--ap-glide-y', formatPxNum(box.y));
      container.style.setProperty('--ap-glide-w', formatPxNum(box.width));
      container.style.setProperty('--ap-glide-h', formatPxNum(box.height));
      if (box.radius) {
        container.style.setProperty('--ap-glide-r', box.radius);
      }
      container.style.setProperty('--ap-glide-op', box.width > 0 && box.height > 0 ? '1' : '0');
    }
    lastBox = box;
    options.onBoxCommit?.(box);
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
    activeAnimIsSpatial = false;
  };

  const sampleCurrentState = (): {
    x: number;
    y: number;
    width: number;
    height: number;
    velX: number;
    velY: number;
  } => {
    if (!activeAnim || !activeAnimIsSpatial) {
      return {
        x: lastBox.x,
        y: lastBox.y,
        width: lastBox.width,
        height: lastBox.height,
        velX: 0,
        velY: 0,
      };
    }
    const elapsedSec = Math.max(0, (nowMs() - animStartTs) / 1000);
    const durSec = Math.max(0.04, animDurationMs / 1000);
    if (elapsedSec >= durSec) {
      return {
        x: animToBox.x,
        y: animToBox.y,
        width: animToBox.width,
        height: animToBox.height,
        velX: 0,
        velY: 0,
      };
    }
    const st = evaluateCriticallyDamped(elapsedSec, -1, animInitVelNorm, preset.perceptualMs);
    const progress = Math.min(1, Math.max(-0.04, 1 + st.error));
    const dx = animToBox.x - animFromBox.x;
    const dy = animToBox.y - animFromBox.y;
    const dw = animToBox.width - animFromBox.width;
    const dh = animToBox.height - animFromBox.height;
    return {
      x: animFromBox.x + dx * progress,
      y: animFromBox.y + dy * progress,
      width: Math.max(0, animFromBox.width + dw * progress),
      height: Math.max(0, animFromBox.height + dh * progress),
      velX: dx * st.velocity,
      velY: dy * st.velocity,
    };
  };

  const moveTo = (target: HTMLElement | null, instant = false): void => {
    if (disposed) return;
    currentTarget = target;
    if (!target) {
      cancelAnim();
      seeded = false;
      setOpacityHidden();
      return;
    }

    const nextBox = measureRelativeBox(
      container,
      target,
      axis,
      insetPx,
      usePseudo,
      matchTargetRadius
    );
    if (!nextBox) {
      return;
    }

    const moved = usePseudo
      ? Math.abs(nextBox.x - lastBox.x) >= 0.5 ||
        Math.abs(nextBox.y - lastBox.y) >= 0.5 ||
        Math.abs(nextBox.width - lastBox.width) >= 0.5 ||
        Math.abs(nextBox.height - lastBox.height) >= 0.5
      : axis === 'horizontal'
        ? Math.abs(nextBox.x - lastBox.x) >= 0.5 || Math.abs(nextBox.width - lastBox.width) >= 0.5
        : Math.abs(nextBox.y - lastBox.y) >= 0.5 || Math.abs(nextBox.height - lastBox.height) >= 0.5;

    const animHost = indicator ?? (usePseudo ? container : null);
    const canAnimate = Boolean(animHost && typeof animHost.animate === 'function');

    // Reduced motion tier in pseudo-element mode: zero spatial travel, restrained 120ms opacity fade.
    if (!instant && seeded && motionTier === 'reduced' && usePseudo && moved && canAnimate) {
      cancelAnim();
      applyStaticBox(nextBox);
      try {
        const anim = animHost!.animate([{ opacity: 0.45 }, { opacity: 1 }], {
          duration: REDUCED_FADE_MS,
          easing: 'cubic-bezier(0.2, 0, 0, 1)',
          pseudoElement,
        });
        anim.finished?.catch(() => {});
        activeAnim = anim;
        activeAnimIsSpatial = false;
        anim.onfinish = () => {
          if (activeAnim === anim) activeAnim = null;
        };
        anim.oncancel = () => {
          if (activeAnim === anim) activeAnim = null;
        };
      } catch {
        // Ignore WAAPI pseudoElement failures on unsupported environments.
      }
      return;
    }

    const shouldSnap = instant || !seeded || motionTier !== 'precision' || !canAnimate || !moved;

    if (shouldSnap) {
      // Idempotent guard: when an active spatial animation is already gliding toward the exact
      // unchanged destination box (`!moved`) in `precision` mode, do not kill it on routine refresh.
      if (!moved && seeded && activeAnim && motionTier === 'precision') {
        return;
      }
      cancelAnim();
      applyStaticBox(nextBox);
      seeded = true;
      return;
    }

    const cur = sampleCurrentState();
    cancelAnim();

    const dx = nextBox.x - cur.x;
    const dy = nextBox.y - cur.y;
    const useXVel = axis === 'horizontal' ? Math.abs(dx) >= 1 || Math.abs(dy) < 1 : Math.abs(dy) < 1;
    const deltaAxis = useXVel ? dx : dy;
    const velAxis = useXVel ? cur.velX : cur.velY;

    const initialVelocityNorm =
      Math.abs(deltaAxis) >= 1 && Math.abs(velAxis) > 1 ? velAxis / deltaAxis : 0;

    const compiled =
      Math.abs(initialVelocityNorm) > 0.05
        ? compileSpringLinear({
            perceptualMs: preset.perceptualMs,
            initialVelocityNorm,
            maxReversalDip: 0.03,
          })
        : preset;

    const prevRadius = lastBox.radius;
    const fromFrame: Keyframe = usePseudo
      ? {
          transform: `translate3d(${formatPxNum(cur.x)}, ${formatPxNum(cur.y)}, 0)`,
          width: formatPxNum(cur.width),
          height: formatPxNum(cur.height),
          ...(prevRadius && nextBox.radius && prevRadius !== nextBox.radius
            ? { borderRadius: prevRadius }
            : {}),
        }
      : axis === 'horizontal'
        ? { transform: `translate3d(${cur.x}px, 0, 0)`, width: `${cur.width}px` }
        : { transform: `translate3d(0, ${cur.y}px, 0)`, height: `${cur.height}px` };

    const toFrame: Keyframe = usePseudo
      ? {
          transform: `translate3d(${formatPxNum(nextBox.x)}, ${formatPxNum(nextBox.y)}, 0)`,
          width: formatPxNum(nextBox.width),
          height: formatPxNum(nextBox.height),
          ...(prevRadius && nextBox.radius && prevRadius !== nextBox.radius
            ? { borderRadius: nextBox.radius }
            : {}),
        }
      : axis === 'horizontal'
        ? { transform: `translate3d(${nextBox.x}px, 0, 0)`, width: `${nextBox.width}px` }
        : { transform: `translate3d(0, ${nextBox.y}px, 0)`, height: `${nextBox.height}px` };

    // Commit final destination styles underneath WAAPI so completion leaves zero visual jump.
    applyStaticBox(nextBox);

    try {
      const animOptions: KeyframeAnimationOptions = usePseudo
        ? {
            duration: compiled.durationMs,
            easing: compiled.easing,
            pseudoElement,
          }
        : {
            duration: compiled.durationMs,
            easing: compiled.easing,
          };
      const anim = animHost!.animate([fromFrame, toFrame], animOptions);
      anim.finished?.catch(() => {});
      activeAnim = anim;
      activeAnimIsSpatial = true;
      animStartTs = nowMs();
      animDurationMs = compiled.durationMs;
      animFromBox = {
        x: cur.x,
        y: cur.y,
        width: cur.width,
        height: cur.height,
        radius: prevRadius,
      };
      animToBox = nextBox;
      animInitVelNorm = initialVelocityNorm;
      anim.onfinish = () => {
        if (activeAnim === anim) {
          activeAnim = null;
          activeAnimIsSpatial = false;
        }
      };
      anim.oncancel = () => {
        if (activeAnim === anim) {
          activeAnim = null;
          activeAnimIsSpatial = false;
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
    if (usePseudo) {
      for (const prop of GLIDE_CSS_VARS) {
        container.style.removeProperty(prop);
      }
    }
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
