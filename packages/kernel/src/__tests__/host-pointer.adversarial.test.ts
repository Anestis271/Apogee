import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HostPointerHub,
  projectNativePointerToCss,
  type HostPointerSnapshot,
  type NativeHostPointerInput,
} from '@apogee/kernel';

function setViewportSize(width: number, height: number): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
  Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: width });
  Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: height });
}

function makeNativeInput(
  overrides?: Partial<NativeHostPointerInput>
): NativeHostPointerInput {
  return {
    inside: true,
    client_x_phys: 960,
    client_y_phys: 540,
    client_w_phys: 1920,
    client_h_phys: 1080,
    window_title: 'Apogee - Antigravity',
    ...overrides,
  };
}

function trackEventListeners(targets: readonly EventTarget[]) {
  const active: Array<{
    target: EventTarget;
    type: string;
    listener: EventListenerOrEventListenerObject;
    capture: boolean;
  }> = [];
  const addedTypes: Array<{ target: EventTarget; type: string; capture: boolean }> = [];
  const spies: Array<ReturnType<typeof vi.spyOn>> = [];

  const toCapture = (opts?: boolean | AddEventListenerOptions | EventListenerOptions): boolean =>
    typeof opts === 'boolean' ? opts : Boolean(opts?.capture);

  for (const target of targets) {
    const origAdd = target.addEventListener.bind(target);
    const origRemove = target.removeEventListener.bind(target);

    spies.push(
      vi
        .spyOn(target, 'addEventListener')
        .mockImplementation((type, listener, opts) => {
          const capture = toCapture(opts);
          addedTypes.push({ target, type, capture });
          if (listener) {
            active.push({ target, type, listener, capture });
          }
          return origAdd(type, listener, opts);
        })
    );

    spies.push(
      vi
        .spyOn(target, 'removeEventListener')
        .mockImplementation((type, listener, opts) => {
          const capture = toCapture(opts);
          const idx = active.findIndex(
            (e) =>
              e.target === target &&
              e.type === type &&
              e.listener === listener &&
              e.capture === capture
          );
          if (idx >= 0) {
            active.splice(idx, 1);
          }
          return origRemove(type, listener, opts);
        })
    );
  }

  return {
    active,
    addedTypes,
    restore() {
      for (const s of spies) s.mockRestore();
    },
  };
}

