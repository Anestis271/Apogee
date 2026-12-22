import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GpuGlassCompositor,
  STAGE_ELEMENT_ID,
  STAGE_FRAME_EVENT,
  clampGpuGlassSurfaceToBounds,
  clearSoftGlassModuleCaches,
  computeCoverUvTransform,
  sameGpuSurfaceDescriptor,
  type GpuGlassClipRect,
  type GpuGlassEdgeAccent,
  type GpuGlassSurfaceDescriptor,
  type SoftGlassExcludeRect,
  type SoftGlassShape,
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

type MockProgramKind = 'stage-normalize' | 'kawase' | 'glass' | 'raw-stage';

interface MockDrawRecord {
  readonly contextIndex: number;
  readonly programKind: MockProgramKind;
  readonly boundToDefaultFbo: boolean;
  readonly uniforms: Record<string, unknown>;
  readonly texture0: object | null;
  readonly texture0Role: string;
  readonly texture0MinFilter: number | null;
  readonly texture0MagFilter: number | null;
  readonly scissor: [number, number, number, number] | null;
  readonly viewport: [number, number, number, number] | null;
}

interface MockDrawImageCall {
  readonly args: unknown[];
  readonly canvasWidth: number;
  readonly canvasHeight: number;
}

interface Mock2dRecord {
  readonly drawImageCalls: MockDrawImageCall[];
  readonly clearRectCalls: unknown[][];
}

interface MockWebGL2Options {
  failShaderCompileOnIndex?: (shaderIndex: number, source: string) => boolean;
  failProgramLinkOnKind?: (kind: MockProgramKind) => boolean;
}

interface MockWebGL2Harness {
  readonly allDraws: MockDrawRecord[];
  readonly glassDraws: () => MockDrawRecord[];
  readonly rawStageDraws: () => MockDrawRecord[];
  readonly defaultFboDraws: () => MockDrawRecord[];
  readonly defaultFramebufferClears: () => number;
  readonly programSources: Map<MockProgramKind, string[]>;
  readonly get2dRecord: (canvas: HTMLCanvasElement) => Mock2dRecord;
  readonly total2dDrawImageCalls: () => number;
  readonly loseContextCalls: () => number;
  readonly getImageDataCalls: () => number;
  readonly liveResources: () => {
    programs: number;
    shaders: number;
    vaos: number;
    buffers: number;
    textures: number;
    framebuffers: number;
  };
  readonly liveResourcesForContext: (contextIndex: number) => {
    programs: number;
    shaders: number;
    vaos: number;
    buffers: number;
    textures: number;
    framebuffers: number;
  };
  readonly contextCount: () => number;
  restore(): void;
}

function classifyProgram(joinedSource: string): MockProgramKind {
  const hasZoneB = joinedSource.includes('uZoneBColor');
  const hasQuadRect = joinedSource.includes('uQuadRect');
  const hasShapeKind = joinedSource.includes('uShapeKind');
  if (!hasQuadRect && hasZoneB) {
    return 'stage-normalize';
  }
  if (hasQuadRect && hasZoneB && !hasShapeKind) {
    return 'raw-stage';
  }
  if (hasQuadRect && hasShapeKind) {
    return 'glass';
  }
  return 'kawase';
}

