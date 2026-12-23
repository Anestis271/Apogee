import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DomEventHub,
  HOST_LOCALE_API,
  HostAdapter,
  LocalFontLoader,
  PerfGovernor,
  type PluginContext,
  type RpcClient,
} from '@apogee/kernel';
import type { ApogeeConfig, SurfaceRole, WallpaperStatus } from '@apogee/protocol';
import {
  GPU_GLASS_CANVAS_ID,
  STAGE_ELEMENT_ID,
  STAGE_FRAME_EVENT,
  clearSoftGlassModuleCaches,
  getSharedSoftGlassEngine,
  releaseSharedSoftGlassEngine,
} from '@apogee/soft-glass';
import themeOpticsPlugin from '../index';

const themeCssRaw = fs.readFileSync(path.resolve(import.meta.dirname, '../theme.css'), 'utf8');

// ============================================================================
// DETERMINISTIC BLACK-BOX HARNESSES
// ============================================================================

interface BoxSpec {
  top: number;
  left: number;
  width: number;
  height: number;
}

interface ScrollState {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

function makeDefaultConfig(overrides?: {
  theme?: Partial<ApogeeConfig['theme']>;
  softGlass?: Partial<ApogeeConfig['softGlass']>;
  typography?: Partial<ApogeeConfig['typography']>;
  wallpaper?: Partial<ApogeeConfig['wallpaper']>;
}): ApogeeConfig {
  return {
    schemaVersion: 4,
    theme: {
      colorScheme: { mode: 'preset', preset: 'prism' },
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
    mascot: { enabled: false, variant: 'deepy', stackable: true, pauseOnStreaming: true },
    i18n: { enabled: false, locale: 'en', localizeSwarm: false },
    telemetry: { enabled: true, showHomeDashboard: true, showQuotaBar: true },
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

function makeWallpaperStatus(): WallpaperStatus {
  return {
    workerRunning: false,
    paused: false,
    activeFps: 60,
    mediaUrl: null,
    backend: 'off',
    lastError: null,
  };
}

function setViewportSize(width: number, height: number, dpr = 1): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
  Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: dpr });
  Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: width });
  Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: height });
}

function attachScrollMetrics(vp: HTMLElement, initial: ScrollState): ScrollState {
  const state: ScrollState = { ...initial };
  Object.defineProperty(vp, 'scrollTop', {
    configurable: true,
    get: () => state.scrollTop,
    set: (v: number) => {
      state.scrollTop = v;
    },
  });
  Object.defineProperty(vp, 'scrollHeight', {
    configurable: true,
    get: () => state.scrollHeight,
  });
  Object.defineProperty(vp, 'clientHeight', {
    configurable: true,
    get: () => state.clientHeight,
  });
  return state;
}

interface RectRegistry {
  set(el: Element, box: BoxSpec | (() => BoxSpec)): void;
  restore(): void;
}

function installRectRegistry(): RectRegistry {
  const origGbcr = Element.prototype.getBoundingClientRect;
  const origOffsetW = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
  const origOffsetH = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
  const byElement = new WeakMap<Element, () => BoxSpec>();

  const lookup = (el: Element): BoxSpec | null => {
    const fn = byElement.get(el);
    return fn ? fn() : null;
  };

  Element.prototype.getBoundingClientRect = function (this: Element): DOMRect {
    const r = lookup(this);
    if (r) {
      return {
        top: r.top,
        left: r.left,
        width: r.width,
        height: r.height,
        right: r.left + r.width,
        bottom: r.top + r.height,
        x: r.left,
        y: r.top,
        toJSON: () => r,
      } as DOMRect;
    }
    return origGbcr.call(this);
  };

  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get(this: HTMLElement): number {
      const r = lookup(this);
      if (r) return Math.round(r.width);
      return origOffsetW?.get ? origOffsetW.get.call(this) : 0;
    },
  });

  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement): number {
      const r = lookup(this);
      if (r) return Math.round(r.height);
      return origOffsetH?.get ? origOffsetH.get.call(this) : 0;
    },
  });

  return {
    set(el, box) {
      byElement.set(el, typeof box === 'function' ? box : () => box);
    },
    restore() {
      Element.prototype.getBoundingClientRect = origGbcr;
      if (origOffsetW) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', origOffsetW);
      if (origOffsetH) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', origOffsetH);
    },
  };
}

interface RafController {
  readonly pendingCount: () => number;
  flushAll(maxSteps?: number, stepMs?: number): number;
  restore(): void;
}

function installManualRaf(initialNow = 100): RafController {
  const origWinRaf = window.requestAnimationFrame;
  const origWinCaf = window.cancelAnimationFrame;
  const origGlobalRaf = globalThis.requestAnimationFrame;
  const origGlobalCaf = globalThis.cancelAnimationFrame;

  let nextId = 1;
  let now = initialNow;
  const callbacks = new Map<number, FrameRequestCallback>();

  const rafImpl = ((cb: FrameRequestCallback) => {
    const id = nextId++;
    callbacks.set(id, cb);
    return id;
  }) as typeof requestAnimationFrame;

  const cafImpl = ((id: number) => {
    callbacks.delete(id);
  }) as typeof cancelAnimationFrame;

  window.requestAnimationFrame = rafImpl;
  window.cancelAnimationFrame = cafImpl;
  globalThis.requestAnimationFrame = rafImpl;
  globalThis.cancelAnimationFrame = cafImpl;

  return {
    pendingCount: () => callbacks.size,
    flushAll(maxSteps = 20, stepMs = 16): number {
      let total = 0;
      for (let i = 0; i < maxSteps && callbacks.size > 0; i += 1) {
        now += stepMs;
        const batch = Array.from(callbacks.entries());
        callbacks.clear();
        for (const [, cb] of batch) {
          cb(now);
        }
        total += batch.length;
      }
      return total;
    },
    restore() {
      callbacks.clear();
      window.requestAnimationFrame = origWinRaf;
      window.cancelAnimationFrame = origWinCaf;
      globalThis.requestAnimationFrame = origGlobalRaf;
      globalThis.cancelAnimationFrame = origGlobalCaf;
    },
  };
}

interface ControlledResizeObserverHarness {
  trigger(el: Element, opts: { borderBoxWidth: number; borderBoxHeight: number }): void;
  triggerBatch(items: Array<{ target: Element; width: number; height: number }>): void;
  isObserved(el: Element): boolean;
  observedCount(): number;
  activeInstances(): number;
  restore(): void;
}

function installControlledResizeObserver(): ControlledResizeObserverHarness {
  const origWinRO = window.ResizeObserver;
  const origGlobalRO = globalThis.ResizeObserver;
  const instances = new Set<{ cb: ResizeObserverCallback; targets: Set<Element> }>();

  class MockResizeObserver {
    private readonly rec: { cb: ResizeObserverCallback; targets: Set<Element> };
    constructor(cb: ResizeObserverCallback) {
      this.rec = { cb, targets: new Set<Element>() };
      instances.add(this.rec);
    }
    observe(target: Element): void {
      this.rec.targets.add(target);
    }
    unobserve(target: Element): void {
      this.rec.targets.delete(target);
    }
    disconnect(): void {
      this.rec.targets.clear();
      instances.delete(this.rec);
    }
  }

  window.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
  globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;

  const makeEntry = (target: Element, width: number, height: number): ResizeObserverEntry =>
    ({
      target,
      contentRect: {
        width,
        height,
        top: 0,
        left: 0,
        right: width,
        bottom: height,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      },
      borderBoxSize: [{ inlineSize: width, blockSize: height }],
      contentBoxSize: [{ inlineSize: width, blockSize: height }],
      devicePixelContentBoxSize: [],
    }) as unknown as ResizeObserverEntry;

  return {
    trigger(el, opts) {
      this.triggerBatch([{ target: el, width: opts.borderBoxWidth, height: opts.borderBoxHeight }]);
    },
    triggerBatch(items) {
      for (const inst of Array.from(instances)) {
        const matching: ResizeObserverEntry[] = [];
        for (const item of items) {
          if (inst.targets.has(item.target)) {
            matching.push(makeEntry(item.target, item.width, item.height));
          }
        }
        if (matching.length > 0) {
          inst.cb(matching, {} as ResizeObserver);
        }
      }
    },
    isObserved(el) {
      for (const inst of instances) {
        if (inst.targets.has(el)) return true;
      }
      return false;
    },
    observedCount() {
      let n = 0;
      for (const inst of instances) n += inst.targets.size;
      return n;
    },
    activeInstances: () => instances.size,
    restore() {
      instances.clear();
      window.ResizeObserver = origWinRO;
      globalThis.ResizeObserver = origGlobalRO;
    },
  };
}

