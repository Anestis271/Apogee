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
  SoftGlassEngine,
  clearSoftGlassModuleCaches,
  getSharedSoftGlassEngine,
  getSharedSoftGlassRefCount,
  releaseSharedSoftGlassEngine,
  type SurfaceHandle,
} from '@apogee/soft-glass';
import themeOpticsPlugin from '../index';
import consolePlugin from '../../../console/src/index';

const REAL_THEME_CSS = fs.readFileSync(path.resolve(import.meta.dirname, '../theme.css'), 'utf8');
const STAGE_ID = 'apogee-bg-stage';
const REGION_A_GLASS_ID = 'apogee-region-a-glass';
const CONSOLE_HOST_ID = 'apogee-console-host';
const CONSOLE_TRIGGER_STYLE_ID = 'apogee-console-trigger-css';

// ============================================================================
// DETERMINISTIC HARNESSES (BLACK-BOX)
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

/**
 * Prototype-level geometry registry so NO element holds an own-property `getBoundingClientRect`
 * shadowing `Element.prototype.getBoundingClientRect`. This makes `vi.spyOn(Element.prototype, 'getBoundingClientRect')`
 * catch 100% of layout reads across the entire DOM!
 */
interface RectRegistry {
  set(el: Element, box: BoxSpec | (() => BoxSpec)): void;
  addMatcher(test: (el: Element) => boolean, box: BoxSpec | (() => BoxSpec)): void;
  clearCount(): void;
  readonly getCallCount: () => number;
  readonly getCalledElements: () => Element[];
  restore(): void;
}

