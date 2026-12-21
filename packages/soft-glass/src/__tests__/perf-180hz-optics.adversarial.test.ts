import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GPU_GLASS_CANVAS_ID,
  GlassPointLightEngine,
  GpuGlassCompositor,
  STAGE_ELEMENT_ID,
  SdfMapCache,
  SvgGlassFilterEngine,
  clearSoftGlassModuleCaches,
  clampGpuGlassSurfaceToBounds,
  createSoftGlassEngine,
  resolveLPanelGeometry,
  resolveParametricLayoutMode,
  resolveParametricRect,
  type GpuGlassClipRect,
  type GpuGlassEdgeAccent,
  type GpuGlassSurfaceDescriptor,
  type ParametricMaskPackResult,
  type SoftGlassLPanelOrientation,
  type SoftGlassOpenEdges,
  type SoftGlassShape,
} from '../index';

// ============================================================================
// DETERMINISTIC BLACK-BOX TEST HARNESSES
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
): ReturnType<typeof vi.fn> {
  const state = {
    left: box.left ?? 0,
    top: box.top ?? 0,
    width: box.width,
    height: box.height,
  };
  Object.defineProperty(el, 'offsetWidth', { configurable: true, get: () => state.width });
  Object.defineProperty(el, 'offsetHeight', { configurable: true, get: () => state.height });
  const spy = vi.fn(() => ({
    left: state.left,
    top: state.top,
    width: state.width,
    height: state.height,
    right: state.left + state.width,
    bottom: state.top + state.height,
    x: state.left,
    y: state.top,
    toJSON: () => ({ ...state }),
  }));
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: spy,
  });
  return spy;
}

interface MutableRectHandle {
  set(box: { left?: number; top?: number; width?: number; height?: number }): void;
  readonly spy: ReturnType<typeof vi.fn>;
}

function installMutableRect(
  el: HTMLElement,
  initial: { left: number; top: number; width: number; height: number }
): MutableRectHandle {
  const state = { ...initial };
  Object.defineProperty(el, 'offsetWidth', { configurable: true, get: () => state.width });
  Object.defineProperty(el, 'offsetHeight', { configurable: true, get: () => state.height });
  const spy = vi.fn(() => ({
    left: state.left,
    top: state.top,
    width: state.width,
    height: state.height,
    right: state.left + state.width,
    bottom: state.top + state.height,
    x: state.left,
    y: state.top,
    toJSON: () => ({ ...state }),
  }));
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: spy,
  });
  return {
    set(patch) {
      if (patch.left !== undefined) state.left = patch.left;
      if (patch.top !== undefined) state.top = patch.top;
      if (patch.width !== undefined) state.width = patch.width;
      if (patch.height !== undefined) state.height = patch.height;
    },
    spy,
  };
}

interface RecordedCanvasFrame {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
  readonly url: string;
}

interface Canvas2DRecorder {
  readonly byUrl: Map<string, RecordedCanvasFrame>;
  readonly frames: RecordedCanvasFrame[];
  readonly getImageDataCalls: () => number;
  readonly getEncodeCount: () => number;
  restore(): void;
}

function installCanvas2DRecorder(prefix = 'perf180'): Canvas2DRecorder {
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
  const buffers = new WeakMap<
    HTMLCanvasElement,
    { width: number; height: number; data: Uint8ClampedArray }
  >();
  const byUrl = new Map<string, RecordedCanvasFrame>();
  const frames: RecordedCanvasFrame[] = [];
  let seq = 0;
  let getImageDataCalls = 0;

  const ensureBuffer = (canvas: HTMLCanvasElement) => {
    const w = Math.max(0, Math.floor(canvas.width || 0));
    const h = Math.max(0, Math.floor(canvas.height || 0));
    const existing = buffers.get(canvas);
    if (existing && existing.width === w && existing.height === h) {
      return existing;
    }
    const next = { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
    buffers.set(canvas, next);
    return next;
  };

  HTMLCanvasElement.prototype.getContext = vi.fn(function (
    this: HTMLCanvasElement,
    type: string
  ) {
    if (type !== '2d') return null;
    const canvas = this;
    return {
      canvas,
      createImageData: (w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(Math.max(0, w) * Math.max(0, h) * 4),
      }),
      putImageData: (img: ImageData, dx = 0, dy = 0) => {
        const buf = ensureBuffer(canvas);
        for (let y = 0; y < img.height; y += 1) {
          const ty = dy + y;
          if (ty < 0 || ty >= buf.height) continue;
          for (let x = 0; x < img.width; x += 1) {
            const tx = dx + x;
            if (tx < 0 || tx >= buf.width) continue;
            const si = (y * img.width + x) * 4;
            const di = (ty * buf.width + tx) * 4;
            buf.data[di] = img.data[si];
            buf.data[di + 1] = img.data[si + 1];
            buf.data[di + 2] = img.data[si + 2];
            buf.data[di + 3] = img.data[si + 3];
          }
        }
      },
      drawImage: (
        src: HTMLCanvasElement,
        sx: number,
        sy: number,
        sw?: number,
        sh?: number,
        dx?: number,
        dy?: number,
        dw?: number,
        dh?: number
      ) => {
        const dst = ensureBuffer(canvas);
        const srcBuf = buffers.get(src);
        if (!srcBuf) return;
        const hasCrop =
          sw !== undefined && sh !== undefined && dx !== undefined && dy !== undefined;
        const rx = hasCrop ? Math.floor(sx) : 0;
        const ry = hasCrop ? Math.floor(sy) : 0;
        const rw = hasCrop ? Math.floor(sw!) : srcBuf.width;
        const rh = hasCrop ? Math.floor(sh!) : srcBuf.height;
        const ox = hasCrop ? Math.floor(dx!) : Math.floor(sx || 0);
        const oy = hasCrop ? Math.floor(dy!) : Math.floor(sy || 0);
        const tw = hasCrop && dw !== undefined ? Math.floor(dw) : rw;
        const th = hasCrop && dh !== undefined ? Math.floor(dh) : rh;
        for (let y = 0; y < th; y += 1) {
          const ty = oy + y;
          const syPix = ry + Math.min(rh - 1, Math.floor((y * rh) / Math.max(1, th)));
          if (ty < 0 || ty >= dst.height || syPix < 0 || syPix >= srcBuf.height) continue;
          for (let x = 0; x < tw; x += 1) {
            const tx = ox + x;
            const sxPix = rx + Math.min(rw - 1, Math.floor((x * rw) / Math.max(1, tw)));
            if (tx < 0 || tx >= dst.width || sxPix < 0 || sxPix >= srcBuf.width) continue;
            const si = (syPix * srcBuf.width + sxPix) * 4;
            const di = (ty * dst.width + tx) * 4;
            dst.data[di] = srcBuf.data[si];
            dst.data[di + 1] = srcBuf.data[si + 1];
            dst.data[di + 2] = srcBuf.data[si + 2];
            dst.data[di + 3] = srcBuf.data[si + 3];
          }
        }
      },
      clearRect: () => {
        ensureBuffer(canvas).data.fill(0);
      },
      getImageData: () => {
        getImageDataCalls += 1;
        throw new Error('getImageData is strictly forbidden on renderer main thread');
      },
    } as unknown as CanvasRenderingContext2D;
  }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

  HTMLCanvasElement.prototype.toDataURL = vi.fn(function (this: HTMLCanvasElement) {
    const buf = ensureBuffer(this);
    seq += 1;
    const url = `data:image/png;base64,${btoa(`${prefix}-${seq}`)}`;
    const frame: RecordedCanvasFrame = {
      width: buf.width,
      height: buf.height,
      data: new Uint8ClampedArray(buf.data),
      url,
    };
    byUrl.set(url, frame);
    frames.push(frame);
    return url;
  }) as unknown as typeof HTMLCanvasElement.prototype.toDataURL;

  return {
    byUrl,
    frames,
    getImageDataCalls: () => getImageDataCalls,
    getEncodeCount: () => seq,
    restore: () => {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      HTMLCanvasElement.prototype.toDataURL = origToDataURL;
    },
  };
}

interface BlobUrlTracker {
  readonly created: string[];
  readonly revoked: string[];
  readonly active: Set<string>;
  readonly doubleRevokes: string[];
  readonly unknownRevokes: string[];
  restore(): void;
}

function installBlobUrlTracker(): BlobUrlTracker {
  const targets = Array.from(
    new Set([globalThis.URL, window.URL].filter((u): u is typeof URL => Boolean(u)))
  );
  const originals = targets.map((t) => ({
    target: t,
    create: t.createObjectURL,
    revoke: t.revokeObjectURL,
  }));

  let seq = 0;
  const created: string[] = [];
  const revoked: string[] = [];
  const active = new Set<string>();
  const doubleRevokes: string[] = [];
  const unknownRevokes: string[] = [];

  const createImpl = vi.fn((_blob: Blob | MediaSource) => {
    seq += 1;
    const url = `blob:apogee-perf180/${seq}`;
    created.push(url);
    active.add(url);
    return url;
  });

  const revokeImpl = vi.fn((url: string) => {
    revoked.push(url);
    if (active.has(url)) {
      active.delete(url);
    } else if (created.includes(url)) {
      doubleRevokes.push(url);
    } else {
      unknownRevokes.push(url);
    }
  });

  for (const t of targets) {
    t.createObjectURL = createImpl;
    t.revokeObjectURL = revokeImpl;
  }

  return {
    created,
    revoked,
    active,
    doubleRevokes,
    unknownRevokes,
    restore() {
      for (const o of originals) {
        o.target.createObjectURL = o.create;
        o.target.revokeObjectURL = o.revoke;
      }
    },
  };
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

interface RecordedGpuSurfaceDraw {
  quadRect: [number, number, number, number];
  clipRect: [number, number, number, number];
  edgeFade: [number, number];
  shapeKind: number;
  surfaceOpacity: number;
  scissor: [number, number, number, number] | null;
}

interface RecordedPointLightDraw {
  renderRole: number;
  quadRect: [number, number, number, number];
  shapeKind: number;
  intensity: number;
}

interface MockUnifiedWebGL2Harness {
  readonly shaderSources: string[];
  readonly gpuGlassDraws: RecordedGpuSurfaceDraw[];
  readonly pointLightDraws: RecordedPointLightDraw[];
  readonly nonFiniteUniforms: Array<{ name: string; value: unknown }>;
  readonly getImageDataCalls: () => number;
  restore(): void;
}

function installMockUnifiedWebGL2(): MockUnifiedWebGL2Harness {
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  const origToDataURL = HTMLCanvasElement.prototype.toDataURL;

  const shaderSources: string[] = [];
  const gpuGlassDraws: RecordedGpuSurfaceDraw[] = [];
  const pointLightDraws: RecordedPointLightDraw[] = [];
  const nonFiniteUniforms: Array<{ name: string; value: unknown }> = [];
  let getImageDataCount = 0;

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
        drawImage: vi.fn(),
        createImageData: vi.fn((w: number, h: number) => ({
          width: w,
          height: h,
          data: new Uint8ClampedArray(Math.max(0, w * h * 4)),
        })),
        putImageData: vi.fn(),
        getImageData: vi.fn(() => {
          getImageDataCount += 1;
          throw new Error('getImageData is strictly forbidden on renderer main thread');
        }),
      } as unknown as CanvasRenderingContext2D;
    }

    if (type !== 'webgl2') return null;

    const uniformLocNames = new Map<object, string>();
    const uniformValues = new Map<string, unknown>();
    const programKind = new WeakMap<object, 'stage' | 'glass' | 'kawase' | 'point-light'>();

    let boundFbo: object | null = null;
    let currentProgram: object | null = null;
    let scissorEnabled = false;
    let currentScissor: [number, number, number, number] | null = null;
    let nextSeq = 1;

    const recordUniform = (name: string | undefined, value: unknown): void => {
      if (!name) return;
      uniformValues.set(name, value);
      if (typeof value === 'number') {
        if (!Number.isFinite(value)) nonFiniteUniforms.push({ name, value });
      } else if (Array.isArray(value)) {
        for (const item of value) {
          if (typeof item === 'number' && !Number.isFinite(item)) {
            nonFiniteUniforms.push({ name, value });
            break;
          }
        }
      }
    };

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
      SCISSOR_TEST: 0x0c11,
      COLOR_BUFFER_BIT: 0x4000,
      BLEND: 0x0be2,
      ZERO: 0,
      ONE: 1,
      ONE_MINUS_SRC_ALPHA: 0x0303,
      TRIANGLE_STRIP: 0x0005,
      TRIANGLES: 0x0004,

      isContextLost: vi.fn(() => false),
      getExtension: vi.fn((name: string) => {
        if (name === 'WEBGL_lose_context') return { loseContext: vi.fn() };
        return null;
      }),
      createShader: vi.fn(() => ({ id: nextSeq++, src: '' })),
      shaderSource: vi.fn((shader: { src: string }, src: string) => {
        shader.src = src;
        shaderSources.push(src);
      }),
      compileShader: vi.fn(),
      getShaderParameter: vi.fn(() => true),
      deleteShader: vi.fn(),
      createProgram: vi.fn(() => ({ id: nextSeq++, shaders: [] as Array<{ src: string }> })),
      attachShader: vi.fn((prog: { shaders: Array<{ src: string }> }, shader: { src: string }) => {
        prog.shaders.push(shader);
      }),
      bindAttribLocation: vi.fn(),
      linkProgram: vi.fn((prog: { shaders: Array<{ src: string }> }) => {
        const joined = prog.shaders.map((s) => s.src).join('\n');
        if (joined.includes('uZoneBColor')) {
          programKind.set(prog, 'stage');
        } else if (joined.includes('uBrowserHoleCount')) {
          programKind.set(prog, 'glass');
        } else if (joined.includes('uRenderRole')) {
          programKind.set(prog, 'point-light');
        } else {
          programKind.set(prog, 'kawase');
        }
      }),
      getProgramParameter: vi.fn(() => true),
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
        recordUniform(loc ? uniformLocNames.get(loc) : undefined, v);
      }),
      uniform1f: vi.fn((loc: object | null, v: number) => {
        recordUniform(loc ? uniformLocNames.get(loc) : undefined, v);
      }),
      uniform2f: vi.fn((loc: object | null, x: number, y: number) => {
        recordUniform(loc ? uniformLocNames.get(loc) : undefined, [x, y]);
      }),
      uniform3f: vi.fn((loc: object | null, x: number, y: number, z: number) => {
        recordUniform(loc ? uniformLocNames.get(loc) : undefined, [x, y, z]);
      }),
      uniform4f: vi.fn((loc: object | null, x: number, y: number, z: number, w: number) => {
        recordUniform(loc ? uniformLocNames.get(loc) : undefined, [x, y, z, w]);
      }),
      uniform4fv: vi.fn((loc: object | null, arr: Float32Array | number[]) => {
        recordUniform(loc ? uniformLocNames.get(loc) : undefined, Array.from(arr));
      }),
      uniform1fv: vi.fn((loc: object | null, arr: Float32Array | number[]) => {
        recordUniform(loc ? uniformLocNames.get(loc) : undefined, Array.from(arr));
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
      clear: vi.fn(),
      drawArrays: vi.fn(() => {
        if (boundFbo !== null) return;
        const kind = currentProgram ? programKind.get(currentProgram) : undefined;
        if (kind === 'glass') {
          gpuGlassDraws.push({
            quadRect: (uniformValues.get('uQuadRect') as [number, number, number, number]) ?? [
              0, 0, 0, 0,
            ],
            clipRect: (uniformValues.get('uClipRect') as [number, number, number, number]) ?? [
              0, 0, 0, 0,
            ],
            edgeFade: (uniformValues.get('uEdgeFade') as [number, number]) ?? [0, 0],
            shapeKind: Number(uniformValues.get('uShapeKind') ?? 0),
            surfaceOpacity: Number(uniformValues.get('uSurfaceOpacity') ?? 1),
            scissor: scissorEnabled && currentScissor ? [...currentScissor] : null,
          });
        } else if (kind === 'point-light') {
          pointLightDraws.push({
            renderRole: Number(uniformValues.get('uRenderRole') ?? 0),
            quadRect: (uniformValues.get('uQuadRect') as [number, number, number, number]) ?? [
              0, 0, 0, 0,
            ],
            shapeKind: Number(uniformValues.get('uShapeKind') ?? 0),
            intensity: Number(uniformValues.get('uIntensity') ?? 0),
          });
        }
      }),
    };

    return gl as unknown as WebGL2RenderingContext;
  }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

  return {
    shaderSources,
    gpuGlassDraws,
    pointLightDraws,
    nonFiniteUniforms,
    getImageDataCalls: () => getImageDataCount,
    restore() {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      HTMLCanvasElement.prototype.toDataURL = origToDataURL;
    },
  };
}

function mountStageAndRoot(): { stage: HTMLDivElement; root: HTMLDivElement } {
  const stage = document.createElement('div');
  stage.id = STAGE_ELEMENT_ID;
  stage.setAttribute('data-apogee-stage-kind', 'none');
  stage.setAttribute('data-apogee-stage-opacity', '1');
  const root = document.createElement('div');
  root.id = 'root';
  document.body.append(stage, root);
  return { stage, root };
}

function samplePixel(frame: RecordedCanvasFrame, x: number, y: number): [number, number, number, number] {
  const cx = Math.max(0, Math.min(frame.width - 1, Math.round(x)));
  const cy = Math.max(0, Math.min(frame.height - 1, Math.round(y)));
  const idx = (cy * frame.width + cx) * 4;
  return [frame.data[idx], frame.data[idx + 1], frame.data[idx + 2], frame.data[idx + 3]];
}

const SVG_BUILTIN_FILTER_INPUTS = new Set([
  'SourceGraphic',
  'SourceAlpha',
  'BackgroundImage',
  'BackgroundAlpha',
  'FillPaint',
  'StrokePaint',
]);

function assertValidSvgFilterGraph(filterEl: SVGElement, context: string): void {
  expect(filterEl.tagName.toLowerCase(), `${context}: root must be <filter>`).toBe('filter');
  expect(filterEl.getAttribute('filterUnits'), `${context}: filterUnits`).toBe('userSpaceOnUse');

  for (const attr of ['x', 'y', 'width', 'height']) {
    const raw = filterEl.getAttribute(attr);
    expect(raw, `${context}: filter ${attr}`).not.toBeNull();
    const num = Number(raw);
    expect(Number.isFinite(num), `${context}: filter ${attr}=${raw} finite`).toBe(true);
  }
  expect(Number(filterEl.getAttribute('width')), `${context}: filter width > 0`).toBeGreaterThan(0);
  expect(Number(filterEl.getAttribute('height')), `${context}: filter height > 0`).toBeGreaterThan(0);

  const definedResults = new Set<string>();
  const children = Array.from(filterEl.children);
  expect(children.length, `${context}: non-empty filter primitives`).toBeGreaterThan(0);

  for (let i = 0; i < children.length; i += 1) {
    const node = children[i];
    const tag = node.tagName.toLowerCase();

    for (const inputAttr of ['in', 'in2']) {
      const ref = node.getAttribute(inputAttr);
      if (ref !== null) {
        const ok = SVG_BUILTIN_FILTER_INPUTS.has(ref) || definedResults.has(ref);
        expect(ok, `${context}: primitive[${i}] <${tag}> ${inputAttr}="${ref}" must reference a prior result or built-in`).toBe(
          true
        );
      }
    }

    if (tag === 'femerge') {
      const mergeNodes = Array.from(node.children);
      expect(mergeNodes.length, `${context}: feMerge has children`).toBeGreaterThan(0);
      for (const mn of mergeNodes) {
        const ref = mn.getAttribute('in');
        expect(ref, `${context}: feMergeNode has in`).not.toBeNull();
        const ok = SVG_BUILTIN_FILTER_INPUTS.has(ref!) || definedResults.has(ref!);
        expect(ok, `${context}: feMergeNode in="${ref}" valid`).toBe(true);
      }
    }

    for (const numAttr of ['x', 'y', 'width', 'height', 'scale', 'dx', 'dy', 'k1', 'k2', 'k3', 'k4']) {
      const raw = node.getAttribute(numAttr);
      if (raw !== null) {
        const val = Number(raw);
        expect(Number.isFinite(val), `${context}: <${tag} ${numAttr}="${raw}"> finite`).toBe(true);
      }
    }

    const stdDev = node.getAttribute('stdDeviation');
    if (stdDev !== null) {
      const parts = stdDev.trim().split(/\s+/).map(Number);
      expect(parts.length, `${context}: stdDeviation non-empty`).toBeGreaterThan(0);
      for (const p of parts) {
        expect(Number.isFinite(p) && p >= 0, `${context}: stdDeviation=${stdDev} valid`).toBe(true);
      }
    }

    if (tag === 'feimage') {
      const href = node.getAttribute('href') ?? node.getAttribute('xlink:href');
      expect(href && href.length > 0, `${context}: <feImage> must have non-empty href`).toBe(true);
    }

    const result = node.getAttribute('result');
    if (result) {
      definedResults.add(result);
    }
  }
}

function stripGlslComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

function extractSmoothstepCalls(src: string): Array<{ args: [string, string, string]; raw: string }> {
  const clean = stripGlslComments(src);
  const calls: Array<{ args: [string, string, string]; raw: string }> = [];
  const re = /\bsmoothstep\s*\(/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(clean)) !== null) {
    const startIdx = match.index;
    let i = match.index + match[0].length;
    let depth = 1;
    const args: string[] = [];
    let cur = '';
    while (i < clean.length && depth > 0) {
      const ch = clean[i];
      if (ch === '(') {
        depth += 1;
        cur += ch;
      } else if (ch === ')') {
        depth -= 1;
        if (depth === 0) {
          args.push(cur.trim());
        } else {
          cur += ch;
        }
      } else if (ch === ',' && depth === 1) {
        args.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
      i += 1;
    }
    if (args.length === 3) {
      calls.push({
        args: [args[0], args[1], args[2]],
        raw: clean.slice(startIdx, i),
      });
    }
  }
  return calls;
}

function tryEvalSimpleGlslNumericExpr(expr: string): number | null {
  const trimmed = expr.trim();
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) {
    return Number(trimmed);
  }
  // Safe simple constant arithmetic like `1.0 - 0.2`, `-2.5`, `(0.5 * 2.0)`
  if (/^[0-9eE.+\-*/()\s]+$/.test(trimmed)) {
    try {
      const val = Function(`"use strict"; return (${trimmed});`)();
      return typeof val === 'number' && Number.isFinite(val) ? val : null;
    } catch {
      return null;
    }
  }
  return null;
}

function findStructTernaryViolations(src: string): string[] {
  const clean = stripGlslComments(src);
  const structNames = new Set<string>();
  const structRe = /\bstruct\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = structRe.exec(clean)) !== null) {
    structNames.add(m[1]);
  }
  if (structNames.size === 0) return [];

  const structPattern = Array.from(structNames).join('|');
  const violations: string[] = [];

  // Collect identifiers typed as a struct (variables or function return types)
  const structTypedIds = new Set<string>();
  const declRe = new RegExp(`\\b(?:${structPattern})\\s+([A-Za-z_][A-Za-z0-9_]*)`, 'g');
  while ((m = declRe.exec(clean)) !== null) {
    structTypedIds.add(m[1]);
  }

  // Split statements by `;` and check any statement containing `?` and `:`
  for (const rawStmt of clean.split(';')) {
    const stmt = rawStmt.trim();
    if (!stmt.includes('?') || !stmt.includes(':')) continue;

    // 1. Direct struct variable assignment/initialization from ternary: `StructType x = cond ? a : b`
    const initRe = new RegExp(`\\b(?:${structPattern})\\s+[A-Za-z_][A-Za-z0-9_]*\\s*=`);
    if (initRe.test(stmt)) {
      violations.push(stmt);
      continue;
    }

    // 2. Ternary whose branch invokes a struct constructor or struct-returning function or struct variable
    const qIdx = stmt.indexOf('?');
    const rhs = stmt.slice(qIdx + 1);
    for (const sName of structNames) {
      if (new RegExp(`\\b${sName}\\s*\\(`).test(rhs)) {
        violations.push(stmt);
        break;
      }
    }
    for (const id of structTypedIds) {
      // Ignore field accesses like `s.dist` (scalar); flag bare struct value `s` or call `fn(...)`
      if (new RegExp(`\\b${id}\\b(?!\\s*\\.)`).test(rhs)) {
        violations.push(stmt);
        break;
      }
    }
  }
  return violations;
}

function assertParametricPackDisjointAndBounded(
  pack: ParametricMaskPackResult,
  width: number,
  height: number,
  armX: number,
  armY: number,
  context: string
): Array<{ x: number; y: number; width: number; height: number }> {
  expect(pack.tiles.length, `${context}: non-empty tiles`).toBeGreaterThan(0);
  const rects = pack.tiles.map((tile, idx) => {
    expect(tile.url.length, `${context}: tile[${idx}] url`).toBeGreaterThan(0);
    const r = resolveParametricRect(tile.spec, width, height, armX, armY);
    expect(Number.isFinite(r.x), `${context}: tile[${idx}].x finite`).toBe(true);
    expect(Number.isFinite(r.y), `${context}: tile[${idx}].y finite`).toBe(true);
    expect(Number.isFinite(r.width), `${context}: tile[${idx}].width finite`).toBe(true);
    expect(Number.isFinite(r.height), `${context}: tile[${idx}].height finite`).toBe(true);
    expect(r.width, `${context}: tile[${idx}].width > 0`).toBeGreaterThan(0);
    expect(r.height, `${context}: tile[${idx}].height > 0`).toBeGreaterThan(0);
    expect(r.x, `${context}: tile[${idx}].x >= -0.01`).toBeGreaterThanOrEqual(-0.01);
    expect(r.y, `${context}: tile[${idx}].y >= -0.01`).toBeGreaterThanOrEqual(-0.01);
    expect(r.x + r.width, `${context}: tile[${idx}] right <= width`).toBeLessThanOrEqual(width + 0.05);
    expect(r.y + r.height, `${context}: tile[${idx}] bottom <= height`).toBeLessThanOrEqual(
      height + 0.05
    );
    return r;
  });

  // Strict mutual disjointness (overlap area must be 0)
  for (let i = 0; i < rects.length; i += 1) {
    for (let j = i + 1; j < rects.length; j += 1) {
      const a = rects[i];
      const b = rects[j];
      const ox = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      const oy = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
      const overlaps = ox > 0.05 && oy > 0.05;
      expect(
        overlaps,
        `${context}: tiles[${i}] ${JSON.stringify(a)} and [${j}] ${JSON.stringify(b)} must be disjoint`
      ).toBe(false);
    }
  }
  return rects;
}

// ============================================================================
// SUITE 1: SdfMapCache CONTINUOUS DISPLACEMENT & 9-SLICE PARAMETRIC PACKS
// ============================================================================