interface GpuGlassDrawRecord {
  programKind: string;
  quadRect: [number, number, number, number];
  drawOffset: [number, number];
  rawPassthrough: number;
}

interface FullWebGL2And2DMock {
  readonly gpuGlassDraws: GpuGlassDrawRecord[];
  readonly getBlitDrawImageCount: (canvas: HTMLCanvasElement) => number;
  clearGpuDraws(): void;
  setWebGL2Available(available: boolean): void;
  restore(): void;
}

function installFullWebGL2And2DMock(webgl2InitiallyAvailable = true): FullWebGL2And2DMock {
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  const origToDataURL = HTMLCanvasElement.prototype.toDataURL;

  const glByCanvas = new WeakMap<HTMLCanvasElement, WebGL2RenderingContext>();
  const ctx2dByCanvas = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();
  const gpuGlassDraws: GpuGlassDrawRecord[] = [];
  let webgl2Available = webgl2InitiallyAvailable;
  let dataUrlSeq = 0;
  let nextSeq = 1;

  HTMLCanvasElement.prototype.toDataURL = vi.fn(() => {
    dataUrlSeq += 1;
    return `data:image/png;base64,${btoa(`apogee-test-png-${dataUrlSeq}`)}`;
  }) as unknown as typeof HTMLCanvasElement.prototype.toDataURL;

  HTMLCanvasElement.prototype.getContext = vi.fn(function (
    this: HTMLCanvasElement,
    type: string
  ) {
    if (type === 'webgl2') {
      if (!webgl2Available) return null;
      const existing = glByCanvas.get(this);
      if (existing) return existing;

      const uniformLocNames = new Map<object, string>();
      const uniformValues = new Map<string, unknown>();
      const programKind = new WeakMap<object, string>();
      let boundFbo: object | null = null;
      let currentProgram: object | null = null;
      const canvasRef = this;
      const loseContextExt = { loseContext: vi.fn() };

      const gl: Record<string, unknown> = {
        canvas: canvasRef,
        VERTEX_SHADER: 0x8b31,
        FRAGMENT_SHADER: 0x8b30,
        COMPILE_STATUS: 0x8b81,
        LINK_STATUS: 0x8b82,
        ARRAY_BUFFER: 0x8892,
        STATIC_DRAW: 0x88e4,
        FLOAT: 0x1406,
        HALF_FLOAT: 0x140b,
        UNSIGNED_BYTE: 0x1401,
        RGBA: 0x1908,
        RGBA8: 0x8058,
        RGBA16F: 0x881a,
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
        TEXTURE5: 0x84c5,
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
          name === 'WEBGL_lose_context' ? loseContextExt : null
        ),
        getParameter: vi.fn((p: number) => (p === 0x0d33 ? 4096 : 16)),

        createShader: vi.fn((shaderType: number) => ({ id: nextSeq++, shaderType, src: '' })),
        shaderSource: vi.fn((shader: { src: string }, src: string) => {
          shader.src = src;
        }),
        compileShader: vi.fn(),
        getShaderParameter: vi.fn(() => true),
        getShaderInfoLog: vi.fn(() => ''),
        deleteShader: vi.fn(),

        createProgram: vi.fn(() => ({ id: nextSeq++, shaders: [] as Array<{ src: string }> })),
        attachShader: vi.fn(
          (prog: { shaders: Array<{ src: string }> }, shader: { src: string }) => {
            prog.shaders.push(shader);
          }
        ),
        bindAttribLocation: vi.fn(),
        linkProgram: vi.fn((prog: { shaders: Array<{ src: string }> }) => {
          const joined = prog.shaders.map((s) => s.src).join('\n');
          if (joined.includes('uZoneBColor') && !joined.includes('uQuadRect')) {
            programKind.set(prog, 'stage-normalize');
          } else if (joined.includes('uQuadRect') && joined.includes('uBrowserHoleCount')) {
            programKind.set(
              prog,
              joined.includes('uBlurLevel') || joined.includes('uShapeKind')
                ? 'glass'
                : 'raw-passthrough'
            );
          } else if (joined.includes('uQuadRect')) {
            programKind.set(prog, 'raw-passthrough');
          } else {
            programKind.set(prog, 'other');
          }
        }),
        getProgramParameter: vi.fn(() => true),
        getProgramInfoLog: vi.fn(() => ''),
        deleteProgram: vi.fn(),
        useProgram: vi.fn((prog: object | null) => {
          currentProgram = prog;
        }),

        createVertexArray: vi.fn(() => ({ id: nextSeq++ })),
        bindVertexArray: vi.fn(),
        deleteVertexArray: vi.fn(),
        createBuffer: vi.fn(() => ({ id: nextSeq++ })),
        bindBuffer: vi.fn(),
        bufferData: vi.fn(),
        deleteBuffer: vi.fn(),
        getAttribLocation: vi.fn(() => 0),
        enableVertexAttribArray: vi.fn(),
        vertexAttribPointer: vi.fn(),
        createTexture: vi.fn(() => ({ id: nextSeq++ })),
        bindTexture: vi.fn(),
        deleteTexture: vi.fn(),
        texParameteri: vi.fn(),
        pixelStorei: vi.fn(),
        activeTexture: vi.fn(),
        texImage2D: vi.fn(),
        createFramebuffer: vi.fn(() => ({ id: nextSeq++ })),
        bindFramebuffer: vi.fn((_t: number, fbo: object | null) => {
          boundFbo = fbo;
        }),
        framebufferTexture2D: vi.fn(),
        checkFramebufferStatus: vi.fn(() => 0x8cd5),
        deleteFramebuffer: vi.fn(),

        getUniformLocation: vi.fn((_prog: object, name: string) => {
          const loc = { id: nextSeq++, name };
          uniformLocNames.set(loc, name);
          return loc;
        }),
        uniform1i: vi.fn((loc: object | null, v: number) => {
          const name = loc ? uniformLocNames.get(loc) : undefined;
          if (name) uniformValues.set(name, v);
        }),
        uniform1f: vi.fn((loc: object | null, v: number) => {
          const name = loc ? uniformLocNames.get(loc) : undefined;
          if (name) uniformValues.set(name, v);
        }),
        uniform2f: vi.fn((loc: object | null, x: number, y: number) => {
          const name = loc ? uniformLocNames.get(loc) : undefined;
          if (name) uniformValues.set(name, [x, y]);
        }),
        uniform3f: vi.fn((loc: object | null, x: number, y: number, z: number) => {
          const name = loc ? uniformLocNames.get(loc) : undefined;
          if (name) uniformValues.set(name, [x, y, z]);
        }),
        uniform4f: vi.fn((loc: object | null, x: number, y: number, z: number, w: number) => {
          const name = loc ? uniformLocNames.get(loc) : undefined;
          if (name) uniformValues.set(name, [x, y, z, w]);
        }),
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
          if (canvasRef.id === GPU_GLASS_CANVAS_ID && boundFbo === null && currentProgram) {
            const kind = programKind.get(currentProgram) ?? 'other';
            if (kind === 'glass' || kind === 'raw-passthrough') {
              gpuGlassDraws.push({
                programKind: kind,
                quadRect: (uniformValues.get('uQuadRect') as [number, number, number, number]) ?? [
                  0, 0, 0, 0,
                ],
                drawOffset: (uniformValues.get('uDrawOffset') as [number, number]) ?? [0, 0],
                rawPassthrough: Number(
                  uniformValues.get('uRawStagePassthrough') ??
                    uniformValues.get('uRawPassthrough') ??
                    (kind === 'raw-passthrough' ? 1 : 0)
                ),
              });
            }
          }
        }),
      };

      const typedGl = gl as unknown as WebGL2RenderingContext;
      glByCanvas.set(this, typedGl);
      return typedGl;
    }

    if (type === '2d') {
      if (glByCanvas.has(this)) return null;
      const existing = ctx2dByCanvas.get(this);
      if (existing) return existing;
      const ctx2d = {
        canvas: this,
        clearRect: vi.fn(),
        fillRect: vi.fn(),
        drawImage: vi.fn(),
        createImageData: vi.fn((w: number, h: number) => ({
          width: w,
          height: h,
          data: new Uint8ClampedArray(Math.max(0, w) * Math.max(0, h) * 4),
        })),
        putImageData: vi.fn(),
      } as unknown as CanvasRenderingContext2D;
      ctx2dByCanvas.set(this, ctx2d);
      return ctx2d;
    }

    return null;
  }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

  return {
    gpuGlassDraws,
    getBlitDrawImageCount(canvas: HTMLCanvasElement) {
      const ctx2d = ctx2dByCanvas.get(canvas);
      if (!ctx2d) return 0;
      const fn = ctx2d.drawImage as unknown as ReturnType<typeof vi.fn>;
      return fn.mock?.calls?.length ?? 0;
    },
    clearGpuDraws() {
      gpuGlassDraws.length = 0;
    },
    setWebGL2Available(available: boolean) {
      webgl2Available = available;
    },
    restore() {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      HTMLCanvasElement.prototype.toDataURL = origToDataURL;
    },
  };
}

