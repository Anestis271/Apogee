import type { MotionTier } from '@apogee/protocol';
import {
  SPRING_PRESETS,
  compileSpringLinear,
  evaluateCriticallyDamped,
  sanitizePerceptualMs,
  type CompiledLinearSpring,
} from '@apogee/motion';

/**
 * Reusable, zero-residue SmoothHeight animation primitive for Soft Glass containers
 * (Prompt Composer, collapsible Menus/Popovers, Overview Panel, and future dynamic-height cards).
 *
 * Design invariants:
 * - Powered by `@apogee/motion` critically-damped zero-overshoot springs (`zeta = 1.0`) compiled
 *   to native CSS `linear(...)` WAAPI curves with analytical mid-flight velocity preservation.
 * - Zero `MutationObserver` instances (uses a single shared per-Document `ResizeObserver` +
 *   passive `input`/`click` listeners for mid-flight retargeting).
 * - Measures layout box dimensions (`borderBoxSize` / `offsetWidth` / `offsetHeight`), NEVER
 *   transformed `getBoundingClientRect()`, so popup `scale()` transitions never falsely trigger it.
 * - Width-change bypass: when width changes beyond `maxWidthDeltaPx` (e.g. sidebar sash drag or
 *   window resize), immediately cancels any height animation and tracks 1:1 with 0ms lag.
 * - Zero inline `height` residue at rest (uses Web Animations API `Element.animate()` and leaves
 *   CSS `height: auto` untouched after completion/cancellation).
 * - Honors `motionTier` (`'precision'` animates, `'reduced'` / `'off'` snap immediately) and
 *   `disabled`, cleaning up all attributes, styles, timers, and listeners idempotently on `dispose()`.
 */

export type SmoothHeightClipMode = 'none' | 'overflow-clip' | 'composer-flex';

export interface SmoothHeightOptions {
  /** Animation settling duration in ms (default: `SPRING_PRESETS.morph.durationMs` = 280). */
  durationMs?: number;
  /** Apple perceptual duration in ms for critically-damped spring (default: `SPRING_PRESETS.morph.perceptualMs` = 210). */
  perceptualMs?: number;
  /** Optional custom CSS easing override; defaults to `@apogee/motion` zero-overshoot `linear(...)` spring. */
  easing?: string;
  /** Minimum discrete height delta in CSS px required to animate (default: 4). */
  minDeltaPx?: number;
  /** Maximum width delta in CSS px allowed to still animate height (default: 1.5). */
  maxWidthDeltaPx?: number;
  /**
   * Clipping mode active strictly while animating (`data-apogee-smooth-height="1"`):
   * - `'none'`: inner child already flex-clips (e.g. scrollable Overview body).
   * - `'overflow-clip'`: applies temporary `overflow: clip !important` on the host during the glide
   *   (Backdrop-Root-free in Chromium, ideal for Menus/Popovers & Overview cards).
   * - `'composer-flex'`: defers clipping to CSS flex-shrink rules on the editor child while keeping
   *   the bottom composer footer anchored.
   * Default: `'overflow-clip'`.
   */
  clipMode?: SmoothHeightClipMode;
  /** Effective motion tier (`'reduced'` and `'off'` snap immediately; default: `'precision'`). */
  motionTier?: MotionTier;
  /** Disables smooth transitions immediately when true (e.g. `theme.motion !== 'precision'`). Default: false. */
  disabled?: boolean;
  /**
   * Optional prior border-box height (CSS px) to glide from immediately on mount
   * (supports host views that replace collapsible card subtrees on re-render).
   */
  initialHeightPx?: number;
  /**
   * Optional prior border-box width (CSS px) paired with `initialHeightPx` so width changes
   * (e.g. pane resize) bypass the initial glide cleanly.
   */
  initialWidthPx?: number;
  /**
   * Optional predicate returning `true` while height animations should be suppressed (e.g.
   * while an enclosing popup is in its enter-start or exit-end phase). When provided, callers
   * own host/plugin attribute interpretation (such as `HostAdapter.evaluatePopupPhase`); when
   * omitted, falls back to standard popup transition attribute checks for standalone callers.
   */
  shouldSuppress?: (el: HTMLElement) => boolean;
  /** Optional lifecycle hook invoked when a height animation begins (`true`) or settles (`false`). */
  onAnimationStateChange?: (animating: boolean) => void;
  /** Optional per-frame hook invoked strictly while animating (`0 FPS` at rest) for lockstep GPU syncing. */
  onAnimationFrame?: (currentHeightPx: number) => void;
}

export interface SmoothHeightHandle {
  readonly element: HTMLElement;
  setDisabled(disabled: boolean): void;
  setMotionTier(tier: MotionTier): void;
  /** Re-seeds baseline layout dimensions without animating (e.g. after route switch). */
  reset(): void;
  /** Returns true while a height animation is actively playing. */
  isAnimating(): boolean;
  /** Cancels any active animation and removes all listeners, timers, attributes, and styles. */
  dispose(): void;
}

const DEFAULT_SPRING = SPRING_PRESETS.morph;
const DEFAULT_DURATION_MS = DEFAULT_SPRING.durationMs;
const DEFAULT_PERCEPTUAL_MS = DEFAULT_SPRING.perceptualMs;
const DEFAULT_MIN_DELTA_PX = 4;
const DEFAULT_MAX_WIDTH_DELTA_PX = 1.5;
const MAX_CHAIN_RETARGETS = 2;
const REVERSAL_DIP_CAP = 0.025;

