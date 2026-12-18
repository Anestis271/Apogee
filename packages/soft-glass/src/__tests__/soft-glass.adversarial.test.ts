import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_POINT_LIGHT_CONFIG,
  DEFAULT_POINT_LIGHT_DODGE_Z_INDEX,
  DEFAULT_POINT_LIGHT_OVERLAY_Z_INDEX,
  GlassPointLightEngine,
  SOFT_GLASS_BASE_OPTICS,
  POINT_LIGHT_PRESETS,
  SOFT_GLASS_PRESETS,
  SdfMapCache,
  clearSoftGlassModuleCaches,
  computeMaxSafeRefractionScale,
  createSoftGlassEngine,
  evaluateShapeSdf,
  getPointLightNormalBuffer,
  getSharedSoftGlassEngine,
  getSharedSoftGlassRefCount,
  mergePointLightConfig,
  mergeSoftGlassParams,
  parseSoftGlassParams,
  quantizeDimension,
  releaseSharedSoftGlassEngine,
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

interface RecordedDrawCall {
  renderRole: number;
  quadRect: [number, number, number, number];
  intensity: number;
  scissor: [number, number, number, number] | null;
  shapeKind: number;
  collimation: number;
}

interface RecordedUniformCalls {
  collimationByShapeKind: Array<{ shapeKind: number; collimation: number }>;
  renderRoles: number[];
  scissorClearCount: number;
  draws?: RecordedDrawCall[];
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
    let currentIntensity = 0;
    let currentQuadRect: [number, number, number, number] = [0, 0, 0, 0];
    let currentScissor: [number, number, number, number] | null = null;
    let scissorEnabled = false;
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
      shaderSource: vi.fn(),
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
        if (name === 'uIntensity') currentIntensity = val;
      }),
      uniform2f: vi.fn(),
      uniform4f: vi.fn((loc: WebGLUniformLocation | null, x: number, y: number, z: number, w: number) => {
        const name = loc ? uniformNames.get(loc) : undefined;
        if (name === 'uQuadRect') currentQuadRect = [x, y, z, w];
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
          intensity: currentIntensity,
          scissor: currentScissor ? [...currentScissor] : null,
          shapeKind: currentShapeKind,
          collimation: currentCollimation,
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

  it('orders surfaces back-to-front across ShadowRoot host boundaries and enforces top-most z-index, WebGL2 occlusion, l-panel collimation=0, and occluderRects sanitization', () => {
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

    // l-panel (uShapeKind === 2) uses localized collimation 0.0, while rect (uShapeKind === 0) uses 0.8
    const lPanelDraws = recorded.collimationByShapeKind.filter((c) => c.shapeKind === 2);
    const rectDraws = recorded.collimationByShapeKind.filter((c) => c.shapeKind === 0);
    expect(lPanelDraws.length).toBeGreaterThanOrEqual(1);
    for (const d of lPanelDraws) expect(d.collimation).toBe(0);
    expect(rectDraws.length).toBeGreaterThanOrEqual(1);
    for (const d of rectDraws) expect(d.collimation).toBeCloseTo(0.8, 5);

    // Only the 1 valid occluder rect produced scissor clears (1 on dodge + 1 on rim = 2)
    expect(recorded.scissorClearCount).toBe(2);

    engine.dispose();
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
      expect(initialRimDraws).toHaveLength(1);
      expect(initialRimDraws[0].quadRect).toEqual([100, 100, 240, 120]);
      expect(initialRimDraws[0].scissor).toEqual([100, 900 - 220, 240, 120]);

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
      expect(notifyDraws).toHaveLength(1);
      expect(notifyDraws[0].quadRect).toEqual([320, 100, 240, 120]);
      // Clipped horizontally by clipAncestor right=500 -> width = 180
      expect(notifyDraws[0].scissor).toEqual([320, 900 - 220, 180, 120]);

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
      expect(pmRim.quadRect).toEqual([320, 260, 240, 120]);
      // Clipped vertically by clipAncestor bottom=340 -> height = 80
      expect(pmRim.scissor).toEqual([320, 900 - 340, 240, 80]);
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
      expect(peRim.quadRect).toEqual([200, 140, 240, 120]);
      expect(peRim.scissor).toEqual([200, 900 - 260, 240, 120]);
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
    expect(docRemovedTypes).toContain('pointermove:false');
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
    expect(winRemoveSpy.mock.calls.map((c) => c[0])).toEqual(
      expect.arrayContaining(['mouseout', 'blur', 'resize'])
    );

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
        const rimFrame = byUrl.get(rimRes.url);
        expect(rimFrame, `${tc.name} rimFrame`).toBeDefined();
        expect([rimFrame!.width, rimFrame!.height], `${tc.name} rim dims`).toEqual(tc.expRim);
        expect(rimFrame!.width).toBeLessThanOrEqual(300);
        expect(rimFrame!.height).toBeLessThanOrEqual(300);
        expect(rimFrame!.width).toBeGreaterThanOrEqual(2);
        expect(rimFrame!.height).toBeGreaterThanOrEqual(2);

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
        const specFrame = byUrl.get(specRes.url);
        expect(specFrame, `${tc.name} specFrame`).toBeDefined();
        expect([specFrame!.width, specFrame!.height], `${tc.name} spec dims`).toEqual(tc.expSpec);
        expect(specFrame!.width).toBeLessThanOrEqual(256);
        expect(specFrame!.height).toBeLessThanOrEqual(256);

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
          const postFrame = byUrl.get(shell.postMaskUrl);
          expect(postFrame, `${tc.name} shell ${sIdx + 1} postMask`).toBeDefined();
          expect([postFrame!.width, postFrame!.height], `${tc.name} shell ${sIdx + 1} postMask dims`).toEqual(tc.expPost);
          expect(postFrame!.width).toBeLessThanOrEqual(256);
          expect(postFrame!.height).toBeLessThanOrEqual(256);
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
            const frame = byUrl.get(rim.url)!;
            const midX = Math.floor(frame.width / 2);
            const midY = Math.floor(frame.height / 2);

            // Check EVERY column across the central 40% straight span of top & bottom edges
            const spanX0 = Math.floor(frame.width * 0.3);
            const spanX1 = Math.ceil(frame.width * 0.7);
            let minTopSpan = 255;
            let minBottomSpan = 255;
            for (let x = spanX0; x <= spanX1; x += 1) {
              const tA = maxAlphaBox(frame, x, x, 0, Math.min(2, frame.height - 1));
              const bA = maxAlphaBox(frame, x, x, Math.max(0, frame.height - 3), frame.height - 1);
              if (tA < minTopSpan) minTopSpan = tA;
              if (bA < minBottomSpan) minBottomSpan = bA;
            }
            const topMid = maxAlphaBox(frame, midX - 1, midX + 1, 0, Math.min(2, frame.height - 1));
            const botMid = maxAlphaBox(
              frame,
              midX - 1,
              midX + 1,
              Math.max(0, frame.height - 3),
              frame.height - 1
            );
            const leftMid = maxAlphaBox(frame, 0, Math.min(2, frame.width - 1), midY - 1, midY + 1);
            const rightMid = maxAlphaBox(
              frame,
              Math.max(0, frame.width - 3),
              frame.width - 1,
              midY - 1,
              midY + 1
            );

            const tag = `${tc.name} bias=${bias} dilate=${dilateOuterEdge}`;
            // With Demo d91d455 tighter rimWidth=2.02 & rimInnerHaloWidth=3.0, half-texel <= 2.02px holds for dim <= 1212px
            const topBottomMin = tc.height <= 1200 ? 80 : 10;
            const leftRightMin = tc.width <= 1200 ? 80 : 10;
            expect(minTopSpan, `${tag} top span`).toBeGreaterThanOrEqual(topBottomMin);
            expect(minBottomSpan, `${tag} bottom span`).toBeGreaterThanOrEqual(topBottomMin);
            expect(leftMid, `${tag} left mid`).toBeGreaterThanOrEqual(leftRightMin);
            expect(rightMid, `${tag} right mid`).toBeGreaterThanOrEqual(leftRightMin);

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
        const specIsoFrame = byUrl.get(specIso.url)!;
        const smx = Math.floor(specIsoFrame.width / 2);
        const smy = Math.floor(specIsoFrame.height / 2);
        const isoTop = maxAlphaBox(specIsoFrame, smx - 1, smx + 1, 0, Math.min(2, specIsoFrame.height - 1));
        const isoBot = maxAlphaBox(
          specIsoFrame,
          smx - 1,
          smx + 1,
          Math.max(0, specIsoFrame.height - 3),
          specIsoFrame.height - 1
        );
        const isoLeft = maxAlphaBox(specIsoFrame, 0, Math.min(2, specIsoFrame.width - 1), smy - 1, smy + 1);
        const isoRight = maxAlphaBox(
          specIsoFrame,
          Math.max(0, specIsoFrame.width - 3),
          specIsoFrame.width - 1,
          smy - 1,
          smy + 1
        );
        // At 1850px wide on MAX_SPEC_MAP_DIM=256, x=0 texel center is 3.61px inward (> 2.97*sigmaIn for rimWidth=2.02)
        const isoLeftMin = tc.width <= 1200 ? 80 : 1;
        expect(isoTop, `${tc.name} spec(iso) top`).toBeGreaterThanOrEqual(80);
        expect(isoBot, `${tc.name} spec(iso) bottom`).toBeGreaterThanOrEqual(isoTop * 0.75);
        expect(isoTop, `${tc.name} spec(iso) top vs bot`).toBeGreaterThanOrEqual(isoBot * 0.75);
        expect(isoLeft, `${tc.name} spec(iso) left`).toBeGreaterThanOrEqual(isoLeftMin);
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
        const f145 = byUrl.get(specDir145.url)!;
        const fOpp = byUrl.get(specDirOpp.url)!;
        const top145 = maxAlphaBox(f145, smx - 1, smx + 1, 0, Math.min(2, f145.height - 1));
        const bot145 = maxAlphaBox(f145, smx - 1, smx + 1, Math.max(0, f145.height - 3), f145.height - 1);
        const botOpp = maxAlphaBox(fOpp, smx - 1, smx + 1, Math.max(0, fOpp.height - 3), fOpp.height - 1);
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
        const pm1 = byUrl.get(gpu.shells[0].postMaskUrl)!;
        const pmx = Math.floor(pm1.width / 2);
        const pmy = Math.floor(pm1.height / 2);
        const pmTop = maxAlphaBox(pm1, pmx - 1, pmx + 1, 0, Math.min(3, pm1.height - 1));
        const pmBot = maxAlphaBox(pm1, pmx - 1, pmx + 1, Math.max(0, pm1.height - 4), pm1.height - 1);
        const pmLeft = maxAlphaBox(pm1, 0, Math.min(3, pm1.width - 1), pmy - 1, pmy + 1);
        const pmRight = maxAlphaBox(pm1, Math.max(0, pm1.width - 4), pm1.width - 1, pmy - 1, pmy + 1);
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
      for (const maskResult of ['b_rim_mask', 'b_spec_mask', 'gpm_1']) {
        const m1 = f1.querySelector(`feImage[result="${maskResult}"]`)!;
        const m2 = f2.querySelector(`feImage[result="${maskResult}"]`)!;
        const m3 = f3.querySelector(`feImage[result="${maskResult}"]`)!;
        expect(m1, `f1 ${maskResult}`).not.toBeNull();
        expect(m2, `f2 ${maskResult}`).not.toBeNull();
        expect(m3, `f3 ${maskResult}`).not.toBeNull();

        expect(Number(m1.getAttribute('x'))).toBe(0);
        expect(Number(m1.getAttribute('y'))).toBe(0);
        expect(Number(m1.getAttribute('width'))).toBeCloseTo(151.48, 2);
        expect(Number(m1.getAttribute('height'))).toBeCloseTo(40, 2);

        expect(Number(m2.getAttribute('x'))).toBe(0);
        expect(Number(m2.getAttribute('y'))).toBe(0);
        expect(Number(m2.getAttribute('width'))).toBeCloseTo(152.3, 2);
        expect(Number(m2.getAttribute('height'))).toBeCloseTo(40, 2);

        expect(Number(m3.getAttribute('x'))).toBe(0);
        expect(Number(m3.getAttribute('y'))).toBe(0);
        expect(Number(m3.getAttribute('width'))).toBeCloseTo(152.3, 2);
        expect(Number(m3.getAttribute('height'))).toBeCloseTo(40.4, 2);

        const href1 = m1.getAttribute('href') ?? m1.getAttribute('xlink:href');
        const href2 = m2.getAttribute('href') ?? m2.getAttribute('xlink:href');
        const href3 = m3.getAttribute('href') ?? m3.getAttribute('xlink:href');
        expect(href1).toBeTruthy();
        expect(href2).toBe(href1);
        expect(href3).toBe(href1);
      }

      // Tap <feImage> nodes (bm_rl_* and gm_s*) also stay finite and capped
      for (const f of [f1, f2, f3]) {
        const taps = Array.from(f.querySelectorAll('feImage[result^="bm_rl_"], feImage[result^="gm_s"]'));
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
  shells: ReadonlyArray<{ postMaskUrl: string; taps: ReadonlyArray<{ url: string }> }>
): string[] {
  const urls: string[] = [];
  for (const shell of shells) {
    urls.push(shell.postMaskUrl);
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

          const gpm = filter.querySelector(`feImage[result="gpm_${s}"]`);
          expect(gpm, `${tc.name} gpm_${s}`).not.toBeNull();
          expect(Number(gpm!.getAttribute('x'))).toBe(0);
          expect(Number(gpm!.getAttribute('y'))).toBe(0);
          expect(Number(gpm!.getAttribute('width'))).toBeCloseTo(tc.width, 2);
          expect(Number(gpm!.getAttribute('height'))).toBeCloseTo(tc.height, 2);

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

      // Wide/tall per-axis clamping check: 960x80 -> [256, 80] and 80x960 -> [80, 256] on every shell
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
        const pf = byUrl.get(shell.postMaskUrl)!;
        expect([pf.width, pf.height]).toEqual([256, 80]);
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
        const pf = byUrl.get(shell.postMaskUrl)!;
        expect([pf.width, pf.height]).toEqual([80, 256]);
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
      expect(urls.length).toBeLessThanOrEqual(36);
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
      const gpm4 = filter.querySelector('feImage[result="gpm_4"]');
      expect(gpm4).not.toBeNull();
      const gpm4Href = gpm4!.getAttribute('href') ?? gpm4!.getAttribute('xlink:href');
      expect(gpm4Href?.startsWith('blob:')).toBe(true);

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
