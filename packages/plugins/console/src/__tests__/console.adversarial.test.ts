import fs from 'node:fs';
import path from 'node:path';
import { transform as lightningTransform } from 'lightningcss';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DomEventHub,
  HostAdapter,
  LocalFontLoader,
  PerfGovernor,
  type PluginContext,
  type RpcClient,
} from '@apogee/kernel';
import type { ApogeeConfig } from '@apogee/protocol';
import {
  SoftGlassEngine,
  clearSoftGlassModuleCaches,
  getSharedSoftGlassEngine,
  getSharedSoftGlassRefCount,
  releaseSharedSoftGlassEngine,
} from '@apogee/soft-glass';
import consolePlugin from '../index';

const TRIGGER_STYLE_ID = 'apogee-console-trigger-css';
const CONSOLE_HOST_ID = 'apogee-console-host';

function makeDefaultConfig(): ApogeeConfig {
  return {
    schemaVersion: 3,
    theme: {
      palette: 'zenith-dark',
      followHostScheme: false,
      motion: 'precision',
      horizonAura: true,
      smoothCaret: true,
      streamingInkFade: true,
    },
    softGlass: {
      masterIntensity: 1.08,
      lightPalette: 'prism-sectoral',
    },
    typography: {
      preferVfCjk: true,
      useLocalFonts: false,
      monoFamily: 'Maple Mono',
    },
    wallpaper: {
      enabled: true,
      source: { kind: 'onboarding-ambient-glow' },
      opacity: 1,
      maxFps: 30,
      pauseOnBlur: true,
      pauseOnStreaming: true,
    },
    mascot: {
      enabled: false,
      variant: 'deepy',
      stackable: true,
      pauseOnStreaming: true,
    },
    i18n: {
      enabled: false,
      locale: 'zh-CN',
      localizeSwarm: true,
    },
    telemetry: {
      enabled: true,
      showHomeDashboard: true,
      showQuotaBar: true,
    },
    workbench: {
      effortSlider: true,
      inlineDiff: true,
      omniViewer: true,
      chatMode: false,
      codeFolding: true,
      railOutline: true,
      contextMenuBtw: true,
      composerDraftGuard: true,
      projectPartitions: false,
    },
  };
}

function createHarness(config = makeDefaultConfig()) {
  const host = new HostAdapter(document);
  const domHub = new DomEventHub();
  const perf = new PerfGovernor(host);
  const fontLoader = new LocalFontLoader(
    { origin: 'http://127.0.0.1:43210', token: 'test-token' },
    { doc: document, fetch: vi.fn() as unknown as typeof fetch }
  );
  const rpc = {
    buildMediaUrl: (p: string) => `http://127.0.0.1:43210${p}`,
  } as unknown as RpcClient;
  const patchConfig = vi.fn();

  const ctx: PluginContext = {
    host,
    domHub,
    fontLoader,
    perf,
    rpc,
    surfaceRole: 'primary',
    getConfig: () => config,
    patchConfig,
    getCapabilities: () => null,
    getWallpaperStatus: () => ({
      workerRunning: false,
      paused: true,
      activeFps: 0,
      mediaUrl: null,
      backend: 'off',
      lastError: null,
    }),
    getAdaptivePalette: () => null,
    getTelemetry: () => null,
    getActivePlugins: () => ['console'],
    getDiagnostics: () => host.inspectDiagnostics('primary'),
    onStateChange: () => {},
  };

  return {
    ctx,
    host,
    domHub,
    patchConfig,
    dispose() {
      domHub.dispose();
      perf.dispose();
      fontLoader.dispose();
    },
  };
}

function installManualRaf() {
  const origRaf = globalThis.requestAnimationFrame;
  const origCaf = globalThis.cancelAnimationFrame;
  let nextId = 1;
  const callbacks = new Map<number, FrameRequestCallback>();

  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    const id = nextId++;
    callbacks.set(id, cb);
    return id;
  }) as typeof requestAnimationFrame;

  globalThis.cancelAnimationFrame = ((id: number) => {
    callbacks.delete(id);
  }) as typeof cancelAnimationFrame;

  return {
    flushAll(maxSteps = 8) {
      for (let i = 0; i < maxSteps && callbacks.size > 0; i += 1) {
        const batch = Array.from(callbacks.entries());
        callbacks.clear();
        for (const [, cb] of batch) cb(performance.now());
      }
    },
    restore() {
      callbacks.clear();
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCaf;
    },
  };
}

