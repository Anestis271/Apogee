import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SoftGlassEngine,
  SvgGlassFilterEngine,
  attachSmoothHeight,
  clearSoftGlassModuleCaches,
  createSoftGlassEngine,
  observePostSmoothHeightResize,
  registerPostResizeBatchHook,
} from '../index';

// ============================================================================
// DETERMINISTIC TEST HARNESSES
// ============================================================================

interface BoxSpec {
  left: number;
  top: number;
  width: number;
  height: number;
}

function setViewportSize(width: number, height: number, dpr = 1): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
  Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: dpr });
  Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: width });
  Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: height });
}

function mockLayoutBox(el: HTMLElement, getBox: BoxSpec | (() => BoxSpec)): void {
  const resolve = typeof getBox === 'function' ? getBox : () => getBox;
  Object.defineProperty(el, 'offsetWidth', {
    configurable: true,
    get: () => Math.round(resolve().width),
  });
  Object.defineProperty(el, 'offsetHeight', {
    configurable: true,
    get: () => Math.round(resolve().height),
  });
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => {
      const b = resolve();
      return {
        left: b.left,
        top: b.top,
        width: b.width,
        height: b.height,
        right: b.left + b.width,
        bottom: b.top + b.height,
        x: b.left,
        y: b.top,
        toJSON: () => b,
      } as DOMRect;
    },
  });
}

interface ControlledResizeObserverHarness {
  readonly activeInstances: () => number;
  readonly isObserved: (el: Element) => boolean;
  readonly observedTargetCount: () => number;
  trigger(entries: Array<{ target: Element; width: number; height: number }>): void;
  restore(): void;
}

function installControlledResizeObserver(): ControlledResizeObserverHarness {
  const origWinRO = window.ResizeObserver;
  const origGlobalRO = globalThis.ResizeObserver;
  const instances = new Set<{ cb: ResizeObserverCallback; targets: Set<Element> }>();

  class MockResizeObserver {
    private readonly rec: { cb: ResizeObserverCallback; targets: Set<Element> };
    constructor(cb: ResizeObserverCallback) {
      this.rec = { cb, targets: new Set<Element>() };
      instances.add(this.rec);
    }
    observe(target: Element): void {
      this.rec.targets.add(target);
    }
    unobserve(target: Element): void {
      this.rec.targets.delete(target);
    }
    disconnect(): void {
      this.rec.targets.clear();
      instances.delete(this.rec);
    }
  }

  window.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
  globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;

  return {
    activeInstances: () => instances.size,
    isObserved: (el) => {
      for (const inst of instances) {
        if (inst.targets.has(el)) return true;
      }
      return false;
    },
    observedTargetCount: () => {
      let total = 0;
      for (const inst of instances) total += inst.targets.size;
      return total;
    },
    trigger(items) {
      for (const inst of Array.from(instances)) {
        const matching: ResizeObserverEntry[] = [];
        for (const item of items) {
          if (!inst.targets.has(item.target)) continue;
          matching.push({
            target: item.target,
            contentRect: {
              width: item.width,
              height: item.height,
              top: 0,
              left: 0,
              right: item.width,
              bottom: item.height,
              x: 0,
              y: 0,
              toJSON: () => ({}),
            },
            borderBoxSize: [{ inlineSize: item.width, blockSize: item.height }],
            contentBoxSize: [{ inlineSize: item.width, blockSize: item.height }],
            devicePixelContentBoxSize: [],
          } as unknown as ResizeObserverEntry);
        }
        if (matching.length > 0) {
          inst.cb(matching, {} as ResizeObserver);
        }
      }
    },
    restore() {
      instances.clear();
      window.ResizeObserver = origWinRO;
      globalThis.ResizeObserver = origGlobalRO;
    },
  };
}

interface ManualRafHarness {
  readonly pendingCount: () => number;
  flushAll(maxSteps?: number, stepMs?: number): number;
  restore(): void;
}

