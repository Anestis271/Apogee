import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GLSL_EVAL_LPANEL_SDF } from '../glsl-shared';
import { consumeSmoothHeightFrame0StartHeight } from '../smooth-height';
import {
  DEFAULT_RGB01_FALLBACK,
  DampedCursorController,
  GPU_GLASS_CANVAS_ID,
  GlassPointLightEngine,
  GpuGlassCompositor,
  STAGE_ELEMENT_ID,
  SoftGlassEngine,
  attachSmoothHeight,
  clearSoftGlassModuleCaches,
  getSharedSoftGlassEngine,
  getSharedSoftGlassRefCount,
  parseCssColorToRgb01,
  parseCssColorToRgb255,
  parseCssColorToRgbChannels,
  releaseSharedSoftGlassEngine,
  type GpuGlassSurfaceDescriptor,
} from '../index';

interface ManualRaf {
  stepOnce(stepMs?: number): boolean;
  flushAll(maxSteps?: number, stepMs?: number): number;
  pendingCount(): number;
  restore(): void;
}

function installManualRaf(): ManualRaf {
  const origRaf = globalThis.requestAnimationFrame;
  const origCaf = globalThis.cancelAnimationFrame;
  const origWinRaf = window.requestAnimationFrame;
  const origWinCaf = window.cancelAnimationFrame;
  const perfSpy = vi.spyOn(performance, 'now');

  let nextId = 1;
  let now = 2000;
  perfSpy.mockImplementation(() => now);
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
    for (const [, cb] of entries) cb(now);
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
      perfSpy.mockRestore();
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCaf;
      window.requestAnimationFrame = origWinRaf;
      window.cancelAnimationFrame = origWinCaf;
    },
  };
}

function setViewport(w: number, h: number, dpr = 1): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: w });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: h });
  Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: dpr });
  Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: w });
  Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: h });
}

function mockBox(el: HTMLElement, box: { left: number; top: number; width: number; height: number }): void {
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      left: box.left,
      top: box.top,
      width: box.width,
      height: box.height,
      right: box.left + box.width,
      bottom: box.top + box.height,
      x: box.left,
      y: box.top,
      toJSON: () => box,
    }),
  });
  Object.defineProperty(el, 'offsetWidth', { configurable: true, get: () => box.width });
  Object.defineProperty(el, 'offsetHeight', { configurable: true, get: () => box.height });
}

function mountStage(): { stage: HTMLDivElement; root: HTMLDivElement } {
  const stage = document.createElement('div');
  stage.id = STAGE_ELEMENT_ID;
  stage.setAttribute('data-apogee-stage-kind', 'aurora-ripple');
  stage.setAttribute('data-apogee-stage-opacity', '1');
  const stageCanvas = document.createElement('canvas');
  stageCanvas.width = 1280;
  stageCanvas.height = 800;
  stage.appendChild(stageCanvas);
  const root = document.createElement('div');
  root.id = 'root';
  document.body.append(stage, root);
  return { stage, root };
}