function installMockWebGL2And2D(opts: MockWebGL2Options = {}): MockWebGL2Harness {
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  const origToDataURL = HTMLCanvasElement.prototype.toDataURL;

  const allDraws: MockDrawRecord[] = [];
  const programSources = new Map<MockProgramKind, string[]>();
  const ctx2dMap = new WeakMap<
    HTMLCanvasElement,
    { ctx: CanvasRenderingContext2D; record: Mock2dRecord }
  >();
  let total2dBlits = 0;
  let loseContextCount = 0;
  let getImageDataCount = 0;
  let defaultClears = 0;
  let ctxCounter = 0;

  interface ResourceBuckets {
    programs: Set<object>;
    shaders: Set<object>;
    vaos: Set<object>;
    buffers: Set<object>;
    textures: Set<object>;
    framebuffers: Set<object>;
  }

  const allLive: ResourceBuckets = {
    programs: new Set(),
    shaders: new Set(),
    vaos: new Set(),
    buffers: new Set(),
    textures: new Set(),
    framebuffers: new Set(),
  };
  const perCtxLive = new Map<number, ResourceBuckets>();

  const makeBuckets = (): ResourceBuckets => ({
    programs: new Set(),
    shaders: new Set(),
    vaos: new Set(),
    buffers: new Set(),
    textures: new Set(),
    framebuffers: new Set(),
  });

  HTMLCanvasElement.prototype.toDataURL = vi.fn(() => 'data:image/png;base64,AA==');

  HTMLCanvasElement.prototype.getContext = vi.fn(function (
    this: HTMLCanvasElement,
    type: string
  ) {
    if (type === '2d') {
      const existing = ctx2dMap.get(this);
      if (existing) {
        return existing.ctx;
      }
      const record: Mock2dRecord = {
        drawImageCalls: [],
        clearRectCalls: [],
      };
      const canvasEl = this;
      const ctx2d = {
        canvas: canvasEl,
        clearRect: vi.fn((...args: unknown[]) => {
          record.clearRectCalls.push(args);
        }),
        fillRect: vi.fn(),
        drawImage: vi.fn((...args: unknown[]) => {
          total2dBlits += 1;
          record.drawImageCalls.push({
            args,
            canvasWidth: canvasEl.width,
            canvasHeight: canvasEl.height,
          });
        }),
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
      } as unknown as CanvasRenderingContext2D;
      ctx2dMap.set(this, { ctx: ctx2d, record });
      return ctx2d;
    }

    if (type !== 'webgl2') {
      return null;
    }

    const contextIndex = ++ctxCounter;
    const ctxBuckets = makeBuckets();
    perCtxLive.set(contextIndex, ctxBuckets);

    const loseContextExt = {
      loseContext: vi.fn(() => {
        loseContextCount += 1;
      }),
    };

    const uniformLocMeta = new WeakMap<object, { prog: object; name: string }>();
    const uniformsByProg = new WeakMap<object, Map<string, unknown>>();
    const programKindMap = new WeakMap<object, MockProgramKind>();
    const programLinkFailed = new WeakMap<object, boolean>();
    const texRoleMap = new WeakMap<object, string>();
    const texParamsMap = new WeakMap<object, Map<number, number>>();
    const boundTexByUnit = new Map<number, object | null>();

    let activeUnit = 0;
    let boundFbo: object | null = null;
    let currentProgram: object | null = null;
    let scissorEnabled = false;
    let currentScissor: [number, number, number, number] | null = null;
    let currentViewport: [number, number, number, number] | null = null;
    let nextSeq = 1;
    let shaderCompileIndex = 0;
    let fboTexOrdinal = 0;

    const getProgUniformMap = (prog: object): Map<string, unknown> => {
      let map = uniformsByProg.get(prog);
      if (!map) {
        map = new Map<string, unknown>();
        uniformsByProg.set(prog, map);
      }
      return map;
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

      isContextLost: vi.fn(() => false),
      getExtension: vi.fn((name: string) => {
        if (name === 'WEBGL_lose_context') return loseContextExt;
        if (name === 'EXT_color_buffer_float') return {};
        return null;
      }),

      createShader: vi.fn((shaderType: number) => {
        const s = { id: nextSeq++, shaderType, src: '', compileFailed: false };
        allLive.shaders.add(s);
        ctxBuckets.shaders.add(s);
        return s;
      }),
      shaderSource: vi.fn((shader: { src: string }, src: string) => {
        shader.src = src;
      }),
      compileShader: vi.fn((shader: { src: string; compileFailed: boolean }) => {
        const idx = shaderCompileIndex++;
        if (opts.failShaderCompileOnIndex?.(idx, shader.src)) {
          shader.compileFailed = true;
        }
      }),
      getShaderParameter: vi.fn((shader: { compileFailed: boolean }) => !shader.compileFailed),
      deleteShader: vi.fn((shader: object) => {
        allLive.shaders.delete(shader);
        ctxBuckets.shaders.delete(shader);
      }),

      createProgram: vi.fn(() => {
        const p = { id: nextSeq++, shaders: [] as Array<{ src: string }> };
        allLive.programs.add(p);
        ctxBuckets.programs.add(p);
        return p;
      }),
      attachShader: vi.fn((prog: { shaders: Array<{ src: string }> }, shader: { src: string }) => {
        prog.shaders.push(shader);
      }),
      bindAttribLocation: vi.fn(),
      linkProgram: vi.fn((prog: { shaders: Array<{ src: string }> }) => {
        const joined = prog.shaders.map((s) => s.src).join('\n');
        const kind = classifyProgram(joined);
        programKindMap.set(prog, kind);
        const list = programSources.get(kind) ?? [];
        list.push(joined);
        programSources.set(kind, list);
        if (opts.failProgramLinkOnKind?.(kind)) {
          programLinkFailed.set(prog, true);
        }
      }),
      getProgramParameter: vi.fn((prog: object) => !programLinkFailed.get(prog)),
      deleteProgram: vi.fn((prog: object) => {
        allLive.programs.delete(prog);
        ctxBuckets.programs.delete(prog);
      }),
      useProgram: vi.fn((prog: object | null) => {
        currentProgram = prog;
      }),

      createVertexArray: vi.fn(() => {
        const v = { id: nextSeq++ };
        allLive.vaos.add(v);
        ctxBuckets.vaos.add(v);
        return v;
      }),
      bindVertexArray: vi.fn(),
      deleteVertexArray: vi.fn((v: object) => {
        allLive.vaos.delete(v);
        ctxBuckets.vaos.delete(v);
      }),

      createBuffer: vi.fn(() => {
        const b = { id: nextSeq++ };
        allLive.buffers.add(b);
        ctxBuckets.buffers.add(b);
        return b;
      }),
      bindBuffer: vi.fn(),
      bufferData: vi.fn(),
      deleteBuffer: vi.fn((b: object) => {
        allLive.buffers.delete(b);
        ctxBuckets.buffers.delete(b);
      }),
      getAttribLocation: vi.fn(() => 0),
      enableVertexAttribArray: vi.fn(),
      vertexAttribPointer: vi.fn(),

      createTexture: vi.fn(() => {
        const t = { id: nextSeq++ };
        allLive.textures.add(t);
        ctxBuckets.textures.add(t);
        texRoleMap.set(t, 'unknown');
        texParamsMap.set(t, new Map());
        return t;
      }),
      activeTexture: vi.fn((unit: number) => {
        activeUnit = unit - 0x84c0;
      }),
      bindTexture: vi.fn((_target: number, tex: object | null) => {
        boundTexByUnit.set(activeUnit, tex);
      }),
      deleteTexture: vi.fn((t: object) => {
        allLive.textures.delete(t);
        ctxBuckets.textures.delete(t);
      }),
      texParameteri: vi.fn((_target: number, pname: number, param: number) => {
        const tex = boundTexByUnit.get(activeUnit);
        if (tex) {
          texParamsMap.get(tex)?.set(pname, param);
        }
      }),
      pixelStorei: vi.fn(),
      texImage2D: vi.fn((...args: unknown[]) => {
        const tex = boundTexByUnit.get(activeUnit);
        if (tex && args.length === 6) {
          texRoleMap.set(tex, 'stage-source');
        }
      }),

      createFramebuffer: vi.fn(() => {
        const f = { id: nextSeq++ };
        allLive.framebuffers.add(f);
        ctxBuckets.framebuffers.add(f);
        return f;
      }),
      bindFramebuffer: vi.fn((_target: number, fbo: object | null) => {
        boundFbo = fbo;
      }),
      framebufferTexture2D: vi.fn(
        (_target: number, _attachment: number, _texTarget: number, tex: object | null) => {
          if (tex && texRoleMap.get(tex) === 'unknown') {
            texRoleMap.set(tex, `fbo-pyramid-${fboTexOrdinal++}`);
          }
        }
      ),
      checkFramebufferStatus: vi.fn(() => 0x8cd5),
      deleteFramebuffer: vi.fn((f: object) => {
        allLive.framebuffers.delete(f);
        ctxBuckets.framebuffers.delete(f);
      }),

      getUniformLocation: vi.fn((prog: object, name: string) => {
        const loc = { id: nextSeq++, name };
        uniformLocMeta.set(loc, { prog, name });
        return loc;
      }),
      uniform1i: vi.fn((loc: object | null, v: number) => {
        const meta = loc ? uniformLocMeta.get(loc) : undefined;
        if (meta) getProgUniformMap(meta.prog).set(meta.name, v);
      }),
      uniform1f: vi.fn((loc: object | null, v: number) => {
        const meta = loc ? uniformLocMeta.get(loc) : undefined;
        if (meta) getProgUniformMap(meta.prog).set(meta.name, v);
      }),
      uniform2f: vi.fn((loc: object | null, x: number, y: number) => {
        const meta = loc ? uniformLocMeta.get(loc) : undefined;
        if (meta) getProgUniformMap(meta.prog).set(meta.name, [x, y]);
      }),
      uniform3f: vi.fn((loc: object | null, x: number, y: number, z: number) => {
        const meta = loc ? uniformLocMeta.get(loc) : undefined;
        if (meta) getProgUniformMap(meta.prog).set(meta.name, [x, y, z]);
      }),
      uniform4f: vi.fn((loc: object | null, x: number, y: number, z: number, w: number) => {
        const meta = loc ? uniformLocMeta.get(loc) : undefined;
        if (meta) getProgUniformMap(meta.prog).set(meta.name, [x, y, z, w]);
      }),
      uniform4fv: vi.fn((loc: object | null, arr: Float32Array | number[]) => {
        const meta = loc ? uniformLocMeta.get(loc) : undefined;
        if (meta) getProgUniformMap(meta.prog).set(meta.name, Array.from(arr));
      }),
      uniform1fv: vi.fn((loc: object | null, arr: Float32Array | number[]) => {
        const meta = loc ? uniformLocMeta.get(loc) : undefined;
        if (meta) getProgUniformMap(meta.prog).set(meta.name, Array.from(arr));
      }),

      viewport: vi.fn((x: number, y: number, w: number, h: number) => {
        currentViewport = [x, y, w, h];
      }),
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
        const progKind = currentProgram ? (programKindMap.get(currentProgram) ?? 'kawase') : 'kawase';
        const progUniforms = currentProgram ? getProgUniformMap(currentProgram) : new Map();
        const snapshot: Record<string, unknown> = {};
        for (const [k, v] of progUniforms.entries()) {
          snapshot[k] = Array.isArray(v) ? [...v] : v;
        }
        const tex0 = boundTexByUnit.get(0) ?? null;
        const tex0Params = tex0 ? texParamsMap.get(tex0) : undefined;

        allDraws.push({
          contextIndex,
          programKind: progKind,
          boundToDefaultFbo: boundFbo === null,
          uniforms: snapshot,
          texture0: tex0,
          texture0Role: tex0 ? (texRoleMap.get(tex0) ?? 'unknown') : 'none',
          texture0MinFilter: tex0Params?.get(0x2801) ?? null,
          texture0MagFilter: tex0Params?.get(0x2800) ?? null,
          scissor: scissorEnabled && currentScissor ? [...currentScissor] : null,
          viewport: currentViewport ? [...currentViewport] : null,
        });
      }),
    };

    return gl as unknown as WebGL2RenderingContext;
  }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

  const countBuckets = (b: ResourceBuckets | undefined) => ({
    programs: b?.programs.size ?? 0,
    shaders: b?.shaders.size ?? 0,
    vaos: b?.vaos.size ?? 0,
    buffers: b?.buffers.size ?? 0,
    textures: b?.textures.size ?? 0,
    framebuffers: b?.framebuffers.size ?? 0,
  });

  return {
    allDraws,
    glassDraws: () => allDraws.filter((d) => d.boundToDefaultFbo && d.programKind === 'glass'),
    rawStageDraws: () =>
      allDraws.filter((d) => d.boundToDefaultFbo && d.programKind === 'raw-stage'),
    defaultFboDraws: () => allDraws.filter((d) => d.boundToDefaultFbo),
    defaultFramebufferClears: () => defaultClears,
    programSources,
    get2dRecord(canvas: HTMLCanvasElement): Mock2dRecord {
      const entry = ctx2dMap.get(canvas);
      return entry?.record ?? { drawImageCalls: [], clearRectCalls: [] };
    },
    total2dDrawImageCalls: () => total2dBlits,
    loseContextCalls: () => loseContextCount,
    getImageDataCalls: () => getImageDataCount,
    liveResources: () => countBuckets(allLive),
    liveResourcesForContext: (idx: number) => countBuckets(perCtxLive.get(idx)),
    contextCount: () => ctxCounter,
    restore(): void {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      HTMLCanvasElement.prototype.toDataURL = origToDataURL;
    },
  };
}

function mountStage(
  kind: string,
  child: HTMLElement | null,
  options: { opacity?: string; pixelated?: string | null } = {}
): { stage: HTMLDivElement; root: HTMLDivElement } {
  const stage = document.createElement('div');
  stage.id = STAGE_ELEMENT_ID;
  stage.setAttribute('data-apogee-stage-kind', kind);
  stage.setAttribute('data-apogee-stage-opacity', options.opacity ?? '1');
  if (options.pixelated !== undefined && options.pixelated !== null) {
    stage.setAttribute('data-apogee-stage-pixelated', options.pixelated);
  }
  if (child) {
    stage.appendChild(child);
  }
  const root = document.createElement('div');
  root.id = 'root';
  document.body.appendChild(stage);
  document.body.appendChild(root);
  return { stage, root };
}

function makeReadyImage(naturalWidth: number, naturalHeight: number): HTMLImageElement {
  const img = document.createElement('img');
  Object.defineProperty(img, 'complete', { configurable: true, value: true });
  Object.defineProperty(img, 'naturalWidth', { configurable: true, value: naturalWidth });
  Object.defineProperty(img, 'naturalHeight', { configurable: true, value: naturalHeight });
  return img;
}