interface SharedResizeHub {
  ctor: typeof ResizeObserver;
  observer: ResizeObserver;
  /** Priority-0 callbacks (SmoothHeight WAAPI interceptors) always run before Priority-1 glass updates. */
  preCallbacks: Map<HTMLElement, (entry: ResizeObserverEntry) => void>;
  /** Priority-1 callbacks (SvgGlassFilterEngine / GPU glass hosts) run strictly after SmoothHeight in the same batch. */
  postCallbacks: Map<HTMLElement, Set<(entry: ResizeObserverEntry) => void>>;
  /** Optional batch lifecycle hooks bracketing Priority-1 dispatches (e.g. PointLight beginBatch/endBatch). */
  postBatchHooks: Set<{ begin: () => void; end: () => void }>;
}

const sharedResizeHubsByDoc = new WeakMap<Document, SharedResizeHub>();

interface SmoothHeightFrame0Override {
  startH: number;
  targetH: number;
}

const frame0OverrideByHost = new WeakMap<HTMLElement, SmoothHeightFrame0Override>();

function getOrCreateSharedResizeHub(doc: Document): SharedResizeHub | null {
  const RO = doc.defaultView?.ResizeObserver ?? globalThis.ResizeObserver;
  if (typeof RO !== 'function') {
    return null;
  }
  const existing = sharedResizeHubsByDoc.get(doc);
  if (existing && existing.ctor === RO) {
    return existing;
  }
  if (existing && existing.preCallbacks.size === 0 && existing.postCallbacks.size === 0) {
    existing.observer.disconnect();
    sharedResizeHubsByDoc.delete(doc);
  }
  const preCallbacks = new Map<HTMLElement, (entry: ResizeObserverEntry) => void>();
  const postCallbacks = new Map<HTMLElement, Set<(entry: ResizeObserverEntry) => void>>();
  const postBatchHooks = new Set<{ begin: () => void; end: () => void }>();
  const observer = new RO((entries) => {
    // Pass A: SmoothHeight interceptors run first so WAAPI Frame-0 snap happens before glass updates.
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i];
      const pre = preCallbacks.get(entry.target as HTMLElement);
      if (pre) {
        pre(entry);
      }
    }
    // Pass B: Priority-1 surface updates run second inside batched lifecycle brackets.
    if (postCallbacks.size === 0) {
      return;
    }
    const hooks = postBatchHooks.size > 0 ? Array.from(postBatchHooks) : null;
    if (hooks) {
      for (let h = 0; h < hooks.length; h += 1) {
        hooks[h].begin();
      }
    }
    try {
      for (let i = 0; i < entries.length; i += 1) {
        const entry = entries[i];
        const postSet = postCallbacks.get(entry.target as HTMLElement);
        if (postSet && postSet.size > 0) {
          const snapshot = Array.from(postSet);
          for (let j = 0; j < snapshot.length; j += 1) {
            if (postSet.has(snapshot[j])) {
              snapshot[j](entry);
            }
          }
        }
      }
    } finally {
      if (hooks) {
        for (let h = 0; h < hooks.length; h += 1) {
          hooks[h].end();
        }
      }
    }
  });
  const hub: SharedResizeHub = {
    ctor: RO,
    observer,
    preCallbacks,
    postCallbacks,
    postBatchHooks,
  };
  sharedResizeHubsByDoc.set(doc, hub);
  return hub;
}

function cleanupHubIfIdle(doc: Document, hub: SharedResizeHub): void {
  if (hub.preCallbacks.size === 0 && hub.postCallbacks.size === 0 && hub.postBatchHooks.size === 0) {
    hub.observer.disconnect();
    if (sharedResizeHubsByDoc.get(doc) === hub) {
      sharedResizeHubsByDoc.delete(doc);
    }
  }
}

/**
 * Registers a Priority-1 (post-SmoothHeight) ResizeObserver subscriber on the single shared
 * per-Document ResizeObserver hub.
 */
export function observePostSmoothHeightResize(
  doc: Document,
  el: HTMLElement,
  cb: (entry: ResizeObserverEntry) => void
): () => void {
  const hub = getOrCreateSharedResizeHub(doc);
  if (!hub) {
    return () => {};
  }
  const existingSet = hub.postCallbacks.get(el);
  const alreadyObserved =
    hub.preCallbacks.has(el) || (existingSet !== undefined && existingSet.size > 0);
  let set = existingSet;
  if (!set) {
    set = new Set();
    hub.postCallbacks.set(el, set);
  }
  set.add(cb);
  if (!alreadyObserved) {
    hub.observer.observe(el);
  }
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    const current = sharedResizeHubsByDoc.get(doc);
    if (!current || current !== hub) return;
    const curSet = current.postCallbacks.get(el);
    if (!curSet || !curSet.delete(cb)) return;
    if (curSet.size === 0) {
      current.postCallbacks.delete(el);
      if (!current.preCallbacks.has(el)) {
        try {
          current.observer.unobserve(el);
        } catch {
          // Ignore already-detached element unobserve errors.
        }
      }
      cleanupHubIfIdle(doc, current);
    }
  };
}