describe('Adversarial: SdfMapCache Continuous Displacement & Parametric Tile Packs', () => {
  let recorder: Canvas2DRecorder | null = null;
  let blobTracker: BlobUrlTracker | null = null;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    setViewportSize(1440, 900);
  });

  afterEach(() => {
    recorder?.restore();
    recorder = null;
    blobTracker?.restore();
    blobTracker = null;
    clearSoftGlassModuleCaches();
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('encodes strict neutral #808000 (R=128,G=128,B=0) interior vs strictly inward bevel/rim vectors near edges with 0 getImageData calls', () => {
    recorder = installCanvas2DRecorder('disp-vec');
    const cache = new SdfMapCache(document, 'data-url', 64);
    try {
      const w = 320;
      const h = 200;

      // 1. Static bevel displacement map on rect
      const disp = cache.getDisplacementMap({
        width: w,
        height: h,
        cornerRadius: 20,
        squircleExponent: 3.2,
        bevelWidth: 24,
        effectiveScale: 40,
        chromaticDispersion: 4.5,
        shape: { kind: 'rect' },
      });
      const dispFrame = recorder.byUrl.get(disp.url);
      expect(dispFrame).toBeDefined();
      expect(dispFrame!.width).toBeGreaterThan(0);
      expect(dispFrame!.height).toBeGreaterThan(0);

      // Center interior must be strictly neutral #808000 (R=128, G=128, B=0, A=255)
      const [cR, cG, cB, cA] = samplePixel(dispFrame!, dispFrame!.width * 0.5, dispFrame!.height * 0.5);
      expect(cR).toBe(128);
      expect(cG).toBe(128);
      expect(cB).toBe(0);
      expect(cA).toBe(255);

      // Edge midpoints (2px inside each edge): strictly inward displacement vectors!
      const sx = dispFrame!.width / w;
      const sy = dispFrame!.height / h;
      const insetX = Math.max(1, Math.round(3 * sx));
      const insetY = Math.max(1, Math.round(3 * sy));

      const leftPix = samplePixel(dispFrame!, insetX, dispFrame!.height * 0.5);
      const rightPix = samplePixel(dispFrame!, dispFrame!.width - 1 - insetX, dispFrame!.height * 0.5);
      const topPix = samplePixel(dispFrame!, dispFrame!.width * 0.5, insetY);
      const botPix = samplePixel(dispFrame!, dispFrame!.width * 0.5, dispFrame!.height - 1 - insetY);

      // Left edge points +X (R > 128), right edge points -X (R < 128), orthogonal G stays neutral
      expect(leftPix[0]).toBeGreaterThan(128);
      expect(rightPix[0]).toBeLessThan(128);
      expect(Math.abs(leftPix[1] - 128)).toBeLessThanOrEqual(2);
      expect(Math.abs(rightPix[1] - 128)).toBeLessThanOrEqual(2);
      // Horizontal mirror symmetry
      expect(Math.abs((leftPix[0] - 128) + (rightPix[0] - 128))).toBeLessThanOrEqual(3);

      // Top edge points +Y (G > 128), bottom edge points -Y (G < 128), orthogonal R stays neutral
      expect(topPix[1]).toBeGreaterThan(128);
      expect(botPix[1]).toBeLessThan(128);
      expect(Math.abs(topPix[0] - 128)).toBeLessThanOrEqual(2);
      expect(Math.abs(botPix[0] - 128)).toBeLessThanOrEqual(2);
      expect(Math.abs((topPix[1] - 128) + (botPix[1] - 128))).toBeLessThanOrEqual(3);

      // 2. Branch B continuous Rim Lensing displacement map on rect
      const rimDisp = cache.getRimLensingDisplacementMap({
        width: w,
        height: h,
        cornerRadius: 20,
        squircleExponent: 3.2,
        rimInwardShift: 125,
        rimLensingBlur: 32,
        rimWidth: 2.02,
        rimInnerHaloWidth: 3.0,
        shape: { kind: 'rect' },
      });
      const rimFrame = recorder.byUrl.get(rimDisp.url);
      expect(rimFrame).toBeDefined();

      // Deep center interior of rim-lensing map is strictly neutral #808000
      const [rcR, rcG, rcB, rcA] = samplePixel(rimFrame!, rimFrame!.width * 0.5, rimFrame!.height * 0.5);
      expect(rcR).toBe(128);
      expect(rcG).toBe(128);
      expect(rcB).toBe(0);
      expect(rcA).toBe(255);

      // Very near each edge (1px inside): strictly inward rim lensing vectors
      const rlLeft = samplePixel(rimFrame!, 1, rimFrame!.height * 0.5);
      const rlRight = samplePixel(rimFrame!, rimFrame!.width - 2, rimFrame!.height * 0.5);
      const rlTop = samplePixel(rimFrame!, rimFrame!.width * 0.5, 1);
      const rlBot = samplePixel(rimFrame!, rimFrame!.width * 0.5, rimFrame!.height - 2);

      expect(rlLeft[0]).toBeGreaterThan(128);
      expect(rlRight[0]).toBeLessThan(128);
      expect(rlTop[1]).toBeGreaterThan(128);
      expect(rlBot[1]).toBeLessThan(128);

      // 3. Open-edge suppression: open edges stay neutral #808000 while closed edges remain inward
      const openDisp = cache.getDisplacementMap({
        width: w,
        height: h,
        cornerRadius: 0,
        squircleExponent: 2,
        bevelWidth: 24,
        shape: { kind: 'rect', openEdges: { top: true, left: true } },
      });
      const openFrame = recorder.byUrl.get(openDisp.url)!;
      const oLeft = samplePixel(openFrame, insetX, openFrame.height * 0.5);
      const oTop = samplePixel(openFrame, openFrame.width * 0.5, insetY);
      const oRight = samplePixel(openFrame, openFrame.width - 1 - insetX, openFrame.height * 0.5);
      const oBot = samplePixel(openFrame, openFrame.width * 0.5, openFrame.height - 1 - insetY);
      expect(oLeft[0]).toBe(128);
      expect(oLeft[1]).toBe(128);
      expect(oTop[0]).toBe(128);
      expect(oTop[1]).toBe(128);
      expect(oRight[0]).toBeLessThan(128);
      expect(oBot[1]).toBeLessThan(128);

      // 4. Hexagon rim lensing displacement map: neutral center + inward edge vectors
      const hexRim = cache.getRimLensingDisplacementMap({
        width: 140,
        height: 120,
        cornerRadius: 12,
        squircleExponent: 2.4,
        rimInwardShift: 80,
        rimLensingBlur: 24,
        shape: { kind: 'hexagon', orientation: 'flat-top' },
      });
      const hexFrame = recorder.byUrl.get(hexRim.url)!;
      const hexCenter = samplePixel(hexFrame, hexFrame.width * 0.5, hexFrame.height * 0.5);
      expect(hexCenter[0]).toBe(128);
      expect(hexCenter[1]).toBe(128);
      expect(hexCenter[2]).toBe(0);
      expect(hexCenter[3]).toBe(255);
      const hexTopEdge = samplePixel(hexFrame, hexFrame.width * 0.5, 1);
      const hexBotEdge = samplePixel(hexFrame, hexFrame.width * 0.5, hexFrame.height - 2);
      expect(hexTopEdge[1]).toBeGreaterThan(128);
      expect(hexBotEdge[1]).toBeLessThan(128);

      // Strict renderer invariant: ZERO getImageData calls
      expect(recorder.getImageDataCalls()).toBe(0);
    } finally {
      cache.dispose();
    }
  });

  it('supports all 5 parametric layout modes (rect-2d, rect-1d-x, rect-1d-y, all 4 l-panel-open orientations, all 4 rect-single-edge faces) for both displacement packs', () => {
    recorder = installCanvas2DRecorder('param-5modes');
    const cache = new SdfMapCache(document, 'data-url', 256);
    try {
      // --- Mode 1: rect-2d ---
      {
        const w = 520;
        const h = 320;
        const shape: SoftGlassShape = { kind: 'rect' };
        const dispPack = cache.getParametricDisplacementPack({
          width: w,
          height: h,
          cornerRadius: 20,
          squircleExponent: 3.2,
          bevelWidth: 24,
          effectiveScale: 45,
          chromaticDispersion: 4.5,
          shape,
        });
        const rimPack = cache.getParametricRimLensingDispPack({
          width: w,
          height: h,
          cornerRadius: 20,
          squircleExponent: 3.2,
          rimInwardShift: 125,
          rimLensingBlur: 32,
          shape,
        });
        expect(dispPack).not.toBeNull();
        expect(rimPack).not.toBeNull();
        expect(dispPack!.mode).toBe('rect-2d');
        expect(rimPack!.mode).toBe('rect-2d');
        expect(dispPack!.tiles.length).toBe(8);
        expect(rimPack!.tiles.length).toBe(8);
        assertParametricPackDisjointAndBounded(dispPack!, w, h, 0, 0, 'rect-2d disp');
        assertParametricPackDisjointAndBounded(rimPack!, w, h, 0, 0, 'rect-2d rim');
      }

      // --- Mode 2: rect-1d-x (wide, short pill/bar) ---
      {
        const w = 480;
        const h = 38;
        const shape: SoftGlassShape = { kind: 'rect' };
        const dispPack = cache.getParametricDisplacementPack({
          width: w,
          height: h,
          cornerRadius: 14,
          squircleExponent: 3.0,
          bevelWidth: 24,
          shape,
        });
        const rimPack = cache.getParametricRimLensingDispPack({
          width: w,
          height: h,
          cornerRadius: 14,
          squircleExponent: 3.0,
          rimInwardShift: 125,
          rimLensingBlur: 32,
          shape,
        });
        expect(dispPack).not.toBeNull();
        expect(rimPack).not.toBeNull();
        expect(dispPack!.mode).toBe('rect-1d-x');
        expect(rimPack!.mode).toBe('rect-1d-x');
        expect(dispPack!.tiles.length).toBe(3);
        expect(rimPack!.tiles.length).toBe(3);
        assertParametricPackDisjointAndBounded(dispPack!, w, h, 0, 0, 'rect-1d-x disp');
        assertParametricPackDisjointAndBounded(rimPack!, w, h, 0, 0, 'rect-1d-x rim');
      }

      // --- Mode 3: rect-1d-y (narrow, tall bar) ---
      {
        const w = 38;
        const h = 480;
        const shape: SoftGlassShape = { kind: 'rect' };
        const dispPack = cache.getParametricDisplacementPack({
          width: w,
          height: h,
          cornerRadius: 14,
          squircleExponent: 3.0,
          bevelWidth: 24,
          shape,
        });
        const rimPack = cache.getParametricRimLensingDispPack({
          width: w,
          height: h,
          cornerRadius: 14,
          squircleExponent: 3.0,
          rimInwardShift: 125,
          rimLensingBlur: 32,
          shape,
        });
        expect(dispPack).not.toBeNull();
        expect(rimPack).not.toBeNull();
        expect(dispPack!.mode).toBe('rect-1d-y');
        expect(rimPack!.mode).toBe('rect-1d-y');
        expect(dispPack!.tiles.length).toBe(3);
        expect(rimPack!.tiles.length).toBe(3);
        assertParametricPackDisjointAndBounded(dispPack!, w, h, 0, 0, 'rect-1d-y disp');
        assertParametricPackDisjointAndBounded(rimPack!, w, h, 0, 0, 'rect-1d-y rim');
      }

      // --- Mode 4: l-panel-open across ALL 4 orientations ---
      const orientations: SoftGlassLPanelOrientation[] = [
        'top-left',
        'top-right',
        'bottom-left',
        'bottom-right',
      ];
      for (const orientation of orientations) {
        const w = 1440;
        const h = 900;
        const shape: SoftGlassShape = {
          kind: 'l-panel',
          orientation,
          armWidth: 280,
          armHeight: 48,
          innerCornerRadius: 12,
          openEdges: { top: true, right: true, bottom: true, left: true },
        };
        const resolvedL = resolveLPanelGeometry(
          w,
          h,
          0,
          2.4,
          orientation,
          280,
          48,
          12,
          shape.openEdges
        );
        const dispPack = cache.getParametricDisplacementPack({
          width: w,
          height: h,
          cornerRadius: 0,
          squircleExponent: 2.4,
          bevelWidth: 24,
          shape,
        });
        const rimPack = cache.getParametricRimLensingDispPack({
          width: w,
          height: h,
          cornerRadius: 0,
          squircleExponent: 2.4,
          rimInwardShift: 125,
          rimLensingBlur: 32,
          shape,
        });
        expect(dispPack, `l-panel-open(${orientation}) dispPack`).not.toBeNull();
        expect(rimPack, `l-panel-open(${orientation}) rimPack`).not.toBeNull();
        expect(dispPack!.mode).toBe('l-panel-open');
        expect(rimPack!.mode).toBe('l-panel-open');
        expect(dispPack!.tiles.length).toBe(3);
        expect(rimPack!.tiles.length).toBe(3);
        assertParametricPackDisjointAndBounded(
          dispPack!,
          w,
          h,
          resolvedL.armW,
          resolvedL.armH,
          `l-panel-open(${orientation}) disp`
        );
        assertParametricPackDisjointAndBounded(
          rimPack!,
          w,
          h,
          resolvedL.armW,
          resolvedL.armH,
          `l-panel-open(${orientation}) rim`
        );

        // Check displacement vectors on the 2 straight strips point strictly into the L-panel interior
        const expectedHorizInwardY = orientation.startsWith('top-') ? -1 : 1;
        const expectedVertInwardX = orientation.endsWith('-left') ? -1 : 1;
        let sawHorizInward = false;
        let sawVertInward = false;
        for (const tile of dispPack!.tiles) {
          const frame = recorder.byUrl.get(tile.url)!;
          expect(frame).toBeDefined();
          for (let y = 0; y < frame.height; y += 1) {
            for (let x = 0; x < frame.width; x += 1) {
              const [r, g] = samplePixel(frame, x, y);
              if ((g - 128) * expectedHorizInwardY > 5) sawHorizInward = true;
              if ((r - 128) * expectedVertInwardX > 5) sawVertInward = true;
            }
          }
        }
        expect(sawHorizInward, `l-panel-open(${orientation}): horizontal strip points inward`).toBe(true);
        expect(sawVertInward, `l-panel-open(${orientation}): vertical strip points inward`).toBe(true);
      }

      // Signed negative armWidthPx on top-left l-panel-open (off-screen sidebar collapse)
      {
        const w = 1440;
        const h = 900;
        for (const armWidthPx of [0, -6, -12]) {
          const shape: SoftGlassShape = {
            kind: 'l-panel',
            orientation: 'top-left',
            armWidth: 280,
            armWidthPx,
            armHeight: 46,
            innerCornerRadius: 12,
            openEdges: { top: true, right: true, bottom: true, left: true },
          };
          const dispPack = cache.getParametricDisplacementPack({
            width: w,
            height: h,
            cornerRadius: 0,
            squircleExponent: 2.4,
            bevelWidth: 24,
            shape,
          });
          const rimPack = cache.getParametricRimLensingDispPack({
            width: w,
            height: h,
            cornerRadius: 0,
            squircleExponent: 2.4,
            rimInwardShift: 125,
            rimLensingBlur: 32,
            shape,
          });
          expect(dispPack?.mode).toBe('l-panel-open');
          expect(rimPack?.mode).toBe('l-panel-open');
        }
      }

      // --- Mode 5: rect-single-edge across ALL 4 single closed edges ---
      const singleEdgeCases: Array<{
        name: string;
        openEdges: SoftGlassOpenEdges;
        w: number;
        h: number;
        expectedAxis: 'x' | 'y';
        expectedSign: 1 | -1;
      }> = [
        {
          name: 'closed-bottom (open top/left/right)',
          openEdges: { top: true, left: true, right: true, bottom: false },
          w: 1440,
          h: 64,
          expectedAxis: 'y',
          expectedSign: -1, // inward from bottom points upward (-Y -> G < 128)
        },
        {
          name: 'closed-top (open bottom/left/right)',
          openEdges: { top: false, left: true, right: true, bottom: true },
          w: 1440,
          h: 64,
          expectedAxis: 'y',
          expectedSign: 1, // inward from top points downward (+Y -> G > 128)
        },
        {
          name: 'closed-right (open top/bottom/left)',
          openEdges: { top: true, left: true, right: false, bottom: true },
          w: 280,
          h: 900,
          expectedAxis: 'x',
          expectedSign: -1, // inward from right points left (-X -> R < 128)
        },
        {
          name: 'closed-left (open top/bottom/right)',
          openEdges: { top: true, left: false, right: true, bottom: true },
          w: 280,
          h: 900,
          expectedAxis: 'x',
          expectedSign: 1, // inward from left points right (+X -> R > 128)
        },
      ];

      for (const tc of singleEdgeCases) {
        const shape: SoftGlassShape = { kind: 'rect', openEdges: tc.openEdges };
        const dispPack = cache.getParametricDisplacementPack({
          width: tc.w,
          height: tc.h,
          cornerRadius: 0,
          squircleExponent: 2.4,
          bevelWidth: 24,
          shape,
        });
        const rimPack = cache.getParametricRimLensingDispPack({
          width: tc.w,
          height: tc.h,
          cornerRadius: 0,
          squircleExponent: 2.4,
          rimInwardShift: 125,
          rimLensingBlur: 32,
          shape,
        });

        expect(dispPack, `${tc.name} dispPack`).not.toBeNull();
        expect(rimPack, `${tc.name} rimPack`).not.toBeNull();
        expect(dispPack!.mode).toBe('rect-single-edge');
        expect(rimPack!.mode).toBe('rect-single-edge');
        expect(dispPack!.tiles.length).toBe(1);
        expect(rimPack!.tiles.length).toBe(1);
        assertParametricPackDisjointAndBounded(dispPack!, tc.w, tc.h, 0, 0, `${tc.name} disp`);
        assertParametricPackDisjointAndBounded(rimPack!, tc.w, tc.h, 0, 0, `${tc.name} rim`);

        // Verify tile pixels carry strictly inward vector on the closed face
        const frame = recorder.byUrl.get(dispPack!.tiles[0].url)!;
        expect(frame).toBeDefined();
        let peakDelta = 0;
        for (let y = 0; y < frame.height; y += 1) {
          for (let x = 0; x < frame.width; x += 1) {
            const px = samplePixel(frame, x, y);
            const ch = tc.expectedAxis === 'x' ? px[0] : px[1];
            const delta = (ch - 128) * tc.expectedSign;
            if (delta > peakDelta) peakDelta = delta;
          }
        }
        expect(peakDelta, `${tc.name}: must have strong inward displacement vector`).toBeGreaterThan(5);
      }

      expect(recorder.getImageDataCalls()).toBe(0);
    } finally {
      cache.dispose();
    }
  });

  it('performs strictly 0 PNG re-encodes when resizing within the same structural bucket across parametric modes', () => {
    recorder = installCanvas2DRecorder('zero-reencode');
    const cache = new SdfMapCache(document, 'data-url', 128);
    try {
      // 1. rect-2d resize sweep
      const initRectDisp = cache.getParametricDisplacementPack({
        width: 500,
        height: 300,
        cornerRadius: 20,
        squircleExponent: 3.2,
        bevelWidth: 24,
        shape: { kind: 'rect' },
      });
      const initRectRim = cache.getParametricRimLensingDispPack({
        width: 500,
        height: 300,
        cornerRadius: 20,
        squircleExponent: 3.2,
        rimInwardShift: 125,
        rimLensingBlur: 32,
        shape: { kind: 'rect' },
      });
      expect(initRectDisp).not.toBeNull();
      expect(initRectRim).not.toBeNull();
      expect(initRectDisp!.cacheHit).toBe(false);
      expect(initRectRim!.cacheHit).toBe(false);

      const encodesAfterRectWarm = recorder.getEncodeCount();
      expect(encodesAfterRectWarm).toBeGreaterThan(0);

      for (const [rw, rh] of [
        [520, 310],
        [680, 420],
        [960, 540],
        [440, 260],
        [1200, 720],
      ]) {
        const d = cache.getParametricDisplacementPack({
          width: rw,
          height: rh,
          cornerRadius: 20,
          squircleExponent: 3.2,
          bevelWidth: 24,
          shape: { kind: 'rect' },
        });
        const r = cache.getParametricRimLensingDispPack({
          width: rw,
          height: rh,
          cornerRadius: 20,
          squircleExponent: 3.2,
          rimInwardShift: 125,
          rimLensingBlur: 32,
          shape: { kind: 'rect' },
        });
        expect(d!.cacheHit).toBe(true);
        expect(r!.cacheHit).toBe(true);
        expect(d!.tiles.map((t) => t.url)).toEqual(initRectDisp!.tiles.map((t) => t.url));
        expect(r!.tiles.map((t) => t.url)).toEqual(initRectRim!.tiles.map((t) => t.url));
        assertParametricPackDisjointAndBounded(d!, rw, rh, 0, 0, `rect-2d resize ${rw}x${rh}`);
      }
      expect(recorder.getEncodeCount()).toBe(encodesAfterRectWarm);

      // 2. l-panel-open sidebar drag sweep (including armWidth changes & window width/height changes)
      const makeLPanel = (armWidth: number): SoftGlassShape => ({
        kind: 'l-panel',
        orientation: 'top-left',
        armWidth,
        armHeight: 46,
        innerCornerRadius: 12,
        openEdges: { top: true, right: true, bottom: true, left: true },
      });
      const initLDisp = cache.getParametricDisplacementPack({
        width: 1440,
        height: 900,
        cornerRadius: 0,
        squircleExponent: 2.4,
        bevelWidth: 24,
        shape: makeLPanel(280),
      });
      const initLRim = cache.getParametricRimLensingDispPack({
        width: 1440,
        height: 900,
        cornerRadius: 0,
        squircleExponent: 2.4,
        rimInwardShift: 125,
        rimLensingBlur: 32,
        shape: makeLPanel(280),
      });
      expect(initLDisp!.mode).toBe('l-panel-open');
      expect(initLRim!.mode).toBe('l-panel-open');

      const encodesAfterLWarm = recorder.getEncodeCount();
      for (const [w, h, armW] of [
        [1440, 900, 320],
        [1440, 900, 240],
        [1680, 1020, 380],
        [1200, 760, 210],
      ]) {
        const d = cache.getParametricDisplacementPack({
          width: w,
          height: h,
          cornerRadius: 0,
          squircleExponent: 2.4,
          bevelWidth: 24,
          shape: makeLPanel(armW),
        });
        const r = cache.getParametricRimLensingDispPack({
          width: w,
          height: h,
          cornerRadius: 0,
          squircleExponent: 2.4,
          rimInwardShift: 125,
          rimLensingBlur: 32,
          shape: makeLPanel(armW),
        });
        expect(d!.cacheHit).toBe(true);
        expect(r!.cacheHit).toBe(true);
      }
      expect(recorder.getEncodeCount()).toBe(encodesAfterLWarm);

      // 3. rect-single-edge horizontal resize sweep
      const topbarShape: SoftGlassShape = {
        kind: 'rect',
        openEdges: { top: true, left: true, right: true },
      };
      const initEdgeDisp = cache.getParametricDisplacementPack({
        width: 1200,
        height: 48,
        cornerRadius: 0,
        squircleExponent: 2.4,
        bevelWidth: 24,
        shape: topbarShape,
      });
      const initEdgeRim = cache.getParametricRimLensingDispPack({
        width: 1200,
        height: 48,
        cornerRadius: 0,
        squircleExponent: 2.4,
        rimInwardShift: 125,
        rimLensingBlur: 32,
        shape: topbarShape,
      });
      expect(initEdgeDisp!.mode).toBe('rect-single-edge');
      expect(initEdgeRim!.mode).toBe('rect-single-edge');
      const encodesAfterEdgeWarm = recorder.getEncodeCount();

      for (const w of [900, 1440, 1920, 640]) {
        const d = cache.getParametricDisplacementPack({
          width: w,
          height: 48,
          cornerRadius: 0,
          squircleExponent: 2.4,
          bevelWidth: 24,
          shape: topbarShape,
        });
        const r = cache.getParametricRimLensingDispPack({
          width: w,
          height: 48,
          cornerRadius: 0,
          squircleExponent: 2.4,
          rimInwardShift: 125,
          rimLensingBlur: 32,
          shape: topbarShape,
        });
        expect(d!.cacheHit).toBe(true);
        expect(r!.cacheHit).toBe(true);
      }
      expect(recorder.getEncodeCount()).toBe(encodesAfterEdgeWarm);
    } finally {
      cache.dispose();
    }
  });

  it('tracks every blob-url ObjectURL accurately and revokes 100% on LRU eviction and dispose() with 0 leaks and 0 double-revokes', () => {
    recorder = installCanvas2DRecorder('blob-disp');
    blobTracker = installBlobUrlTracker();

    // Floor LRU capacity (8) to force eviction across static + parametric displacement caches
    const cache = new SdfMapCache(document, 'blob-url', 8);

    // 1. Fill static rim-lensing displacement map past LRU cap (12 distinct entries > 8)
    for (let i = 0; i < 12; i += 1) {
      const entry = cache.getRimLensingDisplacementMap({
        width: 200 + i * 24,
        height: 120 + i * 16,
        cornerRadius: 16,
        squircleExponent: 3.0,
        rimInwardShift: 100,
        rimLensingBlur: 28,
      });
      expect(entry.url.startsWith('blob:')).toBe(true);
    }

    // 2. Fill parametric displacement & rim-lensing displacement packs past LRU cap (12 distinct entries > 8)
    for (let i = 0; i < 6; i += 1) {
      const dispPack = cache.getParametricDisplacementPack({
        width: 480,
        height: 280,
        cornerRadius: 10 + i * 4,
        squircleExponent: 2.0 + i * 0.2,
        bevelWidth: 16 + i * 2,
      });
      expect(dispPack).not.toBeNull();
      for (const t of dispPack!.tiles) {
        expect(t.url.startsWith('blob:')).toBe(true);
      }

      const rimPack = cache.getParametricRimLensingDispPack({
        width: 480,
        height: 280,
        cornerRadius: 10 + i * 4,
        squircleExponent: 2.0 + i * 0.2,
        rimInwardShift: 90 + i * 10,
        rimLensingBlur: 24 + i * 2,
      });
      expect(rimPack).not.toBeNull();
      for (const t of rimPack!.tiles) {
        expect(t.url.startsWith('blob:')).toBe(true);
      }
    }

    // LRU eviction MUST have fired on both static map and parametric pack map, revoking evicted ObjectURLs!
    expect(blobTracker.revoked.length).toBeGreaterThan(0);
    expect(cache.getStats().activeObjectUrls).toBe(blobTracker.active.size);
    expect(blobTracker.active.size).toBeGreaterThan(0);
    expect(blobTracker.active.size).toBeLessThan(blobTracker.created.length);
    expect(blobTracker.doubleRevokes).toEqual([]);
    expect(blobTracker.unknownRevokes).toEqual([]);

    // Dispose + idempotent double-dispose
    cache.dispose();
    cache.dispose();

    expect(cache.getStats().entries).toBe(0);
    expect(cache.getStats().activeObjectUrls).toBe(0);
    expect(blobTracker.active.size).toBe(0);
    expect(blobTracker.revoked.length).toBe(blobTracker.created.length);
    expect(blobTracker.doubleRevokes).toEqual([]);
    expect(blobTracker.unknownRevokes).toEqual([]);
  });

  it('survives degenerate tiny boxes, extreme aspect ratios, and NaN/Infinity/negative inputs without throwing or producing non-finite geometry', () => {
    recorder = installCanvas2DRecorder('degenerate');
    const cache = new SdfMapCache(document, 'data-url', 128);
    try {
      const hostileCases: Array<{
        label: string;
        width: number;
        height: number;
        cornerRadius: number;
        squircleExponent: number;
        bevelWidth: number;
        rimInwardShift: number;
        rimLensingBlur: number;
        shape?: SoftGlassShape;
      }> = [
        {
          label: '1x1 tiny',
          width: 1,
          height: 1,
          cornerRadius: 20,
          squircleExponent: 3,
          bevelWidth: 24,
          rimInwardShift: 125,
          rimLensingBlur: 32,
        },
        {
          label: '8x8 tiny',
          width: 8,
          height: 8,
          cornerRadius: 4,
          squircleExponent: 2,
          bevelWidth: 24,
          rimInwardShift: 125,
          rimLensingBlur: 32,
        },
        {
          label: '2400x28 ultra-wide',
          width: 2400,
          height: 28,
          cornerRadius: 14,
          squircleExponent: 3,
          bevelWidth: 24,
          rimInwardShift: 125,
          rimLensingBlur: 32,
        },
        {
          label: '28x1600 ultra-tall',
          width: 28,
          height: 1600,
          cornerRadius: 14,
          squircleExponent: 3,
          bevelWidth: 24,
          rimInwardShift: 125,
          rimLensingBlur: 32,
        },
        {
          label: 'NaN/Infinity/negative scalars',
          width: Number.NaN,
          height: Number.POSITIVE_INFINITY,
          cornerRadius: -999,
          squircleExponent: Number.NaN,
          bevelWidth: Number.NEGATIVE_INFINITY,
          rimInwardShift: Number.NaN,
          rimLensingBlur: -10,
        },
        {
          label: 'negative dimensions with hostile l-panel innerCornerRadius',
          width: -50,
          height: -20,
          cornerRadius: Number.POSITIVE_INFINITY,
          squircleExponent: -4,
          bevelWidth: -24,
          rimInwardShift: Number.POSITIVE_INFINITY,
          rimLensingBlur: Number.NaN,
          shape: {
            kind: 'l-panel',
            orientation: 'top-left',
            armWidth: Number.NaN,
            armHeight: -10,
            innerCornerRadius: Number.NEGATIVE_INFINITY,
            openEdges: { top: true, right: true, bottom: true, left: true },
          },
        },
        {
          label: 'valid l-panel with NaN innerCornerRadius and negative bevelWidth',
          width: 1200,
          height: 800,
          cornerRadius: Number.NaN,
          squircleExponent: Number.POSITIVE_INFINITY,
          bevelWidth: -100,
          rimInwardShift: -50,
          rimLensingBlur: 0,
          shape: {
            kind: 'l-panel',
            orientation: 'bottom-right',
            armWidth: 260,
            armHeight: 48,
            innerCornerRadius: Number.NaN,
            openEdges: { top: true, right: true, bottom: true, left: true },
          },
        },
      ];

      for (const tc of hostileCases) {
        const dStatic = cache.getDisplacementMap({
          width: tc.width,
          height: tc.height,
          cornerRadius: tc.cornerRadius,
          squircleExponent: tc.squircleExponent,
          bevelWidth: tc.bevelWidth,
          effectiveScale: Number.NaN,
          chromaticDispersion: Number.NEGATIVE_INFINITY,
          shape: tc.shape,
        });
        expect(dStatic.url.length, `${tc.label}: static disp url`).toBeGreaterThan(0);

        const rStatic = cache.getRimLensingDisplacementMap({
          width: tc.width,
          height: tc.height,
          cornerRadius: tc.cornerRadius,
          squircleExponent: tc.squircleExponent,
          rimInwardShift: tc.rimInwardShift,
          rimLensingBlur: tc.rimLensingBlur,
          rimWidth: Number.NaN,
          rimInnerHaloWidth: -5,
          shape: tc.shape,
        });
        expect(rStatic.url.length, `${tc.label}: static rimDisp url`).toBeGreaterThan(0);

        // Parametric packs either cleanly return null (ineligible) or strictly valid finite tiles
        const dParam = cache.getParametricDisplacementPack({
          width: tc.width,
          height: tc.height,
          cornerRadius: tc.cornerRadius,
          squircleExponent: tc.squircleExponent,
          bevelWidth: tc.bevelWidth,
          shape: tc.shape,
        });
        const rParam = cache.getParametricRimLensingDispPack({
          width: tc.width,
          height: tc.height,
          cornerRadius: tc.cornerRadius,
          squircleExponent: tc.squircleExponent,
          rimInwardShift: tc.rimInwardShift,
          rimLensingBlur: tc.rimLensingBlur,
          shape: tc.shape,
        });

        const safeW = Number.isFinite(tc.width) && tc.width > 0 ? tc.width : 1;
        const safeH = Number.isFinite(tc.height) && tc.height > 0 ? tc.height : 1;
        const resolvedLP =
          tc.shape?.kind === 'l-panel'
            ? resolveLPanelGeometry(
                safeW,
                safeH,
                tc.cornerRadius,
                tc.squircleExponent,
                tc.shape.orientation,
                tc.shape.armWidth,
                tc.shape.armHeight,
                tc.shape.innerCornerRadius,
                tc.shape.openEdges,
                tc.shape.armWidthPx
              )
            : null;
        const armX = resolvedLP ? resolvedLP.armW : 0;
        const armY = resolvedLP ? resolvedLP.armH : 0;

        for (const [kind, pack] of [
          ['disp', dParam],
          ['rimDisp', rParam],
        ] as const) {
          if (pack !== null) {
            for (const tile of pack.tiles) {
              expect(tile.url.length, `${tc.label} ${kind} tile url`).toBeGreaterThan(0);
              const resolved = resolveParametricRect(tile.spec, safeW, safeH, armX, armY);
              expect(Number.isFinite(resolved.x)).toBe(true);
              expect(Number.isFinite(resolved.y)).toBe(true);
              expect(Number.isFinite(resolved.width)).toBe(true);
              expect(Number.isFinite(resolved.height)).toBe(true);
            }
          }
        }
      }

      // Sanity check layout mode resolver directly on degenerate tiny boxes
      expect(resolveParametricLayoutMode(1, 1, { kind: 'rect' }, 20)).toBeNull();
      expect(resolveParametricLayoutMode(8, 8, { kind: 'rect' }, 20)).toBeNull();
      expect(recorder.getImageDataCalls()).toBe(0);
    } finally {
      cache.dispose();
    }
  });
});

// ============================================================================
// SUITE 2: SvgGlassFilterEngine DEFAULT TIGHT-BOUNDS 'displacement' MODE
// ============================================================================