function makeConnectedCanvas(doc: Document = document): HTMLCanvasElement {
  const c = doc.createElement('canvas');
  doc.body.appendChild(c);
  return c;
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
// SUITE 1: PURE sameGpuSurfaceDescriptor CONTRACT
// ============================================================================

describe('Adversarial: sameGpuSurfaceDescriptor pure equality contract', () => {
  afterEach(() => {
    clearSoftGlassModuleCaches();
    document.body.replaceChildren();
  });

  it('treats identical references, deep clones, default-equivalent optional fields, and sub-0.05px geometry jitter as equal', () => {
    const canvas = document.createElement('canvas');
    const base: GpuGlassSurfaceDescriptor = {
      id: 'surf-1',
      owner: 'primary',
      left: 120,
      top: 84,
      width: 440,
      height: 160,
      shape: { kind: 'rect' },
      cornerRadius: 16,
      squircleExponent: 3.0,
      clipRect: { left: 20, top: 40, right: 1200, bottom: 800 },
      edgeFadeTopPx: 28,
      edgeFadeBottomPx: 28,
      scrollGroupId: 'conv-main',
      opacity: 1,
      pointLight: true,
      zOrder: 2,
      excludeRects: [{ x: 10, y: 12, width: 40, height: 24, radius: 6 }],
      edgeAccent: {
        color: '#38d9c0',
        progress: 0.75,
        startAngleDeg: -120,
        intensity: 1,
        washOpacity: 0.08,
        outerHaloOpacity: 0.35,
      },
      blitCanvas: canvas,
      rawStagePassthrough: false,
    };

    expect(sameGpuSurfaceDescriptor(base, base)).toBe(true);
    expect(
      sameGpuSurfaceDescriptor(base, {
        ...base,
        shape: { kind: 'rect' },
        clipRect: { ...base.clipRect! },
        excludeRects: base.excludeRects!.map((r) => ({ ...r })),
        edgeAccent: { ...base.edgeAccent! },
      })
    ).toBe(true);

    // Sub-0.05px jitter on left / top / width / height / clipRect stays equal
    expect(
      sameGpuSurfaceDescriptor(base, {
        ...base,
        left: base.left + 0.04,
        top: base.top - 0.04,
        width: base.width + 0.049,
        height: base.height - 0.049,
        clipRect: {
          left: base.clipRect!.left + 0.04,
          top: base.clipRect!.top - 0.04,
          right: base.clipRect!.right + 0.04,
          bottom: base.clipRect!.bottom - 0.04,
        },
      })
    ).toBe(true);

    // Default equivalences: undefined vs explicit defaults
    const minimalA = makeSurface('min', {
      shape: undefined,
      clipRect: undefined,
      edgeFadeTopPx: undefined,
      edgeFadeBottomPx: undefined,
      opacity: undefined,
      pointLight: undefined,
      zOrder: undefined,
      excludeRects: undefined,
      edgeAccent: undefined,
      blitCanvas: undefined,
      rawStagePassthrough: undefined,
    });
    const minimalB = makeSurface('min', {
      shape: { kind: 'rect' },
      clipRect: null,
      edgeFadeTopPx: 0,
      edgeFadeBottomPx: 0,
      opacity: 1,
      pointLight: true,
      zOrder: 0,
      excludeRects: [],
      edgeAccent: null,
      blitCanvas: null,
      rawStagePassthrough: false,
    });
    expect(sameGpuSurfaceDescriptor(minimalA, minimalB)).toBe(true);
  });

  it('detects > 0.05px geometry changes and every meaningful scalar, clipRect, shape, edgeAccent, excludeRects, and blitCanvas mutation', () => {
    const canvasA = document.createElement('canvas');
    const canvasB = document.createElement('canvas');

    const base: GpuGlassSurfaceDescriptor = makeSurface('card-1', {
      left: 100,
      top: 100,
      width: 300,
      height: 150,
      cornerRadius: 16,
      squircleExponent: 3.0,
      opacity: 0.9,
      zOrder: 1,
      scrollGroupId: 'g1',
      blitCanvas: canvasA,
      pointLight: true,
      rawStagePassthrough: false,
      edgeFadeTopPx: 28,
      edgeFadeBottomPx: 24,
      clipRect: { left: 10, top: 20, right: 900, bottom: 700 },
      shape: { kind: 'rect', openEdges: { top: false, right: false, bottom: false, left: false } },
      edgeAccent: {
        color: '#5b8cff',
        progress: 0.5,
        startAngleDeg: -120,
        intensity: 1,
        washOpacity: 0.1,
        outerHaloOpacity: 0.2,
      },
      excludeRects: [{ x: 8, y: 8, width: 32, height: 32, radius: 4 }],
    });

    const mutations: Array<[string, Partial<GpuGlassSurfaceDescriptor>]> = [
      ['id', { id: 'card-2' }],
      ['left +0.06', { left: 100.06 }],
      ['top -0.06', { top: 99.94 }],
      ['width +0.06', { width: 300.06 }],
      ['height -0.06', { height: 149.94 }],
      ['cornerRadius', { cornerRadius: 20 }],
      ['squircleExponent', { squircleExponent: 3.4 }],
      ['opacity', { opacity: 0.85 }],
      ['zOrder', { zOrder: 2 }],
      ['scrollGroupId changed', { scrollGroupId: 'g2' }],
      ['scrollGroupId removed', { scrollGroupId: undefined }],
      ['blitCanvas swapped', { blitCanvas: canvasB }],
      ['blitCanvas cleared', { blitCanvas: null }],
      ['pointLight toggled', { pointLight: false }],
      ['rawStagePassthrough toggled', { rawStagePassthrough: true }],
      ['edgeFadeTopPx changed', { edgeFadeTopPx: 14 }],
      ['edgeFadeBottomPx changed', { edgeFadeBottomPx: 0 }],
      ['clipRect removed', { clipRect: null }],
      ['clipRect.left moved', { clipRect: { left: 12, top: 20, right: 900, bottom: 700 } }],
      ['clipRect.top moved', { clipRect: { left: 10, top: 22, right: 900, bottom: 700 } }],
      ['clipRect.right moved', { clipRect: { left: 10, top: 20, right: 898, bottom: 700 } }],
      ['clipRect.bottom moved', { clipRect: { left: 10, top: 20, right: 900, bottom: 698 } }],
      ['rect openEdges.top', { shape: { kind: 'rect', openEdges: { top: true } } }],
      ['rect openEdges.right', { shape: { kind: 'rect', openEdges: { right: true } } }],
      ['rect openEdges.bottom', { shape: { kind: 'rect', openEdges: { bottom: true } } }],
      ['rect openEdges.left', { shape: { kind: 'rect', openEdges: { left: true } } }],
      ['edgeAccent removed', { edgeAccent: null }],
      ['edgeAccent.color', { edgeAccent: { ...base.edgeAccent!, color: '#ff6b8b' } }],
      ['edgeAccent.progress', { edgeAccent: { ...base.edgeAccent!, progress: 0.75 } }],
      ['edgeAccent.startAngleDeg', { edgeAccent: { ...base.edgeAccent!, startAngleDeg: -90 } }],
      ['edgeAccent.intensity', { edgeAccent: { ...base.edgeAccent!, intensity: 0.6 } }],
      ['edgeAccent.washOpacity', { edgeAccent: { ...base.edgeAccent!, washOpacity: 0.2 } }],
      [
        'edgeAccent.outerHaloOpacity',
        { edgeAccent: { ...base.edgeAccent!, outerHaloOpacity: 0.6 } },
      ],
      ['excludeRects cleared', { excludeRects: [] }],
      [
        'excludeRects length grew',
        {
          excludeRects: [
            { x: 8, y: 8, width: 32, height: 32, radius: 4 },
            { x: 60, y: 8, width: 20, height: 20, radius: 2 },
          ],
        },
      ],
      ['excludeRects[0].x', { excludeRects: [{ x: 12, y: 8, width: 32, height: 32, radius: 4 }] }],
      ['excludeRects[0].y', { excludeRects: [{ x: 8, y: 12, width: 32, height: 32, radius: 4 }] }],
      [
        'excludeRects[0].width',
        { excludeRects: [{ x: 8, y: 8, width: 40, height: 32, radius: 4 }] },
      ],
      [
        'excludeRects[0].height',
        { excludeRects: [{ x: 8, y: 8, width: 32, height: 40, radius: 4 }] },
      ],
      [
        'excludeRects[0].radius',
        { excludeRects: [{ x: 8, y: 8, width: 32, height: 32, radius: 8 }] },
      ],
    ];

    for (const [label, patch] of mutations) {
      const next: GpuGlassSurfaceDescriptor = { ...base, ...patch };
      expect(sameGpuSurfaceDescriptor(base, next), `mutation "${label}" must return false`).toBe(
        false
      );
      expect(
        sameGpuSurfaceDescriptor(next, base),
        `symmetric mutation "${label}" must return false`
      ).toBe(false);
    }
  });

  it('compares l-panel (including signed armWidthPx & openEdges), hollow-rect (number & inset box), and hexagon (orientation) shapes accurately', () => {
    // 1. l-panel
    const lBase = makeSurface('lp', {
      shape: {
        kind: 'l-panel',
        orientation: 'top-left',
        armWidth: 260,
        armWidthPx: 260,
        armHeight: 46,
        innerCornerRadius: 12,
        openEdges: { top: true, right: true, bottom: true, left: true },
      },
    });
    expect(
      sameGpuSurfaceDescriptor(lBase, {
        ...lBase,
        shape: {
          kind: 'l-panel',
          orientation: 'top-left',
          armWidth: 260,
          armWidthPx: 260,
          armHeight: 46,
          innerCornerRadius: 12,
          openEdges: { top: true, right: true, bottom: true, left: true },
        },
      })
    ).toBe(true);

    const lMutatedShapes: Array<[string, SoftGlassShape]> = [
      ['kind->rect', { kind: 'rect' }],
      [
        'orientation',
        {
          kind: 'l-panel',
          orientation: 'top-right',
          armWidth: 260,
          armWidthPx: 260,
          armHeight: 46,
          innerCornerRadius: 12,
          openEdges: { top: true, right: true, bottom: true, left: true },
        },
      ],
      [
        'armWidth',
        {
          kind: 'l-panel',
          orientation: 'top-left',
          armWidth: 280,
          armWidthPx: 260,
          armHeight: 46,
          innerCornerRadius: 12,
          openEdges: { top: true, right: true, bottom: true, left: true },
        },
      ],
      [
        'armWidthPx signed collapse',
        {
          kind: 'l-panel',
          orientation: 'top-left',
          armWidth: 260,
          armWidthPx: -6,
          armHeight: 46,
          innerCornerRadius: 12,
          openEdges: { top: true, right: true, bottom: true, left: true },
        },
      ],
      [
        'armWidthPx removed',
        {
          kind: 'l-panel',
          orientation: 'top-left',
          armWidth: 260,
          armHeight: 46,
          innerCornerRadius: 12,
          openEdges: { top: true, right: true, bottom: true, left: true },
        },
      ],
      [
        'armHeight',
        {
          kind: 'l-panel',
          orientation: 'top-left',
          armWidth: 260,
          armWidthPx: 260,
          armHeight: 52,
          innerCornerRadius: 12,
          openEdges: { top: true, right: true, bottom: true, left: true },
        },
      ],
      [
        'innerCornerRadius',
        {
          kind: 'l-panel',
          orientation: 'top-left',
          armWidth: 260,
          armWidthPx: 260,
          armHeight: 46,
          innerCornerRadius: 16,
          openEdges: { top: true, right: true, bottom: true, left: true },
        },
      ],
      [
        'openEdges.bottom toggled',
        {
          kind: 'l-panel',
          orientation: 'top-left',
          armWidth: 260,
          armWidthPx: 260,
          armHeight: 46,
          innerCornerRadius: 12,
          openEdges: { top: true, right: true, bottom: false, left: true },
        },
      ],
    ];
    for (const [label, shape] of lMutatedShapes) {
      expect(
        sameGpuSurfaceDescriptor(lBase, { ...lBase, shape }),
        `l-panel ${label} must differ`
      ).toBe(false);
    }

    // 2. hollow-rect (number vs number, box vs box, innerCornerRadius)
    const hollowNum = makeSurface('hr-num', {
      shape: { kind: 'hollow-rect', inset: 20, innerCornerRadius: 8 },
    });
    const hollowBox = makeSurface('hr-num', {
      shape: {
        kind: 'hollow-rect',
        inset: { top: 20, right: 20, bottom: 20, left: 20 },
        innerCornerRadius: 8,
      },
    });
    expect(
      sameGpuSurfaceDescriptor(hollowNum, {
        ...hollowNum,
        shape: { kind: 'hollow-rect', inset: 20, innerCornerRadius: 8 },
      })
    ).toBe(true);
    expect(
      sameGpuSurfaceDescriptor(hollowBox, {
        ...hollowBox,
        shape: {
          kind: 'hollow-rect',
          inset: { top: 20, right: 20, bottom: 20, left: 20 },
          innerCornerRadius: 8,
        },
      })
    ).toBe(true);
    expect(
      sameGpuSurfaceDescriptor(hollowNum, {
        ...hollowNum,
        shape: { kind: 'hollow-rect', inset: 24, innerCornerRadius: 8 },
      })
    ).toBe(false);
    expect(
      sameGpuSurfaceDescriptor(hollowBox, {
        ...hollowBox,
        shape: {
          kind: 'hollow-rect',
          inset: { top: 22, right: 20, bottom: 20, left: 20 },
          innerCornerRadius: 8,
        },
      })
    ).toBe(false);
    expect(
      sameGpuSurfaceDescriptor(hollowBox, {
        ...hollowBox,
        shape: {
          kind: 'hollow-rect',
          inset: { top: 20, right: 22, bottom: 20, left: 20 },
          innerCornerRadius: 8,
        },
      })
    ).toBe(false);
    expect(
      sameGpuSurfaceDescriptor(hollowBox, {
        ...hollowBox,
        shape: {
          kind: 'hollow-rect',
          inset: { top: 20, right: 20, bottom: 22, left: 20 },
          innerCornerRadius: 8,
        },
      })
    ).toBe(false);
    expect(
      sameGpuSurfaceDescriptor(hollowBox, {
        ...hollowBox,
        shape: {
          kind: 'hollow-rect',
          inset: { top: 20, right: 20, bottom: 20, left: 24 },
          innerCornerRadius: 8,
        },
      })
    ).toBe(false);
    expect(
      sameGpuSurfaceDescriptor(hollowNum, {
        ...hollowNum,
        shape: { kind: 'hollow-rect', inset: 20, innerCornerRadius: 12 },
      })
    ).toBe(false);

    // 3. hexagon
    const hexDefault = makeSurface('hex', { shape: { kind: 'hexagon' } });
    const hexFlat = makeSurface('hex', { shape: { kind: 'hexagon', orientation: 'flat-top' } });
    const hexPointy = makeSurface('hex', {
      shape: { kind: 'hexagon', orientation: 'pointy-top' },
    });
    expect(sameGpuSurfaceDescriptor(hexDefault, hexFlat)).toBe(true);
    expect(sameGpuSurfaceDescriptor(hexFlat, hexPointy)).toBe(false);
    expect(sameGpuSurfaceDescriptor(hexDefault, hexPointy)).toBe(false);
  });

  it('normalizes geometrically identical hollow-rect scalar inset vs uniform SoftGlassInsetBox', () => {
    const hollowNum = makeSurface('hr-eq', {
      shape: { kind: 'hollow-rect', inset: 20, innerCornerRadius: 8 },
    });
    const hollowBoxEq = makeSurface('hr-eq', {
      shape: {
        kind: 'hollow-rect',
        inset: { top: 20, right: 20, bottom: 20, left: 20 },
        innerCornerRadius: 8,
      },
    });
    expect(sameGpuSurfaceDescriptor(hollowNum, hollowBoxEq)).toBe(true);
  });
});

// ============================================================================
// SUITE 2: GpuGlassCompositor DIFFING & EXPLICIT SETTLE CONTRACT
// ============================================================================

describe('Adversarial: GpuGlassCompositor upsertSurface & replaceOwnerSurfaces equality diffing', () => {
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
        // Ignore cleanup errors.
      }
    }
    raf.restore();
    vi.restoreAllMocks();
    clearSoftGlassModuleCaches();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('incurs strictly 0 new frameRenders and 0 WebGL2/2D draws on identical & sub-0.05px jittered upsertSurface and replaceOwnerSurfaces(..., false), while catching cumulative drift', () => {
    const mockGl = installMockWebGL2And2D();
    try {
      const stageImg = makeReadyImage(1920, 1080);
      mountStage('static-image', stageImg);

      const compositor = track(new GpuGlassCompositor(document));
      const plateCanvas = makeConnectedCanvas();

      const fixedSurf = makeSurface('fixed-a', {
        owner: 'primary',
        left: 100,
        top: 80,
        width: 300,
        height: 120,
      });
      const blittedSurf = makeSurface('card-b', {
        owner: 'primary',
        left: 420,
        top: 140,
        width: 340,
        height: 96,
        blitCanvas: plateCanvas,
      });

      compositor.replaceOwnerSurfaces('primary', [fixedSurf, blittedSurf], undefined, false);
      raf.flushAll();

      const framesAfterInit = compositor.getStats().frameRenders;
      const drawsAfterInit = mockGl.allDraws.length;
      const blitsAfterInit = mockGl.total2dDrawImageCalls();
      const rafReqsAfterInit = raf.requestCount();

      expect(framesAfterInit).toBe(1);
      expect(blitsAfterInit).toBe(1);

      // 1. Identical upsertSurface -> 0 renders, 0 draws, 0 blits, 0 rAF
      compositor.upsertSurface({ ...fixedSurf });
      compositor.upsertSurface({ ...blittedSurf });
      raf.flushAll();
      expect(compositor.getStats().frameRenders).toBe(framesAfterInit);
      expect(mockGl.allDraws.length).toBe(drawsAfterInit);
      expect(mockGl.total2dDrawImageCalls()).toBe(blitsAfterInit);
      expect(raf.requestCount()).toBe(rafReqsAfterInit);

      // 2. Sub-0.05px jitter via upsertSurface -> 0 renders, 0 draws, 0 blits
      compositor.upsertSurface({
        ...fixedSurf,
        left: fixedSurf.left + 0.04,
        top: fixedSurf.top - 0.03,
        width: fixedSurf.width + 0.045,
        height: fixedSurf.height - 0.045,
      });
      compositor.upsertSurface({
        ...blittedSurf,
        left: blittedSurf.left - 0.04,
        top: blittedSurf.top + 0.04,
      });
      raf.flushAll();
      expect(compositor.getStats().frameRenders).toBe(framesAfterInit);
      expect(mockGl.allDraws.length).toBe(drawsAfterInit);
      expect(mockGl.total2dDrawImageCalls()).toBe(blitsAfterInit);
      expect(raf.requestCount()).toBe(rafReqsAfterInit);

      // 3. Identical & sub-0.05px jitter via replaceOwnerSurfaces(..., undefined, false) -> 0 renders/draws/blits
      compositor.replaceOwnerSurfaces(
        'primary',
        [
          { ...fixedSurf, left: fixedSurf.left + 0.02, height: fixedSurf.height + 0.02 },
          { ...blittedSurf, top: blittedSurf.top - 0.02, width: blittedSurf.width - 0.02 },
        ],
        undefined,
        false
      );
      raf.flushAll();
      expect(compositor.getStats().frameRenders).toBe(framesAfterInit);
      expect(mockGl.allDraws.length).toBe(drawsAfterInit);
      expect(mockGl.total2dDrawImageCalls()).toBe(blitsAfterInit);
      expect(raf.requestCount()).toBe(rafReqsAfterInit);

      // 4. Cumulative drift check: +0.08px from rendered left=100 MUST trigger re-render!
      compositor.upsertSurface({ ...fixedSurf, left: fixedSurf.left + 0.08 });
      raf.flushAll();
      expect(compositor.getStats().frameRenders).toBe(framesAfterInit + 1);
      expect(mockGl.allDraws.length).toBeGreaterThan(drawsAfterInit);

      compositor.dispose();
    } finally {
      mockGl.restore();
    }
  });

  it('invalidates and re-renders on every meaningful surface descriptor mutation and surface removal (both partial 2->1 and final 1->0 clear)', () => {
    const mockGl = installMockWebGL2And2D();
    try {
      mountStage('static-image', makeReadyImage(1920, 1080));
      const compositor = track(new GpuGlassCompositor(document));

      const canvasA = makeConnectedCanvas();
      const canvasB = makeConnectedCanvas();

      let current: GpuGlassSurfaceDescriptor = makeSurface('mut-target', {
        owner: 'primary',
        left: 100,
        top: 100,
        width: 300,
        height: 140,
        cornerRadius: 16,
        squircleExponent: 3.0,
        opacity: 1,
        zOrder: 0,
        scrollGroupId: undefined,
        blitCanvas: null,
        pointLight: true,
        rawStagePassthrough: false,
        edgeFadeTopPx: 0,
        edgeFadeBottomPx: 0,
        clipRect: { left: 0, top: 0, right: 1440, bottom: 900 },
        shape: { kind: 'rect' },
        edgeAccent: null,
        excludeRects: [],
      });

      compositor.replaceOwnerSurfaces('primary', [current], undefined, false);
      raf.flushAll();

      const stepAndExpectRender = (
        label: string,
        patch: Partial<GpuGlassSurfaceDescriptor>,
        via: 'upsert' | 'replace' = 'replace'
      ) => {
        const before = compositor.getStats().frameRenders;
        current = { ...current, ...patch };
        if (via === 'upsert') {
          compositor.upsertSurface(current);
        } else {
          compositor.replaceOwnerSurfaces('primary', [current], undefined, false);
        }
        raf.flushAll();
        expect(
          compositor.getStats().frameRenders,
          `mutation "${label}" (${via}) must invalidate & re-render`
        ).toBeGreaterThan(before);
      };

      stepAndExpectRender('left > 0.05', { left: 102 }, 'upsert');
      stepAndExpectRender('top > 0.05', { top: 104 }, 'replace');
      stepAndExpectRender('width > 0.05', { width: 310 }, 'upsert');
      stepAndExpectRender('height > 0.05', { height: 150 }, 'replace');
      stepAndExpectRender('cornerRadius', { cornerRadius: 22 }, 'upsert');
      stepAndExpectRender('squircleExponent', { squircleExponent: 3.5 }, 'replace');
      stepAndExpectRender('opacity', { opacity: 0.75 }, 'upsert');
      stepAndExpectRender('zOrder', { zOrder: 3 }, 'replace');
      stepAndExpectRender('scrollGroupId set', { scrollGroupId: 'conv' }, 'upsert');
      stepAndExpectRender('scrollGroupId cleared', { scrollGroupId: undefined }, 'replace');
      stepAndExpectRender('blitCanvas attached', { blitCanvas: canvasA }, 'upsert');
      stepAndExpectRender('blitCanvas swapped', { blitCanvas: canvasB }, 'replace');
      stepAndExpectRender('blitCanvas detached', { blitCanvas: null }, 'upsert');
      stepAndExpectRender('pointLight false', { pointLight: false }, 'replace');
      stepAndExpectRender('rawStagePassthrough true', { rawStagePassthrough: true }, 'upsert');
      stepAndExpectRender('rawStagePassthrough false', { rawStagePassthrough: false }, 'replace');
      stepAndExpectRender('edgeFadeTopPx', { edgeFadeTopPx: 28 }, 'upsert');
      stepAndExpectRender('edgeFadeBottomPx', { edgeFadeBottomPx: 28 }, 'replace');
      stepAndExpectRender(
        'clipRect shrunk',
        { clipRect: { left: 50, top: 40, right: 1200, bottom: 800 } },
        'upsert'
      );
      stepAndExpectRender('clipRect cleared', { clipRect: null }, 'replace');
      stepAndExpectRender(
        'rect openEdges',
        { shape: { kind: 'rect', openEdges: { top: true, left: true } } },
        'upsert'
      );
      stepAndExpectRender(
        'l-panel initial',
        {
          shape: {
            kind: 'l-panel',
            orientation: 'top-left',
            armWidth: 260,
            armWidthPx: 260,
            armHeight: 46,
            innerCornerRadius: 12,
            openEdges: { top: true, right: true, bottom: true, left: true },
          },
        },
        'replace'
      );
      stepAndExpectRender(
        'l-panel armWidthPx collapsed',
        {
          shape: {
            kind: 'l-panel',
            orientation: 'top-left',
            armWidth: 260,
            armWidthPx: -4,
            armHeight: 46,
            innerCornerRadius: 12,
            openEdges: { top: true, right: true, bottom: true, left: true },
          },
        },
        'upsert'
      );
      stepAndExpectRender(
        'hollow-rect inset number',
        { shape: { kind: 'hollow-rect', inset: 20, innerCornerRadius: 8 } },
        'replace'
      );
      stepAndExpectRender(
        'hollow-rect inset box changed',
        {
          shape: {
            kind: 'hollow-rect',
            inset: { top: 20, right: 30, bottom: 20, left: 20 },
            innerCornerRadius: 8,
          },
        },
        'upsert'
      );
      stepAndExpectRender(
        'hexagon flat-top',
        { shape: { kind: 'hexagon', orientation: 'flat-top' } },
        'replace'
      );
      stepAndExpectRender(
        'hexagon pointy-top',
        { shape: { kind: 'hexagon', orientation: 'pointy-top' } },
        'upsert'
      );
      stepAndExpectRender(
        'edgeAccent added',
        {
          edgeAccent: {
            color: '#38d9c0',
            progress: 0.6,
            intensity: 1,
            washOpacity: 0.1,
            outerHaloOpacity: 0.3,
          } satisfies GpuGlassEdgeAccent,
        },
        'replace'
      );
      stepAndExpectRender(
        'edgeAccent progress changed',
        {
          edgeAccent: {
            color: '#38d9c0',
            progress: 1.0,
            intensity: 0.7,
            washOpacity: 0.1,
            outerHaloOpacity: 0.3,
          },
        },
        'upsert'
      );
      stepAndExpectRender('edgeAccent cleared', { edgeAccent: null }, 'replace');
      stepAndExpectRender(
        'excludeRects added',
        {
          excludeRects: [
            { x: 10, y: 10, width: 40, height: 20, radius: 4 },
          ] satisfies SoftGlassExcludeRect[],
        },
        'upsert'
      );
      stepAndExpectRender(
        'excludeRects resized',
        { excludeRects: [{ x: 10, y: 10, width: 60, height: 20, radius: 4 }] },
        'replace'
      );

      // Partial surface removal (2 -> 1) via replaceOwnerSurfaces(..., false) must invalidate & re-render
      const sibling = makeSurface('mut-sibling', {
        owner: 'primary',
        left: 500,
        top: 100,
        width: 200,
        height: 100,
      });
      compositor.replaceOwnerSurfaces('primary', [current, sibling], undefined, false);
      raf.flushAll();
      expect(compositor.getStats().renderedSurfaces).toBe(2);

      const framesBeforePartialRemoval = compositor.getStats().frameRenders;
      compositor.replaceOwnerSurfaces('primary', [current], undefined, false);
      raf.flushAll();
      expect(compositor.getStats().surfaceCount).toBe(1);
      expect(compositor.getStats().renderedSurfaces).toBe(1);
      expect(compositor.getStats().frameRenders).toBe(framesBeforePartialRemoval + 1);

      // Final surface removal (1 -> 0) via replaceOwnerSurfaces(..., false) must schedule & clear default framebuffer
      const clearsBeforeFinalRemoval = mockGl.defaultFramebufferClears();
      compositor.replaceOwnerSurfaces('primary', [], undefined, false);
      expect(raf.pendingCount()).toBeGreaterThan(0);
      raf.flushAll();
      expect(compositor.getStats().surfaceCount).toBe(0);
      expect(compositor.getStats().renderedSurfaces).toBe(0);
      expect(mockGl.defaultFramebufferClears()).toBe(clearsBeforeFinalRemoval + 1);

      compositor.dispose();
    } finally {
      mockGl.restore();
    }
  });

  it('replaceOwnerSurfaces(owner, next, undefined, true) performs an immediate synchronous render even when descriptors match prior state', () => {
    const mockGl = installMockWebGL2And2D();
    try {
      mountStage('static-image', makeReadyImage(1920, 1080));
      const compositor = track(new GpuGlassCompositor(document));

      const surf = makeSurface('settle-surf', { owner: 'primary', left: 100, top: 80 });
      compositor.replaceOwnerSurfaces('primary', [surf], undefined, false);
      raf.flushAll();

      const framesBefore = compositor.getStats().frameRenders;
      const drawsBefore = mockGl.glassDraws().length;

      // Explicit immediate=true settle with 100% identical descriptor MUST render synchronously BEFORE any rAF flush!
      compositor.replaceOwnerSurfaces('primary', [{ ...surf }], undefined, true);
      expect(compositor.getStats().frameRenders).toBe(framesBefore + 1);
      expect(mockGl.glassDraws().length).toBe(drawsBefore + 1);

      // Also verify immediate=true with identical clamped subpanel bounds
      const bounds: GpuGlassClipRect = { left: 400, top: 60, right: 1000, bottom: 800 };
      const subSurf = makeSurface('sub-settle', { left: 450, top: 100, width: 200, height: 100 });
      compositor.replaceOwnerSurfaces('sub-1', [subSurf], bounds, false);
      raf.flushAll();

      const framesBeforeSubSettle = compositor.getStats().frameRenders;
      compositor.replaceOwnerSurfaces('sub-1', [{ ...subSurf }], bounds, true);
      expect(compositor.getStats().frameRenders).toBe(framesBeforeSubSettle + 1);

      compositor.dispose();
    } finally {
      mockGl.restore();
    }
  });
});

