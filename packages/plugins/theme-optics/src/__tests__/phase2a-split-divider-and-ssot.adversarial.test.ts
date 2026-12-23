import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearSoftGlassModuleCaches,
  getSharedSoftGlassRefCount,
  releaseSharedSoftGlassEngine,
} from '@apogee/soft-glass';
import themeOpticsPlugin from '../index';
import {
  createThemeOpticsHarness,
  installManualRaf,
  mockRect,
  setViewportSize,
  type RafController,
} from './_harness';

const createHarness = (options?: Parameters<typeof createThemeOpticsHarness>[0]) =>
  createThemeOpticsHarness({ withLocale: true, ...options });

function mountThreeLayerSplitWorkbench() {
  const shell = document.createElement('div');
  shell.className = 'agy-shell';
  const insetShell = document.createElement('div');
  insetShell.className = 'agy-inset-shell';

  const sidebarNav = document.createElement('div');
  sidebarNav.setAttribute('role', 'navigation');
  sidebarNav.className = 'bg-sidebar';
  mockRect(sidebarNav, { top: 0, left: 0, width: 280, height: 960 });

  const sheet = document.createElement('div');
  sheet.className = 'agy-sheet';
  sheet.setAttribute('data-side-panel-docked', 'true');
  mockRect(sheet, { top: 0, left: 280, width: 1320, height: 960 });

  const auxSplit = document.createElement('div');
  auxSplit.setAttribute('data-testid', 'aux-pane-split');
  auxSplit.setAttribute('data-split-three-layer-slide', 'true');
  mockRect(auxSplit, { top: 0, left: 280, width: 1320, height: 960 });

  const overlaidPane = document.createElement('div');
  overlaidPane.setAttribute('data-split-fill-edge', 'right');
  overlaidPane.setAttribute('data-split-overlaid', 'false');
  mockRect(overlaidPane, { top: 0, left: 280, width: 700, height: 960 });

  const overlaidInner = document.createElement('div');
  mockRect(overlaidInner, { top: 0, left: 280, width: 700, height: 960 });

  const header = document.createElement('div');
  header.setAttribute('data-main-content-header', 'true');
  mockRect(header, { top: 0, left: 280, width: 700, height: 46 });

  const mainBody = document.createElement('div');
  mainBody.setAttribute('data-main-content-body', 'true');
  mockRect(mainBody, { top: 46, left: 280, width: 700, height: 914 });

  overlaidInner.append(header, mainBody);
  overlaidPane.appendChild(overlaidInner);

  const sash = document.createElement('div');
  sash.setAttribute('data-split-sash', 'true');

  const slidingPane = document.createElement('div');
  slidingPane.setAttribute('data-split-sized', 'true');
  slidingPane.style.transitionDuration = '500ms';
  mockRect(slidingPane, { top: 0, left: 980, width: 620, height: 960 });

  const holeAncestor = document.createElement('div');
  holeAncestor.className = 'browser-hole-ancestor';
  mockRect(holeAncestor, { top: 0, left: 980, width: 620, height: 960 });

  const sidePanelBody = document.createElement('div');
  sidePanelBody.setAttribute('data-side-panel-body', 'true');
  mockRect(sidePanelBody, { top: 46, left: 980, width: 620, height: 914 });

  holeAncestor.appendChild(sidePanelBody);
  slidingPane.appendChild(holeAncestor);
  auxSplit.append(overlaidPane, sash, slidingPane);
  sheet.appendChild(auxSplit);
  insetShell.append(sidebarNav, sheet);
  shell.appendChild(insetShell);
  document.body.appendChild(shell);

  return { shell, sheet, auxSplit, overlaidPane, mainBody, slidingPane, sidePanelBody };
}

function makeTransitionEvent(type: 'transitionend' | 'transitioncancel', propertyName: string): Event {
  const ev = new Event(type, { bubbles: true });
  Object.defineProperty(ev, 'propertyName', { value: propertyName });
  return ev;
}

