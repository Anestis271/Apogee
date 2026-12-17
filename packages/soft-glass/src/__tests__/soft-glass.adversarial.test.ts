import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_POINT_LIGHT_CONFIG,
  DEFAULT_POINT_LIGHT_DODGE_Z_INDEX,
  DEFAULT_POINT_LIGHT_OVERLAY_Z_INDEX,
  GlassPointLightEngine,
  SOFT_GLASS_BASE_OPTICS,
  POINT_LIGHT_PRESETS,
  SOFT_GLASS_PRESETS,
  clearSoftGlassModuleCaches,
  createSoftGlassEngine,
  getSharedSoftGlassEngine,
  getSharedSoftGlassRefCount,
  mergePointLightConfig,
  mergeSoftGlassParams,
  parseSoftGlassParams,
  releaseSharedSoftGlassEngine,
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

interface RecordedUniformCalls {
  collimationByShapeKind: Array<{ shapeKind: number; collimation: number }>;
  renderRoles: number[];
  scissorClearCount: number;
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
        if (cap === 0x0c11) scissorEnabled = false;
      }),
      viewport: vi.fn(),
      scissor: vi.fn(),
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
      }),
      uniform2f: vi.fn(),
      uniform4f: vi.fn(),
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
      }),
      getExtension: vi.fn(() => ({ loseContext: vi.fn() })),
    };

    return gl as unknown as WebGL2RenderingContext;
  }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

  return () => {
    HTMLCanvasElement.prototype.getContext = origGetContext;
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
});
