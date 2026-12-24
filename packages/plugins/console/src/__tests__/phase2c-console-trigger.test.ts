import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DomEventHub,
  HOST_LOCALE_API,
  HostAdapter,
  HostLifecycleStream,
  LocalFontLoader,
  PerfGovernor,
  type PluginContext,
  type RpcClient,
} from '@apogee/kernel';
import { clearSoftGlassModuleCaches } from '@apogee/soft-glass';
import type { ApogeeConfig, WallpaperStatus } from '@apogee/protocol';
import consolePlugin from '../index';

function makeConfig(): ApogeeConfig {
  return {
    schemaVersion: 4,
    theme: {
      colorScheme: { mode: 'preset', preset: 'prism' },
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

describe('Phase 2C Console Trigger & Browser Occluder Invariants (B-1)', () => {
  beforeEach(() => {
    clearSoftGlassModuleCaches();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  afterEach(() => {
    clearSoftGlassModuleCaches();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('re-attaches embedded trigger inside a body-direct toolbar without observing document.body childList directly', async () => {
    const origRaf = globalThis.requestAnimationFrame;
    const origCaf = globalThis.cancelAnimationFrame;
    const rafCbs: FrameRequestCallback[] = [];
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      rafCbs.push(cb);
      return rafCbs.length;
    }) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = (() => {}) as typeof cancelAnimationFrame;
    const flushRaf = () => {
      for (let i = 0; i < 6 && rafCbs.length > 0; i += 1) {
        const batch = rafCbs.splice(0);
        for (const fn of batch) fn(16);
      }
    };

    const host = new HostAdapter(document);
    const domHub = new DomEventHub();
    const lifecycle = new HostLifecycleStream(host, domHub, document);
    const perf = new PerfGovernor(host);
    const fontLoader = new LocalFontLoader(
      { origin: 'http://127.0.0.1:43210', token: 'tok' },
      { doc: document, fetch: vi.fn() as unknown as typeof fetch }
    );
    const cfg = makeConfig();
    const wp: WallpaperStatus = {
      workerRunning: false,
      paused: true,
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
      rpc: {} as RpcClient,
      surfaceRole: 'primary',
      locale: HOST_LOCALE_API,
      getConfig: () => cfg,
      patchConfig: vi.fn(),
      getCapabilities: () => null,
      getWallpaperStatus: () => wp,
      getAdaptivePalette: () => null,
      getTelemetry: () => null,
      getActivePlugins: () => ['console'],
      getDiagnostics: () => host.inspectDiagnostics('primary'),
      onStateChange: () => {},
    };

    const ac = new AbortController();
    try {
      const toolbar = document.createElement('div');
      toolbar.setAttribute('data-testid', 'pane-titlebar-toolbar');
      const more1 = document.createElement('button');
      more1.setAttribute('data-testid', 'titlebar-more-actions');
      toolbar.appendChild(more1);
      document.body.appendChild(toolbar);

      consolePlugin.mount(ctx, ac.signal);
      flushRaf();
      expect(toolbar.querySelector('[data-apogee-trigger="1"]')).not.toBeNull();

      // Host re-renders toolbar children, detaching embedded trigger while toolbar stays connected
      const more2 = document.createElement('button');
      more2.setAttribute('data-testid', 'titlebar-more-actions');
      toolbar.replaceChildren(more2);
      await Promise.resolve();
      await Promise.resolve();
      flushRaf();

      expect(toolbar.querySelector('[data-apogee-trigger="1"]')).not.toBeNull();
    } finally {
      ac.abort();
      lifecycle.dispose();
      domHub.dispose();
      perf.dispose();
      fontLoader.dispose();
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCaf;
    }
  });
});
