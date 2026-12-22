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

function mountBaseWorkbench() {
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

  const composerOuter = document.createElement('div');
  composerOuter.className = 'surface-composer relative flex flex-col';
  mockRect(composerOuter, { top: 820, left: 420, width: 880, height: 84 });

  const composerCard = document.createElement('div');
  composerCard.className = 'surface-composer-card';
  composerCard.style.borderRadius = '20px';
  mockRect(composerCard, { top: 820, left: 420, width: 880, height: 84 });
  composerOuter.appendChild(composerCard);

  mainBody.append(convView, composerOuter);
  sheet.append(header, mainBody);
  insetShell.append(sidebarNav, sheet);
  shell.appendChild(insetShell);
  document.body.appendChild(shell);

  return { shell, insetShell, sidebarNav, sheet, header, mainBody, convView, autoScroll, composerOuter, composerCard };
}

function buildFastPickModal(options?: {
  variant?: 'testid' | 'class' | 'both' | 'quick-input';
  radius?: string;
  extraClasses?: string;
  wrapperDepth?: 1 | 2 | 3 | 4;
  rect?: { top: number; left: number; width: number; height: number };
}) {
  const variant = options?.variant ?? 'both';
  const wrapper = document.createElement('div');
  wrapper.className = 'fixed inset-0 flex items-start justify-center animate-modalFadeIn';
  wrapper.style.opacity = '0';
  mockRect(wrapper, { top: 0, left: 0, width: 1600, height: 960 });

  const modalShell = document.createElement('div');
  modalShell.setAttribute('role', 'dialog');
  modalShell.setAttribute('data-modal-shell', '');
  modalShell.setAttribute('data-open', '');
  const rect = options?.rect ?? { top: 96, left: 500, width: 600, height: 380 };
  mockRect(modalShell, rect);

  const panel = document.createElement('div');
  const classes: string[] = [];
  if (variant === 'testid' || variant === 'both') panel.setAttribute('data-testid', 'fastpick');
  if (variant === 'class' || variant === 'both') classes.push('agy-fastpick');
  if (variant === 'quick-input') classes.push('quick-input-widget');
  if (options?.extraClasses) classes.push(options.extraClasses);
  if (classes.length > 0) panel.className = classes.join(' ');
  if (options?.radius !== undefined) panel.style.borderRadius = options.radius;
  mockRect(panel, rect);

  const input = document.createElement('input');
  input.type = 'text';
  const listbox = document.createElement('div');
  listbox.setAttribute('role', 'listbox');
  listbox.className = 'overflow-y-auto';
  mockRect(listbox, { top: rect.top + 48, left: rect.left + 8, width: rect.width - 16, height: rect.height - 56 });
  for (let i = 0; i < 4; i += 1) {
    const opt = document.createElement('div');
    opt.setAttribute('role', 'option');
    opt.textContent = `Item ${i + 1}`;
    listbox.appendChild(opt);
  }
  panel.append(input, listbox);

  const depth = options?.wrapperDepth ?? 2;
  let cur: HTMLElement = panel;
  let shellPlaced = false;
  for (let step = 0; step < depth - 1; step += 1) {
    if (!shellPlaced) {
      modalShell.appendChild(cur);
      cur = modalShell;
      shellPlaced = true;
    } else {
      const spacer = document.createElement('div');
      spacer.appendChild(cur);
      cur = spacer;
    }
  }
  wrapper.appendChild(cur);

  return { root: wrapper, wrapper, modalShell, panel, input, listbox };
}

function buildSelectPopup(options?: {
  radius?: string;
  side?: string;
  open?: boolean;
  starting?: boolean;
  ending?: boolean;
  rect?: { top: number; left: number; width: number; height: number };
}) {
  const positioner = document.createElement('div');
  positioner.setAttribute('role', 'presentation');
  const side = options?.side ?? 'bottom';
  positioner.setAttribute('data-side', side);
  if (options?.open !== false) positioner.setAttribute('data-open', '');
  positioner.style.position = 'fixed';
  positioner.style.transform = 'translate3d(920px, 148px, 0px)';

  const popup = document.createElement('div');
  popup.setAttribute('role', 'listbox');
  popup.setAttribute('data-select-popup', '');
  popup.setAttribute('data-side', side);
  if (options?.open !== false) popup.setAttribute('data-open', '');
  if (options?.starting) popup.setAttribute('data-starting-style', '');
  if (options?.ending) popup.setAttribute('data-ending-style', '');
  popup.className = 'agy-overlay surface-glass bg-card rounded-lg animate-slideIn';
  if (options?.radius !== undefined) popup.style.borderRadius = options.radius;
  mockRect(popup, options?.rect ?? { top: 148, left: 920, width: 180, height: 144 });

  for (const label of ['All', 'Files', 'Chats']) {
    const opt = document.createElement('div');
    opt.setAttribute('role', 'option');
    opt.textContent = label;
    popup.appendChild(opt);
  }
  positioner.appendChild(popup);
  return { positioner, popup };
}