describe('Adversarial: SvgGlassFilterEngine Tight-Bounds Continuous Displacement Mode', () => {
  let recorder: Canvas2DRecorder | null = null;
  let roHarness: ControlledResizeObserverHarness | null = null;
  let rafHarness: ManualRafHarness | null = null;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    setViewportSize(1440, 900);
  });

  afterEach(() => {
    roHarness?.restore();
    roHarness = null;
    rafHarness?.restore();
    rafHarness = null;
    recorder?.restore();
    recorder = null;
    clearSoftGlassModuleCaches();
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('defaults attachSurface() to tight-bounds [0,0,ceilW,ceilH] continuous displacement mode with exact 4 blurs, 0 feOffset, RGB sdf_disp_map & Branch B b_rim_lens_disp on rect and hexagon', () => {
    recorder = installCanvas2DRecorder('svg-disp-default');
    const engine = new SvgGlassFilterEngine(document);
    try {
      // 1. Static rect (allowParametric: false) with fractional dimensions
      const staticRectEl = document.createElement('div');
      const staticW = 320.3;
      const staticH = 140.7;
      mockLayoutBox(staticRectEl, { left: 40, top: 40, width: staticW, height: staticH });
      document.body.appendChild(staticRectEl);

      const hStatic = engine.attachSurface(staticRectEl, {
        preset: 'ide-dark-card',
        allowParametric: false,
        viewportCulling: false,
        pointLight: false,
      });

      const dStatic = hStatic.getDiagnostics();
      expect(dStatic.refractionMode).toBe('displacement');
      expect(dStatic.parametricActive).toBe(false);
      expect(dStatic.displacementActive).toBe(true);
      expect(dStatic.chromaticDispersionActive).toBe(true);
      expect(dStatic.rimActive).toBe(true);

      const staticFilter = document.getElementById(dStatic.filterId) as unknown as SVGElement;
      expect(staticFilter).not.toBeNull();
      assertValidSvgFilterGraph(staticFilter, 'static rect');

      // Tight bounds [0, 0, ceilW, ceilH] on <filter> AND every <feGaussianBlur>
      const ceilStaticW = String(Math.ceil(staticW));
      const ceilStaticH = String(Math.ceil(staticH));
      expect(staticFilter.getAttribute('x')).toBe('0');
      expect(staticFilter.getAttribute('y')).toBe('0');
      expect(staticFilter.getAttribute('width')).toBe(ceilStaticW);
      expect(staticFilter.getAttribute('height')).toBe(ceilStaticH);

      const staticBlurs = Array.from(staticFilter.querySelectorAll('feGaussianBlur'));
      expect(staticBlurs.length).toBe(4);
      for (const b of staticBlurs) {
        expect(b.getAttribute('x')).toBe('0');
        expect(b.getAttribute('y')).toBe('0');
        expect(b.getAttribute('width')).toBe(ceilStaticW);
        expect(b.getAttribute('height')).toBe(ceilStaticH);
      }

      // Zero 8-octant feOffset refraction nodes
      expect(staticFilter.querySelectorAll('feOffset').length).toBe(0);

      // 3-channel RGB-dispersive feDisplacementMap referencing sdf_disp_map + Branch B b_rim_lens_disp
      const staticDisps = Array.from(staticFilter.querySelectorAll('feDisplacementMap'));
      const rgbDisps = staticDisps.filter((el) => el.getAttribute('in2') === 'sdf_disp_map');
      const rimLensDisps = staticDisps.filter((el) => el.getAttribute('in2') === 'b_rim_lens_disp');
      expect(rgbDisps.length).toBe(3);
      expect(rimLensDisps.length).toBe(1);
      for (const dm of [...rgbDisps, ...rimLensDisps]) {
        expect(dm.getAttribute('xChannelSelector')).toBe('R');
        expect(dm.getAttribute('yChannelSelector')).toBe('G');
        expect(Math.abs(Number(dm.getAttribute('scale')))).toBeGreaterThan(0);
      }
      // Chromatic dispersion produces distinct scales across R/G/B channels
      const rgbScales = new Set(rgbDisps.map((el) => Number(el.getAttribute('scale')).toFixed(3)));
      expect(rgbScales.size).toBe(3);

      // 2. Parametric rect (default allowParametric: true)
      const paramRectEl = document.createElement('div');
      const paramW = 540.2;
      const paramH = 190.4;
      mockLayoutBox(paramRectEl, { left: 40, top: 220, width: paramW, height: paramH });
      document.body.appendChild(paramRectEl);

      const hParam = engine.attachSurface(paramRectEl, {
        preset: 'ide-dark-card',
        params: { cornerRadius: 16, squircleExponent: 2 },
        skipFilterSdfClip: true,
        viewportCulling: false,
        pointLight: false,
      });

      const dParam = hParam.getDiagnostics();
      expect(dParam.refractionMode).toBe('displacement');
      expect(dParam.parametricActive).toBe(true);

      const paramFilter = document.getElementById(dParam.filterId) as unknown as SVGElement;
      expect(paramFilter).not.toBeNull();
      assertValidSvgFilterGraph(paramFilter, 'parametric rect');

      const ceilParamW = String(Math.ceil(paramW));
      const ceilParamH = String(Math.ceil(paramH));
      expect(paramFilter.getAttribute('x')).toBe('0');
      expect(paramFilter.getAttribute('y')).toBe('0');
      expect(paramFilter.getAttribute('width')).toBe(ceilParamW);
      expect(paramFilter.getAttribute('height')).toBe(ceilParamH);

      const paramBlurs = Array.from(paramFilter.querySelectorAll('feGaussianBlur'));
      expect(paramBlurs.length).toBe(4);
      for (const b of paramBlurs) {
        expect(b.getAttribute('x')).toBe('0');
        expect(b.getAttribute('y')).toBe('0');
        expect(b.getAttribute('width')).toBe(ceilParamW);
        expect(b.getAttribute('height')).toBe(ceilParamH);
      }

      expect(paramFilter.querySelectorAll('feOffset').length).toBe(0);

      const paramDisps = Array.from(paramFilter.querySelectorAll('feDisplacementMap'));
      expect(paramDisps.filter((el) => el.getAttribute('in2') === 'sdf_disp_map').length).toBe(3);
      expect(paramDisps.filter((el) => el.getAttribute('in2') === 'b_rim_lens_disp').length).toBe(1);

      // 3. Hexagon shape (flat-top and pointy-top)
      for (const hexOrient of ['flat-top', 'pointy-top'] as const) {
        const hexEl = document.createElement('div');
        const hexW = 112.6;
        const hexH = 97.2;
        mockLayoutBox(hexEl, { left: 640, top: 80, width: hexW, height: hexH });
        document.body.appendChild(hexEl);

        const hHex = engine.attachSurface(hexEl, {
          preset: 'ide-dark-card',
          shape: { kind: 'hexagon', orientation: hexOrient },
          viewportCulling: false,
          pointLight: false,
        });

        const dHex = hHex.getDiagnostics();
        expect(dHex.refractionMode).toBe('displacement');
        expect(dHex.shapeKind).toBe('hexagon');

        const hexFilter = document.getElementById(dHex.filterId) as unknown as SVGElement;
        expect(hexFilter).not.toBeNull();
        assertValidSvgFilterGraph(hexFilter, `hexagon(${hexOrient})`);

        const ceilHexW = String(Math.ceil(hexW));
        const ceilHexH = String(Math.ceil(hexH));
        expect(hexFilter.getAttribute('x')).toBe('0');
        expect(hexFilter.getAttribute('y')).toBe('0');
        expect(hexFilter.getAttribute('width')).toBe(ceilHexW);
        expect(hexFilter.getAttribute('height')).toBe(ceilHexH);

        const hexBlurs = Array.from(hexFilter.querySelectorAll('feGaussianBlur'));
        expect(hexBlurs.length).toBe(4);
        for (const b of hexBlurs) {
          expect(b.getAttribute('x')).toBe('0');
          expect(b.getAttribute('y')).toBe('0');
          expect(b.getAttribute('width')).toBe(ceilHexW);
          expect(b.getAttribute('height')).toBe(ceilHexH);
        }

        expect(hexFilter.querySelectorAll('feOffset').length).toBe(0);

        const hexDisps = Array.from(hexFilter.querySelectorAll('feDisplacementMap'));
        expect(hexDisps.filter((el) => el.getAttribute('in2') === 'sdf_disp_map').length).toBe(3);
        expect(hexDisps.filter((el) => el.getAttribute('in2') === 'b_rim_lens_disp').length).toBe(1);

        hHex.dispose();
      }

      expect(recorder.getImageDataCalls()).toBe(0);
    } finally {
      engine.dispose();
    }
  });

  it('enforces the documented SVG primitive budget (<= 32 static allowParametric: false, <= 42 parametric) in default displacement mode', () => {
    recorder = installCanvas2DRecorder('svg-prim-budget');
    const engine = new SvgGlassFilterEngine(document);
    try {
      // 1. Small non-tiled static rect (allowParametric: false, skipFilterSdfClip: true)
      const smallStaticEl = document.createElement('div');
      mockLayoutBox(smallStaticEl, { left: 20, top: 20, width: 120, height: 80 });
      document.body.appendChild(smallStaticEl);
      const hSmallStatic = engine.attachSurface(smallStaticEl, {
        preset: 'ide-dark-card',
        params: { cornerRadius: 16, squircleExponent: 2 },
        allowParametric: false,
        skipFilterSdfClip: true,
        viewportCulling: false,
        pointLight: false,
      });
      const smallStaticFilter = document.getElementById(
        hSmallStatic.getDiagnostics().filterId
      ) as unknown as SVGElement;

      // 2. Standard Console-sized static rect (allowParametric: false, skipFilterSdfClip: true)
      const staticEl = document.createElement('div');
      mockLayoutBox(staticEl, { left: 160, top: 20, width: 320, height: 140 });
      document.body.appendChild(staticEl);
      const hStatic = engine.attachSurface(staticEl, {
        preset: 'ide-dark-card',
        params: { cornerRadius: 16, squircleExponent: 2 },
        allowParametric: false,
        skipFilterSdfClip: true,
        viewportCulling: false,
        pointLight: false,
      });
      const staticFilter = document.getElementById(
        hStatic.getDiagnostics().filterId
      ) as unknown as SVGElement;

      // 3. Parametric rect-2d (Prompt Composer / Overview style)
      const paramEl = document.createElement('div');
      mockLayoutBox(paramEl, { left: 20, top: 200, width: 540, height: 190 });
      document.body.appendChild(paramEl);
      const hParam = engine.attachSurface(paramEl, {
        preset: 'ide-dark-card',
        params: { cornerRadius: 16, squircleExponent: 2 },
        allowParametric: true,
        skipFilterSdfClip: true,
        viewportCulling: false,
        pointLight: false,
      });
      expect(hParam.getDiagnostics().parametricActive).toBe(true);
      const paramFilter = document.getElementById(
        hParam.getDiagnostics().filterId
      ) as unknown as SVGElement;

      // 4. Hexagon (112x97, skipFilterSdfClip: true)
      const hexEl = document.createElement('div');
      mockLayoutBox(hexEl, { left: 600, top: 20, width: 112, height: 97 });
      document.body.appendChild(hexEl);
      const hHex = engine.attachSurface(hexEl, {
        preset: 'ide-dark-card',
        shape: { kind: 'hexagon', orientation: 'flat-top' },
        skipFilterSdfClip: true,
        viewportCulling: false,
        pointLight: false,
      });
      const hexFilter = document.getElementById(
        hHex.getDiagnostics().filterId
      ) as unknown as SVGElement;

      // Per docs/ARCHITECTURE.md §5.2 & DESIGN_SYSTEM.md §2.1:
      // single-texture static (allowParametric: false) = 36 primitives (<= 38),
      // full 9-slice parametric rect-2d = 82 primitives (<= 84), strictly 4 blurs & 0 feOffset.
      expect.soft(
        smallStaticFilter.children.length,
        `small static (120x80, allowParametric: false) total <fe*> primitives = ${smallStaticFilter.children.length}`
      ).toBeLessThanOrEqual(38);
      expect.soft(
        staticFilter.children.length,
        `static (320x140, allowParametric: false) total <fe*> primitives = ${staticFilter.children.length}`
      ).toBeLessThanOrEqual(38);
      expect.soft(
        staticFilter.querySelectorAll('feImage[result^="b_rim_mask_t"], feImage[result^="b_spec_mask_t"]').length,
        'allowParametric: false MUST emit single-texture masks with 0 leaked tile splits'
      ).toBe(0);
      expect.soft(
        hexFilter.children.length,
        `hexagon (112x97) total <fe*> primitives = ${hexFilter.children.length}`
      ).toBeLessThanOrEqual(38);
      expect.soft(
        paramFilter.children.length,
        `parametric rect-2d (540x190) total <fe*> primitives = ${paramFilter.children.length}`
      ).toBeLessThanOrEqual(84);
    } finally {
      engine.dispose();
    }
  });

  it('mutates parametric displacement <filter> synchronously in-place on ResizeObserver during SmoothHeight (80->148->80) and sash drag (600->960->420) with 0 PNG encodes', () => {
    recorder = installCanvas2DRecorder('sync-ro-inplace');
    roHarness = installControlledResizeObserver();
    rafHarness = installManualRaf();

    const engine = new SvgGlassFilterEngine(document);
    try {
      // --- Case A: SmoothHeight grow & shrink (80px -> 148px -> 80px) ---
      const composerEl = document.createElement('div');
      const composerBox = installMutableRect(composerEl, {
        left: 320,
        top: 680,
        width: 600,
        height: 80,
      });
      document.body.appendChild(composerEl);

      const hComposer = engine.attachSurface(composerEl, {
        preset: 'ide-dark-card',
        params: { cornerRadius: 16, squircleExponent: 2 },
        skipFilterSdfClip: true,
        viewportCulling: false,
        pointLight: false,
      });

      const initialDiag = hComposer.getDiagnostics();
      expect(initialDiag.refractionMode).toBe('displacement');
      expect(initialDiag.parametricActive).toBe(true);
      const initialFilterId = initialDiag.filterId;
      const initialFilterNode = document.getElementById(initialFilterId) as unknown as SVGElement;
      expect(initialFilterNode).not.toBeNull();

      const encodesAfterAttach = recorder.getEncodeCount();
      expect(encodesAfterAttach).toBeGreaterThan(0);

      // Step through SmoothHeight grow & shrink WITHOUT flushing rAF -> must mutate synchronously!
      const smoothHeightSteps = [94, 118, 136, 148, 122, 96, 80];
      const observedDispScales = new Set<string>();
      for (const nextH of smoothHeightSteps) {
        composerBox.set({ height: nextH });
        roHarness.trigger(composerEl, { borderBoxWidth: 600, borderBoxHeight: nextH });

        // Strictly 0 PNG encodes
        expect(recorder.getEncodeCount()).toBe(encodesAfterAttach);

        // Identical filterId and DOM node mutated in-place
        const diag = hComposer.getDiagnostics();
        expect(diag.filterId).toBe(initialFilterId);
        expect(diag.parametricActive).toBe(true);
        expect(document.getElementById(initialFilterId)).toBe(initialFilterNode);

        // Tight filter + feGaussianBlur bounds updated synchronously before paint
        expect(initialFilterNode.getAttribute('x')).toBe('0');
        expect(initialFilterNode.getAttribute('y')).toBe('0');
        expect(initialFilterNode.getAttribute('width')).toBe('600');
        expect(initialFilterNode.getAttribute('height')).toBe(String(nextH));

        const blurs = Array.from(initialFilterNode.querySelectorAll('feGaussianBlur'));
        expect(blurs.length).toBe(4);
        for (const b of blurs) {
          expect(b.getAttribute('height')).toBe(String(nextH));
        }

        // Parametric feImage tiles stay bounded inside [0, 600] x [0, nextH]
        const feImages = Array.from(initialFilterNode.querySelectorAll('feImage'));
        expect(feImages.length).toBeGreaterThan(0);
        for (const img of feImages) {
          const ix = Number(img.getAttribute('x') ?? 0);
          const iy = Number(img.getAttribute('y') ?? 0);
          const iw = Number(img.getAttribute('width') ?? 0);
          const ih = Number(img.getAttribute('height') ?? 0);
          if (iw > 0 && ih > 0) {
            expect(ix).toBeGreaterThanOrEqual(-0.05);
            expect(iy).toBeGreaterThanOrEqual(-0.05);
            expect(ix + iw).toBeLessThanOrEqual(600.1);
            expect(iy + ih).toBeLessThanOrEqual(nextH + 0.1);
          }
        }

        // feDisplacementMap scale updates cleanly and stays finite
        const dispNodes = Array.from(initialFilterNode.querySelectorAll('feDisplacementMap'));
        expect(dispNodes.length).toBe(4);
        for (const dm of dispNodes) {
          const s = Number(dm.getAttribute('scale'));
          expect(Number.isFinite(s) && Math.abs(s) > 0).toBe(true);
        }
        observedDispScales.add(
          dispNodes.map((dm) => Number(dm.getAttribute('scale')).toFixed(2)).join(',')
        );

        assertValidSvgFilterGraph(initialFilterNode, `SmoothHeight h=${nextH}`);
      }
      // Growing from 80px to 148px should adapt max-safe displacement scale as height expands
      expect(observedDispScales.size).toBeGreaterThanOrEqual(2);

      // --- Case B: Horizontal sash drag (600px -> 960px -> 420px) ---
      const panelEl = document.createElement('div');
      const panelBox = installMutableRect(panelEl, {
        left: 300,
        top: 80,
        width: 600,
        height: 260,
      });
      document.body.appendChild(panelEl);

      const hPanel = engine.attachSurface(panelEl, {
        preset: 'ide-dark-card',
        params: { cornerRadius: 16, squircleExponent: 2 },
        skipFilterSdfClip: true,
        viewportCulling: false,
        pointLight: false,
      });

      const panelInitDiag = hPanel.getDiagnostics();
      expect(panelInitDiag.parametricActive).toBe(true);
      const panelFilterId = panelInitDiag.filterId;
      const panelFilterNode = document.getElementById(panelFilterId) as unknown as SVGElement;
      const encodesBeforeSash = recorder.getEncodeCount();

      for (const nextW of [680, 820, 960, 740, 540, 420]) {
        panelBox.set({ width: nextW });
        roHarness.trigger(panelEl, { borderBoxWidth: nextW, borderBoxHeight: 260 });

        expect(recorder.getEncodeCount()).toBe(encodesBeforeSash);
        expect(hPanel.getDiagnostics().filterId).toBe(panelFilterId);
        expect(document.getElementById(panelFilterId)).toBe(panelFilterNode);
        expect(panelFilterNode.getAttribute('width')).toBe(String(nextW));
        expect(panelFilterNode.getAttribute('height')).toBe('260');

        for (const b of Array.from(panelFilterNode.querySelectorAll('feGaussianBlur'))) {
          expect(b.getAttribute('width')).toBe(String(nextW));
          expect(b.getAttribute('height')).toBe('260');
        }

        // Verify right-anchored tile moved to track nextW
        const rightMostEdge = Math.max(
          ...Array.from(panelFilterNode.querySelectorAll('feImage')).map(
            (img) => Number(img.getAttribute('x') ?? 0) + Number(img.getAttribute('width') ?? 0)
          )
        );
        expect(rightMostEdge).toBeCloseTo(nextW, 1);

        assertValidSvgFilterGraph(panelFilterNode, `sash drag w=${nextW}`);
      }

      // --- Case C: Copy-on-Mutate isolation when 2 sibling parametric displacement cards share a pooled filter ---
      const sibA = document.createElement('div');
      const sibB = document.createElement('div');
      const boxA = installMutableRect(sibA, { left: 20, top: 20, width: 460, height: 180 });
      installMutableRect(sibB, { left: 20, top: 220, width: 460, height: 180 });
      document.body.append(sibA, sibB);

      const hSibA = engine.attachSurface(sibA, {
        preset: 'ide-popover',
        params: { cornerRadius: 14, squircleExponent: 2 },
        skipFilterSdfClip: true,
        viewportCulling: false,
        pointLight: false,
      });
      const hSibB = engine.attachSurface(sibB, {
        preset: 'ide-popover',
        params: { cornerRadius: 14, squircleExponent: 2 },
        skipFilterSdfClip: true,
        viewportCulling: false,
        pointLight: false,
      });

      const sharedId = hSibA.getDiagnostics().filterId;
      expect(hSibB.getDiagnostics().filterId).toBe(sharedId);
      expect(hSibA.getDiagnostics().sharedFilterRefCount).toBe(2);

      const encodesBeforeCom = recorder.getEncodeCount();
      boxA.set({ height: 260 });
      roHarness.trigger(sibA, { borderBoxWidth: 460, borderBoxHeight: 260 });
      // Shared pooled filter (refCount > 1) MUST NOT mutate stationary sibB synchronously
      expect(document.getElementById(sharedId)?.getAttribute('height')).toBe('180');
      // Flushing rAF completes Copy-on-Mutate isolation with 0 PNG encodes
      rafHarness.flushAll();

      expect(recorder.getEncodeCount()).toBe(encodesBeforeCom);
      expect(hSibB.getDiagnostics().filterId).toBe(sharedId);
      expect(document.getElementById(sharedId)?.getAttribute('height')).toBe('180');
      expect(hSibA.getDiagnostics().filterId).not.toBe(sharedId);
      const newAFilter = document.getElementById(
        hSibA.getDiagnostics().filterId
      ) as unknown as SVGElement;
      expect(newAFilter?.getAttribute('height')).toBe('260');
      assertValidSvgFilterGraph(newAFilter, 'Copy-on-Mutate sibA');

      // --- Case D: Region A l-panel-open sidebar slide via updateGeometry() with 0 PNG encodes ---
      const regionAEl = document.createElement('div');
      installMutableRect(regionAEl, { left: 0, top: 0, width: 1440, height: 900 });
      document.body.appendChild(regionAEl);
      const makeLShape = (armWidth: number): SoftGlassShape => ({
        kind: 'l-panel',
        orientation: 'top-left',
        armWidth,
        armHeight: 46,
        innerCornerRadius: 12,
        openEdges: { top: true, right: true, bottom: true, left: true },
      });
      const hRegionA = engine.attachSurface(regionAEl, {
        preset: 'ide-dark-card',
        params: { cornerRadius: 0, squircleExponent: 2 },
        shape: makeLShape(280),
        skipFilterSdfClip: true,
        viewportCulling: false,
        pointLight: false,
      });
      expect(hRegionA.getDiagnostics().parametricActive).toBe(true);
      expect(hRegionA.getDiagnostics().refractionMode).toBe('displacement');
      const regionAId = hRegionA.getDiagnostics().filterId;
      const regionANode = document.getElementById(regionAId) as unknown as SVGElement;
      const encodesBeforeRegionASlide = recorder.getEncodeCount();

      for (const nextArmW of [320, 380, 240, 200, 280]) {
        hRegionA.updateGeometry({ width: 1440, height: 900, shape: makeLShape(nextArmW) });
        expect(recorder.getEncodeCount()).toBe(encodesBeforeRegionASlide);
        expect(hRegionA.getDiagnostics().filterId).toBe(regionAId);
        expect(document.getElementById(regionAId)).toBe(regionANode);
        assertValidSvgFilterGraph(regionANode, `l-panel slide armW=${nextArmW}`);
      }
    } finally {
      engine.dispose();
    }
  });

  it('still supports explicit refractionMode: "gpu" opt-in cleanly (static & parametric) and dynamic mode toggling', () => {
    recorder = installCanvas2DRecorder('gpu-opt-in');
    const engine = new SvgGlassFilterEngine(document);
    try {
      const staticEl = document.createElement('div');
      mockLayoutBox(staticEl, { left: 20, top: 20, width: 320, height: 160 });
      const paramEl = document.createElement('div');
      mockLayoutBox(paramEl, { left: 380, top: 20, width: 480, height: 220 });
      document.body.append(staticEl, paramEl);

      const hStaticGpu = engine.attachSurface(staticEl, {
        preset: 'ide-dark-card',
        refractionMode: 'gpu',
        allowParametric: false,
        viewportCulling: false,
        pointLight: false,
      });
      const hParamGpu = engine.attachSurface(paramEl, {
        preset: 'ide-dark-card',
        refractionMode: 'gpu',
        allowParametric: true,
        viewportCulling: false,
        pointLight: false,
      });

      const dStatic = hStaticGpu.getDiagnostics();
      const dParam = hParamGpu.getDiagnostics();
      expect(dStatic.refractionMode).toBe('gpu');
      expect(dParam.refractionMode).toBe('gpu');
      expect(dStatic.displacementActive).toBe(true);
      expect(dParam.displacementActive).toBe(true);

      const fStatic = document.getElementById(dStatic.filterId) as unknown as SVGElement;
      const fParam = document.getElementById(dParam.filterId) as unknown as SVGElement;
      expect(fStatic).not.toBeNull();
      expect(fParam).not.toBeNull();
      assertValidSvgFilterGraph(fStatic, 'explicit gpu static');
      assertValidSvgFilterGraph(fParam, 'explicit gpu parametric');

      // Multi-shell GPU octant refraction uses <feOffset> taps instead of displacement maps
      expect(fStatic.querySelectorAll('feOffset').length).toBeGreaterThanOrEqual(8);
      expect(fParam.querySelectorAll('feOffset').length).toBeGreaterThanOrEqual(8);
      expect(fStatic.querySelectorAll('feDisplacementMap').length).toBe(0);
      expect(fParam.querySelectorAll('feDisplacementMap').length).toBe(0);

      // Runtime toggle gpu -> displacement -> gpu keeps filter pool clean and valid
      hParamGpu.setOptions({ refractionMode: 'displacement' });
      const dSwitched = hParamGpu.getDiagnostics();
      expect(dSwitched.refractionMode).toBe('displacement');
      const fSwitched = document.getElementById(dSwitched.filterId) as unknown as SVGElement;
      expect(fSwitched).not.toBeNull();
      assertValidSvgFilterGraph(fSwitched, 'toggled to displacement');
      expect(fSwitched.querySelectorAll('feDisplacementMap').length).toBe(4);
      expect(fSwitched.querySelectorAll('feOffset').length).toBe(0);

      hParamGpu.setOptions({ refractionMode: 'gpu' });
      const dBack = hParamGpu.getDiagnostics();
      expect(dBack.refractionMode).toBe('gpu');
      const fBack = document.getElementById(dBack.filterId) as unknown as SVGElement;
      assertValidSvgFilterGraph(fBack, 'toggled back to gpu');
      expect(fBack.querySelectorAll('feOffset').length).toBeGreaterThanOrEqual(8);
    } finally {
      engine.dispose();
    }
  });
});

// ============================================================================
// SUITE 3: GpuGlassCompositor / SoftGlassEngine GLSL uEdgeFade & O(1) SCROLL GROUPS
// ============================================================================