function createHarness(options?: { config?: ApogeeConfig; surfaceRole?: SurfaceRole }) {
  let config = options?.config ?? makeDefaultConfig();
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

  const ctx: PluginContext = {
    host,
    domHub,
    fontLoader,
    perf,
    rpc,
    surfaceRole: options?.surfaceRole ?? 'primary',
    locale: HOST_LOCALE_API,
    getConfig: () => config,
    patchConfig: () => {},
    getCapabilities: () => null,
    getWallpaperStatus: () => makeWallpaperStatus(),
    getAdaptivePalette: () => null,
    getTelemetry: () => null,
    getActivePlugins: () => ['theme-optics'],
    getDiagnostics: () => host.inspectDiagnostics(options?.surfaceRole ?? 'primary'),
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
    setConfig(next: ApogeeConfig) {
      config = next;
      themeOpticsPlugin.onConfig?.(next);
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

function mountStageEl(rects: RectRegistry, width = 1600, height = 960): HTMLElement {
  const stage = document.createElement('div');
  stage.id = STAGE_ELEMENT_ID;
  stage.setAttribute('data-apogee-owned', '1');
  stage.setAttribute('data-apogee-stage-kind', 'aurora-ripple');
  stage.setAttribute('data-apogee-stage-opacity', '1');
  rects.set(stage, { top: 0, left: 0, width, height });

  const stageCanvas = document.createElement('canvas');
  stageCanvas.width = width;
  stageCanvas.height = height;
  rects.set(stageCanvas, { top: 0, left: 0, width, height });
  stage.appendChild(stageCanvas);

  document.body.prepend(stage);
  return stage;
}

async function flushMicrotasks(turns = 4): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

function getBlitCanvas(hostEl: HTMLElement): HTMLCanvasElement | null {
  return hostEl.querySelector<HTMLCanvasElement>(':scope > canvas[data-apogee-gpu-glass-plate="1"]');
}

// ============================================================================
// TESTS
// ============================================================================

describe('Adversarial: theme-optics dynamic resize sync, code-block glass, viewer chrome & theme.css contracts', () => {
  let rects: RectRegistry;
  let raf: RafController;
  let ro: ControlledResizeObserverHarness;
  let glMock: FullWebGL2And2DMock;
  let harnesses: Array<ReturnType<typeof createHarness>>;
  let controllers: AbortController[];

  beforeEach(() => {
    clearSoftGlassModuleCaches();
    document.head.replaceChildren();
    document.body.replaceChildren();
    document.documentElement.removeAttribute('data-apogee-active');
    document.documentElement.removeAttribute('data-apogee-stage-active');
    document.documentElement.removeAttribute('data-apogee-scheme');
    setViewportSize(1600, 960, 1);

    rects = installRectRegistry();
    raf = installManualRaf();
    ro = installControlledResizeObserver();
    glMock = installFullWebGL2And2DMock(true);
    harnesses = [];
    controllers = [];
  });

  afterEach(() => {
    for (const ac of controllers) ac.abort();
    for (const h of harnesses) h.dispose();
    glMock.restore();
    ro.restore();
    raf.restore();
    rects.restore();
    clearSoftGlassModuleCaches();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  function trackHarness(opts?: { config?: ApogeeConfig; surfaceRole?: SurfaceRole }) {
    const h = createHarness(opts);
    harnesses.push(h);
    return h;
  }

  function trackAc() {
    const ac = new AbortController();
    controllers.push(ac);
    return ac;
  }

  // ==========================================================================
  // 1. Dynamic Resize Sync for Tier-1 GPU Cards & Companion Surfaces
  // ==========================================================================

  describe('1. Dynamic resize sync for Tier-1 GPU cards & companion surfaces', () => {
    it('immediately syncs user-bubble GPU card descriptor & blitted canvas AND shifts sibling card below on expand/collapse even when short conversation viewport height does not change', async () => {
      mountStageEl(rects);

      const convView = document.createElement('div');
      convView.setAttribute('data-testid', 'conversation-view');
      const vp = document.createElement('div');
      vp.setAttribute('data-testid', 'autoscroll-viewport');
      rects.set(vp, { top: 40, left: 260, width: 980, height: 820 });
      // Short conversation: scrollHeight === clientHeight before & after expand!
      attachScrollMetrics(vp, { scrollTop: 0, scrollHeight: 820, clientHeight: 820 });

      const contentWrapper = document.createElement('div');
      rects.set(contentWrapper, { top: 40, left: 260, width: 980, height: 820 });

      const bubble1 = document.createElement('div');
      bubble1.setAttribute('data-testid', 'user-message-bubble');
      bubble1.className = 'agy-user-bubble';
      bubble1.textContent = 'Expandable prompt';
      let b1Box: BoxSpec = { top: 80, left: 320, width: 520, height: 72 };
      rects.set(bubble1, () => b1Box);

      const bubble2 = document.createElement('div');
      bubble2.setAttribute('data-testid', 'user-message-bubble');
      bubble2.className = 'agy-user-bubble';
      bubble2.textContent = 'Sibling prompt below';
      let b2Box: BoxSpec = { top: 180, left: 320, width: 520, height: 64 };
      rects.set(bubble2, () => b2Box);

      contentWrapper.append(bubble1, bubble2);
      vp.appendChild(contentWrapper);
      convView.appendChild(vp);
      document.body.appendChild(convView);

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      window.dispatchEvent(new CustomEvent(STAGE_FRAME_EVENT));
      await flushMicrotasks();
      raf.flushAll();

      expect(bubble1.getAttribute('data-apogee-gpu-glass-host')).toBe('1');
      expect(bubble2.getAttribute('data-apogee-gpu-glass-host')).toBe('1');
      expect(ro.isObserved(bubble1)).toBe(true);
      expect(ro.isObserved(bubble2)).toBe(true);

      const plate1 = getBlitCanvas(bubble1)!;
      const plate2 = getBlitCanvas(bubble2)!;
      expect(plate1).not.toBeNull();
      expect(plate2).not.toBeNull();
      // Initial canvas pixel height = ceil(72 + 12px pad) = 84
      expect(plate1.height).toBe(84);

      // Expand bubble1 via pure ResizeObserver (no DOM mutation, contentWrapper height unchanged!)
      // Sibling bubble2 shifts down by +120px without resizing itself
      glMock.clearGpuDraws();
      b1Box = { top: 80, left: 320, width: 520, height: 192 };
      b2Box = { top: 300, left: 320, width: 520, height: 64 };
      ro.trigger(bubble1, { borderBoxWidth: 520, borderBoxHeight: 192 });
      raf.flushAll();

      // Blitted canvas for bubble1 must immediately grow to ceil(192 + 12) = 204
      expect(plate1.height).toBe(204);
      // GPU draws must reflect BOTH bubble1's new height (192) AND sibling bubble2's shifted top (300)
      const b1Draw = glMock.gpuGlassDraws.find(
        (d) => Math.abs(d.quadRect[3] - 192) < 1 && Math.abs(d.quadRect[1] - 80) < 1
      );
      const b2Draw = glMock.gpuGlassDraws.find(
        (d) => Math.abs(d.quadRect[3] - 64) < 1 && Math.abs(d.quadRect[1] - 300) < 1
      );
      expect(b1Draw, 'expanded user-bubble GPU draw').toBeDefined();
      expect(b2Draw, 'shifted sibling user-bubble GPU draw at top=300').toBeDefined();

      // Collapse bubble1 back down
      glMock.clearGpuDraws();
      b1Box = { top: 80, left: 320, width: 520, height: 72 };
      b2Box = { top: 180, left: 320, width: 520, height: 64 };
      ro.trigger(bubble1, { borderBoxWidth: 520, borderBoxHeight: 72 });
      raf.flushAll();

      expect(plate1.height).toBe(84);
      const b2CollapsedDraw = glMock.gpuGlassDraws.find(
        (d) => Math.abs(d.quadRect[3] - 64) < 1 && Math.abs(d.quadRect[1] - 180) < 1
      );
      expect(b2CollapsedDraw, 'sibling restored to top=180 after collapse').toBeDefined();
    });

    it.each(['reduced', 'off'] as const)(
      'syncs changed-files-card, artifact-card, step-plan, and code-block GPU cards immediately when motion=%s, on sub-4px (>0.5px) deltas, and on width changes',
      async (motionMode) => {
        mountStageEl(rects);

        const vp = document.createElement('div');
        vp.setAttribute('data-testid', 'autoscroll-viewport');
        rects.set(vp, { top: 40, left: 260, width: 980, height: 820 });
        attachScrollMetrics(vp, { scrollTop: 0, scrollHeight: 1400, clientHeight: 820 });

        const specs: Array<{ el: HTMLElement; box: BoxSpec; role: string }> = [
          {
            role: 'changed-files-card',
            el: Object.assign(document.createElement('div'), { textContent: '3 files' }),
            box: { top: 60, left: 300, width: 600, height: 80 },
          },
          {
            role: 'artifact-card',
            el: Object.assign(document.createElement('div'), { textContent: 'Plan' }),
            box: { top: 160, left: 300, width: 600, height: 90 },
          },
          {
            role: 'step-plan',
            el: Object.assign(document.createElement('div'), { textContent: 'Steps' }),
            box: { top: 270, left: 300, width: 600, height: 100 },
          },
          {
            role: 'code-block',
            el: Object.assign(document.createElement('div'), {
              className: 'md-code-surface rounded-xl',
              textContent: 'code',
            }),
            box: { top: 390, left: 300, width: 600, height: 120 },
          },
        ];

        specs[0].el.setAttribute('data-testid', 'changed-files-card');
        specs[1].el.setAttribute('data-testid', 'artifact-card');
        specs[2].el.setAttribute('data-testid', 'step-plan');

        for (const s of specs) {
          rects.set(s.el, () => s.box);
          vp.appendChild(s.el);
        }
        document.body.appendChild(vp);

        const h = trackHarness({
          config: makeDefaultConfig({ theme: { motion: motionMode } }),
        });
        const ac = trackAc();
        themeOpticsPlugin.mount(h.ctx, ac.signal);
        window.dispatchEvent(new CustomEvent(STAGE_FRAME_EVENT));
        await flushMicrotasks();
        raf.flushAll();

        for (const s of specs) {
          expect(s.el.getAttribute('data-apogee-gpu-glass-host'), s.role).toBe('1');
          expect(s.el.getAttribute('data-apogee-glass-role'), s.role).toBe(s.role);
          expect(ro.isObserved(s.el), `${s.role} observed in RO`).toBe(true);

          const plate = getBlitCanvas(s.el)!;
          expect(plate, `${s.role} blit plate`).not.toBeNull();
          expect(plate.height).toBe(s.box.height + 12);

          // 1. Sub-threshold (<4px, >0.5px) height change: +2px
          s.box = { ...s.box, height: s.box.height + 2 };
          ro.trigger(s.el, { borderBoxWidth: s.box.width, borderBoxHeight: s.box.height });
          raf.flushAll();
          expect(plate.height, `${s.role} +2px sub-4px height sync`).toBe(s.box.height + 12);

          // 2. Large expand (+100px) in reduced/off motion (no SmoothHeight animation)
          s.box = { ...s.box, height: s.box.height + 100 };
          ro.trigger(s.el, { borderBoxWidth: s.box.width, borderBoxHeight: s.box.height });
          raf.flushAll();
          expect(plate.height, `${s.role} +100px height sync`).toBe(s.box.height + 12);

          // 3. Width-only change (+80px)
          s.box = { ...s.box, width: s.box.width + 80 };
          ro.trigger(s.el, { borderBoxWidth: s.box.width, borderBoxHeight: s.box.height });
          raf.flushAll();
          expect(plate.width, `${s.role} +80px width sync`).toBe(s.box.width + 12);
        }
      }
    );

    it('observes overflowUnlockEl on Tier-1 GPU cards and re-syncs GPU card geometry when overflowUnlockEl resizes', async () => {
      mountStageEl(rects);

      const vp = document.createElement('div');
      vp.setAttribute('data-testid', 'autoscroll-viewport');
      rects.set(vp, { top: 40, left: 260, width: 980, height: 820 });
      attachScrollMetrics(vp, { scrollTop: 0, scrollHeight: 820, clientHeight: 820 });

      const collapsible = document.createElement('div');
      collapsible.className = 'overflow-y-auto';
      let collBox: BoxSpec = { top: 80, left: 300, width: 600, height: 120 };
      rects.set(collapsible, () => collBox);

      const stepPlan = document.createElement('div');
      stepPlan.setAttribute('data-testid', 'step-plan');
      stepPlan.textContent = 'Checklist';
      let cardBox: BoxSpec = { top: 84, left: 304, width: 592, height: 112 };
      rects.set(stepPlan, () => cardBox);

      collapsible.appendChild(stepPlan);
      vp.appendChild(collapsible);
      document.body.appendChild(vp);

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      window.dispatchEvent(new CustomEvent(STAGE_FRAME_EVENT));
      await flushMicrotasks();
      raf.flushAll();

      expect(stepPlan.getAttribute('data-apogee-gpu-glass-host')).toBe('1');
      expect(collapsible.getAttribute('data-apogee-glass-overflow-unlock')).toBe('visible');
      expect(ro.isObserved(collapsible)).toBe(true);

      const plate = getBlitCanvas(stepPlan)!;
      expect(plate.height).toBe(124);

      // Resize ONLY the overflowUnlockEl container while card's rect updates
      collBox = { top: 80, left: 300, width: 600, height: 240 };
      cardBox = { top: 84, left: 304, width: 592, height: 232 };
      ro.trigger(collapsible, { borderBoxWidth: 600, borderBoxHeight: 240 });
      raf.flushAll();

      expect(plate.height).toBe(244);

      // Add a second GPU card inside the SAME overflowUnlockEl and verify both stay synced
      const codeBlock = document.createElement('div');
      codeBlock.className = 'md-code-surface rounded-xl';
      codeBlock.textContent = 'const x = 1;';
      let codeBox: BoxSpec = { top: 324, left: 304, width: 592, height: 100 };
      rects.set(codeBlock, () => codeBox);
      collapsible.appendChild(codeBlock);
      // Force full sync via config re-apply
      h.setConfig(makeDefaultConfig());
      await flushMicrotasks();
      raf.flushAll();

      const codePlate = getBlitCanvas(codeBlock)!;
      expect(codePlate).not.toBeNull();
      expect(codePlate.height).toBe(112);

      // Resize ONLY the shared overflowUnlockEl container -> BOTH cards must update
      collBox = { top: 80, left: 300, width: 600, height: 420 };
      cardBox = { top: 84, left: 304, width: 592, height: 250 };
      codeBox = { top: 342, left: 304, width: 592, height: 150 };
      ro.trigger(collapsible, { borderBoxWidth: 600, borderBoxHeight: 420 });
      raf.flushAll();

      expect(plate.height).toBe(262);
      expect(codePlate.height).toBe(162);
    });

    it('re-syncs composer-context-bar when deviceProjectBar width changes or composer grows vertically even with NO holiday-snow-overlay present', async () => {
      mountStageEl(rects);

      const composerOuter = document.createElement('div');
      composerOuter.className = 'surface-composer';
      let outerBox: BoxSpec = { top: 760, left: 340, width: 720, height: 120 };
      rects.set(composerOuter, () => outerBox);

      const deviceWrapper = document.createElement('div');
      deviceWrapper.setAttribute('data-testid', 'device-project-wrapper');
      const deviceBar = document.createElement('div');
      deviceBar.setAttribute('data-testid', 'device-project-bar');
      deviceBar.textContent = 'local · Apogee';
      let barBox: BoxSpec = { top: 720, left: 340, width: 180, height: 32 };
      rects.set(deviceBar, () => barBox);
      rects.set(deviceWrapper, () => ({ ...barBox, width: 720 }));
      deviceWrapper.appendChild(deviceBar);

      const composerCard = document.createElement('div');
      composerCard.className = 'surface-composer-card';
      let cardBox: BoxSpec = { top: 760, left: 340, width: 720, height: 120 };
      rects.set(composerCard, () => cardBox);

      // Deliberately NO holiday-snow-overlay anywhere in the DOM!
      composerOuter.append(deviceWrapper, composerCard);
      document.body.appendChild(composerOuter);

      const h = trackHarness({ config: makeDefaultConfig() });
      vi.spyOn(h.host, 'collectComposerParts').mockReturnValue([
        {
          outer: composerOuter,
          card: composerCard,
          deviceProjectWrapper: deviceWrapper,
          deviceProjectBar: deviceBar,
          deviceProjectBarVisible: true,
          snowOverlay: null,
          frostOverlay: null,
        },
      ]);
      vi.spyOn(h.host, 'collectSoftGlassTargets').mockReturnValue([
        {
          element: composerCard,
          role: 'composer',
          mountMode: 'leaf-plate',
          radiusPx: 20,
        },
        {
          element: deviceBar,
          role: 'composer-context-bar',
          mountMode: 'leaf-plate',
          radiusPx: 12,
          gpuGlassEligible: true,
        },
      ]);

      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      window.dispatchEvent(new CustomEvent(STAGE_FRAME_EVENT));
      await flushMicrotasks();
      raf.flushAll();

      expect(deviceBar.getAttribute('data-apogee-gpu-glass-host')).toBe('1');
      expect(ro.isObserved(deviceBar)).toBe(true);
      expect(ro.isObserved(composerCard)).toBe(true);

      // 1. Project name changes -> deviceProjectBar widens (180 -> 290)
      glMock.clearGpuDraws();
      barBox = { top: 720, left: 340, width: 290, height: 32 };
      ro.trigger(deviceBar, { borderBoxWidth: 290, borderBoxHeight: 32 });
      raf.flushAll();

      const widenedDraw = glMock.gpuGlassDraws.find(
        (d) => Math.abs(d.quadRect[2] - 290) < 1 && Math.abs(d.quadRect[1] - 720) < 1
      );
      expect(widenedDraw, 'composer-context-bar GPU draw widened to 290px').toBeDefined();

      // 2. Composer grows vertically upward (with NO snowOverlay) -> deviceProjectBar shifts up (720 -> 660)
      glMock.clearGpuDraws();
      outerBox = { top: 700, left: 340, width: 720, height: 180 };
      cardBox = { top: 700, left: 340, width: 720, height: 180 };
      barBox = { top: 660, left: 340, width: 290, height: 32 };
      ro.trigger(composerCard, { borderBoxWidth: 720, borderBoxHeight: 180 });
      raf.flushAll();

      const shiftedDraw = glMock.gpuGlassDraws.find(
        (d) => Math.abs(d.quadRect[2] - 290) < 1 && Math.abs(d.quadRect[1] - 660) < 1
      );
      expect(
        shiftedDraw,
        'composer-context-bar GPU draw shifted upward to top=660 on composer vertical growth'
      ).toBeDefined();
    });

    it('republishes delegated Swarm Overview GPU cards (non-SmoothHeight .o2-goal/.o2-card AND SmoothHeight .o2-prog in reduced/off) over postMessage when resized directly', async () => {
      const origParentDesc = Object.getOwnPropertyDescriptor(window, 'parent');
      const mockParentWin = { postMessage: vi.fn() };
      Object.defineProperty(window, 'parent', { configurable: true, value: mockParentWin });

      try {
        const swarmHeader = document.createElement('header');
        rects.set(swarmHeader, { top: 0, left: 0, width: 760, height: 48 });

        const goalCard = document.createElement('section');
        goalCard.className = 'o2-goal';
        let goalBox: BoxSpec = { top: 80, left: 16, width: 728, height: 110 };
        rects.set(goalCard, () => goalBox);

        const progCard = document.createElement('section');
        progCard.className = 'o2-prog';
        let progBox: BoxSpec = { top: 210, left: 16, width: 728, height: 96 };
        rects.set(progCard, () => progBox);

        const workerCard = document.createElement('article');
        workerCard.className = 'o2-card';
        let workerBox: BoxSpec = { top: 326, left: 16, width: 356, height: 140 };
        rects.set(workerCard, () => workerBox);

        document.body.append(swarmHeader, goalCard, progCard, workerCard);

        const subH = trackHarness({
          config: makeDefaultConfig({ theme: { motion: 'reduced' } }),
          surfaceRole: 'sub-panel',
        });
        vi.spyOn(subH.host, 'collectSwarmStickyClipTargets').mockReturnValue({
          headerClipTargets: [],
          toolbarClipTargets: [],
          headerGapPx: 12,
          headerEl: swarmHeader,
          mainPaddingBottomPx: 32,
          tabPanes: [],
        });
        vi.spyOn(subH.host, 'collectSoftGlassTargets').mockReturnValue([
          {
            element: goalCard,
            role: 'swarm-card',
            mountMode: 'leaf-plate',
            radiusPx: 12,
            disableSmoothHeight: true,
            gpuGlassEligible: true,
          },
          {
            element: progCard,
            role: 'swarm-card',
            mountMode: 'leaf-plate',
            radiusPx: 10,
            disableSmoothHeight: false,
            smoothHeightKey: 'o2-prog',
            gpuGlassEligible: true,
          },
          {
            element: workerCard,
            role: 'swarm-card',
            mountMode: 'leaf-plate',
            radiusPx: 10,
            disableSmoothHeight: true,
            gpuGlassEligible: true,
          },
        ]);

        const subAc = trackAc();
        themeOpticsPlugin.mount(subH.ctx, subAc.signal);

        // Enable GPU delegation from authenticated parent
        mockParentWin.postMessage.mockClear();
        window.dispatchEvent(
          new MessageEvent('message', {
            source: mockParentWin as unknown as MessageEventSource,
            data: { type: 'apogee:subpanel-gpu-glass-mode', enabled: true },
          })
        );
        await flushMicrotasks();

        expect(goalCard.getAttribute('data-apogee-gpu-glass-host')).toBe('1');
        expect(progCard.getAttribute('data-apogee-gpu-glass-host')).toBe('1');
        expect(workerCard.getAttribute('data-apogee-gpu-glass-host')).toBe('1');
        expect(ro.isObserved(goalCard)).toBe(true);
        expect(ro.isObserved(progCard)).toBe(true);
        expect(ro.isObserved(workerCard)).toBe(true);

        // 1. Direct resize on non-SmoothHeight .o2-goal
        mockParentWin.postMessage.mockClear();
        goalBox = { top: 80, left: 16, width: 728, height: 170 };
        progBox = { top: 270, left: 16, width: 728, height: 96 };
        workerBox = { top: 386, left: 16, width: 356, height: 140 };
        ro.trigger(goalCard, { borderBoxWidth: 728, borderBoxHeight: 170 });
        raf.flushAll();

        expect(mockParentWin.postMessage).toHaveBeenCalled();
        const msg1 = mockParentWin.postMessage.mock.calls.at(-1)![0] as {
          type: string;
          surfaces: Array<{ height: number; top: number }>;
        };
        expect(msg1.type).toBe('apogee:subpanel-glass-surfaces');
        expect(msg1.surfaces.some((s) => Math.abs(s.height - 170) < 1)).toBe(true);
        expect(msg1.surfaces.some((s) => Math.abs(s.top - 270) < 1)).toBe(true);

        // 2. Direct resize on SmoothHeight .o2-prog in reduced motion (no SmoothHeight animation)
        mockParentWin.postMessage.mockClear();
        progBox = { top: 270, left: 16, width: 728, height: 220 };
        workerBox = { top: 510, left: 16, width: 356, height: 140 };
        ro.trigger(progCard, { borderBoxWidth: 728, borderBoxHeight: 220 });
        raf.flushAll();

        expect(mockParentWin.postMessage).toHaveBeenCalled();
        const msg2 = mockParentWin.postMessage.mock.calls.at(-1)![0] as {
          type: string;
          surfaces: Array<{ height: number; top: number }>;
        };
        expect(msg2.type).toBe('apogee:subpanel-glass-surfaces');
        expect(msg2.surfaces.some((s) => Math.abs(s.height - 220) < 1)).toBe(true);
        expect(msg2.surfaces.some((s) => Math.abs(s.top - 510) < 1)).toBe(true);

        // 3. Direct resize on non-SmoothHeight .o2-card
        mockParentWin.postMessage.mockClear();
        workerBox = { top: 510, left: 16, width: 356, height: 210 };
        ro.trigger(workerCard, { borderBoxWidth: 356, borderBoxHeight: 210 });
        raf.flushAll();

        expect(mockParentWin.postMessage).toHaveBeenCalled();
        const msg3 = mockParentWin.postMessage.mock.calls.at(-1)![0] as {
          type: string;
          surfaces: Array<{ height: number }>;
        };
        expect(msg3.surfaces.some((s) => Math.abs(s.height - 210) < 1)).toBe(true);
      } finally {
        if (origParentDesc) Object.defineProperty(window, 'parent', origParentDesc);
      }
    });

    it('re-syncs Code Review sticky file header pre-blitted rawStagePassthrough canvas when header resizes (e.g. filename wraps)', async () => {
      mountStageEl(rects);

      const sidePanel = document.createElement('div');
      sidePanel.setAttribute('data-side-panel-body', '');
      rects.set(sidePanel, { top: 44, left: 900, width: 680, height: 880 });

      const header = document.createElement('div');
      header.className = 'sticky top-0 bg-background';
      header.textContent = 'packages/plugins/theme-optics/src/index.ts';
      let hdrBox: BoxSpec = { top: 44, left: 900, width: 680, height: 36 };
      rects.set(header, () => hdrBox);

      sidePanel.appendChild(header);
      document.body.appendChild(sidePanel);

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      window.dispatchEvent(new CustomEvent(STAGE_FRAME_EVENT));
      await flushMicrotasks();
      raf.flushAll();

      const stickyCanvas = header.querySelector<HTMLCanvasElement>(
        'canvas[data-apogee-review-sticky-canvas="1"]'
      );
      expect(stickyCanvas).not.toBeNull();
      expect(stickyCanvas!.height).toBe(36);
      expect(ro.isObserved(header)).toBe(true);

      // Filename wraps to 2 lines -> height grows 36px -> 58px
      hdrBox = { top: 44, left: 900, width: 680, height: 58 };
      ro.trigger(header, { borderBoxWidth: 680, borderBoxHeight: 58 });
      raf.flushAll();

      expect(stickyCanvas!.height).toBe(58);
    });

    it('unobserves every resize listener and releases batch hooks cleanly on card detach and full plugin teardown', async () => {
      mountStageEl(rects);

      const appRoot = document.createElement('div');
      appRoot.id = 'root';
      document.body.appendChild(appRoot);

      const vp = document.createElement('div');
      vp.setAttribute('data-testid', 'autoscroll-viewport');
      rects.set(vp, { top: 40, left: 260, width: 980, height: 820 });
      attachScrollMetrics(vp, { scrollTop: 0, scrollHeight: 820, clientHeight: 820 });

      const bubble = document.createElement('div');
      bubble.setAttribute('data-testid', 'user-message-bubble');
      bubble.className = 'agy-user-bubble';
      bubble.textContent = 'Hello';
      rects.set(bubble, { top: 80, left: 320, width: 480, height: 70 });

      const bubble2 = document.createElement('div');
      bubble2.setAttribute('data-testid', 'user-message-bubble');
      bubble2.className = 'agy-user-bubble';
      bubble2.textContent = 'Sibling';
      rects.set(bubble2, { top: 170, left: 320, width: 480, height: 70 });

      const sidePanel = document.createElement('div');
      sidePanel.setAttribute('data-side-panel-body', '');
      rects.set(sidePanel, { top: 44, left: 900, width: 680, height: 880 });
      const reviewHeader = document.createElement('div');
      reviewHeader.className = 'sticky top-0 bg-background';
      rects.set(reviewHeader, { top: 44, left: 900, width: 680, height: 36 });
      sidePanel.appendChild(reviewHeader);

      vp.append(bubble, bubble2);
      appRoot.append(vp, sidePanel);

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      window.dispatchEvent(new CustomEvent(STAGE_FRAME_EVENT));
      await flushMicrotasks();
      raf.flushAll();

      expect(ro.isObserved(bubble)).toBe(true);
      expect(ro.isObserved(bubble2)).toBe(true);
      expect(ro.isObserved(reviewHeader)).toBe(true);

      // 1. Detaching a single card unobserves that card immediately while keeping sibling observed
      bubble.remove();
      await flushMicrotasks();
      raf.flushAll();
      expect(ro.isObserved(bubble)).toBe(false);
      expect(ro.isObserved(bubble2)).toBe(true);
      expect(() =>
        ro.trigger(bubble, { borderBoxWidth: 520, borderBoxHeight: 160 })
      ).not.toThrow();
      expect(bubble.getAttribute('data-apogee-gpu-glass-host')).toBeNull();

      // 2. Tear down the plugin completely
      ac.abort();
      await flushMicrotasks();

      expect(ro.isObserved(bubble)).toBe(false);
      expect(ro.isObserved(bubble2)).toBe(false);
      expect(ro.isObserved(reviewHeader)).toBe(false);
      expect(ro.observedCount()).toBe(0);

      // Simulated resize events after teardown MUST be a strict no-op with zero ghost re-attachments
      expect(() =>
        ro.triggerBatch([
          { target: bubble2, width: 520, height: 140 },
          { target: reviewHeader, width: 680, height: 60 },
        ])
      ).not.toThrow();
      expect(bubble2.getAttribute('data-apogee-gpu-glass-host')).toBeNull();
      expect(getBlitCanvas(bubble2)).toBeNull();
      expect(reviewHeader.querySelector('canvas[data-apogee-review-sticky-canvas="1"]')).toBeNull();

      // Disposing DomEventHub disconnects the final empty ResizeObserver instance cleanly
      h.dispose();
      expect(ro.activeInstances()).toBe(0);
    });
  });

  // ==========================================================================
  // 2. Code Block Soft Glass (Tier-1 GPU + Tier-2 SVG Fallback) & Toggle Groups
  // ==========================================================================

  describe('2. Code block Soft Glass, Tier-2 SVG fallback, nested blocks & toggle groups', () => {
    it('attaches Tier-1 GPU glass to outer .md-code-surface & .mermaid-wrapper, stamps header/nested/toggle-group attributes, and rejects nested/side-panel/dialog blocks', async () => {
      mountStageEl(rects);

      const vp = document.createElement('div');
      vp.setAttribute('data-testid', 'autoscroll-viewport');
      rects.set(vp, { top: 40, left: 260, width: 980, height: 820 });
      attachScrollMetrics(vp, { scrollTop: 0, scrollHeight: 1000, clientHeight: 820 });

      const outerCode = document.createElement('div');
      outerCode.className = 'md-code-surface rounded-xl';
      rects.set(outerCode, { top: 80, left: 300, width: 640, height: 240 });

      const outerHeader = document.createElement('div');
      outerHeader.className = 'flex items-center border-b px-3 py-1.5';
      const toggleGroup = document.createElement('div');
      toggleGroup.setAttribute('data-testid', 'code-block-preview-toggle');
      outerHeader.appendChild(toggleGroup);

      const preview = document.createElement('div');
      preview.setAttribute('data-testid', 'markdown-code-block-preview');
      const nestedCode = document.createElement('div');
      nestedCode.className = 'md-code-surface rounded-lg';
      rects.set(nestedCode, { top: 140, left: 320, width: 580, height: 120 });
      preview.appendChild(nestedCode);
      outerCode.append(outerHeader, preview);

      const mermaid = document.createElement('div');
      mermaid.className = 'mermaid-wrapper rounded-xl';
      rects.set(mermaid, { top: 350, left: 300, width: 600, height: 200 });

      // Excluded side-panel code block
      const sidePanel = document.createElement('div');
      sidePanel.setAttribute('data-side-panel-body', '');
      const sideCode = document.createElement('div');
      sideCode.className = 'md-code-surface rounded-xl';
      rects.set(sideCode, { top: 80, left: 1000, width: 500, height: 200 });
      sidePanel.appendChild(sideCode);

      vp.append(outerCode, mermaid);
      document.body.append(vp, sidePanel);

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      window.dispatchEvent(new CustomEvent(STAGE_FRAME_EVENT));
      await flushMicrotasks();
      raf.flushAll();

      // Outer code block & mermaid get Tier-1 GPU Soft Glass
      expect(outerCode.getAttribute('data-apogee-glass-role')).toBe('code-block');
      expect(outerCode.getAttribute('data-apogee-gpu-glass-host')).toBe('1');
      expect(getBlitCanvas(outerCode)).not.toBeNull();

      expect(mermaid.getAttribute('data-apogee-glass-role')).toBe('code-block');
      expect(mermaid.getAttribute('data-apogee-gpu-glass-host')).toBe('1');
      expect(getBlitCanvas(mermaid)).not.toBeNull();

      // Header, nested surface, and toggle group receive exact semantic attributes
      expect(outerHeader.getAttribute('data-apogee-code-header')).toBe('1');
      expect(nestedCode.getAttribute('data-apogee-code-nested')).toBe('1');
      expect(toggleGroup.getAttribute('data-apogee-toggle-group')).toBe('1');

      // Strict non-nesting & side-panel exclusion
      expect(nestedCode.getAttribute('data-apogee-gpu-glass-host')).toBeNull();
      expect(nestedCode.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(sideCode.getAttribute('data-apogee-gpu-glass-host')).toBeNull();
      expect(sideCode.getAttribute('data-apogee-glass-host')).toBeNull();
    });

    it('falls back cleanly to Tier-2 SVG leaf-plate Soft Glass on code-block when WebGL2 GPU Glass is unavailable', async () => {
      glMock.setWebGL2Available(false);
      mountStageEl(rects);

      const vp = document.createElement('div');
      vp.setAttribute('data-testid', 'autoscroll-viewport');
      rects.set(vp, { top: 40, left: 260, width: 980, height: 820 });
      attachScrollMetrics(vp, { scrollTop: 0, scrollHeight: 820, clientHeight: 820 });

      const codeBlock = document.createElement('div');
      codeBlock.className = 'md-code-surface rounded-xl';
      rects.set(codeBlock, { top: 80, left: 300, width: 640, height: 180 });
      vp.appendChild(codeBlock);
      document.body.appendChild(vp);

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      await flushMicrotasks();
      raf.flushAll();

      expect(codeBlock.getAttribute('data-apogee-gpu-glass-host')).toBeNull();
      expect(codeBlock.getAttribute('data-apogee-glass-role')).toBe('code-block');
      expect(codeBlock.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
    });
  });

  // ==========================================================================
  // 3. Viewer Chrome Stamping, Stage = none Cleanup & Full Lifecycle Idempotency
  // ==========================================================================

  describe('3. Viewer chrome transparency, Stage = none cleanup & zero-residue teardown', () => {
    it('stamps all 6 semantic attributes when Stage is active, never stamps safe exclusions, removes all 6 on Stage=none and teardown, and cleanly restores on re-mount', async () => {
      mountStageEl(rects);

      const vp = document.createElement('div');
      vp.setAttribute('data-testid', 'autoscroll-viewport');
      rects.set(vp, { top: 40, left: 260, width: 980, height: 820 });

      const outerCode = document.createElement('div');
      outerCode.className = 'md-code-surface rounded-xl';
      rects.set(outerCode, { top: 80, left: 300, width: 640, height: 220 });
      const codeHeader = document.createElement('div');
      codeHeader.className = 'border-b';
      const toggleGroup = document.createElement('div');
      toggleGroup.setAttribute('data-slot', 'toggle-group');
      codeHeader.appendChild(toggleGroup);
      const nestedCode = document.createElement('div');
      nestedCode.className = 'md-code-surface';
      outerCode.append(codeHeader, nestedCode);
      vp.appendChild(outerCode);

      const mediaToolbar = document.createElement('div');
      mediaToolbar.setAttribute('data-testid', 'media-viewport-toolbar');
      const crossBanner = document.createElement('div');
      crossBanner.setAttribute('data-testid', 'agent-browser-cross-window-banner');
      const zoomControls = document.createElement('div');
      zoomControls.setAttribute('data-testid', 'media-zoom-controls');

      const sidePanel = document.createElement('div');
      sidePanel.setAttribute('data-side-panel-body', '');
      const reconnectingBanner = document.createElement('div');
      reconnectingBanner.setAttribute('data-testid', 'file-viewer-reconnecting-banner');
      reconnectingBanner.className = 'sticky top-0 bg-background';
      const reviewHeader = document.createElement('div');
      reviewHeader.className = 'sticky top-0 bg-background';
      rects.set(reviewHeader, { top: 44, left: 900, width: 640, height: 36 });
      sidePanel.append(reconnectingBanner, reviewHeader);

      // Safe exclusions
      const dropIndicator = document.createElement('div');
      dropIndicator.setAttribute('data-testid', 'side-panel-link-drop-indicator');
      const modalBackdrop = document.createElement('div');
      modalBackdrop.className = 'bg-background/80';
      const codeGutter = document.createElement('div');
      codeGutter.setAttribute('data-testid', 'code-gutter');

      document.body.append(
        vp,
        mediaToolbar,
        crossBanner,
        zoomControls,
        sidePanel,
        dropIndicator,
        modalBackdrop,
        codeGutter
      );

      const ALL_SIX_ATTRS = [
        'data-apogee-code-header',
        'data-apogee-code-nested',
        'data-apogee-toggle-group',
        'data-apogee-toolbar-clear',
        'data-apogee-floating-well',
        'data-apogee-sticky-banner',
      ] as const;

      const assertAllStamped = () => {
        expect(codeHeader.getAttribute('data-apogee-code-header')).toBe('1');
        expect(nestedCode.getAttribute('data-apogee-code-nested')).toBe('1');
        expect(toggleGroup.getAttribute('data-apogee-toggle-group')).toBe('1');
        expect(mediaToolbar.getAttribute('data-apogee-toolbar-clear')).toBe('1');
        expect(crossBanner.getAttribute('data-apogee-toolbar-clear')).toBe('1');
        expect(zoomControls.getAttribute('data-apogee-floating-well')).toBe('1');
        expect(reconnectingBanner.getAttribute('data-apogee-sticky-banner')).toBe('1');
        // Reconnecting banner must NEVER be stamped as a review sticky header
        expect(reconnectingBanner.getAttribute('data-apogee-review-sticky-header')).toBeNull();
        // Safe exclusions must NEVER carry viewer chrome attributes
        for (const safeEl of [dropIndicator, modalBackdrop, codeGutter, reviewHeader]) {
          expect(safeEl.getAttribute('data-apogee-toolbar-clear')).toBeNull();
          expect(safeEl.getAttribute('data-apogee-floating-well')).toBeNull();
          expect(safeEl.getAttribute('data-apogee-sticky-banner')).toBeNull();
        }
      };

      const assertZeroResidue = () => {
        for (const attr of ALL_SIX_ATTRS) {
          expect(
            document.querySelectorAll(`[${attr}]`).length,
            `zero residue for [${attr}]`
          ).toBe(0);
        }
      };

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac1 = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac1.signal);
      await flushMicrotasks();
      raf.flushAll();

      assertAllStamped();

      // Switch Stage to 'none' -> ALL 6 attributes must be removed with zero residue
      h.setConfig(makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } }));
      await flushMicrotasks();
      raf.flushAll();
      assertZeroResidue();

      // Switch Stage back to 'aurora-ripple' -> ALL 6 attributes cleanly restored
      h.setConfig(makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } }));
      await flushMicrotasks();
      raf.flushAll();
      assertAllStamped();

      // Full teardown -> ALL 6 attributes removed
      ac1.abort();
      await flushMicrotasks();
      assertZeroResidue();

      // Re-mount -> ALL 6 attributes restored cleanly
      const ac2 = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac2.signal);
      await flushMicrotasks();
      raf.flushAll();
      assertAllStamped();
    });

    it('synchronously pre-stamps toggleGroups, toolbarClears, floatingWells, and stickyBanners on Frame-0 mutation before rAF flushes', async () => {
      mountStageEl(rects);

      const appRoot = document.createElement('div');
      appRoot.id = 'root';
      const shell = document.createElement('div');
      shell.className = 'agy-shell';
      appRoot.appendChild(shell);
      document.body.appendChild(appRoot);

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      await flushMicrotasks();
      raf.flushAll();

      // Dynamically insert viewer chrome & toggle-group AFTER initial mount
      const container = document.createElement('div');
      const mdRoot = document.createElement('div');
      mdRoot.setAttribute('data-markdown-root', '');
      const tg = document.createElement('div');
      tg.setAttribute('data-testid', 'code-block-preview-toggle');
      mdRoot.appendChild(tg);

      const toolbar = document.createElement('div');
      toolbar.setAttribute('data-testid', 'media-viewport-toolbar');
      const zoom = document.createElement('div');
      zoom.setAttribute('data-testid', 'media-zoom-controls');
      const banner = document.createElement('div');
      banner.setAttribute('data-testid', 'file-viewer-reconnecting-banner');
      banner.className = 'sticky top-0 bg-background';

      container.append(mdRoot, toolbar, zoom, banner);
      shell.appendChild(container);

      // Flush MutationObserver microtask ONLY (ZERO rAF flushes!)
      await flushMicrotasks();

      expect(tg.getAttribute('data-apogee-toggle-group')).toBe('1');
      expect(toolbar.getAttribute('data-apogee-toolbar-clear')).toBe('1');
      expect(zoom.getAttribute('data-apogee-floating-well')).toBe('1');
      expect(banner.getAttribute('data-apogee-sticky-banner')).toBe('1');
      expect(banner.getAttribute('data-apogee-review-sticky-header')).toBeNull();
    });
  });

  // ==========================================================================
  // 4. theme.css Static Boundary, Specificity & Token Contract Checks
  // ==========================================================================

  describe('4. theme.css boundary, specificity, non-nesting & PDF SDK token contracts', () => {
    const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '');

    it('contains zero raw data-testid= or .agy- selectors anywhere in theme.css', () => {
      const noComments = stripComments(themeCssRaw);
      expect(noComments).not.toMatch(/data-testid\s*=/);
      expect(noComments).not.toMatch(/\.agy-[a-z0-9_-]+/i);
    });

    it('gates all code-block, toggle-group, viewer-chrome, and --sdk-* rules strictly under :root[data-apogee-active=\'1\'][data-apogee-stage-active=\'1\']', () => {
      const noComments = stripComments(themeCssRaw);
      const ruleBlocks = Array.from(noComments.matchAll(/([^{}]+)\{([^{}]+)\}/g)).map((m) => ({
        selector: m[1].trim(),
        body: m[2].trim(),
      }));

      const targetAttrPattern =
        /data-apogee-(?:code-header|code-nested|toggle-group|toolbar-clear|floating-well|sticky-banner)|--sdk-/;

      const matchingRules = ruleBlocks.filter(
        (r) => targetAttrPattern.test(r.selector) || targetAttrPattern.test(r.body)
      );
      expect(matchingRules.length).toBeGreaterThanOrEqual(10);

      const splitTopLevelSelectors = (selectorList: string): string[] => {
        const parts: string[] = [];
        let depth = 0;
        let start = 0;
        for (let i = 0; i < selectorList.length; i += 1) {
          const ch = selectorList[i];
          if (ch === '(' || ch === '[') depth += 1;
          else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
          else if (ch === ',' && depth === 0) {
            parts.push(selectorList.slice(start, i).trim());
            start = i + 1;
          }
        }
        parts.push(selectorList.slice(start).trim());
        return parts.filter(Boolean);
      };

      for (const rule of matchingRules) {
        const selectors = splitTopLevelSelectors(rule.selector);
        for (const sel of selectors) {
          expect(
            sel.startsWith(":root[data-apogee-active='1'][data-apogee-stage-active='1']"),
            `selector must be gated under active+stage-active: ${sel}`
          ).toBe(true);
        }
      }
    });

    it('enforces zero nested backdrop-filter on toggle-group and code-nested with dark & light specificity beating host Onyx rules', () => {
      const noComments = stripComments(themeCssRaw);
      const ruleBlocks = Array.from(noComments.matchAll(/([^{}]+)\{([^{}]+)\}/g)).map((m) => ({
        selector: m[1].replace(/\s+/g, ' ').trim(),
        body: m[2].trim(),
      }));

      const toggleGroupBase = ruleBlocks.find(
        (r) =>
          r.selector ===
          ":root[data-apogee-active='1'][data-apogee-stage-active='1'] body [data-apogee-toggle-group='1']"
      );
      expect(toggleGroupBase, 'dark toggle-group base rule with body specificity').toBeDefined();
      expect(toggleGroupBase!.body).toMatch(/backdrop-filter:\s*none\s*!important/);

      const toggleGroupLight = ruleBlocks.find(
        (r) =>
          r.selector ===
          ":root[data-apogee-active='1'][data-apogee-stage-active='1'][data-apogee-scheme='light'] body [data-apogee-toggle-group='1']"
      );
      expect(toggleGroupLight, 'light toggle-group base rule with body specificity').toBeDefined();

      const codeNestedBase = ruleBlocks.find(
        (r) =>
          r.selector ===
          ":root[data-apogee-active='1'][data-apogee-stage-active='1'] [data-apogee-code-nested='1']"
      );
      expect(codeNestedBase).toBeDefined();
      expect(codeNestedBase!.body).toMatch(/backdrop-filter:\s*none\s*!important/);

      // Inner pre / pre code background clearing must NOT target standalone inline `code` or override syntax `color`
      const preClearRule = ruleBlocks.find(
        (r) =>
          r.selector.includes("data-apogee-glass-role='code-block'") &&
          r.selector.includes(':is(pre, pre code)')
      );
      expect(preClearRule, 'code-block pre/pre code background clear rule').toBeDefined();
      expect(preClearRule!.body).toMatch(/background-color:\s*transparent\s*!important/);
      expect(preClearRule!.body).not.toMatch(/(?:^|;)\s*color\s*:/);
      // Ensure no standalone `:not(pre) code` or bare `code` selector clobbers inline code chips
      expect(
        ruleBlocks.some(
          (r) =>
            r.selector.includes("data-apogee-glass-role='code-block'") &&
            /(?:^|[\s,])code(?:\s|$|,)/.test(r.selector) &&
            !r.selector.includes('pre code')
        )
      ).toBe(false);
    });

    it('gates PDF Viewer SDK --sdk-* overrides for dark & light schemes, clears viewport/scrollbar, translucifies toolbar/sidebar, and NEVER overrides --sdk-background-primary', () => {
      const noComments = stripComments(themeCssRaw);
      const ruleBlocks = Array.from(noComments.matchAll(/([^{}]+)\{([^{}]+)\}/g)).map((m) => ({
        selector: m[1].replace(/\s+/g, ' ').trim(),
        body: m[2].trim(),
      }));

      // Must NEVER override --sdk-background-primary
      expect(noComments).not.toContain('--sdk-background-primary');

      const darkSdk = ruleBlocks.find(
        (r) =>
          r.selector === ":root[data-apogee-active='1'][data-apogee-stage-active='1']" &&
          r.body.includes('--sdk-background-viewport')
      );
      expect(darkSdk, 'dark --sdk-* rule').toBeDefined();
      expect(darkSdk!.body).toMatch(/--sdk-background-viewport:\s*transparent\s*!important/);
      expect(darkSdk!.body).toMatch(/--sdk-scrollbar-bg:\s*transparent\s*!important/);
      expect(darkSdk!.body).toMatch(/--sdk-toolbar-bg:\s*color-mix\(/);
      expect(darkSdk!.body).toMatch(/--sdk-sidebar-bg:\s*color-mix\(/);

      const lightSdk = ruleBlocks.find(
        (r) =>
          r.selector ===
            ":root[data-apogee-active='1'][data-apogee-stage-active='1'][data-apogee-scheme='light']" &&
          r.body.includes('--sdk-toolbar-bg')
      );
      expect(lightSdk, 'light --sdk-* rule').toBeDefined();
      expect(lightSdk!.body).toMatch(/--sdk-toolbar-bg:\s*color-mix\(/);
      expect(lightSdk!.body).toMatch(/--sdk-sidebar-bg:\s*color-mix\(/);
    });
  });

  // ==========================================================================
  // 5. Shared Engine Refcount Hygiene Sanity Check
  // ==========================================================================

  describe('5. Tier-2 sibling point-light notification via shared SoftGlassEngine during theme-optics lifecycle', () => {
    it('notifies Tier-2 sibling point-light positions when a Tier-2 surface resizes vertically alongside another Tier-2 surface', async () => {
      glMock.setWebGL2Available(false);
      mountStageEl(rects);

      const vp = document.createElement('div');
      vp.setAttribute('data-testid', 'autoscroll-viewport');
      rects.set(vp, { top: 40, left: 260, width: 980, height: 820 });

      const bubble1 = document.createElement('div');
      bubble1.setAttribute('data-testid', 'user-message-bubble');
      bubble1.className = 'agy-user-bubble';
      bubble1.textContent = 'First bubble';
      let b1Box: BoxSpec = { top: 80, left: 320, width: 500, height: 70 };
      rects.set(bubble1, () => b1Box);

      const bubble2 = document.createElement('div');
      bubble2.setAttribute('data-testid', 'user-message-bubble');
      bubble2.className = 'agy-user-bubble';
      bubble2.textContent = 'Second bubble';
      let b2Box: BoxSpec = { top: 180, left: 320, width: 500, height: 70 };
      rects.set(bubble2, () => b2Box);

      vp.append(bubble1, bubble2);
      document.body.appendChild(vp);

      const shared = getSharedSoftGlassEngine(document);
      const notifySpy = vi.spyOn(
        (
          shared.svg as unknown as {
            pointLight: { notifyPositionChanged: (el?: HTMLElement) => void };
          }
        ).pointLight,
        'notifyPositionChanged'
      );

      try {
        const h = trackHarness({ config: makeDefaultConfig() });
        const ac = trackAc();
        themeOpticsPlugin.mount(h.ctx, ac.signal);
        await flushMicrotasks();
        raf.flushAll();

        expect(bubble1.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        expect(bubble2.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');

        const plate1 = bubble1.querySelector<HTMLElement>(':scope > [data-apogee-owned="1"]');
        expect(plate1, 'Tier-2 leaf-plate child of bubble1').not.toBeNull();
        expect(ro.isObserved(plate1!)).toBe(true);

        notifySpy.mockClear();
        b1Box = { top: 80, left: 320, width: 500, height: 150 };
        b2Box = { top: 260, left: 320, width: 500, height: 70 };
        rects.set(plate1!, () => b1Box);
        ro.trigger(plate1!, { borderBoxWidth: 500, borderBoxHeight: 150 });
        raf.flushAll();

        expect(notifySpy).toHaveBeenCalledWith();
      } finally {
        notifySpy.mockRestore();
        releaseSharedSoftGlassEngine(document);
      }
    });
  });
});
