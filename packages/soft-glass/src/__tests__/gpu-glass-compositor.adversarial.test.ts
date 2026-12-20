import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GPU_GLASS_CANVAS_ID,
  GpuGlassCompositor,
  SOFT_GLASS_BASE_OPTICS,
  STAGE_ELEMENT_ID,
  STAGE_FRAME_EVENT,
  SoftGlassEngine,
  SvgGlassFilterEngine,
  attachSmoothHeight,
  clampGpuGlassSurfaceToBounds,
  clearSoftGlassModuleCaches,
  computeCoverUvTransform,
  parseCssColorToRgb01,
  type GpuGlassClipRect,
  type GpuGlassSurfaceDescriptor,
} from '../index';

// ============================================================================
// DETERMINISTIC TEST HARNESSES
// ============================================================================

function setViewportSize(width: number, height: number, dpr = 1): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
  Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: dpr });
  Object.defineProperty(document.documentElement, 'clientWidth', {
    configurable: true,
    value: width,
  });
  Object.defineProperty(document.documentElement, 'clientHeight', {
    configurable: true,
    value: height,
  });
}

function mockLayoutBox(
  el: HTMLElement,
  box: { width: number; height: number; left?: number; top?: number }
): void {
  const left = box.left ?? 0;
  const top = box.top ?? 0;
  Object.defineProperty(el, 'offsetWidth', { configurable: true, value: box.width });
  Object.defineProperty(el, 'offsetHeight', { configurable: true, value: box.height });
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      left,
      top,
      width: box.width,
      height: box.height,
      right: left + box.width,
      bottom: top + box.height,
      x: left,
      y: top,
      toJSON: () => ({ left, top, width: box.width, height: box.height }),
    }),
  });
}

interface ManualRafHarness {
  readonly requestCount: () => number;
  readonly cancelCount: () => number;
  readonly pendingCount: () => number;
  flushNext(ts?: number): boolean;
  flushAll(maxSteps?: number, stepMs?: number): number;
  restore(): void;
}

function installManualRaf(initialNow = 1000): ManualRafHarness {
  const origWinRaf = window.requestAnimationFrame;
  const origWinCaf = window.cancelAnimationFrame;
  const origGlobalRaf = globalThis.requestAnimationFrame;
  const origGlobalCaf = globalThis.cancelAnimationFrame;

  let nextId = 1;
  let now = initialNow;
  let requests = 0;
  let cancels = 0;
  const queue = new Map<number, FrameRequestCallback>();

  const rafImpl = (cb: FrameRequestCallback): number => {
    requests += 1;
    const id = nextId++;
    queue.set(id, cb);
    return id;
  };
  const cafImpl = (id: number): void => {
    cancels += 1;
    queue.delete(id);
  };

  window.requestAnimationFrame = rafImpl;
  window.cancelAnimationFrame = cafImpl;
  globalThis.requestAnimationFrame = rafImpl;
  globalThis.cancelAnimationFrame = cafImpl;

  return {
    requestCount: () => requests,
    cancelCount: () => cancels,
    pendingCount: () => queue.size,
    flushNext(ts?: number): boolean {
      const first = queue.entries().next();
      if (first.done) return false;
      const [id, cb] = first.value;
      queue.delete(id);
      now = ts ?? now + 16;
      cb(now);
      return true;
    },
    flushAll(maxSteps = 120, stepMs = 16): number {
      let ran = 0;
      while (queue.size > 0 && ran < maxSteps) {
        const snapshot = Array.from(queue.entries());
        queue.clear();
        now += stepMs;
        for (const [, cb] of snapshot) {
          cb(now);
        }
        ran += 1;
      }
      return ran;
    },
    restore(): void {
      queue.clear();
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
  const instances = new Set<{
    cb: ResizeObserverCallback;
    targets: Set<Element>;
  }>();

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
    trigger(el: Element, opts: { borderBoxWidth: number; borderBoxHeight: number }): void {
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
        borderBoxSize: [
          {
            inlineSize: opts.borderBoxWidth,
            blockSize: opts.borderBoxHeight,
          },
        ],
        contentBoxSize: [
          {
            inlineSize: opts.borderBoxWidth,
            blockSize: opts.borderBoxHeight,
          },
        ],
        devicePixelContentBoxSize: [],
      } as unknown as ResizeObserverEntry;

      for (const inst of Array.from(instances)) {
        if (inst.targets.has(el)) {
          inst.cb([entry], {} as ResizeObserver);
        }
      }
    },
    restore(): void {
      instances.clear();
      window.ResizeObserver = origWinRO;
      globalThis.ResizeObserver = origGlobalRO;
    },
  };
}

interface MockWaapiAnimation {
  readonly keyframes: Keyframe[] | PropertyIndexedKeyframes | null;
  readonly options: number | KeyframeAnimationOptions | undefined;
  cancelled: boolean;
  finishedFlag: boolean;
  onfinish: ((ev: Event) => void) | null;
  oncancel: ((ev: Event) => void) | null;
  readonly finished: Promise<void>;
  cancel(): void;
  triggerFinish(): void;
  triggerHostCancel(): void;
}

interface WaapiMockHarness {
  readonly calls: MockWaapiAnimation[];
  latest(): MockWaapiAnimation | undefined;
  restore(): void;
}

function installWaapiMock(): WaapiMockHarness {
  const proto = Element.prototype as unknown as {
    animate?: (
      keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
      options?: number | KeyframeAnimationOptions
    ) => Animation;
  };
  const origAnimate = proto.animate;
  const calls: MockWaapiAnimation[] = [];

  proto.animate = function (keyframes, options) {
    let resolveFinished!: () => void;
    const finished = new Promise<void>((res) => {
      resolveFinished = res;
    });
    const rec: MockWaapiAnimation = {
      keyframes,
      options,
      cancelled: false,
      finishedFlag: false,
      onfinish: null,
      oncancel: null,
      finished,
      cancel() {
        rec.cancelled = true;
        resolveFinished();
      },
      triggerFinish() {
        rec.finishedFlag = true;
        resolveFinished();
        rec.onfinish?.(new Event('finish'));
      },
      triggerHostCancel() {
        rec.cancelled = true;
        resolveFinished();
        rec.oncancel?.(new Event('cancel'));
      },
    };
    calls.push(rec);
    return rec as unknown as Animation;
  };

  return {
    calls,
    latest: () => calls[calls.length - 1],
    restore(): void {
      if (origAnimate === undefined) {
        delete proto.animate;
      } else {
        proto.animate = origAnimate;
      }
    },
  };
}

interface MockGpuDrawRecord {
  quadRect: [number, number, number, number];
  shapeKind: number;
  openEdges: [number, number, number, number];
  browserHoleCount: number;
  browserHoles: number[];
  intensity: number;
  pointLightEnabled: number;
  surfaceOpacity: number;
  excludeCount: number;
  scissor: [number, number, number, number] | null;
}

interface MockStageNormalizeRecord {
  hasSource: number;
  coverScale: [number, number];
  coverOffset: [number, number];
  stageOpacity: number;
  zoneBColor: [number, number, number];
}

interface MockGpuWebGL2Options {
  returnNullWebgl2?: boolean;
  missingCreateFramebuffer?: boolean;
  missingCreateVertexArray?: boolean;
  failShaderCompile?: boolean | (() => boolean);
  hasHalfFloatExtension?: boolean;
  failHalfFloatFbo?: boolean;
  throwOnSourceTexUpload?: boolean;
  isContextLost?: () => boolean;
}

interface MockGpuWebGL2Harness {
  readonly webgl2ContextCreations: () => number;
  readonly loseContextCalls: () => number;
  readonly getImageDataCalls: () => number;
  readonly stageSourceUploads: Array<{ element: unknown; tagName: string }>;
  readonly stageNormalizeDraws: MockStageNormalizeRecord[];
  readonly glassDraws: MockGpuDrawRecord[];
  readonly fboDrawsCount: () => number;
  readonly defaultFramebufferClears: () => number;
  readonly liveResources: () => {
    programs: number;
    shaders: number;
    vaos: number;
    buffers: number;
    textures: number;
    framebuffers: number;
  };
  readonly halfFloatAllocations: () => number;
  readonly rgba8Allocations: () => number;
  restore(): void;
}

