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
  createSoftGlassEngine,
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
      saturation: 1.58,
      brightness: 0.985,
      contrast: 1.01,
      frostLift: 0.113,
      frostGamma: 1.8,
      tintColor: '#ffffff',
      tintOpacity: 0,
      bloomStrength: 0,
      bloomThreshold: 0.45,
      bloomRadius: 36,
      rimWidth: 2.4,
      rimInnerHaloWidth: 10.5,
      rimSampleBlur: 6.5,
      rimInwardShift: 125,
      rimLensingBlur: 32,
      rimLensingMix: 0.74,
      rimAmbientMix: 0.16,
      rimBrightness: 1.22,
      rimLift: 0.04,
      rimSaturation: 1.36,
      rimIntensity: 0.96,
      rimDirectionalAngle: 145,
      rimDirectionalBias: 1,
      rimSpecularBoost: 0.28,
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
    expect(sanitizedParams.brightness).toBe(0.985);
    expect(sanitizedParams.contrast).toBe(1.01);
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
          expPost: [160, 80],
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
          expPost: [160, 40],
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
          expPost: [160, 46],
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
          expPost: [160, 160],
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
          expPost: [160, 160],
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
          expPost: [48, 160],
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
        const post1Frame = byUrl.get(gpuRes.postMask1Url);
        expect(post1Frame, `${tc.name} postMask1`).toBeDefined();
        expect([post1Frame!.width, post1Frame!.height], `${tc.name} postMask1 dims`).toEqual(tc.expPost);
        expect(post1Frame!.width).toBeLessThanOrEqual(160);
        expect(post1Frame!.height).toBeLessThanOrEqual(160);
        if (gpuRes.postMask2Url) {
          const post2Frame = byUrl.get(gpuRes.postMask2Url);
          expect(post2Frame).toBeDefined();
          expect([post2Frame!.width, post2Frame!.height]).toEqual(tc.expPost);
        }
        for (const tap of [...gpuRes.shell1Taps, ...gpuRes.shell2Taps]) {
          const tapFrame = byUrl.get(tap.url);
          expect(tapFrame, `${tc.name} gpuRefract tap ${tap.octant}`).toBeDefined();
          expect(tapFrame!.width).toBeGreaterThanOrEqual(2);
          expect(tapFrame!.height).toBeGreaterThanOrEqual(2);
          expect(tapFrame!.width).toBeLessThanOrEqual(96);
          expect(tapFrame!.height).toBeLessThanOrEqual(96);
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
            const topBottomMin = tc.height <= 1440 ? 80 : 16;
            const leftRightMin = tc.width <= 1440 ? 80 : 16;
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
        const isoLeftMin = tc.width <= 1440 ? 80 : 16;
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
        const pm1 = byUrl.get(gpu.postMask1Url)!;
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
      // Outer titlebar top, outer sidebar left (at 1850px wide, x=0 texel center is 3.08px inward > rimWidth 2.4px),
      // inner titlebar bottom (y ~ 46/1002 * 300 = 14), inner sidebar right (x ~ 315/1850 * 300 = 51)
      expect(maxAlphaBox(lRimFrame, 150, 170, 0, 2)).toBeGreaterThanOrEqual(80);
      expect(maxAlphaBox(lRimFrame, 0, 2, 140, 160)).toBeGreaterThanOrEqual(16);
      expect(maxAlphaBox(lRimFrame, 150, 170, 11, 16)).toBeGreaterThanOrEqual(80);
      expect(maxAlphaBox(lRimFrame, 48, 54, 140, 160)).toBeGreaterThanOrEqual(80);

      // Standard-width l-panel (1200x800, half-texel <= 2.0px < rimWidth 2.4px): ALL outer & inner edges >= 80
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
      expect(maxAlphaBox(lStdFrame, 0, 2, 140, 160)).toBeGreaterThanOrEqual(80);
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
          const pf = byUrl.get(g.postMask1Url);
          check(!!pf && pf.width >= 2 && pf.width <= 160, `${label} post1.w=${pf?.width}`);
          check(!!pf && pf.height >= 2 && pf.height <= 160, `${label} post1.h=${pf?.height}`);
          check(Number.isFinite(g.paddedWidth) && Number.isFinite(g.paddedHeight), `${label} gpu.padded=${g.paddedWidth}x${g.paddedHeight}`);
          for (const tap of [...g.shell1Taps, ...g.shell2Taps]) {
            const tf = byUrl.get(tap.url);
            check(!!tf && tf.width >= 2 && tf.width <= 96, `${label} gpuTap(${tap.octant}).w=${tf?.width}`);
            check(!!tf && tf.height >= 2 && tf.height <= 96, `${label} gpuTap(${tap.octant}).h=${tf?.height}`);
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