/**
 * Registers batch begin/end hooks bracketing Priority-1 resize dispatches on `doc`.
 */
export function registerPostResizeBatchHook(
  doc: Document,
  hook: { begin: () => void; end: () => void }
): () => void {
  const hub = getOrCreateSharedResizeHub(doc);
  if (!hub) {
    return () => {};
  }
  hub.postBatchHooks.add(hook);
  return () => {
    const current = sharedResizeHubsByDoc.get(doc);
    if (!current || current !== hub) return;
    current.postBatchHooks.delete(hook);
    cleanupHubIfIdle(doc, current);
  };
}

/**
 * Consumes a pending Frame-0 start-height override if SmoothHeight just intercepted a discrete
 * height jump (`startH -> targetH`) on `el` or its direct parent host in the same ResizeObserver turn.
 */
export function consumeSmoothHeightFrame0StartHeight(
  el: HTMLElement,
  observedH: number
): number | null {
  const host = frame0OverrideByHost.has(el)
    ? el
    : el.parentElement && frame0OverrideByHost.has(el.parentElement)
      ? el.parentElement
      : null;
  if (!host) {
    return null;
  }
  const ov = frame0OverrideByHost.get(host);
  // Always expire the one-shot Frame-0 override on first observation of this plate/host
  // so a missed Frame-0 followed by an intermediate frame can never snap backwards later.
  frame0OverrideByHost.delete(host);
  if (!ov) {
    return null;
  }
  if (Math.abs(observedH - ov.targetH) <= 1.5) {
    return ov.startH;
  }
  return null;
}

function observeSharedResize(
  doc: Document,
  el: HTMLElement,
  cb: (entry: ResizeObserverEntry) => void
): () => void {
  const hub = getOrCreateSharedResizeHub(doc);
  if (!hub) {
    return () => {};
  }

  const alreadyObserved = hub.preCallbacks.has(el) || hub.postCallbacks.has(el);
  hub.preCallbacks.set(el, cb);
  if (!alreadyObserved) {
    hub.observer.observe(el);
  }

  return () => {
    const current = sharedResizeHubsByDoc.get(doc);
    if (!current || current !== hub) return;
    if (current.preCallbacks.get(el) === cb) {
      current.preCallbacks.delete(el);
      if (!current.postCallbacks.has(el)) {
        try {
          current.observer.unobserve(el);
        } catch {
          // Ignore already-detached element unobserve errors.
        }
      }
      cleanupHubIfIdle(doc, current);
    }
  };
}

function clampFinite(value: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, value));
}

function measureLayoutSize(
  el: HTMLElement,
  entry?: ResizeObserverEntry
): { width: number; height: number } {
  const borderBox = entry?.borderBoxSize?.[0];
  if (
    borderBox &&
    Number.isFinite(borderBox.inlineSize) &&
    Number.isFinite(borderBox.blockSize) &&
    borderBox.inlineSize > 0 &&
    borderBox.blockSize > 0
  ) {
    return { width: borderBox.inlineSize, height: borderBox.blockSize };
  }

  const offW = el.offsetWidth;
  const offH = el.offsetHeight;
  if (Number.isFinite(offW) && Number.isFinite(offH) && offW > 0 && offH > 0) {
    return { width: offW, height: offH };
  }

  const contentRect = entry?.contentRect;
  if (
    contentRect &&
    Number.isFinite(contentRect.width) &&
    Number.isFinite(contentRect.height) &&
    contentRect.width > 0 &&
    contentRect.height > 0
  ) {
    return { width: contentRect.width, height: contentRect.height };
  }

  const view = el.ownerDocument?.defaultView;
  if (view && typeof view.getComputedStyle === 'function') {
    try {
      const cs = view.getComputedStyle(el);
      const cw = Number.parseFloat(cs.width);
      const ch = Number.parseFloat(cs.height);
      if (Number.isFinite(cw) && Number.isFinite(ch) && cw > 0 && ch > 0) {
        return { width: cw, height: ch };
      }
    } catch {
      // Ignore computed style failure on detached nodes.
    }
  }

  return { width: 0, height: 0 };
}

function toCssHeightPx(el: HTMLElement, borderBoxHeight: number): number {
  const view = el.ownerDocument?.defaultView;
  if (view && typeof view.getComputedStyle === 'function') {
    try {
      const cs = view.getComputedStyle(el);
      if (cs && cs.boxSizing === 'content-box') {
        const extraY =
          (Number.parseFloat(cs.paddingTop) || 0) +
          (Number.parseFloat(cs.paddingBottom) || 0) +
          (Number.parseFloat(cs.borderTopWidth) || 0) +
          (Number.parseFloat(cs.borderBottomWidth) || 0);
        return Math.max(0, borderBoxHeight - extraY);
      }
    } catch {
      // Fall back to border-box height.
    }
  }
  return Math.max(0, borderBoxHeight);
}

const DEFAULT_SUPPRESS_FLAGS = ['data-starting-style', 'data-ending-style'] as const;