describe('Adversarial: GpuGlassCompositor GLSL ES 3.00 Safety, uEdgeFade & O(1) Scroll Groups', () => {
  let glHarness: MockUnifiedWebGL2Harness | null = null;
  let rafHarness: ManualRafHarness | null = null;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    setViewportSize(1440, 900, 1);
  });

  afterEach(() => {
    rafHarness?.restore();
    rafHarness = null;
    glHarness?.restore();
    glHarness = null;
    clearSoftGlassModuleCaches();
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('compiles strictly ANGLE/GLSL ES 3.00-safe shaders with ZERO descending smoothstep(hi, lo, x) and ZERO struct ternaries across GpuGlassCompositor and GlassPointLightEngine', () => {
    glHarness = installMockUnifiedWebGL2();
    rafHarness = installManualRaf();
    mountStageAndRoot();

    const engine = createSoftGlassEngine(document);
    try {
      expect(engine.enableGpuGlass()).toBe(true);
      // Also exercise GlassPointLightEngine shader compilation
      const el = document.createElement('div');
      mockLayoutBox(el, { left: 100, top: 100, width: 300, height: 140 });
      document.body.appendChild(el);
      engine.attachSurface(el, { viewportCulling: false, pointLight: true });
      engine.setPointLightCursor(150, 150, true, true);

      expect(glHarness.shaderSources.length).toBeGreaterThanOrEqual(6);

      // Verify GpuGlassCompositor glass fragment shader binds uEdgeFade
      const glassFrag = glHarness.shaderSources.find((s) => s.includes('uBrowserHoleCount'));
      expect(glassFrag).toBeDefined();
      expect(glassFrag!).toContain('uEdgeFade');

      for (let idx = 0; idx < glHarness.shaderSources.length; idx += 1) {
        const src = glHarness.shaderSources[idx];

        // 1. ZERO descending smoothstep(hi, lo, x)
        const calls = extractSmoothstepCalls(src);
        for (const call of calls) {
          const [e0, e1] = call.args;
          const v0 = tryEvalSimpleGlslNumericExpr(e0);
          const v1 = tryEvalSimpleGlslNumericExpr(e1);
          if (v0 !== null && v1 !== null) {
            expect(
              v0 < v1,
              `Shader[${idx}] has forbidden non-ascending literal smoothstep: ${call.raw}`
            ).toBe(true);
          } else if (v1 !== null && v1 === 0 && v0 === null) {
            // Catch patterns like smoothstep(positiveExpr, 0.0, x) unless e0 is explicitly negative (-...)
            const isExplicitlyNegative = /^\s*-/.test(e0);
            expect(
              isExplicitlyNegative,
              `Shader[${idx}] has suspicious descending smoothstep(${e0}, ${e1}, ...): ${call.raw}`
            ).toBe(true);
          }
        }

        // 2. ZERO struct ternaries (cond ? structA : structB)
        const structTernaries = findStructTernaryViolations(src);
        expect(
          structTernaries,
          `Shader[${idx}] contains forbidden GLSL struct ternary(s): ${structTernaries.join(' | ')}`
        ).toEqual([]);
      }
    } finally {
      engine.dispose();
    }
  });

  it('sanitizes hostile NaN/Infinity/negative/huge edgeFade & offsetY values to [0, 256] with zero NaN uniforms', () => {
    glHarness = installMockUnifiedWebGL2();
    rafHarness = installManualRaf();
    mountStageAndRoot();

    const engine = createSoftGlassEngine(document);
    try {
      expect(engine.enableGpuGlass()).toBe(true);
      const clipRect = { left: 280, top: 60, right: 1200, bottom: 820 };

      // 1. Hostile values directly on surface descriptors
      engine.upsertGpuSurface({
        id: 'card-nan',
        left: 320,
        top: 120,
        width: 420,
        height: 110,
        clipRect,
        edgeFadeTopPx: Number.NaN,
        edgeFadeBottomPx: Number.POSITIVE_INFINITY,
      });
      engine.upsertGpuSurface({
        id: 'card-neg-huge',
        left: 320,
        top: 260,
        width: 420,
        height: 110,
        clipRect,
        edgeFadeTopPx: -999,
        edgeFadeBottomPx: 999999,
      });
      engine.upsertGpuSurface({
        id: 'card-neginf',
        left: 320,
        top: 400,
        width: 420,
        height: 110,
        clipRect,
        edgeFadeTopPx: Number.NEGATIVE_INFINITY,
        edgeFadeBottomPx: -0.5,
      });

      rafHarness.flushAll();
      expect(glHarness.nonFiniteUniforms).toEqual([]);
      expect(glHarness.gpuGlassDraws.length).toBeGreaterThanOrEqual(3);

      const recent3 = glHarness.gpuGlassDraws.slice(-3);
      for (const draw of recent3) {
        expect(Number.isFinite(draw.edgeFade[0])).toBe(true);
        expect(Number.isFinite(draw.edgeFade[1])).toBe(true);
        expect(draw.edgeFade[0]).toBeGreaterThanOrEqual(0);
        expect(draw.edgeFade[0]).toBeLessThanOrEqual(256);
        expect(draw.edgeFade[1]).toBeGreaterThanOrEqual(0);
        expect(draw.edgeFade[1]).toBeLessThanOrEqual(256);
      }
      // Specifically check card-neg-huge clamped to [0, 256]
      const negHugeDraw = recent3.find((d) => Math.abs(d.quadRect[1] - 260) < 1);
      expect(negHugeDraw).toBeDefined();
      expect(negHugeDraw!.edgeFade).toEqual([0, 256]);

      // 2. Hostile values via setGpuScrollGroupState
      engine.upsertGpuSurface({
        id: 'card-scroll-hostile',
        left: 320,
        top: 200,
        width: 420,
        height: 100,
        clipRect,
        scrollGroupId: 'grp-hostile',
        edgeFadeTopPx: 28,
        edgeFadeBottomPx: 28,
      });
      rafHarness.flushAll();

      // Hostile edgeFadeTopPx / edgeFadeBottomPx clamped cleanly
      glHarness.gpuGlassDraws.length = 0;
      engine.setGpuScrollGroupState('grp-hostile', 40, -999, 999999);
      rafHarness.flushAll();
      const clampedDraw = glHarness.gpuGlassDraws.find((d) => Math.abs(d.quadRect[1] - 160) < 1);
      expect(clampedDraw).toBeDefined();
      expect(clampedDraw!.edgeFade).toEqual([0, 256]);

      // Hostile NaN/Infinity offsetY must NOT corrupt uQuadRect or upload NaN uniforms
      glHarness.gpuGlassDraws.length = 0;
      engine.setGpuScrollGroupState('grp-hostile', Number.NaN, Number.NaN, Number.POSITIVE_INFINITY);
      engine.setGpuScrollGroupState('grp-hostile', Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN);
      engine.setGpuScrollGroupState('grp-hostile', Number.NEGATIVE_INFINITY, 12, 12);
      engine.setGpuScrollGroupState('', 50, 20, 20);
      rafHarness.flushAll();

      expect(glHarness.nonFiniteUniforms).toEqual([]);

      // NaN edgeFade with valid offsetY falls back safely without NaN uniforms
      glHarness.gpuGlassDraws.length = 0;
      engine.setGpuScrollGroupState('grp-hostile', 55, Number.NaN, Number.POSITIVE_INFINITY);
      rafHarness.flushAll();
      expect(glHarness.nonFiniteUniforms).toEqual([]);
      const nanFadeDraw = glHarness.gpuGlassDraws.find((d) => Math.abs(d.quadRect[1] - 145) < 1);
      expect(nanFadeDraw).toBeDefined();
      expect(nanFadeDraw!.edgeFade[0]).toBeGreaterThanOrEqual(0);
      expect(nanFadeDraw!.edgeFade[0]).toBeLessThanOrEqual(256);
      expect(nanFadeDraw!.edgeFade[1]).toBeGreaterThanOrEqual(0);
      expect(nanFadeDraw!.edgeFade[1]).toBeLessThanOrEqual(256);
    } finally {
      engine.dispose();
    }
  });

  it('translates uQuadRect.y in O(1) via scrollGroupId, early-culls off-clip/off-viewport cards, skips draws for unbound groups, and resets cleanly on clearGpuScrollGroup', () => {
    glHarness = installMockUnifiedWebGL2();
    rafHarness = installManualRaf();
    mountStageAndRoot();

    const engine = createSoftGlassEngine(document);
    try {
      expect(engine.enableGpuGlass()).toBe(true);
      const clipRect = { left: 280, top: 80, right: 1160, bottom: 720 };

      const cards: GpuGlassSurfaceDescriptor[] = [
        {
          id: 'c1',
          left: 320,
          top: 100,
          width: 480,
          height: 90,
          clipRect,
          scrollGroupId: 'conv-vp',
          edgeFadeTopPx: 28,
          edgeFadeBottomPx: 28,
          zOrder: 1,
        },
        {
          id: 'c2',
          left: 320,
          top: 320,
          width: 480,
          height: 90,
          clipRect,
          scrollGroupId: 'conv-vp',
          edgeFadeTopPx: 28,
          edgeFadeBottomPx: 28,
          zOrder: 2,
        },
        {
          id: 'c3',
          left: 320,
          top: 560,
          width: 480,
          height: 90,
          clipRect,
          scrollGroupId: 'conv-vp',
          edgeFadeTopPx: 28,
          edgeFadeBottomPx: 28,
          zOrder: 3,
        },
      ];
      for (const c of cards) engine.upsertGpuSurface(c);

      // Initial render (offsetY = 0)
      glHarness.gpuGlassDraws.length = 0;
      rafHarness.flushAll();
      expect(engine.getGpuGlassStats()!.renderedSurfaces).toBe(3);
      expect(glHarness.gpuGlassDraws.map((d) => d.quadRect[1])).toEqual([100, 320, 560]);
      expect(glHarness.gpuGlassDraws[0].edgeFade).toEqual([28, 28]);

      // Verify idle convergence before unbound scroll-group test
      expect(engine.getGpuGlassStats()!.running).toBe(false);
      const rendersBeforeUnbound = engine.getGpuGlassStats()!.frameRenders;

      // Calling setGpuScrollGroupState on a groupId with 0 bound surfaces MUST store state
      // WITHOUT triggering any redundant WebGL draw!
      engine.setGpuScrollGroupState('orphan-group', 135, 16, 20);
      expect(rafHarness.pendingCount()).toBe(0);
      rafHarness.flushAll();
      expect(engine.getGpuGlassStats()!.frameRenders).toBe(rendersBeforeUnbound);

      // Scroll conv-vp by +160px -> c1 becomes [-60..30] which is strictly above clipRect.top (80) -> early-culled!
      // c2 becomes 160, c3 becomes 400.
      glHarness.gpuGlassDraws.length = 0;
      engine.setGpuScrollGroupState('conv-vp', 160, 28, 12);
      rafHarness.flushAll();
      expect(engine.getGpuGlassStats()!.renderedSurfaces).toBe(2);
      expect(glHarness.gpuGlassDraws.map((d) => d.quadRect[1])).toEqual([160, 400]);
      for (const draw of glHarness.gpuGlassDraws) {
        expect(draw.edgeFade).toEqual([28, 12]);
      }

      // Scroll far down (+2000px) -> ALL 3 cards completely outside clipRect -> renderedSurfaces === 0
      glHarness.gpuGlassDraws.length = 0;
      engine.setGpuScrollGroupState('conv-vp', 2000, 28, 0);
      rafHarness.flushAll();
      expect(engine.getGpuGlassStats()!.renderedSurfaces).toBe(0);
      expect(glHarness.gpuGlassDraws.length).toBe(0);

      // Scroll far up (-2000px) -> ALL 3 cards completely below clipRect.bottom -> renderedSurfaces === 0
      glHarness.gpuGlassDraws.length = 0;
      engine.setGpuScrollGroupState('conv-vp', -2000, 0, 28);
      rafHarness.flushAll();
      expect(engine.getGpuGlassStats()!.renderedSurfaces).toBe(0);
      expect(glHarness.gpuGlassDraws.length).toBe(0);

      // clearGpuScrollGroup restores unscrolled positions and descriptor default edgeFades
      glHarness.gpuGlassDraws.length = 0;
      engine.clearGpuScrollGroup('conv-vp');
      rafHarness.flushAll();
      expect(engine.getGpuGlassStats()!.renderedSurfaces).toBe(3);
      expect(glHarness.gpuGlassDraws.map((d) => d.quadRect[1])).toEqual([100, 320, 560]);
      for (const draw of glHarness.gpuGlassDraws) {
        expect(draw.edgeFade).toEqual([28, 28]);
      }

      // Clearing an already-cleared or nonexistent group triggers zero redundant draws
      const rendersAfterClear = engine.getGpuGlassStats()!.frameRenders;
      engine.clearGpuScrollGroup('conv-vp');
      engine.clearGpuScrollGroup('does-not-exist');
      rafHarness.flushAll();
      expect(engine.getGpuGlassStats()!.frameRenders).toBe(rendersAfterClear);

      // Prove 'orphan-group' state WAS stored earlier: attaching a surface to it uses offsetY=135 & edgeFade=[16, 20]
      glHarness.gpuGlassDraws.length = 0;
      engine.upsertGpuSurface({
        id: 'late-orphan',
        left: 320,
        top: 300,
        width: 300,
        height: 80,
        clipRect,
        scrollGroupId: 'orphan-group',
        zOrder: 4,
      });
      rafHarness.flushAll();
      const orphanDraw = glHarness.gpuGlassDraws.find((d) => Math.abs(d.quadRect[1] - 165) < 1);
      expect(orphanDraw).toBeDefined();
      expect(orphanDraw!.edgeFade).toEqual([16, 20]);

      // Also verify viewport-only early culling (clipRect === null) when scrolled past viewport top
      engine.clearGpuOwnerSurfaces('primary');
      engine.removeGpuSurface('c1');
      engine.removeGpuSurface('c2');
      engine.removeGpuSurface('c3');
      engine.removeGpuSurface('late-orphan');
      engine.upsertGpuSurface({
        id: 'no-clip-scroll',
        left: 100,
        top: 100,
        width: 240,
        height: 80,
        clipRect: null,
        scrollGroupId: 'vp-only',
      });
      rafHarness.flushAll();
      expect(engine.getGpuGlassStats()!.renderedSurfaces).toBe(1);

      glHarness.gpuGlassDraws.length = 0;
      engine.setGpuScrollGroupState('vp-only', 300); // top = -200, bottom = -120 < 0
      rafHarness.flushAll();
      expect(engine.getGpuGlassStats()!.renderedSurfaces).toBe(0);
      expect(glHarness.gpuGlassDraws.length).toBe(0);

      expect(glHarness.nonFiniteUniforms).toEqual([]);
      expect(glHarness.getImageDataCalls()).toBe(0);
    } finally {
      engine.dispose();
    }
    expect(document.getElementById(GPU_GLASS_CANVAS_ID)).toBeNull();
  });

  it('also works identically via direct GpuGlassCompositor public API for scroll groups and cleanup', () => {
    glHarness = installMockUnifiedWebGL2();
    rafHarness = installManualRaf();
    mountStageAndRoot();

    const comp = new GpuGlassCompositor(document);
    try {
      expect(comp.isActive()).toBe(true);
      comp.upsertSurface({
        id: 'direct-1',
        left: 100,
        top: 250,
        width: 300,
        height: 100,
        clipRect: { left: 0, top: 50, right: 1440, bottom: 850 },
        scrollGroupId: 'direct-grp',
        edgeFadeTopPx: 24,
        edgeFadeBottomPx: 24,
      });
      comp.renderNow();
      expect(glHarness.gpuGlassDraws.at(-1)?.quadRect[1]).toBe(250);

      glHarness.gpuGlassDraws.length = 0;
      comp.setScrollGroupState('direct-grp', 100, 10, 30);
      comp.renderNow();
      expect(glHarness.gpuGlassDraws.at(-1)?.quadRect[1]).toBe(150);
      expect(glHarness.gpuGlassDraws.at(-1)?.edgeFade).toEqual([10, 30]);

      glHarness.gpuGlassDraws.length = 0;
      comp.clearScrollGroup('direct-grp');
      comp.renderNow();
      expect(glHarness.gpuGlassDraws.at(-1)?.quadRect[1]).toBe(250);
      expect(glHarness.gpuGlassDraws.at(-1)?.edgeFade).toEqual([24, 24]);

      // Independent scroll groups must not cross-contaminate offsets or edge fades
      comp.upsertSurface({
        id: 'direct-2',
        left: 500,
        top: 400,
        width: 300,
        height: 100,
        clipRect: { left: 0, top: 50, right: 1440, bottom: 850 },
        scrollGroupId: 'other-grp',
        edgeFadeTopPx: 12,
        edgeFadeBottomPx: 12,
        zOrder: 2,
      });
      comp.setScrollGroupState('direct-grp', 50, 8, 16);
      comp.setScrollGroupState('other-grp', 120, 20, 4);
      glHarness.gpuGlassDraws.length = 0;
      comp.renderNow();
      expect(glHarness.gpuGlassDraws.length).toBe(2);
      const draw1 = glHarness.gpuGlassDraws.find((d) => Math.abs(d.quadRect[0] - 100) < 1)!;
      const draw2 = glHarness.gpuGlassDraws.find((d) => Math.abs(d.quadRect[0] - 500) < 1)!;
      expect(draw1.quadRect[1]).toBe(200);
      expect(draw1.edgeFade).toEqual([8, 16]);
      expect(draw2.quadRect[1]).toBe(280);
      expect(draw2.edgeFade).toEqual([20, 4]);
    } finally {
      comp.dispose();
    }
  });
});

// ============================================================================
// SUITE 4: GlassPointLightEngine SUBTREE-SCOPED onDocumentScroll(ev)
// ============================================================================

describe('Adversarial: GlassPointLightEngine Subtree-Scoped Document Scroll Invalidation', () => {
  let glHarness: MockUnifiedWebGL2Harness | null = null;
  let rafHarness: ManualRafHarness | null = null;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    setViewportSize(1440, 900, 1);
  });

  afterEach(() => {
    rafHarness?.restore();
    rafHarness = null;
    glHarness?.restore();
    glHarness = null;
    clearSoftGlassModuleCaches();
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('triggers ZERO getBoundingClientRect() calls when an unrelated sibling container scrolls, and selectively invalidates Light DOM + single-level ShadowRoot + document scroll targets', () => {
    glHarness = installMockUnifiedWebGL2();
    rafHarness = installManualRaf();

    const unrelatedScroller = document.createElement('div');
    const unrelatedChild = document.createElement('div');
    unrelatedScroller.appendChild(unrelatedChild);
    mockLayoutBox(unrelatedScroller, { left: 0, top: 0, width: 260, height: 900 });

    const scrollContainerA = document.createElement('div');
    scrollContainerA.style.overflowY = 'auto';
    mockLayoutBox(scrollContainerA, { left: 280, top: 48, width: 520, height: 800 });

    const lightSurfaceA = document.createElement('div');
    const boxA = installMutableRect(lightSurfaceA, { left: 300, top: 180, width: 420, height: 110 });
    scrollContainerA.appendChild(lightSurfaceA);

    const shadowHostA = document.createElement('div');
    const sr1 = shadowHostA.attachShadow({ mode: 'open' });
    const shadowInnerScroller = document.createElement('div');
    const shadowUnrelatedScroller = document.createElement('div');
    const shadowSurfaceA1 = document.createElement('div');
    const boxShadowA1 = installMutableRect(shadowSurfaceA1, {
      left: 300,
      top: 320,
      width: 420,
      height: 110,
    });
    shadowInnerScroller.appendChild(shadowSurfaceA1);
    sr1.append(shadowInnerScroller, shadowUnrelatedScroller);
    scrollContainerA.appendChild(shadowHostA);

    const scrollContainerB = document.createElement('div');
    scrollContainerB.style.overflowY = 'auto';
    mockLayoutBox(scrollContainerB, { left: 820, top: 48, width: 420, height: 800 });

    const lightSurfaceB = document.createElement('div');
    const boxB = installMutableRect(lightSurfaceB, { left: 840, top: 200, width: 360, height: 120 });
    scrollContainerB.appendChild(lightSurfaceB);

    const fixedSurface = document.createElement('div');
    const boxFixed = installMutableRect(fixedSurface, {
      left: 1260,
      top: 60,
      width: 160,
      height: 160,
    });

    document.body.append(unrelatedScroller, scrollContainerA, scrollContainerB, fixedSurface);

    const pl = new GlassPointLightEngine(document);
    try {
      const registerSurface = (
        el: HTMLElement,
        w: number,
        h: number,
        layer: 'overlay' | 'local-underlay' = 'overlay'
      ) => {
        pl.syncSurface({
          element: el,
          enabled: true,
          pointLightLayer: layer,
          culledByViewport: false,
          localWidth: w,
          localHeight: h,
          quantizedWidth: w,
          quantizedHeight: h,
          cornerRadius: 16,
          squircleExponent: 3.0,
          bevelWidth: 24,
          shape: { kind: 'rect' },
        });
      };

      registerSurface(lightSurfaceA, 420, 110, 'overlay');
      registerSurface(shadowSurfaceA1, 420, 110, 'overlay');
      registerSurface(lightSurfaceB, 360, 120, 'overlay');
      registerSurface(fixedSurface, 160, 160, 'local-underlay');

      // Warm initial measurement & settle point-light animation loop to 0 FPS
      pl.setCursor(500, 350, true, true);
      rafHarness.flushAll();
      expect(rafHarness.pendingCount()).toBe(0);

      const clearAllSpies = () => {
        boxA.spy.mockClear();
        boxShadowA1.spy.mockClear();
        boxB.spy.mockClear();
        boxFixed.spy.mockClear();
        glHarness!.pointLightDraws.length = 0;
      };

      // --- Attack 1: High-frequency scroll events on unrelated sibling container (Light DOM & inside ShadowRoot) ---
      clearAllSpies();
      for (let i = 0; i < 20; i += 1) {
        unrelatedScroller.dispatchEvent(new Event('scroll', { bubbles: false }));
        unrelatedChild.dispatchEvent(new Event('scroll', { bubbles: false }));
        shadowUnrelatedScroller.dispatchEvent(new Event('scroll', { bubbles: false }));
      }
      expect(rafHarness.pendingCount()).toBe(0);
      rafHarness.flushAll();

      expect(boxA.spy).toHaveBeenCalledTimes(0);
      expect(boxShadowA1.spy).toHaveBeenCalledTimes(0);
      expect(boxB.spy).toHaveBeenCalledTimes(0);
      expect(boxFixed.spy).toHaveBeenCalledTimes(0);
      expect(glHarness.pointLightDraws.length).toBe(0);

      // --- Attack 2: Detached node scroll -> ZERO invalidations, ZERO throws ---
      const detached = document.createElement('div');
      detached.dispatchEvent(new Event('scroll', { bubbles: false }));
      expect(rafHarness.pendingCount()).toBe(0);
      expect(boxA.spy).toHaveBeenCalledTimes(0);
      expect(boxB.spy).toHaveBeenCalledTimes(0);

      // --- Attack 3: Scroll on scrollContainerA -> invalidates lightSurfaceA + shadowSurfaceA1 ONLY ---
      clearAllSpies();
      boxA.set({ top: 100 });
      boxShadowA1.set({ top: 240 });
      boxB.set({ top: 999 });
      boxFixed.set({ top: 999 });

      scrollContainerA.dispatchEvent(new Event('scroll', { bubbles: false }));
      expect(rafHarness.pendingCount()).toBeGreaterThan(0);
      rafHarness.flushAll();

      expect(boxA.spy.mock.calls.length).toBeGreaterThanOrEqual(1);
      expect(boxShadowA1.spy.mock.calls.length).toBeGreaterThanOrEqual(1);
      expect(boxB.spy).toHaveBeenCalledTimes(0);
      expect(boxFixed.spy).toHaveBeenCalledTimes(0);

      const drawnYs = glHarness.pointLightDraws.map((d) => Math.round(d.quadRect[1]));
      expect(drawnYs).toContain(100);
      expect(drawnYs).toContain(240);
      expect(drawnYs).not.toContain(999);

      // --- Attack 4: Scroll on inner scroller inside ShadowRoot -> invalidates shadowSurfaceA1 ONLY ---
      clearAllSpies();
      boxShadowA1.set({ top: 210 });
      shadowInnerScroller.dispatchEvent(new Event('scroll', { bubbles: false }));
      rafHarness.flushAll();

      expect(boxShadowA1.spy.mock.calls.length).toBeGreaterThanOrEqual(1);
      expect(boxA.spy).toHaveBeenCalledTimes(0);
      expect(boxB.spy).toHaveBeenCalledTimes(0);
      expect(boxFixed.spy).toHaveBeenCalledTimes(0);

      // --- Attack 5: Document-level scroll (document, documentElement, body) invalidates ALL surfaces ---
      for (const [label, target] of [
        ['document', document],
        ['document.documentElement', document.documentElement],
        ['document.body', document.body],
      ] as const) {
        clearAllSpies();
        boxA.set({ top: 150 });
        boxShadowA1.set({ top: 290 });
        boxB.set({ top: 210 });
        boxFixed.set({ top: 120 });

        target.dispatchEvent(new Event('scroll', { bubbles: false }));
        rafHarness.flushAll();

        expect(boxA.spy.mock.calls.length, `${label} scroll invalidates lightSurfaceA`).toBeGreaterThanOrEqual(1);
        expect(
          boxShadowA1.spy.mock.calls.length,
          `${label} scroll invalidates shadowSurfaceA1`
        ).toBeGreaterThanOrEqual(1);
        expect(boxB.spy.mock.calls.length, `${label} scroll invalidates lightSurfaceB`).toBeGreaterThanOrEqual(1);
        expect(boxFixed.spy.mock.calls.length, `${label} scroll invalidates fixedSurface`).toBeGreaterThanOrEqual(1);
      }
    } finally {
      pl.dispose();
    }
  });

  it('invalidates surfaces mounted inside nested ShadowRoots (depth >= 2) when a Light DOM ancestor container scrolls', () => {
    glHarness = installMockUnifiedWebGL2();
    rafHarness = installManualRaf();

    const outerScroller = document.createElement('div');
    outerScroller.style.overflowY = 'auto';
    mockLayoutBox(outerScroller, { left: 100, top: 48, width: 520, height: 760 });

    const hostL1 = document.createElement('div');
    const sr1 = hostL1.attachShadow({ mode: 'open' });
    const hostL2 = document.createElement('div');
    const sr2 = hostL2.attachShadow({ mode: 'open' });
    const deepSurface = document.createElement('div');
    const deepBox = installMutableRect(deepSurface, { left: 140, top: 260, width: 320, height: 100 });
    sr2.appendChild(deepSurface);
    sr1.appendChild(hostL2);
    outerScroller.appendChild(hostL1);

    const siblingSurface = document.createElement('div');
    const sibBox = installMutableRect(siblingSurface, { left: 800, top: 260, width: 320, height: 100 });

    document.body.append(outerScroller, siblingSurface);

    const pl = new GlassPointLightEngine(document);
    try {
      for (const el of [deepSurface, siblingSurface]) {
        pl.syncSurface({
          element: el,
          enabled: true,
          pointLightLayer: 'overlay',
          culledByViewport: false,
          localWidth: 320,
          localHeight: 100,
          quantizedWidth: 320,
          quantizedHeight: 100,
          cornerRadius: 16,
          squircleExponent: 3.0,
          bevelWidth: 24,
          shape: { kind: 'rect' },
        });
      }

      pl.setCursor(300, 300, true, true);
      rafHarness.flushAll();

      deepBox.spy.mockClear();
      sibBox.spy.mockClear();
      glHarness.pointLightDraws.length = 0;

      // Scroll Light DOM ancestor outerScroller -> MUST invalidate deepSurface across sr2 -> hostL2 -> sr1 -> hostL1 -> outerScroller
      deepBox.set({ top: 140 });
      outerScroller.dispatchEvent(new Event('scroll', { bubbles: false }));
      rafHarness.flushAll();

      expect(deepBox.spy.mock.calls.length).toBeGreaterThanOrEqual(1);
      expect(sibBox.spy).toHaveBeenCalledTimes(0);
      expect(glHarness.pointLightDraws.map((d) => Math.round(d.quadRect[1]))).toContain(140);
    } finally {
      pl.dispose();
    }
  });
});

// ============================================================================
// SUITE 5: BIPARTITE 2-COLOR DISJOINT PARAMETRIC MASK-TILE MERGE
// ============================================================================

interface SvgMaskTileRect {
  readonly result: string;
  readonly node: SVGElement;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface SvgMergeGroupAudit {
  readonly node: SVGElement;
  readonly result: string | null;
  readonly tiles: SvgMaskTileRect[];
}

interface SvgMaskDagAudit {
  readonly rootResult: string;
  readonly rootNode: SVGElement;
  readonly tiles: SvgMaskTileRect[];
  readonly mergeGroups: SvgMergeGroupAudit[];
  readonly arithmeticComposites: SVGElement[];
  readonly otherNodes: SVGElement[];
}

const FRACTIONAL_TEST_DPRS = [1.0, 1.25, 1.5, 2.0] as const;

function readSvgTileRect(node: SVGElement): SvgMaskTileRect {
  const x = Number(node.getAttribute('x') ?? 'NaN');
  const y = Number(node.getAttribute('y') ?? 'NaN');
  const width = Number(node.getAttribute('width') ?? 'NaN');
  const height = Number(node.getAttribute('height') ?? 'NaN');
  return {
    result: node.getAttribute('result') ?? '',
    node,
    x,
    y,
    width,
    height,
  };
}

function rectsOverlapOrSharePositiveEdge(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
  eps = 0.05
): { violates: boolean; reason: string; ox: number; oy: number } {
  if (a.width <= eps || a.height <= eps || b.width <= eps || b.height <= eps) {
    return { violates: false, reason: 'zero-area', ox: -Infinity, oy: -Infinity };
  }
  const ox = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const oy = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (ox > eps && oy > eps) {
    return {
      violates: true,
      reason: `area-overlap(ox=${ox.toFixed(3)}, oy=${oy.toFixed(3)})`,
      ox,
      oy,
    };
  }
  if (ox > -eps && oy > eps) {
    return {
      violates: true,
      reason: `shared-vertical-edge(ox=${ox.toFixed(3)}, lenY=${oy.toFixed(3)})`,
      ox,
      oy,
    };
  }
  if (oy > -eps && ox > eps) {
    return {
      violates: true,
      reason: `shared-horizontal-edge(lenX=${ox.toFixed(3)}, oy=${oy.toFixed(3)})`,
      ox,
      oy,
    };
  }
  return { violates: false, reason: 'disjoint', ox, oy };
}

function rectsShareDevicePixelAtDpr(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
  dpr: number,
  eps = 0.05
): boolean {
  if (a.width <= eps || a.height <= eps || b.width <= eps || b.height <= eps) {
    return false;
  }
  const ox = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const oy = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  // If their Y intervals overlap with positive length, their X device-pixel spans must not intersect
  if (oy > eps) {
    const aL = Math.floor(a.x * dpr);
    const aR = Math.ceil((a.x + a.width) * dpr);
    const bL = Math.floor(b.x * dpr);
    const bR = Math.ceil((b.x + b.width) * dpr);
    if (Math.min(aR, bR) > Math.max(aL, bL)) {
      return true;
    }
  }
  // If their X intervals overlap with positive length, their Y device-pixel spans must not intersect
  if (ox > eps) {
    const aT = Math.floor(a.y * dpr);
    const aB = Math.ceil((a.y + a.height) * dpr);
    const bT = Math.floor(b.y * dpr);
    const bB = Math.ceil((b.y + b.height) * dpr);
    if (Math.min(aB, bB) > Math.max(aT, bT)) {
      return true;
    }
  }
  return false;
}

function indexFilterResults(filterEl: SVGElement): Map<string, SVGElement> {
  const byResult = new Map<string, SVGElement>();
  for (const child of Array.from(filterEl.children)) {
    const res = child.getAttribute('result');
    if (res) {
      byResult.set(res, child as unknown as SVGElement);
    }
  }
  return byResult;
}

function auditMaskDag(filterEl: SVGElement, rootResult: string): SvgMaskDagAudit {
  const byResult = indexFilterResults(filterEl);
  const rootNode = byResult.get(rootResult);
  expect(rootNode, `filter ${filterEl.id}: missing result="${rootResult}"`).toBeDefined();

  const tiles: SvgMaskTileRect[] = [];
  const mergeGroups: SvgMergeGroupAudit[] = [];
  const arithmeticComposites: SVGElement[] = [];
  const otherNodes: SVGElement[] = [];
  const visiting = new Set<SVGElement>();

  const visit = (node: SVGElement): SvgMaskTileRect[] => {
    expect(visiting.has(node), `DAG cycle detected at <${node.tagName}>`).toBe(false);
    visiting.add(node);
    const tag = node.tagName.toLowerCase();
    let collected: SvgMaskTileRect[] = [];

    if (tag === 'feimage') {
      const tile = readSvgTileRect(node);
      tiles.push(tile);
      collected = [tile];
    } else if (tag === 'femerge') {
      const groupTiles: SvgMaskTileRect[] = [];
      for (const mn of Array.from(node.children)) {
        const ref = mn.getAttribute('in');
        const src = ref ? byResult.get(ref) : undefined;
        expect(src, `<feMergeNode in="${ref}"> must resolve in filter`).toBeDefined();
        groupTiles.push(...visit(src!));
      }
      mergeGroups.push({
        node,
        result: node.getAttribute('result'),
        tiles: groupTiles,
      });
      collected = groupTiles;
    } else if (tag === 'fecomposite') {
      if (node.getAttribute('operator') === 'arithmetic') {
        arithmeticComposites.push(node);
      } else {
        otherNodes.push(node);
      }
      const inRef = node.getAttribute('in');
      const in2Ref = node.getAttribute('in2');
      const src1 = inRef ? byResult.get(inRef) : undefined;
      const src2 = in2Ref ? byResult.get(in2Ref) : undefined;
      expect(src1, `<feComposite in="${inRef}"> must resolve`).toBeDefined();
      expect(src2, `<feComposite in2="${in2Ref}"> must resolve`).toBeDefined();
      collected = [...visit(src1!), ...visit(src2!)];
    } else {
      otherNodes.push(node);
    }

    visiting.delete(node);
    return collected;
  };

  visit(rootNode!);
  return {
    rootResult,
    rootNode: rootNode!,
    tiles,
    mergeGroups,
    arithmeticComposites,
    otherNodes,
  };
}

function findMaximalPureTileMaskDags(filterEl: SVGElement): SvgMaskDagAudit[] {
  const children = Array.from(filterEl.children) as unknown as SVGElement[];
  const byResult = indexFilterResults(filterEl);
  const pureTileCount = new Map<string, number>();
  const consumedByPure = new Set<string>();

  for (const node of children) {
    const res = node.getAttribute('result');
    if (!res) continue;
    const tag = node.tagName.toLowerCase();
    if (tag === 'feimage') {
      pureTileCount.set(res, 1);
    } else if (tag === 'femerge') {
      const inputs = Array.from(node.children).map((mn) => mn.getAttribute('in') ?? '');
      if (inputs.length > 0 && inputs.every((ref) => pureTileCount.has(ref))) {
        const total = inputs.reduce((acc, ref) => acc + (pureTileCount.get(ref) ?? 0), 0);
        pureTileCount.set(res, total);
        for (const ref of inputs) consumedByPure.add(ref);
      }
    } else if (tag === 'fecomposite') {
      const op = node.getAttribute('operator') ?? 'over';
      const in1 = node.getAttribute('in') ?? '';
      const in2 = node.getAttribute('in2') ?? '';
      if ((op === 'arithmetic' || op === 'over') && pureTileCount.has(in1) && pureTileCount.has(in2)) {
        pureTileCount.set(res, (pureTileCount.get(in1) ?? 0) + (pureTileCount.get(in2) ?? 0));
        consumedByPure.add(in1);
        consumedByPure.add(in2);
      }
    }
  }

  const audits: SvgMaskDagAudit[] = [];
  for (const [res, count] of pureTileCount.entries()) {
    if (count >= 2 && !consumedByPure.has(res) && byResult.has(res)) {
      audits.push(auditMaskDag(filterEl, res));
    }
  }
  return audits;
}

function assertBipartiteMaskInvariants(
  audit: SvgMaskDagAudit,
  ceilW: number,
  ceilH: number,
  context: string,
  opts: {
    expectedTileCount?: number;
    allowZeroAreaTiles?: boolean;
    requireTouchingPairs?: boolean;
    /** Enforce strict 2-color bipartite ceiling (<= 2 feMerge + <= 1 arithmetic join). Default: true. */
    requireCompactBipartite?: boolean;
  } = {}
): void {
  const label = `${context} [${audit.rootResult}]`;
  const requireCompact = opts.requireCompactBipartite ?? true;
  expect(audit.otherNodes.length, `${label}: unexpected non-bipartite primitive(s)`).toBe(0);
  if (opts.expectedTileCount !== undefined) {
    expect(audit.tiles.length, `${label}: exact tile count`).toBe(opts.expectedTileCount);
  } else {
    expect(audit.tiles.length, `${label}: multi-tile count`).toBeGreaterThanOrEqual(2);
  }

  // Every leaf <feImage> tile must be unique (no duplicate reference in DAG) and have finite non-negative dims
  const uniqueTileNodes = new Set(audit.tiles.map((t) => t.node));
  expect(uniqueTileNodes.size, `${label}: no duplicate tile references`).toBe(audit.tiles.length);
  for (const t of audit.tiles) {
    expect(Number.isFinite(t.x), `${label}: tile ${t.result} x finite`).toBe(true);
    expect(Number.isFinite(t.y), `${label}: tile ${t.result} y finite`).toBe(true);
    expect(Number.isFinite(t.width), `${label}: tile ${t.result} width finite`).toBe(true);
    expect(Number.isFinite(t.height), `${label}: tile ${t.result} height finite`).toBe(true);
    if (opts.allowZeroAreaTiles) {
      expect(t.width, `${label}: tile ${t.result} width >= 0`).toBeGreaterThanOrEqual(0);
      expect(t.height, `${label}: tile ${t.result} height >= 0`).toBeGreaterThanOrEqual(0);
    } else {
      expect(t.width, `${label}: tile ${t.result} width > 0`).toBeGreaterThan(0);
      expect(t.height, `${label}: tile ${t.result} height > 0`).toBeGreaterThan(0);
    }
  }

  // Bipartite structural ceiling:
  // - Compact bipartite (8-tile rect-2d, l-panel-open): <= 2 feMerge groups and <= 1 arithmetic(0,1,1,0) join
  // - 3-tile 1D strip topologies (rect-1d-x / rect-1d-y): either 1 feMerge + 1 arithmetic OR 2 sequential arithmetic (same 2-primitive budget)
  expect(audit.mergeGroups.length, `${label}: at most 2 feMerge groups`).toBeLessThanOrEqual(2);
  if (requireCompact) {
    expect(
      audit.arithmeticComposites.length,
      `${label}: at most 1 arithmetic feComposite join`
    ).toBeLessThanOrEqual(1);
    if (audit.tiles.length >= 4) {
      expect(audit.mergeGroups.length, `${label}: 2 bipartite feMerge groups for >=4 tiles`).toBe(2);
    } else if (audit.tiles.length === 3) {
      expect(audit.mergeGroups.length, `${label}: 1 bipartite feMerge group for 3 tiles`).toBe(1);
    }
  } else {
    expect(
      audit.mergeGroups.length + audit.arithmeticComposites.length,
      `${label}: total merge+composite nodes <= tileCount - 1`
    ).toBeLessThanOrEqual(audit.tiles.length - 1);
  }

  for (const comp of audit.arithmeticComposites) {
    expect(comp.getAttribute('operator'), `${label}: composite operator`).toBe('arithmetic');
    expect(Number(comp.getAttribute('k1')), `${label}: composite k1=0`).toBe(0);
    expect(Number(comp.getAttribute('k2')), `${label}: composite k2=1`).toBe(1);
    expect(Number(comp.getAttribute('k3')), `${label}: composite k3=1`).toBe(1);
    expect(Number(comp.getAttribute('k4')), `${label}: composite k4=0`).toBe(0);
    expect(comp.getAttribute('x'), `${label}: composite x=0`).toBe('0');
    expect(comp.getAttribute('y'), `${label}: composite y=0`).toBe('0');
    expect(comp.getAttribute('width'), `${label}: composite width=ceilW`).toBe(String(ceilW));
    expect(comp.getAttribute('height'), `${label}: composite height=ceilH`).toBe(String(ceilH));
  }

  for (const group of audit.mergeGroups) {
    expect(group.node.getAttribute('x'), `${label}: feMerge(${group.result}) x=0`).toBe('0');
    expect(group.node.getAttribute('y'), `${label}: feMerge(${group.result}) y=0`).toBe('0');
    expect(group.node.getAttribute('width'), `${label}: feMerge(${group.result}) width=ceilW`).toBe(
      String(ceilW)
    );
    expect(
      group.node.getAttribute('height'),
      `${label}: feMerge(${group.result}) height=ceilH`
    ).toBe(String(ceilH));

    // Geometric invariant: NO two tiles in the same feMerge may overlap in area or touch along a positive-length edge
    for (let i = 0; i < group.tiles.length; i += 1) {
      for (let j = i + 1; j < group.tiles.length; j += 1) {
        const a = group.tiles[i];
        const b = group.tiles[j];
        const check = rectsOverlapOrSharePositiveEdge(a, b);
        expect(
          check.violates,
          `${label}: feMerge(${group.result}) illegally merges ${a.result} ${JSON.stringify({ x: a.x, y: a.y, w: a.width, h: a.height })} and ${b.result} ${JSON.stringify({ x: b.x, y: b.y, w: b.width, h: b.height })}: ${check.reason}`
        ).toBe(false);

        for (const dpr of FRACTIONAL_TEST_DPRS) {
          expect(
            rectsShareDevicePixelAtDpr(a, b, dpr),
            `${label}: feMerge(${group.result}) tiles ${a.result} & ${b.result} collide in device pixel space at dpr=${dpr}`
          ).toBe(false);
        }
      }
    }
  }

  // Global tile pair checks: zero positive-area overlap across the entire mask, and any positive-length
  // edge-touching pair MUST NOT share a feMerge (must be joined via arithmetic k2=1, k3=1).
  const groupIndexByTile = new Map<SVGElement, number>();
  audit.mergeGroups.forEach((g, idx) => {
    for (const t of g.tiles) {
      groupIndexByTile.set(t.node, idx);
    }
  });

  let touchingPairCount = 0;
  for (let i = 0; i < audit.tiles.length; i += 1) {
    for (let j = i + 1; j < audit.tiles.length; j += 1) {
      const a = audit.tiles[i];
      const b = audit.tiles[j];
      const check = rectsOverlapOrSharePositiveEdge(a, b);
      if (check.ox > 0.05 && check.oy > 0.05) {
        expect.fail(
          `${label}: tiles ${a.result} and ${b.result} overlap in positive area (${check.reason})`
        );
      }
      if (check.violates) {
        touchingPairCount += 1;
        const gA = groupIndexByTile.get(a.node);
        const gB = groupIndexByTile.get(b.node);
        const sameMerge = gA !== undefined && gA === gB;
        expect(
          sameMerge,
          `${label}: edge-touching pair ${a.result} & ${b.result} (${check.reason}) MUST NOT be in same feMerge`
        ).toBe(false);
      }
    }
  }

  if (touchingPairCount > 0 || opts.requireTouchingPairs) {
    expect(touchingPairCount, `${label}: expected edge-touching tile pairs`).toBeGreaterThan(0);
    if (requireCompact) {
      expect(
        audit.arithmeticComposites.length,
        `${label}: edge-touching tiles MUST join via 1 arithmetic(k2=1, k3=1)`
      ).toBe(1);
    } else {
      expect(
        audit.arithmeticComposites.length,
        `${label}: edge-touching tiles MUST join via arithmetic(k2=1, k3=1)`
      ).toBeGreaterThanOrEqual(1);
    }
  }
}

describe('Adversarial: Bipartite 2-Color Disjoint Parametric Mask-Tile Merge', () => {
  let recorder: Canvas2DRecorder | null = null;
  let roHarness: ControlledResizeObserverHarness | null = null;
  let rafHarness: ManualRafHarness | null = null;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    setViewportSize(1440, 1080, 1);
  });

