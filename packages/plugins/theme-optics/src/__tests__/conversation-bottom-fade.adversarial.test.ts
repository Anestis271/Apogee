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
import type {
  AdaptivePalette,
  ApogeeConfig,
  SurfaceRole,
  WallpaperStatus,
} from '@apogee/protocol';
import {
  clearSoftGlassModuleCaches,
  getSharedSoftGlassEngine,
  getSharedSoftGlassRefCount,
  releaseSharedSoftGlassEngine,
} from '@apogee/soft-glass';
import themeOpticsPlugin from '../index';

const REAL_THEME_CSS = fs.readFileSync(path.resolve(import.meta.dirname, '../theme.css'), 'utf8');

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
      source: { kind: 'none' },
      readabilityVeil: 0,
      pixelated: false,
      maxFps: 30,
      pauseOnBlur: true,
      pauseOnStreaming: true,
      auroraRipple: {
        frameRate: 'native',
        auroraIntensity: 0.3,
        dotWaveIntensity: 0.35,
        matrixOpacity: 0.4,
        motionSpeed: 1.0,
        edgeAurora: true,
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
      locale: 'zh-CN',
      localizeSwarm: true,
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

function makeWallpaperStatus(overrides?: Partial<WallpaperStatus>): WallpaperStatus {
  return {
    workerRunning: false,
    paused: true,
    activeFps: 0,
    mediaUrl: null,
    backend: 'off',
    lastError: null,
    ...overrides,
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
}

interface ScrollState {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

function attachScrollMetrics(vp: HTMLElement, initial: ScrollState): ScrollState {
  const state: ScrollState = { ...initial };
  Object.defineProperty(vp, 'scrollTop', {
    configurable: true,
    get: () => state.scrollTop,
    set: (v: number) => {
      state.scrollTop = v;
    },
  });
  Object.defineProperty(vp, 'scrollHeight', {
    configurable: true,
    get: () => state.scrollHeight,
  });
  Object.defineProperty(vp, 'clientHeight', {
    configurable: true,
    get: () => state.clientHeight,
  });
  return state;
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
    now = nowMs ?? now + 40;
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
    flushAll: (maxSteps = 8, stepMs = 40) => {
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

function installWebgl2And2DMock() {
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
  let dataUrlSeq = 0;
  const glByCanvas = new WeakMap<HTMLCanvasElement, WebGL2RenderingContext>();
  const ctx2dByCanvas = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();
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
        TRIANGLE_STRIP: 0x0005,
        TRIANGLES: 0x0004,
        BLEND: 0x0be2,
        SCISSOR_TEST: 0x0c11,
        ONE: 1,
        ONE_MINUS_SRC_ALPHA: 0x0303,
        SRC_ALPHA: 0x0302,
        COLOR_BUFFER_BIT: 0x4000,
        TEXTURE_2D: 0x0de1,
        TEXTURE0: 0x84c0,
        TEXTURE1: 0x84c1,
        RGBA: 0x1908,
        UNSIGNED_BYTE: 0x1401,
        UNPACK_ALIGNMENT: 0x0cf5,
        ZERO: 0,
        MAX_TEXTURE_SIZE: 0x0d33,
        TEXTURE_MIN_FILTER: 0x2801,
        TEXTURE_MAG_FILTER: 0x2800,
        TEXTURE_WRAP_S: 0x2802,
        TEXTURE_WRAP_T: 0x2803,
        LINEAR: 0x2601,
        REPEAT: 0x2901,
        CLAMP_TO_EDGE: 0x812f,
        createShader: vi.fn(() => ({})),
        shaderSource: vi.fn(),
        compileShader: vi.fn(),
        getShaderParameter: vi.fn(() => true),
        getShaderInfoLog: vi.fn(() => ''),
        deleteShader: vi.fn(),
        createProgram: vi.fn(() => ({})),
        attachShader: vi.fn(),
        linkProgram: vi.fn(),
        getProgramParameter: vi.fn(() => true),
        getProgramInfoLog: vi.fn(() => ''),
        deleteProgram: vi.fn(),
        createBuffer: vi.fn(() => ({})),
        bindBuffer: vi.fn(),
        bufferData: vi.fn(),
        deleteBuffer: vi.fn(),
        createVertexArray: vi.fn(() => ({})),
        bindVertexArray: vi.fn(),
        deleteVertexArray: vi.fn(),
        getAttribLocation: vi.fn(() => 0),
        enableVertexAttribArray: vi.fn(),
        vertexAttribPointer: vi.fn(),
        createTexture: vi.fn(() => ({})),
        activeTexture: vi.fn(),
        bindTexture: vi.fn(),
        texParameteri: vi.fn(),
        texImage2D: vi.fn(),
        deleteTexture: vi.fn(),
        pixelStorei: vi.fn(),
        getUniformLocation: vi.fn((_p: unknown, name: string) => ({ name }) as unknown as WebGLUniformLocation),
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
    return `data:image/png;base64,${btoa(`bottom-fade-mock-${dataUrlSeq}`)}`;
  }) as unknown as typeof HTMLCanvasElement.prototype.toDataURL;

  return {
    restore(): void {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      HTMLCanvasElement.prototype.toDataURL = origToDataURL;
    },
  };
}

function createHarness(options?: {
  config?: ApogeeConfig;
  surfaceRole?: SurfaceRole;
  adaptivePalette?: AdaptivePalette | null;
  wallpaperStatus?: WallpaperStatus;
}) {
  let config = options?.config ?? makeDefaultConfig();
  let adaptivePalette = options?.adaptivePalette ?? null;
  let wallpaperStatus = options?.wallpaperStatus ?? makeWallpaperStatus();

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
    getWallpaperStatus: () => wallpaperStatus,
    getAdaptivePalette: () => adaptivePalette,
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
    fontLoader,
    setConfig(next: ApogeeConfig) {
      config = next;
    },
    setAdaptive(next: AdaptivePalette | null) {
      adaptivePalette = next;
    },
    setWallpaperStatus(next: WallpaperStatus) {
      wallpaperStatus = next;
    },
    dispose() {
      domHub.dispose();
      perf.dispose();
      fontLoader.dispose();
    },
  };
}

function mountAntigravityWorkbenchDom() {
  const shell = document.createElement('div');
  shell.className = 'agy-shell';

  const insetShell = document.createElement('div');
  insetShell.className = 'agy-inset-shell';
  insetShell.style.setProperty('--card-radius', '12px');

  const sidebarNav = document.createElement('div');
  sidebarNav.setAttribute('role', 'navigation');
  sidebarNav.className = 'bg-sidebar';
  mockRect(sidebarNav, { top: 0, left: 0, width: 315, height: 1002 });

  const sheet = document.createElement('div');
  sheet.className = 'agy-sheet';
  mockRect(sheet, { top: 0, left: 316, width: 1595, height: 1002 });

  const header = document.createElement('div');
  header.setAttribute('data-main-content-header', 'true');
  mockRect(header, { top: 0, left: 316, width: 1595, height: 46 });

  const mainBody = document.createElement('div');
  mainBody.setAttribute('data-main-content-body', 'true');
  mockRect(mainBody, { top: 46, left: 316, width: 1595, height: 956 });

  const convView = document.createElement('div');
  convView.setAttribute('data-testid', 'conversation-view');
  const autoScroll = document.createElement('div');
  autoScroll.setAttribute('data-testid', 'autoscroll-viewport');
  convView.appendChild(autoScroll);

  const composerOuter = document.createElement('div');
  composerOuter.className = 'surface-composer';
  const composerCard = document.createElement('div');
  composerCard.className = 'surface-composer-card';
  composerCard.style.borderRadius = '20px';
  mockRect(composerCard, { top: 980, left: 480, width: 960, height: 80 });
  composerOuter.appendChild(composerCard);

  mainBody.append(convView, composerOuter);
  sheet.append(header, mainBody);
  insetShell.append(sidebarNav, sheet);
  shell.appendChild(insetShell);
  document.body.appendChild(shell);

  return {
    shell,
    insetShell,
    sidebarNav,
    sheet,
    header,
    mainBody,
    convView,
    autoScroll,
    composerOuter,
    composerCard,
  };
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractCssRuleBlocks(css: string): Array<{ selector: string; body: string }> {
  const out: Array<{ selector: string; body: string }> = [];
  let i = 0;
  const len = css.length;
  while (i < len) {
    const open = css.indexOf('{', i);
    if (open === -1) break;
    const selector = css.slice(i, open).trim();
    let depth = 1;
    let j = open + 1;
    while (j < len && depth > 0) {
      if (css[j] === '{') depth += 1;
      else if (css[j] === '}') depth -= 1;
      j += 1;
    }
    const body = css.slice(open + 1, j - 1).trim();
    if (selector.startsWith('@')) {
      out.push(...extractCssRuleBlocks(body));
    } else {
      out.push({ selector, body });
    }
    i = j;
  }
  return out;
}

function assertNoFadeOnAncestors(el: HTMLElement, contextLabel: string): void {
  let ancestor: HTMLElement | null = el.parentElement;
  while (ancestor) {
    expect(
      ancestor.getAttribute('data-apogee-bottom-fade'),
      `${contextLabel}: ancestor ${ancestor.tagName}#${ancestor.id}[data-testid=${ancestor.getAttribute('data-testid')}] MUST NOT receive data-apogee-bottom-fade`
    ).toBeNull();
    expect(
      ancestor.getAttribute('data-apogee-top-fade'),
      `${contextLabel}: ancestor ${ancestor.tagName}#${ancestor.id}[data-testid=${ancestor.getAttribute('data-testid')}] MUST NOT receive data-apogee-top-fade`
    ).toBeNull();
    expect(ancestor.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('');
    expect(ancestor.style.getPropertyValue('--apogee-bottom-fade-end')).toBe('');
    ancestor = ancestor.parentElement;
  }
}

function parsePxVar(el: HTMLElement, prop: string): number {
  const raw = el.style.getPropertyValue(prop).trim();
  expect(raw, `${prop} should be a numeric px value, got "${raw}"`).toMatch(/^-?\d+(?:\.\d+)?px$/);
  const val = Number.parseFloat(raw);
  expect(Number.isFinite(val), `${prop} must be finite`).toBe(true);
  return val;
}

describe('Conversation bottom-edge fade (adversarial black-box suite)', () => {
  const activeControllers: AbortController[] = [];
  const activeHarnesses: Array<ReturnType<typeof createHarness>> = [];
  let raf: RafController | null = null;

  async function flushMicrotasks(rounds = 6): Promise<void> {
    for (let i = 0; i < rounds; i += 1) {
      await Promise.resolve();
    }
  }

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

  async function dispatchScroll(vp: HTMLElement): Promise<void> {
    vp.dispatchEvent(new Event('scroll'));
    raf!.flushAll(6);
    await flushMicrotasks(6);
  }

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    document.documentElement.removeAttribute('style');
    document.documentElement.className = '';
    delete document.documentElement.dataset.theme;
    for (const attr of Array.from(document.documentElement.attributes)) {
      if (attr.name.startsWith('data-apogee-')) {
        document.documentElement.removeAttribute(attr.name);
      }
    }
    setViewportSize(1911, 1002);
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 1 });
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
    raf?.restore();
    raf = null;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 1 });
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  // ===========================================================================
  // 1. CSS Invariants (Raw & LightningCSS-Minified)
  // ===========================================================================
  it('1. CSS invariants (raw & LightningCSS-minified): zero forbidden selectors/rules, active-stage bottom-fade mask, and higher-specificity 4-stop compound rule ordered AFTER single-edge rules', () => {
    const rawNoComments = stripCssComments(REAL_THEME_CSS);
    const minified = new TextDecoder().decode(
      lightningTransform({
        filename: 'theme.css',
        code: Buffer.from(REAL_THEME_CSS, 'utf8'),
        minify: true,
      }).code
    );

    const hasTopAttr = (sel: string) => /\[data-apogee-top-fade\s*=\s*['"]?1['"]?\]/i.test(sel);
    const hasBottomAttr = (sel: string) => /\[data-apogee-bottom-fade\s*=\s*['"]?1['"]?\]/i.test(sel);
    const hasActiveStageScope = (sel: string) =>
      /data-apogee-active\s*=\s*['"]?1['"]?/i.test(sel) &&
      /data-apogee-stage-active\s*=\s*['"]?1['"]?/i.test(sel);

    for (const [label, css] of [
      ['raw', rawNoComments],
      ['minified', minified],
    ] as const) {
      // Global hard boundaries
      expect(css, `${label}: zero data-testid=`).not.toMatch(/data-testid\s*=/i);
      expect(css, `${label}: zero .agy-`).not.toMatch(/(?:^|[^\w-])\.agy-/);
      expect(css, `${label}: zero @keyframes`).not.toMatch(/@keyframes\b/i);
      expect(css, `${label}: zero @property`).not.toMatch(/@property\b/i);
      expect(css, `${label}: zero border-radius:`).not.toMatch(/border-radius\s*:/i);

      const rules = extractCssRuleBlocks(css);

      // backdrop-unlock remains Backdrop-Root-free
      const unlockRule = rules.find(
        (r) =>
          /\[data-apogee-backdrop-unlock\s*=\s*['"]?1['"]?\]/i.test(r.selector) &&
          /(?:^|;)\s*isolation\s*:\s*auto\s*!important/i.test(r.body) &&
          /(?:^|;)\s*mask-image\s*:\s*none\s*!important/i.test(r.body)
      );
      expect(unlockRule, `${label}: backdrop-unlock isolation:auto & mask-image:none`).toBeDefined();

      // Single-edge top fade rule
      const topRuleIdx = rules.findIndex(
        (r) =>
          hasTopAttr(r.selector) &&
          !hasBottomAttr(r.selector) &&
          /(?:^|;)\s*mask-image\s*:\s*linear-gradient\(/i.test(r.body)
      );
      expect(topRuleIdx, `${label}: single-edge [data-apogee-top-fade='1'] rule`).toBeGreaterThanOrEqual(0);
      const topRule = rules[topRuleIdx]!;
      expect(hasActiveStageScope(topRule.selector), `${label}: top rule active-stage scoped`).toBe(true);

      // Single-edge bottom fade rule
      const bottomRuleIdx = rules.findIndex(
        (r) =>
          hasBottomAttr(r.selector) &&
          !hasTopAttr(r.selector) &&
          /(?:^|;)\s*mask-image\s*:\s*linear-gradient\(/i.test(r.body)
      );
      expect(bottomRuleIdx, `${label}: single-edge [data-apogee-bottom-fade='1'] rule`).toBeGreaterThanOrEqual(0);
      const bottomRule = rules[bottomRuleIdx]!;
      expect(hasActiveStageScope(bottomRule.selector), `${label}: bottom rule active-stage scoped`).toBe(true);

      const bottomMaskMatch = bottomRule.body.match(/(?:^|;)\s*mask-image\s*:\s*([^;]+)\s*!important/i);
      expect(bottomMaskMatch, `${label}: bottom mask-image !important`).not.toBeNull();
      const bottomMaskVal = bottomMaskMatch![1]!;
      expect(bottomMaskVal).toMatch(/^linear-gradient\(/i);
      expect(bottomMaskVal).not.toContain('--apogee-top-fade-');
      // Opaque #000 at --apogee-bottom-fade-start -> transparent/#0000 at --apogee-bottom-fade-end
      // Allow balanced nested parens (e.g. calc(100% - 28px)) inside var(..., fallback).
      const varArg = '(?:[^()]+|\\([^()]*\\))+';
      expect(bottomMaskVal, `${label}: bottom mask opaque->transparent stop order`).toMatch(
        new RegExp(
          `#000(?:000)?\\s+var\\(\\s*--apogee-bottom-fade-start\\s*,${varArg}\\)\\s*,\\s*(?:transparent|#0000|rgba\\(\\s*0\\s*,\\s*0\\s*,\\s*0\\s*,\\s*0\\s*\\))\\s+var\\(\\s*--apogee-bottom-fade-end\\s*,${varArg}\\)`,
          'i'
        )
      );

      // Compound top + bottom fade rule
      const compoundRuleIdx = rules.findIndex(
        (r) =>
          hasTopAttr(r.selector) &&
          hasBottomAttr(r.selector) &&
          /(?:^|;)\s*mask-image\s*:\s*linear-gradient\(/i.test(r.body)
      );
      expect(
        compoundRuleIdx,
        `${label}: compound [data-apogee-top-fade='1'][data-apogee-bottom-fade='1'] rule`
      ).toBeGreaterThanOrEqual(0);
      const compoundRule = rules[compoundRuleIdx]!;
      expect(hasActiveStageScope(compoundRule.selector), `${label}: compound rule active-stage scoped`).toBe(true);

      // Ordering invariant: compound rule MUST appear AFTER both single-edge rules
      expect(
        compoundRuleIdx,
        `${label}: compound rule must appear after single-edge top-fade rule`
      ).toBeGreaterThan(topRuleIdx);
      expect(
        compoundRuleIdx,
        `${label}: compound rule must appear after single-edge bottom-fade rule`
      ).toBeGreaterThan(bottomRuleIdx);

      // Compound 4-stop gradient order & alpha semantics
      const compoundMaskMatch = compoundRule.body.match(/(?:^|;)\s*mask-image\s*:\s*([^;]+)\s*!important/i);
      expect(compoundMaskMatch, `${label}: compound mask-image !important`).not.toBeNull();
      const compoundMaskVal = compoundMaskMatch![1]!;
      expect(compoundMaskVal).toMatch(/^linear-gradient\(/i);

      const idxTopStart = compoundMaskVal.indexOf('--apogee-top-fade-start');
      const idxTopEnd = compoundMaskVal.indexOf('--apogee-top-fade-end');
      const idxBottomStart = compoundMaskVal.indexOf('--apogee-bottom-fade-start');
      const idxBottomEnd = compoundMaskVal.indexOf('--apogee-bottom-fade-end');
      expect(idxTopStart, `${label}: --apogee-top-fade-start present`).toBeGreaterThan(-1);
      expect(idxTopEnd, `${label}: --apogee-top-fade-end after top-start`).toBeGreaterThan(idxTopStart);
      expect(idxBottomStart, `${label}: --apogee-bottom-fade-start after top-end`).toBeGreaterThan(idxTopEnd);
      expect(idxBottomEnd, `${label}: --apogee-bottom-fade-end after bottom-start`).toBeGreaterThan(idxBottomStart);

      expect(compoundMaskVal, `${label}: compound 4-stop transparent->#000->#000->transparent`).toMatch(
        new RegExp(
          `(?:transparent|#0000|rgba\\(\\s*0\\s*,\\s*0\\s*,\\s*0\\s*,\\s*0\\s*\\))\\s+var\\(\\s*--apogee-top-fade-start\\s*,${varArg}\\)\\s*,\\s*#000(?:000)?\\s+var\\(\\s*--apogee-top-fade-end\\s*,${varArg}\\)\\s*,\\s*#000(?:000)?\\s+var\\(\\s*--apogee-bottom-fade-start\\s*,${varArg}\\)\\s*,\\s*(?:transparent|#0000|rgba\\(\\s*0\\s*,\\s*0\\s*,\\s*0\\s*,\\s*0\\s*\\))\\s+var\\(\\s*--apogee-bottom-fade-end\\s*,${varArg}\\)`,
          'i'
        )
      );

      // Live DOM selector scoping check via querySelector
      const bottomOnlyEl = document.createElement('div');
      bottomOnlyEl.setAttribute('data-apogee-bottom-fade', '1');
      const bothEl = document.createElement('div');
      bothEl.setAttribute('data-apogee-top-fade', '1');
      bothEl.setAttribute('data-apogee-bottom-fade', '1');
      document.body.append(bottomOnlyEl, bothEl);

      // Inactive stage -> neither rule matches
      document.documentElement.setAttribute('data-apogee-active', '1');
      document.documentElement.removeAttribute('data-apogee-stage-active');
      expect(document.querySelector(bottomRule.selector), `${label}: bottom rule inactive without stage`).toBeNull();
      expect(document.querySelector(compoundRule.selector), `${label}: compound rule inactive without stage`).toBeNull();

      // Active stage -> bottom matches bottomOnlyEl, compound matches ONLY bothEl
      document.documentElement.setAttribute('data-apogee-stage-active', '1');
      expect(document.querySelector(bottomRule.selector), `${label}: bottom rule active with stage`).toBe(bottomOnlyEl);
      const compoundMatches = Array.from(document.querySelectorAll(compoundRule.selector));
      expect(compoundMatches, `${label}: compound rule matches ONLY dual-faded element`).toEqual([bothEl]);

      // Remove active -> neither matches
      document.documentElement.removeAttribute('data-apogee-active');
      expect(document.querySelector(bottomRule.selector), `${label}: bottom rule inactive without active`).toBeNull();
      expect(document.querySelector(compoundRule.selector), `${label}: compound rule inactive without active`).toBeNull();

      document.body.replaceChildren();
      document.documentElement.removeAttribute('data-apogee-stage-active');
    }
  });

  // ===========================================================================
  // 2. Active Condition, Layoutless Fallback, Progressive Ramp, Mask Clamp & Overscroll
  // ===========================================================================
  it('2. active condition & scroll math: non-scrollable crisp, layoutless clientHeight===0 fallback vs explicit clientHeight, <=0.5 boundary, scrollTop=0 independence, progressive ramp, [12,64] mask clamp, and negative/past-bottom overscroll safety', async () => {
    const dom = mountAntigravityWorkbenchDom();
    const vp = dom.autoScroll;
    mockRect(vp, { top: 75, left: 316, width: 1595, height: 900 }); // vpBottom = 975

    const scroll = attachScrollMetrics(vp, {
      scrollTop: 0,
      scrollHeight: 900,
      clientHeight: 900,
    });

    const bottomLeaf = document.createElement('div');
    bottomLeaf.setAttribute('data-testid', 'agent-response');
    bottomLeaf.textContent = 'Bottom straddling turn';
    mockRect(bottomLeaf, { top: 900, left: 480, width: 800, height: 140 }); // 900..1040 -> end=75
    vp.appendChild(bottomLeaf);

    const cfg = makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } });
    const h = trackHarness({ config: cfg });
    const ac = trackAc();

    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll(10);
    await flushMicrotasks(6);

    // 2a. Exact-fit non-scrollable (scrollHeight === clientHeight) -> ZERO bottom fade
    expect(bottomLeaf.getAttribute('data-apogee-bottom-fade')).toBeNull();
    expect(document.querySelectorAll('[data-apogee-bottom-fade]')).toHaveLength(0);

    // 2b. Shorter than viewport (scrollHeight < clientHeight) -> ZERO bottom fade
    scroll.scrollHeight = 500;
    await dispatchScroll(vp);
    expect(bottomLeaf.getAttribute('data-apogee-bottom-fade')).toBeNull();

    // 2c. Completely unmocked layoutless zero (scrollHeight = 0, clientHeight = 0) -> ZERO bottom fade
    scroll.scrollHeight = 0;
    scroll.clientHeight = 0;
    await dispatchScroll(vp);
    expect(bottomLeaf.getAttribute('data-apogee-bottom-fade')).toBeNull();

    // 2d. Layoutless fallback (clientHeight === 0 -> falls back to vpRect.height = 900):
    // scrollHeight = 1400 -> maxScrollTop = 500
    scroll.scrollHeight = 1400;
    scroll.clientHeight = 0;
    scroll.scrollTop = 0;
    await dispatchScroll(vp);

    // Independent from top fade: scrollTop = 0 => ZERO top fade, FULL 28px bottom fade!
    expect(document.querySelectorAll('[data-apogee-top-fade]')).toHaveLength(0);
    expect(bottomLeaf.getAttribute('data-apogee-bottom-fade')).toBe('1');
    expect(bottomLeaf.style.getPropertyValue('--apogee-bottom-fade-end')).toBe('75px');
    expect(bottomLeaf.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('47px');

    // Progressive ramp in layoutless mode: scrollTop = 490 => remainingBottom = 10 => eff = 10px
    scroll.scrollTop = 490;
    await dispatchScroll(vp);
    expect(bottomLeaf.getAttribute('data-apogee-bottom-fade')).toBe('1');
    expect(bottomLeaf.style.getPropertyValue('--apogee-bottom-fade-end')).toBe('75px');
    expect(bottomLeaf.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('65px');

    // Exact <= 0.5 boundary in layoutless mode: scrollTop = 499.5 => remainingBottom = 0.5 => OFF!
    scroll.scrollTop = 499.5;
    await dispatchScroll(vp);
    expect(bottomLeaf.getAttribute('data-apogee-bottom-fade')).toBeNull();
    expect(bottomLeaf.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('');
    expect(bottomLeaf.style.getPropertyValue('--apogee-bottom-fade-end')).toBe('');

    // At bottom in layoutless mode: scrollTop = 500 => remainingBottom = 0 => OFF!
    scroll.scrollTop = 500;
    await dispatchScroll(vp);
    expect(bottomLeaf.getAttribute('data-apogee-bottom-fade')).toBeNull();

    // 2e. Explicit clientHeight > 0 takes precedence over vpRect.height!
    // vpRect.height = 900, clientHeight = 880, scrollHeight = 1400 => maxScrollTop = 520 (NOT 500!)
    scroll.clientHeight = 880;
    scroll.scrollTop = 505; // remainingBottom = 15 (would be -5 if vpRect.height were wrongly used)
    await dispatchScroll(vp);
    expect(bottomLeaf.getAttribute('data-apogee-bottom-fade')).toBe('1');
    expect(bottomLeaf.style.getPropertyValue('--apogee-bottom-fade-end')).toBe('75px');
    expect(bottomLeaf.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('60px');

    // Sub-threshold 0.4 <= 0.5 -> OFF
    scroll.scrollTop = 519.6;
    await dispatchScroll(vp);
    expect(bottomLeaf.getAttribute('data-apogee-bottom-fade')).toBeNull();

    // Just above threshold 0.6 > 0.5 -> ON (eff = 0.6, start = roundHalfPx(75 - 0.6) = 74.5px)
    scroll.scrollTop = 519.4;
    await dispatchScroll(vp);
    expect(bottomLeaf.getAttribute('data-apogee-bottom-fade')).toBe('1');
    expect(bottomLeaf.style.getPropertyValue('--apogee-bottom-fade-end')).toBe('75px');
    expect(bottomLeaf.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('74.5px');

    // Smooth monotonic ramp: remainingBottom = 1, 14.5, 28, 200
    scroll.clientHeight = 900;
    scroll.scrollHeight = 2000; // maxScrollTop = 1100
    for (const [rem, expectedEff] of [
      [1, 1],
      [14.5, 14.5],
      [28, 28],
      [200, 28],
    ] as const) {
      scroll.scrollTop = 1100 - rem;
      await dispatchScroll(vp);
      expect(bottomLeaf.getAttribute('data-apogee-bottom-fade')).toBe('1');
      const start = parsePxVar(bottomLeaf, '--apogee-bottom-fade-start');
      const end = parsePxVar(bottomLeaf, '--apogee-bottom-fade-end');
      expect(end).toBeCloseTo(75, 4);
      expect(end - start).toBeCloseTo(expectedEff, 4);
    }

    // 2f. Custom inline vp.style.maskImage span clamped to [12, 64]
    scroll.scrollTop = 0; // remainingBottom = 1100
    vp.style.maskImage = 'linear-gradient(transparent, black 36px)';
    await dispatchScroll(vp);
    expect(bottomLeaf.style.getPropertyValue('--apogee-bottom-fade-end')).toBe('75px');
    expect(bottomLeaf.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('39px');

    // Custom 36px span still capped by smaller remainingBottom = 20
    scroll.scrollTop = 1080;
    await dispatchScroll(vp);
    expect(bottomLeaf.style.getPropertyValue('--apogee-bottom-fade-end')).toBe('75px');
    expect(bottomLeaf.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('55px');

    // Clamp max -> 64px
    scroll.scrollTop = 0;
    vp.style.maskImage = 'linear-gradient(transparent, black 200px)';
    await dispatchScroll(vp);
    expect(bottomLeaf.style.getPropertyValue('--apogee-bottom-fade-end')).toBe('75px');
    expect(bottomLeaf.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('11px');

    // Clamp min -> 12px
    vp.style.maskImage = 'linear-gradient(transparent, black 4px)';
    await dispatchScroll(vp);
    expect(bottomLeaf.style.getPropertyValue('--apogee-bottom-fade-end')).toBe('75px');
    expect(bottomLeaf.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('63px');

    // Non-px mask fallback -> default 28px (no NaN)
    vp.style.maskImage = 'linear-gradient(transparent, black)';
    await dispatchScroll(vp);
    expect(bottomLeaf.style.getPropertyValue('--apogee-bottom-fade-end')).toBe('75px');
    expect(bottomLeaf.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('47px');

    // Clear inline mask -> default 28px
    vp.style.maskImage = '';
    await dispatchScroll(vp);
    expect(bottomLeaf.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('47px');

    // 2g. macOS negative scrollTop overscroll at top:
    // Case 1: long conversation -> zero top fade, full 28px bottom fade, zero NaN
    scroll.scrollHeight = 2000;
    scroll.clientHeight = 900;
    scroll.scrollTop = -45;
    await dispatchScroll(vp);
    expect(document.querySelectorAll('[data-apogee-top-fade]')).toHaveLength(0);
    expect(bottomLeaf.getAttribute('data-apogee-bottom-fade')).toBe('1');
    expect(bottomLeaf.style.getPropertyValue('--apogee-bottom-fade-end')).toBe('75px');
    expect(bottomLeaf.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('47px');

    // Case 2: barely scrollable (maxScrollTop = 5) with negative scrollTop = -45:
    // remainingBottom MUST use max(0, scrollTop) -> 5px (NOT 5 - (-45) = 50 -> 28px!)
    scroll.scrollHeight = 905;
    scroll.clientHeight = 900;
    scroll.scrollTop = -45;
    await dispatchScroll(vp);
    expect(bottomLeaf.getAttribute('data-apogee-bottom-fade')).toBe('1');
    expect(bottomLeaf.style.getPropertyValue('--apogee-bottom-fade-end')).toBe('75px');
    expect(bottomLeaf.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('70px');

    // Case 3: non-scrollable (scrollHeight = 500 < clientHeight = 900) with negative scrollTop = -45 -> ZERO fades!
    scroll.scrollHeight = 500;
    scroll.clientHeight = 900;
    scroll.scrollTop = -45;
    await dispatchScroll(vp);
    expect(document.querySelectorAll('[data-apogee-top-fade]')).toHaveLength(0);
    expect(document.querySelectorAll('[data-apogee-bottom-fade]')).toHaveLength(0);

    // 2h. Overscroll past bottom (scrollTop > maxScrollTop) -> ZERO bottom fade, zero NaN
    scroll.scrollHeight = 2000;
    scroll.clientHeight = 900;
    scroll.scrollTop = 1250; // maxScrollTop = 1100
    await dispatchScroll(vp);
    expect(bottomLeaf.getAttribute('data-apogee-bottom-fade')).toBeNull();
    expect(bottomLeaf.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('');
    expect(bottomLeaf.style.getPropertyValue('--apogee-bottom-fade-end')).toBe('');
  });

  // ===========================================================================
  // 3. Exact Stop Math & Straddling Band Edge Geometry
  // ===========================================================================
  it('3. exact stop math & band boundaries: touching-edge exclusion, startPx < 0, endPx > height, fully-inside-band, half-pixel rounding, and exit cleanup', async () => {
    const dom = mountAntigravityWorkbenchDom();
    const vp = dom.autoScroll;
    mockRect(vp, { top: 75, left: 316, width: 1595, height: 900 }); // vpBottom = 975, default band = [947, 975]
    const scroll = attachScrollMetrics(vp, {
      scrollTop: 0,
      scrollHeight: 2200,
      clientHeight: 900,
    });

    const mkLeaf = (label: string, top: number, height: number) => {
      const el = document.createElement('div');
      el.setAttribute('data-testid', 'agent-response');
      el.textContent = label;
      mockRect(el, { top, left: 480, width: 800, height });
      vp.appendChild(el);
      return el;
    };

    // Non-straddling boundary cases
    const touchingAbove = mkLeaf('touch-above', 800, 147); // bottom === 947 (bandStart) -> EXCLUDED
    const touchingBelow = mkLeaf('touch-below', 975, 100); // top === 975 (vpBottom) -> EXCLUDED
    const strictlyBelow = mkLeaf('below', 995, 100); // 995..1095 -> EXCLUDED

    // Straddling geometry cases
    const normalCross = mkLeaf('normal-cross', 900, 140); // 900..1040 -> end=75, start=47
    const startsInside = mkLeaf('starts-inside', 960, 100); // 960..1060 -> end=15, start=-13 (< 0!)
    const endsInside = mkLeaf('ends-inside', 880, 80); // 880..960 -> end=95 (> height 80!), start=67
    const fullyInside = mkLeaf('fully-inside', 955, 12); // 955..967 -> end=20 (> 12!), start=-8 (< 0!)
    const fractionalTop = mkLeaf('fractional', 900.3, 140); // 975 - 900.3 = 74.7 -> roundHalfPx = 74.5, start = 46.5

    const cfg = makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } });
    const h = trackHarness({ config: cfg });
    const ac = trackAc();

    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll(10);
    await flushMicrotasks(6);

    // Strictly excluded boundary elements
    for (const el of [touchingAbove, touchingBelow, strictlyBelow]) {
      expect(el.getAttribute('data-apogee-bottom-fade')).toBeNull();
      expect(el.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('');
      expect(el.style.getPropertyValue('--apogee-bottom-fade-end')).toBe('');
    }

    // Normal crossing element
    expect(normalCross.getAttribute('data-apogee-bottom-fade')).toBe('1');
    expect(normalCross.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('47px');
    expect(normalCross.style.getPropertyValue('--apogee-bottom-fade-end')).toBe('75px');

    // Starts inside bottom band -> negative startPx
    expect(startsInside.getAttribute('data-apogee-bottom-fade')).toBe('1');
    expect(startsInside.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('-13px');
    expect(startsInside.style.getPropertyValue('--apogee-bottom-fade-end')).toBe('15px');

    // Ends inside bottom band -> endPx > element height
    expect(endsInside.getAttribute('data-apogee-bottom-fade')).toBe('1');
    expect(endsInside.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('67px');
    expect(endsInside.style.getPropertyValue('--apogee-bottom-fade-end')).toBe('95px');

    // Fully inside bottom band -> startPx < 0 AND endPx > element height
    expect(fullyInside.getAttribute('data-apogee-bottom-fade')).toBe('1');
    expect(fullyInside.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('-8px');
    expect(fullyInside.style.getPropertyValue('--apogee-bottom-fade-end')).toBe('20px');

    // Half-pixel rounding on fractional rectTop
    expect(fractionalTop.getAttribute('data-apogee-bottom-fade')).toBe('1');
    expect(fractionalTop.style.getPropertyValue('--apogee-bottom-fade-end')).toBe('74.5px');
    expect(fractionalTop.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('46.5px');

    // Half-pixel rounding with fractional remainingBottom = 10.3
    scroll.scrollTop = 1300 - 10.3; // maxScrollTop = 1300, remainingBottom = 10.3 => band [964.7, 975]
    await dispatchScroll(vp);
    // endsInside (880..960) no longer straddles [964.7, 975]!
    expect(endsInside.getAttribute('data-apogee-bottom-fade')).toBeNull();
    expect(endsInside.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('');
    expect(endsInside.style.getPropertyValue('--apogee-bottom-fade-end')).toBe('');
    // normalCross (900..1040): end=75px, start=roundHalfPx(75 - 10.3) = 64.5px
    expect(normalCross.getAttribute('data-apogee-bottom-fade')).toBe('1');
    expect(normalCross.style.getPropertyValue('--apogee-bottom-fade-end')).toBe('75px');
    expect(normalCross.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('64.5px');

    // Move previously faded elements completely above band or below vpBottom -> stripped immediately
    scroll.scrollTop = 0;
    mockRect(normalCross, { top: 400, left: 480, width: 800, height: 140 }); // completely above
    mockRect(startsInside, { top: 1020, left: 480, width: 800, height: 100 }); // completely below
    mockRect(fullyInside, { top: 980, left: 480, width: 800, height: 12 }); // completely below
    await dispatchScroll(vp);

    for (const exited of [normalCross, startsInside, fullyInside]) {
      expect(exited.getAttribute('data-apogee-bottom-fade')).toBeNull();
      expect(exited.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('');
      expect(exited.style.getPropertyValue('--apogee-bottom-fade-end')).toBe('');
    }
  });

  // ===========================================================================
  // 4. Backdrop-Root Anti-Regression on ALL 4 Soft Glass Leaf-Plate Hosts
  // ===========================================================================
  it.each([
    ['user-message-bubble', 'user-message', 'user-message-content'],
    ['changed-files-card', 'agent-response', 'changed-files-body'],
    ['step-plan', 'agent-response', 'step-plan-body'],
    ['artifact-card', 'agent-response', 'artifact-card-body'],
  ] as const)(
    '4. Backdrop-Root anti-regression (%s): NEVER stamps viewport/wrappers/host; forwards exact per-child stops to straddling plate + point-light + content while ignoring non-straddling children',
    async (cardTestId, wrapperTestId, contentTestId) => {
      const gfx = installWebgl2And2DMock();
      try {
        const dom = mountAntigravityWorkbenchDom();
        const vp = dom.autoScroll;
        mockRect(vp, { top: 75, left: 316, width: 1595, height: 900 }); // vpBottom = 975, band = [947, 975]
        attachScrollMetrics(vp, {
          scrollTop: 0,
          scrollHeight: 2000,
          clientHeight: 900,
        });

        const scrollContent = document.createElement('div');
        scrollContent.className = 'flex flex-col';
        mockRect(scrollContent, { top: 75, left: 480, width: 800, height: 1600 });

        const turnWrapper = document.createElement('div');
        turnWrapper.setAttribute('data-testid', wrapperTestId);
        mockRect(turnWrapper, { top: 820, left: 480, width: 800, height: 260 });

        // Non-glass sibling inside same turnWrapper (straddling bottom band!)
        const siblingAbove = document.createElement('div');
        siblingAbove.setAttribute('data-testid', 'uploaded-media-thumbnail');
        siblingAbove.textContent = 'Non-glass sibling';
        mockRect(siblingAbove, { top: 820, left: 480, width: 200, height: 40 }); // 820..860 (above band)

        const card = document.createElement('div');
        card.setAttribute('data-testid', cardTestId);
        card.style.borderRadius = '16px';
        mockRect(card, { top: 870, left: 500, width: 740, height: 160 }); // 870..1030 (straddles [947, 975])

        // Direct child 1: header well ABOVE bottom band (878..918) -> MUST NOT receive fade
        const cardHeader = document.createElement('div');
        cardHeader.setAttribute('data-testid', `${cardTestId}-header`);
        cardHeader.textContent = 'Header above band';
        mockRect(cardHeader, { top: 878, left: 516, width: 700, height: 40 });

        // Direct child 2: body straddling bottom band (925..995 -> end=50, start=22) -> MUST receive fade
        const cardBody = document.createElement('div');
        cardBody.setAttribute('data-testid', contentTestId);
        cardBody.textContent = 'Straddling content';
        mockRect(cardBody, { top: 925, left: 516, width: 700, height: 70 });

        // Direct child 3: caption starting INSIDE bottom band (962..990 -> end=13, start=-15) -> MUST receive fade with negative startPx
        const cardInnerFoot = document.createElement('div');
        cardInnerFoot.textContent = 'Starts inside band';
        mockRect(cardInnerFoot, { top: 962, left: 516, width: 700, height: 28 });

        // Direct child 4: footer strictly BELOW vpBottom (985..1020) -> MUST NOT receive fade
        const cardBelow = document.createElement('div');
        cardBelow.textContent = 'Below viewport';
        mockRect(cardBelow, { top: 985, left: 516, width: 700, height: 35 });

        card.append(cardHeader, cardBody, cardInnerFoot, cardBelow);

        // Non-glass sibling below card straddling bottom edge in same wrapper
        const siblingStraddling = document.createElement('div');
        siblingStraddling.textContent = 'Straddling sibling';
        mockRect(siblingStraddling, { top: 955, left: 480, width: 200, height: 40 }); // 955..995 -> end=20, start=-8

        turnWrapper.append(siblingAbove, card, siblingStraddling);
        scrollContent.appendChild(turnWrapper);
        vp.appendChild(scrollContent);

        const cfg = makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } });
        const h = trackHarness({ config: cfg });
        const ac = trackAc();

        themeOpticsPlugin.mount(h.ctx, ac.signal);
        raf!.flushAll(12);
        await flushMicrotasks(6);

        // Confirm real Soft Glass leaf-plate & local point-light canvas mounted
        expect(card.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        const plate = card.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
        expect(plate).not.toBeNull();

        const engine = getSharedSoftGlassEngine(document);
        try {
          engine.setPointLightCursor(620, 920, true, true);
          raf!.flushAll(6);
        } finally {
          releaseSharedSoftGlassEngine(document);
        }

        const localLight = card.querySelector<HTMLCanvasElement>(':scope > .sg-point-light-local');
        expect(localLight).not.toBeNull();

        // Mock exact geometry for injected Soft Glass plate & 6px-bleed point-light canvas
        mockRect(plate!, { top: 870, left: 500, width: 740, height: 160 }); // end = 975 - 870 = 105, start = 77
        mockRect(localLight!, { top: 864, left: 494, width: 752, height: 172 }); // end = 975 - 864 = 111, start = 83
        await dispatchScroll(vp);

        // CRITICAL: ZERO Backdrop-Root fade on host or ANY ancestor above glass plate!
        assertNoFadeOnAncestors(plate!, cardTestId);
        expect(vp.getAttribute('data-apogee-bottom-fade')).toBeNull();
        expect(scrollContent.getAttribute('data-apogee-bottom-fade')).toBeNull();
        expect(turnWrapper.getAttribute('data-apogee-bottom-fade')).toBeNull();
        expect(card.getAttribute('data-apogee-bottom-fade')).toBeNull();

        // Forwarded strictly to straddling direct children with exact per-child local stops
        expect(plate!.getAttribute('data-apogee-bottom-fade')).toBe('1');
        expect(plate!.style.getPropertyValue('--apogee-bottom-fade-end')).toBe('105px');
        expect(plate!.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('77px');

        expect(localLight!.getAttribute('data-apogee-bottom-fade')).toBe('1');
        expect(localLight!.style.getPropertyValue('--apogee-bottom-fade-end')).toBe('111px');
        expect(localLight!.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('83px');

        expect(cardBody.getAttribute('data-apogee-bottom-fade')).toBe('1');
        expect(cardBody.style.getPropertyValue('--apogee-bottom-fade-end')).toBe('50px');
        expect(cardBody.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('22px');

        expect(cardInnerFoot.getAttribute('data-apogee-bottom-fade')).toBe('1');
        expect(cardInnerFoot.style.getPropertyValue('--apogee-bottom-fade-end')).toBe('13px');
        expect(cardInnerFoot.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('-15px');

        // Non-straddling direct children MUST stay completely untouched
        for (const untouched of [cardHeader, cardBelow, siblingAbove]) {
          expect(untouched.getAttribute('data-apogee-bottom-fade')).toBeNull();
          expect(untouched.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('');
          expect(untouched.style.getPropertyValue('--apogee-bottom-fade-end')).toBe('');
        }

        // Straddling non-glass sibling outside card gets its own fade while turnWrapper stays untouched
        expect(siblingStraddling.getAttribute('data-apogee-bottom-fade')).toBe('1');
        expect(siblingStraddling.style.getPropertyValue('--apogee-bottom-fade-end')).toBe('20px');
        expect(siblingStraddling.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('-8px');

        // Scroll card completely ABOVE band -> all child fades stripped!
        mockRect(card, { top: 600, left: 500, width: 740, height: 160 });
        mockRect(plate!, { top: 600, left: 500, width: 740, height: 160 });
        mockRect(localLight!, { top: 594, left: 494, width: 752, height: 172 });
        mockRect(cardHeader, { top: 608, left: 516, width: 700, height: 40 });
        mockRect(cardBody, { top: 655, left: 516, width: 700, height: 70 });
        mockRect(cardInnerFoot, { top: 692, left: 516, width: 700, height: 28 });
        mockRect(cardBelow, { top: 715, left: 516, width: 700, height: 35 });
        mockRect(siblingStraddling, { top: 770, left: 480, width: 200, height: 40 });
        await dispatchScroll(vp);

        for (const el of [card, plate!, localLight!, cardHeader, cardBody, cardInnerFoot, cardBelow, siblingStraddling]) {
          expect(el.getAttribute('data-apogee-bottom-fade')).toBeNull();
          expect(el.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('');
          expect(el.style.getPropertyValue('--apogee-bottom-fade-end')).toBe('');
        }

        // Move back into band then scroll card completely BELOW vpBottom -> stripped again!
        mockRect(card, { top: 870, left: 500, width: 740, height: 160 });
        mockRect(plate!, { top: 870, left: 500, width: 740, height: 160 });
        mockRect(localLight!, { top: 864, left: 494, width: 752, height: 172 });
        mockRect(cardBody, { top: 925, left: 516, width: 700, height: 70 });
        await dispatchScroll(vp);
        expect(plate!.getAttribute('data-apogee-bottom-fade')).toBe('1');
        expect(cardBody.getAttribute('data-apogee-bottom-fade')).toBe('1');

        mockRect(card, { top: 990, left: 500, width: 740, height: 160 });
        mockRect(plate!, { top: 990, left: 500, width: 740, height: 160 });
        mockRect(localLight!, { top: 984, left: 494, width: 752, height: 172 });
        mockRect(cardBody, { top: 1045, left: 516, width: 700, height: 70 });
        await dispatchScroll(vp);

        for (const el of [card, plate!, localLight!, cardBody]) {
          expect(el.getAttribute('data-apogee-bottom-fade')).toBeNull();
          expect(el.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('');
          expect(el.style.getPropertyValue('--apogee-bottom-fade-end')).toBe('');
        }
      } finally {
        gfx.restore();
      }
    }
  );

  it('4b. Backdrop-Root anti-regression (off-band glass protection & deep wrappers): wrapper containing a NON-straddling mid-viewport Soft Glass bubble MUST NEVER receive bottom-fade even when a sibling in that wrapper straddles the bottom edge', async () => {
    const gfx = installWebgl2And2DMock();
    try {
      const dom = mountAntigravityWorkbenchDom();
      const vp = dom.autoScroll;
      mockRect(vp, { top: 75, left: 316, width: 1595, height: 900 }); // 75..975, band = [947, 975]
      attachScrollMetrics(vp, {
        scrollTop: 0,
        scrollHeight: 2000,
        clientHeight: 900,
      });

      const scrollContent = document.createElement('div');
      mockRect(scrollContent, { top: 75, left: 480, width: 800, height: 1500 });

      const deepGroup = document.createElement('div');
      mockRect(deepGroup, { top: 300, left: 480, width: 800, height: 740 });

      const userTurn = document.createElement('div');
      userTurn.setAttribute('data-testid', 'user-message');
      mockRect(userTurn, { top: 300, left: 480, width: 800, height: 700 });

      // Soft Glass bubble sits safely in the middle (300..400), NOT straddling top or bottom!
      const midBubble = document.createElement('div');
      midBubble.setAttribute('data-testid', 'user-message-bubble');
      midBubble.style.borderRadius = '20px';
      mockRect(midBubble, { top: 300, left: 520, width: 720, height: 100 });
      const midContent = document.createElement('div');
      midContent.textContent = 'Mid-viewport glass bubble';
      mockRect(midContent, { top: 314, left: 536, width: 688, height: 72 });
      midBubble.appendChild(midContent);

      // Non-glass trailing sibling INSIDE the same userTurn straddles the bottom band (955..995)
      const trailingCaption = document.createElement('div');
      trailingCaption.textContent = 'Trailing caption straddling bottom edge';
      mockRect(trailingCaption, { top: 955, left: 520, width: 400, height: 40 });

      userTurn.append(midBubble, trailingCaption);
      deepGroup.appendChild(userTurn);
      scrollContent.appendChild(deepGroup);
      vp.appendChild(scrollContent);

      const cfg = makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } });
      const h = trackHarness({ config: cfg });
      const ac = trackAc();

      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(12);
      await flushMicrotasks(6);

      expect(midBubble.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      const midPlate = midBubble.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]')!;
      expect(midPlate).not.toBeNull();
      mockRect(midPlate, { top: 300, left: 520, width: 720, height: 100 });
      await dispatchScroll(vp);

      // CRITICAL: NO ancestor above midPlate may get data-apogee-bottom-fade (which would blind midBubble's Soft Glass!)
      assertNoFadeOnAncestors(midPlate, 'off-band-mid-bubble');
      expect(scrollContent.getAttribute('data-apogee-bottom-fade')).toBeNull();
      expect(deepGroup.getAttribute('data-apogee-bottom-fade')).toBeNull();
      expect(userTurn.getAttribute('data-apogee-bottom-fade')).toBeNull();
      expect(midBubble.getAttribute('data-apogee-bottom-fade')).toBeNull();
      expect(midPlate.getAttribute('data-apogee-bottom-fade')).toBeNull();

      // Only the straddling trailing non-glass sibling receives bottom fade!
      expect(trailingCaption.getAttribute('data-apogee-bottom-fade')).toBe('1');
      expect(trailingCaption.style.getPropertyValue('--apogee-bottom-fade-end')).toBe('20px');
      expect(trailingCaption.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('-8px');
    } finally {
      gfx.restore();
    }
  });

  // ===========================================================================
  // 5. Compound Top + Bottom Straddling, Edge Transitions & Tiny Viewport Anti-Inversion
  // ===========================================================================
  it('5. compound top+bottom straddling: single tall leaf, dual->single edge transitions without stale leakage, tall Soft Glass card spanning both edges, and tiny-viewport anti-inversion clamping', async () => {
    const gfx = installWebgl2And2DMock();
    try {
      const dom = mountAntigravityWorkbenchDom();
      const vp = dom.autoScroll;
      mockRect(vp, { top: 75, left: 316, width: 1595, height: 900 }); // 75..975
      const scroll = attachScrollMetrics(vp, {
        scrollTop: 300,
        scrollHeight: 2000,
        clientHeight: 900, // maxScrollTop = 1100, remainingBottom = 800
      });

      const scrollContent = document.createElement('div');
      scrollContent.className = 'flex flex-col';
      mockRect(scrollContent, { top: -225, left: 480, width: 800, height: 2000 });

      // Tall assistant turn spanning BOTH top [75, 103] AND bottom [947, 975]
      const tallAgentTurn = document.createElement('div');
      tallAgentTurn.setAttribute('data-testid', 'agent-response');
      tallAgentTurn.textContent = 'Very long assistant response spanning full viewport';
      mockRect(tallAgentTurn, { top: -225, left: 480, width: 800, height: 1400 }); // -225..1175

      // Tall Soft Glass step-plan card ALSO spanning BOTH top and bottom edges
      const tallPlan = document.createElement('div');
      tallPlan.setAttribute('data-testid', 'step-plan');
      tallPlan.style.borderRadius = '12px';
      mockRect(tallPlan, { top: 40, left: 500, width: 740, height: 1000 }); // 40..1040

      const planTopOnly = document.createElement('div');
      planTopOnly.textContent = 'Top-only header';
      mockRect(planTopOnly, { top: 50, left: 516, width: 700, height: 45 }); // 50..95 (straddles top ONLY)

      const planMiddle = document.createElement('div');
      planMiddle.textContent = 'Middle crisp';
      mockRect(planMiddle, { top: 300, left: 516, width: 700, height: 200 }); // 300..500 (neither)

      const planFullBody = document.createElement('div');
      planFullBody.textContent = 'Tall body spanning both edges';
      mockRect(planFullBody, { top: 60, left: 516, width: 700, height: 950 }); // 60..1010 (BOTH!)

      const planBottomOnly = document.createElement('div');
      planBottomOnly.textContent = 'Bottom-only footer';
      mockRect(planBottomOnly, { top: 955, left: 516, width: 700, height: 45 }); // 955..1000 (straddles bottom ONLY)

      tallPlan.append(planTopOnly, planMiddle, planFullBody, planBottomOnly);
      scrollContent.append(tallAgentTurn, tallPlan);
      vp.appendChild(scrollContent);

      const cfg = makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } });
      const h = trackHarness({ config: cfg });
      const ac = trackAc();

      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(12);
      await flushMicrotasks(6);

      expect(tallPlan.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      const planPlate = tallPlan.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]')!;
      expect(planPlate).not.toBeNull();

      const engine = getSharedSoftGlassEngine(document);
      try {
        engine.setPointLightCursor(620, 500, true, true);
        raf!.flushAll(6);
      } finally {
        releaseSharedSoftGlassEngine(document);
      }
      const planLight = tallPlan.querySelector<HTMLCanvasElement>(':scope > .sg-point-light-local')!;
      expect(planLight).not.toBeNull();
      mockRect(planPlate, { top: 40, left: 500, width: 740, height: 1000 });
      mockRect(planLight, { top: 34, left: 494, width: 752, height: 1012 });

      await dispatchScroll(vp);

      // 5a. Tall plain leaf receives BOTH top and bottom fade with all 4 exact vars & topEnd <= bottomStart
      expect(tallAgentTurn.getAttribute('data-apogee-top-fade')).toBe('1');
      expect(tallAgentTurn.getAttribute('data-apogee-bottom-fade')).toBe('1');
      const tStart = parsePxVar(tallAgentTurn, '--apogee-top-fade-start');
      const tEnd = parsePxVar(tallAgentTurn, '--apogee-top-fade-end');
      const bStart = parsePxVar(tallAgentTurn, '--apogee-bottom-fade-start');
      const bEnd = parsePxVar(tallAgentTurn, '--apogee-bottom-fade-end');
      expect(tStart).toBe(300); // 75 - (-225)
      expect(tEnd).toBe(328);
      expect(bEnd).toBe(1200); // 975 - (-225)
      expect(bStart).toBe(1172);
      expect(tEnd).toBeLessThanOrEqual(bStart);

      // 5b. Tall Soft Glass leaf-plate card: ZERO fade on host/ancestors, selective per-child top/bottom/both!
      assertNoFadeOnAncestors(planPlate, 'tall-step-plan');
      expect(tallPlan.getAttribute('data-apogee-top-fade')).toBeNull();
      expect(tallPlan.getAttribute('data-apogee-bottom-fade')).toBeNull();

      for (const dualChild of [planPlate, planLight, planFullBody]) {
        expect(dualChild.getAttribute('data-apogee-top-fade')).toBe('1');
        expect(dualChild.getAttribute('data-apogee-bottom-fade')).toBe('1');
        expect(parsePxVar(dualChild, '--apogee-top-fade-end')).toBeLessThanOrEqual(
          parsePxVar(dualChild, '--apogee-bottom-fade-start')
        );
      }
      expect(planPlate.style.getPropertyValue('--apogee-top-fade-start')).toBe('35px');
      expect(planPlate.style.getPropertyValue('--apogee-top-fade-end')).toBe('63px');
      expect(planPlate.style.getPropertyValue('--apogee-bottom-fade-end')).toBe('935px');
      expect(planPlate.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('907px');

      expect(planTopOnly.getAttribute('data-apogee-top-fade')).toBe('1');
      expect(planTopOnly.getAttribute('data-apogee-bottom-fade')).toBeNull();
      expect(planMiddle.getAttribute('data-apogee-top-fade')).toBeNull();
      expect(planMiddle.getAttribute('data-apogee-bottom-fade')).toBeNull();
      expect(planBottomOnly.getAttribute('data-apogee-top-fade')).toBeNull();
      expect(planBottomOnly.getAttribute('data-apogee-bottom-fade')).toBe('1');

      // 5c. Transition BOTH -> TOP-ONLY (scroll to bottom: remainingBottom = 0)
      // Catches shared-Set cleanup bug where bottom attr/vars would linger while top stays active!
      scroll.scrollTop = 1100;
      await dispatchScroll(vp);

      expect(tallAgentTurn.getAttribute('data-apogee-top-fade')).toBe('1');
      expect(tallAgentTurn.getAttribute('data-apogee-bottom-fade')).toBeNull();
      expect(tallAgentTurn.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('');
      expect(tallAgentTurn.style.getPropertyValue('--apogee-bottom-fade-end')).toBe('');
      expect(planPlate.getAttribute('data-apogee-top-fade')).toBe('1');
      expect(planPlate.getAttribute('data-apogee-bottom-fade')).toBeNull();
      expect(planBottomOnly.getAttribute('data-apogee-bottom-fade')).toBeNull();

      // 5d. Transition TOP-ONLY -> BOTH -> BOTTOM-ONLY (scroll to scrollTop = 0)
      scroll.scrollTop = 300;
      await dispatchScroll(vp);
      expect(tallAgentTurn.getAttribute('data-apogee-top-fade')).toBe('1');
      expect(tallAgentTurn.getAttribute('data-apogee-bottom-fade')).toBe('1');

      scroll.scrollTop = 0;
      await dispatchScroll(vp);
      expect(tallAgentTurn.getAttribute('data-apogee-top-fade')).toBeNull();
      expect(tallAgentTurn.style.getPropertyValue('--apogee-top-fade-start')).toBe('');
      expect(tallAgentTurn.style.getPropertyValue('--apogee-top-fade-end')).toBe('');
      expect(tallAgentTurn.getAttribute('data-apogee-bottom-fade')).toBe('1');
      expect(planPlate.getAttribute('data-apogee-top-fade')).toBeNull();
      expect(planPlate.getAttribute('data-apogee-bottom-fade')).toBe('1');
      expect(planTopOnly.getAttribute('data-apogee-top-fade')).toBeNull();

      // 5e. Tiny-viewport anti-inversion safety (vpRect.height < effTop + effBottom)
      // Case 1: Symmetric tiny viewport (height = 40 < 28 + 28 = 56 -> each clamped <= 20)
      mockRect(vp, { top: 100, left: 316, width: 1595, height: 40 }); // 100..140
      mockRect(tallAgentTurn, { top: 80, left: 480, width: 800, height: 100 }); // 80..180
      scroll.clientHeight = 40;
      scroll.scrollHeight = 400;
      scroll.scrollTop = 100; // remainingBottom = 260
      await dispatchScroll(vp);

      expect(tallAgentTurn.getAttribute('data-apogee-top-fade')).toBe('1');
      expect(tallAgentTurn.getAttribute('data-apogee-bottom-fade')).toBe('1');
      {
        const ts = parsePxVar(tallAgentTurn, '--apogee-top-fade-start');
        const te = parsePxVar(tallAgentTurn, '--apogee-top-fade-end');
        const bs = parsePxVar(tallAgentTurn, '--apogee-bottom-fade-start');
        const be = parsePxVar(tallAgentTurn, '--apogee-bottom-fade-end');
        expect(te - ts).toBeLessThanOrEqual(20);
        expect(be - bs).toBeLessThanOrEqual(20);
        expect(te, 'symmetric tiny viewport: topEnd <= bottomStart').toBeLessThanOrEqual(bs);
      }

      // Case 2: Odd-height tiny viewport (height = 31 -> half = 15.5)
      mockRect(vp, { top: 100, left: 316, width: 1595, height: 31 }); // 100..131
      scroll.clientHeight = 31;
      await dispatchScroll(vp);
      {
        const ts = parsePxVar(tallAgentTurn, '--apogee-top-fade-start');
        const te = parsePxVar(tallAgentTurn, '--apogee-top-fade-end');
        const bs = parsePxVar(tallAgentTurn, '--apogee-bottom-fade-start');
        const be = parsePxVar(tallAgentTurn, '--apogee-bottom-fade-end');
        expect(te - ts).toBeLessThanOrEqual(15.5);
        expect(be - bs).toBeLessThanOrEqual(15.5);
        expect(te, 'odd tiny viewport: topEnd <= bottomStart').toBeLessThanOrEqual(bs);
      }

      // Case 3: Asymmetric tiny viewport (height = 30, effTop = 10, effBottom = 28 -> sum 38 > 30)
      mockRect(vp, { top: 100, left: 316, width: 1595, height: 30 }); // 100..130
      scroll.clientHeight = 30;
      scroll.scrollTop = 10; // effTop = 10, remainingBottom = 360 -> unclamped effBottom = 28
      await dispatchScroll(vp);
      {
        const ts = parsePxVar(tallAgentTurn, '--apogee-top-fade-start');
        const te = parsePxVar(tallAgentTurn, '--apogee-top-fade-end');
        const bs = parsePxVar(tallAgentTurn, '--apogee-bottom-fade-start');
        const be = parsePxVar(tallAgentTurn, '--apogee-bottom-fade-end');
        expect(te - ts).toBeLessThanOrEqual(15);
        expect(be - bs).toBeLessThanOrEqual(15);
        expect(te, 'asymmetric tiny viewport: topEnd <= bottomStart').toBeLessThanOrEqual(bs);
      }

      // Case 4: Custom 64px inline mask on tiny 50px viewport (64 + 64 = 128 > 50 -> clamped <= 25 each)
      mockRect(vp, { top: 100, left: 316, width: 1595, height: 50 }); // 100..150
      scroll.clientHeight = 50;
      scroll.scrollTop = 100;
      vp.style.maskImage = 'linear-gradient(transparent, black 64px)';
      await dispatchScroll(vp);
      {
        const ts = parsePxVar(tallAgentTurn, '--apogee-top-fade-start');
        const te = parsePxVar(tallAgentTurn, '--apogee-top-fade-end');
        const bs = parsePxVar(tallAgentTurn, '--apogee-bottom-fade-start');
        const be = parsePxVar(tallAgentTurn, '--apogee-bottom-fade-end');
        expect(te - ts).toBeLessThanOrEqual(25);
        expect(be - bs).toBeLessThanOrEqual(25);
        expect(te, 'custom 64px tiny viewport: topEnd <= bottomStart').toBeLessThanOrEqual(bs);
      }

      // Case 5: Ultra-tiny viewport (height = 10 < min custom clamp 12 -> clamped <= 5 each)
      mockRect(vp, { top: 100, left: 316, width: 1595, height: 10 }); // 100..110
      scroll.clientHeight = 10;
      scroll.scrollTop = 100;
      vp.style.maskImage = 'linear-gradient(transparent, black 12px)';
      await dispatchScroll(vp);
      {
        const ts = parsePxVar(tallAgentTurn, '--apogee-top-fade-start');
        const te = parsePxVar(tallAgentTurn, '--apogee-top-fade-end');
        const bs = parsePxVar(tallAgentTurn, '--apogee-bottom-fade-start');
        const be = parsePxVar(tallAgentTurn, '--apogee-bottom-fade-end');
        expect(te - ts).toBeLessThanOrEqual(5);
        expect(be - bs).toBeLessThanOrEqual(5);
        expect(te, 'ultra-tiny 10px viewport: topEnd <= bottomStart').toBeLessThanOrEqual(bs);
      }
    } finally {
      gfx.restore();
    }
  });

  it('5b. subpixel tiny viewport anti-inversion (fractional DPI height 33.6px): rounded topEnd MUST NEVER exceed rounded bottomStart', async () => {
    const dom = mountAntigravityWorkbenchDom();
    const vp = dom.autoScroll;
    mockRect(vp, { top: 100, left: 316, width: 1595, height: 33.6 }); // 100..133.6 (realistic 125%/150% Windows DPI!)
    attachScrollMetrics(vp, {
      scrollTop: 100,
      scrollHeight: 400,
      clientHeight: 34,
    });

    const tallLeaf = document.createElement('div');
    tallLeaf.setAttribute('data-testid', 'agent-response');
    mockRect(tallLeaf, { top: 80, left: 480, width: 800, height: 100 }); // 80..180
    vp.appendChild(tallLeaf);

    const cfg = makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } });
    const h = trackHarness({ config: cfg });
    const ac = trackAc();

    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll(10);
    await flushMicrotasks(6);

    expect(tallLeaf.getAttribute('data-apogee-top-fade')).toBe('1');
    expect(tallLeaf.getAttribute('data-apogee-bottom-fade')).toBe('1');
    const te = parsePxVar(tallLeaf, '--apogee-top-fade-end');
    const bs = parsePxVar(tallLeaf, '--apogee-bottom-fade-start');
    expect(te, 'subpixel tiny viewport (33.6px): topEnd <= bottomStart').toBeLessThanOrEqual(bs);
  });

  // ===========================================================================
  // 6. Performance (Zero Collector Rescans / MO Loops) & Multi-Viewport / Browser-Hole Isolation
  // ===========================================================================
  it('6. perf & multi-viewport isolation: zero collector rescans on scroll bursts, independent main + subagent viewports, and strict exclusion of [data-browser-hole="true"] & [data-browser-hole=""]', async () => {
    const dom = mountAntigravityWorkbenchDom();

    // Viewport 1: Main conversation viewport (starts at scrollTop=0 with remainingBottom=1100 -> bottom fade ON, top OFF)
    const mainVp = dom.autoScroll;
    mockRect(mainVp, { top: 75, left: 316, width: 780, height: 900 }); // 75..975
    const mainScroll = attachScrollMetrics(mainVp, {
      scrollTop: 0,
      scrollHeight: 2000,
      clientHeight: 900,
    });
    const mainTurn = document.createElement('div');
    mainTurn.setAttribute('data-testid', 'agent-response');
    mockRect(mainTurn, { top: 890, left: 340, width: 700, height: 150 }); // 890..1040 -> end=85, start=57
    mainVp.appendChild(mainTurn);

    // Viewport 2: Subagent pane viewport (starts AT BOTTOM: remainingBottom=0 -> top fade ON, bottom OFF)
    const subVp = document.createElement('div');
    subVp.setAttribute('data-testid', 'autoscroll-viewport');
    mockRect(subVp, { top: 120, left: 1120, width: 760, height: 850 }); // 120..970
    const subScroll = attachScrollMetrics(subVp, {
      scrollTop: 600,
      scrollHeight: 1450,
      clientHeight: 850, // maxScrollTop = 600, remainingBottom = 0
    });
    const subTurn = document.createElement('div');
    subTurn.setAttribute('data-testid', 'agent-response');
    mockRect(subTurn, { top: 80, left: 1140, width: 700, height: 950 }); // spans both 120 and 970
    subVp.appendChild(subTurn);
    dom.mainBody.appendChild(subVp);

    // Viewport 3: Inside [data-browser-hole="true"] -> MUST be ignored!
    const holeTrueWrap = document.createElement('div');
    holeTrueWrap.setAttribute('data-browser-hole', 'true');
    const holeTrueVp = document.createElement('div');
    holeTrueVp.setAttribute('data-testid', 'autoscroll-viewport');
    mockRect(holeTrueVp, { top: 75, left: 1120, width: 760, height: 850 });
    attachScrollMetrics(holeTrueVp, { scrollTop: 200, scrollHeight: 2000, clientHeight: 850 });
    const holeTrueTurn = document.createElement('div');
    holeTrueTurn.setAttribute('data-testid', 'agent-response');
    mockRect(holeTrueTurn, { top: 850, left: 1140, width: 700, height: 200 });
    holeTrueVp.appendChild(holeTrueTurn);
    holeTrueWrap.appendChild(holeTrueVp);
    dom.mainBody.appendChild(holeTrueWrap);

    // Viewport 4: Inside [data-browser-hole=""] (empty-string boolean attr) -> MUST be ignored!
    const holeEmptyWrap = document.createElement('div');
    holeEmptyWrap.setAttribute('data-browser-hole', '');
    const holeEmptyVp = document.createElement('div');
    holeEmptyVp.setAttribute('data-testid', 'autoscroll-viewport');
    mockRect(holeEmptyVp, { top: 75, left: 1120, width: 760, height: 850 });
    attachScrollMetrics(holeEmptyVp, { scrollTop: 200, scrollHeight: 2000, clientHeight: 850 });
    const holeEmptyTurn = document.createElement('div');
    holeEmptyTurn.setAttribute('data-testid', 'agent-response');
    mockRect(holeEmptyTurn, { top: 850, left: 1140, width: 700, height: 200 });
    holeEmptyVp.appendChild(holeEmptyTurn);
    holeEmptyWrap.appendChild(holeEmptyVp);
    dom.mainBody.appendChild(holeEmptyWrap);

    const cfg = makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } });
    const h = trackHarness({ config: cfg });
    const ac = trackAc();

    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll(12);
    await flushMicrotasks(6);

    // Initial state: main has bottom fade ONLY; sub has top fade ONLY; both browser-holes ignored
    expect(mainTurn.getAttribute('data-apogee-top-fade')).toBeNull();
    expect(mainTurn.getAttribute('data-apogee-bottom-fade')).toBe('1');
    expect(mainTurn.style.getPropertyValue('--apogee-bottom-fade-end')).toBe('85px');
    expect(mainTurn.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('57px');

    expect(subTurn.getAttribute('data-apogee-top-fade')).toBe('1');
    expect(subTurn.getAttribute('data-apogee-bottom-fade')).toBeNull();

    expect(holeTrueTurn.getAttribute('data-apogee-bottom-fade')).toBeNull();
    expect(holeTrueTurn.getAttribute('data-apogee-top-fade')).toBeNull();
    expect(holeEmptyTurn.getAttribute('data-apogee-bottom-fade')).toBeNull();
    expect(holeEmptyTurn.getAttribute('data-apogee-top-fade')).toBeNull();

    // Spy on collectors BEFORE scroll burst -> MUST NEVER be called during scroll events!
    const glassCollectSpy = vi.spyOn(h.host, 'collectSoftGlassTargets');
    const clearCollectSpy = vi.spyOn(h.host, 'collectCanvasBackdropClearTargets');
    const fadeVpCollectSpy = vi.spyOn(h.host, 'collectConversationTopFadeViewports');

    // Scroll subagent UP by 100px -> subTurn gets BOTH top & bottom fade; main unchanged
    subScroll.scrollTop = 500; // remainingBottom = 100 -> eff = 28
    await dispatchScroll(subVp);
    expect(subTurn.getAttribute('data-apogee-top-fade')).toBe('1');
    expect(subTurn.getAttribute('data-apogee-bottom-fade')).toBe('1');
    expect(subTurn.style.getPropertyValue('--apogee-bottom-fade-end')).toBe('890px'); // 970 - 80
    expect(subTurn.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('862px');
    expect(mainTurn.getAttribute('data-apogee-bottom-fade')).toBe('1');

    // Rapid scroll burst on main + ignored browser-hole viewports
    for (let step = 1; step <= 8; step += 1) {
      mainScroll.scrollTop = 1072 + step * 3; // traverses progressive ramp down to bottom
      mockRect(mainTurn, { top: 890 - step, left: 340, width: 700, height: 150 });
      await dispatchScroll(mainVp);
    }
    await dispatchScroll(holeTrueVp);
    await dispatchScroll(holeEmptyVp);
    await flushMicrotasks(12);

    // Main now scrolled to 1096 -> remainingBottom = 4 -> eff = 4px; sub still has bottom fade; holes still ignored
    expect(mainTurn.getAttribute('data-apogee-bottom-fade')).toBe('1');
    expect(parsePxVar(mainTurn, '--apogee-bottom-fade-end') - parsePxVar(mainTurn, '--apogee-bottom-fade-start')).toBeCloseTo(4, 4);
    expect(subTurn.getAttribute('data-apogee-bottom-fade')).toBe('1');
    expect(holeTrueTurn.getAttribute('data-apogee-bottom-fade')).toBeNull();
    expect(holeEmptyTurn.getAttribute('data-apogee-bottom-fade')).toBeNull();

    // Scroll main all the way to bottom -> main clears bottom fade while sub KEEPS bottom fade!
    mainScroll.scrollTop = 1100;
    await dispatchScroll(mainVp);
    expect(mainTurn.getAttribute('data-apogee-bottom-fade')).toBeNull();
    expect(mainTurn.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('');
    expect(mainTurn.style.getPropertyValue('--apogee-bottom-fade-end')).toBe('');
    expect(subTurn.getAttribute('data-apogee-bottom-fade')).toBe('1');

    await flushMicrotasks(12);
    expect(glassCollectSpy).not.toHaveBeenCalled();
    expect(clearCollectSpy).not.toHaveBeenCalled();
    expect(fadeVpCollectSpy).not.toHaveBeenCalled();
  });

  // ===========================================================================
  // 7. Zero-Residue Teardown (Scroll-to-Bottom, Stage -> none, Re-enable, Abort)
  // ===========================================================================
  it('7. zero-residue teardown: scroll-to-bottom, stage -> { kind: "none" }, re-enable idempotency, ac.abort(), post-abort scroll immunity, and collapsed viewport safety', async () => {
    const gfx = installWebgl2And2DMock();
    try {
      const dom = mountAntigravityWorkbenchDom();
      const vp = dom.autoScroll;
      mockRect(vp, { top: 75, left: 316, width: 1595, height: 900 });
      const scroll = attachScrollMetrics(vp, {
        scrollTop: 300,
        scrollHeight: 2000,
        clientHeight: 900,
      });

      const scrollContent = document.createElement('div');
      mockRect(scrollContent, { top: -225, left: 480, width: 800, height: 2000 });

      const tallLeaf = document.createElement('div');
      tallLeaf.setAttribute('data-testid', 'agent-response');
      mockRect(tallLeaf, { top: -100, left: 480, width: 800, height: 1200 }); // straddles both top & bottom

      const bubble = document.createElement('div');
      bubble.setAttribute('data-testid', 'user-message-bubble');
      bubble.style.borderRadius = '20px';
      mockRect(bubble, { top: 910, left: 520, width: 720, height: 100 });
      const bubbleContent = document.createElement('div');
      bubbleContent.setAttribute('data-testid', 'user-message-content');
      bubbleContent.textContent = 'Bottom bubble';
      mockRect(bubbleContent, { top: 924, left: 536, width: 688, height: 72 });
      bubble.appendChild(bubbleContent);

      scrollContent.append(tallLeaf, bubble);
      vp.appendChild(scrollContent);

      const cfg = makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } });
      const h = trackHarness({ config: cfg });
      const ac = trackAc();

      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(12);
      await flushMicrotasks(6);

      const bubblePlate = bubble.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]')!;
      expect(bubblePlate).not.toBeNull();
      mockRect(bubblePlate, { top: 910, left: 520, width: 720, height: 100 });
      await dispatchScroll(vp);

      const trackedEls = [vp, scrollContent, tallLeaf, bubble, bubblePlate, bubbleContent];
      const assertZeroBottomResidue = (ctx: string) => {
        expect(document.querySelectorAll('[data-apogee-bottom-fade]'), `${ctx}: zero bottom-fade attrs`).toHaveLength(0);
        for (const el of trackedEls) {
          expect(el.style.getPropertyValue('--apogee-bottom-fade-start'), `${ctx}: clean bottom start`).toBe('');
          expect(el.style.getPropertyValue('--apogee-bottom-fade-end'), `${ctx}: clean bottom end`).toBe('');
        }
      };
      const assertZeroAllFadeResidue = (ctx: string) => {
        assertZeroBottomResidue(ctx);
        expect(document.querySelectorAll('[data-apogee-top-fade]'), `${ctx}: zero top-fade attrs`).toHaveLength(0);
        for (const el of trackedEls) {
          expect(el.style.getPropertyValue('--apogee-top-fade-start'), `${ctx}: clean top start`).toBe('');
          expect(el.style.getPropertyValue('--apogee-top-fade-end'), `${ctx}: clean top end`).toBe('');
        }
      };

      // Confirm active fades on both plain leaf and Soft Glass bubble children
      expect(tallLeaf.getAttribute('data-apogee-top-fade')).toBe('1');
      expect(tallLeaf.getAttribute('data-apogee-bottom-fade')).toBe('1');
      expect(bubblePlate.getAttribute('data-apogee-bottom-fade')).toBe('1');
      expect(bubbleContent.getAttribute('data-apogee-bottom-fade')).toBe('1');

      // Path 1: Scroll to bottom (remainingBottom = 0.5) -> zero bottom residue everywhere
      scroll.scrollTop = 1099.5;
      await dispatchScroll(vp);
      assertZeroBottomResidue('scroll-to-bottom');
      expect(tallLeaf.getAttribute('data-apogee-top-fade')).toBe('1');

      // Re-activate bottom fade
      scroll.scrollTop = 300;
      await dispatchScroll(vp);
      expect(tallLeaf.getAttribute('data-apogee-bottom-fade')).toBe('1');
      expect(bubblePlate.getAttribute('data-apogee-bottom-fade')).toBe('1');

      // Path 2: Switch stage -> { kind: 'none' } -> strips ALL top & bottom attrs + vars
      const noneCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } });
      h.setConfig(noneCfg);
      themeOpticsPlugin.onConfig?.(noneCfg);
      raf!.flushAll(8);
      await flushMicrotasks(6);
      assertZeroAllFadeResidue('stage-none');

      // Scrolling while stage is 'none' MUST NOT re-stamp anything
      scroll.scrollTop = 250;
      await dispatchScroll(vp);
      assertZeroAllFadeResidue('scroll-while-stage-none');

      // Path 3: Re-enable stage -> fades resume cleanly (no duplicate listener corruption)
      h.setConfig(cfg);
      themeOpticsPlugin.onConfig?.(cfg);
      raf!.flushAll(10);
      await flushMicrotasks(6);
      const reattachedPlate = bubble.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]')!;
      expect(reattachedPlate).not.toBeNull();
      mockRect(reattachedPlate, { top: 910, left: 520, width: 720, height: 100 });
      await dispatchScroll(vp);
      expect(tallLeaf.getAttribute('data-apogee-top-fade')).toBe('1');
      expect(tallLeaf.getAttribute('data-apogee-bottom-fade')).toBe('1');
      expect(reattachedPlate.getAttribute('data-apogee-bottom-fade')).toBe('1');

      // Collapsed hidden viewport (height = 0) -> cleanly clears without NaN or throwing
      mockRect(vp, { top: 75, left: 316, width: 1595, height: 0 });
      await dispatchScroll(vp);
      expect(document.querySelectorAll('[data-apogee-bottom-fade]')).toHaveLength(0);

      // Restore viewport & re-verify active fades before abort
      mockRect(vp, { top: 75, left: 316, width: 1595, height: 900 });
      await dispatchScroll(vp);
      expect(tallLeaf.getAttribute('data-apogee-bottom-fade')).toBe('1');
      expect(reattachedPlate.getAttribute('data-apogee-bottom-fade')).toBe('1');

      // Path 4: ac.abort() -> strips ALL fade attrs + vars and ignores post-abort scrolls
      ac.abort();
      raf!.flushAll(8);
      await flushMicrotasks(6);
      assertZeroAllFadeResidue('after-abort');
      expect(reattachedPlate.getAttribute('data-apogee-bottom-fade')).toBeNull();
      expect(reattachedPlate.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('');
      expect(reattachedPlate.style.getPropertyValue('--apogee-bottom-fade-end')).toBe('');

      // Post-abort scroll events MUST do nothing
      scroll.scrollTop = 200;
      await dispatchScroll(vp);
      assertZeroAllFadeResidue('post-abort-scroll');
    } finally {
      gfx.restore();
    }
  });

  // ===========================================================================
  // 8. Surface Role Isolation, Resize-Driven Scrollability & Dynamic Viewport Mounting
  // ===========================================================================
  it('8. sub-panel role isolation, window resize scrollability transitions, and dynamically mounted viewports after mount', async () => {
    // 8a. sub-panel role MUST NOT run primary conversation bottom-fade
    const subDom = mountAntigravityWorkbenchDom();
    mockRect(subDom.autoScroll, { top: 75, left: 316, width: 800, height: 900 });
    attachScrollMetrics(subDom.autoScroll, { scrollTop: 0, scrollHeight: 2000, clientHeight: 900 });
    const subRoleLeaf = document.createElement('div');
    subRoleLeaf.setAttribute('data-testid', 'agent-response');
    mockRect(subRoleLeaf, { top: 900, left: 340, width: 700, height: 140 });
    subDom.autoScroll.appendChild(subRoleLeaf);

    const cfg = makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } });
    const hSub = trackHarness({ config: cfg, surfaceRole: 'sub-panel' });
    const acSub = trackAc();
    themeOpticsPlugin.mount(hSub.ctx, acSub.signal);
    raf!.flushAll(10);
    await flushMicrotasks(6);
    await dispatchScroll(subDom.autoScroll);
    expect(subRoleLeaf.getAttribute('data-apogee-bottom-fade')).toBeNull();
    acSub.abort();
    raf!.flushAll(6);
    await flushMicrotasks(6);

    // 8b. Primary role: resize makes non-scrollable viewport scrollable -> bottom fade activates; resize back -> clears!
    document.body.replaceChildren();
    const dom = mountAntigravityWorkbenchDom();
    const vp = dom.autoScroll;
    mockRect(vp, { top: 75, left: 316, width: 1595, height: 900 });
    const scroll = attachScrollMetrics(vp, {
      scrollTop: 0,
      scrollHeight: 800,
      clientHeight: 900, // initially non-scrollable
    });
    const leaf = document.createElement('div');
    leaf.setAttribute('data-testid', 'agent-response');
    mockRect(leaf, { top: 500, left: 480, width: 800, height: 140 }); // 500..640
    vp.appendChild(leaf);

    const h = trackHarness({ config: cfg });
    const ac = trackAc();
    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll(10);
    await flushMicrotasks(6);
    expect(leaf.getAttribute('data-apogee-bottom-fade')).toBeNull();

    // Window shrinks -> viewport now 75..575 (height=500), scrollHeight=800 > clientHeight=500 -> bottom band [547, 575]
    mockRect(vp, { top: 75, left: 316, width: 1595, height: 500 });
    scroll.clientHeight = 500;
    window.dispatchEvent(new Event('resize'));
    raf!.flushAll(8);
    await flushMicrotasks(6);

    expect(leaf.getAttribute('data-apogee-bottom-fade')).toBe('1');
    expect(leaf.style.getPropertyValue('--apogee-bottom-fade-end')).toBe('75px'); // 575 - 500
    expect(leaf.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('47px');

    // Window expands back -> non-scrollable again -> bottom fade clears on resize!
    mockRect(vp, { top: 75, left: 316, width: 1595, height: 900 });
    scroll.clientHeight = 900;
    window.dispatchEvent(new Event('resize'));
    raf!.flushAll(8);
    await flushMicrotasks(6);
    expect(leaf.getAttribute('data-apogee-bottom-fade')).toBeNull();

    // 8c. Dynamically inserted second viewport (e.g. subagent pane opened after mount)
    const lateVp = document.createElement('div');
    lateVp.setAttribute('data-testid', 'autoscroll-viewport');
    mockRect(lateVp, { top: 100, left: 1120, width: 760, height: 800 }); // 100..900, band [872, 900]
    const lateScroll = attachScrollMetrics(lateVp, {
      scrollTop: 0,
      scrollHeight: 1600,
      clientHeight: 800,
    });
    const lateLeaf = document.createElement('div');
    lateLeaf.setAttribute('data-testid', 'agent-response');
    mockRect(lateLeaf, { top: 840, left: 1140, width: 700, height: 120 }); // end = 60, start = 32
    lateVp.appendChild(lateLeaf);
    dom.mainBody.appendChild(lateVp);

    await flushMicrotasks(10);
    raf!.flushAll(10);
    await flushMicrotasks(6);

    expect(lateLeaf.getAttribute('data-apogee-bottom-fade')).toBe('1');
    expect(lateLeaf.style.getPropertyValue('--apogee-bottom-fade-end')).toBe('60px');
    expect(lateLeaf.style.getPropertyValue('--apogee-bottom-fade-start')).toBe('32px');

    // Scrolling the dynamically inserted viewport to bottom clears its bottom fade!
    lateScroll.scrollTop = 800;
    await dispatchScroll(lateVp);
    expect(lateLeaf.getAttribute('data-apogee-bottom-fade')).toBeNull();
  });
});
