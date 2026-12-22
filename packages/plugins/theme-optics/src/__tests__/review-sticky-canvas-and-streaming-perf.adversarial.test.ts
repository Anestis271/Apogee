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
  SoftGlassEngine,
  clampGpuGlassSurfaceToBounds,
  clearSoftGlassModuleCaches,
  getSharedSoftGlassEngine,
  getSharedSoftGlassRefCount,
  releaseSharedSoftGlassEngine,
  sameGpuSurfaceDescriptor,
  type GpuGlassSurfaceDescriptor,
} from '@apogee/soft-glass';
import themeOpticsPlugin from '../index';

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

  const lookup = (el: Element): BoxSpec | null => {
    const direct = byElement.get(el);
    return direct ? direct() : null;
  };

  Element.prototype.getBoundingClientRect = function (this: Element): DOMRect {
    callCount += 1;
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
  isObserved(el: Element): boolean;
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
    isObserved(el: Element): boolean {
      for (const inst of instances) {
        if (inst.targets.has(el)) return true;
      }
      return false;
    },
    restore() {
      instances.clear();
      window.ResizeObserver = origWinRO;
      globalThis.ResizeObserver = origGlobalRO;
    },
  };
}

interface RecordedWaapiAnimation {
  readonly target: Element;
  readonly keyframes: Keyframe[] | PropertyIndexedKeyframes | null;
  readonly options: KeyframeAnimationOptions | number | undefined;
  readonly cancel: ReturnType<typeof vi.fn>;
  readonly triggerFinish: () => void;
  get playState(): AnimationPlayState;
}

interface WaapiSpyHarness {
  readonly allCalls: RecordedWaapiAnimation[];
  finishAll(): void;
  clear(): void;
  restore(): void;
}

function installWaapiSpy(): WaapiSpyHarness {
  const origElemAnimate = Element.prototype.animate;
  const origHtmlAnimate = HTMLElement.prototype.animate;
  const allCalls: RecordedWaapiAnimation[] = [];
  const active = new Set<RecordedWaapiAnimation>();

  const mockAnimate = vi.fn(function (
    this: Element,
    keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
    options?: KeyframeAnimationOptions | number
  ): Animation {
    let state: AnimationPlayState = 'running';
    const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
    let resolveFinished!: (anim: Animation) => void;
    const finished = new Promise<Animation>((res) => {
      resolveFinished = res;
    });

    const dispatch = (type: string) => {
      const ev = new Event(type);
      if (type === 'finish') {
        animObj.onfinish?.(ev as AnimationPlaybackEvent);
      } else if (type === 'cancel') {
        animObj.oncancel?.(ev as AnimationPlaybackEvent);
      }
      for (const cb of Array.from(listeners.get(type) ?? [])) {
        if (typeof cb === 'function') cb.call(animObj, ev);
        else if (typeof cb.handleEvent === 'function') cb.handleEvent(ev);
      }
    };

    const cancel = vi.fn(() => {
      if (state === 'idle') return;
      state = 'idle';
      active.delete(record);
      dispatch('cancel');
    });
    const triggerFinish = () => {
      if (state === 'finished') return;
      state = 'finished';
      active.delete(record);
      resolveFinished(animObj);
      dispatch('finish');
    };
    const finish = vi.fn(() => triggerFinish());

    const animObj = {
      get playState() {
        return state;
      },
      set playState(next: AnimationPlayState) {
        state = next;
      },
      currentTime: 0,
      finished,
      cancel,
      finish,
      addEventListener: vi.fn((type: string, cb: EventListenerOrEventListenerObject) => {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(cb);
      }),
      removeEventListener: vi.fn((type: string, cb: EventListenerOrEventListenerObject) => {
        listeners.get(type)?.delete(cb);
      }),
      onfinish: null as ((ev: AnimationPlaybackEvent) => void) | null,
      oncancel: null as ((ev: AnimationPlaybackEvent) => void) | null,
    } as unknown as Animation;

    const record: RecordedWaapiAnimation = {
      target: this,
      keyframes,
      options,
      cancel,
      triggerFinish,
      get playState() {
        return state;
      },
    };
    allCalls.push(record);
    active.add(record);
    return animObj;
  });

  Element.prototype.animate = mockAnimate as typeof Element.prototype.animate;
  if (Object.prototype.hasOwnProperty.call(HTMLElement.prototype, 'animate')) {
    HTMLElement.prototype.animate = mockAnimate as typeof HTMLElement.prototype.animate;
  }

  return {
    allCalls,
    finishAll() {
      for (const rec of Array.from(active)) {
        rec.triggerFinish();
      }
    },
    clear() {
      allCalls.length = 0;
    },
    restore() {
      active.clear();
      Element.prototype.animate = origElemAnimate;
      HTMLElement.prototype.animate = origHtmlAnimate;
    },
  };
}

interface GpuGlassDrawRecord {
  programKind: string;
  quadRect: [number, number, number, number];
  clipRect: [number, number, number, number];
  edgeFade: [number, number];
  drawOffset: [number, number];
  surfaceOpacity: number;
  rawPassthrough: number;
  scissor: [number, number, number, number] | null;
}

interface FullWebGL2And2DMock {
  readonly gpuGlassDraws: GpuGlassDrawRecord[];
  readonly nonFiniteUniforms: Array<{ name: string; value: unknown }>;
  readonly getImageDataCalls: () => number;
  readonly getBlitDrawImageCount: (canvas: HTMLCanvasElement) => number;
  readonly getBlitDrawImageCalls: (canvas: HTMLCanvasElement) => unknown[][];
  clearGpuDraws(): void;
  setGpuContextLost(lost: boolean): void;
  restore(): void;
}

