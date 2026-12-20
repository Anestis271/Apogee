import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdaptivePalette, ApogeeConfig, ColorThemePreset, WallpaperSource } from '@apogee/protocol';
import {
  COLOR_THEME_PRESETS,
  COLOR_THEME_PRESET_ORDER,
  DEFAULT_POINT_LIGHT_CONFIG,
  DEFAULT_POINT_LIGHT_DODGE_Z_INDEX,
  DEFAULT_POINT_LIGHT_LOCAL_UNDERLAY_Z_INDEX,
  DEFAULT_POINT_LIGHT_OVERLAY_Z_INDEX,
  DEFAULT_POINT_LIGHT_ROOT_UNDERLAY_Z_INDEX,
  GlassPointLightEngine,
  SOFT_GLASS_BASE_OPTICS,
  POINT_LIGHT_PRESETS,
  SOFT_GLASS_PRESETS,
  SdfMapCache,
  SmoothHeightController,
  SvgGlassFilterEngine,
  attachSmoothHeight,
  buildLinearGradientCss,
  buildShapeClipPathData,
  buildUnifiedPointLightPatch,
  canFollowBackground,
  clearSoftGlassModuleCaches,
  computeEffectiveBevelWidth,
  computeEffectiveRimLensing,
  computeGpuShellRatios,
  computeMaxSafeRefractionScale,
  computeMinBarThickness,
  computeParametricMaskCap,
  computeParametricWedgeBucket,
  createSoftGlassEngine,
  evaluateShapeSdf,
  getPointLightNormalBuffer,
  getSharedSoftGlassEngine,
  getSharedSoftGlassRefCount,
  isColorThemePreset,
  isMediaBackedStage,
  isStageActive,
  mergePointLightConfig,
  mergeSoftGlassParams,
  parseSoftGlassParams,
  quantizeDimension,
  releaseSharedSoftGlassEngine,
  resolveColorTheme,
  resolveLPanelGeometry,
  resolveOpenEdges,
  resolveParametricLayoutMode,
  resolveParametricRect,
  serializeShapeKey,
  type ParametricGpuRefractionPackParams,
  type ParametricGpuRefractionPackResult,
  type ParametricMaskPackResult,
  type ParametricMaskTileResult,
  type ParametricRectSpec,
  type ParametricRimLensingPackParams,
  type ParametricRimLensingPackResult,
  type ParametricRimMaskPackParams,
  type ParametricSpecularMaskPackParams,
  type ResolvedOpenEdges,
  type SdfMaskTileResult,
  type SmoothHeightClipMode,
  type SmoothHeightHandle,
  type SmoothHeightOptions,
  type SoftGlassLPanelOrientation,
  type SoftGlassOpenEdges,
  type SoftGlassPointLightConfig,
  type SoftGlassPointLightLayer,
  type SoftGlassShape,
} from '../index';

function mockRect(
  el: HTMLElement,
  rect: { top: number; left: number; width: number; height: number }
): void {
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      top: rect.top,
      left: rect.left,
      width: rect.width,
      height: rect.height,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      x: rect.left,
      y: rect.top,
      toJSON: () => rect,
    }),
  });
}

function setViewportSize(width: number, height: number): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
  Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: width });
  Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: height });
}

interface RecordedTexUpload {
  width: number;
  height: number;
  activeTextureUnit: number;
  argCount: number;
}

interface RecordedDrawCall {
  renderRole: number;
  quadRect: [number, number, number, number];
  quadPad?: number;
  intensity: number;
  scissor: [number, number, number, number] | null;
  shapeKind: number;
  collimation: number;
  lightInside?: number;
  openEdges?: [number, number, number, number];
}

interface RecordedUniformCalls {
  collimationByShapeKind: Array<{ shapeKind: number; collimation: number }>;
  renderRoles: number[];
  scissorClearCount: number;
  draws?: RecordedDrawCall[];
  shaderSources?: string[];
  texUploads?: RecordedTexUpload[];
}

function installMockWebGL2(recorded: RecordedUniformCalls): () => void {
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  const origGetContext2d = origGetContext;

  // Stub 2D canvas safely for SDF normal/mask generators if invoked without real canvas
  HTMLCanvasElement.prototype.getContext = vi.fn(function (
    this: HTMLCanvasElement,
    type: string
  ) {
    if (type !== 'webgl2') {
      return origGetContext2d?.call(this, type as never) ?? null;
    }

    let currentShapeKind = 0;
    let currentRenderRole = 0;
    let currentCollimation = 0;
    let currentLightInside = Number.NaN;
    let currentQuadPad = Number.NaN;
    let currentIntensity = 0;
    let currentQuadRect: [number, number, number, number] = [0, 0, 0, 0];
    let currentOpenEdges: [number, number, number, number] = [0, 0, 0, 0];
    let currentScissor: [number, number, number, number] | null = null;
    let scissorEnabled = false;
    let activeTextureUnit = 0x84c0;
    let nextUniformId = 1;
    const uniformNames = new Map<object, string>();

    const makeUniformLoc = (name: string) => {
      const tok = { id: nextUniformId++, name };
      uniformNames.set(tok, name);
      return tok as unknown as WebGLUniformLocation;
    };

    const gl = {
      VERTEX_SHADER: 0x8b31,
      FRAGMENT_SHADER: 0x8b30,
      COMPILE_STATUS: 0x8b81,
      LINK_STATUS: 0x8b82,
      ARRAY_BUFFER: 0x8892,
      STATIC_DRAW: 0x88e4,
      FLOAT: 0x1406,
      TEXTURE_2D: 0x0de1,
      TEXTURE_MIN_FILTER: 0x2801,
      TEXTURE_MAG_FILTER: 0x2800,
      TEXTURE_WRAP_S: 0x2802,
      TEXTURE_WRAP_T: 0x2803,
      LINEAR: 0x2601,
      REPEAT: 0x2901,
      CLAMP_TO_EDGE: 0x812f,
      UNPACK_ALIGNMENT: 0x0cf5,
      RGBA: 0x1908,
      UNSIGNED_BYTE: 0x1401,
      TEXTURE0: 0x84c0,
      TEXTURE1: 0x84c1,
      SCISSOR_TEST: 0x0c11,
      COLOR_BUFFER_BIT: 0x4000,
      BLEND: 0x0be2,
      ZERO: 0,
      ONE: 1,
      ONE_MINUS_SRC_ALPHA: 0x0303,
      TRIANGLES: 0x0004,
      createShader: vi.fn(() => ({} as WebGLShader)),
      shaderSource: vi.fn((_shader: WebGLShader, source: string) => {
        recorded.shaderSources?.push(source);
      }),
      compileShader: vi.fn(),
      getShaderParameter: vi.fn(() => true),
      deleteShader: vi.fn(),
      createProgram: vi.fn(() => ({} as WebGLProgram)),
      attachShader: vi.fn(),
      linkProgram: vi.fn(),
      getProgramParameter: vi.fn(() => true),
      deleteProgram: vi.fn(),
      createVertexArray: vi.fn(() => ({} as WebGLVertexArrayObject)),
      bindVertexArray: vi.fn(),
      deleteVertexArray: vi.fn(),
      createBuffer: vi.fn(() => ({} as WebGLBuffer)),
      bindBuffer: vi.fn(),
      bufferData: vi.fn(),
      deleteBuffer: vi.fn(),
      getAttribLocation: vi.fn(() => 0),
      enableVertexAttribArray: vi.fn(),
      vertexAttribPointer: vi.fn(),
      createTexture: vi.fn(() => ({} as WebGLTexture)),
      bindTexture: vi.fn(),
      texParameteri: vi.fn(),
      texImage2D: vi.fn((...args: unknown[]) => {
        if (!recorded.texUploads) return;
        if (args.length >= 9 && typeof args[3] === 'number' && typeof args[4] === 'number') {
          recorded.texUploads.push({
            width: args[3],
            height: args[4],
            activeTextureUnit,
            argCount: args.length,
          });
        } else if (args.length >= 6) {
          const src = args[5] as { width?: number; height?: number } | null;
          recorded.texUploads.push({
            width: Number(src?.width ?? 0),
            height: Number(src?.height ?? 0),
            activeTextureUnit,
            argCount: args.length,
          });
        }
      }),
      deleteTexture: vi.fn(),
      pixelStorei: vi.fn(),
      activeTexture: vi.fn((unit: number) => {
        activeTextureUnit = unit;
      }),
      getUniformLocation: vi.fn((_prog: WebGLProgram, name: string) => makeUniformLoc(name)),
      useProgram: vi.fn(),
      enable: vi.fn((cap: number) => {
        if (cap === 0x0c11) scissorEnabled = true;
      }),
      disable: vi.fn((cap: number) => {
        if (cap === 0x0c11) {
          scissorEnabled = false;
          currentScissor = null;
        }
      }),
      viewport: vi.fn(),
      scissor: vi.fn((x: number, y: number, w: number, h: number) => {
        currentScissor = [x, y, w, h];
      }),
      clearColor: vi.fn(),
      clear: vi.fn(() => {
        if (scissorEnabled) {
          recorded.scissorClearCount += 1;
        }
      }),
      blendFunc: vi.fn(),
      uniform1i: vi.fn((loc: WebGLUniformLocation | null, val: number) => {
        const name = loc ? uniformNames.get(loc) : undefined;
        if (name === 'uShapeKind') currentShapeKind = val;
        if (name === 'uRenderRole') currentRenderRole = val;
      }),
      uniform1f: vi.fn((loc: WebGLUniformLocation | null, val: number) => {
        const name = loc ? uniformNames.get(loc) : undefined;
        if (name === 'uCollimation') currentCollimation = val;
        if (name === 'uLightInside') currentLightInside = val;
        if (name === 'uQuadPad') currentQuadPad = val;
        if (name === 'uIntensity') currentIntensity = val;
      }),
      uniform2f: vi.fn(),
      uniform4f: vi.fn((loc: WebGLUniformLocation | null, x: number, y: number, z: number, w: number) => {
        const name = loc ? uniformNames.get(loc) : undefined;
        if (name === 'uQuadRect') currentQuadRect = [x, y, z, w];
        if (name === 'uOpenEdges') currentOpenEdges = [x, y, z, w];
      }),
      uniform4fv: vi.fn(),
      uniform1fv: vi.fn(),
      drawArrays: vi.fn(() => {
        recorded.renderRoles.push(currentRenderRole);
        if (currentRenderRole === 0) {
          recorded.collimationByShapeKind.push({
            shapeKind: currentShapeKind,
            collimation: currentCollimation,
          });
        }
        recorded.draws?.push({
          renderRole: currentRenderRole,
          quadRect: [...currentQuadRect],
          quadPad: currentQuadPad,
          intensity: currentIntensity,
          scissor: currentScissor ? [...currentScissor] : null,
          shapeKind: currentShapeKind,
          collimation: currentCollimation,
          lightInside: currentLightInside,
          openEdges: [...currentOpenEdges],
        });
      }),
      getExtension: vi.fn(() => ({ loseContext: vi.fn() })),
    };

    return gl as unknown as WebGL2RenderingContext;
  }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

  return () => {
    HTMLCanvasElement.prototype.getContext = origGetContext;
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
  readonly getImageDataCalls: () => number;
  readonly getEncodeCount: () => number;
  restore(): void;
}

function installCanvas2DRecorder(prefix = 'sdf'): Canvas2DRecorder {
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
  const buffers = new WeakMap<
    HTMLCanvasElement,
    { width: number; height: number; data: Uint8ClampedArray }
  >();
  const byUrl = new Map<string, RecordedCanvasFrame>();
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
    byUrl.set(url, {
      width: buf.width,
      height: buf.height,
      data: new Uint8ClampedArray(buf.data),
      url,
    });
    return url;
  }) as unknown as typeof HTMLCanvasElement.prototype.toDataURL;

  return {
    byUrl,
    getImageDataCalls: () => getImageDataCalls,
    getEncodeCount: () => seq,
    restore: () => {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      HTMLCanvasElement.prototype.toDataURL = origToDataURL;
    },
  };
}

describe('Adversarial: @apogee/soft-glass Soft Glass Optical Defaults, Per-TreeScope ShadowRoot, Stacking & Pooling', () => {
  let restoreWebGL: (() => void) | null = null;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    setViewportSize(1440, 900);
  });

  afterEach(() => {
    while (getSharedSoftGlassRefCount(document) > 0) {
      releaseSharedSoftGlassEngine(document);
    }
    clearSoftGlassModuleCaches();
    restoreWebGL?.();
    restoreWebGL = null;
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('locks all 37 SOFT_GLASS_BASE_OPTICS defaults & DEFAULT_POINT_LIGHT_CONFIG as immutable and sanitizes malformed overrides', () => {
    expect(Object.keys(SOFT_GLASS_BASE_OPTICS)).toHaveLength(37);
    expect(SOFT_GLASS_BASE_OPTICS).toEqual({
      blurRadius: 15.0,
      ambientScatterMix: 0.8,
      ambientScatterRadius: 140,
      linearLight: false,
      saturation: 1.44,
      brightness: 1.05,
      contrast: 1.0,
      frostLift: 0.102,
      frostGamma: 2.0,
      tintColor: '#ffffff',
      tintOpacity: 0,
      bloomStrength: 0.1,
      bloomThreshold: 0.56,
      bloomRadius: 0,
      rimWidth: 2.02,
      rimInnerHaloWidth: 3.0,
      rimSampleBlur: 6.5,
      rimInwardShift: 125,
      rimLensingBlur: 32,
      rimLensingMix: 0.74,
      rimAmbientMix: 0.16,
      rimBrightness: 1.3,
      rimLift: 0.05,
      rimSaturation: 1.36,
      rimIntensity: 0.96,
      rimDirectionalAngle: 145,
      rimDirectionalBias: 1,
      rimSpecularBoost: 0.34,
      refractionStrength: 185,
      bevelWidth: 24,
      chromaticDispersion: 4.5,
      blueNoiseStrength: 0.008,
      outerShadowOpacity: 0,
      webgpuBlurPasses: 4,
      webgpuBlurOffset: 1.65,
      webgpuVibrancy: 1.35,
      webgpuBloomStrength: 0.32,
    });

    expect(DEFAULT_POINT_LIGHT_CONFIG).toEqual({
      enabled: true,
      zHeight: 96,
      radius: 460,
      intensity: 1.08,
      bevelSpecular: 1.25,
      bevelRoughness: 0.22,
      frostedScatter: 0.56,
      rimWidth: 2.1,
      collimation: 0.8,
      orthogonalDim: 0.12,
      volumetricDodge: 0.8,
      colorMode: 'sectoral',
      solidColor: '#fffdf7',
      sectorStops: [
        { angleDeg: 0, color: '#ff6b8b' },
        { angleDeg: 60, color: '#ffca64' },
        { angleDeg: 120, color: '#88f27a' },
        { angleDeg: 180, color: '#4de8e0' },
        { angleDeg: 240, color: '#6e9bff' },
        { angleDeg: 300, color: '#d97bff' },
      ],
      sectorRotationDeg: 0,
      damping: 18,
    });
    expect(DEFAULT_POINT_LIGHT_CONFIG).toEqual(POINT_LIGHT_PRESETS['prism-sectoral']);

    // Immutability checks (strict mode throws on frozen writes)
    expect(Object.isFrozen(SOFT_GLASS_BASE_OPTICS)).toBe(true);
    expect(Object.isFrozen(SOFT_GLASS_PRESETS)).toBe(true);
    expect(Object.isFrozen(POINT_LIGHT_PRESETS)).toBe(true);
    expect(Object.isFrozen(DEFAULT_POINT_LIGHT_CONFIG)).toBe(true);
    expect(Object.isFrozen(DEFAULT_POINT_LIGHT_CONFIG.sectorStops)).toBe(true);
    expect(Object.isFrozen(DEFAULT_POINT_LIGHT_CONFIG.sectorStops[0])).toBe(true);
    expect(() => {
      (SOFT_GLASS_BASE_OPTICS as Record<string, unknown>).blurRadius = 999;
    }).toThrow();
    expect(() => {
      (DEFAULT_POINT_LIGHT_CONFIG as unknown as Record<string, unknown>).intensity = 0;
    }).toThrow();
    expect(() => {
      DEFAULT_POINT_LIGHT_CONFIG.sectorStops[0].color = '#000000';
    }).toThrow();

    // Malformed runtime overrides are clamped & sanitized safely
    const sanitizedParams = mergeSoftGlassParams('soft-glass-default', {
      blurRadius: Number.NaN,
      saturation: -10,
      brightness: Number.POSITIVE_INFINITY,
      contrast: Number.NEGATIVE_INFINITY,
      frostLift: 99,
      tintColor: 'javascript:alert(1)',
      cornerRadius: -5,
      squircleExponent: 999,
      webgpuBlurPasses: 99.4,
    });
    expect(sanitizedParams.blurRadius).toBe(15.0);
    expect(sanitizedParams.saturation).toBe(0);
    expect(sanitizedParams.brightness).toBe(1.05);
    expect(sanitizedParams.contrast).toBe(1.0);
    expect(sanitizedParams.frostLift).toBe(0.6);
    expect(sanitizedParams.tintColor).toBe('#ffffff');
    expect(sanitizedParams.cornerRadius).toBe(0);
    expect(sanitizedParams.squircleExponent).toBe(8);
    expect(sanitizedParams.webgpuBlurPasses).toBe(6);

    const sanitizedPl = mergePointLightConfig('prism-sectoral', {
      intensity: Number.NaN,
      zHeight: -100,
      radius: 99999,
      bevelRoughness: Number.NEGATIVE_INFINITY,
      volumetricDodge: 9,
      solidColor: 'rgb(0,0,0)',
      sectorStops: [
        { angleDeg: Number.NaN, color: 'not-hex' },
        { angleDeg: 1080, color: '#ABC' },
      ],
    });
    expect(sanitizedPl.intensity).toBe(1.08);
    expect(sanitizedPl.zHeight).toBe(15);
    expect(sanitizedPl.radius).toBe(1600);
    expect(sanitizedPl.bevelRoughness).toBe(0.22);
    expect(sanitizedPl.volumetricDodge).toBe(1);
    expect(sanitizedPl.solidColor).toBe('#fffdf7');
    expect(sanitizedPl.sectorStops).toEqual([
      { angleDeg: 0, color: '#ffffff' },
      { angleDeg: 0, color: '#abc' },
    ]);

    expect(() => parseSoftGlassParams('[]')).toThrow();
    expect(() => parseSoftGlassParams('{broken')).toThrow();
  });

  it('mounts isolated per-TreeScope <svg><defs> inside ShadowRoots and cleans up automatically when last surface detaches or on dispose()', () => {
    const engine = createSoftGlassEngine(document);

    const lightEl = document.createElement('div');
    mockRect(lightEl, { top: 20, left: 20, width: 240, height: 120 });
    document.body.appendChild(lightEl);

    const hostA = document.createElement('div');
    const srA = hostA.attachShadow({ mode: 'open' });
    const srA1 = document.createElement('div');
    const srA2 = document.createElement('div');
    mockRect(srA1, { top: 40, left: 40, width: 240, height: 120 });
    mockRect(srA2, { top: 200, left: 40, width: 240, height: 120 });
    srA.append(srA1, srA2);

    const hostB = document.createElement('div');
    const srB = hostB.attachShadow({ mode: 'open' });
    const srB1 = document.createElement('div');
    mockRect(srB1, { top: 40, left: 320, width: 240, height: 120 });
    srB.appendChild(srB1);

    document.body.append(hostA, hostB);

    // Attach inside srA FIRST -> Light DOM should NOT receive srA's <svg>
    const hA1 = engine.attachSurface(srA1, { preset: 'ide-dark-card', viewportCulling: false });
    expect(srA.querySelectorAll('svg[data-apogee-owned="1"] defs')).toHaveLength(1);
    expect(document.body.querySelectorAll('svg[data-apogee-owned="1"]')).toHaveLength(0);

    // Attach second surface inside srA + identical surface in srB & Light DOM -> isolated pools!
    const hA2 = engine.attachSurface(srA2, { preset: 'ide-dark-card', viewportCulling: false });
    const hB1 = engine.attachSurface(srB1, { preset: 'ide-dark-card', viewportCulling: false });
    const hLight = engine.attachSurface(lightEl, { preset: 'ide-dark-card', viewportCulling: false });

    expect(srA.querySelectorAll('svg[data-apogee-owned="1"]')).toHaveLength(1);
    expect(srB.querySelectorAll('svg[data-apogee-owned="1"]')).toHaveLength(1);
    expect(document.body.querySelectorAll('svg[data-apogee-owned="1"]')).toHaveLength(1);

    const idA1 = hA1.getDiagnostics().filterId;
    const idA2 = hA2.getDiagnostics().filterId;
    const idB1 = hB1.getDiagnostics().filterId;
    const idLight = hLight.getDiagnostics().filterId;

    expect(idA1).toBe(idA2); // Same ShadowRoot TreeScope shares pooled filter
    expect(idA1).not.toBe(idB1); // Distinct ShadowRoot TreeScopes MUST NOT share filterId
    expect(idA1).not.toBe(idLight); // Light DOM and ShadowRoot MUST NOT share filterId
    expect(srA.getElementById(idA1)).not.toBeNull();
    expect(srB.getElementById(idB1)).not.toBeNull();
    expect(document.getElementById(idLight)).not.toBeNull();

    // Detach hA1 while hA2 remains -> srA keeps its <svg>
    hA1.dispose();
    expect(srA.querySelectorAll('svg[data-apogee-owned="1"]')).toHaveLength(1);

    // Detach hA2 (last surface in srA) -> srA's <svg> is automatically removed, others intact!
    hA2.dispose();
    expect(srA.querySelectorAll('svg[data-apogee-owned="1"]')).toHaveLength(0);
    expect(srB.querySelectorAll('svg[data-apogee-owned="1"]')).toHaveLength(1);
    expect(document.body.querySelectorAll('svg[data-apogee-owned="1"]')).toHaveLength(1);

    // Full dispose removes everything cleanly (0 <svg> residue anywhere)
    engine.dispose();
    expect(srA.querySelectorAll('svg[data-apogee-owned="1"]')).toHaveLength(0);
    expect(srB.querySelectorAll('svg[data-apogee-owned="1"]')).toHaveLength(0);
    expect(document.body.querySelectorAll('svg[data-apogee-owned="1"]')).toHaveLength(0);
    expect(engine.getSurfaceCount()).toBe(0);
  });

  it('orders surfaces back-to-front across ShadowRoot host boundaries and enforces top-most z-index, WebGL2 occlusion, unified collimation, and occluderRects sanitization', () => {
    expect(DEFAULT_POINT_LIGHT_DODGE_Z_INDEX).toBeGreaterThanOrEqual(2147483009);
    expect(DEFAULT_POINT_LIGHT_OVERLAY_Z_INDEX).toBeGreaterThan(DEFAULT_POINT_LIGHT_DODGE_Z_INDEX);

    const recorded: RecordedUniformCalls = {
      collimationByShapeKind: [],
      renderRoles: [],
      scissorClearCount: 0,
    };
    restoreWebGL = installMockWebGL2(recorded);

    const regionAEl = document.createElement('div');
    regionAEl.style.position = 'fixed';
    regionAEl.style.zIndex = '-1';
    mockRect(regionAEl, { top: 0, left: 0, width: 1440, height: 900 });

    const rectCard = document.createElement('div');
    rectCard.style.position = 'relative';
    rectCard.style.zIndex = '10';
    mockRect(rectCard, { top: 400, left: 360, width: 600, height: 220 });

    const popoverEl = document.createElement('div');
    popoverEl.style.position = 'fixed';
    popoverEl.style.zIndex = '6000';
    mockRect(popoverEl, { top: 380, left: 500, width: 320, height: 260 });

    const consoleHost = document.createElement('div');
    consoleHost.style.position = 'fixed';
    consoleHost.style.zIndex = '2147483001';
    const consoleSr = consoleHost.attachShadow({ mode: 'open' });
    const consoleRail = document.createElement('aside');
    mockRect(consoleRail, { top: 48, left: 1060, width: 360, height: 800 });
    consoleSr.appendChild(consoleRail);

    document.body.append(regionAEl, rectCard, popoverEl, consoleHost);

    const engine = createSoftGlassEngine(document);
    try {
      // Attach out of order to prove stacking-context sort is NOT insertion-order dependent
      engine.attachSurface(consoleRail, { preset: 'ide-dark-card', viewportCulling: false });
      engine.attachSurface(popoverEl, { preset: 'ide-popover', viewportCulling: false });
      engine.attachSurface(rectCard, { preset: 'ide-dark-card', viewportCulling: false });
      engine.attachSurface(regionAEl, {
        shape: {
          kind: 'l-panel',
          orientation: 'top-left',
          armWidth: 280,
          armHeight: 46,
          innerCornerRadius: 12,
        },
        params: { cornerRadius: 0 },
        skipFilterSdfClip: true,
        viewportCulling: false,
      });

      const ordered = engine.svg.getPointLightEngine().getOrderedSurfaceElements();
      expect(ordered).toEqual([regionAEl, rectCard, popoverEl, consoleRail]);

      // Sanitize occluder rects (valid kept, NaN/negative/zero dropped)
      engine.setPointLightOccluderRects([
        { left: 100, top: 100, width: 300, height: 200 },
        { left: Number.NaN, top: 0, width: 100, height: 100 },
        { left: 0, top: 0, width: -20, height: 100 },
        { left: 0, top: 0, width: 100, height: 0 },
      ]);

      // Trigger immediate frame render
      engine.setPointLightCursor(520, 420, true, true);

      // Top-most dual canvases mounted on document.body with data-apogee-owned="1" and z-index >= 2147483009
      const canvases = Array.from(document.body.querySelectorAll<HTMLCanvasElement>('canvas'));
      expect(canvases).toHaveLength(2);
      for (const c of canvases) {
        expect(c.getAttribute('data-apogee-owned')).toBe('1');
        expect(Number(c.style.zIndex)).toBeGreaterThanOrEqual(2147483009);
      }

      // Overlapping surfaces (regionA, rectCard, popover) trigger uRenderRole === 2 occlusion pass
      expect(recorded.renderRoles).toContain(2);
      expect(recorded.renderRoles).toContain(1);
      expect(recorded.renderRoles).toContain(0);

      // Unified local (dn, dt) collimation: both l-panel (uShapeKind === 2) and analytical rect (uShapeKind === 3) bind 0.8
      const lPanelDraws = recorded.collimationByShapeKind.filter((c) => c.shapeKind === 2);
      const rectDraws = recorded.collimationByShapeKind.filter((c) => c.shapeKind === 3);
      expect(lPanelDraws.length).toBeGreaterThanOrEqual(1);
      for (const d of lPanelDraws) expect(d.collimation).toBeCloseTo(0.8, 5);
      expect(rectDraws.length).toBeGreaterThanOrEqual(1);
      for (const d of rectDraws) expect(d.collimation).toBeCloseTo(0.8, 5);

      // Only the 1 valid occluder rect produced scissor clears (1 on dodge + 1 on rim = 2)
      expect(recorded.scissorClearCount).toBe(2);
    } finally {
      engine.dispose();
    }
    expect(document.body.querySelectorAll('canvas')).toHaveLength(0);
  });

  it('reuses quantized filter pool entries, honors skipFilterSdfClip on l-panel, falls back cleanly without WebGL2, and ref-counts shared engine', () => {
    // Without WebGL2 (default happy-dom) -> zero throws, backend === 'none'
    const shared1 = getSharedSoftGlassEngine(document);
    const shared2 = getSharedSoftGlassEngine(document);
    expect(shared1).toBe(shared2);
    expect(getSharedSoftGlassRefCount(document)).toBe(2);

    const b1 = document.createElement('div');
    const b2 = document.createElement('div');
    mockRect(b1, { top: 50, left: 50, width: 301, height: 61 });
    mockRect(b2, { top: 150, left: 50, width: 303, height: 63 });

    const lPanelEl = document.createElement('div');
    mockRect(lPanelEl, { top: 0, left: 0, width: 1200, height: 800 });

    document.body.append(lPanelEl, b1, b2);

    // Quantized pool: (301x61) and (303x63) with step=8 quantize to identical 304x64 filter
    const h1 = shared1.attachSurface(b1, {
      preset: 'ide-bubble',
      quantizeFilterPool: true,
      sizeQuantization: 8,
      viewportCulling: false,
    });
    const h2 = shared1.attachSurface(b2, {
      preset: 'ide-bubble',
      quantizeFilterPool: true,
      sizeQuantization: 8,
      viewportCulling: false,
    });
    expect(h1.getDiagnostics().filterId).toBe(h2.getDiagnostics().filterId);
    expect(h1.getDiagnostics().sharedFilterRefCount).toBe(2);
    expect(shared1.getFilterPoolStats().uniqueFilters).toBe(1);

    // skipFilterSdfClip on l-panel: crisp CSS clip-path: path(...) without c_clip_sdf inside <filter>
    const hL = shared1.attachSurface(lPanelEl, {
      shape: {
        kind: 'l-panel',
        orientation: 'top-left',
        armWidth: 260,
        armHeight: 46,
        innerCornerRadius: 12,
      },
      params: { cornerRadius: 0 },
      skipFilterSdfClip: true,
      viewportCulling: false,
    });
    const lFilterEl = document.getElementById(hL.getDiagnostics().filterId);
    expect(lFilterEl).not.toBeNull();
    expect(lFilterEl!.querySelector('[result="c_clip_sdf"]')).toBeNull();
    expect(lFilterEl!.querySelector('[result="c_clip_mask"]')).toBeNull();
    expect(lPanelEl.style.clipPath).toMatch(/^path\("/);

    // Graceful happy-dom fallback without WebGL2
    shared1.setPointLightCursor(120, 120, true, true);
    expect(shared1.getPointLightStats().backend).toBe('none');

    // Ref-counted singleton teardown & idempotency
    releaseSharedSoftGlassEngine(document);
    expect(getSharedSoftGlassRefCount(document)).toBe(1);
    expect(shared1.isDisposed()).toBe(false);

    releaseSharedSoftGlassEngine(document);
    expect(getSharedSoftGlassRefCount(document)).toBe(0);
    expect(shared1.isDisposed()).toBe(true);
    expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);

    // Extra release is a safe no-op
    expect(() => releaseSharedSoftGlassEngine(document)).not.toThrow();
    expect(getSharedSoftGlassRefCount(document)).toBe(0);

    // Standalone GlassPointLightEngine direct disposal check
    const standalonePl = new GlassPointLightEngine(document);
    standalonePl.setOccluderRects([{ left: 10, top: 10, width: 50, height: 50 }]);
    standalonePl.dispose();
    expect(() => standalonePl.dispose()).not.toThrow();
  });

  it('tracks position-only layout shifts via CSS transitions/animations, pointer events, and notifySurfacePositionChanged(), ignores irrelevant transitions, and enforces bounded 0 FPS sleep', () => {
    const origRaf = globalThis.requestAnimationFrame;
    const origCaf = globalThis.cancelAnimationFrame;
    let nextRafId = 1;
    let simNow = 1000;
    const rafCallbacks = new Map<number, FrameRequestCallback>();

    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafCallbacks.set(id, cb);
      return id;
    }) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = ((id: number) => {
      rafCallbacks.delete(id);
    }) as typeof cancelAnimationFrame;

    const stepRaf = (stepMs = 40): boolean => {
      if (rafCallbacks.size === 0) return false;
      simNow += stepMs;
      const batch = Array.from(rafCallbacks.entries());
      rafCallbacks.clear();
      for (const [, cb] of batch) cb(simNow);
      return true;
    };

    const flushRaf = (maxSteps = 40, stepMs = 40): number => {
      let ran = 0;
      while (ran < maxSteps && stepRaf(stepMs)) {
        ran += 1;
      }
      return ran;
    };

    const dispatchTransition = (target: EventTarget, type: string, propertyName?: string) => {
      const ev = new Event(type, { bubbles: true });
      if (propertyName !== undefined) {
        Object.defineProperty(ev, 'propertyName', { value: propertyName });
      }
      target.dispatchEvent(ev);
    };

    const recorded: RecordedUniformCalls = {
      collimationByShapeKind: [],
      renderRoles: [],
      scissorClearCount: 0,
      draws: [],
    };
    restoreWebGL = installMockWebGL2(recorded);

    let engine: ReturnType<typeof createSoftGlassEngine> | null = null;
    try {
      const clipAncestor = document.createElement('div');
      clipAncestor.style.overflow = 'hidden';
      mockRect(clipAncestor, { top: 0, left: 0, width: 600, height: 600 });

      const card = document.createElement('div');
      mockRect(card, { top: 100, left: 100, width: 240, height: 120 });
      clipAncestor.appendChild(card);
      document.body.appendChild(clipAncestor);

      engine = createSoftGlassEngine(document);
      engine.attachSurface(card, { preset: 'ide-dark-card', viewportCulling: false });

      // Initial settled cursor -> 0 FPS idle after immediate render
      engine.setPointLightCursor(220, 160, true, true);
      expect(rafCallbacks.size).toBe(0);
      expect(engine.getPointLightStats().active).toBe(false);
      expect(engine.getPointLightStats().fps).toBe(0);

      const initialRimDraws = recorded.draws!.filter((d) => d.renderRole === 0);
      const initialDodgeDraws = recorded.draws!.filter((d) => d.renderRole === 1);
      expect(initialRimDraws).toHaveLength(1);
      expect(initialRimDraws[0].quadRect).toEqual([100, 100, 240, 120]);
      // Rim pass expands scissor by OUTER_HALO_PAD=6 (clamped to clipAncestor); dodge stays strictly unpadded
      expect(initialRimDraws[0].scissor).toEqual([94, 900 - 226, 252, 132]);
      expect(initialDodgeDraws[0].scissor).toEqual([100, 900 - 220, 240, 120]);

      // 1. Irrelevant CSS transitions MUST NOT wake the loop
      for (const prop of ['color', 'background-color', 'border-color']) {
        dispatchTransition(card, 'transitionrun', prop);
        expect(rafCallbacks.size).toBe(0);
        expect(engine.getPointLightStats().active).toBe(false);
        expect(engine.getPointLightStats().fps).toBe(0);
      }

      // 2. Position-only horizontal shift + ancestor clip update via notifySurfacePositionChanged()
      mockRect(card, { top: 100, left: 320, width: 240, height: 120 });
      mockRect(clipAncestor, { top: 0, left: 0, width: 500, height: 600 });
      recorded.draws!.length = 0;
      engine.notifySurfacePositionChanged();

      const notifyDraws = recorded.draws!.filter((d) => d.renderRole === 0);
      const notifyDodgeDraws = recorded.draws!.filter((d) => d.renderRole === 1);
      expect(notifyDraws).toHaveLength(1);
      expect(notifyDraws[0].quadRect).toEqual([320, 100, 240, 120]);
      // Clipped horizontally by clipAncestor right=500 -> rim [314..500] = 186, dodge [320..500] = 180
      expect(notifyDraws[0].scissor).toEqual([314, 900 - 226, 186, 132]);
      expect(notifyDodgeDraws[0].scissor).toEqual([320, 900 - 220, 180, 120]);

      // 3. Position-only vertical shift + ancestor clip via pointermove
      mockRect(card, { top: 260, left: 320, width: 240, height: 120 });
      mockRect(clipAncestor, { top: 0, left: 0, width: 600, height: 340 });
      recorded.draws!.length = 0;
      const pm = new Event('pointermove', { bubbles: true }) as PointerEvent;
      Object.defineProperty(pm, 'clientX', { value: 360 });
      Object.defineProperty(pm, 'clientY', { value: 290 });
      document.dispatchEvent(pm);
      flushRaf(60);

      const pmRim = recorded.draws!.filter((d) => d.renderRole === 0).at(-1)!;
      const pmDodge = recorded.draws!.filter((d) => d.renderRole === 1).at(-1)!;
      expect(pmRim.quadRect).toEqual([320, 260, 240, 120]);
      // Clipped vertically by clipAncestor bottom=340 -> rim [254..340] = 86, dodge [260..340] = 80
      expect(pmRim.scissor).toEqual([314, 900 - 340, 252, 86]);
      expect(pmDodge.scissor).toEqual([320, 900 - 340, 240, 80]);
      expect(engine.getPointLightStats().active).toBe(false);
      expect(engine.getPointLightStats().fps).toBe(0);

      // 4. Position-only shift via pointerenter on documentElement
      mockRect(card, { top: 140, left: 200, width: 240, height: 120 });
      mockRect(clipAncestor, { top: 0, left: 0, width: 600, height: 600 });
      recorded.draws!.length = 0;
      const pe = new Event('pointerenter', { bubbles: false }) as PointerEvent;
      Object.defineProperty(pe, 'clientX', { value: 300 });
      Object.defineProperty(pe, 'clientY', { value: 200 });
      document.documentElement.dispatchEvent(pe);
      flushRaf(60);

      const peRim = recorded.draws!.filter((d) => d.renderRole === 0).at(-1)!;
      const peDodge = recorded.draws!.filter((d) => d.renderRole === 1).at(-1)!;
      expect(peRim.quadRect).toEqual([200, 140, 240, 120]);
      expect(peRim.scissor).toEqual([194, 900 - 266, 252, 132]);
      expect(peDodge.scissor).toEqual([200, 900 - 260, 240, 120]);
      expect(engine.getPointLightStats().active).toBe(false);

      // 5. Layout CSS transition lifecycle: transitionrun -> mid-shift -> transitionend -> 0 FPS
      dispatchTransition(card, 'transitionrun', 'left');
      expect(rafCallbacks.size).toBe(1);
      expect(engine.getPointLightStats().active).toBe(true);

      mockRect(card, { top: 140, left: 260, width: 240, height: 120 });
      recorded.draws!.length = 0;
      stepRaf(40);
      expect(recorded.draws!.filter((d) => d.renderRole === 0).at(-1)!.quadRect).toEqual([260, 140, 240, 120]);
      expect(engine.getPointLightStats().active).toBe(true);

      mockRect(card, { top: 140, left: 310, width: 240, height: 120 });
      recorded.draws!.length = 0;
      dispatchTransition(card, 'transitionend', 'left');
      flushRaf(10);
      expect(recorded.draws!.filter((d) => d.renderRole === 0).at(-1)!.quadRect).toEqual([310, 140, 240, 120]);
      expect(engine.getPointLightStats().active).toBe(false);
      expect(engine.getPointLightStats().fps).toBe(0);

      // transitioncancel also settles geometry & stops loop
      dispatchTransition(card, 'transitionrun', 'transform');
      expect(engine.getPointLightStats().active).toBe(true);
      mockRect(card, { top: 160, left: 310, width: 240, height: 120 });
      recorded.draws!.length = 0;
      dispatchTransition(card, 'transitioncancel', 'transform');
      flushRaf(10);
      expect(recorded.draws!.filter((d) => d.renderRole === 0).at(-1)!.quadRect).toEqual([310, 160, 240, 120]);
      expect(engine.getPointLightStats().active).toBe(false);

      // animationstart -> animationend -> animationcancel
      card.dispatchEvent(new Event('animationstart', { bubbles: true }));
      expect(engine.getPointLightStats().active).toBe(true);
      mockRect(card, { top: 180, left: 330, width: 240, height: 120 });
      recorded.draws!.length = 0;
      card.dispatchEvent(new Event('animationend', { bubbles: true }));
      flushRaf(10);
      expect(recorded.draws!.filter((d) => d.renderRole === 0).at(-1)!.quadRect).toEqual([330, 180, 240, 120]);
      expect(engine.getPointLightStats().active).toBe(false);

      card.dispatchEvent(new Event('animationstart', { bubbles: true }));
      mockRect(card, { top: 190, left: 340, width: 240, height: 120 });
      recorded.draws!.length = 0;
      card.dispatchEvent(new Event('animationcancel', { bubbles: true }));
      flushRaf(10);
      expect(recorded.draws!.filter((d) => d.renderRole === 0).at(-1)!.quadRect).toEqual([340, 190, 240, 120]);
      expect(engine.getPointLightStats().active).toBe(false);

      // 6. Bounded 0 FPS sleep guarantee: orphaned transitionrun / animationstart NEVER receiving end/cancel
      dispatchTransition(card, 'transitionrun', 'left');
      // Unrelated color transitionend must not cancel it early, nor leave it stuck forever
      dispatchTransition(card, 'transitionend', 'color');
      expect(engine.getPointLightStats().active).toBe(true);

      const framesForTransition = flushRaf(40, 40);
      expect(framesForTransition).toBeLessThan(40);
      expect(engine.getPointLightStats().active).toBe(false);
      expect(engine.getPointLightStats().fps).toBe(0);

      card.dispatchEvent(new Event('animationstart', { bubbles: true }));
      expect(engine.getPointLightStats().active).toBe(true);
      const framesForAnimation = flushRaf(40, 40);
      expect(framesForAnimation).toBeLessThan(40);
      expect(engine.getPointLightStats().active).toBe(false);
      expect(engine.getPointLightStats().fps).toBe(0);
    } finally {
      engine?.dispose();
      rafCallbacks.clear();
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCaf;
    }
  });

  it('suppresses WebGL2 draws & hard occlusion for opacity:0 / visibility:hidden|collapse / hidden ancestors, scales uIntensity proportionally, and removes all listeners on dispose()', () => {
    const recorded: RecordedUniformCalls = {
      collimationByShapeKind: [],
      renderRoles: [],
      scissorClearCount: 0,
      draws: [],
    };
    restoreWebGL = installMockWebGL2(recorded);

    const lower = document.createElement('div');
    lower.style.position = 'relative';
    lower.style.zIndex = '1';
    mockRect(lower, { top: 100, left: 100, width: 400, height: 300 });

    const upperParent = document.createElement('div');
    upperParent.style.position = 'relative';
    upperParent.style.zIndex = '20';
    const upper = document.createElement('div');
    mockRect(upper, { top: 120, left: 120, width: 300, height: 200 });
    upperParent.appendChild(upper);

    const shadowHost = document.createElement('div');
    shadowHost.style.position = 'relative';
    shadowHost.style.zIndex = '30';
    const sr = shadowHost.attachShadow({ mode: 'open' });
    const shadowCard = document.createElement('div');
    mockRect(shadowCard, { top: 140, left: 140, width: 220, height: 140 });
    sr.appendChild(shadowCard);

    document.body.append(lower, upperParent, shadowHost);

    const engine = createSoftGlassEngine(document);
    engine.attachSurface(lower, { preset: 'ide-dark-card', viewportCulling: false });
    engine.attachSurface(upper, { preset: 'ide-dark-card', viewportCulling: false });
    engine.attachSurface(shadowCard, { preset: 'ide-dark-card', viewportCulling: false });

    // Baseline all visible: upper & shadowCard emit occlusion (uRenderRole === 2) + intensity at 1.0
    shadowHost.style.opacity = '0'; // keep shadowCard hidden while testing upper baseline
    engine.setPointLightCursor(250, 200, true, true);

    const upperFullRim = recorded.draws!.find(
      (d) => d.renderRole === 0 && d.quadRect[0] === 120
    );
    const upperFullDodge = recorded.draws!.find(
      (d) => d.renderRole === 1 && d.quadRect[0] === 120
    );
    expect(upperFullRim).toBeDefined();
    expect(upperFullDodge).toBeDefined();
    expect(recorded.draws!.some((d) => d.renderRole === 2 && d.quadRect[0] === 120)).toBe(true);
    // Shadow host opacity: 0 -> zero draw calls & zero occlusion for shadowCard
    expect(recorded.draws!.some((d) => d.quadRect[0] === 140)).toBe(false);

    // 1. Fractional opacity 0.4 scales uIntensity proportionally in both rim & dodge layers
    upper.style.opacity = '0.4';
    recorded.draws!.length = 0;
    engine.notifySurfacePositionChanged(upper);
    const upperFracRim = recorded.draws!.find((d) => d.renderRole === 0 && d.quadRect[0] === 120);
    const upperFracDodge = recorded.draws!.find((d) => d.renderRole === 1 && d.quadRect[0] === 120);
    expect(upperFracRim).toBeDefined();
    expect(upperFracDodge).toBeDefined();
    expect(upperFracRim!.intensity).toBeCloseTo(upperFullRim!.intensity * 0.4, 4);
    expect(upperFracDodge!.intensity).toBeCloseTo(upperFullDodge!.intensity * 0.4, 4);

    // Near-transparent opacity 0.03 (> 0.005, <= 0.05): still draws proportionally, skips hard occlusion uRenderRole === 2
    upper.style.opacity = '0.03';
    recorded.draws!.length = 0;
    engine.notifySurfacePositionChanged(upper);
    const upperFaintRim = recorded.draws!.find((d) => d.renderRole === 0 && d.quadRect[0] === 120);
    expect(upperFaintRim).toBeDefined();
    expect(upperFaintRim!.intensity).toBeCloseTo(upperFullRim!.intensity * 0.03, 4);
    expect(recorded.draws!.some((d) => d.renderRole === 2)).toBe(false);

    // 2. Invisible surface states emit zero draw calls and zero uRenderRole === 2 occlusion
    const assertUpperSuppressed = () => {
      recorded.draws!.length = 0;
      engine.notifySurfacePositionChanged();
      expect(recorded.draws!.some((d) => d.quadRect[0] === 120)).toBe(false);
      expect(recorded.draws!.some((d) => d.renderRole === 2)).toBe(false);
      expect(engine.getPointLightStats().visibleLitSurfaces).toBe(1);
    };

    upper.style.opacity = '0';
    assertUpperSuppressed();

    upper.style.opacity = '1';
    upper.style.visibility = 'hidden';
    assertUpperSuppressed();

    upper.style.visibility = 'collapse';
    assertUpperSuppressed();

    upper.style.visibility = 'visible';
    upperParent.style.opacity = '0';
    assertUpperSuppressed();

    // 3. Zero-residue listener removal on dispose()
    const docRemoveSpy = vi.spyOn(document, 'removeEventListener');
    const rootRemoveSpy = vi.spyOn(document.documentElement, 'removeEventListener');
    const winRemoveSpy = vi.spyOn(window, 'removeEventListener');

    engine.dispose();

    const docRemovedTypes = docRemoveSpy.mock.calls.map((c) => `${String(c[0])}:${String(c[2] ?? false)}`);
    expect(docRemovedTypes).toContain('pointermove:true');
    expect(docRemovedTypes).toContain('scroll:true');
    expect(docRemovedTypes).toContain('transitionrun:true');
    expect(docRemovedTypes).toContain('transitionend:true');
    expect(docRemovedTypes).toContain('transitioncancel:true');
    expect(docRemovedTypes).toContain('animationstart:true');
    expect(docRemovedTypes).toContain('animationend:true');
    expect(docRemovedTypes).toContain('animationcancel:true');
    expect(rootRemoveSpy.mock.calls.map((c) => c[0])).toEqual(
      expect.arrayContaining(['pointerenter', 'pointerleave'])
    );
    const winRemovedTypes = winRemoveSpy.mock.calls.map((c) => c[0]);
    expect(winRemovedTypes).toEqual(expect.arrayContaining(['mouseout', 'resize']));
    expect(winRemovedTypes).not.toContain('blur');

    // Subsequent events post-dispose must cause zero errors and zero DOM/listener activity
    const rafSpy = vi.spyOn(globalThis, 'requestAnimationFrame');
    for (const [target, type] of [
      [document, 'pointermove'],
      [document, 'scroll'],
      [upper, 'transitionrun'],
      [upper, 'transitionend'],
      [upper, 'transitioncancel'],
      [upper, 'animationstart'],
      [upper, 'animationend'],
      [upper, 'animationcancel'],
      [document.documentElement, 'pointerenter'],
      [document.documentElement, 'pointerleave'],
      [window, 'mouseout'],
      [window, 'blur'],
      [window, 'resize'],
    ] as const) {
      expect(() => target.dispatchEvent(new Event(type, { bubbles: true }))).not.toThrow();
    }
    expect(rafSpy).not.toHaveBeenCalled();
    expect(document.body.querySelectorAll('canvas')).toHaveLength(0);
  });

  it('uses crisp circular border-radius and skips c_clip_sdf & clip-path when shape.kind === "rect" and squircleExponent === 2.0, while restoring exact original border-radius on dispose()', () => {
    const engine = createSoftGlassEngine(document);

    // 1. Leaf-plate-like element with NO initial inline border-radius or clip-path
    const plateEl = document.createElement('div');
    mockRect(plateEl, { top: 40, left: 40, width: 220, height: 160 });

    // 2. Host element with pre-existing inline border-radius and clip-path
    const customEl = document.createElement('div');
    customEl.style.borderRadius = '14px';
    customEl.style.clipPath = 'inset(2px)';
    mockRect(customEl, { top: 240, left: 40, width: 280, height: 120 });

    // 3. Non-rect shapes (l-panel & hollow-rect) with squircleExponent: 2.0 must STILL use path clip
    const lPanelEl = document.createElement('div');
    mockRect(lPanelEl, { top: 0, left: 0, width: 1200, height: 800 });

    const hollowEl = document.createElement('div');
    mockRect(hollowEl, { top: 40, left: 400, width: 320, height: 220 });

    document.body.append(lPanelEl, plateEl, customEl, hollowEl);

    const hPlate = engine.attachSurface(plateEl, {
      shape: { kind: 'rect' },
      params: { cornerRadius: 10, squircleExponent: 2.0 },
      viewportCulling: false,
    });
    const hCustom = engine.attachSurface(customEl, {
      shape: { kind: 'rect' },
      params: { cornerRadius: 20, squircleExponent: 2.0 },
      viewportCulling: false,
    });

    // Circular rect fast-path: inline circular border-radius, NO polygon clip-path, NO c_clip_sdf
    expect(plateEl.style.borderRadius).toBe('10px');
    expect(plateEl.style.clipPath).toBe('');
    expect(hPlate.getDiagnostics().squircleClipActive).toBe(false);
    expect(hPlate.getDiagnostics().clipPathId).toBeNull();
    const plateFilter = document.getElementById(hPlate.getDiagnostics().filterId);
    expect(plateFilter).not.toBeNull();
    expect(plateFilter!.querySelector('[result="c_clip_sdf"]')).toBeNull();
    expect(plateFilter!.querySelector('[result="c_clip_mask"]')).toBeNull();
    expect(plateFilter!.querySelector('[result="final_clipped"]')).toBeNull();

    expect(customEl.style.borderRadius).toBe('20px');
    expect(customEl.style.clipPath).toBe('inset(2px)');
    expect(hCustom.getDiagnostics().squircleClipActive).toBe(false);
    const customFilter = document.getElementById(hCustom.getDiagnostics().filterId);
    expect(customFilter!.querySelector('[result="c_clip_sdf"]')).toBeNull();

    // Updating cornerRadius keeps circular path; toggling squircleExponent 3.2 -> 2.0 toggles cleanly
    hPlate.updateParams({ cornerRadius: 16 });
    expect(plateEl.style.borderRadius).toBe('16px');
    expect(plateEl.style.clipPath).toBe('');
    expect(document.getElementById(hPlate.getDiagnostics().filterId)!.querySelector('[result="c_clip_sdf"]')).toBeNull();

    hPlate.updateParams({ squircleExponent: 3.2 });
    expect(plateEl.style.borderRadius).toBe('0px');
    expect(plateEl.style.clipPath).toMatch(/^path\("/);
    expect(hPlate.getDiagnostics().squircleClipActive).toBe(true);
    expect(document.getElementById(hPlate.getDiagnostics().filterId)!.querySelector('[result="c_clip_sdf"]')).not.toBeNull();

    hPlate.updateParams({ squircleExponent: 2.0 });
    expect(plateEl.style.borderRadius).toBe('16px');
    expect(plateEl.style.clipPath).toBe('');
    expect(hPlate.getDiagnostics().squircleClipActive).toBe(false);
    expect(document.getElementById(hPlate.getDiagnostics().filterId)!.querySelector('[result="c_clip_sdf"]')).toBeNull();

    // Non-rect shapes still use CSG clip-path even when squircleExponent === 2.0
    const hL = engine.attachSurface(lPanelEl, {
      shape: {
        kind: 'l-panel',
        orientation: 'top-left',
        armWidth: 280,
        armHeight: 46,
        innerCornerRadius: 12,
      },
      params: { cornerRadius: 0, squircleExponent: 2.0 },
      skipFilterSdfClip: true,
      viewportCulling: false,
    });
    expect(lPanelEl.style.clipPath).toMatch(/^path\("/);
    expect(hL.getDiagnostics().squircleClipActive).toBe(true);

    const hHollow = engine.attachSurface(hollowEl, {
      shape: { kind: 'hollow-rect', inset: 24, innerCornerRadius: 8 },
      params: { cornerRadius: 12, squircleExponent: 2.0 },
      viewportCulling: false,
    });
    expect(hollowEl.style.clipPath).toMatch(/^path\("/);
    expect(hHollow.getDiagnostics().squircleClipActive).toBe(true);
    expect(document.getElementById(hHollow.getDiagnostics().filterId)!.querySelector('[result="c_clip_sdf"]')).not.toBeNull();

    // Dispose restores exact original inline border-radius & clip-path
    hPlate.dispose();
    expect(plateEl.style.borderRadius).toBe('');
    expect(plateEl.style.clipPath).toBe('');

    hCustom.dispose();
    expect(customEl.style.borderRadius).toBe('14px');
    expect(customEl.style.clipPath).toBe('inset(2px)');

    engine.dispose();
  });

  it('independently caps each SDF map axis within Skia-safe limits without short-axis collapse across ultra-wide, tall-narrow, and L-panel surfaces', () => {
    const recorder = installCanvas2DRecorder('caps');
    const { byUrl } = recorder;
    const cache = new SdfMapCache(document, 'data-url', 64);
    try {
      const cases: Array<{
        name: string;
        width: number;
        height: number;
        cornerRadius: number;
        squircleExponent: number;
        shape: SoftGlassShape;
        expRim: [number, number];
        expSpec: [number, number];
        expClip: [number, number];
        expPost: [number, number];
        expNorm: [number, number];
      }> = [
        {
          name: 'composer-960x80',
          width: 960,
          height: 80,
          cornerRadius: 20,
          squircleExponent: 2.0,
          shape: { kind: 'rect' },
          expRim: [300, 80],
          expSpec: [256, 80],
          expClip: [256, 80],
          expPost: [256, 80],
          expNorm: [512, 80],
        },
        {
          name: 'wide-bubble-766x40',
          width: 766,
          height: 40,
          cornerRadius: 20,
          squircleExponent: 2.0,
          shape: { kind: 'rect' },
          expRim: [300, 40],
          expSpec: [256, 40],
          expClip: [256, 40],
          expPost: [256, 40],
          expNorm: [512, 40],
        },
        {
          name: 'collapsed-topbar-1850x46',
          width: 1850,
          height: 46,
          cornerRadius: 0,
          squircleExponent: 2.0,
          shape: { kind: 'rect' },
          expRim: [300, 46],
          expSpec: [256, 46],
          expClip: [256, 46],
          expPost: [256, 46],
          expNorm: [512, 46],
        },
        {
          name: 'region-a-lpanel-1850x1002',
          width: 1850,
          height: 1002,
          cornerRadius: 0,
          squircleExponent: 2.0,
          shape: {
            kind: 'l-panel',
            orientation: 'top-left',
            armWidth: 315,
            armHeight: 46,
            innerCornerRadius: 12,
          },
          expRim: [300, 300],
          expSpec: [256, 256],
          expClip: [256, 256],
          expPost: [256, 256],
          expNorm: [512, 512],
        },
        {
          name: 'console-rail-340x800',
          width: 340,
          height: 800,
          cornerRadius: 16,
          squircleExponent: 2.0,
          shape: { kind: 'rect' },
          expRim: [300, 300],
          expSpec: [256, 256],
          expClip: [256, 256],
          expPost: [256, 256],
          expNorm: [340, 512],
        },
        {
          name: 'narrow-rail-48x960',
          width: 48,
          height: 960,
          cornerRadius: 12,
          squircleExponent: 2.0,
          shape: { kind: 'rect' },
          expRim: [48, 300],
          expSpec: [48, 256],
          expClip: [48, 256],
          expPost: [48, 256],
          expNorm: [48, 512],
        },
      ];

      const assertMaskTilesWithinCaps = (
        label: string,
        tiles: ReadonlyArray<{ url: string; x: number; y: number; width: number; height: number }> | undefined,
        fallbackUrl: string,
        surfaceW: number,
        surfaceH: number,
        maxDim: number,
        expSingle: [number, number]
      ) => {
        if (!tiles || tiles.length <= 1) {
          const frame = byUrl.get(tiles?.[0]?.url ?? fallbackUrl);
          expect(frame, `${label} frame`).toBeDefined();
          expect([frame!.width, frame!.height], `${label} dims`).toEqual(expSingle);
          expect(frame!.width).toBeLessThanOrEqual(maxDim);
          expect(frame!.height).toBeLessThanOrEqual(maxDim);
          expect(frame!.width).toBeGreaterThanOrEqual(2);
          expect(frame!.height).toBeGreaterThanOrEqual(2);
          return;
        }

        // Multi-tile 1:1 edge decomposition: every tile fits within Skia caps and partitions [0,W]x[0,H] cleanly
        let coveredArea = 0;
        for (let i = 0; i < tiles.length; i += 1) {
          const t = tiles[i];
          const frame = byUrl.get(t.url);
          expect(frame, `${label} tile[${i}] frame`).toBeDefined();
          expect(frame!.width, `${label} tile[${i}] w <= ${maxDim}`).toBeLessThanOrEqual(maxDim);
          expect(frame!.height, `${label} tile[${i}] h <= ${maxDim}`).toBeLessThanOrEqual(maxDim);
          expect(frame!.width, `${label} tile[${i}] w >= 2`).toBeGreaterThanOrEqual(2);
          expect(frame!.height, `${label} tile[${i}] h >= 2`).toBeGreaterThanOrEqual(2);
          expect(t.x).toBeGreaterThanOrEqual(0);
          expect(t.y).toBeGreaterThanOrEqual(0);
          expect(t.x + t.width).toBeLessThanOrEqual(surfaceW + 0.01);
          expect(t.y + t.height).toBeLessThanOrEqual(surfaceH + 0.01);
          coveredArea += t.width * t.height;
          for (let j = i + 1; j < tiles.length; j += 1) {
            const o = tiles[j];
            const overlapW = Math.min(t.x + t.width, o.x + o.width) - Math.max(t.x, o.x);
            const overlapH = Math.min(t.y + t.height, o.y + o.height) - Math.max(t.y, o.y);
            expect(overlapW > 0.001 && overlapH > 0.001, `${label} tiles[${i},${j}] disjoint`).toBe(false);
          }
        }
        if (tiles.length === 8) {
          // 8-tile 1:1 perimeter ring omits empty all-zero center while bounding [0,W]x[0,H] cleanly
          let minX = Infinity;
          let minY = Infinity;
          let maxX = -Infinity;
          let maxY = -Infinity;
          for (const t of tiles) {
            minX = Math.min(minX, t.x);
            minY = Math.min(minY, t.y);
            maxX = Math.max(maxX, t.x + t.width);
            maxY = Math.max(maxY, t.y + t.height);
          }
          expect(minX, `${label} ring minX`).toBeCloseTo(0, 2);
          expect(minY, `${label} ring minY`).toBeCloseTo(0, 2);
          expect(maxX, `${label} ring maxX`).toBeCloseTo(surfaceW, 2);
          expect(maxY, `${label} ring maxY`).toBeCloseTo(surfaceH, 2);
          expect(coveredArea, `${label} ring omits empty center`).toBeGreaterThan(0);
          expect(coveredArea, `${label} ring area < full box`).toBeLessThan(surfaceW * surfaceH);
        } else {
          expect(coveredArea, `${label} exact full partition`).toBeCloseTo(surfaceW * surfaceH, 1);
        }
      };

      for (const tc of cases) {
        const rimRes = cache.getRimMask({
          width: tc.width,
          height: tc.height,
          cornerRadius: tc.cornerRadius,
          squircleExponent: tc.squircleExponent,
          rimWidth: SOFT_GLASS_BASE_OPTICS.rimWidth,
          rimInnerHaloWidth: SOFT_GLASS_BASE_OPTICS.rimInnerHaloWidth,
          rimDirectionalAngle: SOFT_GLASS_BASE_OPTICS.rimDirectionalAngle,
          rimDirectionalBias: SOFT_GLASS_BASE_OPTICS.rimDirectionalBias,
          shape: tc.shape,
        });
        assertMaskTilesWithinCaps(`${tc.name} rim`, rimRes.tiles, rimRes.url, tc.width, tc.height, 300, tc.expRim);

        const specRes = cache.getSpecularMask({
          width: tc.width,
          height: tc.height,
          cornerRadius: tc.cornerRadius,
          squircleExponent: tc.squircleExponent,
          rimWidth: SOFT_GLASS_BASE_OPTICS.rimWidth,
          rimDirectionalAngle: SOFT_GLASS_BASE_OPTICS.rimDirectionalAngle,
          rimDirectionalBias: SOFT_GLASS_BASE_OPTICS.rimDirectionalBias,
          shape: tc.shape,
        });
        assertMaskTilesWithinCaps(`${tc.name} spec`, specRes.tiles, specRes.url, tc.width, tc.height, 256, tc.expSpec);

        const clipRes = cache.getClipSdfMap({
          width: tc.width,
          height: tc.height,
          cornerRadius: tc.cornerRadius,
          squircleExponent: tc.squircleExponent,
          shape: tc.shape,
        });
        const clipFrame = byUrl.get(clipRes.url);
        expect(clipFrame, `${tc.name} clipFrame`).toBeDefined();
        expect([clipFrame!.width, clipFrame!.height], `${tc.name} clip dims`).toEqual(tc.expClip);
        expect(clipFrame!.width).toBeLessThanOrEqual(256);
        expect(clipFrame!.height).toBeLessThanOrEqual(256);

        const gpuRes = cache.getGpuRefractionMaps({
          width: tc.width,
          height: tc.height,
          guardPad: 24,
          cornerRadius: tc.cornerRadius,
          squircleExponent: tc.squircleExponent,
          bevelWidth: SOFT_GLASS_BASE_OPTICS.bevelWidth,
          effectiveScale: SOFT_GLASS_BASE_OPTICS.refractionStrength,
          chromaticDispersion: SOFT_GLASS_BASE_OPTICS.chromaticDispersion,
          shape: tc.shape,
        });
        expect(gpuRes.shells.length, `${tc.name} gpu shells`).toBeGreaterThanOrEqual(1);
        expect(gpuRes.shells.length, `${tc.name} gpu shells max`).toBeLessThanOrEqual(4);
        for (let sIdx = 0; sIdx < gpuRes.shells.length; sIdx++) {
          const shell = gpuRes.shells[sIdx];
          assertMaskTilesWithinCaps(
            `${tc.name} shell ${sIdx + 1} postMask`,
            shell.postMaskTiles,
            shell.postMaskUrl,
            tc.width,
            tc.height,
            256,
            tc.expPost
          );
          for (const tap of shell.taps) {
            const tapFrame = byUrl.get(tap.url);
            expect(tapFrame, `${tc.name} gpuRefract s${sIdx + 1} tap ${tap.octant}`).toBeDefined();
            expect(tapFrame!.width).toBeGreaterThanOrEqual(2);
            expect(tapFrame!.height).toBeGreaterThanOrEqual(2);
            expect(tapFrame!.width).toBeLessThanOrEqual(96);
            expect(tapFrame!.height).toBeLessThanOrEqual(96);
          }
        }

        const lensRes = cache.getRimLensingMaps({
          width: tc.width,
          height: tc.height,
          cornerRadius: tc.cornerRadius,
          squircleExponent: tc.squircleExponent,
          rimInwardShift: SOFT_GLASS_BASE_OPTICS.rimInwardShift,
          rimLensingBlur: SOFT_GLASS_BASE_OPTICS.rimLensingBlur,
          shape: tc.shape,
        });
        for (const tap of lensRes.taps) {
          const tapFrame = byUrl.get(tap.url);
          expect(tapFrame, `${tc.name} rimLens tap ${tap.octant}`).toBeDefined();
          expect(tapFrame!.width).toBeGreaterThanOrEqual(2);
          expect(tapFrame!.height).toBeGreaterThanOrEqual(2);
          expect(tapFrame!.width).toBeLessThanOrEqual(84);
          expect(tapFrame!.height).toBeLessThanOrEqual(84);
        }

        const dispRes = cache.getDisplacementMap({
          width: tc.width,
          height: tc.height,
          cornerRadius: tc.cornerRadius,
          squircleExponent: tc.squircleExponent,
          bevelWidth: SOFT_GLASS_BASE_OPTICS.bevelWidth,
          effectiveScale: SOFT_GLASS_BASE_OPTICS.refractionStrength,
          chromaticDispersion: SOFT_GLASS_BASE_OPTICS.chromaticDispersion,
          shape: tc.shape,
        });
        const dispFrame = byUrl.get(dispRes.url);
        expect(dispFrame).toBeDefined();
        expect(dispFrame!.width).toBeGreaterThanOrEqual(2);
        expect(dispFrame!.height).toBeGreaterThanOrEqual(2);
        expect(dispFrame!.width).toBeLessThanOrEqual(512);
        expect(dispFrame!.height).toBeLessThanOrEqual(512);

        const normBuf = getPointLightNormalBuffer({
          width: tc.width,
          height: tc.height,
          cornerRadius: tc.cornerRadius,
          squircleExponent: tc.squircleExponent,
          bevelWidth: SOFT_GLASS_BASE_OPTICS.bevelWidth,
          shape: tc.shape,
        });
        expect([normBuf.width, normBuf.height], `${tc.name} normal buffer dims`).toEqual(tc.expNorm);
        expect(normBuf.data.length).toBe(normBuf.width * normBuf.height * 4);
      }

      expect(recorder.getImageDataCalls()).toBe(0);
    } finally {
      cache.dispose();
      recorder.restore();
    }
  });

  it('never drops or skips active top/bottom/left/right edge pixels on rect SDF maps and preserves 4-edge symmetry + non-convex edge lighting + degenerate safety', () => {
    const recorder = installCanvas2DRecorder('edge');
    const { byUrl } = recorder;

    const maxAlphaBox = (
      frame: { width: number; height: number; data: Uint8ClampedArray | Uint8Array },
      x0: number,
      x1: number,
      y0: number,
      y1: number
    ): number => {
      const cx0 = Math.max(0, Math.min(frame.width - 1, Math.floor(x0)));
      const cx1 = Math.max(0, Math.min(frame.width - 1, Math.ceil(x1)));
      const cy0 = Math.max(0, Math.min(frame.height - 1, Math.floor(y0)));
      const cy1 = Math.max(0, Math.min(frame.height - 1, Math.ceil(y1)));
      let best = 0;
      for (let y = cy0; y <= cy1; y += 1) {
        for (let x = cx0; x <= cx1; x += 1) {
          const a = frame.data[(y * frame.width + x) * 4 + 3];
          if (a > best) best = a;
        }
      }
      return best;
    };

    const cache = new SdfMapCache(document, 'data-url', 128);
    try {
      // 1. Rect surfaces across extreme aspect ratios + non-multiple dimensions:
      //    interior skip-box MUST NOT zero any pixel on top, bottom, left, or right edges.
      const rectCases = [
        { name: 'bubble-766x40', width: 766, height: 40, cornerRadius: 20, squircleExponent: 2.0 },
        { name: 'composer-960x80', width: 960, height: 80, cornerRadius: 20, squircleExponent: 2.0 },
        { name: 'topbar-1850x46', width: 1850, height: 46, cornerRadius: 0, squircleExponent: 2.0 },
        { name: 'console-340x800', width: 340, height: 800, cornerRadius: 16, squircleExponent: 2.0 },
        { name: 'narrow-48x960', width: 48, height: 960, cornerRadius: 12, squircleExponent: 2.0 },
        { name: 'bubble-151.48x40', width: 151.48, height: 40, cornerRadius: 20, squircleExponent: 2.0 },
        { name: 'bubble-217.25x43.5', width: 217.25, height: 43.5, cornerRadius: 18, squircleExponent: 3.4 },
      ];

      const sampleMaskSurfaceAlpha = (
        tiles: ReadonlyArray<{ url: string; x: number; y: number; width: number; height: number }> | undefined,
        fallbackUrl: string,
        surfaceW: number,
        surfaceH: number,
        sx: number,
        sy: number
      ): number => {
        const list =
          tiles && tiles.length > 0
            ? tiles
            : [{ url: fallbackUrl, x: 0, y: 0, width: surfaceW, height: surfaceH }];
        const cx = Math.max(0.01, Math.min(surfaceW - 0.01, sx));
        const cy = Math.max(0.01, Math.min(surfaceH - 0.01, sy));
        for (const t of list) {
          if (cx >= t.x - 1e-4 && cx <= t.x + t.width + 1e-4 && cy >= t.y - 1e-4 && cy <= t.y + t.height + 1e-4) {
            const frame = byUrl.get(t.url);
            if (!frame) return 0;
            const u = Math.max(0, Math.min(0.9999, (cx - t.x) / Math.max(1e-4, t.width)));
            const v = Math.max(0, Math.min(0.9999, (cy - t.y) / Math.max(1e-4, t.height)));
            const px = Math.min(frame.width - 1, Math.floor(u * frame.width));
            const py = Math.min(frame.height - 1, Math.floor(v * frame.height));
            return frame.data[(py * frame.width + px) * 4 + 3] ?? 0;
          }
        }
        return 0;
      };

      const maxMaskSurfaceBox = (
        tiles: ReadonlyArray<{ url: string; x: number; y: number; width: number; height: number }> | undefined,
        fallbackUrl: string,
        surfaceW: number,
        surfaceH: number,
        x0: number,
        x1: number,
        y0: number,
        y1: number
      ): number => {
        let best = 0;
        const ix0 = Math.max(0, Math.floor(x0));
        const ix1 = Math.min(Math.ceil(surfaceW) - 1, Math.ceil(x1));
        const iy0 = Math.max(0, Math.floor(y0));
        const iy1 = Math.min(Math.ceil(surfaceH) - 1, Math.ceil(y1));
        for (let y = iy0; y <= iy1; y += 1) {
          for (let x = ix0; x <= ix1; x += 1) {
            const a = sampleMaskSurfaceAlpha(tiles, fallbackUrl, surfaceW, surfaceH, x + 0.5, y + 0.5);
            if (a > best) best = a;
          }
        }
        return best;
      };

      for (const tc of rectCases) {
        for (const bias of [SOFT_GLASS_BASE_OPTICS.rimDirectionalBias, 0]) {
          for (const dilateOuterEdge of [true, false]) {
            const rim = cache.getRimMask({
              width: tc.width,
              height: tc.height,
              cornerRadius: tc.cornerRadius,
              squircleExponent: tc.squircleExponent,
              rimWidth: SOFT_GLASS_BASE_OPTICS.rimWidth,
              rimInnerHaloWidth: SOFT_GLASS_BASE_OPTICS.rimInnerHaloWidth,
              rimDirectionalAngle: SOFT_GLASS_BASE_OPTICS.rimDirectionalAngle,
              rimDirectionalBias: bias,
              dilateOuterEdge,
              shape: { kind: 'rect' },
            });
            const midX = tc.width * 0.5;
            const midY = tc.height * 0.5;

            // Check across the central 40% straight span of top & bottom edges in full surface coordinates
            const spanX0 = Math.floor(tc.width * 0.3);
            const spanX1 = Math.ceil(tc.width * 0.7);
            const spanStep = Math.max(1, Math.floor((spanX1 - spanX0) / 40));
            let minTopSpan = 255;
            let minBottomSpan = 255;
            for (let x = spanX0; x <= spanX1; x += spanStep) {
              const tA = maxMaskSurfaceBox(rim.tiles, rim.url, tc.width, tc.height, x, x, 0, Math.min(3, tc.height - 1));
              const bA = maxMaskSurfaceBox(
                rim.tiles,
                rim.url,
                tc.width,
                tc.height,
                x,
                x,
                Math.max(0, tc.height - 4),
                tc.height - 1
              );
              if (tA < minTopSpan) minTopSpan = tA;
              if (bA < minBottomSpan) minBottomSpan = bA;
            }
            const topMid = maxMaskSurfaceBox(
              rim.tiles,
              rim.url,
              tc.width,
              tc.height,
              midX - 1,
              midX + 1,
              0,
              Math.min(3, tc.height - 1)
            );
            const botMid = maxMaskSurfaceBox(
              rim.tiles,
              rim.url,
              tc.width,
              tc.height,
              midX - 1,
              midX + 1,
              Math.max(0, tc.height - 4),
              tc.height - 1
            );
            const leftMid = maxMaskSurfaceBox(
              rim.tiles,
              rim.url,
              tc.width,
              tc.height,
              0,
              Math.min(3, tc.width - 1),
              midY - 1,
              midY + 1
            );
            const rightMid = maxMaskSurfaceBox(
              rim.tiles,
              rim.url,
              tc.width,
              tc.height,
              Math.max(0, tc.width - 4),
              tc.width - 1,
              midY - 1,
              midY + 1
            );

            const tag = `${tc.name} bias=${bias} dilate=${dilateOuterEdge}`;
            // With 1:1 edge-tiled masks, every rect surface retains crisp >= 80 rim alpha on ALL 4 edges!
            expect(minTopSpan, `${tag} top span`).toBeGreaterThanOrEqual(80);
            expect(minBottomSpan, `${tag} bottom span`).toBeGreaterThanOrEqual(80);
            expect(leftMid, `${tag} left mid`).toBeGreaterThanOrEqual(80);
            expect(rightMid, `${tag} right mid`).toBeGreaterThanOrEqual(80);

            // Strong top/bottom and left/right symmetry (never clipped/skipped on bottom or right)
            expect(botMid, `${tag} bottom vs top`).toBeGreaterThanOrEqual(topMid * 0.75);
            expect(topMid, `${tag} top vs bottom`).toBeGreaterThanOrEqual(botMid * 0.75);
            expect(rightMid, `${tag} right vs left`).toBeGreaterThanOrEqual(leftMid * 0.75);
            expect(leftMid, `${tag} left vs right`).toBeGreaterThanOrEqual(rightMid * 0.75);
          }
        }

        // Specular mask:
        // - Isotropic (bias=0): all 4 edges strong & symmetric (proving skip-box never clips any edge)
        // - Directional (145° vs opposite -35°): both top and bottom achieve strong specular when lit
        const specIso = cache.getSpecularMask({
          width: tc.width,
          height: tc.height,
          cornerRadius: tc.cornerRadius,
          squircleExponent: tc.squircleExponent,
          rimWidth: SOFT_GLASS_BASE_OPTICS.rimWidth,
          rimDirectionalAngle: SOFT_GLASS_BASE_OPTICS.rimDirectionalAngle,
          rimDirectionalBias: 0,
          shape: { kind: 'rect' },
        });
        const smx = tc.width * 0.5;
        const smy = tc.height * 0.5;
        const isoTop = maxMaskSurfaceBox(specIso.tiles, specIso.url, tc.width, tc.height, smx - 1, smx + 1, 0, Math.min(3, tc.height - 1));
        const isoBot = maxMaskSurfaceBox(
          specIso.tiles,
          specIso.url,
          tc.width,
          tc.height,
          smx - 1,
          smx + 1,
          Math.max(0, tc.height - 4),
          tc.height - 1
        );
        const isoLeft = maxMaskSurfaceBox(specIso.tiles, specIso.url, tc.width, tc.height, 0, Math.min(3, tc.width - 1), smy - 1, smy + 1);
        const isoRight = maxMaskSurfaceBox(
          specIso.tiles,
          specIso.url,
          tc.width,
          tc.height,
          Math.max(0, tc.width - 4),
          tc.width - 1,
          smy - 1,
          smy + 1
        );
        expect(isoTop, `${tc.name} spec(iso) top`).toBeGreaterThanOrEqual(80);
        expect(isoBot, `${tc.name} spec(iso) bottom`).toBeGreaterThanOrEqual(isoTop * 0.75);
        expect(isoTop, `${tc.name} spec(iso) top vs bot`).toBeGreaterThanOrEqual(isoBot * 0.75);
        expect(isoLeft, `${tc.name} spec(iso) left`).toBeGreaterThanOrEqual(80);
        expect(isoRight, `${tc.name} spec(iso) right`).toBeGreaterThanOrEqual(isoLeft * 0.75);

        const specDir145 = cache.getSpecularMask({
          width: tc.width,
          height: tc.height,
          cornerRadius: tc.cornerRadius,
          squircleExponent: tc.squircleExponent,
          rimWidth: SOFT_GLASS_BASE_OPTICS.rimWidth,
          rimDirectionalAngle: 145,
          rimDirectionalBias: 1,
          shape: { kind: 'rect' },
        });
        const specDirOpp = cache.getSpecularMask({
          width: tc.width,
          height: tc.height,
          cornerRadius: tc.cornerRadius,
          squircleExponent: tc.squircleExponent,
          rimWidth: SOFT_GLASS_BASE_OPTICS.rimWidth,
          rimDirectionalAngle: -35,
          rimDirectionalBias: 1,
          shape: { kind: 'rect' },
        });
        const top145 = maxMaskSurfaceBox(specDir145.tiles, specDir145.url, tc.width, tc.height, smx - 1, smx + 1, 0, Math.min(3, tc.height - 1));
        const bot145 = maxMaskSurfaceBox(
          specDir145.tiles,
          specDir145.url,
          tc.width,
          tc.height,
          smx - 1,
          smx + 1,
          Math.max(0, tc.height - 4),
          tc.height - 1
        );
        const botOpp = maxMaskSurfaceBox(
          specDirOpp.tiles,
          specDirOpp.url,
          tc.width,
          tc.height,
          smx - 1,
          smx + 1,
          Math.max(0, tc.height - 4),
          tc.height - 1
        );
        expect(top145, `${tc.name} spec(145) top`).toBeGreaterThanOrEqual(80);
        expect(bot145, `${tc.name} spec(145) bottom non-zero`).toBeGreaterThan(0);
        expect(botOpp, `${tc.name} spec(-35) bottom matches top(145)`).toBeGreaterThanOrEqual(top145 * 0.75);

        // GPU refraction postMask1 (gpm_1): all 4 edges have active bevel weight
        const gpu = cache.getGpuRefractionMaps({
          width: tc.width,
          height: tc.height,
          guardPad: 24,
          cornerRadius: tc.cornerRadius,
          squircleExponent: tc.squircleExponent,
          bevelWidth: SOFT_GLASS_BASE_OPTICS.bevelWidth,
          effectiveScale: SOFT_GLASS_BASE_OPTICS.refractionStrength,
          chromaticDispersion: SOFT_GLASS_BASE_OPTICS.chromaticDispersion,
          shape: { kind: 'rect' },
        });
        expect(gpu.shells.length, `${tc.name} gpu shells`).toBeGreaterThanOrEqual(1);
        const pm1Tiles = gpu.shells[0].postMaskTiles;
        const pm1Url = gpu.shells[0].postMaskUrl;
        const pmTop = maxMaskSurfaceBox(pm1Tiles, pm1Url, tc.width, tc.height, smx - 1, smx + 1, 0, Math.min(4, tc.height - 1));
        const pmBot = maxMaskSurfaceBox(
          pm1Tiles,
          pm1Url,
          tc.width,
          tc.height,
          smx - 1,
          smx + 1,
          Math.max(0, tc.height - 5),
          tc.height - 1
        );
        const pmLeft = maxMaskSurfaceBox(pm1Tiles, pm1Url, tc.width, tc.height, 0, Math.min(4, tc.width - 1), smy - 1, smy + 1);
        const pmRight = maxMaskSurfaceBox(
          pm1Tiles,
          pm1Url,
          tc.width,
          tc.height,
          Math.max(0, tc.width - 5),
          tc.width - 1,
          smy - 1,
          smy + 1
        );
        expect(pmTop, `${tc.name} gpm_1 top`).toBeGreaterThan(0);
        expect(pmBot, `${tc.name} gpm_1 bottom`).toBeGreaterThanOrEqual(pmTop * 0.75);
        expect(pmLeft, `${tc.name} gpm_1 left`).toBeGreaterThan(0);
        expect(pmRight, `${tc.name} gpm_1 right`).toBeGreaterThanOrEqual(pmLeft * 0.75);

        // Valve-SDF clip map (c_clip_sdf): interior center strictly inside (> 128)
        const clip = cache.getClipSdfMap({
          width: tc.width,
          height: tc.height,
          cornerRadius: tc.cornerRadius,
          squircleExponent: tc.squircleExponent,
          shape: { kind: 'rect' },
        });
        const cf = byUrl.get(clip.url)!;
        const centerClipA = cf.data[(Math.floor(cf.height / 2) * cf.width + Math.floor(cf.width / 2)) * 4 + 3];
        expect(centerClipA, `${tc.name} c_clip_sdf center`).toBeGreaterThan(128);

        // Normal buffer: 4 outward edge normals point outward with non-zero bevel sheen & glass alpha
        const nb = getPointLightNormalBuffer({
          width: tc.width,
          height: tc.height,
          cornerRadius: tc.cornerRadius,
          squircleExponent: tc.squircleExponent,
          bevelWidth: SOFT_GLASS_BASE_OPTICS.bevelWidth,
          shape: { kind: 'rect' },
        });
        const nmx = Math.floor(nb.width / 2);
        const nmy = Math.floor(nb.height / 2);
        const topPix = (0 * nb.width + nmx) * 4;
        const botPix = ((nb.height - 1) * nb.width + nmx) * 4;
        const leftPix = (nmy * nb.width + 0) * 4;
        const rightPix = (nmy * nb.width + (nb.width - 1)) * 4;
        expect(nb.data[topPix + 1], `${tc.name} top ny < 0`).toBeLessThan(90);
        expect(nb.data[botPix + 1], `${tc.name} bottom ny > 0`).toBeGreaterThan(165);
        expect(nb.data[leftPix], `${tc.name} left nx < 0`).toBeLessThan(90);
        expect(nb.data[rightPix], `${tc.name} right nx > 0`).toBeGreaterThan(165);
        expect(nb.data[topPix + 2]).toBeGreaterThan(0);
        expect(nb.data[botPix + 2]).toBeGreaterThan(0);
        expect(nb.data[leftPix + 2]).toBeGreaterThan(0);
        expect(nb.data[rightPix + 2]).toBeGreaterThan(0);
      }

      // 2. Non-convex l-panel (Region A 1850x1002): outer edges AND inner reflex arms retain strong lighting
      const lShape: SoftGlassShape = {
        kind: 'l-panel',
        orientation: 'top-left',
        armWidth: 315,
        armHeight: 46,
        innerCornerRadius: 12,
      };
      const lRim = cache.getRimMask({
        width: 1850,
        height: 1002,
        cornerRadius: 0,
        squircleExponent: 2.0,
        rimWidth: SOFT_GLASS_BASE_OPTICS.rimWidth,
        rimInnerHaloWidth: SOFT_GLASS_BASE_OPTICS.rimInnerHaloWidth,
        rimDirectionalAngle: SOFT_GLASS_BASE_OPTICS.rimDirectionalAngle,
        rimDirectionalBias: SOFT_GLASS_BASE_OPTICS.rimDirectionalBias,
        shape: lShape,
      });
      const lRimFrame = byUrl.get(lRim.url)!;
      // Outer titlebar top, outer sidebar left (at 1850px wide, x=0 texel center is 3.08px inward > rimWidth 2.02px),
      // inner titlebar bottom (y ~ 46/1002 * 300 = 14), inner sidebar right (x ~ 315/1850 * 300 = 51)
      expect(maxAlphaBox(lRimFrame, 150, 170, 0, 2)).toBeGreaterThanOrEqual(80);
      expect(maxAlphaBox(lRimFrame, 0, 2, 140, 160)).toBeGreaterThanOrEqual(10);
      expect(maxAlphaBox(lRimFrame, 150, 170, 11, 16)).toBeGreaterThanOrEqual(80);
      expect(maxAlphaBox(lRimFrame, 48, 54, 140, 160)).toBeGreaterThanOrEqual(80);

      // Standard-width l-panel (1200x800, half-texel = 2.0px ~= rimWidth 2.02px): ALL outer & inner edges strongly lit
      const lRimStd = cache.getRimMask({
        width: 1200,
        height: 800,
        cornerRadius: 0,
        squircleExponent: 2.0,
        rimWidth: SOFT_GLASS_BASE_OPTICS.rimWidth,
        rimInnerHaloWidth: SOFT_GLASS_BASE_OPTICS.rimInnerHaloWidth,
        rimDirectionalAngle: SOFT_GLASS_BASE_OPTICS.rimDirectionalAngle,
        rimDirectionalBias: SOFT_GLASS_BASE_OPTICS.rimDirectionalBias,
        shape: {
          kind: 'l-panel',
          orientation: 'top-left',
          armWidth: 260,
          armHeight: 46,
          innerCornerRadius: 12,
        },
      });
      const lStdFrame = byUrl.get(lRimStd.url)!;
      expect(maxAlphaBox(lStdFrame, 150, 170, 0, 2)).toBeGreaterThanOrEqual(80);
      expect(maxAlphaBox(lStdFrame, 0, 2, 140, 160)).toBeGreaterThanOrEqual(70);
      expect(maxAlphaBox(lStdFrame, 150, 170, 15, 20)).toBeGreaterThanOrEqual(80);
      expect(maxAlphaBox(lStdFrame, 62, 68, 140, 160)).toBeGreaterThanOrEqual(80);

      const lNorm = getPointLightNormalBuffer({
        width: 1850,
        height: 1002,
        cornerRadius: 0,
        squircleExponent: 2.0,
        bevelWidth: SOFT_GLASS_BASE_OPTICS.bevelWidth,
        shape: lShape,
      });
      // Open notch interior (x=1200, y=600) MUST have strict 0 alpha
      const notchX = Math.floor((1200 / 1850) * lNorm.width);
      const notchY = Math.floor((600 / 1002) * lNorm.height);
      expect(lNorm.data[(notchY * lNorm.width + notchX) * 4 + 3]).toBe(0);
      // Solid sidebar interior (x=150, y=500) MUST have positive glass alpha
      const armX = Math.floor((150 / 1850) * lNorm.width);
      const armY = Math.floor((500 / 1002) * lNorm.height);
      expect(lNorm.data[(armY * lNorm.width + armX) * 4 + 3]).toBeGreaterThan(128);

      // 3. Non-convex hollow-rect ("回"): outer 4 edges AND inner 4 hole edges retain strong lighting; hole center alpha === 0
      const hollowShape: SoftGlassShape = {
        kind: 'hollow-rect',
        inset: 44,
        innerCornerRadius: 12,
      };
      const hRim = cache.getRimMask({
        width: 600,
        height: 400,
        cornerRadius: 20,
        squircleExponent: 2.0,
        rimWidth: SOFT_GLASS_BASE_OPTICS.rimWidth,
        rimInnerHaloWidth: SOFT_GLASS_BASE_OPTICS.rimInnerHaloWidth,
        rimDirectionalAngle: SOFT_GLASS_BASE_OPTICS.rimDirectionalAngle,
        rimDirectionalBias: SOFT_GLASS_BASE_OPTICS.rimDirectionalBias,
        shape: hollowShape,
      });
      const hRimFrame = byUrl.get(hRim.url)!;
      const hmx = Math.floor(hRimFrame.width / 2);
      const hmy = Math.floor(hRimFrame.height / 2);
      const innerTopY = Math.round((44 / 400) * hRimFrame.height);
      const innerBotY = Math.round(((400 - 44) / 400) * hRimFrame.height);
      const innerLeftX = Math.round((44 / 600) * hRimFrame.width);
      const innerRightX = Math.round(((600 - 44) / 600) * hRimFrame.width);
      // Outer 4 edges
      expect(maxAlphaBox(hRimFrame, hmx - 2, hmx + 2, 0, 2)).toBeGreaterThanOrEqual(80);
      expect(maxAlphaBox(hRimFrame, hmx - 2, hmx + 2, hRimFrame.height - 3, hRimFrame.height - 1)).toBeGreaterThanOrEqual(80);
      expect(maxAlphaBox(hRimFrame, 0, 2, hmy - 2, hmy + 2)).toBeGreaterThanOrEqual(80);
      expect(maxAlphaBox(hRimFrame, hRimFrame.width - 3, hRimFrame.width - 1, hmy - 2, hmy + 2)).toBeGreaterThanOrEqual(80);
      // Inner 4 hole edges
      expect(maxAlphaBox(hRimFrame, hmx - 2, hmx + 2, innerTopY - 3, innerTopY + 3)).toBeGreaterThanOrEqual(80);
      expect(maxAlphaBox(hRimFrame, hmx - 2, hmx + 2, innerBotY - 3, innerBotY + 3)).toBeGreaterThanOrEqual(80);
      expect(maxAlphaBox(hRimFrame, innerLeftX - 3, innerLeftX + 3, hmy - 2, hmy + 2)).toBeGreaterThanOrEqual(80);
      expect(maxAlphaBox(hRimFrame, innerRightX - 3, innerRightX + 3, hmy - 2, hmy + 2)).toBeGreaterThanOrEqual(80);

      const hNorm = getPointLightNormalBuffer({
        width: 600,
        height: 400,
        cornerRadius: 20,
        squircleExponent: 2.0,
        bevelWidth: SOFT_GLASS_BASE_OPTICS.bevelWidth,
        shape: hollowShape,
      });
      const holeCenterIdx = (Math.floor(hNorm.height / 2) * hNorm.width + Math.floor(hNorm.width / 2)) * 4;
      expect(hNorm.data[holeCenterIdx + 3]).toBe(0);

      // 4. Degenerate, extreme-aspect, and malformed (NaN/Infinity/negative/sub-pixel) inputs MUST NEVER throw or exceed caps
      const degenerateInputs: Array<{ width: number; height: number; shape: SoftGlassShape }> = [
        { width: 1, height: 2000, shape: { kind: 'rect' } },
        { width: 4000, height: 2, shape: { kind: 'rect' } },
        { width: 0.5, height: 0.5, shape: { kind: 'rect' } },
        { width: 0, height: 0, shape: { kind: 'rect' } },
        { width: -40, height: -20, shape: { kind: 'rect' } },
        { width: Number.NaN, height: 100, shape: { kind: 'rect' } },
        { width: 100, height: Number.NaN, shape: { kind: 'rect' } },
        { width: Number.POSITIVE_INFINITY, height: 50, shape: { kind: 'rect' } },
        { width: 50, height: Number.NEGATIVE_INFINITY, shape: { kind: 'rect' } },
        { width: Number.NaN, height: Number.NaN, shape: { kind: 'rect' } },
        {
          width: 4000,
          height: 2,
          shape: { kind: 'l-panel', orientation: 'bottom-right', armWidth: 300, armHeight: 40, innerCornerRadius: 12 },
        },
        {
          width: 2,
          height: 4000,
          shape: { kind: 'l-panel', orientation: 'bottom-left', armWidth: 300, armHeight: 40, innerCornerRadius: 12 },
        },
        {
          width: Number.NaN,
          height: 800,
          shape: { kind: 'l-panel', orientation: 'top-right', armWidth: 200, armHeight: 46, innerCornerRadius: 12 },
        },
        {
          width: 2000,
          height: 3,
          shape: { kind: 'hollow-rect', inset: 40, innerCornerRadius: 10 },
        },
        {
          width: 0.5,
          height: 0.5,
          shape: { kind: 'hollow-rect', inset: { top: 20, right: 20, bottom: 20, left: 20 }, innerCornerRadius: 8 },
        },
      ];

      const degenerateViolations: string[] = [];
      const check = (cond: boolean, msg: string) => {
        if (!cond) degenerateViolations.push(msg);
      };

      for (const d of degenerateInputs) {
        const label = `${d.shape.kind}(${d.width}x${d.height})`;
        try {
          const r = cache.getRimMask({
            width: d.width,
            height: d.height,
            cornerRadius: 16,
            squircleExponent: 2.0,
            rimWidth: 2.4,
            rimInnerHaloWidth: 10.5,
            rimDirectionalAngle: 145,
            rimDirectionalBias: 1,
            shape: d.shape,
          });
          const rf = byUrl.get(r.url);
          check(!!rf && rf.width >= 2 && rf.width <= 300, `${label} rim.w=${rf?.width}`);
          check(!!rf && rf.height >= 2 && rf.height <= 300, `${label} rim.h=${rf?.height}`);

          const s = cache.getSpecularMask({
            width: d.width,
            height: d.height,
            cornerRadius: 16,
            squircleExponent: 2.0,
            rimWidth: 2.4,
            rimDirectionalAngle: 145,
            rimDirectionalBias: 1,
            shape: d.shape,
          });
          const sf = byUrl.get(s.url);
          check(!!sf && sf.width >= 2 && sf.width <= 256, `${label} spec.w=${sf?.width}`);
          check(!!sf && sf.height >= 2 && sf.height <= 256, `${label} spec.h=${sf?.height}`);

          const c = cache.getClipSdfMap({
            width: d.width,
            height: d.height,
            cornerRadius: 16,
            squircleExponent: 2.0,
            shape: d.shape,
          });
          const cf = byUrl.get(c.url);
          check(!!cf && cf.width >= 2 && cf.width <= 256, `${label} clip.w=${cf?.width}`);
          check(!!cf && cf.height >= 2 && cf.height <= 256, `${label} clip.h=${cf?.height}`);
          check(Number.isFinite(c.sdfRangePx) && c.sdfRangePx > 0, `${label} clip.sdfRangePx=${c.sdfRangePx}`);

          const g = cache.getGpuRefractionMaps({
            width: d.width,
            height: d.height,
            guardPad: 24,
            cornerRadius: 16,
            squircleExponent: 2.0,
            bevelWidth: 24,
            effectiveScale: 185,
            chromaticDispersion: 4.5,
            shape: d.shape,
          });
          check(Number.isFinite(g.paddedWidth) && Number.isFinite(g.paddedHeight), `${label} gpu.padded=${g.paddedWidth}x${g.paddedHeight}`);
          check(g.shells.length <= 4, `${label} gpu.shells.length=${g.shells.length}`);
          for (let sIdx = 0; sIdx < g.shells.length; sIdx++) {
            const shell = g.shells[sIdx];
            const pf = byUrl.get(shell.postMaskUrl);
            check(!!pf && pf.width >= 2 && pf.width <= 256, `${label} post${sIdx + 1}.w=${pf?.width}`);
            check(!!pf && pf.height >= 2 && pf.height <= 256, `${label} post${sIdx + 1}.h=${pf?.height}`);
            check(Number.isFinite(shell.shiftPx) && shell.shiftPx > 0, `${label} shell${sIdx + 1}.shiftPx=${shell.shiftPx}`);
            for (const tap of shell.taps) {
              const tf = byUrl.get(tap.url);
              check(!!tf && tf.width >= 2 && tf.width <= 96, `${label} gpuTap(s${sIdx + 1}:${tap.octant}).w=${tf?.width}`);
              check(!!tf && tf.height >= 2 && tf.height <= 96, `${label} gpuTap(s${sIdx + 1}:${tap.octant}).h=${tf?.height}`);
            }
          }

          const rl = cache.getRimLensingMaps({
            width: d.width,
            height: d.height,
            cornerRadius: 16,
            squircleExponent: 2.0,
            rimInwardShift: 125,
            rimLensingBlur: 32,
            shape: d.shape,
          });
          check(Number.isFinite(rl.paddedWidth) && Number.isFinite(rl.paddedHeight), `${label} rl.padded=${rl.paddedWidth}x${rl.paddedHeight}`);
          check(Number.isFinite(rl.effectiveShift) && Number.isFinite(rl.effectiveLensBlur), `${label} rl.eff=${rl.effectiveShift}/${rl.effectiveLensBlur}`);
          for (const tap of rl.taps) {
            const tf = byUrl.get(tap.url);
            check(!!tf && tf.width >= 2 && tf.width <= 84, `${label} rimLensTap(${tap.octant}).w=${tf?.width}`);
            check(!!tf && tf.height >= 2 && tf.height <= 84, `${label} rimLensTap(${tap.octant}).h=${tf?.height}`);
          }

          const disp = cache.getDisplacementMap({
            width: d.width,
            height: d.height,
            cornerRadius: 16,
            squircleExponent: 2.0,
            bevelWidth: 24,
            effectiveScale: 185,
            chromaticDispersion: 4.5,
            shape: d.shape,
          });
          const df = byUrl.get(disp.url);
          check(!!df && df.width >= 2 && df.width <= 512, `${label} disp.w=${df?.width}`);
          check(!!df && df.height >= 2 && df.height <= 512, `${label} disp.h=${df?.height}`);

          const nb = getPointLightNormalBuffer({
            width: d.width,
            height: d.height,
            cornerRadius: 16,
            squircleExponent: 2.0,
            bevelWidth: 24,
            shape: d.shape,
          });
          check(nb.width >= 2 && nb.width <= 512, `${label} nb.w=${nb.width}`);
          check(nb.height >= 2 && nb.height <= 512, `${label} nb.h=${nb.height}`);
          check(nb.data.length === nb.width * nb.height * 4, `${label} nb.len=${nb.data.length}`);
          check(Number.isFinite(nb.sdfRangePx) && nb.sdfRangePx > 0, `${label} nb.sdfRangePx=${nb.sdfRangePx}`);
        } catch (err) {
          degenerateViolations.push(`${label} threw: ${String(err)}`);
        }
      }
      expect(degenerateViolations).toEqual([]);
      expect(recorder.getImageDataCalls()).toBe(0);
    } finally {
      cache.dispose();
      recorder.restore();
    }
  });

  it('keeps exact <feImage> filter boxes with sizeQuantization: 4 while deduplicating cached SDF PNG URLs when quantizeFilterPool is false', () => {
    const recorder = installCanvas2DRecorder('exact-box');
    const engine = createSoftGlassEngine(document);
    try {
      const el1 = document.createElement('div');
      const el2 = document.createElement('div');
      const el3 = document.createElement('div');
      // All three quantize to 152x40 at step=4, yet have distinct exact dimensions
      expect(quantizeDimension(151.48, 4)).toBe(152);
      expect(quantizeDimension(152.3, 4)).toBe(152);
      expect(quantizeDimension(40, 4)).toBe(40);
      expect(quantizeDimension(40.4, 4)).toBe(40);
      mockRect(el1, { top: 40, left: 40, width: 151.48, height: 40 });
      mockRect(el2, { top: 100, left: 40, width: 152.3, height: 40 });
      mockRect(el3, { top: 160, left: 40, width: 152.3, height: 40.4 });
      document.body.append(el1, el2, el3);

      const h1 = engine.attachSurface(el1, {
        shape: { kind: 'rect' },
        params: { cornerRadius: 20, squircleExponent: 2.0 },
        sizeQuantization: 4,
        quantizeFilterPool: false,
        viewportCulling: false,
      });
      const encodesAfterFirst = recorder.getEncodeCount();
      expect(encodesAfterFirst).toBeGreaterThan(0);

      // Same height (40), different width within same 4px bucket (151.48 vs 152.3 -> 152x40)
      const h2 = engine.attachSurface(el2, {
        shape: { kind: 'rect' },
        params: { cornerRadius: 20, squircleExponent: 2.0 },
        sizeQuantization: 4,
        quantizeFilterPool: false,
        viewportCulling: false,
      });
      expect(recorder.getEncodeCount(), 'same-height 4px-bucket reuse').toBe(encodesAfterFirst);
      expect(h2.getDiagnostics().cacheHit).toBe(true);
      expect(h1.getDiagnostics().filterId).not.toBe(h2.getDiagnostics().filterId);

      // Sub-pixel short-axis height variation inside the SAME 4px bucket (40 vs 40.4 -> 152x40)
      const h3 = engine.attachSurface(el3, {
        shape: { kind: 'rect' },
        params: { cornerRadius: 20, squircleExponent: 2.0 },
        sizeQuantization: 4,
        quantizeFilterPool: false,
        viewportCulling: false,
      });
      expect(
        recorder.getEncodeCount(),
        'sub-pixel short-axis height in same 4px bucket reuse'
      ).toBe(encodesAfterFirst);
      expect(h3.getDiagnostics().cacheHit).toBe(true);
      expect(h3.getDiagnostics().filterId).not.toBe(h1.getDiagnostics().filterId);
      expect(h3.getDiagnostics().filterId).not.toBe(h2.getDiagnostics().filterId);

      const f1 = document.getElementById(h1.getDiagnostics().filterId)!;
      const f2 = document.getElementById(h2.getDiagnostics().filterId)!;
      const f3 = document.getElementById(h3.getDiagnostics().filterId)!;
      const inspectMaskBoxes = (filter: Element, maskResult: string, expectedW: number, expectedH: number) => {
        const single = filter.querySelector(`feImage[result="${maskResult}"]`);
        const imgs = single
          ? [single]
          : Array.from(filter.querySelectorAll(`feImage[result^="${maskResult}_t"]`));
        expect(imgs.length, `${filter.id} ${maskResult}`).toBeGreaterThanOrEqual(1);
        let minX = Number.POSITIVE_INFINITY;
        let minY = Number.POSITIVE_INFINITY;
        let maxX = Number.NEGATIVE_INFINITY;
        let maxY = Number.NEGATIVE_INFINITY;
        let unionArea = 0;
        const hrefs: string[] = [];
        for (const im of imgs) {
          const fx = Number(im.getAttribute('x'));
          const fy = Number(im.getAttribute('y'));
          const fw = Number(im.getAttribute('width'));
          const fh = Number(im.getAttribute('height'));
          minX = Math.min(minX, fx);
          minY = Math.min(minY, fy);
          maxX = Math.max(maxX, fx + fw);
          maxY = Math.max(maxY, fy + fh);
          unionArea += fw * fh;
          const href = im.getAttribute('href') ?? im.getAttribute('xlink:href') ?? '';
          expect(href).toBeTruthy();
          hrefs.push(href);
        }
        expect(minX).toBeCloseTo(0, 2);
        expect(minY).toBeCloseTo(0, 2);
        expect(maxX).toBeCloseTo(expectedW, 2);
        expect(maxY).toBeCloseTo(expectedH, 2);
        expect(unionArea).toBeCloseTo(expectedW * expectedH, 1);
        return hrefs;
      };
      for (const maskResult of ['b_rim_mask', 'b_spec_mask', 'gpm_1']) {
        const hrefs1 = inspectMaskBoxes(f1, maskResult, 151.48, 40);
        const hrefs2 = inspectMaskBoxes(f2, maskResult, 152.3, 40);
        const hrefs3 = inspectMaskBoxes(f3, maskResult, 152.3, 40.4);
        expect(hrefs2).toEqual(hrefs1);
        expect(hrefs3).toEqual(hrefs1);
      }

      // Tap <feImage> nodes (parametric b_rl_m_*/g_s* or legacy bm_rl_*/gm_s*) stay finite and positive
      for (const f of [f1, f2, f3]) {
        const taps = Array.from(
          f.querySelectorAll(
            'feImage[result^="bm_rl_"], feImage[result^="gm_s"], feImage[result^="b_rl_m_"], feImage[result^="g_s"]'
          )
        );
        expect(taps.length).toBeGreaterThan(0);
        for (const tap of taps) {
          expect(Number.isFinite(Number(tap.getAttribute('x')))).toBe(true);
          expect(Number.isFinite(Number(tap.getAttribute('y')))).toBe(true);
          expect(Number(tap.getAttribute('width'))).toBeGreaterThan(0);
          expect(Number(tap.getAttribute('height'))).toBeGreaterThan(0);
        }
      }
      expect(recorder.getImageDataCalls()).toBe(0);
    } finally {
      engine.dispose();
      recorder.restore();
    }
  });
});

interface BlobUrlTracker {
  readonly created: string[];
  readonly revoked: string[];
  readonly active: Set<string>;
  readonly doubleRevokes: string[];
  readonly unknownRevokes: string[];
  restore(): void;
}

function installBlobUrlTracker(): BlobUrlTracker {
  const origCreate = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;
  let seq = 0;
  const created: string[] = [];
  const revoked: string[] = [];
  const active = new Set<string>();
  const doubleRevokes: string[] = [];
  const unknownRevokes: string[] = [];

  URL.createObjectURL = vi.fn((_blob: Blob | MediaSource) => {
    seq += 1;
    const url = `blob:apogee-adversarial/${seq}`;
    created.push(url);
    active.add(url);
    return url;
  });

  URL.revokeObjectURL = vi.fn((url: string) => {
    revoked.push(url);
    if (active.has(url)) {
      active.delete(url);
    } else if (created.includes(url)) {
      doubleRevokes.push(url);
    } else {
      unknownRevokes.push(url);
    }
  });

  return {
    created,
    revoked,
    active,
    doubleRevokes,
    unknownRevokes,
    restore: () => {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    },
  };
}

function parseFiniteNumberList(raw: string | null, context: string): number[] {
  expect(raw, `${context}: attribute missing`).not.toBeNull();
  const tokens = raw!
    .trim()
    .split(/[\s,]+/)
    .filter((token) => token.length > 0);
  expect(tokens.length, `${context}: empty number list`).toBeGreaterThan(0);
  const nums = tokens.map((token) => Number(token));
  for (let i = 0; i < nums.length; i += 1) {
    expect(Number.isFinite(nums[i]), `${context}[${i}] not finite: ${tokens[i]}`).toBe(true);
  }
  return nums;
}

function findDirectChildByLocalName(parent: Element, expectedLocalName: string): Element | null {
  const lower = expectedLocalName.toLowerCase();
  for (const child of Array.from(parent.children)) {
    if (child.localName.toLowerCase() === lower) {
      return child;
    }
  }
  return null;
}

function assertValidSvgFilterGraph(filterEl: Element, label: string): void {
  expect(filterEl.namespaceURI, `${label}: filter namespace`).toBe('http://www.w3.org/2000/svg');
  const defined = new Set<string>([
    'SourceGraphic',
    'SourceAlpha',
    'BackgroundImage',
    'BackgroundAlpha',
    'FillPaint',
    'StrokePaint',
  ]);
  const numericAttrs = [
    'x',
    'y',
    'width',
    'height',
    'dx',
    'dy',
    'k1',
    'k2',
    'k3',
    'k4',
    'scale',
    'slope',
    'intercept',
    'amplitude',
    'exponent',
    'offset',
  ];

  const primitives = Array.from(filterEl.children);
  expect(primitives.length, `${label}: empty filter graph`).toBeGreaterThan(0);

  for (let i = 0; i < primitives.length; i += 1) {
    const prim = primitives[i];
    const primTag = `${label}#${i}:${prim.localName}(result=${prim.getAttribute('result') ?? ''})`;
    expect(prim.namespaceURI, `${primTag}: namespace`).toBe('http://www.w3.org/2000/svg');

    const inAttr = prim.getAttribute('in');
    if (inAttr !== null) {
      expect(defined.has(inAttr), `${primTag}: dangling in="${inAttr}"`).toBe(true);
    }
    const in2Attr = prim.getAttribute('in2');
    if (in2Attr !== null) {
      expect(defined.has(in2Attr), `${primTag}: dangling in2="${in2Attr}"`).toBe(true);
    }

    for (const attr of numericAttrs) {
      const raw = prim.getAttribute(attr);
      if (raw !== null) {
        const val = Number(raw);
        expect(Number.isFinite(val), `${primTag}: non-finite ${attr}="${raw}"`).toBe(true);
      }
    }

    const stdDev = prim.getAttribute('stdDeviation');
    if (stdDev !== null) {
      const vals = parseFiniteNumberList(stdDev, `${primTag}.stdDeviation`);
      expect(vals.length).toBeGreaterThanOrEqual(1);
      expect(vals.length).toBeLessThanOrEqual(2);
      for (const v of vals) {
        expect(v, `${primTag}.stdDeviation negative`).toBeGreaterThanOrEqual(0);
      }
    }

    if (prim.localName.toLowerCase() === 'fecolormatrix' && prim.getAttribute('type') === 'matrix') {
      const vals = parseFiniteNumberList(prim.getAttribute('values'), `${primTag}.values`);
      expect(vals.length, `${primTag}: matrix length`).toBe(20);
    }

    if (prim.localName.toLowerCase() === 'fecomponenttransfer') {
      for (const fn of Array.from(prim.children)) {
        const tv = fn.getAttribute('tableValues');
        if (tv !== null) {
          const vals = parseFiniteNumberList(tv, `${primTag}.${fn.localName}.tableValues`);
          for (let j = 0; j < vals.length; j += 1) {
            expect(vals[j], `${primTag}.${fn.localName}[${j}] < 0`).toBeGreaterThanOrEqual(0);
            expect(vals[j], `${primTag}.${fn.localName}[${j}] > 1`).toBeLessThanOrEqual(1);
          }
        }
      }
    }

    const res = prim.getAttribute('result');
    if (res) {
      defined.add(res);
    }
  }
}

function collectShellUrls(
  shells: ReadonlyArray<{
    postMaskUrl: string;
    postMaskTiles?: ReadonlyArray<{ url: string }>;
    taps: ReadonlyArray<{ url: string }>;
  }>
): string[] {
  const urls: string[] = [];
  for (const shell of shells) {
    if (shell.postMaskTiles && shell.postMaskTiles.length > 0) {
      for (const tile of shell.postMaskTiles) {
        urls.push(tile.url);
      }
    } else {
      urls.push(shell.postMaskUrl);
    }
    for (const tap of shell.taps) {
      urls.push(tap.url);
    }
  }
  return urls;
}

describe('Adversarial: Demo d91d455 Calibrated Optics, Frost-Lift LUT, Soft-Floored Transmittance, Dual-Path Bloom & Multi-Shell GPU Refraction', () => {
  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    setViewportSize(1440, 900);
  });

  afterEach(() => {
    while (getSharedSoftGlassRefCount(document) > 0) {
      releaseSharedSoftGlassEngine(document);
    }
    clearSoftGlassModuleCaches();
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('locks the 13 calibrated Demo d91d455 optics inside all 37 frozen SOFT_GLASS_BASE_OPTICS params and propagates them verbatim to SOFT_GLASS_PRESETS', () => {
    expect(Object.keys(SOFT_GLASS_BASE_OPTICS)).toHaveLength(37);
    expect(Object.isFrozen(SOFT_GLASS_BASE_OPTICS)).toBe(true);

    // Exact Demo d91d455 calibrated optical defaults
    expect(SOFT_GLASS_BASE_OPTICS.saturation).toBe(1.44);
    expect(SOFT_GLASS_BASE_OPTICS.brightness).toBe(1.05);
    expect(SOFT_GLASS_BASE_OPTICS.contrast).toBe(1.0);
    expect(SOFT_GLASS_BASE_OPTICS.frostLift).toBe(0.102);
    expect(SOFT_GLASS_BASE_OPTICS.frostGamma).toBe(2.0);
    expect(SOFT_GLASS_BASE_OPTICS.bloomStrength).toBe(0.1);
    expect(SOFT_GLASS_BASE_OPTICS.bloomThreshold).toBe(0.56);
    expect(SOFT_GLASS_BASE_OPTICS.bloomRadius).toBe(0);
    expect(SOFT_GLASS_BASE_OPTICS.rimWidth).toBe(2.02);
    expect(SOFT_GLASS_BASE_OPTICS.rimInnerHaloWidth).toBe(3.0);
    expect(SOFT_GLASS_BASE_OPTICS.rimBrightness).toBe(1.3);
    expect(SOFT_GLASS_BASE_OPTICS.rimLift).toBe(0.05);
    expect(SOFT_GLASS_BASE_OPTICS.rimSpecularBoost).toBe(0.34);

    // Every preset inherits all 37 locked optical parameters verbatim and stays frozen
    const presetNames = Object.keys(SOFT_GLASS_PRESETS) as Array<keyof typeof SOFT_GLASS_PRESETS>;
    expect(presetNames).toContain('soft-glass-default');
    for (const presetName of presetNames) {
      const preset = SOFT_GLASS_PRESETS[presetName];
      expect(Object.isFrozen(preset), `preset ${presetName} frozen`).toBe(true);
      for (const [key, expectedVal] of Object.entries(SOFT_GLASS_BASE_OPTICS)) {
        expect(
          preset[key as keyof typeof SOFT_GLASS_BASE_OPTICS],
          `${presetName}.${key}`
        ).toBe(expectedVal);
      }
    }

    // Default engine starts on soft-glass-default with exact calibrated params
    const engine = createSoftGlassEngine(document);
    try {
      expect(engine.getPreset()).toBe('soft-glass-default');
      expect(engine.getParams()).toEqual(SOFT_GLASS_PRESETS['soft-glass-default']);
    } finally {
      engine.dispose();
    }
  });

  it('emits monotonic pre-saturation nonlinear shadow frost-lift LUT (a_frost_pre) before tonal matrix, responds to frostGamma with invariant endpoints, and omits cleanly when frostLift <= 0.002', () => {
    const recorder = installCanvas2DRecorder('frost-pre');
    const engine = createSoftGlassEngine(document);
    try {
      const attachWith = (params: Record<string, unknown>, label: string) => {
        const el = document.createElement('div');
        mockRect(el, { top: 40, left: 40, width: 320, height: 200 });
        document.body.appendChild(el);
        const handle = engine.attachSurface(el, {
          preset: 'soft-glass-default',
          params,
          viewportCulling: false,
          label,
        });
        const filter = document.getElementById(handle.getDiagnostics().filterId);
        expect(filter, `${label}: filter missing`).not.toBeNull();
        assertValidSvgFilterGraph(filter!, label);
        return { el, handle, filter: filter! };
      };

      // 1. Default frostLift=0.102 with ambient ON -> a_frost_pre emitted BEFORE a_packed
      const defCase = attachWith({}, 'frost-default');
      const children = Array.from(defCase.filter.children);
      const frostNode = defCase.filter.querySelector('[result="a_frost_pre"]');
      const packedNode = defCase.filter.querySelector('[result="a_packed"]');
      expect(frostNode).not.toBeNull();
      expect(packedNode).not.toBeNull();
      expect(frostNode!.localName.toLowerCase()).toBe('fecomponenttransfer');
      expect(packedNode!.localName.toLowerCase()).toBe('fecolormatrix');
      expect(children.indexOf(frostNode!)).toBeLessThan(children.indexOf(packedNode!));
      expect(packedNode!.getAttribute('in')).toBe('a_frost_pre');

      const inspectFrostLut = (node: Element, tag: string): number[] => {
        const fnR = findDirectChildByLocalName(node, 'feFuncR');
        const fnG = findDirectChildByLocalName(node, 'feFuncG');
        const fnB = findDirectChildByLocalName(node, 'feFuncB');
        const fnA = findDirectChildByLocalName(node, 'feFuncA');
        expect(fnR, `${tag} feFuncR`).not.toBeNull();
        expect(fnG, `${tag} feFuncG`).not.toBeNull();
        expect(fnB, `${tag} feFuncB`).not.toBeNull();
        expect(fnA, `${tag} feFuncA`).not.toBeNull();

        expect(fnR!.getAttribute('type')).toBe('table');
        expect(fnG!.getAttribute('type')).toBe('table');
        expect(fnB!.getAttribute('type')).toBe('table');
        expect(fnA!.getAttribute('type')).toBe('identity');

        const rVals = parseFiniteNumberList(fnR!.getAttribute('tableValues'), `${tag}.R`);
        const gVals = parseFiniteNumberList(fnG!.getAttribute('tableValues'), `${tag}.G`);
        const bVals = parseFiniteNumberList(fnB!.getAttribute('tableValues'), `${tag}.B`);
        expect(rVals.length).toBeGreaterThanOrEqual(3);
        expect(gVals).toEqual(rVals);
        expect(bVals).toEqual(rVals);

        for (let i = 0; i < rVals.length; i += 1) {
          expect(rVals[i], `${tag}[${i}] >= 0`).toBeGreaterThanOrEqual(0);
          expect(rVals[i], `${tag}[${i}] <= 1`).toBeLessThanOrEqual(1);
          if (i > 0) {
            expect(rVals[i], `${tag} monotonic at ${i}`).toBeGreaterThanOrEqual(rVals[i - 1] - 1e-9);
          }
        }
        // Strictly lifts darks while clamping top endpoint at ~1
        expect(rVals[0], `${tag} lifts darks`).toBeGreaterThan(0);
        expect(rVals[rVals.length - 1], `${tag} preserves white`).toBeCloseTo(1, 3);
        return rVals;
      };

      const defLut = inspectFrostLut(frostNode!, 'frost-default');
      // Nonlinear shadow lift: midtone lift is strictly smaller than black-point lift
      const midIdx = Math.floor(defLut.length / 2);
      const midX = midIdx / (defLut.length - 1);
      expect(defLut[0] - 0).toBeGreaterThan(defLut[midIdx] - midX);

      // 2. Ambient OFF (ambientScatterMix: 0) with default frostLift -> a_frost_pre BEFORE a_direct_tonal
      const directCase = attachWith({ ambientScatterMix: 0 }, 'frost-direct-tonal');
      const directChildren = Array.from(directCase.filter.children);
      const directFrost = directCase.filter.querySelector('[result="a_frost_pre"]');
      const directTonal = directCase.filter.querySelector('[result="a_direct_tonal"]');
      expect(directFrost).not.toBeNull();
      expect(directTonal).not.toBeNull();
      expect(directChildren.indexOf(directFrost!)).toBeLessThan(directChildren.indexOf(directTonal!));
      expect(directTonal!.getAttribute('in')).toBe('a_frost_pre');
      inspectFrostLut(directFrost!, 'frost-direct-tonal');

      // 3. frostGamma curvature (1.2 vs 3.5): endpoints invariant, midtone visibly altered
      const gLow = attachWith({ frostLift: 0.2, frostGamma: 1.2 }, 'frost-gamma-1.2');
      const gHigh = attachWith({ frostLift: 0.2, frostGamma: 3.5 }, 'frost-gamma-3.5');
      const lutLow = inspectFrostLut(
        gLow.filter.querySelector('[result="a_frost_pre"]')!,
        'frost-gamma-1.2'
      );
      const lutHigh = inspectFrostLut(
        gHigh.filter.querySelector('[result="a_frost_pre"]')!,
        'frost-gamma-3.5'
      );
      expect(lutLow.length).toBe(lutHigh.length);
      expect(lutLow[0]).toBeCloseTo(lutHigh[0], 4);
      expect(lutLow[lutLow.length - 1]).toBeCloseTo(lutHigh[lutHigh.length - 1], 4);
      const gammaMid = Math.floor(lutLow.length / 2);
      expect(Math.abs(lutLow[gammaMid] - lutHigh[gammaMid])).toBeGreaterThan(0.01);

      // 4. linearLight: true with default calibrated frostLift/gamma stays valid, monotonic & finite
      const linearFrost = attachWith(
        { linearLight: true },
        'frost-linear-default'
      );
      inspectFrostLut(
        linearFrost.filter.querySelector('[result="a_frost_pre"]')!,
        'frost-linear-default'
      );

      // 5. Omission when frostLift === 0 or <= 0.002 (preFrostLift <= 0.001), both ambient ON and OFF
      for (const lowFrost of [0, 0.001, 0.002]) {
        for (const ambMix of [0.8, 0]) {
          const omitted = attachWith(
            { frostLift: lowFrost, ambientScatterMix: ambMix },
            `frost-omit-${lowFrost}-amb-${ambMix}`
          );
          expect(
            omitted.filter.querySelector('[result="a_frost_pre"]'),
            `frostLift=${lowFrost} amb=${ambMix} must omit a_frost_pre`
          ).toBeNull();
        }
      }

      // Just above omission threshold emits a_frost_pre cleanly
      const activeSmall = attachWith({ frostLift: 0.01 }, 'frost-active-small');
      expect(activeSmall.filter.querySelector('[result="a_frost_pre"]')).not.toBeNull();
      inspectFrostLut(
        activeSmall.filter.querySelector('[result="a_frost_pre"]')!,
        'frost-active-small'
      );

      expect(recorder.getImageDataCalls()).toBe(0);
    } finally {
      engine.dispose();
      recorder.restore();
    }
  });

  it('keeps a_frost_pre LUT monotonically non-decreasing across all valid NUMERIC_BOUNDS (including high frostLift * frostGamma in sRGB and linearLight)', () => {
    const recorder = installCanvas2DRecorder('frost-monotonic-bounds');
    const engine = createSoftGlassEngine(document);
    try {
      const stressCases = [
        { name: 'srgb-max-bounds', params: { frostLift: 0.6, frostGamma: 6.0, linearLight: false } },
        { name: 'linear-max-bounds', params: { frostLift: 0.6, frostGamma: 6.0, linearLight: true } },
        { name: 'srgb-mid-high', params: { frostLift: 0.45, frostGamma: 5.5, linearLight: false } },
      ];
      const violations: string[] = [];

      for (const tc of stressCases) {
        const el = document.createElement('div');
        mockRect(el, { top: 40, left: 40, width: 320, height: 200 });
        document.body.appendChild(el);
        const handle = engine.attachSurface(el, {
          preset: 'soft-glass-default',
          params: tc.params,
          viewportCulling: false,
          label: tc.name,
        });
        const filter = document.getElementById(handle.getDiagnostics().filterId)!;
        assertValidSvgFilterGraph(filter, tc.name);

        const frostNode = filter.querySelector('[result="a_frost_pre"]');
        expect(frostNode, `${tc.name} a_frost_pre`).not.toBeNull();
        const fnR = findDirectChildByLocalName(frostNode!, 'feFuncR')!;
        const rVals = parseFiniteNumberList(fnR.getAttribute('tableValues'), `${tc.name}.R`);
        for (let i = 1; i < rVals.length; i += 1) {
          if (rVals[i] < rVals[i - 1] - 1e-9) {
            violations.push(
              `${tc.name} sample[${i - 1}->${i}]: ${rVals[i - 1]} -> ${rVals[i]}`
            );
          }
        }
      }

      expect(violations, 'a_frost_pre LUT must be monotonically non-decreasing across all valid frostLift/frostGamma bounds').toEqual([]);
      expect(recorder.getImageDataCalls()).toBe(0);
    } finally {
      engine.dispose();
      recorder.restore();
    }
  });

  it('enforces zero RGB offsets & opaque alpha on a_packed, validates a_transmittance_opaque safeguard iff k1+k2+k3+k4 < 0.999, and bypasses to a_direct_tonal when ambient scatter is disabled', () => {
    const recorder = installCanvas2DRecorder('transmittance');
    const engine = createSoftGlassEngine(document);
    try {
      const attachWith = (params: Record<string, unknown>, label: string) => {
        const el = document.createElement('div');
        mockRect(el, { top: 40, left: 40, width: 320, height: 200 });
        document.body.appendChild(el);
        const handle = engine.attachSurface(el, {
          preset: 'soft-glass-default',
          params,
          viewportCulling: false,
          label,
        });
        const filter = document.getElementById(handle.getDiagnostics().filterId);
        expect(filter, `${label}: filter missing`).not.toBeNull();
        assertValidSvgFilterGraph(filter!, label);
        return { handle, filter: filter! };
      };

      const inspectAmbientTransmittance = (filter: Element, label: string) => {
        const packed = filter.querySelector('[result="a_packed"]');
        const trans = filter.querySelector('[result="a_transmittance"]');
        const direct = filter.querySelector('[result="a_direct_tonal"]');
        const opaque = filter.querySelector('[result="a_transmittance_opaque"]');

        expect(packed, `${label}: a_packed`).not.toBeNull();
        expect(trans, `${label}: a_transmittance`).not.toBeNull();
        expect(direct, `${label}: a_direct_tonal must be absent`).toBeNull();

        expect(packed!.localName.toLowerCase()).toBe('fecolormatrix');
        expect(packed!.getAttribute('type')).toBe('matrix');
        const m = parseFiniteNumberList(packed!.getAttribute('values'), `${label}.a_packed`);
        expect(m).toHaveLength(20);
        // Zero RGB offsets: columns 5, 10, 15 (0-based indices 4, 9, 14)
        expect(m[4], `${label} R offset`).toBe(0);
        expect(m[9], `${label} G offset`).toBe(0);
        expect(m[14], `${label} B offset`).toBe(0);
        // Preserves opaque alpha: last row 0 0 0 1 0
        expect(m.slice(15, 20), `${label} alpha row`).toEqual([0, 0, 0, 1, 0]);

        expect(trans!.localName.toLowerCase()).toBe('fecomposite');
        expect(trans!.getAttribute('operator')).toBe('arithmetic');
        const inputs = [trans!.getAttribute('in'), trans!.getAttribute('in2')];
        expect(inputs, `${label} feeds from a_packed`).toContain('a_packed');

        const k1 = Number(trans!.getAttribute('k1'));
        const k2 = Number(trans!.getAttribute('k2'));
        const k3 = Number(trans!.getAttribute('k3'));
        const k4 = Number(trans!.getAttribute('k4'));
        for (const [name, val] of [
          ['k1', k1],
          ['k2', k2],
          ['k3', k3],
          ['k4', k4],
        ] as const) {
          expect(Number.isFinite(val), `${label}.${name} finite`).toBe(true);
        }

        const alphaSum = k1 + k2 + k3 + k4;
        const needsOpaque = alphaSum < 0.999;
        expect(
          Boolean(opaque),
          `${label}: alphaSum=${alphaSum.toFixed(6)} requires a_transmittance_opaque=${needsOpaque}`
        ).toBe(needsOpaque);

        if (opaque) {
          expect(opaque.getAttribute('in')).toBe('a_transmittance');
          const opName = opaque.localName.toLowerCase();
          if (opName === 'fecomponenttransfer') {
            const fnA = findDirectChildByLocalName(opaque, 'feFuncA');
            expect(fnA, `${label}: a_transmittance_opaque feFuncA`).not.toBeNull();
            const aType = fnA!.getAttribute('type');
            if (aType === 'linear') {
              expect(Number(fnA!.getAttribute('slope'))).toBe(0);
              expect(Number(fnA!.getAttribute('intercept'))).toBe(1);
            } else {
              const vals = parseFiniteNumberList(fnA!.getAttribute('tableValues'), `${label}.opaqueA`);
              for (const v of vals) expect(v).toBe(1);
            }
          } else if (opName === 'fecolormatrix') {
            const om = parseFiniteNumberList(opaque.getAttribute('values'), `${label}.opaqueM`);
            expect(om).toEqual([
              1, 0, 0, 0, 0,
              0, 1, 0, 0, 0,
              0, 0, 1, 0, 0,
              0, 0, 0, 0, 1,
            ]);
          } else {
            throw new Error(`${label}: unexpected a_transmittance_opaque node <${opaque.localName}>`);
          }
          // Verify downstream primitives consume a_transmittance_opaque rather than bypassing it
          const consumers = Array.from(filter.children).filter(
            (n) =>
              n.getAttribute('in') === 'a_transmittance_opaque' ||
              n.getAttribute('in2') === 'a_transmittance_opaque'
          );
          expect(consumers.length, `${label}: a_transmittance_opaque consumed`).toBeGreaterThan(0);
        }

        return { alphaSum, opaque };
      };

      // 1. Default calibrated optics -> alphaSum >= 0.999, NO a_transmittance_opaque emitted
      const def = attachWith({}, 'trans-default');
      const defRes = inspectAmbientTransmittance(def.filter, 'trans-default');
      expect(defRes.alphaSum).toBeGreaterThanOrEqual(0.999);
      expect(defRes.opaque).toBeNull();

      // 2. Extreme low brightness/contrast/frostLift -> alphaSum < 0.999, MUST emit a_transmittance_opaque
      const lowCases = [
        { name: 'low-min-bounds', params: { brightness: 0.2, contrast: 0.2, frostLift: 0, ambientScatterMix: 0.8 } },
        { name: 'low-mid-gain', params: { brightness: 0.35, contrast: 0.5, frostLift: 0, ambientScatterMix: 0.8 } },
        { name: 'low-high-mix', params: { brightness: 0.25, contrast: 0.8, frostLift: 0, ambientScatterMix: 0.92 } },
        { name: 'low-linear-rgb', params: { brightness: 0.2, contrast: 0.2, frostLift: 0, linearLight: true } },
      ];
      for (const tc of lowCases) {
        const res = attachWith(tc.params, tc.name);
        const inspected = inspectAmbientTransmittance(res.filter, tc.name);
        expect(inspected.alphaSum, `${tc.name} alphaSum < 0.999`).toBeLessThan(0.999);
        expect(inspected.opaque, `${tc.name} safeguard present`).not.toBeNull();
      }

      // 3. Extreme high gain & just-above-threshold ambient scatter
      const highRes = attachWith(
        { brightness: 2.5, contrast: 2.5, saturation: 3.0, frostLift: 0.6, ambientScatterMix: 0.92 },
        'trans-high-max'
      );
      const highInspected = inspectAmbientTransmittance(highRes.filter, 'trans-high-max');
      expect(highInspected.alphaSum).toBeGreaterThanOrEqual(0.999);
      expect(highInspected.opaque).toBeNull();

      const minActiveAmb = attachWith(
        { ambientScatterMix: 0.01, ambientScatterRadius: 1.0 },
        'trans-min-active-amb'
      );
      inspectAmbientTransmittance(minActiveAmb.filter, 'trans-min-active-amb');

      // 4. Ambient scatter OFF (mix <= 0.005 or radius <= 0.5) -> skips a_packed/a_transmittance, emits a_direct_tonal
      const offCases = [
        { name: 'amb-mix-0', params: { ambientScatterMix: 0 } },
        { name: 'amb-mix-boundary', params: { ambientScatterMix: 0.005 } },
        { name: 'amb-radius-0', params: { ambientScatterMix: 0.8, ambientScatterRadius: 0 } },
        { name: 'amb-radius-boundary', params: { ambientScatterMix: 0.8, ambientScatterRadius: 0.5 } },
      ];
      for (const tc of offCases) {
        const res = attachWith(tc.params, tc.name);
        expect(res.filter.querySelector('[result="a_packed"]'), `${tc.name} no a_packed`).toBeNull();
        expect(
          res.filter.querySelector('[result="a_transmittance"]'),
          `${tc.name} no a_transmittance`
        ).toBeNull();
        expect(
          res.filter.querySelector('[result="a_transmittance_opaque"]'),
          `${tc.name} no a_transmittance_opaque`
        ).toBeNull();
        const directTonal = res.filter.querySelector('[result="a_direct_tonal"]');
        expect(directTonal, `${tc.name} emits a_direct_tonal`).not.toBeNull();
        expect(directTonal!.localName.toLowerCase()).toBe('fecolormatrix');
        const dm = parseFiniteNumberList(directTonal!.getAttribute('values'), `${tc.name}.direct`);
        expect(dm).toHaveLength(20);
        expect(dm.slice(15, 20), `${tc.name} direct opaque alpha row`).toEqual([0, 0, 0, 1, 0]);
      }

      expect(recorder.getImageDataCalls()).toBe(0);
    } finally {
      engine.dispose();
      recorder.restore();
    }
  });

  it('implements dual-path highlight bloom (zero-blur LUT at radius <= 0.5 vs spatial blur at radius > 0.5), honors strength <= 0.01 disable threshold, and distinguishes linearLight curves', () => {
    const recorder = installCanvas2DRecorder('dual-bloom');
    const engine = createSoftGlassEngine(document);
    try {
      const attachWith = (params: Record<string, unknown>, label: string) => {
        const el = document.createElement('div');
        mockRect(el, { top: 40, left: 40, width: 320, height: 200 });
        document.body.appendChild(el);
        const handle = engine.attachSurface(el, {
          preset: 'soft-glass-default',
          params,
          viewportCulling: false,
          label,
        });
        const diag = handle.getDiagnostics();
        const filter = document.getElementById(diag.filterId);
        expect(filter, `${label}: filter missing`).not.toBeNull();
        assertValidSvgFilterGraph(filter!, label);
        return { handle, diag, filter: filter! };
      };

      const inspectSingleNodeBloomLut = (
        filter: Element,
        threshold: number,
        expectLiftAbove: boolean,
        tag: string,
        checkSrgbIdentityBelow = true
      ): number[] => {
        expect(filter.querySelector('[result="a_bloom_hi"]'), `${tag} zero a_bloom_hi`).toBeNull();
        expect(filter.querySelector('[result="a_bloom_blur"]'), `${tag} zero a_bloom_blur`).toBeNull();

        const bloomNode = filter.querySelector('[result="a_bloom"]');
        expect(bloomNode, `${tag} a_bloom exists`).not.toBeNull();
        expect(bloomNode!.localName.toLowerCase()).toBe('fecomponenttransfer');

        const fnR = findDirectChildByLocalName(bloomNode!, 'feFuncR');
        const fnG = findDirectChildByLocalName(bloomNode!, 'feFuncG');
        const fnB = findDirectChildByLocalName(bloomNode!, 'feFuncB');
        const fnA = findDirectChildByLocalName(bloomNode!, 'feFuncA');
        expect(fnR).not.toBeNull();
        expect(fnG).not.toBeNull();
        expect(fnB).not.toBeNull();
        expect(fnA).not.toBeNull();
        expect(fnR!.getAttribute('type')).toBe('table');
        expect(fnG!.getAttribute('type')).toBe('table');
        expect(fnB!.getAttribute('type')).toBe('table');
        expect(fnA!.getAttribute('type')).toBe('identity');

        const rVals = parseFiniteNumberList(fnR!.getAttribute('tableValues'), `${tag}.R`);
        const gVals = parseFiniteNumberList(fnG!.getAttribute('tableValues'), `${tag}.G`);
        const bVals = parseFiniteNumberList(fnB!.getAttribute('tableValues'), `${tag}.B`);
        expect(rVals.length).toBeGreaterThanOrEqual(5);
        expect(gVals).toEqual(rVals);
        expect(bVals).toEqual(rVals);

        let sawLiftedAbove = false;
        let sawIdentityBelow = false;
        const lastIdx = rVals.length - 1;
        // Soft-knee bloom uses a smooth quadratic knee starting slightly below threshold
        // (<= 0.15 below threshold); strictly below knee it MUST be exact identity (within .toFixed(4) rounding).
        const softKneeHalfWidth = 0.16;
        for (let i = 0; i < rVals.length; i += 1) {
          const x = i / lastIdx;
          expect(rVals[i], `${tag}[${i}] >= 0`).toBeGreaterThanOrEqual(0);
          expect(rVals[i], `${tag}[${i}] <= 1`).toBeLessThanOrEqual(1);
          if (i > 0) {
            expect(rVals[i], `${tag} monotonic at ${i}`).toBeGreaterThanOrEqual(rVals[i - 1] - 1e-9);
          }
          if (checkSrgbIdentityBelow && x <= threshold - softKneeHalfWidth) {
            expect(
              Math.abs(rVals[i] - x),
              `${tag} identity below knee at x=${x.toFixed(4)} (got ${rVals[i]})`
            ).toBeLessThanOrEqual(0.0001);
            if (x > 0) sawIdentityBelow = true;
          } else if (x < threshold) {
            // Inside the soft-knee transition zone: never darkens below identity
            expect(rVals[i], `${tag} non-darkening at x=${x.toFixed(3)}`).toBeGreaterThanOrEqual(
              x - 1e-4
            );
          } else if (x > threshold + 0.05 && x < 0.98) {
            if (rVals[i] > x + 1e-4) {
              sawLiftedAbove = true;
            }
          }
        }
        expect(rVals[0], `${tag} black preserved`).toBeCloseTo(0, 3);
        expect(rVals[lastIdx], `${tag} white preserved`).toBeCloseTo(1, 3);
        if (checkSrgbIdentityBelow && threshold >= 0.3) {
          expect(sawIdentityBelow, `${tag} must preserve exact identity below threshold knee`).toBe(true);
        }
        if (expectLiftAbove) {
          expect(sawLiftedAbove, `${tag} must lift highlights above threshold ${threshold}`).toBe(true);
        }
        return rVals;
      };

      const inspectSpatialBloom = (filter: Element, tag: string) => {
        const hi = filter.querySelector('[result="a_bloom_hi"]');
        const blur = filter.querySelector('[result="a_bloom_blur"]');
        const comp = filter.querySelector('[result="a_bloom"]');

        expect(hi, `${tag} a_bloom_hi`).not.toBeNull();
        expect(hi!.localName.toLowerCase()).toBe('fecomponenttransfer');
        expect(blur, `${tag} a_bloom_blur`).not.toBeNull();
        expect(blur!.localName.toLowerCase()).toBe('fegaussianblur');
        expect(blur!.getAttribute('in')).toBe('a_bloom_hi');
        const stdVals = parseFiniteNumberList(blur!.getAttribute('stdDeviation'), `${tag}.stdDev`);
        expect(stdVals[0]).toBeGreaterThan(0);

        expect(comp, `${tag} a_bloom composite`).not.toBeNull();
        expect(comp!.localName.toLowerCase()).toBe('fecomposite');
        expect(comp!.getAttribute('operator')).toBe('arithmetic');
        expect([comp!.getAttribute('in'), comp!.getAttribute('in2')]).toContain('a_bloom_blur');
      };

      // 1. Default SOFT_GLASS_BASE_OPTICS (bloomStrength: 0.1, bloomThreshold: 0.56, bloomRadius: 0)
      const def = attachWith({}, 'bloom-default');
      expect(def.diag.bloomActive).toBe(true);
      inspectSingleNodeBloomLut(def.filter, 0.56, true, 'bloom-default');

      // 2. Spatial blur bloom (bloomStrength: 0.25, bloomThreshold: 0.5, bloomRadius: 24)
      const spatial = attachWith(
        { bloomStrength: 0.25, bloomThreshold: 0.5, bloomRadius: 24 },
        'bloom-spatial'
      );
      expect(spatial.diag.bloomActive).toBe(true);
      inspectSpatialBloom(spatial.filter, 'bloom-spatial');

      // 3. Radius boundary: 0.5 (single-node LUT) vs 0.51 (spatial blur) on isolated thresholds
      const rHalf = attachWith(
        { bloomStrength: 0.2, bloomThreshold: 0.5, bloomRadius: 0.5 },
        'bloom-radius-0.5'
      );
      expect(rHalf.diag.bloomActive).toBe(true);
      inspectSingleNodeBloomLut(rHalf.filter, 0.5, true, 'bloom-radius-0.5');

      const rAboveHalfIsolated = attachWith(
        { bloomStrength: 0.2, bloomThreshold: 0.48, bloomRadius: 0.51 },
        'bloom-radius-0.51-isolated'
      );
      expect(rAboveHalfIsolated.diag.bloomActive).toBe(true);
      inspectSpatialBloom(rAboveHalfIsolated.filter, 'bloom-radius-0.51-isolated');

      // 4. Strength boundary: <= 0.01 disabled (zero a_bloom* nodes), 0.02 enabled
      for (const strength of [0, 0.005, 0.01]) {
        for (const radius of [0, 24]) {
          const off = attachWith(
            { bloomStrength: strength, bloomRadius: radius },
            `bloom-off-s${strength}-r${radius}`
          );
          expect(off.diag.bloomActive, `strength=${strength} radius=${radius}`).toBe(false);
          expect(off.filter.querySelectorAll('[result^="a_bloom"]')).toHaveLength(0);
        }
      }

      const minOn = attachWith(
        { bloomStrength: 0.02, bloomThreshold: 0.5, bloomRadius: 0 },
        'bloom-strength-0.02'
      );
      expect(minOn.diag.bloomActive).toBe(true);
      inspectSingleNodeBloomLut(minOn.filter, 0.5, true, 'bloom-strength-0.02');

      // 5. linearLight: true vs false produces distinct LUT curves
      const lutSrgbCase = attachWith(
        { bloomStrength: 0.3, bloomThreshold: 0.5, bloomRadius: 0, linearLight: false },
        'bloom-lut-srgb'
      );
      const lutLinearCase = attachWith(
        { bloomStrength: 0.3, bloomThreshold: 0.5, bloomRadius: 0, linearLight: true },
        'bloom-lut-linear'
      );
      expect(lutSrgbCase.diag.linearRGB).toBe(false);
      expect(lutLinearCase.diag.linearRGB).toBe(true);
      const srgbLut = inspectSingleNodeBloomLut(lutSrgbCase.filter, 0.5, true, 'bloom-lut-srgb', true);
      const linearLut = inspectSingleNodeBloomLut(
        lutLinearCase.filter,
        0.5,
        true,
        'bloom-lut-linear',
        false
      );
      expect(srgbLut.length).toBe(linearLut.length);
      let maxDelta = 0;
      for (let i = 0; i < srgbLut.length; i += 1) {
        maxDelta = Math.max(maxDelta, Math.abs(srgbLut[i] - linearLut[i]));
      }
      expect(maxDelta, 'linearLight: true vs false bloom LUT must differ').toBeGreaterThan(0.005);

      // 6. Extreme threshold/strength adversarial bounds (0 and 1 must never divide by zero / emit NaN)
      for (const threshold of [0, 1]) {
        const edgeLut = attachWith(
          { bloomStrength: 1.5, bloomThreshold: threshold, bloomRadius: 0 },
          `bloom-edge-lut-t${threshold}`
        );
        expect(edgeLut.diag.bloomActive).toBe(true);
        inspectSingleNodeBloomLut(edgeLut.filter, threshold, threshold < 1, `bloom-edge-lut-t${threshold}`);

        const edgeSpatial = attachWith(
          { bloomStrength: 1.5, bloomThreshold: threshold, bloomRadius: 32 },
          `bloom-edge-spatial-t${threshold}`
        );
        expect(edgeSpatial.diag.bloomActive).toBe(true);
        inspectSpatialBloom(edgeSpatial.filter, `bloom-edge-spatial-t${threshold}`);
      }

      expect(recorder.getImageDataCalls()).toBe(0);
    } finally {
      engine.dispose();
      recorder.restore();
    }
  });

  it('never collides in the filter pool across branch-threshold boundaries on identical-geometry surfaces', () => {
    const recorder = installCanvas2DRecorder('pool-boundary');
    const engine = createSoftGlassEngine(document);
    try {
      const attachPair = (
        label: string,
        offParams: Record<string, unknown>,
        onParams: Record<string, unknown>,
        checkOff: (filter: Element, diag: ReturnType<ReturnType<typeof engine.attachSurface>['getDiagnostics']>) => boolean,
        checkOn: (filter: Element, diag: ReturnType<ReturnType<typeof engine.attachSurface>['getDiagnostics']>) => boolean
      ): string | null => {
        const elA = document.createElement('div');
        const elB = document.createElement('div');
        mockRect(elA, { top: 20, left: 20, width: 320, height: 200 });
        mockRect(elB, { top: 240, left: 20, width: 320, height: 200 });
        document.body.append(elA, elB);

        const hA = engine.attachSurface(elA, {
          preset: 'soft-glass-default',
          params: offParams,
          viewportCulling: false,
          label: `${label}-off`,
        });
        const hB = engine.attachSurface(elB, {
          preset: 'soft-glass-default',
          params: onParams,
          viewportCulling: false,
          label: `${label}-on`,
        });
        const dA = hA.getDiagnostics();
        const dB = hB.getDiagnostics();
        const fA = document.getElementById(dA.filterId)!;
        const fB = document.getElementById(dB.filterId)!;

        const offOk = checkOff(fA, dA);
        const onOk = checkOn(fB, dB);
        if (dA.filterId === dB.filterId) {
          return `${label}: pooled filterId collided (${dA.filterId} === ${dB.filterId}, offOk=${offOk}, onOk=${onOk})`;
        }
        if (!offOk || !onOk) {
          return `${label}: branch mismatch (offOk=${offOk}, onOk=${onOk})`;
        }
        return null;
      };

      const collisions = [
        attachPair(
          'bloomRadius(0.5->0.51)',
          { bloomStrength: 0.2, bloomThreshold: 0.5, bloomRadius: 0.5 },
          { bloomStrength: 0.2, bloomThreshold: 0.5, bloomRadius: 0.51 },
          (f) => f.querySelector('[result="a_bloom_hi"]') === null && f.querySelector('[result="a_bloom"]') !== null,
          (f) => f.querySelector('[result="a_bloom_hi"]') !== null && f.querySelector('[result="a_bloom_blur"]') !== null
        ),
        attachPair(
          'ambientScatterRadius(0.5->0.51)',
          { ambientScatterMix: 0.8, ambientScatterRadius: 0.5 },
          { ambientScatterMix: 0.8, ambientScatterRadius: 0.51 },
          (f) => f.querySelector('[result="a_direct_tonal"]') !== null && f.querySelector('[result="a_transmittance"]') === null,
          (f) => f.querySelector('[result="a_transmittance"]') !== null && f.querySelector('[result="a_direct_tonal"]') === null
        ),
        attachPair(
          'ambientScatterMix(0.005->0.006)',
          { ambientScatterMix: 0.005, ambientScatterRadius: 140 },
          { ambientScatterMix: 0.006, ambientScatterRadius: 140 },
          (f) => f.querySelector('[result="a_direct_tonal"]') !== null && f.querySelector('[result="a_transmittance"]') === null,
          (f) => f.querySelector('[result="a_transmittance"]') !== null && f.querySelector('[result="a_direct_tonal"]') === null
        ),
        attachPair(
          'frostLift(0.002->0.003)',
          { frostLift: 0.002 },
          { frostLift: 0.003 },
          (f) => f.querySelector('[result="a_frost_pre"]') === null,
          (f) => f.querySelector('[result="a_frost_pre"]') !== null
        ),
        attachPair(
          'bloomStrength(0.01->0.014)',
          { bloomStrength: 0.01, bloomRadius: 0 },
          { bloomStrength: 0.014, bloomRadius: 0 },
          (f, d) => !d.bloomActive && f.querySelector('[result="a_bloom"]') === null,
          (f, d) => d.bloomActive && f.querySelector('[result="a_bloom"]') !== null
        ),
      ].filter((x): x is string => x !== null);

      expect(
        collisions,
        'filter pool key must never merge surfaces on opposite sides of a filter-graph branch threshold'
      ).toEqual([]);
      expect(recorder.getImageDataCalls()).toBe(0);
    } finally {
      engine.dispose();
      recorder.restore();
    }
  });

  it('scales undiluted GPU refraction cleanly across 1, 2, 3, and 4 shells with strictly ascending shiftPx, per-axis clamped maps, cropped blur regions, exact-box gpm_k, and SourceGraphic-only feOffsets', () => {
    const recorder = installCanvas2DRecorder('multishell');
    const { byUrl } = recorder;
    const cache = new SdfMapCache(document, 'data-url', 128);
    const engine = createSoftGlassEngine(document);

    try {
      // Probe 4 distinct maxShift regimes (<= 28 -> 1, 28..54 -> 2, 54..84 -> 3, > 84 -> 4)
      const regimes = [
        {
          name: '1-shell-thin',
          width: 320,
          height: 44,
          cornerRadius: 16,
          refractionStrength: 45,
          expectedShells: 1,
        },
        {
          name: '2-shell-medium',
          width: 360,
          height: 160,
          cornerRadius: 20,
          refractionStrength: 80,
          expectedShells: 2,
        },
        {
          name: '3-shell-midlarge',
          width: 380,
          height: 240,
          cornerRadius: 24,
          refractionStrength: 105,
          expectedShells: 3,
        },
        {
          name: '4-shell-large-default',
          width: 420.3,
          height: 320.7,
          cornerRadius: 32,
          refractionStrength: SOFT_GLASS_BASE_OPTICS.refractionStrength,
          expectedShells: 4,
        },
      ];

      for (const tc of regimes) {
        const safeScale = computeMaxSafeRefractionScale(
          tc.width,
          tc.height,
          tc.refractionStrength,
          SOFT_GLASS_BASE_OPTICS.chromaticDispersion,
          { kind: 'rect' }
        );
        const gpu = cache.getGpuRefractionMaps({
          width: tc.width,
          height: tc.height,
          guardPad: 24,
          cornerRadius: tc.cornerRadius,
          squircleExponent: 2.4,
          bevelWidth: SOFT_GLASS_BASE_OPTICS.bevelWidth,
          effectiveScale: safeScale,
          chromaticDispersion: SOFT_GLASS_BASE_OPTICS.chromaticDispersion,
          shape: { kind: 'rect' },
        });

        expect(gpu.shells.length, `${tc.name} shell count (safeScale=${safeScale})`).toBe(
          tc.expectedShells
        );

        // Strictly ascending finite positive shiftPx & valid per-axis canvas caps
        for (let s = 0; s < gpu.shells.length; s += 1) {
          const shell = gpu.shells[s];
          expect(Number.isFinite(shell.shiftPx), `${tc.name} s${s + 1} finite`).toBe(true);
          expect(shell.shiftPx, `${tc.name} s${s + 1} > 0`).toBeGreaterThan(0);
          if (s > 0) {
            expect(shell.shiftPx, `${tc.name} ascending shiftPx`).toBeGreaterThan(
              gpu.shells[s - 1].shiftPx
            );
          }

          const postFrame = byUrl.get(shell.postMaskUrl);
          expect(postFrame, `${tc.name} s${s + 1} postMask`).toBeDefined();
          expect(postFrame!.width).toBeGreaterThanOrEqual(2);
          expect(postFrame!.width).toBeLessThanOrEqual(256);
          expect(postFrame!.height).toBeGreaterThanOrEqual(2);
          expect(postFrame!.height).toBeLessThanOrEqual(256);

          expect(shell.taps.length, `${tc.name} s${s + 1} taps`).toBeGreaterThanOrEqual(1);
          expect(shell.taps.length).toBeLessThanOrEqual(8);
          let prevOct = -1;
          for (const tap of shell.taps) {
            expect(tap.octant).toBeGreaterThan(prevOct);
            expect(tap.octant).toBeLessThanOrEqual(7);
            prevOct = tap.octant;
            expect(Number.isFinite(tap.dx) && Number.isFinite(tap.dy)).toBe(true);
            expect(Math.hypot(tap.dx, tap.dy)).toBeCloseTo(shell.shiftPx, 2);
            expect(Number.isFinite(tap.qx) && Number.isFinite(tap.qy)).toBe(true);
            expect(tap.qw).toBeGreaterThan(0);
            expect(tap.qh).toBeGreaterThan(0);
            const tapFrame = byUrl.get(tap.url);
            expect(tapFrame, `${tc.name} s${s + 1} oct${tap.octant}`).toBeDefined();
            expect(tapFrame!.width).toBeGreaterThanOrEqual(2);
            expect(tapFrame!.width).toBeLessThanOrEqual(96);
            expect(tapFrame!.height).toBeGreaterThanOrEqual(2);
            expect(tapFrame!.height).toBeLessThanOrEqual(96);
          }
        }

        // Cache hit on identical lookup
        const gpuHit = cache.getGpuRefractionMaps({
          width: tc.width,
          height: tc.height,
          guardPad: 24,
          cornerRadius: tc.cornerRadius,
          squircleExponent: 2.4,
          bevelWidth: SOFT_GLASS_BASE_OPTICS.bevelWidth,
          effectiveScale: safeScale,
          chromaticDispersion: SOFT_GLASS_BASE_OPTICS.chromaticDispersion,
          shape: { kind: 'rect' },
        });
        expect(gpuHit.cacheHit).toBe(true);
        expect(gpuHit.shells).toEqual(gpu.shells);

        // End-to-end SVG <filter> verification via SoftGlassEngine
        const el = document.createElement('div');
        mockRect(el, { top: 40, left: 40, width: tc.width, height: tc.height });
        document.body.appendChild(el);
        const handle = engine.attachSurface(el, {
          preset: 'soft-glass-default',
          refractionMode: 'gpu',
          params: {
            cornerRadius: tc.cornerRadius,
            squircleExponent: 2.4,
            refractionStrength: tc.refractionStrength,
          },
          viewportCulling: false,
          label: tc.name,
        });
        const diag = handle.getDiagnostics();
        expect(diag.displacementActive).toBe(true);
        expect(diag.refractionMode).toBe('gpu');

        const filter = document.getElementById(diag.filterId)!;
        assertValidSvgFilterGraph(filter, tc.name);

        const ceilW = Math.ceil(tc.width);
        const ceilH = Math.ceil(tc.height);

        // Interior blur a_blur_int strictly cropped to (0, 0, ceilW, ceilH)
        const blurInt = filter.querySelector('feGaussianBlur[result="a_blur_int"]');
        expect(blurInt, `${tc.name} a_blur_int`).not.toBeNull();
        expect(Number(blurInt!.getAttribute('x'))).toBe(0);
        expect(Number(blurInt!.getAttribute('y'))).toBe(0);
        expect(Number(blurInt!.getAttribute('width'))).toBe(ceilW);
        expect(Number(blurInt!.getAttribute('height'))).toBe(ceilH);

        // Exact K shells in SVG <filter>: gbl_s1..K, gpm_1..K, g_s1_masked..K, g_after_s1..K
        const K = tc.expectedShells;
        for (let s = 1; s <= K; s += 1) {
          const gbl = filter.querySelector(`feGaussianBlur[result="gbl_s${s}"]`);
          expect(gbl, `${tc.name} gbl_s${s}`).not.toBeNull();
          expect(Number(gbl!.getAttribute('x'))).toBe(0);
          expect(Number(gbl!.getAttribute('y'))).toBe(0);
          expect(Number(gbl!.getAttribute('width'))).toBe(ceilW);
          expect(Number(gbl!.getAttribute('height'))).toBe(ceilH);

          const gpmSingle = filter.querySelector(`feImage[result="gpm_${s}"]`);
          if (gpmSingle) {
            expect(Number(gpmSingle.getAttribute('x'))).toBe(0);
            expect(Number(gpmSingle.getAttribute('y'))).toBe(0);
            expect(Number(gpmSingle.getAttribute('width'))).toBeCloseTo(tc.width, 2);
            expect(Number(gpmSingle.getAttribute('height'))).toBeCloseTo(tc.height, 2);
          } else {
            const gpmMerge = filter.querySelector(`feComposite[result="gpm_${s}"]`);
            expect(gpmMerge, `${tc.name} gpm_${s} arithmetic merge`).not.toBeNull();
            expect(gpmMerge!.getAttribute('operator')).toBe('arithmetic');
            expect(gpmMerge!.getAttribute('k1')).toBe('0');
            expect(gpmMerge!.getAttribute('k2')).toBe('1');
            expect(gpmMerge!.getAttribute('k3')).toBe('1');
            expect(gpmMerge!.getAttribute('k4')).toBe('0');
            const tileImgs = Array.from(filter.querySelectorAll(`feImage[result^="gpm_${s}_t"]`));
            expect(tileImgs.length, `${tc.name} gpm_${s} tiles`).toBeGreaterThanOrEqual(2);
            let minX = Infinity;
            let minY = Infinity;
            let maxX = -Infinity;
            let maxY = -Infinity;
            let area = 0;
            for (const ti of tileImgs) {
              const tx = Number(ti.getAttribute('x'));
              const ty = Number(ti.getAttribute('y'));
              const tw = Number(ti.getAttribute('width'));
              const th = Number(ti.getAttribute('height'));
              minX = Math.min(minX, tx);
              minY = Math.min(minY, ty);
              maxX = Math.max(maxX, tx + tw);
              maxY = Math.max(maxY, ty + th);
              area += tw * th;
            }
            expect(minX).toBeCloseTo(0, 2);
            expect(minY).toBeCloseTo(0, 2);
            expect(maxX).toBeCloseTo(tc.width, 2);
            expect(maxY).toBeCloseTo(tc.height, 2);
            if (tileImgs.length === 8) {
              expect(area).toBeGreaterThan(0);
              expect(area).toBeLessThan(tc.width * tc.height);
            } else {
              expect(area).toBeCloseTo(tc.width * tc.height, 0);
            }
          }

          const masked = filter.querySelector(`[result="g_s${s}_masked"]`);
          expect(masked, `${tc.name} g_s${s}_masked`).not.toBeNull();
          const maskIns = [masked!.getAttribute('in'), masked!.getAttribute('in2')];
          expect(maskIns).toContain(`gbl_s${s}`);
          expect(maskIns).toContain(`gpm_${s}`);

          const after = filter.querySelector(`[result="g_after_s${s}"]`);
          expect(after, `${tc.name} g_after_s${s}`).not.toBeNull();
          const afterIns = [after!.getAttribute('in'), after!.getAttribute('in2')];
          expect(afterIns).toContain(`g_s${s}_masked`);
          expect(afterIns).toContain(s === 1 ? 'a_blur_int' : `g_after_s${s - 1}`);
        }

        // No extra shell K + 1 emitted
        expect(filter.querySelector(`[result="gbl_s${K + 1}"]`)).toBeNull();
        expect(filter.querySelector(`[result="gpm_${K + 1}"]`)).toBeNull();
        expect(filter.querySelector(`[result="g_s${K + 1}_masked"]`)).toBeNull();
        expect(filter.querySelector(`[result="g_after_s${K + 1}"]`)).toBeNull();

        // ALL feOffset nodes in 'gpu' mode MUST read in="SourceGraphic" directly (zero post-blur feOffsets)
        const offsets = Array.from(filter.children).filter(
          (n) => n.localName.toLowerCase() === 'feoffset'
        );
        expect(offsets.length, `${tc.name} has feOffset nodes`).toBeGreaterThan(0);
        for (const off of offsets) {
          expect(
            off.getAttribute('in'),
            `${tc.name} feOffset(${off.getAttribute('result')}) must read SourceGraphic`
          ).toBe('SourceGraphic');
        }
      }

      // Wide/tall 1:1 edge-tiled postMask check: 960x80 -> [capW,80]+[2,80]+[capW,80], 80x960 -> [80,capH]+[80,2]+[80,capH]
      const wideGpu = cache.getGpuRefractionMaps({
        width: 960,
        height: 80,
        guardPad: 24,
        cornerRadius: 20,
        squircleExponent: 2.0,
        bevelWidth: SOFT_GLASS_BASE_OPTICS.bevelWidth,
        effectiveScale: SOFT_GLASS_BASE_OPTICS.refractionStrength,
        chromaticDispersion: SOFT_GLASS_BASE_OPTICS.chromaticDispersion,
        shape: { kind: 'rect' },
      });
      expect(wideGpu.shells.length).toBeGreaterThanOrEqual(1);
      for (const shell of wideGpu.shells) {
        expect(shell.postMaskTiles).toBeDefined();
        expect(shell.postMaskTiles!.length).toBe(3);
        const [t0, t1, t2] = shell.postMaskTiles!;
        const f0 = byUrl.get(t0.url)!;
        const f1 = byUrl.get(t1.url)!;
        const f2 = byUrl.get(t2.url)!;
        expect(f0.height).toBe(80);
        expect(f0.width).toBeLessThanOrEqual(256);
        expect(f0.width).toBe(Math.round(t0.width));
        expect([f1.width, f1.height]).toEqual([2, 80]);
        expect(f2.height).toBe(80);
        expect(f2.width).toBe(Math.round(t2.width));
        expect(t0.x).toBe(0);
        expect(t0.width + t1.width + t2.width).toBe(960);
      }

      const tallGpu = cache.getGpuRefractionMaps({
        width: 80,
        height: 960,
        guardPad: 24,
        cornerRadius: 20,
        squircleExponent: 2.0,
        bevelWidth: SOFT_GLASS_BASE_OPTICS.bevelWidth,
        effectiveScale: SOFT_GLASS_BASE_OPTICS.refractionStrength,
        chromaticDispersion: SOFT_GLASS_BASE_OPTICS.chromaticDispersion,
        shape: { kind: 'rect' },
      });
      expect(tallGpu.shells.length).toBeGreaterThanOrEqual(1);
      for (const shell of tallGpu.shells) {
        expect(shell.postMaskTiles).toBeDefined();
        expect(shell.postMaskTiles!.length).toBe(3);
        const [t0, t1, t2] = shell.postMaskTiles!;
        const f0 = byUrl.get(t0.url)!;
        const f1 = byUrl.get(t1.url)!;
        const f2 = byUrl.get(t2.url)!;
        expect(f0.width).toBe(80);
        expect(f0.height).toBeLessThanOrEqual(256);
        expect(f0.height).toBe(Math.round(t0.height));
        expect([f1.width, f1.height]).toEqual([80, 2]);
        expect(f2.width).toBe(80);
        expect(f2.height).toBe(Math.round(t2.height));
        expect(t0.y).toBe(0);
        expect(t0.height + t1.height + t2.height).toBe(960);
      }

      expect(recorder.getImageDataCalls()).toBe(0);
    } finally {
      engine.dispose();
      cache.dispose();
      recorder.restore();
    }
  });

  it('isolates non-convex l-panel & hollow-rect cutouts across all GPU refraction shells, survives zero-refraction/degenerate inputs, and handles live dynamic param transitions', () => {
    const recorder = installCanvas2DRecorder('nonconvex-degen');
    const { byUrl } = recorder;
    const cache = new SdfMapCache(document, 'data-url', 128);
    const engine = createSoftGlassEngine(document);

    try {
      // 1. Non-convex l-panel: multi-shell works, open notch has strict 0 alpha in every postMask & tap
      const lShape: SoftGlassShape = {
        kind: 'l-panel',
        orientation: 'top-left',
        armWidth: 300,
        armHeight: 160,
        innerCornerRadius: 12,
      };
      const lW = 1200;
      const lH = 800;
      const lGpu = cache.getGpuRefractionMaps({
        width: lW,
        height: lH,
        guardPad: 24,
        cornerRadius: 0,
        squircleExponent: 2.0,
        bevelWidth: SOFT_GLASS_BASE_OPTICS.bevelWidth,
        effectiveScale: computeMaxSafeRefractionScale(
          lW,
          lH,
          SOFT_GLASS_BASE_OPTICS.refractionStrength,
          SOFT_GLASS_BASE_OPTICS.chromaticDispersion,
          lShape
        ),
        chromaticDispersion: SOFT_GLASS_BASE_OPTICS.chromaticDispersion,
        shape: lShape,
      });
      expect(lGpu.shells.length).toBeGreaterThanOrEqual(2);
      for (let s = 0; s < lGpu.shells.length; s += 1) {
        const shell = lGpu.shells[s];
        if (s > 0) expect(shell.shiftPx).toBeGreaterThan(lGpu.shells[s - 1].shiftPx);
        const pf = byUrl.get(shell.postMaskUrl)!;
        expect(pf.width).toBeLessThanOrEqual(256);
        expect(pf.height).toBeLessThanOrEqual(256);

        // Open notch grid (well inside x > 300 && y > 160) must have strict 0 alpha in postMask
        for (const [nx, ny] of [
          [800, 500],
          [500, 320],
          [1100, 720],
          [650, 650],
        ]) {
          const px = Math.floor((nx / lW) * pf.width);
          const py = Math.floor((ny / lH) * pf.height);
          expect(
            pf.data[(py * pf.width + px) * 4 + 3],
            `l-panel shell ${s + 1} postMask notch (${nx},${ny})`
          ).toBe(0);
        }

        // Taps must NEVER bridge into deep internal notch (SDF > 40px outside glass)
        for (const tap of shell.taps) {
          const tf = byUrl.get(tap.url)!;
          for (let py = 0; py < tf.height; py += 1) {
            const ly = tap.qy + ((py + 0.5) / tf.height) * tap.qh;
            for (let px = 0; px < tf.width; px += 1) {
              const lx = tap.qx + ((px + 0.5) / tf.width) * tap.qw;
              const sdf = evaluateShapeSdf(lx, ly, lW, lH, 0, 2.0, lShape);
              if (sdf.distance > 40) {
                const a = tf.data[(py * tf.width + px) * 4 + 3];
                expect(
                  a,
                  `l-panel s${s + 1} oct${tap.octant} bridged into notch at (${lx.toFixed(1)},${ly.toFixed(1)})`
                ).toBe(0);
              }
            }
          }
        }
      }

      // Mount l-panel on SoftGlassEngine and verify valid filter graph + SourceGraphic offsets
      const lEl = document.createElement('div');
      mockRect(lEl, { top: 0, left: 0, width: lW, height: lH });
      document.body.appendChild(lEl);
      const lHandle = engine.attachSurface(lEl, {
        shape: lShape,
        params: { cornerRadius: 0, squircleExponent: 2.0 },
        skipFilterSdfClip: true,
        viewportCulling: false,
      });
      const lFilter = document.getElementById(lHandle.getDiagnostics().filterId)!;
      assertValidSvgFilterGraph(lFilter, 'l-panel-multi');
      for (const off of Array.from(lFilter.children).filter(
        (n) => n.localName.toLowerCase() === 'feoffset'
      )) {
        expect(off.getAttribute('in')).toBe('SourceGraphic');
      }

      // 2. Non-convex hollow-rect: multi-shell works, hole center & interior have strict 0 alpha in postMask & taps
      const hollowShape: SoftGlassShape = {
        kind: 'hollow-rect',
        inset: 100,
        innerCornerRadius: 12,
      };
      const hW = 640;
      const hH = 480;
      const hGpu = cache.getGpuRefractionMaps({
        width: hW,
        height: hH,
        guardPad: 24,
        cornerRadius: 20,
        squircleExponent: 2.0,
        bevelWidth: SOFT_GLASS_BASE_OPTICS.bevelWidth,
        effectiveScale: computeMaxSafeRefractionScale(
          hW,
          hH,
          SOFT_GLASS_BASE_OPTICS.refractionStrength,
          SOFT_GLASS_BASE_OPTICS.chromaticDispersion,
          hollowShape
        ),
        chromaticDispersion: SOFT_GLASS_BASE_OPTICS.chromaticDispersion,
        shape: hollowShape,
      });
      expect(hGpu.shells.length).toBeGreaterThanOrEqual(2);
      for (let s = 0; s < hGpu.shells.length; s += 1) {
        const shell = hGpu.shells[s];
        if (s > 0) expect(shell.shiftPx).toBeGreaterThan(hGpu.shells[s - 1].shiftPx);
        const pf = byUrl.get(shell.postMaskUrl)!;
        // Hole center (320, 240) and inner grid
        for (const [hx, hy] of [
          [320, 240],
          [220, 190],
          [420, 290],
        ]) {
          const px = Math.floor((hx / hW) * pf.width);
          const py = Math.floor((hy / hH) * pf.height);
          expect(
            pf.data[(py * pf.width + px) * 4 + 3],
            `hollow-rect shell ${s + 1} postMask hole (${hx},${hy})`
          ).toBe(0);
        }

        // Taps must NEVER bridge into deep internal hole (SDF > 40px inside hole)
        for (const tap of shell.taps) {
          const tf = byUrl.get(tap.url)!;
          for (let py = 0; py < tf.height; py += 1) {
            const ly = tap.qy + ((py + 0.5) / tf.height) * tap.qh;
            for (let px = 0; px < tf.width; px += 1) {
              const lx = tap.qx + ((px + 0.5) / tf.width) * tap.qw;
              const sdf = evaluateShapeSdf(lx, ly, hW, hH, 20, 2.0, hollowShape);
              if (sdf.distance > 40) {
                const a = tf.data[(py * tf.width + px) * 4 + 3];
                expect(
                  a,
                  `hollow-rect s${s + 1} oct${tap.octant} bridged into hole at (${lx.toFixed(1)},${ly.toFixed(1)})`
                ).toBe(0);
              }
            }
          }
        }
      }

      const hEl = document.createElement('div');
      mockRect(hEl, { top: 40, left: 40, width: hW, height: hH });
      document.body.appendChild(hEl);
      const hHandle = engine.attachSurface(hEl, {
        shape: hollowShape,
        params: { cornerRadius: 20, squircleExponent: 2.0 },
        viewportCulling: false,
      });
      assertValidSvgFilterGraph(
        document.getElementById(hHandle.getDiagnostics().filterId)!,
        'hollow-rect-multi'
      );

      // 3. Zero-refraction & degenerate cases on getGpuRefractionMaps and attachSurface
      const degenerateGpuCases = [
        { name: 'zero-scale', width: 300, height: 200, bevelWidth: 24, effectiveScale: 0 },
        { name: 'zero-bevel', width: 300, height: 200, bevelWidth: 0, effectiveScale: 185 },
        { name: 'tiny-0.5x0.5', width: 0.5, height: 0.5, bevelWidth: 24, effectiveScale: 185 },
        { name: 'nan-dims', width: Number.NaN, height: Number.NaN, bevelWidth: 24, effectiveScale: 185 },
        { name: 'nan-scale-bevel', width: 300, height: 200, bevelWidth: Number.NaN, effectiveScale: Number.NaN },
        { name: 'neg-scale-bevel', width: 300, height: 200, bevelWidth: -10, effectiveScale: -50 },
        { name: 'inf-dims', width: Number.POSITIVE_INFINITY, height: Number.NEGATIVE_INFINITY, bevelWidth: 24, effectiveScale: 185 },
      ];
      for (const d of degenerateGpuCases) {
        const res = cache.getGpuRefractionMaps({
          width: d.width,
          height: d.height,
          guardPad: 24,
          cornerRadius: 16,
          squircleExponent: 2.0,
          bevelWidth: d.bevelWidth,
          effectiveScale: d.effectiveScale,
          chromaticDispersion: 4.5,
          shape: { kind: 'rect' },
        });
        expect(Number.isFinite(res.paddedWidth), `${d.name} paddedWidth`).toBe(true);
        expect(Number.isFinite(res.paddedHeight), `${d.name} paddedHeight`).toBe(true);
        expect(Number.isFinite(res.guardPad), `${d.name} guardPad`).toBe(true);
        expect(res.shells.length, `${d.name} shells <= 4`).toBeLessThanOrEqual(4);
        for (const shell of res.shells) {
          expect(Number.isFinite(shell.shiftPx) && shell.shiftPx > 0).toBe(true);
          const pf = byUrl.get(shell.postMaskUrl)!;
          expect(pf.width).toBeGreaterThanOrEqual(2);
          expect(pf.width).toBeLessThanOrEqual(256);
          expect(pf.height).toBeGreaterThanOrEqual(2);
          expect(pf.height).toBeLessThanOrEqual(256);
        }
      }

      // attachSurface with zero refraction, zero bevel, tiny 0.5x0.5, and NaN rect
      const zeroScaleEl = document.createElement('div');
      mockRect(zeroScaleEl, { top: 20, left: 20, width: 300, height: 180 });
      const zeroBevelEl = document.createElement('div');
      mockRect(zeroBevelEl, { top: 220, left: 20, width: 300, height: 180 });
      const tinyEl = document.createElement('div');
      mockRect(tinyEl, { top: 20, left: 360, width: 0.5, height: 0.5 });
      const nanEl = document.createElement('div');
      mockRect(nanEl, { top: 20, left: 400, width: Number.NaN, height: Number.NaN });
      document.body.append(zeroScaleEl, zeroBevelEl, tinyEl, nanEl);

      const hZeroScale = engine.attachSurface(zeroScaleEl, {
        params: { refractionStrength: 0 },
        viewportCulling: false,
      });
      expect(hZeroScale.getDiagnostics().displacementActive).toBe(false);
      const fZeroScale = document.getElementById(hZeroScale.getDiagnostics().filterId)!;
      assertValidSvgFilterGraph(fZeroScale, 'attach-zero-scale');
      expect(fZeroScale.querySelector('[result^="gpm_"]')).toBeNull();
      expect(fZeroScale.querySelector('[result^="gbl_s"]')).toBeNull();

      const hZeroBevel = engine.attachSurface(zeroBevelEl, {
        params: { bevelWidth: 0 },
        viewportCulling: false,
      });
      expect(hZeroBevel.getDiagnostics().displacementActive).toBe(false);
      const fZeroBevel = document.getElementById(hZeroBevel.getDiagnostics().filterId)!;
      assertValidSvgFilterGraph(fZeroBevel, 'attach-zero-bevel');
      expect(fZeroBevel.querySelector('[result^="gpm_"]')).toBeNull();

      const hTiny = engine.attachSurface(tinyEl, { viewportCulling: false });
      const fTiny = document.getElementById(hTiny.getDiagnostics().filterId)!;
      assertValidSvgFilterGraph(fTiny, 'attach-tiny-0.5x0.5');

      expect(() => engine.attachSurface(nanEl, { viewportCulling: false })).not.toThrow();

      // 4. Live dynamic transitions via handle.updateParams() keep graph valid at every step
      const dynEl = document.createElement('div');
      mockRect(dynEl, { top: 40, left: 40, width: 420, height: 320 });
      document.body.appendChild(dynEl);
      const dynH = engine.attachSurface(dynEl, {
        preset: 'soft-glass-default',
        viewportCulling: false,
      });
      const verifyDyn = (step: string) => {
        const f = document.getElementById(dynH.getDiagnostics().filterId)!;
        expect(f, `${step}: filter exists`).not.toBeNull();
        assertValidSvgFilterGraph(f, `dyn:${step}`);
        return f;
      };

      expect(verifyDyn('init').querySelector('[result="gpm_4"]')).not.toBeNull();

      dynH.updateParams({ frostLift: 0 });
      expect(verifyDyn('frost-off').querySelector('[result="a_frost_pre"]')).toBeNull();

      dynH.updateParams({ ambientScatterMix: 0 });
      expect(verifyDyn('amb-off').querySelector('[result="a_direct_tonal"]')).not.toBeNull();

      dynH.updateParams({ ambientScatterMix: 0.8, brightness: 0.2, contrast: 0.2 });
      expect(verifyDyn('opaque-guard').querySelector('[result="a_transmittance_opaque"]')).not.toBeNull();

      dynH.updateParams({ bloomRadius: 24, bloomStrength: 0.25 });
      expect(verifyDyn('bloom-spatial').querySelector('[result="a_bloom_blur"]')).not.toBeNull();

      dynH.updateParams({ bloomStrength: 0 });
      expect(verifyDyn('bloom-off').querySelector('[result^="a_bloom"]')).toBeNull();
      expect(dynH.getDiagnostics().bloomActive).toBe(false);

      dynH.updateParams({ refractionStrength: 0 });
      expect(verifyDyn('refract-off').querySelector('[result^="gpm_"]')).toBeNull();
      expect(dynH.getDiagnostics().displacementActive).toBe(false);

      dynH.updateParams({ ...SOFT_GLASS_BASE_OPTICS });
      const restored = verifyDyn('restored');
      expect(restored.querySelector('[result="a_frost_pre"]')).not.toBeNull();
      expect(restored.querySelector('[result="a_transmittance"]')).not.toBeNull();
      expect(restored.querySelector('[result="a_transmittance_opaque"]')).toBeNull();
      expect(restored.querySelector('[result="a_bloom_blur"]')).toBeNull();
      expect(restored.querySelector('[result="a_bloom"]')).not.toBeNull();
      expect(restored.querySelector('[result="gpm_4"]')).not.toBeNull();

      expect(recorder.getImageDataCalls()).toBe(0);
    } finally {
      engine.dispose();
      cache.dispose();
      recorder.restore();
    }
  });

  it('tracks and revokes every multi-shell Object URL in blob-url mode across dispose(), LRU eviction, and SoftGlassEngine teardown with zero leaks', () => {
    const recorder = installCanvas2DRecorder('blob-lifecycle');
    const tracker = installBlobUrlTracker();

    try {
      // 1. Direct SdfMapCache(document, 'blob-url', 64) 4-shell dispose lifecycle
      const cache = new SdfMapCache(document, 'blob-url', 64);
      const res = cache.getGpuRefractionMaps({
        width: 420,
        height: 320,
        guardPad: 24,
        cornerRadius: 32,
        squircleExponent: 2.4,
        bevelWidth: SOFT_GLASS_BASE_OPTICS.bevelWidth,
        effectiveScale: SOFT_GLASS_BASE_OPTICS.refractionStrength,
        chromaticDispersion: SOFT_GLASS_BASE_OPTICS.chromaticDispersion,
        shape: { kind: 'rect' },
      });
      expect(res.shells).toHaveLength(4);
      const urls = collectShellUrls(res.shells);
      expect(urls.length).toBeGreaterThanOrEqual(12);
      expect(urls.length).toBeLessThanOrEqual(72);
      for (const u of urls) {
        expect(u.startsWith('blob:')).toBe(true);
      }

      expect(cache.getStats().activeObjectUrls).toBe(urls.length);
      expect(tracker.active.size).toBe(urls.length);

      // Cache hit allocates zero additional Object URLs
      const createdBeforeHit = tracker.created.length;
      const hit = cache.getGpuRefractionMaps({
        width: 420,
        height: 320,
        guardPad: 24,
        cornerRadius: 32,
        squircleExponent: 2.4,
        bevelWidth: SOFT_GLASS_BASE_OPTICS.bevelWidth,
        effectiveScale: SOFT_GLASS_BASE_OPTICS.refractionStrength,
        chromaticDispersion: SOFT_GLASS_BASE_OPTICS.chromaticDispersion,
        shape: { kind: 'rect' },
      });
      expect(hit.cacheHit).toBe(true);
      expect(tracker.created.length).toBe(createdBeforeHit);

      // Full dispose revokes EVERY shell postMask & tap URL with zero leaks or double-revokes
      cache.dispose();
      expect(cache.getStats().activeObjectUrls).toBe(0);
      expect(cache.getStats().entries).toBe(0);
      expect(tracker.active.size).toBe(0);
      expect(tracker.doubleRevokes).toEqual([]);
      expect(tracker.unknownRevokes).toEqual([]);

      // Idempotent second dispose
      cache.dispose();
      expect(tracker.doubleRevokes).toEqual([]);

      // 2. LRU eviction with maxEntries: 2 (floored to 8 by SdfMapCache) across 10 distinct 4-shell entries
      const lruCache = new SdfMapCache(document, 'blob-url', 2);
      const entryUrlSets: string[][] = [];
      for (let idx = 0; idx < 10; idx += 1) {
        const entry = lruCache.getGpuRefractionMaps({
          width: 420 + idx * 24,
          height: 320,
          guardPad: 24,
          cornerRadius: 32,
          squircleExponent: 2.4,
          bevelWidth: SOFT_GLASS_BASE_OPTICS.bevelWidth,
          effectiveScale: SOFT_GLASS_BASE_OPTICS.refractionStrength,
          chromaticDispersion: SOFT_GLASS_BASE_OPTICS.chromaticDispersion,
          shape: { kind: 'rect' },
        });
        expect(entry.shells).toHaveLength(4);
        entryUrlSets.push(collectShellUrls(entry.shells));
      }

      const survivingEntries = lruCache.getStats().entries;
      expect(survivingEntries).toBeLessThan(10);
      expect(survivingEntries).toBeGreaterThanOrEqual(2);
      const evictedCount = 10 - survivingEntries;
      // Evicted entries MUST already be completely revoked across ALL 4 shells
      for (let i = 0; i < evictedCount; i += 1) {
        for (const u of entryUrlSets[i]) {
          expect(tracker.active.has(u), `evicted entry ${i} URL leaked: ${u}`).toBe(false);
        }
      }
      // Surviving entries MUST remain active until dispose()
      let retainedCount = 0;
      for (let i = evictedCount; i < 10; i += 1) {
        retainedCount += entryUrlSets[i].length;
        for (const u of entryUrlSets[i]) {
          expect(tracker.active.has(u), `retained entry ${i} URL prematurely revoked: ${u}`).toBe(true);
        }
      }
      expect(lruCache.getStats().activeObjectUrls).toBe(retainedCount);
      expect(tracker.active.size).toBe(retainedCount);

      lruCache.dispose();
      expect(lruCache.getStats().activeObjectUrls).toBe(0);
      expect(tracker.active.size).toBe(0);
      expect(tracker.doubleRevokes).toEqual([]);
      expect(tracker.unknownRevokes).toEqual([]);

      // 3. End-to-end SoftGlassEngine in blob-url mode with 4-shell surface
      const engine = createSoftGlassEngine(document, {
        sdfMapMode: 'blob-url',
        maxCacheEntries: 64,
      });
      const el = document.createElement('div');
      mockRect(el, { top: 40, left: 40, width: 420, height: 320 });
      document.body.appendChild(el);
      const handle = engine.attachSurface(el, {
        preset: 'soft-glass-default',
        viewportCulling: false,
      });
      const diag = handle.getDiagnostics();
      expect(diag.sdfMapMode).toBe('blob-url');
      expect(engine.getCacheStats().activeObjectUrls).toBeGreaterThan(0);
      expect(tracker.active.size).toBe(engine.getCacheStats().activeObjectUrls);

      const filter = document.getElementById(diag.filterId)!;
      const gpm4Imgs = filter.querySelectorAll('feImage[result="gpm_4"], feImage[result^="gpm_4_t"]');
      expect(gpm4Imgs.length).toBeGreaterThanOrEqual(1);
      for (const img of Array.from(gpm4Imgs)) {
        const href = img.getAttribute('href') ?? img.getAttribute('xlink:href');
        expect(href?.startsWith('blob:')).toBe(true);
      }

      engine.dispose();
      expect(engine.getCacheStats().activeObjectUrls).toBe(0);
      expect(tracker.active.size).toBe(0);
      expect(tracker.doubleRevokes).toEqual([]);
      expect(tracker.unknownRevokes).toEqual([]);
      expect(recorder.getImageDataCalls()).toBe(0);
    } finally {
      tracker.restore();
      recorder.restore();
    }
  });
});

describe('Adversarial: Analytical WebGL2 Rect SDF (uShapeKind=3), 1:1 3-Tile Edge Masks, Open-Outer-Edge Region A Optics & Cache Isolation', () => {
  let restoreWebGL: (() => void) | null = null;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    setViewportSize(1870, 1032);
  });

  afterEach(() => {
    while (getSharedSoftGlassRefCount(document) > 0) {
      releaseSharedSoftGlassEngine(document);
    }
    clearSoftGlassModuleCaches();
    restoreWebGL?.();
    restoreWebGL = null;
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  function sampleTilesAlpha(
    byUrl: Map<string, RecordedCanvasFrame>,
    tiles: readonly SdfMaskTileResult[] | undefined,
    fallbackUrl: string,
    surfaceW: number,
    surfaceH: number,
    sx: number,
    sy: number
  ): number {
    const list: readonly SdfMaskTileResult[] =
      tiles && tiles.length > 0
        ? tiles
        : [{ url: fallbackUrl, x: 0, y: 0, width: surfaceW, height: surfaceH }];
    let total = 0;
    for (const t of list) {
      if (sx >= t.x && sx < t.x + t.width && sy >= t.y && sy < t.y + t.height) {
        const frame = byUrl.get(t.url);
        if (!frame || frame.width <= 0 || frame.height <= 0) continue;
        const u = Math.max(0, Math.min(0.999999, (sx - t.x) / Math.max(1e-6, t.width)));
        const v = Math.max(0, Math.min(0.999999, (sy - t.y) / Math.max(1e-6, t.height)));
        const px = Math.min(frame.width - 1, Math.floor(u * frame.width));
        const py = Math.min(frame.height - 1, Math.floor(v * frame.height));
        total += frame.data[(py * frame.width + px) * 4 + 3] ?? 0;
      }
    }
    return Math.min(255, total);
  }

  function sampleTapsMaxAlpha(
    byUrl: Map<string, RecordedCanvasFrame>,
    taps: ReadonlyArray<{ url: string; qx: number; qy: number; qw: number; qh: number }>,
    sx: number,
    sy: number
  ): number {
    let best = 0;
    for (const tap of taps) {
      if (sx >= tap.qx && sx < tap.qx + tap.qw && sy >= tap.qy && sy < tap.qy + tap.qh) {
        const frame = byUrl.get(tap.url);
        if (!frame || frame.width <= 0 || frame.height <= 0) continue;
        const u = Math.max(0, Math.min(0.999999, (sx - tap.qx) / Math.max(1e-6, tap.qw)));
        const v = Math.max(0, Math.min(0.999999, (sy - tap.qy) / Math.max(1e-6, tap.qh)));
        const px = Math.min(frame.width - 1, Math.floor(u * frame.width));
        const py = Math.min(frame.height - 1, Math.floor(v * frame.height));
        const a = frame.data[(py * frame.width + px) * 4 + 3] ?? 0;
        if (a > best) best = a;
      }
    }
    return best;
  }

  function assertTilesPairwiseDisjoint(
    tiles: ReadonlyArray<{ x: number; y: number; width: number; height: number }>,
    label: string
  ): void {
    for (let i = 0; i < tiles.length; i += 1) {
      const a = tiles[i];
      expect(a.width, `${label} tile[${i}] width > 0`).toBeGreaterThan(0);
      expect(a.height, `${label} tile[${i}] height > 0`).toBeGreaterThan(0);
      for (let j = i + 1; j < tiles.length; j += 1) {
        const b = tiles[j];
        const overlapW = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
        const overlapH = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
        expect(
          overlapW > 0.01 && overlapH > 0.01,
          `${label} tiles[${i}] & [${j}] must be disjoint (overlap ${overlapW.toFixed(3)}x${overlapH.toFixed(3)})`
        ).toBe(false);
      }
    }
  }

  function collectAllUniqueMaskUrls(
    tiles: readonly SdfMaskTileResult[] | undefined,
    fallbackUrl: string
  ): string[] {
    const out = new Set<string>();
    if (fallbackUrl) out.add(fallbackUrl);
    if (tiles) {
      for (const t of tiles) {
        if (t.url) out.add(t.url);
      }
    }
    return Array.from(out);
  }

  it('1. binds analytical WebGL2 rect SDF (uShapeKind=3), uOpenEdges, and uCollimation without 512px normal uploads, falls back cleanly on >4 excludeRects, and preserves occlusion & 0 FPS sleep', () => {
    const origRaf = globalThis.requestAnimationFrame;
    const origCaf = globalThis.cancelAnimationFrame;
    let nextRafId = 1;
    let simNow = 2000;
    const rafCallbacks = new Map<number, FrameRequestCallback>();
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafCallbacks.set(id, cb);
      return id;
    }) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = ((id: number) => {
      rafCallbacks.delete(id);
    }) as typeof cancelAnimationFrame;
    const flushRaf = (maxSteps = 60, stepMs = 40): number => {
      let ran = 0;
      while (ran < maxSteps && rafCallbacks.size > 0) {
        simNow += stepMs;
        const batch = Array.from(rafCallbacks.entries());
        rafCallbacks.clear();
        for (const [, cb] of batch) cb(simNow);
        ran += 1;
      }
      return ran;
    };

    const recorded: RecordedUniformCalls = {
      collimationByShapeKind: [],
      renderRoles: [],
      scissorClearCount: 0,
      draws: [],
      shaderSources: [],
      texUploads: [],
    };
    restoreWebGL = installMockWebGL2(recorded);

    const engine = createSoftGlassEngine(document);
    try {
      // 1. Closed 960x80 Prompt Composer with 0, 1, and 4 excludeRects -> analytical uShapeKind=3, uCollimation=0.8, ZERO 512px normal upload
      const composer = document.createElement('div');
      composer.style.position = 'relative';
      composer.style.zIndex = '10';
      mockRect(composer, { top: 880, left: 455, width: 960, height: 80 });
      document.body.appendChild(composer);

      const hComposer = engine.attachSurface(composer, {
        shape: { kind: 'rect' },
        params: { cornerRadius: 20, squircleExponent: 2.0 },
        viewportCulling: false,
      });

      const makeExcludes = (n: number) =>
        Array.from({ length: n }, (_, i) => ({
          x: 20 + i * 30,
          y: 10,
          width: 20,
          height: 20,
          radius: 4,
        }));

      for (const excludeCount of [0, 1, 4]) {
        hComposer.setOptions({ excludeRects: makeExcludes(excludeCount) });
        recorded.draws!.length = 0;
        recorded.texUploads!.length = 0;
        engine.setPointLightCursor(500, 900, true, true);

        const rimDraws = recorded.draws!.filter(
          (d) => d.renderRole === 0 && d.quadRect[0] === 455
        );
        expect(rimDraws.length, `composer exclude=${excludeCount} rim draw`).toBe(1);
        expect(rimDraws[0].shapeKind, `composer exclude=${excludeCount} uShapeKind=3`).toBe(3);
        expect(rimDraws[0].openEdges, `composer exclude=${excludeCount} uOpenEdges`).toEqual([
          0, 0, 0, 0,
        ]);
        expect(rimDraws[0].collimation, `composer exclude=${excludeCount} uCollimation=0.8`).toBeCloseTo(
          0.8,
          5
        );

        // Must NEVER upload a 512px uNormalTex normal map (only 256x16 LUT or 1x1 placeholder allowed)
        const normalUploads = recorded.texUploads!.filter(
          (t) => t.width === 512 || (t.width > 1 && t.height > 1 && !(t.width === 256 && t.height === 16))
        );
        expect(
          normalUploads,
          `composer exclude=${excludeCount} must not upload 512px normal map`
        ).toEqual([]);
      }

      // Fragment shader source verification
      const fragSources = recorded.shaderSources!.filter((s) => s.includes('uOpenEdges'));
      expect(fragSources.length, 'fragment shader must declare uOpenEdges').toBeGreaterThanOrEqual(1);
      const fragSrc = fragSources[0];
      expect(fragSrc).toMatch(/uniform\s+vec4\s+uOpenEdges\s*;/);
      expect(fragSrc).toContain('evalOpenRectSdf');
      expect(fragSrc).toMatch(/uShapeKind\s*==\s*1[\s\S]*evalHollowRectSdf[\s\S]*uShapeKind\s*==\s*2[\s\S]*evalLPanelSdf[\s\S]*else[\s\S]*evalOpenRectSdf\s*\([\s\S]*uOpenEdges/);
      // Ensure l-panel SDF uses uOpenEdges
      expect(fragSrc).toMatch(/SdfRes\s+evalLPanelSdf[\s\S]*uOpenEdges/);

      // Explicit all-false openEdges still preserves uCollimation = 0.8 and uOpenEdges = [0,0,0,0]
      hComposer.setOptions({
        shape: { kind: 'rect', openEdges: { top: false, right: false, bottom: false, left: false } },
        excludeRects: [],
      });
      recorded.draws!.length = 0;
      engine.setPointLightCursor(510, 900, true, true);
      const explicitClosedDraw = recorded.draws!.find(
        (d) => d.renderRole === 0 && d.quadRect[0] === 455
      )!;
      expect(explicitClosedDraw.shapeKind).toBe(3);
      expect(explicitClosedDraw.openEdges).toEqual([0, 0, 0, 0]);
      expect(explicitClosedDraw.collimation).toBeCloseTo(0.8, 5);

      // 2. Fallback to uShapeKind=0 (texture normal map) when > 4 excludeRects without throwing
      recorded.draws!.length = 0;
      recorded.texUploads!.length = 0;
      hComposer.setOptions({
        shape: { kind: 'rect' },
        excludeRects: makeExcludes(5),
      });
      expect(() => engine.setPointLightCursor(520, 900, true, true)).not.toThrow();
      const fallbackDraw = recorded.draws!.find(
        (d) => d.renderRole === 0 && d.quadRect[0] === 455
      )!;
      expect(fallbackDraw.shapeKind, '>4 excludeRects must fall back to uShapeKind=0').toBe(0);
      const fallbackNormalUploads = recorded.texUploads!.filter(
        (t) => t.width === 512 && t.height === 80
      );
      expect(
        fallbackNormalUploads.length,
        `>4 excludeRects fallback should upload 512x80 uNormalTex (got ${JSON.stringify(recorded.texUploads)})`
      ).toBeGreaterThanOrEqual(1);

      // Restore composer to <=4 excludeRects
      hComposer.setOptions({ excludeRects: [] });

      // 3. Open-edge rects: collapsed topbar, sidebar-only, single-open-edge -> uShapeKind=3, exact uOpenEdges, uCollimation=0.0
      const openRectEl = document.createElement('div');
      openRectEl.style.position = 'fixed';
      openRectEl.style.zIndex = '5';
      mockRect(openRectEl, { top: 0, left: 0, width: 1870, height: 46 });
      document.body.appendChild(openRectEl);

      const hOpenRect = engine.attachSurface(openRectEl, {
        shape: { kind: 'rect', openEdges: { top: true, right: true, left: true } },
        params: { cornerRadius: 0, squircleExponent: 2.0 },
        viewportCulling: false,
      });

      const openRectCases: Array<{
        label: string;
        rect: { top: number; left: number; width: number; height: number };
        openEdges: SoftGlassOpenEdges;
        expectedVec4: [number, number, number, number];
      }> = [
        {
          label: 'collapsed-topbar',
          rect: { top: 0, left: 0, width: 1870, height: 46 },
          openEdges: { top: true, right: true, left: true },
          expectedVec4: [1, 1, 0, 1],
        },
        {
          label: 'sidebar-only',
          rect: { top: 0, left: 0, width: 257, height: 1032 },
          openEdges: { top: true, bottom: true, left: true },
          expectedVec4: [1, 0, 1, 1],
        },
        {
          label: 'partial-right-bottom',
          rect: { top: 200, left: 300, width: 400, height: 120 },
          openEdges: { right: true, bottom: true },
          expectedVec4: [0, 1, 1, 0],
        },
      ];

      for (const tc of openRectCases) {
        mockRect(openRectEl, tc.rect);
        hOpenRect.setOptions({ shape: { kind: 'rect', openEdges: tc.openEdges } });
        hOpenRect.refresh();
        recorded.draws!.length = 0;
        recorded.texUploads!.length = 0;
        engine.setPointLightCursor(tc.rect.left + 80, tc.rect.top + 20, true, true);

        const draw = recorded.draws!.find(
          (d) => d.renderRole === 0 && d.quadRect[0] === tc.rect.left && d.quadRect[2] === tc.rect.width
        );
        expect(draw, `${tc.label} rim draw`).toBeDefined();
        expect(draw!.shapeKind, `${tc.label} uShapeKind=3`).toBe(3);
        expect(draw!.openEdges, `${tc.label} uOpenEdges`).toEqual(tc.expectedVec4);
        expect(draw!.collimation, `${tc.label} unified uCollimation=0.8`).toBeCloseTo(0.8, 5);

        const normalUploads = recorded.texUploads!.filter(
          (t) => t.width === 512 || (t.width > 1 && t.height > 1 && !(t.width === 256 && t.height === 16))
        );
        expect(normalUploads, `${tc.label} must not upload uNormalTex`).toEqual([]);
      }
      hOpenRect.dispose();
      openRectEl.remove();

      // 4. Open-edge l-panel (Region A all 4 outer edges open + partial) -> uShapeKind=2, uOpenEdges, unified uCollimation=0.8
      const regionAEl = document.createElement('div');
      regionAEl.style.position = 'fixed';
      regionAEl.style.zIndex = '-1';
      mockRect(regionAEl, { top: 0, left: 0, width: 1870, height: 1032 });
      document.body.appendChild(regionAEl);

      const hRegionA = engine.attachSurface(regionAEl, {
        shape: {
          kind: 'l-panel',
          orientation: 'top-left',
          armWidth: 257,
          armHeight: 46,
          innerCornerRadius: 12,
          openEdges: { top: true, right: true, bottom: true, left: true },
        },
        params: { cornerRadius: 0, squircleExponent: 2.0 },
        skipFilterSdfClip: true,
        viewportCulling: false,
      });

      // Floating upper open-edge rect overlapping Region A to verify uRenderRole=2 SDF occlusion!
      const floatingOverlay = document.createElement('div');
      floatingOverlay.style.position = 'fixed';
      floatingOverlay.style.zIndex = '20';
      mockRect(floatingOverlay, { top: 0, left: 100, width: 320, height: 240 });
      document.body.appendChild(floatingOverlay);
      const hFloat = engine.attachSurface(floatingOverlay, {
        shape: { kind: 'rect', openEdges: { top: true } },
        params: { cornerRadius: 16, squircleExponent: 2.0 },
        viewportCulling: false,
      });

      recorded.draws!.length = 0;
      recorded.texUploads!.length = 0;
      engine.setPointLightCursor(240, 60, true, true);

      const regionADraw = recorded.draws!.find(
        (d) => d.renderRole === 0 && d.quadRect[2] === 1870 && d.quadRect[3] === 1032
      );
      expect(regionADraw, 'Region A open-edge l-panel rim draw').toBeDefined();
      expect(regionADraw!.shapeKind).toBe(2);
      expect(regionADraw!.openEdges).toEqual([1, 1, 1, 1]);
      expect(regionADraw!.collimation).toBeCloseTo(0.8, 5);

      // uRenderRole === 2 SDF occlusion pass emitted for floatingOverlay over Region A with exact shapeKind=3 & uOpenEdges
      const occlusionDraws = recorded.draws!.filter(
        (d) => d.renderRole === 2 && d.quadRect[0] === 100 && d.quadRect[2] === 320
      );
      expect(occlusionDraws.length, 'open-edge floating surface must emit uRenderRole=2 occlusion').toBeGreaterThanOrEqual(1);
      for (const occ of occlusionDraws) {
        expect(occ.shapeKind).toBe(3);
        expect(occ.openEdges).toEqual([1, 0, 0, 0]);
      }

      // Partial openEdges on l-panel -> exact vec4 binding
      hRegionA.setOptions({
        shape: {
          kind: 'l-panel',
          orientation: 'top-left',
          armWidth: 257,
          armHeight: 46,
          innerCornerRadius: 12,
          openEdges: { top: true, left: true },
        },
      });
      recorded.draws!.length = 0;
      engine.setPointLightCursor(240, 60, true, true);
      const partialLDraw = recorded.draws!.find(
        (d) => d.renderRole === 0 && d.quadRect[2] === 1870 && d.quadRect[3] === 1032
      )!;
      expect(partialLDraw.shapeKind).toBe(2);
      expect(partialLDraw.openEdges).toEqual([1, 0, 0, 1]);
      expect(partialLDraw.collimation).toBeCloseTo(0.8, 5);

      // 5. 0 FPS idle sleep preserved with open-edge surfaces active
      const pm = new Event('pointermove', { bubbles: true }) as PointerEvent;
      Object.defineProperty(pm, 'clientX', { value: 260 });
      Object.defineProperty(pm, 'clientY', { value: 90 });
      document.dispatchEvent(pm);
      expect(rafCallbacks.size).toBeGreaterThan(0);
      const stepsToSettle = flushRaf(60, 40);
      expect(stepsToSettle).toBeLessThan(60);
      expect(rafCallbacks.size).toBe(0);
      expect(engine.getPointLightStats().active).toBe(false);
      expect(engine.getPointLightStats().fps).toBe(0);

      document.documentElement.dispatchEvent(new Event('pointerleave', { bubbles: false }));
      const stepsToLeave = flushRaf(60, 40);
      expect(stepsToLeave).toBeLessThan(60);
      expect(rafCallbacks.size).toBe(0);
      expect(engine.getPointLightStats().active).toBe(false);
      expect(engine.getPointLightStats().fps).toBe(0);

      hFloat.dispose();
      hRegionA.dispose();
      hComposer.dispose();
    } finally {
      engine.dispose();
      rafCallbacks.clear();
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCaf;
    }
  });

  it('2. decomposes wide/tall rect masks into strictly disjoint 1:1 3-tile SVG chains with smooth bead-free circular corners, zero outside corner spike, and 100% blob-url revocation', () => {
    const recorder = installCanvas2DRecorder('rect-3tile');
    const { byUrl } = recorder;
    const cache = new SdfMapCache(document, 'data-url', 128);
    const engine = createSoftGlassEngine(document);

    try {
      const rectSurfaces = [
        // Under Parametric Invariant-Tile layout, rect-2d (both axes >= 2*cap + 2) emits 8 perimeter tiles,
        // while narrow single-axis surfaces (one axis < 2*cap + 2) emit 3 1D tiles (rect-1d-x / rect-1d-y).
        { name: 'composer-960x80', width: 960, height: 80, cornerRadius: 20, axis: 'perimeter' as const },
        { name: 'bubble-766x40', width: 766, height: 40, cornerRadius: 20, axis: 'horizontal' as const },
        { name: 'narrow-strip-40x600', width: 40, height: 600, cornerRadius: 20, axis: 'vertical' as const },
        { name: 'tall-rail-240x800', width: 240, height: 800, cornerRadius: 16, axis: 'perimeter' as const },
        { name: 'frac-bubble-318.38x40', width: 318.38, height: 40, cornerRadius: 20, axis: 'horizontal' as const },
        { name: 'frac-composer-959.6x80.4', width: 959.6, height: 80.4, cornerRadius: 20, axis: 'perimeter' as const },
        { name: 'console-340x800', width: 340, height: 800, cornerRadius: 16, axis: 'perimeter' as const },
      ];

      const surfaceTileViolations: string[] = [];

      for (const tc of rectSurfaces) {
        const el = document.createElement('div');
        mockRect(el, { top: 20, left: 20, width: tc.width, height: tc.height });
        document.body.appendChild(el);

        const handle = engine.attachSurface(el, {
          shape: { kind: 'rect' },
          params: { cornerRadius: tc.cornerRadius, squircleExponent: 2.0 },
          sizeQuantization: 4,
          viewportCulling: false,
          label: tc.name,
        });
        const diag = handle.getDiagnostics();
        const filter = document.getElementById(diag.filterId)!;
        expect(filter, `${tc.name} filter`).not.toBeNull();
        assertValidSvgFilterGraph(filter, tc.name);

        // Identify all mask layers present in the filter: b_rim_mask, b_spec_mask, and every gpm_1..K
        const gpmResults = Array.from(filter.children)
          .map((n) => n.getAttribute('result') ?? '')
          .filter((r) => /^gpm_\d+$/.test(r));
        expect(gpmResults.length, `${tc.name} has gpm_1..K`).toBeGreaterThanOrEqual(1);

        const maskSpecs: Array<{ name: string; maxDim: number }> = [
          { name: 'b_rim_mask', maxDim: 300 },
          { name: 'b_spec_mask', maxDim: 256 },
          ...gpmResults.map((name) => ({ name, maxDim: 256 })),
        ];

        for (const ms of maskSpecs) {
          const tileImgs = Array.from(filter.querySelectorAll(`feImage[result^="${ms.name}_t"]`));
          const singleImg = filter.querySelector(`feImage[result="${ms.name}"]`);
          const mergeEl = filter.querySelector(`feComposite[result="${ms.name}"]`);

          const expectedTiles = tc.axis === 'perimeter' ? 8 : 3;
          if (tileImgs.length !== expectedTiles) {
            const singleHref = singleImg?.getAttribute('href') ?? '';
            const sf = byUrl.get(singleHref);
            surfaceTileViolations.push(
              `${tc.name} ${ms.name}: expected ${expectedTiles} tiles, got ${tileImgs.length} (single=${singleImg ? `${sf?.width}x${sf?.height}` : 'none'})`
            );
            continue;
          }

          expect(mergeEl, `${tc.name} ${ms.name} arithmetic merge`).not.toBeNull();
          expect(mergeEl!.getAttribute('operator')).toBe('arithmetic');
          expect(mergeEl!.getAttribute('k1')).toBe('0');
          expect(mergeEl!.getAttribute('k2')).toBe('1');
          expect(mergeEl!.getAttribute('k3')).toBe('1');
          expect(mergeEl!.getAttribute('k4')).toBe('0');

          // Also verify intermediate arithmetic composite for 3-tile chain
          const intermediateMerges = Array.from(
            filter.querySelectorAll(`feComposite[result^="${ms.name}_m"]`)
          );
          for (const im of intermediateMerges) {
            expect(im.getAttribute('operator')).toBe('arithmetic');
            expect(im.getAttribute('k1')).toBe('0');
            expect(im.getAttribute('k2')).toBe('1');
            expect(im.getAttribute('k3')).toBe('1');
            expect(im.getAttribute('k4')).toBe('0');
          }

          const boxes = tileImgs.map((img) => ({
            x: Number(img.getAttribute('x')),
            y: Number(img.getAttribute('y')),
            width: Number(img.getAttribute('width')),
            height: Number(img.getAttribute('height')),
            href: img.getAttribute('href') ?? img.getAttribute('xlink:href') ?? '',
          }));
          assertTilesPairwiseDisjoint(boxes, `${tc.name}:${ms.name}`);

          const qW = diag.quantizedWidth;
          const qH = diag.quantizedHeight;
          const scaleX = tc.width / qW;
          const scaleY = tc.height / qH;

          const frames = boxes.map((b, idx) => {
            const f = byUrl.get(b.href);
            expect(f, `${tc.name} ${ms.name} tile[${idx}] frame`).toBeDefined();
            expect(f!.width, `${tc.name} ${ms.name} tile[${idx}] w <= ${ms.maxDim}`).toBeLessThanOrEqual(
              ms.maxDim
            );
            expect(f!.height, `${tc.name} ${ms.name} tile[${idx}] h <= ${ms.maxDim}`).toBeLessThanOrEqual(
              ms.maxDim
            );
            return f!;
          });

          if (tc.axis === 'horizontal') {
            // Exact contiguous horizontal partition [0, exactW] x [0, exactH] with <= 0.01px tolerance
            expect(boxes[0].x).toBeCloseTo(0, 2);
            expect(Math.abs(boxes[0].x + boxes[0].width - boxes[1].x)).toBeLessThanOrEqual(0.01);
            expect(Math.abs(boxes[1].x + boxes[1].width - boxes[2].x)).toBeLessThanOrEqual(0.01);
            expect(Math.abs(boxes[2].x + boxes[2].width - tc.width)).toBeLessThanOrEqual(0.01);
            for (let i = 0; i < 3; i += 1) {
              expect(boxes[i].y).toBeCloseTo(0, 2);
              expect(Math.abs(boxes[i].height - tc.height)).toBeLessThanOrEqual(0.01);
            }
            // Caps are 1:1 in quantized space; center strip is 2 x qH
            expect(frames[0].width).toBe(Math.round(boxes[0].width / scaleX));
            expect(frames[0].height).toBe(qH);
            expect([frames[1].width, frames[1].height]).toEqual([2, qH]);
            expect(frames[2].width).toBe(Math.round(boxes[2].width / scaleX));
            expect(frames[2].height).toBe(qH);
          } else if (tc.axis === 'vertical') {
            // Exact contiguous vertical partition [0, exactW] x [0, exactH] with <= 0.01px tolerance
            expect(boxes[0].y).toBeCloseTo(0, 2);
            expect(Math.abs(boxes[0].y + boxes[0].height - boxes[1].y)).toBeLessThanOrEqual(0.01);
            expect(Math.abs(boxes[1].y + boxes[1].height - boxes[2].y)).toBeLessThanOrEqual(0.01);
            expect(Math.abs(boxes[2].y + boxes[2].height - tc.height)).toBeLessThanOrEqual(0.01);
            for (let i = 0; i < 3; i += 1) {
              expect(boxes[i].x).toBeCloseTo(0, 2);
              expect(Math.abs(boxes[i].width - tc.width)).toBeLessThanOrEqual(0.01);
            }
            // Caps are 1:1 in quantized space; center strip is qW x 2
            expect(frames[0].width).toBe(qW);
            expect(frames[0].height).toBe(Math.round(boxes[0].height / scaleY));
            expect([frames[1].width, frames[1].height]).toEqual([qW, 2]);
            expect(frames[2].width).toBe(qW);
            expect(frames[2].height).toBe(Math.round(boxes[2].height / scaleY));
          } else {
            // 8-tile 1:1 perimeter ring (4 corner caps + 2 horiz 2xH strips + 2 vert Wx2 strips)
            let minX = Infinity;
            let minY = Infinity;
            let maxX = -Infinity;
            let maxY = -Infinity;
            let cornerCaps = 0;
            let horizStrips = 0;
            let vertStrips = 0;
            for (let i = 0; i < boxes.length; i += 1) {
              const b = boxes[i];
              const f = frames[i];
              minX = Math.min(minX, b.x);
              minY = Math.min(minY, b.y);
              maxX = Math.max(maxX, b.x + b.width);
              maxY = Math.max(maxY, b.y + b.height);
              const qTileW = Math.round(b.width / scaleX);
              const qTileH = Math.round(b.height / scaleY);
              if (f.width === 2 && qTileW > 4) {
                horizStrips += 1;
                expect(f.height).toBe(qTileH);
              } else if (f.height === 2 && qTileH > 4) {
                vertStrips += 1;
                expect(f.width).toBe(qTileW);
              } else {
                cornerCaps += 1;
                expect(f.width).toBe(qTileW);
                expect(f.height).toBe(qTileH);
              }
            }
            expect(minX).toBeCloseTo(0, 2);
            expect(minY).toBeCloseTo(0, 2);
            expect(maxX).toBeCloseTo(tc.width, 2);
            expect(maxY).toBeCloseTo(tc.height, 2);
            expect(cornerCaps).toBe(4);
            expect(horizStrips).toBe(2);
            expect(vertStrips).toBe(2);
          }
        }
      }

      // Curved corner smoothness on 960x80 Prompt Composer (r=20, squircleExponent=2.0, dilateOuterEdge=false)
      for (const bias of [0, SOFT_GLASS_BASE_OPTICS.rimDirectionalBias]) {
        const rimRes = cache.getRimMask({
          width: 960,
          height: 80,
          cornerRadius: 20,
          squircleExponent: 2.0,
          rimWidth: SOFT_GLASS_BASE_OPTICS.rimWidth,
          rimInnerHaloWidth: SOFT_GLASS_BASE_OPTICS.rimInnerHaloWidth,
          rimDirectionalAngle: SOFT_GLASS_BASE_OPTICS.rimDirectionalAngle,
          rimDirectionalBias: bias,
          dilateOuterEdge: false,
          shape: { kind: 'rect' },
        });
        expect(rimRes.tiles).toBeDefined();
        expect(rimRes.tiles!.length).toBe(3);
        const leftTile = rimRes.tiles![0];
        const leftCap = byUrl.get(leftTile.url)!;
        expect(leftCap.width).toBe(Math.round(leftTile.width));
        expect(leftCap.height).toBe(80);

        // Sample along the 90-deg circular corner arc at peak rim depth ~1.03px inward (radius = 18.97)
        const arcAlphas: number[] = [];
        const samples = 19;
        for (let i = 0; i <= samples; i += 1) {
          const theta = Math.PI + (i / samples) * (Math.PI * 0.5);
          const sx = 20 + 18.97 * Math.cos(theta);
          const sy = 20 + 18.97 * Math.sin(theta);
          const px = Math.max(0, Math.min(leftCap.width - 1, Math.floor(sx)));
          const py = Math.max(0, Math.min(leftCap.height - 1, Math.floor(sy)));
          // Sample 2x2 neighborhood max around the analytical 1.03px peak to account for pixel grid alignment
          let peak = 0;
          for (let dy = -1; dy <= 1; dy += 1) {
            for (let dx = -1; dx <= 1; dx += 1) {
              const nx = Math.max(0, Math.min(leftCap.width - 1, px + dx));
              const ny = Math.max(0, Math.min(leftCap.height - 1, py + dy));
              const distFromCenter = Math.hypot(nx + 0.5 - 20, ny + 0.5 - 20);
              if (distFromCenter <= 20) {
                peak = Math.max(peak, leftCap.data[(ny * leftCap.width + nx) * 4 + 3]);
              }
            }
          }
          arcAlphas.push(peak);
          expect(peak, `composer bias=${bias} arc[${i}] non-zero smooth rim`).toBeGreaterThanOrEqual(
            120
          );
        }

        // Smoothness: isotropic bias=0 must have minimal bead oscillation along the 90-deg arc
        if (bias === 0) {
          const minArc = Math.min(...arcAlphas);
          const maxArc = Math.max(...arcAlphas);
          expect(maxArc - minArc, '1:1 isotropic circular corner arc must not bead').toBeLessThanOrEqual(
            35
          );
        }

        // Strict 0 alpha strictly outside the circular r=20 corner (zero vertical protrusion spike at (1,1) & outside arc)
        for (let py = 0; py < 20; py += 1) {
          for (let px = 0; px < 20; px += 1) {
            const distOutside = Math.hypot(20 - (px + 0.5), 20 - (py + 0.5)) - 20;
            const a = leftCap.data[(py * leftCap.width + px) * 4 + 3];
            if (distOutside > 1.5) {
              expect(
                a,
                `composer bias=${bias} strictly outside circular corner (${px},${py}, d=+${distOutside.toFixed(2)}) must be 0`
              ).toBe(0);
            } else if (distOutside > 0.5) {
              // Sub-1.5px analytical Gaussian AA tail decays smoothly without vertical extrusion spikes
              expect(
                a,
                `composer bias=${bias} near-outside AA tail (${px},${py}, d=+${distOutside.toFixed(2)}) must have zero spike`
              ).toBeLessThanOrEqual(20);
            }
          }
        }
        // Explicitly assert (1, 1) outside arc is strictly 0
        expect(leftCap.data[(1 * leftCap.width + 1) * 4 + 3]).toBe(0);
      }

      // Blob-URL mode: 100% of multi-tile Object URLs tracked & revoked across LRU eviction and dispose()
      const tracker = installBlobUrlTracker();
      const blobCache = new SdfMapCache(document, 'blob-url', 8);
      const blobEngine = createSoftGlassEngine(document, { sdfMapMode: 'blob-url', maxCacheEntries: 8 });
      try {
        const createdEntryUrls: string[][] = [];
        for (let i = 0; i < 12; i += 1) {
          const w = 640 + i * 24;
          const rim = blobCache.getRimMask({
            width: w,
            height: 80,
            cornerRadius: 20,
            squircleExponent: 2.0,
            rimWidth: SOFT_GLASS_BASE_OPTICS.rimWidth,
            rimInnerHaloWidth: SOFT_GLASS_BASE_OPTICS.rimInnerHaloWidth,
            rimDirectionalAngle: SOFT_GLASS_BASE_OPTICS.rimDirectionalAngle,
            rimDirectionalBias: SOFT_GLASS_BASE_OPTICS.rimDirectionalBias,
            shape: { kind: 'rect' },
          });
          expect(rim.tiles).toHaveLength(3);
          const urls = collectAllUniqueMaskUrls(rim.tiles, rim.url);
          expect(urls.length).toBe(3);
          for (const u of urls) expect(u.startsWith('blob:')).toBe(true);
          createdEntryUrls.push(urls);
        }

        const surviving = blobCache.getStats().entries;
        const evicted = 12 - surviving;
        expect(evicted).toBeGreaterThan(0);
        for (let i = 0; i < evicted; i += 1) {
          for (const u of createdEntryUrls[i]) {
            expect(tracker.active.has(u), `evicted multi-tile URL ${u} leaked`).toBe(false);
          }
        }
        for (let i = evicted; i < 12; i += 1) {
          for (const u of createdEntryUrls[i]) {
            expect(tracker.active.has(u), `retained multi-tile URL ${u} prematurely revoked`).toBe(true);
          }
        }
        expect(blobCache.getStats().activeObjectUrls).toBe(tracker.active.size);

        // Also test multi-tile GPU refraction postMaskTiles + open-edge Region A in blob-url mode
        const gpuBlob = blobCache.getGpuRefractionMaps({
          width: 960,
          height: 80,
          guardPad: 24,
          cornerRadius: 20,
          squircleExponent: 2.0,
          bevelWidth: SOFT_GLASS_BASE_OPTICS.bevelWidth,
          effectiveScale: SOFT_GLASS_BASE_OPTICS.refractionStrength,
          chromaticDispersion: SOFT_GLASS_BASE_OPTICS.chromaticDispersion,
          shape: { kind: 'rect' },
        });
        for (const shell of gpuBlob.shells) {
          expect(shell.postMaskTiles).toHaveLength(3);
          for (const tile of shell.postMaskTiles!) {
            expect(tile.url.startsWith('blob:')).toBe(true);
            expect(tracker.active.has(tile.url)).toBe(true);
          }
        }
        expect(blobCache.getStats().activeObjectUrls).toBe(tracker.active.size);

        blobCache.dispose();
        expect(blobCache.getStats().activeObjectUrls).toBe(0);
        expect(tracker.active.size).toBe(0);

        // End-to-end SoftGlassEngine with 960x80 Composer & open-edge Region A in blob-url mode
        const cEl = document.createElement('div');
        mockRect(cEl, { top: 880, left: 455, width: 960, height: 80 });
        const rEl = document.createElement('div');
        mockRect(rEl, { top: 0, left: 0, width: 1870, height: 1032 });
        document.body.append(rEl, cEl);
        blobEngine.attachSurface(cEl, {
          shape: { kind: 'rect' },
          params: { cornerRadius: 20, squircleExponent: 2.0 },
          viewportCulling: false,
        });
        blobEngine.attachSurface(rEl, {
          shape: {
            kind: 'l-panel',
            orientation: 'top-left',
            armWidth: 257,
            armHeight: 46,
            innerCornerRadius: 12,
            openEdges: { top: true, right: true, bottom: true, left: true },
          },
          params: { cornerRadius: 0, squircleExponent: 2.0 },
          skipFilterSdfClip: true,
          viewportCulling: false,
        });
        expect(blobEngine.getCacheStats().activeObjectUrls).toBeGreaterThan(0);
        expect(tracker.active.size).toBe(blobEngine.getCacheStats().activeObjectUrls);

        blobEngine.dispose();
        expect(blobEngine.getCacheStats().activeObjectUrls).toBe(0);
        expect(tracker.active.size).toBe(0);
        expect(tracker.doubleRevokes).toEqual([]);
        expect(tracker.unknownRevokes).toEqual([]);
      } finally {
        blobEngine.dispose();
        blobCache.dispose();
        tracker.restore();
      }

      expect(recorder.getImageDataCalls()).toBe(0);
      expect(
        surfaceTileViolations,
        'every wide/tall rect surface (including 340x800 Console) must emit 3 disjoint 1:1 tiles'
      ).toEqual([]);
    } finally {
      engine.dispose();
      cache.dispose();
      recorder.restore();
    }
  });

  it('3. evaluates C1-continuous openEdges analytical SDF across all 4 l-panel orientations, collapsed topbar, and sidebar-only rect with deep negative outer window borders', () => {
    // resolveOpenEdges contract
    const closed: ResolvedOpenEdges = resolveOpenEdges({ kind: 'rect' });
    expect(closed).toEqual({
      top: false,
      right: false,
      bottom: false,
      left: false,
      any: false,
      allOuter: false,
    });
    expect(resolveOpenEdges(undefined)).toEqual(closed);
    expect(resolveOpenEdges({ kind: 'hollow-rect', inset: 20 })).toEqual(closed);
    expect(
      resolveOpenEdges({
        kind: 'l-panel',
        orientation: 'top-left',
        armWidth: 257,
        armHeight: 46,
        openEdges: { top: true, right: true, bottom: true, left: true },
      })
    ).toEqual({
      top: true,
      right: true,
      bottom: true,
      left: true,
      any: true,
      allOuter: true,
    });
    expect(
      resolveOpenEdges({ kind: 'rect', openEdges: { top: true, right: true, left: true } })
    ).toEqual({
      top: true,
      right: true,
      bottom: false,
      left: true,
      any: true,
      allOuter: false,
    });

    const W = 1870;
    const H = 1032;
    const armW = 257;
    const armH = 46;
    const rIn = 12;
    const bevel = SOFT_GLASS_BASE_OPTICS.bevelWidth; // 24

    // All 4 l-panel orientations with all 4 outer edges open
    const orientations: Array<{
      orientation: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
      vWallX: number;
      hWallY: number;
      vNx: number;
      hNy: number;
      filletCx: number;
      filletCy: number;
      vJunc: [number, number];
      hJunc: [number, number];
      vSample: [number, number];
      hSample: [number, number];
      notchSample: [number, number];
      outerBorders: Array<[string, number, number]>;
    }> = [
      {
        orientation: 'top-left',
        vWallX: armW,
        hWallY: armH,
        vNx: 1,
        hNy: 1,
        filletCx: armW + rIn,
        filletCy: armH + rIn,
        vJunc: [armW, armH + rIn],
        hJunc: [armW + rIn, armH],
        vSample: [armW - 1, 500],
        hSample: [900, armH - 1],
        notchSample: [800, 500],
        outerBorders: [
          ['left', 0.5, 500],
          ['top', 900, 0.5],
          ['bottom-arm', 100, H - 0.5],
          ['right-arm', W - 0.5, 10],
        ],
      },
      {
        orientation: 'top-right',
        vWallX: W - armW,
        hWallY: armH,
        vNx: -1,
        hNy: 1,
        filletCx: W - armW - rIn,
        filletCy: armH + rIn,
        vJunc: [W - armW, armH + rIn],
        hJunc: [W - armW - rIn, armH],
        vSample: [W - armW + 1, 500],
        hSample: [900, armH - 1],
        notchSample: [800, 500],
        outerBorders: [
          ['right', W - 0.5, 500],
          ['top', 900, 0.5],
          ['bottom-arm', W - 100, H - 0.5],
          ['left-arm', 0.5, 10],
        ],
      },
      {
        orientation: 'bottom-left',
        vWallX: armW,
        hWallY: H - armH,
        vNx: 1,
        hNy: -1,
        filletCx: armW + rIn,
        filletCy: H - armH - rIn,
        vJunc: [armW, H - armH - rIn],
        hJunc: [armW + rIn, H - armH],
        vSample: [armW - 1, 500],
        hSample: [900, H - armH + 1],
        notchSample: [800, 500],
        outerBorders: [
          ['left', 0.5, 500],
          ['bottom', 900, H - 0.5],
          ['top-arm', 100, 0.5],
          ['right-arm', W - 0.5, H - 10],
        ],
      },
      {
        orientation: 'bottom-right',
        vWallX: W - armW,
        hWallY: H - armH,
        vNx: -1,
        hNy: -1,
        filletCx: W - armW - rIn,
        filletCy: H - armH - rIn,
        vJunc: [W - armW, H - armH - rIn],
        hJunc: [W - armW - rIn, H - armH],
        vSample: [W - armW + 1, 500],
        hSample: [900, H - armH + 1],
        notchSample: [800, 500],
        outerBorders: [
          ['right', W - 0.5, 500],
          ['bottom', 900, H - 0.5],
          ['top-arm', W - 100, 0.5],
          ['left-arm', 0.5, H - 10],
        ],
      },
    ];

    for (const oc of orientations) {
      const shape: SoftGlassShape = {
        kind: 'l-panel',
        orientation: oc.orientation,
        armWidth: armW,
        armHeight: armH,
        innerCornerRadius: rIn,
        openEdges: { top: true, right: true, bottom: true, left: true },
      };

      // Inner vertical & horizontal wall edges: exact distance ≈ -1 and unit outward normal
      const sv = evaluateShapeSdf(oc.vSample[0], oc.vSample[1], W, H, 0, 2.0, shape);
      expect(sv.distance, `${oc.orientation} vWall dist`).toBeCloseTo(-1, 2);
      expect(sv.nx, `${oc.orientation} vWall nx`).toBeCloseTo(oc.vNx, 3);
      expect(sv.ny, `${oc.orientation} vWall ny`).toBeCloseTo(0, 3);

      const sh = evaluateShapeSdf(oc.hSample[0], oc.hSample[1], W, H, 0, 2.0, shape);
      expect(sh.distance, `${oc.orientation} hWall dist`).toBeCloseTo(-1, 2);
      expect(sh.nx, `${oc.orientation} hWall nx`).toBeCloseTo(0, 3);
      expect(sh.ny, `${oc.orientation} hWall ny`).toBeCloseTo(oc.hNy, 3);

      // Concave fillet 45-deg midpoint 1px inside glass
      const fMidX = oc.filletCx - oc.vNx * ((rIn + 1) * Math.SQRT1_2);
      const fMidY = oc.filletCy - oc.hNy * ((rIn + 1) * Math.SQRT1_2);
      const sf = evaluateShapeSdf(fMidX, fMidY, W, H, 0, 2.0, shape);
      expect(sf.distance, `${oc.orientation} fillet dist`).toBeCloseTo(-1, 2);
      expect(sf.nx, `${oc.orientation} fillet nx`).toBeCloseTo(oc.vNx * Math.SQRT1_2, 2);
      expect(sf.ny, `${oc.orientation} fillet ny`).toBeCloseTo(oc.hNy * Math.SQRT1_2, 2);
      expect(Math.hypot(sf.nx, sf.ny)).toBeCloseTo(1, 3);

      // Inside notch -> positive SDF
      const sn = evaluateShapeSdf(oc.notchSample[0], oc.notchSample[1], W, H, 0, 2.0, shape);
      expect(sn.distance, `${oc.orientation} notch positive`).toBeGreaterThan(100);

      // All 4 outer window borders -> deep negative SDF (<< -bevelWidth)
      for (const [bName, bx, by] of oc.outerBorders) {
        const sb = evaluateShapeSdf(bx, by, W, H, 0, 2.0, shape);
        expect(sb.distance, `${oc.orientation} outer ${bName} << -bevel`).toBeLessThan(-bevel);
      }

      // C1 continuity across fillet-to-vertical-ray junction and fillet-to-horizontal-ray junction
      for (const depthInward of [0, 1, 2, 10]) {
        const eps = 0.05;
        // Across vertical ray junction (oc.vJunc)
        const vx = oc.vJunc[0] - oc.vNx * depthInward;
        const vSideA = evaluateShapeSdf(vx, oc.vJunc[1] - eps, W, H, 0, 2.0, shape);
        const vSideB = evaluateShapeSdf(vx, oc.vJunc[1] + eps, W, H, 0, 2.0, shape);
        expect(
          Math.abs(vSideA.distance - vSideB.distance),
          `${oc.orientation} vJunc depth=${depthInward} C0 dist`
        ).toBeLessThan(0.5);
        expect(
          vSideA.nx * vSideB.nx + vSideA.ny * vSideB.ny,
          `${oc.orientation} vJunc depth=${depthInward} C1 normal dot`
        ).toBeGreaterThan(0.99);
        expect(Math.hypot(vSideA.nx, vSideA.ny)).toBeCloseTo(1, 3);
        expect(Math.hypot(vSideB.nx, vSideB.ny)).toBeCloseTo(1, 3);

        // Across horizontal ray junction (oc.hJunc)
        const hy = oc.hJunc[1] - oc.hNy * depthInward;
        const hSideA = evaluateShapeSdf(oc.hJunc[0] - eps, hy, W, H, 0, 2.0, shape);
        const hSideB = evaluateShapeSdf(oc.hJunc[0] + eps, hy, W, H, 0, 2.0, shape);
        expect(
          Math.abs(hSideA.distance - hSideB.distance),
          `${oc.orientation} hJunc depth=${depthInward} C0 dist`
        ).toBeLessThan(0.5);
        expect(
          hSideA.nx * hSideB.nx + hSideA.ny * hSideB.ny,
          `${oc.orientation} hJunc depth=${depthInward} C1 normal dot`
        ).toBeGreaterThan(0.99);
        expect(Math.hypot(hSideA.nx, hSideA.ny)).toBeCloseTo(1, 3);
        expect(Math.hypot(hSideB.nx, hSideB.ny)).toBeCloseTo(1, 3);
      }
    }

    // Collapsed topbar rect (1870x46, r=0, openEdges: { top, right, left })
    const topbarShape: SoftGlassShape = {
      kind: 'rect',
      openEdges: { top: true, right: true, left: true },
    };
    const tbBottom = evaluateShapeSdf(900, 45, 1870, 46, 0, 2.0, topbarShape);
    expect(tbBottom.distance).toBeCloseTo(-1, 2);
    expect(tbBottom.nx).toBeCloseTo(0, 3);
    expect(tbBottom.ny).toBeCloseTo(1, 3);
    expect(evaluateShapeSdf(900, 0.5, 1870, 46, 0, 2.0, topbarShape).distance).toBeLessThan(-bevel);
    expect(evaluateShapeSdf(0.5, 10, 1870, 46, 0, 2.0, topbarShape).distance).toBeLessThan(-bevel);
    expect(evaluateShapeSdf(1869.5, 10, 1870, 46, 0, 2.0, topbarShape).distance).toBeLessThan(-bevel);
    expect(evaluateShapeSdf(900, 50, 1870, 46, 0, 2.0, topbarShape).distance).toBeCloseTo(4, 2);

    // Sidebar-only rect (257x1032, r=0, openEdges: { top, bottom, left })
    const sidebarShape: SoftGlassShape = {
      kind: 'rect',
      openEdges: { top: true, bottom: true, left: true },
    };
    const sbRight = evaluateShapeSdf(256, 500, 257, 1032, 0, 2.0, sidebarShape);
    expect(sbRight.distance).toBeCloseTo(-1, 2);
    expect(sbRight.nx).toBeCloseTo(1, 3);
    expect(sbRight.ny).toBeCloseTo(0, 3);
    expect(evaluateShapeSdf(0.5, 500, 257, 1032, 0, 2.0, sidebarShape).distance).toBeLessThan(-bevel);
    expect(evaluateShapeSdf(100, 0.5, 257, 1032, 0, 2.0, sidebarShape).distance).toBeLessThan(-bevel);
    expect(evaluateShapeSdf(100, 1031.5, 257, 1032, 0, 2.0, sidebarShape).distance).toBeLessThan(-bevel);
    expect(evaluateShapeSdf(265, 500, 257, 1032, 0, 2.0, sidebarShape).distance).toBeCloseTo(8, 2);
  });

  it('4. renders 1:1 3-tile inner-boundary masks and localized <=2px/texel taps on open-edge Region A with strict 0 outer-border alpha, zero visual jump on sidebar toggle, cache isolation, and degenerate safety', () => {
    const recorder = installCanvas2DRecorder('region-a-open');
    const { byUrl } = recorder;
    const cache = new SdfMapCache(document, 'data-url', 128);
    const engine = createSoftGlassEngine(document);

    try {
      const W = 1870;
      const H = 1032;
      const armW = 257;
      const armH = 46;
      const rIn = 12;

      const openLShape: SoftGlassShape = {
        kind: 'l-panel',
        orientation: 'top-left',
        armWidth: armW,
        armHeight: armH,
        innerCornerRadius: rIn,
        openEdges: { top: true, right: true, bottom: true, left: true },
      };
      const closedLShape: SoftGlassShape = {
        kind: 'l-panel',
        orientation: 'top-left',
        armWidth: armW,
        armHeight: armH,
        innerCornerRadius: rIn,
      };
      const collapsedTopbarShape: SoftGlassShape = {
        kind: 'rect',
        openEdges: { top: true, right: true, left: true },
      };
      const closedTopbarShape: SoftGlassShape = {
        kind: 'rect',
      };

      // 1. Zero Visual Jump on Sidebar Toggle: open Region A L-panel === collapsed topbar rect
      const minBarOpen = computeMinBarThickness(W, H, openLShape);
      const minBarCollapsed = computeMinBarThickness(W, armH, collapsedTopbarShape);
      const minBarClosed = computeMinBarThickness(W, H, closedLShape);
      expect(minBarOpen).toBe(minBarCollapsed);
      expect(minBarOpen).toBeGreaterThan(minBarClosed); // Unchoked single-sided thickness (92 vs 46)

      const lensGeomOpen = computeEffectiveRimLensing(
        W,
        H,
        SOFT_GLASS_BASE_OPTICS.rimInwardShift,
        SOFT_GLASS_BASE_OPTICS.rimLensingBlur,
        openLShape
      );
      const lensGeomCollapsed = computeEffectiveRimLensing(
        W,
        armH,
        SOFT_GLASS_BASE_OPTICS.rimInwardShift,
        SOFT_GLASS_BASE_OPTICS.rimLensingBlur,
        collapsedTopbarShape
      );
      expect(lensGeomOpen).toEqual(lensGeomCollapsed);

      const safeScaleOpen = computeMaxSafeRefractionScale(
        W,
        H,
        SOFT_GLASS_BASE_OPTICS.refractionStrength,
        SOFT_GLASS_BASE_OPTICS.chromaticDispersion,
        openLShape
      );
      const safeScaleCollapsed = computeMaxSafeRefractionScale(
        W,
        armH,
        SOFT_GLASS_BASE_OPTICS.refractionStrength,
        SOFT_GLASS_BASE_OPTICS.chromaticDispersion,
        collapsedTopbarShape
      );
      expect(safeScaleOpen).toBe(safeScaleCollapsed);

      const bevelOpen = computeEffectiveBevelWidth(W, H, SOFT_GLASS_BASE_OPTICS.bevelWidth, openLShape);
      const bevelCollapsed = computeEffectiveBevelWidth(
        W,
        armH,
        SOFT_GLASS_BASE_OPTICS.bevelWidth,
        collapsedTopbarShape
      );
      expect(bevelOpen).toBe(bevelCollapsed);
      expect(bevelOpen).toBe(SOFT_GLASS_BASE_OPTICS.bevelWidth);

      // 2. Render all 5 map families for open-edge Region A L-panel
      const rimRes = cache.getRimMask({
        width: W,
        height: H,
        cornerRadius: 0,
        squircleExponent: 2.0,
        rimWidth: SOFT_GLASS_BASE_OPTICS.rimWidth,
        rimInnerHaloWidth: SOFT_GLASS_BASE_OPTICS.rimInnerHaloWidth,
        rimDirectionalAngle: SOFT_GLASS_BASE_OPTICS.rimDirectionalAngle,
        rimDirectionalBias: SOFT_GLASS_BASE_OPTICS.rimDirectionalBias,
        shape: openLShape,
      });
      const specRes = cache.getSpecularMask({
        width: W,
        height: H,
        cornerRadius: 0,
        squircleExponent: 2.0,
        rimWidth: SOFT_GLASS_BASE_OPTICS.rimWidth,
        rimDirectionalAngle: SOFT_GLASS_BASE_OPTICS.rimDirectionalAngle,
        rimDirectionalBias: SOFT_GLASS_BASE_OPTICS.rimDirectionalBias,
        shape: openLShape,
      });
      const gpuOpen = cache.getGpuRefractionMaps({
        width: W,
        height: H,
        guardPad: 24,
        cornerRadius: 0,
        squircleExponent: 2.0,
        bevelWidth: bevelOpen,
        effectiveScale: safeScaleOpen,
        chromaticDispersion: SOFT_GLASS_BASE_OPTICS.chromaticDispersion,
        shape: openLShape,
      });
      const gpuCollapsed = cache.getGpuRefractionMaps({
        width: W,
        height: armH,
        guardPad: 24,
        cornerRadius: 0,
        squircleExponent: 2.0,
        bevelWidth: bevelCollapsed,
        effectiveScale: safeScaleCollapsed,
        chromaticDispersion: SOFT_GLASS_BASE_OPTICS.chromaticDispersion,
        shape: collapsedTopbarShape,
      });
      const lensOpen = cache.getRimLensingMaps({
        width: W,
        height: H,
        cornerRadius: 0,
        squircleExponent: 2.0,
        rimInwardShift: SOFT_GLASS_BASE_OPTICS.rimInwardShift,
        rimLensingBlur: SOFT_GLASS_BASE_OPTICS.rimLensingBlur,
        shape: openLShape,
      });

      // Exact GPU shell count & shiftPx match across sidebar toggle!
      expect(gpuOpen.shells.length).toBeGreaterThanOrEqual(2);
      expect(gpuOpen.shells.length).toBe(gpuCollapsed.shells.length);
      for (let s = 0; s < gpuOpen.shells.length; s += 1) {
        expect(gpuOpen.shells[s].shiftPx).toBe(gpuCollapsed.shells[s].shiftPx);
      }

      // Collect Region A inner-boundary defects without short-circuiting so every affected map/tap is reported
      const regionADefects: string[] = [];

      // 3. Assert 3 strictly disjoint 1:1 inner-boundary tiles (fillet + horizStrip + vertStrip) on rim, spec, gpm_1..K
      const checkInnerBoundary3Tiles = (
        label: string,
        tiles: readonly SdfMaskTileResult[] | undefined,
        maxDim: number
      ) => {
        const dump = (tiles ?? []).map((t) => {
          const f = byUrl.get(t.url);
          return { x: t.x, y: t.y, w: t.width, h: t.height, cw: f?.width, ch: f?.height };
        });
        if (!tiles || tiles.length !== 3) {
          regionADefects.push(`${label}: expected 3 tiles, got ${tiles?.length ?? 0} ${JSON.stringify(dump)}`);
          return;
        }
        assertTilesPairwiseDisjoint(tiles, `${label} ${JSON.stringify(dump)}`);

        let filletCount = 0;
        let horizCount = 0;
        let vertCount = 0;
        for (const t of tiles) {
          const f = byUrl.get(t.url)!;
          if (!f || f.width > maxDim || f.height > maxDim) {
            regionADefects.push(`${label}: tile exceeds cap ${maxDim} ${JSON.stringify(dump)}`);
          }
          // Must NOT cover outer window borders far from inner edge
          if (t.x < 10 && t.y + t.height > 100) {
            regionADefects.push(`${label}: tiles far left outer edge ${JSON.stringify(dump)}`);
          }
          if (t.y < 10 && t.x + t.width > 400) {
            regionADefects.push(`${label}: tiles far top outer edge ${JSON.stringify(dump)}`);
          }
          if (t.x < 200 && t.y + t.height > 1025) {
            regionADefects.push(`${label}: tiles far sidebar bottom outer edge ${JSON.stringify(dump)}`);
          }
          if (t.x + t.width > 1860 && t.y < 10) {
            regionADefects.push(`${label}: tiles far titlebar right outer edge ${JSON.stringify(dump)}`);
          }

          if (t.width > 500 && t.height < 120) {
            horizCount += 1;
            if (f.width !== 2 || f.height !== Math.round(t.height)) {
              regionADefects.push(`${label}: horizStrip expected 2x${Math.round(t.height)}, got ${f.width}x${f.height}`);
            }
            if (t.y > armH || t.y + t.height < armH) {
              regionADefects.push(`${label}: horizStrip y=[${t.y},${t.y + t.height}] misses titlebar bottom y=${armH}`);
            }
          } else if (t.height > 500 && t.width < 120) {
            vertCount += 1;
            if (f.height !== 2 || f.width !== Math.round(t.width)) {
              regionADefects.push(`${label}: vertStrip expected ${Math.round(t.width)}x2, got ${f.width}x${f.height}`);
            }
            if (t.x > armW || t.x + t.width < armW) {
              regionADefects.push(`${label}: vertStrip x=[${t.x},${t.x + t.width}] misses sidebar right x=${armW}`);
            }
          } else {
            filletCount += 1;
            if (f.width !== Math.round(t.width) || f.height !== Math.round(t.height)) {
              regionADefects.push(
                `${label}: non-1:1 tile (${t.x},${t.y},${t.width}x${t.height}) canvas=${f.width}x${f.height} ${JSON.stringify(dump)}`
              );
            }
            if (t.y > armH + rIn || t.y + t.height < armH) {
              regionADefects.push(`${label}: fillet y=[${t.y},${t.y + t.height}] misses top-left fillet around y=${armH}..${armH + rIn}`);
            }
          }
        }
        if (filletCount !== 1 || horizCount !== 1 || vertCount !== 1) {
          regionADefects.push(
            `${label}: expected [fillet=1,horiz=1,vert=1], got [${filletCount},${horizCount},${vertCount}] ${JSON.stringify(dump)}`
          );
        }
      };

      checkInnerBoundary3Tiles('region-a b_rim_mask', rimRes.tiles, 300);
      checkInnerBoundary3Tiles('region-a b_spec_mask', specRes.tiles, 256);
      for (let s = 0; s < gpuOpen.shells.length; s += 1) {
        checkInnerBoundary3Tiles(`region-a gpm_${s + 1}`, gpuOpen.shells[s].postMaskTiles, 256);
      }

      // 4. Strict 0 alpha on ALL 4 outer window borders across ALL 5 map families
      const outerBorderSamples: Array<[string, number, number]> = [
        ['left-top', 0.5, 10],
        ['left-mid', 0.5, 500],
        ['left-bot', 0.5, 1031.5],
        ['top-left', 100, 0.5],
        ['top-mid', 900, 0.5],
        ['top-right', 1869.5, 0.5],
        ['sidebar-bot-left', 50, 1031.5],
        ['sidebar-bot-mid', 150, 1031.5],
        ['titlebar-right-top', 1869.5, 5],
        ['notch-right', 1869.5, 500],
      ];

      for (const [ptName, sx, sy] of outerBorderSamples) {
        const ra = sampleTilesAlpha(byUrl, rimRes.tiles, rimRes.url, W, H, sx, sy);
        if (ra !== 0) regionADefects.push(`b_rim_mask outer ${ptName}: alpha=${ra}`);
        const sa = sampleTilesAlpha(byUrl, specRes.tiles, specRes.url, W, H, sx, sy);
        if (sa !== 0) regionADefects.push(`b_spec_mask outer ${ptName}: alpha=${sa}`);
        for (let s = 0; s < gpuOpen.shells.length; s += 1) {
          const ga = sampleTilesAlpha(
            byUrl,
            gpuOpen.shells[s].postMaskTiles,
            gpuOpen.shells[s].postMaskUrl,
            W,
            H,
            sx,
            sy
          );
          if (ga !== 0) regionADefects.push(`gpm_${s + 1} outer ${ptName}: alpha=${ga}`);
          const ta = sampleTapsMaxAlpha(byUrl, gpuOpen.shells[s].taps, sx, sy);
          if (ta !== 0) regionADefects.push(`gm_s${s + 1} outer ${ptName}: alpha=${ta}`);
        }
        const la = sampleTapsMaxAlpha(byUrl, lensOpen.taps, sx, sy);
        if (la !== 0) regionADefects.push(`bm_rl_* outer ${ptName}: alpha=${la}`);
      }

      // 5. Strong 1:1 peak alpha on sidebar right edge, titlebar bottom edge, and concave fillet + zero Region B leak
      // Under frozen Demo d91d455 (rimDirectionalAngle=145°, rimDirectionalBias=1.0, rimWidth=2.02, rimInnerHaloWidth=3.0),
      // exact 1:1 pixel-center peaks are: sidebar right (+X, neg dot) = 112 at depth=1.5 / 109 at depth=0.5 (vs 49 pre-fix),
      // titlebar bottom (+Y, neg dot) = 155 at depth=1.5 / 151 at depth=0.5.
      const sbRimD05 = sampleTilesAlpha(byUrl, rimRes.tiles, rimRes.url, W, H, 256.5, 500.5);
      const sbRimD15 = sampleTilesAlpha(byUrl, rimRes.tiles, rimRes.url, W, H, 255.5, 500.5);
      const sbGpm1 = sampleTilesAlpha(
        byUrl,
        gpuOpen.shells[0].postMaskTiles,
        gpuOpen.shells[0].postMaskUrl,
        W,
        H,
        256,
        500
      );
      const sbGpm2 = sampleTilesAlpha(
        byUrl,
        gpuOpen.shells[1].postMaskTiles,
        gpuOpen.shells[1].postMaskUrl,
        W,
        H,
        256,
        500
      );
      if (sbRimD05 < 105) regionADefects.push(`sidebar right edge (256.5,500.5) b_rim_mask=${sbRimD05} < 105`);
      if (sbRimD15 < 110) regionADefects.push(`sidebar right edge (255.5,500.5) b_rim_mask=${sbRimD15} < 110`);
      if (sbGpm1 !== 255) regionADefects.push(`sidebar right edge (256,500) gpm_1=${sbGpm1} !== 255`);
      if (sbGpm2 < 200) regionADefects.push(`sidebar right edge (256,500) gpm_2=${sbGpm2} < 200`);

      const tbRimD05 = sampleTilesAlpha(byUrl, rimRes.tiles, rimRes.url, W, H, 900.5, 45.5);
      const tbRimD15 = sampleTilesAlpha(byUrl, rimRes.tiles, rimRes.url, W, H, 900.5, 44.5);
      const tbGpm1 = sampleTilesAlpha(
        byUrl,
        gpuOpen.shells[0].postMaskTiles,
        gpuOpen.shells[0].postMaskUrl,
        W,
        H,
        900,
        45
      );
      const tbGpm2 = sampleTilesAlpha(
        byUrl,
        gpuOpen.shells[1].postMaskTiles,
        gpuOpen.shells[1].postMaskUrl,
        W,
        H,
        900,
        45
      );
      if (tbRimD05 < 148) regionADefects.push(`titlebar bottom edge (900.5,45.5) b_rim_mask=${tbRimD05} < 148`);
      if (tbRimD15 < 152) regionADefects.push(`titlebar bottom edge (900.5,44.5) b_rim_mask=${tbRimD15} < 152`);
      if (tbGpm1 !== 255) regionADefects.push(`titlebar bottom edge (900,45) gpm_1=${tbGpm1} !== 255`);
      if (tbGpm2 < 200) regionADefects.push(`titlebar bottom edge (900,45) gpm_2=${tbGpm2} < 200`);

      // Concave inner fillet arc (1px inward from rIn=12 arc centered at (269, 58))
      for (let i = 1; i < 8; i += 1) {
        const theta = Math.PI + (i / 8) * (Math.PI * 0.5);
        const fx = armW + rIn + (rIn + 1) * Math.cos(theta);
        const fy = armH + rIn + (rIn + 1) * Math.sin(theta);
        const fr = sampleTilesAlpha(byUrl, rimRes.tiles, rimRes.url, W, H, fx, fy);
        const fg = sampleTilesAlpha(
          byUrl,
          gpuOpen.shells[0].postMaskTiles,
          gpuOpen.shells[0].postMaskUrl,
          W,
          H,
          fx,
          fy
        );
        if (fr < 80) regionADefects.push(`fillet arc[${i}] (${fx.toFixed(1)},${fy.toFixed(1)}) b_rim_mask=${fr} < 80`);
        if (fg < 200) regionADefects.push(`fillet arc[${i}] (${fx.toFixed(1)},${fy.toFixed(1)}) gpm_1=${fg} < 200`);
      }

      // Zero postMask leak into Region B notch (x > 265 && y > 55)
      for (const [nx, ny] of [
        [266, 56],
        [269, 58],
        [280, 70],
        [400, 120],
        [900, 500],
        [1800, 950],
      ]) {
        for (let s = 0; s < gpuOpen.shells.length; s += 1) {
          const na = sampleTilesAlpha(
            byUrl,
            gpuOpen.shells[s].postMaskTiles,
            gpuOpen.shells[s].postMaskUrl,
            W,
            H,
            nx,
            ny
          );
          if (na !== 0) regionADefects.push(`gpm_${s + 1} notch (${nx},${ny}) leaked alpha=${na}`);
        }
      }

      // 6. Localized high-res taps on BOTH getGpuRefractionMaps & getRimLensingMaps (<= 2.0 px/texel, NOT full viewport, undiluted guardPad across depth=0)
      const checkLocalizedInnerTaps = (
        label: string,
        taps: ReadonlyArray<{ octant: number; dx: number; dy: number; url: string; qx: number; qy: number; qw: number; qh: number }>,
        guardPad: number
      ) => {
        const tapDump = taps.map((t) => {
          const f = byUrl.get(t.url);
          return {
            oct: t.octant,
            dx: Number(t.dx.toFixed(1)),
            dy: Number(t.dy.toFixed(1)),
            qx: t.qx,
            qy: t.qy,
            qw: t.qw,
            qh: t.qh,
            cw: f?.width,
            ch: f?.height,
          };
        });
        if (taps.length !== 3) {
          regionADefects.push(`${label}: expected exactly 3 localized inner taps, got ${taps.length} ${JSON.stringify(tapDump)}`);
        }
        let sawVertWall = false;
        let sawFillet = false;
        let sawHorizWall = false;
        for (const tap of taps) {
          const f = byUrl.get(tap.url)!;
          if (!f) {
            regionADefects.push(`${label} oct${tap.octant}: missing frame`);
            continue;
          }
          if (tap.qw * tap.qh >= W * H * 0.35) {
            regionADefects.push(`${label} oct${tap.octant}: spans viewport ${JSON.stringify(tapDump)}`);
          }
          const isHorizOffset = Math.abs(tap.dx) > 0.5 && Math.abs(tap.dy) < 0.5;
          const isVertOffset = Math.abs(tap.dy) > 0.5 && Math.abs(tap.dx) < 0.5;
          const isDiagOffset = Math.abs(tap.dx) > 0.5 && Math.abs(tap.dy) > 0.5;

          if (isHorizOffset) {
            sawVertWall = true;
            // Sidebar right edge (+X outward wall): <= 2.0 px/texel across X and extends past x=257 into Region B
            if (tap.qw / f.width > 2.0) {
              regionADefects.push(`${label} vertWall oct${tap.octant} density ${(tap.qw / f.width).toFixed(2)} > 2.0: ${JSON.stringify(tapDump)}`);
            }
            if (tap.qx + tap.qw <= armW + Math.min(4, guardPad * 0.25)) {
              regionADefects.push(`${label} vertWall oct${tap.octant} lacks guardPad beyond x=${armW}: ${JSON.stringify(tapDump)}`);
            }
            if (sampleTapsMaxAlpha(byUrl, [tap], armW + 2, 500) <= 0) {
              regionADefects.push(`${label} vertWall oct${tap.octant} zero guardPad overlap at (${armW + 2},500): ${JSON.stringify(tapDump)}`);
            }
          } else if (isDiagOffset) {
            sawFillet = true;
            if (tap.qw / f.width > 2.0 || tap.qh / f.height > 2.0) {
              regionADefects.push(`${label} fillet oct${tap.octant} density > 2.0: ${JSON.stringify(tapDump)}`);
            }
          } else if (isVertOffset) {
            sawHorizWall = true;
            // Titlebar bottom edge (+Y outward wall): <= 2.0 px/texel across Y and extends past y=46 into Region B
            if (tap.qh / f.height > 2.0) {
              regionADefects.push(`${label} horizWall oct${tap.octant} density ${(tap.qh / f.height).toFixed(2)} > 2.0: ${JSON.stringify(tapDump)}`);
            }
            if (tap.qy + tap.qh <= armH + Math.min(4, guardPad * 0.25)) {
              regionADefects.push(`${label} horizWall oct${tap.octant} lacks guardPad beyond y=${armH}: ${JSON.stringify(tapDump)}`);
            }
            if (sampleTapsMaxAlpha(byUrl, [tap], 900, armH + 2) <= 0) {
              regionADefects.push(`${label} horizWall oct${tap.octant} zero guardPad overlap at (900,${armH + 2}): ${JSON.stringify(tapDump)}`);
            }
          } else {
            regionADefects.push(`${label} unexpected tap vector oct${tap.octant}: ${JSON.stringify(tapDump)}`);
          }
        }
        if (!sawVertWall || !sawFillet || !sawHorizWall) {
          regionADefects.push(
            `${label}: expected [vertWall, fillet, horizWall], got [${sawVertWall},${sawFillet},${sawHorizWall}] ${JSON.stringify(tapDump)}`
          );
        }
      };

      for (let s = 0; s < gpuOpen.shells.length; s += 1) {
        checkLocalizedInnerTaps(`gpuOpen s${s + 1}`, gpuOpen.shells[s].taps, gpuOpen.guardPad);
      }
      checkLocalizedInnerTaps('lensOpen', lensOpen.taps, lensOpen.guardPad);

      // Also attach open-edge Region A L-panel on SoftGlassEngine and verify valid SVG graph with zero duplicate result IDs
      const regionAFilterEl = document.createElement('div');
      mockRect(regionAFilterEl, { top: 0, left: 0, width: W, height: H });
      document.body.appendChild(regionAFilterEl);
      const hRegionAFilter = engine.attachSurface(regionAFilterEl, {
        shape: openLShape,
        params: { cornerRadius: 0, squircleExponent: 2.0 },
        skipFilterSdfClip: true,
        viewportCulling: false,
      });
      const regionAFilterDom = document.getElementById(hRegionAFilter.getDiagnostics().filterId)!;
      expect(regionAFilterDom).not.toBeNull();
      assertValidSvgFilterGraph(regionAFilterDom, 'region-a-open-filter');
      const seenResultIds = new Set<string>();
      for (const prim of Array.from(regionAFilterDom.children)) {
        const resId = prim.getAttribute('result');
        if (resId) {
          if (seenResultIds.has(resId)) {
            regionADefects.push(`region-a <filter> duplicate result="${resId}"`);
          }
          seenResultIds.add(resId);
        }
      }
      hRegionAFilter.dispose();
      regionAFilterEl.remove();

      // Verify inner-boundary 3-tile placement across the other 3 l-panel orientations as well
      for (const [ori, sx, sy] of [
        ['top-right', W - armW + 1, 500],
        ['bottom-left', armW - 1, 500],
        ['bottom-right', W - armW + 1, 500],
      ] as const) {
        const oShape: SoftGlassShape = {
          kind: 'l-panel',
          orientation: ori,
          armWidth: armW,
          armHeight: armH,
          innerCornerRadius: rIn,
          openEdges: { top: true, right: true, bottom: true, left: true },
        };
        const oRim = cache.getRimMask({
          width: W,
          height: H,
          cornerRadius: 0,
          squircleExponent: 2.0,
          rimWidth: SOFT_GLASS_BASE_OPTICS.rimWidth,
          rimInnerHaloWidth: SOFT_GLASS_BASE_OPTICS.rimInnerHaloWidth,
          rimDirectionalAngle: SOFT_GLASS_BASE_OPTICS.rimDirectionalAngle,
          rimDirectionalBias: 0,
          shape: oShape,
        });
        const aVert = sampleTilesAlpha(byUrl, oRim.tiles, oRim.url, W, H, sx, sy);
        const hY = ori.startsWith('top') ? armH - 1 : H - armH + 1;
        const aHoriz = sampleTilesAlpha(byUrl, oRim.tiles, oRim.url, W, H, 900, hY);
        if (aVert < 100 || aHoriz < 100) {
          const d = (oRim.tiles ?? []).map((t) => ({ x: t.x, y: t.y, w: t.width, h: t.height }));
          regionADefects.push(
            `l-panel ${ori}: vert(${sx},${sy})=${aVert}, horiz(900,${hY})=${aHoriz} tiles=${JSON.stringify(d)}`
          );
        }
      }

      // Collapsed topbar emits ONLY 1 vertical (+Y bottom edge) tap and strict 0 on top/left/right outer edges
      for (const shell of gpuCollapsed.shells) {
        expect(shell.taps).toHaveLength(1);
        expect(Math.abs(shell.taps[0].dx)).toBeLessThan(0.5);
        expect(Math.abs(shell.taps[0].dy)).toBeCloseTo(shell.shiftPx, 1);
      }

      // 7. Cache & filter-pool isolation between closed vs open-edge shapes of identical dimensions
      expect(serializeShapeKey(closedTopbarShape)).not.toBe(serializeShapeKey(collapsedTopbarShape));
      expect(serializeShapeKey(closedLShape)).not.toBe(serializeShapeKey(openLShape));

      const rimClosedTop = cache.getRimMask({
        width: W,
        height: armH,
        cornerRadius: 0,
        squircleExponent: 2.0,
        rimWidth: SOFT_GLASS_BASE_OPTICS.rimWidth,
        rimInnerHaloWidth: SOFT_GLASS_BASE_OPTICS.rimInnerHaloWidth,
        rimDirectionalAngle: SOFT_GLASS_BASE_OPTICS.rimDirectionalAngle,
        rimDirectionalBias: SOFT_GLASS_BASE_OPTICS.rimDirectionalBias,
        shape: closedTopbarShape,
      });
      const rimOpenTop = cache.getRimMask({
        width: W,
        height: armH,
        cornerRadius: 0,
        squircleExponent: 2.0,
        rimWidth: SOFT_GLASS_BASE_OPTICS.rimWidth,
        rimInnerHaloWidth: SOFT_GLASS_BASE_OPTICS.rimInnerHaloWidth,
        rimDirectionalAngle: SOFT_GLASS_BASE_OPTICS.rimDirectionalAngle,
        rimDirectionalBias: SOFT_GLASS_BASE_OPTICS.rimDirectionalBias,
        shape: collapsedTopbarShape,
      });
      expect(rimOpenTop.cacheHit).toBe(false);
      expect(rimOpenTop.url).not.toBe(rimClosedTop.url);
      // Closed topbar has strong top edge; open topbar has strictly 0 top edge!
      expect(sampleTilesAlpha(byUrl, rimClosedTop.tiles, rimClosedTop.url, W, armH, 900, 1)).toBeGreaterThanOrEqual(
        100
      );
      expect(sampleTilesAlpha(byUrl, rimOpenTop.tiles, rimOpenTop.url, W, armH, 900, 1)).toBe(0);

      // Filter-pool isolation on SoftGlassEngine for identical dimensions (closed vs open)
      const closedEl = document.createElement('div');
      const openEl = document.createElement('div');
      mockRect(closedEl, { top: 0, left: 0, width: W, height: armH });
      mockRect(openEl, { top: 60, left: 0, width: W, height: armH });
      document.body.append(closedEl, openEl);
      const hClosed = engine.attachSurface(closedEl, {
        shape: closedTopbarShape,
        params: { cornerRadius: 0, squircleExponent: 2.0 },
        viewportCulling: false,
      });
      const hOpen = engine.attachSurface(openEl, {
        shape: collapsedTopbarShape,
        params: { cornerRadius: 0, squircleExponent: 2.0 },
        viewportCulling: false,
      });
      expect(hClosed.getDiagnostics().filterId).not.toBe(hOpen.getDiagnostics().filterId);

      // PointLight normal buffer LRU isolation between closed vs open-edge of identical dims
      const nbClosed = getPointLightNormalBuffer({
        width: W,
        height: armH,
        cornerRadius: 0,
        squircleExponent: 2.0,
        bevelWidth: SOFT_GLASS_BASE_OPTICS.bevelWidth,
        shape: closedTopbarShape,
      });
      const nbOpen = getPointLightNormalBuffer({
        width: W,
        height: armH,
        cornerRadius: 0,
        squircleExponent: 2.0,
        bevelWidth: SOFT_GLASS_BASE_OPTICS.bevelWidth,
        shape: collapsedTopbarShape,
      });
      expect(nbOpen).not.toBe(nbClosed);
      const midTopIdx = (0 * nbClosed.width + Math.floor(nbClosed.width / 2)) * 4;
      expect(nbClosed.data[midTopIdx + 2], 'closed top bevel > 0').toBeGreaterThan(0);
      expect(nbOpen.data[midTopIdx + 2], 'open top bevel === 0').toBe(0);

      // 8. All 37 SOFT_GLASS_BASE_OPTICS params untouched & frozen
      expect(Object.keys(SOFT_GLASS_BASE_OPTICS)).toHaveLength(37);
      expect(Object.isFrozen(SOFT_GLASS_BASE_OPTICS)).toBe(true);
      expect(SOFT_GLASS_BASE_OPTICS.rimDirectionalAngle).toBe(145);
      expect(SOFT_GLASS_BASE_OPTICS.rimDirectionalBias).toBe(1);
      expect(SOFT_GLASS_BASE_OPTICS.bevelWidth).toBe(24);
      expect(SOFT_GLASS_BASE_OPTICS.rimWidth).toBe(2.02);

      // 9. Malformed / degenerate openEdges inputs degrade safely with 0 throws & 0 getImageData calls
      const degenerateShapes: Array<{ name: string; w: number; h: number; shape: SoftGlassShape }> = [
        {
          name: 'rect-all-4-open',
          w: 400,
          h: 200,
          shape: { kind: 'rect', openEdges: { top: true, right: true, bottom: true, left: true } },
        },
        {
          name: 'rect-nan-dims-open',
          w: Number.NaN,
          h: -50,
          shape: { kind: 'rect', openEdges: { top: true, right: true, left: true } },
        },
        {
          name: 'lpanel-zero-arms-open',
          w: 800,
          h: 600,
          shape: {
            kind: 'l-panel',
            orientation: 'top-left',
            armWidth: 0,
            armHeight: 0,
            innerCornerRadius: 12,
            openEdges: { top: true, right: true, bottom: true, left: true },
          },
        },
        {
          name: 'lpanel-nan-arms-open',
          w: 800,
          h: 600,
          shape: {
            kind: 'l-panel',
            orientation: 'bottom-right',
            armWidth: Number.NaN,
            armHeight: -20,
            innerCornerRadius: Number.POSITIVE_INFINITY,
            openEdges: { top: true, right: true, bottom: true, left: true },
          },
        },
      ];

      for (const deg of degenerateShapes) {
        const sdf = evaluateShapeSdf(10, 10, deg.w, deg.h, 0, 2.0, deg.shape);
        expect(Number.isFinite(sdf.distance), `${deg.name} sdf.distance finite`).toBe(true);
        expect(Number.isFinite(sdf.nx) && Number.isFinite(sdf.ny), `${deg.name} normal finite`).toBe(
          true
        );
        expect(Number.isFinite(computeMinBarThickness(deg.w, deg.h, deg.shape))).toBe(true);
        expect(
          Number.isFinite(
            computeMaxSafeRefractionScale(
              deg.w,
              deg.h,
              SOFT_GLASS_BASE_OPTICS.refractionStrength,
              SOFT_GLASS_BASE_OPTICS.chromaticDispersion,
              deg.shape
            )
          )
        ).toBe(true);
        expect(() =>
          cache.getRimMask({
            width: deg.w,
            height: deg.h,
            cornerRadius: 0,
            squircleExponent: 2.0,
            rimWidth: 2.02,
            rimInnerHaloWidth: 3.0,
            rimDirectionalAngle: 145,
            rimDirectionalBias: 1,
            shape: deg.shape,
          })
        ).not.toThrow();
        expect(() =>
          cache.getGpuRefractionMaps({
            width: deg.w,
            height: deg.h,
            guardPad: 24,
            cornerRadius: 0,
            squircleExponent: 2.0,
            bevelWidth: 24,
            effectiveScale: 100,
            chromaticDispersion: 4.5,
            shape: deg.shape,
          })
        ).not.toThrow();
        expect(() =>
          cache.getRimLensingMaps({
            width: deg.w,
            height: deg.h,
            cornerRadius: 0,
            squircleExponent: 2.0,
            rimInwardShift: 125,
            rimLensingBlur: 32,
            shape: deg.shape,
          })
        ).not.toThrow();

        const el = document.createElement('div');
        mockRect(el, { top: 0, left: 0, width: deg.w, height: deg.h });
        document.body.appendChild(el);
        expect(() => {
          const h = engine.attachSurface(el, {
            shape: deg.shape,
            params: { cornerRadius: 0, squircleExponent: 2.0 },
            skipFilterSdfClip: true,
            viewportCulling: false,
          });
          const f = document.getElementById(h.getDiagnostics().filterId);
          if (f) assertValidSvgFilterGraph(f, deg.name);
        }).not.toThrow();
      }

      // All-4-open rect must yield 0 alpha along all 4 edges
      const allOpenRim = cache.getRimMask({
        width: 400,
        height: 200,
        cornerRadius: 0,
        squircleExponent: 2.0,
        rimWidth: 2.02,
        rimInnerHaloWidth: 3.0,
        rimDirectionalAngle: 145,
        rimDirectionalBias: 1,
        shape: { kind: 'rect', openEdges: { top: true, right: true, bottom: true, left: true } },
      });
      for (const [ex, ey] of [
        [200, 1],
        [200, 199],
        [1, 100],
        [399, 100],
      ]) {
        expect(sampleTilesAlpha(byUrl, allOpenRim.tiles, allOpenRim.url, 400, 200, ex, ey)).toBe(0);
      }

      expect(recorder.getImageDataCalls()).toBe(0);
      expect(
        regionADefects,
        'Region A open-edge L-panel must have zero inner-boundary tile/pixel/tap defects'
      ).toEqual([]);
    } finally {
      engine.dispose();
      cache.dispose();
      recorder.restore();
    }
  });

  it('enforces WebGL2 ESSL 3.00 / ANGLE shader conformance, dual-canvas WebGL2 mount, and clean Canvas2D fallback on shader compile failure', () => {
    const VERTEX_SHADER = 0x8b31;
    const FRAGMENT_SHADER = 0x8b30;
    const COMPILE_STATUS = 0x8b81;

    interface CapturedShader {
      type: number;
      source: string;
    }

    interface ShaderTestHarness {
      readonly capturedShaders: CapturedShader[];
      readonly uniformLookupsByContext: Array<Set<string>>;
      readonly getStats: () => {
        contextsCreated: number;
        loseContextCalls: number;
        shadersCreated: number;
        shadersDeleted: number;
        programsCreated: number;
        programsDeleted: number;
        ctx2dDrawCalls: number;
        getImageDataCalls: number;
      };
      restore(): void;
    }

    const installShaderTestHarness = (failCompileType: number | null): ShaderTestHarness => {
      const origGetContext = HTMLCanvasElement.prototype.getContext;
      const capturedShaders: CapturedShader[] = [];
      const uniformLookupsByContext: Array<Set<string>> = [];
      let contextsCreated = 0;
      let loseContextCalls = 0;
      let shadersCreated = 0;
      let shadersDeleted = 0;
      let programsCreated = 0;
      let programsDeleted = 0;
      let ctx2dDrawCalls = 0;
      let getImageDataCalls = 0;

      HTMLCanvasElement.prototype.getContext = vi.fn(function (
        this: HTMLCanvasElement,
        type: string
      ) {
        if (type === '2d') {
          const canvas = this;
          return {
            canvas,
            globalAlpha: 1,
            globalCompositeOperation: 'source-over',
            fillStyle: '',
            clearRect: vi.fn(),
            createImageData: vi.fn((w: number, h: number) => ({
              width: w,
              height: h,
              data: new Uint8ClampedArray(Math.max(0, w) * Math.max(0, h) * 4),
            })),
            putImageData: vi.fn(),
            createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
            fillRect: vi.fn(),
            save: vi.fn(),
            beginPath: vi.fn(),
            rect: vi.fn(),
            clip: vi.fn(),
            drawImage: vi.fn(() => {
              ctx2dDrawCalls += 1;
            }),
            restore: vi.fn(),
            getImageData: vi.fn(() => {
              getImageDataCalls += 1;
              throw new Error('getImageData is strictly forbidden on renderer main thread');
            }),
          } as unknown as CanvasRenderingContext2D;
        }

        if (type !== 'webgl2') {
          return null;
        }

        contextsCreated += 1;
        const shaderTypes = new WeakMap<object, number>();
        const uniformLookups = new Set<string>();
        uniformLookupsByContext.push(uniformLookups);

        const gl = {
          VERTEX_SHADER,
          FRAGMENT_SHADER,
          COMPILE_STATUS,
          LINK_STATUS: 0x8b82,
          ARRAY_BUFFER: 0x8892,
          STATIC_DRAW: 0x88e4,
          FLOAT: 0x1406,
          TEXTURE_2D: 0x0de1,
          TEXTURE_MIN_FILTER: 0x2801,
          TEXTURE_MAG_FILTER: 0x2800,
          TEXTURE_WRAP_S: 0x2802,
          TEXTURE_WRAP_T: 0x2803,
          LINEAR: 0x2601,
          REPEAT: 0x2901,
          CLAMP_TO_EDGE: 0x812f,
          UNPACK_ALIGNMENT: 0x0cf5,
          RGBA: 0x1908,
          UNSIGNED_BYTE: 0x1401,
          TEXTURE0: 0x84c0,
          TEXTURE1: 0x84c1,
          SCISSOR_TEST: 0x0c11,
          COLOR_BUFFER_BIT: 0x4000,
          BLEND: 0x0be2,
          ZERO: 0,
          ONE: 1,
          ONE_MINUS_SRC_ALPHA: 0x0303,
          TRIANGLES: 0x0004,
          createShader: vi.fn((shaderType: number) => {
            shadersCreated += 1;
            const sh = {} as WebGLShader;
            shaderTypes.set(sh, shaderType);
            return sh;
          }),
          shaderSource: vi.fn((shader: WebGLShader, source: string) => {
            capturedShaders.push({
              type: shaderTypes.get(shader) ?? 0,
              source,
            });
          }),
          compileShader: vi.fn(),
          getShaderParameter: vi.fn((shader: WebGLShader, pname: number) => {
            if (pname === COMPILE_STATUS && failCompileType !== null) {
              return shaderTypes.get(shader) !== failCompileType;
            }
            return true;
          }),
          deleteShader: vi.fn(() => {
            shadersDeleted += 1;
          }),
          createProgram: vi.fn(() => {
            programsCreated += 1;
            return {} as WebGLProgram;
          }),
          attachShader: vi.fn(),
          linkProgram: vi.fn(),
          getProgramParameter: vi.fn(() => true),
          deleteProgram: vi.fn(() => {
            programsDeleted += 1;
          }),
          createVertexArray: vi.fn(() => ({} as WebGLVertexArrayObject)),
          bindVertexArray: vi.fn(),
          deleteVertexArray: vi.fn(),
          createBuffer: vi.fn(() => ({} as WebGLBuffer)),
          bindBuffer: vi.fn(),
          bufferData: vi.fn(),
          deleteBuffer: vi.fn(),
          getAttribLocation: vi.fn(() => 0),
          enableVertexAttribArray: vi.fn(),
          vertexAttribPointer: vi.fn(),
          createTexture: vi.fn(() => ({} as WebGLTexture)),
          bindTexture: vi.fn(),
          texParameteri: vi.fn(),
          texImage2D: vi.fn(),
          deleteTexture: vi.fn(),
          pixelStorei: vi.fn(),
          activeTexture: vi.fn(),
          getUniformLocation: vi.fn((_prog: WebGLProgram, name: string) => {
            uniformLookups.add(name);
            return { name } as unknown as WebGLUniformLocation;
          }),
          useProgram: vi.fn(),
          enable: vi.fn(),
          disable: vi.fn(),
          viewport: vi.fn(),
          scissor: vi.fn(),
          clearColor: vi.fn(),
          clear: vi.fn(),
          blendFunc: vi.fn(),
          uniform1i: vi.fn(),
          uniform1f: vi.fn(),
          uniform2f: vi.fn(),
          uniform4f: vi.fn(),
          uniform4fv: vi.fn(),
          uniform1fv: vi.fn(),
          drawArrays: vi.fn(),
          getExtension: vi.fn((name: string) =>
            name === 'WEBGL_lose_context'
              ? {
                  loseContext: vi.fn(() => {
                    loseContextCalls += 1;
                  }),
                }
              : null
          ),
        };

        return gl as unknown as WebGL2RenderingContext;
      }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

      return {
        capturedShaders,
        uniformLookupsByContext,
        getStats: () => ({
          contextsCreated,
          loseContextCalls,
          shadersCreated,
          shadersDeleted,
          programsCreated,
          programsDeleted,
          ctx2dDrawCalls,
          getImageDataCalls,
        }),
        restore: () => {
          HTMLCanvasElement.prototype.getContext = origGetContext;
        },
      };
    };

    const stripGlslComments = (src: string): string =>
      src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/\/\/[^\n]*/g, '');

    const assertBalancedDelimiters = (code: string, label: string): void => {
      const stack: string[] = [];
      const pairs: Record<string, string> = { ')': '(', '}': '{', ']': '[' };
      for (let i = 0; i < code.length; i += 1) {
        const ch = code[i];
        if (ch === '(' || ch === '{' || ch === '[') {
          stack.push(ch);
        } else if (ch === ')' || ch === '}' || ch === ']') {
          expect(stack.length, `${label}: unmatched '${ch}' at offset ${i}`).toBeGreaterThan(0);
          expect(stack.pop(), `${label}: mismatched '${ch}' at offset ${i}`).toBe(pairs[ch]);
        }
      }
      expect(stack, `${label}: unclosed delimiters remaining`).toEqual([]);
    };

    interface ParsedGlslFn {
      returnType: string;
      name: string;
      params: string;
      body: string;
    }

    const parseGlslModule = (rawSrc: string, label: string) => {
      const stripped = stripGlslComments(rawSrc);
      assertBalancedDelimiters(stripped, label);
      const noPreproc = stripped.replace(/^\s*#[^\n]*/gm, '');

      const structNames = new Set<string>();
      const declarations: string[] = [];
      const functions: ParsedGlslFn[] = [];

      let i = 0;
      const len = noPreproc.length;
      while (i < len) {
        while (i < len && /\s/.test(noPreproc[i])) i += 1;
        if (i >= len) break;

        const start = i;
        while (i < len && noPreproc[i] !== ';' && noPreproc[i] !== '{') {
          i += 1;
        }
        const header = noPreproc.slice(start, i).trim();

        if (i >= len) {
          expect(header, `${label}: stray trailing tokens`).toBe('');
          break;
        }

        if (noPreproc[i] === ';') {
          if (header) declarations.push(header);
          i += 1;
          continue;
        }

        // '{' — scan to matching '}'
        const openBrace = i;
        let depth = 0;
        while (i < len) {
          if (noPreproc[i] === '{') depth += 1;
          else if (noPreproc[i] === '}') {
            depth -= 1;
            if (depth === 0) break;
          }
          i += 1;
        }
        const closeBrace = i;
        const body = noPreproc.slice(openBrace + 1, closeBrace);
        i += 1;

        const structMatch = header.match(/^struct\s+([A-Za-z_]\w*)$/);
        if (structMatch) {
          structNames.add(structMatch[1]);
          while (i < len && /\s/.test(noPreproc[i])) i += 1;
          if (i < len && noPreproc[i] === ';') i += 1;
          continue;
        }

        const fnMatch = header.match(
          /^([A-Za-z_]\w*(?:\s+[A-Za-z_]\w*)*?)\s+([A-Za-z_]\w*)\s*\(([\s\S]*)\)$/
        );
        expect(fnMatch, `${label}: unrecognized top-level block '${header}'`).not.toBeNull();
        const returnType = fnMatch![1].trim().split(/\s+/).pop()!;
        functions.push({
          returnType,
          name: fnMatch![2],
          params: fnMatch![3],
          body,
        });
      }

      return { stripped, structNames, declarations, functions };
    };

    const unwrapOuterParens = (expr: string): string => {
      let cur = expr.trim();
      while (cur.startsWith('(') && cur.endsWith(')')) {
        let depth = 0;
        let wrapsAll = true;
        for (let i = 0; i < cur.length; i += 1) {
          if (cur[i] === '(') depth += 1;
          else if (cur[i] === ')') {
            depth -= 1;
            if (depth === 0 && i < cur.length - 1) {
              wrapsAll = false;
              break;
            }
          }
        }
        if (!wrapsAll) break;
        cur = cur.slice(1, -1).trim();
      }
      return cur;
    };

    const branchProducesStruct = (
      branch: string,
      structNames: Set<string>,
      structFnNames: Set<string>,
      structVarNames: Set<string>
    ): boolean => {
      const expr = unwrapOuterParens(branch);
      if (!expr) return false;

      const bareIdent = expr.match(/^([A-Za-z_]\w*)$/);
      if (bareIdent) {
        return structVarNames.has(bareIdent[1]);
      }

      const callHead = expr.match(/^([A-Za-z_]\w*)\s*\(/);
      if (callHead) {
        const openIdx = expr.indexOf('(');
        let depth = 0;
        let closeIdx = -1;
        for (let i = openIdx; i < expr.length; i += 1) {
          if (expr[i] === '(') depth += 1;
          else if (expr[i] === ')') {
            depth -= 1;
            if (depth === 0) {
              closeIdx = i;
              break;
            }
          }
        }
        // Only when the call itself is the branch value (not `.field` member access on it)
        if (closeIdx === expr.length - 1) {
          return structNames.has(callHead[1]) || structFnNames.has(callHead[1]);
        }
      }

      return false;
    };

    const extractStructDeclaratorsFromCode = (
      code: string,
      structNames: Set<string>
    ): Set<string> => {
      const vars = new Set<string>();
      for (const st of structNames) {
        const re = new RegExp(`\\b${st}\\b\\s+([A-Za-z_]\\w*)`, 'g');
        let match: RegExpExecArray | null;
        while ((match = re.exec(code)) !== null) {
          vars.add(match[1]);
          // Collect any comma-separated declarators up to ';' at depth 0
          let pDepth = 0;
          let bDepth = 0;
          let k = re.lastIndex;
          while (k < code.length) {
            const ch = code[k];
            if (ch === '(') pDepth += 1;
            else if (ch === ')') pDepth = Math.max(0, pDepth - 1);
            else if (ch === '[') bDepth += 1;
            else if (ch === ']') bDepth = Math.max(0, bDepth - 1);
            else if (pDepth === 0 && bDepth === 0) {
              if (ch === ';') break;
              if (ch === ',') {
                const nextIdent = code.slice(k + 1).match(/^\s*([A-Za-z_]\w*)/);
                if (nextIdent) vars.add(nextIdent[1]);
              }
            }
            k += 1;
          }
        }
      }
      return vars;
    };

    const findStructTernaryViolations = (rawSrc: string, label: string): string[] => {
      const { structNames, declarations, functions } = parseGlslModule(rawSrc, label);
      if (structNames.size === 0) return [];

      const structFnNames = new Set(
        functions.filter((f) => structNames.has(f.returnType)).map((f) => f.name)
      );
      const globalStructVars = new Set<string>();
      for (const decl of declarations) {
        for (const v of extractStructDeclaratorsFromCode(`${decl};`, structNames)) {
          globalStructVars.add(v);
        }
      }

      const violations: string[] = [];
      const inspectScope = (code: string, structVarNames: Set<string>, scope: string): void => {
        for (let qIdx = 0; qIdx < code.length; qIdx += 1) {
          if (code[qIdx] !== '?') continue;

          // Match ':' for this '?'
          let pDepth = 0;
          let brDepth = 0;
          let cuDepth = 0;
          let nestedQ = 0;
          let colonIdx = -1;
          for (let j = qIdx + 1; j < code.length; j += 1) {
            const ch = code[j];
            if (ch === '(') pDepth += 1;
            else if (ch === ')') {
              if (pDepth === 0) break;
              pDepth -= 1;
            } else if (ch === '[') brDepth += 1;
            else if (ch === ']') {
              if (brDepth === 0) break;
              brDepth -= 1;
            } else if (ch === '{') cuDepth += 1;
            else if (ch === '}') {
              if (cuDepth === 0) break;
              cuDepth -= 1;
            } else if (pDepth === 0 && brDepth === 0 && cuDepth === 0) {
              if (ch === '?') nestedQ += 1;
              else if (ch === ':') {
                if (nestedQ > 0) nestedQ -= 1;
                else {
                  colonIdx = j;
                  break;
                }
              }
            }
          }
          if (colonIdx === -1) {
            violations.push(`${scope}: ternary '?' missing matching ':'`);
            continue;
          }

          const trueBranch = code.slice(qIdx + 1, colonIdx).trim();

          // Scan to end of falseBranch
          pDepth = 0;
          brDepth = 0;
          cuDepth = 0;
          nestedQ = 0;
          let endIdx = code.length;
          for (let j = colonIdx + 1; j < code.length; j += 1) {
            const ch = code[j];
            if (ch === '(') pDepth += 1;
            else if (ch === ')') {
              if (pDepth === 0) {
                endIdx = j;
                break;
              }
              pDepth -= 1;
            } else if (ch === '[') brDepth += 1;
            else if (ch === ']') {
              if (brDepth === 0) {
                endIdx = j;
                break;
              }
              brDepth -= 1;
            } else if (ch === '{') cuDepth += 1;
            else if (ch === '}') {
              if (cuDepth === 0) {
                endIdx = j;
                break;
              }
              cuDepth -= 1;
            } else if (pDepth === 0 && brDepth === 0 && cuDepth === 0) {
              if (ch === '?') nestedQ += 1;
              else if (ch === ':') {
                if (nestedQ > 0) nestedQ -= 1;
                else {
                  endIdx = j;
                  break;
                }
              } else if (ch === ';' || ch === ',') {
                endIdx = j;
                break;
              }
            }
          }
          const falseBranch = code.slice(colonIdx + 1, endIdx).trim();

          if (branchProducesStruct(trueBranch, structNames, structFnNames, structVarNames)) {
            violations.push(`${scope}: struct-typed true branch '${trueBranch}'`);
          }
          if (branchProducesStruct(falseBranch, structNames, structFnNames, structVarNames)) {
            violations.push(`${scope}: struct-typed false branch '${falseBranch}'`);
          }
        }
      };

      for (const fn of functions) {
        const scopeVars = new Set(globalStructVars);
        for (const rawParam of fn.params.split(',')) {
          const m = rawParam
            .trim()
            .match(/^(?:(?:in|out|inout|const)\s+)*([A-Za-z_]\w*)\s+([A-Za-z_]\w*)(?:\s*\[\s*\d*\s*\])?$/);
          if (m && structNames.has(m[1])) {
            scopeVars.add(m[2]);
          }
        }
        for (const v of extractStructDeclaratorsFromCode(fn.body, structNames)) {
          scopeVars.add(v);
        }
        inspectScope(fn.body, scopeVars, `${label}:${fn.name}`);
      }

      return violations;
    };

    // Self-check that our ESSL 3.00 struct-ternary detector catches real ANGLE-illegal forms
    // while allowing scalar member accesses on structs.
    expect(
      findStructTernaryViolations(
        `#version 300 es
         struct SdfRes { float dist; vec2 n; };
         SdfRes bad(bool c, SdfRes a, SdfRes b) {
           SdfRes r = c ? SdfRes(0.0, vec2(0.0)) : b;
           return c ? a : r;
         }`,
        'negative-control'
      ).length
    ).toBeGreaterThanOrEqual(4);
    expect(
      findStructTernaryViolations(
        `#version 300 es
         struct SdfRes { float dist; vec2 n; };
         vec2 ok(bool c, SdfRes canonical) {
           return vec2(c ? -canonical.n.x : canonical.n.x, 0.0);
         }`,
        'positive-control'
      )
    ).toEqual([]);

    const surfaceEl = document.createElement('div');
    mockRect(surfaceEl, { top: 80, left: 100, width: 320, height: 180 });
    document.body.appendChild(surfaceEl);

    const makeSurfaceDescriptor = () => ({
      element: surfaceEl,
      enabled: true,
      culledByViewport: false,
      localWidth: 320,
      localHeight: 180,
      quantizedWidth: 320,
      quantizedHeight: 180,
      cornerRadius: 16,
      squircleExponent: 2.8,
      bevelWidth: 24,
    });

    // 1. Happy WebGL2 path: capture real VS & FS sources, verify ESSL 3.00 / ANGLE invariants & dual canvases
    const customDodgeZ = 2147483021;
    const customOverlayZ = 2147483022;
    const okHarness = installShaderTestHarness(null);
    const glEngine = new GlassPointLightEngine(document, {
      dodgeZIndex: customDodgeZ,
      overlayZIndex: customOverlayZ,
    });
    try {
      glEngine.syncSurface(makeSurfaceDescriptor());
      glEngine.setCursor(240, 160, true, true);

      expect(glEngine.getStats().backend).toBe('webgl2');
      expect(glEngine.getStats().visibleLitSurfaces).toBe(1);

      // Dual WebGL2 canvases mounted with expected blend modes & z-indices
      const canvases = Array.from(document.body.querySelectorAll<HTMLCanvasElement>('canvas'));
      expect(canvases).toHaveLength(2);
      const dodgeCanvas = canvases.find((c) => c.className === 'sg-point-light-dodge');
      const overlayCanvas = canvases.find((c) => c.className === 'sg-point-light-overlay');
      expect(dodgeCanvas).toBeDefined();
      expect(overlayCanvas).toBeDefined();

      expect(dodgeCanvas!.getAttribute('data-apogee-owned')).toBe('1');
      expect(dodgeCanvas!.style.getPropertyValue('mix-blend-mode')).toBe('color-dodge');
      expect(Number(dodgeCanvas!.style.zIndex)).toBe(customDodgeZ);

      expect(overlayCanvas!.getAttribute('data-apogee-owned')).toBe('1');
      const overlayBlend = overlayCanvas!.style.getPropertyValue('mix-blend-mode');
      expect(overlayBlend === '' || overlayBlend === 'normal').toBe(true);
      expect(Number(overlayCanvas!.style.zIndex)).toBe(customOverlayZ);

      // Extract captured vertex & fragment shaders from gl.shaderSource
      const vertexSources = okHarness.capturedShaders
        .filter((s) => s.type === VERTEX_SHADER)
        .map((s) => s.source);
      const fragmentSources = okHarness.capturedShaders
        .filter((s) => s.type === FRAGMENT_SHADER)
        .map((s) => s.source);
      expect(vertexSources.length).toBe(2);
      expect(fragmentSources.length).toBe(2);
      expect(vertexSources[0]).toBe(vertexSources[1]);
      expect(fragmentSources[0]).toBe(fragmentSources[1]);

      const vsSrc = vertexSources[0];
      const fsSrc = fragmentSources[0];

      // Strict ESSL 3.00 header & forbidden ESSL 1.00 legacy token checks
      for (const [label, src] of [
        ['vertex', vsSrc],
        ['fragment', fsSrc],
      ] as const) {
        expect(src, `${label} shader must start at byte 0 with '#version 300 es'`).toMatch(
          /^#version 300 es\r?\n/
        );
        const afterFirstLine = src.slice(src.indexOf('\n') + 1);
        expect(afterFirstLine, `${label} shader must not repeat #version`).not.toMatch(
          /^\s*#version\b/m
        );
        const stripped = stripGlslComments(src);
        expect(stripped, `${label} shader must not use legacy ESSL 1.00 tokens`).not.toMatch(
          /\b(?:attribute|varying|gl_FragColor|gl_FragData|texture2D|textureCube)\b/
        );
        expect(
          findStructTernaryViolations(src, label),
          `${label} shader must contain zero ANGLE-illegal struct-valued ternaries`
        ).toEqual([]);
      }

      // Fragment shader requires explicit float precision & explicit out vec4 target in ESSL 3.00
      expect(stripGlslComments(fsSrc)).toMatch(/\bprecision\s+(?:highp|mediump|lowp)\s+float\s*;/);
      expect(stripGlslComments(fsSrc)).toMatch(/\bout\s+vec4\s+[A-Za-z_]\w*\s*;/);

      // Parse modules: balanced delimiters, zero duplicate function definitions, clean uniforms & interface match
      const vsMod = parseGlslModule(vsSrc, 'vertex');
      const fsMod = parseGlslModule(fsSrc, 'fragment');

      for (const [label, mod] of [
        ['vertex', vsMod],
        ['fragment', fsMod],
      ] as const) {
        const fnNames = mod.functions.map((f) => f.name);
        expect(
          new Set(fnNames).size,
          `${label} shader must have zero duplicate function definitions: ${fnNames.join(', ')}`
        ).toBe(fnNames.length);
        expect(fnNames.filter((n) => n === 'main')).toHaveLength(1);
      }

      interface UniformDecl {
        type: string;
        arrayLen: number | null;
      }

      const parseUniformDecls = (
        declarations: string[],
        label: string
      ): Map<string, UniformDecl> => {
        const map = new Map<string, UniformDecl>();
        for (const decl of declarations) {
          if (!/^uniform\b/.test(decl)) continue;
          const m = decl.match(
            /^uniform\s+(?:(?:highp|mediump|lowp)\s+)?([A-Za-z_]\w*)\s+([A-Za-z_]\w*)(?:\s*\[\s*(\d+)\s*\])?$/
          );
          expect(m, `${label}: malformed uniform declaration '${decl}'`).not.toBeNull();
          const name = m![2];
          expect(map.has(name), `${label}: duplicate uniform '${name}'`).toBe(false);
          map.set(name, {
            type: m![1],
            arrayLen: m![3] !== undefined ? Number(m![3]) : null,
          });
        }
        return map;
      };

      const vsUniforms = parseUniformDecls(vsMod.declarations, 'vertex');
      const fsUniforms = parseUniformDecls(fsMod.declarations, 'fragment');

      // Validate uniform declarations, usage in shader bodies, and undeclared u* reference guard
      const checkUniformReferences = (
        mod: ReturnType<typeof parseGlslModule>,
        uniforms: Map<string, UniformDecl>,
        label: string
      ): void => {
        const allBodies = mod.functions.map((f) => f.body).join('\n');
        for (const name of uniforms.keys()) {
          expect(
            new RegExp(`\\b${name}\\b`).test(allBodies),
            `${label}: declared uniform '${name}' is never referenced`
          ).toBe(true);
        }

        const scalarTypes =
          '(?:float|int|uint|bool|vec[234]|ivec[234]|uvec[234]|bvec[234]|mat[234](?:x[234])?)';
        const localDeclRe = new RegExp(`\\b(?:const\\s+)?${scalarTypes}\\s+([A-Za-z_]\\w*)`, 'g');
        for (const fn of mod.functions) {
          const locals = new Set<string>();
          for (const rawParam of fn.params.split(',')) {
            const pm = rawParam
              .trim()
              .match(/^(?:(?:in|out|inout|const)\s+)*[A-Za-z_]\w*\s+([A-Za-z_]\w*)(?:\s*\[\s*\d*\s*\])?$/);
            if (pm) locals.add(pm[1]);
          }
          let lm: RegExpExecArray | null;
          localDeclRe.lastIndex = 0;
          while ((lm = localDeclRe.exec(fn.body)) !== null) {
            locals.add(lm[1]);
          }
          for (const sv of extractStructDeclaratorsFromCode(fn.body, mod.structNames)) {
            locals.add(sv);
          }

          const refRe = /\b(u[A-Z]\w*)\b/g;
          let rm: RegExpExecArray | null;
          while ((rm = refRe.exec(fn.body)) !== null) {
            const ident = rm[1];
            if (locals.has(ident)) continue;
            expect(
              uniforms.has(ident),
              `${label}:${fn.name}: referenced uniform-like identifier '${ident}' is not declared as uniform`
            ).toBe(true);
          }
        }
      };

      checkUniformReferences(vsMod, vsUniforms, 'vertex');
      checkUniformReferences(fsMod, fsUniforms, 'fragment');

      // Merge VS + FS uniforms (shared uniforms like uQuadRect must match exact type & array length)
      const allUniforms = new Map<string, UniformDecl>(vsUniforms);
      for (const [name, info] of fsUniforms) {
        const existing = allUniforms.get(name);
        if (existing) {
          expect(existing, `shared uniform '${name}' type mismatch between VS and FS`).toEqual(info);
        } else {
          allUniforms.set(name, info);
        }
      }
      expect(allUniforms.size).toBeGreaterThanOrEqual(20);

      // Bijection between declared shader uniforms and gl.getUniformLocation calls on every WebGL2 layer
      expect(okHarness.uniformLookupsByContext).toHaveLength(2);
      for (const lookups of okHarness.uniformLookupsByContext) {
        for (const [name, info] of allUniforms) {
          const matched =
            info.arrayLen !== null
              ? lookups.has(`${name}[0]`) || lookups.has(name)
              : lookups.has(name);
          expect(matched, `declared uniform '${name}' missing getUniformLocation lookup`).toBe(true);
        }
        for (const rawLookup of lookups) {
          const baseName = rawLookup.replace(/\[0\]$/, '');
          expect(
            allUniforms.has(baseName),
            `getUniformLocation('${rawLookup}') has no matching shader uniform declaration`
          ).toBe(true);
        }
      }

      // VS -> FS interface matching (`out` in VS matches `in` in FS with identical type)
      const parseInterfaceVars = (decls: string[], qualifier: 'in' | 'out') => {
        const map = new Map<string, string>();
        const re = new RegExp(`^${qualifier}\\s+([A-Za-z_]\\w*)\\s+([A-Za-z_]\\w*)$`);
        for (const d of decls) {
          const m = d.match(re);
          if (m) map.set(m[2], m[1]);
        }
        return map;
      };
      const vsOuts = parseInterfaceVars(vsMod.declarations, 'out');
      const fsIns = parseInterfaceVars(fsMod.declarations, 'in');
      expect(vsOuts.size).toBeGreaterThanOrEqual(2);
      expect(fsIns).toEqual(vsOuts);
    } finally {
      glEngine.dispose();
      okHarness.restore();
    }

    // Zero residual canvases, contexts, shaders, or programs after WebGL2 dispose()
    expect(document.body.querySelectorAll('canvas')).toHaveLength(0);
    expect(glEngine.getStats().backend).toBe('none');
    const okStats = okHarness.getStats();
    expect(okStats.contextsCreated).toBe(2);
    expect(okStats.loseContextCalls).toBe(okStats.contextsCreated);
    expect(okStats.shadersDeleted).toBe(okStats.shadersCreated);
    expect(okStats.programsDeleted).toBe(okStats.programsCreated);

    // 2. Shader COMPILE_STATUS === false -> graceful Canvas2D fallback (both fragment & vertex compile failure)
    for (const failType of [FRAGMENT_SHADER, VERTEX_SHADER] as const) {
      const failHarness = installShaderTestHarness(failType);
      const fbEngine = new GlassPointLightEngine(document);
      try {
        expect(() => {
          fbEngine.syncSurface(makeSurfaceDescriptor());
          fbEngine.setCursor(240, 160, true, true);
        }).not.toThrow();

        expect(fbEngine.getStats().backend).toBe('canvas2d');
        expect(fbEngine.getStats().visibleLitSurfaces).toBe(1);

        // Exactly ONE Canvas2D fallback canvas with mix-blend-mode: screen & zero orphan WebGL canvases
        const canvases = Array.from(document.body.querySelectorAll<HTMLCanvasElement>('canvas'));
        expect(canvases).toHaveLength(1);
        expect(canvases[0].getAttribute('data-apogee-owned')).toBe('1');
        expect(canvases[0].style.getPropertyValue('mix-blend-mode')).toBe('screen');
        expect(Number(canvases[0].style.zIndex)).toBe(DEFAULT_POINT_LIGHT_OVERLAY_Z_INDEX);

        // Failed WebGL2 context & shaders were released immediately (no leak even before dispose())
        const preDisposeStats = failHarness.getStats();
        expect(preDisposeStats.contextsCreated).toBe(1);
        expect(preDisposeStats.loseContextCalls).toBe(1);
        expect(preDisposeStats.shadersDeleted).toBe(preDisposeStats.shadersCreated);
        expect(preDisposeStats.programsCreated).toBe(0);
        expect(preDisposeStats.ctx2dDrawCalls).toBeGreaterThanOrEqual(1);
        expect(preDisposeStats.getImageDataCalls).toBe(0);

        // dispose() removes fallback canvas cleanly and is idempotent
        expect(() => {
          fbEngine.dispose();
          fbEngine.dispose();
        }).not.toThrow();
        expect(document.body.querySelectorAll('canvas')).toHaveLength(0);
        expect(fbEngine.getStats().backend).toBe('none');
        expect(failHarness.getStats().loseContextCalls).toBe(failHarness.getStats().contextsCreated);
      } finally {
        fbEngine.dispose();
        failHarness.restore();
      }
    }
  });

  it('uses unified shape- and size-invariant local (dn, dt) 3D-elevated collimation across all shapes, preserves corner wrap and zero drift, binds uCollimation=0.8 uniformly, with zero ESSL struct-ternary violations', () => {
    expect(DEFAULT_POINT_LIGHT_CONFIG.collimation).toBe(0.8);

    const recorded: RecordedUniformCalls = {
      collimationByShapeKind: [],
      renderRoles: [],
      scissorClearCount: 0,
      draws: [],
      shaderSources: [],
    };
    restoreWebGL = installMockWebGL2(recorded);

    interface TestRect {
      left: number;
      top: number;
      width: number;
      height: number;
    }

    const squareRect: TestRect = { left: 200, top: 150, width: 410, height: 410 };
    const composerRect: TestRect = { left: 240, top: 760, width: 960, height: 80 };
    const bubbleRect: TestRect = { left: 320, top: 300, width: 766, height: 40 };
    const consoleRect: TestRect = { left: 1060, top: 48, width: 340, height: 800 };
    const lPanelRect: TestRect = { left: 0, top: 0, width: 1440, height: 900 };
    const hollowRect: TestRect = { left: 400, top: 200, width: 400, height: 300 };
    const openTopRect: TestRect = { left: 300, top: 100, width: 500, height: 48 };
    const openSidesRect: TestRect = { left: 310, top: 580, width: 520, height: 64 };

    const mountSurface = (rect: TestRect): HTMLDivElement => {
      const el = document.createElement('div');
      mockRect(el, rect);
      document.body.appendChild(el);
      return el;
    };

    const squareEl = mountSurface(squareRect);
    const composerEl = mountSurface(composerRect);
    const bubbleEl = mountSurface(bubbleRect);
    const consoleEl = mountSurface(consoleRect);
    const lPanelEl = mountSurface(lPanelRect);
    const hollowEl = mountSurface(hollowRect);
    const openTopEl = mountSurface(openTopRect);
    const openSidesEl = mountSurface(openSidesRect);

    const makeDesc = (
      element: HTMLElement,
      rect: TestRect,
      shape?: SoftGlassShape,
      cornerRadius = 16
    ) => ({
      element,
      enabled: true,
      culledByViewport: false,
      localWidth: rect.width,
      localHeight: rect.height,
      quantizedWidth: rect.width,
      quantizedHeight: rect.height,
      cornerRadius,
      squircleExponent: 2.8,
      bevelWidth: 24,
      shape,
    });

    const engine = new GlassPointLightEngine(document);
    try {
      engine.syncSurface(makeDesc(squareEl, squareRect));
      engine.syncSurface(makeDesc(composerEl, composerRect, { kind: 'rect' }));
      engine.syncSurface(
        makeDesc(bubbleEl, bubbleRect, {
          kind: 'rect',
          openEdges: { top: false, right: false, bottom: false, left: false },
        })
      );
      engine.syncSurface(makeDesc(consoleEl, consoleRect, { kind: 'rect' }));
      engine.syncSurface(
        makeDesc(
          lPanelEl,
          lPanelRect,
          {
            kind: 'l-panel',
            orientation: 'top-left',
            armWidth: 260,
            armHeight: 46,
            innerCornerRadius: 12,
          },
          0
        )
      );
      engine.syncSurface(
        makeDesc(hollowEl, hollowRect, {
          kind: 'hollow-rect',
          inset: 32,
          innerCornerRadius: 12,
        })
      );
      engine.syncSurface(
        makeDesc(openTopEl, openTopRect, {
          kind: 'rect',
          openEdges: { top: true },
        })
      );
      engine.syncSurface(
        makeDesc(openSidesEl, openSidesRect, {
          kind: 'rect',
          openEdges: { left: true, right: true },
        })
      );

      // Cursor positioned so every surface lies within radius * 1.45 (= 667px)
      engine.setCursor(720, 450, true, true);
      expect(engine.getStats().backend).toBe('webgl2');
      expect(engine.getStats().visibleLitSurfaces).toBe(8);
    } finally {
      engine.dispose();
    }

    // 1. Capture live fragment shaders passed to gl.shaderSource (one per WebGL2 canvas layer)
    const fragmentSources = (recorded.shaderSources ?? []).filter((src) =>
      /\buniform\s+float\s+uCollimation\s*;/.test(src)
    );
    expect(fragmentSources).toHaveLength(2);
    expect(fragmentSources[0]).toBe(fragmentSources[1]);

    const fsRaw = fragmentSources[0];
    expect(fsRaw).toMatch(/^#version 300 es\r?\n/);

    // Strip GLSL comments so comment text cannot spoof executable shader assertions
    const fsCode = fsRaw
      .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
      .replace(/\/\/[^\n]*/g, '');

    // 2. Verify executable local (dn, dt) 3D-elevated collimation equations & forbid legacy cardCenter/localCenter/cToLight
    const requiredSteps = [
      /\bfloat\s+dn\s*=\s*dot\s*\(\s*toLight2D\s*,\s*Nout\s*\)\s*;/,
      /\bfloat\s+dt\s*=\s*length\s*\(\s*toLight2D\s*-\s*dn\s*\*\s*Nout\s*\)\s*;/,
      /\bfloat\s+colLever\s*=\s*uCollimation\s*\*\s*uLightZ\s*\*\s*0\.85\s*;/,
      /\bfloat\s+outRamp\s*=\s*dn\s*>\s*0\.0\s*\?\s*\(\s*dn\s*\/\s*\(\s*dn\s*\+\s*8\.0\s*\)\s*\)\s*:\s*0\.0\s*;/,
      /\bfloat\s+effDnOut\s*=\s*dn\s*\+\s*colLever\s*\*\s*outRamp\s*;/,
      /\bfloat\s+effLenOut\s*=\s*length\s*\(\s*vec2\s*\(\s*effDnOut\s*,\s*dt\s*\)\s*\)\s*;/,
      /\bfloat\s+ndotl\s*=\s*effLenOut\s*>\s*1e-4\s*\?\s*\(\s*effDnOut\s*\/\s*effLenOut\s*\)\s*:\s*0\.0\s*;/,
    ];
    let prevOffset = -1;
    for (const re of requiredSteps) {
      const m = re.exec(fsCode);
      expect(m, `live fragment shader missing executable statement ${re}`).not.toBeNull();
      expect(m!.index).toBeGreaterThan(prevOffset);
      prevOffset = m!.index;
    }
    expect(fsCode).not.toMatch(/\b(cardCenter|localCenter|cToLight)\b/);

    // Verify zero ESSL 3.00 struct-valued ternary violations on the captured live fragment shader
    const structNames = new Set<string>();
    for (const m of fsCode.matchAll(/\bstruct\s+([A-Za-z_]\w*)\s*\{/g)) {
      structNames.add(m[1]);
    }
    expect(structNames.size).toBeGreaterThanOrEqual(1);

    const structTokens = new Set<string>(structNames);
    for (const st of structNames) {
      // Functions returning struct & variables/parameters declared with struct type
      for (const m of fsCode.matchAll(new RegExp(`\\b${st}\\b\\s+([A-Za-z_]\\w*)`, 'g'))) {
        structTokens.add(m[1]);
      }
    }
    const unwrapParens = (expr: string): string => {
      let cur = expr.trim();
      while (cur.startsWith('(') && cur.endsWith(')')) {
        let d = 0;
        let all = true;
        for (let k = 0; k < cur.length; k += 1) {
          if (cur[k] === '(') d += 1;
          else if (cur[k] === ')') {
            d -= 1;
            if (d === 0 && k < cur.length - 1) {
              all = false;
              break;
            }
          }
        }
        if (!all) break;
        cur = cur.slice(1, -1).trim();
      }
      return cur;
    };
    const isStructExpr = (branch: string): boolean => {
      const e = unwrapParens(branch);
      const bare = e.match(/^([A-Za-z_]\w*)$/);
      if (bare) return structTokens.has(bare[1]);
      const call = e.match(/^([A-Za-z_]\w*)\s*\(/);
      if (call) {
        let d = 0;
        let close = -1;
        for (let k = e.indexOf('('); k < e.length; k += 1) {
          if (e[k] === '(') d += 1;
          else if (e[k] === ')') {
            d -= 1;
            if (d === 0) {
              close = k;
              break;
            }
          }
        }
        if (close === e.length - 1) return structTokens.has(call[1]);
      }
      return false;
    };
    const structTernaryViolations: string[] = [];
    for (let q = 0; q < fsCode.length; q += 1) {
      if (fsCode[q] !== '?') continue;
      let pD = 0;
      let bD = 0;
      let cD = 0;
      let nestQ = 0;
      let colon = -1;
      for (let j = q + 1; j < fsCode.length; j += 1) {
        const ch = fsCode[j];
        if (ch === '(') pD += 1;
        else if (ch === ')') {
          if (pD === 0) break;
          pD -= 1;
        } else if (ch === '[') bD += 1;
        else if (ch === ']') {
          if (bD === 0) break;
          bD -= 1;
        } else if (ch === '{') cD += 1;
        else if (ch === '}') {
          if (cD === 0) break;
          cD -= 1;
        } else if (pD === 0 && bD === 0 && cD === 0) {
          if (ch === '?') nestQ += 1;
          else if (ch === ':') {
            if (nestQ > 0) nestQ -= 1;
            else {
              colon = j;
              break;
            }
          }
        }
      }
      expect(colon, `unmatched '?' in fragment shader at offset ${q}`).toBeGreaterThan(q);
      const trueBr = fsCode.slice(q + 1, colon).trim();
      pD = 0;
      bD = 0;
      cD = 0;
      nestQ = 0;
      let endIdx = fsCode.length;
      for (let j = colon + 1; j < fsCode.length; j += 1) {
        const ch = fsCode[j];
        if (ch === '(') pD += 1;
        else if (ch === ')') {
          if (pD === 0) {
            endIdx = j;
            break;
          }
          pD -= 1;
        } else if (ch === '[') bD += 1;
        else if (ch === ']') {
          if (bD === 0) {
            endIdx = j;
            break;
          }
          bD -= 1;
        } else if (ch === '{') cD += 1;
        else if (ch === '}') {
          if (cD === 0) {
            endIdx = j;
            break;
          }
          cD -= 1;
        } else if (pD === 0 && bD === 0 && cD === 0) {
          if (ch === '?') nestQ += 1;
          else if (ch === ':') {
            if (nestQ > 0) nestQ -= 1;
            else {
              endIdx = j;
              break;
            }
          } else if (ch === ';' || ch === ',') {
            endIdx = j;
            break;
          }
        }
      }
      const falseBr = fsCode.slice(colon + 1, endIdx).trim();
      if (isStructExpr(trueBr)) structTernaryViolations.push(`true branch: ${trueBr}`);
      if (isStructExpr(falseBr)) structTernaryViolations.push(`false branch: ${falseBr}`);
    }
    expect(structTernaryViolations).toEqual([]);

    // 3. Verify live uCollimation uniform bindings across closed rects vs non-convex / open-edge surfaces
    const draws = recorded.draws ?? [];
    const drawsFor = (rect: TestRect) =>
      draws.filter(
        (d) =>
          d.quadRect[0] === rect.left &&
          d.quadRect[1] === rect.top &&
          d.quadRect[2] === rect.width &&
          d.quadRect[3] === rect.height
      );

    for (const [label, rect] of [
      ['square 410x410', squareRect],
      ['composer 960x80', composerRect],
      ['bubble 766x40', bubbleRect],
      ['console 340x800', consoleRect],
    ] as const) {
      const surfaceDraws = drawsFor(rect);
      expect(surfaceDraws.some((d) => d.renderRole === 0), `${label}: missing rim draw`).toBe(true);
      expect(surfaceDraws.some((d) => d.renderRole === 1), `${label}: missing dodge draw`).toBe(true);
      for (const d of surfaceDraws) {
        expect(d.shapeKind, `${label}: expected analytical rect shapeKind=3`).toBe(3);
        expect(d.collimation, `${label}: closed rect must bind uCollimation=0.8`).toBeCloseTo(0.8, 6);
      }
    }

    for (const [label, rect, expectedKind] of [
      ['l-panel', lPanelRect, 2],
      ['hollow-rect', hollowRect, 1],
      ['open-top rect', openTopRect, 3],
      ['open-sides rect', openSidesRect, 3],
    ] as const) {
      const surfaceDraws = drawsFor(rect);
      expect(surfaceDraws.some((d) => d.renderRole === 0), `${label}: missing rim draw`).toBe(true);
      expect(surfaceDraws.some((d) => d.renderRole === 1), `${label}: missing dodge draw`).toBe(true);
      for (const d of surfaceDraws) {
        expect(d.shapeKind, `${label}: unexpected shapeKind`).toBe(expectedKind);
        expect(d.collimation, `${label}: unified local collimation must bind uCollimation=0.8`).toBeCloseTo(
          0.8,
          6
        );
      }
    }

    // 4. Evaluate exact shader unified local (dn, dt) collimation math across square, wide, tall, and l-panel surfaces
    const evalShaderCollimation = (
      _rect: TestRect,
      lightPos: readonly [number, number],
      worldPos: readonly [number, number],
      nOut: readonly [number, number],
      collimation = DEFAULT_POINT_LIGHT_CONFIG.collimation
    ) => {
      const uLightZ = DEFAULT_POINT_LIGHT_CONFIG.zHeight;
      const toLightX = lightPos[0] - worldPos[0];
      const toLightY = lightPos[1] - worldPos[1];
      const dn = toLightX * nOut[0] + toLightY * nOut[1];
      const dt = Math.hypot(toLightX - dn * nOut[0], toLightY - dn * nOut[1]);
      const colLever = collimation * uLightZ * 0.85;
      const outRamp = dn > 0 ? dn / (dn + 8) : 0;
      const effDnOut = dn + colLever * outRamp;
      const effLenOut = Math.hypot(effDnOut, dt);
      const ndotl = effLenOut > 1e-4 ? effDnOut / effLenOut : 0;
      return { dn, dt, colLever, effDnOut, ndotl };
    };

    // 4a. Shape- & size-invariance: identical local (dn, dt) produces bit-identical ndotl across all shapes & aspect ratios
    const invSqrt2 = Math.SQRT1_2;
    for (const [dnVal, dtVal] of [
      [8, 0],
      [8, 30],
      [8, 50],
      [8, 120],
      [24, 60],
      [-10, 20],
    ] as const) {
      const ref = evalShaderCollimation(
        lPanelRect,
        [257 + dnVal, 500 + dtVal],
        [257, 500],
        [1, 0]
      );
      const compRes = evalShaderCollimation(
        composerRect,
        [composerRect.left - dnVal, composerRect.top + 40 + dtVal],
        [composerRect.left, composerRect.top + 40],
        [-1, 0]
      );
      const bubRes = evalShaderCollimation(
        bubbleRect,
        [bubbleRect.left + 200 + dtVal, bubbleRect.top - dnVal],
        [bubbleRect.left + 200, bubbleRect.top],
        [0, -1]
      );
      const sqRes = evalShaderCollimation(
        squareRect,
        [squareRect.left + 205 + dtVal, squareRect.top + 410 + dnVal],
        [squareRect.left + 205, squareRect.top + 410],
        [0, 1]
      );
      expect(compRes.ndotl).toBeCloseTo(ref.ndotl, 12);
      expect(bubRes.ndotl).toBeCloseTo(ref.ndotl, 12);
      expect(sqRes.ndotl).toBeCloseTo(ref.ndotl, 12);
    }

    // 4b. Zero drift & symmetric decay along straight edges of 960x80 Composer, 766x40 Bubble, and 340x800 Console
    const compLeft = composerRect.left;
    const compRight = composerRect.left + composerRect.width;
    const compTop = composerRect.top;
    const compBottom = composerRect.top + composerRect.height;

    for (const cursorX of [compLeft + 40, compLeft + 210, compLeft + 480, compRight - 80]) {
      const atCursor = evalShaderCollimation(
        composerRect,
        [cursorX, compBottom + 8],
        [cursorX, compBottom],
        [0, 1]
      );
      expect(atCursor.ndotl).toBeCloseTo(1.0, 12);
      for (const delta of [0.5, 2, 12, 48, 180]) {
        const leftSample = evalShaderCollimation(
          composerRect,
          [cursorX, compBottom + 8],
          [cursorX - delta, compBottom],
          [0, 1]
        );
        const rightSample = evalShaderCollimation(
          composerRect,
          [cursorX, compBottom + 8],
          [cursorX + delta, compBottom],
          [0, 1]
        );
        expect(leftSample.ndotl).toBeLessThan(atCursor.ndotl);
        expect(rightSample.ndotl).toBeLessThan(atCursor.ndotl);
        expect(leftSample.ndotl).toBeCloseTo(rightSample.ndotl, 12);
      }
      expect(
        evalShaderCollimation(composerRect, [cursorX, compTop - 8], [cursorX, compTop], [0, -1])
          .ndotl
      ).toBeCloseTo(1.0, 12);
    }

    // 45-degree corner wrap stays centered at 1.0 when light lies along outward corner normal
    expect(
      evalShaderCollimation(
        composerRect,
        [compRight + 8 * invSqrt2, compBottom + 8 * invSqrt2],
        [compRight, compBottom],
        [invSqrt2, invSqrt2]
      ).ndotl
    ).toBeCloseTo(1.0, 12);
    expect(
      evalShaderCollimation(
        composerRect,
        [compLeft - 8 * invSqrt2, compBottom + 8 * invSqrt2],
        [compLeft, compBottom],
        [-invSqrt2, invSqrt2]
      ).ndotl
    ).toBeCloseTo(1.0, 12);
  });

  it('binds uLightInside across closed rects, open-outer l-panel, hollow-rect & excludeRect cutouts, locks defaults, and verifies TIR waveguide + 3D crest shader continuity', () => {
    setViewportSize(1870, 1032);

    // 0. Locked defaults remain strictly untouched and deeply frozen
    expect(Object.keys(SOFT_GLASS_BASE_OPTICS)).toHaveLength(37);
    expect(Object.isFrozen(SOFT_GLASS_BASE_OPTICS)).toBe(true);
    expect(SOFT_GLASS_BASE_OPTICS).toEqual({
      blurRadius: 15.0,
      ambientScatterMix: 0.8,
      ambientScatterRadius: 140,
      linearLight: false,
      saturation: 1.44,
      brightness: 1.05,
      contrast: 1.0,
      frostLift: 0.102,
      frostGamma: 2.0,
      tintColor: '#ffffff',
      tintOpacity: 0,
      bloomStrength: 0.1,
      bloomThreshold: 0.56,
      bloomRadius: 0,
      rimWidth: 2.02,
      rimInnerHaloWidth: 3.0,
      rimSampleBlur: 6.5,
      rimInwardShift: 125,
      rimLensingBlur: 32,
      rimLensingMix: 0.74,
      rimAmbientMix: 0.16,
      rimBrightness: 1.3,
      rimLift: 0.05,
      rimSaturation: 1.36,
      rimIntensity: 0.96,
      rimDirectionalAngle: 145,
      rimDirectionalBias: 1,
      rimSpecularBoost: 0.34,
      refractionStrength: 185,
      bevelWidth: 24,
      chromaticDispersion: 4.5,
      blueNoiseStrength: 0.008,
      outerShadowOpacity: 0,
      webgpuBlurPasses: 4,
      webgpuBlurOffset: 1.65,
      webgpuVibrancy: 1.35,
      webgpuBloomStrength: 0.32,
    });
    expect(Object.isFrozen(DEFAULT_POINT_LIGHT_CONFIG)).toBe(true);
    expect(Object.isFrozen(DEFAULT_POINT_LIGHT_CONFIG.sectorStops)).toBe(true);
    for (const stop of DEFAULT_POINT_LIGHT_CONFIG.sectorStops) {
      expect(Object.isFrozen(stop)).toBe(true);
    }
    expect(DEFAULT_POINT_LIGHT_CONFIG).toEqual(POINT_LIGHT_PRESETS['prism-sectoral']);
    expect(DEFAULT_POINT_LIGHT_CONFIG).toEqual({
      enabled: true,
      zHeight: 96,
      radius: 460,
      intensity: 1.08,
      bevelSpecular: 1.25,
      bevelRoughness: 0.22,
      frostedScatter: 0.56,
      rimWidth: 2.1,
      collimation: 0.8,
      orthogonalDim: 0.12,
      volumetricDodge: 0.8,
      colorMode: 'sectoral',
      solidColor: '#fffdf7',
      sectorStops: [
        { angleDeg: 0, color: '#ff6b8b' },
        { angleDeg: 60, color: '#ffca64' },
        { angleDeg: 120, color: '#88f27a' },
        { angleDeg: 180, color: '#4de8e0' },
        { angleDeg: 240, color: '#6e9bff' },
        { angleDeg: 300, color: '#d97bff' },
      ],
      sectorRotationDeg: 0,
      damping: 18,
    });

    const recorded: RecordedUniformCalls = {
      collimationByShapeKind: [],
      renderRoles: [],
      scissorClearCount: 0,
      draws: [],
      shaderSources: [],
    };
    restoreWebGL = installMockWebGL2(recorded);

    interface TestRect {
      left: number;
      top: number;
      width: number;
      height: number;
    }

    const mountSurface = (rect: TestRect): HTMLDivElement => {
      const el = document.createElement('div');
      mockRect(el, rect);
      document.body.appendChild(el);
      return el;
    };

    const readLightInsideForRect = (
      setCursorFn: (x: number, y: number) => void,
      rect: TestRect,
      x: number,
      y: number,
      label: string
    ): { lightInside: number; shapeKind: number; collimation: number } => {
      recorded.draws!.length = 0;
      setCursorFn(x, y);
      const matching = recorded.draws!.filter(
        (d) =>
          d.quadRect[0] === rect.left &&
          d.quadRect[1] === rect.top &&
          d.quadRect[2] === rect.width &&
          d.quadRect[3] === rect.height
      );
      const rimDraw = matching.find((d) => d.renderRole === 0);
      const dodgeDraw = matching.find((d) => d.renderRole === 1);
      expect(rimDraw, `${label}: missing uRenderRole=0 rim draw`).toBeDefined();
      expect(dodgeDraw, `${label}: missing uRenderRole=1 dodge draw`).toBeDefined();
      expect(Number.isFinite(rimDraw!.lightInside), `${label}: uLightInside must be bound`).toBe(true);
      expect(dodgeDraw!.lightInside, `${label}: rim & dodge passes must bind identical uLightInside`).toBe(
        rimDraw!.lightInside
      );
      return {
        lightInside: rimDraw!.lightInside!,
        shapeKind: rimDraw!.shapeKind,
        collimation: rimDraw!.collimation,
      };
    };

    const composerRect: TestRect = { left: 455, top: 880, width: 960, height: 80 };
    const regionARect: TestRect = { left: 0, top: 0, width: 1870, height: 1032 };
    const hollowRect: TestRect = { left: 100, top: 100, width: 400, height: 300 };
    const excludeRectBox: TestRect = { left: 600, top: 100, width: 400, height: 300 };
    const fiveExcludeBox: TestRect = { left: 1100, top: 100, width: 400, height: 300 };

    const regionAShape: SoftGlassShape = {
      kind: 'l-panel',
      orientation: 'top-left',
      armWidth: 257,
      armHeight: 46,
      innerCornerRadius: 12,
      openEdges: { top: true, right: true, bottom: true, left: true },
    };

    const composerEl = mountSurface(composerRect);
    const regionAEl = mountSurface(regionARect);
    const hollowEl = mountSurface(hollowRect);
    const excludeEl = mountSurface(excludeRectBox);
    const fiveExcludeEl = mountSurface(fiveExcludeBox);

    const sidebarTrajectoryValues = new Map<number, number>();
    let composerOutsideTopLightInside = Number.NaN;

    const plEngine = new GlassPointLightEngine(document);
    try {
      // 1a. Closed rect (960x80 Composer, r=20)
      plEngine.syncSurface({
        element: composerEl,
        enabled: true,
        culledByViewport: false,
        localWidth: composerRect.width,
        localHeight: composerRect.height,
        quantizedWidth: composerRect.width,
        quantizedHeight: composerRect.height,
        cornerRadius: 20,
        squircleExponent: 2.8,
        bevelWidth: 24,
        shape: { kind: 'rect' },
      });

      const probeComposer = (x: number, y: number, label: string) =>
        readLightInsideForRect(
          (cx, cy) => plEngine.setCursor(cx, cy, true, true),
          composerRect,
          x,
          y,
          `composer ${label}`
        );

      // Deep inside (>= 18px from all edges) => uLightInside === 1.0
      for (const [label, x, y] of [
        ['center (depth=40)', composerRect.left + 480, composerRect.top + 40],
        ['top inner plateau (depth=18)', composerRect.left + 200, composerRect.top + 18],
        ['bottom inner plateau (depth=18)', composerRect.left + 760, composerRect.top + 62],
        ['left inner plateau (depth=40)', composerRect.left + 40, composerRect.top + 40],
      ] as const) {
        const res = probeComposer(x, y, label);
        expect(res.shapeKind).toBe(3);
        expect(res.collimation).toBeCloseTo(0.8, 6);
        expect(res.lightInside, label).toBe(1.0);
      }

      // On the boundary (depth = 0): straight edges AND 45-deg rounded corner arc => strictly in (0.15, 0.35)
      const cornerArcInset45 = 20 * (1 - Math.SQRT1_2);
      expect(
        Math.abs(
          evaluateShapeSdf(
            cornerArcInset45,
            cornerArcInset45,
            composerRect.width,
            composerRect.height,
            20,
            2.8,
            { kind: 'rect' }
          ).distance
        )
      ).toBeLessThan(1e-6);

      for (const [label, x, y] of [
        ['top straight edge', composerRect.left + 480, composerRect.top],
        ['bottom straight edge', composerRect.left + 480, composerRect.top + 80],
        ['left straight edge', composerRect.left, composerRect.top + 40],
        ['right straight edge', composerRect.left + 960, composerRect.top + 40],
        ['top-left 45-deg corner arc', composerRect.left + cornerArcInset45, composerRect.top + cornerArcInset45],
      ] as const) {
        const res = probeComposer(x, y, label);
        expect(res.lightInside, `${label} > 0.15`).toBeGreaterThan(0.15);
        expect(res.lightInside, `${label} < 0.35`).toBeLessThan(0.35);
      }

      // Outside (>= 8px outside), including inside the bounding box yet >= 8px outside rounded corner arcs!
      expect(
        evaluateShapeSdf(0.1, 0.1, composerRect.width, composerRect.height, 20, 2.8, { kind: 'rect' })
          .distance
      ).toBeGreaterThanOrEqual(8);

      for (const [label, x, y] of [
        ['8px above top edge', composerRect.left + 480, composerRect.top - 8],
        ['70px above top edge', composerRect.left + 480, composerRect.top - 70],
        ['24px below bottom edge', composerRect.left + 480, composerRect.top + 80 + 24],
        ['8px left of left edge', composerRect.left - 8, composerRect.top + 40],
        ['16px right of right edge', composerRect.left + 960 + 16, composerRect.top + 40],
        ['inside bbox, outside top-left r=20 corner arc', composerRect.left + 0.1, composerRect.top + 0.1],
        ['inside bbox, outside top-right r=20 corner arc', composerRect.left + 960 - 0.1, composerRect.top + 0.1],
        ['inside bbox, outside bottom-left r=20 corner arc', composerRect.left + 0.1, composerRect.top + 80 - 0.1],
        ['inside bbox, outside bottom-right r=20 corner arc', composerRect.left + 960 - 0.1, composerRect.top + 80 - 0.1],
      ] as const) {
        const res = probeComposer(x, y, label);
        expect(res.lightInside, label).toBe(0.0);
        if (label === '70px above top edge') {
          composerOutsideTopLightInside = res.lightInside;
        }
      }

      // 1b. Open-outer l-panel (Region A 1870x1032, armW=257, armH=46, rIn=12, openEdges: all 4)
      plEngine.detachSurface(composerEl);
      plEngine.syncSurface({
        element: regionAEl,
        enabled: true,
        culledByViewport: false,
        localWidth: regionARect.width,
        localHeight: regionARect.height,
        quantizedWidth: regionARect.width,
        quantizedHeight: regionARect.height,
        cornerRadius: 0,
        squircleExponent: 2.8,
        bevelWidth: 24,
        shape: regionAShape,
      });

      const probeRegionA = (x: number, y: number, label: string) =>
        readLightInsideForRect(
          (cx, cy) => plEngine.setCursor(cx, cy, true, true),
          regionARect,
          x,
          y,
          `regionA ${label}`
        );

      // Inside left sidebar & top titlebar (plus near open outer screen edges) => uLightInside === 1.0
      for (const [label, x, y] of [
        ['inside left sidebar', 120, 500],
        ['inside top titlebar', 900, 20],
        ['near open left screen edge', 4, 500],
        ['near open top screen edge', 900, 4],
      ] as const) {
        const res = probeRegionA(x, y, label);
        expect(res.shapeKind).toBe(2);
        expect(res.collimation).toBeCloseTo(0.8, 5);
        expect(res.lightInside, label).toBe(1.0);
      }

      // Inside Region B chat notch => uLightInside === 0.0
      for (const [label, x, y] of [
        ['Region B chat center', 800, 500],
        ['Region B near inner concave corner', 275, 65],
      ] as const) {
        const res = probeRegionA(x, y, label);
        expect(res.lightInside, label).toBe(0.0);
      }

      // Monotonic crossing of sidebar inner edge x = 257: 230 -> 245 -> 257 -> 265 -> 280
      const crossingXs = [230, 245, 257, 265, 280] as const;
      const crossingVals = crossingXs.map((x) => {
        const v = probeRegionA(x, 500, `crossing x=${x}`).lightInside;
        sidebarTrajectoryValues.set(x, v);
        return v;
      });
      expect(crossingVals[0]).toBe(1.0); // x = 230
      expect(crossingVals[1]).toBeLessThan(1.0); // x = 245
      expect(crossingVals[1]).toBeGreaterThan(crossingVals[2]);
      expect(crossingVals[2]).toBeGreaterThan(0.15); // x = 257 (depth = 0)
      expect(crossingVals[2]).toBeLessThan(0.35);
      expect(crossingVals[3]).toBe(0.0); // x = 265 (depth = -8)
      expect(crossingVals[4]).toBe(0.0); // x = 280
      for (let i = 0; i < crossingVals.length - 1; i++) {
        expect(crossingVals[i]).toBeGreaterThanOrEqual(crossingVals[i + 1]);
      }

      // Intermediate outer-ramp point x = 261 (lightSdf = +4) proves smooth Hermite tail, no hard cliff at 0
      const x261Val = probeRegionA(261, 500, 'outer ramp x=261').lightInside;
      expect(x261Val).toBeGreaterThan(0.0);
      expect(x261Val).toBeLessThan(crossingVals[2]);

      // Capture additional trajectory points for live shader numerical evaluation
      for (const x of [180, 240, 244, 248, 252, 255, 256, 258, 260, 340]) {
        sidebarTrajectoryValues.set(x, probeRegionA(x, 500, `traj x=${x}`).lightInside);
      }
      expect(sidebarTrajectoryValues.get(180)).toBe(1.0);
      expect(sidebarTrajectoryValues.get(340)).toBe(0.0);

      // 1c. Cutouts: hollow-rect hole & rect with excludeRects (both analytical <=4 and fallback >4)
      plEngine.detachSurface(regionAEl);
      plEngine.syncSurface({
        element: hollowEl,
        enabled: true,
        culledByViewport: false,
        localWidth: hollowRect.width,
        localHeight: hollowRect.height,
        quantizedWidth: hollowRect.width,
        quantizedHeight: hollowRect.height,
        cornerRadius: 20,
        squircleExponent: 2.8,
        bevelWidth: 24,
        shape: { kind: 'hollow-rect', inset: 48, innerCornerRadius: 12 },
      });

      const probeHollow = (x: number, y: number, label: string) =>
        readLightInsideForRect(
          (cx, cy) => plEngine.setCursor(cx, cy, true, true),
          hollowRect,
          x,
          y,
          `hollow ${label}`
        );

      expect(probeHollow(hollowRect.left + 200, hollowRect.top + 150, 'hole center').lightInside).toBe(0.0);
      expect(probeHollow(hollowRect.left + 60, hollowRect.top + 150, 'hole inner edge +12px').lightInside).toBe(0.0);
      const hollowLeftFrame = probeHollow(hollowRect.left + 24, hollowRect.top + 150, 'solid left bar');
      const hollowTopFrame = probeHollow(hollowRect.left + 200, hollowRect.top + 24, 'solid top bar');
      expect(hollowLeftFrame.shapeKind).toBe(1);
      expect(hollowLeftFrame.lightInside).toBeGreaterThan(0.5);
      expect(hollowTopFrame.lightInside).toBeGreaterThan(0.5);

      plEngine.detachSurface(hollowEl);
      plEngine.syncSurface({
        element: excludeEl,
        enabled: true,
        culledByViewport: false,
        localWidth: excludeRectBox.width,
        localHeight: excludeRectBox.height,
        quantizedWidth: excludeRectBox.width,
        quantizedHeight: excludeRectBox.height,
        cornerRadius: 16,
        squircleExponent: 2.8,
        bevelWidth: 24,
        shape: { kind: 'rect' },
        excludeRects: [{ x: 120, y: 80, width: 160, height: 140, radius: 10 }],
      });

      const probeExclude = (x: number, y: number, label: string) =>
        readLightInsideForRect(
          (cx, cy) => plEngine.setCursor(cx, cy, true, true),
          excludeRectBox,
          x,
          y,
          `excludeRect ${label}`
        );

      expect(
        probeExclude(excludeRectBox.left + 200, excludeRectBox.top + 150, 'cutout center').lightInside
      ).toBe(0.0);
      expect(
        probeExclude(excludeRectBox.left + 130, excludeRectBox.top + 150, '10px inside cutout').lightInside
      ).toBe(0.0);
      expect(
        probeExclude(excludeRectBox.left + 60, excludeRectBox.top + 150, 'solid left glass').lightInside
      ).toBeGreaterThan(0.5);
      expect(
        probeExclude(excludeRectBox.left + 340, excludeRectBox.top + 150, 'solid right glass').lightInside
      ).toBeGreaterThan(0.5);

      // 5 excludeRects (> 4 triggers uShapeKind=0 texture fallback) MUST still honor cutout uLightInside=0.0
      plEngine.detachSurface(excludeEl);
      plEngine.syncSurface({
        element: fiveExcludeEl,
        enabled: true,
        culledByViewport: false,
        localWidth: fiveExcludeBox.width,
        localHeight: fiveExcludeBox.height,
        quantizedWidth: fiveExcludeBox.width,
        quantizedHeight: fiveExcludeBox.height,
        cornerRadius: 16,
        squircleExponent: 2.8,
        bevelWidth: 24,
        shape: { kind: 'rect' },
        excludeRects: [
          { x: 30, y: 30, width: 50, height: 50, radius: 4 },
          { x: 100, y: 30, width: 50, height: 50, radius: 4 },
          { x: 170, y: 30, width: 50, height: 50, radius: 4 },
          { x: 240, y: 30, width: 50, height: 50, radius: 4 },
          { x: 140, y: 140, width: 120, height: 100, radius: 8 },
        ],
      });
      const fallbackCutout = readLightInsideForRect(
        (cx, cy) => plEngine.setCursor(cx, cy, true, true),
        fiveExcludeBox,
        fiveExcludeBox.left + 200,
        fiveExcludeBox.top + 190,
        '5th excludeRect fallback'
      );
      expect(fallbackCutout.shapeKind).toBe(0);
      expect(fallbackCutout.lightInside).toBe(0.0);
      const fallbackSolid = readLightInsideForRect(
        (cx, cy) => plEngine.setCursor(cx, cy, true, true),
        fiveExcludeBox,
        fiveExcludeBox.left + 60,
        fiveExcludeBox.top + 220,
        '5-excludeRect solid glass'
      );
      expect(fallbackSolid.shapeKind).toBe(0);
      expect(fallbackSolid.lightInside).toBeGreaterThan(0.5);
    } finally {
      plEngine.dispose();
    }

    // End-to-end SoftGlassEngine public facade verification (excludeRects + hollow-rect)
    const facadeEngine = createSoftGlassEngine(document);
    try {
      facadeEngine.attachSurface(excludeEl, {
        preset: 'ide-dark-card',
        viewportCulling: false,
        excludeRects: [{ x: 120, y: 80, width: 160, height: 140, radius: 10 }],
      });
      expect(
        readLightInsideForRect(
          (cx, cy) => facadeEngine.setPointLightCursor(cx, cy, true, true),
          excludeRectBox,
          excludeRectBox.left + 200,
          excludeRectBox.top + 150,
          'SoftGlassEngine exclude cutout'
        ).lightInside
      ).toBe(0.0);
      expect(
        readLightInsideForRect(
          (cx, cy) => facadeEngine.setPointLightCursor(cx, cy, true, true),
          excludeRectBox,
          excludeRectBox.left + 60,
          excludeRectBox.top + 150,
          'SoftGlassEngine solid glass'
        ).lightInside
      ).toBeGreaterThan(0.5);
    } finally {
      facadeEngine.dispose();
    }

    // 2. Capture live fragment shader passed to gl.shaderSource & verify TIR / crest / orthBell equations
    const fragmentSources = (recorded.shaderSources ?? []).filter((src) =>
      /\buniform\s+float\s+uLightInside\s*;/.test(src)
    );
    expect(fragmentSources.length).toBeGreaterThanOrEqual(2);
    expect(fragmentSources[0]).toBe(fragmentSources[1]);

    const fsRaw = fragmentSources[0];
    expect(fsRaw).toMatch(/^#version 300 es\r?\n/);

    // Strip GLSL comments so comments cannot spoof executable code assertions
    const fsCode = fsRaw
      .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
      .replace(/\/\/[^\n]*/g, '');

    const requiredShaderPatterns: ReadonlyArray<readonly [string, RegExp]> = [
      ['uniform float uLightInside;', /\buniform\s+float\s+uLightInside\s*;/],
      [
        'rimFacingIn TIR inward projection',
        /\bfloat\s+rimFacingIn\s*=\s*pow\s*\(\s*clamp\s*\(\s*\(\s*ndotlIn\s*\+\s*wrap\s*\)\s*\/\s*\(\s*1\.0\s*\+\s*wrap\s*\)\s*,\s*0\.0\s*,\s*1\.0\s*\)\s*,\s*wrapExp\s*\)\s*;/,
      ],
      ['rimInTerm uLightInside gating', /\bfloat\s+rimInTerm\s*=\s*rimFacingIn\s*\*\s*0\.52\s*\*\s*uLightInside\s*;/],
      [
        'anisotropic sigN',
        /\bfloat\s+sigN\s*=\s*dn\s*<\s*0\.0\s*\?\s*mix\s*\(\s*8\.0\s*,\s*max\s*\(\s*10\.0\s*,\s*uLightZ\s*\*\s*0\.20\s*\)\s*,\s*uLightInside\s*\)\s*:\s*max\s*\(\s*12\.0\s*,\s*uLightZ\s*\*\s*0\.16\s*\)\s*;/,
      ],
      [
        'anisotropic sigT',
        /\bfloat\s+sigT\s*=\s*max\s*\(\s*16\.0\s*,\s*mix\s*\(\s*uLightZ\s*\*\s*0\.22\s*,\s*uLightZ\s*\*\s*0\.55\s*,\s*clamp\s*\(\s*uCollimation\s*\/\s*0\.8\s*,\s*0\.0\s*,\s*1\.0\s*\)\s*\)\s*\)\s*;/,
      ],
      [
        'rimCrest 3D anisotropic overhead bridge',
        /\bfloat\s+rimCrest\s*=\s*exp\s*\(\s*-0\.5\s*\*\s*\(\s*rn\s*\*\s*rn\s*\+\s*rt\s*\*\s*rt\s*\)\s*\)\s*\*\s*mix\s*\(\s*0\.92\s*,\s*0\.52\s*,\s*uLightInside\s*\)\s*;/,
      ],
      [
        'rimFacing max merge',
        /\bfloat\s+rimFacing\s*=\s*max\s*\(\s*max\s*\(\s*rimFacingOut\s*,\s*rimInTerm\s*\)\s*,\s*rimCrest\s*\)\s*;/,
      ],
      [
        'rimOpp (1.0 - uLightInside) gating',
        /\bfloat\s+rimOpp\s*=\s*pow\s*\(\s*max\s*\(\s*0\.0\s*,\s*-ndotlLocal\s*\)\s*,\s*2\.5\s*\)\s*\*\s*0\.025\s*\*\s*\(\s*1\.0\s*-\s*uLightInside\s*\)\s*\*\s*clamp\s*\(\s*1\.0\s*-\s*dist2D\s*\/\s*max\s*\(\s*1\.0\s*,\s*uLightRadius\s*\*\s*1\.45\s*\)\s*,\s*0\.0\s*,\s*1\.0\s*\)\s*;/,
      ],
      [
        'orthBell unified facing-wall suppression + interior attenuation',
        /\bfloat\s+orthBell\s*=\s*exp\s*\(\s*-0\.5\s*\*\s*\(\s*orthRatio\s*\*\s*orthRatio\s*\)\s*\)\s*\*\s*\(\s*1\.0\s*-\s*clamp\s*\(\s*rimFacing\s*\*\s*2\.2\s*,\s*0\.0\s*,\s*1\.0\s*\)\s*\)\s*\*\s*\(\s*1\.0\s*-\s*smoothstep\s*\(\s*0\.0\s*,\s*12\.0\s*,\s*dn\s*\)\s*\)\s*\*\s*\(\s*1\.0\s*-\s*uLightInside\s*\*\s*0\.75\s*\)\s*;/,
      ],
    ];
    for (const [desc, re] of requiredShaderPatterns) {
      expect(fsCode, `live fragment shader missing ${desc}`).toMatch(re);
    }

    // Zero ESSL 3.00 struct-valued ternary violations on the captured live fragment shader
    const structNames = new Set<string>();
    for (const m of fsCode.matchAll(/\bstruct\s+([A-Za-z_]\w*)\s*\{/g)) {
      structNames.add(m[1]);
    }
    expect(structNames.size).toBeGreaterThanOrEqual(1);
    const structTokens = new Set<string>(structNames);
    for (const st of structNames) {
      for (const m of fsCode.matchAll(new RegExp(`\\b${st}\\b\\s+([A-Za-z_]\\w*)`, 'g'))) {
        structTokens.add(m[1]);
      }
    }
    const isStructBranch = (raw: string): boolean => {
      let cur = raw.trim();
      while (cur.startsWith('(') && cur.endsWith(')')) {
        let depth = 0;
        let wrapsAll = true;
        for (let k = 0; k < cur.length; k += 1) {
          if (cur[k] === '(') depth += 1;
          else if (cur[k] === ')') {
            depth -= 1;
            if (depth === 0 && k < cur.length - 1) {
              wrapsAll = false;
              break;
            }
          }
        }
        if (!wrapsAll) break;
        cur = cur.slice(1, -1).trim();
      }
      const ident = cur.match(/^([A-Za-z_]\w*)$/);
      if (ident) return structTokens.has(ident[1]);
      const call = cur.match(/^([A-Za-z_]\w*)\s*\(/);
      if (call) {
        let depth = 0;
        let close = -1;
        for (let k = cur.indexOf('('); k < cur.length; k += 1) {
          if (cur[k] === '(') depth += 1;
          else if (cur[k] === ')') {
            depth -= 1;
            if (depth === 0) {
              close = k;
              break;
            }
          }
        }
        if (close === cur.length - 1) return structTokens.has(call[1]);
      }
      return false;
    };
    const structTernaryErrors: string[] = [];
    for (let q = 0; q < fsCode.length; q += 1) {
      if (fsCode[q] !== '?') continue;
      let pD = 0;
      let bD = 0;
      let cD = 0;
      let nestQ = 0;
      let colon = -1;
      for (let j = q + 1; j < fsCode.length; j += 1) {
        const ch = fsCode[j];
        if (ch === '(') pD += 1;
        else if (ch === ')') {
          if (pD === 0) break;
          pD -= 1;
        } else if (ch === '[') bD += 1;
        else if (ch === ']') {
          if (bD === 0) break;
          bD -= 1;
        } else if (ch === '{') cD += 1;
        else if (ch === '}') {
          if (cD === 0) break;
          cD -= 1;
        } else if (pD === 0 && bD === 0 && cD === 0) {
          if (ch === '?') nestQ += 1;
          else if (ch === ':') {
            if (nestQ > 0) nestQ -= 1;
            else {
              colon = j;
              break;
            }
          }
        }
      }
      expect(colon, `unmatched '?' at offset ${q}`).toBeGreaterThan(q);
      const trueBr = fsCode.slice(q + 1, colon).trim();
      pD = 0;
      bD = 0;
      cD = 0;
      nestQ = 0;
      let endIdx = fsCode.length;
      for (let j = colon + 1; j < fsCode.length; j += 1) {
        const ch = fsCode[j];
        if (ch === '(') pD += 1;
        else if (ch === ')') {
          if (pD === 0) {
            endIdx = j;
            break;
          }
          pD -= 1;
        } else if (ch === '[') bD += 1;
        else if (ch === ']') {
          if (bD === 0) {
            endIdx = j;
            break;
          }
          bD -= 1;
        } else if (ch === '{') cD += 1;
        else if (ch === '}') {
          if (cD === 0) {
            endIdx = j;
            break;
          }
          cD -= 1;
        } else if (pD === 0 && bD === 0 && cD === 0) {
          if (ch === '?') nestQ += 1;
          else if (ch === ':') {
            if (nestQ > 0) nestQ -= 1;
            else {
              endIdx = j;
              break;
            }
          } else if (ch === ';' || ch === ',') {
            endIdx = j;
            break;
          }
        }
      }
      const falseBr = fsCode.slice(colon + 1, endIdx).trim();
      if (isStructBranch(trueBr)) structTernaryErrors.push(`true: ${trueBr}`);
      if (isStructBranch(falseBr)) structTernaryErrors.push(`false: ${falseBr}`);
    }
    expect(structTernaryErrors).toEqual([]);

    // 3. Numerical evaluation of the shader's rimFacing / rimOpp / orthBell along cursor crossing
    const clampVal = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
    const mixVal = (a: number, b: number, t: number): number => a + (b - a) * t;
    const smoothstepVal = (e0: number, e1: number, x: number): number => {
      const t = clampVal((x - e0) / (e1 - e0), 0.0, 1.0);
      return t * t * (3.0 - 2.0 * t);
    };

    const evalShaderTir = (opts: {
      quadRect: TestRect;
      lightPos: readonly [number, number];
      worldPos: readonly [number, number];
      nOut: readonly [number, number];
      collimation: number;
      lightInside: number;
    }) => {
      const { lightPos, worldPos, nOut, collimation, lightInside } = opts;
      const uLightZ = DEFAULT_POINT_LIGHT_CONFIG.zHeight;
      const uLightRadius = DEFAULT_POINT_LIGHT_CONFIG.radius;
      const uRoughness = DEFAULT_POINT_LIGHT_CONFIG.bevelRoughness;

      const toLightX = lightPos[0] - worldPos[0];
      const toLightY = lightPos[1] - worldPos[1];
      const dist2D = Math.hypot(toLightX, toLightY);

      const dn = toLightX * nOut[0] + toLightY * nOut[1];
      const dt = Math.hypot(toLightX - dn * nOut[0], toLightY - dn * nOut[1]);
      const colLever = collimation * uLightZ * 0.85;
      const outRamp = dn > 0.0 ? dn / (dn + 8.0) : 0.0;
      const effDnOut = dn + colLever * outRamp;
      const effLenOut = Math.hypot(effDnOut, dt);
      const ndotl = effLenOut > 1e-4 ? effDnOut / effLenOut : 0.0;

      const ndotlLocal = dist2D > 1e-4 ? dn / dist2D : 0.0;
      const inDist = Math.max(0.0, -dn);
      const effDnIn =
        inDist + colLever * 0.48 * (inDist / (inDist + 8.0)) * Math.exp(-inDist / 38.0);
      const effLenIn = Math.hypot(effDnIn, dt);
      const ndotlIn = effLenIn > 1e-4 ? effDnIn / effLenIn : 0.0;

      const rClamp = clampVal(uRoughness, 0.04, 0.85);
      const wrap = mixVal(0.02, 0.30, rClamp);
      const wrapExp = mixVal(2.15, 1.05, rClamp);

      const rimFacingOut = Math.pow(clampVal((ndotl + wrap) / (1.0 + wrap), 0.0, 1.0), wrapExp);
      const rimFacingIn = Math.pow(clampVal((ndotlIn + wrap) / (1.0 + wrap), 0.0, 1.0), wrapExp);
      const rimInTerm = rimFacingIn * 0.52 * lightInside;
      const sigN =
        dn < 0.0
          ? mixVal(8.0, Math.max(10.0, uLightZ * 0.20), lightInside)
          : Math.max(12.0, uLightZ * 0.16);
      const sigT = Math.max(
        16.0,
        mixVal(uLightZ * 0.22, uLightZ * 0.55, clampVal(collimation / 0.8, 0.0, 1.0))
      );
      const rn = dn / sigN;
      const rt = dt / sigT;
      const rimCrest = Math.exp(-0.5 * (rn * rn + rt * rt)) * mixVal(0.92, 0.52, lightInside);
      const rimFacing = Math.max(Math.max(rimFacingOut, rimInTerm), rimCrest);

      const rimOpp =
        Math.pow(Math.max(0.0, -ndotlLocal), 2.5) *
        0.025 *
        (1.0 - lightInside) *
        clampVal(1.0 - dist2D / Math.max(1.0, uLightRadius * 1.45), 0.0, 1.0);

      const orthRatio = ndotl / 0.34;
      const orthBell =
        Math.exp(-0.5 * (orthRatio * orthRatio)) *
        (1.0 - clampVal(rimFacing * 2.2, 0.0, 1.0)) *
        (1.0 - smoothstepVal(0.0, 12.0, dn)) *
        (1.0 - lightInside * 0.75);

      return { dist2D, rimFacingOut, rimFacingIn, rimInTerm, rimCrest, rimFacing, rimOpp, orthBell };
    };

    // 3a. Deep inside sidebar (x = 180, bound uLightInside === 1.0):
    //     nearest facing edge (257, 500) achieves strong smooth TIR highlight (>= 0.45 vs old 0.025),
    //     while far perpendicular segments (160px along the wall) decay cleanly (< 0.15, zero wireframe outline)
    const unifiedColl = DEFAULT_POINT_LIGHT_CONFIG.collimation;
    const uInside180 = sidebarTrajectoryValues.get(180)!;
    expect(uInside180).toBe(1.0);
    const nearestInside = evalShaderTir({
      quadRect: regionARect,
      lightPos: [180, 500],
      worldPos: [257, 500],
      nOut: [1, 0],
      collimation: unifiedColl,
      lightInside: uInside180,
    });
    expect(nearestInside.rimFacing).toBeGreaterThanOrEqual(0.45);
    expect(nearestInside.rimOpp).toBe(0);

    const wallOffsets = [0, 40, 80, 120, 160, 240] as const;
    let prevWallFacing = Number.POSITIVE_INFINITY;
    for (const dy of wallOffsets) {
      const wallSample = evalShaderTir({
        quadRect: regionARect,
        lightPos: [180, 500],
        worldPos: [257, 500 + dy],
        nOut: [1, 0],
        collimation: unifiedColl,
        lightInside: uInside180,
      });
      expect(wallSample.rimFacing).toBeLessThan(prevWallFacing);
      prevWallFacing = wallSample.rimFacing;
    }
    const farWallBelow = evalShaderTir({
      quadRect: regionARect,
      lightPos: [180, 500],
      worldPos: [257, 500 + 160],
      nOut: [1, 0],
      collimation: unifiedColl,
      lightInside: uInside180,
    });
    const farWallAbove = evalShaderTir({
      quadRect: regionARect,
      lightPos: [180, 500],
      worldPos: [257, 500 - 160],
      nOut: [1, 0],
      collimation: unifiedColl,
      lightInside: uInside180,
    });
    expect(farWallBelow.rimFacing).toBeLessThan(0.15);
    expect(farWallAbove.rimFacing).toBeLessThan(0.15);
    expect(farWallBelow.rimFacing).toBeCloseTo(farWallAbove.rimFacing, 12);

    // Verify orthBell 75% interior attenuation on a perpendicular edge segment (dn = 0, ndotl = 0)
    const orthInside = evalShaderTir({
      quadRect: regionARect,
      lightPos: [180, 500],
      worldPos: [180, 46],
      nOut: [1, 0], // perpendicular to vertical ray (0, 454)
      collimation: unifiedColl,
      lightInside: 1.0,
    });
    const orthOutside = evalShaderTir({
      quadRect: regionARect,
      lightPos: [180, 500],
      worldPos: [180, 46],
      nOut: [1, 0],
      collimation: unifiedColl,
      lightInside: 0.0,
    });
    expect(orthOutside.orthBell).toBeGreaterThan(0.9);
    expect(orthInside.orthBell).toBeCloseTo(orthOutside.orthBell * 0.25, 6);

    // 3b. Crossing the sidebar edge (x = 257, dist2D = 0): rimFacing >= 0.65 (zero dark pinhole/dead spot)
    const uEdge257 = sidebarTrajectoryValues.get(257)!;
    const atEdge = evalShaderTir({
      quadRect: regionARect,
      lightPos: [257, 500],
      worldPos: [257, 500],
      nOut: [1, 0],
      collimation: unifiedColl,
      lightInside: uEdge257,
    });
    expect(atEdge.dist2D).toBe(0);
    // Without rimCrest, dist2D=0 would collapse into a dark pinhole (< 0.01)
    expect(Math.max(atEdge.rimFacingOut, atEdge.rimInTerm)).toBeLessThan(0.01);
    expect(atEdge.rimCrest).toBeGreaterThanOrEqual(0.65);
    expect(atEdge.rimFacing).toBeGreaterThanOrEqual(0.65);

    // Continuous trajectory x = 180 -> 257 -> 340 never drops into a dead spot at the nearest edge point
    for (const x of [180, 230, 240, 244, 245, 248, 252, 255, 256, 257, 258, 260, 265, 280, 340]) {
      const sample = evalShaderTir({
        quadRect: regionARect,
        lightPos: [x, 500],
        worldPos: [257, 500],
        nOut: [1, 0],
        collimation: unifiedColl,
        lightInside: sidebarTrajectoryValues.get(x)!,
      });
      expect(sample.rimFacing, `dead-spot check at x=${x}`).toBeGreaterThanOrEqual(0.45);
    }

    // 3c. Strictly outside (lightSdf >= +8px, uLightInside = 0):
    //     far opposing edge (dist2D >= 140px) receives exact zero TIR boost, retaining only <= 0.025 dipole bounce
    const uOutside340 = sidebarTrajectoryValues.get(340)!;
    expect(uOutside340).toBe(0.0);
    const farOpposingSidebarWall = evalShaderTir({
      quadRect: regionARect,
      lightPos: [340, 500],
      worldPos: [0, 500],
      nOut: [-1, 0],
      collimation: unifiedColl,
      lightInside: uOutside340,
    });
    expect(farOpposingSidebarWall.dist2D).toBeGreaterThanOrEqual(140);
    expect(farOpposingSidebarWall.rimInTerm).toBe(0);
    expect(farOpposingSidebarWall.rimFacing).toBeLessThan(1e-6);
    expect(farOpposingSidebarWall.rimOpp).toBeGreaterThan(0);
    expect(farOpposingSidebarWall.rimOpp).toBeLessThanOrEqual(0.025);

    expect(composerOutsideTopLightInside).toBe(0.0);
    const farOpposingComposerBottom = evalShaderTir({
      quadRect: composerRect,
      lightPos: [composerRect.left + 480, composerRect.top - 70],
      worldPos: [composerRect.left + 480, composerRect.top + 80],
      nOut: [0, 1],
      collimation: DEFAULT_POINT_LIGHT_CONFIG.collimation,
      lightInside: composerOutsideTopLightInside,
    });
    expect(farOpposingComposerBottom.dist2D).toBe(150);
    expect(farOpposingComposerBottom.rimInTerm).toBe(0);
    expect(farOpposingComposerBottom.rimFacing).toBeLessThan(1e-6);
    expect(farOpposingComposerBottom.rimOpp).toBeGreaterThan(0);
    expect(farOpposingComposerBottom.rimOpp).toBeLessThanOrEqual(0.025);
  });

  it('enforces uQuadPad & ancestor-clamped scissor isolation across render roles/shapes, uniform-control-flow derivatives, and 4x RGSS + outward micro-bloom optics', () => {
    const baseOpticsSnapshot = structuredClone(SOFT_GLASS_BASE_OPTICS);
    const pointLightSnapshot = structuredClone(DEFAULT_POINT_LIGHT_CONFIG);

    const vpW = 1440;
    const vpH = 900;
    setViewportSize(vpW, vpH);
    const origDprDesc = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 1 });

    const recorded: RecordedUniformCalls = {
      collimationByShapeKind: [],
      renderRoles: [],
      scissorClearCount: 0,
      draws: [],
      shaderSources: [],
    };
    restoreWebGL = installMockWebGL2(recorded);

    type RectBox = { left: number; top: number; width: number; height: number };

    const findRoleDraw = (
      draws: ReadonlyArray<RecordedDrawCall>,
      rect: RectBox,
      role: 0 | 1 | 2,
      label: string
    ): RecordedDrawCall => {
      const hit = draws.find(
        (d) =>
          d.renderRole === role &&
          d.quadRect[0] === rect.left &&
          d.quadRect[1] === rect.top &&
          d.quadRect[2] === rect.width &&
          d.quadRect[3] === rect.height
      );
      expect(hit, `${label}: missing uRenderRole=${role} draw`).toBeDefined();
      return hit!;
    };

    const assertAllDrawsValid = (
      draws: ReadonlyArray<RecordedDrawCall>,
      fbW: number,
      fbH: number,
      label: string
    ): void => {
      expect(draws.length, `${label}: expected non-empty draw list`).toBeGreaterThan(0);
      for (let i = 0; i < draws.length; i += 1) {
        const d = draws[i];
        expect(Number.isFinite(d.quadPad), `${label}[${i}]: uQuadPad must be bound`).toBe(true);
        if (d.renderRole === 1 || d.renderRole === 2 || d.shapeKind === 0) {
          expect(
            d.quadPad,
            `${label}[${i}]: role=${d.renderRole} shapeKind=${d.shapeKind} must bind uQuadPad=0`
          ).toBe(0);
        } else {
          expect(
            d.quadPad,
            `${label}[${i}]: analytical role=0 shapeKind=${d.shapeKind} must bind uQuadPad=6`
          ).toBe(6);
        }
        expect(d.scissor, `${label}[${i}]: scissor must be active`).not.toBeNull();
        const [sx, sy, sw, sh] = d.scissor!;
        expect(sx, `${label}[${i}]: scissor x >= 0`).toBeGreaterThanOrEqual(0);
        expect(sy, `${label}[${i}]: scissor y >= 0`).toBeGreaterThanOrEqual(0);
        expect(sw, `${label}[${i}]: scissor w > 0`).toBeGreaterThan(0);
        expect(sh, `${label}[${i}]: scissor h > 0`).toBeGreaterThan(0);
        expect(sx + sw, `${label}[${i}]: scissor x+w <= fbW`).toBeLessThanOrEqual(fbW);
        expect(sy + sh, `${label}[${i}]: scissor y+h <= fbH`).toBeLessThanOrEqual(fbH);
      }
    };

    try {
      // ---------------------------------------------------------------------------
      // 1. uQuadPad & Scissor Isolation Across Render Roles, Scroll Ancestors & Shapes
      // ---------------------------------------------------------------------------
      const regionARect: RectBox = { left: 0, top: 0, width: vpW, height: vpH };
      const topLeftEdgeRect: RectBox = { left: 2, top: 3, width: 180, height: 90 };
      const bottomRightEdgeRect: RectBox = { left: 1258, top: 807, width: 180, height: 90 };
      const scrollBoxRect: RectBox = { left: 300, top: 120, width: 420, height: 280 };
      // Scroll ancestor has 2px border + 14px scrollbar gutter -> inner clip box [302, 122, 706, 398]
      const scrollTopLeftBubbleRect: RectBox = { left: 296, top: 118, width: 220, height: 64 };
      const scrollBotRightBubbleRect: RectBox = { left: 492, top: 342, width: 210, height: 54 };
      const composerRect: RectBox = { left: 400, top: 520, width: 520, height: 80 };
      const popoverRect: RectBox = { left: 460, top: 430, width: 260, height: 150 };
      const hollowRect: RectBox = { left: 760, top: 440, width: 240, height: 140 };
      const fallback5ExcludeRect: RectBox = { left: 500, top: 460, width: 320, height: 180 };

      const regionAEl = document.createElement('div');
      regionAEl.style.position = 'fixed';
      regionAEl.style.zIndex = '-1';
      mockRect(regionAEl, regionARect);

      const topLeftEdgeEl = document.createElement('div');
      topLeftEdgeEl.style.position = 'fixed';
      topLeftEdgeEl.style.zIndex = '5';
      mockRect(topLeftEdgeEl, topLeftEdgeRect);

      const bottomRightEdgeEl = document.createElement('div');
      bottomRightEdgeEl.style.position = 'fixed';
      bottomRightEdgeEl.style.zIndex = '6';
      mockRect(bottomRightEdgeEl, bottomRightEdgeRect);

      const scrollContainer = document.createElement('div');
      scrollContainer.style.position = 'relative';
      scrollContainer.style.zIndex = '10';
      scrollContainer.style.overflow = 'auto';
      mockRect(scrollContainer, scrollBoxRect);
      Object.defineProperty(scrollContainer, 'clientLeft', { configurable: true, value: 2 });
      Object.defineProperty(scrollContainer, 'clientTop', { configurable: true, value: 2 });
      Object.defineProperty(scrollContainer, 'clientWidth', { configurable: true, value: 404 });
      Object.defineProperty(scrollContainer, 'clientHeight', { configurable: true, value: 276 });

      const scrollTopLeftBubble = document.createElement('div');
      mockRect(scrollTopLeftBubble, scrollTopLeftBubbleRect);
      const scrollBotRightBubble = document.createElement('div');
      mockRect(scrollBotRightBubble, scrollBotRightBubbleRect);
      scrollContainer.append(scrollTopLeftBubble, scrollBotRightBubble);

      const composerEl = document.createElement('div');
      composerEl.style.position = 'relative';
      composerEl.style.zIndex = '20';
      mockRect(composerEl, composerRect);

      const hollowEl = document.createElement('div');
      hollowEl.style.position = 'relative';
      hollowEl.style.zIndex = '25';
      mockRect(hollowEl, hollowRect);

      const popoverEl = document.createElement('div');
      popoverEl.style.position = 'fixed';
      popoverEl.style.zIndex = '6000';
      mockRect(popoverEl, popoverRect);

      const fallback5El = document.createElement('div');
      fallback5El.style.position = 'fixed';
      fallback5El.style.zIndex = '7000';
      mockRect(fallback5El, fallback5ExcludeRect);

      document.body.append(
        regionAEl,
        topLeftEdgeEl,
        bottomRightEdgeEl,
        scrollContainer,
        composerEl,
        hollowEl,
        popoverEl,
        fallback5El
      );

      const regionAShape: SoftGlassShape = {
        kind: 'l-panel',
        orientation: 'top-left',
        armWidth: 257,
        armHeight: 46,
        innerCornerRadius: 12,
        openEdges: { top: true, right: true, bottom: true, left: true },
      };

      const plEngine = new GlassPointLightEngine(document);
      try {
        plEngine.syncSurface({
          element: regionAEl,
          enabled: true,
          culledByViewport: false,
          localWidth: regionARect.width,
          localHeight: regionARect.height,
          quantizedWidth: regionARect.width,
          quantizedHeight: regionARect.height,
          cornerRadius: 0,
          squircleExponent: 2.8,
          bevelWidth: 24,
          shape: regionAShape,
        });
        plEngine.syncSurface({
          element: topLeftEdgeEl,
          enabled: true,
          culledByViewport: false,
          localWidth: topLeftEdgeRect.width,
          localHeight: topLeftEdgeRect.height,
          quantizedWidth: topLeftEdgeRect.width,
          quantizedHeight: topLeftEdgeRect.height,
          cornerRadius: 14,
          squircleExponent: 2.8,
          bevelWidth: 24,
          shape: { kind: 'rect' },
        });
        plEngine.syncSurface({
          element: bottomRightEdgeEl,
          enabled: true,
          culledByViewport: false,
          localWidth: bottomRightEdgeRect.width,
          localHeight: bottomRightEdgeRect.height,
          quantizedWidth: bottomRightEdgeRect.width,
          quantizedHeight: bottomRightEdgeRect.height,
          cornerRadius: 14,
          squircleExponent: 2.8,
          bevelWidth: 24,
          shape: { kind: 'rect' },
        });
        plEngine.syncSurface({
          element: scrollTopLeftBubble,
          enabled: true,
          culledByViewport: false,
          localWidth: scrollTopLeftBubbleRect.width,
          localHeight: scrollTopLeftBubbleRect.height,
          quantizedWidth: scrollTopLeftBubbleRect.width,
          quantizedHeight: scrollTopLeftBubbleRect.height,
          cornerRadius: 16,
          squircleExponent: 2.8,
          bevelWidth: 24,
          shape: { kind: 'rect' },
        });
        plEngine.syncSurface({
          element: scrollBotRightBubble,
          enabled: true,
          culledByViewport: false,
          localWidth: scrollBotRightBubbleRect.width,
          localHeight: scrollBotRightBubbleRect.height,
          quantizedWidth: scrollBotRightBubbleRect.width,
          quantizedHeight: scrollBotRightBubbleRect.height,
          cornerRadius: 16,
          squircleExponent: 2.8,
          bevelWidth: 24,
          shape: { kind: 'rect' },
        });
        plEngine.syncSurface({
          element: composerEl,
          enabled: true,
          culledByViewport: false,
          localWidth: composerRect.width,
          localHeight: composerRect.height,
          quantizedWidth: composerRect.width,
          quantizedHeight: composerRect.height,
          cornerRadius: 20,
          squircleExponent: 2.8,
          bevelWidth: 24,
          shape: { kind: 'rect' },
        });
        plEngine.syncSurface({
          element: hollowEl,
          enabled: true,
          culledByViewport: false,
          localWidth: hollowRect.width,
          localHeight: hollowRect.height,
          quantizedWidth: hollowRect.width,
          quantizedHeight: hollowRect.height,
          cornerRadius: 18,
          squircleExponent: 2.8,
          bevelWidth: 24,
          shape: { kind: 'hollow-rect', inset: 36, innerCornerRadius: 10 },
        });
        plEngine.syncSurface({
          element: popoverEl,
          enabled: true,
          culledByViewport: false,
          localWidth: popoverRect.width,
          localHeight: popoverRect.height,
          quantizedWidth: popoverRect.width,
          quantizedHeight: popoverRect.height,
          cornerRadius: 16,
          squircleExponent: 2.8,
          bevelWidth: 24,
          shape: { kind: 'rect' },
        });
        plEngine.syncSurface({
          element: fallback5El,
          enabled: true,
          culledByViewport: false,
          localWidth: fallback5ExcludeRect.width,
          localHeight: fallback5ExcludeRect.height,
          quantizedWidth: fallback5ExcludeRect.width,
          quantizedHeight: fallback5ExcludeRect.height,
          cornerRadius: 14,
          squircleExponent: 2.8,
          bevelWidth: 24,
          shape: { kind: 'rect' },
          excludeRects: [
            { x: 16, y: 16, width: 32, height: 32, radius: 4 },
            { x: 64, y: 16, width: 32, height: 32, radius: 4 },
            { x: 112, y: 16, width: 32, height: 32, radius: 4 },
            { x: 160, y: 16, width: 32, height: 32, radius: 4 },
            { x: 208, y: 16, width: 32, height: 32, radius: 4 },
          ],
        });

        // Frame A (cursor at central cluster: lights Region A, top-left edge, scroll bubbles, composer, hollow, popover, fallback5)
        recorded.draws!.length = 0;
        plEngine.setCursor(540, 360, true, true);
        const frameA = [...recorded.draws!];
        assertAllDrawsValid(frameA, vpW, vpH, 'dpr=1 central frame');

        // Region A (uShapeKind=2, flush with all 4 viewport bounds): role 0 clamps strictly to [0, 0, 1440, 900]
        const regARim = findRoleDraw(frameA, regionARect, 0, 'regionA');
        const regADodge = findRoleDraw(frameA, regionARect, 1, 'regionA');
        expect(regARim.shapeKind).toBe(2);
        expect(regARim.quadPad).toBe(6);
        expect(regARim.scissor).toEqual([0, 0, vpW, vpH]);
        expect(regADodge.quadPad).toBe(0);
        expect(regADodge.scissor).toEqual([0, 0, vpW, vpH]);

        // Top-left near-viewport card [2, 3, 180, 90]: role 0 clamps left/top to 0 while expanding right/bottom +6
        const tlRim = findRoleDraw(frameA, topLeftEdgeRect, 0, 'topLeftEdge');
        const tlDodge = findRoleDraw(frameA, topLeftEdgeRect, 1, 'topLeftEdge');
        const tlOcc = findRoleDraw(frameA, topLeftEdgeRect, 2, 'topLeftEdge');
        expect(tlRim.quadPad).toBe(6);
        expect(tlRim.scissor).toEqual([0, vpH - 99, 188, 99]);
        expect(tlDodge.quadPad).toBe(0);
        expect(tlDodge.scissor).toEqual([2, vpH - 93, 180, 90]);
        expect(tlOcc.quadPad).toBe(0);
        expect(tlOcc.scissor).toEqual([2, vpH - 93, 180, 90]);

        // Scroll-clipped top-left bubble [296, 118, 220, 64] inside ancClip [302, 122, 706, 398]:
        // unpadded clip = [302..516] x [122..182], halo = [302..522] x [122..188] (NEVER leaks left/top of scroll container!)
        const sb1Rim = findRoleDraw(frameA, scrollTopLeftBubbleRect, 0, 'scrollBubbleTopLeft');
        const sb1Dodge = findRoleDraw(frameA, scrollTopLeftBubbleRect, 1, 'scrollBubbleTopLeft');
        const sb1Occ = findRoleDraw(frameA, scrollTopLeftBubbleRect, 2, 'scrollBubbleTopLeft');
        expect(sb1Rim.quadPad).toBe(6);
        expect(sb1Rim.scissor).toEqual([302, vpH - 188, 220, 66]);
        expect(sb1Dodge.quadPad).toBe(0);
        expect(sb1Dodge.scissor).toEqual([302, vpH - 182, 214, 60]);
        expect(sb1Occ.quadPad).toBe(0);
        expect(sb1Occ.scissor).toEqual([302, vpH - 182, 214, 60]);

        // Scroll-clipped bottom-right bubble [492, 342, 210, 54] (right=702, bottom=396 inside ancClip [302, 122, 706, 398]):
        // unpadded clip = [492..702] x [342..396], halo = [486..706] x [336..398] (clamped strictly at scrollbar right=706 & bottom=398!)
        const sb2Rim = findRoleDraw(frameA, scrollBotRightBubbleRect, 0, 'scrollBubbleBotRight');
        const sb2Dodge = findRoleDraw(frameA, scrollBotRightBubbleRect, 1, 'scrollBubbleBotRight');
        const sb2Occ = findRoleDraw(frameA, scrollBotRightBubbleRect, 2, 'scrollBubbleBotRight');
        expect(sb2Rim.quadPad).toBe(6);
        expect(sb2Rim.scissor).toEqual([486, vpH - 398, 220, 62]);
        expect(sb2Dodge.quadPad).toBe(0);
        expect(sb2Dodge.scissor).toEqual([492, vpH - 396, 210, 54]);
        expect(sb2Occ.quadPad).toBe(0);
        expect(sb2Occ.scissor).toEqual([492, vpH - 396, 210, 54]);

        // Overlapping Composer + Hollow-Rect + Upper Floating Popover:
        // Upper Popover role=2 MUST run strictly before role=0 with uQuadPad=0 and exact unpadded scissor [460, 320, 260, 150]
        const compRim = findRoleDraw(frameA, composerRect, 0, 'composer');
        const compDodge = findRoleDraw(frameA, composerRect, 1, 'composer');
        expect(compRim.quadPad).toBe(6);
        expect(compRim.scissor).toEqual([394, vpH - 606, 532, 92]);
        expect(compDodge.quadPad).toBe(0);
        expect(compDodge.scissor).toEqual([400, vpH - 600, 520, 80]);

        const hollowRim = findRoleDraw(frameA, hollowRect, 0, 'hollowRect');
        const hollowDodge = findRoleDraw(frameA, hollowRect, 1, 'hollowRect');
        const hollowOcc = findRoleDraw(frameA, hollowRect, 2, 'hollowRect');
        expect(hollowRim.shapeKind).toBe(1);
        expect(hollowRim.quadPad).toBe(6);
        expect(hollowRim.scissor).toEqual([754, vpH - 586, 252, 152]);
        expect(hollowDodge.quadPad).toBe(0);
        expect(hollowDodge.scissor).toEqual([760, vpH - 580, 240, 140]);
        expect(hollowOcc.quadPad).toBe(0);
        expect(hollowOcc.scissor).toEqual([760, vpH - 580, 240, 140]);

        const popOccIdx = frameA.findIndex(
          (d) =>
            d.renderRole === 2 &&
            d.quadRect[0] === popoverRect.left &&
            d.quadRect[1] === popoverRect.top
        );
        const popRimIdx = frameA.findIndex(
          (d) =>
            d.renderRole === 0 &&
            d.quadRect[0] === popoverRect.left &&
            d.quadRect[1] === popoverRect.top
        );
        expect(popOccIdx).toBeGreaterThan(-1);
        expect(popRimIdx).toBe(popOccIdx + 1);
        const popOcc = frameA[popOccIdx];
        const popRim = frameA[popRimIdx];
        const popDodge = findRoleDraw(frameA, popoverRect, 1, 'popover');
        expect(popOcc.quadPad).toBe(0);
        expect(popOcc.scissor).toEqual([460, vpH - 580, 260, 150]);
        expect(popRim.quadPad).toBe(6);
        expect(popRim.scissor).toEqual([454, vpH - 586, 272, 162]);
        expect(popDodge.quadPad).toBe(0);
        expect(popDodge.scissor).toEqual([460, vpH - 580, 260, 150]);

        // Fallback uShapeKind=0 (>4 excludeRects), drawn AFTER analytical uQuadPad=6 popover in the same frame:
        // MUST reset uQuadPad=0 & unpadded scissor even on uRenderRole=0 (zero stale carryover, zero out-of-[0,1] tex sample)
        const fbRim = findRoleDraw(frameA, fallback5ExcludeRect, 0, 'fallback5Exclude');
        const fbDodge = findRoleDraw(frameA, fallback5ExcludeRect, 1, 'fallback5Exclude');
        const fbOcc = findRoleDraw(frameA, fallback5ExcludeRect, 2, 'fallback5Exclude');
        expect(fbRim.shapeKind).toBe(0);
        expect(fbRim.quadPad).toBe(0);
        expect(fbRim.scissor).toEqual([500, vpH - 640, 320, 180]);
        expect(fbDodge.shapeKind).toBe(0);
        expect(fbDodge.quadPad).toBe(0);
        expect(fbDodge.scissor).toEqual([500, vpH - 640, 320, 180]);
        expect(fbOcc.shapeKind).toBe(0);
        expect(fbOcc.quadPad).toBe(0);
        expect(fbOcc.scissor).toEqual([500, vpH - 640, 320, 180]);

        // Frame B (cursor near bottom-right viewport edge): verifies right/bottom viewport clamping at [0, fbW] x [0, fbH]
        recorded.draws!.length = 0;
        plEngine.setCursor(1320, 840, true, true);
        const frameB = [...recorded.draws!];
        assertAllDrawsValid(frameB, vpW, vpH, 'dpr=1 bottom-right frame');
        const brRim = findRoleDraw(frameB, bottomRightEdgeRect, 0, 'bottomRightEdge');
        const brDodge = findRoleDraw(frameB, bottomRightEdgeRect, 1, 'bottomRightEdge');
        const brOcc = findRoleDraw(frameB, bottomRightEdgeRect, 2, 'bottomRightEdge');
        expect(brRim.quadPad).toBe(6);
        expect(brRim.scissor).toEqual([1252, 0, 188, 99]);
        expect(brDodge.quadPad).toBe(0);
        expect(brDodge.scissor).toEqual([1258, 3, 180, 90]);
        expect(brOcc.quadPad).toBe(0);
        expect(brOcc.scissor).toEqual([1258, 3, 180, 90]);

        // Frame C (HiDPI dpr=1.5 -> fb=2160x1350): uQuadPad stays 6 CSS px, scissor scales & clamps strictly to [0, fbW]x[0, fbH]
        Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 1.5 });
        window.dispatchEvent(new Event('resize'));
        recorded.draws!.length = 0;
        plEngine.setCursor(540, 360, true, true);
        const frameHiDpi = [...recorded.draws!];
        const fbW15 = Math.round(vpW * 1.5);
        const fbH15 = Math.round(vpH * 1.5);
        assertAllDrawsValid(frameHiDpi, fbW15, fbH15, 'dpr=1.5 frame');
        const sb2HiRim = findRoleDraw(frameHiDpi, scrollBotRightBubbleRect, 0, 'scrollBubbleBotRight dpr=1.5');
        const sb2HiDodge = findRoleDraw(frameHiDpi, scrollBotRightBubbleRect, 1, 'scrollBubbleBotRight dpr=1.5');
        expect(sb2HiRim.quadPad).toBe(6);
        expect(sb2HiRim.scissor).toEqual([
          Math.floor(486 * 1.5),
          fbH15 - Math.ceil(398 * 1.5),
          Math.ceil(706 * 1.5) - Math.floor(486 * 1.5),
          Math.ceil(398 * 1.5) - Math.floor(336 * 1.5),
        ]);
        expect(sb2HiDodge.quadPad).toBe(0);
        expect(sb2HiDodge.scissor).toEqual([
          Math.floor(492 * 1.5),
          fbH15 - Math.ceil(396 * 1.5),
          Math.ceil(702 * 1.5) - Math.floor(492 * 1.5),
          Math.ceil(396 * 1.5) - Math.floor(342 * 1.5),
        ]);
      } finally {
        plEngine.dispose();
      }

      // ---------------------------------------------------------------------------
      // 2. Live Captured VS & FS Conformance, Uniform Control Flow & ESSL 3.00 Safety
      // ---------------------------------------------------------------------------
      const stripGlslComments = (src: string): string =>
        src
          .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
          .replace(/\/\/[^\n]*/g, '');

      const extractBalancedBlock = (code: string, openBraceIdx: number): string => {
        expect(code[openBraceIdx]).toBe('{');
        let depth = 0;
        for (let i = openBraceIdx; i < code.length; i += 1) {
          if (code[i] === '{') depth += 1;
          else if (code[i] === '}') {
            depth -= 1;
            if (depth === 0) {
              return code.slice(openBraceIdx + 1, i);
            }
          }
        }
        throw new Error(`Unclosed GLSL block at offset ${openBraceIdx}`);
      };

      const vsSources = (recorded.shaderSources ?? []).filter((src) => /\bgl_Position\b/.test(src));
      const fsSources = (recorded.shaderSources ?? []).filter((src) => /\bout\s+vec4\s+outColor\s*;/.test(src));
      expect(vsSources.length).toBeGreaterThanOrEqual(2);
      expect(fsSources.length).toBeGreaterThanOrEqual(2);
      expect(vsSources[0]).toBe(vsSources[1]);
      expect(fsSources[0]).toBe(fsSources[1]);

      const vsRaw = vsSources[0];
      const fsRaw = fsSources[0];
      expect(vsRaw).toMatch(/^#version 300 es\r?\n/);
      expect(fsRaw).toMatch(/^#version 300 es\r?\n/);

      const vsCode = stripGlslComments(vsRaw);
      const fsCode = stripGlslComments(fsRaw);

      // Vertex shader contract: uniform float uQuadPad + symmetrical pad + unshifted vCssUv
      expect(vsCode).toMatch(/\buniform\s+float\s+uQuadPad\s*;/);
      expect(vsCode).toMatch(/\bvec2\s+pad\s*=\s*vec2\s*\(\s*uQuadPad\s*\)\s*;/);
      expect(vsCode).toMatch(/\bvec2\s+drawOrigin\s*=\s*uQuadRect\.xy\s*-\s*pad\s*;/);
      expect(vsCode).toMatch(/\bvec2\s+drawSize\s*=\s*uQuadRect\.zw\s*\+\s*pad\s*\*\s*2\.0\s*;/);
      expect(vsCode).toMatch(
        /\bvCssUv\s*=\s*\(\s*worldPos\s*-\s*uQuadRect\.xy\s*\)\s*\/\s*max\s*\(\s*vec2\s*\(\s*1\.0\s*\)\s*,\s*uQuadRect\.zw\s*\)\s*;/
      );

      // Fragment shader uniform-control-flow check: ALL dFdx / dFdy / fwidth calls inside main()
      // MUST execute at brace depth 0 strictly BEFORE the first return; (and zero discard before them).
      const mainMatch = /\bvoid\s+main\s*\(\s*\)\s*\{/.exec(fsCode);
      expect(mainMatch, 'missing void main() in fragment shader').not.toBeNull();
      const mainOpenBrace = mainMatch!.index + mainMatch![0].length - 1;
      const mainBody = extractBalancedBlock(fsCode, mainOpenBrace);
      const mainBodyStart = mainOpenBrace + 1;
      const mainBodyEnd = mainBodyStart + mainBody.length;

      const firstReturnMatch = /\breturn\b/.exec(mainBody);
      expect(firstReturnMatch, 'main() should contain early returns for cull/roles').not.toBeNull();
      const firstReturnIdx = firstReturnMatch!.index;
      expect(/\bdiscard\b/.test(mainBody.slice(0, firstReturnIdx))).toBe(false);

      const derivMatches = Array.from(fsCode.matchAll(/\b(dFdx|dFdy|fwidth)\s*\(/g));
      const seenDerivFns = new Set<string>();
      for (const m of derivMatches) {
        seenDerivFns.add(m[1]);
        const absIdx = m.index!;
        expect(absIdx, `${m[1]} must reside inside main()`).toBeGreaterThanOrEqual(mainBodyStart);
        expect(absIdx, `${m[1]} must reside inside main()`).toBeLessThan(mainBodyEnd);
        const relIdx = absIdx - mainBodyStart;
        expect(
          relIdx,
          `${m[1]} at main()+${relIdx} must appear strictly before first return at main()+${firstReturnIdx}`
        ).toBeLessThan(firstReturnIdx);

        // Verify top-level uniform control flow (brace depth === 0 inside mainBody)
        let braceDepth = 0;
        for (let k = 0; k < relIdx; k += 1) {
          if (mainBody[k] === '{') braceDepth += 1;
          else if (mainBody[k] === '}') braceDepth -= 1;
        }
        expect(braceDepth, `${m[1]} must not sit inside a non-uniform branch`).toBe(0);
      }
      expect(seenDerivFns).toEqual(new Set(['dFdx', 'dFdy', 'fwidth']));

      // 4x RGSS guard, rotated-grid offsets (0.125, 0.375), peakD = 0.85, and evalOuterMicroHaloAt decay
      expect(fsCode).toMatch(/\bfloat\s+peakD\s*=\s*0\.85\s*;/);

      const rgssGuardMatch =
        /\bif\s*\(\s*uShapeKind\s*!=\s*0\s*&&\s*abs\s*\(\s*depth\s*\)\s*<\s*3\.0\s*\)\s*\{/.exec(
          mainBody
        );
      expect(rgssGuardMatch, 'missing 4x RGSS guard if (uShapeKind != 0 && abs(depth) < 3.0)').not.toBeNull();
      const rgssOpenBrace = rgssGuardMatch!.index + rgssGuardMatch![0].length - 1;
      const rgssBlock = extractBalancedBlock(mainBody, rgssOpenBrace);
      expect(rgssBlock).toMatch(/localPos\s*\+\s*dpx\s*\*\s*0\.125\s*\+\s*dpy\s*\*\s*0\.375/);
      expect(rgssBlock).toMatch(/localPos\s*-\s*dpx\s*\*\s*0\.125\s*-\s*dpy\s*\*\s*0\.375/);
      expect(rgssBlock).toMatch(/localPos\s*\+\s*dpx\s*\*\s*0\.375\s*-\s*dpy\s*\*\s*0\.125/);
      expect(rgssBlock).toMatch(/localPos\s*-\s*dpx\s*\*\s*0\.375\s*\+\s*dpy\s*\*\s*0\.125/);
      expect(rgssBlock).toMatch(
        /\bif\s*\(\s*uRenderRole\s*==\s*0(?:\s*\|\|\s*uRenderRole\s*==\s*3)?\s*\)\s*\{[\s\S]*evalOuterMicroHaloAt/
      );

      // Ensure 4x RGSS sub-pixel taps (evalAnalyticalSignedDepth calls & 0.125/0.375 offsets) NEVER run outside that guard
      const mainWithoutRgss =
        mainBody.slice(0, rgssGuardMatch!.index) +
        mainBody.slice(rgssOpenBrace + rgssBlock.length + 2);
      expect(mainWithoutRgss).not.toMatch(/\bevalAnalyticalSignedDepth\s*\(/);
      expect(mainWithoutRgss).not.toMatch(/\b0\.125\b/);
      expect(mainWithoutRgss).not.toMatch(/\b0\.375\b/);

      // Outer micro-halo function decays to strict 0.0 at d <= -5.5 (strictly inside uQuadPad = 6.0)
      const haloFnMatch = /\bfloat\s+evalOuterMicroHaloAt\s*\(\s*float\s+d\s*,\s*float\s+cov\s*\)\s*\{/.exec(
        fsCode
      );
      expect(haloFnMatch, 'missing evalOuterMicroHaloAt helper').not.toBeNull();
      const haloFnBody = extractBalancedBlock(fsCode, haloFnMatch!.index + haloFnMatch![0].length - 1);
      expect(haloFnBody).toMatch(/\bif\s*\(\s*d\s*>=\s*1\.5\s*\|\|\s*d\s*<=\s*-5\.6\s*\)\s*\{\s*return\s+0\.0\s*;\s*\}/);
      expect(haloFnBody).toMatch(/\bfloat\s+fadeEnd\s*=\s*smoothstep\s*\(\s*-5\.5\s*,\s*-2\.4\s*,\s*d\s*\)\s*;/);
      expect(haloFnBody).toMatch(
        /\breturn\s*\(\s*1\.0\s*-\s*cov\s*\)\s*\*\s*exp\s*\(\s*-outDist\s*\/\s*1\.95\s*\)\s*\*\s*fadeEnd\s*\*\s*0\.34\s*;/
      );

      // Role 1 (dodge) and Role 2 (occlusion) paths never leak outward micro-halo; rimEnergyOut is multiplied by rimDrive
      expect(mainBody).toMatch(/\bfloat\s+rimEnergyOut\s*=\s*rimOuterHalo\s*\*\s*rimDrive\s*;/);
      expect(mainBody).toMatch(
        /\bif\s*\(\s*uShapeKind\s*!=\s*0\s*&&\s*(?:uRenderRole\s*==\s*0|\(\s*uRenderRole\s*==\s*0\s*\|\|\s*uRenderRole\s*==\s*3\s*\))\s*&&\s*depth\s*<\s*0\.0\s*\)\s*\{\s*rimOuterHalo\s*=\s*evalOuterMicroHaloAt\s*\(\s*depth\s*,\s*cleanMask\s*\)\s*\*\s*edgeMask\s*;\s*\}/
      );
      const role2Match = /\bif\s*\(\s*uRenderRole\s*==\s*2\s*\)\s*\{/.exec(mainBody);
      expect(role2Match).not.toBeNull();
      const role2Block = extractBalancedBlock(mainBody, role2Match!.index + role2Match![0].length - 1);
      expect(role2Block).not.toMatch(/rimOuterHalo|rimEnergyOut/);
      const role1EarlyMatch = /\bif\s*\(\s*uRenderRole\s*==\s*1\s*\)\s*\{/.exec(mainBody);
      expect(role1EarlyMatch).not.toBeNull();
      const role1EarlyBlock = extractBalancedBlock(
        mainBody,
        role1EarlyMatch!.index + role1EarlyMatch![0].length - 1
      );
      expect(role1EarlyBlock).toMatch(/\bif\s*\(\s*cleanMask\s*<=\s*0\.001\s*\)/);
      expect(role1EarlyBlock).not.toMatch(/rimOuterHalo|rimEnergyOut/);

      // Zero ESSL 3.00 struct-valued ternary violations across BOTH VS and FS
      for (const [stageName, code] of [
        ['VS', vsCode],
        ['FS', fsCode],
      ] as const) {
        const structNames = new Set<string>();
        for (const m of code.matchAll(/\bstruct\s+([A-Za-z_]\w*)\s*\{/g)) {
          structNames.add(m[1]);
        }
        const structTokens = new Set<string>(structNames);
        for (const st of structNames) {
          for (const m of code.matchAll(new RegExp(`\\b${st}\\b\\s+([A-Za-z_]\\w*)`, 'g'))) {
            structTokens.add(m[1]);
          }
        }
        const isStructExpr = (raw: string): boolean => {
          let cur = raw.trim();
          while (cur.startsWith('(') && cur.endsWith(')')) {
            let depth = 0;
            let wrapsAll = true;
            for (let k = 0; k < cur.length; k += 1) {
              if (cur[k] === '(') depth += 1;
              else if (cur[k] === ')') {
                depth -= 1;
                if (depth === 0 && k < cur.length - 1) {
                  wrapsAll = false;
                  break;
                }
              }
            }
            if (!wrapsAll) break;
            cur = cur.slice(1, -1).trim();
          }
          const ident = cur.match(/^([A-Za-z_]\w*)$/);
          if (ident) return structTokens.has(ident[1]);
          const call = cur.match(/^([A-Za-z_]\w*)\s*\(/);
          if (call) {
            let depth = 0;
            let close = -1;
            for (let k = cur.indexOf('('); k < cur.length; k += 1) {
              if (cur[k] === '(') depth += 1;
              else if (cur[k] === ')') {
                depth -= 1;
                if (depth === 0) {
                  close = k;
                  break;
                }
              }
            }
            if (close === cur.length - 1) return structTokens.has(call[1]);
          }
          return false;
        };
        const errors: string[] = [];
        for (let q = 0; q < code.length; q += 1) {
          if (code[q] !== '?') continue;
          let pD = 0;
          let bD = 0;
          let cD = 0;
          let nestQ = 0;
          let colon = -1;
          for (let j = q + 1; j < code.length; j += 1) {
            const ch = code[j];
            if (ch === '(') pD += 1;
            else if (ch === ')') {
              if (pD === 0) break;
              pD -= 1;
            } else if (ch === '[') bD += 1;
            else if (ch === ']') {
              if (bD === 0) break;
              bD -= 1;
            } else if (ch === '{') cD += 1;
            else if (ch === '}') {
              if (cD === 0) break;
              cD -= 1;
            } else if (pD === 0 && bD === 0 && cD === 0) {
              if (ch === '?') nestQ += 1;
              else if (ch === ':') {
                if (nestQ > 0) nestQ -= 1;
                else {
                  colon = j;
                  break;
                }
              }
            }
          }
          expect(colon, `${stageName}: unmatched '?' at ${q}`).toBeGreaterThan(q);
          const trueBr = code.slice(q + 1, colon).trim();
          pD = 0;
          bD = 0;
          cD = 0;
          nestQ = 0;
          let endIdx = code.length;
          for (let j = colon + 1; j < code.length; j += 1) {
            const ch = code[j];
            if (ch === '(') pD += 1;
            else if (ch === ')') {
              if (pD === 0) {
                endIdx = j;
                break;
              }
              pD -= 1;
            } else if (ch === '[') bD += 1;
            else if (ch === ']') {
              if (bD === 0) {
                endIdx = j;
                break;
              }
              bD -= 1;
            } else if (ch === '{') cD += 1;
            else if (ch === '}') {
              if (cD === 0) {
                endIdx = j;
                break;
              }
              cD -= 1;
            } else if (pD === 0 && bD === 0 && cD === 0) {
              if (ch === '?') nestQ += 1;
              else if (ch === ':') {
                if (nestQ > 0) nestQ -= 1;
                else {
                  endIdx = j;
                  break;
                }
              } else if (ch === ';' || ch === ',') {
                endIdx = j;
                break;
              }
            }
          }
          const falseBr = code.slice(colon + 1, endIdx).trim();
          if (isStructExpr(trueBr)) errors.push(`${stageName} true: ${trueBr}`);
          if (isStructExpr(falseBr)) errors.push(`${stageName} false: ${falseBr}`);
        }
        expect(errors, `${stageName} struct-ternary violations`).toEqual([]);
      }

      // ---------------------------------------------------------------------------
      // 3. Numerical Evaluation of 4x RGSS + Outward Micro-Halo on dpr=1 45-deg Corners
      // ---------------------------------------------------------------------------
      const clampNum = (v: number, lo: number, hi: number): number =>
        v < lo ? lo : v > hi ? hi : v;
      const smoothstepNum = (e0: number, e1: number, x: number): number => {
        const t = clampNum((x - e0) / (e1 - e0), 0, 1);
        return t * t * (3 - 2 * t);
      };
      const evalRimHairline = (d: number, peakD: number, sigOut: number, sigIn: number): number => {
        const rimSig = d < peakD ? sigOut : sigIn;
        const ratio = (d - peakD) / rimSig;
        return Math.exp(-0.5 * ratio * ratio);
      };
      const evalOuterMicroHalo = (d: number, cov: number): number => {
        if (d >= 1.5 || d <= -5.6) return 0;
        const outDist = Math.max(0, -d);
        const fadeEnd = smoothstepNum(-5.5, -2.4, d);
        return (1 - cov) * Math.exp(-outDist / 1.95) * fadeEnd * 0.34;
      };

      const evalShaderRimAndHaloAt = (opts: {
        x: number;
        y: number;
        width: number;
        height: number;
        cornerRadius: number;
        squircleExponent: number;
        shape: SoftGlassShape;
        shapeKind: 0 | 1 | 2 | 3;
        renderRole: 0 | 1 | 2;
        rimDrive: number;
      }) => {
        const {
          x,
          y,
          width,
          height,
          cornerRadius,
          squircleExponent,
          shape,
          shapeKind,
          renderRole,
          rimDrive,
        } = opts;
        const sampleDepth = (px: number, py: number): number =>
          -evaluateShapeSdf(px, py, width, height, cornerRadius, squircleExponent, shape).distance;

        const centerSdf = evaluateShapeSdf(
          x,
          y,
          width,
          height,
          cornerRadius,
          squircleExponent,
          shape
        );
        const depth = -centerSdf.distance;
        const nLen = Math.hypot(centerSdf.nx, centerSdf.ny);
        const edgeMask = nLen > 1e-4 ? 1 : 0;

        // dpr=1 screen-space pixel derivatives: dpx=(1,0), dpy=(0,1), fwidth=|dFdx|+|dFdy|
        const dfdx = sampleDepth(x + 0.5, y) - sampleDepth(x - 0.5, y);
        const dfdy = sampleDepth(x, y + 0.5) - sampleDepth(x, y - 0.5);
        const fw = Math.abs(dfdx) + Math.abs(dfdy);
        const aaHalf = clampNum(Math.max(0.6, fw * 0.55), 0.6, 1.35);

        const peakD = 0.85;
        const uRimWidth = DEFAULT_POINT_LIGHT_CONFIG.rimWidth;
        const sigOut = Math.max(0.65, uRimWidth * 0.42);
        const sigIn = Math.max(0.85, uRimWidth * 0.62);

        let cleanMask: number;
        let rimHairline: number;
        let rimOuterHalo = 0;

        if (shapeKind !== 0 && Math.abs(depth) < 3.0) {
          const aaSub = clampNum(Math.max(0.45, fw * 0.42), 0.45, 0.95);
          const d0 = sampleDepth(x + 0.125, y + 0.375);
          const d1 = sampleDepth(x - 0.125, y - 0.375);
          const d2 = sampleDepth(x + 0.375, y - 0.125);
          const d3 = sampleDepth(x - 0.375, y + 0.125);

          const c0 = smoothstepNum(-aaSub, aaSub, d0);
          const c1 = smoothstepNum(-aaSub, aaSub, d1);
          const c2 = smoothstepNum(-aaSub, aaSub, d2);
          const c3 = smoothstepNum(-aaSub, aaSub, d3);
          cleanMask = 0.25 * (c0 + c1 + c2 + c3);

          const h0 = evalRimHairline(d0, peakD, sigOut, sigIn) * c0;
          const h1 = evalRimHairline(d1, peakD, sigOut, sigIn) * c1;
          const h2 = evalRimHairline(d2, peakD, sigOut, sigIn) * c2;
          const h3 = evalRimHairline(d3, peakD, sigOut, sigIn) * c3;
          rimHairline = 0.25 * (h0 + h1 + h2 + h3) * edgeMask;

          if (renderRole === 0) {
            const o0 = evalOuterMicroHalo(d0, c0);
            const o1 = evalOuterMicroHalo(d1, c1);
            const o2 = evalOuterMicroHalo(d2, c2);
            const o3 = evalOuterMicroHalo(d3, c3);
            rimOuterHalo = 0.25 * (o0 + o1 + o2 + o3) * edgeMask;
          }
        } else {
          cleanMask = smoothstepNum(-aaHalf, aaHalf, depth);
          rimHairline = evalRimHairline(depth, peakD, sigOut, sigIn) * cleanMask * edgeMask;
          if (shapeKind !== 0 && renderRole === 0 && depth < 0) {
            rimOuterHalo = evalOuterMicroHalo(depth, cleanMask) * edgeMask;
          }
        }

        const combinedProfile = rimHairline + rimOuterHalo;
        const rimEnergyOut = rimOuterHalo * rimDrive;
        const additiveRimWeight = rimHairline * 0.78 + rimOuterHalo * 0.85;
        return { depth, cleanMask, rimHairline, rimOuterHalo, combinedProfile, rimEnergyOut, additiveRimWeight };
      };

      interface CornerProbeSpec {
        name: string;
        width: number;
        height: number;
        cornerRadius: number;
        squircleExponent: number;
        shape: SoftGlassShape;
        shapeKind: 1 | 2 | 3;
        pointAtDepth: (depth: number) => readonly [number, number];
      }

      const regionAFilletZero = 12 * (1 - Math.SQRT1_2);
      const composerCornerZero = 20 * (1 - Math.SQRT1_2);
      const cornerSpecs: ReadonlyArray<CornerProbeSpec> = [
        {
          name: 'Region A r=12 45-deg concave fillet',
          width: 1870,
          height: 1032,
          cornerRadius: 0,
          squircleExponent: 2.8,
          shape: regionAShape,
          shapeKind: 2,
          // Outward normal into Region B notch is (+sqrt(1/2), +sqrt(1/2)) -> depth>0 steps (-,-) into glass
          pointAtDepth: (d) => [
            257 + regionAFilletZero - d * Math.SQRT1_2,
            46 + regionAFilletZero - d * Math.SQRT1_2,
          ],
        },
        {
          name: 'Composer r=20 45-deg convex corner',
          width: 960,
          height: 80,
          cornerRadius: 20,
          squircleExponent: 2.8,
          shape: { kind: 'rect' },
          shapeKind: 3,
          // Outward normal at top-left 45-deg arc is (-sqrt(1/2), -sqrt(1/2)) -> depth>0 steps (+,+) into glass
          pointAtDepth: (d) => [
            composerCornerZero + d * Math.SQRT1_2,
            composerCornerZero + d * Math.SQRT1_2,
          ],
        },
      ];

      // Verify VS padding coordinate invariance: element corners stay pinned while quad expands by +/-uQuadPad
      const evalVs = (
        aUv: readonly [number, number],
        quadRect: readonly [number, number, number, number],
        quadPad: number
      ) => {
        const drawOriginX = quadRect[0] - quadPad;
        const drawOriginY = quadRect[1] - quadPad;
        const drawSizeX = quadRect[2] + quadPad * 2;
        const drawSizeY = quadRect[3] + quadPad * 2;
        const worldX = drawOriginX + aUv[0] * drawSizeX;
        const worldY = drawOriginY + aUv[1] * drawSizeY;
        const cssU = (worldX - quadRect[0]) / Math.max(1, quadRect[2]);
        const cssV = (worldY - quadRect[1]) / Math.max(1, quadRect[3]);
        return {
          worldPos: [worldX, worldY] as const,
          cssUv: [cssU, cssV] as const,
          localPos: [cssU * Math.max(1, quadRect[2]), cssV * Math.max(1, quadRect[3])] as const,
        };
      };
      expect(evalVs([0, 0], [400, 520, 520, 80], 0).cssUv).toEqual([0, 0]);
      expect(evalVs([1, 1], [400, 520, 520, 80], 0).cssUv).toEqual([1, 1]);
      expect(evalVs([0, 0], [400, 520, 520, 80], 6).localPos).toEqual([-6, -6]);
      expect(evalVs([1, 1], [400, 520, 520, 80], 6).localPos).toEqual([526, 86]);

      // Direct evalOuterMicroHaloAt boundary invariants: strict 0.0 for d <= -5.5 (before uQuadPad=6.0), d >= 1.5, and cov=1
      for (const deadD of [-6.0, -5.6, -5.55, -5.5, 1.5, 2.0, 10.0]) {
        expect(evalOuterMicroHalo(deadD, 0), `evalOuterMicroHalo(${deadD}, 0) === 0`).toBe(0);
      }
      expect(evalOuterMicroHalo(0, 1)).toBe(0);

      const rollOffDepths = [
        0.85, 0.5, 0.25, 0.0, -0.5, -1.0, -1.5, -2.0, -2.5, -2.99, -3.01, -4.0, -5.0, -5.5001, -5.6, -6.0,
      ] as const;

      for (const spec of cornerSpecs) {
        const samplesByDepth = new Map<number, ReturnType<typeof evalShaderRimAndHaloAt>>();
        let prevCombined = Number.POSITIVE_INFINITY;
        let prevAdditive = Number.POSITIVE_INFINITY;

        for (const targetD of rollOffDepths) {
          const [px, py] = spec.pointAtDepth(targetD);
          const s = evalShaderRimAndHaloAt({
            x: px,
            y: py,
            width: spec.width,
            height: spec.height,
            cornerRadius: spec.cornerRadius,
            squircleExponent: spec.squircleExponent,
            shape: spec.shape,
            shapeKind: spec.shapeKind,
            renderRole: 0,
            rimDrive: 1.0,
          });
          expect(s.depth, `${spec.name} depth accuracy at ${targetD}`).toBeCloseTo(targetD, 3);
          if (targetD > -5.5) {
            expect(
              s.combinedProfile,
              `${spec.name}: monotonic roll-off at depth=${targetD}`
            ).toBeLessThan(prevCombined);
            expect(
              s.additiveRimWeight,
              `${spec.name}: monotonic additive blend at depth=${targetD}`
            ).toBeLessThan(prevAdditive);
          } else {
            expect(s.depth, `${spec.name}: dead-zone depth <= -5.5`).toBeLessThanOrEqual(-5.5);
            expect(s.combinedProfile, `${spec.name}: zero tail at depth=${targetD}`).toBe(0);
            expect(s.rimOuterHalo, `${spec.name}: zero halo at depth=${targetD}`).toBe(0);
          }
          prevCombined = s.combinedProfile;
          prevAdditive = s.additiveRimWeight;
          samplesByDepth.set(targetD, s);

          // Dark/unlit edge (rimDrive === 0) MUST produce exact 0.0 outward halo energy
          const unlit = evalShaderRimAndHaloAt({
            x: px,
            y: py,
            width: spec.width,
            height: spec.height,
            cornerRadius: spec.cornerRadius,
            squircleExponent: spec.squircleExponent,
            shape: spec.shape,
            shapeKind: spec.shapeKind,
            renderRole: 0,
            rimDrive: 0,
          });
          expect(unlit.rimEnergyOut, `${spec.name}: rimDrive=0 at d=${targetD}`).toBe(0);

          // Fallback uShapeKind === 0 & non-rim roles (uRenderRole === 1 / 2) MUST produce exact 0.0 outward halo
          const fallbackSample = evalShaderRimAndHaloAt({
            x: px,
            y: py,
            width: spec.width,
            height: spec.height,
            cornerRadius: spec.cornerRadius,
            squircleExponent: spec.squircleExponent,
            shape: spec.shape,
            shapeKind: 0,
            renderRole: 0,
            rimDrive: 1.0,
          });
          expect(
            fallbackSample.rimOuterHalo,
            `${spec.name}: shapeKind=0 outer halo must be 0 at d=${targetD}`
          ).toBe(0);

          for (const nonRimRole of [1, 2] as const) {
            const rSample = evalShaderRimAndHaloAt({
              x: px,
              y: py,
              width: spec.width,
              height: spec.height,
              cornerRadius: spec.cornerRadius,
              squircleExponent: spec.squircleExponent,
              shape: spec.shape,
              shapeKind: spec.shapeKind,
              renderRole: nonRimRole,
              rimDrive: 1.0,
            });
            expect(
              rSample.rimOuterHalo,
              `${spec.name}: role=${nonRimRole} outer halo must be 0 at d=${targetD}`
            ).toBe(0);
            expect(
              rSample.rimEnergyOut,
              `${spec.name}: role=${nonRimRole} outer energy must be 0 at d=${targetD}`
            ).toBe(0);
          }
        }

        // Key optical anchor ranges along the 45-deg curved corner
        const atPeak = samplesByDepth.get(0.85)!;
        const atZero = samplesByDepth.get(0.0)!;
        const atM1 = samplesByDepth.get(-1.0)!;
        const atM2 = samplesByDepth.get(-2.0)!;
        const atM55 = samplesByDepth.get(-5.5001)!;
        const atM56 = samplesByDepth.get(-5.6)!;
        const atM60 = samplesByDepth.get(-6.0)!;

        expect(atPeak.combinedProfile, `${spec.name} peak at +0.85`).toBeGreaterThanOrEqual(0.92);
        expect(atPeak.combinedProfile, `${spec.name} peak at +0.85`).toBeLessThanOrEqual(1.02);
        expect(atZero.combinedProfile, `${spec.name} boundary at 0.0`).toBeGreaterThanOrEqual(0.45);
        expect(atZero.combinedProfile, `${spec.name} boundary at 0.0`).toBeLessThanOrEqual(0.55);
        expect(atM1.combinedProfile, `${spec.name} micro-halo at -1.0`).toBeGreaterThanOrEqual(0.18);
        expect(atM1.combinedProfile, `${spec.name} micro-halo at -1.0`).toBeLessThanOrEqual(0.24);
        expect(atM2.combinedProfile, `${spec.name} micro-halo at -2.0`).toBeGreaterThanOrEqual(0.1);
        expect(atM2.combinedProfile, `${spec.name} micro-halo at -2.0`).toBeLessThanOrEqual(0.15);
        expect(atM55.rimOuterHalo, `${spec.name} cutoff at -5.5001`).toBe(0);
        expect(atM56.combinedProfile, `${spec.name} cutoff at -5.6`).toBe(0);
        expect(atM56.rimOuterHalo, `${spec.name} cutoff at -5.6`).toBe(0);
        expect(atM60.combinedProfile, `${spec.name} cutoff at quad edge -6.0`).toBe(0);
      }

      // Region A open outer window borders (depth >> 10): exact 0.0 outward micro-halo (even outside border!)
      for (const [label, bx, by] of [
        ['open left border inside', 2, 500],
        ['open left border outside', -2, 500],
        ['open top border inside', 900, 2],
        ['open top border outside', 900, -2],
        ['open right border inside', 1868, 20],
        ['open bottom border inside', 120, 1030],
      ] as const) {
        const borderSample = evalShaderRimAndHaloAt({
          x: bx,
          y: by,
          width: 1870,
          height: 1032,
          cornerRadius: 0,
          squircleExponent: 2.8,
          shape: regionAShape,
          shapeKind: 2,
          renderRole: 0,
          rimDrive: 1.0,
        });
        expect(borderSample.depth, `Region A ${label}: depth >> 10`).toBeGreaterThan(10);
        expect(borderSample.rimOuterHalo, `Region A ${label}: zero outward halo`).toBe(0);
        expect(borderSample.rimEnergyOut, `Region A ${label}: zero outward energy`).toBe(0);
      }

      // Zero mutation of frozen SOFT_GLASS_BASE_OPTICS & DEFAULT_POINT_LIGHT_CONFIG
      expect(Object.isFrozen(SOFT_GLASS_BASE_OPTICS)).toBe(true);
      expect(Object.isFrozen(DEFAULT_POINT_LIGHT_CONFIG)).toBe(true);
      expect(Object.isFrozen(DEFAULT_POINT_LIGHT_CONFIG.sectorStops)).toBe(true);
      expect(SOFT_GLASS_BASE_OPTICS).toEqual(baseOpticsSnapshot);
      expect(DEFAULT_POINT_LIGHT_CONFIG).toEqual(pointLightSnapshot);
    } finally {
      if (origDprDesc) {
        Object.defineProperty(window, 'devicePixelRatio', origDprDesc);
      } else {
        delete (window as unknown as Record<string, unknown>).devicePixelRatio;
      }
    }
  });
});

interface UnderlayDrawRecord {
  canvas: HTMLCanvasElement;
  canvasWidth: number;
  canvasHeight: number;
  renderRole: number;
  quadRect: [number, number, number, number];
  quadPad: number;
  lightPos: [number, number] | null;
  viewportUniform: [number, number] | null;
  glViewport: [number, number, number, number] | null;
  scissor: [number, number, number, number] | null;
  scissorEnabled: boolean;
  shapeKind: number;
  shapeParams0: [number, number, number, number];
  shapeParams1: [number, number, number, number];
  collimation: number;
  openEdges: [number, number, number, number];
  intensity: number;
  volumetricDodge: number;
  frostedScatter: number;
  bevelSpecular: number;
  rimWidth: number;
  roughness: number;
  orthogonalDim: number;
  lightZ: number;
  lightRadius: number;
  blendFunc: [number, number] | null;
  blendFuncSeparate: [number, number, number, number] | null;
  hasNaNUniform: boolean;
}

interface UnderlayGraphicsRecorder {
  webgl2Canvases: HTMLCanvasElement[];
  context2dCanvases: HTMLCanvasElement[];
  draws: UnderlayDrawRecord[];
  clears: Array<{ canvas: HTMLCanvasElement; scissorEnabled: boolean; scissor: [number, number, number, number] | null }>;
  blits2d: Array<{ dstCanvas: HTMLCanvasElement; src: unknown; args: unknown[] }>;
  clearRects2d: Array<{ dstCanvas: HTMLCanvasElement; args: [number, number, number, number] }>;
  fillRects2d: Array<{ dstCanvas: HTMLCanvasElement; args: [number, number, number, number] }>;
  shaderSources: Array<{ canvas: HTMLCanvasElement; source: string }>;
  texUploads: Array<{ canvas: HTMLCanvasElement; width: number; height: number }>;
  createdTextures: number;
  deletedTextures: number;
  loseContextCalls: number;
  getImageDataCalls: number;
  getEncodeCount: () => number;
  restore(): void;
}

function installUnderlayGraphicsMock(options?: {
  allowWebGL2?: boolean;
  maxTextureSize?: number;
}): UnderlayGraphicsRecorder {
  const allowWebGL2 = options?.allowWebGL2 ?? true;
  const maxTextureSize = options?.maxTextureSize ?? 4096;
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  const origToDataURL = HTMLCanvasElement.prototype.toDataURL;

  const glByCanvas = new WeakMap<HTMLCanvasElement, WebGL2RenderingContext>();
  const ctx2dByCanvas = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();
  let dataUrlSeq = 0;

  const rec: UnderlayGraphicsRecorder = {
    webgl2Canvases: [],
    context2dCanvases: [],
    draws: [],
    clears: [],
    blits2d: [],
    clearRects2d: [],
    fillRects2d: [],
    shaderSources: [],
    texUploads: [],
    createdTextures: 0,
    deletedTextures: 0,
    loseContextCalls: 0,
    getImageDataCalls: 0,
    getEncodeCount: () => dataUrlSeq,
    restore() {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      HTMLCanvasElement.prototype.toDataURL = origToDataURL;
    },
  };

  const makeGradient = () => ({ addColorStop: vi.fn() });

  HTMLCanvasElement.prototype.getContext = vi.fn(function (
    this: HTMLCanvasElement,
    type: string
  ) {
    const canvas = this;

    if (type === 'webgl2') {
      if (!allowWebGL2 || ctx2dByCanvas.has(canvas)) {
        return null;
      }
      const existingGl = glByCanvas.get(canvas);
      if (existingGl) {
        return existingGl;
      }

      let currentShapeKind = 0;
      let currentRenderRole = 0;
      let currentCollimation = 0;
      let currentQuadPad = 0;
      let currentIntensity = 0;
      let currentVolumetricDodge = Number.NaN;
      let currentFrostedScatter = Number.NaN;
      let currentBevelSpecular = Number.NaN;
      let currentRimWidth = Number.NaN;
      let currentRoughness = Number.NaN;
      let currentOrthogonalDim = Number.NaN;
      let currentLightZ = Number.NaN;
      let currentLightRadius = Number.NaN;
      let currentQuadRect: [number, number, number, number] = [0, 0, 0, 0];
      let currentOpenEdges: [number, number, number, number] = [0, 0, 0, 0];
      let currentShapeParams0: [number, number, number, number] = [0, 0, 0, 0];
      let currentShapeParams1: [number, number, number, number] = [0, 0, 0, 0];
      let currentLightPos: [number, number] | null = null;
      let currentViewportUniform: [number, number] | null = null;
      let currentGlViewport: [number, number, number, number] | null = null;
      let currentScissor: [number, number, number, number] | null = null;
      let currentBlendFunc: [number, number] | null = null;
      let currentBlendFuncSeparate: [number, number, number, number] | null = null;
      let scissorEnabled = false;
      let hasNaNUniform = false;
      let nextUniformId = 1;
      const uniformNames = new Map<object, string>();

      const checkFinite = (...vals: number[]) => {
        for (const v of vals) {
          if (!Number.isFinite(v)) hasNaNUniform = true;
        }
      };

      const makeUniformLoc = (name: string) => {
        const tok = { id: nextUniformId++, name };
        uniformNames.set(tok, name);
        return tok as unknown as WebGLUniformLocation;
      };

      const gl = {
        canvas,
        VERTEX_SHADER: 0x8b31,
        FRAGMENT_SHADER: 0x8b30,
        COMPILE_STATUS: 0x8b81,
        LINK_STATUS: 0x8b82,
        ARRAY_BUFFER: 0x8892,
        STATIC_DRAW: 0x88e4,
        FLOAT: 0x1406,
        TEXTURE_2D: 0x0de1,
        TEXTURE_MIN_FILTER: 0x2801,
        TEXTURE_MAG_FILTER: 0x2800,
        TEXTURE_WRAP_S: 0x2802,
        TEXTURE_WRAP_T: 0x2803,
        LINEAR: 0x2601,
        REPEAT: 0x2901,
        CLAMP_TO_EDGE: 0x812f,
        UNPACK_ALIGNMENT: 0x0cf5,
        RGBA: 0x1908,
        UNSIGNED_BYTE: 0x1401,
        TEXTURE0: 0x84c0,
        TEXTURE1: 0x84c1,
        SCISSOR_TEST: 0x0c11,
        COLOR_BUFFER_BIT: 0x4000,
        BLEND: 0x0be2,
        ZERO: 0,
        ONE: 1,
        SRC_ALPHA: 0x0302,
        ONE_MINUS_SRC_ALPHA: 0x0303,
        DST_ALPHA: 0x0304,
        ONE_MINUS_DST_ALPHA: 0x0305,
        FUNC_ADD: 0x8006,
        TRIANGLES: 0x0004,
        MAX_TEXTURE_SIZE: 0x0d33,
        createShader: vi.fn(() => ({} as WebGLShader)),
        shaderSource: vi.fn((_shader: WebGLShader, source: string) => {
          rec.shaderSources.push({ canvas, source });
        }),
        compileShader: vi.fn(),
        getShaderParameter: vi.fn(() => true),
        getShaderInfoLog: vi.fn(() => ''),
        deleteShader: vi.fn(),
        createProgram: vi.fn(() => ({} as WebGLProgram)),
        attachShader: vi.fn(),
        linkProgram: vi.fn(),
        getProgramParameter: vi.fn(() => true),
        getProgramInfoLog: vi.fn(() => ''),
        deleteProgram: vi.fn(),
        createVertexArray: vi.fn(() => ({} as WebGLVertexArrayObject)),
        bindVertexArray: vi.fn(),
        deleteVertexArray: vi.fn(),
        createBuffer: vi.fn(() => ({} as WebGLBuffer)),
        bindBuffer: vi.fn(),
        bufferData: vi.fn(),
        deleteBuffer: vi.fn(),
        getAttribLocation: vi.fn(() => 0),
        enableVertexAttribArray: vi.fn(),
        vertexAttribPointer: vi.fn(),
        createTexture: vi.fn(() => {
          rec.createdTextures += 1;
          return {} as WebGLTexture;
        }),
        bindTexture: vi.fn(),
        texParameteri: vi.fn(),
        texImage2D: vi.fn((...args: unknown[]) => {
          if (args.length >= 9 && typeof args[3] === 'number' && typeof args[4] === 'number') {
            rec.texUploads.push({ canvas, width: args[3], height: args[4] });
          } else if (args.length >= 6) {
            const src = args[5] as { width?: number; height?: number } | null;
            rec.texUploads.push({
              canvas,
              width: Number(src?.width ?? 0),
              height: Number(src?.height ?? 0),
            });
          }
        }),
        deleteTexture: vi.fn((tex: WebGLTexture | null) => {
          if (tex) rec.deletedTextures += 1;
        }),
        pixelStorei: vi.fn(),
        activeTexture: vi.fn(),
        getUniformLocation: vi.fn((_prog: WebGLProgram, name: string) => makeUniformLoc(name)),
        useProgram: vi.fn(),
        enable: vi.fn((cap: number) => {
          if (cap === 0x0c11) scissorEnabled = true;
        }),
        disable: vi.fn((cap: number) => {
          if (cap === 0x0c11) {
            scissorEnabled = false;
            currentScissor = null;
          }
        }),
        viewport: vi.fn((x: number, y: number, w: number, h: number) => {
          currentGlViewport = [x, y, w, h];
        }),
        scissor: vi.fn((x: number, y: number, w: number, h: number) => {
          currentScissor = [x, y, w, h];
        }),
        clearColor: vi.fn(),
        clear: vi.fn(() => {
          rec.clears.push({
            canvas,
            scissorEnabled,
            scissor: currentScissor ? [...currentScissor] : null,
          });
        }),
        blendEquation: vi.fn(),
        blendEquationSeparate: vi.fn(),
        blendFunc: vi.fn((s: number, d: number) => {
          currentBlendFunc = [s, d];
          currentBlendFuncSeparate = null;
        }),
        blendFuncSeparate: vi.fn((sr: number, dr: number, sa: number, da: number) => {
          currentBlendFuncSeparate = [sr, dr, sa, da];
          currentBlendFunc = null;
        }),
        colorMask: vi.fn(),
        depthMask: vi.fn(),
        flush: vi.fn(),
        finish: vi.fn(),
        isContextLost: vi.fn(() => false),
        getParameter: vi.fn((p: number) => (p === 0x0d33 ? maxTextureSize : 16)),
        uniform1i: vi.fn((loc: WebGLUniformLocation | null, val: number) => {
          checkFinite(val);
          const name = loc ? uniformNames.get(loc) : undefined;
          if (name === 'uShapeKind') currentShapeKind = val;
          if (name === 'uRenderRole') currentRenderRole = val;
        }),
        uniform1f: vi.fn((loc: WebGLUniformLocation | null, val: number) => {
          checkFinite(val);
          const name = loc ? uniformNames.get(loc) : undefined;
          if (name === 'uCollimation') currentCollimation = val;
          if (name === 'uQuadPad') currentQuadPad = val;
          if (name === 'uIntensity') currentIntensity = val;
          if (name === 'uVolumetricDodge') currentVolumetricDodge = val;
          if (name === 'uFrostedScatter') currentFrostedScatter = val;
          if (name === 'uBevelSpecular') currentBevelSpecular = val;
          if (name === 'uRimWidth') currentRimWidth = val;
          if (name === 'uRoughness') currentRoughness = val;
          if (name === 'uOrthogonalDim') currentOrthogonalDim = val;
          if (name === 'uLightZ') currentLightZ = val;
          if (name === 'uLightRadius') currentLightRadius = val;
        }),
        uniform2f: vi.fn((loc: WebGLUniformLocation | null, x: number, y: number) => {
          checkFinite(x, y);
          const name = loc ? uniformNames.get(loc) : undefined;
          if (name === 'uViewport') currentViewportUniform = [x, y];
          if (name === 'uLightPos') currentLightPos = [x, y];
        }),
        uniform3f: vi.fn((_loc: WebGLUniformLocation | null, x: number, y: number, z: number) => {
          checkFinite(x, y, z);
        }),
        uniform4f: vi.fn((loc: WebGLUniformLocation | null, x: number, y: number, z: number, w: number) => {
          checkFinite(x, y, z, w);
          const name = loc ? uniformNames.get(loc) : undefined;
          if (name === 'uQuadRect') currentQuadRect = [x, y, z, w];
          if (name === 'uOpenEdges') currentOpenEdges = [x, y, z, w];
          if (name === 'uShapeParams0') currentShapeParams0 = [x, y, z, w];
          if (name === 'uShapeParams1') currentShapeParams1 = [x, y, z, w];
        }),
        uniform4fv: vi.fn((_loc: WebGLUniformLocation | null, vals: ArrayLike<number>) => {
          for (let i = 0; i < vals.length; i += 1) checkFinite(vals[i]);
        }),
        uniform1fv: vi.fn((_loc: WebGLUniformLocation | null, vals: ArrayLike<number>) => {
          for (let i = 0; i < vals.length; i += 1) checkFinite(vals[i]);
        }),
        drawArrays: vi.fn(() => {
          rec.draws.push({
            canvas,
            canvasWidth: canvas.width,
            canvasHeight: canvas.height,
            renderRole: currentRenderRole,
            quadRect: [...currentQuadRect],
            quadPad: currentQuadPad,
            lightPos: currentLightPos ? [...currentLightPos] : null,
            viewportUniform: currentViewportUniform ? [...currentViewportUniform] : null,
            glViewport: currentGlViewport ? [...currentGlViewport] : null,
            scissor: currentScissor ? [...currentScissor] : null,
            scissorEnabled,
            shapeKind: currentShapeKind,
            shapeParams0: [...currentShapeParams0],
            shapeParams1: [...currentShapeParams1],
            collimation: currentCollimation,
            openEdges: [...currentOpenEdges],
            intensity: currentIntensity,
            volumetricDodge: currentVolumetricDodge,
            frostedScatter: currentFrostedScatter,
            bevelSpecular: currentBevelSpecular,
            rimWidth: currentRimWidth,
            roughness: currentRoughness,
            orthogonalDim: currentOrthogonalDim,
            lightZ: currentLightZ,
            lightRadius: currentLightRadius,
            blendFunc: currentBlendFunc ? [...currentBlendFunc] : null,
            blendFuncSeparate: currentBlendFuncSeparate ? [...currentBlendFuncSeparate] : null,
            hasNaNUniform,
          });
          hasNaNUniform = false;
        }),
        getExtension: vi.fn(() => ({
          loseContext: vi.fn(() => {
            rec.loseContextCalls += 1;
          }),
        })),
      } as unknown as WebGL2RenderingContext;

      glByCanvas.set(canvas, gl);
      rec.webgl2Canvases.push(canvas);
      return gl;
    }

    if (type === '2d') {
      if (glByCanvas.has(canvas)) {
        return null;
      }
      const existing2d = ctx2dByCanvas.get(canvas);
      if (existing2d) {
        return existing2d;
      }

      const ctx2d = {
        canvas,
        globalAlpha: 1,
        globalCompositeOperation: 'source-over',
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        filter: 'none',
        shadowBlur: 0,
        shadowColor: 'transparent',
        save: vi.fn(),
        restore: vi.fn(),
        setTransform: vi.fn(),
        resetTransform: vi.fn(),
        translate: vi.fn(),
        scale: vi.fn(),
        rotate: vi.fn(),
        beginPath: vi.fn(),
        closePath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        arc: vi.fn(),
        arcTo: vi.fn(),
        quadraticCurveTo: vi.fn(),
        bezierCurveTo: vi.fn(),
        rect: vi.fn(),
        roundRect: vi.fn(),
        clip: vi.fn(),
        fill: vi.fn(),
        stroke: vi.fn(),
        createLinearGradient: vi.fn(makeGradient),
        createRadialGradient: vi.fn(makeGradient),
        createConicGradient: vi.fn(makeGradient),
        createImageData: vi.fn((w: number, h: number) => ({
          width: w,
          height: h,
          data: new Uint8ClampedArray(Math.max(0, w) * Math.max(0, h) * 4),
        })),
        putImageData: vi.fn(),
        drawImage: vi.fn((src: unknown, ...rest: unknown[]) => {
          rec.blits2d.push({ dstCanvas: canvas, src, args: rest });
        }),
        clearRect: vi.fn((x: number, y: number, w: number, h: number) => {
          rec.clearRects2d.push({ dstCanvas: canvas, args: [x, y, w, h] });
        }),
        fillRect: vi.fn((x: number, y: number, w: number, h: number) => {
          rec.fillRects2d.push({ dstCanvas: canvas, args: [x, y, w, h] });
        }),
        strokeRect: vi.fn(),
        getImageData: vi.fn(() => {
          rec.getImageDataCalls += 1;
          throw new Error('getImageData is strictly forbidden on renderer main thread');
        }),
      } as unknown as CanvasRenderingContext2D;

      ctx2dByCanvas.set(canvas, ctx2d);
      rec.context2dCanvases.push(canvas);
      return ctx2d;
    }

    return null;
  }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

  HTMLCanvasElement.prototype.toDataURL = vi.fn(function (this: HTMLCanvasElement) {
    dataUrlSeq += 1;
    return `data:image/png;base64,${btoa(`underlay-${dataUrlSeq}`)}`;
  }) as unknown as typeof HTMLCanvasElement.prototype.toDataURL;

  return rec;
}

describe('Adversarial: Under-Content Native-Stacking Point Light Architecture (root-underlay & local-underlay)', () => {
  let gfx: UnderlayGraphicsRecorder | null = null;
  const origDprDesc = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    setViewportSize(1440, 900);
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 1 });
  });

  afterEach(() => {
    while (getSharedSoftGlassRefCount(document) > 0) {
      releaseSharedSoftGlassEngine(document);
    }
    clearSoftGlassModuleCaches();
    gfx?.restore();
    gfx = null;
    if (origDprDesc) {
      Object.defineProperty(window, 'devicePixelRatio', origDprDesc);
    } else {
      delete (window as unknown as Record<string, unknown>).devicePixelRatio;
    }
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('enforces root-underlay contract: exact sibling anchoring after Plane 1 anchor at z-index -1, zero overlay canvases, setOverlayZIndex immunity, DOM-shift re-anchoring, and clean layer switching / teardown', () => {
    expect(DEFAULT_POINT_LIGHT_ROOT_UNDERLAY_Z_INDEX).toBe(-1);
    expect(DEFAULT_POINT_LIGHT_LOCAL_UNDERLAY_Z_INDEX).toBe(-1);

    gfx = installUnderlayGraphicsMock({ allowWebGL2: true });

    const stage = document.createElement('div');
    stage.id = 'apogee-bg-stage';
    const regionA = document.createElement('div');
    regionA.id = 'apogee-region-a-glass';
    regionA.style.position = 'fixed';
    regionA.style.zIndex = '-1';
    mockRect(regionA, { top: 0, left: 0, width: 1440, height: 900 });
    const rootEl = document.createElement('div');
    rootEl.id = 'root';
    document.body.append(stage, regionA, rootEl);

    const engine = createSoftGlassEngine(document);
    try {
      const layer: SoftGlassPointLightLayer = 'root-underlay';
      const handle = engine.attachSurface(regionA, {
        shape: {
          kind: 'l-panel',
          orientation: 'top-left',
          armWidth: 260,
          armHeight: 46,
          innerCornerRadius: 12,
          openEdges: { top: true, right: true, bottom: true, left: true },
        },
        params: { cornerRadius: 0, squircleExponent: 2.0 },
        skipFilterSdfClip: true,
        viewportCulling: false,
        pointLightLayer: layer,
      });

      engine.setPointLightCursor(260, 46, true, true);

      // ZERO top-level overlay canvases when no 'overlay' surface exists
      expect(document.querySelectorAll('.sg-point-light-overlay, .sg-point-light-dodge')).toHaveLength(0);
      for (const c of Array.from(document.querySelectorAll<HTMLCanvasElement>('canvas'))) {
        expect(Number(c.style.zIndex)).toBeLessThan(DEFAULT_POINT_LIGHT_DODGE_Z_INDEX);
      }

      // Exact sibling ordering: #apogee-bg-stage -> #apogee-region-a-glass -> root-overlay -> #root
      // (ZERO color-dodge root canvas so Region A matches Plane 2/Console 1:1 across dark & light backgrounds)
      expect(document.querySelectorAll('canvas.sg-point-light-root-dodge')).toHaveLength(0);
      const rootOverlay = document.querySelector<HTMLCanvasElement>('canvas.sg-point-light-root-overlay');
      expect(rootOverlay).not.toBeNull();
      expect(regionA.nextElementSibling).toBe(rootOverlay);
      expect(rootOverlay!.nextElementSibling).toBe(rootEl);

      expect(rootOverlay!.style.zIndex).toBe('-1');
      expect(['', 'normal']).toContain(rootOverlay!.style.mixBlendMode);
      expect(rootOverlay!.style.pointerEvents).toBe('none');
      expect(rootOverlay!.getAttribute('data-apogee-owned')).toBe('1');

      // setOverlayZIndex MUST NOT alter root-underlay z-index (-1)
      engine.setPointLightZIndex(2147483500, 2147483499);
      engine.setPointLightCursor(270, 52, true, true);
      expect(rootOverlay!.style.zIndex).toBe('-1');

      // DOM order shift: intruder inserted between regionA and root-overlay -> must re-anchor right after regionA
      const intruder = document.createElement('div');
      intruder.id = 'host-intruder';
      document.body.insertBefore(intruder, rootOverlay);
      expect(regionA.nextElementSibling).toBe(intruder);

      engine.notifySurfaceOrderChanged();
      engine.setPointLightCursor(264, 48, true, true);
      expect(regionA.nextElementSibling).toBe(rootOverlay);
      expect(rootOverlay!.nextElementSibling).toBe(intruder);

      // Anchor moved before stage -> root canvas follows anchor to its new sibling position
      document.body.insertBefore(regionA, stage);
      engine.notifySurfaceOrderChanged();
      engine.setPointLightCursor(262, 47, true, true);
      expect(regionA.nextElementSibling).toBe(rootOverlay);
      expect(rootOverlay!.nextElementSibling).toBe(stage);

      // Layer switch: root-underlay -> local-underlay disposes & removes root canvas cleanly
      const loseBeforeSwitch = gfx.loseContextCalls;
      handle.setOptions({ pointLightLayer: 'local-underlay' });
      engine.setPointLightCursor(262, 47, true, true);
      expect(document.querySelectorAll('.sg-point-light-root-dodge, .sg-point-light-root-overlay')).toHaveLength(0);
      expect(document.querySelectorAll('.sg-point-light-dodge, .sg-point-light-overlay')).toHaveLength(0);
      expect(gfx.loseContextCalls).toBeGreaterThanOrEqual(loseBeforeSwitch + 1);
      expect(regionA.nextElementSibling?.classList.contains('sg-point-light-local')).toBe(true);

      // Switch back: local-underlay -> root-underlay removes local canvas and re-mounts root-underlay right after anchor
      handle.setOptions({ pointLightLayer: 'root-underlay' });
      engine.setPointLightCursor(262, 47, true, true);
      expect(document.querySelectorAll('.sg-point-light-local')).toHaveLength(0);
      expect(document.querySelectorAll('.sg-point-light-dodge, .sg-point-light-overlay')).toHaveLength(0);
      expect(document.querySelectorAll('canvas.sg-point-light-root-dodge')).toHaveLength(0);
      const rootOverlay2 = document.querySelector<HTMLCanvasElement>('canvas.sg-point-light-root-overlay');
      expect(rootOverlay2).not.toBeNull();
      expect(regionA.nextElementSibling).toBe(rootOverlay2);
      expect(rootOverlay2!.style.zIndex).toBe('-1');

      // Detaching last root-underlay surface disposes & removes root canvas cleanly
      const loseBeforeDetach = gfx.loseContextCalls;
      handle.dispose();
      expect(document.querySelectorAll('.sg-point-light-root-dodge, .sg-point-light-root-overlay')).toHaveLength(0);
      expect(document.querySelectorAll('canvas')).toHaveLength(0);
      expect(gfx.loseContextCalls).toBeGreaterThanOrEqual(loseBeforeDetach + 1);
      expect(gfx.getImageDataCalls).toBe(0);
    } finally {
      engine.dispose();
    }
    expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
  });

  it('disposes top-level overlay canvases (z-index 2147483009/2147483010) when the last overlay surface switches to root-underlay/local-underlay or detaches while underlay surfaces remain', () => {
    gfx = installUnderlayGraphicsMock({ allowWebGL2: true });

    const regionA = document.createElement('div');
    regionA.id = 'apogee-region-a-glass';
    mockRect(regionA, { top: 0, left: 0, width: 1440, height: 900 });
    const card = document.createElement('div');
    mockRect(card, { top: 200, left: 200, width: 240, height: 100 });
    document.body.append(regionA, card);

    const engine = createSoftGlassEngine(document);
    try {
      const regionHandle = engine.attachSurface(regionA, {
        shape: { kind: 'rect' },
        params: { cornerRadius: 0, squircleExponent: 2.0 },
        viewportCulling: false,
        pointLightLayer: 'overlay',
      });
      engine.setPointLightCursor(260, 220, true, true);
      expect(document.querySelectorAll('.sg-point-light-dodge, .sg-point-light-overlay')).toHaveLength(2);

      // Switching the sole overlay surface to root-underlay MUST dispose & remove top-level overlay canvases
      regionHandle.setOptions({ pointLightLayer: 'root-underlay' });
      engine.setPointLightCursor(260, 220, true, true);
      expect(
        document.querySelectorAll('.sg-point-light-dodge, .sg-point-light-overlay'),
        'overlay canvases must be removed when 0 overlay surfaces remain after layer switch'
      ).toHaveLength(0);

      // Attaching a temporary overlay surface alongside a root-underlay surface, then detaching it,
      // MUST also remove top-level overlay canvases while preserving root-underlay
      const overlayHandle = engine.attachSurface(card, {
        shape: { kind: 'rect' },
        params: { cornerRadius: 12, squircleExponent: 2.0 },
        viewportCulling: false,
        pointLightLayer: 'overlay',
      });
      engine.setPointLightCursor(260, 220, true, true);
      expect(document.querySelectorAll('.sg-point-light-dodge, .sg-point-light-overlay')).toHaveLength(2);

      overlayHandle.dispose();
      engine.setPointLightCursor(260, 220, true, true);
      expect(
        document.querySelectorAll('.sg-point-light-dodge, .sg-point-light-overlay'),
        'overlay canvases must be removed when last overlay surface detaches'
      ).toHaveLength(0);
      expect(document.querySelectorAll('.sg-point-light-root-dodge')).toHaveLength(0);
      expect(document.querySelectorAll('.sg-point-light-root-overlay')).toHaveLength(1);
    } finally {
      engine.dispose();
    }
  });

  it('root-underlay degrades cleanly to Canvas2D anchored immediately after the surface at z-index -1 when WebGL2 fails', () => {
    gfx = installUnderlayGraphicsMock({ allowWebGL2: false });

    const stage = document.createElement('div');
    stage.id = 'apogee-bg-stage';
    const regionA = document.createElement('div');
    regionA.id = 'apogee-region-a-glass';
    mockRect(regionA, { top: 0, left: 0, width: 1440, height: 900 });
    const rootEl = document.createElement('div');
    rootEl.id = 'root';
    document.body.append(stage, regionA, rootEl);

    const engine = createSoftGlassEngine(document);
    try {
      const handle = engine.attachSurface(regionA, {
        shape: {
          kind: 'l-panel',
          orientation: 'top-left',
          armWidth: 260,
          armHeight: 46,
          innerCornerRadius: 12,
          openEdges: { top: true, right: true, bottom: true, left: true },
        },
        params: { cornerRadius: 0, squircleExponent: 2.0 },
        skipFilterSdfClip: true,
        viewportCulling: false,
        pointLightLayer: 'root-underlay',
      });

      expect(() => engine.setPointLightCursor(260, 46, true, true)).not.toThrow();
      expect(engine.getPointLightStats().backend).toBe('canvas2d');

      const canvases = Array.from(document.body.querySelectorAll<HTMLCanvasElement>('canvas'));
      expect(canvases.length).toBeGreaterThanOrEqual(1);
      // Anchored right after regionA and strictly before #root
      expect(regionA.nextElementSibling).toBe(canvases[0]);
      expect(canvases[canvases.length - 1].nextElementSibling).toBe(rootEl);

      for (const c of canvases) {
        expect(c.style.zIndex).toBe('-1');
        expect(c.getAttribute('data-apogee-owned')).toBe('1');
        expect(c.style.pointerEvents).toBe('none');
      }
      // Never mounts top-level overlay at 2147483009/2147483010
      expect(document.querySelectorAll('.sg-point-light-overlay, .sg-point-light-dodge')).toHaveLength(0);

      // setOverlayZIndex still ignored on Canvas2D root-underlay
      engine.setPointLightZIndex(2147483600, 2147483599);
      engine.setPointLightCursor(265, 50, true, true);
      for (const c of canvases) {
        expect(c.style.zIndex).toBe('-1');
      }

      // Detaching removes Canvas2D root-underlay cleanly
      handle.dispose();
      expect(document.querySelectorAll('canvas')).toHaveLength(0);

      // Local-underlay also degrades cleanly to Canvas2D when WebGL2 fails (no throw, sibling at z-index -1, normal blend)
      const localHost = document.createElement('div');
      const localPlate = document.createElement('div');
      localPlate.setAttribute('data-apogee-glass-plate', '1');
      mockRect(localPlate, { top: 200, left: 200, width: 220, height: 80 });
      const localContent = document.createElement('span');
      localHost.append(localPlate, localContent);
      document.body.appendChild(localHost);

      const localHandle = engine.attachSurface(localPlate, {
        preset: 'ide-dark-card',
        params: { cornerRadius: 12, squircleExponent: 2.0 },
        viewportCulling: false,
        pointLightLayer: 'local-underlay',
      });
      expect(() => engine.setPointLightCursor(260, 240, true, true)).not.toThrow();
      const localCanvas = localPlate.nextElementSibling as HTMLCanvasElement | null;
      expect(localCanvas).not.toBeNull();
      expect(localCanvas!.classList.contains('sg-point-light-local')).toBe(true);
      expect(localCanvas!.style.zIndex).toBe('-1');
      expect(['', 'normal']).toContain(localCanvas!.style.mixBlendMode);
      expect(localCanvas!.nextElementSibling).toBe(localContent);
      expect(document.querySelectorAll('.sg-point-light-overlay, .sg-point-light-dodge')).toHaveLength(0);

      // Out-of-range in Canvas2D fallback mode also immediately hides local canvas
      engine.setPointLightCursor(1350, 850, true, true);
      expect(localCanvas!.style.display).toBe('none');

      localHandle.dispose();
      expect(document.querySelectorAll('canvas')).toHaveLength(0);
      expect(gfx.getImageDataCalls).toBe(0);
    } finally {
      engine.dispose();
    }
  });

  it('enforces local-underlay contract: single shared detached offscreen WebGL2 renderer across 12 Light DOM & ShadowRoot surfaces, uRenderRole=3, sibling placement with normal blend, and re-anchoring', () => {
    gfx = installUnderlayGraphicsMock({ allowWebGL2: true });

    const engine = createSoftGlassEngine(document);
    const surfaces: Array<{
      label: string;
      parent: Element;
      plate: HTMLElement;
      content: HTMLElement;
      cx: number;
      cy: number;
    }> = [];

    try {
      // 10 Light DOM leaf-plate hosts arranged in a compact reachable grid
      for (let i = 0; i < 10; i += 1) {
        const host = document.createElement('div');
        host.style.position = 'relative';
        host.style.zIndex = '0';
        const plate = document.createElement('div');
        plate.setAttribute('data-apogee-glass-plate', '1');
        const left = 60 + (i % 5) * 180;
        const top = 60 + Math.floor(i / 5) * 120;
        mockRect(plate, { top, left, width: 150, height: 80 });
        const content = document.createElement('span');
        content.textContent = `item-${i}`;
        host.append(plate, content);
        document.body.appendChild(host);

        engine.attachSurface(plate, {
          preset: 'ide-dark-card',
          params: { cornerRadius: 12, squircleExponent: 2.0 },
          viewportCulling: false,
          pointLightLayer: 'local-underlay',
          label: `light-${i}`,
        });
        surfaces.push({ label: `light-${i}`, parent: host, plate, content, cx: left + 75, cy: top + 40 });
      }

      // 2 distinct ShadowRoot leaf-plate hosts (simulating Console Rail + second Shadow widget)
      const shadowRoots: ShadowRoot[] = [];
      for (let s = 0; s < 2; s += 1) {
        const srHost = document.createElement('div');
        const sr = srHost.attachShadow({ mode: 'open' });
        shadowRoots.push(sr);
        const rail = document.createElement('aside');
        const plate = document.createElement('div');
        plate.setAttribute('data-apogee-glass-plate', '1');
        const left = 1000 + s * 200;
        const top = 80;
        mockRect(plate, { top, left, width: 170, height: 220 });
        const inner = document.createElement('div');
        inner.className = 'ap-rail-inner';
        rail.append(plate, inner);
        sr.appendChild(rail);
        document.body.appendChild(srHost);

        engine.attachSurface(plate, {
          preset: 'ide-dark-card',
          params: { cornerRadius: 12, squircleExponent: 2.0 },
          viewportCulling: false,
          pointLightLayer: 'local-underlay',
          label: `shadow-${s}`,
        });
        surfaces.push({ label: `shadow-${s}`, parent: rail, plate, content: inner, cx: left + 85, cy: top + 110 });
      }

      // Sweep cursor so every single one of the 12 surfaces gets lit at least once
      for (const pos of [
        [240, 120],
        [720, 180],
        [1180, 190],
      ] as const) {
        engine.setPointLightCursor(pos[0], pos[1], true, true);
      }

      // CRITICAL INVARIANT 1: EXACTLY ONE shared WebGL2 context created across ALL 12 surfaces,
      // and its offscreen canvas is NEVER mounted in the DOM!
      expect(gfx.webgl2Canvases).toHaveLength(1);
      const sharedOffscreenGlCanvas = gfx.webgl2Canvases[0];
      expect(sharedOffscreenGlCanvas.isConnected).toBe(false);
      expect(document.contains(sharedOffscreenGlCanvas)).toBe(false);
      for (const sr of shadowRoots) {
        expect(sr.contains(sharedOffscreenGlCanvas)).toBe(false);
      }

      // CRITICAL INVARIANT 2: ZERO overlay or root-underlay canvases mounted anywhere
      expect(
        document.querySelectorAll(
          '.sg-point-light-overlay, .sg-point-light-dodge, .sg-point-light-root-dodge, .sg-point-light-root-overlay'
        )
      ).toHaveLength(0);

      // CRITICAL INVARIANT 3: Every surface (10 Light DOM + 2 ShadowRoot) has its own sibling
      // <canvas class="sg-point-light-local" data-apogee-owned="1" data-apogee-glass-light="1">
      // right after plate and strictly before content, at z-index: -1 with NO non-normal mix-blend-mode!
      for (const surf of surfaces) {
        const localCanvas = surf.plate.nextElementSibling as HTMLCanvasElement | null;
        expect(localCanvas, `${surf.label} missing local canvas sibling`).not.toBeNull();
        expect(localCanvas!.tagName).toBe('CANVAS');
        expect(localCanvas!.classList.contains('sg-point-light-local')).toBe(true);
        expect(localCanvas!.getAttribute('data-apogee-owned')).toBe('1');
        expect(localCanvas!.getAttribute('data-apogee-glass-light')).toBe('1');
        expect(localCanvas!.style.zIndex).toBe('-1');
        expect(localCanvas!.style.pointerEvents).toBe('none');
        expect(['', 'normal']).toContain(localCanvas!.style.mixBlendMode);
        expect(localCanvas!.style.mixBlendMode).not.toBe('color-dodge');
        expect(localCanvas!.style.mixBlendMode).not.toBe('screen');
        expect(localCanvas!.nextElementSibling).toBe(surf.content);
        expect(localCanvas!.getRootNode()).toBe(surf.plate.getRootNode());
      }

      // CRITICAL INVARIANT 4: All WebGL2 draws ran on the single detached offscreen canvas with uRenderRole === 3
      // and uQuadPad === 6, and blitted GPU-to-GPU via drawImage(sharedOffscreenGlCanvas, ...) with 0 getImageData!
      expect(gfx.draws.length).toBeGreaterThanOrEqual(12);
      for (const draw of gfx.draws) {
        expect(draw.canvas).toBe(sharedOffscreenGlCanvas);
        expect(draw.renderRole).toBe(3);
        expect(draw.quadPad).toBe(6);
        expect(draw.hasNaNUniform).toBe(false);
      }
      expect(gfx.blits2d.length).toBeGreaterThanOrEqual(12);
      for (const blit of gfx.blits2d) {
        expect(blit.src).toBe(sharedOffscreenGlCanvas);
        expect(blit.dstCanvas.classList.contains('sg-point-light-local')).toBe(true);
      }
      // Offscreen GL buffer must be cleared before each local surface draw (no cross-surface bleed!)
      const offscreenClears = gfx.clears.filter((c) => c.canvas === sharedOffscreenGlCanvas);
      expect(offscreenClears.length).toBeGreaterThanOrEqual(gfx.draws.length);

      // Re-anchoring check: intruder inserted between ShadowRoot plate & localCanvas -> re-anchors cleanly
      const srSurf = surfaces[10];
      const srLocalCanvas = srSurf.plate.nextElementSibling as HTMLCanvasElement;
      const srIntruder = document.createElement('span');
      srSurf.parent.insertBefore(srIntruder, srLocalCanvas);
      expect(srSurf.plate.nextElementSibling).toBe(srIntruder);

      engine.notifySurfaceOrderChanged();
      engine.setPointLightCursor(srSurf.cx, srSurf.cy, true, true);
      expect(srSurf.plate.nextElementSibling).toBe(srLocalCanvas);
      expect(srLocalCanvas.nextElementSibling).toBe(srIntruder);
      expect(gfx.getImageDataCalls).toBe(0);
    } finally {
      engine.dispose();
    }

    // Zero residue across Light DOM and both ShadowRoots + offscreen GL context lost
    expect(document.querySelectorAll('.sg-point-light-local, [data-apogee-owned="1"]')).toHaveLength(0);
    for (const surf of surfaces) {
      expect(surf.parent.querySelectorAll('.sg-point-light-local, [data-apogee-owned="1"]')).toHaveLength(0);
    }
    expect(gfx.loseContextCalls).toBeGreaterThanOrEqual(1);
  });

  it('immediately clears & hides local-underlay canvases when out-of-range, offscreen-culled, opacity:0, suspended, disabled, or cursor-left-viewport, and leaves zero residue on switch/detach/dispose', () => {
    gfx = installUnderlayGraphicsMock({ allowWebGL2: true });

    const makeHostPlate = (rect: { top: number; left: number; width: number; height: number }) => {
      const host = document.createElement('div');
      const plate = document.createElement('div');
      plate.setAttribute('data-apogee-glass-plate', '1');
      mockRect(plate, rect);
      const body = document.createElement('div');
      host.append(plate, body);
      document.body.appendChild(host);
      return { host, plate, body };
    };

    const near = makeHostPlate({ top: 100, left: 100, width: 180, height: 80 });
    const far = makeHostPlate({ top: 750, left: 1200, width: 180, height: 80 });
    const zeroOpacity = makeHostPlate({ top: 110, left: 110, width: 180, height: 80 });
    zeroOpacity.plate.style.opacity = '0';
    const parentZeroOpacity = makeHostPlate({ top: 120, left: 120, width: 180, height: 80 });
    parentZeroOpacity.host.style.opacity = '0';
    const culled = makeHostPlate({ top: 105, left: 105, width: 180, height: 80 });

    const pl = new GlassPointLightEngine(document);
    try {
      const syncLocal = (el: HTMLElement, rect: { width: number; height: number }, opts?: { enabled?: boolean; culled?: boolean; layer?: SoftGlassPointLightLayer }) => {
        pl.syncSurface({
          element: el,
          enabled: opts?.enabled ?? true,
          pointLightLayer: opts?.layer ?? 'local-underlay',
          culledByViewport: opts?.culled ?? false,
          localWidth: rect.width,
          localHeight: rect.height,
          quantizedWidth: rect.width,
          quantizedHeight: rect.height,
          cornerRadius: 12,
          squircleExponent: 2.0,
          bevelWidth: 24,
          shape: { kind: 'rect' },
        });
      };

      syncLocal(near.plate, { width: 180, height: 80 });
      syncLocal(far.plate, { width: 180, height: 80 });
      syncLocal(zeroOpacity.plate, { width: 180, height: 80 });
      syncLocal(parentZeroOpacity.plate, { width: 180, height: 80 });
      syncLocal(culled.plate, { width: 180, height: 80 }, { culled: true });

      // Frame 1: cursor over `near` -> ONLY `near` should be lit and visible!
      gfx.draws.length = 0;
      pl.setCursor(180, 140, true, true);

      const nearCanvas = near.host.querySelector<HTMLCanvasElement>('.sg-point-light-local');
      expect(nearCanvas).not.toBeNull();
      expect(nearCanvas!.style.display).not.toBe('none');
      expect(gfx.draws).toHaveLength(1);
      expect(gfx.draws[0].renderRole).toBe(3);

      // Unlit / out-of-range / opacity:0 / parent opacity:0 / culled surfaces never created (or hidden)
      for (const [name, host] of [
        ['far', far.host],
        ['zeroOpacity', zeroOpacity.host],
        ['parentZeroOpacity', parentZeroOpacity.host],
        ['culled', culled.host],
      ] as const) {
        const c = host.querySelector<HTMLCanvasElement>('.sg-point-light-local');
        if (c) {
          expect(c.style.display, `${name} must remain hidden`).toBe('none');
        }
      }

      // Frame 2: cursor moves far away to `far` -> `near` immediately clears & hides, `far` lights up!
      gfx.clearRects2d.length = 0;
      pl.setCursor(1280, 790, true, true);
      expect(nearCanvas!.style.display).toBe('none');
      expect(gfx.clearRects2d.some((cr) => cr.dstCanvas === nearCanvas)).toBe(true);

      const farCanvas = far.host.querySelector<HTMLCanvasElement>('.sg-point-light-local');
      expect(farCanvas).not.toBeNull();
      expect(farCanvas!.style.display).not.toBe('none');

      // Frame 3: cursor leaves viewport -> `far` immediately clears & hides!
      gfx.clearRects2d.length = 0;
      pl.setCursor(1280, 790, false, true);
      expect(farCanvas!.style.display).toBe('none');
      expect(gfx.clearRects2d.some((cr) => cr.dstCanvas === farCanvas)).toBe(true);

      // Frame 4: re-enter viewport -> visible, then setSuspended(true) -> immediately clears & hides!
      pl.setCursor(1280, 790, true, true);
      expect(farCanvas!.style.display).not.toBe('none');
      gfx.clearRects2d.length = 0;
      pl.setSuspended(true);
      expect(farCanvas!.style.display).toBe('none');
      expect(gfx.clearRects2d.some((cr) => cr.dstCanvas === farCanvas)).toBe(true);

      // Resume -> re-lights cleanly
      pl.setSuspended(false);
      pl.setCursor(1280, 790, true, true);
      expect(farCanvas!.style.display).not.toBe('none');

      // Dynamic opacity: 0 on previously lit surface -> notifyPositionChanged refreshes opacity & immediately clears/hides
      gfx.clearRects2d.length = 0;
      far.plate.style.opacity = '0';
      pl.notifyPositionChanged(far.plate);
      pl.setCursor(1281, 790, true, true);
      expect(farCanvas!.style.display).toBe('none');
      expect(gfx.clearRects2d.some((cr) => cr.dstCanvas === farCanvas)).toBe(true);

      // Restore opacity -> re-lights, then disabling pointLight (`enabled: false`) clears & hides/removes
      far.plate.style.opacity = '1';
      pl.notifyPositionChanged(far.plate);
      pl.setCursor(1282, 790, true, true);
      expect(farCanvas!.style.display).not.toBe('none');
      syncLocal(far.plate, { width: 180, height: 80 }, { enabled: false });
      pl.setCursor(1283, 790, true, true);
      const farAfterDisable = far.host.querySelector<HTMLCanvasElement>('.sg-point-light-local');
      if (farAfterDisable) {
        expect(farAfterDisable.style.display).toBe('none');
      }

      // Layer switch: re-light `near`, then switch `near` from 'local-underlay' -> 'root-underlay'
      pl.setCursor(180, 140, true, true);
      expect(near.host.querySelector('.sg-point-light-local')).not.toBeNull();
      syncLocal(near.plate, { width: 180, height: 80 }, { layer: 'root-underlay' });
      expect(near.host.querySelector('.sg-point-light-local')).toBeNull();

      // Switch back to local-underlay & detachSurface -> immediately removes sibling canvas
      syncLocal(near.plate, { width: 180, height: 80 }, { layer: 'local-underlay' });
      pl.setCursor(180, 140, true, true);
      expect(near.host.querySelector('.sg-point-light-local')).not.toBeNull();

      // Abrupt DOM removal without prior detachSurface must not throw and clears/hides local canvas cleanly
      near.plate.remove();
      expect(() => pl.setCursor(181, 140, true, true)).not.toThrow();
      const orphanCanvas = near.host.querySelector<HTMLCanvasElement>('.sg-point-light-local');
      if (orphanCanvas) {
        expect(orphanCanvas.style.display).toBe('none');
      }
      pl.detachSurface(near.plate);
      expect(near.host.querySelector('.sg-point-light-local')).toBeNull();

      // Completely scroll-clipped local-underlay surface inside overflow:auto ancestor must not draw & must hide
      const scrollWrap = document.createElement('div');
      scrollWrap.style.overflow = 'auto';
      mockRect(scrollWrap, { top: 400, left: 400, width: 300, height: 200 });
      const clippedHost = document.createElement('div');
      const clippedPlate = document.createElement('div');
      clippedPlate.setAttribute('data-apogee-glass-plate', '1');
      // Initially visible inside scrollWrap
      mockRect(clippedPlate, { top: 450, left: 450, width: 150, height: 60 });
      clippedHost.appendChild(clippedPlate);
      scrollWrap.appendChild(clippedHost);
      document.body.appendChild(scrollWrap);

      syncLocal(clippedPlate, { width: 150, height: 60 });
      pl.setCursor(500, 480, true, true);
      const clippedCanvas = clippedHost.querySelector<HTMLCanvasElement>('.sg-point-light-local');
      expect(clippedCanvas).not.toBeNull();
      expect(clippedCanvas!.style.display).not.toBe('none');

      // Scroll completely above scrollWrap viewport (bottom = 390 < scrollWrap.top = 400)
      mockRect(clippedPlate, { top: 330, left: 450, width: 150, height: 60 });
      pl.notifyPositionChanged(clippedPlate);
      pl.setCursor(500, 380, true, true);
      expect(clippedCanvas!.style.display).toBe('none');
      pl.detachSurface(clippedPlate);
      expect(clippedHost.querySelector('.sg-point-light-local')).toBeNull();
    } finally {
      pl.dispose();
      pl.dispose(); // idempotent double-dispose must never throw
    }

    // Zero residue & post-dispose event immunity
    expect(document.querySelectorAll('.sg-point-light-local, canvas, [data-apogee-owned="1"]')).toHaveLength(0);
    expect(() => {
      window.dispatchEvent(new Event('resize'));
      document.dispatchEvent(new MouseEvent('pointermove', { clientX: 150, clientY: 140 }));
    }).not.toThrow();
    expect(document.querySelectorAll('canvas')).toHaveLength(0);
    expect(gfx.getImageDataCalls).toBe(0);
  });

  it('survives extreme/degenerate local-underlay dimensions (>4096px, fractional, zero/NaN), enforces uQuadPad=0 on excludeRects>4 fallback, and cleanly coexists with root-underlay', () => {
    gfx = installUnderlayGraphicsMock({ allowWebGL2: true, maxTextureSize: 4096 });

    const makePlate = (rect: { top: number; left: number; width: number; height: number }) => {
      const host = document.createElement('div');
      const plate = document.createElement('div');
      plate.setAttribute('data-apogee-glass-plate', '1');
      mockRect(plate, rect);
      host.appendChild(plate);
      document.body.appendChild(host);
      return { host, plate };
    };

    const regionA = document.createElement('div');
    regionA.id = 'apogee-region-a-glass';
    mockRect(regionA, { top: 0, left: 0, width: 1440, height: 900 });
    document.body.appendChild(regionA);

    const ultraWide = makePlate({ top: 100, left: -200, width: 5400, height: 120 });
    const ultraTall = makePlate({ top: -100, left: 200, width: 120, height: 5400 });
    const fractional = makePlate({ top: 80.63, left: 100.37, width: 318.38, height: 40.4 });
    const zeroBox = makePlate({ top: 100, left: 100, width: 0, height: 0 });
    const fallback5 = makePlate({ top: 140, left: 160, width: 320, height: 160 });

    const pl = new GlassPointLightEngine(document);
    try {
      // Plane 1 root-underlay coexisting in same engine
      pl.syncSurface({
        element: regionA,
        enabled: true,
        pointLightLayer: 'root-underlay',
        culledByViewport: false,
        localWidth: 1440,
        localHeight: 900,
        quantizedWidth: 1440,
        quantizedHeight: 900,
        cornerRadius: 0,
        squircleExponent: 2.0,
        bevelWidth: 24,
        shape: {
          kind: 'l-panel',
          orientation: 'top-left',
          armWidth: 260,
          armHeight: 46,
          innerCornerRadius: 12,
          openEdges: { top: true, right: true, bottom: true, left: true },
        },
      });

      const addLocal = (
        el: HTMLElement,
        w: number,
        h: number,
        excludeRects?: Array<{ x: number; y: number; width: number; height: number; radius?: number }>
      ) => {
        pl.syncSurface({
          element: el,
          enabled: true,
          pointLightLayer: 'local-underlay',
          culledByViewport: false,
          localWidth: w,
          localHeight: h,
          quantizedWidth: w,
          quantizedHeight: h,
          cornerRadius: 16,
          squircleExponent: 2.0,
          bevelWidth: 24,
          shape: { kind: 'rect' },
          excludeRects,
        });
      };

      addLocal(ultraWide.plate, 5400, 120);
      addLocal(ultraTall.plate, 120, 5400);
      addLocal(fractional.plate, 318.38, 40.4);
      addLocal(zeroBox.plate, 0, 0);
      addLocal(fallback5.plate, 320, 160, [
        { x: 10, y: 10, width: 24, height: 24, radius: 4 },
        { x: 46, y: 10, width: 24, height: 24, radius: 4 },
        { x: 82, y: 10, width: 24, height: 24, radius: 4 },
        { x: 118, y: 10, width: 24, height: 24, radius: 4 },
        { x: 154, y: 10, width: 24, height: 24, radius: 4 },
      ]);

      for (const dpr of [1, 2]) {
        Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: dpr });
        window.dispatchEvent(new Event('resize'));
        gfx.draws.length = 0;

        expect(() => pl.setCursor(250, 150, true, true)).not.toThrow();

        // ZERO top-level overlay canvases
        expect(document.querySelectorAll('.sg-point-light-overlay, .sg-point-light-dodge')).toHaveLength(0);

        // Total WebGL2 contexts: 1 single-pass root-underlay + 1 shared offscreen local-underlay = 2
        expect(gfx.webgl2Canvases).toHaveLength(2);
        const offscreenCanvas = gfx.webgl2Canvases.find((c) => !c.isConnected)!;
        expect(offscreenCanvas).toBeDefined();
        expect(offscreenCanvas.width).toBeLessThanOrEqual(4096);
        expect(offscreenCanvas.height).toBeLessThanOrEqual(4096);

        const localDraws = gfx.draws.filter((d) => d.canvas === offscreenCanvas);
        const rootDraws = gfx.draws.filter((d) => d.canvas !== offscreenCanvas);

        // Root-underlay drew ONLY Region A with unified single-pass uRenderRole === 3 (matching local-underlay 1:1)
        expect(rootDraws).toHaveLength(1);
        for (const rd of rootDraws) {
          expect(rd.shapeKind).toBe(2);
          expect(rd.collimation).toBeCloseTo(0.8, 5);
          expect(rd.renderRole).toBe(3);
          expect(rd.hasNaNUniform).toBe(false);
        }

        // Local-underlay drew ONLY role=3, with valid non-negative scissor/viewport clamped within offscreen FB
        expect(localDraws).toHaveLength(4); // ultraWide, ultraTall, fractional, fallback5
        for (const ld of localDraws) {
          expect(ld.renderRole).toBe(3);
          expect(ld.hasNaNUniform).toBe(false);
          expect(ld.canvasWidth).toBeGreaterThan(0);
          expect(ld.canvasWidth).toBeLessThanOrEqual(4096);
          expect(ld.canvasHeight).toBeGreaterThan(0);
          expect(ld.canvasHeight).toBeLessThanOrEqual(4096);
          if (ld.glViewport) {
            const [vx, vy, vw, vh] = ld.glViewport;
            expect(vx).toBeGreaterThanOrEqual(0);
            expect(vy).toBeGreaterThanOrEqual(0);
            expect(vw).toBeGreaterThan(0);
            expect(vh).toBeGreaterThan(0);
            expect(vx + vw).toBeLessThanOrEqual(ld.canvasWidth);
            expect(vy + vh).toBeLessThanOrEqual(ld.canvasHeight);
          }
          if (ld.scissor) {
            const [sx, sy, sw, sh] = ld.scissor;
            expect(sx).toBeGreaterThanOrEqual(0);
            expect(sy).toBeGreaterThanOrEqual(0);
            expect(sw).toBeGreaterThan(0);
            expect(sh).toBeGreaterThan(0);
            expect(sx + sw).toBeLessThanOrEqual(ld.canvasWidth);
            expect(sy + sh).toBeLessThanOrEqual(ld.canvasHeight);
          }
        }

        // Analytical surfaces use uQuadPad === 6 while excludeRects > 4 fallback resets uQuadPad === 0!
        const analyticalLocal = localDraws.filter((d) => d.shapeKind !== 0);
        const fallbackLocal = localDraws.filter((d) => d.shapeKind === 0);
        expect(analyticalLocal).toHaveLength(3);
        for (const d of analyticalLocal) {
          expect(d.quadPad).toBe(6);
        }
        expect(fallbackLocal).toHaveLength(1);
        expect(fallbackLocal[0].quadPad).toBe(0);

        // Degenerate zeroBox never created a visible local canvas
        const zeroCanvas = zeroBox.host.querySelector<HTMLCanvasElement>('.sg-point-light-local');
        if (zeroCanvas) expect(zeroCanvas.style.display).toBe('none');
      }

      // Detaching fallback5 must delete its normal texture on the offscreen GL context
      const deletedBefore = gfx.deletedTextures;
      pl.detachSurface(fallback5.plate);
      expect(gfx.deletedTextures).toBeGreaterThan(deletedBefore);
    } finally {
      pl.dispose();
    }

    // All created textures must be released cleanly on dispose
    expect(gfx.deletedTextures).toBe(gfx.createdTextures);
    expect(document.querySelectorAll('canvas')).toHaveLength(0);
  });

  it('rejects non-finite (NaN / Infinity) surface dimensions and rects on local-underlay without emitting NaN uniforms or invalid GL scissor calls', () => {
    gfx = installUnderlayGraphicsMock({ allowWebGL2: true, maxTextureSize: 4096 });

    const host = document.createElement('div');
    const nanPlate = document.createElement('div');
    nanPlate.setAttribute('data-apogee-glass-plate', '1');
    mockRect(nanPlate, { top: Number.NaN, left: 100, width: Number.NaN, height: 40 });
    host.appendChild(nanPlate);
    document.body.appendChild(host);

    const pl = new GlassPointLightEngine(document);
    try {
      pl.syncSurface({
        element: nanPlate,
        enabled: true,
        pointLightLayer: 'local-underlay',
        culledByViewport: false,
        localWidth: Number.NaN,
        localHeight: 40,
        quantizedWidth: Number.NaN,
        quantizedHeight: 40,
        cornerRadius: 16,
        squircleExponent: 2.0,
        bevelWidth: 24,
        shape: { kind: 'rect' },
      });

      expect(() => pl.setCursor(150, 150, true, true)).not.toThrow();
      expect(gfx.draws, 'NaN-dimensioned surface must be rejected before issuing WebGL2 draws').toHaveLength(0);
      const localCanvas = host.querySelector<HTMLCanvasElement>('.sg-point-light-local');
      if (localCanvas) {
        expect(localCanvas.style.display).toBe('none');
      }
    } finally {
      pl.dispose();
    }
  });

  it('enforces real ESSL 3.00 / ANGLE shader hygiene on uRenderRole == 3: zero struct ternaries, uniform-control-flow derivatives before returns, RGSS + outward micro-halo on role 3, and zero halo leak into role 1 or 2', () => {
    const baseOpticsSnapshot = structuredClone(SOFT_GLASS_BASE_OPTICS);
    const pointLightSnapshot = structuredClone(DEFAULT_POINT_LIGHT_CONFIG);

    gfx = installUnderlayGraphicsMock({ allowWebGL2: true });
    const plate = document.createElement('div');
    mockRect(plate, { top: 100, left: 100, width: 280, height: 90 });
    document.body.appendChild(plate);

    const pl = new GlassPointLightEngine(document);
    try {
      pl.syncSurface({
        element: plate,
        enabled: true,
        pointLightLayer: 'local-underlay',
        culledByViewport: false,
        localWidth: 280,
        localHeight: 90,
        quantizedWidth: 280,
        quantizedHeight: 90,
        cornerRadius: 16,
        squircleExponent: 2.0,
        bevelWidth: 24,
        shape: { kind: 'rect' },
      });
      pl.setCursor(200, 140, true, true);
    } finally {
      pl.dispose();
    }

    const vsRaw = gfx.shaderSources.find((s) => /\bgl_Position\b/.test(s.source))?.source;
    const fsRaw = gfx.shaderSources.find((s) => /\bout\s+vec4\s+outColor\s*;/.test(s.source))?.source;
    expect(vsRaw, 'missing compiled local-underlay vertex shader').toBeDefined();
    expect(fsRaw, 'missing compiled local-underlay fragment shader').toBeDefined();
    expect(vsRaw!).toMatch(/^#version 300 es\r?\n/);
    expect(fsRaw!).toMatch(/^#version 300 es\r?\n/);

    const stripComments = (src: string): string =>
      src
        .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
        .replace(/\/\/[^\n]*/g, '');
    const extractBlock = (code: string, openIdx: number): string => {
      let depth = 0;
      for (let i = openIdx; i < code.length; i += 1) {
        if (code[i] === '{') depth += 1;
        else if (code[i] === '}') {
          depth -= 1;
          if (depth === 0) return code.slice(openIdx + 1, i);
        }
      }
      throw new Error(`Unclosed GLSL block at ${openIdx}`);
    };

    const vsCode = stripComments(vsRaw!);
    const fsCode = stripComments(fsRaw!);

    // 1. Uniform-control-flow derivatives before ANY early return or discard
    const mainMatch = /\bvoid\s+main\s*\(\s*\)\s*\{/.exec(fsCode);
    expect(mainMatch).not.toBeNull();
    const mainOpen = mainMatch!.index + mainMatch![0].length - 1;
    const mainBody = extractBlock(fsCode, mainOpen);
    const firstReturn = /\breturn\b/.exec(mainBody);
    expect(firstReturn).not.toBeNull();
    expect(/\bdiscard\b/.test(mainBody.slice(0, firstReturn!.index))).toBe(false);

    const derivMatches = Array.from(fsCode.matchAll(/\b(dFdx|dFdy|fwidth)\s*\(/g));
    expect(derivMatches.length).toBeGreaterThanOrEqual(3);
    for (const m of derivMatches) {
      const rel = m.index! - (mainOpen + 1);
      expect(rel, `${m[1]} must execute before first return`).toBeGreaterThanOrEqual(0);
      expect(rel, `${m[1]} must execute before first return`).toBeLessThan(firstReturn!.index);
      let braceDepth = 0;
      for (let i = 0; i < rel; i += 1) {
        if (mainBody[i] === '{') braceDepth += 1;
        else if (mainBody[i] === '}') braceDepth -= 1;
      }
      expect(braceDepth, `${m[1]} must sit at brace depth 0 (uniform control flow)`).toBe(0);
    }

    // 2. uRenderRole == 3 included in RGSS outer micro-halo + non-RGSS depth < 0 outer micro-halo
    const rgssMatch = /\bif\s*\(\s*uShapeKind\s*!=\s*0\s*&&\s*abs\s*\(\s*depth\s*\)\s*<\s*3\.0\s*\)\s*\{/.exec(mainBody);
    expect(rgssMatch).not.toBeNull();
    const rgssBlock = extractBlock(mainBody, rgssMatch!.index + rgssMatch![0].length - 1);
    expect(rgssBlock).toMatch(/uRenderRole\s*==\s*3/);
    expect(rgssBlock).toMatch(/evalOuterMicroHaloAt/);
    expect(mainBody).toMatch(
      /\bif\s*\(\s*uShapeKind\s*!=\s*0\s*&&\s*\(\s*uRenderRole\s*==\s*0\s*\|\|\s*uRenderRole\s*==\s*3\s*\)\s*&&\s*depth\s*<\s*0\.0\s*\)\s*\{[\s\S]*?evalOuterMicroHaloAt/
    );

    // Zero rimOuterHalo / rimEnergyOut leak in role 1 (dodge) or role 2 (occlusion), and both return early
    let lastEarlyRoleEnd = 0;
    for (const roleNum of [1, 2] as const) {
      const matches = Array.from(mainBody.matchAll(new RegExp(`\\bif\\s*\\(\\s*uRenderRole\\s*==\\s*${roleNum}\\s*\\)\\s*\\{`, 'g')));
      expect(matches.length, `missing uRenderRole == ${roleNum} block`).toBeGreaterThanOrEqual(1);
      for (const rm of matches) {
        const openIdx = rm.index! + rm[0].length - 1;
        const blk = extractBlock(mainBody, openIdx);
        expect(blk, `uRenderRole == ${roleNum} must never touch rimOuterHalo/rimEnergyOut`).not.toMatch(
          /\brimOuterHalo\b|\brimEnergyOut\b/
        );
        expect(blk, `uRenderRole == ${roleNum} must return before role 0/3 epilogue`).toMatch(/\breturn\s*;/);
        lastEarlyRoleEnd = Math.max(lastEarlyRoleEnd, openIdx + blk.length + 2);
      }
    }

    // Post-role1/role2 output epilogue explicitly differentiates uRenderRole == 3 with calibrated interior
    // radiance, outward micro-bloom (rimEnergyOut), orthogonal rim dimming (uOrthogonalDim), and vec4 outColor
    const role03Epilogue = mainBody.slice(lastEarlyRoleEnd);
    expect(role03Epilogue, 'output epilogue must explicitly handle uRenderRole == 3').toMatch(
      /\buRenderRole\s*==\s*3\b/
    );
    expect(role03Epilogue).toMatch(/\brimEnergyOut\b/);
    expect(role03Epilogue).toMatch(/\buVolumetricDodge\b/);
    expect(role03Epilogue).toMatch(/\buOrthogonalDim\b/);
    expect(role03Epilogue).toMatch(/\boutColor\s*=\s*vec4\s*\(/);

    // 3. Zero struct-valued ternaries across BOTH VS and FS (ESSL 3.00 / ANGLE strict rule)
    for (const [stage, code] of [
      ['VS', vsCode],
      ['FS', fsCode],
    ] as const) {
      const structNames = new Set<string>();
      for (const m of code.matchAll(/\bstruct\s+([A-Za-z_]\w*)\s*\{/g)) structNames.add(m[1]);
      const structTokens = new Set<string>(structNames);
      for (const st of structNames) {
        for (const m of code.matchAll(new RegExp(`\\b${st}\\b\\s+([A-Za-z_]\\w*)`, 'g'))) {
          structTokens.add(m[1]);
        }
      }
      const violations: string[] = [];
      for (let q = 0; q < code.length; q += 1) {
        if (code[q] !== '?') continue;
        let pD = 0, bD = 0, cD = 0, nestQ = 0, colon = -1;
        for (let j = q + 1; j < code.length; j += 1) {
          const ch = code[j];
          if (ch === '(') pD += 1;
          else if (ch === ')') { if (pD === 0) break; pD -= 1; }
          else if (ch === '[') bD += 1;
          else if (ch === ']') { if (bD === 0) break; bD -= 1; }
          else if (ch === '{') cD += 1;
          else if (ch === '}') { if (cD === 0) break; cD -= 1; }
          else if (pD === 0 && bD === 0 && cD === 0) {
            if (ch === '?') nestQ += 1;
            else if (ch === ':') { if (nestQ > 0) nestQ -= 1; else { colon = j; break; } }
          }
        }
        expect(colon, `${stage}: unmatched '?'`).toBeGreaterThan(q);
        const trueBr = code.slice(q + 1, colon).trim().replace(/^\(+|\)+$/g, '');
        let end = code.length;
        pD = 0; bD = 0; cD = 0; nestQ = 0;
        for (let j = colon + 1; j < code.length; j += 1) {
          const ch = code[j];
          if (ch === '(') pD += 1;
          else if (ch === ')') { if (pD === 0) { end = j; break; } pD -= 1; }
          else if (ch === '[') bD += 1;
          else if (ch === ']') { if (bD === 0) { end = j; break; } bD -= 1; }
          else if (ch === '{') cD += 1;
          else if (ch === '}') { if (cD === 0) { end = j; break; } cD -= 1; }
          else if (pD === 0 && bD === 0 && cD === 0) {
            if (ch === '?') nestQ += 1;
            else if (ch === ':') { if (nestQ > 0) nestQ -= 1; else { end = j; break; } }
            else if (ch === ';' || ch === ',') { end = j; break; }
          }
        }
        const falseBr = code.slice(colon + 1, end).trim().replace(/^\(+|\)+$/g, '');
        const check = (expr: string) => {
          const id = expr.match(/^([A-Za-z_]\w*)(?:\s*\([\s\S]*\))?$/);
          return id ? structTokens.has(id[1]) : false;
        };
        if (check(trueBr)) violations.push(`${stage} true: ${trueBr}`);
        if (check(falseBr)) violations.push(`${stage} false: ${falseBr}`);
      }
      expect(violations, `${stage} struct-valued ternary violations`).toEqual([]);
    }

    expect(SOFT_GLASS_BASE_OPTICS).toEqual(baseOpticsSnapshot);
    expect(DEFAULT_POINT_LIGHT_CONFIG).toEqual(pointLightSnapshot);
  });

  it('enforces unified single-pass uRenderRole === 3 parity between Plane 1 (root-underlay) and Plane 2 (local-underlay): zero .sg-point-light-root-dodge across volumetricDodge=0.8 and 0->1->0 toggles, single anchored canvas at z-index -1 normal blend, and exact uniform parity', () => {
    gfx = installUnderlayGraphicsMock({ allowWebGL2: true });

    const stage = document.createElement('div');
    stage.id = 'apogee-bg-stage';
    const rootAnchor = document.createElement('div');
    rootAnchor.id = 'apogee-region-a-glass';
    rootAnchor.style.position = 'fixed';
    rootAnchor.style.zIndex = '-1';
    mockRect(rootAnchor, { top: 0, left: 0, width: 1440, height: 900 });

    const host = document.createElement('div');
    const localPlate = document.createElement('div');
    localPlate.setAttribute('data-apogee-glass-plate', '1');
    mockRect(localPlate, { top: 80, left: 100, width: 320, height: 120 });
    host.appendChild(localPlate);

    document.body.append(stage, rootAnchor, host);

    const customCfg = {
      enabled: true,
      intensity: 1.37,
      volumetricDodge: 0.8,
      frostedScatter: 0.42,
      bevelSpecular: 1.65,
      rimWidth: 2.35,
      bevelRoughness: 0.31,
      orthogonalDim: 0.28,
      zHeight: 74,
      radius: 360,
    };

    // 1. Direct GlassPointLightEngine verification
    const pl = new GlassPointLightEngine(document, customCfg);
    try {
      pl.syncSurface({
        element: rootAnchor,
        enabled: true,
        pointLightLayer: 'root-underlay',
        culledByViewport: false,
        localWidth: 1440,
        localHeight: 900,
        quantizedWidth: 1440,
        quantizedHeight: 900,
        cornerRadius: 0,
        squircleExponent: 2.0,
        bevelWidth: 24,
        shape: {
          kind: 'l-panel',
          orientation: 'top-left',
          armWidth: 260,
          armHeight: 46,
          innerCornerRadius: 12,
          openEdges: { top: true, right: true, bottom: true, left: true },
        },
      });
      pl.syncSurface({
        element: localPlate,
        enabled: true,
        pointLightLayer: 'local-underlay',
        culledByViewport: false,
        localWidth: 320,
        localHeight: 120,
        quantizedWidth: 320,
        quantizedHeight: 120,
        cornerRadius: 16,
        squircleExponent: 2.0,
        bevelWidth: 24,
        shape: { kind: 'rect' },
      });

      const assertParityForDodge = (expectedDodge: number, stepLabel: string) => {
        gfx!.draws.length = 0;
        pl.setCursor(220, 110, true, true);

        // MUST NEVER create or mount .sg-point-light-root-dodge or any color-dodge canvas
        expect(
          document.querySelectorAll('.sg-point-light-root-dodge, .sg-point-light-dodge'),
          `${stepLabel}: zero color-dodge canvases`
        ).toHaveLength(0);
        for (const c of Array.from(document.querySelectorAll<HTMLCanvasElement>('canvas'))) {
          expect(c.style.mixBlendMode, `${stepLabel}: no canvas may use color-dodge`).not.toBe('color-dodge');
        }

        // Exactly ONE root-underlay canvas anchored right after rootAnchor at z-index: -1, normal blend
        const rootOverlays = Array.from(
          document.querySelectorAll<HTMLCanvasElement>('canvas.sg-point-light-root-overlay')
        );
        expect(rootOverlays, `${stepLabel}: exactly one root-overlay canvas`).toHaveLength(1);
        const rootCanvas = rootOverlays[0];
        expect(rootAnchor.nextElementSibling, `${stepLabel}: anchored immediately after rootAnchor`).toBe(
          rootCanvas
        );
        expect(rootCanvas.style.zIndex).toBe('-1');
        expect(['', 'normal']).toContain(rootCanvas.style.mixBlendMode);

        // Partition draws: root-underlay vs detached offscreen local-underlay
        const offscreenCanvas = gfx!.webgl2Canvases.find((c) => !c.isConnected)!;
        expect(offscreenCanvas, `${stepLabel}: offscreen local WebGL2 canvas`).toBeDefined();
        const rootDraws = gfx!.draws.filter((d) => d.canvas === rootCanvas);
        const localDraws = gfx!.draws.filter((d) => d.canvas === offscreenCanvas);
        expect(rootDraws, `${stepLabel}: 1 root-underlay draw`).toHaveLength(1);
        expect(localDraws, `${stepLabel}: 1 local-underlay draw`).toHaveLength(1);

        const rd = rootDraws[0];
        const ld = localDraws[0];

        // Unified uRenderRole === 3 (NEVER 0 or 1!)
        expect(rd.renderRole, `${stepLabel}: root uRenderRole === 3`).toBe(3);
        expect(ld.renderRole, `${stepLabel}: local uRenderRole === 3`).toBe(3);
        expect(gfx!.draws.some((d) => d.renderRole === 0 || d.renderRole === 1)).toBe(false);

        // Exact uniform parity between root-underlay and local-underlay
        expect(rd.volumetricDodge, `${stepLabel}: uVolumetricDodge`).toBeCloseTo(expectedDodge, 5);
        expect(rd.volumetricDodge).toBeCloseTo(ld.volumetricDodge, 6);
        expect(rd.intensity, `${stepLabel}: uIntensity`).toBeCloseTo(customCfg.intensity, 5);
        expect(rd.intensity).toBeCloseTo(ld.intensity, 6);
        expect(rd.frostedScatter, `${stepLabel}: uFrostedScatter`).toBeCloseTo(customCfg.frostedScatter, 5);
        expect(rd.frostedScatter).toBeCloseTo(ld.frostedScatter, 6);
        expect(rd.bevelSpecular, `${stepLabel}: uBevelSpecular`).toBeCloseTo(customCfg.bevelSpecular, 5);
        expect(rd.bevelSpecular).toBeCloseTo(ld.bevelSpecular, 6);
        expect(rd.rimWidth, `${stepLabel}: uRimWidth`).toBeCloseTo(customCfg.rimWidth, 5);
        expect(rd.rimWidth).toBeCloseTo(ld.rimWidth, 6);
        expect(rd.quadPad, `${stepLabel}: root uQuadPad === 6`).toBe(6);
        expect(ld.quadPad, `${stepLabel}: local uQuadPad === 6`).toBe(6);
        expect(rd.blendFunc).toEqual([1, 0x0303]); // ONE, ONE_MINUS_SRC_ALPHA
        expect(ld.blendFunc).toEqual([1, 0x0303]);
        expect(rd.hasNaNUniform).toBe(false);
        expect(ld.hasNaNUniform).toBe(false);
      };

      // Initial volumetricDodge = 0.8
      assertParityForDodge(0.8, 'init-0.8');

      // Dynamic toggle 0 -> 1 -> 0 via updateConfig()
      for (const nextDodge of [0, 1, 0] as const) {
        pl.updateConfig({ volumetricDodge: nextDodge });
        assertParityForDodge(nextDodge, `toggle-${nextDodge}`);
      }

      // Opacity attenuation parity (0.65 on both surfaces -> identical uIntensity)
      rootAnchor.style.opacity = '0.65';
      localPlate.style.opacity = '0.65';
      pl.notifyPositionChanged();
      gfx.draws.length = 0;
      pl.setCursor(220, 110, true, true);
      const rootCanvas = document.querySelector<HTMLCanvasElement>('canvas.sg-point-light-root-overlay')!;
      const offscreenCanvas = gfx.webgl2Canvases.find((c) => !c.isConnected)!;
      const rdOp = gfx.draws.find((d) => d.canvas === rootCanvas)!;
      const ldOp = gfx.draws.find((d) => d.canvas === offscreenCanvas)!;
      expect(rdOp.intensity).toBeCloseTo(customCfg.intensity * 0.65, 4);
      expect(rdOp.intensity).toBeCloseTo(ldOp.intensity, 5);
      expect(gfx.getImageDataCalls).toBe(0);
    } finally {
      pl.dispose();
    }

    // 2. End-to-end SvgGlassFilterEngine verification with identical config & dynamic updatePointLight()
    rootAnchor.style.opacity = '1';
    localPlate.style.opacity = '1';
    const svgEngine = new SvgGlassFilterEngine(document, { pointLight: customCfg });
    try {
      svgEngine.attachSurface(rootAnchor, {
        shape: {
          kind: 'l-panel',
          orientation: 'top-left',
          armWidth: 260,
          armHeight: 46,
          innerCornerRadius: 12,
          openEdges: { top: true, right: true, bottom: true, left: true },
        },
        params: { cornerRadius: 0, squircleExponent: 2.0 },
        skipFilterSdfClip: true,
        viewportCulling: false,
        pointLightLayer: 'root-underlay',
      });
      svgEngine.attachSurface(localPlate, {
        shape: { kind: 'rect' },
        params: { cornerRadius: 16, squircleExponent: 2.0 },
        viewportCulling: false,
        pointLightLayer: 'local-underlay',
      });

      for (const nextDodge of [0.8, 0, 1, 0] as const) {
        svgEngine.updatePointLight({ volumetricDodge: nextDodge });
        gfx.draws.length = 0;
        svgEngine.setPointLightCursor(220, 110, true, true);

        expect(document.querySelectorAll('.sg-point-light-root-dodge')).toHaveLength(0);
        const rootCanvas = document.querySelector<HTMLCanvasElement>('canvas.sg-point-light-root-overlay');
        expect(rootCanvas).not.toBeNull();
        expect(rootAnchor.nextElementSibling).toBe(rootCanvas);
        expect(rootCanvas!.style.zIndex).toBe('-1');
        expect(['', 'normal']).toContain(rootCanvas!.style.mixBlendMode);

        const rd = gfx.draws.find((d) => d.canvas === rootCanvas)!;
        const ld = gfx.draws.find((d) => !d.canvas.isConnected)!;
        expect(rd.renderRole).toBe(3);
        expect(ld.renderRole).toBe(3);
        expect(rd.volumetricDodge).toBeCloseTo(nextDodge, 5);
        expect(rd.volumetricDodge).toBeCloseTo(ld.volumetricDodge, 6);
        expect(rd.intensity).toBeCloseTo(ld.intensity, 6);
        expect(rd.frostedScatter).toBeCloseTo(ld.frostedScatter, 6);
        expect(rd.bevelSpecular).toBeCloseTo(ld.bevelSpecular, 6);
        expect(rd.rimWidth).toBeCloseTo(ld.rimWidth, 6);
        expect(rd.quadPad).toBe(6);
        expect(ld.quadPad).toBe(6);
      }
      expect(gfx.getImageDataCalls).toBe(0);
    } finally {
      svgEngine.dispose();
    }
    expect(document.querySelectorAll('canvas')).toHaveLength(0);
  });

  it('overlapping root-underlay surfaces emit upper-surface SDF occlusion pass (uRenderRole === 2, uQuadPad === 0) followed by unified uRenderRole === 3 pass (uQuadPad === 6) with zero color-dodge canvases and zero getImageData calls', () => {
    gfx = installUnderlayGraphicsMock({ allowWebGL2: true });

    const lowerRoot = document.createElement('div');
    lowerRoot.style.position = 'fixed';
    lowerRoot.style.zIndex = '-2';
    mockRect(lowerRoot, { top: 0, left: 0, width: 640, height: 480 });

    const upperRoot = document.createElement('div');
    upperRoot.style.position = 'fixed';
    upperRoot.style.zIndex = '-1';
    mockRect(upperRoot, { top: 80, left: 100, width: 320, height: 220 });

    const disjointRoot = document.createElement('div');
    disjointRoot.style.position = 'fixed';
    disjointRoot.style.zIndex = '-1';
    mockRect(disjointRoot, { top: 80, left: 720, width: 220, height: 180 });

    document.body.append(lowerRoot, upperRoot, disjointRoot);

    const pl = new GlassPointLightEngine(document, {
      enabled: true,
      intensity: 1.2,
      volumetricDodge: 0.8,
      radius: 420,
    });

    try {
      const registerRoot = (el: HTMLElement, w: number, h: number) => {
        pl.syncSurface({
          element: el,
          enabled: true,
          pointLightLayer: 'root-underlay',
          culledByViewport: false,
          localWidth: w,
          localHeight: h,
          quantizedWidth: w,
          quantizedHeight: h,
          cornerRadius: 12,
          squircleExponent: 2.0,
          bevelWidth: 24,
          shape: { kind: 'rect' },
        });
      };

      registerRoot(lowerRoot, 640, 480);
      registerRoot(upperRoot, 320, 220);
      registerRoot(disjointRoot, 220, 180);

      // Cursor placed in the overlap region of lowerRoot + upperRoot (out of range of disjointRoot? No, 720 - 200 = 520 < 420*1.45=609 -> all 3 lit!)
      gfx.draws.length = 0;
      pl.setCursor(200, 160, true, true);

      // Zero color-dodge canvases anywhere & exactly ONE .sg-point-light-root-overlay
      expect(document.querySelectorAll('.sg-point-light-root-dodge, .sg-point-light-dodge')).toHaveLength(0);
      const rootOverlays = document.querySelectorAll<HTMLCanvasElement>('canvas.sg-point-light-root-overlay');
      expect(rootOverlays).toHaveLength(1);
      expect(rootOverlays[0].style.zIndex).toBe('-1');
      expect(['', 'normal']).toContain(rootOverlays[0].style.mixBlendMode);

      const draws = gfx.draws.filter((d) => d.canvas === rootOverlays[0]);
      // Expected exact sequence:
      // 0: lowerRoot  -> role 3, quadPad 6
      // 1: upperRoot  -> role 2 (SDF occlusion!), quadPad 0, blendFunc [ZERO, ONE_MINUS_SRC_ALPHA]
      // 2: upperRoot  -> role 3 (unified single-pass), quadPad 6, blendFunc [ONE, ONE_MINUS_SRC_ALPHA]
      // 3: disjointRoot -> role 3, quadPad 6 (does NOT overlap lowerRoot or upperRoot -> no role 2!)
      expect(draws).toHaveLength(4);
      expect(draws.map((d) => d.renderRole)).toEqual([3, 2, 3, 3]);
      expect(draws.some((d) => d.renderRole === 0 || d.renderRole === 1)).toBe(false);

      // Lower root draw
      expect(draws[0].quadRect).toEqual([0, 0, 640, 480]);
      expect(draws[0].quadPad).toBe(6);
      expect(draws[0].blendFunc).toEqual([1, 0x0303]);

      // Upper root occlusion pass (role 2, uQuadPad = 0, ZERO / ONE_MINUS_SRC_ALPHA)
      expect(draws[1].quadRect).toEqual([100, 80, 320, 220]);
      expect(draws[1].renderRole).toBe(2);
      expect(draws[1].quadPad).toBe(0);
      expect(draws[1].blendFunc).toEqual([0, 0x0303]);

      // Upper root unified role 3 pass (uQuadPad = 6, ONE / ONE_MINUS_SRC_ALPHA)
      expect(draws[2].quadRect).toEqual([100, 80, 320, 220]);
      expect(draws[2].renderRole).toBe(3);
      expect(draws[2].quadPad).toBe(6);
      expect(draws[2].blendFunc).toEqual([1, 0x0303]);
      expect(draws[2].volumetricDodge).toBeCloseTo(0.8, 5);

      // Disjoint third surface: no occlusion pass, direct role 3 with uQuadPad = 6
      expect(draws[3].quadRect).toEqual([720, 80, 220, 180]);
      expect(draws[3].renderRole).toBe(3);
      expect(draws[3].quadPad).toBe(6);

      expect(gfx.getImageDataCalls).toBe(0);
    } finally {
      pl.dispose();
    }
    expect(document.querySelectorAll('canvas')).toHaveLength(0);
  });

  it('legacy standalone pointLightLayer: "overlay" remains unaffected: supports dual-layer role 1 (color-dodge) + role 0 (normal) when volumetricDodge > 0.001, toggles cleanly on 0 <-> 0.8, and disposes cleanly when no "overlay" surface remains', () => {
    gfx = installUnderlayGraphicsMock({ allowWebGL2: true });

    const rootAnchor = document.createElement('div');
    rootAnchor.id = 'apogee-region-a-glass';
    mockRect(rootAnchor, { top: 0, left: 0, width: 1440, height: 900 });

    const legacyCard = document.createElement('div');
    mockRect(legacyCard, { top: 140, left: 160, width: 280, height: 140 });

    document.body.append(rootAnchor, legacyCard);

    // Part A: Start overlay with volumetricDodge = 0 -> lazily mounts ONLY .sg-point-light-overlay (role 0),
    // then updatePointLight({ volumetricDodge: 0.8 }) -> mounts .sg-point-light-dodge (role 1) + role 0!
    const svgEngine = new SvgGlassFilterEngine(document, {
      pointLight: {
        enabled: true,
        intensity: 1.15,
        volumetricDodge: 0,
      },
    });
    try {
      const rootHandle = svgEngine.attachSurface(rootAnchor, {
        shape: {
          kind: 'l-panel',
          orientation: 'top-left',
          armWidth: 260,
          armHeight: 46,
          innerCornerRadius: 12,
          openEdges: { top: true, right: true, bottom: true, left: true },
        },
        params: { cornerRadius: 0, squircleExponent: 2.0 },
        skipFilterSdfClip: true,
        viewportCulling: false,
        pointLightLayer: 'root-underlay',
      });

      const overlayHandle = svgEngine.attachSurface(legacyCard, {
        shape: { kind: 'rect' },
        params: { cornerRadius: 16, squircleExponent: 2.0 },
        viewportCulling: false,
        pointLightLayer: 'overlay',
      });

      // Step 1: volumetricDodge = 0 -> overlay has ONLY .sg-point-light-overlay (role 0), ZERO .sg-point-light-dodge
      gfx.draws.length = 0;
      svgEngine.setPointLightCursor(240, 180, true, true);
      expect(document.querySelectorAll('.sg-point-light-dodge')).toHaveLength(0);
      expect(document.querySelectorAll('.sg-point-light-root-dodge')).toHaveLength(0);
      const overlayCanvas = document.querySelector<HTMLCanvasElement>('.sg-point-light-overlay');
      const rootCanvas = document.querySelector<HTMLCanvasElement>('.sg-point-light-root-overlay');
      expect(overlayCanvas).not.toBeNull();
      expect(rootCanvas).not.toBeNull();
      expect(overlayCanvas!.style.zIndex).toBe(String(DEFAULT_POINT_LIGHT_OVERLAY_Z_INDEX));

      const step1OverlayDraws = gfx.draws.filter((d) => d.canvas === overlayCanvas);
      const step1RootDraws = gfx.draws.filter((d) => d.canvas === rootCanvas);
      expect(step1OverlayDraws).toHaveLength(1);
      expect(step1OverlayDraws[0].renderRole).toBe(0);
      expect(step1OverlayDraws[0].quadPad).toBe(6);
      expect(step1OverlayDraws[0].volumetricDodge).toBe(0);
      expect(step1RootDraws).toHaveLength(1);
      expect(step1RootDraws[0].renderRole).toBe(3);

      // Step 2: updatePointLight({ volumetricDodge: 0.8 }) -> overlay mounts dual-layer role 1 (dodge) + role 0 (rim),
      // while root-underlay STILL has zero .sg-point-light-root-dodge and stays single-pass role 3!
      svgEngine.updatePointLight({ volumetricDodge: 0.8 });
      gfx.draws.length = 0;
      svgEngine.setPointLightCursor(245, 182, true, true);

      const dodgeCanvas = document.querySelector<HTMLCanvasElement>('.sg-point-light-dodge');
      expect(dodgeCanvas).not.toBeNull();
      expect(dodgeCanvas!.style.mixBlendMode).toBe('color-dodge');
      expect(dodgeCanvas!.style.zIndex).toBe(String(DEFAULT_POINT_LIGHT_DODGE_Z_INDEX));
      expect(document.querySelectorAll('.sg-point-light-root-dodge')).toHaveLength(0);

      const step2DodgeDraws = gfx.draws.filter((d) => d.canvas === dodgeCanvas);
      const step2RimDraws = gfx.draws.filter((d) => d.canvas === overlayCanvas);
      const step2RootDraws = gfx.draws.filter((d) => d.canvas === rootCanvas);

      expect(step2DodgeDraws).toHaveLength(1);
      expect(step2DodgeDraws[0].renderRole).toBe(1);
      expect(step2DodgeDraws[0].quadPad).toBe(0);
      expect(step2DodgeDraws[0].volumetricDodge).toBeCloseTo(0.8, 5);

      expect(step2RimDraws).toHaveLength(1);
      expect(step2RimDraws[0].renderRole).toBe(0);
      expect(step2RimDraws[0].quadPad).toBe(6);
      expect(step2RimDraws[0].volumetricDodge).toBeCloseTo(0.8, 5);

      expect(step2RootDraws).toHaveLength(1);
      expect(step2RootDraws[0].renderRole).toBe(3);
      expect(step2RootDraws[0].quadPad).toBe(6);
      expect(step2RootDraws[0].volumetricDodge).toBeCloseTo(0.8, 5);

      // Step 3: Toggle back to volumetricDodge = 0 -> dodge canvas clears (0 role-1 draws), rim draws role 0
      gfx.clears.length = 0;
      gfx.draws.length = 0;
      svgEngine.updatePointLight({ volumetricDodge: 0 });
      expect(gfx.clears.some((c) => c.canvas === dodgeCanvas)).toBe(true);
      expect(gfx.draws.filter((d) => d.canvas === dodgeCanvas)).toHaveLength(0);
      expect(gfx.draws.filter((d) => d.canvas === overlayCanvas).every((d) => d.renderRole === 0)).toBe(true);

      // Step 4: Re-enable volumetricDodge = 0.8 and dispose the sole overlay surface ->
      // BOTH .sg-point-light-dodge & .sg-point-light-overlay dispose & unmount cleanly while root-underlay keeps running!
      svgEngine.updatePointLight({ volumetricDodge: 0.8 });
      const loseBefore = gfx.loseContextCalls;
      overlayHandle.dispose();

      expect(document.querySelectorAll('.sg-point-light-dodge, .sg-point-light-overlay')).toHaveLength(0);
      expect(gfx.loseContextCalls).toBeGreaterThanOrEqual(loseBefore + 2);
      expect(document.querySelectorAll('.sg-point-light-root-overlay')).toHaveLength(1);

      gfx.draws.length = 0;
      svgEngine.setPointLightCursor(240, 46, true, true);
      expect(gfx.draws).toHaveLength(1);
      expect(gfx.draws[0].canvas).toBe(rootCanvas);
      expect(gfx.draws[0].renderRole).toBe(3);

      rootHandle.dispose();
      expect(document.querySelectorAll('canvas')).toHaveLength(0);
      expect(gfx.getImageDataCalls).toBe(0);
    } finally {
      svgEngine.dispose();
    }
  });
});

interface ControlledMockAnimation {
  readonly element: HTMLElement;
  readonly keyframes: Keyframe[];
  readonly options: KeyframeAnimationOptions | number | undefined;
  readonly animation: Animation;
  cancelled: boolean;
  finished: boolean;
  triggerFinish(): void;
  triggerCancel(): void;
}

interface ControlledResizeObserverEntrySpec {
  el: Element;
  borderBoxWidth?: number;
  borderBoxHeight?: number;
  contentWidth?: number;
  contentHeight?: number;
  omitBorderBoxSize?: boolean;
}

interface ControlledResizeObserverHarness {
  readonly constructedCount: () => number;
  readonly disconnectCount: () => number;
  readonly activeInstances: () => number;
  readonly isObserved: (el: Element) => boolean;
  readonly observedCount: () => number;
  trigger(
    el: Element,
    dims?: {
      borderBoxWidth?: number;
      borderBoxHeight?: number;
      contentWidth?: number;
      contentHeight?: number;
      omitBorderBoxSize?: boolean;
    }
  ): void;
  triggerBatch(items: readonly ControlledResizeObserverEntrySpec[]): void;
  restore(): void;
}

function installControlledResizeObserver(): ControlledResizeObserverHarness {
  const origRO = globalThis.ResizeObserver;
  const origWinRO = window.ResizeObserver;
  let constructed = 0;
  let disconnects = 0;
  const instances = new Set<MockRO>();

  class MockRO implements ResizeObserver {
    readonly cb: ResizeObserverCallback;
    readonly observed = new Set<Element>();
    disconnected = false;

    constructor(cb: ResizeObserverCallback) {
      this.cb = cb;
      constructed += 1;
      instances.add(this);
    }

    observe(target: Element): void {
      this.observed.add(target);
    }

    unobserve(target: Element): void {
      this.observed.delete(target);
    }

    disconnect(): void {
      if (!this.disconnected) {
        this.disconnected = true;
        disconnects += 1;
      }
      this.observed.clear();
      instances.delete(this);
    }
  }

  globalThis.ResizeObserver = MockRO as unknown as typeof ResizeObserver;
  (window as unknown as Record<string, unknown>).ResizeObserver = MockRO;

  const buildEntry = (spec: ControlledResizeObserverEntrySpec): ResizeObserverEntry => {
    const rect = spec.el.getBoundingClientRect();
    const bw = spec.borderBoxWidth ?? rect.width;
    const bh = spec.borderBoxHeight ?? rect.height;
    const cw = spec.contentWidth ?? bw;
    const ch = spec.contentHeight ?? bh;
    return {
      target: spec.el,
      borderBoxSize: spec.omitBorderBoxSize
        ? undefined
        : [{ inlineSize: bw, blockSize: bh }],
      contentBoxSize: [{ inlineSize: cw, blockSize: ch }],
      contentRect: {
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        width: cw,
        height: ch,
        right: cw,
        bottom: ch,
        toJSON: () => ({}),
      },
    } as unknown as ResizeObserverEntry;
  };

  return {
    constructedCount: () => constructed,
    disconnectCount: () => disconnects,
    activeInstances: () => instances.size,
    isObserved: (el: Element) => {
      for (const inst of instances) {
        if (inst.observed.has(el)) return true;
      }
      return false;
    },
    observedCount: () => {
      let total = 0;
      for (const inst of instances) total += inst.observed.size;
      return total;
    },
    trigger(el, dims) {
      const entry = buildEntry({ el, ...dims });
      for (const inst of Array.from(instances)) {
        if (inst.observed.has(el)) {
          inst.cb([entry], inst as unknown as ResizeObserver);
        }
      }
    },
    triggerBatch(items) {
      const built = items.map((spec) => ({ el: spec.el, entry: buildEntry(spec) }));
      for (const inst of Array.from(instances)) {
        const matched: ResizeObserverEntry[] = [];
        for (const item of built) {
          if (inst.observed.has(item.el)) {
            matched.push(item.entry);
          }
        }
        if (matched.length > 0) {
          inst.cb(matched, inst as unknown as ResizeObserver);
        }
      }
    },
    restore() {
      instances.clear();
      globalThis.ResizeObserver = origRO;
      (window as unknown as Record<string, unknown>).ResizeObserver = origWinRO;
    },
  };
}

interface ControlledIntersectionObserverHarness {
  readonly constructedCount: () => number;
  readonly isObserved: (el: Element) => boolean;
  setIntersecting(el: Element, isIntersecting: boolean): void;
  restore(): void;
}

function installControlledIntersectionObserver(): ControlledIntersectionObserverHarness {
  const origIO = globalThis.IntersectionObserver;
  const origWinIO = window.IntersectionObserver;
  let constructed = 0;
  const instances = new Set<MockIO>();

  class MockIO implements IntersectionObserver {
    readonly root = null;
    readonly rootMargin = '';
    readonly thresholds = [0];
    readonly cb: IntersectionObserverCallback;
    readonly observed = new Set<Element>();

    constructor(cb: IntersectionObserverCallback) {
      this.cb = cb;
      constructed += 1;
      instances.add(this);
    }

    observe(target: Element): void {
      this.observed.add(target);
    }

    unobserve(target: Element): void {
      this.observed.delete(target);
    }

    disconnect(): void {
      this.observed.clear();
      instances.delete(this);
    }

    takeRecords(): IntersectionObserverEntry[] {
      return [];
    }
  }

  globalThis.IntersectionObserver = MockIO as unknown as typeof IntersectionObserver;
  (window as unknown as Record<string, unknown>).IntersectionObserver = MockIO;

  return {
    constructedCount: () => constructed,
    isObserved: (el: Element) => {
      for (const inst of instances) {
        if (inst.observed.has(el)) return true;
      }
      return false;
    },
    setIntersecting(el, isIntersecting) {
      const entry = {
        target: el,
        isIntersecting,
        intersectionRatio: isIntersecting ? 1 : 0,
        boundingClientRect: el.getBoundingClientRect(),
        intersectionRect: el.getBoundingClientRect(),
        rootBounds: null,
        time: performance.now(),
      } as unknown as IntersectionObserverEntry;
      for (const inst of Array.from(instances)) {
        if (inst.observed.has(el)) {
          inst.cb([entry], inst as unknown as IntersectionObserver);
        }
      }
    },
    restore() {
      instances.clear();
      globalThis.IntersectionObserver = origIO;
      (window as unknown as Record<string, unknown>).IntersectionObserver = origWinIO;
    },
  };
}

interface ManualRafHarness {
  readonly pendingCount: () => number;
  flushOne(nowMs?: number): number;
  flushAll(maxSteps?: number, stepMs?: number): number;
  restore(): void;
}

function installSoftGlassManualRaf(): ManualRafHarness {
  const origRaf = globalThis.requestAnimationFrame;
  const origCaf = globalThis.cancelAnimationFrame;
  const origWinRaf = window.requestAnimationFrame;
  const origWinCaf = window.cancelAnimationFrame;

  let nextId = 1;
  let now = 1000;
  const queue = new Map<number, FrameRequestCallback>();

  const rafImpl = ((cb: FrameRequestCallback) => {
    const id = nextId++;
    queue.set(id, cb);
    return id;
  }) as typeof requestAnimationFrame;

  const cafImpl = ((id: number) => {
    queue.delete(id);
  }) as typeof cancelAnimationFrame;

  globalThis.requestAnimationFrame = rafImpl;
  globalThis.cancelAnimationFrame = cafImpl;
  window.requestAnimationFrame = rafImpl;
  window.cancelAnimationFrame = cafImpl;

  const flushOne = (nowMs?: number): number => {
    if (queue.size === 0) return 0;
    now = nowMs ?? now + 16;
    const batch = Array.from(queue.entries());
    queue.clear();
    for (const [, cb] of batch) {
      cb(now);
    }
    return batch.length;
  };

  return {
    pendingCount: () => queue.size,
    flushOne,
    flushAll(maxSteps = 16, stepMs = 16) {
      let total = 0;
      for (let i = 0; i < maxSteps && queue.size > 0; i += 1) {
        total += flushOne(now + stepMs);
      }
      return total;
    },
    restore() {
      queue.clear();
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCaf;
      window.requestAnimationFrame = origWinRaf;
      window.cancelAnimationFrame = origWinCaf;
    },
  };
}

interface WaapiMockHarness {
  readonly calls: ControlledMockAnimation[];
  readonly attemptCount: () => number;
  mode: 'normal' | 'missing' | 'throws';
  throwOnAttemptIndex: number | null;
  onAnimate?: (
    el: HTMLElement,
    keyframes: Keyframe[],
    options?: number | KeyframeAnimationOptions
  ) => void;
  onCancel?: (rec: ControlledMockAnimation) => void;
  restore(): void;
}

function installWaapiMock(): WaapiMockHarness {
  const origDesc = Object.getOwnPropertyDescriptor(Element.prototype, 'animate');
  const calls: ControlledMockAnimation[] = [];
  let callCounter = 0;

  const harness: WaapiMockHarness = {
    calls,
    attemptCount: () => callCounter,
    mode: 'normal',
    throwOnAttemptIndex: null,
    restore() {
      if (origDesc) {
        Object.defineProperty(Element.prototype, 'animate', origDesc);
      } else {
        delete (Element.prototype as unknown as Record<string, unknown>).animate;
      }
    },
  };

  const animateImpl = function (
    this: HTMLElement,
    keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
    options?: number | KeyframeAnimationOptions
  ): Animation {
    const idx = callCounter++;
    if (harness.mode === 'throws' || harness.throwOnAttemptIndex === idx) {
      throw new Error('Mock WAAPI animate() failure');
    }
    const kfArray = Array.isArray(keyframes) ? keyframes : [];
    harness.onAnimate?.(this, kfArray, options);
    const animObj: {
      playState: string;
      onfinish: ((ev: AnimationPlaybackEvent) => void) | null;
      oncancel: ((ev: AnimationPlaybackEvent) => void) | null;
      cancel: () => void;
      finish: () => void;
    } = {
      playState: 'running',
      onfinish: null,
      oncancel: null,
      cancel() {
        if (rec.cancelled) return;
        rec.cancelled = true;
        animObj.playState = 'idle';
        harness.onCancel?.(rec);
        const cb = animObj.oncancel;
        if (typeof cb === 'function') {
          cb({} as AnimationPlaybackEvent);
        }
      },
      finish() {
        if (rec.finished || rec.cancelled) return;
        rec.finished = true;
        animObj.playState = 'finished';
        const cb = animObj.onfinish;
        if (typeof cb === 'function') {
          cb({} as AnimationPlaybackEvent);
        }
      },
    };

    const rec: ControlledMockAnimation = {
      element: this,
      keyframes: kfArray,
      options,
      animation: animObj as unknown as Animation,
      cancelled: false,
      finished: false,
      triggerFinish() {
        animObj.finish();
      },
      triggerCancel() {
        animObj.cancel();
      },
    };
    calls.push(rec);
    return rec.animation;
  };

  Object.defineProperty(Element.prototype, 'animate', {
    configurable: true,
    get() {
      return harness.mode === 'missing' ? undefined : animateImpl;
    },
  });

  return harness;
}

function mockLayoutBox(
  el: HTMLElement,
  dims: {
    width: number;
    height: number;
    rectWidth?: number;
    rectHeight?: number;
    top?: number;
    left?: number;
  }
): void {
  Object.defineProperty(el, 'offsetWidth', { configurable: true, get: () => dims.width });
  Object.defineProperty(el, 'offsetHeight', { configurable: true, get: () => dims.height });
  mockRect(el, {
    top: dims.top ?? 0,
    left: dims.left ?? 0,
    width: dims.rectWidth ?? dims.width,
    height: dims.rectHeight ?? dims.height,
  });
}

describe('Adversarial: SmoothHeightController / attachSmoothHeight Invariants', () => {
  let ro: ControlledResizeObserverHarness | null = null;
  let waapi: WaapiMockHarness | null = null;
  let raf: ManualRafHarness | null = null;
  let origMO: typeof MutationObserver | undefined;
  let moInstantiations = 0;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    setViewportSize(1440, 900);
    ro = installControlledResizeObserver();
    waapi = installWaapiMock();
    raf = installSoftGlassManualRaf();
    moInstantiations = 0;
    origMO = globalThis.MutationObserver;
    const RealMO = origMO;
    globalThis.MutationObserver = class GuardedMutationObserver {
      constructor(cb: MutationCallback) {
        moInstantiations += 1;
        return new RealMO(cb) as unknown as GuardedMutationObserver;
      }
    } as unknown as typeof MutationObserver;
  });

  afterEach(() => {
    vi.useRealTimers();
    if (origMO) {
      globalThis.MutationObserver = origMO;
    }
    raf?.restore();
    raf = null;
    waapi?.restore();
    waapi = null;
    ro?.restore();
    ro = null;
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('uses zero MutationObserver, shares a single per-Document ResizeObserver across attached elements, and disconnects it cleanly on last dispose', () => {
    const els = Array.from({ length: 4 }, () => {
      const el = document.createElement('div');
      mockLayoutBox(el, { width: 420, height: 80 });
      document.body.appendChild(el);
      return el;
    });

    const handles: SmoothHeightHandle[] = [
      attachSmoothHeight(els[0]),
      new SmoothHeightController(els[1]),
      attachSmoothHeight(els[2], { clipMode: 'composer-flex' }),
      attachSmoothHeight(els[3], { clipMode: 'none' }),
    ];

    expect(moInstantiations).toBe(0);
    expect(ro!.constructedCount()).toBe(1);
    expect(ro!.activeInstances()).toBe(1);
    for (const el of els) {
      expect(ro!.isObserved(el)).toBe(true);
    }

    // Disposing first 3 handles keeps shared observer alive for els[3]
    handles[0].dispose();
    handles[1].dispose();
    handles[2].dispose();
    expect(ro!.disconnectCount()).toBe(0);
    expect(ro!.activeInstances()).toBe(1);
    expect(ro!.isObserved(els[3])).toBe(true);

    // Remaining element still animates on height change
    mockLayoutBox(els[3], { width: 420, height: 140 });
    ro!.trigger(els[3], { borderBoxWidth: 420, borderBoxHeight: 140 });
    expect(handles[3].isAnimating()).toBe(true);
    expect(waapi!.calls).toHaveLength(1);

    // Disposing the last handle disconnects the shared per-Document ResizeObserver
    handles[3].dispose();
    expect(ro!.disconnectCount()).toBe(1);
    expect(ro!.activeInstances()).toBe(0);
    expect(ro!.observedCount()).toBe(0);
    expect(moInstantiations).toBe(0);

    // Re-attaching in the same document creates a fresh shared observer and disposes cleanly
    const freshEl = document.createElement('div');
    mockLayoutBox(freshEl, { width: 300, height: 100 });
    document.body.appendChild(freshEl);
    const freshHandle = attachSmoothHeight(freshEl);
    expect(ro!.constructedCount()).toBe(2);
    expect(ro!.activeInstances()).toBe(1);
    freshHandle.dispose();
    expect(ro!.disconnectCount()).toBe(2);
    expect(ro!.activeInstances()).toBe(0);
    expect(moInstantiations).toBe(0);
  });

  it('never animates on initial mount or first valid seed, animates width-invariant >=4px height changes with default 190ms expo-out, restores inline overflow/priority verbatim, and leaves zero height residue', () => {
    const stateEvents: boolean[] = [];

    // Element 1: prior inline overflow 'auto' (normal priority), default clipMode ('overflow-clip')
    const elAuto = document.createElement('div');
    elAuto.style.overflow = 'auto';
    mockLayoutBox(elAuto, { width: 480, height: 80 });
    document.body.appendChild(elAuto);

    // Element 2: prior inline overflow 'scroll !important'
    const elImportant = document.createElement('div');
    elImportant.style.setProperty('overflow', 'scroll', 'important');
    mockLayoutBox(elImportant, { width: 320, height: 120 });
    document.body.appendChild(elImportant);

    // Element 3: empty inline overflow, unseeded at mount (0x0)
    const elDelayedSeed = document.createElement('div');
    mockLayoutBox(elDelayedSeed, { width: 0, height: 0 });
    document.body.appendChild(elDelayedSeed);

    // Element 4 & 5: 'composer-flex' and 'none' modes must NOT clobber inline overflow
    const elComposer = document.createElement('div');
    elComposer.style.overflow = 'visible';
    mockLayoutBox(elComposer, { width: 640, height: 84 });
    document.body.appendChild(elComposer);

    const elNone = document.createElement('div');
    elNone.style.overflow = 'visible';
    mockLayoutBox(elNone, { width: 300, height: 200 });
    document.body.appendChild(elNone);

    const composerMode: SmoothHeightClipMode = 'composer-flex';
    const noneMode: SmoothHeightClipMode = 'none';
    const autoOpts: SmoothHeightOptions = {
      onAnimationStateChange: (a) => stateEvents.push(a),
    };
    const hAuto = attachSmoothHeight(elAuto, autoOpts);
    const hImp = attachSmoothHeight(elImportant);
    const hDelayed = attachSmoothHeight(elDelayedSeed);
    const hComp = attachSmoothHeight(elComposer, { clipMode: composerMode });
    const hNone = attachSmoothHeight(elNone, { clipMode: noneMode });

    try {
      // Initial mount MUST NEVER animate
      expect(waapi!.calls).toHaveLength(0);
      expect(stateEvents).toEqual([]);
      for (const h of [hAuto, hImp, hDelayed, hComp, hNone]) {
        expect(h.isAnimating()).toBe(false);
        expect(h.element.getAttribute('data-apogee-smooth-height')).toBeNull();
        expect(h.element.style.height).toBe('');
      }

      // First RO matching initial seed or seeding a previously 0x0 element MUST NOT animate
      ro!.trigger(elAuto, { borderBoxWidth: 480, borderBoxHeight: 80 });
      mockLayoutBox(elDelayedSeed, { width: 300, height: 90 });
      ro!.trigger(elDelayedSeed, { borderBoxWidth: 300, borderBoxHeight: 90 });
      expect(waapi!.calls).toHaveLength(0);
      expect(hDelayed.isAnimating()).toBe(false);

      // Discrete height growth on elAuto: 80 -> 148 (+68px)
      mockLayoutBox(elAuto, { width: 480, height: 148 });
      ro!.trigger(elAuto, { borderBoxWidth: 480, borderBoxHeight: 148 });

      expect(hAuto.isAnimating()).toBe(true);
      expect(stateEvents).toEqual([true]);
      expect(waapi!.calls).toHaveLength(1);
      expect(waapi!.calls[0].keyframes).toEqual([{ height: '80px' }, { height: '148px' }]);
      const animOpts = waapi!.calls[0].options as KeyframeAnimationOptions;
      expect(animOpts).toMatchObject({
        duration: 280,
      });
      expect(String(animOpts.easing)).toMatch(/^linear\(0,.*, 1\)$/);
      expect(elAuto.getAttribute('data-apogee-smooth-height')).toBe('1');
      expect(elAuto.getAttribute('data-apogee-smooth-height-mode')).toBe('overflow-clip');
      expect(elAuto.style.getPropertyValue('overflow')).toBe('clip');
      expect(elAuto.style.getPropertyPriority('overflow')).toBe('important');
      expect(elAuto.style.height).toBe('');

      // Finish elAuto animation -> restores prior overflow verbatim, zero height residue
      waapi!.calls[0].triggerFinish();
      expect(hAuto.isAnimating()).toBe(false);
      expect(stateEvents).toEqual([true, false]);
      expect(elAuto.getAttribute('data-apogee-smooth-height')).toBeNull();
      expect(elAuto.getAttribute('data-apogee-smooth-height-mode')).toBeNull();
      expect(elAuto.style.getPropertyValue('overflow')).toBe('auto');
      expect(elAuto.style.getPropertyPriority('overflow')).toBe('');
      expect(elAuto.style.height).toBe('');

      // Discrete height shrink on elImportant: 120 -> 72 (-48px)
      mockLayoutBox(elImportant, { width: 320, height: 72 });
      ro!.trigger(elImportant, { borderBoxWidth: 320, borderBoxHeight: 72 });
      expect(hImp.isAnimating()).toBe(true);
      expect(elImportant.style.getPropertyValue('overflow')).toBe('clip');
      waapi!.calls[1].triggerFinish();
      expect(elImportant.style.getPropertyValue('overflow')).toBe('scroll');
      expect(elImportant.style.getPropertyPriority('overflow')).toBe('important');
      expect(elImportant.style.height).toBe('');

      // Delayed-seed element now animates on second RO (90 -> 130), and restores empty overflow
      mockLayoutBox(elDelayedSeed, { width: 300, height: 130 });
      ro!.trigger(elDelayedSeed, { borderBoxWidth: 300, borderBoxHeight: 130 });
      expect(hDelayed.isAnimating()).toBe(true);
      expect(elDelayedSeed.style.getPropertyValue('overflow')).toBe('clip');
      waapi!.calls[2].triggerFinish();
      expect(elDelayedSeed.style.getPropertyValue('overflow')).toBe('');
      expect(elDelayedSeed.style.height).toBe('');

      // 'composer-flex' and 'none' set mode attribute without touching inline overflow
      mockLayoutBox(elComposer, { width: 640, height: 124 });
      ro!.trigger(elComposer, { borderBoxWidth: 640, borderBoxHeight: 124 });
      expect(elComposer.getAttribute('data-apogee-smooth-height')).toBe('1');
      expect(elComposer.getAttribute('data-apogee-smooth-height-mode')).toBe('composer-flex');
      expect(elComposer.style.overflow).toBe('visible');
      waapi!.calls[3].triggerFinish();
      expect(elComposer.getAttribute('data-apogee-smooth-height')).toBeNull();
      expect(elComposer.style.height).toBe('');

      mockLayoutBox(elNone, { width: 300, height: 260 });
      ro!.trigger(elNone, { borderBoxWidth: 300, borderBoxHeight: 260 });
      expect(elNone.getAttribute('data-apogee-smooth-height')).toBe('1');
      expect(elNone.getAttribute('data-apogee-smooth-height-mode')).toBe('none');
      expect(elNone.style.overflow).toBe('visible');
      waapi!.calls[4].triggerFinish();
      expect(elNone.getAttribute('data-apogee-smooth-height')).toBeNull();
      expect(elNone.style.height).toBe('');
    } finally {
      hAuto.dispose();
      hImp.dispose();
      hDelayed.dispose();
      hComp.dispose();
      hNone.dispose();
    }
  });

  it('ignores sub-threshold deltas (< minDeltaPx), 0px collapse, and NaN/non-positive dimensions, and cancels cleanly on mid-flight 0px collapse', () => {
    const stateEvents: boolean[] = [];
    const el = document.createElement('div');
    el.style.overflow = 'auto';
    mockLayoutBox(el, { width: 400, height: 100 });
    document.body.appendChild(el);

    const handle = attachSmoothHeight(el, {
      onAnimationStateChange: (a) => stateEvents.push(a),
    });

    try {
      // Sub-threshold deltas (< 4px): +1px, +3.5px, -2px -> zero animations
      mockLayoutBox(el, { width: 400, height: 101 });
      ro!.trigger(el, { borderBoxWidth: 400, borderBoxHeight: 101 });
      mockLayoutBox(el, { width: 400, height: 104.5 });
      ro!.trigger(el, { borderBoxWidth: 400, borderBoxHeight: 104.5 });
      mockLayoutBox(el, { width: 400, height: 102.5 });
      ro!.trigger(el, { borderBoxWidth: 400, borderBoxHeight: 102.5 });
      expect(waapi!.calls).toHaveLength(0);
      expect(handle.isAnimating()).toBe(false);

      // NaN / Infinity / negative / 0px dimensions -> zero animations
      for (const bad of [
        { w: 400, h: Number.NaN },
        { w: Number.NaN, h: 180 },
        { w: 400, h: Number.POSITIVE_INFINITY },
        { w: 400, h: -20 },
        { w: 400, h: 0 },
        { w: 0, h: 0 },
      ]) {
        mockLayoutBox(el, { width: Number.isFinite(bad.w) ? bad.w : 0, height: Number.isFinite(bad.h) ? bad.h : 0 });
        ro!.trigger(el, { borderBoxWidth: bad.w, borderBoxHeight: bad.h });
      }
      expect(waapi!.calls).toHaveLength(0);
      expect(handle.isAnimating()).toBe(false);

      // Re-seed after 0px collapse -> first valid size seeds without animating, second animates
      mockLayoutBox(el, { width: 400, height: 100 });
      ro!.trigger(el, { borderBoxWidth: 400, borderBoxHeight: 100 });
      expect(waapi!.calls).toHaveLength(0);

      mockLayoutBox(el, { width: 400, height: 160 });
      ro!.trigger(el, { borderBoxWidth: 400, borderBoxHeight: 160 });
      expect(waapi!.calls).toHaveLength(1);
      expect(handle.isAnimating()).toBe(true);
      expect(stateEvents).toEqual([true]);

      // Mid-flight collapse to 0px cancels active animation and restores overflow/attributes cleanly
      mockLayoutBox(el, { width: 0, height: 0 });
      ro!.trigger(el, { borderBoxWidth: 0, borderBoxHeight: 0 });
      expect(handle.isAnimating()).toBe(false);
      expect(waapi!.calls[0].cancelled).toBe(true);
      expect(el.getAttribute('data-apogee-smooth-height')).toBeNull();
      expect(el.style.overflow).toBe('auto');
      expect(stateEvents).toEqual([true, false]);
    } finally {
      handle.dispose();
    }

    // Custom minDeltaPx (12px): 11px ignored, 12px animates
    const elCustom = document.createElement('div');
    mockLayoutBox(elCustom, { width: 300, height: 100 });
    document.body.appendChild(elCustom);
    const hCustom = attachSmoothHeight(elCustom, { minDeltaPx: 12 });
    try {
      mockLayoutBox(elCustom, { width: 300, height: 111 });
      ro!.trigger(elCustom, { borderBoxWidth: 300, borderBoxHeight: 111 });
      expect(waapi!.calls).toHaveLength(1);

      mockLayoutBox(elCustom, { width: 300, height: 123 });
      ro!.trigger(elCustom, { borderBoxWidth: 300, borderBoxHeight: 123 });
      expect(waapi!.calls).toHaveLength(2);
      expect(hCustom.isAnimating()).toBe(true);
    } finally {
      hCustom.dispose();
    }
  });

  it('bypasses height animation on simultaneous width change (> maxWidthDeltaPx) and immediately cancels any running animation on mid-flight sash drag', () => {
    const stateEvents: boolean[] = [];
    const el = document.createElement('div');
    el.style.overflow = 'auto';
    mockLayoutBox(el, { width: 500, height: 100 });
    document.body.appendChild(el);

    const handle = attachSmoothHeight(el, {
      onAnimationStateChange: (a) => stateEvents.push(a),
    });

    try {
      // Simultaneous width change (500 -> 502, |deltaW| = 2 > 1.5) + height reflow (100 -> 180) -> MUST bypass
      mockLayoutBox(el, { width: 502, height: 180 });
      ro!.trigger(el, { borderBoxWidth: 502, borderBoxHeight: 180 });
      expect(waapi!.calls).toHaveLength(0);
      expect(handle.isAnimating()).toBe(false);
      expect(stateEvents).toEqual([]);

      // Sub-threshold width jitter (502 -> 503, |deltaW| = 1 <= 1.5) + height growth (180 -> 240) -> animates from UPDATED baseline 180px!
      mockLayoutBox(el, { width: 503, height: 240 });
      ro!.trigger(el, { borderBoxWidth: 503, borderBoxHeight: 240 });
      expect(waapi!.calls).toHaveLength(1);
      expect(waapi!.calls[0].keyframes).toEqual([{ height: '180px' }, { height: '240px' }]);
      expect(handle.isAnimating()).toBe(true);
      expect(stateEvents).toEqual([true]);
      expect(el.getAttribute('data-apogee-smooth-height')).toBe('1');
      expect(el.style.getPropertyValue('overflow')).toBe('clip');

      // Mid-flight sidebar sash drag changes width (503 -> 440) -> MUST immediately cancel, restore overflow/attrs, fire false
      mockLayoutBox(el, { width: 440, height: 280 });
      ro!.trigger(el, { borderBoxWidth: 440, borderBoxHeight: 280 });
      expect(waapi!.calls[0].cancelled).toBe(true);
      expect(handle.isAnimating()).toBe(false);
      expect(stateEvents).toEqual([true, false]);
      expect(el.getAttribute('data-apogee-smooth-height')).toBeNull();
      expect(el.getAttribute('data-apogee-smooth-height-mode')).toBeNull();
      expect(el.style.getPropertyValue('overflow')).toBe('auto');

      // Continued sash drag frames track 1:1 with zero animations
      mockLayoutBox(el, { width: 410, height: 310 });
      ro!.trigger(el, { borderBoxWidth: 410, borderBoxHeight: 310 });
      mockLayoutBox(el, { width: 380, height: 340 });
      ro!.trigger(el, { borderBoxWidth: 380, borderBoxHeight: 340 });
      expect(waapi!.calls).toHaveLength(1);
      expect(handle.isAnimating()).toBe(false);

      // Once sash stops at 380, next discrete height change animates cleanly from 340px -> 390px
      mockLayoutBox(el, { width: 380, height: 390 });
      ro!.trigger(el, { borderBoxWidth: 380, borderBoxHeight: 390 });
      expect(waapi!.calls).toHaveLength(2);
      expect(waapi!.calls[1].keyframes).toEqual([{ height: '340px' }, { height: '390px' }]);
    } finally {
      handle.dispose();
    }
  });

  it('suppresses animation while element or any ancestor carries data-starting-style, data-ending-style, or data-apogee-popup-phase="starting"|"ending"', () => {
    const outerWrapper = document.createElement('div');
    const midPanel = document.createElement('div');
    const cardList = document.createElement('div');
    const target = document.createElement('div');
    mockLayoutBox(target, { width: 320, height: 140 });
    cardList.appendChild(target);
    midPanel.appendChild(cardList);
    outerWrapper.appendChild(midPanel);
    document.body.appendChild(outerWrapper);

    const handle = attachSmoothHeight(target);
    try {
      let curH = 140;
      const triggerGrowth = () => {
        curH += 40;
        mockLayoutBox(target, { width: 320, height: curH });
        ro!.trigger(target, { borderBoxWidth: 320, borderBoxHeight: curH });
      };

      const suppressionCases: Array<{ host: HTMLElement; attr: string; value: string; label: string }> = [
        { host: target, attr: 'data-starting-style', value: '', label: 'self data-starting-style' },
        { host: target, attr: 'data-ending-style', value: '', label: 'self data-ending-style' },
        { host: target, attr: 'data-apogee-popup-phase', value: 'starting', label: 'self phase=starting' },
        { host: target, attr: 'data-apogee-popup-phase', value: 'ending', label: 'self phase=ending' },
        { host: cardList, attr: 'data-starting-style', value: '', label: 'parent data-starting-style' },
        { host: cardList, attr: 'data-apogee-popup-phase', value: 'ending', label: 'parent phase=ending' },
        { host: midPanel, attr: 'data-ending-style', value: '', label: 'grandparent data-ending-style' },
        { host: midPanel, attr: 'data-apogee-popup-phase', value: 'starting', label: 'grandparent phase=starting' },
        { host: outerWrapper, attr: 'data-starting-style', value: '', label: 'depth-3 ancestor data-starting-style' },
        { host: outerWrapper, attr: 'data-apogee-popup-phase', value: 'ending', label: 'depth-3 ancestor phase=ending' },
      ];

      for (const c of suppressionCases) {
        c.host.setAttribute(c.attr, c.value);
        triggerGrowth();
        expect(waapi!.calls.length, `must suppress on ${c.label}`).toBe(0);
        expect(handle.isAnimating(), `must not animate on ${c.label}`).toBe(false);
        c.host.removeAttribute(c.attr);
      }

      // Non-suppressing phase ('entering') or absent attributes -> resumes normal animation
      midPanel.setAttribute('data-apogee-popup-phase', 'entering');
      const prevH = curH;
      triggerGrowth();
      expect(waapi!.calls).toHaveLength(1);
      expect(waapi!.calls[0].keyframes).toEqual([{ height: `${prevH}px` }, { height: `${curH}px` }]);
    } finally {
      handle.dispose();
    }
  });

  it('measures layout box size (never transformed getBoundingClientRect) and subtracts vertical padding+border for box-sizing: content-box', () => {
    // 1. Transform scale(0.95) -> scale(1.0) changes gBCR while layout box stays constant -> ZERO animations
    const scaledPopup = document.createElement('div');
    mockLayoutBox(scaledPopup, { width: 320, height: 200, rectWidth: 304, rectHeight: 190 });
    document.body.appendChild(scaledPopup);

    const hScaled = attachSmoothHeight(scaledPopup);
    try {
      // Simulate CSS scale transition settling from 0.95 -> 1.0 in gBCR while borderBoxSize / offsetHeight stay 320x200
      mockLayoutBox(scaledPopup, { width: 320, height: 200, rectWidth: 320, rectHeight: 200 });
      ro!.trigger(scaledPopup, { borderBoxWidth: 320, borderBoxHeight: 200 });
      expect(waapi!.calls).toHaveLength(0);
      expect(hScaled.isAnimating()).toBe(false);

      // Even if RO omits borderBoxSize, fallback uses offsetWidth/offsetHeight (NOT gBCR)
      mockLayoutBox(scaledPopup, { width: 320, height: 200, rectWidth: 288, rectHeight: 180 });
      ro!.trigger(scaledPopup, { omitBorderBoxSize: true, contentWidth: 320, contentHeight: 200 });
      expect(waapi!.calls).toHaveLength(0);
      expect(hScaled.isAnimating()).toBe(false);
    } finally {
      hScaled.dispose();
    }

    // 2. box-sizing: content-box must subtract paddingTop + paddingBottom + borderTopWidth + borderBottomWidth
    const contentBoxEl = document.createElement('div');
    contentBoxEl.style.boxSizing = 'content-box';
    contentBoxEl.style.paddingTop = '10px';
    contentBoxEl.style.paddingBottom = '14px';
    contentBoxEl.style.borderTop = '2px solid transparent';
    contentBoxEl.style.borderBottom = '4px solid transparent';
    mockLayoutBox(contentBoxEl, { width: 400, height: 130 });
    document.body.appendChild(contentBoxEl);

    const borderBoxEl = document.createElement('div');
    borderBoxEl.style.boxSizing = 'border-box';
    borderBoxEl.style.paddingTop = '10px';
    borderBoxEl.style.paddingBottom = '14px';
    borderBoxEl.style.borderTop = '2px solid transparent';
    borderBoxEl.style.borderBottom = '4px solid transparent';
    mockLayoutBox(borderBoxEl, { width: 400, height: 130 });
    document.body.appendChild(borderBoxEl);

    const hContent = attachSmoothHeight(contentBoxEl);
    const hBorder = attachSmoothHeight(borderBoxEl);
    try {
      // Both grow from border-box 130 -> 210; extraY = 10 + 14 + 2 + 4 = 30px
      mockLayoutBox(contentBoxEl, { width: 400, height: 210 });
      ro!.trigger(contentBoxEl, { borderBoxWidth: 400, borderBoxHeight: 210 });
      expect(waapi!.calls).toHaveLength(1);
      expect(waapi!.calls[0].keyframes).toEqual([{ height: '100px' }, { height: '180px' }]);

      mockLayoutBox(borderBoxEl, { width: 400, height: 210 });
      ro!.trigger(borderBoxEl, { borderBoxWidth: 400, borderBoxHeight: 210 });
      expect(waapi!.calls).toHaveLength(2);
      expect(waapi!.calls[1].keyframes).toEqual([{ height: '130px' }, { height: '210px' }]);
    } finally {
      hContent.dispose();
      hBorder.dispose();
    }
  });

  it('retargets cleanly mid-flight on rapid input/click/chained RO updates, bounds chain depth, and settles via fallback timer if WAAPI onfinish never fires', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const stateEvents: boolean[] = [];

    const el = document.createElement('div');
    el.style.overflow = 'auto';
    let visualH = 80;
    let naturalH = 80;
    let animRunning = false;

    Object.defineProperty(el, 'offsetWidth', { configurable: true, get: () => 520 });
    Object.defineProperty(el, 'offsetHeight', {
      configurable: true,
      get: () => (animRunning ? visualH : naturalH),
    });
    mockRect(el, { top: 0, left: 0, width: 520, height: 80 });
    document.body.appendChild(el);

    waapi!.onCancel = () => {
      animRunning = false;
    };

    const handle = attachSmoothHeight(el, {
      durationMs: 180,
      onAnimationStateChange: (a) => stateEvents.push(a),
    });

    try {
      // 1. Initial growth 80 -> 120
      naturalH = 120;
      visualH = 120;
      ro!.trigger(el, { borderBoxWidth: 520, borderBoxHeight: 120 });
      animRunning = true;
      expect(waapi!.calls).toHaveLength(1);
      expect(stateEvents).toEqual([true]);

      // Mid-flight: animated visual height is at 104, user types rapid lines pushing natural height to 176
      visualH = 104;
      ro!.trigger(el, { borderBoxWidth: 520, borderBoxHeight: 104 });
      naturalH = 176;
      for (let i = 0; i < 5; i += 1) {
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('click', { bubbles: true }));
      }
      // Coalesced to 1 retarget rAF
      expect(raf!.pendingCount()).toBe(1);
      raf!.flushOne();
      animRunning = true;

      expect(waapi!.calls[0].cancelled).toBe(true);
      expect(waapi!.calls).toHaveLength(2);
      expect(waapi!.calls[1].keyframes).toEqual([{ height: '104px' }, { height: '176px' }]);
      // Must NOT emit a false -> true flicker during mid-flight retarget!
      expect(stateEvents).toEqual([true]);

      // 2. Chained settle retargeting: content grows again to 220 right as anim #2 finishes
      naturalH = 220;
      waapi!.calls[1].triggerFinish();
      expect(waapi!.calls).toHaveLength(3);
      expect(waapi!.calls[2].keyframes).toEqual([{ height: '176px' }, { height: '220px' }]);
      expect(handle.isAnimating()).toBe(true);
      expect(stateEvents).toEqual([true]);

      // 3. Adversarial unbounded growth on every finish MUST be bounded (no infinite deadlock)
      for (let i = 0; i < 6; i += 1) {
        if (!handle.isAnimating()) break;
        naturalH += 30;
        const latest = waapi!.calls[waapi!.calls.length - 1];
        latest.triggerFinish();
      }
      expect(handle.isAnimating()).toBe(false);
      expect(waapi!.calls.length).toBeLessThanOrEqual(5);
      expect(stateEvents).toEqual([true, false]);
      expect(el.getAttribute('data-apogee-smooth-height')).toBeNull();
      expect(el.style.overflow).toBe('auto');
      expect(el.style.height).toBe('');

      // 4. Fallback timeout settles cleanly if WAAPI onfinish never fires
      stateEvents.length = 0;
      const beforeFallback = waapi!.calls.length;
      naturalH += 50;
      visualH = naturalH;
      ro!.trigger(el, { borderBoxWidth: 520, borderBoxHeight: naturalH });
      expect(waapi!.calls).toHaveLength(beforeFallback + 1);
      expect(handle.isAnimating()).toBe(true);
      expect(stateEvents).toEqual([true]);

      vi.advanceTimersByTime(300);
      expect(handle.isAnimating()).toBe(false);
      expect(stateEvents).toEqual([true, false]);
      expect(el.getAttribute('data-apogee-smooth-height')).toBeNull();
      expect(el.style.overflow).toBe('auto');
    } finally {
      handle.dispose();
    }
  });

  it('honors setDisabled(), reset(), idempotent dispose(), and degrades gracefully when WAAPI animate() is missing or throws (both initial and mid-flight)', () => {
    const stateEvents: boolean[] = [];
    const el = document.createElement('div');
    el.style.setProperty('overflow', 'scroll', 'important');
    mockLayoutBox(el, { width: 400, height: 100 });
    document.body.appendChild(el);

    const handle = attachSmoothHeight(el, {
      onAnimationStateChange: (a) => stateEvents.push(a),
    });

    // 1. setDisabled(true) mid-animation cancels immediately & blocks subsequent animations until re-enabled
    mockLayoutBox(el, { width: 400, height: 160 });
    ro!.trigger(el, { borderBoxWidth: 400, borderBoxHeight: 160 });
    expect(handle.isAnimating()).toBe(true);
    expect(stateEvents).toEqual([true]);

    handle.setDisabled(true);
    expect(handle.isAnimating()).toBe(false);
    expect(waapi!.calls[0].cancelled).toBe(true);
    expect(stateEvents).toEqual([true, false]);
    expect(el.getAttribute('data-apogee-smooth-height')).toBeNull();
    expect(el.style.getPropertyValue('overflow')).toBe('scroll');
    expect(el.style.getPropertyPriority('overflow')).toBe('important');

    mockLayoutBox(el, { width: 400, height: 220 });
    ro!.trigger(el, { borderBoxWidth: 400, borderBoxHeight: 220 });
    expect(waapi!.calls).toHaveLength(1);
    expect(handle.isAnimating()).toBe(false);

    // Re-enable -> animates from latest 220px (not stale 160px)
    handle.setDisabled(false);
    mockLayoutBox(el, { width: 400, height: 270 });
    ro!.trigger(el, { borderBoxWidth: 400, borderBoxHeight: 270 });
    expect(waapi!.calls).toHaveLength(2);
    expect(waapi!.calls[1].keyframes).toEqual([{ height: '220px' }, { height: '270px' }]);

    // 2. reset() cancels active animation and re-seeds without animating
    mockLayoutBox(el, { width: 400, height: 310 });
    handle.reset();
    expect(handle.isAnimating()).toBe(false);
    expect(waapi!.calls[1].cancelled).toBe(true);
    expect(el.getAttribute('data-apogee-smooth-height')).toBeNull();
    ro!.trigger(el, { borderBoxWidth: 400, borderBoxHeight: 310 });
    expect(waapi!.calls).toHaveLength(2);

    // 2b. External browser WAAPI cancellation (anim.oncancel) cleans up attributes/overflow & notifies false
    mockLayoutBox(el, { width: 400, height: 340 });
    ro!.trigger(el, { borderBoxWidth: 400, borderBoxHeight: 340 });
    expect(waapi!.calls).toHaveLength(3);
    expect(handle.isAnimating()).toBe(true);
    const stateLenBeforeCancel = stateEvents.length;
    waapi!.calls[2].triggerCancel();
    expect(handle.isAnimating()).toBe(false);
    expect(stateEvents.length).toBe(stateLenBeforeCancel + 1);
    expect(stateEvents[stateEvents.length - 1]).toBe(false);
    expect(el.getAttribute('data-apogee-smooth-height')).toBeNull();
    expect(el.style.getPropertyValue('overflow')).toBe('scroll');
    expect(el.style.getPropertyPriority('overflow')).toBe('important');

    // 3. Idempotent dispose() stops reacting to future resize/input/click events
    mockLayoutBox(el, { width: 400, height: 360 });
    ro!.trigger(el, { borderBoxWidth: 400, borderBoxHeight: 360 });
    expect(handle.isAnimating()).toBe(true);
    const stateLenBeforeDispose = stateEvents.length;

    handle.dispose();
    handle.dispose(); // second call must be idempotent
    expect(handle.isAnimating()).toBe(false);
    expect(stateEvents.length).toBe(stateLenBeforeDispose + 1);
    expect(stateEvents[stateEvents.length - 1]).toBe(false);
    expect(el.getAttribute('data-apogee-smooth-height')).toBeNull();
    expect(el.style.getPropertyValue('overflow')).toBe('scroll');
    expect(el.style.getPropertyPriority('overflow')).toBe('important');
    expect(ro!.isObserved(el)).toBe(false);

    const callsBeforePostDispose = waapi!.calls.length;
    handle.setDisabled(false);
    handle.reset();
    mockLayoutBox(el, { width: 400, height: 420 });
    ro!.trigger(el, { borderBoxWidth: 400, borderBoxHeight: 420 });
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('click', { bubbles: true }));
    raf!.flushAll();
    expect(waapi!.calls).toHaveLength(callsBeforePostDispose);

    // 4. Missing WAAPI (el.animate === undefined) degrades cleanly with zero throw & zero stuck attributes
    const elNoWaapi = document.createElement('div');
    elNoWaapi.style.overflow = 'auto';
    mockLayoutBox(elNoWaapi, { width: 320, height: 100 });
    document.body.appendChild(elNoWaapi);
    waapi!.mode = 'missing';
    const hNoWaapi = attachSmoothHeight(elNoWaapi);
    try {
      mockLayoutBox(elNoWaapi, { width: 320, height: 180 });
      expect(() => ro!.trigger(elNoWaapi, { borderBoxWidth: 320, borderBoxHeight: 180 })).not.toThrow();
      expect(hNoWaapi.isAnimating()).toBe(false);
      expect(elNoWaapi.getAttribute('data-apogee-smooth-height')).toBeNull();
      expect(elNoWaapi.style.overflow).toBe('auto');
    } finally {
      hNoWaapi.dispose();
    }

    // 5. Throwing WAAPI on fresh start degrades cleanly without leaving data-apogee-smooth-height="1" stuck
    const elThrowInit = document.createElement('div');
    elThrowInit.style.overflow = 'auto';
    mockLayoutBox(elThrowInit, { width: 320, height: 100 });
    document.body.appendChild(elThrowInit);
    const throwInitStates: boolean[] = [];
    waapi!.mode = 'throws';
    const hThrowInit = attachSmoothHeight(elThrowInit, {
      onAnimationStateChange: (a) => throwInitStates.push(a),
    });
    try {
      mockLayoutBox(elThrowInit, { width: 320, height: 180 });
      expect(() => ro!.trigger(elThrowInit, { borderBoxWidth: 320, borderBoxHeight: 180 })).not.toThrow();
      expect(hThrowInit.isAnimating()).toBe(false);
      expect(elThrowInit.getAttribute('data-apogee-smooth-height')).toBeNull();
      expect(elThrowInit.style.overflow).toBe('auto');
      expect(throwInitStates[throwInitStates.length - 1]).toBe(false);
    } finally {
      hThrowInit.dispose();
    }

    // 6. Throwing WAAPI during mid-flight retarget MUST still emit onAnimationStateChange(false) so callers never stick in animating state
    const elThrowRetarget = document.createElement('div');
    elThrowRetarget.style.overflow = 'auto';
    mockLayoutBox(elThrowRetarget, { width: 320, height: 100 });
    document.body.appendChild(elThrowRetarget);
    const retargetStates: boolean[] = [];
    waapi!.mode = 'normal';
    const nextAttempt = waapi!.attemptCount();
    // Let attempt `nextAttempt` succeed, then throw on the chained retarget attempt `nextAttempt + 1`
    waapi!.throwOnAttemptIndex = nextAttempt + 1;
    const hThrowRetarget = attachSmoothHeight(elThrowRetarget, {
      onAnimationStateChange: (a) => retargetStates.push(a),
    });
    try {
      mockLayoutBox(elThrowRetarget, { width: 320, height: 160 });
      ro!.trigger(elThrowRetarget, { borderBoxWidth: 320, borderBoxHeight: 160 });
      expect(hThrowRetarget.isAnimating()).toBe(true);
      expect(retargetStates).toEqual([true]);

      // Grow again while finishing so finishAnimation chains into startAnimation (which throws)
      mockLayoutBox(elThrowRetarget, { width: 320, height: 220 });
      expect(() => waapi!.calls[waapi!.calls.length - 1].triggerFinish()).not.toThrow();
      expect(hThrowRetarget.isAnimating()).toBe(false);
      expect(elThrowRetarget.getAttribute('data-apogee-smooth-height')).toBeNull();
      expect(elThrowRetarget.style.overflow).toBe('auto');
      // Must balance the earlier `true` with `false`!
      expect(retargetStates).toEqual([true, false]);
    } finally {
      hThrowRetarget.dispose();
    }
  });
});

describe('Adversarial: Active-Only <defs>, Shared ResizeObserver O(1) Culling & Frame-Coalesced Point-Light Batching', () => {
  let ro: ControlledResizeObserverHarness | null = null;
  let io: ControlledIntersectionObserverHarness | null = null;
  let raf: ManualRafHarness | null = null;
  let canvasRec: Canvas2DRecorder | null = null;
  let gfx: UnderlayGraphicsRecorder | null = null;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    setViewportSize(1440, 900);
    ro = installControlledResizeObserver();
    io = installControlledIntersectionObserver();
    raf = installSoftGlassManualRaf();
  });

  afterEach(() => {
    vi.useRealTimers();
    while (getSharedSoftGlassRefCount(document) > 0) {
      releaseSharedSoftGlassEngine(document);
    }
    clearSoftGlassModuleCaches();
    gfx?.restore();
    gfx = null;
    canvasRec?.restore();
    canvasRec = null;
    raf?.restore();
    raf = null;
    io?.restore();
    io = null;
    ro?.restore();
    ro = null;
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('keeps live SVG <defs> active-only (detaches refCount===0 filters immediately) while preserving warm JS LRU reuse with 0 new PNG encodes in Light DOM and ShadowRoot', () => {
    canvasRec = installCanvas2DRecorder('active-defs');

    const elA = document.createElement('div');
    const elB = document.createElement('div');
    const elAnchor = document.createElement('div');
    mockRect(elA, { top: 20, left: 20, width: 240, height: 120 });
    mockRect(elB, { top: 180, left: 20, width: 240, height: 120 });
    mockRect(elAnchor, { top: 340, left: 20, width: 320, height: 160 });

    const srHost = document.createElement('div');
    const sr = srHost.attachShadow({ mode: 'open' });
    const srA = document.createElement('div');
    const srB = document.createElement('div');
    const srAnchor = document.createElement('div');
    mockRect(srA, { top: 20, left: 400, width: 240, height: 120 });
    mockRect(srB, { top: 180, left: 400, width: 240, height: 120 });
    mockRect(srAnchor, { top: 340, left: 400, width: 360, height: 180 });
    sr.append(srA, srB, srAnchor);

    document.body.append(elA, elB, elAnchor, srHost);

    const engine = createSoftGlassEngine(document, { sdfMapMode: 'data-url' });
    try {
      // Attach anchor + elA in Light DOM
      const hAnchor = engine.attachSurface(elAnchor, { preset: 'ide-dark-card', viewportCulling: false });
      const hA = engine.attachSurface(elA, { preset: 'ide-dark-card', viewportCulling: false });
      const filterIdA = hA.getDiagnostics().filterId;
      const filterIdAnchor = hAnchor.getDiagnostics().filterId;
      expect(document.getElementById(filterIdA)).not.toBeNull();
      expect(document.querySelectorAll('svg[data-apogee-owned="1"] defs > filter')).toHaveLength(2);

      const encodesAfterA = canvasRec.getEncodeCount();

      // Dispose elA -> filterIdA has refCount===0 and MUST be immediately removed from live <defs>!
      hA.dispose();
      expect(document.getElementById(filterIdA)).toBeNull();
      expect(document.getElementById(filterIdAnchor)).not.toBeNull();
      expect(document.querySelectorAll('svg[data-apogee-owned="1"] defs > filter')).toHaveLength(1);

      // Re-attach identical geometry elB -> warm JS LRU hit with ZERO new toDataURL encodes!
      const hB = engine.attachSurface(elB, { preset: 'ide-dark-card', viewportCulling: false });
      expect(hB.getDiagnostics().cacheHit).toBe(true);
      expect(canvasRec.getEncodeCount()).toBe(encodesAfterA);
      expect(document.getElementById(hB.getDiagnostics().filterId)).not.toBeNull();
      expect(document.querySelectorAll('svg[data-apogee-owned="1"] defs > filter')).toHaveLength(2);

      // Supersede elB with new geometry (non-liveResize) -> old filter immediately detached from <defs>
      const prevBFilterId = hB.getDiagnostics().filterId;
      mockRect(elB, { top: 180, left: 20, width: 300, height: 150 });
      hB.updateGeometry({ width: 300, height: 150 });
      const nextBFilterId = hB.getDiagnostics().filterId;
      expect(nextBFilterId).not.toBe(prevBFilterId);
      expect(document.getElementById(prevBFilterId)).toBeNull();
      expect(document.getElementById(nextBFilterId)).not.toBeNull();
      expect(document.querySelectorAll('svg[data-apogee-owned="1"] defs > filter')).toHaveLength(2);

      // Switch elB back to 240x120 -> warm cache hit, 0 new encodes, superseded 300x150 filter removed!
      const encodesBeforeSwitchBack = canvasRec.getEncodeCount();
      mockRect(elB, { top: 180, left: 20, width: 240, height: 120 });
      hB.updateGeometry({ width: 240, height: 120 });
      expect(hB.getDiagnostics().cacheHit).toBe(true);
      expect(canvasRec.getEncodeCount()).toBe(encodesBeforeSwitchBack);
      expect(document.getElementById(nextBFilterId)).toBeNull();
      expect(document.querySelectorAll('svg[data-apogee-owned="1"] defs > filter')).toHaveLength(2);

      // ShadowRoot isolation + active-only <defs> + warm JS LRU reuse
      const hSrAnchor = engine.attachSurface(srAnchor, { preset: 'ide-dark-card', viewportCulling: false });
      const hSrA = engine.attachSurface(srA, { preset: 'ide-dark-card', viewportCulling: false });
      const srFilterA = hSrA.getDiagnostics().filterId;
      expect(sr.getElementById(srFilterA)).not.toBeNull();
      expect(sr.querySelectorAll('svg[data-apogee-owned="1"] defs > filter')).toHaveLength(2);
      const encodesAfterSrA = canvasRec.getEncodeCount();

      hSrA.dispose();
      expect(sr.getElementById(srFilterA)).toBeNull();
      expect(sr.querySelectorAll('svg[data-apogee-owned="1"] defs > filter')).toHaveLength(1);

      const hSrB = engine.attachSurface(srB, { preset: 'ide-dark-card', viewportCulling: false });
      expect(hSrB.getDiagnostics().cacheHit).toBe(true);
      expect(canvasRec.getEncodeCount()).toBe(encodesAfterSrA);
      expect(sr.getElementById(hSrB.getDiagnostics().filterId)).not.toBeNull();
      expect(sr.querySelectorAll('svg[data-apogee-owned="1"] defs > filter')).toHaveLength(2);

      hB.dispose();
      hAnchor.dispose();
      hSrB.dispose();
      hSrAnchor.dispose();
      expect(document.querySelectorAll('svg[data-apogee-owned="1"] defs > filter')).toHaveLength(0);
      expect(sr.querySelectorAll('svg[data-apogee-owned="1"]')).toHaveLength(0);
    } finally {
      engine.dispose();
    }
  });

  it('uses a single shared ResizeObserver across N surfaces and O(1)-short-circuits ResizeObserver updates on culledByViewport surfaces until re-entry', () => {
    gfx = installUnderlayGraphicsMock({ allowWebGL2: true });

    const surfaces = Array.from({ length: 8 }, (_, idx) => {
      const el = document.createElement('div');
      mockRect(el, { top: 40 + idx * 90, left: 40, width: 260, height: 70 });
      document.body.appendChild(el);
      return el;
    });

    const engine = createSoftGlassEngine(document, { sdfMapMode: 'data-url' });
    try {
      const handles = surfaces.map((el) =>
        engine.attachSurface(el, {
          preset: 'ide-bubble',
          viewportCulling: true,
          pointLightLayer: 'local-underlay',
        })
      );

      // Single shared ResizeObserver across all 8 surfaces (NOT 8 observers!)
      expect(ro!.constructedCount()).toBe(1);
      for (const el of surfaces) {
        expect(ro!.isObserved(el)).toBe(true);
      }

      // Cull surface[0] via IntersectionObserver
      io!.setIntersecting(surfaces[0], false);
      expect(handles[0].getDiagnostics().culledByViewport).toBe(true);
      expect(['', 'none']).toContain(surfaces[0].style.backdropFilter);

      // Track toDataURL calls, rebuilds, and WebGL2 draws while culled
      const toDataUrlSpy = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL');
      toDataUrlSpy.mockClear();
      const rebuildsBefore = handles[0].getDiagnostics().rebuildCount;
      gfx.draws.length = 0;

      // Fire 5 consecutive ResizeObserver resizes on culled surface[0]
      for (const [w, h] of [
        [300, 90],
        [340, 110],
        [380, 130],
        [420, 150],
        [460, 170],
      ] as const) {
        mockRect(surfaces[0], { top: 40, left: 40, width: w, height: h });
        ro!.trigger(surfaces[0], { borderBoxWidth: w, borderBoxHeight: h });
        raf!.flushAll();
      }

      // O(1) short-circuit while culled: 0 PNG encodes, 0 rebuilds, 0 WebGL2 draws, backdropFilter stays cleared!
      expect(toDataUrlSpy).not.toHaveBeenCalled();
      expect(handles[0].getDiagnostics().rebuildCount).toBe(rebuildsBefore);
      expect(['', 'none']).toContain(surfaces[0].style.backdropFilter);
      expect(surfaces[0].getAttribute('data-apogee-glass-resizing')).toBeNull();
      expect(surfaces[0].getAttribute('data-apogee-glass-rim-proxy-active')).toBeNull();
      expect(gfx.draws).toHaveLength(0);

      // Re-enter viewport -> rebuilds accurately to latest resized dimensions (460x170)
      io!.setIntersecting(surfaces[0], true);
      raf!.flushAll();
      expect(handles[0].getDiagnostics().culledByViewport).toBe(false);
      expect(handles[0].getDiagnostics().width).toBe(460);
      expect(handles[0].getDiagnostics().height).toBe(170);
      expect(surfaces[0].style.backdropFilter).toMatch(/url\(["']?#[^"')]+["']?\)/);

      for (const h of handles) h.dispose();
      expect(ro!.observedCount()).toBe(0);
    } finally {
      engine.dispose();
    }
    expect(ro!.disconnectCount()).toBe(1);
  });

  it('coalesces batched GlassPointLightEngine updates via beginBatch()/endBatch() into at most 1 deferred rAF draw, incurs 0 draws for culled surfaces, and avoids sync multi-renders while rAF is pending', () => {
    gfx = installUnderlayGraphicsMock({ allowWebGL2: true });

    const els = Array.from({ length: 4 }, (_, idx) => {
      const host = document.createElement('div');
      const plate = document.createElement('div');
      plate.setAttribute('data-apogee-glass-plate', '1');
      mockRect(plate, { top: 80 + idx * 140, left: 100, width: 300, height: 100 });
      host.appendChild(plate);
      document.body.appendChild(host);
      return plate;
    });

    const culledHost = document.createElement('div');
    const culledPlate = document.createElement('div');
    culledPlate.setAttribute('data-apogee-glass-plate', '1');
    mockRect(culledPlate, { top: 2000, left: 100, width: 300, height: 100 });
    culledHost.appendChild(culledPlate);
    document.body.appendChild(culledHost);

    const pl = new GlassPointLightEngine(document, {
      enabled: true,
      intensity: 1.2,
      radius: 600,
    });

    const makeDesc = (el: HTMLElement, w: number, h: number, culled: boolean) => ({
      element: el,
      enabled: true,
      pointLightLayer: 'local-underlay' as SoftGlassPointLightLayer,
      culledByViewport: culled,
      localWidth: w,
      localHeight: h,
      quantizedWidth: w,
      quantizedHeight: h,
      cornerRadius: 16,
      squircleExponent: 2.0,
      bevelWidth: 24,
      shape: { kind: 'rect' as const },
    });

    try {
      for (const el of els) {
        pl.syncSurface(makeDesc(el, 300, 100, false));
      }
      pl.syncSurface(makeDesc(culledPlate, 300, 100, true));

      // Seed cursor in range of all 4 visible surfaces and settle damping
      pl.setCursor(250, 260, true, true);
      raf!.flushAll(40, 200);
      expect(raf!.pendingCount()).toBe(0);

      // 1. Frame-coalesced batching (including nested beginBatch/endBatch):
      //    N syncSurface + notifyPositionChanged + setOccluderRects -> 0 sync draws, at most 1 deferred rAF render!
      gfx.draws.length = 0;
      pl.beginBatch();
      pl.beginBatch();
      for (let i = 0; i < els.length; i += 1) {
        mockRect(els[i], { top: 84 + i * 140, left: 108, width: 312, height: 104 });
        pl.syncSurface(makeDesc(els[i], 312, 104, false));
        pl.notifyPositionChanged(els[i]);
      }
      pl.setOccluderRects([{ left: 900, top: 80, width: 200, height: 150 }]);
      pl.endBatch(); // inner endBatch -> still batched!
      expect(gfx.draws).toHaveLength(0);
      expect(raf!.pendingCount()).toBe(0);

      pl.setOccluderRects([{ left: 920, top: 80, width: 200, height: 150 }]);
      pl.notifyPositionChanged();
      pl.endBatch(); // outer endBatch -> schedules at most 1 deferred rAF, 0 sync draws!
      expect(gfx.draws).toHaveLength(0);
      expect(raf!.pendingCount()).toBe(1);

      raf!.flushOne();
      // Exactly 1 draw per visible surface (4 total), NOT N * 4!
      expect(gfx.draws).toHaveLength(4);
      expect(raf!.pendingCount()).toBe(0);

      // Unbalanced extra endBatch() must not underflow or break subsequent batches
      pl.endBatch();
      pl.endBatch();
      gfx.draws.length = 0;
      pl.beginBatch();
      pl.notifyPositionChanged();
      expect(gfx.draws).toHaveLength(0);
      expect(raf!.pendingCount()).toBe(0);
      pl.endBatch();
      expect(gfx.draws).toHaveLength(0);
      expect(raf!.pendingCount()).toBe(1);
      raf!.flushOne();
      expect(gfx.draws).toHaveLength(4);

      // 2. Culled surface (culledByViewport: true) incurs 0 draw calls on repeated syncSurface updates
      gfx.draws.length = 0;
      for (let i = 0; i < 5; i += 1) {
        const w = 300 + i * 20;
        const h = 100 + i * 10;
        mockRect(culledPlate, { top: 2000, left: 100, width: w, height: h });
        pl.syncSurface(makeDesc(culledPlate, w, h, true));
      }
      raf!.flushAll();
      expect(gfx.draws).toHaveLength(0);

      // 3. Dimension-only syncSurface updates while a rAF frame is already scheduled do NOT trigger sync multi-renders
      pl.setCursor(260, 270, true, false); // non-immediate -> schedules rAF
      expect(raf!.pendingCount()).toBeGreaterThan(0);
      gfx.draws.length = 0;

      for (let i = 1; i <= 5; i += 1) {
        const w = 312 + i * 8;
        const h = 104 + i * 4;
        mockRect(els[0], { top: 84, left: 108, width: w, height: h });
        pl.syncSurface(makeDesc(els[0], w, h, false));
      }
      // Zero synchronous draws before the scheduled rAF fires!
      expect(gfx.draws).toHaveLength(0);

      raf!.flushOne();
      // Single coalesced frame draw with latest dimensions (352x124)
      expect(gfx.draws).toHaveLength(4);
      expect(gfx.draws.some((d) => d.quadRect[2] === 352 && d.quadRect[3] === 124)).toBe(true);
    } finally {
      pl.dispose();
    }
    expect(document.querySelectorAll('canvas')).toHaveLength(0);
  });
});

const LEGACY_PROXY_DOM_SELECTOR = [
  '[data-apogee-glass-resizing]',
  '[data-apogee-glass-rim-proxy-active]',
  '[data-apogee-glass-bevel-proxy]',
  '[data-apogee-glass-rim-proxy]',
  '[data-apogee-glass-spec-proxy]',
].join(', ');

function assertZeroLegacyProxyMarkers(root: Document | ShadowRoot, label: string): void {
  expect(
    root.querySelectorAll(LEGACY_PROXY_DOM_SELECTOR),
    `${label}: legacy proxy markers/plates must never mount`
  ).toHaveLength(0);
}

function assertParametricTilesPairwiseDisjoint(
  tiles: readonly ParametricMaskTileResult[],
  width: number,
  height: number,
  armX: number,
  armY: number,
  bounds: { minX: number; minY: number; maxX: number; maxY: number },
  label: string
): void {
  const rects = tiles.map((tile, idx) => {
    const r = resolveParametricRect(tile.spec, width, height, armX, armY);
    expect(Number.isFinite(r.x), `${label}[${idx}] x finite`).toBe(true);
    expect(Number.isFinite(r.y), `${label}[${idx}] y finite`).toBe(true);
    expect(Number.isFinite(r.width), `${label}[${idx}] width finite`).toBe(true);
    expect(Number.isFinite(r.height), `${label}[${idx}] height finite`).toBe(true);
    expect(r.width, `${label}[${idx}] width >= 0`).toBeGreaterThanOrEqual(0);
    expect(r.height, `${label}[${idx}] height >= 0`).toBeGreaterThanOrEqual(0);
    expect(r.x, `${label}[${idx}] minX`).toBeGreaterThanOrEqual(bounds.minX - 0.5);
    expect(r.y, `${label}[${idx}] minY`).toBeGreaterThanOrEqual(bounds.minY - 0.5);
    expect(r.x + r.width, `${label}[${idx}] maxX`).toBeLessThanOrEqual(bounds.maxX + 0.5);
    expect(r.y + r.height, `${label}[${idx}] maxY`).toBeLessThanOrEqual(bounds.maxY + 0.5);
    return r;
  });

  for (let i = 0; i < rects.length; i += 1) {
    for (let j = i + 1; j < rects.length; j += 1) {
      const a = rects[i];
      const b = rects[j];
      const overlapX = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      const overlapY = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
      expect(
        overlapX > 0.01 && overlapY > 0.01,
        `${label}: tiles[${i}] and tiles[${j}] overlap (ox=${overlapX.toFixed(2)}, oy=${overlapY.toFixed(2)})`
      ).toBe(false);
    }
  }
}

function sampleParametricTilesAlpha(
  byUrl: Map<string, RecordedCanvasFrame>,
  tiles: readonly ParametricMaskTileResult[],
  width: number,
  height: number,
  armX: number,
  armY: number,
  px: number,
  py: number
): number {
  let maxAlpha = 0;
  for (const tile of tiles) {
    const r = resolveParametricRect(tile.spec, width, height, armX, armY);
    if (r.width <= 0 || r.height <= 0) continue;
    if (px >= r.x && px < r.x + r.width && py >= r.y && py < r.y + r.height) {
      const frame = byUrl.get(tile.url);
      if (!frame || frame.width <= 0 || frame.height <= 0) continue;
      const ix = Math.min(frame.width - 1, Math.max(0, Math.floor(((px - r.x) / r.width) * frame.width)));
      const iy = Math.min(frame.height - 1, Math.max(0, Math.floor(((py - r.y) / r.height) * frame.height)));
      maxAlpha = Math.max(maxAlpha, frame.data[(iy * frame.width + ix) * 4 + 3]);
    }
  }
  return maxAlpha;
}

function snapshotFilterGeometry(filterEl: Element): {
  root: Record<string, string | null>;
  children: Array<Record<string, string | null>>;
} {
  const geomAttrs = ['x', 'y', 'width', 'height', 'dx', 'dy', 'stdDeviation'];
  const root: Record<string, string | null> = {};
  for (const attr of geomAttrs) {
    if (filterEl.hasAttribute(attr)) root[attr] = filterEl.getAttribute(attr);
  }
  const children = Array.from(filterEl.children).map((child) => {
    const entry: Record<string, string | null> = {
      tag: child.tagName,
      result: child.getAttribute('result'),
    };
    for (const attr of geomAttrs) {
      if (child.hasAttribute(attr)) entry[attr] = child.getAttribute(attr);
    }
    return entry;
  });
  return { root, children };
}

function assertFilterGeometryMatchesOracle(
  mutatedFilter: Element,
  freshFilter: Element,
  label: string
): void {
  const m = snapshotFilterGeometry(mutatedFilter);
  const f = snapshotFilterGeometry(freshFilter);

  const rootKeys = new Set([...Object.keys(m.root), ...Object.keys(f.root)]);
  for (const key of rootKeys) {
    const mv = Number(m.root[key]);
    const fv = Number(f.root[key]);
    if (Number.isFinite(mv) && Number.isFinite(fv)) {
      expect(Math.abs(mv - fv), `${label}: root.${key} mutated=${mv} vs fresh=${fv}`).toBeLessThanOrEqual(
        0.02
      );
    } else {
      expect(m.root[key], `${label}: root.${key}`).toBe(f.root[key]);
    }
  }

  expect(m.children.length, `${label}: primitive count`).toBe(f.children.length);
  for (let i = 0; i < m.children.length; i += 1) {
    const mc = m.children[i];
    const fc = f.children[i];
    expect(mc.tag, `${label}[${i}] tag`).toBe(fc.tag);
    expect(mc.result, `${label}[${i}] result`).toBe(fc.result);
    const keys = new Set([...Object.keys(mc), ...Object.keys(fc)]);
    for (const key of keys) {
      if (key === 'tag' || key === 'result') continue;
      const mNums = (mc[key] ?? '').trim().split(/\s+/).map(Number);
      const fNums = (fc[key] ?? '').trim().split(/\s+/).map(Number);
      expect(mNums.length, `${label}[${i}](${mc.tag}:${mc.result}).${key} arity`).toBe(fNums.length);
      for (let k = 0; k < mNums.length; k += 1) {
        expect(
          Math.abs(mNums[k] - fNums[k]),
          `${label}[${i}](${mc.tag}:${mc.result}).${key}[${k}] mutated=${mc[key]} vs fresh=${fc[key]}`
        ).toBeLessThanOrEqual(0.02);
      }
    }
  }
}

describe('Adversarial: Parametric Invariant-Tile Full Soft Glass SVG <filter> Architecture', () => {
  let ro: ControlledResizeObserverHarness | null = null;
  let io: ControlledIntersectionObserverHarness | null = null;
  let raf: ManualRafHarness | null = null;
  let canvasRec: Canvas2DRecorder | null = null;
  let gfx: UnderlayGraphicsRecorder | null = null;
  let blobTracker: BlobUrlTracker | null = null;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    setViewportSize(1440, 900);
    ro = installControlledResizeObserver();
    io = installControlledIntersectionObserver();
    raf = installSoftGlassManualRaf();
  });

  afterEach(() => {
    vi.useRealTimers();
    while (getSharedSoftGlassRefCount(document) > 0) {
      releaseSharedSoftGlassEngine(document);
    }
    clearSoftGlassModuleCaches();
    blobTracker?.restore();
    blobTracker = null;
    gfx?.restore();
    gfx = null;
    canvasRec?.restore();
    canvasRec = null;
    raf?.restore();
    raf = null;
    io?.restore();
    io = null;
    ro?.restore();
    ro = null;
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('1. validates pure parametric geometry & bucket helpers (anchors, clamping, monotonicity, layout eligibility, and non-finite sanitization)', () => {
    // 1a. resolveParametricRect: all 3 anchor types ('start', 'end', 'arm') + clamping + sanitization
    const spec: ParametricRectSpec = {
      xAnchor: 'start',
      xOffset: 10,
      x2Anchor: 'end',
      x2Offset: -12,
      yAnchor: 'arm',
      yOffset: -6,
      y2Anchor: 'arm',
      y2Offset: 14,
    };
    expect(resolveParametricRect(spec, 500, 300, 120, 46)).toEqual({
      x: 10,
      y: 40,
      width: 478,
      height: 20,
    });

    // Inverted bounds clamp width/height strictly to >= 0
    const inverted = resolveParametricRect(
      {
        xAnchor: 'end',
        xOffset: 0,
        x2Anchor: 'start',
        x2Offset: 0,
        yAnchor: 'end',
        yOffset: 5,
        y2Anchor: 'start',
        y2Offset: -5,
      },
      200,
      100
    );
    expect(inverted.width).toBe(0);
    expect(inverted.height).toBe(0);

    // Finite sanitization against NaN / Infinity / negative dimensions AND non-finite spec offsets
    const badDims = resolveParametricRect(spec, Number.NaN, -50, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY);
    for (const v of [badDims.x, badDims.y, badDims.width, badDims.height]) {
      expect(Number.isFinite(v), `badDims finite: ${JSON.stringify(badDims)}`).toBe(true);
    }
    expect(badDims.width).toBeGreaterThanOrEqual(0);
    expect(badDims.height).toBeGreaterThanOrEqual(0);

    const badOffsets = resolveParametricRect(
      {
        xAnchor: 'start',
        xOffset: Number.NaN,
        x2Anchor: 'end',
        x2Offset: Number.POSITIVE_INFINITY,
        yAnchor: 'arm',
        yOffset: Number.NEGATIVE_INFINITY,
        y2Anchor: 'arm',
        y2Offset: Number.NaN,
      },
      300,
      200,
      120,
      46
    );
    for (const v of [badOffsets.x, badOffsets.y, badOffsets.width, badOffsets.height]) {
      expect(Number.isFinite(v), `badOffsets must sanitize to finite values: ${JSON.stringify(badOffsets)}`).toBe(true);
    }
    expect(badOffsets.width).toBeGreaterThanOrEqual(0);
    expect(badOffsets.height).toBeGreaterThanOrEqual(0);

    // 1b. computeGpuShellRatios: empty at <= 0.05 or non-finite; 1..4 strictly ascending ratios ending in 1.0
    for (const zeroish of [0, 0.05, -1, -100, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(computeGpuShellRatios(zeroish), `maxShift=${zeroish}`).toEqual([]);
    }
    let prevCount = 0;
    for (const shift of [0.06, 8, 20, 40, 60, 92.5, 160]) {
      const ratios = computeGpuShellRatios(shift);
      expect(ratios.length, `shift=${shift}: 1..4 shells`).toBeGreaterThanOrEqual(1);
      expect(ratios.length, `shift=${shift}: <= 4 shells`).toBeLessThanOrEqual(4);
      expect(ratios.length, `shift=${shift}: shell count non-decreasing`).toBeGreaterThanOrEqual(prevCount);
      prevCount = ratios.length;
      expect(ratios[ratios.length - 1], `shift=${shift}: ends at 1.0`).toBe(1);
      for (let i = 0; i < ratios.length; i += 1) {
        expect(ratios[i]).toBeGreaterThan(0);
        expect(ratios[i]).toBeLessThanOrEqual(1);
        if (i > 0) expect(ratios[i]).toBeGreaterThan(ratios[i - 1]);
      }
    }

    // 1c. computeParametricMaskCap: >= 8 integer covering max(cornerSpan, activeDepth) + 2, finite on malformed inputs
    for (const [cs, ad] of [
      [0, 0],
      [2, 3],
      [20, 5],
      [14, 24],
      [62.1, 10.2],
    ] as const) {
      const cap = computeParametricMaskCap(cs, ad);
      expect(Number.isInteger(cap), `cap(${cs},${ad}) integer`).toBe(true);
      expect(cap, `cap(${cs},${ad}) >= 8`).toBeGreaterThanOrEqual(8);
      expect(cap, `cap(${cs},${ad}) >= max+2`).toBeGreaterThanOrEqual(Math.max(cs, ad) + 2);
    }
    for (const [cs, ad] of [
      [Number.NaN, Number.NaN],
      [Number.POSITIVE_INFINITY, 5],
      [10, Number.NEGATIVE_INFINITY],
      [-50, -20],
    ] as const) {
      const cap = computeParametricMaskCap(cs, ad);
      expect(Number.isFinite(cap) && Number.isInteger(cap) && cap >= 8, `malformed cap(${cs},${ad})=${cap}`).toBe(
        true
      );
    }

    // 1d. computeParametricWedgeBucket: 0 at <= 0.5, monotonic with minDim, capped by rawMaxWedge, safe on NaN/negative
    for (const raw of [0, 0.5, -10, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(computeParametricWedgeBucket(120, raw), `rawMaxWedge=${raw}`).toBe(0);
    }
    let prevBucket = -1;
    const distinctBuckets = new Set<number>();
    for (const dim of [4, 16, 32, 48, 64, 80, 96, 112, 128, 160, 200, 300, 600]) {
      const b = computeParametricWedgeBucket(dim, 48);
      expect(Number.isFinite(b)).toBe(true);
      expect(b).toBeGreaterThanOrEqual(prevBucket);
      expect(b).toBeLessThanOrEqual(48);
      prevBucket = b;
      distinctBuckets.add(b);
    }
    expect(distinctBuckets.size, 'piecewise-constant quantized buckets').toBeLessThan(13);
    expect(distinctBuckets.size).toBeGreaterThanOrEqual(3);
    for (const badDim of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -40]) {
      const b = computeParametricWedgeBucket(badDim, 24);
      expect(Number.isFinite(b) && b >= 0 && b <= 24, `badDim=${badDim} -> ${b}`).toBe(true);
    }

    // 1e. resolveParametricLayoutMode: exhaustive boundary & shape classification
    const allOpen = { top: true, right: true, bottom: true, left: true };
    for (const orientation of ['top-left', 'top-right', 'bottom-left', 'bottom-right'] as SoftGlassLPanelOrientation[]) {
      expect(
        resolveParametricLayoutMode(
          1440,
          900,
          { kind: 'l-panel', orientation, armWidth: 260, armHeight: 46, innerCornerRadius: 12, openEdges: allOpen },
          20
        )
      ).toBe('l-panel-open');
    }
    for (const openEdges of [
      { top: true, right: true, left: true },
      { bottom: true, right: true, left: true },
      { top: true, bottom: true, left: true },
      { top: true, bottom: true, right: true },
    ]) {
      expect(resolveParametricLayoutMode(800, 46, { kind: 'rect', openEdges }, 20)).toBe('rect-single-edge');
    }
    // Exact 2*cap + 2 = 42 boundary
    expect(resolveParametricLayoutMode(42, 42, { kind: 'rect' }, 20)).toBe('rect-2d');
    expect(resolveParametricLayoutMode(42, 41.9, { kind: 'rect' }, 20)).toBe('rect-1d-x');
    expect(resolveParametricLayoutMode(41.9, 42, { kind: 'rect' }, 20)).toBe('rect-1d-y');
    expect(resolveParametricLayoutMode(41.9, 41.9, { kind: 'rect' }, 20)).toBeNull();
    // Ineligible topologies & tiny/non-finite dims -> null
    expect(resolveParametricLayoutMode(300, 200, { kind: 'hollow-rect', inset: 20 }, 20)).toBeNull();
    expect(
      resolveParametricLayoutMode(
        1440,
        900,
        { kind: 'l-panel', orientation: 'top-left', armWidth: 260, armHeight: 46 },
        20
      )
    ).toBeNull();
    expect(
      resolveParametricLayoutMode(
        1440,
        900,
        { kind: 'l-panel', orientation: 'top-left', armWidth: 260, armHeight: 46, openEdges: { top: true, left: true } },
        20
      )
    ).toBeNull();
    expect(resolveParametricLayoutMode(300, 200, { kind: 'rect', openEdges: { top: true } }, 20)).toBeNull();
    expect(resolveParametricLayoutMode(300, 200, { kind: 'rect', openEdges: { top: true, left: true } }, 20)).toBeNull();
    expect(resolveParametricLayoutMode(300, 200, { kind: 'rect', openEdges: allOpen }, 20)).toBeNull();
    expect(resolveParametricLayoutMode(3.9, 200, { kind: 'rect' }, 20)).toBeNull();
    expect(resolveParametricLayoutMode(200, 3.9, { kind: 'rect' }, 20)).toBeNull();
    expect(
      resolveParametricLayoutMode(3.5, 46, { kind: 'rect', openEdges: { top: true, right: true, left: true } }, 20)
    ).toBeNull();
    expect(resolveParametricLayoutMode(Number.NaN, 200, { kind: 'rect' }, 20)).toBeNull();
    expect(resolveParametricLayoutMode(200, Number.POSITIVE_INFINITY, { kind: 'rect' }, 20)).toBeNull();
  });

  it('2. enforces SdfMapCache size-invariant parametric packs across all 5 layout modes, eligibility fallbacks, strictly disjoint tiles & outer-edge zero alpha', () => {
    canvasRec = installCanvas2DRecorder('param-packs');
    const cache = new SdfMapCache(document, 'data-url', 64);

    try {
      const baseRim = (
        width: number,
        height: number,
        cornerRadius: number,
        shape?: SoftGlassShape
      ): ParametricRimMaskPackParams => ({
        width,
        height,
        cornerRadius,
        squircleExponent: 2.0,
        rimWidth: SOFT_GLASS_BASE_OPTICS.rimWidth,
        rimInnerHaloWidth: SOFT_GLASS_BASE_OPTICS.rimInnerHaloWidth,
        rimDirectionalAngle: SOFT_GLASS_BASE_OPTICS.rimDirectionalAngle,
        rimDirectionalBias: 0,
        shape,
      });
      const baseSpec = (
        width: number,
        height: number,
        cornerRadius: number,
        shape?: SoftGlassShape
      ): ParametricSpecularMaskPackParams => ({
        width,
        height,
        cornerRadius,
        squircleExponent: 2.0,
        rimWidth: SOFT_GLASS_BASE_OPTICS.rimWidth,
        rimDirectionalAngle: SOFT_GLASS_BASE_OPTICS.rimDirectionalAngle,
        rimDirectionalBias: 1,
        shape,
      });
      const baseGpu = (
        width: number,
        height: number,
        cornerRadius: number,
        shape?: SoftGlassShape,
        overrides?: Partial<ParametricGpuRefractionPackParams>
      ): ParametricGpuRefractionPackParams => ({
        width,
        height,
        guardPad: 24,
        cornerRadius,
        squircleExponent: 2.0,
        bevelWidth: SOFT_GLASS_BASE_OPTICS.bevelWidth,
        effectiveScale: SOFT_GLASS_BASE_OPTICS.refractionStrength,
        chromaticDispersion: SOFT_GLASS_BASE_OPTICS.chromaticDispersion,
        shape,
        ...overrides,
      });
      const baseLens = (
        width: number,
        height: number,
        cornerRadius: number,
        shape?: SoftGlassShape,
        overrides?: Partial<ParametricRimLensingPackParams>
      ): ParametricRimLensingPackParams => ({
        width,
        height,
        cornerRadius,
        squircleExponent: 2.0,
        rimInwardShift: SOFT_GLASS_BASE_OPTICS.rimInwardShift,
        rimLensingBlur: SOFT_GLASS_BASE_OPTICS.rimLensingBlur,
        shape,
        ...overrides,
      });

      const assertPackGroupHit = (
        label: string,
        first: {
          rim: ParametricMaskPackResult;
          spec: ParametricMaskPackResult;
          gpu: ParametricGpuRefractionPackResult;
          lens: ParametricRimLensingPackResult;
        },
        second: {
          rim: ParametricMaskPackResult;
          spec: ParametricMaskPackResult;
          gpu: ParametricGpuRefractionPackResult;
          lens: ParametricRimLensingPackResult;
        },
        encodesBeforeSecond: number
      ) => {
        expect(canvasRec!.getEncodeCount(), `${label}: 0 new encodes`).toBe(encodesBeforeSecond);
        expect(second.rim.cacheHit, `${label}: rim cacheHit`).toBe(true);
        expect(second.spec.cacheHit, `${label}: spec cacheHit`).toBe(true);
        expect(second.gpu.cacheHit, `${label}: gpu cacheHit`).toBe(true);
        expect(second.lens.cacheHit, `${label}: lens cacheHit`).toBe(true);
        expect(second.rim.tiles.map((t) => t.url), `${label}: identical rim URLs`).toEqual(
          first.rim.tiles.map((t) => t.url)
        );
        expect(second.spec.tiles.map((t) => t.url), `${label}: identical spec URLs`).toEqual(
          first.spec.tiles.map((t) => t.url)
        );
        expect(
          second.gpu.shells.map((s) => s.postMaskTiles.map((t) => t.url)),
          `${label}: identical gpu postMask URLs`
        ).toEqual(first.gpu.shells.map((s) => s.postMaskTiles.map((t) => t.url)));
        expect(
          second.lens.taps.map((t) => t.maskTiles.map((m) => m.url)),
          `${label}: identical lens tap URLs`
        ).toEqual(first.lens.taps.map((t) => t.maskTiles.map((m) => m.url)));
      };

      // A. 'rect-2d': varying (W, H) within same wedge/shell bucket -> 100% cacheHit & 0 encodes; 8 disjoint tiles
      const r2d1 = {
        rim: cache.getParametricRimMaskPack(baseRim(260, 220, 20))!,
        spec: cache.getParametricSpecularMaskPack(baseSpec(260, 220, 20))!,
        gpu: cache.getParametricGpuRefractionPack(baseGpu(260, 220, 20))!,
        lens: cache.getParametricRimLensingPack(baseLens(260, 220, 20))!,
      };
      expect(r2d1.rim.mode).toBe('rect-2d');
      expect(r2d1.rim.tiles).toHaveLength(8);
      const encAfter2d = canvasRec.getEncodeCount();
      for (const [w, h] of [
        [400, 260],
        [640, 480],
        [960, 320],
      ] as const) {
        const next = {
          rim: cache.getParametricRimMaskPack(baseRim(w, h, 20))!,
          spec: cache.getParametricSpecularMaskPack(baseSpec(w, h, 20))!,
          gpu: cache.getParametricGpuRefractionPack(baseGpu(w, h, 20))!,
          lens: cache.getParametricRimLensingPack(baseLens(w, h, 20))!,
        };
        assertPackGroupHit(`rect-2d ${w}x${h}`, r2d1, next, encAfter2d);
        assertParametricTilesPairwiseDisjoint(
          next.rim.tiles,
          w,
          h,
          0,
          0,
          { minX: 0, minY: 0, maxX: w, maxY: h },
          `rect-2d:${w}x${h}:rim`
        );
        assertParametricTilesPairwiseDisjoint(
          next.spec.tiles,
          w,
          h,
          0,
          0,
          { minX: 0, minY: 0, maxX: w, maxY: h },
          `rect-2d:${w}x${h}:spec`
        );
        for (const shell of next.gpu.shells) {
          assertParametricTilesPairwiseDisjoint(
            shell.postMaskTiles,
            w,
            h,
            0,
            0,
            { minX: 0, minY: 0, maxX: w, maxY: h },
            `rect-2d:${w}x${h}:gpu-post`
          );
        }
      }

      // B. 'rect-1d-x': varying width with fixed height -> cacheHit & 0 encodes; changing height misses
      const r1dx1 = {
        rim: cache.getParametricRimMaskPack(baseRim(200, 40, 20))!,
        spec: cache.getParametricSpecularMaskPack(baseSpec(200, 40, 20))!,
        gpu: cache.getParametricGpuRefractionPack(baseGpu(200, 40, 20, undefined, { bevelWidth: 16, effectiveScale: 36 }))!,
        lens: cache.getParametricRimLensingPack(baseLens(200, 40, 20))!,
      };
      expect(r1dx1.rim.mode).toBe('rect-1d-x');
      expect(r1dx1.rim.tiles).toHaveLength(3);
      const encAfter1dx = canvasRec.getEncodeCount();
      const r1dx2 = {
        rim: cache.getParametricRimMaskPack(baseRim(766, 40, 20))!,
        spec: cache.getParametricSpecularMaskPack(baseSpec(766, 40, 20))!,
        gpu: cache.getParametricGpuRefractionPack(baseGpu(766, 40, 20, undefined, { bevelWidth: 16, effectiveScale: 36 }))!,
        lens: cache.getParametricRimLensingPack(baseLens(766, 40, 20))!,
      };
      assertPackGroupHit('rect-1d-x 766x40', r1dx1, r1dx2, encAfter1dx);
      assertParametricTilesPairwiseDisjoint(
        r1dx2.rim.tiles,
        766,
        40,
        0,
        0,
        { minX: 0, minY: 0, maxX: 766, maxY: 40 },
        'rect-1d-x:rim'
      );
      const r1dxDiffH = cache.getParametricRimMaskPack(baseRim(766, 36, 20))!;
      expect(r1dxDiffH.cacheHit, 'rect-1d-x height change must miss').toBe(false);
      expect(r1dxDiffH.mode).toBe('rect-1d-x');

      // C. 'rect-1d-y': varying height with fixed width -> cacheHit & 0 encodes; changing width misses
      const r1dy1 = {
        rim: cache.getParametricRimMaskPack(baseRim(40, 200, 20))!,
        spec: cache.getParametricSpecularMaskPack(baseSpec(40, 200, 20))!,
        gpu: cache.getParametricGpuRefractionPack(baseGpu(40, 200, 20, undefined, { bevelWidth: 16, effectiveScale: 36 }))!,
        lens: cache.getParametricRimLensingPack(baseLens(40, 200, 20))!,
      };
      expect(r1dy1.rim.mode).toBe('rect-1d-y');
      expect(r1dy1.rim.tiles).toHaveLength(3);
      const encAfter1dy = canvasRec.getEncodeCount();
      const r1dy2 = {
        rim: cache.getParametricRimMaskPack(baseRim(40, 766, 20))!,
        spec: cache.getParametricSpecularMaskPack(baseSpec(40, 766, 20))!,
        gpu: cache.getParametricGpuRefractionPack(baseGpu(40, 766, 20, undefined, { bevelWidth: 16, effectiveScale: 36 }))!,
        lens: cache.getParametricRimLensingPack(baseLens(40, 766, 20))!,
      };
      assertPackGroupHit('rect-1d-y 40x766', r1dy1, r1dy2, encAfter1dy);
      assertParametricTilesPairwiseDisjoint(
        r1dy2.rim.tiles,
        40,
        766,
        0,
        0,
        { minX: 0, minY: 0, maxX: 40, maxY: 766 },
        'rect-1d-y:rim'
      );
      expect(cache.getParametricRimMaskPack(baseRim(36, 766, 20))!.cacheHit).toBe(false);

      // D. 'l-panel-open' across ALL 4 orientations: sliding (W, H, armWidth) with constant minBar (armHeight=38) -> 0 encodes!
      const allOpen = { top: true, right: true, bottom: true, left: true };
      for (const orientation of ['top-left', 'top-right', 'bottom-left', 'bottom-right'] as SoftGlassLPanelOrientation[]) {
        const shape1: SoftGlassShape = {
          kind: 'l-panel',
          orientation,
          armWidth: 260,
          armHeight: 38,
          innerCornerRadius: 12,
          openEdges: allOpen,
        };
        const lp1 = {
          rim: cache.getParametricRimMaskPack(baseRim(1440, 900, 0, shape1))!,
          spec: cache.getParametricSpecularMaskPack(baseSpec(1440, 900, 0, shape1))!,
          gpu: cache.getParametricGpuRefractionPack(baseGpu(1440, 900, 0, shape1))!,
          lens: cache.getParametricRimLensingPack(baseLens(1440, 900, 0, shape1))!,
        };
        expect(lp1.rim.mode).toBe('l-panel-open');
        expect(lp1.rim.tiles).toHaveLength(3);
        const encAfterLp = canvasRec.getEncodeCount();

        for (const [w, h, armW] of [
          [1440, 900, 160],
          [1920, 1080, 80],
        ] as const) {
          const shapeNext: SoftGlassShape = { ...shape1, armWidth: armW };
          const lpNext = {
            rim: cache.getParametricRimMaskPack(baseRim(w, h, 0, shapeNext))!,
            spec: cache.getParametricSpecularMaskPack(baseSpec(w, h, 0, shapeNext))!,
            gpu: cache.getParametricGpuRefractionPack(baseGpu(w, h, 0, shapeNext))!,
            lens: cache.getParametricRimLensingPack(baseLens(w, h, 0, shapeNext))!,
          };
          assertPackGroupHit(`l-panel-open ${orientation} ${w}x${h} armW=${armW}`, lp1, lpNext, encAfterLp);

          const armX = orientation.endsWith('left') ? armW : w - armW;
          const armY = orientation.startsWith('top') ? 38 : h - 38;
          assertParametricTilesPairwiseDisjoint(
            lpNext.rim.tiles,
            w,
            h,
            armX,
            armY,
            { minX: 0, minY: 0, maxX: w, maxY: h },
            `l-panel-open:${orientation}:rim`
          );

          // Active inner boundary has strong rim alpha, all 4 outer window borders have strictly 0 alpha
          const vx = orientation.endsWith('left') ? armW - 0.5 : w - armW + 0.5;
          const hy = orientation.startsWith('top') ? 38 - 0.5 : h - 38 + 0.5;
          const hx = orientation.endsWith('left') ? w * 0.6 : w * 0.4;
          expect(sampleParametricTilesAlpha(canvasRec.byUrl, lpNext.rim.tiles, w, h, armX, armY, vx, h * 0.5)).toBeGreaterThanOrEqual(
            120
          );
          expect(sampleParametricTilesAlpha(canvasRec.byUrl, lpNext.rim.tiles, w, h, armX, armY, hx, hy)).toBeGreaterThanOrEqual(
            120
          );
          for (const [ox, oy] of [
            [0.5, h * 0.5],
            [w - 0.5, h * 0.5],
            [w * 0.5, 0.5],
            [w * 0.5, h - 0.5],
          ]) {
            expect(
              sampleParametricTilesAlpha(canvasRec.byUrl, lpNext.rim.tiles, w, h, armX, armY, ox, oy),
              `l-panel-open ${orientation} outer (${ox},${oy}) === 0`
            ).toBe(0);
          }
        }
      }

      // E. 'rect-single-edge' across ALL 4 single closed edges: varying (W, H) -> 0 encodes, 1 tile, 0 outer alpha
      for (const [edge, openEdges, dims1, dims2, activePt, openPts] of [
        ['bottom', { top: true, right: true, left: true }, [1200, 46], [1920, 46], [900, 45.5], [[900, 0.5], [0.5, 20], [1919.5, 20]]],
        ['top', { bottom: true, right: true, left: true }, [1200, 46], [1920, 46], [900, 0.5], [[900, 45.5], [0.5, 20], [1919.5, 20]]],
        ['right', { top: true, bottom: true, left: true }, [260, 800], [260, 1080], [259.5, 500], [[0.5, 500], [130, 0.5], [130, 1079.5]]],
        ['left', { top: true, bottom: true, right: true }, [260, 800], [260, 1080], [0.5, 500], [[259.5, 500], [130, 0.5], [130, 1079.5]]],
      ] as const) {
        const shape: SoftGlassShape = { kind: 'rect', openEdges };
        const se1 = {
          rim: cache.getParametricRimMaskPack(baseRim(dims1[0], dims1[1], 0, shape))!,
          spec: cache.getParametricSpecularMaskPack(baseSpec(dims1[0], dims1[1], 0, shape))!,
          gpu: cache.getParametricGpuRefractionPack(baseGpu(dims1[0], dims1[1], 0, shape))!,
          lens: cache.getParametricRimLensingPack(baseLens(dims1[0], dims1[1], 0, shape))!,
        };
        expect(se1.rim.mode).toBe('rect-single-edge');
        expect(se1.rim.tiles).toHaveLength(1);
        const encAfterSe = canvasRec.getEncodeCount();
        const se2 = {
          rim: cache.getParametricRimMaskPack(baseRim(dims2[0], dims2[1], 0, shape))!,
          spec: cache.getParametricSpecularMaskPack(baseSpec(dims2[0], dims2[1], 0, shape))!,
          gpu: cache.getParametricGpuRefractionPack(baseGpu(dims2[0], dims2[1], 0, shape))!,
          lens: cache.getParametricRimLensingPack(baseLens(dims2[0], dims2[1], 0, shape))!,
        };
        assertPackGroupHit(`rect-single-edge ${edge}`, se1, se2, encAfterSe);
        expect(
          sampleParametricTilesAlpha(canvasRec.byUrl, se2.rim.tiles, dims2[0], dims2[1], 0, 0, activePt[0], activePt[1]),
          `rect-single-edge ${edge} closed edge active`
        ).toBeGreaterThanOrEqual(120);
        for (const [ox, oy] of openPts) {
          expect(
            sampleParametricTilesAlpha(canvasRec.byUrl, se2.rim.tiles, dims2[0], dims2[1], 0, 0, ox, oy),
            `rect-single-edge ${edge} open edge (${ox},${oy}) === 0`
          ).toBe(0);
        }
      }

      // F. Eligibility / fallback null returns
      const ineligible: Array<{ label: string; w: number; h: number; cr: number; shape?: SoftGlassShape }> = [
        { label: 'hollow-rect', w: 300, h: 200, cr: 20, shape: { kind: 'hollow-rect', inset: 20 } },
        {
          label: 'closed l-panel',
          w: 600,
          h: 400,
          cr: 0,
          shape: { kind: 'l-panel', orientation: 'top-left', armWidth: 160, armHeight: 46 },
        },
        { label: 'tiny <2*cap square', w: 24, h: 24, cr: 20, shape: { kind: 'rect' } },
      ];
      for (const tc of ineligible) {
        expect(cache.getParametricRimMaskPack(baseRim(tc.w, tc.h, tc.cr, tc.shape)), `${tc.label}: rim`).toBeNull();
        expect(
          cache.getParametricSpecularMaskPack(baseSpec(tc.w, tc.h, tc.cr, tc.shape)),
          `${tc.label}: spec`
        ).toBeNull();
        expect(
          cache.getParametricGpuRefractionPack(baseGpu(tc.w, tc.h, tc.cr, tc.shape)),
          `${tc.label}: gpu`
        ).toBeNull();
        expect(
          cache.getParametricRimLensingPack(baseLens(tc.w, tc.h, tc.cr, tc.shape)),
          `${tc.label}: lens`
        ).toBeNull();
      }
      // Parameter-level disable fallbacks
      expect(cache.getParametricGpuRefractionPack(baseGpu(300, 200, 20, undefined, { bevelWidth: 0 }))).toBeNull();
      expect(cache.getParametricGpuRefractionPack(baseGpu(300, 200, 20, undefined, { bevelWidth: -5 }))).toBeNull();
      expect(
        cache.getParametricGpuRefractionPack(baseGpu(300, 200, 20, undefined, { effectiveScale: 0 })),
        'effectiveScale <= 0 must return null'
      ).toBeNull();
      expect(
        cache.getParametricGpuRefractionPack(baseGpu(300, 200, 20, undefined, { effectiveScale: -10 })),
        'negative effectiveScale must return null'
      ).toBeNull();
      expect(cache.getParametricRimLensingPack(baseLens(300, 200, 20, undefined, { rimInwardShift: 0 }))).toBeNull();
      expect(cache.getParametricRimLensingPack(baseLens(300, 200, 20, undefined, { rimInwardShift: -8 }))).toBeNull();

      expect(canvasRec.getImageDataCalls()).toBe(0);
    } finally {
      cache.dispose();
    }
  });

  it('3. sanitizes malformed & non-finite inputs across all 4 SdfMapCache parametric pack builders without throwing or emitting NaN/Infinity tile rects', () => {
    canvasRec = installCanvas2DRecorder('param-fuzz');
    const cache = new SdfMapCache(document, 'data-url', 32);
    const allOpen = { top: true, right: true, bottom: true, left: true };

    try {
      const malformedCases: Array<{ label: string; w: number; h: number; cr: number; sq: number; shape?: SoftGlassShape }> = [
        { label: 'NaN dims', w: Number.NaN, h: Number.NaN, cr: 16, sq: 2 },
        { label: 'Infinity dims', w: Number.POSITIVE_INFINITY, h: 200, cr: 16, sq: 2 },
        { label: 'NaN cornerRadius', w: 300, h: 200, cr: Number.NaN, sq: 2 },
        { label: 'Infinity cornerRadius', w: 300, h: 200, cr: Number.POSITIVE_INFINITY, sq: 2 },
        { label: 'NaN squircle', w: 300, h: 200, cr: 16, sq: Number.NaN },
        {
          label: 'l-panel Infinity innerCornerRadius',
          w: 1200,
          h: 800,
          cr: 0,
          sq: 2,
          shape: {
            kind: 'l-panel',
            orientation: 'bottom-right',
            armWidth: Number.NaN,
            armHeight: -20,
            innerCornerRadius: Number.POSITIVE_INFINITY,
            openEdges: allOpen,
          },
        },
        {
          label: 'l-panel NaN innerCornerRadius',
          w: 1200,
          h: 800,
          cr: 0,
          sq: 2,
          shape: {
            kind: 'l-panel',
            orientation: 'top-left',
            armWidth: 260,
            armHeight: 46,
            innerCornerRadius: Number.NaN,
            openEdges: allOpen,
          },
        },
        {
          label: 'l-panel negative arm dims',
          w: 1200,
          h: 800,
          cr: 0,
          sq: 2,
          shape: {
            kind: 'l-panel',
            orientation: 'bottom-left',
            armWidth: -100,
            armHeight: -40,
            innerCornerRadius: -12,
            openEdges: allOpen,
          },
        },
      ];

      const collectTiles = (
        pack:
          | ParametricMaskPackResult
          | ParametricGpuRefractionPackResult
          | ParametricRimLensingPackResult
          | null
      ): ParametricMaskTileResult[] => {
        if (!pack) return [];
        if ('tiles' in pack) return pack.tiles;
        if ('shells' in pack) {
          return pack.shells.flatMap((s) => [...s.postMaskTiles, ...s.taps.flatMap((t) => t.maskTiles)]);
        }
        return pack.taps.flatMap((t) => t.maskTiles);
      };

      for (const tc of malformedCases) {
        const packs = [
          [
            'rim',
            () =>
              cache.getParametricRimMaskPack({
                width: tc.w,
                height: tc.h,
                cornerRadius: tc.cr,
                squircleExponent: tc.sq,
                rimWidth: 2.02,
                rimInnerHaloWidth: 3,
                rimDirectionalAngle: 145,
                rimDirectionalBias: 1,
                shape: tc.shape,
              }),
          ],
          [
            'spec',
            () =>
              cache.getParametricSpecularMaskPack({
                width: tc.w,
                height: tc.h,
                cornerRadius: tc.cr,
                squircleExponent: tc.sq,
                rimWidth: 2.02,
                rimDirectionalAngle: 145,
                rimDirectionalBias: 1,
                shape: tc.shape,
              }),
          ],
          [
            'gpu',
            () =>
              cache.getParametricGpuRefractionPack({
                width: tc.w,
                height: tc.h,
                guardPad: 24,
                cornerRadius: tc.cr,
                squircleExponent: tc.sq,
                bevelWidth: 24,
                effectiveScale: 100,
                chromaticDispersion: 4.5,
                shape: tc.shape,
              }),
          ],
          [
            'lens',
            () =>
              cache.getParametricRimLensingPack({
                width: tc.w,
                height: tc.h,
                cornerRadius: tc.cr,
                squircleExponent: tc.sq,
                rimInwardShift: 125,
                rimLensingBlur: 32,
                shape: tc.shape,
              }),
          ],
        ] as const;

        for (const [kind, invoke] of packs) {
          let result:
            | ParametricMaskPackResult
            | ParametricGpuRefractionPackResult
            | ParametricRimLensingPackResult
            | null = null;
          expect(() => {
            result = invoke();
          }, `${tc.label} [${kind}] must not throw`).not.toThrow();

          for (const tile of collectTiles(result)) {
            const resolved = resolveParametricRect(tile.spec, 1200, 800, 260, 46);
            expect(
              Number.isFinite(resolved.x) &&
                Number.isFinite(resolved.y) &&
                Number.isFinite(resolved.width) &&
                Number.isFinite(resolved.height),
              `${tc.label} [${kind}] emitted non-finite rect: ${JSON.stringify(resolved)}`
            ).toBe(true);
          }
        }
      }
      expect(canvasRec.getImageDataCalls()).toBe(0);
    } finally {
      cache.dispose();
    }
  });

  it('4. tracks and revokes 100% of parametric pack Object URLs in blob-url mode across LRU eviction and dispose()', () => {
    canvasRec = installCanvas2DRecorder('param-blob');
    blobTracker = installBlobUrlTracker();
    const cache = new SdfMapCache(document, 'blob-url', 4);

    try {
      const rimUrlSets: string[][] = [];
      const specUrlSets: string[][] = [];
      const gpuUrlSets: string[][] = [];
      const lensUrlSets: string[][] = [];

      for (let i = 0; i < 12; i += 1) {
        const cr = 8 + i * 2;
        const rim = cache.getParametricRimMaskPack({
          width: 300,
          height: 220,
          cornerRadius: cr,
          squircleExponent: 2.0,
          rimWidth: 2.02,
          rimInnerHaloWidth: 3,
          rimDirectionalAngle: 145,
          rimDirectionalBias: 1,
        })!;
        const spec = cache.getParametricSpecularMaskPack({
          width: 300,
          height: 220,
          cornerRadius: cr,
          squircleExponent: 2.0,
          rimWidth: 2.02,
          rimDirectionalAngle: 145,
          rimDirectionalBias: 1,
        })!;
        const gpu = cache.getParametricGpuRefractionPack({
          width: 300,
          height: 220,
          guardPad: 24,
          cornerRadius: cr,
          squircleExponent: 2.0,
          bevelWidth: 24,
          effectiveScale: 120,
          chromaticDispersion: 4.5,
        })!;
        const lens = cache.getParametricRimLensingPack({
          width: 300,
          height: 220,
          cornerRadius: cr,
          squircleExponent: 2.0,
          rimInwardShift: 125,
          rimLensingBlur: 32,
        })!;

        const rUrls = rim.tiles.map((t) => t.url);
        const sUrls = spec.tiles.map((t) => t.url);
        const gUrls = gpu.shells.flatMap((s) => [
          ...s.postMaskTiles.map((t) => t.url),
          ...s.taps.flatMap((tp) => tp.maskTiles.map((m) => m.url)),
        ]);
        const lUrls = lens.taps.flatMap((tp) => tp.maskTiles.map((m) => m.url));
        for (const u of [...rUrls, ...sUrls, ...gUrls, ...lUrls]) {
          expect(u.startsWith('blob:')).toBe(true);
        }
        rimUrlSets.push(rUrls);
        specUrlSets.push(sUrls);
        gpuUrlSets.push(gUrls);
        lensUrlSets.push(lUrls);
      }

      const stats = cache.getStats();
      expect(stats.entries).toBeGreaterThan(0);
      expect(stats.activeObjectUrls).toBeGreaterThan(0);
      expect(stats.activeObjectUrls).toBe(blobTracker.active.size);

      // Earliest inserted entries were evicted via LRU and ALL their blob URLs revoked; newest remain active
      for (const batch of [rimUrlSets[0], specUrlSets[0], gpuUrlSets[0], lensUrlSets[0]]) {
        for (const u of batch) {
          expect(blobTracker.active.has(u), `evicted blob URL ${u} leaked`).toBe(false);
        }
      }
      for (const batch of [rimUrlSets[11], specUrlSets[11], gpuUrlSets[11], lensUrlSets[11]]) {
        for (const u of batch) {
          expect(blobTracker.active.has(u), `retained blob URL ${u} prematurely revoked`).toBe(true);
        }
      }
      expect(blobTracker.doubleRevokes).toEqual([]);
      expect(blobTracker.unknownRevokes).toEqual([]);

      cache.dispose();
      expect(cache.getStats()).toEqual({ entries: 0, activeObjectUrls: 0 });
      expect(blobTracker.active.size).toBe(0);
      expect(blobTracker.doubleRevokes).toEqual([]);
      expect(blobTracker.unknownRevokes).toEqual([]);
    } finally {
      cache.dispose();
    }
  });

  it('5. mutates full Soft Glass parametric <filter> in-place with 0 PNG encodes, identical filterId & DOM node, synchronous ResizeObserver execution before rAF, zero proxy elements, and exact differential parity with freshly built filters', () => {
    canvasRec = installCanvas2DRecorder('param-inplace');
    const engine = createSoftGlassEngine(document, { sdfMapMode: 'data-url' });
    const oracleEngine = createSoftGlassEngine(document, { sdfMapMode: 'data-url' });

    try {
      // 5a. Eligibility matrix: parametricActive === true vs false
      const hollowEl = document.createElement('div');
      mockRect(hollowEl, { top: 0, left: 0, width: 320, height: 220 });
      const tinyEl = document.createElement('div');
      mockRect(tinyEl, { top: 0, left: 0, width: 20, height: 20 });
      const dispEl = document.createElement('div');
      mockRect(dispEl, { top: 0, left: 0, width: 320, height: 220 });
      document.body.append(hollowEl, tinyEl, dispEl);

      const hHollow = engine.attachSurface(hollowEl, {
        shape: { kind: 'hollow-rect', inset: 20 },
        params: { cornerRadius: 20, squircleExponent: 2.0 },
        viewportCulling: false,
      });
      const hTiny = engine.attachSurface(tinyEl, {
        params: { cornerRadius: 20, squircleExponent: 2.0 },
        viewportCulling: false,
      });
      const hDisp = engine.attachSurface(dispEl, {
        refractionMode: 'displacement',
        params: { cornerRadius: 20, squircleExponent: 2.0 },
        viewportCulling: false,
      });
      expect(hHollow.getDiagnostics().parametricActive).toBe(false);
      expect(hTiny.getDiagnostics().parametricActive).toBe(false);
      expect(hDisp.getDiagnostics().parametricActive).toBe(false);
      hHollow.dispose();
      hTiny.dispose();
      hDisp.dispose();

      // 5b. Synchronous ResizeObserver in-place mutation BEFORE requestAnimationFrame fires!
      const roEl = document.createElement('div');
      mockRect(roEl, { top: 40, left: 40, width: 320, height: 220 });
      document.body.appendChild(roEl);
      const hRo = engine.attachSurface(roEl, {
        preset: 'ide-dark-card',
        params: { squircleExponent: 2.0 },
        viewportCulling: false,
      });
      expect(hRo.getDiagnostics().parametricActive).toBe(true);
      const roFilterId = hRo.getDiagnostics().filterId;
      const roFilterNode = document.getElementById(roFilterId)!;
      expect(roFilterNode).not.toBeNull();
      // Verify full Soft Glass optical branches intact
      expect(roFilterNode.getAttribute('filterUnits')).toBe('userSpaceOnUse');
      expect(roFilterNode.querySelector('[result="gpm_1"]')).not.toBeNull();
      expect(roFilterNode.querySelector('[result="b_rim_mask"]')).not.toBeNull();
      expect(roFilterNode.querySelector('[result="b_spec_mask"]')).not.toBeNull();
      expect(roFilterNode.querySelector('[result="d_noise_tile"]')).not.toBeNull();
      expect(
        Array.from(roFilterNode.querySelectorAll('feGaussianBlur')).some(
          (b) => Number(b.getAttribute('stdDeviation')) >= 100
        ),
        'ambient scatter blur 140 intact'
      ).toBe(true);

      const encodesBeforeRo = canvasRec.getEncodeCount();
      const defsCountBeforeRo = document.querySelectorAll('svg[data-apogee-owned="1"] defs > filter').length;
      const prevFilterHeight = Number(roFilterNode.getAttribute('height'));

      // Fire ResizeObserver WITHOUT flushing rAF -> MUST update synchronously on the same turn!
      mockRect(roEl, { top: 40, left: 40, width: 380, height: 290 });
      ro!.trigger(roEl, { borderBoxWidth: 380, borderBoxHeight: 290 });

      expect(canvasRec.getEncodeCount(), '0 PNG encodes on synchronous RO parametric resize').toBe(encodesBeforeRo);
      expect(hRo.getDiagnostics().parametricActive).toBe(true);
      expect(hRo.getDiagnostics().width).toBe(380);
      expect(hRo.getDiagnostics().height).toBe(290);
      expect(hRo.getDiagnostics().filterId).toBe(roFilterId);
      expect(document.getElementById(roFilterId)).toBe(roFilterNode);
      expect(Number(roFilterNode.getAttribute('height'))).toBeGreaterThan(prevFilterHeight);
      expect(document.querySelectorAll('svg[data-apogee-owned="1"] defs > filter')).toHaveLength(defsCountBeforeRo);
      assertZeroLegacyProxyMarkers(document, 'synchronous RO resize');
      assertValidSvgFilterGraph(roFilterNode, 'synchronous-RO-mutated');
      hRo.dispose();

      // 5c. Differential Oracle: in-place mutated <filter> === freshly built <filter> across all 5 layout modes,
      //     all 4 l-panel orientations, all 4 single-edge sides, mid-bucket scale variation, and optional branches!
      const allOpen = { top: true, right: true, bottom: true, left: true };
      const oracleCases: Array<{
        label: string;
        w1: number;
        h1: number;
        shape1: SoftGlassShape;
        w2: number;
        h2: number;
        shape2: SoftGlassShape;
        params?: Partial<typeof SOFT_GLASS_BASE_OPTICS & { cornerRadius: number; squircleExponent: number }>;
        disableDisplacement?: boolean;
        disableRim?: boolean;
      }> = [
        { label: 'rect-2d grow', w1: 320, h1: 220, shape1: { kind: 'rect' }, w2: 540, h2: 380, shape2: { kind: 'rect' }, params: { cornerRadius: 20, squircleExponent: 2.0 } },
        { label: 'rect-2d shrink', w1: 540, h1: 380, shape1: { kind: 'rect' }, w2: 260, h2: 210, shape2: { kind: 'rect' }, params: { cornerRadius: 20, squircleExponent: 2.0 } },
        { label: 'rect-2d mid-bucket scale shift (132->160)', w1: 960, h1: 132, shape1: { kind: 'rect' }, w2: 960, h2: 160, shape2: { kind: 'rect' }, params: { cornerRadius: 20, squircleExponent: 2.0 } },
        { label: 'rect-1d-x grow', w1: 320, h1: 40, shape1: { kind: 'rect' }, w2: 780, h2: 40, shape2: { kind: 'rect' }, params: { cornerRadius: 20, squircleExponent: 2.0 } },
        { label: 'rect-1d-y grow', w1: 40, h1: 320, shape1: { kind: 'rect' }, w2: 40, h2: 780, shape2: { kind: 'rect' }, params: { cornerRadius: 20, squircleExponent: 2.0 } },
        ...(['top-left', 'top-right', 'bottom-left', 'bottom-right'] as SoftGlassLPanelOrientation[]).map((orientation) => ({
          label: `l-panel-open ${orientation}`,
          w1: 1440,
          h1: 900,
          shape1: { kind: 'l-panel' as const, orientation, armWidth: 300, armHeight: 46, innerCornerRadius: 12, openEdges: allOpen },
          w2: 1920,
          h2: 1080,
          shape2: { kind: 'l-panel' as const, orientation, armWidth: 160, armHeight: 46, innerCornerRadius: 12, openEdges: allOpen },
          params: { cornerRadius: 0, squircleExponent: 2.0 },
        })),
        ...([
          ['bottom', { top: true, right: true, left: true }],
          ['top', { bottom: true, right: true, left: true }],
          ['right', { top: true, bottom: true, left: true }],
          ['left', { top: true, bottom: true, right: true }],
        ] as const).map(([edge, openEdges]) => ({
          label: `rect-single-edge ${edge}`,
          w1: edge === 'top' || edge === 'bottom' ? 1200 : 260,
          h1: edge === 'top' || edge === 'bottom' ? 46 : 800,
          shape1: { kind: 'rect' as const, openEdges },
          w2: edge === 'top' || edge === 'bottom' ? 1920 : 180,
          h2: edge === 'top' || edge === 'bottom' ? 46 : 1080,
          shape2: { kind: 'rect' as const, openEdges },
          params: { cornerRadius: 0, squircleExponent: 2.0 },
        })),
        { label: 'spatial bloom branch', w1: 320, h1: 220, shape1: { kind: 'rect' }, w2: 480, h2: 300, shape2: { kind: 'rect' }, params: { cornerRadius: 20, squircleExponent: 2.0, bloomRadius: 12, bloomStrength: 0.4 } },
        { label: 'disableDisplacement branch', w1: 320, h1: 220, shape1: { kind: 'rect' }, w2: 480, h2: 300, shape2: { kind: 'rect' }, params: { cornerRadius: 20, squircleExponent: 2.0 }, disableDisplacement: true },
        { label: 'disableRim branch', w1: 320, h1: 220, shape1: { kind: 'rect' }, w2: 480, h2: 300, shape2: { kind: 'rect' }, params: { cornerRadius: 20, squircleExponent: 2.0 }, disableRim: true },
      ];

      for (const tc of oracleCases) {
        const elMut = document.createElement('div');
        const elFresh = document.createElement('div');
        mockRect(elMut, { top: 0, left: 0, width: tc.w1, height: tc.h1 });
        mockRect(elFresh, { top: 0, left: 0, width: tc.w2, height: tc.h2 });
        document.body.append(elMut, elFresh);

        const hMut = engine.attachSurface(elMut, {
          shape: tc.shape1,
          params: tc.params,
          disableDisplacement: tc.disableDisplacement,
          disableRim: tc.disableRim,
          skipFilterSdfClip: true,
          viewportCulling: false,
        });
        expect(hMut.getDiagnostics().parametricActive, `${tc.label}: parametricActive`).toBe(true);
        const origId = hMut.getDiagnostics().filterId;
        const origNode = document.getElementById(origId)!;
        const encBefore = canvasRec.getEncodeCount();

        mockRect(elMut, { top: 0, left: 0, width: tc.w2, height: tc.h2 });
        hMut.updateGeometry({ width: tc.w2, height: tc.h2, shape: tc.shape2 });

        expect(canvasRec.getEncodeCount(), `${tc.label}: 0 PNG encodes on in-place update`).toBe(encBefore);
        expect(hMut.getDiagnostics().filterId, `${tc.label}: identical filterId`).toBe(origId);
        expect(document.getElementById(origId), `${tc.label}: identical DOM node`).toBe(origNode);

        const hFresh = oracleEngine.attachSurface(elFresh, {
          shape: tc.shape2,
          params: tc.params,
          disableDisplacement: tc.disableDisplacement,
          disableRim: tc.disableRim,
          skipFilterSdfClip: true,
          viewportCulling: false,
        });
        const freshNode = document.getElementById(hFresh.getDiagnostics().filterId)!;
        assertValidSvgFilterGraph(origNode, tc.label);
        assertFilterGeometryMatchesOracle(origNode, freshNode, tc.label);

        hMut.dispose();
        hFresh.dispose();
      }
      assertZeroLegacyProxyMarkers(document, 'oracle suite');
      expect(canvasRec.getImageDataCalls()).toBe(0);
    } finally {
      engine.dispose();
      oracleEngine.dispose();
    }
  });

  it('6. enforces copy-on-mutate pooling isolation (refCount > 1), old-key isolation, and collision-proof live re-keying with zero orphaned <filter> nodes', () => {
    canvasRec = installCanvas2DRecorder('param-pool');
    const engine = createSoftGlassEngine(document, { sdfMapMode: 'data-url' });

    try {
      // 6a. Copy-on-mutate when two surfaces share a pooled <filter> (refCount === 2)
      const sA = document.createElement('div');
      const sB = document.createElement('div');
      mockRect(sA, { top: 20, left: 20, width: 320, height: 220 });
      mockRect(sB, { top: 260, left: 20, width: 320, height: 220 });
      document.body.append(sA, sB);

      const hA = engine.attachSurface(sA, {
        preset: 'ide-dark-card',
        params: { squircleExponent: 2.0 },
        viewportCulling: false,
      });
      const hB = engine.attachSurface(sB, {
        preset: 'ide-dark-card',
        params: { squircleExponent: 2.0 },
        viewportCulling: false,
      });

      const sharedId = hA.getDiagnostics().filterId;
      expect(hB.getDiagnostics().filterId).toBe(sharedId);
      expect(hA.getDiagnostics().sharedFilterRefCount).toBe(2);
      expect(hB.getDiagnostics().sharedFilterRefCount).toBe(2);
      const sharedNode = document.getElementById(sharedId)!;
      const snapB = snapshotFilterGeometry(sharedNode);

      // Resize A -> allocates isolated filter for A with 0 PNG encodes; B's filter completely untouched!
      const encBeforeFork = canvasRec.getEncodeCount();
      mockRect(sA, { top: 20, left: 20, width: 420, height: 280 });
      hA.updateGeometry({ width: 420, height: 280 });

      expect(canvasRec.getEncodeCount(), 'copy-on-mutate fork uses cached parametric packs (0 encodes)').toBe(
        encBeforeFork
      );
      const ownedAId = hA.getDiagnostics().filterId;
      expect(ownedAId).not.toBe(sharedId);
      expect(hB.getDiagnostics().filterId).toBe(sharedId);
      expect(hA.getDiagnostics().sharedFilterRefCount).toBe(1);
      expect(hB.getDiagnostics().sharedFilterRefCount).toBe(1);
      expect(snapshotFilterGeometry(sharedNode)).toEqual(snapB);

      // Subsequent resize of A mutates A's owned filter in-place (sameFilterId, same DOM node, 0 encodes)
      const ownedANode = document.getElementById(ownedAId)!;
      mockRect(sA, { top: 20, left: 20, width: 480, height: 310 });
      hA.updateGeometry({ width: 480, height: 310 });
      expect(canvasRec.getEncodeCount()).toBe(encBeforeFork);
      expect(hA.getDiagnostics().filterId).toBe(ownedAId);
      expect(document.getElementById(ownedAId)).toBe(ownedANode);
      expect(snapshotFilterGeometry(sharedNode)).toEqual(snapB);

      // Old-key isolation: new surface attaching at A's intermediate size (420x280) MUST NOT share A's 480x310 filter;
      // new surface attaching at A's current size (480x310) shares A's filter cleanly.
      const sOld = document.createElement('div');
      const sNew = document.createElement('div');
      mockRect(sOld, { top: 500, left: 20, width: 420, height: 280 });
      mockRect(sNew, { top: 500, left: 460, width: 480, height: 310 });
      document.body.append(sOld, sNew);
      const hOld = engine.attachSurface(sOld, {
        preset: 'ide-dark-card',
        params: { squircleExponent: 2.0 },
        viewportCulling: false,
      });
      const hNew = engine.attachSurface(sNew, {
        preset: 'ide-dark-card',
        params: { squircleExponent: 2.0 },
        viewportCulling: false,
      });
      expect(hOld.getDiagnostics().filterId).not.toBe(ownedAId);
      expect(hNew.getDiagnostics().filterId).toBe(ownedAId);
      expect(hA.getDiagnostics().sharedFilterRefCount).toBe(2);

      hA.dispose();
      hB.dispose();
      hOld.dispose();
      hNew.dispose();
      expect(engine.getFilterPoolStats().uniqueFilters).toBe(0);
      expect(document.querySelectorAll('svg[data-apogee-owned="1"] defs > filter')).toHaveLength(0);

      // 6b. Collision-proof live re-keying: A (320x440) resizes in-place onto B's active key (320x310),
      //     plus double collision with C (320x480) -> all active filters counted & disposed with 0 orphans!
      const cA = document.createElement('div');
      const cB = document.createElement('div');
      const cC = document.createElement('div');
      mockRect(cA, { top: 0, left: 0, width: 320, height: 440 });
      mockRect(cB, { top: 0, left: 340, width: 320, height: 310 });
      mockRect(cC, { top: 0, left: 680, width: 320, height: 480 });
      document.body.append(cA, cB, cC);

      const hCA = engine.attachSurface(cA, {
        preset: 'ide-dark-card',
        params: { squircleExponent: 2.0 },
        viewportCulling: false,
      });
      const hCB = engine.attachSurface(cB, {
        preset: 'ide-dark-card',
        params: { squircleExponent: 2.0 },
        viewportCulling: false,
      });
      const hCC = engine.attachSurface(cC, {
        preset: 'ide-dark-card',
        params: { squircleExponent: 2.0 },
        viewportCulling: false,
      });
      const idCA = hCA.getDiagnostics().filterId;
      const idCB = hCB.getDiagnostics().filterId;
      const idCC = hCC.getDiagnostics().filterId;
      const encBeforeCollide = canvasRec.getEncodeCount();

      // Collide A into B's exact size (320x310)
      mockRect(cA, { top: 0, left: 0, width: 320, height: 310 });
      hCA.updateGeometry({ width: 320, height: 310 });
      expect(canvasRec.getEncodeCount()).toBe(encBeforeCollide);
      expect(hCA.getDiagnostics().filterId).toBe(idCA);
      expect(hCB.getDiagnostics().filterId).toBe(idCB);
      expect(document.getElementById(idCA)).not.toBeNull();
      expect(document.getElementById(idCB)).not.toBeNull();
      expect(engine.getFilterPoolStats().uniqueFilters).toBe(3);
      expect(document.querySelectorAll('svg[data-apogee-owned="1"] defs > filter')).toHaveLength(3);

      // Collide C into B's exact size (320x310) as well (double collision!)
      mockRect(cC, { top: 0, left: 680, width: 320, height: 310 });
      hCC.updateGeometry({ width: 320, height: 310 });
      expect(hCC.getDiagnostics().filterId).toBe(idCC);
      expect(engine.getFilterPoolStats().uniqueFilters).toBe(3);
      expect(document.querySelectorAll('svg[data-apogee-owned="1"] defs > filter')).toHaveLength(3);

      // Dispose A (unpooled) -> cleans up idCA immediately, leaves B & C intact (uniqueFilters === 2)
      hCA.dispose();
      expect(document.getElementById(idCA)).toBeNull();
      expect(document.getElementById(idCB)).not.toBeNull();
      expect(document.getElementById(idCC)).not.toBeNull();
      expect(engine.getFilterPoolStats().uniqueFilters).toBe(2);
      expect(document.querySelectorAll('svg[data-apogee-owned="1"] defs > filter')).toHaveLength(2);

      // Mutate C's params while unpooled -> old unpooled idCC MUST be detached with zero orphans!
      hCC.updateParams({ blurRadius: 22 });
      expect(document.getElementById(idCC)).toBeNull();
      expect(engine.getFilterPoolStats().uniqueFilters).toBe(2);
      expect(document.querySelectorAll('svg[data-apogee-owned="1"] defs > filter')).toHaveLength(2);

      // Dispose B and C -> zero filters anywhere in <defs>
      hCB.dispose();
      expect(document.getElementById(idCB)).toBeNull();
      expect(engine.getFilterPoolStats().uniqueFilters).toBe(1);
      hCC.dispose();
      expect(engine.getFilterPoolStats().uniqueFilters).toBe(0);
      expect(document.querySelectorAll('svg[data-apogee-owned="1"] defs > filter')).toHaveLength(0);
    } finally {
      engine.dispose();
    }
  });

  it('7. handles threshold crossing, mode switching, ShadowRoot per-TreeScope isolation & migration, viewport culling O(1) short-circuit, and zero-residue teardown', () => {
    canvasRec = installCanvas2DRecorder('param-lifecycle');
    const engine = createSoftGlassEngine(document, { sdfMapMode: 'data-url' });

    try {
      // 7a. Prompt Composer crossing wedge/shell thresholds (96 -> 150 -> 96 -> 150): repeat hits cache with 0 encodes
      const compEl = document.createElement('div');
      compEl.style.borderRadius = '20px';
      mockRect(compEl, { top: 700, left: 240, width: 960, height: 96 });
      document.body.appendChild(compEl);
      const hComp = engine.attachSurface(compEl, {
        params: { cornerRadius: 20, squircleExponent: 2.0 },
        viewportCulling: false,
      });
      expect(hComp.getDiagnostics().parametricActive).toBe(true);

      mockRect(compEl, { top: 650, left: 240, width: 960, height: 150 });
      hComp.updateGeometry({ width: 960, height: 150 });
      expect(hComp.getDiagnostics().parametricActive).toBe(true);
      const encAfterWarmCycle = canvasRec.getEncodeCount();

      // Repeat 150 -> 96 -> 150 cycle -> 0 new PNG encodes!
      mockRect(compEl, { top: 700, left: 240, width: 960, height: 96 });
      hComp.updateGeometry({ width: 960, height: 96 });
      mockRect(compEl, { top: 650, left: 240, width: 960, height: 150 });
      hComp.updateGeometry({ width: 960, height: 150 });
      expect(canvasRec.getEncodeCount(), 'repeat threshold cycle must hit cached packs (0 encodes)').toBe(
        encAfterWarmCycle
      );

      // 7b. l-panel-open <-> rect-single-edge collapse/reopen cycle -> 0 encodes on repeat
      const regEl = document.createElement('div');
      mockRect(regEl, { top: 0, left: 0, width: 1440, height: 900 });
      document.body.appendChild(regEl);
      const openL: SoftGlassShape = {
        kind: 'l-panel',
        orientation: 'top-left',
        armWidth: 260,
        armHeight: 46,
        innerCornerRadius: 12,
        openEdges: { top: true, right: true, bottom: true, left: true },
      };
      const topbarRect: SoftGlassShape = {
        kind: 'rect',
        openEdges: { top: true, right: true, left: true },
      };
      const hReg = engine.attachSurface(regEl, {
        shape: openL,
        params: { cornerRadius: 0, squircleExponent: 2.0 },
        skipFilterSdfClip: true,
        viewportCulling: false,
      });
      expect(hReg.getDiagnostics().parametricActive).toBe(true);
      const idL0 = hReg.getDiagnostics().filterId;
      const encL0 = canvasRec.getEncodeCount();

      // Slide armWidth continuously -> 0 encodes, identical filterId
      for (const aw of [220, 160, 100, 60]) {
        hReg.updateGeometry({ width: 1440, height: 900, shape: { ...openL, armWidth: aw } });
        expect(canvasRec.getEncodeCount()).toBe(encL0);
        expect(hReg.getDiagnostics().filterId).toBe(idL0);
      }
      // Collapse to topbar rect-single-edge
      mockRect(regEl, { top: 0, left: 0, width: 1440, height: 46 });
      hReg.updateGeometry({ width: 1440, height: 46, shape: topbarRect });
      expect(hReg.getDiagnostics().parametricActive).toBe(true);
      const encAfterCollapse = canvasRec.getEncodeCount();
      // Reopen & re-collapse -> 0 new encodes!
      mockRect(regEl, { top: 0, left: 0, width: 1440, height: 900 });
      hReg.updateGeometry({ width: 1440, height: 900, shape: openL });
      expect(hReg.getDiagnostics().parametricActive).toBe(true);
      mockRect(regEl, { top: 0, left: 0, width: 1440, height: 46 });
      hReg.updateGeometry({ width: 1440, height: 46, shape: topbarRect });
      expect(canvasRec.getEncodeCount(), 'repeat l-panel <-> topbar toggle must hit cached packs').toBe(
        encAfterCollapse
      );

      // 7c. ShadowRoot isolation + in-place parametric resize + Light->ShadowRoot migration + zero-residue cleanup
      const srHost = document.createElement('div');
      const sr = srHost.attachShadow({ mode: 'open' });
      const srCard = document.createElement('div');
      srCard.style.borderRadius = '16px';
      mockRect(srCard, { top: 40, left: 1000, width: 340, height: 260 });
      sr.appendChild(srCard);
      document.body.appendChild(srHost);

      const hSr = engine.attachSurface(srCard, {
        params: { cornerRadius: 16, squircleExponent: 2.0 },
        viewportCulling: false,
      });
      expect(hSr.getDiagnostics().parametricActive).toBe(true);
      const srId0 = hSr.getDiagnostics().filterId;
      const srNode0 = sr.getElementById(srId0)!;
      expect(srNode0).not.toBeNull();
      expect(document.getElementById(srId0)).toBeNull();

      const encBeforeSrResize = canvasRec.getEncodeCount();
      mockRect(srCard, { top: 40, left: 1000, width: 380, height: 340 });
      ro!.trigger(srCard, { borderBoxWidth: 380, borderBoxHeight: 340 });
      expect(canvasRec.getEncodeCount()).toBe(encBeforeSrResize);
      expect(hSr.getDiagnostics().filterId).toBe(srId0);
      expect(sr.getElementById(srId0)).toBe(srNode0);
      assertZeroLegacyProxyMarkers(sr, 'ShadowRoot parametric resize');

      hSr.dispose();
      expect(sr.querySelectorAll('svg[data-apogee-owned="1"]')).toHaveLength(0);
      expect(srCard.style.borderRadius).toBe('16px');
      expect(srCard.style.backdropFilter).toBe('');

      // 7d. Offscreen viewport culling O(1) short-circuit on parametric surface
      const cullEl = document.createElement('div');
      mockRect(cullEl, { top: 2000, left: 40, width: 320, height: 220 });
      document.body.appendChild(cullEl);
      const hCull = engine.attachSurface(cullEl, {
        params: { cornerRadius: 20, squircleExponent: 2.0 },
        viewportCulling: true,
      });
      io!.setIntersecting(cullEl, false);
      expect(hCull.getDiagnostics().culledByViewport).toBe(true);
      const encCulled = canvasRec.getEncodeCount();
      const rebuildsCulled = hCull.getDiagnostics().rebuildCount;
      mockRect(cullEl, { top: 2000, left: 40, width: 420, height: 280 });
      ro!.trigger(cullEl, { borderBoxWidth: 420, borderBoxHeight: 280 });
      expect(canvasRec.getEncodeCount()).toBe(encCulled);
      expect(hCull.getDiagnostics().rebuildCount).toBe(rebuildsCulled);
      expect(['', 'none']).toContain(cullEl.style.backdropFilter);

      io!.setIntersecting(cullEl, true);
      expect(hCull.getDiagnostics().culledByViewport).toBe(false);
      expect(hCull.getDiagnostics().parametricActive).toBe(true);
      expect(hCull.getDiagnostics().width).toBe(420);
      expect(hCull.getDiagnostics().height).toBe(280);

      // 7e. Full engine dispose() leaves 0 residue and restores inline styles
      engine.dispose();
      expect(document.querySelectorAll('svg[data-apogee-owned="1"]')).toHaveLength(0);
      expect(document.querySelectorAll('filter')).toHaveLength(0);
      expect(document.querySelectorAll('canvas')).toHaveLength(0);
      expect(sr.querySelectorAll('svg[data-apogee-owned="1"]')).toHaveLength(0);
      expect(compEl.style.borderRadius).toBe('20px');
      expect(compEl.style.backdropFilter).toBe('');
      expect(regEl.style.clipPath).toBe('');
      expect(engine.getSurfaceCount()).toBe(0);
    } finally {
      engine.dispose();
    }
  });

  it('8. anchors GlassPointLightEngine local-underlay & root-underlay canvases directly after glass plates with zero proxy siblings across live parametric resize', () => {
    gfx = installUnderlayGraphicsMock({ allowWebGL2: true });

    const regionA = document.createElement('div');
    regionA.id = 'apogee-region-a-glass';
    mockRect(regionA, { top: 0, left: 0, width: 1440, height: 900 });

    const rootApp = document.createElement('div');
    rootApp.id = 'root';

    const cardHost = document.createElement('div');
    const plate = document.createElement('div');
    plate.setAttribute('data-apogee-glass-plate', '1');
    const content = document.createElement('div');
    content.className = 'card-content';
    mockRect(plate, { top: 200, left: 360, width: 420, height: 240 });
    cardHost.append(plate, content);
    rootApp.appendChild(cardHost);

    document.body.append(regionA, rootApp);

    const engine = createSoftGlassEngine(document, { sdfMapMode: 'data-url' });
    try {
      const openL: SoftGlassShape = {
        kind: 'l-panel',
        orientation: 'top-left',
        armWidth: 260,
        armHeight: 46,
        innerCornerRadius: 12,
        openEdges: { top: true, right: true, bottom: true, left: true },
      };
      const hRegionA = engine.attachSurface(regionA, {
        shape: openL,
        params: { cornerRadius: 0, squircleExponent: 2.0 },
        skipFilterSdfClip: true,
        pointLightLayer: 'root-underlay',
        viewportCulling: false,
      });
      const hPlate = engine.attachSurface(plate, {
        params: { cornerRadius: 20, squircleExponent: 2.0 },
        pointLightLayer: 'local-underlay',
        viewportCulling: false,
      });
      expect(hRegionA.getDiagnostics().parametricActive).toBe(true);
      expect(hPlate.getDiagnostics().parametricActive).toBe(true);

      // Illuminate both surfaces so root-underlay & local-underlay canvases mount
      engine.setPointLightCursor(380, 220, true, true);
      const rootOverlay = document.querySelector<HTMLCanvasElement>('.sg-point-light-root-overlay')!;
      const localCanvas = cardHost.querySelector<HTMLCanvasElement>(':scope > .sg-point-light-local')!;
      expect(rootOverlay).not.toBeNull();
      expect(localCanvas).not.toBeNull();
      expect(rootOverlay.previousSibling).toBe(regionA);
      expect(localCanvas.previousSibling).toBe(plate);
      expect(Array.from(cardHost.children)).toEqual([plate, localCanvas, content]);

      // Continuously resize both surfaces -> canvases remain directly anchored with ZERO proxy siblings!
      for (const [armW, cardH] of [
        [220, 280],
        [180, 320],
        [140, 360],
      ] as const) {
        hRegionA.updateGeometry({ width: 1440, height: 900, shape: { ...openL, armWidth: armW } });
        mockRect(plate, { top: 200, left: 360, width: 420, height: cardH });
        ro!.trigger(plate, { borderBoxWidth: 420, borderBoxHeight: cardH });
        engine.setPointLightCursor(380, 240, true, true);

        expect(rootOverlay.previousSibling, `armW=${armW}: rootOverlay directly after regionA`).toBe(regionA);
        expect(localCanvas.previousSibling, `cardH=${cardH}: localCanvas directly after plate`).toBe(plate);
        expect(Array.from(cardHost.children)).toEqual([plate, localCanvas, content]);
        assertZeroLegacyProxyMarkers(document, `direct-anchor armW=${armW} cardH=${cardH}`);
      }
    } finally {
      engine.dispose();
    }
    expect(document.querySelectorAll('canvas')).toHaveLength(0);
    expect(document.querySelectorAll('svg[data-apogee-owned="1"]')).toHaveLength(0);
  });
});

describe('Adversarial: Unified Priority ResizeObserver Hub, Frame-0 Zero-Teleport & Stale pendingResize Cancellation', () => {
  let ro: ControlledResizeObserverHarness | null = null;
  let io: ControlledIntersectionObserverHarness | null = null;
  let raf: ManualRafHarness | null = null;
  let waapi: WaapiMockHarness | null = null;
  let canvasRec: Canvas2DRecorder | null = null;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    setViewportSize(1440, 900);
    ro = installControlledResizeObserver();
    io = installControlledIntersectionObserver();
    raf = installSoftGlassManualRaf();
    waapi = installWaapiMock();
  });

  afterEach(() => {
    vi.useRealTimers();
    while (getSharedSoftGlassRefCount(document) > 0) {
      releaseSharedSoftGlassEngine(document);
    }
    clearSoftGlassModuleCaches();
    canvasRec?.restore();
    canvasRec = null;
    waapi?.restore();
    waapi = null;
    raf?.restore();
    raf = null;
    io?.restore();
    io = null;
    ro?.restore();
    ro = null;
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  function countGpuShellNodes(filterEl: Element): number {
    return Array.from(filterEl.querySelectorAll('[result^="gpm_"]')).filter((node) =>
      /^gpm_\d+$/.test(node.getAttribute('result') ?? '')
    ).length;
  }

  function getFilterBoxHeight(filterEl: Element): number {
    const y = Number(filterEl.getAttribute('y') ?? 0);
    const h = Number(filterEl.getAttribute('height') ?? 0);
    return Math.round((h + 2 * y) * 100) / 100;
  }

  function getFilterBoxWidth(filterEl: Element): number {
    const x = Number(filterEl.getAttribute('x') ?? 0);
    const w = Number(filterEl.getAttribute('width') ?? 0);
    return Math.round((w + 2 * x) * 100) / 100;
  }

  it('1. enforces a single per-Document priority ResizeObserver hub across SvgGlassFilterEngine and SmoothHeight regardless of registration order, same-element overlap, or teardown order', () => {
    canvasRec = installCanvas2DRecorder('unified-ro-hub');

    // 1a. Glass-first -> SmoothHeight-second -> second SvgGlassFilterEngine: AT MOST 1 ResizeObserver!
    const regionA = document.createElement('div');
    mockLayoutBox(regionA, { width: 1440, height: 900 });
    const hostA = document.createElement('div');
    mockLayoutBox(hostA, { width: 960, height: 80 });
    const plateA = document.createElement('div');
    plateA.setAttribute('data-apogee-glass-plate', '1');
    mockLayoutBox(plateA, { width: 960, height: 80 });
    hostA.appendChild(plateA);

    const siblingEl = document.createElement('div');
    mockLayoutBox(siblingEl, { width: 320, height: 220 });

    const sharedSameEl = document.createElement('div');
    mockLayoutBox(sharedSameEl, { width: 420, height: 220 });

    const secondEngineEl = document.createElement('div');
    mockLayoutBox(secondEngineEl, { width: 300, height: 200 });

    document.body.append(regionA, hostA, siblingEl, sharedSameEl, secondEngineEl);

    const engine1 = new SvgGlassFilterEngine(document, { sdfMapMode: 'data-url' });
    const engine2 = new SvgGlassFilterEngine(document, { sdfMapMode: 'data-url' });
    let hSmoothHostA: SmoothHeightHandle | null = null;
    let hSmoothSame: SmoothHeightHandle | null = null;

    try {
      const hRegionA = engine1.attachSurface(regionA, {
        shape: {
          kind: 'l-panel',
          orientation: 'top-left',
          armWidth: 260,
          armHeight: 46,
          innerCornerRadius: 12,
          openEdges: { top: true, right: true, bottom: true, left: true },
        },
        params: { cornerRadius: 0, squircleExponent: 2.0 },
        skipFilterSdfClip: true,
        viewportCulling: false,
      });
      const hPlateA = engine1.attachSurface(plateA, {
        params: { cornerRadius: 20, squircleExponent: 2.0 },
        viewportCulling: false,
      });
      const hSibling = engine1.attachSurface(siblingEl, {
        params: { cornerRadius: 20, squircleExponent: 2.0 },
        viewportCulling: false,
      });
      // Attach Glass FIRST on sharedSameEl
      const hGlassSame = engine1.attachSurface(sharedSameEl, {
        params: { cornerRadius: 20, squircleExponent: 2.0 },
        viewportCulling: false,
      });
      const hSecond = engine2.attachSurface(secondEngineEl, {
        params: { cornerRadius: 20, squircleExponent: 2.0 },
        viewportCulling: false,
      });

      expect(ro!.constructedCount(), 'engines share 1 RO').toBe(1);
      expect(ro!.activeInstances()).toBe(1);

      const execOrder: string[] = [];
      // Attach SmoothHeight SECOND (after SvgGlassFilterEngine already constructed the hub)
      hSmoothHostA = attachSmoothHeight(hostA, {
        clipMode: 'composer-flex',
        onAnimationStateChange: (animating) => {
          execOrder.push(`smooth:hostA:${animating}`);
        },
      });
      hSmoothSame = new SmoothHeightController(sharedSameEl, {
        onAnimationStateChange: (animating) => {
          execOrder.push(`smooth:same:${animating}`);
        },
      });

      expect(ro!.constructedCount(), 'SmoothHeight + SvgGlassFilterEngine share exact same 1 RO').toBe(1);
      expect(ro!.activeInstances()).toBe(1);
      expect(ro!.isObserved(hostA)).toBe(true);
      expect(ro!.isObserved(plateA)).toBe(true);
      expect(ro!.isObserved(sharedSameEl)).toBe(true);

      // 1b. Priority ordering in a SINGLE batch with adversarial entry order:
      //     siblingEl (Glass) BEFORE plateA (Glass) BEFORE hostA (SmoothHeight)!
      const siblingFilterNode = document.getElementById(hSibling.getDiagnostics().filterId)!;
      const origSiblingSetAttr = siblingFilterNode.setAttribute.bind(siblingFilterNode);
      const siblingAttrSpy = vi.spyOn(siblingFilterNode, 'setAttribute').mockImplementation((name, val) => {
        const res = origSiblingSetAttr(name, val);
        if (name === 'height' && getFilterBoxHeight(siblingFilterNode) === 280) {
          execOrder.push(`glass:sibling:h=280:hostAnimating=${hSmoothHostA!.isAnimating()}`);
        }
        return res;
      });

      mockLayoutBox(siblingEl, { width: 320, height: 280 });
      mockLayoutBox(hostA, { width: 960, height: 124 });
      mockLayoutBox(plateA, { width: 960, height: 124 });
      ro!.triggerBatch([
        { el: siblingEl, borderBoxWidth: 320, borderBoxHeight: 280 },
        { el: plateA, borderBoxWidth: 960, borderBoxHeight: 124 },
        { el: hostA, borderBoxWidth: 960, borderBoxHeight: 124 },
      ]);

      // SmoothHeight (Pass A) MUST execute strictly BEFORE SvgGlassFilterEngine (Pass B),
      // even though hostA was LAST in the RO batch and registered AFTER SvgGlassFilterEngine!
      expect([...execOrder]).toEqual(['smooth:hostA:true', 'glass:sibling:h=280:hostAnimating=true']);
      expect(hPlateA.getDiagnostics().height, 'plateA intercepted on Frame 0').toBe(80);
      expect(hSibling.getDiagnostics().height, 'unrelated sibling still updated synchronously').toBe(280);
      siblingAttrSpy.mockRestore();

      // 1c. Same-element priority ordering: sharedSameEl observed by BOTH Glass (first) & SmoothHeight (second)
      //     Start SmoothHeight on sharedSameEl, then trigger a width-change bypass (cancels SmoothHeight + resizes Glass)
      execOrder.length = 0;
      const sameFilterNode = document.getElementById(hGlassSame.getDiagnostics().filterId)!;
      const origSameSetAttr = sameFilterNode.setAttribute.bind(sameFilterNode);
      const sameAttrSpy = vi.spyOn(sameFilterNode, 'setAttribute').mockImplementation((name, val) => {
        const res = origSameSetAttr(name, val);
        if (name === 'width' && getFilterBoxWidth(sameFilterNode) === 480) {
          execOrder.push(`glass:same:w=480:sameAnimating=${hSmoothSame!.isAnimating()}`);
        }
        return res;
      });

      mockLayoutBox(sharedSameEl, { width: 420, height: 280 });
      ro!.triggerBatch([{ el: sharedSameEl, borderBoxWidth: 420, borderBoxHeight: 280 }]);
      expect(hSmoothSame.isAnimating()).toBe(true);
      expect([...execOrder]).toEqual(['smooth:same:true']);

      execOrder.length = 0;
      mockLayoutBox(sharedSameEl, { width: 480, height: 300 });
      ro!.triggerBatch([{ el: sharedSameEl, borderBoxWidth: 480, borderBoxHeight: 300 }]);
      // SmoothHeight cancels animation (false) strictly BEFORE SvgGlassFilterEngine mutates sharedSameEl's <filter>!
      expect([...execOrder]).toEqual(['smooth:same:false', 'glass:same:w=480:sameAnimating=false']);
      expect(hGlassSame.getDiagnostics().width).toBe(480);
      expect(hGlassSame.getDiagnostics().height).toBe(300);
      sameAttrSpy.mockRestore();

      // 1d. Disposing SmoothHeight while SvgGlassFilterEngine stays active keeps BOTH same-element & separate-element Glass alive
      hSmoothSame.dispose();
      hSmoothSame = null;
      hSmoothHostA.dispose();
      hSmoothHostA = null;
      expect(ro!.disconnectCount(), 'hub must remain connected while Glass is active').toBe(0);
      expect(ro!.activeInstances()).toBe(1);
      expect(ro!.isObserved(hostA), 'hostA unobserved once SmoothHeight disposed').toBe(false);
      expect(ro!.isObserved(sharedSameEl), 'sharedSameEl stays observed by Glass').toBe(true);
      expect(ro!.isObserved(plateA), 'plateA stays observed by Glass').toBe(true);

      mockLayoutBox(sharedSameEl, { width: 500, height: 340 });
      ro!.trigger(sharedSameEl, { borderBoxWidth: 500, borderBoxHeight: 340 });
      expect(hGlassSame.getDiagnostics().width).toBe(500);
      expect(hGlassSame.getDiagnostics().height).toBe(340);

      // Re-attach SmoothHeight on sharedSameEl, then dispose ALL Glass engines -> SmoothHeight stays alive!
      hSmoothSame = attachSmoothHeight(sharedSameEl);
      expect(ro!.constructedCount(), 'still same single RO').toBe(1);
      hRegionA.dispose();
      hPlateA.dispose();
      hSibling.dispose();
      hGlassSame.dispose();
      hSecond.dispose();
      engine1.dispose();
      engine2.dispose();

      expect(ro!.disconnectCount(), 'hub must remain connected while SmoothHeight is active').toBe(0);
      expect(ro!.activeInstances()).toBe(1);
      expect(ro!.isObserved(sharedSameEl), 'sharedSameEl stays observed by SmoothHeight').toBe(true);
      expect(ro!.isObserved(plateA)).toBe(false);

      const callsBefore = waapi!.calls.length;
      mockLayoutBox(sharedSameEl, { width: 500, height: 400 });
      ro!.trigger(sharedSameEl, { borderBoxWidth: 500, borderBoxHeight: 400 });
      expect(waapi!.calls.length, 'surviving SmoothHeight still animates after Glass disposed').toBe(callsBefore + 1);
      expect(hSmoothSame.isAnimating()).toBe(true);

      // Disposing the final subscriber across both cleanly disconnects the shared RO!
      hSmoothSame.dispose();
      hSmoothSame = null;
      expect(ro!.disconnectCount()).toBe(1);
      expect(ro!.activeInstances()).toBe(0);
      expect(ro!.observedCount()).toBe(0);
    } finally {
      hSmoothHostA?.dispose();
      hSmoothSame?.dispose();
      engine1.dispose();
      engine2.dispose();
    }

    // 1e. Reverse registration order (SmoothHeight FIRST, SvgGlassFilterEngine SECOND) after full disconnect:
    //     freshly creates exactly 1 new RO and disconnects cleanly on last dispose (Glass disposed last).
    const hostB = document.createElement('div');
    mockLayoutBox(hostB, { width: 480, height: 100 });
    const plateB = document.createElement('div');
    plateB.setAttribute('data-apogee-glass-plate', '1');
    mockLayoutBox(plateB, { width: 480, height: 100 });
    hostB.appendChild(plateB);
    document.body.appendChild(hostB);

    const hSmoothB = attachSmoothHeight(hostB);
    expect(ro!.constructedCount()).toBe(2);
    expect(ro!.activeInstances()).toBe(1);

    const engine3 = createSoftGlassEngine(document, { sdfMapMode: 'data-url' });
    try {
      const hPlateB = engine3.attachSurface(plateB, {
        params: { cornerRadius: 20, squircleExponent: 2.0 },
        viewportCulling: false,
      });
      expect(ro!.constructedCount(), 'Glass reuses RO created by SmoothHeight').toBe(2);
      expect(ro!.activeInstances()).toBe(1);

      // Dispose SmoothHeight FIRST -> Glass keeps RO alive; then dispose Glass -> RO disconnects!
      hSmoothB.dispose();
      expect(ro!.disconnectCount()).toBe(1);
      expect(ro!.activeInstances()).toBe(1);
      expect(ro!.isObserved(plateB)).toBe(true);

      mockLayoutBox(plateB, { width: 480, height: 180 });
      ro!.trigger(plateB, { borderBoxWidth: 480, borderBoxHeight: 180 });
      expect(hPlateB.getDiagnostics().height).toBe(180);

      hPlateB.dispose();
      engine3.dispose();
      expect(ro!.disconnectCount()).toBe(2);
      expect(ro!.activeInstances()).toBe(0);
      expect(ro!.observedCount()).toBe(0);
    } finally {
      hSmoothB.dispose();
      engine3.dispose();
    }
  });

  it('2. intercepts Frame-0 stale jump on Prompt Composer grow (80->124px crossing 2->3 GPU shells) and shrink (124->80px) with 0 encodes, zero rAF teleport, and 0-frame-lag synchronous glide', () => {
    canvasRec = installCanvas2DRecorder('composer-frame0-jump');

    // Pre-existing Region A surface attached earliest
    const regionA = document.createElement('div');
    mockLayoutBox(regionA, { width: 1440, height: 900 });

    // Prompt Composer host (960 x 80) + leaf backing plate (960 x 80)
    const composerHost = document.createElement('div');
    composerHost.style.borderRadius = '20px';
    mockLayoutBox(composerHost, { width: 960, height: 80 });
    const composerPlate = document.createElement('div');
    composerPlate.setAttribute('data-apogee-glass-plate', '1');
    composerPlate.style.borderRadius = '20px';
    mockLayoutBox(composerPlate, { width: 960, height: 80 });
    composerHost.appendChild(composerPlate);

    document.body.append(regionA, composerHost);

    const engine = createSoftGlassEngine(document, { sdfMapMode: 'data-url' });
    let smoothHandle: SmoothHeightHandle | null = null;
    try {
      // Attach Region A FIRST, Composer plate SECOND, SmoothHeight LAST!
      const hRegionA = engine.attachSurface(regionA, {
        shape: {
          kind: 'l-panel',
          orientation: 'top-left',
          armWidth: 260,
          armHeight: 46,
          innerCornerRadius: 12,
          openEdges: { top: true, right: true, bottom: true, left: true },
        },
        params: { cornerRadius: 0, squircleExponent: 2.0 },
        skipFilterSdfClip: true,
        viewportCulling: false,
      });
      const hPlate = engine.attachSurface(composerPlate, {
        params: { cornerRadius: 20, squircleExponent: 2.0 },
        viewportCulling: false,
      });
      smoothHandle = attachSmoothHeight(composerHost, { clipMode: 'composer-flex' });

      expect(ro!.constructedCount()).toBe(1);
      expect(hRegionA.getDiagnostics().parametricActive).toBe(true);
      expect(hPlate.getDiagnostics().parametricActive).toBe(true);

      const id80 = hPlate.getDiagnostics().filterId;
      const node80 = document.getElementById(id80)!;
      expect(node80).not.toBeNull();
      expect(getFilterBoxHeight(node80)).toBe(80);
      expect(countGpuShellNodes(node80)).toBe(2);

      // --- Phase A: Grow jump 80 -> 124px (crosses 2 -> 3 GPU shells at ~115px) ---
      const encBeforeGrow = canvasRec.getEncodeCount();
      mockLayoutBox(composerHost, { width: 960, height: 124 });
      mockLayoutBox(composerPlate, { width: 960, height: 124 });

      // Adversarial Frame-0 RO batch: plate entry BEFORE host entry!
      ro!.triggerBatch([
        { el: composerPlate, borderBoxWidth: 960, borderBoxHeight: 124 },
        { el: composerHost, borderBoxWidth: 960, borderBoxHeight: 124 },
      ]);

      // WAAPI started 80px -> 124px; plate intercepted at 80px with 0 encodes & identical filterId!
      expect(waapi!.calls).toHaveLength(1);
      expect(waapi!.calls[0].keyframes).toEqual([{ height: '80px' }, { height: '124px' }]);
      expect(smoothHandle.isAnimating()).toBe(true);
      expect(canvasRec.getEncodeCount(), 'Frame-0 grow: 0 toDataURL encodes').toBe(encBeforeGrow);
      expect(hPlate.getDiagnostics().filterId, 'Frame-0 grow: identical filterId').toBe(id80);
      expect(hPlate.getDiagnostics().height, 'Frame-0 grow: kept at 80px').toBe(80);
      expect(getFilterBoxHeight(node80), 'Frame-0 grow: <filter> box height strictly 80').toBe(80);

      // Even after flushing rAF (with stale 124px layout box), <filter> MUST NEVER teleport to 124px!
      raf!.flushAll();
      expect(canvasRec.getEncodeCount(), 'post-rAF Frame-0 grow: still 0 encodes').toBe(encBeforeGrow);
      expect(hPlate.getDiagnostics().filterId).toBe(id80);
      expect(hPlate.getDiagnostics().height, 'post-rAF Frame-0 grow: zero teleport to 124').toBe(80);
      expect(getFilterBoxHeight(node80)).toBe(80);

      // Subsequent animated frames: 94, 108, 114, 116 (crosses 2->3 shells!), 124
      // Every single frame MUST update synchronously inside ResizeObserver BEFORE rAF!
      let id3Shell: string | null = null;
      let encAt116 = 0;
      for (const h of [94, 108, 114, 116, 124]) {
        mockLayoutBox(composerHost, { width: 960, height: h });
        mockLayoutBox(composerPlate, { width: 960, height: h });
        ro!.triggerBatch([
          { el: composerPlate, borderBoxWidth: 960, borderBoxHeight: h },
          { el: composerHost, borderBoxWidth: 960, borderBoxHeight: h },
        ]);

        // Synchronous BEFORE rAF assertions:
        expect(hPlate.getDiagnostics().parametricActive, `grow h=${h}: parametricActive`).toBe(true);
        expect(hPlate.getDiagnostics().height, `grow h=${h}: sync diagnostics height before rAF`).toBe(h);
        const curFilterId = hPlate.getDiagnostics().filterId;
        const curFilter = document.getElementById(curFilterId)!;
        expect(curFilter, `grow h=${h}: filter node exists`).not.toBeNull();
        expect(getFilterBoxHeight(curFilter), `grow h=${h}: sync <filter> height before rAF`).toBe(h);
        assertValidSvgFilterGraph(curFilter, `composer-grow-${h}`);

        if (h <= 114) {
          expect(
            curFilterId,
            `grow h=${h}: stays in 2-shell filter (got shells=${countGpuShellNodes(curFilter)}, qH=${hPlate.getDiagnostics().quantizedHeight}, encodes=${canvasRec.getEncodeCount() - encBeforeGrow})`
          ).toBe(id80);
          expect(curFilter).toBe(node80);
          expect(countGpuShellNodes(curFilter), `grow h=${h}: 2 GPU shells`).toBe(2);
          expect(canvasRec.getEncodeCount(), `grow h=${h}: 0 encodes inside 2-shell bucket`).toBe(encBeforeGrow);
        } else if (h === 116) {
          expect(countGpuShellNodes(curFilter), 'grow h=116: crossed into 3 GPU shells synchronously before rAF').toBe(3);
          id3Shell = curFilterId;
          encAt116 = canvasRec.getEncodeCount();
        } else {
          // h === 124 stays inside the newly built 3-shell filter with 0 extra encodes
          expect(curFilterId).toBe(id3Shell);
          expect(countGpuShellNodes(curFilter)).toBe(3);
          expect(canvasRec.getEncodeCount(), 'grow h=124: 0 encodes after 116 bucket transition').toBe(encAt116);
        }

        raf!.flushAll();
        expect(hPlate.getDiagnostics().height, `grow h=${h}: stable after rAF`).toBe(h);
        expect(getFilterBoxHeight(document.getElementById(hPlate.getDiagnostics().filterId)!)).toBe(h);
      }

      // Finish grow WAAPI animation
      waapi!.calls[0].triggerFinish();
      raf!.flushAll();
      expect(smoothHandle.isAnimating()).toBe(false);
      expect(hPlate.getDiagnostics().height).toBe(124);

      // --- Phase B: Symmetric Shrink jump 124 -> 80px ---
      const id124 = hPlate.getDiagnostics().filterId;
      const node124 = document.getElementById(id124)!;
      const encWarm = canvasRec.getEncodeCount();

      mockLayoutBox(composerHost, { width: 960, height: 80 });
      mockLayoutBox(composerPlate, { width: 960, height: 80 });
      ro!.triggerBatch([
        { el: composerPlate, borderBoxWidth: 960, borderBoxHeight: 80 },
        { el: composerHost, borderBoxWidth: 960, borderBoxHeight: 80 },
      ]);

      expect(waapi!.calls).toHaveLength(2);
      expect(waapi!.calls[1].keyframes).toEqual([{ height: '124px' }, { height: '80px' }]);
      expect(smoothHandle.isAnimating()).toBe(true);
      expect(canvasRec.getEncodeCount(), 'Frame-0 shrink: 0 encodes').toBe(encWarm);
      expect(hPlate.getDiagnostics().filterId, 'Frame-0 shrink: identical filterId').toBe(id124);
      expect(hPlate.getDiagnostics().height, 'Frame-0 shrink: kept at 124px').toBe(124);
      expect(getFilterBoxHeight(node124), 'Frame-0 shrink: <filter> box height strictly 124').toBe(124);

      // Flushing rAF MUST NEVER teleport to 80px!
      raf!.flushAll();
      expect(canvasRec.getEncodeCount(), 'post-rAF Frame-0 shrink: 0 encodes').toBe(encWarm);
      expect(hPlate.getDiagnostics().filterId).toBe(id124);
      expect(hPlate.getDiagnostics().height, 'post-rAF Frame-0 shrink: zero teleport to 80').toBe(124);
      expect(getFilterBoxHeight(node124)).toBe(124);

      // Shrink glide: 110 -> 96 -> 84 -> 80 synchronously BEFORE rAF with 0 encodes on warm repeats!
      for (const h of [110, 96, 84, 80]) {
        mockLayoutBox(composerHost, { width: 960, height: h });
        mockLayoutBox(composerPlate, { width: 960, height: h });
        ro!.triggerBatch([
          { el: composerPlate, borderBoxWidth: 960, borderBoxHeight: h },
          { el: composerHost, borderBoxWidth: 960, borderBoxHeight: h },
        ]);

        expect(canvasRec.getEncodeCount(), `shrink h=${h}: 0 encodes on warm repeat`).toBe(encWarm);
        expect(hPlate.getDiagnostics().parametricActive).toBe(true);
        expect(hPlate.getDiagnostics().height, `shrink h=${h}: sync height before rAF`).toBe(h);
        const curFilter = document.getElementById(hPlate.getDiagnostics().filterId)!;
        expect(getFilterBoxHeight(curFilter), `shrink h=${h}: sync <filter> height before rAF`).toBe(h);
        expect(countGpuShellNodes(curFilter), `shrink h=${h}: back to 2 GPU shells`).toBe(2);
        assertValidSvgFilterGraph(curFilter, `composer-shrink-${h}`);

        raf!.flushAll();
        expect(hPlate.getDiagnostics().height).toBe(h);
      }

      waapi!.calls[1].triggerFinish();
      raf!.flushAll();
      expect(smoothHandle.isAnimating()).toBe(false);
      expect(canvasRec.getEncodeCount()).toBe(encWarm);

      // --- Phase C: Warm repeat grow 80 -> 124px (host-first batch order) -> 0 encodes across entire cycle ---
      const idWarm80 = hPlate.getDiagnostics().filterId;
      mockLayoutBox(composerHost, { width: 960, height: 124 });
      mockLayoutBox(composerPlate, { width: 960, height: 124 });
      ro!.triggerBatch([
        { el: composerHost, borderBoxWidth: 960, borderBoxHeight: 124 },
        { el: composerPlate, borderBoxWidth: 960, borderBoxHeight: 124 },
      ]);
      expect(hPlate.getDiagnostics().height).toBe(80);
      expect(hPlate.getDiagnostics().filterId).toBe(idWarm80);
      raf!.flushAll();
      expect(hPlate.getDiagnostics().height).toBe(80);

      for (const h of [94, 108, 114, 116, 124]) {
        mockLayoutBox(composerHost, { width: 960, height: h });
        mockLayoutBox(composerPlate, { width: 960, height: h });
        ro!.triggerBatch([
          { el: composerHost, borderBoxWidth: 960, borderBoxHeight: h },
          { el: composerPlate, borderBoxWidth: 960, borderBoxHeight: h },
        ]);
        expect(hPlate.getDiagnostics().height, `warm grow h=${h}: sync before rAF`).toBe(h);
        expect(getFilterBoxHeight(document.getElementById(hPlate.getDiagnostics().filterId)!)).toBe(h);
        expect(canvasRec.getEncodeCount(), `warm grow h=${h}: 0 encodes`).toBe(encWarm);
      }
      waapi!.calls[2].triggerFinish();
      raf!.flushAll();
      expect(canvasRec.getEncodeCount()).toBe(encWarm);
      assertZeroLegacyProxyMarkers(document, 'composer-frame0-jump');
    } finally {
      smoothHandle?.dispose();
      engine.dispose();
    }
  });

  it('3. keeps single-line Prompt Composer grow/shrink (960x80 <-> 960x102 <-> 960x114) inside a single parametric structural bucket with identical filterId, 0 encodes, and synchronous before-paint updates', () => {
    canvasRec = installCanvas2DRecorder('composer-single-bucket');

    const host = document.createElement('div');
    mockLayoutBox(host, { width: 960, height: 80 });
    const plate = document.createElement('div');
    plate.setAttribute('data-apogee-glass-plate', '1');
    mockLayoutBox(plate, { width: 960, height: 80 });
    host.appendChild(plate);
    document.body.appendChild(host);

    const engine = createSoftGlassEngine(document, { sdfMapMode: 'data-url' });
    let smooth: SmoothHeightHandle | null = null;
    try {
      const hPlate = engine.attachSurface(plate, {
        params: { cornerRadius: 20, squircleExponent: 2.0 },
        viewportCulling: false,
      });
      smooth = attachSmoothHeight(host, { clipMode: 'composer-flex' });

      expect(hPlate.getDiagnostics().parametricActive).toBe(true);
      const origId = hPlate.getDiagnostics().filterId;
      const origNode = document.getElementById(origId)!;
      const enc0 = canvasRec.getEncodeCount();

      const runTransition = (
        label: string,
        fromH: number,
        targetH: number,
        frames: readonly number[],
        plateFirst: boolean
      ) => {
        const callIdx = waapi!.calls.length;
        mockLayoutBox(host, { width: 960, height: targetH });
        mockLayoutBox(plate, { width: 960, height: targetH });
        const frame0Batch = plateFirst
          ? [
              { el: plate, borderBoxWidth: 960, borderBoxHeight: targetH },
              { el: host, borderBoxWidth: 960, borderBoxHeight: targetH },
            ]
          : [
              { el: host, borderBoxWidth: 960, borderBoxHeight: targetH },
              { el: plate, borderBoxWidth: 960, borderBoxHeight: targetH },
            ];
        ro!.triggerBatch(frame0Batch);

        expect(waapi!.calls.length, `${label}: WAAPI started`).toBe(callIdx + 1);
        expect(hPlate.getDiagnostics().height, `${label}: Frame-0 stays at ${fromH}`).toBe(fromH);
        expect(getFilterBoxHeight(origNode), `${label}: Frame-0 <filter> height stays ${fromH}`).toBe(fromH);
        expect(hPlate.getDiagnostics().filterId, `${label}: Frame-0 sameFilterId`).toBe(origId);
        expect(canvasRec!.getEncodeCount(), `${label}: Frame-0 0 encodes`).toBe(enc0);

        raf!.flushAll();
        expect(hPlate.getDiagnostics().height, `${label}: post-rAF Frame-0 zero teleport`).toBe(fromH);
        expect(getFilterBoxHeight(origNode)).toBe(fromH);

        for (const h of frames) {
          mockLayoutBox(host, { width: 960, height: h });
          mockLayoutBox(plate, { width: 960, height: h });
          ro!.triggerBatch([
            { el: plate, borderBoxWidth: 960, borderBoxHeight: h },
            { el: host, borderBoxWidth: 960, borderBoxHeight: h },
          ]);
          // Synchronous before rAF
          const diagNow = hPlate.getDiagnostics();
          const curNodeNow = document.getElementById(diagNow.filterId)!;
          expect(
            diagNow.filterId,
            `${label} h=${h}: sameFilterId (shells=${countGpuShellNodes(curNodeNow)}, qH=${diagNow.quantizedHeight}, encodes=${canvasRec!.getEncodeCount() - enc0})`
          ).toBe(origId);
          expect(document.getElementById(origId), `${label} h=${h}: same DOM <filter>`).toBe(origNode);
          expect(hPlate.getDiagnostics().height, `${label} h=${h}: sync diagnostics height`).toBe(h);
          expect(getFilterBoxHeight(origNode), `${label} h=${h}: sync <filter> height`).toBe(h);
          expect(canvasRec!.getEncodeCount(), `${label} h=${h}: 0 encodes`).toBe(enc0);
        }

        waapi!.calls[callIdx].triggerFinish();
        raf!.flushAll();
        expect(hPlate.getDiagnostics().filterId).toBe(origId);
        expect(hPlate.getDiagnostics().height).toBe(targetH);
        expect(canvasRec!.getEncodeCount()).toBe(enc0);
      };

      runTransition('grow 80->102', 80, 102, [86, 94, 99, 102], true);
      runTransition('grow 102->114', 102, 114, [106, 110, 114], false);
      runTransition('shrink 114->102', 114, 102, [110, 106, 102], true);
      runTransition('shrink 102->80', 102, 80, [96, 88, 80], false);

      assertZeroLegacyProxyMarkers(document, 'composer-single-bucket');
    } finally {
      smooth?.dispose();
      engine.dispose();
    }
  });

  it('4. clears Frame-0 override across every early termination path (cancel, finish, setDisabled, reset, dispose, width-bypass, 0px collapse, fallback timer) and isolates unrelated siblings & post-Frame-0 arrivals', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    canvasRec = installCanvas2DRecorder('frame0-override-cleanup');

    const host = document.createElement('div');
    mockLayoutBox(host, { width: 960, height: 80 });
    const plate = document.createElement('div');
    plate.setAttribute('data-apogee-glass-plate', '1');
    mockLayoutBox(plate, { width: 960, height: 80 });
    host.appendChild(plate);

    const unrelated = document.createElement('div');
    mockLayoutBox(unrelated, { width: 320, height: 80 });

    document.body.append(host, unrelated);

    const engine = createSoftGlassEngine(document, { sdfMapMode: 'data-url' });
    let smooth: SmoothHeightHandle | null = null;
    try {
      const hPlate = engine.attachSurface(plate, {
        params: { cornerRadius: 20, squircleExponent: 2.0 },
        viewportCulling: false,
      });
      const hUnrelated = engine.attachSurface(unrelated, {
        params: { cornerRadius: 20, squircleExponent: 2.0 },
        viewportCulling: false,
      });
      smooth = attachSmoothHeight(host, { durationMs: 180, clipMode: 'composer-flex' });

      // 4a. External WAAPI cancel BEFORE plate receives any Frame-0 RO callback
      mockLayoutBox(host, { width: 960, height: 124 });
      ro!.trigger(host, { borderBoxWidth: 960, borderBoxHeight: 124 }); // only host triggered -> override armed!
      expect(smooth.isAnimating()).toBe(true);
      waapi!.calls[waapi!.calls.length - 1].triggerCancel();
      expect(smooth.isAnimating()).toBe(false);

      // Future real resize on plate to exact targetH (124) MUST NOT be trapped at 80!
      mockLayoutBox(plate, { width: 960, height: 124 });
      ro!.trigger(plate, { borderBoxWidth: 960, borderBoxHeight: 124 });
      expect(hPlate.getDiagnostics().height, 'after cancel: plate must resize to 124').toBe(124);
      expect(getFilterBoxHeight(document.getElementById(hPlate.getDiagnostics().filterId)!)).toBe(124);

      // 4b. WAAPI finish BEFORE plate receives any Frame-0 RO callback
      mockLayoutBox(host, { width: 960, height: 164 });
      ro!.trigger(host, { borderBoxWidth: 960, borderBoxHeight: 164 });
      expect(smooth.isAnimating()).toBe(true);
      waapi!.calls[waapi!.calls.length - 1].triggerFinish();
      expect(smooth.isAnimating()).toBe(false);

      mockLayoutBox(plate, { width: 960, height: 164 });
      ro!.trigger(plate, { borderBoxWidth: 960, borderBoxHeight: 164 });
      expect(hPlate.getDiagnostics().height, 'after finish: plate must resize to 164').toBe(164);

      // 4c. setDisabled(true) BEFORE plate receives any Frame-0 RO callback
      mockLayoutBox(host, { width: 960, height: 204 });
      ro!.trigger(host, { borderBoxWidth: 960, borderBoxHeight: 204 });
      expect(smooth.isAnimating()).toBe(true);
      smooth.setDisabled(true);
      expect(smooth.isAnimating()).toBe(false);

      mockLayoutBox(plate, { width: 960, height: 204 });
      ro!.trigger(plate, { borderBoxWidth: 960, borderBoxHeight: 204 });
      expect(hPlate.getDiagnostics().height, 'after setDisabled(true): plate must resize to 204').toBe(204);
      smooth.setDisabled(false);

      // 4d. reset() BEFORE plate receives any Frame-0 RO callback
      mockLayoutBox(host, { width: 960, height: 244 });
      ro!.trigger(host, { borderBoxWidth: 960, borderBoxHeight: 244 });
      expect(smooth.isAnimating()).toBe(true);
      smooth.reset();
      expect(smooth.isAnimating()).toBe(false);

      mockLayoutBox(plate, { width: 960, height: 244 });
      ro!.trigger(plate, { borderBoxWidth: 960, borderBoxHeight: 244 });
      expect(hPlate.getDiagnostics().height, 'after reset(): plate must resize to 244').toBe(244);

      // 4e. Mid-flight width-change bypass BEFORE plate receives Frame-0 RO callback
      mockLayoutBox(host, { width: 960, height: 284 });
      ro!.trigger(host, { borderBoxWidth: 960, borderBoxHeight: 284 });
      expect(smooth.isAnimating()).toBe(true);
      // Sash drag widens host -> cancels animation immediately
      mockLayoutBox(host, { width: 880, height: 284 });
      ro!.trigger(host, { borderBoxWidth: 880, borderBoxHeight: 284 });
      expect(smooth.isAnimating()).toBe(false);

      mockLayoutBox(plate, { width: 880, height: 284 });
      ro!.trigger(plate, { borderBoxWidth: 880, borderBoxHeight: 284 });
      expect(hPlate.getDiagnostics().height, 'after width-bypass: plate must resize to 284').toBe(284);

      // 4f. Mid-flight 0px collapse BEFORE plate receives Frame-0 RO callback
      mockLayoutBox(host, { width: 880, height: 324 });
      ro!.trigger(host, { borderBoxWidth: 880, borderBoxHeight: 324 });
      expect(smooth.isAnimating()).toBe(true);
      mockLayoutBox(host, { width: 0, height: 0 });
      ro!.trigger(host, { borderBoxWidth: 0, borderBoxHeight: 0 });
      expect(smooth.isAnimating()).toBe(false);

      mockLayoutBox(plate, { width: 880, height: 324 });
      ro!.trigger(plate, { borderBoxWidth: 880, borderBoxHeight: 324 });
      expect(hPlate.getDiagnostics().height, 'after 0px collapse: plate must resize to 324').toBe(324);

      // Re-seed host at 880 x 324
      mockLayoutBox(host, { width: 880, height: 324 });
      ro!.trigger(host, { borderBoxWidth: 880, borderBoxHeight: 324 });

      // 4g. Fallback timeout settles animation BEFORE plate receives Frame-0 RO callback
      mockLayoutBox(host, { width: 880, height: 364 });
      ro!.trigger(host, { borderBoxWidth: 880, borderBoxHeight: 364 });
      expect(smooth.isAnimating()).toBe(true);
      vi.advanceTimersByTime(320);
      expect(smooth.isAnimating()).toBe(false);

      mockLayoutBox(plate, { width: 880, height: 364 });
      ro!.trigger(plate, { borderBoxWidth: 880, borderBoxHeight: 364 });
      expect(hPlate.getDiagnostics().height, 'after fallback timeout: plate must resize to 364').toBe(364);

      // 4h. Unrelated sibling isolation + one-shot Frame-0 consumption
      mockLayoutBox(host, { width: 880, height: 220 });
      mockLayoutBox(plate, { width: 880, height: 220 });
      mockLayoutBox(unrelated, { width: 320, height: 220 });
      ro!.triggerBatch([
        { el: unrelated, borderBoxWidth: 320, borderBoxHeight: 220 },
        { el: plate, borderBoxWidth: 880, borderBoxHeight: 220 },
        { el: host, borderBoxWidth: 880, borderBoxHeight: 220 },
      ]);
      // Unrelated sibling resized immediately to 220; plate intercepted at 364 on Frame 0!
      expect(hUnrelated.getDiagnostics().height, 'unrelated sibling must NOT be intercepted').toBe(220);
      expect(hPlate.getDiagnostics().height, 'plate intercepted on Frame 0').toBe(364);

      // Next frame delivering exact targetH=220 directly MUST NOT be intercepted a second time (one-shot!)
      ro!.trigger(plate, { borderBoxWidth: 880, borderBoxHeight: 220 });
      expect(hPlate.getDiagnostics().height, 'Frame-0 override must be one-shot so subsequent 220 updates').toBe(220);
      waapi!.calls[waapi!.calls.length - 1].triggerFinish();

      // 4h2. Missed Frame-0 callback on plate: host jumps 220 -> 300 (only host receives Frame 0),
      //      then Frame 1 delivers intermediate 260, then Frame 2 reaches targetH 300 ->
      //      plate MUST NOT snap backwards to stale startH (220) when reaching 300!
      mockLayoutBox(host, { width: 880, height: 300 });
      ro!.trigger(host, { borderBoxWidth: 880, borderBoxHeight: 300 });
      expect(smooth.isAnimating()).toBe(true);

      mockLayoutBox(host, { width: 880, height: 260 });
      mockLayoutBox(plate, { width: 880, height: 260 });
      ro!.triggerBatch([
        { el: plate, borderBoxWidth: 880, borderBoxHeight: 260 },
        { el: host, borderBoxWidth: 880, borderBoxHeight: 260 },
      ]);
      expect(hPlate.getDiagnostics().height, 'intermediate frame updates to 260').toBe(260);

      mockLayoutBox(host, { width: 880, height: 300 });
      mockLayoutBox(plate, { width: 880, height: 300 });
      ro!.triggerBatch([
        { el: plate, borderBoxWidth: 880, borderBoxHeight: 300 },
        { el: host, borderBoxWidth: 880, borderBoxHeight: 300 },
      ]);
      expect(hPlate.getDiagnostics().height, 'final frame reaching 300 must not snap back to stale 220').toBe(300);
      waapi!.calls[waapi!.calls.length - 1].triggerFinish();

      // 4h3. Plate-only intermediate frame after missed Frame-0: host jumps 300 -> 380 (only host sees 380),
      //      then ONLY plate receives 340, then ONLY plate receives 380 -> MUST NOT snap back to 300!
      mockLayoutBox(host, { width: 880, height: 380 });
      ro!.trigger(host, { borderBoxWidth: 880, borderBoxHeight: 380 });
      expect(smooth.isAnimating()).toBe(true);

      mockLayoutBox(plate, { width: 880, height: 340 });
      ro!.trigger(plate, { borderBoxWidth: 880, borderBoxHeight: 340 });
      expect(hPlate.getDiagnostics().height, 'plate-only intermediate updates to 340').toBe(340);

      mockLayoutBox(plate, { width: 880, height: 380 });
      ro!.trigger(plate, { borderBoxWidth: 880, borderBoxHeight: 380 });
      expect(hPlate.getDiagnostics().height, 'plate-only arrival at 380 must not snap back to stale 300').toBe(380);
      waapi!.calls[waapi!.calls.length - 1].triggerFinish();

      // 4i. dispose() BEFORE plate receives any Frame-0 RO callback
      mockLayoutBox(host, { width: 880, height: 270 });
      ro!.trigger(host, { borderBoxWidth: 880, borderBoxHeight: 270 });
      expect(smooth.isAnimating()).toBe(true);
      smooth.dispose();
      smooth = null;

      mockLayoutBox(plate, { width: 880, height: 270 });
      ro!.trigger(plate, { borderBoxWidth: 880, borderBoxHeight: 270 });
      expect(hPlate.getDiagnostics().height, 'after dispose(): plate must resize to 270').toBe(270);

      // 4j. ShadowRoot TreeScope: SmoothHeight host + child leaf plate inside ShadowRoot shares the exact same
      //     per-Document RO hub and intercepts Frame-0 cleanly without teleporting
      const srHostEl = document.createElement('div');
      const sr = srHostEl.attachShadow({ mode: 'open' });
      const srCard = document.createElement('div');
      mockLayoutBox(srCard, { width: 420, height: 80 });
      const srPlate = document.createElement('div');
      srPlate.setAttribute('data-apogee-glass-plate', '1');
      mockLayoutBox(srPlate, { width: 420, height: 80 });
      srCard.appendChild(srPlate);
      sr.appendChild(srCard);
      document.body.appendChild(srHostEl);

      const hSrPlate = engine.attachSurface(srPlate, {
        params: { cornerRadius: 20, squircleExponent: 2.0 },
        viewportCulling: false,
      });
      const hSrSmooth = attachSmoothHeight(srCard);
      try {
        expect(ro!.constructedCount(), 'ShadowRoot SmoothHeight + Glass still share 1 Document RO').toBe(1);
        const srId0 = hSrPlate.getDiagnostics().filterId;
        const srEnc0 = canvasRec.getEncodeCount();
        mockLayoutBox(srCard, { width: 420, height: 140 });
        mockLayoutBox(srPlate, { width: 420, height: 140 });
        ro!.triggerBatch([
          { el: srPlate, borderBoxWidth: 420, borderBoxHeight: 140 },
          { el: srCard, borderBoxWidth: 420, borderBoxHeight: 140 },
        ]);
        expect(hSrSmooth.isAnimating()).toBe(true);
        expect(hSrPlate.getDiagnostics().height, 'ShadowRoot Frame-0 stays at 80').toBe(80);
        expect(hSrPlate.getDiagnostics().filterId).toBe(srId0);
        expect(canvasRec.getEncodeCount()).toBe(srEnc0);
        raf!.flushAll();
        expect(hSrPlate.getDiagnostics().height, 'ShadowRoot post-rAF Frame-0 zero teleport').toBe(80);

        mockLayoutBox(srCard, { width: 420, height: 100 });
        mockLayoutBox(srPlate, { width: 420, height: 100 });
        ro!.triggerBatch([
          { el: srPlate, borderBoxWidth: 420, borderBoxHeight: 100 },
          { el: srCard, borderBoxWidth: 420, borderBoxHeight: 100 },
        ]);
        expect(hSrPlate.getDiagnostics().height, 'ShadowRoot frame-1 updates sync before rAF').toBe(100);
        expect(getFilterBoxHeight(sr.getElementById(hSrPlate.getDiagnostics().filterId)!)).toBe(100);
      } finally {
        hSrSmooth.dispose();
        hSrPlate.dispose();
      }
    } finally {
      smooth?.dispose();
      engine.dispose();
    }
  });

  it('5. cancels stale deferred pendingResize on non-parametric (hollow-rect, displacement) and shared (refCount === 2) surfaces when reverted, culled, collapsed, updated, or disposed before rAF', () => {
    canvasRec = installCanvas2DRecorder('stale-pending-resize');

    const engine = createSoftGlassEngine(document, { sdfMapMode: 'data-url' });
    let smoothShared: SmoothHeightHandle | null = null;
    try {
      // 5a. Non-parametric hollow-rect surface: Pass 1 queues 440->520, Pass 2 restores 440 before rAF -> 0 rebuilds, 0 teleport!
      const hollowEl = document.createElement('div');
      mockRect(hollowEl, { top: 20, left: 20, width: 320, height: 440 });
      document.body.appendChild(hollowEl);

      const hHollow = engine.attachSurface(hollowEl, {
        shape: { kind: 'hollow-rect', inset: 20 },
        params: { cornerRadius: 20, squircleExponent: 2.0 },
        viewportCulling: false,
      });
      expect(hHollow.getDiagnostics().parametricActive).toBe(false);
      const hollowOrigId = hHollow.getDiagnostics().filterId;
      const hollowRebuilds0 = hHollow.getDiagnostics().rebuildCount;
      const encHollow0 = canvasRec.getEncodeCount();

      // Pass 1: queue (320, 520) -> deferred to rAF
      mockRect(hollowEl, { top: 20, left: 20, width: 320, height: 520 });
      ro!.trigger(hollowEl, { borderBoxWidth: 320, borderBoxHeight: 520 });
      expect(hHollow.getDiagnostics().height).toBe(440);
      expect(raf!.pendingCount()).toBeGreaterThan(0);

      // Pass 2 (BEFORE rAF runs!): restore (320, 440) matching current record.width/height
      mockRect(hollowEl, { top: 20, left: 20, width: 320, height: 440 });
      ro!.trigger(hollowEl, { borderBoxWidth: 320, borderBoxHeight: 440 });

      // Flush rAF -> MUST NOT teleport to 520px!
      raf!.flushAll();
      expect(hHollow.getDiagnostics().width).toBe(320);
      expect(hHollow.getDiagnostics().height, 'hollow-rect must stay at 440px').toBe(440);
      expect(hHollow.getDiagnostics().filterId, 'hollow-rect identical filterId').toBe(hollowOrigId);
      expect(hHollow.getDiagnostics().rebuildCount, 'hollow-rect 0 rebuilds').toBe(hollowRebuilds0);
      expect(canvasRec.getEncodeCount(), 'hollow-rect 0 encodes').toBe(encHollow0);
      expect(getFilterBoxHeight(document.getElementById(hollowOrigId)!)).toBe(440);

      // 5b. Non-parametric displacement surface: Pass 1 queues 440->520, Pass 2 restores 440 before rAF -> 0 rebuilds
      const dispEl = document.createElement('div');
      mockRect(dispEl, { top: 20, left: 360, width: 320, height: 440 });
      document.body.appendChild(dispEl);
      const hDisp = engine.attachSurface(dispEl, {
        refractionMode: 'displacement',
        params: { cornerRadius: 20, squircleExponent: 2.0 },
        viewportCulling: false,
      });
      expect(hDisp.getDiagnostics().parametricActive).toBe(false);
      const dispOrigId = hDisp.getDiagnostics().filterId;
      const dispRebuilds0 = hDisp.getDiagnostics().rebuildCount;
      const encDisp0 = canvasRec.getEncodeCount();

      mockRect(dispEl, { top: 20, left: 360, width: 320, height: 520 });
      ro!.trigger(dispEl, { borderBoxWidth: 320, borderBoxHeight: 520 });
      mockRect(dispEl, { top: 20, left: 360, width: 320, height: 440 });
      ro!.trigger(dispEl, { borderBoxWidth: 320, borderBoxHeight: 440 });
      raf!.flushAll();

      expect(hDisp.getDiagnostics().height, 'displacement surface must stay at 440px').toBe(440);
      expect(hDisp.getDiagnostics().filterId).toBe(dispOrigId);
      expect(hDisp.getDiagnostics().rebuildCount).toBe(dispRebuilds0);
      expect(canvasRec.getEncodeCount()).toBe(encDisp0);

      // 5c. Shared (refCount === 2) parametric surface: Pass 1 queues 440->520, Pass 2 restores 440 before rAF -> stays shared, 0 rebuilds!
      const sharedHostA = document.createElement('div');
      mockLayoutBox(sharedHostA, { width: 320, height: 440 });
      const sharedA = document.createElement('div');
      sharedA.setAttribute('data-apogee-glass-plate', '1');
      mockLayoutBox(sharedA, { width: 320, height: 440 });
      sharedHostA.appendChild(sharedA);

      const sharedB = document.createElement('div');
      mockLayoutBox(sharedB, { width: 320, height: 440 });
      document.body.append(sharedHostA, sharedB);

      const hSharedA = engine.attachSurface(sharedA, {
        preset: 'ide-dark-card',
        params: { squircleExponent: 2.0 },
        viewportCulling: false,
      });
      const hSharedB = engine.attachSurface(sharedB, {
        preset: 'ide-dark-card',
        params: { squircleExponent: 2.0 },
        viewportCulling: false,
      });

      expect(hSharedA.getDiagnostics().parametricActive).toBe(true);
      const sharedId = hSharedA.getDiagnostics().filterId;
      expect(hSharedB.getDiagnostics().filterId).toBe(sharedId);
      expect(hSharedA.getDiagnostics().sharedFilterRefCount).toBe(2);

      const sharedRebuildsA0 = hSharedA.getDiagnostics().rebuildCount;
      const sharedRebuildsB0 = hSharedB.getDiagnostics().rebuildCount;
      const encShared0 = canvasRec.getEncodeCount();

      // Pass 1: queue (320, 520) on sharedA -> deferred to rAF because refCount > 1
      mockLayoutBox(sharedA, { width: 320, height: 520 });
      ro!.trigger(sharedA, { borderBoxWidth: 320, borderBoxHeight: 520 });
      expect(hSharedA.getDiagnostics().height).toBe(440);
      expect(hSharedA.getDiagnostics().filterId).toBe(sharedId);
      expect(raf!.pendingCount()).toBeGreaterThan(0);

      // Pass 2 (BEFORE rAF!): restore (320, 440)
      mockLayoutBox(sharedA, { width: 320, height: 440 });
      ro!.trigger(sharedA, { borderBoxWidth: 320, borderBoxHeight: 440 });

      raf!.flushAll();
      expect(hSharedA.getDiagnostics().height, 'shared refCount=2 must stay at 440px').toBe(440);
      expect(hSharedA.getDiagnostics().filterId, 'shared refCount=2 keeps shared filterId').toBe(sharedId);
      expect(hSharedA.getDiagnostics().sharedFilterRefCount).toBe(2);
      expect(hSharedA.getDiagnostics().rebuildCount, 'shared refCount=2 0 rebuilds').toBe(sharedRebuildsA0);
      expect(hSharedB.getDiagnostics().rebuildCount).toBe(sharedRebuildsB0);
      expect(canvasRec.getEncodeCount()).toBe(encShared0);
      expect(getFilterBoxHeight(document.getElementById(sharedId)!)).toBe(440);

      // 5d. Cross-invariant: SmoothHeight Frame-0 on a shared (refCount === 2) parametric surface
      smoothShared = attachSmoothHeight(sharedHostA);
      mockLayoutBox(sharedHostA, { width: 320, height: 520 });
      mockLayoutBox(sharedA, { width: 320, height: 520 });
      ro!.triggerBatch([
        { el: sharedA, borderBoxWidth: 320, borderBoxHeight: 520 },
        { el: sharedHostA, borderBoxWidth: 320, borderBoxHeight: 520 },
      ]);
      raf!.flushAll();
      expect(hSharedA.getDiagnostics().height, 'shared Frame-0 intercepted -> 440px').toBe(440);
      expect(hSharedA.getDiagnostics().filterId).toBe(sharedId);
      expect(hSharedA.getDiagnostics().sharedFilterRefCount).toBe(2);
      expect(hSharedA.getDiagnostics().rebuildCount).toBe(sharedRebuildsA0);
      expect(canvasRec.getEncodeCount()).toBe(encShared0);
      smoothShared.dispose();
      smoothShared = null;

      // 5e. Stale pendingResize cancelled cleanly on viewport culling (culledByViewport = true) + Pass 2 resize
      //     (tested on BOTH hollow-rect AND shared refCount === 2 parametric surface!)
      const cullHollow = document.createElement('div');
      mockRect(cullHollow, { top: 40, left: 720, width: 320, height: 440 });
      const cullSharedA = document.createElement('div');
      mockRect(cullSharedA, { top: 40, left: 1060, width: 320, height: 440 });
      const cullSharedB = document.createElement('div');
      mockRect(cullSharedB, { top: 500, left: 1060, width: 320, height: 440 });
      document.body.append(cullHollow, cullSharedA, cullSharedB);

      const hCullHollow = engine.attachSurface(cullHollow, {
        shape: { kind: 'hollow-rect', inset: 20 },
        params: { cornerRadius: 20, squircleExponent: 2.0 },
        viewportCulling: true,
      });
      const hCullSharedA = engine.attachSurface(cullSharedA, {
        preset: 'ide-dark-card',
        params: { squircleExponent: 2.0 },
        viewportCulling: true,
      });
      const hCullSharedB = engine.attachSurface(cullSharedB, {
        preset: 'ide-dark-card',
        params: { squircleExponent: 2.0 },
        viewportCulling: true,
      });
      expect(hCullSharedA.getDiagnostics().filterId).toBe(hCullSharedB.getDiagnostics().filterId);

      const encCull0 = canvasRec.getEncodeCount();

      // Pass 1: queue (320, 520) on both while visible (deferred to rAF)
      mockRect(cullHollow, { top: 40, left: 720, width: 320, height: 520 });
      mockRect(cullSharedA, { top: 40, left: 1060, width: 320, height: 520 });
      ro!.trigger(cullHollow, { borderBoxWidth: 320, borderBoxHeight: 520 });
      ro!.trigger(cullSharedA, { borderBoxWidth: 320, borderBoxHeight: 520 });
      expect(raf!.pendingCount()).toBeGreaterThan(0);

      // Cull both via IntersectionObserver BEFORE rAF fires, then deliver Pass 2 resize while culled!
      io!.setIntersecting(cullHollow, false);
      io!.setIntersecting(cullSharedA, false);
      expect(hCullHollow.getDiagnostics().culledByViewport).toBe(true);
      expect(hCullSharedA.getDiagnostics().culledByViewport).toBe(true);
      const chRebuildsAfterCull = hCullHollow.getDiagnostics().rebuildCount;
      const csRebuildsAfterCull = hCullSharedA.getDiagnostics().rebuildCount;
      const encAfterCull = canvasRec.getEncodeCount();
      expect(encAfterCull, 'culling itself must do 0 PNG encodes').toBe(encCull0);

      mockRect(cullHollow, { top: 40, left: 720, width: 320, height: 440 });
      mockRect(cullSharedA, { top: 40, left: 1060, width: 320, height: 440 });
      ro!.trigger(cullHollow, { borderBoxWidth: 320, borderBoxHeight: 440 });
      ro!.trigger(cullSharedA, { borderBoxWidth: 320, borderBoxHeight: 440 });

      // Flush rAF while culled -> stale (320, 520) MUST be cancelled cleanly (0 rebuilds, 0 encodes, stays culled!)
      raf!.flushAll();
      expect(hCullHollow.getDiagnostics().culledByViewport).toBe(true);
      expect(hCullSharedA.getDiagnostics().culledByViewport).toBe(true);
      expect(hCullHollow.getDiagnostics().rebuildCount, 'culled hollow: 0 rebuilds on stale rAF').toBe(
        chRebuildsAfterCull
      );
      expect(hCullSharedA.getDiagnostics().rebuildCount, 'culled shared: 0 rebuilds on stale rAF').toBe(
        csRebuildsAfterCull
      );
      expect(hCullHollow.getDiagnostics().height, 'culled hollow: height did not teleport to 520').toBe(440);
      expect(hCullSharedA.getDiagnostics().height, 'culled shared: height did not teleport to 520').toBe(440);
      expect(canvasRec.getEncodeCount(), 'culled stale rAF: 0 encodes').toBe(encAfterCull);
      expect(['', 'none']).toContain(cullHollow.style.backdropFilter);
      expect(['', 'none']).toContain(cullSharedA.style.backdropFilter);

      // Re-enter viewport at actual current DOM height (440) -> MUST NOT resurrect stale 520!
      io!.setIntersecting(cullHollow, true);
      io!.setIntersecting(cullSharedA, true);
      raf!.flushAll();
      expect(hCullHollow.getDiagnostics().culledByViewport).toBe(false);
      expect(hCullSharedA.getDiagnostics().culledByViewport).toBe(false);
      expect(hCullHollow.getDiagnostics().height, 'hollow re-entry uses real 440, not stale 520').toBe(440);
      expect(hCullSharedA.getDiagnostics().height, 'shared re-entry uses real 440, not stale 520').toBe(440);

      // Also test culling WITHOUT a Pass 2 RO resize on BOTH hollow-rect and shared refCount===2:
      // Pass 1 queues 520 -> cull -> rAF flush -> restore rect 440 -> re-enter -> MUST NOT apply stale 520!
      mockRect(cullHollow, { top: 40, left: 720, width: 320, height: 520 });
      mockRect(cullSharedA, { top: 40, left: 1060, width: 320, height: 520 });
      ro!.trigger(cullHollow, { borderBoxWidth: 320, borderBoxHeight: 520 });
      ro!.trigger(cullSharedA, { borderBoxWidth: 320, borderBoxHeight: 520 });
      io!.setIntersecting(cullHollow, false);
      io!.setIntersecting(cullSharedA, false);
      const heightRightAfterCull = hCullHollow.getDiagnostics().height;
      const sharedHeightRightAfterCull = hCullSharedA.getDiagnostics().height;
      const chRebuildsBeforeRaf = hCullHollow.getDiagnostics().rebuildCount;
      const csRebuildsBeforeRaf = hCullSharedA.getDiagnostics().rebuildCount;
      const encBeforeCullRaf = canvasRec.getEncodeCount();
      raf!.flushAll();
      const heightAfterCullRaf = hCullHollow.getDiagnostics().height;
      const sharedHeightAfterCullRaf = hCullSharedA.getDiagnostics().height;
      expect(hCullHollow.getDiagnostics().rebuildCount).toBe(chRebuildsBeforeRaf);
      expect(hCullSharedA.getDiagnostics().rebuildCount).toBe(csRebuildsBeforeRaf);
      expect(canvasRec.getEncodeCount()).toBe(encBeforeCullRaf);

      mockRect(cullHollow, { top: 40, left: 720, width: 320, height: 440 });
      mockRect(cullSharedA, { top: 40, left: 1060, width: 320, height: 440 });
      io!.setIntersecting(cullHollow, true);
      io!.setIntersecting(cullSharedA, true);
      const heightRightAfterReenter = hCullHollow.getDiagnostics().height;
      const sharedHeightRightAfterReenter = hCullSharedA.getDiagnostics().height;
      raf!.flushAll();
      expect(
        hCullHollow.getDiagnostics().height,
        `hollow re-entry after cull without Pass 2 must not apply stale 520 (afterCull=${heightRightAfterCull}, afterCullRaf=${heightAfterCullRaf}, afterReenter=${heightRightAfterReenter})`
      ).toBe(440);
      expect(
        hCullSharedA.getDiagnostics().height,
        `shared re-entry after cull without Pass 2 must not apply stale 520 (afterCull=${sharedHeightRightAfterCull}, afterCullRaf=${sharedHeightAfterCullRaf}, afterReenter=${sharedHeightRightAfterReenter})`
      ).toBe(440);

      // 5f. Pass 1 queues 520 -> Pass 2 collapses to (0, 0) before rAF -> stale 520 cancelled cleanly
      const collapseRebuilds0 = hHollow.getDiagnostics().rebuildCount;
      mockRect(hollowEl, { top: 20, left: 20, width: 320, height: 520 });
      ro!.trigger(hollowEl, { borderBoxWidth: 320, borderBoxHeight: 520 });
      mockRect(hollowEl, { top: 20, left: 20, width: 0, height: 0 });
      ro!.trigger(hollowEl, { borderBoxWidth: 0, borderBoxHeight: 0 });
      raf!.flushAll();
      expect(hHollow.getDiagnostics().rebuildCount, '0x0 collapse before rAF must cancel stale 520').toBe(collapseRebuilds0);
      expect(hHollow.getDiagnostics().height).toBe(440);

      // 5g. Explicit updateGeometry() / dispose() supersedes queued pendingResize before rAF
      mockRect(hollowEl, { top: 20, left: 20, width: 320, height: 520 });
      ro!.trigger(hollowEl, { borderBoxWidth: 320, borderBoxHeight: 520 });
      mockRect(hollowEl, { top: 20, left: 20, width: 320, height: 470 });
      hHollow.updateGeometry({ width: 320, height: 470 });
      raf!.flushAll();
      expect(hHollow.getDiagnostics().height, 'updateGeometry(470) must supersede queued 520').toBe(470);

      mockRect(dispEl, { top: 20, left: 360, width: 320, height: 560 });
      ro!.trigger(dispEl, { borderBoxWidth: 320, borderBoxHeight: 560 });
      hDisp.dispose();
      expect(() => raf!.flushAll()).not.toThrow();

      hHollow.dispose();
      hSharedA.dispose();
      hSharedB.dispose();
      hCullHollow.dispose();
      hCullSharedA.dispose();
      hCullSharedB.dispose();
      expect(document.querySelectorAll('svg[data-apogee-owned="1"] defs > filter')).toHaveLength(0);
    } finally {
      smoothShared?.dispose();
      engine.dispose();
    }
    expect(ro!.activeInstances()).toBe(0);
  });
});

describe('Adversarial: Pre-Paint Synchronous Point-Light Flush, SmoothHeight Frame-0 Ordering & Stale-Box Reconciliation', () => {
  let ro: ControlledResizeObserverHarness | null = null;
  let io: ControlledIntersectionObserverHarness | null = null;
  let raf: ManualRafHarness | null = null;
  let waapi: WaapiMockHarness | null = null;
  let gfx: UnderlayGraphicsRecorder | null = null;
  const origDprDesc = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');

  const setDpr = (dpr: number): void => {
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: dpr });
  };

  const restoreDpr = (): void => {
    if (origDprDesc) {
      Object.defineProperty(window, 'devicePixelRatio', origDprDesc);
    } else {
      delete (window as unknown as Record<string, unknown>).devicePixelRatio;
    }
  };

  const dispatchPointerMove = (clientX: number, clientY: number): void => {
    const ev = new Event('pointermove', { bubbles: true }) as PointerEvent;
    Object.defineProperty(ev, 'clientX', { value: clientX });
    Object.defineProperty(ev, 'clientY', { value: clientY });
    document.dispatchEvent(ev);
  };

  const getFilterBoxHeight = (filterEl: Element): number => {
    const y = Number(filterEl.getAttribute('y') ?? 0);
    const h = Number(filterEl.getAttribute('height') ?? 0);
    return Math.round((h + 2 * y) * 100) / 100;
  };

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    setViewportSize(1440, 1000);
    setDpr(1);
    ro = installControlledResizeObserver();
    io = installControlledIntersectionObserver();
    raf = installSoftGlassManualRaf();
    waapi = installWaapiMock();
  });

  afterEach(() => {
    vi.useRealTimers();
    while (getSharedSoftGlassRefCount(document) > 0) {
      releaseSharedSoftGlassEngine(document);
    }
    clearSoftGlassModuleCaches();
    gfx?.restore();
    gfx = null;
    waapi?.restore();
    waapi = null;
    raf?.restore();
    raf = null;
    io?.restore();
    io = null;
    ro?.restore();
    ro = null;
    restoreDpr();
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('1. SmoothHeight invokes element.animate() strictly BEFORE onAnimationStateChange(true) so layout queries & point-light sync observe keyframe-0 fromH, supports re-entrant cancel, and cleans up safely when element.animate() throws', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    gfx = installUnderlayGraphicsMock({ allowWebGL2: true });

    const composerHost = document.createElement('div');
    const composerPlate = document.createElement('div');
    composerPlate.setAttribute('data-apogee-glass-plate', '1');
    const composerBottom = 960;
    const setComposerH = (h: number) => {
      mockLayoutBox(composerHost, { top: composerBottom - h, left: 240, width: 960, height: h });
      mockLayoutBox(composerPlate, { top: composerBottom - h, left: 240, width: 960, height: h });
    };
    setComposerH(80);
    composerHost.appendChild(composerPlate);
    document.body.appendChild(composerHost);

    const engine = createSoftGlassEngine(document, { sdfMapMode: 'data-url' });
    let smooth: SmoothHeightHandle | null = null;
    try {
      const hPlate = engine.attachSurface(composerPlate, {
        params: { cornerRadius: 20, squircleExponent: 2.0 },
        pointLightLayer: 'local-underlay',
        viewportCulling: false,
      });
      engine.setPointLightCursor(600, 910, true, true);
      const localCanvas = composerHost.querySelector<HTMLCanvasElement>(':scope > .sg-point-light-local')!;
      expect(localCanvas).not.toBeNull();
      expect(localCanvas.style.height).toBe('92px');

      // Chromium-faithful WAAPI mock: calling element.animate([{height: fromH}, {height: toH}])
      // immediately snaps live layout geometry back to keyframe-0 `fromH` before animate() returns.
      const orderLog: string[] = [];
      const observedInCallback: Array<{
        animating: boolean;
        animateCallsSoFar: number;
        offsetH: number;
        rectH: number;
        hasAttr: boolean;
        isAnimating: boolean;
        canvasCssH: string;
        quadH: number | null;
      }> = [];

      waapi!.onAnimate = (el, keyframes) => {
        const kf0H = Number.parseFloat(String(keyframes[0]?.height ?? ''));
        if (el === composerHost && Number.isFinite(kf0H) && kf0H > 0) {
          setComposerH(kf0H);
        }
        orderLog.push(`animate:${keyframes[0]?.height}->${keyframes[1]?.height}`);
      };

      smooth = attachSmoothHeight(composerHost, {
        durationMs: 190,
        clipMode: 'composer-flex',
        onAnimationStateChange: (animating) => {
          orderLog.push(`state:${animating}`);
          gfx!.draws.length = 0;
          if (animating) {
            engine.notifySurfacePositionChanged(composerPlate);
          }
          const latestDraw = gfx!.draws.filter((d) => d.renderRole === 3 && d.quadRect[2] === 960).at(-1) ?? null;
          observedInCallback.push({
            animating,
            animateCallsSoFar: waapi!.calls.length,
            offsetH: composerHost.offsetHeight,
            rectH: composerHost.getBoundingClientRect().height,
            hasAttr: composerHost.getAttribute('data-apogee-smooth-height') === '1',
            isAnimating: smooth!.isAnimating(),
            canvasCssH: localCanvas.style.height,
            quadH: latestDraw ? latestDraw.quadRect[3] : null,
          });
        },
      });

      // 1a. Grow jump 80 -> 124px: animate() MUST run before onAnimationStateChange(true)
      setComposerH(124);
      ro!.triggerBatch([
        { el: composerPlate, borderBoxWidth: 960, borderBoxHeight: 124 },
        { el: composerHost, borderBoxWidth: 960, borderBoxHeight: 124 },
      ]);

      expect(orderLog).toEqual(['animate:80px->124px', 'state:true']);
      expect(observedInCallback).toHaveLength(1);
      expect(observedInCallback[0]).toEqual({
        animating: true,
        animateCallsSoFar: 1,
        offsetH: 80,
        rectH: 80,
        hasAttr: true,
        isAnimating: true,
        canvasCssH: '92px',
        quadH: 80,
      });
      expect(hPlate.getDiagnostics().height).toBe(80);
      expect(localCanvas.style.height).toBe('92px');

      // Settle at 124px
      setComposerH(124);
      ro!.triggerBatch([
        { el: composerPlate, borderBoxWidth: 960, borderBoxHeight: 124 },
        { el: composerHost, borderBoxWidth: 960, borderBoxHeight: 124 },
      ]);
      waapi!.calls[0].triggerFinish();
      expect(localCanvas.style.height).toBe('136px');

      // 1b. Shrink jump 124 -> 80px: animate() MUST run before onAnimationStateChange(true)
      orderLog.length = 0;
      observedInCallback.length = 0;
      setComposerH(80);
      ro!.triggerBatch([
        { el: composerPlate, borderBoxWidth: 960, borderBoxHeight: 80 },
        { el: composerHost, borderBoxWidth: 960, borderBoxHeight: 80 },
      ]);

      expect(orderLog).toEqual(['animate:124px->80px', 'state:true']);
      expect(observedInCallback).toHaveLength(1);
      expect(observedInCallback[0]).toEqual({
        animating: true,
        animateCallsSoFar: 2,
        offsetH: 124,
        rectH: 124,
        hasAttr: true,
        isAnimating: true,
        canvasCssH: '136px',
        quadH: 124,
      });
      waapi!.calls[1].triggerFinish();
      smooth.dispose();
      smooth = null;

      // 1c. Re-entrant setDisabled(true) / dispose() inside onAnimationStateChange(true) cleanly cancels
      //     the newly created Animation and fallback timer with zero residue.
      const reentrantHost = document.createElement('div');
      reentrantHost.style.setProperty('overflow', 'scroll', 'important');
      mockLayoutBox(reentrantHost, { top: 100, left: 100, width: 320, height: 100 });
      document.body.appendChild(reentrantHost);
      const reentrantStates: boolean[] = [];
      let reentrantHandle: SmoothHeightHandle | null = null;
      reentrantHandle = attachSmoothHeight(reentrantHost, {
        durationMs: 180,
        clipMode: 'overflow-clip',
        onAnimationStateChange: (animating) => {
          reentrantStates.push(animating);
          if (animating) {
            reentrantHandle!.setDisabled(true);
          }
        },
      });
      const callIdxBeforeReentrant = waapi!.calls.length;
      mockLayoutBox(reentrantHost, { top: 100, left: 100, width: 320, height: 180 });
      ro!.trigger(reentrantHost, { borderBoxWidth: 320, borderBoxHeight: 180 });
      expect(reentrantStates).toEqual([true, false]);
      expect(waapi!.calls[callIdxBeforeReentrant].cancelled).toBe(true);
      expect(reentrantHandle.isAnimating()).toBe(false);
      expect(reentrantHost.getAttribute('data-apogee-smooth-height')).toBeNull();
      expect(reentrantHost.style.getPropertyValue('overflow')).toBe('scroll');
      expect(reentrantHost.style.getPropertyPriority('overflow')).toBe('important');
      vi.advanceTimersByTime(400);
      expect(reentrantStates).toEqual([true, false]);
      reentrantHandle.dispose();

      // 1d. When element.animate() THROWS on initial jump:
      //     - MUST NOT throw
      //     - MUST NOT emit onAnimationStateChange(true)
      //     - MUST emit onAnimationStateChange(false)
      //     - MUST clean attributes & restore inline overflow + priority
      //     - MUST clear frame0Override so child glass plate updates to natural toH (124px)
      const throwHost = document.createElement('div');
      throwHost.style.setProperty('overflow', 'auto', 'important');
      mockLayoutBox(throwHost, { top: 200, left: 200, width: 420, height: 80 });
      const throwPlate = document.createElement('div');
      throwPlate.setAttribute('data-apogee-glass-plate', '1');
      mockLayoutBox(throwPlate, { top: 200, left: 200, width: 420, height: 80 });
      throwHost.appendChild(throwPlate);
      document.body.appendChild(throwHost);

      const hThrowPlate = engine.attachSurface(throwPlate, {
        params: { cornerRadius: 16, squircleExponent: 2.0 },
        pointLightLayer: 'local-underlay',
        viewportCulling: false,
      });

      const throwStates: boolean[] = [];
      const hThrowSmooth = attachSmoothHeight(throwHost, {
        durationMs: 180,
        clipMode: 'overflow-clip',
        onAnimationStateChange: (animating) => {
          throwStates.push(animating);
        },
      });

      try {
        waapi!.mode = 'throws';
        mockLayoutBox(throwHost, { top: 200, left: 200, width: 420, height: 124 });
        mockLayoutBox(throwPlate, { top: 200, left: 200, width: 420, height: 124 });

        expect(() => {
          ro!.triggerBatch([
            { el: throwPlate, borderBoxWidth: 420, borderBoxHeight: 124 },
            { el: throwHost, borderBoxWidth: 420, borderBoxHeight: 124 },
          ]);
        }).not.toThrow();

        expect(throwStates, 'animate() throw must NOT emit true, must emit false').toEqual([false]);
        expect(hThrowSmooth.isAnimating()).toBe(false);
        expect(throwHost.getAttribute('data-apogee-smooth-height')).toBeNull();
        expect(throwHost.getAttribute('data-apogee-smooth-height-mode')).toBeNull();
        expect(throwHost.style.getPropertyValue('overflow')).toBe('auto');
        expect(throwHost.style.getPropertyPriority('overflow')).toBe('important');
        expect(
          hThrowPlate.getDiagnostics().height,
          'cleared Frame-0 override lets child plate resize to 124px immediately'
        ).toBe(124);

        // Once WAAPI recovers, subsequent jump 124 -> 180 animates cleanly from 124px!
        waapi!.mode = 'normal';
        throwStates.length = 0;
        const attemptBeforeMidThrow = waapi!.attemptCount();
        // Throw on the SECOND attempt (mid-flight retarget), succeed on the FIRST (124 -> 180)
        waapi!.throwOnAttemptIndex = attemptBeforeMidThrow + 1;

        mockLayoutBox(throwHost, { top: 200, left: 200, width: 420, height: 180 });
        ro!.trigger(throwHost, { borderBoxWidth: 420, borderBoxHeight: 180 });
        expect(throwStates).toEqual([true]);
        expect(hThrowSmooth.isAnimating()).toBe(true);
        expect(waapi!.calls.at(-1)!.keyframes).toEqual([{ height: '124px' }, { height: '180px' }]);

        // Trigger mid-flight retarget where element.animate() throws!
        mockLayoutBox(throwHost, { top: 200, left: 200, width: 420, height: 220 });
        throwHost.dispatchEvent(new Event('input', { bubbles: true }));
        expect(() => raf!.flushOne()).not.toThrow();

        expect(throwStates, 'mid-flight retarget throw settles cleanly to false without duplicate true').toEqual([
          true,
          false,
        ]);
        expect(hThrowSmooth.isAnimating()).toBe(false);
        expect(throwHost.getAttribute('data-apogee-smooth-height')).toBeNull();
        expect(throwHost.getAttribute('data-apogee-smooth-height-mode')).toBeNull();
        expect(throwHost.style.getPropertyValue('overflow')).toBe('auto');
        expect(throwHost.style.getPropertyPriority('overflow')).toBe('important');
      } finally {
        waapi!.mode = 'normal';
        waapi!.throwOnAttemptIndex = null;
        hThrowSmooth.dispose();
        hThrowPlate.dispose();
      }
    } finally {
      smooth?.dispose();
      engine.dispose();
    }
  });

  it('2. GlassPointLightEngine endBatch(flushSync) preserves default deferred rAF coalescing while flushing single/nested/active-rAF endBatch(true) synchronously with sibling allGeometryDirty refresh and 0-draw guards', () => {
    gfx = installUnderlayGraphicsMock({ allowWebGL2: true });

    const makeCard = (top: number, left: number, width: number, height: number) => {
      const host = document.createElement('div');
      const plate = document.createElement('div');
      plate.setAttribute('data-apogee-glass-plate', '1');
      mockRect(plate, { top, left, width, height });
      host.appendChild(plate);
      document.body.appendChild(host);
      return { host, plate };
    };

    const composer = makeCard(880, 240, 960, 80);
    const siblingBar = makeCard(830, 240, 240, 32);
    const culledCard = makeCard(2400, 240, 300, 80);

    const makeDesc = (el: HTMLElement, w: number, h: number, culled = false) => ({
      element: el,
      enabled: true,
      pointLightLayer: 'local-underlay' as SoftGlassPointLightLayer,
      culledByViewport: culled,
      localWidth: w,
      localHeight: h,
      quantizedWidth: w,
      quantizedHeight: h,
      cornerRadius: 16,
      squircleExponent: 2.0,
      bevelWidth: 24,
      shape: { kind: 'rect' as const },
    });

    const pl = new GlassPointLightEngine(document, {
      enabled: true,
      intensity: 1.08,
      radius: 460,
    });

    try {
      pl.syncSurface(makeDesc(composer.plate, 960, 80, false));
      pl.syncSurface(makeDesc(siblingBar.plate, 240, 32, false));
      pl.syncSurface(makeDesc(culledCard.plate, 300, 80, true));

      // 2a. Zero-draw guard BEFORE cursor enters (envelope === 0 <= 0.002)
      gfx.draws.length = 0;
      pl.beginBatch();
      pl.syncSurface(makeDesc(composer.plate, 960, 84, false));
      pl.notifyPositionChanged();
      pl.endBatch(true);
      expect(gfx.draws, 'envelope=0 -> 0 draws on endBatch(true)').toHaveLength(0);
      expect(raf!.pendingCount()).toBe(0);

      // 2b. Zero-draw guard after non-immediate first cursor entry BEFORE first rAF tick (envelope still 0)
      pl.setCursor(360, 900, true, false);
      expect(pl.getStats().envelope).toBe(0);
      gfx.draws.length = 0;
      pl.beginBatch();
      pl.syncSurface(makeDesc(composer.plate, 960, 88, false));
      pl.endBatch(true);
      expect(gfx.draws, 'pre-first-rAF envelope=0 -> 0 draws on endBatch(true)').toHaveLength(0);

      // Settle cursor immediately over composer & siblingBar (envelope === 1, rafId === null)
      mockRect(composer.plate, { top: 880, left: 240, width: 960, height: 80 });
      pl.syncSurface(makeDesc(composer.plate, 960, 80, false));
      pl.setCursor(360, 900, true, true);
      expect(pl.getStats().active).toBe(false);
      expect(pl.getStats().envelope).toBe(1);
      expect(raf!.pendingCount()).toBe(0);

      // 2c. Stray unbalanced endBatch(true) & empty beginBatch()/endBatch(true) must NOT draw or poison default endBatch()
      gfx.draws.length = 0;
      pl.endBatch(true);
      pl.beginBatch();
      pl.endBatch(true);
      expect(gfx.draws).toHaveLength(0);

      // Default endBatch() (flushSync = false) MUST coalesce into 0 sync draws + 1 deferred rAF draw
      pl.beginBatch();
      mockRect(composer.plate, { top: 876, left: 240, width: 960, height: 84 });
      pl.syncSurface(makeDesc(composer.plate, 960, 84, false));
      pl.notifyPositionChanged(composer.plate);
      pl.endBatch();
      expect(gfx.draws, 'default endBatch(): 0 synchronous draws').toHaveLength(0);
      expect(raf!.pendingCount(), 'default endBatch(): 1 deferred rAF').toBe(1);

      // A subsequent endBatch(true) BEFORE that deferred rAF runs flushes synchronously AND cancels the redundant deferred rAF!
      pl.beginBatch();
      mockRect(composer.plate, { top: 872, left: 240, width: 960, height: 88 });
      pl.syncSurface(makeDesc(composer.plate, 960, 88, false));
      pl.endBatch(true);
      expect(gfx.draws, 'single endBatch(true): 1 coalesced sync render (2 lit surfaces)').toHaveLength(2);
      expect(raf!.pendingCount(), 'endBatch(true) cancels redundant deferred rAF').toBe(0);
      gfx.draws.length = 0;
      raf!.flushAll();
      expect(gfx.draws, 'no duplicate draw after cancelled deferred rAF').toHaveLength(0);

      // 2d. Nested batch order A: inner endBatch(true) -> outer endBatch(false) => 0 mid-batch draws, 1 sync draw on outer close!
      gfx.draws.length = 0;
      pl.beginBatch();
      pl.beginBatch();
      mockRect(composer.plate, { top: 868, left: 240, width: 960, height: 92 });
      pl.syncSurface(makeDesc(composer.plate, 960, 92, false));
      pl.endBatch(true);
      expect(gfx.draws, 'inner endBatch(true) inside outer batch: 0 draws mid-batch').toHaveLength(0);
      mockRect(composer.plate, { top: 864, left: 240, width: 960, height: 96 });
      pl.syncSurface(makeDesc(composer.plate, 960, 96, false));
      pl.endBatch(false);
      expect(gfx.draws, 'outer endBatch(false) honors inner flushSync: 1 coalesced sync render').toHaveLength(2);
      expect(gfx.draws.find((d) => d.quadRect[2] === 960)!.quadRect).toEqual([6, 6, 960, 96]);
      expect(raf!.pendingCount()).toBe(0);

      // 2e. Nested batch order B: inner endBatch(false) -> outer endBatch(true) => 0 mid-batch draws, 1 sync draw on outer close!
      gfx.draws.length = 0;
      pl.beginBatch();
      pl.beginBatch();
      mockRect(composer.plate, { top: 860, left: 240, width: 960, height: 100 });
      pl.syncSurface(makeDesc(composer.plate, 960, 100, false));
      pl.endBatch(false);
      expect(gfx.draws, 'inner endBatch(false): 0 draws mid-batch').toHaveLength(0);
      mockRect(composer.plate, { top: 856, left: 240, width: 960, height: 104 });
      pl.syncSurface(makeDesc(composer.plate, 960, 104, false));
      pl.endBatch(true);
      expect(gfx.draws, 'outer endBatch(true): 1 coalesced sync render').toHaveLength(2);
      expect(gfx.draws.find((d) => d.quadRect[2] === 960)!.quadRect).toEqual([6, 6, 960, 104]);

      // 2f. Active damping rAF loop (rafId !== null) + untouched sibling shift:
      //     endBatch(true) MUST still draw synchronously before rAF AND refresh sibling's shifted uLightPos via allGeometryDirty!
      pl.setCursor(420, 895, true, false); // starts damping loop (rafId !== null) while envelope === 1
      expect(pl.getStats().active).toBe(true);
      expect(raf!.pendingCount()).toBe(1);
      const curXBeforeBatch = pl.getStats().currentX;
      const curYBeforeBatch = pl.getStats().currentY;

      gfx.draws.length = 0;
      pl.beginBatch();
      // Composer grows to 116px (top 844), pushing siblingBar up from top=830 to top=794 WITHOUT calling syncSurface on siblingBar!
      mockRect(composer.plate, { top: 844, left: 240, width: 960, height: 116 });
      mockRect(siblingBar.plate, { top: 794, left: 240, width: 240, height: 32 });
      pl.syncSurface(makeDesc(composer.plate, 960, 116, false));
      pl.endBatch(true);

      // Strictly BEFORE rAF flushes:
      expect(gfx.draws, 'active-rAF endBatch(true): 1 synchronous pre-paint draw for both surfaces').toHaveLength(2);
      const composerDraw = gfx.draws.find((d) => d.quadRect[2] === 960)!;
      const siblingDraw = gfx.draws.find((d) => d.quadRect[2] === 240)!;
      expect(composerDraw.quadRect).toEqual([6, 6, 960, 116]);
      expect(composer.host.querySelector<HTMLCanvasElement>(':scope > .sg-point-light-local')!.style.height).toBe('128px');
      expect(siblingDraw.lightPos, 'untouched sibling uLightPos updated via allGeometryDirty in same pre-paint frame').toEqual([
        curXBeforeBatch - 240 + 6,
        curYBeforeBatch - 794 + 6,
      ]);
      // Damping rAF loop remains alive and finishes cleanly
      expect(pl.getStats().active).toBe(true);
      raf!.flushAll(60, 40);
      expect(pl.getStats().active).toBe(false);

      // 2g. Culled surface only updates inside endBatch(true) -> 0 draws
      gfx.draws.length = 0;
      pl.beginBatch();
      mockRect(culledCard.plate, { top: 2400, left: 240, width: 320, height: 110 });
      pl.syncSurface(makeDesc(culledCard.plate, 320, 110, true));
      pl.endBatch(true);
      expect(gfx.draws, 'culled surface update inside endBatch(true): 0 draws').toHaveLength(0);

      // 2h. Suspended engine -> 0 draws on endBatch(true), and resuming must not leak stale flushSync flag
      pl.setSuspended(true);
      gfx.draws.length = 0;
      pl.beginBatch();
      mockRect(composer.plate, { top: 836, left: 240, width: 960, height: 124 });
      pl.syncSurface(makeDesc(composer.plate, 960, 124, false));
      pl.notifyPositionChanged();
      pl.endBatch(true);
      expect(gfx.draws, 'suspended endBatch(true): 0 draws').toHaveLength(0);
      pl.setSuspended(false);
      raf!.flushAll(60, 40);

      // 2i. envelope <= 0.002 after pointer leaves -> 0 draws on endBatch(true)
      pl.setCursor(420, 895, false, true);
      expect(pl.getStats().envelope).toBe(0);
      gfx.draws.length = 0;
      pl.beginBatch();
      mockRect(composer.plate, { top: 880, left: 240, width: 960, height: 80 });
      pl.syncSurface(makeDesc(composer.plate, 960, 80, false));
      pl.notifyPositionChanged();
      pl.endBatch(true);
      expect(gfx.draws, 'exited envelope=0 endBatch(true): 0 draws').toHaveLength(0);

      // 2j. Disabled config -> 0 draws on endBatch(true)
      pl.setCursor(420, 895, true, true);
      pl.updateConfig({ enabled: false });
      gfx.draws.length = 0;
      pl.beginBatch();
      pl.syncSurface(makeDesc(composer.plate, 960, 90, false));
      pl.endBatch(true);
      expect(gfx.draws, 'disabled config endBatch(true): 0 draws').toHaveLength(0);
    } finally {
      pl.dispose();
    }

    // 2k. Disposed engine -> safe no-op, 0 draws, 0 throws
    gfx.draws.length = 0;
    expect(() => {
      pl.beginBatch();
      pl.endBatch(true);
    }).not.toThrow();
    expect(gfx.draws).toHaveLength(0);
  });

  it('3. GlassPointLightEngine reconcileSurfaceBoxIfStale() is an O(1) no-op within <=1.5px tolerance, reconciles >1.5px divergence (direct, batched & active-rAF) with sibling refresh, and safely ignores invalid/culled/suspended/disposed inputs', () => {
    gfx = installUnderlayGraphicsMock({ allowWebGL2: true });

    const makeCard = (top: number, left: number, width: number, height: number) => {
      const host = document.createElement('div');
      const plate = document.createElement('div');
      plate.setAttribute('data-apogee-glass-plate', '1');
      mockRect(plate, { top, left, width, height });
      host.appendChild(plate);
      document.body.appendChild(host);
      return { host, plate };
    };

    const composer = makeCard(880, 240, 960, 80);
    const siblingBar = makeCard(830, 240, 240, 32);
    const culledCard = makeCard(880, 240, 300, 80);
    const disabledCard = makeCard(880, 240, 300, 80);
    const farCard = makeCard(10, 10, 120, 40); // outside cursor radius=460 -> never rendered (rectWidth/Height === 0)
    const unknownEl = document.createElement('div');

    const makeDesc = (el: HTMLElement, w: number, h: number, opts?: { culled?: boolean; enabled?: boolean }) => ({
      element: el,
      enabled: opts?.enabled ?? true,
      pointLightLayer: 'local-underlay' as SoftGlassPointLightLayer,
      culledByViewport: opts?.culled ?? false,
      localWidth: w,
      localHeight: h,
      quantizedWidth: w,
      quantizedHeight: h,
      cornerRadius: 16,
      squircleExponent: 2.0,
      bevelWidth: 24,
      shape: { kind: 'rect' as const },
    });

    const pl = new GlassPointLightEngine(document, {
      enabled: true,
      intensity: 1.08,
      radius: 460,
    });

    try {
      pl.syncSurface(makeDesc(composer.plate, 960, 80));
      pl.syncSurface(makeDesc(siblingBar.plate, 240, 32));
      pl.syncSurface(makeDesc(culledCard.plate, 300, 80, { culled: true }));
      pl.syncSurface(makeDesc(disabledCard.plate, 300, 80, { enabled: true }));
      pl.syncSurface(makeDesc(disabledCard.plate, 300, 80, { enabled: false }));
      pl.syncSurface(makeDesc(farCard.plate, 120, 40));

      pl.setCursor(400, 900, true, true);
      const localCanvas = composer.host.querySelector<HTMLCanvasElement>(':scope > .sg-point-light-local')!;
      expect(localCanvas.style.height).toBe('92px');

      // 3a. Within <= 1.5px tolerance -> strictly O(1) no-op (0 draws)
      gfx.draws.length = 0;
      for (const [w, h] of [
        [960, 80],
        [961.5, 80],
        [958.5, 80],
        [960, 81.5],
        [960, 78.5],
        [961.5, 81.5],
      ] as const) {
        pl.reconcileSurfaceBoxIfStale(composer.plate, w, h);
      }
      expect(gfx.draws, 'within <=1.5px tolerance: 0 draws').toHaveLength(0);

      // 3b. Never-rendered out-of-range surface (rectWidth===0, rectHeight===0) -> O(1) no-op (0 draws)
      pl.reconcileSurfaceBoxIfStale(farCard.plate, 120, 40);
      expect(gfx.draws, 'never-rendered surface: 0 draws').toHaveLength(0);

      // 3c. Invalid / non-finite / sub-2px / unknown / culled / disabled inputs -> 0 throws, 0 draws
      for (const [el, w, h] of [
        [composer.plate, Number.NaN, 80],
        [composer.plate, 960, Number.NaN],
        [composer.plate, Number.POSITIVE_INFINITY, 80],
        [composer.plate, 960, Number.NEGATIVE_INFINITY],
        [composer.plate, 0, 80],
        [composer.plate, 960, 0],
        [composer.plate, -50, 80],
        [composer.plate, 960, -50],
        [composer.plate, 1.99, 80],
        [composer.plate, 960, 1.99],
        [unknownEl, 960, 80],
        [culledCard.plate, 300, 120],
        [disabledCard.plate, 300, 120],
      ] as const) {
        expect(() => pl.reconcileSurfaceBoxIfStale(el, w, h)).not.toThrow();
      }
      expect(gfx.draws, 'invalid/unknown/culled/disabled inputs: 0 draws').toHaveLength(0);

      // 3d. Height divergence > 1.5px (stale render at 124px -> DOM snapped back to 80px + sibling back to top=830):
      //     Direct call (outside batch) reconciles synchronously!
      mockRect(composer.plate, { top: 836, left: 240, width: 960, height: 124 });
      mockRect(siblingBar.plate, { top: 786, left: 240, width: 240, height: 32 });
      pl.notifyPositionChanged();
      expect(localCanvas.style.height).toBe('136px');

      // DOM snaps back to 80px, sibling snaps back to top=830
      mockRect(composer.plate, { top: 880, left: 240, width: 960, height: 80 });
      mockRect(siblingBar.plate, { top: 830, left: 240, width: 240, height: 32 });
      gfx.draws.length = 0;
      pl.reconcileSurfaceBoxIfStale(composer.plate, 960, 80);

      expect(gfx.draws, 'height divergence direct reconcile: 1 sync render (2 surfaces)').toHaveLength(2);
      expect(localCanvas.style.height).toBe('92px');
      expect(gfx.draws.find((d) => d.quadRect[2] === 960)!.quadRect).toEqual([6, 6, 960, 80]);
      expect(gfx.draws.find((d) => d.quadRect[2] === 240)!.lightPos).toEqual([400 - 240 + 6, 900 - 830 + 6]);

      // 3e. Exact boundary > 1.5px on width AND height inside an outer default beginBatch()/endBatch(false)
      //     while damping rAF loop (rafId !== null) is active:
      //     0 draws inside batch, then outer endBatch(false) flushes synchronously!
      pl.setCursor(430, 896, true, false); // rafId !== null
      expect(pl.getStats().active).toBe(true);

      // Height boundary: |80 - 81.51| = 1.51 > 1.5
      mockRect(composer.plate, { top: 878.49, left: 240, width: 960, height: 81.51 });
      gfx.draws.length = 0;
      pl.beginBatch();
      pl.reconcileSurfaceBoxIfStale(composer.plate, 960, 81.51);
      expect(gfx.draws, 'batched reconcile: 0 mid-batch draws').toHaveLength(0);
      pl.endBatch(false);
      expect(gfx.draws, 'batched reconcile upgraded outer endBatch(false) to sync flush even with rafId!==null').toHaveLength(2);
      expect(gfx.draws.find((d) => d.quadRect[2] === 960)!.quadRect[3]).toBeCloseTo(81.51, 2);

      // Width boundary: |960 - 961.6| = 1.6 > 1.5
      mockRect(composer.plate, { top: 878.49, left: 240, width: 961.6, height: 81.51 });
      gfx.draws.length = 0;
      pl.reconcileSurfaceBoxIfStale(composer.plate, 961.6, 81.51);
      expect(gfx.draws, 'width divergence >1.5px triggers sync reconcile').toHaveLength(2);
      expect(gfx.draws.find((d) => d.quadRect[2] > 961)!.quadRect[2]).toBeCloseTo(961.6, 2);

      raf!.flushAll(60, 40);

      // 3f. Suspended engine & envelope <= 0.002 -> 0 draws even when diverged!
      mockRect(composer.plate, { top: 836, left: 240, width: 960, height: 124 });
      pl.notifyPositionChanged();
      mockRect(composer.plate, { top: 880, left: 240, width: 960, height: 80 });

      pl.setSuspended(true);
      gfx.draws.length = 0;
      pl.reconcileSurfaceBoxIfStale(composer.plate, 960, 80);
      expect(gfx.draws, 'suspended reconcile: 0 draws').toHaveLength(0);
      pl.setSuspended(false);
      raf!.flushAll(60, 40);

      pl.setCursor(430, 896, false, true);
      gfx.draws.length = 0;
      pl.reconcileSurfaceBoxIfStale(composer.plate, 960, 80);
      expect(gfx.draws, 'envelope=0 reconcile: 0 draws').toHaveLength(0);
    } finally {
      pl.dispose();
    }

    // 3g. Disposed engine -> 0 throws, 0 draws
    gfx.draws.length = 0;
    expect(() => pl.reconcileSurfaceBoxIfStale(composer.plate, 960, 80)).not.toThrow();
    expect(gfx.draws).toHaveLength(0);
  });

  it('4. SvgGlassFilterEngine + SmoothHeight recovers from pre-ResizeObserver rAF transient natural-height render on Frame 0 (grow 80->124 & shrink 124->80) via reconcileSurfaceBoxIfStale before Paint', () => {
    gfx = installUnderlayGraphicsMock({ allowWebGL2: true });

    const composerBottom = 960;
    const composerHost = document.createElement('div');
    const composerPlate = document.createElement('div');
    composerPlate.setAttribute('data-apogee-glass-plate', '1');
    composerHost.appendChild(composerPlate);

    const siblingHost = document.createElement('div');
    const siblingPlate = document.createElement('div');
    siblingPlate.setAttribute('data-apogee-glass-plate', '1');
    siblingHost.appendChild(siblingPlate);

    const setLayout = (composerH: number) => {
      const compTop = composerBottom - composerH;
      const sibTop = compTop - 50; // 18px gap above composer (32px tall pill)
      mockLayoutBox(composerHost, { top: compTop, left: 240, width: 960, height: composerH });
      mockLayoutBox(composerPlate, { top: compTop, left: 240, width: 960, height: composerH });
      mockLayoutBox(siblingHost, { top: sibTop, left: 240, width: 240, height: 32 });
      mockLayoutBox(siblingPlate, { top: sibTop, left: 240, width: 240, height: 32 });
    };
    setLayout(80);
    document.body.append(siblingHost, composerHost);

    // Chromium-faithful WAAPI keyframe-0 snap on element.animate()
    waapi!.onAnimate = (el, keyframes) => {
      if (el === composerHost) {
        const kf0H = Number.parseFloat(String(keyframes[0]?.height ?? ''));
        if (Number.isFinite(kf0H) && kf0H > 0) {
          setLayout(kf0H);
        }
      }
    };

    const engine = createSoftGlassEngine(document, { sdfMapMode: 'data-url' });
    let smooth: SmoothHeightHandle | null = null;
    try {
      const hComposer = engine.attachSurface(composerPlate, {
        params: { cornerRadius: 20, squircleExponent: 2.0 },
        pointLightLayer: 'local-underlay',
        viewportCulling: false,
      });
      const hSibling = engine.attachSurface(siblingPlate, {
        params: { cornerRadius: 12, squircleExponent: 2.0 },
        pointLightLayer: 'local-underlay',
        viewportCulling: false,
      });
      smooth = attachSmoothHeight(composerHost, { clipMode: 'composer-flex' });

      engine.setPointLightCursor(360, 900, true, true);
      const compCanvas = composerHost.querySelector<HTMLCanvasElement>(':scope > .sg-point-light-local')!;
      expect(compCanvas).not.toBeNull();
      expect(compCanvas.style.height).toBe('92px');
      const enc0 = gfx.getEncodeCount();

      // --- Phase A: Grow 80 -> 124px with Pre-RO rAF Race ---
      // 1. User is moving cursor over composer -> pointermove sets allGeometryDirty=true & starts rAF loop
      dispatchPointerMove(420, 895);
      expect(engine.getPointLightStats().active).toBe(true);

      // 2. Natural layout jumps to 124px BEFORE rAF & ResizeObserver run
      setLayout(124);

      // 3. Pre-ResizeObserver rAF tick runs first in browser frame -> transiently renders stale 124px box!
      gfx.draws.length = 0;
      raf!.flushOne();
      expect(compCanvas.style.height, 'pre-RO rAF transiently observed natural 124px').toBe('136px');
      expect(gfx.draws.find((d) => d.quadRect[2] === 960)!.quadRect).toEqual([6, 6, 960, 124]);
      expect(engine.getPointLightStats().active, 'damping loop still running').toBe(true);
      const curXAtRace = engine.getPointLightStats().currentX;
      const curYAtRace = engine.getPointLightStats().currentY;

      // 4. Same-frame ResizeObserver runs AFTER rAF and STRICTLY BEFORE Paint!
      //    Pass A (SmoothHeight) intercepts 80->124 & snaps DOM back to 80px;
      //    Pass B (SvgGlassFilterEngine) sees 80===record.height & calls reconcileSurfaceBoxIfStale -> endBatch(true)!
      gfx.draws.length = 0;
      ro!.triggerBatch([
        { el: composerPlate, borderBoxWidth: 960, borderBoxHeight: 124 },
        { el: composerHost, borderBoxWidth: 960, borderBoxHeight: 124 },
      ]);

      // Strictly BEFORE any subsequent rAF (i.e. before Paint!):
      expect(smooth.isAnimating()).toBe(true);
      expect(hComposer.getDiagnostics().height).toBe(80);
      expect(getFilterBoxHeight(document.getElementById(hComposer.getDiagnostics().filterId)!)).toBe(80);
      expect(gfx.getEncodeCount(), 'Frame-0 race recovery: 0 PNG encodes').toBe(enc0);
      expect(compCanvas.style.height, 'Frame-0 grow race reconciled back to 92px before Paint').toBe('92px');
      expect(compCanvas.height).toBe(92);
      const reconciledGrowComp = gfx.draws.filter((d) => d.renderRole === 3 && d.quadRect[2] === 960).at(-1)!;
      const reconciledGrowSib = gfx.draws.filter((d) => d.renderRole === 3 && d.quadRect[2] === 240).at(-1)!;
      expect(reconciledGrowComp.quadRect).toEqual([6, 6, 960, 80]);
      expect(reconciledGrowSib.lightPos![0]).toBeCloseTo(curXAtRace - 240 + 6, 2);
      expect(reconciledGrowSib.lightPos![1]).toBeCloseTo(curYAtRace - 830 + 6, 2);

      // Glide to 124px & finish
      for (const h of [96, 114, 124]) {
        setLayout(h);
        ro!.triggerBatch([
          { el: composerPlate, borderBoxWidth: 960, borderBoxHeight: h },
          { el: composerHost, borderBoxWidth: 960, borderBoxHeight: h },
        ]);
      }
      waapi!.calls[0].triggerFinish();
      raf!.flushAll(60, 40);
      expect(compCanvas.style.height).toBe('136px');
      expect(hComposer.getDiagnostics().height).toBe(124);
      expect(hSibling.getDiagnostics().height).toBe(32);

      // --- Phase B: Shrink 124 -> 80px with Pre-RO rAF Race ---
      dispatchPointerMove(380, 902);
      expect(engine.getPointLightStats().active).toBe(true);

      // Natural layout shrinks to 80px -> pre-RO rAF transiently clips local canvas to 92px!
      setLayout(80);
      gfx.draws.length = 0;
      raf!.flushOne();
      expect(compCanvas.style.height, 'pre-RO rAF transiently clipped to natural 80px').toBe('92px');
      expect(gfx.draws.find((d) => d.quadRect[2] === 960)!.quadRect).toEqual([6, 6, 960, 80]);
      const curXShrink = engine.getPointLightStats().currentX;
      const curYShrink = engine.getPointLightStats().currentY;

      // Same-frame ResizeObserver snaps DOM back to 124px and reconciles point-light BEFORE Paint!
      gfx.draws.length = 0;
      ro!.triggerBatch([
        { el: composerPlate, borderBoxWidth: 960, borderBoxHeight: 80 },
        { el: composerHost, borderBoxWidth: 960, borderBoxHeight: 80 },
      ]);

      expect(smooth.isAnimating()).toBe(true);
      expect(hComposer.getDiagnostics().height).toBe(124);
      expect(compCanvas.style.height, 'Frame-0 shrink race reconciled back to 136px before Paint').toBe('136px');
      expect(compCanvas.height).toBe(136);
      const reconciledShrinkComp = gfx.draws.filter((d) => d.renderRole === 3 && d.quadRect[2] === 960).at(-1)!;
      const reconciledShrinkSib = gfx.draws.filter((d) => d.renderRole === 3 && d.quadRect[2] === 240).at(-1)!;
      expect(reconciledShrinkComp.quadRect).toEqual([6, 6, 960, 124]);
      expect(reconciledShrinkSib.lightPos![0]).toBeCloseTo(curXShrink - 240 + 6, 2);
      expect(reconciledShrinkSib.lightPos![1]).toBeCloseTo(curYShrink - 786 + 6, 2);
      waapi!.calls[1].triggerFinish();
      raf!.flushAll(60, 40);

      // --- Phase C: ShadowRoot TreeScope local-underlay Pre-RO rAF Frame-0 Race ---
      const srHost = document.createElement('div');
      const sr = srHost.attachShadow({ mode: 'open' });
      const srPanel = document.createElement('div');
      const srPlate = document.createElement('div');
      srPlate.setAttribute('data-apogee-glass-plate', '1');
      srPanel.appendChild(srPlate);
      sr.appendChild(srPanel);
      document.body.appendChild(srHost);

      const setSrLayout = (hPx: number) => {
        mockLayoutBox(srPanel, { top: 200, left: 600, width: 340, height: hPx });
        mockLayoutBox(srPlate, { top: 200, left: 600, width: 340, height: hPx });
      };
      setSrLayout(160);

      const prevOnAnimate = waapi!.onAnimate;
      waapi!.onAnimate = (el, keyframes) => {
        prevOnAnimate?.(el, keyframes);
        if (el === srPanel) {
          const kf0H = Number.parseFloat(String(keyframes[0]?.height ?? ''));
          if (Number.isFinite(kf0H) && kf0H > 0) {
            setSrLayout(kf0H);
          }
        }
      };

      const hSr = engine.attachSurface(srPlate, {
        params: { cornerRadius: 16, squircleExponent: 2.0 },
        pointLightLayer: 'local-underlay',
        viewportCulling: false,
      });
      const hSrSmooth = attachSmoothHeight(srPanel, { clipMode: 'overflow-clip' });
      try {
        engine.setPointLightCursor(720, 260, true, true);
        const srCanvas = srPanel.querySelector<HTMLCanvasElement>(':scope > .sg-point-light-local')!;
        expect(srCanvas).not.toBeNull();
        expect(srCanvas.style.height).toBe('172px');

        dispatchPointerMove(740, 270);
        setSrLayout(240);
        gfx.draws.length = 0;
        raf!.flushOne();
        expect(srCanvas.style.height, 'ShadowRoot pre-RO rAF transiently observed 240px').toBe('252px');

        gfx.draws.length = 0;
        ro!.triggerBatch([
          { el: srPlate, borderBoxWidth: 340, borderBoxHeight: 240 },
          { el: srPanel, borderBoxWidth: 340, borderBoxHeight: 240 },
        ]);
        expect(hSrSmooth.isAnimating()).toBe(true);
        expect(hSr.getDiagnostics().height).toBe(160);
        expect(srCanvas.style.height, 'ShadowRoot Frame-0 race reconciled back to 172px before Paint').toBe('172px');
        expect(gfx.draws.filter((d) => d.renderRole === 3 && d.quadRect[2] === 340).at(-1)!.quadRect).toEqual([
          6,
          6,
          340,
          160,
        ]);
      } finally {
        hSrSmooth.dispose();
        hSr.dispose();
      }
      expect(gfx.getImageDataCalls).toBe(0);
    } finally {
      smooth?.dispose();
      engine.dispose();
    }
    expect(document.querySelectorAll('canvas')).toHaveLength(0);
  });

  it.each([
    { dpr: 1, mode: 'idle-0fps' as const },
    { dpr: 1, mode: 'active-raf' as const },
    { dpr: 1.25, mode: 'idle-0fps' as const },
    { dpr: 1.25, mode: 'active-raf' as const },
  ])(
    '5. SvgGlassFilterEngine + SmoothHeight keeps local-underlay canvas height=ceil((h+12)*dpr)/dpr, uQuadRect, and shifted sibling uLightPos 0-frame locked across grow (80->124) & shrink (124->80) at dpr=$dpr ($mode)',
    ({ dpr, mode }) => {
      setDpr(dpr);
      gfx = installUnderlayGraphicsMock({ allowWebGL2: true });

      const composerBottom = 960;
      const composerHost = document.createElement('div');
      const composerPlate = document.createElement('div');
      composerPlate.setAttribute('data-apogee-glass-plate', '1');
      composerHost.appendChild(composerPlate);

      const siblingHost = document.createElement('div');
      const siblingPlate = document.createElement('div');
      siblingPlate.setAttribute('data-apogee-glass-plate', '1');
      siblingHost.appendChild(siblingPlate);

      const setLayout = (composerH: number) => {
        const compTop = composerBottom - composerH;
        const sibTop = compTop - 50;
        mockLayoutBox(composerHost, { top: compTop, left: 240, width: 960, height: composerH });
        mockLayoutBox(composerPlate, { top: compTop, left: 240, width: 960, height: composerH });
        mockLayoutBox(siblingHost, { top: sibTop, left: 240, width: 240, height: 32 });
        mockLayoutBox(siblingPlate, { top: sibTop, left: 240, width: 240, height: 32 });
      };
      setLayout(80);
      document.body.append(siblingHost, composerHost);

      waapi!.onAnimate = (el, keyframes) => {
        if (el === composerHost) {
          const kf0H = Number.parseFloat(String(keyframes[0]?.height ?? ''));
          if (Number.isFinite(kf0H) && kf0H > 0) {
            setLayout(kf0H);
          }
        }
      };

      const expectedBackingH = (h: number) => Math.ceil((h + 12) * dpr);
      const expectedCssH = (h: number) => `${Math.ceil((h + 12) * dpr) / dpr}px`;

      const engine = createSoftGlassEngine(document, { sdfMapMode: 'data-url' });
      let smooth: SmoothHeightHandle | null = null;
      try {
        const hComposer = engine.attachSurface(composerPlate, {
          params: { cornerRadius: 20, squircleExponent: 2.0 },
          pointLightLayer: 'local-underlay',
          viewportCulling: false,
        });
        engine.attachSurface(siblingPlate, {
          params: { cornerRadius: 12, squircleExponent: 2.0 },
          pointLightLayer: 'local-underlay',
          viewportCulling: false,
        });
        smooth = attachSmoothHeight(composerHost, { clipMode: 'composer-flex' });

        // Hover pointer over Prompt Composer
        engine.setPointLightCursor(380, 905, true, true);
        const compCanvas = composerHost.querySelector<HTMLCanvasElement>(':scope > .sg-point-light-local')!;
        expect(compCanvas).not.toBeNull();
        expect(compCanvas.height).toBe(expectedBackingH(80));
        expect(compCanvas.style.height).toBe(expectedCssH(80));

        let cursorStep = 0;
        const ensurePointerMode = () => {
          if (mode === 'active-raf') {
            cursorStep += 1;
            dispatchPointerMove(380 + ((cursorStep % 2 === 0 ? 1 : -1) * 45), 905 - (cursorStep % 3) * 4);
            expect(engine.getPointLightStats().active, 'active-raf mode keeps rafId !== null').toBe(true);
          } else {
            expect(engine.getPointLightStats().active, 'idle-0fps mode keeps rafId === null').toBe(false);
          }
        };

        const runCycle = (label: string, fromH: number, targetH: number, glideFrames: readonly number[]) => {
          const callIdx = waapi!.calls.length;
          ensurePointerMode();

          // Frame 0: discrete layout jump -> SmoothHeight intercepts & snaps back to fromH
          setLayout(targetH);
          gfx!.draws.length = 0;
          ro!.triggerBatch([
            { el: composerPlate, borderBoxWidth: 960, borderBoxHeight: targetH },
            { el: composerHost, borderBoxWidth: 960, borderBoxHeight: targetH },
          ]);

          expect(waapi!.calls.length, `${label} Frame 0: WAAPI started`).toBe(callIdx + 1);
          expect(hComposer.getDiagnostics().height, `${label} Frame 0: glass at ${fromH}`).toBe(fromH);
          expect(compCanvas.height, `${label} Frame 0: backing height locked at ${fromH}`).toBe(expectedBackingH(fromH));
          expect(compCanvas.style.height, `${label} Frame 0: CSS height never flashes ${targetH}`).toBe(expectedCssH(fromH));
          expect(
            gfx!.draws.some((d) => d.renderRole === 3 && d.quadRect[2] === 960 && Math.abs(d.quadRect[3] - targetH) < 1),
            `${label} Frame 0: must never draw transient targetH=${targetH}`
          ).toBe(false);

          // Even after rAF runs on Frame 0, canvas & glass remain locked at fromH (zero teleport)
          if (mode === 'idle-0fps') {
            raf!.flushAll();
          } else {
            raf!.flushOne();
          }
          expect(compCanvas.style.height, `${label} post-rAF Frame 0: still ${fromH}`).toBe(expectedCssH(fromH));

          // Frame 1 through final glide frame: EVERY frame MUST update synchronously inside RO BEFORE rAF!
          for (const h of glideFrames) {
            ensurePointerMode();
            const statsNow = engine.getPointLightStats();
            setLayout(h);
            gfx!.draws.length = 0;
            ro!.triggerBatch([
              { el: composerPlate, borderBoxWidth: 960, borderBoxHeight: h },
              { el: composerHost, borderBoxWidth: 960, borderBoxHeight: h },
            ]);

            // Assert strictly BEFORE rAF flushes (0-frame lag!):
            expect(hComposer.getDiagnostics().height, `${label} h=${h}: sync glass height`).toBe(h);
            expect(compCanvas.height, `${label} h=${h}: sync canvas backing height before Paint`).toBe(
              expectedBackingH(h)
            );
            expect(compCanvas.style.height, `${label} h=${h}: sync canvas CSS height before Paint`).toBe(
              expectedCssH(h)
            );
            expect(compCanvas.previousSibling, `${label} h=${h}: anchored directly after plate`).toBe(composerPlate);

            const compDraws = gfx!.draws.filter((d) => d.renderRole === 3 && d.quadRect[2] === 960);
            const sibDraws = gfx!.draws.filter((d) => d.renderRole === 3 && d.quadRect[2] === 240);
            expect(compDraws, `${label} h=${h}: exactly 1 coalesced sync draw for composer`).toHaveLength(1);
            expect(sibDraws, `${label} h=${h}: exactly 1 coalesced sync draw for shifted sibling`).toHaveLength(1);
            expect(compDraws[0].quadRect, `${label} h=${h}: exact uQuadRect`).toEqual([6, 6, 960, h]);
            const expectedSibTop = composerBottom - h - 50;
            expect(sibDraws[0].lightPos![0], `${label} h=${h}: sibling uLightPos.x`).toBeCloseTo(
              statsNow.currentX - 240 + 6,
              2
            );
            expect(sibDraws[0].lightPos![1], `${label} h=${h}: sibling uLightPos.y co-aligned`).toBeCloseTo(
              statsNow.currentY - expectedSibTop + 6,
              2
            );

            if (mode === 'idle-0fps') {
              expect(raf!.pendingCount(), `${label} h=${h}: idle 0 FPS leaves 0 pending rAFs`).toBe(0);
            } else {
              raf!.flushOne();
            }
          }

          // Settle WAAPI animation
          waapi!.calls[callIdx].triggerFinish();
          expect(smooth!.isAnimating()).toBe(false);
          expect(compCanvas.height, `${label} settle: locked backing height`).toBe(expectedBackingH(targetH));
          expect(compCanvas.style.height, `${label} settle: locked CSS height`).toBe(expectedCssH(targetH));
          if (mode === 'idle-0fps') {
            expect(engine.getPointLightStats().active).toBe(false);
          }
        };

        // Grow 80 -> 124 (crossing 2 -> 3 GPU shells at 116px) and Shrink 124 -> 80
        runCycle('grow 80->124', 80, 124, [94, 108, 114, 116, 124]);
        runCycle('shrink 124->80', 124, 80, [110, 96, 84, 80]);

        // Finish any active damping loop -> returns cleanly to 0 FPS sleep
        raf!.flushAll(80, 40);
        expect(engine.getPointLightStats().active).toBe(false);
        expect(engine.getPointLightStats().fps).toBe(0);
        expect(gfx.getImageDataCalls).toBe(0);
      } finally {
        smooth?.dispose();
        engine.dispose();
      }
      expect(document.querySelectorAll('canvas')).toHaveLength(0);
      expect(document.querySelectorAll('svg[data-apogee-owned="1"]')).toHaveLength(0);
    }
  );
});

describe('Adversarial: W3C CSS Containing-Block Overflow Clipping, Per-Axis Overflow, display:contents, Individual Transforms & Stacking Contexts', () => {
  let gfx: UnderlayGraphicsRecorder | null = null;
  let raf: ManualRafHarness | null = null;
  const origDprDesc = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');

  const VP_W = 1440;
  const VP_H = 1000;

  const setDpr = (dpr: number): void => {
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: dpr });
  };

  const restoreDpr = (): void => {
    if (origDprDesc) {
      Object.defineProperty(window, 'devicePixelRatio', origDprDesc);
    } else {
      delete (window as unknown as Record<string, unknown>).devicePixelRatio;
    }
  };

  const makeDesc = (
    el: HTMLElement,
    width: number,
    height: number,
    layer: SoftGlassPointLightLayer
  ) => ({
    element: el,
    enabled: true,
    pointLightLayer: layer,
    culledByViewport: false,
    localWidth: width,
    localHeight: height,
    quantizedWidth: width,
    quantizedHeight: height,
    cornerRadius: 10,
    squircleExponent: 2.0,
    bevelWidth: 24,
    shape: { kind: 'rect' as const },
  });

  const dispatchPointerMove = (clientX: number, clientY: number): void => {
    const ev = new Event('pointermove', { bubbles: true }) as PointerEvent;
    Object.defineProperty(ev, 'clientX', { value: clientX });
    Object.defineProperty(ev, 'clientY', { value: clientY });
    document.dispatchEvent(ev);
  };

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    setViewportSize(VP_W, VP_H);
    setDpr(1);
    raf = installSoftGlassManualRaf();
    gfx = installUnderlayGraphicsMock({ allowWebGL2: true });
  });

  afterEach(() => {
    while (getSharedSoftGlassRefCount(document) > 0) {
      releaseSharedSoftGlassEngine(document);
    }
    clearSoftGlassModuleCaches();
    gfx?.restore();
    gfx = null;
    raf?.restore();
    raf = null;
    restoreDpr();
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it.each(['local-underlay', 'overlay'] as const)(
    '1a. position:fixed at ANY ancestor depth escapes intermediate overflow:auto/hidden/clip/scroll non-fixed-CB ancestors on %s layer (direct fixed, leaf-plate inside fixed wrapper, and 3-level nested fixed)',
    (layer) => {
      // Exact Model Picker nesting topology:
      // portal -> outerPositioner(abs, transform) -> parentMenu(rel, overflow:clip)
      //   -> panel(static, overflow:hidden) -> scrollContainer(static, overflow:auto)
      //     -> submenuPositioner(fixed, transform) -> submenuHost(rel) -> leafPlate(abs)
      //       -> level3Positioner(fixed, transform) -> level3Host(rel) -> level3Plate(abs)
      const portal = document.createElement('div');
      const outerPositioner = document.createElement('div');
      outerPositioner.style.position = 'absolute';
      outerPositioner.style.transform = 'matrix(1, 0, 0, 1, 100, 100)';
      outerPositioner.style.overflow = 'visible';
      mockRect(outerPositioner, { top: 100, left: 100, width: 320, height: 280 });

      const parentMenu = document.createElement('div');
      parentMenu.style.position = 'relative';
      parentMenu.style.setProperty('overflow', 'clip', 'important');
      mockRect(parentMenu, { top: 100, left: 100, width: 320, height: 280 });

      const panel = document.createElement('div');
      panel.style.overflow = 'hidden';
      mockRect(panel, { top: 100, left: 100, width: 320, height: 280 });

      const scrollContainer = document.createElement('div');
      scrollContainer.style.overflow = 'auto';
      mockRect(scrollContainer, { top: 100, left: 100, width: 320, height: 280 });

      const submenuPositioner = document.createElement('div');
      submenuPositioner.style.position = 'fixed';
      submenuPositioner.style.transform = 'matrix(1, 0, 0, 1, 500, 140)';
      submenuPositioner.style.overflow = 'visible';
      mockRect(submenuPositioner, { top: 140, left: 500, width: 200, height: 150 });

      const submenuHost = document.createElement('div');
      submenuHost.style.position = 'relative';
      submenuHost.style.overflow = 'visible';
      mockRect(submenuHost, { top: 140, left: 500, width: 200, height: 150 });

      const submenuPlate = document.createElement('div');
      submenuPlate.setAttribute('data-apogee-glass-plate', '1');
      submenuPlate.style.position = 'absolute';
      mockRect(submenuPlate, { top: 140, left: 500, width: 200, height: 150 });

      const level3Positioner = document.createElement('div');
      level3Positioner.style.position = 'fixed';
      level3Positioner.style.transform = 'matrix(1, 0, 0, 1, 740, 150)';
      level3Positioner.style.overflow = 'visible';
      mockRect(level3Positioner, { top: 150, left: 740, width: 170, height: 120 });

      const level3Host = document.createElement('div');
      level3Host.style.position = 'relative';
      level3Host.style.overflow = 'visible';
      mockRect(level3Host, { top: 150, left: 740, width: 170, height: 120 });

      const level3Plate = document.createElement('div');
      level3Plate.setAttribute('data-apogee-glass-plate', '1');
      level3Plate.style.position = 'absolute';
      mockRect(level3Plate, { top: 150, left: 740, width: 170, height: 120 });

      // Direct `position: fixed` surface inside `overflow: scroll` + `overflow: hidden` non-CB ancestors
      const directFixedScroller = document.createElement('div');
      directFixedScroller.style.overflow = 'scroll';
      mockRect(directFixedScroller, { top: 40, left: 40, width: 160, height: 120 });
      const directFixedSurface = document.createElement('div');
      directFixedSurface.style.position = 'fixed';
      mockRect(directFixedSurface, { top: 340, left: 520, width: 180, height: 110 });
      directFixedScroller.appendChild(directFixedSurface);

      level3Host.appendChild(level3Plate);
      level3Positioner.appendChild(level3Host);
      submenuHost.append(submenuPlate, level3Positioner);
      submenuPositioner.appendChild(submenuHost);
      scrollContainer.appendChild(submenuPositioner);
      panel.appendChild(scrollContainer);
      parentMenu.appendChild(panel);
      outerPositioner.appendChild(parentMenu);
      portal.appendChild(outerPositioner);
      document.body.append(portal, directFixedScroller);

      const pl = new GlassPointLightEngine(document, {
        enabled: true,
        intensity: 1.08,
        radius: 520,
      });

      try {
        pl.syncSurface(makeDesc(submenuPlate, 200, 150, layer));
        pl.syncSurface(makeDesc(level3Plate, 170, 120, layer));
        pl.syncSurface(makeDesc(directFixedSurface, 180, 110, layer));

        gfx!.draws.length = 0;
        gfx!.blits2d.length = 0;
        pl.setCursor(620, 220, true, true);

        expect(pl.getStats().visibleLitSurfaces).toBe(3);

        if (layer === 'local-underlay') {
          const role3Draws = gfx!.draws.filter((d) => d.renderRole === 3);
          expect(role3Draws).toHaveLength(3);

          const subDraw = role3Draws.find((d) => d.quadRect[2] === 200)!;
          const l3Draw = role3Draws.find((d) => d.quadRect[2] === 170)!;
          const directDraw = role3Draws.find((d) => d.quadRect[2] === 180)!;
          expect(subDraw.quadRect).toEqual([6, 6, 200, 150]);
          expect(subDraw.lightPos).toEqual([620 - 500 + 6, 220 - 140 + 6]);
          expect(l3Draw.quadRect).toEqual([6, 6, 170, 120]);
          expect(l3Draw.lightPos).toEqual([620 - 740 + 6, 220 - 150 + 6]);
          expect(directDraw.quadRect).toEqual([6, 6, 180, 110]);
          expect(directDraw.lightPos).toEqual([620 - 520 + 6, 220 - 340 + 6]);

          const subCanvas = submenuHost.querySelector<HTMLCanvasElement>(':scope > .sg-point-light-local')!;
          const l3Canvas = level3Host.querySelector<HTMLCanvasElement>(':scope > .sg-point-light-local')!;
          expect(subCanvas).not.toBeNull();
          expect(subCanvas.style.display).not.toBe('none');
          expect(subCanvas.style.width).toBe('212px');
          expect(subCanvas.style.height).toBe('162px');
          expect(l3Canvas).not.toBeNull();
          expect(l3Canvas.style.display).not.toBe('none');
          expect(l3Canvas.style.width).toBe('182px');
          expect(l3Canvas.style.height).toBe('132px');
          expect(gfx!.blits2d.some((b) => b.dstCanvas === subCanvas)).toBe(true);
          expect(gfx!.blits2d.some((b) => b.dstCanvas === l3Canvas)).toBe(true);
        } else {
          const dodgeDraws = gfx!.draws.filter((d) => d.renderRole === 1);
          const rimDraws = gfx!.draws.filter((d) => d.renderRole === 0);
          expect(dodgeDraws).toHaveLength(3);
          expect(rimDraws).toHaveLength(3);

          // Exact unclipped WebGL2 scissors (y inverted from VP_H=1000)
          const subDodge = dodgeDraws.find((d) => d.quadRect[0] === 500 && d.quadRect[2] === 200)!;
          const subRim = rimDraws.find((d) => d.quadRect[0] === 500 && d.quadRect[2] === 200)!;
          expect(subDodge.scissor).toEqual([500, VP_H - 290, 200, 150]);
          expect(subRim.scissor).toEqual([494, VP_H - 296, 212, 162]);

          const l3Dodge = dodgeDraws.find((d) => d.quadRect[0] === 740 && d.quadRect[2] === 170)!;
          const l3Rim = rimDraws.find((d) => d.quadRect[0] === 740 && d.quadRect[2] === 170)!;
          expect(l3Dodge.scissor).toEqual([740, VP_H - 270, 170, 120]);
          expect(l3Rim.scissor).toEqual([734, VP_H - 276, 182, 132]);

          const dirDodge = dodgeDraws.find((d) => d.quadRect[0] === 520 && d.quadRect[2] === 180)!;
          expect(dirDodge.scissor).toEqual([520, VP_H - 450, 180, 110]);
        }
      } finally {
        pl.dispose();
      }
    }
  );

  it('1b. position:fixed MUST STILL be clipped by every W3C fixed containing block with clipping overflow, MUST escape non-CB property values, and MUST propagate through an outer absolute fixed-CB', () => {
    const fixedCbTriggers: ReadonlyArray<{ label: string; apply: (el: HTMLElement) => void }> = [
      { label: 'transform:translateZ(0)', apply: (el) => { el.style.transform = 'translateZ(0)'; } },
      { label: 'transform:matrix(identity)', apply: (el) => { el.style.transform = 'matrix(1, 0, 0, 1, 0, 0)'; } },
      { label: 'translate:10px 0px', apply: (el) => { el.style.setProperty('translate', '10px 0px'); } },
      { label: 'rotate:1deg', apply: (el) => { el.style.setProperty('rotate', '1deg'); } },
      { label: 'scale:1', apply: (el) => { el.style.setProperty('scale', '1'); } },
      { label: 'filter:blur(2px)', apply: (el) => { el.style.filter = 'blur(2px)'; } },
      { label: 'perspective:800px', apply: (el) => { el.style.perspective = '800px'; } },
      { label: 'backdrop-filter:blur(4px)', apply: (el) => { el.style.setProperty('backdrop-filter', 'blur(4px)'); } },
      { label: 'contain:paint', apply: (el) => { el.style.setProperty('contain', 'paint'); } },
      { label: 'contain:layout', apply: (el) => { el.style.setProperty('contain', 'layout'); } },
      { label: 'contain:strict', apply: (el) => { el.style.setProperty('contain', 'strict'); } },
      { label: 'contain:content', apply: (el) => { el.style.setProperty('contain', 'content'); } },
      { label: 'contain:size layout', apply: (el) => { el.style.setProperty('contain', 'size layout'); } },
      { label: 'will-change:transform', apply: (el) => { el.style.willChange = 'transform'; } },
      { label: 'will-change:filter', apply: (el) => { el.style.willChange = 'filter'; } },
      { label: 'will-change:perspective', apply: (el) => { el.style.willChange = 'perspective'; } },
      { label: 'will-change:backdrop-filter', apply: (el) => { el.style.willChange = 'backdrop-filter'; } },
      { label: 'will-change:-webkit-backdrop-filter', apply: (el) => { el.style.willChange = '-webkit-backdrop-filter'; } },
      { label: 'will-change:translate', apply: (el) => { el.style.willChange = 'translate'; } },
      { label: 'will-change:rotate', apply: (el) => { el.style.willChange = 'rotate'; } },
      { label: 'will-change:scale', apply: (el) => { el.style.willChange = 'scale'; } },
      { label: 'will-change:contain', apply: (el) => { el.style.willChange = 'contain'; } },
      { label: 'will-change:opacity, transform', apply: (el) => { el.style.willChange = 'opacity, transform'; } },
    ];

    for (const trig of fixedCbTriggers) {
      for (const layer of ['local-underlay', 'overlay'] as const) {
        const fixedCb = document.createElement('div');
        fixedCb.style.overflow = 'hidden';
        trig.apply(fixedCb);
        mockRect(fixedCb, { top: 100, left: 100, width: 200, height: 200 }); // [100..300] x [100..300]

        const fixedWrap = document.createElement('div');
        fixedWrap.style.position = 'fixed';
        fixedWrap.style.overflow = 'visible';

        const host = document.createElement('div');
        host.style.position = 'relative';
        const plate = document.createElement('div');
        plate.setAttribute('data-apogee-glass-plate', '1');
        plate.style.position = 'absolute';
        // Completely outside fixedCb horizontally ([400..560] vs [100..300])
        mockRect(plate, { top: 140, left: 400, width: 160, height: 100 });

        host.appendChild(plate);
        fixedWrap.appendChild(host);
        fixedCb.appendChild(fixedWrap);
        document.body.appendChild(fixedCb);

        const pl = new GlassPointLightEngine(document, { enabled: true, intensity: 1.08, radius: 500 });
        try {
          pl.syncSurface(makeDesc(plate, 160, 100, layer));
          gfx!.draws.length = 0;
          pl.setCursor(460, 190, true, true);
          expect(pl.getStats().visibleLitSurfaces, `${trig.label} (${layer}) outside -> culled`).toBe(0);
          expect(gfx!.draws, `${trig.label} (${layer}) outside -> 0 draws`).toHaveLength(0);

          // Partially overlapping fixedCb ([220..380] x [140..240] clipped to [220..300])
          mockRect(plate, { top: 140, left: 220, width: 160, height: 100 });
          gfx!.draws.length = 0;
          pl.notifyPositionChanged(plate);
          expect(pl.getStats().visibleLitSurfaces, `${trig.label} (${layer}) partial -> lit`).toBe(1);
          if (layer === 'overlay') {
            const dodge = gfx!.draws.find((d) => d.renderRole === 1)!;
            expect(dodge.scissor, `${trig.label} partial dodge scissor clipped to right=300`).toEqual([
              220,
              VP_H - 240,
              80,
              100,
            ]);
          }
        } finally {
          pl.dispose();
          fixedCb.remove();
        }
      }
    }

    // `-webkit-backdrop-filter` fallback (happy-dom strips vendor-prefixed inline props, so verify via computed-style getter)
    {
      const webkitCb = document.createElement('div');
      webkitCb.style.overflow = 'hidden';
      mockRect(webkitCb, { top: 100, left: 100, width: 200, height: 200 });
      const fixedWrap = document.createElement('div');
      fixedWrap.style.position = 'fixed';
      const surf = document.createElement('div');
      mockRect(surf, { top: 140, left: 400, width: 160, height: 100 });
      fixedWrap.appendChild(surf);
      webkitCb.appendChild(fixedWrap);
      document.body.appendChild(webkitCb);

      const origGetComputedStyle = window.getComputedStyle.bind(window);
      const csSpy = vi.spyOn(window, 'getComputedStyle').mockImplementation((target, pseudo) => {
        const real = origGetComputedStyle(target, pseudo);
        if (target !== webkitCb) return real;
        return new Proxy(real, {
          get(obj, prop, receiver) {
            if (prop === 'getPropertyValue') {
              return (name: string) =>
                name === '-webkit-backdrop-filter' ? 'blur(6px)' : obj.getPropertyValue(name);
            }
            return Reflect.get(obj, prop, receiver);
          },
        });
      });

      const plWebkit = new GlassPointLightEngine(document, { enabled: true, intensity: 1.08, radius: 500 });
      try {
        plWebkit.syncSurface(makeDesc(surf, 160, 100, 'overlay'));
        gfx!.draws.length = 0;
        plWebkit.setCursor(460, 190, true, true);
        expect(plWebkit.getStats().visibleLitSurfaces, '-webkit-backdrop-filter fixed-CB clips fixed child').toBe(0);
      } finally {
        plWebkit.dispose();
        csSpy.mockRestore();
        webkitCb.remove();
      }
    }

    // Negative controls: CSS values that MUST NOT establish a fixed containing block
    const nonFixedCbValues: ReadonlyArray<{ label: string; apply: (el: HTMLElement) => void }> = [
      { label: 'transform:none', apply: (el) => { el.style.transform = 'none'; } },
      { label: 'translate:none', apply: (el) => { el.style.setProperty('translate', 'none'); } },
      { label: 'rotate:none', apply: (el) => { el.style.setProperty('rotate', 'none'); } },
      { label: 'scale:none', apply: (el) => { el.style.setProperty('scale', 'none'); } },
      { label: 'filter:none', apply: (el) => { el.style.filter = 'none'; } },
      { label: 'perspective:none', apply: (el) => { el.style.perspective = 'none'; } },
      { label: 'backdrop-filter:none', apply: (el) => { el.style.setProperty('backdrop-filter', 'none'); } },
      { label: 'contain:size', apply: (el) => { el.style.setProperty('contain', 'size'); } },
      { label: 'contain:style', apply: (el) => { el.style.setProperty('contain', 'style'); } },
      { label: 'contain:none', apply: (el) => { el.style.setProperty('contain', 'none'); } },
      { label: 'will-change:opacity', apply: (el) => { el.style.willChange = 'opacity'; } },
      { label: 'will-change:scroll-position', apply: (el) => { el.style.willChange = 'scroll-position'; } },
      { label: 'will-change:auto', apply: (el) => { el.style.willChange = 'auto'; } },
    ];

    for (const neg of nonFixedCbValues) {
      const box = document.createElement('div');
      box.style.overflow = 'hidden';
      neg.apply(box);
      mockRect(box, { top: 100, left: 100, width: 200, height: 200 });

      const fixedWrap = document.createElement('div');
      fixedWrap.style.position = 'fixed';
      const surf = document.createElement('div');
      surf.style.position = 'relative';
      mockRect(surf, { top: 140, left: 420, width: 160, height: 100 });

      fixedWrap.appendChild(surf);
      box.appendChild(fixedWrap);
      document.body.appendChild(box);

      const pl = new GlassPointLightEngine(document, { enabled: true, intensity: 1.08, radius: 500 });
      try {
        pl.syncSurface(makeDesc(surf, 160, 100, 'overlay'));
        gfx!.draws.length = 0;
        pl.setCursor(480, 190, true, true);
        expect(pl.getStats().visibleLitSurfaces, `${neg.label} must NOT trap position:fixed`).toBe(1);
        const dodge = gfx!.draws.find((d) => d.renderRole === 1)!;
        expect(dodge.scissor, `${neg.label} unclipped scissor`).toEqual([420, VP_H - 240, 160, 100]);
      } finally {
        pl.dispose();
        box.remove();
      }
    }

    // Chained containing block transition:
    // grandClip(rel, overflow:hidden [50..350]) -> midStaticClip(static, overflow:hidden [50..120])
    //   -> absFixedCb(abs, transform:translateZ(0), overflow:visible) -> fixedChild(fixed) -> surface
    const grandClip = document.createElement('div');
    grandClip.style.position = 'relative';
    grandClip.style.overflow = 'hidden';
    mockRect(grandClip, { top: 50, left: 50, width: 300, height: 300 }); // [50..350]

    const midStaticClip = document.createElement('div');
    midStaticClip.style.position = 'static';
    midStaticClip.style.overflow = 'hidden';
    mockRect(midStaticClip, { top: 50, left: 50, width: 70, height: 300 }); // [50..120]

    const absFixedCb = document.createElement('div');
    absFixedCb.style.position = 'absolute';
    absFixedCb.style.transform = 'translateZ(0)';
    absFixedCb.style.overflow = 'visible';
    mockRect(absFixedCb, { top: 50, left: 50, width: 550, height: 300 });

    const fixedChild = document.createElement('div');
    fixedChild.style.position = 'fixed';
    const chainSurf = document.createElement('div');
    mockRect(chainSurf, { top: 100, left: 200, width: 100, height: 100 }); // outside midStaticClip, inside grandClip

    fixedChild.appendChild(chainSurf);
    absFixedCb.appendChild(fixedChild);
    midStaticClip.appendChild(absFixedCb);
    grandClip.appendChild(midStaticClip);
    document.body.appendChild(grandClip);

    const plChain = new GlassPointLightEngine(document, { enabled: true, intensity: 1.08, radius: 500 });
    try {
      plChain.syncSurface(makeDesc(chainSurf, 100, 100, 'overlay'));
      gfx!.draws.length = 0;
      plChain.setCursor(250, 150, true, true);
      expect(plChain.getStats().visibleLitSurfaces, 'escapes midStaticClip via absFixedCb').toBe(1);
      expect(gfx!.draws.find((d) => d.renderRole === 1)!.scissor).toEqual([200, VP_H - 200, 100, 100]);

      // Move outside grandClip ([400..500] > 350) -> clipped by grandClip!
      mockRect(chainSurf, { top: 100, left: 400, width: 100, height: 100 });
      gfx!.draws.length = 0;
      plChain.notifyPositionChanged(chainSurf);
      expect(plChain.getStats().visibleLitSurfaces, 'clipped by outer grandClip containing absFixedCb').toBe(0);
    } finally {
      plChain.dispose();
      grandClip.remove();
    }
  });

  it('1c. position:fixed MUST STILL inherit opacity:0, multiplicative opacity, display:none, and visibility:hidden|collapse from ANY composed DOM ancestor (including non-fixed-CB & ShadowRoot hosts)', () => {
    for (const layer of ['local-underlay', 'overlay'] as const) {
      const outerWrap = document.createElement('div');
      const midNonCb = document.createElement('div');
      midNonCb.style.overflow = 'hidden'; // non-fixed-CB
      mockRect(midNonCb, { top: 50, left: 50, width: 120, height: 120 });

      const fixedWrap = document.createElement('div');
      fixedWrap.style.position = 'fixed';
      const host = document.createElement('div');
      host.style.position = 'relative';
      const plate = document.createElement('div');
      plate.setAttribute('data-apogee-glass-plate', '1');
      plate.style.position = 'absolute';
      mockRect(plate, { top: 100, left: 400, width: 180, height: 120 });

      host.appendChild(plate);
      fixedWrap.appendChild(host);
      midNonCb.appendChild(fixedWrap);
      outerWrap.appendChild(midNonCb);
      document.body.appendChild(outerWrap);

      const pl = new GlassPointLightEngine(document, { enabled: true, intensity: 1.0, radius: 500 });
      try {
        pl.syncSurface(makeDesc(plate, 180, 120, layer));
        gfx!.draws.length = 0;
        pl.setCursor(490, 160, true, true);
        expect(pl.getStats().visibleLitSurfaces, `${layer}: baseline visible`).toBe(1);
        const baselineIntensity = gfx!.draws.at(-1)!.intensity;
        expect(baselineIntensity).toBeCloseTo(1.0, 3);

        // Hide via each visibility/opacity mechanism on intermediate non-fixed-CB ancestor
        const hideCases: ReadonlyArray<{
          label: string;
          apply: () => void;
          revert: () => void;
        }> = [
          {
            label: 'opacity:0',
            apply: () => { midNonCb.style.opacity = '0'; },
            revert: () => { midNonCb.style.opacity = '1'; },
          },
          {
            label: 'display:none',
            apply: () => { midNonCb.style.display = 'none'; },
            revert: () => { midNonCb.style.display = 'block'; },
          },
          {
            label: 'visibility:hidden',
            apply: () => { midNonCb.style.visibility = 'hidden'; },
            revert: () => { midNonCb.style.visibility = 'visible'; },
          },
          {
            label: 'visibility:collapse',
            apply: () => { midNonCb.style.visibility = 'collapse'; },
            revert: () => { midNonCb.style.visibility = 'visible'; },
          },
        ];

        for (const hc of hideCases) {
          hc.apply();
          gfx!.draws.length = 0;
          pl.notifyPositionChanged(plate);
          expect(pl.getStats().visibleLitSurfaces, `${layer}: ${hc.label} must cull fixed descendant`).toBe(0);
          expect(gfx!.draws, `${layer}: ${hc.label} -> 0 draws`).toHaveLength(0);
          if (layer === 'local-underlay') {
            const c = host.querySelector<HTMLCanvasElement>(':scope > .sg-point-light-local');
            expect(c?.style.display, `${layer}: ${hc.label} hides local canvas`).toBe('none');
          }

          hc.revert();
          gfx!.draws.length = 0;
          pl.notifyPositionChanged(plate);
          expect(pl.getStats().visibleLitSurfaces, `${layer}: revert ${hc.label} restores rendering`).toBe(1);
        }

        // Multiplicative opacity across outerWrap (0.5) * midNonCb (0.4) = 0.2
        outerWrap.style.opacity = '0.5';
        midNonCb.style.opacity = '0.4';
        gfx!.draws.length = 0;
        pl.notifyPositionChanged(plate);
        expect(pl.getStats().visibleLitSurfaces).toBe(1);
        expect(gfx!.draws.at(-1)!.intensity, `${layer}: multiplicative opacity 0.5*0.4=0.2`).toBeCloseTo(0.2, 3);
      } finally {
        pl.dispose();
        outerWrap.remove();
      }
    }

    // ShadowRoot boundary: hidden Light DOM shadow host hides position:fixed surface inside ShadowRoot
    const srHost = document.createElement('div');
    const sr = srHost.attachShadow({ mode: 'open' });
    const srFixed = document.createElement('div');
    srFixed.style.position = 'fixed';
    mockRect(srFixed, { top: 200, left: 400, width: 160, height: 100 });
    sr.appendChild(srFixed);
    document.body.appendChild(srHost);

    const plSr = new GlassPointLightEngine(document, { enabled: true, intensity: 1.0, radius: 500 });
    try {
      plSr.syncSurface(makeDesc(srFixed, 160, 100, 'local-underlay'));
      plSr.setCursor(480, 250, true, true);
      expect(plSr.getStats().visibleLitSurfaces).toBe(1);

      for (const [prop, val, restore] of [
        ['opacity', '0', '1'],
        ['display', 'none', 'block'],
        ['visibility', 'hidden', 'visible'],
        ['visibility', 'collapse', 'visible'],
      ] as const) {
        srHost.style.setProperty(prop, val);
        gfx!.draws.length = 0;
        plSr.notifyPositionChanged(srFixed);
        expect(plSr.getStats().visibleLitSurfaces, `ShadowHost ${prop}:${val} hides fixed shadow surface`).toBe(0);
        expect(gfx!.draws).toHaveLength(0);

        srHost.style.setProperty(prop, restore);
        plSr.notifyPositionChanged(srFixed);
        expect(plSr.getStats().visibleLitSurfaces, `ShadowHost ${prop}:${restore} restores shadow surface`).toBe(1);
      }
    } finally {
      plSr.dispose();
      srHost.remove();
    }
  });

  it.each(['local-underlay', 'overlay'] as const)(
    '2. position:absolute escapes intermediate position:static overflow:hidden|auto boxes on %s, is clipped by outer CB & in-flow scroll ancestors, and in-flow User Message Bubbles stay scroll-clipped',
    (layer) => {
      // 2a. outerCB(relative, overflow:visible) -> staticHidden(static, overflow:hidden) -> staticAuto(static, overflow:auto) -> absSurface / absWrapper->plate
      const outerScroller = document.createElement('div');
      outerScroller.style.position = 'static';
      outerScroller.style.overflow = 'visible';
      mockRect(outerScroller, { top: 80, left: 80, width: 420, height: 320 }); // [80..500] x [80..400]

      const outerCB = document.createElement('div');
      outerCB.style.position = 'relative';
      outerCB.style.overflow = 'visible';
      mockRect(outerCB, { top: 80, left: 80, width: 520, height: 320 }); // [80..600]

      const staticHidden = document.createElement('div');
      staticHidden.style.position = 'static';
      staticHidden.style.overflow = 'hidden';
      mockRect(staticHidden, { top: 80, left: 80, width: 120, height: 120 }); // [80..200]

      const staticAuto = document.createElement('div');
      staticAuto.style.position = 'static';
      staticAuto.style.overflow = 'auto';
      mockRect(staticAuto, { top: 80, left: 80, width: 120, height: 120 }); // [80..200]

      // Direct position:absolute surface completely outside staticHidden/staticAuto ([280..440] > 200)
      const absDirect = document.createElement('div');
      absDirect.style.position = 'absolute';
      mockRect(absDirect, { top: 140, left: 280, width: 160, height: 110 });

      // Surface inside intermediate position:absolute wrapper
      const absWrapper = document.createElement('div');
      absWrapper.style.position = 'absolute';
      absWrapper.style.overflow = 'visible';
      const absNestedPlate = document.createElement('div');
      absNestedPlate.setAttribute('data-apogee-glass-plate', '1');
      absNestedPlate.style.position = 'absolute';
      mockRect(absNestedPlate, { top: 270, left: 280, width: 150, height: 90 });
      absWrapper.appendChild(absNestedPlate);

      staticAuto.append(absDirect, absWrapper);
      staticHidden.appendChild(staticAuto);
      outerCB.appendChild(staticHidden);
      outerScroller.appendChild(outerCB);
      document.body.appendChild(outerScroller);

      const pl = new GlassPointLightEngine(document, { enabled: true, intensity: 1.08, radius: 520 });
      try {
        pl.syncSurface(makeDesc(absDirect, 160, 110, layer));
        pl.syncSurface(makeDesc(absNestedPlate, 150, 90, layer));

        gfx!.draws.length = 0;
        pl.setCursor(350, 220, true, true);
        expect(pl.getStats().visibleLitSurfaces, `${layer}: both abs surfaces escape static overflow boxes`).toBe(2);
        if (layer === 'overlay') {
          const directDodge = gfx!.draws.find((d) => d.renderRole === 1 && d.quadRect[2] === 160)!;
          const nestedDodge = gfx!.draws.find((d) => d.renderRole === 1 && d.quadRect[2] === 150)!;
          expect(directDodge.scissor).toEqual([280, VP_H - 250, 160, 110]);
          expect(nestedDodge.scissor).toEqual([280, VP_H - 360, 150, 90]);
        }
      } finally {
        pl.dispose();
        outerScroller.remove();
      }

      // 2b. Outer containing block (position:relative OR fixed-CB) WITH overflow:hidden MUST clip accurately
      for (const cbMode of ['relative', 'fixed-cb'] as const) {
        const cb = document.createElement('div');
        if (cbMode === 'relative') {
          cb.style.position = 'relative';
        } else {
          cb.style.position = 'static';
          cb.style.transform = 'translateZ(0)';
        }
        cb.style.overflow = 'hidden';
        mockRect(cb, { top: 80, left: 80, width: 300, height: 320 }); // [80..380]

        const midStatic = document.createElement('div');
        midStatic.style.position = 'static';
        midStatic.style.overflow = 'hidden';
        mockRect(midStatic, { top: 80, left: 80, width: 100, height: 100 }); // [80..180] — escaped!

        const partialAbs = document.createElement('div');
        partialAbs.style.position = 'absolute';
        mockRect(partialAbs, { top: 140, left: 280, width: 160, height: 110 }); // [280..440], clipped at 380 -> w=100

        midStatic.appendChild(partialAbs);
        cb.appendChild(midStatic);
        document.body.appendChild(cb);

        const plCb = new GlassPointLightEngine(document, { enabled: true, intensity: 1.08, radius: 520 });
        try {
          plCb.syncSurface(makeDesc(partialAbs, 160, 110, layer));
          gfx!.draws.length = 0;
          plCb.setCursor(350, 195, true, true);
          expect(plCb.getStats().visibleLitSurfaces, `${cbMode} (${layer}): partial overhang lit`).toBe(1);
          if (layer === 'overlay') {
            const dodge = gfx!.draws.find((d) => d.renderRole === 1)!;
            expect(dodge.scissor, `${cbMode}: clipped at outer CB right=380`).toEqual([280, VP_H - 250, 100, 110]);
          }

          // Push completely outside outer CB ([420..580] > 380) -> culled!
          mockRect(partialAbs, { top: 140, left: 420, width: 160, height: 110 });
          gfx!.draws.length = 0;
          plCb.notifyPositionChanged(partialAbs);
          expect(plCb.getStats().visibleLitSurfaces, `${cbMode} (${layer}): completely outside -> culled`).toBe(0);
          expect(gfx!.draws).toHaveLength(0);
        } finally {
          plCb.dispose();
          cb.remove();
        }
      }

      // 2c. Outer in-flow ancestor of the containing block (relative OR sticky) WITH overflow:auto MUST clip accurately
      for (const cbPos of ['relative', 'sticky'] as const) {
        const outerScroll = document.createElement('div');
        outerScroll.style.position = 'static';
        outerScroll.style.overflow = 'auto';
        mockRect(outerScroll, { top: 80, left: 80, width: 420, height: 320 }); // [80..500]

        const innerCb = document.createElement('div');
        innerCb.style.position = cbPos;
        innerCb.style.overflow = 'visible';
        mockRect(innerCb, { top: 80, left: 80, width: 600, height: 320 });

        const midStatic = document.createElement('div');
        midStatic.style.position = 'static';
        midStatic.style.overflow = 'hidden';
        mockRect(midStatic, { top: 80, left: 80, width: 100, height: 100 }); // escaped!

        const absInScroll = document.createElement('div');
        absInScroll.style.position = 'absolute';
        mockRect(absInScroll, { top: 140, left: 440, width: 160, height: 110 }); // [440..600] -> clipped at 500 (w=60)

        midStatic.appendChild(absInScroll);
        innerCb.appendChild(midStatic);
        outerScroll.appendChild(innerCb);
        document.body.appendChild(outerScroll);

        const plScroll = new GlassPointLightEngine(document, { enabled: true, intensity: 1.08, radius: 520 });
        try {
          plScroll.syncSurface(makeDesc(absInScroll, 160, 110, layer));
          gfx!.draws.length = 0;
          plScroll.setCursor(460, 195, true, true);
          expect(plScroll.getStats().visibleLitSurfaces, `outerScroller->${cbPos} (${layer}): partial overhang lit`).toBe(1);
          if (layer === 'overlay') {
            const dodge = gfx!.draws.find((d) => d.renderRole === 1)!;
            expect(dodge.scissor, `outerScroller->${cbPos}: clipped at 500`).toEqual([440, VP_H - 250, 60, 110]);
          }

          // Push completely outside outerScroll ([520..680] > 500) -> culled!
          mockRect(absInScroll, { top: 140, left: 520, width: 160, height: 110 });
          gfx!.draws.length = 0;
          plScroll.notifyPositionChanged(absInScroll);
          expect(plScroll.getStats().visibleLitSurfaces, `outerScroller->${cbPos} (${layer}): outside -> culled`).toBe(0);
        } finally {
          plScroll.dispose();
          outerScroll.remove();
        }
      }

      // 2d. In-flow User Message Bubble (leaf-plate inside position:relative bubble + direct in-flow bubble)
      // inside autoscroll-viewport (position:static; overflow:auto [320..1200] x [100..600])
      const viewport = document.createElement('div');
      viewport.setAttribute('data-testid', 'autoscroll-viewport');
      viewport.style.position = 'static';
      viewport.style.overflow = 'auto';
      mockRect(viewport, { top: 100, left: 320, width: 880, height: 500 }); // Y [100..600]

      const bubbleHost = document.createElement('div');
      bubbleHost.style.position = 'relative';
      bubbleHost.style.overflow = 'visible';
      const bubblePlate = document.createElement('div');
      bubblePlate.setAttribute('data-apogee-glass-plate', '1');
      bubblePlate.style.position = 'absolute';
      mockRect(bubblePlate, { top: 220, left: 420, width: 640, height: 64 });
      bubbleHost.appendChild(bubblePlate);

      const directInFlow = document.createElement('div');
      directInFlow.style.position = 'static';
      mockRect(directInFlow, { top: 320, left: 420, width: 520, height: 60 });

      viewport.append(bubbleHost, directInFlow);
      document.body.appendChild(viewport);

      const plBubble = new GlassPointLightEngine(document, { enabled: true, intensity: 1.08, radius: 520 });
      try {
        plBubble.syncSurface(makeDesc(bubblePlate, 640, 64, layer));
        plBubble.syncSurface(makeDesc(directInFlow, 520, 60, layer));

        gfx!.draws.length = 0;
        plBubble.setCursor(600, 260, true, true);
        expect(plBubble.getStats().visibleLitSurfaces, `${layer}: in-flow bubbles visible inside scroller`).toBe(2);

        // Partially scroll bubblePlate past top edge of autoscroll-viewport (top=70, bottom=134 -> visible [100..134], h=34)
        mockRect(bubblePlate, { top: 70, left: 420, width: 640, height: 64 });
        gfx!.draws.length = 0;
        plBubble.notifyPositionChanged(bubblePlate);
        expect(plBubble.getStats().visibleLitSurfaces).toBe(2);
        if (layer === 'overlay') {
          const bDodge = gfx!.draws.find((d) => d.renderRole === 1 && d.quadRect[2] === 640)!;
          expect(bDodge.scissor).toEqual([420, VP_H - 134, 640, 34]);
        }

        // Scroll completely above top edge (top=10, bottom=74 < 100) and completely below bottom edge (top=620 > 600)
        mockRect(bubblePlate, { top: 10, left: 420, width: 640, height: 64 });
        mockRect(directInFlow, { top: 620, left: 420, width: 520, height: 60 });
        gfx!.draws.length = 0;
        plBubble.notifyPositionChanged();
        expect(plBubble.getStats().visibleLitSurfaces, `${layer}: bubbles scrolled completely outside must cull`).toBe(0);
        expect(gfx!.draws).toHaveLength(0);
        if (layer === 'local-underlay') {
          const c = bubbleHost.querySelector<HTMLCanvasElement>(':scope > .sg-point-light-local');
          expect(c?.style.display).toBe('none');
        }
      } finally {
        plBubble.dispose();
        viewport.remove();
      }
    }
  );

  it('3. enforces per-axis overflow clipping (separate overflowX/overflowY AND two-token shorthand) and ensures display:contents NEVER clips or establishes a containing block', () => {
    // 3a. Per-axis overflow-x:visible + overflow-y:clip (both separate props and two-token shorthand)
    for (const mode of ['separate', 'shorthand'] as const) {
      const box = document.createElement('div');
      if (mode === 'separate') {
        box.style.overflowX = 'visible';
        box.style.overflowY = 'clip';
      } else {
        box.style.overflow = 'visible clip';
      }
      mockRect(box, { top: 200, left: 200, width: 200, height: 160 }); // X [200..400], Y [200..360]

      const horizOverhang = document.createElement('div');
      mockRect(horizOverhang, { top: 240, left: 460, width: 160, height: 80 }); // X completely outside [460..620], Y inside [240..320]

      const partialYOverhangX = document.createElement('div');
      mockRect(partialYOverhangX, { top: 310, left: 460, width: 140, height: 110 }); // X outside, Y [310..420] clipped to [310..360] (h=50)

      const vertOutside = document.createElement('div');
      mockRect(vertOutside, { top: 400, left: 240, width: 120, height: 80 }); // X inside, Y completely outside [400..480]

      box.append(horizOverhang, partialYOverhangX, vertOutside);
      document.body.appendChild(box);

      for (const layer of ['overlay', 'local-underlay'] as const) {
        const pl = new GlassPointLightEngine(document, { enabled: true, intensity: 1.08, radius: 600 });
        try {
          pl.syncSurface(makeDesc(horizOverhang, 160, 80, layer));
          pl.syncSurface(makeDesc(partialYOverhangX, 140, 110, layer));
          pl.syncSurface(makeDesc(vertOutside, 120, 80, layer));

          gfx!.draws.length = 0;
          pl.setCursor(450, 320, true, true);
          expect(pl.getStats().visibleLitSurfaces, `visible/clip (${mode}, ${layer}): X overhangs lit, Y-outside culled`).toBe(2);
          expect(gfx!.draws.some((d) => d.quadRect[2] === 120), `visible/clip (${mode}, ${layer}): Y-outside culled`).toBe(false);

          if (layer === 'overlay') {
            const hDodge = gfx!.draws.find((d) => d.renderRole === 1 && d.quadRect[2] === 160)!;
            const hRim = gfx!.draws.find((d) => d.renderRole === 0 && d.quadRect[2] === 160)!;
            expect(hDodge.scissor, `visible/clip (${mode}) X-overhang dodge unclipped`).toEqual([460, VP_H - 320, 160, 80]);
            expect(hRim.scissor, `visible/clip (${mode}) X-overhang rim halo unclipped`).toEqual([454, VP_H - 326, 172, 92]);

            const pDodge = gfx!.draws.find((d) => d.renderRole === 1 && d.quadRect[2] === 140)!;
            const pRim = gfx!.draws.find((d) => d.renderRole === 0 && d.quadRect[2] === 140)!;
            // X unclipped [460..600] (halo [454..606]), Y clipped bottom at 360!
            expect(pDodge.scissor, `visible/clip (${mode}) partial-Y dodge`).toEqual([460, VP_H - 360, 140, 50]);
            expect(pRim.scissor, `visible/clip (${mode}) partial-Y rim halo clamped at Y=360`).toEqual([454, VP_H - 360, 152, 56]);
          }
        } finally {
          pl.dispose();
        }
      }
      box.remove();
    }

    // 3b. Per-axis overflow-x:clip + overflow-y:visible (both separate props and two-token shorthand)
    for (const mode of ['separate', 'shorthand'] as const) {
      const box = document.createElement('div');
      if (mode === 'separate') {
        box.style.overflowX = 'clip';
        box.style.overflowY = 'visible';
      } else {
        box.style.overflow = 'clip visible';
      }
      mockRect(box, { top: 200, left: 200, width: 200, height: 160 }); // X [200..400], Y [200..360]

      const vertOverhang = document.createElement('div');
      mockRect(vertOverhang, { top: 430, left: 240, width: 120, height: 100 }); // X inside, Y completely outside [430..530]

      const partialXOverhangY = document.createElement('div');
      mockRect(partialXOverhangY, { top: 430, left: 340, width: 140, height: 90 }); // X [340..480] clipped to [340..400] (w=60), Y outside

      const horizOutside = document.createElement('div');
      mockRect(horizOutside, { top: 240, left: 460, width: 160, height: 80 }); // X completely outside, Y inside

      box.append(vertOverhang, partialXOverhangY, horizOutside);
      document.body.appendChild(box);

      for (const layer of ['overlay', 'local-underlay'] as const) {
        const pl = new GlassPointLightEngine(document, { enabled: true, intensity: 1.08, radius: 600 });
        try {
          pl.syncSurface(makeDesc(vertOverhang, 120, 100, layer));
          pl.syncSurface(makeDesc(partialXOverhangY, 140, 90, layer));
          pl.syncSurface(makeDesc(horizOutside, 160, 80, layer));

          gfx!.draws.length = 0;
          pl.setCursor(350, 420, true, true);
          expect(pl.getStats().visibleLitSurfaces, `clip/visible (${mode}, ${layer}): Y overhangs lit, X-outside culled`).toBe(2);
          expect(gfx!.draws.some((d) => d.quadRect[2] === 160), `clip/visible (${mode}, ${layer}): X-outside culled`).toBe(false);

          if (layer === 'overlay') {
            const vDodge = gfx!.draws.find((d) => d.renderRole === 1 && d.quadRect[2] === 120)!;
            const vRim = gfx!.draws.find((d) => d.renderRole === 0 && d.quadRect[2] === 120)!;
            expect(vDodge.scissor, `clip/visible (${mode}) Y-overhang dodge unclipped`).toEqual([240, VP_H - 530, 120, 100]);
            expect(vRim.scissor, `clip/visible (${mode}) Y-overhang rim halo unclipped`).toEqual([234, VP_H - 536, 132, 112]);

            const pDodge = gfx!.draws.find((d) => d.renderRole === 1 && d.quadRect[2] === 140)!;
            const pRim = gfx!.draws.find((d) => d.renderRole === 0 && d.quadRect[2] === 140)!;
            // X clipped right at 400 (halo right clamped at 400), Y completely unclipped [430..520] (halo [424..526])
            expect(pDodge.scissor, `clip/visible (${mode}) partial-X dodge`).toEqual([340, VP_H - 520, 60, 90]);
            expect(pRim.scissor, `clip/visible (${mode}) partial-X rim halo clamped at X=400`).toEqual([334, VP_H - 526, 66, 102]);
          }
        } finally {
          pl.dispose();
        }
      }
      box.remove();
    }

    // 3c. display:contents generates NO box: NEVER clips, NEVER establishes fixed/abs CB, NEVER creates a stacking context
    const contentsInFlow = document.createElement('div');
    contentsInFlow.style.display = 'contents';
    contentsInFlow.style.overflow = 'hidden';
    contentsInFlow.style.transform = 'translateX(10px)';
    mockRect(contentsInFlow, { top: 0, left: 0, width: 0, height: 0 });
    const inFlowChild = document.createElement('div');
    mockRect(inFlowChild, { top: 150, left: 250, width: 160, height: 100 });
    contentsInFlow.appendChild(inFlowChild);

    const contentsFixedCb = document.createElement('div');
    contentsFixedCb.style.display = 'contents';
    contentsFixedCb.style.overflow = 'hidden';
    contentsFixedCb.style.transform = 'scale(1)';
    contentsFixedCb.style.position = 'relative';
    mockRect(contentsFixedCb, { top: 0, left: 0, width: 0, height: 0 });
    const fixedChild = document.createElement('div');
    fixedChild.style.position = 'fixed';
    mockRect(fixedChild, { top: 150, left: 450, width: 150, height: 100 });
    contentsFixedCb.appendChild(fixedChild);

    const outerAbsCb = document.createElement('div');
    outerAbsCb.style.position = 'relative';
    outerAbsCb.style.overflow = 'visible';
    mockRect(outerAbsCb, { top: 100, left: 100, width: 800, height: 400 });
    const contentsAbsCb = document.createElement('div');
    contentsAbsCb.style.display = 'contents';
    contentsAbsCb.style.position = 'relative';
    contentsAbsCb.style.overflow = 'hidden';
    mockRect(contentsAbsCb, { top: 0, left: 0, width: 0, height: 0 });
    const absChild = document.createElement('div');
    absChild.style.position = 'absolute';
    mockRect(absChild, { top: 280, left: 250, width: 140, height: 90 });
    contentsAbsCb.appendChild(absChild);
    outerAbsCb.appendChild(contentsAbsCb);

    document.body.append(contentsInFlow, contentsFixedCb, outerAbsCb);

    const plContents = new GlassPointLightEngine(document, { enabled: true, intensity: 1.08, radius: 600 });
    try {
      plContents.syncSurface(makeDesc(inFlowChild, 160, 100, 'overlay'));
      plContents.syncSurface(makeDesc(fixedChild, 150, 100, 'overlay'));
      plContents.syncSurface(makeDesc(absChild, 140, 90, 'local-underlay'));

      gfx!.draws.length = 0;
      plContents.setCursor(380, 230, true, true);
      expect(plContents.getStats().visibleLitSurfaces, 'display:contents with 0x0 + overflow:hidden + transform never clips').toBe(3);

      const inFlowDodge = gfx!.draws.find((d) => d.renderRole === 1 && d.quadRect[2] === 160)!;
      const fixedDodge = gfx!.draws.find((d) => d.renderRole === 1 && d.quadRect[2] === 150)!;
      const absLocal = gfx!.draws.find((d) => d.renderRole === 3 && d.quadRect[2] === 140)!;
      expect(inFlowDodge.scissor).toEqual([250, VP_H - 250, 160, 100]);
      expect(fixedDodge.scissor).toEqual([450, VP_H - 250, 150, 100]);
      expect(absLocal.quadRect).toEqual([6, 6, 140, 90]);
    } finally {
      plContents.dispose();
      contentsInFlow.remove();
      contentsFixedCb.remove();
      outerAbsCb.remove();
    }
  });

  it('4. individual transforms (translate/rotate/scale), backdrop-filter, and will-change establish stacking contexts across Light DOM & ShadowRoot boundaries', () => {
    const stackingCreators: ReadonlyArray<{ label: string; apply: (el: HTMLElement) => void }> = [
      { label: 'translate:12px 0px', apply: (el) => { el.style.setProperty('translate', '12px 0px'); } },
      { label: 'rotate:15deg', apply: (el) => { el.style.setProperty('rotate', '15deg'); } },
      { label: 'scale:1.05', apply: (el) => { el.style.setProperty('scale', '1.05'); } },
      { label: 'backdrop-filter:blur(4px)', apply: (el) => { el.style.setProperty('backdrop-filter', 'blur(4px)'); } },
      { label: 'will-change:translate', apply: (el) => { el.style.willChange = 'translate'; } },
      { label: 'will-change:rotate', apply: (el) => { el.style.willChange = 'rotate'; } },
      { label: 'will-change:scale', apply: (el) => { el.style.willChange = 'scale'; } },
      { label: 'will-change:perspective', apply: (el) => { el.style.willChange = 'perspective'; } },
      { label: 'will-change:contain', apply: (el) => { el.style.willChange = 'contain'; } },
    ];

    // Baseline control: plain static wrapper does NOT trap z:9999 child behind later z:1 sibling
    {
      const plainWrap = document.createElement('div');
      const highChild = document.createElement('div');
      highChild.style.position = 'relative';
      highChild.style.zIndex = '9999';
      mockRect(highChild, { top: 100, left: 100, width: 120, height: 80 });
      plainWrap.appendChild(highChild);

      const laterSib = document.createElement('div');
      laterSib.style.position = 'relative';
      laterSib.style.zIndex = '1';
      mockRect(laterSib, { top: 100, left: 100, width: 120, height: 80 });

      document.body.append(plainWrap, laterSib);
      const pl = new GlassPointLightEngine(document);
      try {
        pl.syncSurface(makeDesc(highChild, 120, 80, 'overlay'));
        pl.syncSurface(makeDesc(laterSib, 120, 80, 'overlay'));
        expect(pl.getOrderedSurfaceElements(), 'baseline: plain wrapper does not trap z:9999').toEqual([
          laterSib,
          highChild,
        ]);
      } finally {
        pl.dispose();
        plainWrap.remove();
        laterSib.remove();
      }
    }

    // Light DOM AND ShadowRoot host tests for every stacking context creator
    for (const creator of stackingCreators) {
      // 4a. Light DOM stacking context traps z:9999 child at outer z:0 behind later sibling at z:1
      const scWrap = document.createElement('div');
      creator.apply(scWrap);
      const trappedChild = document.createElement('div');
      trappedChild.style.position = 'relative';
      trappedChild.style.zIndex = '9999';
      mockRect(trappedChild, { top: 100, left: 100, width: 120, height: 80 });
      scWrap.appendChild(trappedChild);

      const laterSib = document.createElement('div');
      laterSib.style.position = 'relative';
      laterSib.style.zIndex = '1';
      mockRect(laterSib, { top: 100, left: 100, width: 120, height: 80 });

      document.body.append(scWrap, laterSib);
      const plLight = new GlassPointLightEngine(document);
      try {
        // Attach out of order to prove insertion order does not determine sort
        plLight.syncSurface(makeDesc(laterSib, 120, 80, 'overlay'));
        plLight.syncSurface(makeDesc(trappedChild, 120, 80, 'overlay'));
        expect(
          plLight.getOrderedSurfaceElements(),
          `Light DOM ${creator.label} traps z:9999 child behind later z:1 sibling`
        ).toEqual([trappedChild, laterSib]);
      } finally {
        plLight.dispose();
        scWrap.remove();
        laterSib.remove();
      }

      // 4b. ShadowRoot host with creator traps z:9999 surface inside ShadowRoot behind later Light DOM z:1 sibling
      const srHost = document.createElement('div');
      creator.apply(srHost);
      const sr = srHost.attachShadow({ mode: 'open' });
      const srHighChild = document.createElement('div');
      srHighChild.style.position = 'relative';
      srHighChild.style.zIndex = '9999';
      mockRect(srHighChild, { top: 100, left: 100, width: 120, height: 80 });
      sr.appendChild(srHighChild);

      const lightLaterSib = document.createElement('div');
      lightLaterSib.style.position = 'relative';
      lightLaterSib.style.zIndex = '1';
      mockRect(lightLaterSib, { top: 100, left: 100, width: 120, height: 80 });

      document.body.append(srHost, lightLaterSib);
      const plShadow = new GlassPointLightEngine(document);
      try {
        plShadow.syncSurface(makeDesc(lightLaterSib, 120, 80, 'overlay'));
        plShadow.syncSurface(makeDesc(srHighChild, 120, 80, 'overlay'));
        expect(
          plShadow.getOrderedSurfaceElements(),
          `ShadowHost ${creator.label} traps shadow z:9999 behind later Light DOM z:1`
        ).toEqual([srHighChild, lightLaterSib]);
      } finally {
        plShadow.dispose();
        srHost.remove();
        lightLaterSib.remove();
      }
    }

    // 4c. Nested ShadowRoots & pointermove-triggered ancestor refresh across ShadowRoot
    const outerHost = document.createElement('div');
    outerHost.style.position = 'relative';
    outerHost.style.zIndex = '20';
    const outerSr = outerHost.attachShadow({ mode: 'open' });

    const innerNeg = document.createElement('div');
    innerNeg.style.position = 'relative';
    innerNeg.style.zIndex = '-1';
    mockRect(innerNeg, { top: 120, left: 120, width: 100, height: 80 });

    const nestedHost = document.createElement('div');
    nestedHost.style.setProperty('scale', '1.01');
    const nestedSr = nestedHost.attachShadow({ mode: 'open' });
    const nestedChild = document.createElement('div');
    nestedChild.style.position = 'relative';
    nestedChild.style.zIndex = '99';
    mockRect(nestedChild, { top: 120, left: 120, width: 100, height: 80 });
    nestedSr.appendChild(nestedChild);

    const innerSiblingHigh = document.createElement('div');
    innerSiblingHigh.style.position = 'relative';
    innerSiblingHigh.style.zIndex = '2';
    mockRect(innerSiblingHigh, { top: 120, left: 120, width: 100, height: 80 });

    outerSr.append(innerNeg, nestedHost, innerSiblingHigh);

    const lightLow = document.createElement('div');
    lightLow.style.position = 'relative';
    lightLow.style.zIndex = '10';
    mockRect(lightLow, { top: 120, left: 120, width: 100, height: 80 });

    document.body.append(outerHost, lightLow);
    const plNested = new GlassPointLightEngine(document);
    try {
      plNested.syncSurface(makeDesc(innerSiblingHigh, 100, 80, 'overlay'));
      plNested.syncSurface(makeDesc(nestedChild, 100, 80, 'overlay'));
      plNested.syncSurface(makeDesc(lightLow, 100, 80, 'overlay'));
      plNested.syncSurface(makeDesc(innerNeg, 100, 80, 'overlay'));

      // lightLow (z:10) < outerHost (z:20) { innerNeg (z:-1) < nestedHost(scale, z:0){nestedChild(z:99)} < innerSiblingHigh (z:2) }
      expect(plNested.getOrderedSurfaceElements()).toEqual([
        lightLow,
        innerNeg,
        nestedChild,
        innerSiblingHigh,
      ]);

      // Pointer move from idle refreshes ancestors & renders cleanly without throwing
      dispatchPointerMove(160, 150);
      raf!.flushAll(40, 40);
      expect(plNested.getStats().visibleLitSurfaces).toBe(4);
      expect(plNested.getStats().active).toBe(false);
    } finally {
      plNested.dispose();
      outerHost.remove();
      lightLow.remove();
    }
  });

  it.each(['local-underlay', 'overlay'] as const)(
    '5. notifyOrderChanged() immediately refreshes stale clipAncestors when ancestor position/overflow changes without a geometryDirty event (%s)',
    (layer) => {
      const scroller = document.createElement('div');
      scroller.style.overflow = 'auto';
      mockRect(scroller, { top: 100, left: 100, width: 200, height: 200 }); // [100..300]

      const wrapper = document.createElement('div');
      wrapper.style.position = 'fixed';
      const host = document.createElement('div');
      host.style.position = 'relative';
      const plate = document.createElement('div');
      plate.setAttribute('data-apogee-glass-plate', '1');
      plate.style.position = 'absolute';
      mockRect(plate, { top: 140, left: 420, width: 160, height: 100 }); // completely outside scroller

      host.appendChild(plate);
      wrapper.appendChild(host);
      scroller.appendChild(wrapper);
      document.body.appendChild(scroller);

      const pl = new GlassPointLightEngine(document, { enabled: true, intensity: 1.08, radius: 520 });
      try {
        pl.syncSurface(makeDesc(plate, 160, 100, layer));
        pl.setCursor(480, 190, true, true);
        expect(pl.getStats().visibleLitSurfaces, `${layer}: initially unclipped via position:fixed`).toBe(1);

        // Mutate ancestor position: fixed -> static WITHOUT moving plate (geometryDirty stays false)
        // and call notifyOrderChanged() -> MUST refresh clipAncestors and cull plate immediately!
        wrapper.style.position = 'static';
        gfx!.draws.length = 0;
        pl.notifyOrderChanged();
        expect(
          pl.getStats().visibleLitSurfaces,
          `${layer}: notifyOrderChanged() must refresh ancestorsDirty & cull now-clipped surface`
        ).toBe(0);
        expect(gfx!.draws).toHaveLength(0);

        // Revert wrapper back to position: fixed + notifyOrderChanged() -> MUST un-cull immediately!
        wrapper.style.position = 'fixed';
        gfx!.draws.length = 0;
        pl.notifyOrderChanged();
        expect(
          pl.getStats().visibleLitSurfaces,
          `${layer}: notifyOrderChanged() must un-cull surface when position:fixed is restored`
        ).toBe(1);
      } finally {
        pl.dispose();
        scroller.remove();
      }
    }
  );

  it('6. display:contents generates no box (W3C CSS Display 3 §2.2) and MUST NOT establish a stacking context even with transform or position/z-index', () => {
    const contentsTransform = document.createElement('div');
    contentsTransform.style.display = 'contents';
    contentsTransform.style.transform = 'translateX(10px)';
    const highZChild = document.createElement('div');
    highZChild.style.position = 'relative';
    highZChild.style.zIndex = '50';
    mockRect(highZChild, { top: 100, left: 100, width: 120, height: 80 });
    contentsTransform.appendChild(highZChild);

    const laterSiblingLowZ = document.createElement('div');
    laterSiblingLowZ.style.position = 'relative';
    laterSiblingLowZ.style.zIndex = '10';
    mockRect(laterSiblingLowZ, { top: 100, left: 100, width: 120, height: 80 });

    document.body.append(contentsTransform, laterSiblingLowZ);
    const pl = new GlassPointLightEngine(document);
    try {
      pl.syncSurface(makeDesc(highZChild, 120, 80, 'overlay'));
      pl.syncSurface(makeDesc(laterSiblingLowZ, 120, 80, 'overlay'));
      expect(
        pl.getOrderedSurfaceElements(),
        'display:contents;transform must NOT trap z:50 child in a z:0 stacking context'
      ).toEqual([laterSiblingLowZ, highZChild]);
    } finally {
      pl.dispose();
      contentsTransform.remove();
      laterSiblingLowZ.remove();
    }
  });
});

describe('Adversarial: Shadow DOM Point-Light Transition/Animation/Scroll Tracking & local-underlay Opacity/Scale Fidelity', () => {
  let gfx: UnderlayGraphicsRecorder | null = null;
  let raf: ManualRafHarness | null = null;
  const origDprDesc = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');

  const VP_W = 1440;
  const VP_H = 1000;

  const setDpr = (dpr: number): void => {
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: dpr });
  };

  const restoreDpr = (): void => {
    if (origDprDesc) {
      Object.defineProperty(window, 'devicePixelRatio', origDprDesc);
    } else {
      delete (window as unknown as Record<string, unknown>).devicePixelRatio;
    }
  };

  const mockLayoutAndVisualRect = (
    el: HTMLElement,
    layout: { width: number; height: number },
    rect: { top: number; left: number; width: number; height: number }
  ): void => {
    Object.defineProperty(el, 'offsetWidth', { configurable: true, get: () => layout.width });
    Object.defineProperty(el, 'offsetHeight', { configurable: true, get: () => layout.height });
    Object.defineProperty(el, 'clientWidth', { configurable: true, get: () => layout.width });
    Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => layout.height });
    mockRect(el, rect);
  };

  const makeRectDesc = (
    el: HTMLElement,
    width: number,
    height: number,
    layer: SoftGlassPointLightLayer
  ) => ({
    element: el,
    enabled: true,
    pointLightLayer: layer,
    culledByViewport: false,
    localWidth: width,
    localHeight: height,
    quantizedWidth: width,
    quantizedHeight: height,
    cornerRadius: 12,
    squircleExponent: 2.0,
    bevelWidth: 24,
    shape: { kind: 'rect' as const },
  });

  const trackEventListeners = (target: EventTarget) => {
    const origAdd = target.addEventListener.bind(target);
    const origRemove = target.removeEventListener.bind(target);
    const active = new Map<string, Set<EventListenerOrEventListenerObject>>();

    const getCapture = (options?: boolean | AddEventListenerOptions | EventListenerOptions): boolean =>
      typeof options === 'boolean' ? options : Boolean(options?.capture);
    const keyFor = (type: string, capture: boolean) => `${type}|${capture ? 'capture' : 'bubble'}`;

    const removeEntry = (k: string, listener: EventListenerOrEventListenerObject) => {
      const set = active.get(k);
      if (set) {
        set.delete(listener);
        if (set.size === 0) active.delete(k);
      }
    };

    target.addEventListener = ((
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: boolean | AddEventListenerOptions
    ) => {
      if (listener) {
        const k = keyFor(type, getCapture(options));
        const signal = typeof options === 'object' ? options?.signal : undefined;
        if (!signal?.aborted) {
          let set = active.get(k);
          if (!set) {
            set = new Set();
            active.set(k, set);
          }
          set.add(listener);
          if (signal) {
            signal.addEventListener('abort', () => removeEntry(k, listener), { once: true });
          }
        }
      }
      return origAdd(type, listener, options);
    }) as typeof target.addEventListener;

    target.removeEventListener = ((
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: boolean | EventListenerOptions
    ) => {
      if (listener) {
        removeEntry(keyFor(type, getCapture(options)), listener);
      }
      return origRemove(type, listener, options);
    }) as typeof target.removeEventListener;

    return {
      activeCount: (): number => {
        let total = 0;
        for (const s of active.values()) total += s.size;
        return total;
      },
      activeKeys: (): string[] => Array.from(active.keys()).sort(),
      restore: (): void => {
        target.addEventListener = origAdd;
        target.removeEventListener = origRemove;
      },
    };
  };

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    setViewportSize(VP_W, VP_H);
    setDpr(1);
    raf = installSoftGlassManualRaf();
    gfx = installUnderlayGraphicsMock({ allowWebGL2: true });
  });

  afterEach(() => {
    while (getSharedSoftGlassRefCount(document) > 0) {
      releaseSharedSoftGlassEngine(document);
    }
    clearSoftGlassModuleCaches();
    gfx?.restore();
    gfx = null;
    raf?.restore();
    raf = null;
    restoreDpr();
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it.each(['local-underlay', 'overlay'] as const)(
    '1. tracks non-composed ShadowRoot transitionrun/transitionend/transitioncancel, animationstart/animationend/animationcancel, and scroll events (including opacity:0 Frame 0) and settles cleanly to 0 FPS (%s)',
    (layer) => {
      const srHost = document.createElement('div');
      const sr = srHost.attachShadow({ mode: 'open' });

      const scrollWrap = document.createElement('div');
      scrollWrap.style.overflow = 'auto';
      mockRect(scrollWrap, { top: 0, left: 0, width: 1440, height: 1000 });

      const panelHost = document.createElement('div');
      panelHost.style.position = 'relative';
      const plate = document.createElement('div');
      plate.setAttribute('data-apogee-glass-plate', '1');
      plate.style.position = 'absolute';
      plate.style.opacity = '0'; // Frame 0 starts completely invisible!
      mockLayoutAndVisualRect(
        panelHost,
        { width: 320, height: 200 },
        { top: 100, left: 400, width: 320, height: 200 }
      );
      mockLayoutAndVisualRect(
        plate,
        { width: 320, height: 200 },
        { top: 100, left: 400, width: 320, height: 200 }
      );
      panelHost.appendChild(plate);
      scrollWrap.appendChild(panelHost);
      sr.appendChild(scrollWrap);
      document.body.appendChild(srHost);

      // Verify non-composed events genuinely do NOT cross the ShadowRoot boundary to document
      let docSawNonComposed = 0;
      const docTrap = () => {
        docSawNonComposed += 1;
      };
      for (const evType of ['transitionrun', 'transitionend', 'transitioncancel', 'animationstart', 'animationend', 'animationcancel', 'scroll']) {
        document.addEventListener(evType, docTrap, true);
      }

      const srTracker = trackEventListeners(sr);
      const pl = new GlassPointLightEngine(document, { enabled: true, intensity: 1.0, radius: 500 });
      try {
        pl.syncSurface(makeRectDesc(plate, 320, 200, layer));
        expect(srTracker.activeCount(), 'ShadowRoot listeners attached on syncSurface').toBeGreaterThan(0);

        // Frame 0 at opacity:0 -> suppressed & idle (0 FPS)
        gfx!.draws.length = 0;
        pl.setCursor(560, 200, true, true);
        expect(pl.getStats().visibleLitSurfaces, 'Frame 0 opacity:0 suppressed').toBe(0);
        expect(gfx!.draws).toHaveLength(0);
        expect(pl.getStats().active).toBe(false);
        expect(raf!.pendingCount()).toBe(0);

        // --- A. CSS transitionrun (composed: false) inside ShadowRoot wakes tracking from opacity:0 ---
        plate.dispatchEvent(new Event('transitionrun', { bubbles: true, composed: false }));
        expect(docSawNonComposed, 'non-composed transitionrun never reached document').toBe(0);
        expect(raf!.pendingCount(), 'transitionrun inside ShadowRoot must schedule rAF tracking').toBeGreaterThan(0);

        // Tick 1: opacity rises 0 -> 0.5 and geometry slides top 100 -> 120
        plate.style.opacity = '0.5';
        mockLayoutAndVisualRect(panelHost, { width: 320, height: 200 }, { top: 120, left: 400, width: 320, height: 200 });
        mockLayoutAndVisualRect(plate, { width: 320, height: 200 }, { top: 120, left: 400, width: 320, height: 200 });
        gfx!.draws.length = 0;
        raf!.flushOne();

        expect(pl.getStats().visibleLitSurfaces, 'rAF tick 1 activates visibility from opacity:0').toBe(1);
        const tick1Draw = gfx!.draws.at(-1)!;
        expect(tick1Draw, 'tick 1 rendered draw').toBeDefined();
        expect(tick1Draw.intensity).toBeCloseTo(0.5, 3);
        if (layer === 'local-underlay') {
          expect(tick1Draw.lightPos).toEqual([560 - 400 + 6, 200 - 120 + 6]);
        } else {
          expect(tick1Draw.quadRect).toEqual([400, 120, 320, 200]);
        }

        // Tick 2: opacity reaches 1.0 and geometry settles at top 140
        plate.style.opacity = '1';
        mockLayoutAndVisualRect(panelHost, { width: 320, height: 200 }, { top: 140, left: 400, width: 320, height: 200 });
        mockLayoutAndVisualRect(plate, { width: 320, height: 200 }, { top: 140, left: 400, width: 320, height: 200 });
        gfx!.draws.length = 0;
        raf!.flushOne();

        const tick2Draw = gfx!.draws.at(-1)!;
        expect(tick2Draw.intensity).toBeCloseTo(1.0, 3);
        if (layer === 'local-underlay') {
          expect(tick2Draw.lightPos).toEqual([560 - 400 + 6, 200 - 140 + 6]);
        } else {
          expect(tick2Draw.quadRect).toEqual([400, 140, 320, 200]);
        }

        // Settle via non-composed transitionend -> returns cleanly to 0 FPS
        plate.dispatchEvent(new Event('transitionend', { bubbles: true, composed: false }));
        raf!.flushAll(20, 16);
        expect(pl.getStats().active, 'transitionend settles to 0 FPS').toBe(false);
        expect(raf!.pendingCount(), '0 pending rAF after transitionend settle').toBe(0);

        // --- B. transitioncancel inside ShadowRoot also settles cleanly to 0 FPS ---
        plate.dispatchEvent(new Event('transitionrun', { bubbles: true, composed: false }));
        expect(raf!.pendingCount()).toBeGreaterThan(0);
        mockLayoutAndVisualRect(plate, { width: 320, height: 200 }, { top: 150, left: 400, width: 320, height: 200 });
        raf!.flushOne();
        plate.dispatchEvent(new Event('transitioncancel', { bubbles: true, composed: false }));
        raf!.flushAll(20, 16);
        expect(pl.getStats().active, 'transitioncancel settles to 0 FPS').toBe(false);
        expect(raf!.pendingCount()).toBe(0);

        // --- C. CSS animationstart -> animationend & animationcancel inside ShadowRoot (from opacity:0) ---
        plate.style.opacity = '0';
        pl.notifyPositionChanged(plate);
        expect(pl.getStats().visibleLitSurfaces).toBe(0);
        raf!.flushAll(20, 16);
        expect(raf!.pendingCount()).toBe(0);

        panelHost.dispatchEvent(new Event('animationstart', { bubbles: true, composed: false }));
        expect(raf!.pendingCount(), 'animationstart schedules rAF tracking').toBeGreaterThan(0);
        plate.style.opacity = '0.75';
        mockLayoutAndVisualRect(plate, { width: 320, height: 200 }, { top: 175, left: 410, width: 320, height: 200 });
        gfx!.draws.length = 0;
        raf!.flushOne();

        expect(pl.getStats().visibleLitSurfaces).toBe(1);
        const animDraw = gfx!.draws.at(-1)!;
        expect(animDraw.intensity).toBeCloseTo(0.75, 3);
        if (layer === 'local-underlay') {
          expect(animDraw.lightPos).toEqual([560 - 410 + 6, 200 - 175 + 6]);
        } else {
          expect(animDraw.quadRect).toEqual([410, 175, 320, 200]);
        }

        panelHost.dispatchEvent(new Event('animationend', { bubbles: true, composed: false }));
        raf!.flushAll(20, 16);
        expect(pl.getStats().active, 'animationend settles to 0 FPS').toBe(false);
        expect(raf!.pendingCount()).toBe(0);

        panelHost.dispatchEvent(new Event('animationstart', { bubbles: true, composed: false }));
        expect(raf!.pendingCount()).toBeGreaterThan(0);
        panelHost.dispatchEvent(new Event('animationcancel', { bubbles: true, composed: false }));
        raf!.flushAll(20, 16);
        expect(pl.getStats().active, 'animationcancel settles to 0 FPS').toBe(false);
        expect(raf!.pendingCount()).toBe(0);

        // --- D. Non-bubbling, non-composed scroll inside ShadowRoot updates live scrolled geometry ---
        mockLayoutAndVisualRect(plate, { width: 320, height: 200 }, { top: 230, left: 420, width: 320, height: 200 });
        gfx!.draws.length = 0;
        scrollWrap.dispatchEvent(new Event('scroll', { bubbles: false, composed: false }));
        raf!.flushAll(20, 16);

        expect(gfx!.draws.length, 'ShadowRoot scroll triggered geometry refresh draw').toBeGreaterThan(0);
        const scrollDraw = gfx!.draws.at(-1)!;
        if (layer === 'local-underlay') {
          expect(scrollDraw.lightPos).toEqual([560 - 420 + 6, 200 - 230 + 6]);
        } else {
          expect(scrollDraw.quadRect).toEqual([420, 230, 320, 200]);
        }
        expect(pl.getStats().active, 'scroll tracking returns to 0 FPS when settled').toBe(false);
        expect(docSawNonComposed, 'none of the non-composed ShadowRoot events leaked to document').toBe(0);

        // Detach surface -> ZERO leaked listeners on ShadowRoot!
        pl.detachSurface(plate);
        expect(srTracker.activeCount(), 'detachSurface removes all ShadowRoot listeners').toBe(0);
      } finally {
        pl.dispose();
        srTracker.restore();
        for (const evType of ['transitionrun', 'transitionend', 'transitioncancel', 'animationstart', 'animationend', 'animationcancel', 'scroll']) {
          document.removeEventListener(evType, docTrap, true);
        }
      }
      expect(srTracker.activeCount(), 'dispose leaves 0 ShadowRoot listeners').toBe(0);
    }
  );

  it('2. ref-counts shared ShadowRoot listeners across multiple surfaces, isolates distinct ShadowRoots, cleans up when surfaces move across Light DOM <-> ShadowRootA <-> ShadowRootB, and leaks 0 listeners on detach/dispose', () => {
    const hostA = document.createElement('div');
    const srA = hostA.attachShadow({ mode: 'open' });
    const wrapA = document.createElement('div');
    const srA1 = document.createElement('div');
    const srA2 = document.createElement('div');
    mockLayoutAndVisualRect(srA1, { width: 200, height: 120 }, { top: 80, left: 100, width: 200, height: 120 });
    mockLayoutAndVisualRect(srA2, { width: 200, height: 120 }, { top: 240, left: 100, width: 200, height: 120 });
    wrapA.append(srA1, srA2);
    srA.appendChild(wrapA);

    const hostB = document.createElement('div');
    const srB = hostB.attachShadow({ mode: 'open' });
    const wrapB = document.createElement('div');
    const srB1 = document.createElement('div');
    mockLayoutAndVisualRect(srB1, { width: 200, height: 120 }, { top: 80, left: 420, width: 200, height: 120 });
    wrapB.appendChild(srB1);
    srB.appendChild(wrapB);

    const lightHost = document.createElement('div');
    const mover = document.createElement('div');
    mockLayoutAndVisualRect(mover, { width: 180, height: 100 }, { top: 420, left: 260, width: 180, height: 100 });
    lightHost.appendChild(mover);

    document.body.append(hostA, hostB, lightHost);

    const trackA = trackEventListeners(srA);
    const trackB = trackEventListeners(srB);

    const pl = new GlassPointLightEngine(document, { enabled: true, intensity: 1.0, radius: 600 });
    try {
      // Attach two surfaces sharing srA -> listener count must NOT double
      pl.syncSurface(makeRectDesc(srA1, 200, 120, 'local-underlay'));
      const countAfterFirstInA = trackA.activeCount();
      expect(countAfterFirstInA).toBeGreaterThan(0);

      pl.syncSurface(makeRectDesc(srA2, 200, 120, 'local-underlay'));
      expect(trackA.activeCount(), 'shared ShadowRoot listeners must be ref-counted, not duplicated').toBe(
        countAfterFirstInA
      );

      // Attach surface in distinct srB -> independent listener set
      pl.syncSurface(makeRectDesc(srB1, 200, 120, 'local-underlay'));
      const countInB = trackB.activeCount();
      expect(countInB).toBeGreaterThan(0);

      // Attach mover in Light DOM -> neither ShadowRoot changes
      pl.syncSurface(makeRectDesc(mover, 180, 100, 'local-underlay'));
      expect(trackA.activeCount()).toBe(countAfterFirstInA);
      expect(trackB.activeCount()).toBe(countInB);

      pl.setCursor(260, 260, true, true);
      raf!.flushAll(20, 16);

      // Detach srA1 while srA2 remains -> srA listeners MUST stay active!
      pl.detachSurface(srA1);
      expect(trackA.activeCount(), 'srA keeps listeners while srA2 still attached').toBe(countAfterFirstInA);

      mockLayoutAndVisualRect(srA2, { width: 200, height: 120 }, { top: 265, left: 115, width: 200, height: 120 });
      gfx!.draws.length = 0;
      srA2.dispatchEvent(new Event('transitionrun', { bubbles: true, composed: false }));
      raf!.flushOne();
      expect(
        gfx!.draws.some(
          (d) =>
            d.renderRole === 3 &&
            d.quadRect[2] === 200 &&
            d.lightPos !== null &&
            Math.abs(d.lightPos[0] - (260 - 115 + 6)) < 0.5 &&
            Math.abs(d.lightPos[1] - (260 - 265 + 6)) < 0.5
        ),
        'remaining srA2 still tracks transitions inside srA after srA1 detaches'
      ).toBe(true);
      srA2.dispatchEvent(new Event('transitionend', { bubbles: true, composed: false }));
      raf!.flushAll(20, 16);

      // Detach last surface in srA (srA2) -> srA has 0 listeners while srB remains active!
      pl.detachSurface(srA2);
      expect(trackA.activeCount(), 'last surface detached from srA -> 0 listeners').toBe(0);
      expect(trackB.activeCount(), 'srB unaffected by srA detach').toBe(countInB);

      // Reparent mover: Light DOM -> srA -> srB -> Light DOM
      wrapA.appendChild(mover);
      pl.syncSurface(makeRectDesc(mover, 180, 100, 'local-underlay'));
      expect(trackA.activeCount(), 'mover entering srA attaches srA listeners').toBe(countAfterFirstInA);

      mockLayoutAndVisualRect(mover, { width: 180, height: 100 }, { top: 300, left: 200, width: 180, height: 100 });
      gfx!.draws.length = 0;
      wrapA.dispatchEvent(new Event('scroll', { bubbles: false, composed: false }));
      raf!.flushAll(20, 16);
      expect(
        gfx!.draws.some((d) => d.renderRole === 3 && d.quadRect[2] === 180 && d.lightPos?.[1] === 260 - 300 + 6),
        'mover tracks scroll after reparenting into srA'
      ).toBe(true);

      // Detach srB1 so mover becomes sole surface when moved into srB
      pl.detachSurface(srB1);
      expect(trackB.activeCount(), 'srB1 detached -> srB has 0 listeners').toBe(0);

      // Move mover from srA -> srB: srA MUST drop to 0 listeners, srB MUST acquire listeners!
      wrapB.appendChild(mover);
      pl.syncSurface(makeRectDesc(mover, 180, 100, 'local-underlay'));
      expect(trackA.activeCount(), 'mover leaving srA removes srA listeners').toBe(0);
      expect(trackB.activeCount(), 'mover entering srB attaches srB listeners').toBe(countInB);

      mockLayoutAndVisualRect(mover, { width: 180, height: 100 }, { top: 310, left: 210, width: 180, height: 100 });
      gfx!.draws.length = 0;
      mover.dispatchEvent(new Event('transitionrun', { bubbles: true, composed: false }));
      raf!.flushOne();
      expect(
        gfx!.draws.some((d) => d.renderRole === 3 && d.quadRect[2] === 180 && d.lightPos?.[0] === 260 - 210 + 6),
        'mover tracks transitionrun after reparenting into srB'
      ).toBe(true);
      mover.dispatchEvent(new Event('transitionend', { bubbles: true, composed: false }));
      raf!.flushAll(20, 16);

      // Move mover from srB back to Light DOM -> srB MUST drop to 0 listeners!
      lightHost.appendChild(mover);
      pl.syncSurface(makeRectDesc(mover, 180, 100, 'local-underlay'));
      expect(trackB.activeCount(), 'mover leaving srB back to Light DOM removes srB listeners').toBe(0);

      // Re-attach srB1, then REMOVE srB1 from DOM *before* calling detachSurface(srB1) (exact React/Solid unmount order!)
      // srB1.getRootNode() is now srB1 itself (NOT srB) — engine MUST still remember srB and leak 0 listeners!
      pl.syncSurface(makeRectDesc(srB1, 200, 120, 'local-underlay'));
      expect(trackB.activeCount()).toBe(countInB);
      srB1.remove();
      expect(srB1.getRootNode()).toBe(srB1);
      pl.detachSurface(srB1);
      expect(
        trackB.activeCount(),
        'detachSurface after DOM removal (getRootNode() !== srB) MUST still remove all srB listeners'
      ).toBe(0);

      // Re-attach into srB, remove hostB from document, then dispose() -> still 0 listeners on srB!
      wrapB.appendChild(srB1);
      pl.syncSurface(makeRectDesc(srB1, 200, 120, 'local-underlay'));
      expect(trackB.activeCount()).toBe(countInB);
      hostB.remove();
      pl.dispose();
      expect(trackA.activeCount(), 'dispose leaves 0 listeners on srA').toBe(0);
      expect(trackB.activeCount(), 'dispose leaves 0 listeners on srB even after shadow host detached').toBe(0);
    } finally {
      pl.dispose();
      trackA.restore();
      trackB.restore();
    }
  });

  it('3. local-underlay compensates .sg-point-light-local CSS opacity (linear p, never p^2) while keeping standalone plate opacity, ancestor opacity, and opacity:0 suppression exact', () => {
    const styleEl = document.createElement('style');
    styleEl.textContent = `
      [data-test-fade-host][data-test-fade-p="0.5"] > * { opacity: 0.5; }
      [data-test-fade-host][data-test-fade-p="0.25"] > * { opacity: 0.25; }
      [data-test-fade-host][data-test-fade-p="0.8"] > * { opacity: 0.8; }
      [data-test-fade-host][data-test-fade-p="0.05"] > * { opacity: 0.05; }
      [data-test-fade-host][data-test-fade-p="0"] > * { opacity: 0; }
    `;
    document.head.appendChild(styleEl);

    const ancestor = document.createElement('div');
    const host = document.createElement('div');
    host.setAttribute('data-test-fade-host', '1');
    host.style.position = 'relative';
    const plate = document.createElement('div');
    plate.setAttribute('data-apogee-glass-plate', '1');
    plate.style.position = 'absolute';
    mockLayoutAndVisualRect(host, { width: 280, height: 180 }, { top: 150, left: 300, width: 280, height: 180 });
    mockLayoutAndVisualRect(plate, { width: 280, height: 180 }, { top: 150, left: 300, width: 280, height: 180 });
    host.appendChild(plate);
    ancestor.appendChild(host);
    document.body.appendChild(ancestor);

    const BASE_INTENSITY = 1.08;
    const pl = new GlassPointLightEngine(document, { enabled: true, intensity: BASE_INTENSITY, radius: 500 });
    try {
      pl.syncSurface(makeRectDesc(plate, 280, 180, 'local-underlay'));

      // Baseline: plate=1, canvas=1, ancestor=1 -> uIntensity === BASE_INTENSITY
      gfx!.draws.length = 0;
      pl.setCursor(440, 240, true, true);
      expect(pl.getStats().visibleLitSurfaces).toBe(1);
      expect(gfx!.draws.at(-1)!.intensity).toBeCloseTo(BASE_INTENSITY, 4);

      const localCanvas = host.querySelector<HTMLCanvasElement>(':scope > .sg-point-light-local')!;
      expect(localCanvas).not.toBeNull();

      // A. Co-fading via Backdrop-Root-free direct-child CSS rule: BOTH plate & .sg-point-light-local get CSS opacity p
      //    Composited on-screen intensity = uIntensity * canvasCssOpacity MUST equal BASE_INTENSITY * p (linear p, NOT p^2!)
      for (const p of [0.8, 0.5, 0.25, 0.05]) {
        host.setAttribute('data-test-fade-p', String(p));
        expect(Number.parseFloat(window.getComputedStyle(plate).opacity)).toBeCloseTo(p, 5);
        expect(Number.parseFloat(window.getComputedStyle(localCanvas).opacity)).toBeCloseTo(p, 5);

        gfx!.draws.length = 0;
        pl.notifyPositionChanged(plate);
        expect(pl.getStats().visibleLitSurfaces, `co-fade p=${p} lit`).toBe(1);
        const draw = gfx!.draws.at(-1)!;
        expect(draw.hasNaNUniform, `co-fade p=${p} finite uniforms`).toBe(false);
        expect(draw.intensity * p, `co-fade p=${p}: composited intensity must be linear p, not p^2`).toBeCloseTo(
          BASE_INTENSITY * p,
          4
        );
        expect(draw.intensity, `co-fade p=${p}: shader uIntensity compensates canvas CSS opacity`).toBeCloseTo(
          BASE_INTENSITY,
          4
        );
      }

      // Co-fade to opacity: 0 via CSS rule -> completely suppressed (0 draws, no NaN division by zero!)
      host.setAttribute('data-test-fade-p', '0');
      gfx!.draws.length = 0;
      pl.notifyPositionChanged(plate);
      expect(pl.getStats().visibleLitSurfaces, 'co-fade p=0 suppressed').toBe(0);
      expect(gfx!.draws).toHaveLength(0);
      host.removeAttribute('data-test-fade-p');

      // B. Ancestor opacity < 1 COMBINED with co-fade p < 1 -> canvas CSS opacity p compensated, ancestor opacity preserved
      ancestor.style.opacity = '0.6';
      host.setAttribute('data-test-fade-p', '0.5');
      gfx!.draws.length = 0;
      pl.notifyPositionChanged(plate);
      expect(pl.getStats().visibleLitSurfaces).toBe(1);
      expect(gfx!.draws.at(-1)!.intensity, 'ancestor=0.6 + co-fade=0.5 compensates canvas 0.5 -> 0.6 * BASE').toBeCloseTo(
        BASE_INTENSITY * 0.6,
        4
      );
      host.removeAttribute('data-test-fade-p');
      ancestor.style.opacity = '1';

      // C. Standalone plate opacity < 1 (canvas CSS opacity remains 1) -> exact linear scaling BASE * plateOpacity
      plate.style.opacity = '0.4';
      const rawCanvasOp = window.getComputedStyle(localCanvas).opacity;
      expect(rawCanvasOp === '' ? 1 : Number.parseFloat(rawCanvasOp)).toBeCloseTo(1, 5);
      gfx!.draws.length = 0;
      pl.notifyPositionChanged(plate);
      expect(pl.getStats().visibleLitSurfaces).toBe(1);
      expect(gfx!.draws.at(-1)!.intensity, 'standalone plate=0.4, canvas=1 -> 0.4 * BASE').toBeCloseTo(
        BASE_INTENSITY * 0.4,
        4
      );
      plate.style.opacity = '1';

      // C2. Asymmetric partial opacity: plate=0.4, canvas=0.8 -> shader compensates canvas 0.8 so composited = 0.4 * BASE
      plate.style.opacity = '0.4';
      localCanvas.style.opacity = '0.8';
      gfx!.draws.length = 0;
      pl.notifyPositionChanged(plate);
      expect(pl.getStats().visibleLitSurfaces).toBe(1);
      expect(gfx!.draws.at(-1)!.intensity * 0.8, 'plate=0.4, canvas=0.8 -> composited linear 0.4 * BASE').toBeCloseTo(
        BASE_INTENSITY * 0.4,
        4
      );
      plate.style.opacity = '1';
      localCanvas.style.opacity = '';

      // D. Ancestor opacity < 1 alone (plate=1, canvas=1) -> exact BASE * ancestorOpacity
      ancestor.style.opacity = '0.35';
      gfx!.draws.length = 0;
      pl.notifyPositionChanged(plate);
      expect(pl.getStats().visibleLitSurfaces).toBe(1);
      expect(gfx!.draws.at(-1)!.intensity, 'ancestor=0.35, plate=1, canvas=1 -> 0.35 * BASE').toBeCloseTo(
        BASE_INTENSITY * 0.35,
        4
      );
      ancestor.style.opacity = '1';

      // E. Standalone plate opacity:0 & ancestor opacity:0 suppression + canvas opacity:0 guard (no NaN!)
      plate.style.opacity = '0';
      gfx!.draws.length = 0;
      pl.notifyPositionChanged(plate);
      expect(pl.getStats().visibleLitSurfaces, 'plate opacity:0 suppressed').toBe(0);
      expect(gfx!.draws).toHaveLength(0);
      plate.style.opacity = '1';

      ancestor.style.opacity = '0';
      gfx!.draws.length = 0;
      pl.notifyPositionChanged(plate);
      expect(pl.getStats().visibleLitSurfaces, 'ancestor opacity:0 suppressed').toBe(0);
      expect(gfx!.draws).toHaveLength(0);
      ancestor.style.opacity = '1';

      // Adversarial: canvas forced to opacity:0 while plate is opacity:1 -> MUST NEVER produce NaN/Infinity!
      localCanvas.style.opacity = '0';
      gfx!.draws.length = 0;
      pl.notifyPositionChanged(plate);
      for (const d of gfx!.draws) {
        expect(d.hasNaNUniform, 'canvas opacity:0 must never divide by zero -> NaN').toBe(false);
        expect(Number.isFinite(d.intensity)).toBe(true);
      }
      localCanvas.style.opacity = '';
    } finally {
      pl.dispose();
      styleEl.remove();
    }
  });

  it('4. local-underlay under host CSS scale(...) keeps canvas at untransformed layout dimensions (no double-scaling) and maps viewport cursor into local untransformed surface space', () => {
    const cases: ReadonlyArray<{
      label: string;
      layoutW: number;
      layoutH: number;
      scaleX: number;
      scaleY: number;
      rectLeft: number;
      rectTop: number;
      cursorX: number;
      cursorY: number;
      dpr: number;
    }> = [
      {
        label: 'popup enter scale(0.975) @1x',
        layoutW: 320,
        layoutH: 240,
        scaleX: 0.975,
        scaleY: 0.975,
        rectLeft: 404,
        rectTop: 203,
        cursorX: 560,
        cursorY: 320,
        dpr: 1,
      },
      {
        label: 'aggressive shrink scale(0.5) @1x',
        layoutW: 320,
        layoutH: 240,
        scaleX: 0.5,
        scaleY: 0.5,
        rectLeft: 400,
        rectTop: 200,
        cursorX: 520, // 75% across visual 160px width -> local x = 240
        cursorY: 230, // 25% down visual 120px height -> local y = 60
        dpr: 1,
      },
      {
        label: 'non-uniform scale(0.8, 0.5) @1.5x HiDPI',
        layoutW: 300,
        layoutH: 200,
        scaleX: 0.8,
        scaleY: 0.5,
        rectLeft: 350,
        rectTop: 250,
        cursorX: 470, // 50% of visual 240px -> local x = 150
        cursorY: 325, // 75% of visual 100px -> local y = 150
        dpr: 1.5,
      },
      {
        label: 'upscale scale(1.25) @1x',
        layoutW: 240,
        layoutH: 160,
        scaleX: 1.25,
        scaleY: 1.25,
        rectLeft: 300,
        rectTop: 180,
        cursorX: 600, // visual right edge (300 + 300) -> local x = 240
        cursorY: 380, // visual bottom edge (180 + 200) -> local y = 160
        dpr: 1,
      },
    ];

    for (const c of cases) {
      setDpr(c.dpr);
      const host = document.createElement('div');
      host.style.position = 'relative';
      host.style.transform = `scale(${c.scaleX}, ${c.scaleY})`;

      const plate = document.createElement('div');
      plate.setAttribute('data-apogee-glass-plate', '1');
      plate.style.position = 'absolute';

      const visualW = c.layoutW * c.scaleX;
      const visualH = c.layoutH * c.scaleY;
      mockLayoutAndVisualRect(
        host,
        { width: c.layoutW, height: c.layoutH },
        { top: c.rectTop, left: c.rectLeft, width: visualW, height: visualH }
      );
      mockLayoutAndVisualRect(
        plate,
        { width: c.layoutW, height: c.layoutH },
        { top: c.rectTop, left: c.rectLeft, width: visualW, height: visualH }
      );
      host.appendChild(plate);
      document.body.appendChild(host);

      const pl = new GlassPointLightEngine(document, { enabled: true, intensity: 1.08, radius: 600 });
      try {
        pl.syncSurface(makeRectDesc(plate, c.layoutW, c.layoutH, 'local-underlay'));

        gfx!.draws.length = 0;
        pl.setCursor(c.cursorX, c.cursorY, true, true);
        expect(pl.getStats().visibleLitSurfaces, `${c.label}: lit`).toBe(1);

        const localCanvas = host.querySelector<HTMLCanvasElement>(':scope > .sg-point-light-local')!;
        expect(localCanvas, `${c.label}: local canvas mounted`).not.toBeNull();
        expect(localCanvas.style.display, `${c.label}: visible`).not.toBe('none');

        // Canvas MUST remain sized to untransformed layout dimensions (+ 12px halo), NOT visual scaled rect!
        const expBackingW = Math.ceil((c.layoutW + 12) * c.dpr);
        const expBackingH = Math.ceil((c.layoutH + 12) * c.dpr);
        expect(localCanvas.width, `${c.label}: backing width uses untransformed layoutW`).toBe(expBackingW);
        expect(localCanvas.height, `${c.label}: backing height uses untransformed layoutH`).toBe(expBackingH);
        expect(Number.parseFloat(localCanvas.style.width), `${c.label}: CSS width uses untransformed layoutW`).toBeCloseTo(
          expBackingW / c.dpr,
          3
        );
        expect(Number.parseFloat(localCanvas.style.height), `${c.label}: CSS height uses untransformed layoutH`).toBeCloseTo(
          expBackingH / c.dpr,
          3
        );

        const draw = gfx!.draws.filter((d) => d.renderRole === 3).at(-1)!;
        expect(draw, `${c.label}: WebGL2 local-underlay draw`).toBeDefined();
        expect(draw.hasNaNUniform, `${c.label}: finite uniforms`).toBe(false);
        expect(draw.quadRect, `${c.label}: uQuadRect stays in untransformed layout space`).toEqual([
          6,
          6,
          c.layoutW,
          c.layoutH,
        ]);

        const expectedLocalX = (c.cursorX - c.rectLeft) / c.scaleX + 6;
        const expectedLocalY = (c.cursorY - c.rectTop) / c.scaleY + 6;
        expect(draw.lightPos![0], `${c.label}: uLightPos.x mapped into local untransformed space`).toBeCloseTo(
          expectedLocalX,
          2
        );
        expect(draw.lightPos![1], `${c.label}: uLightPos.y mapped into local untransformed space`).toBeCloseTo(
          expectedLocalY,
          2
        );
      } finally {
        pl.dispose();
        host.remove();
      }
    }

    // End-to-end check through SvgGlassFilterEngine.attachSurface() with host scale(0.5)
    setDpr(1);
    const svgHost = document.createElement('div');
    svgHost.style.position = 'relative';
    svgHost.style.transform = 'scale(0.5)';
    const svgPlate = document.createElement('div');
    svgPlate.setAttribute('data-apogee-glass-plate', '1');
    svgPlate.style.position = 'absolute';
    mockLayoutAndVisualRect(svgHost, { width: 320, height: 200 }, { top: 200, left: 400, width: 160, height: 100 });
    mockLayoutAndVisualRect(svgPlate, { width: 320, height: 200 }, { top: 200, left: 400, width: 160, height: 100 });
    svgHost.appendChild(svgPlate);
    document.body.appendChild(svgHost);

    const svgEngine = new SvgGlassFilterEngine(document, { pointLight: 'prism-sectoral' });
    try {
      svgEngine.attachSurface(svgPlate, {
        preset: 'ide-popover',
        pointLightLayer: 'local-underlay',
        viewportCulling: false,
      });
      gfx!.draws.length = 0;
      svgEngine.setPointLightCursor(480, 250, true, true); // exact visual center of [400..560] x [200..300]

      const localCanvas = svgHost.querySelector<HTMLCanvasElement>(':scope > .sg-point-light-local')!;
      expect(localCanvas).not.toBeNull();
      expect(localCanvas.style.width).toBe('332px');
      expect(localCanvas.style.height).toBe('212px');

      const draw = gfx!.draws.filter((d) => d.renderRole === 3).at(-1)!;
      expect(draw.quadRect).toEqual([6, 6, 320, 200]);
      expect(draw.lightPos![0]).toBeCloseTo(160 + 6, 2);
      expect(draw.lightPos![1]).toBeCloseTo(100 + 6, 2);

      // Dynamic post-mount scale transition: scale(1) -> scale(0.5) MUST NOT shrink .sg-point-light-local canvas!
      svgHost.style.transform = 'scale(1)';
      mockLayoutAndVisualRect(svgHost, { width: 320, height: 200 }, { top: 200, left: 400, width: 320, height: 200 });
      mockLayoutAndVisualRect(svgPlate, { width: 320, height: 200 }, { top: 200, left: 400, width: 320, height: 200 });
      svgEngine.notifySurfacePositionChanged(svgPlate);
      expect(localCanvas.style.width).toBe('332px');
      expect(localCanvas.style.height).toBe('212px');

      svgHost.style.transform = 'scale(0.5)';
      mockLayoutAndVisualRect(svgHost, { width: 320, height: 200 }, { top: 250, left: 480, width: 160, height: 100 });
      mockLayoutAndVisualRect(svgPlate, { width: 320, height: 200 }, { top: 250, left: 480, width: 160, height: 100 });
      svgEngine.notifySurfacePositionChanged(svgPlate);
      gfx!.draws.length = 0;
      svgEngine.setPointLightCursor(600, 325, true, true); // 75% across [480..640], 75% down [250..350]
      expect(localCanvas.style.width, 'canvas stays 332px after dynamic scale(0.5)').toBe('332px');
      expect(localCanvas.style.height, 'canvas stays 212px after dynamic scale(0.5)').toBe('212px');
      const scaledDraw = gfx!.draws.filter((d) => d.renderRole === 3).at(-1)!;
      expect(scaledDraw.quadRect).toEqual([6, 6, 320, 200]);
      expect(scaledDraw.lightPos![0]).toBeCloseTo(240 + 6, 2);
      expect(scaledDraw.lightPos![1]).toBeCloseTo(150 + 6, 2);
    } finally {
      svgEngine.dispose();
      svgHost.remove();
    }
  });

  it('5. combined Console-like ShadowRoot enter animation: co-fading opacity (0 -> 0.4 -> 1) + CSS scale (0.975 -> 1) + non-composed transitionrun/end with zero NaN, zero double-scaling, linear opacity, and zero listener leaks', () => {
    const srHost = document.createElement('div');
    const sr = srHost.attachShadow({ mode: 'open' });
    const srStyle = document.createElement('style');
    srStyle.textContent = `
      [data-rail-fade="0"] > * { opacity: 0; }
      [data-rail-fade="0.4"] > * { opacity: 0.4; }
      [data-rail-fade="1"] > * { opacity: 1; }
    `;
    sr.appendChild(srStyle);

    const rail = document.createElement('aside');
    rail.style.position = 'relative';
    rail.style.transform = 'scale(0.975)';
    rail.setAttribute('data-rail-fade', '0');

    const plate = document.createElement('div');
    plate.setAttribute('data-apogee-glass-plate', '1');
    plate.style.position = 'absolute';

    const setScalePose = (scale: number, left: number, top: number) => {
      rail.style.transform = `scale(${scale})`;
      const vw = 360 * scale;
      const vh = 600 * scale;
      mockLayoutAndVisualRect(rail, { width: 360, height: 600 }, { top, left, width: vw, height: vh });
      mockLayoutAndVisualRect(plate, { width: 360, height: 600 }, { top, left, width: vw, height: vh });
    };
    setScalePose(0.975, 1004.5, 107.5);
    rail.appendChild(plate);
    sr.appendChild(rail);
    document.body.appendChild(srHost);

    const srTracker = trackEventListeners(sr);
    const BASE = 1.08;
    const engine = new SvgGlassFilterEngine(document, {
      pointLight: { ...DEFAULT_POINT_LIGHT_CONFIG, intensity: BASE },
    });
    try {
      const handle = engine.attachSurface(plate, {
        preset: 'ide-dark-card',
        pointLightLayer: 'local-underlay',
        viewportCulling: false,
      });
      expect(srTracker.activeCount()).toBeGreaterThan(0);

      // Frame 0: opacity 0, idle at 0 FPS
      gfx!.draws.length = 0;
      engine.setPointLightCursor(1180, 400, true, true);
      expect(engine.getPointLightStats().visibleLitSurfaces).toBe(0);
      expect(engine.getPointLightStats().active).toBe(false);

      // Non-composed transitionrun inside ShadowRoot starts enter animation
      rail.dispatchEvent(new Event('transitionrun', { bubbles: true, composed: false }));
      expect(raf!.pendingCount()).toBeGreaterThan(0);

      // Mid-flight: scale(0.985), co-fade opacity 0.4
      rail.setAttribute('data-rail-fade', '0.4');
      setScalePose(0.985, 1002.7, 104.5);
      gfx!.draws.length = 0;
      raf!.flushOne();

      const localCanvas = rail.querySelector<HTMLCanvasElement>(':scope > .sg-point-light-local')!;
      expect(localCanvas).not.toBeNull();
      expect(localCanvas.style.width).toBe('372px'); // untransformed 360 + 12
      expect(localCanvas.style.height).toBe('612px'); // untransformed 600 + 12

      const midDraw = gfx!.draws.filter((d) => d.renderRole === 3).at(-1)!;
      expect(midDraw).toBeDefined();
      expect(midDraw.hasNaNUniform).toBe(false);
      expect(midDraw.quadRect).toEqual([6, 6, 360, 600]);
      // Linear opacity: uIntensity compensates canvas CSS opacity 0.4 -> uIntensity === BASE
      expect(midDraw.intensity).toBeCloseTo(BASE, 3);
      expect(midDraw.lightPos![0]).toBeCloseTo((1180 - 1002.7) / 0.985 + 6, 2);
      expect(midDraw.lightPos![1]).toBeCloseTo((400 - 104.5) / 0.985 + 6, 2);

      // Degenerate zero-width scale(0) pose mid-flight must NEVER emit NaN/Infinity
      setScalePose(0, 1180, 400);
      gfx!.draws.length = 0;
      raf!.flushOne();
      for (const d of gfx!.draws) {
        expect(d.hasNaNUniform).toBe(false);
      }

      // Settled pose: scale(1), opacity 1 + transitionend
      rail.setAttribute('data-rail-fade', '1');
      setScalePose(1, 1000, 100);
      gfx!.draws.length = 0;
      raf!.flushOne();
      const endDraw = gfx!.draws.filter((d) => d.renderRole === 3).at(-1)!;
      expect(endDraw.quadRect).toEqual([6, 6, 360, 600]);
      expect(endDraw.intensity).toBeCloseTo(BASE, 3);
      expect(endDraw.lightPos![0]).toBeCloseTo(180 + 6, 2);
      expect(endDraw.lightPos![1]).toBeCloseTo(300 + 6, 2);

      rail.dispatchEvent(new Event('transitionend', { bubbles: true, composed: false }));
      raf!.flushAll(20, 16);
      expect(engine.getPointLightStats().active).toBe(false);

      handle.dispose();
      expect(srTracker.activeCount(), 'handle.dispose() removes all ShadowRoot listeners').toBe(0);
      expect(sr.querySelectorAll('svg[data-apogee-owned="1"]')).toHaveLength(0);
      expect(rail.querySelectorAll('.sg-point-light-local')).toHaveLength(0);
    } finally {
      engine.dispose();
      srTracker.restore();
      srHost.remove();
    }
    expect(srTracker.activeCount()).toBe(0);
  });
});

describe('Adversarial: Open-Edge L-Panel Sub-12px Continuous Collapse & Zero-Encode Parametric Invariance', () => {
  let gfx: UnderlayGraphicsRecorder | null = null;
  let raf: ManualRafHarness | null = null;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    setViewportSize(1440, 900);
    raf = installSoftGlassManualRaf();
    gfx = installUnderlayGraphicsMock({ allowWebGL2: true });
  });

  afterEach(() => {
    while (getSharedSoftGlassRefCount(document) > 0) {
      releaseSharedSoftGlassEngine(document);
    }
    clearSoftGlassModuleCaches();
    gfx?.restore();
    gfx = null;
    raf?.restore();
    raf = null;
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  /** Extracts all explicit (x, y) coordinate pairs from M/L commands in an SVG path string. */
  const parsePathVertices = (pathStr: string): Array<[number, number]> => {
    const match = pathStr.match(/path\(\s*['"]([^'"]+)['"]\s*\)/);
    const d = match ? match[1] : pathStr;
    const verts: Array<[number, number]> = [];
    const cmdRe = /[ML]\s*(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/g;
    let m: RegExpExecArray | null;
    while ((m = cmdRe.exec(d)) !== null) {
      verts.push([Number.parseFloat(m[1]), Number.parseFloat(m[2])]);
    }
    return verts;
  };

  it('1. resolveLPanelGeometry() collapses armW/armH continuously below 12px down to 1px ONLY when the arm outer edge is open (all 4 orientations), retains 12px floor when closed or wrong edges open, and preserves (0,1] fractional ratios', () => {
    const W = 1000;
    const H = 800;
    const orientations: ReadonlyArray<{
      orientation: SoftGlassLPanelOrientation;
      vertEdge: keyof SoftGlassOpenEdges;
      horizEdge: keyof SoftGlassOpenEdges;
      nonArmEdges: SoftGlassOpenEdges;
    }> = [
      { orientation: 'top-left', vertEdge: 'left', horizEdge: 'top', nonArmEdges: { right: true, bottom: true } },
      { orientation: 'top-right', vertEdge: 'right', horizEdge: 'top', nonArmEdges: { left: true, bottom: true } },
      { orientation: 'bottom-left', vertEdge: 'left', horizEdge: 'bottom', nonArmEdges: { right: true, top: true } },
      { orientation: 'bottom-right', vertEdge: 'right', horizEdge: 'bottom', nonArmEdges: { left: true, top: true } },
    ];

    const sub12Pixels = [11.5, 10, 8, 6, 4, 2, 1.5, 1.01];

    for (const cfg of orientations) {
      const openAll: SoftGlassOpenEdges = { top: true, right: true, bottom: true, left: true };
      const openVertOnly: SoftGlassOpenEdges = { [cfg.vertEdge]: true };
      const openHorizOnly: SoftGlassOpenEdges = { [cfg.horizEdge]: true };

      // 1a. Sub-12px continuous collapse when arm outer edge is open (no stall at 12px!)
      for (const armPx of sub12Pixels) {
        const gVert = resolveLPanelGeometry(W, H, 0, 2, cfg.orientation, armPx, 46, 12, openVertOnly);
        expect(gVert.armW, `${cfg.orientation} open ${cfg.vertEdge}: armW=${armPx}`).toBeCloseTo(armPx, 5);
        expect(gVert.notchW, `${cfg.orientation} open ${cfg.vertEdge}: notchW`).toBeCloseTo(W - armPx, 5);

        const gHoriz = resolveLPanelGeometry(W, H, 0, 2, cfg.orientation, 200, armPx, 12, openHorizOnly);
        expect(gHoriz.armH, `${cfg.orientation} open ${cfg.horizEdge}: armH=${armPx}`).toBeCloseTo(armPx, 5);
        expect(gHoriz.notchH, `${cfg.orientation} open ${cfg.horizEdge}: notchH`).toBeCloseTo(H - armPx, 5);

        const gBoth = resolveLPanelGeometry(W, H, 0, 2, cfg.orientation, armPx, armPx, 12, openAll);
        expect(gBoth.armW, `${cfg.orientation} openAll armW=${armPx}`).toBeCloseTo(armPx, 5);
        expect(gBoth.armH, `${cfg.orientation} openAll armH=${armPx}`).toBeCloseTo(armPx, 5);
      }

      // 1b. Exact 1px floor via proportional ratios (0.001 * 1000 = 1px; sub-1px 0.0002 * 1000 = 0.2px -> clamped to 1px)
      const gOnePx = resolveLPanelGeometry(W, H, 0, 2, cfg.orientation, 0.001, 1 / H, 12, openAll);
      expect(gOnePx.armW, `${cfg.orientation}: collapses down to exact 1px`).toBeCloseTo(1, 5);
      expect(gOnePx.armH, `${cfg.orientation}: armH collapses down to exact 1px`).toBeCloseTo(1, 5);

      const gSubOnePx = resolveLPanelGeometry(W, H, 0, 2, cfg.orientation, 0.0002, 0.0002, 12, openAll);
      expect(gSubOnePx.armW, `${cfg.orientation}: sub-1px clamps cleanly to 1px`).toBe(1);
      expect(gSubOnePx.armH, `${cfg.orientation}: sub-1px armH clamps cleanly to 1px`).toBe(1);

      // 1c. Single-arm open edge only unlocks THAT arm; the closed perpendicular arm keeps its 12px structural floor!
      const gMixedVert = resolveLPanelGeometry(W, H, 0, 2, cfg.orientation, 4, 4, 12, openVertOnly);
      expect(gMixedVert.armW, `${cfg.orientation} only ${cfg.vertEdge} open: armW=4`).toBe(4);
      expect(gMixedVert.armH, `${cfg.orientation} ${cfg.horizEdge} closed: armH stays >= 12`).toBe(12);

      const gMixedHoriz = resolveLPanelGeometry(W, H, 0, 2, cfg.orientation, 4, 4, 12, openHorizOnly);
      expect(gMixedHoriz.armW, `${cfg.orientation} ${cfg.vertEdge} closed: armW stays >= 12`).toBe(12);
      expect(gMixedHoriz.armH, `${cfg.orientation} only ${cfg.horizEdge} open: armH=4`).toBe(4);

      // 1d. Closed L-panel (undefined / {} / opposite non-arm edges open) MUST strictly retain the 12px floor!
      for (const closedEdges of [undefined, {}, cfg.nonArmEdges]) {
        const gClosed = resolveLPanelGeometry(W, H, 0, 2, cfg.orientation, 4, 4, 12, closedEdges);
        expect(gClosed.armW, `${cfg.orientation} closed armW floor=12`).toBe(12);
        expect(gClosed.armH, `${cfg.orientation} closed armH floor=12`).toBe(12);

        const gClosedRatio = resolveLPanelGeometry(W, H, 0, 2, cfg.orientation, 0.004, 0.004, 12, closedEdges);
        expect(gClosedRatio.armW, `${cfg.orientation} closed sub-12px ratio floor=12`).toBe(12);
        expect(gClosedRatio.armH, `${cfg.orientation} closed sub-12px ratio armH floor=12`).toBe(12);
      }

      // 1e. Fractional ratios in (0, 1] continue to resolve as proportions of width / height (open AND closed!)
      for (const oe of [undefined, openAll]) {
        const gRatio = resolveLPanelGeometry(W, H, 0, 2, cfg.orientation, 0.25, 0.15, 12, oe);
        expect(gRatio.armW, `${cfg.orientation} ratio 0.25 -> 250px`).toBeCloseTo(250, 5);
        expect(gRatio.armH, `${cfg.orientation} ratio 0.15 -> 120px`).toBeCloseTo(120, 5);
      }
      // Sub-12px proportional ratio (0.006 * 1000 = 6px) resolves proportionally when open!
      const gSmallRatioOpen = resolveLPanelGeometry(W, H, 0, 2, cfg.orientation, 0.006, 0.005, 12, openAll);
      expect(gSmallRatioOpen.armW, `${cfg.orientation} open ratio 0.006 -> 6px`).toBeCloseTo(6, 5);
      expect(gSmallRatioOpen.armH, `${cfg.orientation} open ratio 0.005 -> 4px`).toBeCloseTo(4, 5);
    }
  });

  it('2. open-outer Region A l-panel sweep (256 -> 46 -> 32 -> 12 -> 8 -> 4 -> 2 -> 256): computeMinBarThickness invariant === collapsed topbar, 0 new PNG encodes, identical filterId, continuous clip-path & SDF, and exact WebGL2 uShapeParams0.x === armWidth', () => {
    const W = 1440;
    const H = 900;
    const ARM_H = 46;
    const INNER_R = 12;
    const openAll: SoftGlassOpenEdges = { top: true, right: true, bottom: true, left: true };
    const collapsedTopbarShape: SoftGlassShape = {
      kind: 'rect',
      openEdges: { top: true, right: true, left: true },
    };
    const expectedMinBar = computeMinBarThickness(W, ARM_H, collapsedTopbarShape);

    const makeRegionAShape = (armWidth: number): SoftGlassShape => ({
      kind: 'l-panel',
      orientation: 'top-left',
      armWidth,
      armHeight: ARM_H,
      innerCornerRadius: INNER_R,
      openEdges: openAll,
    });

    const sweep = [256, 46, 32, 12, 8, 4, 2] as const;

    // 2a. Analytical geometry invariants: computeMinBarThickness, evaluateShapeSdf, and buildShapeClipPathData
    for (const armW of sweep) {
      const shape = makeRegionAShape(armW);
      expect(
        computeMinBarThickness(W, H, shape),
        `armWidth=${armW}: computeMinBarThickness must stay invariant === collapsed topbar`
      ).toBe(expectedMinBar);

      // Analytical SDF zero-crossing at inner vertical wall x = armW (y = 500, far below fillet)
      const insideSdf = evaluateShapeSdf(armW * 0.5, 500, W, H, 0, 2, shape);
      const wallSdf = evaluateShapeSdf(armW, 500, W, H, 0, 2, shape);
      const outsideSdf = evaluateShapeSdf(armW + 4, 500, W, H, 0, 2, shape);
      expect(insideSdf.distance, `armW=${armW}: midpoint inside vertical arm has distance < 0`).toBeCloseTo(
        -armW * 0.5,
        2
      );
      expect(Math.abs(wallSdf.distance), `armW=${armW}: x=armW sits on inner wall boundary`).toBeLessThan(0.05);
      expect(wallSdf.nx, `armW=${armW}: outward normal points +X into notch`).toBeCloseTo(1, 2);
      expect(Math.abs(wallSdf.ny), `armW=${armW}: outward normal Y is 0 on vertical wall`).toBeLessThan(0.05);
      expect(
        outsideSdf.distance,
        `armW=${armW}: x=armW+4 lies in open notch (distance > 0, never trapped inside 12px wall)`
      ).toBeCloseTo(4, 2);

      // Direct clip-path string moves inner vertical wall bottom endpoint (x, H) to exact x === armW
      const directPath = buildShapeClipPathData(W, H, 0, 2, shape);
      const bottomWallVerts = parsePathVertices(directPath).filter(
        ([x, y]) => Math.abs(y - H) < 0.05 && x > 0.05
      );
      expect(bottomWallVerts.length, `armW=${armW}: has inner vertical wall bottom vertex`).toBeGreaterThanOrEqual(1);
      expect(bottomWallVerts[0][0], `armW=${armW}: buildShapeClipPathData inner wall X === armW`).toBeCloseTo(
        armW,
        2
      );
    }

    // 2b. Live SvgGlassFilterEngine + GlassPointLightEngine parametric sweep (down & back up)
    const regionAEl = document.createElement('div');
    regionAEl.id = 'apogee-region-a-glass';
    regionAEl.style.position = 'fixed';
    regionAEl.style.zIndex = '-1';
    mockRect(regionAEl, { top: 0, left: 0, width: W, height: H });
    document.body.appendChild(regionAEl);

    const engine = new SvgGlassFilterEngine(document, { pointLight: 'prism-sectoral' });
    try {
      const handle = engine.attachSurface(regionAEl, {
        shape: makeRegionAShape(256),
        params: { cornerRadius: 0 },
        skipFilterSdfClip: true,
        pointLightLayer: 'root-underlay',
        viewportCulling: false,
      });

      const initialDiag = handle.getDiagnostics();
      expect(initialDiag.parametricActive, 'Region A l-panel-open uses parametric filter').toBe(true);
      const initialFilterId = initialDiag.filterId;
      const initialFilterEl = document.getElementById(initialFilterId);
      expect(initialFilterEl).not.toBeNull();

      // Place cursor near left-inner wall so Region A receives WebGL2 sdLPanel draws across entire sweep
      engine.setPointLightCursor(30, 300, true, true);
      const encodesAfterMount = gfx!.getEncodeCount();

      const fullSweep = [256, 46, 32, 12, 8, 4, 2, 4, 8, 12, 32, 46, 256] as const;
      for (const armW of fullSweep) {
        gfx!.draws.length = 0;
        handle.updateGeometry({ shape: makeRegionAShape(armW) });
        raf!.flushAll(10, 16);

        // 0 new PNG encodes & identical <filter> ID + DOM element!
        expect(gfx!.getEncodeCount(), `armW=${armW}: 0 new PNG encodes during parametric sweep`).toBe(
          encodesAfterMount
        );
        const diag = handle.getDiagnostics();
        expect(diag.parametricActive, `armW=${armW}: remains parametricActive`).toBe(true);
        expect(diag.filterId, `armW=${armW}: preserves identical <filter> ID`).toBe(initialFilterId);
        expect(document.getElementById(initialFilterId), `armW=${armW}: same <filter> DOM node`).toBe(initialFilterEl);

        // CSS clip-path inner vertical wall moves continuously to armW (8px, 4px, 2px — never stuck at 12px!)
        const clipPath = regionAEl.style.clipPath;
        expect(clipPath, `armW=${armW}: CSS clip-path applied`).toMatch(/^path\(/);
        const bottomWallVerts = parsePathVertices(clipPath).filter(
          ([x, y]) => Math.abs(y - H) < 0.05 && x > 0.05
        );
        expect(bottomWallVerts.length, `armW=${armW}: CSS clip-path bottom inner wall vertex`).toBeGreaterThanOrEqual(1);
        expect(bottomWallVerts[0][0], `armW=${armW}: CSS clip-path inner wall X === ${armW}`).toBeCloseTo(armW, 2);

        // Force a fresh immediate cursor frame to capture exact WebGL2 sdLPanel uShapeParams0 binding
        gfx!.draws.length = 0;
        engine.setPointLightCursor(24, 300, true, true);
        const lPanelDraw = gfx!.draws.filter((d) => d.shapeKind === 2).at(-1);
        expect(lPanelDraw, `armW=${armW}: WebGL2 sdLPanel (uShapeKind=2) draw emitted`).toBeDefined();
        expect(lPanelDraw!.hasNaNUniform, `armW=${armW}: zero NaN uniforms`).toBe(false);
        expect(lPanelDraw!.shapeParams0[0], `armW=${armW}: uShapeParams0.x === ${armW}`).toBeCloseTo(armW, 3);
        expect(lPanelDraw!.shapeParams0[1], `armW=${armW}: uShapeParams0.y === ${ARM_H}`).toBeCloseTo(ARM_H, 3);
      }

      handle.dispose();
    } finally {
      engine.dispose();
      regionAEl.remove();
    }

    // 2c. Direct initial mount at sub-12px armWidth=2 sweeping UP to 256 and back to 2 (0 new PNG encodes, identical filterId)
    const upEl = document.createElement('div');
    upEl.style.position = 'fixed';
    mockRect(upEl, { top: 0, left: 0, width: W, height: H });
    document.body.appendChild(upEl);
    const upEngine = new SvgGlassFilterEngine(document, { pointLight: 'prism-sectoral' });
    try {
      const hUp = upEngine.attachSurface(upEl, {
        shape: makeRegionAShape(2),
        params: { cornerRadius: 0 },
        skipFilterSdfClip: true,
        pointLightLayer: 'root-underlay',
        viewportCulling: false,
      });
      const id0 = hUp.getDiagnostics().filterId;
      expect(hUp.getDiagnostics().parametricActive).toBe(true);
      upEngine.setPointLightCursor(20, 300, true, true);
      const encodes0 = gfx!.getEncodeCount();

      for (const armW of [2, 4, 8, 12, 32, 46, 256, 2] as const) {
        hUp.updateGeometry({ shape: makeRegionAShape(armW) });
        raf!.flushAll(10, 16);
        expect(gfx!.getEncodeCount(), `cold-start armW=${armW}: 0 new PNG encodes`).toBe(encodes0);
        expect(hUp.getDiagnostics().filterId, `cold-start armW=${armW}: identical filterId`).toBe(id0);
        const verts = parsePathVertices(upEl.style.clipPath).filter(([x, y]) => Math.abs(y - H) < 0.05 && x > 0.05);
        expect(verts[0][0], `cold-start armW=${armW}: clip-path inner wall X`).toBeCloseTo(armW, 2);

        gfx!.draws.length = 0;
        upEngine.setPointLightCursor(20, 300, true, true);
        const draw = gfx!.draws.filter((d) => d.shapeKind === 2).at(-1)!;
        expect(draw.shapeParams0[0], `cold-start armW=${armW}: uShapeParams0.x`).toBeCloseTo(armW, 3);
      }
      hUp.dispose();
    } finally {
      upEngine.dispose();
      upEl.remove();
    }

    // 2d. Analytical SDF sub-12px verification across ALL 4 orientations (armW=4, armH=46, openEdges=all)
    for (const orientation of ['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const) {
      const shape: SoftGlassShape = {
        kind: 'l-panel',
        orientation,
        armWidth: 4,
        armHeight: 46,
        innerCornerRadius: 12,
        openEdges: openAll,
      };
      const isRight = orientation.endsWith('right');
      const isBottom = orientation.startsWith('bottom');
      const testY = isBottom ? 300 : 500;
      const wallX = isRight ? W - 4 : 4;
      const insideX = isRight ? W - 2 : 2;
      const notchX = isRight ? W - 8 : 8; // would be falsely inside if clamped to 12px!

      expect(evaluateShapeSdf(insideX, testY, W, H, 0, 2, shape).distance, `${orientation} inside 4px arm`).toBeCloseTo(
        -2,
        2
      );
      expect(Math.abs(evaluateShapeSdf(wallX, testY, W, H, 0, 2, shape).distance), `${orientation} on 4px wall`).toBeLessThan(
        0.05
      );
      expect(
        evaluateShapeSdf(notchX, testY, W, H, 0, 2, shape).distance,
        `${orientation} 8px from outer edge is outside 4px arm (not stuck at 12px)`
      ).toBeCloseTo(4, 2);
    }
    expect(gfx!.getImageDataCalls).toBe(0);
  });
});

describe('Adversarial: Point Light Capture-Phase Pointer, Blur Non-Extinction & External Pointer Ownership', () => {
  let gfx: UnderlayGraphicsRecorder | null = null;
  let raf: ManualRafHarness | null = null;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    setViewportSize(1440, 900);
    raf = installSoftGlassManualRaf();
    gfx = installUnderlayGraphicsMock({ allowWebGL2: true });
  });

  afterEach(() => {
    while (getSharedSoftGlassRefCount(document) > 0) {
      releaseSharedSoftGlassEngine(document);
    }
    clearSoftGlassModuleCaches();
    gfx?.restore();
    gfx = null;
    raf?.restore();
    raf = null;
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  function trackDomListeners(targets: readonly EventTarget[]) {
    const active: Array<{
      target: EventTarget;
      type: string;
      listener: EventListenerOrEventListenerObject;
      capture: boolean;
    }> = [];
    const added: Array<{ target: EventTarget; type: string; capture: boolean }> = [];
    const spies: Array<ReturnType<typeof vi.spyOn>> = [];

    const toCapture = (opts?: boolean | AddEventListenerOptions | EventListenerOptions): boolean =>
      typeof opts === 'boolean' ? opts : Boolean(opts?.capture);

    for (const target of targets) {
      const origAdd = target.addEventListener.bind(target);
      const origRemove = target.removeEventListener.bind(target);
      spies.push(
        vi.spyOn(target, 'addEventListener').mockImplementation((type, listener, opts) => {
          const capture = toCapture(opts);
          added.push({ target, type, capture });
          if (listener) {
            active.push({ target, type, listener, capture });
          }
          return origAdd(type, listener, opts);
        })
      );
      spies.push(
        vi.spyOn(target, 'removeEventListener').mockImplementation((type, listener, opts) => {
          const capture = toCapture(opts);
          const idx = active.findIndex(
            (e) =>
              e.target === target &&
              e.type === type &&
              e.listener === listener &&
              e.capture === capture
          );
          if (idx >= 0) active.splice(idx, 1);
          return origRemove(type, listener, opts);
        })
      );
    }

    return {
      active,
      added,
      hasActive: (target: EventTarget, type: string, capture?: boolean) =>
        active.some(
          (e) =>
            e.target === target &&
            e.type === type &&
            (capture === undefined || e.capture === capture)
        ),
      restore() {
        for (const s of spies) s.mockRestore();
      },
    };
  }

  it('1. NEVER attaches a window/document blur listener and NEVER extinguishes point light on window.blur (both GlassPointLightEngine and SoftGlassEngine)', () => {
    const tracker = trackDomListeners([document, document.documentElement, window]);
    const elA = document.createElement('div');
    const elB = document.createElement('div');
    mockRect(elA, { top: 100, left: 100, width: 260, height: 120 });
    mockRect(elB, { top: 300, left: 100, width: 260, height: 120 });
    document.body.append(elA, elB);

    const directPl = new GlassPointLightEngine(document, 'prism-sectoral');
    const engine = createSoftGlassEngine(document, { pointLight: 'prism-sectoral' });
    try {
      directPl.syncSurface({
        element: elA,
        enabled: true,
        pointLightLayer: 'overlay',
        culledByViewport: false,
        localWidth: 260,
        localHeight: 120,
        quantizedWidth: 260,
        quantizedHeight: 120,
        cornerRadius: 16,
        squircleExponent: 2.0,
        bevelWidth: 24,
        shape: { kind: 'rect' },
      });
      const hB = engine.attachSurface(elB, {
        shape: { kind: 'rect' },
        viewportCulling: false,
        pointLightLayer: 'overlay',
      });

      // Zero 'blur' listeners registered anywhere
      expect(tracker.added.some((e) => e.type === 'blur')).toBe(false);

      // Drive both engines to settled envelope === 1
      directPl.setCursor(180, 160, true, false);
      engine.setPointLightCursor(180, 360, true, false);
      raf!.flushAll(60, 16);

      expect(directPl.getStats().envelope).toBeCloseTo(1, 3);
      expect(directPl.getStats().visibleLitSurfaces).toBe(1);
      expect(engine.getPointLightStats().envelope).toBeCloseTo(1, 3);
      expect(engine.getPointLightStats().visibleLitSurfaces).toBe(1);

      // Dispatch window.blur and advance 40 frames (640ms): point light MUST stay fully lit!
      window.dispatchEvent(new Event('blur'));
      raf!.flushAll(40, 16);

      expect(directPl.getStats().envelope, 'direct GlassPointLightEngine must not extinguish on blur').toBeCloseTo(1, 3);
      expect(directPl.getStats().visibleLitSurfaces).toBe(1);
      expect(engine.getPointLightStats().envelope, 'SoftGlassEngine must not extinguish on blur').toBeCloseTo(1, 3);
      expect(engine.getPointLightStats().visibleLitSurfaces).toBe(1);

      hB.dispose();
    } finally {
      directPl.dispose();
      engine.dispose();
      tracker.restore();
    }
  });

  it('2. registers standalone pointermove in capture phase so child stopPropagation/stopImmediatePropagation cannot drop point light updates', () => {
    const tracker = trackDomListeners([document, document.documentElement, window]);
    const surface = document.createElement('div');
    const blockingChild = document.createElement('button');
    blockingChild.addEventListener('pointermove', (ev) => {
      ev.stopPropagation();
      ev.stopImmediatePropagation();
    });
    surface.appendChild(blockingChild);
    mockRect(surface, { top: 80, left: 120, width: 320, height: 140 });
    document.body.appendChild(surface);

    const engine = createSoftGlassEngine(document, { pointLight: 'prism-sectoral' });
    try {
      const handle = engine.attachSurface(surface, {
        shape: { kind: 'rect' },
        viewportCulling: false,
        pointLightLayer: 'overlay',
      });

      const pmReg = tracker.added.find(
        (e) => e.target === document && e.type === 'pointermove'
      );
      expect(pmReg, 'standalone pointermove must bind to document').toBeDefined();
      expect(pmReg!.capture, 'standalone pointermove must use capture: true').toBe(true);

      blockingChild.dispatchEvent(
        new PointerEvent('pointermove', {
          clientX: 245,
          clientY: 135,
          bubbles: true,
          composed: true,
        })
      );
      raf!.flushAll(60, 16);

      const stats = engine.getPointLightStats();
      expect(stats.currentX).toBeCloseTo(245, 1);
      expect(stats.currentY).toBeCloseTo(135, 1);
      expect(stats.envelope).toBeCloseTo(1, 3);
      expect(stats.visibleLitSurfaces).toBe(1);

      handle.dispose();
    } finally {
      engine.dispose();
      tracker.restore();
    }
  });

  it('3. setExternalPointerControlled(true/false) cleanly toggles DOM pointer listeners while preserving scroll/transition/resize listeners and zero-residue dispose()', () => {
    const tracker = trackDomListeners([document, document.documentElement, window]);
    const el = document.createElement('div');
    mockRect(el, { top: 100, left: 100, width: 280, height: 140 });
    document.body.appendChild(el);

    // 3a. Pre-armed BEFORE surface attachment: pointer listeners never attach, geometry listeners DO attach
    const preArmed = createSoftGlassEngine(document, { pointLight: 'prism-sectoral' });
    try {
      expect(preArmed.isExternalPointerControlled()).toBe(false);
      preArmed.setExternalPointerControlled(true);
      preArmed.setExternalPointerControlled(true); // idempotent
      expect(preArmed.isExternalPointerControlled()).toBe(true);

      const hPre = preArmed.attachSurface(el, {
        shape: { kind: 'rect' },
        viewportCulling: false,
        pointLightLayer: 'overlay',
      });

      expect(tracker.hasActive(document, 'pointermove')).toBe(false);
      expect(tracker.hasActive(document.documentElement, 'pointerenter')).toBe(false);
      expect(tracker.hasActive(document.documentElement, 'pointerleave')).toBe(false);
      expect(tracker.hasActive(window, 'mouseout')).toBe(false);

      // Geometry/scroll/transition/resize listeners MUST still be attached
      expect(tracker.hasActive(document, 'scroll', true)).toBe(true);
      expect(tracker.hasActive(document, 'transitionrun', true)).toBe(true);
      expect(tracker.hasActive(document, 'transitionend', true)).toBe(true);
      expect(tracker.hasActive(document, 'animationstart', true)).toBe(true);
      expect(tracker.hasActive(window, 'resize')).toBe(true);

      hPre.dispose();
    } finally {
      preArmed.dispose();
    }
    expect(tracker.active, 'pre-armed engine dispose leaves zero listeners').toHaveLength(0);

    // 3b. Runtime toggle after mount: detaches pointer listeners, blocks DOM pointerleave/mouseout/move,
    //     keeps scroll/resize active, and re-attaches cleanly on setExternalPointerControlled(false)
    const engine = createSoftGlassEngine(document, { pointLight: 'prism-sectoral' });
    try {
      const handle = engine.attachSurface(el, {
        shape: { kind: 'rect' },
        viewportCulling: false,
        pointLightLayer: 'overlay',
      });

      expect(tracker.hasActive(document, 'pointermove', true)).toBe(true);
      expect(tracker.hasActive(document.documentElement, 'pointerenter')).toBe(true);
      expect(tracker.hasActive(document.documentElement, 'pointerleave')).toBe(true);
      expect(tracker.hasActive(window, 'mouseout')).toBe(true);

      // Switch to external pointer control
      engine.setExternalPointerControlled(true);
      expect(engine.isExternalPointerControlled()).toBe(true);
      expect(tracker.hasActive(document, 'pointermove')).toBe(false);
      expect(tracker.hasActive(document.documentElement, 'pointerenter')).toBe(false);
      expect(tracker.hasActive(document.documentElement, 'pointerleave')).toBe(false);
      expect(tracker.hasActive(window, 'mouseout')).toBe(false);
      expect(tracker.hasActive(document, 'scroll', true)).toBe(true);
      expect(tracker.hasActive(document, 'transitionrun', true)).toBe(true);
      expect(tracker.hasActive(window, 'resize')).toBe(true);

      // External cursor lights surface
      engine.setPointLightCursor(220, 160, true, false);
      raf!.flushAll(60, 16);
      expect(engine.getPointLightStats().envelope).toBeCloseTo(1, 3);
      expect(engine.getPointLightStats().currentX).toBeCloseTo(220, 1);

      // Spurious DOM pointermove, pointerleave, mouseout(null), and window.blur MUST be ignored
      document.dispatchEvent(new PointerEvent('pointermove', { clientX: 900, clientY: 800 }));
      document.documentElement.dispatchEvent(new PointerEvent('pointerleave'));
      window.dispatchEvent(new MouseEvent('mouseout', { relatedTarget: null }));
      window.dispatchEvent(new Event('blur'));
      raf!.flushAll(40, 16);

      expect(engine.getPointLightStats().currentX).toBeCloseTo(220, 1);
      expect(engine.getPointLightStats().currentY).toBeCloseTo(160, 1);
      expect(engine.getPointLightStats().envelope).toBeCloseTo(1, 3);

      // Scroll listener MUST still work while externalPointerControlled === true
      mockRect(el, { top: 200, left: 100, width: 280, height: 140 });
      gfx!.draws.length = 0;
      document.dispatchEvent(new Event('scroll'));
      raf!.flushAll(10, 16);
      const scrollDraw = gfx!.draws.at(-1);
      expect(scrollDraw, 'scroll must still re-render shifted surface under external control').toBeDefined();
      expect(scrollDraw!.quadRect[1]).toBeCloseTo(200, 1);

      // Release external pointer control -> internal DOM pointer listeners re-attach once (no duplicates)
      engine.setExternalPointerControlled(false);
      engine.setExternalPointerControlled(false); // idempotent
      expect(engine.isExternalPointerControlled()).toBe(false);
      const pmListeners = tracker.active.filter(
        (e) => e.target === document && e.type === 'pointermove'
      );
      expect(pmListeners).toHaveLength(1);
      expect(pmListeners[0].capture).toBe(true);

      // Re-attached DOM pointermove & pointerleave now function again
      document.dispatchEvent(new PointerEvent('pointermove', { clientX: 250, clientY: 250 }));
      raf!.flushAll(60, 16);
      expect(engine.getPointLightStats().currentX).toBeCloseTo(250, 1);

      document.documentElement.dispatchEvent(new PointerEvent('pointerleave'));
      raf!.flushAll(80, 16);
      expect(engine.getPointLightStats().envelope).toBe(0);

      handle.dispose();
    } finally {
      engine.dispose();
    }

    // Post-dispose toggle is a safe no-op and zero listeners remain
    expect(() => engine.setExternalPointerControlled(false)).not.toThrow();
    expect(() => engine.setExternalPointerControlled(true)).not.toThrow();
    expect(tracker.active, 'runtime-toggled engine dispose leaves zero listeners').toHaveLength(0);
    tracker.restore();
  });

  it('4. external setPointLightCursor(x, y, true, false) marks geometry & ancestors dirty so silently shifted surfaces stay aligned without DOM pointermove', () => {
    const scroller = document.createElement('div');
    scroller.style.overflow = 'hidden';
    mockRect(scroller, { top: 0, left: 0, width: 1440, height: 900 });

    const el = document.createElement('div');
    mockRect(el, { top: 100, left: 100, width: 260, height: 120 });
    scroller.appendChild(el);
    document.body.appendChild(scroller);

    const engine = createSoftGlassEngine(document, { pointLight: 'prism-sectoral' });
    try {
      engine.setExternalPointerControlled(true);
      const handle = engine.attachSurface(el, {
        shape: { kind: 'rect' },
        viewportCulling: false,
        pointLightLayer: 'overlay',
      });

      // Settle at initial position (100, 100) so rAF stops (0 FPS idle)
      engine.setPointLightCursor(180, 150, true, false);
      raf!.flushAll(80, 16);
      expect(engine.getPointLightStats().active).toBe(false);
      expect(engine.getPointLightStats().envelope).toBeCloseTo(1, 3);
      const draw1 = gfx!.draws.at(-1);
      expect(draw1).toBeDefined();
      expect(draw1!.quadRect).toEqual([100, 100, 260, 120]);

      // Silently shift the surface's screen rect (no scroll event, no pointermove, no notifyPositionChanged!)
      mockRect(el, { top: 360, left: 480, width: 260, height: 120 });
      gfx!.draws.length = 0;

      // Drive external cursor over the NEW rect location via non-immediate setPointLightCursor(..., true, false)
      engine.setPointLightCursor(560, 410, true, false);
      raf!.flushAll(80, 16);

      const draw2 = gfx!.draws.at(-1);
      expect(draw2, 'external cursor update must re-measure shifted geometry and draw').toBeDefined();
      expect(draw2!.hasNaNUniform).toBe(false);
      expect(draw2!.quadRect).toEqual([480, 360, 260, 120]);
      expect(engine.getPointLightStats().visibleLitSurfaces).toBe(1);

      // Non-finite external cursor inputs MUST be ignored without corrupting coordinates or uniforms
      engine.setPointLightCursor(Number.NaN, 410, true, false);
      engine.setPointLightCursor(560, Number.POSITIVE_INFINITY, true, false);
      raf!.flushAll(10, 16);
      expect(engine.getPointLightStats().currentX).toBeCloseTo(560, 1);
      expect(engine.getPointLightStats().currentY).toBeCloseTo(410, 1);
      expect(gfx!.draws.every((d) => !d.hasNaNUniform)).toBe(true);

      // External insideViewport=false cleanly fades to 0 FPS and clears overlay
      engine.setPointLightCursor(560, 410, false, false);
      raf!.flushAll(100, 16);
      expect(engine.getPointLightStats().envelope).toBe(0);
      expect(engine.getPointLightStats().active).toBe(false);

      handle.dispose();
    } finally {
      engine.dispose();
    }
  });
});

describe('Adversarial: Schema v4 Unified Color Themes SSOT (color-themes.ts)', () => {
  const STRICT_HEX6_RE = /^#[0-9a-fA-F]{6}$/;

  function parseHexRgb(hex: string): [number, number, number] {
    expect(hex).toMatch(STRICT_HEX6_RE);
    return [
      Number.parseInt(hex.slice(1, 3), 16),
      Number.parseInt(hex.slice(3, 5), 16),
      Number.parseInt(hex.slice(5, 7), 16),
    ];
  }

  function srgbChannelToLinear(v: number): number {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }

  function wcagContrastHex(hexA: string, hexB: string): number {
    const [r1, g1, b1] = parseHexRgb(hexA);
    const [r2, g2, b2] = parseHexRgb(hexB);
    const l1 =
      0.2126 * srgbChannelToLinear(r1) +
      0.7152 * srgbChannelToLinear(g1) +
      0.0722 * srgbChannelToLinear(b1);
    const l2 =
      0.2126 * srgbChannelToLinear(r2) +
      0.7152 * srgbChannelToLinear(g2) +
      0.0722 * srgbChannelToLinear(b2);
    const hi = Math.max(l1, l2);
    const lo = Math.min(l1, l2);
    return (hi + 0.05) / (lo + 0.05);
  }

  function rgbSaturation(hex: string): number {
    const [r, g, b] = parseHexRgb(hex).map((v) => v / 255);
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    return max === 0 ? 0 : (max - min) / max;
  }

  function makeV4Config(overrides?: {
    mode?: 'preset' | 'follow-background';
    preset?: ColorThemePreset;
    source?: WallpaperSource;
    masterIntensity?: number;
    pureWhiteLight?: boolean;
  }): ApogeeConfig {
    return {
      schemaVersion: 4,
      theme: {
        colorScheme: {
          mode: overrides?.mode ?? 'preset',
          preset: overrides?.preset ?? 'prism',
        },
        motion: 'precision',
        smoothCaret: true,
        streamingInkFade: true,
      },
      softGlass: {
        masterIntensity: overrides?.masterIntensity ?? 1.08,
        pureWhiteLight: overrides?.pureWhiteLight ?? false,
      },
      typography: {
        preferVfCjk: true,
        useLocalFonts: false,
        monoFamily: 'Maple Mono',
      },
      wallpaper: {
        source: overrides?.source ?? { kind: 'none' },
        opacity: 1,
        maxFps: 30,
        pauseOnBlur: true,
        pauseOnStreaming: true,
        auroraRipple: {
          frameRate: 'native',
          auroraIntensity: 1.0,
          dotWaveIntensity: 0.9,
          matrixOpacity: 0.38,
          motionSpeed: 1.0,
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
      },
      mascot: { enabled: false, variant: 'deepy', stackable: true, pauseOnStreaming: true },
      i18n: { enabled: false, locale: 'auto', localizeSwarm: true },
      telemetry: { enabled: true, showHomeDashboard: true, showQuotaBar: true },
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

  function makeSampleAdaptive(isMonochrome = false): AdaptivePalette {
    return {
      dark: {
        zoneA: '#101218',
        zoneB: '#181c26',
        elevated: '#222836',
        ink: '#eef2f7',
        inkMuted: '#9aa4b6',
        accent: '#6fa8ff',
        onAccent: '#090b10',
        accentSoft: 'rgba(111, 168, 255, 0.16)',
        hairline: 'rgba(255, 255, 255, 0.08)',
        hairlineStrong: 'rgba(255, 255, 255, 0.16)',
        gradientStart: '#6fa8ff',
        gradientEnd: '#a07cff',
        uiGradientStops: ['#ff7a90', '#ffc45d', '#6be088', '#3ddfd4', '#6fa8ff', '#cf7dff'],
      },
      light: {
        zoneA: '#f7f9fc',
        zoneB: '#ebeff6',
        elevated: '#ffffff',
        ink: '#141822',
        inkMuted: '#566072',
        accent: '#2350d8',
        onAccent: '#ffffff',
        accentSoft: 'rgba(35, 80, 216, 0.12)',
        hairline: 'rgba(15, 23, 42, 0.09)',
        hairlineStrong: 'rgba(15, 23, 42, 0.16)',
        gradientStart: '#2350d8',
        gradientEnd: '#6838d6',
        uiGradientStops: ['#b8334e', '#996400', '#187c42', '#007378', '#2350d8', '#7d2db8'],
      },
      lightStops: ['#ff7799', '#ffd166', '#80f58c', '#4eeae2', '#709eff', '#de7eff'],
      isMonochrome,
    };
  }

  it('validates all 6 built-in presets in dark and light modes for hex validity, 6-stop counts, WCAG AA (>= 4.5:1), prism full-spectrum flow, and deep immutability', () => {
    expect(COLOR_THEME_PRESET_ORDER).toEqual([
      'prism',
      'aurora',
      'cobalt',
      'nebula',
      'amber',
      'mono',
    ]);
    expect(Object.isFrozen(COLOR_THEME_PRESET_ORDER)).toBe(true);
    expect(Object.isFrozen(COLOR_THEME_PRESETS)).toBe(true);
    expect(Object.keys(COLOR_THEME_PRESETS).sort()).toEqual(
      [...COLOR_THEME_PRESET_ORDER].sort()
    );

    for (const id of COLOR_THEME_PRESET_ORDER) {
      const def = COLOR_THEME_PRESETS[id];
      expect(def.id).toBe(id);
      expect(Object.isFrozen(def)).toBe(true);

      for (const scheme of ['dark', 'light'] as const) {
        const tok = def[scheme];
        expect(Object.isFrozen(tok)).toBe(true);
        expect(Object.isFrozen(tok.uiGradientStops)).toBe(true);
        expect(Object.isFrozen(tok.lightStops)).toBe(true);
        expect(Object.isFrozen(tok.stage)).toBe(true);
        expect(Object.isFrozen(tok.stage.spectrumStops)).toBe(true);

        expect(tok.accent, `${id}.${scheme}.accent`).toMatch(STRICT_HEX6_RE);
        expect(tok.onAccent, `${id}.${scheme}.onAccent`).toMatch(STRICT_HEX6_RE);
        expect(tok.gradientStart, `${id}.${scheme}.gradientStart`).toMatch(STRICT_HEX6_RE);
        expect(tok.gradientEnd, `${id}.${scheme}.gradientEnd`).toMatch(STRICT_HEX6_RE);
        expect(tok.uiGradientStops, `${id}.${scheme}.uiGradientStops`).toHaveLength(6);
        expect(tok.lightStops, `${id}.${scheme}.lightStops`).toHaveLength(6);
        expect(tok.stage.spectrumStops, `${id}.${scheme}.stage.spectrumStops`).toHaveLength(6);

        for (const s of tok.uiGradientStops) expect(s).toMatch(STRICT_HEX6_RE);
        for (const s of tok.lightStops) expect(s).toMatch(STRICT_HEX6_RE);
        for (const s of tok.stage.spectrumStops) expect(s).toMatch(STRICT_HEX6_RE);

        expect(Number.isFinite(tok.stage.spectrumFlow)).toBe(true);
        expect(tok.stage.spectrumFlow).toBeGreaterThanOrEqual(0);
        expect(tok.stage.spectrumFlow).toBeLessThanOrEqual(1);

        // WCAG 2.1 AA contrast >= 4.5:1 between accent and onAccent (and ink vs zoneA/zoneB)
        const accentRatio = wcagContrastHex(tok.accent, tok.onAccent);
        expect(
          accentRatio,
          `${id}.${scheme} accent(${tok.accent}) vs onAccent(${tok.onAccent}) WCAG AA`
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          wcagContrastHex(tok.ink, tok.zoneA),
          `${id}.${scheme} ink vs zoneA WCAG AA`
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          wcagContrastHex(tok.ink, tok.zoneB),
          `${id}.${scheme} ink vs zoneB WCAG AA`
        ).toBeGreaterThanOrEqual(4.5);
      }
    }

    // Prism MUST have high full-spectrum spread (spectrumFlow >= 0.85) and 6 distinct chromatic stops
    for (const scheme of ['dark', 'light'] as const) {
      const prismStage = COLOR_THEME_PRESETS.prism[scheme].stage;
      expect(prismStage.spectrumFlow).toBeGreaterThanOrEqual(0.85);
      const uniqueStops = new Set(prismStage.spectrumStops.map((s) => s.toLowerCase()));
      expect(uniqueStops.size).toBe(6);
      for (const stop of prismStage.spectrumStops) {
        expect(rgbSaturation(stop), `prism.${scheme} stop ${stop} must be chromatic`).toBeGreaterThan(
          0.3
        );
      }
    }

    // Strict immutability under mutation attempts
    expect(() => {
      (COLOR_THEME_PRESETS.prism.dark.lightStops as unknown as string[])[0] = '#000000';
    }).toThrow();
  });

  it('guards isColorThemePreset against prototype/invalid keys and enforces stage helper invariants', () => {
    for (const valid of COLOR_THEME_PRESET_ORDER) {
      expect(isColorThemePreset(valid)).toBe(true);
    }
    for (const bad of [
      '',
      'Prism',
      'AURORA',
      'prism ',
      'zenith-dark',
      'follow-background',
      '__proto__',
      'toString',
      'constructor',
      'hasOwnProperty',
      null,
      undefined,
      0,
      {},
      [],
    ]) {
      expect(isColorThemePreset(bad), `reject ${String(bad)}`).toBe(false);
    }

    const inactiveCases: Array<WallpaperSource | null | undefined> = [
      null,
      undefined,
      { kind: 'none' },
    ];
    for (const src of inactiveCases) {
      expect(isStageActive(src)).toBe(false);
      expect(isMediaBackedStage(src)).toBe(false);
      expect(canFollowBackground(src)).toBe(false);
    }

    expect(isStageActive({ kind: 'aurora-ripple' })).toBe(true);
    expect(isMediaBackedStage({ kind: 'aurora-ripple' })).toBe(false);
    expect(canFollowBackground({ kind: 'aurora-ripple' })).toBe(false);

    const mediaSources: WallpaperSource[] = [
      { kind: 'static-image', path: 'C:/wall.png' },
      { kind: 'video-loop', path: 'C:/loop.mp4' },
      { kind: 'wallpaper-engine-baked', workshop_id: '100', baked_video_path: 'C:/b.mp4' },
      { kind: 'wallpaper-engine-live', workshop_id: '200', scene_title: 'Scene' },
    ];
    for (const src of mediaSources) {
      expect(isStageActive(src)).toBe(true);
      expect(isMediaBackedStage(src)).toBe(true);
      expect(canFollowBackground(src)).toBe(true);
    }
  });

  it('resolveColorTheme enforces circular-dependency immunity, awaiting fallback, active adaptive, and poisoned-input resilience', () => {
    const staleAdaptive = makeSampleAdaptive(false);
    const monoAdaptive = makeSampleAdaptive(true);

    // 1. Circular dependency immunity: follow-background on none / aurora-ripple forces preset EVEN with stale adaptive!
    for (const nonMedia of [{ kind: 'none' }, { kind: 'aurora-ripple' }] as const) {
      for (const scheme of ['dark', 'light'] as const) {
        for (const adaptive of [staleAdaptive, monoAdaptive, null]) {
          const cfg = makeV4Config({
            mode: 'follow-background',
            preset: 'amber',
            source: nonMedia,
          });
          const res = resolveColorTheme(cfg, scheme, adaptive);
          expect(res.source).toBe('preset');
          expect(res.awaitingAdaptive).toBe(false);
          expect(res.isMonochromeAdaptive).toBe(false);
          expect(res.preset).toBe('amber');
          expect(res.accent).toBe(COLOR_THEME_PRESETS.amber[scheme].accent);
          expect(res.uiGradientStops).toEqual(COLOR_THEME_PRESETS.amber[scheme].uiGradientStops);
          expect(res.lightStops).toEqual(COLOR_THEME_PRESETS.amber[scheme].lightStops);
        }
      }
    }

    // 2. Awaiting adaptive fallback across ALL 4 media-backed sources when adaptive === null
    const mediaSources: WallpaperSource[] = [
      { kind: 'static-image', path: 'C:/a.png' },
      { kind: 'video-loop', path: 'C:/b.mp4' },
      { kind: 'wallpaper-engine-baked', workshop_id: '1', baked_video_path: 'C:/c.mp4' },
      { kind: 'wallpaper-engine-live', workshop_id: '2', scene_title: 'Dusk' },
    ];
    for (const src of mediaSources) {
      const cfg = makeV4Config({ mode: 'follow-background', preset: 'nebula', source: src });
      const res = resolveColorTheme(cfg, 'light', null);
      expect(res.source).toBe('follow-background');
      expect(res.awaitingAdaptive).toBe(true);
      expect(res.isMonochromeAdaptive).toBe(false);
      expect(res.preset).toBe('nebula');
      expect(res.accent).toBe(COLOR_THEME_PRESETS.nebula.light.accent);
      expect(res.uiGradientStops).toEqual(COLOR_THEME_PRESETS.nebula.light.uiGradientStops);
      expect(res.lightStops).toEqual(COLOR_THEME_PRESETS.nebula.light.lightStops);
    }

    // 3. Active adaptive palette on media-backed stage (both chromatic & monochrome, dark & light)
    for (const isMono of [false, true]) {
      const pal = makeSampleAdaptive(isMono);
      for (const scheme of ['dark', 'light'] as const) {
        const cfg = makeV4Config({
          mode: 'follow-background',
          preset: 'cobalt',
          source: { kind: 'static-image', path: 'C:/bg.avif' },
        });
        const res = resolveColorTheme(cfg, scheme, pal);
        expect(res.source).toBe('follow-background');
        expect(res.awaitingAdaptive).toBe(false);
        expect(res.isMonochromeAdaptive).toBe(isMono);
        expect(res.accent).toBe(pal[scheme].accent);
        expect(res.onAccent).toBe(pal[scheme].onAccent);
        expect(res.uiGradientStops).toEqual(pal[scheme].uiGradientStops);
        expect(res.lightStops).toEqual(pal.lightStops);
      }
    }
  });

  it('resolveColorTheme and buildLinearGradientCss sanitize malformed and poisoned adaptive inputs without throwing or leaking invalid colors', () => {
    const staleAdaptive = makeSampleAdaptive(false);

    // 4. Malformed / poisoned inputs -> zero throws, valid 6-stop hex outputs
    const poisonedCfg = makeV4Config({
      mode: 'follow-background',
      preset: '__proto__' as unknown as ColorThemePreset,
      source: { kind: 'static-image', path: 'C:/bg.png' },
    });
    const poisonedAdaptive = {
      dark: {
        ...staleAdaptive.dark,
        accent: 'javascript:alert(1)',
        onAccent: 'not-a-color',
        gradientStart: 'url(http://evil)',
        gradientEnd: '',
        uiGradientStops: ['#ff0000', 'bad', 'rgb(0,0,0)'],
      },
      light: {
        ...staleAdaptive.light,
        uiGradientStops: [],
      },
      lightStops: ['#123456', '#zzzzzz', '', 'rgba(1,2,3,1)', '#112233', '#445566'],
      isMonochrome: false,
    } as unknown as AdaptivePalette;

    const resolvedPoison = resolveColorTheme(poisonedCfg, 'dark', poisonedAdaptive);
    expect(resolvedPoison.preset).toBe('prism');
    expect(resolvedPoison.uiGradientStops).toHaveLength(6);
    expect(resolvedPoison.lightStops).toHaveLength(6);
    for (const s of resolvedPoison.uiGradientStops) expect(s).toMatch(STRICT_HEX6_RE);
    for (const s of resolvedPoison.lightStops) expect(s).toMatch(STRICT_HEX6_RE);
    expect(resolvedPoison.accent).toMatch(STRICT_HEX6_RE);
    expect(resolvedPoison.onAccent).toMatch(STRICT_HEX6_RE);
    expect(resolvedPoison.gradientStart).toMatch(STRICT_HEX6_RE);
    expect(resolvedPoison.gradientEnd).toMatch(STRICT_HEX6_RE);
    expect(resolvedPoison.uiGradientStops).toEqual(COLOR_THEME_PRESETS.prism.dark.uiGradientStops);
    expect(resolvedPoison.lightStops).toEqual(COLOR_THEME_PRESETS.prism.dark.lightStops);

    // Wrong stop count (7 stops) also rejected cleanly
    const sevenStops = makeSampleAdaptive(false);
    sevenStops.lightStops.push('#ffffff');
    sevenStops.light.uiGradientStops.push('#000000');
    const resolved7 = resolveColorTheme(
      makeV4Config({
        mode: 'follow-background',
        preset: 'aurora',
        source: { kind: 'video-loop', path: 'C:/v.mp4' },
      }),
      'light',
      sevenStops
    );
    expect(resolved7.lightStops).toEqual(COLOR_THEME_PRESETS.aurora.light.lightStops);
    expect(resolved7.uiGradientStops).toEqual(COLOR_THEME_PRESETS.aurora.light.uiGradientStops);

    // buildLinearGradientCss handles normal & non-finite angles / empty stops safely
    expect(buildLinearGradientCss(['#112233', '#445566'])).toBe(
      'linear-gradient(90deg, #112233, #445566)'
    );
    expect(buildLinearGradientCss(['#112233', '#445566'], Number.NaN)).not.toContain('NaN');
    expect(buildLinearGradientCss([], Number.POSITIVE_INFINITY)).not.toContain('Infinity');
  });

  it('buildUnifiedPointLightPatch enforces pureWhiteLight solid mode, 6-stop sectoral angles, circular immunity, and masterIntensity clamping', () => {
    const adaptive = makeSampleAdaptive(false);

    // 1. pureWhiteLight === true ALWAYS returns solid soft white regardless of preset or adaptive palette
    for (const preset of COLOR_THEME_PRESET_ORDER) {
      const patch = buildUnifiedPointLightPatch(
        makeV4Config({
          mode: 'follow-background',
          preset,
          source: { kind: 'static-image', path: 'C:/a.png' },
          masterIntensity: 2.15,
          pureWhiteLight: true,
        }),
        'dark',
        adaptive
      );
      expect(patch.colorMode).toBe('solid');
      expect(patch.solidColor).toBe('#fffdf7');
      expect(patch.intensity).toBeCloseTo(2.15, 6);
    }

    // 2. masterIntensity clamping & non-finite fallback to 1.08
    const bounds: Array<[number, number]> = [
      [0, 0],
      [3, 3],
      [-5, 0],
      [99, 3],
      [Number.NaN, 1.08],
      [Number.POSITIVE_INFINITY, 1.08],
      [Number.NEGATIVE_INFINITY, 1.08],
    ];
    for (const [raw, expected] of bounds) {
      const pWhite = buildUnifiedPointLightPatch(
        makeV4Config({ masterIntensity: raw, pureWhiteLight: true }),
        'dark',
        null
      );
      expect(pWhite.intensity, `pureWhiteLight intensity(${raw})`).toBeCloseTo(expected, 6);
      const pSect = buildUnifiedPointLightPatch(
        makeV4Config({ masterIntensity: raw, pureWhiteLight: false }),
        'dark',
        null
      );
      expect(pSect.intensity, `sectoral intensity(${raw})`).toBeCloseTo(expected, 6);
    }

    // 3. pureWhiteLight === false returns sectoral with exact angles [0, 60, 120, 180, 240, 300]
    const activeAdaptivePatch = buildUnifiedPointLightPatch(
      makeV4Config({
        mode: 'follow-background',
        preset: 'cobalt',
        source: { kind: 'static-image', path: 'C:/bg.png' },
        masterIntensity: 1.6,
        pureWhiteLight: false,
      }),
      'dark',
      adaptive
    );
    expect(activeAdaptivePatch.colorMode).toBe('sectoral');
    expect(activeAdaptivePatch.sectorStops?.map((s) => s.angleDeg)).toEqual([
      0, 60, 120, 180, 240, 300,
    ]);
    expect(activeAdaptivePatch.sectorStops?.map((s) => s.color)).toEqual(adaptive.lightStops);

    // 4. Circular immunity reflected in point light patch: aurora-ripple ignores stale adaptive lightStops
    const immunePatch = buildUnifiedPointLightPatch(
      makeV4Config({
        mode: 'follow-background',
        preset: 'amber',
        source: { kind: 'aurora-ripple' },
        pureWhiteLight: false,
      }),
      'light',
      adaptive
    );
    expect(immunePatch.colorMode).toBe('sectoral');
    expect(immunePatch.sectorStops?.map((s) => s.angleDeg)).toEqual([0, 60, 120, 180, 240, 300]);
    expect(immunePatch.sectorStops?.map((s) => s.color)).toEqual(
      COLOR_THEME_PRESETS.amber.light.lightStops
    );
  });
});

// ============================================================================
// Adversarial Suites: Issue #5 (l-panel signed armWidthPx) &
//                     Issue #6 (Unified Shape-/Size-Invariant Local (dn, dt)
//                               3D Point-Light Collimation)
// ============================================================================

interface DetailedUniformDrawRecord {
  renderRole: number;
  shapeKind: number;
  collimation: number;
  lightInside: number;
  intensity: number;
  quadPad: number;
  quadRect: [number, number, number, number];
  shapeParams0: [number, number, number, number];
  shapeParams1: [number, number, number, number];
  shapeFlip: [number, number];
  openEdges: [number, number, number, number];
}

interface DetailedWebGL2Capture {
  draws: DetailedUniformDrawRecord[];
  vertexShaderSources: string[];
  fragmentShaderSources: string[];
  restore: () => void;
}

function installDetailedWebGL2Capture(): DetailedWebGL2Capture {
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  const draws: DetailedUniformDrawRecord[] = [];
  const vertexShaderSources: string[] = [];
  const fragmentShaderSources: string[] = [];

  HTMLCanvasElement.prototype.getContext = vi.fn(function (
    this: HTMLCanvasElement,
    type: string
  ) {
    if (type === '2d') {
      return {
        clearRect: vi.fn(),
        drawImage: vi.fn(),
        createImageData: (w: number, h: number) => ({
          width: w,
          height: h,
          data: new Uint8ClampedArray(Math.max(0, w) * Math.max(0, h) * 4),
        }),
        putImageData: vi.fn(),
      } as unknown as CanvasRenderingContext2D;
    }
    if (type !== 'webgl2') {
      return origGetContext?.call(this, type as never) ?? null;
    }

    let currentRenderRole = -1;
    let currentShapeKind = -1;
    let currentCollimation = Number.NaN;
    let currentLightInside = Number.NaN;
    let currentIntensity = Number.NaN;
    let currentQuadPad = Number.NaN;
    let currentQuadRect: [number, number, number, number] = [0, 0, 0, 0];
    let currentShapeParams0: [number, number, number, number] = [
      Number.NaN,
      Number.NaN,
      Number.NaN,
      Number.NaN,
    ];
    let currentShapeParams1: [number, number, number, number] = [
      Number.NaN,
      Number.NaN,
      Number.NaN,
      Number.NaN,
    ];
    let currentShapeFlip: [number, number] = [Number.NaN, Number.NaN];
    let currentOpenEdges: [number, number, number, number] = [0, 0, 0, 0];

    let nextUniformId = 1;
    const uniformNames = new Map<object, string>();
    const shaderTypes = new WeakMap<object, number>();

    const makeUniformLoc = (name: string) => {
      const tok = { id: nextUniformId++, name };
      uniformNames.set(tok, name);
      return tok as unknown as WebGLUniformLocation;
    };

    const gl = {
      VERTEX_SHADER: 0x8b31,
      FRAGMENT_SHADER: 0x8b30,
      COMPILE_STATUS: 0x8b81,
      LINK_STATUS: 0x8b82,
      ARRAY_BUFFER: 0x8892,
      STATIC_DRAW: 0x88e4,
      FLOAT: 0x1406,
      TEXTURE_2D: 0x0de1,
      TEXTURE_MIN_FILTER: 0x2801,
      TEXTURE_MAG_FILTER: 0x2800,
      TEXTURE_WRAP_S: 0x2802,
      TEXTURE_WRAP_T: 0x2803,
      LINEAR: 0x2601,
      REPEAT: 0x2901,
      CLAMP_TO_EDGE: 0x812f,
      UNPACK_ALIGNMENT: 0x0cf5,
      RGBA: 0x1908,
      UNSIGNED_BYTE: 0x1401,
      TEXTURE0: 0x84c0,
      TEXTURE1: 0x84c1,
      SCISSOR_TEST: 0x0c11,
      COLOR_BUFFER_BIT: 0x4000,
      BLEND: 0x0be2,
      ZERO: 0,
      ONE: 1,
      ONE_MINUS_SRC_ALPHA: 0x0303,
      TRIANGLES: 0x0004,
      createShader: vi.fn((shaderType: number) => {
        const s = { shaderType };
        shaderTypes.set(s, shaderType);
        return s as unknown as WebGLShader;
      }),
      shaderSource: vi.fn((shader: WebGLShader, source: string) => {
        const st = shaderTypes.get(shader as unknown as object);
        if (st === 0x8b31) {
          vertexShaderSources.push(source);
        } else if (st === 0x8b30) {
          fragmentShaderSources.push(source);
        }
      }),
      compileShader: vi.fn(),
      getShaderParameter: vi.fn(() => true),
      deleteShader: vi.fn(),
      createProgram: vi.fn(() => ({} as WebGLProgram)),
      attachShader: vi.fn(),
      linkProgram: vi.fn(),
      getProgramParameter: vi.fn(() => true),
      deleteProgram: vi.fn(),
      createVertexArray: vi.fn(() => ({} as WebGLVertexArrayObject)),
      bindVertexArray: vi.fn(),
      deleteVertexArray: vi.fn(),
      createBuffer: vi.fn(() => ({} as WebGLBuffer)),
      bindBuffer: vi.fn(),
      bufferData: vi.fn(),
      deleteBuffer: vi.fn(),
      getAttribLocation: vi.fn(() => 0),
      enableVertexAttribArray: vi.fn(),
      vertexAttribPointer: vi.fn(),
      createTexture: vi.fn(() => ({} as WebGLTexture)),
      bindTexture: vi.fn(),
      texParameteri: vi.fn(),
      texImage2D: vi.fn(),
      deleteTexture: vi.fn(),
      pixelStorei: vi.fn(),
      activeTexture: vi.fn(),
      getUniformLocation: vi.fn((_prog: WebGLProgram, name: string) => makeUniformLoc(name)),
      useProgram: vi.fn(),
      enable: vi.fn(),
      disable: vi.fn(),
      viewport: vi.fn(),
      scissor: vi.fn(),
      clearColor: vi.fn(),
      clear: vi.fn(),
      blendFunc: vi.fn(),
      uniform1i: vi.fn((loc: WebGLUniformLocation | null, val: number) => {
        const name = loc ? uniformNames.get(loc as unknown as object) : undefined;
        if (name === 'uShapeKind') currentShapeKind = val;
        if (name === 'uRenderRole') currentRenderRole = val;
      }),
      uniform1f: vi.fn((loc: WebGLUniformLocation | null, val: number) => {
        const name = loc ? uniformNames.get(loc as unknown as object) : undefined;
        if (name === 'uCollimation') currentCollimation = val;
        if (name === 'uLightInside') currentLightInside = val;
        if (name === 'uIntensity') currentIntensity = val;
        if (name === 'uQuadPad') currentQuadPad = val;
      }),
      uniform2f: vi.fn((loc: WebGLUniformLocation | null, x: number, y: number) => {
        const name = loc ? uniformNames.get(loc as unknown as object) : undefined;
        if (name === 'uShapeFlip') currentShapeFlip = [x, y];
      }),
      uniform4f: vi.fn(
        (loc: WebGLUniformLocation | null, x: number, y: number, z: number, w: number) => {
          const name = loc ? uniformNames.get(loc as unknown as object) : undefined;
          if (name === 'uQuadRect') currentQuadRect = [x, y, z, w];
          if (name === 'uShapeParams0') currentShapeParams0 = [x, y, z, w];
          if (name === 'uShapeParams1') currentShapeParams1 = [x, y, z, w];
          if (name === 'uOpenEdges') currentOpenEdges = [x, y, z, w];
        }
      ),
      uniform4fv: vi.fn(),
      uniform1fv: vi.fn(),
      drawArrays: vi.fn(() => {
        draws.push({
          renderRole: currentRenderRole,
          shapeKind: currentShapeKind,
          collimation: currentCollimation,
          lightInside: currentLightInside,
          intensity: currentIntensity,
          quadPad: currentQuadPad,
          quadRect: [...currentQuadRect],
          shapeParams0: [...currentShapeParams0],
          shapeParams1: [...currentShapeParams1],
          shapeFlip: [...currentShapeFlip],
          openEdges: [...currentOpenEdges],
        });
      }),
      getExtension: vi.fn(() => ({ loseContext: vi.fn() })),
    };

    return gl as unknown as WebGL2RenderingContext;
  }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

  return {
    draws,
    vertexShaderSources,
    fragmentShaderSources,
    restore: () => {
      HTMLCanvasElement.prototype.getContext = origGetContext;
    },
  };
}

function parseSvgPolygonPath(d: string): Array<[number, number]> {
  const tokens = d.trim().split(/\s+/);
  expect(tokens[0]).toBe('M');
  expect(tokens[tokens.length - 1]).toBe('Z');
  const pts: Array<[number, number]> = [];
  let i = 0;
  while (i < tokens.length) {
    const cmd = tokens[i];
    if (cmd === 'M' || cmd === 'L') {
      const x = Number(tokens[i + 1]);
      const y = Number(tokens[i + 2]);
      expect(Number.isFinite(x), `path x finite at token ${i}`).toBe(true);
      expect(Number.isFinite(y), `path y finite at token ${i}`).toBe(true);
      pts.push([x, y]);
      i += 3;
    } else if (cmd === 'Z') {
      i += 1;
    } else {
      throw new Error(`Unexpected SVG command in l-panel clip path: ${cmd}`);
    }
  }
  // Strip redundant closing vertex duplicating pts[0] before Z (valid in SVG paths)
  if (
    pts.length > 1 &&
    Math.hypot(pts[pts.length - 1][0] - pts[0][0], pts[pts.length - 1][1] - pts[0][1]) < 1e-6
  ) {
    pts.pop();
  }
  return pts;
}

function segmentsProperlyOrCollinearlyIntersect(
  a: [number, number],
  b: [number, number],
  c: [number, number],
  d: [number, number]
): boolean {
  const eps = 1e-6;
  const orient = (p: [number, number], q: [number, number], r: [number, number]): number =>
    (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const onSegment = (p: [number, number], q: [number, number], r: [number, number]): boolean =>
    q[0] >= Math.min(p[0], r[0]) - eps &&
    q[0] <= Math.max(p[0], r[0]) + eps &&
    q[1] >= Math.min(p[1], r[1]) - eps &&
    q[1] <= Math.max(p[1], r[1]) + eps;

  const o1 = orient(a, b, c);
  const o2 = orient(a, b, d);
  const o3 = orient(c, d, a);
  const o4 = orient(c, d, b);

  if (
    ((o1 > eps && o2 < -eps) || (o1 < -eps && o2 > eps)) &&
    ((o3 > eps && o4 < -eps) || (o3 < -eps && o4 > eps))
  ) {
    return true;
  }
  if (Math.abs(o1) <= eps && onSegment(a, c, b)) return true;
  if (Math.abs(o2) <= eps && onSegment(a, d, b)) return true;
  if (Math.abs(o3) <= eps && onSegment(c, a, d)) return true;
  if (Math.abs(o4) <= eps && onSegment(c, b, d)) return true;
  return false;
}

function assertSimplePolygon(pts: ReadonlyArray<[number, number]>, label: string): number {
  expect(pts.length, `${label}: >= 4 vertices`).toBeGreaterThanOrEqual(4);
  const n = pts.length;
  let signedArea2 = 0;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    signedArea2 += a[0] * b[1] - b[0] * a[1];
  }
  expect(Math.abs(signedArea2), `${label}: non-degenerate area`).toBeGreaterThan(1);

  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue; // closing vertex is adjacent to first edge
      const c = pts[j];
      const d = pts[(j + 1) % n];
      expect(
        segmentsProperlyOrCollinearlyIntersect(a, b, c, d),
        `${label}: non-adjacent edges (${i}->${(i + 1) % n}) and (${j}->${(j + 1) % n}) must not self-intersect`
      ).toBe(false);
    }
  }
  return signedArea2 * 0.5;
}

function pointInPolygon(x: number, y: number, pts: ReadonlyArray<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0];
    const yi = pts[i][1];
    const xj = pts[j][0];
    const yj = pts[j][1];
    const intersect =
      yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function polygonScanlineXIntervals(
  pts: ReadonlyArray<[number, number]>,
  y: number
): Array<[number, number]> {
  const xs: number[] = [];
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [x1, y1] = pts[j];
    const [x2, y2] = pts[i];
    if ((y1 <= y && y2 > y) || (y2 <= y && y1 > y)) {
      xs.push(x1 + ((y - y1) * (x2 - x1)) / (y2 - y1));
    }
  }
  xs.sort((a, b) => a - b);
  const intervals: Array<[number, number]> = [];
  for (let k = 0; k + 1 < xs.length; k += 2) {
    intervals.push([xs[k], xs[k + 1]]);
  }
  return intervals;
}

/**
 * Exact 1:1 analytical mirror of GLSL `evalLPanelSdf` from `FRAGMENT_SHADER_SRC`
 * for independent shader parity, finiteness, and continuity auditing.
 */
function evalGlslLPanelSdfMirror(
  px: number,
  py: number,
  sizeX: number,
  sizeY: number,
  uShapeParams0: readonly [number, number, number, number],
  uShapeParams1: readonly [number, number, number, number],
  uShapeFlip: readonly [number, number],
  uOpenEdges: readonly [number, number, number, number]
): { dist: number; nx: number; ny: number } {
  const clamp01 = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
  const safePow = (x: number, e: number) => (x <= 1e-7 ? 0.0 : Math.pow(x, e));

  const evalSquircle = (
    x: number,
    y: number,
    sx: number,
    sy: number,
    cornerSpan: number,
    nExp: number
  ): { dist: number; nx: number; ny: number } => {
    const hx = sx * 0.5;
    const hy = sy * 0.5;
    const dx = x - hx;
    const dy = y - hy;
    const ax = Math.abs(dx);
    const ay = Math.abs(dy);
    const signX = dx < 0 ? -1 : 1;
    const signY = dy < 0 ? -1 : 1;
    if (cornerSpan <= 0.25) {
      const ex = ax - hx;
      const ey = ay - hy;
      if (ex > 0 && ey > 0) {
        const len = Math.hypot(ex, ey);
        const inv = 1 / Math.max(1e-6, len);
        return { dist: len, nx: signX * ex * inv, ny: signY * ey * inv };
      }
      if (ex > ey) return { dist: ex, nx: signX, ny: 0 };
      return { dist: ey, nx: 0, ny: signY };
    }
    const bx = Math.max(0, hx - cornerSpan);
    const by = Math.max(0, hy - cornerSpan);
    const qx = ax - bx;
    const qy = ay - by;
    if (qx > 0 && qy > 0) {
      const n = clamp01(nExp, 2, 8);
      if (n <= 2.001) {
        const len = Math.hypot(qx, qy);
        const inv = len > 1e-6 ? 1 / len : 0;
        return { dist: len - cornerSpan, nx: signX * qx * inv, ny: signY * qy * inv };
      }
      const qMax = Math.max(qx, qy);
      if (qMax <= 1e-6) {
        return { dist: -cornerSpan, nx: signX * 0.70710678, ny: signY * 0.70710678 };
      }
      const sum = safePow(qx / qMax, n) + safePow(qy / qMax, n);
      const lp = qMax * Math.pow(Math.max(1e-12, sum), 1 / n);
      const gx = safePow(qx / lp, n - 1);
      const gy = safePow(qy / lp, n - 1);
      const gl = Math.hypot(gx, gy);
      const invG = gl > 1e-6 ? 1 / gl : 1;
      return { dist: (lp - cornerSpan) * invG, nx: signX * gx * invG, ny: signY * gy * invG };
    }
    if (qx > 0) return { dist: qx - cornerSpan, nx: signX, ny: 0 };
    if (qy > 0) return { dist: qy - cornerSpan, nx: 0, ny: signY };
    if (qx > qy) return { dist: qx - cornerSpan, nx: signX, ny: 0 };
    return { dist: qy - cornerSpan, nx: 0, ny: signY };
  };

  const evalOpenRect = (
    x: number,
    y: number,
    sx: number,
    sy: number,
    cornerSpan: number,
    nExp: number,
    oe: readonly [number, number, number, number]
  ): { dist: number; nx: number; ny: number } => {
    if (oe[0] + oe[1] + oe[2] + oe[3] < 0.5) {
      return evalSquircle(x, y, sx, sy, cornerSpan, nExp);
    }
    const OPEN_DIST = -1e6;
    const dLeft = oe[3] > 0.5 ? OPEN_DIST : -x;
    const dRight = oe[1] > 0.5 ? OPEN_DIST : x - sx;
    const dTop = oe[0] > 0.5 ? OPEN_DIST : -y;
    const dBottom = oe[2] > 0.5 ? OPEN_DIST : y - sy;
    const dx = dRight >= dLeft ? dRight : dLeft;
    const signX = dRight >= dLeft ? 1 : -1;
    const dy = dBottom >= dTop ? dBottom : dTop;
    const signY = dBottom >= dTop ? 1 : -1;
    let out = dx > dy ? { dist: dx, nx: signX, ny: 0 } : { dist: dy, nx: 0, ny: signY };
    if (cornerSpan <= 0.25) {
      if (dx > 0 && dy > 0) {
        const len = Math.hypot(dx, dy);
        const inv = 1 / Math.max(1e-6, len);
        out = { dist: len, nx: signX * dx * inv, ny: signY * dy * inv };
      }
    } else {
      const qx = dx + cornerSpan;
      const qy = dy + cornerSpan;
      if (qx > 0 && qy > 0) {
        const n = clamp01(nExp, 2, 8);
        if (n <= 2.001) {
          const len = Math.hypot(qx, qy);
          const inv = len > 1e-6 ? 1 / len : 0;
          out = { dist: len - cornerSpan, nx: signX * qx * inv, ny: signY * qy * inv };
        } else {
          const qMax = Math.max(qx, qy);
          if (qMax <= 1e-6) {
            out = { dist: -cornerSpan, nx: signX * 0.70710678, ny: signY * 0.70710678 };
          } else {
            const sum = safePow(qx / qMax, n) + safePow(qy / qMax, n);
            const lp = qMax * Math.pow(Math.max(1e-12, sum), 1 / n);
            const gx = safePow(qx / lp, n - 1);
            const gy = safePow(qy / lp, n - 1);
            const gl = Math.hypot(gx, gy);
            const invG = gl > 1e-6 ? 1 / gl : 1;
            out = { dist: (lp - cornerSpan) * invG, nx: signX * gx * invG, ny: signY * gy * invG };
          }
        }
      }
    }
    return out;
  };

  const blendInt = (
    a: { dist: number; nx: number; ny: number },
    b: { dist: number; nx: number; ny: number }
  ) => {
    const dist = Math.max(a.dist, b.dist);
    if (a.dist < -1 && b.dist < -1 && Math.abs(a.dist - b.dist) < 2.5) {
      const t = clamp01(0.5 + 0.5 * ((b.dist - a.dist) / 2.5), 0, 1);
      const sm = t * t * (3 - 2 * t);
      const mx = a.nx * (1 - sm) + b.nx * sm;
      const my = a.ny * (1 - sm) + b.ny * sm;
      const len = Math.hypot(mx, my);
      if (len > 1e-4) return { dist, nx: mx / len, ny: my / len };
    }
    return b.dist >= a.dist ? b : a;
  };

  const [armW, armH, notchH, rIn] = uShapeParams0;
  const armCornerSpan = uShapeParams1[0];
  const n = clamp01(uShapeParams1[2], 2, 8);
  const u = uShapeFlip[0] > 0.5 ? sizeX - px : px;
  const v = uShapeFlip[1] > 0.5 ? sizeY - py : py;
  const cu = armW + rIn;
  const cv = notchH - rIn;

  const evalFillet = () => {
    const du = Math.max(0, cu - u);
    const dv = Math.max(0, v - cv);
    if (n <= 2.001) {
      const len = Math.hypot(du, dv);
      if (len <= 1e-6) return { dist: rIn, nx: 0.70710678, ny: -0.70710678 };
      return { dist: rIn - len, nx: du / len, ny: -dv / len };
    }
    const dMax = Math.max(du, dv);
    if (dMax <= 1e-6) return { dist: rIn, nx: 0.70710678, ny: -0.70710678 };
    const sum = safePow(du / dMax, n) + safePow(dv / dMax, n);
    const lp = dMax * Math.pow(Math.max(1e-12, sum), 1 / n);
    const gx = safePow(du / lp, n - 1);
    const gy = -safePow(dv / lp, n - 1);
    const gl = Math.hypot(gx, gy);
    const invG = gl > 1e-6 ? 1 / gl : 1;
    return { dist: (rIn - lp) * invG, nx: gx * invG, ny: gy * invG };
  };

  const anyOpen = uOpenEdges[0] + uOpenEdges[1] + uOpenEdges[2] + uOpenEdges[3] > 0.5;
  const allOpen =
    uOpenEdges[0] > 0.5 && uOpenEdges[1] > 0.5 && uOpenEdges[2] > 0.5 && uOpenEdges[3] > 0.5;

  let canonical: { dist: number; nx: number; ny: number };
  if (anyOpen) {
    let dInner: { dist: number; nx: number; ny: number };
    if (rIn > 0.25 && u <= cu && v >= cv) {
      dInner = evalFillet();
    } else if (u > cu && v >= cv) {
      dInner = { dist: notchH - v, nx: 0, ny: -1 };
    } else if (u <= cu && v < cv) {
      dInner = { dist: u - armW, nx: 1, ny: 0 };
    } else {
      const duWall = u - armW;
      const dvWall = notchH - v;
      dInner =
        duWall <= dvWall ? { dist: duWall, nx: 1, ny: 0 } : { dist: dvWall, nx: 0, ny: -1 };
    }
    if (allOpen) {
      canonical = dInner;
    } else {
      const cOe: [number, number, number, number] = [
        uShapeFlip[1] > 0.5 ? uOpenEdges[2] : uOpenEdges[0],
        uShapeFlip[0] > 0.5 ? uOpenEdges[3] : uOpenEdges[1],
        uShapeFlip[1] > 0.5 ? uOpenEdges[0] : uOpenEdges[2],
        uShapeFlip[0] > 0.5 ? uOpenEdges[1] : uOpenEdges[3],
      ];
      const dOuter = evalOpenRect(u, v, sizeX, sizeY, armCornerSpan, n, cOe);
      canonical = blendInt(dOuter, dInner);
    }
  } else if (rIn > 0.25 && u <= cu && v >= cv) {
    const dOuterLB = evalSquircle(u, v + sizeY, sizeX * 2, sizeY * 2, armCornerSpan, n);
    canonical = blendInt(dOuterLB, evalFillet());
  } else {
    const dVert = evalSquircle(u, v, armW, sizeY, armCornerSpan, n);
    const dHoriz = evalSquircle(u, v - notchH, sizeX, armH, armCornerSpan, n);
    canonical = dVert.dist <= dHoriz.dist ? dVert : dHoriz;
  }

  return {
    dist: canonical.dist,
    nx: uShapeFlip[0] > 0.5 ? -canonical.nx : canonical.nx,
    ny: uShapeFlip[1] > 0.5 ? -canonical.ny : canonical.ny,
  };
}

interface UnifiedPointLightEvalResult {
  dn: number;
  dt: number;
  dist2D: number;
  ndotl: number;
  ndotlLocal: number;
  ndotlIn: number;
  effDnOut: number;
  effDnIn: number;
  rimFacingOut: number;
  rimFacingIn: number;
  rimInTerm: number;
  rimCrest: number;
  rimFacing: number;
  rimDist: number;
  rimOpp: number;
  rimDrive: number;
  rimPeak: number;
  orthBell: number;
  rimDim: number;
}

/**
 * Exact unified local (dn, dt) 3D-elevated collimation lighting model mirroring
 * `FRAGMENT_SHADER_SRC` (uRenderRole = 3 single-pass premultiplied hardware-additive).
 */
function evalUnifiedPointLightModel(
  toLightX: number,
  toLightY: number,
  nx: number,
  ny: number,
  uLightInside: number,
  config: SoftGlassPointLightConfig = DEFAULT_POINT_LIGHT_CONFIG,
  rimHairline = 1.0,
  cleanMask = 1.0,
  chamferSheen = 1.0
): UnifiedPointLightEvalResult {
  const clampVal = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
  const mix = (a: number, b: number, t: number) => a + (b - a) * t;
  const smoothstep = (e0: number, e1: number, x: number) => {
    const t = clampVal((x - e0) / (e1 - e0), 0, 1);
    return t * t * (3 - 2 * t);
  };

  const dist2D = Math.hypot(toLightX, toLightY);
  const dist3D = Math.sqrt(dist2D * dist2D + config.zHeight * config.zHeight);
  const rEff = Math.max(0, dist3D - config.zHeight * 0.55);

  const dn = toLightX * nx + toLightY * ny;
  const dt = Math.hypot(toLightX - dn * nx, toLightY - dn * ny);
  const colLever = config.collimation * config.zHeight * 0.85;
  const outRamp = dn > 0 ? dn / (dn + 8.0) : 0;
  const effDnOut = dn + colLever * outRamp;
  const effLenOut = Math.hypot(effDnOut, dt);
  const ndotl = effLenOut > 1e-4 ? effDnOut / effLenOut : 0;

  const ndotlLocal = dist2D > 1e-4 ? dn / dist2D : 0;
  const inDist = Math.max(0, -dn);
  const effDnIn =
    inDist + colLever * 0.48 * (inDist / (inDist + 8.0)) * Math.exp(-inDist / 38.0);
  const effLenIn = Math.hypot(effDnIn, dt);
  const ndotlIn = effLenIn > 1e-4 ? effDnIn / effLenIn : 0;

  const rClamp = clampVal(config.bevelRoughness, 0.04, 0.85);
  const wrap = mix(0.02, 0.30, rClamp);
  const wrapExp = mix(2.15, 1.05, rClamp);
  const rimFacingOut = Math.pow(clampVal((ndotl + wrap) / (1.0 + wrap), 0, 1), wrapExp);

  const rimFacingIn = Math.pow(clampVal((ndotlIn + wrap) / (1.0 + wrap), 0, 1), wrapExp);
  const rimInTerm = rimFacingIn * 0.52 * uLightInside;
  const sigN =
    dn < 0
      ? mix(8.0, Math.max(10.0, config.zHeight * 0.20), uLightInside)
      : Math.max(12.0, config.zHeight * 0.16);
  const sigT = Math.max(
    16.0,
    mix(
      config.zHeight * 0.22,
      config.zHeight * 0.55,
      clampVal(config.collimation / 0.8, 0, 1)
    )
  );
  const rn = dn / sigN;
  const rt = dt / sigT;
  const rimCrest = Math.exp(-0.5 * (rn * rn + rt * rt)) * mix(0.92, 0.52, uLightInside);
  const rimFacing = Math.max(Math.max(rimFacingOut, rimInTerm), rimCrest);

  const uRim = clampVal(1.0 - rEff / Math.max(1.0, config.radius * 1.28), 0, 1);
  const rimDist = Math.pow(uRim, 1.20);

  const rimOpp =
    Math.pow(Math.max(0, -ndotlLocal), 2.5) *
    0.025 *
    (1.0 - uLightInside) *
    clampVal(1.0 - dist2D / Math.max(1.0, config.radius * 1.45), 0, 1);

  const rimDrive =
    (rimFacing * rimDist * 0.56 * config.bevelSpecular +
      rimOpp * Math.min(1.0, config.bevelSpecular)) *
    config.intensity;

  const rimProfileIn =
    rimHairline +
    chamferSheen * cleanMask * 0.075 * clampVal(config.rimWidth / 2.2, 0.35, 1.35);
  const rimPeak = rimProfileIn * rimDrive * 0.88;

  const orthRatio = ndotl / 0.34;
  const orthBell =
    Math.exp(-0.5 * (orthRatio * orthRatio)) *
    (1.0 - clampVal(rimFacing * 2.2, 0, 1)) *
    (1.0 - smoothstep(0.0, 12.0, dn)) *
    (1.0 - uLightInside * 0.75);
  const uOrth = clampVal(1.0 - dist2D / Math.max(1.0, config.radius * 1.45), 0, 1);
  const rimDim =
    rimHairline *
    orthBell *
    Math.pow(uOrth, 0.85) *
    config.orthogonalDim *
    clampVal(config.intensity, 0, 1.4);

  return {
    dn,
    dt,
    dist2D,
    ndotl,
    ndotlLocal,
    ndotlIn,
    effDnOut,
    effDnIn,
    rimFacingOut,
    rimFacingIn,
    rimInTerm,
    rimCrest,
    rimFacing,
    rimDist,
    rimOpp,
    rimDrive,
    rimPeak,
    orthBell,
    rimDim,
  };
}

function computeSmoothstepLightInside(lightDist: number): number {
  const span = -18 - 8;
  const t = Math.max(0, Math.min(1, (lightDist - 8) / span));
  return t * t * (3 - 2 * t);
}

describe('Adversarial: Issue #5 — l-panel Signed armWidthPx Down to -innerRadius, Clip-Path Validity, Zero-PNG Parametric Sweep & GLSL Parity', () => {
  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    setViewportSize(1783, 1134);
  });

  afterEach(() => {
    while (getSharedSoftGlassRefCount(document) > 0) {
      releaseSharedSoftGlassEngine(document);
    }
    clearSoftGlassModuleCaches();
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('1. explicit armWidthPx bypasses (0, 1] fractional armWidth shorthand, preserves open-back negative values down to -innerRadius, clamps closed-back safely, and falls back on non-finite inputs', () => {
    const W = 1783;
    const H = 1134;
    const armH = 46;
    const innerR = 12;
    const allOpen: SoftGlassOpenEdges = { top: true, right: true, bottom: true, left: true };

    // 1a. Legacy fractional shorthand vs explicit armWidthPx bypass
    const legacyHalf = resolveLPanelGeometry(W, H, 0, 2.0, 'top-left', 0.5, armH, innerR, allOpen);
    const legacyOne = resolveLPanelGeometry(W, H, 0, 2.0, 'top-left', 1.0, armH, innerR, allOpen);
    expect(legacyHalf.armW).toBeCloseTo(891.5, 6);
    expect(legacyOne.armW).toBeCloseTo(W - 8, 6);

    for (const explicitPx of [0.01, 0.25, 0.5, 0.99, 1.0, 1.5]) {
      const g = resolveLPanelGeometry(
        W,
        H,
        0,
        2.0,
        'top-left',
        0.5, // fractional armWidth MUST be ignored when armWidthPx is finite
        armH,
        innerR,
        allOpen,
        explicitPx
      );
      expect(g.armW, `explicit armWidthPx=${explicitPx} must NOT scale by width`).toBeCloseTo(
        explicitPx,
        9
      );
    }

    // 1b. Open-back negative values preserved down to -innerFilletSpan and clamped below across all 4 orientations
    const orientations: Array<{
      orientation: SoftGlassLPanelOrientation;
      backOpen: SoftGlassOpenEdges;
      backClosed: SoftGlassOpenEdges;
    }> = [
      {
        orientation: 'top-left',
        backOpen: { left: true },
        backClosed: { top: true, right: true, bottom: true },
      },
      {
        orientation: 'bottom-left',
        backOpen: { left: true },
        backClosed: { top: true, right: true, bottom: true },
      },
      {
        orientation: 'top-right',
        backOpen: { right: true },
        backClosed: { top: true, left: true, bottom: true },
      },
      {
        orientation: 'bottom-right',
        backOpen: { right: true },
        backClosed: { top: true, left: true, bottom: true },
      },
    ];

    for (const { orientation, backOpen, backClosed } of orientations) {
      for (const nExp of [2.0, 2.4]) {
        // Preserved exact values down to -innerR (-12)
        for (const px of [24, 1.5, 1.0, 0.5, 0, -4, -12]) {
          const g = resolveLPanelGeometry(
            W,
            H,
            0,
            nExp,
            orientation,
            257,
            armH,
            innerR,
            backOpen,
            px
          );
          expect(g.armW, `${orientation} n=${nExp} open-back armWidthPx=${px}`).toBeCloseTo(px, 9);
        }

        // Clamped strictly to -innerFilletSpan when below -innerRadius
        for (const subFloor of [-50, -1000, -1e9]) {
          const g = resolveLPanelGeometry(
            W,
            H,
            0,
            nExp,
            orientation,
            257,
            armH,
            innerR,
            backOpen,
            subFloor
          );
          expect(g.armW, `${orientation} n=${nExp} clamp(${subFloor})`).toBeCloseTo(
            -g.innerFilletSpan,
            9
          );
          expect(g.armW + g.innerFilletSpan).toBeCloseTo(0, 9);
          if (nExp === 2.0) {
            expect(g.armW).toBeCloseTo(-12, 9);
          }
        }

        // Upper clamp stays finite at width - 8
        const overMax = resolveLPanelGeometry(
          W,
          H,
          0,
          nExp,
          orientation,
          257,
          armH,
          innerR,
          backOpen,
          5000
        );
        expect(overMax.armW).toBeCloseTo(W - 8, 9);

        // Closed back edge (undefined, {}, and opposite-only openEdges) NEVER goes negative
        for (const closedEdges of [undefined, {}, backClosed] as const) {
          for (const px of [-1000, -12, -1, 0, 0.5, 1, 5, 11.99]) {
            const gClosed = resolveLPanelGeometry(
              W,
              H,
              0,
              nExp,
              orientation,
              257,
              armH,
              innerR,
              closedEdges,
              px
            );
            expect(
              gClosed.armW,
              `${orientation} closed-back armWidthPx=${px} must clamp to >= 12`
            ).toBe(12);
          }
          // Above closed floor passes through directly
          const gAbove = resolveLPanelGeometry(
            W,
            H,
            0,
            nExp,
            orientation,
            257,
            armH,
            innerR,
            closedEdges,
            20
          );
          expect(gAbove.armW).toBe(20);
        }
      }
    }

    // Tiny width closed-back clamps safely to width * 0.25 (never negative)
    const tinyClosed = resolveLPanelGeometry(24, 200, 0, 2.0, 'top-left', 20, 40, 8, undefined, -10);
    expect(tinyClosed.armW).toBe(6);

    // 1c. Non-finite armWidthPx (NaN, Infinity, -Infinity) falls back safely to armWidth
    for (const badPx of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const gPix = resolveLPanelGeometry(
        W,
        H,
        0,
        2.4,
        'top-left',
        257,
        armH,
        innerR,
        allOpen,
        badPx
      );
      expect(Number.isFinite(gPix.armW)).toBe(true);
      expect(gPix.armW).toBe(257);

      const gFrac = resolveLPanelGeometry(
        W,
        H,
        0,
        2.4,
        'top-left',
        0.25,
        armH,
        innerR,
        allOpen,
        badPx
      );
      expect(gFrac.armW).toBeCloseTo(W * 0.25, 6);

      const badShape: SoftGlassShape = {
        kind: 'l-panel',
        orientation: 'top-left',
        armWidth: 257,
        armWidthPx: badPx,
        armHeight: armH,
        innerCornerRadius: innerR,
        openEdges: allOpen,
      };
      const sdf = evaluateShapeSdf(257, 500, W, H, 0, 2.4, badShape);
      expect(Number.isFinite(sdf.distance)).toBe(true);
      expect(Number.isFinite(sdf.nx)).toBe(true);
      expect(Number.isFinite(sdf.ny)).toBe(true);
      expect(sdf.distance).toBeCloseTo(0, 6);

      const key = serializeShapeKey(badShape);
      expect(key).not.toContain('NaN');
      expect(key).not.toContain('Infinity');
    }

    // 1d. computeMinBarThickness stays finite, non-negative (>= 1), and constant on Region A open-all-outer collapse
    const sweepArmPx = [257, 46, 24, 12, 2, 1, 0.5, 0, -4, -8, -12, -50, -1000];
    for (const px of sweepArmPx) {
      const regionAShape: SoftGlassShape = {
        kind: 'l-panel',
        orientation: 'top-left',
        armWidth: 257,
        armWidthPx: px,
        armHeight: armH,
        innerCornerRadius: innerR,
        openEdges: allOpen,
      };
      const minBarOpenAll = computeMinBarThickness(W, H, regionAShape);
      expect(Number.isFinite(minBarOpenAll)).toBe(true);
      expect(minBarOpenAll).toBe(armH * 2); // 92px constant -> zero bevel/lensing choke on collapse!

      const effBevel = computeEffectiveBevelWidth(W, H, 24, regionAShape);
      const effScale = computeMaxSafeRefractionScale(W, H, 185, 4.5, regionAShape);
      const effRimLens = computeEffectiveRimLensing(W, H, 125, 32, regionAShape);
      expect(effBevel).toBe(24);
      expect(effScale).toBeCloseTo(computeMaxSafeRefractionScale(W, H, 185, 4.5, { ...regionAShape, armWidthPx: 257 }), 6);
      expect(effRimLens.effectiveShift).toBeCloseTo(
        computeEffectiveRimLensing(W, H, 125, 32, { ...regionAShape, armWidthPx: 257 }).effectiveShift,
        6
      );

      // Single-side open back only (top CLOSED): still strictly finite and >= 1 even at -innerRadius
      const leftOnlyShape: SoftGlassShape = {
        kind: 'l-panel',
        orientation: 'top-left',
        armWidth: 257,
        armWidthPx: px,
        armHeight: armH,
        innerCornerRadius: innerR,
        openEdges: { left: true },
      };
      const minBarLeftOnly = computeMinBarThickness(W, H, leftOnlyShape);
      expect(Number.isFinite(minBarLeftOnly)).toBe(true);
      expect(minBarLeftOnly).toBeGreaterThanOrEqual(1);
      const expectedLeftOnly = Math.max(1, Math.min(Math.max(0, px) * 2, armH));
      expect(minBarLeftOnly).toBeCloseTo(expectedLeftOnly, 6);
    }
  });

  it('1b. clamped armWidthPx = -1000 collapses innerFilletSpan completely to 0 visible width even on narrow panels where width < notchH', () => {
    const allOpen: SoftGlassOpenEdges = { top: true, right: true, bottom: true, left: true };

    // Narrow panel with omitted/auto innerCornerRadius: negative armW MUST NOT inflate notchW > width
    // and expand innerFilletSpan past -minW, leaving permanent uncollapsible fillet residue on screen.
    const narrowAuto = resolveLPanelGeometry(
      60,
      400,
      62.1,
      2.0,
      'top-left',
      40,
      46,
      undefined,
      allOpen,
      -1000
    );
    expect(
      narrowAuto.armW + narrowAuto.innerFilletSpan,
      'clamped armWidthPx=-1000 on narrow auto-fillet l-panel must collapse fillet cleanly to 0 visible width'
    ).toBeCloseTo(0, 6);

    // Narrow panel where width < explicit innerCornerRadius: clamped armW MUST equal -innerFilletSpan
    const narrowExplicit = resolveLPanelGeometry(
      10,
      400,
      0,
      2.0,
      'top-left',
      8,
      46,
      12,
      allOpen,
      -1000
    );
    expect(
      narrowExplicit.armW + narrowExplicit.innerFilletSpan,
      'clamped armWidthPx=-1000 on narrow explicit-fillet l-panel must collapse fillet cleanly to 0 visible width'
    ).toBeCloseTo(0, 6);
  });

  it('2. buildShapeClipPathData produces valid, non-self-intersecting, consistent-winding SVG polygons across all 4 orientations at armWidthPx = [24, 1, 0, -6, -12] with exact visible fillet width max(0, armW + innerRadius)', () => {
    const W = 1783;
    const H = 1134;
    const armH = 46;
    const innerR = 12;
    const allOpen: SoftGlassOpenEdges = { top: true, right: true, bottom: true, left: true };
    const orientations: SoftGlassLPanelOrientation[] = [
      'top-left',
      'top-right',
      'bottom-left',
      'bottom-right',
    ];

    for (const nExp of [2.0, 2.4]) {
      const refGeom = resolveLPanelGeometry(W, H, 0, nExp, 'top-left', 257, armH, innerR, allOpen, 0);
      const rIn = refGeom.innerFilletSpan;
      const testWidths = nExp === 2.0 ? [24, 1, 0, -6, -12] : [24, 1, 0, -6, -12, -rIn];

      for (const orientation of orientations) {
        const flipX = orientation === 'top-right' || orientation === 'bottom-right';
        const flipY = orientation === 'top-left' || orientation === 'top-right';
        let expectedAreaSign = 0;

        for (const px of testWidths) {
          const shape: SoftGlassShape = {
            kind: 'l-panel',
            orientation,
            armWidth: 257,
            armWidthPx: px,
            armHeight: armH,
            innerCornerRadius: innerR,
            openEdges: allOpen,
          };
          const g = resolveLPanelGeometry(W, H, 0, nExp, orientation, 257, armH, innerR, allOpen, px);
          const d = buildShapeClipPathData(W, H, 0, nExp, shape, 32);
          const pts = parseSvgPolygonPath(d);
          const area = assertSimplePolygon(pts, `${orientation} n=${nExp} armWidthPx=${px}`);
          if (expectedAreaSign === 0) {
            expectedAreaSign = Math.sign(area);
          } else {
            expect(Math.sign(area), `${orientation} consistent winding at armWidthPx=${px}`).toBe(
              expectedAreaSign
            );
          }

          // Measure visible protrusion width into the notch inside viewport [0, W]:
          // Sample infinitesimally past the horizontal arm tangent (1e-4 px into the notch, because
          // circular/superellipse fillets have horizontal tangent dx/dy = inf at y = armH so even
          // 0.02px inward moves sqrt(2*r*0.02) ~= 0.7px along the arc!).
          const yJustIntoNotch = flipY ? armH + 1e-4 : H - armH - 1e-4;
          const intervals = polygonScanlineXIntervals(pts, yJustIntoNotch);
          let visibleFilletWidth = 0;
          for (const [x0, x1] of intervals) {
            const c0 = Math.max(0, x0);
            const c1 = Math.min(W, x1);
            if (c1 > c0) {
              visibleFilletWidth += c1 - c0;
            }
          }
          const expectedVisibleWidth = Math.max(0, g.armW + g.innerFilletSpan);
          expect(
            Math.abs(visibleFilletWidth - expectedVisibleWidth),
            `${orientation} n=${nExp} armWidthPx=${px} exact visible fillet width (got ${visibleFilletWidth}, expected ${expectedVisibleWidth})`
          ).toBeLessThan(0.05);

          // At full collapse (armW === -rIn), strictly ZERO visible polygon area exists in the notch inside [0, W]
          if (Math.abs(g.armW + g.innerFilletSpan) < 1e-6) {
            expect(visibleFilletWidth).toBe(0);
            for (const notchProbeY of flipY ? [armH + 0.5, armH + 6, 500] : [H - armH - 0.5, H - armH - 6, 500]) {
              for (const probeX of [0.5, 4, 12, 100, W - 0.5]) {
                expect(
                  pointInPolygon(probeX, notchProbeY, pts),
                  `${orientation} collapsed notch (${probeX}, ${notchProbeY}) must be outside clip`
                ).toBe(false);
              }
            }
            // Horizontal arm remains cleanly inside across [0, W]
            const horizMidY = flipY ? armH * 0.5 : H - armH * 0.5;
            for (const probeX of [1, 100, W * 0.5, W - 1]) {
              expect(pointInPolygon(probeX, horizMidY, pts)).toBe(true);
            }
          }

          // Point-in-polygon parity with evaluateShapeSdf on unambiguous interior/exterior points
          const probePoints: Array<[number, number]> = [
            [W * 0.5, flipY ? 20 : H - 20], // inside horizontal arm
            [W * 0.5, flipY ? 200 : H - 200], // deep inside notch
            [flipX ? W - 10 : 10, flipY ? 200 : H - 200], // near vertical arm / sidebar region
            [flipX ? W - 3 : 3, flipY ? armH + 3 : H - armH - 3], // near fillet region
          ];
          for (const [qx, qy] of probePoints) {
            const sdf = evaluateShapeSdf(qx, qy, W, H, 0, nExp, shape);
            if (Math.abs(sdf.distance) > 0.35) {
              expect(
                pointInPolygon(qx, qy, pts),
                `${orientation} n=${nExp} armWidthPx=${px} parity at (${qx},${qy}) dist=${sdf.distance.toFixed(2)}`
              ).toBe(sdf.distance < 0);
            }
          }
        }
      }
    }
  });

  it('3. SvgGlassFilterEngine sweeps open-edge top-left l-panel across [257..0..-12..257] in-place with identical filterId, 0 PNG re-encodes, and strictly finite non-negative in-bounds <feImage> rects', () => {
    const canvasRec = installCanvas2DRecorder('lpanel-neg-sweep');
    try {
      const W = 1783;
      const H = 1134;
      const armH = 46;
      const innerR = 12;
      const allOpen: SoftGlassOpenEdges = { top: true, right: true, bottom: true, left: true };

      const el = document.createElement('div');
      mockRect(el, { top: 0, left: 0, width: W, height: H });
      document.body.appendChild(el);

      const engine = createSoftGlassEngine(document, { preset: 'soft-glass-default' });
      try {
        const handle = engine.attachSurface(el, {
          preset: 'soft-glass-default',
          params: { cornerRadius: 0 },
          shape: {
            kind: 'l-panel',
            orientation: 'top-left',
            armWidth: 257,
            armWidthPx: 257,
            armHeight: armH,
            innerCornerRadius: innerR,
            openEdges: allOpen,
          },
          skipFilterSdfClip: true,
          viewportCulling: false,
          pointLight: false,
        });

        const initDiag = handle.getDiagnostics();
        expect(initDiag.parametricActive).toBe(true);
        const initialFilterId = initDiag.filterId;
        const initialFilterEl = document.getElementById(initialFilterId);
        expect(initialFilterEl).not.toBeNull();
        const initialEncodeCount = canvasRec.getEncodeCount();
        expect(initialEncodeCount).toBeGreaterThan(0);
        const initialCacheEntries = engine.getCacheStats().entries;

        const sweepSequence = [
          257, 46, 24, 12, 2, 1, 0.5, 0, -4, -8, -12, -12, -6, 0, 1, 24, 257,
        ];
        const collapsedZeroWidthCountByStep: number[] = [];

        for (let stepIdx = 0; stepIdx < sweepSequence.length; stepIdx++) {
          const awPx = sweepSequence[stepIdx];
          // Alternate keeping legacy armWidth constant (257) vs tracking max(0, awPx) to prove
          // explicit armWidthPx drives all parametric coordinates cleanly.
          const legacyArmW = stepIdx % 2 === 0 ? 257 : Math.max(0, awPx);
          handle.updateGeometry({
            width: W,
            height: H,
            shape: {
              kind: 'l-panel',
              orientation: 'top-left',
              armWidth: legacyArmW,
              armWidthPx: awPx,
              armHeight: armH,
              innerCornerRadius: innerR,
              openEdges: allOpen,
            },
          });

          const diag = handle.getDiagnostics();
          expect(diag.filterId, `step ${stepIdx} (armWidthPx=${awPx}) filterId`).toBe(
            initialFilterId
          );
          expect(document.getElementById(initialFilterId)).toBe(initialFilterEl);
          expect(diag.parametricActive).toBe(true);
          expect(
            canvasRec.getEncodeCount(),
            `step ${stepIdx} (armWidthPx=${awPx}) MUST perform 0 PNG re-encodes`
          ).toBe(initialEncodeCount);
          expect(engine.getCacheStats().entries).toBe(initialCacheEntries);
          expect(engine.getFilterPoolStats().uniqueFilters).toBe(1);

          // Validate filter bounds & every <feImage> attribute strictly
          const fMinX = Number(initialFilterEl!.getAttribute('x'));
          const fMinY = Number(initialFilterEl!.getAttribute('y'));
          const fW = Number(initialFilterEl!.getAttribute('width'));
          const fH = Number(initialFilterEl!.getAttribute('height'));
          const fMaxX = fMinX + fW;
          const fMaxY = fMinY + fH;
          expect(Number.isFinite(fMinX) && Number.isFinite(fMinY) && fW > W && fH > H).toBe(true);

          const feImages = Array.from(initialFilterEl!.querySelectorAll('feImage'));
          expect(feImages.length).toBeGreaterThan(0);

          let zeroWidthTileCount = 0;
          for (const img of feImages) {
            const rx = Number(img.getAttribute('x'));
            const ry = Number(img.getAttribute('y'));
            const rw = Number(img.getAttribute('width'));
            const rh = Number(img.getAttribute('height'));
            const res = img.getAttribute('result') ?? '';
            expect(
              Number.isFinite(rx) &&
                Number.isFinite(ry) &&
                Number.isFinite(rw) &&
                Number.isFinite(rh),
              `step ${stepIdx} armWidthPx=${awPx} feImage(${res}) attrs must be finite`
            ).toBe(true);
            expect(rw, `step ${stepIdx} armWidthPx=${awPx} feImage(${res}) width >= 0`).toBeGreaterThanOrEqual(0);
            expect(rh, `step ${stepIdx} armWidthPx=${awPx} feImage(${res}) height >= 0`).toBeGreaterThanOrEqual(0);
            expect(rx, `step ${stepIdx} armWidthPx=${awPx} feImage(${res}) x >= filterMinX`).toBeGreaterThanOrEqual(
              fMinX - 1e-2
            );
            expect(
              rx + rw,
              `step ${stepIdx} armWidthPx=${awPx} feImage(${res}) x+w <= filterMaxX`
            ).toBeLessThanOrEqual(fMaxX + 1e-2);
            expect(ry, `step ${stepIdx} armWidthPx=${awPx} feImage(${res}) y >= filterMinY`).toBeGreaterThanOrEqual(
              fMinY - 1e-2
            );
            expect(
              ry + rh,
              `step ${stepIdx} armWidthPx=${awPx} feImage(${res}) y+h <= filterMaxY`
            ).toBeLessThanOrEqual(fMaxY + 1e-2);
            if (rw === 0) {
              zeroWidthTileCount += 1;
            }
          }
          collapsedZeroWidthCountByStep.push(zeroWidthTileCount);

          // Validate every <feOffset>, <feComposite>, <feGaussianBlur> for zero NaN / negative dims
          for (const prim of Array.from(
            initialFilterEl!.querySelectorAll('feOffset, feComposite, feGaussianBlur, feMerge')
          )) {
            for (const attr of ['x', 'y', 'width', 'height', 'dx', 'dy', 'stdDeviation']) {
              const raw = prim.getAttribute(attr);
              if (raw === null) continue;
              const num = Number(raw);
              expect(
                Number.isFinite(num),
                `step ${stepIdx} ${prim.tagName}[${attr}=${raw}] must be finite`
              ).toBe(true);
              if (attr === 'width' || attr === 'height') {
                expect(num).toBeGreaterThanOrEqual(0);
              }
            }
          }
        }

        // At armWidthPx = -12 (off-screen vertical wall), vertical-arm-only mask tiles collapse to width === 0,
        // and when swept back up to 257, all tiles cleanly restore to width > 0!
        const idxAtNeg12 = sweepSequence.indexOf(-12);
        expect(collapsedZeroWidthCountByStep[idxAtNeg12]).toBeGreaterThan(0);
        expect(collapsedZeroWidthCountByStep[sweepSequence.length - 1]).toBe(0);
        expect(canvasRec.getImageDataCalls()).toBe(0);

        handle.dispose();
      } finally {
        engine.dispose();
      }

      // Also verify getPointLightNormalBuffer LRU keys distinguish armWidthPx when armWidth is constant
      const bufPos = getPointLightNormalBuffer({
        width: 400,
        height: 240,
        cornerRadius: 0,
        squircleExponent: 2.0,
        bevelWidth: 24,
        shape: {
          kind: 'l-panel',
          orientation: 'top-left',
          armWidth: 120,
          armWidthPx: 120,
          armHeight: 46,
          innerCornerRadius: 12,
          openEdges: allOpen,
        },
      });
      const bufNeg = getPointLightNormalBuffer({
        width: 400,
        height: 240,
        cornerRadius: 0,
        squircleExponent: 2.0,
        bevelWidth: 24,
        shape: {
          kind: 'l-panel',
          orientation: 'top-left',
          armWidth: 120,
          armWidthPx: -6,
          armHeight: 46,
          innerCornerRadius: 12,
          openEdges: allOpen,
        },
      });
      expect(bufPos).not.toBe(bufNeg);
      // Sample (x=60, y=160) -> inside vertical arm for armWidthPx=120, strictly outside (alpha=0) for armWidthPx=-6
      const pxIdx = (160 * bufPos.width + 60) * 4;
      expect(bufPos.data[pxIdx + 3]).toBeGreaterThan(200);
      expect(bufNeg.data[pxIdx + 3]).toBe(0);
    } finally {
      canvasRec.restore();
    }
  });

  it('4. GlassPointLightEngine binds exact signed armWidthPx to uShapeParams0.x when back edge is open, clamps safely when closed, and GLSL/TS evalLPanelSdf stays finite, continuous, and bit-parity across armW = 24 -> 0 -> -12', () => {
    const W = 1783;
    const H = 1134;
    const armH = 46;
    const innerR = 12;
    const allOpen: SoftGlassOpenEdges = { top: true, right: true, bottom: true, left: true };

    const capture = installDetailedWebGL2Capture();
    try {
      for (const layer of ['root-underlay', 'local-underlay'] as const) {
        const host = document.createElement('div');
        mockRect(host, { top: 0, left: 0, width: W, height: H });
        const plate = document.createElement('div');
        plate.setAttribute('data-apogee-glass-plate', '1');
        mockRect(plate, { top: 0, left: 0, width: W, height: H });
        host.appendChild(plate);
        document.body.appendChild(host);

        const pl = new GlassPointLightEngine(document, { config: 'prism-sectoral' });
        try {
          // 4a. Open 'left' on top-left -> exact signed armWidthPx bound into uShapeParams0.x
          for (const awPx of [257, 24, 1.5, 1.0, 0.5, 0, -6, -12]) {
            capture.draws.length = 0;
            pl.syncSurface({
              element: plate,
              enabled: true,
              pointLightLayer: layer,
              culledByViewport: false,
              localWidth: W,
              localHeight: H,
              quantizedWidth: W,
              quantizedHeight: H,
              cornerRadius: 0,
              squircleExponent: 2.0,
              bevelWidth: 24,
              shape: {
                kind: 'l-panel',
                orientation: 'top-left',
                armWidth: 257,
                armWidthPx: awPx,
                armHeight: armH,
                innerCornerRadius: innerR,
                openEdges: allOpen,
              },
            });
            pl.setCursor(100, 30, true, true);
            const draw = capture.draws.at(-1);
            expect(draw, `${layer} armWidthPx=${awPx} must draw`).toBeDefined();
            expect(draw!.shapeKind).toBe(2);
            expect(draw!.shapeParams0[0], `${layer} uShapeParams0.x`).toBeCloseTo(awPx, 6);
            expect(draw!.shapeParams0[3], `${layer} uShapeParams0.w (rIn)`).toBeCloseTo(innerR, 6);
            expect(draw!.shapeFlip).toEqual([0, 1]);
          }

          // Sub-floor clamping at -50 -> exact -innerR (-12 at n=2.0)
          capture.draws.length = 0;
          pl.syncSurface({
            element: plate,
            enabled: true,
            pointLightLayer: layer,
            culledByViewport: false,
            localWidth: W,
            localHeight: H,
            quantizedWidth: W,
            quantizedHeight: H,
            cornerRadius: 0,
            squircleExponent: 2.0,
            bevelWidth: 24,
            shape: {
              kind: 'l-panel',
              orientation: 'top-left',
              armWidth: 257,
              armWidthPx: -50,
              armHeight: armH,
              innerCornerRadius: innerR,
              openEdges: allOpen,
            },
          });
          // Cursor in Region B (10, 200) -> strictly outside when collapsed (uLightInside === 0)
          pl.setCursor(10, 200, true, true);
          const collapsedDraw = capture.draws.at(-1)!;
          expect(collapsedDraw.shapeParams0[0]).toBeCloseTo(-12, 6);
          expect(collapsedDraw.lightInside).toBe(0);

          // Cursor inside topbar (500, 20) -> strictly inside (uLightInside === 1)
          capture.draws.length = 0;
          pl.setCursor(500, 20, true, true);
          expect(capture.draws.at(-1)!.lightInside).toBe(1);

          // Open 'right' on top-right -> exact signed armWidthPx with flipX=1, flipY=1
          capture.draws.length = 0;
          pl.syncSurface({
            element: plate,
            enabled: true,
            pointLightLayer: layer,
            culledByViewport: false,
            localWidth: W,
            localHeight: H,
            quantizedWidth: W,
            quantizedHeight: H,
            cornerRadius: 0,
            squircleExponent: 2.0,
            bevelWidth: 24,
            shape: {
              kind: 'l-panel',
              orientation: 'top-right',
              armWidth: 257,
              armWidthPx: -6,
              armHeight: armH,
              innerCornerRadius: innerR,
              openEdges: { right: true },
            },
          });
          pl.setCursor(W - 40, 30, true, true);
          const trDraw = capture.draws.at(-1)!;
          expect(trDraw.shapeParams0[0]).toBeCloseTo(-6, 6);
          expect(trDraw.shapeFlip).toEqual([1, 1]);

          // 4b. Closed 'left' -> negative / sub-floor armWidthPx clamps safely to 12 (NEVER negative!)
          for (const closedEdges of [undefined, { top: true, right: true, bottom: true }] as const) {
            for (const badSigned of [-12, 0, 0.5]) {
              capture.draws.length = 0;
              pl.syncSurface({
                element: plate,
                enabled: true,
                pointLightLayer: layer,
                culledByViewport: false,
                localWidth: W,
                localHeight: H,
                quantizedWidth: W,
                quantizedHeight: H,
                cornerRadius: 0,
                squircleExponent: 2.0,
                bevelWidth: 24,
                shape: {
                  kind: 'l-panel',
                  orientation: 'top-left',
                  armWidth: 257,
                  armWidthPx: badSigned,
                  armHeight: armH,
                  innerCornerRadius: innerR,
                  openEdges: closedEdges,
                },
              });
              pl.setCursor(100, 30, true, true);
              const closedDraw = capture.draws.at(-1)!;
              expect(closedDraw.shapeParams0[0]).toBe(12);
            }
          }
        } finally {
          pl.dispose();
        }
        host.remove();
      }
    } finally {
      capture.restore();
    }

    // 4c. GLSL vs TS evalLPanelSdf bit-parity, finiteness, and Lipschitz continuity across armW = 24 -> 0 -> -12
    for (const nExp of [2.0, 2.4]) {
      const samplePoints: Array<[number, number]> = [
        [0, 0],
        [0, 46],
        [0, 58],
        [0, 200],
        [6, 46],
        [6, 52],
        [12, 46],
        [12, 58],
        [24, 46],
        [24, 58],
        [24, 200],
        [36, 46],
        [36, 58],
        [100, 20],
        [100, 46],
        [100, 200],
      ];

      let prevDists: number[] | null = null;
      for (let aw = 24; aw >= -12; aw -= 0.5) {
        const shape: SoftGlassShape = {
          kind: 'l-panel',
          orientation: 'top-left',
          armWidth: 257,
          armWidthPx: aw,
          armHeight: armH,
          innerCornerRadius: innerR,
          openEdges: allOpen,
        };
        const g = resolveLPanelGeometry(W, H, 0, nExp, 'top-left', 257, armH, innerR, allOpen, aw);
        const curDists: number[] = [];

        // Include exact fillet center singularity (u = cu, v = cv) -> (x = aw + rIn, y = armH + rIn)
        const pointsWithCenter: Array<[number, number]> = [
          ...samplePoints,
          [g.armW + g.innerFilletSpan, armH + g.innerFilletSpan],
        ];

        for (let pi = 0; pi < pointsWithCenter.length; pi++) {
          const [sx, sy] = pointsWithCenter[pi];
          const tsRes = evaluateShapeSdf(sx, sy, W, H, 0, nExp, shape);
          const glslRes = evalGlslLPanelSdfMirror(
            sx,
            sy,
            W,
            H,
            [g.armW, g.armH, g.notchH, g.innerFilletSpan],
            [g.armCornerSpan, 0, nExp, 24],
            [g.flipX ? 1 : 0, g.flipY ? 1 : 0],
            [1, 1, 1, 1]
          );

          expect(Number.isFinite(tsRes.distance), `TS dist finite at aw=${aw} (${sx},${sy})`).toBe(true);
          expect(Number.isFinite(tsRes.nx) && Number.isFinite(tsRes.ny)).toBe(true);
          expect(Number.isFinite(glslRes.dist), `GLSL dist finite at aw=${aw} (${sx},${sy})`).toBe(true);
          expect(Number.isFinite(glslRes.nx) && Number.isFinite(glslRes.ny)).toBe(true);

          expect(Math.hypot(tsRes.nx, tsRes.ny)).toBeCloseTo(1, 5);
          expect(Math.hypot(glslRes.nx, glslRes.ny)).toBeCloseTo(1, 5);
          expect(glslRes.dist).toBeCloseTo(tsRes.distance, 5);
          expect(glslRes.nx).toBeCloseTo(tsRes.nx, 5);
          expect(glslRes.ny).toBeCloseTo(tsRes.ny, 5);

          if (pi < samplePoints.length) {
            curDists.push(glslRes.dist);
            if (prevDists !== null) {
              // Exact 1-Lipschitz evolution for n=2.0 Euclidean SDF (<= 0.5px per 0.5px step);
              // smooth bounded evolution for n=2.4 first-order gradient-normalized superellipse SDF
              const maxStepDelta = nExp <= 2.001 ? 0.5 + 1e-4 : 0.55;
              expect(
                Math.abs(glslRes.dist - prevDists[pi]),
                `continuity jump at aw=${aw} (${sx},${sy})`
              ).toBeLessThanOrEqual(maxStepDelta);
            }
          }
        }
        prevDists = curDists;
      }

      // At full collapse (armW = -innerFilletSpan), every visible point with x > 0, y <= armH + rIn
      // equals an exact horizontal open-edge topbar rect (dist = y - armH, Nout = (0, 1))
      const gFull = resolveLPanelGeometry(W, H, 0, nExp, 'top-left', 257, armH, innerR, allOpen, -100);
      const collapsedShape: SoftGlassShape = {
        kind: 'l-panel',
        orientation: 'top-left',
        armWidth: 257,
        armWidthPx: -gFull.innerFilletSpan,
        armHeight: armH,
        innerCornerRadius: innerR,
        openEdges: allOpen,
      };
      for (const sx of [0.5, 4, 12, 257, 900, 1782]) {
        for (const sy of [1, 23, 45.15, 46, 50, 56]) {
          const sdf = evaluateShapeSdf(sx, sy, W, H, 0, nExp, collapsedShape);
          expect(sdf.distance).toBeCloseTo(sy - armH, 6);
          expect(sdf.nx).toBeCloseTo(0, 6);
          expect(sdf.ny).toBeCloseTo(1, 6);
        }
      }
    }
  });
});

describe('Adversarial: Issue #6 — Unified Shape- & Size-Invariant Local (dn, dt) 3D Point-Light Collimation, Zero Back-Edge Bleed & Cut-Locus Continuity', () => {
  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    setViewportSize(1783, 1134);
  });

  afterEach(() => {
    while (getSharedSoftGlassRefCount(document) > 0) {
      releaseSharedSoftGlassEngine(document);
    }
    clearSoftGlassModuleCaches();
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('1. preserves exact locked SOFT_GLASS_BASE_OPTICS (37 params) and DEFAULT_POINT_LIGHT_CONFIG canonical values', () => {
    expect(Object.keys(SOFT_GLASS_BASE_OPTICS)).toHaveLength(37);
    expect(SOFT_GLASS_BASE_OPTICS).toEqual({
      blurRadius: 15.0,
      ambientScatterMix: 0.8,
      ambientScatterRadius: 140,
      linearLight: false,
      saturation: 1.44,
      brightness: 1.05,
      contrast: 1.0,
      frostLift: 0.102,
      frostGamma: 2.0,
      tintColor: '#ffffff',
      tintOpacity: 0,
      bloomStrength: 0.1,
      bloomThreshold: 0.56,
      bloomRadius: 0,
      rimWidth: 2.02,
      rimInnerHaloWidth: 3.0,
      rimSampleBlur: 6.5,
      rimInwardShift: 125,
      rimLensingBlur: 32,
      rimLensingMix: 0.74,
      rimAmbientMix: 0.16,
      rimBrightness: 1.3,
      rimLift: 0.05,
      rimSaturation: 1.36,
      rimIntensity: 0.96,
      rimDirectionalAngle: 145,
      rimDirectionalBias: 1,
      rimSpecularBoost: 0.34,
      refractionStrength: 185,
      bevelWidth: 24,
      chromaticDispersion: 4.5,
      blueNoiseStrength: 0.008,
      outerShadowOpacity: 0,
      webgpuBlurPasses: 4,
      webgpuBlurOffset: 1.65,
      webgpuVibrancy: 1.35,
      webgpuBloomStrength: 0.32,
    });
    expect(DEFAULT_POINT_LIGHT_CONFIG).toEqual({
      enabled: true,
      zHeight: 96,
      radius: 460,
      intensity: 1.08,
      bevelSpecular: 1.25,
      bevelRoughness: 0.22,
      frostedScatter: 0.56,
      rimWidth: 2.1,
      collimation: 0.8,
      orthogonalDim: 0.12,
      volumetricDodge: 0.8,
      colorMode: 'sectoral',
      solidColor: '#fffdf7',
      sectorStops: [
        { angleDeg: 0, color: '#ff6b8b' },
        { angleDeg: 60, color: '#ffca64' },
        { angleDeg: 120, color: '#88f27a' },
        { angleDeg: 180, color: '#4de8e0' },
        { angleDeg: 240, color: '#6e9bff' },
        { angleDeg: 300, color: '#d97bff' },
      ],
      sectorRotationDeg: 0,
      damping: 18,
    });
    expect(DEFAULT_POINT_LIGHT_CONFIG).toEqual(POINT_LIGHT_PRESETS['prism-sectoral']);
  });

  it('2. binds uCollimation === config.collimation (never 0) identically for l-panel, hollow-rect, open-edge rect, and closed rect in BOTH root-underlay and local-underlay passes', () => {
    const capture = installDetailedWebGL2Capture();
    try {
      const shapeCases: Array<{
        name: string;
        expectedKind: number;
        width: number;
        height: number;
        cornerRadius: number;
        shape: SoftGlassShape;
      }> = [
        {
          name: 'l-panel',
          expectedKind: 2,
          width: 1783,
          height: 1134,
          cornerRadius: 0,
          shape: {
            kind: 'l-panel',
            orientation: 'top-left',
            armWidth: 257,
            armHeight: 46,
            innerCornerRadius: 12,
            openEdges: { top: true, right: true, bottom: true, left: true },
          },
        },
        {
          name: 'hollow-rect',
          expectedKind: 1,
          width: 420,
          height: 300,
          cornerRadius: 20,
          shape: {
            kind: 'hollow-rect',
            inset: 32,
            innerCornerRadius: 12,
          },
        },
        {
          name: 'open-edge-rect',
          expectedKind: 3,
          width: 1783,
          height: 46,
          cornerRadius: 0,
          shape: {
            kind: 'rect',
            openEdges: { top: true, right: true, left: true },
          },
        },
        {
          name: 'closed-rect',
          expectedKind: 3,
          width: 909,
          height: 80,
          cornerRadius: 20,
          shape: { kind: 'rect' },
        },
      ];

      for (const layer of ['root-underlay', 'local-underlay'] as const) {
        const pl = new GlassPointLightEngine(document, { config: 'prism-sectoral' });
        const hosts: HTMLElement[] = [];
        try {
          for (const sc of shapeCases) {
            const host = document.createElement('div');
            mockRect(host, { top: 0, left: 0, width: sc.width, height: sc.height });
            const plate = document.createElement('div');
            plate.setAttribute('data-apogee-glass-plate', '1');
            mockRect(plate, { top: 0, left: 0, width: sc.width, height: sc.height });
            host.appendChild(plate);
            document.body.appendChild(host);
            hosts.push(host);

            pl.syncSurface({
              element: plate,
              enabled: true,
              pointLightLayer: layer,
              culledByViewport: false,
              localWidth: sc.width,
              localHeight: sc.height,
              quantizedWidth: sc.width,
              quantizedHeight: sc.height,
              cornerRadius: sc.cornerRadius,
              squircleExponent: 3.2,
              bevelWidth: 24,
              shape: sc.shape,
            });
          }

          // Pass 1: default collimation === 0.8 across all 4 shapes
          capture.draws.length = 0;
          pl.setCursor(120, 40, true, true);
          const role3Draws = capture.draws.filter((d) => d.renderRole === 3);
          expect(role3Draws.length, `${layer}: all 4 shapes rendered in uRenderRole=3`).toBe(4);
          for (const d of role3Draws) {
            expect(d.collimation, `${layer} shapeKind=${d.shapeKind} default uCollimation`).toBeCloseTo(
              DEFAULT_POINT_LIGHT_CONFIG.collimation,
              6
            );
            expect(d.collimation).not.toBe(0);
          }
          expect(role3Draws.some((d) => d.shapeKind === 2)).toBe(true);
          expect(role3Draws.some((d) => d.shapeKind === 1)).toBe(true);
          expect(
            role3Draws.some((d) => d.shapeKind === 3 && d.openEdges[0] === 1)
          ).toBe(true);
          expect(
            role3Draws.some(
              (d) =>
                d.shapeKind === 3 &&
                d.openEdges[0] === 0 &&
                d.openEdges[1] === 0 &&
                d.openEdges[2] === 0 &&
                d.openEdges[3] === 0
            )
          ).toBe(true);

          // Pass 2: patched collimation === 1.35 propagates identically to all 4 shapes
          capture.draws.length = 0;
          pl.updateConfig({ collimation: 1.35 });
          const updateDraws = capture.draws.filter((d) => d.renderRole === 3);
          expect(updateDraws.length).toBe(4);
          for (const d of updateDraws) {
            expect(d.collimation, `${layer} shapeKind=${d.shapeKind} updateConfig uCollimation`).toBeCloseTo(
              1.35,
              6
            );
          }

          capture.draws.length = 0;
          pl.setCursor(125, 42, true, true);
          const patchedDraws = capture.draws.filter((d) => d.renderRole === 3);
          expect(patchedDraws.length).toBe(4);
          for (const d of patchedDraws) {
            expect(d.collimation, `${layer} shapeKind=${d.shapeKind} patched uCollimation`).toBeCloseTo(
              1.35,
              6
            );
          }
        } finally {
          pl.dispose();
          for (const h of hosts) h.remove();
        }
      }
    } finally {
      capture.restore();
    }
  });

  it('3. enforces FRAGMENT_SHADER_SRC structural & numerical safety invariants (zero medial-axis center terms, zero pow(negative, 2.0) GLSL/HLSL NaN hazards, exact unified (dn, dt) equations)', () => {
    const capture = installDetailedWebGL2Capture();
    const host = document.createElement('div');
    mockRect(host, { top: 0, left: 0, width: 400, height: 200 });
    const plate = document.createElement('div');
    plate.setAttribute('data-apogee-glass-plate', '1');
    mockRect(plate, { top: 0, left: 0, width: 400, height: 200 });
    host.appendChild(plate);
    document.body.appendChild(host);

    const pl = new GlassPointLightEngine(document, { config: 'prism-sectoral' });
    try {
      pl.syncSurface({
        element: plate,
        enabled: true,
        pointLightLayer: 'local-underlay',
        culledByViewport: false,
        localWidth: 400,
        localHeight: 200,
        quantizedWidth: 400,
        quantizedHeight: 200,
        cornerRadius: 20,
        squircleExponent: 3.2,
        bevelWidth: 24,
        shape: { kind: 'rect' },
      });
      pl.setCursor(200, 100, true, true);

      expect(capture.fragmentShaderSources.length).toBeGreaterThanOrEqual(1);
      const fragSrc = capture.fragmentShaderSources[0];

      // 3a. ZERO cardCenter / localCenter / cToLight medial-axis terms anywhere in shader
      expect(fragSrc).not.toMatch(/\b(cardCenter|localCenter|cToLight)\b/i);

      // 3b. ZERO pow(negative, 2.0) GLSL ES 3.00 / D3D11 HLSL NaN hazards:
      //     collimation crest & orthBell MUST use explicit squares (rn * rn, rt * rt, orthRatio * orthRatio)
      expect(fragSrc).toContain('rn * rn + rt * rt');
      expect(fragSrc).toContain('orthRatio * orthRatio');
      expect(fragSrc).not.toMatch(/\bpow\s*\(\s*(rn|rt|orthRatio|dn|ndotl|ndotlLocal)\b/);

      // Audit EVERY `pow(` call in the entire fragment shader (excluding safePow helper itself):
      // verify every first argument is provably non-negative (never a raw signed expression).
      const withoutSafePowDef = fragSrc.replace(
        /float\s+safePow\s*\([^)]*\)\s*\{[^}]*\}/,
        ''
      );
      const powCallRe = /\bpow\s*\(/g;
      let m: RegExpExecArray | null;
      const powArgs: string[] = [];
      while ((m = powCallRe.exec(withoutSafePowDef)) !== null) {
        let idx = m.index + m[0].length;
        let depth = 1;
        let arg1 = '';
        while (idx < withoutSafePowDef.length && depth > 0) {
          const ch = withoutSafePowDef[idx];
          if (ch === '(') depth += 1;
          else if (ch === ')') depth -= 1;
          else if (ch === ',' && depth === 1) break;
          if (depth >= 1) arg1 += ch;
          idx += 1;
        }
        powArgs.push(arg1.trim());
      }
      expect(powArgs.length).toBeGreaterThanOrEqual(6);
      const nonNegGuaranteed = (expr: string): boolean =>
        expr.startsWith('clamp(') ||
        expr.startsWith('max(0.0,') ||
        expr.startsWith('max(1e-12,') ||
        expr === 'uInt' ||
        expr === 'uRim' ||
        expr === 'uOrth' ||
        expr === 'sinElev';
      for (const arg1 of powArgs) {
        expect(
          nonNegGuaranteed(arg1),
          `pow(${arg1}, ...) in FRAGMENT_SHADER_SRC must have a provably non-negative base`
        ).toBe(true);
      }

      // 3c. Verify canonical unified local (dn, dt) collimation & orthBell equations exist in shader
      expect(fragSrc).toContain('float dn = dot(toLight2D, Nout);');
      expect(fragSrc).toContain('float dt = length(toLight2D - dn * Nout);');
      expect(fragSrc).toContain('float colLever = uCollimation * uLightZ * 0.85;');
      expect(fragSrc).toContain('float outRamp = dn > 0.0 ? (dn / (dn + 8.0)) : 0.0;');
      expect(fragSrc).toContain('float effDnOut = dn + colLever * outRamp;');
      expect(fragSrc).toContain(
        'float effDnIn = inDist + colLever * 0.48 * (inDist / (inDist + 8.0)) * exp(-inDist / 38.0);'
      );
      expect(fragSrc).toContain('(1.0 - smoothstep(0.0, 12.0, dn))');
      expect(fragSrc).toContain('(1.0 - uLightInside * 0.75)');
    } finally {
      pl.dispose();
      host.remove();
      capture.restore();
    }
  });

  it('4. achieves exact <= 1e-6 shape- & size-invariant optical symmetry (rimFacing, rimPeak, rimDim, half-max spread) across all 9 Apogee surfaces and zero Composer 80px -> 280px resize jump', () => {
    interface SurfaceOpticalFixture {
      name: string;
      width: number;
      height: number;
      cornerRadius: number;
      squircleExponent: number;
      shape: SoftGlassShape;
      /** Boundary point on a straight edge of this surface */
      edgeX: number;
      edgeY: number;
      /** Expected unit outward normal */
      expectedNx: number;
      expectedNy: number;
      /** Unit tangent along the edge */
      tanX: number;
      tanY: number;
    }

    const regionAShape: SoftGlassShape = {
      kind: 'l-panel',
      orientation: 'top-left',
      armWidth: 257,
      armHeight: 46,
      innerCornerRadius: 12,
      openEdges: { top: true, right: true, bottom: true, left: true },
    };

    const fixtures: SurfaceOpticalFixture[] = [
      {
        name: 'Left Sidebar (l-panel 257x1134)',
        width: 1783,
        height: 1134,
        cornerRadius: 0,
        squircleExponent: 2.4,
        shape: regionAShape,
        edgeX: 257,
        edgeY: 500,
        expectedNx: 1,
        expectedNy: 0,
        tanX: 0,
        tanY: 1,
      },
      {
        name: 'Titlebar (l-panel bottom edge)',
        width: 1783,
        height: 1134,
        cornerRadius: 0,
        squircleExponent: 2.4,
        shape: regionAShape,
        edgeX: 900,
        edgeY: 46,
        expectedNx: 0,
        expectedNy: 1,
        tanX: 1,
        tanY: 0,
      },
      {
        name: 'Collapsed open-edge Topbar (1783x46)',
        width: 1783,
        height: 46,
        cornerRadius: 0,
        squircleExponent: 2.4,
        shape: { kind: 'rect', openEdges: { top: true, right: true, left: true } },
        edgeX: 900,
        edgeY: 46,
        expectedNx: 0,
        expectedNy: 1,
        tanX: 1,
        tanY: 0,
      },
      {
        name: 'Pill (220x32)',
        width: 220,
        height: 32,
        cornerRadius: 16,
        squircleExponent: 3.0,
        shape: { kind: 'rect' },
        edgeX: 110,
        edgeY: 0,
        expectedNx: 0,
        expectedNy: -1,
        tanX: 1,
        tanY: 0,
      },
      {
        name: '1-line Bubble (725x40)',
        width: 725,
        height: 40,
        cornerRadius: 18,
        squircleExponent: 3.4,
        shape: { kind: 'rect' },
        edgeX: 362.5,
        edgeY: 0,
        expectedNx: 0,
        expectedNy: -1,
        tanX: 1,
        tanY: 0,
      },
      {
        name: '1-line Composer top (909x80)',
        width: 909,
        height: 80,
        cornerRadius: 20,
        squircleExponent: 3.2,
        shape: { kind: 'rect' },
        edgeX: 454.5,
        edgeY: 0,
        expectedNx: 0,
        expectedNy: -1,
        tanX: 1,
        tanY: 0,
      },
      {
        name: '1-line Composer right vertical (909x80)',
        width: 909,
        height: 80,
        cornerRadius: 20,
        squircleExponent: 3.2,
        shape: { kind: 'rect' },
        edgeX: 909,
        edgeY: 40,
        expectedNx: 1,
        expectedNy: 0,
        tanX: 0,
        tanY: 1,
      },
      {
        name: '6-line Composer top (909x280)',
        width: 909,
        height: 280,
        cornerRadius: 20,
        squircleExponent: 3.2,
        shape: { kind: 'rect' },
        edgeX: 454.5,
        edgeY: 0,
        expectedNx: 0,
        expectedNy: -1,
        tanX: 1,
        tanY: 0,
      },
      {
        name: '6-line Composer right vertical (909x280)',
        width: 909,
        height: 280,
        cornerRadius: 20,
        squircleExponent: 3.2,
        shape: { kind: 'rect' },
        edgeX: 909,
        edgeY: 140,
        expectedNx: 1,
        expectedNy: 0,
        tanX: 0,
        tanY: 1,
      },
      {
        name: 'Console (376x1056)',
        width: 376,
        height: 1056,
        cornerRadius: 20,
        squircleExponent: 3.2,
        shape: { kind: 'rect' },
        edgeX: 0,
        edgeY: 528,
        expectedNx: -1,
        expectedNy: 0,
        tanX: 0,
        tanY: 1,
      },
      {
        name: 'Overview (420x700)',
        width: 420,
        height: 700,
        cornerRadius: 20,
        squircleExponent: 3.2,
        shape: { kind: 'rect' },
        edgeX: 0,
        edgeY: 350,
        expectedNx: -1,
        expectedNy: 0,
        tanX: 0,
        tanY: 1,
      },
    ];

    const peakD = 0.85;
    const dxGap = 8;
    const dySamples = [0, 15, 30, 50, 80, 110, 150, 200];

    const evalFixtureAt = (fx: SurfaceOpticalFixture, dy: number) => {
      // Sample point sits at hairline peak depth = 0.85px inside the straight edge
      const px = fx.edgeX - fx.expectedNx * peakD;
      const py = fx.edgeY - fx.expectedNy * peakD;
      const sdfSample = evaluateShapeSdf(
        px,
        py,
        fx.width,
        fx.height,
        fx.cornerRadius,
        fx.squircleExponent,
        fx.shape
      );
      expect(sdfSample.distance, `${fx.name} sample depth`).toBeCloseTo(-peakD, 6);
      expect(sdfSample.nx, `${fx.name} nx`).toBeCloseTo(fx.expectedNx, 6);
      expect(sdfSample.ny, `${fx.name} ny`).toBeCloseTo(fx.expectedNy, 6);

      // Cursor positioned at gap dx = 8px outside edge and tangential offset dy
      const lx = fx.edgeX + fx.expectedNx * dxGap + fx.tanX * dy;
      const ly = fx.edgeY + fx.expectedNy * dxGap + fx.tanY * dy;
      const sdfLight = evaluateShapeSdf(
        lx,
        ly,
        fx.width,
        fx.height,
        fx.cornerRadius,
        fx.squircleExponent,
        fx.shape
      );
      const uLightInside = computeSmoothstepLightInside(sdfLight.distance);
      expect(uLightInside, `${fx.name} cursor at dx=8, dy=${dy} must be outside`).toBeCloseTo(0, 12);

      return evalUnifiedPointLightModel(
        lx - px,
        ly - py,
        sdfSample.nx,
        sdfSample.ny,
        uLightInside,
        DEFAULT_POINT_LIGHT_CONFIG
      );
    };

    const computeHalfMaxSpread = (fx: SurfaceOpticalFixture): number => {
      const peak0 = evalFixtureAt(fx, 0).rimPeak;
      const target = peak0 * 0.5;
      let lo = 0;
      let hi = 400;
      for (let iter = 0; iter < 50; iter++) {
        const mid = (lo + hi) * 0.5;
        if (evalFixtureAt(fx, mid).rimPeak > target) {
          lo = mid;
        } else {
          hi = mid;
        }
      }
      return (lo + hi) * 0.5;
    };

    const baseline = dySamples.map((dy) => evalFixtureAt(fixtures[0], dy));
    const baselineHalfMax = computeHalfMaxSpread(fixtures[0]);
    expect(baselineHalfMax).toBeGreaterThan(40);
    expect(baselineHalfMax).toBeLessThan(200);

    for (let fi = 1; fi < fixtures.length; fi++) {
      const fx = fixtures[fi];
      for (let si = 0; si < dySamples.length; si++) {
        const dy = dySamples[si];
        const res = evalFixtureAt(fx, dy);
        const ref = baseline[si];
        expect(
          Math.abs(res.rimFacing - ref.rimFacing),
          `${fx.name} dy=${dy} rimFacing symmetry`
        ).toBeLessThanOrEqual(1e-6);
        expect(
          Math.abs(res.rimPeak - ref.rimPeak),
          `${fx.name} dy=${dy} rimPeak symmetry`
        ).toBeLessThanOrEqual(1e-6);
        expect(
          Math.abs(res.rimDim - ref.rimDim),
          `${fx.name} dy=${dy} rimDim symmetry`
        ).toBeLessThanOrEqual(1e-6);
      }
      const spread = computeHalfMaxSpread(fx);
      expect(
        Math.abs(spread - baselineHalfMax),
        `${fx.name} vertical/tangential half-max spread symmetry`
      ).toBeLessThanOrEqual(1e-6);
    }

    // Explicit Composer 80px -> 280px growth check: zero jump on both top & vertical edges
    const comp80Top = fixtures.find((f) => f.name.includes('1-line Composer top'))!;
    const comp280Top = fixtures.find((f) => f.name.includes('6-line Composer top'))!;
    const comp80Right = fixtures.find((f) => f.name.includes('1-line Composer right'))!;
    const comp280Right = fixtures.find((f) => f.name.includes('6-line Composer right'))!;
    for (const dy of dySamples) {
      const aTop = evalFixtureAt(comp80Top, dy);
      const bTop = evalFixtureAt(comp280Top, dy);
      const aRight = evalFixtureAt(comp80Right, dy);
      const bRight = evalFixtureAt(comp280Right, dy);
      expect(Math.abs(aTop.rimPeak - bTop.rimPeak)).toBeLessThanOrEqual(1e-6);
      expect(Math.abs(aRight.rimPeak - bRight.rimPeak)).toBeLessThanOrEqual(1e-6);
      expect(Math.abs(aRight.rimFacing - bRight.rimFacing)).toBeLessThanOrEqual(1e-6);
      expect(Math.abs(aRight.rimDim - bRight.rimDim)).toBeLessThanOrEqual(1e-6);
    }
  });

  it('5. eliminates facing-wall rimDim self-darkening (=== 0 on both l-panel and rect) and blocks opposing back-edge bleed (< 1e-4 on thin pills, bubbles, and composers when uLightInside = 0)', () => {
    const peakD = 0.85;
    const regionAShape: SoftGlassShape = {
      kind: 'l-panel',
      orientation: 'top-left',
      armWidth: 257,
      armHeight: 46,
      innerCornerRadius: 12,
      openEdges: { top: true, right: true, bottom: true, left: true },
    };

    // 5a. Facing-wall rimDim === 0 identically across dy = 0..50px at cursor gap dx = 8px
    //     on BOTH l-panel (sidebar + titlebar) and rect (Console + Composer)
    const facingDySteps = [0, 5, 10, 15, 20, 30, 40, 50];
    for (const dy of facingDySteps) {
      // l-panel right vertical wall (x = 257, y = 500 + dy), cursor at (257 + 8, 500)
      const lpSample = evaluateShapeSdf(257 - peakD, 500 + dy, 1783, 1134, 0, 2.4, regionAShape);
      const lpLight = evaluateShapeSdf(257 + 8, 500, 1783, 1134, 0, 2.4, regionAShape);
      const lpEval = evalUnifiedPointLightModel(
        257 + 8 - (257 - peakD),
        500 - (500 + dy),
        lpSample.nx,
        lpSample.ny,
        computeSmoothstepLightInside(lpLight.distance)
      );
      expect(lpEval.rimDim, `l-panel facing-wall rimDim at dx=8, dy=${dy}`).toBe(0);

      // rect left vertical wall (Console 376x1056, x = 0, y = 500 + dy), cursor at (-8, 500)
      const rectSample = evaluateShapeSdf(peakD, 500 + dy, 376, 1056, 20, 3.2, { kind: 'rect' });
      const rectLight = evaluateShapeSdf(-8, 500, 376, 1056, 20, 3.2, { kind: 'rect' });
      const rectEval = evalUnifiedPointLightModel(
        -8 - peakD,
        500 - (500 + dy),
        rectSample.nx,
        rectSample.ny,
        computeSmoothstepLightInside(rectLight.distance)
      );
      expect(rectEval.rimDim, `rect facing-wall rimDim at dx=8, dy=${dy}`).toBe(0);
    }

    // For dn >= 12px outside the facing wall, rimDim === 0 identically for ALL tangential offsets dy
    for (const dy of [0, 50, 100, 200, 350]) {
      const res = evalUnifiedPointLightModel(12, dy, 1, 0, 0);
      expect(res.rimDim, `dn=12, dy=${dy} facing-wall rimDim must be 0`).toBe(0);
    }

    // Sanity check: true orthogonal / unlit side edges (dn <= 0, low rimFacing) STILL receive subtle rimDim > 0
    const orthoEdge = evalUnifiedPointLightModel(-1, 180, 1, 0, 0);
    expect(orthoEdge.rimDim).toBeGreaterThan(0.01);

    // 5b. Zero opposing back-edge bleed (uLightInside = 0) on thin 32px pill, 40px bubble, and 80px composer
    const backEdgeCases: Array<{
      name: string;
      width: number;
      height: number;
      cornerRadius: number;
      squircleExponent: number;
      cursorGapFront: number;
      expectedMinNegDn: number;
    }> = [
      {
        name: '32px Pill (dn = -40)',
        width: 220,
        height: 32,
        cornerRadius: 16,
        squircleExponent: 3.0,
        cursorGapFront: 8, // 32 + 8 = 40
        expectedMinNegDn: -39,
      },
      {
        name: '40px 1-line Bubble (dn = -50)',
        width: 725,
        height: 40,
        cornerRadius: 18,
        squircleExponent: 3.4,
        cursorGapFront: 10, // 40 + 10 = 50
        expectedMinNegDn: -49,
      },
      {
        name: '80px 1-line Composer (dn = -150)',
        width: 909,
        height: 80,
        cornerRadius: 20,
        squircleExponent: 3.2,
        cursorGapFront: 70, // 80 + 70 = 150
        expectedMinNegDn: -149,
      },
    ];

    for (const bc of backEdgeCases) {
      const midX = bc.width * 0.5;
      // Cursor outside top edge at y = -cursorGapFront
      const lightY = -bc.cursorGapFront;
      const sdfLight = evaluateShapeSdf(
        midX,
        lightY,
        bc.width,
        bc.height,
        bc.cornerRadius,
        bc.squircleExponent,
        { kind: 'rect' }
      );
      const uLightInside = computeSmoothstepLightInside(sdfLight.distance);
      expect(uLightInside, `${bc.name} uLightInside must be 0`).toBe(0);

      // Evaluate back edge both on exact boundary (y = height) and at hairline peak (y = height - peakD)
      for (const sampleOffset of [0, peakD]) {
        const backY = bc.height - sampleOffset;
        const sdfBack = evaluateShapeSdf(
          midX,
          backY,
          bc.width,
          bc.height,
          bc.cornerRadius,
          bc.squircleExponent,
          { kind: 'rect' }
        );
        expect(sdfBack.nx).toBeCloseTo(0, 6);
        expect(sdfBack.ny).toBeCloseTo(1, 6);

        const res = evalUnifiedPointLightModel(
          midX - midX,
          lightY - backY,
          sdfBack.nx,
          sdfBack.ny,
          uLightInside
        );
        expect(res.dn).toBeLessThanOrEqual(bc.expectedMinNegDn);
        expect(
          res.rimFacing,
          `${bc.name} (offset=${sampleOffset}) back-edge rimFacing bleed MUST be < 1e-4`
        ).toBeLessThan(1e-4);
        expect(res.rimOpp, `${bc.name} retains subtle dipole rimOpp`).toBeGreaterThan(0);
        expect(res.rimOpp).toBeLessThanOrEqual(0.025);
      }
    }
  });

  it('6. guarantees zero l-panel inner fillet 45-deg cut-locus jump, zero edge-crossing dead spot or tangential pinch across dx = +60 -> 0 -> -77, clean deep-interior decay, and exact 75% orthBell interior attenuation', () => {
    const W = 1783;
    const H = 1134;
    const armW = 257;
    const armH = 46;
    const innerR = 12;
    const peakD = 0.85;
    const regionAShape: SoftGlassShape = {
      kind: 'l-panel',
      orientation: 'top-left',
      armWidth: armW,
      armHeight: armH,
      innerCornerRadius: innerR,
      openEdges: { top: true, right: true, bottom: true, left: true },
    };

    // 6a. Zero l-panel inner fillet 45-deg cut-locus jump:
    //     Sweep along the concave inner fillet arc from theta=0 deg (vertical wall) through 45 deg
    //     to 90 deg (horizontal wall) with cursor on the 45-deg diagonal in Region B.
    const rIn = resolveLPanelGeometry(W, H, 0, 2.0, 'top-left', armW, armH, innerR, regionAShape.openEdges).innerFilletSpan;
    const filletCx = armW + rIn;
    const filletCy = armH + rIn;
    const diagCursorX = filletCx + 8 * Math.SQRT1_2;
    const diagCursorY = filletCy + 8 * Math.SQRT1_2;
    const lightSdfDiag = evaluateShapeSdf(diagCursorX, diagCursorY, W, H, 0, 2.0, regionAShape);
    const uLightInsideDiag = computeSmoothstepLightInside(lightSdfDiag.distance);
    expect(uLightInsideDiag).toBe(0);

    const filletTrace: Array<{ deg: number; rimFacing: number; rimDrive: number; rimDim: number; nx: number; ny: number }> = [];
    for (let step = 0; step <= 180; step++) {
      const deg = step * 0.5;
      const rad = (deg * Math.PI) / 180;
      // Point at depth = peakD inside the concave arc of radius rIn around (filletCx, filletCy)
      const radSample = rIn + peakD;
      const sx = filletCx - radSample * Math.cos(rad);
      const sy = filletCy - radSample * Math.sin(rad);
      const sdf = evaluateShapeSdf(sx, sy, W, H, 0, 2.0, regionAShape);
      expect(sdf.distance).toBeCloseTo(-peakD, 5);

      const ev = evalUnifiedPointLightModel(
        diagCursorX - sx,
        diagCursorY - sy,
        sdf.nx,
        sdf.ny,
        uLightInsideDiag
      );
      expect(Number.isFinite(ev.rimFacing) && Number.isFinite(ev.rimDrive) && Number.isFinite(ev.rimDim)).toBe(true);
      filletTrace.push({
        deg,
        rimFacing: ev.rimFacing,
        rimDrive: ev.rimDrive,
        rimDim: ev.rimDim,
        nx: sdf.nx,
        ny: sdf.ny,
      });
    }

    // Check smooth C1 evolution across every 0.5-deg step (especially 44..46 deg) — zero cut-locus jump!
    for (let i = 1; i < filletTrace.length; i++) {
      const prev = filletTrace[i - 1];
      const curr = filletTrace[i];
      expect(
        Math.abs(curr.rimFacing - prev.rimFacing),
        `fillet cut-locus continuity at ${curr.deg} deg (rimFacing)`
      ).toBeLessThan(0.01);
      expect(
        Math.abs(curr.rimDrive - prev.rimDrive),
        `fillet cut-locus continuity at ${curr.deg} deg (rimDrive)`
      ).toBeLessThan(0.01);
      expect(
        Math.abs(curr.rimDim - prev.rimDim),
        `fillet cut-locus continuity at ${curr.deg} deg (rimDim)`
      ).toBeLessThan(0.005);
    }

    // Exact 45-deg mirror symmetry along the concave fillet
    for (let i = 0; i <= 90; i++) {
      const a = filletTrace[i];
      const b = filletTrace[180 - i];
      expect(Math.abs(a.rimFacing - b.rimFacing), `45-deg symmetry at ${a.deg} vs ${b.deg}`).toBeLessThan(1e-5);
      expect(Math.abs(a.rimDrive - b.rimDrive)).toBeLessThan(1e-5);
      expect(Math.abs(a.rimDim - b.rimDim)).toBeLessThan(1e-5);
    }

    // 6b. Edge-crossing smoothness across dx = +60 -> 0 -> -77 (zero dead spot, zero pinch, exact l-panel/rect parity)
    const evalEdgeCross = (dx: number, dy: number, useRect: boolean) => {
      if (useRect) {
        // Console 376x1056 right edge at x = 376, y = 528, Nout = (+1, 0)
        const px = 376 - peakD;
        const py = 528;
        const lx = 376 + dx;
        const ly = 528 + dy;
        const sdfP = evaluateShapeSdf(px, py, 376, 1056, 20, 3.2, { kind: 'rect' });
        const sdfL = evaluateShapeSdf(lx, ly, 376, 1056, 20, 3.2, { kind: 'rect' });
        return evalUnifiedPointLightModel(
          lx - px,
          ly - py,
          sdfP.nx,
          sdfP.ny,
          computeSmoothstepLightInside(sdfL.distance)
        );
      }
      // Left Sidebar l-panel right edge at x = 257, y = 500, Nout = (+1, 0)
      const px = armW - peakD;
      const py = 500;
      const lx = armW + dx;
      const ly = 500 + dy;
      const sdfP = evaluateShapeSdf(px, py, W, H, 0, 2.4, regionAShape);
      const sdfL = evaluateShapeSdf(lx, ly, W, H, 0, 2.4, regionAShape);
      return evalUnifiedPointLightModel(
        lx - px,
        ly - py,
        sdfP.nx,
        sdfP.ny,
        computeSmoothstepLightInside(sdfL.distance)
      );
    };

    let prevCrossDrive: number | null = null;
    for (let dx = 60; dx >= -77; dx -= 1) {
      const lpRes = evalEdgeCross(dx, 0, false);
      const rectRes = evalEdgeCross(dx, 0, true);

      // Exact <= 1e-6 parity between l-panel and rect at EVERY dx from +60 through 0 into -77!
      expect(Math.abs(lpRes.rimFacing - rectRes.rimFacing), `dx=${dx} parity rimFacing`).toBeLessThanOrEqual(1e-6);
      expect(Math.abs(lpRes.rimDrive - rectRes.rimDrive), `dx=${dx} parity rimDrive`).toBeLessThanOrEqual(1e-6);
      expect(Math.abs(lpRes.rimDim - rectRes.rimDim), `dx=${dx} parity rimDim`).toBeLessThanOrEqual(1e-6);

      // Zero dead spot across edge crossing (rimCrest <-> rimInTerm handoff saddle stays >= 0.45,
      // retaining ~89% of the 0.52 interior TIR plateau with zero dark hole)
      expect(lpRes.rimFacing, `dx=${dx} zero dead spot`).toBeGreaterThanOrEqual(0.45);
      expect(lpRes.rimDrive, `dx=${dx} strictly lit`).toBeGreaterThan(0.25);

      if (prevCrossDrive !== null) {
        // Bounded step across dn=0 transition (crest bridges without dead-spot drop to 0)
        // and strictly smooth (< 0.035) everywhere outside and inside away from the dn=0 crest handoff
        const maxStep = dx === -1 ? 0.14 : 0.035;
        expect(
          Math.abs(lpRes.rimDrive - prevCrossDrive),
          `dx=${dx} smooth step continuity`
        ).toBeLessThan(maxStep);
      }
      prevCrossDrive = lpRes.rimDrive;
    }

    // Away from dt=0 (e.g. dy=20px along the edge), edge crossing is C1-smooth even across dx=0 -> -1
    let prevOffAxisDrive: number | null = null;
    for (let dx = 12; dx >= -20; dx -= 1) {
      const ev = evalEdgeCross(dx, 20, false);
      if (prevOffAxisDrive !== null) {
        expect(Math.abs(ev.rimDrive - prevOffAxisDrive), `off-axis dy=20 dx=${dx} smooth`).toBeLessThan(
          0.03
        );
      }
      prevOffAxisDrive = ev.rimDrive;
    }

    // Zero tangential pinch across edge crossing (dx = +8, +4, +2, 0, -2, -4, -8, -18)
    const halfMaxAtDx = (dx: number): number => {
      const p0 = evalEdgeCross(dx, 0, false).rimPeak;
      let lo = 0;
      let hi = 400;
      for (let i = 0; i < 45; i++) {
        const mid = (lo + hi) * 0.5;
        if (evalEdgeCross(dx, mid, false).rimPeak > p0 * 0.5) lo = mid;
        else hi = mid;
      }
      return (lo + hi) * 0.5;
    };
    const spreadAtPlus8 = halfMaxAtDx(8);
    for (const dx of [8, 4, 2, 0, -2, -4, -8]) {
      const sp = halfMaxAtDx(dx);
      expect(sp, `dx=${dx} edge-crossing tangential half-max spread must not pinch`).toBeGreaterThanOrEqual(45);
      expect(sp, `dx=${dx} spread retains >= 60% of dx=+8 spread`).toBeGreaterThanOrEqual(
        spreadAtPlus8 * 0.6
      );
    }
    // At dx=-18 (full interior TIR waveguide plateau), spread remains smooth and unpinched (~39px)
    expect(halfMaxAtDx(-18)).toBeGreaterThanOrEqual(35);

    // 6c. Deep inside glass decays cleanly & orthBell preserves exact 75% interior attenuation
    const deepOffsets = [-18, -40, -77, -150, -300, -450, -650];
    let prevDeepDrive = Number.POSITIVE_INFINITY;
    let prevColBoost = Number.POSITIVE_INFINITY;
    for (const dx of deepOffsets) {
      const ev = evalUnifiedPointLightModel(dx, 0, 1, 0, 1.0);
      expect(ev.rimDrive, `deep interior dx=${dx} decays monotonically`).toBeLessThan(prevDeepDrive);
      const colBoost = ev.effDnIn - Math.max(0, -ev.dn);
      expect(colBoost, `deep interior dx=${dx} collimation boost decays exponentially`).toBeLessThan(
        prevColBoost
      );
      prevDeepDrive = ev.rimDrive;
      prevColBoost = colBoost;
    }
    expect(prevDeepDrive).toBe(0);
    expect(prevColBoost).toBeLessThan(1e-5);

    // Exact 75% interior orthBell attenuation (25% remaining at uLightInside = 1.0 vs uLightInside = 0.0)
    const orthOut = evalUnifiedPointLightModel(0, 200, 1, 0, 0.0);
    const orthIn = evalUnifiedPointLightModel(0, 200, 1, 0, 1.0);
    expect(orthOut.orthBell).toBeGreaterThan(0.5);
    expect(orthIn.orthBell / orthOut.orthBell).toBeCloseTo(0.25, 6);
    expect(orthIn.rimDim / orthOut.rimDim).toBeCloseTo(0.25, 6);

    const orthNegOut = evalUnifiedPointLightModel(-2, 180, 1, 0, 0.0);
    const orthNegIn = evalUnifiedPointLightModel(-2, 180, 1, 0, 1.0);
    expect(orthNegOut.orthBell).toBeGreaterThan(0.5);
    expect(orthNegIn.orthBell / orthNegOut.orthBell).toBeLessThanOrEqual(0.25 + 1e-6);
  });
});