function defaultShouldSuppress(el: HTMLElement): boolean {
  let cur: HTMLElement | null = el;
  while (cur) {
    for (let i = 0; i < DEFAULT_SUPPRESS_FLAGS.length; i += 1) {
      const attr = DEFAULT_SUPPRESS_FLAGS[i];
      if (cur.hasAttribute(attr) && cur.getAttribute(attr) !== 'false') {
        return true;
      }
    }
    const phase = cur.getAttribute('data-apogee-popup-phase');
    if (phase === 'starting' || phase === 'ending') {
      return true;
    }
    cur = cur.parentElement;
  }
  return false;
}

/**
 * Controller that smoothly animates discrete, width-invariant layout height changes
 * on any Soft Glass container using Web Animations API without touching CSS `height: auto`
 * at rest and without interfering with live sash/window drags.
 */
export class SmoothHeightController implements SmoothHeightHandle {
  public readonly element: HTMLElement;

  private readonly doc: Document;
  private readonly durationMs: number;
  private readonly perceptualMs: number;
  private readonly customEasing: string | null;
  private readonly restSpring: CompiledLinearSpring;
  private readonly minDeltaPx: number;
  private readonly maxWidthDeltaPx: number;
  private readonly clipMode: SmoothHeightClipMode;
  private readonly shouldSuppress: (el: HTMLElement) => boolean;
  private readonly onAnimationStateChange?: (animating: boolean) => void;
  private readonly onAnimationFrame?: (currentHeightPx: number) => void;
  private readonly unobserveResize: () => void;

  private disabled: boolean;
  private motionTier: MotionTier;
  private disposed = false;
  private seeded = false;
  private lastW = 0;
  private lastH = 0;
  private lastViewportInnerW = 0;
  private lastDocClientW = 0;

  private animating = false;
  private activeAnim: Animation | null = null;
  private animStartTs = 0;
  private animDurationMs = DEFAULT_DURATION_MS;
  private animFromH = 0;
  private animInitialVelNorm = 0;
  private targetH = 0;
  private currentVisualH = 0;
  private activeChainDepth = 0;
  private fallbackTimer: ReturnType<typeof setTimeout> | null = null;
  private retargetRafId: number | null = null;
  private frameHookRafId: number | null = null;
  private hasSavedOverflow = false;
  private savedOverflow = '';
  private savedOverflowPriority = '';

  private readonly onInteractiveEvent = (): void => {
    if (this.disposed || this.isEffectivelyDisabled() || !this.animating || !this.activeAnim) {
      return;
    }
    if (this.retargetRafId !== null) {
      return;
    }
    const win = this.doc.defaultView ?? globalThis;
    const raf = win.requestAnimationFrame ?? globalThis.requestAnimationFrame;
    if (typeof raf === 'function') {
      this.retargetRafId = raf.call(win, () => {
        this.retargetRafId = null;
        this.checkMidFlightRetarget();
      });
    } else {
      this.checkMidFlightRetarget();
    }
  };

  constructor(element: HTMLElement, options: SmoothHeightOptions = {}) {
    this.element = element;
    this.doc = element.ownerDocument ?? document;
    this.customEasing =
      typeof options.easing === 'string' && options.easing.trim().length > 0
        ? options.easing.trim()
        : null;

    if (typeof options.perceptualMs === 'number' && Number.isFinite(options.perceptualMs)) {
      this.perceptualMs = sanitizePerceptualMs(options.perceptualMs);
      this.restSpring =
        this.perceptualMs === DEFAULT_PERCEPTUAL_MS && options.durationMs === undefined
          ? DEFAULT_SPRING
          : compileSpringLinear({
              perceptualMs: this.perceptualMs,
              durationMs: options.durationMs,
            });
      this.durationMs = clampFinite(
        options.durationMs,
        this.restSpring.durationMs,
        40,
        900
      );
    } else if (typeof options.durationMs === 'number' && Number.isFinite(options.durationMs)) {
      this.durationMs = clampFinite(options.durationMs, DEFAULT_DURATION_MS, 40, 900);
      this.perceptualMs = sanitizePerceptualMs(Math.round(this.durationMs / 1.35));
      this.restSpring =
        this.durationMs === DEFAULT_DURATION_MS
          ? DEFAULT_SPRING
          : compileSpringLinear({
              perceptualMs: this.perceptualMs,
              durationMs: this.durationMs,
            });
    } else {
      this.durationMs = DEFAULT_DURATION_MS;
      this.perceptualMs = DEFAULT_PERCEPTUAL_MS;
      this.restSpring = DEFAULT_SPRING;
    }

    this.minDeltaPx = clampFinite(options.minDeltaPx, DEFAULT_MIN_DELTA_PX, 1, 128);
    this.maxWidthDeltaPx = clampFinite(
      options.maxWidthDeltaPx,
      DEFAULT_MAX_WIDTH_DELTA_PX,
      0,
      64
    );
    this.clipMode = options.clipMode ?? 'overflow-clip';
    this.motionTier = options.motionTier ?? 'precision';
    this.disabled = Boolean(options.disabled);
    this.shouldSuppress = options.shouldSuppress ?? defaultShouldSuppress;
    this.onAnimationStateChange = options.onAnimationStateChange;
    this.onAnimationFrame = options.onAnimationFrame;

    const initial = measureLayoutSize(this.element);
    const seedH =
      typeof options.initialHeightPx === 'number' &&
      Number.isFinite(options.initialHeightPx) &&
      options.initialHeightPx >= 8
        ? options.initialHeightPx
        : null;
    const hasExplicitSeedW = options.initialWidthPx !== undefined;
    const seedW =
      typeof options.initialWidthPx === 'number' &&
      Number.isFinite(options.initialWidthPx) &&
      options.initialWidthPx >= 8
        ? options.initialWidthPx
        : null;

    const initVp = this.measureViewportWidths();
    if (initial.width >= 8 && initial.height >= 8) {
      this.seeded = true;
      this.lastW = initial.width;
      this.lastViewportInnerW = initVp.innerW;
      this.lastDocClientW = initVp.clientW;
      const widthMatchesSeed = hasExplicitSeedW
        ? seedW !== null && Math.abs(initial.width - seedW) <= this.maxWidthDeltaPx
        : true;
      if (
        seedH !== null &&
        widthMatchesSeed &&
        !this.isEffectivelyDisabled() &&
        Math.abs(initial.height - seedH) >= this.minDeltaPx &&
        !this.shouldSuppress(this.element)
      ) {
        this.lastH = seedH;
        this.startAnimation(seedH, initial.height, this.durationMs, 0);
      } else {
        this.lastH = initial.height;
      }
    } else if (seedH !== null && seedW !== null) {
      this.seeded = true;
      this.lastW = seedW;
      this.lastH = seedH;
      this.lastViewportInnerW = initVp.innerW;
      this.lastDocClientW = initVp.clientW;
    }

    this.unobserveResize = observeSharedResize(this.doc, this.element, (entry) => {
      this.handleResize(entry);
    });

    this.element.addEventListener('input', this.onInteractiveEvent, {
      capture: true,
      passive: true,
    });
    this.element.addEventListener('click', this.onInteractiveEvent, {
      capture: true,
      passive: true,
    });
  }

