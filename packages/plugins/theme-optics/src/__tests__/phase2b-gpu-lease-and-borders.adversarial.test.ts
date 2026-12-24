/**
 * Phase 2B Integration Adversarial Verification (theme-optics):
 * - A-4.3: Repeated Stage ON <-> OFF toggles while Console holds the shared SoftGlassEngine
 *          cleanly release GPU Glass leases, remove `#apogee-gpu-glass-canvas`, destroy GPU
 *          resources, and accumulate ZERO leaked availability callbacks.
 * - A-4.4: `plane2-reconciler` forwards host `borderLeftWidth` / `borderTopWidth` via typed
 *          `GpuGlassSurfaceDescriptor.borderLeftPx` / `borderTopPx` and stamps ZERO legacy
 *          `data-apogee-border-l` / `data-apogee-border-t` DOM attributes onto `blitCanvas`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DomEventHub,
  HOST_LOCALE_API,
  HostAdapter,
  HostLifecycleStream,
  LocalFontLoader,
  PerfGovernor,
  type PluginContext,
  type RpcClient,
} from '@apogee/kernel';
import type { ApogeeConfig, SurfaceRole, WallpaperStatus } from '@apogee/protocol';
import {
  GPU_GLASS_CANVAS_ID,
  STAGE_ELEMENT_ID,
  SoftGlassEngine,
  clearSoftGlassModuleCaches,
  getSharedSoftGlassEngine,
  getSharedSoftGlassRefCount,
  releaseSharedSoftGlassEngine,
} from '@apogee/soft-glass';
import themeOpticsPlugin from '../index';

function makeConfig(stageKind: 'aurora-ripple' | 'none'): ApogeeConfig {
  return {
    schemaVersion: 4,
    theme: {
      colorScheme: { mode: 'preset', preset: 'prism' },
      motion: 'precision',
      smoothCaret: true,
      streamingInkFade: true,
    },
    softGlass: { masterIntensity: 1.65, pureWhiteLight: false },
    typography: { preferVfCjk: true, useLocalFonts: false, monoFamily: 'Maple Mono' },
    wallpaper: {
      source: stageKind === 'aurora-ripple' ? { kind: 'aurora-ripple' } : { kind: 'none' },
      readabilityVeil: 0,
      glassVeilRelief: 0,
      pixelated: false,
      maxFps: 30,
      pauseOnBlur: false,
      pauseOnStreaming: false,
      auroraRipple: {
        frameRate: 'native',
        auroraIntensity: 0.3,
        dotWaveIntensity: 0.35,
        matrixOpacity: 0.4,
        motionSpeed: 1.0,
        edgeAurora: false,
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
    i18n: { enabled: false, locale: 'en', localizeSwarm: false },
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

function makeWallpaperStatus(): WallpaperStatus {
  return {
    workerRunning: false,
    paused: false,
    activeFps: 60,
    mediaUrl: null,
    backend: 'off',
    lastError: null,
  };
}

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
  Object.defineProperty(el, 'offsetWidth', { configurable: true, get: () => rect.width });
  Object.defineProperty(el, 'offsetHeight', { configurable: true, get: () => rect.height });
}

function setViewportSize(w: number, h: number): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: w });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: h });
  Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: w });
  Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: h });
}

function installManualRaf() {
  const origRaf = globalThis.requestAnimationFrame;
  const origCaf = globalThis.cancelAnimationFrame;
  const origWinRaf = window.requestAnimationFrame;
  const origWinCaf = window.cancelAnimationFrame;

  let nextId = 1;
  let now = 1000;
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

  return {
    flushAll(maxSteps = 40, stepMs = 16): number {
      let ran = 0;
      while (queue.size > 0 && ran < maxSteps) {
        now += stepMs;
        const entries = Array.from(queue.entries());
        queue.clear();
        for (const [, cb] of entries) cb(now);
        ran += 1;
      }
      return ran;
    },
    restore(): void {
      queue.clear();
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCaf;
      window.requestAnimationFrame = origWinRaf;
      window.cancelAnimationFrame = origWinCaf;
    },
  };
}

function installMockGpuWebGL2() {
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  let webgl2Contexts = 0;
  const livePrograms = new Set<object>();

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
        createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
      } as unknown as CanvasRenderingContext2D;
    }
    if (contextId !== 'webgl2') return null;
    webgl2Contexts += 1;
    return {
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
      createShader: vi.fn(() => ({})),
      shaderSource: vi.fn(),
      compileShader: vi.fn(),
      getShaderParameter: vi.fn(() => true),
      getShaderInfoLog: vi.fn(() => ''),
      deleteShader: vi.fn(),
      createProgram: vi.fn(() => {
        const p = {};
        livePrograms.add(p);
        return p;
      }),
      attachShader: vi.fn(),
      bindAttribLocation: vi.fn(),
      linkProgram: vi.fn(),
      getProgramParameter: vi.fn(() => true),
      getProgramInfoLog: vi.fn(() => ''),
      deleteProgram: vi.fn((p: object) => livePrograms.delete(p)),
      useProgram: vi.fn(),
      getUniformLocation: vi.fn(() => ({})),
      getAttribLocation: vi.fn(() => 0),
      uniform1i: vi.fn(),
      uniform1f: vi.fn(),
      uniform2f: vi.fn(),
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
      drawArrays: vi.fn(),
    } as unknown as WebGL2RenderingContext;
  });

  return {
    webgl2Contexts: () => webgl2Contexts,
    liveProgramCount: () => livePrograms.size,
    restore(): void {
      HTMLCanvasElement.prototype.getContext = origGetContext;
    },
  };
}

function buildPrimaryHostDom() {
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
  const shell = document.createElement('div');
  shell.className = 'flex h-screen w-screen overflow-hidden';
  mockRect(shell, { top: 0, left: 0, width: 1440, height: 900 });

  const sidebar = document.createElement('div');
  sidebar.setAttribute('data-testid', 'sidebar');
  mockRect(sidebar, { top: 0, left: 0, width: 256, height: 900 });

  const mainCol = document.createElement('div');
  mainCol.className = 'flex-1 flex flex-col min-w-0';
  mockRect(mainCol, { top: 0, left: 256, width: 1184, height: 900 });

  const topbar = document.createElement('div');
  topbar.setAttribute('data-testid', 'topbar');
  mockRect(topbar, { top: 0, left: 256, width: 1184, height: 46 });

  const mainBody = document.createElement('div');
  mainBody.className = 'flex-1 flex flex-col min-h-0 overflow-hidden';
  mockRect(mainBody, { top: 46, left: 256, width: 1184, height: 854 });

  const userBubble = document.createElement('div');
  userBubble.setAttribute('data-testid', 'user-message');
  userBubble.style.borderRadius = '16px';
  userBubble.style.borderLeftWidth = '2px';
  userBubble.style.borderTopWidth = '3px';
  userBubble.style.borderStyle = 'solid';
  mockRect(userBubble, { top: 120, left: 420, width: 460, height: 96 });
  mainBody.appendChild(userBubble);

  mainCol.append(topbar, mainBody);
  shell.append(sidebar, mainCol);
  root.appendChild(shell);
  document.body.append(stage, root);
  return { stage, root, shell, userBubble };
}

function createTestContext(
  initialCfg: ApogeeConfig,
  host: HostAdapter,
  role: SurfaceRole = 'primary'
): { ctx: PluginContext; setCfg: (next: ApogeeConfig) => void; dispose: () => void } {
  let cfg = initialCfg;
  const domHub = new DomEventHub();
  const lifecycle = new HostLifecycleStream(host, domHub, document);
  const perf = new PerfGovernor(host);
  const fontLoader = new LocalFontLoader(
    { origin: 'http://127.0.0.1:43210', token: 'test-token' },
    { doc: document, fetch: vi.fn() as unknown as typeof fetch }
  );
  const rpc = {
    buildMediaUrl: (p: string) => `http://127.0.0.1:43210${p}`,
  } as unknown as RpcClient;

  const ctx: PluginContext = {
    host,
    domHub,
    lifecycle,
    fontLoader,
    perf,
    rpc,
    surfaceRole: role,
    locale: HOST_LOCALE_API,
    getConfig: () => cfg,
    patchConfig: () => {},
    getCapabilities: () => null,
    getWallpaperStatus: () => makeWallpaperStatus(),
    getAdaptivePalette: () => null,
    getTelemetry: () => null,
    getActivePlugins: () => ['theme-optics'],
    getDiagnostics: () => host.inspectDiagnostics(role),
    onStateChange: () => {},
  };
  return {
    ctx,
    setCfg(next: ApogeeConfig) {
      cfg = next;
    },
    dispose() {
      lifecycle.dispose();
      domHub.dispose();
      perf.dispose();
      fontLoader.dispose();
    },
  };
}

describe('Phase 2B Integration: theme-optics GPU Glass Lease & Typed Border Offsets', () => {
  let raf: ReturnType<typeof installManualRaf>;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    setViewportSize(1440, 900);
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

  it('releases GpuGlassCompositor immediately on Stage OFF while Console stays open and forwards typed borderLeftPx/borderTopPx with zero data-apogee-border-l/t attributes', () => {
    const glMock = installMockGpuWebGL2();
    const { userBubble } = buildPrimaryHostDom();
    const host = new HostAdapter(document);
    vi.spyOn(host, 'collectSoftGlassTargets').mockReturnValue([
      {
        element: userBubble,
        role: 'user-bubble',
        mountMode: 'leaf-plate',
        radiusPx: 16,
        gpuGlassEligible: true,
      },
    ]);

    const ac = new AbortController();
    const consoleEngine = getSharedSoftGlassEngine(document);
    const replaceSpy = vi.spyOn(SoftGlassEngine.prototype, 'replaceGpuOwnerSurfaces');

    const cfgOn = makeConfig('aurora-ripple');
    const cfgOff = makeConfig('none');
    const { ctx, setCfg, dispose: disposeHarness } = createTestContext(cfgOn, host);
    try {
      themeOpticsPlugin.mount(ctx, ac.signal);
      raf.flushAll();

      // Stage ON: GPU Glass active, typed borderLeftPx=2 / borderTopPx=3 forwarded, zero legacy DOM attrs
      expect(consoleEngine.isGpuGlassActive()).toBe(true);
      expect(consoleEngine.getGpuGlassRefCount()).toBe(1);
      expect(document.getElementById(GPU_GLASS_CANVAS_ID)).not.toBeNull();
      expect(document.documentElement.getAttribute('data-apogee-gpu-glass-active')).toBe('1');

      const blitCanvas = userBubble.querySelector('canvas[data-apogee-gpu-glass-plate="1"]') as HTMLCanvasElement | null;
      expect(blitCanvas).not.toBeNull();
      expect(blitCanvas!.hasAttribute('data-apogee-border-l')).toBe(false);
      expect(blitCanvas!.hasAttribute('data-apogee-border-t')).toBe(false);

      const primaryCardsCalls = replaceSpy.mock.calls.filter(([owner]) => owner === 'primary-cards');
      expect(primaryCardsCalls.length).toBeGreaterThan(0);
      const lastSurfaces = primaryCardsCalls.at(-1)![1];
      expect(lastSurfaces).toHaveLength(1);
      expect(lastSurfaces[0].borderLeftPx).toBe(2);
      expect(lastSurfaces[0].borderTopPx).toBe(3);
      expect(blitCanvas!.style.left).toBe('-8px');
      expect(blitCanvas!.style.top).toBe('-9px');

      // Toggle Stage OFF -> ON -> OFF 5 times while Console keeps shared SoftGlassEngine open!
      for (let i = 0; i < 5; i += 1) {
        setCfg(cfgOff);
        themeOpticsPlugin.onConfig?.(cfgOff);
        raf.flushAll();

        expect(getSharedSoftGlassRefCount(document)).toBe(1);
        expect(consoleEngine.isDisposed()).toBe(false);
        expect(consoleEngine.isGpuGlassActive()).toBe(false);
        expect(consoleEngine.getGpuGlassRefCount()).toBe(0);
        expect(consoleEngine.getGpuGlassStats()).toBeNull();
        expect(document.getElementById(GPU_GLASS_CANVAS_ID)).toBeNull();
        expect(document.documentElement.hasAttribute('data-apogee-gpu-glass-active')).toBe(false);
        expect(glMock.liveProgramCount()).toBe(0);

        setCfg(cfgOn);
        themeOpticsPlugin.onConfig?.(cfgOn);
        raf.flushAll();

        expect(getSharedSoftGlassRefCount(document)).toBe(2);
        expect(consoleEngine.isGpuGlassActive()).toBe(true);
        expect(consoleEngine.getGpuGlassRefCount()).toBe(1);
        expect(document.getElementById(GPU_GLASS_CANVAS_ID)).not.toBeNull();
      }

      // Abort plugin -> GPU lease released cleanly while Console's shared engine remains intact
      ac.abort();
      expect(getSharedSoftGlassRefCount(document)).toBe(1);
      expect(consoleEngine.isDisposed()).toBe(false);
      expect(consoleEngine.isGpuGlassActive()).toBe(false);
      expect(consoleEngine.getGpuGlassRefCount()).toBe(0);
      expect(document.getElementById(GPU_GLASS_CANVAS_ID)).toBeNull();
      expect(glMock.liveProgramCount()).toBe(0);
    } finally {
      ac.abort();
      disposeHarness();
      releaseSharedSoftGlassEngine(document);
      glMock.restore();
    }
  });
});
