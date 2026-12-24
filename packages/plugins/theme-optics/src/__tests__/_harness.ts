import { vi } from 'vitest';
import {
  DomEventHub,
  HOST_LOCALE_API,
  HostAdapter,
  HostLifecycleStream,
  HostPointerHub,
  LocalFontLoader,
  PerfGovernor,
  type PluginContext,
  type RpcClient,
} from '@apogee/kernel';
import type {
  AdaptivePalette,
  ApogeeConfig,
  DaemonCapabilities,
  SurfaceRole,
  WallpaperStatus,
} from '@apogee/protocol';

export interface RectLike {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface ConfigOverrides {
  theme?: Partial<ApogeeConfig['theme']>;
  softGlass?: Partial<ApogeeConfig['softGlass']>;
  typography?: Partial<ApogeeConfig['typography']>;
  wallpaper?: Partial<ApogeeConfig['wallpaper']>;
  i18n?: Partial<ApogeeConfig['i18n']>;
}

export function makeDefaultConfig(
  overrides?: ConfigOverrides,
  defaultSource: ApogeeConfig['wallpaper']['source'] = { kind: 'aurora-ripple' }
): ApogeeConfig {
  return {
    schemaVersion: 4,
    theme: {
      colorScheme: {
        mode: 'preset',
        preset: 'prism',
      },
      motion: 'precision',
      smoothCaret: true,
      streamingInkFade: true,
      ...overrides?.theme,
    },
    softGlass: {
      masterIntensity: 1.65,
      pureWhiteLight: false,
      ...overrides?.softGlass,
    },
    typography: {
      preferVfCjk: true,
      useLocalFonts: false,
      monoFamily: 'Maple Mono',
      ...overrides?.typography,
    },
    wallpaper: {
      source: defaultSource,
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
      ...overrides?.wallpaper,
    },
    mascot: {
      enabled: false,
      variant: 'deepy',
      stackable: true,
      pauseOnStreaming: true,
    },
    i18n: {
      enabled: false,
      locale: 'en',
      localizeSwarm: false,
      ...overrides?.i18n,
    },
    telemetry: {
      enabled: true,
      showHomeDashboard: true,
      showQuotaBar: true,
    },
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

export function makeAdaptivePalette(): AdaptivePalette {
  return {
    dark: {
      zoneA: '#111319',
      zoneB: '#1b1e28',
      elevated: '#232836',
      ink: '#eef1f6',
      inkMuted: '#9aa3b5',
      accent: '#7aa2ff',
      onAccent: '#090a0d',
      accentSoft: 'rgba(122, 162, 255, 0.16)',
      hairline: 'rgba(255, 255, 255, 0.08)',
      hairlineStrong: 'rgba(255, 255, 255, 0.15)',
      gradientStart: '#7aa2ff',
      gradientEnd: '#a48bff',
      success: '#42d98e',
      warning: '#f5b041',
      error: '#f87171',
      link: '#7aa7ff',
      codeForeground: '#cfd9f0',
      uiGradientStops: ['#ff9574', '#e3bc35', '#6ddb8e', '#00d4c2', '#00cce9', '#5ab7ff'],
    },
    light: {
      zoneA: '#f8f9fc',
      zoneB: '#eceff6',
      elevated: '#ffffff',
      ink: '#141923',
      inkMuted: '#586274',
      accent: '#2b59e6',
      onAccent: '#ffffff',
      accentSoft: 'rgba(43, 89, 230, 0.12)',
      hairline: 'rgba(15, 23, 42, 0.09)',
      hairlineStrong: 'rgba(15, 23, 42, 0.16)',
      gradientStart: '#2b59e6',
      gradientEnd: '#5a7df0',
      success: '#169c5b',
      warning: '#b45309',
      error: '#dc2626',
      link: '#2563eb',
      codeForeground: '#243b6b',
      uiGradientStops: ['#c7492b', '#a87c00', '#1d8a4d', '#007d85', '#0072a8', '#2b59e6'],
    },
    lightStops: ['#ff9574', '#e3bc35', '#6ddb8e', '#00d4c2', '#00cce9', '#5ab7ff'],
    isMonochrome: false,
  };
}

export function makeWallpaperStatus(overrides?: Partial<WallpaperStatus>): WallpaperStatus {
  return {
    workerRunning: false,
    paused: false,
    activeFps: 60,
    mediaUrl: null,
    backend: 'off',
    lastError: null,
    ...overrides,
  };
}

export function mockRect(
  el: HTMLElement,
  rect: RectLike,
  options?: { setOffsetSize?: boolean }
): void {
  const setOffset = options?.setOffsetSize !== false;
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
  if (setOffset) {
    Object.defineProperty(el, 'offsetWidth', { configurable: true, get: () => rect.width });
    Object.defineProperty(el, 'offsetHeight', { configurable: true, get: () => rect.height });
  }
}

export function setViewportSize(width: number, height: number, dpr?: number): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
  Object.defineProperty(document.documentElement, 'clientWidth', {
    configurable: true,
    value: width,
  });
  Object.defineProperty(document.documentElement, 'clientHeight', {
    configurable: true,
    value: height,
  });
  if (dpr !== undefined) {
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: dpr });
  }
}

