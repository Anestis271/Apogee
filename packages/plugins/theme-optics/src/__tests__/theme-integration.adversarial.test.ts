import fs from 'node:fs';
import path from 'node:path';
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
  SurfaceRole,
  WallpaperSource,
  WallpaperStatus,
} from '@apogee/protocol';
import {
  COLOR_THEME_PRESET_ORDER,
  clearSoftGlassModuleCaches,
  getSharedSoftGlassEngine,
  getSharedSoftGlassRefCount,
  releaseSharedSoftGlassEngine,
  resolveColorTheme,
} from '@apogee/soft-glass';
import themeOpticsPlugin from '../index';
import wallpaperPlugin from '../../../wallpaper/src/index';
import consolePlugin, { buildDefaultConfigResetPatch } from '../../../console/src/index';
import { getConsoleMessages } from '../../../console/src/i18n';

const REAL_THEME_CSS = fs.readFileSync(path.resolve(import.meta.dirname, '../theme.css'), 'utf8');
const STAGE_ID = 'apogee-bg-stage';
const CONSOLE_HOST_ID = 'apogee-console-host';

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function makeConfig(overrides?: {
  theme?: Partial<ApogeeConfig['theme']>;
  softGlass?: Partial<ApogeeConfig['softGlass']>;
  typography?: Partial<ApogeeConfig['typography']>;
  wallpaper?: Partial<ApogeeConfig['wallpaper']>;
  i18n?: Partial<ApogeeConfig['i18n']>;
}): ApogeeConfig {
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
      ...overrides?.theme,
    },
    softGlass: {
      masterIntensity: 1.65,
      pureWhiteLight: false,
      ...overrides?.softGlass,
    },
    typography: {
      preferVfCjk: true,
      useLocalFonts: false,
      monoFamily: 'Maple Mono',
      ...overrides?.typography,
    },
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
      ...overrides?.wallpaper,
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
      localizeSwarm: false,
      ...overrides?.i18n,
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

function makeWallpaperStatus(overrides?: Partial<WallpaperStatus>): WallpaperStatus {
  return {
    workerRunning: false,
    paused: false,
    activeFps: 60,
    mediaUrl: null,
    backend: 'off',
    lastError: null,
    ...overrides,
  };
}

function installManualRaf(initialNow = 1000) {
  const origRaf = globalThis.requestAnimationFrame;
  const origCaf = globalThis.cancelAnimationFrame;
  let nextId = 1;
  let now = initialNow;
  const callbacks = new Map<number, FrameRequestCallback>();

  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    const id = nextId++;
    callbacks.set(id, cb);
    return id;
  }) as typeof requestAnimationFrame;

  globalThis.cancelAnimationFrame = ((id: number) => {
    callbacks.delete(id);
  }) as typeof cancelAnimationFrame;

  const flushNext = (stepMs = 16): number => {
    if (callbacks.size === 0) return 0;
    now += stepMs;
    const batch = Array.from(callbacks.entries());
    callbacks.clear();
    for (const [, cb] of batch) {
      cb(now);
    }
    return batch.length;
  };

  return {
    pendingCount: () => callbacks.size,
    flushNext,
    flushAll(maxSteps = 12, stepMs = 16): number {
      let total = 0;
      for (let i = 0; i < maxSteps && callbacks.size > 0; i += 1) {
        total += flushNext(stepMs);
      }
      return total;
    },
    restore() {
      callbacks.clear();
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCaf;
    },
  };
}

async function flushDomAndRaf(raf: ReturnType<typeof installManualRaf>): Promise<void> {
  await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
  raf.flushAll();
  await Promise.resolve();
  raf.flushAll();
}

function setViewportSize(width: number, height: number): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
  Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: width });
  Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: height });
}

interface AuroraCanvasSpy {
  readonly drawnSpectra: number[][];
  readonly drawCount: () => number;
  clearSnapshots(): void;
  restore(): void;
}