function installManualRaf(initialNow = 1000): ManualRafHarness {
  const origWinRaf = window.requestAnimationFrame;
  const origWinCaf = window.cancelAnimationFrame;
  const origGlobalRaf = globalThis.requestAnimationFrame;
  const origGlobalCaf = globalThis.cancelAnimationFrame;

  let nextId = 1;
  let now = initialNow;
  const queue = new Map<number, FrameRequestCallback>();

  const rafImpl = (cb: FrameRequestCallback): number => {
    const id = nextId++;
    queue.set(id, cb);
    return id;
  };
  const cafImpl = (id: number): void => {
    queue.delete(id);
  };

  window.requestAnimationFrame = rafImpl;
  window.cancelAnimationFrame = cafImpl;
  globalThis.requestAnimationFrame = rafImpl;
  globalThis.cancelAnimationFrame = cafImpl;

  return {
    pendingCount: () => queue.size,
    flushAll(maxSteps = 40, stepMs = 16): number {
      let ran = 0;
      while (queue.size > 0 && ran < maxSteps) {
        const snapshot = Array.from(queue.entries());
        queue.clear();
        now += stepMs;
        for (const [, cb] of snapshot) {
          cb(now);
        }
        ran += 1;
      }
      return ran;
    },
    restore() {
      queue.clear();
      window.requestAnimationFrame = origWinRaf;
      window.cancelAnimationFrame = origWinCaf;
      globalThis.requestAnimationFrame = origGlobalRaf;
      globalThis.cancelAnimationFrame = origGlobalCaf;
    },
  };
}