function buildMentionMenu(options?: {
  kind?: 'mention' | 'chat-mention';
  radius?: string;
  placement?: string;
  className?: string;
  rect?: { top: number; left: number; width: number; height: number };
}) {
  const kind = options?.kind ?? 'mention';
  const menu = document.createElement('div');
  menu.setAttribute('role', 'listbox');
  if (kind === 'chat-mention') {
    menu.setAttribute('data-chat-mention-menu', '');
    menu.className = options?.className ?? 'bottom-full overflow-y-auto rounded-xl bg-card';
    menu.style.overflowY = 'auto';
  } else {
    menu.setAttribute('data-mention-menu', '');
    menu.className = options?.className ?? 'bottom-full rounded-2xl bg-card';
  }
  if (options?.placement !== undefined) {
    menu.setAttribute('data-placement', options.placement);
  }
  if (options?.radius !== undefined) {
    menu.style.borderRadius = options.radius;
  }
  mockRect(menu, options?.rect ?? { top: 580, left: 420, width: 340, height: 220 });

  const optionsEls: HTMLDivElement[] = [];
  for (const text of ['/plan', '/review', '@README.md']) {
    const opt = document.createElement('div');
    opt.setAttribute('role', 'option');
    opt.textContent = text;
    optionsEls.push(opt);
    menu.appendChild(opt);
  }

  return { menu, optionsEls };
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

describe('theme-optics FastPick, Quick Input, Base UI Select & Composer Mention Popovers (adversarial black-box)', () => {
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

  describe('1. FastPick & Quick Input mounting, wrapper neutralization, motion tiers, outer [data-closed] cancel & occluders', () => {
    it('synchronously mounts FastPick in portal microtask with 12px fallback, neutralizes .animate-modalFadeIn wrapper up to depth 3, runs starting->entering->steady, cancels on outer [role="dialog"][data-closed] with zero residue, and ignores data-closed="false"', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const restoreCanvas = installMockCanvasContexts();
      try {
        mountBaseWorkbench();

        const portal = document.createElement('div');
        portal.setAttribute('data-base-ui-portal', '');
        document.body.appendChild(portal);

        const h = trackHarness({ config: makeDefaultConfig({ theme: { motion: 'precision' } }) });
        const ac = trackAc();
        themeOpticsPlugin.mount(h.ctx, ac.signal);
        raf!.flushAll();

        // Mount FastPick at wrapper depth 3 inside portal
        const fp = buildFastPickModal({ variant: 'both', wrapperDepth: 3 });
        portal.appendChild(fp.root);

        // Flush microtasks ONLY (ZERO rAF!) -> synchronous pre-first-paint mount
        await flushMicrotasks();

        expect(fp.panel.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        expect(fp.panel.getAttribute('data-apogee-glass-role')).toBe('dialog');
        const plate = getOwnLeafPlate(fp.panel);
        expect(plate).not.toBeNull();
        expect(plate!.getAttribute('data-apogee-glass-attached')).toBe('1');
        expect(plate!.style.borderRadius).toBe('12px');
        expect(fp.wrapper.getAttribute('data-apogee-modal-wrapper')).toBe('1');
        expect(fp.panel.getAttribute('data-apogee-dialog-phase')).toBe('starting');

        // Inner [role="listbox"] MUST NOT receive Soft Glass
        expect(fp.listbox.getAttribute('data-apogee-glass-host')).toBeNull();
        expect(getOwnLeafPlate(fp.listbox)).toBeNull();

        // Advance rAF -> entering
        raf!.flushNext();
        if (fp.panel.getAttribute('data-apogee-dialog-phase') === 'starting') {
          raf!.flushNext();
        }
        expect(fp.panel.getAttribute('data-apogee-dialog-phase')).toBe('entering');

        // Advance settle timer -> steady (phase cleared, glass intact)
        vi.advanceTimersByTime(600);
        raf!.flushAll();
        expect(fp.panel.getAttribute('data-apogee-dialog-phase')).toBeNull();
        expect(fp.panel.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');

        // Sweep pointer over FastPick -> local point-light canvas mounts after plate
        // Note: in happy-dom, inline style="opacity: 0" on wrapper is checked by getComputedStyle
        // without CSS !important cascade from Vite's style tag, so verify wrapper neutralization attr
        // and simulate settled host opacity before sweeping point-light cursor.
        expect(fp.wrapper.getAttribute('data-apogee-modal-wrapper')).toBe('1');
        fp.wrapper.style.opacity = '1';
        const engine = getSharedSoftGlassEngine(document);
        try {
          engine.setPointLightCursor(650, 220, true, true);
        } finally {
          releaseSharedSoftGlassEngine(document);
        }
        raf!.flushAll();
        const localCanvas = fp.panel.querySelector<HTMLCanvasElement>(
          ':scope > canvas.sg-point-light-local'
        );
        expect(localCanvas).not.toBeNull();
        const children = Array.from(fp.panel.children);
        expect(children.indexOf(plate!)).toBe(0);
        expect(children.indexOf(localCanvas!)).toBe(1);

        // ADVERSARIAL: setting data-closed="false" on outer [role="dialog"] MUST NOT detach FastPick!
        fp.modalShell.setAttribute('data-closed', 'false');
        await flushMicrotasks();
        raf!.flushAll();
        expect(fp.panel.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        expect(getOwnLeafPlate(fp.panel)).not.toBeNull();
        expect(fp.wrapper.getAttribute('data-apogee-modal-wrapper')).toBe('1');

        // Closing directly on FastPick panel via hidden / data-closed="" also detaches with zero residue,
        // and reopening re-attaches cleanly without duplicate plates
        fp.panel.hidden = true;
        await flushMicrotasks();
        expect(fp.panel.getAttribute('data-apogee-glass-host')).toBeNull();
        expect(getOwnLeafPlate(fp.panel)).toBeNull();
        expect(fp.wrapper.getAttribute('data-apogee-modal-wrapper')).toBeNull();

        fp.panel.hidden = false;
        await flushMicrotasks();
        raf!.flushAll();
        vi.advanceTimersByTime(600);
        raf!.flushAll();
        expect(fp.panel.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        expect(fp.panel.querySelectorAll(':scope > [data-apogee-glass-plate="1"]')).toHaveLength(1);

        // Mutating data-closed="" on outer [role="dialog"][data-modal-shell] MUST synchronously detach with ZERO residue!
        fp.modalShell.setAttribute('data-closed', '');
        await flushMicrotasks();
        expect(fp.panel.getAttribute('data-apogee-glass-host')).toBeNull();
        expect(fp.panel.getAttribute('data-apogee-glass-role')).toBeNull();
        expect(fp.panel.getAttribute('data-apogee-dialog-phase')).toBeNull();
        expect(getOwnLeafPlate(fp.panel)).toBeNull();
        expect(fp.wrapper.getAttribute('data-apogee-modal-wrapper')).toBeNull();

        fp.root.remove();
        await flushMicrotasks();
        raf!.flushAll();

        // Immediate cancel mid-'starting' via outer [role="dialog"][data-closed=""] BEFORE rAF fires
        const fpMidCancel = buildFastPickModal({ variant: 'testid', wrapperDepth: 2 });
        portal.appendChild(fpMidCancel.root);
        await flushMicrotasks();
        expect(fpMidCancel.panel.getAttribute('data-apogee-dialog-phase')).toBe('starting');
        expect(fpMidCancel.wrapper.getAttribute('data-apogee-modal-wrapper')).toBe('1');

        fpMidCancel.modalShell.setAttribute('data-closed', '');
        await flushMicrotasks();
        expect(fpMidCancel.panel.getAttribute('data-apogee-glass-host')).toBeNull();
        expect(fpMidCancel.panel.getAttribute('data-apogee-dialog-phase')).toBeNull();
        expect(fpMidCancel.wrapper.getAttribute('data-apogee-modal-wrapper')).toBeNull();

        // Flushing rAFs and timers MUST NOT resurrect 'entering' or wrapper attr
        raf!.flushAll();
        vi.advanceTimersByTime(1000);
        raf!.flushAll();
        expect(fpMidCancel.panel.getAttribute('data-apogee-dialog-phase')).toBeNull();
        expect(fpMidCancel.panel.getAttribute('data-apogee-glass-host')).toBeNull();
        expect(fpMidCancel.wrapper.getAttribute('data-apogee-modal-wrapper')).toBeNull();
        fpMidCancel.root.remove();

        // Quick Input widget: 6px fallback + depth 4 wrapper NOT neutralized
        const qi = buildFastPickModal({ variant: 'quick-input', wrapperDepth: 4 });
        portal.appendChild(qi.root);
        await flushMicrotasks();
        expect(qi.panel.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        expect(qi.panel.getAttribute('data-apogee-glass-role')).toBe('dialog');
        expect(getOwnLeafPlate(qi.panel)?.style.borderRadius).toBe('6px');
        expect(qi.wrapper.getAttribute('data-apogee-modal-wrapper')).toBeNull();

        // Closing via hidden / data-state="closed" on outer shell also detaches immediately
        qi.modalShell.setAttribute('data-state', 'closed');
        await flushMicrotasks();
        expect(qi.panel.getAttribute('data-apogee-glass-host')).toBeNull();
        expect(getOwnLeafPlate(qi.panel)).toBeNull();

        assertZeroNestedGlass();
      } finally {
        restoreCanvas();
      }
    });

    it('excludes FastPick enclosing [role="dialog"] from setPointLightOccluderRects while forwarding opaque .settings-modal-container and unknown [role="dialog"], and rejects fullscreen/rounded-none variants', () => {
      mountBaseWorkbench();

      const fp = buildFastPickModal({
        variant: 'both',
        rect: { top: 96, left: 500, width: 600, height: 380 },
      });
      const rejectedSharpFp = buildFastPickModal({
        variant: 'testid',
        extraClasses: 'rounded-none',
        rect: { top: 100, left: 120, width: 320, height: 220 },
      });
      const settingsModal = document.createElement('div');
      settingsModal.setAttribute('role', 'dialog');
      settingsModal.className = 'agy-dialog settings-modal-container';
      mockRect(settingsModal, { top: 40, left: 60, width: 1480, height: 880 });

      const unknownModal = document.createElement('div');
      unknownModal.setAttribute('role', 'dialog');
      unknownModal.className = 'opaque-custom-modal';
      mockRect(unknownModal, { top: 260, left: 100, width: 360, height: 200 });

      document.body.append(fp.root, rejectedSharpFp.root, settingsModal, unknownModal);

      const occluderSpy = vi.spyOn(SoftGlassEngine.prototype, 'setPointLightOccluderRects');

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      expect(fp.panel.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(rejectedSharpFp.panel.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(settingsModal.getAttribute('data-apogee-glass-host')).toBeNull();

      expect(occluderSpy).toHaveBeenCalled();
      const lastOccluders = occluderSpy.mock.calls.at(-1)?.[0] ?? [];
      expect(lastOccluders).toContainEqual({ top: 40, left: 60, width: 1480, height: 880 });
      expect(lastOccluders).toContainEqual({ top: 260, left: 100, width: 360, height: 200 });
      // Enclosing [role="dialog"] of a rejected sharp (rounded-none) FastPick is an opaque non-glass modal!
      expect(lastOccluders).toContainEqual({ top: 100, left: 120, width: 320, height: 220 });
      expect(lastOccluders).not.toContainEqual({ top: 96, left: 500, width: 600, height: 380 });
    });

    it('honors MotionTier (precision / reduced / off) and SmoothHeight on FastPick', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const origWinRO = window.ResizeObserver;
      const origGlobalRO = globalThis.ResizeObserver;
      const origAnimate = HTMLElement.prototype.animate;

      const roInstances: Array<{ cb: ResizeObserverCallback; targets: Set<Element> }> = [];
      class ControlledRO {
        private readonly rec: { cb: ResizeObserverCallback; targets: Set<Element> };
        constructor(cb: ResizeObserverCallback) {
          this.rec = { cb, targets: new Set<Element>() };
          roInstances.push(this.rec);
        }
        observe(target: Element): void {
          this.rec.targets.add(target);
        }
        unobserve(target: Element): void {
          this.rec.targets.delete(target);
        }
        disconnect(): void {
          this.rec.targets.clear();
        }
      }

      const animCalls = new Map<HTMLElement, Array<KeyframeAnimationOptions | number | undefined>>();
      HTMLElement.prototype.animate = vi.fn(function (
        this: HTMLElement,
        _kf: Keyframe[] | PropertyIndexedKeyframes | null,
        opts?: KeyframeAnimationOptions | number
      ) {
        const list = animCalls.get(this) ?? [];
        list.push(opts);
        animCalls.set(this, list);
        return {
          playState: 'running',
          currentTime: 0,
          cancel: vi.fn(),
          finish: vi.fn(),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        } as unknown as Animation;
      });
      window.ResizeObserver = ControlledRO as unknown as typeof ResizeObserver;
      globalThis.ResizeObserver = ControlledRO as unknown as typeof ResizeObserver;

      const fireResize = (el: HTMLElement, width: number, height: number) => {
        mockRect(el, { top: 96, left: 500, width, height });
        const entry = {
          target: el,
          borderBoxSize: [{ inlineSize: width, blockSize: height }],
          contentBoxSize: [{ inlineSize: width, blockSize: height }],
          contentRect: { width, height, top: 0, left: 0, right: width, bottom: height, x: 0, y: 0 },
        } as unknown as ResizeObserverEntry;
        for (const inst of roInstances) {
          if (inst.targets.has(el)) inst.cb([entry], {} as ResizeObserver);
        }
      };

      try {
        mountBaseWorkbench();
        const portal = document.createElement('div');
        portal.setAttribute('data-base-ui-portal', '');
        document.body.appendChild(portal);

        const h = trackHarness({ config: makeDefaultConfig({ theme: { motion: 'precision' } }) });
        const ac = trackAc();
        themeOpticsPlugin.mount(h.ctx, ac.signal);
        raf!.flushAll();

        const fp = buildFastPickModal({
          variant: 'both',
          rect: { top: 96, left: 500, width: 600, height: 320 },
        });
        portal.appendChild(fp.root);
        await flushMicrotasks();
        raf!.flushAll();
        vi.advanceTimersByTime(600);
        raf!.flushAll();

        // Seed baseline then shrink height -> precision SmoothHeight runs linear(...) spring
        fireResize(fp.panel, 600, 320);
        animCalls.clear();
        fireResize(fp.panel, 600, 180);
        const precisionCalls = animCalls.get(fp.panel) ?? [];
        expect(precisionCalls.length).toBeGreaterThanOrEqual(1);
        expect(String((precisionCalls[0] as KeyframeAnimationOptions | undefined)?.easing ?? '')).toContain(
          'linear('
        );

        // Switch to reduced -> SmoothHeight disabled
        const reducedCfg = makeDefaultConfig({ theme: { motion: 'reduced' } });
        h.setConfig(reducedCfg);
        themeOpticsPlugin.onConfig?.(reducedCfg);
        raf!.flushAll();
        animCalls.clear();
        fireResize(fp.panel, 600, 260);
        expect(animCalls.get(fp.panel) ?? []).toHaveLength(0);

        // Switch to off -> fresh FastPick mounts instantly with NO dialog-phase animation
        const offCfg = makeDefaultConfig({ theme: { motion: 'off' } });
        h.setConfig(offCfg);
        themeOpticsPlugin.onConfig?.(offCfg);
        raf!.flushAll();

        const fpOff = buildFastPickModal({ variant: 'class' });
        portal.appendChild(fpOff.root);
        await flushMicrotasks();
        expect(fpOff.panel.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        expect(fpOff.panel.getAttribute('data-apogee-dialog-phase')).toBeNull();
      } finally {
        window.ResizeObserver = origWinRO;
        globalThis.ResizeObserver = origGlobalRO;
        HTMLElement.prototype.animate = origAnimate;
      }
    });
  });

  describe('2. Base UI Select Dropdowns ([data-select-popup]) alongside FastPick & exit lifecycle', () => {
    it('mounts [data-select-popup] in its own portal alongside an open FastPick as non-nested overlapping Soft Glass, enforces exit retention on [data-ending-style], and detaches cleanly on [data-closed]', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      mountBaseWorkbench();

      const fpPortal = document.createElement('div');
      fpPortal.setAttribute('data-base-ui-portal', '');
      const selectPortal = document.createElement('div');
      selectPortal.setAttribute('data-base-ui-portal', '');
      document.body.append(fpPortal, selectPortal);

      const h = trackHarness({ config: makeDefaultConfig({ theme: { motion: 'precision' } }) });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      // Open FastPick first
      const fp = buildFastPickModal({ variant: 'both' });
      fpPortal.appendChild(fp.root);
      await flushMicrotasks();
      raf!.flushAll();
      vi.advanceTimersByTime(600);
      raf!.flushAll();

      // Open Base UI Select dropdown in its own portal alongside FastPick
      const sel = buildSelectPopup({ open: true, starting: true, side: 'bottom' });
      selectPortal.appendChild(sel.positioner);

      // Synchronous pre-paint microtask mount
      await flushMicrotasks();

      expect(fp.panel.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(sel.popup.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(sel.popup.getAttribute('data-apogee-glass-role')).toBe('popover');
      expect(getOwnLeafPlate(sel.popup)?.style.borderRadius).toBe('8px');
      expect(sel.popup.getAttribute('data-apogee-popup-fade-host')).toBe('self');
      expect(sel.popup.getAttribute('data-apogee-popup-timing')).toBe('overlay');
      expect(sel.popup.getAttribute('data-apogee-popup-side')).toBe('bottom');
      expect(sel.popup.getAttribute('data-apogee-popup-motion')).toBe('1');
      expect(sel.popup.getAttribute('data-apogee-popup-phase')).toBe('starting');

      assertZeroNestedGlass();

      // Steady open
      sel.popup.removeAttribute('data-starting-style');
      await flushMicrotasks();
      raf!.flushAll();
      vi.advanceTimersByTime(400);
      raf!.flushAll();
      expect(sel.popup.getAttribute('data-apogee-popup-phase')).toBeNull();
      expect(sel.popup.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');

      // Exit retention: data-ending-style="" + data-closed="" keeps plate & enters 'ending' phase
      sel.popup.removeAttribute('data-open');
      sel.popup.setAttribute('data-closed', '');
      sel.popup.setAttribute('data-ending-style', '');
      await flushMicrotasks();
      raf!.flushAll();
      expect(sel.popup.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(getOwnLeafPlate(sel.popup)).not.toBeNull();
      expect(sel.popup.getAttribute('data-apogee-popup-phase')).toBe('ending');

      // Rapid reopen mid-exit -> stays attached and exits 'ending'
      sel.popup.removeAttribute('data-closed');
      sel.popup.setAttribute('data-open', '');
      await flushMicrotasks();
      raf!.flushAll();
      expect(sel.popup.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(sel.popup.getAttribute('data-apogee-popup-phase')).not.toBe('ending');

      // Final close (data-ending-style removed, data-closed remains) -> zero-residue detach
      sel.popup.removeAttribute('data-open');
      sel.popup.removeAttribute('data-ending-style');
      sel.popup.setAttribute('data-closed', '');
      await flushMicrotasks();
      raf!.flushAll();

      expect(sel.popup.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(sel.popup.getAttribute('data-apogee-glass-role')).toBeNull();
      expect(sel.popup.getAttribute('data-apogee-popup-fade-host')).toBeNull();
      expect(sel.popup.getAttribute('data-apogee-popup-phase')).toBeNull();
      expect(sel.popup.getAttribute('data-apogee-popup-motion')).toBeNull();
      expect(getOwnLeafPlate(sel.popup)).toBeNull();

      // FastPick remains intact alongside closed Select
      expect(fp.panel.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      assertZeroNestedGlass();
    });
  });

  describe('3. Prompt Composer / & @ Mention Popovers, secondary-sync race guard, direct mode, anti-false-positive & SmoothHeight', () => {
    it('mounts [role="listbox"][data-mention-menu] inside .surface-composer inside .agy-sheet as non-nested sibling of .surface-composer-card with starting->entering->steady motion, does NOT prematurely cancel starting on secondary sync before rAF, and honors reduced/off tiers', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const dom = mountBaseWorkbench();

      const h = trackHarness({ config: makeDefaultConfig({ theme: { motion: 'precision' } }) });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      // Composer card is already attached
      expect(dom.composerCard.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      const composerPlate = getOwnLeafPlate(dom.composerCard);
      expect(composerPlate).not.toBeNull();

      // 1. precision: dynamically insert [role="listbox"][data-mention-menu] inside .surface-composer (inside .agy-sheet)
      const slashMenu = buildMentionMenu({
        kind: 'mention',
        className: 'bottom-full rounded-2xl bg-card',
      });
      dom.composerOuter.appendChild(slashMenu.menu);

      // Flush microtasks ONLY (ZERO rAF yet!) -> synchronous pre-first-paint attachment + 'starting' phase
      await flushMicrotasks();

      expect(slashMenu.menu.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(slashMenu.menu.getAttribute('data-apogee-glass-role')).toBe('popover');
      const menuPlate = getOwnLeafPlate(slashMenu.menu);
      expect(menuPlate).not.toBeNull();
      expect(menuPlate!.getAttribute('data-apogee-glass-attached')).toBe('1');
      expect(menuPlate!.style.borderRadius).toBe('16px');
      expect(composerPlate!.contains(menuPlate!)).toBe(false);
      expect(menuPlate!.contains(composerPlate!)).toBe(false);

      expect(slashMenu.menu.getAttribute('data-apogee-popup-fade-host')).toBe('self');
      expect(slashMenu.menu.getAttribute('data-apogee-popup-timing')).toBe('overlay');
      expect(slashMenu.menu.getAttribute('data-apogee-popup-side')).toBe('top');
      expect(slashMenu.menu.getAttribute('data-apogee-popup-motion')).toBe('1');
      expect(slashMenu.menu.getAttribute('data-apogee-popup-phase')).toBe('starting');

      assertZeroNestedGlass();

      // CRITICAL SECONDARY-SYNC RACE GUARD:
      // Trigger a secondary sync BEFORE the mount rAF fires (e.g. React updates an option inside listbox + config update)!
      const extraOpt = document.createElement('div');
      extraOpt.setAttribute('role', 'option');
      extraOpt.textContent = '/compact';
      slashMenu.menu.appendChild(extraOpt);
      themeOpticsPlugin.onConfig?.(h.ctx.getConfig());
      await flushMicrotasks();

      // 'starting' MUST NOT have been prematurely cancelled before the mount rAF runs!
      expect(
        slashMenu.menu.getAttribute('data-apogee-popup-phase'),
        'secondary sync before mount rAF must NOT cancel starting phase'
      ).toBe('starting');

      // Now flush mount rAF -> transitions starting -> entering
      raf!.flushNext();
      if (slashMenu.menu.getAttribute('data-apogee-popup-phase') === 'starting') {
        raf!.flushNext();
      }
      expect(slashMenu.menu.getAttribute('data-apogee-popup-phase')).toBe('entering');

      // Advance settle timer -> steady (phase cleared, glass intact)
      vi.advanceTimersByTime(500);
      raf!.flushAll();
      expect(slashMenu.menu.getAttribute('data-apogee-popup-phase')).toBeNull();
      expect(slashMenu.menu.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');

      // Unmount slashMenu -> zero residue on detached node
      const removedSlashMenu = slashMenu.menu;
      removedSlashMenu.remove();
      await flushMicrotasks();
      raf!.flushAll();
      expect(removedSlashMenu.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(removedSlashMenu.getAttribute('data-apogee-popup-fade-host')).toBeNull();
      expect(removedSlashMenu.getAttribute('data-apogee-popup-phase')).toBeNull();
      expect(removedSlashMenu.getAttribute('data-apogee-popup-motion')).toBeNull();
      expect(getOwnLeafPlate(removedSlashMenu)).toBeNull();

      // 1b. data-placement="top" mention menu & self-scrolling [data-chat-mention-menu] enterOnMount motion + secondary-sync guard
      const topPlacementMenu = buildMentionMenu({
        kind: 'mention',
        placement: 'top',
        className: 'rounded-2xl bg-card',
        radius: '18px',
      });
      const dynamicChatMenu = buildMentionMenu({
        kind: 'chat-mention',
        className: 'bottom-full overflow-y-auto rounded-xl bg-card',
      });
      dom.composerOuter.append(topPlacementMenu.menu, dynamicChatMenu.menu);
      await flushMicrotasks();

      expect(topPlacementMenu.menu.getAttribute('data-apogee-popup-side')).toBe('top');
      expect(getOwnLeafPlate(topPlacementMenu.menu)?.style.borderRadius).toBe('18px');
      expect(topPlacementMenu.menu.getAttribute('data-apogee-popup-phase')).toBe('starting');

      expect(dynamicChatMenu.menu.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(dynamicChatMenu.menu.getAttribute('data-apogee-glass-role')).toBe('popover');
      expect(dynamicChatMenu.menu.getAttribute('data-apogee-glass-attached')).toBe('1');
      expect(dynamicChatMenu.menu.getAttribute('data-apogee-popup-fade-host')).toBe('self');
      expect(dynamicChatMenu.menu.getAttribute('data-apogee-popup-side')).toBe('top');
      expect(dynamicChatMenu.menu.getAttribute('data-apogee-popup-phase')).toBe('starting');

      // Secondary sync before mount rAF must NOT cancel starting on chat-mention-menu either
      themeOpticsPlugin.onConfig?.(h.ctx.getConfig());
      await flushMicrotasks();
      expect(dynamicChatMenu.menu.getAttribute('data-apogee-popup-phase')).toBe('starting');

      raf!.flushNext();
      if (dynamicChatMenu.menu.getAttribute('data-apogee-popup-phase') === 'starting') {
        raf!.flushNext();
      }
      expect(dynamicChatMenu.menu.getAttribute('data-apogee-popup-phase')).toBe('entering');
      vi.advanceTimersByTime(500);
      raf!.flushAll();
      expect(dynamicChatMenu.menu.getAttribute('data-apogee-popup-phase')).toBeNull();
      expect(topPlacementMenu.menu.getAttribute('data-apogee-popup-phase')).toBeNull();

      topPlacementMenu.menu.remove();
      dynamicChatMenu.menu.remove();
      await flushMicrotasks();
      raf!.flushAll();

      // 2. reduced: zero-transform child crossfade (starting -> entering -> steady)
      const reducedCfg = makeDefaultConfig({ theme: { motion: 'reduced' } });
      h.setConfig(reducedCfg);
      themeOpticsPlugin.onConfig?.(reducedCfg);
      raf!.flushAll();
      expect(document.documentElement.getAttribute('data-apogee-motion')).toBe('reduced');

      const reducedMenu = buildMentionMenu({
        kind: 'mention',
        placement: 'bottom',
        className: 'rounded-2xl bg-card',
      });
      dom.composerOuter.appendChild(reducedMenu.menu);
      await flushMicrotasks();

      expect(reducedMenu.menu.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(reducedMenu.menu.getAttribute('data-apogee-popup-fade-host')).toBe('self');
      expect(reducedMenu.menu.getAttribute('data-apogee-popup-side')).toBe('bottom');
      expect(reducedMenu.menu.getAttribute('data-apogee-popup-phase')).toBe('starting');

      raf!.flushNext();
      if (reducedMenu.menu.getAttribute('data-apogee-popup-phase') === 'starting') {
        raf!.flushNext();
      }
      expect(reducedMenu.menu.getAttribute('data-apogee-popup-phase')).toBe('entering');
      vi.advanceTimersByTime(400);
      raf!.flushAll();
      expect(reducedMenu.menu.getAttribute('data-apogee-popup-phase')).toBeNull();
      reducedMenu.menu.remove();
      await flushMicrotasks();
      raf!.flushAll();

      // 3. off: instant steady (ZERO starting/entering phase)
      const offCfg = makeDefaultConfig({ theme: { motion: 'off' } });
      h.setConfig(offCfg);
      themeOpticsPlugin.onConfig?.(offCfg);
      raf!.flushAll();
      expect(document.documentElement.getAttribute('data-apogee-motion')).toBe('off');

      const offMenu = buildMentionMenu({ kind: 'mention', className: 'bottom-full rounded-2xl' });
      dom.composerOuter.appendChild(offMenu.menu);
      await flushMicrotasks();

      expect(offMenu.menu.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(getOwnLeafPlate(offMenu.menu)).not.toBeNull();
      expect(offMenu.menu.getAttribute('data-apogee-popup-phase')).toBeNull();
      raf!.flushAll();
      expect(offMenu.menu.getAttribute('data-apogee-popup-phase')).toBeNull();
    });

    it('mounts [role="listbox"][data-chat-mention-menu] in scroll-preserving direct mode (zero prepended leaf-plate inside option children, 12px fallback, SmoothHeight disabled) while enabling SmoothHeight on [data-mention-menu]', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const origWinRO = window.ResizeObserver;
      const origGlobalRO = globalThis.ResizeObserver;
      const origAnimate = HTMLElement.prototype.animate;

      const roInstances: Array<{ cb: ResizeObserverCallback; targets: Set<Element> }> = [];
      class ControlledRO {
        private readonly rec: { cb: ResizeObserverCallback; targets: Set<Element> };
        constructor(cb: ResizeObserverCallback) {
          this.rec = { cb, targets: new Set<Element>() };
          roInstances.push(this.rec);
        }
        observe(target: Element): void {
          this.rec.targets.add(target);
        }
        unobserve(target: Element): void {
          this.rec.targets.delete(target);
        }
        disconnect(): void {
          this.rec.targets.clear();
        }
      }

      const animCalls = new Map<HTMLElement, Array<KeyframeAnimationOptions | number | undefined>>();
      HTMLElement.prototype.animate = vi.fn(function (
        this: HTMLElement,
        _kf: Keyframe[] | PropertyIndexedKeyframes | null,
        opts?: KeyframeAnimationOptions | number
      ) {
        const list = animCalls.get(this) ?? [];
        list.push(opts);
        animCalls.set(this, list);
        return {
          playState: 'running',
          currentTime: 0,
          cancel: vi.fn(),
          finish: vi.fn(),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        } as unknown as Animation;
      });
      window.ResizeObserver = ControlledRO as unknown as typeof ResizeObserver;
      globalThis.ResizeObserver = ControlledRO as unknown as typeof ResizeObserver;

      const fireResize = (el: HTMLElement, width: number, height: number) => {
        mockRect(el, { top: 560, left: 420, width, height });
        const entry = {
          target: el,
          borderBoxSize: [{ inlineSize: width, blockSize: height }],
          contentBoxSize: [{ inlineSize: width, blockSize: height }],
          contentRect: { width, height, top: 0, left: 0, right: width, bottom: height, x: 0, y: 0 },
        } as unknown as ResizeObserverEntry;
        for (const inst of roInstances) {
          if (inst.targets.has(el)) inst.cb([entry], {} as ResizeObserver);
        }
      };

      try {
        const dom = mountBaseWorkbench();
        const h = trackHarness({ config: makeDefaultConfig({ theme: { motion: 'precision' } }) });
        const ac = trackAc();
        themeOpticsPlugin.mount(h.ctx, ac.signal);
        raf!.flushAll();

        // Mount [role="listbox"][data-chat-mention-menu] AND [role="listbox"][data-mention-menu]
        const chatMenu = buildMentionMenu({
          kind: 'chat-mention',
          className: 'bottom-full overflow-y-auto rounded-xl bg-card',
          rect: { top: 560, left: 420, width: 320, height: 220 },
        });
        const slashMenu = buildMentionMenu({
          kind: 'mention',
          className: 'bottom-full rounded-2xl bg-card',
          rect: { top: 560, left: 780, width: 320, height: 220 },
        });
        dom.composerOuter.append(chatMenu.menu, slashMenu.menu);

        await flushMicrotasks();
        raf!.flushAll();
        vi.advanceTimersByTime(500);
        raf!.flushAll();

        // Chat mention menu: direct mount (no data-apogee-glass-host='leaf-plate'), ZERO prepended leaf plate inside option list, scroll intact
        expect(chatMenu.menu.getAttribute('data-apogee-glass-host')).toBeNull();
        expect(chatMenu.menu.getAttribute('data-apogee-glass-role')).toBe('popover');
        expect(chatMenu.menu.getAttribute('data-apogee-glass-attached')).toBe('1');
        expect(getOwnLeafPlate(chatMenu.menu)).toBeNull();
        expect(chatMenu.menu.querySelector('[data-apogee-glass-plate="1"]')).toBeNull();
        expect(chatMenu.menu.children[0]).toBe(chatMenu.optionsEls[0]);
        expect(chatMenu.menu.style.overflowY).toBe('auto');

        // Slash mention menu: leaf-plate mount
        expect(slashMenu.menu.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        expect(getOwnLeafPlate(slashMenu.menu)).not.toBeNull();

        // Seed RO measurements, then resize both vertically with constant width
        fireResize(chatMenu.menu, 320, 220);
        fireResize(slashMenu.menu, 320, 220);
        animCalls.clear();

        fireResize(chatMenu.menu, 320, 140);
        fireResize(slashMenu.menu, 320, 140);

        // Chat mention menu has disableSmoothHeight: true -> ZERO WAAPI animations!
        expect(animCalls.get(chatMenu.menu) ?? []).toHaveLength(0);
        // Slash mention menu uses SmoothHeight -> linear(...) spring animation!
        const slashAnims = animCalls.get(slashMenu.menu) ?? [];
        expect(slashAnims.length).toBeGreaterThanOrEqual(1);
        expect(String((slashAnims[0] as KeyframeAnimationOptions | undefined)?.easing ?? '')).toContain(
          'linear('
        );

        assertZeroNestedGlass();
      } finally {
        window.ResizeObserver = origWinRO;
        globalThis.ResizeObserver = origGlobalRO;
        HTMLElement.prototype.animate = origAnimate;
      }
    });

    it('CRITICAL ANTI-FALSE-POSITIVE: bare <div data-mention-menu=""> inside [data-hover-card-popup] NEVER receives Soft Glass, popup motion attrs, or causes nested glass', async () => {
      const dom = mountBaseWorkbench();

      const portal = document.createElement('div');
      portal.setAttribute('data-base-ui-portal', '');
      const hoverPopup = document.createElement('div');
      hoverPopup.setAttribute('data-hover-card-popup', '');
      hoverPopup.setAttribute('data-open', '');
      hoverPopup.setAttribute('data-side', 'top');
      hoverPopup.className = 'agy-overlay surface-glass rounded-xl';
      mockRect(hoverPopup, { top: 220, left: 420, width: 320, height: 180 });

      const bareMentionInHover = document.createElement('div');
      bareMentionInHover.setAttribute('data-mention-menu', '');
      bareMentionInHover.className = 'bottom-full';
      bareMentionInHover.textContent = 'Hover mention detail';
      mockRect(bareMentionInHover, { top: 230, left: 430, width: 300, height: 120 });
      hoverPopup.appendChild(bareMentionInHover);
      portal.appendChild(hoverPopup);

      // Bare <div data-mention-menu=""> directly inside .surface-composer (no role="listbox")
      const bareMentionInComposer = document.createElement('div');
      bareMentionInComposer.setAttribute('data-mention-menu', '');
      bareMentionInComposer.className = 'bottom-full';
      mockRect(bareMentionInComposer, { top: 620, left: 420, width: 300, height: 140 });
      dom.composerOuter.appendChild(bareMentionInComposer);

      document.body.appendChild(portal);

      const h = trackHarness({ config: makeDefaultConfig({ theme: { motion: 'precision' } }) });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      // Hover card attaches cleanly
      expect(hoverPopup.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(getOwnLeafPlate(hoverPopup)).not.toBeNull();

      // Bare [data-mention-menu] nodes MUST remain 100% untouched!
      for (const bare of [bareMentionInHover, bareMentionInComposer]) {
        expect(bare.getAttribute('data-apogee-glass-host')).toBeNull();
        expect(bare.getAttribute('data-apogee-glass-role')).toBeNull();
        expect(bare.getAttribute('data-apogee-glass-attached')).toBeNull();
        expect(bare.getAttribute('data-apogee-popup-fade-host')).toBeNull();
        expect(bare.getAttribute('data-apogee-popup-phase')).toBeNull();
        expect(bare.getAttribute('data-apogee-popup-motion')).toBeNull();
        expect(getOwnLeafPlate(bare)).toBeNull();
      }

      // Dynamically inserting a bare <div data-mention-menu=""> inside hoverPopup also leaves it untouched
      const lateBare = document.createElement('div');
      lateBare.setAttribute('data-mention-menu', '');
      mockRect(lateBare, { top: 260, left: 430, width: 280, height: 60 });
      hoverPopup.appendChild(lateBare);
      await flushMicrotasks();
      raf!.flushAll();

      expect(lateBare.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(lateBare.getAttribute('data-apogee-popup-fade-host')).toBeNull();
      expect(getOwnLeafPlate(lateBare)).toBeNull();

      assertZeroNestedGlass();
    });
  });

  describe('4. Zero-residue teardown on unmount, stage disable, and plugin abort()', () => {
    it('leaves 0 DOM nodes, 0 data-apogee-* attributes, 0 refcounts, and 0 dangling timers/rAF writes after aborting mid-animation across FastPick, Select, Mention, and ChatMention', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const dom = mountBaseWorkbench();

      const fpPortal = document.createElement('div');
      fpPortal.setAttribute('data-base-ui-portal', '');
      const selPortal = document.createElement('div');
      selPortal.setAttribute('data-base-ui-portal', '');
      document.body.append(fpPortal, selPortal);

      const h = trackHarness({ config: makeDefaultConfig({ theme: { motion: 'precision' } }) });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      // Mount all 4 surface types simultaneously and leave them mid-'starting' (pending rAFs & timers!)
      const fp = buildFastPickModal({ variant: 'both', wrapperDepth: 2 });
      const sel = buildSelectPopup({ open: true, starting: true, side: 'bottom' });
      const slashMenu = buildMentionMenu({ kind: 'mention', className: 'bottom-full rounded-2xl' });
      const chatMenu = buildMentionMenu({ kind: 'chat-mention', className: 'bottom-full overflow-y-auto rounded-xl' });

      fpPortal.appendChild(fp.root);
      selPortal.appendChild(sel.positioner);
      dom.composerOuter.append(slashMenu.menu, chatMenu.menu);

      await flushMicrotasks();

      expect(fp.panel.getAttribute('data-apogee-dialog-phase')).toBe('starting');
      expect(sel.popup.getAttribute('data-apogee-popup-phase')).toBe('starting');
      expect(slashMenu.menu.getAttribute('data-apogee-popup-phase')).toBe('starting');
      expect(chatMenu.menu.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(chatMenu.menu.getAttribute('data-apogee-glass-role')).toBe('popover');
      expect(chatMenu.menu.getAttribute('data-apogee-glass-attached')).toBe('1');
      expect(getSharedSoftGlassRefCount(document)).toBe(1);

      // Disable stage -> zero residue across all 4 surfaces
      const disabledCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } });
      h.setConfig(disabledCfg);
      themeOpticsPlugin.onConfig?.(disabledCfg);
      raf!.flushAll();
      vi.advanceTimersByTime(600);
      raf!.flushAll();

      for (const el of [fp.panel, sel.popup, slashMenu.menu, chatMenu.menu]) {
        expect(el.getAttribute('data-apogee-glass-host')).toBeNull();
        expect(el.getAttribute('data-apogee-glass-attached')).toBeNull();
        expect(el.getAttribute('data-apogee-dialog-phase')).toBeNull();
        expect(el.getAttribute('data-apogee-popup-fade-host')).toBeNull();
        expect(el.getAttribute('data-apogee-popup-phase')).toBeNull();
        expect(el.getAttribute('data-apogee-popup-motion')).toBeNull();
        expect(getOwnLeafPlate(el)).toBeNull();
      }
      expect(fp.wrapper.getAttribute('data-apogee-modal-wrapper')).toBeNull();

      // Re-enable stage and abort MID-animation!
      const activeCfg = makeDefaultConfig({ theme: { motion: 'precision' } });
      h.setConfig(activeCfg);
      themeOpticsPlugin.onConfig?.(activeCfg);
      await flushMicrotasks();

      ac.abort();

      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
      expect(collectAllApogeeAttributes()).toEqual([]);
      expect(getSharedSoftGlassRefCount(document)).toBe(0);

      // Flush all pending rAFs, advance timers, AND insert fresh surfaces post-abort -> MUST write nothing!
      raf!.flushAll();
      vi.advanceTimersByTime(2000);
      raf!.flushAll();

      const postFp = buildFastPickModal({ variant: 'both' });
      const postSel = buildSelectPopup({ open: true });
      const postMention = buildMentionMenu({ kind: 'mention' });
      fpPortal.appendChild(postFp.root);
      selPortal.appendChild(postSel.positioner);
      dom.composerOuter.appendChild(postMention.menu);

      await flushMicrotasks();
      raf!.flushAll();
      vi.advanceTimersByTime(1000);

      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
      expect(collectAllApogeeAttributes()).toEqual([]);
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
    });
  });

  describe('5. CSS invariants (raw & LightningCSS-minified theme.css)', () => {
    it('neutralizes native .animate-slideIn when data-apogee-popup-motion="1", enforces Backdrop-Root-free reduced motion (zero spatial transform), and preserves strict boundary rules in raw & minified CSS', () => {
      const rawNoComments = stripCssComments(REAL_THEME_CSS);
      const { code } = lightningTransform({
        filename: 'theme.css',
        code: Buffer.from(REAL_THEME_CSS, 'utf8'),
        minify: true,
      });
      const minified = Buffer.from(code).toString('utf8');

      // Hard architectural CSS boundary invariants
      for (const css of [rawNoComments, minified]) {
        expect(css.length).toBeGreaterThan(500);
        expect(css).not.toMatch(/data-testid\s*=/i);
        expect(css).not.toMatch(/(?:^|[^\w-])\.agy-/);
        expect(css).not.toMatch(/@keyframes\b/i);
        expect(css).not.toMatch(/@property\b/i);
        expect(css).not.toMatch(/border-radius\s*:/i);
        expect(css).not.toMatch(/backdrop-filter\s*:\s*blur\(/i);
      }

      // Extract rules matching data-apogee-popup-motion
      const ruleRe = /([^{}]+)\{([^{}]+)\}/g;
      const extractRules = (css: string): Array<{ selector: string; body: string }> => {
        const out: Array<{ selector: string; body: string }> = [];
        let m: RegExpExecArray | null;
        while ((m = ruleRe.exec(css)) !== null) {
          out.push({ selector: m[1].trim(), body: m[2].trim() });
        }
        return out;
      };

      for (const [label, css] of [
        ['raw', rawNoComments],
        ['minified', minified],
      ] as const) {
        const rules = extractRules(css);

        // 1. Native .animate-slideIn MUST be neutralized when data-apogee-popup-motion='1'
        const motionAnimationDisableRules = rules.filter(
          (r) =>
            /\[data-apogee-popup-motion=['"]?1['"]?\]/.test(r.selector) &&
            /animation(?:-name)?\s*:\s*none\s*!important/i.test(r.body)
        );
        expect(
          motionAnimationDisableRules.length,
          `${label}: missing animation: none !important neutralization for [data-apogee-popup-motion='1'] (prevents .animate-slideIn from fighting @apogee/motion)`
        ).toBeGreaterThanOrEqual(1);

        // Verify a real DOM element with class="animate-slideIn" and data-apogee-popup-motion="1" actually matches at least one neutralization selector!
        const probeEl = document.createElement('div');
        probeEl.className = 'agy-overlay surface-glass bg-card rounded-lg animate-slideIn';
        probeEl.setAttribute('data-select-popup', '');
        probeEl.setAttribute('data-apogee-popup-fade-host', 'self');
        probeEl.setAttribute('data-apogee-popup-motion', '1');
        probeEl.setAttribute('data-apogee-popup-phase', 'starting');
        probeEl.setAttribute('data-apogee-popup-side', 'bottom');
        document.documentElement.setAttribute('data-apogee-active', '1');
        document.documentElement.setAttribute('data-apogee-stage-active', '1');
        document.body.appendChild(probeEl);
        try {
          const matched = motionAnimationDisableRules.some((r) => {
            try {
              return probeEl.matches(r.selector);
            } catch {
              return false;
            }
          });
          expect(
            matched,
            `${label}: [data-select-popup].animate-slideIn[data-apogee-popup-motion='1'] failed to match any animation-neutralizing selector`
          ).toBe(true);
        } finally {
          probeEl.remove();
          document.documentElement.removeAttribute('data-apogee-active');
          document.documentElement.removeAttribute('data-apogee-stage-active');
        }

        // 2. MotionTier 'reduced' must suppress spatial transform on popup motion (zero-transform crossfade)
        const reducedTransformSuppression = rules.filter(
          (r) =>
            /\[data-apogee-motion=['"]?reduced['"]?\]/.test(r.selector) &&
            /\[data-apogee-popup-motion=['"]?1['"]?\]/.test(r.selector) &&
            /transform\s*:\s*none\s*!important/i.test(r.body)
        );
        // Or reduced omits data-apogee-popup-motion / resets transform via [data-apogee-motion='reduced']
        const reducedPopupRules = rules.filter(
          (r) =>
            /\[data-apogee-motion=['"]?reduced['"]?\]/.test(r.selector) &&
            (/data-apogee-popup-motion/.test(r.selector) || /data-apogee-popup-fade-host/.test(r.selector))
        );
        expect(
          reducedTransformSuppression.length > 0 || reducedPopupRules.length > 0,
          `${label}: missing reduced-motion popup zero-transform rule`
        ).toBe(true);
      }
    });
  });
});
