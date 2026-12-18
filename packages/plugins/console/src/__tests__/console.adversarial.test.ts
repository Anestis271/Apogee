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
import type { ApogeeConfig, WallpaperStatus } from '@apogee/protocol';
import {
  SoftGlassEngine,
  clearSoftGlassModuleCaches,
  getSharedSoftGlassEngine,
  getSharedSoftGlassRefCount,
  releaseSharedSoftGlassEngine,
} from '@apogee/soft-glass';
import consolePlugin, { inferMediaSourceKind, normalizeMediaPathInput } from '../index';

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

function createHarness(initialConfig = makeDefaultConfig()) {
  let config = initialConfig;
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
    getWallpaperStatus: () => wallpaperStatus,
    getAdaptivePalette: () => null,
    getTelemetry: () => null,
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
    setWallpaperStatus(next: WallpaperStatus) {
      wallpaperStatus = next;
    },
    emitStateChange() {
      for (const fn of Array.from(stateListeners)) fn();
    },
    dispose() {
      stateListeners.clear();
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
        enabled: true,
        source: {
          kind: 'static-image',
          path: 'D:\\Repositories\\Demo\\public\\refs\\bg.jpg',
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
        enabled: true,
        source: {
          kind: 'video-loop',
          path: 'D:\\Clips\\aurora loop.mp4',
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
        softGlass: { masterIntensity: 1.5, lightPalette: 'aurora-sectoral' },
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
        theme: { ...h.ctx.getConfig().theme, palette: 'graphite-warm' },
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
          enabled: true,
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
          enabled: true,
          source: { kind: 'video-loop', path: '' },
        },
      });
    } finally {
      listenerAc.abort();
    }
  });
});
