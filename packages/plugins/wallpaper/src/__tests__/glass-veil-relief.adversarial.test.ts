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
import type { ApogeeConfig, WallpaperSource, WallpaperStatus } from '@apogee/protocol';
import wallpaperPlugin from '../index';

const STAGE_ID = 'apogee-bg-stage';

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
      readabilityVeil: overrides?.readabilityVeil ?? 0,
      glassVeilRelief: overrides?.glassVeilRelief ?? 0,
      pixelated: overrides?.pixelated ?? false,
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
      enabled: false,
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

function createHarness(initialConfig: ApogeeConfig, initialStatus: WallpaperStatus) {
  let config = initialConfig;
  let status = initialStatus;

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

  const ctx: PluginContext = {
    host,
    domHub,
    lifecycle,
    fontLoader,
    perf,
    rpc,
    surfaceRole: 'primary',
    getConfig: () => config,
    patchConfig: vi.fn(),
    getCapabilities: () => null,
    getWallpaperStatus: () => status,
    getAdaptivePalette: () => null,
    getTelemetry: () => null,
    getActivePlugins: () => ['wallpaper'],
    getDiagnostics: () => host.inspectDiagnostics('primary'),
    onStateChange: () => {},
  };

  return {
    ctx,
    setConfig(next: ApogeeConfig) {
      config = next;
    },
    setStatus(next: WallpaperStatus) {
      status = next;
    },
    dispose() {
      lifecycle.dispose();
      domHub.dispose();
      perf.dispose();
      fontLoader.dispose();
    },
  };
}

