import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DomEventHub,
  HostAdapter,
  HostLifecycleStream,
  LocalFontLoader,
  PerfGovernor,
  type PluginContext,
  type RpcClient,
} from '@apogee/kernel';
import type { ApogeeConfig, WallpaperStatus } from '@apogee/protocol';

const engineSpyState = {
  instances: [] as Array<{
    updateConfig: ReturnType<typeof vi.fn>;
    refreshTheme: ReturnType<typeof vi.fn>;
    dispose: ReturnType<typeof vi.fn>;
  }>,
};

vi.mock('../aurora-ripple/engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../aurora-ripple/engine')>();
  return {
    ...actual,
    createAuroraRippleEngine(doc: Document, cfg: Parameters<typeof actual.createAuroraRippleEngine>[1]) {
      const real = actual.createAuroraRippleEngine(doc, cfg);
      const updateConfig = vi.fn(real.updateConfig.bind(real));
      const refreshTheme = vi.fn(real.refreshTheme.bind(real));
      const dispose = vi.fn(real.dispose.bind(real));
      engineSpyState.instances.push({ updateConfig, refreshTheme, dispose });
      return {
        ...real,
        updateConfig,
        refreshTheme,
        dispose,
      };
    },
  };
});

import wallpaperPlugin from '../index';

