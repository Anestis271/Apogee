import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WallpaperSource } from '@apogee/protocol';
import {
  GpuGlassCompositor,
  STAGE_ELEMENT_ID,
  STAGE_FRAME_EVENT,
  clearSoftGlassModuleCaches,
  computeEffectiveGlassStageOpacity,
  computeEffectiveGlassVeil,
  computeEffectiveStageOpacity,
  type GpuGlassSurfaceDescriptor,
} from '../index';

const ALL_SIX_SOURCES: readonly WallpaperSource[] = [
  { kind: 'none' },
  { kind: 'aurora-ripple' },
  { kind: 'static-image', path: 'C:\\Walls\\bg.avif' },
  { kind: 'video-loop', path: 'D:\\Clips\\loop.mp4' },
  {
    kind: 'wallpaper-engine-baked',
    workshop_id: '2918341201',
    baked_video_path: 'D:\\WE\\baked.mp4',
  },
  {
    kind: 'wallpaper-engine-live',
    workshop_id: '2918341201',
    scene_title: 'Alpine',
  },
];

const MEDIA_SOURCES: readonly WallpaperSource[] = ALL_SIX_SOURCES.slice(2);
const NON_MEDIA_SOURCES: readonly WallpaperSource[] = ALL_SIX_SOURCES.slice(0, 2);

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

type MockProgramKind = 'stage-normalize' | 'kawase' | 'glass' | 'raw-stage';

interface MockDrawRecord {
  readonly programKind: MockProgramKind;
  readonly boundToDefaultFbo: boolean;
  readonly uniforms: Record<string, unknown>;
}

interface MockWebGL2Harness {
  readonly allDraws: MockDrawRecord[];
  readonly stageNormalizeDraws: () => MockDrawRecord[];
  readonly rawStageDraws: () => MockDrawRecord[];
  readonly glassDraws: () => MockDrawRecord[];
  readonly getImageDataCalls: () => number;
  readonly liveResources: () => {
    programs: number;
    shaders: number;
    vaos: number;
    buffers: number;
    textures: number;
    framebuffers: number;
  };
  clearDraws(): void;
  restore(): void;
}

function classifyProgram(joinedSource: string): MockProgramKind {
  const hasZoneB = joinedSource.includes('uZoneBColor');
  const hasQuadRect = joinedSource.includes('uQuadRect');
  const hasShapeKind = joinedSource.includes('uShapeKind');
  if (!hasQuadRect && hasZoneB) return 'stage-normalize';
  if (hasQuadRect && hasZoneB && !hasShapeKind) return 'raw-stage';
  if (hasQuadRect && hasShapeKind) return 'glass';
  return 'kawase';
}

