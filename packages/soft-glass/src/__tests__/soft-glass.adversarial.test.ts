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
});
