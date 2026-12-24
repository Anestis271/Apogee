import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DomEventHub,
  HostAdapter,
  HostLifecycleStream,
  HostPointerHub,
  LocalFontLoader,
  PerfGovernor,
  type PluginContext,
  type RpcClient,
} from '@apogee/kernel';
import type {
  ActivityState,
  ApogeeConfig,
  AuroraFrameRate,
  ColorThemePreset,
  WallpaperStatus,
} from '@apogee/protocol';
import { COLOR_THEME_PRESETS, COLOR_THEME_PRESET_ORDER } from '@apogee/soft-glass';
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
      masterIntensity: 1.08,
      pureWhiteLight: false,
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
      pauseOnBlur: true,
      pauseOnStreaming: true,
      ...overrides?.wallpaper,
      auroraRipple: {
        frameRate: 'native',
        auroraIntensity: 0.3,
        dotWaveIntensity: 0.35,
        matrixOpacity: 0.4,
        motionSpeed: 1.0,
        edgeAurora: true,
        clickRipple: true,
        interactiveHover: true,
        ...overrides?.wallpaper?.auroraRipple,
        ...overrides?.auroraRipple,
      },
      rememberedSources: {
        staticImagePath: '',
        videoLoopPath: '',
        weWorkshopId: '',
        weBakedVideoPath: '',
        weSceneTitle: '',
        ...overrides?.wallpaper?.rememberedSources,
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
    colorPreset: 'cobalt',
    frameRate: 'native',
    auroraIntensity: 0.3,
    dotWaveIntensity: 0.35,
    matrixOpacity: 0.4,
    motionSpeed: 1.0,
    edgeAurora: true,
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
    texImage2DCalls: number;
    texSubImage2DCalls: number;
    cellTexUploads: Array<{
      op: 'texImage2D' | 'texSubImage2D';
      width: number;
      height: number;
      hash: number;
      byteSum: number;
      nonZeroBytes: number;
    }>;
    drawCalls: number;
    drawnPrograms: Set<object>;
    loseContextCalls: number;
    canvas2dDraws: number;
    getImageDataCalls: number;
    lastPointerX: number;
    lastPointerY: number;
    lastPointerStrength: number;
    spectrumByProgram: Map<object, number[]>;
    spectrumFlowByProgram: Map<object, number>;
    drawnSpectrumSnapshots: Array<{
      program: object;
      uSpectrum: number[] | null;
      uSpectrumFlow: number | null;
    }>;
    canvas2dGradientStops: Array<{ offset: number; color: string }>;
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
    texImage2DCalls: 0,
    texSubImage2DCalls: 0,
    cellTexUploads: [] as Array<{
      op: 'texImage2D' | 'texSubImage2D';
      width: number;
      height: number;
      hash: number;
      byteSum: number;
      nonZeroBytes: number;
    }>,
    drawCalls: 0,
    drawnPrograms: new Set<object>(),
    loseContextCalls: 0,
    canvas2dDraws: 0,
    getImageDataCalls: 0,
    lastPointerX: Number.NaN,
    lastPointerY: Number.NaN,
    lastPointerStrength: Number.NaN,
    spectrumByProgram: new Map<object, number[]>(),
    spectrumFlowByProgram: new Map<object, number>(),
    drawnSpectrumSnapshots: [] as Array<{
      program: object;
      uSpectrum: number[] | null;
      uSpectrumFlow: number | null;
    }>,
    canvas2dGradientStops: [] as Array<{ offset: number; color: string }>,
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
        texImage2D: vi.fn((...args: unknown[]) => {
          stats.texImage2DCalls += 1;
          const maybeData = args.length >= 9 ? args[8] : null;
          if (maybeData instanceof Uint8Array) {
            let hash = 0x811c9dc5;
            let byteSum = 0;
            let nonZeroBytes = 0;
            for (let i = 0; i < maybeData.length; i += 1) {
              const b = maybeData[i];
              hash ^= b;
              hash = Math.imul(hash, 0x01000193) >>> 0;
              byteSum += b;
              if (b !== 0) nonZeroBytes += 1;
            }
            stats.cellTexUploads.push({
              op: 'texImage2D',
              width: Number(args[3]),
              height: Number(args[4]),
              hash: hash >>> 0,
              byteSum,
              nonZeroBytes,
            });
          }
        }),
        texSubImage2D: vi.fn((...args: unknown[]) => {
          stats.texSubImage2DCalls += 1;
          const maybeData = args.length >= 9 ? args[8] : null;
          let hash = 0x811c9dc5;
          let byteSum = 0;
          let nonZeroBytes = 0;
          if (maybeData instanceof Uint8Array) {
            for (let i = 0; i < maybeData.length; i += 1) {
              const b = maybeData[i];
              hash ^= b;
              hash = Math.imul(hash, 0x01000193) >>> 0;
              byteSum += b;
              if (b !== 0) nonZeroBytes += 1;
            }
          }
          stats.cellTexUploads.push({
            op: 'texSubImage2D',
            width: args.length >= 9 ? Number(args[4]) : 0,
            height: args.length >= 9 ? Number(args[5]) : 0,
            hash: hash >>> 0,
            byteSum,
            nonZeroBytes,
          });
        }),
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
        uniform1f: vi.fn((loc: WebGLUniformLocation | null, v: number) => {
          const name = (loc as unknown as { name?: string } | null)?.name;
          if (name === 'uPointerStrength') stats.lastPointerStrength = v;
          if (name === 'uSpectrumFlow' && activeProgram) {
            stats.spectrumFlowByProgram.set(activeProgram, v);
          }
        }),
        uniform2f: vi.fn((loc: WebGLUniformLocation | null, x: number, y: number) => {
          const name = (loc as unknown as { name?: string } | null)?.name;
          if (name === 'uPointer') {
            stats.lastPointerX = x;
            stats.lastPointerY = y;
          }
        }),
        uniform3f: vi.fn(),
        uniform4f: vi.fn(),
        uniform1fv: vi.fn(),
        uniform2fv: vi.fn(),
        uniform3fv: vi.fn((loc: WebGLUniformLocation | null, data: Float32List) => {
          const name = (loc as unknown as { name?: string } | null)?.name;
          if ((name === 'uSpectrum' || name === 'uSpectrum[0]') && activeProgram) {
            stats.spectrumByProgram.set(activeProgram, Array.from(data));
          }
        }),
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
          if (activeProgram) {
            stats.drawnPrograms.add(activeProgram);
            stats.drawnSpectrumSnapshots.push({
              program: activeProgram,
              uSpectrum: stats.spectrumByProgram.get(activeProgram) ?? null,
              uSpectrumFlow: stats.spectrumFlowByProgram.get(activeProgram) ?? null,
            });
          }
        }),
        drawElements: vi.fn(() => {
          stats.drawCalls += 1;
          if (activeProgram) {
            stats.drawnPrograms.add(activeProgram);
            stats.drawnSpectrumSnapshots.push({
              program: activeProgram,
              uSpectrum: stats.spectrumByProgram.get(activeProgram) ?? null,
              uSpectrumFlow: stats.spectrumFlowByProgram.get(activeProgram) ?? null,
            });
          }
        }),
        drawArraysInstanced: vi.fn(() => {
          stats.drawCalls += 1;
          if (activeProgram) {
            stats.drawnPrograms.add(activeProgram);
            stats.drawnSpectrumSnapshots.push({
              program: activeProgram,
              uSpectrum: stats.spectrumByProgram.get(activeProgram) ?? null,
              uSpectrumFlow: stats.spectrumFlowByProgram.get(activeProgram) ?? null,
            });
          }
        }),
        drawElementsInstanced: vi.fn(() => {
          stats.drawCalls += 1;
          if (activeProgram) {
            stats.drawnPrograms.add(activeProgram);
            stats.drawnSpectrumSnapshots.push({
              program: activeProgram,
              uSpectrum: stats.spectrumByProgram.get(activeProgram) ?? null,
              uSpectrumFlow: stats.spectrumFlowByProgram.get(activeProgram) ?? null,
            });
          }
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

      const makeGrad = () => ({
        addColorStop: vi.fn((offset: number, color: string) => {
          stats.canvas2dGradientStops.push({ offset, color });
        }),
      });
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

function createPluginHarness(
  initialConfig = makeDefaultConfig(),
  options?: { pointer?: HostPointerHub }
) {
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
    pointer: options?.pointer,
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
      lifecycle.dispose();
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
          frameRate: '999' as unknown as 'native',
          auroraIntensity: Number.NaN,
          dotWaveIntensity: 99,
          matrixOpacity: -4,
          motionSpeed: Number.POSITIVE_INFINITY,
          edgeAurora: false,
          clickRipple: false,
          interactiveHover: false,
        },
        'invalid-preset' as ColorThemePreset,
        999,
        'precision',
        '   '
      );
      expect(poisoned.colorPreset).toBe('prism');
      expect(poisoned.auroraIntensity).toBe(0.3);
      expect(poisoned.dotWaveIntensity).toBe(1.5);
      expect(poisoned.matrixOpacity).toBe(0.0);
      expect(poisoned.motionSpeed).toBe(1.0);
      expect(poisoned.clickRipple).toBe(false);
      expect(poisoned.interactiveHover).toBe(false);
      expect(poisoned.maxFps).toBe(60);
      expect(poisoned.monoFamily.trim().length).toBeGreaterThan(0);

      const defaulted = sanitizeAuroraConfig(undefined, undefined, Number.NaN, 'reduced', 'JetBrains Mono');
      expect(defaulted.colorPreset).toBe('prism');
      expect(defaulted.auroraIntensity).toBe(0.3);
      expect(defaulted.dotWaveIntensity).toBe(0.35);
      expect(defaulted.matrixOpacity).toBe(0.4);
      expect(defaulted.motionSpeed).toBe(1.0);
      expect(defaulted.clickRipple).toBe(true);
      expect(defaulted.interactiveHover).toBe(true);
      expect(defaulted.maxFps).toBe(30);
      expect(defaulted.motionTier).toBe('reduced');

      // resolveAuroraColors produces valid [0, 1] RGB channels and 6-stop spectrum across all 6 presets in both dark & light
      const presets: ColorThemePreset[] = [
        'prism',
        'aurora',
        'cobalt',
        'nebula',
        'amber',
        'mono',
      ];
      for (const scheme of ['dark', 'light'] as const) {
        document.documentElement.setAttribute('data-apogee-scheme', scheme);
        document.documentElement.setAttribute('data-apogee-color-theme', 'prism');

        for (const preset of presets) {
          const colors = resolveAuroraColors(preset, 'Maple Mono', document.documentElement);
          expect(colors.isLight).toBe(scheme === 'light');
          expect(colors.fontFamily).toContain('Maple Mono');
          expect(colors.spectrumStops).toHaveLength(6);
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
            ...colors.spectrumStops,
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
        makeResolvedAuroraCfg({ colorPreset: 'aurora', motionSpeed: 1.0 }),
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
        makeResolvedAuroraCfg({ colorPreset: 'cobalt', motionSpeed: 1.0 }),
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
        makeResolvedAuroraCfg({ colorPreset: 'cobalt', motionSpeed: 1.0 }),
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
          makeResolvedAuroraCfg({ colorPreset: 'nebula', motionSpeed: 1.0 }),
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
          makeResolvedAuroraCfg({ colorPreset: 'amber', motionSpeed: 1.0 }),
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
            success: '#42d98e',
            warning: '#f5b041',
            error: '#f87171',
            link: '#7aa7ff',
            codeForeground: '#cfd9f0',
            uiGradientStops: ['#ff6b8b', '#ffca64', '#88f27a', '#4de8e0', '#6e9bff', '#d97bff'],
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
            uiGradientStops: ['#d13962', '#b87400', '#20994f', '#008c99', '#2b5ce6', '#8d3fd1'],
          },
          lightStops: ['#ff6b8b', '#ffca64', '#88f27a', '#4de8e0', '#6e9bff', '#d97bff'],
          isMonochrome: false,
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
        wallpaper: { source: { kind: 'static-image', path: 'C:/wall.png' } },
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
        wallpaper: { source: { kind: 'none' } },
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

  describe('5. AuroraFrameRate Cadence, Zero Idle Throttling & cellData Dirty-Skip Optimization', () => {
    it('sanitizeAuroraConfig accepts native/60/30 verbatim and falls back to native for missing or poisoned inputs', () => {
      const baseAurora = makeDefaultConfig().wallpaper.auroraRipple;
      for (const valid of ['native', '60', '30'] as const) {
        const sanitized = sanitizeAuroraConfig(
          { ...baseAurora, frameRate: valid },
          'prism',
          30,
          'precision',
          'Maple Mono'
        );
        expect(sanitized.frameRate).toBe(valid);
      }

      // Missing raw config or missing frameRate defaults to 'native'
      expect(sanitizeAuroraConfig(undefined, 'prism', 30, 'precision', 'Maple Mono').frameRate).toBe('native');
      expect(
        sanitizeAuroraConfig(
          {} as unknown as ApogeeConfig['wallpaper']['auroraRipple'],
          'prism',
          30,
          'precision',
          'Maple Mono'
        ).frameRate
      ).toBe('native');

      const poisonedValues: unknown[] = [
        undefined,
        null,
        '',
        '   ',
        '120',
        '144',
        '180',
        '240',
        '0',
        '-30',
        'Native',
        'NATIVE',
        '60fps',
        'fps60',
        '30 ',
        ' native',
        60,
        30,
        120,
        0,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        true,
        false,
        {},
        [],
      ];
      for (const bad of poisonedValues) {
        const sanitized = sanitizeAuroraConfig(
          { ...baseAurora, frameRate: bad as AuroraFrameRate },
          'prism',
          30,
          'precision',
          'Maple Mono'
        );
        expect(sanitized.frameRate, `poisoned frameRate=${String(bad)} must fall back to 'native'`).toBe(
          'native'
        );
      }
    });

    it('enforces exact 1:1 native cadence at 180Hz/240Hz, throttles 60/30 FPS cleanly (even under active click waves & hover), handles 60Hz jitter & dynamic switching, and mirrors cadence on Canvas 2D fallback', () => {
      canvasEnv = installCanvasMocks({ webgl2Mode: 'full', canvas2dMode: 'full' });

      // 1. frameRate: 'native' paints 1:1 on EVERY rAF at 180Hz and 240Hz regardless of wallpaper.maxFps: 15
      const nativeEngine = createAuroraRippleEngine(
        document,
        makeResolvedAuroraCfg({ frameRate: 'native', maxFps: 15, motionSpeed: 1.0 }),
        makeSeededRandom(101)
      );
      nativeEngine.resize(1280, 720, 1);

      const before180 = nativeEngine.getDiagnostics().frameCount;
      raf!.advanceFrames(180, 1000 / 180);
      expect(nativeEngine.getDiagnostics().frameCount - before180).toBe(180);

      const before240 = nativeEngine.getDiagnostics().frameCount;
      raf!.advanceFrames(240, 1000 / 240);
      expect(nativeEngine.getDiagnostics().frameCount - before240).toBe(240);

      // Jittered ultra-high refresh steps (alternating 3.8ms / 4.5ms) still paint 1:1
      const beforeJitterNative = nativeEngine.getDiagnostics().frameCount;
      for (let i = 0; i < 60; i += 1) {
        raf!.flushNext(i % 2 === 0 ? 3.8 : 4.5);
      }
      expect(nativeEngine.getDiagnostics().frameCount - beforeJitterNative).toBe(60);
      nativeEngine.dispose();

      // 2. frameRate: '60' throttles 180Hz & 240Hz to ~60 FPS, holds ~60 FPS on jittery 60Hz, and never bypasses cap on clicks
      canvasEnv.setContextLost(false);
      const engine60 = createAuroraRippleEngine(
        document,
        makeResolvedAuroraCfg({ frameRate: '60', maxFps: 30, motionSpeed: 1.0, clickRipple: true }),
        makeSeededRandom(202)
      );
      engine60.resize(1280, 720, 1);

      const f60At180Before = engine60.getDiagnostics().frameCount;
      raf!.advanceFrames(180, 1000 / 180); // 1.0s at 180Hz
      const f60At180 = engine60.getDiagnostics().frameCount - f60At180Before;
      expect(f60At180).toBeGreaterThanOrEqual(57);
      expect(f60At180).toBeLessThanOrEqual(63);

      const f60At240Before = engine60.getDiagnostics().frameCount;
      raf!.advanceFrames(240, 1000 / 240); // 1.0s at 240Hz
      const f60At240 = engine60.getDiagnostics().frameCount - f60At240Before;
      expect(f60At240).toBeGreaterThanOrEqual(57);
      expect(f60At240).toBeLessThanOrEqual(63);

      // Active click waves under '60' at 180Hz MUST remain capped at ~60 FPS
      engine60.triggerClick(640, 360);
      const f60ClickBefore = engine60.getDiagnostics().frameCount;
      for (let i = 0; i < 180; i += 1) {
        if (i === 45 || i === 90 || i === 135) engine60.triggerClick(300 + i * 3, 300);
        raf!.flushNext(1000 / 180);
      }
      const f60ClickFrames = engine60.getDiagnostics().frameCount - f60ClickBefore;
      expect(f60ClickFrames).toBeGreaterThanOrEqual(57);
      expect(f60ClickFrames).toBeLessThanOrEqual(63);

      // Real-world 60Hz VSync jitter (alternating 16.0ms / 17.3ms AND slight early VSync 16.5ms)
      // must NOT catastrophically halve to 30 FPS
      const f60JitterBefore = engine60.getDiagnostics().frameCount;
      for (let i = 0; i < 60; i += 1) {
        raf!.flushNext(i % 2 === 0 ? 16.0 : 17.3);
      }
      const f60JitterFrames = engine60.getDiagnostics().frameCount - f60JitterBefore;
      expect(f60JitterFrames).toBeGreaterThanOrEqual(55);

      const f60EarlyVsyncBefore = engine60.getDiagnostics().frameCount;
      raf!.advanceFrames(60, 16.5);
      const f60EarlyVsyncFrames = engine60.getDiagnostics().frameCount - f60EarlyVsyncBefore;
      expect(f60EarlyVsyncFrames).toBeGreaterThanOrEqual(55);
      engine60.dispose();

      // 3. frameRate: '30' throttles 180Hz & 240Hz to ~30 FPS, including under active click waves & hover wake
      canvasEnv.setContextLost(false);
      const engine30 = createAuroraRippleEngine(
        document,
        makeResolvedAuroraCfg({
          frameRate: '30',
          maxFps: 60,
          motionSpeed: 1.0,
          clickRipple: true,
          interactiveHover: true,
        }),
        makeSeededRandom(303)
      );
      engine30.resize(1280, 720, 1);

      const f30At180Before = engine30.getDiagnostics().frameCount;
      raf!.advanceFrames(180, 1000 / 180); // 1.0s at 180Hz
      const f30At180 = engine30.getDiagnostics().frameCount - f30At180Before;
      expect(f30At180).toBeGreaterThanOrEqual(28);
      expect(f30At180).toBeLessThanOrEqual(32);

      const f30At240Before = engine30.getDiagnostics().frameCount;
      raf!.advanceFrames(240, 1000 / 240); // 1.0s at 240Hz
      const f30At240 = engine30.getDiagnostics().frameCount - f30At240Before;
      expect(f30At240).toBeGreaterThanOrEqual(28);
      expect(f30At240).toBeLessThanOrEqual(32);

      // Active click storms + continuous hover wake MUST NEVER bypass explicit 30 FPS cap
      engine30.triggerClick(640, 360);
      expect(engine30.getDiagnostics().waveActive).toBe(true);
      const f30ClickBefore = engine30.getDiagnostics().frameCount;
      for (let i = 0; i < 180; i += 1) {
        engine30.setPointer(200 + (i % 800), 250 + (i % 200));
        if (i === 40 || i === 80 || i === 120) {
          engine30.triggerClick(320 + i * 2, 340);
        }
        raf!.flushNext(1000 / 180);
      }
      const f30ClickFrames = engine30.getDiagnostics().frameCount - f30ClickBefore;
      expect(f30ClickFrames).toBeGreaterThanOrEqual(28);
      expect(f30ClickFrames).toBeLessThanOrEqual(32);

      // Adversarial timestamp anomaly: huge 5-second jump paints at most 1 frame & resumes clean 30 FPS
      const beforeJump = engine30.getDiagnostics().frameCount;
      raf!.flushNext(5000);
      expect(engine30.getDiagnostics().frameCount - beforeJump).toBeLessThanOrEqual(1);
      const afterJumpBefore = engine30.getDiagnostics().frameCount;
      raf!.advanceFrames(180, 1000 / 180);
      const afterJumpFrames = engine30.getDiagnostics().frameCount - afterJumpBefore;
      expect(afterJumpFrames).toBeGreaterThanOrEqual(28);
      expect(afterJumpFrames).toBeLessThanOrEqual(32);

      // Real-world 30Hz slight early VSync (33.0ms) must NOT halve to 15 FPS
      const f30EarlyVsyncBefore = engine30.getDiagnostics().frameCount;
      raf!.advanceFrames(30, 33.0);
      const f30EarlyVsyncFrames = engine30.getDiagnostics().frameCount - f30EarlyVsyncBefore;
      expect(f30EarlyVsyncFrames).toBeGreaterThanOrEqual(27);

      // 4. Live dynamic updateConfig switching on the same engine instance ('30' -> '60' -> 'native' -> '30')
      engine30.updateConfig(makeResolvedAuroraCfg({ frameRate: '60', motionSpeed: 1.0 }));
      const dyn60Before = engine30.getDiagnostics().frameCount;
      raf!.advanceFrames(90, 1000 / 180); // 0.5s at 180Hz -> ~30 frames
      const dyn60 = engine30.getDiagnostics().frameCount - dyn60Before;
      expect(dyn60).toBeGreaterThanOrEqual(28);
      expect(dyn60).toBeLessThanOrEqual(32);

      engine30.updateConfig(makeResolvedAuroraCfg({ frameRate: 'native', motionSpeed: 1.0 }));
      const dynNativeBefore = engine30.getDiagnostics().frameCount;
      raf!.advanceFrames(90, 1000 / 180); // 0.5s at 180Hz -> exact 90 frames
      expect(engine30.getDiagnostics().frameCount - dynNativeBefore).toBe(90);

      engine30.updateConfig(makeResolvedAuroraCfg({ frameRate: '30', motionSpeed: 1.0 }));
      const dyn30Before = engine30.getDiagnostics().frameCount;
      raf!.advanceFrames(90, 1000 / 180); // 0.5s at 180Hz -> ~15 frames
      const dyn30 = engine30.getDiagnostics().frameCount - dyn30Before;
      expect(dyn30).toBeGreaterThanOrEqual(14);
      expect(dyn30).toBeLessThanOrEqual(16);
      engine30.dispose();

      // 5. Canvas 2D fallback respects the exact same native / 60 / 30 cadence
      canvasEnv.restore();
      canvasEnv = installCanvasMocks({ webgl2Mode: 'null', canvas2dMode: 'full' });
      const c2d = createAuroraRippleEngine(
        document,
        makeResolvedAuroraCfg({ frameRate: 'native', motionSpeed: 1.0 }),
        makeSeededRandom(404)
      );
      expect(c2d.backend).toBe('canvas2d');
      c2d.resize(960, 540, 1);

      const c2dNative0 = c2d.getDiagnostics().frameCount;
      raf!.advanceFrames(60, 1000 / 180);
      expect(c2d.getDiagnostics().frameCount - c2dNative0).toBe(60);

      c2d.updateConfig(makeResolvedAuroraCfg({ frameRate: '60', motionSpeed: 1.0 }));
      const c2d60_0 = c2d.getDiagnostics().frameCount;
      raf!.advanceFrames(60, 1000 / 180);
      const c2d60 = c2d.getDiagnostics().frameCount - c2d60_0;
      expect(c2d60).toBeGreaterThanOrEqual(19);
      expect(c2d60).toBeLessThanOrEqual(21);

      c2d.updateConfig(makeResolvedAuroraCfg({ frameRate: '30', motionSpeed: 1.0 }));
      const c2d30_0 = c2d.getDiagnostics().frameCount;
      raf!.advanceFrames(60, 1000 / 180);
      const c2d30 = c2d.getDiagnostics().frameCount - c2d30_0;
      expect(c2d30).toBeGreaterThanOrEqual(9);
      expect(c2d30).toBeLessThanOrEqual(11);
      c2d.dispose();
    });

    it('sustains configured frameRate (native, 60, 30) with ZERO idle/typing down-throttling in wallpaperPlugin while still hard-pausing on blurred/hidden/scrolling/streaming', () => {
      const rateSpecs: Array<{
        rate: AuroraFrameRate;
        minFramesPerSec: number;
        maxFramesPerSec: number;
      }> = [
        { rate: 'native', minFramesPerSec: 180, maxFramesPerSec: 180 },
        { rate: '60', minFramesPerSec: 57, maxFramesPerSec: 63 },
        { rate: '30', minFramesPerSec: 28, maxFramesPerSec: 32 },
      ];

      for (const { rate, minFramesPerSec, maxFramesPerSec } of rateSpecs) {
        canvasEnv?.restore();
        canvasEnv = installCanvasMocks({ webgl2Mode: 'full', canvas2dMode: 'full' });

        // Explicitly keep wallpaper.maxFps: 30 to verify it never caps AuroraRipple's frameRate
        const cfg = makeDefaultConfig({
          wallpaper: { maxFps: 30, pauseOnBlur: true, pauseOnStreaming: true },
          auroraRipple: { frameRate: rate, motionSpeed: 1.0 },
        });
        const h = createPluginHarness(cfg);
        activeHarnesses.push(h);
        const ac = new AbortController();
        activeControllers.push(ac);

        wallpaperPlugin.mount(h.ctx, ac.signal);
        raf!.flushNext(16);

        // Measure WebGL2 draw calls per painted frame via 1 single forced active native-like tick
        // All 3 passes execute on every painted frame (aurora + dot wave + matrix)
        const measureFramesOverOneSecAt180Hz = (): number => {
          const drawsBefore = canvasEnv!.stats.drawCalls;
          raf!.advanceFrames(180, 1000 / 180);
          const deltaDraws = canvasEnv!.stats.drawCalls - drawsBefore;
          expect(deltaDraws % 3).toBe(0);
          return deltaDraws / 3;
        };

        // Active state baseline
        wallpaperPlugin.onActivity?.('active');
        const activeFrames = measureFramesOverOneSecAt180Hz();
        expect(activeFrames, `rate=${rate} active`).toBeGreaterThanOrEqual(minFramesPerSec);
        expect(activeFrames, `rate=${rate} active`).toBeLessThanOrEqual(maxFramesPerSec);

        // Idle state: MUST sustain identical configured rate (ZERO 12 FPS idle throttling!)
        wallpaperPlugin.onActivity?.('idle');
        expect(raf!.pendingCount()).toBeGreaterThan(0);
        const idleFrames = measureFramesOverOneSecAt180Hz();
        expect(idleFrames, `rate=${rate} idle must NOT drop to 12 FPS`).toBeGreaterThanOrEqual(
          minFramesPerSec
        );
        expect(idleFrames, `rate=${rate} idle`).toBeLessThanOrEqual(maxFramesPerSec);
        expect(Math.abs(idleFrames - activeFrames)).toBeLessThanOrEqual(2);

        // Typing state: MUST sustain identical configured rate
        wallpaperPlugin.onActivity?.('typing');
        expect(raf!.pendingCount()).toBeGreaterThan(0);
        const typingFrames = measureFramesOverOneSecAt180Hz();
        expect(typingFrames, `rate=${rate} typing`).toBeGreaterThanOrEqual(minFramesPerSec);
        expect(typingFrames, `rate=${rate} typing`).toBeLessThanOrEqual(maxFramesPerSec);
        expect(Math.abs(typingFrames - activeFrames)).toBeLessThanOrEqual(2);

        // Hard-pause states MUST still enforce 0 FPS regardless of frameRate
        for (const suspendState of ['scrolling', 'streaming', 'blurred', 'hidden'] as const) {
          wallpaperPlugin.onActivity?.(suspendState);
          expect(raf!.pendingCount(), `rate=${rate} state=${suspendState} must hard-pause`).toBe(0);
          const d0 = canvasEnv.stats.drawCalls;
          raf!.advanceFrames(30, 1000 / 180);
          expect(canvasEnv.stats.drawCalls).toBe(d0);
        }

        // Resuming directly to 'idle' (window focused, user not typing) resumes full configured rate
        wallpaperPlugin.onActivity?.('idle');
        expect(raf!.pendingCount()).toBeGreaterThan(0);
        const resumedIdleFrames = measureFramesOverOneSecAt180Hz();
        expect(resumedIdleFrames, `rate=${rate} resumed idle`).toBeGreaterThanOrEqual(
          minFramesPerSec
        );
        expect(resumedIdleFrames, `rate=${rate} resumed idle`).toBeLessThanOrEqual(maxFramesPerSec);

        ac.abort();
        h.dispose();
        activeControllers.pop();
        activeHarnesses.pop();
      }
    });

    it('skips redundant cellData uploads in steady-state high-FPS rendering and promptly invalidates on tick, driftCols, matrixOpacity, refreshTheme, resize, webglcontextrestored, and click waves (returning to skip post-decay)', () => {
      canvasEnv = installCanvasMocks({ webgl2Mode: 'full', canvas2dMode: 'full' });

      // Part A: Steady-state 180Hz dirty-skip & tick (2 Hz) / driftCols boundary invalidation
      const engine = createAuroraRippleEngine(
        document,
        makeResolvedAuroraCfg({
          frameRate: 'native',
          motionSpeed: 1.0,
          matrixOpacity: 0.38,
          interactiveHover: true,
        }),
        makeSeededRandom(505)
      );
      expect(engine.backend).toBe('webgl2');
      engine.resize(1280, 720, 1);

      const dInit = engine.getDiagnostics();
      const texSubInit = canvasEnv.stats.texSubImage2DCalls;
      const cellUploadsInit = canvasEnv.stats.cellTexUploads.length;
      expect(dInit.frameCount).toBeGreaterThanOrEqual(1);
      expect(dInit.cellUploadCount).toBeGreaterThanOrEqual(1);
      expect(cellUploadsInit).toBe(dInit.cellUploadCount);
      const initHash = canvasEnv.stats.cellTexUploads.at(-1)?.hash;
      expect(initHash).toBeDefined();

      // 60 frames over ~333.3ms at 180Hz (< 384.6ms tick=1 at 1.3x baseline, < 633.5ms driftCols=1),
      // even with continuous pointer hover motion (hover must NOT dirty cellData!)
      for (let i = 0; i < 60; i += 1) {
        engine.setPointer(100 + i * 10, 200 + i * 4);
        raf!.flushNext(1000 / 180);
      }
      const dSteady = engine.getDiagnostics();
      expect(dSteady.frameCount - dInit.frameCount).toBe(60);
      expect(dSteady.cellUploadCount - dInit.cellUploadCount).toBe(0);
      expect(canvasEnv.stats.texSubImage2DCalls - texSubInit).toBe(0);

      // Cross 384.6ms glyph tick boundary at 1.3x baseline (advance 20 more frames -> ~444.4ms, still < 633.5ms driftCols)
      raf!.advanceFrames(20, 1000 / 180);
      const dAfterTick = engine.getDiagnostics();
      expect(dAfterTick.frameCount - dSteady.frameCount).toBe(20);
      expect(dAfterTick.cellUploadCount - dSteady.cellUploadCount).toBe(1);
      expect(canvasEnv.stats.texSubImage2DCalls - texSubInit).toBe(1);
      const afterTickHash = canvasEnv.stats.cellTexUploads.at(-1)?.hash;
      expect(afterTickHash).not.toBe(initHash);

      // Next 28 frames (~444.4ms -> ~600.0ms, still tick=1, driftCols=0) must skip all uploads
      const uploadsBeforeMidSteady = dAfterTick.cellUploadCount;
      const texSubBeforeMidSteady = canvasEnv.stats.texSubImage2DCalls;
      raf!.advanceFrames(28, 1000 / 180);
      expect(engine.getDiagnostics().cellUploadCount).toBe(uploadsBeforeMidSteady);
      expect(canvasEnv.stats.texSubImage2DCalls).toBe(texSubBeforeMidSteady);

      // Cross driftCols boundary (~633.5ms = (7 / 8.5) / 1.3; advance 18 frames -> ~700.0ms, still tick=1 < 769.2ms)
      raf!.advanceFrames(18, 1000 / 180);
      const dAfterDrift = engine.getDiagnostics();
      expect(dAfterDrift.cellUploadCount - uploadsBeforeMidSteady).toBe(1);
      expect(canvasEnv.stats.texSubImage2DCalls - texSubBeforeMidSteady).toBe(1);
      const afterDriftHash = canvasEnv.stats.cellTexUploads.at(-1)?.hash;
      expect(afterDriftHash).not.toBe(afterTickHash);

      // Extended 2-second 180Hz run (360 frames): cellUploadCount MUST remain tiny (< 5% of frameCount)
      const fLong0 = dAfterDrift.frameCount;
      const uLong0 = dAfterDrift.cellUploadCount;
      const tLong0 = canvasEnv.stats.texSubImage2DCalls;
      raf!.advanceFrames(360, 1000 / 180);
      const dLong = engine.getDiagnostics();
      const longFrames = dLong.frameCount - fLong0;
      const longUploads = dLong.cellUploadCount - uLong0;
      const longTexSub = canvasEnv.stats.texSubImage2DCalls - tLong0;
      expect(longFrames).toBe(360);
      expect(longUploads).toBeGreaterThanOrEqual(5); // 2.6 Hz tick over 2s at 1.3x baseline
      expect(longUploads).toBeLessThanOrEqual(12); // ~5 ticks + ~3 driftCols, far below 360
      expect(longTexSub).toBe(longUploads);
      engine.dispose();

      // Part B: Explicit invalidations (matrixOpacity including 0 roundtrip, refreshTheme, resize, webglcontextrestored)
      // Reset canvas mock environment cleanly (engine.dispose() invokes WEBGL_lose_context)
      canvasEnv.restore();
      canvasEnv = installCanvasMocks({ webgl2Mode: 'full', canvas2dMode: 'full' });
      // Use slow motionSpeed: 0.01 (1 tick = 50s, 1 driftCol = 82s) to isolate invalidation triggers deterministically
      const invEngine = createAuroraRippleEngine(
        document,
        makeResolvedAuroraCfg({
          frameRate: 'native',
          motionSpeed: 0.01,
          matrixOpacity: 0.38,
          clickRipple: true,
        }),
        makeSeededRandom(606)
      );
      invEngine.resize(1280, 720, 1);

      // Confirm steady-state zero uploads
      const u0 = invEngine.getDiagnostics().cellUploadCount;
      const t0 = canvasEnv.stats.texSubImage2DCalls;
      const sum0 = canvasEnv.stats.cellTexUploads.at(-1)!.byteSum;
      raf!.advanceFrames(25, 1000 / 180);
      expect(invEngine.getDiagnostics().cellUploadCount).toBe(u0);
      expect(canvasEnv.stats.texSubImage2DCalls).toBe(t0);

      // B1. matrixOpacity change -> immediate upload with higher opacity byteSum, then back to skipping
      invEngine.updateConfig(
        makeResolvedAuroraCfg({ frameRate: 'native', motionSpeed: 0.01, matrixOpacity: 0.9 })
      );
      raf!.flushNext(1000 / 180);
      const uAfterOp = invEngine.getDiagnostics().cellUploadCount;
      const tAfterOp = canvasEnv.stats.texSubImage2DCalls;
      expect(uAfterOp).toBe(u0 + 1);
      expect(tAfterOp).toBe(t0 + 1);
      const sumHighOp = canvasEnv.stats.cellTexUploads.at(-1)!.byteSum;
      expect(sumHighOp).toBeGreaterThan(sum0);
      raf!.advanceFrames(25, 1000 / 180);
      expect(invEngine.getDiagnostics().cellUploadCount).toBe(uAfterOp);
      expect(canvasEnv.stats.texSubImage2DCalls).toBe(tAfterOp);

      // B2. matrixOpacity 0.9 -> 0.0 -> 0.45 and 0.45 -> 0.0 -> 0.45 must invalidate & upload fresh opacity (never stale)
      invEngine.updateConfig(
        makeResolvedAuroraCfg({ frameRate: 'native', motionSpeed: 0.01, matrixOpacity: 0.0 })
      );
      raf!.advanceFrames(3, 1000 / 180);
      const uAtZero = invEngine.getDiagnostics().cellUploadCount;
      const tAtZero = canvasEnv.stats.texSubImage2DCalls;
      invEngine.updateConfig(
        makeResolvedAuroraCfg({ frameRate: 'native', motionSpeed: 0.01, matrixOpacity: 0.45 })
      );
      raf!.flushNext(1000 / 180);
      expect(invEngine.getDiagnostics().cellUploadCount).toBe(uAtZero + 1);
      expect(canvasEnv.stats.texSubImage2DCalls).toBe(tAtZero + 1);
      const sumMidOp = canvasEnv.stats.cellTexUploads.at(-1)!.byteSum;
      expect(sumMidOp).toBeLessThan(sumHighOp);
      expect(sumMidOp).toBeGreaterThan(0);

      // Returning to the exact same opacity after visiting 0.0 (0.45 -> 0.0 -> 0.45) must not break
      invEngine.updateConfig(
        makeResolvedAuroraCfg({ frameRate: 'native', motionSpeed: 0.01, matrixOpacity: 0.0 })
      );
      raf!.advanceFrames(2, 1000 / 180);
      invEngine.updateConfig(
        makeResolvedAuroraCfg({ frameRate: 'native', motionSpeed: 0.01, matrixOpacity: 0.45 })
      );
      raf!.flushNext(1000 / 180);
      expect(canvasEnv.stats.cellTexUploads.at(-1)!.byteSum).toBe(sumMidOp);

      // B3. refreshTheme() after scheme flip -> immediate upload, then back to skipping
      const uBeforeTheme = invEngine.getDiagnostics().cellUploadCount;
      const tBeforeTheme = canvasEnv.stats.texSubImage2DCalls;
      document.documentElement.setAttribute('data-apogee-scheme', 'light');
      invEngine.refreshTheme();
      raf!.flushNext(1000 / 180);
      const uAfterTheme = invEngine.getDiagnostics().cellUploadCount;
      const tAfterTheme = canvasEnv.stats.texSubImage2DCalls;
      expect(uAfterTheme).toBeGreaterThan(uBeforeTheme);
      expect(tAfterTheme - tBeforeTheme).toBe(uAfterTheme - uBeforeTheme);
      raf!.advanceFrames(25, 1000 / 180);
      expect(invEngine.getDiagnostics().cellUploadCount).toBe(uAfterTheme);
      expect(canvasEnv.stats.texSubImage2DCalls).toBe(tAfterTheme);

      // B4. resize() -> immediate upload for new grid dimensions (texImage2D or texSubImage2D), then back to skipping
      const uBeforeResize = invEngine.getDiagnostics().cellUploadCount;
      const cBeforeResize = canvasEnv.stats.cellTexUploads.length;
      invEngine.resize(1440, 810, 1);
      const uAfterResize = invEngine.getDiagnostics().cellUploadCount;
      const cAfterResize = canvasEnv.stats.cellTexUploads.length;
      expect(uAfterResize).toBe(uBeforeResize + 1);
      expect(cAfterResize).toBe(cBeforeResize + 1);
      const tAfterResize = canvasEnv.stats.texSubImage2DCalls;
      raf!.advanceFrames(25, 1000 / 180);
      expect(invEngine.getDiagnostics().cellUploadCount).toBe(uAfterResize);
      expect(canvasEnv.stats.texSubImage2DCalls).toBe(tAfterResize);

      // Part C: Click wave uploads every active/glowing frame, then returns to 0-upload dirty-skip after decay
      const preClickUploadHash = canvasEnv.stats.cellTexUploads.at(-1)!.hash;
      const uPreClick = invEngine.getDiagnostics().cellUploadCount;
      const tPreClick = canvasEnv.stats.texSubImage2DCalls;

      invEngine.triggerClick(720, 405);
      expect(invEngine.getDiagnostics().waveActive).toBe(true);

      // Active wave phase: 30 frames at 180Hz MUST upload on every frame
      raf!.advanceFrames(30, 1000 / 180);
      const dActiveClick = invEngine.getDiagnostics();
      expect(dActiveClick.cellUploadCount - uPreClick).toBe(30);
      expect(canvasEnv.stats.texSubImage2DCalls - tPreClick).toBe(30);
      expect(canvasEnv.stats.cellTexUploads.at(-1)!.hash).not.toBe(preClickUploadHash);

      // Advance until wave settles AND residual glow decays completely (glowing: true -> false)
      for (let i = 0; i < 600; i += 1) {
        raf!.flushNext(16.67);
        const cur = invEngine.getDiagnostics();
        if (!cur.waveActive && cur.activeImpulses === 0) {
          // Run extra 180 frames (~3s) so glowDecay (1.2/s) reaches exact 0 and flushes the clean frame
          raf!.advanceFrames(180, 16.67);
          break;
        }
      }
      const dPostDecay = invEngine.getDiagnostics();
      expect(dPostDecay.waveActive).toBe(false);
      expect(dPostDecay.activeImpulses).toBe(0);

      // Final uploaded cellData after decay MUST be clean (no stale frozen glow left on GPU!)
      expect(canvasEnv.stats.cellTexUploads.at(-1)!.hash).toBe(preClickUploadHash);

      // Subsequent 60 steady frames at 180Hz MUST return to skipping 100% of texSubImage2D uploads
      const fPost0 = dPostDecay.frameCount;
      const uPost0 = dPostDecay.cellUploadCount;
      const tPost0 = canvasEnv.stats.texSubImage2DCalls;
      raf!.advanceFrames(60, 1000 / 180);
      const dPostSteady = invEngine.getDiagnostics();
      expect(dPostSteady.frameCount - fPost0).toBe(60);
      expect(dPostSteady.cellUploadCount - uPost0).toBe(0);
      expect(canvasEnv.stats.texSubImage2DCalls - tPost0).toBe(0);

      // A second click immediately wakes cellData uploads again
      invEngine.triggerClick(500, 350);
      raf!.advanceFrames(5, 1000 / 180);
      expect(invEngine.getDiagnostics().cellUploadCount - uPost0).toBe(5);
      expect(canvasEnv.stats.texSubImage2DCalls - tPost0).toBe(5);

      invEngine.dispose();
    });

    it('re-uploads cellData to the newly recreated GPU texture after webglcontextlost -> webglcontextrestored without serving a blank matrix', () => {
      canvasEnv = installCanvasMocks({ webgl2Mode: 'full', canvas2dMode: 'full' });

      const engine = createAuroraRippleEngine(
        document,
        makeResolvedAuroraCfg({
          frameRate: 'native',
          motionSpeed: 0,
          matrixOpacity: 0.5,
        }),
        makeSeededRandom(707)
      );
      expect(engine.backend).toBe('webgl2');
      engine.resize(1280, 720, 1);

      const diagBefore = engine.getDiagnostics();
      const uBeforeLoss = diagBefore.cellUploadCount;
      const preLossCellUploads = canvasEnv.stats.cellTexUploads.filter(
        (u) => u.width === diagBefore.gridCols && u.height === diagBefore.gridRows
      );
      const cBeforeLoss = preLossCellUploads.length;
      const preLossHash = preLossCellUploads.at(-1)?.hash;
      expect(uBeforeLoss).toBeGreaterThanOrEqual(1);
      expect(cBeforeLoss).toBeGreaterThanOrEqual(1);
      expect(preLossCellUploads.at(-1)!.nonZeroBytes).toBeGreaterThan(0);

      // Lose and restore WebGL2 context (at motionSpeed: 0 or between 2 Hz ticks, tick/driftCols do not change)
      canvasEnv.setContextLost(true);
      engine.canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
      canvasEnv.setContextLost(false);
      engine.canvas.dispatchEvent(new Event('webglcontextrestored'));
      raf!.flushNext(1000 / 180);

      // Restored WebGL2 context allocates a brand-new cellTexture; cellData MUST be re-uploaded to GPU
      // with matching non-empty gridCols x gridRows data AND tracked in cellUploadCount!
      const postRestoreCellUploads = canvasEnv.stats.cellTexUploads.filter(
        (u) => u.width === diagBefore.gridCols && u.height === diagBefore.gridRows
      );
      expect(postRestoreCellUploads.length).toBeGreaterThan(cBeforeLoss);
      expect(postRestoreCellUploads.at(-1)!.hash).toBe(preLossHash);
      expect(engine.getDiagnostics().cellUploadCount).toBeGreaterThan(uBeforeLoss);

      // Subsequent steady frames return to skipping uploads
      const uAfterRestore = engine.getDiagnostics().cellUploadCount;
      const tAfterRestore = canvasEnv.stats.texSubImage2DCalls;
      raf!.advanceFrames(20, 1000 / 180);
      expect(engine.getDiagnostics().cellUploadCount).toBe(uAfterRestore);
      expect(canvasEnv.stats.texSubImage2DCalls).toBe(tAfterRestore);

      engine.dispose();
    });

    it('applies matrixOpacity and refreshTheme updates made during webglcontextlost immediately upon webglcontextrestored', () => {
      canvasEnv = installCanvasMocks({ webgl2Mode: 'full', canvas2dMode: 'full' });

      const engine = createAuroraRippleEngine(
        document,
        makeResolvedAuroraCfg({
          frameRate: 'native',
          motionSpeed: 0,
          matrixOpacity: 0.35,
        }),
        makeSeededRandom(808)
      );
      engine.resize(1280, 720, 1);

      const diagBefore = engine.getDiagnostics();
      const preLossSum = canvasEnv.stats.cellTexUploads
        .filter((u) => u.width === diagBefore.gridCols && u.height === diagBefore.gridRows)
        .at(-1)!.byteSum;

      // Lose context, then change matrixOpacity while context is lost
      canvasEnv.setContextLost(true);
      engine.canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
      engine.updateConfig(
        makeResolvedAuroraCfg({
          frameRate: 'native',
          motionSpeed: 0,
          matrixOpacity: 0.95,
        })
      );

      // Restore context -> must upload UPDATED (0.95) cellData, never stale 0.35 bytes!
      canvasEnv.setContextLost(false);
      engine.canvas.dispatchEvent(new Event('webglcontextrestored'));
      raf!.flushNext(1000 / 180);

      const postRestoreSum = canvasEnv.stats.cellTexUploads
        .filter((u) => u.width === diagBefore.gridCols && u.height === diagBefore.gridRows)
        .at(-1)!.byteSum;
      expect(postRestoreSum).toBeGreaterThan(preLossSum);

      engine.dispose();
    });

    it('keeps motionSpeed === 0 awake until click glow finishes decaying and flushes a clean zero-glow cellData frame before stopping at 0 FPS', () => {
      canvasEnv = installCanvasMocks({ webgl2Mode: 'full', canvas2dMode: 'full' });

      const engine = createAuroraRippleEngine(
        document,
        makeResolvedAuroraCfg({
          frameRate: 'native',
          motionSpeed: 0,
          matrixOpacity: 0.45,
          clickRipple: true,
          interactiveHover: false,
        }),
        makeSeededRandom(909)
      );
      engine.resize(1280, 720, 1);
      const diag0 = engine.getDiagnostics();
      expect(diag0.running).toBe(false);
      expect(raf!.pendingCount()).toBe(0);

      const getGridUploads = () =>
        canvasEnv!.stats.cellTexUploads.filter(
          (u) => u.width === diag0.gridCols && u.height === diag0.gridRows
        );
      const baselineHash = getGridUploads().at(-1)!.hash;

      // Trigger click -> wakes loop and modifies cellData
      engine.triggerClick(640, 360);
      expect(engine.getDiagnostics().running).toBe(true);
      raf!.advanceFrames(10, 16.67);
      expect(getGridUploads().at(-1)!.hash).not.toBe(baselineHash);

      // Advance until engine self-stops back to 0 FPS
      let stopped = false;
      for (let i = 0; i < 800; i += 1) {
        if (raf!.pendingCount() === 0) {
          stopped = true;
          break;
        }
        raf!.flushNext(16.67);
      }
      expect(stopped).toBe(true);
      expect(engine.getDiagnostics().running).toBe(false);
      expect(engine.getDiagnostics().waveActive).toBe(false);
      expect(engine.getDiagnostics().activeImpulses).toBe(0);

      // Final uploaded cellData before sleeping at 0 FPS MUST match clean pre-click baseline (no frozen glow!)
      expect(getGridUploads().at(-1)!.hash).toBe(baselineHash);

      engine.dispose();
    });

    it('preserves pending matrixOpacity & refreshTheme dirty flags across PerfGovernor suspension and does not wake suspended or reduced/off engines on frameRate changes', () => {
      canvasEnv = installCanvasMocks({ webgl2Mode: 'full', canvas2dMode: 'full' });

      const engine = createAuroraRippleEngine(
        document,
        makeResolvedAuroraCfg({
          frameRate: '60',
          motionSpeed: 0.01,
          matrixOpacity: 0.3,
        }),
        makeSeededRandom(1010)
      );
      engine.resize(1280, 720, 1);
      const diag0 = engine.getDiagnostics();
      const getGridUploads = () =>
        canvasEnv!.stats.cellTexUploads.filter(
          (u) => u.width === diag0.gridCols && u.height === diag0.gridRows
        );
      const sumBefore = getGridUploads().at(-1)!.byteSum;

      // Suspend (simulating blurred/streaming/scrolling)
      engine.setSuspended(true);
      expect(raf!.pendingCount()).toBe(0);
      const uBeforeUpdates = engine.getDiagnostics().cellUploadCount;

      // Update matrixOpacity, theme, and frameRate while suspended -> must NOT wake rAF
      engine.updateConfig(
        makeResolvedAuroraCfg({
          frameRate: 'native',
          motionSpeed: 0.01,
          matrixOpacity: 0.92,
        })
      );
      document.documentElement.setAttribute('data-apogee-scheme', 'light');
      engine.refreshTheme();
      expect(raf!.pendingCount()).toBe(0);

      // Resume -> pending matrixOpacity/theme changes MUST be uploaded (either synchronously or on first resumed frame)
      engine.setSuspended(false);
      expect(raf!.pendingCount()).toBeGreaterThan(0);
      raf!.flushNext(1000 / 180);
      expect(engine.getDiagnostics().cellUploadCount).toBeGreaterThan(uBeforeUpdates);
      expect(getGridUploads().at(-1)!.byteSum).toBeGreaterThan(sumBefore);

      // Subsequent steady frames after resume return to skipping uploads
      const uAfterResume = engine.getDiagnostics().cellUploadCount;
      const tAfterResume = canvasEnv.stats.texSubImage2DCalls;
      raf!.advanceFrames(20, 1000 / 180);
      expect(engine.getDiagnostics().cellUploadCount).toBe(uAfterResume);
      expect(canvasEnv.stats.texSubImage2DCalls).toBe(tAfterResume);

      // Switching frameRate under motionTier: 'reduced' or 'off' must never start an rAF loop
      for (const tier of ['reduced', 'off'] as const) {
        engine.updateConfig(
          makeResolvedAuroraCfg({
            frameRate: '30',
            motionTier: tier,
            motionSpeed: 1.5,
          })
        );
        expect(raf!.pendingCount()).toBe(0);
        engine.updateConfig(
          makeResolvedAuroraCfg({
            frameRate: 'native',
            motionTier: tier,
            motionSpeed: 1.5,
          })
        );
        expect(raf!.pendingCount()).toBe(0);
      }

      engine.dispose();
    });
  });

  describe('8. HostPointerHub Exclusive Pointer Bus, Initial Replay, Blind-Spot Handoff & Zero Post-Abort Leaks', () => {
    it('drives AuroraRipple exclusively through ctx.pointer (zero redundant pointermove/mouseleave listeners), replays initial inside state on stage mount & source switch, and handles blind-spot native handoff + window.blur non-extinction', () => {
      canvasEnv = installCanvasMocks({ webgl2Mode: 'full', canvas2dMode: 'full' });

      const pointer = new HostPointerHub(document);
      try {
        // Pre-seed pointer inside BEFORE mounting wallpaperPlugin so initial stage replay is verified
        // Viewport is 1280x720 -> (320, 180) => WebGL UV (0.25, 0.75)
        pointer.setNativePointer({
          inside: true,
          client_x_phys: 320,
          client_y_phys: 180,
          client_w_phys: 1280,
          client_h_phys: 720,
          window_title: document.title,
        });
        expect(pointer.state.inside).toBe(true);

        const cfg = makeDefaultConfig({
          wallpaper: { pauseOnBlur: false },
          auroraRipple: {
            motionSpeed: 0,
            clickRipple: false,
            interactiveHover: true,
          },
        });
        const h = createPluginHarness(cfg, { pointer });
        activeHarnesses.push(h);
        const ac = new AbortController();
        activeControllers.push(ac);

        // Spy AFTER harness construction (PerfGovernor binds its own window pointermove)
        const winAddSpy = vi.spyOn(window, 'addEventListener');
        const docAddSpy = vi.spyOn(document, 'addEventListener');

        wallpaperPlugin.mount(h.ctx, ac.signal);

        // MUST NOT attach redundant window pointermove or document mouseleave when ctx.pointer is supplied
        expect(winAddSpy.mock.calls.some(([type]) => type === 'pointermove')).toBe(false);
        expect(docAddSpy.mock.calls.some(([type]) => type === 'mouseleave')).toBe(false);

        // Flush DomEventHub write to mount stage -> replays initial pointer (320, 180) and wakes parallax settling!
        raf!.flushNext(16);
        expect(raf!.pendingCount()).toBeGreaterThan(0);

        // Advance until damped pointer converges to (0.25, 0.75) with strength === 1.0 and settles to 0 FPS
        for (let i = 0; i < 120 && raf!.pendingCount() > 0; i += 1) {
          raf!.flushNext(16);
        }
        expect(raf!.pendingCount()).toBe(0);
        expect(canvasEnv.stats.lastPointerX).toBeCloseTo(0.25, 2);
        expect(canvasEnv.stats.lastPointerY).toBeCloseTo(0.75, 2);
        expect(canvasEnv.stats.lastPointerStrength).toBeCloseTo(1.0, 2);

        // Simulate DOM move followed immediately by blind-spot leave (`pointerleave` + `mouseleave` + `mouseout(null)` + `blur`)
        document.dispatchEvent(new PointerEvent('pointermove', { clientX: 640, clientY: 360 }));
        raf!.advanceFrames(3, 16);

        document.documentElement.dispatchEvent(new PointerEvent('pointerleave'));
        document.dispatchEvent(new Event('mouseleave'));
        window.dispatchEvent(new MouseEvent('mouseout', { relatedTarget: null }));
        window.dispatchEvent(new Event('blur'));
        expect(pointer.state.inside).toBe(true);

        // Native handoff inside blind spot moves pointer to (960, 540) => WebGL UV (0.75, 0.25)
        pointer.setNativePointer({
          inside: true,
          client_x_phys: 960,
          client_y_phys: 540,
          client_w_phys: 1280,
          client_h_phys: 720,
          window_title: document.title,
        });
        for (let i = 0; i < 120 && raf!.pendingCount() > 0; i += 1) {
          raf!.flushNext(16);
        }
        expect(raf!.pendingCount()).toBe(0);
        expect(canvasEnv.stats.lastPointerX).toBeCloseTo(0.75, 2);
        expect(canvasEnv.stats.lastPointerY).toBeCloseTo(0.25, 2);
        expect(canvasEnv.stats.lastPointerStrength).toBeCloseTo(1.0, 2);

        // Switch source away ('none') and back ('aurora-ripple') while pointer is still inside -> replays pointer!
        const noneCfg = makeDefaultConfig({
          wallpaper: { source: { kind: 'none' }, pauseOnBlur: false },
          auroraRipple: { motionSpeed: 0, clickRipple: false, interactiveHover: true },
        });
        h.setConfig(noneCfg);
        wallpaperPlugin.onConfig?.(noneCfg);
        raf!.flushNext(16);
        expect(raf!.pendingCount()).toBe(0);

        // Reset shared mock contextLost flag after engine 1's WEBGL_lose_context & clear cached uniform readings
        canvasEnv.setContextLost(false);
        canvasEnv.stats.lastPointerX = Number.NaN;
        canvasEnv.stats.lastPointerY = Number.NaN;
        canvasEnv.stats.lastPointerStrength = Number.NaN;

        h.setConfig(cfg);
        wallpaperPlugin.onConfig?.(cfg);
        raf!.flushNext(16);
        expect(raf!.pendingCount(), 're-creating stage with pointer inside must replay setPointer').toBeGreaterThan(0);
        for (let i = 0; i < 120 && raf!.pendingCount() > 0; i += 1) {
          raf!.flushNext(16);
        }
        expect(raf!.pendingCount()).toBe(0);
        expect(canvasEnv.stats.lastPointerX).toBeCloseTo(0.75, 2);
        expect(canvasEnv.stats.lastPointerY).toBeCloseTo(0.25, 2);
        expect(canvasEnv.stats.lastPointerStrength).toBeCloseTo(1.0, 2);

        // Real OS exit (`inside: false`) triggers clearPointer() and decays strength back to 0 at 0 FPS
        pointer.setNativePointer({
          inside: false,
          client_x_phys: 0,
          client_y_phys: 0,
          client_w_phys: 0,
          client_h_phys: 0,
          window_title: null,
        });
        expect(raf!.pendingCount()).toBeGreaterThan(0);
        for (let i = 0; i < 120 && raf!.pendingCount() > 0; i += 1) {
          raf!.flushNext(16);
        }
        expect(raf!.pendingCount()).toBe(0);
        expect(canvasEnv.stats.lastPointerStrength).toBeCloseTo(0, 2);
      } finally {
        pointer.dispose();
      }
    });

    it('leaks ZERO post-abort pointer updates, rAFs, or draws when driven via ctx.pointer', () => {
      canvasEnv = installCanvasMocks({ webgl2Mode: 'full', canvas2dMode: 'full' });

      const pointer = new HostPointerHub(document);
      try {
        const cfg = makeDefaultConfig({
          auroraRipple: {
            motionSpeed: 0,
            clickRipple: false,
            interactiveHover: true,
          },
        });
        const h = createPluginHarness(cfg, { pointer });
        activeHarnesses.push(h);
        const ac = new AbortController();
        activeControllers.push(ac);

        wallpaperPlugin.mount(h.ctx, ac.signal);
        raf!.flushNext(16);

        pointer.setNativePointer({
          inside: true,
          client_x_phys: 400,
          client_y_phys: 300,
          client_w_phys: 1280,
          client_h_phys: 720,
          window_title: document.title,
        });
        raf!.advanceFrames(2, 16);
        expect(raf!.pendingCount()).toBeGreaterThan(0);

        // Abort plugin mid-hover
        const drawsBeforeAbort = canvasEnv.stats.drawCalls;
        ac.abort();

        expect(document.getElementById(STAGE_ID)).toBeNull();
        expect(raf!.pendingCount()).toBe(0);

        // Post-abort pointer traffic (both native and DOM) MUST be completely inert
        expect(() => {
          pointer.setNativePointer({
            inside: true,
            client_x_phys: 900,
            client_y_phys: 500,
            client_w_phys: 1280,
            client_h_phys: 720,
            window_title: document.title,
          });
          document.dispatchEvent(new PointerEvent('pointermove', { clientX: 120, clientY: 220 }));
          pointer.setNativePointer({
            inside: false,
            client_x_phys: 0,
            client_y_phys: 0,
            client_w_phys: 0,
            client_h_phys: 0,
            window_title: null,
          });
        }).not.toThrow();

        expect(raf!.pendingCount()).toBe(0);
        expect(canvasEnv.stats.drawCalls).toBe(drawsBeforeAbort);
      } finally {
        pointer.dispose();
      }
    });
  });

  describe('9. Schema v4 Full-Spectrum Aurora Ripple (6 Presets, 3-Pass WebGL2 uSpectrum/uSpectrumFlow, Canvas 2D & Live Attribute Sync)', () => {
    function hexToRgb01(hex: string): [number, number, number] {
      return [
        Number.parseInt(hex.slice(1, 3), 16) / 255,
        Number.parseInt(hex.slice(3, 5), 16) / 255,
        Number.parseInt(hex.slice(5, 7), 16) / 255,
      ];
    }

    function rgbToHueDeg([r, g, b]: readonly [number, number, number]): number {
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const d = max - min;
      if (d <= 1e-6) return 0;
      let h = 0;
      if (max === r) h = ((g - b) / d) % 6;
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      return ((h * 60) % 360 + 360) % 360;
    }

    it('resolveAuroraColors maps all 6 presets in both dark and light schemes to exact COLOR_THEME_PRESETS stage spectrumStops & spectrumFlow, with prism full-spectrum hue diversity', () => {
      for (const preset of COLOR_THEME_PRESET_ORDER) {
        for (const scheme of ['dark', 'light'] as const) {
          const resolved = resolveAuroraColors(preset, 'Maple Mono', document.documentElement, scheme);
          const expectedStage = COLOR_THEME_PRESETS[preset][scheme].stage;

          expect(resolved.isLight).toBe(scheme === 'light');
          expect(resolved.spectrumFlow).toBeCloseTo(expectedStage.spectrumFlow, 6);
          expect(resolved.spectrumStops).toHaveLength(6);

          for (let i = 0; i < 6; i += 1) {
            const expectedRgb = hexToRgb01(expectedStage.spectrumStops[i]);
            expect(resolved.spectrumStops[i][0]).toBeCloseTo(expectedRgb[0], 5);
            expect(resolved.spectrumStops[i][1]).toBeCloseTo(expectedRgb[1], 5);
            expect(resolved.spectrumStops[i][2]).toBeCloseTo(expectedRgb[2], 5);
          }
        }
      }

      // Prism MUST have spectrumFlow >= 0.85 and 6 distinct hues spanning the color wheel
      for (const scheme of ['dark', 'light'] as const) {
        const prism = resolveAuroraColors('prism', 'Maple Mono', document.documentElement, scheme);
        expect(prism.spectrumFlow).toBeGreaterThanOrEqual(0.85);
        const hues = prism.spectrumStops.map((rgb) => rgbToHueDeg(rgb));
        for (let i = 0; i < 6; i += 1) {
          for (let j = i + 1; j < 6; j += 1) {
            const diff = Math.abs(hues[i] - hues[j]);
            const circ = Math.min(diff, 360 - diff);
            expect(circ, `prism.${scheme} stops ${i} & ${j} must have distinct hues`).toBeGreaterThan(20);
          }
        }
      }

      // Unknown / malformed preset string falls back safely to prism
      const fallback = resolveAuroraColors(
        'zenith-dark' as unknown as ColorThemePreset,
        'Maple Mono',
        document.documentElement,
        'dark'
      );
      expect(fallback.spectrumFlow).toBeCloseTo(COLOR_THEME_PRESETS.prism.dark.stage.spectrumFlow, 6);
    });

    it('WebGL2 renderer uploads uSpectrum (18 floats = 6 RGB stops) and uSpectrumFlow across all 3 passes (horizon aurora, 3D dot wave, character matrix) and updates on preset/scheme changes', () => {
      canvasEnv = installCanvasMocks({ webgl2Mode: 'full', canvas2dMode: 'full' });

      const engine = createAuroraRippleEngine(
        document,
        makeResolvedAuroraCfg({
          colorPreset: 'prism',
          auroraIntensity: 1.0,
          dotWaveIntensity: 0.9,
          matrixOpacity: 0.45,
        }),
        makeSeededRandom(404)
      );
      try {
        engine.resize(1280, 720, 1);
        expect(engine.getDiagnostics().backend).toBe('webgl2');

        // Verify all 3 passes drew AND each received 18-float uSpectrum + uSpectrumFlow
        expect(canvasEnv.stats.drawnPrograms.size).toBe(3);
        const expectedPrismDark = resolveAuroraColors('prism', 'Maple Mono', document.documentElement, 'dark');
        const expectedFlat = expectedPrismDark.spectrumStops.flat();
        expect(expectedFlat).toHaveLength(18);

        for (const prog of canvasEnv.stats.drawnPrograms) {
          const uploadedSpectrum = canvasEnv.stats.spectrumByProgram.get(prog);
          const uploadedFlow = canvasEnv.stats.spectrumFlowByProgram.get(prog);
          expect(uploadedSpectrum, 'each of 3 passes must upload uSpectrum').toBeDefined();
          expect(uploadedSpectrum!).toHaveLength(18);
          for (let i = 0; i < 18; i += 1) {
            expect(uploadedSpectrum![i]).toBeCloseTo(expectedFlat[i], 5);
          }
          expect(uploadedFlow, 'each of 3 passes must upload uSpectrumFlow').toBeDefined();
          expect(uploadedFlow!).toBeCloseTo(expectedPrismDark.spectrumFlow, 5);
        }

        // Switch preset -> mono + light scheme and verify all 3 passes upload updated uniforms
        document.documentElement.setAttribute('data-apogee-scheme', 'light');
        engine.updateConfig(
          makeResolvedAuroraCfg({
            colorPreset: 'mono',
            auroraIntensity: 1.0,
            dotWaveIntensity: 0.9,
            matrixOpacity: 0.45,
          })
        );
        engine.refreshTheme();
        raf!.flushNext(16);

        const expectedMonoLight = resolveAuroraColors('mono', 'Maple Mono', document.documentElement, 'light');
        const expectedMonoFlat = expectedMonoLight.spectrumStops.flat();
        for (const prog of canvasEnv.stats.drawnPrograms) {
          const uploadedSpectrum = canvasEnv.stats.spectrumByProgram.get(prog)!;
          const uploadedFlow = canvasEnv.stats.spectrumFlowByProgram.get(prog)!;
          expect(uploadedSpectrum).toHaveLength(18);
          for (let i = 0; i < 18; i += 1) {
            expect(uploadedSpectrum[i]).toBeCloseTo(expectedMonoFlat[i], 5);
          }
          expect(uploadedFlow).toBeCloseTo(expectedMonoLight.spectrumFlow, 5);
        }
      } finally {
        engine.dispose();
      }
    });

    it('Canvas 2D fallback renders multi-stop spectrum cleanly with zero getImageData calls and zero throws across all 6 presets in dark and light modes', () => {
      canvasEnv = installCanvasMocks({ webgl2Mode: 'null', canvas2dMode: 'full' });

      const engine = createAuroraRippleEngine(
        document,
        makeResolvedAuroraCfg({ colorPreset: 'prism', motionSpeed: 1.0 }),
        makeSeededRandom(505)
      );
      try {
        engine.resize(1280, 720, 1);
        expect(engine.getDiagnostics().backend).toBe('canvas2d');

        for (const scheme of ['dark', 'light'] as const) {
          document.documentElement.setAttribute('data-apogee-scheme', scheme);
          for (const preset of COLOR_THEME_PRESET_ORDER) {
            canvasEnv.stats.canvas2dDraws = 0;
            canvasEnv.stats.canvas2dGradientStops.length = 0;
            expect(() => {
              engine.updateConfig(
                makeResolvedAuroraCfg({
                  colorPreset: preset,
                  auroraIntensity: 1.0,
                  dotWaveIntensity: 0.9,
                  matrixOpacity: 0.42,
                })
              );
              engine.refreshTheme();
              raf!.flushNext(34);
            }).not.toThrow();

            expect(canvasEnv.stats.canvas2dDraws, `${preset}/${scheme} must draw`).toBeGreaterThan(0);
            expect(
              canvasEnv.stats.canvas2dGradientStops.length,
              `${preset}/${scheme} must populate multi-stop gradient`
            ).toBeGreaterThanOrEqual(6);
            expect(canvasEnv.stats.getImageDataCalls).toBe(0);
          }
        }
      } finally {
        engine.dispose();
      }
    });

    it('mounted wallpaper plugin reacts live to document.documentElement data-apogee-scheme and data-apogee-color-theme mutations', async () => {
      canvasEnv = installCanvasMocks({ webgl2Mode: 'full', canvas2dMode: 'full' });

      document.documentElement.setAttribute('data-apogee-scheme', 'dark');
      document.documentElement.setAttribute('data-apogee-color-theme', 'prism');

      const cfg = makeDefaultConfig({
        theme: { colorScheme: { mode: 'preset', preset: 'prism' } },
        wallpaper: { source: { kind: 'aurora-ripple' } },
        auroraRipple: { motionSpeed: 0, clickRipple: false, interactiveHover: false },
      });
      const h = createPluginHarness(cfg);
      activeHarnesses.push(h);
      const ac = new AbortController();
      activeControllers.push(ac);

      wallpaperPlugin.mount(h.ctx, ac.signal);
      raf!.flushNext(16);

      expect(canvasEnv.stats.drawnPrograms.size).toBe(3);
      const drawsAfterMount = canvasEnv.stats.drawCalls;

      // 1. Mutating data-apogee-scheme -> light triggers immediate live re-resolution and redraw even at motionSpeed=0
      document.documentElement.setAttribute('data-apogee-scheme', 'light');
      await Promise.resolve();
      await Promise.resolve();
      raf!.flushNext(16);

      expect(canvasEnv.stats.drawCalls).toBeGreaterThan(drawsAfterMount);
      const expectedPrismLight = resolveAuroraColors('prism', 'Maple Mono', document.documentElement, 'light')
        .spectrumStops.flat();
      for (const prog of canvasEnv.stats.drawnPrograms) {
        const up = canvasEnv.stats.spectrumByProgram.get(prog)!;
        expect(up[0]).toBeCloseTo(expectedPrismLight[0], 4);
      }

      // 2. Mutating data-apogee-color-theme -> amber triggers live re-resolution even at motionSpeed=0
      const drawsBeforeThemeAttr = canvasEnv.stats.drawCalls;
      document.documentElement.setAttribute('data-apogee-color-theme', 'amber');
      await Promise.resolve();
      await Promise.resolve();
      raf!.flushNext(16);

      expect(
        canvasEnv.stats.drawCalls,
        'mutating data-apogee-color-theme must trigger live re-resolution & redraw'
      ).toBeGreaterThan(drawsBeforeThemeAttr);

      // 3. Post-abort attribute mutations MUST be completely inert (zero draws, zero throws)
      const drawsBeforeAbort = canvasEnv.stats.drawCalls;
      ac.abort();
      document.documentElement.setAttribute('data-apogee-scheme', 'dark');
      document.documentElement.setAttribute('data-apogee-color-theme', 'mono');
      await Promise.resolve();
      await Promise.resolve();
      raf!.flushNext(16);
      expect(canvasEnv.stats.drawCalls).toBe(drawsBeforeAbort);
    });
  });

  describe('8. Plane-0 Zero-Copy Stage Signals & Media Frame Pump (Tier-1 GPU Glass Contract)', () => {
    it('AuroraRipple requests WebGL2 with preserveDrawingBuffer: true and dispatches bubbling apogee:stage-frame strictly after draw() (silent & error-free when detached or disposed)', () => {
      canvasEnv = installCanvasMocks({ webgl2Mode: 'full', canvas2dMode: 'full' });

      const capturedWebgl2Attrs: Array<Record<string, unknown> | undefined> = [];
      const timeline: string[] = [];
      const stageFrameEvents: Array<{ target: EventTarget | null; bubbles: boolean }> = [];

      const baseGetContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = vi.fn(function (
        this: HTMLCanvasElement,
        type: string,
        attrs?: Record<string, unknown>
      ) {
        const ctx = baseGetContext.call(this, type as '2d', attrs);
        if (type === 'webgl2') {
          capturedWebgl2Attrs.push(attrs);
          if (ctx) {
            const gl = ctx as unknown as WebGL2RenderingContext;
            const origDrawArrays = gl.drawArrays;
            gl.drawArrays = vi.fn((...args: Parameters<WebGL2RenderingContext['drawArrays']>) => {
              timeline.push('draw');
              return origDrawArrays.apply(gl, args);
            });
          }
        }
        return ctx;
      }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

      const onStageFrame = (ev: Event) => {
        timeline.push('stage-frame');
        stageFrameEvents.push({ target: ev.target, bubbles: ev.bubbles });
      };
      document.addEventListener('apogee:stage-frame', onStageFrame);

      const engine = createAuroraRippleEngine(
        document,
        makeResolvedAuroraCfg({ colorPreset: 'prism', motionSpeed: 1.0 }),
        makeSeededRandom(801)
      );
      try {
        expect(engine.backend).toBe('webgl2');
        expect(capturedWebgl2Attrs.length).toBeGreaterThanOrEqual(1);
        expect(capturedWebgl2Attrs[0]?.preserveDrawingBuffer).toBe(true);

        // 1. Detached canvas: resize & paintNow must draw without throwing and MUST NOT dispatch apogee:stage-frame
        expect(engine.canvas.isConnected).toBe(false);
        expect(() => {
          engine.resize(800, 600, 1);
          engine.paintNow();
        }).not.toThrow();
        expect(timeline.filter((x) => x === 'draw').length).toBeGreaterThan(0);
        expect(stageFrameEvents).toHaveLength(0);

        // 2. Connected canvas: paintNow dispatches bubbling apogee:stage-frame on canvas strictly AFTER draw()
        document.body.appendChild(engine.canvas);
        timeline.length = 0;
        stageFrameEvents.length = 0;

        engine.paintNow();
        expect(stageFrameEvents).toHaveLength(1);
        expect(stageFrameEvents[0].target).toBe(engine.canvas);
        expect(stageFrameEvents[0].bubbles).toBe(true);
        const firstFrameIdx = timeline.indexOf('stage-frame');
        const lastDrawIdx = timeline.lastIndexOf('draw');
        expect(lastDrawIdx).toBeGreaterThanOrEqual(0);
        expect(firstFrameIdx).toBeGreaterThan(lastDrawIdx);

        // 3. Subsequent rAF ticks each emit apogee:stage-frame strictly after that frame's draws
        for (let step = 0; step < 2; step += 1) {
          timeline.length = 0;
          stageFrameEvents.length = 0;
          raf!.flushNext(16);
          expect(stageFrameEvents).toHaveLength(1);
          expect(stageFrameEvents[0].target).toBe(engine.canvas);
          expect(timeline.indexOf('stage-frame')).toBeGreaterThan(timeline.lastIndexOf('draw'));
        }

        // 4. Mid-run detach -> zero errors and zero bubbling stage-frame events
        engine.canvas.remove();
        stageFrameEvents.length = 0;
        expect(() => {
          engine.paintNow();
          raf!.flushNext(16);
        }).not.toThrow();
        expect(stageFrameEvents).toHaveLength(0);

        // 5. Hostile dispatchEvent throw while connected must be caught safely
        document.body.appendChild(engine.canvas);
        const dispatchSpy = vi
          .spyOn(engine.canvas, 'dispatchEvent')
          .mockImplementation(() => {
            throw new Error('Synthetic dispatchEvent failure');
          });
        expect(() => engine.paintNow()).not.toThrow();
        dispatchSpy.mockRestore();

        // 6. Post-dispose paintNow is a silent no-op
        engine.dispose();
        stageFrameEvents.length = 0;
        expect(() => engine.paintNow()).not.toThrow();
        expect(stageFrameEvents).toHaveLength(0);
      } finally {
        engine.dispose();
        document.removeEventListener('apogee:stage-frame', onStageFrame);
      }

      // 7. Canvas 2D fallback also dispatches bubbling apogee:stage-frame when connected and stays silent when detached
      canvasEnv.restore();
      canvasEnv = installCanvasMocks({ webgl2Mode: 'null', canvas2dMode: 'full' });
      const c2dEvents: Event[] = [];
      const onC2dFrame = (ev: Event) => c2dEvents.push(ev);
      document.addEventListener('apogee:stage-frame', onC2dFrame);
      const c2dEngine = createAuroraRippleEngine(
        document,
        makeResolvedAuroraCfg({ colorPreset: 'cobalt', motionSpeed: 0 }),
        makeSeededRandom(802)
      );
      try {
        expect(c2dEngine.backend).toBe('canvas2d');
        c2dEngine.resize(640, 360, 1);
        expect(c2dEvents).toHaveLength(0);

        document.body.appendChild(c2dEngine.canvas);
        c2dEngine.paintNow();
        expect(c2dEvents).toHaveLength(1);
        expect(c2dEvents[0].target).toBe(c2dEngine.canvas);
        expect(c2dEvents[0].bubbles).toBe(true);
      } finally {
        c2dEngine.dispose();
        document.removeEventListener('apogee:stage-frame', onC2dFrame);
      }
    });

    it('static-image sets crossOrigin="anonymous" BEFORE .src, stamps stage kind/opacity, emits apogee:stage-frame on load/opacity/none, and rejects stale loads', () => {
      const srcWriteOrder: Array<{
        img: HTMLImageElement;
        crossOriginAtSrcWrite: string | null;
        attrAtSrcWrite: string | null;
        src: string;
      }> = [];
      const createdImgs: HTMLImageElement[] = [];

      const origCreateElement = document.createElement.bind(document);
      const imgSrcDesc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
      const createSpy = vi
        .spyOn(document, 'createElement')
        .mockImplementation(((tagName: string, options?: ElementCreationOptions) => {
          const el = origCreateElement(tagName, options);
          if (tagName.toLowerCase() === 'img') {
            const img = el as HTMLImageElement;
            createdImgs.push(img);
            let storedSrc = '';
            Object.defineProperty(img, 'src', {
              configurable: true,
              get: () => (imgSrcDesc?.get ? imgSrcDesc.get.call(img) : storedSrc),
              set: (val: string) => {
                srcWriteOrder.push({
                  img,
                  crossOriginAtSrcWrite: img.crossOrigin,
                  attrAtSrcWrite: img.getAttribute('crossorigin'),
                  src: String(val),
                });
                storedSrc = String(val);
                if (imgSrcDesc?.set) {
                  imgSrcDesc.set.call(img, val);
                } else {
                  img.setAttribute('src', String(val));
                }
              },
            });
          }
          return el;
        }) as typeof document.createElement);

      const stageFrames: Array<{ target: EventTarget | null; kind: string | null; opacity: string | null }> = [];
      const onStageFrame = (ev: Event) => {
        const st = document.getElementById(STAGE_ID);
        stageFrames.push({
          target: ev.target,
          kind: st?.getAttribute('data-apogee-stage-kind') ?? null,
          opacity: st?.getAttribute('data-apogee-stage-opacity') ?? null,
        });
      };
      document.addEventListener('apogee:stage-frame', onStageFrame);

      try {
        const cfg1 = makeDefaultConfig({
          wallpaper: {
            source: { kind: 'static-image', path: 'C:/walls/a.png' },
            readabilityVeil: 0.28,
          },
        });
        const h = createPluginHarness(cfg1);
        h.setStatus({
          workerRunning: true,
          paused: false,
          activeFps: 0,
          mediaUrl: '/media/file?path=a.png',
          backend: 'static-image',
          lastError: null,
        });
        activeHarnesses.push(h);
        const ac = new AbortController();
        activeControllers.push(ac);

        wallpaperPlugin.mount(h.ctx, ac.signal);
        raf!.flushNext(16);

        const stage = document.getElementById(STAGE_ID)!;
        expect(stage).not.toBeNull();
        expect(stage.getAttribute('data-apogee-stage-kind')).toBe('static-image');
        expect(stage.getAttribute('data-apogee-stage-opacity')).toBe('0.72');
        expect(createdImgs).toHaveLength(1);
        expect(srcWriteOrder).toHaveLength(1);
        expect(srcWriteOrder[0].crossOriginAtSrcWrite).toBe('anonymous');
        expect(srcWriteOrder[0].attrAtSrcWrite).toBe('anonymous');
        expect(srcWriteOrder[0].src).toContain('/media/file?path=a.png');

        // Image load emits bubbling apogee:stage-frame on #apogee-bg-stage
        stageFrames.length = 0;
        const firstImg = createdImgs[0];
        firstImg.dispatchEvent(new Event('load'));
        expect(stageFrames).toHaveLength(1);
        expect(stageFrames[0].target).toBe(stage);
        expect(stageFrames[0].kind).toBe('static-image');
        expect(stageFrames[0].opacity).toBe('0.72');

        // Readability veil change on same URL updates data-apogee-stage-opacity & emits apogee:stage-frame without recreating <img>
        stageFrames.length = 0;
        const cfgOpacity = makeDefaultConfig({
          wallpaper: {
            source: { kind: 'static-image', path: 'C:/walls/a.png' },
            readabilityVeil: 0.55,
          },
        });
        h.setConfig(cfgOpacity);
        wallpaperPlugin.onConfig?.(cfgOpacity);
        raf!.flushNext(16);

        expect(createdImgs).toHaveLength(1);
        expect(stage.getAttribute('data-apogee-stage-opacity')).toBe('0.45');
        expect(stageFrames).toHaveLength(1);
        expect(stageFrames[0].opacity).toBe('0.45');

        // Switch to a second static image -> crossOrigin set before .src; stale load on firstImg MUST be ignored
        stageFrames.length = 0;
        h.setStatus({
          workerRunning: true,
          paused: false,
          activeFps: 0,
          mediaUrl: '/media/file?path=b.png',
          backend: 'static-image',
          lastError: null,
        });
        wallpaperPlugin.onWallpaperStatus?.(h.ctx.getWallpaperStatus());
        raf!.flushNext(16);

        expect(createdImgs).toHaveLength(2);
        expect(srcWriteOrder).toHaveLength(2);
        expect(srcWriteOrder[1].crossOriginAtSrcWrite).toBe('anonymous');
        expect(srcWriteOrder[1].attrAtSrcWrite).toBe('anonymous');

        stageFrames.length = 0;
        firstImg.dispatchEvent(new Event('load'));
        expect(stageFrames, 'stale load from replaced <img> must emit 0 stage frames').toHaveLength(0);

        const secondImg = createdImgs[1];
        secondImg.dispatchEvent(new Event('load'));
        expect(stageFrames).toHaveLength(1);

        // Switch to source: none -> clears children, stamps kind="none", emits apogee:stage-frame
        stageFrames.length = 0;
        const cfgNone = makeDefaultConfig({
          wallpaper: { source: { kind: 'none' }, readabilityVeil: 0.55 },
        });
        h.setConfig(cfgNone);
        wallpaperPlugin.onConfig?.(cfgNone);
        raf!.flushNext(16);

        expect(stage.getAttribute('data-apogee-stage-kind')).toBe('none');
        expect(stage.children).toHaveLength(0);
        expect(stageFrames).toHaveLength(1);
        expect(stageFrames[0].kind).toBe('none');

        // Stale load after switch to none or abort must emit 0 events
        stageFrames.length = 0;
        secondImg.dispatchEvent(new Event('load'));
        expect(stageFrames).toHaveLength(0);

        ac.abort();
        secondImg.dispatchEvent(new Event('load'));
        expect(stageFrames).toHaveLength(0);
      } finally {
        createSpy.mockRestore();
        document.removeEventListener('apogee:stage-frame', onStageFrame);
      }
    });

    it('video-loop sets crossOrigin="anonymous" BEFORE .src, emits apogee:stage-frame on loadeddata/seeked/opacity/none, and hard-stops BOTH requestVideoFrameCallback and rAF fallback pumps (0 FPS) on pause or abort', () => {
      interface InstrumentedVideo {
        el: HTMLVideoElement;
        setPaused(p: boolean): void;
        setCurrentTime(t: number): void;
        pendingRvfcCount(): number;
        flushRvfc(): number;
        getLatestRvfcCallback(): (() => void) | null;
        cancelRvfcCalls(): number;
        pauseCalls(): number;
      }

      const srcWriteOrder: Array<{
        crossOriginAtSrcWrite: string | null;
        attrAtSrcWrite: string | null;
        src: string;
      }> = [];
      const createdVideos: InstrumentedVideo[] = [];
      let provideRvfc = true;

      const origCreateElement = document.createElement.bind(document);
      const videoSrcDesc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src');
      const createSpy = vi
        .spyOn(document, 'createElement')
        .mockImplementation(((tagName: string, options?: ElementCreationOptions) => {
          const el = origCreateElement(tagName, options);
          if (tagName.toLowerCase() === 'video') {
            const video = el as HTMLVideoElement;
            let pausedState = true;
            let currentTimeVal = 0;
            let storedSrc = '';
            let rvfcSeq = 1;
            let cancelCount = 0;
            let pauseCount = 0;
            let latestCb: (() => void) | null = null;
            const rvfcPending = new Map<number, () => void>();

            Object.defineProperty(video, 'paused', {
              configurable: true,
              get: () => pausedState,
            });
            Object.defineProperty(video, 'ended', {
              configurable: true,
              get: () => false,
            });
            Object.defineProperty(video, 'readyState', {
              configurable: true,
              get: () => 4,
            });
            Object.defineProperty(video, 'currentTime', {
              configurable: true,
              get: () => currentTimeVal,
              set: (v: number) => {
                currentTimeVal = v;
              },
            });
            Object.defineProperty(video, 'src', {
              configurable: true,
              get: () => (videoSrcDesc?.get ? videoSrcDesc.get.call(video) : storedSrc),
              set: (val: string) => {
                srcWriteOrder.push({
                  crossOriginAtSrcWrite: video.crossOrigin,
                  attrAtSrcWrite: video.getAttribute('crossorigin'),
                  src: String(val),
                });
                storedSrc = String(val);
                if (videoSrcDesc?.set) {
                  videoSrcDesc.set.call(video, val);
                } else {
                  video.setAttribute('src', String(val));
                }
              },
            });

            video.play = vi.fn(() => {
              if (pausedState) {
                pausedState = false;
                video.dispatchEvent(new Event('play'));
              }
              return Promise.resolve();
            });
            video.pause = vi.fn(() => {
              pauseCount += 1;
              if (!pausedState) {
                pausedState = true;
                video.dispatchEvent(new Event('pause'));
              }
            });
            video.load = vi.fn();

            if (provideRvfc) {
              (
                video as HTMLVideoElement & {
                  requestVideoFrameCallback?: (cb: () => void) => number;
                  cancelVideoFrameCallback?: (id: number) => void;
                }
              ).requestVideoFrameCallback = vi.fn((cb: () => void) => {
                const id = rvfcSeq++;
                rvfcPending.set(id, cb);
                latestCb = cb;
                return id;
              });
              (
                video as HTMLVideoElement & {
                  cancelVideoFrameCallback?: (id: number) => void;
                }
              ).cancelVideoFrameCallback = vi.fn((id: number) => {
                cancelCount += 1;
                rvfcPending.delete(id);
              });
            } else {
              delete (video as unknown as Record<string, unknown>).requestVideoFrameCallback;
              delete (video as unknown as Record<string, unknown>).cancelVideoFrameCallback;
            }

            createdVideos.push({
              el: video,
              setPaused: (p: boolean) => {
                pausedState = p;
              },
              setCurrentTime: (t: number) => {
                currentTimeVal = t;
              },
              pendingRvfcCount: () => rvfcPending.size,
              flushRvfc: () => {
                const batch = Array.from(rvfcPending.entries());
                rvfcPending.clear();
                for (const [, cb] of batch) cb();
                return batch.length;
              },
              getLatestRvfcCallback: () => latestCb,
              cancelRvfcCalls: () => cancelCount,
              pauseCalls: () => pauseCount,
            });
          }
          return el;
        }) as typeof document.createElement);

      const stageFrames: Event[] = [];
      const onStageFrame = (ev: Event) => stageFrames.push(ev);
      document.addEventListener('apogee:stage-frame', onStageFrame);

      try {
        // --- Part A: requestVideoFrameCallback pump ---
        provideRvfc = true;
        const videoCfg = makeDefaultConfig({
          wallpaper: {
            source: { kind: 'video-loop', path: 'C:/walls/loop.mp4' },
            readabilityVeil: 0.12,
            pauseOnBlur: true,
            pauseOnStreaming: true,
          },
        });
        const h1 = createPluginHarness(videoCfg);
        h1.setStatus({
          workerRunning: true,
          paused: false,
          activeFps: 30,
          mediaUrl: '/media/file?path=loop.mp4',
          backend: 'video-loop',
          lastError: null,
        });
        activeHarnesses.push(h1);
        const ac1 = new AbortController();
        activeControllers.push(ac1);

        wallpaperPlugin.mount(h1.ctx, ac1.signal);
        raf!.flushNext(16);

        const stage = document.getElementById(STAGE_ID)!;
        expect(stage.getAttribute('data-apogee-stage-kind')).toBe('video-loop');
        expect(stage.getAttribute('data-apogee-stage-opacity')).toBe('0.88');
        expect(createdVideos).toHaveLength(1);
        expect(srcWriteOrder).toHaveLength(1);
        expect(srcWriteOrder[0].crossOriginAtSrcWrite).toBe('anonymous');
        expect(srcWriteOrder[0].attrAtSrcWrite).toBe('anonymous');

        const v1 = createdVideos[0];
        expect(v1.el.paused).toBe(false);
        expect(v1.pendingRvfcCount()).toBe(1);

        // loadeddata & seeked emit bubbling apogee:stage-frame
        stageFrames.length = 0;
        v1.el.dispatchEvent(new Event('loadeddata'));
        expect(stageFrames).toHaveLength(1);
        expect(stageFrames[0].target).toBe(stage);
        v1.el.dispatchEvent(new Event('seeked'));
        expect(stageFrames).toHaveLength(2);

        // RVFC frames emit apogee:stage-frame while playing
        stageFrames.length = 0;
        expect(v1.flushRvfc()).toBe(1);
        expect(v1.flushRvfc()).toBe(1);
        expect(v1.flushRvfc()).toBe(1);
        expect(stageFrames).toHaveLength(3);
        expect(v1.pendingRvfcCount()).toBe(1);

        // Readability veil change updates attribute & emits apogee:stage-frame without recreating <video>
        stageFrames.length = 0;
        const opacityCfg = makeDefaultConfig({
          wallpaper: {
            source: { kind: 'video-loop', path: 'C:/walls/loop.mp4' },
            readabilityVeil: 0.45,
            pauseOnBlur: true,
            pauseOnStreaming: true,
          },
        });
        h1.setConfig(opacityCfg);
        wallpaperPlugin.onConfig?.(opacityCfg);
        raf!.flushNext(16);
        expect(createdVideos).toHaveLength(1);
        expect(stage.getAttribute('data-apogee-stage-opacity')).toBe('0.55');
        expect(stageFrames).toHaveLength(1);

        // PerfGovernor suspend ('streaming' / 'blurred' / 'scrolling' / 'hidden') hard-stops RVFC (0 FPS)
        const savedCbBeforePause = v1.getLatestRvfcCallback();
        for (const pauseState of ['streaming', 'blurred', 'scrolling', 'hidden'] as const) {
          wallpaperPlugin.onActivity?.('active');
          expect(v1.pendingRvfcCount()).toBe(1);
          const cancelsBefore = v1.cancelRvfcCalls();
          wallpaperPlugin.onActivity?.(pauseState);
          expect(v1.el.paused, `video must pause on ${pauseState}`).toBe(true);
          expect(v1.pendingRvfcCount(), `0 pending RVFC on ${pauseState}`).toBe(0);
          expect(v1.cancelRvfcCalls()).toBeGreaterThan(cancelsBefore);
        }

        // Stale RVFC callback firing while paused MUST emit 0 stage frames and NOT re-arm
        stageFrames.length = 0;
        savedCbBeforePause?.();
        expect(stageFrames).toHaveLength(0);
        expect(v1.pendingRvfcCount()).toBe(0);

        // Resume active -> switch to none -> stops pump, stamps kind="none", emits apogee:stage-frame
        wallpaperPlugin.onActivity?.('active');
        expect(v1.pendingRvfcCount()).toBe(1);
        stageFrames.length = 0;
        const noneCfg = makeDefaultConfig({
          wallpaper: { source: { kind: 'none' }, readabilityVeil: 0.45 },
        });
        h1.setConfig(noneCfg);
        wallpaperPlugin.onConfig?.(noneCfg);
        raf!.flushNext(16);

        expect(v1.pendingRvfcCount()).toBe(0);
        expect(stage.getAttribute('data-apogee-stage-kind')).toBe('none');
        expect(stageFrames).toHaveLength(1);

        // Abort while video is actively pumping cancels RVFC cleanly & suppresses post-abort events
        h1.setConfig(videoCfg);
        wallpaperPlugin.onConfig?.(videoCfg);
        raf!.flushNext(16);
        const v2 = createdVideos[1];
        expect(v2.pendingRvfcCount()).toBe(1);
        const staleCbAfterAbort = v2.getLatestRvfcCallback();

        ac1.abort();
        expect(v2.pendingRvfcCount()).toBe(0);
        expect(document.getElementById(STAGE_ID)).toBeNull();
        stageFrames.length = 0;
        staleCbAfterAbort?.();
        v2.el.dispatchEvent(new Event('loadeddata'));
        expect(stageFrames).toHaveLength(0);

        // --- Part B: rAF fallback pump when requestVideoFrameCallback is absent ---
        provideRvfc = false;
        const h2 = createPluginHarness(videoCfg);
        h2.setStatus({
          workerRunning: true,
          paused: false,
          activeFps: 30,
          mediaUrl: '/media/file?path=loop2.mp4',
          backend: 'video-loop',
          lastError: null,
        });
        activeHarnesses.push(h2);
        const ac2 = new AbortController();
        activeControllers.push(ac2);

        wallpaperPlugin.mount(h2.ctx, ac2.signal);
        raf!.flushNext(16);

        const vRaf = createdVideos[2];
        expect(vRaf.el.paused).toBe(false);
        expect(raf!.pendingCount()).toBeGreaterThan(0);

        // Advancing currentTime emits apogee:stage-frame; unchanged currentTime emits 0 redundant frames
        stageFrames.length = 0;
        vRaf.setCurrentTime(0.033);
        raf!.flushNext(16);
        expect(stageFrames).toHaveLength(1);

        raf!.flushNext(16);
        expect(stageFrames, 'unchanged currentTime must not spam stage-frame').toHaveLength(1);

        vRaf.setCurrentTime(0.066);
        raf!.flushNext(16);
        expect(stageFrames).toHaveLength(2);

        // Pausing via PerfGovernor cancels rAF pump strictly to 0 FPS
        wallpaperPlugin.onActivity?.('blurred');
        expect(vRaf.el.paused).toBe(true);
        expect(raf!.pendingCount()).toBe(0);

        // Resuming restarts rAF pump, and abort() cancels it cleanly to 0 FPS
        wallpaperPlugin.onActivity?.('active');
        expect(raf!.pendingCount()).toBeGreaterThan(0);
        ac2.abort();
        expect(raf!.pendingCount()).toBe(0);
        stageFrames.length = 0;
        vRaf.setCurrentTime(0.1);
        raf!.flushNext(16);
        expect(stageFrames).toHaveLength(0);
      } finally {
        createSpy.mockRestore();
        document.removeEventListener('apogee:stage-frame', onStageFrame);
      }
    });
  });
});
