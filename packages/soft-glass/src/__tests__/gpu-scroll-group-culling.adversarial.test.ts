import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GPU_GLASS_CANVAS_ID,
  GpuGlassCompositor,
  STAGE_ELEMENT_ID,
  STAGE_FRAME_EVENT,
  SoftGlassEngine,
  clearSoftGlassModuleCaches,
  type GpuGlassSurfaceDescriptor,
  type GpuScrollGroupUpdateOptions,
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

interface ManualRafHarness {
  readonly requestCount: () => number;
  readonly cancelCount: () => number;
  readonly pendingCount: () => number;
  resetCounts(): void;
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
    resetCounts() {
      requests = 0;
      cancels = 0;
    },
    flushNext(ts?: number): boolean {
      const first = queue.entries().next();
      if (first.done) return false;
      const [id, cb] = first.value;
      queue.delete(id);
      now = ts ?? now + 16;
      cb(now);
      return true;
    },
    flushAll(maxSteps = 64, stepMs = 16): number {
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

interface GlassDrawRecord {
  quadRect: [number, number, number, number];
  drawOffset: [number, number];
  clipRect: [number, number, number, number];
  edgeFade: [number, number];
  shapeKind: number;
  surfaceOpacity: number;
  intensity: number;
}

interface MockWebGL2And2DOptions {
  returnNull2dFor?: (canvas: HTMLCanvasElement) => boolean;
}

interface MockWebGL2And2DHarness {
  readonly glClearsTotal: () => number;
  readonly glDefaultClears: () => number;
  readonly glDrawArraysTotal: () => number;
  readonly glGlassDraws: GlassDrawRecord[];
  readonly totalDrawImageCalls: () => number;
  readonly getCanvasDrawImageCount: (canvas: HTMLCanvasElement) => number;
  readonly getImageDataCalls: () => number;
  readonly nonFiniteUniforms: Array<{ name: string; value: unknown }>;
  setContextLost(lost: boolean): void;
  resetCounters(): void;
  restore(): void;
}

function installMockWebGL2And2D(opts: MockWebGL2And2DOptions = {}): MockWebGL2And2DHarness {
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  const origToDataURL = HTMLCanvasElement.prototype.toDataURL;

  let glClearsTotal = 0;
  let glDefaultClears = 0;
  let glDrawArraysTotal = 0;
  let totalDrawImageCalls = 0;
  let getImageDataCalls = 0;
  let contextLost = false;

  const glGlassDraws: GlassDrawRecord[] = [];
  const nonFiniteUniforms: Array<{ name: string; value: unknown }> = [];
  const drawImageByCanvas = new WeakMap<HTMLCanvasElement, number>();
  const ctx2dByCanvas = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();
  const glByCanvas = new WeakMap<HTMLCanvasElement, WebGL2RenderingContext>();

  HTMLCanvasElement.prototype.toDataURL = vi.fn(() => 'data:image/png;base64,AA==');

  HTMLCanvasElement.prototype.getContext = vi.fn(function (
    this: HTMLCanvasElement,
    type: string
  ) {
    if (type === '2d') {
      if (opts.returnNull2dFor?.(this)) {
        return null;
      }
      const existing = ctx2dByCanvas.get(this);
      if (existing) return existing;
      const canvasRef = this;
      const ctx2d = {
        canvas: canvasRef,
        globalCompositeOperation: 'source-over',
        clearRect: vi.fn(),
        fillRect: vi.fn(),
        drawImage: vi.fn(() => {
          totalDrawImageCalls += 1;
          drawImageByCanvas.set(canvasRef, (drawImageByCanvas.get(canvasRef) ?? 0) + 1);
        }),
        createImageData: vi.fn((w: number, h: number) => ({
          width: w,
          height: h,
          data: new Uint8ClampedArray(Math.max(0, w * h * 4)),
        })),
        putImageData: vi.fn(),
        getImageData: vi.fn(() => {
          getImageDataCalls += 1;
          return { width: 1, height: 1, data: new Uint8ClampedArray(4) };
        }),
      } as unknown as CanvasRenderingContext2D;
      ctx2dByCanvas.set(canvasRef, ctx2d);
      return ctx2d;
    }

    if (type !== 'webgl2') {
      return null;
    }

    const existingGl = glByCanvas.get(this);
    if (existingGl) return existingGl;

    const canvasRef = this;
    const uniformLocNames = new Map<object, string>();
    const uniformValues = new Map<string, unknown>();
    const programKind = new WeakMap<object, string>();
    let boundFbo: object | null = null;
    let currentProgram: object | null = null;
    let nextSeq = 1;

    const recordFinite = (name: string, vals: number[]) => {
      if (vals.some((v) => !Number.isFinite(v))) {
        nonFiniteUniforms.push({ name, value: vals });
      }
    };

    const loseContextExt = { loseContext: vi.fn() };
    const isGpuCompositorCanvas = () => canvasRef.id === GPU_GLASS_CANVAS_ID;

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
      ONE_MINUS_SRC_ALPHA: 0x0303,
      TRIANGLE_STRIP: 0x0005,
      TRIANGLES: 0x0004,
      MAX_TEXTURE_SIZE: 0x0d33,

      isContextLost: vi.fn(() => (isGpuCompositorCanvas() ? contextLost : false)),
      getExtension: vi.fn((name: string) => {
        if (name === 'WEBGL_lose_context') return loseContextExt;
        return null;
      }),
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
        else programKind.set(p, 'kawase');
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
      bindFramebuffer: vi.fn((_target: number, fbo: object | null) => {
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
        if (name) {
          uniformValues.set(name, v);
          recordFinite(name, [v]);
        }
      }),
      uniform1f: vi.fn((loc: object | null, v: number) => {
        const name = loc ? uniformLocNames.get(loc) : undefined;
        if (name) {
          uniformValues.set(name, v);
          recordFinite(name, [v]);
        }
      }),
      uniform2f: vi.fn((loc: object | null, x: number, y: number) => {
        const name = loc ? uniformLocNames.get(loc) : undefined;
        if (name) {
          uniformValues.set(name, [x, y]);
          recordFinite(name, [x, y]);
        }
      }),
      uniform3f: vi.fn((loc: object | null, x: number, y: number, z: number) => {
        const name = loc ? uniformLocNames.get(loc) : undefined;
        if (name) {
          uniformValues.set(name, [x, y, z]);
          recordFinite(name, [x, y, z]);
        }
      }),
      uniform4f: vi.fn((loc: object | null, x: number, y: number, z: number, w: number) => {
        const name = loc ? uniformLocNames.get(loc) : undefined;
        if (name) {
          uniformValues.set(name, [x, y, z, w]);
          recordFinite(name, [x, y, z, w]);
        }
      }),
      uniform4fv: vi.fn((loc: object | null, arr: Float32Array | number[]) => {
        const name = loc ? uniformLocNames.get(loc) : undefined;
        if (name) {
          const vals = Array.from(arr);
          uniformValues.set(name, vals);
          recordFinite(name, vals);
        }
      }),
      uniform1fv: vi.fn((loc: object | null, arr: Float32Array | number[]) => {
        const name = loc ? uniformLocNames.get(loc) : undefined;
        if (name) {
          const vals = Array.from(arr);
          uniformValues.set(name, vals);
          recordFinite(name, vals);
        }
      }),

      viewport: vi.fn(),
      enable: vi.fn(),
      disable: vi.fn(),
      scissor: vi.fn(),
      blendFunc: vi.fn(),
      blendFuncSeparate: vi.fn(),
      clearColor: vi.fn(),
      clear: vi.fn(() => {
        if (isGpuCompositorCanvas()) {
          glClearsTotal += 1;
          if (boundFbo === null) {
            glDefaultClears += 1;
          }
        }
      }),
      drawArrays: vi.fn(() => {
        if (!isGpuCompositorCanvas()) return;
        glDrawArraysTotal += 1;
        if (boundFbo === null && currentProgram && programKind.get(currentProgram) === 'glass') {
          glGlassDraws.push({
            quadRect: (uniformValues.get('uQuadRect') as [number, number, number, number]) ?? [
              0, 0, 0, 0,
            ],
            drawOffset: (uniformValues.get('uDrawOffset') as [number, number]) ?? [0, 0],
            clipRect: (uniformValues.get('uClipRect') as [number, number, number, number]) ?? [
              0, 0, 0, 0,
            ],
            edgeFade: (uniformValues.get('uEdgeFade') as [number, number]) ?? [0, 0],
            shapeKind: Number(uniformValues.get('uShapeKind') ?? 0),
            surfaceOpacity: Number(uniformValues.get('uSurfaceOpacity') ?? 1),
            intensity: Number(uniformValues.get('uIntensity') ?? 0),
          });
        }
      }),
    };

    const typedGl = gl as unknown as WebGL2RenderingContext;
    glByCanvas.set(this, typedGl);
    return typedGl;
  }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

  return {
    glClearsTotal: () => glClearsTotal,
    glDefaultClears: () => glDefaultClears,
    glDrawArraysTotal: () => glDrawArraysTotal,
    glGlassDraws,
    totalDrawImageCalls: () => totalDrawImageCalls,
    getCanvasDrawImageCount: (canvas) => drawImageByCanvas.get(canvas) ?? 0,
    getImageDataCalls: () => getImageDataCalls,
    nonFiniteUniforms,
    setContextLost(lost: boolean) {
      contextLost = lost;
    },
    resetCounters() {
      glClearsTotal = 0;
      glDefaultClears = 0;
      glDrawArraysTotal = 0;
      totalDrawImageCalls = 0;
      glGlassDraws.length = 0;
      nonFiniteUniforms.length = 0;
    },
    restore() {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      HTMLCanvasElement.prototype.toDataURL = origToDataURL;
    },
  };
}

function mountStageAndRoot(): { stage: HTMLDivElement; root: HTMLDivElement } {
  const stage = document.createElement('div');
  stage.id = STAGE_ELEMENT_ID;
  stage.setAttribute('data-apogee-stage-kind', 'aurora-ripple');
  stage.setAttribute('data-apogee-stage-opacity', '1');
  const stageCanvas = document.createElement('canvas');
  stageCanvas.width = 1440;
  stageCanvas.height = 900;
  stage.appendChild(stageCanvas);

  const root = document.createElement('div');
  root.id = 'root';
  document.body.append(stage, root);
  return { stage, root };
}

function makeRegionASurface(): GpuGlassSurfaceDescriptor {
  return {
    id: 'region-a',
    owner: 'primary',
    left: 0,
    top: 0,
    width: 1440,
    height: 900,
    shape: {
      kind: 'l-panel',
      orientation: 'top-left',
      armWidth: 316,
      armWidthPx: 316,
      armHeight: 46,
      innerCornerRadius: 12,
      openEdges: { top: true, right: true, bottom: true, left: true },
    },
    zOrder: 0,
  };
}

function mountBlitCanvas(parent: HTMLElement = document.body): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.setAttribute('data-apogee-gpu-glass-plate', '1');
  parent.appendChild(canvas);
  return canvas;
}

const DEFAULT_VP_CLIP = { left: 320, top: 46, right: 1400, bottom: 846 };

describe('GpuGlassCompositor.setScrollGroupState & SoftGlassEngine.setGpuScrollGroupState — culling, O(1) hide & deferBlitOnly (adversarial black-box)', () => {
  let raf: ManualRafHarness | null = null;
  let gpu: MockWebGL2And2DHarness | null = null;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    document.documentElement.removeAttribute('style');
    clearSoftGlassModuleCaches();
    setViewportSize(1440, 900, 1);
  });