function installMockGpuWebGL2(opts: MockGpuWebGL2Options = {}): MockGpuWebGL2Harness {
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  const origToDataURL = HTMLCanvasElement.prototype.toDataURL;

  let webgl2Creations = 0;
  let loseContextCount = 0;
  let getImageDataCount = 0;
  let fboDrawCount = 0;
  let defaultClears = 0;
  let halfFloatAllocs = 0;
  let rgba8Allocs = 0;

  const stageSourceUploads: Array<{ element: unknown; tagName: string }> = [];
  const stageNormalizeDraws: MockStageNormalizeRecord[] = [];
  const glassDraws: MockGpuDrawRecord[] = [];

  const livePrograms = new Set<object>();
  const liveShaders = new Set<object>();
  const liveVaos = new Set<object>();
  const liveBuffers = new Set<object>();
  const liveTextures = new Set<object>();
  const liveFramebuffers = new Set<object>();

  HTMLCanvasElement.prototype.toDataURL = vi.fn(() => 'data:image/png;base64,AA==');

  HTMLCanvasElement.prototype.getContext = vi.fn(function (
    this: HTMLCanvasElement,
    type: string
  ) {
    if (type === '2d') {
      const ctx2d = {
        canvas: this,
        clearRect: vi.fn(),
        fillRect: vi.fn(),
        drawImage: vi.fn(),
        createImageData: vi.fn((w: number, h: number) => ({
          width: w,
          height: h,
          data: new Uint8ClampedArray(Math.max(0, w * h * 4)),
        })),
        putImageData: vi.fn(),
        getImageData: vi.fn(() => {
          getImageDataCount += 1;
          return { width: 1, height: 1, data: new Uint8ClampedArray(4) };
        }),
      };
      return ctx2d as unknown as CanvasRenderingContext2D;
    }

    if (type !== 'webgl2') {
      return null;
    }

    webgl2Creations += 1;
    if (opts.returnNullWebgl2) {
      return null;
    }

    const loseContextExt = {
      loseContext: vi.fn(() => {
        loseContextCount += 1;
      }),
    };

    const uniformLocNames = new Map<object, string>();
    const uniformValues = new Map<string, unknown>();
    const texInternalFormats = new WeakMap<object, number>();
    const fboAttachments = new WeakMap<object, object | null>();
    const programKind = new WeakMap<object, string>();

    let boundFbo: object | null = null;
    let boundTexture: object | null = null;
    let currentProgram: object | null = null;
    let scissorEnabled = false;
    let currentScissor: [number, number, number, number] | null = null;
    let nextSeq = 1;

    const shouldFailCompile = (): boolean =>
      typeof opts.failShaderCompile === 'function'
        ? opts.failShaderCompile()
        : Boolean(opts.failShaderCompile);

    const gl: Record<string, unknown> = {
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
      ONE_MINUS_SRC_ALPHA: 0x0303,
      TRIANGLE_STRIP: 0x0005,
      TRIANGLES: 0x0004,

      isContextLost: vi.fn(() => (opts.isContextLost ? opts.isContextLost() : false)),
      getExtension: vi.fn((name: string) => {
        if (name === 'WEBGL_lose_context') return loseContextExt;
        if (name === 'EXT_color_buffer_float') {
          return opts.hasHalfFloatExtension ? {} : null;
        }
        return null;
      }),

      createShader: vi.fn((shaderType: number) => {
        const s = { id: nextSeq++, shaderType, src: '' };
        liveShaders.add(s);
        return s;
      }),
      shaderSource: vi.fn((shader: { src: string }, src: string) => {
        shader.src = src;
      }),
      compileShader: vi.fn(),
      getShaderParameter: vi.fn(() => !shouldFailCompile()),
      deleteShader: vi.fn((shader: object) => {
        liveShaders.delete(shader);
      }),

      createProgram: vi.fn(() => {
        const p = { id: nextSeq++, shaders: [] as Array<{ src: string }> };
        livePrograms.add(p);
        return p;
      }),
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
          programKind.set(prog, 'kawase');
        }
      }),
      getProgramParameter: vi.fn(() => true),
      deleteProgram: vi.fn((prog: object) => {
        livePrograms.delete(prog);
      }),
      useProgram: vi.fn((prog: object | null) => {
        currentProgram = prog;
      }),

      createVertexArray: vi.fn(() => {
        const v = { id: nextSeq++ };
        liveVaos.add(v);
        return v;
      }),
      bindVertexArray: vi.fn(),
      deleteVertexArray: vi.fn((v: object) => {
        liveVaos.delete(v);
      }),

      createBuffer: vi.fn(() => {
        const b = { id: nextSeq++ };
        liveBuffers.add(b);
        return b;
      }),
      bindBuffer: vi.fn(),
      bufferData: vi.fn(),
      deleteBuffer: vi.fn((b: object) => {
        liveBuffers.delete(b);
      }),
      getAttribLocation: vi.fn(() => 0),
      enableVertexAttribArray: vi.fn(),
      vertexAttribPointer: vi.fn(),

      createTexture: vi.fn(() => {
        const t = { id: nextSeq++ };
        liveTextures.add(t);
        return t;
      }),
      bindTexture: vi.fn((_target: number, tex: object | null) => {
        boundTexture = tex;
      }),
      deleteTexture: vi.fn((t: object) => {
        liveTextures.delete(t);
      }),
      texParameteri: vi.fn(),
      pixelStorei: vi.fn(),
      activeTexture: vi.fn(),
      texImage2D: vi.fn((...args: unknown[]) => {
        if (args.length === 6) {
          if (opts.throwOnSourceTexUpload) {
            throw new DOMException('Tainted canvas/media', 'SecurityError');
          }
          const src = args[5] as { tagName?: string } | null;
          stageSourceUploads.push({
            element: src,
            tagName: String(src?.tagName ?? ''),
          });
        } else if (args.length >= 9) {
          const internalFormat = args[2] as number;
          if (boundTexture) {
            texInternalFormats.set(boundTexture, internalFormat);
          }
          if (internalFormat === 0x881a) {
            halfFloatAllocs += 1;
          } else if (internalFormat === 0x8058) {
            rgba8Allocs += 1;
          }
        }
      }),

      createFramebuffer: vi.fn(() => {
        const f = { id: nextSeq++ };
        liveFramebuffers.add(f);
        return f;
      }),
      bindFramebuffer: vi.fn((_target: number, fbo: object | null) => {
        boundFbo = fbo;
      }),
      framebufferTexture2D: vi.fn(
        (_target: number, _attachment: number, _texTarget: number, tex: object | null) => {
          if (boundFbo) {
            fboAttachments.set(boundFbo, tex);
          }
        }
      ),
      checkFramebufferStatus: vi.fn(() => {
        if (opts.failHalfFloatFbo && boundFbo) {
          const tex = fboAttachments.get(boundFbo);
          if (tex && texInternalFormats.get(tex) === 0x881a) {
            return 0x8cd6;
          }
        }
        return 0x8cd5;
      }),
      deleteFramebuffer: vi.fn((f: object) => {
        liveFramebuffers.delete(f);
      }),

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
      clearColor: vi.fn(),
      clear: vi.fn(() => {
        if (boundFbo === null) {
          defaultClears += 1;
        }
      }),
      drawArrays: vi.fn(() => {
        if (boundFbo !== null) {
          fboDrawCount += 1;
          if (currentProgram && programKind.get(currentProgram) === 'stage-normalize') {
            stageNormalizeDraws.push({
              hasSource: Number(uniformValues.get('uHasSource') ?? 0),
              coverScale: (uniformValues.get('uCoverScale') as [number, number]) ?? [1, 1],
              coverOffset: (uniformValues.get('uCoverOffset') as [number, number]) ?? [0, 0],
              stageOpacity: Number(uniformValues.get('uStageOpacity') ?? 1),
              zoneBColor: (uniformValues.get('uZoneBColor') as [number, number, number]) ?? [
                0, 0, 0,
              ],
            });
          }
          return;
        }

        const holeArr = (uniformValues.get('uBrowserHoles[0]') as number[] | undefined) ?? [];
        glassDraws.push({
          quadRect: (uniformValues.get('uQuadRect') as [number, number, number, number]) ?? [
            0, 0, 0, 0,
          ],
          shapeKind: Number(uniformValues.get('uShapeKind') ?? 0),
          openEdges: (uniformValues.get('uOpenEdges') as [number, number, number, number]) ?? [
            0, 0, 0, 0,
          ],
          browserHoleCount: Number(uniformValues.get('uBrowserHoleCount') ?? 0),
          browserHoles: [...holeArr],
          intensity: Number(uniformValues.get('uIntensity') ?? 0),
          pointLightEnabled: Number(uniformValues.get('uPointLightEnabled') ?? 0),
          surfaceOpacity: Number(uniformValues.get('uSurfaceOpacity') ?? 1),
          excludeCount: Number(uniformValues.get('uExcludeCount') ?? 0),
          scissor: scissorEnabled && currentScissor ? [...currentScissor] : null,
        });
      }),
    };

    if (opts.missingCreateFramebuffer) {
      delete gl.createFramebuffer;
    }
    if (opts.missingCreateVertexArray) {
      delete gl.createVertexArray;
    }

    return gl as unknown as WebGL2RenderingContext;
  }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

  return {
    webgl2ContextCreations: () => webgl2Creations,
    loseContextCalls: () => loseContextCount,
    getImageDataCalls: () => getImageDataCount,
    stageSourceUploads,
    stageNormalizeDraws,
    glassDraws,
    fboDrawsCount: () => fboDrawCount,
    defaultFramebufferClears: () => defaultClears,
    liveResources: () => ({
      programs: livePrograms.size,
      shaders: liveShaders.size,
      vaos: liveVaos.size,
      buffers: liveBuffers.size,
      textures: liveTextures.size,
      framebuffers: liveFramebuffers.size,
    }),
    halfFloatAllocations: () => halfFloatAllocs,
    rgba8Allocations: () => rgba8Allocs,
    restore(): void {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      HTMLCanvasElement.prototype.toDataURL = origToDataURL;
    },
  };
}

function mountStage(
  kind: string,
  child: HTMLElement | null,
  opacity = '1'
): { stage: HTMLDivElement; root: HTMLDivElement } {
  const stage = document.createElement('div');
  stage.id = STAGE_ELEMENT_ID;
  stage.setAttribute('data-apogee-stage-kind', kind);
  stage.setAttribute('data-apogee-stage-opacity', opacity);
  if (child) {
    stage.appendChild(child);
  }
  const root = document.createElement('div');
  root.id = 'root';
  document.body.appendChild(stage);
  document.body.appendChild(root);
  return { stage, root };
}

function makeSurface(
  id: string,
  overrides: Partial<GpuGlassSurfaceDescriptor> = {}
): GpuGlassSurfaceDescriptor {
  return {
    id,
    left: 40,
    top: 60,
    width: 320,
    height: 180,
    cornerRadius: 16,
    squircleExponent: 2.8,
    opacity: 1,
    pointLight: true,
    zOrder: 0,
    ...overrides,
  };
}

// ============================================================================
// SUITE 1: PURE MATH & SANITIZATION EDGE CASES
// ============================================================================

