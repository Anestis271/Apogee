import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SpringValue, getSpringClockStats, setGlobalSpringClockSuspended } from '@apogee/motion';
import { clearSoftGlassModuleCaches } from '@apogee/soft-glass';
import themeOpticsPlugin from '../index';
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

describe('theme-optics Cross-Plugin Lifecycle, MotionTier & #root Replacement Adversarial Suite', () => {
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

  it('suspends global spring clock immediately on initial mount with motion="off" and updates immediately across hot onConfig and onActivity transitions', () => {
    const offCfg = makeDefaultConfig({ theme: { motion: 'off' } });
    const h = createThemeOpticsHarness({ config: offCfg });
    const ac = new AbortController();
    const spring = new SpringValue({ initial: 0, perceptualMs: 240, window });
    try {
      spring.setTarget(100);
      expect(getSpringClockStats(window).rafRunning).toBe(true);

      // Initial mount with motion='off' MUST suspend global spring clock synchronously (0 rAF wait)
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      expect(getSpringClockStats(window).rafRunning).toBe(false);

      // Hot toggle to 'precision' resumes spring clock immediately
      const precCfg = makeDefaultConfig({ theme: { motion: 'precision' } });
      h.setConfig(precCfg);
      themeOpticsPlugin.onConfig?.(precCfg);
      expect(getSpringClockStats(window).rafRunning).toBe(true);

      // Blur suspends spring clock; active restores it; hidden suspends it
      themeOpticsPlugin.onActivity?.('blurred');
      expect(getSpringClockStats(window).rafRunning).toBe(false);
      themeOpticsPlugin.onActivity?.('active');
      expect(getSpringClockStats(window).rafRunning).toBe(true);
      themeOpticsPlugin.onActivity?.('hidden');
      expect(getSpringClockStats(window).rafRunning).toBe(false);

      // Hot toggle back to 'off' keeps clock suspended even when returning to 'active'
      h.setConfig(offCfg);
      themeOpticsPlugin.onConfig?.(offCfg);
      themeOpticsPlugin.onActivity?.('active');
      expect(getSpringClockStats(window).rafRunning).toBe(false);

      // Teardown restores global spring clock to unsuspended
      ac.abort();
      expect(getSpringClockStats(window).rafRunning).toBe(true);
    } finally {
      spring.dispose();
      ac.abort();
      h.dispose();
    }
  });

  it('rebinds shell observers and Soft Glass surfaces cleanly when #root is completely replaced via HostLifecycleStream', async () => {
    const makeRootTree = (label: string) => {
      const root = document.createElement('div');
      root.id = 'root';
      const shell = document.createElement('div');
      shell.className = 'agy-shell';
      shell.setAttribute('data-tree-label', label);
      const card = document.createElement('div');
      card.className = 'surface-composer-card';
      mockRect(shell, { top: 0, left: 0, width: 1440, height: 900 });
      mockRect(card, { top: 760, left: 320, width: 720, height: 92 });
      shell.appendChild(card);
      root.appendChild(shell);
      return { root, shell, card };
    };

    mockRect(document.body, { top: 0, left: 0, width: 1440, height: 900 });
    const tree1 = makeRootTree('v1');
    document.body.appendChild(tree1.root);

    const h = createThemeOpticsHarness({
      config: makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } }),
    });
    const ac = new AbortController();
    try {
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf.flushAll();
      await flushMicrotasks();
      raf.flushAll();

      expect(tree1.card.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');

      // Replace the entire #root node (simulating full React locale/app remount)
      const tree2 = makeRootTree('v2');
      tree1.root.replaceWith(tree2.root);
      await flushMicrotasks(6);
      raf.flushAll();

      expect(tree2.card.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');

      // Subsequent child swap inside new #root/shell continues to re-sync cleanly
      const card3 = document.createElement('div');
      card3.className = 'surface-composer-card';
      mockRect(card3, { top: 760, left: 320, width: 720, height: 96 });
      tree2.shell.replaceChildren(card3);
      await flushMicrotasks(6);
      raf.flushAll();

      expect(card3.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
    } finally {
      ac.abort();
      h.dispose();
    }
  });

  it('leaves strict zero style/DOM residue when mounted with a pre-aborted AbortSignal', () => {
    const h = createThemeOpticsHarness({ config: makeDefaultConfig() });
    const ac = new AbortController();
    ac.abort();
    try {
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf.flushAll();
      expect(document.getElementById('apogee-motion-tokens-css')).toBeNull();
      expect(document.getElementById('apogee-theme-optics-css')).toBeNull();
      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
    } finally {
      h.dispose();
    }
  });
});
