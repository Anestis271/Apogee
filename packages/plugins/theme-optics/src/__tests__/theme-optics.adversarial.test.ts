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
  ActivityState,
  AdaptivePalette,
  ApogeeConfig,
  PaletteId,
  SurfaceRole,
  WallpaperStatus,
} from '@apogee/protocol';
import themeOpticsPlugin from '../index';
import wallpaperPlugin from '../../../wallpaper/src/index';

const STYLE_ID = 'apogee-theme-optics-css';
const STAGE_ID = 'apogee-bg-stage';
const PLANE_SHELL_ID = 'apogee-plane-shell';
const PLANE_WELL_ID = 'apogee-plane-well';

// Vitest stubs `.css?inline` to `""` when CSS processing is disabled; read the real stylesheet
// from disk so every CSS invariant assertion runs non-vacuously against actual production CSS.
const REAL_THEME_CSS = fs.readFileSync(path.resolve(import.meta.dirname, '../theme.css'), 'utf8');

function makeDefaultConfig(overrides?: {
  theme?: Partial<ApogeeConfig['theme']>;
  material?: Partial<ApogeeConfig['material']>;
  typography?: Partial<ApogeeConfig['typography']>;
  wallpaper?: Partial<ApogeeConfig['wallpaper']>;
}): ApogeeConfig {
  return {
    schemaVersion: 2,
    theme: {
      palette: 'zenith-dark',
      followHostScheme: false,
      motion: 'precision',
      horizonAura: true,
      smoothCaret: true,
      streamingInkFade: true,
      canvasScrimOpacity: 0.84,
      ...overrides?.theme,
    },
    material: {
      wellOpacity: 0.86,
      wellBlurPx: 8,
      shellOpacity: 0.78,
      shellBlurPx: 20,
      surfaceOpacity: 0.72,
      surfaceBlurPx: 12,
      blurStrategy: 'gpu-downsampled-blur',
      ...overrides?.material,
    },
    typography: {
      preferVfCjk: true,
      useLocalFonts: false,
      monoFamily: 'Maple Mono',
      ...overrides?.typography,
    },
    wallpaper: {
      enabled: false,
      source: { kind: 'none' },
      sidebarGlass: 'prebaked',
      opacity: 1,
      blurPx: 16,
      maxFps: 30,
      pauseOnBlur: true,
      pauseOnStreaming: true,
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

function makeAdaptivePalette(): AdaptivePalette {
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
    },
  };
}

function makeWallpaperStatus(overrides?: Partial<WallpaperStatus>): WallpaperStatus {
  return {
    workerRunning: false,
    paused: true,
    activeFps: 0,
    mediaUrl: null,
    preblurUrl: null,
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

function setViewportSize(width: number, height: number): void {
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
}

function setNavigatorPlatform(platform: string, userAgent: string): () => void {
  const nav = globalThis.navigator;
  const origPlatformDesc = Object.getOwnPropertyDescriptor(nav, 'platform');
  const origUaDesc = Object.getOwnPropertyDescriptor(nav, 'userAgent');

  Object.defineProperty(nav, 'platform', { configurable: true, get: () => platform });
  Object.defineProperty(nav, 'userAgent', { configurable: true, get: () => userAgent });

  return () => {
    if (origPlatformDesc) Object.defineProperty(nav, 'platform', origPlatformDesc);
    else delete (nav as unknown as Record<string, unknown>).platform;

    if (origUaDesc) Object.defineProperty(nav, 'userAgent', origUaDesc);
    else delete (nav as unknown as Record<string, unknown>).userAgent;
  };
}

function createHarness(options?: {
  config?: ApogeeConfig;
  surfaceRole?: SurfaceRole;
  adaptivePalette?: AdaptivePalette | null;
  wallpaperStatus?: WallpaperStatus;
  sameOriginFrames?: Document[];
}) {
  let config = options?.config ?? makeDefaultConfig();
  let adaptivePalette = options?.adaptivePalette ?? null;
  let wallpaperStatus = options?.wallpaperStatus ?? makeWallpaperStatus();

  const host = new HostAdapter(document);
  if (options?.sameOriginFrames) {
    vi.spyOn(host, 'discoverSameOriginFrames').mockReturnValue(options.sameOriginFrames);
  }
  const domHub = new DomEventHub();
  const perf = new PerfGovernor(host);
  const fontLoader = new LocalFontLoader(
    { origin: 'http://127.0.0.1:43210', token: 'test-token' },
    { doc: document, fetch: vi.fn() as unknown as typeof fetch }
  );
  const rpc = {
    buildMediaUrl: (path: string) => `http://127.0.0.1:43210${path}`,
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

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

interface RafController {
  readonly pendingCount: () => number;
  readonly requestCount: () => number;
  readonly cancelCount: () => number;
  flushNext(nowMs?: number): number;
  flushAll(maxSteps?: number, stepMs?: number): number;
  restore(): void;
}

function installManualRaf(): RafController {
  const origRaf = globalThis.requestAnimationFrame;
  const origCaf = globalThis.cancelAnimationFrame;

  let nextId = 1;
  let now = 100;
  let reqCalls = 0;
  let cancelCalls = 0;
  const callbacks = new Map<number, FrameRequestCallback>();

  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    reqCalls += 1;
    const id = nextId++;
    callbacks.set(id, cb);
    return id;
  }) as typeof requestAnimationFrame;

  globalThis.cancelAnimationFrame = ((id: number) => {
    cancelCalls += 1;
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
    requestCount: () => reqCalls,
    cancelCount: () => cancelCalls,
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

function installMockCanvas2D(): {
  fillRectCalls: number;
  fillTextCalls: number;
  drawImageCalls: number;
  getImageDataCalls: number;
  restore: () => void;
} {
  const stats = {
    fillRectCalls: 0,
    fillTextCalls: 0,
    drawImageCalls: 0,
    getImageDataCalls: 0,
  };
  const origGetContext = HTMLCanvasElement.prototype.getContext;

  const makeGradient = () => ({ addColorStop: vi.fn() });
  const fakeCtx = {
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    fillStyle: '',
    font: '',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    createLinearGradient: vi.fn(makeGradient),
    createRadialGradient: vi.fn(makeGradient),
    save: vi.fn(),
    restore: vi.fn(),
    drawImage: vi.fn(() => {
      stats.drawImageCalls += 1;
    }),
    getImageData: vi.fn(() => {
      stats.getImageDataCalls += 1;
      throw new Error('getImageData is strictly forbidden on renderer main thread');
    }),
    fillRect: vi.fn(() => {
      stats.fillRectCalls += 1;
    }),
    fillText: vi.fn(() => {
      stats.fillTextCalls += 1;
    }),
  };

  HTMLCanvasElement.prototype.getContext = vi.fn(
    () => fakeCtx as unknown as CanvasRenderingContext2D
  ) as unknown as typeof HTMLCanvasElement.prototype.getContext;

  return {
    get fillRectCalls() {
      return stats.fillRectCalls;
    },
    get fillTextCalls() {
      return stats.fillTextCalls;
    },
    get drawImageCalls() {
      return stats.drawImageCalls;
    },
    get getImageDataCalls() {
      return stats.getImageDataCalls;
    },
    restore: () => {
      HTMLCanvasElement.prototype.getContext = origGetContext;
    },
  };
}

function mountHostWorkbenchDom(): {
  shell: HTMLDivElement;
  sidebar: HTMLElement;
  viewport: HTMLDivElement;
  auxBar: HTMLDivElement;
  composer: HTMLDivElement;
  card: HTMLDivElement;
} {
  const shell = document.createElement('div');
  shell.setAttribute('data-testid', 'workbench-shell');

  const sidebar = document.createElement('aside');
  sidebar.setAttribute('data-testid', 'sidebar-split');
  sidebar.style.borderRadius = '12px';

  const viewport = document.createElement('div');
  viewport.setAttribute('data-testid', 'conversation-view');
  viewport.style.borderRadius = '14px';

  const auxBar = document.createElement('div');
  auxBar.setAttribute('data-testid', 'auxiliary-bar');
  auxBar.style.borderRadius = '14px';

  const composer = document.createElement('div');
  composer.setAttribute('data-testid', 'agent-input-box');
  composer.style.borderRadius = '16px';

  const card = document.createElement('div');
  card.setAttribute('data-testid', 'message-card');
  card.style.borderRadius = '10px';

  viewport.appendChild(card);
  shell.append(sidebar, viewport, auxBar, composer);
  document.body.appendChild(shell);

  return { shell, sidebar, viewport, auxBar, composer, card };
}

describe('M1 Adversarial: theme-optics & wallpaper invariants', () => {
  const activeControllers: AbortController[] = [];
  const activeHarnesses: Array<ReturnType<typeof createHarness>> = [];
  let raf: RafController | null = null;
  let restoreNav: (() => void) | null = null;
  let canvasMock: ReturnType<typeof installMockCanvas2D> | null = null;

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
    setViewportSize(1440, 900);
    raf = installManualRaf();
  });

  afterEach(() => {
    for (const ac of activeControllers.splice(0)) {
      ac.abort();
    }
    for (const h of activeHarnesses.splice(0)) {
      h.dispose();
    }
    canvasMock?.restore();
    canvasMock = null;
    restoreNav?.();
    restoreNav = null;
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

  // 1. Native Geometry Preservation
  it('1. preserves Antigravity native geometry (zero border-radius or card-flattening overrides in CSS or DOM)', () => {
    const dom = mountHostWorkbenchDom();
    const h = trackHarness({ config: makeDefaultConfig() });
    const ac = trackAc();

    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    const styleEl = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
    expect(styleEl).not.toBeNull();

    const cssSource =
      styleEl!.textContent && styleEl!.textContent.trim().length > 0
        ? styleEl!.textContent
        : REAL_THEME_CSS;
    const cssNoComments = stripCssComments(cssSource);
    expect(cssNoComments.length).toBeGreaterThan(500);
    // Must NEVER override border-radius (no border-radius: 0px or card flattening)
    expect(cssNoComments).not.toMatch(/border-radius\s*:/i);
    expect(cssNoComments).not.toMatch(/border-(?:top|bottom)-(?:left|right)-radius\s*:/i);

    // Host inline native radii stay completely untouched
    expect(dom.sidebar.style.borderRadius).toBe('12px');
    expect(dom.viewport.style.borderRadius).toBe('14px');
    expect(dom.composer.style.borderRadius).toBe('16px');
    expect(dom.card.style.borderRadius).toBe('10px');
  });

  // 2. Geometrically Mutually Exclusive Dual-Zone Backdrops
  it('2a. mounts #apogee-plane-shell and #apogee-plane-well as direct siblings of #apogee-bg-stage with evenodd single-rect & L-shaped 2-rect cutouts', () => {
    const dom = mountHostWorkbenchDom();
    mockRect(dom.viewport, { top: 40, left: 240, width: 640, height: 820 });
    mockRect(dom.auxBar, { top: 0, left: 0, width: 0, height: 0 }); // initially hidden/zero-area

    const cfg = makeDefaultConfig({
      wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
      material: { wellOpacity: 0.65, wellBlurPx: 6, shellOpacity: 0.85, shellBlurPx: 24 },
    });
    const h = trackHarness({ config: cfg });
    const wpAc = trackAc();
    const themeAc = trackAc();

    // Mount wallpaper first, then theme-optics
    wallpaperPlugin.mount(h.ctx, wpAc.signal);
    themeOpticsPlugin.mount(h.ctx, themeAc.signal);
    raf!.flushAll();

    const stage = document.getElementById(STAGE_ID);
    const shellPlane = document.getElementById(PLANE_SHELL_ID);
    const wellPlane = document.getElementById(PLANE_WELL_ID);
    expect(stage).not.toBeNull();
    expect(shellPlane).not.toBeNull();
    expect(wellPlane).not.toBeNull();

    // Direct siblings on document.body with ZERO intervening Backdrop-Root wrapper
    expect(stage!.parentElement).toBe(document.body);
    expect(shellPlane!.parentElement).toBe(document.body);
    expect(wellPlane!.parentElement).toBe(document.body);
    expect(stage!.nextElementSibling).toBe(shellPlane);
    expect(shellPlane!.nextElementSibling).toBe(wellPlane);

    // Single-rect Zone A: shell uses evenodd cutout with 2 subpaths (outer + 1 well), well covers 1 subpath
    const singleShellClip = shellPlane!.style.clipPath;
    const singleWellClip = wellPlane!.style.clipPath;
    expect(singleShellClip).toMatch(/^path\(evenodd,\s*"M 0 0 H 1440 V 900 H 0 Z M .+? Z"\)$/);
    expect((singleShellClip.match(/\bM /g) ?? []).length).toBe(2);
    expect(wellPlane!.style.display).not.toBe('none');
    expect(singleWellClip).toMatch(/^path\("M .+? Z"\)$/);
    expect((singleWellClip.match(/\bM /g) ?? []).length).toBe(1);

    // Now reveal auxiliaryBar -> L-shaped 2-rect union!
    mockRect(dom.auxBar, { top: 40, left: 880, width: 380, height: 600 });
    h.host.invalidateCache();
    window.dispatchEvent(new Event('resize'));
    raf!.flushAll();

    const lShellClip = shellPlane!.style.clipPath;
    const lWellClip = wellPlane!.style.clipPath;
    expect(lShellClip).toMatch(/^path\(evenodd,\s*"M 0 0 H 1440 V 900 H 0 Z /);
    // 1 outer subpath + 2 disjoint Zone A subpaths = 3 subpaths
    expect((lShellClip.match(/\bM /g) ?? []).length).toBe(3);
    expect((lWellClip.match(/\bM /g) ?? []).length).toBe(2);
    expect(wellPlane!.style.display).not.toBe('none');

    // Slightly overlapping 2-rect Zone A MUST be trimmed disjoint so evenodd never double-flips
    mockRect(dom.auxBar, { top: 40, left: 874, width: 386, height: 600 }); // 6px overlap with viewport [240..880]
    window.dispatchEvent(new Event('resize'));
    raf!.flushAll();
    const trimmedClip = shellPlane!.style.clipPath;
    expect((trimmedClip.match(/\bM /g) ?? []).length).toBe(3);
    expect(trimmedClip).not.toContain('874');
  });

  it('2b. keeps direct sibling ordering even when theme-optics mounts before wallpaper, and falls back unclipped when Zone A is null', () => {
    // Empty DOM (no conversationViewport or auxiliaryBar -> measureZoneABounds() === null)
    const cfg = makeDefaultConfig({
      wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
    });
    const h = trackHarness({ config: cfg });
    const themeAc = trackAc();
    const wpAc = trackAc();

    // Reverse mount order: theme-optics BEFORE wallpaper
    themeOpticsPlugin.mount(h.ctx, themeAc.signal);
    raf!.flushAll();
    wallpaperPlugin.mount(h.ctx, wpAc.signal);
    raf!.flushAll();

    const stage = document.getElementById(STAGE_ID);
    const shellPlane = document.getElementById(PLANE_SHELL_ID);
    const wellPlane = document.getElementById(PLANE_WELL_ID);
    expect(stage).not.toBeNull();
    expect(shellPlane).not.toBeNull();
    expect(wellPlane).not.toBeNull();

    // Direct siblings in strict Plane 0 -> Plane 1 order
    expect(stage!.parentElement).toBe(document.body);
    expect(shellPlane!.parentElement).toBe(document.body);
    expect(wellPlane!.parentElement).toBe(document.body);
    expect(stage!.nextElementSibling).toBe(shellPlane);
    expect(shellPlane!.nextElementSibling).toBe(wellPlane);

    // Null Zone A fallback: Zone A hidden, Zone B unclipped full window
    expect(wellPlane!.style.display).toBe('none');
    expect(shellPlane!.style.clipPath).toBe('none');
  });

  it('2c. does not mount dual-zone backdrop planes on sub-panel surfaces', () => {
    const dom = mountHostWorkbenchDom();
    mockRect(dom.viewport, { top: 40, left: 240, width: 640, height: 820 });
    const cfg = makeDefaultConfig({ wallpaper: { enabled: true } });
    const h = trackHarness({ config: cfg, surfaceRole: 'sub-panel' });
    const ac = trackAc();

    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    expect(document.getElementById(PLANE_SHELL_ID)).toBeNull();
    expect(document.getElementById(PLANE_WELL_ID)).toBeNull();
    expect(document.documentElement.getAttribute('data-apogee-stage-active')).toBeNull();
  });

  // 3. Floating Composer & Zero-Blur Scrolling Viewport
  it('3. marks floating composer with data-apogee-floating-composer="1", clears when docked, and NEVER applies backdrop-filter to scrolling viewport', () => {
    const dom = mountHostWorkbenchDom();
    mockRect(dom.viewport, { top: 40, left: 240, width: 700, height: 700 }); // bottom = 740
    mockRect(dom.auxBar, { top: 0, left: 0, width: 0, height: 0 });
    mockRect(dom.composer, { top: 640, left: 280, width: 620, height: 90 }); // floating over well

    const cfg = makeDefaultConfig({
      wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
      material: { blurStrategy: 'decoupled-backdrop', wellBlurPx: 12, shellBlurPx: 24 },
    });
    const h = trackHarness({ config: cfg });
    const ac = trackAc();

    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    expect(dom.composer.getAttribute('data-apogee-floating-composer')).toBe('1');
    expect(dom.viewport.getAttribute('data-apogee-surface')).toBe('well');

    // Move composer docked cleanly below Zone A -> attribute MUST clear
    mockRect(dom.composer, { top: 740, left: 240, width: 700, height: 100 });
    window.dispatchEvent(new Event('resize'));
    raf!.flushAll();
    expect(dom.composer.getAttribute('data-apogee-floating-composer')).toBeNull();

    // Structural CSS invariant: inspect every CSS rule block that applies `backdrop-filter: blur(`
    const styleEl = document.getElementById(STYLE_ID) as HTMLStyleElement;
    const rawCss =
      styleEl.textContent && styleEl.textContent.trim().length > 0
        ? styleEl.textContent
        : REAL_THEME_CSS;
    const css = stripCssComments(rawCss);
    expect(css.length).toBeGreaterThan(500);
    const ruleRegex = /([^{}]+)\{([^{}]+)\}/g;
    let match: RegExpExecArray | null;
    while ((match = ruleRegex.exec(css)) !== null) {
      const selector = match[1].trim();
      const body = match[2];
      if (/backdrop-filter\s*:\s*blur\(/i.test(body)) {
        const isAllowedTarget =
          selector.includes('#apogee-plane-shell') ||
          selector.includes('#apogee-plane-well') ||
          selector.includes("[data-apogee-floating-composer='1']") ||
          selector.includes("[data-apogee-surface-card='1']");
        expect(
          isAllowedTarget,
          `disallowed selector received live backdrop-filter blur: ${selector}`
        ).toBe(true);
        expect(selector).not.toContain("[data-apogee-surface='well']");
      }
    }

    // Also verify stage-active well explicitly enforces `backdrop-filter: none !important`
    expect(css).toMatch(
      /\[data-apogee-surface='well'\][\s\S]*?backdrop-filter\s*:\s*none\s*!important/i
    );
    expect(dom.viewport.style.backdropFilter).toBe('');
  });

  // 4. Palettes, PaletteId::Auto & Zero :root @property Animation
  it('4. enforces --apogee-on-accent on all 4 curated palettes, instant dark/light AdaptivePalette switching with fallback, and zero @property animations', () => {
    const h = trackHarness({ config: makeDefaultConfig({ theme: { palette: 'zenith-dark' } }) });
    const ac = trackAc();

    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    const styleEl = document.getElementById(STYLE_ID) as HTMLStyleElement;
    const rawCss =
      styleEl.textContent && styleEl.textContent.trim().length > 0
        ? styleEl.textContent
        : REAL_THEME_CSS;
    const css = stripCssComments(rawCss);
    expect(css.length).toBeGreaterThan(500);

    // Zero @property rules and zero :root animations
    expect(css).not.toMatch(/@property\b/i);
    expect(css).not.toMatch(/@keyframes\b/i);

    // All 4 curated palettes define --apogee-on-accent with WCAG-compliant tokens
    const curatedPalettes: Array<{ id: Exclude<PaletteId, 'auto'>; scheme: 'dark' | 'light' }> = [
      { id: 'zenith-dark', scheme: 'dark' },
      { id: 'graphite-warm', scheme: 'dark' },
      { id: 'alabaster-light', scheme: 'light' },
      { id: 'porcelain-cool', scheme: 'light' },
    ];
    expect(css).toMatch(/:root\[data-apogee-active='1'\][\s\S]*?--apogee-on-accent\s*:/);
    for (const p of curatedPalettes) {
      if (p.id !== 'zenith-dark') {
        expect(css).toMatch(
          new RegExp(`\\[data-apogee-palette='${p.id}'\\][\\s\\S]*?--apogee-on-accent\\s*:`)
        );
      }
      const next = makeDefaultConfig({ theme: { palette: p.id, followHostScheme: false } });
      h.setConfig(next);
      themeOpticsPlugin.onConfig?.(next);
      raf!.flushAll();
      expect(document.documentElement.getAttribute('data-apogee-palette')).toBe(p.id);
      expect(document.documentElement.getAttribute('data-apogee-scheme')).toBe(p.scheme);
    }

    // PaletteId::Auto with adaptive === null -> graceful curated fallback (dark -> zenith-dark, light -> porcelain-cool)
    document.documentElement.dataset.theme = 'dark';
    const autoCfg = makeDefaultConfig({ theme: { palette: 'auto', followHostScheme: true } });
    h.setConfig(autoCfg);
    themeOpticsPlugin.onConfig?.(autoCfg);
    raf!.flushAll();
    expect(document.documentElement.getAttribute('data-apogee-palette')).toBe('zenith-dark');
    expect(document.documentElement.style.getPropertyValue('--apogee-zone-a')).toBe('');

    document.documentElement.dataset.theme = 'light';
    themeOpticsPlugin.onConfig?.(autoCfg);
    raf!.flushAll();
    expect(document.documentElement.getAttribute('data-apogee-palette')).toBe('porcelain-cool');

    // Push AdaptivePalette via onAdaptivePalette() -> immediate light tokens
    const adaptive = makeAdaptivePalette();
    h.setAdaptive(adaptive);
    themeOpticsPlugin.onAdaptivePalette?.(adaptive);
    raf!.flushAll();
    expect(document.documentElement.getAttribute('data-apogee-palette')).toBe('auto');
    expect(document.documentElement.getAttribute('data-apogee-scheme')).toBe('light');
    expect(document.documentElement.style.getPropertyValue('--apogee-zone-a')).toBe(
      adaptive.light.zoneA
    );
    expect(document.documentElement.style.getPropertyValue('--apogee-zone-b')).toBe(
      adaptive.light.zoneB
    );
    expect(document.documentElement.style.getPropertyValue('--apogee-accent')).toBe(
      adaptive.light.accent
    );
    expect(document.documentElement.style.getPropertyValue('--apogee-on-accent')).toBe(
      adaptive.light.onAccent
    );

    // Instant flip to dark scheme -> dark tokens applied immediately
    document.documentElement.dataset.theme = 'dark';
    themeOpticsPlugin.onConfig?.(autoCfg);
    raf!.flushAll();
    expect(document.documentElement.getAttribute('data-apogee-palette')).toBe('auto');
    expect(document.documentElement.getAttribute('data-apogee-scheme')).toBe('dark');
    expect(document.documentElement.style.getPropertyValue('--apogee-zone-a')).toBe(
      adaptive.dark.zoneA
    );
    expect(document.documentElement.style.getPropertyValue('--apogee-on-accent')).toBe(
      adaptive.dark.onAccent
    );

    // Switching back from 'auto' to curated removes inline adaptive overrides
    const backCurated = makeDefaultConfig({
      theme: { palette: 'graphite-warm', followHostScheme: false },
    });
    h.setConfig(backCurated);
    themeOpticsPlugin.onConfig?.(backCurated);
    raf!.flushAll();
    expect(document.documentElement.getAttribute('data-apogee-palette')).toBe('graphite-warm');
    expect(document.documentElement.style.getPropertyValue('--apogee-zone-a')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--apogee-on-accent')).toBe('');
  });

  // 5. Typography & Zero-Residue Teardown
  it('5a. applies Maple Mono default stack and platform-aware PingFang SC (macOS) vs Noto Sans SC (Win/Linux)', () => {
    // Windows / Linux
    restoreNav = setNavigatorPlatform('Win32', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
    const hWin = trackHarness({ config: makeDefaultConfig() });
    const acWin = trackAc();
    themeOpticsPlugin.mount(hWin.ctx, acWin.signal);
    raf!.flushAll();

    const winSans = document.documentElement.style.getPropertyValue('--apogee-font-sans');
    const winMono = document.documentElement.style.getPropertyValue('--apogee-font-mono');
    expect(winSans).toContain('Google Sans');
    expect(winSans).toContain('Noto Sans SC');
    expect(winSans).not.toContain('PingFang SC');
    expect(winMono).toMatch(/^'Maple Mono'/);

    acWin.abort();
    restoreNav();

    // macOS
    restoreNav = setNavigatorPlatform(
      'MacIntel',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36'
    );
    const hMac = trackHarness({ config: makeDefaultConfig() });
    const acMac = trackAc();
    themeOpticsPlugin.mount(hMac.ctx, acMac.signal);
    raf!.flushAll();

    const macSans = document.documentElement.style.getPropertyValue('--apogee-font-sans');
    const macMono = document.documentElement.style.getPropertyValue('--apogee-font-mono');
    expect(macSans).toContain('Google Sans');
    expect(macSans).toContain('PingFang SC');
    expect(macSans).not.toContain('Noto Sans SC');
    expect(macMono).toMatch(/^'Maple Mono'/);
  });

  it('5b. performs 100% zero-residue teardown on signal.abort across root, planes, slots, and mirrored same-origin iframes', () => {
    document.documentElement.dataset.theme = 'dark';
    const dom = mountHostWorkbenchDom();
    mockRect(dom.viewport, { top: 40, left: 240, width: 700, height: 700 });
    mockRect(dom.auxBar, { top: 0, left: 0, width: 0, height: 0 });
    mockRect(dom.composer, { top: 640, left: 280, width: 620, height: 90 });

    const subDoc = document.implementation.createHTMLDocument('embedded-subpanel');
    const adaptive = makeAdaptivePalette();
    const cfg = makeDefaultConfig({
      theme: { palette: 'auto' },
      wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
    });
    const h = trackHarness({
      config: cfg,
      adaptivePalette: adaptive,
      sameOriginFrames: [subDoc],
    });
    const ac = trackAc();

    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    // Confirm everything is actively mounted before abort
    expect(document.getElementById(STYLE_ID)).not.toBeNull();
    expect(document.getElementById(PLANE_SHELL_ID)).not.toBeNull();
    expect(document.getElementById(PLANE_WELL_ID)).not.toBeNull();
    expect(document.documentElement.getAttribute('data-apogee-active')).toBe('1');
    expect(dom.viewport.getAttribute('data-apogee-surface')).toBe('well');
    expect(dom.viewport.getAttribute('data-apogee-stage-clear')).toBe('1');
    expect(dom.shell.getAttribute('data-apogee-stage-clear')).toBe('1');
    expect(dom.composer.getAttribute('data-apogee-stage-clear')).toBeNull();
    expect(dom.card.getAttribute('data-apogee-stage-clear')).toBeNull();
    expect(dom.composer.getAttribute('data-apogee-floating-composer')).toBe('1');
    expect(subDoc.getElementById(STYLE_ID)).not.toBeNull();
    expect(subDoc.documentElement.getAttribute('data-apogee-active')).toBe('1');
    expect(subDoc.documentElement.style.getPropertyValue('--apogee-zone-a')).toBe(
      adaptive.dark.zoneA
    );

    // Abort and verify complete zero-residue teardown
    ac.abort();

    expect(document.getElementById(STYLE_ID)).toBeNull();
    expect(document.getElementById(PLANE_SHELL_ID)).toBeNull();
    expect(document.getElementById(PLANE_WELL_ID)).toBeNull();
    expect(
      Array.from(document.documentElement.attributes).filter((a) =>
        a.name.startsWith('data-apogee-')
      )
    ).toEqual([]);
    expect(document.documentElement.style.getPropertyValue('--apogee-zone-a')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--apogee-well-opacity')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--apogee-font-sans')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--apogee-font-mono')).toBe('');
    expect(dom.viewport.getAttribute('data-apogee-surface')).toBeNull();
    expect(dom.viewport.getAttribute('data-apogee-stage-clear')).toBeNull();
    expect(dom.shell.getAttribute('data-apogee-stage-clear')).toBeNull();
    expect(dom.sidebar.getAttribute('data-apogee-surface')).toBeNull();
    expect(dom.sidebar.getAttribute('data-apogee-stage-clear')).toBeNull();
    expect(dom.composer.getAttribute('data-apogee-floating-composer')).toBeNull();

    // Mirrored same-origin iframe document cleaned completely
    expect(subDoc.getElementById(STYLE_ID)).toBeNull();
    expect(
      Array.from(subDoc.documentElement.attributes).filter((a) => a.name.startsWith('data-apogee-'))
    ).toEqual([]);
    expect(subDoc.documentElement.style.getPropertyValue('--apogee-zone-a')).toBe('');
    expect(subDoc.documentElement.style.getPropertyValue('--apogee-font-sans')).toBe('');

    // Late callbacks after abort MUST be no-ops
    themeOpticsPlugin.onConfig?.(cfg);
    themeOpticsPlugin.onAdaptivePalette?.(adaptive);
    raf!.flushAll();
    expect(document.getElementById(STYLE_ID)).toBeNull();
    expect(document.getElementById(PLANE_SHELL_ID)).toBeNull();
  });

  // 6. Wallpaper Procedural Stage 0 FPS Pause & Teardown
  it.each(['onboarding-ambient-glow', 'character-sea-ripple'] as const)(
    '6. wallpaper procedural stage "%s" hard-pauses to 0 FPS on scrolling/streaming/blurred/hidden and removes #apogee-bg-stage on abort',
    (stageKind) => {
      canvasMock = installMockCanvas2D();
      const cfg = makeDefaultConfig({
        wallpaper: {
          enabled: true,
          source: { kind: stageKind },
          maxFps: 30,
          pauseOnBlur: true,
          pauseOnStreaming: true,
        },
      });
      const h = trackHarness({ config: cfg });
      const ac = trackAc();

      wallpaperPlugin.mount(h.ctx, ac.signal);
      // Initial reconcileStage() runs via domHub.scheduleWrite -> mounts canvas & starts rAF loop
      raf!.flushNext(100);

      const stage = document.getElementById(STAGE_ID);
      expect(stage).not.toBeNull();
      expect(stage!.getAttribute('data-apogee-owned')).toBe('1');
      const canvas = stage!.querySelector('canvas');
      expect(canvas).not.toBeNull();
      expect(canvas!.getAttribute('data-apogee-stage-kind')).toBe(stageKind);

      // While active, rAF animation loop is running and painting subsequent frames
      expect(raf!.pendingCount()).toBe(1);
      const fillsBefore = canvasMock.fillRectCalls;
      raf!.flushNext(200);
      raf!.flushNext(300);
      expect(canvasMock.fillRectCalls).toBeGreaterThan(fillsBefore);
      expect(raf!.pendingCount()).toBe(1);

      // Every suspending PerfGovernor state MUST hard-pause to 0 FPS (0 pending rAF callbacks)
      const pauseStates: ActivityState[] = ['scrolling', 'streaming', 'blurred', 'hidden'];
      for (const state of pauseStates) {
        wallpaperPlugin.onActivity?.(state);
        expect(
          raf!.pendingCount(),
          `expected 0 pending rAF (0 FPS) when PerfGovernor enters "${state}"`
        ).toBe(0);

        const fillsWhilePaused = canvasMock.fillRectCalls;
        expect(raf!.flushNext(500)).toBe(0);
        expect(canvasMock.fillRectCalls).toBe(fillsWhilePaused);

        // Returning to active resumes animation loop cleanly
        wallpaperPlugin.onActivity?.('active');
        expect(
          raf!.pendingCount(),
          `expected animation loop to resume on "active" after "${state}"`
        ).toBe(1);
      }

      // Motion 'off' must also stay at 0 FPS even when active
      const motionOff = makeDefaultConfig({
        theme: { motion: 'off' },
        wallpaper: { enabled: true, source: { kind: stageKind } },
      });
      h.setConfig(motionOff);
      wallpaperPlugin.onConfig?.(motionOff);
      raf!.flushAll();
      expect(raf!.pendingCount()).toBe(0);

      // Re-enable motion and verify abort cleanly cancels rAF and removes #apogee-bg-stage
      h.setConfig(cfg);
      wallpaperPlugin.onConfig?.(cfg);
      raf!.flushNext(900);
      expect(raf!.pendingCount()).toBe(1);

      ac.abort();
      expect(raf!.pendingCount()).toBe(0);
      expect(document.getElementById(STAGE_ID)).toBeNull();
    }
  );

  it('6b. gpu-downsampled-blur uses 160x90 GPU drawImage (zero getImageData) and pauses at 0 FPS on ambient suspension', () => {
    canvasMock = installMockCanvas2D();
    const dom = mountHostWorkbenchDom();
    mockRect(dom.viewport, { top: 40, left: 240, width: 640, height: 820 });
    mockRect(dom.auxBar, { top: 0, left: 0, width: 0, height: 0 });

    const cfg = makeDefaultConfig({
      wallpaper: {
        enabled: true,
        source: { kind: 'onboarding-ambient-glow' },
        pauseOnBlur: true,
        pauseOnStreaming: true,
      },
      material: {
        blurStrategy: 'gpu-downsampled-blur',
        wellBlurPx: 8,
        shellBlurPx: 20,
      },
    });
    const h = trackHarness({ config: cfg });
    const wpAc = trackAc();
    const themeAc = trackAc();

    wallpaperPlugin.mount(h.ctx, wpAc.signal);
    themeOpticsPlugin.mount(h.ctx, themeAc.signal);
    // Flush write -> read -> write so stage canvas + dual-zone planes mount and draw
    raf!.flushNext(100);
    raf!.flushNext(160);
    raf!.flushNext(220);

    const shellCanvas = document
      .getElementById(PLANE_SHELL_ID)
      ?.querySelector('canvas') as HTMLCanvasElement | null;
    const wellCanvas = document
      .getElementById(PLANE_WELL_ID)
      ?.querySelector('canvas') as HTMLCanvasElement | null;
    expect(shellCanvas).not.toBeNull();
    expect(wellCanvas).not.toBeNull();
    expect(shellCanvas!.width).toBe(160);
    expect(shellCanvas!.height).toBe(90);
    expect(wellCanvas!.width).toBe(160);
    expect(wellCanvas!.height).toBe(90);
    expect(canvasMock.drawImageCalls).toBeGreaterThanOrEqual(2);
    expect(canvasMock.getImageDataCalls).toBe(0);

    // Pause both plugins on streaming -> ZERO pending rAF callbacks (0 FPS across both Plane 0 & Plane 1)
    wallpaperPlugin.onActivity?.('streaming');
    themeOpticsPlugin.onActivity?.('streaming');
    raf!.flushAll();
    expect(raf!.pendingCount()).toBe(0);
    expect(canvasMock.getImageDataCalls).toBe(0);
  });

  // 7. Sub-panel Wallpaper Passthrough, Backdrop/Scrim Clear, Zero-Residue & Minified CSS Invariants
  it('7a. sub-panel supports wallpaper passthrough without spawning Plane 0/1 or data-apogee-stage-active and clears all markers when wallpaper is disabled or torn down', () => {
    const swarmRoot = document.createElement('div');
    swarmRoot.setAttribute('data-testid', 'swarm-root');
    swarmRoot.style.backgroundColor = 'rgb(18, 20, 26)';
    mockRect(swarmRoot, { top: 0, left: 0, width: 640, height: 720 });

    const opaqueWrapper = document.createElement('div');
    opaqueWrapper.style.backgroundColor = 'rgb(20, 22, 30)';
    mockRect(opaqueWrapper, { top: 40, left: 0, width: 640, height: 640 });
    swarmRoot.appendChild(opaqueWrapper);
    document.body.appendChild(swarmRoot);

    const enabledCfg = makeDefaultConfig({
      wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
    });
    const h = trackHarness({ config: enabledCfg, surfaceRole: 'sub-panel' });
    const ac = trackAc();

    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    // Passthrough active on sub-panel without Plane 0/1 or stage-active
    expect(document.documentElement.getAttribute('data-apogee-active')).toBe('1');
    expect(document.documentElement.getAttribute('data-apogee-surface-role')).toBe('sub-panel');
    expect(document.documentElement.getAttribute('data-apogee-stage-passthrough')).toBe('1');
    expect(document.documentElement.getAttribute('data-apogee-stage-active')).toBeNull();
    expect(document.getElementById(STAGE_ID)).toBeNull();
    expect(document.getElementById(PLANE_SHELL_ID)).toBeNull();
    expect(document.getElementById(PLANE_WELL_ID)).toBeNull();
    expect(swarmRoot.getAttribute('data-apogee-surface')).toBe('swarm-root');
    expect(swarmRoot.getAttribute('data-apogee-stage-clear')).toBe('1');
    expect(opaqueWrapper.getAttribute('data-apogee-stage-clear')).toBe('1');

    // Disable wallpaper -> passthrough + backdrop clear markers MUST clear cleanly
    const disabledCfg = makeDefaultConfig({
      wallpaper: { enabled: false, source: { kind: 'none' } },
    });
    h.setConfig(disabledCfg);
    themeOpticsPlugin.onConfig?.(disabledCfg);
    raf!.flushAll();

    expect(document.documentElement.getAttribute('data-apogee-stage-passthrough')).toBeNull();
    expect(document.documentElement.getAttribute('data-apogee-stage-active')).toBeNull();
    expect(document.querySelectorAll('[data-apogee-stage-clear]')).toHaveLength(0);
    expect(document.querySelectorAll('[data-apogee-scrim-clear]')).toHaveLength(0);

    // Re-enable wallpaper, then abort -> zero data-apogee-* residue anywhere in DOM
    h.setConfig(enabledCfg);
    themeOpticsPlugin.onConfig?.(enabledCfg);
    raf!.flushAll();
    expect(document.documentElement.getAttribute('data-apogee-stage-passthrough')).toBe('1');
    expect(opaqueWrapper.getAttribute('data-apogee-stage-clear')).toBe('1');

    ac.abort();
    expect(document.getElementById(STYLE_ID)).toBeNull();
    for (const el of [document.documentElement, document.body, swarmRoot, opaqueWrapper]) {
      const residual = Array.from(el.attributes).filter((a) => a.name.startsWith('data-apogee-'));
      expect(residual).toEqual([]);
    }
  });

  it('7b. primary surface clears stage-active, stage-clear, scrim-clear, floating-composer, and mirrored subDoc passthrough when wallpaper is disabled or torn down', () => {
    const dom = mountHostWorkbenchDom();
    mockRect(dom.viewport, { top: 40, left: 240, width: 700, height: 760 });
    mockRect(dom.auxBar, { top: 0, left: 0, width: 0, height: 0 });
    mockRect(dom.composer, { top: 680, left: 260, width: 660, height: 100 });
    dom.shell.style.backgroundColor = 'rgb(18, 20, 26)';
    mockRect(dom.shell, { top: 0, left: 0, width: 1440, height: 900 });

    const scrim = document.createElement('div');
    scrim.style.pointerEvents = 'none';
    scrim.style.position = 'absolute';
    scrim.style.backgroundImage = 'linear-gradient(to bottom, transparent, #090a0d)';
    mockRect(scrim, { top: 640, left: 240, width: 700, height: 48 });
    dom.viewport.appendChild(scrim);

    const subDoc = document.implementation.createHTMLDocument('subpanel-frame');
    const enabledCfg = makeDefaultConfig({
      wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
    });
    const h = trackHarness({ config: enabledCfg, sameOriginFrames: [subDoc] });
    const ac = trackAc();

    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    expect(document.documentElement.getAttribute('data-apogee-stage-active')).toBe('1');
    expect(dom.shell.getAttribute('data-apogee-stage-clear')).toBe('1');
    expect(scrim.getAttribute('data-apogee-scrim-clear')).toBe('1');
    expect(dom.composer.getAttribute('data-apogee-floating-composer')).toBe('1');
    expect(subDoc.documentElement.getAttribute('data-apogee-stage-passthrough')).toBe('1');
    expect(subDoc.documentElement.getAttribute('data-apogee-stage-active')).toBeNull();

    // Disable wallpaper -> stage markers, passthrough, scrim-clear, stage-clear, and Plane 1 must all clear
    const disabledCfg = makeDefaultConfig({
      wallpaper: { enabled: false, source: { kind: 'none' } },
    });
    h.setConfig(disabledCfg);
    themeOpticsPlugin.onConfig?.(disabledCfg);
    raf!.flushAll();

    expect(document.documentElement.getAttribute('data-apogee-stage-active')).toBeNull();
    expect(document.documentElement.getAttribute('data-apogee-stage-passthrough')).toBeNull();
    expect(document.getElementById(PLANE_SHELL_ID)).toBeNull();
    expect(document.getElementById(PLANE_WELL_ID)).toBeNull();
    expect(document.querySelectorAll('[data-apogee-stage-clear]')).toHaveLength(0);
    expect(document.querySelectorAll('[data-apogee-scrim-clear]')).toHaveLength(0);
    expect(document.querySelectorAll('[data-apogee-floating-composer]')).toHaveLength(0);
    expect(subDoc.documentElement.getAttribute('data-apogee-stage-passthrough')).toBeNull();

    ac.abort();
    for (const el of [document.documentElement, dom.shell, dom.viewport, dom.composer, scrim]) {
      const residual = Array.from(el.attributes).filter((a) => a.name.startsWith('data-apogee-'));
      expect(residual).toEqual([]);
    }
    expect(
      Array.from(subDoc.documentElement.attributes).filter((a) => a.name.startsWith('data-apogee-'))
    ).toEqual([]);
  });

  it('7c. LightningCSS-minified CSS and built theme-optics bundle retain standard backdrop-filter declarations', () => {
    const minified = lightningTransform({
      filename: 'theme.css',
      code: Buffer.from(REAL_THEME_CSS),
      minify: true,
    });
    const minifiedCss = Buffer.from(minified.code).toString('utf8');

    expect(minifiedCss).toMatch(/backdrop-filter:\s*blur\(var\(--apogee-shell-blur\)\)/i);
    expect(minifiedCss).toMatch(/backdrop-filter:\s*blur\(var\(--apogee-well-blur\)\)/i);
    expect(minifiedCss).toMatch(/backdrop-filter:\s*none/i);

    // When Vite build artifacts exist under embedded-dist, assert the bundled JS retains standard backdrop-filter too.
    const repoRoot = path.resolve(import.meta.dirname, '../../../../..');
    const candidateBundles = [
      path.join(repoRoot, 'crates/apogee-daemon/embedded-dist/plugins/theme-optics.js'),
      path.join(repoRoot, 'crates/apogee-daemon/embedded-dist/plugins/theme-optics/index.js'),
      path.join(repoRoot, 'crates/apogee-daemon/embedded-dist/plugins/theme-optics/theme.css'),
    ];
    for (const bundlePath of candidateBundles) {
      if (fs.existsSync(bundlePath)) {
        const built = fs.readFileSync(bundlePath, 'utf8');
        expect(built).toMatch(/backdrop-filter:\s*blur\(var\(--apogee-shell-blur\)\)/i);
        expect(built).toMatch(/backdrop-filter:\s*blur\(var\(--apogee-well-blur\)\)/i);
      }
    }
  });

  // 8. Seamless Adjacent Zone A Merging, Seam Zeroing & Anti-Nesting Tier-3 Invariants
  it('8a. merges flush side-by-side Zone A panes seamlessly with zero arc notches at shared seam x=1159 and preserves outer [0,12,12,0] radii', () => {
    setViewportSize(1920, 1080);

    const shell = document.createElement('div');
    shell.setAttribute('data-testid', 'workbench-shell');
    mockRect(shell, { top: 0, left: 0, width: 1920, height: 1080 });

    const viewport = document.createElement('div');
    viewport.setAttribute('data-testid', 'conversation-view');
    viewport.style.borderRadius = '0px';
    mockRect(viewport, { top: 46, left: 257, width: 902, height: 1001 });

    const sidecar = document.createElement('div');
    sidecar.setAttribute('data-testid', 'auxiliary-bar');
    sidecar.style.borderRadius = '0px 12px 12px 0px';
    mockRect(sidecar, { top: 46, left: 1159, width: 628, height: 1001 });

    shell.append(viewport, sidecar);
    document.body.appendChild(shell);

    const cfg = makeDefaultConfig({
      wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
    });
    const h = trackHarness({ config: cfg });
    const ac = trackAc();

    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    const shellPlane = document.getElementById(PLANE_SHELL_ID)!;
    const wellPlane = document.getElementById(PLANE_WELL_ID)!;
    expect(shellPlane).not.toBeNull();
    expect(wellPlane).not.toBeNull();

    // Flush adjacent rects [257,46,902,1001] + [1159,46,628,1001] MUST merge into 1 rect [257,46,1530,1001]
    const wellClip = wellPlane.style.clipPath;
    const shellClip = shellPlane.style.clipPath;
    expect((wellClip.match(/\bM /g) ?? []).length).toBe(1);
    expect((shellClip.match(/\bM /g) ?? []).length).toBe(2);

    // Zero seam coordinates or arc notches at x = 1159
    expect(wellClip).not.toContain('1159');
    expect(shellClip).not.toContain('1159');

    // Outer [0, 12, 12, 0] preserved: tr=12, br=12 at right edge 1787 (= 257 + 1530), left edge 257 sharp
    expect(wellClip).toContain('M 257 46 H 1775 A 12 12 0 0 1 1787 58 V 1035 A 12 12 0 0 1 1775 1047 H 257 V 46 Z');
  });

  it('8b. zeroes touching inner-seam corners on non-merged L-shaped Zone A rects (horizontal and vertical)', () => {
    setViewportSize(1920, 1080);

    const shell = document.createElement('div');
    shell.setAttribute('data-testid', 'workbench-shell');
    mockRect(shell, { top: 0, left: 0, width: 1920, height: 1080 });

    const viewport = document.createElement('div');
    viewport.setAttribute('data-testid', 'conversation-view');
    viewport.style.borderRadius = '12px';
    mockRect(viewport, { top: 46, left: 257, width: 902, height: 1001 }); // right=1159, bottom=1047

    // Touching L-shaped sidecar: same left=1159, shorter height=700 -> cannot merge, must zero shared seam corners
    const sidecar = document.createElement('div');
    sidecar.setAttribute('data-testid', 'auxiliary-bar');
    sidecar.style.borderRadius = '12px';
    mockRect(sidecar, { top: 46, left: 1159, width: 628, height: 700 }); // bottom=746

    shell.append(viewport, sidecar);
    document.body.appendChild(shell);

    const cfg = makeDefaultConfig({
      wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
    });
    const h = trackHarness({ config: cfg });
    const ac = trackAc();

    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    const wellClip = document.getElementById(PLANE_WELL_ID)!.style.clipPath;
    // Remains 2 disjoint subpaths
    expect((wellClip.match(/\bM /g) ?? []).length).toBe(2);
    // Viewport: tl=12, tr=0 (seam), br=12, bl=12 -> 3 arcs; Sidecar: tl=0 (seam), tr=12, br=12, bl=0 (seam) -> 2 arcs
    expect((wellClip.match(/\bA 12 12\b/g) ?? []).length).toBe(5);
    // No arc starts/ends near (1159, 46) or (1159, 746) — shared vertical seam stays flush
    expect(wellClip).toContain('H 1159 V 1035');
    expect(wellClip).toContain('M 1159 46 H 1775');
    expect(wellClip).toContain('H 1159 V 46 Z');

    // Vertical touching L-shaped rects (different widths stacked flush vertically at y=600)
    viewport.style.borderRadius = '12px';
    sidecar.style.borderRadius = '12px';
    mockRect(viewport, { top: 46, left: 257, width: 902, height: 554 }); // bottom=600
    mockRect(sidecar, { top: 600, left: 257, width: 600, height: 400 }); // right=857
    window.dispatchEvent(new Event('resize'));
    raf!.flushAll();

    const vertClip = document.getElementById(PLANE_WELL_ID)!.style.clipPath;
    expect((vertClip.match(/\bM /g) ?? []).length).toBe(2);
    // Viewport: bl=0 (touching sidecar), br=12 (extends past sidecar); Sidecar: tl=0, tr=0 -> 3 + 2 = 5 arcs
    expect((vertClip.match(/\bA 12 12\b/g) ?? []).length).toBe(5);
    expect(vertClip).toContain('H 257 V 58'); // viewport bl=0 straight to x=257
    expect(vertClip).toContain('M 257 600 H 857 V 988'); // sidecar tl=0, tr=0 straight top edge
  });

  it('8c. publishes Tier-3 surface vars in primary & sub-panel, disables well/Tier-3 backdrop-filter on zero/flat blur, and leaves zero residue on disable/abort', () => {
    const dom = mountHostWorkbenchDom();
    mockRect(dom.viewport, { top: 40, left: 240, width: 700, height: 760 });
    mockRect(dom.auxBar, { top: 0, left: 0, width: 0, height: 0 });
    mockRect(dom.composer, { top: 680, left: 260, width: 660, height: 100 });
    dom.shell.style.backgroundColor = 'rgb(18, 20, 26)';
    mockRect(dom.shell, { top: 0, left: 0, width: 1440, height: 900 });

    // Chrome patch + scrim + surface card
    const chromePatch = document.createElement('div');
    chromePatch.className = 'bg-sidebar';
    chromePatch.style.backgroundColor = 'rgb(20, 22, 28)';
    dom.sidebar.appendChild(chromePatch);

    const scrim = document.createElement('div');
    scrim.style.pointerEvents = 'none';
    scrim.style.position = 'absolute';
    scrim.style.backgroundImage = 'linear-gradient(transparent, #090a0d)';
    mockRect(scrim, { top: 640, left: 240, width: 700, height: 48 });
    dom.viewport.appendChild(scrim);

    const subDoc = document.implementation.createHTMLDocument('subpanel-tier3');

    // 1. Primary with wellBlurPx=0, surfaceOpacity=0.68, surfaceBlurPx=14, decoupled-backdrop
    const cfgAntiNest = makeDefaultConfig({
      wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
      material: {
        wellBlurPx: 0,
        shellBlurPx: 20,
        surfaceOpacity: 0.68,
        surfaceBlurPx: 14,
        blurStrategy: 'decoupled-backdrop',
      },
    });
    const h = trackHarness({ config: cfgAntiNest, sameOriginFrames: [subDoc] });
    const ac = trackAc();

    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    const root = document.documentElement;
    expect(root.style.getPropertyValue('--apogee-surface-opacity')).toBe('0.68');
    expect(root.style.getPropertyValue('--apogee-surface-blur')).toBe('14px');
    expect(root.getAttribute('data-apogee-well-blur-zero')).toBe('1');
    expect(root.getAttribute('data-apogee-surface-blur-active')).toBe('1');
    expect(subDoc.documentElement.style.getPropertyValue('--apogee-surface-opacity')).toBe('0.68');
    expect(subDoc.documentElement.style.getPropertyValue('--apogee-surface-blur')).toBe('14px');
    expect(chromePatch.getAttribute('data-apogee-chrome-clear')).toBe('1');
    expect(scrim.getAttribute('data-apogee-scrim-clear')).toBe('1');
    expect(dom.card.getAttribute('data-apogee-surface-card')).toBe('1');

    const wellBlurLayer = document
      .getElementById(PLANE_WELL_ID)!
      .querySelector('.apogee-plane-blur-layer')!;
    expect(wellBlurLayer.getAttribute('data-active')).toBeNull();

    // 2. surfaceBlurPx === 0 removes data-apogee-surface-blur-active
    const cfgZeroSurfaceBlur = makeDefaultConfig({
      wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
      material: {
        wellBlurPx: 0,
        surfaceOpacity: 0.55,
        surfaceBlurPx: 0,
        blurStrategy: 'decoupled-backdrop',
      },
    });
    h.setConfig(cfgZeroSurfaceBlur);
    themeOpticsPlugin.onConfig?.(cfgZeroSurfaceBlur);
    raf!.flushAll();
    expect(root.getAttribute('data-apogee-surface-blur-active')).toBeNull();
    expect(root.style.getPropertyValue('--apogee-surface-opacity')).toBe('0.55');
    expect(root.style.getPropertyValue('--apogee-surface-blur')).toBe('0px');

    // 3. blurStrategy === 'flat' removes data-apogee-surface-blur-active even if surfaceBlurPx > 0
    const cfgFlat = makeDefaultConfig({
      wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
      material: {
        wellBlurPx: 8,
        shellBlurPx: 20,
        surfaceOpacity: 0.72,
        surfaceBlurPx: 16,
        blurStrategy: 'flat',
      },
    });
    h.setConfig(cfgFlat);
    themeOpticsPlugin.onConfig?.(cfgFlat);
    raf!.flushAll();
    expect(root.getAttribute('data-apogee-blur-strategy')).toBe('flat');
    expect(root.getAttribute('data-apogee-surface-blur-active')).toBeNull();

    // Static CSS checks: wellBlurZero & flat disable Plane-1 backdrop-filter (`none`),
    // and Tier-3 backdrop-filter blur(...) ONLY exists behind [data-apogee-surface-blur-active='1'].
    const css = stripCssComments(REAL_THEME_CSS);
    expect(css).toMatch(
      /:root\[data-apogee-active='1'\]\[data-apogee-blur-strategy='decoupled-backdrop'\]\[data-apogee-well-blur-zero='1'\]\s*#apogee-plane-well\s*\{\s*backdrop-filter:\s*none;/
    );
    expect(css).toMatch(
      /:root\[data-apogee-active='1'\]\[data-apogee-blur-strategy='flat'\]\s*#apogee-plane-shell,\s*:root\[data-apogee-active='1'\]\[data-apogee-blur-strategy='flat'\]\s*#apogee-plane-well\s*\{\s*backdrop-filter:\s*none;/
    );
    expect(css).toMatch(
      /:not\(\[data-apogee-surface-blur-active='1'\]\)\s*\[data-apogee-surface-card='1'\]\s*\{\s*backdrop-filter:\s*none;/
    );

    // 4. Disable wallpaper -> all stage/chrome/scrim/surface-card/passthrough markers removed
    const disabledCfg = makeDefaultConfig({ wallpaper: { enabled: false, source: { kind: 'none' } } });
    h.setConfig(disabledCfg);
    themeOpticsPlugin.onConfig?.(disabledCfg);
    raf!.flushAll();
    expect(document.querySelectorAll('[data-apogee-stage-clear]')).toHaveLength(0);
    expect(document.querySelectorAll('[data-apogee-chrome-clear]')).toHaveLength(0);
    expect(document.querySelectorAll('[data-apogee-scrim-clear]')).toHaveLength(0);
    expect(document.querySelectorAll('[data-apogee-surface-card]')).toHaveLength(0);
    expect(subDoc.documentElement.getAttribute('data-apogee-stage-passthrough')).toBeNull();

    // 5. Sub-panel mount publishes --apogee-surface-opacity & --apogee-surface-blur, and abort clears all
    ac.abort();
    const hSub = trackHarness({ config: cfgAntiNest, surfaceRole: 'sub-panel' });
    const acSub = trackAc();
    themeOpticsPlugin.mount(hSub.ctx, acSub.signal);
    raf!.flushAll();
    expect(root.getAttribute('data-apogee-surface-role')).toBe('sub-panel');
    expect(root.style.getPropertyValue('--apogee-surface-opacity')).toBe('0.68');
    expect(root.style.getPropertyValue('--apogee-surface-blur')).toBe('14px');

    acSub.abort();
    expect(root.style.getPropertyValue('--apogee-surface-opacity')).toBe('');
    expect(root.style.getPropertyValue('--apogee-surface-blur')).toBe('');
    expect(
      Array.from(root.attributes).filter((a) => a.name.startsWith('data-apogee-'))
    ).toEqual([]);
  });

  // 9. Live Visual Polish Fixes: Sidebar Blur Unblock & Row Mask Clear, Swarm Done Threads, Nested Popovers & Window Controls Reserve
  it('9a. unblocks masked sidebar scroll list, neutralizes sidebar row right-edge gradient masks, and clears window-controls-reserve without touching window control buttons', () => {
    const dom = mountHostWorkbenchDom();
    mockRect(dom.viewport, { top: 46, left: 256, width: 800, height: 850 });
    mockRect(dom.auxBar, { top: 0, left: 0, width: 0, height: 0 });
    mockRect(dom.composer, { top: 760, left: 280, width: 720, height: 100 });

    // Bug 1a: masked sidebar conversation scroll container
    const convList = document.createElement('div');
    convList.setAttribute('data-testid', 'conversation-list-sidebar');
    convList.style.maskImage = 'linear-gradient(black calc(100% - 32px), transparent)';

    const selRow = document.createElement('div');
    selRow.setAttribute('data-testid', 'conversation-row-sidebar');
    selRow.setAttribute('data-selected', 'true');

    // Bug 1b: right-edge opaque hover/shortcut gradient masks inside row
    const rowActions = document.createElement('div');
    rowActions.className = 'agy-row-actions';
    rowActions.style.background = 'linear-gradient(to right, transparent 0%, var(--row-bg) 25%)';
    const shortcutBadge = document.createElement('div');
    shortcutBadge.className = 'agy-row-shortcut-badge';
    shortcutBadge.setAttribute('data-testid', 'sidebar-row-shortcut-badge');
    selRow.append(rowActions, shortcutBadge);
    convList.appendChild(selRow);
    dom.sidebar.appendChild(convList);

    // Bug 3: opaque window-controls-reserve behind transparent custom-window-controls buttons
    const reserve = document.createElement('div');
    reserve.setAttribute('data-testid', 'window-controls-reserve');
    reserve.style.backgroundColor = 'rgb(17, 17, 20)';
    dom.shell.appendChild(reserve);

    const wc = document.createElement('div');
    wc.setAttribute('data-testid', 'custom-window-controls');
    const closeBtn = document.createElement('button');
    closeBtn.setAttribute('data-testid', 'window-control-close');
    closeBtn.style.backgroundColor = 'rgb(232, 17, 35)';
    wc.appendChild(closeBtn);
    document.body.appendChild(wc);

    const enabledCfg = makeDefaultConfig({
      wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
      material: { shellBlurPx: 0, wellBlurPx: 0, surfaceOpacity: 0.65, surfaceBlurPx: 22, blurStrategy: 'decoupled-backdrop' },
    });
    const h = trackHarness({ config: enabledCfg });
    const ac = trackAc();

    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    // Bug 1a + 1b markers stamped cleanly
    expect(convList.getAttribute('data-apogee-backdrop-unblock')).toBe('1');
    expect(selRow.getAttribute('data-apogee-surface-card')).toBe('1');
    expect(rowActions.getAttribute('data-apogee-row-mask-clear')).toBe('1');
    expect(shortcutBadge.getAttribute('data-apogee-row-mask-clear')).toBe('1');

    // Bug 3: reserve cleared, close button untouched so native hover remains intact
    expect(reserve.getAttribute('data-apogee-chrome-clear')).toBe('1');
    expect(closeBtn.getAttribute('data-apogee-chrome-clear')).toBeNull();

    // Static CSS checks for Bug 1a & 1b
    const css = stripCssComments(REAL_THEME_CSS);
    expect(css).toMatch(/\[data-apogee-backdrop-unblock='1'\][\s\S]*?mask-image:\s*none\s*!important/i);
    expect(css).toMatch(/\[data-apogee-row-mask-clear='1'\]::before[\s\S]*?background-image:\s*none\s*!important/i);

    // Disable wallpaper -> zero residue
    const disabledCfg = makeDefaultConfig({ wallpaper: { enabled: false, source: { kind: 'none' } } });
    h.setConfig(disabledCfg);
    themeOpticsPlugin.onConfig?.(disabledCfg);
    raf!.flushAll();
    expect(convList.getAttribute('data-apogee-backdrop-unblock')).toBeNull();
    expect(rowActions.getAttribute('data-apogee-row-mask-clear')).toBeNull();
    expect(shortcutBadge.getAttribute('data-apogee-row-mask-clear')).toBeNull();
    expect(reserve.getAttribute('data-apogee-chrome-clear')).toBeNull();

    // Re-enable then abort -> zero residue
    h.setConfig(enabledCfg);
    themeOpticsPlugin.onConfig?.(enabledCfg);
    raf!.flushAll();
    expect(convList.getAttribute('data-apogee-backdrop-unblock')).toBe('1');
    ac.abort();
    for (const el of [convList, selRow, rowActions, shortcutBadge, reserve, wc, closeBtn]) {
      const residual = Array.from(el.attributes).filter((a) => a.name.startsWith('data-apogee-'));
      expect(residual).toEqual([]);
    }
  });

  it('9b. stamps ALL Swarm UI cards including .o2-th.done threads and dynamically mounted nested [role="menu"] submenus inside portals with ::before glass', async () => {
    // Part 1: Sub-panel Swarm UI completed Threads & Graph/Modal cards
    const goal = document.createElement('section');
    goal.className = 'o2-goal';
    const thRunning = document.createElement('section');
    thRunning.className = 'o2-th running';
    const thDone = document.createElement('section');
    thDone.className = 'o2-th done';
    const hvCard = document.createElement('section');
    hvCard.className = 'hv-card';
    document.body.append(goal, thRunning, thDone, hvCard);

    const cfg = makeDefaultConfig({
      wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
      material: { surfaceOpacity: 0.65, surfaceBlurPx: 22, blurStrategy: 'decoupled-backdrop' },
    });
    const hSub = trackHarness({ config: cfg, surfaceRole: 'sub-panel' });
    const acSub = trackAc();
    themeOpticsPlugin.mount(hSub.ctx, acSub.signal);
    raf!.flushAll();

    expect(goal.getAttribute('data-apogee-surface-card')).toBe('1');
    expect(thRunning.getAttribute('data-apogee-surface-card')).toBe('1');
    expect(thDone.getAttribute('data-apogee-surface-card')).toBe('1');
    expect(hvCard.getAttribute('data-apogee-surface-card')).toBe('1');

    // Transitioning running -> done must retain data-apogee-surface-card="1"
    thRunning.className = 'o2-th done';
    await Promise.resolve();
    raf!.flushAll();
    expect(thRunning.getAttribute('data-apogee-surface-card')).toBe('1');

    acSub.abort();
    for (const el of [goal, thRunning, thDone, hvCard]) {
      expect(el.getAttribute('data-apogee-surface-card')).toBeNull();
    }

    // Part 2: Primary nested portal menus (Model Picker -> Thinking effort submenu)
    document.body.replaceChildren();
    const dom = mountHostWorkbenchDom();
    mockRect(dom.viewport, { top: 46, left: 256, width: 800, height: 850 });
    mockRect(dom.auxBar, { top: 0, left: 0, width: 0, height: 0 });
    mockRect(dom.composer, { top: 760, left: 280, width: 720, height: 100 });

    const hPrim = trackHarness({ config: cfg, surfaceRole: 'primary' });
    const acPrim = trackAc();
    themeOpticsPlugin.mount(hPrim.ctx, acPrim.signal);
    raf!.flushAll();

    // Mount Base UI portal with outer menu (static position inside transformed wrapper)
    const portal = document.createElement('div');
    portal.setAttribute('data-base-ui-portal', '');
    const outerMenu = document.createElement('div');
    outerMenu.setAttribute('role', 'menu');
    portal.appendChild(outerMenu);
    document.body.appendChild(portal);
    await Promise.resolve();
    raf!.flushAll();

    expect(outerMenu.getAttribute('data-apogee-surface-card')).toBe('1');
    expect(outerMenu.getAttribute('data-apogee-surface-popover')).toBe('1');
    expect(outerMenu.getAttribute('data-apogee-popover-static')).toBe('1');

    // Mount nested Thinking effort submenu inside the SAME portal (does NOT mutate document.body childList!)
    const subMenu = document.createElement('div');
    subMenu.setAttribute('role', 'menu');
    const fixedMenu = document.createElement('div');
    fixedMenu.setAttribute('role', 'listbox');
    fixedMenu.style.position = 'fixed';
    outerMenu.append(subMenu, fixedMenu);
    await Promise.resolve();
    raf!.flushAll();

    expect(subMenu.getAttribute('data-apogee-surface-card')).toBe('1');
    expect(subMenu.getAttribute('data-apogee-surface-popover')).toBe('1');
    expect(subMenu.getAttribute('data-apogee-popover-static')).toBe('1');
    expect(fixedMenu.getAttribute('data-apogee-surface-card')).toBe('1');
    expect(fixedMenu.getAttribute('data-apogee-surface-popover')).toBe('1');
    expect(fixedMenu.getAttribute('data-apogee-popover-static')).toBeNull();

    // Static CSS checks: parent menu avoids Backdrop Root; ::before paints Zone C glass + blur;
    // nested-card rule excludes floating popovers.
    const css = stripCssComments(REAL_THEME_CSS);
    expect(css).toMatch(
      /\[data-apogee-surface-card='1'\]\[data-apogee-surface-popover='1'\][\s\S]*?backdrop-filter:\s*none\s*!important/i
    );
    expect(css).toMatch(
      /\[data-apogee-surface-card='1'\]\[data-apogee-surface-popover='1'\]::before[\s\S]*?backdrop-filter:\s*blur\(var\(--apogee-surface-blur\)\)/i
    );
    expect(css).toMatch(
      /\[data-apogee-surface-card='1'\]\s*\[data-apogee-surface-card='1'\]:not\(\[data-apogee-surface-popover='1'\]\)/i
    );

    // Abort -> zero residue on portal menus
    acPrim.abort();
    for (const el of [outerMenu, subMenu, fixedMenu]) {
      const residual = Array.from(el.attributes).filter((a) => a.name.startsWith('data-apogee-'));
      expect(residual).toEqual([]);
    }
  });

  it('9c. keeps [data-apogee-surface-popover="1"] backdrop-filter-free (no Backdrop Root) and preserves ::before blur in both LightningCSS and built bundle', () => {
    const minified = lightningTransform({
      filename: 'theme.css',
      code: Buffer.from(REAL_THEME_CSS),
      minify: true,
    });
    const minifiedCss = Buffer.from(minified.code).toString('utf8');

    const assertPopoverBlurArchitecture = (cssPayload: string) => {
      // Parent popover container itself MUST disable backdrop-filter so nested submenus are never clipped by a Chromium Backdrop Root
      expect(cssPayload).toMatch(
        /\[data-apogee-surface-card=["']1["']\]\[data-apogee-surface-popover=["']1["']\][^{]*\{[^}]*backdrop-filter:\s*none\s*!important/i
      );
      // Popover glass & blur MUST live on ::before (:before in minified LightningCSS) when surface blur is active
      expect(cssPayload).toMatch(
        /\[data-apogee-surface-blur-active=["']1["']\]\s*\[data-apogee-surface-card=["']1["']\]\[data-apogee-surface-popover=["']1["']\]::?before[^{]*\{[^}]*backdrop-filter:\s*blur\(var\(--apogee-surface-blur\)\)/i
      );
      // When surface blur is inactive, ::before degrades cleanly to backdrop-filter: none
      expect(cssPayload).toMatch(
        /:not\(\[data-apogee-surface-blur-active=["']1["']\]\)\s*\[data-apogee-surface-card=["']1["']\]\[data-apogee-surface-popover=["']1["']\]::?before[^{]*\{[^}]*backdrop-filter:\s*none/i
      );
      // Anti-nested-card rule excludes popovers so nested submenus keep their ::before blur
      expect(cssPayload).toMatch(
        /\[data-apogee-surface-card=["']1["']\]\s*\[data-apogee-surface-card=["']1["']\]:not\(\[data-apogee-surface-popover=["']1["']\]\)/i
      );
    };

    assertPopoverBlurArchitecture(minifiedCss);

    const repoRoot = path.resolve(import.meta.dirname, '../../../../..');
    const builtPluginPath = path.join(
      repoRoot,
      'crates/apogee-daemon/embedded-dist/plugins/theme-optics.js'
    );
    if (fs.existsSync(builtPluginPath)) {
      const builtJs = fs.readFileSync(builtPluginPath, 'utf8');
      assertPopoverBlurArchitecture(builtJs);
    }
  });

  it('9d. dynamically marks newly mounted portals & nested submenus ONLY while stageActive === true and ignores Apogee-owned portals', async () => {
    const dom = mountHostWorkbenchDom();
    mockRect(dom.viewport, { top: 46, left: 256, width: 800, height: 850 });
    mockRect(dom.auxBar, { top: 0, left: 0, width: 0, height: 0 });
    mockRect(dom.composer, { top: 760, left: 280, width: 720, height: 100 });

    const disabledCfg = makeDefaultConfig({
      wallpaper: { enabled: false, source: { kind: 'none' } },
      material: { surfaceOpacity: 0.72, surfaceBlurPx: 14, blurStrategy: 'decoupled-backdrop' },
    });
    const h = trackHarness({ config: disabledCfg, surfaceRole: 'primary' });
    const ac = trackAc();

    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    // While stageActive === false, mounting a portal + menu MUST NOT stamp popover/card markers
    const radixPortal = document.createElement('div');
    radixPortal.setAttribute('data-radix-portal', '');
    const radixMenu = document.createElement('div');
    radixMenu.setAttribute('role', 'menu');
    radixPortal.appendChild(radixMenu);
    document.body.appendChild(radixPortal);
    await Promise.resolve();
    raf!.flushAll();

    expect(radixMenu.getAttribute('data-apogee-surface-popover')).toBeNull();
    expect(radixMenu.getAttribute('data-apogee-surface-card')).toBeNull();

    // Enable wallpaper -> existing portal menu gets marked, and new portals/nested submenus get marked dynamically
    const enabledCfg = makeDefaultConfig({
      wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
      material: { surfaceOpacity: 0.72, surfaceBlurPx: 14, blurStrategy: 'decoupled-backdrop' },
    });
    h.setConfig(enabledCfg);
    themeOpticsPlugin.onConfig?.(enabledCfg);
    raf!.flushAll();

    expect(radixMenu.getAttribute('data-apogee-surface-popover')).toBe('1');
    expect(radixMenu.getAttribute('data-apogee-surface-card')).toBe('1');

    // Mount a Floating UI portal AFTER stageActive === true, then append a nested submenu revealed via data-state
    const floatingPortal = document.createElement('div');
    floatingPortal.setAttribute('data-floating-ui-portal', '');
    const parentMenu = document.createElement('div');
    parentMenu.setAttribute('role', 'menu');
    floatingPortal.appendChild(parentMenu);
    document.body.appendChild(floatingPortal);
    await Promise.resolve();
    raf!.flushAll();

    expect(parentMenu.getAttribute('data-apogee-surface-popover')).toBe('1');

    const nestedSubmenu = document.createElement('div');
    nestedSubmenu.setAttribute('role', 'menu');
    nestedSubmenu.style.display = 'none';
    parentMenu.appendChild(nestedSubmenu);
    await Promise.resolve();
    raf!.flushAll();
    expect(nestedSubmenu.getAttribute('data-apogee-surface-popover')).toBeNull();

    // Reveal nested submenu via attribute + style update
    nestedSubmenu.style.display = 'block';
    nestedSubmenu.setAttribute('data-state', 'open');
    await Promise.resolve();
    raf!.flushAll();
    expect(nestedSubmenu.getAttribute('data-apogee-surface-popover')).toBe('1');
    expect(nestedSubmenu.getAttribute('data-apogee-surface-card')).toBe('1');

    // Apogee-owned portal / menu MUST NEVER be stamped
    const ownedPortal = document.createElement('div');
    ownedPortal.id = 'apogee-console-root';
    ownedPortal.setAttribute('data-base-ui-portal', '');
    const ownedMenu = document.createElement('div');
    ownedMenu.setAttribute('role', 'menu');
    ownedPortal.appendChild(ownedMenu);
    document.body.appendChild(ownedPortal);
    await Promise.resolve();
    raf!.flushAll();
    expect(ownedMenu.getAttribute('data-apogee-surface-popover')).toBeNull();
    expect(ownedMenu.getAttribute('data-apogee-surface-card')).toBeNull();
  });

  it('9e. removes ALL 5 new marker attributes and disconnects dynamic portal observers on wallpaper disable AND signal.abort()', async () => {
    const dom = mountHostWorkbenchDom();
    mockRect(dom.viewport, { top: 46, left: 256, width: 800, height: 850 });
    mockRect(dom.auxBar, { top: 0, left: 0, width: 0, height: 0 });
    mockRect(dom.composer, { top: 760, left: 280, width: 720, height: 100 });

    const convList = document.createElement('div');
    convList.setAttribute('data-testid', 'conversation-list-sidebar');
    convList.style.maskImage = 'linear-gradient(black 80%, transparent)';
    const selRow = document.createElement('div');
    selRow.setAttribute('data-testid', 'conversation-row-sidebar');
    selRow.setAttribute('data-selected', 'true');
    const rowActions = document.createElement('div');
    rowActions.className = 'agy-row-actions';
    selRow.appendChild(rowActions);
    convList.appendChild(selRow);
    dom.sidebar.appendChild(convList);

    const reserve = document.createElement('div');
    reserve.setAttribute('data-testid', 'window-controls-reserve');
    reserve.style.backgroundColor = 'rgb(18, 20, 26)';
    dom.shell.appendChild(reserve);

    const portal = document.createElement('div');
    portal.setAttribute('data-base-ui-portal', '');
    const outerMenu = document.createElement('div');
    outerMenu.setAttribute('role', 'menu');
    const innerSubmenu = document.createElement('div');
    innerSubmenu.setAttribute('role', 'menu');
    outerMenu.appendChild(innerSubmenu);
    portal.appendChild(outerMenu);
    document.body.appendChild(portal);

    const enabledCfg = makeDefaultConfig({
      wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
      material: { surfaceOpacity: 0.72, surfaceBlurPx: 14, blurStrategy: 'decoupled-backdrop' },
    });
    const h = trackHarness({ config: enabledCfg, surfaceRole: 'primary' });
    const ac = trackAc();

    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    // Confirm all 5 new marker families are actively stamped
    expect(convList.getAttribute('data-apogee-backdrop-unblock')).toBe('1');
    expect(rowActions.getAttribute('data-apogee-row-mask-clear')).toBe('1');
    expect(reserve.getAttribute('data-apogee-chrome-clear')).toBe('1');
    expect(selRow.getAttribute('data-apogee-surface-card')).toBe('1');
    expect(outerMenu.getAttribute('data-apogee-surface-popover')).toBe('1');
    expect(innerSubmenu.getAttribute('data-apogee-surface-popover')).toBe('1');

    // 1. Disable wallpaper -> ALL markers cleared + portal observer detached
    const disabledCfg = makeDefaultConfig({
      wallpaper: { enabled: false, source: { kind: 'none' } },
    });
    h.setConfig(disabledCfg);
    themeOpticsPlugin.onConfig?.(disabledCfg);
    raf!.flushAll();

    const NEW_MARKER_ATTRS = [
      'data-apogee-backdrop-unblock',
      'data-apogee-row-mask-clear',
      'data-apogee-surface-popover',
      'data-apogee-popover-static',
      'data-apogee-chrome-clear',
      'data-apogee-surface-card',
    ] as const;

    for (const attr of NEW_MARKER_ATTRS) {
      expect(document.querySelectorAll(`[${attr}]`)).toHaveLength(0);
    }

    // Mutate portal while wallpaper is disabled -> MUST NOT process or stamp anything
    const postDisableMenu = document.createElement('div');
    postDisableMenu.setAttribute('role', 'menu');
    portal.appendChild(postDisableMenu);
    portal.setAttribute('data-open', 'true');
    await Promise.resolve();
    raf!.flushAll();
    expect(postDisableMenu.getAttribute('data-apogee-surface-popover')).toBeNull();
    expect(postDisableMenu.getAttribute('data-apogee-surface-card')).toBeNull();

    // 2. Re-enable wallpaper, verify dynamic portal & markers return, then abort -> zero residue & disconnected observers
    h.setConfig(enabledCfg);
    themeOpticsPlugin.onConfig?.(enabledCfg);
    raf!.flushAll();
    expect(postDisableMenu.getAttribute('data-apogee-surface-popover')).toBe('1');
    expect(convList.getAttribute('data-apogee-backdrop-unblock')).toBe('1');

    ac.abort();
    for (const attr of NEW_MARKER_ATTRS) {
      expect(document.querySelectorAll(`[${attr}]`)).toHaveLength(0);
    }

    // Mutate portal and workbench DOM AFTER abort -> zero mutations processed
    const postAbortPortal = document.createElement('div');
    postAbortPortal.setAttribute('data-radix-portal', '');
    const postAbortMenu = document.createElement('div');
    postAbortMenu.setAttribute('role', 'menu');
    postAbortPortal.appendChild(postAbortMenu);
    portal.appendChild(postAbortMenu.cloneNode(true));
    portal.setAttribute('data-state', 'open');
    document.body.appendChild(postAbortPortal);
    await Promise.resolve();
    raf!.flushAll();

    for (const attr of NEW_MARKER_ATTRS) {
      expect(document.querySelectorAll(`[${attr}]`)).toHaveLength(0);
    }
  });
});