describe('Adversarial: GpuGlassCompositor Pure Math & Sanitization', () => {
  afterEach(() => {
    clearSoftGlassModuleCaches();
  });

  describe('computeCoverUvTransform', () => {
    it('preserves aspect ratio, symmetry, and strict [0, 1] UV bounds across extreme wide, tall, and square ratios', () => {
      const cases: Array<[number, number, number, number]> = [
        [1920, 1080, 1920, 1080],
        [1000, 1000, 500, 500],
        [10000, 100, 1920, 1080], // 100:1 ultra-wide source
        [100, 10000, 1920, 1080], // 1:100 ultra-tall source
        [1920, 1080, 10000, 10], // ultra-wide viewport
        [1920, 1080, 10, 10000], // ultra-tall viewport
        [1024, 1024, 1920, 1080], // square on wide
        [1024, 1024, 1080, 1920], // square on tall
        [3840, 2160, 1440, 900],
        [1, 1000000, 1000000, 1],
        [1000000, 1, 1, 1000000],
      ];

      for (const [srcW, srcH, dstW, dstH] of cases) {
        const tf = computeCoverUvTransform(srcW, srcH, dstW, dstH);

        expect(Number.isFinite(tf.scaleX)).toBe(true);
        expect(Number.isFinite(tf.scaleY)).toBe(true);
        expect(Number.isFinite(tf.offsetX)).toBe(true);
        expect(Number.isFinite(tf.offsetY)).toBe(true);

        // Strictly inside (0, 1] scale and [0, 1) offset
        expect(tf.scaleX).toBeGreaterThan(0);
        expect(tf.scaleX).toBeLessThanOrEqual(1);
        expect(tf.scaleY).toBeGreaterThan(0);
        expect(tf.scaleY).toBeLessThanOrEqual(1);
        expect(tf.offsetX).toBeGreaterThanOrEqual(0);
        expect(tf.offsetX).toBeLessThan(1);
        expect(tf.offsetY).toBeGreaterThanOrEqual(0);
        expect(tf.offsetY).toBeLessThan(1);

        // At least one axis is uncropped (object-fit: cover fills destination completely)
        expect(tf.scaleX === 1 || tf.scaleY === 1).toBe(true);
        expect(tf.offsetX === 0 || tf.offsetY === 0).toBe(true);

        // All 4 destination corners map inside [0, 1]^2
        for (const u of [0, 0.5, 1]) {
          for (const v of [0, 0.5, 1]) {
            const su = u * tf.scaleX + tf.offsetX;
            const sv = v * tf.scaleY + tf.offsetY;
            expect(su).toBeGreaterThanOrEqual(-1e-12);
            expect(su).toBeLessThanOrEqual(1 + 1e-12);
            expect(sv).toBeGreaterThanOrEqual(-1e-12);
            expect(sv).toBeLessThanOrEqual(1 + 1e-12);
          }
        }

        // Centered crop symmetry: (0.5, 0.5) -> (0.5, 0.5)
        expect(0.5 * tf.scaleX + tf.offsetX).toBeCloseTo(0.5, 10);
        expect(0.5 * tf.scaleY + tf.offsetY).toBeCloseTo(0.5, 10);

        // Cropped source region aspect ratio matches destination viewport aspect ratio
        const visibleAspect = (tf.scaleX * srcW) / (tf.scaleY * srcH);
        const dstAspect = dstW / dstH;
        const relErr = Math.abs(visibleAspect - dstAspect) / dstAspect;
        expect(relErr).toBeLessThan(1e-4);
      }
    });

    it('returns exact identity for zero, negative, NaN, Infinity, and overflow-aspect inputs without producing NaN', () => {
      const badCases: Array<[number, number, number, number]> = [
        [0, 1080, 1920, 1080],
        [1920, 0, 1920, 1080],
        [1920, 1080, 0, 1080],
        [1920, 1080, 1920, 0],
        [-1920, 1080, 1920, 1080],
        [1920, -1080, 1920, 1080],
        [1920, 1080, -1920, 1080],
        [1920, 1080, 1920, -1080],
        [Number.NaN, 1080, 1920, 1080],
        [1920, Number.NaN, 1920, 1080],
        [1920, 1080, Number.NaN, 1080],
        [1920, 1080, 1920, Number.NaN],
        [Number.POSITIVE_INFINITY, 1080, 1920, 1080],
        [1920, Number.NEGATIVE_INFINITY, 1920, 1080],
        [1920, 1080, Number.POSITIVE_INFINITY, 1080],
        [1920, 1080, 1920, Number.NEGATIVE_INFINITY],
      ];

      for (const [srcW, srcH, dstW, dstH] of badCases) {
        expect(computeCoverUvTransform(srcW, srcH, dstW, dstH)).toEqual({
          scaleX: 1,
          scaleY: 1,
          offsetX: 0,
          offsetY: 0,
        });
      }
    });

    it('avoids NaN when finite extreme dimensions overflow aspect ratios to Infinity', () => {
      // Extreme finite overflow inputs where srcW/srcH and dstW/dstH both overflow to Infinity
      const overflowTf = computeCoverUvTransform(1e308, 1e-308, 1e308, 1e-308);
      expect(Number.isFinite(overflowTf.scaleX)).toBe(true);
      expect(Number.isFinite(overflowTf.scaleY)).toBe(true);
      expect(Number.isFinite(overflowTf.offsetX)).toBe(true);
      expect(Number.isFinite(overflowTf.offsetY)).toBe(true);
      expect(overflowTf.scaleX).toBeGreaterThanOrEqual(0);
      expect(overflowTf.scaleX).toBeLessThanOrEqual(1);
      expect(overflowTf.scaleY).toBeGreaterThanOrEqual(0);
      expect(overflowTf.scaleY).toBeLessThanOrEqual(1);
    });
  });

  describe('parseCssColorToRgb01', () => {
    const FALLBACK: readonly [number, number, number] = [0.11, 0.22, 0.33];

    it('parses valid #rgb, #rgba, #rrggbb, #rrggbbaa, rgb(), rgba(), and CSS4 space-separated rgb()', () => {
      // #rgb & #rgba
      expect(parseCssColorToRgb01('#000', FALLBACK)).toEqual([0, 0, 0]);
      expect(parseCssColorToRgb01('#fff', FALLBACK)).toEqual([1, 1, 1]);
      expect(parseCssColorToRgb01('  #F80  ', FALLBACK)).toEqual([1, 0x88 / 255, 0]);
      expect(parseCssColorToRgb01('#f808', FALLBACK)).toEqual([1, 0x88 / 255, 0]);
      expect(parseCssColorToRgb01('#0f00', FALLBACK)).toEqual([0, 1, 0]);

      // #rrggbb & #rrggbbaa
      expect(parseCssColorToRgb01('#123456', FALLBACK)).toEqual([
        0x12 / 255,
        0x34 / 255,
        0x56 / 255,
      ]);
      expect(parseCssColorToRgb01('#ff800080', FALLBACK)).toEqual([1, 0x80 / 255, 0]);
      expect(parseCssColorToRgb01('#ABCDEF00', FALLBACK)).toEqual([
        0xab / 255,
        0xcd / 255,
        0xef / 255,
      ]);

      // rgb() & rgba()
      expect(parseCssColorToRgb01('rgb(10, 20, 30)', FALLBACK)).toEqual([
        10 / 255,
        20 / 255,
        30 / 255,
      ]);
      expect(parseCssColorToRgb01('rgba(255, 128, 64, 0.4)', FALLBACK)).toEqual([
        1,
        128 / 255,
        64 / 255,
      ]);
      expect(parseCssColorToRgb01('RGB( 300 , 0 , 510 )', FALLBACK)).toEqual([1, 0, 1]);

      // CSS4 space-separated with slash alpha
      expect(parseCssColorToRgb01('rgb(10 20 30 / 0.5)', FALLBACK)).toEqual([
        10 / 255,
        20 / 255,
        30 / 255,
      ]);
      expect(parseCssColorToRgb01('rgba(51 102 153 / 50%)', FALLBACK)).toEqual([
        51 / 255,
        102 / 255,
        153 / 255,
      ]);
      expect(parseCssColorToRgb01('rgb(10 20 30)', FALLBACK)).toEqual([
        10 / 255,
        20 / 255,
        30 / 255,
      ]);
    });

    it('falls back cleanly on empty, nullish, wrong-length, non-numeric, and standalone XSS strings without aliasing fallback', () => {
      const invalidInputs: Array<string | null | undefined> = [
        null,
        undefined,
        '',
        '   ',
        '#',
        '#1',
        '#12',
        '#12345',
        '#1234567',
        '#123456789',
        '#ggg',
        '#zzzzzz',
        'rgb()',
        'rgb(a, b, c)',
        'rgb(-10, 20, 30)',
        'rgb(10, 20)',
        '<script>alert(1)</script>',
        'javascript:alert(1)',
        'hsl(120, 100%, 50%)',
        'transparent',
        'var(--apogee-zone-b)',
      ];

      for (const raw of invalidInputs) {
        const res = parseCssColorToRgb01(raw, FALLBACK);
        expect(res, `Expected fallback for input: ${String(raw)}`).toEqual([0.11, 0.22, 0.33]);
      }

      // Non-string runtime value and non-aliasing check
      const res = parseCssColorToRgb01(12345 as unknown as string, FALLBACK);
      expect(res).toEqual([0.11, 0.22, 0.33]);
      res[0] = 0.99;
      expect(FALLBACK[0]).toBe(0.11);

      // Default fallback when omitted
      expect(parseCssColorToRgb01('not-a-color')).toEqual([0.071, 0.078, 0.102]);
    });

    it('rejects partial-hex smuggling and unclosed/XSS-suffixed rgb() payloads cleanly', () => {
      const smugglingPayloads = [
        '#123z', // non-hex alpha digit
        '#12345z', // partial hex prefix (parseInt('5z', 16) trap)
        '#1g2g3g', // partial hex prefix on all channels
        '#a<b<c<', // XSS angle brackets in 6-char hex
        '#123456zz', // non-hex alpha in 8-char hex
        'rgb(10, 20, 30', // unclosed paren
        'rgb(10, 20, 30)<script>alert(1)</script>', // XSS tail after valid prefix
        'rgb(10, 20, 30); background: url(javascript:alert(1))', // CSS injection tail
        'rgb(1.2.3, 4, 5)', // malformed multi-dot numeric token
      ];

      for (const raw of smugglingPayloads) {
        const res = parseCssColorToRgb01(raw, FALLBACK);
        expect(res, `Expected fallback for smuggled input: ${raw}`).toEqual([0.11, 0.22, 0.33]);
      }
    });
  });

  describe('clampGpuGlassSurfaceToBounds', () => {
    const BOUNDS: GpuGlassClipRect = { left: 200, top: 100, right: 800, bottom: 600 };

    it('rejects NaN, Infinity, negative, sub-2px, empty-id, inverted bounds, and zero/negative opacity surfaces', () => {
      // Invalid ids
      expect(clampGpuGlassSurfaceToBounds(makeSurface(''), BOUNDS)).toBeNull();
      expect(
        clampGpuGlassSurfaceToBounds(makeSurface(null as unknown as string), BOUNDS)
      ).toBeNull();

      // Invalid geometry
      for (const patch of [
        { left: Number.NaN },
        { top: Number.POSITIVE_INFINITY },
        { width: Number.NaN },
        { height: Number.NEGATIVE_INFINITY },
        { width: -10 },
        { height: -1 },
        { width: 0 },
        { height: 0 },
        { width: 1.99 },
        { height: 1.5 },
      ]) {
        expect(clampGpuGlassSurfaceToBounds(makeSurface('bad', patch), BOUNDS)).toBeNull();
      }

      // Boundary 2x2 is accepted when inside bounds
      const tinyValid = clampGpuGlassSurfaceToBounds(
        makeSurface('ok-2x2', { left: 250, top: 150, width: 2, height: 2 }),
        BOUNDS
      );
      expect(tinyValid).not.toBeNull();
      expect(tinyValid!.clipRect).toEqual(BOUNDS);

      // Inverted / degenerate / non-finite boundsRect
      const okSurf = makeSurface('s1', { left: 250, top: 150, width: 100, height: 100 });
      for (const badBounds of [
        { left: 800, top: 100, right: 200, bottom: 600 },
        { left: 200, top: 600, right: 800, bottom: 100 },
        { left: 200, top: 100, right: 200, bottom: 600 },
        { left: 200, top: 100, right: 800, bottom: 100 },
        { left: Number.NaN, top: 100, right: 800, bottom: 600 },
        { left: 200, top: 100, right: Number.POSITIVE_INFINITY, bottom: 600 },
      ]) {
        expect(clampGpuGlassSurfaceToBounds(okSurf, badBounds)).toBeNull();
      }

      // Opacity rejection & clamping
      expect(clampGpuGlassSurfaceToBounds(makeSurface('op0', { left: 250, top: 150, opacity: 0 }), BOUNDS)).toBeNull();
      expect(
        clampGpuGlassSurfaceToBounds(makeSurface('opNeg', { left: 250, top: 150, opacity: -0.5 }), BOUNDS)
      ).toBeNull();
      expect(
        clampGpuGlassSurfaceToBounds(makeSurface('opEps', { left: 250, top: 150, opacity: 0.002 }), BOUNDS)
      ).toBeNull();
      const clampedHighOp = clampGpuGlassSurfaceToBounds(
        makeSurface('opHi', { left: 250, top: 150, opacity: 4.5 }),
        BOUNDS
      );
      expect(clampedHighOp?.opacity).toBe(1);
    });

    it('rejects completely out-of-bounds surfaces while intersecting nested clipRect strictly inside boundsRect', () => {
      // Strictly beyond QUAD_PAD_PX (=6) outside every edge
      expect(
        clampGpuGlassSurfaceToBounds(
          makeSurface('far-left', { left: 50, top: 200, width: 144, height: 80 }), // right = 194, +6 = 200 <= 200
          BOUNDS
        )
      ).toBeNull();
      expect(
        clampGpuGlassSurfaceToBounds(
          makeSurface('far-right', { left: 806, top: 200, width: 100, height: 80 }), // left - 6 = 800 >= 800
          BOUNDS
        )
      ).toBeNull();
      expect(
        clampGpuGlassSurfaceToBounds(
          makeSurface('far-top', { left: 300, top: 10, width: 100, height: 84 }), // bottom = 94, +6 = 100 <= 100
          BOUNDS
        )
      ).toBeNull();
      expect(
        clampGpuGlassSurfaceToBounds(
          makeSurface('far-bottom', { left: 300, top: 606, width: 100, height: 80 }),
          BOUNDS
        )
      ).toBeNull();

      // Spoofed oversized clipRect trying to escape iframe bounds is strictly clamped to BOUNDS
      const spoof = makeSurface('spoof-clip', {
        left: 250,
        top: 150,
        width: 200,
        height: 120,
        clipRect: { left: -9999, top: -9999, right: 9999, bottom: 9999 },
      });
      const clampedSpoof = clampGpuGlassSurfaceToBounds(spoof, BOUNDS);
      expect(clampedSpoof?.clipRect).toEqual(BOUNDS);

      // Narrower nested clipRect (e.g. sticky Swarm header clipTopPx) is intersected properly
      const nested = makeSurface('nested-clip', {
        left: 250,
        top: 180,
        width: 300,
        height: 200,
        clipRect: { left: 150, top: 160, right: 700, bottom: 750 },
      });
      const clampedNested = clampGpuGlassSurfaceToBounds(nested, BOUNDS);
      expect(clampedNested?.clipRect).toEqual({
        left: 200,
        top: 160,
        right: 700,
        bottom: 600,
      });

      // Disjoint, inverted, or non-finite clipRect returns null
      expect(
        clampGpuGlassSurfaceToBounds(
          makeSurface('disjoint', {
            left: 250,
            top: 150,
            width: 100,
            height: 100,
            clipRect: { left: 850, top: 150, right: 950, bottom: 300 },
          }),
          BOUNDS
        )
      ).toBeNull();
      expect(
        clampGpuGlassSurfaceToBounds(
          makeSurface('inv-clip', {
            left: 250,
            top: 150,
            width: 100,
            height: 100,
            clipRect: { left: 500, top: 150, right: 300, bottom: 300 },
          }),
          BOUNDS
        )
      ).toBeNull();
      expect(
        clampGpuGlassSurfaceToBounds(
          makeSurface('nan-clip', {
            left: 250,
            top: 150,
            width: 100,
            height: 100,
            clipRect: { left: Number.NaN, top: 150, right: 500, bottom: 300 },
          }),
          BOUNDS
        )
      ).toBeNull();
    });

    it('guarantees returned clipRect NEVER escapes boundsRect across hostile coordinate fuzzing and never mutates input', () => {
      let seed = 0x51a7b3;
      const rand = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 0xffffffff;
      };

      for (let i = 0; i < 200; i += 1) {
        const inputClip: GpuGlassClipRect | null =
          i % 3 === 0
            ? null
            : {
                left: -500 + rand() * 1800,
                top: -500 + rand() * 1600,
                right: -200 + rand() * 2000,
                bottom: -200 + rand() * 1800,
              };
        const surf = makeSurface(`fuzz-${i}`, {
          left: -400 + rand() * 1600,
          top: -400 + rand() * 1400,
          width: -50 + rand() * 900,
          height: -50 + rand() * 800,
          opacity: -0.2 + rand() * 1.6,
          clipRect: inputClip,
        });
        const snapshot = structuredClone(surf);

        const res = clampGpuGlassSurfaceToBounds(surf, BOUNDS);
        expect(surf).toEqual(snapshot);

        if (res !== null) {
          expect(res.clipRect).toBeTruthy();
          const c = res.clipRect!;
          expect(c.left).toBeGreaterThanOrEqual(BOUNDS.left);
          expect(c.top).toBeGreaterThanOrEqual(BOUNDS.top);
          expect(c.right).toBeLessThanOrEqual(BOUNDS.right);
          expect(c.bottom).toBeLessThanOrEqual(BOUNDS.bottom);
          expect(c.right).toBeGreaterThan(c.left);
          expect(c.bottom).toBeGreaterThan(c.top);
          expect(res.opacity!).toBeGreaterThan(0.002);
          expect(res.opacity!).toBeLessThanOrEqual(1);
        }
      }
    });
  });
});