  afterEach(() => {
    raf?.restore();
    raf = null;
    gpu?.restore();
    gpu = null;
    clearSoftGlassModuleCaches();
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  // ============================================================================
  // 2a. ZERO-GPU PURE-TEXT / OFF-OVERSCAN SCROLL SKIP
  // ============================================================================
  describe('2a. Zero-GPU pure-text / off-overscan scroll skip', () => {
    it('executes 0 WebGL2 clears, 0 draws, 0 ctx2d.drawImage, 0 frameRenders, and 0 rAF schedules when all blitted surfaces in groupId lie strictly outside ±240px overscan (even with Region A mounted)', () => {
      raf = installManualRaf();
      gpu = installMockWebGL2And2D();
      mountStageAndRoot();

      const comp = new GpuGlassCompositor(document);
      expect(comp.isActive()).toBe(true);

      const canvasAbove = mountBlitCanvas();
      const canvasBelow = mountBlitCanvas();

      // Mount fixed Region A + two blitted cards in conv-vp-1 placed strictly outside ±240px of clipRect [46, 846]
      // At offsetY = 1000:
      // - cardAbove: effTop = 100 - 1000 = -900, effBottom = -840 < 46 - 240 (-194)
      // - cardBelow: effTop = 2400 - 1000 = 1400 > 846 + 240 (1086)
      comp.upsertSurface(makeRegionASurface());
      comp.upsertSurface({
        id: 'card-above',
        owner: 'primary',
        left: 400,
        top: 100,
        width: 520,
        height: 60,
        clipRect: DEFAULT_VP_CLIP,
        scrollGroupId: 'conv-vp-1',
        blitCanvas: canvasAbove,
        zOrder: 10,
      });
      comp.upsertSurface({
        id: 'card-below',
        owner: 'primary',
        left: 400,
        top: 2400,
        width: 520,
        height: 60,
        clipRect: DEFAULT_VP_CLIP,
        scrollGroupId: 'conv-vp-1',
        blitCanvas: canvasBelow,
        zOrder: 11,
      });

      comp.setScrollGroupState('conv-vp-1', 1000, 28, 28);
      raf.flushAll();

      expect(canvasAbove.style.display).toBe('none');
      expect(canvasBelow.style.display).toBe('none');
      expect(comp.getStats().renderedSurfaces).toBe(1); // Region A only

      // Reset all counters and scroll continuously within the pure-text band where neither card enters ±240px
      const baselineFrameRenders = comp.getStats().frameRenders;
      gpu.resetCounters();
      raf.resetCounts();

      for (const offsetY of [1020, 1080, 1140, 1200, 1250]) {
        // Test both synchronous (omitted options) and deferBlitOnly: true
        comp.setScrollGroupState('conv-vp-1', offsetY, 28, 28);
        comp.setScrollGroupState('conv-vp-1', offsetY + 5, 28, 28, { deferBlitOnly: true });
      }

      expect(gpu.glClearsTotal()).toBe(0);
      expect(gpu.glDefaultClears()).toBe(0);
      expect(gpu.glDrawArraysTotal()).toBe(0);
      expect(gpu.totalDrawImageCalls()).toBe(0);
      expect(comp.getStats().frameRenders).toBe(baselineFrameRenders);
      expect(raf.requestCount()).toBe(0);
      expect(raf.pendingCount()).toBe(0);
      expect(document.getElementById(GPU_GLASS_CANVAS_ID)).not.toBeNull();
      expect(gpu.getImageDataCalls()).toBe(0);

      comp.dispose();
    });

    it('enforces ±240px overscan relative to viewport when clipRect is omitted, skipping strictly off-overscan surfaces while blitting inside overscan', () => {
      raf = installManualRaf();
      gpu = installMockWebGL2And2D();
      mountStageAndRoot();

      const comp = new GpuGlassCompositor(document);
      const blitCanvas = mountBlitCanvas();

      // Viewport is [0, 900]; card at unscrolled top = 2000, height = 80
      comp.upsertSurface(makeRegionASurface());
      comp.upsertSurface({
        id: 'vp-card',
        owner: 'primary',
        left: 420,
        top: 2000,
        width: 500,
        height: 80,
        scrollGroupId: 'vp-no-clip',
        blitCanvas,
      });
      raf.flushAll();

      const baseRenders = comp.getStats().frameRenders;
      gpu.resetCounters();
      raf.resetCounts();

      // Scroll from 0 -> 400 -> 600: effTop stays >= 1400 > 900 + 240 (1140)
      comp.setScrollGroupState('vp-no-clip', 400);
      comp.setScrollGroupState('vp-no-clip', 600, 0, 0, { deferBlitOnly: true });
      expect(gpu.glClearsTotal()).toBe(0);
      expect(gpu.glDrawArraysTotal()).toBe(0);
      expect(gpu.totalDrawImageCalls()).toBe(0);
      expect(comp.getStats().frameRenders).toBe(baseRenders);
      expect(raf.requestCount()).toBe(0);

      // Scroll to 920: effTop = 1080 <= 900 + 240 (1140) -> enters overscan -> MUST blit!
      comp.setScrollGroupState('vp-no-clip', 920);
      expect(blitCanvas.style.display).not.toBe('none');
      expect(gpu.getCanvasDrawImageCount(blitCanvas)).toBeGreaterThan(0);
      expect(comp.getStats().frameRenders).toBeGreaterThan(baseRenders);
      expect(gpu.getImageDataCalls()).toBe(0);

      comp.dispose();
    });

    it('skips GPU completely for sub-0.05px no-op deltas, edgeFade-only changes on off-overscan groups, and horizontally off-overscan surfaces', () => {
      raf = installManualRaf();
      gpu = installMockWebGL2And2D();
      mountStageAndRoot();

      const comp = new GpuGlassCompositor(document);
      const visCanvas = mountBlitCanvas();
      const offXCanvas = mountBlitCanvas();

      comp.upsertSurface(makeRegionASurface());
      comp.upsertSurface({
        id: 'vis-card',
        owner: 'primary',
        left: 420,
        top: 200,
        width: 500,
        height: 80,
        clipRect: DEFAULT_VP_CLIP,
        scrollGroupId: 'grp-noop',
        blitCanvas: visCanvas,
      });
      // Horizontally outside clipRect.right (1400) + 240 + 6 = 1646
      comp.upsertSurface({
        id: 'off-x-card',
        owner: 'primary',
        left: 1800,
        top: 200,
        width: 300,
        height: 80,
        clipRect: DEFAULT_VP_CLIP,
        scrollGroupId: 'grp-offx',
        blitCanvas: offXCanvas,
      });
      comp.setScrollGroupState('grp-noop', 50, 28, 28);
      raf.flushAll();

      const base = comp.getStats().frameRenders;
      gpu.resetCounters();
      raf.resetCounts();

      // Sub-0.05px delta with identical edgeFade -> 0 GPU work & 0 rAFs
      comp.setScrollGroupState('grp-noop', 50.02, 28, 28);
      comp.setScrollGroupState('grp-noop', 50.04, 28, 28, { deferBlitOnly: true });

      // Horizontally off-overscan group -> 0 GPU work & 0 rAFs
      comp.setScrollGroupState('grp-offx', 100, 0, 28);
      comp.setScrollGroupState('grp-offx', 100, 28, 28, { deferBlitOnly: true });

      expect(gpu.glClearsTotal()).toBe(0);
      expect(gpu.glDrawArraysTotal()).toBe(0);
      expect(gpu.totalDrawImageCalls()).toBe(0);
      expect(comp.getStats().frameRenders).toBe(base);
      expect(raf.requestCount()).toBe(0);

      // EdgeFade-only changes while vertically off-overscan -> 0 GPU work & 0 rAFs
      comp.setScrollGroupState('grp-noop', 1500, 28, 28);
      gpu.resetCounters();
      raf.resetCounts();
      const offBase = comp.getStats().frameRenders;
      comp.setScrollGroupState('grp-noop', 1500, 0, 28);
      comp.setScrollGroupState('grp-noop', 1500, 28, 0, { deferBlitOnly: true });
      expect(gpu.glClearsTotal()).toBe(0);
      expect(gpu.glDrawArraysTotal()).toBe(0);
      expect(comp.getStats().frameRenders).toBe(offBase);
      expect(raf.requestCount()).toBe(0);

      comp.dispose();
    });
  });

  // ============================================================================
  // 2b. O(1) EXITING BLIT HIDE WITHOUT PASS-2 REDRAW & 2c. RE-ENTRY
  // ============================================================================
  describe('2b & 2c. O(1) exiting blit hide without Pass-2 redraw and clean re-entry into overscan', () => {
    it('immediately hides exiting blitted canvases, decrements renderedSurfaces accurately, and performs 0 WebGL2 clears/draws (0 Pass-2 Region A redraw) when scrolling past top or bottom overscan', () => {
      raf = installManualRaf();
      gpu = installMockWebGL2And2D();
      mountStageAndRoot();

      const comp = new GpuGlassCompositor(document);
      const canvas1 = mountBlitCanvas();
      const canvas2 = mountBlitCanvas();

      comp.upsertSurface(makeRegionASurface());
      comp.upsertSurface({
        id: 'bubble-1',
        owner: 'primary',
        left: 420,
        top: 160,
        width: 480,
        height: 60,
        clipRect: DEFAULT_VP_CLIP,
        scrollGroupId: 'conv-vp-exit',
        blitCanvas: canvas1,
        zOrder: 10,
      });
      comp.upsertSurface({
        id: 'bubble-2',
        owner: 'primary',
        left: 420,
        top: 260,
        width: 480,
        height: 60,
        clipRect: DEFAULT_VP_CLIP,
        scrollGroupId: 'conv-vp-exit',
        blitCanvas: canvas2,
        zOrder: 11,
      });

      // Initial render: Region A + bubble-1 + bubble-2 are all rendered (3 surfaces)
      raf.flushAll();
      expect(canvas1.style.display).not.toBe('none');
      expect(canvas2.style.display).not.toBe('none');
      expect(comp.getStats().renderedSurfaces).toBe(3);

      // Exit past TOP overscan (clipTop - 240 = -194): at offsetY = 900, bubble-2 bottom = -580 < -194
      const rendersBeforeExit = comp.getStats().frameRenders;
      gpu.resetCounters();
      raf.resetCounts();

      comp.setScrollGroupState('conv-vp-exit', 900, 28, 28, { deferBlitOnly: true });

      expect(canvas1.style.display).toBe('none');
      expect(canvas2.style.display).toBe('none');
      expect(comp.getStats().renderedSurfaces).toBe(1); // Region A only
      expect(gpu.glClearsTotal()).toBe(0);
      expect(gpu.glDefaultClears()).toBe(0);
      expect(gpu.glDrawArraysTotal()).toBe(0);
      expect(gpu.totalDrawImageCalls()).toBe(0);
      expect(comp.getStats().frameRenders).toBe(rendersBeforeExit);
      expect(raf.requestCount()).toBe(0);

      // Subsequent off-overscan scrolls MUST NOT underflow renderedSurfaces or draw anything
      comp.setScrollGroupState('conv-vp-exit', 1100, 28, 28);
      comp.setScrollGroupState('conv-vp-exit', 1400, 28, 28, { deferBlitOnly: true });
      expect(comp.getStats().renderedSurfaces).toBe(1);
      expect(gpu.glClearsTotal()).toBe(0);
      expect(gpu.glDrawArraysTotal()).toBe(0);
      expect(raf.requestCount()).toBe(0);

      // 2c. Re-enter overscan synchronously (deferBlitOnly omitted): MUST immediately un-hide & blit
      comp.setScrollGroupState('conv-vp-exit', 0, 0, 28);
      expect(canvas1.style.display).not.toBe('none');
      expect(canvas2.style.display).not.toBe('none');
      expect(gpu.getCanvasDrawImageCount(canvas1)).toBeGreaterThan(0);
      expect(gpu.getCanvasDrawImageCount(canvas2)).toBeGreaterThan(0);
      expect(comp.getStats().renderedSurfaces).toBe(3);
      expect(comp.getStats().frameRenders).toBe(rendersBeforeExit + 1);

      // Exit past BOTTOM overscan (clipBottom + 240 = 1086): at offsetY = -1200, bubble-1 top = 1360 > 1086
      const rendersBeforeBottomExit = comp.getStats().frameRenders;
      gpu.resetCounters();
      raf.resetCounts();

      comp.setScrollGroupState('conv-vp-exit', -1200, 0, 0); // Even without deferBlitOnly!
      expect(canvas1.style.display).toBe('none');
      expect(canvas2.style.display).toBe('none');
      expect(comp.getStats().renderedSurfaces).toBe(1);
      expect(gpu.glClearsTotal()).toBe(0);
      expect(gpu.glDrawArraysTotal()).toBe(0);
      expect(gpu.totalDrawImageCalls()).toBe(0);
      expect(comp.getStats().frameRenders).toBe(rendersBeforeBottomExit);
      expect(raf.requestCount()).toBe(0);

      // Re-enter with deferBlitOnly: true -> deferred until rAF flush, then un-hidden & blitted
      comp.setScrollGroupState('conv-vp-exit', 0, 0, 28, { deferBlitOnly: true });
      expect(gpu.glDrawArraysTotal()).toBe(0);
      expect(raf.pendingCount()).toBe(1);
      raf.flushNext();
      expect(canvas1.style.display).not.toBe('none');
      expect(canvas2.style.display).not.toBe('none');
      expect(comp.getStats().renderedSurfaces).toBe(3);
      expect(comp.getStats().frameRenders).toBe(rendersBeforeBottomExit + 1);
      expect(gpu.getImageDataCalls()).toBe(0);

      comp.dispose();
    });

    it('handles partial group exit (card1 exits while card2 stays visible) and rapid re-enter/re-exit before rAF flush accurately', () => {
      raf = installManualRaf();
      gpu = installMockWebGL2And2D();
      mountStageAndRoot();

      const comp = new GpuGlassCompositor(document);
      const canvas1 = mountBlitCanvas();
      const canvas2 = mountBlitCanvas();

      comp.upsertSurface(makeRegionASurface());
      comp.upsertSurface({
        id: 'partial-1',
        owner: 'primary',
        left: 420,
        top: 100,
        width: 480,
        height: 60,
        clipRect: DEFAULT_VP_CLIP,
        scrollGroupId: 'grp-partial',
        blitCanvas: canvas1,
      });
      comp.upsertSurface({
        id: 'partial-2',
        owner: 'primary',
        left: 420,
        top: 700,
        width: 480,
        height: 60,
        clipRect: DEFAULT_VP_CLIP,
        scrollGroupId: 'grp-partial',
        blitCanvas: canvas2,
      });
      raf.flushAll();
      expect(comp.getStats().renderedSurfaces).toBe(3);

      // Scroll to 500 with deferBlitOnly: partial-1 exits top overscan (-400..-340 < -194), partial-2 stays visible (200..260)
      gpu.resetCounters();
      raf.resetCounts();
      comp.setScrollGroupState('grp-partial', 500, 28, 28, { deferBlitOnly: true });

      // Exiting card hides synchronously in O(1) while visible card defers to rAF!
      expect(canvas1.style.display).toBe('none');
      expect(comp.getStats().renderedSurfaces).toBe(2); // Region A + partial-2
      expect(gpu.glDrawArraysTotal()).toBe(0);
      expect(raf.pendingCount()).toBe(1);

      raf.flushNext();
      expect(canvas1.style.display).toBe('none');
      expect(canvas2.style.display).not.toBe('none');
      expect(comp.getStats().renderedSurfaces).toBe(2);

      // Exit both -> then rapid re-enter + immediate re-exit BEFORE rAF flushes
      comp.setScrollGroupState('grp-partial', 1500, 28, 28, { deferBlitOnly: true });
      expect(canvas2.style.display).toBe('none');
      expect(comp.getStats().renderedSurfaces).toBe(1);

      gpu.resetCounters();
      comp.setScrollGroupState('grp-partial', 0, 0, 28, { deferBlitOnly: true });
      comp.setScrollGroupState('grp-partial', 1500, 28, 28, { deferBlitOnly: true });
      raf.flushAll();

      expect(canvas1.style.display).toBe('none');
      expect(canvas2.style.display).toBe('none');
      expect(gpu.totalDrawImageCalls()).toBe(0);
      expect(comp.getStats().renderedSurfaces).toBe(1);

      comp.dispose();
    });
  });

  // ============================================================================
  // 2d. deferBlitOnly rAF COALESCING VS FIXED-SURFACE SYNCHRONOUS PATH
  // ============================================================================
  describe('2d. deferBlitOnly: true rAF coalescing vs synchronous fixed-surface guarantees', () => {
    it('coalesces multiple consecutive deferBlitOnly scroll ticks + stageDirty + cursor updates into 1 single rAF render with 0 synchronous draws, while keeping omitted/false synchronous', () => {
      raf = installManualRaf();
      gpu = installMockWebGL2And2D();
      mountStageAndRoot();

      const comp = new GpuGlassCompositor(document);
      const blitCanvas = mountBlitCanvas();

      comp.upsertSurface(makeRegionASurface());
      comp.upsertSurface({
        id: 'conv-card-1',
        owner: 'primary',
        left: 440,
        top: 300,
        width: 560,
        height: 80,
        clipRect: DEFAULT_VP_CLIP,
        scrollGroupId: 'conv-coalesce',
        blitCanvas,
        zOrder: 10,
      });
      raf.flushAll();

      // 1. Burst of 6 rapid deferBlitOnly scroll updates + stageDirty + cursor move -> 0 sync draws, 1 rAF
      const beforeBurstRenders = comp.getStats().frameRenders;
      gpu.resetCounters();
      raf.resetCounts();

      for (const offsetY of [10, 22, 35, 48, 60, 75]) {
        comp.setScrollGroupState('conv-coalesce', offsetY, 28, 28, { deferBlitOnly: true });
      }
      window.dispatchEvent(new Event(STAGE_FRAME_EVENT));
      comp.setCursor(520, 320, true, true);

      expect(gpu.glClearsTotal()).toBe(0);
      expect(gpu.glDrawArraysTotal()).toBe(0);
      expect(gpu.totalDrawImageCalls()).toBe(0);
      expect(comp.getStats().frameRenders).toBe(beforeBurstRenders);
      expect(raf.pendingCount()).toBe(1);

      // Flush 1 single rAF -> exactly 1 render pass at the latest offsetY (75 => top = 300 - 75 = 225)
      raf.flushNext();
      expect(comp.getStats().frameRenders).toBe(beforeBurstRenders + 1);
      expect(gpu.getCanvasDrawImageCount(blitCanvas)).toBeGreaterThan(0);
      const cardDraw = gpu.glGlassDraws.find(
        (d) => Math.abs(d.quadRect[0] - 440) <= 1 && Math.abs(d.quadRect[2] - 560) <= 1
      );
      expect(cardDraw).toBeDefined();
      expect(cardDraw!.quadRect[1]).toBeCloseTo(225, 1);

      // 2. Backwards compatibility: omitted options & { deferBlitOnly: false } MUST draw synchronously
      const beforeSyncRenders = comp.getStats().frameRenders;
      gpu.resetCounters();
      raf.resetCounts();

      comp.setScrollGroupState('conv-coalesce', 90, 28, 28);
      expect(comp.getStats().frameRenders).toBe(beforeSyncRenders + 1);
      expect(gpu.glDrawArraysTotal()).toBeGreaterThan(0);
      expect(gpu.totalDrawImageCalls()).toBeGreaterThan(0);

      const beforeFalseRenders = comp.getStats().frameRenders;
      gpu.resetCounters();
      comp.setScrollGroupState('conv-coalesce', 105, 28, 28, { deferBlitOnly: false });
      expect(comp.getStats().frameRenders).toBe(beforeFalseRenders + 1);
      expect(gpu.glDrawArraysTotal()).toBeGreaterThan(0);
      expect(gpu.totalDrawImageCalls()).toBeGreaterThan(0);
      expect(gpu.getImageDataCalls()).toBe(0);

      comp.dispose();
    });

    it('forces synchronous execution even with deferBlitOnly: true for viewport-fixed surfaces (no blitCanvas, >4096px oversized fallback, null 2d context fallback) and on visible->offscreen exit, while skipping when fixed surface stays offscreen', () => {
      raf = installManualRaf();
      const null2dCanvas = document.createElement('canvas');
      null2dCanvas.setAttribute('data-apogee-gpu-glass-plate', '1');
      document.body.appendChild(null2dCanvas);

      gpu = installMockWebGL2And2D({
        returnNull2dFor: (c) => c === null2dCanvas,
      });
      mountStageAndRoot();

      const comp = new GpuGlassCompositor(document);
      comp.upsertSurface(makeRegionASurface());

      // Case A: Non-blitted fixed surface in scrollGroup
      comp.upsertSurface({
        id: 'fixed-card',
        owner: 'primary',
        left: 400,
        top: 200,
        width: 500,
        height: 100,
        clipRect: DEFAULT_VP_CLIP,
        scrollGroupId: 'grp-fixed',
        blitCanvas: null,
        zOrder: 10,
      });
      raf.flushAll();

      // A1. Visible fixed scroll with deferBlitOnly: true -> MUST render synchronously
      const baseA = comp.getStats().frameRenders;
      gpu.resetCounters();
      comp.setScrollGroupState('grp-fixed', 30, 28, 28, { deferBlitOnly: true });
      expect(comp.getStats().frameRenders).toBe(baseA + 1);
      expect(gpu.glDefaultClears()).toBeGreaterThanOrEqual(1);
      expect(gpu.glDrawArraysTotal()).toBeGreaterThan(0);

      // A2. Visible -> offscreen transition with deferBlitOnly: true -> MUST render synchronously (clears ghost pixels!)
      const beforeExitA = comp.getStats().frameRenders;
      gpu.resetCounters();
      comp.setScrollGroupState('grp-fixed', 1500, 28, 28, { deferBlitOnly: true });
      expect(comp.getStats().frameRenders).toBe(beforeExitA + 1);
      expect(gpu.glDefaultClears()).toBeGreaterThanOrEqual(1);
      // Fixed card is offscreen now, so only Region A is drawn on #apogee-gpu-glass-canvas
      expect(
        gpu.glGlassDraws.find((d) => Math.abs(d.quadRect[0] - 400) <= 1 && Math.abs(d.quadRect[2] - 500) <= 1)
      ).toBeUndefined();

      // A3. Staying offscreen (wasVisible === false && isVisible === false) -> MUST perform 0 GPU calls & 0 rAFs
      const whileOffscreenA = comp.getStats().frameRenders;
      gpu.resetCounters();
      raf.resetCounts();
      comp.setScrollGroupState('grp-fixed', 1650, 28, 28, { deferBlitOnly: true });
      comp.setScrollGroupState('grp-fixed', 1800, 28, 28);
      expect(gpu.glClearsTotal()).toBe(0);
      expect(gpu.glDrawArraysTotal()).toBe(0);
      expect(comp.getStats().frameRenders).toBe(whileOffscreenA);
      expect(raf.requestCount()).toBe(0);

      // A4. Offscreen -> visible re-entry with deferBlitOnly: true -> MUST render synchronously
      gpu.resetCounters();
      comp.setScrollGroupState('grp-fixed', 0, 0, 28, { deferBlitOnly: true });
      expect(comp.getStats().frameRenders).toBe(whileOffscreenA + 1);
      expect(
        gpu.glGlassDraws.find((d) => Math.abs(d.quadRect[0] - 400) <= 1 && Math.abs(d.quadRect[2] - 500) <= 1)
      ).toBeDefined();

      // Case B: Oversized (> 4096px) blitCanvas surface falls back to viewport-fixed -> MUST render synchronously
      const oversizedCanvas = mountBlitCanvas();
      comp.upsertSurface({
        id: 'oversized-card',
        owner: 'primary',
        left: 420,
        top: 100,
        width: 500,
        height: 4500,
        clipRect: DEFAULT_VP_CLIP,
        scrollGroupId: 'grp-oversized',
        blitCanvas: oversizedCanvas,
        zOrder: 12,
      });
      raf.flushAll();
      const baseB = comp.getStats().frameRenders;
      gpu.resetCounters();
      comp.setScrollGroupState('grp-oversized', 50, 28, 28, { deferBlitOnly: true });
      expect(comp.getStats().frameRenders).toBe(baseB + 1);
      expect(gpu.glDefaultClears()).toBeGreaterThanOrEqual(1);

      // Case C: Null 2D context blitCanvas fallback -> MUST render synchronously
      comp.upsertSurface({
        id: 'null2d-card',
        owner: 'primary',
        left: 440,
        top: 180,
        width: 480,
        height: 90,
        clipRect: DEFAULT_VP_CLIP,
        scrollGroupId: 'grp-null2d',
        blitCanvas: null2dCanvas,
        zOrder: 14,
      });
      raf.flushAll();
      const baseC = comp.getStats().frameRenders;
      gpu.resetCounters();
      comp.setScrollGroupState('grp-null2d', 40, 28, 28, { deferBlitOnly: true });
      expect(comp.getStats().frameRenders).toBe(baseC + 1);
      expect(gpu.glDefaultClears()).toBeGreaterThanOrEqual(1);
      expect(gpu.getImageDataCalls()).toBe(0);

      comp.dispose();
    });

    it('forces synchronous draw when a scrollGroup contains a mix of blitted and visible fixed surfaces', () => {
      raf = installManualRaf();
      gpu = installMockWebGL2And2D();
      mountStageAndRoot();

      const comp = new GpuGlassCompositor(document);
      const blitCanvas = mountBlitCanvas();

      comp.upsertSurface({
        id: 'mixed-blit',
        owner: 'primary',
        left: 400,
        top: 120,
        width: 480,
        height: 60,
        clipRect: DEFAULT_VP_CLIP,
        scrollGroupId: 'grp-mixed',
        blitCanvas,
      });
      comp.upsertSurface({
        id: 'mixed-fixed',
        owner: 'primary',
        left: 400,
        top: 240,
        width: 480,
        height: 60,
        clipRect: DEFAULT_VP_CLIP,
        scrollGroupId: 'grp-mixed',
        blitCanvas: null,
      });
      raf.flushAll();

      const before = comp.getStats().frameRenders;
      gpu.resetCounters();
      comp.setScrollGroupState('grp-mixed', 30, 28, 28, { deferBlitOnly: true });
      expect(comp.getStats().frameRenders).toBe(before + 1);
      expect(gpu.glDefaultClears()).toBeGreaterThanOrEqual(1);

      comp.dispose();
    });

    it('SoftGlassEngine.setGpuScrollGroupState faithfully forwards options (deferBlitOnly) and safely no-ops before enableGpuGlass() or after dispose()', () => {
      raf = installManualRaf();
      gpu = installMockWebGL2And2D();
      mountStageAndRoot();

      const engine = new SoftGlassEngine(document);
      const opts: GpuScrollGroupUpdateOptions = { deferBlitOnly: true };

      // Safe no-op before enableGpuGlass()
      expect(() => engine.setGpuScrollGroupState('conv-eng', 100, 28, 28, opts)).not.toThrow();
      expect(engine.getGpuGlassStats()).toBeNull();

      expect(engine.enableGpuGlass()).toBe(true);
      const blitCanvas = mountBlitCanvas();
      engine.upsertGpuSurface(makeRegionASurface());
      engine.upsertGpuSurface({
        id: 'eng-card',
        owner: 'primary',
        left: 420,
        top: 220,
        width: 500,
        height: 70,
        clipRect: DEFAULT_VP_CLIP,
        scrollGroupId: 'conv-eng',
        blitCanvas,
      });
      raf.flushAll();

      // Forwarded deferBlitOnly: true coalesces without synchronous draw
      const base = engine.getGpuGlassStats()!.frameRenders;
      gpu.resetCounters();
      raf.resetCounts();

      engine.setGpuScrollGroupState('conv-eng', 15, 28, 28, { deferBlitOnly: true });
      engine.setGpuScrollGroupState('conv-eng', 30, 28, 28, { deferBlitOnly: true });
      expect(gpu.glDrawArraysTotal()).toBe(0);
      expect(gpu.totalDrawImageCalls()).toBe(0);
      expect(engine.getGpuGlassStats()!.frameRenders).toBe(base);
      expect(raf.pendingCount()).toBe(1);

      raf.flushNext();
      expect(engine.getGpuGlassStats()!.frameRenders).toBe(base + 1);
      expect(gpu.getCanvasDrawImageCount(blitCanvas)).toBeGreaterThan(0);

      // Off-overscan scroll via SoftGlassEngine skips GPU completely
      engine.setGpuScrollGroupState('conv-eng', 1500, 28, 28, { deferBlitOnly: true });
      expect(blitCanvas.style.display).toBe('none');
      const offBase = engine.getGpuGlassStats()!.frameRenders;
      gpu.resetCounters();
      raf.resetCounts();

      engine.setGpuScrollGroupState('conv-eng', 1700, 28, 28, { deferBlitOnly: true });
      expect(gpu.glClearsTotal()).toBe(0);
      expect(gpu.glDrawArraysTotal()).toBe(0);
      expect(engine.getGpuGlassStats()!.frameRenders).toBe(offBase);
      expect(raf.requestCount()).toBe(0);

      // Safe no-op after dispose()
      engine.dispose();
      engine.dispose(); // idempotent
      expect(() => engine.setGpuScrollGroupState('conv-eng', 0, 0, 0, { deferBlitOnly: true })).not.toThrow();
      expect(gpu.getImageDataCalls()).toBe(0);
    });
  });

  // ============================================================================
  // 2e. HOSTILE & EDGE INPUTS, MULTI-GROUP ISOLATION, SUSPENDED & CONTEXT LOST
  // ============================================================================
  describe('2e. Hostile & edge inputs, multi-group isolation, suspended, webglcontextlost, and dispose() idempotency', () => {
    it('rejects NaN/Infinity offsetY and empty/malformed groupId, sanitizes hostile edgeFade values, and never passes non-finite uniforms', () => {
      raf = installManualRaf();
      gpu = installMockWebGL2And2D();
      mountStageAndRoot();

      const comp = new GpuGlassCompositor(document);
      const blitCanvas = mountBlitCanvas();
      comp.upsertSurface({
        id: 'edge-card',
        owner: 'primary',
        left: 420,
        top: 200,
        width: 500,
        height: 80,
        clipRect: DEFAULT_VP_CLIP,
        scrollGroupId: 'grp-edge',
        blitCanvas,
      });
      raf.flushAll();

      const base = comp.getStats().frameRenders;
      gpu.resetCounters();
      raf.resetCounts();

      // Hostile groupIds & non-finite offsetYs -> 0 draws, 0 throws
      expect(() => comp.setScrollGroupState('', 50)).not.toThrow();
      expect(() => comp.setScrollGroupState(null as unknown as string, 50)).not.toThrow();
      expect(() => comp.setScrollGroupState('grp-edge', Number.NaN)).not.toThrow();
      expect(() => comp.setScrollGroupState('grp-edge', Number.POSITIVE_INFINITY)).not.toThrow();
      expect(() => comp.setScrollGroupState('grp-edge', Number.NEGATIVE_INFINITY)).not.toThrow();
      expect(() => comp.setScrollGroupState('unknown-group-id', 120, 28, 28)).not.toThrow();

      expect(gpu.glClearsTotal()).toBe(0);
      expect(gpu.glDrawArraysTotal()).toBe(0);
      expect(comp.getStats().frameRenders).toBe(base);
      expect(raf.requestCount()).toBe(0);

      // Hostile edgeFade values with finite offsetY -> sanitized, zero non-finite uniforms
      expect(() =>
        comp.setScrollGroupState('grp-edge', 20, Number.NaN, Number.POSITIVE_INFINITY)
      ).not.toThrow();
      expect(() => comp.setScrollGroupState('grp-edge', 30, -999, 999999)).not.toThrow();
      expect(gpu.nonFiniteUniforms).toEqual([]);
      expect(gpu.getImageDataCalls()).toBe(0);

      comp.dispose();
    });

    it('handles degenerate zero-opacity/sub-1px surfaces and disconnected blitCanvas safely without crashes or blit draws to detached canvases', () => {
      raf = installManualRaf();
      gpu = installMockWebGL2And2D();
      mountStageAndRoot();

      const comp = new GpuGlassCompositor(document);
      const zeroOpCanvas = mountBlitCanvas();
      const tinyCanvas = mountBlitCanvas();
      const detachedCanvas = document.createElement('canvas'); // NOT connected to DOM

      comp.upsertSurface({
        id: 'zero-opacity',
        owner: 'primary',
        left: 420,
        top: 200,
        width: 500,
        height: 80,
        opacity: 0,
        clipRect: DEFAULT_VP_CLIP,
        scrollGroupId: 'grp-degen',
        blitCanvas: zeroOpCanvas,
      });
      comp.upsertSurface({
        id: 'sub-1px',
        owner: 'primary',
        left: 420,
        top: 300,
        width: 0.5,
        height: 0.5,
        clipRect: DEFAULT_VP_CLIP,
        scrollGroupId: 'grp-degen',
        blitCanvas: tinyCanvas,
      });
      raf.flushAll();

      const baseDegen = comp.getStats().frameRenders;
      gpu.resetCounters();
      raf.resetCounts();

      comp.setScrollGroupState('grp-degen', 50, 28, 28, { deferBlitOnly: true });
      comp.setScrollGroupState('grp-degen', 100, 28, 28);
      expect(gpu.glClearsTotal()).toBe(0);
      expect(gpu.glDrawArraysTotal()).toBe(0);
      expect(gpu.totalDrawImageCalls()).toBe(0);
      expect(comp.getStats().frameRenders).toBe(baseDegen);
      expect(raf.requestCount()).toBe(0);

      // Disconnected blitCanvas: never throws and never calls drawImage on the detached canvas
      comp.upsertSurface({
        id: 'detached-blit',
        owner: 'primary',
        left: 420,
        top: 200,
        width: 480,
        height: 70,
        clipRect: DEFAULT_VP_CLIP,
        scrollGroupId: 'grp-detached',
        blitCanvas: detachedCanvas,
      });
      raf.flushAll();

      expect(() =>
        comp.setScrollGroupState('grp-detached', 40, 28, 28, { deferBlitOnly: true })
      ).not.toThrow();
      expect(() => comp.setScrollGroupState('grp-detached', 1500, 28, 28)).not.toThrow();
      expect(gpu.getCanvasDrawImageCount(detachedCanvas)).toBe(0);

      // Connected blitCanvas removed from DOM mid-scroll: safe without throwing
      const midDisconnect = mountBlitCanvas();
      comp.upsertSurface({
        id: 'mid-disconnect',
        owner: 'primary',
        left: 420,
        top: 200,
        width: 480,
        height: 70,
        clipRect: DEFAULT_VP_CLIP,
        scrollGroupId: 'grp-mid-disc',
        blitCanvas: midDisconnect,
      });
      raf.flushAll();
      midDisconnect.remove();
      expect(() =>
        comp.setScrollGroupState('grp-mid-disc', 1200, 28, 28, { deferBlitOnly: true })
      ).not.toThrow();
      expect(gpu.getImageDataCalls()).toBe(0);

      comp.dispose();
    });

    it('isolates multiple scroll groups so off-overscan / exiting updates in Group A never hide or redraw Group B', () => {
      raf = installManualRaf();
      gpu = installMockWebGL2And2D();
      mountStageAndRoot();

      const comp = new GpuGlassCompositor(document);
      const canvasA = mountBlitCanvas();
      const canvasB = mountBlitCanvas();

      comp.upsertSurface(makeRegionASurface());
      comp.upsertSurface({
        id: 'card-a',
        owner: 'primary',
        left: 340,
        top: 180,
        width: 420,
        height: 70,
        clipRect: { left: 320, top: 46, right: 860, bottom: 846 },
        scrollGroupId: 'group-a',
        blitCanvas: canvasA,
      });
      comp.upsertSurface({
        id: 'card-b',
        owner: 'primary',
        left: 900,
        top: 180,
        width: 420,
        height: 70,
        clipRect: { left: 880, top: 46, right: 1400, bottom: 846 },
        scrollGroupId: 'group-b',
        blitCanvas: canvasB,
      });
      raf.flushAll();

      expect(canvasA.style.display).not.toBe('none');
      expect(canvasB.style.display).not.toBe('none');
      expect(comp.getStats().renderedSurfaces).toBe(3);

      // Scroll Group A off-overscan: ONLY canvasA hides; canvasB remains visible; 0 GPU work!
      const rendersBeforeA = comp.getStats().frameRenders;
      gpu.resetCounters();
      raf.resetCounts();

      comp.setScrollGroupState('group-a', 1200, 28, 28, { deferBlitOnly: true });
      expect(canvasA.style.display).toBe('none');
      expect(canvasB.style.display).not.toBe('none');
      expect(comp.getStats().renderedSurfaces).toBe(2); // Region A + card-b
      expect(gpu.glClearsTotal()).toBe(0);
      expect(gpu.glDrawArraysTotal()).toBe(0);
      expect(gpu.totalDrawImageCalls()).toBe(0);
      expect(comp.getStats().frameRenders).toBe(rendersBeforeA);
      expect(raf.requestCount()).toBe(0);

      // Additional off-overscan scrolls in Group A remain 0 GPU and leave Group B untouched
      comp.setScrollGroupState('group-a', 1500, 28, 28);
      expect(canvasB.style.display).not.toBe('none');
      expect(gpu.glClearsTotal()).toBe(0);
      expect(gpu.glDrawArraysTotal()).toBe(0);
      expect(gpu.getImageDataCalls()).toBe(0);

      comp.dispose();
    });

    it('performs 0 GPU draws/clears/rAFs while suspended: true or after webglcontextlost, and dispose() is strictly idempotent', () => {
      raf = installManualRaf();
      gpu = installMockWebGL2And2D();
      mountStageAndRoot();

      const comp = new GpuGlassCompositor(document);
      const blitCanvas = mountBlitCanvas();
      comp.upsertSurface(makeRegionASurface());
      comp.upsertSurface({
        id: 'susp-card',
        owner: 'primary',
        left: 420,
        top: 200,
        width: 500,
        height: 80,
        clipRect: DEFAULT_VP_CLIP,
        scrollGroupId: 'grp-susp',
        blitCanvas,
      });
      raf.flushAll();

      // 1. Suspended mode: set cursor inside first so active draws have intensity > 0
      comp.setCursor(520, 240, true, true);
      raf.flushAll();
      expect(gpu.glGlassDraws[gpu.glGlassDraws.length - 1]?.intensity ?? 0).toBeGreaterThan(0);

      comp.setSuspended(true);
      const suspBase = comp.getStats().frameRenders;
      gpu.resetCounters();
      raf.resetCounts();

      // Visible scroll while suspended MUST NOT block synchronously (0 sync draws/clears/blits)
      comp.setScrollGroupState('grp-susp', 40, 28, 28);
      comp.setScrollGroupState('grp-susp', 80, 28, 28, { deferBlitOnly: true });
      expect(gpu.glClearsTotal()).toBe(0);
      expect(gpu.glDrawArraysTotal()).toBe(0);
      expect(gpu.totalDrawImageCalls()).toBe(0);
      expect(comp.getStats().frameRenders).toBe(suspBase);

      // If rAF flushes while still suspended, point-light intensity MUST stay strictly 0
      raf.flushAll();
      if (gpu.glGlassDraws.length > 0) {
        expect(gpu.glGlassDraws[gpu.glGlassDraws.length - 1].intensity).toBe(0);
      }

      // Off-overscan scroll while suspended MUST hide in O(1) and schedule 0 rAFs & 0 GPU draws
      comp.setScrollGroupState('grp-susp', 1600, 28, 28);
      expect(blitCanvas.style.display).toBe('none');
      const suspOffBase = comp.getStats().frameRenders;
      gpu.resetCounters();
      raf.resetCounts();
      comp.setScrollGroupState('grp-susp', 1800, 28, 28);
      comp.setScrollGroupState('grp-susp', 1950, 28, 28, { deferBlitOnly: true });
      expect(gpu.glClearsTotal()).toBe(0);
      expect(gpu.glDrawArraysTotal()).toBe(0);
      expect(gpu.totalDrawImageCalls()).toBe(0);
      expect(comp.getStats().frameRenders).toBe(suspOffBase);
      expect(raf.requestCount()).toBe(0);

      // Scroll back to 80 while suspended, then resume -> renders cleanly at effTop = 200 - 80 = 120
      comp.setScrollGroupState('grp-susp', 80, 28, 28, { deferBlitOnly: true });
      comp.setSuspended(false);
      gpu.resetCounters();
      raf.flushAll();
      const resumedDraw = gpu.glGlassDraws.find(
        (d) => Math.abs(d.quadRect[0] - 420) <= 1 && Math.abs(d.quadRect[2] - 500) <= 1
      );
      expect(resumedDraw).toBeDefined();
      expect(resumedDraw!.quadRect[1]).toBeCloseTo(120, 1);

      // 2. webglcontextlost -> 0 draws, 0 clears, 0 throws
      const gpuCanvas = document.getElementById(GPU_GLASS_CANVAS_ID) as HTMLCanvasElement;
      expect(gpuCanvas).not.toBeNull();
      gpu.setContextLost(true);
      gpuCanvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));

      const lostBase = comp.getStats().frameRenders;
      gpu.resetCounters();
      raf.resetCounts();

      expect(() => comp.setScrollGroupState('grp-susp', 120, 28, 28)).not.toThrow();
      expect(() =>
        comp.setScrollGroupState('grp-susp', 160, 28, 28, { deferBlitOnly: true })
      ).not.toThrow();
      expect(gpu.glClearsTotal()).toBe(0);
      expect(gpu.glDrawArraysTotal()).toBe(0);
      expect(gpu.totalDrawImageCalls()).toBe(0);
      expect(comp.getStats().frameRenders).toBe(lostBase);

      // 3. dispose() idempotency
      expect(() => comp.dispose()).not.toThrow();
      expect(() => comp.dispose()).not.toThrow();
      expect(() => comp.setScrollGroupState('grp-susp', 0, 0, 0)).not.toThrow();
      expect(document.getElementById(GPU_GLASS_CANVAS_ID)).toBeNull();
      expect(gpu.getImageDataCalls()).toBe(0);
    });
  });
});
