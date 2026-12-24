import fs from 'node:fs';
import path from 'node:path';
import { transform as lightningTransform } from 'lightningcss';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SUPPORTED_HOST_LOCALES,
  DomEventHub,
  HOST_LOCALE_API,
  HostAdapter,
  HostLifecycleStream,
  LocalFontLoader,
  PerfGovernor,
  type HostLocaleState,
  type PluginContext,
  type RpcClient,
} from '@apogee/kernel';
import type {
  AdaptivePalette,
  ApogeeConfig,
  ApogeeConfigPatch,
  RememberedStageSources,
  WallpaperStatus,
} from '@apogee/protocol';
import {
  COLOR_THEME_PRESET_ORDER,
  COLOR_THEME_PRESETS,
  SoftGlassEngine,
  clearSoftGlassModuleCaches,
  getSharedSoftGlassEngine,
  getSharedSoftGlassRefCount,
  releaseSharedSoftGlassEngine,
} from '@apogee/soft-glass';
import consolePlugin, {
  buildDefaultConfigResetPatch,
  inferMediaSourceKind,
  normalizeMediaPathInput,
} from '../index';
import { formatHostI18nDiagnostic, formatLocaleNativeName, getConsoleMessages } from '../i18n';

const TRIGGER_STYLE_ID = 'apogee-console-trigger-css';
const CONSOLE_HOST_ID = 'apogee-console-host';