async function flushMicrotasks(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

describe('Phase 2A Adversarial: Q1 Split Divider Lifecycle, slidingPane transitionend Deferral & A-3 Zero Leaked Host Attrs', () => {
  const activeControllers: AbortController[] = [];
  const activeHarnesses: Array<ReturnType<typeof createHarness>> = [];
  let raf: RafController | null = null;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    for (const attr of Array.from(document.documentElement.attributes)) {
      if (attr.name.startsWith('data-apogee-')) {
        document.documentElement.removeAttribute(attr.name);
      }
    }
    setViewportSize(1600, 960);
    raf = installManualRaf();
  });

  afterEach(() => {
    for (const ac of activeControllers.splice(0)) ac.abort();
    for (const h of activeHarnesses.splice(0)) h.dispose();
    while (getSharedSoftGlassRefCount(document) > 0) {
      releaseSharedSoftGlassEngine(document);
    }
    clearSoftGlassModuleCaches();
    vi.useRealTimers();
    raf?.restore();
    raf = null;
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('Q1: keeps vertical divider visible across maximize slide, window drag, rapid double-click reversals, and restores it in 0 rAFs on restore Frame 0 — hiding it ONLY when settled maximized', async () => {
    const dom = mountThreeLayerSplitWorkbench();
    const h = createHarness();
    activeHarnesses.push(h);
    const ac = new AbortController();
    activeControllers.push(ac);

    const scrimSpy = vi.spyOn(h.host, 'collectStageScrimOverlays');
    const sidebarFadeSpy = vi.spyOn(h.host, 'collectSidebarRowFades');

    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    // 1. Docked at rest: divider visible
    expect(dom.sidePanelBody.getAttribute('data-apogee-region-b-body')).toBe('1');
    expect(dom.sidePanelBody.getAttribute('data-apogee-side-panel-divider')).toBe('1');

    // 2. Maximize starts: host sets data-side-panel-maximized="true" AND data-split-transition="maximizing"
    scrimSpy.mockClear();
    sidebarFadeSpy.mockClear();
    dom.sheet.setAttribute('data-side-panel-maximized', 'true');
    dom.auxSplit.setAttribute('data-split-transition', 'maximizing');
    await flushMicrotasks();

    // Divider MUST remain visible during maximizing (0 rAFs)
    expect(dom.sidePanelBody.getAttribute('data-apogee-side-panel-divider')).toBe('1');

    // 2b. Window drag mid-maximizing triggers window resize -> primarySync runs -> divider MUST STAY VISIBLE!
    setViewportSize(1480, 920);
    window.dispatchEvent(new Event('resize'));
    raf!.flushAll();
    expect(dom.sidePanelBody.getAttribute('data-apogee-side-panel-divider')).toBe('1');

    // 2c. Rapid double-click reversal mid-slide: maximizing -> restoring (with transitioncancel) -> maximizing
    scrimSpy.mockClear();
    sidebarFadeSpy.mockClear();
    dom.auxSplit.setAttribute('data-split-transition', 'restoring');
    dom.slidingPane.dispatchEvent(makeTransitionEvent('transitioncancel', 'width'));
    await flushMicrotasks();
    raf!.flushAll();
    expect(dom.sidePanelBody.getAttribute('data-apogee-side-panel-divider')).toBe('1');
    // transitioncancel while still transitioning MUST NOT prematurely run heavy collectors!
    expect(scrimSpy).toHaveBeenCalledTimes(0);
    expect(sidebarFadeSpy).toHaveBeenCalledTimes(0);

    dom.auxSplit.setAttribute('data-split-transition', 'maximizing');
    await flushMicrotasks();
    expect(dom.sidePanelBody.getAttribute('data-apogee-side-panel-divider')).toBe('1');

    // 3. Settle maximized: remove data-split-transition + stamp data-split-overlaid="true" -> divider DISAPPEARS!
    dom.overlaidPane.setAttribute('data-split-overlaid', 'true');
    dom.auxSplit.removeAttribute('data-split-transition');
    await flushMicrotasks();
    expect(dom.sidePanelBody.getAttribute('data-apogee-side-panel-divider')).toBeNull();
    raf!.flushAll();
    expect(dom.sidePanelBody.getAttribute('data-apogee-side-panel-divider')).toBeNull();

    // 4. Restore starts (Frame 0!): data-split-transition="restoring" while overlaid="true" still present
    //    and overlaidPane starts at 0px width -> divider MUST REAPPEAR IMMEDIATELY IN 0 rAFs while heavy scans stay deferred!
    scrimSpy.mockClear();
    sidebarFadeSpy.mockClear();
    mockRect(dom.overlaidPane, { top: 0, left: 280, width: 0, height: 960 });
    mockRect(dom.mainBody, { top: 46, left: 280, width: 0, height: 914 });
    dom.auxSplit.setAttribute('data-split-transition', 'restoring');

    await flushMicrotasks(); // ZERO rAF ticks!
    expect(
      dom.sidePanelBody.getAttribute('data-apogee-side-panel-divider'),
      'divider MUST reappear immediately on Frame 0 of restore slide'
    ).toBe('1');
    expect(scrimSpy).toHaveBeenCalledTimes(0);
    expect(sidebarFadeSpy).toHaveBeenCalledTimes(0);

    // 5. Settle restored -> divider stays visible and catch-up primary sync runs ONCE
    mockRect(dom.overlaidPane, { top: 0, left: 280, width: 700, height: 960 });
    mockRect(dom.mainBody, { top: 46, left: 280, width: 700, height: 914 });
    dom.sheet.setAttribute('data-side-panel-maximized', 'false');
    dom.overlaidPane.setAttribute('data-split-overlaid', 'false');
    dom.auxSplit.removeAttribute('data-split-transition');
    await flushMicrotasks();
    raf!.flushAll();

    expect(dom.sidePanelBody.getAttribute('data-apogee-side-panel-divider')).toBe('1');
    expect(scrimSpy).toHaveBeenCalledTimes(1);
    expect(sidebarFadeSpy).toHaveBeenCalledTimes(1);
  });

  it('Q1: flushes deferred primary sync via slidingPane transitionend without waiting 650ms, ignores unrelated properties & bubbled children, and coalesces with attribute removal to 1 sync', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const dom = mountThreeLayerSplitWorkbench();
    const h = createHarness();
    activeHarnesses.push(h);
    const ac = new AbortController();
    activeControllers.push(ac);

    const scrimSpy = vi.spyOn(h.host, 'collectStageScrimOverlays');

    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    // Start maximizing and defer primary sync
    scrimSpy.mockClear();
    dom.auxSplit.setAttribute('data-split-transition', 'maximizing');
    await flushMicrotasks();
    raf!.flushAll();
    expect(scrimSpy).toHaveBeenCalledTimes(0);

    // Bubbled transitionend from child inside slidingPane MUST be ignored
    dom.sidePanelBody.dispatchEvent(makeTransitionEvent('transitionend', 'width'));
    await flushMicrotasks();
    raf!.flushAll();
    expect(scrimSpy).toHaveBeenCalledTimes(0);

    // Unrelated propertyName on slidingPane MUST be ignored
    dom.slidingPane.dispatchEvent(makeTransitionEvent('transitionend', 'background-color'));
    await flushMicrotasks();
    raf!.flushAll();
    expect(scrimSpy).toHaveBeenCalledTimes(0);

    // Real width transitionend on slidingPane flushes immediately (0ms timer advance — BEFORE 650ms!)
    dom.slidingPane.dispatchEvent(makeTransitionEvent('transitionend', 'width'));
    await flushMicrotasks();
    raf!.flushAll();
    expect(scrimSpy).toHaveBeenCalledTimes(1);

    // Advancing timers past 650ms MUST NOT double-fire the safety fallback!
    vi.advanceTimersByTime(1000);
    raf!.flushAll();
    expect(scrimSpy).toHaveBeenCalledTimes(1);

    // Cleanly remove transition attr and test same-turn coalescing (transitionend + removeAttribute -> 1 sync)
    dom.auxSplit.removeAttribute('data-split-transition');
    await flushMicrotasks();
    raf!.flushAll();
    scrimSpy.mockClear();

    dom.auxSplit.setAttribute('data-split-transition', 'restoring');
    await flushMicrotasks();
    expect(scrimSpy).toHaveBeenCalledTimes(0);

    dom.slidingPane.dispatchEvent(makeTransitionEvent('transitionend', 'width'));
    dom.auxSplit.removeAttribute('data-split-transition');
    await flushMicrotasks();
    raf!.flushAll();
    expect(scrimSpy).toHaveBeenCalledTimes(1);
  });

  it('Q1: re-arms safety timeout on rapid double-click reversal without mid-slide premature flush, refuses timer starvation under stuck-phase childList spam, rebinds remounted slidingPane, and ignores unrelated running CSS transitions', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const dom = mountThreeLayerSplitWorkbench();
    const h = createHarness();
    activeHarnesses.push(h);
    const ac = new AbortController();
    activeControllers.push(ac);

    const scrimSpy = vi.spyOn(h.host, 'collectStageScrimOverlays');

    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    // 1. Start maximizing at t=0 (safety deadline = 650ms). At t=400ms, user rapidly reverses to restoring!
    scrimSpy.mockClear();
    dom.auxSplit.setAttribute('data-split-transition', 'maximizing');
    await flushMicrotasks();
    vi.advanceTimersByTime(400);

    dom.auxSplit.setAttribute('data-split-transition', 'restoring');
    dom.slidingPane.dispatchEvent(makeTransitionEvent('transitioncancel', 'width'));
    await flushMicrotasks();

    // At t=700ms (past original 650ms deadline, mid-way through reversed restore slide): MUST NOT have flushed yet!
    vi.advanceTimersByTime(300);
    raf!.flushAll();
    expect(scrimSpy).toHaveBeenCalledTimes(0);

    // At t=400 + 650 = 1050ms: if host still hasn't cleared data-split-transition, bounded safety timer flushes ONCE!
    vi.advanceTimersByTime(400);
    raf!.flushAll();
    expect(scrimSpy).toHaveBeenCalledTimes(1);

    // Reset to idle
    dom.auxSplit.removeAttribute('data-split-transition');
    await flushMicrotasks();
    raf!.flushAll();
    scrimSpy.mockClear();

    // 2. Non-transition virtualizer childList spam during a stuck phase MUST NOT starve the 650ms safety timer!
    dom.auxSplit.setAttribute('data-split-transition', 'maximizing');
    await flushMicrotasks();
    for (let step = 0; step < 5; step += 1) {
      vi.advanceTimersByTime(100);
      const noise = document.createElement('div');
      dom.sidePanelBody.appendChild(noise);
      await flushMicrotasks();
    }
    expect(scrimSpy).toHaveBeenCalledTimes(0);
    // 500ms elapsed; advancing 200ms more crosses 650ms -> safety timer MUST fire despite continuous childList noise!
    vi.advanceTimersByTime(200);
    raf!.flushAll();
    expect(scrimSpy).toHaveBeenCalledTimes(1);

    // Reset to idle
    dom.auxSplit.removeAttribute('data-split-transition');
    await flushMicrotasks();
    raf!.flushAll();
    scrimSpy.mockClear();

    // 3. Remounted slidingPane mid-transition gets rebound AND unrelated running background-color transition
    //    does NOT block genuine `width` transitionend from flushing immediately!
    dom.auxSplit.setAttribute('data-split-transition', 'maximizing');
    await flushMicrotasks();

    const replacementSliding = document.createElement('div');
    replacementSliding.setAttribute('data-split-sized', 'true');
    replacementSliding.style.transitionDuration = '500ms';
    mockRect(replacementSliding, { top: 0, left: 980, width: 620, height: 960 });
    Object.defineProperty(replacementSliding, 'getAnimations', {
      configurable: true,
      value: () => [{ playState: 'running', transitionProperty: 'background-color' }],
    });
    dom.slidingPane.replaceWith(replacementSliding);
    await flushMicrotasks();

    replacementSliding.dispatchEvent(makeTransitionEvent('transitionend', 'width'));
    await flushMicrotasks();
    raf!.flushAll();
    expect(scrimSpy).toHaveBeenCalledTimes(1);
  });

  it('A-3 static audit: production packages/plugins/theme-optics/src/*.ts contains ZERO leaked raw host attributes or Tailwind opacity-0 checks', () => {
    const srcDir = path.resolve(import.meta.dirname, '..');
    const leakedPattern =
      /['"](?:data-(?:open|closed|starting-style|ending-style|instant|state|layout|cards-overlay|sidebar-closed|side-panel-docked|side-panel-maximized|split-transition|split-overlaid|has-browser-hole|browser-hole|selected|active|visible|mode|has-status|modal-shell|theme)|aria-(?:current|selected|expanded)|opacity-0)['"]/;
    const hits: string[] = [];

    for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.ts') || entry.name.endsWith('.test.ts')) {
        continue;
      }
      const raw = fs.readFileSync(path.join(srcDir, entry.name), 'utf8');
      // Strip block & line comments so doc comments describing host behavior don't false-positive.
      const codeOnly = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
      const match = leakedPattern.exec(codeOnly);
      if (match) {
        hits.push(`${entry.name}: ${match[0]}`);
      }
    }

    expect(hits, 'theme-optics production TS must route all host attributes through HostAdapter').toEqual([]);
  });
});
