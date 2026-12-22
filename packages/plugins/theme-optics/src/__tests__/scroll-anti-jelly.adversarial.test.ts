import fs from 'node:fs';
import path from 'node:path';
import { transform as lightningTransform } from 'lightningcss';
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
  clearSoftGlassModuleCaches,
  getSharedSoftGlassEngine,
  getSharedSoftGlassRefCount,
  releaseSharedSoftGlassEngine,
} from '@apogee/soft-glass';
import themeOpticsPlugin from '../index';

const REAL_THEME_CSS = fs.readFileSync(path.resolve(import.meta.dirname, '../theme.css'), 'utf8');
const STAGE_ID = 'apogee-bg-stage';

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
  clearCount(): void;
  readonly getCallCount: () => number;
  restore(): void;
}

function installRectRegistry(): RectRegistry {
  const origGbcr = Element.prototype.getBoundingClientRect;
  const origOffsetW = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
  const origOffsetH = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');

  const byElement = new WeakMap<Element, () => BoxSpec>();
  let callCount = 0;

  Element.prototype.getBoundingClientRect = function (this: Element): DOMRect {
    callCount += 1;
    const direct = byElement.get(this);
    if (direct) {
      const r = direct();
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
      const direct = byElement.get(this);
      if (direct) return Math.round(direct().width);
      return origOffsetW?.get ? origOffsetW.get.call(this) : 0;
    },
  });

  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement): number {
      const direct = byElement.get(this);
      if (direct) return Math.round(direct().height);
      return origOffsetH?.get ? origOffsetH.get.call(this) : 0;
    },
  });

  return {
    set(el, box) {
      byElement.set(el, typeof box === 'function' ? box : () => box);
    },
    clearCount() {
      callCount = 0;
    },
    getCallCount: () => callCount,
    restore() {
      Element.prototype.getBoundingClientRect = origGbcr;
      if (origOffsetW) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', origOffsetW);
      if (origOffsetH) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', origOffsetH);
    },
  };
}

interface RafController {
  readonly pendingCount: () => number;
  flushNext(nowMs?: number): number;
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

  const flushNext = (nowMs?: number): number => {
    if (callbacks.size === 0) return 0;
    now = nowMs ?? now + 16;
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
    flushAll: (maxSteps = 20, stepMs = 16) => {
      let total = 0;
      for (let i = 0; i < maxSteps && callbacks.size > 0; i += 1) {
        total += flushNext(now + stepMs);
      }
      return total;
    },
    restore: () => {
      callbacks.clear();
      window.requestAnimationFrame = origWinRaf;
      window.cancelAnimationFrame = origWinCaf;
      globalThis.requestAnimationFrame = origGlobalRaf;
      globalThis.cancelAnimationFrame = origGlobalCaf;
    },
  };
}

interface GpuGlassDrawRecord {
  quadRect: [number, number, number, number];
  drawOffset: [number, number];
  clipRect: [number, number, number, number];
  edgeFade: [number, number];
}

interface FullGpuMock {
  readonly gpuGlassDraws: GpuGlassDrawRecord[];
  readonly gpuTotalDraws: () => number;
  readonly gpuTotalClears: () => number;
  readonly totalBlitDrawImages: () => number;
  readonly getBlitDrawImageCount: (canvas: HTMLCanvasElement) => number;
  readonly getImageDataCalls: () => number;
  resetCounters(): void;
  setGpuContextLost(lost: boolean): void;
  restore(): void;
}