describe('Adversarial: Wallpaper Plugin glassVeilRelief Stage Attributes & Zero-Recreated Media', () => {
  const controllers: AbortController[] = [];
  const harnesses: Array<ReturnType<typeof createHarness>> = [];
  let raf: ReturnType<typeof installManualRaf> | null = null;
  let origPlay: typeof HTMLMediaElement.prototype.play;
  let origPause: typeof HTMLMediaElement.prototype.pause;
  let origLoad: typeof HTMLMediaElement.prototype.load;

  beforeEach(() => {
    document.body.replaceChildren();
    document.head.replaceChildren();
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 720 });
    raf = installManualRaf();
    origPlay = HTMLMediaElement.prototype.play;
    origPause = HTMLMediaElement.prototype.pause;
    origLoad = HTMLMediaElement.prototype.load;
    HTMLMediaElement.prototype.play = vi.fn(() => Promise.resolve());
    HTMLMediaElement.prototype.pause = vi.fn();
    HTMLMediaElement.prototype.load = vi.fn();
  });

  afterEach(() => {
    for (const ac of controllers.splice(0)) ac.abort();
    for (const h of harnesses.splice(0)) h.dispose();
    raf?.restore();
    raf = null;
    HTMLMediaElement.prototype.play = origPlay;
    HTMLMediaElement.prototype.pause = origPause;
    HTMLMediaElement.prototype.load = origLoad;
    vi.restoreAllMocks();
    document.body.replaceChildren();
    document.head.replaceChildren();
  });

  it('stamps both stage opacity attributes across static-image, video-loop, wallpaper-engine-baked, aurora-ripple, and none while locking media .style.opacity to 1 - readabilityVeil', () => {
    const mediaCases: ReadonlyArray<{
      label: string;
      source: WallpaperSource;
      status: WallpaperStatus;
      readabilityVeil: number;
      glassVeilRelief: number;
      expectedTag: 'IMG' | 'VIDEO';
      expectedOpacity: string;
      expectedGlassOpacity: string;
    }> = [
      {
        label: 'static-image',
        source: { kind: 'static-image', path: 'C:\\Walls\\hero.avif' },
        status: {
          workerRunning: false,
          paused: false,
          activeFps: 0,
          mediaUrl: '/media/file?p=hero.avif',
          backend: 'static-image',
          lastError: null,
        },
        readabilityVeil: 0.65,
        glassVeilRelief: 0.35,
        expectedTag: 'IMG',
        expectedOpacity: '0.35',
        expectedGlassOpacity: '0.7',
      },
      {
        label: 'video-loop',
        source: { kind: 'video-loop', path: 'D:\\Clips\\loop.mp4' },
        status: {
          workerRunning: true,
          paused: false,
          activeFps: 30,
          mediaUrl: '/media/file?p=loop.mp4',
          backend: 'video-loop',
          lastError: null,
        },
        readabilityVeil: 0.6,
        glassVeilRelief: 0.25,
        expectedTag: 'VIDEO',
        expectedOpacity: '0.4',
        expectedGlassOpacity: '0.65',
      },
      {
        label: 'wallpaper-engine-baked',
        source: {
          kind: 'wallpaper-engine-baked',
          workshop_id: '2918341201',
          baked_video_path: 'D:\\WE\\baked.mp4',
        },
        status: {
          workerRunning: true,
          paused: false,
          activeFps: 30,
          mediaUrl: '/media/file?p=baked.mp4',
          backend: 'wallpaper-engine-baked',
          lastError: null,
        },
        readabilityVeil: 0.8,
        glassVeilRelief: 0.5,
        expectedTag: 'VIDEO',
        expectedOpacity: '0.2',
        expectedGlassOpacity: '0.7',
      },
      {
        label: 'static-image relief > veil zero-floor',
        source: { kind: 'static-image', path: 'C:\\Walls\\hero.avif' },
        status: {
          workerRunning: false,
          paused: false,
          activeFps: 0,
          mediaUrl: '/media/file?p=hero.avif',
          backend: 'static-image',
          lastError: null,
        },
        readabilityVeil: 0.2,
        glassVeilRelief: 0.5,
        expectedTag: 'IMG',
        expectedOpacity: '0.8',
        expectedGlassOpacity: '1',
      },
    ];

    for (const tc of mediaCases) {
      document.body.replaceChildren();
      const cfg = makeConfig({
        source: tc.source,
        readabilityVeil: tc.readabilityVeil,
        glassVeilRelief: tc.glassVeilRelief,
      });
      const h = createHarness(cfg, tc.status);
      harnesses.push(h);
      const ac = new AbortController();
      controllers.push(ac);

      wallpaperPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      const stage = document.getElementById(STAGE_ID)!;
      expect(stage, tc.label).not.toBeNull();
      expect(stage.style.opacity, tc.label).toBe('1');
      expect(stage.getAttribute('data-apogee-stage-opacity'), tc.label).toBe(tc.expectedOpacity);
      expect(stage.getAttribute('data-apogee-stage-glass-opacity'), tc.label).toBe(
        tc.expectedGlassOpacity
      );

      const mediaChild = stage.firstElementChild as HTMLImageElement | HTMLVideoElement | null;
      expect(mediaChild, tc.label).not.toBeNull();
      expect(mediaChild!.tagName, tc.label).toBe(tc.expectedTag);
      // Bare Plane-0 media opacity MUST stay strictly 1 - readabilityVeil, never brightened by glassVeilRelief
      expect(mediaChild!.style.opacity, tc.label).toBe(tc.expectedOpacity);

      ac.abort();
      expect(document.getElementById(STAGE_ID)).toBeNull();
    }

    // Non-media stages (aurora-ripple & none) MUST ALWAYS stamp "1" for both attributes
    for (const nonMediaSource of [{ kind: 'aurora-ripple' }, { kind: 'none' }] as const) {
      document.body.replaceChildren();
      const cfg = makeConfig({
        source: nonMediaSource,
        readabilityVeil: 0.75,
        glassVeilRelief: 0.4,
      });
      const h = createHarness(cfg, {
        workerRunning: false,
        paused: true,
        activeFps: 0,
        mediaUrl: null,
        backend: 'off',
        lastError: null,
      });
      harnesses.push(h);
      const ac = new AbortController();
      controllers.push(ac);

      wallpaperPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      const stage = document.getElementById(STAGE_ID)!;
      expect(stage.getAttribute('data-apogee-stage-opacity'), nonMediaSource.kind).toBe('1');
      expect(stage.getAttribute('data-apogee-stage-glass-opacity'), nonMediaSource.kind).toBe('1');
      ac.abort();
    }
  });

  it('re-emits apogee:stage-frame WITHOUT destroying or recreating live <img> when updating ONLY glassVeilRelief', () => {
    const initialCfg = makeConfig({
      source: { kind: 'static-image', path: 'C:\\Walls\\hero.avif' },
      readabilityVeil: 0.65,
      glassVeilRelief: 0.0,
    });
    const status: WallpaperStatus = {
      workerRunning: false,
      paused: false,
      activeFps: 0,
      mediaUrl: '/media/file?p=hero.avif',
      backend: 'static-image',
      lastError: null,
    };

    const h = createHarness(initialCfg, status);
    harnesses.push(h);
    const ac = new AbortController();
    controllers.push(ac);

    let stageFrames = 0;
    document.addEventListener(
      'apogee:stage-frame',
      () => {
        stageFrames += 1;
      },
      { signal: ac.signal }
    );

    wallpaperPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    const stage = document.getElementById(STAGE_ID)!;
    const imgBefore = stage.querySelector('img');
    expect(imgBefore).not.toBeNull();
    expect(stage.getAttribute('data-apogee-stage-opacity')).toBe('0.35');
    expect(stage.getAttribute('data-apogee-stage-glass-opacity')).toBe('0.35');
    expect(imgBefore!.style.opacity).toBe('0.35');

    const framesBefore = stageFrames;

    // Update ONLY glassVeilRelief: 0.0 -> 0.35
    const nextCfg: ApogeeConfig = {
      ...initialCfg,
      wallpaper: { ...initialCfg.wallpaper, glassVeilRelief: 0.35 },
    };
    h.setConfig(nextCfg);
    wallpaperPlugin.onConfig?.(nextCfg);
    raf!.flushAll();

    const imgAfter = stage.querySelector('img');
    expect(imgAfter).toBe(imgBefore); // Exact same live DOM node — zero teardown/recreate!
    expect(stage.getAttribute('data-apogee-stage-opacity')).toBe('0.35');
    expect(stage.getAttribute('data-apogee-stage-glass-opacity')).toBe('0.7');
    expect(imgAfter!.style.opacity).toBe('0.35'); // Strictly 1 - readabilityVeil!
    expect(stageFrames).toBe(framesBefore + 1);

    // Update glassVeilRelief again: 0.35 -> 0.50
    const nextCfg2: ApogeeConfig = {
      ...nextCfg,
      wallpaper: { ...nextCfg.wallpaper, glassVeilRelief: 0.5 },
    };
    h.setConfig(nextCfg2);
    wallpaperPlugin.onConfig?.(nextCfg2);
    raf!.flushAll();

    expect(stage.querySelector('img')).toBe(imgBefore);
    expect(stage.getAttribute('data-apogee-stage-opacity')).toBe('0.35');
    expect(stage.getAttribute('data-apogee-stage-glass-opacity')).toBe('0.85');
    expect(imgBefore!.style.opacity).toBe('0.35');
    expect(stageFrames).toBe(framesBefore + 2);
  });

  it('re-emits apogee:stage-frame WITHOUT destroying or recreating live <video> (or calling load()) on video-loop & wallpaper-engine-baked relief-only updates', () => {
    const videoSources: ReadonlyArray<{ source: WallpaperSource; backend: string }> = [
      {
        source: { kind: 'video-loop', path: 'D:\\Clips\\loop.mp4' },
        backend: 'video-loop',
      },
      {
        source: {
          kind: 'wallpaper-engine-baked',
          workshop_id: '2918341201',
          baked_video_path: 'D:\\WE\\baked.mp4',
        },
        backend: 'wallpaper-engine-baked',
      },
    ];

    for (const entry of videoSources) {
      document.body.replaceChildren();
      const loadSpy = vi.fn();
      HTMLMediaElement.prototype.load = loadSpy;

      const initialCfg = makeConfig({
        source: entry.source,
        readabilityVeil: 0.7,
        glassVeilRelief: 0.1,
      });
      const status: WallpaperStatus = {
        workerRunning: true,
        paused: false,
        activeFps: 30,
        mediaUrl: '/media/file?p=clip.mp4',
        backend: entry.backend,
        lastError: null,
      };

      const h = createHarness(initialCfg, status);
      harnesses.push(h);
      const ac = new AbortController();
      controllers.push(ac);

      let stageFrames = 0;
      document.addEventListener(
        'apogee:stage-frame',
        () => {
          stageFrames += 1;
        },
        { signal: ac.signal }
      );

      wallpaperPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      const stage = document.getElementById(STAGE_ID)!;
      const videoBefore = stage.querySelector('video');
      expect(videoBefore, entry.backend).not.toBeNull();
      expect(stage.getAttribute('data-apogee-stage-opacity')).toBe('0.3');
      expect(stage.getAttribute('data-apogee-stage-glass-opacity')).toBe('0.4');
      expect(videoBefore!.style.opacity).toBe('0.3');

      loadSpy.mockClear();
      const framesBefore = stageFrames;

      // Update ONLY glassVeilRelief: 0.10 -> 0.45
      const nextCfg: ApogeeConfig = {
        ...initialCfg,
        wallpaper: { ...initialCfg.wallpaper, glassVeilRelief: 0.45 },
      };
      h.setConfig(nextCfg);
      wallpaperPlugin.onConfig?.(nextCfg);
      raf!.flushAll();

      const videoAfter = stage.querySelector('video');
      expect(videoAfter, entry.backend).toBe(videoBefore);
      expect(loadSpy).not.toHaveBeenCalled();
      expect(stage.getAttribute('data-apogee-stage-opacity')).toBe('0.3');
      expect(stage.getAttribute('data-apogee-stage-glass-opacity')).toBe('0.75');
      expect(videoAfter!.style.opacity).toBe('0.3');
      expect(stageFrames).toBe(framesBefore + 1);

      ac.abort();
    }
  });
});