  private isEffectivelyDisabled(): boolean {
    return this.disabled || this.motionTier !== 'precision';
  }

  public setDisabled(disabled: boolean): void {
    if (this.disposed) return;
    const next = Boolean(disabled);
    if (this.disabled === next) return;
    this.disabled = next;
    if (this.isEffectivelyDisabled() && this.animating) {
      this.cancelActiveAnimation(true);
      this.seedFromCurrentBox();
    }
  }

  public setMotionTier(tier: MotionTier): void {
    if (this.disposed || this.motionTier === tier) return;
    this.motionTier = tier;
    if (this.isEffectivelyDisabled() && this.animating) {
      this.cancelActiveAnimation(true);
      this.seedFromCurrentBox();
    }
  }

  public reset(): void {
    if (this.disposed) return;
    if (this.animating) {
      this.cancelActiveAnimation(true);
    }
    this.seeded = false;
    this.seedFromCurrentBox();
  }

  public isAnimating(): boolean {
    return this.animating && !this.disposed;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelRetargetRaf();
    this.cancelActiveAnimation(true);
    this.unobserveResize();
    this.element.removeEventListener('input', this.onInteractiveEvent, true);
    this.element.removeEventListener('click', this.onInteractiveEvent, true);
  }

  private nowMs(): number {
    const win = this.doc.defaultView ?? globalThis;
    return win.performance && typeof win.performance.now === 'function'
      ? win.performance.now()
      : Date.now();
  }

  private measureViewportWidths(): { innerW: number; clientW: number } {
    const win = this.doc.defaultView;
    const innerW = win && Number.isFinite(win.innerWidth) ? win.innerWidth : 0;
    const docEl = this.doc.documentElement;
    const clientW = docEl && Number.isFinite(docEl.clientWidth) ? docEl.clientWidth : 0;
    return { innerW, clientW };
  }

  /**
   * Distinguishes a vertical scrollbar gutter appearing/disappearing during a height animation
   * (`window.innerWidth` invariant, `documentElement.clientWidth` shifts by `1..24px`, and the
   * element's own width shifts by the exact same gutter delta) from real sash drags or window
   * resizes (which must still cancel immediately with 0ms lag).
   */
  private isScrollbarGutterWidthShift(
    prevW: number,
    nextW: number,
    curVp: { innerW: number; clientW: number }
  ): boolean {
    if (
      this.lastViewportInnerW <= 0 ||
      curVp.innerW <= 0 ||
      this.lastDocClientW <= 0 ||
      curVp.clientW <= 0
    ) {
      return false;
    }
    if (Math.abs(curVp.innerW - this.lastViewportInnerW) > this.maxWidthDeltaPx) {
      return false;
    }
    const clientDelta = curVp.clientW - this.lastDocClientW;
    if (Math.abs(clientDelta) < 1 || Math.abs(clientDelta) > 24) {
      return false;
    }
    const elemDelta = nextW - prevW;
    return Math.abs(elemDelta - clientDelta) <= this.maxWidthDeltaPx;
  }

  private seedFromCurrentBox(): void {
    const box = measureLayoutSize(this.element);
    const vp = this.measureViewportWidths();
    if (box.width >= 8 && box.height >= 8) {
      this.seeded = true;
      this.lastW = box.width;
      this.lastH = box.height;
      this.lastViewportInnerW = vp.innerW;
      this.lastDocClientW = vp.clientW;
    } else {
      this.seeded = false;
      this.lastW = 0;
      this.lastH = 0;
      this.lastViewportInnerW = 0;
      this.lastDocClientW = 0;
    }
  }

