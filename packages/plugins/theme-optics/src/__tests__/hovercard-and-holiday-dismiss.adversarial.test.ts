import fs from 'node:fs';
import path from 'node:path';
import { transform as lightningTransform } from 'lightningcss';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DomEventHub,
  HostAdapter,
  LocalFontLoader,
  PerfGovernor,
  type PluginContext,
  type RpcClient,
} from '@apogee/kernel';
import type { ApogeeConfig, SurfaceRole, WallpaperStatus } from '@apogee/protocol';
import {
  SoftGlassEngine,
  clearSoftGlassModuleCaches,
  getSharedSoftGlassEngine,
  getSharedSoftGlassRefCount,
  releaseSharedSoftGlassEngine,
} from '@apogee/soft-glass';
import themeOpticsPlugin from '../index';

const REAL_THEME_CSS = fs.readFileSync(path.resolve(import.meta.dirname, '../theme.css'), 'utf8');

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function makeDefaultConfig(overrides?: {
  theme?: Partial<ApogeeConfig['theme']>;
  softGlass?: Partial<ApogeeConfig['softGlass']>;
  typography?: Partial<ApogeeConfig['typography']>;
  wallpaper?: Partial<ApogeeConfig['wallpaper']>;
}): ApogeeConfig {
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
      source: { kind: 'aurora-ripple' },
      readabilityVeil: 0,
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

function setViewportSize(width: number, height: number): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
  Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: width });
  Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: height });
}

interface RafController {
  readonly pendingCount: () => number;
  flushNext(nowMs?: number): number;
  flushAll(maxSteps?: number, stepMs?: number): number;
  restore(): void;
}

function installManualRaf(): RafController {
  const origRaf = globalThis.requestAnimationFrame;
  const origCaf = globalThis.cancelAnimationFrame;

  let nextId = 1;
  let now = 100;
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
    now = nowMs ?? now + 16;
    const batch = Array.from(callbacks.entries());
    callbacks.clear();
    for (const [, cb] of batch) {
      cb(now);
    }
    return batch.length;
  };

  return {
    pendingCount: () => callbacks.size,
    flushNext,
    flushAll: (maxSteps = 12, stepMs = 16) => {
      let total = 0;
      for (let i = 0; i < maxSteps && callbacks.size > 0; i += 1) {
        total += flushNext(now + stepMs);
      }
      return total;
    },
    restore: () => {
      callbacks.clear();
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCaf;
    },
  };
}

function installMockCanvasContexts(): () => void {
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

function createHarness(options?: { config?: ApogeeConfig; surfaceRole?: SurfaceRole }) {
  let config = options?.config ?? makeDefaultConfig();
  const host = new HostAdapter(document);
  const domHub = new DomEventHub();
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
    fontLoader,
    perf,
    rpc,
    surfaceRole: options?.surfaceRole ?? 'primary',
    getConfig: () => config,
    patchConfig: () => {},
    getCapabilities: () => null,
    getWallpaperStatus: () => makeWallpaperStatus(),
    getAdaptivePalette: () => null,
    getTelemetry: () => null,
    getActivePlugins: () => ['theme-optics'],
    getDiagnostics: () => host.inspectDiagnostics(options?.surfaceRole ?? 'primary'),
    onStateChange: () => {},
  };

  return {
    ctx,
    host,
    domHub,
    perf,
    setConfig(next: ApogeeConfig) {
      config = next;
    },
    dispose() {
      domHub.dispose();
      perf.dispose();
      fontLoader.dispose();
    },
  };
}

function buildComposerDom(options?: {
  id?: string;
  withCard?: boolean;
  withDismissButton?: boolean;
  rect?: { top: number; left: number; width: number; height: number };
}) {
  const outer = document.createElement('div');
  if (options?.id) outer.id = options.id;
  outer.className = 'surface-composer relative flex flex-col p-px rounded-2xl bg-card-border';
  mockRect(outer, options?.rect ?? { top: 820, left: 420, width: 880, height: 84 });

  const snowOverlay = document.createElement('div');
  snowOverlay.setAttribute('data-testid', 'holiday-snow-overlay');
  snowOverlay.className = 'pointer-events-none absolute inset-0 z-[2]';
  const snowCanvas = document.createElement('canvas');
  snowCanvas.setAttribute('aria-hidden', 'true');
  const ridgeHit = document.createElement('div');
  ridgeHit.setAttribute('data-testid', 'holiday-snow-ridge-hit');
  snowOverlay.append(snowCanvas, ridgeHit);

  let dismissButton: HTMLButtonElement | null = null;
  if (options?.withDismissButton !== false) {
    dismissButton = document.createElement('button');
    dismissButton.type = 'button';
    dismissButton.setAttribute('data-testid', 'holiday-frost-dismiss-button');
    dismissButton.setAttribute('aria-label', '隐藏季节性点缀');
    dismissButton.className = 'absolute z-[3] can-hover:pointer-events-none can-hover:opacity-0';
    dismissButton.style.opacity = '0';
    dismissButton.appendChild(document.createElementNS('http://www.w3.org/2000/svg', 'svg'));
    snowOverlay.appendChild(dismissButton);
  }
  outer.appendChild(snowOverlay);

  let card: HTMLDivElement | null = null;
  let frostOverlay: HTMLDivElement | null = null;
  const actionButtons: HTMLButtonElement[] = [];

  if (options?.withCard !== false) {
    card = document.createElement('div');
    card.className = 'surface-composer-card';
    card.style.borderRadius = '20px';
    mockRect(card, options?.rect ?? { top: 820, left: 420, width: 880, height: 84 });

    frostOverlay = document.createElement('div');
    frostOverlay.setAttribute('data-testid', 'holiday-frost-overlay');
    card.appendChild(frostOverlay);

    for (const label of ['Attach', 'Model', 'Send']) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('aria-label', label);
      btn.textContent = label;
      actionButtons.push(btn);
      card.appendChild(btn);
    }
    outer.appendChild(card);
  }

  return { outer, card, snowOverlay, snowCanvas, ridgeHit, dismissButton, frostOverlay, actionButtons };
}