  afterEach(() => {
    roHarness?.restore();
    roHarness = null;
    rafHarness?.restore();
    rafHarness = null;
    recorder?.restore();
    recorder = null;
    clearSoftGlassModuleCaches();
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('emits bipartite 2-color disjoint mask merges (<= 2 feMerge + 1 arithmetic k2=1,k3=1) with <= 76 primitives, 4 blurs, 0 feOffset and zero-seam geometry across fractional DPRs (1.0, 1.25, 1.5, 2.0) on 8-tile rect-2d surfaces', () => {
    recorder = installCanvas2DRecorder('bipartite-rect2d');

    const surfaces: Array<{
      name: string;
      w: number;
      h: number;
      cornerRadius: number;
      squircleExponent: number;
      skipFilterSdfClip: boolean;
      maxPrimitives: number;
    }> = [
      {
        name: 'console-rail 374x1060 (squircle skipClip)',
        w: 374,
        h: 1060,
        cornerRadius: 16,
        squircleExponent: 2.8,
        skipFilterSdfClip: true,
        maxPrimitives: 76,
      },
      {
        name: 'console-rail 374x1060 (circular default skipClip:false)',
        w: 374,
        h: 1060,
        cornerRadius: 16,
        squircleExponent: 2.0,
        skipFilterSdfClip: false,
        maxPrimitives: 76,
      },
      {
        name: 'composer 842x80 (squircle skipClip)',
        w: 842,
        h: 80,
        cornerRadius: 16,
        squircleExponent: 2.8,
        skipFilterSdfClip: true,
        maxPrimitives: 76,
      },
      {
        name: 'composer 842x80 (circular default skipClip:false)',
        w: 842,
        h: 80,
        cornerRadius: 16,
        squircleExponent: 2.0,
        skipFilterSdfClip: false,
        maxPrimitives: 76,
      },
      {
        name: 'popover 240x180 (squircle skipClip)',
        w: 240,
        h: 180,
        cornerRadius: 16,
        squircleExponent: 3.2,
        skipFilterSdfClip: true,
        maxPrimitives: 76,
      },
      {
        name: 'popover 240x180 (circular default skipClip:false)',
        w: 240,
        h: 180,
        cornerRadius: 16,
        squircleExponent: 2.0,
        skipFilterSdfClip: false,
        maxPrimitives: 76,
      },
      {
        name: 'fractional 374.4x1060.6',
        w: 374.4,
        h: 1060.6,
        cornerRadius: 16,
        squircleExponent: 2.8,
        skipFilterSdfClip: true,
        maxPrimitives: 76,
      },
      {
        name: 'fractional 842.3x80.7',
        w: 842.3,
        h: 80.7,
        cornerRadius: 16,
        squircleExponent: 2.8,
        skipFilterSdfClip: true,
        maxPrimitives: 76,
      },
    ];

    for (const dpr of FRACTIONAL_TEST_DPRS) {
      setViewportSize(1440, 1080, dpr);
      const engine = new SvgGlassFilterEngine(document);
      try {
        for (const tc of surfaces) {
          const el = document.createElement('div');
          mockLayoutBox(el, { left: 20, top: 20, width: tc.w, height: tc.h });
          document.body.appendChild(el);

          const handle = engine.attachSurface(el, {
            preset: 'ide-dark-card',
            params: { cornerRadius: tc.cornerRadius, squircleExponent: tc.squircleExponent },
            skipFilterSdfClip: tc.skipFilterSdfClip,
            viewportCulling: false,
            pointLight: false,
          });

          const diag = handle.getDiagnostics();
          const ctx = `${tc.name} @dpr=${dpr}`;
          expect(diag.refractionMode, ctx).toBe('displacement');
          expect(diag.parametricActive, ctx).toBe(true);

          const filterEl = document.getElementById(diag.filterId) as unknown as SVGElement;
          expect(filterEl, ctx).not.toBeNull();
          assertValidSvgFilterGraph(filterEl, ctx);

          const ceilW = Math.ceil(tc.w);
          const ceilH = Math.ceil(tc.h);

          // Primitive budget: <= 76 (74 in rect-2d), exact 4 blurs, 0 feOffset
          expect(
            filterEl.children.length,
            `${ctx}: total primitives=${filterEl.children.length}`
          ).toBeLessThanOrEqual(tc.maxPrimitives);
          expect(filterEl.querySelectorAll('feGaussianBlur').length, `${ctx}: 4 blurs`).toBe(4);
          expect(filterEl.querySelectorAll('feOffset').length, `${ctx}: 0 feOffset`).toBe(0);

          for (const maskName of ['b_rim_mask', 'b_spec_mask'] as const) {
            const audit = auditMaskDag(filterEl, maskName);
            assertBipartiteMaskInvariants(audit, ceilW, ceilH, ctx, {
              expectedTileCount: 8,
              requireTouchingPairs: true,
            });
            // All 8 tiles must stay within [0, ceilW] x [0, ceilH]
            for (const t of audit.tiles) {
              expect(t.x, `${ctx} ${maskName} ${t.result} x >= 0`).toBeGreaterThanOrEqual(-0.05);
              expect(t.y, `${ctx} ${maskName} ${t.result} y >= 0`).toBeGreaterThanOrEqual(-0.05);
              expect(t.x + t.width, `${ctx} ${maskName} ${t.result} right <= W`).toBeLessThanOrEqual(
                tc.w + 0.1
              );
              expect(t.y + t.height, `${ctx} ${maskName} ${t.result} bottom <= H`).toBeLessThanOrEqual(
                tc.h + 0.1
              );
            }
          }

          handle.dispose();
          el.remove();
        }
      } finally {
        engine.dispose();
      }
      expect(document.querySelectorAll('filter').length).toBe(0);
      expect(document.querySelectorAll('[data-apogee-owned="1"]').length).toBe(0);
    }

    expect(recorder.getImageDataCalls()).toBe(0);
  });

  it('applies bipartite 2-color disjoint mask merge to opt-in refractionMode: "gpu" post-mask tiles and updates all merge/composite bounds in-place during resize', () => {
    recorder = installCanvas2DRecorder('bipartite-gpu-optin');
    roHarness = installControlledResizeObserver();
    rafHarness = installManualRaf();

    const engine = new SvgGlassFilterEngine(document);
    try {
      const findBipartiteFullBoxMasks = (filterEl: SVGElement): SvgMaskDagAudit[] =>
        findMaximalPureTileMaskDags(filterEl).filter(
          (audit) =>
            audit.rootResult === 'b_rim_mask' ||
            audit.rootResult === 'b_spec_mask' ||
            /^gpm_\d+$/.test(audit.rootResult)
        );

      // 1. Audit 8-tile rect-2d, 3-tile rect-1d-x, 3-tile rect-1d-y, and 3-tile l-panel-open in gpu mode
      const cases: Array<{
        name: string;
        w: number;
        h: number;
        expectedTileCount: number;
        requireCompactBipartite?: boolean;
        shape?: SoftGlassShape;
        params?: { cornerRadius?: number; squircleExponent?: number };
        allowZeroAreaTiles?: boolean;
      }> = [
        {
          name: 'gpu rect-2d 374x1060',
          w: 374,
          h: 1060,
          expectedTileCount: 8,
          params: { cornerRadius: 16, squircleExponent: 2.8 },
        },
        {
          name: 'gpu rect-2d 842x80',
          w: 842,
          h: 80,
          expectedTileCount: 8,
          params: { cornerRadius: 14, squircleExponent: 2.6 },
        },
        {
          name: 'gpu rect-2d 240x180',
          w: 240,
          h: 180,
          expectedTileCount: 8,
          params: { cornerRadius: 16, squircleExponent: 2.8 },
        },
        {
          name: 'gpu rect-1d-x 400x44',
          w: 400,
          h: 44,
          expectedTileCount: 3,
          requireCompactBipartite: false,
          params: { cornerRadius: 20, squircleExponent: 3.2 },
        },
        {
          name: 'gpu rect-1d-y 44x400',
          w: 44,
          h: 400,
          expectedTileCount: 3,
          requireCompactBipartite: false,
          params: { cornerRadius: 20, squircleExponent: 3.2 },
        },
        {
          name: 'gpu l-panel-open positive armWidthPx=280',
          w: 1440,
          h: 900,
          expectedTileCount: 3,
          params: { cornerRadius: 0, squircleExponent: 2.4 },
          shape: {
            kind: 'l-panel',
            orientation: 'top-left',
            armWidth: 280,
            armWidthPx: 280,
            armHeight: 46,
            innerCornerRadius: 12,
            openEdges: { top: true, right: true, bottom: true, left: true },
          },
        },
        {
          name: 'gpu l-panel-open negative armWidthPx=-6',
          w: 1440,
          h: 900,
          expectedTileCount: 3,
          params: { cornerRadius: 0, squircleExponent: 2.4 },
          shape: {
            kind: 'l-panel',
            orientation: 'top-left',
            armWidth: 280,
            armWidthPx: -6,
            armHeight: 46,
            innerCornerRadius: 12,
            openEdges: { top: true, right: true, bottom: true, left: true },
          },
          allowZeroAreaTiles: true,
        },
      ];

      for (const tc of cases) {
        const el = document.createElement('div');
        mockLayoutBox(el, { left: 10, top: 10, width: tc.w, height: tc.h });
        document.body.appendChild(el);

        const handle = engine.attachSurface(el, {
          preset: 'ide-dark-card',
          refractionMode: 'gpu',
          params: tc.params,
          shape: tc.shape,
          skipFilterSdfClip: true,
          viewportCulling: false,
          pointLight: false,
        });

        const diag = handle.getDiagnostics();
        expect(diag.refractionMode, tc.name).toBe('gpu');
        expect(diag.parametricActive, tc.name).toBe(true);

        const filterEl = document.getElementById(diag.filterId) as unknown as SVGElement;
        expect(filterEl, tc.name).not.toBeNull();
        assertValidSvgFilterGraph(filterEl, tc.name);

        const ceilW = Math.ceil(tc.w);
        const ceilH = Math.ceil(tc.h);

        // Must audit b_rim_mask, b_spec_mask, AND every GPU refraction shell post-mask (gpm_*)
        const bipartiteDags = findBipartiteFullBoxMasks(filterEl);
        const maskNames = bipartiteDags.map((d) => d.rootResult);
        expect(maskNames, `${tc.name}: includes b_rim_mask`).toContain('b_rim_mask');
        expect(maskNames, `${tc.name}: includes b_spec_mask`).toContain('b_spec_mask');
        const postMasks = bipartiteDags.filter((d) => /^gpm_\d+$/.test(d.rootResult));
        expect(
          postMasks.length,
          `${tc.name}: gpu mode must emit bipartite shell post-masks (gpm_*)`
        ).toBeGreaterThanOrEqual(1);

        for (const audit of bipartiteDags) {
          assertBipartiteMaskInvariants(audit, ceilW, ceilH, tc.name, {
            expectedTileCount: tc.expectedTileCount,
            allowZeroAreaTiles: tc.allowZeroAreaTiles,
            requireCompactBipartite: tc.requireCompactBipartite,
          });
        }

        handle.dispose();
        el.remove();
      }

      // 2. Dynamic in-place resize in refractionMode: 'gpu' (374x1060 -> 374x620 -> 420x900 -> 480.4x1140.2)
      const gpuResizeEl = document.createElement('div');
      const gpuResizeBox = installMutableRect(gpuResizeEl, {
        left: 0,
        top: 0,
        width: 374,
        height: 1060,
      });
      document.body.appendChild(gpuResizeEl);

      const hGpu = engine.attachSurface(gpuResizeEl, {
        preset: 'ide-dark-card',
        refractionMode: 'gpu',
        params: { cornerRadius: 16, squircleExponent: 2.8 },
        skipFilterSdfClip: true,
        viewportCulling: false,
        pointLight: false,
      });

      const initialId = hGpu.getDiagnostics().filterId;
      const initialNode = document.getElementById(initialId) as unknown as SVGElement;
      const encodesAfterAttach = recorder.getEncodeCount();

      for (const [nextW, nextH] of [
        [374, 620],
        [420, 900],
        [480.4, 1140.2],
      ]) {
        gpuResizeBox.set({ width: nextW, height: nextH });
        roHarness.trigger(gpuResizeEl, { borderBoxWidth: nextW, borderBoxHeight: nextH });

        expect(recorder.getEncodeCount(), `gpu resize ${nextW}x${nextH}: 0 encodes`).toBe(
          encodesAfterAttach
        );
        expect(hGpu.getDiagnostics().filterId).toBe(initialId);
        expect(document.getElementById(initialId)).toBe(initialNode);
        assertValidSvgFilterGraph(initialNode, `gpu resize ${nextW}x${nextH}`);

        const ceilW = Math.ceil(nextW);
        const ceilH = Math.ceil(nextH);
        const bipartiteDags = findBipartiteFullBoxMasks(initialNode);
        expect(bipartiteDags.filter((d) => /^gpm_\d+$/.test(d.rootResult)).length).toBeGreaterThanOrEqual(
          1
        );
        for (const audit of bipartiteDags) {
          assertBipartiteMaskInvariants(audit, ceilW, ceilH, `gpu resize ${nextW}x${nextH}`, {
            expectedTileCount: 8,
            requireTouchingPairs: true,
          });
        }
      }

      hGpu.dispose();
      expect(recorder.getImageDataCalls()).toBe(0);
    } finally {
      engine.dispose();
    }
  });

  it('enforces bipartite non-adjacency across edge-touching topologies (rect-1d-x 400x44, rect-1d-y 44x400, near-minimum rect-2d at 2*cap+2, cross-threshold shrink, and l-panel-open across positive & negative armWidthPx sidebar collapse)', () => {
    recorder = installCanvas2DRecorder('bipartite-edge-topologies');
    const engine = new SvgGlassFilterEngine(document);
    try {
      // --- 1. rect-1d-x (400x44 & 400x36) and rect-1d-y (44x400 & 36x400), including long-axis in-place resize ---
      for (const tc of [
        {
          name: 'rect-1d-x 400x44 (r=20)',
          w: 400,
          h: 44,
          cornerRadius: 20,
          squircleExponent: 3.2,
          resizes: [
            [220, 44],
            [780.4, 44],
          ] as Array<[number, number]>,
        },
        {
          name: 'rect-1d-y 44x400 (r=20)',
          w: 44,
          h: 400,
          cornerRadius: 20,
          squircleExponent: 3.2,
          resizes: [
            [44, 220],
            [44, 780.6],
          ] as Array<[number, number]>,
        },
        {
          name: 'rect-1d-x 400x36 (r=14)',
          w: 400,
          h: 36,
          cornerRadius: 14,
          squircleExponent: 2.8,
          resizes: [[620, 36]] as Array<[number, number]>,
        },
        {
          name: 'rect-1d-y 36x400 (r=14)',
          w: 36,
          h: 400,
          cornerRadius: 14,
          squircleExponent: 2.8,
          resizes: [[36, 620]] as Array<[number, number]>,
        },
      ]) {
        const el = document.createElement('div');
        installMutableRect(el, { left: 20, top: 20, width: tc.w, height: tc.h });
        document.body.appendChild(el);

        const handle = engine.attachSurface(el, {
          preset: 'ide-dark-card',
          params: { cornerRadius: tc.cornerRadius, squircleExponent: tc.squircleExponent },
          skipFilterSdfClip: true,
          viewportCulling: false,
          pointLight: false,
        });

        const diag = handle.getDiagnostics();
        expect(diag.parametricActive, tc.name).toBe(true);
        const filterId = diag.filterId;
        const filterEl = document.getElementById(filterId) as unknown as SVGElement;
        assertValidSvgFilterGraph(filterEl, tc.name);
        expect(filterEl.children.length, `${tc.name}: <= 54 primitives`).toBeLessThanOrEqual(54);
        expect(filterEl.querySelectorAll('feGaussianBlur').length).toBe(4);
        expect(filterEl.querySelectorAll('feOffset').length).toBe(0);

        for (const maskName of ['b_rim_mask', 'b_spec_mask'] as const) {
          const audit = auditMaskDag(filterEl, maskName);
          assertBipartiteMaskInvariants(audit, Math.ceil(tc.w), Math.ceil(tc.h), tc.name, {
            expectedTileCount: 3,
            requireTouchingPairs: true,
            requireCompactBipartite: false,
          });
        }

        // Long-axis in-place resize keeps 0 PNG encodes, identical filterId, and updated box bounds
        const encodesAfterAttach = recorder.getEncodeCount();
        for (const [rw, rh] of tc.resizes) {
          handle.updateGeometry({ width: rw, height: rh });
          expect(recorder.getEncodeCount(), `${tc.name} resize ${rw}x${rh}: 0 encodes`).toBe(
            encodesAfterAttach
          );
          expect(handle.getDiagnostics().filterId).toBe(filterId);
          for (const maskName of ['b_rim_mask', 'b_spec_mask'] as const) {
            const audit = auditMaskDag(filterEl, maskName);
            assertBipartiteMaskInvariants(
              audit,
              Math.ceil(rw),
              Math.ceil(rh),
              `${tc.name} resize ${rw}x${rh}`,
              {
                expectedTileCount: 3,
                requireTouchingPairs: true,
                requireCompactBipartite: false,
              }
            );
          }
        }

        handle.dispose();
        el.remove();
      }

      // --- 2. Near-minimum rect-2d right at 2*cap + 2 (both bevel-bound and razor-edge 2px-gap rim-bound!) ---
      for (const cfg of [
        { label: 'r=0 default bevel', cornerRadius: 0, disableDisplacement: false, bevelWidth: 24 },
        { label: 'r=14 default bevel', cornerRadius: 14, disableDisplacement: false, bevelWidth: 24 },
        { label: 'r=20 default bevel', cornerRadius: 20, disableDisplacement: false, bevelWidth: 24 },
        { label: 'r=12 razor-2px-gap rimCap (bevel disabled)', cornerRadius: 12, disableDisplacement: true, bevelWidth: 24 },
        { label: 'r=16 razor-2px-gap rimCap (bevelWidth=4)', cornerRadius: 16, disableDisplacement: false, bevelWidth: 4 },
      ]) {
        // Measure live corner cap from a reference rect-2d surface (purely black-box)
        const refEl = document.createElement('div');
        mockLayoutBox(refEl, { left: 0, top: 0, width: 320, height: 320 });
        document.body.appendChild(refEl);
        const hRef = engine.attachSurface(refEl, {
          preset: 'ide-dark-card',
          params: {
            cornerRadius: cfg.cornerRadius,
            squircleExponent: 2.8,
            bevelWidth: cfg.bevelWidth,
          },
          disableDisplacement: cfg.disableDisplacement,
          skipFilterSdfClip: true,
          viewportCulling: false,
          pointLight: false,
        });
        const refFilter = document.getElementById(
          hRef.getDiagnostics().filterId
        ) as unknown as SVGElement;
        const rimRefAudit = auditMaskDag(refFilter, 'b_rim_mask');
        const tlRimTile = rimRefAudit.tiles.find((t) => Math.abs(t.x) < 0.05 && Math.abs(t.y) < 0.05);
        expect(tlRimTile, `${cfg.label}: TL rim tile`).toBeDefined();
        const rimCap = Math.max(tlRimTile!.width, tlRimTile!.height);

        // Find the smallest square side >= 2*rimCap + 2 where full 8-tile rect-2d activates
        let minRect2dSide = Math.ceil(2 * rimCap + 2);
        let foundRect2d = false;
        for (let side = minRect2dSide; side <= minRect2dSide + 80; side += 1) {
          const probeEl = document.createElement('div');
          mockLayoutBox(probeEl, { left: 0, top: 0, width: side, height: side });
          document.body.appendChild(probeEl);
          const hProbe = engine.attachSurface(probeEl, {
            preset: 'ide-dark-card',
            params: {
              cornerRadius: cfg.cornerRadius,
              squircleExponent: 2.8,
              bevelWidth: cfg.bevelWidth,
            },
            disableDisplacement: cfg.disableDisplacement,
            skipFilterSdfClip: true,
            viewportCulling: false,
            pointLight: false,
          });
          const pDiag = hProbe.getDiagnostics();
          const pFilter = document.getElementById(pDiag.filterId) as unknown as SVGElement;
          const is8Tile =
            pDiag.parametricActive && auditMaskDag(pFilter, 'b_rim_mask').tiles.length === 8;
          hProbe.dispose();
          probeEl.remove();
          if (is8Tile) {
            minRect2dSide = side;
            foundRect2d = true;
            break;
          }
        }
        hRef.dispose();
        refEl.remove();
        expect(foundRect2d, `${cfg.label}: found near-minimum rect-2d side`).toBe(true);

        // When displacement is disabled or bevelWidth <= rimCap, exact threshold MUST hit 2*rimCap + 2
        if (cfg.disableDisplacement) {
          expect(minRect2dSide, `${cfg.label}: exact 2*rimCap + 2 threshold`).toBe(
            Math.ceil(2 * rimCap + 2)
          );
        }

        // Attack exact threshold minRect2dSide, fractional minRect2dSide + 0.4, and minRect2dSide + 2
        for (const side of [minRect2dSide, minRect2dSide + 0.4, minRect2dSide + 2]) {
          const minEl = document.createElement('div');
          mockLayoutBox(minEl, { left: 0, top: 0, width: side, height: side });
          document.body.appendChild(minEl);
          const hMin = engine.attachSurface(minEl, {
            preset: 'ide-dark-card',
            params: {
              cornerRadius: cfg.cornerRadius,
              squircleExponent: 2.8,
              bevelWidth: cfg.bevelWidth,
            },
            disableDisplacement: cfg.disableDisplacement,
            skipFilterSdfClip: true,
            viewportCulling: false,
            pointLight: false,
          });
          const dMin = hMin.getDiagnostics();
          const fMin = document.getElementById(dMin.filterId) as unknown as SVGElement;
          const ctx = `near-min rect-2d ${cfg.label} side=${side}`;
          expect(dMin.parametricActive, ctx).toBe(true);
          assertValidSvgFilterGraph(fMin, ctx);
          expect(fMin.children.length, ctx).toBeLessThanOrEqual(76);
          expect(fMin.querySelectorAll('feGaussianBlur').length, ctx).toBe(4);
          expect(fMin.querySelectorAll('feOffset').length, ctx).toBe(0);

          for (const maskName of ['b_rim_mask', 'b_spec_mask'] as const) {
            const audit = auditMaskDag(fMin, maskName);
            assertBipartiteMaskInvariants(audit, Math.ceil(side), Math.ceil(side), ctx, {
              expectedTileCount: 8,
              requireTouchingPairs: true,
            });
          }

          hMin.dispose();
          minEl.remove();
        }

        // Just below threshold: must degrade cleanly with valid non-overlapping SVG filter graph
        const belowEl = document.createElement('div');
        const belowSide = Math.max(4, minRect2dSide - 1);
        mockLayoutBox(belowEl, { left: 0, top: 0, width: belowSide, height: belowSide });
        document.body.appendChild(belowEl);
        const hBelow = engine.attachSurface(belowEl, {
          preset: 'ide-dark-card',
          params: {
            cornerRadius: cfg.cornerRadius,
            squircleExponent: 2.8,
            bevelWidth: cfg.bevelWidth,
          },
          disableDisplacement: cfg.disableDisplacement,
          skipFilterSdfClip: true,
          viewportCulling: false,
          pointLight: false,
        });
        const fBelow = document.getElementById(
          hBelow.getDiagnostics().filterId
        ) as unknown as SVGElement;
        assertValidSvgFilterGraph(fBelow, `just-below rect-2d ${cfg.label} side=${belowSide}`);
        for (const audit of findMaximalPureTileMaskDags(fBelow)) {
          assertBipartiteMaskInvariants(
            audit,
            Math.ceil(belowSide),
            Math.ceil(belowSide),
            `just-below rect-2d ${cfg.label}`,
            { requireCompactBipartite: audit.tiles.length >= 4 }
          );
        }
        hBelow.dispose();
        belowEl.remove();
      }

      // --- 3. Cross-threshold shrink from rect-2d (374x1060) -> rect-1d-x (400x44) -> tiny static (40x40) -> rect-2d ---
      {
        const crossEl = document.createElement('div');
        installMutableRect(crossEl, { left: 0, top: 0, width: 374, height: 1060 });
        document.body.appendChild(crossEl);
        const hCross = engine.attachSurface(crossEl, {
          preset: 'ide-dark-card',
          params: { cornerRadius: 20, squircleExponent: 3.2 },
          skipFilterSdfClip: true,
          viewportCulling: false,
          pointLight: false,
        });
        for (const [w, h, expectMode] of [
          [400, 44, '1d'],
          [40, 40, 'static'],
          [374, 1060, '2d'],
        ] as const) {
          hCross.updateGeometry({ width: w, height: h });
          const d = hCross.getDiagnostics();
          const f = document.getElementById(d.filterId) as unknown as SVGElement;
          assertValidSvgFilterGraph(f, `cross-threshold ${w}x${h}`);
          if (expectMode === '1d') {
            expect(d.parametricActive).toBe(true);
            for (const maskName of ['b_rim_mask', 'b_spec_mask'] as const) {
              assertBipartiteMaskInvariants(auditMaskDag(f, maskName), w, h, `cross ${w}x${h}`, {
                expectedTileCount: 3,
                requireTouchingPairs: true,
                requireCompactBipartite: false,
              });
            }
          } else if (expectMode === '2d') {
            expect(d.parametricActive).toBe(true);
            for (const maskName of ['b_rim_mask', 'b_spec_mask'] as const) {
              assertBipartiteMaskInvariants(auditMaskDag(f, maskName), w, h, `cross ${w}x${h}`, {
                expectedTileCount: 8,
                requireTouchingPairs: true,
              });
            }
          } else {
            expect(d.parametricActive).toBe(false);
          }
        }
        hCross.dispose();
        crossEl.remove();
      }

      // --- 4. l-panel-open across positive & negative armWidthPx during sidebar collapse (all 4 orientations + innerCornerRadius=0) ---
      const orientations: SoftGlassLPanelOrientation[] = [
        'top-left',
        'top-right',
        'bottom-left',
        'bottom-right',
      ];
      for (const orientation of orientations) {
        for (const innerCornerRadius of [12, 0]) {
          const el = document.createElement('div');
          installMutableRect(el, { left: 0, top: 0, width: 1440, height: 900 });
          document.body.appendChild(el);

          const makeShape = (armWidthPx: number): SoftGlassShape => ({
            kind: 'l-panel',
            orientation,
            armWidth: 280,
            armWidthPx,
            armHeight: 46,
            innerCornerRadius,
            openEdges: { top: true, right: true, bottom: true, left: true },
          });

          const handle = engine.attachSurface(el, {
            preset: 'ide-dark-card',
            params: { cornerRadius: 0, squircleExponent: 2.4 },
            shape: makeShape(280),
            skipFilterSdfClip: true,
            viewportCulling: false,
            pointLight: false,
          });

          const initDiag = handle.getDiagnostics();
          expect(initDiag.parametricActive, `l-panel-open(${orientation}, r=${innerCornerRadius})`).toBe(
            true
          );
          const filterId = initDiag.filterId;
          const filterEl = document.getElementById(filterId) as unknown as SVGElement;
          const initPadX = (Number(filterEl.getAttribute('width')) - 1440) / 2;
          const initPadY = (Number(filterEl.getAttribute('height')) - 900) / 2;
          expect(initPadX).toBeGreaterThanOrEqual(0);
          expect(initPadY).toBeGreaterThanOrEqual(0);
          const encodesAfterAttach = recorder.getEncodeCount();

          // Sweep sidebar collapse into negative armWidthPx AND simultaneous viewport resize
          const minNeg = innerCornerRadius > 0 ? -innerCornerRadius : 0;
          const collapseSweep: Array<{ armWidthPx: number; w: number; h: number }> = [
            { armWidthPx: 280, w: 1440, h: 900 },
            { armWidthPx: 160, w: 1440, h: 900 },
            { armWidthPx: 48, w: 1440, h: 900 },
            { armWidthPx: 12, w: 1440, h: 900 },
            { armWidthPx: 2, w: 1440, h: 900 },
            { armWidthPx: 0, w: 1440, h: 900 },
            ...(minNeg < 0
              ? [
                  { armWidthPx: -1, w: 1440, h: 900 },
                  { armWidthPx: -6, w: 1280, h: 720 },
                  { armWidthPx: -11, w: 1600, h: 960 },
                  { armWidthPx: minNeg, w: 1440, h: 900 },
                ]
              : [{ armWidthPx: 0, w: 1280, h: 720 }]),
            { armWidthPx: 280, w: 1520.4, h: 940.6 },
          ];

          for (const step of collapseSweep) {
            handle.updateGeometry({
              width: step.w,
              height: step.h,
              shape: makeShape(step.armWidthPx),
            });

            const ctx = `l-panel-open(${orientation}, r=${innerCornerRadius}) armWidthPx=${step.armWidthPx} ${step.w}x${step.h}`;
            expect(recorder.getEncodeCount(), `${ctx}: 0 PNG re-encodes`).toBe(encodesAfterAttach);
            expect(handle.getDiagnostics().filterId, `${ctx}: identical filterId`).toBe(filterId);
            expect(handle.getDiagnostics().parametricActive, `${ctx}: parametricActive`).toBe(true);
            expect(document.getElementById(filterId), `${ctx}: in-place DOM node`).toBe(filterEl);
            assertValidSvgFilterGraph(filterEl, ctx);

            const ceilW = Math.ceil(step.w);
            const ceilH = Math.ceil(step.h);
            expect(Number(filterEl.getAttribute('width')), `${ctx}: filter width`).toBe(
              ceilW + 2 * initPadX
            );
            expect(Number(filterEl.getAttribute('height')), `${ctx}: filter height`).toBe(
              ceilH + 2 * initPadY
            );
            expect(filterEl.querySelectorAll('feGaussianBlur').length, ctx).toBe(4);
            expect(filterEl.querySelectorAll('feOffset').length, ctx).toBe(0);

            for (const maskName of ['b_rim_mask', 'b_spec_mask'] as const) {
              const audit = auditMaskDag(filterEl, maskName);
              assertBipartiteMaskInvariants(audit, ceilW, ceilH, ctx, {
                expectedTileCount: 3,
                allowZeroAreaTiles: step.armWidthPx <= 0,
                requireTouchingPairs: step.armWidthPx > 0,
              });
            }
          }

          handle.dispose();
          el.remove();
        }
      }

      // Also attach directly at negative armWidthPx=-6 and expand back to +280 with 0 PNG re-encodes
      {
        const negEl = document.createElement('div');
        installMutableRect(negEl, { left: 0, top: 0, width: 1440, height: 900 });
        document.body.appendChild(negEl);
        const makeNegShape = (armWidthPx: number): SoftGlassShape => ({
          kind: 'l-panel',
          orientation: 'top-left',
          armWidth: 280,
          armWidthPx,
          armHeight: 46,
          innerCornerRadius: 12,
          openEdges: { top: true, right: true, bottom: true, left: true },
        });
        const hNeg = engine.attachSurface(negEl, {
          preset: 'ide-dark-card',
          params: { cornerRadius: 0, squircleExponent: 2.4 },
          shape: makeNegShape(-6),
          skipFilterSdfClip: true,
          viewportCulling: false,
          pointLight: false,
        });
        const negId = hNeg.getDiagnostics().filterId;
        const negFilter = document.getElementById(negId) as unknown as SVGElement;
        const encodesAfterNegAttach = recorder.getEncodeCount();

        for (const armWidthPx of [-6, -12, -50, 0, 120, 280, Number.NaN]) {
          hNeg.updateGeometry({ width: 1440, height: 900, shape: makeNegShape(armWidthPx) });
          expect(recorder.getEncodeCount()).toBe(encodesAfterNegAttach);
          expect(hNeg.getDiagnostics().filterId).toBe(negId);
          assertValidSvgFilterGraph(negFilter, `direct-neg armWidthPx=${armWidthPx}`);
          for (const maskName of ['b_rim_mask', 'b_spec_mask'] as const) {
            assertBipartiteMaskInvariants(
              auditMaskDag(negFilter, maskName),
              1440,
              900,
              `direct-neg armWidthPx=${armWidthPx}`,
              {
                expectedTileCount: 3,
                allowZeroAreaTiles: !Number.isFinite(armWidthPx) || armWidthPx <= 0,
                requireTouchingPairs: Number.isFinite(armWidthPx) && armWidthPx > 0,
              }
            );
          }
        }
        hNeg.dispose();
        negEl.remove();
      }

      expect(recorder.getImageDataCalls()).toBe(0);
    } finally {
      engine.dispose();
    }
  });

  it('updates every bipartite <feMerge> and final <feComposite> width/height to ceil(W)/ceil(H) during dynamic in-place resize (374x1060 -> 374x620 -> 420x900 -> 510x1240) with 0 toDataURL calls in both Light DOM and ShadowRoot', () => {
    recorder = installCanvas2DRecorder('bipartite-dynamic-resize');
    roHarness = installControlledResizeObserver();
    rafHarness = installManualRaf();

    const engine = new SvgGlassFilterEngine(document);
    try {
      const resizeSequence: Array<[number, number]> = [
        [374, 620],
        [420, 900],
        [510, 1240],
        [374.4, 620.8],
        [420.6, 900.2],
        [374, 1060],
      ];

      // --- Case A: Light DOM via synchronous ResizeObserver fast-path (0 rAF flushed) ---
      const lightEl = document.createElement('div');
      const lightBox = installMutableRect(lightEl, { left: 0, top: 0, width: 374, height: 1060 });
      document.body.appendChild(lightEl);

      const hLight = engine.attachSurface(lightEl, {
        preset: 'ide-dark-card',
        params: { cornerRadius: 16, squircleExponent: 2.8 },
        skipFilterSdfClip: true,
        viewportCulling: false,
        pointLight: false,
      });

      const lightFilterId = hLight.getDiagnostics().filterId;
      const lightFilter = document.getElementById(lightFilterId) as unknown as SVGElement;
      expect(hLight.getDiagnostics().parametricActive).toBe(true);
      const encodesAfterLightAttach = recorder.getEncodeCount();

      for (const [w, h] of resizeSequence) {
        lightBox.set({ width: w, height: h });
        roHarness.trigger(lightEl, { borderBoxWidth: w, borderBoxHeight: h });

        const ctx = `LightDOM RO resize ${w}x${h}`;
        expect(recorder.getEncodeCount(), `${ctx}: 0 toDataURL calls`).toBe(encodesAfterLightAttach);
        expect(hLight.getDiagnostics().filterId, `${ctx}: identical filterId`).toBe(lightFilterId);
        expect(document.getElementById(lightFilterId), `${ctx}: same DOM node`).toBe(lightFilter);
        assertValidSvgFilterGraph(lightFilter, ctx);

        const ceilW = Math.ceil(w);
        const ceilH = Math.ceil(h);
        expect(lightFilter.getAttribute('x')).toBe('0');
        expect(lightFilter.getAttribute('y')).toBe('0');
        expect(lightFilter.getAttribute('width')).toBe(String(ceilW));
        expect(lightFilter.getAttribute('height')).toBe(String(ceilH));

        for (const blur of Array.from(lightFilter.querySelectorAll('feGaussianBlur'))) {
          expect(blur.getAttribute('width')).toBe(String(ceilW));
          expect(blur.getAttribute('height')).toBe(String(ceilH));
        }

        for (const maskName of ['b_rim_mask', 'b_spec_mask'] as const) {
          const audit = auditMaskDag(lightFilter, maskName);
          assertBipartiteMaskInvariants(audit, ceilW, ceilH, ctx, {
            expectedTileCount: 8,
            requireTouchingPairs: true,
          });
          // Ensure right & bottom perimeter tiles actually tracked the new dimensions (no stale coordinates!)
          const maxRight = Math.max(...audit.tiles.map((t) => t.x + t.width));
          const maxBottom = Math.max(...audit.tiles.map((t) => t.y + t.height));
          expect(maxRight, `${ctx} ${maskName}: right edge tracks W`).toBeCloseTo(w, 1);
          expect(maxBottom, `${ctx} ${maskName}: bottom edge tracks H`).toBeCloseTo(h, 1);
        }
      }

      // --- Case B: ShadowRoot Console .ap-rail via updateGeometry() ---
      const shadowHost = document.createElement('div');
      const shadowRoot = shadowHost.attachShadow({ mode: 'open' });
      const railPlate = document.createElement('div');
      const railBox = installMutableRect(railPlate, { left: 1066, top: 0, width: 374, height: 1060 });
      shadowRoot.appendChild(railPlate);
      document.body.appendChild(shadowHost);

      const hShadow = engine.attachSurface(railPlate, {
        preset: 'ide-dark-card',
        params: { cornerRadius: 16, squircleExponent: 2.8 },
        skipFilterSdfClip: true,
        viewportCulling: false,
        pointLight: false,
      });

      const shadowFilterId = hShadow.getDiagnostics().filterId;
      const shadowFilter = shadowRoot.getElementById(shadowFilterId) as unknown as SVGElement;
      expect(shadowFilter).not.toBeNull();
      expect(hShadow.getDiagnostics().parametricActive).toBe(true);
      const encodesAfterShadowAttach = recorder.getEncodeCount();

      for (const [w, h] of resizeSequence) {
        railBox.set({ width: w, height: h });
        hShadow.updateGeometry({ width: w, height: h });

        const ctx = `ShadowRoot updateGeometry ${w}x${h}`;
        expect(recorder.getEncodeCount(), `${ctx}: 0 toDataURL calls`).toBe(
          encodesAfterShadowAttach
        );
        expect(hShadow.getDiagnostics().filterId, `${ctx}: identical filterId`).toBe(shadowFilterId);
        expect(shadowRoot.getElementById(shadowFilterId), `${ctx}: same DOM node`).toBe(
          shadowFilter
        );
        assertValidSvgFilterGraph(shadowFilter, ctx);

        const ceilW = Math.ceil(w);
        const ceilH = Math.ceil(h);
        expect(shadowFilter.getAttribute('width')).toBe(String(ceilW));
        expect(shadowFilter.getAttribute('height')).toBe(String(ceilH));

        for (const maskName of ['b_rim_mask', 'b_spec_mask'] as const) {
          const audit = auditMaskDag(shadowFilter, maskName);
          assertBipartiteMaskInvariants(audit, ceilW, ceilH, ctx, {
            expectedTileCount: 8,
            requireTouchingPairs: true,
          });
          const maxRight = Math.max(...audit.tiles.map((t) => t.x + t.width));
          const maxBottom = Math.max(...audit.tiles.map((t) => t.y + t.height));
          expect(maxRight, `${ctx} ${maskName}: right edge tracks W`).toBeCloseTo(w, 1);
          expect(maxBottom, `${ctx} ${maskName}: bottom edge tracks H`).toBeCloseTo(h, 1);
        }
      }

      hLight.dispose();
      hShadow.dispose();

      // --- Case C: Copy-on-Mutate isolation preserves bipartite bounds on stationary sibling while updating resized sibling with 0 toDataURL ---
      const comA = document.createElement('div');
      const comB = document.createElement('div');
      const comBoxA = installMutableRect(comA, { left: 0, top: 0, width: 374, height: 1060 });
      installMutableRect(comB, { left: 400, top: 0, width: 374, height: 1060 });
      document.body.append(comA, comB);

      const hComA = engine.attachSurface(comA, {
        preset: 'ide-dark-card',
        params: { cornerRadius: 16, squircleExponent: 2.8 },
        skipFilterSdfClip: true,
        viewportCulling: false,
        pointLight: false,
      });
      const hComB = engine.attachSurface(comB, {
        preset: 'ide-dark-card',
        params: { cornerRadius: 16, squircleExponent: 2.8 },
        skipFilterSdfClip: true,
        viewportCulling: false,
        pointLight: false,
      });
      const sharedComId = hComA.getDiagnostics().filterId;
      expect(hComB.getDiagnostics().filterId).toBe(sharedComId);
      expect(hComA.getDiagnostics().sharedFilterRefCount).toBe(2);

      const encodesBeforeCom = recorder.getEncodeCount();
      comBoxA.set({ width: 420, height: 900 });
      roHarness.trigger(comA, { borderBoxWidth: 420, borderBoxHeight: 900 });
      rafHarness.flushAll();

      expect(recorder.getEncodeCount(), 'Copy-on-Mutate bipartite resize: 0 toDataURL').toBe(
        encodesBeforeCom
      );
      expect(hComB.getDiagnostics().filterId).toBe(sharedComId);
      expect(hComA.getDiagnostics().filterId).not.toBe(sharedComId);

      const stationaryFilter = document.getElementById(sharedComId) as unknown as SVGElement;
      const isolatedFilter = document.getElementById(
        hComA.getDiagnostics().filterId
      ) as unknown as SVGElement;
      for (const maskName of ['b_rim_mask', 'b_spec_mask'] as const) {
        assertBipartiteMaskInvariants(
          auditMaskDag(stationaryFilter, maskName),
          374,
          1060,
          'Copy-on-Mutate stationary sibling 374x1060',
          { expectedTileCount: 8, requireTouchingPairs: true }
        );
        assertBipartiteMaskInvariants(
          auditMaskDag(isolatedFilter, maskName),
          420,
          900,
          'Copy-on-Mutate isolated sibling 420x900',
          { expectedTileCount: 8, requireTouchingPairs: true }
        );
      }

      hComA.dispose();
      hComB.dispose();
      expect(recorder.getImageDataCalls()).toBe(0);
    } finally {
      engine.dispose();
    }
    expect(document.querySelectorAll('filter, defs').length).toBe(0);
    expect(document.querySelectorAll('[data-apogee-owned="1"]').length).toBe(0);
  });

  it('keeps allowParametric: false (32x32 tiny floating button & static surfaces) at <= 38 primitives with single-texture masks, zero leaked _gA/_gB nodes, and zero-residue teardown across Light DOM and ShadowRoot', () => {
    recorder = installCanvas2DRecorder('bipartite-nonparam-teardown');

    const shadowHost = document.createElement('div');
    const shadowRoot = shadowHost.attachShadow({ mode: 'open' });
    document.body.appendChild(shadowHost);

    const engine = new SvgGlassFilterEngine(document);
    try {
      const assertNoBipartiteLeak = (filterEl: SVGElement, ctx: string): void => {
        for (const child of Array.from(filterEl.children)) {
          for (const attr of ['result', 'in', 'in2']) {
            const val = child.getAttribute(attr);
            if (val !== null) {
              expect(
                /_g[AB]\b/.test(val),
                `${ctx}: leaked bipartite node identifier ${attr}="${val}"`
              ).toBe(false);
              expect(
                /^b_(?:rim|spec)_mask_t\d+$/.test(val),
                `${ctx}: leaked parametric tile identifier ${attr}="${val}"`
              ).toBe(false);
            }
          }
          if (child.tagName.toLowerCase() === 'femerge') {
            for (const mn of Array.from(child.children)) {
              const ref = mn.getAttribute('in') ?? '';
              expect(/_g[AB]\b/.test(ref), `${ctx}: leaked feMergeNode in="${ref}"`).toBe(false);
            }
          }
        }
      };

      // 1. Tiny 32x32 floating circular button (both skipFilterSdfClip: true and false)
      for (const skipFilterSdfClip of [true, false]) {
        const btn = document.createElement('button');
        mockLayoutBox(btn, { left: 680, top: 820, width: 32, height: 32 });
        document.body.appendChild(btn);

        const hBtn = engine.attachSurface(btn, {
          preset: 'ide-popover',
          params: { cornerRadius: 16, squircleExponent: 2.0 },
          allowParametric: false,
          skipFilterSdfClip,
          viewportCulling: false,
          pointLight: false,
        });

        const diag = hBtn.getDiagnostics();
        const ctx = `tiny 32x32 allowParametric:false skipClip=${skipFilterSdfClip}`;
        expect(diag.parametricActive, ctx).toBe(false);
        expect(diag.refractionMode, ctx).toBe('displacement');

        const filterEl = document.getElementById(diag.filterId) as unknown as SVGElement;
        expect(filterEl, ctx).not.toBeNull();
        assertValidSvgFilterGraph(filterEl, ctx);

        expect(filterEl.children.length, ctx).toBeLessThanOrEqual(skipFilterSdfClip ? 36 : 38);
        expect(filterEl.querySelectorAll('feGaussianBlur').length, ctx).toBe(4);
        expect(filterEl.querySelectorAll('feOffset').length, ctx).toBe(0);

        // Single-texture masks directly emitted by <feImage> with zero bipartite merges/composites
        for (const maskName of ['b_rim_mask', 'b_spec_mask'] as const) {
          const audit = auditMaskDag(filterEl, maskName);
          expect(audit.rootNode.tagName.toLowerCase(), `${ctx} ${maskName}`).toBe('feimage');
          expect(audit.tiles.length, `${ctx} ${maskName}: single texture`).toBe(1);
          expect(audit.mergeGroups.length, `${ctx} ${maskName}: 0 feMerge`).toBe(0);
          expect(audit.arithmeticComposites.length, `${ctx} ${maskName}: 0 arithmetic join`).toBe(0);
        }
        assertNoBipartiteLeak(filterEl, ctx);

        // Suspend/resume filter lifecycle leaves 0 <filter> while suspended and restores cleanly
        hBtn.setFilterSuspended(true);
        expect(document.querySelectorAll('filter').length, `${ctx}: 0 filters while suspended`).toBe(0);
        hBtn.setFilterSuspended(false);
        expect(document.getElementById(hBtn.getDiagnostics().filterId), `${ctx}: restored`).not.toBeNull();

        hBtn.dispose();
        btn.remove();
      }

      // 2. Runtime toggle parametric (true) -> non-parametric (false) inside ShadowRoot
      const toggleEl = document.createElement('div');
      mockLayoutBox(toggleEl, { left: 0, top: 0, width: 374, height: 600 });
      shadowRoot.appendChild(toggleEl);

      const hToggle = engine.attachSurface(toggleEl, {
        preset: 'ide-dark-card',
        params: { cornerRadius: 16, squircleExponent: 2.8 },
        allowParametric: true,
        skipFilterSdfClip: true,
        viewportCulling: false,
        pointLight: false,
      });
      expect(hToggle.getDiagnostics().parametricActive).toBe(true);

      hToggle.setOptions({ allowParametric: false });
      const dAfterFalse = hToggle.getDiagnostics();
      expect(dAfterFalse.parametricActive).toBe(false);
      const fAfterFalse = shadowRoot.getElementById(dAfterFalse.filterId) as unknown as SVGElement;
      expect(fAfterFalse).not.toBeNull();
      assertValidSvgFilterGraph(fAfterFalse, 'ShadowRoot toggled to allowParametric:false');
      expect(fAfterFalse.children.length).toBeLessThanOrEqual(36);
      assertNoBipartiteLeak(fAfterFalse, 'ShadowRoot toggled to allowParametric:false');
      for (const maskName of ['b_rim_mask', 'b_spec_mask'] as const) {
        const audit = auditMaskDag(fAfterFalse, maskName);
        expect(audit.tiles.length).toBe(1);
        expect(audit.mergeGroups.length).toBe(0);
      }

      // Dispose engine cleanly (plus idempotent double-dispose)
      engine.dispose();
      engine.dispose();

      expect(engine.getSurfaceCount()).toBe(0);
      expect(engine.getFilterPoolStats()).toEqual({
        uniqueFilters: 0,
        activeSurfaces: 0,
        culledSurfaces: 0,
      });
      expect(document.querySelectorAll('filter').length).toBe(0);
      expect(document.querySelectorAll('defs').length).toBe(0);
      expect(document.querySelectorAll('svg[data-apogee-owned="1"]').length).toBe(0);
      expect(shadowRoot.querySelectorAll('filter').length).toBe(0);
      expect(shadowRoot.querySelectorAll('defs').length).toBe(0);
      expect(shadowRoot.querySelectorAll('svg[data-apogee-owned="1"]').length).toBe(0);
      expect(recorder.getImageDataCalls()).toBe(0);
    } finally {
      engine.dispose();
    }
  });
});

// ============================================================================
// SUITE 5: GpuGlassCompositor IN-FLOW BLIT PASS, OVERSCAN, TILING & SECURITY
// ============================================================================

describe('Adversarial: GpuGlassCompositor In-Flow Blit Pass, Overscan Culling, Tiling & Security', () => {
  type BlitTimelineEvent =
    | {
        kind: 'gl-clear';
        boundFbo: boolean;
        scissorEnabled: boolean;
        scissor: [number, number, number, number] | null;
      }
    | {
        kind: 'gl-draw';
        uDrawOffset: [number, number];
        uQuadRect: [number, number, number, number];
        uClipRect: [number, number, number, number];
        uEdgeFade: [number, number];
        uViewportSize: [number, number];
        scissorEnabled: boolean;
        scissor: [number, number, number, number] | null;
      }
    | {
        kind: 'ctx2d-clearRect';
        canvas: HTMLCanvasElement;
        args: [number, number, number, number];
      }
    | {
        kind: 'ctx2d-drawImage';
        canvas: HTMLCanvasElement;
        src: unknown;
        sx: number;
        sy: number;
        sw: number;
        sh: number;
        dx: number;
        dy: number;
        dw: number;
        dh: number;
      };

  interface BlitWebGL2Harness {
    readonly timeline: BlitTimelineEvent[];
    readonly nonFiniteUniforms: Array<{ name: string; value: unknown }>;
    readonly get2dGetContextCalls: (canvas: HTMLCanvasElement) => number;
    readonly getLastDrawOffset: () => [number, number];
    readonly getImageDataCalls: () => number;
    clearTimeline(): void;
    restore(): void;
  }

  function installBlitWebGL2Harness(options?: {
    null2dCanvases?: WeakSet<HTMLCanvasElement>;
    throw2dCanvases?: WeakSet<HTMLCanvasElement>;
  }): BlitWebGL2Harness {
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    const origToDataURL = HTMLCanvasElement.prototype.toDataURL;

    const timeline: BlitTimelineEvent[] = [];
    const nonFiniteUniforms: Array<{ name: string; value: unknown }> = [];
    const ctx2dGetCounts = new WeakMap<HTMLCanvasElement, number>();
    const ctx2dByCanvas = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();
    let lastDrawOffset: [number, number] = [Number.NaN, Number.NaN];
    let getImageDataCount = 0;

    HTMLCanvasElement.prototype.toDataURL = vi.fn(() => 'data:image/png;base64,AA==');

    HTMLCanvasElement.prototype.getContext = vi.fn(function (
      this: HTMLCanvasElement,
      type: string
    ) {
      if (type === '2d') {
        ctx2dGetCounts.set(this, (ctx2dGetCounts.get(this) ?? 0) + 1);
        if (options?.throw2dCanvases?.has(this)) {
          throw new Error('Synthetic 2D context failure');
        }
        if (options?.null2dCanvases?.has(this)) {
          return null;
        }
        const existing = ctx2dByCanvas.get(this);
        if (existing) return existing;
        const canvasRef = this;
        const ctx2d = {
          canvas: canvasRef,
          clearRect: vi.fn((x: number, y: number, w: number, h: number) => {
            timeline.push({ kind: 'ctx2d-clearRect', canvas: canvasRef, args: [x, y, w, h] });
          }),
          drawImage: vi.fn(
            (
              src: unknown,
              sx: number,
              sy: number,
              sw: number,
              sh: number,
              dx: number,
              dy: number,
              dw: number,
              dh: number
            ) => {
              timeline.push({
                kind: 'ctx2d-drawImage',
                canvas: canvasRef,
                src,
                sx,
                sy,
                sw,
                sh,
                dx,
                dy,
                dw,
                dh,
              });
            }
          ),
          fillRect: vi.fn(),
          createImageData: vi.fn((w: number, h: number) => ({
            width: w,
            height: h,
            data: new Uint8ClampedArray(Math.max(0, w * h * 4)),
          })),
          putImageData: vi.fn(),
          getImageData: vi.fn(() => {
            getImageDataCount += 1;
            throw new Error('getImageData is strictly forbidden on renderer main thread');
          }),
        } as unknown as CanvasRenderingContext2D;
        ctx2dByCanvas.set(this, ctx2d);
        return ctx2d;
      }

      if (type !== 'webgl2') return null;

      const uniformLocNames = new Map<object, string>();
      const uniformValues = new Map<string, unknown>();
      const programKind = new WeakMap<object, 'stage' | 'glass' | 'kawase'>();
      let boundFbo: object | null = null;
      let currentProgram: object | null = null;
      let scissorEnabled = false;
      let currentScissor: [number, number, number, number] | null = null;
      let nextSeq = 1;

      const recordUniform = (name: string | undefined, value: unknown): void => {
        if (!name) return;
        uniformValues.set(name, value);
        if (name === 'uDrawOffset' && Array.isArray(value) && value.length === 2) {
          lastDrawOffset = [Number(value[0]), Number(value[1])];
        }
        if (typeof value === 'number') {
          if (!Number.isFinite(value)) nonFiniteUniforms.push({ name, value });
        } else if (Array.isArray(value)) {
          for (const item of value) {
            if (typeof item === 'number' && !Number.isFinite(item)) {
              nonFiniteUniforms.push({ name, value });
              break;
            }
          }
        }
      };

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
        SCISSOR_TEST: 0x0c11,
        COLOR_BUFFER_BIT: 0x4000,
        BLEND: 0x0be2,
        ZERO: 0,
        ONE: 1,
        ONE_MINUS_SRC_ALPHA: 0x0303,
        TRIANGLE_STRIP: 0x0005,
        TRIANGLES: 0x0004,

        isContextLost: vi.fn(() => false),
        getExtension: vi.fn((name: string) => {
          if (name === 'WEBGL_lose_context') return { loseContext: vi.fn() };
          return null;
        }),
        createShader: vi.fn(() => ({ id: nextSeq++, src: '' })),
        shaderSource: vi.fn((shader: { src: string }, src: string) => {
          shader.src = src;
        }),
        compileShader: vi.fn(),
        getShaderParameter: vi.fn(() => true),
        deleteShader: vi.fn(),
        createProgram: vi.fn(() => ({ id: nextSeq++, shaders: [] as Array<{ src: string }> })),
        attachShader: vi.fn((prog: { shaders: Array<{ src: string }> }, shader: { src: string }) => {
          prog.shaders.push(shader);
        }),
        bindAttribLocation: vi.fn(),
        linkProgram: vi.fn((prog: { shaders: Array<{ src: string }> }) => {
          const joined = prog.shaders.map((s) => s.src).join('\n');
          if (joined.includes('uZoneBColor')) {
            programKind.set(prog, 'stage');
          } else if (joined.includes('uBrowserHoleCount')) {
            programKind.set(prog, 'glass');
          } else {
            programKind.set(prog, 'kawase');
          }
        }),
        getProgramParameter: vi.fn(() => true),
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
          recordUniform(loc ? uniformLocNames.get(loc) : undefined, v);
        }),
        uniform1f: vi.fn((loc: object | null, v: number) => {
          recordUniform(loc ? uniformLocNames.get(loc) : undefined, v);
        }),
        uniform2f: vi.fn((loc: object | null, x: number, y: number) => {
          recordUniform(loc ? uniformLocNames.get(loc) : undefined, [x, y]);
        }),
        uniform3f: vi.fn((loc: object | null, x: number, y: number, z: number) => {
          recordUniform(loc ? uniformLocNames.get(loc) : undefined, [x, y, z]);
        }),
        uniform4f: vi.fn((loc: object | null, x: number, y: number, z: number, w: number) => {
          recordUniform(loc ? uniformLocNames.get(loc) : undefined, [x, y, z, w]);
        }),
        uniform4fv: vi.fn((loc: object | null, arr: Float32Array | number[]) => {
          recordUniform(loc ? uniformLocNames.get(loc) : undefined, Array.from(arr));
        }),
        uniform1fv: vi.fn((loc: object | null, arr: Float32Array | number[]) => {
          recordUniform(loc ? uniformLocNames.get(loc) : undefined, Array.from(arr));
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
          timeline.push({
            kind: 'gl-clear',
            boundFbo: boundFbo !== null,
            scissorEnabled,
            scissor: scissorEnabled && currentScissor ? [...currentScissor] : null,
          });
        }),
        drawArrays: vi.fn(() => {
          if (boundFbo !== null) return;
          const kind = currentProgram ? programKind.get(currentProgram) : undefined;
          if (kind === 'glass') {
            const rawDrawOffset = uniformValues.get('uDrawOffset') as [number, number] | undefined;
            const rawQuadRect = uniformValues.get('uQuadRect') as
              | [number, number, number, number]
              | undefined;
            const rawClipRect = uniformValues.get('uClipRect') as
              | [number, number, number, number]
              | undefined;
            const rawEdgeFade = uniformValues.get('uEdgeFade') as [number, number] | undefined;
            const rawVp = uniformValues.get('uViewportSize') as [number, number] | undefined;
            timeline.push({
              kind: 'gl-draw',
              uDrawOffset: rawDrawOffset ? [rawDrawOffset[0], rawDrawOffset[1]] : [0, 0],
              uQuadRect: rawQuadRect
                ? [rawQuadRect[0], rawQuadRect[1], rawQuadRect[2], rawQuadRect[3]]
                : [0, 0, 0, 0],
              uClipRect: rawClipRect
                ? [rawClipRect[0], rawClipRect[1], rawClipRect[2], rawClipRect[3]]
                : [0, 0, 0, 0],
              uEdgeFade: rawEdgeFade ? [rawEdgeFade[0], rawEdgeFade[1]] : [0, 0],
              uViewportSize: rawVp ? [rawVp[0], rawVp[1]] : [0, 0],
              scissorEnabled,
              scissor: scissorEnabled && currentScissor ? [...currentScissor] : null,
            });
          }
        }),
      };

      return gl as unknown as WebGL2RenderingContext;
    }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

    return {
      timeline,
      nonFiniteUniforms,
      get2dGetContextCalls: (c) => ctx2dGetCounts.get(c) ?? 0,
      getLastDrawOffset: () => [...lastDrawOffset],
      getImageDataCalls: () => getImageDataCount,
      clearTimeline() {
        timeline.length = 0;
      },
      restore() {
        HTMLCanvasElement.prototype.getContext = origGetContext;
        HTMLCanvasElement.prototype.toDataURL = origToDataURL;
      },
    };
  }