function installMockWebGL2And2D(): MockWebGL2Harness {
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  const origToDataURL = HTMLCanvasElement.prototype.toDataURL;

  const allDraws: MockDrawRecord[] = [];
  const ctx2dMap = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();
  let getImageDataCount = 0;

  const live = {
    programs: new Set<object>(),
    shaders: new Set<object>(),
    vaos: new Set<object>(),
    buffers: new Set<object>(),
    textures: new Set<object>(),
    framebuffers: new Set<object>(),
  };

  HTMLCanvasElement.prototype.toDataURL = vi.fn(() => 'data:image/png;base64,AA==');

  HTMLCanvasElement.prototype.getContext = vi.fn(function (
    this: HTMLCanvasElement,
    type: string
  ) {
    if (type === '2d') {
      const existing = ctx2dMap.get(this);
      if (existing) return existing;
      const ctx2d = {
        canvas: this,
        clearRect: vi.fn(),
        fillRect: vi.fn(),
        drawImage: vi.fn(),
        getImageData: vi.fn(() => {
          getImageDataCount += 1;
          return { width: 1, height: 1, data: new Uint8ClampedArray(4) };
        }),
      } as unknown as CanvasRenderingContext2D;
      ctx2dMap.set(this, ctx2d);
      return ctx2d;
    }

    if (type !== 'webgl2') return null;

    const uniformLocMeta = new WeakMap<object, { prog: object; name: string }>();
    const uniformsByProg = new WeakMap<object, Map<string, unknown>>();
    const programKindMap = new WeakMap<object, MockProgramKind>();
    let boundFbo: object | null = null;
    let currentProgram: object | null = null;
    let nextSeq = 1;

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
      SCISSOR_TEST: 0x0c11,
      COLOR_BUFFER_BIT: 0x4000,
      BLEND: 0x0be2,
      ZERO: 0,
      ONE: 1,
      ONE_MINUS_SRC_ALPHA: 0x0303,
      TRIANGLE_STRIP: 0x0005,

      isContextLost: vi.fn(() => false),
      getExtension: vi.fn((name: string) => {
        if (name === 'WEBGL_lose_context') return { loseContext: vi.fn() };
        if (name === 'EXT_color_buffer_float') return {};
        return null;
      }),

      createShader: vi.fn(() => {
        const s = { id: nextSeq++, src: '' };
        live.shaders.add(s);
        return s;
      }),
      shaderSource: vi.fn((s: { src: string }, src: string) => {
        s.src = src;
      }),
      compileShader: vi.fn(),
      getShaderParameter: vi.fn(() => true),
      deleteShader: vi.fn((s: object) => {
        live.shaders.delete(s);
      }),

      createProgram: vi.fn(() => {
        const p = { id: nextSeq++, shaders: [] as Array<{ src: string }> };
        live.programs.add(p);
        return p;
      }),
      attachShader: vi.fn((p: { shaders: Array<{ src: string }> }, s: { src: string }) => {
        p.shaders.push(s);
      }),
      bindAttribLocation: vi.fn(),
      linkProgram: vi.fn((p: { shaders: Array<{ src: string }> }) => {
        const joined = p.shaders.map((s) => s.src).join('\n');
        programKindMap.set(p, classifyProgram(joined));
      }),
      getProgramParameter: vi.fn(() => true),
      deleteProgram: vi.fn((p: object) => {
        live.programs.delete(p);
      }),
      useProgram: vi.fn((p: object | null) => {
        currentProgram = p;
      }),

      createVertexArray: vi.fn(() => {
        const v = { id: nextSeq++ };
        live.vaos.add(v);
        return v;
      }),
      bindVertexArray: vi.fn(),
      deleteVertexArray: vi.fn((v: object) => {
        live.vaos.delete(v);
      }),

      createBuffer: vi.fn(() => {
        const b = { id: nextSeq++ };
        live.buffers.add(b);
        return b;
      }),
      bindBuffer: vi.fn(),
      bufferData: vi.fn(),
      deleteBuffer: vi.fn((b: object) => {
        live.buffers.delete(b);
      }),
      getAttribLocation: vi.fn(() => 0),
      enableVertexAttribArray: vi.fn(),
      vertexAttribPointer: vi.fn(),

      createTexture: vi.fn(() => {
        const t = { id: nextSeq++ };
        live.textures.add(t);
        return t;
      }),
      activeTexture: vi.fn(),
      bindTexture: vi.fn(),
      deleteTexture: vi.fn((t: object) => {
        live.textures.delete(t);
      }),
      texParameteri: vi.fn(),
      pixelStorei: vi.fn(),
      texImage2D: vi.fn(),

      createFramebuffer: vi.fn(() => {
        const f = { id: nextSeq++ };
        live.framebuffers.add(f);
        return f;
      }),
      bindFramebuffer: vi.fn((_target: number, fbo: object | null) => {
        boundFbo = fbo;
      }),
      framebufferTexture2D: vi.fn(),
      checkFramebufferStatus: vi.fn(() => 0x8cd5),
      deleteFramebuffer: vi.fn((f: object) => {
        live.framebuffers.delete(f);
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

      viewport: vi.fn(),
      enable: vi.fn(),
      disable: vi.fn(),
      scissor: vi.fn(),
      blendFunc: vi.fn(),
      clearColor: vi.fn(),
      clear: vi.fn(),
      drawArrays: vi.fn(() => {
        const progKind = currentProgram ? (programKindMap.get(currentProgram) ?? 'kawase') : 'kawase';
        const progUniforms = currentProgram ? getProgUniformMap(currentProgram) : new Map();
        const snapshot: Record<string, unknown> = {};
        for (const [k, v] of progUniforms.entries()) {
          snapshot[k] = Array.isArray(v) ? [...v] : v;
        }
        allDraws.push({
          programKind: progKind,
          boundToDefaultFbo: boundFbo === null,
          uniforms: snapshot,
        });
      }),
    };

    return gl as unknown as WebGL2RenderingContext;
  }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

  return {
    allDraws,
    stageNormalizeDraws: () =>
      allDraws.filter((d) => !d.boundToDefaultFbo && d.programKind === 'stage-normalize'),
    rawStageDraws: () =>
      allDraws.filter((d) => d.boundToDefaultFbo && d.programKind === 'raw-stage'),
    glassDraws: () => allDraws.filter((d) => d.boundToDefaultFbo && d.programKind === 'glass'),
    getImageDataCalls: () => getImageDataCount,
    liveResources: () => ({
      programs: live.programs.size,
      shaders: live.shaders.size,
      vaos: live.vaos.size,
      buffers: live.buffers.size,
      textures: live.textures.size,
      framebuffers: live.framebuffers.size,
    }),
    clearDraws() {
      allDraws.length = 0;
    },
    restore() {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      HTMLCanvasElement.prototype.toDataURL = origToDataURL;
    },
  };
}

function makeReadyImage(w = 1920, h = 1080): HTMLImageElement {
  const img = document.createElement('img');
  Object.defineProperty(img, 'complete', { configurable: true, value: true });
  Object.defineProperty(img, 'naturalWidth', { configurable: true, value: w });
  Object.defineProperty(img, 'naturalHeight', { configurable: true, value: h });
  return img;
}

function makeReadyVideo(w = 1920, h = 1080): HTMLVideoElement {
  const vid = document.createElement('video');
  Object.defineProperty(vid, 'readyState', { configurable: true, value: 4 });
  Object.defineProperty(vid, 'videoWidth', { configurable: true, value: w });
  Object.defineProperty(vid, 'videoHeight', { configurable: true, value: h });
  return vid;
}

function makeReadyCanvas(w = 1280, h = 720): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function mountStage(
  kind: string,
  child: HTMLElement | null,
  attrs: { opacity?: string | null; glassOpacity?: string | null }
): HTMLDivElement {
  const stage = document.createElement('div');
  stage.id = STAGE_ELEMENT_ID;
  stage.setAttribute('data-apogee-stage-kind', kind);
  if (attrs.opacity !== undefined && attrs.opacity !== null) {
    stage.setAttribute('data-apogee-stage-opacity', attrs.opacity);
  }
  if (attrs.glassOpacity !== undefined && attrs.glassOpacity !== null) {
    stage.setAttribute('data-apogee-stage-glass-opacity', attrs.glassOpacity);
  }
  if (child) {
    stage.appendChild(child);
  }
  const root = document.createElement('div');
  root.id = 'root';
  document.body.append(stage, root);
  return stage;
}

function makeGlassSurface(
  id: string,
  overrides: Partial<GpuGlassSurfaceDescriptor> = {}
): GpuGlassSurfaceDescriptor {
  return {
    id,
    left: 40,
    top: 80,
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
// SUITE 1: computeEffectiveGlassVeil & computeEffectiveGlassStageOpacity
// ============================================================================

describe('Adversarial: computeEffectiveGlassVeil & computeEffectiveGlassStageOpacity', () => {
  it('ALWAYS returns veil=0 and opacity=1 for nullish inputs and non-media stages regardless of veil/relief', () => {
    expect(computeEffectiveGlassVeil(null)).toBe(0);
    expect(computeEffectiveGlassVeil(undefined)).toBe(0);
    expect(computeEffectiveGlassStageOpacity(null)).toBe(1);
    expect(computeEffectiveGlassStageOpacity(undefined)).toBe(1);
    expect(
      computeEffectiveGlassVeil({
        source: null as unknown as WallpaperSource,
        readabilityVeil: 0.7,
        glassVeilRelief: 0.2,
      })
    ).toBe(0);
    expect(
      computeEffectiveGlassStageOpacity({
        source: undefined as unknown as WallpaperSource,
        readabilityVeil: 0.7,
        glassVeilRelief: 0.2,
      })
    ).toBe(1);

    const adversarialNums = [
      -999,
      -0.01,
      0,
      0.25,
      0.5,
      0.85,
      1.0,
      999,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      '0.5' as unknown as number,
    ];

    for (const source of NON_MEDIA_SOURCES) {
      for (const veil of adversarialNums) {
        for (const relief of adversarialNums) {
          expect(computeEffectiveGlassVeil({ source, readabilityVeil: veil, glassVeilRelief: relief })).toBe(0);
          expect(
            computeEffectiveGlassStageOpacity({ source, readabilityVeil: veil, glassVeilRelief: relief })
          ).toBe(1);
        }
      }
    }
  });

  it('enforces exact max(0, clamp(veil,0,0.85) - clamp(relief,0,0.50)) across all 4 media sources including relief > veil and hostile values', () => {
    const cases: ReadonlyArray<{
      label: string;
      veil: unknown;
      relief: unknown;
      expectedVeil: number;
      expectedOpacity: number;
    }> = [
      { label: 'zero/zero', veil: 0, relief: 0, expectedVeil: 0, expectedOpacity: 1 },
      { label: 'veil only', veil: 0.65, relief: 0, expectedVeil: 0.65, expectedOpacity: 0.35 },
      { label: 'omitted relief', veil: 0.65, relief: undefined, expectedVeil: 0.65, expectedOpacity: 0.35 },
      { label: 'standard relief', veil: 0.65, relief: 0.35, expectedVeil: 0.3, expectedOpacity: 0.7 },
      { label: 'max veil + max relief', veil: 0.85, relief: 0.5, expectedVeil: 0.35, expectedOpacity: 0.65 },
      { label: 'relief == veil', veil: 0.4, relief: 0.4, expectedVeil: 0, expectedOpacity: 1 },
      { label: 'relief > veil zero floor', veil: 0.2, relief: 0.5, expectedVeil: 0, expectedOpacity: 1 },
      { label: 'veil=0 relief=0.5 zero floor', veil: 0, relief: 0.5, expectedVeil: 0, expectedOpacity: 1 },
      { label: 'veil clamped above 0.85', veil: 1.5, relief: 0.25, expectedVeil: 0.6, expectedOpacity: 0.4 },
      { label: 'relief clamped above 0.50', veil: 0.85, relief: 0.99, expectedVeil: 0.35, expectedOpacity: 0.65 },
      { label: 'both clamped above max', veil: 1e308, relief: 1e308, expectedVeil: 0.35, expectedOpacity: 0.65 },
      { label: 'negative veil clamps to 0', veil: -0.5, relief: 0.2, expectedVeil: 0, expectedOpacity: 1 },
      { label: 'negative relief clamps to 0', veil: 0.6, relief: -999, expectedVeil: 0.6, expectedOpacity: 0.4 },
      { label: 'neg zero inputs', veil: -0, relief: -0, expectedVeil: 0, expectedOpacity: 1 },
      { label: 'NaN relief falls back to 0', veil: 0.55, relief: Number.NaN, expectedVeil: 0.55, expectedOpacity: 0.45 },
      { label: 'NaN veil falls back to 0', veil: Number.NaN, relief: 0.25, expectedVeil: 0, expectedOpacity: 1 },
      { label: '+Infinity relief falls back to 0', veil: 0.55, relief: Number.POSITIVE_INFINITY, expectedVeil: 0.55, expectedOpacity: 0.45 },
      { label: '-Infinity relief falls back to 0', veil: 0.55, relief: Number.NEGATIVE_INFINITY, expectedVeil: 0.55, expectedOpacity: 0.45 },
      { label: '+Infinity veil falls back to 0', veil: Number.POSITIVE_INFINITY, relief: 0.2, expectedVeil: 0, expectedOpacity: 1 },
      { label: 'string relief ignored', veil: 0.55, relief: '0.35', expectedVeil: 0.55, expectedOpacity: 0.45 },
      { label: 'null relief ignored', veil: 0.55, relief: null, expectedVeil: 0.55, expectedOpacity: 0.45 },
      { label: 'object relief ignored', veil: 0.55, relief: {}, expectedVeil: 0.55, expectedOpacity: 0.45 },
      { label: 'array relief ignored', veil: 0.55, relief: [0.3], expectedVeil: 0.55, expectedOpacity: 0.45 },
      { label: 'bool relief ignored', veil: 0.55, relief: true, expectedVeil: 0.55, expectedOpacity: 0.45 },
    ];

    for (const source of MEDIA_SOURCES) {
      for (const tc of cases) {
        const w = {
          source,
          readabilityVeil: tc.veil as number,
          glassVeilRelief: tc.relief as number,
        };
        expect(computeEffectiveGlassVeil(w), `${source.kind} / ${tc.label} veil`).toBe(
          tc.expectedVeil
        );
        expect(computeEffectiveGlassStageOpacity(w), `${source.kind} / ${tc.label} opacity`).toBe(
          tc.expectedOpacity
        );
      }
    }
  });

  it('guarantees strict monotonicity computeEffectiveGlassStageOpacity(w) >= computeEffectiveStageOpacity(w) across a dense grid on all 6 sources', () => {
    const veilGrid = [
      -10, -0.001, 0, 0.05, 0.15, 0.25, 0.35, 0.5, 0.65, 0.85, 0.8501, 1.0, 99, Number.NaN,
      Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY,
    ];
    const reliefGrid = [
      -10, -0.001, 0, 0.05, 0.1, 0.2, 0.35, 0.5, 0.5001, 1.0, 99, Number.NaN,
      Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY,
    ];

    for (const source of ALL_SIX_SOURCES) {
      for (const readabilityVeil of veilGrid) {
        let prevGlassOpForVeil = -1;
        for (const glassVeilRelief of reliefGrid) {
          const w = { source, readabilityVeil, glassVeilRelief };
          const bareOp = computeEffectiveStageOpacity(w);
          const glassVeil = computeEffectiveGlassVeil(w);
          const glassOp = computeEffectiveGlassStageOpacity(w);

          expect(Number.isFinite(glassVeil)).toBe(true);
          expect(Number.isFinite(glassOp)).toBe(true);
          expect(glassVeil).toBeGreaterThanOrEqual(0);
          expect(glassVeil).toBeLessThanOrEqual(0.85);
          expect(glassOp).toBeGreaterThanOrEqual(0.15);
          expect(glassOp).toBeLessThanOrEqual(1);
          expect(Math.abs(glassOp + glassVeil - 1)).toBeLessThan(1e-3);
          expect(glassOp).toBeGreaterThanOrEqual(bareOp);

          // Non-decreasing in relief along finite ordered values
          if (Number.isFinite(glassVeilRelief) && glassVeilRelief >= 0 && glassVeilRelief <= 0.5) {
            expect(glassOp).toBeGreaterThanOrEqual(prevGlassOpForVeil);
            prevGlassOpForVeil = glassOp;
          }
        }
      }
    }
  });
});

// ============================================================================
// SUITE 2: GpuGlassCompositor WebGL2 Uniform Isolation & Guards
// ============================================================================

describe('Adversarial: GpuGlassCompositor Pass-0 glassOpacity vs rawStagePassthrough isolation', () => {
  let glHarness: MockWebGL2Harness | null = null;
  let compositor: GpuGlassCompositor | null = null;

  beforeEach(() => {
    document.body.replaceChildren();
    setViewportSize(1280, 720, 1);
    glHarness = installMockWebGL2And2D();
  });

  afterEach(() => {
    compositor?.dispose();
    compositor = null;
    glHarness?.restore();
    glHarness = null;
    clearSoftGlassModuleCaches();
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  it('feeds uStageOpacity=0.70 to Pass-0 STAGE_NORMALIZE while keeping simultaneous rawStagePassthrough sticky headers strictly at 0.35 (both IMG and VIDEO)', () => {
    for (const kind of ['static-image', 'video-loop'] as const) {
      compositor?.dispose();
      document.body.replaceChildren();
      glHarness!.clearDraws();

      const mediaChild = kind === 'static-image' ? makeReadyImage() : makeReadyVideo();
      const stage = mountStage(kind, mediaChild, {
        opacity: '0.35',
        glassOpacity: '0.70',
      });

      const stickyBlitCanvas = document.createElement('canvas');
      document.body.appendChild(stickyBlitCanvas);

      compositor = new GpuGlassCompositor(document);
      expect(compositor.isActive()).toBe(true);

      // Simultaneous normal Soft Glass surface + blitted sticky-header rawStagePassthrough + fixed rawStagePassthrough
      compositor.upsertSurface(makeGlassSurface('region-a'));
      compositor.upsertSurface(
        makeGlassSurface('sticky-header-blitted', {
          left: 260,
          top: 46,
          width: 900,
          height: 44,
          rawStagePassthrough: true,
          blitCanvas: stickyBlitCanvas,
          pointLight: false,
        })
      );
      compositor.upsertSurface(
        makeGlassSurface('sticky-header-fixed', {
          left: 260,
          top: 90,
          width: 900,
          height: 40,
          rawStagePassthrough: true,
          pointLight: false,
        })
      );
      compositor.renderNow();

      const pass0Draws = glHarness!.stageNormalizeDraws();
      const rawDraws = glHarness!.rawStageDraws();
      expect(pass0Draws.length).toBeGreaterThanOrEqual(1);
      expect(rawDraws.length).toBeGreaterThanOrEqual(2);
      expect(glHarness!.glassDraws().length).toBeGreaterThanOrEqual(1);

      expect(pass0Draws[pass0Draws.length - 1].uniforms['uStageOpacity']).toBeCloseTo(0.7, 5);
      for (const rawDraw of rawDraws) {
        expect(rawDraw.uniforms['uStageOpacity']).toBeCloseTo(0.35, 5);
      }

      // Live relief update via apogee:stage-frame updates Pass-0 to 0.85 while rawStagePassthrough stays locked at 0.35
      glHarness!.clearDraws();
      stage.setAttribute('data-apogee-stage-glass-opacity', '0.85');
      stage.dispatchEvent(new Event(STAGE_FRAME_EVENT, { bubbles: true }));

      const updatedPass0 = glHarness!.stageNormalizeDraws();
      const updatedRaw = glHarness!.rawStageDraws();
      expect(updatedPass0.length).toBeGreaterThanOrEqual(1);
      expect(updatedPass0[updatedPass0.length - 1].uniforms['uStageOpacity']).toBeCloseTo(0.85, 5);
      expect(updatedRaw.length).toBeGreaterThanOrEqual(1);
      for (const rawDraw of updatedRaw) {
        expect(rawDraw.uniforms['uStageOpacity']).toBeCloseTo(0.35, 5);
      }
      expect(glHarness!.getImageDataCalls()).toBe(0);
    }

    compositor!.dispose();
    compositor = null;
    expect(glHarness!.liveResources()).toEqual({
      programs: 0,
      shaders: 0,
      vaos: 0,
      buffers: 0,
      textures: 0,
      framebuffers: 0,
    });
  });

  it('falls back cleanly to data-apogee-stage-opacity when data-apogee-stage-glass-opacity is absent or malformed', () => {
    const fallbackAttrs: ReadonlyArray<string | null> = [
      null,
      '',
      '   ',
      'NaN',
      'not-a-number',
      'Infinity',
      '-Infinity',
    ];

    for (const badGlassOp of fallbackAttrs) {
      compositor?.dispose();
      document.body.replaceChildren();
      glHarness!.clearDraws();

      mountStage('static-image', makeReadyImage(), {
        opacity: '0.42',
        glassOpacity: badGlassOp,
      });

      compositor = new GpuGlassCompositor(document);
      compositor.upsertSurface(makeGlassSurface('card-fallback'));
      compositor.renderNow();

      const pass0 = glHarness!.stageNormalizeDraws();
      expect(pass0.length).toBeGreaterThanOrEqual(1);
      expect(
        pass0[pass0.length - 1].uniforms['uStageOpacity'],
        `glassOpacity=${String(badGlassOp)} must fall back to 0.42`
      ).toBeCloseTo(0.42, 5);
    }
  });

  it('enforces monotonic tamper guard: clamps glassOpacity upward to >= opacity when lower, and clamps to 1.0 when > 1.0', () => {
    const tamperCases: ReadonlyArray<{
      label: string;
      opacity: string;
      glassOpacity: string;
      expectedPass0: number;
      expectedRaw: number;
    }> = [
      { label: 'lower-than-opacity', opacity: '0.60', glassOpacity: '0.10', expectedPass0: 0.6, expectedRaw: 0.6 },
      { label: 'zero-when-opacity-0.60', opacity: '0.60', glassOpacity: '0', expectedPass0: 0.6, expectedRaw: 0.6 },
      { label: 'negative-glass-opacity', opacity: '0.60', glassOpacity: '-0.5', expectedPass0: 0.6, expectedRaw: 0.6 },
      { label: 'above-one-2.5', opacity: '0.40', glassOpacity: '2.5', expectedPass0: 1.0, expectedRaw: 0.4 },
      { label: 'huge-999', opacity: '0.25', glassOpacity: '999', expectedPass0: 1.0, expectedRaw: 0.25 },
    ];

    for (const tc of tamperCases) {
      compositor?.dispose();
      document.body.replaceChildren();
      glHarness!.clearDraws();

      mountStage('static-image', makeReadyImage(), {
        opacity: tc.opacity,
        glassOpacity: tc.glassOpacity,
      });

      compositor = new GpuGlassCompositor(document);
      compositor.upsertSurface(makeGlassSurface('glass-tamper'));
      compositor.upsertSurface(
        makeGlassSurface('raw-tamper', {
          top: 300,
          rawStagePassthrough: true,
          pointLight: false,
        })
      );
      compositor.renderNow();

      const pass0 = glHarness!.stageNormalizeDraws();
      const raw = glHarness!.rawStageDraws();
      expect(pass0.length).toBeGreaterThanOrEqual(1);
      expect(raw.length).toBeGreaterThanOrEqual(1);
      expect(pass0[pass0.length - 1].uniforms['uStageOpacity'], tc.label).toBeCloseTo(
        tc.expectedPass0,
        5
      );
      expect(raw[raw.length - 1].uniforms['uStageOpacity'], `${tc.label} raw`).toBeCloseTo(
        tc.expectedRaw,
        5
      );
    }
  });

  it('ignores media data-apogee-stage-glass-opacity for procedural CANVAS (aurora-ripple) stages and uses bare opacity', () => {
    mountStage('aurora-ripple', makeReadyCanvas(1280, 720), {
      opacity: '0.50',
      glassOpacity: '0.95',
    });

    compositor = new GpuGlassCompositor(document);
    compositor.upsertSurface(makeGlassSurface('aurora-glass'));
    compositor.upsertSurface(
      makeGlassSurface('aurora-raw', {
        top: 300,
        rawStagePassthrough: true,
        pointLight: false,
      })
    );
    compositor.renderNow();

    const pass0 = glHarness!.stageNormalizeDraws();
    const raw = glHarness!.rawStageDraws();
    expect(pass0.length).toBeGreaterThanOrEqual(1);
    expect(raw.length).toBeGreaterThanOrEqual(1);
    expect(pass0[pass0.length - 1].uniforms['uStageOpacity']).toBeCloseTo(0.5, 5);
    expect(raw[raw.length - 1].uniforms['uStageOpacity']).toBeCloseTo(0.5, 5);
  });
});