function installWebGL2Mock() {
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  const fragmentShaders: string[] = [];
  const draws: Array<{ isGlass: boolean; isPL: boolean; lightPos: [number, number] | null; intensity: number | null }> = [];
  let webglContexts = 0;

  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement,
    contextId: string
  ) {
    if (contextId === '2d') {
      return {
        clearRect: vi.fn(),
        drawImage: vi.fn(),
        save: vi.fn(),
        restore: vi.fn(),
        fillRect: vi.fn(),
        createImageData: vi.fn((w: number, h: number) => ({
          width: w,
          height: h,
          data: new Uint8ClampedArray(w * h * 4),
        })),
        putImageData: vi.fn(),
      } as unknown as CanvasRenderingContext2D;
    }
    if (contextId !== 'webgl2') return null;

    webglContexts += 1;
    const shaderKind = new Map<object, number>();
    const shaderSrc = new Map<object, string>();
    const progFrag = new Map<object, string>();
    const locName = new Map<object, string>();
    const uniforms = new Map<string, unknown>();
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
        const s = { type };
        shaderKind.set(s, type);
        return s;
      }),
      shaderSource: vi.fn((s: object, src: string) => {
        shaderSrc.set(s, src);
        if (shaderKind.get(s) === 0x8b30) fragmentShaders.push(src);
      }),
      compileShader: vi.fn(),
      getShaderParameter: vi.fn(() => true),
      getShaderInfoLog: vi.fn(() => ''),
      deleteShader: vi.fn(),
      createProgram: vi.fn(() => ({})),
      attachShader: vi.fn((p: object, s: object) => {
        if (shaderKind.get(s) === 0x8b30) progFrag.set(p, shaderSrc.get(s) ?? '');
      }),
      bindAttribLocation: vi.fn(),
      linkProgram: vi.fn(),
      getProgramParameter: vi.fn(() => true),
      getProgramInfoLog: vi.fn(() => ''),
      deleteProgram: vi.fn(),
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
        if (loc) uniforms.set(locName.get(loc) ?? '', v);
      }),
      uniform1f: vi.fn((loc: object | null, v: number) => {
        if (loc) uniforms.set(locName.get(loc) ?? '', v);
      }),
      uniform2f: vi.fn((loc: object | null, x: number, y: number) => {
        if (loc) uniforms.set(locName.get(loc) ?? '', [x, y]);
      }),
      uniform3f: vi.fn(),
      uniform4f: vi.fn(),
      uniform1fv: vi.fn(),
      uniform4fv: vi.fn(),
      createVertexArray: vi.fn(() => ({})),
      bindVertexArray: vi.fn(),
      deleteVertexArray: vi.fn(),
      createBuffer: vi.fn(() => ({})),
      bindBuffer: vi.fn(),
      bufferData: vi.fn(),
      deleteBuffer: vi.fn(),
      enableVertexAttribArray: vi.fn(),
      vertexAttribPointer: vi.fn(),
      createTexture: vi.fn(() => ({})),
      activeTexture: vi.fn(),
      bindTexture: vi.fn(),
      texParameteri: vi.fn(),
      pixelStorei: vi.fn(),
      texImage2D: vi.fn(),
      deleteTexture: vi.fn(),
      createFramebuffer: vi.fn(() => ({})),
      bindFramebuffer: vi.fn(),
      framebufferTexture2D: vi.fn(),
      checkFramebufferStatus: vi.fn(() => 0x8cd5),
      deleteFramebuffer: vi.fn(),
      viewport: vi.fn(),
      scissor: vi.fn(),
      enable: vi.fn(),
      disable: vi.fn(),
      blendFunc: vi.fn(),
      blendFuncSeparate: vi.fn(),
      clearColor: vi.fn(),
      clear: vi.fn(),
      drawArrays: vi.fn(() => {
        const src = activeProgram ? (progFrag.get(activeProgram) ?? '') : '';
        const lp = uniforms.get('uLightPos');
        const inten = uniforms.get('uIntensity');
        draws.push({
          isGlass: src.includes('uTexInterior'),
          isPL: src.includes('uRenderRole'),
          lightPos: Array.isArray(lp) ? [lp[0], lp[1]] : null,
          intensity: typeof inten === 'number' ? inten : null,
        });
      }),
    };
    return gl as unknown as WebGL2RenderingContext;
  });

  return {
    fragmentShaders,
    draws,
    webglContexts: () => webglContexts,
    restore: () => {
      HTMLCanvasElement.prototype.getContext = origGetContext;
    },
  };
}

function makeSurface(id: string, overrides: Partial<GpuGlassSurfaceDescriptor> = {}): GpuGlassSurfaceDescriptor {
  return {
    id,
    left: 120,
    top: 100,
    width: 320,
    height: 180,
    cornerRadius: 16,
    squircleExponent: 2.0,
    pointLight: true,
    ...overrides,
  };
}