export interface RafController {
  readonly pendingCount: () => number;
  readonly now: () => number;
  flushNext(nowMs?: number): number;
  flushAll(maxSteps?: number, stepMs?: number): number;
  restore(): void;
}

export function installManualRaf(
  initialNow = 100,
  defaultStepMs = 16,
  defaultMaxSteps = 20
): RafController {
  const origRaf = globalThis.requestAnimationFrame;
  const origCaf = globalThis.cancelAnimationFrame;

  let nextId = 1;
  let now = initialNow;
  const callbacks = new Map<number, FrameRequestCallback>();

  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    const id = nextId++;
    callbacks.set(id, cb);
    return id;
  }) as typeof requestAnimationFrame;

  globalThis.cancelAnimationFrame = ((id: number) => {
    callbacks.delete(id);
  }) as typeof cancelAnimationFrame;

  const flushNext = (nowMs?: number): number => {
    if (callbacks.size === 0) return 0;
    now = nowMs ?? now + defaultStepMs;
    const batch = Array.from(callbacks.entries());
    callbacks.clear();
    for (const [, cb] of batch) {
      cb(now);
    }
    return batch.length;
  };

  return {
    pendingCount: () => callbacks.size,
    now: () => now,
    flushNext,
    flushAll(maxSteps = defaultMaxSteps, stepMs = defaultStepMs): number {
      let total = 0;
      for (let i = 0; i < maxSteps && callbacks.size > 0; i += 1) {
        total += flushNext(now + stepMs);
      }
      return total;
    },
    restore() {
      callbacks.clear();
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCaf;
    },
  };
}