function installFullGpuMock(options?: { disableWebGL2?: boolean }): FullGpuMock {
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  const origToDataURL = HTMLCanvasElement.prototype.toDataURL;

  const glByCanvas = new WeakMap<HTMLCanvasElement, WebGL2RenderingContext>();
  const ctx2dByCanvas = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();
  const drawImageByCanvas = new WeakMap<HTMLCanvasElement, number>();
  const gpuGlassDraws: GpuGlassDrawRecord[] = [];
  let gpuTotalDraws = 0;
  let gpuTotalClears = 0;
  let totalBlitDrawImages = 0;
  let getImageDataCalls = 0;
  let dataUrlSeq = 0;
  let gpuContextLost = false;
  let nextSeq = 1;

  const makeGrad = () => ({ addColorStop: vi.fn() });

  HTMLCanvasElement.prototype.toDataURL = vi.fn(() => {
    dataUrlSeq += 1;
    return `data:image/png;base64,${btoa(`anti-jelly-png-${dataUrlSeq}`)}`;
  }) as unknown as typeof HTMLCanvasElement.prototype.toDataURL;

  HTMLCanvasElement.prototype.getContext = vi.fn(function (
    this: HTMLCanvasElement,
    type: string
  ) {
    if (type === 'webgl2') {
      if (options?.disableWebGL2) return null;
      const existing = glByCanvas.get(this);
      if (existing) return existing;

      const canvasRef = this;
      const uniformLocNames = new Map<object, string>();
      const uniformValues = new Map<string, unknown>();
      const programKind = new WeakMap<object, string>();
      let boundFbo: object | null = null;
      let currentProgram: object | null = null;
      const loseContextExt = { loseContext: vi.fn() };
      const isGpuCanvas = () => canvasRef.id === GPU_GLASS_CANVAS_ID;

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

        isContextLost: vi.fn(() => (isGpuCanvas() ? gpuContextLost : false)),
        getExtension: vi.fn((name: string) => (name === 'WEBGL_lose_context' ? loseContextExt : null)),
        getParameter: vi.fn((p: number) => (p === 0x0d33 ? 4096 : 16)),

        createShader: vi.fn(() => ({ id: nextSeq++, src: '' })),
        shaderSource: vi.fn((s: { src: string }, src: string) => {
          s.src = src;
        }),
        compileShader: vi.fn(),
        getShaderParameter: vi.fn(() => true),
        getShaderInfoLog: vi.fn(() => ''),
        deleteShader: vi.fn(),

        createProgram: vi.fn(() => ({ id: nextSeq++, shaders: [] as Array<{ src: string }> })),
        attachShader: vi.fn((p: { shaders: Array<{ src: string }> }, s: { src: string }) => {
          p.shaders.push(s);
        }),
        bindAttribLocation: vi.fn(),
        linkProgram: vi.fn((p: { shaders: Array<{ src: string }> }) => {
          const joined = p.shaders.map((s) => s.src).join('\n');
          if (joined.includes('uZoneBColor')) programKind.set(p, 'stage-normalize');
          else if (joined.includes('uBrowserHoleCount')) programKind.set(p, 'glass');
          else programKind.set(p, 'other');
        }),
        getProgramParameter: vi.fn(() => true),
        getProgramInfoLog: vi.fn(() => ''),
        deleteProgram: vi.fn(),
        useProgram: vi.fn((p: object | null) => {
          currentProgram = p;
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

        getUniformLocation: vi.fn((_p: object, name: string) => {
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
        uniform4fv: vi.fn((loc: object | null, arr: Float32Array | number[]) => {
          const name = loc ? uniformLocNames.get(loc) : undefined;
          if (name) uniformValues.set(name, Array.from(arr));
        }),
        uniform1fv: vi.fn((loc: object | null, arr: Float32Array | number[]) => {
          const name = loc ? uniformLocNames.get(loc) : undefined;
          if (name) uniformValues.set(name, Array.from(arr));
        }),

        viewport: vi.fn(),
        enable: vi.fn(),
        disable: vi.fn(),
        scissor: vi.fn(),
        blendFunc: vi.fn(),
        blendFuncSeparate: vi.fn(),
        clearColor: vi.fn(),
        clear: vi.fn(() => {
          if (isGpuCanvas()) {
            gpuTotalClears += 1;
          }
        }),
        drawArrays: vi.fn(() => {
          if (!isGpuCanvas()) return;
          gpuTotalDraws += 1;
          if (boundFbo === null && currentProgram && programKind.get(currentProgram) === 'glass') {
            gpuGlassDraws.push({
              quadRect: (uniformValues.get('uQuadRect') as [number, number, number, number]) ?? [
                0, 0, 0, 0,
              ],
              drawOffset: (uniformValues.get('uDrawOffset') as [number, number]) ?? [0, 0],
              clipRect: (uniformValues.get('uClipRect') as [number, number, number, number]) ?? [
                0, 0, 0, 0,
              ],
              edgeFade: (uniformValues.get('uEdgeFade') as [number, number]) ?? [0, 0],
            });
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
      const canvasRef = this;
      const ctx2d = {
        canvas: canvasRef,
        globalAlpha: 1,
        globalCompositeOperation: 'source-over',
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        save: vi.fn(),
        restore: vi.fn(),
        setTransform: vi.fn(),
        translate: vi.fn(),
        scale: vi.fn(),
        beginPath: vi.fn(),
        closePath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        arc: vi.fn(),
        rect: vi.fn(),
        clip: vi.fn(),
        fill: vi.fn(),
        stroke: vi.fn(),
        clearRect: vi.fn(),
        fillRect: vi.fn(),
        fillText: vi.fn(),
        drawImage: vi.fn(() => {
          if (canvasRef.getAttribute('data-apogee-gpu-glass-plate') === '1') {
            totalBlitDrawImages += 1;
          }
          drawImageByCanvas.set(canvasRef, (drawImageByCanvas.get(canvasRef) ?? 0) + 1);
        }),
        createLinearGradient: vi.fn(makeGrad),
        createRadialGradient: vi.fn(makeGrad),
        createImageData: vi.fn((w: number, h: number) => ({
          width: w,
          height: h,
          data: new Uint8ClampedArray(Math.max(0, w * h * 4)),
        })),
        putImageData: vi.fn(),
        getImageData: vi.fn(() => {
          getImageDataCalls += 1;
          throw new Error('getImageData is strictly forbidden on renderer main thread');
        }),
      } as unknown as CanvasRenderingContext2D;
      ctx2dByCanvas.set(canvasRef, ctx2d);
      return ctx2d;
    }
    return null;
  }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

  return {
    gpuGlassDraws,
    gpuTotalDraws: () => gpuTotalDraws,
    gpuTotalClears: () => gpuTotalClears,
    totalBlitDrawImages: () => totalBlitDrawImages,
    getBlitDrawImageCount: (canvas) => drawImageByCanvas.get(canvas) ?? 0,
    getImageDataCalls: () => getImageDataCalls,
    resetCounters() {
      gpuGlassDraws.length = 0;
      gpuTotalDraws = 0;
      gpuTotalClears = 0;
      totalBlitDrawImages = 0;
    },
    setGpuContextLost(lost: boolean) {
      gpuContextLost = lost;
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
    patchConfig: vi.fn(),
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
    },
    dispose() {
      stateListeners.clear();
      domHub.dispose();
      perf.dispose();
      fontLoader.dispose();
    },
  };
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

interface CssRuleBlock {
  readonly index: number;
  readonly selector: string;
  readonly selectors: string[];
  readonly body: string;
}

function splitSelectorList(raw: string): string[] {
  const parts: string[] = [];
  let cur = '';
  let bracketDepth = 0;
  let parenDepth = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === '[') bracketDepth += 1;
    else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);
    else if (ch === '(') parenDepth += 1;
    else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);
    if (ch === ',' && bracketDepth === 0 && parenDepth === 0) {
      const trimmed = cur.trim();
      if (trimmed) parts.push(trimmed);
      cur = '';
    } else {
      cur += ch;
    }
  }
  const tail = cur.trim();
  if (tail) parts.push(tail);
  return parts;
}

function extractCssRuleBlocks(css: string): CssRuleBlock[] {
  const out: CssRuleBlock[] = [];
  let seq = 0;
  const walk = (src: string) => {
    let i = 0;
    const len = src.length;
    while (i < len) {
      const open = src.indexOf('{', i);
      if (open === -1) break;
      const selector = src.slice(i, open).trim();
      let depth = 1;
      let j = open + 1;
      while (j < len && depth > 0) {
        if (src[j] === '{') depth += 1;
        else if (src[j] === '}') depth -= 1;
        j += 1;
      }
      const body = src.slice(open + 1, j - 1).trim();
      if (selector.startsWith('@')) {
        walk(body);
      } else {
        out.push({
          index: seq++,
          selector,
          selectors: splitSelectorList(selector),
          body,
        });
      }
      i = j;
    }
  };
  walk(stripCssComments(css));
  return out;
}

function minifyThemeCss(rawCss: string): string {
  const res = lightningTransform({
    filename: 'theme.css',
    code: Buffer.from(rawCss, 'utf8'),
    minify: true,
  });
  return Buffer.from(res.code).toString('utf8');
}

async function flushMicrotasks(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

function mountStageEl(): HTMLElement {
  const stage = document.createElement('div');
  stage.id = STAGE_ID;
  stage.setAttribute('data-apogee-owned', '1');
  stage.setAttribute('data-apogee-stage-kind', 'aurora-ripple');
  stage.setAttribute('data-apogee-stage-opacity', '1');
  const stageCanvas = document.createElement('canvas');
  stageCanvas.width = 1600;
  stageCanvas.height = 900;
  stage.appendChild(stageCanvas);
  document.body.prepend(stage);
  return stage;
}

function mountWorkbenchDom(rects: RectRegistry, vpBox: BoxSpec = { top: 46, left: 316, width: 1284, height: 800 }) {
  const shell = document.createElement('div');
  shell.className = 'agy-shell';

  const insetShell = document.createElement('div');
  insetShell.className = 'agy-inset-shell';
  insetShell.style.setProperty('--card-radius', '12px');

  const sidebarNav = document.createElement('div');
  sidebarNav.setAttribute('role', 'navigation');
  sidebarNav.className = 'bg-sidebar';
  rects.set(sidebarNav, { top: 0, left: 0, width: 315, height: 900 });

  const sheet = document.createElement('div');
  sheet.className = 'agy-sheet';
  rects.set(sheet, { top: 0, left: 316, width: 1284, height: 900 });

  const header = document.createElement('div');
  header.setAttribute('data-main-content-header', 'true');
  rects.set(header, { top: 0, left: 316, width: 1284, height: 46 });

  const mainBody = document.createElement('div');
  mainBody.setAttribute('data-main-content-body', 'true');
  rects.set(mainBody, { top: 46, left: 316, width: 1284, height: 854 });

  const convView = document.createElement('div');
  convView.setAttribute('data-testid', 'conversation-view');
  rects.set(convView, vpBox);

  const autoScroll = document.createElement('div');
  autoScroll.setAttribute('data-testid', 'autoscroll-viewport');
  rects.set(autoScroll, vpBox);
  convView.appendChild(autoScroll);

  mainBody.appendChild(convView);
  sheet.append(header, mainBody);
  insetShell.append(sidebarNav, sheet);
  shell.appendChild(insetShell);
  document.body.appendChild(shell);

  return { shell, insetShell, sidebarNav, sheet, header, mainBody, convView, autoScroll, vpBox };
}

function findAllApogeeAttributesInDom(): Array<{ tag: string; attr: string; value: string }> {
  const found: Array<{ tag: string; attr: string; value: string }> = [];
  const all: Element[] = [document.documentElement, ...Array.from(document.querySelectorAll('*'))];
  for (const el of all) {
    for (const attr of Array.from(el.attributes)) {
      if (attr.name.startsWith('data-apogee-')) {
        found.push({ tag: el.tagName.toLowerCase(), attr: attr.name, value: attr.value });
      }
    }
  }
  return found;
}

describe('theme-optics Conversation Scroll Anti-Jelly & Tier-1 Isolation Contract (adversarial black-box)', () => {
  let rects: RectRegistry | null = null;
  let raf: RafController | null = null;
  let gpuMock: FullGpuMock | null = null;
  let ac: AbortController | null = null;
  let harness: ReturnType<typeof createHarness> | null = null;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    for (const attr of Array.from(document.documentElement.attributes)) {
      document.documentElement.removeAttribute(attr.name);
    }
    clearSoftGlassModuleCaches();
    setViewportSize(1600, 900, 1);
  });

  afterEach(() => {
    ac?.abort();
    ac = null;
    harness?.dispose();
    harness = null;
    while (getSharedSoftGlassRefCount(document) > 0) {
      releaseSharedSoftGlassEngine(document);
    }
    raf?.restore();
    raf = null;
    rects?.restore();
    rects = null;
    gpuMock?.restore();
    gpuMock = null;
    clearSoftGlassModuleCaches();
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
    for (const attr of Array.from(document.documentElement.attributes)) {
      document.documentElement.removeAttribute(attr.name);
    }
  });

  // ============================================================================
  // 3a. MARKDOWN <li> FADE-IN FILL-MODE RELEASE (CSS + LIVE DOM)
  // ============================================================================
  describe('3a. Markdown <li> fade-in fill-mode release & data-apogee-conv-vp lifecycle', () => {
    it.each([
      ['raw theme.css', REAL_THEME_CSS],
      ['LightningCSS-minified theme.css', minifyThemeCss(REAL_THEME_CSS)],
    ])(
      'scopes animation-fill-mode: backwards !important strictly to active-stage [data-apogee-conv-vp="1"] li[style*="fade-in"] with 0 raw host selectors (%s)',
      (_label, cssSource) => {
        const stripped = stripCssComments(cssSource);
        // Zero raw host selectors leaked into theme.css
        expect(stripped).not.toMatch(/data-testid\s*=/);
        expect(stripped).not.toMatch(/(?:^|[^\w-])\.agy-/);

        const blocks = extractCssRuleBlocks(cssSource);
        const fillModeRule = blocks.find(
          (b) =>
            /animation-fill-mode\s*:\s*backwards\s*!important/i.test(b.body) &&
            b.selectors.some((s) => s.includes('data-apogee-conv-vp') && s.includes('fade-in'))
        );
        expect(fillModeRule).toBeDefined();

        // Validate live selector matching on crafted DOM fixtures
        const outsideList = document.createElement('ul');
        const outsideLi = document.createElement('li');
        outsideLi.setAttribute('style', 'animation: fade-in 200ms ease both;');
        outsideList.appendChild(outsideLi);

        const convVp = document.createElement('div');
        convVp.setAttribute('data-apogee-conv-vp', '1');
        const ul = document.createElement('ul');

        const matchingLi = document.createElement('li');
        matchingLi.setAttribute('style', 'animation: fade-in 180ms ease-out both;');

        const slideOutLi = document.createElement('li');
        slideOutLi.setAttribute('style', 'animation: slide-out 180ms ease both;');

        const fadeOutLi = document.createElement('li');
        fadeOutLi.setAttribute('style', 'animation: fade-out 180ms ease both;');

        const plainLi = document.createElement('li');

        ul.append(matchingLi, slideOutLi, fadeOutLi, plainLi);
        convVp.appendChild(ul);
        document.body.append(outsideList, convVp);

        const matchesRule = (el: Element): boolean =>
          fillModeRule!.selectors.some((sel) =>
            Array.from(document.querySelectorAll(sel)).includes(el)
          );

        // Before root flags are active: MUST NOT match
        expect(matchesRule(matchingLi)).toBe(false);

        // Active without stage-active (wallpaper: none): MUST NOT match
        document.documentElement.setAttribute('data-apogee-active', '1');
        expect(matchesRule(matchingLi)).toBe(false);

        // Both active & stage-active: ONLY matchingLi inside conv-vp matches!
        document.documentElement.setAttribute('data-apogee-stage-active', '1');
        expect(matchesRule(matchingLi)).toBe(true);
        expect(matchesRule(outsideLi)).toBe(false);
        expect(matchesRule(slideOutLi)).toBe(false);
        expect(matchesRule(fadeOutLi)).toBe(false);
        expect(matchesRule(plainLi)).toBe(false);
      }
    );

    it('stamps data-apogee-conv-vp="1" on initial sync AND immediate microtask fast-target pre-stamp (before rAF), excludes owned/browser-hole/streaming targets, and removes cleanly on wallpaper:none and abort()', async () => {
      rects = installRectRegistry();
      raf = installManualRaf();
      gpuMock = installFullGpuMock();

      const stage = mountStageEl();
      const dom = mountWorkbenchDom(rects);
      attachScrollMetrics(dom.autoScroll, { scrollTop: 0, scrollHeight: 800, clientHeight: 800 });

      harness = createHarness();
      ac = new AbortController();
      await themeOpticsPlugin.mount(harness.ctx, ac.signal);
      raf.flushAll();

      // Primary sync stamps existing autoscroll-viewport
      expect(dom.autoScroll.getAttribute('data-apogee-conv-vp')).toBe('1');

      // Dynamically mount a brand-new conversation pane + negative controls; flush ONLY microtasks (NO rAF!)
      const newConv = document.createElement('div');
      newConv.setAttribute('data-testid', 'conversation-view');
      const newVp = document.createElement('div');
      newVp.setAttribute('data-testid', 'autoscroll-viewport');
      rects.set(newVp, { top: 46, left: 960, width: 640, height: 800 });
      newConv.appendChild(newVp);

      // Negative control 1: owned trap
      const ownedTrap = document.createElement('div');
      ownedTrap.setAttribute('data-apogee-owned', '1');
      const ownedVp = document.createElement('div');
      ownedVp.setAttribute('data-testid', 'autoscroll-viewport');
      ownedTrap.appendChild(ownedVp);

      // Negative control 2: active browser-hole
      const holeTrap = document.createElement('div');
      holeTrap.setAttribute('data-browser-hole', 'true');
      const holeVp = document.createElement('div');
      holeVp.setAttribute('data-testid', 'autoscroll-viewport');
      holeTrap.appendChild(holeVp);

      // Negative control 3: streaming markdown target
      const mdContainer = document.createElement('div');
      mdContainer.className = 'rendered-markdown';
      dom.autoScroll.appendChild(mdContainer);
      await flushMicrotasks();

      const streamedSpoofVp = document.createElement('div');
      streamedSpoofVp.setAttribute('data-testid', 'autoscroll-viewport');

      dom.mainBody.append(newConv, ownedTrap, holeTrap);
      mdContainer.appendChild(streamedSpoofVp);

      // Flush microtasks ONLY — NO rAF!
      await flushMicrotasks();

      expect(newVp.getAttribute('data-apogee-conv-vp')).toBe('1');
      expect(ownedVp.getAttribute('data-apogee-conv-vp')).toBeNull();
      expect(holeVp.getAttribute('data-apogee-conv-vp')).toBeNull();
      expect(streamedSpoofVp.getAttribute('data-apogee-conv-vp')).toBeNull();

      // Switch wallpaper.source -> { kind: 'none' } MUST remove data-apogee-conv-vp cleanly
      const noneCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } });
      harness.setConfig(noneCfg);
      themeOpticsPlugin.onConfig?.(noneCfg);
      raf.flushAll();

      expect(dom.autoScroll.getAttribute('data-apogee-conv-vp')).toBeNull();
      expect(newVp.getAttribute('data-apogee-conv-vp')).toBeNull();
      expect(document.querySelectorAll('[data-apogee-conv-vp]').length).toBe(0);

      // Switch back to aurora-ripple -> restores cleanly
      const activeCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } });
      harness.setConfig(activeCfg);
      themeOpticsPlugin.onConfig?.(activeCfg);
      raf.flushAll();
      expect(dom.autoScroll.getAttribute('data-apogee-conv-vp')).toBe('1');
      expect(newVp.getAttribute('data-apogee-conv-vp')).toBe('1');

      // abort() teardown leaves zero data-apogee-* residue anywhere (remove synthetic stage & ownedTrap fixtures first)
      stage.remove();
      ownedTrap.remove();
      ac.abort();
      ac = null;
      expect(findAllApogeeAttributesInDom()).toEqual([]);
      expect(document.querySelectorAll('[data-apogee-owned="1"]').length).toBe(0);
    });
  });

  // ============================================================================
  // 3b. TIER-1 GPU isolation: isolate RESTORATION VS TIER-2 FALLBACK
  // ============================================================================
  describe('3b. Tier-1 GPU isolation: isolate restoration vs Tier-2 isolation: auto fallback', () => {
    it.each([
      ['raw theme.css', REAL_THEME_CSS],
      ['LightningCSS-minified theme.css', minifyThemeCss(REAL_THEME_CSS)],
    ])(
      'places Tier-1 [data-apogee-conv-gpu-isolated] & [data-apogee-conv-fade-vp] isolation: isolate !important rules strictly AFTER [data-apogee-backdrop-unlock], preserving linear-gradient mask-image on top/bottom/both (%s)',
      (_label, cssSource) => {
        const blocks = extractCssRuleBlocks(cssSource);

        // Locate backdrop-unlock rule establishing isolation: auto !important & mask-image: none !important
        const unlockBlocks = blocks.filter(
          (b) =>
            b.selectors.some((s) => s.includes('data-apogee-backdrop-unlock')) &&
            /isolation\s*:\s*auto\s*!important/i.test(b.body) &&
            /mask-image\s*:\s*none\s*!important/i.test(b.body)
        );
        expect(unlockBlocks.length).toBeGreaterThan(0);
        const lastUnlockIdx = Math.max(...unlockBlocks.map((b) => b.index));

        // Build live test elements to verify exact CSS selector matching for each Tier-1 state
        document.documentElement.setAttribute('data-apogee-active', '1');
        document.documentElement.setAttribute('data-apogee-stage-active', '1');
        document.documentElement.setAttribute('data-apogee-gpu-glass-active', '1');

        const makeVp = (attrs: Record<string, string>) => {
          const el = document.createElement('div');
          el.setAttribute('data-apogee-backdrop-unlock', '1');
          for (const [k, v] of Object.entries(attrs)) {
            el.setAttribute(k, v);
          }
          document.body.appendChild(el);
          return el;
        };

        const isolatedOnlyVp = makeVp({ 'data-apogee-conv-gpu-isolated': '1' });
        const topVp = makeVp({ 'data-apogee-conv-fade-vp': 'top' });
        const bottomVp = makeVp({ 'data-apogee-conv-fade-vp': 'bottom' });
        const bothVp = makeVp({ 'data-apogee-conv-fade-vp': 'both' });

        const findMatchingBlocksAfterUnlock = (el: Element) =>
          blocks.filter(
            (b) =>
              b.index > lastUnlockIdx &&
              b.selectors.some((sel) => Array.from(document.querySelectorAll(sel)).includes(el))
          );

        const hasImportantLinearGradientMask = (body: string): boolean =>
          body
            .split(';')
            .map((decl) => decl.trim())
            .some((decl) =>
              /^(?:-webkit-)?mask-image\s*:\s*linear-gradient\([\s\S]+\)\s*!important$/i.test(decl)
            );

        // 1. Isolated-only viewport (non-scrollable / no fade attr yet): MUST match isolation: isolate !important after backdrop-unlock
        const isoMatches = findMatchingBlocksAfterUnlock(isolatedOnlyVp);
        expect(
          isoMatches.some((b) => /isolation\s*:\s*isolate\s*!important/i.test(b.body))
        ).toBe(true);

        // 2. Fade viewports ('top', 'bottom', 'both'): MUST match BOTH isolation: isolate !important AND mask-image: linear-gradient(...) !important after backdrop-unlock
        for (const [name, el] of [
          ['top', topVp],
          ['bottom', bottomVp],
          ['both', bothVp],
        ] as const) {
          const matched = findMatchingBlocksAfterUnlock(el);
          expect(
            matched.some((b) => /isolation\s*:\s*isolate\s*!important/i.test(b.body)),
            `${name} fade viewport must restore isolation: isolate !important after backdrop-unlock`
          ).toBe(true);
          expect(
            matched.some((b) => hasImportantLinearGradientMask(b.body)),
            `${name} fade viewport must preserve linear-gradient mask-image !important after backdrop-unlock`
          ).toBe(true);
        }

        // 3. When data-apogee-gpu-glass-active is absent (Tier-2 fallback), NONE of the Tier-1 isolation rules match!
        document.documentElement.removeAttribute('data-apogee-gpu-glass-active');
        for (const el of [isolatedOnlyVp, topVp, bottomVp, bothVp]) {
          const matched = findMatchingBlocksAfterUnlock(el);
          expect(
            matched.some((b) => /isolation\s*:\s*isolate\s*!important/i.test(b.body))
          ).toBe(false);
        }
      }
    );

    it('stamps data-apogee-conv-gpu-isolated="1" even on non-scrollable scrollTop===0 viewports with 0 attribute mutations during steady mid-scroll', async () => {
      rects = installRectRegistry();
      raf = installManualRaf();
      gpuMock = installFullGpuMock();

      mountStageEl();
      const dom = mountWorkbenchDom(rects);
      const scrollState = attachScrollMetrics(dom.autoScroll, {
        scrollTop: 0,
        scrollHeight: 800,
        clientHeight: 800,
      });

      harness = createHarness();
      ac = new AbortController();
      await themeOpticsPlugin.mount(harness.ctx, ac.signal);
      raf.flushAll();

      expect(document.documentElement.getAttribute('data-apogee-gpu-glass-active')).toBe('1');
      // Even when non-scrollable and no fade attribute is present yet, conv-gpu-isolated MUST be stamped!
      expect(dom.autoScroll.getAttribute('data-apogee-conv-fade-vp')).toBeNull();
      expect(dom.autoScroll.getAttribute('data-apogee-conv-gpu-isolated')).toBe('1');

      // Transition to scrollable viewport at mid-scroll ('both' fade)
      scrollState.scrollHeight = 3200;
      scrollState.scrollTop = 500;
      dom.autoScroll.dispatchEvent(new Event('scroll'));
      raf.flushAll();

      expect(dom.autoScroll.getAttribute('data-apogee-conv-gpu-isolated')).toBe('1');
      expect(dom.autoScroll.getAttribute('data-apogee-conv-fade-vp')).toBe('both');

      // Steady mid-scroll events: strictly 0 setAttribute / removeAttribute mutations on autoScroll
      const setAttrSpy = vi.spyOn(dom.autoScroll, 'setAttribute');
      const remAttrSpy = vi.spyOn(dom.autoScroll, 'removeAttribute');

      for (const nextTop of [540, 620, 750, 900, 1100]) {
        scrollState.scrollTop = nextTop;
        dom.autoScroll.dispatchEvent(new Event('scroll'));
      }
      raf.flushAll();

      expect(setAttrSpy).toHaveBeenCalledTimes(0);
      expect(remAttrSpy).toHaveBeenCalledTimes(0);
      setAttrSpy.mockRestore();
      remAttrSpy.mockRestore();

      // Scroll to exact bottom ('top' fade) and then shrink back to non-scrollable (fade removed, conv-gpu-isolated RETAINED)
      scrollState.scrollTop = 2400;
      dom.autoScroll.dispatchEvent(new Event('scroll'));
      raf.flushAll();
      expect(dom.autoScroll.getAttribute('data-apogee-conv-fade-vp')).toBe('top');
      expect(dom.autoScroll.getAttribute('data-apogee-conv-gpu-isolated')).toBe('1');

      scrollState.scrollTop = 0;
      scrollState.scrollHeight = 800;
      dom.autoScroll.dispatchEvent(new Event('scroll'));
      raf.flushAll();
      expect(dom.autoScroll.getAttribute('data-apogee-conv-fade-vp')).toBeNull();
      expect(dom.autoScroll.getAttribute('data-apogee-conv-gpu-isolated')).toBe('1');
    });

    it('removes data-apogee-conv-gpu-isolated and data-apogee-conv-fade-vp when WebGL2 is unavailable OR on webglcontextlost', async () => {
      // Part 1: WebGL2 completely unavailable
      rects = installRectRegistry();
      raf = installManualRaf();
      gpuMock = installFullGpuMock({ disableWebGL2: true });

      mountStageEl();
      const domNoGl = mountWorkbenchDom(rects);
      attachScrollMetrics(domNoGl.autoScroll, {
        scrollTop: 400,
        scrollHeight: 3000,
        clientHeight: 800,
      });

      harness = createHarness();
      ac = new AbortController();
      await themeOpticsPlugin.mount(harness.ctx, ac.signal);
      raf.flushAll();

      expect(document.documentElement.getAttribute('data-apogee-gpu-glass-active')).toBeNull();
      expect(domNoGl.autoScroll.getAttribute('data-apogee-conv-gpu-isolated')).toBeNull();
      expect(domNoGl.autoScroll.getAttribute('data-apogee-conv-fade-vp')).toBeNull();

      // Tear down Part 1 cleanly
      ac.abort();
      ac = null;
      harness.dispose();
      harness = null;
      while (getSharedSoftGlassRefCount(document) > 0) {
        releaseSharedSoftGlassEngine(document);
      }
      gpuMock.restore();
      rects.restore();
      raf.restore();
      document.body.replaceChildren();
      document.head.replaceChildren();
      clearSoftGlassModuleCaches();

      // Part 2: WebGL2 initially active -> then webglcontextlost triggers live fallback cleanup
      rects = installRectRegistry();
      raf = installManualRaf();
      gpuMock = installFullGpuMock();

      mountStageEl();
      const domLost = mountWorkbenchDom(rects);
      const scrollState = attachScrollMetrics(domLost.autoScroll, {
        scrollTop: 500,
        scrollHeight: 3000,
        clientHeight: 800,
      });

      harness = createHarness();
      ac = new AbortController();
      await themeOpticsPlugin.mount(harness.ctx, ac.signal);
      raf.flushAll();

      expect(document.documentElement.getAttribute('data-apogee-gpu-glass-active')).toBe('1');
      expect(domLost.autoScroll.getAttribute('data-apogee-conv-gpu-isolated')).toBe('1');
      expect(domLost.autoScroll.getAttribute('data-apogee-conv-fade-vp')).toBe('both');

      // Fire webglcontextlost on #apogee-gpu-glass-canvas
      const gpuCanvas = document.getElementById(GPU_GLASS_CANVAS_ID) as HTMLCanvasElement;
      expect(gpuCanvas).not.toBeNull();
      gpuMock.setGpuContextLost(true);
      gpuCanvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
      await flushMicrotasks();
      raf.flushAll();

      expect(document.documentElement.getAttribute('data-apogee-gpu-glass-active')).toBeNull();
      expect(domLost.autoScroll.getAttribute('data-apogee-conv-gpu-isolated')).toBeNull();
      expect(domLost.autoScroll.getAttribute('data-apogee-conv-fade-vp')).toBeNull();

      // Further scrolling while context lost MUST NOT re-stamp GPU isolation or native fade
      scrollState.scrollTop = 700;
      domLost.autoScroll.dispatchEvent(new Event('scroll'));
      raf.flushAll();
      expect(domLost.autoScroll.getAttribute('data-apogee-conv-gpu-isolated')).toBeNull();
      expect(domLost.autoScroll.getAttribute('data-apogee-conv-fade-vp')).toBeNull();
    });

    it('isolates multiple autoscroll-viewports independently so a Tier-2 SVG leaf-plate inside viewport B removes isolation/fade ONLY from viewport B while preserving Tier-1 isolation & fade on viewport A', async () => {
      rects = installRectRegistry();
      raf = installManualRaf();
      gpuMock = installFullGpuMock();

      mountStageEl();
      const dom = mountWorkbenchDom(rects, { top: 46, left: 316, width: 620, height: 800 });
      const vpA = dom.autoScroll;
      const scrollA = attachScrollMetrics(vpA, { scrollTop: 400, scrollHeight: 3000, clientHeight: 800 });

      // Put a pure Tier-1 GPU bubble inside viewport A
      const bubbleA = document.createElement('div');
      bubbleA.setAttribute('data-testid', 'user-message-bubble');
      bubbleA.style.borderRadius = '20px';
      bubbleA.textContent = 'Viewport A message';
      rects.set(bubbleA, () => ({ top: 520 - scrollA.scrollTop, left: 360, width: 460, height: 56 }));
      vpA.appendChild(bubbleA);

      // Mount a second split-pane conversation viewport B
      const convB = document.createElement('div');
      convB.setAttribute('data-testid', 'conversation-view');
      rects.set(convB, { top: 46, left: 950, width: 620, height: 800 });
      const vpB = document.createElement('div');
      vpB.setAttribute('data-testid', 'autoscroll-viewport');
      rects.set(vpB, { top: 46, left: 950, width: 620, height: 800 });
      const scrollB = attachScrollMetrics(vpB, { scrollTop: 400, scrollHeight: 3000, clientHeight: 800 });

      // Put a genuine Tier-2 SVG leaf-plate surface (archived-chat-banner / takeover-card) inside viewport B
      const tier2Banner = document.createElement('div');
      tier2Banner.setAttribute('data-testid', 'archived-chat-banner');
      tier2Banner.style.borderRadius = '14px';
      tier2Banner.textContent = 'Archived conversation';
      rects.set(tier2Banner, () => ({ top: 540 - scrollB.scrollTop, left: 990, width: 500, height: 48 }));
      vpB.appendChild(tier2Banner);

      convB.appendChild(vpB);
      dom.mainBody.appendChild(convB);

      harness = createHarness();
      ac = new AbortController();
      await themeOpticsPlugin.mount(harness.ctx, ac.signal);
      raf.flushAll();

      expect(document.documentElement.getAttribute('data-apogee-gpu-glass-active')).toBe('1');
      // Sanity check: tier2Banner inside vpB indeed received a real Tier-2 SVG leaf-plate
      expect(vpB.querySelector('[data-apogee-glass-plate="1"]')).not.toBeNull();
      expect(vpA.querySelector('[data-apogee-glass-plate="1"]')).toBeNull();

      // Viewport A MUST retain Tier-1 isolation and native fade!
      expect(vpA.getAttribute('data-apogee-conv-gpu-isolated')).toBe('1');
      expect(vpA.getAttribute('data-apogee-conv-fade-vp')).toBe('both');

      // Viewport B (hosting a Tier-2 SVG leaf-plate) MUST drop BOTH conv-gpu-isolated AND conv-fade-vp,
      // leaving [data-apogee-backdrop-unlock="1"] (isolation: auto; mask-image: none) in effect!
      expect(vpB.getAttribute('data-apogee-conv-gpu-isolated')).toBeNull();
      expect(vpB.getAttribute('data-apogee-conv-fade-vp')).toBeNull();
      expect(vpB.getAttribute('data-apogee-backdrop-unlock')).toBe('1');

      // Scrolling viewport B MUST NOT accidentally re-enable conv-gpu-isolated or conv-fade-vp
      scrollB.scrollTop = 600;
      vpB.dispatchEvent(new Event('scroll'));
      raf.flushAll();
      expect(vpB.getAttribute('data-apogee-conv-gpu-isolated')).toBeNull();
      expect(vpB.getAttribute('data-apogee-conv-fade-vp')).toBeNull();
      expect(vpA.getAttribute('data-apogee-conv-gpu-isolated')).toBe('1');
      expect(vpA.getAttribute('data-apogee-conv-fade-vp')).toBe('both');

      // Dynamic removal of the Tier-2 SVG surface from viewport B restores Tier-1 isolation & fade cleanly!
      tier2Banner.remove();
      await flushMicrotasks();
      raf.flushAll();
      expect(vpB.querySelector('[data-apogee-glass-plate="1"]')).toBeNull();
      expect(vpB.getAttribute('data-apogee-conv-gpu-isolated')).toBe('1');
      expect(vpB.getAttribute('data-apogee-conv-fade-vp')).toBe('both');

      // Dynamic insertion of a Tier-2 SVG surface into previously pure viewport A immediately drops isolation/fade from A only!
      const dynamicTier2 = document.createElement('div');
      dynamicTier2.setAttribute('data-testid', 'archived-chat-banner');
      dynamicTier2.style.borderRadius = '14px';
      dynamicTier2.textContent = 'Dynamic archived banner';
      rects.set(dynamicTier2, { top: 200, left: 360, width: 460, height: 48 });
      vpA.appendChild(dynamicTier2);
      await flushMicrotasks();
      raf.flushAll();

      expect(vpA.querySelector('[data-apogee-glass-plate="1"]')).not.toBeNull();
      expect(vpA.getAttribute('data-apogee-conv-gpu-isolated')).toBeNull();
      expect(vpA.getAttribute('data-apogee-conv-fade-vp')).toBeNull();
      // Viewport B remains unaffected!
      expect(vpB.getAttribute('data-apogee-conv-gpu-isolated')).toBe('1');
      expect(vpB.getAttribute('data-apogee-conv-fade-vp')).toBe('both');
    });

    it('never enables Tier-1 GPU Glass or data-apogee-conv-gpu-isolated on sub-panel surfaceRole', async () => {
      rects = installRectRegistry();
      raf = installManualRaf();
      gpuMock = installFullGpuMock();

      const dom = mountWorkbenchDom(rects);
      attachScrollMetrics(dom.autoScroll, { scrollTop: 300, scrollHeight: 2000, clientHeight: 800 });

      harness = createHarness({ surfaceRole: 'sub-panel' });
      ac = new AbortController();
      await themeOpticsPlugin.mount(harness.ctx, ac.signal);
      raf.flushAll();

      expect(document.documentElement.getAttribute('data-apogee-gpu-glass-active')).toBeNull();
      expect(dom.autoScroll.getAttribute('data-apogee-conv-gpu-isolated')).toBeNull();
      expect(dom.autoScroll.getAttribute('data-apogee-conv-fade-vp')).toBeNull();
    });
  });

  // ============================================================================
  // 3c. PURE-TEXT & BLITTED SCROLL WEBGL2 DISCIPLINE END-TO-END
  // ============================================================================
  describe('3c. Pure-text & blitted conversation scroll WebGL2 discipline end-to-end through theme-optics', () => {
    it('triggers 0 WebGL2 draws/clears, 0 getBoundingClientRect, and 0 viewport attribute mutations when scrolling pure-text regions beyond ±240px overscan (even with Region A mounted)', async () => {
      rects = installRectRegistry();
      raf = installManualRaf();
      gpuMock = installFullGpuMock();

      mountStageEl();
      const dom = mountWorkbenchDom(rects, { top: 46, left: 316, width: 1284, height: 800 });
      const scrollState = attachScrollMetrics(dom.autoScroll, {
        scrollTop: 0,
        scrollHeight: 6000,
        clientHeight: 800,
      });

      // Mount two Tier-1 GPU conversation cards near the top of the thread
      const bubble = document.createElement('div');
      bubble.setAttribute('data-testid', 'user-message-bubble');
      bubble.style.borderRadius = '20px';
      bubble.textContent = 'Initial prompt';
      rects.set(bubble, () => ({ top: 120 - scrollState.scrollTop, left: 460, width: 520, height: 56 }));

      const cfCard = document.createElement('div');
      cfCard.setAttribute('data-testid', 'changed-files-card');
      const cfHeader = document.createElement('button');
      cfHeader.setAttribute('data-testid', 'changed-files-card-header');
      cfHeader.style.borderRadius = '12px';
      cfHeader.textContent = '2 files changed';
      cfCard.appendChild(cfHeader);
      rects.set(cfCard, () => ({ top: 220 - scrollState.scrollTop, left: 460, width: 640, height: 48 }));

      dom.autoScroll.append(bubble, cfCard);

      harness = createHarness();
      ac = new AbortController();
      await themeOpticsPlugin.mount(harness.ctx, ac.signal);
      raf.flushAll();

      expect(document.documentElement.getAttribute('data-apogee-gpu-glass-active')).toBe('1');
      const bubbleBlit = bubble.querySelector('canvas[data-apogee-gpu-glass-plate="1"]') as HTMLCanvasElement;
      const cfBlit = cfCard.querySelector('canvas[data-apogee-gpu-glass-plate="1"]') as HTMLCanvasElement;
      expect(bubbleBlit).not.toBeNull();
      expect(cfBlit).not.toBeNull();

      // Scroll far down into the long assistant pure-text response (cards are > 1500px past top overscan)
      scrollState.scrollTop = 2000;
      dom.autoScroll.dispatchEvent(new Event('scroll'));
      raf.flushAll();

      expect(bubbleBlit.style.display).toBe('none');
      expect(cfBlit.style.display).toBe('none');
      expect(dom.autoScroll.getAttribute('data-apogee-conv-fade-vp')).toBe('both');

      // Now measure pure-text mid-scroll burst with Region A still live on #apogee-gpu-glass-canvas
      const sharedEngine = getSharedSoftGlassEngine(document);
      const baseFrameRenders = sharedEngine.getGpuGlassStats()!.frameRenders;
      gpuMock.resetCounters();
      rects.clearCount();
      const setAttrSpy = vi.spyOn(dom.autoScroll, 'setAttribute');
      const remAttrSpy = vi.spyOn(dom.autoScroll, 'removeAttribute');

      for (const top of [2100, 2240, 2400, 2600, 2850, 3100]) {
        scrollState.scrollTop = top;
        dom.autoScroll.dispatchEvent(new Event('scroll'));
      }
      raf.flushAll();

      expect(gpuMock.gpuTotalDraws()).toBe(0);
      expect(gpuMock.gpuTotalClears()).toBe(0);
      expect(gpuMock.totalBlitDrawImages()).toBe(0);
      expect(sharedEngine.getGpuGlassStats()!.frameRenders).toBe(baseFrameRenders);
      expect(rects.getCallCount()).toBe(0);
      expect(setAttrSpy).toHaveBeenCalledTimes(0);
      expect(remAttrSpy).toHaveBeenCalledTimes(0);
      expect(gpuMock.getImageDataCalls()).toBe(0);

      releaseSharedSoftGlassEngine(document);
    });

    it('coalesces rapid scroll events across visible blitted conversation cards into 0 synchronous draws and exactly 1 WebGL2 render pass on rAF flush', async () => {
      rects = installRectRegistry();
      raf = installManualRaf();
      gpuMock = installFullGpuMock();

      mountStageEl();
      const dom = mountWorkbenchDom(rects, { top: 46, left: 316, width: 1284, height: 800 });
      const scrollState = attachScrollMetrics(dom.autoScroll, {
        scrollTop: 100,
        scrollHeight: 4000,
        clientHeight: 800,
      });

      const bubble = document.createElement('div');
      bubble.setAttribute('data-testid', 'user-message-bubble');
      bubble.style.borderRadius = '20px';
      bubble.textContent = 'Visible user bubble';
      // Unscrolled top = 260 -> at scrollTop 100..160, effTop is 160..100 (clearly visible inside [46, 846])
      rects.set(bubble, () => ({ top: 260 - scrollState.scrollTop, left: 460, width: 520, height: 60 }));

      const artifact = document.createElement('div');
      artifact.setAttribute('data-testid', 'artifact-card');
      artifact.style.borderRadius = '12px';
      artifact.textContent = 'Visible plan card';
      rects.set(artifact, () => ({ top: 420 - scrollState.scrollTop, left: 460, width: 640, height: 110 }));

      dom.autoScroll.append(bubble, artifact);

      harness = createHarness();
      ac = new AbortController();
      await themeOpticsPlugin.mount(harness.ctx, ac.signal);
      raf.flushAll();

      const bubbleBlit = bubble.querySelector('canvas[data-apogee-gpu-glass-plate="1"]') as HTMLCanvasElement;
      const artifactBlit = artifact.querySelector('canvas[data-apogee-gpu-glass-plate="1"]') as HTMLCanvasElement;
      expect(bubbleBlit).not.toBeNull();
      expect(artifactBlit).not.toBeNull();
      expect(dom.autoScroll.getAttribute('data-apogee-conv-fade-vp')).toBe('both');

      const sharedEngine = getSharedSoftGlassEngine(document);
      const beforeRenders = sharedEngine.getGpuGlassStats()!.frameRenders;
      gpuMock.resetCounters();
      rects.clearCount();

      // Fire 6 rapid scroll events BEFORE any rAF flush
      for (const top of [110, 120, 130, 140, 150, 160]) {
        scrollState.scrollTop = top;
        dom.autoScroll.dispatchEvent(new Event('scroll'));
      }

      // Strictly 0 synchronous WebGL2 draws/clears/blits/reflows on the scroll event call stack!
      expect(gpuMock.gpuTotalDraws()).toBe(0);
      expect(gpuMock.gpuTotalClears()).toBe(0);
      expect(gpuMock.totalBlitDrawImages()).toBe(0);
      expect(sharedEngine.getGpuGlassStats()!.frameRenders).toBe(beforeRenders);
      expect(rects.getCallCount()).toBe(0);

      // Flush 1 single rAF -> strictly 1 coalesced WebGL2 render pass at final scrollTop = 160!
      raf.flushNext();
      expect(sharedEngine.getGpuGlassStats()!.frameRenders).toBe(beforeRenders + 1);
      expect(gpuMock.totalBlitDrawImages()).toBeGreaterThanOrEqual(2);

      // Verify rendered quad position matches final scrollTop = 160 (bubble top = 260 - 160 = 100)
      const bubbleDraw = gpuMock.gpuGlassDraws.find(
        (d) => Math.abs(d.quadRect[0] - 460) <= 1 && Math.abs(d.quadRect[2] - 520) <= 1
      );
      expect(bubbleDraw).toBeDefined();
      expect(bubbleDraw!.quadRect[1]).toBeCloseTo(100, 1);
      expect(gpuMock.getImageDataCalls()).toBe(0);

      releaseSharedSoftGlassEngine(document);
    });
  });

  // ============================================================================
  // 3d. ZERO-RESIDUE TEARDOWN (wallpaper: none & abort())
  // ============================================================================
  describe('3d. Zero-residue teardown on wallpaper.source = none and abort()', () => {
    it('leaves 0 data-apogee-conv-vp, data-apogee-conv-gpu-isolated, data-apogee-conv-fade-vp, or any data-apogee-* attributes on wallpaper:none and abort()', async () => {
      rects = installRectRegistry();
      raf = installManualRaf();
      gpuMock = installFullGpuMock();

      const stage = mountStageEl();
      const dom = mountWorkbenchDom(rects);
      const scrollState = attachScrollMetrics(dom.autoScroll, {
        scrollTop: 300,
        scrollHeight: 3000,
        clientHeight: 800,
      });

      const bubble = document.createElement('div');
      bubble.setAttribute('data-testid', 'user-message-bubble');
      bubble.style.borderRadius = '20px';
      bubble.textContent = 'Teardown check';
      rects.set(bubble, () => ({ top: 420 - scrollState.scrollTop, left: 460, width: 520, height: 56 }));
      dom.autoScroll.appendChild(bubble);

      harness = createHarness();
      ac = new AbortController();
      await themeOpticsPlugin.mount(harness.ctx, ac.signal);
      raf.flushAll();

      // Confirm attributes are stamped while active
      expect(dom.autoScroll.getAttribute('data-apogee-conv-vp')).toBe('1');
      expect(dom.autoScroll.getAttribute('data-apogee-conv-gpu-isolated')).toBe('1');
      expect(dom.autoScroll.getAttribute('data-apogee-conv-fade-vp')).toBe('both');
      expect(document.documentElement.getAttribute('data-apogee-gpu-glass-active')).toBe('1');

      // 1. Switch wallpaper.source to { kind: 'none' }
      const noneCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } });
      harness.setConfig(noneCfg);
      themeOpticsPlugin.onConfig?.(noneCfg);
      raf.flushAll();

      expect(document.querySelectorAll('[data-apogee-conv-vp]').length).toBe(0);
      expect(document.querySelectorAll('[data-apogee-conv-gpu-isolated]').length).toBe(0);
      expect(document.querySelectorAll('[data-apogee-conv-fade-vp]').length).toBe(0);
      expect(document.querySelectorAll('[data-apogee-gpu-glass-host]').length).toBe(0);
      expect(document.querySelectorAll('[data-apogee-gpu-glass-plate]').length).toBe(0);
      expect(document.documentElement.getAttribute('data-apogee-gpu-glass-active')).toBeNull();
      expect(document.documentElement.getAttribute('data-apogee-stage-active')).toBeNull();

      // 2. Re-enable aurora-ripple, verify re-stamping, then abort() completely
      const activeCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } });
      harness.setConfig(activeCfg);
      themeOpticsPlugin.onConfig?.(activeCfg);
      raf.flushAll();

      expect(dom.autoScroll.getAttribute('data-apogee-conv-vp')).toBe('1');
      expect(dom.autoScroll.getAttribute('data-apogee-conv-gpu-isolated')).toBe('1');
      expect(dom.autoScroll.getAttribute('data-apogee-conv-fade-vp')).toBe('both');

      // Remove our synthetic stage node (owned by wallpaper plugin in production) before scanning for zero residue
      stage.remove();
      ac.abort();
      ac = null;

      expect(findAllApogeeAttributesInDom()).toEqual([]);
      expect(document.querySelectorAll('[data-apogee-owned="1"]').length).toBe(0);
      expect(document.getElementById(GPU_GLASS_CANVAS_ID)).toBeNull();
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
    });
  });
});