// ============================================================================
// SUITE 3: rawStagePassthrough INVARIANTS, CACHING, SECURITY & HYGIENE
// ============================================================================

describe('Adversarial: GpuGlassCompositor rawStagePassthrough', () => {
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
        // Ignore cleanup errors.
      }
    }
    raf.restore();
    vi.restoreAllMocks();
    clearSoftGlassModuleCaches();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('blits native-DPR uSourceTex passthrough (uQuadPad=0, exact W*scale x H*scale pixels, alpha=1.0, cover UV, readabilityVeil, NEAREST/LINEAR, browser holes) into blitCanvas with zero inline style mutations when visible or viewport-culled', () => {
    const mockGl = installMockWebGL2And2D();
    try {
      // DPR = 2 to verify native-DPR pixel-exact backing store sizing
      setViewportSize(1440, 900, 2);
      const img = makeReadyImage(3840, 1080); // ultra-wide -> non-trivial object-fit: cover crop
      const { stage } = mountStage('static-image', img, {
        opacity: '0.65', // readabilityVeil = 0.35 -> effectiveOpacity = 0.65
        pixelated: '1',
      });

      const compositor = track(new GpuGlassCompositor(document));
      compositor.setStageBackdropColor('#102030');
      compositor.setBrowserHoleRects([{ left: 900, top: 60, width: 400, height: 700 }], '');

      const stickyCanvas = makeConnectedCanvas();
      stickyCanvas.style.cssText = '';

      compositor.upsertSurface(
        makeSurface('review-sticky-1', {
          owner: 'primary',
          left: 320,
          top: 48,
          width: 480,
          height: 36,
          blitCanvas: stickyCanvas,
          rawStagePassthrough: true,
        })
      );
      raf.flushAll();

      // 1. Exact native-DPR canvas dimensions (zero 6px overhang!)
      expect(stickyCanvas.width).toBe(480 * 2);
      expect(stickyCanvas.height).toBe(36 * 2);

      // 2. Inline layout/visibility styles MUST NOT be mutated
      expect(stickyCanvas.style.left).toBe('');
      expect(stickyCanvas.style.top).toBe('');
      expect(stickyCanvas.style.width).toBe('');
      expect(stickyCanvas.style.height).toBe('');
      expect(stickyCanvas.style.display).toBe('');

      // 3. Raw stage draw inspected via WebGL2 calls
      const rawDraws = mockGl.rawStageDraws();
      expect(rawDraws).toHaveLength(1);
      expect(mockGl.glassDraws()).toHaveLength(0);

      const draw = rawDraws[0];
      expect(draw.uniforms['uQuadPad']).toBe(0);
      expect(draw.uniforms['uQuadRect']).toEqual([320, 48, 480, 36]);
      expect(draw.uniforms['uHasSource']).toBe(1);
      expect(Number(draw.uniforms['uStageOpacity'])).toBeCloseTo(0.65, 5);
      expect(draw.uniforms['uZoneBColor']).toEqual([0x10 / 255, 0x20 / 255, 0x30 / 255]);

      // Exact object-fit: cover UV transform
      const expectedCover = computeCoverUvTransform(3840, 1080, 1440, 900);
      const coverScale = draw.uniforms['uCoverScale'] as [number, number];
      const coverOffset = draw.uniforms['uCoverOffset'] as [number, number];
      expect(coverScale[0]).toBeCloseTo(expectedCover.scaleX, 6);
      expect(coverScale[1]).toBeCloseTo(expectedCover.scaleY, 6);
      expect(coverOffset[0]).toBeCloseTo(expectedCover.offsetX, 6);
      expect(coverOffset[1]).toBeCloseTo(expectedCover.offsetY, 6);

      // Browser-hole cutouts forwarded to raw-stage shader
      expect(draw.uniforms['uBrowserHoleCount']).toBe(1);
      expect((draw.uniforms['uBrowserHoles[0]'] as number[]).slice(0, 4)).toEqual([
        900, 60, 1300, 760,
      ]);

      // TEXTURE0 bound directly to native-DPR stage-source texture with GL_NEAREST when pixelated="1"
      expect(draw.texture0Role).toBe('stage-source');
      expect(draw.texture0MinFilter).toBe(0x2600); // GL_NEAREST
      expect(draw.texture0MagFilter).toBe(0x2600); // GL_NEAREST

      // Raw-stage fragment shader guarantees opaque alpha = 1.0
      const rawSrc = (mockGl.programSources.get('raw-stage') ?? []).join('\n');
      expect(rawSrc).toMatch(/vec4\([^)]*,\s*1\.0\)/);
      expect(rawSrc).toContain('uBrowserHoleCount');

      // 4. Exact 1:1 2D blit into stickyCanvas with zero 6px pad
      const rec2d = mockGl.get2dRecord(stickyCanvas);
      expect(rec2d.drawImageCalls).toHaveLength(1);
      const blitArgs = rec2d.drawImageCalls[0].args;
      expect(blitArgs[3]).toBe(960);
      expect(blitArgs[4]).toBe(72);
      expect(blitArgs[5]).toBe(0);
      expect(blitArgs[6]).toBe(0);
      expect(blitArgs[7]).toBe(960);
      expect(blitArgs[8]).toBe(72);

      // 5. Switch pixelated off -> must use GL_LINEAR (0x2601)
      stage.removeAttribute('data-apogee-stage-pixelated');
      stage.setAttribute('data-apogee-stage-opacity', '1');
      stage.dispatchEvent(new CustomEvent(STAGE_FRAME_EVENT, { bubbles: true }));
      const linearDraw = mockGl.rawStageDraws()[mockGl.rawStageDraws().length - 1];
      expect(linearDraw.texture0Role).toBe('stage-source');
      expect(linearDraw.texture0MinFilter).toBe(0x2601); // GL_LINEAR
      expect(linearDraw.texture0MagFilter).toBe(0x2601); // GL_LINEAR
      expect(Number(linearDraw.uniforms['uStageOpacity'])).toBeCloseTo(1, 5);

      // 6. Cull surface off-screen (left = -2000) and clip-cull -> MUST NOT hide stickyCanvas via inline style.display = 'none'
      compositor.upsertSurface(
        makeSurface('review-sticky-1', {
          owner: 'primary',
          left: -2000,
          top: 48,
          width: 480,
          height: 36,
          blitCanvas: stickyCanvas,
          rawStagePassthrough: true,
        })
      );
      raf.flushAll();
      expect(stickyCanvas.style.display).toBe('');
      expect(stickyCanvas.style.left).toBe('');
      expect(stickyCanvas.style.top).toBe('');
      expect(stickyCanvas.style.width).toBe('');
      expect(stickyCanvas.style.height).toBe('');

      // 7. Fractional DPR (1.5) -> exact integer pixel match with zero 6px overhang
      setViewportSize(1440, 900, 1.5);
      compositor.upsertSurface(
        makeSurface('review-sticky-1', {
          owner: 'primary',
          left: 320,
          top: 48,
          width: 480,
          height: 36,
          blitCanvas: stickyCanvas,
          rawStagePassthrough: true,
        })
      );
      window.dispatchEvent(new Event('resize'));
      raf.flushAll();
      expect(stickyCanvas.width).toBe(Math.round(480 * 1.5));
      expect(stickyCanvas.height).toBe(Math.round(36 * 1.5));
      expect(stickyCanvas.style.display).toBe('');
      expect(stickyCanvas.style.width).toBe('');

      // 8. Unready stage source (no media) still draws cleanly with uHasSource = 0
      stage.replaceChildren();
      compositor.notifyStageDirty();
      raf.flushAll();
      const noSrcDraw = mockGl.rawStageDraws()[mockGl.rawStageDraws().length - 1];
      expect(noSrcDraw.uniforms['uHasSource']).toBe(0);

      // 9. Removing surface & disposing must NEVER stamp inline style.display = 'none'
      compositor.removeSurface('review-sticky-1');
      raf.flushAll();
      expect(stickyCanvas.style.display).toBe('');
      expect(stickyCanvas.style.left).toBe('');
      expect(stickyCanvas.style.width).toBe('');

      expect(mockGl.getImageDataCalls()).toBe(0);

      compositor.dispose();
    } finally {
      mockGl.restore();
    }
  });

  it('never hides a rawStagePassthrough blitCanvas via inline style.display = "none" when scrolled off-screen via setScrollGroupState', () => {
    const mockGl = installMockWebGL2And2D();
    try {
      mountStage('static-image', makeReadyImage(1920, 1080));
      const compositor = track(new GpuGlassCompositor(document));

      const stickyCanvas = makeConnectedCanvas();
      stickyCanvas.style.cssText = '';

      compositor.upsertSurface(
        makeSurface('review-sticky-scrolled', {
          owner: 'primary',
          left: 320,
          top: 48,
          width: 480,
          height: 36,
          scrollGroupId: 'review-scroll',
          blitCanvas: stickyCanvas,
          rawStagePassthrough: true,
        })
      );
      raf.flushAll();
      expect(stickyCanvas.style.display).toBe('');

      // Scroll entire scrollGroup off-screen (triggers O(1) off-screen exit fast-path in setScrollGroupState)
      compositor.setScrollGroupState('review-scroll', 5000);
      raf.flushAll();
      expect(stickyCanvas.style.display).toBe('');
      expect(stickyCanvas.style.left).toBe('');
      expect(stickyCanvas.style.top).toBe('');
      expect(stickyCanvas.style.width).toBe('');
      expect(stickyCanvas.style.height).toBe('');

      compositor.dispose();
    } finally {
      mockGl.restore();
    }
  });

  it('supports viewport-fixed Pass 2 (blitCanvas: null/undefined) with rawStagePassthrough: true and restores glassProg + TEXTURE0 = L1 before subsequent Soft Glass draws', () => {
    const mockGl = installMockWebGL2And2D();
    try {
      mountStage('static-image', makeReadyImage(1920, 1080), { opacity: '0.8' });
      const compositor = track(new GpuGlassCompositor(document));

      // Mix Pass 1 blitted (rawStage + regular Soft Glass) AND Pass 2 viewport-fixed (Soft Glass -> rawStage -> Soft Glass)
      const rawBlitCanvas = makeConnectedCanvas();
      const glassBlitCanvas = makeConnectedCanvas();

      compositor.replaceOwnerSurfaces('primary', [
        makeSurface('p1-raw', {
          left: 300,
          top: 50,
          width: 400,
          height: 36,
          zOrder: 0,
          blitCanvas: rawBlitCanvas,
          rawStagePassthrough: true,
        }),
        makeSurface('p1-glass', {
          left: 300,
          top: 120,
          width: 400,
          height: 80,
          zOrder: 1,
          blitCanvas: glassBlitCanvas,
          rawStagePassthrough: false,
        }),
        makeSurface('p2-glass-before', {
          left: 0,
          top: 0,
          width: 260,
          height: 900,
          zOrder: 0,
          blitCanvas: null,
        }),
        makeSurface('p2-raw-fixed', {
          left: 720,
          top: 46,
          width: 360,
          height: 32,
          zOrder: 1,
          blitCanvas: null,
          rawStagePassthrough: true,
        }),
        makeSurface('p2-glass-after', {
          left: 720,
          top: 120,
          width: 360,
          height: 120,
          zOrder: 2,
          blitCanvas: undefined,
        }),
      ]);
      raf.flushAll();

      const draws = mockGl.defaultFboDraws();
      expect(draws).toHaveLength(5);

      const glassDrawBefore = draws.find(
        (d) => d.programKind === 'glass' && (d.uniforms['uQuadRect'] as number[])[0] === 0
      )!;
      expect(glassDrawBefore).toBeDefined();
      expect(glassDrawBefore.texture0Role).toMatch(/^fbo-pyramid-/);
      const expectedL1Tex = glassDrawBefore.texture0;

      // Pass 1: p1-raw uses raw-stage + stage-source + uQuadPad=0, then p1-glass restores glassProg + L1!
      const p1Raw = draws[0];
      const p1Glass = draws[1];
      expect(p1Raw.programKind).toBe('raw-stage');
      expect(p1Raw.uniforms['uQuadPad']).toBe(0);
      expect(p1Raw.texture0Role).toBe('stage-source');

      expect(p1Glass.programKind).toBe('glass');
      expect(p1Glass.uniforms['uQuadPad']).toBe(6);
      expect(p1Glass.texture0).toBe(expectedL1Tex);
      expect(p1Glass.texture0Role).not.toBe('stage-source');

      // Pass 2: p2-glass-before (glass/L1) -> p2-raw-fixed (raw-stage/stage-source/pad=0) -> p2-glass-after (restored glass/L1!)
      const p2GlassBefore = draws[2];
      const p2RawFixed = draws[3];
      const p2GlassAfter = draws[4];

      expect(p2GlassBefore.programKind).toBe('glass');
      expect(p2GlassBefore.texture0).toBe(expectedL1Tex);

      expect(p2RawFixed.programKind).toBe('raw-stage');
      expect(p2RawFixed.uniforms['uQuadPad']).toBe(0);
      expect(p2RawFixed.uniforms['uQuadRect']).toEqual([720, 46, 360, 32]);
      expect(p2RawFixed.texture0Role).toBe('stage-source');

      expect(p2GlassAfter.programKind).toBe('glass');
      expect(p2GlassAfter.uniforms['uQuadPad']).toBe(6);
      expect(p2GlassAfter.uniforms['uQuadRect']).toEqual([720, 120, 360, 120]);
      expect(p2GlassAfter.texture0).toBe(expectedL1Tex);
      expect(p2GlassAfter.texture0Role).not.toBe('stage-source');

      // Also verify Pass 2 when rawStagePassthrough is FIRST (zOrder=0) followed by Soft Glass (zOrder=1)
      mockGl.allDraws.length = 0;
      compositor.replaceOwnerSurfaces('primary', [
        makeSurface('p2-raw-first', {
          left: 300,
          top: 46,
          width: 400,
          height: 36,
          zOrder: 0,
          rawStagePassthrough: true,
        }),
        makeSurface('p2-glass-second', {
          left: 300,
          top: 120,
          width: 400,
          height: 120,
          zOrder: 1,
        }),
      ]);
      raf.flushAll();

      const secondSeq = mockGl.defaultFboDraws();
      expect(secondSeq).toHaveLength(2);
      expect(secondSeq[0].programKind).toBe('raw-stage');
      expect(secondSeq[0].texture0Role).toBe('stage-source');
      expect(secondSeq[1].programKind).toBe('glass');
      expect(secondSeq[1].texture0).toBe(expectedL1Tex);

      compositor.dispose();
    } finally {
      mockGl.restore();
    }
  });

  it('caches rawStagePassthrough across cursor movement & damping (0 redundant draws/blits) and promptly invalidates on every stage/viewport/holes/context/rect/opacity change', () => {
    const mockGl = installMockWebGL2And2D();
    try {
      const stageImg = makeReadyImage(1920, 1080);
      const { stage } = mountStage('static-image', stageImg, { opacity: '1' });

      const compositor = track(new GpuGlassCompositor(document));
      const stickyCanvas = makeConnectedCanvas();
      const glassCardCanvas = makeConnectedCanvas();

      // Mount BOTH a rawStagePassthrough sticky header AND a lit Soft Glass card so cursor damping renders many frames
      let stickySurf = makeSurface('review-sticky', {
        owner: 'primary',
        left: 340,
        top: 48,
        width: 500,
        height: 36,
        opacity: 1,
        blitCanvas: stickyCanvas,
        rawStagePassthrough: true,
      });
      const glassCardSurf = makeSurface('conv-card', {
        owner: 'primary',
        left: 340,
        top: 160,
        width: 500,
        height: 120,
        blitCanvas: glassCardCanvas,
        pointLight: true,
      });

      compositor.replaceOwnerSurfaces('primary', [stickySurf, glassCardSurf]);
      raf.flushAll();

      const sticky2d = mockGl.get2dRecord(stickyCanvas);
      const glass2d = mockGl.get2dRecord(glassCardCanvas);

      expect(mockGl.rawStageDraws()).toHaveLength(1);
      expect(sticky2d.drawImageCalls).toHaveLength(1);
      expect(glass2d.drawImageCalls).toHaveLength(1);

      // 1. Cursor moves + full damping convergence + pointer leave -> 0 redundant rawStage draws & 0 sticky blits!
      const glassFramesBeforeCursor = compositor.getStats().frameRenders;
      const glassBlitsBeforeCursor = glass2d.drawImageCalls.length;

      compositor.setCursor(380, 190, true, true);
      raf.flushAll();
      compositor.setCursor(720, 240, true, false);
      const dampingSteps = raf.flushAll(200, 16);
      compositor.setCursor(720, 240, false, false);
      raf.flushAll(200, 16);

      // Sanity check: damping ACTUALLY executed multiple frames & re-blitted the lit Soft Glass card!
      expect(dampingSteps).toBeGreaterThan(1);
      expect(compositor.getStats().frameRenders).toBeGreaterThan(glassFramesBeforeCursor + 2);
      expect(glass2d.drawImageCalls.length).toBeGreaterThan(glassBlitsBeforeCursor + 2);

      // CRITICAL INVARIANT: strictly 0 redundant rawStagePassthrough WebGL2 draws & 0 drawImage blits!
      expect(mockGl.rawStageDraws()).toHaveLength(1);
      expect(sticky2d.drawImageCalls).toHaveLength(1);

      const expectReblit = (label: string, trigger: () => void) => {
        const rawBefore = mockGl.rawStageDraws().length;
        const blitBefore = sticky2d.drawImageCalls.length;
        trigger();
        raf.flushAll();
        expect(mockGl.rawStageDraws().length, `${label}: rawStage draw count`).toBe(rawBefore + 1);
        expect(sticky2d.drawImageCalls.length, `${label}: sticky drawImage count`).toBe(
          blitBefore + 1
        );
      };

      // 2. apogee:stage-frame fires -> invalidates & re-blits
      expectReblit('apogee:stage-frame', () => {
        stage.dispatchEvent(new CustomEvent(STAGE_FRAME_EVENT, { bubbles: true }));
      });

      // 3. setStageBackdropColor changes -> invalidates & re-blits (identical color -> 0 re-blits)
      expectReblit('setStageBackdropColor changed', () => {
        compositor.setStageBackdropColor('#243040');
      });
      {
        const rawBefore = mockGl.rawStageDraws().length;
        const blitBefore = sticky2d.drawImageCalls.length;
        compositor.setStageBackdropColor('#243040');
        raf.flushAll();
        expect(mockGl.rawStageDraws().length).toBe(rawBefore);
        expect(sticky2d.drawImageCalls.length).toBe(blitBefore);
      }

      // 4. Viewport resizes -> invalidates & re-blits
      expectReblit('viewport resize', () => {
        setViewportSize(1600, 960, 1);
        window.dispatchEvent(new Event('resize'));
      });

      // 5. DPR changes -> invalidates & re-blits at new DPR
      expectReblit('dpr change 1 -> 2', () => {
        setViewportSize(1600, 960, 2);
        window.dispatchEvent(new Event('resize'));
      });
      expect(stickyCanvas.width).toBe(500 * 2);
      expect(stickyCanvas.height).toBe(36 * 2);

      // 6. Browser holes added & cleared -> invalidates & re-blits both times
      expectReblit('browser holes added', () => {
        compositor.setBrowserHoleRects([{ left: 950, top: 48, width: 400, height: 700 }], '');
      });
      expectReblit('browser holes cleared', () => {
        compositor.setBrowserHoleRects([], '');
      });

      // 7. webglcontextlost -> webglcontextrestored -> invalidates & re-blits
      expectReblit('webglcontextrestored', () => {
        const gpuCanvas = compositor.getCanvas()!;
        gpuCanvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
        gpuCanvas.dispatchEvent(new Event('webglcontextrestored'));
      });

      // 8. Surface rect changes -> invalidates & re-blits
      expectReblit('surface rect left/top/width changed', () => {
        stickySurf = { ...stickySurf, left: 360, top: 52, width: 520 };
        compositor.upsertSurface(stickySurf);
      });
      expect(stickyCanvas.width).toBe(520 * 2);

      // 9. Surface opacity changes -> invalidates & re-blits
      expectReblit('surface opacity changed', () => {
        stickySurf = { ...stickySurf, opacity: 0.7 };
        compositor.upsertSurface(stickySurf);
      });

      // 10. Cursor movement AGAIN after all invalidations -> still strictly 0 redundant rawStage draws/blits!
      {
        const rawBefore = mockGl.rawStageDraws().length;
        const blitBefore = sticky2d.drawImageCalls.length;
        compositor.setCursor(400, 200, true, false);
        raf.flushAll(200, 16);
        expect(mockGl.rawStageDraws().length).toBe(rawBefore);
        expect(sticky2d.drawImageCalls.length).toBe(blitBefore);
      }

      // 11. blitCanvas swapped to a brand-new canvas -> blits onto new canvas
      const newStickyCanvas = makeConnectedCanvas();
      const rawBeforeSwap = mockGl.rawStageDraws().length;
      stickySurf = { ...stickySurf, blitCanvas: newStickyCanvas };
      compositor.upsertSurface(stickySurf);
      raf.flushAll();
      expect(mockGl.rawStageDraws().length).toBe(rawBeforeSwap + 1);
      expect(mockGl.get2dRecord(newStickyCanvas).drawImageCalls).toHaveLength(1);

      // 12. Solo rawStagePassthrough surface + cursor moves -> strictly 0 redundant rawStage draws/blits
      compositor.removeSurface('conv-card');
      raf.flushAll();
      const soloRawBefore = mockGl.rawStageDraws().length;
      const soloBlitBefore = mockGl.get2dRecord(newStickyCanvas).drawImageCalls.length;
      compositor.setCursor(520, 64, true, false);
      raf.flushAll(200, 16);
      expect(mockGl.rawStageDraws().length).toBe(soloRawBefore);
      expect(mockGl.get2dRecord(newStickyCanvas).drawImageCalls.length).toBe(soloBlitBefore);

      compositor.dispose();
    } finally {
      mockGl.restore();
    }
  });

  it('strictly strips rawStagePassthrough in clampGpuGlassSurfaceToBounds and clamped replaceOwnerSurfaces', () => {
    const BOUNDS: GpuGlassClipRect = { left: 200, top: 100, right: 900, bottom: 700 };

    // Pure function contract: strips true and false to undefined without mutating input
    const evilTrue = makeSurface('sub-evil-true', {
      left: 250,
      top: 150,
      width: 240,
      height: 80,
      rawStagePassthrough: true,
    });
    const clampedTrue = clampGpuGlassSurfaceToBounds(evilTrue, BOUNDS);
    expect(clampedTrue).not.toBeNull();
    expect(clampedTrue!.rawStagePassthrough).toBeUndefined();
    expect(evilTrue.rawStagePassthrough).toBe(true); // input untouched

    const evilFalse = makeSurface('sub-evil-false', {
      left: 250,
      top: 150,
      width: 240,
      height: 80,
      rawStagePassthrough: false,
    });
    const clampedFalse = clampGpuGlassSurfaceToBounds(evilFalse, BOUNDS);
    expect(clampedFalse).not.toBeNull();
    expect(clampedFalse!.rawStagePassthrough).toBeUndefined();

    // Runtime compositor enforcement: untrusted subpanel payload MUST NOT execute rawStageProg
    const mockGl = installMockWebGL2And2D();
    try {
      mountStage('static-image', makeReadyImage(1920, 1080));
      const compositor = track(new GpuGlassCompositor(document));

      const spoofCanvas = makeConnectedCanvas();
      compositor.replaceOwnerSurfaces(
        'subpanel-untrusted',
        [
          makeSurface('sub-spoof-1', {
            left: 260,
            top: 160,
            width: 300,
            height: 60,
            rawStagePassthrough: true,
          }),
          makeSurface('sub-spoof-2', {
            left: 260,
            top: 260,
            width: 300,
            height: 60,
            rawStagePassthrough: true,
            blitCanvas: spoofCanvas,
          }),
        ],
        BOUNDS
      );
      raf.flushAll();

      expect(compositor.getStats().surfaceCount).toBe(2);
      expect(mockGl.rawStageDraws()).toHaveLength(0);
      expect(mockGl.glassDraws()).toHaveLength(2);

      compositor.dispose();
    } finally {
      mockGl.restore();
    }
  });

  it('deletes all compiled programs (including rawStageProg) with zero leaks on dispose(), recovers on context restore, and degrades cleanly if rawStageProg fails to compile/link', () => {
    // Part A: Normal lifecycle -> dispose() leaves 0 live GPU resources (including rawStageProg)
    const mockGl = installMockWebGL2And2D();
    try {
      mountStage('static-image', makeReadyImage(1920, 1080));
      const compositor = track(new GpuGlassCompositor(document));

      expect(mockGl.programSources.get('raw-stage')?.length ?? 0).toBeGreaterThanOrEqual(1);
      // At least stageNormalize + kawaseDown + kawaseUp + glass + rawStage = 5 live programs
      expect(mockGl.liveResources().programs).toBeGreaterThanOrEqual(5);

      const stickyCanvas = makeConnectedCanvas();
      compositor.upsertSurface(
        makeSurface('sticky-hygiene', {
          left: 200,
          top: 50,
          width: 400,
          height: 36,
          blitCanvas: stickyCanvas,
          rawStagePassthrough: true,
        })
      );
      raf.flushAll();
      expect(mockGl.rawStageDraws()).toHaveLength(1);

      compositor.dispose();
      expect(mockGl.liveResources()).toEqual({
        programs: 0,
        shaders: 0,
        vaos: 0,
        buffers: 0,
        textures: 0,
        framebuffers: 0,
      });
    } finally {
      mockGl.restore();
    }

    // Part B: webglcontextlost -> webglcontextrestored -> recovers rawStageProg -> dispose() deletes restored resources cleanly
    const mockGlRestore = installMockWebGL2And2D();
    try {
      mountStage('static-image', makeReadyImage(1920, 1080));
      const compositor = track(new GpuGlassCompositor(document));
      const stickyCanvas = makeConnectedCanvas();
      compositor.upsertSurface(
        makeSurface('sticky-restore', {
          left: 100,
          top: 48,
          width: 320,
          height: 36,
          blitCanvas: stickyCanvas,
          rawStagePassthrough: true,
        })
      );
      raf.flushAll();
      expect(mockGlRestore.contextCount()).toBe(1);
      expect(mockGlRestore.rawStageDraws()).toHaveLength(1);

      const gpuCanvas = compositor.getCanvas()!;
      const lostEv = new Event('webglcontextlost', { cancelable: true });
      gpuCanvas.dispatchEvent(lostEv);
      expect(lostEv.defaultPrevented).toBe(true);
      expect(compositor.isActive()).toBe(false);

      gpuCanvas.dispatchEvent(new Event('webglcontextrestored'));
      expect(compositor.isActive()).toBe(true);
      expect(mockGlRestore.contextCount()).toBe(2);
      expect(mockGlRestore.liveResourcesForContext(2).programs).toBeGreaterThanOrEqual(5);

      raf.flushAll();
      expect(mockGlRestore.rawStageDraws()).toHaveLength(2);
      expect(mockGlRestore.rawStageDraws()[1].contextIndex).toBe(2);
      expect(mockGlRestore.get2dRecord(stickyCanvas).drawImageCalls).toHaveLength(2);

      compositor.dispose();
      expect(mockGlRestore.liveResourcesForContext(2)).toEqual({
        programs: 0,
        shaders: 0,
        vaos: 0,
        buffers: 0,
        textures: 0,
        framebuffers: 0,
      });
    } finally {
      mockGlRestore.restore();
    }

    // Part C: Failure linking rawStageProg specifically during init cleanly tears down & leaks 0 resources
    const mockGlRawFail = installMockWebGL2And2D({
      failProgramLinkOnKind: (kind) => kind === 'raw-stage',
    });
    try {
      const compositor = track(new GpuGlassCompositor(document));
      expect(compositor.isActive()).toBe(false);
      expect(compositor.getCanvas()).toBeNull();
      expect(mockGlRawFail.loseContextCalls()).toBe(1);
      expect(mockGlRawFail.liveResources()).toEqual({
        programs: 0,
        shaders: 0,
        vaos: 0,
        buffers: 0,
        textures: 0,
        framebuffers: 0,
      });
      compositor.dispose();
    } finally {
      mockGlRawFail.restore();
    }
  });
});
