/**
 * Phase 2B Adversarial Verification Suite:
 * - A-4.1: Single-source GLSL parity across `GlassPointLightEngine` & `GpuGlassCompositor`
 *          (including unified `max(1.0, armW)` / `max(1.0, armH)` clamping in `evalLPanelSdf`)
 *          and live runtime coupling to `OPTICAL_TRANSPORT_CONSTANTS`.
 * - A-4.2: Shared `DampedCursorController` asymmetric `14/9` envelope dynamics, `0.08px`/`0.002`
 *          snap thresholds, hostile input safety, and live dual-engine trajectory bit-parity.
 * - A-4.3: `SoftGlassEngine.acquireGpuGlass` / `enableGpuGlass` ref-counted lease lifecycle,
 *          epoch isolation, `AbortSignal` cleanup, and zero callback/GPU compositor leaks.
 * - A-4.4: Typed `GpuGlassSurfaceDescriptor.borderLeftPx` / `borderTopPx` alignment, structural
 *          equality tracking, hostile value clamping, cross-frame stripping, and removal of the
 *          `data-apogee-border-l/t` DOM attribute side-channel.
 * - B-4:   Canonical `@apogee/soft-glass` color parser (`color-parse.ts`) & Aurora palettes parity.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CURSOR_DAMPER_CONSTANTS,
  DEFAULT_RGB01_FALLBACK,
  DampedCursorController,
  GPU_GLASS_CANVAS_ID,
  GlassPointLightEngine,
  GpuGlassCompositor,
  OPTICAL_TRANSPORT_CONSTANTS,
  STAGE_ELEMENT_ID,
  SoftGlassEngine,
  clampGpuGlassSurfaceToBounds,
  clearSoftGlassModuleCaches,
  getSharedSoftGlassEngine,
  getSharedSoftGlassRefCount,
  parseCssColorToRgb01,
  parseCssColorToRgb255,
  parseCssColorToRgbChannels,
  releaseSharedSoftGlassEngine,
  sameGpuSurfaceDescriptor,
  type GpuGlassSurfaceDescriptor,
} from '../index';
import {
  GLSL_APPLY_BEER_LAMBERT_GLASS_TINT,
  GLSL_BEVEL_REFRACT_CONE_LINES,
  GLSL_BEVEL_SLAB_THICKNESS_EXPR,
  GLSL_MAX_RANGE_SCALE,
  GLSL_TPDF_DITHER_SCALE,
  formatGlslFloat,
} from '../glsl-shared';
import { parseCssColorToRgb01 as parseAuroraCssColorToRgb01 } from '../../../plugins/wallpaper/src/aurora-ripple/palettes';

interface ManualRafHarness {
  flushAll(maxSteps?: number, stepMs?: number): number;
  stepOnce(stepMs?: number): boolean;
  pendingCount(): number;
  restore(): void;
}

function installManualRaf(): ManualRafHarness {
  const origRaf = globalThis.requestAnimationFrame;
  const origCaf = globalThis.cancelAnimationFrame;
  const origWinRaf = window.requestAnimationFrame;
  const origWinCaf = window.cancelAnimationFrame;
  const perfNowSpy = vi.spyOn(performance, 'now');

  let nextId = 1;
  let now = 1000;
  perfNowSpy.mockImplementation(() => now);
  const queue = new Map<number, FrameRequestCallback>();

  const raf = (cb: FrameRequestCallback): number => {
    const id = nextId++;
    queue.set(id, cb);
    return id;
  };
  const caf = (id: number): void => {
    queue.delete(id);
  };

  globalThis.requestAnimationFrame = raf;
  globalThis.cancelAnimationFrame = caf;
  window.requestAnimationFrame = raf;
  window.cancelAnimationFrame = caf;

  const stepOnce = (stepMs = 16): boolean => {
    if (queue.size === 0) return false;
    now += stepMs;
    const entries = Array.from(queue.entries());
    queue.clear();
    for (const [, cb] of entries) {
      cb(now);
    }
    return true;
  };

  return {
    stepOnce,
    flushAll(maxSteps = 200, stepMs = 16): number {
      let ran = 0;
      while (queue.size > 0 && ran < maxSteps) {
        stepOnce(stepMs);
        ran += 1;
      }
      return ran;
    },
    pendingCount: () => queue.size,
    restore(): void {
      queue.clear();
      perfNowSpy.mockRestore();
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCaf;
      window.requestAnimationFrame = origWinRaf;
      window.cancelAnimationFrame = origWinCaf;
    },
  };
}

function setViewportSize(w: number, h: number, dpr = 1): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: w });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: h });
  Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: dpr });
  Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: w });
  Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: h });
}

function mockLayoutBox(
  el: HTMLElement,
  rect: { left: number; top: number; width: number; height: number }
): void {
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      x: rect.left,
      y: rect.top,
      toJSON: () => rect,
    }),
  });
  Object.defineProperty(el, 'offsetWidth', { configurable: true, value: rect.width });
  Object.defineProperty(el, 'offsetHeight', { configurable: true, value: rect.height });
}

interface CapturedDrawRecord {
  canvasId: string;
  isGlassProgram: boolean;
  isPointLightProgram: boolean;
  lightPos: [number, number] | null;
  intensity: number | null;
}

interface SpyWebGL2Harness {
  readonly fragmentShaders: Array<{ canvasId: string; source: string }>;
  readonly draws: CapturedDrawRecord[];
  readonly blit2dCalls: Array<{ canvas: HTMLCanvasElement; clearCount: number; drawCount: number }>;
  contextCreations(): number;
  liveResources(): {
    programs: number;
    shaders: number;
    vaos: number;
    buffers: number;
    textures: number;
    framebuffers: number;
  };
  restore(): void;
}

function installSpyWebGL2(): SpyWebGL2Harness {
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  const fragmentShaders: Array<{ canvasId: string; source: string }> = [];
  const draws: CapturedDrawRecord[] = [];
  const blitMap = new Map<HTMLCanvasElement, { canvas: HTMLCanvasElement; clearCount: number; drawCount: number }>();

  let contextCreations = 0;
  const livePrograms = new Set<object>();
  const liveShaders = new Set<object>();
  const liveVaos = new Set<object>();
  const liveBuffers = new Set<object>();
  const liveTextures = new Set<object>();
  const liveFbos = new Set<object>();

  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement,
    contextId: string
  ) {
    if (contextId === '2d') {
      let rec = blitMap.get(this);
      if (!rec) {
        rec = { canvas: this, clearCount: 0, drawCount: 0 };
        blitMap.set(this, rec);
      }
      const tracked = rec;
      return {
        clearRect: vi.fn(() => {
          tracked.clearCount += 1;
        }),
        drawImage: vi.fn(() => {
          tracked.drawCount += 1;
        }),
        save: vi.fn(),
        restore: vi.fn(),
        fillRect: vi.fn(),
        createImageData: vi.fn((w: number, h: number) => ({
          width: w,
          height: h,
          data: new Uint8ClampedArray(w * h * 4),
        })),
        putImageData: vi.fn(),
        createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
      } as unknown as CanvasRenderingContext2D;
    }

    if (contextId !== 'webgl2') {
      return null;
    }

    contextCreations += 1;
    const canvas = this;
    const shaderKind = new Map<object, number>();
    const shaderSrc = new Map<object, string>();
    const programFragSrc = new Map<object, string>();
    const locName = new Map<object, string>();
    const uniformVals = new Map<string, unknown>();
    let activeProgram: object | null = null;

    const gl = {
      VERTEX_SHADER: 0x8b31,
      FRAGMENT_SHADER: 0x8b30,
      COMPILE_STATUS: 0x8b81,
      LINK_STATUS: 0x8b82,
      ARRAY_BUFFER: 0x8892,
      STATIC_DRAW: 0x88e4,
      FLOAT: 0x1406,
      TEXTURE_2D: 0x0de1,
      TEXTURE0: 0x84c0,
      TEXTURE1: 0x84c1,
      TEXTURE2: 0x84c2,
      TEXTURE3: 0x84c3,
      TEXTURE4: 0x84c4,
      TEXTURE_MIN_FILTER: 0x2801,
      TEXTURE_MAG_FILTER: 0x2800,
      TEXTURE_WRAP_S: 0x2802,
      TEXTURE_WRAP_T: 0x2803,
      LINEAR: 0x2601,
      NEAREST: 0x2600,
      CLAMP_TO_EDGE: 0x812f,
      REPEAT: 0x2901,
      RGBA: 0x1908,
      RGBA8: 0x8058,
      RGBA16F: 0x881a,
      HALF_FLOAT: 0x140b,
      UNSIGNED_BYTE: 0x1401,
      FRAMEBUFFER: 0x8d40,
      COLOR_ATTACHMENT0: 0x8ce0,
      FRAMEBUFFER_COMPLETE: 0x8cd5,
      UNPACK_FLIP_Y_WEBGL: 0x9240,
      BLEND: 0x0be2,
      SCISSOR_TEST: 0x0c11,
      ONE: 1,
      ONE_MINUS_SRC_ALPHA: 0x0303,
      SRC_ALPHA: 0x0302,
      COLOR_BUFFER_BIT: 0x4000,
      TRIANGLE_STRIP: 0x0005,
      TRIANGLES: 0x0004,
      getExtension: vi.fn((name: string) =>
        name === 'EXT_color_buffer_float'
          ? {}
          : name === 'WEBGL_lose_context'
            ? { loseContext: vi.fn() }
            : null
      ),
      isContextLost: vi.fn(() => false),
      createShader: vi.fn((type: number) => {
        const s = { kind: 'shader', type };
        liveShaders.add(s);
        shaderKind.set(s, type);
        return s;
      }),
      shaderSource: vi.fn((s: object, src: string) => {
        shaderSrc.set(s, src);
        if (shaderKind.get(s) === 0x8b30) {
          fragmentShaders.push({ canvasId: canvas.id || canvas.className || 'offscreen', source: src });
        }
      }),
      compileShader: vi.fn(),
      getShaderParameter: vi.fn(() => true),
      getShaderInfoLog: vi.fn(() => ''),
      deleteShader: vi.fn((s: object) => {
        liveShaders.delete(s);
      }),
      createProgram: vi.fn(() => {
        const p = { kind: 'program' };
        livePrograms.add(p);
        return p;
      }),
      attachShader: vi.fn((p: object, s: object) => {
        if (shaderKind.get(s) === 0x8b30) {
          programFragSrc.set(p, shaderSrc.get(s) ?? '');
        }
      }),
      bindAttribLocation: vi.fn(),
      linkProgram: vi.fn(),
      getProgramParameter: vi.fn(() => true),
      getProgramInfoLog: vi.fn(() => ''),
      deleteProgram: vi.fn((p: object) => {
        livePrograms.delete(p);
      }),
      useProgram: vi.fn((p: object | null) => {
        activeProgram = p;
      }),
      getUniformLocation: vi.fn((_p: object, name: string) => {
        const loc = { name };
        locName.set(loc, name);
        return loc;
      }),
      getAttribLocation: vi.fn(() => 0),
      uniform1i: vi.fn((loc: object | null, v: number) => {
        if (loc) uniformVals.set(locName.get(loc) ?? '', v);
      }),
      uniform1f: vi.fn((loc: object | null, v: number) => {
        if (loc) uniformVals.set(locName.get(loc) ?? '', v);
      }),
      uniform2f: vi.fn((loc: object | null, x: number, y: number) => {
        if (loc) uniformVals.set(locName.get(loc) ?? '', [x, y]);
      }),
      uniform3f: vi.fn((loc: object | null, x: number, y: number, z: number) => {
        if (loc) uniformVals.set(locName.get(loc) ?? '', [x, y, z]);
      }),
      uniform4f: vi.fn((loc: object | null, x: number, y: number, z: number, w: number) => {
        if (loc) uniformVals.set(locName.get(loc) ?? '', [x, y, z, w]);
      }),
      uniform1fv: vi.fn(),
      uniform4fv: vi.fn(),
      createVertexArray: vi.fn(() => {
        const v = { kind: 'vao' };
        liveVaos.add(v);
        return v;
      }),
      bindVertexArray: vi.fn(),
      deleteVertexArray: vi.fn((v: object) => {
        liveVaos.delete(v);
      }),
      createBuffer: vi.fn(() => {
        const b = { kind: 'buf' };
        liveBuffers.add(b);
        return b;
      }),
      bindBuffer: vi.fn(),
      bufferData: vi.fn(),
      deleteBuffer: vi.fn((b: object) => {
        liveBuffers.delete(b);
      }),
      enableVertexAttribArray: vi.fn(),
      vertexAttribPointer: vi.fn(),
      createTexture: vi.fn(() => {
        const t = { kind: 'tex' };
        liveTextures.add(t);
        return t;
      }),
      activeTexture: vi.fn(),
      bindTexture: vi.fn(),
      texParameteri: vi.fn(),
      pixelStorei: vi.fn(),
      texImage2D: vi.fn(),
      deleteTexture: vi.fn((t: object) => {
        liveTextures.delete(t);
      }),
      createFramebuffer: vi.fn(() => {
        const f = { kind: 'fbo' };
        liveFbos.add(f);
        return f;
      }),
      bindFramebuffer: vi.fn(),
      framebufferTexture2D: vi.fn(),
      checkFramebufferStatus: vi.fn(() => 0x8cd5),
      deleteFramebuffer: vi.fn((f: object) => {
        liveFbos.delete(f);
      }),
      viewport: vi.fn(),
      scissor: vi.fn(),
      enable: vi.fn(),
      disable: vi.fn(),
      blendFunc: vi.fn(),
      blendFuncSeparate: vi.fn(),
      clearColor: vi.fn(),
      clear: vi.fn(),
      drawArrays: vi.fn(() => {
        const src = activeProgram ? (programFragSrc.get(activeProgram) ?? '') : '';
        const isGlassProgram = src.includes('uTexInterior');
        const isPointLightProgram = src.includes('uRenderRole');
        const lightPosVal = uniformVals.get('uLightPos');
        const intensityVal = uniformVals.get('uIntensity');
        draws.push({
          canvasId: canvas.id || canvas.className || 'offscreen',
          isGlassProgram,
          isPointLightProgram,
          lightPos: Array.isArray(lightPosVal) ? [lightPosVal[0], lightPosVal[1]] : null,
          intensity: typeof intensityVal === 'number' ? intensityVal : null,
        });
      }),
    };

    return gl as unknown as WebGL2RenderingContext;
  });

  return {
    fragmentShaders,
    draws,
    get blit2dCalls() {
      return Array.from(blitMap.values());
    },
    contextCreations: () => contextCreations,
    liveResources: () => ({
      programs: livePrograms.size,
      shaders: liveShaders.size,
      vaos: liveVaos.size,
      buffers: liveBuffers.size,
      textures: liveTextures.size,
      framebuffers: liveFbos.size,
    }),
    restore(): void {
      HTMLCanvasElement.prototype.getContext = origGetContext;
    },
  };
}

function extractGlslFunction(src: string, fnName: string): string | null {
  const re = new RegExp(`\\b[A-Za-z_][A-Za-z0-9_]*\\s+${fnName}\\s*\\([^)]*\\)\\s*\\{`);
  const m = re.exec(src);
  if (!m) return null;
  const openIdx = m.index + m[0].length - 1;
  let depth = 0;
  for (let i = openIdx; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(m.index, i + 1);
    }
  }
  return null;
}

function mountStage(kind = 'aurora-ripple'): { stage: HTMLDivElement; root: HTMLDivElement } {
  const stage = document.createElement('div');
  stage.id = STAGE_ELEMENT_ID;
  stage.setAttribute('data-apogee-stage-kind', kind);
  stage.setAttribute('data-apogee-stage-opacity', '1');
  const stageCanvas = document.createElement('canvas');
  stageCanvas.width = 1440;
  stageCanvas.height = 900;
  stage.appendChild(stageCanvas);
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
    left: 100,
    top: 100,
    width: 300,
    height: 160,
    cornerRadius: 16,
    squircleExponent: 2.0,
    pointLight: true,
    ...overrides,
  };
}

describe('Phase 2B Adversarial: A-4.1 Single-Source GLSL & optical-transport.ts Runtime Coupling', () => {
  let raf: ManualRafHarness;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    setViewportSize(1440, 900, 1);
    raf = installManualRaf();
  });

  afterEach(() => {
    raf.restore();
    vi.restoreAllMocks();
    clearSoftGlassModuleCaches();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('compiles character-for-character identical shared SDF, RGSS/rim, TPDF, and Point-Light GLSL functions across BOTH engines and couples OPTICAL_TRANSPORT_CONSTANTS live into GpuGlassCompositor', () => {
    const spy = installSpyWebGL2();
    const { root } = mountStage();
    const compositor = new GpuGlassCompositor(document);
    const sg = new SoftGlassEngine(document, { sdfMapMode: 'data-url' });
    try {
      compositor.upsertSurface(makeSurface('gpu-1'));
      compositor.setCursor(160, 140, true, true);
      raf.flushAll();

      const el = document.createElement('div');
      mockLayoutBox(el, { left: 100, top: 100, width: 300, height: 160 });
      root.appendChild(el);
      sg.attachSurface(el, { viewportCulling: false, pointLight: true, pointLightLayer: 'local-underlay' });
      sg.setPointLightCursor(160, 140, true, true);
      raf.flushAll();

      const gpuFrag = spy.fragmentShaders.find((s) => s.source.includes('uTexInterior'))?.source;
      const plFrag = spy.fragmentShaders.find((s) => s.source.includes('uRenderRole'))?.source;
      expect(gpuFrag).toBeDefined();
      expect(plFrag).toBeDefined();

      const sharedFunctions = [
        'safePow',
        'evalSquircleSdf',
        'evalOpenRectSdf',
        'blendInteriorIntersection',
        'evalHollowRectSdf',
        'evalLPanelSdf',
        'evalHexagonSdf',
        'evalCurrentShapeSdf',
        'evalSignedDepth',
        'evalRimHairlineAt',
        'evalOuterMicroHaloAt',
        'evalTpdfUnitNoise',
        'evalChamferSheen',
        'evalPointLightField',
        'evalPointLightAdditiveRgb',
        'evalPointLightRimDim',
      ];
      for (const fn of sharedFunctions) {
        const gpuDef = extractGlslFunction(gpuFrag!, fn);
        const plDef = extractGlslFunction(plFrag!, fn);
        expect(gpuDef, `GpuGlassCompositor missing ${fn}`).not.toBeNull();
        expect(plDef, `GlassPointLightEngine missing ${fn}`).not.toBeNull();
        expect(plDef, `GLSL drift detected in ${fn} between PointLight and GpuGlassCompositor`).toBe(gpuDef);
      }

      // Verify formatted GLSL float helper never emits bare integers (ESSL 3.00 strict float typing)
      expect(formatGlslFloat(2)).toBe('2.0');
      expect(formatGlslFloat(0)).toBe('0.0');
      expect(formatGlslFloat(1e-5)).toBe('1e-5');
      expect(GLSL_MAX_RANGE_SCALE).toMatch(/\.|e/i);
      expect(GLSL_TPDF_DITHER_SCALE).toContain('/ 255.0');

      // Specifically prove BOTH engines clamp max(1.0, armW) & max(1.0, armH) in evalLPanelSdf closed branch
      const plLPanel = extractGlslFunction(plFrag!, 'evalLPanelSdf')!;
      expect(plLPanel).toContain('max(1.0, armW)');
      expect(plLPanel).toContain('max(1.0, armH)');

      // Prove runtime coupling of optical-transport.ts constants directly into GpuGlassCompositor GLSL
      expect(gpuFrag!).toContain(GLSL_APPLY_BEER_LAMBERT_GLASS_TINT);
      expect(gpuFrag!).toContain(GLSL_BEVEL_REFRACT_CONE_LINES);
      expect(gpuFrag!).toContain(GLSL_BEVEL_SLAB_THICKNESS_EXPR);
      expect(OPTICAL_TRANSPORT_CONSTANTS.bevelConeMaxClarity).toBe(0.62);
      expect(OPTICAL_TRANSPORT_CONSTANTS.beerLambertAbsorptionGain).toBe(1.65);
    } finally {
      compositor.dispose();
      sg.dispose();
      spy.restore();
    }
  });
});

describe('Phase 2B Adversarial: A-4.2 Shared DampedCursorController & Dual-Engine Trajectory Parity', () => {
  let raf: ManualRafHarness;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    setViewportSize(1440, 900, 1);
    raf = installManualRaf();
  });

  afterEach(() => {
    raf.restore();
    vi.restoreAllMocks();
    clearSoftGlassModuleCaches();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('enforces asymmetric 14/9 attack/release rates, 0.08px/0.002 snap thresholds, re-entry teleport only when fully faded, and NaN/Infinity hostility immunity', () => {
    const ctrl = new DampedCursorController();
    expect(ctrl.isSettled).toBe(true);
    expect(ctrl.envelope).toBe(0);

    // Hostile NaN/Infinity insideViewport=true must be ignored cleanly
    expect(ctrl.setCursor(Number.NaN, 100, true, false).accepted).toBe(false);
    expect(ctrl.setCursor(100, Number.POSITIVE_INFINITY, true, false).accepted).toBe(false);
    expect(ctrl.hasCursor).toBe(false);

    // Attack rate (14 s^-1) vs release rate (9 s^-1) on identical dt=0.016s
    const attackCtrl = new DampedCursorController();
    attackCtrl.setCursor(200, 200, true, false);
    const attackStep = attackCtrl.step(0.016, 18);
    expect(attackStep.envelope).toBeCloseTo(1 - Math.exp(-CURSOR_DAMPER_CONSTANTS.envelopeAttackRate * 0.016), 10);

    const releaseCtrl = new DampedCursorController();
    releaseCtrl.setCursor(200, 200, true, true);
    releaseCtrl.setCursor(200, 200, false, false);
    const releaseStep = releaseCtrl.step(0.016, 18);
    expect(1 - releaseStep.envelope).toBeCloseTo(
      1 - Math.exp(-CURSOR_DAMPER_CONSTANTS.envelopeReleaseRate * 0.016),
      10
    );
    expect(attackStep.envelope).toBeGreaterThan(1 - releaseStep.envelope);

    // Mid-fade-out re-entry smoothly damps position from still-visible location (no jarring snap)
    releaseCtrl.setCursor(500, 400, true, false);
    expect(releaseCtrl.x).toBe(200);
    expect(releaseCtrl.y).toBe(200);

    // Full fade-out snaps cleanly to 0 at <= 0.002 and re-entry teleports position cleanly while attacking envelope
    releaseCtrl.setCursor(500, 400, false, false);
    let steps = 0;
    let last = releaseCtrl.step(0.016, 18);
    while (last.animating && steps < 200) {
      last = releaseCtrl.step(0.016, 18);
      steps += 1;
    }
    expect(last.fadedOut).toBe(true);
    expect(releaseCtrl.envelope).toBe(0);
    expect(releaseCtrl.isSettled).toBe(true);

    releaseCtrl.setCursor(900, 700, true, false);
    expect(releaseCtrl.x).toBe(900);
    expect(releaseCtrl.y).toBe(700);
    expect(releaseCtrl.envelope).toBe(0);

    // Hostile step inputs (NaN / negative / huge dt & damping) stay strictly finite & bounded
    for (const badDt of [Number.NaN, -5, 0, 1e9, Number.POSITIVE_INFINITY]) {
      for (const badDamp of [Number.NaN, -10, 0, 1e6, Number.POSITIVE_INFINITY]) {
        const res = releaseCtrl.step(badDt, badDamp);
        expect(Number.isFinite(res.x)).toBe(true);
        expect(Number.isFinite(res.y)).toBe(true);
        expect(Number.isFinite(res.envelope)).toBe(true);
        expect(res.envelope).toBeGreaterThanOrEqual(0);
        expect(res.envelope).toBeLessThanOrEqual(1);
      }
    }
  });

  it('produces bit-identical per-frame cursor position & intensity trajectories and identical 0-FPS convergence frame counts across GlassPointLightEngine and GpuGlassCompositor', () => {
    const spy = installSpyWebGL2();
    const { root } = mountStage();
    const compositor = new GpuGlassCompositor(document);
    const pl = new GlassPointLightEngine(document, { config: 'prism-sectoral' });
    try {
      const box = { left: 100, top: 100, width: 400, height: 240 };
      const el = document.createElement('div');
      mockLayoutBox(el, box);
      root.appendChild(el);

      compositor.upsertSurface(makeSurface('gpu-card', box));
      pl.syncSurface({
        element: el,
        enabled: true,
        pointLightLayer: 'root-underlay',
        culledByViewport: false,
        localWidth: box.width,
        localHeight: box.height,
        quantizedWidth: box.width,
        quantizedHeight: box.height,
        cornerRadius: 16,
        squircleExponent: 2.0,
        bevelWidth: 24,
        shape: { kind: 'rect' },
      });

      // Seed both engines identically at (160, 160), immediate=true, and settle initial build
      compositor.setCursor(160, 160, true, true);
      pl.setCursor(160, 160, true, true);
      raf.flushAll();
      expect(compositor.getStats().running).toBe(false);
      expect(pl.getStats().active).toBe(false);

      // Move cursor smoothly to (380, 260) on BOTH engines simultaneously and trace every frame
      spy.draws.length = 0;
      compositor.setCursor(380, 260, true, false);
      pl.setCursor(380, 260, true, false);

      const gpuMoveFrames: Array<{ x: number; y: number; intensity: number }> = [];
      const plMoveFrames: Array<{ x: number; y: number; intensity: number }> = [];
      let frames = 0;
      while (raf.stepOnce(16) && frames < 150) {
        frames += 1;
        const gDraw = [...spy.draws].reverse().find((d) => d.isGlassProgram);
        const pDraw = [...spy.draws].reverse().find((d) => d.isPointLightProgram);
        if (gDraw?.lightPos && gDraw.intensity !== null) {
          gpuMoveFrames.push({ x: gDraw.lightPos[0], y: gDraw.lightPos[1], intensity: gDraw.intensity });
        }
        if (pDraw?.lightPos && pDraw.intensity !== null) {
          plMoveFrames.push({ x: pDraw.lightPos[0], y: pDraw.lightPos[1], intensity: pDraw.intensity });
        }
        spy.draws.length = 0;
      }

      expect(gpuMoveFrames.length).toBeGreaterThan(5);
      expect(gpuMoveFrames.length).toBe(plMoveFrames.length);
      for (let i = 0; i < gpuMoveFrames.length; i += 1) {
        expect(gpuMoveFrames[i].x).toBeCloseTo(plMoveFrames[i].x, 10);
        expect(gpuMoveFrames[i].y).toBeCloseTo(plMoveFrames[i].y, 10);
        expect(gpuMoveFrames[i].intensity).toBeCloseTo(plMoveFrames[i].intensity, 10);
      }
      // Final frame snapped exactly onto target (380, 260) and BOTH engines hard-sleep at 0 FPS
      expect(gpuMoveFrames.at(-1)!.x).toBe(380);
      expect(gpuMoveFrames.at(-1)!.y).toBe(260);
      expect(compositor.getStats().running).toBe(false);
      expect(pl.getStats().active).toBe(false);

      // Pointer leave -> BOTH decay at identical 9 s^-1 release curve and stop together at 0 FPS
      spy.draws.length = 0;
      compositor.setCursor(380, 260, false, false);
      pl.setCursor(380, 260, false, false);

      let gpuDecayCount = 0;
      let plDecayCount = 0;
      let step = 0;
      while (raf.stepOnce(16) && step < 150) {
        step += 1;
        const gDraw = [...spy.draws].reverse().find((d) => d.isGlassProgram);
        const pDraw = [...spy.draws].reverse().find((d) => d.isPointLightProgram);
        if (gDraw && (gDraw.intensity ?? 0) > 0) gpuDecayCount += 1;
        if (pDraw && (pDraw.intensity ?? 0) > 0) plDecayCount += 1;
        if (gDraw && pDraw && (gDraw.intensity ?? 0) > 0 && (pDraw.intensity ?? 0) > 0) {
          expect(gDraw.intensity!).toBeCloseTo(pDraw.intensity!, 5);
        }
        spy.draws.length = 0;
      }
      expect(gpuDecayCount).toBeGreaterThan(5);
      expect(gpuDecayCount).toBe(plDecayCount);
      expect(compositor.getStats().running).toBe(false);
      expect(pl.getStats().active).toBe(false);
    } finally {
      compositor.dispose();
      pl.dispose();
      spy.restore();
    }
  });

  it('wakes cursor attack when setCursor precedes immediate replaceOwnerSurfaces, enforces 0-FPS idle on suspended/settled/outside duplicate cursors, and keeps SoftGlassEngine bit-identical across suspend/resume & clock skew', () => {
    const spy = installSpyWebGL2();
    const { root } = mountStage();
    const compositor = new GpuGlassCompositor(document);
    try {
      // 1. setCursor BEFORE first surface + immediate replaceOwnerSurfaces MUST arm & attack 0 -> 1
      compositor.setCursor(220, 160, true, false);
      compositor.replaceOwnerSurfaces('primary-cards', [makeSurface('late-card')], undefined, true);
      expect(compositor.getStats().running).toBe(true);
      const attackFrames = raf.flushAll(150, 16);
      expect(attackFrames).toBeGreaterThan(5);
      const litDraw = [...spy.draws].reverse().find((d) => d.isGlassProgram);
      expect(litDraw?.intensity ?? 0).toBeGreaterThan(1.0);
      expect(compositor.getStats().running).toBe(false);

      // 2. Strict 0-FPS idle invariant on duplicate settled cursor, suspended cursor, and outside cursor
      const rendersSettled = compositor.getStats().frameRenders;
      compositor.setCursor(220, 160, true, false);
      expect(compositor.getStats().running).toBe(false);
      expect(raf.pendingCount()).toBe(0);
      expect(compositor.getStats().frameRenders).toBe(rendersSettled);

      compositor.setSuspended(true);
      compositor.setCursor(350, 220, true, false);
      expect(compositor.getStats().running).toBe(false);
      expect(raf.pendingCount()).toBe(0);
      expect(compositor.getStats().frameRenders).toBe(rendersSettled);

      compositor.setSuspended(false);
      raf.flushAll(150, 16);
      // After suspend/resume at moved spot (350, 220), light must snap invisibly to (350, 220) without streaking from (220, 160)
      const resumeDraw = [...spy.draws].reverse().find((d) => d.isGlassProgram);
      expect(resumeDraw?.lightPos).toEqual([350, 220]);

      // Fade out outside, then send repeated outside moves -> ZERO rAF wakeups or GPU redraws
      compositor.setCursor(350, 220, false, false);
      raf.flushAll(150, 16);
      const rendersAfterFade = compositor.getStats().frameRenders;
      compositor.setCursor(-9999, -9999, false, false);
      compositor.setCursor(500, 500, false, false);
      expect(compositor.getStats().running).toBe(false);
      expect(raf.pendingCount()).toBe(0);
      expect(compositor.getStats().frameRenders).toBe(rendersAfterFade);
    } finally {
      compositor.dispose();
    }

    // 3. SoftGlassEngine shares one timestamp across svg + gpuGlass even if performance.now() ticks between calls,
    //    and both engines zero envelope on suspend & attack in lockstep on resume!
    const engine = new SoftGlassEngine(document, { sdfMapMode: 'data-url' });
    try {
      const box = { left: 100, top: 100, width: 400, height: 240 };
      const el = document.createElement('div');
      mockLayoutBox(el, box);
      root.appendChild(el);
      engine.attachSurface(el, { viewportCulling: false, pointLight: true, pointLightLayer: 'root-underlay' });
      const lease = engine.acquireGpuGlass();
      expect(lease.active).toBe(true);
      engine.upsertGpuSurface(makeSurface('sync-card', box));
      engine.setPointLightCursor(160, 160, true, true);
      raf.flushAll();

      // Suspend -> move cursor to (360, 220) -> resume while performance.now() drifts +12ms per read
      engine.setSuspended(true);
      expect(engine.getPointLightStats().envelope).toBe(0);
      engine.setPointLightCursor(360, 220, true, false);
      spy.draws.length = 0;

      const baseNow = performance.now();
      let driftReads = 0;
      const driftSpy = vi.spyOn(performance, 'now').mockImplementation(() => {
        const val = baseNow + driftReads * 12;
        driftReads += 1;
        return val;
      });
      try {
        engine.setSuspended(false);
      } finally {
        driftSpy.mockRestore();
      }
      // First frame and every subsequent frame MUST match bit-for-bit across Tier-1 GPU & Tier-2 SVG
      let frames = 0;
      let matchedFrames = 0;
      while (raf.stepOnce(16) && frames < 150) {
        frames += 1;
        const gDraw = [...spy.draws].reverse().find((d) => d.isGlassProgram);
        const pDraw = [...spy.draws].reverse().find((d) => d.isPointLightProgram);
        if (gDraw?.lightPos && pDraw?.lightPos && gDraw.intensity !== null && pDraw.intensity !== null) {
          matchedFrames += 1;
          expect(gDraw.lightPos[0]).toBeCloseTo(360, 8);
          expect(gDraw.lightPos[1]).toBeCloseTo(220, 8);
          expect(pDraw.lightPos[0]).toBeCloseTo(360, 8);
          expect(pDraw.lightPos[1]).toBeCloseTo(220, 8);
          expect(gDraw.intensity).toBeCloseTo(pDraw.intensity, 10);
        }
        spy.draws.length = 0;
      }
      expect(matchedFrames).toBeGreaterThan(5);
      lease.release();
    } finally {
      engine.dispose();
      spy.restore();
    }
  });
});

describe('Phase 2B Adversarial: A-4.3 SoftGlassEngine GPU Lease Lifecycle & Zero Callback Leak', () => {
  let raf: ManualRafHarness;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    setViewportSize(1440, 900, 1);
    raf = installManualRaf();
  });

  afterEach(() => {
    while (getSharedSoftGlassRefCount(document) > 0) {
      releaseSharedSoftGlassEngine(document);
    }
    raf.restore();
    vi.restoreAllMocks();
    clearSoftGlassModuleCaches();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('tears down GpuGlassCompositor immediately on lease.release() while Console retains shared SoftGlassEngine, with 0 leaked callbacks across 10 Stage cycles', () => {
    const spy = installSpyWebGL2();
    mountStage();
    try {
      // Console retains shared engine (refCount = 1, zero GPU glass)
      const consoleEngine = getSharedSoftGlassEngine(document);
      expect(getSharedSoftGlassRefCount(document)).toBe(1);
      expect(consoleEngine.isGpuGlassActive()).toBe(false);
      expect(consoleEngine.getGpuGlassRefCount()).toBe(0);

      let totalCallbackHits = 0;
      let activeCycleHits = 0;

      for (let cycle = 0; cycle < 10; cycle += 1) {
        const stageEngine = getSharedSoftGlassEngine(document);
        expect(stageEngine).toBe(consoleEngine);
        expect(getSharedSoftGlassRefCount(document)).toBe(2);

        const thisCycle = cycle;
        let currentCycle = thisCycle;
        const lease = stageEngine.acquireGpuGlass(() => {
          totalCallbackHits += 1;
          if (currentCycle === thisCycle) {
            activeCycleHits += 1;
          }
        });
        expect(lease.active).toBe(true);
        expect(stageEngine.isGpuGlassActive()).toBe(true);
        expect(stageEngine.getGpuGlassRefCount()).toBe(1);
        stageEngine.upsertGpuSurface(makeSurface('region-a'));
        raf.flushAll();
        expect(document.getElementById(GPU_GLASS_CANVAS_ID)).not.toBeNull();

        // Trigger context loss -> ONLY this single active lease's callback must fire (never old cycles)
        const gpuCanvas = document.getElementById(GPU_GLASS_CANVAS_ID)!;
        const beforeTotal = totalCallbackHits;
        const beforeActive = activeCycleHits;
        gpuCanvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
        expect(totalCallbackHits - beforeTotal).toBe(1);
        expect(activeCycleHits - beforeActive).toBe(1);

        // Stage turns OFF while Console remains open -> lease.release() disposes GpuGlassCompositor!
        currentCycle = -1;
        lease.release();
        lease.release(); // strictly idempotent
        releaseSharedSoftGlassEngine(document);

        expect(getSharedSoftGlassRefCount(document)).toBe(1);
        expect(consoleEngine.isDisposed()).toBe(false);
        expect(consoleEngine.isGpuGlassActive()).toBe(false);
        expect(consoleEngine.getGpuGlassRefCount()).toBe(0);
        expect(consoleEngine.getGpuGlassStats()).toBeNull();
        expect(document.getElementById(GPU_GLASS_CANVAS_ID)).toBeNull();
        expect(spy.liveResources()).toEqual({
          programs: 0,
          shaders: 0,
          vaos: 0,
          buffers: 0,
          textures: 0,
          framebuffers: 0,
        });
      }
      expect(totalCallbackHits).toBe(10);
    } finally {
      while (getSharedSoftGlassRefCount(document) > 0) {
        releaseSharedSoftGlassEngine(document);
      }
      spy.restore();
    }
  });

  it('isolates duplicate callbacks across independent leases, guards stale leases across disposeGpuGlass epochs, and honors AbortSignal auto-release', () => {
    const spy = installSpyWebGL2();
    mountStage();
    const engine = new SoftGlassEngine(document);
    try {
      // 1. Pre-aborted signal creates ZERO WebGL2 contexts and registers ZERO callbacks
      const preAborted = new AbortController();
      preAborted.abort();
      const deadLease = engine.acquireGpuGlass(() => {
        throw new Error('must never run');
      }, preAborted.signal);
      expect(deadLease.active).toBe(false);
      expect(engine.getGpuGlassRefCount()).toBe(0);
      expect(spy.contextCreations()).toBe(0);

      // 2. Two independent leases sharing the SAME callback reference unsubscribe independently
      const calls: boolean[] = [];
      const sharedCb = (active: boolean) => calls.push(active);
      const leaseA = engine.acquireGpuGlass(sharedCb);
      const leaseB = engine.acquireGpuGlass(sharedCb);
      expect(engine.getGpuGlassRefCount()).toBe(2);
      engine.upsertGpuSurface(makeSurface('s1'));
      raf.flushAll();

      const canvas1 = document.getElementById(GPU_GLASS_CANVAS_ID)!;
      canvas1.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
      expect(calls).toEqual([false, false]);

      // Releasing leaseA removes only leaseA's callback and keeps GPU alive for leaseB
      calls.length = 0;
      leaseA.release();
      expect(engine.getGpuGlassRefCount()).toBe(1);
      expect(document.getElementById(GPU_GLASS_CANVAS_ID)).toBe(canvas1);
      canvas1.dispatchEvent(new Event('webglcontextrestored'));
      expect(calls).toEqual([true]);

      // 3. Stale lease from an older epoch MUST NOT kill a fresh epoch after disposeGpuGlass()
      engine.disposeGpuGlass();
      expect(engine.getGpuGlassRefCount()).toBe(0);
      const acNew = new AbortController();
      expect(engine.enableGpuGlass((a) => calls.push(a), acNew.signal)).toBe(true);
      expect(engine.getGpuGlassRefCount()).toBe(1);

      // Stale leaseB.release() must be a no-op against the new epoch!
      leaseB.release();
      expect(engine.getGpuGlassRefCount()).toBe(1);
      expect(engine.isGpuGlassActive()).toBe(true);

      // Aborting acNew releases the new epoch cleanly and tears down GPU compositor
      acNew.abort();
      expect(engine.getGpuGlassRefCount()).toBe(0);
      expect(engine.isGpuGlassActive()).toBe(false);
      expect(engine.getGpuGlassStats()).toBeNull();
      expect(document.getElementById(GPU_GLASS_CANVAS_ID)).toBeNull();

      // 4. disposeGpuGlass() detaches external AbortSignal listeners immediately (zero retained closures)
      const longAc = new AbortController();
      const removeSpy = vi.spyOn(longAc.signal, 'removeEventListener');
      engine.enableGpuGlass(() => {}, longAc.signal);
      engine.disposeGpuGlass();
      expect(removeSpy).toHaveBeenCalledWith('abort', expect.any(Function));

      // 5. Re-entrant leaseB.release() inside leaseA's onAvailabilityChange prevents invoking leaseB
      const order: string[] = [];
      let leaseBRef: { release(): void } | null = null;
      const lease1 = engine.acquireGpuGlass(() => {
        order.push('A');
        leaseBRef?.release();
      });
      const lease2 = engine.acquireGpuGlass(() => {
        order.push('B');
      });
      leaseBRef = lease2;
      engine.upsertGpuSurface(makeSurface('reentrant'));
      raf.flushAll();
      document
        .getElementById(GPU_GLASS_CANVAS_ID)!
        .dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
      expect(order).toEqual(['A']);
      lease1.release();
    } finally {
      engine.dispose();
      spy.restore();
    }
  });
});

describe('Phase 2B Adversarial: A-4.4 Typed Border Offsets (borderLeftPx / borderTopPx)', () => {
  let raf: ManualRafHarness;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    setViewportSize(1440, 900, 1);
    raf = installManualRaf();
  });

  afterEach(() => {
    raf.restore();
    vi.restoreAllMocks();
    clearSoftGlassModuleCaches();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('positions blitted canvas from typed borderLeftPx/borderTopPx, ignores legacy data-apogee-border-l/t attrs, sanitizes hostile offsets, and strips them on cross-frame clamp', () => {
    const spy = installSpyWebGL2();
    const { root } = mountStage();
    const compositor = new GpuGlassCompositor(document);
    try {
      const blitCanvas = document.createElement('canvas');
      // Stamp legacy DOM side-channel attributes to prove they are completely ignored!
      blitCanvas.setAttribute('data-apogee-border-l', '99');
      blitCanvas.setAttribute('data-apogee-border-t', '77');
      root.appendChild(blitCanvas);

      // 1. Typed borderLeftPx / borderTopPx drives exact CSS offset -(6 + border)px
      compositor.upsertSurface(
        makeSurface('card-1', {
          blitCanvas,
          borderLeftPx: 2,
          borderTopPx: 3.5,
        })
      );
      raf.flushAll();
      expect(blitCanvas.style.left).toBe('-8px');
      expect(blitCanvas.style.top).toBe('-9.5px');

      // 2. sameGpuSurfaceDescriptor detects border offset changes and updates style immediately
      expect(
        sameGpuSurfaceDescriptor(
          makeSurface('card-1', { borderLeftPx: 2, borderTopPx: 3.5 }),
          makeSurface('card-1', { borderLeftPx: 4, borderTopPx: 3.5 })
        )
      ).toBe(false);
      compositor.upsertSurface(
        makeSurface('card-1', {
          blitCanvas,
          borderLeftPx: 4,
          borderTopPx: 1,
        })
      );
      raf.flushAll();
      expect(blitCanvas.style.left).toBe('-10px');
      expect(blitCanvas.style.top).toBe('-7px');

      // 3. Hostile NaN / Infinity / negative / omitted border offsets clamp safely to 0 (-6px), ignoring legacy attr!
      for (const [bL, bT] of [
        [undefined, undefined],
        [-12, -5],
        [Number.NaN, Number.POSITIVE_INFINITY],
        [Number.NEGATIVE_INFINITY, 0],
      ] as Array<[number | undefined, number | undefined]>) {
        compositor.upsertSurface(
          makeSurface('card-1', {
            blitCanvas,
            borderLeftPx: bL,
            borderTopPx: bT,
          })
        );
        raf.flushAll();
        expect(blitCanvas.style.left).toBe('-6px');
        expect(blitCanvas.style.top).toBe('-6px');
      }

      // 3b. Hostile NaN / negative / omitted border offsets are canonically equal (0) in sameGpuSurfaceDescriptor
      expect(
        sameGpuSurfaceDescriptor(
          makeSurface('card-1', { borderLeftPx: Number.NaN, borderTopPx: -5 }),
          makeSurface('card-1', { borderLeftPx: 0, borderTopPx: undefined })
        )
      ).toBe(true);
      expect(
        sameGpuSurfaceDescriptor(
          makeSurface('card-1', { borderLeftPx: Number.NaN }),
          makeSurface('card-1', { borderLeftPx: Number.NaN })
        )
      ).toBe(true);

      // 4. Cross-frame clampGpuGlassSurfaceToBounds strips borderLeftPx / borderTopPx
      const clamped = clampGpuGlassSurfaceToBounds(
        makeSurface('sub-1', { left: 220, top: 120, borderLeftPx: 5, borderTopPx: 5 }),
        { left: 200, top: 100, right: 800, bottom: 600 }
      );
      expect(clamped).not.toBeNull();
      expect(clamped!.borderLeftPx).toBeUndefined();
      expect(clamped!.borderTopPx).toBeUndefined();
    } finally {
      compositor.dispose();
      spy.restore();
    }
  });
});

describe('Phase 2B Adversarial: B-4 Canonical Soft-Glass & Aurora Color Parser', () => {
  it('maintains strict parity across parseCssColorToRgbChannels, parseCssColorToRgb255, parseCssColorToRgb01, and Aurora palettes.parseCssColorToRgb01', () => {
    const fb: readonly [number, number, number] = [0.22, 0.52, 1.0];

    expect(parseCssColorToRgbChannels('rgba(10.5, 20, 30, .4)')).toEqual([10.5, 20, 30]);
    expect(parseCssColorToRgb255('rgba(10.5, 20, 30, .4)')).toEqual([11, 20, 30]);
    expect(parseCssColorToRgb01('rgba(10.5, 20, 30, .4)', fb)).toEqual([
      10.5 / 255,
      20 / 255,
      30 / 255,
    ]);
    expect(parseCssColorToRgb01('not-valid')).toEqual(Array.from(DEFAULT_RGB01_FALLBACK));

    // Aurora palettes delegates to canonical @apogee/soft-glass parser and blocks smuggling/XSS
    for (const hostile of [
      '#12345z',
      'rgb(10, 20, 30)<script>alert(1)</script>',
      'rgb(-10, 20, 30)',
      'hsl(120, 100%, 50%)',
      '',
      null,
      undefined,
    ]) {
      expect(parseAuroraCssColorToRgb01(hostile, fb)).toEqual([0.22, 0.52, 1.0]);
      expect(parseCssColorToRgb255(hostile)).toBeNull();
    }
    expect(parseAuroraCssColorToRgb01('rgb(51 102 153 / 50%)', fb)).toEqual([
      51 / 255,
      102 / 255,
      153 / 255,
    ]);
  });
});
