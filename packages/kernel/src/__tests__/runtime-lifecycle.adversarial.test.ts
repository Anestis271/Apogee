import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginId } from '@apogee/protocol';
import { DomEventHub } from '../dom-hub';
import { HostAdapter } from '../host-adapter';
import {
  parseCssColorAlpha,
  parseCssColorLuma,
  parseCssColorRgba,
} from '../host-adapter/color-utils';
import { HostLifecycleStream } from '../host-lifecycle';
import { PerfGovernor } from '../perf-governor';
import { PluginRegistry, type ApogeePlugin } from '../plugin-registry';
import {
  createKernelTestHarness,
  flushMicrotasks,
  makeAdaptivePalette,
  makeDefaultV4Config,
  makeMutationRecord,
  mockRect,
} from './_harness';

function deferred<T = void>() {
  let resolve!: (v: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function poisonMethod(
  el: HTMLElement,
  method: 'matches' | 'closest' | 'getAttribute' | 'getBoundingClientRect'
): void {
  Object.defineProperty(el, method, {
    configurable: true,
    value: () => {
      throw new TypeError(`Poisoned DOM node threw in ${method}()`);
    },
  });
}

describe('Kernel Runtime, Lifecycle & HostAdapter Adversarial Suite', () => {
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
    vi.restoreAllMocks();
    vi.useRealTimers();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  // ===========================================================================
  // 1. PluginRegistry Concurrency, Re-entrancy & Zero Zombie Mounts
  // ===========================================================================
  describe('PluginRegistry adversarial concurrency & re-entrancy', () => {
    it('never leaks zombie mounts when disable/re-enable/disposeAll races while loader() or mount() is pending', async () => {
      const h = createKernelTestHarness();
      try {
        const registry = new PluginRegistry(h.ctx);
        const load1 = deferred<{ default: ApogeePlugin }>();
        const load2 = deferred<{ default: ApogeePlugin }>();
        let loadCalls = 0;
        let mountCalls = 0;
        let liveInstances = 0;
        let maxLive = 0;
        const mount1Gate = deferred<void>();

        const plugin: ApogeePlugin = {
          id: 'mascot',
          tier: 'ambient',
          async mount(_ctx, signal) {
            const idx = ++mountCalls;
            liveInstances += 1;
            maxLive = Math.max(maxLive, liveInstances);
            signal.addEventListener(
              'abort',
              () => {
                liveInstances -= 1;
              },
              { once: true }
            );
            if (idx === 1) {
              await mount1Gate.promise;
            }
          },
        };

        registry.register('mascot', () => {
          loadCalls += 1;
          return loadCalls === 1 ? load1.promise : load2.promise;
        });

        const cfg = makeDefaultV4Config();
        // Start load #1, disable before load #1 settles -> must never invoke mount()
        const r1 = registry.reconcile(new Set<PluginId>(['mascot']), cfg);
        const r2 = registry.reconcile(new Set<PluginId>([]), cfg);
        load1.resolve({ default: plugin });
        await Promise.all([r1, r2]);
        expect(mountCalls).toBe(0);
        expect(liveInstances).toBe(0);
        expect(registry.activeIds()).toEqual([]);

        // Start load #2 -> mount #1 hangs -> disposeAll() mid-await -> signal aborts, zero activeIds
        const r3 = registry.reconcile(new Set<PluginId>(['mascot']), cfg);
        load2.resolve({ default: plugin });
        await flushMicrotasks(6);
        expect(mountCalls).toBe(1);
        expect(liveInstances).toBe(1);

        registry.disposeAll();
        expect(liveInstances).toBe(0);
        mount1Gate.resolve();
        await r3;

        expect(maxLive).toBe(1);
        expect(liveInstances).toBe(0);
        expect(registry.activeIds()).toEqual([]);
      } finally {
        h.dispose();
      }
    });

    it('halts post-mount lifecycle hooks immediately if initial onConfig() or onActivity() calls disposeAll() or disables itself', async () => {
      const h = createKernelTestHarness({ adaptive: makeAdaptivePalette() });
      try {
        const registry = new PluginRegistry(h.ctx);
        const calls: string[] = [];
        let aborted = false;

        const selfDisposingPlugin: ApogeePlugin = {
          id: 'wallpaper',
          tier: 'ambient',
          mount(_ctx, signal) {
            calls.push('mount');
            signal.addEventListener('abort', () => {
              aborted = true;
              calls.push('abort');
            });
          },
          onConfig() {
            calls.push('onConfig');
            registry.disposeAll();
          },
          onActivity() {
            calls.push('onActivity');
          },
          onWallpaperStatus() {
            calls.push('onWallpaperStatus');
          },
          onAdaptivePalette() {
            calls.push('onAdaptivePalette');
          },
        };

        registry.register('wallpaper', async () => ({ default: selfDisposingPlugin }));
        await registry.reconcile(new Set<PluginId>(['wallpaper']), makeDefaultV4Config());

        expect(aborted).toBe(true);
        expect(registry.activeIds()).toEqual([]);
        // Strict invariant: post-abort hooks MUST NOT fire after onConfig() called disposeAll()
        expect(calls).toEqual(['mount', 'onConfig', 'abort']);
      } finally {
        h.dispose();
      }
    });

    it('handles sync and async mount() throws, isolates sibling broadcasts, and lets re-entrant reconcile inside abort win', async () => {
      const h = createKernelTestHarness();
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const registry = new PluginRegistry(h.ctx);
        let syncThrow = true;
        let asyncThrow = true;
        const abortOrder: string[] = [];

        registry.register('mascot', async () => ({
          default: {
            id: 'mascot',
            tier: 'ambient',
            mount(_ctx, signal) {
              signal.addEventListener('abort', () => abortOrder.push('mascot-abort'));
              if (syncThrow) throw new Error('sync mount boom');
              if (asyncThrow) return Promise.reject(new Error('async mount boom'));
            },
          },
        }));

        const bEvents: string[] = [];
        const cfg = makeDefaultV4Config();
        let throwOnBroadcast = false;
        registry.register('theme-optics', async () => ({
          default: {
            id: 'theme-optics',
            tier: 'core',
            mount(_ctx, signal) {
              signal.addEventListener('abort', () => {
                abortOrder.push('theme-abort');
                // Re-entrant reconcile during unmount switches desired set to ['wallpaper']
                void registry.reconcile(new Set<PluginId>(['wallpaper']), cfg);
              });
            },
            onActivity() {
              if (throwOnBroadcast) throw new Error('theme onActivity boom');
            },
            onWallpaperStatus() {
              if (throwOnBroadcast) throw new Error('theme onWallpaperStatus boom');
            },
            onAdaptivePalette() {
              if (throwOnBroadcast) throw new Error('theme onAdaptivePalette boom');
            },
          },
        }));
        registry.register('wallpaper', async () => ({
          default: {
            id: 'wallpaper',
            tier: 'ambient',
            mount() {
              bEvents.push('wallpaper-mounted');
            },
            onActivity(s) {
              bEvents.push(`activity:${s}`);
            },
            onWallpaperStatus() {
              bEvents.push('wp-status');
            },
            onAdaptivePalette() {
              bEvents.push('palette');
            },
          },
        }));

        // 1. Sync mount throw aborts signal & does not enter activeIds
        await registry.reconcile(new Set<PluginId>(['mascot']), cfg);
        expect(registry.activeIds()).toEqual([]);
        expect(abortOrder).toEqual(['mascot-abort']);

        // 2. Async mount throw aborts signal & does not enter activeIds
        syncThrow = false;
        await registry.reconcile(new Set<PluginId>(['mascot']), cfg);
        expect(registry.activeIds()).toEqual([]);
        expect(abortOrder).toEqual(['mascot-abort', 'mascot-abort']);

        // 3. Recovery + broadcast exception isolation across siblings
        asyncThrow = false;
        await registry.reconcile(new Set<PluginId>(['theme-optics', 'wallpaper']), cfg);
        expect(new Set(registry.activeIds())).toEqual(new Set(['theme-optics', 'wallpaper']));
        throwOnBroadcast = true;
        bEvents.length = 0;
        registry.broadcastActivity('scrolling');
        registry.broadcastWallpaperStatus(h.ctx.getWallpaperStatus());
        registry.broadcastAdaptivePalette(null);
        expect(bEvents).toEqual(['activity:scrolling', 'wp-status', 'palette']);

        // 4. Unmounting theme-optics triggers re-entrant reconcile(['wallpaper']),
        //    which MUST win over outer reconcile(['mascot'])!
        await registry.reconcile(new Set<PluginId>(['mascot']), cfg);
        await flushMicrotasks(8);
        expect(registry.activeIds()).toEqual(['wallpaper']);
        registry.disposeAll();
      } finally {
        errSpy.mockRestore();
        h.dispose();
      }
    });

    it('never invokes plugin.mount() if disposeAll() or reconcile([]) interleaves in the microtask between loader() resolve and mount() start', async () => {
      const h = createKernelTestHarness();
      try {
        const registry = new PluginRegistry(h.ctx);
        const loadGate = deferred<{ default: ApogeePlugin }>();
        let mountCalls = 0;

        const plugin: ApogeePlugin = {
          id: 'mascot',
          tier: 'ambient',
          mount() {
            mountCalls += 1;
          },
        };

        registry.register('mascot', () => loadGate.promise);
        const reconcilePromise = registry.reconcile(
          new Set<PluginId>(['mascot']),
          makeDefaultV4Config()
        );

        // Resolve loader() and queue a competing microtask that disposes BEFORE Promise.resolve().then(mount) runs
        loadGate.resolve({ default: plugin });
        queueMicrotask(() => {
          registry.disposeAll();
        });

        await reconcilePromise;
        await flushMicrotasks(4);
        expect(mountCalls).toBe(0);
        expect(registry.activeIds()).toEqual([]);
      } finally {
        h.dispose();
      }
    });
  });

  // ===========================================================================
  // 2. HostLifecycleStream Immunity, #root Replacement & Zero Idle Listeners
  // ===========================================================================
  describe('HostLifecycleStream adversarial immunity & demand-driven teardown', () => {
    it('maintains strictly 0 DOM observers and 0 matchMedia listeners when idle and after all subscribers abort or manually unsubscribe', async () => {
      const mqlListeners = new Map<string, Set<EventListener>>();
      let colorMatches = false;
      let reducedMatches = false;

      vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => {
        if (!mqlListeners.has(query)) mqlListeners.set(query, new Set());
        const set = mqlListeners.get(query)!;
        const mql = {
          media: query,
          get matches() {
            return query.includes('prefers-reduced-motion') ? reducedMatches : colorMatches;
          },
          addEventListener: vi.fn((_ev: string, fn: EventListener) => {
            set.add(fn);
          }),
          removeEventListener: vi.fn((_ev: string, fn: EventListener) => {
            set.delete(fn);
          }),
        } as unknown as MediaQueryList;
        return mql;
      });

      const origMO = globalThis.MutationObserver;
      let activeMOs = 0;
      class TrackingMO extends origMO {
        private active = false;
        override observe(target: Node, options?: MutationObserverInit): void {
          if (!this.active) {
            this.active = true;
            activeMOs += 1;
          }
          super.observe(target, options);
        }
        override disconnect(): void {
          if (this.active) {
            this.active = false;
            activeMOs -= 1;
          }
          super.disconnect();
        }
      }
      globalThis.MutationObserver = TrackingMO as unknown as typeof MutationObserver;

      const host = new HostAdapter(document);
      const hub = new DomEventHub();
      const lifecycle = new HostLifecycleStream(host, hub, document);
      try {
        const totalMqlListeners = () =>
          Array.from(mqlListeners.values()).reduce((sum, s) => sum + s.size, 0);

        // 0 listeners before any subscription
        expect(activeMOs).toBe(0);
        expect(totalMqlListeners()).toBe(0);

        // Subscribe to all 3 channels; verify abort listener cleanup on manual unsub
        const acTheme = new AbortController();
        const acRm = new AbortController();
        const acShell = new AbortController();
        const removeThemeAbortSpy = vi.spyOn(acTheme.signal, 'removeEventListener');

        const themeEvents: string[] = [];
        const rmEvents: boolean[] = [];
        const shellEvents: string[] = [];

        const unsubTheme = lifecycle.onThemeChange(
          (ev) => themeEvents.push(ev.scheme),
          acTheme.signal
        );
        lifecycle.onReducedMotionChange((v) => rmEvents.push(v), acRm.signal);
        lifecycle.onShellRemount((ev) => shellEvents.push(ev.reason), acShell.signal);

        expect(activeMOs).toBeGreaterThan(0);
        expect(totalMqlListeners()).toBe(2);

        // Fire reduced-motion media event -> emits once, ignores duplicate value
        reducedMatches = true;
        for (const fn of mqlListeners.get('(prefers-reduced-motion: reduce)') ?? []) {
          fn({ media: '(prefers-reduced-motion: reduce)', matches: true } as MediaQueryListEvent);
          fn({ media: '(prefers-reduced-motion: reduce)', matches: true } as MediaQueryListEvent);
        }
        expect(rmEvents).toEqual([true]);

        // Unsubscribe all via mixed manual unsub + AbortController.abort()
        unsubTheme();
        expect(removeThemeAbortSpy).toHaveBeenCalledWith('abort', expect.any(Function));
        acRm.abort();
        acShell.abort();

        // STRICT ZERO IDLE LISTENER INVARIANT
        expect(activeMOs).toBe(0);
        expect(totalMqlListeners()).toBe(0);

        // Mutations while unsubscribed produce 0 callbacks, and re-subscribing refreshes baseline
        document.documentElement.className = 'light';
        document.documentElement.setAttribute('lang', 'ja');
        await flushMicrotasks();
        expect(themeEvents).toEqual([]);
        expect(shellEvents).toEqual([]);

        const acTheme2 = new AbortController();
        lifecycle.onThemeChange((ev) => themeEvents.push(ev.scheme), acTheme2.signal);
        expect(lifecycle.scheme).toBe('light');
        // No-op write matching refreshed baseline emits 0 events
        document.documentElement.style.setProperty('--apogee-accent', '#123456');
        await flushMicrotasks();
        expect(themeEvents).toEqual([]);

        acTheme2.abort();
        expect(activeMOs).toBe(0);
        expect(totalMqlListeners()).toBe(0);
      } finally {
        lifecycle.dispose();
        hub.dispose();
        globalThis.MutationObserver = origMO;
      }
    });

    it('ignores Apogee-owned DOM additions and sibling portals on body while catching #root removal, delayed mount, and lang removal', async () => {
      const host = new HostAdapter(document);
      const hub = new DomEventHub();
      document.documentElement.setAttribute('lang', 'zh-CN');
      const lifecycle = new HostLifecycleStream(host, hub, document);
      try {
        const root1 = document.createElement('div');
        root1.id = 'root';
        document.body.appendChild(root1);

        const ac = new AbortController();
        const events: Array<{ reason: string; lang: string }> = [];
        lifecycle.onShellRemount(
          (ev) => events.push({ reason: ev.reason, lang: ev.lang }),
          ac.signal
        );

        // Apogee-owned child inside #root and unrelated portal sibling on body MUST NOT trigger remount
        const owned = document.createElement('div');
        owned.setAttribute('data-apogee-owned', '1');
        root1.appendChild(owned);
        const portal = document.createElement('div');
        portal.className = 'base-ui-portal';
        document.body.appendChild(portal);
        await flushMicrotasks();
        expect(events).toEqual([]);

        // Removing #root triggers 'shell-replaced'
        root1.remove();
        await flushMicrotasks();
        expect(events).toEqual([{ reason: 'shell-replaced', lang: 'zh-CN' }]);

        // Delayed mounting of a brand-new #root triggers 'app-root-childlist' and binds to it
        const root2 = document.createElement('div');
        root2.id = 'root';
        document.body.appendChild(root2);
        await flushMicrotasks();
        expect(events).toEqual([
          { reason: 'shell-replaced', lang: 'zh-CN' },
          { reason: 'app-root-childlist', lang: 'zh-CN' },
        ]);

        // Removing lang attribute changes 'zh-CN' -> '' (real change), repeated remove is no-op
        document.documentElement.removeAttribute('lang');
        await flushMicrotasks();
        document.documentElement.removeAttribute('lang');
        await flushMicrotasks();
        expect(events).toEqual([
          { reason: 'shell-replaced', lang: 'zh-CN' },
          { reason: 'app-root-childlist', lang: 'zh-CN' },
          { reason: 'lang-changed', lang: '' },
        ]);

        ac.abort();
      } finally {
        lifecycle.dispose();
        hub.dispose();
      }
    });

    it('halts delivery to sibling listeners unsubscribed or aborted mid-emit across theme, reduced-motion, and shell-remount channels', async () => {
      const mqlListeners = new Map<string, Set<EventListener>>();
      vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => {
        if (!mqlListeners.has(query)) mqlListeners.set(query, new Set());
        const set = mqlListeners.get(query)!;
        return {
          media: query,
          matches: false,
          addEventListener: (_ev: string, fn: EventListener) => set.add(fn),
          removeEventListener: (_ev: string, fn: EventListener) => set.delete(fn),
        } as unknown as MediaQueryList;
      });

      const host = new HostAdapter(document);
      const hub = new DomEventHub();
      const lifecycle = new HostLifecycleStream(host, hub, document);
      try {
        const acThemeB = new AbortController();
        const acRmB = new AbortController();
        const acShellB = new AbortController();
        const hits: string[] = [];

        const unsubThemeA = lifecycle.onThemeChange(() => {
          hits.push('themeA');
          acThemeB.abort();
        });
        lifecycle.onThemeChange(() => hits.push('themeB'), acThemeB.signal);

        const unsubRmA = lifecycle.onReducedMotionChange(() => {
          hits.push('rmA');
          acRmB.abort();
        });
        lifecycle.onReducedMotionChange(() => hits.push('rmB'), acRmB.signal);

        const unsubShellA = lifecycle.onShellRemount(() => {
          hits.push('shellA');
          acShellB.abort();
        });
        lifecycle.onShellRemount(() => hits.push('shellB'), acShellB.signal);

        document.documentElement.classList.add('light');
        await flushMicrotasks();

        for (const fn of mqlListeners.get('(prefers-reduced-motion: reduce)') ?? []) {
          fn({ media: '(prefers-reduced-motion: reduce)', matches: true } as MediaQueryListEvent);
        }

        document.documentElement.setAttribute('lang', 'fr');
        await flushMicrotasks();

        expect(hits).toEqual(['themeA', 'rmA', 'shellA']);

        unsubThemeA();
        unsubRmA();
        unsubShellA();
      } finally {
        lifecycle.dispose();
        hub.dispose();
      }
    });
  });

  // ===========================================================================
  // 3. DomEventHub Narrowing, Widening Pending Flush, Exception Isolation & Resize Dedup
  // ===========================================================================
  describe('DomEventHub adversarial mutation narrowing/widening & resize deduplication', () => {
    it('narrows unfiltered attributes back to filtered subset on abort, delivers pending records strictly to prior subscribers, and isolates throwing callbacks', async () => {
      const origMO = globalThis.MutationObserver;
      const observedOpts: MutationObserverInit[] = [];
      class SpyMO extends origMO {
        override observe(target: Node, options?: MutationObserverInit): void {
          observedOpts.push({ ...(options ?? {}) });
          super.observe(target, options);
        }
      }
      globalThis.MutationObserver = SpyMO as unknown as typeof MutationObserver;

      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const hub = new DomEventHub();
      try {
        const box = document.createElement('div');
        document.body.appendChild(box);

        const acA = new AbortController();
        const acB = new AbortController();
        const acC = new AbortController();
        const seenB: string[] = [];
        const seenC: string[] = [];

        // Subscriber A throws on every record (unfiltered attributes + subtree)
        hub.observeMutations(
          box,
          { attributes: true, subtree: true },
          () => {
            throw new Error('hostile subscriber A');
          },
          acA.signal
        );
        // Subscriber B observes only data-b
        hub.observeMutations(
          box,
          { attributes: true, attributeFilter: ['data-b'] },
          (recs) => seenB.push(...recs.map((r) => r.attributeName ?? r.type)),
          acB.signal
        );

        // Mutate before widening with Subscriber C (childList) -> pending record flushes to A & B, NOT C
        box.setAttribute('data-b', '1');
        hub.observeMutations(
          box,
          { childList: true },
          (recs) => seenC.push(...recs.map((r) => r.attributeName ?? r.type)),
          acC.signal
        );

        expect(seenB).toEqual(['data-b']);
        expect(seenC).toEqual([]);

        // Abort A (unfiltered attributes + subtree) AND C (childList) in same turn ->
        // single coalesced narrowing back to strictly { attributes: true, attributeFilter: ['data-b'] }
        acA.abort();
        acC.abort();
        await flushMicrotasks();

        const lastOpts = observedOpts[observedOpts.length - 1];
        expect(lastOpts).toEqual({ attributes: true, attributeFilter: ['data-b'] });

        // Unfiltered attribute mutation (data-other) must no longer wake B; data-b still wakes B
        seenB.length = 0;
        box.setAttribute('data-other', 'ignored');
        box.setAttribute('data-b', '2');
        await flushMicrotasks();
        expect(seenB).toEqual(['data-b']);

        acB.abort();
      } finally {
        hub.dispose();
        errSpy.mockRestore();
        globalThis.MutationObserver = origMO;
      }
    });

    it('deduplicates simultaneous observeResize + ResizeObserver + window.resize into 1 measurement, skips detached/aborted targets, and isolates listener throws', () => {
      const origRO = globalThis.ResizeObserver;
      const origRaf = globalThis.requestAnimationFrame;
      const origCaf = globalThis.cancelAnimationFrame;

      const rafQueue: FrameRequestCallback[] = [];
      globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
        rafQueue.push(cb);
        return rafQueue.length;
      }) as typeof requestAnimationFrame;
      globalThis.cancelAnimationFrame = (() => {}) as typeof cancelAnimationFrame;

      let roCb = null as ResizeObserverCallback | null;
      class FakeRO {
        constructor(cb: ResizeObserverCallback) {
          roCb = cb;
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      }
      globalThis.ResizeObserver = FakeRO as unknown as typeof ResizeObserver;

      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const hub = new DomEventHub();
      try {
        const el = document.createElement('div');
        document.body.appendChild(el);
        const rectSpy = vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
          top: 10,
          left: 20,
          width: 240,
          height: 80,
          right: 260,
          bottom: 90,
          x: 20,
          y: 10,
          toJSON: () => ({}),
        });

        const acThrow = new AbortController();
        const acGood = new AbortController();
        const acAborted = new AbortController();
        const goodCalls: number[] = [];

        hub.observeResize(
          el,
          () => {
            throw new Error('resize boom');
          },
          acThrow.signal
        );
        hub.observeResize(el, (box) => goodCalls.push(box.width), acGood.signal);
        hub.observeResize(el, () => goodCalls.push(-1), acAborted.signal);
        acAborted.abort();

        // Trigger BOTH ResizeObserver AND window.resize in the exact same frame
        roCb?.([{ target: el } as unknown as ResizeObserverEntry], {} as ResizeObserver);
        window.dispatchEvent(new Event('resize'));

        // Detached target must be skipped cleanly
        const detached = document.createElement('div');
        const detachedCb = vi.fn();
        const acDetached = new AbortController();
        hub.observeResize(detached, detachedCb, acDetached.signal);

        for (const fn of rafQueue.splice(0)) fn(16);

        expect(rectSpy).toHaveBeenCalledTimes(1);
        expect(goodCalls).toEqual([240]);
        expect(detachedCb).not.toHaveBeenCalled();

        acThrow.abort();
        acGood.abort();
        acDetached.abort();
      } finally {
        hub.dispose();
        errSpy.mockRestore();
        globalThis.ResizeObserver = origRO;
        globalThis.requestAnimationFrame = origRaf;
        globalThis.cancelAnimationFrame = origCaf;
      }
    });

    it('schedules 0 spurious follow-up rAFs after scheduleRead->scheduleWrite and defers scheduleWrite->scheduleRead to the next frame', () => {
      const origRaf = globalThis.requestAnimationFrame;
      const origCaf = globalThis.cancelAnimationFrame;
      const rafQueue: FrameRequestCallback[] = [];
      let rafScheduledCount = 0;
      globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
        rafScheduledCount += 1;
        rafQueue.push(cb);
        return rafScheduledCount;
      }) as typeof requestAnimationFrame;
      globalThis.cancelAnimationFrame = (() => {}) as typeof cancelAnimationFrame;

      const hub = new DomEventHub();
      try {
        const order: string[] = [];
        hub.scheduleRead(() => {
          order.push('read1');
          hub.scheduleWrite(() => {
            order.push('write1');
          });
        });

        expect(rafScheduledCount).toBe(1);
        for (const fn of rafQueue.splice(0)) fn(16);

        expect(order).toEqual(['read1', 'write1']);
        // Strict 0-FPS invariant: no spurious second rAF scheduled for an empty queue!
        expect(rafScheduledCount).toBe(1);
        expect(rafQueue).toHaveLength(0);

        // Now schedule a write that queues a read -> read MUST defer to the next frame (0 read-after-write reflow)
        order.length = 0;
        hub.scheduleWrite(() => {
          order.push('write2');
          hub.scheduleRead(() => {
            order.push('read2');
          });
        });
        expect(rafScheduledCount).toBe(2);
        for (const fn of rafQueue.splice(0)) fn(32);
        expect(order).toEqual(['write2']);
        expect(rafQueue).toHaveLength(1);

        for (const fn of rafQueue.splice(0)) fn(48);
        expect(order).toEqual(['write2', 'read2']);
        expect(rafQueue).toHaveLength(0);
      } finally {
        hub.dispose();
        globalThis.requestAnimationFrame = origRaf;
        globalThis.cancelAnimationFrame = origCaf;
      }
    });

    it('keeps duplicate observeResize callback references independent per AbortSignal and unobserves only after the last signal aborts', () => {
      const origRO = globalThis.ResizeObserver;
      const origRaf = globalThis.requestAnimationFrame;
      const origCaf = globalThis.cancelAnimationFrame;

      const rafQueue: FrameRequestCallback[] = [];
      globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
        rafQueue.push(cb);
        return rafQueue.length;
      }) as typeof requestAnimationFrame;
      globalThis.cancelAnimationFrame = (() => {}) as typeof cancelAnimationFrame;

      let roCb = null as ResizeObserverCallback | null;
      const observed = new Set<Element>();
      const unobserves: Element[] = [];
      class TrackingRO {
        constructor(cb: ResizeObserverCallback) {
          roCb = cb;
        }
        observe(el: Element) {
          observed.add(el);
        }
        unobserve(el: Element) {
          observed.delete(el);
          unobserves.push(el);
        }
        disconnect() {
          observed.clear();
        }
      }
      globalThis.ResizeObserver = TrackingRO as unknown as typeof ResizeObserver;

      const hub = new DomEventHub();
      try {
        const el = document.createElement('div');
        document.body.appendChild(el);
        let curWidth = 200;
        vi.spyOn(el, 'getBoundingClientRect').mockImplementation(() => ({
          top: 0,
          left: 0,
          width: curWidth,
          height: 80,
          right: curWidth,
          bottom: 80,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        }));

        const ac1 = new AbortController();
        const ac2 = new AbortController();
        const seenWidths: number[] = [];
        const sharedCb = (box: { width: number }) => seenWidths.push(box.width);

        hub.observeResize(el, sharedCb, ac1.signal);
        hub.observeResize(el, sharedCb, ac2.signal);
        for (const fn of rafQueue.splice(0)) fn(16);
        expect(seenWidths).toEqual([200, 200]);

        // Abort ONLY signal 1 -> signal 2 MUST stay subscribed and ResizeObserver MUST remain attached!
        ac1.abort();
        expect(unobserves).toEqual([]);
        expect(observed.has(el)).toBe(true);

        seenWidths.length = 0;
        curWidth = 360;
        roCb?.([{ target: el } as unknown as ResizeObserverEntry], {} as ResizeObserver);
        for (const fn of rafQueue.splice(0)) fn(32);
        expect(seenWidths).toEqual([360]);

        // Abort signal 2 -> now ResizeObserver unobserves el and no further deliveries occur
        ac2.abort();
        expect(unobserves).toEqual([el]);
        expect(observed.has(el)).toBe(false);

        seenWidths.length = 0;
        curWidth = 480;
        roCb?.([{ target: el } as unknown as ResizeObserverEntry], {} as ResizeObserver);
        for (const fn of rafQueue.splice(0)) fn(48);
        expect(seenWidths).toEqual([]);
      } finally {
        hub.dispose();
        globalThis.ResizeObserver = origRO;
        globalThis.requestAnimationFrame = origRaf;
        globalThis.cancelAnimationFrame = origCaf;
      }
    });
  });

  // ===========================================================================
  // 4. PerfGovernor Hidden/Blurred Poll Suppression & Sub-Panel Role
  // ===========================================================================
  describe('PerfGovernor adversarial hidden/blurred & sub-panel polling invariants', () => {
    it('suppresses isStreamingActive() while hidden or blurred, honors browser-hole host focus title match, and performs 0 polls on sub-panel across full state transitions', () => {
      vi.useFakeTimers();
      const host = new HostAdapter(document);
      const streamSpy = vi.spyOn(host, 'isStreamingActive').mockReturnValue(true);
      const hasFocusSpy = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
      const holeSpy = vi.spyOn(host, 'hasActiveBrowserHole').mockReturnValue(false);

      let isHidden = true;
      Object.defineProperty(document, 'hidden', {
        configurable: true,
        get: () => isHidden,
      });
      document.title = 'Apogee - Antigravity';

      const primary = new PerfGovernor(host, { pollStreaming: true });
      const subPanel = new PerfGovernor(host, { pollStreaming: false });
      try {
        // 1. Starts hidden -> 0 streaming polls even across multiple 350ms ticks
        expect(primary.state).toBe('hidden');
        expect(subPanel.state).toBe('hidden');
        vi.advanceTimersByTime(1500);
        expect(streamSpy).toHaveBeenCalledTimes(0);

        // 2. Unhides while unfocused -> blurred -> STILL 0 streaming polls
        isHidden = false;
        hasFocusSpy.mockReturnValue(false);
        document.dispatchEvent(new Event('visibilitychange'));
        expect(primary.state).toBe('blurred');
        expect(subPanel.state).toBe('blurred');
        vi.advanceTimersByTime(1500);
        expect(streamSpy).toHaveBeenCalledTimes(0);

        // 3. Browser hole active + mismatched OS title -> stays blurred (0 polls)
        holeSpy.mockReturnValue(true);
        primary.setHostFocus(true, 'Other App Window');
        expect(primary.state).toBe('blurred');
        vi.advanceTimersByTime(700);
        expect(streamSpy).toHaveBeenCalledTimes(0);

        // 4. Browser hole active + matching OS title -> focused -> polling resumes for primary ONLY
        primary.setHostFocus(true, 'Apogee - Antigravity');
        expect(primary.state).toBe('active');
        vi.advanceTimersByTime(350);
        expect(streamSpy).toHaveBeenCalledTimes(1);
        expect(primary.state).toBe('streaming');

        // 5. Sub-panel focuses and cycles through active -> scrolling -> typing -> idle -> blurred -> hidden with 0 polls
        hasFocusSpy.mockReturnValue(true);
        window.dispatchEvent(new Event('focus'));
        expect(subPanel.state).toBe('active');

        window.dispatchEvent(new Event('wheel'));
        expect(subPanel.state).toBe('scrolling');
        vi.advanceTimersByTime(300);
        expect(subPanel.state).toBe('active');

        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
        expect(subPanel.state).toBe('typing');
        vi.advanceTimersByTime(350);
        expect(subPanel.state).toBe('active');

        vi.advanceTimersByTime(5100);
        expect(subPanel.state).toBe('idle');

        // Primary polled during those intervals, now check a sub-panel-only window produces strictly 0 polls
        streamSpy.mockClear();
        primary.dispose();
        vi.advanceTimersByTime(3000);
        expect(streamSpy).toHaveBeenCalledTimes(0);

        isHidden = true;
        document.dispatchEvent(new Event('visibilitychange'));
        expect(subPanel.state).toBe('hidden');
      } finally {
        primary.dispose();
        subPanel.dispose();
        Object.defineProperty(document, 'hidden', { configurable: true, value: false });
      }
    });

    it('detaches AbortSignal listeners on manual unsubscribe and never leaks listeners that self-abort during initial subscribe()', () => {
      const host = new HostAdapter(document);
      vi.spyOn(document, 'hasFocus').mockReturnValue(true);
      const gov = new PerfGovernor(host, { pollStreaming: false });
      try {
        // 1. Manual unsub detaches abort listener from long-lived signal
        const acManual = new AbortController();
        const removeSpy = vi.spyOn(acManual.signal, 'removeEventListener');
        const manualCalls: string[] = [];
        const unsub = gov.subscribe((s) => manualCalls.push(s), acManual.signal);
        expect(manualCalls).toEqual(['active']);
        unsub();
        expect(removeSpy).toHaveBeenCalledWith('abort', expect.any(Function));

        // 2. Listener that synchronously aborts its own signal on initial delivery MUST NOT leak!
        const acSelfAbort = new AbortController();
        const selfAbortCalls: string[] = [];
        gov.subscribe((s) => {
          selfAbortCalls.push(s);
          acSelfAbort.abort();
        }, acSelfAbort.signal);
        expect(selfAbortCalls).toEqual(['active']);

        // Trigger state change -> neither unsubscribed nor self-aborted listener may fire again
        window.dispatchEvent(new Event('wheel'));
        expect(gov.state).toBe('scrolling');
        expect(manualCalls).toEqual(['active']);
        expect(selfAbortCalls).toEqual(['active']);
      } finally {
        gov.dispose();
      }
    });
  });

  // ===========================================================================
  // 5. HostAdapter Fast/Full Parity, Poisoned Nodes, Divider Matrix & color-utils
  // ===========================================================================
  describe('HostAdapter & color-utils adversarial matrix', () => {
    it('enforces divider visibility during maximizing/restoring/opening/closing transitions and hides strictly when settled maximized, while surviving poisoned sibling side-panel nodes', () => {
      mockRect(document.body, { top: 0, left: 0, width: 1600, height: 960 });
      const host = new HostAdapter(document);

      const sheet = document.createElement('div');
      sheet.className = 'agy-sheet';
      sheet.setAttribute('data-side-panel-docked', 'true');
      sheet.setAttribute('data-side-panel-maximized', 'true');

      const split = document.createElement('div');
      split.setAttribute('data-testid', 'aux-pane-split');
      split.setAttribute('data-split-three-layer-slide', 'true');

      const overlaid = document.createElement('div');
      overlaid.setAttribute('data-split-fill-edge', 'right');
      overlaid.setAttribute('data-split-overlaid', 'true');
      const mainBody = document.createElement('div');
      mainBody.setAttribute('data-main-content-body', 'true');
      overlaid.appendChild(mainBody);

      const poisonedPanel = document.createElement('div');
      poisonedPanel.setAttribute('data-side-panel-body', 'true');
      poisonMethod(poisonedPanel, 'closest');

      const validPanel = document.createElement('div');
      validPanel.setAttribute('data-side-panel-body', 'true');
      mockRect(validPanel, { top: 46, left: 900, width: 700, height: 914 });

      split.append(overlaid, poisonedPanel, validPanel);
      sheet.appendChild(split);
      document.body.appendChild(sheet);

      // Every active transition phase keeps validPanel's divider visible despite poisoned sibling
      for (const phase of ['maximizing', 'restoring', 'opening', 'closing']) {
        split.setAttribute('data-split-transition', phase);
        expect(host.collectSidePanelDividers(), `phase=${phase}`).toEqual([validPanel]);
      }

      // Settled maximized (`data-split-transition` cleared or `"false"`) hides divider strictly
      for (const settled of [null, '', 'false']) {
        if (settled === null) split.removeAttribute('data-split-transition');
        else split.setAttribute('data-split-transition', settled);
        expect(host.collectSidePanelDividers(), `settled=${String(settled)}`).toEqual([]);
      }

      expect(host.getCollectorErrorCount()).toBeGreaterThan(0);
    });

    it('keeps fast-path zero-getComputedStyle parity across viewer chrome & browser holes and fails closed on poisoned getAttribute/matches nodes', () => {
      mockRect(document.body, { top: 0, left: 0, width: 1600, height: 960 });
      const host = new HostAdapter(document);

      const toolbar = document.createElement('div');
      toolbar.setAttribute('data-testid', 'media-viewport-toolbar');
      const zoomWell = document.createElement('div');
      zoomWell.setAttribute('data-testid', 'media-zoom-controls');
      const reconnectBanner = document.createElement('div');
      reconnectBanner.setAttribute('data-testid', 'file-viewer-reconnecting-banner');

      const hole = document.createElement('div');
      hole.setAttribute('data-browser-hole', 'true');
      const holeToolbar = document.createElement('div');
      holeToolbar.setAttribute('data-testid', 'media-viewport-toolbar');
      hole.appendChild(holeToolbar);

      const poisoned = document.createElement('div');
      poisonMethod(poisoned, 'matches');

      const wrap = document.createElement('div');
      wrap.append(poisoned, toolbar, zoomWell, reconnectBanner, hole);
      document.body.appendChild(wrap);

      const csSpy = vi.spyOn(window, 'getComputedStyle');
      const fast = host.collectImmediateStageFastTargets([
        makeMutationRecord({
          type: 'childList',
          target: document.body,
          addedNodes: [wrap] as unknown as NodeList,
        }),
      ]);
      expect(csSpy).toHaveBeenCalledTimes(0);

      const full = host.collectViewerChromeTargets();
      expect(fast.toolbarClears).toEqual([toolbar]);
      expect(full.toolbarClears).toEqual([toolbar]);
      expect(fast.floatingWells).toEqual([zoomWell]);
      expect(full.floatingWells).toEqual([zoomWell]);
      expect(fast.stickyBanners).toEqual([reconnectBanner]);
      expect(full.stickyBanners).toEqual([reconnectBanner]);
      expect(fast.toolbarClears).not.toContain(holeToolbar);
    });

    it('handles exhaustive CSS color boundary and hostile inputs in color-utils.ts', () => {
      // Negative/wrapping hue angles & angle units (rad, grad, turn)
      const negHue = parseCssColorRgba('hsl(-60deg, 100%, 50%)');
      expect(negHue).not.toBeNull();
      expect(negHue!.r).toBeCloseTo(1, 5);
      expect(negHue!.g).toBeCloseTo(0, 5);
      expect(negHue!.b).toBeCloseTo(1, 5);

      const gradCyan = parseCssColorRgba('hsl(200grad 100% 50% / 50%)');
      expect(gradCyan).not.toBeNull();
      expect(gradCyan!.r).toBeCloseTo(0, 5);
      expect(gradCyan!.g).toBeCloseTo(1, 5);
      expect(gradCyan!.b).toBeCloseTo(1, 5);
      expect(gradCyan!.a).toBeCloseTo(0.5, 5);

      const radCyan = parseCssColorRgba(`hsl(${Math.PI}rad, 100%, 50%)`);
      expect(radCyan).not.toBeNull();
      expect(radCyan!.g).toBeCloseTo(1, 4);
      expect(radCyan!.b).toBeCloseTo(1, 4);

      // Clamping of out-of-range numeric RGB and alpha values
      expect(parseCssColorRgba('rgb(-50, 999, 127.5, 2.5)')).toEqual({
        r: 0,
        g: 1,
        b: 127.5 / 255,
        a: 1,
      });
      expect(parseCssColorRgba('rgba(255, 255, 255, -0.5)')).toEqual({
        r: 1,
        g: 1,
        b: 1,
        a: 0,
      });

      // Exact alpha cutoff around 0.5 for parseCssColorLuma
      expect(parseCssColorLuma('rgba(255, 255, 255, 0.4999)')).toBeNull();
      expect(parseCssColorLuma('rgba(255, 255, 255, 0.5)')).toBeCloseTo(1, 6);

      // Hostile & malformed color expressions
      const malformed = [
        'rgb(10, 20, 30 / 0.5)',
        'rgb(10 20 30, 0.5)',
        'rgb(10 20 30 0.5)',
        'rgb(10, 20)',
        'rgb(10, 20, 30, 0.5, 1)',
        'rgb(10, , 30)',
        'rgb(10, 20, 30) + rgb(1, 2, 3)',
        'hsl(120, 50, 50%)',
        'hsl(120, 50%, 50)',
        'oklch(0.6 0.1 200 / )',
        'oklch(0.6 0.1 200 / 0.5 extra)',
        'oklch(0.6 0.1)',
        'color(123bad 1 0 0)',
        'color(display-p3 1 0)',
        'env(safe-area-inset-top)',
        'revert',
        'revert-layer',
        '#12345',
        '#1234567',
        '#123456789',
        'rgb(NaN, 0, 0)',
        'rgb(Infinity, 0, 0)',
      ];
      for (const bad of malformed) {
        expect(parseCssColorRgba(bad), `rgba(${bad})`).toBeNull();
        expect(parseCssColorLuma(bad), `luma(${bad})`).toBeNull();
        expect(parseCssColorAlpha(bad), `alpha(${bad})`).toBe(0);
      }
    });

    it('verifies evaluatePopupPhase transition edges and fail-closed isDialogClosed on closed or poisoned dialog trees', () => {
      const host = new HostAdapter(document);

      // evaluatePopupPhase: reopening (data-open + data-ending-style) -> starting, while data-closed flips to ending
      const popup = document.createElement('div');
      popup.setAttribute('data-open', '');
      popup.setAttribute('data-ending-style', '');
      expect(host.evaluatePopupPhase(popup)).toEqual({
        phase: 'starting',
        instant: false,
        reopening: true,
        prePosition: false,
      });
      popup.setAttribute('data-closed', '');
      expect(host.evaluatePopupPhase(popup).phase).toBe('ending');

      // Floating UI pre-positioner (role=presentation, data-open, inline opacity<=0.005) -> starting + prePosition
      const pos = document.createElement('div');
      pos.setAttribute('role', 'presentation');
      pos.setAttribute('data-open', '');
      pos.style.opacity = '0';
      const inner = document.createElement('div');
      pos.appendChild(inner);
      document.body.appendChild(pos);
      expect(host.evaluatePopupPhase(inner)).toEqual({
        phase: 'starting',
        instant: false,
        reopening: false,
        prePosition: true,
      });

      // isDialogClosed fails closed (returns true without throwing) on null, closed ancestor, OR poisoned dialog ancestor
      expect(host.isDialogClosed(null)).toBe(true);
      const modalShell = document.createElement('div');
      modalShell.setAttribute('data-modal-shell', '');
      const dialog = document.createElement('div');
      dialog.setAttribute('role', 'dialog');
      modalShell.appendChild(dialog);
      document.body.appendChild(modalShell);
      expect(host.isDialogClosed(dialog)).toBe(false);

      modalShell.setAttribute('data-state', 'closed');
      expect(host.isDialogClosed(dialog)).toBe(true);
      modalShell.removeAttribute('data-state');
      expect(host.isDialogClosed(dialog)).toBe(false);

      // Poisoning ancestor matches() MUST fail closed (true) rather than throwing
      poisonMethod(modalShell, 'matches');
      expect(host.isDialogClosed(dialog)).toBe(true);
    });
  });
});