function makeDefaultConfig(): ApogeeConfig {
  return {
    schemaVersion: 4,
    theme: {
      colorScheme: {
        mode: 'preset',
        preset: 'prism',
      },
      motion: 'precision',
      smoothCaret: true,
      streamingInkFade: true,
    },
    softGlass: {
      masterIntensity: 1.65,
      pureWhiteLight: false,
    },
    typography: {
      preferVfCjk: true,
      useLocalFonts: false,
      monoFamily: 'Maple Mono',
    },
    wallpaper: {
      source: { kind: 'aurora-ripple' },
      readabilityVeil: 0,
      glassVeilRelief: 0,
      pixelated: false,
      maxFps: 30,
      pauseOnBlur: true,
      pauseOnStreaming: true,
      auroraRipple: {
        frameRate: 'native',
        auroraIntensity: 0.3,
        dotWaveIntensity: 0.35,
        matrixOpacity: 0.4,
        motionSpeed: 1.0,
        edgeAurora: true,
        clickRipple: true,
        interactiveHover: true,
      },
      rememberedSources: {
        staticImagePath: '',
        videoLoopPath: '',
        weWorkshopId: '',
        weBakedVideoPath: '',
        weSceneTitle: '',
      },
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

function createHarness(
  initialConfig = makeDefaultConfig(),
  initialHostLocale?: HostLocaleState
) {
  let config = initialConfig;
  let hostLocaleState: HostLocaleState | undefined = initialHostLocale;
  let adaptivePalette: AdaptivePalette | null = null;
  let wallpaperStatus: WallpaperStatus = {
    workerRunning: false,
    paused: true,
    activeFps: 0,
    mediaUrl: null,
    backend: 'off',
    lastError: null,
  };
  const stateListeners = new Set<() => void>();
  const host = new HostAdapter(document);
  const domHub = new DomEventHub();
  const lifecycle = new HostLifecycleStream(host, domHub, document);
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
    lifecycle,
    fontLoader,
    perf,
    rpc,
    surfaceRole: 'primary',
    locale: HOST_LOCALE_API,
    getConfig: () => config,
    patchConfig,
    getCapabilities: () => null,
    getWallpaperStatus: () => wallpaperStatus,
    getAdaptivePalette: () => adaptivePalette,
    getTelemetry: () => null,
    ...(initialHostLocale ? { getHostLocale: () => hostLocaleState! } : {}),
    getActivePlugins: () => ['console'],
    getDiagnostics: () => host.inspectDiagnostics('primary'),
    onStateChange: (fn, signal) => {
      stateListeners.add(fn);
      signal.addEventListener('abort', () => stateListeners.delete(fn), { once: true });
    },
  };

  return {
    ctx,
    host,
    domHub,
    patchConfig,
    setConfig(next: ApogeeConfig) {
      config = next;
    },
    setHostLocale(next: HostLocaleState) {
      hostLocaleState = next;
    },
    setAdaptivePalette(next: AdaptivePalette | null) {
      adaptivePalette = next;
    },
    setWallpaperStatus(next: WallpaperStatus) {
      wallpaperStatus = next;
    },
    emitStateChange() {
      for (const fn of Array.from(stateListeners)) fn();
    },
    dispose() {
      stateListeners.clear();
      lifecycle.dispose();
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
    const triggerSvg = btn!.querySelector<SVGSVGElement>('svg[data-apogee-logo="icon"]');
    expect(triggerSvg).not.toBeNull();
    expect(triggerSvg!.getAttribute('viewBox')).toBe('0 0 24 24');
    expect(triggerSvg!.getAttribute('aria-hidden')).toBe('true');
    expect(triggerSvg!.querySelectorAll('path')).toHaveLength(2);
    expect(triggerSvg!.querySelector('circle[data-apogee-logo-orb="1"]')).not.toBeNull();
    expect(btn!.textContent).toBe('');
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
    expect(rail!.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
    const railPlate = rail!.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
    expect(railPlate).not.toBeNull();
    expect(railPlate!.getAttribute('data-apogee-glass-attached')).toBe('1');
    expect(railPlate!.style.borderRadius).toBe('12px');
    expect(railPlate!.style.clipPath).toBe('');
    expect(shadow.querySelector('[result="c_clip_sdf"]')).toBeNull();
    expect(getSharedSoftGlassRefCount(document)).toBe(1);
    // Per-TreeScope SVG <defs> mounted inside ShadowRoot
    expect(shadow.querySelector('svg[data-apogee-owned="1"] defs')).not.toBeNull();

    // Optics tab exposes ONLY 1 range slider (Master Intensity), 6 unified Color Scheme swatches + Follow Background, and Pure White Light toggle
    const ranges = shadow.querySelectorAll<HTMLInputElement>('input[type="range"]');
    expect(ranges).toHaveLength(1);
    expect(ranges[0].min).toBe('0');
    expect(ranges[0].max).toBe('3');
    expect(ranges[0].step).toBe('0.05');

    const schemeButtons = Array.from(
      shadow.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Unified Color Scheme"] button.ap-color-chip')
    );
    expect(schemeButtons.map((b) => b.querySelector('.ap-color-label')?.textContent?.trim())).toEqual([
      'Prism',
      'Aurora',
      'Cobalt',
      'Nebula',
      'Amber',
      'Mono',
      'Follow Host',
      'Follow Background',
    ]);

    // Zero legacy frosted materiality labels or standalone light gradient palette chips
    expect(rail!.textContent).not.toContain('Well Opacity');
    expect(rail!.textContent).not.toContain('Shell Blur');
    expect(rail!.textContent).not.toContain('GPU Blur');
    expect(rail!.textContent).not.toContain('Light Gradient');

    // Click Aurora swatch -> patches theme.colorScheme
    schemeButtons[1].click();
    expect(h.patchConfig).toHaveBeenCalledWith({
      theme: {
        ...h.ctx.getConfig().theme,
        colorScheme: { mode: 'preset', preset: 'aurora' },
      },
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
    const fallbackSvg = fallbackTrigger!.querySelector<SVGSVGElement>(
      'svg.ap-trigger-logo[data-apogee-logo="icon"]'
    );
    expect(fallbackSvg).not.toBeNull();
    expect(fallbackSvg!.getAttribute('viewBox')).toBe('0 0 24 24');
    expect(fallbackSvg!.getAttribute('aria-hidden')).toBe('true');
    expect(fallbackSvg!.querySelectorAll('path')).toHaveLength(2);
    expect(fallbackSvg!.querySelector('circle[data-apogee-logo-orb="1"]')).not.toBeNull();
    expect(fallbackTrigger!.textContent?.trim()).toBe('');
    expect(getSharedSoftGlassRefCount(document)).toBe(1);

    // Open via fallback trigger -> refCount increments to 2 (shared with theme-optics!)
    fallbackTrigger!.click();
    expect(getSharedSoftGlassRefCount(document)).toBe(2);
    const rail = shadow.querySelector<HTMLElement>('.ap-rail');
    expect(rail).not.toBeNull();
    expect(rail!.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
    const railPlate = rail!.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
    expect(railPlate).not.toBeNull();
    expect(railPlate!.getAttribute('data-apogee-glass-attached')).toBe('1');
    expect(preEngine.getSurfaceCount()).toBe(1);

    // Verify zero legacy blur/strategy controls anywhere in Console Optics tab
    expect(rail!.textContent).not.toMatch(/BlurStrategy|wellOpacity|shellBlur|canvasScrimOpacity/i);

    // Change Master Intensity slider -> patches softGlass.masterIntensity
    const slider = shadow.querySelector<HTMLInputElement>('input[type="range"]')!;
    slider.value = '2.4';
    slider.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    expect(h.patchConfig).toHaveBeenCalledWith({
      softGlass: { masterIntensity: 2.4, pureWhiteLight: false },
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
      expect(railGlassRule!).toContain('isolation:auto');
      expect(railGlassRule!).toContain('overflow:visible');
      expect(railGlassRule!).not.toContain('color-mix(');

      const railPlateRule = cssText.match(/\.ap-rail-glass-plate\{[^}]+\}/)?.[0];
      expect(railPlateRule).toBeDefined();
      expect(railPlateRule!).toContain('background:#ffffff01');
      expect(railPlateRule!).toContain('z-index:-2');
      expect(railPlateRule!).not.toContain('color-mix(');

      const triggerRule = cssText.match(/\.ap-trigger\{[^}]+\}/)?.[0];
      expect(triggerRule).toBeDefined();
      expect(triggerRule!).toContain('-webkit-app-region:no-drag');

      const railRule = cssText.match(/\.ap-rail\{[^}]+\}/)?.[0];
      expect(railRule).toBeDefined();
      expect(railRule!).toContain('-webkit-app-region:no-drag');

      const inputRule = cssText.match(/(?:^|[}"'])\.ap-input\{[^}]+\}/)?.[0];
      expect(inputRule).toBeDefined();
      expect(inputRule!).toContain('-webkit-user-select:text');
      expect(inputRule!).toContain('user-select:text');
      expect(inputRule!).toContain('-webkit-app-region:no-drag');
      expect(inputRule!).toContain('app-region:no-drag');
      expect(inputRule!).toContain('pointer-events:auto');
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
    const railPlate = rail.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]')!;
    expect(railPlate.style.borderRadius).toBe('12px');
    expect(railPlate.style.clipPath).toBe('');
    expect(shadow.querySelector('[result="c_clip_sdf"]')).toBeNull();

    // Update native panel radius dynamically -> rail plate tracks new circular radius with zero c_clip_sdf
    insetShell.style.setProperty('--card-radius', '14px');
    window.dispatchEvent(new Event('resize'));
    raf!.flushAll();

    expect(railPlate.style.borderRadius).toBe('14px');
    expect(railPlate.style.clipPath).toBe('');
    expect(shadow.querySelector('[result="c_clip_sdf"]')).toBeNull();

    // Close console -> enters asymmetric exiting phase keeping Soft Glass intact, then restores inline
    // border-radius on rail plate and cleans ShadowRoot SVG on exit transitionend
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(rail.getAttribute('data-apogee-presence')).toBe('exiting');
    const exitEv = new Event('transitionend', { bubbles: true });
    Object.defineProperty(exitEv, 'propertyName', { value: 'transform' });
    rail.dispatchEvent(exitEv);
    expect(railPlate.style.borderRadius).toBe('');
    expect(shadow.querySelector('.ap-rail')).toBeNull();
    expect(shadow.querySelector('svg[data-apogee-owned="1"]')).toBeNull();
  });

  it('normalizes quoted Windows paths, file:/// URIs, UNC paths, and infers image/video source kinds safely', () => {
    expect(normalizeMediaPathInput('  "D:\\Repositories\\Demo\\public\\refs\\bg.jpg"  ')).toBe(
      'D:\\Repositories\\Demo\\public\\refs\\bg.jpg'
    );
    expect(normalizeMediaPathInput("  'C:\\Users\\My Name\\wall.avif'  ")).toBe(
      'C:\\Users\\My Name\\wall.avif'
    );
    expect(normalizeMediaPathInput('""')).toBe('');
    expect(normalizeMediaPathInput('"')).toBe('"');
    expect(
      normalizeMediaPathInput('file:///C:/Users/Anestis/My%20Wallpapers/wallhaven-q6821q.avif')
    ).toBe('C:\\Users\\Anestis\\My Wallpapers\\wallhaven-q6821q.avif');
    expect(normalizeMediaPathInput('file:///C%3A/Users/%E5%A3%81%E7%BA%B8.png')).toBe(
      'C:\\Users\\壁纸.png'
    );
    expect(normalizeMediaPathInput('file://localhost/D:/Demo/bg.jpg')).toBe('D:\\Demo\\bg.jpg');
    expect(normalizeMediaPathInput('file://D:/Demo/bg.jpg')).toBe('D:\\Demo\\bg.jpg');
    expect(normalizeMediaPathInput('"file:///D:/My%20Wall/bg.jpg"')).toBe('D:\\My Wall\\bg.jpg');
    expect(normalizeMediaPathInput('file:///home/alice/My%20Pics/wall.png')).toBe(
      '/home/alice/My Pics/wall.png'
    );
    expect(normalizeMediaPathInput('file://localhost/home/alice/wall.mp4')).toBe(
      '/home/alice/wall.mp4'
    );
    expect(normalizeMediaPathInput('file://nas/share/loop.webm')).toBe('\\\\nas\\share\\loop.webm');
    expect(normalizeMediaPathInput('file:///C:/100%25%ZZ/bg.jpg')).toBe('C:\\100%%ZZ\\bg.jpg');
    expect(normalizeMediaPathInput('file://')).toBe('');

    for (const ext of ['.mp4', '.WEBM', '.mov', '.mkv', '.m4v']) {
      expect(inferMediaSourceKind(`D:\\clip${ext}`, 'static-image')).toBe('video-loop');
    }
    for (const ext of ['.png', '.jpg', '.JPEG', '.webp', '.AVIF', '.jxl', '.gif', '.bmp']) {
      expect(inferMediaSourceKind(`D:\\img${ext}`, 'video-loop')).toBe('static-image');
    }
    expect(inferMediaSourceKind('D:\\custom_asset', 'video-loop')).toBe('video-loop');
    expect(inferMediaSourceKind('D:\\custom_asset', 'static-image')).toBe('static-image');
  });

  it('never snaps back Local Media Path or Custom Monospace drafts on telemetry/activity ticks, normalizes & infers kind on Apply/Enter, and renders wpStatus.lastError inline', () => {
    const initial = makeDefaultConfig();
    initial.wallpaper.source = {
      kind: 'static-image',
      path: 'C:\\Users\\Anestis\\wallhaven-q6821q.avif',
    };
    const h = createHarness(initial);
    harnesses.push(h);
    const ac = new AbortController();
    controllers.push(ac);

    consolePlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    // Open Console
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'a', altKey: true, shiftKey: true, bubbles: true })
    );
    const shadow = document.getElementById(CONSOLE_HOST_ID)!.shadowRoot!;

    // 1. Custom monospace font input draft persists across repeated state ticks
    const monoInput = shadow.querySelector<HTMLInputElement>(
      'input[aria-label="Custom monospace font family"]'
    )!;
    expect(monoInput).not.toBeNull();
    expect(monoInput.value).toBe('Maple Mono');

    monoInput.focus();
    monoInput.value = 'Fira Code';
    monoInput.dispatchEvent(new Event('input', { bubbles: true }));

    // Telemetry / PerfGovernor / status ticks while focused AND after blur must NOT wipe draft
    h.emitStateChange();
    h.emitStateChange();
    expect(monoInput.value).toBe('Fira Code');

    monoInput.blur();
    h.emitStateChange();
    expect(monoInput.value).toBe('Fira Code');

    // External config change while blurred DOES sync draft
    const extFontCfg: ApogeeConfig = {
      ...h.ctx.getConfig(),
      typography: { ...h.ctx.getConfig().typography, monoFamily: 'JetBrains Mono' },
    };
    h.setConfig(extFontCfg);
    h.emitStateChange();
    expect(monoInput.value).toBe('JetBrains Mono');

    // External config change while focused does NOT wipe active edit
    monoInput.focus();
    monoInput.value = 'Iosevka';
    monoInput.dispatchEvent(new Event('input', { bubbles: true }));
    const extFontCfg2: ApogeeConfig = {
      ...h.ctx.getConfig(),
      typography: { ...h.ctx.getConfig().typography, monoFamily: 'Cascadia Code' },
    };
    h.setConfig(extFontCfg2);
    h.emitStateChange();
    expect(monoInput.value).toBe('Iosevka');

    // Pressing Enter applies custom mono family
    monoInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true }));
    expect(h.patchConfig).toHaveBeenLastCalledWith({
      typography: { ...extFontCfg2.typography, monoFamily: 'Iosevka' },
    });

    // 2. Switch to Stage tab -> Local Media Path draft persists across repeated state ticks
    const stageTab = Array.from(shadow.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
      (t) => t.textContent === 'Stage'
    )!;
    stageTab.click();

    const mediaInput = shadow.querySelector<HTMLInputElement>('input[aria-label="Local media path"]')!;
    const applyBtn = shadow.querySelector<HTMLButtonElement>('button.ap-apply-btn')!;
    expect(mediaInput).not.toBeNull();
    expect(mediaInput.value).toBe('C:\\Users\\Anestis\\wallhaven-q6821q.avif');
    expect(shadow.querySelector('.ap-field-error')).toBeNull();

    mediaInput.focus();
    mediaInput.value = '"D:\\Repositories\\Demo\\public\\refs\\bg.jpg"';
    mediaInput.dispatchEvent(new Event('input', { bubbles: true }));

    // Simulate telemetry/activity/status ticks while focused AND after window blur
    h.emitStateChange();
    h.emitStateChange();
    expect(mediaInput.value).toBe('"D:\\Repositories\\Demo\\public\\refs\\bg.jpg"');
    mediaInput.blur();
    h.emitStateChange();
    expect(mediaInput.value).toBe('"D:\\Repositories\\Demo\\public\\refs\\bg.jpg"');

    // Apply strips quotes, updates input value cleanly, and patches static-image
    applyBtn.click();
    expect(mediaInput.value).toBe('D:\\Repositories\\Demo\\public\\refs\\bg.jpg');
    expect(h.patchConfig).toHaveBeenLastCalledWith({
      wallpaper: {
        ...h.ctx.getConfig().wallpaper,
        source: {
          kind: 'static-image',
          path: 'D:\\Repositories\\Demo\\public\\refs\\bg.jpg',
        },
        rememberedSources: {
          ...h.ctx.getConfig().wallpaper.rememberedSources,
          staticImagePath: 'D:\\Repositories\\Demo\\public\\refs\\bg.jpg',
        },
      },
    });

    // Pasting a .mp4 path while on static-image auto-infers 'video-loop' on Enter
    mediaInput.focus();
    mediaInput.value = 'file:///D:/Clips/aurora%20loop.mp4';
    mediaInput.dispatchEvent(new Event('input', { bubbles: true }));
    mediaInput.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true })
    );
    expect(mediaInput.value).toBe('D:\\Clips\\aurora loop.mp4');
    expect(h.patchConfig).toHaveBeenLastCalledWith({
      wallpaper: {
        ...h.ctx.getConfig().wallpaper,
        source: {
          kind: 'video-loop',
          path: 'D:\\Clips\\aurora loop.mp4',
        },
        rememberedSources: {
          ...h.ctx.getConfig().wallpaper.rememberedSources,
          staticImagePath: 'C:\\Users\\Anestis\\wallhaven-q6821q.avif',
          videoLoopPath: 'D:\\Clips\\aurora loop.mp4',
        },
      },
    });

    // Inline wpStatus().lastError renders below Local Media Path and clears when resolved
    h.setWallpaperStatus({
      workerRunning: true,
      paused: false,
      activeFps: 0,
      mediaUrl: null,
      backend: 'static-image',
      lastError: 'file not found: D:\\missing.png',
    });
    h.emitStateChange();
    const errEl = shadow.querySelector<HTMLElement>('.ap-field-error');
    expect(errEl).not.toBeNull();
    expect(errEl!.getAttribute('role')).toBe('alert');
    expect(errEl!.textContent).toBe('file not found: D:\\missing.png');

    h.setWallpaperStatus({
      workerRunning: true,
      paused: false,
      activeFps: 0,
      mediaUrl: '/media/bg.jpg',
      backend: 'static-image',
      lastError: null,
    });
    h.emitStateChange();
    expect(shadow.querySelector('.ap-field-error')).toBeNull();
  });

  it('stops keyboard & clipboard events from leaking out of Shadow DOM inputs and blurs input on first Escape before closing Console on second Escape', () => {
    const initial = makeDefaultConfig();
    initial.wallpaper.source = { kind: 'static-image', path: 'C:\\wall.avif' };
    const h = createHarness(initial);
    harnesses.push(h);
    const ac = new AbortController();
    controllers.push(ac);

    consolePlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    // Open Console
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'a', altKey: true, shiftKey: true, bubbles: true })
    );
    const shadow = document.getElementById(CONSOLE_HOST_ID)!.shadowRoot!;

    const leakedEvents: string[] = [];
    const listenerAc = new AbortController();
    const hostEventTypes = ['keydown', 'keyup', 'keypress', 'paste', 'copy', 'cut'] as const;
    for (const type of hostEventTypes) {
      document.addEventListener(type, () => leakedEvents.push(`doc:${type}`), {
        signal: listenerAc.signal,
      });
      window.addEventListener(type, () => leakedEvents.push(`win:${type}`), {
        signal: listenerAc.signal,
      });
    }

    const assertInputIsolated = (input: HTMLInputElement) => {
      leakedEvents.length = 0;
      input.focus();
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true, composed: true }));
      input.dispatchEvent(new KeyboardEvent('keyup', { key: 'v', ctrlKey: true, bubbles: true, composed: true }));
      input.dispatchEvent(new KeyboardEvent('keypress', { key: 'v', bubbles: true, composed: true }));
      input.dispatchEvent(new Event('paste', { bubbles: true, composed: true }));
      input.dispatchEvent(new Event('copy', { bubbles: true, composed: true }));
      input.dispatchEvent(new Event('cut', { bubbles: true, composed: true }));
      expect(leakedEvents).toEqual([]);

      // First Escape on focused input -> blurs input, Console stays open!
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }));
      expect(shadow.activeElement).not.toBe(input);
      expect(shadow.querySelector('.ap-rail')).not.toBeNull();
      expect(leakedEvents).toEqual([]);

      // First Escape dispatched directly on window while input is focused -> blurs input, Console stays open!
      input.focus();
      expect(shadow.activeElement).toBe(input);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(shadow.activeElement).not.toBe(input);
      expect(shadow.querySelector('.ap-rail')).not.toBeNull();
    };

    try {
      // Check Custom monospace font family input (Optics tab)
      const monoInput = shadow.querySelector<HTMLInputElement>(
        'input[aria-label="Custom monospace font family"]'
      )!;
      assertInputIsolated(monoInput);

      // Check Local Media Path input (Stage tab)
      const stageTab = Array.from(shadow.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
        (t) => t.textContent === 'Stage'
      )!;
      stageTab.click();
      const mediaInput = shadow.querySelector<HTMLInputElement>(
        'input[aria-label="Local media path"]'
      )!;
      assertInputIsolated(mediaInput);

      // Second Escape (when no input is focused) closes Console cleanly!
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(shadow.querySelector('.ap-rail')).toBeNull();
    } finally {
      listenerAc.abort();
    }
  });

  it('adversarial normalizeMediaPathInput: malformed percent-encoding, mismatched quotes, UNC/drive quotes, file://localhost, whitespace, and inner-quoted padding', () => {
    // Malformed percent-encoding must never throw and must preserve valid escapes nearby
    expect(() => normalizeMediaPathInput('file:///C:/bad%E0%A4%A.png')).not.toThrow();
    expect(normalizeMediaPathInput('file:///C:/bad%E0%A4%A.png')).toBe('C:\\bad%E0%A4%A.png');
    expect(normalizeMediaPathInput('file:///C:/bad%E0%A4%A%20wall.png')).toBe(
      'C:\\bad%E0%A4%A wall.png'
    );

    // Mismatched quotes must not strip or corrupt either side
    expect(normalizeMediaPathInput('"C:\\a.png\'')).toBe('"C:\\a.png\'');
    expect(normalizeMediaPathInput('\'C:\\a.png"')).toBe('\'C:\\a.png"');
    expect(normalizeMediaPathInput('  "C:\\a.png\'  ')).toBe('"C:\\a.png\'');

    // Double-quoted Windows UNC and drive paths
    expect(normalizeMediaPathInput('"\\\\server\\share\\wallhaven\\bg.avif"')).toBe(
      '\\\\server\\share\\wallhaven\\bg.avif'
    );
    expect(normalizeMediaPathInput('  "\\\\nas\\media\\my clip.mp4"  ')).toBe(
      '\\\\nas\\media\\my clip.mp4'
    );
    expect(normalizeMediaPathInput('"C:\\Media\\wall.png"')).toBe('C:\\Media\\wall.png');
    expect(normalizeMediaPathInput('"\'\\\\server\\share\\bg.jpg\'"')).toBe(
      '\\\\server\\share\\bg.jpg'
    );

    // file://localhost Windows & mixed-case forms
    expect(normalizeMediaPathInput('file://localhost/C:/dir/my%20wall.avif')).toBe(
      'C:\\dir\\my wall.avif'
    );
    expect(normalizeMediaPathInput('FILE://LOCALHOST/C:/dir/my%20wall.avif')).toBe(
      'C:\\dir\\my wall.avif'
    );
    expect(normalizeMediaPathInput('"file://localhost/C:/dir/my%20wall.avif"')).toBe(
      'C:\\dir\\my wall.avif'
    );

    // Whitespace-only / empty inputs & quoted empty strings
    for (const emptyLike of ['', '   ', '\t\r\n ', '""', "''", '"   "', "' \t '"]) {
      expect(normalizeMediaPathInput(emptyLike)).toBe('');
    }

    // Leading/trailing spaces inside matching quotes
    expect(normalizeMediaPathInput('"   C:\\dir\\my wall.png   "')).toBe('C:\\dir\\my wall.png');
    expect(normalizeMediaPathInput("'   /home/alice/my wall.mp4   '")).toBe(
      '/home/alice/my wall.mp4'
    );
    expect(normalizeMediaPathInput('"   file:///C:/dir/my%20wall.avif   "')).toBe(
      'C:\\dir\\my wall.avif'
    );
  });

  it('adversarial inferMediaSourceKind: mixed-case extensions, query/fragment, extensionless, and dot-only filenames', () => {
    // Uppercase & mixed-case video/image extensions
    expect(inferMediaSourceKind('D:\\clip.MP4', 'static-image')).toBe('video-loop');
    expect(inferMediaSourceKind('D:\\clip.WebM', 'static-image')).toBe('video-loop');
    expect(inferMediaSourceKind('D:\\img.AVIF', 'video-loop')).toBe('static-image');
    expect(inferMediaSourceKind('D:\\img.JPG', 'video-loop')).toBe('static-image');
    expect(inferMediaSourceKind('/home/user/.hidden.MP4', 'static-image')).toBe('video-loop');
    expect(inferMediaSourceKind('/home/user/.hidden.AVIF', 'video-loop')).toBe('static-image');

    // Query/fragment & extensionless paths preserve fallback kind
    expect(inferMediaSourceKind('D:\\clip.mp4?v=1', 'static-image')).toBe('static-image');
    expect(inferMediaSourceKind('D:\\img.avif#hero', 'video-loop')).toBe('video-loop');
    expect(inferMediaSourceKind('D:\\v1.2\\wallpaper', 'static-image')).toBe('static-image');
    expect(inferMediaSourceKind('D:\\v1.2\\wallpaper', 'video-loop')).toBe('video-loop');
    expect(inferMediaSourceKind('', 'static-image')).toBe('static-image');
    expect(inferMediaSourceKind('', 'video-loop')).toBe('video-loop');

    // Dot-only filenames have no basename stem (no extension in Path::extension / path.extname) -> preserve fallback
    expect(inferMediaSourceKind('.mp4', 'static-image')).toBe('static-image');
    expect(inferMediaSourceKind('.AVIF', 'video-loop')).toBe('video-loop');
    expect(inferMediaSourceKind('D:\\dir\\.mp4', 'static-image')).toBe('static-image');
    expect(inferMediaSourceKind('/tmp/.webm', 'static-image')).toBe('static-image');
    expect(inferMediaSourceKind('D:\\dir\\.JPG', 'video-loop')).toBe('video-loop');
  });

  it('adversarial draft persistence & isolation: rapid blur/focus + unrelated ticks, external config sync, zero shortcut/clipboard leakage, and empty-path apply', () => {
    const initial = makeDefaultConfig();
    initial.wallpaper.source = { kind: 'static-image', path: 'C:\\init.avif' };
    const h = createHarness(initial);
    harnesses.push(h);
    const ac = new AbortController();
    controllers.push(ac);

    consolePlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    // Open Console
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'a', altKey: true, shiftKey: true, bubbles: true })
    );
    const shadow = document.getElementById(CONSOLE_HOST_ID)!.shadowRoot!;

    const leakedEvents: string[] = [];
    const listenerAc = new AbortController();
    for (const type of ['keydown', 'paste', 'copy', 'cut'] as const) {
      document.addEventListener(type, () => leakedEvents.push(`doc:${type}`), {
        signal: listenerAc.signal,
      });
      window.addEventListener(type, () => leakedEvents.push(`win:${type}`), {
        signal: listenerAc.signal,
      });
    }

    try {
      // 1. Custom monospace font input: rapid blur/focus + unrelated ticks preserve dirty draft
      const monoInput = shadow.querySelector<HTMLInputElement>(
        'input[aria-label="Custom monospace font family"]'
      )!;
      monoInput.focus();
      monoInput.value = 'Draft Mono 1';
      monoInput.dispatchEvent(new Event('input', { bubbles: true }));
      monoInput.blur();
      monoInput.focus();
      monoInput.value = 'Draft Mono 2';
      monoInput.dispatchEvent(new Event('input', { bubbles: true }));
      monoInput.blur();

      // Unrelated config/status ticks (palette/intensity/status) while blurred must NOT wipe dirty draft
      h.setConfig({
        ...h.ctx.getConfig(),
        softGlass: { masterIntensity: 1.5, pureWhiteLight: true },
      });
      h.setWallpaperStatus({
        workerRunning: true,
        paused: false,
        activeFps: 30,
        mediaUrl: '/media/init.avif',
        backend: 'static-image',
        lastError: null,
      });
      h.emitStateChange();
      h.emitStateChange();
      expect(monoInput.value).toBe('Draft Mono 2');

      // Alt+Shift+A / keydown / paste / copy / cut inside monoInput must NOT leak or close Console
      leakedEvents.length = 0;
      monoInput.focus();
      monoInput.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'a', altKey: true, shiftKey: true, bubbles: true, composed: true })
      );
      monoInput.dispatchEvent(new Event('paste', { bubbles: true, composed: true }));
      monoInput.dispatchEvent(new Event('copy', { bubbles: true, composed: true }));
      monoInput.dispatchEvent(new Event('cut', { bubbles: true, composed: true }));
      expect(leakedEvents).toEqual([]);
      expect(shadow.querySelector('.ap-rail')).not.toBeNull();

      // Whitespace-only Enter on monoInput safely does not patch empty font family
      const patchCountBeforeMonoEmpty = h.patchConfig.mock.calls.length;
      monoInput.value = '   ';
      monoInput.dispatchEvent(new Event('input', { bubbles: true }));
      monoInput.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true })
      );
      expect(h.patchConfig).toHaveBeenCalledTimes(patchCountBeforeMonoEmpty);

      // External monoFamily change while focused keeps focused draft, and subsequent blur + unrelated tick still keeps it
      h.setConfig({
        ...h.ctx.getConfig(),
        typography: { ...h.ctx.getConfig().typography, monoFamily: 'External Mono' },
      });
      h.emitStateChange();
      expect(monoInput.value).toBe('   ');

      monoInput.blur();
      h.emitStateChange();
      expect(monoInput.value).toBe('   ');

      // A *new* external monoFamily change while blurred DOES sync
      h.setConfig({
        ...h.ctx.getConfig(),
        typography: { ...h.ctx.getConfig().typography, monoFamily: 'JetBrains Mono' },
      });
      h.emitStateChange();
      expect(monoInput.value).toBe('JetBrains Mono');

      // 2. Switch to Stage tab -> rapid blur/focus + unrelated ticks + empty path apply
      const stageTab = Array.from(shadow.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
        (t) => t.textContent === 'Stage'
      )!;
      stageTab.click();

      const mediaInput = shadow.querySelector<HTMLInputElement>('input[aria-label="Local media path"]')!;
      const applyBtn = shadow.querySelector<HTMLButtonElement>('button.ap-apply-btn')!;

      mediaInput.focus();
      mediaInput.value = 'D:\\draft-a.png';
      mediaInput.dispatchEvent(new Event('input', { bubbles: true }));
      mediaInput.blur();
      mediaInput.focus();
      mediaInput.value = 'D:\\draft-b.png';
      mediaInput.dispatchEvent(new Event('input', { bubbles: true }));
      mediaInput.blur();

      // Unrelated ticks while dirty & unfocused must NOT overwrite draft
      h.setConfig({
        ...h.ctx.getConfig(),
        theme: { ...h.ctx.getConfig().theme, colorScheme: { mode: 'preset', preset: 'amber' } },
      });
      h.emitStateChange();
      h.emitStateChange();
      expect(mediaInput.value).toBe('D:\\draft-b.png');

      // Event isolation on mediaInput
      leakedEvents.length = 0;
      mediaInput.focus();
      mediaInput.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'a', altKey: true, shiftKey: true, bubbles: true, composed: true })
      );
      mediaInput.dispatchEvent(new Event('paste', { bubbles: true, composed: true }));
      mediaInput.dispatchEvent(new Event('copy', { bubbles: true, composed: true }));
      mediaInput.dispatchEvent(new Event('cut', { bubbles: true, composed: true }));
      expect(leakedEvents).toEqual([]);
      expect(shadow.querySelector('.ap-rail')).not.toBeNull();

      // External media path change while focused keeps dirty draft, even after blur + unrelated tick
      h.setConfig({
        ...h.ctx.getConfig(),
        wallpaper: {
          ...h.ctx.getConfig().wallpaper,
          source: { kind: 'static-image', path: 'C:\\external-1.avif' },
        },
      });
      h.emitStateChange();
      expect(mediaInput.value).toBe('D:\\draft-b.png');
      mediaInput.blur();
      h.emitStateChange();
      expect(mediaInput.value).toBe('D:\\draft-b.png');

      // External media path change while blurred DOES sync
      h.setConfig({
        ...h.ctx.getConfig(),
        wallpaper: {
          ...h.ctx.getConfig().wallpaper,
          source: { kind: 'video-loop', path: 'C:\\external-2.mp4' },
        },
      });
      h.emitStateChange();
      expect(mediaInput.value).toBe('C:\\external-2.mp4');

      // Applying empty / whitespace-only / quoted-empty path must not crash and patches normalized ''
      mediaInput.focus();
      mediaInput.value = '   ""   ';
      mediaInput.dispatchEvent(new Event('input', { bubbles: true }));
      expect(() => applyBtn.click()).not.toThrow();
      expect(mediaInput.value).toBe('');
      expect(h.patchConfig).toHaveBeenLastCalledWith({
        wallpaper: {
          ...h.ctx.getConfig().wallpaper,
          source: { kind: 'video-loop', path: '' },
        },
      });

      mediaInput.value = '   ';
      mediaInput.dispatchEvent(new Event('input', { bubbles: true }));
      expect(() =>
        mediaInput.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true })
        )
      ).not.toThrow();
      expect(mediaInput.value).toBe('');
      expect(h.patchConfig).toHaveBeenLastCalledWith({
        wallpaper: {
          ...h.ctx.getConfig().wallpaper,
          source: { kind: 'video-loop', path: '' },
        },
      });
    } finally {
      listenerAc.abort();
    }
  });

  it('mounts Shadow DOM .ap-rail-glass-plate (z=-2) + local-underlay sg-point-light-local (z=-1) strictly before .ap-rail-inner (z=0), never spawns top-level overlay canvases, survives tab switches, and cleans up with zero residue on close & abort', () => {
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
    const glByCanvas = new WeakMap<HTMLCanvasElement, WebGL2RenderingContext>();
    const ctx2dByCanvas = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();
    const webgl2Canvases: HTMLCanvasElement[] = [];
    const draws: Array<{ canvas: HTMLCanvasElement; renderRole: number; quadPad: number }> = [];
    const blits2d: Array<{ dstCanvas: HTMLCanvasElement; src: unknown }> = [];
    let getImageDataCalls = 0;
    let dataUrlSeq = 0;

    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 });
    Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: 1440 });
    Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 900 });

    HTMLCanvasElement.prototype.getContext = vi.fn(function (this: HTMLCanvasElement, type: string) {
      const canvas = this;
      if (type === 'webgl2') {
        if (ctx2dByCanvas.has(canvas)) return null;
        const existing = glByCanvas.get(canvas);
        if (existing) return existing;
        let currentRenderRole = 0;
        let currentQuadPad = 0;
        let nextUniformId = 1;
        const uniformNames = new Map<object, string>();
        const gl = {
          canvas,
          VERTEX_SHADER: 0x8b31, FRAGMENT_SHADER: 0x8b30, COMPILE_STATUS: 0x8b81, LINK_STATUS: 0x8b82,
          ARRAY_BUFFER: 0x8892, STATIC_DRAW: 0x88e4, FLOAT: 0x1406, TEXTURE_2D: 0x0de1,
          TEXTURE_MIN_FILTER: 0x2801, TEXTURE_MAG_FILTER: 0x2800, TEXTURE_WRAP_S: 0x2802, TEXTURE_WRAP_T: 0x2803,
          LINEAR: 0x2601, REPEAT: 0x2901, CLAMP_TO_EDGE: 0x812f, UNPACK_ALIGNMENT: 0x0cf5,
          RGBA: 0x1908, UNSIGNED_BYTE: 0x1401, TEXTURE0: 0x84c0, TEXTURE1: 0x84c1,
          SCISSOR_TEST: 0x0c11, COLOR_BUFFER_BIT: 0x4000, BLEND: 0x0be2, ZERO: 0, ONE: 1,
          ONE_MINUS_SRC_ALPHA: 0x0303, TRIANGLES: 0x0004, MAX_TEXTURE_SIZE: 0x0d33,
          createShader: vi.fn(() => ({} as WebGLShader)), shaderSource: vi.fn(), compileShader: vi.fn(),
          getShaderParameter: vi.fn(() => true), deleteShader: vi.fn(),
          createProgram: vi.fn(() => ({} as WebGLProgram)), attachShader: vi.fn(), linkProgram: vi.fn(),
          getProgramParameter: vi.fn(() => true), deleteProgram: vi.fn(),
          createVertexArray: vi.fn(() => ({} as WebGLVertexArrayObject)), bindVertexArray: vi.fn(), deleteVertexArray: vi.fn(),
          createBuffer: vi.fn(() => ({} as WebGLBuffer)), bindBuffer: vi.fn(), bufferData: vi.fn(), deleteBuffer: vi.fn(),
          getAttribLocation: vi.fn(() => 0), enableVertexAttribArray: vi.fn(), vertexAttribPointer: vi.fn(),
          createTexture: vi.fn(() => ({} as WebGLTexture)), bindTexture: vi.fn(), texParameteri: vi.fn(),
          texImage2D: vi.fn(), deleteTexture: vi.fn(), pixelStorei: vi.fn(), activeTexture: vi.fn(),
          getUniformLocation: vi.fn((_p: WebGLProgram, name: string) => {
            const tok = { id: nextUniformId++, name };
            uniformNames.set(tok, name);
            return tok as unknown as WebGLUniformLocation;
          }),
          useProgram: vi.fn(), enable: vi.fn(), disable: vi.fn(), viewport: vi.fn(), scissor: vi.fn(),
          clearColor: vi.fn(), clear: vi.fn(), blendFunc: vi.fn(), blendFuncSeparate: vi.fn(),
          getParameter: vi.fn((p: number) => (p === 0x0d33 ? 4096 : 16)),
          uniform1i: vi.fn((loc: WebGLUniformLocation | null, v: number) => {
            if (loc && uniformNames.get(loc) === 'uRenderRole') currentRenderRole = v;
          }),
          uniform1f: vi.fn((loc: WebGLUniformLocation | null, v: number) => {
            if (loc && uniformNames.get(loc) === 'uQuadPad') currentQuadPad = v;
          }),
          uniform2f: vi.fn(), uniform4f: vi.fn(), uniform4fv: vi.fn(), uniform1fv: vi.fn(),
          drawArrays: vi.fn(() => {
            draws.push({ canvas, renderRole: currentRenderRole, quadPad: currentQuadPad });
          }),
          getExtension: vi.fn(() => ({ loseContext: vi.fn() })),
        } as unknown as WebGL2RenderingContext;
        glByCanvas.set(canvas, gl);
        webgl2Canvases.push(canvas);
        return gl;
      }
      if (type === '2d') {
        if (glByCanvas.has(canvas)) return null;
        const existing = ctx2dByCanvas.get(canvas);
        if (existing) return existing;
        const ctx2d = {
          canvas, globalAlpha: 1, globalCompositeOperation: 'source-over', fillStyle: '',
          save: vi.fn(), restore: vi.fn(), clearRect: vi.fn(), fillRect: vi.fn(),
          drawImage: vi.fn((src: unknown) => {
            blits2d.push({ dstCanvas: canvas, src });
          }),
          createImageData: vi.fn((w: number, h: number) => ({
            width: w, height: h, data: new Uint8ClampedArray(Math.max(0, w) * Math.max(0, h) * 4),
          })),
          putImageData: vi.fn(),
          getImageData: vi.fn(() => {
            getImageDataCalls += 1;
            throw new Error('getImageData is strictly forbidden on renderer main thread');
          }),
        } as unknown as CanvasRenderingContext2D;
        ctx2dByCanvas.set(canvas, ctx2d);
        return ctx2d;
      }
      return null;
    }) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.toDataURL = vi.fn(() => {
      dataUrlSeq += 1;
      return `data:image/png;base64,${btoa(`console-underlay-${dataUrlSeq}`)}`;
    });

    try {
      // 1. Verify console.css & LightningCSS minified stacking contract:
      //    .ap-rail[data-apogee-soft-glass='1']: isolation: auto, overflow: visible
      //    .ap-rail-glass-plate: z-index: -2
      //    .ap-rail-inner: z-index: 0, overflow: hidden
      const consoleCss = fs.readFileSync(path.resolve(import.meta.dirname, '../console.css'), 'utf8');
      const minified = new TextDecoder().decode(
        lightningTransform({
          filename: 'console.css',
          code: Buffer.from(consoleCss, 'utf8'),
          minify: true,
        }).code
      );
      const railGlassRule = minified.match(/\.ap-rail\[data-apogee-soft-glass="1"\]\{[^}]+\}/)?.[0];
      expect(railGlassRule).toBeDefined();
      expect(railGlassRule!).toContain('isolation:auto');
      expect(railGlassRule!).toContain('overflow:visible');

      const railPlateRule = minified.match(/\.ap-rail-glass-plate\{[^}]+\}/)?.[0];
      expect(railPlateRule).toBeDefined();
      expect(railPlateRule!).toContain('z-index:-2');

      const railInnerRule = minified.match(/\.ap-rail-inner\{[^}]+\}/)?.[0];
      expect(railInnerRule).toBeDefined();
      expect(railInnerRule!).toContain('z-index:0');
      expect(railInnerRule!).toContain('overflow:hidden');

      // 2. Spy on attachSurface and provide realistic .ap-rail / .ap-rail-glass-plate rect in happy-dom
      const railRect = { top: 46, left: 1056, width: 376, height: 846 };
      const origAttach = SoftGlassEngine.prototype.attachSurface;
      const attachSpy = vi
        .spyOn(SoftGlassEngine.prototype, 'attachSurface')
        .mockImplementation(function (this: SoftGlassEngine, el, opts) {
          Object.defineProperty(el, 'getBoundingClientRect', {
            configurable: true,
            value: () => ({
              ...railRect,
              right: railRect.left + railRect.width,
              bottom: railRect.top + railRect.height,
              x: railRect.left,
              y: railRect.top,
              toJSON: () => railRect,
            }),
          });
          return origAttach.call(this, el, opts);
        });

      const h = createHarness();
      harnesses.push(h);
      const ac = new AbortController();
      controllers.push(ac);

      consolePlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      // Open Console via Alt+Shift+A
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'a', altKey: true, shiftKey: true, bubbles: true })
      );
      raf!.flushAll();

      expect(attachSpy).toHaveBeenCalledTimes(1);
      const [attachedEl, attachOpts] = attachSpy.mock.calls[0];
      expect(attachedEl.classList.contains('ap-rail-glass-plate')).toBe(true);
      expect(attachOpts?.pointLightLayer).toBe('local-underlay');

      const consoleHost = document.getElementById(CONSOLE_HOST_ID)!;
      const shadow = consoleHost.shadowRoot!;
      const rail = shadow.querySelector<HTMLElement>('.ap-rail')!;
      const railPlate = rail.querySelector<HTMLElement>(':scope > .ap-rail-glass-plate')!;
      const railInner = rail.querySelector<HTMLElement>(':scope > .ap-rail-inner')!;
      expect(rail).not.toBeNull();
      expect(railPlate).not.toBeNull();
      expect(railInner).not.toBeNull();
      expect(rail.getAttribute('data-apogee-soft-glass')).toBe('1');
      expect(rail.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(railPlate.getAttribute('data-apogee-glass-plate')).toBe('1');
      expect(railPlate.getAttribute('data-apogee-glass-attached')).toBe('1');

      // 3. Hover cursor near Console rail -> sg-point-light-local mounts inside ShadowRoot
      //    strictly between .ap-rail-glass-plate (z=-2) and .ap-rail-inner (z=0)
      const engine = getSharedSoftGlassEngine(document);
      try {
        engine.setPointLightCursor(1180, 260, true, true);

        // ZERO top-level overlay canvases anywhere in Light DOM or ShadowRoot!
        expect(document.body.querySelectorAll('.sg-point-light-overlay, .sg-point-light-dodge')).toHaveLength(0);
        expect(document.body.querySelectorAll('.sg-point-light-local')).toHaveLength(0);
        expect(shadow.querySelectorAll('.sg-point-light-overlay, .sg-point-light-dodge')).toHaveLength(0);

        // Single detached offscreen WebGL2 renderer (never mounted in DOM)
        expect(webgl2Canvases).toHaveLength(1);
        expect(webgl2Canvases[0].isConnected).toBe(false);
        expect(draws.length).toBeGreaterThanOrEqual(1);
        for (const d of draws) {
          expect(d.canvas).toBe(webgl2Canvases[0]);
          expect(d.renderRole).toBe(3);
          expect(d.quadPad).toBe(6);
        }

        const localCanvas = railPlate.nextElementSibling as HTMLCanvasElement | null;
        expect(localCanvas, 'missing ShadowRoot sg-point-light-local canvas').not.toBeNull();
        expect(localCanvas!.tagName).toBe('CANVAS');
        expect(localCanvas!.classList.contains('sg-point-light-local')).toBe(true);
        expect(localCanvas!.getAttribute('data-apogee-owned')).toBe('1');
        expect(localCanvas!.getAttribute('data-apogee-glass-light')).toBe('1');
        expect(localCanvas!.style.zIndex).toBe('-1');
        expect(localCanvas!.style.pointerEvents).toBe('none');
        expect(['', 'normal']).toContain(localCanvas!.style.mixBlendMode);
        expect(localCanvas!.style.display).not.toBe('none');
        expect(localCanvas!.getRootNode()).toBe(shadow);
        expect(Array.from(rail.children)).toEqual([railPlate, localCanvas, railInner]);
        expect(blits2d.some((b) => b.dstCanvas === localCanvas && b.src === webgl2Canvases[0])).toBe(true);

        // 4. Cursor moves far away -> ShadowRoot local canvas immediately hides (display: none)
        engine.setPointLightCursor(20, 20, true, true);
        expect(localCanvas!.style.display).toBe('none');

        // Cursor returns & user switches Console tabs -> localCanvas re-lights and preserves exact DOM sibling order!
        engine.setPointLightCursor(1200, 300, true, true);
        expect(localCanvas!.style.display).not.toBe('none');
        for (const tabLabel of ['Stage', 'Core', 'Optics']) {
          const tab = Array.from(shadow.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
            (t) => t.textContent === tabLabel
          )!;
          tab.click();
          engine.setPointLightCursor(1205, 305, true, true);
          expect(Array.from(rail.children)).toEqual([railPlate, localCanvas, railInner]);
        }
      } finally {
        releaseSharedSoftGlassEngine(document);
      }

      // 5. Close Console via Escape -> transitions through `exiting` with Soft Glass intact, then zero residue on settle
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(rail.getAttribute('data-apogee-presence')).toBe('exiting');
      const exitEnd = new Event('transitionend', { bubbles: true });
      Object.defineProperty(exitEnd, 'propertyName', { value: 'transform' });
      rail.dispatchEvent(exitEnd);
      expect(shadow.querySelector('.ap-rail')).toBeNull();
      expect(shadow.querySelector('.sg-point-light-local')).toBeNull();
      expect(shadow.querySelector('svg[data-apogee-owned="1"]')).toBeNull();
      expect(document.querySelectorAll('canvas')).toHaveLength(0);
      expect(getSharedSoftGlassRefCount(document)).toBe(0);

      // 6. Coexistence with shared root-underlay engine (simulating theme-optics active):
      //    opening & closing Console attaches ONLY ShadowRoot local-underlay without touching root-underlay or spawning overlay canvases
      const regionA = document.createElement('div');
      regionA.id = 'apogee-region-a-glass';
      Object.defineProperty(regionA, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({ top: 0, left: 0, width: 1440, height: 900, right: 1440, bottom: 900, x: 0, y: 0, toJSON: () => ({}) }),
      });
      const rootEl = document.createElement('div');
      rootEl.id = 'root';
      document.body.append(regionA, rootEl);

      const sharedWithTheme = getSharedSoftGlassEngine(document);
      const regionHandle = sharedWithTheme.attachSurface(regionA, {
        shape: {
          kind: 'l-panel',
          orientation: 'top-left',
          armWidth: 260,
          armHeight: 46,
          innerCornerRadius: 12,
          openEdges: { top: true, right: true, bottom: true, left: true },
        },
        params: { cornerRadius: 0, squircleExponent: 2.0 },
        skipFilterSdfClip: true,
        viewportCulling: false,
        pointLightLayer: 'root-underlay',
      });
      expect(getSharedSoftGlassRefCount(document)).toBe(1);

      // Re-open Console while root-underlay is active -> refCount=2, zero overlay canvases
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'a', altKey: true, shiftKey: true, bubbles: true })
      );
      raf!.flushAll();
      expect(getSharedSoftGlassRefCount(document)).toBe(2);

      sharedWithTheme.setPointLightCursor(1180, 260, true, true);
      expect(shadow.querySelector('.sg-point-light-local')).not.toBeNull();
      expect(document.querySelectorAll('.sg-point-light-root-dodge')).toHaveLength(0);
      expect(document.querySelectorAll('.sg-point-light-root-overlay')).toHaveLength(1);
      expect(document.querySelectorAll('.sg-point-light-overlay, .sg-point-light-dodge')).toHaveLength(0);

      // Abort Console while open & lit -> removes ONLY Console's ShadowRoot local canvas & host; root-underlay stays intact!
      ac.abort();
      raf!.flushAll();

      expect(getSharedSoftGlassRefCount(document)).toBe(1);
      expect(document.getElementById(CONSOLE_HOST_ID)).toBeNull();
      expect(document.getElementById(TRIGGER_STYLE_ID)).toBeNull();
      expect(shadow.querySelectorAll('.sg-point-light-local, [data-apogee-owned="1"]')).toHaveLength(0);
      expect(document.querySelectorAll('.sg-point-light-root-dodge')).toHaveLength(0);
      expect(document.querySelectorAll('.sg-point-light-root-overlay')).toHaveLength(1);

      // Release theme-optics' simulated shared ref -> 0 residue everywhere
      regionHandle.dispose();
      releaseSharedSoftGlassEngine(document);
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
      expect(document.querySelectorAll('canvas')).toHaveLength(0);
      expect(getImageDataCalls).toBe(0);
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      HTMLCanvasElement.prototype.toDataURL = origToDataURL;
    }
  });

  it('never renders any Horizon Aura control in Optics (or any other tab) and never emits horizonAura in patchConfig payloads', () => {
    const h = createHarness();
    harnesses.push(h);
    const ac = new AbortController();
    controllers.push(ac);

    consolePlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    // Open Console (defaults to Optics / appearance tab)
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'a', altKey: true, shiftKey: true, bubbles: true })
    );
    raf!.flushAll();

    const shadow = document.getElementById(CONSOLE_HOST_ID)!.shadowRoot!;
    const rail = shadow.querySelector<HTMLElement>('.ap-rail')!;
    expect(rail).not.toBeNull();

    const opticsTab = Array.from(shadow.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
      (t) => t.textContent === 'Optics'
    )!;
    expect(opticsTab.getAttribute('aria-selected')).toBe('true');

    // 1. Zero Horizon Aura text, labels, or attributes in Optics tab
    expect(rail.textContent).not.toMatch(/horizon\s*aura/i);
    expect(rail.textContent).not.toMatch(/horizonAura|horizon_aura|ambient.?paused/i);

    const rowTitles = Array.from(shadow.querySelectorAll<HTMLElement>('.ap-row-title')).map((el) =>
      el.textContent?.trim()
    );
    expect(rowTitles).not.toContain('Horizon Aura');
    expect(rowTitles).toContain('Smooth Caret');
    expect(rowTitles).toContain('Streaming Ink Fade');

    // Optical Pipeline section specifically contains ONLY Motion, Smooth Caret & Streaming Ink Fade (zero Horizon Aura)
    const sections = Array.from(shadow.querySelectorAll<HTMLElement>('section.ap-section'));
    const opticalSection = sections.find(
      (s) => s.querySelector('.ap-eyebrow')?.textContent?.trim() === 'Optical Pipeline'
    );
    expect(opticalSection).toBeDefined();
    const opticalRowTitles = Array.from(
      opticalSection!.querySelectorAll<HTMLElement>('.ap-row-title')
    ).map((el) => el.textContent?.trim());
    expect(opticalRowTitles).toEqual(['Motion', 'Smooth Caret', 'Streaming Ink Fade']);

    // 2. Trigger every interactive control in the Optics tab and verify zero horizonAura in patchConfig payloads
    h.patchConfig.mockClear();

    for (const segBtn of Array.from(shadow.querySelectorAll<HTMLButtonElement>('button.ap-seg-btn'))) {
      segBtn.click();
    }
    for (const sw of Array.from(shadow.querySelectorAll<HTMLButtonElement>('button[role="switch"]'))) {
      sw.click();
    }
    for (const chip of Array.from(shadow.querySelectorAll<HTMLButtonElement>('button.ap-color-chip'))) {
      chip.click();
    }
    const range = shadow.querySelector<HTMLInputElement>('input[type="range"]')!;
    range.value = '1.8';
    range.dispatchEvent(new Event('input', { bubbles: true, composed: true }));

    expect(h.patchConfig.mock.calls.length).toBeGreaterThanOrEqual(10);

    let themePatchCount = 0;
    for (const [payload] of h.patchConfig.mock.calls as Array<[Record<string, unknown>]>) {
      const serialized = JSON.stringify(payload);
      expect(serialized).not.toContain('horizonAura');
      expect(serialized).not.toContain('horizon_aura');

      if (payload && typeof payload === 'object' && 'theme' in payload && payload.theme) {
        themePatchCount += 1;
        const themeObj = payload.theme as Record<string, unknown>;
        expect('horizonAura' in themeObj).toBe(false);
        expect('horizon_aura' in themeObj).toBe(false);
        expect(Object.keys(themeObj).sort()).toEqual([
          'colorScheme',
          'motion',
          'smoothCaret',
          'streamingInkFade',
        ]);
      }
    }
    expect(themePatchCount).toBeGreaterThanOrEqual(8);

    // 3. No other Console tab renders a Horizon Aura control either
    for (const tabLabel of ['Stage', 'Tools', 'Core']) {
      const tabBtn = Array.from(shadow.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
        (t) => t.textContent === tabLabel
      )!;
      tabBtn.click();
      expect(rail.textContent, `tab '${tabLabel}' must not mention Horizon Aura`).not.toMatch(
        /horizon\s*aura|horizonAura|horizon_aura/i
      );
    }
  });

  it('renders 5 Stage Source chips, toggles contextual Aurora Ripple tuning & media-only Readability Veil cleanly, dispatches exact patchConfig payloads, and preserves auroraRipple across source switches', () => {
    const initial = makeDefaultConfig();
    initial.wallpaper.source = { kind: 'aurora-ripple' };
    initial.wallpaper.readabilityVeil = 0.25;
    const h = createHarness(initial);
    harnesses.push(h);
    const ac = new AbortController();
    controllers.push(ac);

    // Helper that mirrors daemon round-trip by applying patched wallpaper config back into harness
    const applyLatestPatchToHarness = () => {
      const lastCall = h.patchConfig.mock.calls.at(-1);
      expect(lastCall).toBeDefined();
      const patch = lastCall![0] as Partial<ApogeeConfig>;
      const nextCfg: ApogeeConfig = {
        ...h.ctx.getConfig(),
        ...(patch.wallpaper ? { wallpaper: patch.wallpaper } : {}),
        ...(patch.softGlass ? { softGlass: patch.softGlass } : {}),
        ...(patch.theme ? { theme: patch.theme } : {}),
      };
      h.setConfig(nextCfg);
      h.emitStateChange();
      return patch;
    };

    consolePlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    // Open Console and switch to Stage tab
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'a', altKey: true, shiftKey: true, bubbles: true })
    );
    raf!.flushAll();
    const shadow = document.getElementById(CONSOLE_HOST_ID)!.shadowRoot!;
    const stageTab = Array.from(shadow.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
      (t) => t.textContent === 'Stage'
    )!;
    stageTab.click();

    // 1. Exactly 5 Stage Source chips & zero removed legacy procedural source labels
    const sourceGroup = shadow.querySelector<HTMLElement>('[role="group"][aria-label="Stage Source"]');
    expect(sourceGroup).not.toBeNull();
    const sourceChips = Array.from(sourceGroup!.querySelectorAll<HTMLButtonElement>('button.ap-source-chip'));
    expect(sourceChips.map((b) => b.textContent?.trim())).toEqual([
      'None (Solid)',
      'Follow Color Scheme',
      'Static Image',
      'Video Loop',
      'Wallpaper Engine',
    ]);
    expect(sourceChips[1].getAttribute('aria-pressed')).toBe('true');
    expect(shadow.textContent).not.toMatch(/Onboarding Ambient Glow|Character Sea Ripple/i);

    const findSectionByTitle = (title: string) =>
      Array.from(shadow.querySelectorAll<HTMLElement>('section.ap-section')).find(
        (s) => s.querySelector('.ap-eyebrow')?.textContent?.trim() === title
      );

    const findRangeInSection = (section: HTMLElement, rowTitle: string): HTMLInputElement => {
      const titles = Array.from(section.querySelectorAll<HTMLElement>('.ap-row-title'));
      const titleEl = titles.find((t) => t.textContent?.trim() === rowTitle);
      expect(titleEl, `missing range row "${rowTitle}"`).toBeDefined();
      const row = titleEl!.closest('.ap-range-row, .ap-field-row, div')!.parentElement ?? titleEl!.parentElement!;
      const input =
        titleEl!.closest('div')?.parentElement?.querySelector<HTMLInputElement>('input[type="range"]') ??
        row.querySelector<HTMLInputElement>('input[type="range"]');
      expect(input, `missing range input for "${rowTitle}"`).not.toBeNull();
      return input!;
    };

    const findSwitchInSection = (section: HTMLElement, rowTitle: string): HTMLButtonElement => {
      const titles = Array.from(section.querySelectorAll<HTMLElement>('.ap-row-title'));
      const titleEl = titles.find((t) => t.textContent?.trim() === rowTitle);
      expect(titleEl, `missing toggle row "${rowTitle}"`).toBeDefined();
      const row = titleEl!.closest('.ap-toggle-row, .ap-row') ?? titleEl!.parentElement!.parentElement!;
      const sw = row.querySelector<HTMLButtonElement>('button[role="switch"]');
      expect(sw, `missing switch button for "${rowTitle}"`).not.toBeNull();
      return sw!;
    };

    // 2. When source === 'aurora-ripple': Readability Veil is hidden (Aurora renders at 100%), Aurora Ripple section has 4 sliders + 3 toggles
    const stageSection = findSectionByTitle('Full-Bleed Stage')!;
    expect(stageSection).toBeDefined();
    expect(stageSection.querySelector('input[type="range"]')).toBeNull();

    const auroraSection = findSectionByTitle('Aurora Ripple')!;
    expect(auroraSection).toBeDefined();

    // 2a. Horizon Palette sub-picker is removed (Aurora Ripple follows unified Color Scheme)
    expect(auroraSection.querySelector('[aria-label="Aurora Palette"]')).toBeNull();

    // 2b. Exactly 4 sliders inside Aurora Ripple section dispatch exact fields
    const auroraRanges = auroraSection.querySelectorAll<HTMLInputElement>('input[type="range"]');
    expect(auroraRanges).toHaveLength(4);

    const glowSlider = findRangeInSection(auroraSection, 'Aurora Glow');
    glowSlider.value = '1.35';
    glowSlider.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    expect(applyLatestPatchToHarness().wallpaper?.auroraRipple.auroraIntensity).toBeCloseTo(1.35, 4);

    const dotSlider = findRangeInSection(auroraSection, 'Aurora Lattice');
    dotSlider.value = '0.45';
    dotSlider.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    expect(applyLatestPatchToHarness().wallpaper?.auroraRipple.dotWaveIntensity).toBeCloseTo(0.45, 4);

    const matrixSlider = findRangeInSection(auroraSection, 'Matrix Opacity');
    matrixSlider.value = '0.72';
    matrixSlider.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    expect(applyLatestPatchToHarness().wallpaper?.auroraRipple.matrixOpacity).toBeCloseTo(0.72, 4);

    const speedSlider = findRangeInSection(auroraSection, 'Motion Speed');
    speedSlider.value = '1.6';
    speedSlider.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    expect(applyLatestPatchToHarness().wallpaper?.auroraRipple.motionSpeed).toBeCloseTo(1.6, 4);

    // 2c. Exactly 3 toggles inside Aurora Ripple section dispatch exact boolean flips
    const auroraSwitches = auroraSection.querySelectorAll<HTMLButtonElement>('button[role="switch"]');
    expect(auroraSwitches).toHaveLength(3);

    const edgeAuroraSw = findSwitchInSection(auroraSection, 'Edge Aurora');
    edgeAuroraSw.click();
    expect(applyLatestPatchToHarness().wallpaper?.auroraRipple.edgeAurora).toBe(false);

    const clickRippleSw = findSwitchInSection(auroraSection, 'Click Ripples');
    clickRippleSw.click();
    expect(applyLatestPatchToHarness().wallpaper?.auroraRipple.clickRipple).toBe(false);

    const hoverParallaxSw = findSwitchInSection(auroraSection, 'Hover Parallax');
    hoverParallaxSw.click();
    expect(applyLatestPatchToHarness().wallpaper?.auroraRipple.interactiveHover).toBe(false);

    const customizedAurora = { ...h.ctx.getConfig().wallpaper.auroraRipple };
    expect(customizedAurora).toEqual({
      frameRate: 'native',
      auroraIntensity: 1.35,
      dotWaveIntensity: 0.45,
      matrixOpacity: 0.72,
      motionSpeed: 1.6,
      edgeAurora: false,
      clickRipple: false,
      interactiveHover: false,
    });

    // 3. Switch to Static Image -> Aurora Ripple section hides, Readability Veil (0..0.85 step 0.05) + Pixelated toggle appear, auroraRipple preserved
    sourceChips[2].click();
    const staticPatch = applyLatestPatchToHarness();
    expect(staticPatch.wallpaper?.source).toEqual({ kind: 'static-image', path: '' });
    expect(staticPatch.wallpaper?.auroraRipple).toEqual(customizedAurora);
    expect(findSectionByTitle('Aurora Ripple')).toBeUndefined();
    const mediaStageSection = findSectionByTitle('Full-Bleed Stage')!;
    const veilSlider = findRangeInSection(mediaStageSection, 'Readability Veil');
    expect(veilSlider.min).toBe('0');
    expect(veilSlider.max).toBe('0.85');
    expect(veilSlider.step).toBe('0.05');
    veilSlider.value = '0.55';
    veilSlider.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    const veilPatch = applyLatestPatchToHarness();
    expect(veilPatch.wallpaper?.readabilityVeil).toBeCloseTo(0.55, 4);
    expect(shadow.querySelector('input[aria-label="Local media path"]')).not.toBeNull();

    // 4. Switch to None (Solid) -> BOTH Stage Opacity and Aurora Ripple section hide, auroraRipple preserved
    sourceChips[0].click();
    const nonePatch = applyLatestPatchToHarness();
    expect(nonePatch.wallpaper?.source).toEqual({ kind: 'none' });
    expect(nonePatch.wallpaper?.auroraRipple).toEqual(customizedAurora);
    expect(findSectionByTitle('Aurora Ripple')).toBeUndefined();
    expect(findSectionByTitle('Full-Bleed Stage')!.querySelector('input[type="range"]')).toBeNull();
    expect(shadow.querySelector('input[aria-label="Local media path"]')).toBeNull();

    // 5. Switch back to Follow Color Scheme (aurora-ripple) -> section reappears with ALL custom auroraRipple settings intact
    sourceChips[1].click();
    const backPatch = applyLatestPatchToHarness();
    expect(backPatch.wallpaper?.source).toEqual({ kind: 'aurora-ripple' });
    expect(backPatch.wallpaper?.auroraRipple).toEqual(customizedAurora);

    const restoredAuroraSection = findSectionByTitle('Aurora Ripple')!;
    expect(restoredAuroraSection).toBeDefined();
    expect(Number(findRangeInSection(restoredAuroraSection, 'Aurora Glow').value)).toBeCloseTo(1.35, 4);
    expect(Number(findRangeInSection(restoredAuroraSection, 'Aurora Lattice').value)).toBeCloseTo(0.45, 4);
    expect(Number(findRangeInSection(restoredAuroraSection, 'Matrix Opacity').value)).toBeCloseTo(0.72, 4);
    expect(Number(findRangeInSection(restoredAuroraSection, 'Motion Speed').value)).toBeCloseTo(1.6, 4);
    expect(findSwitchInSection(restoredAuroraSection, 'Edge Aurora').getAttribute('aria-checked')).toBe('false');
    expect(findSwitchInSection(restoredAuroraSection, 'Click Ripples').getAttribute('aria-checked')).toBe('false');
    expect(findSwitchInSection(restoredAuroraSection, 'Hover Parallax').getAttribute('aria-checked')).toBe('false');
  });

  it('syncs Console unified point-light stops with COLOR_THEME_PRESETS across all 6 presets, Follow Background adaptive.lightStops, and pureWhiteLight override', () => {
    const initial = makeDefaultConfig();
    initial.softGlass = { masterIntensity: 1.25, pureWhiteLight: false };
    initial.theme.colorScheme = { mode: 'preset', preset: 'amber' };
    initial.wallpaper.source = { kind: 'aurora-ripple' };

    const h = createHarness(initial);
    harnesses.push(h);
    const ac = new AbortController();
    controllers.push(ac);

    consolePlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    // Open Console so rail acquires shared SoftGlassEngine and syncs point-light stops
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'a', altKey: true, shiftKey: true, bubbles: true })
    );
    raf!.flushAll();

    const engine = getSharedSoftGlassEngine(document);
    try {
      for (const preset of COLOR_THEME_PRESET_ORDER) {
        const nextCfg: ApogeeConfig = {
          ...h.ctx.getConfig(),
          theme: {
            ...h.ctx.getConfig().theme,
            colorScheme: { mode: 'preset', preset },
          },
        };
        h.setConfig(nextCfg);
        h.emitStateChange();

        const pl = engine.getPointLightConfig();
        expect(pl.colorMode).toBe('sectoral');
        expect(pl.sectorStops.map((s) => s.color)).toEqual(COLOR_THEME_PRESETS[preset].dark.lightStops);
      }

      // Media-backed Follow Background uses adaptive.lightStops
      const mediaStops = ['#112233', '#223344', '#334455', '#445566', '#556677', '#667788'];
      const adaptive: AdaptivePalette = {
        dark: {
          zoneA: '#090a0d',
          zoneB: '#12141a',
          elevated: '#1b1e28',
          ink: '#eef1f6',
          inkMuted: '#9aa3b5',
          accent: '#5b8cff',
          onAccent: '#090a0d',
          accentSoft: 'rgba(91,140,255,0.16)',
          hairline: 'rgba(255,255,255,0.08)',
          hairlineStrong: 'rgba(255,255,255,0.16)',
          gradientStart: '#5b8cff',
          gradientEnd: '#7dd8ff',
          success: '#42d98e',
          warning: '#f5b041',
          error: '#f87171',
          link: '#7aa7ff',
          codeForeground: '#cfd9f0',
          uiGradientStops: mediaStops,
        },
        light: {
          zoneA: '#faf9f5',
          zoneB: '#eeece6',
          elevated: '#ffffff',
          ink: '#141923',
          inkMuted: '#586274',
          accent: '#2d5bff',
          onAccent: '#ffffff',
          accentSoft: 'rgba(45,91,255,0.12)',
          hairline: 'rgba(18,20,24,0.09)',
          hairlineStrong: 'rgba(18,20,24,0.16)',
          gradientStart: '#2d5bff',
          gradientEnd: '#5b8cff',
          success: '#169c5b',
          warning: '#b45309',
          error: '#dc2626',
          link: '#2563eb',
          codeForeground: '#243b6b',
          uiGradientStops: mediaStops,
        },
        lightStops: mediaStops,
        isMonochrome: false,
      };
      const followMediaCfg: ApogeeConfig = {
        ...h.ctx.getConfig(),
        theme: {
          ...h.ctx.getConfig().theme,
          colorScheme: { mode: 'follow-background', preset: 'cobalt' },
        },
        wallpaper: {
          ...h.ctx.getConfig().wallpaper,
          source: { kind: 'static-image', path: 'C:/wall.png' },
        },
      };
      h.setConfig(followMediaCfg);
      h.emitStateChange();
      h.setAdaptivePalette(adaptive);
      consolePlugin.onAdaptivePalette?.(adaptive);
      expect(engine.getPointLightConfig().sectorStops.map((s) => s.color)).toEqual(mediaStops);

      // Pure White Light overrides point-light mode to 'solid'
      const pureWhiteCfg: ApogeeConfig = {
        ...followMediaCfg,
        softGlass: { masterIntensity: 1.25, pureWhiteLight: true },
      };
      h.setConfig(pureWhiteCfg);
      h.emitStateChange();
      expect(engine.getPointLightConfig().colorMode).toBe('solid');

      // Clearing adaptive palette falls back to preset stops when pureWhiteLight is off
      h.setAdaptivePalette(null);
      h.setConfig({
        ...followMediaCfg,
        softGlass: { masterIntensity: 1.25, pureWhiteLight: false },
      });
      h.emitStateChange();
      consolePlugin.onAdaptivePalette?.(null);
      expect(engine.getPointLightConfig().sectorStops.map((s) => s.color)).toEqual(
        COLOR_THEME_PRESETS.cobalt.dark.lightStops
      );
    } finally {
      releaseSharedSoftGlassEngine(document);
    }
  });

  it('renders Frame Rate segmented control inside contextual Aurora Ripple section, dispatches exact frameRate patchConfig payloads preserving all sibling fields, syncs external updates, and preserves frameRate across stage source switches', () => {
    const initial = makeDefaultConfig();
    initial.wallpaper = {
      source: { kind: 'aurora-ripple' },
      readabilityVeil: 0.25,
      glassVeilRelief: 0,
      pixelated: false,
      maxFps: 45,
      pauseOnBlur: false,
      pauseOnStreaming: false,
      auroraRipple: {
        frameRate: 'native',
        auroraIntensity: 1.25,
        dotWaveIntensity: 0.6,
        matrixOpacity: 0.52,
        motionSpeed: 1.3,
        edgeAurora: true,
        clickRipple: false,
        interactiveHover: false,
      },
      rememberedSources: {
        staticImagePath: '',
        videoLoopPath: '',
        weWorkshopId: '',
        weBakedVideoPath: '',
        weSceneTitle: '',
      },
    };
    const h = createHarness(initial);
    harnesses.push(h);
    const ac = new AbortController();
    controllers.push(ac);

    const applyLatestPatchToHarness = () => {
      const lastCall = h.patchConfig.mock.calls.at(-1);
      expect(lastCall).toBeDefined();
      const patch = lastCall![0] as Partial<ApogeeConfig>;
      const nextCfg: ApogeeConfig = {
        ...h.ctx.getConfig(),
        ...(patch.wallpaper ? { wallpaper: patch.wallpaper } : {}),
        ...(patch.softGlass ? { softGlass: patch.softGlass } : {}),
        ...(patch.theme ? { theme: patch.theme } : {}),
      };
      h.setConfig(nextCfg);
      h.emitStateChange();
      return patch;
    };

    consolePlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    // Open Console and switch to Stage tab
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'a', altKey: true, shiftKey: true, bubbles: true })
    );
    raf!.flushAll();
    const shadow = document.getElementById(CONSOLE_HOST_ID)!.shadowRoot!;
    const stageTab = Array.from(shadow.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
      (t) => t.textContent === 'Stage'
    )!;
    stageTab.click();

    const findSectionByTitle = (title: string) =>
      Array.from(shadow.querySelectorAll<HTMLElement>('section.ap-section')).find(
        (s) => s.querySelector('.ap-eyebrow')?.textContent?.trim() === title
      );

    const findFrameRateButtons = () => {
      const auroraSection = findSectionByTitle('Aurora Ripple');
      expect(auroraSection, 'Aurora Ripple section must be rendered').toBeDefined();
      const rowTitle = Array.from(auroraSection!.querySelectorAll<HTMLElement>('.ap-row-title')).find(
        (el) => el.textContent?.trim() === 'Frame Rate'
      );
      expect(rowTitle, 'Frame Rate row must exist inside Aurora Ripple section').toBeDefined();
      const rowContainer =
        rowTitle!.closest('.ap-row, .ap-field-row, .ap-range-row') ?? rowTitle!.parentElement!.parentElement!;
      const segGroup =
        rowContainer.querySelector<HTMLElement>('.ap-seg[role="group"]') ??
        auroraSection!.querySelector<HTMLElement>('.ap-seg[role="group"]');
      expect(segGroup, 'Frame Rate segmented control must be rendered').not.toBeNull();
      return Array.from(segGroup!.querySelectorAll<HTMLButtonElement>('button.ap-seg-btn'));
    };

    // 1. Renders exact 3 Frame Rate options in order: Native, 60 FPS, 30 FPS
    const buttons = findFrameRateButtons();
    expect(buttons.map((b) => b.textContent?.trim())).toEqual(['Native', '60 FPS', '30 FPS']);
    expect(buttons.map((b) => b.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false']);

    // 2. Click '60 FPS' -> dispatches exact patchConfig updating frameRate to '60' while preserving ALL other fields
    h.patchConfig.mockClear();
    buttons[1].click();
    expect(h.patchConfig).toHaveBeenCalledTimes(1);
    const patch60 = applyLatestPatchToHarness();
    expect(patch60).toEqual({
      wallpaper: {
        source: { kind: 'aurora-ripple' },
        readabilityVeil: 0.25,
        glassVeilRelief: 0,
        pixelated: false,
        maxFps: 45,
        pauseOnBlur: false,
        pauseOnStreaming: false,
        auroraRipple: {
          frameRate: '60',
          auroraIntensity: 1.25,
          dotWaveIntensity: 0.6,
          matrixOpacity: 0.52,
          motionSpeed: 1.3,
          edgeAurora: true,
          clickRipple: false,
          interactiveHover: false,
        },
        rememberedSources: {
          staticImagePath: '',
          videoLoopPath: '',
          weWorkshopId: '',
          weBakedVideoPath: '',
          weSceneTitle: '',
        },
      },
    });
    expect(findFrameRateButtons().map((b) => b.getAttribute('aria-pressed'))).toEqual([
      'false',
      'true',
      'false',
    ]);

    // 3. Click '30 FPS' -> dispatches exact patchConfig updating frameRate to '30' while preserving ALL other fields
    h.patchConfig.mockClear();
    findFrameRateButtons()[2].click();
    expect(h.patchConfig).toHaveBeenCalledTimes(1);
    const patch30 = applyLatestPatchToHarness();
    expect(patch30.wallpaper?.auroraRipple).toEqual({
      frameRate: '30',
      auroraIntensity: 1.25,
      dotWaveIntensity: 0.6,
      matrixOpacity: 0.52,
      motionSpeed: 1.3,
      edgeAurora: true,
      clickRipple: false,
      interactiveHover: false,
    });
    expect(patch30.wallpaper?.readabilityVeil).toBe(0.25);
    expect(patch30.wallpaper?.pixelated).toBe(false);
    expect(patch30.wallpaper?.maxFps).toBe(45);
    expect(patch30.wallpaper?.pauseOnBlur).toBe(false);
    expect(patch30.wallpaper?.pauseOnStreaming).toBe(false);
    expect(findFrameRateButtons().map((b) => b.getAttribute('aria-pressed'))).toEqual([
      'false',
      'false',
      'true',
    ]);

    // 4. Editing other Aurora Ripple / Stage controls while frameRate === '30' must NOT clobber frameRate
    const auroraSection = findSectionByTitle('Aurora Ripple')!;
    const glowRange = auroraSection.querySelector<HTMLInputElement>('input[type="range"]')!;
    glowRange.value = '1.4';
    glowRange.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    expect(applyLatestPatchToHarness().wallpaper?.auroraRipple.frameRate).toBe('30');

    const firstToggle = auroraSection.querySelector<HTMLButtonElement>('button[role="switch"]')!;
    firstToggle.click();
    expect(applyLatestPatchToHarness().wallpaper?.auroraRipple.frameRate).toBe('30');

    const expectedPreservedAurora = { ...h.ctx.getConfig().wallpaper.auroraRipple };
    expect(expectedPreservedAurora.frameRate).toBe('30');
    expect(expectedPreservedAurora.auroraIntensity).toBeCloseTo(1.4, 4);
    expect(expectedPreservedAurora.edgeAurora).toBe(false);
    expect(expectedPreservedAurora.clickRipple).toBe(false);

    // 5. Switch stage sources: Follow Color Scheme -> Static Image -> None (Solid) -> Video Loop -> Follow Color Scheme
    //    frameRate MUST stay '30' in every patchConfig payload and re-render as selected on return!
    const sourceChips = Array.from(
      shadow.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Stage Source"] button.ap-source-chip')
    );
    expect(sourceChips.map((b) => b.textContent?.trim())).toEqual([
      'None (Solid)',
      'Follow Color Scheme',
      'Static Image',
      'Video Loop',
      'Wallpaper Engine',
    ]);

    // -> Static Image
    sourceChips[2].click();
    const staticPatch = applyLatestPatchToHarness();
    expect(staticPatch.wallpaper?.source).toEqual({ kind: 'static-image', path: '' });
    expect(staticPatch.wallpaper?.auroraRipple).toEqual(expectedPreservedAurora);
    expect(findSectionByTitle('Aurora Ripple')).toBeUndefined();

    // -> None (Solid)
    sourceChips[0].click();
    const nonePatch = applyLatestPatchToHarness();
    expect(nonePatch.wallpaper?.source).toEqual({ kind: 'none' });
    expect(nonePatch.wallpaper?.auroraRipple).toEqual(expectedPreservedAurora);
    expect(findSectionByTitle('Aurora Ripple')).toBeUndefined();

    // -> Video Loop
    sourceChips[3].click();
    const videoPatch = applyLatestPatchToHarness();
    expect(videoPatch.wallpaper?.source).toEqual({ kind: 'video-loop', path: '' });
    expect(videoPatch.wallpaper?.auroraRipple).toEqual(expectedPreservedAurora);
    expect(findSectionByTitle('Aurora Ripple')).toBeUndefined();

    // -> Back to Aurora Ripple
    sourceChips[1].click();
    const backPatch = applyLatestPatchToHarness();
    expect(backPatch.wallpaper?.source).toEqual({ kind: 'aurora-ripple' });
    expect(backPatch.wallpaper?.auroraRipple).toEqual(expectedPreservedAurora);
    expect(findFrameRateButtons().map((b) => b.getAttribute('aria-pressed'))).toEqual([
      'false',
      'false',
      'true',
    ]);

    // 6. Click 'Native' -> dispatches exact patchConfig updating frameRate back to 'native' while preserving all edits
    h.patchConfig.mockClear();
    findFrameRateButtons()[0].click();
    expect(h.patchConfig).toHaveBeenCalledTimes(1);
    const patchNative = applyLatestPatchToHarness();
    expect(patchNative.wallpaper?.auroraRipple).toEqual({
      ...expectedPreservedAurora,
      frameRate: 'native',
    });
    expect(findFrameRateButtons().map((b) => b.getAttribute('aria-pressed'))).toEqual([
      'true',
      'false',
      'false',
    ]);

    // 7. External daemon config updates sync aria-pressed cleanly without emitting spurious patchConfig calls
    h.patchConfig.mockClear();
    for (const [rate, expectedPressed] of [
      ['60', ['false', 'true', 'false']],
      ['30', ['false', 'false', 'true']],
      ['native', ['true', 'false', 'false']],
    ] as const) {
      h.setConfig({
        ...h.ctx.getConfig(),
        wallpaper: {
          ...h.ctx.getConfig().wallpaper,
          auroraRipple: {
            ...h.ctx.getConfig().wallpaper.auroraRipple,
            frameRate: rate,
          },
        },
      });
      h.emitStateChange();
      expect(findFrameRateButtons().map((b) => b.getAttribute('aria-pressed'))).toEqual([
        ...expectedPressed,
      ]);
    }
    expect(h.patchConfig).not.toHaveBeenCalled();
  });

  it('toggles data-browser-occluder="true" on #apogee-console-host strictly while the Console rail is mounted so native browser WebContentsView lowers beneath open Console and restores on close/abort', () => {
    const initial = makeDefaultConfig();
    initial.theme.motion = 'off';
    const h = createHarness(initial);
    harnesses.push(h);
    const ac = new AbortController();
    controllers.push(ac);

    consolePlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    const host = document.getElementById(CONSOLE_HOST_ID)!;
    expect(host).not.toBeNull();
    // Closed by default -> MUST NOT occlude interactive built-in browser WebContentsView
    expect(host.hasAttribute('data-browser-occluder')).toBe(false);

    // Open Console via Alt+Shift+A -> sets data-browser-occluder="true" immediately
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'a', altKey: true, shiftKey: true, bubbles: true })
    );
    raf!.flushAll();
    expect(host.shadowRoot!.querySelector('.ap-rail')).not.toBeNull();
    expect(host.getAttribute('data-browser-occluder')).toBe('true');

    // Close via Escape -> removes data-browser-occluder cleanly once unmounted
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    raf!.flushAll();
    expect(host.shadowRoot!.querySelector('.ap-rail')).toBeNull();
    expect(host.hasAttribute('data-browser-occluder')).toBe(false);

    // Re-open and abort mid-open -> host unmounts cleanly with zero occluder residue
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'a', altKey: true, shiftKey: true, bubbles: true })
    );
    raf!.flushAll();
    expect(host.getAttribute('data-browser-occluder')).toBe('true');

    ac.abort();
    expect(host.hasAttribute('data-browser-occluder')).toBe(false);
    expect(document.getElementById(CONSOLE_HOST_ID)).toBeNull();
  });

  it('localizes Console tabs, labels, sections, and aria-labels across zh-CN, zh-TW, and en, falling back cleanly to en for unsupported plugin locales (ja, fr, de)', () => {
    // Direct helper verification
    expect(formatLocaleNativeName('auto', 'en')).toBe('System Default');
    expect(formatLocaleNativeName('auto', 'zh-CN')).toBe('跟随系统');
    expect(formatLocaleNativeName('auto', 'zh-TW')).toBe('跟隨系統');
    expect(formatLocaleNativeName('zh-CN', 'en')).toBe('简体中文');
    expect(formatLocaleNativeName('zh-TW', 'en')).toBe('繁體中文');
    expect(formatLocaleNativeName('ja', 'zh-CN')).toBe('日本語');
    expect(formatHostI18nDiagnostic('official-bridge', 'zh-CN', 'zh-CN')).toBe('official-bridge · zh-CN');
    expect(formatHostI18nDiagnostic('official-native', 'ja', 'en')).toBe('official-native · ja');
    expect(formatHostI18nDiagnostic('off', 'en', 'en')).toBe('off');
    expect(formatHostI18nDiagnostic('off', 'zh-CN', 'zh-CN')).toBe('关闭');
    expect(formatHostI18nDiagnostic('off', 'zh-TW', 'zh-TW')).toBe('關閉');

    const toolbar = document.createElement('div');
    toolbar.setAttribute('data-testid', 'pane-titlebar-toolbar');
    const moreBtn = document.createElement('button');
    moreBtn.setAttribute('data-testid', 'titlebar-more-actions');
    moreBtn.textContent = '⋮';
    toolbar.appendChild(moreBtn);
    document.body.appendChild(toolbar);

    const cfg = makeDefaultConfig();
    cfg.theme.motion = 'off';
    cfg.i18n = { enabled: true, locale: 'zh-CN', localizeSwarm: true };

    const h = createHarness(cfg, {
      effectiveLocale: 'zh-CN',
      uiLocale: 'zh-CN',
      officialEnabled: false,
      mode: 'official-bridge',
      supportedLocales: DEFAULT_SUPPORTED_HOST_LOCALES,
    });
    harnesses.push(h);
    const ac = new AbortController();
    controllers.push(ac);

    consolePlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    const triggerBtn = toolbar.querySelector<HTMLButtonElement>('[data-apogee-trigger="1"]')!;
    expect(triggerBtn.getAttribute('aria-label')).toBe(getConsoleMessages('zh-CN').triggerAria);
    expect(triggerBtn.title).toBe(getConsoleMessages('zh-CN').triggerTitle);

    // Open Console -> verify zh-CN tabs, brand, sections, and dialog aria-label
    triggerBtn.click();
    raf!.flushAll();

    const shadow = document.getElementById(CONSOLE_HOST_ID)!.shadowRoot!;
    const rail = shadow.querySelector<HTMLElement>('.ap-rail')!;
    const getTabLabels = () =>
      Array.from(shadow.querySelectorAll<HTMLButtonElement>('[role="tab"]')).map((t) =>
        t.textContent?.trim()
      );

    expect(rail.getAttribute('aria-label')).toBe('Apogee 控制台');
    const brandEl = shadow.querySelector<HTMLElement>('.ap-brand');
    expect(brandEl).not.toBeNull();
    expect(brandEl!.getAttribute('role')).toBe('img');
    expect(brandEl!.getAttribute('aria-label')).toBe('Apogee');
    const wordmarkSvg = brandEl!.querySelector<SVGSVGElement>(
      'svg.ap-brand-wordmark[data-apogee-logo="wordmark"]'
    );
    expect(wordmarkSvg).not.toBeNull();
    expect(wordmarkSvg!.querySelectorAll('path')).toHaveLength(3);
    expect(wordmarkSvg!.querySelector('circle[data-apogee-logo-orb="1"]')).not.toBeNull();
    expect(shadow.querySelector('.ap-brand-cn')).toBeNull();
    expect(rail.textContent).not.toMatch(/\u8fdc\u5730\u70b9|\u9060\u5730\u9ede/);
    expect(getTabLabels()).toEqual(['光学', '舞台', '工具', '核心']);
    expect(rail.textContent).toContain('配色方案');
    expect(rail.textContent).toContain('柔光玻璃');

    // Switch hostLocale to zh-TW -> Traditional Chinese labels, Apogee-only brand wordmark
    h.setHostLocale({
      effectiveLocale: 'zh-TW',
      uiLocale: 'zh-TW',
      officialEnabled: false,
      mode: 'official-bridge',
      supportedLocales: DEFAULT_SUPPORTED_HOST_LOCALES,
    });
    h.emitStateChange();
    expect(triggerBtn.getAttribute('aria-label')).toBe('Apogee 控制台');
    expect(shadow.querySelector('.ap-brand-cn')).toBeNull();
    expect(shadow.querySelector('svg.ap-brand-wordmark[data-apogee-logo="wordmark"]')).not.toBeNull();
    expect(rail.textContent).not.toMatch(/\u8fdc\u5730\u70b9|\u9060\u5730\u9ede/);
    expect(getTabLabels()).toEqual(['光學', '舞台', '工具', '核心']);
    expect(rail.textContent).toContain('配色方案');
    expect(rail.textContent).toContain('排版字體');

    // Switch to unsupported plugin locales (`ja`, `fr`, `de`) -> clean fallback to English (`en`)
    for (const loc of ['ja', 'fr', 'de']) {
      h.setHostLocale({
        effectiveLocale: loc,
        uiLocale: 'en',
        officialEnabled: false,
        mode: 'official-bridge',
        supportedLocales: DEFAULT_SUPPORTED_HOST_LOCALES,
      });
      h.emitStateChange();

      expect(triggerBtn.getAttribute('aria-label'), `trigger aria for ${loc}`).toBe('Apogee Console');
      expect(triggerBtn.title, `trigger title for ${loc}`).toBe('Apogee Console (Alt+Shift+A)');
      expect(rail.getAttribute('aria-label'), `rail aria for ${loc}`).toBe('Apogee Console');
      expect(getTabLabels(), `tabs for ${loc}`).toEqual(['Optics', 'Stage', 'Tools', 'Core']);
      expect(rail.textContent, `section for ${loc}`).toContain('Color Scheme');
      expect(rail.textContent, `section for ${loc}`).toContain('Typography');
    }
  });

  it('Tools tab renders language quick-chips + full select with exact i18n patches when officialEnabled=false, hides ALL host language controls when officialEnabled=true, and Core tab reports Host i18n diagnostics', () => {
    const initial = makeDefaultConfig();
    initial.theme.motion = 'off';
    initial.i18n = { enabled: true, locale: 'zh-TW', localizeSwarm: true };

    const supported = ['en', 'zh-CN', 'zh-TW', 'ja', 'ko', 'fr', 'de', 'es-419'];
    const h = createHarness(initial, {
      effectiveLocale: 'zh-TW',
      uiLocale: 'zh-TW',
      officialEnabled: false,
      mode: 'official-bridge',
      supportedLocales: supported,
    });
    harnesses.push(h);
    const ac = new AbortController();
    controllers.push(ac);

    consolePlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    // Open Console and switch to Tools tab (index 2)
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'a', altKey: true, shiftKey: true, bubbles: true })
    );
    raf!.flushAll();

    const shadow = document.getElementById(CONSOLE_HOST_ID)!.shadowRoot!;
    const tabs = () => Array.from(shadow.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    tabs()[2].click(); // Tools

    // 1. officialEnabled === false & i18n.enabled === true -> renders quick-chips + full <select> + Localize Swarm
    const controlsBlock = shadow.querySelector<HTMLElement>('[data-apogee-i18n-controls="1"]');
    expect(controlsBlock).not.toBeNull();

    const quickChips = Array.from(controlsBlock!.querySelectorAll<HTMLButtonElement>('button.ap-light-chip'));
    expect(quickChips.map((b) => b.textContent?.trim())).toEqual([
      '跟隨系統',
      '简体中文',
      '繁體中文',
      'English',
      '日本語',
      '한국어',
    ]);
    // zh-TW chip must be pressed
    expect(quickChips[2].getAttribute('aria-pressed')).toBe('true');

    const langSelect = controlsBlock!.querySelector<HTMLButtonElement>('button.ap-select[role="combobox"]');
    expect(langSelect).not.toBeNull();
    expect(langSelect!.getAttribute('data-value')).toBe('zh-TW');
    langSelect!.click();
    const openListbox = shadow.querySelector<HTMLElement>('[role="listbox"]');
    expect(openListbox).not.toBeNull();
    const initialOptions = Array.from(openListbox!.querySelectorAll<HTMLButtonElement>('[role="option"]'));
    expect(initialOptions.map((o) => o.getAttribute('data-value'))).toEqual(['auto', ...supported]);
    // Close dropdown before clicking quick-chip
    langSelect!.click();
    expect(shadow.querySelector('[role="listbox"]')).toBeNull();

    // Click quick-chip `日本語` -> dispatches exact i18n patch with enabled: true, locale: 'ja'
    h.patchConfig.mockClear();
    quickChips[4].click();
    expect(h.patchConfig).toHaveBeenCalledTimes(1);
    expect(h.patchConfig).toHaveBeenCalledWith({
      i18n: { enabled: true, locale: 'ja', localizeSwarm: true },
    });

    // Regression: when daemon confirms locale='ja' and uiLocale flips zh-TW -> en (rebuilding option labels),
    // custom Select value MUST stay synchronized to 'ja' instead of resetting to 'auto'.
    const jaCfg = makeDefaultConfig();
    jaCfg.theme.motion = 'off';
    jaCfg.i18n = { enabled: true, locale: 'ja', localizeSwarm: true };
    h.setConfig(jaCfg);
    h.setHostLocale({
      effectiveLocale: 'ja',
      uiLocale: 'en',
      officialEnabled: false,
      mode: 'official-bridge',
      supportedLocales: supported,
    });
    h.emitStateChange();
    expect(langSelect!.getAttribute('data-value')).toBe('ja');

    // Restore zh-TW state before continuing checks
    h.setConfig(initial);
    h.setHostLocale({
      effectiveLocale: 'zh-TW',
      uiLocale: 'zh-TW',
      officialEnabled: false,
      mode: 'official-bridge',
      supportedLocales: supported,
    });
    h.emitStateChange();
    expect(langSelect!.getAttribute('data-value')).toBe('zh-TW');

    // Open custom Select & choose `es-419` -> dispatches exact i18n patch with enabled: true, locale: 'es-419'
    h.patchConfig.mockClear();
    langSelect!.click();
    const esOpt = shadow.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="es-419"]');
    expect(esOpt).not.toBeNull();
    esOpt!.click();
    expect(shadow.querySelector('[role="listbox"]')).toBeNull();
    expect(h.patchConfig).toHaveBeenCalledTimes(1);
    expect(h.patchConfig).toHaveBeenCalledWith({
      i18n: { enabled: true, locale: 'es-419', localizeSwarm: true },
    });

    // Click quick-chip `System Default` -> dispatches exact i18n patch with enabled: true, locale: 'auto'
    h.patchConfig.mockClear();
    quickChips[0].click();
    expect(h.patchConfig).toHaveBeenCalledWith({
      i18n: { enabled: true, locale: 'auto', localizeSwarm: true },
    });

    // 2. Core tab displays exact `Host i18n` diagnostics across official-bridge / official-native / off
    tabs()[3].click(); // Core
    const findHostI18nDiagValue = () => {
      const kvs = Array.from(shadow.querySelectorAll<HTMLElement>('.ap-kv'));
      const row = kvs.find((kv) => {
        const k = kv.querySelector('.ap-kv-k')?.textContent?.trim();
        return k === 'Host i18n' || k === '宿主多语言' || k === '宿主多語系';
      });
      return row?.querySelector('.ap-kv-v')?.textContent?.trim();
    };

    expect(findHostI18nDiagValue()).toBe('official-bridge · zh-TW');

    h.setHostLocale({
      effectiveLocale: 'zh-CN',
      uiLocale: 'zh-CN',
      officialEnabled: false,
      mode: 'official-bridge',
      supportedLocales: supported,
    });
    h.emitStateChange();
    expect(findHostI18nDiagValue()).toBe('official-bridge · zh-CN');

    h.setHostLocale({
      effectiveLocale: 'en',
      uiLocale: 'en',
      officialEnabled: false,
      mode: 'off',
      supportedLocales: supported,
    });
    h.emitStateChange();
    expect(findHostI18nDiagValue()).toBe('off');

    // 3. Flip officialEnabled === true -> Core shows `official-native · ja`, Tools COMPLETELY HIDES all host language controls,
    //    and Console continues translating in lockstep with hostLocale.uiLocale!
    h.setHostLocale({
      effectiveLocale: 'ja',
      uiLocale: 'en',
      officialEnabled: true,
      mode: 'official-native',
      supportedLocales: supported,
    });
    h.emitStateChange();
    expect(findHostI18nDiagValue()).toBe('official-native · ja');

    tabs()[2].click(); // Tools
    const rail = shadow.querySelector<HTMLElement>('.ap-rail')!;
    expect(shadow.querySelector('[data-apogee-i18n-controls="1"]')).toBeNull();
    expect(shadow.querySelector('.ap-select')).toBeNull();
    expect(rail.textContent).not.toContain('Host Localization');
    expect(rail.textContent).not.toContain('Interface Language');
    expect(rail.textContent).not.toContain('Localize Swarm Panel');
    // Unrelated Tools controls MUST remain visible
    expect(rail.textContent).toContain('Quota & Context Telemetry HUD');
    expect(rail.textContent).toContain('Workbench Modules');

    // Official host switches to zh-CN while officialEnabled === true -> Console translates in lockstep while controls STAY hidden
    h.setHostLocale({
      effectiveLocale: 'zh-CN',
      uiLocale: 'zh-CN',
      officialEnabled: true,
      mode: 'official-native',
      supportedLocales: supported,
    });
    h.emitStateChange();
    expect(tabs().map((t) => t.textContent?.trim())).toEqual(['光学', '舞台', '工具', '核心']);
    expect(shadow.querySelector('[data-apogee-i18n-controls="1"]')).toBeNull();
    expect(shadow.querySelector('.ap-select')).toBeNull();
    expect(rail.textContent).not.toContain('宿主界面本地化');
    expect(rail.textContent).not.toContain('汉化 Swarm 协作面板');
    expect(rail.textContent).toContain('配额与上下文遥测栏');
  });

  it('re-attaches embedded titlebar A trigger and updates localization when html[lang] mutates and #root replaces the titlebar DOM (React locale remount)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    try {
      const root = document.createElement('div');
      root.id = 'root';
      const buildShellWithToolbar = (tag: string) => {
        const shell = document.createElement('div');
        shell.setAttribute('data-testid', 'workbench-shell');
        shell.dataset.mount = tag;
        const titleBar = document.createElement('header');
        titleBar.setAttribute('data-testid', 'title-menu-bar');
        const toolbar = document.createElement('div');
        toolbar.setAttribute('data-testid', 'pane-titlebar-toolbar');
        const more = document.createElement('button');
        more.setAttribute('data-testid', 'titlebar-more-actions');
        more.textContent = '⋮';
        toolbar.appendChild(more);
        titleBar.appendChild(toolbar);
        shell.appendChild(titleBar);
        return { shell, titleBar, toolbar, more };
      };

      const mount1 = buildShellWithToolbar('v1');
      root.appendChild(mount1.shell);
      document.body.appendChild(root);
      document.documentElement.setAttribute('lang', 'en');

      const cfg = makeDefaultConfig();
      cfg.i18n = { enabled: true, locale: 'auto', localizeSwarm: true };
      const h = createHarness(cfg, {
        effectiveLocale: 'en',
        uiLocale: 'en',
        officialEnabled: false,
        mode: 'official-bridge',
        supportedLocales: DEFAULT_SUPPORTED_HOST_LOCALES,
      });
      harnesses.push(h);
      const ac = new AbortController();
      controllers.push(ac);

      consolePlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      const btn1 = mount1.toolbar.querySelector<HTMLButtonElement>('[data-apogee-trigger="1"]');
      expect(btn1).not.toBeNull();
      expect(btn1!.getAttribute('aria-label')).toBe('Apogee Console');

      // Simulate React `<Fragment key={locale}>` full subtree replacement inside `#root`
      // (document.body childList does NOT mutate; old shell/titleBar/toolbar are detached)
      const mount2 = buildShellWithToolbar('v2');
      root.replaceChildren(mount2.shell);
      h.setHostLocale({
        effectiveLocale: 'zh-CN',
        uiLocale: 'zh-CN',
        officialEnabled: false,
        mode: 'official-bridge',
        supportedLocales: DEFAULT_SUPPORTED_HOST_LOCALES,
      });
      document.documentElement.setAttribute('lang', 'zh-CN');

      await Promise.resolve();
      raf!.flushAll();
      vi.advanceTimersByTime(100);
      raf!.flushAll();

      const btn2 = mount2.toolbar.querySelector<HTMLButtonElement>('[data-apogee-trigger="1"]');
      expect(btn2).not.toBeNull();
      expect(Array.from(mount2.toolbar.children)).toEqual([mount2.more, btn2]);
      expect(btn2!.getAttribute('aria-label')).toBe('Apogee 控制台');
      expect(btn2!.title).toBe('Apogee 控制台 (Alt+Shift+A)');

      // Trigger another html[lang] mutation and abort BEFORE the 80ms remount timer fires -> zero residue/re-attach!
      document.documentElement.setAttribute('lang', 'zh-TW');
      await Promise.resolve();
      ac.abort();
      vi.advanceTimersByTime(200);
      raf!.flushAll();

      expect(mount2.toolbar.querySelector('[data-apogee-trigger="1"]')).toBeNull();
      expect(document.getElementById(CONSOLE_HOST_ID)).toBeNull();
      expect(document.getElementById(TRIGGER_STYLE_ID)).toBeNull();
    } finally {
      vi.useRealTimers();
      document.documentElement.removeAttribute('lang');
    }
  });

  describe('Schema v4 Unified Color Scheme, Follow Background Disabled UX, Pure White Light & 5-Source Stage', () => {
    function makeAdaptiveSample(isMonochrome: boolean): AdaptivePalette {
      return {
        dark: {
          zoneA: '#101218',
          zoneB: '#181c26',
          elevated: '#222836',
          ink: '#eef2f7',
          inkMuted: '#9aa4b6',
          accent: '#6fa8ff',
          onAccent: '#090b10',
          accentSoft: 'rgba(111, 168, 255, 0.16)',
          hairline: 'rgba(255, 255, 255, 0.08)',
          hairlineStrong: 'rgba(255, 255, 255, 0.16)',
          gradientStart: '#6fa8ff',
          gradientEnd: '#a07cff',
          success: '#42d98e',
          warning: '#f5b041',
          error: '#f87171',
          link: '#7aa7ff',
          codeForeground: '#cfd9f0',
          uiGradientStops: ['#ff7a90', '#ffc45d', '#6be088', '#3ddfd4', '#6fa8ff', '#cf7dff'],
        },
        light: {
          zoneA: '#f7f9fc',
          zoneB: '#ebeff6',
          elevated: '#ffffff',
          ink: '#141822',
          inkMuted: '#566072',
          accent: '#2350d8',
          onAccent: '#ffffff',
          accentSoft: 'rgba(35, 80, 216, 0.12)',
          hairline: 'rgba(15, 23, 42, 0.09)',
          hairlineStrong: 'rgba(15, 23, 42, 0.16)',
          gradientStart: '#2350d8',
          gradientEnd: '#6838d6',
          success: '#169c5b',
          warning: '#b45309',
          error: '#dc2626',
          link: '#2563eb',
          codeForeground: '#243b6b',
          uiGradientStops: ['#b8334e', '#996400', '#187c42', '#007378', '#2350d8', '#7d2db8'],
        },
        lightStops: ['#ff7799', '#ffd166', '#80f58c', '#4eeae2', '#709eff', '#de7eff'],
        isMonochrome,
      };
    }

    function setNavigatorPlatform(platform: string, userAgent: string): () => void {
      const nav = globalThis.navigator;
      const origPlatform = Object.getOwnPropertyDescriptor(nav, 'platform');
      const origUa = Object.getOwnPropertyDescriptor(nav, 'userAgent');
      Object.defineProperty(nav, 'platform', { configurable: true, get: () => platform });
      Object.defineProperty(nav, 'userAgent', { configurable: true, get: () => userAgent });
      return () => {
        if (origPlatform) Object.defineProperty(nav, 'platform', origPlatform);
        else delete (nav as unknown as Record<string, unknown>).platform;
        if (origUa) Object.defineProperty(nav, 'userAgent', origUa);
        else delete (nav as unknown as Record<string, unknown>).userAgent;
      };
    }

    function openConsoleShadow(): ShadowRoot {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'a', altKey: true, shiftKey: true, bubbles: true })
      );
      raf!.flushAll();
      return document.getElementById(CONSOLE_HOST_ID)!.shadowRoot!;
    }

    it('renders all 6 preset swatches with accent dot + gradient bar and Follow Background, and enforces disabled UX (aria-disabled without disabled, hover/focus tooltip, inline guide -> jump to Stage + highlight) on none & aurora-ripple in EN and zh-CN', () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
      try {
        for (const nonMediaSource of [
          { kind: 'none' } as const,
          { kind: 'aurora-ripple' } as const,
        ]) {
          for (const localeCase of [
            {
              uiLocale: 'en' as const,
              schemeAria: getConsoleMessages('en').colorThemes.schemeAria,
              followLabel: getConsoleMessages('en').colorThemes.followBackground,
              guideAction: getConsoleMessages('en').colorThemes.followBgGuideAction,
              stageTabLabel: getConsoleMessages('en').tabs.background,
            },
            {
              uiLocale: 'zh-CN' as const,
              schemeAria: getConsoleMessages('zh-CN').colorThemes.schemeAria,
              followLabel: getConsoleMessages('zh-CN').colorThemes.followBackground,
              guideAction: getConsoleMessages('zh-CN').colorThemes.followBgGuideAction,
              stageTabLabel: getConsoleMessages('zh-CN').tabs.background,
            },
          ]) {
            const cfg = makeDefaultConfig();
            cfg.theme.motion = 'off';
            cfg.wallpaper.source = nonMediaSource;
            const h = createHarness(cfg, {
              effectiveLocale: localeCase.uiLocale,
              uiLocale: localeCase.uiLocale,
              officialEnabled: false,
              mode: 'official-bridge',
              supportedLocales: DEFAULT_SUPPORTED_HOST_LOCALES,
            });
            harnesses.push(h);
            const ac = new AbortController();
            controllers.push(ac);

            consolePlugin.mount(h.ctx, ac.signal);
            raf!.flushAll();
            const shadow = openConsoleShadow();

            const group = shadow.querySelector<HTMLElement>(
              `[role="group"][aria-label="${localeCase.schemeAria}"]`
            )!;
            expect(group).not.toBeNull();
            const chips = Array.from(group.querySelectorAll<HTMLButtonElement>('button.ap-color-chip'));
            expect(chips).toHaveLength(8);

            // First 6 chips: preset swatches each with an accent dot AND a gradient bar
            for (let i = 0; i < 6; i += 1) {
              const chip = chips[i];
              const swatchParts = Array.from(chip.querySelectorAll<HTMLElement>('span'));
              const hasGradientBar = swatchParts.some((el) =>
                (el.getAttribute('style') ?? '').includes('linear-gradient(')
              );
              const hasAccentDot = swatchParts.some(
                (el) =>
                  el.className.includes('dot') ||
                  ((el.getAttribute('style') ?? '').includes('background') &&
                    !(el.getAttribute('style') ?? '').includes('linear-gradient('))
              );
              expect(hasGradientBar, `preset chip ${i} must render a gradient bar`).toBe(true);
              expect(hasAccentDot, `preset chip ${i} must render an accent dot`).toBe(true);
            }

            // 7th chip: Follow Host (always enabled, never disabled)
            const followHostBtn = chips[6];
            expect(followHostBtn.getAttribute('data-apogee-color-option')).toBe('follow-host');
            expect(followHostBtn.getAttribute('aria-disabled')).toBeNull();

            // 8th chip: Follow Background MUST have aria-disabled="true" and MUST NOT have native disabled attr
            const followBtn = chips[7];
            expect(followBtn.textContent).toContain(localeCase.followLabel);
            expect(followBtn.getAttribute('aria-disabled')).toBe('true');
            expect(followBtn.hasAttribute('disabled')).toBe(false);
            expect(followBtn.disabled).toBe(false);

            // Hover (mouseenter + timer) opens role="tooltip"; mouseleave closes it
            expect(shadow.querySelector('[role="tooltip"]')).toBeNull();
            followBtn.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
            vi.advanceTimersByTime(600);
            const hoverTip = shadow.querySelector<HTMLElement>('[role="tooltip"]');
            expect(hoverTip, 'mouseenter + delay must open role="tooltip"').not.toBeNull();
            expect(hoverTip!.textContent?.trim().length).toBeGreaterThan(10);

            followBtn.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }));
            vi.advanceTimersByTime(200);
            expect(shadow.querySelector('[role="tooltip"]')).toBeNull();

            // Focus opens role="tooltip"; blur closes it
            followBtn.dispatchEvent(new FocusEvent('focus'));
            const focusTip = shadow.querySelector<HTMLElement>('[role="tooltip"]');
            expect(focusTip, 'focus must open role="tooltip"').not.toBeNull();
            followBtn.dispatchEvent(new FocusEvent('blur'));
            expect(shadow.querySelector('[role="tooltip"]')).toBeNull();

            // Clicking disabled Follow Background MUST NOT patch config; opens inline guide with jump button
            h.patchConfig.mockClear();
            followBtn.click();
            expect(h.patchConfig).not.toHaveBeenCalled();

            const jumpBtn = Array.from(shadow.querySelectorAll<HTMLButtonElement>('button')).find(
              (b) => b.textContent?.trim() === localeCase.guideAction
            );
            expect(
              jumpBtn,
              `inline guide must expose one-click jump action "${localeCase.guideAction}"`
            ).not.toBeNull();

            // Clicking jump button switches to Stage tab AND highlights the Stage Source group
            jumpBtn!.click();
            raf!.flushAll();

            const stageTab = Array.from(shadow.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
              (t) => t.textContent?.trim() === localeCase.stageTabLabel
            )!;
            expect(stageTab.getAttribute('aria-selected')).toBe('true');

            const highlighted = shadow.querySelector(
              '[data-apogee-highlight="1"], .ap-stage-highlight, .is-highlighted, [data-highlighted="true"]'
            );
            expect(
              highlighted,
              'jumping to Stage tab must highlight the Stage Source group'
            ).not.toBeNull();

            ac.abort();
            raf!.flushAll();
          }
        }
      } finally {
        vi.useRealTimers();
      }
    });

    it('enables Follow Background on all 4 media-backed stages, patches colorScheme preserving preset, displays awaiting & monochrome hints, and toggles Pure White Light preserving masterIntensity', () => {
      const mediaSources: ApogeeConfig['wallpaper']['source'][] = [
        { kind: 'static-image', path: 'C:/bg.avif' },
        { kind: 'video-loop', path: 'C:/loop.mp4' },
        { kind: 'wallpaper-engine-baked', workshop_id: '111', baked_video_path: 'C:/baked.mp4' },
        { kind: 'wallpaper-engine-live', workshop_id: '222', scene_title: 'Alpine' },
      ];
      const msgEn = getConsoleMessages('en');

      for (const src of mediaSources) {
        const cfg = makeDefaultConfig();
        cfg.theme.motion = 'off';
        cfg.theme.colorScheme = { mode: 'preset', preset: 'amber' };
        cfg.softGlass = { masterIntensity: 2.35, pureWhiteLight: false };
        cfg.wallpaper.source = src;

        const h = createHarness(cfg);
        harnesses.push(h);
        const ac = new AbortController();
        controllers.push(ac);

        consolePlugin.mount(h.ctx, ac.signal);
        raf!.flushAll();
        const shadow = openConsoleShadow();

        const chips = Array.from(
          shadow.querySelectorAll<HTMLButtonElement>(
            `[role="group"][aria-label="${msgEn.colorThemes.schemeAria}"] button.ap-color-chip`
          )
        );
        const followBtn = chips[7];
        expect(followBtn.getAttribute('aria-disabled'), `media ${src.kind} must not be aria-disabled`).toBeNull();
        expect(followBtn.disabled).toBe(false);

        // Click Follow Background -> patches mode='follow-background' preserving preset='amber'
        h.patchConfig.mockClear();
        followBtn.click();
        expect(h.patchConfig).toHaveBeenCalledTimes(1);
        expect(h.patchConfig).toHaveBeenCalledWith({
          theme: {
            ...cfg.theme,
            colorScheme: { mode: 'follow-background', preset: 'amber' },
          },
        });

        // Confirm config active with adaptive === null -> shows awaiting hint with active preset interpolated
        const activeCfg: ApogeeConfig = {
          ...cfg,
          theme: { ...cfg.theme, colorScheme: { mode: 'follow-background', preset: 'amber' } },
        };
        h.setConfig(activeCfg);
        h.setAdaptivePalette(null);
        h.emitStateChange();
        const rail = shadow.querySelector<HTMLElement>('.ap-rail')!;
        const expectedAwaitingHint = msgEn.colorThemes.followBgAwaitingHint.replace(
          '{preset}',
          msgEn.colorThemes.amber
        );
        expect(rail.textContent).toContain(expectedAwaitingHint);
        expect(rail.textContent).not.toContain('{preset}');
        expect(rail.textContent).not.toContain(msgEn.colorThemes.followBgMonoHint);

        // Adaptive palette arrives with isMonochrome: true -> shows monochrome hint, hides awaiting hint
        h.setAdaptivePalette(makeAdaptiveSample(true));
        h.emitStateChange();
        expect(rail.textContent).toContain(msgEn.colorThemes.followBgMonoHint);
        expect(rail.textContent).not.toContain(expectedAwaitingHint);

        // Adaptive palette arrives with isMonochrome: false -> hides both hints
        h.setAdaptivePalette(makeAdaptiveSample(false));
        h.emitStateChange();
        expect(rail.textContent).not.toContain(msgEn.colorThemes.followBgMonoHint);
        expect(rail.textContent).not.toContain(expectedAwaitingHint);

        // Pure White Light switch preserves masterIntensity (2.35) on both ON and OFF toggles, and no legacy Light Gradient chips exist
        expect(rail.textContent).not.toContain('Light Gradient');
        const pureWhiteRow = Array.from(shadow.querySelectorAll<HTMLElement>('.ap-row')).find((r) =>
          r.textContent?.includes(msgEn.optics.pureWhiteLight)
        );
        expect(pureWhiteRow, 'Optics tab must render Pure White Light switch').not.toBeNull();
        const pureWhiteSwitch = pureWhiteRow!.querySelector<HTMLButtonElement>('[role="switch"]')!;
        expect(pureWhiteSwitch).not.toBeNull();
        expect(pureWhiteSwitch.getAttribute('aria-checked')).toBe('false');

        h.patchConfig.mockClear();
        pureWhiteSwitch.click();
        expect(h.patchConfig).toHaveBeenCalledWith({
          softGlass: { masterIntensity: 2.35, pureWhiteLight: true },
        });

        const pureWhiteOnCfg: ApogeeConfig = {
          ...activeCfg,
          softGlass: { masterIntensity: 2.35, pureWhiteLight: true },
        };
        h.setConfig(pureWhiteOnCfg);
        h.emitStateChange();
        expect(pureWhiteSwitch.getAttribute('aria-checked')).toBe('true');

        h.patchConfig.mockClear();
        pureWhiteSwitch.click();
        expect(h.patchConfig).toHaveBeenCalledWith({
          softGlass: { masterIntensity: 2.35, pureWhiteLight: false },
        });

        ac.abort();
        raf!.flushAll();
      }
    });

    it('Stage tab exposes exact 5 sources and Wallpaper Engine baked/live controls, workshop ID, optional baked video path, M2 notice, and macOS unsupported notice', () => {
      const msgEn = getConsoleMessages('en');

      // 1. Windows platform: macOS notice hidden; baked/live toggle & inputs work cleanly
      const restoreWin = setNavigatorPlatform(
        'Win32',
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
      );
      try {
        const cfg = makeDefaultConfig();
        cfg.theme.motion = 'off';
        const h = createHarness(cfg);
        harnesses.push(h);
        const ac = new AbortController();
        controllers.push(ac);

        consolePlugin.mount(h.ctx, ac.signal);
        raf!.flushAll();
        const shadow = openConsoleShadow();

        // Switch to Stage tab
        const stageTab = Array.from(shadow.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
          (t) => t.textContent?.trim() === msgEn.tabs.background
        )!;
        stageTab.click();

        // Verify exact 5 source buttons
        const expectedSources = [
          msgEn.stageSources.none,
          msgEn.stageSources.auroraRipple,
          msgEn.stageSources.staticImage,
          msgEn.stageSources.videoLoop,
          msgEn.stageSources.wallpaperEngine,
        ];
        const allButtons = Array.from(shadow.querySelectorAll<HTMLButtonElement>('button'));
        const sourceButtons = expectedSources.map((label) =>
          allButtons.find((b) => b.textContent?.trim() === label)
        );
        for (let i = 0; i < expectedSources.length; i += 1) {
          expect(sourceButtons[i], `Stage tab must expose source "${expectedSources[i]}"`).toBeDefined();
        }

        // Click Wallpaper Engine -> patches wallpaper-engine-baked
        h.patchConfig.mockClear();
        sourceButtons[4]!.click();
        expect(h.patchConfig).toHaveBeenCalledWith({
          wallpaper: {
            ...cfg.wallpaper,
            source: { kind: 'wallpaper-engine-baked', workshop_id: '', baked_video_path: '' },
          },
        });

        // Apply baked state in harness -> verify Baked Loop / Live Capture toggle, Workshop ID input, Baked Video Path input, M2 notice, NO macOS notice
        const weBakedCfg: ApogeeConfig = {
          ...cfg,
          wallpaper: {
            ...cfg.wallpaper,
            source: {
              kind: 'wallpaper-engine-baked',
              workshop_id: '2918341201',
              baked_video_path: 'D:/Cache/2918341201.mp4',
            },
          },
        };
        h.setConfig(weBakedCfg);
        h.emitStateChange();

        const rail = shadow.querySelector<HTMLElement>('.ap-rail')!;
        expect(rail.textContent).toContain(msgEn.wallpaperEngine.baked);
        expect(rail.textContent).toContain(msgEn.wallpaperEngine.live);
        expect(rail.textContent).toContain(msgEn.wallpaperEngine.m2Notice);
        expect(rail.textContent).not.toContain(msgEn.wallpaperEngine.macUnsupported);

        const inputs = Array.from(shadow.querySelectorAll<HTMLInputElement>('input.ap-input'));
        const workshopInput = inputs.find((inp) => inp.value === '2918341201');
        const bakedPathInput = inputs.find((inp) => inp.value === 'D:/Cache/2918341201.mp4');
        expect(workshopInput, 'Wallpaper Engine must render Workshop ID input').toBeDefined();
        expect(bakedPathInput, 'Baked mode must render Baked Video Path input').toBeDefined();

        // Toggle to Live Capture -> patches wallpaper-engine-live preserving workshop_id
        const liveBtn = Array.from(shadow.querySelectorAll<HTMLButtonElement>('button')).find(
          (b) => b.textContent?.trim() === msgEn.wallpaperEngine.live
        )!;
        h.patchConfig.mockClear();
        liveBtn.click();
        expect(h.patchConfig).toHaveBeenCalledWith({
          wallpaper: {
            ...weBakedCfg.wallpaper,
            source: {
              kind: 'wallpaper-engine-live',
              workshop_id: '2918341201',
              scene_title: '',
            },
            rememberedSources: {
              ...weBakedCfg.wallpaper.rememberedSources,
              weWorkshopId: '2918341201',
              weBakedVideoPath: 'D:/Cache/2918341201.mp4',
            },
          },
        });

        // Apply live state -> Baked Video Path input hidden, Workshop ID still present
        const weLiveCfg: ApogeeConfig = {
          ...weBakedCfg,
          wallpaper: {
            ...weBakedCfg.wallpaper,
            source: {
              kind: 'wallpaper-engine-live',
              workshop_id: '2918341201',
              scene_title: 'Alpine',
            },
          },
        };
        h.setConfig(weLiveCfg);
        h.emitStateChange();
        const liveInputs = Array.from(shadow.querySelectorAll<HTMLInputElement>('input.ap-input'));
        expect(liveInputs.some((inp) => inp.value === '2918341201')).toBe(true);
        expect(liveInputs.some((inp) => inp.value === 'D:/Cache/2918341201.mp4')).toBe(false);

        ac.abort();
        raf!.flushAll();
      } finally {
        restoreWin();
      }

      // 2. macOS platform -> displays macOS unsupported notice on Wallpaper Engine
      const restoreMac = setNavigatorPlatform(
        'MacIntel',
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/537.36'
      );
      try {
        const macCfg = makeDefaultConfig();
        macCfg.theme.motion = 'off';
        macCfg.wallpaper.source = {
          kind: 'wallpaper-engine-baked',
          workshop_id: '',
          baked_video_path: '',
        };
        const hMac = createHarness(macCfg);
        harnesses.push(hMac);
        const acMac = new AbortController();
        controllers.push(acMac);

        consolePlugin.mount(hMac.ctx, acMac.signal);
        raf!.flushAll();
        const shadow = openConsoleShadow();

        const stageTab = Array.from(shadow.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
          (t) => t.textContent?.trim() === msgEn.tabs.background
        )!;
        stageTab.click();

        const rail = shadow.querySelector<HTMLElement>('.ap-rail')!;
        expect(rail.textContent).toContain(msgEn.wallpaperEngine.macUnsupported);

        acMac.abort();
        raf!.flushAll();
      } finally {
        restoreMac();
      }
    });

    it('clears all pending hover-tooltip, inline-guide, and Stage highlight-pulse timers cleanly on abort with zero post-abort throws or DOM residue', () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
      try {
        const msgEn = getConsoleMessages('en');

        // Scenario A: Abort mid hover-delay timer (before tooltip even appears)
        {
          const cfg = makeDefaultConfig();
          cfg.theme.motion = 'off';
          cfg.wallpaper.source = { kind: 'aurora-ripple' };
          const h = createHarness(cfg);
          harnesses.push(h);
          const ac = new AbortController();
          controllers.push(ac);

          consolePlugin.mount(h.ctx, ac.signal);
          raf!.flushAll();
          const shadow = openConsoleShadow();

          const followBtn = shadow.querySelectorAll<HTMLButtonElement>(
            `[role="group"][aria-label="${msgEn.colorThemes.schemeAria}"] button.ap-color-chip`
          )[7];
          followBtn.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));

          // Abort immediately while tooltip delay timer is pending
          ac.abort();
          expect(() => {
            vi.advanceTimersByTime(5000);
            raf!.flushAll();
          }).not.toThrow();
          expect(document.getElementById(CONSOLE_HOST_ID)).toBeNull();
          expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
        }

        // Scenario B: Abort mid open tooltip + mid inline guide + mid Stage highlight-pulse timer
        {
          const cfg = makeDefaultConfig();
          cfg.theme.motion = 'off';
          cfg.wallpaper.source = { kind: 'none' };
          const h = createHarness(cfg);
          harnesses.push(h);
          const ac = new AbortController();
          controllers.push(ac);

          consolePlugin.mount(h.ctx, ac.signal);
          raf!.flushAll();
          const shadow = openConsoleShadow();

          const followBtn = shadow.querySelectorAll<HTMLButtonElement>(
            `[role="group"][aria-label="${msgEn.colorThemes.schemeAria}"] button.ap-color-chip`
          )[7];
          followBtn.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
          vi.advanceTimersByTime(600);
          expect(shadow.querySelector('[role="tooltip"]')).not.toBeNull();

          // Open inline guide & click jump action -> starts highlight pulse timer on Stage tab
          followBtn.click();
          const jumpBtn = Array.from(shadow.querySelectorAll<HTMLButtonElement>('button')).find(
            (b) => b.textContent?.trim() === msgEn.colorThemes.followBgGuideAction
          )!;
          expect(jumpBtn).not.toBeNull();
          jumpBtn.click();
          raf!.flushAll();

          // Abort mid highlight pulse!
          ac.abort();
          expect(() => {
            vi.advanceTimersByTime(5000);
            raf!.flushAll();
          }).not.toThrow();
          expect(document.getElementById(CONSOLE_HOST_ID)).toBeNull();
          expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
        }
      } finally {
        vi.useRealTimers();
      }
    });

    it('cancels hover tooltip when mouseleave occurs before delay expires, auto-dismisses inline guide when stage becomes media-backed, and applies Wallpaper Engine Workshop ID & normalized Baked Video Path', () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
      try {
        const msgEn = getConsoleMessages('en');
        const cfg = makeDefaultConfig();
        cfg.theme.motion = 'off';
        cfg.wallpaper.source = { kind: 'none' };
        const h = createHarness(cfg);
        harnesses.push(h);
        const ac = new AbortController();
        controllers.push(ac);

        consolePlugin.mount(h.ctx, ac.signal);
        raf!.flushAll();
        const shadow = openConsoleShadow();

        const getFollowBtn = () =>
          shadow.querySelectorAll<HTMLButtonElement>(
            `[role="group"][aria-label="${msgEn.colorThemes.schemeAria}"] button.ap-color-chip`
          )[7];

        // 1. mouseenter followed immediately by mouseleave BEFORE delay expires -> tooltip MUST NEVER open
        getFollowBtn().dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
        vi.advanceTimersByTime(50);
        getFollowBtn().dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }));
        vi.advanceTimersByTime(1000);
        expect(shadow.querySelector('[role="tooltip"]')).toBeNull();

        // 2. Click disabled Follow Background to open inline guide, then daemon upgrades stage -> static-image:
        //    inline guide MUST auto-dismiss and Follow Background becomes clickable!
        getFollowBtn().click();
        expect(
          Array.from(shadow.querySelectorAll<HTMLButtonElement>('button')).some(
            (b) => b.textContent?.trim() === msgEn.colorThemes.followBgGuideAction
          )
        ).toBe(true);

        const mediaCfg: ApogeeConfig = {
          ...cfg,
          wallpaper: {
            ...cfg.wallpaper,
            source: { kind: 'wallpaper-engine-baked', workshop_id: '', baked_video_path: '' },
          },
        };
        h.setConfig(mediaCfg);
        h.emitStateChange();

        expect(getFollowBtn().getAttribute('aria-disabled')).toBeNull();
        expect(
          Array.from(shadow.querySelectorAll<HTMLButtonElement>('button')).some(
            (b) => b.textContent?.trim() === msgEn.colorThemes.followBgGuideAction
          ),
          'inline guide must dismiss once stage becomes media-backed'
        ).toBe(false);

        // 3. Switch to Stage tab, enter Workshop ID + quoted Baked Video Path, verify draft survives ticks and Apply patches normalized values
        const stageTab = Array.from(shadow.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
          (t) => t.textContent?.trim() === msgEn.tabs.background
        )!;
        stageTab.click();

        const inputs = Array.from(shadow.querySelectorAll<HTMLInputElement>('input.ap-input'));
        expect(inputs.length).toBeGreaterThanOrEqual(2);
        const workshopInput = inputs[0];
        const bakedPathInput = inputs[1];

        workshopInput.focus();
        workshopInput.value = ' 3098765432 ';
        workshopInput.dispatchEvent(new Event('input', { bubbles: true }));
        bakedPathInput.focus();
        bakedPathInput.value = '"D:\\WE\\3098765432.mp4"';
        bakedPathInput.dispatchEvent(new Event('input', { bubbles: true }));

        // Unrelated state ticks MUST NOT wipe draft
        h.emitStateChange();
        expect(workshopInput.value).toBe(' 3098765432 ');
        expect(bakedPathInput.value).toBe('"D:\\WE\\3098765432.mp4"');

        const applyBtns = Array.from(
          shadow.querySelectorAll<HTMLButtonElement>('button.ap-apply-btn')
        );
        expect(applyBtns.length).toBeGreaterThanOrEqual(1);
        h.patchConfig.mockClear();
        applyBtns[0].click();

        if (applyBtns.length === 1) {
          expect(h.patchConfig).toHaveBeenCalledWith({
            wallpaper: {
              ...mediaCfg.wallpaper,
              source: {
                kind: 'wallpaper-engine-baked',
                workshop_id: '3098765432',
                baked_video_path: 'D:\\WE\\3098765432.mp4',
              },
            },
          });
        } else {
          // Separate Apply buttons for Workshop ID and Baked Video Path:
          // Apply #1 commits Workshop ID while keeping Baked Video Path draft intact,
          // then Apply #2 commits normalized Baked Video Path!
          expect(h.patchConfig).toHaveBeenLastCalledWith({
            wallpaper: {
              ...mediaCfg.wallpaper,
              source: {
                kind: 'wallpaper-engine-baked',
                workshop_id: '3098765432',
                baked_video_path: '',
              },
              rememberedSources: {
                ...mediaCfg.wallpaper.rememberedSources,
                weWorkshopId: '3098765432',
              },
            },
          });
          // Simulate daemon confirming Workshop ID update
          const afterWorkshopCfg: ApogeeConfig = {
            ...mediaCfg,
            wallpaper: {
              ...mediaCfg.wallpaper,
              source: {
                kind: 'wallpaper-engine-baked',
                workshop_id: '3098765432',
                baked_video_path: '',
              },
              rememberedSources: {
                ...mediaCfg.wallpaper.rememberedSources,
                weWorkshopId: '3098765432',
              },
            },
          };
          h.setConfig(afterWorkshopCfg);
          h.emitStateChange();
          expect(bakedPathInput.value).toBe('"D:\\WE\\3098765432.mp4"');

          h.patchConfig.mockClear();
          applyBtns[1].click();
          expect(h.patchConfig).toHaveBeenLastCalledWith({
            wallpaper: {
              ...afterWorkshopCfg.wallpaper,
              source: {
                kind: 'wallpaper-engine-baked',
                workshop_id: '3098765432',
                baked_video_path: 'D:\\WE\\3098765432.mp4',
              },
              rememberedSources: {
                ...afterWorkshopCfg.wallpaper.rememberedSources,
                weWorkshopId: '3098765432',
                weBakedVideoPath: 'D:\\WE\\3098765432.mp4',
              },
            },
          });
        }

        ac.abort();
        raf!.flushAll();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('Console Shadow DOM Light/Dark color-scheme parity & live host reactivity', () => {
    let origMatchMedia: typeof window.matchMedia | null = null;

    function stubPrefersLight(isLight: boolean): void {
      window.matchMedia = vi.fn((query: string) => ({
        matches: query.includes('prefers-color-scheme: light') ? isLight : false,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(() => true),
      })) as unknown as typeof window.matchMedia;
    }

    function resetHostThemeState(): void {
      document.documentElement.className = '';
      document.documentElement.removeAttribute('style');
      delete document.documentElement.dataset.theme;
      document.body.className = '';
      document.body.removeAttribute('style');
      delete document.body.dataset.theme;
    }

    function extractRuleBlocks(css: string): Array<{ selector: string; body: string }> {
      const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
      const blocks: Array<{ selector: string; body: string }> = [];
      let i = 0;
      const scan = (end: number): void => {
        while (i < end) {
          while (i < end && /[\s;]/.test(stripped[i])) i += 1;
          if (i >= end) break;
          const start = i;
          while (i < end && stripped[i] !== '{' && stripped[i] !== '}') i += 1;
          if (i >= end || stripped[i] === '}') break;
          const header = stripped.slice(start, i).trim();
          i += 1;
          const bodyStart = i;
          let depth = 1;
          while (i < end && depth > 0) {
            if (stripped[i] === '{') depth += 1;
            else if (stripped[i] === '}') depth -= 1;
            i += 1;
          }
          const bodyEnd = i - 1;
          const body = stripped.slice(bodyStart, bodyEnd);
          if (header.startsWith('@media') || header.startsWith('@supports')) {
            const savedEnd = i;
            i = bodyStart;
            scan(bodyEnd);
            i = savedEnd;
          } else if (!header.startsWith('@')) {
            blocks.push({ selector: header, body });
          }
        }
      };
      scan(stripped.length);
      return blocks;
    }

    beforeEach(() => {
      origMatchMedia = window.matchMedia;
      resetHostThemeState();
      stubPrefersLight(false);
    });

    afterEach(() => {
      resetHostThemeState();
      if (origMatchMedia) {
        window.matchMedia = origMatchMedia;
        origMatchMedia = null;
      }
    });

    it('tokens.css sets color-scheme: dark on :host and color-scheme: light on :host([data-scheme="light"]) (raw, LightningCSS-minified, and built console.js)', () => {
      const tokensPath = path.resolve(import.meta.dirname, '../../../../ui-kit/src/tokens.css');
      const rawTokensCss = fs.readFileSync(tokensPath, 'utf8');
      const minifiedTokensCss = new TextDecoder().decode(
        lightningTransform({
          filename: 'tokens.css',
          code: Buffer.from(rawTokensCss, 'utf8'),
          minify: true,
        }).code
      );

      const assertColorSchemeParity = (label: string, css: string) => {
        const rules = extractRuleBlocks(css);

        const darkHostRule = rules.find(
          (r) =>
            r.selector
              .split(',')
              .some((sel) => sel.trim() === ':host') &&
            /(?:^|;)\s*color-scheme\s*:\s*dark\b/i.test(r.body)
        );
        expect(darkHostRule, `${label} must set color-scheme: dark on :host`).toBeDefined();

        const lightHostRule = rules.find(
          (r) =>
            r.selector
              .split(',')
              .some((sel) => /^:host\(\[data-scheme\s*=\s*['"]?light['"]?\]\)$/i.test(sel.trim())) &&
            /(?:^|;)\s*color-scheme\s*:\s*light\b/i.test(r.body)
        );
        expect(
          lightHostRule,
          `${label} must set color-scheme: light on :host([data-scheme='light'])`
        ).toBeDefined();
      };

      assertColorSchemeParity('raw tokens.css', rawTokensCss);
      assertColorSchemeParity('minified tokens.css', minifiedTokensCss);

      const builtPath = path.resolve(
        import.meta.dirname,
        '../../../../../crates/apogee-daemon/embedded-dist/plugins/console.js'
      );
      if (fs.existsSync(builtPath)) {
        const builtJs = fs.readFileSync(builtPath, 'utf8');
        expect(
          builtJs,
          'built console.js must retain :host { color-scheme: dark }'
        ).toMatch(/:host\{[^}]*color-scheme:dark\b/i);
        expect(
          builtJs,
          'built console.js must retain :host([data-scheme="light"]) { color-scheme: light }'
        ).toMatch(/:host\(\[data-scheme=(?:\\?['"])?light(?:\\?['"])?\]\)\{[^}]*color-scheme:light\b/i);
      }
    });

    it('reacts live to document.body.style (--background light <-> dark) and document.body.dataset.theme without mutation loops and tears down cleanly', async () => {
      // Stale html[data-theme="dark"] initially
      document.documentElement.dataset.theme = 'dark';

      const cfg = makeDefaultConfig();
      cfg.theme.motion = 'off';
      const h = createHarness(cfg);
      harnesses.push(h);
      const ac = new AbortController();
      controllers.push(ac);

      consolePlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      const consoleHost = document.getElementById(CONSOLE_HOST_ID)!;
      expect(consoleHost).not.toBeNull();
      expect(consoleHost.getAttribute('data-scheme')).toBe('dark');

      const setAttrSpy = vi.spyOn(consoleHost, 'setAttribute');
      const schemeAttrCalls = () =>
        setAttrSpy.mock.calls.filter(([name]) => name === 'data-scheme');

      // Ensure settled after mount with 0 runaway mutations
      for (let i = 0; i < 6; i += 1) {
        await Promise.resolve();
        raf!.flushAll();
      }
      expect(setAttrSpy.mock.calls.length).toBe(0);

      // 1. Live switch to Light via document.body.style --background: #FFFFFF (even over stale html[data-theme="dark"])
      document.body.style.setProperty('--background', '#FFFFFF');
      await Promise.resolve();
      await Promise.resolve();
      raf!.flushAll();

      expect(consoleHost.getAttribute('data-scheme')).toBe('light');
      const writesAfterLightBodyStyle = setAttrSpy.mock.calls.length;
      expect(schemeAttrCalls().length).toBeGreaterThan(0);
      expect(schemeAttrCalls().length).toBeLessThanOrEqual(4);
      expect(writesAfterLightBodyStyle).toBeLessThan(60);
      for (let i = 0; i < 10; i += 1) {
        await Promise.resolve();
        raf!.flushAll();
      }
      expect(
        setAttrSpy.mock.calls.length,
        'body.style --background light flip must settle with 0 runaway loops'
      ).toBe(writesAfterLightBodyStyle);

      // Open the Console rail and flip live via document.body.style --background: #12141a -> dark
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'a', altKey: true, shiftKey: true, bubbles: true })
      );
      raf!.flushAll();
      expect(consoleHost.shadowRoot!.querySelector('.ap-rail')).not.toBeNull();

      setAttrSpy.mockClear();
      document.body.style.setProperty('--background', '#12141a');
      await Promise.resolve();
      await Promise.resolve();
      raf!.flushAll();

      expect(consoleHost.getAttribute('data-scheme')).toBe('dark');
      expect(consoleHost.shadowRoot!.querySelector('.ap-rail')).not.toBeNull();
      const writesAfterDarkBodyStyle = setAttrSpy.mock.calls.length;
      expect(schemeAttrCalls().length).toBeGreaterThan(0);
      expect(schemeAttrCalls().length).toBeLessThanOrEqual(4);
      expect(writesAfterDarkBodyStyle).toBeLessThan(60);
      for (let i = 0; i < 10; i += 1) {
        await Promise.resolve();
        raf!.flushAll();
      }
      expect(
        setAttrSpy.mock.calls.length,
        'body.style --background dark flip must settle with 0 runaway loops'
      ).toBe(writesAfterDarkBodyStyle);

      // 2. Clear body.style & stale html.dataset.theme -> live switch via document.body.dataset.theme light <-> dark
      setAttrSpy.mockClear();
      document.body.style.removeProperty('--background');
      delete document.documentElement.dataset.theme;
      document.body.dataset.theme = 'light';
      await Promise.resolve();
      await Promise.resolve();
      raf!.flushAll();

      expect(consoleHost.getAttribute('data-scheme')).toBe('light');
      const writesAfterBodyDatasetLight = setAttrSpy.mock.calls.length;
      expect(schemeAttrCalls().length).toBeGreaterThan(0);
      expect(schemeAttrCalls().length).toBeLessThanOrEqual(4);
      expect(writesAfterBodyDatasetLight).toBeLessThan(60);
      for (let i = 0; i < 10; i += 1) {
        await Promise.resolve();
        raf!.flushAll();
      }
      expect(setAttrSpy.mock.calls.length).toBe(writesAfterBodyDatasetLight);

      setAttrSpy.mockClear();
      document.body.dataset.theme = 'dark';
      await Promise.resolve();
      await Promise.resolve();
      raf!.flushAll();

      expect(consoleHost.getAttribute('data-scheme')).toBe('dark');
      const writesAfterBodyDatasetDark = setAttrSpy.mock.calls.length;
      expect(schemeAttrCalls().length).toBeGreaterThan(0);
      expect(schemeAttrCalls().length).toBeLessThanOrEqual(4);
      expect(writesAfterBodyDatasetDark).toBeLessThan(60);
      for (let i = 0; i < 10; i += 1) {
        await Promise.resolve();
        raf!.flushAll();
      }
      expect(setAttrSpy.mock.calls.length).toBe(writesAfterBodyDatasetDark);

      // 3. Abort -> zero residue, preserves host body.dataset.theme, and ignores post-abort flips
      ac.abort();
      raf!.flushAll();

      expect(document.getElementById(CONSOLE_HOST_ID)).toBeNull();
      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
      expect(document.body.dataset.theme).toBe('dark');

      document.body.dataset.theme = 'light';
      document.body.style.setProperty('--background', '#FFFFFF');
      await Promise.resolve();
      await Promise.resolve();
      raf!.flushAll();
      expect(document.getElementById(CONSOLE_HOST_ID)).toBeNull();
    });
  });

  describe('Issue #1: Persisted Stage Sources (RememberedStageSources) Adversarial Tests', () => {
    function simulateDaemonSanitizeRemembered(
      wp: ApogeeConfig['wallpaper']
    ): RememberedStageSources {
      const sanitizeField = (raw: string | undefined): string => {
        const trimmed = (raw ?? '').trim();
        if (!trimmed || new TextEncoder().encode(trimmed).length > 4096) return '';
        for (let i = 0; i < trimmed.length; i += 1) {
          const code = trimmed.charCodeAt(i);
          if (code < 0x20 || code === 0x7f) return '';
        }
        return trimmed;
      };
      const rem: RememberedStageSources = {
        staticImagePath: sanitizeField(wp.rememberedSources?.staticImagePath),
        videoLoopPath: sanitizeField(wp.rememberedSources?.videoLoopPath),
        weWorkshopId: sanitizeField(wp.rememberedSources?.weWorkshopId),
        weBakedVideoPath: sanitizeField(wp.rememberedSources?.weBakedVideoPath),
        weSceneTitle: sanitizeField(wp.rememberedSources?.weSceneTitle),
      };
      const src = wp.source;
      if (src.kind === 'static-image') {
        const p = sanitizeField(src.path);
        if (p) rem.staticImagePath = p;
      } else if (src.kind === 'video-loop') {
        const p = sanitizeField(src.path);
        if (p) rem.videoLoopPath = p;
      } else if (src.kind === 'wallpaper-engine-baked') {
        const wid = sanitizeField(src.workshop_id);
        if (wid) rem.weWorkshopId = wid;
        const baked = sanitizeField(src.baked_video_path);
        if (baked) rem.weBakedVideoPath = baked;
      } else if (src.kind === 'wallpaper-engine-live') {
        const wid = sanitizeField(src.workshop_id);
        if (wid) rem.weWorkshopId = wid;
        const title = sanitizeField(src.scene_title);
        if (title) rem.weSceneTitle = title;
      }
      return rem;
    }

    function mountDaemonWiredConsole(initialConfig: ApogeeConfig) {
      const h = createHarness(initialConfig);
      // Force deterministic Windows capabilities so Wallpaper Engine inputs render on all OSes
      h.ctx.getCapabilities = () => ({
        platform: 'windows',
        wallpaperWorkerAvailable: true,
        weWorkshopSupported: false,
        weLiveCaptureSupported: false,
        pureRustDiff: true,
        subpanelAttachSupported: true,
      });

      const appliedPatches: ApogeeConfigPatch[] = [];
      h.patchConfig.mockImplementation((patch: ApogeeConfigPatch) => {
        appliedPatches.push(patch);
        const prev = h.ctx.getConfig();
        const nextWp = patch.wallpaper
          ? {
              ...patch.wallpaper,
              rememberedSources: simulateDaemonSanitizeRemembered(patch.wallpaper),
            }
          : prev.wallpaper;
        const next: ApogeeConfig = {
          ...prev,
          ...(patch.theme ? { theme: patch.theme } : {}),
          ...(patch.softGlass ? { softGlass: patch.softGlass } : {}),
          ...(patch.typography ? { typography: patch.typography } : {}),
          wallpaper: nextWp,
          ...(patch.mascot ? { mascot: patch.mascot } : {}),
          ...(patch.i18n ? { i18n: patch.i18n } : {}),
          ...(patch.telemetry ? { telemetry: patch.telemetry } : {}),
          ...(patch.workbench ? { workbench: patch.workbench } : {}),
        };
        h.setConfig(next);
        h.emitStateChange();
      });

      harnesses.push(h);
      const ac = new AbortController();
      controllers.push(ac);
      consolePlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      // Open Console & navigate to Stage tab
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'a', altKey: true, shiftKey: true, bubbles: true })
      );
      raf!.flushAll();

      const shadow = document.getElementById(CONSOLE_HOST_ID)!.shadowRoot!;
      const stageTab = Array.from(shadow.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
        (t) => t.textContent?.trim() === 'Stage'
      )!;
      expect(stageTab).toBeDefined();
      stageTab.click();
      raf!.flushAll();

      const clickStageChip = (
        kind: 'none' | 'aurora-ripple' | 'static-image' | 'video-loop' | 'wallpaper-engine'
      ) => {
        const chip = shadow.querySelector<HTMLButtonElement>(
          `button[data-apogee-stage-option="${kind}"]`
        );
        expect(chip, `stage chip ${kind} must exist`).not.toBeNull();
        chip!.click();
        raf!.flushAll();
      };

      const clickWeMode = (label: 'Baked Loop' | 'Live Capture') => {
        const btn = Array.from(
          shadow.querySelectorAll<HTMLButtonElement>('.ap-we-panel button')
        ).find((b) => b.textContent?.trim() === label);
        expect(btn, `WE mode button ${label} must exist`).toBeDefined();
        btn!.click();
        raf!.flushAll();
      };

      const getMediaInput = () =>
        shadow.querySelector<HTMLInputElement>('input[aria-label="Local media path"]');
      const getWorkshopInput = () =>
        shadow.querySelector<HTMLInputElement>('input[aria-label="Workshop ID"]');
      const getBakedPathInput = () =>
        shadow.querySelector<HTMLInputElement>(
          'input[aria-label="Pre-Baked Video Path (Optional)"]'
        );
      const applyInputViaButton = (input: HTMLInputElement, value: string) => {
        input.focus();
        input.value = value;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.blur();
        const btn = input.parentElement!.querySelector<HTMLButtonElement>('button.ap-apply-btn')!;
        expect(btn).not.toBeNull();
        btn.click();
        raf!.flushAll();
      };
      const applyInputViaEnter = (input: HTMLInputElement, value: string) => {
        input.focus();
        input.value = value;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true })
        );
        input.blur();
        raf!.flushAll();
      };

      return {
        h,
        shadow,
        appliedPatches,
        lastPatch: () => appliedPatches[appliedPatches.length - 1],
        clickStageChip,
        clickWeMode,
        getMediaInput,
        getWorkshopInput,
        getBakedPathInput,
        applyInputViaButton,
        applyInputViaEnter,
      };
    }

    it('restores static-image path across static-image -> aurora-ripple -> none -> static-image into both patched source.path and input draft', () => {
      const initial = makeDefaultConfig();
      initial.wallpaper.source = {
        kind: 'static-image',
        path: 'C:\\wall\\snow.jpg',
      };
      // Deliberately start with empty rememberedSources to verify snapshot on first switch
      initial.wallpaper.rememberedSources = {
        staticImagePath: '',
        videoLoopPath: '',
        weWorkshopId: '',
        weBakedVideoPath: '',
        weSceneTitle: '',
      };

      const ui = mountDaemonWiredConsole(initial);
      expect(ui.getMediaInput()!.value).toBe('C:\\wall\\snow.jpg');

      // static-image -> aurora-ripple
      ui.clickStageChip('aurora-ripple');
      expect(ui.lastPatch().wallpaper?.source).toEqual({ kind: 'aurora-ripple' });
      expect(ui.lastPatch().wallpaper?.rememberedSources.staticImagePath).toBe(
        'C:\\wall\\snow.jpg'
      );
      expect(ui.getMediaInput()).toBeNull();

      // aurora-ripple -> none
      ui.clickStageChip('none');
      expect(ui.lastPatch().wallpaper?.source).toEqual({ kind: 'none' });
      expect(ui.lastPatch().wallpaper?.rememberedSources.staticImagePath).toBe(
        'C:\\wall\\snow.jpg'
      );

      // none -> static-image restores C:\wall\snow.jpg into BOTH patched source.path and input draft
      ui.clickStageChip('static-image');
      expect(ui.lastPatch().wallpaper?.source).toEqual({
        kind: 'static-image',
        path: 'C:\\wall\\snow.jpg',
      });
      expect(ui.getMediaInput()!.value).toBe('C:\\wall\\snow.jpg');

      // Updating path via Console Apply and repeating the full roundtrip restores the new path
      ui.applyInputViaButton(ui.getMediaInput()!, '"C:\\wall\\winter.avif"');
      expect(ui.lastPatch().wallpaper?.source).toEqual({
        kind: 'static-image',
        path: 'C:\\wall\\winter.avif',
      });
      expect(ui.lastPatch().wallpaper?.rememberedSources.staticImagePath).toBe(
        'C:\\wall\\winter.avif'
      );

      ui.clickStageChip('aurora-ripple');
      ui.clickStageChip('none');
      ui.clickStageChip('static-image');
      expect(ui.lastPatch().wallpaper?.source).toEqual({
        kind: 'static-image',
        path: 'C:\\wall\\winter.avif',
      });
      expect(ui.getMediaInput()!.value).toBe('C:\\wall\\winter.avif');
    });

    it('never cross-clobbers paths when switching static-image <-> video-loop or inferring media kind on Apply', () => {
      const initial = makeDefaultConfig();
      initial.wallpaper.source = {
        kind: 'static-image',
        path: 'C:\\wall\\snow.jpg',
      };
      initial.wallpaper.rememberedSources = {
        staticImagePath: 'C:\\wall\\snow.jpg',
        videoLoopPath: '',
        weWorkshopId: '',
        weBakedVideoPath: '',
        weSceneTitle: '',
      };

      const ui = mountDaemonWiredConsole(initial);
      expect(ui.getMediaInput()!.value).toBe('C:\\wall\\snow.jpg');

      // Switching static-image -> video-loop when videoLoopPath is empty MUST NOT leak snow.jpg
      ui.clickStageChip('video-loop');
      expect(ui.lastPatch().wallpaper?.source).toEqual({
        kind: 'video-loop',
        path: '',
      });
      expect(ui.lastPatch().wallpaper?.rememberedSources.staticImagePath).toBe(
        'C:\\wall\\snow.jpg'
      );
      expect(ui.lastPatch().wallpaper?.rememberedSources.videoLoopPath).toBe('');
      expect(ui.getMediaInput()!.value).toBe('');

      // Apply C:\wall\loop.mp4 in video-loop
      ui.applyInputViaButton(ui.getMediaInput()!, 'C:\\wall\\loop.mp4');
      expect(ui.lastPatch().wallpaper?.source).toEqual({
        kind: 'video-loop',
        path: 'C:\\wall\\loop.mp4',
      });
      expect(ui.lastPatch().wallpaper?.rememberedSources).toMatchObject({
        staticImagePath: 'C:\\wall\\snow.jpg',
        videoLoopPath: 'C:\\wall\\loop.mp4',
      });

      // Switch video-loop -> static-image -> restores strictly snow.jpg
      ui.clickStageChip('static-image');
      expect(ui.lastPatch().wallpaper?.source).toEqual({
        kind: 'static-image',
        path: 'C:\\wall\\snow.jpg',
      });
      expect(ui.getMediaInput()!.value).toBe('C:\\wall\\snow.jpg');

      // Switch static-image -> video-loop -> restores strictly loop.mp4
      ui.clickStageChip('video-loop');
      expect(ui.lastPatch().wallpaper?.source).toEqual({
        kind: 'video-loop',
        path: 'C:\\wall\\loop.mp4',
      });
      expect(ui.getMediaInput()!.value).toBe('C:\\wall\\loop.mp4');

      // Back to static-image, paste a .webm path -> auto-infers video-loop WITHOUT clobbering staticImagePath
      ui.clickStageChip('static-image');
      ui.applyInputViaEnter(ui.getMediaInput()!, 'C:\\wall\\next.webm');
      expect(ui.lastPatch().wallpaper?.source).toEqual({
        kind: 'video-loop',
        path: 'C:\\wall\\next.webm',
      });
      expect(ui.lastPatch().wallpaper?.rememberedSources.staticImagePath).toBe(
        'C:\\wall\\snow.jpg'
      );
      expect(ui.lastPatch().wallpaper?.rememberedSources.videoLoopPath).toBe(
        'C:\\wall\\next.webm'
      );

      // Verify switching back to static-image still restores snow.jpg, and video-loop restores next.webm
      ui.clickStageChip('static-image');
      expect(ui.lastPatch().wallpaper?.source).toEqual({
        kind: 'static-image',
        path: 'C:\\wall\\snow.jpg',
      });
      expect(ui.getMediaInput()!.value).toBe('C:\\wall\\snow.jpg');

      ui.clickStageChip('video-loop');
      expect(ui.lastPatch().wallpaper?.source).toEqual({
        kind: 'video-loop',
        path: 'C:\\wall\\next.webm',
      });
      expect(ui.getMediaInput()!.value).toBe('C:\\wall\\next.webm');

      // Reverse cold-start: video-loop with empty staticImagePath MUST NOT leak loop.mp4 into static-image
      ui.h.setConfig({
        ...ui.h.ctx.getConfig(),
        wallpaper: {
          ...ui.h.ctx.getConfig().wallpaper,
          source: { kind: 'video-loop', path: 'C:\\wall\\only-video.mp4' },
          rememberedSources: {
            staticImagePath: '',
            videoLoopPath: 'C:\\wall\\only-video.mp4',
            weWorkshopId: '',
            weBakedVideoPath: '',
            weSceneTitle: '',
          },
        },
      });
      ui.h.emitStateChange();
      ui.clickStageChip('static-image');
      expect(ui.lastPatch().wallpaper?.source).toEqual({
        kind: 'static-image',
        path: '',
      });
      expect(ui.getMediaInput()!.value).toBe('');
      expect(ui.lastPatch().wallpaper?.rememberedSources.videoLoopPath).toBe(
        'C:\\wall\\only-video.mp4'
      );
    });

    it('restores wallpaper-engine-baked workshop_id and baked_video_path across aurora-ripple and none', () => {
      const initial = makeDefaultConfig();
      initial.wallpaper.source = {
        kind: 'wallpaper-engine-baked',
        workshop_id: '12345',
        baked_video_path: 'C:\\baked.mp4',
      };
      // Start with empty rememberedSources to verify snapshot before switch
      initial.wallpaper.rememberedSources = {
        staticImagePath: '',
        videoLoopPath: '',
        weWorkshopId: '',
        weBakedVideoPath: '',
        weSceneTitle: '',
      };

      const ui = mountDaemonWiredConsole(initial);
      expect(ui.getWorkshopInput()!.value).toBe('12345');
      expect(ui.getBakedPathInput()!.value).toBe('C:\\baked.mp4');

      // wallpaper-engine-baked -> aurora-ripple -> wallpaper-engine
      ui.clickStageChip('aurora-ripple');
      expect(ui.lastPatch().wallpaper?.source).toEqual({ kind: 'aurora-ripple' });
      expect(ui.lastPatch().wallpaper?.rememberedSources).toMatchObject({
        weWorkshopId: '12345',
        weBakedVideoPath: 'C:\\baked.mp4',
      });

      ui.clickStageChip('wallpaper-engine');
      expect(ui.lastPatch().wallpaper?.source).toEqual({
        kind: 'wallpaper-engine-baked',
        workshop_id: '12345',
        baked_video_path: 'C:\\baked.mp4',
      });
      expect(ui.getWorkshopInput()!.value).toBe('12345');
      expect(ui.getBakedPathInput()!.value).toBe('C:\\baked.mp4');

      // Cross-check through static-image & none too: baked path never leaks into static-image
      ui.clickStageChip('static-image');
      expect(ui.lastPatch().wallpaper?.source).toEqual({ kind: 'static-image', path: '' });
      ui.clickStageChip('none');
      ui.clickStageChip('wallpaper-engine');
      expect(ui.lastPatch().wallpaper?.source).toEqual({
        kind: 'wallpaper-engine-baked',
        workshop_id: '12345',
        baked_video_path: 'C:\\baked.mp4',
      });
      expect(ui.getWorkshopInput()!.value).toBe('12345');
      expect(ui.getBakedPathInput()!.value).toBe('C:\\baked.mp4');
    });

    it('preserves workshop_id and restores each sub-mode baked_video_path / scene_title across wallpaper-engine-baked <-> wallpaper-engine-live', () => {
      const initial = makeDefaultConfig();
      initial.wallpaper.source = {
        kind: 'wallpaper-engine-baked',
        workshop_id: '12345',
        baked_video_path: 'C:\\baked.mp4',
      };
      initial.wallpaper.rememberedSources = {
        staticImagePath: 'C:\\wall\\snow.jpg',
        videoLoopPath: 'C:\\wall\\loop.mp4',
        weWorkshopId: '12345',
        weBakedVideoPath: 'C:\\baked.mp4',
        weSceneTitle: 'Cyber City',
      };

      const ui = mountDaemonWiredConsole(initial);
      expect(ui.getWorkshopInput()!.value).toBe('12345');
      expect(ui.getBakedPathInput()!.value).toBe('C:\\baked.mp4');

      // Toggle Baked Loop -> Live Capture: preserves workshop_id, restores scene_title, preserves baked_video_path
      ui.clickWeMode('Live Capture');
      expect(ui.lastPatch().wallpaper?.source).toEqual({
        kind: 'wallpaper-engine-live',
        workshop_id: '12345',
        scene_title: 'Cyber City',
      });
      expect(ui.lastPatch().wallpaper?.rememberedSources).toMatchObject({
        weWorkshopId: '12345',
        weBakedVideoPath: 'C:\\baked.mp4',
        weSceneTitle: 'Cyber City',
      });
      expect(ui.getWorkshopInput()!.value).toBe('12345');
      expect(ui.getBakedPathInput()).toBeNull();

      // Switch away to aurora-ripple and back to wallpaper-engine -> remembers Live mode + workshop_id + scene_title
      ui.clickStageChip('aurora-ripple');
      ui.clickStageChip('wallpaper-engine');
      expect(ui.lastPatch().wallpaper?.source).toEqual({
        kind: 'wallpaper-engine-live',
        workshop_id: '12345',
        scene_title: 'Cyber City',
      });
      expect(ui.getWorkshopInput()!.value).toBe('12345');

      // Update workshop_id while in Live Capture, then toggle back to Baked Loop
      ui.applyInputViaButton(ui.getWorkshopInput()!, ' 987654 ');
      expect(ui.lastPatch().wallpaper?.source).toEqual({
        kind: 'wallpaper-engine-live',
        workshop_id: '987654',
        scene_title: 'Cyber City',
      });
      expect(ui.lastPatch().wallpaper?.rememberedSources.weWorkshopId).toBe('987654');

      ui.clickWeMode('Baked Loop');
      expect(ui.lastPatch().wallpaper?.source).toEqual({
        kind: 'wallpaper-engine-baked',
        workshop_id: '987654',
        baked_video_path: 'C:\\baked.mp4',
      });
      expect(ui.getWorkshopInput()!.value).toBe('987654');
      expect(ui.getBakedPathInput()!.value).toBe('C:\\baked.mp4');

      // Toggle back to Live Capture -> preserves updated workshop_id and restores Cyber City
      ui.clickWeMode('Live Capture');
      expect(ui.lastPatch().wallpaper?.source).toEqual({
        kind: 'wallpaper-engine-live',
        workshop_id: '987654',
        scene_title: 'Cyber City',
      });
      expect(ui.getWorkshopInput()!.value).toBe('987654');
    });

    it('explicitly applying empty path or empty workshop_id clears both active source and rememberedSources slot without resurrecting on switch away and back', () => {
      const initial = makeDefaultConfig();
      initial.wallpaper.source = {
        kind: 'static-image',
        path: 'C:\\wall\\snow.jpg',
      };
      initial.wallpaper.rememberedSources = {
        staticImagePath: 'C:\\wall\\snow.jpg',
        videoLoopPath: 'C:\\wall\\loop.mp4',
        weWorkshopId: '12345',
        weBakedVideoPath: 'C:\\baked.mp4',
        weSceneTitle: 'Cyber City',
      };

      const ui = mountDaemonWiredConsole(initial);

      // 1. Clear static-image path to "" -> clears both source.path & rememberedSources.staticImagePath
      ui.applyInputViaButton(ui.getMediaInput()!, '');
      expect(ui.lastPatch().wallpaper?.source).toEqual({ kind: 'static-image', path: '' });
      expect(ui.lastPatch().wallpaper?.rememberedSources).toEqual({
        staticImagePath: '',
        videoLoopPath: 'C:\\wall\\loop.mp4',
        weWorkshopId: '12345',
        weBakedVideoPath: 'C:\\baked.mp4',
        weSceneTitle: 'Cyber City',
      });

      // Switch away & back -> MUST NOT resurrect C:\wall\snow.jpg
      ui.clickStageChip('aurora-ripple');
      ui.clickStageChip('static-image');
      expect(ui.lastPatch().wallpaper?.source).toEqual({ kind: 'static-image', path: '' });
      expect(ui.getMediaInput()!.value).toBe('');

      // 2. Switch to video-loop (still C:\wall\loop.mp4) -> explicitly clear via whitespace + Enter
      ui.clickStageChip('video-loop');
      expect(ui.getMediaInput()!.value).toBe('C:\\wall\\loop.mp4');
      ui.applyInputViaEnter(ui.getMediaInput()!, '   ');
      expect(ui.lastPatch().wallpaper?.source).toEqual({ kind: 'video-loop', path: '' });
      expect(ui.lastPatch().wallpaper?.rememberedSources.videoLoopPath).toBe('');
      expect(ui.lastPatch().wallpaper?.rememberedSources.weWorkshopId).toBe('12345');

      // Switch away & back -> MUST NOT resurrect C:\wall\loop.mp4
      ui.clickStageChip('none');
      ui.clickStageChip('video-loop');
      expect(ui.lastPatch().wallpaper?.source).toEqual({ kind: 'video-loop', path: '' });
      expect(ui.getMediaInput()!.value).toBe('');

      // 3. Switch to wallpaper-engine (baked: 12345 / C:\baked.mp4) -> explicitly clear workshop_id to ""
      ui.clickStageChip('wallpaper-engine');
      expect(ui.getWorkshopInput()!.value).toBe('12345');
      expect(ui.getBakedPathInput()!.value).toBe('C:\\baked.mp4');

      ui.applyInputViaButton(ui.getWorkshopInput()!, '');
      expect(ui.lastPatch().wallpaper?.source).toEqual({
        kind: 'wallpaper-engine-baked',
        workshop_id: '',
        baked_video_path: 'C:\\baked.mp4',
      });
      expect(ui.lastPatch().wallpaper?.rememberedSources.weWorkshopId).toBe('');
      expect(ui.lastPatch().wallpaper?.rememberedSources.weBakedVideoPath).toBe('C:\\baked.mp4');

      // Switch away & back AND toggle Live <-> Baked -> workshop_id MUST stay ""
      ui.clickStageChip('aurora-ripple');
      ui.clickStageChip('wallpaper-engine');
      expect(ui.lastPatch().wallpaper?.source).toEqual({
        kind: 'wallpaper-engine-baked',
        workshop_id: '',
        baked_video_path: 'C:\\baked.mp4',
      });
      expect(ui.getWorkshopInput()!.value).toBe('');

      ui.clickWeMode('Live Capture');
      expect(ui.lastPatch().wallpaper?.source).toEqual({
        kind: 'wallpaper-engine-live',
        workshop_id: '',
        scene_title: 'Cyber City',
      });
      expect(ui.getWorkshopInput()!.value).toBe('');

      // 4. In Live Capture, set workshop_id -> then explicitly clear via Enter -> stays "" across switch
      ui.applyInputViaButton(ui.getWorkshopInput()!, '77777');
      expect(ui.lastPatch().wallpaper?.rememberedSources.weWorkshopId).toBe('77777');
      ui.applyInputViaEnter(ui.getWorkshopInput()!, '   ');
      expect(ui.lastPatch().wallpaper?.source).toEqual({
        kind: 'wallpaper-engine-live',
        workshop_id: '',
        scene_title: 'Cyber City',
      });
      expect(ui.lastPatch().wallpaper?.rememberedSources.weWorkshopId).toBe('');

      ui.clickStageChip('none');
      ui.clickStageChip('wallpaper-engine');
      expect(ui.lastPatch().wallpaper?.source).toEqual({
        kind: 'wallpaper-engine-live',
        workshop_id: '',
        scene_title: 'Cyber City',
      });
      expect(ui.getWorkshopInput()!.value).toBe('');

      // 5. Switch to Baked Loop and explicitly clear baked_video_path via quoted empty ""
      ui.clickWeMode('Baked Loop');
      expect(ui.getBakedPathInput()!.value).toBe('C:\\baked.mp4');
      ui.applyInputViaButton(ui.getBakedPathInput()!, '""');
      expect(ui.lastPatch().wallpaper?.source).toEqual({
        kind: 'wallpaper-engine-baked',
        workshop_id: '',
        baked_video_path: '',
      });
      expect(ui.lastPatch().wallpaper?.rememberedSources.weBakedVideoPath).toBe('');

      ui.clickWeMode('Live Capture');
      ui.clickWeMode('Baked Loop');
      expect(ui.lastPatch().wallpaper?.source).toEqual({
        kind: 'wallpaper-engine-baked',
        workshop_id: '',
        baked_video_path: '',
      });
      expect(ui.getBakedPathInput()!.value).toBe('');
    });

    it('gracefully handles legacy runtime config missing rememberedSources without throwing', () => {
      const legacy = makeDefaultConfig();
      legacy.wallpaper.source = {
        kind: 'static-image',
        path: 'C:\\legacy\\wall.png',
      };
      // Simulate pre-feature config object lacking rememberedSources key at runtime
      delete (legacy.wallpaper as unknown as Record<string, unknown>).rememberedSources;

      const ui = mountDaemonWiredConsole(legacy);
      expect(ui.getMediaInput()!.value).toBe('C:\\legacy\\wall.png');

      ui.clickStageChip('aurora-ripple');
      expect(ui.lastPatch().wallpaper?.rememberedSources.staticImagePath).toBe(
        'C:\\legacy\\wall.png'
      );

      ui.clickStageChip('static-image');
      expect(ui.lastPatch().wallpaper?.source).toEqual({
        kind: 'static-image',
        path: 'C:\\legacy\\wall.png',
      });
      expect(ui.getMediaInput()!.value).toBe('C:\\legacy\\wall.png');
    });
  });

  describe('Edge Aurora Toggle: Localization (en / zh-CN / zh-TW) & Non-Clobbering Patches', () => {
    it('localizes Edge Aurora across en, zh-CN, zh-TW (and unsupported locale fallback), dispatches exact non-clobbering edgeAurora patches, syncs external updates, and handles legacy configs omitting edgeAurora', () => {
      // 1. Direct i18n catalog verification across en / zh-CN / zh-TW
      expect(getConsoleMessages('en').stage.edgeAurora).toBe('Edge Aurora');
      expect(getConsoleMessages('en').stage.edgeAuroraDesc.length).toBeGreaterThan(0);
      expect(getConsoleMessages('zh-CN').stage.edgeAurora).toBe('侧栏与顶栏极光');
      expect(getConsoleMessages('zh-CN').stage.edgeAuroraDesc.length).toBeGreaterThan(0);
      expect(getConsoleMessages('zh-TW').stage.edgeAurora).toBe('側欄與頂欄極光');
      expect(getConsoleMessages('zh-TW').stage.edgeAuroraDesc.length).toBeGreaterThan(0);

      // 2. Mount Console with rich non-default sibling config so any clobbering is caught immediately
      const initial = makeDefaultConfig();
      initial.theme.motion = 'off';
      initial.theme.colorScheme = { mode: 'preset', preset: 'nebula' };
      initial.softGlass = { masterIntensity: 1.65, pureWhiteLight: true };
      initial.wallpaper = {
        source: { kind: 'aurora-ripple' },
        readabilityVeil: 0.18,
        glassVeilRelief: 0,
        pixelated: false,
        maxFps: 45,
        pauseOnBlur: false,
        pauseOnStreaming: false,
        auroraRipple: {
          frameRate: '60',
          auroraIntensity: 1.3,
          dotWaveIntensity: 0.55,
          matrixOpacity: 0.64,
          motionSpeed: 1.4,
          edgeAurora: true,
          clickRipple: false,
          interactiveHover: false,
        },
        rememberedSources: {
          staticImagePath: 'D:\\Walls\\peak.avif',
          videoLoopPath: 'D:\\Walls\\loop.mp4',
          weWorkshopId: '2849103842',
          weBakedVideoPath: 'D:\\Walls\\baked.mp4',
          weSceneTitle: 'Alpine Dusk',
        },
      };

      const h = createHarness(initial, {
        effectiveLocale: 'en',
        uiLocale: 'en',
        officialEnabled: false,
        mode: 'official-bridge',
        supportedLocales: DEFAULT_SUPPORTED_HOST_LOCALES,
      });
      harnesses.push(h);
      const ac = new AbortController();
      controllers.push(ac);

      const applyLatestPatch = (): ApogeeConfigPatch => {
        const lastCall = h.patchConfig.mock.calls.at(-1);
        expect(lastCall).toBeDefined();
        const patch = lastCall![0] as ApogeeConfigPatch;
        h.setConfig({
          ...h.ctx.getConfig(),
          ...(patch.wallpaper ? { wallpaper: patch.wallpaper } : {}),
        });
        h.emitStateChange();
        return patch;
      };

      consolePlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      // Open Console & navigate to Stage tab (index 1)
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'a', altKey: true, shiftKey: true, bubbles: true })
      );
      raf!.flushAll();
      const shadow = document.getElementById(CONSOLE_HOST_ID)!.shadowRoot!;
      const tabs = Array.from(shadow.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
      tabs[1].click();
      raf!.flushAll();

      const findEdgeAuroraRow = (sectionTitle: string, expectedLabel: string, expectedDesc: string) => {
        const section = Array.from(shadow.querySelectorAll<HTMLElement>('section.ap-section')).find(
          (s) => s.querySelector('.ap-eyebrow')?.textContent?.trim() === sectionTitle
        );
        expect(section, `missing Aurora Ripple section "${sectionTitle}"`).toBeDefined();
        const titleEl = Array.from(section!.querySelectorAll<HTMLElement>('.ap-row-title')).find(
          (el) => el.textContent?.trim() === expectedLabel
        );
        expect(titleEl, `missing toggle title "${expectedLabel}"`).toBeDefined();
        const row = titleEl!.closest('.ap-toggle-row, .ap-row') ?? titleEl!.parentElement!.parentElement!;
        const descEl = row.querySelector<HTMLElement>('.ap-row-desc');
        expect(descEl?.textContent?.trim()).toBe(expectedDesc);
        const sw = row.querySelector<HTMLButtonElement>('button[role="switch"]');
        expect(sw, `missing switch button for "${expectedLabel}"`).not.toBeNull();
        return sw!;
      };

      // 2a. English (`en`): initial checked=true -> click dispatches exact patch with edgeAurora: false
      const swEn = findEdgeAuroraRow(
        'Aurora Ripple',
        'Edge Aurora',
        getConsoleMessages('en').stage.edgeAuroraDesc
      );
      expect(swEn.getAttribute('aria-checked')).toBe('true');

      h.patchConfig.mockClear();
      swEn.click();
      expect(h.patchConfig).toHaveBeenCalledTimes(1);
      const patchOff = applyLatestPatch();
      expect(Object.keys(patchOff)).toEqual(['wallpaper']);
      expect(patchOff.wallpaper).toEqual({
        ...initial.wallpaper,
        auroraRipple: {
          ...initial.wallpaper.auroraRipple,
          edgeAurora: false,
        },
      });
      expect(
        findEdgeAuroraRow(
          'Aurora Ripple',
          'Edge Aurora',
          getConsoleMessages('en').stage.edgeAuroraDesc
        ).getAttribute('aria-checked')
      ).toBe('false');

      // 2b. Simplified Chinese (`zh-CN`): live locale switch updates title/desc, click toggles edgeAurora -> true
      h.setHostLocale({
        effectiveLocale: 'zh-CN',
        uiLocale: 'zh-CN',
        officialEnabled: false,
        mode: 'official-bridge',
        supportedLocales: DEFAULT_SUPPORTED_HOST_LOCALES,
      });
      h.emitStateChange();

      const swZhCn = findEdgeAuroraRow(
        '极光波纹',
        '侧栏与顶栏极光',
        getConsoleMessages('zh-CN').stage.edgeAuroraDesc
      );
      expect(swZhCn.getAttribute('aria-checked')).toBe('false');

      h.patchConfig.mockClear();
      swZhCn.click();
      expect(h.patchConfig).toHaveBeenCalledTimes(1);
      const patchOn = applyLatestPatch();
      expect(Object.keys(patchOn)).toEqual(['wallpaper']);
      expect(patchOn.wallpaper).toEqual({
        ...initial.wallpaper,
        auroraRipple: {
          ...initial.wallpaper.auroraRipple,
          edgeAurora: true,
        },
      });
      expect(
        findEdgeAuroraRow(
          '极光波纹',
          '侧栏与顶栏极光',
          getConsoleMessages('zh-CN').stage.edgeAuroraDesc
        ).getAttribute('aria-checked')
      ).toBe('true');

      // 2c. Traditional Chinese (`zh-TW`): live locale switch updates title/desc, click toggles edgeAurora -> false
      h.setHostLocale({
        effectiveLocale: 'zh-TW',
        uiLocale: 'zh-TW',
        officialEnabled: false,
        mode: 'official-bridge',
        supportedLocales: DEFAULT_SUPPORTED_HOST_LOCALES,
      });
      h.emitStateChange();

      const swZhTw = findEdgeAuroraRow(
        '極光波紋',
        '側欄與頂欄極光',
        getConsoleMessages('zh-TW').stage.edgeAuroraDesc
      );
      expect(swZhTw.getAttribute('aria-checked')).toBe('true');

      h.patchConfig.mockClear();
      swZhTw.click();
      expect(h.patchConfig).toHaveBeenCalledTimes(1);
      const patchOffTw = applyLatestPatch();
      expect(Object.keys(patchOffTw)).toEqual(['wallpaper']);
      expect(patchOffTw.wallpaper).toEqual({
        ...initial.wallpaper,
        auroraRipple: {
          ...initial.wallpaper.auroraRipple,
          edgeAurora: false,
        },
      });
      expect(
        findEdgeAuroraRow(
          '極光波紋',
          '側欄與頂欄極光',
          getConsoleMessages('zh-TW').stage.edgeAuroraDesc
        ).getAttribute('aria-checked')
      ).toBe('false');

      // 2d. Unsupported plugin locale (`ja` -> uiLocale `en`) falls back cleanly to `Edge Aurora`
      h.setHostLocale({
        effectiveLocale: 'ja',
        uiLocale: 'en',
        officialEnabled: false,
        mode: 'official-bridge',
        supportedLocales: DEFAULT_SUPPORTED_HOST_LOCALES,
      });
      h.emitStateChange();
      expect(
        findEdgeAuroraRow(
          'Aurora Ripple',
          'Edge Aurora',
          getConsoleMessages('en').stage.edgeAuroraDesc
        ).getAttribute('aria-checked')
      ).toBe('false');

      // 2e. External daemon config updates sync aria-checked cleanly with zero spurious patches
      h.patchConfig.mockClear();
      h.setConfig({
        ...h.ctx.getConfig(),
        wallpaper: {
          ...h.ctx.getConfig().wallpaper,
          auroraRipple: {
            ...h.ctx.getConfig().wallpaper.auroraRipple,
            edgeAurora: true,
          },
        },
      });
      h.emitStateChange();
      expect(h.patchConfig).not.toHaveBeenCalled();
      expect(
        findEdgeAuroraRow(
          'Aurora Ripple',
          'Edge Aurora',
          getConsoleMessages('en').stage.edgeAuroraDesc
        ).getAttribute('aria-checked')
      ).toBe('true');

      // 2f. Legacy runtime config omitting `edgeAurora` property defaults cleanly to checked=false
      //     and clicking dispatches explicit edgeAurora: true without clobbering siblings.
      const legacyAr = { ...h.ctx.getConfig().wallpaper.auroraRipple } as Record<string, unknown>;
      delete legacyAr.edgeAurora;
      h.setConfig({
        ...h.ctx.getConfig(),
        wallpaper: {
          ...h.ctx.getConfig().wallpaper,
          auroraRipple: legacyAr as unknown as ApogeeConfig['wallpaper']['auroraRipple'],
        },
      });
      h.emitStateChange();

      const legacySw = findEdgeAuroraRow(
        'Aurora Ripple',
        'Edge Aurora',
        getConsoleMessages('en').stage.edgeAuroraDesc
      );
      expect(legacySw.getAttribute('aria-checked')).toBe('false');
      h.patchConfig.mockClear();
      legacySw.click();
      expect(h.patchConfig).toHaveBeenCalledTimes(1);
      const legacyPatch = applyLatestPatch();
      expect(legacyPatch.wallpaper?.auroraRipple).toEqual({
        ...initial.wallpaper.auroraRipple,
        edgeAurora: true,
      });
    });
  });

  describe('Lattice Style (dotMode) Permanent Removal & Aurora Ripple Surface Hygiene', () => {
    it('permanently removes dotMode/dotModes from ConsoleMessages and never renders Lattice Style controls across all tabs and locales (en, zh-CN, zh-TW, fallback)', () => {
      // 1. i18n dictionaries across all locales MUST NOT expose `dotModes` or `stage.dotMode`
      for (const loc of ['en', 'zh-CN', 'zh-TW', 'fr'] as const) {
        const msgs = getConsoleMessages(loc as never) as unknown as Record<string, unknown>;
        expect('dotModes' in msgs, `${loc} must not define dotModes`).toBe(false);
        const stage = msgs.stage as Record<string, unknown>;
        expect('dotMode' in stage, `${loc}.stage must not define dotMode`).toBe(false);
      }

      // 2. Mount Console with aurora-ripple active (plus a legacy smuggled runtime dotMode key)
      const initial = makeDefaultConfig();
      initial.theme.motion = 'off';
      initial.wallpaper.source = { kind: 'aurora-ripple' };
      (initial.wallpaper.auroraRipple as unknown as Record<string, unknown>).dotMode = 'circle';

      const h = createHarness(initial, {
        effectiveLocale: 'en',
        uiLocale: 'en',
        officialEnabled: false,
        mode: 'official-bridge',
        supportedLocales: DEFAULT_SUPPORTED_HOST_LOCALES,
      });
      harnesses.push(h);
      const ac = new AbortController();
      controllers.push(ac);

      consolePlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'a', altKey: true, shiftKey: true, bubbles: true })
      );
      raf!.flushAll();

      const shadow = document.getElementById(CONSOLE_HOST_ID)!.shadowRoot!;
      const forbiddenTokens = [
        'Lattice Style',
        '点阵形态',
        '點陣形態',
        'Spindle',
        'Perspective',
        'Circle',
        '斜向纺锤',
        '透视拉丝',
        '严格正圆',
        '斜向紡錘',
        '嚴格正圓',
      ];

      for (const uiLocale of ['en', 'zh-CN', 'zh-TW'] as const) {
        h.setHostLocale({
          effectiveLocale: uiLocale,
          uiLocale,
          officialEnabled: false,
          mode: 'official-bridge',
          supportedLocales: DEFAULT_SUPPORTED_HOST_LOCALES,
        });
        h.emitStateChange();

        const tabs = Array.from(shadow.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        expect(tabs).toHaveLength(4);
        for (const tab of tabs) {
          tab.click();
          raf!.flushAll();
          const text = shadow.querySelector('.ap-rail')?.textContent ?? '';
          for (const token of forbiddenTokens) {
            expect(text, `removed token "${token}" appeared in ${uiLocale} tab "${tab.textContent}"`).not.toContain(
              token
            );
          }
        }

        // On Stage tab, Aurora Ripple section has strictly 1 segmented control (Frame Rate), 4 sliders, 3 toggles
        tabs[1].click();
        raf!.flushAll();
        const expectedSectionTitle = getConsoleMessages(uiLocale).sections.auroraRipple;
        const auroraSection = Array.from(shadow.querySelectorAll<HTMLElement>('section.ap-section')).find(
          (s) => s.querySelector('.ap-eyebrow')?.textContent?.trim() === expectedSectionTitle
        );
        expect(auroraSection).toBeDefined();
        expect(auroraSection!.querySelectorAll('[role="group"].ap-seg')).toHaveLength(1);
        expect(auroraSection!.querySelectorAll('input[type="range"]')).toHaveLength(4);
        expect(auroraSection!.querySelectorAll('button[role="switch"]')).toHaveLength(3);
      }
    });
  });

  describe('Restore Defaults Button & buildDefaultConfigResetPatch: Atomic Defaults, Source Preservation, Cleanup & Abort Hygiene', () => {
    function makeHeavilyCustomizedConfig(
      source: ApogeeConfig['wallpaper']['source'],
      rememberedSources: RememberedStageSources = {
        staticImagePath: 'D:\\Walls\\alpine.avif',
        videoLoopPath: 'D:\\Clips\\loop.mp4',
        weWorkshopId: '2849103842',
        weBakedVideoPath: 'D:\\WE\\baked.mp4',
        weSceneTitle: 'Alpine Dusk',
      }
    ): ApogeeConfig {
      return {
        schemaVersion: 4,
        theme: {
          colorScheme: { mode: 'follow-background', preset: 'amber' },
          motion: 'off',
          smoothCaret: false,
          streamingInkFade: false,
        },
        softGlass: {
          masterIntensity: 2.85,
          pureWhiteLight: true,
        },
        typography: {
          preferVfCjk: false,
          useLocalFonts: false,
          monoFamily: 'Fira Code',
        },
        wallpaper: {
          source,
          readabilityVeil: 0.58,
          glassVeilRelief: 0.35,
          pixelated: true,
          maxFps: 12,
          pauseOnBlur: true,
          pauseOnStreaming: true,
          auroraRipple: {
            frameRate: '30',
            auroraIntensity: 1.45,
            dotWaveIntensity: 0.05,
            matrixOpacity: 0.95,
            motionSpeed: 1.9,
            edgeAurora: true,
            clickRipple: false,
            interactiveHover: false,
          },
          rememberedSources,
        },
        mascot: {
          enabled: true,
          variant: 'kestrel',
          stackable: false,
          pauseOnStreaming: false,
        },
        i18n: {
          enabled: false,
          locale: 'ja',
          localizeSwarm: false,
        },
        telemetry: {
          enabled: false,
          showHomeDashboard: false,
          showQuotaBar: false,
        },
        workbench: {
          effortSlider: false,
          inlineDiff: false,
          omniViewer: false,
          chatMode: true,
          codeFolding: false,
          railOutline: false,
          contextMenuBtw: false,
          composerDraftGuard: false,
          projectPartitions: true,
        },
      };
    }

    const EXPECTED_FACTORY_PATCH_WITHOUT_SOURCE = {
      theme: {
        colorScheme: { mode: 'preset', preset: 'prism' },
        motion: 'precision',
        smoothCaret: true,
        streamingInkFade: true,
      },
      softGlass: {
        masterIntensity: 1.65,
        pureWhiteLight: false,
      },
      typography: {
        preferVfCjk: true,
        useLocalFonts: true,
        monoFamily: 'Maple Mono',
      },
      mascot: {
        enabled: false,
        variant: 'deepy',
        stackable: true,
        pauseOnStreaming: true,
      },
      i18n: {
        enabled: true,
        locale: 'auto',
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
    } as const;

    const EXPECTED_FACTORY_AURORA_RIPPLE = {
      frameRate: 'native',
      auroraIntensity: 0.3,
      dotWaveIntensity: 0.35,
      matrixOpacity: 0.4,
      motionSpeed: 1.0,
      edgeAurora: false,
      clickRipple: true,
      interactiveHover: true,
    } as const;

    it('buildDefaultConfigResetPatch restores EVERY tuning parameter to exact protocol defaults across all 6 WallpaperSource variants while preserving source & rememberedSources verbatim and surviving missing rememberedSources', () => {
      const allSources: readonly ApogeeConfig['wallpaper']['source'][] = [
        { kind: 'none' },
        { kind: 'aurora-ripple' },
        { kind: 'static-image', path: 'D:\\Walls\\keep-me.avif' },
        { kind: 'video-loop', path: 'D:\\Clips\\keep-video.mp4' },
        {
          kind: 'wallpaper-engine-baked',
          workshop_id: '2849103842',
          baked_video_path: 'D:\\WE\\keep-baked.mp4',
        },
        {
          kind: 'wallpaper-engine-live',
          workshop_id: '99887766',
          scene_title: 'Midnight Ridge',
        },
      ];

      for (const source of allSources) {
        const current = makeHeavilyCustomizedConfig(source);
        // Smuggle a legacy `dotMode` field onto runtime config; reset patch MUST strip it
        (current.wallpaper.auroraRipple as unknown as Record<string, unknown>).dotMode = 'spindle';

        const patch = buildDefaultConfigResetPatch(current);

        expect(patch).toEqual({
          ...EXPECTED_FACTORY_PATCH_WITHOUT_SOURCE,
          wallpaper: {
            source,
            readabilityVeil: 0.0,
            glassVeilRelief: 0.0,
            pixelated: false,
            maxFps: 30,
            pauseOnBlur: false,
            pauseOnStreaming: false,
            auroraRipple: EXPECTED_FACTORY_AURORA_RIPPLE,
            rememberedSources: current.wallpaper.rememberedSources,
          },
        });
        expect('dotMode' in patch.wallpaper!.auroraRipple).toBe(false);

        // Defensive copy: mutating returned rememberedSources / auroraRipple must NOT mutate `current`
        patch.wallpaper!.rememberedSources.staticImagePath = 'MUTATED';
        patch.wallpaper!.auroraRipple.auroraIntensity = 9.99;
        expect(current.wallpaper.rememberedSources.staticImagePath).toBe('D:\\Walls\\alpine.avif');
        expect(current.wallpaper.auroraRipple.auroraIntensity).toBe(1.45);

        // Idempotency: applying the reset patch and building again yields identical patch
        const freshPatch = buildDefaultConfigResetPatch(current);
        const applied: ApogeeConfig = {
          schemaVersion: current.schemaVersion,
          theme: freshPatch.theme!,
          softGlass: freshPatch.softGlass!,
          typography: freshPatch.typography!,
          wallpaper: freshPatch.wallpaper!,
          mascot: freshPatch.mascot!,
          i18n: freshPatch.i18n!,
          telemetry: freshPatch.telemetry!,
          workbench: freshPatch.workbench!,
        };
        expect(buildDefaultConfigResetPatch(applied)).toEqual(freshPatch);
      }

      // Legacy runtime config lacking `rememberedSources` recovers cleanly without throwing
      const legacyCfg = makeHeavilyCustomizedConfig({
        kind: 'static-image',
        path: 'C:\\legacy\\wall.png',
      });
      delete (legacyCfg.wallpaper as unknown as Record<string, unknown>).rememberedSources;
      const legacyPatch = buildDefaultConfigResetPatch(legacyCfg);
      expect(legacyPatch.wallpaper?.source).toEqual({
        kind: 'static-image',
        path: 'C:\\legacy\\wall.png',
      });
      expect(legacyPatch.wallpaper?.rememberedSources).toEqual({
        staticImagePath: '',
        videoLoopPath: '',
        weWorkshopId: '',
        weBakedVideoPath: '',
        weSceneTitle: '',
      });
    });

    it('renders localized Restore Defaults header button across all tabs & locales (en, zh-CN, zh-TW, fallback), dispatches atomic reset preserving source/rememberedSources, clears monoFamilyDraft & Follow Background guide/tooltip, and manages restored state idempotently', () => {
      // 1. Direct i18n catalog verification across en / zh-CN / zh-TW / unsupported fallback
      expect(getConsoleMessages('en').resetDefaults).toBe('Reset');
      expect(getConsoleMessages('en').resetDefaultsTitle).toBe('Restore default Apogee parameters');
      expect(getConsoleMessages('en').resetDefaultsDone).toBe('Restored');
      expect(getConsoleMessages('zh-CN').resetDefaults).toBe('恢复默认');
      expect(getConsoleMessages('zh-CN').resetDefaultsTitle).toBe('恢复所有 Apogee 默认参数');
      expect(getConsoleMessages('zh-CN').resetDefaultsDone).toBe('已恢复');
      expect(getConsoleMessages('zh-TW').resetDefaults).toBe('恢復預設');
      expect(getConsoleMessages('zh-TW').resetDefaultsTitle).toBe('恢復所有 Apogee 預設參數');
      expect(getConsoleMessages('zh-TW').resetDefaultsDone).toBe('已恢復');
      expect(getConsoleMessages('fr' as never).resetDefaults).toBe('Reset');
      expect(getConsoleMessages('fr' as never).resetDefaultsTitle).toBe('Restore default Apogee parameters');
      expect(getConsoleMessages('fr' as never).resetDefaultsDone).toBe('Restored');

      // 2. Verify console.css reset button styling compiles cleanly via LightningCSS
      const consoleCss = fs.readFileSync(path.resolve(import.meta.dirname, '../console.css'), 'utf8');
      const minified = new TextDecoder().decode(
        lightningTransform({
          filename: 'console.css',
          code: Buffer.from(consoleCss, 'utf8'),
          minify: true,
        }).code
      );
      expect(minified).toContain('.ap-reset-btn{');
      expect(minified).toContain('.ap-reset-btn[data-apogee-reset-done="1"]{');

      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
      try {
        const initial = makeHeavilyCustomizedConfig({ kind: 'aurora-ripple' });
        const h = createHarness(initial, {
          effectiveLocale: 'en',
          uiLocale: 'en',
          officialEnabled: false,
          mode: 'official-bridge',
          supportedLocales: DEFAULT_SUPPORTED_HOST_LOCALES,
        });
        harnesses.push(h);
        const ac = new AbortController();
        controllers.push(ac);

        consolePlugin.mount(h.ctx, ac.signal);
        raf!.flushAll();
        window.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'a', altKey: true, shiftKey: true, bubbles: true })
        );
        raf!.flushAll();

        const shadow = document.getElementById(CONSOLE_HOST_ID)!.shadowRoot!;
        const getResetBtn = () =>
          shadow.querySelector<HTMLButtonElement>(
            '.ap-header button.ap-reset-btn[data-apogee-reset-defaults="1"]'
          );

        // 3. Button is visible in header across ALL 4 tabs and updates live across locales
        const getTabs = () => Array.from(shadow.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        expect(getTabs()).toHaveLength(4);
        for (const [uiLocale, effLocale] of [
          ['en', 'en'],
          ['zh-CN', 'zh-CN'],
          ['zh-TW', 'zh-TW'],
          ['en', 'ja'], // unsupported locale -> en fallback
        ] as const) {
          h.setHostLocale({
            effectiveLocale: effLocale,
            uiLocale,
            officialEnabled: false,
            mode: 'official-bridge',
            supportedLocales: DEFAULT_SUPPORTED_HOST_LOCALES,
          });
          h.emitStateChange();
          const expectedMsgs = getConsoleMessages(uiLocale);
          const currentTabs = getTabs();
          expect(currentTabs).toHaveLength(4);
          for (const tab of currentTabs) {
            tab.click();
            raf!.flushAll();
            const btn = getResetBtn();
            expect(btn, `reset button missing on tab "${tab.textContent}" in ${effLocale}`).not.toBeNull();
            expect(btn!.textContent?.trim()).toBe(expectedMsgs.resetDefaults);
            expect(btn!.hasAttribute('title')).toBe(false);
            expect(btn!.getAttribute('aria-label')).toBe(expectedMsgs.resetDefaultsTitle);
            expect(btn!.getAttribute('data-apogee-reset-done')).toBeNull();
          }
        }

        // Return to Optics tab in English
        getTabs()[0].click();
        raf!.flushAll();

        // 4. Create dirty unapplied monoFamilyDraft AND open Follow Background tooltip + inline guide
        const monoInput = shadow.querySelector<HTMLInputElement>(
          'input[aria-label="Custom monospace font family"]'
        )!;
        expect(monoInput).not.toBeNull();
        monoInput.focus();
        monoInput.value = 'Iosevka Custom Unapplied';
        monoInput.dispatchEvent(new Event('input', { bubbles: true }));
        expect(monoInput.value).toBe('Iosevka Custom Unapplied');

        const followBtn = shadow.querySelectorAll<HTMLButtonElement>(
          '[role="group"][aria-label="Unified Color Scheme"] button.ap-color-chip'
        )[7];
        expect(followBtn.getAttribute('aria-disabled')).toBe('true');
        followBtn.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
        vi.advanceTimersByTime(600);
        expect(shadow.querySelector('[role="tooltip"]')).not.toBeNull();

        followBtn.click();
        expect(shadow.querySelector('.ap-inline-guide')).not.toBeNull();

        // 5. Click Restore Defaults -> single atomic patchConfig + instant draft/guide/tooltip cleanup + restored badge
        h.patchConfig.mockClear();
        const resetBtn = getResetBtn()!;
        const expectedPatch = buildDefaultConfigResetPatch(h.ctx.getConfig());
        resetBtn.click();

        expect(h.patchConfig).toHaveBeenCalledTimes(1);
        expect(h.patchConfig).toHaveBeenCalledWith(expectedPatch);
        const dispatchedPatch = h.patchConfig.mock.calls[0][0] as ApogeeConfigPatch;
        expect(dispatchedPatch.wallpaper?.source).toEqual({ kind: 'aurora-ripple' });
        expect(dispatchedPatch.wallpaper?.rememberedSources).toEqual(initial.wallpaper.rememberedSources);

        // Apply patched config (simulating daemon ConfigUpdated broadcast)
        h.setConfig({
          schemaVersion: 4,
          theme: dispatchedPatch.theme!,
          softGlass: dispatchedPatch.softGlass!,
          typography: dispatchedPatch.typography!,
          wallpaper: dispatchedPatch.wallpaper!,
          mascot: dispatchedPatch.mascot!,
          i18n: dispatchedPatch.i18n!,
          telemetry: dispatchedPatch.telemetry!,
          workbench: dispatchedPatch.workbench!,
        });
        h.emitStateChange();

        // Draft cleared to 'Maple Mono', guide & tooltip dismissed immediately
        expect(monoInput.value).toBe('Maple Mono');
        expect(shadow.querySelector('.ap-inline-guide')).toBeNull();
        expect(shadow.querySelector('[role="tooltip"]')).toBeNull();

        // Restored feedback attribute & localized label active
        expect(resetBtn.getAttribute('data-apogee-reset-done')).toBe('1');
        expect(resetBtn.textContent?.trim()).toBe('Restored');

        // 6. Repeated click mid-window is idempotent and extends the reset-done timer cleanly
        vi.advanceTimersByTime(1000);
        expect(resetBtn.getAttribute('data-apogee-reset-done')).toBe('1');
        h.patchConfig.mockClear();
        resetBtn.click();
        expect(h.patchConfig).toHaveBeenCalledTimes(1);
        expect(h.patchConfig).toHaveBeenCalledWith(expectedPatch);
        expect(resetBtn.getAttribute('data-apogee-reset-done')).toBe('1');

        // 900ms after second click (1900ms after first): first timer MUST NOT have prematurely cleared done state
        vi.advanceTimersByTime(900);
        expect(resetBtn.getAttribute('data-apogee-reset-done')).toBe('1');
        expect(resetBtn.textContent?.trim()).toBe('Restored');

        // Advance past timeout -> done state clears and button text returns to 'Reset'
        vi.advanceTimersByTime(2000);
        expect(resetBtn.getAttribute('data-apogee-reset-done')).toBeNull();
        expect(resetBtn.textContent?.trim()).toBe('Reset');

        // 7. Clicking Restore Defaults from Tools tab with active Static Image preserves static-image path verbatim
        const staticCfg = makeHeavilyCustomizedConfig({
          kind: 'static-image',
          path: 'D:\\Keep\\hero.avif',
        });
        h.setConfig(staticCfg);
        h.emitStateChange();
        getTabs()[2].click(); // Tools tab
        raf!.flushAll();

        h.patchConfig.mockClear();
        getResetBtn()!.click();
        expect(h.patchConfig).toHaveBeenCalledTimes(1);
        const staticResetPatch = h.patchConfig.mock.calls[0][0] as ApogeeConfigPatch;
        expect(staticResetPatch).toEqual(buildDefaultConfigResetPatch(staticCfg));
        expect(staticResetPatch.wallpaper?.source).toEqual({
          kind: 'static-image',
          path: 'D:\\Keep\\hero.avif',
        });
        expect(staticResetPatch.wallpaper?.rememberedSources).toEqual(
          staticCfg.wallpaper.rememberedSources
        );

        // Switch locale while restored badge is active -> badge localizes live to zh-CN / zh-TW
        h.setHostLocale({
          effectiveLocale: 'zh-CN',
          uiLocale: 'zh-CN',
          officialEnabled: false,
          mode: 'official-bridge',
          supportedLocales: DEFAULT_SUPPORTED_HOST_LOCALES,
        });
        h.emitStateChange();
        expect(getResetBtn()!.textContent?.trim()).toBe('已恢复');

        h.setHostLocale({
          effectiveLocale: 'zh-TW',
          uiLocale: 'zh-TW',
          officialEnabled: false,
          mode: 'official-bridge',
          supportedLocales: DEFAULT_SUPPORTED_HOST_LOCALES,
        });
        h.emitStateChange();
        expect(getResetBtn()!.textContent?.trim()).toBe('已恢復');

        vi.advanceTimersByTime(5000);
        expect(getResetBtn()!.getAttribute('data-apogee-reset-done')).toBeNull();
        expect(getResetBtn()!.textContent?.trim()).toBe('恢復預設');
      } finally {
        vi.useRealTimers();
      }
    });

    it('clears pending reset-defaults feedback timer cleanly on ac.abort() and rail close with zero stray timers, throws, or post-abort mutations', () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
      try {
        // Scenario A: Abort while reset-done timer AND pending Follow Background hover delay are active
        {
          const cfg = makeHeavilyCustomizedConfig({ kind: 'aurora-ripple' });
          const h = createHarness(cfg, {
            effectiveLocale: 'en',
            uiLocale: 'en',
            officialEnabled: false,
            mode: 'official-bridge',
            supportedLocales: DEFAULT_SUPPORTED_HOST_LOCALES,
          });
          harnesses.push(h);
          const ac = new AbortController();
          controllers.push(ac);

          consolePlugin.mount(h.ctx, ac.signal);
          raf!.flushAll();
          window.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'a', altKey: true, shiftKey: true, bubbles: true })
          );
          raf!.flushAll();

          const shadow = document.getElementById(CONSOLE_HOST_ID)!.shadowRoot!;
          const resetBtn = shadow.querySelector<HTMLButtonElement>(
            'button.ap-reset-btn[data-apogee-reset-defaults="1"]'
          )!;
          const baselineTimers = vi.getTimerCount();
          resetBtn.click();
          expect(resetBtn.getAttribute('data-apogee-reset-done')).toBe('1');
          expect(vi.getTimerCount()).toBe(baselineTimers + 1);

          h.patchConfig.mockClear();
          ac.abort();
          // Console's own reset-done timer MUST be cleared immediately on ac.abort()
          expect(vi.getTimerCount()).toBe(baselineTimers);
          h.dispose();
          expect(vi.getTimerCount()).toBe(0);

          expect(() => {
            vi.advanceTimersByTime(60_000);
            raf!.flushAll();
          }).not.toThrow();

          expect(h.patchConfig).not.toHaveBeenCalled();
          expect(document.getElementById(CONSOLE_HOST_ID)).toBeNull();
          expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
          expect(getSharedSoftGlassRefCount(document)).toBe(0);
        }

        // Scenario B: Clicking Restore Defaults while Follow Background hover-delay timer is in flight
        //             MUST cancel the pending tooltip timer so the tooltip never resurrects after reset
        {
          const cfg = makeHeavilyCustomizedConfig({ kind: 'aurora-ripple' });
          const h = createHarness(cfg, {
            effectiveLocale: 'en',
            uiLocale: 'en',
            officialEnabled: false,
            mode: 'official-bridge',
            supportedLocales: DEFAULT_SUPPORTED_HOST_LOCALES,
          });
          harnesses.push(h);
          const ac = new AbortController();
          controllers.push(ac);

          consolePlugin.mount(h.ctx, ac.signal);
          raf!.flushAll();
          window.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'a', altKey: true, shiftKey: true, bubbles: true })
          );
          raf!.flushAll();

          const shadow = document.getElementById(CONSOLE_HOST_ID)!.shadowRoot!;
          const followBtn = shadow.querySelectorAll<HTMLButtonElement>(
            '[role="group"][aria-label="Unified Color Scheme"] button.ap-color-chip'
          )[6];
          const resetBtn = shadow.querySelector<HTMLButtonElement>(
            'button.ap-reset-btn[data-apogee-reset-defaults="1"]'
          )!;

          // Hover Follow Background (arms 180ms tooltip timer) and click Reset 50ms later
          followBtn.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
          vi.advanceTimersByTime(50);
          resetBtn.click();
          // Advancing past the 180ms hover delay MUST NOT resurrect the dismissed tooltip!
          vi.advanceTimersByTime(250);
          expect(shadow.querySelector('[role="tooltip"]')).toBeNull();

          ac.abort();
          h.dispose();
          expect(vi.getTimerCount()).toBe(0);
        }

        // Scenario C: Close rail via Escape while reset-done timer is active, advance timers, then reopen cleanly
        {
          const cfg = makeHeavilyCustomizedConfig({ kind: 'aurora-ripple' });
          const h = createHarness(cfg, {
            effectiveLocale: 'en',
            uiLocale: 'en',
            officialEnabled: false,
            mode: 'official-bridge',
            supportedLocales: DEFAULT_SUPPORTED_HOST_LOCALES,
          });
          harnesses.push(h);
          const ac = new AbortController();
          controllers.push(ac);

          consolePlugin.mount(h.ctx, ac.signal);
          raf!.flushAll();
          window.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'a', altKey: true, shiftKey: true, bubbles: true })
          );
          raf!.flushAll();

          const shadow = document.getElementById(CONSOLE_HOST_ID)!.shadowRoot!;
          const resetBtn = shadow.querySelector<HTMLButtonElement>(
            'button.ap-reset-btn[data-apogee-reset-defaults="1"]'
          )!;
          resetBtn.click();
          expect(resetBtn.getAttribute('data-apogee-reset-done')).toBe('1');

          // Close via Escape while motion === 'off' -> unmounts immediately
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          expect(shadow.querySelector('.ap-rail')).toBeNull();

          expect(() => {
            vi.advanceTimersByTime(60_000);
            raf!.flushAll();
          }).not.toThrow();

          // Reopen -> reset button mounts cleanly without stale done state
          window.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'a', altKey: true, shiftKey: true, bubbles: true })
          );
          raf!.flushAll();
          const reopenedBtn = shadow.querySelector<HTMLButtonElement>(
            'button.ap-reset-btn[data-apogee-reset-defaults="1"]'
          )!;
          expect(reopenedBtn).not.toBeNull();
          expect(reopenedBtn.getAttribute('data-apogee-reset-done')).toBeNull();
          expect(reopenedBtn.textContent?.trim()).toBe('Reset');

          ac.abort();
          h.dispose();
          expect(vi.getTimerCount()).toBe(0);
        }
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