  private cancelRetargetRaf(): void {
    if (this.retargetRafId !== null) {
      const win = this.doc.defaultView ?? globalThis;
      const caf = win.cancelAnimationFrame ?? globalThis.cancelAnimationFrame;
      if (typeof caf === 'function') {
        caf.call(win, this.retargetRafId);
      }
      this.retargetRafId = null;
    }
  }

  private stopFrameHookPump(): void {
    if (this.frameHookRafId !== null) {
      const win = this.doc.defaultView ?? globalThis;
      const caf = win.cancelAnimationFrame ?? globalThis.cancelAnimationFrame;
      if (typeof caf === 'function') {
        caf.call(win, this.frameHookRafId);
      }
      this.frameHookRafId = null;
    }
  }

  private startFrameHookPump(): void {
    if (!this.onAnimationFrame || this.frameHookRafId !== null || !this.animating || this.disposed) {
      return;
    }
    const win = this.doc.defaultView ?? globalThis;
    const raf = win.requestAnimationFrame ?? globalThis.requestAnimationFrame;
    if (typeof raf !== 'function') {
      return;
    }
    const step = () => {
      this.frameHookRafId = null;
      if (this.disposed || !this.animating || !this.onAnimationFrame) {
        return;
      }
      const box = measureLayoutSize(this.element);
      this.onAnimationFrame(box.height > 0 ? box.height : this.currentVisualH);
      if (!this.disposed && this.animating) {
        this.frameHookRafId = raf.call(win, step);
      }
    };
    this.frameHookRafId = raf.call(win, step);
  }

  private clearFallbackTimer(): void {
    if (this.fallbackTimer !== null) {
      clearTimeout(this.fallbackTimer);
      this.fallbackTimer = null;
    }
  }

  private applyAnimatingAttributes(): void {
    this.element.setAttribute('data-apogee-smooth-height', '1');
    this.element.setAttribute('data-apogee-smooth-height-mode', this.clipMode);
    if (this.clipMode === 'overflow-clip') {
      if (!this.hasSavedOverflow) {
        this.savedOverflow = this.element.style.getPropertyValue('overflow');
        this.savedOverflowPriority = this.element.style.getPropertyPriority('overflow');
        this.hasSavedOverflow = true;
      }
      this.element.style.setProperty('overflow', 'clip', 'important');
    }
  }

  private clearAnimatingAttributes(): void {
    this.element.removeAttribute('data-apogee-smooth-height');
    this.element.removeAttribute('data-apogee-smooth-height-mode');
    if (this.hasSavedOverflow) {
      if (this.savedOverflow) {
        this.element.style.setProperty('overflow', this.savedOverflow, this.savedOverflowPriority);
      } else {
        this.element.style.removeProperty('overflow');
      }
      this.hasSavedOverflow = false;
      this.savedOverflow = '';
      this.savedOverflowPriority = '';
    }
  }

  private cancelActiveAnimation(notifyIfWasAnimating: boolean): void {
    const wasAnimating = this.animating;
    frame0OverrideByHost.delete(this.element);
    this.clearFallbackTimer();
    this.stopFrameHookPump();
    const anim = this.activeAnim;
    this.activeAnim = null;
    if (anim) {
      anim.onfinish = null;
      anim.oncancel = null;
      try {
        anim.cancel();
      } catch {
        // Ignore already-cancelled animations.
      }
    }
    this.clearAnimatingAttributes();
    this.stopFrameHookPump();
    this.animating = false;
    this.activeChainDepth = 0;
    if (notifyIfWasAnimating && wasAnimating) {
      this.onAnimationStateChange?.(false);
    }
  }

