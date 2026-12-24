import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SUPPORTED_HOST_LOCALES,
  DomEventHub,
  HOST_LOCALE_API,
  HostAdapter,
  HostLifecycleStream,
  LocalFontLoader,
  PerfGovernor,
  type ApogeeUiLocale,
  type HostLocaleState,
  type PluginContext,
  type RpcClient,
} from '@apogee/kernel';
import type { ApogeeConfig, ApogeeConfigPatch, WallpaperSource, WallpaperStatus } from '@apogee/protocol';
import {
  clearSoftGlassModuleCaches,
  getSharedSoftGlassRefCount,
  releaseSharedSoftGlassEngine,
} from '@apogee/soft-glass';
import consolePlugin, { buildDefaultConfigResetPatch } from '../index';
import { getConsoleMessages } from '../i18n';

const CONSOLE_HOST_ID = 'apogee-console-host';

function makeConfig(overrides?: {
  source?: WallpaperSource;
  readabilityVeil?: number;
  glassVeilRelief?: number;
  pixelated?: boolean;
}): ApogeeConfig {
  return {
    schemaVersion: 4,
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
      useLocalFonts: false,
      monoFamily: 'Maple Mono',
    },
    wallpaper: {
      source: overrides?.source ?? { kind: 'static-image', path: 'C:\\Walls\\hero.avif' },
      readabilityVeil: overrides?.readabilityVeil ?? 0.65,
      glassVeilRelief: overrides?.glassVeilRelief ?? 0,
      pixelated: overrides?.pixelated ?? true,
      maxFps: 45,
      pauseOnBlur: true,
      pauseOnStreaming: true,
      auroraRipple: {
        frameRate: '60',
        auroraIntensity: 0.75,
        dotWaveIntensity: 0.6,
        matrixOpacity: 0.5,
        motionSpeed: 1.2,
        edgeAurora: true,
        clickRipple: false,
        interactiveHover: false,
      },
      rememberedSources: {
        staticImagePath: 'C:\\Walls\\hero.avif',
        videoLoopPath: 'D:\\Clips\\loop.mp4',
        weWorkshopId: '2918341201',
        weBakedVideoPath: 'D:\\WE\\baked.mp4',
        weSceneTitle: 'Alpine',
      },
    },
    mascot: {
      enabled: false,
      variant: 'deepy',
      stackable: true,
      pauseOnStreaming: true,
    },
    i18n: {
      enabled: true,
      locale: 'en',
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

function makeHostLocale(uiLocale: ApogeeUiLocale): HostLocaleState {
  return {
    effectiveLocale: uiLocale,
    uiLocale,
    officialEnabled: true,
    mode: 'official-bridge',
    supportedLocales: DEFAULT_SUPPORTED_HOST_LOCALES,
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

function createHarness(initialConfig: ApogeeConfig, uiLocale: ApogeeUiLocale = 'en') {
  let config = initialConfig;
  let localeState = makeHostLocale(uiLocale);
  const wallpaperStatus: WallpaperStatus = {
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
  const patchConfig = vi.fn<(patch: ApogeeConfigPatch) => void>();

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
    getCapabilities: () => ({
      platform: 'windows',
      wallpaperWorkerAvailable: true,
      weWorkshopSupported: false,
      weLiveCaptureSupported: false,
      pureRustDiff: true,
      subpanelAttachSupported: true,
    }),
    getWallpaperStatus: () => wallpaperStatus,
    getAdaptivePalette: () => null,
    getTelemetry: () => null,
    getHostLocale: () => localeState,
    getActivePlugins: () => ['console'],
    getDiagnostics: () => host.inspectDiagnostics('primary'),
    onStateChange: (fn, signal) => {
      stateListeners.add(fn);
      signal.addEventListener('abort', () => stateListeners.delete(fn), { once: true });
    },
  };

  const emitStateChange = () => {
    for (const fn of Array.from(stateListeners)) fn();
  };

  return {
    ctx,
    patchConfig,
    setConfig(next: ApogeeConfig) {
      config = next;
    },
    setUiLocale(next: ApogeeUiLocale) {
      localeState = makeHostLocale(next);
    },
    emitStateChange,
    dispose() {
      stateListeners.clear();
      lifecycle.dispose();
      domHub.dispose();
      perf.dispose();
      fontLoader.dispose();
    },
  };
}

function openConsoleOnStageTab(shadow: ShadowRoot, uiLocale: ApogeeUiLocale = 'en'): void {
  window.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'a', altKey: true, shiftKey: true, bubbles: true })
  );
  const stageTabLabel = getConsoleMessages(uiLocale).tabs.background;
  const stageTab = Array.from(shadow.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
    (b) => b.textContent?.trim() === stageTabLabel
  );
  expect(stageTab, `Stage tab (${stageTabLabel}) must exist`).toBeDefined();
  stageTab!.click();
}

function findRangeRowByTitle(
  shadow: ShadowRoot,
  title: string
): { row: HTMLElement; input: HTMLInputElement; valueLabel: string } | null {
  const rows = Array.from(shadow.querySelectorAll<HTMLElement>('.ap-row'));
  for (const row of rows) {
    const titleEl = row.querySelector<HTMLElement>('.ap-row-title');
    if (titleEl?.textContent?.trim() === title) {
      const input = row.querySelector<HTMLInputElement>('input[type="range"]');
      if (!input) continue;
      const valueEl = row.querySelector<HTMLElement>('.ap-range-value');
      return {
        row,
        input,
        valueLabel: valueEl?.textContent?.trim() ?? '',
      };
    }
  }
  return null;
}

describe('Adversarial: Console StageTab Glass Veil Relief Controls, Localization, Persistence & Reset', () => {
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

  it('renders Glass Veil Relief slider (min=0, max=0.5, step=0.05) ONLY on all 4 media-backed sources and hides it strictly on none & aurora-ripple', () => {
    const mediaSources: readonly WallpaperSource[] = [
      { kind: 'static-image', path: 'C:\\Walls\\hero.avif' },
      { kind: 'video-loop', path: 'D:\\Clips\\loop.mp4' },
      {
        kind: 'wallpaper-engine-baked',
        workshop_id: '2918341201',
        baked_video_path: 'D:\\WE\\baked.mp4',
      },
      {
        kind: 'wallpaper-engine-live',
        workshop_id: '2918341201',
        scene_title: 'Alpine',
      },
    ];
    const nonMediaSources: readonly WallpaperSource[] = [
      { kind: 'none' },
      { kind: 'aurora-ripple' },
    ];

    const h = createHarness(makeConfig({ source: mediaSources[0], glassVeilRelief: 0.25 }), 'en');
    harnesses.push(h);
    const ac = new AbortController();
    controllers.push(ac);

    consolePlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    const shadow = document.getElementById(CONSOLE_HOST_ID)!.shadowRoot!;
    openConsoleOnStageTab(shadow, 'en');

    const title = getConsoleMessages('en').stage.glassVeilRelief;

    for (const src of mediaSources) {
      h.setConfig(makeConfig({ source: src, readabilityVeil: 0.65, glassVeilRelief: 0.25 }));
      h.emitStateChange();

      const found = findRangeRowByTitle(shadow, title);
      expect(found, `${src.kind} must render Glass Veil Relief slider`).not.toBeNull();
      expect(found!.input.min).toBe('0');
      expect(found!.input.max).toBe('0.5');
      expect(found!.input.step).toBe('0.05');
      expect(found!.input.value).toBe('0.25');
    }

    for (const src of nonMediaSources) {
      h.setConfig(makeConfig({ source: src, readabilityVeil: 0.65, glassVeilRelief: 0.25 }));
      h.emitStateChange();

      const found = findRangeRowByTitle(shadow, title);
      expect(found, `${src.kind} must NOT render Glass Veil Relief slider`).toBeNull();
      expect(shadow.querySelector('.ap-rail')!.textContent).not.toContain(title);
    }
  });

  it('formats valueLabel accurately across en, zh-CN, and zh-TW including 0% at rest and relief > veil zero-floor clamping', () => {
    const locales: readonly ApogeeUiLocale[] = ['en', 'zh-CN', 'zh-TW'];

    const h = createHarness(
      makeConfig({ source: { kind: 'static-image', path: 'C:\\a.png' }, readabilityVeil: 0.65, glassVeilRelief: 0 }),
      'en'
    );
    harnesses.push(h);
    const ac = new AbortController();
    controllers.push(ac);

    consolePlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    const shadow = document.getElementById(CONSOLE_HOST_ID)!.shadowRoot!;
    openConsoleOnStageTab(shadow, 'en');

    for (const locale of locales) {
      const msg = getConsoleMessages(locale);
      h.setUiLocale(locale);

      // 1. relief = 0 -> strictly '0%' regardless of readabilityVeil
      for (const veil of [0, 0.65, 0.85]) {
        h.setConfig(makeConfig({ readabilityVeil: veil, glassVeilRelief: 0 }));
        h.emitStateChange();
        const row = findRangeRowByTitle(shadow, msg.stage.glassVeilRelief);
        expect(row, `${locale} veil=${veil} relief=0`).not.toBeNull();
        expect(row!.valueLabel).toBe('0%');
      }

      // 2. standard relief < veil: veil=0.65, relief=0.25 -> glass veil 40%
      h.setConfig(makeConfig({ readabilityVeil: 0.65, glassVeilRelief: 0.25 }));
      h.emitStateChange();
      const midRow = findRangeRowByTitle(shadow, msg.stage.glassVeilRelief)!;
      expect(midRow.valueLabel).toBe(msg.stage.glassVeilEffective(25, 40));
      if (locale === 'en') {
        expect(midRow.valueLabel).toBe('-25% (glass 40%)');
      } else {
        expect(midRow.valueLabel).toBe('−25%（玻璃 40%）');
      }

      // 3. relief > veil zero-floor clamping: veil=0.20, relief=0.45 -> glass veil 0%
      h.setConfig(makeConfig({ readabilityVeil: 0.2, glassVeilRelief: 0.45 }));
      h.emitStateChange();
      const clampedRow = findRangeRowByTitle(shadow, msg.stage.glassVeilRelief)!;
      expect(clampedRow.valueLabel).toBe(msg.stage.glassVeilEffective(45, 0));
      if (locale === 'en') {
        expect(clampedRow.valueLabel).toBe('-45% (glass 0%)');
      } else {
        expect(clampedRow.valueLabel).toBe('−45%（玻璃 0%）');
      }

      // 4. veil=0, relief=0.30 -> glass veil 0%
      h.setConfig(makeConfig({ readabilityVeil: 0, glassVeilRelief: 0.3 }));
      h.emitStateChange();
      const zeroVeilRow = findRangeRowByTitle(shadow, msg.stage.glassVeilRelief)!;
      expect(zeroVeilRow.valueLabel).toBe(msg.stage.glassVeilEffective(30, 0));

      // 5. max bounds: veil=0.85, relief=0.50 -> glass veil 35%
      h.setConfig(makeConfig({ readabilityVeil: 0.85, glassVeilRelief: 0.5 }));
      h.emitStateChange();
      const maxRow = findRangeRowByTitle(shadow, msg.stage.glassVeilRelief)!;
      expect(maxRow.valueLabel).toBe(msg.stage.glassVeilEffective(50, 35));
    }
  });

  it('sanitizes malformed/out-of-range glassVeilRelief values in StageTab valueLabel without emitting NaN or inconsistent >50% relief labels', () => {
    const h = createHarness(
      makeConfig({ readabilityVeil: 0.85, glassVeilRelief: Number.NaN }),
      'en'
    );
    harnesses.push(h);
    const ac = new AbortController();
    controllers.push(ac);

    consolePlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    const shadow = document.getElementById(CONSOLE_HOST_ID)!.shadowRoot!;
    openConsoleOnStageTab(shadow, 'en');
    const title = getConsoleMessages('en').stage.glassVeilRelief;

    // NaN must render '0%', never '-NaN% (glass 85%)'
    const nanRow = findRangeRowByTitle(shadow, title)!;
    expect(nanRow.valueLabel).toBe('0%');
    expect(nanRow.valueLabel).not.toContain('NaN');

    // Out-of-range > 0.50 (e.g. 0.90) must clamp displayed relief to 50% matching computeEffectiveGlassVeil (85% - 50% = 35%)
    h.setConfig(makeConfig({ readabilityVeil: 0.85, glassVeilRelief: 0.9 }));
    h.emitStateChange();
    const highRow = findRangeRowByTitle(shadow, title)!;
    expect(highRow.valueLabel).toBe('-50% (glass 35%)');

    // Negative value renders '0%'
    h.setConfig(makeConfig({ readabilityVeil: 0.65, glassVeilRelief: -0.25 }));
    h.emitStateChange();
    const negRow = findRangeRowByTitle(shadow, title)!;
    expect(negRow.valueLabel).toBe('0%');
  });

  it('emits clean patchConfig on slide preserving readabilityVeil, pixelated, source, auroraRipple, and rememberedSources', () => {
    const initial = makeConfig({
      source: { kind: 'static-image', path: 'C:\\Walls\\hero.avif' },
      readabilityVeil: 0.65,
      glassVeilRelief: 0.1,
      pixelated: true,
    });
    const h = createHarness(initial, 'en');
    harnesses.push(h);
    const ac = new AbortController();
    controllers.push(ac);

    consolePlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    const shadow = document.getElementById(CONSOLE_HOST_ID)!.shadowRoot!;
    openConsoleOnStageTab(shadow, 'en');

    const row = findRangeRowByTitle(shadow, getConsoleMessages('en').stage.glassVeilRelief)!;
    row.input.value = '0.35';
    row.input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));

    expect(h.patchConfig).toHaveBeenCalledTimes(1);
    expect(h.patchConfig).toHaveBeenCalledWith({
      wallpaper: {
        ...initial.wallpaper,
        glassVeilRelief: 0.35,
      },
    });
    const emitted = h.patchConfig.mock.calls[0][0].wallpaper!;
    expect(emitted.readabilityVeil).toBe(0.65);
    expect(emitted.pixelated).toBe(true);
    expect(emitted.source).toEqual({ kind: 'static-image', path: 'C:\\Walls\\hero.avif' });
    expect(emitted.auroraRipple).toEqual(initial.wallpaper.auroraRipple);
    expect(emitted.rememberedSources).toEqual(initial.wallpaper.rememberedSources);
  });

  it('preserves glassVeilRelief when switching temporarily to none or aurora-ripple and back to a media source', () => {
    const initial = makeConfig({
      source: { kind: 'static-image', path: 'C:\\Walls\\hero.avif' },
      readabilityVeil: 0.7,
      glassVeilRelief: 0.4,
    });
    const h = createHarness(initial, 'en');
    harnesses.push(h);
    const ac = new AbortController();
    controllers.push(ac);

    // Wire patchConfig to update harness config just like daemon echo
    h.patchConfig.mockImplementation((patch) => {
      const cur = h.ctx.getConfig();
      h.setConfig({
        ...cur,
        ...(patch.wallpaper ? { wallpaper: patch.wallpaper } : {}),
      });
      h.emitStateChange();
    });

    consolePlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    const shadow = document.getElementById(CONSOLE_HOST_ID)!.shadowRoot!;
    openConsoleOnStageTab(shadow, 'en');

    const clickStageOption = (opt: string) => {
      const btn = shadow.querySelector<HTMLButtonElement>(`[data-apogee-stage-option="${opt}"]`);
      expect(btn, `stage option ${opt}`).not.toBeNull();
      btn!.click();
    };

    // Switch Static Image -> None -> Aurora Ripple -> Video Loop -> Static Image
    clickStageOption('none');
    expect(h.ctx.getConfig().wallpaper.source).toEqual({ kind: 'none' });
    expect(h.ctx.getConfig().wallpaper.glassVeilRelief).toBe(0.4);

    clickStageOption('aurora-ripple');
    expect(h.ctx.getConfig().wallpaper.source).toEqual({ kind: 'aurora-ripple' });
    expect(h.ctx.getConfig().wallpaper.glassVeilRelief).toBe(0.4);

    clickStageOption('video-loop');
    expect(h.ctx.getConfig().wallpaper.source).toEqual({
      kind: 'video-loop',
      path: 'D:\\Clips\\loop.mp4',
    });
    expect(h.ctx.getConfig().wallpaper.glassVeilRelief).toBe(0.4);

    clickStageOption('static-image');
    expect(h.ctx.getConfig().wallpaper.source).toEqual({
      kind: 'static-image',
      path: 'C:\\Walls\\hero.avif',
    });
    expect(h.ctx.getConfig().wallpaper.glassVeilRelief).toBe(0.4);

    const row = findRangeRowByTitle(shadow, getConsoleMessages('en').stage.glassVeilRelief)!;
    expect(row).not.toBeNull();
    expect(row.input.value).toBe('0.4');
    expect(row.valueLabel).toBe('-40% (glass 30%)');
  });

  it('restores glassVeilRelief to 0.0 via buildDefaultConfigResetPatch AND Reset button click while preserving source and rememberedSources', () => {
    const custom = makeConfig({
      source: { kind: 'static-image', path: 'C:\\Walls\\hero.avif' },
      readabilityVeil: 0.75,
      glassVeilRelief: 0.45,
      pixelated: true,
    });

    // 1. Pure buildDefaultConfigResetPatch contract
    const resetPatch = buildDefaultConfigResetPatch(custom);
    expect(resetPatch.wallpaper).toBeDefined();
    expect(resetPatch.wallpaper!.glassVeilRelief).toBe(0);
    expect(resetPatch.wallpaper!.readabilityVeil).toBe(0);
    expect(resetPatch.wallpaper!.pixelated).toBe(false);
    expect(resetPatch.wallpaper!.source).toEqual(custom.wallpaper.source);
    expect(resetPatch.wallpaper!.rememberedSources).toEqual(custom.wallpaper.rememberedSources);

    // 2. Clicking Console Reset button dispatches reset patch restoring glassVeilRelief=0 while preserving source & rememberedSources
    const h = createHarness(custom, 'en');
    harnesses.push(h);
    const ac = new AbortController();
    controllers.push(ac);

    consolePlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    const shadow = document.getElementById(CONSOLE_HOST_ID)!.shadowRoot!;
    openConsoleOnStageTab(shadow, 'en');

    const resetBtn = shadow.querySelector<HTMLButtonElement>('[data-apogee-reset-defaults="1"]');
    expect(resetBtn).not.toBeNull();
    resetBtn!.click();

    expect(h.patchConfig).toHaveBeenCalledTimes(1);
    const emitted = h.patchConfig.mock.calls[0][0];
    expect(emitted.wallpaper?.glassVeilRelief).toBe(0);
    expect(emitted.wallpaper?.readabilityVeil).toBe(0);
    expect(emitted.wallpaper?.source).toEqual({
      kind: 'static-image',
      path: 'C:\\Walls\\hero.avif',
    });
    expect(emitted.wallpaper?.rememberedSources).toEqual(custom.wallpaper.rememberedSources);
  });
});