function mountBaseWorkbench(options?: { withDismissButton?: boolean }) {
  const shell = document.createElement('div');
  shell.className = 'agy-shell';

  const insetShell = document.createElement('div');
  insetShell.className = 'agy-inset-shell';
  insetShell.style.setProperty('--card-radius', '12px');

  const sidebarNav = document.createElement('div');
  sidebarNav.setAttribute('role', 'navigation');
  sidebarNav.className = 'bg-sidebar';
  mockRect(sidebarNav, { top: 0, left: 0, width: 280, height: 960 });

  const sheet = document.createElement('div');
  sheet.className = 'agy-sheet';
  mockRect(sheet, { top: 0, left: 281, width: 1319, height: 960 });

  const header = document.createElement('div');
  header.setAttribute('data-main-content-header', 'true');
  mockRect(header, { top: 0, left: 281, width: 1319, height: 46 });

  const mainBody = document.createElement('div');
  mainBody.setAttribute('data-main-content-body', 'true');
  mockRect(mainBody, { top: 46, left: 281, width: 1319, height: 914 });

  const convView = document.createElement('div');
  convView.setAttribute('data-testid', 'conversation-view');
  const autoScroll = document.createElement('div');
  autoScroll.setAttribute('data-testid', 'autoscroll-viewport');
  convView.appendChild(autoScroll);

  const composer = buildComposerDom({
    id: 'antigravity.agentSidePanelInputBox',
    withDismissButton: options?.withDismissButton ?? true,
  });

  mainBody.append(convView, composer.outer);
  sheet.append(header, mainBody);
  insetShell.append(sidebarNav, sheet);
  shell.appendChild(insetShell);
  document.body.appendChild(shell);

  return { shell, insetShell, sidebarNav, sheet, header, mainBody, convView, autoScroll, composer };
}

function buildRunningItemsHoverCard(options?: {
  radius?: string;
  side?: string;
  open?: boolean;
  starting?: boolean;
  ending?: boolean;
  overflowClass?: string;
  rect?: { top: number; left: number; width: number; height: number };
}) {
  const positioner = document.createElement('div');
  positioner.setAttribute('role', 'presentation');
  const side = options?.side ?? 'top';
  positioner.setAttribute('data-side', side);
  if (options?.open !== false) positioner.setAttribute('data-open', '');
  positioner.style.position = 'fixed';
  positioner.style.transform = 'translate3d(100px, 200px, 0px)';

  const popup = document.createElement('div');
  popup.setAttribute('role', 'dialog');
  popup.setAttribute('data-hover-card-popup', '');
  popup.setAttribute('data-side', side);
  if (options?.open !== false) popup.setAttribute('data-open', '');
  if (options?.starting) popup.setAttribute('data-starting-style', '');
  if (options?.ending) popup.setAttribute('data-ending-style', '');
  popup.className = [
    'agy-overlay surface-glass bg-card text-foreground border flex flex-col gap-1.5 w-72 outline-none',
    'animate-slideIn p-2.5 rounded-xl !p-0 !gap-0 !w-80 max-w-[90vw]',
    'max-h-[min(15rem,calc(var(--available-height,15rem)-8px))] no-focus-ring',
    options?.overflowClass ?? 'overflow-y-auto',
  ]
    .filter(Boolean)
    .join(' ');
  if (options?.radius !== undefined) {
    popup.style.borderRadius = options.radius;
  }
  mockRect(popup, options?.rect ?? { top: 200, left: 100, width: 320, height: 220 });

  const runningCard = document.createElement('div');
  runningCard.setAttribute('data-testid', 'running-items-card');
  const divider = document.createElement('div');
  divider.className = 'divide-y divide-border';
  const subagents = document.createElement('div');
  subagents.setAttribute('data-testid', 'running-items-subagents');
  subagents.className = 'p-1';
  subagents.textContent = '2 subagents running';
  const tasks = document.createElement('div');
  tasks.setAttribute('data-testid', 'running-items-tasks');
  tasks.className = 'p-1';
  tasks.textContent = '1 task running';
  divider.append(subagents, tasks);
  runningCard.appendChild(divider);
  popup.appendChild(runningCard);

  positioner.appendChild(popup);
  return { positioner, popup, runningCard };
}

function getOwnLeafPlate(hostEl: HTMLElement): HTMLElement | null {
  return hostEl.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
}

function assertZeroNestedGlass(): void {
  const allAttached = Array.from(
    document.querySelectorAll<HTMLElement>('[data-apogee-glass-attached="1"]')
  );
  for (const el of allAttached) {
    let cur = el.parentElement;
    while (cur) {
      expect(cur.getAttribute('data-apogee-glass-attached')).toBeNull();
      cur = cur.parentElement;
    }
  }
}

function collectAllApogeeAttributes(): Array<{ tag: string; attr: string; value: string }> {
  const found: Array<{ tag: string; attr: string; value: string }> = [];
  const all: Element[] = [document.documentElement, ...Array.from(document.querySelectorAll('*'))];
  for (const el of all) {
    for (const attr of Array.from(el.attributes)) {
      if (attr.name.startsWith('data-apogee-')) {
        found.push({ tag: el.tagName, attr: attr.name, value: attr.value });
      }
    }
  }
  return found;
}

async function flushMicrotasks(turns = 4): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