async function flushMutationsAndRaf(raf: ReturnType<typeof installManualRaf>) {
  await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
  raf.flushAll();
}

describe('Schema v3 Soft Glass: Console Shadow DOM Soft Glass, Minimal Controls & Embedded A Trigger', () => {
  const controllers: AbortController[] = [];
  const harnesses: Array<ReturnType<typeof createHarness>> = [];
  let raf: ReturnType<typeof installManualRaf> | null = null;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    for (const el of Array.from(document.documentElement.children)) {
      if (el !== document.head && el !== document.body) el.remove();
    }
    raf = installManualRaf();
  });

  afterEach(() => {
    for (const ac of controllers.splice(0)) ac.abort();
    for (const h of harnesses.splice(0)) h.dispose();
    while (getSharedSoftGlassRefCount(document) > 0) {
      releaseSharedSoftGlassEngine(document);
    }
    clearSoftGlassModuleCaches();
    raf?.restore();
    raf = null;
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
    for (const el of Array.from(document.documentElement.children)) {
      if (el !== document.head && el !== document.body) el.remove();
    }
  });

  it('mounts native-embedded A trigger, attaches Shadow DOM Soft Glass on open, exposes ONLY Master Intensity + Light Gradient Palette, and releases cleanly on close', () => {
    const sheet = document.createElement('div');
    sheet.className = 'agy-sheet';

    const toolbar = document.createElement('div');
    toolbar.setAttribute('data-testid', 'pane-titlebar-toolbar');

    const moreBtn = document.createElement('button');
    moreBtn.setAttribute('data-testid', 'titlebar-more-actions');
    moreBtn.textContent = '⋮';

    const overviewBtn = document.createElement('button');
    overviewBtn.setAttribute('data-testid', 'toggle-overview');
    overviewBtn.textContent = '≡';

    toolbar.append(moreBtn, overviewBtn);
    sheet.appendChild(toolbar);
    document.body.appendChild(sheet);

    const h = createHarness();
    harnesses.push(h);
    const ac = new AbortController();
    controllers.push(ac);

    consolePlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    const triggerStyle = document.getElementById(TRIGGER_STYLE_ID) as HTMLStyleElement | null;
    expect(triggerStyle).not.toBeNull();
    expect(triggerStyle!.getAttribute('data-apogee-owned')).toBe('1');
    expect(triggerStyle!.textContent).toMatch(/-webkit-app-region:\s*no-drag/i);

    const btn = toolbar.querySelector<HTMLButtonElement>('[data-apogee-trigger="1"]');
    expect(btn).not.toBeNull();
    expect(btn!.textContent).toBe('A');
    expect(Array.from(toolbar.children)).toEqual([moreBtn, overviewBtn, btn]);
    expect(getSharedSoftGlassRefCount(document)).toBe(0);

    // Click A -> opens Shadow DOM .ap-rail and attaches ShadowRoot Soft Glass
    const consoleHost = document.getElementById(CONSOLE_HOST_ID)!;
    const shadow = consoleHost.shadowRoot!;
    expect(shadow.querySelector('.ap-rail')).toBeNull();

    btn!.click();
    expect(btn!.getAttribute('aria-expanded')).toBe('true');
    const rail = shadow.querySelector<HTMLElement>('.ap-rail');
    expect(rail).not.toBeNull();
    expect(rail!.getAttribute('data-apogee-soft-glass')).toBe('1');
    expect(rail!.getAttribute('data-apogee-glass-attached')).toBe('1');
    expect(rail!.style.borderRadius).toBe('12px');
    expect(rail!.style.clipPath).toBe('');
    expect(shadow.querySelector('[result="c_clip_sdf"]')).toBeNull();
    expect(getSharedSoftGlassRefCount(document)).toBe(1);
    // Per-TreeScope SVG <defs> mounted inside ShadowRoot
    expect(shadow.querySelector('svg[data-apogee-owned="1"] defs')).not.toBeNull();

    // Optics tab exposes ONLY 1 range slider (Master Intensity) and 6 Light Gradient Palette presets
    const ranges = shadow.querySelectorAll<HTMLInputElement>('input[type="range"]');
    expect(ranges).toHaveLength(1);
    expect(ranges[0].min).toBe('0');
    expect(ranges[0].max).toBe('3');
    expect(ranges[0].step).toBe('0.05');

    const lightButtons = Array.from(shadow.querySelectorAll<HTMLButtonElement>('.ap-light-chip'));
    expect(lightButtons.map((b) => b.textContent)).toEqual([
      'Prism',
      'Aurora',
      'Warm Gold',
      'Ice Cyan',
      'Soft Light',
      'Auto',
    ]);

    // Zero legacy frosted materiality labels
    expect(rail!.textContent).not.toContain('Well Opacity');
    expect(rail!.textContent).not.toContain('Shell Blur');
    expect(rail!.textContent).not.toContain('GPU Blur');

    // Click Auto preset -> patches softGlass.lightPalette
    lightButtons[5].click();
    expect(h.patchConfig).toHaveBeenCalledWith({
      softGlass: { masterIntensity: 1.08, lightPalette: 'auto-stage' },
    });

    // Core tab shows live Soft Glass Surfaces & Point Light diagnostics
    const coreTab = Array.from(shadow.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
      (t) => t.textContent === 'Core'
    );
    expect(coreTab).toBeDefined();
    coreTab!.click();
    expect(rail!.textContent).toContain('Soft Glass Surfaces');
    expect(rail!.textContent).toContain('Point Light');

    // Click A again -> closes .ap-rail, detaches ShadowRoot Soft Glass, and releases shared engine
    btn!.click();
    expect(btn!.getAttribute('aria-expanded')).toBe('false');
    expect(shadow.querySelector('.ap-rail')).toBeNull();
    expect(shadow.querySelector('svg[data-apogee-owned="1"]')).toBeNull();
    expect(getSharedSoftGlassRefCount(document)).toBe(0);
  });

  it('re-attaches A trigger across titlebar remounts and leaves zero residue on abort while open', async () => {
    const shell = document.createElement('div');
    shell.setAttribute('data-testid', 'workbench-shell');

    const sidebar = document.createElement('aside');
    sidebar.setAttribute('data-testid', 'sidebar-split');

    const titleBar = document.createElement('header');
    titleBar.setAttribute('data-testid', 'title-menu-bar');

    const toolbar1 = document.createElement('div');
    toolbar1.setAttribute('data-testid', 'pane-titlebar-toolbar');
    const more1 = document.createElement('button');
    more1.setAttribute('data-testid', 'titlebar-more-actions');
    more1.textContent = '⋮';
    toolbar1.appendChild(more1);
    titleBar.appendChild(toolbar1);

    shell.append(sidebar, titleBar);
    document.body.appendChild(shell);

    const h = createHarness();
    harnesses.push(h);
    const ac = new AbortController();
    controllers.push(ac);

    consolePlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    expect(toolbar1.querySelector('[data-apogee-trigger="1"]')).not.toBeNull();

    toolbar1.remove();
    const toolbar2 = document.createElement('div');
    toolbar2.setAttribute('data-testid', 'pane-titlebar-toolbar');
    const more2 = document.createElement('button');
    more2.setAttribute('data-testid', 'titlebar-more-actions');
    more2.textContent = '⋮';
    const overview2 = document.createElement('button');
    overview2.textContent = '≡';
    toolbar2.append(more2, overview2);
    titleBar.appendChild(toolbar2);

    await flushMutationsAndRaf(raf!);

    const reattachedBtn = toolbar2.querySelector<HTMLButtonElement>('[data-apogee-trigger="1"]');
    expect(reattachedBtn).not.toBeNull();
    expect(Array.from(toolbar2.children)).toEqual([more2, overview2, reattachedBtn]);

    // Open rail before abort, then abort -> ZERO DOM/style/engine residue anywhere
    reattachedBtn!.click();
    expect(getSharedSoftGlassRefCount(document)).toBe(1);

    ac.abort();
    raf!.flushAll();

    expect(getSharedSoftGlassRefCount(document)).toBe(0);
    expect(document.getElementById(CONSOLE_HOST_ID)).toBeNull();
    expect(document.getElementById(TRIGGER_STYLE_ID)).toBeNull();
    expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
    expect(document.querySelectorAll('[data-apogee-trigger="1"]')).toHaveLength(0);
    expect(Array.from(toolbar2.children)).toEqual([more2, overview2]);
  });

  it('uses no-drag fallback trigger when titlebar toolbar is absent, closes on Escape, shares ref-counted SoftGlassEngine, and patches Master Intensity + Light Palette cleanly', async () => {
    const consoleCss = fs.readFileSync(path.resolve(import.meta.dirname, '../console.css'), 'utf8');
    expect(consoleCss).toMatch(/-webkit-app-region:\s*no-drag/i);
    expect(consoleCss).toMatch(/\.ap-rail\[data-apogee-soft-glass='1'\]\s*\{[\s\S]*?background:\s*rgba\(255,\s*255,\s*255,\s*0\.002\)/i);
    expect(consoleCss).not.toContain('-webkit-backdrop-filter');

    // Pre-acquire shared engine (simulating theme-optics active)
    const preEngine = getSharedSoftGlassEngine(document);
    expect(getSharedSoftGlassRefCount(document)).toBe(1);

    const h = createHarness();
    harnesses.push(h);
    const ac = new AbortController();
    controllers.push(ac);

    consolePlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    // No host titlebar toolbar -> fixed .ap-trigger fallback inside ShadowRoot
    const consoleHost = document.getElementById(CONSOLE_HOST_ID)!;
    const shadow = consoleHost.shadowRoot!;
    const fallbackTrigger = shadow.querySelector<HTMLButtonElement>('button.ap-trigger');
    expect(fallbackTrigger).not.toBeNull();
    expect(fallbackTrigger!.textContent?.trim()).toBe('A');
    expect(getSharedSoftGlassRefCount(document)).toBe(1);

    // Open via fallback trigger -> refCount increments to 2 (shared with theme-optics!)
    fallbackTrigger!.click();
    expect(getSharedSoftGlassRefCount(document)).toBe(2);
    const rail = shadow.querySelector<HTMLElement>('.ap-rail');
    expect(rail).not.toBeNull();
    expect(rail!.getAttribute('data-apogee-glass-attached')).toBe('1');
    expect(preEngine.getSurfaceCount()).toBe(1);

    // Verify zero legacy blur/strategy controls anywhere in Console Optics tab
    expect(rail!.textContent).not.toMatch(/BlurStrategy|wellOpacity|shellBlur|canvasScrimOpacity/i);

    // Change Master Intensity slider -> patches softGlass.masterIntensity
    const slider = shadow.querySelector<HTMLInputElement>('input[type="range"]')!;
    slider.value = '2.4';
    slider.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    expect(h.patchConfig).toHaveBeenCalledWith({
      softGlass: { masterIntensity: 2.4, lightPalette: 'prism-sectoral' },
    });

    // Escape key closes rail & releases Console's ref without disposing preEngine
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(shadow.querySelector('.ap-rail')).toBeNull();
    expect(shadow.querySelector('svg[data-apogee-owned="1"]')).toBeNull();
    expect(getSharedSoftGlassRefCount(document)).toBe(1);
    expect(preEngine.isDisposed()).toBe(false);

    // Now mount New Conversation titlebar toolbar (only ⋮ button, no overview toggle) -> transitions to embedded A
    const toolbar = document.createElement('div');
    toolbar.setAttribute('data-testid', 'pane-titlebar-toolbar');
    const moreBtn = document.createElement('button');
    moreBtn.setAttribute('data-testid', 'titlebar-more-actions');
    moreBtn.textContent = '⋮';
    toolbar.appendChild(moreBtn);
    document.body.appendChild(toolbar);

    await flushMutationsAndRaf(raf!);
    expect(toolbar.querySelector('[data-apogee-trigger="1"]')).not.toBeNull();
    expect(shadow.querySelector('button.ap-trigger')).toBeNull();

    // Abort console while closed & release preEngine -> 0 residue
    ac.abort();
    expect(toolbar.querySelector('[data-apogee-trigger="1"]')).toBeNull();
    releaseSharedSoftGlassEngine(document);
    expect(getSharedSoftGlassRefCount(document)).toBe(0);
    expect(preEngine.isDisposed()).toBe(true);
  });

  it('preserves pure Demo #ffffff01 zero-veil base & no-drag across LightningCSS minification and built console.js', () => {
    const consoleCss = fs.readFileSync(path.resolve(import.meta.dirname, '../console.css'), 'utf8');
    const assertConsoleMinified = (cssText: string) => {
      expect(cssText).not.toContain('-webkit-backdrop-filter');
      const railGlassRule = cssText.match(/\.ap-rail\[data-apogee-soft-glass="1"\]\{[^}]+\}/)?.[0];
      expect(railGlassRule).toBeDefined();
      expect(railGlassRule!).toContain('background:#ffffff01');
      expect(railGlassRule!).not.toContain('color-mix(');

      const triggerRule = cssText.match(/\.ap-trigger\{[^}]+\}/)?.[0];
      expect(triggerRule).toBeDefined();
      expect(triggerRule!).toContain('-webkit-app-region:no-drag');

      const railRule = cssText.match(/\.ap-rail\{[^}]+\}/)?.[0];
      expect(railRule).toBeDefined();
      expect(railRule!).toContain('-webkit-app-region:no-drag');
    };

    const minified = new TextDecoder().decode(
      lightningTransform({
        filename: 'console.css',
        code: Buffer.from(consoleCss, 'utf8'),
        minify: true,
      }).code
    );
    assertConsoleMinified(minified);

    const builtPath = path.resolve(
      import.meta.dirname,
      '../../../../crates/apogee-daemon/embedded-dist/plugins/console.js'
    );
    if (fs.existsSync(builtPath)) {
      const builtJs = fs.readFileSync(builtPath, 'utf8');
      assertConsoleMinified(builtJs);
      expect(builtJs).toMatch(/-webkit-app-region:\s*no-drag/);
    }
  });

  it('attaches .ap-rail with squircleExponent: 2.0, inherits native --card-radius (12px) over composer (20px), updates radius dynamically, and restores border-radius on close', () => {
    const insetShell = document.createElement('div');
    insetShell.className = 'agy-inset-shell';
    insetShell.style.setProperty('--card-radius', '12px');

    const composer = document.createElement('div');
    composer.className = 'surface-composer-card';
    composer.style.borderRadius = '20px';
    insetShell.appendChild(composer);
    document.body.appendChild(insetShell);

    const attachSpy = vi.spyOn(SoftGlassEngine.prototype, 'attachSurface');
    const h = createHarness();
    harnesses.push(h);
    const ac = new AbortController();
    controllers.push(ac);

    consolePlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    // Open console via Alt+Shift+A
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', altKey: true, shiftKey: true, bubbles: true }));
    raf!.flushAll();

    expect(attachSpy).toHaveBeenCalledTimes(1);
    const [, attachOpts] = attachSpy.mock.calls[0];
    expect(attachOpts?.shape).toEqual({ kind: 'rect' });
    expect(attachOpts?.params?.squircleExponent).toBe(2.0);
    expect(attachOpts?.params?.cornerRadius).toBe(12);

    const shadow = document.getElementById(CONSOLE_HOST_ID)!.shadowRoot!;
    const rail = shadow.querySelector<HTMLElement>('.ap-rail')!;
    expect(rail.style.borderRadius).toBe('12px');
    expect(rail.style.clipPath).toBe('');
    expect(shadow.querySelector('[result="c_clip_sdf"]')).toBeNull();

    // Update native panel radius dynamically -> rail tracks new circular radius with zero c_clip_sdf
    insetShell.style.setProperty('--card-radius', '14px');
    window.dispatchEvent(new Event('resize'));
    raf!.flushAll();

    expect(rail.style.borderRadius).toBe('14px');
    expect(rail.style.clipPath).toBe('');
    expect(shadow.querySelector('[result="c_clip_sdf"]')).toBeNull();

    // Close console -> restores inline border-radius on rail before teardown & cleans ShadowRoot SVG
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(rail.style.borderRadius).toBe('');
    expect(shadow.querySelector('.ap-rail')).toBeNull();
    expect(shadow.querySelector('svg[data-apogee-owned="1"]')).toBeNull();
  });
});
