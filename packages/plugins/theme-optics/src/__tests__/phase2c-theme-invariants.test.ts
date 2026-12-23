import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SpringValue, getSpringClockStats, setGlobalSpringClockSuspended } from '@apogee/motion';
import { SoftGlassEngine, clearSoftGlassModuleCaches } from '@apogee/soft-glass';
import themeOpticsPlugin from '../index';
import { sameRegionAFrame } from '../region-a';
import {
  createThemeOpticsHarness,
  flushMicrotasks,
  installManualRaf,
  installMockCanvasContexts,
  makeDefaultConfig,
  mockRect,
  setViewportSize,
  type RafController,
} from './_harness';

describe('Phase 2C theme-optics Invariants (A-1 & A-6)', () => {
  let raf: RafController;
  let restoreCanvas: () => void;

  beforeEach(() => {
    clearSoftGlassModuleCaches();
    document.head.replaceChildren();
    document.body.replaceChildren();
    setViewportSize(1440, 900, 1);
    setGlobalSpringClockSuspended(false, window);
    restoreCanvas = installMockCanvasContexts();
    raf = installManualRaf();
  });

  afterEach(() => {
    setGlobalSpringClockSuspended(false, window);
    raf.restore();
    restoreCanvas();
    clearSoftGlassModuleCaches();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('syncs global spring clock immediately when cfg.theme.motion toggles via onConfig while focused', () => {
    const h = createThemeOpticsHarness({ config: makeDefaultConfig({ theme: { motion: 'precision' } }) });
    const ac = new AbortController();
    const spring = new SpringValue({ initial: 0, perceptualMs: 240, window });
    try {
      spring.setTarget(100);
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      expect(getSpringClockStats(window).rafRunning).toBe(true);

      const offCfg = makeDefaultConfig({ theme: { motion: 'off' } });
      h.setConfig(offCfg);
      themeOpticsPlugin.onConfig?.(offCfg);
      expect(getSpringClockStats(window).rafRunning).toBe(false);

      const precCfg = makeDefaultConfig({ theme: { motion: 'precision' } });
      h.setConfig(precCfg);
      themeOpticsPlugin.onConfig?.(precCfg);
      expect(getSpringClockStats(window).rafRunning).toBe(true);
    } finally {
      spring.dispose();
      ac.abort();
      h.dispose();
    }
  });

  it('unifies sameRegionAFrame with DPR edge tolerance while preserving sidebarWidth equality', () => {
    setViewportSize(1440, 900, 2);
    const base = {
      viewportWidth: 1440,
      viewportHeight: 900,
      sidebarWidth: 240,
      sidebarEdge: 240.0,
      sidebarSettledClosed: false,
      titlebarHeight: 46,
      innerCornerRadius: 12,
    };
    expect(sameRegionAFrame(base, { ...base, sidebarEdge: 240.2 })).toBe(true);
    expect(sameRegionAFrame(base, { ...base, sidebarEdge: 240.3 })).toBe(false);
    expect(sameRegionAFrame(base, { ...base, sidebarWidth: 241, sidebarEdge: 240.1 })).toBe(false);
  });

  it('sampleSplitSlideTiming obeys CSS Transitions cyclic list indexing and validates WAAPI easing', async () => {
    const shell = document.createElement('div');
    shell.className = 'agy-shell';
    const split = document.createElement('div');
    split.setAttribute('data-testid', 'aux-pane-split');
    split.setAttribute('data-split-three-layer-slide', 'true');
    split.setAttribute('data-split-transition', 'maximizing');

    const overlaid = document.createElement('div');
    overlaid.setAttribute('data-split-fill-edge', 'right');
    overlaid.setAttribute('data-split-overlaid', 'true');
    overlaid.appendChild(document.createElement('div'));

    const sliding = document.createElement('div');
    sliding.setAttribute('data-split-sized', '');
    sliding.style.transitionProperty = 'opacity, color, background, width';
    sliding.style.transitionDuration = '150ms, 420ms';
    sliding.style.transitionTimingFunction = 'linear, cubic-bezier(0.22, 1, 0.36, 1)';

    split.append(overlaid, sliding);
    shell.appendChild(split);
    document.body.appendChild(shell);

    mockRect(document.body, { top: 0, left: 0, width: 1440, height: 900 });
    mockRect(shell, { top: 0, left: 0, width: 1440, height: 900 });
    mockRect(split, { top: 0, left: 0, width: 1440, height: 900 });
    mockRect(overlaid, { top: 0, left: 0, width: 720, height: 900 });
    mockRect(sliding, { top: 0, left: 720, width: 720, height: 900 });

    const animateSpy = vi.fn().mockReturnValue({
      cancel: vi.fn(),
      addEventListener: vi.fn(),
      finished: Promise.resolve(),
    });
    overlaid.animate = animateSpy as unknown as typeof overlaid.animate;

    const h = createThemeOpticsHarness({ config: makeDefaultConfig() });
    const ac = new AbortController();
    try {
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf.flushAll();
      await flushMicrotasks();
      raf.flushAll();

      expect(animateSpy).toHaveBeenCalled();
      const opts1 = animateSpy.mock.calls[0][1] as KeyframeAnimationOptions;
      expect(opts1.duration).toBe(420);
      expect(opts1.easing).toBe('cubic-bezier(0.22, 1, 0.36, 1)');

      animateSpy.mockClear();
      mockRect(sliding, { top: 0, left: 0, width: 1440, height: 900 });
      sliding.style.transitionProperty = 'width';
      sliding.style.transitionDuration = '360ms';
      sliding.style.transitionTimingFunction = 'bogus-unbalanced(';
      split.setAttribute('data-split-transition', 'restoring');
      await flushMicrotasks();
      raf.flushAll();

      expect(animateSpy).toHaveBeenCalled();
      const opts2 = animateSpy.mock.calls[0][1] as KeyframeAnimationOptions;
      expect(opts2.duration).toBe(360);
      expect(opts2.easing).toBe('cubic-bezier(0.16, 1, 0.3, 1)');
    } finally {
      ac.abort();
      h.dispose();
    }
  });

  it('suspends floating-button Soft Glass immediately on opacity transitionend/transitioncancel while ignoring transform and grandchild events', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const shell = document.createElement('div');
    shell.className = 'agy-shell';
    const btn = document.createElement('button');
    btn.className = 'agy-scroll-bottom';
    const iconWrap = document.createElement('span');
    const grandchild = document.createElement('i');
    iconWrap.appendChild(grandchild);
    btn.appendChild(iconWrap);
    shell.appendChild(btn);
    document.body.appendChild(shell);

    mockRect(document.body, { top: 0, left: 0, width: 1440, height: 900 });
    mockRect(shell, { top: 0, left: 0, width: 1440, height: 900 });
    mockRect(btn, { top: 700, left: 600, width: 36, height: 36 });

    const suspendCalls: boolean[] = [];
    const origAttach = SoftGlassEngine.prototype.attachSurface;
    const attachSpy = vi
      .spyOn(SoftGlassEngine.prototype, 'attachSurface')
      .mockImplementation(function (this: SoftGlassEngine, el, opts) {
        const handle = origAttach.call(this, el, opts);
        if (opts?.label === 'floating-button') {
          const origSet = handle.setFilterSuspended.bind(handle);
          handle.setFilterSuspended = (s: boolean) => {
            suspendCalls.push(s);
            origSet(s);
          };
        }
        return handle;
      });

    const h = createThemeOpticsHarness({ config: makeDefaultConfig() });
    const ac = new AbortController();
    try {
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf.flushAll();
      await flushMicrotasks();
      raf.flushAll();

      const plate = btn.querySelector<HTMLElement>('[data-apogee-glass-plate="1"]')!;
      expect(plate).not.toBeNull();

      btn.classList.add('opacity-0');
      await flushMicrotasks();
      expect(suspendCalls).toEqual([]);

      const transformEv = new Event('transitionend', { bubbles: true }) as TransitionEvent;
      Object.defineProperty(transformEv, 'propertyName', { value: 'transform' });
      plate.dispatchEvent(transformEv);
      expect(suspendCalls).toEqual([]);

      const deepEv = new Event('transitionend', { bubbles: true }) as TransitionEvent;
      Object.defineProperty(deepEv, 'propertyName', { value: 'opacity' });
      grandchild.dispatchEvent(deepEv);
      expect(suspendCalls).toEqual([]);

      const opacityEv = new Event('transitionend', { bubbles: true }) as TransitionEvent;
      Object.defineProperty(opacityEv, 'propertyName', { value: 'opacity' });
      plate.dispatchEvent(opacityEv);
      expect(suspendCalls).toEqual([true]);

      vi.advanceTimersByTime(200);
      expect(suspendCalls).toEqual([true]);

      // Re-show -> unsuspend synchronously -> hide again -> opacity transitioncancel settles cleanly
      btn.classList.remove('opacity-0');
      await flushMicrotasks();
      expect(suspendCalls).toEqual([true, false]);

      btn.classList.add('opacity-0');
      await flushMicrotasks();
      const cancelEv = new Event('transitioncancel', { bubbles: true }) as TransitionEvent;
      Object.defineProperty(cancelEv, 'propertyName', { value: 'opacity' });
      plate.dispatchEvent(cancelEv);
      expect(suspendCalls).toEqual([true, false, true]);
    } finally {
      attachSpy.mockRestore();
      ac.abort();
      h.dispose();
      vi.useRealTimers();
    }
  });
});