describe('theme-optics hover-card popovers & holiday dismiss button (adversarial black-box)', () => {
  const activeControllers: AbortController[] = [];
  const activeHarnesses: Array<ReturnType<typeof createHarness>> = [];
  let raf: RafController | null = null;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    document.documentElement.removeAttribute('style');
    document.documentElement.className = '';
    for (const attr of Array.from(document.documentElement.attributes)) {
      if (attr.name.startsWith('data-apogee-')) {
        document.documentElement.removeAttribute(attr.name);
      }
    }
    setViewportSize(1600, 960);
    raf = installManualRaf();
  });

  afterEach(() => {
    for (const ac of activeControllers.splice(0)) {
      ac.abort();
    }
    for (const h of activeHarnesses.splice(0)) {
      h.dispose();
    }
    while (getSharedSoftGlassRefCount(document) > 0) {
      releaseSharedSoftGlassEngine(document);
    }
    clearSoftGlassModuleCaches();
    vi.useRealTimers();
    raf?.restore();
    raf = null;
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  function trackAc(): AbortController {
    const ac = new AbortController();
    activeControllers.push(ac);
    return ac;
  }

  function trackHarness(opts?: Parameters<typeof createHarness>[0]) {
    const h = createHarness(opts);
    activeHarnesses.push(h);
    return h;
  }

  describe('1. Hover card attachment, microtask pre-paint mount, local point-light & scroll-body', () => {
    it('synchronously mounts leaf-plate, sg-point-light-local, popup fade, and data-apogee-glass-scroll-body="1" in portal microtask (0ms flash), and stays stable across re-syncs', async () => {
      const restoreCanvas = installMockCanvasContexts();
      try {
        mountBaseWorkbench();

        const portal = document.createElement('div');
        portal.setAttribute('data-base-ui-portal', '');
        document.body.appendChild(portal);

        const h = trackHarness({ config: makeDefaultConfig() });
        const ac = trackAc();
        themeOpticsPlugin.mount(h.ctx, ac.signal);
        raf!.flushAll();

        // Dynamically insert running subagents/tasks hover card into portal
        const card = buildRunningItemsHoverCard({
          side: 'top',
          open: true,
          starting: true,
          overflowClass: 'overflow-y-auto',
          rect: { top: 200, left: 100, width: 320, height: 220 },
        });
        portal.appendChild(card.positioner);

        // Flush microtasks ONLY (ZERO rAF flushed!) -> synchronous pre-first-paint mount!
        await flushMicrotasks();

        expect(card.popup.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        expect(card.popup.getAttribute('data-apogee-glass-role')).toBe('popover');

        const plate = getOwnLeafPlate(card.popup);
        expect(plate).not.toBeNull();
        expect(plate!.getAttribute('data-apogee-glass-attached')).toBe('1');
        // Uncomputed radius falls back to 12px for [data-hover-card-popup]
        expect(plate!.style.borderRadius).toBe('12px');

        // Popup fade host attributes attached synchronously
        expect(card.popup.getAttribute('data-apogee-popup-fade-host')).toBe('self');
        expect(card.popup.getAttribute('data-apogee-popup-timing')).toBe('overlay');
        expect(card.popup.getAttribute('data-apogee-popup-side')).toBe('top');

        // Scrollable running-items-card stamped
        expect(card.runningCard.getAttribute('data-apogee-glass-scroll-body')).toBe('1');

        // Sweep cursor over hover card so local point-light underlay mounts
        const engine = getSharedSoftGlassEngine(document);
        try {
          engine.setPointLightCursor(220, 280, true, true);
        } finally {
          releaseSharedSoftGlassEngine(document);
        }
        raf!.flushAll();

        const localCanvas = card.popup.querySelector<HTMLCanvasElement>(
          ':scope > canvas.sg-point-light-local'
        );
        expect(localCanvas).not.toBeNull();
        expect(localCanvas!.getAttribute('data-apogee-owned')).toBe('1');
        expect(localCanvas!.getAttribute('data-apogee-glass-light')).toBe('1');

        // Verify strict child ordering: plate -> sg-point-light-local -> running-items-card
        const children = Array.from(card.popup.children);
        expect(children.indexOf(plate!)).toBe(0);
        expect(children.indexOf(localCanvas!)).toBe(1);
        expect(children.indexOf(card.runningCard)).toBeGreaterThan(1);

        // Trigger repeated re-syncs AFTER plate & local canvas are mounted as siblings:
        // scrollBodyElement MUST still resolve to runningCard and NEVER to owned plate/canvas!
        const nextCfg = makeDefaultConfig({
          theme: { colorScheme: { mode: 'preset', preset: 'aurora' } },
        });
        h.setConfig(nextCfg);
        themeOpticsPlugin.onConfig?.(nextCfg);
        raf!.flushAll();

        expect(card.runningCard.getAttribute('data-apogee-glass-scroll-body')).toBe('1');
        expect(plate!.getAttribute('data-apogee-glass-scroll-body')).toBeNull();
        expect(localCanvas!.getAttribute('data-apogee-glass-scroll-body')).toBeNull();

        assertZeroNestedGlass();
      } finally {
        restoreCanvas();
      }
    });

    it('handles preview-card mode, single-DIV scrollable cards, non-scrollable/multi-DIV exclusions, fallback radii (12px vs 8px), and occluder exclusion', async () => {
      mountBaseWorkbench();

      const portal = document.createElement('div');
      portal.setAttribute('data-base-ui-portal', '');

      // 1. Plain preview-card (no role="dialog", no overflow-y-auto, custom 16px radius)
      const previewCustom = document.createElement('div');
      previewCustom.setAttribute('data-hover-card-popup', '');
      previewCustom.setAttribute('data-open', '');
      previewCustom.setAttribute('data-side', 'bottom');
      previewCustom.style.borderRadius = '16px';
      const previewInner = document.createElement('div');
      previewInner.textContent = 'Short link preview';
      previewCustom.appendChild(previewInner);
      mockRect(previewCustom, { top: 120, left: 120, width: 280, height: 100 });

      // 2. Scrollable hover card with single non-owned DIV child (no running-items-card)
      const singleDivScrollCard = document.createElement('div');
      singleDivScrollCard.setAttribute('data-hover-card-popup', '');
      singleDivScrollCard.setAttribute('data-open', '');
      singleDivScrollCard.setAttribute('data-side', 'top');
      singleDivScrollCard.style.overflowY = 'auto';
      const singleDivBody = document.createElement('div');
      singleDivBody.textContent = 'Scrollable content';
      singleDivScrollCard.appendChild(singleDivBody);
      mockRect(singleDivScrollCard, { top: 240, left: 120, width: 300, height: 180 });

      // 3. Scrollable hover card with MULTIPLE non-owned direct DIVs -> NO scroll-body stamp
      const multiDivScrollCard = document.createElement('div');
      multiDivScrollCard.setAttribute('data-hover-card-popup', '');
      multiDivScrollCard.setAttribute('data-open', '');
      multiDivScrollCard.className = 'overflow-y-auto';
      const divA = document.createElement('div');
      const divB = document.createElement('div');
      multiDivScrollCard.append(divA, divB);
      mockRect(multiDivScrollCard, { top: 440, left: 120, width: 300, height: 180 });

      // 4. Classic [data-popover-popup] with uncomputed radius -> 8px fallback
      const classicPopover = document.createElement('div');
      classicPopover.setAttribute('data-popover-popup', '');
      classicPopover.setAttribute('data-open', '');
      mockRect(classicPopover, { top: 120, left: 460, width: 240, height: 120 });

      // 5. Dialog-mode hover card (MUST NOT be forwarded as point-light occluder)
      const hoverDialog = buildRunningItemsHoverCard({
        rect: { top: 260, left: 460, width: 320, height: 220 },
      });

      // 6. Unrelated opaque [role="dialog"] (MUST BE forwarded as point-light occluder)
      const opaqueDialog = document.createElement('div');
      opaqueDialog.setAttribute('role', 'dialog');
      opaqueDialog.className = 'opaque-custom-modal';
      mockRect(opaqueDialog, { top: 160, left: 860, width: 420, height: 240 });

      portal.append(
        previewCustom,
        singleDivScrollCard,
        multiDivScrollCard,
        classicPopover,
        hoverDialog.positioner
      );
      document.body.append(portal, opaqueDialog);

      const occluderSpy = vi.spyOn(SoftGlassEngine.prototype, 'setPointLightOccluderRects');

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      expect(getOwnLeafPlate(previewCustom)?.style.borderRadius).toBe('16px');
      expect(previewInner.getAttribute('data-apogee-glass-scroll-body')).toBeNull();

      expect(getOwnLeafPlate(singleDivScrollCard)?.style.borderRadius).toBe('12px');
      expect(singleDivBody.getAttribute('data-apogee-glass-scroll-body')).toBe('1');

      expect(getOwnLeafPlate(multiDivScrollCard)?.style.borderRadius).toBe('12px');
      expect(divA.getAttribute('data-apogee-glass-scroll-body')).toBeNull();
      expect(divB.getAttribute('data-apogee-glass-scroll-body')).toBeNull();

      expect(getOwnLeafPlate(classicPopover)?.style.borderRadius).toBe('8px');

      // Re-sync after plates mounted -> singleDivBody keeps scroll-body="1"
      h.setConfig(makeDefaultConfig({ theme: { colorScheme: { mode: 'preset', preset: 'cobalt' } } }));
      themeOpticsPlugin.onConfig?.(h.ctx.getConfig());
      raf!.flushAll();
      expect(singleDivBody.getAttribute('data-apogee-glass-scroll-body')).toBe('1');

      // Dynamic removal of scrollable overflow cleans stale scroll-body attribute
      singleDivScrollCard.style.overflowY = 'visible';
      h.setConfig(makeDefaultConfig({ theme: { colorScheme: { mode: 'preset', preset: 'prism' } } }));
      themeOpticsPlugin.onConfig?.(h.ctx.getConfig());
      raf!.flushAll();
      expect(singleDivBody.getAttribute('data-apogee-glass-scroll-body')).toBeNull();

      // Occluders: opaqueDialog present, hoverDialog excluded!
      expect(occluderSpy).toHaveBeenCalled();
      const lastOccluders = occluderSpy.mock.calls.at(-1)?.[0] ?? [];
      expect(lastOccluders).toContainEqual({ top: 160, left: 860, width: 420, height: 240 });
      expect(lastOccluders).not.toContainEqual({ top: 260, left: 460, width: 320, height: 220 });
    });
  });

  describe('2. Base UI popup lifecycle, rapid reopen, non-portal body root, anti-nesting & isolation', () => {
    it('preserves Soft Glass through data-starting-style -> open -> data-ending-style, handles rapid reopen, and cleans zero-residue on data-closed & data-state="closed"', async () => {
      mountBaseWorkbench();

      const portal = document.createElement('div');
      portal.setAttribute('data-base-ui-portal', '');
      document.body.appendChild(portal);

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      // Phase 1: data-starting-style
      const card = buildRunningItemsHoverCard({
        open: true,
        starting: true,
        side: 'top',
      });
      portal.appendChild(card.positioner);
      await flushMicrotasks();

      expect(card.popup.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(getOwnLeafPlate(card.popup)).not.toBeNull();
      expect(card.runningCard.getAttribute('data-apogee-glass-scroll-body')).toBe('1');
      expect(card.popup.getAttribute('data-apogee-popup-fade-host')).toBe('self');

      // Phase 2: steady open
      card.popup.removeAttribute('data-starting-style');
      await flushMicrotasks();
      raf!.flushAll();
      expect(card.popup.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(card.runningCard.getAttribute('data-apogee-glass-scroll-body')).toBe('1');

      // Phase 3: Base UI exit animation (data-ending-style="" + data-closed="", no data-open) -> MUST KEEP attached Soft Glass & scroll-body!
      card.popup.removeAttribute('data-open');
      card.popup.setAttribute('data-closed', '');
      card.popup.setAttribute('data-ending-style', '');
      await flushMicrotasks();
      raf!.flushAll();
      expect(card.popup.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(getOwnLeafPlate(card.popup)).not.toBeNull();
      expect(card.runningCard.getAttribute('data-apogee-glass-scroll-body')).toBe('1');
      expect(card.popup.getAttribute('data-apogee-popup-fade-host')).toBe('self');

      // Phase 3b: Rapid reopen mid-exit (remove data-closed, add data-open while data-ending-style is STILL set) -> stays active!
      card.popup.removeAttribute('data-closed');
      card.popup.setAttribute('data-open', '');
      await flushMicrotasks();
      raf!.flushAll();
      expect(card.popup.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(getOwnLeafPlate(card.popup)).not.toBeNull();
      expect(card.runningCard.getAttribute('data-apogee-glass-scroll-body')).toBe('1');

      // Phase 4: Exit completes (data-ending-style removed while data-closed remains) -> synchronous detach & ZERO residue!
      card.popup.removeAttribute('data-open');
      card.popup.removeAttribute('data-ending-style');
      card.popup.setAttribute('data-closed', '');
      await flushMicrotasks();
      raf!.flushAll();

      expect(
        card.popup.getAttribute('data-apogee-glass-host'),
        'data-closed after data-ending-style clears must detach'
      ).toBeNull();
      expect(card.popup.getAttribute('data-apogee-glass-role')).toBeNull();
      expect(card.popup.getAttribute('data-apogee-popup-fade-host')).toBeNull();
      expect(card.popup.getAttribute('data-apogee-popup-timing')).toBeNull();
      expect(card.popup.getAttribute('data-apogee-popup-side')).toBeNull();
      expect(getOwnLeafPlate(card.popup)).toBeNull();
      expect(card.runningCard.getAttribute('data-apogee-glass-scroll-body')).toBeNull();

      // Phase 4b: Reopen cleanly, then close via data-ending-style="false" + data-closed="" -> ZERO residue!
      card.popup.removeAttribute('data-closed');
      card.popup.setAttribute('data-open', '');
      await flushMicrotasks();
      raf!.flushAll();
      expect(card.popup.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(card.runningCard.getAttribute('data-apogee-glass-scroll-body')).toBe('1');

      card.popup.removeAttribute('data-open');
      card.popup.setAttribute('data-ending-style', 'false');
      card.popup.setAttribute('data-closed', '');
      await flushMicrotasks();
      raf!.flushAll();
      expect(
        card.popup.getAttribute('data-apogee-glass-host'),
        'data-ending-style="false" + data-closed must detach'
      ).toBeNull();
      expect(getOwnLeafPlate(card.popup)).toBeNull();
      expect(card.runningCard.getAttribute('data-apogee-glass-scroll-body')).toBeNull();

      // Phase 5: Reopen & close via data-state="closed" -> ZERO residue!
      card.popup.removeAttribute('data-closed');
      card.popup.removeAttribute('data-ending-style');
      card.popup.setAttribute('data-open', '');
      await flushMicrotasks();
      raf!.flushAll();
      expect(card.popup.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(card.runningCard.getAttribute('data-apogee-glass-scroll-body')).toBe('1');

      card.popup.removeAttribute('data-open');
      card.popup.setAttribute('data-state', 'closed');
      await flushMicrotasks();
      raf!.flushAll();
      expect(card.popup.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(getOwnLeafPlate(card.popup)).toBeNull();
      expect(card.runningCard.getAttribute('data-apogee-glass-scroll-body')).toBeNull();

      // Rapid reopen from fresh mount (data-open + data-ending-style without data-closed) -> mounts cleanly!
      const freshRapid = buildRunningItemsHoverCard({ open: true, ending: true });
      portal.appendChild(freshRapid.positioner);
      await flushMicrotasks();
      expect(freshRapid.popup.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(freshRapid.runningCard.getAttribute('data-apogee-glass-scroll-body')).toBe('1');
    });

    it('never attaches closed/hidden/ending/isolated hover cards, rejects nesting inside non-floating glass hosts, and mounts floating sibling portals cleanly', async () => {
      const dom = mountBaseWorkbench();

      // 1. Non-floating glass hosts with trapped nested [data-hover-card-popup]
      const trappedInComposer = buildRunningItemsHoverCard({
        rect: { top: 825, left: 440, width: 260, height: 80 },
      });
      dom.composer.card!.appendChild(trappedInComposer.positioner);

      const userBubble = document.createElement('div');
      userBubble.setAttribute('data-testid', 'user-message-bubble');
      userBubble.style.borderRadius = '20px';
      userBubble.textContent = 'User prompt';
      mockRect(userBubble, { top: 120, left: 420, width: 480, height: 180 });
      const trappedInBubble = buildRunningItemsHoverCard({
        rect: { top: 140, left: 440, width: 240, height: 100 },
      });
      userBubble.appendChild(trappedInBubble.positioner);
      dom.autoScroll.appendChild(userBubble);

      const gpuHost = document.createElement('div');
      gpuHost.setAttribute('data-apogee-gpu-glass-host', '1');
      mockRect(gpuHost, { top: 340, left: 420, width: 480, height: 160 });
      const trappedInGpu = buildRunningItemsHoverCard({
        rect: { top: 360, left: 440, width: 240, height: 100 },
      });
      gpuHost.appendChild(trappedInGpu.positioner);
      dom.mainBody.appendChild(gpuHost);

      // 2. Never-attached closed / ending / hidden / display:none / inside closed hover-card ancestor
      const portal = document.createElement('div');
      portal.setAttribute('data-base-ui-portal', '');

      const closedFresh = buildRunningItemsHoverCard({ open: false });
      closedFresh.popup.setAttribute('data-closed', '');

      const endingFresh = buildRunningItemsHoverCard({ open: false, ending: true });

      const stateClosedFresh = buildRunningItemsHoverCard({ open: false });
      stateClosedFresh.popup.setAttribute('data-state', 'closed');

      const hiddenFresh = buildRunningItemsHoverCard({ open: true });
      hiddenFresh.popup.hidden = true;

      const displayNoneFresh = buildRunningItemsHoverCard({ open: true });
      displayNoneFresh.popup.style.display = 'none';

      const closedAncestorCard = buildRunningItemsHoverCard({ open: false });
      closedAncestorCard.popup.setAttribute('data-closed', '');
      const childInsideClosed = buildRunningItemsHoverCard({ open: true });
      closedAncestorCard.popup.appendChild(childInsideClosed.positioner);

      // 3. Isolation traps: owned decoy, browser-hole="true", browser-hole=""
      const ownedDecoy = buildRunningItemsHoverCard({ open: true });
      ownedDecoy.popup.setAttribute('data-apogee-owned', '1');

      const holeTrue = document.createElement('div');
      holeTrue.setAttribute('data-browser-hole', 'true');
      const inHoleTrue = buildRunningItemsHoverCard({ open: true });
      holeTrue.appendChild(inHoleTrue.positioner);

      const holeEmpty = document.createElement('div');
      holeEmpty.setAttribute('data-browser-hole', '');
      const inHoleEmpty = buildRunningItemsHoverCard({ open: true });
      holeEmpty.appendChild(inHoleEmpty.positioner);

      // 4. Positive control: floating sibling portal over composer & dialog
      const floatingDialog = document.createElement('div');
      floatingDialog.setAttribute('role', 'dialog');
      floatingDialog.className = 'agy-dialog';
      floatingDialog.style.borderRadius = '16px';
      mockRect(floatingDialog, { top: 200, left: 500, width: 460, height: 220 });

      const floatingSiblingCard = buildRunningItemsHoverCard({
        open: true,
        rect: { top: 720, left: 450, width: 320, height: 180 },
      });

      portal.append(
        closedFresh.positioner,
        endingFresh.positioner,
        stateClosedFresh.positioner,
        hiddenFresh.positioner,
        displayNoneFresh.positioner,
        closedAncestorCard.positioner,
        ownedDecoy.positioner,
        floatingSiblingCard.positioner
      );

      // 5. Non-portal-wrapped direct document.body container
      const nonPortalRoot = document.createElement('div');
      nonPortalRoot.id = 'non-portal-hover-root';
      const nonPortalCard = buildRunningItemsHoverCard({
        open: true,
        rect: { top: 520, left: 100, width: 320, height: 180 },
      });
      nonPortalRoot.appendChild(nonPortalCard.positioner);

      document.body.append(portal, floatingDialog, holeTrue, holeEmpty, nonPortalRoot);

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      // Verify outer non-floating hosts & floating dialog attached
      expect(dom.composer.card!.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(userBubble.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(floatingDialog.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');

      // Verify floating sibling & non-portal hover cards attached cleanly
      expect(floatingSiblingCard.popup.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(floatingSiblingCard.runningCard.getAttribute('data-apogee-glass-scroll-body')).toBe('1');
      expect(nonPortalCard.popup.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(nonPortalCard.runningCard.getAttribute('data-apogee-glass-scroll-body')).toBe('1');

      // Every refused / trapped / isolated hover card MUST remain completely untouched!
      const refusedEntries: Array<[string, ReturnType<typeof buildRunningItemsHoverCard>]> = [
        ['trappedInComposer', trappedInComposer],
        ['trappedInBubble', trappedInBubble],
        ['trappedInGpu', trappedInGpu],
        ['closedFresh', closedFresh],
        ['endingFresh', endingFresh],
        ['stateClosedFresh', stateClosedFresh],
        ['hiddenFresh', hiddenFresh],
        ['displayNoneFresh', displayNoneFresh],
        ['closedAncestorCard', closedAncestorCard],
        ['childInsideClosed', childInsideClosed],
        ['ownedDecoy', ownedDecoy],
        ['inHoleTrue', inHoleTrue],
        ['inHoleEmpty', inHoleEmpty],
      ];
      for (const [label, refused] of refusedEntries) {
        expect(refused.popup.getAttribute('data-apogee-glass-host'), `${label}: glass-host`).toBeNull();
        expect(getOwnLeafPlate(refused.popup), `${label}: leaf-plate`).toBeNull();
        expect(
          refused.runningCard.getAttribute('data-apogee-glass-scroll-body'),
          `${label}: scroll-body`
        ).toBeNull();
      }
      // Specifically verify browser-hole & owned hover cards NEVER get popup-fade-host stamped either!
      for (const [label, isolated] of [
        ['ownedDecoy', ownedDecoy],
        ['inHoleTrue', inHoleTrue],
        ['inHoleEmpty', inHoleEmpty],
      ] as const) {
        expect(
          isolated.popup.getAttribute('data-apogee-popup-fade-host'),
          `${label}: popup-fade-host must not leak into owned/browser-hole`
        ).toBeNull();
      }

      assertZeroNestedGlass();
    });
  });

  describe('3. Feature B: Holiday seasonal dismiss button stamping, lazy mount & isolation', () => {
    it('stamps data-apogee-composer-snow-dismiss="1" ONLY on holiday-frost-dismiss-button across multiple composers and outer-only fallback while ignoring canvas, ridge-hit, action buttons, owned decoys, and browser holes', () => {
      const dom = mountBaseWorkbench({ withDismissButton: true });

      // Second composer inside right side-panel [data-testid="aux-pane-split"]
      const auxSplit = document.createElement('div');
      auxSplit.setAttribute('data-testid', 'aux-pane-split');
      const subagentComposer = buildComposerDom({
        withDismissButton: true,
        rect: { top: 820, left: 1120, width: 420, height: 84 },
      });
      auxSplit.appendChild(subagentComposer.outer);

      // Outer-only fallback composer (no .surface-composer-card)
      const outerOnlyComposer = buildComposerDom({
        withCard: false,
        withDismissButton: true,
        rect: { top: 680, left: 1120, width: 420, height: 84 },
      });
      auxSplit.appendChild(outerOnlyComposer.outer);

      // Owned decoy dismiss button inside primary composer
      const ownedDecoyBtn = document.createElement('button');
      ownedDecoyBtn.type = 'button';
      ownedDecoyBtn.setAttribute('data-apogee-owned', '1');
      ownedDecoyBtn.setAttribute('data-testid', 'holiday-frost-dismiss-button');
      dom.composer.snowOverlay.appendChild(ownedDecoyBtn);

      // Browser-hole composers (both "true" and "")
      const holeTrue = document.createElement('div');
      holeTrue.setAttribute('data-browser-hole', 'true');
      const holeTrueComposer = buildComposerDom({ withDismissButton: true });
      holeTrue.appendChild(holeTrueComposer.outer);

      const holeEmpty = document.createElement('div');
      holeEmpty.setAttribute('data-browser-hole', '');
      const holeEmptyComposer = buildComposerDom({ withDismissButton: true });
      holeEmpty.appendChild(holeEmptyComposer.outer);

      dom.mainBody.append(auxSplit, holeTrue, holeEmpty);

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      // Exact positive targets stamped
      expect(dom.composer.dismissButton!.getAttribute('data-apogee-composer-snow-dismiss')).toBe('1');
      expect(
        subagentComposer.dismissButton!.getAttribute('data-apogee-composer-snow-dismiss')
      ).toBe('1');
      expect(
        outerOnlyComposer.dismissButton!.getAttribute('data-apogee-composer-snow-dismiss')
      ).toBe('1');

      // Snow overlay remains intact
      expect(dom.composer.snowOverlay.getAttribute('data-apogee-composer-snow')).toBe('1');

      // Non-dismiss elements NEVER receive data-apogee-composer-snow-dismiss
      for (const untouched of [
        dom.composer.snowOverlay,
        dom.composer.snowCanvas,
        dom.composer.ridgeHit,
        dom.composer.frostOverlay!,
        ...dom.composer.actionButtons,
        subagentComposer.snowCanvas,
        subagentComposer.ridgeHit,
        ...subagentComposer.actionButtons,
        ownedDecoyBtn,
        holeTrueComposer.dismissButton!,
        holeEmptyComposer.dismissButton!,
      ]) {
        expect(untouched.getAttribute('data-apogee-composer-snow-dismiss')).toBeNull();
      }

      // Composers inside browser holes must not be stamped with composer overlay attrs either
      expect(holeTrueComposer.snowOverlay.getAttribute('data-apogee-composer-snow')).toBeNull();
      expect(holeEmptyComposer.snowOverlay.getAttribute('data-apogee-composer-snow')).toBeNull();
    });

    it('dynamically stamps lazily mounted holiday-frost-dismiss-button inside .agy-sheet and aux-pane-split and cleans attribute when removed', async () => {
      const dom = mountBaseWorkbench({ withDismissButton: false });

      const auxSplit = document.createElement('div');
      auxSplit.setAttribute('data-testid', 'aux-pane-split');
      const subagentComposer = buildComposerDom({
        withDismissButton: false,
        rect: { top: 820, left: 1120, width: 420, height: 84 },
      });
      auxSplit.appendChild(subagentComposer.outer);
      dom.sheet.appendChild(auxSplit);

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      expect(document.querySelectorAll('[data-apogee-composer-snow-dismiss]')).toHaveLength(0);

      // Lazily insert dismiss button into .agy-sheet primary composer's holiday-snow-overlay
      const lazySheetDismiss = document.createElement('button');
      lazySheetDismiss.type = 'button';
      lazySheetDismiss.setAttribute('data-testid', 'holiday-frost-dismiss-button');
      lazySheetDismiss.className = 'can-hover:opacity-0 can-hover:pointer-events-none';
      lazySheetDismiss.style.opacity = '0';
      dom.composer.snowOverlay.appendChild(lazySheetDismiss);

      // Lazily insert dismiss button into aux-pane-split subagent composer's holiday-snow-overlay
      const lazyAuxDismiss = document.createElement('button');
      lazyAuxDismiss.type = 'button';
      lazyAuxDismiss.setAttribute('data-testid', 'holiday-frost-dismiss-button');
      lazyAuxDismiss.style.opacity = '0';
      subagentComposer.snowOverlay.appendChild(lazyAuxDismiss);

      await flushMicrotasks();
      raf!.flushAll();

      expect(lazySheetDismiss.getAttribute('data-apogee-composer-snow-dismiss')).toBe('1');
      expect(lazyAuxDismiss.getAttribute('data-apogee-composer-snow-dismiss')).toBe('1');

      // Remove lazySheetDismiss from DOM -> stale attribute cleaned off the removed node
      lazySheetDismiss.remove();
      await flushMicrotasks();
      raf!.flushAll();

      expect(lazySheetDismiss.getAttribute('data-apogee-composer-snow-dismiss')).toBeNull();
      expect(lazyAuxDismiss.getAttribute('data-apogee-composer-snow-dismiss')).toBe('1');
    });
  });

  describe('4. Zero-residue teardown & lifecycle idempotency (Features A + B combined)', () => {
    it('stays idempotent across config updates, strips all attributes on stage disable (kind: "none") & DOM removal, re-applies cleanly, and leaves zero residue on abort', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const dom = mountBaseWorkbench({ withDismissButton: true });

      const portal = document.createElement('div');
      portal.setAttribute('data-base-ui-portal', '');
      const card = buildRunningItemsHoverCard({ open: true, side: 'top' });
      portal.appendChild(card.positioner);
      document.body.appendChild(portal);

      const activeCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } });
      const h = trackHarness({ config: activeCfg });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      // Repeated config updates stay idempotent
      for (const preset of ['aurora', 'nebula', 'prism'] as const) {
        const next = makeDefaultConfig({
          theme: { colorScheme: { mode: 'preset', preset } },
          wallpaper: { source: { kind: 'aurora-ripple' } },
        });
        h.setConfig(next);
        themeOpticsPlugin.onConfig?.(next);
        raf!.flushAll();
      }

      expect(card.popup.querySelectorAll(':scope > [data-apogee-glass-plate="1"]')).toHaveLength(1);
      expect(card.runningCard.getAttribute('data-apogee-glass-scroll-body')).toBe('1');
      expect(dom.composer.dismissButton!.getAttribute('data-apogee-composer-snow-dismiss')).toBe('1');
      expect(getSharedSoftGlassRefCount(document)).toBe(1);

      // 1. Disable stage -> ZERO dismiss or scroll-body or plate residue
      const disabledCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } });
      h.setConfig(disabledCfg);
      themeOpticsPlugin.onConfig?.(disabledCfg);
      raf!.flushAll();
      vi.advanceTimersByTime(600);
      raf!.flushAll();

      expect(dom.composer.dismissButton!.getAttribute('data-apogee-composer-snow-dismiss')).toBeNull();
      expect(card.runningCard.getAttribute('data-apogee-glass-scroll-body')).toBeNull();
      expect(card.popup.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(getOwnLeafPlate(card.popup)).toBeNull();
      expect(document.querySelectorAll('[data-apogee-composer-snow-dismiss]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-glass-scroll-body]')).toHaveLength(0);

      // 2. Re-enable stage -> cleanly restored
      h.setConfig(activeCfg);
      themeOpticsPlugin.onConfig?.(activeCfg);
      raf!.flushAll();

      expect(dom.composer.dismissButton!.getAttribute('data-apogee-composer-snow-dismiss')).toBe('1');
      expect(card.runningCard.getAttribute('data-apogee-glass-scroll-body')).toBe('1');
      expect(card.popup.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(getOwnLeafPlate(card.popup)).not.toBeNull();

      // 3. Remove hover card from DOM -> scroll-body cleaned from detached runningCard
      const detachedCard = card.runningCard;
      card.positioner.remove();
      await flushMicrotasks();
      raf!.flushAll();
      expect(detachedCard.getAttribute('data-apogee-glass-scroll-body')).toBeNull();

      // Mount a fresh hover card so it is live at abort time
      const liveCard = buildRunningItemsHoverCard({ open: true, starting: true });
      portal.appendChild(liveCard.positioner);
      await flushMicrotasks();
      expect(liveCard.runningCard.getAttribute('data-apogee-glass-scroll-body')).toBe('1');
      expect(dom.composer.dismissButton!.getAttribute('data-apogee-composer-snow-dismiss')).toBe('1');

      // 4. Abort plugin -> ZERO residue anywhere
      ac.abort();

      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
      expect(collectAllApogeeAttributes()).toEqual([]);
      expect(dom.composer.dismissButton!.getAttribute('data-apogee-composer-snow-dismiss')).toBeNull();
      expect(liveCard.runningCard.getAttribute('data-apogee-glass-scroll-body')).toBeNull();
      expect(getSharedSoftGlassRefCount(document)).toBe(0);

      // Post-abort timers, rAFs & new DOM insertions MUST NOT write anything
      raf!.flushAll();
      vi.advanceTimersByTime(2000);
      raf!.flushAll();

      const postAbortCard = buildRunningItemsHoverCard({ open: true });
      portal.appendChild(postAbortCard.positioner);
      const postAbortBtn = document.createElement('button');
      postAbortBtn.type = 'button';
      postAbortBtn.setAttribute('data-testid', 'holiday-frost-dismiss-button');
      dom.composer.snowOverlay.appendChild(postAbortBtn);
      await flushMicrotasks();
      raf!.flushAll();
      vi.advanceTimersByTime(1000);

      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
      expect(collectAllApogeeAttributes()).toEqual([]);
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
    });
  });

  describe('5. CSS invariants (raw & LightningCSS-minified theme.css)', () => {
    it('enforces boundary rules and active-stage scoped rules for [data-apogee-composer-snow-dismiss="1"] and [data-apogee-glass-scroll-body="1"] in BOTH raw and LightningCSS-minified output', () => {
      const rawNoComments = stripCssComments(REAL_THEME_CSS);
      const { code } = lightningTransform({
        filename: 'theme.css',
        code: Buffer.from(REAL_THEME_CSS, 'utf8'),
        minify: true,
      });
      const minified = Buffer.from(code).toString('utf8');

      // Global hard boundary invariants on both raw and minified CSS
      for (const css of [rawNoComments, minified]) {
        expect(css.length).toBeGreaterThan(500);
        expect(css).not.toMatch(/data-testid\s*=/i);
        expect(css).not.toMatch(/(?:^|[^\w-])\.agy-/);
        expect(css).not.toMatch(/@keyframes\b/i);
        expect(css).not.toMatch(/@property\b/i);
        expect(css).not.toMatch(/border-radius\s*:/i);
        expect(css).not.toMatch(/backdrop-filter\s*:\s*blur\(/i);
      }

      // Extract rule blocks from both raw and minified CSS and verify active-stage scoping + exact declarations
      const extractRulesForAttr = (css: string, attrName: string): Array<{ selector: string; body: string }> => {
        const rules: Array<{ selector: string; body: string }> = [];
        const ruleRe = /([^{}]+)\{([^{}]+)\}/g;
        let match: RegExpExecArray | null;
        while ((match = ruleRe.exec(css)) !== null) {
          const selector = match[1].trim();
          const body = match[2].trim();
          if (selector.includes(attrName)) {
            rules.push({ selector, body });
          }
        }
        return rules;
      };

      for (const [label, css] of [
        ['raw', rawNoComments],
        ['minified', minified],
      ] as const) {
        // 1. [data-apogee-composer-snow-dismiss='1']
        const dismissRules = extractRulesForAttr(css, 'data-apogee-composer-snow-dismiss');
        expect(dismissRules.length, `${label}: missing snow-dismiss CSS rule`).toBeGreaterThanOrEqual(1);

        const activeDismissRules = dismissRules.filter((r) =>
          /\[data-apogee-stage-active=['"]?1['"]?\]/.test(r.selector) &&
          /\[data-apogee-composer-snow-dismiss=['"]?1['"]?\]/.test(r.selector)
        );
        expect(
          activeDismissRules.length,
          `${label}: snow-dismiss rule must be scoped to active stage`
        ).toBeGreaterThanOrEqual(1);

        const combinedDismissBody = activeDismissRules.map((r) => r.body).join(';');
        expect(combinedDismissBody, `${label}: snow-dismiss missing display: none !important`).toMatch(
          /display\s*:\s*none\s*!important/i
        );
        expect(
          combinedDismissBody,
          `${label}: snow-dismiss missing pointer-events: none !important`
        ).toMatch(/pointer-events\s*:\s*none\s*!important/i);

        // Ensure NO unscoped (stage-inactive) rule globally hides snow-dismiss
        for (const r of dismissRules) {
          for (const part of r.selector.split(',')) {
            if (part.includes('data-apogee-composer-snow-dismiss')) {
              expect(
                part,
                `${label}: snow-dismiss selector part must be scoped to active stage: ${part}`
              ).toMatch(/\[data-apogee-stage-active=['"]?1['"]?\]/);
            }
          }
        }

        // 2. [data-apogee-glass-scroll-body='1']
        const scrollRules = extractRulesForAttr(css, 'data-apogee-glass-scroll-body');
        expect(scrollRules.length, `${label}: missing glass-scroll-body CSS rule`).toBeGreaterThanOrEqual(1);

        const activeScrollRules = scrollRules.filter((r) =>
          /\[data-apogee-stage-active=['"]?1['"]?\]/.test(r.selector) &&
          /\[data-apogee-glass-scroll-body=['"]?1['"]?\]/.test(r.selector)
        );
        expect(
          activeScrollRules.length,
          `${label}: glass-scroll-body rule must be scoped to active stage`
        ).toBeGreaterThanOrEqual(1);

        const combinedScrollBody = activeScrollRules.map((r) => r.body).join(';');
        expect(
          combinedScrollBody,
          `${label}: glass-scroll-body missing min-height: 0 !important`
        ).toMatch(/min-height\s*:\s*0(?:px)?\s*!important/i);
        expect(
          combinedScrollBody,
          `${label}: glass-scroll-body missing overflow-y: auto !important`
        ).toMatch(/overflow-y\s*:\s*auto\s*!important/i);

        for (const r of scrollRules) {
          for (const part of r.selector.split(',')) {
            if (part.includes('data-apogee-glass-scroll-body')) {
              expect(
                part,
                `${label}: glass-scroll-body selector part must be scoped to active stage: ${part}`
              ).toMatch(/\[data-apogee-stage-active=['"]?1['"]?\]/);
            }
          }
        }
      }
    });
  });
});