describe('HostPointerHub & projectNativePointerToCss — Adversarial Suite', () => {
  const activeHubs: HostPointerHub[] = [];
  let origTitle = '';

  const trackHub = (doc: Document = document): HostPointerHub => {
    const hub = new HostPointerHub(doc);
    activeHubs.push(hub);
    return hub;
  };

  beforeEach(() => {
    origTitle = document.title;
    document.title = 'Apogee - Antigravity';
    document.body.replaceChildren();
    setViewportSize(1280, 720);
  });

  afterEach(() => {
    for (const hub of activeHubs.splice(0)) {
      hub.dispose();
    }
    document.title = origTitle;
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  describe('1. projectNativePointerToCss coordinate scaling & malformed-input rejection', () => {
    it('projects physical coordinates to CSS viewport accurately across arbitrary DPI and Electron page zoom', () => {
      // 1.5x OS DPI * 1.25x Electron zoom => 1.875 effective DPR: 1875x1125 phys -> 1000x600 CSS
      const scaled = projectNativePointerToCss(
        {
          inside: true,
          client_x_phys: 937.5,
          client_y_phys: 562.5,
          client_w_phys: 1875,
          client_h_phys: 1125,
        },
        1000,
        600
      );
      expect(scaled.inside).toBe(true);
      expect(scaled.x).toBeCloseTo(500, 6);
      expect(scaled.y).toBeCloseTo(300, 6);

      // Exact top-left (0, 0) and bottom-right (w-1, h-1) at 2x Retina DPI
      const origin = projectNativePointerToCss(
        makeNativeInput({ client_x_phys: 0, client_y_phys: 0, client_w_phys: 2560, client_h_phys: 1440 }),
        1280,
        720
      );
      expect(origin).toEqual({ x: 0, y: 0, inside: true });

      const bottomRight = projectNativePointerToCss(
        makeNativeInput({
          client_x_phys: 2559,
          client_y_phys: 1439,
          client_w_phys: 2560,
          client_h_phys: 1440,
        }),
        1280,
        720
      );
      expect(bottomRight.inside).toBe(true);
      expect(bottomRight.x).toBeCloseTo((2559 / 2560) * 1280, 6);
      expect(bottomRight.y).toBeCloseTo((1439 / 1440) * 720, 6);
      expect(bottomRight.x).toBeLessThan(1280);
      expect(bottomRight.y).toBeLessThan(720);

      // 80% zoomed-out Electron viewport (effective DPR 0.8: physical smaller than CSS viewport!)
      const zoomedOut = projectNativePointerToCss(
        makeNativeInput({
          client_x_phys: 400,
          client_y_phys: 300,
          client_w_phys: 800,
          client_h_phys: 600,
        }),
        1000,
        750
      );
      expect(zoomedOut.inside).toBe(true);
      expect(zoomedOut.x).toBeCloseTo(500, 6);
      expect(zoomedOut.y).toBeCloseTo(375, 6);
    });

    it('rejects inside:false, NaN/±Infinity, non-positive client/viewport dimensions, and out-of-bounds coords', () => {
      const rejectedCases: Array<[string, NativeHostPointerInput, number, number]> = [
        ['inside: false', makeNativeInput({ inside: false }), 1280, 720],
        ['NaN client_x', makeNativeInput({ client_x_phys: Number.NaN }), 1280, 720],
        ['NaN client_y', makeNativeInput({ client_y_phys: Number.NaN }), 1280, 720],
        ['+Inf client_x', makeNativeInput({ client_x_phys: Number.POSITIVE_INFINITY }), 1280, 720],
        ['-Inf client_y', makeNativeInput({ client_y_phys: Number.NEGATIVE_INFINITY }), 1280, 720],
        ['NaN client_w', makeNativeInput({ client_w_phys: Number.NaN }), 1280, 720],
        ['+Inf client_h', makeNativeInput({ client_h_phys: Number.POSITIVE_INFINITY }), 1280, 720],
        ['NaN vw', makeNativeInput(), Number.NaN, 720],
        ['-Inf vh', makeNativeInput(), 1280, Number.NEGATIVE_INFINITY],
        ['zero client_w', makeNativeInput({ client_w_phys: 0 }), 1280, 720],
        ['negative client_w', makeNativeInput({ client_w_phys: -1920 }), 1280, 720],
        ['zero client_h', makeNativeInput({ client_h_phys: 0 }), 1280, 720],
        ['negative client_h', makeNativeInput({ client_h_phys: -1080 }), 1280, 720],
        ['zero vw', makeNativeInput(), 0, 720],
        ['negative vw', makeNativeInput(), -1280, 720],
        ['zero vh', makeNativeInput(), 1280, 0],
        ['negative vh', makeNativeInput(), 1280, -720],
        ['negative client_x (-1)', makeNativeInput({ client_x_phys: -1 }), 1280, 720],
        ['negative client_y (-0.01)', makeNativeInput({ client_y_phys: -0.01 }), 1280, 720],
        ['client_x === client_w', makeNativeInput({ client_x_phys: 1920 }), 1280, 720],
        ['client_y === client_h', makeNativeInput({ client_y_phys: 1080 }), 1280, 720],
        ['client_x > client_w', makeNativeInput({ client_x_phys: 5000 }), 1280, 720],
        ['client_y > client_h', makeNativeInput({ client_y_phys: 5000 }), 1280, 720],
      ];

      for (const [label, input, vw, vh] of rejectedCases) {
        expect(projectNativePointerToCss(input, vw, vh), `case: ${label}`).toEqual({
          x: 0,
          y: 0,
          inside: false,
        });
      }
    });
  });

  describe('2. Capture-phase DOM immunity & window.blur non-extinction', () => {
    it('captures DOM pointermove in capture phase even when host widgets call stopPropagation/stopImmediatePropagation, and ignores non-finite coords', () => {
      const tracker = trackEventListeners([document, document.documentElement, window]);
      try {
        const hub = trackHub();
        const pmReg = tracker.addedTypes.find(
          (e) => e.target === document && e.type === 'pointermove'
        );
        expect(pmReg, 'pointermove must be registered on document').toBeDefined();
        expect(pmReg!.capture, 'pointermove must use capture: true').toBe(true);

        // Must NEVER register a window blur listener
        expect(tracker.addedTypes.some((e) => e.type === 'blur')).toBe(false);

        const widget = document.createElement('div');
        widget.addEventListener('pointermove', (ev) => {
          ev.stopPropagation();
          ev.stopImmediatePropagation();
        });
        document.body.appendChild(widget);

        const snaps: HostPointerSnapshot[] = [];
        hub.subscribe((s) => snaps.push(s));

        widget.dispatchEvent(
          new PointerEvent('pointermove', {
            clientX: 342,
            clientY: 218,
            bubbles: true,
            composed: true,
          })
        );

        expect(snaps).toHaveLength(1);
        expect(snaps[0]).toEqual({
          x: 342,
          y: 218,
          inside: true,
          source: 'dom',
          nativeActive: false,
        });

        // Non-finite DOM coordinates must be ignored without corrupting state
        const badMove = new PointerEvent('pointermove', { bubbles: true });
        Object.defineProperty(badMove, 'clientX', { value: Number.NaN });
        Object.defineProperty(badMove, 'clientY', { value: Number.POSITIVE_INFINITY });
        widget.dispatchEvent(badMove);

        expect(snaps).toHaveLength(1);
        expect(hub.state).toEqual(snaps[0]);
      } finally {
        tracker.restore();
      }
    });

    it('NEVER extinguishes hover on window.blur or internal mouseout (relatedTarget !== null), while DOM pointerleave/mouseout(null) exit when native is inactive', () => {
      const hub = trackHub();
      const snaps: HostPointerSnapshot[] = [];
      hub.subscribe((s) => snaps.push(s));

      document.dispatchEvent(new PointerEvent('pointermove', { clientX: 400, clientY: 300 }));
      expect(hub.state.inside).toBe(true);

      // window.blur MUST NEVER extinguish hover
      window.dispatchEvent(new Event('blur'));
      expect(hub.state.inside).toBe(true);
      expect(snaps).toHaveLength(1);

      // Internal mouseout between child elements MUST NOT extinguish hover
      const sibling = document.createElement('div');
      document.body.appendChild(sibling);
      window.dispatchEvent(new MouseEvent('mouseout', { relatedTarget: sibling }));
      expect(hub.state.inside).toBe(true);
      expect(snaps).toHaveLength(1);

      // Without native stream active, real DOM pointerleave DOES exit
      document.documentElement.dispatchEvent(new PointerEvent('pointerleave'));
      expect(hub.state.inside).toBe(false);
      expect(hub.state.source).toBe('dom');
      expect(snaps).toHaveLength(2);

      // Re-enter via pointerenter, verify window.mouseout(relatedTarget: null) exits when native inactive
      document.documentElement.dispatchEvent(
        new PointerEvent('pointerenter', { clientX: 120, clientY: 80 })
      );
      expect(hub.state.inside).toBe(true);
      window.dispatchEvent(new MouseEvent('mouseout', { relatedTarget: null }));
      expect(hub.state.inside).toBe(false);
    });
  });

  describe('3. Blind-spot suppression, immediate native handoff & 24ms DOM quiet takeover', () => {
    it('suppresses false DOM pointerleave & window.mouseout(null) while nativeActive && lastNativeInside and hands off immediately without waiting 24ms', () => {
      let fakeNow = 1000;
      vi.spyOn(performance, 'now').mockImplementation(() => fakeNow);

      const hub = trackHub();
      const snaps: HostPointerSnapshot[] = [];
      hub.subscribe((s) => snaps.push(s));

      // Establish active native stream confirming cursor inside window + fresh DOM pointermove
      hub.setNativePointer(
        makeNativeInput({ client_x_phys: 600, client_y_phys: 400, client_w_phys: 1280, client_h_phys: 720 })
      );
      expect(hub.state).toEqual({
        x: 600,
        y: 400,
        inside: true,
        source: 'native',
        nativeActive: true,
      });

      fakeNow = 1010;
      document.dispatchEvent(new PointerEvent('pointermove', { clientX: 602, clientY: 400 }));
      expect(hub.state.source).toBe('dom');
      expect(hub.state.inside).toBe(true);

      // 1. Cross into `-webkit-app-region: drag` / OOPIF iframe -> false DOM pointerleave only 4ms later
      fakeNow = 1014;
      const countBeforeLeave = snaps.length;
      document.documentElement.dispatchEvent(new PointerEvent('pointerleave'));
      expect(hub.state.inside, 'false pointerleave in blind spot MUST NOT extinguish hover').toBe(true);
      expect(snaps.length).toBe(countBeforeLeave);

      // Next native sample arrives at +6ms (well under 24ms quiet window!) -> MUST hand off immediately!
      fakeNow = 1016;
      hub.setNativePointer(
        makeNativeInput({ client_x_phys: 650, client_y_phys: 18, client_w_phys: 1280, client_h_phys: 720 })
      );
      expect(hub.state).toEqual({
        x: 650,
        y: 18,
        inside: true,
        source: 'native',
        nativeActive: true,
      });

      // 2. Return to normal DOM, then trigger false window.mouseout(relatedTarget: null) 3ms later
      fakeNow = 1020;
      document.dispatchEvent(new PointerEvent('pointermove', { clientX: 700, clientY: 200 }));
      expect(hub.state.source).toBe('dom');

      fakeNow = 1023;
      const countBeforeMouseOut = snaps.length;
      window.dispatchEvent(new MouseEvent('mouseout', { relatedTarget: null }));
      expect(hub.state.inside, 'false mouseout(null) in blind spot MUST NOT extinguish hover').toBe(true);
      expect(snaps.length).toBe(countBeforeMouseOut);

      // Immediate native handoff at +5ms (< 24ms!)
      fakeNow = 1025;
      hub.setNativePointer(
        makeNativeInput({ client_x_phys: 950, client_y_phys: 260, client_w_phys: 1280, client_h_phys: 720 })
      );
      expect(hub.state).toEqual({
        x: 950,
        y: 260,
        inside: true,
        source: 'native',
        nativeActive: true,
      });

      // window.blur while hovering in Built-in Browser WebContentsView MUST NOT extinguish hover
      window.dispatchEvent(new Event('blur'));
      expect(hub.state.inside).toBe(true);
    });

    it('hands over seamlessly to native after >= 24ms DOM quiet window even when no pointerleave occurs, while preserving DOM dominance below 24ms', () => {
      let fakeNow = 5000;
      vi.spyOn(performance, 'now').mockImplementation(() => fakeNow);

      const hub = trackHub();
      const snaps: HostPointerSnapshot[] = [];
      hub.subscribe((s) => snaps.push(s));

      // Fresh DOM move at t = 5000
      document.dispatchEvent(new PointerEvent('pointermove', { clientX: 300, clientY: 200 }));
      expect(hub.state).toEqual({
        x: 300,
        y: 200,
        inside: true,
        source: 'dom',
        nativeActive: false,
      });

      // Native sample at +10ms (< 24ms): DOM stays dominant, nativeActive flips true silently
      fakeNow = 5010;
      hub.setNativePointer(
        makeNativeInput({ client_x_phys: 350, client_y_phys: 210, client_w_phys: 1280, client_h_phys: 720 })
      );
      expect(hub.state).toEqual({
        x: 300,
        y: 200,
        inside: true,
        source: 'dom',
        nativeActive: true,
      });
      expect(snaps).toHaveLength(1);

      // Native sample at +23.9ms (< 24ms): still suppressed by DOM dominance
      fakeNow = 5023.9;
      hub.setNativePointer(
        makeNativeInput({ client_x_phys: 410, client_y_phys: 220, client_w_phys: 1280, client_h_phys: 720 })
      );
      expect(hub.state.x).toBe(300);
      expect(hub.state.source).toBe('dom');
      expect(snaps).toHaveLength(1);

      // Native sample at exact +24ms (>= 24ms) with NO pointerleave -> seamless native takeover!
      fakeNow = 5024;
      hub.setNativePointer(
        makeNativeInput({ client_x_phys: 460, client_y_phys: 240, client_w_phys: 1280, client_h_phys: 720 })
      );
      expect(hub.state).toEqual({
        x: 460,
        y: 240,
        inside: true,
        source: 'native',
        nativeActive: true,
      });
      expect(snaps).toHaveLength(2);
    });
  });

  describe('4. Multi-window isolation, clean exit & sample deduplication', () => {
    it('rejects native inside:true samples from other windows (extinguishing hover if active) while matching ellipsis-truncated and blank titles', () => {
      document.title = 'WebGL2 vs WebGPU Comparison - Apogee - Antigravity';
      const hub = trackHub();
      const snaps: HostPointerSnapshot[] = [];
      hub.subscribe((s) => snaps.push(s));

      // Matching exact title -> accepted
      hub.setNativePointer(
        makeNativeInput({
          client_x_phys: 200,
          client_y_phys: 100,
          client_w_phys: 1280,
          client_h_phys: 720,
          window_title: 'WebGL2 vs WebGPU Comparison - Apogee - Antigravity',
        })
      );
      expect(hub.state.inside).toBe(true);
      expect(hub.state.x).toBeCloseTo(200, 4);

      // Matching ellipsis-truncated native title (ASCII '...' and Unicode '…') -> accepted
      hub.setNativePointer(
        makeNativeInput({
          client_x_phys: 300,
          client_y_phys: 150,
          client_w_phys: 1280,
          client_h_phys: 720,
          window_title: 'WebGL2 vs WebGPU Comparis...',
        })
      );
      expect(hub.state.inside).toBe(true);
      expect(hub.state.x).toBeCloseTo(300, 4);

      hub.setNativePointer(
        makeNativeInput({
          client_x_phys: 350,
          client_y_phys: 160,
          client_w_phys: 1280,
          client_h_phys: 720,
          window_title: 'WebGL2 vs WebGPU Comparis\u2026',
        })
      );
      expect(hub.state.inside).toBe(true);
      expect(hub.state.x).toBeCloseTo(350, 4);

      // Foreign Antigravity window or detached DevTools -> rejected as inside: false for THIS window!
      hub.setNativePointer(
        makeNativeInput({
          client_x_phys: 500,
          client_y_phys: 300,
          client_w_phys: 1280,
          client_h_phys: 720,
          window_title: 'AnotherRepo - Antigravity',
        })
      );
      expect(hub.state.inside).toBe(false);
      expect(hub.state.source).toBe('native');

      // Subsequent foreign-window samples do NOT falsely re-enter or duplicate outside notifications
      const countAfterForeign = snaps.length;
      hub.setNativePointer(
        makeNativeInput({
          client_x_phys: 520,
          client_y_phys: 310,
          client_w_phys: 1280,
          client_h_phys: 720,
          window_title: 'DevTools - localhost:9222',
        })
      );
      expect(hub.state.inside).toBe(false);
      expect(snaps.length).toBe(countAfterForeign);

      // Missing / null / whitespace-only window_title falls open when OS title is unavailable
      for (const [idx, title] of [undefined, null, '', '   '].entries()) {
        hub.setNativePointer(
          makeNativeInput({
            client_x_phys: 400 + idx * 10,
            client_y_phys: 200,
            client_w_phys: 1280,
            client_h_phys: 720,
            window_title: title,
          })
        );
        expect(hub.state.inside, `blank window_title=${String(title)} must be allowed`).toBe(true);
      }

      // Empty document.title also permits native samples
      document.title = '   ';
      hub.setNativePointer(
        makeNativeInput({
          client_x_phys: 600,
          client_y_phys: 250,
          client_w_phys: 1280,
          client_h_phys: 720,
          window_title: 'Any Window Title',
        })
      );
      expect(hub.state.inside).toBe(true);
    });

    it('exits cleanly on native inside:false and deduplicates repeated identical outside and sub-epsilon coordinate samples', () => {
      const hub = trackHub();
      const snaps: HostPointerSnapshot[] = [];
      hub.subscribe((s) => snaps.push(s));

      // Repeated outside samples when already outside emit ZERO notifications (while recording nativeActive)
      hub.setNativePointer(makeNativeInput({ inside: false }));
      hub.setNativePointer(makeNativeInput({ inside: false }));
      expect(snaps).toHaveLength(0);
      expect(hub.state.inside).toBe(false);
      expect(hub.state.nativeActive).toBe(true);

      // Enter at (500, 300)
      hub.setNativePointer(
        makeNativeInput({ client_x_phys: 500, client_y_phys: 300, client_w_phys: 1280, client_h_phys: 720 })
      );
      expect(snaps).toHaveLength(1);

      // Identical & sub-epsilon (< 0.01px) coordinates MUST be deduplicated
      hub.setNativePointer(
        makeNativeInput({ client_x_phys: 500, client_y_phys: 300, client_w_phys: 1280, client_h_phys: 720 })
      );
      hub.setNativePointer(
        makeNativeInput({ client_x_phys: 500.005, client_y_phys: 300.004, client_w_phys: 1280, client_h_phys: 720 })
      );
      expect(snaps).toHaveLength(1);

      // Movement >= 0.01px emits cleanly
      hub.setNativePointer(
        makeNativeInput({ client_x_phys: 500.05, client_y_phys: 300, client_w_phys: 1280, client_h_phys: 720 })
      );
      expect(snaps).toHaveLength(2);

      // Native exit emits ONCE; repeated outside samples are deduplicated
      hub.setNativePointer(makeNativeInput({ inside: false }));
      hub.setNativePointer(makeNativeInput({ inside: false }));
      document.documentElement.dispatchEvent(new PointerEvent('pointerleave'));
      expect(snaps).toHaveLength(3);
      expect(snaps[2].inside).toBe(false);
      expect(snaps[2].source).toBe('native');
    });
  });

  describe('5. Subscriber isolation, AbortSignal & zero-residue dispose()', () => {
    it('isolates throwing subscribers, honors AbortSignal & manual unsubscribe, and detaches 100% of DOM listeners on dispose()', () => {
      const tracker = trackEventListeners([document, document.documentElement, window]);
      try {
        const hub = trackHub();
        expect(tracker.active.length).toBeGreaterThanOrEqual(4);

        const goodCalls: HostPointerSnapshot[] = [];
        const abortedCalls: HostPointerSnapshot[] = [];
        const preAbortedCalls: HostPointerSnapshot[] = [];

        const throwingSub = vi.fn(() => {
          throw new Error('poisoned plugin subscriber');
        });
        const ac = new AbortController();
        const preAborted = new AbortController();
        preAborted.abort();

        hub.subscribe(throwingSub);
        const unsubGood = hub.subscribe((s) => goodCalls.push(s));
        hub.subscribe((s) => abortedCalls.push(s), ac.signal);
        hub.subscribe((s) => preAbortedCalls.push(s), preAborted.signal);

        expect(() => {
          document.dispatchEvent(new PointerEvent('pointermove', { clientX: 111, clientY: 222 }));
        }).not.toThrow();

        expect(throwingSub).toHaveBeenCalledTimes(1);
        expect(goodCalls).toHaveLength(1);
        expect(abortedCalls).toHaveLength(1);
        expect(preAbortedCalls).toHaveLength(0);

        // Abort signal unsubscribes only its listener
        ac.abort();
        document.dispatchEvent(new PointerEvent('pointermove', { clientX: 333, clientY: 444 }));
        expect(goodCalls).toHaveLength(2);
        expect(abortedCalls).toHaveLength(1);

        // Manual unsubscribe is idempotent
        unsubGood();
        unsubGood();
        document.dispatchEvent(new PointerEvent('pointermove', { clientX: 555, clientY: 666 }));
        expect(goodCalls).toHaveLength(2);

        // dispose() MUST detach every single DOM listener with zero residue
        const lateSub = vi.fn();
        hub.subscribe(lateSub);
        hub.dispose();
        expect(tracker.active, 'dispose() must remove 100% of DOM/window listeners').toHaveLength(0);

        // Idempotent second dispose + post-dispose mutations/events are completely inert
        expect(() => hub.dispose()).not.toThrow();
        const postDisposeSub = vi.fn();
        hub.subscribe(postDisposeSub);
        document.dispatchEvent(new PointerEvent('pointermove', { clientX: 777, clientY: 888 }));
        document.documentElement.dispatchEvent(new PointerEvent('pointerenter', { clientX: 10, clientY: 10 }));
        document.documentElement.dispatchEvent(new PointerEvent('pointerleave'));
        window.dispatchEvent(new MouseEvent('mouseout', { relatedTarget: null }));
        hub.setNativePointer(makeNativeInput({ client_x_phys: 100, client_y_phys: 100 }));

        expect(lateSub).not.toHaveBeenCalled();
        expect(postDisposeSub).not.toHaveBeenCalled();
      } finally {
        tracker.restore();
      }
    });
  });
});