function installAuroraWebGL2Spy(): AuroraCanvasSpy {
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
  const drawnSpectra: number[][] = [];
  let drawCalls = 0;

  HTMLCanvasElement.prototype.toDataURL = vi.fn(() => 'data:image/png;base64,AA==');

  HTMLCanvasElement.prototype.getContext = vi.fn(function (
    this: HTMLCanvasElement,
    type: string
  ) {
    if (type === '2d') {
      return {
        canvas: this,
        clearRect: vi.fn(),
        fillRect: vi.fn(),
        fillText: vi.fn(),
        measureText: vi.fn(() => ({ width: 7 })),
        createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
        createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
        save: vi.fn(),
        restore: vi.fn(),
        scale: vi.fn(),
        translate: vi.fn(),
        setTransform: vi.fn(),
        beginPath: vi.fn(),
        arc: vi.fn(),
        fill: vi.fn(),
        drawImage: vi.fn(),
        createImageData: vi.fn((w: number, h: number) => ({
          width: w,
          height: h,
          data: new Uint8ClampedArray(Math.max(0, w * h * 4)),
        })),
        putImageData: vi.fn(),
      } as unknown as CanvasRenderingContext2D;
    }
    if (type !== 'webgl2') return null;

    let nextId = 1;
    const locNames = new Map<object, string>();
    let lastSpectrum: number[] | null = null;

    const gl: Record<string, unknown> = {
      canvas: this,
      VERTEX_SHADER: 0x8b31,
      FRAGMENT_SHADER: 0x8b30,
      COMPILE_STATUS: 0x8b81,
      LINK_STATUS: 0x8b82,
      ARRAY_BUFFER: 0x8892,
      STATIC_DRAW: 0x88e4,
      FLOAT: 0x1406,
      UNSIGNED_BYTE: 0x1401,
      RGBA: 0x1908,
      RGBA8: 0x8058,
      TEXTURE_2D: 0x0de1,
      TEXTURE_MIN_FILTER: 0x2801,
      TEXTURE_MAG_FILTER: 0x2800,
      TEXTURE_WRAP_S: 0x2802,
      TEXTURE_WRAP_T: 0x2803,
      NEAREST: 0x2600,
      LINEAR: 0x2601,
      REPEAT: 0x2901,
      CLAMP_TO_EDGE: 0x812f,
      UNPACK_FLIP_Y_WEBGL: 0x9240,
      UNPACK_ALIGNMENT: 0x0cf5,
      TEXTURE0: 0x84c0,
      TEXTURE1: 0x84c1,
      TEXTURE2: 0x84c2,
      TEXTURE3: 0x84c3,
      TEXTURE4: 0x84c4,
      FRAMEBUFFER: 0x8d40,
      COLOR_ATTACHMENT0: 0x8ce0,
      FRAMEBUFFER_COMPLETE: 0x8cd5,
      SCISSOR_TEST: 0x0c11,
      COLOR_BUFFER_BIT: 0x4000,
      BLEND: 0x0be2,
      ZERO: 0,
      ONE: 1,
      SRC_ALPHA: 0x0302,
      ONE_MINUS_SRC_ALPHA: 0x0303,
      TRIANGLE_STRIP: 0x0005,
      TRIANGLES: 0x0004,
      MAX_TEXTURE_SIZE: 0x0d33,

      isContextLost: vi.fn(() => false),
      getExtension: vi.fn((name: string) =>
        name === 'WEBGL_lose_context' ? { loseContext: vi.fn() } : null
      ),
      getParameter: vi.fn((p: number) => (p === 0x0d33 ? 4096 : 16)),
      createShader: vi.fn(() => ({ id: nextId++ })),
      shaderSource: vi.fn(),
      compileShader: vi.fn(),
      getShaderParameter: vi.fn(() => true),
      getShaderInfoLog: vi.fn(() => ''),
      deleteShader: vi.fn(),
      createProgram: vi.fn(() => ({ id: nextId++ })),
      attachShader: vi.fn(),
      bindAttribLocation: vi.fn(),
      linkProgram: vi.fn(),
      getProgramParameter: vi.fn(() => true),
      getProgramInfoLog: vi.fn(() => ''),
      deleteProgram: vi.fn(),
      useProgram: vi.fn(),
      createVertexArray: vi.fn(() => ({ id: nextId++ })),
      bindVertexArray: vi.fn(),
      deleteVertexArray: vi.fn(),
      createBuffer: vi.fn(() => ({ id: nextId++ })),
      bindBuffer: vi.fn(),
      bufferData: vi.fn(),
      deleteBuffer: vi.fn(),
      getAttribLocation: vi.fn(() => 0),
      enableVertexAttribArray: vi.fn(),
      vertexAttribPointer: vi.fn(),
      createTexture: vi.fn(() => ({ id: nextId++ })),
      bindTexture: vi.fn(),
      deleteTexture: vi.fn(),
      texParameteri: vi.fn(),
      pixelStorei: vi.fn(),
      activeTexture: vi.fn(),
      texImage2D: vi.fn(),
      texSubImage2D: vi.fn(),
      createFramebuffer: vi.fn(() => ({ id: nextId++ })),
      bindFramebuffer: vi.fn(),
      framebufferTexture2D: vi.fn(),
      checkFramebufferStatus: vi.fn(() => 0x8cd5),
      deleteFramebuffer: vi.fn(),
      getUniformLocation: vi.fn((_prog: object, name: string) => {
        const loc = { id: nextId++, name };
        locNames.set(loc, name);
        return loc;
      }),
      uniform1i: vi.fn(),
      uniform1f: vi.fn(),
      uniform2f: vi.fn(),
      uniform3f: vi.fn(),
      uniform3fv: vi.fn((loc: object | null, arr: Float32Array | number[]) => {
        const name = loc ? locNames.get(loc) : undefined;
        if (name && name.startsWith('uSpectrum')) {
          lastSpectrum = Array.from(arr);
        }
      }),
      uniform4f: vi.fn(),
      uniform4fv: vi.fn(),
      uniform1fv: vi.fn(),
      viewport: vi.fn(),
      enable: vi.fn(),
      disable: vi.fn(),
      scissor: vi.fn(),
      blendFunc: vi.fn(),
      blendFuncSeparate: vi.fn(),
      clearColor: vi.fn(),
      clear: vi.fn(),
      drawArrays: vi.fn(() => {
        drawCalls += 1;
        if (lastSpectrum) {
          drawnSpectra.push([...lastSpectrum]);
        }
      }),
    };

    return gl as unknown as WebGL2RenderingContext;
  }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

  return {
    drawnSpectra,
    drawCount: () => drawCalls,
    clearSnapshots() {
      drawnSpectra.length = 0;
      drawCalls = 0;
    },
    restore() {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      HTMLCanvasElement.prototype.toDataURL = origToDataURL;
    },
  };
}

function createPluginHarness(opts?: {
  config?: ApogeeConfig;
  status?: WallpaperStatus;
  surfaceRole?: SurfaceRole;
  hostLocale?: HostLocaleState;
}) {
  let config = opts?.config ?? makeConfig();
  let status = opts?.status ?? makeWallpaperStatus();
  let adaptive: AdaptivePalette | null = null;
  let hostLocaleState = opts?.hostLocale;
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
    surfaceRole: opts?.surfaceRole ?? 'primary',
    locale: HOST_LOCALE_API,
    getConfig: () => config,
    patchConfig,
    getCapabilities: () => null,
    getWallpaperStatus: () => status,
    getAdaptivePalette: () => adaptive,
    getTelemetry: () => null,
    ...(hostLocaleState ? { getHostLocale: () => hostLocaleState! } : {}),
    getActivePlugins: () => ['theme-optics', 'wallpaper', 'console'],
    getDiagnostics: () => host.inspectDiagnostics(opts?.surfaceRole ?? 'primary'),
    onStateChange: (fn, signal) => {
      stateListeners.add(fn);
      signal.addEventListener('abort', () => stateListeners.delete(fn), { once: true });
    },
  };

  return {
    ctx,
    host,
    domHub,
    perf,
    patchConfig,
    getConfig: () => config,
    setConfig(next: ApogeeConfig) {
      config = next;
    },
    setStatus(next: WallpaperStatus) {
      status = next;
    },
    setAdaptive(next: AdaptivePalette | null) {
      adaptive = next;
    },
    setHostLocale(next: HostLocaleState) {
      hostLocaleState = next;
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

describe('Adversarial Plugin Integration: wallpaper, theme-optics & console (/theme FollowHost, Veil & Pixelated)', () => {
  const controllers: AbortController[] = [];
  const harnesses: Array<ReturnType<typeof createPluginHarness>> = [];
  let raf: ReturnType<typeof installManualRaf> | null = null;
  let canvasSpy: AuroraCanvasSpy | null = null;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    for (const attr of Array.from(document.documentElement.attributes)) {
      document.documentElement.removeAttribute(attr.name);
    }
    document.body.removeAttribute('data-agy-home-glow');
    document.body.className = '';
    setViewportSize(1280, 720);
    raf = installManualRaf();
    canvasSpy = installAuroraWebGL2Spy();
  });

  afterEach(() => {
    for (const ac of controllers.splice(0)) ac.abort();
    for (const h of harnesses.splice(0)) h.dispose();
    while (getSharedSoftGlassRefCount(document) > 0) {
      releaseSharedSoftGlassEngine(document);
    }
    clearSoftGlassModuleCaches();
    canvasSpy?.restore();
    canvasSpy = null;
    raf?.restore();
    raf = null;
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
    for (const attr of Array.from(document.documentElement.attributes)) {
      document.documentElement.removeAttribute(attr.name);
    }
    document.body.removeAttribute('data-agy-home-glow');
    document.body.className = '';
  });

  // ============================================================================
  // 1. wallpaper plugin
  // ============================================================================
  describe('1. wallpaper plugin: Readability Veil, Pixelated Rendering & FollowHost live refresh', () => {
    it('media stages set zone-b backgroundColor, effective opacity, data-apogee-stage-opacity, and pixelated rendering (cleaning up on disable/aurora/none)', () => {
      const cfg = makeConfig({
        wallpaper: {
          source: { kind: 'static-image', path: 'C:\\pixel-art.png' },
          readabilityVeil: 0.35,
          pixelated: true,
        },
      });
      const status = makeWallpaperStatus({
        workerRunning: true,
        mediaUrl: '/media/file?path=pixel-art.png',
        backend: 'static-image',
      });

      const h = createPluginHarness({ config: cfg, status });
      harnesses.push(h);
      const ac = new AbortController();
      controllers.push(ac);

      wallpaperPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      const stage = document.getElementById(STAGE_ID)!;
      expect(stage).not.toBeNull();
      expect(stage.style.backgroundColor).toBe('var(--apogee-zone-b)');
      expect(stage.getAttribute('data-apogee-stage-opacity')).toBe('0.65');
      expect(stage.getAttribute('data-apogee-stage-pixelated')).toBe('1');

      const img = stage.querySelector('img')!;
      expect(img).not.toBeNull();
      expect(img.style.opacity).toBe('0.65');
      expect(img.style.imageRendering).toBe('pixelated');

      // Live toggle pixelated off and update readabilityVeil without recreating <img>
      const stageFrameSpy = vi.fn();
      stage.addEventListener('apogee:stage-frame', stageFrameSpy);

      const nextCfg = makeConfig({
        wallpaper: {
          source: { kind: 'static-image', path: 'C:\\pixel-art.png' },
          readabilityVeil: 0.7,
          pixelated: false,
        },
      });
      h.setConfig(nextCfg);
      wallpaperPlugin.onConfig?.(nextCfg);
      raf!.flushAll();

      expect(stage.querySelector('img')).toBe(img);
      expect(stage.getAttribute('data-apogee-stage-opacity')).toBe('0.3');
      expect(img.style.opacity).toBe('0.3');
      expect(stage.hasAttribute('data-apogee-stage-pixelated')).toBe(false);
      expect(img.style.imageRendering).toBe('');
      expect(stageFrameSpy).toHaveBeenCalled();

      // Switch to video-loop with pixelated=true and veil clamped above 0.85
      const videoCfg = makeConfig({
        wallpaper: {
          source: { kind: 'video-loop', path: 'C:\\pixel.mp4' },
          readabilityVeil: 0.99,
          pixelated: true,
        },
      });
      const videoStatus = makeWallpaperStatus({
        workerRunning: true,
        mediaUrl: '/media/file?path=pixel.mp4',
        backend: 'video-loop',
      });
      h.setConfig(videoCfg);
      h.setStatus(videoStatus);
      wallpaperPlugin.onWallpaperStatus?.(videoStatus);
      wallpaperPlugin.onConfig?.(videoCfg);
      raf!.flushAll();

      const video = stage.querySelector('video')!;
      expect(video).not.toBeNull();
      expect(stage.style.backgroundColor).toBe('var(--apogee-zone-b)');
      expect(stage.getAttribute('data-apogee-stage-opacity')).toBe('0.15');
      expect(video.style.opacity).toBe('0.15');
      expect(stage.getAttribute('data-apogee-stage-pixelated')).toBe('1');
      expect(video.style.imageRendering).toBe('pixelated');

      // Switch to aurora-ripple -> clears pixelated, clears veil backgroundColor, opacity becomes 1
      const auroraCfg = makeConfig({
        wallpaper: {
          source: { kind: 'aurora-ripple' },
          readabilityVeil: 0.8,
          pixelated: true,
        },
      });
      h.setConfig(auroraCfg);
      wallpaperPlugin.onConfig?.(auroraCfg);
      raf!.flushAll();

      expect(stage.style.backgroundColor).toBe('');
      expect(stage.getAttribute('data-apogee-stage-opacity')).toBe('1');
      expect(stage.hasAttribute('data-apogee-stage-pixelated')).toBe(false);
      expect(stage.querySelector('canvas')).not.toBeNull();

      // Switch to none -> clears everything
      const noneCfg = makeConfig({
        wallpaper: {
          source: { kind: 'none' },
          readabilityVeil: 0.8,
          pixelated: true,
        },
      });
      h.setConfig(noneCfg);
      wallpaperPlugin.onConfig?.(noneCfg);
      raf!.flushAll();

      expect(stage.style.backgroundColor).toBe('');
      expect(stage.getAttribute('data-apogee-stage-opacity')).toBe('1');
      expect(stage.hasAttribute('data-apogee-stage-pixelated')).toBe(false);
      expect(stage.children.length).toBe(0);
    });

    it('aurora-ripple live-refreshes colors when html[style] mutates in follow-host mode and skips redundant refreshes in preset mode', async () => {
      document.documentElement.classList.add('dark');
      document.documentElement.style.setProperty('--primary', '#ff2222');

      const followHostCfg = makeConfig({
        theme: {
          colorScheme: { mode: 'follow-host', preset: 'prism' },
          motion: 'reduced', // static frame so draws happen strictly on config/theme refresh
        },
        wallpaper: {
          source: { kind: 'aurora-ripple' },
          readabilityVeil: 0.85,
        },
      });

      const h = createPluginHarness({ config: followHostCfg });
      harnesses.push(h);
      const ac = new AbortController();
      controllers.push(ac);

      wallpaperPlugin.mount(h.ctx, ac.signal);
      await flushDomAndRaf(raf!);

      expect(canvasSpy!.drawnSpectra.length).toBeGreaterThan(0);
      const redSpectrum = [...canvasSpy!.drawnSpectra[canvasSpy!.drawnSpectra.length - 1]];

      // Mutate html[style] --primary in follow-host mode -> AuroraRipple MUST refresh spectrum
      canvasSpy!.clearSnapshots();
      document.documentElement.style.setProperty('--primary', '#00d97e');
      await flushDomAndRaf(raf!);

      expect(canvasSpy!.drawnSpectra.length).toBeGreaterThan(0);
      const greenSpectrum = [...canvasSpy!.drawnSpectra[canvasSpy!.drawnSpectra.length - 1]];
      expect(greenSpectrum).not.toEqual(redSpectrum);

      // Switch to preset mode (motion: 'reduced') -> html[style] mutations MUST be skipped (0 redundant redraws)
      const presetCfg = makeConfig({
        theme: {
          colorScheme: { mode: 'preset', preset: 'cobalt' },
          motion: 'reduced',
        },
        wallpaper: {
          source: { kind: 'aurora-ripple' },
        },
      });
      h.setConfig(presetCfg);
      wallpaperPlugin.onConfig?.(presetCfg);
      await flushDomAndRaf(raf!);

      canvasSpy!.clearSnapshots();
      document.documentElement.style.setProperty('--primary', '#ffaa00');
      document.documentElement.style.setProperty('--apogee-unrelated', '1');
      await flushDomAndRaf(raf!);

      expect(canvasSpy!.drawCount()).toBe(0);
    });
  });

  // ============================================================================
  // 2. theme-optics plugin + theme.css
  // ============================================================================
  describe('2. theme-optics: Accent Sovereignty, Semantic Vars, /theme Suppression & Live FollowHost Hot-Retheme', () => {
    it('theme.css scopes ALL !important --primary/--primary-foreground/--cta/--ring/--link overrides strictly under :root[data-apogee-active=1][data-apogee-override-accent=1]', () => {
      const stripped = stripCssComments(REAL_THEME_CSS);
      const blockRe = /([^{}]+)\{([^{}]*)\}/g;
      const guardedProps = [
        '--primary',
        '--primary-foreground',
        '--cta',
        '--cta-foreground',
        '--ring',
        '--link',
      ];

      let foundOverrideBlock = false;
      for (const m of stripped.matchAll(blockRe)) {
        const selector = m[1].trim();
        const body = m[2];
        for (const prop of guardedProps) {
          const declRe = new RegExp(`(?:^|;)\\s*${prop}\\s*:[^;]*!important`, 'i');
          if (declRe.test(body)) {
            foundOverrideBlock = true;
            expect(
              selector,
              `!important ${prop} must be gated by [data-apogee-override-accent='1']`
            ).toContain(":root[data-apogee-active='1'][data-apogee-override-accent='1']");
          }
        }
      }
      expect(foundOverrideBlock).toBe(true);
    });

    it('gates data-apogee-override-accent="1" strictly to (Stage !== none AND source !== follow-host), writes semantic vars, and clears all on abort()', () => {
      const cfg = makeConfig({
        theme: { colorScheme: { mode: 'preset', preset: 'aurora' } },
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = createPluginHarness({ config: cfg });
      harnesses.push(h);
      const ac = new AbortController();
      controllers.push(ac);

      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      const root = document.documentElement;
      expect(root.getAttribute('data-apogee-active')).toBe('1');
      expect(root.getAttribute('data-apogee-override-accent')).toBe('1');

      const semanticProps = [
        '--apogee-success',
        '--apogee-warning',
        '--apogee-error',
        '--apogee-link',
        '--apogee-code-fg',
      ] as const;
      for (const prop of semanticProps) {
        expect(root.style.getPropertyValue(prop).trim(), `${prop} written on mount`).toMatch(
          /^#[0-9a-f]{6}$/
        );
      }

      // Switch to follow-host while Stage is still active -> override-accent MUST be removed
      const followHostCfg = makeConfig({
        theme: { colorScheme: { mode: 'follow-host', preset: 'aurora' } },
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      h.setConfig(followHostCfg);
      themeOpticsPlugin.onConfig?.(followHostCfg);
      raf!.flushAll();
      expect(root.hasAttribute('data-apogee-override-accent')).toBe(false);

      // Switch back to preset with active Stage -> restored
      h.setConfig(cfg);
      themeOpticsPlugin.onConfig?.(cfg);
      raf!.flushAll();
      expect(root.getAttribute('data-apogee-override-accent')).toBe('1');

      // Switch Stage to none (still preset mode) -> override-accent MUST be removed
      const noneStageCfg = makeConfig({
        theme: { colorScheme: { mode: 'preset', preset: 'aurora' } },
        wallpaper: { source: { kind: 'none' } },
      });
      h.setConfig(noneStageCfg);
      themeOpticsPlugin.onConfig?.(noneStageCfg);
      raf!.flushAll();
      expect(root.hasAttribute('data-apogee-override-accent')).toBe(false);

      // Re-enable active stage, then abort -> override-accent & all semantic vars 100% cleared
      h.setConfig(cfg);
      themeOpticsPlugin.onConfig?.(cfg);
      raf!.flushAll();
      expect(root.getAttribute('data-apogee-override-accent')).toBe('1');

      ac.abort();
      expect(root.hasAttribute('data-apogee-override-accent')).toBe(false);
      expect(root.hasAttribute('data-apogee-active')).toBe(false);
      for (const prop of semanticProps) {
        expect(root.style.getPropertyValue(prop), `${prop} cleared on abort`).toBe('');
      }
    });

    it('stamps /theme wallpaper suppression attributes when Stage is active, removes 100% on Stage=none AND on abort(), and never touches owned nodes', () => {
      document.body.setAttribute('data-agy-home-glow', '');

      const homeWp = document.createElement('div');
      homeWp.setAttribute('data-plugin-theme-wallpaper', 'home');
      const chatWp = document.createElement('div');
      chatWp.setAttribute('data-plugin-theme-wallpaper', 'chat');
      const frostedPill = document.createElement('h1');
      frostedPill.className = 'home-greeting-title home-greeting-frosted';
      const homeSheet = document.createElement('div');
      homeSheet.className = 'agy-sheet';
      const agyHome = document.createElement('div');
      agyHome.className = 'agy-home';
      homeSheet.append(homeWp, frostedPill, agyHome);

      const chatSheet = document.createElement('div');
      chatSheet.className = 'agy-sheet';
      chatSheet.appendChild(chatWp);

      // Owned decoys must NEVER be touched
      const ownedBox = document.createElement('div');
      ownedBox.setAttribute('data-apogee-owned', '1');
      const ownedWp = document.createElement('div');
      ownedWp.setAttribute('data-plugin-theme-wallpaper', 'home');
      const ownedFrosted = document.createElement('div');
      ownedFrosted.className = 'home-greeting-title home-greeting-frosted';
      const ownedSheet = document.createElement('div');
      ownedSheet.className = 'agy-sheet';
      const ownedHome = document.createElement('div');
      ownedHome.className = 'agy-home';
      ownedSheet.append(ownedWp, ownedFrosted, ownedHome);
      ownedBox.appendChild(ownedSheet);

      document.body.append(homeSheet, chatSheet, ownedBox);

      const activeCfg = makeConfig({
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = createPluginHarness({ config: activeCfg });
      harnesses.push(h);
      const ac = new AbortController();
      controllers.push(ac);

      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      // Active Stage: host /theme targets suppressed
      expect(homeWp.getAttribute('data-apogee-host-wallpaper-hidden')).toBe('1');
      expect(chatWp.getAttribute('data-apogee-host-wallpaper-hidden')).toBe('1');
      expect(frostedPill.getAttribute('data-apogee-host-frosted-clear')).toBe('1');
      expect(homeSheet.getAttribute('data-apogee-host-home-glow-clear')).toBe('1');
      expect(chatSheet.hasAttribute('data-apogee-host-home-glow-clear')).toBe(false);

      // Owned nodes untouched
      expect(ownedWp.hasAttribute('data-apogee-host-wallpaper-hidden')).toBe(false);
      expect(ownedFrosted.hasAttribute('data-apogee-host-frosted-clear')).toBe(false);
      expect(ownedSheet.hasAttribute('data-apogee-host-home-glow-clear')).toBe(false);

      // Switch Stage -> none: 100% cleared with zero residue
      const noneCfg = makeConfig({ wallpaper: { source: { kind: 'none' } } });
      h.setConfig(noneCfg);
      themeOpticsPlugin.onConfig?.(noneCfg);
      raf!.flushAll();

      expect(homeWp.hasAttribute('data-apogee-host-wallpaper-hidden')).toBe(false);
      expect(chatWp.hasAttribute('data-apogee-host-wallpaper-hidden')).toBe(false);
      expect(frostedPill.hasAttribute('data-apogee-host-frosted-clear')).toBe(false);
      expect(homeSheet.hasAttribute('data-apogee-host-home-glow-clear')).toBe(false);

      // Re-activate Stage, then abort(): 100% cleared with zero residue
      h.setConfig(activeCfg);
      themeOpticsPlugin.onConfig?.(activeCfg);
      raf!.flushAll();
      expect(homeWp.getAttribute('data-apogee-host-wallpaper-hidden')).toBe('1');
      expect(frostedPill.getAttribute('data-apogee-host-frosted-clear')).toBe('1');
      expect(homeSheet.getAttribute('data-apogee-host-home-glow-clear')).toBe('1');

      ac.abort();
      expect(homeWp.hasAttribute('data-apogee-host-wallpaper-hidden')).toBe(false);
      expect(chatWp.hasAttribute('data-apogee-host-wallpaper-hidden')).toBe(false);
      expect(frostedPill.hasAttribute('data-apogee-host-frosted-clear')).toBe(false);
      expect(homeSheet.hasAttribute('data-apogee-host-home-glow-clear')).toBe(false);
    });

    it('live html[style] hot-retheme in follow-host mode updates root tokens and point-light stops immediately without dark/light change', async () => {
      document.documentElement.classList.add('dark');
      document.documentElement.style.setProperty('--background', '#101218');
      document.documentElement.style.setProperty('--primary', '#ff3355');

      const cfg = makeConfig({
        theme: { colorScheme: { mode: 'follow-host', preset: 'prism' } },
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = createPluginHarness({ config: cfg });
      harnesses.push(h);
      const ac = new AbortController();
      controllers.push(ac);

      const sharedEngine = getSharedSoftGlassEngine(document);
      const updatePointLightSpy = vi.spyOn(sharedEngine, 'updatePointLight');

      themeOpticsPlugin.mount(h.ctx, ac.signal);
      await flushDomAndRaf(raf!);

      const root = document.documentElement;
      expect(root.getAttribute('data-apogee-scheme')).toBe('dark');
      expect(root.getAttribute('data-apogee-color-theme')).toBe('follow-host');
      expect(root.style.getPropertyValue('--apogee-accent').trim()).toBe('#ff3355');
      const initialStops = Array.from({ length: 6 }, (_, i) =>
        root.style.getPropertyValue(`--apogee-light-stop-${i}`).trim()
      );

      updatePointLightSpy.mockClear();

      // Mutate ONLY --primary on html[style]; dark/light scheme stays 'dark'
      root.style.setProperty('--primary', '#10d998');
      await flushDomAndRaf(raf!);

      expect(root.getAttribute('data-apogee-scheme')).toBe('dark');
      expect(root.style.getPropertyValue('--apogee-accent').trim()).toBe('#10d998');
      const updatedStops = Array.from({ length: 6 }, (_, i) =>
        root.style.getPropertyValue(`--apogee-light-stop-${i}`).trim()
      );
      expect(updatedStops).not.toEqual(initialStops);

      // Shared SoftGlassEngine point-light stops updated with the new synthesized spectrum
      expect(updatePointLightSpy).toHaveBeenCalled();
      const lastPatch = updatePointLightSpy.mock.calls[updatePointLightSpy.mock.calls.length - 1]?.[0];
      expect(typeof lastPatch).toBe('object');
      if (lastPatch && typeof lastPatch === 'object') {
        expect(lastPatch.colorMode).toBe('sectoral');
        expect(lastPatch.sectorStops?.map((s) => s.color)).toEqual(updatedStops);
      }

      releaseSharedSoftGlassEngine(document);
    });
  });

  // ============================================================================
  // 3. console plugin
  // ============================================================================
  describe('3. console plugin: 8 Color Chips, FollowHost i18n/Live Swatch, Media-Only Veil/Pixelated & Reset', () => {
    function openConsoleDrawer(): ShadowRoot {
      const host = document.getElementById(CONSOLE_HOST_ID)!;
      expect(host).not.toBeNull();
      const sr = host.shadowRoot!;
      expect(sr).not.toBeNull();
      const trigger =
        (document.querySelector('[data-apogee-trigger="1"]') as HTMLButtonElement | null) ??
        (sr.querySelector('.ap-trigger') as HTMLButtonElement | null);
      expect(trigger).not.toBeNull();
      trigger!.click();
      raf!.flushAll();
      return sr;
    }

    function selectConsoleTab(sr: ShadowRoot, tabIndex: number): void {
      const tabs = sr.querySelectorAll<HTMLButtonElement>('[role="tab"]');
      expect(tabs.length).toBe(4);
      tabs[tabIndex].click();
      raf!.flushAll();
    }

    it('renders 8 color chips, preserves preset when clicking Follow Host, displays localized followHostHint in EN/zh-CN/zh-TW, and live-updates Follow Host swatch on html[style] mutation', async () => {
      document.documentElement.classList.add('dark');
      document.documentElement.style.setProperty('--primary', '#ff4466');

      const initialCfg = makeConfig({
        theme: { colorScheme: { mode: 'preset', preset: 'nebula' } },
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const enLocale: HostLocaleState = {
        effectiveLocale: 'en',
        uiLocale: 'en',
        officialEnabled: false,
        mode: 'off',
        supportedLocales: DEFAULT_SUPPORTED_HOST_LOCALES,
      };

      const h = createPluginHarness({ config: initialCfg, hostLocale: enLocale });
      harnesses.push(h);
      const ac = new AbortController();
      controllers.push(ac);

      consolePlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();
      const sr = openConsoleDrawer();

      // 8 chips: 6 presets + follow-host + follow-background
      const chips = Array.from(sr.querySelectorAll<HTMLButtonElement>('.ap-color-chip'));
      expect(chips).toHaveLength(8);
      const expectedIds = [...COLOR_THEME_PRESET_ORDER, 'follow-host', 'follow-background'];
      expect(chips.map((c) => c.getAttribute('data-apogee-color-option'))).toEqual(expectedIds);

      // Click Follow Host -> patches { mode: 'follow-host', preset: 'nebula' } preserving preset
      const followHostBtn = sr.querySelector<HTMLButtonElement>(
        '[data-apogee-color-option="follow-host"]'
      )!;
      expect(followHostBtn).not.toBeNull();

      const initialDotBg =
        followHostBtn.querySelector<HTMLElement>('.ap-color-dot')?.style.background ?? '';
      const initialBarBg =
        followHostBtn.querySelector<HTMLElement>('.ap-color-bar')?.style.background ?? '';

      followHostBtn.click();
      expect(h.patchConfig).toHaveBeenCalledTimes(1);
      const patch = h.patchConfig.mock.calls[0][0];
      expect(patch.theme?.colorScheme).toEqual({ mode: 'follow-host', preset: 'nebula' });

      // Apply patched config & verify localized followHostHint across EN, zh-CN, zh-TW
      const followHostCfg = makeConfig({
        theme: { colorScheme: { mode: 'follow-host', preset: 'nebula' } },
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      h.setConfig(followHostCfg);
      consolePlugin.onConfig?.(followHostCfg);
      raf!.flushAll();

      expect(sr.textContent).toContain(getConsoleMessages('en').colorThemes.followHostHint);

      for (const uiLocale of ['zh-CN', 'zh-TW'] as const) {
        h.setHostLocale({
          effectiveLocale: uiLocale,
          uiLocale,
          officialEnabled: false,
          mode: 'official-bridge',
          supportedLocales: DEFAULT_SUPPORTED_HOST_LOCALES,
        });
        h.emitStateChange();
        raf!.flushAll();
        expect(sr.textContent).toContain(getConsoleMessages(uiLocale).colorThemes.followHostHint);
      }

      // Live-update Follow Host chip swatch when html[style] mutates WITHOUT dark/light flip
      document.documentElement.style.setProperty('--primary', '#10d998');
      await flushDomAndRaf(raf!);

      const nextDotBg =
        followHostBtn.querySelector<HTMLElement>('.ap-color-dot')?.style.background ?? '';
      const nextBarBg =
        followHostBtn.querySelector<HTMLElement>('.ap-color-bar')?.style.background ?? '';
      expect(nextDotBg).not.toBe(initialDotBg);
      expect(nextBarBg).not.toBe(initialBarBg);

      const expectedResolved = resolveColorTheme(followHostCfg, 'dark', null, {
        primary: '#10d998',
      });
      expect(nextDotBg.toLowerCase()).toMatch(/(?:#10d998|rgb\(16,\s*217,\s*152\))/);
      expect(expectedResolved.accent).toBe('#10d998');
    });

    it('renders Readability Veil (0..0.85, step 0.05) and Pixelated Rendering ONLY for all 4 media-backed stages and hides them for none and aurora-ripple', () => {
      const enLocale: HostLocaleState = {
        effectiveLocale: 'en',
        uiLocale: 'en',
        officialEnabled: false,
        mode: 'off',
        supportedLocales: DEFAULT_SUPPORTED_HOST_LOCALES,
      };
      const enStageMsg = getConsoleMessages('en').stage;

      const h = createPluginHarness({
        config: makeConfig({ wallpaper: { source: { kind: 'none' } } }),
        hostLocale: enLocale,
      });
      harnesses.push(h);
      const ac = new AbortController();
      controllers.push(ac);

      consolePlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();
      const sr = openConsoleDrawer();
      selectConsoleTab(sr, 1); // Stage tab

      const findVeilSlider = (): HTMLInputElement | null => {
        const inputs = Array.from(sr.querySelectorAll<HTMLInputElement>('input[type="range"]'));
        return (
          inputs.find((inp) => {
            const row = inp.closest('.ap-range-row, .ap-row, div');
            return row?.textContent?.includes(enStageMsg.readabilityVeil);
          }) ?? null
        );
      };

      const findPixelatedSwitch = (): HTMLButtonElement | null => {
        const switches = Array.from(sr.querySelectorAll<HTMLButtonElement>('[role="switch"]'));
        return (
          switches.find((btn) => {
            const row = btn.closest('.ap-toggle-row, .ap-row, label, div');
            return row?.textContent?.includes(enStageMsg.pixelated);
          }) ?? null
        );
      };

      // Strictly HIDDEN for none and aurora-ripple
      for (const nonMediaSource of [{ kind: 'none' }, { kind: 'aurora-ripple' }] as WallpaperSource[]) {
        const nextCfg = makeConfig({ wallpaper: { source: nonMediaSource } });
        h.setConfig(nextCfg);
        consolePlugin.onConfig?.(nextCfg);
        raf!.flushAll();

        expect(sr.textContent).not.toContain(enStageMsg.readabilityVeil);
        expect(sr.textContent).not.toContain(enStageMsg.pixelated);
        expect(findVeilSlider()).toBeNull();
        expect(findPixelatedSwitch()).toBeNull();
      }

      // Rendered for ALL 4 media-backed stages
      const mediaSources: WallpaperSource[] = [
        { kind: 'static-image', path: 'C:\\art.png' },
        { kind: 'video-loop', path: 'C:\\loop.mp4' },
        { kind: 'wallpaper-engine-baked', workshop_id: '42', baked_video_path: 'C:\\baked.mp4' },
        { kind: 'wallpaper-engine-live', workshop_id: '42', scene_title: 'Pixel City' },
      ];

      for (const source of mediaSources) {
        const nextCfg = makeConfig({
          wallpaper: {
            source,
            readabilityVeil: 0.25,
            pixelated: false,
            maxFps: 45,
          },
        });
        h.setConfig(nextCfg);
        consolePlugin.onConfig?.(nextCfg);
        raf!.flushAll();

        const slider = findVeilSlider();
        expect(slider, `Readability Veil slider must exist for ${source.kind}`).not.toBeNull();
        expect(slider!.min).toBe('0');
        expect(slider!.max).toBe('0.85');
        expect(slider!.step).toBe('0.05');

        const toggle = findPixelatedSwitch();
        expect(toggle, `Pixelated toggle must exist for ${source.kind}`).not.toBeNull();
        expect(toggle!.getAttribute('aria-checked')).toBe('false');
      }

      // Adjusting Readability Veil dispatches exact non-clobbering patch
      const activeCfg = makeConfig({
        wallpaper: {
          source: { kind: 'static-image', path: 'C:\\art.png' },
          readabilityVeil: 0.2,
          pixelated: false,
          maxFps: 45,
          pauseOnBlur: true,
        },
      });
      h.setConfig(activeCfg);
      consolePlugin.onConfig?.(activeCfg);
      raf!.flushAll();
      h.patchConfig.mockClear();

      const slider = findVeilSlider()!;
      slider.value = '0.45';
      slider.dispatchEvent(new Event('input', { bubbles: true, composed: true }));

      expect(h.patchConfig).toHaveBeenCalledTimes(1);
      expect(h.patchConfig.mock.calls[0][0]).toEqual({
        wallpaper: {
          ...activeCfg.wallpaper,
          readabilityVeil: 0.45,
        },
      });

      // Toggling Pixelated Rendering dispatches exact non-clobbering patch
      h.patchConfig.mockClear();
      const toggle = findPixelatedSwitch()!;
      toggle.click();

      expect(h.patchConfig).toHaveBeenCalledTimes(1);
      expect(h.patchConfig.mock.calls[0][0]).toEqual({
        wallpaper: {
          ...activeCfg.wallpaper,
          pixelated: true,
        },
      });
    });

    it('buildDefaultConfigResetPatch resets readabilityVeil to 0 and pixelated to false while preserving source and rememberedSources', () => {
      const customized = makeConfig({
        theme: { colorScheme: { mode: 'follow-host', preset: 'amber' } },
        wallpaper: {
          source: { kind: 'static-image', path: 'C:\\keep-me.png' },
          readabilityVeil: 0.65,
          pixelated: true,
          rememberedSources: {
            staticImagePath: 'C:\\keep-me.png',
            videoLoopPath: 'C:\\keep-loop.mp4',
            weWorkshopId: '987654',
            weBakedVideoPath: 'C:\\baked.mp4',
            weSceneTitle: 'My Scene',
          },
        },
      });

      const resetPatch = buildDefaultConfigResetPatch(customized);
      expect(resetPatch.wallpaper?.readabilityVeil).toBe(0);
      expect(resetPatch.wallpaper?.pixelated).toBe(false);
      expect(resetPatch.wallpaper?.source).toEqual({
        kind: 'static-image',
        path: 'C:\\keep-me.png',
      });
      expect(resetPatch.wallpaper?.rememberedSources).toEqual(customized.wallpaper.rememberedSources);
      expect(resetPatch.theme?.colorScheme).toEqual({ mode: 'preset', preset: 'prism' });
    });
  });
});