  private startAnimation(
    fromH: number,
    toH: number,
    durationMs: number,
    chainDepth: number,
    initialVelocityPxPerSec = 0
  ): void {
    if (this.disposed || this.isEffectivelyDisabled() || !this.element.isConnected) {
      return;
    }
    if (typeof this.element.animate !== 'function') {
      if (this.animating) {
        this.cancelActiveAnimation(true);
      }
      this.lastH = toH;
      return;
    }

    const wasAnimating = this.animating;
    this.clearFallbackTimer();
    const prevAnim = this.activeAnim;
    this.activeAnim = null;
    if (prevAnim) {
      prevAnim.onfinish = null;
      prevAnim.oncancel = null;
      try {
        prevAnim.cancel();
      } catch {
        // Ignore already-cancelled animations.
      }
    }

    const deltaH = toH - fromH;
    const initialVelNorm =
      Math.abs(deltaH) >= 1 && Number.isFinite(initialVelocityPxPerSec)
        ? initialVelocityPxPerSec / deltaH
        : 0;

    let resolvedDurationMs = durationMs;
    let resolvedEasing: string;
    if (this.customEasing !== null) {
      resolvedEasing = this.customEasing;
    } else if (Math.abs(initialVelNorm) > 0.05) {
      const dynamicSpring = compileSpringLinear({
        perceptualMs: this.perceptualMs,
        initialVelocityNorm: initialVelNorm,
        maxReversalDip: REVERSAL_DIP_CAP,
      });
      resolvedEasing = dynamicSpring.easing;
      resolvedDurationMs = dynamicSpring.durationMs;
    } else if (durationMs === this.durationMs) {
      resolvedEasing = this.restSpring.easing;
      resolvedDurationMs = this.restSpring.durationMs;
    } else {
      const scaledPerceptual = sanitizePerceptualMs(Math.round(durationMs / 1.35));
      const scaledSpring = compileSpringLinear({
        perceptualMs: scaledPerceptual,
        durationMs,
      });
      resolvedEasing = scaledSpring.easing;
      resolvedDurationMs = scaledSpring.durationMs;
    }

    this.applyAnimatingAttributes();
    frame0OverrideByHost.set(this.element, { startH: fromH, targetH: toH });
    this.animating = true;
    this.animFromH = fromH;
    this.animInitialVelNorm = initialVelNorm;
    this.targetH = toH;
    this.currentVisualH = fromH;
    this.activeChainDepth = chainDepth;
    this.animStartTs = this.nowMs();
    this.animDurationMs = resolvedDurationMs;

    let anim: Animation;
    const cssFromH = toCssHeightPx(this.element, fromH);
    const cssToH = toCssHeightPx(this.element, toH);
    try {
      anim = this.element.animate(
        [{ height: `${cssFromH}px` }, { height: `${cssToH}px` }],
        {
          duration: resolvedDurationMs,
          easing: resolvedEasing,
        }
      );
      anim.finished?.catch(() => {});
    } catch {
      frame0OverrideByHost.delete(this.element);
      this.clearAnimatingAttributes();
      this.animating = false;
      this.activeChainDepth = 0;
      this.lastH = toH;
      this.onAnimationStateChange?.(false);
      return;
    }

    this.activeAnim = anim;
    anim.onfinish = () => {
      this.finishAnimation(anim);
    };
    anim.oncancel = () => {
      if (this.activeAnim === anim) {
        this.cancelActiveAnimation(true);
        this.seedFromCurrentBox();
      }
    };
    this.fallbackTimer = setTimeout(() => {
      this.finishAnimation(anim);
    }, resolvedDurationMs + 80);

    // Invoke lifecycle callback strictly AFTER element.animate() is active so any layout
    // read (e.g. getBoundingClientRect) sees keyframe-0 `fromH` rather than transient `toH`.
    if (!wasAnimating) {
      this.onAnimationStateChange?.(true);
    }
    this.startFrameHookPump();
  }

  private finishAnimation(anim: Animation): void {
    if (this.disposed || this.activeAnim !== anim) {
      return;
    }
    this.clearFallbackTimer();
    this.stopFrameHookPump();
    frame0OverrideByHost.delete(this.element);
    this.activeAnim = null;
    anim.onfinish = null;
    anim.oncancel = null;
    try {
      anim.cancel();
    } catch {
      // Ignore already-finished animation cancel.
    }
    this.clearAnimatingAttributes();

    const settled = measureLayoutSize(this.element);
    const settledVp = this.measureViewportWidths();
    const widthStable =
      settled.width >= 8 &&
      (Math.abs(settled.width - this.lastW) <= this.maxWidthDeltaPx ||
        this.isScrollbarGutterWidthShift(this.lastW, settled.width, settledVp));

    if (
      !this.isEffectivelyDisabled() &&
      this.element.isConnected &&
      widthStable &&
      settled.height >= 8 &&
      Math.abs(settled.height - this.targetH) >= this.minDeltaPx &&
      this.activeChainDepth < MAX_CHAIN_RETARGETS &&
      !this.shouldSuppress(this.element)
    ) {
      this.lastW = settled.width;
      this.lastViewportInnerW = settledVp.innerW;
      this.lastDocClientW = settledVp.clientW;
      this.startAnimation(
        this.targetH,
        settled.height,
        this.durationMs,
        this.activeChainDepth + 1
      );
      return;
    }

    this.stopFrameHookPump();
    this.animating = false;
    this.activeChainDepth = 0;
    if (settled.width >= 8 && settled.height >= 8) {
      this.lastW = settled.width;
      this.lastH = settled.height;
      this.lastViewportInnerW = settledVp.innerW;
      this.lastDocClientW = settledVp.clientW;
    } else {
      this.lastH = this.targetH;
    }
    this.onAnimationStateChange?.(false);
  }