// ============================================================================
// SUITE 2: FULL MOCK-WEBGL2 GpuGlassCompositor & SoftGlassEngine TIER-1
// ============================================================================

describe('Adversarial: GpuGlassCompositor & SoftGlassEngine Tier-1 WebGL2', () => {
  let raf: ManualRafHarness;
  const disposables: Array<{ dispose(): void }> = [];
  const track = <T extends { dispose(): void }>(item: T): T => {
    disposables.push(item);
    return item;
  };

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    setViewportSize(1440, 900, 1);
    raf = installManualRaf();
  });

  afterEach(() => {
    while (disposables.length > 0) {
      try {
        disposables.pop()!.dispose();
      } catch {
        // Ignore cleanup errors from partially-failed assertions.
      }
    }
    raf.restore();
    vi.restoreAllMocks();
    clearSoftGlassModuleCaches();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('captures <canvas>, <img>, and <video> stages with zero getImageData, enforces Dual-Kawase dirty-skip on static wallpapers, and rebuilds cleanly on stage-frame / resize / backdrop color', () => {
    const mockGl = installMockGpuWebGL2({ hasHalfFloatExtension: true });
    try {
      // 1. Canvas stage (Aurora Ripple)
      const stageCanvas = document.createElement('canvas');
      stageCanvas.width = 1440;
      stageCanvas.height = 900;
      const { stage, root } = mountStage('aurora-ripple', stageCanvas, '0.85');

      const compositor = track(new GpuGlassCompositor(document));
      expect(compositor.isActive()).toBe(true);

      compositor.upsertSurface(makeSurface('region-a', { owner: 'primary' }));
      const gpuCanvas = document.getElementById(GPU_GLASS_CANVAS_ID) as HTMLCanvasElement | null;
      expect(gpuCanvas).not.toBeNull();
      expect(gpuCanvas?.getAttribute('data-apogee-owned')).toBe('1');
      expect(gpuCanvas?.getAttribute('aria-hidden')).toBe('true');
      // Mounted strictly after #apogee-bg-stage and strictly before #root
      expect(gpuCanvas?.previousSibling).toBe(stage);
      expect(gpuCanvas?.nextSibling).toBe(root);

      // Initial render builds pyramid exactly ONCE
      raf.flushAll();
      let stats = compositor.getStats();
      expect(stats.pyramidBuilds).toBe(1);
      expect(stats.frameRenders).toBe(1);
      expect(stats.renderedSurfaces).toBe(1);
      expect(stats.stageKind).toBe('aurora-ripple');
      expect(stats.stageSourceReady).toBe(true);
      expect(mockGl.stageSourceUploads).toHaveLength(1);
      expect(mockGl.stageSourceUploads[0].tagName).toBe('CANVAS');
      expect(mockGl.stageNormalizeDraws[0].coverScale).toEqual([1, 1]);
      expect(mockGl.stageNormalizeDraws[0].stageOpacity).toBeCloseTo(0.85, 5);
      expect(mockGl.halfFloatAllocations()).toBeGreaterThan(0);

      // Static-wallpaper 0.00ms blur invariant: cursor damping + surface updates + param/light updates MUST NOT rebuild pyramid
      compositor.setCursor(120, 140, true, false);
      raf.flushAll();
      compositor.setCursor(450, 260, true, false);
      raf.flushAll();
      compositor.upsertSurface(makeSurface('ctx-pill', { left: 500, top: 80, width: 180, height: 34 }));
      raf.flushAll();
      compositor.updateParams({ saturation: 1.5 });
      compositor.updatePointLight({ intensity: 1.25, colorMode: 'solid', solidColor: '#fffdf7' });
      raf.flushAll();

      stats = compositor.getStats();
      expect(stats.frameRenders).toBeGreaterThan(3);
      expect(stats.pyramidBuilds).toBe(1);

      // Trigger 1: apogee:stage-frame event bubbling from #apogee-bg-stage rebuilds synchronously
      stage.dispatchEvent(new CustomEvent(STAGE_FRAME_EVENT, { bubbles: true }));
      expect(compositor.getStats().pyramidBuilds).toBe(2);

      // Trigger 2: viewport resize rebuilds pyramid on next rAF
      setViewportSize(1920, 1080, 1);
      window.dispatchEvent(new Event('resize'));
      raf.flushAll();
      expect(compositor.getStats().pyramidBuilds).toBe(3);

      // Trigger 3: setStageBackdropColor with changed color rebuilds pyramid; identical color is a no-op
      compositor.setStageBackdropColor('#223344');
      raf.flushAll();
      expect(compositor.getStats().pyramidBuilds).toBe(4);
      compositor.setStageBackdropColor('#223344');
      raf.flushAll();
      expect(compositor.getStats().pyramidBuilds).toBe(4);

      // 2. Static <img> stage (object-fit: cover UV verified; unready img handled gracefully)
      const img = document.createElement('img');
      Object.defineProperty(img, 'complete', { configurable: true, value: false });
      Object.defineProperty(img, 'naturalWidth', { configurable: true, value: 0 });
      Object.defineProperty(img, 'naturalHeight', { configurable: true, value: 0 });
      stage.replaceChildren(img);
      stage.setAttribute('data-apogee-stage-kind', 'static-image');
      stage.setAttribute('data-apogee-stage-opacity', '1');
      compositor.notifyStageDirty();
      raf.flushAll();
      expect(compositor.getStats().pyramidBuilds).toBe(5);
      expect(compositor.getStats().stageSourceReady).toBe(false);

      Object.defineProperty(img, 'complete', { configurable: true, value: true });
      Object.defineProperty(img, 'naturalWidth', { configurable: true, value: 3840 });
      Object.defineProperty(img, 'naturalHeight', { configurable: true, value: 1080 });
      stage.dispatchEvent(new CustomEvent(STAGE_FRAME_EVENT, { bubbles: true }));
      expect(compositor.getStats().pyramidBuilds).toBe(6);
      expect(compositor.getStats().stageSourceReady).toBe(true);
      const expectedImgCover = computeCoverUvTransform(3840, 1080, 1920, 1080);
      const lastImgNorm = mockGl.stageNormalizeDraws[mockGl.stageNormalizeDraws.length - 1];
      expect(lastImgNorm.hasSource).toBe(1);
      expect(lastImgNorm.coverScale[0]).toBeCloseTo(expectedImgCover.scaleX, 6);
      expect(lastImgNorm.coverScale[1]).toBeCloseTo(expectedImgCover.scaleY, 6);
      expect(lastImgNorm.coverOffset[0]).toBeCloseTo(expectedImgCover.offsetX, 6);
      expect(lastImgNorm.coverOffset[1]).toBeCloseTo(expectedImgCover.offsetY, 6);

      // 3. <video> stage (unready readyState=1 skipped; readyState>=2 captured with cover UV)
      const vid = document.createElement('video');
      Object.defineProperty(vid, 'readyState', { configurable: true, value: 1 });
      Object.defineProperty(vid, 'videoWidth', { configurable: true, value: 1080 });
      Object.defineProperty(vid, 'videoHeight', { configurable: true, value: 1920 });
      stage.replaceChildren(vid);
      stage.setAttribute('data-apogee-stage-kind', 'video-loop');
      compositor.notifyStageDirty();
      raf.flushAll();
      expect(compositor.getStats().stageSourceReady).toBe(false);

      Object.defineProperty(vid, 'readyState', { configurable: true, value: 4 });
      stage.dispatchEvent(new CustomEvent(STAGE_FRAME_EVENT, { bubbles: true }));
      expect(compositor.getStats().stageSourceReady).toBe(true);
      expect(mockGl.stageSourceUploads[mockGl.stageSourceUploads.length - 1].tagName).toBe('VIDEO');
      const expectedVidCover = computeCoverUvTransform(1080, 1920, 1920, 1080);
      const lastVidNorm = mockGl.stageNormalizeDraws[mockGl.stageNormalizeDraws.length - 1];
      expect(lastVidNorm.coverScale[1]).toBeCloseTo(expectedVidCover.scaleY, 6);
      expect(lastVidNorm.coverOffset[1]).toBeCloseTo(expectedVidCover.offsetY, 6);

      // Strict zero getImageData invariant on renderer main thread
      expect(mockGl.getImageDataCalls()).toBe(0);

      compositor.dispose();
    } finally {
      mockGl.restore();
    }
  });

  it('gracefully handles RGBA16F FBO fallback to RGBA8 and CORS-tainted stage texImage2D errors', () => {
    const mockGl = installMockGpuWebGL2({
      hasHalfFloatExtension: true,
      failHalfFloatFbo: true,
      throwOnSourceTexUpload: true,
    });
    try {
      const stageCanvas = document.createElement('canvas');
      stageCanvas.width = 640;
      stageCanvas.height = 480;
      mountStage('static-image', stageCanvas);

      const compositor = track(new GpuGlassCompositor(document));
      compositor.upsertSurface(makeSurface('s1'));
      raf.flushAll();

      expect(compositor.isActive()).toBe(true);
      expect(compositor.getStats().pyramidBuilds).toBe(1);
      expect(compositor.getStats().stageSourceReady).toBe(false);
      expect(compositor.getStats().renderedSurfaces).toBe(1);
      expect(mockGl.halfFloatAllocations()).toBeGreaterThan(0);
      expect(mockGl.rgba8Allocations()).toBeGreaterThan(0);
      expect(mockGl.getImageDataCalls()).toBe(0);

      compositor.dispose();
    } finally {
      mockGl.restore();
    }
  });

  it('updates both CSS clip-path and uBrowserHoleCount/uBrowserHoles uniforms on setBrowserHoleRects and clears them cleanly', () => {
    const mockGl = installMockGpuWebGL2();
    try {
      const compositor = track(new GpuGlassCompositor(document));
      compositor.upsertSurface(makeSurface('region-a'));

      const clipCss = 'polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%)';
      // Pass 6 rects including invalid zero/NaN entries; compositor must sanitize and cap at 4
      compositor.setBrowserHoleRects(
        [
          { left: 300, top: 46, width: 500, height: 700 },
          { left: Number.NaN, top: 0, width: 100, height: 100 },
          { left: 900, top: 46, width: 0, height: 700 },
          { left: 820, top: 46, width: 400, height: 700 },
          { left: 10, top: 10, width: 20, height: 20 },
          { left: 40, top: 10, width: 20, height: 20 },
          { left: 70, top: 10, width: 20, height: 20 }, // 5th valid -> capped at 4
        ],
        clipCss
      );

      const canvas = compositor.getCanvas()!;
      expect(canvas.style.clipPath).toBe(clipCss);

      raf.flushAll();
      const lastDraw = mockGl.glassDraws[mockGl.glassDraws.length - 1];
      expect(lastDraw.browserHoleCount).toBe(4);
      expect(lastDraw.browserHoles.slice(0, 8)).toEqual([
        300, 46, 800, 746, 820, 46, 1220, 746,
      ]);

      // Clearing removes CSS clip-path and resets uniform count to 0
      compositor.setBrowserHoleRects([], '');
      expect(canvas.style.clipPath).toBe('');
      raf.flushAll();
      const clearedDraw = mockGl.glassDraws[mockGl.glassDraws.length - 1];
      expect(clearedDraw.browserHoleCount).toBe(0);

      compositor.dispose();
    } finally {
      mockGl.restore();
    }
  });

  it('atomically replaces and clears surfaces strictly per owner without disturbing other owners (primary vs subpanel-1 vs subpanel-2)', () => {
    const mockGl = installMockGpuWebGL2();
    try {
      const compositor = track(new GpuGlassCompositor(document));
      const sub1Bounds: GpuGlassClipRect = { left: 400, top: 60, right: 900, bottom: 860 };
      const sub2Bounds: GpuGlassClipRect = { left: 920, top: 60, right: 1400, bottom: 860 };

      // Primary owns 2 surfaces (including open-edge L-panel with signed armWidthPx)
      compositor.replaceOwnerSurfaces('primary', [
        makeSurface('primary-region-a', {
          left: 0,
          top: 0,
          width: 1440,
          height: 900,
          shape: {
            kind: 'l-panel',
            orientation: 'top-left',
            armWidth: 260,
            armWidthPx: -6,
            armHeight: 46,
            innerCornerRadius: 12,
            openEdges: { top: true, right: true, bottom: true, left: true },
          },
          zOrder: 0,
        }),
        makeSurface('primary-pill', {
          left: 260,
          top: 120,
          width: 200,
          height: 32,
          excludeRects: [{ x: 4, y: 4, width: 20, height: 20, radius: 4 }],
          zOrder: 1,
        }),
      ]);
      // Subpanel-1 owns 3 cards
      compositor.replaceOwnerSurfaces(
        'subpanel-1',
        [
          makeSurface('s1-a', { left: 420, top: 80, width: 420, height: 100, zOrder: 2 }),
          makeSurface('s1-b', { left: 420, top: 200, width: 420, height: 100, zOrder: 3 }),
          makeSurface('s1-c', { left: 420, top: 320, width: 420, height: 100, zOrder: 4 }),
        ],
        sub1Bounds
      );
      // Subpanel-2 owns 2 hexagons + 1 hollow-rect
      compositor.replaceOwnerSurfaces(
        'subpanel-2',
        [
          makeSurface('s2-h1', {
            left: 960,
            top: 120,
            width: 110,
            height: 96,
            shape: { kind: 'hexagon', orientation: 'flat-top' },
            zOrder: 5,
          }),
          makeSurface('s2-h2', {
            left: 1100,
            top: 120,
            width: 110,
            height: 96,
            shape: { kind: 'hexagon', orientation: 'pointy-top' },
            zOrder: 6,
          }),
          makeSurface('s2-hollow', {
            left: 960,
            top: 260,
            width: 180,
            height: 120,
            shape: { kind: 'hollow-rect', inset: 20, innerCornerRadius: 8 },
            zOrder: 7,
          }),
        ],
        sub2Bounds
      );

      raf.flushAll();
      expect(compositor.getStats().surfaceCount).toBe(8);
      expect(compositor.getStats().renderedSurfaces).toBe(8);
      // Verify shape kinds & ascending zOrder draw sequence (l-panel=2, rect=3, hex=4, hollow=1)
      expect(mockGl.glassDraws.map((d) => d.shapeKind)).toEqual([2, 3, 3, 3, 3, 4, 4, 1]);
      expect(mockGl.glassDraws[0].openEdges).toEqual([1, 1, 1, 1]);
      expect(mockGl.glassDraws[1].excludeCount).toBe(1);
      // Subpanel-1 draws must apply WebGL scissor converted to bottom-left origin
      expect(mockGl.glassDraws[2].scissor).toEqual([400, 900 - 860, 500, 800]);

      // Atomically replace subpanel-1: prune s1-a & s1-c, keep s1-b, add s1-d, reject out-of-bounds spoof & zero-opacity
      compositor.replaceOwnerSurfaces(
        'subpanel-1',
        [
          makeSurface('s1-b', { left: 420, top: 210, width: 420, height: 110, zOrder: 3 }),
          makeSurface('s1-d', { left: 420, top: 340, width: 420, height: 90, zOrder: 4 }),
          makeSurface('s1-spoof-outside', { left: 10, top: 10, width: 100, height: 100 }),
          makeSurface('s1-invisible', { left: 420, top: 450, width: 100, height: 100, opacity: 0 }),
        ],
        sub1Bounds
      );
      raf.flushAll();
      // 2 primary + 2 subpanel-1 + 3 subpanel-2 = 7
      expect(compositor.getStats().surfaceCount).toBe(7);

      // Clearing subpanel-1 removes ONLY subpanel-1; primary (2) and subpanel-2 (3) stay intact
      compositor.clearOwnerSurfaces('subpanel-1');
      raf.flushAll();
      expect(compositor.getStats().surfaceCount).toBe(5);
      expect(compositor.getStats().renderedSurfaces).toBe(5);

      // Clearing subpanel-2 leaves ONLY primary's 2 surfaces
      compositor.clearOwnerSurfaces('subpanel-2');
      raf.flushAll();
      expect(compositor.getStats().surfaceCount).toBe(2);

      compositor.dispose();
    } finally {
      mockGl.restore();
    }
  });

  it('prevents cross-owner ID hijacking and rejects malformed unbounded descriptors in replaceOwnerSurfaces', () => {
    const mockGl = installMockGpuWebGL2();
    try {
      const compositor = track(new GpuGlassCompositor(document));
      const sub1Bounds: GpuGlassClipRect = { left: 400, top: 60, right: 900, bottom: 860 };

      compositor.replaceOwnerSurfaces('primary', [
        makeSurface('primary-region-a', { left: 0, top: 0, width: 1440, height: 900, zOrder: 0 }),
      ]);

      // Untrusted subpanel-1 attempts to hijack primary's 'primary-region-a' ID, then clears its own owner
      compositor.replaceOwnerSurfaces(
        'subpanel-1',
        [makeSurface('primary-region-a', { left: 450, top: 100, width: 120, height: 80 })],
        sub1Bounds
      );
      compositor.clearOwnerSurfaces('subpanel-1');
      mockGl.glassDraws.length = 0;
      raf.flushAll();

      // Primary's surface MUST survive uncorrupted
      expect(compositor.getStats().surfaceCount).toBe(1);
      expect(compositor.getStats().renderedSurfaces).toBe(1);
      expect(mockGl.glassDraws[0]?.quadRect).toEqual([0, 0, 1440, 900]);

      // Unbounded replaceOwnerSurfaces with malformed descriptor must reject empty id / NaN / negative dims
      compositor.replaceOwnerSurfaces('subpanel-3', [
        makeSurface('', { left: Number.NaN, width: -10, height: 0 }),
      ]);
      expect(compositor.getStats().surfaceCount).toBe(1);

      compositor.dispose();
    } finally {
      mockGl.restore();
    }
  });

  it('handles webglcontextlost and webglcontextrestored cleanly with preventDefault, rAF cancel, availability callbacks, and GPU resource rebuild', () => {
    let simulateRestoreCompileFail = false;
    const mockGl = installMockGpuWebGL2({
      failShaderCompile: () => simulateRestoreCompileFail,
    });
    try {
      const availabilityEvents: boolean[] = [];
      const compositor = track(
        new GpuGlassCompositor(document, {
          onAvailabilityChange: (active) => availabilityEvents.push(active),
        })
      );
      compositor.upsertSurface(makeSurface('region-a'));
      raf.flushAll();
      expect(compositor.getStats().pyramidBuilds).toBe(1);

      // Start cursor damping so an active rAF is scheduled
      compositor.setCursor(300, 200, true, false);
      expect(compositor.getStats().running).toBe(true);
      expect(raf.pendingCount()).toBe(1);

      const canvas = compositor.getCanvas()!;
      const cancelBefore = raf.cancelCount();

      // Dispatch webglcontextlost
      const lostEv = new Event('webglcontextlost', { cancelable: true });
      canvas.dispatchEvent(lostEv);

      expect(lostEv.defaultPrevented).toBe(true);
      expect(compositor.isActive()).toBe(false);
      expect(compositor.getStats().active).toBe(false);
      expect(compositor.getStats().contextLost).toBe(true);
      expect(compositor.getStats().running).toBe(false);
      expect(raf.pendingCount()).toBe(0);
      expect(raf.cancelCount()).toBeGreaterThan(cancelBefore);
      expect(availabilityEvents).toEqual([false]);

      // Dispatch webglcontextrestored -> rebuilds GPU resources and restores active state
      const creationsBefore = mockGl.webgl2ContextCreations();
      canvas.dispatchEvent(new Event('webglcontextrestored'));

      expect(mockGl.webgl2ContextCreations()).toBe(creationsBefore + 1);
      expect(compositor.isActive()).toBe(true);
      expect(compositor.getStats().active).toBe(true);
      expect(compositor.getStats().contextLost).toBe(false);
      expect(availabilityEvents).toEqual([false, true]);

      // Rebuilds pyramid and re-renders preserved surfaces on next rAF
      raf.flushAll();
      expect(compositor.getStats().pyramidBuilds).toBe(2);
      expect(compositor.getStats().renderedSurfaces).toBe(1);

      // Second loss followed by failed shader restore -> stays inactive and reports false
      canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
      simulateRestoreCompileFail = true;
      canvas.dispatchEvent(new Event('webglcontextrestored'));
      expect(compositor.isActive()).toBe(false);
      expect(availabilityEvents).toEqual([false, true, false, false]);

      compositor.dispose();
    } finally {
      mockGl.restore();
    }
  });

  it('cleanly releases degraded/incomplete WebGL2 probe contexts missing createFramebuffer or returning null with zero orphaned canvas', () => {
    // Case A: incomplete WebGL2 missing createFramebuffer
    const missingFboGl = installMockGpuWebGL2({ missingCreateFramebuffer: true });
    try {
      const comp = track(new GpuGlassCompositor(document));
      expect(comp.isActive()).toBe(false);
      expect(comp.getCanvas()).toBeNull();
      expect(missingFboGl.loseContextCalls()).toBe(1);
      expect(document.getElementById(GPU_GLASS_CANVAS_ID)).toBeNull();

      // Mutating surfaces on an inactive compositor must never mount an orphaned canvas
      comp.upsertSurface(makeSurface('orphan-test'));
      comp.replaceOwnerSurfaces('subpanel-1', [makeSurface('s1')]);
      expect(document.getElementById(GPU_GLASS_CANVAS_ID)).toBeNull();
      expect(raf.pendingCount()).toBe(0);
      comp.dispose();
    } finally {
      missingFboGl.restore();
    }

    // Case B: null WebGL2 context (headless / happy-dom)
    const nullGl = installMockGpuWebGL2({ returnNullWebgl2: true });
    try {
      const comp = track(new GpuGlassCompositor(document));
      expect(comp.isActive()).toBe(false);
      expect(comp.getCanvas()).toBeNull();
      expect(document.getElementById(GPU_GLASS_CANVAS_ID)).toBeNull();
      comp.dispose();
    } finally {
      nullGl.restore();
    }
  });

  it('releases WebGL2 probe context and prevents orphaned canvas mounting when initial shader compilation fails', () => {
    const badShaderGl = installMockGpuWebGL2({ failShaderCompile: true });
    try {
      const comp = track(new GpuGlassCompositor(document));
      expect(comp.isActive()).toBe(false);
      expect(badShaderGl.loseContextCalls()).toBe(1);
      expect(comp.getCanvas()).toBeNull();
      comp.upsertSurface(makeSurface('orphan-after-shader-fail'));
      expect(document.getElementById(GPU_GLASS_CANVAS_ID)).toBeNull();
      comp.dispose();
    } finally {
      badShaderGl.restore();
    }
  });

  it('enforces strict 0 FPS idle sleep after cursor convergence / empty surfaces and zero-residue idempotent dispose()', () => {
    const mockGl = installMockGpuWebGL2();
    try {
      const availabilityCalls: boolean[] = [];
      const compositor = track(
        new GpuGlassCompositor(document, {
          onAvailabilityChange: (active) => availabilityCalls.push(active),
        })
      );

      // Render surface with cursor outside -> immediately sleeps at 0 FPS
      compositor.upsertSurface(makeSurface('card-1'));
      raf.flushAll();
      expect(compositor.getStats().running).toBe(false);
      expect(raf.pendingCount()).toBe(0);

      // Cursor movement animates smoothly then auto-sleeps at 0 FPS upon convergence
      compositor.setCursor(100, 100, true, true);
      raf.flushAll();
      compositor.setCursor(260, 180, true, false);
      expect(compositor.getStats().running).toBe(true);
      const dampingFrames = raf.flushAll(200, 16);
      expect(dampingFrames).toBeGreaterThan(1);
      expect(dampingFrames).toBeLessThan(120);
      expect(compositor.getStats().running).toBe(false);
      expect(raf.pendingCount()).toBe(0);

      // Pointer leaves -> fades intensity to 0 then sleeps at 0 FPS
      compositor.setCursor(260, 180, false, false);
      expect(compositor.getStats().running).toBe(true);
      raf.flushAll(200, 16);
      expect(compositor.getStats().running).toBe(false);
      expect(raf.pendingCount()).toBe(0);

      // Removing last surface clears canvas once and sleeps at 0 FPS without pyramid rebuild
      const buildsBeforeClear = compositor.getStats().pyramidBuilds;
      const clearsBefore = mockGl.defaultFramebufferClears();
      compositor.removeSurface('card-1');
      raf.flushAll();
      expect(compositor.getStats().renderedSurfaces).toBe(0);
      expect(compositor.getStats().running).toBe(false);
      expect(compositor.getStats().pyramidBuilds).toBe(buildsBeforeClear);
      expect(mockGl.defaultFramebufferClears()).toBe(clearsBefore + 1);

      // Re-add surface and start a pending rAF before calling dispose()
      compositor.upsertSurface(makeSurface('card-2'));
      expect(compositor.getStats().running).toBe(true);
      const canvasRef = compositor.getCanvas()!;
      const drawsBeforeDispose = mockGl.glassDraws.length;

      compositor.dispose();

      // Zero DOM, rAF, or GPU resource residue
      expect(compositor.isActive()).toBe(false);
      expect(compositor.getCanvas()).toBeNull();
      expect(compositor.getStats().running).toBe(false);
      expect(compositor.getStats().surfaceCount).toBe(0);
      expect(raf.pendingCount()).toBe(0);
      expect(document.getElementById(GPU_GLASS_CANVAS_ID)).toBeNull();
      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
      expect(mockGl.liveResources()).toEqual({
        programs: 0,
        shaders: 0,
        vaos: 0,
        buffers: 0,
        textures: 0,
        framebuffers: 0,
      });

      // Post-dispose events & API calls are strict no-ops (no resurrection, no throws, no callbacks)
      const rafRequestsAfterDispose = raf.requestCount();
      document.dispatchEvent(new CustomEvent(STAGE_FRAME_EVENT));
      window.dispatchEvent(new Event('resize'));
      canvasRef.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
      canvasRef.dispatchEvent(new Event('webglcontextrestored'));
      compositor.upsertSurface(makeSurface('post-dispose'));
      compositor.replaceOwnerSurfaces('primary', [makeSurface('post-dispose-2')]);
      compositor.setCursor(50, 50, true, false);
      compositor.setBrowserHoleRects([{ left: 0, top: 0, width: 100, height: 100 }], 'inset(0)');
      compositor.setStageBackdropColor('#ffffff');
      compositor.notifyStageDirty();
      compositor.renderNow();
      compositor.dispose(); // idempotent second call

      expect(raf.requestCount()).toBe(rafRequestsAfterDispose);
      expect(mockGl.glassDraws.length).toBe(drawsBeforeDispose);
      expect(document.getElementById(GPU_GLASS_CANVAS_ID)).toBeNull();
      expect(availabilityCalls).toEqual([]);
    } finally {
      mockGl.restore();
    }
  });

  it('wires SoftGlassEngine Tier-1 GPU Glass lifecycle, multi-listener fault tolerance, suspension, and clean disposeGpuGlass / dispose', () => {
    const mockGl = installMockGpuWebGL2();
    try {
      const stageCanvas = document.createElement('canvas');
      stageCanvas.width = 1440;
      stageCanvas.height = 900;
      mountStage('aurora-ripple', stageCanvas);

      const engine = track(new SoftGlassEngine(document));

      // Safe defaults & no-ops before enableGpuGlass()
      expect(engine.isGpuGlassActive()).toBe(false);
      expect(engine.getGpuGlassStats()).toBeNull();
      engine.upsertGpuSurface(makeSurface('noop'));
      engine.removeGpuSurface('noop');
      engine.replaceGpuOwnerSurfaces('primary', [makeSurface('noop')]);
      engine.clearGpuOwnerSurfaces('primary');
      engine.setGpuBrowserHoleRects([{ left: 0, top: 0, width: 50, height: 50 }], 'inset(1px)');
      engine.setGpuStageBackdropColor('#112233');
      engine.notifyGpuStageDirty();

      // Enable lazily with two callbacks (first throws, second must still fire)
      const received: boolean[] = [];
      expect(
        engine.enableGpuGlass(() => {
          throw new Error('listener boom');
        })
      ).toBe(true);
      expect(engine.enableGpuGlass((active) => received.push(active))).toBe(true);
      expect(engine.isGpuGlassActive()).toBe(true);
      expect(mockGl.webgl2ContextCreations()).toBe(1);

      // Upsert, owner replace, holes, backdrop, cursor, dirty propagation
      engine.upsertGpuSurface(makeSurface('region-a', { owner: 'primary' }));
      engine.replaceGpuOwnerSurfaces(
        'subpanel-1',
        [makeSurface('swarm-card', { left: 500, top: 100, width: 300, height: 120 })],
        { left: 480, top: 50, right: 900, bottom: 800 }
      );
      engine.setGpuBrowserHoleRects([{ left: 950, top: 50, width: 400, height: 700 }], 'inset(0px)');
      engine.setGpuStageBackdropColor('#141820');
      engine.setPointLightCursor(520, 140, true, true);
      engine.notifyGpuStageDirty();
      raf.flushAll();

      const stats = engine.getGpuGlassStats()!;
      expect(stats.active).toBe(true);
      expect(stats.surfaceCount).toBe(2);
      expect(stats.renderedSurfaces).toBe(2);
      expect(stats.pyramidBuilds).toBe(1);

      // setSuspended(true) zeroes point-light intensity and cancels rAF
      engine.setSuspended(true);
      engine.notifyGpuStageDirty();
      raf.flushAll();
      expect(mockGl.glassDraws[mockGl.glassDraws.length - 1].intensity).toBe(0);
      engine.setSuspended(false);

      // Context loss invokes non-throwing callback cleanly despite throwing sibling
      const gpuCanvas = document.getElementById(GPU_GLASS_CANVAS_ID)!;
      gpuCanvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
      expect(engine.isGpuGlassActive()).toBe(false);
      gpuCanvas.dispatchEvent(new Event('webglcontextrestored'));
      expect(engine.isGpuGlassActive()).toBe(true);
      expect(received).toEqual([false, true]);

      // Clear & remove surface wrappers
      engine.clearGpuOwnerSurfaces('subpanel-1');
      engine.removeGpuSurface('region-a');
      raf.flushAll();
      expect(engine.getGpuGlassStats()!.surfaceCount).toBe(0);

      // disposeGpuGlass tears down GPU canvas while leaving engine usable and re-enableable
      engine.disposeGpuGlass();
      expect(engine.isGpuGlassActive()).toBe(false);
      expect(engine.getGpuGlassStats()).toBeNull();
      expect(document.getElementById(GPU_GLASS_CANVAS_ID)).toBeNull();

      expect(engine.enableGpuGlass()).toBe(true);
      expect(engine.isGpuGlassActive()).toBe(true);

      // Full engine.dispose() removes everything; subsequent enableGpuGlass() returns false
      engine.dispose();
      expect(engine.isGpuGlassActive()).toBe(false);
      expect(engine.getGpuGlassStats()).toBeNull();
      expect(document.getElementById(GPU_GLASS_CANVAS_ID)).toBeNull();
      expect(engine.enableGpuGlass()).toBe(false);
    } finally {
      mockGl.restore();
    }
  });
});

