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
      opacity: 1,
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
  shapeKind: number;
  openEdges: [number, number, number, number];
  surfaceOpacity: number;
  scissor: [number, number, number, number] | null;
}

interface FullWebGL2And2DMock {
  readonly gpuGlassDraws: GpuGlassDrawRecord[];
  readonly getImageDataCalls: () => number;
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
              shapeKind: Number(uniformValues.get('uShapeKind') ?? 0),
              openEdges: (uniformValues.get('uOpenEdges') as [number, number, number, number]) ?? [
                0, 0, 0, 0,
              ],
              surfaceOpacity: Number(uniformValues.get('uSurfaceOpacity') ?? 1),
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
    getImageDataCalls: () => getImageDataCalls,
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
        expect(el.getAttribute('data-apogee-glass-role')).toBe(role);
        expect(el.getAttribute('data-apogee-glass-host')).toBeNull();
      }

      // Strictly 0 Tier-2 leaf-plates or local point-light canvases inside autoscroll-viewport
      expect(dom.autoScroll.querySelectorAll('[data-apogee-glass-plate="1"]')).toHaveLength(0);
      expect(dom.autoScroll.querySelectorAll('.sg-point-light-local')).toHaveLength(0);

      // Meanwhile Prompt Composer stays Tier-2 SVG leaf-plate (steady-state count = 1)
      expect(dom.composerCard.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(dom.composerCard.getAttribute('data-apogee-gpu-glass-host')).toBeNull();
      expect(dom.composerCard.querySelectorAll(':scope > [data-apogee-glass-plate="1"]')).toHaveLength(1);

      // Verify initial projection (scrollTop = 0, at top -> bottom fade 28px, top fade 0px)
      const vpClip = [
        dom.vpRect.left,
        dom.vpRect.top,
        dom.vpRect.left + dom.vpRect.width,
        dom.vpRect.top + dom.vpRect.height,
      ];
      for (const [, role, baseTop, width, height] of allFour) {
        const draw = findDrawForCard(glMock.gpuGlassDraws, cards.left, width, height);
        expect(draw, `${role} missing GPU draw at scrollTop=0`).toBeDefined();
        expect(draw!.quadRect[1]).toBeCloseTo(baseTop, 1);
        expect(draw!.clipRect).toEqual(vpClip);
        expect(draw!.edgeFade[0]).toBeCloseTo(0, 1);
        expect(draw!.edgeFade[1]).toBeCloseTo(28, 1);
      }

      // Rapid scroll steps: verify every card's uQuadRect.y translates accurately by -scrollTop
      const scrollSteps: Array<{ st: number; fadeTop: number; fadeBottom: number }> = [
        { st: 14, fadeTop: 14, fadeBottom: 28 },
        { st: 135, fadeTop: 28, fadeBottom: 28 },
        { st: 320, fadeTop: 28, fadeBottom: 28 },
        { st: 90, fadeTop: 28, fadeBottom: 28 },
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
          expect(draw!.clipRect).toEqual(vpClip);
          expect(draw!.edgeFade[0]).toBeCloseTo(step.fadeTop, 1);
          expect(draw!.edgeFade[1]).toBeCloseTo(step.fadeBottom, 1);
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
      expect(topDraw?.edgeFade).toEqual([0, 28]);

      // 3. Progressive top ramp inside 0..28px (scrollTop = 10)
      await scrollAndSync({ scrollTop: 10 });
      expect(dom.autoScroll.getAttribute('data-apogee-conv-fade-vp')).toBe('both');
      expect(dom.autoScroll.style.getPropertyValue('--apogee-vp-fade-top')).toBe('10px');
      expect(dom.autoScroll.style.getPropertyValue('--apogee-vp-fade-bottom')).toBe('28px');
      assertZeroChildFades('progressive top ramp 10px');
      const rampTopDraw = findDrawForCard(glMock.gpuGlassDraws, cards.left, 640, 48);
      expect(rampTopDraw?.edgeFade).toEqual([10, 28]);

      // 4. Mid-scroll (scrollTop = 250, remainingBottom = 950 > 28)
      await scrollAndSync({ scrollTop: 250 });
      expect(dom.autoScroll.getAttribute('data-apogee-conv-fade-vp')).toBe('both');
      expect(dom.autoScroll.style.getPropertyValue('--apogee-vp-fade-top')).toBe('28px');
      expect(dom.autoScroll.style.getPropertyValue('--apogee-vp-fade-bottom')).toBe('28px');
      assertZeroChildFades('mid-scroll');
      const midDraw = findDrawForCard(glMock.gpuGlassDraws, cards.left, 640, 110);
      expect(midDraw?.edgeFade).toEqual([28, 28]);

      // 5. Progressive bottom ramp inside 0..28px (remainingBottom = 12 -> scrollTop = 1188)
      // Place a card visible near bottom so we can also inspect GPU uEdgeFade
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
      expect(rampBottomDraw?.edgeFade).toEqual([28, 12]);

      // 6a. Exact bottom (remainingBottom === 0 -> scrollTop = 1200)
      await scrollAndSync({ scrollTop: 1200 });
      expect(dom.autoScroll.getAttribute('data-apogee-conv-fade-vp')).toBe('top');
      expect(dom.autoScroll.style.getPropertyValue('--apogee-vp-fade-top')).toBe('28px');
      expect(dom.autoScroll.style.getPropertyValue('--apogee-vp-fade-bottom')).toBe('');
      assertZeroChildFades('exact bottom 0');
      const exactBottomDraw = findDrawForCard(glMock.gpuGlassDraws, 460, 590, 90);
      expect(exactBottomDraw?.edgeFade).toEqual([28, 0]);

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
          expect(draw!.edgeFade).toEqual([28, 28]);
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
});