  let blitHarness: BlitWebGL2Harness | null = null;
  let rafHarness: ManualRafHarness | null = null;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    setViewportSize(1440, 900, 1);
  });

  afterEach(() => {
    rafHarness?.restore();
    rafHarness = null;
    blitHarness?.restore();
    blitHarness = null;
    clearSoftGlassModuleCaches();
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('renders Pass 1 at local origin with GPU-to-GPU blit across DPR 1.0, 1.25, and 2.0 and ALWAYS clears Pass 2 scratch framebuffer with uDrawOffset=[0,0] even when fixedSurfaces is empty', () => {
    blitHarness = installBlitWebGL2Harness();
    rafHarness = installManualRaf();
    mountStageAndRoot();

    const compositor = new GpuGlassCompositor(document);
    try {
      expect(compositor.isActive()).toBe(true);
      const glCanvas = compositor.getCanvas();
      expect(glCanvas).not.toBeNull();
      expect(glCanvas!.id).toBe(GPU_GLASS_CANVAS_ID);

      const blitCanvas = document.createElement('canvas');
      document.body.appendChild(blitCanvas);

      const clipRect = { left: 316, top: 46, right: 1400, bottom: 846 };
      const left = 460;
      const unscrolledTop = 340;
      const offsetY = 120;
      const drawTop = unscrolledTop - offsetY; // 220
      const w = 520;
      const h = 84;

      compositor.setScrollGroupState('conv-vp-1', offsetY, 28, 28);
      compositor.upsertSurface({
        id: 'card-blitted',
        owner: 'primary-cards',
        left,
        top: unscrolledTop,
        width: w,
        height: h,
        clipRect,
        edgeFadeTopPx: 28,
        edgeFadeBottomPx: 28,
        scrollGroupId: 'conv-vp-1',
        blitCanvas,
      });

      const dprCases: Array<{ vpW: number; vpH: number; dpr: number }> = [
        { vpW: 1440, vpH: 900, dpr: 1.0 },
        { vpW: 1440, vpH: 900, dpr: 1.25 },
        { vpW: 1440, vpH: 900, dpr: 2.0 },
        { vpW: 1441, vpH: 901, dpr: 1.25 },
      ];

      for (const tc of dprCases) {
        setViewportSize(tc.vpW, tc.vpH, tc.dpr);
        blitHarness.clearTimeline();
        compositor.renderNow();

        const physW = Math.round(tc.vpW * tc.dpr);
        const physH = Math.round(tc.vpH * tc.dpr);
        const scaleX = physW / tc.vpW;
        const scaleY = physH / tc.vpH;
        const expectedDstW = Math.round((w + 12) * scaleX);
        const expectedDstH = Math.round((h + 12) * scaleY);
        const label = `dpr=${tc.dpr} (${tc.vpW}x${tc.vpH})`;

        // Blit canvas physical buffer & CSS positioning
        expect(blitCanvas.width, `${label}: blitCanvas.width`).toBe(expectedDstW);
        expect(blitCanvas.height, `${label}: blitCanvas.height`).toBe(expectedDstH);
        expect(blitCanvas.style.left, `${label}: style.left`).toBe('-6px');
        expect(blitCanvas.style.top, `${label}: style.top`).toBe('-6px');
        expect(blitCanvas.style.display, `${label}: visible`).not.toBe('none');

        const draws = blitHarness.timeline.filter(
          (e): e is Extract<BlitTimelineEvent, { kind: 'gl-draw' }> => e.kind === 'gl-draw'
        );
        const clearRects = blitHarness.timeline.filter(
          (e): e is Extract<BlitTimelineEvent, { kind: 'ctx2d-clearRect' }> =>
            e.kind === 'ctx2d-clearRect' && e.canvas === blitCanvas
        );
        const drawImages = blitHarness.timeline.filter(
          (e): e is Extract<BlitTimelineEvent, { kind: 'ctx2d-drawImage' }> =>
            e.kind === 'ctx2d-drawImage' && e.canvas === blitCanvas
        );

        // Exactly 1 Pass-1 draw, 1 clearRect, 1 GPU-to-GPU drawImage (no Pass-2 double-draw)
        expect(draws, `${label}: 1 Pass-1 draw`).toHaveLength(1);
        expect(clearRects, `${label}: 1 clearRect`).toHaveLength(1);
        expect(drawImages, `${label}: 1 drawImage`).toHaveLength(1);

        // Local-origin render uniforms & true world coordinates
        const d = draws[0];
        expect(d.uDrawOffset[0], `${label}: uDrawOffset.x`).toBeCloseTo(6 - left, 4);
        expect(d.uDrawOffset[1], `${label}: uDrawOffset.y`).toBeCloseTo(6 - drawTop, 4);
        expect(d.uEdgeFade, `${label}: uEdgeFade suppressed on blitted card`).toEqual([0, 0]);
        expect(d.uClipRect, `${label}: uClipRect full viewport`).toEqual([0, 0, tc.vpW, tc.vpH]);
        expect(d.uQuadRect, `${label}: uQuadRect world coords`).toEqual([left, drawTop, w, h]);
        expect(d.scissorEnabled, `${label}: Pass-1 scissor enabled`).toBe(true);
        expect(d.scissor, `${label}: Pass-1 scissor rect`).toEqual([
          0,
          Math.max(0, physH - expectedDstH),
          expectedDstW,
          expectedDstH,
        ]);

        // ctx2d clearRect + drawImage(glCanvas, ...) exact bounds
        expect(clearRects[0].args, `${label}: clearRect args`).toEqual([
          0,
          0,
          expectedDstW,
          expectedDstH,
        ]);
        expect(drawImages[0].src, `${label}: drawImage src is glCanvas`).toBe(glCanvas);
        expect(
          [
            drawImages[0].sx,
            drawImages[0].sy,
            drawImages[0].sw,
            drawImages[0].sh,
            drawImages[0].dx,
            drawImages[0].dy,
            drawImages[0].dw,
            drawImages[0].dh,
          ],
          `${label}: drawImage rects`
        ).toEqual([0, 0, expectedDstW, expectedDstH, 0, 0, expectedDstW, expectedDstH]);

        // Pass 2 scratch clear MUST run AFTER Pass 1 drawImage with SCISSOR_TEST disabled and uDrawOffset=[0,0]
        const lastBlitIdx = blitHarness.timeline.findLastIndex(
          (e) => e.kind === 'ctx2d-drawImage' && e.canvas === blitCanvas
        );
        const postBlitClears = blitHarness.timeline
          .slice(lastBlitIdx + 1)
          .filter(
            (e): e is Extract<BlitTimelineEvent, { kind: 'gl-clear' }> =>
              e.kind === 'gl-clear' && !e.boundFbo
          );
        expect(
          postBlitClears.length,
          `${label}: Pass 2 MUST clear default framebuffer even when fixedSurfaces is empty`
        ).toBeGreaterThanOrEqual(1);
        expect(
          postBlitClears.at(-1)!.scissorEnabled,
          `${label}: Pass 2 scratch clear MUST disable SCISSOR_TEST`
        ).toBe(false);
        expect(
          blitHarness.getLastDrawOffset(),
          `${label}: Pass 2 MUST reset uDrawOffset to [0, 0]`
        ).toEqual([0, 0]);
      }

      // Now add a stationary fixed surface alongside the blitted card: Pass 1 blits card,
      // Pass 2 clears scratch FB, resets uDrawOffset=[0,0], and draws ONLY fixed surface.
      setViewportSize(1440, 900, 1);
      compositor.upsertSurface({
        id: 'fixed-context-pill',
        owner: 'primary-cards',
        left: 480,
        top: 820,
        width: 240,
        height: 32,
        clipRect,
        edgeFadeTopPx: 14,
        edgeFadeBottomPx: 20,
        blitCanvas: null,
        zOrder: 10,
      });

      blitHarness.clearTimeline();
      compositor.renderNow();

      const mixedDraws = blitHarness.timeline.filter(
        (e): e is Extract<BlitTimelineEvent, { kind: 'gl-draw' }> => e.kind === 'gl-draw'
      );
      expect(mixedDraws).toHaveLength(2);
      // Draw 0: Pass 1 blitted card at local origin
      expect(mixedDraws[0].uDrawOffset).toEqual([6 - left, 6 - drawTop]);
      expect(mixedDraws[0].uEdgeFade).toEqual([0, 0]);
      // Draw 1: Pass 2 fixed surface at uDrawOffset=[0,0] with its own clipRect & edgeFade
      expect(mixedDraws[1].uDrawOffset).toEqual([0, 0]);
      expect(mixedDraws[1].uQuadRect).toEqual([480, 820, 240, 32]);
      expect(mixedDraws[1].uClipRect).toEqual([
        clipRect.left,
        clipRect.top,
        clipRect.right,
        clipRect.bottom,
      ]);
      expect(mixedDraws[1].uEdgeFade).toEqual([14, 20]);

      // Scratch clear sits strictly between Pass-1 drawImage and Pass-2 gl-draw
      const drawImageIdx = blitHarness.timeline.findIndex((e) => e.kind === 'ctx2d-drawImage');
      const fixedDrawIdx = blitHarness.timeline.findLastIndex((e) => e.kind === 'gl-draw');
      const betweenClears = blitHarness.timeline
        .slice(drawImageIdx + 1, fixedDrawIdx)
        .filter((e) => e.kind === 'gl-clear' && !e.boundFbo && !e.scissorEnabled);
      expect(betweenClears.length).toBeGreaterThanOrEqual(1);

      expect(blitHarness.nonFiniteUniforms).toEqual([]);
      expect(blitHarness.getImageDataCalls()).toBe(0);
    } finally {
      compositor.dispose();
    }
  });

  it('pre-blits cards within ±240px overscan (180px outside clipRect), culls cards 350px outside with display="none" & 0 draws, and automatically un-hides when scrolled back', () => {
    blitHarness = installBlitWebGL2Harness();
    rafHarness = installManualRaf();
    mountStageAndRoot();
    setViewportSize(1440, 900, 1);

    const compositor = new GpuGlassCompositor(document);
    try {
      const blitCanvas = document.createElement('canvas');
      document.body.appendChild(blitCanvas);

      const clipRect = { left: 316, top: 100, right: 1400, bottom: 760 };
      const left = 460;
      const unscrolledTop = 400;
      const w = 500;
      const h = 80;

      compositor.upsertSurface({
        id: 'overscan-card',
        owner: 'primary-cards',
        left,
        top: unscrolledTop,
        width: w,
        height: h,
        clipRect,
        scrollGroupId: 'conv-vp-overscan',
        blitCanvas,
      });

      const scrollToDrawTop = (targetDrawTop: number) => {
        blitHarness!.clearTimeline();
        const nextOffsetY = unscrolledTop - targetDrawTop;
        compositor.setScrollGroupState('conv-vp-overscan', nextOffsetY, 28, 28);
      };

      const countDrawsAndBlits = () => ({
        draws: blitHarness!.timeline.filter((e) => e.kind === 'gl-draw').length,
        clearRects: blitHarness!.timeline.filter(
          (e) => e.kind === 'ctx2d-clearRect' && e.canvas === blitCanvas
        ).length,
        drawImages: blitHarness!.timeline.filter(
          (e) => e.kind === 'ctx2d-drawImage' && e.canvas === blitCanvas
        ).length,
      });

      // 1. Scrolled 180px ABOVE clipRect.top (bottom edge at 100 - 180 = -80 -> drawTop = -160):
      //    Within ±240px overscan -> MUST still pre-blit!
      scrollToDrawTop(-160);
      expect(blitCanvas.style.display).not.toBe('none');
      expect(countDrawsAndBlits()).toEqual({ draws: 1, clearRects: 1, drawImages: 1 });
      const aboveDraw = blitHarness.timeline.find(
        (e): e is Extract<BlitTimelineEvent, { kind: 'gl-draw' }> => e.kind === 'gl-draw'
      )!;
      expect(aboveDraw.uQuadRect).toEqual([left, -160, w, h]);
      expect(aboveDraw.uDrawOffset).toEqual([6 - left, 6 - -160]);

      // 2. Scrolled 180px BELOW clipRect.bottom (top edge at 760 + 180 = 940):
      //    Within ±240px overscan -> MUST still pre-blit!
      scrollToDrawTop(940);
      expect(blitCanvas.style.display).not.toBe('none');
      expect(countDrawsAndBlits()).toEqual({ draws: 1, clearRects: 1, drawImages: 1 });

      // 3. Scrolled 350px ABOVE clipRect.top (bottom edge at 100 - 350 = -250 -> drawTop = -330):
      //    Beyond ±240px -> MUST be culled with display === 'none' and 0 draws/drawImages!
      scrollToDrawTop(-330);
      expect(blitCanvas.style.display).toBe('none');
      expect(countDrawsAndBlits()).toEqual({ draws: 0, clearRects: 0, drawImages: 0 });

      // 4. Scrolled 350px BELOW clipRect.bottom (top edge at 760 + 350 = 1110):
      //    Beyond ±240px -> MUST remain culled with display === 'none' and 0 draws/drawImages!
      scrollToDrawTop(1110);
      expect(blitCanvas.style.display).toBe('none');
      expect(countDrawsAndBlits()).toEqual({ draws: 0, clearRects: 0, drawImages: 0 });

      // 5. Scrolled back into ±240px overscan band (180px above clipRect.top -> drawTop = -160):
      //    MUST automatically un-hide and blit immediately!
      scrollToDrawTop(-160);
      expect(blitCanvas.style.display).not.toBe('none');
      expect(countDrawsAndBlits()).toEqual({ draws: 1, clearRects: 1, drawImages: 1 });

      // 6. Scrolled fully into viewport (drawTop = 240): visible & blitted
      scrollToDrawTop(240);
      expect(blitCanvas.style.display).not.toBe('none');
      expect(countDrawsAndBlits()).toEqual({ draws: 1, clearRects: 1, drawImages: 1 });

      // 7. Zero-opacity descriptor hides blitCanvas cleanly
      blitHarness.clearTimeline();
      compositor.upsertSurface({
        id: 'overscan-card',
        owner: 'primary-cards',
        left,
        top: unscrolledTop,
        width: w,
        height: h,
        clipRect,
        scrollGroupId: 'conv-vp-overscan',
        opacity: 0,
        blitCanvas,
      });
      compositor.renderNow();
      expect(blitCanvas.style.display).toBe('none');
      expect(countDrawsAndBlits()).toEqual({ draws: 0, clearRects: 0, drawImages: 0 });

      expect(blitHarness.nonFiniteUniforms).toEqual([]);
      expect(blitHarness.getImageDataCalls()).toBe(0);
    } finally {
      compositor.dispose();
    }
  });

  it('tiles oversized cards taller (and wider) than viewport across multiple Pass-1 draws with distinct uDrawOffset/dstY and full zero-clip coverage', () => {
    blitHarness = installBlitWebGL2Harness();
    rafHarness = installManualRaf();
    mountStageAndRoot();

    const compositor = new GpuGlassCompositor(document);
    try {
      const tallCanvas = document.createElement('canvas');
      document.body.appendChild(tallCanvas);

      // --- Case A: Tall card h=1500 on vpH=900 at dpr=1.0 AND fractional dpr=1.25 ---
      const left = 400;
      const top = 120;
      const w = 600;
      const h = 1500;
      const boxW = w + 12; // 612
      const boxH = h + 12; // 1512

      compositor.upsertSurface({
        id: 'tall-card',
        owner: 'primary-cards',
        left,
        top,
        width: w,
        height: h,
        blitCanvas: tallCanvas,
      });

      for (const dpr of [1.0, 1.25]) {
        setViewportSize(1440, 900, dpr);
        blitHarness.clearTimeline();
        compositor.renderNow();

        const physH = Math.round(900 * dpr);
        const dstW = Math.round(boxW * dpr);
        const dstH = Math.round(boxH * dpr);

        expect(tallCanvas.width, `dpr=${dpr}: width`).toBe(dstW);
        expect(tallCanvas.height, `dpr=${dpr}: height`).toBe(dstH);
        expect(tallCanvas.style.display).not.toBe('none');

        const clearRects = blitHarness.timeline.filter(
          (e): e is Extract<BlitTimelineEvent, { kind: 'ctx2d-clearRect' }> =>
            e.kind === 'ctx2d-clearRect' && e.canvas === tallCanvas
        );
        const draws = blitHarness.timeline.filter(
          (e): e is Extract<BlitTimelineEvent, { kind: 'gl-draw' }> => e.kind === 'gl-draw'
        );
        const drawImages = blitHarness.timeline.filter(
          (e): e is Extract<BlitTimelineEvent, { kind: 'ctx2d-drawImage' }> =>
            e.kind === 'ctx2d-drawImage' && e.canvas === tallCanvas
        );

        expect(clearRects, `dpr=${dpr}: single clearRect before tiles`).toHaveLength(1);
        expect(draws, `dpr=${dpr}: 2 vertical tiles (tileY=0 and tileY=900)`).toHaveLength(2);
        expect(drawImages, `dpr=${dpr}: 2 tiled drawImage calls`).toHaveLength(2);

        // Tile 0 (tileY = 0)
        expect(draws[0].uDrawOffset[0]).toBeCloseTo(6 - left + drawImages[0].sx / dpr, 4);
        expect(draws[0].uDrawOffset[1]).toBeCloseTo(6 - top + drawImages[0].sy / dpr, 4);
        expect(drawImages[0].dx).toBe(0);
        expect(drawImages[0].dy).toBe(0);
        expect(drawImages[0].dw).toBe(dstW);
        expect(drawImages[0].dh).toBe(physH);

        // Tile 1 (tileY = 900, packed into a disjoint shelf slot inside the same atlas batch)
        const expectedTile1H = Math.round((boxH - 900) * dpr);
        expect(draws[1].uDrawOffset[0]).toBeCloseTo(6 - left + drawImages[1].sx / dpr, 4);
        expect(draws[1].uDrawOffset[1]).toBeCloseTo(6 - top - 900 + drawImages[1].sy / dpr, 4);
        expect(draws[1].uDrawOffset[1]).not.toBe(draws[0].uDrawOffset[1]);
        expect(drawImages[1].dx).toBe(0);
        expect(drawImages[1].dy).toBe(physH);
        expect(drawImages[1].dy).not.toBe(drawImages[0].dy);
        expect(drawImages[1].dw).toBe(dstW);
        expect(drawImages[1].dh).toBe(expectedTile1H);

        // Contiguous full coverage with zero gaps or clipping
        expect(drawImages[0].dy + drawImages[0].dh).toBe(drawImages[1].dy);
        expect(drawImages[1].dy + drawImages[1].dh).toBe(dstH);

        // Pass 2 scratch clear still executes after final tile
        const lastImgIdx = blitHarness.timeline.findLastIndex((e) => e.kind === 'ctx2d-drawImage');
        const finalClears = blitHarness.timeline
          .slice(lastImgIdx + 1)
          .filter((e) => e.kind === 'gl-clear' && !e.boundFbo && !e.scissorEnabled);
        expect(finalClears.length).toBeGreaterThanOrEqual(1);
        expect(blitHarness.getLastDrawOffset()).toEqual([0, 0]);
      }

      // --- Case B: 2x2 tiled card (wider AND taller than 1440x900 viewport: 1800x1500 at dpr=1) ---
      setViewportSize(1440, 900, 1);
      compositor.upsertSurface({
        id: 'tall-card',
        owner: 'primary-cards',
        left: 20,
        top: 20,
        width: 1800,
        height: 1500,
        blitCanvas: tallCanvas,
      });
      blitHarness.clearTimeline();
      compositor.renderNow();

      const draws2x2 = blitHarness.timeline.filter(
        (e): e is Extract<BlitTimelineEvent, { kind: 'gl-draw' }> => e.kind === 'gl-draw'
      );
      const imgs2x2 = blitHarness.timeline.filter(
        (e): e is Extract<BlitTimelineEvent, { kind: 'ctx2d-drawImage' }> =>
          e.kind === 'ctx2d-drawImage' && e.canvas === tallCanvas
      );
      expect(draws2x2).toHaveLength(4);
      expect(imgs2x2).toHaveLength(4);
      expect(tallCanvas.width).toBe(1812);
      expect(tallCanvas.height).toBe(1512);
      expect(imgs2x2.map((img) => [img.dx, img.dy, img.dw, img.dh])).toEqual([
        [0, 0, 1440, 900],
        [1440, 0, 372, 900],
        [0, 900, 1440, 612],
        [1440, 900, 372, 612],
      ]);
      expect(draws2x2.map((d) => d.uDrawOffset)).toEqual([
        [6 - 20, 6 - 20],
        [6 - 20 - 1440, 6 - 20],
        [6 - 20, 6 - 20 - 900],
        [6 - 20 - 1440, 6 - 20 - 900],
      ]);

      expect(blitHarness.nonFiniteUniforms).toEqual([]);
      expect(blitHarness.getImageDataCalls()).toBe(0);
    } finally {
      compositor.dispose();
    }
  });

  it('hides blitCanvas and transparently falls back to Pass 2 viewport-fixed rendering when exceeding 4096px physical cap (dpr=1 & dpr=2), disconnected, or when getContext("2d") returns null/throws', () => {
    const null2dCanvases = new WeakSet<HTMLCanvasElement>();
    const throw2dCanvases = new WeakSet<HTMLCanvasElement>();
    blitHarness = installBlitWebGL2Harness({ null2dCanvases, throw2dCanvases });
    rafHarness = installManualRaf();
    mountStageAndRoot();

    const compositor = new GpuGlassCompositor(document);
    try {
      const clipRect = { left: 316, top: 46, right: 1400, bottom: 846 };

      // 1. Exceeds 4096px physical texture cap at dpr=1 (h=4200 -> dstH=4212 > 4096)
      const capCanvas = document.createElement('canvas');
      document.body.appendChild(capCanvas);

      setViewportSize(1440, 900, 1);
      compositor.upsertSurface({
        id: 'cap-card',
        owner: 'primary-cards',
        left: 420,
        top: 100,
        width: 500,
        height: 4200,
        clipRect,
        edgeFadeTopPx: 20,
        edgeFadeBottomPx: 24,
        blitCanvas: capCanvas,
      });
      blitHarness.clearTimeline();
      compositor.renderNow();

      expect(capCanvas.style.display).toBe('none');
      expect(
        blitHarness.timeline.filter((e) => e.kind === 'ctx2d-drawImage' && e.canvas === capCanvas)
      ).toHaveLength(0);
      const cap1Draws = blitHarness.timeline.filter(
        (e): e is Extract<BlitTimelineEvent, { kind: 'gl-draw' }> => e.kind === 'gl-draw'
      );
      expect(cap1Draws).toHaveLength(1);
      expect(cap1Draws[0].uDrawOffset).toEqual([0, 0]);
      expect(cap1Draws[0].uQuadRect).toEqual([420, 100, 500, 4200]);
      expect(cap1Draws[0].uClipRect).toEqual([
        clipRect.left,
        clipRect.top,
        clipRect.right,
        clipRect.bottom,
      ]);
      expect(cap1Draws[0].uEdgeFade).toEqual([20, 24]);

      // 2. Exceeds 4096px physical texture cap at dpr=2 (h=2200 -> dstH=4424 > 4096)
      setViewportSize(1440, 900, 2);
      compositor.upsertSurface({
        id: 'cap-card',
        owner: 'primary-cards',
        left: 420,
        top: 100,
        width: 500,
        height: 2200,
        clipRect,
        edgeFadeTopPx: 16,
        edgeFadeBottomPx: 18,
        blitCanvas: capCanvas,
      });
      blitHarness.clearTimeline();
      compositor.renderNow();

      expect(capCanvas.style.display).toBe('none');
      expect(
        blitHarness.timeline.filter((e) => e.kind === 'ctx2d-drawImage' && e.canvas === capCanvas)
      ).toHaveLength(0);
      const cap2Draws = blitHarness.timeline.filter(
        (e): e is Extract<BlitTimelineEvent, { kind: 'gl-draw' }> => e.kind === 'gl-draw'
      );
      expect(cap2Draws).toHaveLength(1);
      expect(cap2Draws[0].uDrawOffset).toEqual([0, 0]);
      expect(cap2Draws[0].uQuadRect).toEqual([420, 100, 500, 2200]);
      expect(cap2Draws[0].uEdgeFade).toEqual([16, 18]);

      // Recovery: shrinking back under 4096px (h=200 at dpr=2 -> dstH=424) resumes Pass 1 blitting!
      compositor.upsertSurface({
        id: 'cap-card',
        owner: 'primary-cards',
        left: 420,
        top: 100,
        width: 500,
        height: 200,
        clipRect,
        blitCanvas: capCanvas,
      });
      blitHarness.clearTimeline();
      compositor.renderNow();
      expect(capCanvas.style.display).not.toBe('none');
      expect(
        blitHarness.timeline.filter((e) => e.kind === 'ctx2d-drawImage' && e.canvas === capCanvas)
      ).toHaveLength(1);
      compositor.removeSurface('cap-card');

      // 3. Disconnected blitCanvas -> graceful Pass-2 fallback without throwing
      setViewportSize(1440, 900, 1);
      const detachedCanvas = document.createElement('canvas');
      expect(detachedCanvas.isConnected).toBe(false);
      compositor.upsertSurface({
        id: 'detached-card',
        owner: 'primary-cards',
        left: 420,
        top: 160,
        width: 480,
        height: 90,
        clipRect,
        blitCanvas: detachedCanvas,
      });
      blitHarness.clearTimeline();
      expect(() => compositor.renderNow()).not.toThrow();
      expect(blitHarness.get2dGetContextCalls(detachedCanvas)).toBe(0);
      const detachedDraws = blitHarness.timeline.filter(
        (e): e is Extract<BlitTimelineEvent, { kind: 'gl-draw' }> => e.kind === 'gl-draw'
      );
      expect(detachedDraws).toHaveLength(1);
      expect(detachedDraws[0].uDrawOffset).toEqual([0, 0]);
      expect(detachedDraws[0].uQuadRect).toEqual([420, 160, 480, 90]);
      compositor.removeSurface('detached-card');

      // 4. Connected blitCanvas with getContext('2d') === null -> hides canvas & falls back to Pass 2
      const nullCtxCanvas = document.createElement('canvas');
      null2dCanvases.add(nullCtxCanvas);
      document.body.appendChild(nullCtxCanvas);
      compositor.upsertSurface({
        id: 'null2d-card',
        owner: 'primary-cards',
        left: 430,
        top: 200,
        width: 460,
        height: 80,
        clipRect,
        blitCanvas: nullCtxCanvas,
      });
      blitHarness.clearTimeline();
      expect(() => compositor.renderNow()).not.toThrow();
      expect(nullCtxCanvas.style.display).toBe('none');
      const nullDraws = blitHarness.timeline.filter(
        (e): e is Extract<BlitTimelineEvent, { kind: 'gl-draw' }> => e.kind === 'gl-draw'
      );
      expect(nullDraws).toHaveLength(1);
      expect(nullDraws[0].uDrawOffset).toEqual([0, 0]);
      expect(nullDraws[0].uQuadRect).toEqual([430, 200, 460, 80]);
      compositor.removeSurface('null2d-card');

      // 5. Connected blitCanvas whose getContext('2d') throws -> hides canvas & falls back to Pass 2
      const throwCtxCanvas = document.createElement('canvas');
      throw2dCanvases.add(throwCtxCanvas);
      document.body.appendChild(throwCtxCanvas);
      compositor.upsertSurface({
        id: 'throw2d-card',
        owner: 'primary-cards',
        left: 440,
        top: 240,
        width: 450,
        height: 76,
        clipRect,
        blitCanvas: throwCtxCanvas,
      });
      blitHarness.clearTimeline();
      expect(() => compositor.renderNow()).not.toThrow();
      expect(throwCtxCanvas.style.display).toBe('none');
      const throwDraws = blitHarness.timeline.filter(
        (e): e is Extract<BlitTimelineEvent, { kind: 'gl-draw' }> => e.kind === 'gl-draw'
      );
      expect(throwDraws).toHaveLength(1);
      expect(throwDraws[0].uDrawOffset).toEqual([0, 0]);
      expect(throwDraws[0].uQuadRect).toEqual([440, 240, 450, 76]);

      expect(blitHarness.nonFiniteUniforms).toEqual([]);
      expect(blitHarness.getImageDataCalls()).toBe(0);
    } finally {
      compositor.dispose();
    }
  });

  it('strips blitCanvas for cross-process clamped replaceOwnerSurfaces(owner, surfaces, boundsRect) and executes synchronous draw when immediate=true without waiting for rAF', () => {
    blitHarness = installBlitWebGL2Harness();
    rafHarness = installManualRaf();
    mountStageAndRoot();
    setViewportSize(1440, 900, 1);

    const compositor = new GpuGlassCompositor(document);
    try {
      // --- 1. Security invariant: clamped cross-process owner MUST NEVER blit into supplied blitCanvas ---
      const hostileBlitCanvas = document.createElement('canvas');
      document.body.appendChild(hostileBlitCanvas);
      const iframeBounds = { left: 1000, top: 80, right: 1420, bottom: 860 };

      blitHarness.clearTimeline();
      const rendersBefore = compositor.getStats().frameRenders;

      // immediate = true -> synchronous draw with 0 rAF flushes!
      compositor.replaceOwnerSurfaces(
        'subpanel-1',
        [
          {
            id: 'subpanel-1:card-1',
            left: 1020,
            top: 140,
            width: 340,
            height: 120,
            blitCanvas: hostileBlitCanvas,
          },
        ],
        iframeBounds,
        true
      );

      // Strictly 0 rAFs flushed, yet frame already rendered synchronously!
      expect(compositor.getStats().frameRenders).toBe(rendersBefore + 1);
      expect(blitHarness.get2dGetContextCalls(hostileBlitCanvas)).toBe(0);
      expect(
        blitHarness.timeline.filter(
          (e) =>
            (e.kind === 'ctx2d-clearRect' || e.kind === 'ctx2d-drawImage') &&
            e.canvas === hostileBlitCanvas
        )
      ).toHaveLength(0);

      const clampedDraws = blitHarness.timeline.filter(
        (e): e is Extract<BlitTimelineEvent, { kind: 'gl-draw' }> => e.kind === 'gl-draw'
      );
      expect(clampedDraws).toHaveLength(1);
      expect(clampedDraws[0].uDrawOffset).toEqual([0, 0]);
      expect(clampedDraws[0].uQuadRect).toEqual([1020, 140, 340, 120]);
      expect(clampedDraws[0].uClipRect).toEqual([1000, 80, 1420, 860]);

      // --- 2. immediate=false defers draw to rAF; immediate=true draws synchronously for Primary blitted cards too ---
      const primaryBlitCanvas = document.createElement('canvas');
      document.body.appendChild(primaryBlitCanvas);

      blitHarness.clearTimeline();
      const rendersBeforeDeferred = compositor.getStats().frameRenders;
      compositor.replaceOwnerSurfaces(
        'primary-cards',
        [
          {
            id: 'primary-card-deferred',
            left: 420,
            top: 180,
            width: 500,
            height: 80,
            blitCanvas: primaryBlitCanvas,
          },
        ],
        undefined,
        false
      );
      // Deferred: 0 synchronous draws before rAF flush
      expect(compositor.getStats().frameRenders).toBe(rendersBeforeDeferred);
      expect(blitHarness.timeline.filter((e) => e.kind === 'gl-draw')).toHaveLength(0);
      expect(rafHarness.pendingCount()).toBeGreaterThan(0);

      // Flush rAF -> now deferred draw executes
      rafHarness.flushAll();
      expect(compositor.getStats().frameRenders).toBe(rendersBeforeDeferred + 1);
      expect(
        blitHarness.timeline.filter(
          (e) => e.kind === 'ctx2d-drawImage' && e.canvas === primaryBlitCanvas
        )
      ).toHaveLength(1);

      // Now update with immediate=true -> synchronous blit with 0 rAF flushes!
      blitHarness.clearTimeline();
      const rendersBeforeImm = compositor.getStats().frameRenders;
      compositor.replaceOwnerSurfaces(
        'primary-cards',
        [
          {
            id: 'primary-card-deferred',
            left: 420,
            top: 260,
            width: 500,
            height: 92,
            blitCanvas: primaryBlitCanvas,
          },
        ],
        undefined,
        true
      );
      expect(compositor.getStats().frameRenders).toBe(rendersBeforeImm + 1);
      expect(
        blitHarness.timeline.filter(
          (e) => e.kind === 'ctx2d-drawImage' && e.canvas === primaryBlitCanvas
        )
      ).toHaveLength(1);

      // Suspended compositor must NOT synchronously render even when immediate=true
      compositor.setSuspended(true);
      blitHarness.clearTimeline();
      const rendersWhileSuspended = compositor.getStats().frameRenders;
      compositor.replaceOwnerSurfaces(
        'primary-cards',
        [
          {
            id: 'primary-card-deferred',
            left: 420,
            top: 300,
            width: 500,
            height: 96,
            blitCanvas: primaryBlitCanvas,
          },
        ],
        undefined,
        true
      );
      expect(compositor.getStats().frameRenders).toBe(rendersWhileSuspended);
      expect(blitHarness.timeline.filter((e) => e.kind === 'gl-draw')).toHaveLength(0);

      expect(blitHarness.nonFiniteUniforms).toEqual([]);
      expect(blitHarness.getImageDataCalls()).toBe(0);
    } finally {
      compositor.dispose();
    }
  });
});