// ============================================================================
// SUITE 3: TIER-2 LEAN SVG & SMOOTHHEIGHT ADVERSARIAL CHECKS
// ============================================================================

describe('Adversarial: Tier-2 Lean SVG (setFilterSuspended, allowParametric, wide scatter) & SmoothHeight onAnimationFrame', () => {
  let raf: ManualRafHarness;
  let ro: ControlledResizeObserverHarness;
  let waapi: WaapiMockHarness;
  const disposables: Array<{ dispose(): void }> = [];
  const track = <T extends { dispose(): void }>(item: T): T => {
    disposables.push(item);
    return item;
  };

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    setViewportSize(1440, 900, 1);
    raf = installManualRaf();
    ro = installControlledResizeObserver();
    waapi = installWaapiMock();
  });

  afterEach(() => {
    while (disposables.length > 0) {
      try {
        disposables.pop()!.dispose();
      } catch {
        // Ignore cleanup errors.
      }
    }
    vi.useRealTimers();
    waapi.restore();
    ro.restore();
    raf.restore();
    vi.restoreAllMocks();
    clearSoftGlassModuleCaches();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('setFilterSuspended(true/false) detaches backdrop-filter & <defs>, ignores updateGeometry while suspended, survives rapid toggling, and disposes with 0 leaks', () => {
    const mockGl = installMockGpuWebGL2({ returnNullWebgl2: true });
    try {
      const engine = track(new SvgGlassFilterEngine(document, { sdfMapMode: 'data-url' }));

      const btnA = document.createElement('div');
      const btnB = document.createElement('div');
      mockLayoutBox(btnA, { width: 32, height: 32 });
      mockLayoutBox(btnB, { width: 32, height: 32 });
      document.body.appendChild(btnA);
      document.body.appendChild(btnB);

      const handleA = engine.attachSurface(btnA, {
        viewportCulling: false,
        pointLight: false,
        allowParametric: false,
      });
      const handleB = engine.attachSurface(btnB, {
        viewportCulling: false,
        pointLight: false,
        allowParametric: false,
      });

      // Both share 1 pooled <filter>
      expect(engine.getFilterPoolStats().uniqueFilters).toBe(1);
      expect(handleA.getDiagnostics().sharedFilterRefCount).toBe(2);
      expect(document.querySelectorAll('svg[data-apogee-owned="1"] defs filter')).toHaveLength(1);
      expect(btnA.style.getPropertyValue('backdrop-filter')).toMatch(/^url\(#.+\)$/);

      // Suspend A: detaches A's backdrop-filter, decrements refCount to 1 (filter stays for B)
      const setPropSpy = vi.spyOn(btnA.style, 'setProperty');
      handleA.setFilterSuspended(true);
      expect(btnA.style.getPropertyValue('backdrop-filter')).toBe('none');
      expect(setPropSpy).toHaveBeenCalledWith('-webkit-backdrop-filter', 'none');
      setPropSpy.mockRestore();
      expect(handleA.getDiagnostics().filterId).toBe('suspended');
      expect(engine.getFilterPoolStats().uniqueFilters).toBe(1);
      expect(handleB.getDiagnostics().sharedFilterRefCount).toBe(1);
      expect(document.querySelectorAll('svg[data-apogee-owned="1"] defs filter')).toHaveLength(1);

      // Suspend B: refCount hits 0 -> <filter> detached from live <defs>, uniqueFilters === 0
      handleB.setFilterSuspended(true);
      expect(btnB.style.getPropertyValue('backdrop-filter')).toBe('none');
      expect(engine.getFilterPoolStats().uniqueFilters).toBe(0);
      expect(document.querySelectorAll('svg[data-apogee-owned="1"] defs filter')).toHaveLength(0);

      // Redundant setFilterSuspended(true) is a no-op
      const rebuildsBefore = handleA.getDiagnostics().rebuildCount;
      handleA.setFilterSuspended(true);
      expect(handleA.getDiagnostics().rebuildCount).toBe(rebuildsBefore);

      // updateGeometry while suspended must NOT rebuild filter or restore backdrop-filter
      handleA.updateGeometry({ width: 44, height: 44 });
      expect(handleA.getDiagnostics().rebuildCount).toBe(rebuildsBefore);
      expect(btnA.style.getPropertyValue('backdrop-filter')).toBe('none');
      expect(engine.getFilterPoolStats().uniqueFilters).toBe(0);
      expect(document.querySelectorAll('svg[data-apogee-owned="1"] defs filter')).toHaveLength(0);

      // Rapid true -> false -> true -> false toggling restores synchronously with accurate refcount
      for (let i = 0; i < 4; i += 1) {
        handleA.setFilterSuspended(false);
        expect(btnA.style.getPropertyValue('backdrop-filter')).toMatch(/^url\(#.+\)$/);
        expect(engine.getFilterPoolStats().uniqueFilters).toBe(1);
        expect(handleA.getDiagnostics().sharedFilterRefCount).toBe(1);
        expect(document.querySelectorAll('svg[data-apogee-owned="1"] defs filter')).toHaveLength(1);

        handleA.setFilterSuspended(true);
        expect(btnA.style.getPropertyValue('backdrop-filter')).toBe('none');
        expect(engine.getFilterPoolStats().uniqueFilters).toBe(0);
        expect(document.querySelectorAll('svg[data-apogee-owned="1"] defs filter')).toHaveLength(0);
      }

      // Final synchronous restore on A, then dispose B while suspended and A while suspended
      handleA.setFilterSuspended(false);
      expect(btnA.style.getPropertyValue('backdrop-filter')).toMatch(/^url\(#.+\)$/);
      handleB.dispose();
      handleB.setFilterSuspended(false); // post-dispose no-op
      expect(btnB.style.getPropertyValue('backdrop-filter')).toBe('');

      handleA.setFilterSuspended(true);
      handleA.dispose();
      expect(btnA.style.getPropertyValue('backdrop-filter')).toBe('');
      expect(engine.getSurfaceCount()).toBe(0);
      expect(engine.getFilterPoolStats().uniqueFilters).toBe(0);
      expect(document.querySelectorAll('svg[data-apogee-owned="1"] defs filter')).toHaveLength(0);

      engine.dispose();
      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
    } finally {
      mockGl.restore();
    }
  });

  it('ignores ResizeObserver-driven geometry rebuilds while filterSuspended is true', () => {
    const mockGl = installMockGpuWebGL2({ returnNullWebgl2: true });
    try {
      const engine = track(new SvgGlassFilterEngine(document, { sdfMapMode: 'data-url' }));
      const btn = document.createElement('div');
      mockLayoutBox(btn, { width: 32, height: 32 });
      document.body.appendChild(btn);

      const handle = engine.attachSurface(btn, {
        viewportCulling: false,
        pointLight: false,
        allowParametric: false,
      });

      handle.setFilterSuspended(true);
      const rebuildsBefore = handle.getDiagnostics().rebuildCount;

      // ResizeObserver firing while suspended must record dimensions in O(1) without scheduling rAF / rebuildSurface
      mockLayoutBox(btn, { width: 52, height: 52 });
      ro.trigger(btn, { borderBoxWidth: 52, borderBoxHeight: 52 });
      raf.flushAll();

      expect(handle.getDiagnostics().rebuildCount).toBe(rebuildsBefore);
      expect(btn.style.getPropertyValue('backdrop-filter')).toBe('none');
      expect(engine.getFilterPoolStats().uniqueFilters).toBe(0);
      expect(document.querySelectorAll('svg[data-apogee-owned="1"] defs filter')).toHaveLength(0);

      engine.dispose();
    } finally {
      mockGl.restore();
    }
  });

  it('enforces allowParametric: false compact static graph without colliding with identical-size allowParametric: true surface in the filter pool', () => {
    const mockGl = installMockGpuWebGL2({ returnNullWebgl2: true });
    try {
      const engine = track(new SvgGlassFilterEngine(document, { sdfMapMode: 'data-url' }));

      const elParam = document.createElement('div');
      const elStatic = document.createElement('div');
      // Identical size & options except allowParametric (skipFilterSdfClip: true enables parametric mode)
      mockLayoutBox(elParam, { width: 320, height: 220 });
      mockLayoutBox(elStatic, { width: 320, height: 220 });
      document.body.appendChild(elParam);
      document.body.appendChild(elStatic);

      const hParam = engine.attachSurface(elParam, {
        viewportCulling: false,
        pointLight: false,
        skipFilterSdfClip: true,
        allowParametric: true,
      });
      const hStatic = engine.attachSurface(elStatic, {
        viewportCulling: false,
        pointLight: false,
        skipFilterSdfClip: true,
        allowParametric: false,
      });

      const dParam = hParam.getDiagnostics();
      const dStatic = hStatic.getDiagnostics();

      expect(dParam.parametricActive).toBe(true);
      expect(dStatic.parametricActive).toBe(false);
      expect(dStatic.filterId).not.toBe(dParam.filterId);
      expect(dParam.sharedFilterRefCount).toBe(1);
      expect(dStatic.sharedFilterRefCount).toBe(1);
      expect(engine.getFilterPoolStats().uniqueFilters).toBe(2);

      // Static filter graph must emit fewer <feImage> tile nodes than the multi-tile parametric pack
      const paramFilterEl = document.getElementById(dParam.filterId)!;
      const staticFilterEl = document.getElementById(dStatic.filterId)!;
      expect(paramFilterEl).not.toBeNull();
      expect(staticFilterEl).not.toBeNull();
      const paramImages = paramFilterEl.querySelectorAll('feImage').length;
      const staticImages = staticFilterEl.querySelectorAll('feImage').length;
      expect(staticImages).toBeLessThan(paramImages);

      // Resizing the parametric surface in-place must NEVER mutate the static sibling's filter
      const staticFilterIdBefore = dStatic.filterId;
      hParam.updateGeometry({ width: 380, height: 240 });
      expect(hStatic.getDiagnostics().filterId).toBe(staticFilterIdBefore);
      expect(hStatic.getDiagnostics().parametricActive).toBe(false);

      engine.dispose();
    } finally {
      mockGl.restore();
    }
  });

  it('bounds wide-scatter feGaussianBlur stdDeviation to <= 30 on tiny 28x28 surfaces while preserving full 140 on >= 200x200 surfaces', () => {
    const mockGl = installMockGpuWebGL2({ returnNullWebgl2: true });
    try {
      const engine = track(new SvgGlassFilterEngine(document, { sdfMapMode: 'data-url' }));

      const tinyEl = document.createElement('div');
      const pillEl = document.createElement('div');
      const largeEl = document.createElement('div');
      mockLayoutBox(tinyEl, { width: 28, height: 28 });
      mockLayoutBox(pillEl, { width: 80, height: 32 });
      mockLayoutBox(largeEl, { width: 200, height: 200 });
      document.body.appendChild(tinyEl);
      document.body.appendChild(pillEl);
      document.body.appendChild(largeEl);

      const hTiny = engine.attachSurface(tinyEl, {
        viewportCulling: false,
        pointLight: false,
        allowParametric: false,
      });
      const hPill = engine.attachSurface(pillEl, {
        viewportCulling: false,
        pointLight: false,
        allowParametric: false,
      });
      const hLarge = engine.attachSurface(largeEl, {
        viewportCulling: false,
        pointLight: false,
        allowParametric: false,
      });

      const readWideSigma = (filterId: string): number => {
        const filter = document.getElementById(filterId);
        expect(filter).not.toBeNull();
        const wideBlur = filter!.querySelector('feGaussianBlur[result="a_wide_lin"]');
        expect(wideBlur).not.toBeNull();
        return Number.parseFloat(wideBlur!.getAttribute('stdDeviation') ?? 'NaN');
      };

      const tinySigma = readWideSigma(hTiny.getDiagnostics().filterId);
      const pillSigma = readWideSigma(hPill.getDiagnostics().filterId);
      const largeSigma = readWideSigma(hLarge.getDiagnostics().filterId);

      // Tiny 28x28: bounded <= 30 (clamped at 24)
      expect(tinySigma).toBeGreaterThanOrEqual(24);
      expect(tinySigma).toBeLessThanOrEqual(30);

      // Intermediate 80x32: strictly bounded below 140 (80 * 0.85 = 68)
      expect(pillSigma).toBeCloseTo(68, 2);
      expect(pillSigma).toBeLessThan(SOFT_GLASS_BASE_OPTICS.ambientScatterRadius);

      // >= 200x200: exact locked SOFT_GLASS_BASE_OPTICS.ambientScatterRadius (140)
      expect(largeSigma).toBe(SOFT_GLASS_BASE_OPTICS.ambientScatterRadius);
      expect(largeSigma).toBe(140);

      engine.dispose();
    } finally {
      mockGl.restore();
    }
  });

  it('invokes SmoothHeight onAnimationFrame strictly during active WAAPI animation and hard-cancels its rAF on settle, width-cancel, motionTier change, and dispose', () => {
    const el = document.createElement('div');
    mockLayoutBox(el, { width: 320, height: 100 });
    document.body.appendChild(el);

    const frameHeights: number[] = [];
    const states: boolean[] = [];

    const handle = track(
      attachSmoothHeight(el, {
        onAnimationFrame: (h) => frameHeights.push(h),
        onAnimationStateChange: (anim) => states.push(anim),
      })
    );

    // Strict 0 FPS at rest before any resize
    expect(frameHeights).toEqual([]);
    expect(raf.pendingCount()).toBe(0);

    // 1. Trigger width-invariant height jump (100 -> 220) -> invokes onAnimationFrame per active frame
    mockLayoutBox(el, { width: 320, height: 220 });
    ro.trigger(el, { borderBoxWidth: 320, borderBoxHeight: 220 });
    expect(handle.isAnimating()).toBe(true);
    expect(states).toEqual([true]);
    expect(raf.pendingCount()).toBe(1);

    mockLayoutBox(el, { width: 320, height: 140 });
    raf.flushNext();
    mockLayoutBox(el, { width: 320, height: 185 });
    raf.flushNext();
    mockLayoutBox(el, { width: 320, height: 210 });
    raf.flushNext();
    expect(frameHeights).toEqual([140, 185, 210]);
    expect(raf.pendingCount()).toBe(1);

    // 2. Natural settle hard-cancels pending frame-hook rAF -> 0 post-settle calls
    mockLayoutBox(el, { width: 320, height: 220 });
    const cancelsBeforeFinish = raf.cancelCount();
    waapi.latest()!.triggerFinish();
    expect(handle.isAnimating()).toBe(false);
    expect(raf.pendingCount()).toBe(0);
    expect(raf.cancelCount()).toBeGreaterThan(cancelsBeforeFinish);
    raf.flushAll();
    expect(frameHeights).toEqual([140, 185, 210]);

    // 3. Width-change cancellation (sash drag) hard-cancels rAF -> 0 post-cancel calls
    mockLayoutBox(el, { width: 320, height: 120 });
    ro.trigger(el, { borderBoxWidth: 320, borderBoxHeight: 120 });
    expect(handle.isAnimating()).toBe(true);
    mockLayoutBox(el, { width: 320, height: 170 });
    raf.flushNext();
    expect(frameHeights).toEqual([140, 185, 210, 170]);

    const cancelsBeforeWidthCancel = raf.cancelCount();
    mockLayoutBox(el, { width: 380, height: 120 });
    ro.trigger(el, { borderBoxWidth: 380, borderBoxHeight: 120 });
    expect(handle.isAnimating()).toBe(false);
    expect(raf.pendingCount()).toBe(0);
    expect(raf.cancelCount()).toBeGreaterThan(cancelsBeforeWidthCancel);
    raf.flushAll();
    expect(frameHeights).toEqual([140, 185, 210, 170]);

    // 4. setMotionTier('reduced') hard-cancels rAF
    mockLayoutBox(el, { width: 380, height: 240 });
    ro.trigger(el, { borderBoxWidth: 380, borderBoxHeight: 240 });
    expect(handle.isAnimating()).toBe(true);
    expect(raf.pendingCount()).toBe(1);
    handle.setMotionTier('reduced');
    expect(handle.isAnimating()).toBe(false);
    expect(raf.pendingCount()).toBe(0);
    handle.setMotionTier('precision');

    // 5. Host WAAPI oncancel hard-cancels rAF
    mockLayoutBox(el, { width: 380, height: 140 });
    ro.trigger(el, { borderBoxWidth: 380, borderBoxHeight: 140 });
    expect(handle.isAnimating()).toBe(true);
    expect(raf.pendingCount()).toBe(1);
    waapi.latest()!.triggerHostCancel();
    expect(handle.isAnimating()).toBe(false);
    expect(raf.pendingCount()).toBe(0);

    // 6. dispose() mid-animation hard-cancels rAF -> 0 post-dispose calls
    mockLayoutBox(el, { width: 380, height: 260 });
    ro.trigger(el, { borderBoxWidth: 380, borderBoxHeight: 260 });
    expect(handle.isAnimating()).toBe(true);
    expect(raf.pendingCount()).toBe(1);
    const countBeforeDispose = frameHeights.length;
    const cancelsBeforeDispose = raf.cancelCount();
    handle.dispose();
    expect(handle.isAnimating()).toBe(false);
    expect(raf.pendingCount()).toBe(0);
    expect(raf.cancelCount()).toBeGreaterThan(cancelsBeforeDispose);
    raf.flushAll();
    expect(frameHeights).toHaveLength(countBeforeDispose);
  });

  it('hard-cancels SmoothHeight onAnimationFrame rAF immediately when mid-flight interactive retarget aborts animation', () => {
    const el = document.createElement('div');
    mockLayoutBox(el, { width: 320, height: 100 });
    document.body.appendChild(el);

    const frameHeights: number[] = [];
    const handle = track(
      attachSmoothHeight(el, {
        onAnimationFrame: (h) => frameHeights.push(h),
      })
    );

    mockLayoutBox(el, { width: 320, height: 240 });
    ro.trigger(el, { borderBoxWidth: 320, borderBoxHeight: 240 });
    expect(handle.isAnimating()).toBe(true);
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    // Simulate width shift before retarget rAF executes so checkMidFlightRetarget aborts animation
    mockLayoutBox(el, { width: 420, height: 240 });
    raf.flushNext(); // frameHook re-arms frameHookRafId
    const countAfterFrame = frameHeights.length;
    const cancelsBeforeAbort = raf.cancelCount();
    raf.flushNext(); // retargetRaf -> aborts animation

    expect(handle.isAnimating()).toBe(false);
    expect(raf.cancelCount()).toBeGreaterThan(cancelsBeforeAbort);
    expect(raf.pendingCount()).toBe(0);
    raf.flushAll();
    expect(frameHeights).toHaveLength(countAfterFrame);
  });

  it('stops SmoothHeight onAnimationFrame pump immediately if the callback itself disposes the handle', () => {
    const el = document.createElement('div');
    mockLayoutBox(el, { width: 300, height: 80 });
    document.body.appendChild(el);

    let calls = 0;
    let handle!: ReturnType<typeof attachSmoothHeight>;
    handle = track(
      attachSmoothHeight(el, {
        onAnimationFrame: () => {
          calls += 1;
          handle.dispose();
        },
      })
    );

    mockLayoutBox(el, { width: 300, height: 180 });
    ro.trigger(el, { borderBoxWidth: 300, borderBoxHeight: 180 });
    expect(handle.isAnimating()).toBe(true);

    raf.flushNext();
    expect(calls).toBe(1);
    expect(raf.pendingCount()).toBe(0);
    raf.flushAll();
    expect(calls).toBe(1);
  });
});
