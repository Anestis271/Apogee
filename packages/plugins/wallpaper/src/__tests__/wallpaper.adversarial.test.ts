import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DomEventHub,
  HostAdapter,
  LocalFontLoader,
  PerfGovernor,
  type PluginContext,
  type RpcClient,
} from '@apogee/kernel';
import type {
  ActivityState,
  ApogeeConfig,
  AuroraPalettePreset,
  WallpaperStatus,
} from '@apogee/protocol';
import wallpaperPlugin, {
  MATRIX_CONSTANTS,
  MATRIX_GLYPHS,
  WAVE_PDE,
  createAuroraRippleEngine,
  createWaveField,
  fractalNoise2d,
  hash2i,
  resolveAuroraColors,
  sampleCellGlint,
  sampleCloudMask,
  sampleGlyphIndex,
  samplePatchMask,
  sanitizeAuroraConfig,
  type ResolvedAuroraConfig,
} from '../index';

const STAGE_ID = 'apogee-bg-stage';
const CONSOLE_HOST_ID = 'apogee-console-host';

function makeSeededRandom(seed = 0x5f3759df): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function makeDefaultConfig(overrides?: {
  theme?: Partial<ApogeeConfig['theme']>;
  wallpaper?: Partial<ApogeeConfig['wallpaper']>;
  auroraRipple?: Partial<ApogeeConfig['wallpaper']['auroraRipple']>;
  typography?: Partial<ApogeeConfig['typography']>;
}): ApogeeConfig {
  return {
    schemaVersion: 3,
    theme: {
      palette: 'zenith-dark',
      followHostScheme: false,
      motion: 'precision',
      smoothCaret: true,
      streamingInkFade: true,
      ...overrides?.theme,
    },
    softGlass: {
      masterIntensity: 1.08,
      lightPalette: 'prism-sectoral',
    },
    typography: {
      preferVfCjk: true,
      useLocalFonts: false,
      monoFamily: 'Maple Mono',
      ...overrides?.typography,
    },
    wallpaper: {
      enabled: true,
      source: { kind: 'aurora-ripple' },
      opacity: 1,
      maxFps: 30,
      pauseOnBlur: true,
      pauseOnStreaming: true,
      ...overrides?.wallpaper,
      auroraRipple: {
        palette: 'follow-theme',
        auroraIntensity: 1.0,
        dotWaveIntensity: 0.9,
        matrixOpacity: 0.38,
        motionSpeed: 1.0,
        clickRipple: true,
        interactiveHover: true,
        ...overrides?.wallpaper?.auroraRipple,
        ...overrides?.auroraRipple,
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

function makeResolvedAuroraCfg(overrides?: Partial<ResolvedAuroraConfig>): ResolvedAuroraConfig {
  return {
    palette: 'cobalt',
    auroraIntensity: 1.0,
    dotWaveIntensity: 0.9,
    matrixOpacity: 0.38,
    motionSpeed: 1.0,
    clickRipple: true,
    interactiveHover: true,
    maxFps: 30,
    motionTier: 'precision',
    monoFamily: 'Maple Mono',
    ...overrides,
  };
}

interface RafController {
  readonly pendingCount: () => number;
  readonly now: () => number;
  flushNext(stepMs?: number): number;
  advanceFrames(count: number, stepMs?: number): number;
  restore(): void;
}

function installManualRaf(initialNowMs = 1000): RafController {
  const origRaf = globalThis.requestAnimationFrame;
  const origCaf = globalThis.cancelAnimationFrame;
  const perfNowSpy = vi.spyOn(performance, 'now');

  let nowMs = initialNowMs;
  let nextId = 1;
  const callbacks = new Map<number, FrameRequestCallback>();

  perfNowSpy.mockImplementation(() => nowMs);

  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    const id = nextId++;
    callbacks.set(id, cb);
    return id;
  }) as typeof requestAnimationFrame;

  globalThis.cancelAnimationFrame = ((id: number) => {
    callbacks.delete(id);
  }) as typeof cancelAnimationFrame;

  const flushNext = (stepMs = 34): number => {
    if (callbacks.size === 0) return 0;
    nowMs += stepMs;
    const batch = Array.from(callbacks.entries());
    callbacks.clear();
    for (const [, cb] of batch) {
      cb(nowMs);
    }
    return batch.length;
  };

  return {
    pendingCount: () => callbacks.size,
    now: () => nowMs,
    flushNext,
    advanceFrames: (count: number, stepMs = 34) => {
      let executed = 0;
      for (let i = 0; i < count && callbacks.size > 0; i += 1) {
        executed += flushNext(stepMs);
      }
      return executed;
    },
    restore: () => {
      callbacks.clear();
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCaf;
      perfNowSpy.mockRestore();
    },
  };
}

interface MockCanvasEnvironment {
  readonly stats: {
    webgl2Contexts: number;
    canvas2dContexts: number;
    shadersCreated: number;
    shadersCompiled: number;
    shadersDeleted: number;
    programsCreated: number;
    programsLinked: number;
    programsDeleted: number;
    vaosCreated: number;
    vaosDeleted: number;
    buffersCreated: number;
    buffersDeleted: number;
    texturesCreated: number;
    texturesDeleted: number;
    drawCalls: number;
    drawnPrograms: Set<object>;
    loseContextCalls: number;
    canvas2dDraws: number;
    getImageDataCalls: number;
  };
  setContextLost(lost: boolean): void;
  restore(): void;
}

function installCanvasMocks(options?: {
  webgl2Mode?: 'full' | 'null' | 'throw' | 'compile-fail' | 'link-fail' | 'partial-null-program';
  canvas2dMode?: 'full' | 'null';
}): MockCanvasEnvironment {
  const webgl2Mode = options?.webgl2Mode ?? 'full';
  const canvas2dMode = options?.canvas2dMode ?? 'full';
  const origGetContext = HTMLCanvasElement.prototype.getContext;

  const glByCanvas = new WeakMap<HTMLCanvasElement, WebGL2RenderingContext>();
  const ctx2dByCanvas = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();
  let contextLost = false;

  const stats = {
    webgl2Contexts: 0,
    canvas2dContexts: 0,
    shadersCreated: 0,
    shadersCompiled: 0,
    shadersDeleted: 0,
    programsCreated: 0,
    programsLinked: 0,
    programsDeleted: 0,
    vaosCreated: 0,
    vaosDeleted: 0,
    buffersCreated: 0,
    buffersDeleted: 0,
    texturesCreated: 0,
    texturesDeleted: 0,
    drawCalls: 0,
    drawnPrograms: new Set<object>(),
    loseContextCalls: 0,
    canvas2dDraws: 0,
    getImageDataCalls: 0,
  };

  HTMLCanvasElement.prototype.getContext = vi.fn(function (this: HTMLCanvasElement, type: string) {
    const canvas = this;
    if (type === 'webgl2') {
      if (ctx2dByCanvas.has(canvas)) return null;
      if (webgl2Mode === 'null') return null;
      if (webgl2Mode === 'throw') throw new Error('Simulated WebGL2 initialization failure');
      const existing = glByCanvas.get(canvas);
      if (existing) return existing;

      let activeProgram: object | null = null;
      const liveShaders = new Set<object>();
      const livePrograms = new Set<object>();
      const liveVaos = new Set<object>();
      const liveBuffers = new Set<object>();
      const liveTextures = new Set<object>();
      let idSeq = 1;

      const loseExt = {
        loseContext: vi.fn(() => {
          stats.loseContextCalls += 1;
          contextLost = true;
        }),
        restoreContext: vi.fn(() => {
          contextLost = false;
        }),
      };

      const gl = {
        canvas,
        VERTEX_SHADER: 0x8b31,
        FRAGMENT_SHADER: 0x8b30,
        COMPILE_STATUS: 0x8b81,
        LINK_STATUS: 0x8b82,
        ARRAY_BUFFER: 0x8892,
        ELEMENT_ARRAY_BUFFER: 0x8893,
        STATIC_DRAW: 0x88e4,
        DYNAMIC_DRAW: 0x88e8,
        STREAM_DRAW: 0x88e0,
        FLOAT: 0x1406,
        UNSIGNED_BYTE: 0x1401,
        UNSIGNED_SHORT: 0x1403,
        UNSIGNED_INT: 0x1405,
        TEXTURE_2D: 0x0de1,
        TEXTURE_MIN_FILTER: 0x2801,
        TEXTURE_MAG_FILTER: 0x2800,
        TEXTURE_WRAP_S: 0x2802,
        TEXTURE_WRAP_T: 0x2803,
        LINEAR: 0x2601,
        NEAREST: 0x2600,
        CLAMP_TO_EDGE: 0x812f,
        REPEAT: 0x2901,
        UNPACK_ALIGNMENT: 0x0cf5,
        UNPACK_FLIP_Y_WEBGL: 0x9240,
        UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
        RGBA: 0x1908,
        RGBA8: 0x8058,
        RED: 0x1903,
        R8: 0x8229,
        RG: 0x8227,
        RG8: 0x822b,
        TEXTURE0: 0x84c0,
        TEXTURE1: 0x84c1,
        TEXTURE2: 0x84c2,
        TEXTURE3: 0x84c3,
        COLOR_BUFFER_BIT: 0x4000,
        DEPTH_BUFFER_BIT: 0x0100,
        BLEND: 0x0be2,
        DEPTH_TEST: 0x0b71,
        CULL_FACE: 0x0b44,
        SCISSOR_TEST: 0x0c11,
        ZERO: 0,
        ONE: 1,
        SRC_ALPHA: 0x0302,
        ONE_MINUS_SRC_ALPHA: 0x0303,
        FUNC_ADD: 0x8006,
        POINTS: 0x0000,
        LINES: 0x0001,
        TRIANGLES: 0x0004,
        TRIANGLE_STRIP: 0x0005,
        MAX_TEXTURE_SIZE: 0x0d33,
        NO_ERROR: 0,

        isContextLost: vi.fn(() => contextLost),
        getError: vi.fn(() => 0),
        getParameter: vi.fn((p: number) => (p === 0x0d33 ? 4096 : 16)),
        getExtension: vi.fn((name: string) =>
          name === 'WEBGL_lose_context' ? loseExt : null
        ),

        createShader: vi.fn(() => {
          const s = { kind: 'shader', id: idSeq++ };
          liveShaders.add(s);
          stats.shadersCreated += 1;
          return s as unknown as WebGLShader;
        }),
        shaderSource: vi.fn(),
        compileShader: vi.fn(() => {
          stats.shadersCompiled += 1;
        }),
        getShaderParameter: vi.fn(() => webgl2Mode !== 'compile-fail'),
        getShaderInfoLog: vi.fn(() =>
          webgl2Mode === 'compile-fail' ? 'ERROR: simulated shader compile error' : ''
        ),
        deleteShader: vi.fn((s: WebGLShader | null) => {
          if (s && liveShaders.delete(s)) stats.shadersDeleted += 1;
        }),

        createProgram: vi.fn(() => {
          if (webgl2Mode === 'partial-null-program') return null;
          const p = { kind: 'program', id: idSeq++ };
          livePrograms.add(p);
          stats.programsCreated += 1;
          return p as unknown as WebGLProgram;
        }),
        attachShader: vi.fn(),
        linkProgram: vi.fn(() => {
          stats.programsLinked += 1;
        }),
        getProgramParameter: vi.fn(() => webgl2Mode !== 'link-fail'),
        getProgramInfoLog: vi.fn(() =>
          webgl2Mode === 'link-fail' ? 'ERROR: simulated program link error' : ''
        ),
        deleteProgram: vi.fn((p: WebGLProgram | null) => {
          if (p && livePrograms.delete(p)) stats.programsDeleted += 1;
        }),
        useProgram: vi.fn((p: WebGLProgram | null) => {
          activeProgram = p as unknown as object | null;
        }),

        createVertexArray: vi.fn(() => {
          const v = { kind: 'vao', id: idSeq++ };
          liveVaos.add(v);
          stats.vaosCreated += 1;
          return v as unknown as WebGLVertexArrayObject;
        }),
        bindVertexArray: vi.fn(),
        deleteVertexArray: vi.fn((v: WebGLVertexArrayObject | null) => {
          if (v && liveVaos.delete(v)) stats.vaosDeleted += 1;
        }),

        createBuffer: vi.fn(() => {
          const b = { kind: 'buffer', id: idSeq++ };
          liveBuffers.add(b);
          stats.buffersCreated += 1;
          return b as unknown as WebGLBuffer;
        }),
        bindBuffer: vi.fn(),
        bufferData: vi.fn(),
        bufferSubData: vi.fn(),
        deleteBuffer: vi.fn((b: WebGLBuffer | null) => {
          if (b && liveBuffers.delete(b)) stats.buffersDeleted += 1;
        }),

        getAttribLocation: vi.fn(() => 0),
        enableVertexAttribArray: vi.fn(),
        disableVertexAttribArray: vi.fn(),
        vertexAttribPointer: vi.fn(),
        vertexAttribIPointer: vi.fn(),
        vertexAttribDivisor: vi.fn(),

        createTexture: vi.fn(() => {
          const t = { kind: 'texture', id: idSeq++ };
          liveTextures.add(t);
          stats.texturesCreated += 1;
          return t as unknown as WebGLTexture;
        }),
        bindTexture: vi.fn(),
        texParameteri: vi.fn(),
        texImage2D: vi.fn(),
        texSubImage2D: vi.fn(),
        deleteTexture: vi.fn((t: WebGLTexture | null) => {
          if (t && liveTextures.delete(t)) stats.texturesDeleted += 1;
        }),
        pixelStorei: vi.fn(),
        activeTexture: vi.fn(),

        getUniformLocation: vi.fn((_p: WebGLProgram, name: string) => ({
          id: idSeq++,
          name,
        }) as unknown as WebGLUniformLocation),
        uniform1i: vi.fn(),
        uniform1f: vi.fn(),
        uniform2f: vi.fn(),
        uniform3f: vi.fn(),
        uniform4f: vi.fn(),
        uniform1fv: vi.fn(),
        uniform2fv: vi.fn(),
        uniform3fv: vi.fn(),
        uniform4fv: vi.fn(),
        uniformMatrix4fv: vi.fn(),

        enable: vi.fn(),
        disable: vi.fn(),
        viewport: vi.fn(),
        scissor: vi.fn(),
        clearColor: vi.fn(),
        clear: vi.fn(),
        blendFunc: vi.fn(),
        blendFuncSeparate: vi.fn(),
        blendEquation: vi.fn(),
        depthMask: vi.fn(),
        colorMask: vi.fn(),

        drawArrays: vi.fn(() => {
          stats.drawCalls += 1;
          if (activeProgram) stats.drawnPrograms.add(activeProgram);
        }),
        drawElements: vi.fn(() => {
          stats.drawCalls += 1;
          if (activeProgram) stats.drawnPrograms.add(activeProgram);
        }),
        drawArraysInstanced: vi.fn(() => {
          stats.drawCalls += 1;
          if (activeProgram) stats.drawnPrograms.add(activeProgram);
        }),
        drawElementsInstanced: vi.fn(() => {
          stats.drawCalls += 1;
          if (activeProgram) stats.drawnPrograms.add(activeProgram);
        }),
      } as unknown as WebGL2RenderingContext;

      glByCanvas.set(canvas, gl);
      stats.webgl2Contexts += 1;
      return gl;
    }

    if (type === '2d') {
      if (glByCanvas.has(canvas)) return null;
      if (canvas2dMode === 'null') return null;
      const existing = ctx2dByCanvas.get(canvas);
      if (existing) return existing;

      const makeGrad = () => ({ addColorStop: vi.fn() });
      const ctx2d = {
        canvas,
        globalAlpha: 1,
        globalCompositeOperation: 'source-over',
        fillStyle: '',
        strokeStyle: '',
        font: '',
        textAlign: 'start',
        textBaseline: 'alphabetic',
        imageSmoothingEnabled: true,
        save: vi.fn(),
        restore: vi.fn(),
        scale: vi.fn(),
        setTransform: vi.fn(),
        translate: vi.fn(),
        clearRect: vi.fn(),
        beginPath: vi.fn(),
        closePath: vi.fn(),
        arc: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        ellipse: vi.fn(),
        fill: vi.fn(() => {
          stats.canvas2dDraws += 1;
        }),
        stroke: vi.fn(() => {
          stats.canvas2dDraws += 1;
        }),
        fillRect: vi.fn(() => {
          stats.canvas2dDraws += 1;
        }),
        fillText: vi.fn(() => {
          stats.canvas2dDraws += 1;
        }),
        drawImage: vi.fn(() => {
          stats.canvas2dDraws += 1;
        }),
        createLinearGradient: vi.fn(makeGrad),
        createRadialGradient: vi.fn(makeGrad),
        measureText: vi.fn((text: string) => ({ width: text.length * 7 })),
        getImageData: vi.fn(() => {
          stats.getImageDataCalls += 1;
          throw new Error('getImageData is strictly forbidden on renderer main thread');
        }),
      } as unknown as CanvasRenderingContext2D;

      ctx2dByCanvas.set(canvas, ctx2d);
      stats.canvas2dContexts += 1;
      return ctx2d;
    }

    return null;
  }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

  return {
    stats,
    setContextLost(lost: boolean) {
      contextLost = lost;
    },
    restore() {
      HTMLCanvasElement.prototype.getContext = origGetContext;
    },
  };
}

function installMatchMediaMock(initialReduced = false) {
  const origMatchMedia = window.matchMedia;
  let reduced = initialReduced;
  const listeners = new Set<(ev: MediaQueryListEvent) => void>();

  window.matchMedia = vi.fn((query: string) => {
    const isReducedQuery = query.includes('prefers-reduced-motion');
    const mql = {
      get matches() {
        return isReducedQuery ? reduced : false;
      },
      media: query,
      onchange: null,
      addEventListener: vi.fn((_type: string, cb: EventListenerOrEventListenerObject) => {
        if (typeof cb === 'function') listeners.add(cb as (ev: MediaQueryListEvent) => void);
      }),
      removeEventListener: vi.fn((_type: string, cb: EventListenerOrEventListenerObject) => {
        if (typeof cb === 'function') listeners.delete(cb as (ev: MediaQueryListEvent) => void);
      }),
      addListener: vi.fn((cb: (ev: MediaQueryListEvent) => void) => {
        listeners.add(cb);
      }),
      removeListener: vi.fn((cb: (ev: MediaQueryListEvent) => void) => {
        listeners.delete(cb);
      }),
      dispatchEvent: vi.fn(() => true),
    };
    return mql as unknown as MediaQueryList;
  });

  return {
    setReduced(next: boolean) {
      reduced = next;
      const ev = { matches: next, media: '(prefers-reduced-motion: reduce)' } as MediaQueryListEvent;
      for (const fn of Array.from(listeners)) {
        fn(ev);
      }
    },
    listenerCount: () => listeners.size,
    restore() {
      listeners.clear();
      window.matchMedia = origMatchMedia;
    },
  };
}

function createPluginHarness(initialConfig = makeDefaultConfig()) {
  let config = initialConfig;
  let status: WallpaperStatus = {
    workerRunning: false,
    paused: true,
    activeFps: 0,
    mediaUrl: null,
    backend: 'off',
    lastError: null,
  };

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

  const ctx: PluginContext = {
    host,
    domHub,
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
    domHub,
    perf,
    setConfig(next: ApogeeConfig) {
      config = next;
    },
    setStatus(next: WallpaperStatus) {
      status = next;
    },
    dispose() {
      domHub.dispose();
      perf.dispose();
      fontLoader.dispose();
    },
  };
}

describe('Wallpaper Plugin & Unified Aurora Ripple — Adversarial Suite', () => {
  const activeControllers: AbortController[] = [];
  const activeHarnesses: Array<ReturnType<typeof createPluginHarness>> = [];
  let raf: RafController | null = null;
  let canvasEnv: MockCanvasEnvironment | null = null;
  let mediaMock: ReturnType<typeof installMatchMediaMock> | null = null;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    document.documentElement.removeAttribute('style');
    document.documentElement.removeAttribute('data-apogee-palette');
    document.documentElement.removeAttribute('data-apogee-scheme');
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 720 });
    Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: 1280 });
    Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 720 });
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 1 });
    raf = installManualRaf();
    mediaMock = installMatchMediaMock(false);
  });

  afterEach(() => {
    for (const ac of activeControllers.splice(0)) ac.abort();
    for (const h of activeHarnesses.splice(0)) h.dispose();
    canvasEnv?.restore();
    canvasEnv = null;
    mediaMock?.restore();
    mediaMock = null;
    raf?.restore();
    raf = null;
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  describe('1. Wave PDE Numerical Stability, Degenerate Grids & Convergence', () => {
    it('handles 0x0, 1x1, negative, NaN, and Infinity grid sizes safely without NaN/Infinity', () => {
      const degenerateSpecs: Array<[number, number, number, number]> = [
        [0, 0, 0, 0],
        [0, 12, 0, 12],
        [12, 0, 12, 0],
        [-5, -10, 0, 0],
        [Number.NaN, 10, 0, 10],
        [10, Number.POSITIVE_INFINITY, 10, 0],
        [Number.NEGATIVE_INFINITY, Number.NaN, 0, 0],
      ];

      for (const [rawCols, rawRows, expCols, expRows] of degenerateSpecs) {
        const wf = createWaveField(rawCols, rawRows, makeSeededRandom(11));
        expect(wf.columns).toBe(expCols);
        expect(wf.rows).toBe(expRows);
        expect(wf.height.length).toBe(expCols * expRows);
        expect(wf.active()).toBe(false);

        expect(() => wf.disturb(0, 0)).not.toThrow();
        expect(() => wf.disturb(Number.NaN, Number.POSITIVE_INFINITY)).not.toThrow();
        expect(() => wf.advance(0.05)).not.toThrow();
        expect(() => wf.advance(Number.NaN)).not.toThrow();
        expect(() => wf.advance(Number.POSITIVE_INFINITY)).not.toThrow();
        expect(() => wf.advance(-1)).not.toThrow();
        expect(wf.active()).toBe(false);
      }

      // 1x1 minimal non-empty grid must remain finite and settle cleanly back to inactive zero
      const tiny = createWaveField(1, 1, makeSeededRandom(23));
      expect(tiny.columns).toBe(1);
      expect(tiny.rows).toBe(1);
      tiny.disturb(0, 0);
      tiny.disturb(-10, 10);
      tiny.disturb(Number.NaN, Number.NEGATIVE_INFINITY);
      for (let step = 0; step < 600; step += 1) {
        tiny.advance(WAVE_PDE.maxAdvanceSec);
        expect(Number.isFinite(tiny.height[0])).toBe(true);
        if (!tiny.active()) break;
      }
      expect(tiny.active()).toBe(false);
      expect(tiny.height[0]).toBe(0);
    });

    it('survives a 40-click storm with poisoned coords, maintains CFL boundedness, and converges to active() === false with zeroed buffers', () => {
      const rand = makeSeededRandom(0x1234abcd);
      const wf = createWaveField(84, 42, rand);
      expect(wf.active()).toBe(false);

      // Exceed maxConcurrentSources (16) by >2x alongside boundary, negative, and non-finite coordinates
      for (let i = 0; i < 32; i += 1) {
        wf.disturb((i * 11) % 84, (i * 7) % 42);
      }
      // Poisoned out-of-bounds, negative, NaN, and Infinity inputs
      wf.disturb(-999, -500);
      wf.disturb(999999, 999999);
      wf.disturb(Number.NaN, 20);
      wf.disturb(40, Number.NaN);
      wf.disturb(Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY);
      wf.disturb(0, 0);
      wf.disturb(83, 41);
      wf.disturb(42, 21);

      expect(wf.active()).toBe(true);

      // Step through sustained simulation including adversarial oversized/negative/NaN dt
      let peakAbsHeight = 0;
      let settledStep = -1;

      wf.advance(0);
      wf.advance(-0.5);
      wf.advance(Number.NaN);
      wf.advance(Number.NEGATIVE_INFINITY);
      // Giant dt must be clamped internally by maxAdvanceSec (no CFL blowup)
      wf.advance(1000);
      wf.advance(Number.POSITIVE_INFINITY);

      for (let step = 0; step < 1200; step += 1) {
        wf.advance(WAVE_PDE.maxAdvanceSec);
        for (let i = 0; i < wf.height.length; i += 1) {
          const v = wf.height[i];
          if (!Number.isFinite(v)) {
            throw new Error(`WaveField produced non-finite height=${v} at cell=${i}, step=${step}`);
          }
          const absV = Math.abs(v);
          if (absV > peakAbsHeight) peakAbsHeight = absV;
        }
        // CFL stability: amplitude must remain bounded and never explode
        expect(peakAbsHeight).toBeLessThan(60);

        if (!wf.active()) {
          settledStep = step;
          break;
        }
      }

      expect(peakAbsHeight).toBeGreaterThan(0.01);
      expect(settledStep).toBeGreaterThanOrEqual(0);
      expect(wf.active()).toBe(false);

      // Guaranteed zeroed height buffer once settled
      for (let i = 0; i < wf.height.length; i += 1) {
        expect(wf.height[i]).toBe(0);
      }

      // reset() immediately zeroes mid-flight disturbances
      wf.disturb(40, 20);
      wf.advance(0.04);
      expect(wf.active()).toBe(true);
      wf.reset();
      expect(wf.active()).toBe(false);
      for (let i = 0; i < wf.height.length; i += 1) {
        expect(wf.height[i]).toBe(0);
      }
    });

    it('enforces noise, glyph, glint, cloud/patch mask, config sanitization, and palette resolution invariants', () => {
      expect(MATRIX_GLYPHS).toBe('0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ');
      expect(MATRIX_GLYPHS.length).toBe(62);

      // Deterministic integer hash & bounded noise across negative/extreme values
      const sampleCoords = [-100000, -17, -1, 0, 1, 42, 999999];
      for (const a of sampleCoords) {
        for (const b of sampleCoords) {
          const h1 = hash2i(a, b);
          const h2 = hash2i(a, b);
          expect(h1).toBe(h2);
          expect(h1).toBeGreaterThanOrEqual(0);
          expect(h1).toBeLessThan(1);

          const vn = fractalNoise2d(a * 0.13, b * 0.17);
          expect(Number.isFinite(vn)).toBe(true);
          expect(vn).toBeGreaterThanOrEqual(0);
          expect(vn).toBeLessThan(1);

          const gi = sampleGlyphIndex(a, b, 7);
          expect(Number.isInteger(gi)).toBe(true);
          expect(gi).toBeGreaterThanOrEqual(0);
          expect(gi).toBeLessThan(MATRIX_GLYPHS.length);

          const glint = sampleCellGlint(a, b, 3);
          expect(glint).toBeGreaterThanOrEqual(1.0);
          expect(glint).toBeLessThanOrEqual(1.66);

          const cloud = sampleCloudMask(a * 7, b * 15);
          expect(cloud).toBeGreaterThanOrEqual(0.22 - 1e-6);
          expect(cloud).toBeLessThanOrEqual(1.0 + 1e-6);

          const patch = samplePatchMask(a * 7, b * 15);
          expect(patch).toBeGreaterThanOrEqual(MATRIX_CONSTANTS.patchFloor - 1e-6);
          expect(patch).toBeLessThanOrEqual(1.0 + 1e-6);
        }
      }

      // sanitizeAuroraConfig clamps extremes & recovers NaN/Infinity/invalid presets
      const poisoned = sanitizeAuroraConfig(
        {
          palette: 'invalid-preset' as AuroraPalettePreset,
          auroraIntensity: Number.NaN,
          dotWaveIntensity: 99,
          matrixOpacity: -4,
          motionSpeed: Number.POSITIVE_INFINITY,
          clickRipple: false,
          interactiveHover: false,
        },
        999,
        'precision',
        '   '
      );
      expect(poisoned.palette).toBe('follow-theme');
      expect(poisoned.auroraIntensity).toBe(1.0);
      expect(poisoned.dotWaveIntensity).toBe(1.5);
      expect(poisoned.matrixOpacity).toBe(0.0);
      expect(poisoned.motionSpeed).toBe(1.0);
      expect(poisoned.clickRipple).toBe(false);
      expect(poisoned.interactiveHover).toBe(false);
      expect(poisoned.maxFps).toBe(60);
      expect(poisoned.monoFamily.trim().length).toBeGreaterThan(0);

      const defaulted = sanitizeAuroraConfig(undefined, Number.NaN, 'reduced', 'JetBrains Mono');
      expect(defaulted.palette).toBe('follow-theme');
      expect(defaulted.auroraIntensity).toBe(1.0);
      expect(defaulted.dotWaveIntensity).toBe(0.9);
      expect(defaulted.matrixOpacity).toBe(0.38);
      expect(defaulted.motionSpeed).toBe(1.0);
      expect(defaulted.clickRipple).toBe(true);
      expect(defaulted.interactiveHover).toBe(true);
      expect(defaulted.maxFps).toBe(30);
      expect(defaulted.motionTier).toBe('reduced');

      // resolveAuroraColors produces valid [0, 1] RGB channels across all 6 presets in both dark & light
      const presets: AuroraPalettePreset[] = [
        'follow-theme',
        'cobalt',
        'aurora',
        'nebula',
        'amber',
        'monochrome',
      ];
      for (const scheme of ['dark', 'light'] as const) {
        document.documentElement.setAttribute('data-apogee-scheme', scheme);
        document.documentElement.setAttribute('data-apogee-palette', 'auto');
        document.documentElement.style.setProperty('--apogee-zone-a', 'not-a-color');
        document.documentElement.style.setProperty('--apogee-accent', '#2d5bff');

        for (const preset of presets) {
          const colors = resolveAuroraColors(preset, 'Maple Mono', document.documentElement);
          expect(colors.isLight).toBe(scheme === 'light');
          expect(colors.fontFamily).toContain('Maple Mono');
          const rgbFields = [
            colors.bgTop,
            colors.bgBottom,
            colors.auroraPrimary,
            colors.auroraSecondary,
            colors.auroraCore,
            colors.dotShadow,
            colors.dotCrest,
            colors.glyphInk,
            colors.glyphWave,
          ];
          for (const rgb of rgbFields) {
            expect(rgb).toHaveLength(3);
            for (const ch of rgb) {
              expect(Number.isFinite(ch)).toBe(true);
              expect(ch).toBeGreaterThanOrEqual(0);
              expect(ch).toBeLessThanOrEqual(1);
            }
          }
        }
      }
    });
  });

  describe('2. Renderer Resilience (WebGL2 3-Pass, Context Loss/Restore & Canvas 2D Fallback)', () => {
    it('compiles/links all 3 WebGL2 passes, pauses draw on webglcontextlost, rebuilds & resumes on webglcontextrestored, and deletes GPU resources + loses context on dispose()', () => {
      canvasEnv = installCanvasMocks({ webgl2Mode: 'full', canvas2dMode: 'full' });

      const engine = createAuroraRippleEngine(
        document,
        makeResolvedAuroraCfg({ palette: 'aurora', motionSpeed: 1.0 }),
        makeSeededRandom(7)
      );
      expect(engine.backend).toBe('webgl2');
      expect(engine.getDiagnostics().backend).toBe('webgl2');

      // Verify all 3 passes compiled and linked cleanly
      expect(canvasEnv.stats.programsCreated).toBe(3);
      expect(canvasEnv.stats.programsLinked).toBe(3);

      engine.resize(1280, 720, 2);
      expect(canvasEnv.stats.drawCalls).toBeGreaterThanOrEqual(3);
      expect(canvasEnv.stats.drawnPrograms.size).toBe(3);
      expect(canvasEnv.stats.getImageDataCalls).toBe(0);

      // Context lost: must preventDefault() and pause drawing safely
      const lostEv = new Event('webglcontextlost', { cancelable: true });
      canvasEnv.setContextLost(true);
      engine.canvas.dispatchEvent(lostEv);
      expect(lostEv.defaultPrevented).toBe(true);

      const drawsAfterLost = canvasEnv.stats.drawCalls;
      expect(() => engine.paintNow()).not.toThrow();
      raf!.advanceFrames(5, 34);
      expect(canvasEnv.stats.drawCalls).toBe(drawsAfterLost);

      // Context restored: must rebuild GPU programs & resume drawing
      const programsBeforeRestore = canvasEnv.stats.programsCreated;
      const vaosBeforeRestore = canvasEnv.stats.vaosCreated;
      const buffersBeforeRestore = canvasEnv.stats.buffersCreated;
      const texturesBeforeRestore = canvasEnv.stats.texturesCreated;
      canvasEnv.setContextLost(false);
      engine.canvas.dispatchEvent(new Event('webglcontextrestored'));
      const restoredPrograms = canvasEnv.stats.programsCreated - programsBeforeRestore;
      const restoredVaos = canvasEnv.stats.vaosCreated - vaosBeforeRestore;
      const restoredBuffers = canvasEnv.stats.buffersCreated - buffersBeforeRestore;
      const restoredTextures = canvasEnv.stats.texturesCreated - texturesBeforeRestore;
      expect(restoredPrograms).toBe(3);
      raf!.advanceFrames(3, 34);
      expect(canvasEnv.stats.drawCalls).toBeGreaterThan(drawsAfterLost);
      expect(canvasEnv.stats.getImageDataCalls).toBe(0);

      // Dispose: deletes all live post-restore GPU resources and invokes WEBGL_lose_context
      // (Pre-loss objects are invalidated by the WebGL context-lost event per WebGL spec.)
      const programsDeletedBeforeDispose = canvasEnv.stats.programsDeleted;
      const vaosDeletedBeforeDispose = canvasEnv.stats.vaosDeleted;
      const buffersDeletedBeforeDispose = canvasEnv.stats.buffersDeleted;
      const texturesDeletedBeforeDispose = canvasEnv.stats.texturesDeleted;

      engine.dispose();
      expect(canvasEnv.stats.programsDeleted - programsDeletedBeforeDispose).toBe(restoredPrograms);
      expect(canvasEnv.stats.vaosDeleted - vaosDeletedBeforeDispose).toBe(restoredVaos);
      expect(canvasEnv.stats.buffersDeleted - buffersDeletedBeforeDispose).toBe(restoredBuffers);
      expect(canvasEnv.stats.texturesDeleted - texturesDeletedBeforeDispose).toBe(restoredTextures);
      expect(canvasEnv.stats.loseContextCalls).toBeGreaterThanOrEqual(1);
      expect(raf!.pendingCount()).toBe(0);

      // Repeated dispose & post-dispose calls are safe no-ops
      expect(() => engine.dispose()).not.toThrow();
      expect(() => engine.resize(800, 600, 1)).not.toThrow();
      expect(() => engine.triggerClick(100, 100)).not.toThrow();
      expect(() => engine.setPointer(100, 100)).not.toThrow();
      expect(() => engine.paintNow()).not.toThrow();
      expect(raf!.pendingCount()).toBe(0);

      // Clean non-lost lifecycle: dispose() deletes 100% of allocated GPU resources
      canvasEnv.setContextLost(false);
      const freshProgramsBefore = canvasEnv.stats.programsCreated;
      const freshDeletedBefore = canvasEnv.stats.programsDeleted;
      const freshEngine = createAuroraRippleEngine(
        document,
        makeResolvedAuroraCfg({ palette: 'cobalt', motionSpeed: 1.0 }),
        makeSeededRandom(19)
      );
      freshEngine.resize(800, 600, 1);
      expect(canvasEnv.stats.programsCreated - freshProgramsBefore).toBe(3);
      freshEngine.dispose();
      expect(canvasEnv.stats.programsDeleted - freshDeletedBefore).toBe(3);
    });

    it('suspends the rAF loop to 0 FPS during webglcontextlost and resumes only on webglcontextrestored', () => {
      canvasEnv = installCanvasMocks({ webgl2Mode: 'full', canvas2dMode: 'full' });

      const engine = createAuroraRippleEngine(
        document,
        makeResolvedAuroraCfg({ palette: 'cobalt', motionSpeed: 1.0 }),
        makeSeededRandom(17)
      );
      engine.resize(1280, 720, 1);
      expect(engine.getDiagnostics().running).toBe(true);
      expect(raf!.pendingCount()).toBeGreaterThan(0);

      canvasEnv.setContextLost(true);
      engine.canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
      expect(engine.getDiagnostics().running).toBe(false);
      expect(raf!.pendingCount()).toBe(0);

      canvasEnv.setContextLost(false);
      engine.canvas.dispatchEvent(new Event('webglcontextrestored'));
      expect(engine.getDiagnostics().running).toBe(true);
      expect(raf!.pendingCount()).toBeGreaterThan(0);

      engine.dispose();
    });

    it('cleanly downgrades to Canvas 2D fallback when WebGL2 returns null or throws, with ZERO getImageData calls', () => {
      for (const mode of ['null', 'throw'] as const) {
        canvasEnv?.restore();
        canvasEnv = installCanvasMocks({ webgl2Mode: mode, canvas2dMode: 'full' });

        const engine = createAuroraRippleEngine(
          document,
          makeResolvedAuroraCfg({ palette: 'nebula', motionSpeed: 1.0 }),
          makeSeededRandom(42)
        );
        expect(engine.backend, `mode=${mode} must downgrade to canvas2d`).toBe('canvas2d');
        expect(engine.getDiagnostics().backend).toBe('canvas2d');

        expect(() => {
          engine.resize(960, 540, 1);
          engine.triggerClick(480, 270);
          engine.setPointer(320, 200);
          raf!.advanceFrames(5, 34);
          engine.paintNow();
        }).not.toThrow();

        expect(canvasEnv.stats.canvas2dDraws).toBeGreaterThan(0);
        expect(canvasEnv.stats.getImageDataCalls).toBe(0);
        expect(engine.getDiagnostics().frameCount).toBeGreaterThan(0);

        engine.dispose();
        expect(raf!.pendingCount()).toBe(0);
      }

      // Headless environment with neither WebGL2 nor 2D context stays safe with backend === 'none'
      canvasEnv?.restore();
      canvasEnv = installCanvasMocks({ webgl2Mode: 'null', canvas2dMode: 'null' });
      const headless = createAuroraRippleEngine(
        document,
        makeResolvedAuroraCfg(),
        makeSeededRandom(99)
      );
      expect(headless.backend).toBe('none');
      expect(() => {
        headless.resize(800, 600, 1);
        headless.triggerClick(200, 200);
        headless.setPointer(100, 100);
        headless.paintNow();
        headless.dispose();
      }).not.toThrow();
    });

    it('recovers to Canvas 2D on a fresh canvas when WebGL2 context acquisition succeeds but shader compile/link fails (WHATWG Canvas context-mode lock)', () => {
      for (const mode of ['compile-fail', 'link-fail', 'partial-null-program'] as const) {
        canvasEnv?.restore();
        canvasEnv = installCanvasMocks({ webgl2Mode: mode, canvas2dMode: 'full' });

        const engine = createAuroraRippleEngine(
          document,
          makeResolvedAuroraCfg({ palette: 'amber', motionSpeed: 1.0 }),
          makeSeededRandom(77)
        );
        // Per WHATWG HTML Canvas spec, a canvas that already acquired a webgl2 context
        // permanently returns null from getContext('2d'). The engine must replace the
        // locked canvas before falling back to Canvas 2D so users never get a blank 'none' stage.
        expect(engine.backend, `mode=${mode} must downgrade to canvas2d on a fresh canvas`).toBe(
          'canvas2d'
        );
        expect(engine.getDiagnostics().backend).toBe('canvas2d');

        expect(() => {
          engine.resize(960, 540, 1);
          engine.triggerClick(480, 270);
          raf!.advanceFrames(3, 34);
        }).not.toThrow();

        expect(canvasEnv.stats.canvas2dDraws).toBeGreaterThan(0);
        expect(canvasEnv.stats.getImageDataCalls).toBe(0);

        engine.dispose();
        expect(raf!.pendingCount()).toBe(0);
      }
    });
  });

  describe('3. PerfGovernor, MotionTier & Split-Rate 0 FPS Invariants', () => {
    it('hard-pauses to 0 FPS on scrolling, streaming, blurred, and hidden, and resumes immediately on active', () => {
      canvasEnv = installCanvasMocks({ webgl2Mode: 'full', canvas2dMode: 'full' });
      const h = createPluginHarness(makeDefaultConfig());
      activeHarnesses.push(h);
      const ac = new AbortController();
      activeControllers.push(ac);

      wallpaperPlugin.mount(h.ctx, ac.signal);
      // Flush initial DomEventHub scheduleWrite
      raf!.flushNext(16);

      const stage = document.getElementById(STAGE_ID);
      expect(stage).not.toBeNull();
      expect(stage!.querySelector('canvas[data-apogee-stage-kind="aurora-ripple"]')).not.toBeNull();
      expect(raf!.pendingCount()).toBeGreaterThan(0);

      const suspendStates: ActivityState[] = ['scrolling', 'streaming', 'blurred', 'hidden'];
      for (const state of suspendStates) {
        wallpaperPlugin.onActivity?.(state);
        expect(raf!.pendingCount(), `state=${state} must hard-pause to 0 FPS`).toBe(0);

        // Pointer & click activity during suspension must NOT re-arm rAF
        window.dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientX: 400, clientY: 300 }));
        window.dispatchEvent(new PointerEvent('pointermove', { clientX: 420, clientY: 310 }));
        expect(raf!.pendingCount(), `pointer events during ${state} must keep 0 FPS`).toBe(0);

        // Instant resume on active
        wallpaperPlugin.onActivity?.('active');
        expect(raf!.pendingCount(), `returning to active from ${state} must resume`).toBeGreaterThan(0);
        const drawsBefore = canvasEnv.stats.drawCalls;
        raf!.advanceFrames(2, 40);
        expect(canvasEnv.stats.drawCalls).toBeGreaterThan(drawsBefore);
      }

      // Typing & Idle do NOT hard-pause
      for (const nonSuspend of ['typing', 'idle'] as const) {
        wallpaperPlugin.onActivity?.(nonSuspend);
        expect(raf!.pendingCount(), `state=${nonSuspend} must not hard-pause`).toBeGreaterThan(0);
      }

      // Opt-out flags pauseOnStreaming: false / pauseOnBlur: false allow continuous rendering
      const optOutCfg = makeDefaultConfig({
        wallpaper: { pauseOnStreaming: false, pauseOnBlur: false },
      });
      h.setConfig(optOutCfg);
      wallpaperPlugin.onConfig?.(optOutCfg);
      raf!.flushNext(16);
      for (const state of suspendStates) {
        wallpaperPlugin.onActivity?.(state);
        expect(raf!.pendingCount(), `opt-out state=${state} should remain running`).toBeGreaterThan(0);
      }
    });

    it('renders a static frame and enforces 0 FPS under motionTier reduced/off and OS prefers-reduced-motion: reduce even under clicks and hover', () => {
      canvasEnv = installCanvasMocks({ webgl2Mode: 'full', canvas2dMode: 'full' });

      // Direct engine check for both 'reduced' and 'off'
      for (const tier of ['reduced', 'off'] as const) {
        const engine = createAuroraRippleEngine(
          document,
          makeResolvedAuroraCfg({ motionTier: tier, motionSpeed: 1.5, clickRipple: true, interactiveHover: true }),
          makeSeededRandom(5)
        );
        engine.resize(1280, 720, 1);
        expect(engine.getDiagnostics().frameCount).toBeGreaterThanOrEqual(1);
        expect(engine.getDiagnostics().running).toBe(false);
        expect(raf!.pendingCount()).toBe(0);

        // Clicks and pointer moves MUST NOT wake the loop
        engine.triggerClick(640, 360);
        engine.setPointer(500, 300);
        expect(engine.getDiagnostics().running).toBe(false);
        expect(raf!.pendingCount()).toBe(0);
        engine.dispose();
      }

      // End-to-end plugin check for OS prefers-reduced-motion: reduce
      mediaMock!.setReduced(true);
      const h = createPluginHarness(makeDefaultConfig({ theme: { motion: 'precision' } }));
      activeHarnesses.push(h);
      const ac = new AbortController();
      activeControllers.push(ac);

      wallpaperPlugin.mount(h.ctx, ac.signal);
      raf!.flushNext(16);

      // Initial static frame drawn, zero rAF loop running
      expect(canvasEnv.stats.drawCalls).toBeGreaterThanOrEqual(3);
      expect(raf!.pendingCount()).toBe(0);

      // Click & hover under OS reduced motion still keep 0 FPS
      window.dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientX: 600, clientY: 360 }));
      window.dispatchEvent(new PointerEvent('pointermove', { clientX: 620, clientY: 380 }));
      expect(raf!.pendingCount()).toBe(0);

      // Disabling OS reduced motion dynamically resumes live animation
      mediaMock!.setReduced(false);
      expect(raf!.pendingCount()).toBeGreaterThan(0);

      // Re-enabling OS reduced motion dynamically stops loop back to 0 FPS
      mediaMock!.setReduced(true);
      expect(raf!.pendingCount()).toBe(0);
    });

    it('keeps motionSpeed === 0 at 0 FPS while idle, wakes ONLY on click ripple, and automatically returns to 0 FPS once ripples and impulses decay', () => {
      canvasEnv = installCanvasMocks({ webgl2Mode: 'full', canvas2dMode: 'full' });

      const engine = createAuroraRippleEngine(
        document,
        makeResolvedAuroraCfg({
          motionTier: 'precision',
          motionSpeed: 0,
          clickRipple: true,
          interactiveHover: false,
        }),
        makeSeededRandom(314)
      );

      engine.resize(1024, 600, 1);
      const staticFrameCount = engine.getDiagnostics().frameCount;
      expect(staticFrameCount).toBeGreaterThanOrEqual(1);
      expect(engine.getDiagnostics().running).toBe(false);
      expect(raf!.pendingCount()).toBe(0);

      // Pointer hover with interactiveHover: false must NOT wake engine
      engine.setPointer(500, 300);
      expect(engine.getDiagnostics().running).toBe(false);
      expect(raf!.pendingCount()).toBe(0);

      // Click wakes engine immediately
      engine.triggerClick(512, 300);
      expect(engine.getDiagnostics().running).toBe(true);
      expect(engine.getDiagnostics().activeImpulses).toBe(1);
      expect(engine.getDiagnostics().waveActive).toBe(true);
      expect(raf!.pendingCount()).toBeGreaterThan(0);

      // Advance time until both 2D wave PDE and 4-slot impulses settle completely
      let settled = false;
      for (let i = 0; i < 600; i += 1) {
        if (raf!.pendingCount() === 0) {
          settled = true;
          break;
        }
        raf!.flushNext(34);
      }

      expect(settled).toBe(true);
      expect(raf!.pendingCount()).toBe(0);
      const finalDiag = engine.getDiagnostics();
      expect(finalDiag.frameCount).toBeGreaterThan(staticFrameCount);
      expect(finalDiag.running).toBe(false);
      expect(finalDiag.waveActive).toBe(false);
      expect(finalDiag.activeImpulses).toBe(0);

      engine.dispose();
    });
  });

  describe('4. Click Filtering & Zero-Residue Teardown', () => {
    it('triggers ripple only on primary clicks outside #apogee-console-host (including ShadowRoot composedPath) and honors clickRipple: false', () => {
      canvasEnv = installCanvasMocks({ webgl2Mode: 'full', canvas2dMode: 'full' });
      const cfg = makeDefaultConfig({
        auroraRipple: {
          motionSpeed: 0,
          clickRipple: true,
          interactiveHover: false,
        },
      });
      const h = createPluginHarness(cfg);
      activeHarnesses.push(h);
      const ac = new AbortController();
      activeControllers.push(ac);

      // Mount a mock Apogee Console Shadow DOM host
      const consoleHost = document.createElement('div');
      consoleHost.id = CONSOLE_HOST_ID;
      const shadow = consoleHost.attachShadow({ mode: 'open' });
      const shadowBtn = document.createElement('button');
      shadowBtn.textContent = 'Console Control';
      shadow.appendChild(shadowBtn);
      document.body.appendChild(consoleHost);

      const workbenchArea = document.createElement('div');
      document.body.appendChild(workbenchArea);

      wallpaperPlugin.mount(h.ctx, ac.signal);
      raf!.flushNext(16);
      // Idle at 0 FPS because motionSpeed === 0 & interactiveHover === false
      expect(raf!.pendingCount()).toBe(0);

      // 1. Middle & right clicks on workbench -> IGNORED
      workbenchArea.dispatchEvent(
        new PointerEvent('pointerdown', { button: 1, clientX: 400, clientY: 300, bubbles: true, composed: true })
      );
      workbenchArea.dispatchEvent(
        new PointerEvent('pointerdown', { button: 2, clientX: 400, clientY: 300, bubbles: true, composed: true })
      );
      expect(raf!.pendingCount()).toBe(0);

      // 2. Primary click inside #apogee-console-host Light DOM -> IGNORED
      consoleHost.dispatchEvent(
        new PointerEvent('pointerdown', { button: 0, clientX: 1100, clientY: 200, bubbles: true, composed: true })
      );
      expect(raf!.pendingCount()).toBe(0);

      // 3. Primary click inside #apogee-console-host ShadowRoot (composedPath contains consoleHost) -> IGNORED
      shadowBtn.dispatchEvent(
        new PointerEvent('pointerdown', { button: 0, clientX: 1120, clientY: 240, bubbles: true, composed: true })
      );
      expect(raf!.pendingCount()).toBe(0);

      // 4. Primary click on normal workbench -> ACCEPTED (wakes engine!)
      workbenchArea.dispatchEvent(
        new PointerEvent('pointerdown', { button: 0, clientX: 500, clientY: 350, bubbles: true, composed: true })
      );
      expect(raf!.pendingCount()).toBeGreaterThan(0);

      // Let ripple settle back to 0 FPS
      for (let i = 0; i < 600 && raf!.pendingCount() > 0; i += 1) {
        raf!.flushNext(34);
      }
      expect(raf!.pendingCount()).toBe(0);

      // 5. clickRipple: false ignores even primary workbench clicks
      const disabledClickCfg = makeDefaultConfig({
        auroraRipple: {
          motionSpeed: 0,
          clickRipple: false,
          interactiveHover: false,
        },
      });
      h.setConfig(disabledClickCfg);
      wallpaperPlugin.onConfig?.(disabledClickCfg);
      raf!.flushNext(16);
      expect(raf!.pendingCount()).toBe(0);

      workbenchArea.dispatchEvent(
        new PointerEvent('pointerdown', { button: 0, clientX: 500, clientY: 350, bubbles: true, composed: true })
      );
      expect(raf!.pendingCount()).toBe(0);
    });

    it('tears down #apogee-bg-stage, cancels all rAFs, disposes GPU context, and detaches all listeners on AbortController.abort()', () => {
      canvasEnv = installCanvasMocks({ webgl2Mode: 'full', canvas2dMode: 'full' });
      const h = createPluginHarness(makeDefaultConfig());
      activeHarnesses.push(h);
      const ac = new AbortController();
      activeControllers.push(ac);

      wallpaperPlugin.mount(h.ctx, ac.signal);
      raf!.flushNext(16);

      expect(document.getElementById(STAGE_ID)).not.toBeNull();
      expect(raf!.pendingCount()).toBeGreaterThan(0);

      // Trigger active ripple + hover before aborting mid-flight
      window.dispatchEvent(
        new PointerEvent('pointerdown', { button: 0, clientX: 640, clientY: 360, bubbles: true })
      );
      window.dispatchEvent(
        new PointerEvent('pointermove', { clientX: 650, clientY: 365, bubbles: true })
      );
      raf!.advanceFrames(2, 34);

      const drawsBeforeAbort = canvasEnv.stats.drawCalls;
      ac.abort();

      // Zero DOM residue, zero pending rAFs, GPU resources & context disposed
      expect(document.getElementById(STAGE_ID)).toBeNull();
      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
      expect(raf!.pendingCount()).toBe(0);
      expect(canvasEnv.stats.loseContextCalls).toBeGreaterThanOrEqual(1);
      expect(canvasEnv.stats.programsDeleted).toBe(canvasEnv.stats.programsCreated);

      // Post-abort events & callbacks must all be safe no-ops
      expect(() => {
        window.dispatchEvent(new Event('resize'));
        window.dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientX: 300, clientY: 200 }));
        window.dispatchEvent(new PointerEvent('pointermove', { clientX: 320, clientY: 220 }));
        document.dispatchEvent(new Event('mouseleave'));
        window.dispatchEvent(new Event('blur'));
        document.documentElement.setAttribute('data-apogee-palette', 'graphite-warm');
        mediaMock!.setReduced(true);
        mediaMock!.setReduced(false);
        wallpaperPlugin.onConfig?.(makeDefaultConfig());
        wallpaperPlugin.onActivity?.('active');
        wallpaperPlugin.onWallpaperStatus?.({
          workerRunning: true,
          paused: false,
          activeFps: 30,
          mediaUrl: '/media/file?p=test',
          backend: 'static-image',
          lastError: null,
        });
        wallpaperPlugin.onAdaptivePalette?.({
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
          },
          lightStops: ['#ff6b8b', '#ffca64', '#88f27a', '#4de8e0', '#6e9bff', '#d97bff'],
        });
      }).not.toThrow();

      raf!.advanceFrames(5, 34);
      expect(document.getElementById(STAGE_ID)).toBeNull();
      expect(raf!.pendingCount()).toBe(0);
      expect(canvasEnv.stats.drawCalls).toBe(drawsBeforeAbort);
      expect(mediaMock!.listenerCount()).toBe(0);
    });

    it('cleanly disposes previous AuroraRipple GPU resources across source transitions and survives poisoned engine inputs', () => {
      canvasEnv = installCanvasMocks({ webgl2Mode: 'full', canvas2dMode: 'full' });
      const h = createPluginHarness(makeDefaultConfig());
      activeHarnesses.push(h);
      const ac = new AbortController();
      activeControllers.push(ac);

      wallpaperPlugin.mount(h.ctx, ac.signal);
      raf!.flushNext(16);
      expect(canvasEnv.stats.webgl2Contexts).toBe(1);

      // Poisoned resize / pointer / click events through engine must never crash
      const stage = document.getElementById(STAGE_ID)!;
      expect(stage.querySelectorAll('canvas')).toHaveLength(1);

      // Switch to static-image -> must dispose AuroraRipple WebGL2 context and render <img>
      const staticCfg = makeDefaultConfig({
        wallpaper: { enabled: true, source: { kind: 'static-image', path: 'C:/wall.png' } },
      });
      h.setConfig(staticCfg);
      h.setStatus({
        workerRunning: true,
        paused: false,
        activeFps: 0,
        mediaUrl: '/media/file?p=wall',
        backend: 'static-image',
        lastError: null,
      });
      wallpaperPlugin.onConfig?.(staticCfg);
      wallpaperPlugin.onWallpaperStatus?.(h.ctx.getWallpaperStatus());
      raf!.flushNext(16);

      expect(canvasEnv.stats.loseContextCalls).toBeGreaterThanOrEqual(1);
      expect(canvasEnv.stats.programsDeleted).toBe(canvasEnv.stats.programsCreated);
      expect(stage.querySelectorAll('canvas')).toHaveLength(0);
      expect(stage.querySelectorAll('img')).toHaveLength(1);
      expect(raf!.pendingCount()).toBe(0);

      // Switch to none -> clears stage cleanly
      const noneCfg = makeDefaultConfig({
        wallpaper: { enabled: true, source: { kind: 'none' } },
      });
      h.setConfig(noneCfg);
      wallpaperPlugin.onConfig?.(noneCfg);
      raf!.flushNext(16);
      expect(stage.children).toHaveLength(0);
      expect(raf!.pendingCount()).toBe(0);

      // Direct engine resilience against degenerate resize / NaN pointer / NaN click
      const standalone = createAuroraRippleEngine(
        document,
        makeResolvedAuroraCfg({ motionSpeed: 1.0 }),
        makeSeededRandom(55)
      );
      expect(() => {
        standalone.resize(0, 0, 1);
        standalone.resize(-200, Number.NaN, Number.POSITIVE_INFINITY);
        standalone.triggerClick(Number.NaN, Number.POSITIVE_INFINITY);
        standalone.triggerClick(-5000, 999999);
        standalone.setPointer(Number.NaN, Number.NEGATIVE_INFINITY);
        standalone.clearPointer();
        standalone.resize(640, 360, 2);
        standalone.paintNow();
        standalone.dispose();
      }).not.toThrow();
    });
  });
});