  private checkMidFlightRetarget(): void {
    if (this.disposed || this.isEffectivelyDisabled() || !this.animating || !this.activeAnim) {
      return;
    }
    if (!this.element.isConnected) {
      this.cancelActiveAnimation(true);
      return;
    }

    const elapsedMs = Math.max(0, this.nowMs() - this.animStartTs);
    const elapsedSec = elapsedMs / 1000;
    const springState = evaluateCriticallyDamped(
      elapsedSec,
      -1,
      this.animInitialVelNorm,
      this.perceptualMs
    );
    const span = this.targetH - this.animFromH;
    const analyticalH = this.animFromH + span * Math.min(1, Math.max(-REVERSAL_DIP_CAP, 1 + springState.error));
    const currentVelPxPerSec = span * springState.velocity;

    const visualBox = measureLayoutSize(this.element);
    const visualH =
      visualBox.height >= 8
        ? visualBox.height
        : Number.isFinite(analyticalH) && analyticalH >= 8
          ? analyticalH
          : this.currentVisualH;
    const remainingMs = Math.max(45, this.animDurationMs - elapsedMs);

    // Temporarily release the active height animation to measure true natural content height.
    frame0OverrideByHost.delete(this.element);
    this.clearFallbackTimer();
    const prevAnim = this.activeAnim;
    this.activeAnim = null;
    prevAnim.onfinish = null;
    prevAnim.oncancel = null;
    try {
      prevAnim.cancel();
    } catch {
      // Ignore cancel failure.
    }
    this.clearAnimatingAttributes();

    const natural = measureLayoutSize(this.element);
    const naturalVp = this.measureViewportWidths();
    const naturalWidthStable =
      natural.width >= 8 &&
      (Math.abs(natural.width - this.lastW) <= this.maxWidthDeltaPx ||
        this.isScrollbarGutterWidthShift(this.lastW, natural.width, naturalVp));
    if (
      !naturalWidthStable ||
      natural.height < 8 ||
      this.shouldSuppress(this.element)
    ) {
      this.stopFrameHookPump();
      this.animating = false;
      this.activeChainDepth = 0;
      if (natural.width >= 8 && natural.height >= 8) {
        this.lastW = natural.width;
        this.lastH = natural.height;
        this.lastViewportInnerW = naturalVp.innerW;
        this.lastDocClientW = naturalVp.clientW;
      } else {
        this.seeded = false;
      }
      this.onAnimationStateChange?.(false);
      return;
    }
    this.lastW = natural.width;
    this.lastViewportInnerW = naturalVp.innerW;
    this.lastDocClientW = naturalVp.clientW;

    const targetChanged = Math.abs(natural.height - this.targetH) >= 2;
    const deltaFromVisual = Math.abs(natural.height - visualH);
    if (targetChanged && deltaFromVisual >= this.minDeltaPx) {
      this.startAnimation(visualH, natural.height, this.durationMs, 0, currentVelPxPerSec);
      return;
    }
    if (deltaFromVisual >= 1) {
      this.startAnimation(
        visualH,
        natural.height,
        remainingMs,
        this.activeChainDepth,
        currentVelPxPerSec
      );
      return;
    }

    this.stopFrameHookPump();
    this.animating = false;
    this.activeChainDepth = 0;
    this.lastW = natural.width;
    this.lastH = natural.height;
    this.onAnimationStateChange?.(false);
  }

  private handleResize(entry: ResizeObserverEntry): void {
    if (this.disposed || !this.element.isConnected) {
      return;
    }
    const { width: nextW, height: nextH } = measureLayoutSize(this.element, entry);
    const curVp = this.measureViewportWidths();
    if (nextW < 8 || nextH < 8) {
      if (this.animating) {
        this.cancelActiveAnimation(true);
      }
      this.seeded = false;
      this.lastW = 0;
      this.lastH = 0;
      this.lastViewportInnerW = 0;
      this.lastDocClientW = 0;
      return;
    }

    if (!this.seeded) {
      this.seeded = true;
      this.lastW = nextW;
      this.lastH = nextH;
      this.lastViewportInnerW = curVp.innerW;
      this.lastDocClientW = curVp.clientW;
      return;
    }

    // Width changed (e.g. sidebar drag or window resize) -> cancel animation & track 1:1 instantly.
    // Exception: vertical scrollbar gutter appearing/disappearing mid-animation with invariant innerWidth.
    if (Math.abs(nextW - this.lastW) > this.maxWidthDeltaPx) {
      if (this.isScrollbarGutterWidthShift(this.lastW, nextW, curVp)) {
        this.lastW = nextW;
        this.lastViewportInnerW = curVp.innerW;
        this.lastDocClientW = curVp.clientW;
      } else {
        if (this.animating) {
          this.cancelActiveAnimation(true);
        }
        this.lastW = nextW;
        this.lastH = nextH;
        this.lastViewportInnerW = curVp.innerW;
        this.lastDocClientW = curVp.clientW;
        return;
      }
    } else {
      this.lastViewportInnerW = curVp.innerW;
      this.lastDocClientW = curVp.clientW;
    }

    if (this.animating) {
      frame0OverrideByHost.delete(this.element);
      this.currentVisualH = nextH;
      return;
    }

    if (this.isEffectivelyDisabled() || this.shouldSuppress(this.element)) {
      this.lastW = nextW;
      this.lastH = nextH;
      return;
    }

    if (Math.abs(nextH - this.lastH) < this.minDeltaPx) {
      this.lastW = nextW;
      this.lastH = nextH;
      return;
    }

    const fromH = this.lastH;
    this.lastW = nextW;
    this.startAnimation(fromH, nextH, this.durationMs, 0);
  }
}

/**
 * Attaches a reusable `SmoothHeightController` to `element` so discrete, width-invariant
 * height changes (e.g. Prompt Composer line wraps, collapsible Menu sections, Overview panels)
 * animate smoothly via Web Animations API while bypassing sidebar/window drag resizes.
 */
export function attachSmoothHeight(
  element: HTMLElement,
  options?: SmoothHeightOptions
): SmoothHeightHandle {
  return new SmoothHeightController(element, options);
}