function makeConfig(mode: 'preset' | 'follow-host' = 'follow-host'): ApogeeConfig {
  return {
    schemaVersion: 4,
    theme: {
      colorScheme: { mode, preset: 'prism' },
      motion: 'precision',
      smoothCaret: true,
      streamingInkFade: true,
    },
    softGlass: { masterIntensity: 1.65, pureWhiteLight: false },
    typography: { preferVfCjk: true, useLocalFonts: false, monoFamily: 'Maple Mono' },
    wallpaper: {
      source: { kind: 'aurora-ripple' },
      readabilityVeil: 0,
      glassVeilRelief: 0,
      pixelated: false,
      maxFps: 30,
      pauseOnBlur: false,
      pauseOnStreaming: false,
      auroraRipple: {
        frameRate: 'native',
        auroraIntensity: 0.3,
        dotWaveIntensity: 0.35,
        matrixOpacity: 0.4,
        motionSpeed: 1.0,
        edgeAurora: false,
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
    mascot: { enabled: false, variant: 'deepy', stackable: true, pauseOnStreaming: true },
    i18n: { enabled: false, locale: 'en', localizeSwarm: false },
    telemetry: { enabled: false, showHomeDashboard: false, showQuotaBar: false },
    workbench: {
      effortSlider: false,
      inlineDiff: false,
      omniViewer: false,
      chatMode: false,
      codeFolding: false,
      railOutline: false,
      contextMenuBtw: false,
      composerDraftGuard: false,
      projectPartitions: false,
    },
  };
}

async function flushMicrotasks(rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve();
}

describe('Wallpaper + HostLifecycleStream Cross-Plugin Adversarial Suite', () => {
  const origRaf = globalThis.requestAnimationFrame;
  const origCaf = globalThis.cancelAnimationFrame;
  let rafQueue: FrameRequestCallback[] = [];

  const flushRaf = (rounds = 4) => {
    for (let i = 0; i < rounds && rafQueue.length > 0; i += 1) {
      const batch = rafQueue.splice(0);
      for (const fn of batch) fn(16);
    }
  };

  beforeEach(() => {
    engineSpyState.instances.length = 0;
    document.head.replaceChildren();
    document.body.replaceChildren();
    document.documentElement.className = 'dark';
    document.documentElement.removeAttribute('style');
    document.documentElement.removeAttribute('data-apogee-color-theme');
    document.documentElement.removeAttribute('data-apogee-scheme');

    rafQueue = [];
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    }) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = (() => {}) as typeof cancelAnimationFrame;
  });

  afterEach(() => {
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCaf;
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  function createHarness(initialCfg: ApogeeConfig) {
    let cfg = initialCfg;
    const host = new HostAdapter(document);
    const domHub = new DomEventHub();
    const lifecycle = new HostLifecycleStream(host, domHub, document);
    const perf = new PerfGovernor(host, { pollStreaming: false });
    const fontLoader = new LocalFontLoader(
      { origin: 'http://127.0.0.1:43210', token: 'tok' },
      { doc: document, fetch: vi.fn() as unknown as typeof fetch }
    );
    const wp: WallpaperStatus = {
      workerRunning: false,
      paused: false,
      activeFps: 0,
      mediaUrl: null,
      backend: 'off',
      lastError: null,
    };
    const ctx: PluginContext = {
      host,
      domHub,
      lifecycle,
      fontLoader,
      perf,
      rpc: { buildMediaUrl: (p: string) => p } as unknown as RpcClient,
      surfaceRole: 'primary',
      getConfig: () => cfg,
      patchConfig: vi.fn(),
      getCapabilities: () => null,
      getWallpaperStatus: () => wp,
      getAdaptivePalette: () => null,
      getTelemetry: () => null,
      getActivePlugins: () => ['wallpaper'],
      getDiagnostics: () => host.inspectDiagnostics('primary'),
      onStateChange: () => {},
    };
    return {
      ctx,
      setConfig: (next: ApogeeConfig) => {
        cfg = next;
      },
      dispose: () => {
        lifecycle.dispose();
        domHub.dispose();
        perf.dispose();
        fontLoader.dispose();
      },
    };
  }

  it('keeps follow-host AuroraRipple 100% immune to --apogee-* inline style writes while reacting immediately to real host /theme token and scheme flips', async () => {
    document.documentElement.style.setProperty('--primary', '#2563eb');
    const h = createHarness(makeConfig('follow-host'));
    const ac = new AbortController();
    try {
      wallpaperPlugin.mount(h.ctx, ac.signal);
      flushRaf();
      expect(engineSpyState.instances).toHaveLength(1);
      const spy = engineSpyState.instances[0];
      spy.updateConfig.mockClear();
      spy.refreshTheme.mockClear();

      // 1. Storm of --apogee-* inline writes (simulating theme-optics root CSS vars) + unrelated class toggles
      document.documentElement.style.setProperty('--apogee-zone-a', '#111111');
      document.documentElement.style.setProperty('--apogee-zone-b', '#181818');
      document.documentElement.style.setProperty('--apogee-accent', '#ff00ff');
      document.documentElement.classList.add('unrelated-focus-ring');
      document.body.classList.add('is-resizing');
      await flushMicrotasks();

      expect(spy.updateConfig).toHaveBeenCalledTimes(0);
      expect(spy.refreshTheme).toHaveBeenCalledTimes(0);

      // 2. Real Antigravity /theme token change on html[style] -> MUST update Aurora immediately!
      document.documentElement.style.setProperty('--primary', '#10b981');
      await flushMicrotasks();
      expect(spy.updateConfig).toHaveBeenCalledTimes(1);
      expect(spy.refreshTheme).toHaveBeenCalledTimes(1);

      // 3. Switch to 'preset' mode: host --primary token churn without scheme change must NOT refresh Aurora
      const presetCfg = makeConfig('preset');
      h.setConfig(presetCfg);
      wallpaperPlugin.onConfig?.(presetCfg);
      flushRaf();
      spy.updateConfig.mockClear();
      spy.refreshTheme.mockClear();

      document.documentElement.style.setProperty('--primary', '#f59e0b');
      await flushMicrotasks();
      expect(spy.updateConfig).toHaveBeenCalledTimes(0);
      expect(spy.refreshTheme).toHaveBeenCalledTimes(0);

      // 4. Real dark -> light host scheme flip STILL refreshes Aurora in preset mode
      document.documentElement.classList.remove('dark');
      document.documentElement.classList.add('light');
      await flushMicrotasks();
      expect(spy.updateConfig).toHaveBeenCalledTimes(1);
      expect(spy.refreshTheme).toHaveBeenCalledTimes(1);

      ac.abort();
      expect(spy.dispose).toHaveBeenCalledTimes(1);
      expect(document.getElementById('apogee-bg-stage')).toBeNull();
    } finally {
      ac.abort();
      h.dispose();
    }
  });

  it('leaves strict zero DOM residue when mounted with a pre-aborted AbortSignal', () => {
    const h = createHarness(makeConfig('follow-host'));
    const ac = new AbortController();
    ac.abort();
    try {
      wallpaperPlugin.mount(h.ctx, ac.signal);
      flushRaf();
      expect(document.getElementById('apogee-bg-stage')).toBeNull();
      expect(engineSpyState.instances).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
    } finally {
      h.dispose();
    }
  });
});
