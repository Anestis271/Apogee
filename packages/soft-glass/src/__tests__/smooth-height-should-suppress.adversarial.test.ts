import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachSmoothHeight } from '../smooth-height';

function mockLayoutBox(el: HTMLElement, box: { width: number; height: number }): void {
  Object.defineProperty(el, 'offsetWidth', { configurable: true, get: () => box.width });
  Object.defineProperty(el, 'offsetHeight', { configurable: true, get: () => box.height });
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      top: 0,
      left: 0,
      width: box.width,
      height: box.height,
      right: box.width,
      bottom: box.height,
      x: 0,
      y: 0,
      toJSON: () => box,
    }),
  });
}

describe('Phase 2A Adversarial (A-3): SmoothHeightOptions.shouldSuppress decoupling', () => {
  const origWinRO = window.ResizeObserver;
  const origGlobalRO = globalThis.ResizeObserver;
  const origElemAnimate = Element.prototype.animate;
  const origHtmlAnimate = HTMLElement.prototype.animate;

  let roInstances: Array<{ cb: ResizeObserverCallback; targets: Set<Element> }> = [];
  let animateCalls: Array<{ target: Element; keyframes: Keyframe[] | PropertyIndexedKeyframes | null }> = [];

  const triggerResize = (el: HTMLElement, width: number, height: number) => {
    mockLayoutBox(el, { width, height });
    const entry = {
      target: el,
      borderBoxSize: [{ inlineSize: width, blockSize: height }],
      contentBoxSize: [{ inlineSize: width, blockSize: height }],
      contentRect: { width, height, top: 0, left: 0, right: width, bottom: height, x: 0, y: 0 },
    } as unknown as ResizeObserverEntry;
    for (const inst of Array.from(roInstances)) {
      if (inst.targets.has(el)) {
        inst.cb([entry], {} as ResizeObserver);
      }
    }
  };

  beforeEach(() => {
    document.body.replaceChildren();
    roInstances = [];
    animateCalls = [];

    class FakeRO {
      private readonly rec: { cb: ResizeObserverCallback; targets: Set<Element> };
      constructor(cb: ResizeObserverCallback) {
        this.rec = { cb, targets: new Set<Element>() };
        roInstances.push(this.rec);
      }
      observe(t: Element) {
        this.rec.targets.add(t);
      }
      unobserve(t: Element) {
        this.rec.targets.delete(t);
      }
      disconnect() {
        this.rec.targets.clear();
      }
    }

    const fakeAnimate = vi.fn(function (
      this: Element,
      keyframes: Keyframe[] | PropertyIndexedKeyframes | null
    ) {
      animateCalls.push({ target: this, keyframes });
      return {
        playState: 'running',
        cancel: vi.fn(),
        finish: vi.fn(),
        onfinish: null,
        oncancel: null,
        finished: Promise.resolve(),
      } as unknown as Animation;
    });

    window.ResizeObserver = FakeRO as unknown as typeof ResizeObserver;
    globalThis.ResizeObserver = FakeRO as unknown as typeof ResizeObserver;
    Element.prototype.animate = fakeAnimate as typeof Element.prototype.animate;
    if (Object.prototype.hasOwnProperty.call(HTMLElement.prototype, 'animate')) {
      HTMLElement.prototype.animate = fakeAnimate as typeof HTMLElement.prototype.animate;
    }
  });

  afterEach(() => {
    window.ResizeObserver = origWinRO;
    globalThis.ResizeObserver = origGlobalRO;
    Element.prototype.animate = origElemAnimate;
    HTMLElement.prototype.animate = origHtmlAnimate;
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('delegates suppression exclusively to injected shouldSuppress predicate without reading hardcoded Base UI or plugin attributes', () => {
    const wrapper = document.createElement('div');
    // Plant BOTH Base UI and plugin attributes that the legacy hardcoded check would have suppressed on!
    wrapper.setAttribute('data-starting-style', '');
    wrapper.setAttribute('data-apogee-popup-phase', 'starting');
    const el = document.createElement('div');
    mockLayoutBox(el, { width: 320, height: 100 });
    wrapper.appendChild(el);
    document.body.appendChild(wrapper);

    let suppressed = true;
    const predicateCalls: HTMLElement[] = [];
    const handle = attachSmoothHeight(el, {
      shouldSuppress: (target) => {
        predicateCalls.push(target);
        return suppressed;
      },
    });

    try {
      // 1. Predicate returns true -> suppresses animation even if attributes are removed
      wrapper.removeAttribute('data-starting-style');
      wrapper.removeAttribute('data-apogee-popup-phase');
      triggerResize(el, 320, 180);
      expect(animateCalls).toHaveLength(0);
      expect(handle.isAnimating()).toBe(false);
      expect(predicateCalls).toContain(el);

      // 2. Predicate returns false -> ANIMATES even when Base UI & plugin attributes are present!
      wrapper.setAttribute('data-starting-style', '');
      wrapper.setAttribute('data-ending-style', '');
      wrapper.setAttribute('data-apogee-popup-phase', 'ending');
      suppressed = false;
      triggerResize(el, 320, 260);
      expect(animateCalls).toHaveLength(1);
      expect(handle.isAnimating()).toBe(true);
      expect(animateCalls[0].keyframes).toEqual([{ height: '180px' }, { height: '260px' }]);
    } finally {
      handle.dispose();
    }
  });

  it('honors injected shouldSuppress during initialHeightPx mount seed glide', () => {
    const el = document.createElement('div');
    mockLayoutBox(el, { width: 320, height: 220 });
    document.body.appendChild(el);

    const suppressedHandle = attachSmoothHeight(el, {
      initialHeightPx: 100,
      initialWidthPx: 320,
      shouldSuppress: () => true,
    });
    expect(suppressedHandle.isAnimating()).toBe(false);
    expect(animateCalls).toHaveLength(0);
    suppressedHandle.dispose();

    // Now inject shouldSuppress -> false even while element carries data-starting-style -> glides!
    el.setAttribute('data-starting-style', '');
    const allowedHandle = attachSmoothHeight(el, {
      initialHeightPx: 100,
      initialWidthPx: 320,
      shouldSuppress: () => false,
    });
    expect(allowedHandle.isAnimating()).toBe(true);
    expect(animateCalls).toHaveLength(1);
    allowedHandle.dispose();
  });
});