export async function flushMicrotasks(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

export function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

export function installMockCanvasContexts(): () => void {
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
  const glByCanvas = new WeakMap<HTMLCanvasElement, WebGL2RenderingContext>();
  const ctx2dByCanvas = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();
  let dataUrlSeq = 0;

  const makeGrad = () => ({ addColorStop: vi.fn() });

  HTMLCanvasElement.prototype.getContext = vi.fn(function (
    this: HTMLCanvasElement,
    type: string
  ) {
    if (type === 'webgl2') {
      const existing = glByCanvas.get(this);
      if (existing) return existing;
      const gl = {
        canvas: this,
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
        MAX_TEXTURE_SIZE: 0x0d33,
        createShader: vi.fn(() => ({} as WebGLShader)),
        shaderSource: vi.fn(),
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
        createTexture: vi.fn(() => ({} as WebGLTexture)),
        bindTexture: vi.fn(),
        texParameteri: vi.fn(),
        texImage2D: vi.fn(),
        deleteTexture: vi.fn(),
        pixelStorei: vi.fn(),
        activeTexture: vi.fn(),
        getUniformLocation: vi.fn(() => ({} as WebGLUniformLocation)),
        useProgram: vi.fn(),
        enable: vi.fn(),
        disable: vi.fn(),
        viewport: vi.fn(),
        scissor: vi.fn(),
        clearColor: vi.fn(),
        clear: vi.fn(),
        blendFunc: vi.fn(),
        blendFuncSeparate: vi.fn(),
        getParameter: vi.fn((p: number) => (p === 0x0d33 ? 4096 : 16)),
        uniform1i: vi.fn(),
        uniform1f: vi.fn(),
        uniform2f: vi.fn(),
        uniform4f: vi.fn(),
        uniform4fv: vi.fn(),
        uniform1fv: vi.fn(),
        drawArrays: vi.fn(),
        getExtension: vi.fn(() => ({ loseContext: vi.fn() })),
      } as unknown as WebGL2RenderingContext;
      glByCanvas.set(this, gl);
      return gl;
    }
    if (type === '2d') {
      if (glByCanvas.has(this)) return null;
      const existing = ctx2dByCanvas.get(this);
      if (existing) return existing;
      const ctx2d = {
        canvas: this,
        globalAlpha: 1,
        globalCompositeOperation: 'source-over',
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        save: vi.fn(),
        restore: vi.fn(),
        setTransform: vi.fn(),
        translate: vi.fn(),
        scale: vi.fn(),
        beginPath: vi.fn(),
        closePath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        arc: vi.fn(),
        rect: vi.fn(),
        clip: vi.fn(),
        fill: vi.fn(),
        stroke: vi.fn(),
        clearRect: vi.fn(),
        fillRect: vi.fn(),
        fillText: vi.fn(),
        drawImage: vi.fn(),
        createLinearGradient: vi.fn(makeGrad),
        createRadialGradient: vi.fn(makeGrad),
        createImageData: vi.fn((w: number, h: number) => ({
          width: w,
          height: h,
          data: new Uint8ClampedArray(Math.max(0, w) * Math.max(0, h) * 4),
        })),
        putImageData: vi.fn(),
        getImageData: vi.fn(() => {
          throw new Error('getImageData is strictly forbidden on renderer main thread');
        }),
      } as unknown as CanvasRenderingContext2D;
      ctx2dByCanvas.set(this, ctx2d);
      return ctx2d;
    }
    return null;
  }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

  HTMLCanvasElement.prototype.toDataURL = vi.fn(() => {
    dataUrlSeq += 1;
    return `data:image/png;base64,${btoa(`mock-glass-${dataUrlSeq}`)}`;
  }) as unknown as typeof HTMLCanvasElement.prototype.toDataURL;

  return () => {
    HTMLCanvasElement.prototype.getContext = origGetContext;
    HTMLCanvasElement.prototype.toDataURL = origToDataURL;
  };
}

export interface ThemeOpticsHarnessOptions {
  config?: ApogeeConfig;
  adaptive?: AdaptivePalette | null;
  adaptivePalette?: AdaptivePalette | null;
  status?: WallpaperStatus;
  wallpaperStatus?: WallpaperStatus;
  surfaceRole?: SurfaceRole;
  capabilities?: DaemonCapabilities | null;
  sameOriginFrames?: Document[];
  pointer?: HostPointerHub;
  withPointer?: boolean;
  withLocale?: boolean;
  activePlugins?: import('@apogee/protocol').PluginId[];
}

export interface ThemeOpticsHarness {
  readonly ctx: PluginContext;
  readonly host: HostAdapter;
  readonly domHub: DomEventHub;
  readonly lifecycle: HostLifecycleStream;
  readonly perf: PerfGovernor;
  readonly fontLoader: LocalFontLoader;
  readonly pointer: HostPointerHub | undefined;
  readonly patchConfig: ReturnType<typeof vi.fn>;
  setConfig(next: ApogeeConfig): void;
  setAdaptive(next: AdaptivePalette | null): void;
  setWallpaperStatus(next: WallpaperStatus): void;
  setCapabilities(next: DaemonCapabilities | null): void;
  emitStateChange(): void;
  dispose(): void;
}

export function createThemeOpticsHarness(
  options?: ThemeOpticsHarnessOptions
): ThemeOpticsHarness {
  let config = options?.config ?? makeDefaultConfig();
  let adaptive: AdaptivePalette | null =
    options?.adaptive ?? options?.adaptivePalette ?? null;
  let status = options?.status ?? options?.wallpaperStatus ?? makeWallpaperStatus();
  let capabilities: DaemonCapabilities | null = options?.capabilities ?? null;
  const surfaceRole: SurfaceRole = options?.surfaceRole ?? 'primary';

  const host = new HostAdapter(document);
  if (options?.sameOriginFrames) {
    vi.spyOn(host, 'discoverSameOriginFrames').mockReturnValue(options.sameOriginFrames);
  }
  const domHub = new DomEventHub();
  const lifecycle = new HostLifecycleStream(host, domHub, document);
  const perf = new PerfGovernor(host, { pollStreaming: surfaceRole !== 'sub-panel' });
  const ownedPointer = !options?.pointer && options?.withPointer ? new HostPointerHub(document) : undefined;
  const pointer = options?.pointer ?? ownedPointer;
  const fontLoader = new LocalFontLoader(
    { origin: 'http://127.0.0.1:43210', token: 'test-token' },
    { doc: document, fetch: vi.fn() as unknown as typeof fetch }
  );
  const rpc = {
    buildMediaUrl: (p: string) => `http://127.0.0.1:43210${p}`,
  } as unknown as RpcClient;
  const patchConfig = vi.fn();
  const stateListeners = new Set<() => void>();

  const ctx: PluginContext = {
    host,
    domHub,
    lifecycle,
    fontLoader,
    perf,
    rpc,
    surfaceRole,
    ...(options?.withLocale ? { locale: HOST_LOCALE_API } : {}),
    ...(pointer ? { pointer } : {}),
    getConfig: () => config,
    patchConfig,
    getCapabilities: () => capabilities,
    getWallpaperStatus: () => status,
    getAdaptivePalette: () => adaptive,
    getTelemetry: () => null,
    getActivePlugins: () => options?.activePlugins ?? ['theme-optics'],
    getDiagnostics: () => host.inspectDiagnostics(surfaceRole),
    onStateChange: (fn, signal) => {
      stateListeners.add(fn);
      signal.addEventListener('abort', () => stateListeners.delete(fn), { once: true });
    },
  };

  return {
    ctx,
    host,
    domHub,
    lifecycle,
    perf,
    fontLoader,
    pointer,
    patchConfig,
    setConfig(next) {
      config = next;
    },
    setAdaptive(next) {
      adaptive = next;
    },
    setWallpaperStatus(next) {
      status = next;
    },
    setCapabilities(next) {
      capabilities = next;
    },
    emitStateChange() {
      for (const fn of Array.from(stateListeners)) fn();
    },
    dispose() {
      stateListeners.clear();
      ownedPointer?.dispose();
      lifecycle.dispose();
      domHub.dispose();
      perf.dispose();
      fontLoader.dispose();
    },
  };
}