function installRectRegistry(): RectRegistry {
  const origGbcr = Element.prototype.getBoundingClientRect;
  const origOffsetW = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
  const origOffsetH = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');

  const byElement = new WeakMap<Element, () => BoxSpec>();
  const matchers: Array<{ test: (el: Element) => boolean; box: () => BoxSpec }> = [];
  const calledElements: Element[] = [];

  const lookup = (el: Element): BoxSpec | null => {
    const direct = byElement.get(el);
    if (direct) return direct();
    for (const m of matchers) {
      if (m.test(el)) return m.box();
    }
    return null;
  };

  Element.prototype.getBoundingClientRect = function (this: Element): DOMRect {
    calledElements.push(this);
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
    addMatcher(test, box) {
      matchers.push({ test, box: typeof box === 'function' ? box : () => box });
    },
    clearCount() {
      calledElements.length = 0;
    },
    getCallCount: () => calledElements.length,
    getCalledElements: () => [...calledElements],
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
    flushAll: (maxSteps = 16, stepMs = 16) => {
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

interface ControlledResizeObserverHarness {
  trigger(el: Element, opts: { borderBoxWidth: number; borderBoxHeight: number }): void;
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

  return {
    trigger(el, opts) {
      const entry = {
        target: el,
        contentRect: {
          width: opts.borderBoxWidth,
          height: opts.borderBoxHeight,
          top: 0,
          left: 0,
          right: opts.borderBoxWidth,
          bottom: opts.borderBoxHeight,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        },
        borderBoxSize: [{ inlineSize: opts.borderBoxWidth, blockSize: opts.borderBoxHeight }],
        contentBoxSize: [{ inlineSize: opts.borderBoxWidth, blockSize: opts.borderBoxHeight }],
        devicePixelContentBoxSize: [],
      } as unknown as ResizeObserverEntry;

      for (const inst of Array.from(instances)) {
        if (inst.targets.has(el)) {
          inst.cb([entry], {} as ResizeObserver);
        }
      }
    },
    restore() {
      instances.clear();
      window.ResizeObserver = origWinRO;
      globalThis.ResizeObserver = origGlobalRO;
    },
  };
}

interface MockWaapiAnimation {
  readonly element: HTMLElement;
  readonly keyframes: Keyframe[] | PropertyIndexedKeyframes | null;
  readonly options: KeyframeAnimationOptions | number | undefined;
  playState: string;
  currentTime: number;
  onfinish: ((ev?: Event) => void) | null;
  oncancel: ((ev?: Event) => void) | null;
  finish(): void;
  cancel(): void;
}

interface WaapiMockHarness {
  readonly callsByElement: Map<HTMLElement, MockWaapiAnimation[]>;
  readonly allCalls: MockWaapiAnimation[];
  finishAll(): void;
  clear(): void;
  restore(): void;
}

function installWaapiMock(): WaapiMockHarness {
  const origAnimate = HTMLElement.prototype.animate;
  const callsByElement = new Map<HTMLElement, MockWaapiAnimation[]>();
  const allCalls: MockWaapiAnimation[] = [];
  const active = new Set<MockWaapiAnimation>();

  HTMLElement.prototype.animate = vi.fn(function (
    this: HTMLElement,
    keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
    options?: KeyframeAnimationOptions | number
  ) {
    const listeners: Record<string, Array<(ev?: Event) => void>> = {};
    let resolveFinished!: () => void;
    const finished = new Promise<void>((res) => {
      resolveFinished = res;
    });

    const anim: MockWaapiAnimation & {
      finished: Promise<void>;
      addEventListener: (type: string, fn: (ev?: Event) => void) => void;
      removeEventListener: (type: string, fn: (ev?: Event) => void) => void;
    } = {
      element: this,
      keyframes,
      options,
      playState: 'running',
      currentTime: 0,
      onfinish: null,
      oncancel: null,
      finished,
      cancel() {
        anim.playState = 'idle';
        active.delete(anim);
        resolveFinished();
        const ev = new Event('cancel');
        anim.oncancel?.(ev);
        for (const fn of listeners.cancel ?? []) fn(ev);
      },
      finish() {
        anim.playState = 'finished';
        active.delete(anim);
        resolveFinished();
        const ev = new Event('finish');
        anim.onfinish?.(ev);
        for (const fn of listeners.finish ?? []) fn(ev);
      },
      addEventListener(type, fn) {
        (listeners[type] ??= []).push(fn);
      },
      removeEventListener(type, fn) {
        const arr = listeners[type];
        if (!arr) return;
        const idx = arr.indexOf(fn);
        if (idx >= 0) arr.splice(idx, 1);
      },
    };

    const list = callsByElement.get(this) ?? [];
    list.push(anim);
    callsByElement.set(this, list);
    allCalls.push(anim);
    active.add(anim);
    return anim as unknown as Animation;
  });

  return {
    callsByElement,
    allCalls,
    finishAll() {
      for (const anim of Array.from(active)) {
        anim.finish();
      }
    },
    clear() {
      callsByElement.clear();
      allCalls.length = 0;
    },
    restore() {
      active.clear();
      HTMLElement.prototype.animate = origAnimate;
    },
  };
}

interface GpuGlassDrawRecord {
  quadRect: [number, number, number, number];
  clipRect: [number, number, number, number];
  edgeFade: [number, number];
  drawOffset: [number, number];
  shapeKind: number;
  shapeParams0: [number, number, number, number];
  openEdges: [number, number, number, number];
  surfaceOpacity: number;
  edgeAccentColor: [number, number, number, number];
  edgeAccentParams: [number, number, number, number];
  scissor: [number, number, number, number] | null;
}

interface FullWebGL2And2DMock {
  readonly gpuGlassDraws: GpuGlassDrawRecord[];
  readonly nonFiniteUniforms: Array<{ name: string; value: unknown }>;
  readonly getImageDataCalls: () => number;
  readonly getBlitDrawImageCount: (canvas: HTMLCanvasElement) => number;
  clearGpuDraws(): void;
  setGpuContextLost(lost: boolean): void;
  restore(): void;
}

function installFullWebGL2And2DMock(options?: { disableWebGL2?: boolean }): FullWebGL2And2DMock {
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  const origToDataURL = HTMLCanvasElement.prototype.toDataURL;

  const glByCanvas = new WeakMap<HTMLCanvasElement, WebGL2RenderingContext>();
  const ctx2dByCanvas = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();
  const gpuGlassDraws: GpuGlassDrawRecord[] = [];
  const nonFiniteUniforms: Array<{ name: string; value: unknown }> = [];
  let dataUrlSeq = 0;
  let getImageDataCalls = 0;
  let gpuContextLost = false;
  let nextSeq = 1;

  const makeGrad = () => ({ addColorStop: vi.fn() });

  HTMLCanvasElement.prototype.toDataURL = vi.fn(() => {
    dataUrlSeq += 1;
    return `data:image/png;base64,${btoa(`apogee-test-png-${dataUrlSeq}`)}`;
  }) as unknown as typeof HTMLCanvasElement.prototype.toDataURL;

  HTMLCanvasElement.prototype.getContext = vi.fn(function (
    this: HTMLCanvasElement,
    type: string
  ) {
    if (type === 'webgl2') {
      if (options?.disableWebGL2) return null;
      const isGpuCanvas = this.id === GPU_GLASS_CANVAS_ID;
      const existing = glByCanvas.get(this);
      if (existing && !(isGpuCanvas && !gpuContextLost && (existing.isContextLost as () => boolean)())) {
        return existing;
      }

      const uniformLocNames = new Map<object, string>();
      const uniformValues = new Map<string, unknown>();
      const programKind = new WeakMap<object, string>();
      let boundFbo: object | null = null;
      let currentProgram: object | null = null;
      let scissorEnabled = false;
      let currentScissor: [number, number, number, number] | null = null;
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
        FRAMEBUFFER_INCOMPLETE_ATTACHMENT: 0x8cd6,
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

        isContextLost: vi.fn(() => (canvasRef.id === GPU_GLASS_CANVAS_ID ? gpuContextLost : false)),
        getExtension: vi.fn((name: string) => {
          if (name === 'WEBGL_lose_context') return loseContextExt;
          return null;
        }),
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
        attachShader: vi.fn((prog: { shaders: Array<{ src: string }> }, shader: { src: string }) => {
          prog.shaders.push(shader);
        }),
        bindAttribLocation: vi.fn(),
        linkProgram: vi.fn((prog: { shaders: Array<{ src: string }> }) => {
          const joined = prog.shaders.map((s) => s.src).join('\n');
          if (joined.includes('uZoneBColor')) {
            programKind.set(prog, 'stage-normalize');
          } else if (joined.includes('uBrowserHoleCount')) {
            programKind.set(prog, 'glass');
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
        bindFramebuffer: vi.fn((_target: number, fbo: object | null) => {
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
          if (name) {
            uniformValues.set(name, v);
            if (!Number.isFinite(v)) nonFiniteUniforms.push({ name, value: v });
          }
        }),
        uniform1f: vi.fn((loc: object | null, v: number) => {
          const name = loc ? uniformLocNames.get(loc) : undefined;
          if (name) {
            uniformValues.set(name, v);
            if (!Number.isFinite(v)) nonFiniteUniforms.push({ name, value: v });
          }
        }),
        uniform2f: vi.fn((loc: object | null, x: number, y: number) => {
          const name = loc ? uniformLocNames.get(loc) : undefined;
          if (name) {
            uniformValues.set(name, [x, y]);
            if (!Number.isFinite(x) || !Number.isFinite(y)) {
              nonFiniteUniforms.push({ name, value: [x, y] });
            }
          }
        }),
        uniform3f: vi.fn((loc: object | null, x: number, y: number, z: number) => {
          const name = loc ? uniformLocNames.get(loc) : undefined;
          if (name) {
            uniformValues.set(name, [x, y, z]);
            if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
              nonFiniteUniforms.push({ name, value: [x, y, z] });
            }
          }
        }),
        uniform4f: vi.fn((loc: object | null, x: number, y: number, z: number, w: number) => {
          const name = loc ? uniformLocNames.get(loc) : undefined;
          if (name) {
            uniformValues.set(name, [x, y, z, w]);
            if (
              !Number.isFinite(x) ||
              !Number.isFinite(y) ||
              !Number.isFinite(z) ||
              !Number.isFinite(w)
            ) {
              nonFiniteUniforms.push({ name, value: [x, y, z, w] });
            }
          }
        }),
        uniform4fv: vi.fn((loc: object | null, arr: Float32Array | number[]) => {
          const name = loc ? uniformLocNames.get(loc) : undefined;
          if (name) {
            const vals = Array.from(arr);
            uniformValues.set(name, vals);
            if (vals.some((n) => !Number.isFinite(n))) {
              nonFiniteUniforms.push({ name, value: vals });
            }
          }
        }),
        uniform1fv: vi.fn((loc: object | null, arr: Float32Array | number[]) => {
          const name = loc ? uniformLocNames.get(loc) : undefined;
          if (name) {
            const vals = Array.from(arr);
            uniformValues.set(name, vals);
            if (vals.some((n) => !Number.isFinite(n))) {
              nonFiniteUniforms.push({ name, value: vals });
            }
          }
        }),

        viewport: vi.fn(),
        enable: vi.fn((cap: number) => {
          if (cap === 0x0c11) scissorEnabled = true;
        }),
        disable: vi.fn((cap: number) => {
          if (cap === 0x0c11) {
            scissorEnabled = false;
            currentScissor = null;
          }
        }),
        scissor: vi.fn((x: number, y: number, w: number, h: number) => {
          currentScissor = [x, y, w, h];
        }),
        blendFunc: vi.fn(),
        blendFuncSeparate: vi.fn(),
        clearColor: vi.fn(),
        clear: vi.fn(),
        drawArrays: vi.fn(() => {
          if (
            canvasRef.id === GPU_GLASS_CANVAS_ID &&
            boundFbo === null &&
            currentProgram &&
            programKind.get(currentProgram) === 'glass'
          ) {
            gpuGlassDraws.push({
              quadRect: (uniformValues.get('uQuadRect') as [number, number, number, number]) ?? [
                0, 0, 0, 0,
              ],
              clipRect: (uniformValues.get('uClipRect') as [number, number, number, number]) ?? [
                0, 0, 0, 0,
              ],
              edgeFade: (uniformValues.get('uEdgeFade') as [number, number]) ?? [0, 0],
              drawOffset: (uniformValues.get('uDrawOffset') as [number, number]) ?? [0, 0],
              shapeKind: Number(uniformValues.get('uShapeKind') ?? 0),
              shapeParams0: (uniformValues.get('uShapeParams0') as [
                number,
                number,
                number,
                number,
              ]) ?? [0, 0, 0, 0],
              openEdges: (uniformValues.get('uOpenEdges') as [number, number, number, number]) ?? [
                0, 0, 0, 0,
              ],
              surfaceOpacity: Number(uniformValues.get('uSurfaceOpacity') ?? 1),
              edgeAccentColor: (uniformValues.get('uEdgeAccentColor') as [
                number,
                number,
                number,
                number,
              ]) ?? [0, 0, 0, 0],
              edgeAccentParams: (uniformValues.get('uEdgeAccentParams') as [
                number,
                number,
                number,
                number,
              ]) ?? [0, 0, 0, 0],
              scissor: scissorEnabled && currentScissor ? [...currentScissor] : null,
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
      const ctx2d = {
        canvas: this,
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
        drawImage: vi.fn(),
        createLinearGradient: vi.fn(makeGrad),
        createRadialGradient: vi.fn(makeGrad),
        createImageData: vi.fn((w: number, h: number) => ({
          width: w,
          height: h,
          data: new Uint8ClampedArray(Math.max(0, w) * Math.max(0, h) * 4),
        })),
        putImageData: vi.fn(),
        getImageData: vi.fn(() => {
          getImageDataCalls += 1;
          throw new Error('getImageData is strictly forbidden on renderer main thread');
        }),
      } as unknown as CanvasRenderingContext2D;
      ctx2dByCanvas.set(this, ctx2d);
      return ctx2d;
    }

    return null;
  }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

  return {
    gpuGlassDraws,
    nonFiniteUniforms,
    getImageDataCalls: () => getImageDataCalls,
    getBlitDrawImageCount(canvas: HTMLCanvasElement) {
      const ctx2d = ctx2dByCanvas.get(canvas);
      if (!ctx2d) return 0;
      const fn = ctx2d.drawImage as unknown as ReturnType<typeof vi.fn>;
      return fn.mock?.calls?.length ?? 0;
    },
    clearGpuDraws() {
      gpuGlassDraws.length = 0;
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
  const patchConfig = vi.fn();

  const ctx: PluginContext = {
    host,
    domHub,
    fontLoader,
    perf,
    rpc,
    surfaceRole: options?.surfaceRole ?? 'primary',
    locale: HOST_LOCALE_API,
    getConfig: () => config,
    patchConfig,
    getCapabilities: () => null,
    getWallpaperStatus: () => makeWallpaperStatus(),
    getAdaptivePalette: () => null,
    getTelemetry: () => null,
    getActivePlugins: () => ['theme-optics', 'console'],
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
    patchConfig,
    setConfig(next: ApogeeConfig) {
      config = next;
    },
    emitStateChange() {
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

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractCssRuleBlocks(css: string): Array<{ selector: string; body: string }> {
  const out: Array<{ selector: string; body: string }> = [];
  let i = 0;
  const len = css.length;
  while (i < len) {
    const open = css.indexOf('{', i);
    if (open === -1) break;
    const selector = css.slice(i, open).trim();
    let depth = 1;
    let j = open + 1;
    while (j < len && depth > 0) {
      if (css[j] === '{') depth += 1;
      else if (css[j] === '}') depth -= 1;
      j += 1;
    }
    const body = css.slice(open + 1, j - 1).trim();
    if (selector.startsWith('@')) {
      out.push(...extractCssRuleBlocks(body));
    } else {
      out.push({ selector, body });
    }
    i = j;
  }
  return out;
}

async function flushMicrotasks(rounds = 6): Promise<void> {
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
  document.body.prepend(stage);
  return stage;
}

interface WorkbenchDom {
  shell: HTMLElement;
  insetShell: HTMLElement;
  sidebarNav: HTMLElement;
  sheet: HTMLElement;
  header: HTMLElement;
  mainBody: HTMLElement;
  convView: HTMLElement;
  autoScroll: HTMLElement;
  composerOuter: HTMLElement;
  composerCard: HTMLElement;
  vpRect: BoxSpec;
}

function mountWorkbenchDom(rects: RectRegistry, vpBox?: BoxSpec): WorkbenchDom {
  const vpRect: BoxSpec = vpBox ?? { top: 46, left: 316, width: 1284, height: 800 };

  const shell = document.createElement('div');
  shell.className = 'agy-shell';

  const insetShell = document.createElement('div');
  insetShell.className = 'agy-inset-shell';
  insetShell.style.setProperty('--card-radius', '12px');

  const sidebarNav = document.createElement('div');
  sidebarNav.setAttribute('role', 'navigation');
  sidebarNav.className = 'bg-sidebar';
  rects.set(sidebarNav, { top: 0, left: 0, width: 315, height: 1002 });

  const sheet = document.createElement('div');
  sheet.className = 'agy-sheet';
  rects.set(sheet, { top: 0, left: 316, width: 1595, height: 1002 });

  const header = document.createElement('div');
  header.setAttribute('data-main-content-header', 'true');
  rects.set(header, { top: 0, left: 316, width: 1595, height: 46 });

  const mainBody = document.createElement('div');
  mainBody.setAttribute('data-main-content-body', 'true');
  rects.set(mainBody, { top: 46, left: 316, width: 1595, height: 956 });

  const convView = document.createElement('div');
  convView.setAttribute('data-testid', 'conversation-view');
  rects.set(convView, vpRect);

  const autoScroll = document.createElement('div');
  autoScroll.setAttribute('data-testid', 'autoscroll-viewport');
  rects.set(autoScroll, vpRect);
  convView.appendChild(autoScroll);

  const composerOuter = document.createElement('div');
  composerOuter.className = 'surface-composer';
  const composerCard = document.createElement('div');
  composerCard.className = 'surface-composer-card';
  composerCard.style.borderRadius = '20px';
  rects.set(composerCard, { top: 880, left: 480, width: 960, height: 80 });
  composerOuter.appendChild(composerCard);

  mainBody.append(convView, composerOuter);
  sheet.append(header, mainBody);
  insetShell.append(sidebarNav, sheet);
  shell.appendChild(insetShell);
  document.body.appendChild(shell);

  return {
    shell,
    insetShell,
    sidebarNav,
    sheet,
    header,
    mainBody,
    convView,
    autoScroll,
    composerOuter,
    composerCard,
    vpRect,
  };
}

function buildFourConversationCards(
  rects: RectRegistry,
  scrollState: ScrollState,
  basePositions?: {
    bubbleTop?: number;
    changedFilesTop?: number;
    artifactTop?: number;
    stepPlanTop?: number;
    left?: number;
  }
) {
  const left = basePositions?.left ?? 460;
  const bubbleTop = basePositions?.bubbleTop ?? 120;
  const changedFilesTop = basePositions?.changedFilesTop ?? 240;
  const artifactTop = basePositions?.artifactTop ?? 360;
  const stepPlanTop = basePositions?.stepPlanTop ?? 520;

  // 1. User bubble
  const userBubble = document.createElement('div');
  userBubble.setAttribute('data-testid', 'user-message-bubble');
  userBubble.style.borderRadius = '20px';
  userBubble.textContent = 'Refactor the Tier-1 GPU compositor';
  const bubbleSize = { width: 520, height: 56 };
  rects.set(userBubble, () => ({
    top: bubbleTop - scrollState.scrollTop,
    left,
    width: bubbleSize.width,
    height: bubbleSize.height,
  }));

  // 2. Changed files card
  const changedFiles = document.createElement('div');
  changedFiles.setAttribute('data-testid', 'changed-files-card');
  changedFiles.style.borderRadius = '0px';
  const cfHeader = document.createElement('button');
  cfHeader.setAttribute('data-testid', 'changed-files-card-header');
  cfHeader.style.borderRadius = '12px';
  cfHeader.textContent = '3 files changed';
  changedFiles.appendChild(cfHeader);
  const changedFilesSize = { width: 640, height: 48 };
  rects.set(changedFiles, () => ({
    top: changedFilesTop - scrollState.scrollTop,
    left,
    width: changedFilesSize.width,
    height: changedFilesSize.height,
  }));

  // 3. Artifact / plan card
  const artifactCard = document.createElement('div');
  artifactCard.setAttribute('data-testid', 'artifact-card');
  artifactCard.style.borderRadius = '12px';
  const artifactBody = document.createElement('div');
  artifactBody.textContent = 'Implementation Plan';
  artifactCard.appendChild(artifactBody);
  const artifactSize = { width: 640, height: 110 };
  rects.set(artifactCard, () => ({
    top: artifactTop - scrollState.scrollTop,
    left,
    width: artifactSize.width,
    height: artifactSize.height,
  }));

  // 4. Step plan card
  const stepPlan = document.createElement('div');
  stepPlan.setAttribute('data-testid', 'step-plan');
  stepPlan.style.borderRadius = '12px';
  const ol = document.createElement('ol');
  for (let i = 1; i <= 3; i += 1) {
    const li = document.createElement('li');
    li.setAttribute('data-testid', 'step-plan-item');
    li.textContent = `Step ${i}`;
    ol.appendChild(li);
  }
  stepPlan.appendChild(ol);
  const stepPlanSize = { width: 640, height: 96 };
  rects.set(stepPlan, () => ({
    top: stepPlanTop - scrollState.scrollTop,
    left,
    width: stepPlanSize.width,
    height: stepPlanSize.height,
  }));

  return {
    userBubble,
    changedFiles,
    cfHeader,
    artifactCard,
    artifactBody,
    stepPlan,
    ol,
    sizes: {
      bubbleSize,
      changedFilesSize,
      artifactSize,
      stepPlanSize,
    },
    unscrolledTops: {
      userBubble: bubbleTop,
      changedFiles: changedFilesTop,
      artifactCard: artifactTop,
      stepPlan: stepPlanTop,
    },
    left,
  };
}

function findDrawForCard(
  draws: readonly GpuGlassDrawRecord[],
  expectedLeft: number,
  expectedWidth: number,
  expectedHeight?: number
): GpuGlassDrawRecord | undefined {
  for (let i = draws.length - 1; i >= 0; i -= 1) {
    const d = draws[i];
    if (
      Math.abs(d.quadRect[0] - expectedLeft) <= 1 &&
      Math.abs(d.quadRect[2] - expectedWidth) <= 1 &&
      (expectedHeight === undefined || Math.abs(d.quadRect[3] - expectedHeight) <= 1)
    ) {
      return d;
    }
  }
  return undefined;
}

function getSvgFilterForPlate(plate: HTMLElement, root: Document | ShadowRoot = document): SVGFilterElement | null {
  const bf = plate.style.backdropFilter || '';
  const m = /url\(["']?#([^"')]+)["']?\)/.exec(bf);
  if (!m) return null;
  return root.getElementById(m[1]) as SVGFilterElement | null;
}

function countFilterPrimitivesByTag(filterEl: SVGFilterElement, tagLower: string): number {
  return Array.from(filterEl.children).filter((c) => c.tagName.toLowerCase() === tagLower).length;
}

function assertNoMaskOnLeafPlateOrAncestors(plate: HTMLElement, label: string): void {
  expect(plate.getAttribute('data-apogee-top-fade'), `${label}: plate top-fade`).toBeNull();
  expect(plate.getAttribute('data-apogee-bottom-fade'), `${label}: plate bottom-fade`).toBeNull();
  let cur: HTMLElement | null = plate.parentElement;
  while (cur) {
    expect(
      cur.getAttribute('data-apogee-top-fade'),
      `${label}: ancestor ${cur.tagName}[data-testid=${cur.getAttribute('data-testid')}] must not carry data-apogee-top-fade`
    ).toBeNull();
    expect(
      cur.getAttribute('data-apogee-bottom-fade'),
      `${label}: ancestor ${cur.tagName}[data-testid=${cur.getAttribute('data-testid')}] must not carry data-apogee-bottom-fade`
    ).toBeNull();
    expect(
      cur.getAttribute('data-apogee-conv-fade-vp'),
      `${label}: ancestor ${cur.tagName}[data-testid=${cur.getAttribute('data-testid')}] must not carry data-apogee-conv-fade-vp`
    ).toBeNull();
    cur = cur.parentElement;
  }
}

// ============================================================================
// ADVERSARIAL BLACK-BOX TEST SUITE
// ============================================================================

describe('180Hz Tier-1 GPU routing, native compositor conversation fades & Console 30-primitive contract (adversarial black-box)', () => {
  const activeControllers: AbortController[] = [];
  const activeHarnesses: Array<ReturnType<typeof createHarness>> = [];
  let rects: RectRegistry | null = null;
  let raf: RafController | null = null;
  let glMock: FullWebGL2And2DMock | null = null;
  let roMock: ControlledResizeObserverHarness | null = null;
  let waapiMock: WaapiMockHarness | null = null;

  function trackAc(): AbortController {
    const ac = new AbortController();
    activeControllers.push(ac);
    return ac;
  }

  function trackHarness(opts?: Parameters<typeof createHarness>[0]) {
    const h = createHarness(opts);
    activeHarnesses.push(h);
    return h;
  }

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    document.documentElement.removeAttribute('style');
    document.documentElement.className = '';
    delete document.documentElement.dataset.theme;
    for (const attr of Array.from(document.documentElement.attributes)) {
      if (attr.name.startsWith('data-apogee-')) {
        document.documentElement.removeAttribute(attr.name);
      }
    }
    for (const el of Array.from(document.documentElement.children)) {
      if (el !== document.head && el !== document.body) el.remove();
    }
    setViewportSize(1911, 1002, 1);
    rects = installRectRegistry();
    raf = installManualRaf();
  });

  afterEach(() => {
    for (const ac of activeControllers.splice(0)) {
      ac.abort();
    }
    for (const h of activeHarnesses.splice(0)) {
      h.dispose();
    }
    while (getSharedSoftGlassRefCount(document) > 0) {
      releaseSharedSoftGlassEngine(document);
    }
    clearSoftGlassModuleCaches();
    waapiMock?.restore();
    waapiMock = null;
    roMock?.restore();
    roMock = null;
    glMock?.restore();
    glMock = null;
    raf?.restore();
    raf = null;
    rects?.restore();
    rects = null;
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
    for (const el of Array.from(document.documentElement.children)) {
      if (el !== document.head && el !== document.body) el.remove();
    }
  });

  // ==========================================================================
  // 1. HostAdapter.collectSoftGlassTargets('primary') two-tier eligibility
  // ==========================================================================
  describe('1. HostAdapter.collectSoftGlassTargets("primary") two-tier eligibility contract', () => {
    it('marks ONLY user-bubble, changed-files-card, artifact-card, step-plan, and composer-context-bar as gpuGlassEligible: true, and keeps ALL DOM-overlapping Tier-2 roles falsy', () => {
      const dom = mountWorkbenchDom(rects!);
      const scrollState = attachScrollMetrics(dom.autoScroll, {
        scrollTop: 0,
        scrollHeight: 1600,
        clientHeight: 800,
      });

      // --- Tier-1 GPU-eligible roles ---
      const cards = buildFourConversationCards(rects!, scrollState);
      dom.autoScroll.append(cards.userBubble, cards.changedFiles, cards.artifactCard, cards.stepPlan);

      // Variant: proceeded .agy-user-bubble pill + empty placeholder inside .agy-user-bubble-frame (must be ignored)
      const bubbleFrame = document.createElement('div');
      bubbleFrame.className = 'agy-user-bubble-frame';

      const proceededBubble = document.createElement('div');
      proceededBubble.className = 'agy-user-bubble';
      proceededBubble.style.borderRadius = '18px';
      const proceededText = document.createElement('span');
      proceededText.textContent = 'Proceeded';
      proceededBubble.appendChild(proceededText);
      rects!.set(proceededBubble, { top: 640, left: 900, width: 120, height: 34 });

      const emptyBubble = document.createElement('div');
      emptyBubble.className = 'agy-user-bubble';
      emptyBubble.style.borderRadius = '18px';
      rects!.set(emptyBubble, { top: 640, left: 760, width: 120, height: 34 });
      bubbleFrame.append(proceededBubble, emptyBubble);

      // Variant: bubble-artifact-card
      const bubbleArtifact = document.createElement('div');
      bubbleArtifact.setAttribute('data-testid', 'bubble-artifact-card');
      bubbleArtifact.style.borderRadius = '20px';
      bubbleArtifact.textContent = 'Plan artifact';
      rects!.set(bubbleArtifact, { top: 690, left: 460, width: 640, height: 84 });

      dom.autoScroll.append(bubbleFrame, bubbleArtifact);

      // Visible composer-context-bar inside .surface-composer
      const ctxWrapper = document.createElement('div');
      ctxWrapper.style.gridTemplateRows = '1fr';
      const ctxInner = document.createElement('div');
      const contextBar = document.createElement('div');
      contextBar.setAttribute('data-testid', 'input-box-bottom-toolbar');
      contextBar.style.borderRadius = '12px';
      contextBar.textContent = 'Local · Apogee';
      rects!.set(ctxWrapper, { top: 836, left: 480, width: 240, height: 32 });
      rects!.set(contextBar, { top: 836, left: 480, width: 240, height: 32 });
      ctxInner.appendChild(contextBar);
      ctxWrapper.appendChild(ctxInner);
      dom.composerOuter.insertBefore(ctxWrapper, dom.composerCard);

      // --- Tier-2 DOM-overlapping roles (MUST have falsy gpuGlassEligible) ---
      // 1. composer is already mounted in dom.composerCard

      // 2a. takeover-card (.agy-takeover-frame > .agy-takeover-card)
      const takeoverFrame = document.createElement('div');
      takeoverFrame.className = 'agy-takeover-frame';
      const takeoverCard = document.createElement('div');
      takeoverCard.className = 'agy-takeover-card';
      takeoverCard.style.borderRadius = '16px';
      takeoverCard.textContent = 'Waiting for approval';
      takeoverFrame.appendChild(takeoverCard);
      rects!.set(takeoverFrame, { top: 760, left: 480, width: 880, height: 92 });
      rects!.set(takeoverCard, { top: 760, left: 480, width: 880, height: 92 });

      // 2b. takeover-card ([data-testid="archived-chat-banner"])
      const archivedBanner = document.createElement('div');
      archivedBanner.setAttribute('data-testid', 'archived-chat-banner');
      archivedBanner.style.borderRadius = '14px';
      archivedBanner.textContent = 'Archived conversation';
      rects!.set(archivedBanner, { top: 700, left: 480, width: 880, height: 48 });
      dom.mainBody.append(takeoverFrame, archivedBanner);

      // 3. overview (single layout: overviewHost is the Soft Glass target; inner overviewPanel carries data-layout="single")
      const overviewHost = document.createElement('div');
      overviewHost.setAttribute('data-testid', 'overview-panel-host-overlay');
      overviewHost.style.borderRadius = '14px';
      const overviewPanel = document.createElement('div');
      overviewPanel.setAttribute('data-testid', 'overview-panel');
      overviewPanel.setAttribute('data-layout', 'single');
      overviewPanel.style.borderRadius = '14px';
      overviewHost.appendChild(overviewPanel);
      rects!.set(overviewHost, { top: 64, left: 1380, width: 340, height: 480 });
      rects!.set(overviewPanel, { top: 64, left: 1380, width: 340, height: 480 });
      document.body.appendChild(overviewHost);

      // 4. menu + DOM-child submenu
      const portal = document.createElement('div');
      portal.setAttribute('data-base-ui-portal', '');
      const menu = document.createElement('div');
      menu.setAttribute('role', 'menu');
      menu.className = 'agy-overlay';
      menu.style.borderRadius = '10px';
      rects!.set(menu, { top: 420, left: 480, width: 260, height: 220 });

      const submenu = document.createElement('div');
      submenu.setAttribute('role', 'menu');
      submenu.className = 'agy-overlay';
      submenu.style.borderRadius = '10px';
      rects!.set(submenu, { top: 440, left: 748, width: 180, height: 140 });
      menu.appendChild(submenu);

      // 5. popover + hover-card popover
      const popover = document.createElement('div');
      popover.setAttribute('data-popover-popup', '');
      popover.className = 'agy-overlay';
      popover.style.borderRadius = '10px';
      rects!.set(popover, { top: 300, left: 820, width: 240, height: 150 });

      const hoverCard = document.createElement('div');
      hoverCard.setAttribute('data-hover-card-popup', '');
      hoverCard.className = 'agy-overlay';
      hoverCard.style.borderRadius = '10px';
      rects!.set(hoverCard, { top: 120, left: 1020, width: 260, height: 180 });

      portal.append(menu, popover, hoverCard);
      document.body.appendChild(portal);

      // 6. dialog
      const dialog = document.createElement('div');
      dialog.setAttribute('role', 'dialog');
      dialog.className = 'agy-dialog';
      dialog.style.borderRadius = '16px';
      dialog.textContent = 'Confirm action';
      rects!.set(dialog, { top: 280, left: 660, width: 460, height: 220 });
      document.body.appendChild(dialog);

      // 7. floating-button
      const scrollBtn = document.createElement('button');
      scrollBtn.className = 'agy-scroll-bottom';
      scrollBtn.style.borderRadius = '9999px';
      rects!.set(scrollBtn, { top: 820, left: 1200, width: 32, height: 32 });
      dom.convView.appendChild(scrollBtn);

      const host = new HostAdapter(document);
      const targets = host.collectSoftGlassTargets('primary');
      const byEl = new Map(targets.map((t) => [t.element, t]));

      // Empty .agy-user-bubble inside .agy-user-bubble-frame MUST NOT be collected
      expect(byEl.has(emptyBubble), 'empty .agy-user-bubble inside frame must be skipped').toBe(false);

      // Every Tier-1 GPU-eligible target MUST have gpuGlassEligible === true
      const expectedGpuEligible: Array<[HTMLElement, string]> = [
        [cards.userBubble, 'user-bubble'],
        [proceededBubble, 'user-bubble'],
        [cards.changedFiles, 'changed-files-card'],
        [cards.artifactCard, 'artifact-card'],
        [bubbleArtifact, 'artifact-card'],
        [cards.stepPlan, 'step-plan'],
        [contextBar, 'composer-context-bar'],
      ];
      for (const [el, role] of expectedGpuEligible) {
        const desc = byEl.get(el);
        expect(desc, `missing target descriptor for role=${role}`).toBeDefined();
        expect(desc!.role).toBe(role);
        expect(desc!.gpuGlassEligible, `role=${role} MUST have gpuGlassEligible: true`).toBe(true);
      }

      // Every Tier-2 DOM-overlapping target MUST have falsy gpuGlassEligible
      const expectedTier2Only: Array<[HTMLElement, string]> = [
        [dom.composerCard, 'composer'],
        [takeoverFrame, 'takeover-card'],
        [archivedBanner, 'takeover-card'],
        [overviewHost, 'overview'],
        [menu, 'menu'],
        [submenu, 'menu'],
        [popover, 'popover'],
        [hoverCard, 'popover'],
        [dialog, 'dialog'],
        [scrollBtn, 'floating-button'],
      ];
      for (const [el, role] of expectedTier2Only) {
        const desc = byEl.get(el);
        expect(desc, `missing target descriptor for role=${role}`).toBeDefined();
        expect(desc!.role).toBe(role);
        expect(Boolean(desc!.gpuGlassEligible), `role=${role} MUST NOT be gpuGlassEligible`).toBe(false);
      }

      // Also verify Overview 'cards' layout keeps gpuGlassEligible falsy & mutually excludes outer host
      overviewHost.remove();
      const cardsHost = document.createElement('div');
      cardsHost.setAttribute('data-testid', 'overview-panel-host-sibling');
      const cardsPanel = document.createElement('div');
      cardsPanel.setAttribute('data-testid', 'overview-panel');
      cardsPanel.setAttribute('data-layout', 'cards');
      const ovCard1 = document.createElement('div');
      ovCard1.setAttribute('data-testid', 'overview-panel-overview-card');
      ovCard1.style.borderRadius = '12px';
      const ovCard2 = document.createElement('div');
      ovCard2.setAttribute('data-testid', 'overview-panel-host-header');
      ovCard2.style.borderRadius = '12px';
      cardsPanel.append(ovCard2, ovCard1);
      cardsHost.appendChild(cardsPanel);
      rects!.set(cardsHost, { top: 64, left: 1380, width: 340, height: 500 });
      rects!.set(cardsPanel, { top: 64, left: 1380, width: 340, height: 500 });
      rects!.set(ovCard1, { top: 120, left: 1380, width: 340, height: 180 });
      rects!.set(ovCard2, { top: 64, left: 1380, width: 340, height: 44 });
      document.body.appendChild(cardsHost);

      const cardsModeTargets = host.collectSoftGlassTargets('primary');
      const ovTargets = cardsModeTargets.filter((t) => t.role === 'overview');
      expect(ovTargets.length).toBeGreaterThanOrEqual(2);
      for (const ov of ovTargets) {
        expect(Boolean(ov.gpuGlassEligible), 'overview card MUST NOT be gpuGlassEligible').toBe(false);
      }
      // Mutual exclusion: outer cardsHost is not attached alongside its cards
      expect(ovTargets.some((t) => t.element === cardsHost)).toBe(false);
    });
  });

  // ==========================================================================
  // 2. Primary Tier-1 GPU routing, projection, SmoothHeight & anti-nesting
  // ==========================================================================
  describe('2. Primary Tier-1 GPU routing for in-flow conversation cards & SmoothHeight lockstep', () => {
    it('routes all 4 in-flow conversation card roles to Tier-1 GPU Glass clipped to autoscroll-viewport, translates by -scrollTop across rapid scrolling, and leaves 0 leaf-plates inside viewport', async () => {
      glMock = installFullWebGL2And2DMock();
      const stage = mountStageEl();
      const dom = mountWorkbenchDom(rects!, { top: 46, left: 316, width: 1284, height: 800 });
      const scrollState = attachScrollMetrics(dom.autoScroll, {
        scrollTop: 0,
        scrollHeight: 2000,
        clientHeight: 800,
      });

      const cards = buildFourConversationCards(rects!, scrollState, {
        bubbleTop: 120,
        changedFilesTop: 240,
        artifactTop: 360,
        stepPlanTop: 520,
        left: 460,
      });
      dom.autoScroll.append(cards.userBubble, cards.changedFiles, cards.artifactCard, cards.stepPlan);

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();
      await flushMicrotasks();
      raf!.flushAll();

      // Tier-1 GPU Glass active & properly stacked after Plane 0
      expect(document.documentElement.getAttribute('data-apogee-gpu-glass-active')).toBe('1');
      const gpuCanvas = document.getElementById(GPU_GLASS_CANVAS_ID);
      expect(gpuCanvas).not.toBeNull();
      expect(gpuCanvas!.getAttribute('data-apogee-owned')).toBe('1');
      expect(stage.nextElementSibling).toBe(gpuCanvas);
      expect(document.getElementById(REGION_A_GLASS_ID)).toBeNull();

      // ALL 4 in-flow cards route to Tier-1 GPU Glass
      const allFour: Array<[HTMLElement, string, number, number, number]> = [
        [cards.userBubble, 'user-bubble', cards.unscrolledTops.userBubble, 520, 56],
        [cards.changedFiles, 'changed-files-card', cards.unscrolledTops.changedFiles, 640, 48],
        [cards.artifactCard, 'artifact-card', cards.unscrolledTops.artifactCard, 640, 110],
        [cards.stepPlan, 'step-plan', cards.unscrolledTops.stepPlan, 640, 96],
      ];
      for (const [el, role] of allFour) {
        expect(el.getAttribute('data-apogee-gpu-glass-host'), `${role} must be GPU host`).toBe('1');
        expect(el.getAttribute('data-apogee-gpu-glass-blitted'), `${role} must use in-flow GPU blit`).toBe('1');
        expect(el.getAttribute('data-apogee-glass-role')).toBe(role);
        expect(el.getAttribute('data-apogee-glass-host')).toBeNull();
        expect(el.querySelectorAll(':scope > canvas[data-apogee-gpu-glass-plate="1"][data-apogee-owned="1"]')).toHaveLength(1);
      }

      // Strictly 0 Tier-2 leaf-plates or local point-light canvases inside autoscroll-viewport
      expect(dom.autoScroll.querySelectorAll('[data-apogee-glass-plate="1"]')).toHaveLength(0);
      expect(dom.autoScroll.querySelectorAll('.sg-point-light-local')).toHaveLength(0);

      // Meanwhile Prompt Composer stays Tier-2 SVG leaf-plate (steady-state count = 1)
      expect(dom.composerCard.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(dom.composerCard.getAttribute('data-apogee-gpu-glass-host')).toBeNull();
      expect(dom.composerCard.querySelectorAll(':scope > [data-apogee-glass-plate="1"]')).toHaveLength(1);

      // Verify initial projection (scrollTop = 0): blitted in-flow cards render unclipped full card
      // into their owned `<canvas>` with edgeFade = [0, 0] (autoscroll-viewport's native CSS
      // `mask-image` fades card canvas + DOM text together in 0px lockstep with zero double-fade).
      const fullViewportClip = [0, 0, 1911, 1002];
      for (const [, role, baseTop, width, height] of allFour) {
        const draw = findDrawForCard(glMock.gpuGlassDraws, cards.left, width, height);
        expect(draw, `${role} missing GPU draw at scrollTop=0`).toBeDefined();
        expect(draw!.quadRect[1]).toBeCloseTo(baseTop, 1);
        expect(draw!.clipRect).toEqual(fullViewportClip);
        expect(draw!.edgeFade).toEqual([0, 0]);
      }

      // Rapid scroll steps: verify every card's uQuadRect.y translates accurately by -scrollTop
      const scrollSteps: Array<{ st: number }> = [
        { st: 14 },
        { st: 135 },
        { st: 320 },
        { st: 90 },
      ];
      for (const step of scrollSteps) {
        glMock.clearGpuDraws();
        scrollState.scrollTop = step.st;
        dom.autoScroll.dispatchEvent(new Event('scroll'));
        raf!.flushAll();
        await flushMicrotasks();

        for (const [, role, baseTop, width, height] of allFour) {
          const expectedTop = baseTop - step.st;
          // Skip cards scrolled completely above viewport clip (legitimately culled!)
          if (expectedTop + height <= dom.vpRect.top || expectedTop >= dom.vpRect.top + dom.vpRect.height) {
            continue;
          }
          const draw = findDrawForCard(glMock.gpuGlassDraws, cards.left, width, height);
          expect(draw, `${role} missing GPU draw at scrollTop=${step.st}`).toBeDefined();
          expect(draw!.quadRect[1]).toBeCloseTo(expectedTop, 1);
          expect(draw!.clipRect).toEqual(fullViewportClip);
          expect(draw!.edgeFade).toEqual([0, 0]);
        }
      }

      // Late-inserted card while scrolled at scrollTop=200 must inherit exact unscrolled baseline
      scrollState.scrollTop = 200;
      dom.autoScroll.dispatchEvent(new Event('scroll'));
      raf!.flushAll();

      const lateCard = document.createElement('div');
      lateCard.setAttribute('data-testid', 'artifact-card');
      lateCard.style.borderRadius = '14px';
      lateCard.textContent = 'Late Artifact';
      const lateBaseTop = 620;
      rects!.set(lateCard, () => ({
        top: lateBaseTop - scrollState.scrollTop,
        left: 480,
        width: 580,
        height: 88,
      }));
      glMock.clearGpuDraws();
      dom.autoScroll.appendChild(lateCard);
      await flushMicrotasks();
      raf!.flushAll();

      expect(lateCard.getAttribute('data-apogee-gpu-glass-host')).toBe('1');
      expect(dom.autoScroll.querySelectorAll('[data-apogee-glass-plate="1"]')).toHaveLength(0);
      const lateDrawAt200 = findDrawForCard(glMock.gpuGlassDraws, 480, 580, 88);
      expect(lateDrawAt200).toBeDefined();
      expect(lateDrawAt200!.quadRect[1]).toBeCloseTo(lateBaseTop - 200, 1);

      // Scroll further to 260 -> late card translates accurately by -60
      glMock.clearGpuDraws();
      scrollState.scrollTop = 260;
      dom.autoScroll.dispatchEvent(new Event('scroll'));
      raf!.flushAll();
      const lateDrawAt260 = findDrawForCard(glMock.gpuGlassDraws, 480, 580, 88);
      expect(lateDrawAt260).toBeDefined();
      expect(lateDrawAt260!.quadRect[1]).toBeCloseTo(lateBaseTop - 260, 1);
    });

    it('drives SmoothHeight (data-apogee-smooth-height="1") in lockstep with GPU surface heights when expanding/collapsing changed-files-card, artifact-card, and step-plan with ZERO SVG plates', async () => {
      glMock = installFullWebGL2And2DMock();
      roMock = installControlledResizeObserver();
      waapiMock = installWaapiMock();
      mountStageEl();

      const dom = mountWorkbenchDom(rects!, { top: 46, left: 316, width: 1284, height: 800 });
      const scrollState = attachScrollMetrics(dom.autoScroll, {
        scrollTop: 0,
        scrollHeight: 1600,
        clientHeight: 800,
      });

      const cards = buildFourConversationCards(rects!, scrollState, {
        bubbleTop: 80,
        changedFilesTop: 160,
        artifactTop: 260,
        stepPlanTop: 420,
        left: 460,
      });
      // Give each card distinct width so draw matching is unambiguous across height changes
      cards.sizes.changedFilesSize.width = 610;
      cards.sizes.artifactSize.width = 620;
      cards.sizes.stepPlanSize.width = 630;
      dom.autoScroll.append(cards.userBubble, cards.changedFiles, cards.artifactCard, cards.stepPlan);

      const h = trackHarness({ config: makeDefaultConfig({ theme: { motion: 'precision' } }) });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();
      await flushMicrotasks();
      raf!.flushAll();

      // Seed initial ResizeObserver baseline for all 3 SmoothHeight-enabled inline cards
      roMock.trigger(cards.changedFiles, { borderBoxWidth: 610, borderBoxHeight: 48 });
      roMock.trigger(cards.artifactCard, { borderBoxWidth: 620, borderBoxHeight: 110 });
      roMock.trigger(cards.stepPlan, { borderBoxWidth: 630, borderBoxHeight: 96 });
      raf!.flushAll();
      waapiMock.clear();

      const testCases: Array<{
        name: string;
        el: HTMLElement;
        width: number;
        sizeObj: { width: number; height: number };
        initialH: number;
        midH: number;
        expandedH: number;
      }> = [
        {
          name: 'changed-files-card',
          el: cards.changedFiles,
          width: 610,
          sizeObj: cards.sizes.changedFilesSize,
          initialH: 48,
          midH: 116,
          expandedH: 184,
        },
        {
          name: 'artifact-card',
          el: cards.artifactCard,
          width: 620,
          sizeObj: cards.sizes.artifactSize,
          initialH: 110,
          midH: 168,
          expandedH: 224,
        },
        {
          name: 'step-plan',
          el: cards.stepPlan,
          width: 630,
          sizeObj: cards.sizes.stepPlanSize,
          initialH: 96,
          midH: 148,
          expandedH: 196,
        },
      ];

      const engine = getSharedSoftGlassEngine(document);
      try {
        const initialSvgSurfaceCount = engine.getSurfaceCount();

        for (const tc of testCases) {
          // 1. Expand card (width invariant, height grows)
          tc.sizeObj.height = tc.expandedH;
          roMock.trigger(tc.el, { borderBoxWidth: tc.width, borderBoxHeight: tc.expandedH });

          expect(
            tc.el.getAttribute('data-apogee-smooth-height'),
            `${tc.name} must activate data-apogee-smooth-height="1" on expand`
          ).toBe('1');

          const expandAnims = waapiMock.callsByElement.get(tc.el) ?? [];
          expect(expandAnims.length, `${tc.name} must launch WAAPI SmoothHeight on expand`).toBeGreaterThanOrEqual(1);
          const easing = String(
            (expandAnims.at(-1)!.options as KeyframeAnimationOptions | undefined)?.easing ?? ''
          );
          expect(easing, `${tc.name} must use critically-damped linear() curve`).toContain('linear(');

          // Simulate mid-flight WAAPI frame height -> GPU surface updates smoothly in lockstep
          tc.sizeObj.height = tc.midH;
          glMock.clearGpuDraws();
          raf!.flushNext();
          raf!.flushNext();
          const midDraw = findDrawForCard(glMock.gpuGlassDraws, cards.left, tc.width);
          expect(midDraw, `${tc.name} missing mid-flight GPU draw`).toBeDefined();
          expect(midDraw!.quadRect[3]).toBeCloseTo(tc.midH, 1);

          // Settle WAAPI animation -> GPU surface snaps cleanly to expandedH, attribute clears
          tc.sizeObj.height = tc.expandedH;
          glMock.clearGpuDraws();
          waapiMock.finishAll();
          raf!.flushAll();
          expect(tc.el.getAttribute('data-apogee-smooth-height')).toBeNull();
          const settledExpandDraw = findDrawForCard(glMock.gpuGlassDraws, cards.left, tc.width);
          expect(settledExpandDraw, `${tc.name} missing settled expanded GPU draw`).toBeDefined();
          expect(settledExpandDraw!.quadRect[3]).toBeCloseTo(tc.expandedH, 1);

          // 2. Collapse card back to initialH
          tc.sizeObj.height = tc.initialH;
          roMock.trigger(tc.el, { borderBoxWidth: tc.width, borderBoxHeight: tc.initialH });
          expect(
            tc.el.getAttribute('data-apogee-smooth-height'),
            `${tc.name} must activate data-apogee-smooth-height="1" on collapse`
          ).toBe('1');

          glMock.clearGpuDraws();
          waapiMock.finishAll();
          raf!.flushAll();
          expect(tc.el.getAttribute('data-apogee-smooth-height')).toBeNull();
          const settledCollapseDraw = findDrawForCard(glMock.gpuGlassDraws, cards.left, tc.width);
          expect(settledCollapseDraw, `${tc.name} missing settled collapsed GPU draw`).toBeDefined();
          expect(settledCollapseDraw!.quadRect[3]).toBeCloseTo(tc.initialH, 1);

          // ZERO SVG leaf-plates created anywhere inside autoscroll-viewport!
          expect(dom.autoScroll.querySelectorAll('[data-apogee-glass-plate="1"]')).toHaveLength(0);
          expect(engine.getSurfaceCount()).toBe(initialSvgSurfaceCount);
        }
      } finally {
        releaseSharedSoftGlassEngine(document);
      }
    });

    it('strictly rejects nested inline cards inside another Tier-1 GPU host OR an already-mounted Tier-2 leaf-plate host (both initial and dynamically inserted)', async () => {
      glMock = installFullWebGL2And2DMock();
      mountStageEl();

      const dom = mountWorkbenchDom(rects!, { top: 46, left: 316, width: 1284, height: 800 });
      const scrollState = attachScrollMetrics(dom.autoScroll, {
        scrollTop: 0,
        scrollHeight: 1600,
        clientHeight: 800,
      });

      // Outer valid Tier-1 GPU hosts
      const outerStepPlan = document.createElement('div');
      outerStepPlan.setAttribute('data-testid', 'step-plan');
      outerStepPlan.style.borderRadius = '12px';
      rects!.set(outerStepPlan, { top: 100, left: 460, width: 640, height: 220 });

      const outerBubble = document.createElement('div');
      outerBubble.setAttribute('data-testid', 'user-message-bubble');
      outerBubble.style.borderRadius = '20px';
      rects!.set(outerBubble, { top: 360, left: 460, width: 580, height: 140 });

      // Nested inline cards inside outer Tier-1 GPU hosts (unique widths so we can assert 0 GPU draws!)
      const nestedArtifactInStepPlan = document.createElement('div');
      nestedArtifactInStepPlan.setAttribute('data-testid', 'artifact-card');
      nestedArtifactInStepPlan.style.borderRadius = '12px';
      rects!.set(nestedArtifactInStepPlan, { top: 140, left: 490, width: 311, height: 64 });
      outerStepPlan.appendChild(nestedArtifactInStepPlan);

      const nestedCfInBubble = document.createElement('div');
      nestedCfInBubble.setAttribute('data-testid', 'changed-files-card');
      rects!.set(nestedCfInBubble, { top: 380, left: 490, width: 322, height: 52 });
      outerBubble.appendChild(nestedCfInBubble);

      // Nested inline card inside pre-marked Tier-1 GPU ancestor
      const preGpuAncestor = document.createElement('div');
      preGpuAncestor.setAttribute('data-apogee-gpu-glass-host', '1');
      const nestedStepInPreGpu = document.createElement('div');
      nestedStepInPreGpu.setAttribute('data-testid', 'step-plan');
      rects!.set(nestedStepInPreGpu, { top: 530, left: 490, width: 333, height: 60 });
      preGpuAncestor.appendChild(nestedStepInPreGpu);

      // Outer Tier-2 dialog leaf-plate host (clean at mount, then late-insert nested card inside it)
      const dialog = document.createElement('div');
      dialog.setAttribute('role', 'dialog');
      dialog.className = 'agy-dialog';
      dialog.style.borderRadius = '16px';
      rects!.set(dialog, { top: 200, left: 600, width: 460, height: 240 });

      dom.autoScroll.append(outerStepPlan, outerBubble, preGpuAncestor);
      document.body.appendChild(dialog);
      expect(scrollState.scrollTop).toBe(0);

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();
      await flushMicrotasks();
      raf!.flushAll();

      // Positive controls: outer hosts ARE attached on their expected tiers
      expect(outerStepPlan.getAttribute('data-apogee-gpu-glass-host')).toBe('1');
      expect(outerBubble.getAttribute('data-apogee-gpu-glass-host')).toBe('1');
      expect(dom.composerCard.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(dialog.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');

      // Late dynamic insertion of nested inline cards inside live Tier-1 GPU host & live Tier-2 leaf-plate hosts
      const lateNestedStepPlan = document.createElement('div');
      lateNestedStepPlan.setAttribute('data-testid', 'step-plan');
      rects!.set(lateNestedStepPlan, { top: 180, left: 500, width: 366, height: 48 });

      const lateBubbleInComposer = document.createElement('div');
      lateBubbleInComposer.setAttribute('data-testid', 'user-message-bubble');
      rects!.set(lateBubbleInComposer, { top: 890, left: 500, width: 344, height: 42 });

      const lateCfInDialog = document.createElement('div');
      lateCfInDialog.setAttribute('data-testid', 'changed-files-card');
      rects!.set(lateCfInDialog, { top: 260, left: 620, width: 355, height: 50 });

      glMock.clearGpuDraws();
      outerStepPlan.appendChild(lateNestedStepPlan);
      dom.composerCard.appendChild(lateBubbleInComposer);
      dialog.appendChild(lateCfInDialog);
      await flushMicrotasks();
      raf!.flushAll();

      const allForbiddenNested: Array<[string, HTMLElement, number]> = [
        ['artifact-in-step-plan', nestedArtifactInStepPlan, 311],
        ['changed-files-in-bubble', nestedCfInBubble, 322],
        ['step-in-pre-gpu', nestedStepInPreGpu, 333],
        ['late-bubble-in-composer', lateBubbleInComposer, 344],
        ['late-changed-files-in-dialog', lateCfInDialog, 355],
        ['late-step-in-step-plan', lateNestedStepPlan, 366],
      ];

      for (const [label, el, uniqueWidth] of allForbiddenNested) {
        expect(el.getAttribute('data-apogee-gpu-glass-host'), `${label} MUST NOT be GPU host`).toBeNull();
        expect(el.getAttribute('data-apogee-glass-host'), `${label} MUST NOT be leaf-plate host`).toBeNull();
        expect(
          el.querySelectorAll(':scope > [data-apogee-glass-plate="1"]'),
          `${label} MUST have 0 leaf-plates`
        ).toHaveLength(0);
        const badDraw = glMock.gpuGlassDraws.find((d) => Math.abs(d.quadRect[2] - uniqueWidth) <= 1);
        expect(badDraw, `${label} MUST NOT project into #apogee-gpu-glass-canvas`).toBeUndefined();
      }
    });

    it('enforces outer-wins anti-nesting priority on initial mount when a Tier-1 GPU-eligible inline card sits inside a Tier-2 leaf-plate host (composer / dialog / overview)', async () => {
      glMock = installFullWebGL2And2DMock();
      mountStageEl();

      const dom = mountWorkbenchDom(rects!, { top: 46, left: 316, width: 1284, height: 800 });
      attachScrollMetrics(dom.autoScroll, { scrollTop: 0, scrollHeight: 1600, clientHeight: 800 });

      // Inline card ALREADY present inside composer before theme-optics mounts
      const nestedBubbleInComposer = document.createElement('div');
      nestedBubbleInComposer.setAttribute('data-testid', 'user-message-bubble');
      nestedBubbleInComposer.textContent = 'Quoted snippet inside composer';
      rects!.set(nestedBubbleInComposer, { top: 890, left: 500, width: 344, height: 42 });
      dom.composerCard.appendChild(nestedBubbleInComposer);

      // Inline card ALREADY present inside modal dialog before theme-optics mounts
      const dialog = document.createElement('div');
      dialog.setAttribute('role', 'dialog');
      dialog.className = 'agy-dialog';
      dialog.style.borderRadius = '16px';
      rects!.set(dialog, { top: 200, left: 600, width: 460, height: 240 });
      const nestedCfInDialog = document.createElement('div');
      nestedCfInDialog.setAttribute('data-testid', 'changed-files-card');
      nestedCfInDialog.textContent = 'Nested preview card';
      rects!.set(nestedCfInDialog, { top: 260, left: 620, width: 355, height: 50 });
      dialog.appendChild(nestedCfInDialog);
      document.body.appendChild(dialog);

      // Inline card ALREADY present inside Overview single panel before theme-optics mounts
      const overviewHost = document.createElement('div');
      overviewHost.setAttribute('data-testid', 'overview-panel-host-overlay');
      overviewHost.style.borderRadius = '14px';
      const overviewPanel = document.createElement('div');
      overviewPanel.setAttribute('data-testid', 'overview-panel');
      overviewPanel.setAttribute('data-layout', 'single');
      overviewPanel.style.borderRadius = '14px';
      rects!.set(overviewHost, { top: 64, left: 1380, width: 340, height: 480 });
      rects!.set(overviewPanel, { top: 64, left: 1380, width: 340, height: 480 });
      const nestedArtifactInOverview = document.createElement('div');
      nestedArtifactInOverview.setAttribute('data-testid', 'artifact-card');
      nestedArtifactInOverview.textContent = 'Nested artifact inside overview';
      rects!.set(nestedArtifactInOverview, { top: 140, left: 1400, width: 300, height: 70 });
      overviewPanel.appendChild(nestedArtifactInOverview);
      overviewHost.appendChild(overviewPanel);
      document.body.appendChild(overviewHost);

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();
      await flushMicrotasks();
      raf!.flushAll();

      // Outer Tier-2 surfaces MUST win Soft Glass attachment; inner nested inline cards MUST be rejected!
      const outerViolations: string[] = [];
      for (const [label, outer, inner] of [
        ['composerCard <- user-bubble', dom.composerCard, nestedBubbleInComposer],
        ['dialog <- changed-files-card', dialog, nestedCfInDialog],
        ['overviewHost <- artifact-card', overviewHost, nestedArtifactInOverview],
      ] as const) {
        const outerHost = outer.getAttribute('data-apogee-glass-host');
        const innerGpu = inner.getAttribute('data-apogee-gpu-glass-host');
        const innerLeaf = inner.getAttribute('data-apogee-glass-host');
        if (outerHost !== 'leaf-plate' || innerGpu !== null || innerLeaf !== null) {
          outerViolations.push(
            `${label}: outer.glass-host=${String(outerHost)}, inner.gpu=${String(innerGpu)}, inner.leaf=${String(innerLeaf)}`
          );
        }
      }
      expect(
        outerViolations,
        `Outer Tier-2 hosts must win over nested GPU-eligible inline cards on initial mount: ${outerViolations.join(' | ')}`
      ).toEqual([]);
    });
  });

  // ==========================================================================
  // 3. 100% GPU-composited native conversation top/bottom fade & zero-reflow
  // ==========================================================================
  describe('3. Native compositor conversation top/bottom fade & adversarial zero-reflow mid-scroll proof', () => {
    it('enforces exact non-scrollable, top, progressive 0..28px ramp, mid-scroll, exact-bottom, and short-range native fade states with ZERO child fade attributes', async () => {
      glMock = installFullWebGL2And2DMock();
      mountStageEl();

      const dom = mountWorkbenchDom(rects!, { top: 46, left: 316, width: 1284, height: 800 });
      const scrollState = attachScrollMetrics(dom.autoScroll, {
        scrollTop: 0,
        scrollHeight: 800,
        clientHeight: 800,
      });

      const cards = buildFourConversationCards(rects!, scrollState, {
        bubbleTop: 50, // intentionally straddling top fade band
        changedFilesTop: 220,
        artifactTop: 420,
        stepPlanTop: 810, // intentionally straddling bottom fade band
        left: 460,
      });
      const proseTop = document.createElement('p');
      proseTop.textContent = 'Assistant reply straddling top';
      rects!.set(proseTop, () => ({ top: 40 - scrollState.scrollTop, left: 460, width: 640, height: 48 }));
      const proseBottom = document.createElement('p');
      proseBottom.textContent = 'Assistant reply straddling bottom';
      rects!.set(proseBottom, () => ({ top: 820 - scrollState.scrollTop, left: 460, width: 640, height: 48 }));

      dom.autoScroll.append(
        proseTop,
        cards.userBubble,
        cards.changedFiles,
        cards.artifactCard,
        cards.stepPlan,
        proseBottom
      );

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();
      await flushMicrotasks();
      raf!.flushAll();

      const assertZeroChildFades = (ctx: string) => {
        expect(dom.autoScroll.querySelectorAll('[data-apogee-top-fade]'), `${ctx}: child top-fade`).toHaveLength(0);
        expect(
          dom.autoScroll.querySelectorAll('[data-apogee-bottom-fade]'),
          `${ctx}: child bottom-fade`
        ).toHaveLength(0);
      };

      const scrollAndSync = async (next: Partial<ScrollState>) => {
        if (next.scrollHeight !== undefined) scrollState.scrollHeight = next.scrollHeight;
        if (next.clientHeight !== undefined) scrollState.clientHeight = next.clientHeight;
        if (next.scrollTop !== undefined) scrollState.scrollTop = next.scrollTop;
        glMock!.clearGpuDraws();
        dom.autoScroll.dispatchEvent(new Event('scroll'));
        raf!.flushAll();
        await flushMicrotasks();
      };

      // 1. Non-scrollable (scrollHeight === clientHeight)
      expect(dom.autoScroll.getAttribute('data-apogee-conv-fade-vp')).toBeNull();
      expect(dom.autoScroll.style.getPropertyValue('--apogee-vp-fade-top')).toBe('');
      expect(dom.autoScroll.style.getPropertyValue('--apogee-vp-fade-bottom')).toBe('');
      assertZeroChildFades('non-scrollable equal');

      // Non-scrollable (scrollHeight < clientHeight)
      await scrollAndSync({ scrollHeight: 520, clientHeight: 800, scrollTop: 0 });
      expect(dom.autoScroll.getAttribute('data-apogee-conv-fade-vp')).toBeNull();
      expect(dom.autoScroll.style.getPropertyValue('--apogee-vp-fade-top')).toBe('');
      expect(dom.autoScroll.style.getPropertyValue('--apogee-vp-fade-bottom')).toBe('');
      assertZeroChildFades('non-scrollable shorter');

      // 2. Scrollable at top (scrollTop === 0, remainingBottom = 1200 > 28)
      await scrollAndSync({ scrollHeight: 2000, clientHeight: 800, scrollTop: 0 });
      expect(dom.autoScroll.getAttribute('data-apogee-conv-fade-vp')).toBe('bottom');
      expect(dom.autoScroll.style.getPropertyValue('--apogee-vp-fade-bottom')).toBe('28px');
      expect(dom.autoScroll.style.getPropertyValue('--apogee-vp-fade-top')).toBe('');
      assertZeroChildFades('top');
      const topDraw = findDrawForCard(glMock.gpuGlassDraws, cards.left, 640, 48);
      expect(topDraw?.edgeFade).toEqual([0, 0]);

      // 3. Progressive top ramp inside 0..28px (scrollTop = 10)
      await scrollAndSync({ scrollTop: 10 });
      expect(dom.autoScroll.getAttribute('data-apogee-conv-fade-vp')).toBe('both');
      expect(dom.autoScroll.style.getPropertyValue('--apogee-vp-fade-top')).toBe('10px');
      expect(dom.autoScroll.style.getPropertyValue('--apogee-vp-fade-bottom')).toBe('28px');
      assertZeroChildFades('progressive top ramp 10px');
      const rampTopDraw = findDrawForCard(glMock.gpuGlassDraws, cards.left, 640, 48);
      expect(rampTopDraw?.edgeFade).toEqual([0, 0]);

      // 4. Mid-scroll (scrollTop = 250, remainingBottom = 950 > 28)
      await scrollAndSync({ scrollTop: 250 });
      expect(dom.autoScroll.getAttribute('data-apogee-conv-fade-vp')).toBe('both');
      expect(dom.autoScroll.style.getPropertyValue('--apogee-vp-fade-top')).toBe('28px');
      expect(dom.autoScroll.style.getPropertyValue('--apogee-vp-fade-bottom')).toBe('28px');
      assertZeroChildFades('mid-scroll');
      const midDraw = findDrawForCard(glMock.gpuGlassDraws, cards.left, 640, 110);
      expect(midDraw?.edgeFade).toEqual([0, 0]);

      // 5. Progressive bottom ramp inside 0..28px (remainingBottom = 12 -> scrollTop = 1188)
      // Place a card visible near bottom so we can verify blitted GPU draw suppresses double-fade
      const bottomCard = document.createElement('div');
      bottomCard.setAttribute('data-testid', 'artifact-card');
      bottomCard.style.borderRadius = '12px';
      rects!.set(bottomCard, () => ({
        top: 1500 - scrollState.scrollTop,
        left: 460,
        width: 590,
        height: 90,
      }));
      dom.autoScroll.appendChild(bottomCard);
      await flushMicrotasks();
      raf!.flushAll();

      await scrollAndSync({ scrollTop: 1188 });
      expect(dom.autoScroll.getAttribute('data-apogee-conv-fade-vp')).toBe('both');
      expect(dom.autoScroll.style.getPropertyValue('--apogee-vp-fade-top')).toBe('28px');
      expect(dom.autoScroll.style.getPropertyValue('--apogee-vp-fade-bottom')).toBe('12px');
      assertZeroChildFades('progressive bottom ramp 12px');
      const rampBottomDraw = findDrawForCard(glMock.gpuGlassDraws, 460, 590, 90);
      expect(rampBottomDraw?.edgeFade).toEqual([0, 0]);

      // 6a. Exact bottom (remainingBottom === 0 -> scrollTop = 1200)
      await scrollAndSync({ scrollTop: 1200 });
      expect(dom.autoScroll.getAttribute('data-apogee-conv-fade-vp')).toBe('top');
      expect(dom.autoScroll.style.getPropertyValue('--apogee-vp-fade-top')).toBe('28px');
      expect(dom.autoScroll.style.getPropertyValue('--apogee-vp-fade-bottom')).toBe('');
      assertZeroChildFades('exact bottom 0');
      const exactBottomDraw = findDrawForCard(glMock.gpuGlassDraws, 460, 590, 90);
      expect(exactBottomDraw?.edgeFade).toEqual([0, 0]);

      // 6b. Sub-pixel bottom threshold (remainingBottom = 0.4 <= 0.5 -> scrollTop = 1199.6)
      await scrollAndSync({ scrollTop: 1199.6 });
      expect(dom.autoScroll.getAttribute('data-apogee-conv-fade-vp')).toBe('top');
      expect(dom.autoScroll.style.getPropertyValue('--apogee-vp-fade-bottom')).toBe('');
      assertZeroChildFades('sub-pixel bottom 0.4px');

      // 7. Short scrollable range (maxScroll = 20px, scrollTop = 8 -> top 8px, bottom 12px)
      await scrollAndSync({ scrollHeight: 820, clientHeight: 800, scrollTop: 8 });
      expect(dom.autoScroll.getAttribute('data-apogee-conv-fade-vp')).toBe('both');
      expect(dom.autoScroll.style.getPropertyValue('--apogee-vp-fade-top')).toBe('8px');
      expect(dom.autoScroll.style.getPropertyValue('--apogee-vp-fade-bottom')).toBe('12px');
      assertZeroChildFades('short simultaneous ramp');
    });

    it('PROVES strictly 0 getBoundingClientRect() calls and strictly 0 vp attribute/style mutations across 30 consecutive mid-scroll events while GPU draw uQuadRect.y tracks every delta accurately', async () => {
      glMock = installFullWebGL2And2DMock();
      mountStageEl();

      const dom = mountWorkbenchDom(rects!, { top: 46, left: 316, width: 1284, height: 800 });
      const scrollState = attachScrollMetrics(dom.autoScroll, {
        scrollTop: 0,
        scrollHeight: 2000,
        clientHeight: 800,
      });

      // Place all 4 cards so they remain inside viewport [46..846] across ALL 30 scrollTop values (120..700):
      // e.g. baseTop=740 -> y=620 at st=120 and y=40 (bottom=96) at st=700;
      //      baseTop=890 -> y=770 (bottom=866 straddling bottom) at st=120 and y=190 at st=700!
      const cards = buildFourConversationCards(rects!, scrollState, {
        bubbleTop: 740,
        changedFilesTop: 790,
        artifactTop: 840,
        stepPlanTop: 890,
        left: 460,
      });
      cards.sizes.bubbleSize.width = 510;
      cards.sizes.bubbleSize.height = 44;
      cards.sizes.changedFilesSize.width = 610;
      cards.sizes.changedFilesSize.height = 44;
      cards.sizes.artifactSize.width = 620;
      cards.sizes.artifactSize.height = 44;
      cards.sizes.stepPlanSize.width = 630;
      cards.sizes.stepPlanSize.height = 44;
      dom.autoScroll.append(cards.userBubble, cards.changedFiles, cards.artifactCard, cards.stepPlan);

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();
      await flushMicrotasks();
      raf!.flushAll();

      // Prime viewport into settled mid-scroll state ('both', 28px / 28px) at scrollTop = 100
      scrollState.scrollTop = 100;
      dom.autoScroll.dispatchEvent(new Event('scroll'));
      raf!.flushAll();
      await flushMicrotasks();

      expect(dom.autoScroll.getAttribute('data-apogee-conv-fade-vp')).toBe('both');
      expect(dom.autoScroll.style.getPropertyValue('--apogee-vp-fade-top')).toBe('28px');
      expect(dom.autoScroll.style.getPropertyValue('--apogee-vp-fade-bottom')).toBe('28px');

      // Install strict adversarial spies AFTER settling into mid-scroll
      rects!.clearCount();
      const gbcrSpy = vi.spyOn(Element.prototype, 'getBoundingClientRect');
      const setAttrSpy = vi.spyOn(dom.autoScroll, 'setAttribute');
      const removeAttrSpy = vi.spyOn(dom.autoScroll, 'removeAttribute');
      const setPropSpy = vi.spyOn(dom.autoScroll.style, 'setProperty');
      const removePropSpy = vi.spyOn(dom.autoScroll.style, 'removeProperty');

      const trackedCards: Array<{ name: string; width: number; height: number; baseTop: number }> = [
        { name: 'user-bubble', width: 510, height: 44, baseTop: 740 },
        { name: 'changed-files-card', width: 610, height: 44, baseTop: 790 },
        { name: 'artifact-card', width: 620, height: 44, baseTop: 840 },
        { name: 'step-plan', width: 630, height: 44, baseTop: 890 },
      ];

      // 30 consecutive mid-scroll events: 120, 140, 160, ..., 700
      let stepCount = 0;
      for (let st = 120; st <= 700; st += 20) {
        stepCount += 1;
        glMock.clearGpuDraws();
        scrollState.scrollTop = st;
        dom.autoScroll.dispatchEvent(new Event('scroll'));
        raf!.flushAll();

        // Every single card must project with exact -scrollTop translation on every step
        for (const c of trackedCards) {
          const draw = findDrawForCard(glMock.gpuGlassDraws, cards.left, c.width, c.height);
          expect(draw, `${c.name} missing GPU draw at scrollTop=${st}`).toBeDefined();
          expect(draw!.quadRect[1], `${c.name} y-offset at scrollTop=${st}`).toBeCloseTo(
            c.baseTop - st,
            1
          );
          expect(draw!.edgeFade).toEqual([0, 0]);
        }
      }

      expect(stepCount).toBe(30);
      expect(gbcrSpy, 'ZERO getBoundingClientRect() calls allowed during mid-scroll').toHaveBeenCalledTimes(0);
      expect(rects!.getCallCount(), 'ZERO raw layout reads allowed during mid-scroll').toBe(0);
      expect(setAttrSpy, 'ZERO vp.setAttribute() mutations allowed mid-scroll').toHaveBeenCalledTimes(0);
      expect(removeAttrSpy, 'ZERO vp.removeAttribute() mutations allowed mid-scroll').toHaveBeenCalledTimes(0);
      expect(setPropSpy, 'ZERO vp.style.setProperty() mutations allowed mid-scroll').toHaveBeenCalledTimes(0);
      expect(removePropSpy, 'ZERO vp.style.removeProperty() mutations allowed mid-scroll').toHaveBeenCalledTimes(0);
    });

    it('isolates multiple autoscroll-viewports independently and reverts ONLY a viewport containing a Tier-2 leaf-plate to child-forwarding fade (preventing Backdrop-Root blinding)', async () => {
      glMock = installFullWebGL2And2DMock();
      mountStageEl();

      const dom = mountWorkbenchDom(rects!, { top: 46, left: 316, width: 700, height: 800 });
      const vp1State = attachScrollMetrics(dom.autoScroll, {
        scrollTop: 0,
        scrollHeight: 2000,
        clientHeight: 800,
      });

      const vp1Card = document.createElement('div');
      vp1Card.setAttribute('data-testid', 'user-message-bubble');
      vp1Card.style.borderRadius = '20px';
      vp1Card.textContent = 'Main conversation card';
      rects!.set(vp1Card, () => ({ top: 260 - vp1State.scrollTop, left: 360, width: 410, height: 56 }));
      dom.autoScroll.appendChild(vp1Card);

      // Second side-panel conversation viewport
      const sidePanelBody = document.createElement('div');
      sidePanelBody.setAttribute('data-side-panel-body', 'true');
      rects!.set(sidePanelBody, { top: 46, left: 1020, width: 620, height: 800 });

      const vp2 = document.createElement('div');
      vp2.setAttribute('data-testid', 'autoscroll-viewport');
      rects!.set(vp2, { top: 46, left: 1020, width: 620, height: 800 });
      const vp2State = attachScrollMetrics(vp2, {
        scrollTop: 0,
        scrollHeight: 1800,
        clientHeight: 800,
      });

      const vp2Card = document.createElement('div');
      vp2Card.setAttribute('data-testid', 'artifact-card');
      vp2Card.style.borderRadius = '12px';
      vp2Card.textContent = 'Side panel artifact';
      rects!.set(vp2Card, () => ({ top: 300 - vp2State.scrollTop, left: 1060, width: 420, height: 96 }));

      const vp2TopProse = document.createElement('p');
      vp2TopProse.textContent = 'Side panel top straddling text';
      rects!.set(vp2TopProse, () => ({ top: 52, left: 1060, width: 420, height: 48 }));

      const vp2BottomProse = document.createElement('p');
      vp2BottomProse.textContent = 'Side panel bottom straddling text';
      rects!.set(vp2BottomProse, () => ({ top: 820, left: 1060, width: 420, height: 48 }));

      vp2.append(vp2TopProse, vp2Card, vp2BottomProse);
      sidePanelBody.appendChild(vp2);
      dom.sheet.appendChild(sidePanelBody);

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();
      await flushMicrotasks();
      raf!.flushAll();

      // Both viewports start at top -> 'bottom'
      expect(dom.autoScroll.getAttribute('data-apogee-conv-fade-vp')).toBe('bottom');
      expect(vp2.getAttribute('data-apogee-conv-fade-vp')).toBe('bottom');

      // Scroll ONLY vp1 to mid-scroll -> vp2 MUST remain untouched at 'bottom' with unchanged y
      glMock.clearGpuDraws();
      vp1State.scrollTop = 180;
      dom.autoScroll.dispatchEvent(new Event('scroll'));
      raf!.flushAll();

      expect(dom.autoScroll.getAttribute('data-apogee-conv-fade-vp')).toBe('both');
      expect(vp2.getAttribute('data-apogee-conv-fade-vp')).toBe('bottom');
      const vp1Draw = findDrawForCard(glMock.gpuGlassDraws, 360, 410, 56);
      const vp2Draw = findDrawForCard(glMock.gpuGlassDraws, 1060, 420, 96);
      expect(vp1Draw?.quadRect[1]).toBeCloseTo(260 - 180, 1);
      expect(vp2Draw?.quadRect[1]).toBeCloseTo(300, 1);

      // Scroll vp2 to mid-scroll (scrollTop = 200) -> vp2 becomes 'both', vp1 unaffected
      glMock.clearGpuDraws();
      vp2State.scrollTop = 200;
      vp2.dispatchEvent(new Event('scroll'));
      raf!.flushAll();
      expect(vp2.getAttribute('data-apogee-conv-fade-vp')).toBe('both');
      expect(dom.autoScroll.getAttribute('data-apogee-conv-fade-vp')).toBe('both');

      // Mount a Tier-2 leaf-plate surface (archived-chat-banner) INSIDE vp2
      const tier2InVp2 = document.createElement('div');
      tier2InVp2.setAttribute('data-testid', 'archived-chat-banner');
      tier2InVp2.style.borderRadius = '14px';
      tier2InVp2.textContent = 'Inline archived banner';
      rects!.set(tier2InVp2, { top: 440, left: 1060, width: 420, height: 52 });
      vp2.appendChild(tier2InVp2);
      await flushMicrotasks();
      raf!.flushAll();
      vp2.dispatchEvent(new Event('scroll'));
      raf!.flushAll();
      await flushMicrotasks();

      // Tier-2 surface attached as leaf-plate inside vp2
      expect(tier2InVp2.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      const tier2Plate = tier2InVp2.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
      expect(tier2Plate).not.toBeNull();

      // vp2 MUST drop native mask-image (preventing Backdrop Root!) and revert to child-forwarding fade
      expect(vp2.getAttribute('data-apogee-conv-fade-vp')).toBeNull();
      expect(vp2.style.getPropertyValue('--apogee-vp-fade-top')).toBe('');
      expect(vp2.style.getPropertyValue('--apogee-vp-fade-bottom')).toBe('');
      expect(vp2TopProse.getAttribute('data-apogee-top-fade')).toBe('1');
      expect(vp2BottomProse.getAttribute('data-apogee-bottom-fade')).toBe('1');
      assertNoMaskOnLeafPlateOrAncestors(tier2Plate!, 'tier2-inside-vp2');

      // Meanwhile vp1 (pure Tier-1 GPU) MUST keep its native compositor fade untouched!
      expect(dom.autoScroll.getAttribute('data-apogee-conv-fade-vp')).toBe('both');
      expect(dom.autoScroll.style.getPropertyValue('--apogee-vp-fade-top')).toBe('28px');
      expect(dom.autoScroll.style.getPropertyValue('--apogee-vp-fade-bottom')).toBe('28px');
      expect(dom.autoScroll.querySelectorAll('[data-apogee-top-fade],[data-apogee-bottom-fade]')).toHaveLength(0);

      // Removing the Tier-2 leaf-plate from vp2 restores native compositor fade on vp2 cleanly
      tier2InVp2.remove();
      await flushMicrotasks();
      raf!.flushAll();
      vp2.dispatchEvent(new Event('scroll'));
      raf!.flushAll();
      await flushMicrotasks();

      expect(vp2.getAttribute('data-apogee-conv-fade-vp')).toBe('both');
      expect(vp2.style.getPropertyValue('--apogee-vp-fade-top')).toBe('28px');
      expect(vp2.style.getPropertyValue('--apogee-vp-fade-bottom')).toBe('28px');
      expect(vp2.querySelectorAll('[data-apogee-top-fade],[data-apogee-bottom-fade]')).toHaveLength(0);
    });
  });

  // ==========================================================================
  // 4. webglcontextlost -> fallback -> webglcontextrestored & zero-residue
  // ==========================================================================
  describe('4. webglcontextlost -> Tier-2 SVG fallback -> webglcontextrestored round-trip & zero-residue teardown', () => {
    it('falls back cleanly to Tier-2 tight-bounds displacement SVG leaf-plates + child fades on webglcontextlost, and restores Tier-1 GPU Glass + native viewport fade on webglcontextrestored', async () => {
      glMock = installFullWebGL2And2DMock();
      mountStageEl();

      const dom = mountWorkbenchDom(rects!, { top: 46, left: 316, width: 1284, height: 800 });
      const scrollState = attachScrollMetrics(dom.autoScroll, {
        scrollTop: 200,
        scrollHeight: 2000,
        clientHeight: 800,
      });

      // Position cards inside viewport (accounting for scrollTop = 200) and include straddling top/bottom content
      const cards = buildFourConversationCards(rects!, scrollState, {
        bubbleTop: 254, // viewport y = 54 (straddles top 46..74 fade band!)
        changedFilesTop: 420, // viewport y = 220
        artifactTop: 540, // viewport y = 340
        stepPlanTop: 1010, // viewport y = 810 (straddles bottom 818..846 fade band!)
        left: 460,
      });
      // Use exact integer/ceiling-aligned dimensions so CSSOM offsetWidth and gBCR agree on tight-bounds
      cards.sizes.bubbleSize.width = 510;
      cards.sizes.bubbleSize.height = 56;
      cards.sizes.changedFilesSize.width = 610;
      cards.sizes.changedFilesSize.height = 48;
      cards.sizes.artifactSize.width = 620;
      cards.sizes.artifactSize.height = 110;
      cards.sizes.stepPlanSize.width = 630;
      cards.sizes.stepPlanSize.height = 96;

      const topProse = document.createElement('p');
      topProse.textContent = 'Straddling top text';
      rects!.set(topProse, { top: 50, left: 460, width: 640, height: 40 });

      const bottomProse = document.createElement('p');
      bottomProse.textContent = 'Straddling bottom text';
      rects!.set(bottomProse, { top: 822, left: 460, width: 640, height: 40 });

      dom.autoScroll.append(
        topProse,
        cards.userBubble,
        cards.changedFiles,
        cards.artifactCard,
        cards.stepPlan,
        bottomProse
      );

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();
      await flushMicrotasks();
      raf!.flushAll();

      // --- Phase A: Verify initial Tier-1 GPU active state ---
      expect(document.documentElement.getAttribute('data-apogee-gpu-glass-active')).toBe('1');
      expect(dom.autoScroll.getAttribute('data-apogee-conv-fade-vp')).toBe('both');
      expect(dom.autoScroll.querySelectorAll('[data-apogee-glass-plate="1"]')).toHaveLength(0);
      expect(dom.autoScroll.querySelectorAll('[data-apogee-top-fade],[data-apogee-bottom-fade]')).toHaveLength(0);

      const gpuCanvas = document.getElementById(GPU_GLASS_CANVAS_ID)!;
      expect(gpuCanvas).not.toBeNull();

      // --- Phase B: Dispatch webglcontextlost ---
      glMock.setGpuContextLost(true);
      const lostEv = new Event('webglcontextlost', { cancelable: true });
      gpuCanvas.dispatchEvent(lostEv);
      raf!.flushAll();
      await flushMicrotasks();
      raf!.flushAll();

      expect(lostEv.defaultPrevented).toBe(true);
      expect(document.documentElement.getAttribute('data-apogee-gpu-glass-active')).toBeNull();
      expect(dom.autoScroll.getAttribute('data-apogee-conv-fade-vp')).toBeNull();
      expect(dom.autoScroll.style.getPropertyValue('--apogee-vp-fade-top')).toBe('');
      expect(dom.autoScroll.style.getPropertyValue('--apogee-vp-fade-bottom')).toBe('');

      // All 4 inline card roles MUST seamlessly migrate to Tier-2 tight-bounds 'displacement' SVG leaf-plates
      const fallbackTargets: Array<[string, HTMLElement, number, number]> = [
        ['user-bubble', cards.userBubble, 510, 56],
        ['changed-files-card', cards.changedFiles, 610, 48],
        ['artifact-card', cards.artifactCard, 620, 110],
        ['step-plan', cards.stepPlan, 630, 96],
      ];

      const primitiveBudgetViolations: string[] = [];
      for (const [role, el, rawW, rawH] of fallbackTargets) {
        expect(el.getAttribute('data-apogee-gpu-glass-host'), `${role} gpu attr cleared`).toBeNull();
        expect(el.getAttribute('data-apogee-glass-host'), `${role} migrated to leaf-plate`).toBe('leaf-plate');
        const plate = el.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
        expect(plate, `${role} missing fallback leaf-plate`).not.toBeNull();
        expect(plate!.getAttribute('data-apogee-glass-attached')).toBe('1');
        assertNoMaskOnLeafPlateOrAncestors(plate!, `fallback-${role}`);

        // Inspect live tight-bounds 'displacement' SVG <filter>
        const filterEl = getSvgFilterForPlate(plate!, document);
        expect(filterEl, `${role} missing live SVG <filter>`).not.toBeNull();
        expect(filterEl!.getAttribute('filterUnits')).toBe('userSpaceOnUse');
        expect(Number(filterEl!.getAttribute('x'))).toBe(0);
        expect(Number(filterEl!.getAttribute('y'))).toBe(0);
        expect(Number(filterEl!.getAttribute('width'))).toBe(Math.ceil(rawW));
        expect(Number(filterEl!.getAttribute('height'))).toBe(Math.ceil(rawH));
        expect(countFilterPrimitivesByTag(filterEl!, 'fegaussianblur'), `${role} exact 4 blurs`).toBe(4);
        expect(
          countFilterPrimitivesByTag(filterEl!, 'fedisplacementmap'),
          `${role} uses displacement refraction`
        ).toBeGreaterThanOrEqual(1);
        expect(
          countFilterPrimitivesByTag(filterEl!, 'feoffset'),
          `${role} has 0 8-octant feOffset nodes`
        ).toBe(0);
        if (filterEl!.children.length > 84) {
          primitiveBudgetViolations.push(`${role}=${filterEl!.children.length}`);
        }
      }

      // Child-forwarding fades MUST activate on straddling content without touching leaf-plate hosts/ancestors
      expect(topProse.getAttribute('data-apogee-top-fade')).toBe('1');
      expect(bottomProse.getAttribute('data-apogee-bottom-fade')).toBe('1');
      expect(cards.userBubble.getAttribute('data-apogee-top-fade')).toBeNull();
      expect(cards.stepPlan.getAttribute('data-apogee-bottom-fade')).toBeNull();

      // --- Phase C: Dispatch webglcontextrestored ---
      glMock.clearGpuDraws();
      glMock.setGpuContextLost(false);
      gpuCanvas.dispatchEvent(new Event('webglcontextrestored'));
      raf!.flushAll();
      await flushMicrotasks();
      raf!.flushAll();

      expect(document.documentElement.getAttribute('data-apogee-gpu-glass-active')).toBe('1');
      expect(dom.autoScroll.getAttribute('data-apogee-conv-fade-vp')).toBe('both');
      expect(dom.autoScroll.style.getPropertyValue('--apogee-vp-fade-top')).toBe('28px');
      expect(dom.autoScroll.style.getPropertyValue('--apogee-vp-fade-bottom')).toBe('28px');

      // All 4 inline cards migrated back to Tier-1 GPU Glass
      for (const [role, el] of fallbackTargets) {
        expect(el.getAttribute('data-apogee-gpu-glass-host'), `${role} restored to GPU`).toBe('1');
        expect(el.getAttribute('data-apogee-glass-host'), `${role} leaf-plate attr cleared`).toBeNull();
      }
      expect(dom.autoScroll.querySelectorAll('[data-apogee-glass-plate="1"]')).toHaveLength(0);
      expect(dom.autoScroll.querySelectorAll('[data-apogee-top-fade]')).toHaveLength(0);
      expect(dom.autoScroll.querySelectorAll('[data-apogee-bottom-fade]')).toHaveLength(0);
      expect(topProse.style.getPropertyValue('--apogee-top-fade-start')).toBe('');
      expect(bottomProse.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('');

      // GPU compositor actively draws all 4 cards again
      expect(glMock.gpuGlassDraws.length).toBeGreaterThanOrEqual(4);
      expect(glMock.getImageDataCalls()).toBe(0);

      // Enforce Tier-2 fallback parametric primitive budget (<= 84 primitives per 9-slice rect-2d filter, 4 blurs, 0 feOffset)
      expect(
        primitiveBudgetViolations,
        `Tier-2 fallback 'displacement' SVG filters exceeded <= 84 primitives budget: ${primitiveBudgetViolations.join(', ')}`
      ).toEqual([]);
    });

    it('leaves strictly zero residue when switching stage to { kind: "none" } AND when calling ac.abort()', async () => {
      glMock = installFullWebGL2And2DMock();
      const dom = mountWorkbenchDom(rects!, { top: 46, left: 316, width: 1284, height: 800 });
      const scrollState = attachScrollMetrics(dom.autoScroll, {
        scrollTop: 220,
        scrollHeight: 2000,
        clientHeight: 800,
      });

      const cards = buildFourConversationCards(rects!, scrollState, {
        bubbleTop: 320,
        changedFilesTop: 420,
        artifactTop: 520,
        stepPlanTop: 680,
      });
      dom.autoScroll.append(cards.userBubble, cards.changedFiles, cards.artifactCard, cards.stepPlan);

      const activeCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } });
      const h = trackHarness({ config: activeCfg });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();
      await flushMicrotasks();
      raf!.flushAll();

      // Confirm active before teardown
      expect(document.documentElement.getAttribute('data-apogee-gpu-glass-active')).toBe('1');
      expect(dom.autoScroll.getAttribute('data-apogee-conv-fade-vp')).toBe('both');
      expect(cards.userBubble.getAttribute('data-apogee-gpu-glass-host')).toBe('1');

      const assertZeroStageAndGpuResidue = (label: string, allowThemeStyles: boolean) => {
        expect(
          document.documentElement.getAttribute('data-apogee-gpu-glass-active'),
          `${label}: gpu-glass-active`
        ).toBeNull();
        expect(
          dom.autoScroll.getAttribute('data-apogee-conv-fade-vp'),
          `${label}: conv-fade-vp`
        ).toBeNull();
        expect(
          dom.autoScroll.style.getPropertyValue('--apogee-vp-fade-top'),
          `${label}: --apogee-vp-fade-top`
        ).toBe('');
        expect(
          dom.autoScroll.style.getPropertyValue('--apogee-vp-fade-bottom'),
          `${label}: --apogee-vp-fade-bottom`
        ).toBe('');
        expect(
          document.querySelectorAll('[data-apogee-gpu-glass-host]'),
          `${label}: gpu-glass-host`
        ).toHaveLength(0);
        expect(
          document.querySelectorAll('[data-apogee-glass-host]'),
          `${label}: glass-host`
        ).toHaveLength(0);
        expect(
          document.querySelectorAll('[data-apogee-glass-plate]'),
          `${label}: glass-plate`
        ).toHaveLength(0);
        expect(
          document.querySelectorAll('[data-apogee-top-fade],[data-apogee-bottom-fade]'),
          `${label}: child fades`
        ).toHaveLength(0);
        expect(
          document.querySelectorAll(
            allowThemeStyles ? '[data-apogee-owned="1"]:not(style)' : '[data-apogee-owned="1"]'
          ),
          `${label}: data-apogee-owned`
        ).toHaveLength(0);
        expect(document.getElementById(GPU_GLASS_CANVAS_ID), `${label}: gpu canvas`).toBeNull();
        expect(document.getElementById(REGION_A_GLASS_ID), `${label}: region A`).toBeNull();
        expect(getSharedSoftGlassRefCount(document), `${label}: shared engine refCount`).toBe(0);
      };

      // 1. Switch stage to { kind: 'none' } -> strictly zero stage/glass/fade/owned residue (only theme CSS <style> stays)
      const noneCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } });
      h.setConfig(noneCfg);
      themeOpticsPlugin.onConfig?.(noneCfg);
      raf!.flushAll();
      await flushMicrotasks();
      raf!.flushAll();
      assertZeroStageAndGpuResidue('stage-none', true);

      // 2. Re-enable stage to verify clean revival, then call ac.abort() -> strictly zero residue (including <style>)
      h.setConfig(activeCfg);
      themeOpticsPlugin.onConfig?.(activeCfg);
      raf!.flushAll();
      await flushMicrotasks();
      raf!.flushAll();
      expect(document.documentElement.getAttribute('data-apogee-gpu-glass-active')).toBe('1');
      expect(dom.autoScroll.getAttribute('data-apogee-conv-fade-vp')).toBe('both');

      ac.abort();
      raf!.flushAll();
      await flushMicrotasks();
      assertZeroStageAndGpuResidue('ac-abort', false);

      // On abort, also verify zero data-apogee-* attributes anywhere in the entire DOM
      const remainingApogeeAttrs: string[] = [];
      for (const el of [document.documentElement, ...Array.from(document.querySelectorAll('*'))]) {
        for (const attr of Array.from(el.attributes)) {
          if (attr.name.startsWith('data-apogee-')) {
            remainingApogeeAttrs.push(`${el.tagName}.${attr.name}=${attr.value}`);
          }
        }
      }
      expect(remainingApogeeAttrs).toEqual([]);
      expect(glMock.getImageDataCalls()).toBe(0);
    });
  });

  // ==========================================================================
  // 5. CSS & LightningCSS minification invariants (theme.css)
  // ==========================================================================
  describe('5. theme.css raw & LightningCSS-minified invariants', () => {
    it('preserves native gpu-glass conversation fade rules (top/bottom/both) and changed-files-card GPU border/divider rules with ZERO forbidden properties/selectors', () => {
      const rawNoComments = stripCssComments(REAL_THEME_CSS);
      const minified = new TextDecoder().decode(
        lightningTransform({
          filename: 'theme.css',
          code: Buffer.from(REAL_THEME_CSS, 'utf8'),
          minify: true,
        }).code
      );

      for (const [label, css] of [
        ['raw', rawNoComments],
        ['lightningcss-minified', minified],
      ] as const) {
        // Hard bans
        expect(css, `${label}: zero -webkit-mask-image`).not.toMatch(/-webkit-mask-image/i);
        expect(css, `${label}: zero -webkit-backdrop-filter`).not.toMatch(/-webkit-backdrop-filter/i);
        expect(css, `${label}: zero raw data-testid=`).not.toMatch(/data-testid\s*=/i);
        expect(css, `${label}: zero raw .agy-`).not.toMatch(/(?:^|[^\w-])\.agy-/);
        expect(css, `${label}: zero border-radius`).not.toMatch(/border-radius\s*:/i);

        const blocks = extractCssRuleBlocks(css);

        // Locate backdrop-unlock index to prove native gpu-glass fade rules come AFTER it
        const unlockIdx = blocks.findIndex(
          (b) =>
            /\[data-apogee-backdrop-unlock\s*=\s*['"]?1['"]?\]/.test(b.selector) &&
            /mask-image\s*:\s*none\s*!important/i.test(b.body)
        );
        expect(unlockIdx, `${label}: missing [data-apogee-backdrop-unlock='1'] rule`).toBeGreaterThanOrEqual(0);

        // Native [data-apogee-gpu-glass-active='1'] rules for top, bottom, both
        for (const mode of ['top', 'bottom', 'both'] as const) {
          const idx = blocks.findIndex(
            (b) =>
              /data-apogee-active\s*=\s*['"]?1['"]?/.test(b.selector) &&
              /data-apogee-stage-active\s*=\s*['"]?1['"]?/.test(b.selector) &&
              /data-apogee-gpu-glass-active\s*=\s*['"]?1['"]?/.test(b.selector) &&
              new RegExp(`\\[data-apogee-conv-fade-vp\\s*=\\s*['"]?${mode}['"]?\\]`).test(b.selector)
          );
          expect(idx, `${label}: missing native gpu-glass conv-fade-vp="${mode}" rule`).toBeGreaterThan(
            unlockIdx
          );
          const body = blocks[idx].body;
          expect(body, `${label}: conv-fade-vp="${mode}" must set mask-image !important`).toMatch(
            /mask-image\s*:\s*linear-gradient\([\s\S]*?\)\s*!important/i
          );
          if (mode === 'top' || mode === 'both') {
            expect(body, `${label}: conv-fade-vp="${mode}" must reference --apogee-vp-fade-top`).toContain(
              '--apogee-vp-fade-top'
            );
          }
          if (mode === 'bottom' || mode === 'both') {
            expect(body, `${label}: conv-fade-vp="${mode}" must reference --apogee-vp-fade-bottom`).toContain(
              '--apogee-vp-fade-bottom'
            );
          }
        }

        // changed-files-card[data-apogee-gpu-glass-host='1'] outer border strip & expanded internal divider
        const cfBorderRule = blocks.find(
          (b) =>
            /\[data-apogee-glass-role\s*=\s*['"]?changed-files-card['"]?\]\[data-apogee-gpu-glass-host\s*=\s*['"]?1['"]?\]/.test(
              b.selector
            ) &&
            /border-color\s*:\s*(?:transparent|#0000)\s*!important/i.test(b.body) &&
            !/border-top\s*:/i.test(b.body)
        );
        expect(
          cfBorderRule,
          `${label}: missing changed-files-card[data-apogee-gpu-glass-host='1'] outer border clearing rule`
        ).toBeDefined();

        const cfDividerRule = blocks.find(
          (b) =>
            /\[data-apogee-glass-role\s*=\s*['"]?changed-files-card['"]?\]\[data-apogee-gpu-glass-host\s*=\s*['"]?1['"]?\]/.test(
              b.selector
            ) && /border-top\s*:\s*1px\s+solid\s+var\(--apogee-hairline\)\s*!important/i.test(b.body)
        );
        expect(
          cfDividerRule,
          `${label}: missing changed-files-card[data-apogee-gpu-glass-host='1'] internal top divider rule`
        ).toBeDefined();
      }
    });
  });

  // ==========================================================================
  // 6. Console .ap-rail 9-slice parametric bipartite 180Hz contract
  // ==========================================================================
  describe('6. Console .ap-rail 9-slice parametric bipartite SVG contract', () => {
    it('attaches a tight-bounds [0, 0, ceilW, ceilH] parametric 9-slice bipartite displacement SVG filter inside ShadowRoot <defs> (<= 76 primitives, 4 blurs, 0 feOffset, 0 full-panel feImage) and leaves 0 residue on abort()', () => {
      glMock = installFullWebGL2And2DMock();

      // Provide realistic dimensions for the Console drawer & its glass plate inside ShadowRoot
      const railW = 340.6;
      const railH = 612.7;
      rects!.addMatcher(
        (el) =>
          el instanceof HTMLElement &&
          (el.classList.contains('ap-rail') || el.classList.contains('ap-rail-glass-plate')),
        { top: 52, left: 1550, width: railW, height: railH }
      );

      // Mount minimal titlebar toolbar with ⋮ button so Console embeds the native A trigger
      const sheet = document.createElement('div');
      sheet.className = 'agy-sheet';
      const insetShell = document.createElement('div');
      insetShell.className = 'agy-inset-shell';
      insetShell.style.setProperty('--card-radius', '12px');

      const toolbar = document.createElement('div');
      toolbar.setAttribute('data-testid', 'pane-titlebar-toolbar');
      const moreBtn = document.createElement('button');
      moreBtn.setAttribute('data-testid', 'titlebar-more-actions');
      moreBtn.textContent = '⋮';
      toolbar.appendChild(moreBtn);
      sheet.appendChild(toolbar);
      insetShell.appendChild(sheet);
      document.body.appendChild(insetShell);

      // Capture the exact SurfaceHandle and options passed when Console attaches .ap-rail
      const capturedHandles: SurfaceHandle[] = [];
      const origAttach = SoftGlassEngine.prototype.attachSurface;
      const attachSpy = vi
        .spyOn(SoftGlassEngine.prototype, 'attachSurface')
        .mockImplementation(function (this: SoftGlassEngine, el, opts) {
          const handle = origAttach.call(this, el, opts);
          capturedHandles.push(handle);
          return handle;
        });

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      consolePlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      const triggerBtn = toolbar.querySelector<HTMLButtonElement>('[data-apogee-trigger="1"]');
      expect(triggerBtn).not.toBeNull();
      triggerBtn!.click();
      raf!.flushAll();

      const consoleHost = document.getElementById(CONSOLE_HOST_ID);
      expect(consoleHost).not.toBeNull();
      const shadow = consoleHost!.shadowRoot!;
      expect(shadow).not.toBeNull();

      const rail = shadow.querySelector<HTMLElement>('.ap-rail');
      expect(rail).not.toBeNull();
      const railPlate = rail!.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
      expect(railPlate).not.toBeNull();
      expect(railPlate!.getAttribute('data-apogee-glass-attached')).toBe('1');

      expect(attachSpy).toHaveBeenCalledTimes(1);
      const [, attachOpts] = attachSpy.mock.calls[0];
      expect(attachOpts?.allowParametric).not.toBe(false);

      const handle = capturedHandles[0];
      expect(handle).toBeDefined();
      const diag = handle.getDiagnostics();
      expect(diag.parametricActive).toBe(true);
      expect(diag.refractionMode).toBe('displacement');

      // Inspect live SVG <filter> inside the Console ShadowRoot <defs>
      const defs = shadow.querySelector('svg[data-apogee-owned="1"] defs');
      expect(defs).not.toBeNull();
      const filterEl = shadow.getElementById(diag.filterId) as SVGFilterElement | null;
      expect(filterEl).not.toBeNull();
      expect(defs!.contains(filterEl)).toBe(true);

      // Tight-bounds [0, 0, ceilW, ceilH]
      expect(filterEl!.getAttribute('filterUnits')).toBe('userSpaceOnUse');
      expect(Number(filterEl!.getAttribute('x'))).toBe(0);
      expect(Number(filterEl!.getAttribute('y'))).toBe(0);
      expect(Number(filterEl!.getAttribute('width'))).toBe(Math.ceil(railW));
      expect(Number(filterEl!.getAttribute('height'))).toBe(Math.ceil(railH));

      // Parametric 9-slice bipartite continuous displacement filter invariants
      const railSummary = Array.from(filterEl!.children).map(
        (c) => `${c.tagName}(${c.getAttribute('result') ?? ''})`
      );
      const totalPrimitives = filterEl!.children.length;
      const blurCount = countFilterPrimitivesByTag(filterEl!, 'fegaussianblur');
      const offsetCount = countFilterPrimitivesByTag(filterEl!, 'feoffset');
      const dispCount = countFilterPrimitivesByTag(filterEl!, 'fedisplacementmap');

      expect(totalPrimitives).toBeGreaterThan(0);
      expect(blurCount).toBe(4);
      expect(offsetCount).toBe(0);
      expect(dispCount).toBeGreaterThanOrEqual(4);

      // Bipartite mask merges MUST emit 2 feMerge groups + 1 arithmetic join per 8-tile mask
      // (zero sequential b_rim_mask_m* / b_spec_mask_m* chain!)
      expect(filterEl!.querySelector('[result="b_rim_mask_gA"]')?.tagName.toLowerCase()).toBe('femerge');
      expect(filterEl!.querySelector('[result="b_rim_mask_gB"]')?.tagName.toLowerCase()).toBe('femerge');
      expect(filterEl!.querySelector('[result="b_rim_mask"]')?.tagName.toLowerCase()).toBe('fecomposite');
      expect(filterEl!.querySelector('[result="b_rim_mask"]')?.getAttribute('operator')).toBe('arithmetic');
      expect(filterEl!.querySelectorAll('[result^="b_rim_mask_m"], [result^="b_spec_mask_m"]').length).toBe(0);

      // Enforce <= 76 primitive budget (74 actual for 9-slice bipartite full RGB dispersion)
      expect(
        totalPrimitives,
        `rail primitives <= 76 (got ${totalPrimitives}: ${railSummary.join(', ')})`
      ).toBeLessThanOrEqual(76);

      // Zero-residue teardown on abort() while .ap-rail is open
      ac.abort();
      raf!.flushAll();

      expect(document.getElementById(CONSOLE_HOST_ID)).toBeNull();
      expect(document.getElementById(CONSOLE_TRIGGER_STYLE_ID)).toBeNull();
      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-trigger="1"]')).toHaveLength(0);
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
      expect(glMock.getImageDataCalls()).toBe(0);
    });
  });

  // ==========================================================================
  // 7. Compositor-Locked In-Flow GPU Blit Lifecycle & Synchronous Swarm Scroll
  // ==========================================================================
  describe('7. Compositor-locked in-flow GPU blit lifecycle, CSS contract & synchronous Swarm scroll', () => {
    it('stamps blitted host lifecycle attributes, owned <canvas> plates, conditional static/auto-z, overflowUnlockElement, and zero backdrop-filter on all 4 scrolling roles while keeping composer-context-bar viewport-fixed', async () => {
      glMock = installFullWebGL2And2DMock();
      mountStageEl();

      const dom = mountWorkbenchDom(rects!, { top: 46, left: 316, width: 1284, height: 800 });
      const scrollState = attachScrollMetrics(dom.autoScroll, {
        scrollTop: 0,
        scrollHeight: 2000,
        clientHeight: 800,
      });

      const cards = buildFourConversationCards(rects!, scrollState, {
        bubbleTop: 110,
        changedFilesTop: 210,
        artifactTop: 320,
        stepPlanTop: 480,
        left: 460,
      });

      // Distinct positioning / z-index combinations to test conditional static & auto-z stamping
      // userBubble: static + auto z -> BOTH static & auto-z stamped
      // changedFiles: static + auto z -> BOTH static & auto-z stamped
      // artifactCard: relative + numeric z-index -> NEITHER static nor auto-z stamped
      cards.artifactCard.style.position = 'relative';
      cards.artifactCard.style.zIndex = '3';
      // stepPlan: sticky + auto z -> ONLY auto-z stamped (never overrides sticky position!)
      cards.stepPlan.style.position = 'sticky';

      // Overflow-unlock wrappers around inline cards (shared visible wrapper + dedicated clip-x wrapper)
      const sharedOverflowWrapper = document.createElement('div');
      sharedOverflowWrapper.append(cards.changedFiles, cards.stepPlan);
      const clipXOverflowWrapper = document.createElement('div');
      clipXOverflowWrapper.appendChild(cards.artifactCard);
      dom.autoScroll.append(cards.userBubble, sharedOverflowWrapper, clipXOverflowWrapper);

      // Stationary composer-context-bar inside .surface-composer (MUST remain viewport-fixed, blitCanvas === null)
      const ctxWrapper = document.createElement('div');
      ctxWrapper.style.gridTemplateRows = '1fr';
      const ctxInner = document.createElement('div');
      const contextBar = document.createElement('div');
      contextBar.setAttribute('data-testid', 'input-box-bottom-toolbar');
      contextBar.style.borderRadius = '12px';
      contextBar.textContent = 'Local · Apogee';
      rects!.set(ctxWrapper, { top: 836, left: 480, width: 240, height: 32 });
      rects!.set(contextBar, { top: 836, left: 480, width: 240, height: 32 });
      ctxInner.appendChild(contextBar);
      ctxWrapper.appendChild(ctxInner);
      dom.composerOuter.insertBefore(ctxWrapper, dom.composerCard);

      const h = trackHarness({ config: makeDefaultConfig() });
      // Enrich collected descriptors via public HostAdapter API with overflowUnlockElement/Mode
      const origCollect = h.host.collectSoftGlassTargets.bind(h.host);
      vi.spyOn(h.host, 'collectSoftGlassTargets').mockImplementation((role) =>
        origCollect(role).map((t) => {
          if (t.element === cards.changedFiles || t.element === cards.stepPlan) {
            return {
              ...t,
              overflowUnlockElement: sharedOverflowWrapper,
              overflowUnlockMode: 'visible' as const,
            };
          }
          if (t.element === cards.artifactCard) {
            return {
              ...t,
              overflowUnlockElement: clipXOverflowWrapper,
              overflowUnlockMode: 'clip-x' as const,
            };
          }
          return t;
        })
      );

      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();
      await flushMicrotasks();
      raf!.flushAll();

      // 1. All 4 scrolling conversation roles MUST be compositor-locked blitted hosts
      const blittedSpecs: Array<{
        role: string;
        el: HTMLElement;
        expectStatic: boolean;
        expectAutoZ: boolean;
        top: number;
        width: number;
        height: number;
      }> = [
        {
          role: 'user-bubble',
          el: cards.userBubble,
          expectStatic: true,
          expectAutoZ: true,
          top: 110,
          width: 520,
          height: 56,
        },
        {
          role: 'changed-files-card',
          el: cards.changedFiles,
          expectStatic: true,
          expectAutoZ: true,
          top: 210,
          width: 640,
          height: 48,
        },
        {
          role: 'artifact-card',
          el: cards.artifactCard,
          expectStatic: false,
          expectAutoZ: false,
          top: 320,
          width: 640,
          height: 110,
        },
        {
          role: 'step-plan',
          el: cards.stepPlan,
          expectStatic: false,
          expectAutoZ: true,
          top: 480,
          width: 640,
          height: 96,
        },
      ];

      for (const spec of blittedSpecs) {
        expect(spec.el.getAttribute('data-apogee-gpu-glass-host'), `${spec.role}: gpu host`).toBe('1');
        expect(spec.el.getAttribute('data-apogee-gpu-glass-blitted'), `${spec.role}: blitted`).toBe('1');
        expect(spec.el.getAttribute('data-apogee-glass-role'), `${spec.role}: role`).toBe(spec.role);
        expect(
          spec.el.getAttribute('data-apogee-gpu-host-static'),
          `${spec.role}: static attr`
        ).toBe(spec.expectStatic ? '1' : null);
        expect(
          spec.el.getAttribute('data-apogee-gpu-host-auto-z'),
          `${spec.role}: auto-z attr`
        ).toBe(spec.expectAutoZ ? '1' : null);

        // Owned child <canvas data-apogee-owned="1" data-apogee-gpu-glass-plate="1">
        const plates = spec.el.querySelectorAll<HTMLCanvasElement>(
          ':scope > canvas[data-apogee-owned="1"][data-apogee-gpu-glass-plate="1"]'
        );
        expect(plates, `${spec.role}: exactly 1 owned GPU blit canvas`).toHaveLength(1);
        const plateCanvas = plates[0];
        expect(spec.el.firstElementChild, `${spec.role}: canvas prepended`).toBe(plateCanvas);

        // Strictly zero backdrop-filter on both host and blit canvas, and zero Tier-2 SVG plates
        expect(spec.el.style.backdropFilter || '', `${spec.role}: host backdrop-filter`).toBe('');
        expect(plateCanvas.style.backdropFilter || '', `${spec.role}: canvas backdrop-filter`).toBe('');
        expect(spec.el.querySelectorAll('[data-apogee-glass-plate="1"]')).toHaveLength(0);

        // Verify GPU draw actually ran in Pass 1 local-origin mode and blitted into plateCanvas
        expect(
          glMock.getBlitDrawImageCount(plateCanvas),
          `${spec.role}: ctx2d.drawImage executed on owned plate canvas`
        ).toBeGreaterThanOrEqual(1);
        const draw = findDrawForCard(glMock.gpuGlassDraws, cards.left, spec.width, spec.height);
        expect(draw, `${spec.role}: GPU draw recorded`).toBeDefined();
        // Batched Pass-1 atlas slot sits inside [0..vpW) x [0..vpH): uDrawOffset = (6 - left + slotX, 6 - top + slotY)
        const slotX = draw!.drawOffset[0] - (6 - cards.left);
        const slotY = draw!.drawOffset[1] - (6 - spec.top);
        expect(slotX).toBeGreaterThanOrEqual(-0.1);
        expect(slotX + spec.width + 12).toBeLessThanOrEqual(1911.1);
        expect(slotY).toBeGreaterThanOrEqual(-0.1);
        expect(slotY + spec.height + 12).toBeLessThanOrEqual(1002.1);
        expect(draw!.edgeFade).toEqual([0, 0]);
      }

      // 2. overflowUnlockElement attributes stamped with exact mode
      expect(sharedOverflowWrapper.getAttribute('data-apogee-glass-overflow-unlock')).toBe('visible');
      expect(clipXOverflowWrapper.getAttribute('data-apogee-glass-overflow-unlock')).toBe('clip-x');

      // Shared overflowUnlockElement refcount: removing only changedFiles keeps unlock for stepPlan,
      // removing stepPlan too clears the attribute cleanly!
      cards.changedFiles.remove();
      await flushMicrotasks();
      raf!.flushAll();
      expect(sharedOverflowWrapper.getAttribute('data-apogee-glass-overflow-unlock')).toBe('visible');

      cards.stepPlan.remove();
      await flushMicrotasks();
      raf!.flushAll();
      expect(sharedOverflowWrapper.getAttribute('data-apogee-glass-overflow-unlock')).toBeNull();

      // 3. Stationary composer-context-bar MUST stay viewport-fixed (blitCanvas === null, NO blitted attr)
      expect(contextBar.getAttribute('data-apogee-gpu-glass-host')).toBe('1');
      expect(contextBar.getAttribute('data-apogee-glass-role')).toBe('composer-context-bar');
      expect(contextBar.getAttribute('data-apogee-gpu-glass-blitted')).toBeNull();
      expect(contextBar.getAttribute('data-apogee-gpu-host-static')).toBeNull();
      expect(contextBar.getAttribute('data-apogee-gpu-host-auto-z')).toBeNull();
      expect(contextBar.querySelectorAll('canvas[data-apogee-gpu-glass-plate="1"]')).toHaveLength(0);

      const pillDraw = findDrawForCard(glMock.gpuGlassDraws, 480, 240, 32);
      expect(pillDraw, 'composer-context-bar must render in Pass 2').toBeDefined();
      expect(pillDraw!.drawOffset).toEqual([0, 0]);
      expect(glMock.getImageDataCalls()).toBe(0);
    });

    it('verifies theme.css (raw & LightningCSS-minified) defines all blitted host & [data-apogee-gpu-glass-plate="1"] rules with zero forbidden selectors/properties', () => {
      const rawNoComments = stripCssComments(REAL_THEME_CSS);
      const minified = new TextDecoder().decode(
        lightningTransform({
          filename: 'theme.css',
          code: Buffer.from(REAL_THEME_CSS, 'utf8'),
          minify: true,
        }).code
      );

      for (const [label, css] of [
        ['raw', rawNoComments],
        ['lightningcss-minified', minified],
      ] as const) {
        // Global forbidden selectors & properties
        expect(css, `${label}: zero -webkit- CSS properties`).not.toMatch(
          /(?:^|[;{])\s*-webkit-[a-z-]+\s*:/i
        );
        expect(css, `${label}: zero border-radius`).not.toMatch(/border-radius\s*:/i);
        expect(css, `${label}: zero raw data-testid=`).not.toMatch(/data-testid\s*=/i);
        expect(css, `${label}: zero raw .agy-`).not.toMatch(/(?:^|[^\w-])\.agy-/);

        const blocks = extractCssRuleBlocks(css);

        // 1. Blitted host local stacking context: isolation: auto !important; overflow: visible !important
        const blittedBase = blocks.find(
          (b) =>
            /data-apogee-active\s*=\s*['"]?1['"]?/.test(b.selector) &&
            /data-apogee-stage-active\s*=\s*['"]?1['"]?/.test(b.selector) &&
            /\[data-apogee-gpu-glass-host\s*=\s*['"]?1['"]?\]\[data-apogee-gpu-glass-blitted\s*=\s*['"]?1['"]?\]$/.test(
              b.selector.trim()
            )
        );
        expect(blittedBase, `${label}: missing blitted host base rule`).toBeDefined();
        expect(blittedBase!.body).toMatch(/isolation\s*:\s*auto\s*!important/i);
        expect(blittedBase!.body).toMatch(/overflow\s*:\s*visible\s*!important/i);
        expect(blittedBase!.selector + blittedBase!.body).not.toMatch(/-webkit-/i);

        // 2. Conditional static -> position: relative !important
        const blittedStatic = blocks.find(
          (b) =>
            /\[data-apogee-gpu-glass-host\s*=\s*['"]?1['"]?\]\[data-apogee-gpu-glass-blitted\s*=\s*['"]?1['"]?\]\[data-apogee-gpu-host-static\s*=\s*['"]?1['"]?\]/.test(
              b.selector
            )
        );
        expect(blittedStatic, `${label}: missing blitted static-position rule`).toBeDefined();
        expect(blittedStatic!.body).toMatch(/position\s*:\s*relative\s*!important/i);
        expect(blittedStatic!.selector + blittedStatic!.body).not.toMatch(/-webkit-/i);

        // 3. Conditional auto-z -> z-index: 0 !important
        const blittedAutoZ = blocks.find(
          (b) =>
            /\[data-apogee-gpu-glass-host\s*=\s*['"]?1['"]?\]\[data-apogee-gpu-glass-blitted\s*=\s*['"]?1['"]?\]\[data-apogee-gpu-host-auto-z\s*=\s*['"]?1['"]?\]/.test(
              b.selector
            )
        );
        expect(blittedAutoZ, `${label}: missing blitted auto-z rule`).toBeDefined();
        expect(blittedAutoZ!.body).toMatch(/z-index\s*:\s*0\s*!important/i);
        expect(blittedAutoZ!.selector + blittedAutoZ!.body).not.toMatch(/-webkit-/i);

        // 4. [data-apogee-gpu-glass-plate='1'] -> absolute, inset: -6px, z-index: -1, pointer-events: none, ZERO backdrop-filter
        const plateRule = blocks.find((b) =>
          /^\[data-apogee-gpu-glass-plate\s*=\s*['"]?1['"]?\]$/.test(b.selector.trim())
        );
        expect(plateRule, `${label}: missing [data-apogee-gpu-glass-plate='1'] rule`).toBeDefined();
        expect(plateRule!.body).toMatch(/position\s*:\s*absolute/i);
        expect(plateRule!.body).toMatch(/inset\s*:\s*-6px/i);
        expect(plateRule!.body).toMatch(/z-index\s*:\s*-1/i);
        expect(plateRule!.body).toMatch(/pointer-events\s*:\s*none/i);
        expect(plateRule!.body).not.toMatch(/backdrop-filter/i);
        expect(plateRule!.selector + plateRule!.body).not.toMatch(/-webkit-/i);

        // 5. overflow-unlock rules (visible & clip-x)
        const unlockVisible = blocks.find((b) =>
          /\[data-apogee-glass-overflow-unlock\s*=\s*['"]?visible['"]?\]/.test(b.selector)
        );
        expect(unlockVisible, `${label}: missing overflow-unlock=visible rule`).toBeDefined();
        expect(unlockVisible!.body).toMatch(/overflow\s*:\s*visible\s*!important/i);

        const unlockClipX = blocks.find((b) =>
          /\[data-apogee-glass-overflow-unlock\s*=\s*['"]?clip-x['"]?\]/.test(b.selector)
        );
        expect(unlockClipX, `${label}: missing overflow-unlock=clip-x rule`).toBeDefined();
        expect(unlockClipX!.body).toMatch(/overflow-x\s*:\s*hidden\s*!important/i);
      }
    });

    it('removes EVERY blitted <canvas>, blitted/host attr, and overflow-unlock attr on webglcontextlost, stage={kind:"none"}, and ac.abort(), and restores blitted plates on webglcontextrestored', async () => {
      glMock = installFullWebGL2And2DMock();
      mountStageEl();

      const dom = mountWorkbenchDom(rects!, { top: 46, left: 316, width: 1284, height: 800 });
      const scrollState = attachScrollMetrics(dom.autoScroll, {
        scrollTop: 0,
        scrollHeight: 2000,
        clientHeight: 800,
      });

      const cards = buildFourConversationCards(rects!, scrollState, {
        bubbleTop: 120,
        changedFilesTop: 220,
        artifactTop: 330,
        stepPlanTop: 490,
        left: 460,
      });
      const overflowWrapper = document.createElement('div');
      overflowWrapper.appendChild(cards.stepPlan);
      // Extra wrapper used only on GPU path to verify webglcontextlost clears unused overflow-unlock immediately
      const gpuOnlyOverflowWrapper = document.createElement('div');
      gpuOnlyOverflowWrapper.appendChild(cards.changedFiles);
      dom.autoScroll.append(cards.userBubble, gpuOnlyOverflowWrapper, cards.artifactCard, overflowWrapper);

      const h = trackHarness({ config: makeDefaultConfig() });
      const origCollect = h.host.collectSoftGlassTargets.bind(h.host);
      let grantOverflowOnSvg = true;
      vi.spyOn(h.host, 'collectSoftGlassTargets').mockImplementation((role) =>
        origCollect(role).map((t) => {
          if (t.element === cards.stepPlan) {
            return {
              ...t,
              overflowUnlockElement: grantOverflowOnSvg ? overflowWrapper : null,
              overflowUnlockMode: 'visible' as const,
            };
          }
          if (t.element === cards.changedFiles) {
            return {
              ...t,
              overflowUnlockElement:
                document.documentElement.getAttribute('data-apogee-gpu-glass-active') === '1'
                  ? gpuOnlyOverflowWrapper
                  : null,
              overflowUnlockMode: 'clip-x' as const,
            };
          }
          return t;
        })
      );

      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();
      await flushMicrotasks();
      raf!.flushAll();

      // Phase A: Initial Tier-1 GPU blitted state
      expect(document.querySelectorAll('canvas[data-apogee-gpu-glass-plate="1"]')).toHaveLength(4);
      expect(document.querySelectorAll('[data-apogee-gpu-glass-blitted="1"]')).toHaveLength(4);
      expect(document.querySelectorAll('[data-apogee-gpu-host-static="1"]')).toHaveLength(4);
      expect(document.querySelectorAll('[data-apogee-gpu-host-auto-z="1"]')).toHaveLength(4);
      expect(overflowWrapper.getAttribute('data-apogee-glass-overflow-unlock')).toBe('visible');
      expect(gpuOnlyOverflowWrapper.getAttribute('data-apogee-glass-overflow-unlock')).toBe('clip-x');

      const gpuCanvas = document.getElementById(GPU_GLASS_CANVAS_ID)!;
      expect(gpuCanvas).not.toBeNull();

      // Phase B: webglcontextlost -> EVERY blitted <canvas> and blitted/host attr removed with 0 leaks
      grantOverflowOnSvg = false;
      glMock.setGpuContextLost(true);
      const lostEv = new Event('webglcontextlost', { cancelable: true });
      gpuCanvas.dispatchEvent(lostEv);
      raf!.flushAll();
      await flushMicrotasks();
      raf!.flushAll();

      expect(lostEv.defaultPrevented).toBe(true);
      expect(document.querySelectorAll('canvas[data-apogee-gpu-glass-plate="1"]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-gpu-glass-blitted]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-gpu-host-static]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-gpu-host-auto-z]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-gpu-glass-host]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-glass-overflow-unlock]')).toHaveLength(0);
      // All 4 cards migrated cleanly to Tier-2 leaf-plates
      expect(dom.autoScroll.querySelectorAll('[data-apogee-glass-plate="1"]')).toHaveLength(4);

      // Phase C: webglcontextrestored -> cleanly restores all 4 blitted plates & attributes
      grantOverflowOnSvg = true;
      glMock.setGpuContextLost(false);
      gpuCanvas.dispatchEvent(new Event('webglcontextrestored'));
      raf!.flushAll();
      await flushMicrotasks();
      raf!.flushAll();

      const restoredCanvases = Array.from(
        document.querySelectorAll<HTMLCanvasElement>('canvas[data-apogee-gpu-glass-plate="1"]')
      );
      expect(restoredCanvases).toHaveLength(4);
      expect(document.querySelectorAll('[data-apogee-gpu-glass-blitted="1"]')).toHaveLength(4);
      expect(document.querySelectorAll('[data-apogee-gpu-host-static="1"]')).toHaveLength(4);
      expect(document.querySelectorAll('[data-apogee-gpu-host-auto-z="1"]')).toHaveLength(4);
      expect(overflowWrapper.getAttribute('data-apogee-glass-overflow-unlock')).toBe('visible');
      expect(gpuOnlyOverflowWrapper.getAttribute('data-apogee-glass-overflow-unlock')).toBe('clip-x');
      expect(dom.autoScroll.querySelectorAll('[data-apogee-glass-plate="1"]')).toHaveLength(0);
      for (const c of restoredCanvases) {
        expect(glMock.getBlitDrawImageCount(c)).toBeGreaterThanOrEqual(1);
      }

      // Phase D: Switch stage to { kind: 'none' } -> strictly zero blitted/host/overflow-unlock residue
      const noneCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } });
      h.setConfig(noneCfg);
      themeOpticsPlugin.onConfig?.(noneCfg);
      raf!.flushAll();
      await flushMicrotasks();
      raf!.flushAll();

      expect(document.querySelectorAll('canvas[data-apogee-gpu-glass-plate="1"]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-gpu-glass-blitted]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-gpu-host-static]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-gpu-host-auto-z]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-glass-overflow-unlock]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-gpu-glass-host]')).toHaveLength(0);
      expect(
        document.querySelectorAll('[data-apogee-owned="1"]:not(style):not(#apogee-bg-stage)')
      ).toHaveLength(0);
      expect(document.getElementById(GPU_GLASS_CANVAS_ID)).toBeNull();
      expect(getSharedSoftGlassRefCount(document)).toBe(0);

      // Phase E: Re-enable stage, verify restoration, then ac.abort() -> zero DOM residue anywhere
      const activeCfg = makeDefaultConfig();
      h.setConfig(activeCfg);
      themeOpticsPlugin.onConfig?.(activeCfg);
      raf!.flushAll();
      await flushMicrotasks();
      raf!.flushAll();
      expect(document.querySelectorAll('canvas[data-apogee-gpu-glass-plate="1"]')).toHaveLength(4);
      expect(overflowWrapper.getAttribute('data-apogee-glass-overflow-unlock')).toBe('visible');

      ac.abort();
      raf!.flushAll();
      await flushMicrotasks();

      expect(document.querySelectorAll('canvas[data-apogee-gpu-glass-plate="1"]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-gpu-glass-blitted]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-gpu-host-static]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-gpu-host-auto-z]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-glass-overflow-unlock]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-owned="1"]:not(#apogee-bg-stage)')).toHaveLength(0);
      expect(document.getElementById(GPU_GLASS_CANVAS_ID)).toBeNull();
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
      const leakedAttrs: string[] = [];
      for (const el of [document.documentElement, ...Array.from(document.querySelectorAll('*'))]) {
        if (el.id === STAGE_ID) continue;
        for (const attr of Array.from(el.attributes)) {
          if (attr.name.startsWith('data-apogee-')) {
            leakedAttrs.push(`${el.tagName}.${attr.name}=${attr.value}`);
          }
        }
      }
      expect(leakedAttrs).toEqual([]);
      expect(glMock.getImageDataCalls()).toBe(0);
    });

    it('publishes apogee:subpanel-glass-surfaces synchronously on Swarm sub-panel scroll (0 extra rAF) and Primary authenticated receiver draws immediately on message receipt without waiting for Primary rAF', async () => {
      glMock = installFullWebGL2And2DMock();

      // --- Part A: Delegated Swarm sub-panel synchronous scroll publish ---
      const origParentDesc = Object.getOwnPropertyDescriptor(window, 'parent');
      const mockParentWin = { postMessage: vi.fn() };
      Object.defineProperty(window, 'parent', {
        configurable: true,
        value: mockParentWin,
      });

      try {
        let swarmScrollY = 0;

        const swarmHeader = document.createElement('header');
        swarmHeader.className = 'hdr';
        rects!.set(swarmHeader, { top: 0, left: 0, width: 760, height: 48 });

        const goalCard = document.createElement('section');
        goalCard.className = 'o2-goal';
        goalCard.style.borderRadius = '12px';
        goalCard.textContent = 'Swarm Goal';
        rects!.set(goalCard, () => ({
          top: 90 - swarmScrollY,
          left: 16,
          width: 728,
          height: 110,
        }));

        const workerCard = document.createElement('article');
        workerCard.className = 'o2-card';
        workerCard.style.borderRadius = '12px';
        workerCard.textContent = 'Worker Card';
        rects!.set(workerCard, () => ({
          top: 224 - swarmScrollY,
          left: 16,
          width: 356,
          height: 140,
        }));

        document.body.append(swarmHeader, goalCard, workerCard);

        const subHarness = trackHarness({
          config: makeDefaultConfig(),
          surfaceRole: 'sub-panel',
        });
        vi.spyOn(subHarness.host, 'collectSwarmStickyClipTargets').mockReturnValue({
          headerClipTargets: [],
          toolbarClipTargets: [],
          headerGapPx: 12,
          headerEl: swarmHeader,
          mainPaddingBottomPx: 32,
          tabPanes: [],
        });
        vi.spyOn(subHarness.host, 'collectSoftGlassTargets').mockImplementation(() => [
          {
            element: goalCard,
            role: 'swarm-card',
            radiusPx: 12,
            mountMode: 'leaf-plate',
            gpuGlassEligible: true,
            smoothHeightKey: 'o2-goal',
          },
          {
            element: workerCard,
            role: 'swarm-card',
            radiusPx: 12,
            mountMode: 'leaf-plate',
            gpuGlassEligible: true,
            smoothHeightKey: 'o2-card-1',
          },
        ]);

        const subAc = trackAc();
        themeOpticsPlugin.mount(subHarness.ctx, subAc.signal);

        // Sub-panel announces readiness to parent on mount
        expect(mockParentWin.postMessage).toHaveBeenCalledWith(
          { type: 'apogee:subpanel-glass-ready' },
          '*'
        );

        // Unauthenticated foreign source MUST NOT enable GPU delegation
        window.dispatchEvent(
          new MessageEvent('message', {
            source: {} as unknown as MessageEventSource,
            data: { type: 'apogee:subpanel-gpu-glass-mode', enabled: true },
          })
        );
        await flushMicrotasks();
        expect(goalCard.getAttribute('data-apogee-gpu-glass-host')).toBeNull();

        // Authenticated parent enables GPU delegation
        mockParentWin.postMessage.mockClear();
        window.dispatchEvent(
          new MessageEvent('message', {
            source: mockParentWin as unknown as MessageEventSource,
            data: { type: 'apogee:subpanel-gpu-glass-mode', enabled: true },
          })
        );
        await flushMicrotasks();

        // Delegated Swarm runs 0 SVG <filter> nodes and publishes initial surface payload
        expect(document.querySelectorAll('filter')).toHaveLength(0);
        expect(goalCard.getAttribute('data-apogee-gpu-glass-host')).toBe('1');
        expect(workerCard.getAttribute('data-apogee-gpu-glass-host')).toBe('1');
        expect(mockParentWin.postMessage).toHaveBeenCalledTimes(1);
        const initMsg = mockParentWin.postMessage.mock.calls[0][0] as {
          type: string;
          clipTopPx: number;
          surfaces: Array<{ id: string; top: number; left: number; width: number; height: number }>;
        };
        expect(initMsg.type).toBe('apogee:subpanel-glass-surfaces');
        expect(initMsg.clipTopPx).toBe(48);
        expect(initMsg.surfaces).toHaveLength(2);
        expect(initMsg.surfaces[0].top).toBe(90);
        expect(initMsg.surfaces[1].top).toBe(224);

        // Scroll Swarm sub-panel: MUST publish synchronously on scroll with 0 rAFs & 0 microtasks!
        mockParentWin.postMessage.mockClear();
        swarmScrollY = 140;
        window.dispatchEvent(new Event('scroll'));

        // Strictly NO raf.flushNext() and NO flushMicrotasks() before asserting!
        expect(
          mockParentWin.postMessage,
          'Swarm sub-panel scroll MUST publish synchronously without waiting for rAF'
        ).toHaveBeenCalledTimes(1);
        const scroll1Msg = mockParentWin.postMessage.mock.calls[0][0] as {
          type: string;
          clipTopPx: number;
          surfaces: Array<{ id: string; top: number; left: number; width: number; height: number }>;
        };
        expect(scroll1Msg.type).toBe('apogee:subpanel-glass-surfaces');
        expect(scroll1Msg.clipTopPx).toBe(48);
        expect(scroll1Msg.surfaces.map((s) => s.top)).toEqual([90 - 140, 224 - 140]);

        // Second immediate scroll step -> again synchronous with 0 rAF hops
        mockParentWin.postMessage.mockClear();
        swarmScrollY = 260;
        window.dispatchEvent(new Event('scroll'));
        expect(mockParentWin.postMessage).toHaveBeenCalledTimes(1);
        const scroll2Msg = mockParentWin.postMessage.mock.calls[0][0] as {
          type: string;
          surfaces: Array<{ top: number }>;
        };
        expect(scroll2Msg.surfaces.map((s) => s.top)).toEqual([90 - 260, 224 - 260]);

        // Duplicate scroll event with unchanged coordinates -> deduplicated (0 spam messages)
        mockParentWin.postMessage.mockClear();
        window.dispatchEvent(new Event('scroll'));
        expect(mockParentWin.postMessage).toHaveBeenCalledTimes(0);

        subAc.abort();
      } finally {
        if (origParentDesc) {
          Object.defineProperty(window, 'parent', origParentDesc);
        } else {
          Object.defineProperty(window, 'parent', { configurable: true, value: window });
        }
      }

      // Reset DOM cleanly before Part B (Primary workbench receiver)
      document.head.replaceChildren();
      document.body.replaceChildren();
      for (const attr of Array.from(document.documentElement.attributes)) {
        if (attr.name.startsWith('data-apogee-')) {
          document.documentElement.removeAttribute(attr.name);
        }
      }

      // --- Part B: Primary authenticated receiver draws immediately on message receipt (0 Primary rAFs) ---
      mountStageEl();
      const dom = mountWorkbenchDom(rects!, { top: 46, left: 316, width: 800, height: 956 });
      attachScrollMetrics(dom.autoScroll, { scrollTop: 0, scrollHeight: 800, clientHeight: 800 });

      const sidePanel = document.createElement('div');
      sidePanel.setAttribute('data-side-panel-body', 'true');
      const swarmIframe = document.createElement('iframe');
      const iframeRect = { left: 1120, top: 46, width: 791, height: 956 };
      rects!.set(swarmIframe, iframeRect);

      const fakeIframeWin = { postMessage: vi.fn() };
      Object.defineProperty(swarmIframe, 'contentWindow', {
        configurable: true,
        value: fakeIframeWin,
      });
      sidePanel.appendChild(swarmIframe);
      dom.sheet.appendChild(sidePanel);

      const primaryHarness = trackHarness({
        config: makeDefaultConfig(),
        surfaceRole: 'primary',
      });
      vi.spyOn(primaryHarness.host, 'collectSubPanelIframes').mockReturnValue([
        {
          iframe: swarmIframe,
          rect: iframeRect,
          targetOrigin: 'plugin://swarm',
        },
      ]);

      const primaryAc = trackAc();
      themeOpticsPlugin.mount(primaryHarness.ctx, primaryAc.signal);
      raf!.flushAll();
      await flushMicrotasks();
      raf!.flushAll();

      expect(document.documentElement.getAttribute('data-apogee-gpu-glass-active')).toBe('1');
      expect(fakeIframeWin.postMessage).toHaveBeenCalledWith(
        { type: 'apogee:subpanel-gpu-glass-mode', enabled: true },
        'plugin://swarm'
      );

      // 1. Unauthenticated message from an unknown source MUST be rejected (0 GPU draws)
      glMock.clearGpuDraws();
      window.dispatchEvent(
        new MessageEvent('message', {
          source: {} as unknown as MessageEventSource,
          data: {
            type: 'apogee:subpanel-glass-surfaces',
            clipTopPx: 48,
            surfaces: [
              {
                id: 'spoofed-card',
                left: 16,
                top: 90,
                width: 340,
                height: 110,
                cornerRadius: 12,
                squircleExponent: 2,
              },
            ],
          },
        })
      );
      expect(glMock.gpuGlassDraws).toHaveLength(0);

      // 2. Authenticated message from tracked Swarm iframe MUST render IMMEDIATELY on receipt (0 Primary rAFs!)
      const hostileBlitCanvas = document.createElement('canvas');
      document.body.appendChild(hostileBlitCanvas);
      const sharedEngine = getSharedSoftGlassEngine(document);
      try {
        const frameRendersBefore = sharedEngine.getGpuGlassStats()!.frameRenders;
        glMock.clearGpuDraws();

        window.dispatchEvent(
          new MessageEvent('message', {
            source: fakeIframeWin as unknown as MessageEventSource,
            data: {
              type: 'apogee:subpanel-glass-surfaces',
              clipTopPx: 48,
              surfaces: [
                {
                  id: 'card:o2-goal',
                  left: 16,
                  top: 90,
                  width: 340,
                  height: 110,
                  cornerRadius: 12,
                  squircleExponent: 2,
                  blitCanvas: hostileBlitCanvas,
                },
                {
                  id: 'card:out-of-bounds',
                  left: -900,
                  top: 90,
                  width: 200,
                  height: 80,
                  cornerRadius: 12,
                  squircleExponent: 2,
                },
              ],
            },
          })
        );

        // Strictly 0 Primary rAFs flushed — draw MUST have occurred synchronously!
        expect(sharedEngine.getGpuGlassStats()!.frameRenders).toBe(frameRendersBefore + 1);
        const swarmDraw1 = findDrawForCard(glMock.gpuGlassDraws, 1120 + 16, 340, 110);
        expect(
          swarmDraw1,
          'Primary receiver MUST render Swarm card immediately on message receipt without waiting for Primary rAF'
        ).toBeDefined();
        expect(swarmDraw1!.quadRect).toEqual([1120 + 16, 46 + 90, 340, 110]);
        expect(swarmDraw1!.clipRect).toEqual([1120, 46 + 48, 1120 + 791, 46 + 956]);
        expect(swarmDraw1!.drawOffset).toEqual([0, 0]);
        // Spoofed out-of-bounds card rejected & spoofed blitCanvas never blitted
        expect(findDrawForCard(glMock.gpuGlassDraws, 1120 - 900, 200, 80)).toBeUndefined();
        expect(glMock.getBlitDrawImageCount(hostileBlitCanvas)).toBe(0);

        // 3. Subsequent scrolled Swarm payload also draws immediately on receipt with updated top
        glMock.clearGpuDraws();
        window.dispatchEvent(
          new MessageEvent('message', {
            source: fakeIframeWin as unknown as MessageEventSource,
            data: {
              type: 'apogee:subpanel-glass-surfaces',
              clipTopPx: 48,
              surfaces: [
                {
                  id: 'card:o2-goal',
                  left: 16,
                  top: 22,
                  width: 340,
                  height: 110,
                  cornerRadius: 12,
                  squircleExponent: 2,
                },
              ],
            },
          })
        );

        expect(sharedEngine.getGpuGlassStats()!.frameRenders).toBe(frameRendersBefore + 2);
        const swarmDraw2 = findDrawForCard(glMock.gpuGlassDraws, 1120 + 16, 340, 110);
        expect(swarmDraw2).toBeDefined();
        expect(swarmDraw2!.quadRect).toEqual([1120 + 16, 46 + 22, 340, 110]);
        expect(swarmDraw2!.clipRect).toEqual([1120, 46 + 48, 1120 + 791, 46 + 956]);
        expect(swarmDraw2!.drawOffset).toEqual([0, 0]);
      } finally {
        releaseSharedSoftGlassEngine(document);
      }

      expect(glMock.getImageDataCalls()).toBe(0);
    });
  });

  // ==========================================================================
  // 8. Swarm Hive Rounded Hexagons, Edge-Lit Prism Rim Delegation,
  //    Concentric SVG Fallback & CSS Hygiene
  // ==========================================================================
  describe('8. Swarm Hive rounded hexagons, Edge-Lit Prism Rim delegation, concentric SVG fallback & CSS hygiene', () => {
    const SVG_NS = 'http://www.w3.org/2000/svg';

    interface HiveCellInput {
      key: string;
      cx: number;
      cy: number;
      radius: number;
      progress?: number;
      status?: 'default' | 'full' | 'busy' | 'warn' | 'bad';
      selected?: boolean;
    }

    interface PublishedSubPanelSurfaceMsg {
      id: string;
      left: number;
      top: number;
      width: number;
      height: number;
      cornerRadius: number;
      squircleExponent: number;
      shape?: { kind: string; orientation?: string };
      clipRect?: { left: number; top: number; right: number; bottom: number } | null;
      zOrder?: number;
      edgeAccent?: {
        color: string;
        progress: number;
        startAngleDeg?: number;
        intensity?: number;
        washOpacity?: number;
        outerHaloOpacity?: number;
      } | null;
    }

    interface PublishedSurfacesEnvelope {
      type: string;
      clipTopPx: number;
      surfaces: PublishedSubPanelSurfaceMsg[];
    }

    function buildFlatTopHexPathD(cx: number, cy: number, radius: number): string {
      const pts: string[] = [];
      for (let i = 0; i < 6; i += 1) {
        const ang = (i * Math.PI) / 3;
        const x = (cx + radius * Math.cos(ang)).toFixed(2);
        const y = (cy + radius * Math.sin(ang)).toFixed(2);
        pts.push(`${i === 0 ? 'M' : 'L'}${x} ${y}`);
      }
      return `${pts.join(' ')} Z`;
    }

    function mountSwarmHiveDom(
      rectReg: RectRegistry,
      cells: readonly HiveCellInput[],
      opts?: { sizeMode?: 'full' | 'mid' | 'tiny'; stageWidth?: number; stageHeight?: number }
    ) {
      const stageW = opts?.stageWidth ?? 720;
      const stageH = opts?.stageHeight ?? 520;

      const board = document.createElement('div');
      board.id = 'board';

      const header = document.createElement('header');
      header.className = 'header';
      rectReg.set(header, { top: 0, left: 0, width: 760, height: 48 });

      const hv = document.createElement('div');
      hv.id = 'hive';
      hv.className = 'hv';
      hv.setAttribute('data-size', opts?.sizeMode ?? 'full');

      const hvView = document.createElement('div');
      hvView.className = 'hv-view';
      rectReg.set(hvView, { top: 60, left: 16, width: 728, height: 540 });

      const hvStage = document.createElement('div');
      hvStage.className = 'hv-stage';
      hvStage.style.width = `${stageW}px`;
      hvStage.style.height = `${stageH}px`;
      rectReg.set(hvStage, { top: 70, left: 20, width: stageW, height: stageH });

      const hvSvg = document.createElementNS(SVG_NS, 'svg');
      hvSvg.setAttribute('class', 'hv-svg');
      hvSvg.setAttribute('viewBox', `0 0 ${stageW} ${stageH}`);

      const cellEls = new Map<string, SVGPathElement>();
      for (const c of cells) {
        const path = document.createElementNS(SVG_NS, 'path');
        const classes = ['hv-cell'];
        if (c.status && c.status !== 'default') classes.push(c.status);
        if (c.selected) classes.push('sel');
        path.setAttribute('class', classes.join(' '));
        path.setAttribute('data-c', c.key);
        path.setAttribute('d', buildFlatTopHexPathD(c.cx, c.cy, c.radius));
        hvSvg.appendChild(path);
        cellEls.set(c.key, path);

        if (typeof c.progress === 'number' && c.progress > 0) {
          const prog = document.createElementNS(SVG_NS, 'path');
          prog.setAttribute('class', 'hv-prog');
          prog.setAttribute('d', buildFlatTopHexPathD(c.cx, c.cy, c.radius * 0.92));
          prog.setAttribute('stroke-dasharray', `${c.progress} 1`);
          hvSvg.appendChild(prog);
        }
      }

      const selRing = document.createElementNS(SVG_NS, 'path');
      selRing.setAttribute('class', 'hv-selring');
      hvSvg.appendChild(selRing);

      const hvBees = document.createElement('div');
      hvBees.className = 'hv-bees';

      hvStage.append(hvSvg, hvBees);
      hvView.appendChild(hvStage);
      hv.appendChild(hvView);
      board.append(header, hv);
      document.body.appendChild(board);

      return { board, header, hv, hvView, hvStage, hvSvg, hvBees, selRing, cellEls };
    }

    function getLastPublishedSurfacesMessage(
      mockPostMessage: ReturnType<typeof vi.fn>
    ): PublishedSurfacesEnvelope | undefined {
      for (let i = mockPostMessage.mock.calls.length - 1; i >= 0; i -= 1) {
        const msg = mockPostMessage.mock.calls[i][0] as PublishedSurfacesEnvelope | undefined;
        if (msg?.type === 'apogee:subpanel-glass-surfaces') {
          return msg;
        }
      }
      return undefined;
    }

    it('scales rounded hexagon cornerRadius via clamp(10, 20, R * 0.19) across R=36, 54, 95, 140 in Tier-1 GPU delegated postMessage payloads (and rejects R < 36)', async () => {
      glMock = installFullWebGL2And2DMock();

      const origParentDesc = Object.getOwnPropertyDescriptor(window, 'parent');
      const mockParentWin = { postMessage: vi.fn() };
      Object.defineProperty(window, 'parent', { configurable: true, value: mockParentWin });

      try {
        mountSwarmHiveDom(
          rects!,
          [
            { key: 'r36', cx: 80, cy: 80, radius: 36, progress: 0.5 },
            { key: 'r54', cx: 220, cy: 120, radius: 54, progress: 0.5 },
            { key: 'r95', cx: 420, cy: 200, radius: 95, progress: 0.5 },
            { key: 'r140', cx: 640, cy: 320, radius: 140, progress: 0.5 },
          ],
          { stageWidth: 820, stageHeight: 520 }
        );

        const subHarness = trackHarness({
          config: makeDefaultConfig(),
          surfaceRole: 'sub-panel',
        });
        const subAc = trackAc();
        themeOpticsPlugin.mount(subHarness.ctx, subAc.signal);

        mockParentWin.postMessage.mockClear();
        window.dispatchEvent(
          new MessageEvent('message', {
            source: mockParentWin as unknown as MessageEventSource,
            data: { type: 'apogee:subpanel-gpu-glass-mode', enabled: true },
          })
        );
        await flushMicrotasks();

        const msg = getLastPublishedSurfacesMessage(mockParentWin.postMessage);
        expect(msg, 'expected apogee:subpanel-glass-surfaces message').toBeDefined();
        expect(msg!.surfaces).toHaveLength(4);
        expect(document.querySelectorAll('filter')).toHaveLength(0);

        const expectedCases: Array<[string, number, number]> = [
          ['hive:r36', 36, 10], // 36 * 0.19 = 6.84 -> clamped to 10
          ['hive:r54', 54, 10.26], // 54 * 0.19 = 10.26
          ['hive:r95', 95, 18.05], // 95 * 0.19 = 18.05
          ['hive:r140', 140, 20], // 140 * 0.19 = 26.6 -> clamped to 20
        ];

        for (const [id, radius, expectedCornerR] of expectedCases) {
          const surf = msg!.surfaces.find((s) => s.id === id);
          expect(surf, `missing surface ${id}`).toBeDefined();
          expect(surf!.shape).toEqual({ kind: 'hexagon', orientation: 'flat-top' });
          expect(surf!.cornerRadius, `${id} (R=${radius}) cornerRadius`).toBeCloseTo(
            expectedCornerR,
            2
          );
          expect(surf!.width).toBe(Math.round(radius * 2 * 2) / 2);
          expect(surf!.height).toBe(Math.round(radius * Math.sqrt(3) * 2) / 2);
          expect(surf!.clipRect).toEqual({ left: 16, top: 60, right: 744, bottom: 600 });
        }

        // Adversarial boundary: a stage with minRadius < 36 (R = 35) is ineligible -> 0 Hive surfaces delegated
        subAc.abort();
        document.body.replaceChildren();
        mountSwarmHiveDom(rects!, [{ key: 'r35', cx: 80, cy: 80, radius: 35, progress: 0.5 }]);

        const subHarness2 = trackHarness({
          config: makeDefaultConfig(),
          surfaceRole: 'sub-panel',
        });
        const subAc2 = trackAc();
        themeOpticsPlugin.mount(subHarness2.ctx, subAc2.signal);
        mockParentWin.postMessage.mockClear();
        window.dispatchEvent(
          new MessageEvent('message', {
            source: mockParentWin as unknown as MessageEventSource,
            data: { type: 'apogee:subpanel-gpu-glass-mode', enabled: true },
          })
        );
        await flushMicrotasks();

        const tinyMsg = getLastPublishedSurfacesMessage(mockParentWin.postMessage);
        expect(tinyMsg?.surfaces.filter((s) => s.id.startsWith('hive:')) ?? []).toHaveLength(0);
      } finally {
        if (origParentDesc) {
          Object.defineProperty(window, 'parent', origParentDesc);
        } else {
          Object.defineProperty(window, 'parent', { configurable: true, value: window });
        }
      }
    });

    it('emits calibrated Tier-1 edgeAccent semantics, empties progOverlayEl on GPU delegation, repopulates concentric SVG fallback with settled attrs on enabled:false, and republishes immediately on Dark <-> Light switch', async () => {
      glMock = installFullWebGL2And2DMock();

      const origParentDesc = Object.getOwnPropertyDescriptor(window, 'parent');
      const mockParentWin = { postMessage: vi.fn() };
      Object.defineProperty(window, 'parent', { configurable: true, value: mockParentWin });

      try {
        // Explicit Dark baseline
        document.documentElement.classList.add('dark');

        const hive = mountSwarmHiveDom(rects!, [
          { key: 'active', cx: 90, cy: 90, radius: 60, progress: 0.62, status: 'default' },
          { key: 'settled', cx: 230, cy: 90, radius: 60, progress: 1.0, status: 'full' },
          { key: 'settled-edge', cx: 370, cy: 90, radius: 60, progress: 0.999, status: 'default' },
          { key: 'selected', cx: 510, cy: 90, radius: 60, progress: 0.4, status: 'busy', selected: true },
          { key: 'bad0', cx: 90, cy: 240, radius: 60, progress: 0, status: 'bad' },
          { key: 'warn0', cx: 230, cy: 240, radius: 60, progress: 0, status: 'warn' },
          { key: 'busy0', cx: 370, cy: 240, radius: 60, progress: 0, status: 'busy' },
          { key: 'full0', cx: 510, cy: 240, radius: 60, progress: 0, status: 'full' },
          { key: 'default0', cx: 650, cy: 240, radius: 60, progress: 0, status: 'default' },
        ]);

        const subHarness = trackHarness({
          config: makeDefaultConfig(),
          surfaceRole: 'sub-panel',
        });
        const subAc = trackAc();
        themeOpticsPlugin.mount(subHarness.ctx, subAc.signal);

        // Enable Tier-1 GPU delegation from authenticated parent
        mockParentWin.postMessage.mockClear();
        window.dispatchEvent(
          new MessageEvent('message', {
            source: mockParentWin as unknown as MessageEventSource,
            data: { type: 'apogee:subpanel-gpu-glass-mode', enabled: true },
          })
        );
        await flushMicrotasks();

        const darkMsg = getLastPublishedSurfacesMessage(mockParentWin.postMessage);
        expect(darkMsg).toBeDefined();
        expect(darkMsg!.surfaces).toHaveLength(9);

        const byId = (msg: PublishedSurfacesEnvelope, key: string) => {
          const hit = msg.surfaces.find((s) => s.id === `hive:${key}`);
          expect(hit, `missing hive:${key}`).toBeDefined();
          return hit!;
        };

        const activeAccent = document.documentElement.style
          .getPropertyValue('--apogee-accent')
          .trim()
          .toLowerCase();
        expect(activeAccent.length).toBeGreaterThan(0);

        const darkActive = byId(darkMsg!, 'active').edgeAccent!;
        const darkSettled = byId(darkMsg!, 'settled').edgeAccent!;
        const darkSettledEdge = byId(darkMsg!, 'settled-edge').edgeAccent!;
        const darkSelected = byId(darkMsg!, 'selected').edgeAccent!;
        const darkBad0 = byId(darkMsg!, 'bad0').edgeAccent!;
        const darkWarn0 = byId(darkMsg!, 'warn0').edgeAccent!;
        const darkBusy0 = byId(darkMsg!, 'busy0').edgeAccent!;
        const darkFull0 = byId(darkMsg!, 'full0').edgeAccent!;
        const darkDefault0 = byId(darkMsg!, 'default0').edgeAccent;

        // 1. Calibrated active vs settled differentiation
        expect(darkActive).not.toBeNull();
        expect(darkActive.progress).toBeCloseTo(0.62, 3);
        expect(darkActive.outerHaloOpacity).toBeGreaterThan(0);

        expect(darkSettled).not.toBeNull();
        expect(darkSettled.progress).toBeCloseTo(1, 3);
        expect(darkSettled.outerHaloOpacity).toBe(0);
        expect(darkActive.intensity!).toBeGreaterThan(darkSettled.intensity!);

        expect(darkSettledEdge).not.toBeNull();
        expect(darkSettledEdge.progress).toBeCloseTo(0.999, 3);
        expect(darkSettledEdge.outerHaloOpacity).toBe(0);
        expect(darkActive.intensity!).toBeGreaterThan(darkSettledEdge.intensity!);

        // 2. Selected cell uses active theme --apogee-accent, progress === 1, outerHaloOpacity > 0
        expect(darkSelected).not.toBeNull();
        expect(darkSelected.color.toLowerCase()).toBe(activeAccent);
        expect(darkSelected.progress).toBe(1);
        expect(darkSelected.outerHaloOpacity).toBeGreaterThan(0);

        // 3. progress === 0 semantic cells vs default
        expect(darkBad0).not.toBeNull();
        expect(darkWarn0).not.toBeNull();
        expect(darkBusy0).not.toBeNull();
        expect(darkFull0).not.toBeNull();
        expect(darkBusy0.color.toLowerCase()).toBe(activeAccent);
        expect(darkFull0.outerHaloOpacity).toBe(0);
        expect(
          new Set([
            darkBad0.color.toLowerCase(),
            darkWarn0.color.toLowerCase(),
            darkBusy0.color.toLowerCase(),
            darkFull0.color.toLowerCase(),
          ]).size
        ).toBe(4);
        expect(darkDefault0, 'progress === 0 default cell MUST emit edgeAccent: null').toBeNull();

        // 4. While GPU-delegated: progOverlayEl MUST be strictly empty (0 SVG wire overlay clash)
        //    and 0 local SVG glass filters/layers exist
        const progOverlay = hive.hvStage.querySelector<SVGSVGElement>(
          '[data-apogee-hive-prog-overlay="1"]'
        );
        expect(progOverlay, 'progOverlayEl must exist behind .hv-svg').not.toBeNull();
        expect(progOverlay!.nextSibling).toBe(hive.hvSvg);
        expect(
          progOverlay!.children.length,
          'progOverlayEl MUST be strictly empty while GPU-delegated'
        ).toBe(0);
        expect(hive.hvStage.querySelector('[data-apogee-hive-glass-layer="1"]')).toBeNull();
        expect(document.querySelectorAll('filter')).toHaveLength(0);

        // 5. Switch Dark -> Light scheme: MUST immediately re-publish updated Light edgeAccent palette!
        mockParentWin.postMessage.mockClear();
        document.documentElement.classList.remove('dark');
        document.documentElement.classList.add('light');
        await flushMicrotasks();

        expect(document.documentElement.getAttribute('data-apogee-scheme')).toBe('light');
        const lightMsg = getLastPublishedSurfacesMessage(mockParentWin.postMessage);
        expect(
          lightMsg,
          'switching Dark -> Light MUST immediately re-publish apogee:subpanel-glass-surfaces'
        ).toBeDefined();

        const lightAccent = document.documentElement.style
          .getPropertyValue('--apogee-accent')
          .trim()
          .toLowerCase();
        expect(lightAccent).not.toBe(activeAccent);

        const lightActive = byId(lightMsg!, 'active').edgeAccent!;
        const lightSettled = byId(lightMsg!, 'settled').edgeAccent!;
        const lightSelected = byId(lightMsg!, 'selected').edgeAccent!;
        const lightBad0 = byId(lightMsg!, 'bad0').edgeAccent!;
        const lightWarn0 = byId(lightMsg!, 'warn0').edgeAccent!;
        const lightBusy0 = byId(lightMsg!, 'busy0').edgeAccent!;

        expect(lightActive.color.toLowerCase()).not.toBe(darkActive.color.toLowerCase());
        expect(lightSettled.color.toLowerCase()).not.toBe(darkSettled.color.toLowerCase());
        expect(lightSelected.color.toLowerCase()).toBe(lightAccent);
        expect(lightSelected.color.toLowerCase()).not.toBe(darkSelected.color.toLowerCase());
        expect(lightBad0.color.toLowerCase()).not.toBe(darkBad0.color.toLowerCase());
        expect(lightWarn0.color.toLowerCase()).not.toBe(darkWarn0.color.toLowerCase());
        expect(lightBusy0.color.toLowerCase()).toBe(lightAccent);
        // Active > settled intensity invariant holds in Light mode too
        expect(lightActive.intensity!).toBeGreaterThan(lightSettled.intensity!);
        expect(lightSettled.outerHaloOpacity).toBe(0);
        expect(lightActive.outerHaloOpacity).toBeGreaterThan(0);

        // Switch Light -> Dark back again: MUST immediately re-publish Dark palette values
        mockParentWin.postMessage.mockClear();
        document.documentElement.classList.remove('light');
        document.documentElement.classList.add('dark');
        await flushMicrotasks();

        expect(document.documentElement.getAttribute('data-apogee-scheme')).toBe('dark');
        const darkRestoredMsg = getLastPublishedSurfacesMessage(mockParentWin.postMessage);
        expect(darkRestoredMsg).toBeDefined();
        expect(byId(darkRestoredMsg!, 'active').edgeAccent!.color.toLowerCase()).toBe(
          darkActive.color.toLowerCase()
        );
        expect(byId(darkRestoredMsg!, 'selected').edgeAccent!.color.toLowerCase()).toBe(
          darkSelected.color.toLowerCase()
        );

        // Switching unified color preset (prism -> amber) updates selected & busy cells to amber --apogee-accent
        mockParentWin.postMessage.mockClear();
        const amberCfg = makeDefaultConfig({
          theme: { colorScheme: { mode: 'preset', preset: 'amber' } },
        });
        subHarness.setConfig(amberCfg);
        themeOpticsPlugin.onConfig?.(amberCfg);
        await flushMicrotasks();

        const amberAccent = document.documentElement.style
          .getPropertyValue('--apogee-accent')
          .trim()
          .toLowerCase();
        expect(amberAccent).not.toBe(activeAccent);
        const amberMsg = getLastPublishedSurfacesMessage(mockParentWin.postMessage);
        expect(amberMsg).toBeDefined();
        expect(byId(amberMsg!, 'selected').edgeAccent!.color.toLowerCase()).toBe(amberAccent);
        expect(byId(amberMsg!, 'busy0').edgeAccent!.color.toLowerCase()).toBe(amberAccent);

        // 6. Switch GPU delegation OFF (enabled: false) -> seamlessly repopulates Tier-2 concentric SVG overlay
        mockParentWin.postMessage.mockClear();
        window.dispatchEvent(
          new MessageEvent('message', {
            source: mockParentWin as unknown as MessageEventSource,
            data: { type: 'apogee:subpanel-gpu-glass-mode', enabled: false },
          })
        );
        await flushMicrotasks();

        // Parent receives empty surface clear
        const clearMsg = getLastPublishedSurfacesMessage(mockParentWin.postMessage);
        expect(clearMsg?.surfaces).toEqual([]);

        // Glass layer mounts strictly before progOverlayEl
        const glassLayer = hive.hvStage.querySelector('[data-apogee-hive-glass-layer="1"]');
        expect(glassLayer).not.toBeNull();
        expect(glassLayer!.nextSibling).toBe(progOverlay);
        expect(hive.hvStage.querySelectorAll('[data-apogee-hive-hex-host="1"]')).toHaveLength(9);

        // progOverlayEl repopulated with concentric rounded-hex paths (quadratic/curved rounded corners)
        expect(progOverlay!.children.length).toBeGreaterThan(0);
        const allOverlayPaths = Array.from(progOverlay!.querySelectorAll('path'));
        expect(allOverlayPaths.length).toBeGreaterThan(0);
        for (const p of allOverlayPaths) {
          const d = p.getAttribute('d') ?? '';
          expect(d.length, 'SVG path d must be non-empty').toBeGreaterThan(10);
          expect(d, 'rounded-hex path must include curved corner commands (Q/A/C)').toMatch(/[QAC]/);
        }

        // Exact settled vs partial filament classification:
        // Progress > 0.001 cells = active (0.62), settled (1.0), settled-edge (0.999), selected (0.4) -> 4 cells total
        // Settled (p >= 0.999) = settled, settled-edge -> 2 cells ONLY
        // Partial (0 < p < 0.999) = active, selected -> 2 cells ONLY
        const filaments = Array.from(progOverlay!.querySelectorAll('[data-apogee-hive-filament="1"]'));
        const filamentGlows = Array.from(
          progOverlay!.querySelectorAll('[data-apogee-hive-filament-glow="1"]')
        );
        const tracks = Array.from(progOverlay!.querySelectorAll('[data-apogee-hive-track="1"]'));

        expect(filaments).toHaveLength(4);
        expect(filamentGlows).toHaveLength(4);
        expect(tracks, 'background progress track emitted ONLY for partial (unsettled) cells').toHaveLength(2);

        const settledFilaments = filaments.filter(
          (el) => el.getAttribute('data-apogee-hive-settled') === '1'
        );
        const partialFilaments = filaments.filter(
          (el) => el.getAttribute('data-apogee-hive-settled') === null
        );
        expect(settledFilaments).toHaveLength(2);
        expect(partialFilaments).toHaveLength(2);

        for (const el of settledFilaments) {
          const dash = Number.parseFloat((el.getAttribute('stroke-dasharray') ?? '').split(/\s+/)[0]);
          expect(dash, 'settled filament must have progress >= 0.999').toBeGreaterThanOrEqual(0.999);
        }
        for (const el of partialFilaments) {
          const dash = Number.parseFloat((el.getAttribute('stroke-dasharray') ?? '').split(/\s+/)[0]);
          expect(dash, 'partial filament must NOT be settled (< 0.999)').toBeLessThan(0.999);
          expect(dash).toBeGreaterThan(0.001);
        }

        const settledGlows = filamentGlows.filter(
          (el) => el.getAttribute('data-apogee-hive-settled') === '1'
        );
        expect(settledGlows).toHaveLength(2);

        // Selection halo & glow emitted for the 1 selected cell
        expect(progOverlay!.querySelectorAll('[data-apogee-hive-sel-halo="1"]')).toHaveLength(1);
        expect(progOverlay!.querySelectorAll('[data-apogee-hive-sel-glow="1"]')).toHaveLength(1);

        // Toggle GPU delegation BACK ON -> progOverlayEl empties again with 0 SVG filters
        window.dispatchEvent(
          new MessageEvent('message', {
            source: mockParentWin as unknown as MessageEventSource,
            data: { type: 'apogee:subpanel-gpu-glass-mode', enabled: true },
          })
        );
        await flushMicrotasks();
        expect(progOverlay!.children.length).toBe(0);
        expect(hive.hvStage.querySelector('[data-apogee-hive-glass-layer="1"]')).toBeNull();
        expect(document.querySelectorAll('filter')).toHaveLength(0);

        // Clean zero-residue teardown on abort
        subAc.abort();
        await flushMicrotasks();
        expect(hive.hvStage.querySelector('[data-apogee-hive-prog-overlay="1"]')).toBeNull();
        expect(hive.hvStage.querySelector('[data-apogee-hive-glass-layer="1"]')).toBeNull();
        expect(hive.hvStage.getAttribute('data-apogee-hive-glass-active')).toBeNull();
        expect(hive.hvSvg.getAttribute('data-apogee-hive-svg')).toBeNull();
        expect(hive.hvBees.getAttribute('data-apogee-hive-bees')).toBeNull();
        expect(hive.selRing.getAttribute('data-apogee-hive-sel-hidden')).toBeNull();
      } finally {
        if (origParentDesc) {
          Object.defineProperty(window, 'parent', origParentDesc);
        } else {
          Object.defineProperty(window, 'parent', { configurable: true, value: window });
        }
      }
    });

    it('Primary bridge receiver rejects foreign/unauthenticated ev.source and strictly clamps/sanitizes malformed or spoofed edgeAccent payloads before GpuGlassCompositor', async () => {
      glMock = installFullWebGL2And2DMock();
      mountStageEl();

      const dom = mountWorkbenchDom(rects!, { top: 46, left: 316, width: 800, height: 956 });
      attachScrollMetrics(dom.autoScroll, { scrollTop: 0, scrollHeight: 800, clientHeight: 800 });

      const sidePanel = document.createElement('div');
      sidePanel.setAttribute('data-side-panel-body', 'true');
      const swarmIframe = document.createElement('iframe');
      const iframeRect = { left: 1120, top: 46, width: 791, height: 956 };
      rects!.set(swarmIframe, iframeRect);

      const fakeIframeWin = { postMessage: vi.fn() };
      Object.defineProperty(swarmIframe, 'contentWindow', {
        configurable: true,
        value: fakeIframeWin,
      });
      sidePanel.appendChild(swarmIframe);
      dom.sheet.appendChild(sidePanel);

      const primaryHarness = trackHarness({
        config: makeDefaultConfig(),
        surfaceRole: 'primary',
      });
      vi.spyOn(primaryHarness.host, 'collectSubPanelIframes').mockReturnValue([
        {
          iframe: swarmIframe,
          rect: iframeRect,
          targetOrigin: 'plugin://swarm',
        },
      ]);

      const replaceSpy = vi.spyOn(SoftGlassEngine.prototype, 'replaceGpuOwnerSurfaces');

      const primaryAc = trackAc();
      themeOpticsPlugin.mount(primaryHarness.ctx, primaryAc.signal);
      raf!.flushAll();
      await flushMicrotasks();
      raf!.flushAll();

      expect(document.documentElement.getAttribute('data-apogee-gpu-glass-active')).toBe('1');

      // 1. Foreign / unauthenticated sources (unknown window + null source) MUST be strictly rejected
      //    for BOTH apogee:subpanel-glass-surfaces AND apogee:subpanel-glass-ready
      glMock.clearGpuDraws();
      replaceSpy.mockClear();
      const foreignWin = { postMessage: vi.fn() };
      window.dispatchEvent(
        new MessageEvent('message', {
          source: foreignWin as unknown as MessageEventSource,
          data: { type: 'apogee:subpanel-glass-ready' },
        })
      );
      expect(foreignWin.postMessage).not.toHaveBeenCalled();

      for (const badSource of [foreignWin as unknown as MessageEventSource, null]) {
        window.dispatchEvent(
          new MessageEvent('message', {
            source: badSource,
            data: {
              type: 'apogee:subpanel-glass-surfaces',
              clipTopPx: 48,
              surfaces: [
                {
                  id: 'hive:spoofed-foreign',
                  left: 40,
                  top: 100,
                  width: 120,
                  height: 104,
                  cornerRadius: 12,
                  squircleExponent: 2,
                  shape: { kind: 'hexagon', orientation: 'flat-top' },
                  edgeAccent: {
                    color: '#ff0000',
                    progress: 1,
                    intensity: 1.5,
                    washOpacity: 0.2,
                    outerHaloOpacity: 1,
                  },
                },
              ],
            },
          })
        );
      }
      expect(glMock.gpuGlassDraws).toHaveLength(0);
      expect(replaceSpy).not.toHaveBeenCalled();

      // 2. Authenticated iframe sends hostile / out-of-range / malformed edgeAccent batch
      glMock.clearGpuDraws();
      replaceSpy.mockClear();
      const oversizedColor = `rgb(10, 20, 30)${'Z'.repeat(240)}`;
      window.dispatchEvent(
        new MessageEvent('message', {
          source: fakeIframeWin as unknown as MessageEventSource,
          data: {
            type: 'apogee:subpanel-glass-surfaces',
            clipTopPx: 48,
            surfaces: [
              {
                id: 'hive:clamped',
                left: 20,
                top: 80,
                width: 120,
                height: 104,
                cornerRadius: 999, // spoofed extreme radius -> clamped <= 64
                squircleExponent: 99, // spoofed extreme squircle -> clamped <= 8
                shape: { kind: 'hexagon', orientation: 'flat-top' },
                zOrder: 5,
                edgeAccent: {
                  color: '  #3cd49a  ',
                  progress: 50, // -> 1
                  intensity: 99, // -> 1.5
                  washOpacity: 5, // -> 0.25
                  outerHaloOpacity: 9, // -> 1
                  startAngleDeg: -90, // -> -PI/2
                },
              },
              {
                id: 'hive:nonfinite',
                left: 160,
                top: 80,
                width: 120,
                height: 104,
                cornerRadius: 12,
                squircleExponent: 2,
                shape: { kind: 'hexagon', orientation: 'flat-top' },
                zOrder: 6,
                edgeAccent: {
                  color: '#ff0088',
                  progress: 0.5,
                  intensity: Number.NaN, // -> fallback 1
                  washOpacity: -1, // -> 0
                  outerHaloOpacity: Number.POSITIVE_INFINITY, // -> 0
                  startAngleDeg: Number.NEGATIVE_INFINITY, // -> -120 deg
                },
              },
              {
                id: 'hive:inactive-dropped',
                left: 300,
                top: 80,
                width: 120,
                height: 104,
                cornerRadius: 12,
                squircleExponent: 2,
                shape: { kind: 'hexagon', orientation: 'flat-top' },
                zOrder: 7,
                edgeAccent: {
                  color: '#3cd49a',
                  progress: 0.0005,
                  intensity: 1,
                  washOpacity: 0.0005,
                  outerHaloOpacity: 1,
                },
              },
              {
                id: 'hive:non-object-ea',
                left: 440,
                top: 80,
                width: 120,
                height: 104,
                cornerRadius: 12,
                squircleExponent: 2,
                shape: { kind: 'hexagon', orientation: 'flat-top' },
                zOrder: 8,
                edgeAccent: 'spoofed-string' as unknown,
              },
              {
                id: 'hive:oversized-color',
                left: 580,
                top: 80,
                width: 120,
                height: 104,
                cornerRadius: 12,
                squircleExponent: 2,
                shape: { kind: 'hexagon', orientation: 'flat-top' },
                zOrder: 9,
                edgeAccent: {
                  color: oversizedColor,
                  progress: 0.8,
                  intensity: 0.75,
                  washOpacity: 0.04,
                  outerHaloOpacity: 0.2,
                  startAngleDeg: -120,
                },
              },
              {
                id: 'hive:clean-null-after',
                left: 20,
                top: 220,
                width: 120,
                height: 104,
                cornerRadius: 12,
                squircleExponent: 2,
                shape: { kind: 'hexagon', orientation: 'flat-top' },
                zOrder: 10,
                edgeAccent: null,
              },
            ],
          },
        })
      );

      // Verify sanitized descriptors passed into SoftGlassEngine.replaceGpuOwnerSurfaces
      expect(replaceSpy).toHaveBeenCalledTimes(1);
      const passedSurfaces = replaceSpy.mock.calls[0][1];
      expect(passedSurfaces).toHaveLength(6);

      const passedClamped = passedSurfaces.find((s) => s.id.endsWith(':hive:clamped'))!;
      expect(passedClamped.cornerRadius).toBeLessThanOrEqual(64);
      expect(passedClamped.squircleExponent).toBeLessThanOrEqual(8);
      expect(passedClamped.edgeAccent).toEqual({
        color: '#3cd49a',
        progress: 1,
        startAngleDeg: -90,
        intensity: 1.5,
        washOpacity: 0.25,
        outerHaloOpacity: 1,
      });

      const passedNonFinite = passedSurfaces.find((s) => s.id.endsWith(':hive:nonfinite'))!;
      expect(passedNonFinite.edgeAccent).toEqual({
        color: '#ff0088',
        progress: 0.5,
        startAngleDeg: -120,
        intensity: 1,
        washOpacity: 0,
        outerHaloOpacity: 0,
      });

      const passedInactive = passedSurfaces.find((s) => s.id.endsWith(':hive:inactive-dropped'))!;
      expect(passedInactive.edgeAccent).toBeNull();

      const passedNonObj = passedSurfaces.find((s) => s.id.endsWith(':hive:non-object-ea'))!;
      expect(passedNonObj.edgeAccent).toBeNull();

      const passedOversized = passedSurfaces.find((s) => s.id.endsWith(':hive:oversized-color'))!;
      expect(passedOversized.edgeAccent).not.toBeNull();
      expect(passedOversized.edgeAccent!.color.length).toBeLessThanOrEqual(64);

      // Verify exact clamped GPU uniforms reached GpuGlassCompositor with zero state bleed
      const drawAtLocal = (localLeft: number, localTop: number) =>
        glMock!.gpuGlassDraws.find(
          (d) =>
            Math.abs(d.quadRect[0] - (iframeRect.left + localLeft)) <= 0.5 &&
            Math.abs(d.quadRect[1] - (iframeRect.top + localTop)) <= 0.5
        );

      const dClamped = drawAtLocal(20, 80);
      expect(dClamped).toBeDefined();
      expect(dClamped!.shapeKind).toBe(4);
      expect(dClamped!.edgeAccentColor[0]).toBeCloseTo(0x3c / 255, 5);
      expect(dClamped!.edgeAccentColor[1]).toBeCloseTo(0xd4 / 255, 5);
      expect(dClamped!.edgeAccentColor[2]).toBeCloseTo(0x9a / 255, 5);
      expect(dClamped!.edgeAccentColor[3]).toBeCloseTo(1.5, 5);
      expect(dClamped!.edgeAccentParams[0]).toBeCloseTo(1, 5);
      expect(dClamped!.edgeAccentParams[1]).toBeCloseTo(-Math.PI / 2, 5);
      expect(dClamped!.edgeAccentParams[2]).toBeCloseTo(0.25, 5);
      expect(dClamped!.edgeAccentParams[3]).toBeCloseTo(1, 5);

      const dNonFinite = drawAtLocal(160, 80);
      expect(dNonFinite).toBeDefined();
      expect(dNonFinite!.edgeAccentColor[3]).toBeCloseTo(1, 5);
      expect(dNonFinite!.edgeAccentParams[0]).toBeCloseTo(0.5, 5);
      expect(dNonFinite!.edgeAccentParams[1]).toBeCloseTo((-120 * Math.PI) / 180, 5);
      expect(dNonFinite!.edgeAccentParams[2]).toBeCloseTo(0, 5);
      expect(dNonFinite!.edgeAccentParams[3]).toBeCloseTo(0, 5);

      const dInactive = drawAtLocal(300, 80);
      expect(dInactive).toBeDefined();
      expect(dInactive!.edgeAccentColor).toEqual([0, 0, 0, 0]);
      expect(dInactive!.edgeAccentParams).toEqual([0, 0, 0, 0]);

      const dNonObj = drawAtLocal(440, 80);
      expect(dNonObj).toBeDefined();
      expect(dNonObj!.edgeAccentColor).toEqual([0, 0, 0, 0]);
      expect(dNonObj!.edgeAccentParams).toEqual([0, 0, 0, 0]);

      const dCleanNull = drawAtLocal(20, 220);
      expect(dCleanNull).toBeDefined();
      expect(dCleanNull!.edgeAccentColor).toEqual([0, 0, 0, 0]);
      expect(dCleanNull!.edgeAccentParams).toEqual([0, 0, 0, 0]);

      expect(glMock.nonFiniteUniforms).toEqual([]);
      expect(glMock.getImageDataCalls()).toBe(0);
    });

    it('enforces theme.css hygiene (0 -webkit-* properties, 0 border-radius, 0 raw host selectors) and presence of settled & light-scheme Hive rules in raw and LightningCSS-minified output', () => {
      const rawNoComments = stripCssComments(REAL_THEME_CSS);
      const minified = new TextDecoder().decode(
        lightningTransform({
          filename: 'theme.css',
          code: Buffer.from(REAL_THEME_CSS, 'utf8'),
          minify: true,
        }).code
      );

      for (const [label, css] of [
        ['raw', rawNoComments],
        ['lightningcss-minified', minified],
      ] as const) {
        // Strict hygiene bans
        expect(css, `${label}: zero -webkit-* CSS properties`).not.toMatch(
          /(?:^|[;{])\s*-webkit-[a-z-]+\s*:/i
        );
        expect(css, `${label}: zero border-radius`).not.toMatch(/border-radius\s*:/i);
        expect(css, `${label}: zero raw data-testid=`).not.toMatch(/data-testid\s*=/i);
        expect(css, `${label}: zero raw .agy-`).not.toMatch(/(?:^|[^\w-])\.agy-/);

        const blocks = extractCssRuleBlocks(css);
        const parseOpacity = (body: string): number => {
          const m = /opacity\s*:\s*([0-9.]+)/i.exec(body);
          return m ? Number.parseFloat(m[1]) : Number.NaN;
        };

        // 1. Active vs Settled Hive filament & filament-glow rules
        const activeFilament = blocks.find(
          (b) =>
            /\[data-apogee-hive-prog-overlay\s*=\s*['"]?1['"]?\]/.test(b.selector) &&
            /\[data-apogee-hive-filament\s*=\s*['"]?1['"]?\]/.test(b.selector) &&
            !/data-apogee-hive-settled/.test(b.selector) &&
            !/data-apogee-scheme\s*=\s*['"]?light['"]?/.test(b.selector)
        );
        const settledFilament = blocks.find(
          (b) =>
            /\[data-apogee-hive-prog-overlay\s*=\s*['"]?1['"]?\]/.test(b.selector) &&
            /\[data-apogee-hive-filament\s*=\s*['"]?1['"]?\]\[data-apogee-hive-settled\s*=\s*['"]?1['"]?\]/.test(
              b.selector
            )
        );
        expect(activeFilament, `${label}: missing active Hive filament rule`).toBeDefined();
        expect(settledFilament, `${label}: missing settled Hive filament rule`).toBeDefined();
        expect(parseOpacity(settledFilament!.body)).toBeLessThan(parseOpacity(activeFilament!.body));

        const activeGlow = blocks.find(
          (b) =>
            /\[data-apogee-hive-prog-overlay\s*=\s*['"]?1['"]?\]/.test(b.selector) &&
            /\[data-apogee-hive-filament-glow\s*=\s*['"]?1['"]?\]/.test(b.selector) &&
            !/data-apogee-hive-settled/.test(b.selector) &&
            !/data-apogee-scheme\s*=\s*['"]?light['"]?/.test(b.selector)
        );
        const settledGlow = blocks.find(
          (b) =>
            /\[data-apogee-hive-prog-overlay\s*=\s*['"]?1['"]?\]/.test(b.selector) &&
            /\[data-apogee-hive-filament-glow\s*=\s*['"]?1['"]?\]\[data-apogee-hive-settled\s*=\s*['"]?1['"]?\]/.test(
              b.selector
            )
        );
        expect(activeGlow, `${label}: missing active Hive filament-glow rule`).toBeDefined();
        expect(settledGlow, `${label}: missing settled Hive filament-glow rule`).toBeDefined();
        expect(parseOpacity(settledGlow!.body)).toBeLessThan(parseOpacity(activeGlow!.body));

        // 2. Light-scheme Hive rules (washes, track, filament, filament-glow)
        for (const wash of ['full', 'busy', 'warn', 'bad', 'sel'] as const) {
          const lightWash = blocks.find(
            (b) =>
              /data-apogee-scheme\s*=\s*['"]?light['"]?/.test(b.selector) &&
              /\[data-apogee-hive-prog-overlay\s*=\s*['"]?1['"]?\]/.test(b.selector) &&
              new RegExp(`\\[data-apogee-hive-wash\\s*=\\s*['"]?${wash}['"]?\\]`).test(b.selector)
          );
          expect(lightWash, `${label}: missing light-scheme Hive wash="${wash}" rule`).toBeDefined();
        }

        const lightTrack = blocks.find(
          (b) =>
            /data-apogee-scheme\s*=\s*['"]?light['"]?/.test(b.selector) &&
            /\[data-apogee-hive-prog-overlay\s*=\s*['"]?1['"]?\]/.test(b.selector) &&
            /\[data-apogee-hive-track\s*=\s*['"]?1['"]?\]/.test(b.selector)
        );
        expect(lightTrack, `${label}: missing light-scheme Hive track rule`).toBeDefined();

        const lightFilament = blocks.find(
          (b) =>
            /data-apogee-scheme\s*=\s*['"]?light['"]?/.test(b.selector) &&
            /\[data-apogee-hive-prog-overlay\s*=\s*['"]?1['"]?\]/.test(b.selector) &&
            /\[data-apogee-hive-filament\s*=\s*['"]?1['"]?\]/.test(b.selector)
        );
        expect(lightFilament, `${label}: missing light-scheme Hive filament rule`).toBeDefined();

        const lightGlow = blocks.find(
          (b) =>
            /data-apogee-scheme\s*=\s*['"]?light['"]?/.test(b.selector) &&
            /\[data-apogee-hive-prog-overlay\s*=\s*['"]?1['"]?\]/.test(b.selector) &&
            /\[data-apogee-hive-filament-glow\s*=\s*['"]?1['"]?\]/.test(b.selector)
        );
        expect(lightGlow, `${label}: missing light-scheme Hive filament-glow rule`).toBeDefined();
      }
    });
  });
});
