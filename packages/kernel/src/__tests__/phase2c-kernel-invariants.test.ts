import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DomEventHub } from '../dom-hub';
import { HostAdapter } from '../host-adapter';
import { HostLifecycleStream } from '../host-lifecycle';
import { PerfGovernor } from '../perf-governor';
import { PluginRegistry, type ApogeePlugin } from '../plugin-registry';
import { createKernelTestHarness, flushMicrotasks, makeDefaultV4Config } from './_harness';

describe('Phase 2C Kernel Invariants (A-5, A-6, B-2, B-3)', () => {
  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    document.documentElement.className = '';
    document.documentElement.removeAttribute('style');
    document.documentElement.removeAttribute('lang');
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.removeAttribute('data-apogee-color-theme');
    document.documentElement.removeAttribute('data-apogee-scheme');
  });

  afterEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  describe('PluginRegistry concurrency & error recovery (A-5)', () => {
    it('recovers cleanly after a synchronous throw in loader() without wedging inflight', async () => {
      const h = createKernelTestHarness();
      try {
        const registry = new PluginRegistry(h.ctx);
        let failSync = true;
        let mountCount = 0;
        const plugin: ApogeePlugin = {
          id: 'mascot',
          tier: 'ambient',
          mount() {
            mountCount += 1;
          },
        };
        registry.register('mascot', () => {
          if (failSync) throw new Error('sync loader error');
          return Promise.resolve({ default: plugin });
        });

        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
          await registry.reconcile(new Set(['mascot']), makeDefaultV4Config());
          expect(registry.activeIds()).toEqual([]);

          failSync = false;
          await registry.reconcile(new Set(['mascot']), makeDefaultV4Config());
          expect(mountCount).toBe(1);
          expect(registry.activeIds()).toEqual(['mascot']);
        } finally {
          errSpy.mockRestore();
        }
        registry.disposeAll();
      } finally {
        h.dispose();
      }
    });

    it('serializes per-plugin mount() across rapid disable -> re-enable and prevents zombie mounts', async () => {
      const h = createKernelTestHarness();
      try {
        const registry = new PluginRegistry(h.ctx);
        let activeMounts = 0;
        let maxConcurrent = 0;
        let releaseFirst!: () => void;
        const firstGate = new Promise<void>((r) => {
          releaseFirst = r;
        });
        const abortedSignals: boolean[] = [];
        let callNum = 0;

        const plugin: ApogeePlugin = {
          id: 'mascot',
          tier: 'ambient',
          async mount(_ctx, signal) {
            callNum += 1;
            const idx = callNum;
            activeMounts += 1;
            maxConcurrent = Math.max(maxConcurrent, activeMounts);
            try {
              if (idx === 1) await firstGate;
            } finally {
              activeMounts -= 1;
              abortedSignals.push(signal.aborted);
            }
          },
        };
        registry.register('mascot', async () => ({ default: plugin }));

        const cfg = makeDefaultV4Config();
        const p1 = registry.reconcile(new Set(['mascot']), cfg);
        await flushMicrotasks();
        const p2 = registry.reconcile(new Set([]), cfg);
        const p3 = registry.reconcile(new Set(['mascot']), cfg);
        await flushMicrotasks();

        releaseFirst();
        await Promise.all([p1, p2, p3]);

        expect(maxConcurrent).toBe(1);
        expect(abortedSignals).toEqual([true, false]);
        expect(registry.activeIds()).toEqual(['mascot']);
        registry.disposeAll();
      } finally {
        h.dispose();
      }
    });

    it('stops starting loaders immediately when an already-mounted plugin calls disposeAll() inside onConfig', async () => {
      const h = createKernelTestHarness();
      try {
        const registry = new PluginRegistry(h.ctx);
        let bLoaderCalls = 0;
        let triggerDispose = false;
        const pluginA: ApogeePlugin = {
          id: 'theme-optics',
          tier: 'core',
          mount() {},
          onConfig() {
            if (triggerDispose) registry.disposeAll();
          },
        };
        const pluginB: ApogeePlugin = {
          id: 'mascot',
          tier: 'ambient',
          mount() {},
        };
        registry.register('theme-optics', async () => ({ default: pluginA }));
        registry.register('mascot', async () => {
          bLoaderCalls += 1;
          return { default: pluginB };
        });

        const cfg = makeDefaultV4Config();
        await registry.reconcile(new Set(['theme-optics']), cfg);
        expect(registry.activeIds()).toEqual(['theme-optics']);

        triggerDispose = true;
        await registry.reconcile(new Set(['theme-optics', 'mascot']), cfg);

        expect(bLoaderCalls).toBe(0);
        expect(registry.activeIds()).toEqual([]);
      } finally {
        h.dispose();
      }
    });

    it('loads independent plugins concurrently via Promise.allSettled and isolates sibling failures', async () => {
      const h = createKernelTestHarness();
      try {
        const registry = new PluginRegistry(h.ctx);
        let startedA = false;
        let startedB = false;
        let releaseA!: () => void;
        let releaseB!: () => void;
        const gateA = new Promise<void>((r) => {
          releaseA = r;
        });
        const gateB = new Promise<void>((r) => {
          releaseB = r;
        });

        registry.register('mascot', async () => {
          startedA = true;
          await gateA;
          return { default: { id: 'mascot', tier: 'ambient', mount() {} } };
        });
        registry.register('wallpaper', async () => {
          startedB = true;
          await gateB;
          return { default: { id: 'wallpaper', tier: 'ambient', mount() {} } };
        });
        registry.register('telemetry-hud', async () => {
          throw new Error('sibling load error');
        });

        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
          const p = registry.reconcile(
            new Set(['mascot', 'wallpaper', 'telemetry-hud']),
            makeDefaultV4Config()
          );
          await flushMicrotasks();
          expect(startedA).toBe(true);
          expect(startedB).toBe(true);
          releaseB();
          releaseA();
          await p;
          expect(new Set(registry.activeIds())).toEqual(new Set(['mascot', 'wallpaper']));
        } finally {
          errSpy.mockRestore();
        }
        registry.disposeAll();
      } finally {
        h.dispose();
      }
    });
  });

  describe('DomEventHub resize deduplication & mutation widening/narrowing (B-2)', () => {
    it('delivers at most once per frame with a single getBoundingClientRect() even when ResizeObserver fires on observe()', () => {
      const origRO = globalThis.ResizeObserver;
      const origRaf = globalThis.requestAnimationFrame;
      const origCaf = globalThis.cancelAnimationFrame;

      const rafCbs: FrameRequestCallback[] = [];
      globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
        rafCbs.push(cb);
        return rafCbs.length;
      }) as typeof requestAnimationFrame;
      globalThis.cancelAnimationFrame = (() => {}) as typeof cancelAnimationFrame;

      class SpecRO {
        private cb: ResizeObserverCallback;
        constructor(cb: ResizeObserverCallback) {
          this.cb = cb;
        }
        observe(target: Element) {
          this.cb(
            [{ target, contentRect: { width: 120, height: 60 } } as unknown as ResizeObserverEntry],
            this as unknown as ResizeObserver
          );
        }
        unobserve() {}
        disconnect() {}
      }
      globalThis.ResizeObserver = SpecRO as unknown as typeof ResizeObserver;

      try {
        const hub = new DomEventHub();
        const div = document.createElement('div');
        document.body.appendChild(div);
        const rectSpy = vi.spyOn(div, 'getBoundingClientRect').mockReturnValue({
          top: 4,
          left: 8,
          width: 120,
          height: 60,
          right: 128,
          bottom: 64,
          x: 8,
          y: 4,
          toJSON: () => ({}),
        });

        const ac1 = new AbortController();
        const ac2 = new AbortController();
        const cb1 = vi.fn();
        const cb2 = vi.fn();
        hub.observeResize(div, cb1, ac1.signal);
        hub.observeResize(div, cb2, ac2.signal);

        const batch = rafCbs.splice(0);
        for (const fn of batch) fn(16);

        expect(rectSpy).toHaveBeenCalledTimes(1);
        expect(cb1).toHaveBeenCalledTimes(1);
        expect(cb2).toHaveBeenCalledTimes(1);

        ac1.abort();
        ac2.abort();
        hub.dispose();
      } finally {
        globalThis.ResizeObserver = origRO;
        globalThis.requestAnimationFrame = origRaf;
        globalThis.cancelAnimationFrame = origCaf;
      }
    });

    it('keeps a widening subscriber alive when a prior subscriber aborts itself during pending record flush, then narrows options', async () => {
      const origMO = globalThis.MutationObserver;
      const observedCalls: Array<{ target: Node; options: MutationObserverInit }> = [];
      class SpyMO extends origMO {
        override observe(target: Node, options?: MutationObserverInit): void {
          observedCalls.push({ target, options: { ...(options ?? {}) } });
          super.observe(target, options);
        }
      }
      globalThis.MutationObserver = SpyMO as unknown as typeof MutationObserver;
      const hub = new DomEventHub();
      try {
        const target = document.createElement('div');
        document.body.appendChild(target);

        const acA = new AbortController();
        hub.observeMutations(
          target,
          { childList: true },
          () => {
            acA.abort();
          },
          acA.signal
        );

        target.appendChild(document.createElement('span'));

        const acB = new AbortController();
        const cbB = vi.fn();
        hub.observeMutations(target, { attributes: true, attributeFilter: ['data-probe'] }, cbB, acB.signal);

        await flushMicrotasks();
        // After acA aborted during widening flush, microtask narrowed observer strictly to B's options
        expect(observedCalls[observedCalls.length - 1].options).toEqual({
          attributes: true,
          attributeFilter: ['data-probe'],
        });

        target.setAttribute('data-probe', 'ok');
        await flushMicrotasks();
        expect(cbB).toHaveBeenCalledTimes(1);
        acB.abort();
      } finally {
        hub.dispose();
        globalThis.MutationObserver = origMO;
      }
    });
  });

  describe('HostLifecycleStream demand-driven observers & #root replacement (A-6)', () => {
    it('attaches zero body/html theme observers when only onShellRemount is active, ignores no-op lang writes, and detects #root replacement', async () => {
      const host = new HostAdapter(document);
      const hub = new DomEventHub();
      const observeSpy = vi.spyOn(hub, 'observeMutations');
      document.documentElement.setAttribute('lang', 'zh-CN');
      const lifecycle = new HostLifecycleStream(host, hub, document);
      try {
        const root1 = document.createElement('div');
        root1.id = 'root';
        const shell1 = document.createElement('div');
        shell1.className = 'agy-shell';
        root1.appendChild(shell1);
        document.body.appendChild(root1);

        const ac = new AbortController();
        const reasons: string[] = [];
        lifecycle.onShellRemount((ev) => reasons.push(ev.reason), ac.signal);

        const bodyAttrCalls = observeSpy.mock.calls.filter(
          ([target, opts]) => target === document.body && opts.attributes
        );
        const htmlStyleCalls = observeSpy.mock.calls.filter(
          ([target, opts]) =>
            target === document.documentElement &&
            Boolean(opts.attributeFilter?.includes('style'))
        );
        expect(bodyAttrCalls).toHaveLength(0);
        expect(htmlStyleCalls).toHaveLength(0);

        // No-op same-value lang write produces 0 events
        document.documentElement.setAttribute('lang', 'zh-CN');
        await flushMicrotasks();
        expect(reasons).toEqual([]);

        // Replacing #root itself in document.body emits remount & rebinds observer to new #root
        const root2 = document.createElement('div');
        root2.id = 'root';
        const shell2 = document.createElement('div');
        shell2.className = 'agy-shell';
        root2.appendChild(shell2);
        root1.replaceWith(root2);
        await flushMicrotasks();
        expect(reasons).toEqual(['shell-replaced']);

        // Subsequent child replacement inside new #root also emits
        const shell3 = document.createElement('div');
        shell3.className = 'agy-shell';
        root2.replaceChildren(shell3);
        await flushMicrotasks();
        expect(reasons).toEqual(['shell-replaced', 'app-root-childlist']);

        ac.abort();
      } finally {
        lifecycle.dispose();
        hub.dispose();
      }
    });

    it('silences --apogee-* style writes and unrelated class toggles while emitting real host token and scheme flips', async () => {
      const host = new HostAdapter(document);
      const hub = new DomEventHub();
      document.documentElement.className = 'dark';
      document.documentElement.style.setProperty('--primary', '#112233');
      const lifecycle = new HostLifecycleStream(host, hub, document);
      try {
        const ac = new AbortController();
        const events: Array<{ hostThemeChanged: boolean; scheme: string }> = [];
        lifecycle.onThemeChange(
          (ev) => events.push({ hostThemeChanged: ev.hostThemeChanged, scheme: ev.scheme }),
          ac.signal
        );

        document.documentElement.style.setProperty('--apogee-zone-a', '#222222');
        document.body.classList.add('is-dragging');
        document.documentElement.classList.add('focus-visible');
        await flushMicrotasks();
        expect(events).toEqual([]);

        document.documentElement.style.setProperty('--primary', '#445566');
        await flushMicrotasks();
        expect(events).toEqual([{ hostThemeChanged: true, scheme: 'dark' }]);

        document.documentElement.classList.remove('dark');
        document.documentElement.classList.add('light');
        await flushMicrotasks();
        expect(events).toEqual([
          { hostThemeChanged: true, scheme: 'dark' },
          { hostThemeChanged: true, scheme: 'light' },
        ]);

        ac.abort();
      } finally {
        lifecycle.dispose();
        hub.dispose();
      }
    });
  });

  describe('PerfGovernor blurred/hidden poll skip & sub-panel poll disable (B-3)', () => {
    it('skips isStreamingActive() while blurred/hidden and never polls on sub-panel', () => {
      vi.useFakeTimers();
      const host = new HostAdapter(document);
      const streamSpy = vi.spyOn(host, 'isStreamingActive').mockReturnValue(true);
      const hasFocusSpy = vi.spyOn(document, 'hasFocus').mockReturnValue(false);

      const primary = new PerfGovernor(host, { pollStreaming: true });
      const subPanel = new PerfGovernor(host, { pollStreaming: false });
      try {
        vi.advanceTimersByTime(1100);
        expect(streamSpy).toHaveBeenCalledTimes(0);
        expect(primary.state).toBe('blurred');
        expect(subPanel.state).toBe('blurred');

        hasFocusSpy.mockReturnValue(true);
        window.dispatchEvent(new Event('focus'));
        expect(subPanel.state).toBe('active');
        vi.advanceTimersByTime(400);
        expect(streamSpy).toHaveBeenCalledTimes(1);
        expect(primary.state).toBe('streaming');
        expect(subPanel.state).toBe('active');
      } finally {
        primary.dispose();
        subPanel.dispose();
        streamSpy.mockRestore();
        hasFocusSpy.mockRestore();
        vi.useRealTimers();
      }
    });
  });
});