describe('Soft Glass Lifecycle, Re-entrant GPU Leases, Damper Parity & SmoothHeight Adversarial Suite', () => {
  let raf: ManualRaf;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    setViewport(1440, 900, 1);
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

  // ===========================================================================
  // 1. SoftGlassEngine Ref-Counted GPU Lease & Re-entrant Availability Safety
  // ===========================================================================
  describe('SoftGlassEngine GPU glass lease & re-entrancy invariants', () => {
    it('isolates throwing availability callbacks, blocks stale event delivery after re-entrant release+reacquire, and stops cleanly on re-entrant engine.dispose()', () => {
      const glMock = installWebGL2Mock();
      mountStage();
      const engine = new SoftGlassEngine(document);
      try {
        // 1. Throwing callback in lease 1 must not prevent lease 2 from firing
        const seen: string[] = [];
        const l1 = engine.acquireGpuGlass(() => {
          seen.push('l1-throws');
          throw new Error('hostile availability callback');
        });
        const l2 = engine.acquireGpuGlass((active) => {
          seen.push(`l2:${String(active)}`);
        });
        engine.upsertGpuSurface(makeSurface('s1'));
        raf.flushAll();

        document
          .getElementById(GPU_GLASS_CANVAS_ID)!
          .dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
        expect(seen).toEqual(['l1-throws', 'l2:false']);

        l1.release();
        l2.release();
        expect(engine.getGpuGlassRefCount()).toBe(0);
        expect(document.getElementById(GPU_GLASS_CANVAS_ID)).toBeNull();

        // 2. Re-entrant release + immediate re-acquire inside availability callback bumps gpuEpoch
        //    so the newly acquired callback MUST NOT receive the stale epoch's context-loss event!
        const reacquiredHits: boolean[] = [];
        let leaseNew = null as { release(): void } | null;
        let leaseOldRef: { release(): void } | null = null;
        const leaseOld = engine.acquireGpuGlass(() => {
          leaseOldRef?.release();
          leaseNew = engine.acquireGpuGlass((a) => reacquiredHits.push(a));
        });
        leaseOldRef = leaseOld;
        engine.upsertGpuSurface(makeSurface('s2'));
        raf.flushAll();

        document
          .getElementById(GPU_GLASS_CANVAS_ID)!
          .dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
        expect(reacquiredHits).toEqual([]);
        expect(engine.getGpuGlassRefCount()).toBe(1);
        expect(engine.isGpuGlassActive()).toBe(true);
        leaseNew?.release();
        expect(engine.getGpuGlassRefCount()).toBe(0);

        // 3. Re-entrant engine.dispose() inside callback halts remaining callbacks immediately
        const afterDispose: boolean[] = [];
        engine.acquireGpuGlass(() => {
          engine.dispose();
        });
        engine.acquireGpuGlass((a) => afterDispose.push(a));
        engine.upsertGpuSurface(makeSurface('s3'));
        raf.flushAll();

        document
          .getElementById(GPU_GLASS_CANVAS_ID)!
          .dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
        expect(afterDispose).toEqual([]);
        expect(engine.isDisposed()).toBe(true);
        expect(engine.getGpuGlassRefCount()).toBe(0);
      } finally {
        engine.dispose();
        glMock.restore();
      }
    });

    it('keeps Console non-GPU surface alive while Stage acquires/releases GPU leases via AbortSignal across repeated OFF->ON->OFF cycles', () => {
      const glMock = installWebGL2Mock();
      const { root } = mountStage();
      try {
        // Console holds shared engine with an active SVG surface and 0 GPU leases
        const consoleEngine = getSharedSoftGlassEngine(document, { sdfMapMode: 'data-url' });
        const consoleRail = document.createElement('div');
        mockBox(consoleRail, { left: 1000, top: 60, width: 380, height: 700 });
        root.appendChild(consoleRail);
        const railHandle = consoleEngine.attachSurface(consoleRail, {
          viewportCulling: false,
          pointLightLayer: 'local-underlay',
        });

        for (let cycle = 0; cycle < 5; cycle += 1) {
          const ac = new AbortController();
          const removeSpy = vi.spyOn(ac.signal, 'removeEventListener');
          const stageEngine = getSharedSoftGlassEngine(document);
          expect(stageEngine).toBe(consoleEngine);

          const lease = stageEngine.acquireGpuGlass(() => {}, ac.signal);
          expect(lease.active).toBe(true);
          expect(stageEngine.getGpuGlassRefCount()).toBe(1);
          stageEngine.upsertGpuSurface(makeSurface(`stage-${cycle}`));
          raf.flushAll();
          expect(document.getElementById(GPU_GLASS_CANVAS_ID)).not.toBeNull();

          if (cycle % 2 === 0) {
            // Manual release detaches AbortSignal listener cleanly
            lease.release();
            expect(removeSpy).toHaveBeenCalledWith('abort', expect.any(Function));
          } else {
            // Signal abort releases GPU lease cleanly
            ac.abort();
          }
          releaseSharedSoftGlassEngine(document);

          expect(consoleEngine.isDisposed()).toBe(false);
          expect(consoleEngine.getSurfaceCount()).toBe(1);
          expect(consoleEngine.getGpuGlassRefCount()).toBe(0);
          expect(consoleEngine.isGpuGlassActive()).toBe(false);
          expect(document.getElementById(GPU_GLASS_CANVAS_ID)).toBeNull();
        }

        // Mixed legacy enableGpuGlass (no signal) + acquireGpuGlass: releasing lease keeps legacy alive until disposeGpuGlass
        const legacyHits: boolean[] = [];
        expect(consoleEngine.enableGpuGlass((a) => legacyHits.push(a))).toBe(true);
        const extraLease = consoleEngine.acquireGpuGlass();
        expect(consoleEngine.getGpuGlassRefCount()).toBe(2);
        extraLease.release();
        expect(consoleEngine.getGpuGlassRefCount()).toBe(1);
        expect(consoleEngine.isGpuGlassActive()).toBe(true);
        consoleEngine.disposeGpuGlass();
        expect(consoleEngine.getGpuGlassRefCount()).toBe(0);

        railHandle.dispose();
        releaseSharedSoftGlassEngine(document);
        expect(getSharedSoftGlassRefCount(document)).toBe(0);
        expect(consoleEngine.isDisposed()).toBe(true);
      } finally {
        glMock.restore();
      }
    });
  });

  // ===========================================================================
  // 2. Tier-1 GPU vs Tier-2 SVG evalLPanelSdf & Cursor Damper Reversal Parity
  // ===========================================================================
  describe('Tier-1 GPU vs Tier-2 SVG evalLPanelSdf & cursor damping parity', () => {
    it('maintains bit-identical cursor damping across rapid mid-flight reversals, clock epoch jumps, and strict 0 FPS sleep', () => {
      const glMock = installWebGL2Mock();
      const { root } = mountStage();
      const gpu = new GpuGlassCompositor(document);
      const pl = new GlassPointLightEngine(document, { config: 'prism-sectoral' });
      try {
        const box = { left: 80, top: 80, width: 500, height: 300 };
        const el = document.createElement('div');
        mockBox(el, box);
        root.appendChild(el);

        gpu.upsertSurface(
          makeSurface('lpanel-gpu', {
            ...box,
            shape: {
              kind: 'l-panel',
              orientation: 'top-left',
              armWidth: -4,
              armHeight: 46,
              innerCornerRadius: 12,
              openEdges: { top: true, right: true, bottom: true, left: true },
            },
          })
        );
        pl.syncSurface({
          element: el,
          enabled: true,
          pointLightLayer: 'root-underlay',
          culledByViewport: false,
          localWidth: box.width,
          localHeight: box.height,
          quantizedWidth: box.width,
          quantizedHeight: box.height,
          cornerRadius: 12,
          squircleExponent: 2.0,
          bevelWidth: 24,
          shape: {
            kind: 'l-panel',
            orientation: 'top-left',
            armWidth: -4,
            armHeight: 46,
            innerCornerRadius: 12,
            openEdges: { top: true, right: true, bottom: true, left: true },
          },
        });

        // Rapid multi-waypoint reversal sequence without settling in between
        gpu.setCursor(100, 100, true, false);
        pl.setCursor(100, 100, true, false);
        for (let i = 0; i < 4; i += 1) raf.stepOnce(16);

        gpu.setCursor(450, 320, true, false);
        pl.setCursor(450, 320, true, false);
        for (let i = 0; i < 3; i += 1) raf.stepOnce(16);

        // Sudden reversal back toward (150, 140)
        glMock.draws.length = 0;
        gpu.setCursor(150, 140, true, false);
        pl.setCursor(150, 140, true, false);

        const gpuTrace: Array<[number, number, number]> = [];
        const plTrace: Array<[number, number, number]> = [];
        let steps = 0;
        while (raf.stepOnce(16) && steps < 180) {
          steps += 1;
          const g = [...glMock.draws].reverse().find((d) => d.isGlass);
          const p = [...glMock.draws].reverse().find((d) => d.isPL);
          if (g?.lightPos && g.intensity !== null) {
            gpuTrace.push([g.lightPos[0], g.lightPos[1], g.intensity]);
          }
          if (p?.lightPos && p.intensity !== null) {
            plTrace.push([p.lightPos[0], p.lightPos[1], p.intensity]);
          }
          glMock.draws.length = 0;
        }

        expect(gpuTrace.length).toBeGreaterThan(5);
        expect(gpuTrace.length).toBe(plTrace.length);
        for (let i = 0; i < gpuTrace.length; i += 1) {
          expect(gpuTrace[i][0]).toBeCloseTo(plTrace[i][0], 10);
          expect(gpuTrace[i][1]).toBeCloseTo(plTrace[i][1], 10);
          expect(gpuTrace[i][2]).toBeCloseTo(plTrace[i][2], 10);
        }
        // Both Tier-1 GpuGlassCompositor and Tier-2 GlassPointLightEngine must compile the exact SSOT evalLPanelSdf
        const glassFrag = glMock.fragmentShaders.find((s) => s.includes('uTexInterior'));
        const plFrag = glMock.fragmentShaders.find((s) => s.includes('uRenderRole'));
        expect(glassFrag).toBeDefined();
        expect(plFrag).toBeDefined();
        expect(glassFrag).toContain(GLSL_EVAL_LPANEL_SDF);
        expect(plFrag).toContain(GLSL_EVAL_LPANEL_SDF);
        // Strict 0 FPS convergence sleep on BOTH engines
        expect(gpu.getStats().running).toBe(false);
        expect(pl.getStats().active).toBe(false);
        expect(raf.pendingCount()).toBe(0);
      } finally {
        gpu.dispose();
        pl.dispose();
        glMock.restore();
      }

      // Direct DampedCursorController clock epoch jump & non-finite leave edge cases
      const damper = new DampedCursorController();
      damper.markLoopStart(1000);
      // Epoch jump > 1000ms falls back safely to defaultFrameMs (16ms)
      expect(damper.advanceClock(999_999).frameElapsedMs).toBe(16);
      // Non-finite coords with insideViewport=false cleanly begins fade-out without NaN poisoning
      damper.setCursor(300, 200, true, true);
      expect(damper.setCursor(Number.NaN, Number.POSITIVE_INFINITY, false, false)).toEqual({
        accepted: true,
        targetChanged: true,
      });
      expect(damper.x).toBe(300);
      expect(damper.y).toBe(200);
      expect(damper.targetEnvelope).toBe(0);
    });
  });

  // ===========================================================================
  // 3. SmoothHeight Custom shouldSuppress, Mid-Flight Retarget & Overflow Restoration
  // ===========================================================================
  describe('SmoothHeight adversarial suppression, width-bypass & overflow restoration', () => {
    it('enforces custom shouldSuppress during mid-flight retarget & chained finish, restores original overflow !important, and cancels on width change or motionTier off', () => {
      const origWinRO = window.ResizeObserver;
      const origGlobalRO = globalThis.ResizeObserver;
      const origAnimate = Element.prototype.animate;
      const origHtmlAnimate = HTMLElement.prototype.animate;

      const roList: Array<{ cb: ResizeObserverCallback; targets: Set<Element> }> = [];
      const animations: Array<{
        cancel: ReturnType<typeof vi.fn>;
        onfinish: (() => void) | null;
        oncancel: (() => void) | null;
      }> = [];

      class FakeRO {
        private rec: { cb: ResizeObserverCallback; targets: Set<Element> };
        constructor(cb: ResizeObserverCallback) {
          this.rec = { cb, targets: new Set() };
          roList.push(this.rec);
        }
        observe(el: Element) {
          this.rec.targets.add(el);
        }
        unobserve(el: Element) {
          this.rec.targets.delete(el);
        }
        disconnect() {
          this.rec.targets.clear();
        }
      }

      const fireResize = (el: HTMLElement, width: number, height: number) => {
        mockBox(el, { left: 0, top: 0, width, height });
        const entry = {
          target: el,
          borderBoxSize: [{ inlineSize: width, blockSize: height }],
          contentRect: { width, height, top: 0, left: 0, right: width, bottom: height, x: 0, y: 0 },
        } as unknown as ResizeObserverEntry;
        for (const r of Array.from(roList)) {
          if (r.targets.has(el)) r.cb([entry], {} as ResizeObserver);
        }
      };

      const fakeAnimate = vi.fn(() => {
        const anim = {
          playState: 'running',
          cancel: vi.fn(),
          finish: vi.fn(),
          onfinish: null as (() => void) | null,
          oncancel: null as (() => void) | null,
          finished: Promise.resolve(),
        };
        animations.push(anim);
        return anim as unknown as Animation;
      });

      window.ResizeObserver = FakeRO as unknown as typeof ResizeObserver;
      globalThis.ResizeObserver = FakeRO as unknown as typeof ResizeObserver;
      Element.prototype.animate = fakeAnimate as typeof Element.prototype.animate;
      if (Object.prototype.hasOwnProperty.call(HTMLElement.prototype, 'animate')) {
        HTMLElement.prototype.animate = fakeAnimate as typeof HTMLElement.prototype.animate;
      }

      try {
        const el = document.createElement('div');
        el.style.setProperty('overflow', 'hidden', 'important');
        mockBox(el, { left: 0, top: 0, width: 320, height: 100 });
        document.body.appendChild(el);

        let suppress = false;
        const states: boolean[] = [];
        const handle = attachSmoothHeight(el, {
          clipMode: 'overflow-clip',
          shouldSuppress: () => suppress,
          onAnimationStateChange: (a) => states.push(a),
        });

        // 1. Start animation -> overflow temporarily becomes clip !important
        fireResize(el, 320, 200);
        expect(handle.isAnimating()).toBe(true);
        expect(el.style.getPropertyValue('overflow')).toBe('clip');
        expect(el.style.getPropertyPriority('overflow')).toBe('important');
        expect(states).toEqual([true]);

        // 2. Flip shouldSuppress=true BEFORE finish with changed settled height (260px) ->
        //    MUST NOT chain-retarget; must settle and restore original `overflow: hidden !important`!
        suppress = true;
        mockBox(el, { left: 0, top: 0, width: 320, height: 260 });
        animations[0].onfinish?.();
        expect(handle.isAnimating()).toBe(false);
        expect(animations).toHaveLength(1);
        expect(el.style.getPropertyValue('overflow')).toBe('hidden');
        expect(el.style.getPropertyPriority('overflow')).toBe('important');
        expect(states).toEqual([true, false]);

        // 3. Re-enable & start animation -> mid-flight input while shouldSuppress flips true cancels cleanly
        //    AND clears the pending Frame-0 height override so no stale startH can leak to later ResizeObserver ticks!
        suppress = false;
        fireResize(el, 320, 340);
        expect(handle.isAnimating()).toBe(true);
        suppress = true;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        raf.flushAll();
        expect(handle.isAnimating()).toBe(false);
        expect(consumeSmoothHeightFrame0StartHeight(el, 340)).toBeNull();
        expect(el.style.getPropertyValue('overflow')).toBe('hidden');
        expect(el.style.getPropertyPriority('overflow')).toBe('important');

        // 4. Width change mid-animation immediately cancels for 0ms 1:1 tracking
        suppress = false;
        fireResize(el, 320, 420);
        expect(handle.isAnimating()).toBe(true);
        fireResize(el, 480, 420);
        expect(handle.isAnimating()).toBe(false);
        expect(el.hasAttribute('data-apogee-smooth-height')).toBe(false);

        // 5. setMotionTier('reduced') cancels live animation immediately
        fireResize(el, 480, 500);
        expect(handle.isAnimating()).toBe(true);
        handle.setMotionTier('reduced');
        expect(handle.isAnimating()).toBe(false);
        expect(el.style.getPropertyValue('overflow')).toBe('hidden');
        expect(el.style.getPropertyPriority('overflow')).toBe('important');

        handle.dispose();
      } finally {
        window.ResizeObserver = origWinRO;
        globalThis.ResizeObserver = origGlobalRO;
        Element.prototype.animate = origAnimate;
        HTMLElement.prototype.animate = origHtmlAnimate;
      }
    });
  });

  // ===========================================================================
  // 4. color-parse.ts Exhaustive Malformed / Boundary / Non-Aliasing Matrix
  // ===========================================================================
  describe('color-parse.ts exhaustive boundary & immutability attacks', () => {
    it('rejects all non-string, malformed, and smuggled inputs and never aliases fallback tuples', () => {
      const customFb: readonly [number, number, number] = [0.1, 0.2, 0.3];

      // Returned tuple must be a fresh copy (mutating it must never corrupt fallback)
      const out1 = parseCssColorToRgb01('invalid', customFb);
      out1[0] = 0.99;
      expect(customFb[0]).toBe(0.1);
      const out2 = parseCssColorToRgb01(undefined);
      out2[0] = 0.88;
      expect(DEFAULT_RGB01_FALLBACK[0]).toBeCloseTo(0.071, 6);

      // Valid shorthand, 8-digit hex, fractional/clamped RGB, space/slash syntax
      expect(parseCssColorToRgbChannels('  #0F8A  ')).toEqual([0, 255, 136]);
      expect(parseCssColorToRgb255('#102030ff')).toEqual([16, 32, 48]);
      expect(parseCssColorToRgbChannels('rgb(999, 12.6, 0)')).toEqual([255, 12.6, 0]);
      expect(parseCssColorToRgb255('rgb(999, 12.6, 0)')).toEqual([255, 13, 0]);
      expect(parseCssColorToRgbChannels('rgba(10 20 30 / .5)')).toEqual([10, 20, 30]);
      expect(parseCssColorToRgbChannels('rgb(10 20 30 / 100%)')).toEqual([10, 20, 30]);

      // Non-strings and malformed strings
      const invalidInputs: unknown[] = [
        null,
        undefined,
        0,
        12345,
        true,
        {},
        ['#fff'],
        Symbol('color'),
        '',
        '   ',
        '#',
        '#1',
        '#12',
        '#12345',
        '#1234567',
        '#123456789',
        '#ggg',
        'rgb()',
        'rgb(10, 20)',
        'rgb(10, 20, 30, 0.5, 1)',
        'rgb(10, 20, 30 / 0.5)',
        'rgb(10 20 30, 0.5)',
        'rgb(10 20 30 0.5)',
        'rgb(-1, 0, 0)',
        'rgb(10%, 20%, 30%)',
        'rgb(NaN, 0, 0)',
        'rgb(Infinity, 0, 0)',
        'rgba(10, 20, 30, 0.5) trailing',
        'var(--bg)',
        'oklch(0.6 0.1 200)',
      ];
      for (const bad of invalidInputs) {
        expect(parseCssColorToRgbChannels(bad), `channels(${String(bad)})`).toBeNull();
        expect(parseCssColorToRgb255(bad), `rgb255(${String(bad)})`).toBeNull();
      }
    });
  });
});