function installWaapiMock(): { restore: () => void; calls: Array<{ target: Element }> } {
  const origAnimate = Element.prototype.animate;
  const calls: Array<{ target: Element }> = [];

  Element.prototype.animate = function (
    this: Element,
    _keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
    _options?: number | KeyframeAnimationOptions
  ): Animation {
    calls.push({ target: this });
    const anim = {
      playState: 'running',
      currentTime: 0,
      onfinish: null as ((ev: Event) => void) | null,
      oncancel: null as ((ev: Event) => void) | null,
      cancel: vi.fn(() => {
        (anim as { playState: string }).playState = 'idle';
      }),
      finish: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as Animation;
    return anim;
  } as typeof Element.prototype.animate;

  return {
    calls,
    restore() {
      Element.prototype.animate = origAnimate;
    },
  };
}

function installCanvasMocks(): { restore: () => void } {
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
  let pngSeq = 0;

  HTMLCanvasElement.prototype.toDataURL = vi.fn(() => {
    pngSeq += 1;
    return `data:image/png;base64,${btoa(`soft-glass-png-${pngSeq}`)}`;
  }) as unknown as typeof HTMLCanvasElement.prototype.toDataURL;

  HTMLCanvasElement.prototype.getContext = vi.fn(function (
    this: HTMLCanvasElement,
    type: string
  ) {
    if (type === '2d') {
      return {
        canvas: this,
        clearRect: vi.fn(),
        fillRect: vi.fn(),
        drawImage: vi.fn(),
        createImageData: vi.fn((w: number, h: number) => ({
          width: w,
          height: h,
          data: new Uint8ClampedArray(Math.max(0, w) * Math.max(0, h) * 4),
        })),
        putImageData: vi.fn(),
      } as unknown as CanvasRenderingContext2D;
    }
    return null;
  }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

  return {
    restore() {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      HTMLCanvasElement.prototype.toDataURL = origToDataURL;
    },
  };
}

// ============================================================================
// TESTS
// ============================================================================

describe('Adversarial: @apogee/soft-glass post-SmoothHeight resize hub & sibling sync', () => {
  let ro: ControlledResizeObserverHarness;
  let raf: ManualRafHarness;
  let waapi: { restore: () => void; calls: Array<{ target: Element }> };
  let canvasMock: { restore: () => void };

  beforeEach(() => {
    clearSoftGlassModuleCaches();
    document.head.replaceChildren();
    document.body.replaceChildren();
    setViewportSize(1440, 900, 1);
    ro = installControlledResizeObserver();
    raf = installManualRaf();
    waapi = installWaapiMock();
    canvasMock = installCanvasMocks();
  });

  afterEach(() => {
    canvasMock.restore();
    waapi.restore();
    raf.restore();
    ro.restore();
    clearSoftGlassModuleCaches();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  describe('1. observePostSmoothHeightResize & registerPostResizeBatchHook invariants', () => {
    it('executes SmoothHeight (Pass A) strictly before post-resize subscribers (Pass B), bracketed by batch begin/end hooks', () => {
      const el = document.createElement('div');
      document.body.appendChild(el);
      let box: BoxSpec = { left: 20, top: 40, width: 320, height: 80 };
      mockLayoutBox(el, () => box);

      const events: string[] = [];

      const unhook = registerPostResizeBatchHook(document, {
        begin: () => events.push('hook:begin'),
        end: () => events.push('hook:end'),
      });

      const smooth = attachSmoothHeight(el, {
        motionTier: 'precision',
        onAnimationStateChange: (animating) => {
          events.push(`smooth:${animating ? 'start' : 'end'}`);
        },
      });

      const unsub = observePostSmoothHeightResize(document, el, (entry) => {
        events.push(`post:${entry.borderBoxSize[0].blockSize}`);
      });

      // Seed baseline
      ro.trigger([{ target: el, width: 320, height: 80 }]);
      events.length = 0;

      // Expand height by +60px (triggers SmoothHeight WAAPI intercept in Pass A, then Pass B)
      box = { left: 20, top: 40, width: 320, height: 140 };
      ro.trigger([{ target: el, width: 320, height: 140 }]);

      expect(events).toEqual(['smooth:start', 'hook:begin', 'post:140', 'hook:end']);

      unsub();
      smooth.dispose();
      unhook();
      expect(ro.activeInstances()).toBe(0);
    });

    it('always invokes batch end() even when a post-resize callback throws', () => {
      const el = document.createElement('div');
      document.body.appendChild(el);
      const events: string[] = [];

      const unhook = registerPostResizeBatchHook(document, {
        begin: () => events.push('begin'),
        end: () => events.push('end'),
      });

      const unsub = observePostSmoothHeightResize(document, el, () => {
        events.push('callback-throw');
        throw new Error('simulated subscriber failure');
      });

      expect(() => ro.trigger([{ target: el, width: 200, height: 100 }])).toThrow(
        'simulated subscriber failure'
      );
      expect(events).toEqual(['begin', 'callback-throw', 'end']);

      unsub();
      unhook();
      expect(ro.activeInstances()).toBe(0);
    });

    it('supports multiple independent observePostSmoothHeightResize subscribers on the SAME element without silent overwrite', () => {
      const el = document.createElement('div');
      document.body.appendChild(el);

      const cb1 = vi.fn();
      const cb2 = vi.fn();

      const unsub1 = observePostSmoothHeightResize(document, el, cb1);
      const unsub2 = observePostSmoothHeightResize(document, el, cb2);

      ro.trigger([{ target: el, width: 300, height: 120 }]);

      expect(cb1).toHaveBeenCalledTimes(1);
      expect(cb2).toHaveBeenCalledTimes(1);

      // Unsubscribing cb1 MUST NOT silence cb2 or unobserve the element prematurely
      unsub1();
      expect(ro.isObserved(el)).toBe(true);

      ro.trigger([{ target: el, width: 300, height: 180 }]);
      expect(cb1).toHaveBeenCalledTimes(1);
      expect(cb2).toHaveBeenCalledTimes(2);

      // Double-unsubscribing cb1 is idempotent and does not affect cb2
      unsub1();
      ro.trigger([{ target: el, width: 300, height: 200 }]);
      expect(cb2).toHaveBeenCalledTimes(3);

      // Unsubscribing the last subscriber unobserves and cleans up the hub
      unsub2();
      expect(ro.isObserved(el)).toBe(false);
      expect(ro.activeInstances()).toBe(0);
    });

    it('idempotently disconnects and cleanly re-initializes the shared ResizeObserver hub after full teardown', () => {
      const el = document.createElement('div');
      document.body.appendChild(el);
      const cb1 = vi.fn();
      const hook1 = { begin: vi.fn(), end: vi.fn() };

      const unhook1 = registerPostResizeBatchHook(document, hook1);
      const unsub1 = observePostSmoothHeightResize(document, el, cb1);

      expect(ro.activeInstances()).toBe(1);
      expect(ro.isObserved(el)).toBe(true);

      unsub1();
      unsub1(); // idempotent repeat
      expect(ro.isObserved(el)).toBe(false);
      // Hub stays alive only while batch hook is registered
      unhook1();
      unhook1(); // idempotent repeat
      expect(ro.activeInstances()).toBe(0);

      // Firing triggers after full disconnect is a strict no-op
      ro.trigger([{ target: el, width: 400, height: 220 }]);
      expect(cb1).not.toHaveBeenCalled();
      expect(hook1.begin).not.toHaveBeenCalled();
      expect(hook1.end).not.toHaveBeenCalled();

      // Re-subscribing creates a fresh working observer
      const cb2 = vi.fn();
      const unsub2 = observePostSmoothHeightResize(document, el, cb2);
      expect(ro.activeInstances()).toBe(1);
      ro.trigger([{ target: el, width: 420, height: 240 }]);
      expect(cb2).toHaveBeenCalledTimes(1);
      expect(cb1).not.toHaveBeenCalled();

      unsub2();
      expect(ro.activeInstances()).toBe(0);
    });
  });

  describe('2. SvgGlassFilterEngine / SoftGlassEngine sibling point-light & resize invariants', () => {
    it('notifies sibling Tier-2 surfaces of position changes on height resize (including sub-4px >= 0.5px deltas) when surfaces.size > 1', () => {
      const engine: SoftGlassEngine = createSoftGlassEngine(document, {
        sdfMapMode: 'data-url',
      });

      const cardA = document.createElement('div');
      const cardB = document.createElement('div');
      document.body.append(cardA, cardB);

      let boxA: BoxSpec = { left: 40, top: 60, width: 320, height: 100 };
      let boxB: BoxSpec = { left: 40, top: 180, width: 320, height: 90 };
      mockLayoutBox(cardA, () => boxA);
      mockLayoutBox(cardB, () => boxB);

      const handleA = engine.attachSurface(cardA);
      const handleB = engine.attachSurface(cardB);

      const pointLight = (
        engine.svg as unknown as {
          pointLight: {
            notifyPositionChanged: (el?: HTMLElement) => void;
            beginBatch: () => void;
            endBatch: (flushSync?: boolean) => void;
          };
        }
      ).pointLight;
      const notifySpy = vi.spyOn(pointLight, 'notifyPositionChanged');
      const beginBatchSpy = vi.spyOn(pointLight, 'beginBatch');
      const endBatchSpy = vi.spyOn(pointLight, 'endBatch');

      // Sub-4px but >= 0.5px height expansion on Card A shifts Card B down
      boxA = { left: 40, top: 60, width: 320, height: 102 };
      boxB = { left: 40, top: 182, width: 320, height: 90 };
      ro.trigger([{ target: cardA, width: 320, height: 102 }]);
      raf.flushAll();

      expect(beginBatchSpy).toHaveBeenCalled();
      expect(endBatchSpy).toHaveBeenCalled();
      // Broadcast sibling position invalidation (no specific el argument) must have fired
      expect(notifySpy).toHaveBeenCalledWith();
      expect(handleA.getDiagnostics().height).toBeCloseTo(102, 1);

      // Larger expand on Card A (+80px) also broadcasts sibling position invalidation
      notifySpy.mockClear();
      boxA = { left: 40, top: 60, width: 320, height: 182 };
      boxB = { left: 40, top: 262, width: 320, height: 90 };
      ro.trigger([{ target: cardA, width: 320, height: 182 }]);
      raf.flushAll();

      expect(notifySpy).toHaveBeenCalledWith();
      expect(handleA.getDiagnostics().height).toBeCloseTo(182, 1);

      // Width-only change updates Card A immediately without breaking Card B
      notifySpy.mockClear();
      boxA = { left: 40, top: 60, width: 380, height: 182 };
      ro.trigger([{ target: cardA, width: 380, height: 182 }]);
      raf.flushAll();
      expect(handleA.getDiagnostics().width).toBeCloseTo(380, 1);
      // Width-only change (deltaH = 0) does NOT need a full-document sibling position broadcast
      expect(notifySpy).not.toHaveBeenCalledWith();

      handleA.dispose();
      handleB.dispose();
      engine.dispose();
    });

    it('notifies sibling Tier-2 point-light positions on rAF-deferred (non-parametric) resize path as well', () => {
      const svg = new SvgGlassFilterEngine(document, { sdfMapMode: 'data-url' });

      const cardA = document.createElement('div');
      const cardB = document.createElement('div');
      document.body.append(cardA, cardB);

      let boxA: BoxSpec = { left: 20, top: 40, width: 220, height: 60 };
      let boxB: BoxSpec = { left: 20, top: 120, width: 220, height: 60 };
      mockLayoutBox(cardA, () => boxA);
      mockLayoutBox(cardB, () => boxB);

      // allowParametric: false forces the rAF-deferred pendingResizeRecords path
      const handleA = svg.attachSurface(cardA, {
        allowParametric: false,
      });
      const handleB = svg.attachSurface(cardB, {
        allowParametric: false,
      });

      const pointLight = (
        svg as unknown as {
          pointLight: { notifyPositionChanged: (el?: HTMLElement) => void };
        }
      ).pointLight;
      const notifySpy = vi.spyOn(pointLight, 'notifyPositionChanged');

      boxA = { left: 20, top: 40, width: 220, height: 96 };
      boxB = { left: 20, top: 156, width: 220, height: 60 };
      ro.trigger([{ target: cardA, width: 220, height: 96 }]);
      raf.flushAll();

      expect(handleA.getDiagnostics().height).toBeCloseTo(96, 1);
      expect(notifySpy).toHaveBeenCalledWith();

      handleA.dispose();
      handleB.dispose();
      svg.dispose();
    });

    it('cleanly unobserves resize listeners and releases batch hooks on detach and dispose (zero ghost callbacks)', () => {
      const engine = createSoftGlassEngine(document, { sdfMapMode: 'data-url' });

      const card = document.createElement('div');
      document.body.appendChild(card);
      let box: BoxSpec = { left: 10, top: 10, width: 280, height: 90 };
      mockLayoutBox(card, () => box);

      const handle = engine.attachSurface(card);
      expect(ro.isObserved(card)).toBe(true);

      // Detach single surface: must unobserve card immediately
      handle.dispose();
      expect(ro.isObserved(card)).toBe(false);

      // Firing resize after detach is a strict no-op
      box = { left: 10, top: 10, width: 340, height: 150 };
      expect(() => ro.trigger([{ target: card, width: 340, height: 150 }])).not.toThrow();
      expect(card.getAttribute('data-apogee-glass-attached')).toBeNull();

      // Dispose engine: releases batch hook and disconnects shared hub
      engine.dispose();
      expect(ro.activeInstances()).toBe(0);
      expect(ro.observedTargetCount()).toBe(0);

      // Calling notifySurfacePositionChanged after dispose is a safe no-op
      expect(() => engine.notifySurfacePositionChanged(card)).not.toThrow();
      expect(() => engine.notifySurfacePositionChanged()).not.toThrow();
    });
  });
});