function installFullWebGL2And2DMock(): FullWebGL2And2DMock {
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
          if (joined.includes('uZoneBColor') && !joined.includes('uQuadRect')) {
            programKind.set(prog, 'stage-normalize');
          } else if (joined.includes('uQuadRect') && joined.includes('uBrowserHoleCount')) {
            programKind.set(prog, joined.includes('uBlurLevel') || joined.includes('uShapeKind') ? 'glass' : 'raw-passthrough');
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
          if (canvasRef.id === GPU_GLASS_CANVAS_ID && boundFbo === null && currentProgram) {
            const kind = programKind.get(currentProgram) ?? 'other';
            if (kind === 'glass' || kind === 'raw-passthrough') {
              gpuGlassDraws.push({
                programKind: kind,
                quadRect: (uniformValues.get('uQuadRect') as [number, number, number, number]) ?? [
                  0, 0, 0, 0,
                ],
                clipRect: (uniformValues.get('uClipRect') as [number, number, number, number]) ?? [
                  0, 0, 0, 0,
                ],
                edgeFade: (uniformValues.get('uEdgeFade') as [number, number]) ?? [0, 0],
                drawOffset: (uniformValues.get('uDrawOffset') as [number, number]) ?? [0, 0],
                surfaceOpacity: Number(uniformValues.get('uSurfaceOpacity') ?? 1),
                rawPassthrough: Number(
                  uniformValues.get('uRawStagePassthrough') ??
                    uniformValues.get('uRawPassthrough') ??
                    (kind === 'raw-passthrough' ? 1 : 0)
                ),
                scissor: scissorEnabled && currentScissor ? [...currentScissor] : null,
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
    getBlitDrawImageCalls(canvas: HTMLCanvasElement) {
      const ctx2d = ctx2dByCanvas.get(canvas);
      if (!ctx2d) return [];
      const fn = ctx2d.drawImage as unknown as ReturnType<typeof vi.fn>;
      return [...(fn.mock?.calls ?? [])];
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
    },
    dispose() {
      stateListeners.clear();
      domHub.dispose();
      perf.dispose();
      fontLoader.dispose();
    },
  };
}

function mountStageEl(rects: RectRegistry, width = 1600, height = 960): {
  stage: HTMLElement;
  stageCanvas: HTMLCanvasElement;
} {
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
  return { stage, stageCanvas };
}

function collectAllApogeeAttributes(extraRoots: Element[] = []): Array<{
  tag: string;
  attr: string;
  value: string;
}> {
  const seen = new Set<Element>();
  const all: Element[] = [document.documentElement, ...Array.from(document.querySelectorAll('*'))];
  for (const r of extraRoots) {
    all.push(r, ...Array.from(r.querySelectorAll('*')));
  }
  const found: Array<{ tag: string; attr: string; value: string }> = [];
  for (const el of all) {
    if (seen.has(el)) continue;
    seen.add(el);
    for (const attr of Array.from(el.attributes)) {
      if (attr.name.startsWith('data-apogee-')) {
        found.push({ tag: el.tagName, attr: attr.name, value: attr.value });
      }
    }
  }
  return found;
}

async function flushMicrotasks(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

function mountWorkbenchWithSplitAndReview(
  rects: RectRegistry,
  options?: {
    overlaidWidth?: () => number;
    slidingLeft?: () => number;
    slidingWidth?: () => number;
  }
) {
  const getOverlaidW = options?.overlaidWidth ?? (() => 720);
  const getSlidingLeft = options?.slidingLeft ?? (() => 1000);
  const getSlidingW = options?.slidingWidth ?? (() => 600);

  const shell = document.createElement('div');
  shell.className = 'agy-shell';

  const insetShell = document.createElement('div');
  insetShell.className = 'agy-inset-shell';
  insetShell.style.setProperty('--card-radius', '12px');

  const sidebarNav = document.createElement('div');
  sidebarNav.setAttribute('role', 'navigation');
  sidebarNav.className = 'bg-sidebar';
  rects.set(sidebarNav, { top: 0, left: 0, width: 280, height: 960 });

  const sheet = document.createElement('div');
  sheet.className = 'agy-sheet';
  rects.set(sheet, { top: 0, left: 280, width: 1320, height: 960 });

  const auxSplit = document.createElement('div');
  auxSplit.setAttribute('data-testid', 'aux-pane-split');
  auxSplit.setAttribute('data-split-three-layer-slide', 'true');
  rects.set(auxSplit, { top: 0, left: 280, width: 1320, height: 960 });

  // Main overlaid pane
  const overlaidPane = document.createElement('div');
  overlaidPane.setAttribute('data-split-fill-edge', 'right');
  rects.set(overlaidPane, () => ({ top: 0, left: 280, width: getOverlaidW(), height: 960 }));

  const overlaidInner = document.createElement('div');
  overlaidInner.className = 'flex flex-col w-full h-full';
  rects.set(overlaidInner, { top: 0, left: 280, width: 720, height: 960 });

  const header = document.createElement('div');
  header.setAttribute('data-main-content-header', 'true');
  rects.set(header, { top: 0, left: 280, width: 720, height: 46 });

  const mainBody = document.createElement('div');
  mainBody.setAttribute('data-main-content-body', 'true');
  rects.set(mainBody, { top: 46, left: 280, width: 720, height: 914 });

  const vpRect: BoxSpec = { top: 46, left: 280, width: 720, height: 760 };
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
  rects.set(composerCard, { top: 840, left: 320, width: 640, height: 84 });
  composerOuter.appendChild(composerCard);

  mainBody.append(convView, composerOuter);
  overlaidInner.append(header, mainBody);
  overlaidPane.appendChild(overlaidInner);

  const sash = document.createElement('div');
  sash.setAttribute('role', 'separator');
  sash.setAttribute('data-split-sash', 'true');
  sash.className = 'agy-split-sash';

  // Right side panel (Code Review)
  const slidingPane = document.createElement('div');
  slidingPane.setAttribute('data-split-sized', 'true');
  rects.set(slidingPane, () => ({
    top: 0,
    left: getSlidingLeft(),
    width: getSlidingW(),
    height: 960,
  }));

  const holeAncestor = document.createElement('div');
  holeAncestor.className = 'browser-hole-ancestor bg-[var(--shell-canvas)]';
  rects.set(holeAncestor, () => ({
    top: 0,
    left: getSlidingLeft(),
    width: getSlidingW(),
    height: 960,
  }));

  const sidePanelBody = document.createElement('div');
  sidePanelBody.setAttribute('data-side-panel-body', '');
  rects.set(sidePanelBody, () => ({
    top: 46,
    left: getSlidingLeft(),
    width: getSlidingW(),
    height: 914,
  }));

  holeAncestor.appendChild(sidePanelBody);
  slidingPane.appendChild(holeAncestor);

  auxSplit.append(overlaidPane, sash, slidingPane);
  sheet.appendChild(auxSplit);
  insetShell.append(sidebarNav, sheet);
  shell.appendChild(insetShell);
  document.body.appendChild(shell);

  return {
    shell,
    insetShell,
    sidebarNav,
    sheet,
    auxSplit,
    overlaidPane,
    overlaidInner,
    sash,
    slidingPane,
    holeAncestor,
    sidePanelBody,
    convView,
    autoScroll,
    composerOuter,
    composerCard,
    vpRect,
  };
}

function createReviewFileItem(options: {
  uri: string;
  stickyTopPx: number;
  leafOnly?: boolean;
  headerRect: BoxSpec | (() => BoxSpec);
  rects: RectRegistry;
}) {
  const fileItem = document.createElement('div');
  fileItem.setAttribute('data-file-uri', options.uri);

  if (options.leafOnly) {
    const stickyHeader = document.createElement('div');
    stickyHeader.className = 'bg-background sticky top-0';
    stickyHeader.style.position = 'sticky';
    stickyHeader.style.top = `${options.stickyTopPx}px`;
    stickyHeader.textContent = options.uri;
    options.rects.set(stickyHeader, options.headerRect);
    fileItem.appendChild(stickyHeader);
    return { fileItem, stickyWrap: null as HTMLElement | null, stickyHeader };
  }

  const stickyWrap = document.createElement('div');
  stickyWrap.style.position = 'sticky';
  stickyWrap.style.top = `${options.stickyTopPx}px`;
  options.rects.set(stickyWrap, options.headerRect);

  const stickyHeader = document.createElement('div');
  stickyHeader.className = 'bg-background sticky top-0 transition-colors';
  stickyHeader.style.position = 'sticky';
  stickyHeader.style.top = `${options.stickyTopPx}px`;
  options.rects.set(stickyHeader, options.headerRect);

  const stickyInner = document.createElement('div');
  stickyInner.className = 'bg-background flex items-center gap-2';
  stickyInner.textContent = options.uri;

  stickyHeader.appendChild(stickyInner);
  stickyWrap.appendChild(stickyHeader);
  fileItem.appendChild(stickyWrap);

  return { fileItem, stickyWrap, stickyHeader };
}

// ============================================================================
// ADVERSARIAL BLACK-BOX TEST SUITES
// ============================================================================

describe('theme-optics: Code Review rawStagePassthrough Sticky Canvas, Streaming Zero-Thrash & Split-Wipe RO Suppression (adversarial black-box)', () => {
  const activeControllers: AbortController[] = [];
  const activeHarnesses: Array<ReturnType<typeof createHarness>> = [];
  let rects: RectRegistry | null = null;
  let raf: RafController | null = null;
  let glMock: FullWebGL2And2DMock | null = null;
  let roMock: ControlledResizeObserverHarness | null = null;
  let waapiMock: WaapiSpyHarness | null = null;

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
    for (const attr of Array.from(document.documentElement.attributes)) {
      if (attr.name.startsWith('data-apogee-')) {
        document.documentElement.removeAttribute(attr.name);
      }
    }
    for (const el of Array.from(document.documentElement.children)) {
      if (el !== document.head && el !== document.body) el.remove();
    }
    setViewportSize(1600, 960, 1);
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
  // 1. Code Review Sticky Header rawStagePassthrough Canvas Lifecycle
  // ==========================================================================
  describe('1. Code Review Sticky Header rawStagePassthrough Canvas Lifecycle', () => {
    it('mounts <canvas data-apogee-owned="1" data-apogee-review-sticky-canvas="1"> on every sticky header under Tier-1 GPU Glass, registers under "primary-review-sticky" with rawStagePassthrough: true & pointLight: false at exact stuck viewport top (NOT scrolled-down or off-top headerRect.top), and incurs strictly 0 scroll redraws', async () => {
      glMock = installFullWebGL2And2DMock();
      mountStageEl(rects!, 1600, 960);

      const dom = mountWorkbenchWithSplitAndReview(rects!);
      attachScrollMetrics(dom.autoScroll, { scrollTop: 0, scrollHeight: 800, clientHeight: 760 });

      // Review diff scroll container with explicit borderTopWidth (2px) & paddingTop (6px) at top = 52
      const scroller = document.createElement('div');
      scroller.style.overflowY = 'auto';
      scroller.style.borderTopWidth = '2px';
      scroller.style.borderTopStyle = 'solid';
      scroller.style.paddingTop = '6px';
      rects!.set(scroller, { top: 52, left: 1000, width: 600, height: 860 });
      const reviewScroll = attachScrollMetrics(scroller, {
        scrollTop: 300,
        scrollHeight: 4000,
        clientHeight: 860,
      });

      // Exact stuck top = scrollerRect.top (52) + borderTopWidth (2) + paddingTop (6) + stickyTop (4) = 64
      const offTopItem = createReviewFileItem({
        uri: 'file:///off-top.ts',
        stickyTopPx: 4,
        headerRect: () => ({ top: 120 - reviewScroll.scrollTop, left: 1008, width: 584, height: 36 }), // -180 initially (off-top!)
        rects: rects!,
      });
      const stuckItem = createReviewFileItem({
        uri: 'file:///currently-stuck.ts',
        stickyTopPx: 4,
        headerRect: () => ({ top: 64, left: 1008, width: 584, height: 36 }),
        rects: rects!,
      });
      const belowItem = createReviewFileItem({
        uri: 'file:///scrolled-down.ts',
        stickyTopPx: 4,
        headerRect: () => ({ top: 840 - reviewScroll.scrollTop, left: 1008, width: 584, height: 36 }), // 540 initially (far down!)
        rects: rects!,
      });
      // Leaf header with distinct stickyTop = 12 => stuck top = 52 + 2 + 6 + 12 = 72
      const leafItem = createReviewFileItem({
        uri: 'file:///leaf-offset.ts',
        stickyTopPx: 12,
        leafOnly: true,
        headerRect: () => ({ top: 980 - reviewScroll.scrollTop, left: 1008, width: 584, height: 32 }), // 680 initially!
        rects: rects!,
      });

      scroller.append(offTopItem.fileItem, stuckItem.fileItem, belowItem.fileItem, leafItem.fileItem);
      dom.sidePanelBody.appendChild(scroller);

      const replaceOwnerSpy = vi.spyOn(SoftGlassEngine.prototype, 'replaceGpuOwnerSurfaces');

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();
      await flushMicrotasks();
      raf!.flushAll();

      expect(document.documentElement.getAttribute('data-apogee-gpu-glass-active')).toBe('1');

      const allHeaders = [
        { label: 'off-top', header: offTopItem.stickyHeader, expectedTop: 64, expectedH: 36 },
        { label: 'stuck', header: stuckItem.stickyHeader, expectedTop: 64, expectedH: 36 },
        { label: 'below', header: belowItem.stickyHeader, expectedTop: 64, expectedH: 36 },
        { label: 'leaf', header: leafItem.stickyHeader, expectedTop: 72, expectedH: 32 },
      ];

      const stickyCanvases = new Map<HTMLElement, HTMLCanvasElement>();
      for (const item of allHeaders) {
        expect(item.header.getAttribute('data-apogee-review-sticky-header')).toBe('1');
        const canvases = item.header.querySelectorAll<HTMLCanvasElement>(
          ':scope > canvas[data-apogee-owned="1"][data-apogee-review-sticky-canvas="1"]'
        );
        expect(canvases, `${item.label}: must mount 1 owned sticky canvas`).toHaveLength(1);
        stickyCanvases.set(item.header, canvases[0]);
      }

      // Inspect exact 'primary-review-sticky' registration descriptors
      const stickyOwnerCalls = replaceOwnerSpy.mock.calls.filter(
        ([owner]) => owner === 'primary-review-sticky'
      );
      expect(stickyOwnerCalls.length).toBeGreaterThanOrEqual(1);
      const latestDescriptors = stickyOwnerCalls.at(-1)![1] as readonly GpuGlassSurfaceDescriptor[];
      expect(latestDescriptors).toHaveLength(4);

      for (const item of allHeaders) {
        const canvas = stickyCanvases.get(item.header)!;
        const desc = latestDescriptors.find((d) => d.blitCanvas === canvas);
        expect(desc, `${item.label}: missing primary-review-sticky descriptor`).toBeDefined();
        expect(desc!.rawStagePassthrough, `${item.label}: rawStagePassthrough must be true`).toBe(true);
        expect(desc!.pointLight, `${item.label}: pointLight must be false`).toBe(false);
        expect(desc!.left, `${item.label}: left matches headerRect.left`).toBeCloseTo(1008, 1);
        expect(
          desc!.top,
          `${item.label}: top MUST equal exact stuck viewport top (${item.expectedTop}), NOT in-flow headerRect.top`
        ).toBeCloseTo(item.expectedTop, 1);
        expect(desc!.width).toBeCloseTo(584, 1);
        expect(desc!.height).toBeCloseTo(item.expectedH, 1);

        // Even the off-top header (in-flow top = -180!) MUST be pre-blitted at exact 0px-pad size
        const drawImageCalls = glMock.getBlitDrawImageCalls(canvas);
        expect(
          drawImageCalls.length,
          `${item.label}: sticky canvas must receive initial drawImage blit`
        ).toBeGreaterThanOrEqual(1);
        const lastBlit = drawImageCalls.at(-1)!;
        // 9-arg drawImage(src, sx, sy, sw, sh, dx, dy, dw, dh): 0px pad => dw === width, dh === height
        expect(lastBlit.length).toBe(9);
        expect(lastBlit[3]).toBe(584);
        expect(lastBlit[4]).toBe(item.expectedH);
        expect(lastBlit[7]).toBe(584);
        expect(lastBlit[8]).toBe(item.expectedH);
      }

      // Verify WebGL2 draws used exact stuck viewport top (64 and 72), never -180 / 540 / 680
      const stickyDrawsAt64 = glMock.gpuGlassDraws.filter(
        (d) =>
          Math.abs(d.quadRect[0] - 1008) <= 0.5 &&
          Math.abs(d.quadRect[1] - 64) <= 0.5 &&
          Math.abs(d.quadRect[2] - 584) <= 0.5 &&
          Math.abs(d.quadRect[3] - 36) <= 0.5
      );
      const stickyDrawsAt72 = glMock.gpuGlassDraws.filter(
        (d) =>
          Math.abs(d.quadRect[0] - 1008) <= 0.5 &&
          Math.abs(d.quadRect[1] - 72) <= 0.5 &&
          Math.abs(d.quadRect[2] - 584) <= 0.5 &&
          Math.abs(d.quadRect[3] - 32) <= 0.5
      );
      expect(stickyDrawsAt64.length).toBeGreaterThanOrEqual(3);
      expect(stickyDrawsAt72.length).toBeGreaterThanOrEqual(1);
      const bogusInFlowDraws = glMock.gpuGlassDraws.filter(
        (d) =>
          Math.abs(d.quadRect[0] - 1008) <= 0.5 &&
          (Math.abs(d.quadRect[1] - -180) <= 2 ||
            Math.abs(d.quadRect[1] - 540) <= 2 ||
            Math.abs(d.quadRect[1] - 680) <= 2)
      );
      expect(bogusInFlowDraws, 'never render sticky headers at scrolled in-flow y coordinates').toHaveLength(0);

      // --- Scroll invariance proof: 12 consecutive scroll steps on scroller => strictly 0 redraws/blits ---
      const initialBlitCounts = new Map<HTMLCanvasElement, number>();
      for (const canvas of stickyCanvases.values()) {
        initialBlitCounts.set(canvas, glMock.getBlitDrawImageCount(canvas));
      }
      glMock.clearGpuDraws();

      for (let step = 1; step <= 12; step += 1) {
        reviewScroll.scrollTop = 300 + step * 50;
        scroller.dispatchEvent(new Event('scroll'));
        raf!.flushAll();
        await flushMicrotasks();
      }

      for (const item of allHeaders) {
        const canvas = stickyCanvases.get(item.header)!;
        expect(
          glMock.getBlitDrawImageCount(canvas) - initialBlitCounts.get(canvas)!,
          `${item.label}: strictly 0 scroll drawImage blits allowed`
        ).toBe(0);
      }
      const scrollStickyDraws = glMock.gpuGlassDraws.filter(
        (d) => Math.abs(d.quadRect[0] - 1008) <= 0.5 && Math.abs(d.quadRect[2] - 584) <= 0.5
      );
      expect(scrollStickyDraws, 'strictly 0 sticky WebGL2 redraws during scrolling').toHaveLength(0);
      expect(glMock.nonFiniteUniforms).toEqual([]);
      expect(glMock.getImageDataCalls()).toBe(0);
    });

    it('stamps dynamically mounted virtualized [data-file-uri] sticky header canvas synchronously in 0 rAFs on microtask, caches rawStagePassthrough blits across cursor movement (0 redundant blits via rawBlitSigCache), and re-blits on genuine stage-frame updates', async () => {
      glMock = installFullWebGL2And2DMock();
      const { stage } = mountStageEl(rects!, 1600, 960);

      const dom = mountWorkbenchWithSplitAndReview(rects!);
      attachScrollMetrics(dom.autoScroll, { scrollTop: 0, scrollHeight: 800, clientHeight: 760 });

      const scroller = document.createElement('div');
      scroller.style.overflowY = 'auto';
      scroller.style.borderTopWidth = '1px';
      scroller.style.borderTopStyle = 'solid';
      scroller.style.paddingTop = '3px';
      rects!.set(scroller, { top: 48, left: 1000, width: 600, height: 860 });
      // Stuck viewport top = 48 + 1 + 3 + 0 = 52

      const initialItem = createReviewFileItem({
        uri: 'file:///initial.ts',
        stickyTopPx: 0,
        headerRect: { top: 200, left: 1008, width: 584, height: 34 },
        rects: rects!,
      });
      scroller.appendChild(initialItem.fileItem);
      dom.sidePanelBody.appendChild(scroller);

      const replaceOwnerSpy = vi.spyOn(SoftGlassEngine.prototype, 'replaceGpuOwnerSurfaces');

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();
      await flushMicrotasks();
      raf!.flushAll();

      // 1. Dynamically mount a virtualized [data-file-uri] header -> canvas stamped in 0 rAFs on microtask!
      const dynamicItem = createReviewFileItem({
        uri: 'file:///virtualized-dynamic.ts',
        stickyTopPx: 0,
        headerRect: { top: 680, left: 1008, width: 584, height: 34 },
        rects: rects!,
      });
      scroller.appendChild(dynamicItem.fileItem);

      // Flush microtasks ONLY (strictly 0 rAFs!)
      await flushMicrotasks();

      expect(dynamicItem.stickyHeader.getAttribute('data-apogee-review-sticky-header')).toBe('1');
      expect(dynamicItem.stickyHeader.getAttribute('data-apogee-stage-clear')).toBeNull();
      const dynamicCanvas = dynamicItem.stickyHeader.querySelector<HTMLCanvasElement>(
        ':scope > canvas[data-apogee-owned="1"][data-apogee-review-sticky-canvas="1"]'
      );
      expect(
        dynamicCanvas,
        'dynamic virtualized sticky header must mount its owned canvas synchronously in 0 rAFs on microtask'
      ).not.toBeNull();

      // Flush rAFs -> dynamic header registered at stuck top = 52 (not 680) and blitted
      raf!.flushAll();
      const stickyCalls = replaceOwnerSpy.mock.calls.filter(
        ([owner]) => owner === 'primary-review-sticky'
      );
      const latestDescs = stickyCalls.at(-1)![1] as readonly GpuGlassSurfaceDescriptor[];
      const dynDesc = latestDescs.find((d) => d.blitCanvas === dynamicCanvas);
      expect(dynDesc).toBeDefined();
      expect(dynDesc!.rawStagePassthrough).toBe(true);
      expect(dynDesc!.pointLight).toBe(false);
      expect(dynDesc!.top).toBeCloseTo(52, 1);

      const initialCanvas = initialItem.stickyHeader.querySelector<HTMLCanvasElement>(
        ':scope > canvas[data-apogee-review-sticky-canvas="1"]'
      )!;
      expect(glMock.getBlitDrawImageCount(initialCanvas)).toBeGreaterThanOrEqual(1);
      expect(glMock.getBlitDrawImageCount(dynamicCanvas!)).toBeGreaterThanOrEqual(1);

      // 2. Sweep cursor across window AND directly over sticky headers -> strictly 0 redundant sticky drawImage blits!
      const beforeCursorInitial = glMock.getBlitDrawImageCount(initialCanvas);
      const beforeCursorDynamic = glMock.getBlitDrawImageCount(dynamicCanvas!);
      const engine = getSharedSoftGlassEngine(document);
      try {
        const cursorPoints: Array<[number, number]> = [
          [1020, 60],
          [1150, 65],
          [1300, 68],
          [1480, 70],
          [400, 300],
          [1200, 62],
          [150, 450],
          [1080, 58],
        ];
        for (const [cx, cy] of cursorPoints) {
          window.dispatchEvent(new PointerEvent('pointermove', { clientX: cx, clientY: cy }));
          engine.setPointLightCursor(cx, cy, true, false);
          raf!.flushNext();
          raf!.flushNext();
        }
        raf!.flushAll();
      } finally {
        releaseSharedSoftGlassEngine(document);
      }

      expect(
        glMock.getBlitDrawImageCount(initialCanvas) - beforeCursorInitial,
        'moving cursor must trigger 0 redundant drawImage blits on initial sticky canvas (rawBlitSigCache)'
      ).toBe(0);
      expect(
        glMock.getBlitDrawImageCount(dynamicCanvas!) - beforeCursorDynamic,
        'moving cursor must trigger 0 redundant drawImage blits on dynamic sticky canvas (rawBlitSigCache)'
      ).toBe(0);

      // 3. Genuine Plane-0 stage frame advance MUST invalidate cache and re-blit sticky canvases
      stage.dispatchEvent(new CustomEvent(STAGE_FRAME_EVENT, { bubbles: true }));
      raf!.flushAll();

      expect(
        glMock.getBlitDrawImageCount(initialCanvas),
        'genuine stage-frame event must invalidate rawBlitSigCache and re-blit initial sticky canvas'
      ).toBeGreaterThan(beforeCursorInitial);
      expect(
        glMock.getBlitDrawImageCount(dynamicCanvas!),
        'genuine stage-frame event must invalidate rawBlitSigCache and re-blit dynamic sticky canvas'
      ).toBeGreaterThan(beforeCursorDynamic);
    });

    it('removes all sticky canvases cleanly on webglcontextlost (enabling CSS solid fallback), re-mounts & re-blits on webglcontextrestored, and leaves strictly 0 residual canvases/attributes on unmount, stage { kind: "none" }, and ac.abort()', async () => {
      glMock = installFullWebGL2And2DMock();
      const { stage } = mountStageEl(rects!, 1600, 960);

      const dom = mountWorkbenchWithSplitAndReview(rects!);
      attachScrollMetrics(dom.autoScroll, { scrollTop: 0, scrollHeight: 800, clientHeight: 760 });

      const scroller = document.createElement('div');
      scroller.style.overflowY = 'auto';
      rects!.set(scroller, { top: 46, left: 1000, width: 600, height: 860 });

      const itemA = createReviewFileItem({
        uri: 'file:///a.ts',
        stickyTopPx: 0,
        headerRect: { top: 46, left: 1008, width: 584, height: 34 },
        rects: rects!,
      });
      const itemB = createReviewFileItem({
        uri: 'file:///b.ts',
        stickyTopPx: 0,
        headerRect: { top: 320, left: 1008, width: 584, height: 34 },
        rects: rects!,
      });
      scroller.append(itemA.fileItem, itemB.fileItem);
      dom.sidePanelBody.appendChild(scroller);

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();
      await flushMicrotasks();
      raf!.flushAll();

      expect(document.documentElement.getAttribute('data-apogee-gpu-glass-active')).toBe('1');
      expect(document.querySelectorAll('[data-apogee-review-sticky-canvas="1"]')).toHaveLength(2);
      const gpuCanvas = document.getElementById(GPU_GLASS_CANVAS_ID)!;
      expect(gpuCanvas).not.toBeNull();

      // 1. webglcontextlost -> removes ALL sticky canvases cleanly while keeping sticky header attr for CSS solid fallback
      glMock.setGpuContextLost(true);
      const lostEv = new Event('webglcontextlost', { cancelable: true });
      gpuCanvas.dispatchEvent(lostEv);
      raf!.flushAll();
      await flushMicrotasks();
      raf!.flushAll();

      expect(lostEv.defaultPrevented).toBe(true);
      expect(document.documentElement.getAttribute('data-apogee-gpu-glass-active')).toBeNull();
      expect(
        document.querySelectorAll('[data-apogee-review-sticky-canvas="1"]'),
        'webglcontextlost must remove all sticky canvases so CSS solid fallback engages'
      ).toHaveLength(0);
      expect(itemA.stickyHeader.getAttribute('data-apogee-review-sticky-header')).toBe('1');
      expect(itemB.stickyHeader.getAttribute('data-apogee-review-sticky-header')).toBe('1');

      // 2. webglcontextrestored -> re-mounts and re-blits both sticky canvases cleanly
      glMock.setGpuContextLost(false);
      gpuCanvas.dispatchEvent(new Event('webglcontextrestored'));
      raf!.flushAll();
      await flushMicrotasks();
      raf!.flushAll();

      expect(document.documentElement.getAttribute('data-apogee-gpu-glass-active')).toBe('1');
      const restoredA = itemA.stickyHeader.querySelector<HTMLCanvasElement>(
        ':scope > canvas[data-apogee-owned="1"][data-apogee-review-sticky-canvas="1"]'
      );
      const restoredB = itemB.stickyHeader.querySelector<HTMLCanvasElement>(
        ':scope > canvas[data-apogee-owned="1"][data-apogee-review-sticky-canvas="1"]'
      );
      expect(restoredA).not.toBeNull();
      expect(restoredB).not.toBeNull();
      expect(glMock.getBlitDrawImageCount(restoredA!)).toBeGreaterThanOrEqual(1);
      expect(glMock.getBlitDrawImageCount(restoredB!)).toBeGreaterThanOrEqual(1);

      // 3. Unmount itemA -> detached itemA has 0 residual canvases & 0 data-apogee-* attributes
      itemA.fileItem.remove();
      await flushMicrotasks();
      raf!.flushAll();

      expect(itemA.fileItem.querySelectorAll('[data-apogee-review-sticky-canvas="1"]')).toHaveLength(0);
      expect(itemA.stickyHeader.getAttribute('data-apogee-review-sticky-header')).toBeNull();
      expect(itemA.stickyWrap?.getAttribute('data-apogee-review-sticky-wrap')).toBeNull();
      expect(document.querySelectorAll('[data-apogee-review-sticky-canvas="1"]')).toHaveLength(1);

      // 4. Stage { kind: 'none' } -> removes remaining sticky canvas & all sticky attributes
      const disabledCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } });
      h.setConfig(disabledCfg);
      themeOpticsPlugin.onConfig?.(disabledCfg);
      raf!.flushAll();
      await flushMicrotasks();
      raf!.flushAll();

      expect(document.querySelectorAll('[data-apogee-review-sticky-canvas="1"]')).toHaveLength(0);
      expect(itemB.stickyHeader.getAttribute('data-apogee-review-sticky-header')).toBeNull();
      expect(itemB.stickyWrap?.getAttribute('data-apogee-review-sticky-wrap')).toBeNull();
      expect(getSharedSoftGlassRefCount(document)).toBe(0);

      // 5. Re-enable stage, confirm sticky canvas re-mounts, then ac.abort() -> strictly 0 residue everywhere
      const enabledCfg = makeDefaultConfig();
      h.setConfig(enabledCfg);
      themeOpticsPlugin.onConfig?.(enabledCfg);
      raf!.flushAll();
      await flushMicrotasks();
      raf!.flushAll();
      expect(document.querySelectorAll('[data-apogee-review-sticky-canvas="1"]')).toHaveLength(1);

      ac.abort();
      raf!.flushAll();
      await flushMicrotasks();

      expect(document.querySelectorAll('[data-apogee-review-sticky-canvas="1"]')).toHaveLength(0);
      // #apogee-bg-stage is owned by the wallpaper plugin (mounted by test harness); theme-optics leaves 0 owned nodes
      expect(document.querySelectorAll('[data-apogee-owned="1"]:not(#apogee-bg-stage)')).toHaveLength(0);
      stage.remove();
      expect(collectAllApogeeAttributes([itemA.fileItem, itemB.fileItem])).toEqual([]);
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
      expect(glMock.getImageDataCalls()).toBe(0);
    });

    it('enforces sameGpuSurfaceDescriptor <= 0.05px tolerance + field sensitivity AND strips rawStagePassthrough on untrusted sub-panel clamped payloads', () => {
      const canvasA = document.createElement('canvas');
      const canvasB = document.createElement('canvas');
      const base: GpuGlassSurfaceDescriptor = {
        id: 'sticky-1',
        owner: 'primary-review-sticky',
        left: 1008,
        top: 64,
        width: 584,
        height: 36,
        cornerRadius: 0,
        squircleExponent: 2,
        opacity: 1,
        pointLight: false,
        rawStagePassthrough: true,
        blitCanvas: canvasA,
        zOrder: 0,
      };

      expect(sameGpuSurfaceDescriptor(base, { ...base })).toBe(true);
      // Sub-0.05px jitter stays equal (0.00ms WebGL2 work!)
      expect(
        sameGpuSurfaceDescriptor(base, {
          ...base,
          left: 1008.04,
          top: 63.96,
          width: 584.03,
          height: 35.97,
        })
      ).toBe(true);
      // > 0.05px shift invalidates equality
      expect(sameGpuSurfaceDescriptor(base, { ...base, top: 64.1 })).toBe(false);
      // Flag or canvas changes invalidate equality
      expect(sameGpuSurfaceDescriptor(base, { ...base, rawStagePassthrough: false })).toBe(false);
      expect(sameGpuSurfaceDescriptor(base, { ...base, pointLight: true })).toBe(false);
      expect(sameGpuSurfaceDescriptor(base, { ...base, blitCanvas: canvasB })).toBe(false);

      // Untrusted sub-panel payload clamping MUST strip rawStagePassthrough
      const clamped = clampGpuGlassSurfaceToBounds(
        { ...base, owner: 'sub-panel-1', rawStagePassthrough: true },
        { left: 1000, top: 46, right: 1600, bottom: 960 }
      );
      expect(clamped).not.toBeNull();
      expect(Boolean(clamped!.rawStagePassthrough)).toBe(false);
    });

    it('resolves exact stuck viewport top when position: sticky; top: 8px lives on [data-apogee-review-sticky-wrap="1"] rather than on its non-sticky child header (single-layer and wrapper-offset DOM)', async () => {
      glMock = installFullWebGL2And2DMock();
      mountStageEl(rects!, 1600, 960);

      const dom = mountWorkbenchWithSplitAndReview(rects!);
      attachScrollMetrics(dom.autoScroll, { scrollTop: 0, scrollHeight: 800, clientHeight: 760 });

      const scroller = document.createElement('div');
      scroller.style.overflowY = 'auto';
      scroller.style.borderTopWidth = '2px';
      scroller.style.borderTopStyle = 'solid';
      scroller.style.paddingTop = '6px';
      rects!.set(scroller, { top: 52, left: 1000, width: 600, height: 860 });

      // Single-layer sticky header: outer wrap has position: sticky; top: 8px;
      // inner child header is non-sticky (top: auto) => sticks at 52 + 2 + 6 + 8 = 68px!
      const singleFile = document.createElement('div');
      singleFile.setAttribute('data-file-uri', 'file:///single-layer-wrap-offset.ts');
      const singleWrap = document.createElement('div');
      singleWrap.className = 'bg-background sticky';
      singleWrap.style.position = 'sticky';
      singleWrap.style.top = '8px';
      rects!.set(singleWrap, { top: 420, left: 1008, width: 584, height: 34 });
      const singleHeader = document.createElement('div');
      singleHeader.textContent = 'single-layer-wrap-offset.ts';
      rects!.set(singleHeader, { top: 420, left: 1008, width: 584, height: 34 });
      singleWrap.appendChild(singleHeader);
      singleFile.appendChild(singleWrap);

      // Two-layer sticky header where ONLY outer stickyWrap carries position: sticky; top: 10px => 70px!
      const twoLayerFile = document.createElement('div');
      twoLayerFile.setAttribute('data-file-uri', 'file:///two-layer-wrap-offset.ts');
      const twoLayerWrap = document.createElement('div');
      twoLayerWrap.style.position = 'sticky';
      twoLayerWrap.style.top = '10px';
      rects!.set(twoLayerWrap, { top: 620, left: 1008, width: 584, height: 32 });
      const twoLayerHeader = document.createElement('div');
      twoLayerHeader.className = 'bg-background sticky transition-colors';
      twoLayerHeader.textContent = 'two-layer-wrap-offset.ts';
      rects!.set(twoLayerHeader, { top: 620, left: 1008, width: 584, height: 32 });
      twoLayerWrap.appendChild(twoLayerHeader);
      twoLayerFile.appendChild(twoLayerWrap);

      scroller.append(singleFile, twoLayerFile);
      dom.sidePanelBody.appendChild(scroller);

      const replaceOwnerSpy = vi.spyOn(SoftGlassEngine.prototype, 'replaceGpuOwnerSurfaces');

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();
      await flushMicrotasks();
      raf!.flushAll();

      expect(singleWrap.getAttribute('data-apogee-review-sticky-wrap')).toBe('1');
      expect(singleHeader.getAttribute('data-apogee-review-sticky-header')).toBe('1');
      expect(twoLayerWrap.getAttribute('data-apogee-review-sticky-wrap')).toBe('1');
      expect(twoLayerHeader.getAttribute('data-apogee-review-sticky-header')).toBe('1');

      const singleCanvas = singleHeader.querySelector<HTMLCanvasElement>(
        ':scope > canvas[data-apogee-review-sticky-canvas="1"]'
      )!;
      const twoLayerCanvas = twoLayerHeader.querySelector<HTMLCanvasElement>(
        ':scope > canvas[data-apogee-review-sticky-canvas="1"]'
      )!;
      expect(singleCanvas).not.toBeNull();
      expect(twoLayerCanvas).not.toBeNull();

      const stickyCalls = replaceOwnerSpy.mock.calls.filter(
        ([owner]) => owner === 'primary-review-sticky'
      );
      expect(stickyCalls.length).toBeGreaterThanOrEqual(1);
      const descs = stickyCalls.at(-1)![1] as readonly GpuGlassSurfaceDescriptor[];

      const singleDesc = descs.find((d) => d.blitCanvas === singleCanvas);
      const twoLayerDesc = descs.find((d) => d.blitCanvas === twoLayerCanvas);
      expect(singleDesc).toBeDefined();
      expect(twoLayerDesc).toBeDefined();
      expect(
        singleDesc!.top,
        'single-layer sticky header must honor stickyWrap top: 8px (52 + 2 + 6 + 8 = 68)'
      ).toBeCloseTo(68, 1);
      expect(
        twoLayerDesc!.top,
        'two-layer sticky header must honor stickyWrap top: 10px (52 + 2 + 6 + 10 = 70)'
      ).toBeCloseTo(70, 1);
    });

    it('blits rawStagePassthrough sticky canvases at native HiDPI pixel dimensions (dpr = 2, 0px pad) with 0 redundant blits on cursor movement', async () => {
      setViewportSize(1600, 960, 2);
      glMock = installFullWebGL2And2DMock();
      mountStageEl(rects!, 1600, 960);

      const dom = mountWorkbenchWithSplitAndReview(rects!);
      attachScrollMetrics(dom.autoScroll, { scrollTop: 0, scrollHeight: 800, clientHeight: 760 });

      const scroller = document.createElement('div');
      scroller.style.overflowY = 'auto';
      rects!.set(scroller, { top: 46, left: 1000, width: 600, height: 860 });

      const item = createReviewFileItem({
        uri: 'file:///hidpi.ts',
        stickyTopPx: 0,
        headerRect: { top: 260, left: 1008, width: 584, height: 36 },
        rects: rects!,
      });
      scroller.appendChild(item.fileItem);
      dom.sidePanelBody.appendChild(scroller);

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();
      await flushMicrotasks();
      raf!.flushAll();

      const canvas = item.stickyHeader.querySelector<HTMLCanvasElement>(
        ':scope > canvas[data-apogee-review-sticky-canvas="1"]'
      )!;
      expect(canvas).not.toBeNull();
      // Native DPR = 2, 0px pad => 584 * 2 = 1168, 36 * 2 = 72
      expect(canvas.width).toBe(1168);
      expect(canvas.height).toBe(72);

      const blits = glMock.getBlitDrawImageCalls(canvas);
      expect(blits.length).toBeGreaterThanOrEqual(1);
      const lastBlit = blits.at(-1)!;
      expect(lastBlit[7]).toBe(1168);
      expect(lastBlit[8]).toBe(72);

      const beforeCursor = glMock.getBlitDrawImageCount(canvas);
      window.dispatchEvent(new PointerEvent('pointermove', { clientX: 1120, clientY: 60 }));
      raf!.flushAll();
      expect(glMock.getBlitDrawImageCount(canvas) - beforeCursor).toBe(0);
    });
  });

  // ==========================================================================
  // 2. Streaming-Output Performance & Zero-Thrash Invariants
  // ==========================================================================
  describe('2. Streaming-Output Performance & Zero-Thrash Invariants', () => {
    it('incurs strictly 0 primary collector scans and 0 redundant WebGL2/D3D11 card redraws across 40 consecutive streaming mutations + contentEl height growth, then immediately reconciles and attaches Tier-1 GPU Glass when real cards/.bg-background appear inside agent-response', async () => {
      glMock = installFullWebGL2And2DMock();
      roMock = installControlledResizeObserver();
      mountStageEl(rects!, 1600, 960);

      const dom = mountWorkbenchWithSplitAndReview(rects!);
      const scrollState = attachScrollMetrics(dom.autoScroll, {
        scrollTop: 0,
        scrollHeight: 1600,
        clientHeight: 760,
      });

      // Conversation content wrapper observed by ResizeObserver as streaming prose grows
      const contentEl = document.createElement('div');
      let contentHeight = 1600;
      rects!.set(contentEl, () => ({ top: 46, left: 280, width: 720, height: contentHeight }));

      // Existing cards sitting above the streaming response (stationary during bottom token growth!)
      const userBubble = document.createElement('div');
      userBubble.setAttribute('data-testid', 'user-message-bubble');
      userBubble.style.borderRadius = '20px';
      userBubble.textContent = 'Explain the WebGL2 Dual-Kawase pyramid.';
      rects!.set(userBubble, { top: 100, left: 320, width: 510, height: 56 });

      const stepPlan = document.createElement('div');
      stepPlan.setAttribute('data-testid', 'step-plan');
      stepPlan.style.borderRadius = '12px';
      const stepList = document.createElement('ol');
      const stepItem = document.createElement('li');
      stepItem.setAttribute('data-testid', 'step-plan-item');
      stepItem.textContent = '1. Inspect shaders';
      stepList.appendChild(stepItem);
      stepPlan.appendChild(stepList);
      rects!.set(stepPlan, { top: 180, left: 320, width: 610, height: 96 });

      // Active streaming assistant response below the stationary cards
      const agentResponse = document.createElement('div');
      agentResponse.setAttribute('data-testid', 'agent-response');
      rects!.set(agentResponse, () => ({
        top: 300,
        left: 320,
        width: 610,
        height: Math.max(200, contentHeight - 300),
      }));

      const thinkingSection = document.createElement('div');
      const elapsedBadge = document.createElement('span');
      elapsedBadge.setAttribute('data-testid', 'tool-group-elapsed');
      elapsedBadge.textContent = '0.1s';
      thinkingSection.appendChild(elapsedBadge);

      const markdownRoot = document.createElement('div');
      markdownRoot.setAttribute('data-markdown-root', 'true');
      const initialPara = document.createElement('p');
      const liveTextNode = document.createTextNode('Streaming response:');
      initialPara.appendChild(liveTextNode);
      const streamingList = document.createElement('ul');
      markdownRoot.append(initialPara, streamingList);

      agentResponse.append(thinkingSection, markdownRoot);
      contentEl.append(userBubble, stepPlan, agentResponse);
      dom.autoScroll.appendChild(contentEl);

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();
      await flushMicrotasks();
      raf!.flushAll();

      // Confirm initial Tier-1 GPU blitted attachment on both stationary cards
      expect(document.documentElement.getAttribute('data-apogee-gpu-glass-active')).toBe('1');
      expect(userBubble.getAttribute('data-apogee-gpu-glass-host')).toBe('1');
      expect(userBubble.getAttribute('data-apogee-gpu-glass-blitted')).toBe('1');
      expect(stepPlan.getAttribute('data-apogee-gpu-glass-host')).toBe('1');
      expect(stepPlan.getAttribute('data-apogee-gpu-glass-blitted')).toBe('1');

      const bubbleCanvas = userBubble.querySelector<HTMLCanvasElement>(
        ':scope > canvas[data-apogee-gpu-glass-plate="1"]'
      )!;
      const stepPlanCanvas = stepPlan.querySelector<HTMLCanvasElement>(
        ':scope > canvas[data-apogee-gpu-glass-plate="1"]'
      )!;
      expect(bubbleCanvas).not.toBeNull();
      expect(stepPlanCanvas).not.toBeNull();
      expect(glMock.getBlitDrawImageCount(bubbleCanvas)).toBeGreaterThanOrEqual(1);
      expect(glMock.getBlitDrawImageCount(stepPlanCanvas)).toBeGreaterThanOrEqual(1);

      // Install strict adversarial spies right before the 40-tick streaming burst
      const collectSoftGlassSpy = vi.spyOn(h.host, 'collectSoftGlassTargets');
      const collectBackdropClearSpy = vi.spyOn(h.host, 'collectCanvasBackdropClearTargets');
      const bubbleBlitsBefore = glMock.getBlitDrawImageCount(bubbleCanvas);
      const stepPlanBlitsBefore = glMock.getBlitDrawImageCount(stepPlanCanvas);
      glMock.clearGpuDraws();

      // --- Simulate 40 consecutive high-frequency streaming DOM mutations + contentEl RO growth ---
      for (let i = 0; i < 40; i += 1) {
        const mod = i % 4;
        if (mod === 0) {
          const span = document.createElement('span');
          span.textContent = ` token_${i}`;
          initialPara.appendChild(span);
        } else if (mod === 1) {
          const p = document.createElement('p');
          p.textContent = `Paragraph chunk ${i}`;
          markdownRoot.appendChild(p);
        } else if (mod === 2) {
          const li = document.createElement('li');
          li.textContent = `Bullet item ${i}`;
          streamingList.appendChild(li);
        } else {
          const code = document.createElement('code');
          code.textContent = `uBlurLevel_${i}`;
          initialPara.appendChild(code);
        }

        // CharacterData streaming text edit inside [data-markdown-root]
        liveTextNode.data = `Streaming response (chunk ${i}):`;

        // Elapsed tool timer update + non-structural focus/thinking row inside agent-response
        elapsedBadge.textContent = `${(0.2 + i * 0.1).toFixed(1)}s`;
        const thinkingRow = document.createElement('div');
        const thinkingText = document.createElement('span');
        thinkingText.textContent = `Thought trace ${i}`;
        thinkingRow.appendChild(thinkingText);
        thinkingSection.appendChild(thinkingRow);

        // Content wrapper grows at the bottom while stationary cards above stay put
        contentHeight += 24;
        scrollState.scrollHeight = contentHeight;
        roMock.trigger(contentEl, { borderBoxWidth: 720, borderBoxHeight: contentHeight });

        await flushMicrotasks();
        raf!.flushAll();
      }

      // STRICT ZERO-THRASH PROOF across all 40 streaming mutations & height growths!
      expect(
        collectSoftGlassSpy,
        'streaming mutations must trigger strictly 0 full collectSoftGlassTargets() scans'
      ).toHaveBeenCalledTimes(0);
      expect(
        collectBackdropClearSpy,
        'streaming mutations must trigger strictly 0 full collectCanvasBackdropClearTargets() scans'
      ).toHaveBeenCalledTimes(0);
      expect(
        glMock.getBlitDrawImageCount(bubbleCanvas) - bubbleBlitsBefore,
        'user-bubble above streaming prose must incur strictly 0 redundant drawImage blits'
      ).toBe(0);
      expect(
        glMock.getBlitDrawImageCount(stepPlanCanvas) - stepPlanBlitsBefore,
        'step-plan above streaming prose must incur strictly 0 redundant drawImage blits'
      ).toBe(0);
      const redundantCardDraws = glMock.gpuGlassDraws.filter(
        (d) =>
          (Math.abs(d.quadRect[2] - 510) <= 1 && Math.abs(d.quadRect[3] - 56) <= 1) ||
          (Math.abs(d.quadRect[2] - 610) <= 1 && Math.abs(d.quadRect[3] - 96) <= 1)
      );
      expect(
        redundantCardDraws,
        'strictly 0 redundant WebGL2 card redraws when stationary cards above did not shift'
      ).toHaveLength(0);

      // --- Immediately after burst: real structural inserts inside agent-response MUST NOT be ignored! ---
      // Wrap changed-files-card inside a plain container <div> (matching real React turn-slot DOM)
      // to verify nested structural descendants inside added nodes are NOT falsely filtered out!
      const turnSlotWrapper = document.createElement('div');
      const changedFilesCard = document.createElement('div');
      changedFilesCard.setAttribute('data-testid', 'changed-files-card');
      changedFilesCard.style.borderRadius = '0px';
      const cfHeader = document.createElement('button');
      cfHeader.setAttribute('data-testid', 'changed-files-card-header');
      cfHeader.style.borderRadius = '12px';
      cfHeader.textContent = '2 files changed';
      changedFilesCard.appendChild(cfHeader);
      rects!.set(changedFilesCard, { top: 440, left: 320, width: 612, height: 48 });
      turnSlotWrapper.appendChild(changedFilesCard);

      agentResponse.appendChild(turnSlotWrapper);
      await flushMicrotasks();
      raf!.flushAll();

      expect(
        collectSoftGlassSpy.mock.calls.length,
        'real changed-files-card inside agent-response MUST trigger reconciliation'
      ).toBeGreaterThanOrEqual(1);
      expect(changedFilesCard.getAttribute('data-apogee-gpu-glass-host')).toBe('1');
      expect(changedFilesCard.getAttribute('data-apogee-gpu-glass-blitted')).toBe('1');
      const cfCanvas = changedFilesCard.querySelector<HTMLCanvasElement>(
        ':scope > canvas[data-apogee-owned="1"][data-apogee-gpu-glass-plate="1"]'
      );
      expect(cfCanvas).not.toBeNull();
      expect(glMock.getBlitDrawImageCount(cfCanvas!)).toBeGreaterThanOrEqual(1);

      // Also verify a dynamic step-plan AND a .bg-background structural wrapper inside agent-response are NOT ignored
      collectSoftGlassSpy.mockClear();
      collectBackdropClearSpy.mockClear();

      const lateStepPlan = document.createElement('div');
      lateStepPlan.setAttribute('data-testid', 'step-plan');
      lateStepPlan.style.borderRadius = '12px';
      lateStepPlan.textContent = 'Final verification step';
      rects!.set(lateStepPlan, { top: 510, left: 320, width: 618, height: 84 });

      const bgSurface = document.createElement('div');
      bgSurface.className = 'bg-background rounded-lg';
      bgSurface.textContent = 'Tool summary';
      rects!.set(bgSurface, { top: 610, left: 320, width: 618, height: 42 });

      agentResponse.append(lateStepPlan, bgSurface);
      await flushMicrotasks();
      raf!.flushAll();

      expect(collectSoftGlassSpy.mock.calls.length).toBeGreaterThanOrEqual(1);
      expect(lateStepPlan.getAttribute('data-apogee-gpu-glass-host')).toBe('1');
      expect(lateStepPlan.getAttribute('data-apogee-gpu-glass-blitted')).toBe('1');
      expect(bgSurface.getAttribute('data-apogee-stage-clear')).toBe('1');
      expect(glMock.nonFiniteUniforms).toEqual([]);
      expect(glMock.getImageDataCalls()).toBe(0);
    });
  });

  // ==========================================================================
  // 3. Split-Wipe ResizeObserver Self-Clip Suppression
  // ==========================================================================
  describe('3. Split-Wipe ResizeObserver Self-Clip Suppression', () => {
    it('suppresses redundant GPU card geometry syncs, full-document point-light invalidations, and collector scans when ResizeObserver fires on overlaidPane mid-slide during maximizing AND restoring (while resuming cleanly after settle)', async () => {
      glMock = installFullWebGL2And2DMock();
      roMock = installControlledResizeObserver();
      waapiMock = installWaapiSpy();
      mountStageEl(rects!, 1600, 960);

      let overlaidWidth = 720;
      let slidingLeft = 1000;
      let slidingWidth = 600;
      let bubbleWidth = 510;

      const dom = mountWorkbenchWithSplitAndReview(rects!, {
        overlaidWidth: () => overlaidWidth,
        slidingLeft: () => slidingLeft,
        slidingWidth: () => slidingWidth,
      });
      attachScrollMetrics(dom.autoScroll, { scrollTop: 0, scrollHeight: 1400, clientHeight: 760 });

      const userBubble = document.createElement('div');
      userBubble.setAttribute('data-testid', 'user-message-bubble');
      userBubble.style.borderRadius = '20px';
      userBubble.textContent = 'Keep Soft Glass crisp while maximizing Code Review';
      rects!.set(userBubble, () => ({ top: 120, left: 320, width: bubbleWidth, height: 56 }));

      const stepPlan = document.createElement('div');
      stepPlan.setAttribute('data-testid', 'step-plan');
      stepPlan.style.borderRadius = '12px';
      stepPlan.textContent = 'Plan checklist';
      rects!.set(stepPlan, { top: 220, left: 320, width: 610, height: 96 });

      dom.autoScroll.append(userBubble, stepPlan);

      const h = trackHarness({ config: makeDefaultConfig({ theme: { motion: 'precision' } }) });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();
      await flushMicrotasks();
      raf!.flushAll();

      expect(userBubble.getAttribute('data-apogee-gpu-glass-host')).toBe('1');
      expect(stepPlan.getAttribute('data-apogee-gpu-glass-host')).toBe('1');
      const bubbleCanvas = userBubble.querySelector<HTMLCanvasElement>(
        ':scope > canvas[data-apogee-gpu-glass-plate="1"]'
      )!;
      const stepPlanCanvas = stepPlan.querySelector<HTMLCanvasElement>(
        ':scope > canvas[data-apogee-gpu-glass-plate="1"]'
      )!;

      const engine = getSharedSoftGlassEngine(document);
      try {
        const upsertGpuSpy = vi.spyOn(engine, 'upsertGpuSurface');
        const replaceGpuSpy = vi.spyOn(engine, 'replaceGpuOwnerSurfaces');
        const notifyPosSpy = vi.spyOn(engine, 'notifySurfacePositionChanged');
        const notifyOrderSpy = vi.spyOn(engine, 'notifySurfaceOrderChanged');
        const collectSoftGlassSpy = vi.spyOn(h.host, 'collectSoftGlassTargets');

        // --- Phase A: Active maximizing wipe -> ResizeObserver ticks on overlaidPane MUST be suppressed ---
        dom.auxSplit.setAttribute('data-split-transition', 'maximizing');
        await flushMicrotasks();
        raf!.flushAll();

        expect(dom.overlaidPane.getAttribute('data-apogee-split-clipping')).toBe('x');

        upsertGpuSpy.mockClear();
        replaceGpuSpy.mockClear();
        notifyPosSpy.mockClear();
        notifyOrderSpy.mockClear();
        collectSoftGlassSpy.mockClear();
        glMock.clearGpuDraws();
        const bubbleBlitsMaxBefore = glMock.getBlitDrawImageCount(bubbleCanvas);
        const stepBlitsMaxBefore = glMock.getBlitDrawImageCount(stepPlanCanvas);

        for (let step = 1; step <= 14; step += 1) {
          overlaidWidth = Math.max(20, 720 - step * 50);
          slidingLeft = 280 + overlaidWidth;
          slidingWidth = 1600 - slidingLeft;
          roMock.trigger(dom.overlaidPane, { borderBoxWidth: overlaidWidth, borderBoxHeight: 960 });
          raf!.flushNext();
        }
        raf!.flushAll();

        expect(
          upsertGpuSpy,
          'maximizing self-clip ResizeObserver must trigger 0 upsertGpuSurface card syncs'
        ).toHaveBeenCalledTimes(0);
        expect(
          replaceGpuSpy,
          'maximizing self-clip ResizeObserver must trigger 0 replaceGpuOwnerSurfaces syncs'
        ).toHaveBeenCalledTimes(0);
        expect(
          notifyPosSpy,
          'maximizing self-clip ResizeObserver must trigger 0 full-document point-light position invalidations'
        ).toHaveBeenCalledTimes(0);
        expect(
          notifyOrderSpy,
          'maximizing self-clip ResizeObserver must trigger 0 point-light order invalidations'
        ).toHaveBeenCalledTimes(0);
        expect(
          collectSoftGlassSpy,
          'maximizing self-clip ResizeObserver must trigger 0 collector scans'
        ).toHaveBeenCalledTimes(0);
        expect(glMock.getBlitDrawImageCount(bubbleCanvas) - bubbleBlitsMaxBefore).toBe(0);
        expect(glMock.getBlitDrawImageCount(stepPlanCanvas) - stepBlitsMaxBefore).toBe(0);

        // --- Phase B: Settle maximized, then active restoring wipe -> RO on overlaidPane MUST ALSO be suppressed ---
        dom.overlaidPane.setAttribute('data-split-overlaid', 'true');
        dom.auxSplit.removeAttribute('data-split-transition');
        await flushMicrotasks();
        raf!.flushAll();
        expect(dom.overlaidPane.getAttribute('data-apogee-split-overlaid')).toBe('1');

        dom.auxSplit.setAttribute('data-split-transition', 'restoring');
        await flushMicrotasks();
        raf!.flushAll();
        expect(dom.overlaidPane.getAttribute('data-apogee-split-overlaid')).toBeNull();
        expect(dom.overlaidPane.getAttribute('data-apogee-split-clipping')).toBe('x');

        upsertGpuSpy.mockClear();
        replaceGpuSpy.mockClear();
        notifyPosSpy.mockClear();
        notifyOrderSpy.mockClear();
        collectSoftGlassSpy.mockClear();
        glMock.clearGpuDraws();
        const bubbleBlitsRestoreBefore = glMock.getBlitDrawImageCount(bubbleCanvas);
        const stepBlitsRestoreBefore = glMock.getBlitDrawImageCount(stepPlanCanvas);

        for (let step = 1; step <= 14; step += 1) {
          overlaidWidth = Math.min(700, step * 50);
          slidingLeft = 280 + overlaidWidth;
          slidingWidth = 1600 - slidingLeft;
          roMock.trigger(dom.overlaidPane, { borderBoxWidth: overlaidWidth, borderBoxHeight: 960 });
          raf!.flushNext();
        }
        raf!.flushAll();

        expect(
          upsertGpuSpy,
          'restoring self-clip ResizeObserver must trigger 0 upsertGpuSurface card syncs'
        ).toHaveBeenCalledTimes(0);
        expect(
          replaceGpuSpy,
          'restoring self-clip ResizeObserver must trigger 0 replaceGpuOwnerSurfaces syncs'
        ).toHaveBeenCalledTimes(0);
        expect(
          notifyPosSpy,
          'restoring self-clip ResizeObserver must trigger 0 full-document point-light position invalidations'
        ).toHaveBeenCalledTimes(0);
        expect(
          notifyOrderSpy,
          'restoring self-clip ResizeObserver must trigger 0 point-light order invalidations'
        ).toHaveBeenCalledTimes(0);
        expect(
          collectSoftGlassSpy,
          'restoring self-clip ResizeObserver must trigger 0 collector scans'
        ).toHaveBeenCalledTimes(0);
        expect(glMock.getBlitDrawImageCount(bubbleCanvas) - bubbleBlitsRestoreBefore).toBe(0);
        expect(glMock.getBlitDrawImageCount(stepPlanCanvas) - stepBlitsRestoreBefore).toBe(0);

        // --- Phase C: Settle restored, then verify normal non-transition resize resumes geometry sync ---
        waapiMock.finishAll();
        overlaidWidth = 720;
        slidingLeft = 1000;
        slidingWidth = 600;
        dom.overlaidPane.removeAttribute('data-split-overlaid');
        dom.auxSplit.removeAttribute('data-split-transition');
        await flushMicrotasks();
        raf!.flushAll();

        expect(dom.overlaidPane.getAttribute('data-apogee-split-clipping')).toBeNull();
        expect(dom.overlaidPane.getAttribute('data-apogee-split-overlaid')).toBeNull();

        // Normal sash drag (no split-transition): card width changes 510 -> 440 -> GPU geometry MUST update!
        glMock.clearGpuDraws();
        upsertGpuSpy.mockClear();
        overlaidWidth = 640;
        slidingLeft = 920;
        slidingWidth = 680;
        bubbleWidth = 440;
        roMock.trigger(dom.overlaidPane, { borderBoxWidth: 640, borderBoxHeight: 960 });
        roMock.trigger(dom.auxSplit, { borderBoxWidth: 1320, borderBoxHeight: 960 });
        raf!.flushAll();

        const resizedDraw = glMock.gpuGlassDraws.find(
          (d) => Math.abs(d.quadRect[2] - 440) <= 1 && Math.abs(d.quadRect[3] - 56) <= 1
        );
        expect(
          resizedDraw,
          'normal non-transition resize after settle must resume GPU card geometry syncing'
        ).toBeDefined();
      } finally {
        releaseSharedSoftGlassEngine(document);
      }

      expect(glMock.nonFiniteUniforms).toEqual([]);
      expect(glMock.getImageDataCalls()).toBe(0);
    });
  });
});
