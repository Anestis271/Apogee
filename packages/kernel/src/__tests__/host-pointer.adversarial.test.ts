import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HostPointerHub,
  SUBPANEL_POINTER_BRIDGE_TYPE,
  installSubPanelPointerBridgeListener,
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

  describe('6. Sub-Panel Pointer Bridge (SUBPANEL_POINTER_BRIDGE_TYPE, setBridgedPointer & installSubPanelPointerBridgeListener)', () => {
    function makeMessageEvent(data: unknown, source: unknown): MessageEvent {
      const ev = new MessageEvent('message', { data });
      Object.defineProperty(ev, 'source', { configurable: true, value: source });
      return ev;
    }

    function makeFakeWindow(parentMode: 'distinct' | 'self' | 'null') {
      const target = new EventTarget();
      let addCount = 0;
      let removeCount = 0;
      const origAdd = target.addEventListener.bind(target);
      const origRemove = target.removeEventListener.bind(target);

      const fakeParent = parentMode === 'distinct' ? ({ name: 'parent-workbench' } as unknown as Window) : null;
      const win = target as unknown as Window;
      Object.defineProperty(win, 'parent', {
        configurable: true,
        get: () => (parentMode === 'self' ? win : fakeParent),
      });

      vi.spyOn(target, 'addEventListener').mockImplementation((type, listener, options) => {
        addCount += 1;
        return origAdd(type, listener, options);
      });
      vi.spyOn(target, 'removeEventListener').mockImplementation((type, listener, options) => {
        removeCount += 1;
        return origRemove(type, listener, options);
      });

      return {
        win,
        parent: parentMode === 'self' ? win : fakeParent,
        getAddCount: () => addCount,
        getRemoveCount: () => removeCount,
        dispatch(ev: MessageEvent) {
          target.dispatchEvent(ev);
        },
      };
    }

    it('exposes canonical bridge message type and strictly enforces ev.source === win.parent authentication (including rejecting self/null/sibling/top-level sources)', () => {
      expect(SUBPANEL_POINTER_BRIDGE_TYPE).toBe('apogee:subpanel-pointer');
      const hub = trackHub();
      expect(hub.bridgeMessageType).toBe('apogee:subpanel-pointer');

      const snaps: HostPointerSnapshot[] = [];
      hub.subscribe((s) => snaps.push(s));

      const fw = makeFakeWindow('distinct');
      const siblingWin = { name: 'unrelated-sibling-iframe' } as unknown as Window;
      const ac = new AbortController();
      installSubPanelPointerBridgeListener(hub, fw.win, ac.signal);

      // 1. Spoofed ev.source values MUST ALL be rejected even with otherwise valid payload
      const validPayload = {
        type: SUBPANEL_POINTER_BRIDGE_TYPE,
        x: 120,
        y: 85,
        inside: true,
      };
      for (const spoofedSource of [null, undefined, fw.win, siblingWin, {}, window]) {
        fw.dispatch(makeMessageEvent(validPayload, spoofedSource));
      }
      expect(snaps).toHaveLength(0);
      expect(hub.state).toEqual({
        x: 0,
        y: 0,
        inside: false,
        source: 'none',
        nativeActive: false,
      });

      // 2. Top-level window (win.parent === win): self-posted MessageEvent MUST ALSO be rejected!
      const selfHub = trackHub();
      const selfSnaps: HostPointerSnapshot[] = [];
      selfHub.subscribe((s) => selfSnaps.push(s));
      const selfWin = makeFakeWindow('self');
      const acSelf = new AbortController();
      installSubPanelPointerBridgeListener(selfHub, selfWin.win, acSelf.signal);
      selfWin.dispatch(makeMessageEvent(validPayload, selfWin.win));
      selfWin.dispatch(makeMessageEvent(validPayload, null));
      expect(selfSnaps).toHaveLength(0);
      expect(selfHub.state).toEqual({
        x: 0,
        y: 0,
        inside: false,
        source: 'none',
        nativeActive: false,
      });

      // 3. Null parent window: rejects null source too
      const nullParentWin = makeFakeWindow('null');
      const acNull = new AbortController();
      installSubPanelPointerBridgeListener(selfHub, nullParentWin.win, acNull.signal);
      nullParentWin.dispatch(makeMessageEvent(validPayload, null));
      expect(selfSnaps).toHaveLength(0);
      expect(selfHub.state.nativeActive).toBe(false);

      ac.abort();
      acSelf.abort();
      acNull.abort();
    });

    it('rejects malformed payloads (wrong type, missing/non-finite x/y, non-boolean inside, null/primitive data) without mutating nativeActive or extinguishing active DOM hover', () => {
      const hub = trackHub();
      const snaps: HostPointerSnapshot[] = [];
      hub.subscribe((s) => snaps.push(s));

      const fw = makeFakeWindow('distinct');
      const ac = new AbortController();
      installSubPanelPointerBridgeListener(hub, fw.win, ac.signal);

      const malformedCases: Array<[string, unknown]> = [
        ['null', null],
        ['undefined', undefined],
        ['string primitive', 'apogee:subpanel-pointer'],
        ['number primitive', 42],
        ['boolean true', true],
        ['boolean false', false],
        ['array', []],
        ['empty object', {}],
        ['wrong type', { type: 'apogee:other', x: 10, y: 20, inside: true }],
        ['trailing space type', { type: 'apogee:subpanel-pointer ', x: 10, y: 20, inside: true }],
        ['uppercase type', { type: 'APOGEE:SUBPANEL-POINTER', x: 10, y: 20, inside: true }],
        ['numeric type', { type: 123, x: 10, y: 20, inside: true }],
        ['missing type', { x: 10, y: 20, inside: true }],
        ['NaN x', { type: SUBPANEL_POINTER_BRIDGE_TYPE, x: Number.NaN, y: 20, inside: true }],
        ['NaN y', { type: SUBPANEL_POINTER_BRIDGE_TYPE, x: 10, y: Number.NaN, inside: true }],
        ['+Inf x', { type: SUBPANEL_POINTER_BRIDGE_TYPE, x: Number.POSITIVE_INFINITY, y: 20, inside: true }],
        ['-Inf y', { type: SUBPANEL_POINTER_BRIDGE_TYPE, x: 10, y: Number.NEGATIVE_INFINITY, inside: true }],
        ['string x', { type: SUBPANEL_POINTER_BRIDGE_TYPE, x: '10', y: 20, inside: true }],
        ['string y', { type: SUBPANEL_POINTER_BRIDGE_TYPE, x: 10, y: '20', inside: true }],
        ['missing x', { type: SUBPANEL_POINTER_BRIDGE_TYPE, y: 20, inside: true }],
        ['missing y', { type: SUBPANEL_POINTER_BRIDGE_TYPE, x: 10, inside: true }],
        ['numeric inside 1', { type: SUBPANEL_POINTER_BRIDGE_TYPE, x: 10, y: 20, inside: 1 }],
        ['numeric inside 0', { type: SUBPANEL_POINTER_BRIDGE_TYPE, x: 10, y: 20, inside: 0 }],
        ['string inside', { type: SUBPANEL_POINTER_BRIDGE_TYPE, x: 10, y: 20, inside: 'true' }],
        ['null inside', { type: SUBPANEL_POINTER_BRIDGE_TYPE, x: 10, y: 20, inside: null }],
        ['missing inside', { type: SUBPANEL_POINTER_BRIDGE_TYPE, x: 10, y: 20 }],
      ];

      const leakedCases: string[] = [];
      for (const [label, payload] of malformedCases) {
        const caseHub = trackHub();
        const caseSnaps: HostPointerSnapshot[] = [];
        caseHub.subscribe((s) => caseSnaps.push(s));
        const caseFw = makeFakeWindow('distinct');
        const caseAc = new AbortController();
        installSubPanelPointerBridgeListener(caseHub, caseFw.win, caseAc.signal);

        // Establish active local DOM hover first so we prove malformed payloads cannot extinguish it!
        document.dispatchEvent(new PointerEvent('pointermove', { clientX: 77, clientY: 99 }));
        const beforeCount = caseSnaps.length;

        caseFw.dispatch(makeMessageEvent(payload, caseFw.parent));
        if (
          caseSnaps.length !== beforeCount ||
          caseHub.state.nativeActive !== false ||
          caseHub.state.inside !== true ||
          caseHub.state.source !== 'dom'
        ) {
          leakedCases.push(label);
        }
        caseAc.abort();
        caseHub.dispose();
      }

      ac.abort();
      expect(leakedCases, 'malformed payloads MUST be rejected cleanly before touching hub').toEqual([]);
    });

    it('accepts negative cross-divider coordinates, preserves DOM dominance during recent local pointermove, hands off cleanly on stale/exited DOM, and exits cleanly on parent inside:false', () => {
      let fakeNow = 2000;
      vi.spyOn(performance, 'now').mockImplementation(() => fakeNow);

      const hub = trackHub();
      const snaps: HostPointerSnapshot[] = [];
      hub.subscribe((s) => snaps.push(s));

      const fw = makeFakeWindow('distinct');
      const ac = new AbortController();
      installSubPanelPointerBridgeListener(hub, fw.win, ac.signal);

      // 1. Negative cross-divider coordinates (cursor in primary workbench to left/top of sub-panel iframe)
      fw.dispatch(
        makeMessageEvent(
          { type: SUBPANEL_POINTER_BRIDGE_TYPE, x: -48.5, y: 210, inside: true },
          fw.parent
        )
      );
      expect(hub.state).toEqual({
        x: -48.5,
        y: 210,
        inside: true,
        source: 'native',
        nativeActive: true,
      });
      expect(snaps).toHaveLength(1);

      fw.dispatch(
        makeMessageEvent(
          { type: SUBPANEL_POINTER_BRIDGE_TYPE, x: 120, y: -36.25, inside: true },
          fw.parent
        )
      );
      expect(hub.state).toEqual({
        x: 120,
        y: -36.25,
        inside: true,
        source: 'native',
        nativeActive: true,
      });
      expect(snaps).toHaveLength(2);

      // Sub-epsilon (< 0.01px) duplicate bridged coords are deduplicated
      fw.dispatch(
        makeMessageEvent(
          { type: SUBPANEL_POINTER_BRIDGE_TYPE, x: 120.004, y: -36.248, inside: true },
          fw.parent
        )
      );
      expect(snaps).toHaveLength(2);

      // 2. Local DOM pointermove takes dominance within < 24ms window
      fakeNow = 2010;
      document.dispatchEvent(new PointerEvent('pointermove', { clientX: 64, clientY: 180 }));
      expect(hub.state).toEqual({
        x: 64,
        y: 180,
        inside: true,
        source: 'dom',
        nativeActive: true,
      });
      expect(snaps).toHaveLength(3);

      // Bridged sample at +12ms (< 24ms) MUST yield to local DOM
      fakeNow = 2022;
      fw.dispatch(
        makeMessageEvent(
          { type: SUBPANEL_POINTER_BRIDGE_TYPE, x: 60, y: 182, inside: true },
          fw.parent
        )
      );
      expect(hub.state.source).toBe('dom');
      expect(hub.state.x).toBe(64);
      expect(snaps).toHaveLength(3);

      // Bridged sample at +23.9ms (< 24ms) STILL yields to local DOM
      fakeNow = 2033.9;
      fw.dispatch(
        makeMessageEvent(
          { type: SUBPANEL_POINTER_BRIDGE_TYPE, x: -10, y: 185, inside: true },
          fw.parent
        )
      );
      expect(hub.state.source).toBe('dom');
      expect(snaps).toHaveLength(3);

      // 3. Stale DOM (>= 24ms quiet) hands off cleanly to bridged negative cross-divider coordinate
      fakeNow = 2034;
      fw.dispatch(
        makeMessageEvent(
          { type: SUBPANEL_POINTER_BRIDGE_TYPE, x: -18, y: 188, inside: true },
          fw.parent
        )
      );
      expect(hub.state).toEqual({
        x: -18,
        y: 188,
        inside: true,
        source: 'native',
        nativeActive: true,
      });
      expect(snaps).toHaveLength(4);

      // 4. Local DOM move followed by DOM pointerleave (crossing back across split divider) suppresses false exit
      //    and hands off IMMEDIATELY (< 24ms) to the next bridged sample!
      fakeNow = 2100;
      document.dispatchEvent(new PointerEvent('pointermove', { clientX: 6, clientY: 190 }));
      expect(hub.state.source).toBe('dom');
      expect(snaps).toHaveLength(5);

      fakeNow = 2103;
      document.documentElement.dispatchEvent(new PointerEvent('pointerleave'));
      expect(hub.state.inside, 'DOM pointerleave while bridged stream active must not extinguish hover').toBe(true);
      expect(snaps).toHaveLength(5);

      fakeNow = 2106; // only 6ms after DOM move (< 24ms) -> immediate handoff!
      fw.dispatch(
        makeMessageEvent(
          { type: SUBPANEL_POINTER_BRIDGE_TYPE, x: -14, y: 190, inside: true },
          fw.parent
        )
      );
      expect(hub.state).toEqual({
        x: -14,
        y: 190,
        inside: true,
        source: 'native',
        nativeActive: true,
      });
      expect(snaps).toHaveLength(6);

      // 5. Parent exit signal (inside: false) turns inside: false cleanly & deduplicates repeats
      fakeNow = 2120;
      fw.dispatch(
        makeMessageEvent(
          { type: SUBPANEL_POINTER_BRIDGE_TYPE, x: 0, y: 0, inside: false },
          fw.parent
        )
      );
      expect(hub.state.inside).toBe(false);
      expect(hub.state.source).toBe('native');
      expect(snaps).toHaveLength(7);

      // Repeated exit signals emit ZERO duplicates
      fw.dispatch(
        makeMessageEvent(
          { type: SUBPANEL_POINTER_BRIDGE_TYPE, x: 0, y: 0, inside: false },
          fw.parent
        )
      );
      expect(snaps).toHaveLength(7);

      // 6. Direct setBridgedPointer validates non-finite coords safely without corrupting state
      hub.setBridgedPointer(-88, -22, true);
      expect(hub.state).toEqual({
        x: -88,
        y: -22,
        inside: true,
        source: 'native',
        nativeActive: true,
      });
      hub.setBridgedPointer(Number.NaN, 10, true);
      expect(hub.state.inside).toBe(false);
      expect(Number.isFinite(hub.state.x) && Number.isFinite(hub.state.y)).toBe(true);

      ac.abort();
    });

    it('completely detaches bridge listener on AbortSignal.abort(), pre-aborted signal, manual cleanup, null window, and hub.dispose()', () => {
      const hub = trackHub();
      const snaps: HostPointerSnapshot[] = [];
      hub.subscribe((s) => snaps.push(s));

      // 1. Null window -> inert no-op cleanup
      const noopCleanup = installSubPanelPointerBridgeListener(hub, null);
      expect(() => noopCleanup()).not.toThrow();

      // 2. Pre-aborted signal MUST NOT register any listener
      const fwPre = makeFakeWindow('distinct');
      const preCleanup = installSubPanelPointerBridgeListener(hub, fwPre.win, AbortSignal.abort());
      expect(fwPre.getAddCount()).toBe(0);
      fwPre.dispatch(
        makeMessageEvent(
          { type: SUBPANEL_POINTER_BRIDGE_TYPE, x: 10, y: 20, inside: true },
          fwPre.parent
        )
      );
      expect(snaps).toHaveLength(0);
      expect(() => preCleanup()).not.toThrow();

      // 3. AbortSignal.abort() immediately removes listener with ZERO post-abort deliveries
      const fwAbort = makeFakeWindow('distinct');
      const ac = new AbortController();
      installSubPanelPointerBridgeListener(hub, fwAbort.win, ac.signal);
      expect(fwAbort.getAddCount()).toBe(1);

      fwAbort.dispatch(
        makeMessageEvent(
          { type: SUBPANEL_POINTER_BRIDGE_TYPE, x: -30, y: 40, inside: true },
          fwAbort.parent
        )
      );
      expect(snaps).toHaveLength(1);
      expect(hub.state.x).toBe(-30);

      ac.abort();
      fwAbort.dispatch(
        makeMessageEvent(
          { type: SUBPANEL_POINTER_BRIDGE_TYPE, x: 99, y: 88, inside: true },
          fwAbort.parent
        )
      );
      fwAbort.dispatch(
        makeMessageEvent(
          { type: SUBPANEL_POINTER_BRIDGE_TYPE, x: 0, y: 0, inside: false },
          fwAbort.parent
        )
      );
      expect(snaps).toHaveLength(1);
      expect(hub.state.x).toBe(-30);

      // 4. Manual cleanup removes listener cleanly and is idempotent
      const fwManual = makeFakeWindow('distinct');
      const stop = installSubPanelPointerBridgeListener(hub, fwManual.win);
      fwManual.dispatch(
        makeMessageEvent(
          { type: SUBPANEL_POINTER_BRIDGE_TYPE, x: 150, y: 75, inside: true },
          fwManual.parent
        )
      );
      expect(snaps).toHaveLength(2);

      stop();
      stop();
      expect(fwManual.getRemoveCount()).toBeGreaterThanOrEqual(1);
      fwManual.dispatch(
        makeMessageEvent(
          { type: SUBPANEL_POINTER_BRIDGE_TYPE, x: 250, y: 175, inside: true },
          fwManual.parent
        )
      );
      expect(snaps).toHaveLength(2);

      // 5. After hub.dispose(), setBridgedPointer is completely inert
      hub.dispose();
      hub.setBridgedPointer(500, 300, true);
      expect(snaps).toHaveLength(2);
    });
  });
});