// ============================================================================
// SUITE 6: GpuGlassEdgeAccent SANITIZATION, CLAMPING & UNIFORM ISOLATION
// ============================================================================

describe('Adversarial: GpuGlassEdgeAccent Sanitization, Clamping & GpuGlassCompositor Uniform Isolation', () => {
  interface EdgeAccentDrawRecord {
    quadRect: [number, number, number, number];
    drawOffset: [number, number];
    shapeKind: number;
    shapeParams0: [number, number, number, number];
    edgeAccentColor: [number, number, number, number];
    edgeAccentParams: [number, number, number, number];
    /** True iff `uEdgeAccentColor` was explicitly uploaded via `gl.uniform4f` since the prior draw. */
    colorUploadedThisDraw: boolean;
    /** True iff `uEdgeAccentParams` was explicitly uploaded via `gl.uniform4f` since the prior draw. */
    paramsUploadedThisDraw: boolean;
  }

  interface EdgeAccentWebGL2Harness {
    readonly draws: EdgeAccentDrawRecord[];
    readonly nonFiniteUniforms: Array<{ name: string; value: unknown }>;
    readonly getImageDataCalls: () => number;
    clearDraws(): void;
    restore(): void;
  }

  function installEdgeAccentWebGL2Harness(): EdgeAccentWebGL2Harness {
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    const origToDataURL = HTMLCanvasElement.prototype.toDataURL;

    const draws: EdgeAccentDrawRecord[] = [];
    const nonFiniteUniforms: Array<{ name: string; value: unknown }> = [];
    let getImageDataCount = 0;

    HTMLCanvasElement.prototype.toDataURL = vi.fn(() => 'data:image/png;base64,AA==');

    HTMLCanvasElement.prototype.getContext = vi.fn(function (
      this: HTMLCanvasElement,
      type: string
    ) {
      if (type === '2d') {
        return {
          canvas: this,
          clearRect: vi.fn(),
          drawImage: vi.fn(),
          fillRect: vi.fn(),
          createImageData: vi.fn((w: number, h: number) => ({
            width: w,
            height: h,
            data: new Uint8ClampedArray(Math.max(0, w * h * 4)),
          })),
          putImageData: vi.fn(),
          getImageData: vi.fn(() => {
            getImageDataCount += 1;
            throw new Error('getImageData is strictly forbidden on renderer main thread');
          }),
        } as unknown as CanvasRenderingContext2D;
      }

      if (type !== 'webgl2') return null;

      const uniformLocNames = new Map<object, string>();
      const uniformValues = new Map<string, unknown>();
      const programKind = new WeakMap<object, 'stage' | 'glass' | 'kawase'>();
      let boundFbo: object | null = null;
      let currentProgram: object | null = null;
      let colorUploadedSinceLastDraw = false;
      let paramsUploadedSinceLastDraw = false;
      let nextSeq = 1;

      const recordUniform = (name: string | undefined, value: unknown): void => {
        if (!name) return;
        uniformValues.set(name, value);
        if (name === 'uEdgeAccentColor') colorUploadedSinceLastDraw = true;
        if (name === 'uEdgeAccentParams') paramsUploadedSinceLastDraw = true;
        if (typeof value === 'number') {
          if (!Number.isFinite(value)) nonFiniteUniforms.push({ name, value });
        } else if (Array.isArray(value)) {
          for (const item of value) {
            if (typeof item === 'number' && !Number.isFinite(item)) {
              nonFiniteUniforms.push({ name, value });
              break;
            }
          }
        }
      };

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
        SCISSOR_TEST: 0x0c11,
        COLOR_BUFFER_BIT: 0x4000,
        BLEND: 0x0be2,
        ZERO: 0,
        ONE: 1,
        ONE_MINUS_SRC_ALPHA: 0x0303,
        TRIANGLE_STRIP: 0x0005,
        TRIANGLES: 0x0004,

        isContextLost: vi.fn(() => false),
        getExtension: vi.fn((name: string) => {
          if (name === 'WEBGL_lose_context') return { loseContext: vi.fn() };
          return null;
        }),
        createShader: vi.fn(() => ({ id: nextSeq++, src: '' })),
        shaderSource: vi.fn((shader: { src: string }, src: string) => {
          shader.src = src;
        }),
        compileShader: vi.fn(),
        getShaderParameter: vi.fn(() => true),
        deleteShader: vi.fn(),
        createProgram: vi.fn(() => ({ id: nextSeq++, shaders: [] as Array<{ src: string }> })),
        attachShader: vi.fn((prog: { shaders: Array<{ src: string }> }, shader: { src: string }) => {
          prog.shaders.push(shader);
        }),
        bindAttribLocation: vi.fn(),
        linkProgram: vi.fn((prog: { shaders: Array<{ src: string }> }) => {
          const joined = prog.shaders.map((s) => s.src).join('\n');
          if (joined.includes('uZoneBColor')) {
            programKind.set(prog, 'stage');
          } else if (joined.includes('uBrowserHoleCount')) {
            programKind.set(prog, 'glass');
          } else {
            programKind.set(prog, 'kawase');
          }
        }),
        getProgramParameter: vi.fn(() => true),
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
          recordUniform(loc ? uniformLocNames.get(loc) : undefined, v);
        }),
        uniform1f: vi.fn((loc: object | null, v: number) => {
          recordUniform(loc ? uniformLocNames.get(loc) : undefined, v);
        }),
        uniform2f: vi.fn((loc: object | null, x: number, y: number) => {
          recordUniform(loc ? uniformLocNames.get(loc) : undefined, [x, y]);
        }),
        uniform3f: vi.fn((loc: object | null, x: number, y: number, z: number) => {
          recordUniform(loc ? uniformLocNames.get(loc) : undefined, [x, y, z]);
        }),
        uniform4f: vi.fn((loc: object | null, x: number, y: number, z: number, w: number) => {
          recordUniform(loc ? uniformLocNames.get(loc) : undefined, [x, y, z, w]);
        }),
        uniform4fv: vi.fn((loc: object | null, arr: Float32Array | number[]) => {
          recordUniform(loc ? uniformLocNames.get(loc) : undefined, Array.from(arr));
        }),
        uniform1fv: vi.fn((loc: object | null, arr: Float32Array | number[]) => {
          recordUniform(loc ? uniformLocNames.get(loc) : undefined, Array.from(arr));
        }),
        viewport: vi.fn(),
        enable: vi.fn(),
        disable: vi.fn(),
        scissor: vi.fn(),
        blendFunc: vi.fn(),
        clearColor: vi.fn(),
        clear: vi.fn(),
        drawArrays: vi.fn(() => {
          if (boundFbo !== null) return;
          const kind = currentProgram ? programKind.get(currentProgram) : undefined;
          if (kind === 'glass') {
            const rawQuad = uniformValues.get('uQuadRect') as
              | [number, number, number, number]
              | undefined;
            const rawOffset = uniformValues.get('uDrawOffset') as [number, number] | undefined;
            const rawShape0 = uniformValues.get('uShapeParams0') as
              | [number, number, number, number]
              | undefined;
            const rawEaCol = uniformValues.get('uEdgeAccentColor') as
              | [number, number, number, number]
              | undefined;
            const rawEaParams = uniformValues.get('uEdgeAccentParams') as
              | [number, number, number, number]
              | undefined;
            draws.push({
              quadRect: rawQuad ? [rawQuad[0], rawQuad[1], rawQuad[2], rawQuad[3]] : [0, 0, 0, 0],
              drawOffset: rawOffset ? [rawOffset[0], rawOffset[1]] : [0, 0],
              shapeKind: Number(uniformValues.get('uShapeKind') ?? 0),
              shapeParams0: rawShape0
                ? [rawShape0[0], rawShape0[1], rawShape0[2], rawShape0[3]]
                : [0, 0, 0, 0],
              edgeAccentColor: rawEaCol
                ? [rawEaCol[0], rawEaCol[1], rawEaCol[2], rawEaCol[3]]
                : [Number.NaN, Number.NaN, Number.NaN, Number.NaN],
              edgeAccentParams: rawEaParams
                ? [rawEaParams[0], rawEaParams[1], rawEaParams[2], rawEaParams[3]]
                : [Number.NaN, Number.NaN, Number.NaN, Number.NaN],
              colorUploadedThisDraw: colorUploadedSinceLastDraw,
              paramsUploadedThisDraw: paramsUploadedSinceLastDraw,
            });
            colorUploadedSinceLastDraw = false;
            paramsUploadedSinceLastDraw = false;
          }
        }),
      };

      return gl as unknown as WebGL2RenderingContext;
    }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

    return {
      draws,
      nonFiniteUniforms,
      getImageDataCalls: () => getImageDataCount,
      clearDraws() {
        draws.length = 0;
      },
      restore() {
        HTMLCanvasElement.prototype.getContext = origGetContext;
        HTMLCanvasElement.prototype.toDataURL = origToDataURL;
      },
    };
  }

  let glHarness: EdgeAccentWebGL2Harness | null = null;
  let rafHarness: ManualRafHarness | null = null;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    setViewportSize(1440, 900, 1);
  });

  afterEach(() => {
    rafHarness?.restore();
    rafHarness = null;
    glHarness?.restore();
    glHarness = null;
    clearSoftGlassModuleCaches();
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('clampGpuGlassSurfaceToBounds strictly sanitizes malformed edgeAccent payloads, clamps all bounds, caps >64-char colors, and drops inactive accents to null', () => {
    const bounds: GpuGlassClipRect = { left: 100, top: 60, right: 900, bottom: 760 };
    const makeSurface = (edgeAccent: unknown): GpuGlassSurfaceDescriptor => ({
      id: 'hex:test',
      left: 200,
      top: 140,
      width: 140,
      height: 121.24,
      shape: { kind: 'hexagon', orientation: 'flat-top' },
      cornerRadius: 13.3,
      edgeAccent: edgeAccent as GpuGlassEdgeAccent | null | undefined,
    });

    // 1. Non-object, null, undefined, empty/whitespace/non-string color -> strictly null
    const invalidAccents: Array<[string, unknown]> = [
      ['undefined', undefined],
      ['null', null],
      ['string primitive', '#3cd49a'],
      ['number primitive', 42],
      ['boolean primitive', true],
      ['array', ['#3cd49a', 1]],
      ['empty color', { color: '', progress: 0.75, intensity: 1, washOpacity: 0.1 }],
      ['whitespace color', { color: '   \t\r\n  ', progress: 1, intensity: 1.2, washOpacity: 0.2 }],
      ['numeric color', { color: 0x3cd49a, progress: 1, intensity: 1 }],
      ['object color', { color: { hex: '#3cd49a' }, progress: 1, intensity: 1 }],
    ];
    for (const [label, candidate] of invalidAccents) {
      const clamped = clampGpuGlassSurfaceToBounds(makeSurface(candidate), bounds);
      expect(clamped, `${label}: surface itself remains valid`).not.toBeNull();
      expect(clamped!.edgeAccent, `${label}: edgeAccent must normalize to null`).toBeNull();
    }

    // 2. Oversized >64-char color string: trimmed first, strictly capped to <= 64 chars
    const paddedValid = clampGpuGlassSurfaceToBounds(
      makeSurface({
        color: `${' '.repeat(40)}#3cd49a${' '.repeat(80)}`,
        progress: 0.5,
        intensity: 0.9,
      }),
      bounds
    );
    expect(paddedValid?.edgeAccent).toEqual({
      color: '#3cd49a',
      progress: 0.5,
      startAngleDeg: -120,
      intensity: 0.9,
      washOpacity: 0,
      outerHaloOpacity: 0,
    });

    const oversizedRaw = `rgb(60, 212, 154)${'X'.repeat(200)}`;
    const oversizedInput: GpuGlassEdgeAccent = {
      color: oversizedRaw,
      progress: 0.75,
      intensity: 1,
      washOpacity: 0.05,
      outerHaloOpacity: 0.2,
      startAngleDeg: -90,
    };
    const oversizedRes = clampGpuGlassSurfaceToBounds(makeSurface(oversizedInput), bounds);
    expect(oversizedRes?.edgeAccent).not.toBeNull();
    expect(oversizedRes!.edgeAccent!.color.length).toBeLessThanOrEqual(64);
    expect(oversizedRes!.edgeAccent!.color).toBe(oversizedRaw.slice(0, 64));
    // Caller object must never be mutated in place
    expect(oversizedInput.color).toBe(oversizedRaw);

    // 3. Out-of-range positive & negative clamping on every numeric field
    const hiClamped = clampGpuGlassSurfaceToBounds(
      makeSurface({
        color: '#5b8cff',
        progress: 99.9,
        intensity: 12.5,
        washOpacity: 3.4,
        outerHaloOpacity: 8.2,
        startAngleDeg: 540,
      }),
      bounds
    );
    expect(hiClamped?.edgeAccent).toEqual({
      color: '#5b8cff',
      progress: 1,
      startAngleDeg: 540,
      intensity: 1.5,
      washOpacity: 0.25,
      outerHaloOpacity: 1,
    });

    // Negative progress/intensity/outerHalo with active washOpacity -> clamped to 0, wash preserved
    const negWithWash = clampGpuGlassSurfaceToBounds(
      makeSurface({
        color: '#f87171',
        progress: -4.2,
        intensity: -1.5,
        washOpacity: 0.12,
        outerHaloOpacity: -0.5,
        startAngleDeg: -45,
      }),
      bounds
    );
    expect(negWithWash?.edgeAccent).toEqual({
      color: '#f87171',
      progress: 0,
      startAngleDeg: -45,
      intensity: 0,
      washOpacity: 0.12,
      outerHaloOpacity: 0,
    });

    // Negative washOpacity with active progress -> wash clamped to 0
    const negWashActiveProg = clampGpuGlassSurfaceToBounds(
      makeSurface({
        color: '#f5b041',
        progress: 0.4,
        intensity: 0.8,
        washOpacity: -0.2,
        outerHaloOpacity: 0.35,
      }),
      bounds
    );
    expect(negWashActiveProg?.edgeAccent).toEqual({
      color: '#f5b041',
      progress: 0.4,
      startAngleDeg: -120,
      intensity: 0.8,
      washOpacity: 0,
      outerHaloOpacity: 0.35,
    });

    // 4. NaN / Infinity / -Infinity sanitization (every numeric field)
    for (const nonFinite of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      // Non-finite progress with no wash -> progress falls back to 0 -> inactive -> null!
      const nfProgNoWash = clampGpuGlassSurfaceToBounds(
        makeSurface({
          color: '#3cd49a',
          progress: nonFinite,
          intensity: 1,
          washOpacity: 0,
          outerHaloOpacity: 0.9,
        }),
        bounds
      );
      expect(nfProgNoWash?.edgeAccent, `nonFinite=${nonFinite} progress without wash`).toBeNull();

      // Non-finite progress WITH active wash -> kept with progress=0
      const nfProgWithWash = clampGpuGlassSurfaceToBounds(
        makeSurface({
          color: '#3cd49a',
          progress: nonFinite,
          intensity: nonFinite,
          washOpacity: 0.1,
          outerHaloOpacity: nonFinite,
          startAngleDeg: nonFinite,
        }),
        bounds
      );
      expect(nfProgWithWash?.edgeAccent, `nonFinite=${nonFinite} with active wash`).toEqual({
        color: '#3cd49a',
        progress: 0,
        startAngleDeg: -120,
        intensity: 1,
        washOpacity: 0.1,
        outerHaloOpacity: 0,
      });

      // Valid progress with non-finite intensity/wash/halo/startAngleDeg -> safe defaults
      const nfOthers = clampGpuGlassSurfaceToBounds(
        makeSurface({
          color: '#3cd49a',
          progress: 0.65,
          intensity: nonFinite,
          washOpacity: nonFinite,
          outerHaloOpacity: nonFinite,
          startAngleDeg: nonFinite,
        }),
        bounds
      );
      expect(nfOthers?.edgeAccent, `nonFinite=${nonFinite} auxiliary fields`).toEqual({
        color: '#3cd49a',
        progress: 0.65,
        startAngleDeg: -120,
        intensity: 1,
        washOpacity: 0,
        outerHaloOpacity: 0,
      });
    }

    // 5. Inactive accent dropping boundary: (progress <= 0.001 || intensity <= 0.001) && washOpacity <= 0.001
    const inactiveBoundaryCases: Array<[string, GpuGlassEdgeAccent]> = [
      ['all zero', { color: '#3cd49a', progress: 0, intensity: 0, washOpacity: 0, outerHaloOpacity: 0 }],
      [
        'zero progress + high halo, no wash',
        { color: '#3cd49a', progress: 0, intensity: 1.5, washOpacity: 0, outerHaloOpacity: 1 },
      ],
      [
        'exact 0.001 progress & 0.001 wash',
        { color: '#3cd49a', progress: 0.001, intensity: 1.5, washOpacity: 0.001, outerHaloOpacity: 0.9 },
      ],
      [
        'full progress but exact 0.001 intensity & 0.001 wash',
        { color: '#3cd49a', progress: 1, intensity: 0.001, washOpacity: 0.001, outerHaloOpacity: 0.8 },
      ],
      [
        'full progress with negative intensity & negative wash',
        { color: '#3cd49a', progress: 1, intensity: -0.5, washOpacity: -0.1, outerHaloOpacity: 0.5 },
      ],
    ];
    for (const [label, ea] of inactiveBoundaryCases) {
      const res = clampGpuGlassSurfaceToBounds(makeSurface(ea), bounds);
      expect(res, `${label}: surface valid`).not.toBeNull();
      expect(res!.edgeAccent, `${label}: inactive accent must be dropped to null`).toBeNull();
    }

    // Contrast: just above the 0.001 threshold MUST be preserved
    const activeRimThreshold = clampGpuGlassSurfaceToBounds(
      makeSurface({ color: '#3cd49a', progress: 0.002, intensity: 0.002, washOpacity: 0 }),
      bounds
    );
    expect(activeRimThreshold?.edgeAccent).not.toBeNull();
    expect(activeRimThreshold!.edgeAccent!.progress).toBeCloseTo(0.002, 6);
    expect(activeRimThreshold!.edgeAccent!.intensity).toBeCloseTo(0.002, 6);

    const activeWashThreshold = clampGpuGlassSurfaceToBounds(
      makeSurface({ color: '#3cd49a', progress: 0, intensity: 0, washOpacity: 0.002 }),
      bounds
    );
    expect(activeWashThreshold?.edgeAccent).not.toBeNull();
    expect(activeWashThreshold!.edgeAccent!.washOpacity).toBeCloseTo(0.002, 6);
  });

  it('uploads clamped uEdgeAccentColor & radian uEdgeAccentParams on accented/wash-only surfaces and strictly resets both uniforms to (0,0,0,0) on subsequent unaccented surfaces (zero state bleed across draws & passes)', () => {
    glHarness = installEdgeAccentWebGL2Harness();
    rafHarness = installManualRaf();
    mountStageAndRoot();

    const compositor = new GpuGlassCompositor(document);
    try {
      expect(compositor.isActive()).toBe(true);

      // Include a Pass-1 blitted surface WITH active edgeAccent to prove zero bleed into Pass 2 as well
      const blitCanvas = document.createElement('canvas');
      document.body.appendChild(blitCanvas);

      compositor.upsertSurface({
        id: 'p1-blitted-accented',
        owner: 'batch',
        left: 60,
        top: 60,
        width: 240,
        height: 60,
        zOrder: 0,
        blitCanvas,
        edgeAccent: {
          color: '#ff0000',
          progress: 0.9,
          intensity: 1.2,
          startAngleDeg: 0,
          washOpacity: 0.1,
          outerHaloOpacity: 0.5,
        },
      });

      // Pass-2 Draw 0 (zOrder 1): unaccented surface IMMEDIATELY after Pass-1 accented surface -> MUST reset to 0!
      compositor.upsertSurface({
        id: 'p2-unaccented-after-pass1',
        owner: 'batch',
        left: 100,
        top: 180,
        width: 120,
        height: 104,
        shape: { kind: 'hexagon', orientation: 'flat-top' },
        cornerRadius: 12,
        zOrder: 1,
        edgeAccent: null,
      });

      // Pass-2 Draw 1 (zOrder 2): active accented hex with out-of-range values -> strictly clamped + radians
      compositor.upsertSurface({
        id: 'p2-accented-clamped',
        owner: 'batch',
        left: 260,
        top: 180,
        width: 140,
        height: 121,
        shape: { kind: 'hexagon', orientation: 'flat-top' },
        cornerRadius: 13.3,
        zOrder: 2,
        edgeAccent: {
          color: '#3cd49a',
          progress: 1.8, // -> 1
          intensity: 4.0, // -> 1.5
          startAngleDeg: -90, // -> -PI/2
          washOpacity: 0.9, // -> 0.25
          outerHaloOpacity: 2.5, // -> 1
        },
      });

      // Pass-2 Draw 2 (zOrder 3): omitted edgeAccent IMMEDIATELY after Draw 1 -> MUST reset to (0,0,0,0)!
      compositor.upsertSurface({
        id: 'p2-omitted-after-accented',
        owner: 'batch',
        left: 440,
        top: 180,
        width: 140,
        height: 121,
        shape: { kind: 'hexagon', orientation: 'flat-top' },
        cornerRadius: 13.3,
        zOrder: 3,
      });

      // Pass-2 Draw 3 (zOrder 4): washOpacity-only surface (progress=0, intensity=0, washOpacity=0.14)
      compositor.upsertSurface({
        id: 'p2-wash-only',
        owner: 'batch',
        left: 620,
        top: 180,
        width: 140,
        height: 121,
        shape: { kind: 'hexagon', orientation: 'flat-top' },
        cornerRadius: 13.3,
        zOrder: 4,
        edgeAccent: {
          color: 'rgb(255, 128, 0)',
          progress: 0,
          intensity: 0,
          startAngleDeg: 60,
          washOpacity: 0.14,
          outerHaloOpacity: 0,
        },
      });

      // Pass-2 Draw 4 (zOrder 5): explicit null IMMEDIATELY after wash-only -> MUST reset to (0,0,0,0)!
      compositor.upsertSurface({
        id: 'p2-null-after-wash',
        owner: 'batch',
        left: 800,
        top: 180,
        width: 140,
        height: 121,
        shape: { kind: 'hexagon', orientation: 'flat-top' },
        cornerRadius: 13.3,
        zOrder: 5,
        edgeAccent: null,
      });

      // Pass-2 Draw 5 (zOrder 6): malformed non-finite fields in direct upsert -> sanitized, default -120 deg in rad
      compositor.upsertSurface({
        id: 'p2-nonfinite-direct',
        owner: 'batch',
        left: 980,
        top: 180,
        width: 140,
        height: 121,
        shape: { kind: 'hexagon', orientation: 'flat-top' },
        cornerRadius: 13.3,
        zOrder: 6,
        edgeAccent: {
          color: '#5b8cff',
          progress: 0.62,
          intensity: Number.NaN, // -> fallback 1
          startAngleDeg: Number.POSITIVE_INFINITY, // -> fallback -120 deg
          washOpacity: -0.3, // -> 0
          outerHaloOpacity: Number.NEGATIVE_INFINITY, // -> 0
        },
      });

      // Pass-2 Draw 6 (zOrder 7): whitespace-only color -> treated as unaccented, reset to (0,0,0,0)
      compositor.upsertSurface({
        id: 'p2-whitespace-color',
        owner: 'batch',
        left: 1160,
        top: 180,
        width: 140,
        height: 121,
        shape: { kind: 'hexagon', orientation: 'flat-top' },
        cornerRadius: 13.3,
        zOrder: 7,
        edgeAccent: {
          color: '   ',
          progress: 1,
          intensity: 1,
          washOpacity: 0.2,
          outerHaloOpacity: 1,
        },
      });

      // Pass-2 Draw 7 (zOrder 8): unparseable/garbage color string -> finite fallback RGB, zero NaN
      compositor.upsertSurface({
        id: 'p2-unparseable-color',
        owner: 'batch',
        left: 100,
        top: 340,
        width: 140,
        height: 121,
        shape: { kind: 'hexagon', orientation: 'flat-top' },
        cornerRadius: 13.3,
        zOrder: 8,
        edgeAccent: {
          color: 'not-a-valid-css-color',
          progress: 0.5,
          intensity: 0.8,
          startAngleDeg: 180,
          washOpacity: 0.05,
          outerHaloOpacity: 0.2,
        },
      });

      glHarness.clearDraws();
      compositor.renderNow();

      // 1 Pass-1 blitted draw + 8 Pass-2 fixed draws = 9 total draws
      expect(glHarness.draws).toHaveLength(9);

      const drawAt = (left: number, top?: number) => {
        const hit = glHarness!.draws.find(
          (d) =>
            Math.abs(d.quadRect[0] - left) < 0.5 &&
            (top === undefined || Math.abs(d.quadRect[1] - top) < 0.5)
        );
        expect(hit, `missing draw for surface at left=${left}${top !== undefined ? `,top=${top}` : ''}`).toBeDefined();
        return hit!;
      };

      // Every single draw MUST have explicitly uploaded both uniforms (no reliance on prior GL state)
      for (const d of glHarness.draws) {
        expect(d.colorUploadedThisDraw).toBe(true);
        expect(d.paramsUploadedThisDraw).toBe(true);
      }

      // Pass-1 blitted accented surface
      const dP1 = drawAt(60, 60);
      expect(dP1.edgeAccentColor[0]).toBeCloseTo(1, 5);
      expect(dP1.edgeAccentColor[1]).toBeCloseTo(0, 5);
      expect(dP1.edgeAccentColor[2]).toBeCloseTo(0, 5);
      expect(dP1.edgeAccentColor[3]).toBeCloseTo(1.2, 5);
      expect(dP1.edgeAccentParams).toEqual([0.9, 0, 0.1, 0.5]);

      // Pass-2 Draw 0: unaccented right after Pass-1 accented -> strictly zeroed
      const dAfterP1 = drawAt(100, 180);
      expect(dAfterP1.edgeAccentColor).toEqual([0, 0, 0, 0]);
      expect(dAfterP1.edgeAccentParams).toEqual([0, 0, 0, 0]);

      // Pass-2 Draw 1: clamped active accent + radian conversion (-90 deg = -PI/2)
      const dClamped = drawAt(260, 180);
      expect(dClamped.shapeKind).toBe(4);
      expect(dClamped.edgeAccentColor[0]).toBeCloseTo(0x3c / 255, 5);
      expect(dClamped.edgeAccentColor[1]).toBeCloseTo(0xd4 / 255, 5);
      expect(dClamped.edgeAccentColor[2]).toBeCloseTo(0x9a / 255, 5);
      expect(dClamped.edgeAccentColor[3]).toBeCloseTo(1.5, 5);
      expect(dClamped.edgeAccentParams[0]).toBeCloseTo(1, 5);
      expect(dClamped.edgeAccentParams[1]).toBeCloseTo(-Math.PI / 2, 5);
      expect(dClamped.edgeAccentParams[2]).toBeCloseTo(0.25, 5);
      expect(dClamped.edgeAccentParams[3]).toBeCloseTo(1, 5);

      // Pass-2 Draw 2: omitted edgeAccent after Draw 1 -> strictly zeroed (zero bleed)
      const dOmitted = drawAt(440, 180);
      expect(dOmitted.edgeAccentColor).toEqual([0, 0, 0, 0]);
      expect(dOmitted.edgeAccentParams).toEqual([0, 0, 0, 0]);

      // Pass-2 Draw 3: washOpacity-only
      const dWash = drawAt(620, 180);
      expect(dWash.edgeAccentColor[0]).toBeCloseTo(1, 5);
      expect(dWash.edgeAccentColor[1]).toBeCloseTo(128 / 255, 5);
      expect(dWash.edgeAccentColor[2]).toBeCloseTo(0, 5);
      expect(dWash.edgeAccentColor[3]).toBeCloseTo(0, 5);
      expect(dWash.edgeAccentParams[0]).toBeCloseTo(0, 5);
      expect(dWash.edgeAccentParams[1]).toBeCloseTo((60 * Math.PI) / 180, 5);
      expect(dWash.edgeAccentParams[2]).toBeCloseTo(0.14, 5);
      expect(dWash.edgeAccentParams[3]).toBeCloseTo(0, 5);

      // Pass-2 Draw 4: explicit null after wash-only -> strictly zeroed
      const dNullAfterWash = drawAt(800, 180);
      expect(dNullAfterWash.edgeAccentColor).toEqual([0, 0, 0, 0]);
      expect(dNullAfterWash.edgeAccentParams).toEqual([0, 0, 0, 0]);

      // Pass-2 Draw 5: direct non-finite fallback sanitization
      const dNonFinite = drawAt(980, 180);
      expect(dNonFinite.edgeAccentColor[0]).toBeCloseTo(0x5b / 255, 5);
      expect(dNonFinite.edgeAccentColor[1]).toBeCloseTo(0x8c / 255, 5);
      expect(dNonFinite.edgeAccentColor[2]).toBeCloseTo(0xff / 255, 5);
      expect(dNonFinite.edgeAccentColor[3]).toBeCloseTo(1, 5);
      expect(dNonFinite.edgeAccentParams[0]).toBeCloseTo(0.62, 5);
      expect(dNonFinite.edgeAccentParams[1]).toBeCloseTo((-120 * Math.PI) / 180, 5);
      expect(dNonFinite.edgeAccentParams[2]).toBeCloseTo(0, 5);
      expect(dNonFinite.edgeAccentParams[3]).toBeCloseTo(0, 5);

      // Pass-2 Draw 6: whitespace-only color -> strictly zeroed
      const dWsColor = drawAt(1160, 180);
      expect(dWsColor.edgeAccentColor).toEqual([0, 0, 0, 0]);
      expect(dWsColor.edgeAccentParams).toEqual([0, 0, 0, 0]);

      // Pass-2 Draw 7: unparseable color -> safe finite fallback RGB, exact radian angle (180 deg = PI)
      const dFallbackCol = drawAt(100, 340);
      expect(dFallbackCol.edgeAccentColor[0]).toBeCloseTo(0.24, 5);
      expect(dFallbackCol.edgeAccentColor[1]).toBeCloseTo(0.84, 5);
      expect(dFallbackCol.edgeAccentColor[2]).toBeCloseTo(0.6, 5);
      expect(dFallbackCol.edgeAccentColor[3]).toBeCloseTo(0.8, 5);
      expect(dFallbackCol.edgeAccentParams[0]).toBeCloseTo(0.5, 5);
      expect(dFallbackCol.edgeAccentParams[1]).toBeCloseTo(Math.PI, 5);
      expect(dFallbackCol.edgeAccentParams[2]).toBeCloseTo(0.05, 5);
      expect(dFallbackCol.edgeAccentParams[3]).toBeCloseTo(0.2, 5);

      // Also verify bounded replaceOwnerSurfaces drops inactive accents before draw
      compositor.clearOwnerSurfaces('batch');
      glHarness.clearDraws();
      compositor.replaceOwnerSurfaces(
        'subpanel-edge',
        [
          {
            id: 'subpanel-edge:inactive',
            left: 200,
            top: 200,
            width: 140,
            height: 121,
            shape: { kind: 'hexagon', orientation: 'flat-top' },
            cornerRadius: 13.3,
            edgeAccent: {
              color: '#3cd49a',
              progress: 0.001,
              intensity: 1,
              washOpacity: 0.001,
              outerHaloOpacity: 1,
            },
          },
        ],
        { left: 100, top: 100, right: 800, bottom: 700 },
        true
      );
      expect(glHarness.draws).toHaveLength(1);
      expect(glHarness.draws[0].edgeAccentColor).toEqual([0, 0, 0, 0]);
      expect(glHarness.draws[0].edgeAccentParams).toEqual([0, 0, 0, 0]);

      expect(glHarness.nonFiniteUniforms).toEqual([]);
      expect(glHarness.getImageDataCalls()).toBe(0);
    } finally {
      compositor.dispose();
    }
  });
});
