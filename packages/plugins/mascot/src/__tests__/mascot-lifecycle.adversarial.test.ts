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
import type { ActivityState, ApogeeConfig, WallpaperStatus } from '@apogee/protocol';
import mascotPlugin from '../index';

function makeConfig(pauseOnStreaming = true): ApogeeConfig {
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
      source: { kind: 'none' },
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
    mascot: { enabled: true, variant: 'deepy', stackable: true, pauseOnStreaming },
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

describe('Mascot Plugin Zero-Residue Abort Teardown & 0-FPS Suspension Adversarial Suite', () => {
  const origRaf = globalThis.requestAnimationFrame;
  const origCaf = globalThis.cancelAnimationFrame;
  const origGetCtx = HTMLCanvasElement.prototype.getContext;
  let pendingRafs: Map<number, FrameRequestCallback>;
  let nextRafId = 1;
  let canceledIds: number[];

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    pendingRafs = new Map();
    nextRafId = 1;
    canceledIds = [];

    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      const id = nextRafId++;
      pendingRafs.set(id, cb);
      return id;
    }) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = ((id: number) => {
      canceledIds.push(id);
      pendingRafs.delete(id);
    }) as typeof cancelAnimationFrame;

    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((kind: string) => {
      if (kind !== '2d') return null;
      return {
        clearRect: vi.fn(),
        fillRect: vi.fn(),
        fillStyle: '',
      } as unknown as CanvasRenderingContext2D;
    });
  });

  afterEach(() => {
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCaf;
    HTMLCanvasElement.prototype.getContext = origGetCtx;
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  function createHarness(initialCfg: ApogeeConfig, initialState: ActivityState = 'active') {
    let cfg = initialCfg;
    const host = new HostAdapter(document);
    const domHub = new DomEventHub();
    const lifecycle = new HostLifecycleStream(host, domHub, document);
    const perf = new PerfGovernor(host, { pollStreaming: false });
    vi.spyOn(perf, 'state', 'get').mockReturnValue(initialState);
    vi.spyOn(perf, 'shouldSuspendAmbient').mockReturnValue(
      initialState === 'hidden' ||
        initialState === 'blurred' ||
        initialState === 'streaming' ||
        initialState === 'scrolling'
    );
    const fontLoader = new LocalFontLoader(
      { origin: 'http://127.0.0.1:43210', token: 'tok' },
      { doc: document, fetch: vi.fn() as unknown as typeof fetch }
    );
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
      getConfig: () => cfg,
      patchConfig: vi.fn(),
      getCapabilities: () => null,
      getWallpaperStatus: () => wp,
      getAdaptivePalette: () => null,
      getTelemetry: () => null,
      getActivePlugins: () => ['mascot'],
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

  it('tears down with strictly 0 DOM nodes, 0 pending rAFs, cleared hooks, and immunity to post-abort onActivity/resize calls', () => {
    const composer = document.createElement('div');
    composer.className = 'surface-composer-card';
    Object.defineProperty(composer, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        top: 760,
        left: 300,
        width: 720,
        height: 90,
        right: 1020,
        bottom: 850,
        x: 300,
        y: 760,
        toJSON: () => ({}),
      }),
    });
    document.body.appendChild(composer);

    const h = createHarness(makeConfig(true), 'active');
    const ac = new AbortController();
    try {
      mascotPlugin.mount(h.ctx, ac.signal);
      const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-apogee-owned="1"]');
      expect(canvas).not.toBeNull();
      expect(pendingRafs.size).toBeGreaterThan(0);

      // Step 1 rAF so composer resize anchoring & draw frame run
      for (const [id, fn] of Array.from(pendingRafs.entries())) {
        pendingRafs.delete(id);
        fn(16);
      }
      expect(canvas!.style.left).toBe('312px');
      expect(canvas!.style.top).toBe('712px');

      // Capture hook reference BEFORE abort to attack post-abort stale callback invocation
      const savedOnActivity = mascotPlugin.onActivity;
      expect(typeof savedOnActivity).toBe('function');

      // Suspend to 0 FPS on streaming/blurred/hidden, resume on active
      mascotPlugin.onActivity?.('streaming');
      expect(pendingRafs.size).toBe(0);
      mascotPlugin.onActivity?.('active');
      expect(pendingRafs.size).toBe(1);
      mascotPlugin.onActivity?.('blurred');
      expect(pendingRafs.size).toBe(0);
      mascotPlugin.onActivity?.('active');
      expect(pendingRafs.size).toBe(1);

      // Abort -> MUST cancel rAF, remove canvas, and clear hooks on plugin singleton
      ac.abort();
      expect(pendingRafs.size).toBe(0);
      expect(canceledIds.length).toBeGreaterThan(0);
      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
      expect(mascotPlugin.onActivity).toBeUndefined();
      expect(mascotPlugin.onConfig).toBeUndefined();

      // Invoking stale captured onActivity reference after abort MUST NOT resurrect rAF
      savedOnActivity?.('blurred');
      savedOnActivity?.('active');
      expect(pendingRafs.size).toBe(0);
    } finally {
      ac.abort();
      h.dispose();
    }
  });

  it('honors pauseOnStreaming=false on initial mount & hot onConfig toggle, and leaves strict zero residue on pre-aborted AbortSignal', () => {
    // 1. Pre-aborted signal leaves 0 DOM nodes, 0 rAFs, and undefined hooks
    const hPre = createHarness(makeConfig(true), 'active');
    const preAc = new AbortController();
    preAc.abort();
    try {
      mascotPlugin.mount(hPre.ctx, preAc.signal);
      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
      expect(pendingRafs.size).toBe(0);
      expect(mascotPlugin.onActivity).toBeUndefined();
      expect(mascotPlugin.onConfig).toBeUndefined();
    } finally {
      hPre.dispose();
    }

    // 2. Initial mount during 'streaming' with pauseOnStreaming=false stays running, then hot onConfig=true pauses immediately
    const hStream = createHarness(makeConfig(false), 'streaming');
    const ac = new AbortController();
    try {
      mascotPlugin.mount(hStream.ctx, ac.signal);
      expect(pendingRafs.size).toBe(1);

      const pausedCfg = makeConfig(true);
      hStream.setConfig(pausedCfg);
      mascotPlugin.onConfig?.(pausedCfg);
      expect(pendingRafs.size).toBe(0);

      const unpausedCfg = makeConfig(false);
      hStream.setConfig(unpausedCfg);
      mascotPlugin.onConfig?.(unpausedCfg);
      expect(pendingRafs.size).toBe(1);

      // Direct black-box contract: onConfig(nextCfg) MUST honor its config argument even when
      // ctx.getConfig() has not been swapped, AND respect latest onActivity() over initial perf.state!
      mascotPlugin.onActivity?.('active');
      expect(pendingRafs.size).toBe(1);
      mascotPlugin.onActivity?.('scrolling');
      expect(pendingRafs.size).toBe(1); // pauseOnStreaming is currently false
      mascotPlugin.onConfig?.(makeConfig(true)); // without calling hStream.setConfig(...)
      expect(pendingRafs.size).toBe(0);
      mascotPlugin.onConfig?.(makeConfig(false));
      expect(pendingRafs.size).toBe(1);

      ac.abort();
      expect(pendingRafs.size).toBe(0);
      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
    } finally {
      ac.abort();
      hStream.dispose();
    }
  });
});
