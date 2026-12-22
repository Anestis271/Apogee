import fs from 'node:fs';
import path from 'node:path';
import { transform as lightningTransform } from 'lightningcss';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DomEventHub,
  HostAdapter,
  HostPointerHub,
  LocalFontLoader,
  PerfGovernor,
  type BoxRect,
  type PluginContext,
  type RpcClient,
} from '@apogee/kernel';
import type {
  ActivityState,
  AdaptivePalette,
  ApogeeConfig,
  ColorThemePreset,
  SurfaceRole,
  WallpaperStatus,
} from '@apogee/protocol';
import {
  COLOR_THEME_PRESET_ORDER,
  COLOR_THEME_PRESETS,
  GlassPointLightEngine,
  SoftGlassEngine,
  clearSoftGlassModuleCaches,
  getSharedSoftGlassEngine,
  getSharedSoftGlassRefCount,
  releaseSharedSoftGlassEngine,
  type SoftGlassShape,
  type SurfaceHandle,
} from '@apogee/soft-glass';
import themeOpticsPlugin, {
  buildBrowserHoleCutoutClipPath,
  computeRegionASidebarArmX,
} from '../index';
import wallpaperPlugin from '../../../wallpaper/src/index';

const STYLE_ID = 'apogee-theme-optics-css';
const STAGE_ID = 'apogee-bg-stage';
const REGION_A_GLASS_ID = 'apogee-region-a-glass';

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

function setViewportSize(width: number, height: number): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
  Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: width });
  Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: height });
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
  pointer?: HostPointerHub;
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
    buildMediaUrl: (p: string) => `http://127.0.0.1:43210${p}`,
  } as unknown as RpcClient;

  const ctx: PluginContext = {
    host,
    domHub,
    fontLoader,
    perf,
    rpc,
    surfaceRole: options?.surfaceRole ?? 'primary',
    pointer: options?.pointer,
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

function installMockCanvas2D() {
  const stats = { fillRectCalls: 0, fillTextCalls: 0, getImageDataCalls: 0 };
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
    clearRect: vi.fn(),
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
    (type: string) => (type === '2d' ? (fakeCtx as unknown as CanvasRenderingContext2D) : null)
  ) as unknown as typeof HTMLCanvasElement.prototype.getContext;

  return {
    get fillRectCalls() {
      return stats.fillRectCalls;
    },
    get getImageDataCalls() {
      return stats.getImageDataCalls;
    },
    restore: () => {
      HTMLCanvasElement.prototype.getContext = origGetContext;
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

  const selRow = document.createElement('div');
  selRow.setAttribute('data-testid', 'conversation-row-sidebar');
  selRow.setAttribute('data-selected', 'true');
  const rowActions = document.createElement('div');
  rowActions.className = 'agy-row-actions';
  selRow.appendChild(rowActions);

  const newConvBtn = document.createElement('a');
  newConvBtn.setAttribute('data-testid', 'new-conversation-button');
  sidebarNav.append(newConvBtn, selRow);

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

  const bubble = document.createElement('div');
  bubble.setAttribute('data-testid', 'user-message-bubble');
  bubble.style.borderRadius = '20px';
  mockRect(bubble, { top: 180, left: 520, width: 720, height: 64 });
  autoScroll.appendChild(bubble);
  convView.appendChild(autoScroll);

  const composerOuter = document.createElement('div');
  composerOuter.className = 'surface-composer';
  const snow = document.createElement('div');
  snow.setAttribute('data-testid', 'holiday-snow-overlay');
  const composerCard = document.createElement('div');
  composerCard.className = 'surface-composer-card';
  composerCard.style.borderRadius = '20px';
  mockRect(composerCard, { top: 880, left: 480, width: 960, height: 80 });
  const frost = document.createElement('div');
  frost.setAttribute('data-testid', 'holiday-frost-overlay');
  composerCard.appendChild(frost);
  composerOuter.append(snow, composerCard);

  mainBody.append(convView, composerOuter);
  sheet.append(header, mainBody);
  insetShell.append(sidebarNav, sheet);
  shell.appendChild(insetShell);
  document.body.appendChild(shell);

  return {
    shell,
    insetShell,
    sidebarNav,
    selRow,
    rowActions,
    newConvBtn,
    sheet,
    header,
    mainBody,
    convView,
    autoScroll,
    bubble,
    composerOuter,
    composerCard,
    snow,
    frost,
  };
}

describe('Schema v3 Soft Glass: theme-optics & wallpaper invariants', () => {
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
    setViewportSize(1911, 1002);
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

  it('1. preserves native host geometry (zero border-radius overrides, zero legacy CSS blur rules, zero @property/@keyframes)', () => {
    const dom = mountAntigravityWorkbenchDom();
    const h = trackHarness({ config: makeDefaultConfig() });
    const ac = trackAc();

    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    const styleEl = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
    expect(styleEl).not.toBeNull();

    const cssNoComments = stripCssComments(REAL_THEME_CSS);
    expect(cssNoComments.length).toBeGreaterThan(500);
    expect(cssNoComments).not.toMatch(/border-radius\s*:/i);
    expect(cssNoComments).not.toMatch(/backdrop-filter\s*:\s*blur\(/i);
    expect(cssNoComments).not.toMatch(/@property\b/i);
    expect(cssNoComments).not.toMatch(/@keyframes\b/i);
    expect(cssNoComments).not.toContain('apogee-plane-shell');
    expect(cssNoComments).not.toContain('apogee-plane-well');

    expect(dom.bubble.style.borderRadius).toBe('20px');
    expect(dom.composerCard.style.borderRadius).toBe('20px');
  });

  it('2. mounts Plane 1 #apogee-region-a-glass after #apogee-bg-stage, unlocks scroll ancestors, flattens composer, and collapses to top-bar when sidebar closes', () => {
    const dom = mountAntigravityWorkbenchDom();
    const cfg = makeDefaultConfig({
      wallpaper: { source: { kind: 'aurora-ripple' } },
    });
    const h = trackHarness({ config: cfg });
    const wpAc = trackAc();
    const themeAc = trackAc();

    wallpaperPlugin.mount(h.ctx, wpAc.signal);
    themeOpticsPlugin.mount(h.ctx, themeAc.signal);
    raf!.flushAll();

    const stage = document.getElementById(STAGE_ID);
    const regionA = document.getElementById(REGION_A_GLASS_ID);
    expect(stage).not.toBeNull();
    expect(regionA).not.toBeNull();
    expect(stage!.nextElementSibling).toBe(regionA);
    expect(regionA!.getAttribute('data-apogee-owned')).toBe('1');
    expect(regionA!.getAttribute('data-apogee-glass-attached')).toBe('1');
    expect(regionA!.style.height).toBe('1002px');
    expect(getSharedSoftGlassRefCount(document)).toBe(1);

    // Region B flush & border removal + scroll backdrop unlock
    expect(dom.insetShell.getAttribute('data-apogee-region-b-shell')).toBe('1');
    expect(dom.mainBody.getAttribute('data-apogee-region-b-body')).toBe('1');
    expect(dom.convView.getAttribute('data-apogee-backdrop-unlock')).toBe('1');
    expect(dom.autoScroll.getAttribute('data-apogee-backdrop-unlock')).toBe('1');

    // Flattened composer + hidden frost + snow tracking + native circular corners (no clip-path / no c_clip_sdf)
    expect(dom.composerOuter.getAttribute('data-apogee-composer-outer')).toBe('1');
    expect(dom.frost.getAttribute('data-apogee-composer-frost')).toBe('1');
    expect(dom.snow.getAttribute('data-apogee-composer-snow')).toBe('1');
    expect(dom.composerCard.getAttribute('data-apogee-glass-role')).toBe('composer');
    expect(dom.composerCard.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
    const composerPlate = dom.composerCard.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
    expect(composerPlate).not.toBeNull();
    expect(composerPlate!.getAttribute('data-apogee-glass-attached')).toBe('1');
    expect(composerPlate!.style.borderRadius).toBe('20px');
    expect(composerPlate!.style.clipPath).toBe('');
    expect(dom.bubble.getAttribute('data-apogee-glass-role')).toBe('user-bubble');
    expect(dom.bubble.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
    const bubblePlate = dom.bubble.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
    expect(bubblePlate).not.toBeNull();
    expect(bubblePlate!.getAttribute('data-apogee-glass-attached')).toBe('1');
    expect(bubblePlate!.style.borderRadius).toBe('20px');
    expect(bubblePlate!.style.clipPath).toBe('');
    expect(document.querySelector('[result="c_clip_sdf"]')).toBeNull();

    // Sidebar accents MUST stay flat translucent (never Soft Glass!)
    expect(dom.selRow.getAttribute('data-apogee-sidebar-accent')).toBe('1');
    expect(dom.selRow.getAttribute('data-apogee-glass-attached')).toBeNull();
    expect(dom.newConvBtn.getAttribute('data-apogee-sidebar-accent')).toBe('1');
    expect(dom.newConvBtn.getAttribute('data-apogee-glass-attached')).toBeNull();
    expect(dom.rowActions.getAttribute('data-apogee-row-mask-clear')).toBe('1');

    // Close sidebar -> Region A collapses cleanly to 46px top-bar rect
    dom.sheet.setAttribute('data-sidebar-closed', '');
    mockRect(dom.sheet, { top: 0, left: 0, width: 1911, height: 1002 });
    mockRect(dom.header, { top: 0, left: 0, width: 1911, height: 46 });
    window.dispatchEvent(new Event('resize'));
    raf!.flushAll();
    expect(regionA!.style.height).toBe('46px');
  });

  it('3. mounts leaf backing plates on Model Picker + DOM-child Thinking effort submenu & enforces runtime ancestor anti-nesting', async () => {
    mountAntigravityWorkbenchDom();

    const portal = document.createElement('div');
    portal.setAttribute('data-base-ui-portal', '');

    const modelMenu = document.createElement('div');
    modelMenu.setAttribute('role', 'menu');
    modelMenu.className = 'agy-overlay surface-glass';
    modelMenu.style.borderRadius = '10px';
    mockRect(modelMenu, { top: 420, left: 450, width: 320, height: 280 });

    const effortSubmenu = document.createElement('div');
    effortSubmenu.setAttribute('role', 'menu');
    effortSubmenu.className = 'agy-overlay surface-glass';
    effortSubmenu.style.borderRadius = '10px';
    mockRect(effortSubmenu, { top: 440, left: 774, width: 180, height: 140 });

    // Level-3 submenu opening with Base UI data-open + data-starting-style + opacity: 0
    const level3Submenu = document.createElement('div');
    level3Submenu.setAttribute('role', 'menu');
    level3Submenu.setAttribute('data-open', '');
    level3Submenu.setAttribute('data-starting-style', '');
    level3Submenu.className = 'agy-overlay surface-glass';
    level3Submenu.style.borderRadius = '10px';
    level3Submenu.style.opacity = '0';
    mockRect(level3Submenu, { top: 440, left: 958, width: 160, height: 119 });

    effortSubmenu.appendChild(level3Submenu);
    modelMenu.appendChild(effortSubmenu);
    portal.appendChild(modelMenu);
    document.body.appendChild(portal);

    const cfg = makeDefaultConfig({
      wallpaper: { source: { kind: 'aurora-ripple' } },
    });
    const h = trackHarness({ config: cfg });
    const ac = trackAc();
    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    // Parent menu & DOM-child Level-2 + Level-3 submenus ALL get non-nested leaf plates with crisp native circular border-radius!
    expect(modelMenu.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
    expect(modelMenu.getAttribute('data-apogee-glass-attached')).toBeNull();
    const parentPlate = modelMenu.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
    expect(parentPlate).not.toBeNull();
    expect(parentPlate!.getAttribute('data-apogee-glass-attached')).toBe('1');
    expect(parentPlate!.style.borderRadius).toBe('10px');
    expect(parentPlate!.style.clipPath).toBe('');

    expect(effortSubmenu.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
    expect(effortSubmenu.getAttribute('data-apogee-glass-attached')).toBeNull();
    const subPlate = effortSubmenu.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
    expect(subPlate).not.toBeNull();
    expect(subPlate!.getAttribute('data-apogee-glass-attached')).toBe('1');
    expect(subPlate!.style.borderRadius).toBe('10px');
    expect(subPlate!.style.clipPath).toBe('');
    expect(parentPlate!.contains(subPlate)).toBe(false);

    expect(level3Submenu.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
    expect(level3Submenu.getAttribute('data-apogee-glass-attached')).toBeNull();
    const level3Plate = level3Submenu.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
    expect(level3Plate).not.toBeNull();
    expect(level3Plate!.getAttribute('data-apogee-glass-attached')).toBe('1');
    expect(level3Plate!.style.borderRadius).toBe('10px');
    expect(level3Plate!.style.clipPath).toBe('');
    expect(subPlate!.contains(level3Plate)).toBe(false);

    // Zero nested Soft Glass: NO element with data-apogee-glass-attached="1" has a glass ancestor
    const allAttached = Array.from(document.querySelectorAll<HTMLElement>('[data-apogee-glass-attached="1"]'));
    expect(allAttached.length).toBeGreaterThanOrEqual(5);
    for (const el of allAttached) {
      let cur = el.parentElement;
      while (cur) {
        expect(cur.getAttribute('data-apogee-glass-attached')).toBeNull();
        cur = cur.parentElement;
      }
    }
  });

  it('4. syncs masterIntensity, Follow Background adaptive lightStops, pureWhiteLight toggle, and PerfGovernor suspension', () => {
    mountAntigravityWorkbenchDom();
    const adaptive = makeAdaptivePalette();
    const cfg = makeDefaultConfig({
      theme: { colorScheme: { mode: 'follow-background', preset: 'prism' } },
      softGlass: { masterIntensity: 1.5, pureWhiteLight: false },
      wallpaper: { source: { kind: 'static-image', path: 'C:/wall.png' } },
    });
    const h = trackHarness({ config: cfg, adaptivePalette: adaptive });
    const ac = trackAc();
    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    const engine = getSharedSoftGlassEngine(document);
    try {
      const plAuto = engine.getPointLightConfig();
      expect(plAuto.intensity).toBeCloseTo(1.5, 2);
      expect(plAuto.colorMode).toBe('sectoral');
      expect(plAuto.sectorStops.map((s) => s.color)).toEqual(adaptive.lightStops);

      // Enable pureWhiteLight (maps to pure-white-soft solid preset)
      const softLightCfg = makeDefaultConfig({
        softGlass: { masterIntensity: 0.75, pureWhiteLight: true },
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      h.setConfig(softLightCfg);
      themeOpticsPlugin.onConfig?.(softLightCfg);
      raf!.flushAll();

      const plSoft = engine.getPointLightConfig();
      expect(plSoft.intensity).toBeCloseTo(0.75, 2);
      expect(plSoft.colorMode).toBe('solid');

      // Unfocused ('blurred') keeps point light unsuspended for unfocused hover; 'hidden' suspends & 'active' resumes
      themeOpticsPlugin.onActivity?.('blurred');
      raf!.flushAll();
      expect(engine.isSuspended()).toBe(false);

      themeOpticsPlugin.onActivity?.('hidden');
      raf!.flushAll();
      expect(engine.isSuspended()).toBe(true);

      themeOpticsPlugin.onActivity?.('active');
      raf!.flushAll();
      expect(engine.isSuspended()).toBe(false);

      // motion: 'off' suspends point light even when active
      const motionOff = makeDefaultConfig({
        theme: { motion: 'off' },
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      h.setConfig(motionOff);
      themeOpticsPlugin.onConfig?.(motionOff);
      raf!.flushAll();
      expect(engine.isSuspended()).toBe(true);
    } finally {
      releaseSharedSoftGlassEngine(document);
    }
  });

  it('5. never mounts Soft Glass on sub-panel, keeps unified 6 presets + follow-background + VF typography, and leaves 0 residue on disable/abort', () => {
    document.documentElement.dataset.theme = 'dark';
    restoreNav = setNavigatorPlatform('Win32', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
    const dom = mountAntigravityWorkbenchDom();
    const subDoc = document.implementation.createHTMLDocument('embedded-subpanel');
    const adaptive = makeAdaptivePalette();

    // Verify sub-panel never spawns SoftGlassEngine or Region A
    const subCfg = makeDefaultConfig({
      wallpaper: { source: { kind: 'aurora-ripple' } },
    });
    const hSub = trackHarness({ config: subCfg, surfaceRole: 'sub-panel' });
    const acSub = trackAc();
    themeOpticsPlugin.mount(hSub.ctx, acSub.signal);
    raf!.flushAll();
    expect(getSharedSoftGlassRefCount(document)).toBe(0);
    expect(document.getElementById(REGION_A_GLASS_ID)).toBeNull();
    expect(document.documentElement.getAttribute('data-apogee-stage-passthrough')).toBe('1');
    acSub.abort();

    // Verify primary mount -> follow-background on media stage + all 6 unified presets + zero-residue teardown
    const primaryCfg = makeDefaultConfig({
      theme: { colorScheme: { mode: 'follow-background', preset: 'prism' } },
      wallpaper: { source: { kind: 'static-image', path: 'C:/wall.png' } },
    });
    const h = trackHarness({
      config: primaryCfg,
      adaptivePalette: adaptive,
      sameOriginFrames: [subDoc],
    });
    const ac = trackAc();
    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    expect(document.documentElement.style.getPropertyValue('--apogee-font-sans')).toContain('Noto Sans SC');
    expect(document.documentElement.style.getPropertyValue('--apogee-font-mono')).toMatch(/^'Maple Mono'/);
    expect(document.documentElement.style.getPropertyValue('--apogee-on-accent')).toBe(adaptive.dark.onAccent);

    for (const id of COLOR_THEME_PRESET_ORDER) {
      const next = makeDefaultConfig({
        theme: { colorScheme: { mode: 'preset', preset: id } },
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      h.setConfig(next);
      themeOpticsPlugin.onConfig?.(next);
      raf!.flushAll();
      expect(document.documentElement.getAttribute('data-apogee-color-theme')).toBe(id);
    }

    // Abort -> zero DOM/attribute/engine residue anywhere
    ac.abort();
    expect(getSharedSoftGlassRefCount(document)).toBe(0);
    expect(document.getElementById(STYLE_ID)).toBeNull();
    expect(document.getElementById(REGION_A_GLASS_ID)).toBeNull();
    expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
    expect(document.querySelectorAll('[data-apogee-glass-attached="1"]')).toHaveLength(0);
    for (const el of [
      document.documentElement,
      dom.insetShell,
      dom.mainBody,
      dom.convView,
      dom.composerOuter,
      dom.composerCard,
      dom.bubble,
      dom.selRow,
    ]) {
      const residual = Array.from(el.attributes).filter((a) => a.name.startsWith('data-apogee-'));
      expect(residual).toEqual([]);
    }
    expect(subDoc.getElementById(STYLE_ID)).toBeNull();
  });

  it.each(['aurora-ripple'] as const)(
    '6. wallpaper procedural stage "%s" hard-pauses to 0 FPS on scrolling/streaming/blurred/hidden with zero getImageData',
    (stageKind) => {
      canvasMock = installMockCanvas2D();
      const cfg = makeDefaultConfig({
        wallpaper: {
          source: { kind: stageKind },
          maxFps: 30,
          pauseOnBlur: true,
          pauseOnStreaming: true,
        },
      });
      const h = trackHarness({ config: cfg });
      const ac = trackAc();

      wallpaperPlugin.mount(h.ctx, ac.signal);
      raf!.flushNext(100);

      const stage = document.getElementById(STAGE_ID);
      expect(stage).not.toBeNull();
      expect(raf!.pendingCount()).toBe(1);

      const pauseStates: ActivityState[] = ['scrolling', 'streaming', 'blurred', 'hidden'];
      for (const state of pauseStates) {
        wallpaperPlugin.onActivity?.(state);
        expect(raf!.pendingCount()).toBe(0);
        wallpaperPlugin.onActivity?.('active');
        expect(raf!.pendingCount()).toBe(1);
      }

      expect(canvasMock.getImageDataCalls).toBe(0);
      ac.abort();
      expect(raf!.pendingCount()).toBe(0);
      expect(document.getElementById(STAGE_ID)).toBeNull();
    }
  );

  it('7. enforces runtime anti-nesting guard for nested bubbles & nested menus, handles Overview single/cards mutual exclusion & standalone Device/Project pill without DOM reparenting', () => {
    const dom = mountAntigravityWorkbenchDom();

    // Trap 1: User Message Bubble nested inside another User Message Bubble (must be refused!)
    const nestedBubble = document.createElement('div');
    nestedBubble.setAttribute('data-testid', 'user-message-bubble');
    nestedBubble.style.borderRadius = '14px';
    mockRect(nestedBubble, { top: 190, left: 530, width: 200, height: 32 });
    dom.bubble.appendChild(nestedBubble);

    // Trap 2: Menu placed directly inside Composer Card (must be refused by anti-nesting guard!)
    const trappedMenu = document.createElement('div');
    trappedMenu.setAttribute('role', 'menu');
    trappedMenu.className = 'agy-overlay';
    mockRect(trappedMenu, { top: 890, left: 500, width: 160, height: 40 });
    dom.composerCard.appendChild(trappedMenu);

    // New Conversation Device/Project bar (<A3> wrapper + visible toolbar)
    const a3Wrapper = document.createElement('div');
    a3Wrapper.style.gridTemplateRows = '1fr';
    const a3Inner = document.createElement('div');
    const contextBar = document.createElement('div');
    contextBar.setAttribute('data-testid', 'input-box-bottom-toolbar');
    mockRect(a3Wrapper, { top: 830, left: 480, width: 240, height: 32 });
    mockRect(contextBar, { top: 830, left: 480, width: 240, height: 32 });
    a3Inner.appendChild(contextBar);
    a3Wrapper.appendChild(a3Inner);
    dom.composerOuter.insertBefore(a3Wrapper, dom.composerCard);
    Object.defineProperty(dom.composerCard, 'offsetTop', { configurable: true, value: 42 });

    // Overview Panel in `single` mode initially
    const overviewHost = document.createElement('div');
    overviewHost.setAttribute('data-testid', 'overview-panel-host-sibling');
    overviewHost.style.borderRadius = '12px';
    mockRect(overviewHost, { top: 58, left: 1571, width: 320, height: 391 });
    const overviewPanel = document.createElement('div');
    overviewPanel.setAttribute('data-testid', 'overview-panel');
    overviewPanel.setAttribute('data-layout', 'single');
    const overviewCard = document.createElement('div');
    overviewCard.setAttribute('data-testid', 'overview-panel-overview-card');
    overviewCard.style.borderRadius = '16px';
    mockRect(overviewCard, { top: 70, left: 1580, width: 300, height: 120 });
    overviewPanel.appendChild(overviewCard);
    overviewHost.appendChild(overviewPanel);
    document.body.appendChild(overviewHost);

    const cfg = makeDefaultConfig({
      wallpaper: { source: { kind: 'aurora-ripple' } },
    });
    const h = trackHarness({ config: cfg });
    const ac = trackAc();
    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    // Anti-nesting: outer bubble & composer attached via leaf-plate; nested bubble & trapped menu REFUSED!
    expect(dom.bubble.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
    expect(dom.bubble.querySelector(':scope > [data-apogee-glass-plate="1"]')?.getAttribute('data-apogee-glass-attached')).toBe('1');
    expect(nestedBubble.getAttribute('data-apogee-glass-host')).toBeNull();
    expect(nestedBubble.getAttribute('data-apogee-glass-role')).toBeNull();
    expect(nestedBubble.querySelector('[data-apogee-glass-plate="1"]')).toBeNull();
    expect(trappedMenu.getAttribute('data-apogee-glass-host')).toBeNull();
    expect(trappedMenu.querySelector('[data-apogee-glass-plate="1"]')).toBeNull();

    // New Conversation Device/Project bar floats as compact pill WITHOUT DOM reparenting
    expect(a3Wrapper.parentElement).toBe(dom.composerOuter);
    expect(contextBar.parentElement).toBe(a3Inner);
    expect(a3Wrapper.getAttribute('data-apogee-composer-context-wrapper')).toBe('1');
    expect(contextBar.getAttribute('data-apogee-glass-role')).toBe('composer-context-bar');
    expect(contextBar.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
    expect(contextBar.querySelector(':scope > [data-apogee-glass-plate="1"]')?.getAttribute('data-apogee-glass-attached')).toBe('1');
    expect(dom.composerOuter.style.getPropertyValue('--apogee-composer-card-offset-top')).toBe('42px');

    // Overview `single` mode -> outer host attached, inner card NOT attached
    expect(overviewHost.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
    expect(overviewHost.querySelector(':scope > [data-apogee-glass-plate="1"]')?.getAttribute('data-apogee-glass-attached')).toBe('1');
    expect(overviewCard.getAttribute('data-apogee-glass-host')).toBeNull();
    expect(overviewCard.querySelector('[data-apogee-glass-plate="1"]')).toBeNull();

    // Switch Overview to `cards` mode -> outer host detaches, inner card attaches
    overviewPanel.setAttribute('data-layout', 'cards');
    window.dispatchEvent(new Event('resize'));
    raf!.flushAll();
    expect(overviewHost.getAttribute('data-apogee-glass-host')).toBeNull();
    expect(overviewHost.querySelector(':scope > [data-apogee-glass-plate="1"]')).toBeNull();
    expect(overviewCard.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
    expect(overviewCard.querySelector(':scope > [data-apogee-glass-plate="1"]')?.getAttribute('data-apogee-glass-attached')).toBe('1');

    // Verify CSS rules for Region A flush (--card-gap: 0px), hairline removal, isolation: auto + mask-image: none,
    // pure Demo rgba(255, 255, 255, 0.002) glass base (no veil), zero redundant -webkit-backdrop-filter pairs,
    // compact left-aligned pill (align-self: flex-start), and flat sidebar accents
    const css = stripCssComments(REAL_THEME_CSS);
    expect(css).toContain('--card-gap: 0px');
    expect(css).not.toContain('--card-edge: transparent');
    expect(css).toContain('isolation: auto');
    expect(css).toMatch(/\[data-apogee-backdrop-unlock='1'\][\s\S]*?mask-image:\s*none\s*!important/i);
    expect(css).toMatch(/\[data-apogee-glass-role\]:not\(\[data-apogee-glass-host='leaf-plate'\]\)\s*\{[\s\S]*?background-color:\s*rgba\(255,\s*255,\s*255,\s*0\.002\)\s*!important/i);
    expect(css).toMatch(/\[data-apogee-glass-plate='1'\]\s*\{[\s\S]*?z-index:\s*-2;[\s\S]*?background-color:\s*rgba\(255,\s*255,\s*255,\s*0\.002\)/i);
    expect(css).not.toContain('-webkit-backdrop-filter');
    expect(css).not.toContain('-webkit-mask-image');
    expect(css).toContain('align-self: flex-start');
    expect(css).toMatch(/\[data-apogee-sidebar-accent='1'\][\s\S]*backdrop-filter:\s*none/i);

    ac.abort();
    expect(dom.composerOuter.style.getPropertyValue('--apogee-composer-card-offset-top')).toBe('');
    expect(overviewCard.getAttribute('data-apogee-glass-host')).toBeNull();
    expect(overviewCard.querySelector('[data-apogee-glass-plate="1"]')).toBeNull();
  });

  it('8. syncs Region A & notifies SoftGlassEngine on sidebar-split/aux-pane-split resize & transitionend/transitioncancel without feedback loops, and removes all listeners on abort', async () => {
    const origResizeObserver = globalThis.ResizeObserver;
    const observedEls = new Set<Element>();
    const unobservedEls: Element[] = [];
    const roCallbacks: ResizeObserverCallback[] = [];

    class MockResizeObserver implements ResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        roCallbacks.push(cb);
      }
      observe(target: Element): void {
        observedEls.add(target);
      }
      unobserve(target: Element): void {
        observedEls.delete(target);
        unobservedEls.push(target);
      }
      disconnect(): void {
        observedEls.clear();
      }
    }

    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;

    try {
      const dom = mountAntigravityWorkbenchDom();

      // Wrap sidebarNav + sheet inside [data-testid="sidebar-split"] and add [data-testid="aux-pane-split"]
      const sidebarSplit = document.createElement('div');
      sidebarSplit.setAttribute('data-testid', 'sidebar-split');
      const leftPane = document.createElement('div');
      leftPane.appendChild(dom.sidebarNav);
      mockRect(leftPane, { top: 0, left: 0, width: 315, height: 1002 });

      const auxSplit = document.createElement('div');
      auxSplit.setAttribute('data-testid', 'aux-pane-split');
      const auxMain = document.createElement('div');
      const auxPane = document.createElement('aside');
      mockRect(auxMain, { top: 46, left: 316, width: 1295, height: 956 });
      mockRect(auxPane, { top: 46, left: 1611, width: 300, height: 956 });
      auxMain.append(dom.convView, dom.composerOuter);
      auxSplit.append(auxMain, auxPane);
      dom.mainBody.replaceChildren(auxSplit);

      dom.insetShell.replaceChildren(sidebarSplit);
      sidebarSplit.append(leftPane, dom.sheet);

      const cfg = makeDefaultConfig({
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg });
      const ac = trackAc();

      const leftRemoveSpy = vi.spyOn(leftPane, 'removeEventListener');
      const auxRemoveSpy = vi.spyOn(auxPane, 'removeEventListener');

      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(20);
      await Promise.resolve();
      await Promise.resolve();
      raf!.flushAll(20);

      // Must settle cleanly with zero runaway rAF loop
      expect(raf!.pendingCount()).toBe(0);
      expect(observedEls.has(leftPane)).toBe(true);
      expect(observedEls.has(auxPane)).toBe(true);
      expect(observedEls.has(dom.sheet)).toBe(true);

      const engine = getSharedSoftGlassEngine(document);
      const notifySpy = vi.spyOn(engine, 'notifySurfacePositionChanged');
      const regionA = document.getElementById(REGION_A_GLASS_ID)!;
      expect(regionA.style.height).toBe('1002px');

      try {
        // 1. ResizeObserver firing on leftPane (sidebar-split child) resizes Region A & notifies SoftGlassEngine
        mockRect(leftPane, { top: 0, left: 0, width: 240, height: 1002 });
        mockRect(dom.sidebarNav, { top: 0, left: 0, width: 240, height: 1002 });
        mockRect(dom.sheet, { top: 0, left: 241, width: 1670, height: 1002 });
        mockRect(dom.header, { top: 0, left: 241, width: 1670, height: 46 });

        notifySpy.mockClear();
        for (const cb of roCallbacks) {
          cb([{ target: leftPane } as unknown as ResizeObserverEntry], {} as ResizeObserver);
        }
        const resizeFlushes = raf!.flushAll(20);
        await Promise.resolve();
        await Promise.resolve();
        expect(raf!.pendingCount()).toBe(0);
        expect(resizeFlushes).toBeLessThan(10);
        expect(notifySpy).toHaveBeenCalled();

        // 2. ResizeObserver firing on auxPane (aux-pane-split child) notifies SoftGlassEngine without looping
        notifySpy.mockClear();
        mockRect(auxPane, { top: 46, left: 1511, width: 400, height: 956 });
        for (const cb of roCallbacks) {
          cb([{ target: auxPane } as unknown as ResizeObserverEntry], {} as ResizeObserver);
        }
        const auxFlushes = raf!.flushAll(20);
        await Promise.resolve();
        expect(raf!.pendingCount()).toBe(0);
        expect(auxFlushes).toBeLessThan(10);
        expect(notifySpy).toHaveBeenCalled();

        // 3. Bubbling transitionend from a child inside leftPane MUST NOT trigger layout resync
        notifySpy.mockClear();
        dom.sidebarNav.dispatchEvent(new Event('transitionend', { bubbles: true }));
        expect(raf!.pendingCount()).toBe(0);
        expect(notifySpy).not.toHaveBeenCalled();

        // 4. transitionend on observed leftPane closes sidebar -> resyncs Region A to 46px & notifies SoftGlassEngine
        dom.sheet.setAttribute('data-sidebar-closed', '');
        mockRect(leftPane, { top: 0, left: 0, width: 0, height: 1002 });
        mockRect(dom.sheet, { top: 0, left: 0, width: 1911, height: 1002 });
        mockRect(dom.header, { top: 0, left: 0, width: 1911, height: 46 });

        notifySpy.mockClear();
        leftPane.dispatchEvent(new Event('transitionend', { bubbles: true }));
        raf!.flushAll(20);
        await Promise.resolve();
        await Promise.resolve();
        raf!.flushAll(20);
        await Promise.resolve();
        expect(raf!.pendingCount()).toBe(0);
        expect(notifySpy).toHaveBeenCalled();
        expect(regionA.style.height).toBe('46px');

        // 5. transitioncancel on observed auxPane while sidebar re-opens -> resyncs Region A to 1002px & notifies SoftGlassEngine
        dom.sheet.removeAttribute('data-sidebar-closed');
        mockRect(leftPane, { top: 0, left: 0, width: 315, height: 1002 });
        mockRect(dom.sidebarNav, { top: 0, left: 0, width: 315, height: 1002 });
        mockRect(dom.sheet, { top: 0, left: 316, width: 1595, height: 1002 });
        mockRect(dom.header, { top: 0, left: 316, width: 1595, height: 46 });

        notifySpy.mockClear();
        auxPane.dispatchEvent(new Event('transitioncancel', { bubbles: true }));
        raf!.flushAll(20);
        await Promise.resolve();
        await Promise.resolve();
        raf!.flushAll(20);
        await Promise.resolve();
        expect(raf!.pendingCount()).toBe(0);
        expect(notifySpy).toHaveBeenCalled();
        expect(regionA.style.height).toBe('1002px');

        // 6. Abort cleans up all resize & transition listeners with zero residue
        notifySpy.mockClear();
        unobservedEls.length = 0;
        ac.abort();

        expect(unobservedEls).toContain(leftPane);
        expect(unobservedEls).toContain(auxPane);
        expect(observedEls.has(leftPane)).toBe(false);
        expect(observedEls.has(auxPane)).toBe(false);
        expect(leftRemoveSpy.mock.calls.map((c) => c[0])).toEqual(
          expect.arrayContaining(['transitionend', 'transitioncancel'])
        );
        expect(auxRemoveSpy.mock.calls.map((c) => c[0])).toEqual(
          expect.arrayContaining(['transitionend', 'transitioncancel'])
        );

        // Post-abort resize/transition events must cause zero callbacks & zero rAF work
        for (const cb of roCallbacks) {
          cb([{ target: leftPane } as unknown as ResizeObserverEntry], {} as ResizeObserver);
        }
        leftPane.dispatchEvent(new Event('transitionend', { bubbles: true }));
        leftPane.dispatchEvent(new Event('transitioncancel', { bubbles: true }));
        auxPane.dispatchEvent(new Event('transitionend', { bubbles: true }));
        auxPane.dispatchEvent(new Event('transitioncancel', { bubbles: true }));
        raf!.flushAll(10);
        expect(notifySpy).not.toHaveBeenCalled();
        expect(raf!.pendingCount()).toBe(0);
      } finally {
        releaseSharedSoftGlassEngine(document);
      }
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
    } finally {
      globalThis.ResizeObserver = origResizeObserver;
    }
  });

  it('9. preserves backdrop-filter:none!important, mask-image:none!important, and zero-veil Demo base (#ffffff01 / rgba(255,255,255,0.002)) across LightningCSS minification & built theme-optics.js', () => {
    const assertMinifiedRules = (cssText: string) => {
      expect(cssText).not.toContain('-webkit-backdrop-filter');
      expect(cssText).not.toContain('-webkit-mask-image');

      const leafHostRule = cssText.match(
        /\[data-apogee-glass-host=leaf-plate\]\{[^}]+\}/
      )?.[0];
      expect(leafHostRule).toBeDefined();
      expect(leafHostRule!).toContain('backdrop-filter:none!important');

      const sidebarAccentRule = cssText.match(
        /\[data-apogee-sidebar-accent="1"\]\{[^}]+\}/
      )?.[0];
      expect(sidebarAccentRule).toBeDefined();
      expect(sidebarAccentRule!).toContain('backdrop-filter:none!important');

      const backdropUnlockRule = cssText.match(
        /\[data-apogee-backdrop-unlock="1"\]\{[^}]+\}/
      )?.[0];
      expect(backdropUnlockRule).toBeDefined();
      expect(backdropUnlockRule!).toContain('isolation:auto!important');
      expect(backdropUnlockRule!).toContain('mask-image:none!important');

      const glassRoleRule = cssText.match(
        /\[data-apogee-glass-role\]:not\(\[data-apogee-glass-host=leaf-plate\]\)\{[^}]+\}/
      )?.[0];
      expect(glassRoleRule).toBeDefined();
      expect(glassRoleRule!).toContain('background-color:#ffffff01!important');
      expect(glassRoleRule!).not.toContain('color-mix(');

      const glassPlateRule = cssText.match(/\[data-apogee-glass-plate="1"\]\{[^}]+\}/)?.[0];
      expect(glassPlateRule).toBeDefined();
      expect(glassPlateRule!).toContain('background-color:#ffffff01');
      expect(glassPlateRule!).toContain('z-index:-2');
      expect(glassPlateRule!).not.toContain('color-mix(');
    };

    const minified = new TextDecoder().decode(
      lightningTransform({
        filename: 'theme.css',
        code: Buffer.from(REAL_THEME_CSS, 'utf8'),
        minify: true,
      }).code
    );
    assertMinifiedRules(minified);

    const builtPath = path.resolve(
      import.meta.dirname,
      '../../../../crates/apogee-daemon/embedded-dist/plugins/theme-optics.js'
    );
    if (fs.existsSync(builtPath)) {
      const builtJs = fs.readFileSync(builtPath, 'utf8');
      assertMinifiedRules(builtJs);
    }
  });

  it('10. attaches EVERY AGY surface with squircleExponent: 2.0, applies circular inline border-radius on leaf plates, detaches closing data-closed submenus, and restores exact original border-radius on abort()', async () => {
    const dom = mountAntigravityWorkbenchDom();

    // Add Base UI portal with Model Picker + Level-2 opening submenu (no native border-radius class -> relies on inline radius!) + Context Viewer popover
    const portal = document.createElement('div');
    portal.setAttribute('data-base-ui-portal', '');

    const modelMenu = document.createElement('div');
    modelMenu.setAttribute('role', 'menu');
    modelMenu.setAttribute('data-open', '');
    modelMenu.className = 'agy-overlay';
    modelMenu.style.borderRadius = '10px';
    mockRect(modelMenu, { top: 420, left: 450, width: 320, height: 280 });

    const effortSubmenu = document.createElement('div');
    effortSubmenu.setAttribute('role', 'menu');
    effortSubmenu.setAttribute('data-open', '');
    effortSubmenu.setAttribute('data-starting-style', '');
    effortSubmenu.className = 'agy-overlay';
    effortSubmenu.style.opacity = '0';
    // Deliberately NO inline border-radius -> HostAdapter falls back to 10px, SvgGlassFilterEngine sets plate.style.borderRadius = '10px'
    mockRect(effortSubmenu, { top: 440, left: 774, width: 180, height: 140 });

    const popover = document.createElement('div');
    popover.setAttribute('data-popover-popup', '');
    popover.setAttribute('data-open', '');
    popover.style.borderRadius = '8px';
    mockRect(popover, { top: 500, left: 1000, width: 300, height: 180 });

    modelMenu.appendChild(effortSubmenu);
    portal.append(modelMenu, popover);
    document.body.appendChild(portal);

    const attachSpy = vi.spyOn(SoftGlassEngine.prototype, 'attachSurface');

    const cfg = makeDefaultConfig({
      wallpaper: { source: { kind: 'aurora-ripple' } },
    });
    const h = trackHarness({ config: cfg });
    const ac = trackAc();
    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    // Every single surface attached by theme-optics MUST specify squircleExponent: 2.0
    expect(attachSpy.mock.calls.length).toBeGreaterThanOrEqual(6);
    for (const [, opts] of attachSpy.mock.calls) {
      expect(opts?.params?.squircleExponent).toBe(2.0);
    }

    // All Plane 2 elements & leaf plates have circular border-radius, zero clip-path, zero c_clip_sdf
    const effortPlate = effortSubmenu.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
    const modelPlate = modelMenu.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
    const popoverPlate = popover.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
    expect(effortPlate).not.toBeNull();
    expect(modelPlate).not.toBeNull();
    expect(popoverPlate).not.toBeNull();

    expect(effortPlate!.style.borderRadius).toBe('10px');
    expect(effortPlate!.style.clipPath).toBe('');
    expect(modelPlate!.style.borderRadius).toBe('10px');
    expect(modelPlate!.style.clipPath).toBe('');
    expect(popoverPlate!.style.borderRadius).toBe('8px');
    expect(popoverPlate!.style.clipPath).toBe('');
    expect(dom.composerCard.style.borderRadius).toBe('20px');
    expect(dom.composerCard.style.clipPath).toBe('');
    expect(dom.bubble.style.borderRadius).toBe('20px');
    expect(dom.bubble.style.clipPath).toBe('');
    expect(document.querySelector('[result="c_clip_sdf"]')).toBeNull();

    // Simulate Base UI closing Level-2 submenu via data-closed (even while opacity is still '1')
    effortSubmenu.removeAttribute('data-open');
    effortSubmenu.removeAttribute('data-starting-style');
    effortSubmenu.style.opacity = '1';
    effortSubmenu.setAttribute('data-closed', '');
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    raf!.flushAll();

    expect(effortSubmenu.querySelector('[data-apogee-glass-plate="1"]')).toBeNull();
    expect(effortSubmenu.getAttribute('data-apogee-glass-host')).toBeNull();
    expect(modelMenu.querySelector('[data-apogee-glass-plate="1"]')).toBe(modelPlate);

    // Abort restores exact original inline border-radius on direct hosts and removes all plates
    ac.abort();
    expect(dom.composerCard.style.borderRadius).toBe('20px');
    expect(dom.bubble.style.borderRadius).toBe('20px');
    expect(modelMenu.querySelector('[data-apogee-glass-plate="1"]')).toBeNull();
    expect(popover.querySelector('[data-apogee-glass-plate="1"]')).toBeNull();
  });

  it('11. aligns every User Message Bubble <filter> mask box exactly to measured dimensions with zero overhang, uses sizeQuantization: 4 + viewportCulling: true without quantizeFilterPool, deduplicates SDF PNGs, and leaves 0 residue on abort', () => {
    interface RecordedCanvas {
      readonly width: number;
      readonly height: number;
      readonly data: Uint8ClampedArray;
    }

    const origGetContext = HTMLCanvasElement.prototype.getContext;
    const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
    const buffers = new WeakMap<HTMLCanvasElement, { width: number; height: number; data: Uint8ClampedArray }>();
    const byUrl = new Map<string, RecordedCanvas>();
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
        clearRect: () => ensureBuffer(canvas).data.fill(0),
        getImageData: () => {
          getImageDataCalls += 1;
          throw new Error('getImageData is strictly forbidden on renderer main thread');
        },
      } as unknown as CanvasRenderingContext2D;
    }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

    HTMLCanvasElement.prototype.toDataURL = vi.fn(function (this: HTMLCanvasElement) {
      const buf = ensureBuffer(this);
      seq += 1;
      const url = `data:image/png;base64,${btoa(`bubble-map-${seq}`)}`;
      byUrl.set(url, {
        width: buf.width,
        height: buf.height,
        data: new Uint8ClampedArray(buf.data),
      });
      return url;
    }) as unknown as typeof HTMLCanvasElement.prototype.toDataURL;

    try {
      const dom = mountAntigravityWorkbenchDom();
      dom.bubble.remove();

      const bubbleSpecs = [
        { id: 'b-151.48x40', width: 151.48, height: 40, radius: '20px' },
        { id: 'b-390x40', width: 390, height: 40, radius: '20px' },
        { id: 'b-766x60', width: 766, height: 60, radius: '20px' },
        { id: 'b-318.38x40', width: 318.38, height: 40, radius: '20px' },
        // Same 4px quantized bucket (320x40): width-only variant & sub-pixel short-axis height variant
        { id: 'b-319.22x40', width: 319.22, height: 40, radius: '20px' },
        { id: 'b-319.22x40.4', width: 319.22, height: 40.4, radius: '20px' },
        { id: 'b-512x80', width: 512, height: 80, radius: '20px' },
        { id: 'b-217.25x43.5', width: 217.25, height: 43.5, radius: '18px' },
      ];

      const bubbles: Array<{ el: HTMLDivElement; spec: (typeof bubbleSpecs)[number] }> = [];
      let topCursor = 80;
      for (const spec of bubbleSpecs) {
        const el = document.createElement('div');
        el.id = spec.id;
        el.setAttribute('data-testid', 'user-message-bubble');
        el.style.borderRadius = spec.radius;
        mockRect(el, { top: topCursor, left: 520, width: spec.width, height: spec.height });
        topCursor += Math.ceil(spec.height) + 16;
        dom.autoScroll.appendChild(el);
        bubbles.push({ el, spec });
      }

      // Non-user assistant reply must remain flat without Soft Glass
      const assistantReply = document.createElement('div');
      assistantReply.setAttribute('data-testid', 'assistant-message');
      mockRect(assistantReply, { top: topCursor, left: 520, width: 766, height: 120 });
      dom.autoScroll.appendChild(assistantReply);

      const attachSpy = vi.spyOn(SoftGlassEngine.prototype, 'attachSurface');

      const cfg = makeDefaultConfig({
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      // Assistant reply stays flat; scroll ancestors are unlocked
      expect(assistantReply.getAttribute('data-apogee-glass-attached')).toBeNull();
      expect(dom.convView.getAttribute('data-apogee-backdrop-unlock')).toBe('1');
      expect(dom.autoScroll.getAttribute('data-apogee-backdrop-unlock')).toBe('1');

      // Verify attachSurface options for every user-bubble call
      const bubbleAttachCalls = attachSpy.mock.calls.filter(([, opts]) => opts?.label === 'user-bubble');
      expect(bubbleAttachCalls).toHaveLength(bubbleSpecs.length);
      for (const [, opts] of bubbleAttachCalls) {
        expect(opts?.quantizeFilterPool).not.toBe(true);
        expect(opts?.viewportCulling).toBe(true);
        expect(opts?.sizeQuantization).toBe(4);
        expect(opts?.params?.squircleExponent).toBe(2.0);
        expect(opts?.shape).toEqual({ kind: 'rect' });
      }

      // Inspect every bubble's SVG <filter> and <feImage> masks for exact 4-edge alignment
      const filterById = new Map<string, { filterId: string; hrefs: Record<string, string[]> }>();
      for (const { el, spec } of bubbles) {
        expect(el.getAttribute('data-apogee-glass-role')).toBe('user-bubble');
        expect(el.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        const plate = el.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
        expect(plate, `${spec.id} missing leaf-plate`).not.toBeNull();
        expect(plate!.getAttribute('data-apogee-glass-attached')).toBe('1');
        expect(plate!.style.borderRadius).toBe(spec.radius);
        expect(plate!.style.clipPath).toBe('');

        const bf = plate!.style.backdropFilter;
        const idMatch = bf.match(/url\(["']?#([^"')]+)["']?\)/);
        expect(idMatch, `${spec.id} backdropFilter=${bf}`).not.toBeNull();
        const filterId = idMatch![1];
        const filterEl = document.getElementById(filterId);
        expect(filterEl, `${spec.id} <filter id="${filterId}">`).not.toBeNull();
        expect(filterEl!.querySelector('[result="c_clip_sdf"]')).toBeNull();

        const hrefs: Record<string, string[]> = {};
        for (const maskName of ['b_rim_mask', 'b_spec_mask', 'sdf_disp_map', 'b_rim_lens_disp']) {
          const singleImg = filterEl!.querySelector(`feImage[result="${maskName}"]`);
          const tileImgs = singleImg
            ? [singleImg]
            : Array.from(filterEl!.querySelectorAll(`feImage[result^="${maskName}_t"]`));
          expect(tileImgs.length, `${spec.id} missing feImage/tiles for ${maskName}`).toBeGreaterThanOrEqual(1);
          if (!singleImg) {
            const isDispLayer = maskName === 'sdf_disp_map' || maskName === 'b_rim_lens_disp';
            if (isDispLayer) {
              const mergeEl = filterEl!.querySelector(`feMerge[result="${maskName}"]`);
              expect(mergeEl, `${spec.id} missing feMerge for ${maskName}`).not.toBeNull();
            } else {
              const mergeEl = filterEl!.querySelector(`feComposite[result="${maskName}"]`);
              expect(mergeEl, `${spec.id} missing arithmetic merge for ${maskName}`).not.toBeNull();
              expect(mergeEl!.getAttribute('operator')).toBe('arithmetic');
            }
          }

          let minX = Infinity;
          let minY = Infinity;
          let maxX = -Infinity;
          let maxY = -Infinity;
          let area = 0;
          const urls: string[] = [];
          const tileRects: Array<{ x: number; y: number; w: number; h: number; href: string }> = [];
          for (const ti of tileImgs) {
            const fx = Number(ti.getAttribute('x'));
            const fy = Number(ti.getAttribute('y'));
            const fw = Number(ti.getAttribute('width'));
            const fh = Number(ti.getAttribute('height'));
            expect(fx, `${spec.id} ${maskName} tile x >= 0`).toBeGreaterThanOrEqual(0);
            expect(fy, `${spec.id} ${maskName} tile y >= 0`).toBeGreaterThanOrEqual(0);
            expect(fx + fw, `${spec.id} ${maskName} tile maxX <= width`).toBeLessThanOrEqual(spec.width + 0.02);
            expect(fy + fh, `${spec.id} ${maskName} tile maxY <= height`).toBeLessThanOrEqual(spec.height + 0.02);
            minX = Math.min(minX, fx);
            minY = Math.min(minY, fy);
            maxX = Math.max(maxX, fx + fw);
            maxY = Math.max(maxY, fy + fh);
            area += fw * fh;

            const href = ti.getAttribute('href') ?? ti.getAttribute('xlink:href') ?? '';
            expect(href, `${spec.id} ${maskName} href`).toMatch(/^data:image\/png;base64,/);
            urls.push(href);
            tileRects.push({ x: fx, y: fy, w: fw, h: fh, href });
          }
          // Pairwise disjoint across all emitted tiles (3-tile 1D or 8-tile 2D perimeter ring)
          for (let i = 0; i < tileRects.length; i += 1) {
            for (let j = i + 1; j < tileRects.length; j += 1) {
              const a = tileRects[i];
              const b = tileRects[j];
              const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
              const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
              expect(ox > 0.01 && oy > 0.01, `${spec.id} ${maskName} tiles[${i}]x[${j}] overlap`).toBe(false);
            }
          }
          expect(minX, `${spec.id} ${maskName} minX`).toBeCloseTo(0, 2);
          expect(minY, `${spec.id} ${maskName} minY`).toBeCloseTo(0, 2);
          expect(maxX, `${spec.id} ${maskName} maxX`).toBeCloseTo(spec.width, 2);
          expect(maxY, `${spec.id} ${maskName} maxY`).toBeCloseTo(spec.height, 2);
          if (tileImgs.length === 8) {
            // Parametric rect-2d emits an 8-tile perimeter ring omitting the empty interior
            const topLeft = tileRects.find((r) => r.x <= 0.01 && r.y <= 0.01)!;
            expect(topLeft, `${spec.id} ${maskName} top-left corner cap`).toBeDefined();
            const expectedPerimeterArea =
              spec.width * spec.height - (spec.width - 2 * topLeft.w) * (spec.height - 2 * topLeft.h);
            expect(area, `${spec.id} ${maskName} 8-tile perimeter area`).toBeCloseTo(expectedPerimeterArea, 0);
          } else {
            expect(area, `${spec.id} ${maskName} disjoint union area`).toBeCloseTo(spec.width * spec.height, 0);
          }
          hrefs[maskName] = urls;
        }
        filterById.set(spec.id, { filterId, hrefs });
      }

      // Same 4px bucket (320x40): distinct exact <filter>, IDENTICAL cached PNG URLs across all tiles!
      const pairA = filterById.get('b-318.38x40')!;
      const pairWidthOnly = filterById.get('b-319.22x40')!;
      const pairB = filterById.get('b-319.22x40.4')!;
      expect(pairA.filterId).not.toBe(pairWidthOnly.filterId);
      expect(pairA.hrefs.b_rim_mask).toEqual(pairWidthOnly.hrefs.b_rim_mask);
      expect(pairA.hrefs.b_spec_mask).toEqual(pairWidthOnly.hrefs.b_spec_mask);
      expect(pairA.hrefs.sdf_disp_map).toEqual(pairWidthOnly.hrefs.sdf_disp_map);
      expect(pairA.hrefs.b_rim_lens_disp).toEqual(pairWidthOnly.hrefs.b_rim_lens_disp);

      expect(pairA.filterId).not.toBe(pairB.filterId);
      expect(pairA.hrefs.b_rim_mask).toEqual(pairB.hrefs.b_rim_mask);
      expect(pairA.hrefs.b_spec_mask).toEqual(pairB.hrefs.b_spec_mask);
      expect(pairA.hrefs.sdf_disp_map, 'sub-pixel height within 4px bucket must still reuse sdf_disp_map').toEqual(
        pairB.hrefs.sdf_disp_map
      );

      // Wide 766x60 bubble uses parametric 8-tile 1:1 perimeter ring retaining crisp 1:1 top & bottom edge strips
      const wideFilter = document.getElementById(filterById.get('b-766x60')!.filterId)!;
      const wideRimImgs = Array.from(wideFilter.querySelectorAll('feImage[result^="b_rim_mask_t"]'));
      expect(wideRimImgs).toHaveLength(8);
      const topStripImg = wideRimImgs.find(
        (im) => Number(im.getAttribute('y')) <= 0.01 && Number(im.getAttribute('width')) > 100
      );
      const botStripImg = wideRimImgs.find(
        (im) =>
          Number(im.getAttribute('y')) + Number(im.getAttribute('height')) >= 59.9 &&
          Number(im.getAttribute('width')) > 100
      );
      expect(topStripImg, '766x60 top 1:1 perimeter strip').toBeDefined();
      expect(botStripImg, '766x60 bottom 1:1 perimeter strip').toBeDefined();
      const topStripFrame = byUrl.get(topStripImg!.getAttribute('href') ?? '')!;
      const botStripFrame = byUrl.get(botStripImg!.getAttribute('href') ?? '')!;
      expect(topStripFrame).toBeDefined();
      expect(botStripFrame).toBeDefined();
      expect(topStripFrame.width).toBe(2);
      expect(botStripFrame.width).toBe(2);
      let topPeak = 0;
      let botPeak = 0;
      for (let dy = 0; dy < 3; dy += 1) {
        topPeak = Math.max(topPeak, topStripFrame.data[(dy * topStripFrame.width + 0) * 4 + 3]);
        botPeak = Math.max(
          botPeak,
          botStripFrame.data[((botStripFrame.height - 1 - dy) * botStripFrame.width + 0) * 4 + 3]
        );
      }
      expect(topPeak).toBeGreaterThanOrEqual(80);
      expect(botPeak).toBeGreaterThanOrEqual(topPeak * 0.75);
      expect(getImageDataCalls).toBe(0);

      // Zero-residue teardown across all 7 bubbles on abort
      ac.abort();
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
      expect(document.querySelectorAll('filter')).toHaveLength(0);
      for (const { el, spec } of bubbles) {
        expect(el.getAttribute('data-apogee-glass-attached')).toBeNull();
        expect(el.getAttribute('data-apogee-glass-role')).toBeNull();
        expect(el.style.backdropFilter).toBe('');
        expect(el.style.borderRadius).toBe(spec.radius);
        expect(el.style.clipPath).toBe('');
      }
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      HTMLCanvasElement.prototype.toDataURL = origToDataURL;
    }
  });

  it('12. mounts Plane 1 #apogee-region-a-glass with window-clipped openEdges across open L-panel, collapsed topbar, and sidebar-only states with 0 outer-border alpha and zero-residue teardown', () => {
    interface RecordedCanvas {
      readonly width: number;
      readonly height: number;
      readonly data: Uint8ClampedArray;
    }

    const origGetContext = HTMLCanvasElement.prototype.getContext;
    const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
    const buffers = new WeakMap<
      HTMLCanvasElement,
      { width: number; height: number; data: Uint8ClampedArray }
    >();
    const byUrl = new Map<string, RecordedCanvas>();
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
        drawImage: () => {},
        clearRect: () => ensureBuffer(canvas).data.fill(0),
        getImageData: () => {
          getImageDataCalls += 1;
          throw new Error('getImageData is strictly forbidden on renderer main thread');
        },
      } as unknown as CanvasRenderingContext2D;
    }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

    HTMLCanvasElement.prototype.toDataURL = vi.fn(function (this: HTMLCanvasElement) {
      const buf = ensureBuffer(this);
      seq += 1;
      const url = `data:image/png;base64,${btoa(`region-a-map-${seq}`)}`;
      byUrl.set(url, {
        width: buf.width,
        height: buf.height,
        data: new Uint8ClampedArray(buf.data),
      });
      return url;
    }) as unknown as typeof HTMLCanvasElement.prototype.toDataURL;

    const readFilterFor = (el: HTMLElement): Element => {
      const bf = el.style.backdropFilter;
      const idMatch = bf.match(/url\(["']?#([^"')]+)["']?\)/);
      expect(idMatch, `missing filter url() in backdropFilter="${bf}"`).not.toBeNull();
      const f = document.getElementById(idMatch![1]);
      expect(f, `missing <filter id="${idMatch![1]}">`).not.toBeNull();
      return f!;
    };

    const getMaskFeImages = (filterEl: Element, maskName: string): Element[] => {
      const single = filterEl.querySelector(`feImage[result="${maskName}"]`);
      if (single) return [single];
      return Array.from(filterEl.querySelectorAll(`feImage[result^="${maskName}_t"]`));
    };

    const sampleFeImagesAlpha = (imgs: Element[], sx: number, sy: number): number => {
      let total = 0;
      for (const img of imgs) {
        const tx = Number(img.getAttribute('x'));
        const ty = Number(img.getAttribute('y'));
        const tw = Number(img.getAttribute('width'));
        const th = Number(img.getAttribute('height'));
        if (sx >= tx && sx < tx + tw && sy >= ty && sy < ty + th) {
          const href = img.getAttribute('href') ?? img.getAttribute('xlink:href') ?? '';
          const frame = byUrl.get(href);
          if (!frame || frame.width <= 0 || frame.height <= 0) continue;
          const u = Math.max(0, Math.min(0.999999, (sx - tx) / Math.max(1e-6, tw)));
          const v = Math.max(0, Math.min(0.999999, (sy - ty) / Math.max(1e-6, th)));
          const px = Math.min(frame.width - 1, Math.floor(u * frame.width));
          const py = Math.min(frame.height - 1, Math.floor(v * frame.height));
          total += frame.data[(py * frame.width + px) * 4 + 3] ?? 0;
        }
      }
      return Math.min(255, total);
    };

    try {
      const W = 1870;
      const H = 1032;
      const SB = 257;
      const TB = 46;
      setViewportSize(W, H);

      const dom = mountAntigravityWorkbenchDom();
      mockRect(dom.sidebarNav, { top: 0, left: 0, width: SB, height: H });
      mockRect(dom.sheet, { top: 0, left: SB, width: W - SB, height: H });
      mockRect(dom.header, { top: 0, left: SB, width: W - SB, height: TB });
      mockRect(dom.mainBody, { top: TB, left: SB, width: W - SB, height: H - TB });

      const regionAShapeUpdates: unknown[] = [];
      const origAttach = SoftGlassEngine.prototype.attachSurface;
      const attachSpy = vi
        .spyOn(SoftGlassEngine.prototype, 'attachSurface')
        .mockImplementation(function (this: SoftGlassEngine, el, opts) {
          // Ensure happy-dom returns the element's styled geometry for #apogee-region-a-glass
          if (el.id === REGION_A_GLASS_ID) {
            Object.defineProperty(el, 'getBoundingClientRect', {
              configurable: true,
              value: () => {
                const w = Number.parseFloat(el.style.width) || 0;
                const h = Number.parseFloat(el.style.height) || 0;
                return {
                  top: 0,
                  left: 0,
                  width: w,
                  height: h,
                  right: w,
                  bottom: h,
                  x: 0,
                  y: 0,
                  toJSON: () => ({ top: 0, left: 0, width: w, height: h }),
                };
              },
            });
          }
          const handle = origAttach.call(this, el, opts);
          if (el.id === REGION_A_GLASS_ID) {
            const origSetOptions = handle.setOptions.bind(handle);
            vi.spyOn(handle, 'setOptions').mockImplementation((patch) => {
              if (patch.shape) regionAShapeUpdates.push(patch.shape);
              return origSetOptions(patch);
            });
            const origUpdateGeom = handle.updateGeometry.bind(handle);
            vi.spyOn(handle, 'updateGeometry').mockImplementation((update) => {
              if (update.shape) regionAShapeUpdates.push(update.shape);
              return origUpdateGeom(update);
            });
          }
          return handle;
        });

      const cfg = makeDefaultConfig({
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg });
      const ac = trackAc();

      // === State 1: Sidebar open -> full L-panel with all 4 outer edges open ===
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      const regionA = document.getElementById(REGION_A_GLASS_ID);
      expect(regionA).not.toBeNull();
      expect(regionA!.style.width).toBe(`${W}px`);
      expect(regionA!.style.height).toBe(`${H}px`);

      const regionAAttach = attachSpy.mock.calls.find(([el]) => el.id === REGION_A_GLASS_ID);
      expect(regionAAttach).toBeDefined();
      expect(regionAAttach![1]?.shape).toEqual({
        kind: 'l-panel',
        orientation: 'top-left',
        armWidth: SB,
        armWidthPx: SB,
        armHeight: TB,
        innerCornerRadius: 12,
        openEdges: { top: true, right: true, bottom: true, left: true },
      });
      expect(regionAAttach![1]?.skipFilterSdfClip).toBe(true);

      const state1Defects: string[] = [];
      const lFilter = readFilterFor(regionA!);
      expect(lFilter.querySelector('feDisplacementMap[in2="sdf_disp_map"]')).not.toBeNull();
      expect(lFilter.querySelector('feDisplacementMap[in2="b_rim_lens_disp"]')).not.toBeNull();

      // Verify 3-tile inner-boundary decomposition on b_rim_mask, b_spec_mask, sdf_disp_map, b_rim_lens_disp
      for (const maskName of ['b_rim_mask', 'b_spec_mask', 'sdf_disp_map', 'b_rim_lens_disp']) {
        const imgs = getMaskFeImages(lFilter, maskName);
        const dump = imgs.map((im) => {
          const href = im.getAttribute('href') ?? '';
          const fr = byUrl.get(href);
          return {
            res: im.getAttribute('result'),
            x: im.getAttribute('x'),
            y: im.getAttribute('y'),
            w: im.getAttribute('width'),
            h: im.getAttribute('height'),
            cw: fr?.width,
            ch: fr?.height,
          };
        });
        if (imgs.length !== 3) {
          state1Defects.push(`L-panel ${maskName} expected 3 inner-boundary tiles, got ${imgs.length}: ${JSON.stringify(dump)}`);
        }
        const isDispLayer = maskName === 'sdf_disp_map' || maskName === 'b_rim_lens_disp';
        if (isDispLayer) {
          const merge = lFilter.querySelector(`feMerge[result="${maskName}"]`);
          expect(merge, `L-panel ${maskName} feMerge`).not.toBeNull();
        } else {
          const merge = lFilter.querySelector(`feComposite[result="${maskName}"]`);
          expect(merge, `L-panel ${maskName} arithmetic merge`).not.toBeNull();
          expect(merge!.getAttribute('operator')).toBe('arithmetic');
          expect(merge!.getAttribute('k2')).toBe('1');
          expect(merge!.getAttribute('k3')).toBe('1');
        }

        // Zero outer-window-border alpha across all 4 outer window borders
        for (const [bx, by] of [
          [0.5, 500],
          [900, 0.5],
          [100, H - 0.5],
          [W - 0.5, 5],
        ]) {
          expect(
            sampleFeImagesAlpha(imgs, bx, by),
            `L-panel ${maskName} outer (${bx},${by}) === 0`
          ).toBe(0);
        }
      }
      // Verify active interior edges have exact 1:1 analytical rim & displacement tiles
      const lRimImgs = getMaskFeImages(lFilter, 'b_rim_mask');
      const lSbRim255 = sampleFeImagesAlpha(lRimImgs, 255.5, 500.5);
      const lSbRim256 = sampleFeImagesAlpha(lRimImgs, 256.5, 500.5);
      const lSbRimPeak = Math.max(lSbRim255, lSbRim256);
      const lTbRim44 = sampleFeImagesAlpha(lRimImgs, 900.5, 44.5);
      const lTbRim45 = sampleFeImagesAlpha(lRimImgs, 900.5, 45.5);
      const lTbRimPeak = Math.max(lTbRim44, lTbRim45);
      const lSbDisp = sampleFeImagesAlpha(getMaskFeImages(lFilter, 'sdf_disp_map'), 256.5, 500.5);
      const lTbDisp = sampleFeImagesAlpha(getMaskFeImages(lFilter, 'sdf_disp_map'), 900.5, 45.5);
      if (lSbRimPeak < 110) state1Defects.push(`L-panel sidebar right peak=${lSbRimPeak} < 110`);
      if (lTbRimPeak < 152) state1Defects.push(`L-panel titlebar bottom peak=${lTbRimPeak} < 152`);
      if (lSbDisp !== 255) state1Defects.push(`L-panel sidebar right (256,500) sdf_disp_map=${lSbDisp} !== 255`);
      if (lTbDisp !== 255) state1Defects.push(`L-panel titlebar bottom (900,45) sdf_disp_map=${lTbDisp} !== 255`);

      // Displacement & rim-lensing tiles also have 0 alpha on outer borders
      const lTaps = Array.from(
        lFilter.querySelectorAll('feImage[result^="sdf_disp_map_t"], feImage[result^="b_rim_lens_disp_t"]')
      );
      expect(lTaps.length).toBeGreaterThan(0);
      for (const [bx, by] of [
        [0.5, 500],
        [900, 0.5],
        [100, H - 0.5],
        [W - 0.5, 5],
      ]) {
        expect(sampleFeImagesAlpha(lTaps, bx, by), `L-panel disp tiles outer (${bx},${by}) === 0`).toBe(0);
      }

      // === State 2: Sidebar collapses (width 0) -> topbar rect with openEdges { top, right, left } ===
      dom.sheet.setAttribute('data-sidebar-closed', '');
      mockRect(dom.sheet, { top: 0, left: 0, width: W, height: H });
      mockRect(dom.header, { top: 0, left: 0, width: W, height: TB });
      mockRect(dom.mainBody, { top: TB, left: 0, width: W, height: H - TB });
      window.dispatchEvent(new Event('resize'));
      raf!.flushAll();

      expect(regionA!.style.width).toBe(`${W}px`);
      expect(regionA!.style.height).toBe(`${TB}px`);
      expect(regionAShapeUpdates.at(-1)).toEqual({
        kind: 'rect',
        openEdges: { top: true, right: true, left: true },
      });

      const topbarFilter = readFilterFor(regionA!);
      const tbRimImgs = getMaskFeImages(topbarFilter, 'b_rim_mask');
      const tbSpecImgs = getMaskFeImages(topbarFilter, 'b_spec_mask');
      const tbDispImgs = getMaskFeImages(topbarFilter, 'sdf_disp_map');
      // Only bottom edge active; top, left, right outer borders strictly 0
      for (const [bx, by] of [
        [900, 0.5],
        [0.5, 5],
        [W - 0.5, 5],
      ]) {
        expect(sampleFeImagesAlpha(tbRimImgs, bx, by), `topbar rim outer (${bx},${by})`).toBe(0);
        expect(sampleFeImagesAlpha(tbSpecImgs, bx, by), `topbar spec outer (${bx},${by})`).toBe(0);
        expect(sampleFeImagesAlpha(tbDispImgs, bx, by), `topbar disp outer (${bx},${by})`).toBe(0);
      }
      const tbRimAt45 = sampleFeImagesAlpha(tbRimImgs, 900.5, 45.5);
      const tbRimAt44 = sampleFeImagesAlpha(tbRimImgs, 900.5, 44.5);
      const tbRimPeak = Math.max(tbRimAt44, tbRimAt45);
      if (tbRimPeak < 152) {
        state1Defects.push(`topbar bottom rim peak=${tbRimPeak} (y44.5=${tbRimAt44}, y45.5=${tbRimAt45}) < 152`);
      }
      // Bit-exact zero-jump parity between open L-panel titlebar bottom and collapsed topbar bottom
      expect(tbRimPeak, 'zero rim jump between open L-panel and collapsed topbar').toBe(lTbRimPeak);
      expect(sampleFeImagesAlpha(tbDispImgs, 900.5, 45.5)).toBe(255);

      // === State 3: Titlebar absent -> sidebar-only rect with openEdges { top, bottom, left } ===
      dom.sheet.removeAttribute('data-sidebar-closed');
      dom.header.remove();
      mockRect(dom.sidebarNav, { top: 0, left: 0, width: SB, height: H });
      mockRect(dom.sheet, { top: 0, left: SB, width: W - SB, height: H });
      mockRect(dom.mainBody, { top: 0, left: SB, width: W - SB, height: H });
      window.dispatchEvent(new Event('resize'));
      raf!.flushAll();

      expect(regionA!.style.width).toBe(`${SB}px`);
      expect(regionA!.style.height).toBe(`${H}px`);
      expect(regionAShapeUpdates.at(-1)).toEqual({
        kind: 'rect',
        openEdges: { top: true, bottom: true, left: true },
      });

      const sbFilter = readFilterFor(regionA!);
      const sbRimImgs = getMaskFeImages(sbFilter, 'b_rim_mask');
      const sbSpecImgs = getMaskFeImages(sbFilter, 'b_spec_mask');
      const sbDispImgs = getMaskFeImages(sbFilter, 'sdf_disp_map');
      // Only right edge active; top, bottom, left outer borders strictly 0
      for (const [bx, by] of [
        [0.5, 500],
        [100, 0.5],
        [100, H - 0.5],
      ]) {
        expect(sampleFeImagesAlpha(sbRimImgs, bx, by), `sidebar-only rim outer (${bx},${by})`).toBe(0);
        expect(sampleFeImagesAlpha(sbSpecImgs, bx, by), `sidebar-only spec outer (${bx},${by})`).toBe(0);
        expect(sampleFeImagesAlpha(sbDispImgs, bx, by), `sidebar-only disp outer (${bx},${by})`).toBe(0);
      }
      const sbRimAt256 = sampleFeImagesAlpha(sbRimImgs, 256.5, 500.5);
      const sbRimAt255 = sampleFeImagesAlpha(sbRimImgs, 255.5, 500.5);
      const sbRimPeak = Math.max(sbRimAt255, sbRimAt256);
      if (sbRimPeak < 110) {
        state1Defects.push(`sidebar-only right rim peak=${sbRimPeak} (x255.5=${sbRimAt255}, x256.5=${sbRimAt256}) < 110`);
      }
      // Bit-exact zero-jump parity between open L-panel sidebar right and sidebar-only right
      expect(sbRimPeak, 'zero rim jump between open L-panel and sidebar-only').toBe(lSbRimPeak);
      expect(sampleFeImagesAlpha(sbDispImgs, 256.5, 500.5)).toBe(255);

      // === State 4: Zero-residue teardown & zero getImageData calls ===
      ac.abort();
      expect(document.getElementById(REGION_A_GLASS_ID)).toBeNull();
      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
      expect(document.querySelectorAll('filter')).toHaveLength(0);
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
      expect(getImageDataCalls).toBe(0);

      // Surface any State 1 L-panel inner-boundary tile/pixel defects
      expect(state1Defects, 'Plane 1 Region A L-panel must have zero inner-boundary defects').toEqual([]);
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      HTMLCanvasElement.prototype.toDataURL = origToDataURL;
    }
  });

  it('13. mounts Under-Content Native-Stacking Point Light across Plane 1 root-underlay & ALL Plane 2 leaf-plate local-underlay targets with ZERO top-level overlay canvases, strict anti-nesting, and zero-residue teardown', async () => {
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
    const glByCanvas = new WeakMap<HTMLCanvasElement, WebGL2RenderingContext>();
    const ctx2dByCanvas = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();
    const webgl2Canvases: HTMLCanvasElement[] = [];
    const draws: Array<{ canvas: HTMLCanvasElement; renderRole: number; quadPad: number }> = [];
    let getImageDataCalls = 0;
    let dataUrlSeq = 0;

    const makeGrad = () => ({ addColorStop: vi.fn() });
    HTMLCanvasElement.prototype.getContext = vi.fn(function (
      this: HTMLCanvasElement,
      type: string
    ) {
      const canvas = this;
      if (type === 'webgl2') {
        if (ctx2dByCanvas.has(canvas)) return null;
        const existing = glByCanvas.get(canvas);
        if (existing) return existing;

        let currentRenderRole = 0;
        let currentQuadPad = 0;
        let nextUniformId = 1;
        const uniformNames = new Map<object, string>();
        const gl = {
          canvas,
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
          getUniformLocation: vi.fn((_p: WebGLProgram, name: string) => {
            const tok = { id: nextUniformId++, name };
            uniformNames.set(tok, name);
            return tok as unknown as WebGLUniformLocation;
          }),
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
          uniform1i: vi.fn((loc: WebGLUniformLocation | null, v: number) => {
            if (loc && uniformNames.get(loc) === 'uRenderRole') currentRenderRole = v;
          }),
          uniform1f: vi.fn((loc: WebGLUniformLocation | null, v: number) => {
            if (loc && uniformNames.get(loc) === 'uQuadPad') currentQuadPad = v;
          }),
          uniform2f: vi.fn(),
          uniform4f: vi.fn(),
          uniform4fv: vi.fn(),
          uniform1fv: vi.fn(),
          drawArrays: vi.fn(() => {
            draws.push({ canvas, renderRole: currentRenderRole, quadPad: currentQuadPad });
          }),
          getExtension: vi.fn(() => ({ loseContext: vi.fn() })),
        } as unknown as WebGL2RenderingContext;
        glByCanvas.set(canvas, gl);
        webgl2Canvases.push(canvas);
        return gl;
      }
      if (type === '2d') {
        if (glByCanvas.has(canvas)) return null;
        const existing = ctx2dByCanvas.get(canvas);
        if (existing) return existing;
        const ctx2d = {
          canvas,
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
            getImageDataCalls += 1;
            throw new Error('getImageData is strictly forbidden on renderer main thread');
          }),
        } as unknown as CanvasRenderingContext2D;
        ctx2dByCanvas.set(canvas, ctx2d);
        return ctx2d;
      }
      return null;
    }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

    HTMLCanvasElement.prototype.toDataURL = vi.fn(() => {
      dataUrlSeq += 1;
      return `data:image/png;base64,${btoa(`to-underlay-${dataUrlSeq}`)}`;
    }) as unknown as typeof HTMLCanvasElement.prototype.toDataURL;

    try {
      // Build realistic primary workbench DOM inside #root so Plane 1 root-underlay sits strictly before #root
      const dom = mountAntigravityWorkbenchDom();
      const rootEl = document.createElement('div');
      rootEl.id = 'root';
      dom.shell.remove();
      rootEl.appendChild(dom.shell);
      document.body.appendChild(rootEl);

      // Give every Plane 2 host realistic text/content children so we can verify strict child order:
      // [data-apogee-glass-plate="1"] (z=-2) -> canvas.sg-point-light-local (z=-1) -> hostContent
      const bubbleText = document.createElement('p');
      bubbleText.textContent = 'User message text';
      dom.bubble.appendChild(bubbleText);

      const composerInput = document.createElement('textarea');
      dom.composerCard.appendChild(composerInput);

      // New Conversation Context Pill
      const a3Wrapper = document.createElement('div');
      a3Wrapper.style.gridTemplateRows = '1fr';
      const a3Inner = document.createElement('div');
      const contextBar = document.createElement('div');
      contextBar.setAttribute('data-testid', 'input-box-bottom-toolbar');
      const contextLabel = document.createElement('span');
      contextLabel.textContent = 'Workspace pill';
      contextBar.appendChild(contextLabel);
      mockRect(a3Wrapper, { top: 830, left: 480, width: 240, height: 32 });
      mockRect(contextBar, { top: 830, left: 480, width: 240, height: 32 });
      a3Inner.appendChild(contextBar);
      a3Wrapper.appendChild(a3Inner);
      dom.composerOuter.insertBefore(a3Wrapper, dom.composerCard);

      // Overview Panel (`single` initially, with inner card for `cards` switch)
      const overviewHost = document.createElement('div');
      overviewHost.setAttribute('data-testid', 'overview-panel-host-sibling');
      overviewHost.style.borderRadius = '12px';
      mockRect(overviewHost, { top: 58, left: 1571, width: 320, height: 391 });
      const overviewPanel = document.createElement('div');
      overviewPanel.setAttribute('data-testid', 'overview-panel');
      overviewPanel.setAttribute('data-layout', 'single');
      const overviewCard = document.createElement('div');
      overviewCard.setAttribute('data-testid', 'overview-panel-overview-card');
      overviewCard.style.borderRadius = '16px';
      const overviewCardTitle = document.createElement('h4');
      overviewCardTitle.textContent = 'Card title';
      overviewCard.appendChild(overviewCardTitle);
      mockRect(overviewCard, { top: 70, left: 1580, width: 300, height: 120 });
      // Trap: popover nested inside overview host -> MUST be refused by anti-nesting!
      const trappedPopoverInOverview = document.createElement('div');
      trappedPopoverInOverview.setAttribute('data-popover-popup', '');
      trappedPopoverInOverview.setAttribute('data-open', '');
      mockRect(trappedPopoverInOverview, { top: 200, left: 1580, width: 180, height: 60 });
      overviewPanel.append(overviewCard, trappedPopoverInOverview);
      overviewHost.appendChild(overviewPanel);
      rootEl.appendChild(overviewHost);

      // Traps on non-menu/popover leaf-plate hosts: nested bubble inside bubble + menu inside composer -> MUST be refused!
      const nestedBubble = document.createElement('div');
      nestedBubble.setAttribute('data-testid', 'user-message-bubble');
      mockRect(nestedBubble, { top: 190, left: 530, width: 200, height: 32 });
      dom.bubble.appendChild(nestedBubble);

      const trappedMenuInComposer = document.createElement('div');
      trappedMenuInComposer.setAttribute('role', 'menu');
      trappedMenuInComposer.className = 'agy-overlay';
      mockRect(trappedMenuInComposer, { top: 890, left: 500, width: 160, height: 40 });
      dom.composerCard.appendChild(trappedMenuInComposer);

      // Base UI Portal with explicit numeric z-index: 6000 Model Picker + DOM-child Thinking effort + Level-3 submenu + Popover
      const portal = document.createElement('div');
      portal.setAttribute('data-base-ui-portal', '');

      const modelMenu = document.createElement('div');
      modelMenu.setAttribute('role', 'menu');
      modelMenu.setAttribute('data-open', '');
      modelMenu.className = 'agy-overlay';
      modelMenu.style.position = 'fixed';
      modelMenu.style.zIndex = '6000';
      modelMenu.style.borderRadius = '10px';
      const modelList = document.createElement('ul');
      modelMenu.appendChild(modelList);
      mockRect(modelMenu, { top: 420, left: 450, width: 320, height: 280 });

      const effortSubmenu = document.createElement('div');
      effortSubmenu.setAttribute('role', 'menu');
      effortSubmenu.setAttribute('data-open', '');
      effortSubmenu.className = 'agy-overlay';
      effortSubmenu.style.position = 'fixed';
      effortSubmenu.style.zIndex = '6001';
      effortSubmenu.style.borderRadius = '10px';
      const effortItems = document.createElement('ul');
      effortSubmenu.appendChild(effortItems);
      mockRect(effortSubmenu, { top: 440, left: 774, width: 180, height: 140 });

      const popover = document.createElement('div');
      popover.setAttribute('data-popover-popup', '');
      popover.setAttribute('data-open', '');
      popover.style.position = 'fixed';
      popover.style.zIndex = '6000';
      popover.style.borderRadius = '8px';
      const popoverBody = document.createElement('div');
      popoverBody.textContent = 'Context Viewer';
      popover.appendChild(popoverBody);
      mockRect(popover, { top: 500, left: 1020, width: 300, height: 180 });

      modelMenu.appendChild(effortSubmenu);
      portal.append(modelMenu, popover);
      document.body.appendChild(portal);

      // Spy on attachSurface & ensure #apogee-region-a-glass reports its styled rect in happy-dom
      const origAttach = SoftGlassEngine.prototype.attachSurface;
      const attachSpy = vi
        .spyOn(SoftGlassEngine.prototype, 'attachSurface')
        .mockImplementation(function (this: SoftGlassEngine, el, opts) {
          if (el.id === REGION_A_GLASS_ID) {
            Object.defineProperty(el, 'getBoundingClientRect', {
              configurable: true,
              value: () => {
                const w = Number.parseFloat(el.style.width) || 0;
                const h = Number.parseFloat(el.style.height) || 0;
                return {
                  top: 0, left: 0, width: w, height: h, right: w, bottom: h, x: 0, y: 0,
                  toJSON: () => ({ top: 0, left: 0, width: w, height: h }),
                };
              },
            });
          }
          return origAttach.call(this, el, opts);
        });

      const cfg = makeDefaultConfig({
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg });
      const wpAc = trackAc();
      const themeAc = trackAc();

      wallpaperPlugin.mount(h.ctx, wpAc.signal);
      themeOpticsPlugin.mount(h.ctx, themeAc.signal);
      raf!.flushAll();

      // 1. Verify attachSurface pointLightLayer contract across Plane 1 & ALL Plane 2 targets
      const regionACall = attachSpy.mock.calls.find(([el]) => el.id === REGION_A_GLASS_ID);
      expect(regionACall, '#apogee-region-a-glass must be attached').toBeDefined();
      expect(regionACall![1]?.pointLightLayer).toBe('root-underlay');

      const plane2Hosts = [
        { name: 'composer', el: dom.composerCard, content: composerInput, autoZ: true, cx: 600, cy: 900 },
        { name: 'composer-context-bar', el: contextBar, content: contextLabel, autoZ: true, cx: 560, cy: 845 },
        { name: 'user-bubble', el: dom.bubble, content: bubbleText, autoZ: true, cx: 600, cy: 210 },
        { name: 'overview-single', el: overviewHost, content: overviewPanel, autoZ: true, cx: 1650, cy: 200 },
        { name: 'menu-parent', el: modelMenu, content: modelList, autoZ: false, cx: 550, cy: 520 },
        { name: 'menu-submenu', el: effortSubmenu, content: effortItems, autoZ: false, cx: 840, cy: 500 },
        { name: 'popover', el: popover, content: popoverBody, autoZ: false, cx: 1120, cy: 560 },
      ];

      for (const target of plane2Hosts) {
        expect(target.el.getAttribute('data-apogee-glass-host'), `${target.name} leaf-plate host`).toBe('leaf-plate');
        expect(target.el.getAttribute('data-apogee-glass-attached'), `${target.name} host never directly attached`).toBeNull();
        const plate = target.el.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
        expect(plate, `${target.name} missing leaf plate`).not.toBeNull();
        expect(plate!.getAttribute('data-apogee-glass-attached')).toBe('1');
        expect(target.el.firstElementChild, `${target.name} plate must be first child`).toBe(plate);

        if (target.autoZ) {
          expect(target.el.getAttribute('data-apogee-leaf-host-auto-z'), `${target.name} auto z-index`).toBe('1');
          expect(target.el.getAttribute('data-apogee-leaf-host-static'), `${target.name} static position`).toBe('1');
        } else {
          expect(target.el.getAttribute('data-apogee-leaf-host-auto-z'), `${target.name} preserves explicit numeric z-index`).toBeNull();
          expect(target.el.getAttribute('data-apogee-leaf-host-static'), `${target.name} preserves position: fixed`).toBeNull();
        }

        const call = attachSpy.mock.calls.find(([el]) => el === plate);
        expect(call, `${target.name} attachSurface call`).toBeDefined();
        expect(call![1]?.pointLightLayer, `${target.name} pointLightLayer`).toBe('local-underlay');
      }

      // 2. Verify anti-nesting: non-menu/popover leaf-plate hosts strictly refuse nested glass, while DOM-child submenu is permitted
      for (const [label, trapped] of [
        ['nestedBubble', nestedBubble],
        ['trappedMenuInComposer', trappedMenuInComposer],
        ['trappedPopoverInOverview', trappedPopoverInOverview],
        ['overviewCard in single mode', overviewCard],
      ] as const) {
        expect(trapped.getAttribute('data-apogee-glass-host'), `${label} must be refused`).toBeNull();
        expect(trapped.getAttribute('data-apogee-glass-attached'), `${label} must be refused`).toBeNull();
        expect(trapped.querySelector('[data-apogee-glass-plate="1"]'), `${label} must have no plate`).toBeNull();
      }

      // 3. Sweep cursor across Plane 1 & ALL Plane 2 targets using shared engine
      const engine = getSharedSoftGlassEngine(document);
      try {
        for (const pt of [
          [260, 46],
          [600, 210],
          [600, 880],
          [600, 520],
          [1120, 560],
          [1650, 200],
        ] as const) {
          engine.setPointLightCursor(pt[0], pt[1], true, true);
        }

        // ZERO top-level overlay canvases (z-index 2147483009/2147483010) on document.body!
        expect(document.body.querySelectorAll('.sg-point-light-overlay, .sg-point-light-dodge')).toHaveLength(0);
        for (const c of Array.from(document.querySelectorAll<HTMLCanvasElement>('canvas'))) {
          expect(Number(c.style.zIndex)).toBeLessThan(2147483009);
        }

        // Exact Plane 0 -> Plane 1 -> single-pass root-underlay (uRenderRole=3, normal) -> #root stacking order!
        const stage = document.getElementById(STAGE_ID)!;
        const regionA = document.getElementById(REGION_A_GLASS_ID)!;
        expect(document.querySelectorAll('canvas.sg-point-light-root-dodge')).toHaveLength(0);
        const rootOverlay = document.querySelector<HTMLCanvasElement>('canvas.sg-point-light-root-overlay');
        expect(rootOverlay).not.toBeNull();
        expect(stage.nextElementSibling).toBe(regionA);
        expect(regionA.nextElementSibling).toBe(rootOverlay);
        expect(rootOverlay!.nextElementSibling).toBe(rootEl);
        expect(rootOverlay!.style.zIndex).toBe('-1');
        expect(['', 'normal']).toContain(rootOverlay!.style.mixBlendMode);

        // Exactly 2 PointLight WebGL2 contexts (1 single-pass root-underlay + 1 shared detached offscreen local-underlay)
        // plus at most 1 Plane-0 AuroraRipple WebGL2 context (excluding any probe-rejected Tier-1 canvas when FBOs are unmocked).
        const pointLightWebgl2 = webgl2Canvases.filter(
          (c) =>
            c.getAttribute('data-apogee-stage-kind') !== 'aurora-ripple' &&
            c.id !== 'apogee-gpu-glass-canvas'
        );
        expect(pointLightWebgl2).toHaveLength(2);
        const offscreenLocalGl = pointLightWebgl2.find((c) => !c.isConnected);
        expect(offscreenLocalGl).toBeDefined();

        // Every Plane 2 target has its local-underlay canvas strictly between its plate (z=-2) and host content!
        for (const target of plane2Hosts) {
          const plate = target.el.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]')!;
          const localCanvas = plate.nextElementSibling as HTMLCanvasElement | null;
          expect(localCanvas, `${target.name} missing sg-point-light-local sibling`).not.toBeNull();
          expect(localCanvas!.tagName).toBe('CANVAS');
          expect(localCanvas!.classList.contains('sg-point-light-local')).toBe(true);
          expect(localCanvas!.getAttribute('data-apogee-owned')).toBe('1');
          expect(localCanvas!.getAttribute('data-apogee-glass-light')).toBe('1');
          expect(localCanvas!.style.zIndex).toBe('-1');
          expect(['', 'normal']).toContain(localCanvas!.style.mixBlendMode);
          // Host content MUST follow localCanvas in DOM order (plate -> localCanvas -> host content)
          const children = Array.from(target.el.children);
          expect(children.indexOf(plate)).toBe(0);
          expect(children.indexOf(localCanvas!)).toBe(1);
          expect(children.indexOf(target.content)).toBeGreaterThan(1);
        }

        // 4. Verify theme.css & LightningCSS minified rules for leaf-plate hosts (isolation: auto, overflow: visible, auto-z, static, plate z-index: -2)
        const minified = new TextDecoder().decode(
          lightningTransform({
            filename: 'theme.css',
            code: Buffer.from(REAL_THEME_CSS, 'utf8'),
            minify: true,
          }).code
        );
        const leafHostRule = minified.match(/\[data-apogee-glass-host=leaf-plate\]\{[^}]+\}/)?.[0];
        expect(leafHostRule).toBeDefined();
        expect(leafHostRule!).toContain('isolation:auto!important');
        expect(leafHostRule!).toContain('overflow:visible!important');
        expect(leafHostRule!).toContain('backdrop-filter:none!important');
        expect(minified).toMatch(/\[data-apogee-glass-host=leaf-plate\]\[data-apogee-leaf-host-static="1"\]\{position:relative!important\}/);
        expect(minified).toMatch(/\[data-apogee-glass-host=leaf-plate\]\[data-apogee-leaf-host-auto-z="1"\]\{z-index:0!important\}/);
        expect(minified).toMatch(/\[data-apogee-glass-plate="1"\]\{[^}]*z-index:-2/);

        // 5. Dynamic Overview switch `single` -> `cards`: outer host cleans up plate + local canvas + auto-z; inner card attaches via leaf-plate + local-underlay
        overviewPanel.setAttribute('data-layout', 'cards');
        window.dispatchEvent(new Event('resize'));
        raf!.flushAll();
        engine.setPointLightCursor(1650, 120, true, true);

        expect(overviewHost.getAttribute('data-apogee-glass-host')).toBeNull();
        expect(overviewHost.getAttribute('data-apogee-leaf-host-auto-z')).toBeNull();
        expect(overviewHost.querySelector(':scope > [data-apogee-glass-plate="1"]')).toBeNull();
        expect(overviewHost.querySelector(':scope > .sg-point-light-local')).toBeNull();

        expect(overviewCard.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        expect(overviewCard.getAttribute('data-apogee-leaf-host-auto-z')).toBe('1');
        const cardPlate = overviewCard.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]')!;
        expect(cardPlate).not.toBeNull();
        const cardLocal = cardPlate.nextElementSibling as HTMLCanvasElement | null;
        expect(cardLocal?.classList.contains('sg-point-light-local')).toBe(true);
        expect(cardLocal?.nextElementSibling).toBe(overviewCardTitle);

        // 6. Closing DOM-child submenu removes its plate, host attrs & local canvas while keeping parent menu intact
        effortSubmenu.removeAttribute('data-open');
        effortSubmenu.setAttribute('data-closed', '');
        await Promise.resolve();
        await new Promise((r) => setTimeout(r, 0));
        raf!.flushAll();
        expect(effortSubmenu.querySelector('[data-apogee-glass-plate="1"]')).toBeNull();
        expect(effortSubmenu.querySelector('.sg-point-light-local')).toBeNull();
        expect(effortSubmenu.getAttribute('data-apogee-glass-host')).toBeNull();
        expect(modelMenu.querySelector(':scope > [data-apogee-glass-plate="1"]')).not.toBeNull();

        // 7. Disabling stage via onConfig tears down ALL plates, auto-z, root-underlay & local-underlay cleanly
        const disabledCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } });
        h.setConfig(disabledCfg);
        themeOpticsPlugin.onConfig?.(disabledCfg);
        raf!.flushAll();
        expect(document.querySelectorAll('[data-apogee-leaf-host-auto-z]')).toHaveLength(0);
        expect(document.querySelectorAll('[data-apogee-leaf-host-static]')).toHaveLength(0);
        expect(document.querySelectorAll('[data-apogee-glass-host]')).toHaveLength(0);
        expect(document.querySelectorAll('[data-apogee-glass-plate]')).toHaveLength(0);
        expect(document.querySelectorAll('.sg-point-light-local')).toHaveLength(0);
        expect(document.querySelectorAll('.sg-point-light-root-dodge, .sg-point-light-root-overlay')).toHaveLength(0);
        expect(document.querySelectorAll('.sg-point-light-dodge, .sg-point-light-overlay')).toHaveLength(0);

        // Re-enable stage, re-light, then full abort() -> zero-residue teardown!
        h.setConfig(cfg);
        themeOpticsPlugin.onConfig?.(cfg);
        raf!.flushAll();
        engine.setPointLightCursor(600, 880, true, true);
        expect(document.querySelectorAll('.sg-point-light-root-dodge')).toHaveLength(0);
        expect(document.querySelectorAll('.sg-point-light-root-overlay')).toHaveLength(1);
        expect(document.querySelectorAll('.sg-point-light-local').length).toBeGreaterThanOrEqual(1);
      } finally {
        releaseSharedSoftGlassEngine(document);
      }

      themeAc.abort();
      wpAc.abort();

      expect(getSharedSoftGlassRefCount(document)).toBe(0);
      expect(document.querySelectorAll('[data-apogee-leaf-host-auto-z]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-leaf-host-static]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-glass-host]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-glass-plate]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-glass-attached]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-glass-role]')).toHaveLength(0);
      expect(document.querySelectorAll('.sg-point-light-local')).toHaveLength(0);
      expect(document.querySelectorAll('.sg-point-light-root-dodge, .sg-point-light-root-overlay')).toHaveLength(0);
      expect(document.querySelectorAll('.sg-point-light-dodge, .sg-point-light-overlay')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
      expect(document.querySelectorAll('canvas')).toHaveLength(0);
      expect(getImageDataCalls).toBe(0);
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      HTMLCanvasElement.prototype.toDataURL = origToDataURL;
    }
  });

  it('14. preserves Plane 1 root-underlay sibling order under reverse plugin mount order (theme-optics before wallpaper) & sidebar collapse, and handles position:relative/z-index:auto vs explicit z-index:0 leaf-plate hosts', () => {
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
    const glByCanvas = new WeakMap<HTMLCanvasElement, WebGL2RenderingContext>();
    const ctx2dByCanvas = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();
    let getImageDataCalls = 0;

    HTMLCanvasElement.prototype.getContext = vi.fn(function (this: HTMLCanvasElement, type: string) {
      const canvas = this;
      if (type === 'webgl2') {
        if (ctx2dByCanvas.has(canvas)) return null;
        const existing = glByCanvas.get(canvas);
        if (existing) return existing;
        const gl = {
          canvas,
          VERTEX_SHADER: 0x8b31, FRAGMENT_SHADER: 0x8b30, COMPILE_STATUS: 0x8b81, LINK_STATUS: 0x8b82,
          ARRAY_BUFFER: 0x8892, STATIC_DRAW: 0x88e4, FLOAT: 0x1406, TEXTURE_2D: 0x0de1,
          TEXTURE_MIN_FILTER: 0x2801, TEXTURE_MAG_FILTER: 0x2800, TEXTURE_WRAP_S: 0x2802, TEXTURE_WRAP_T: 0x2803,
          LINEAR: 0x2601, REPEAT: 0x2901, CLAMP_TO_EDGE: 0x812f, UNPACK_ALIGNMENT: 0x0cf5,
          RGBA: 0x1908, UNSIGNED_BYTE: 0x1401, TEXTURE0: 0x84c0, TEXTURE1: 0x84c1,
          SCISSOR_TEST: 0x0c11, COLOR_BUFFER_BIT: 0x4000, BLEND: 0x0be2, ZERO: 0, ONE: 1,
          ONE_MINUS_SRC_ALPHA: 0x0303, TRIANGLES: 0x0004, MAX_TEXTURE_SIZE: 0x0d33,
          createShader: vi.fn(() => ({} as WebGLShader)), shaderSource: vi.fn(), compileShader: vi.fn(),
          getShaderParameter: vi.fn(() => true), deleteShader: vi.fn(),
          createProgram: vi.fn(() => ({} as WebGLProgram)), attachShader: vi.fn(), linkProgram: vi.fn(),
          getProgramParameter: vi.fn(() => true), deleteProgram: vi.fn(),
          createVertexArray: vi.fn(() => ({} as WebGLVertexArrayObject)), bindVertexArray: vi.fn(), deleteVertexArray: vi.fn(),
          createBuffer: vi.fn(() => ({} as WebGLBuffer)), bindBuffer: vi.fn(), bufferData: vi.fn(), deleteBuffer: vi.fn(),
          getAttribLocation: vi.fn(() => 0), enableVertexAttribArray: vi.fn(), vertexAttribPointer: vi.fn(),
          createTexture: vi.fn(() => ({} as WebGLTexture)), bindTexture: vi.fn(), texParameteri: vi.fn(),
          texImage2D: vi.fn(), deleteTexture: vi.fn(), pixelStorei: vi.fn(), activeTexture: vi.fn(),
          getUniformLocation: vi.fn(() => ({} as WebGLUniformLocation)), useProgram: vi.fn(),
          enable: vi.fn(), disable: vi.fn(), viewport: vi.fn(), scissor: vi.fn(), clearColor: vi.fn(),
          clear: vi.fn(), blendFunc: vi.fn(), blendFuncSeparate: vi.fn(),
          getParameter: vi.fn((p: number) => (p === 0x0d33 ? 4096 : 16)),
          uniform1i: vi.fn(), uniform1f: vi.fn(), uniform2f: vi.fn(), uniform4f: vi.fn(),
          uniform4fv: vi.fn(), uniform1fv: vi.fn(), drawArrays: vi.fn(),
          getExtension: vi.fn(() => ({ loseContext: vi.fn() })),
        } as unknown as WebGL2RenderingContext;
        glByCanvas.set(canvas, gl);
        return gl;
      }
      if (type === '2d') {
        if (glByCanvas.has(canvas)) return null;
        const existing = ctx2dByCanvas.get(canvas);
        if (existing) return existing;
        const makeGrad = () => ({ addColorStop: vi.fn() });
        const ctx2d = {
          canvas, globalAlpha: 1, globalCompositeOperation: 'source-over', fillStyle: '',
          save: vi.fn(), restore: vi.fn(), clearRect: vi.fn(), fillRect: vi.fn(), fillText: vi.fn(),
          drawImage: vi.fn(), createLinearGradient: vi.fn(makeGrad), createRadialGradient: vi.fn(makeGrad),
          createImageData: vi.fn((w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(Math.max(0, w) * Math.max(0, h) * 4) })),
          putImageData: vi.fn(),
          getImageData: vi.fn(() => {
            getImageDataCalls += 1;
            throw new Error('getImageData forbidden');
          }),
        } as unknown as CanvasRenderingContext2D;
        ctx2dByCanvas.set(canvas, ctx2d);
        return ctx2d;
      }
      return null;
    }) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.toDataURL = vi.fn(() => 'data:image/png;base64,AA==');

    try {
      const dom = mountAntigravityWorkbenchDom();
      const rootEl = document.createElement('div');
      rootEl.id = 'root';
      dom.shell.remove();
      rootEl.appendChild(dom.shell);
      document.body.appendChild(rootEl);

      // Host with position: relative + z-index: auto (must stamp auto-z="1", NOT static="1")
      dom.composerCard.style.position = 'relative';
      dom.composerCard.style.zIndex = 'auto';

      // Host with position: relative + explicit numeric z-index: 0 (must stamp NEITHER static nor auto-z)
      dom.bubble.style.position = 'relative';
      dom.bubble.style.zIndex = '0';

      // Nested user-message-bubble inside composerCard -> strictly refused by anti-nesting!
      const bubbleInComposer = document.createElement('div');
      bubbleInComposer.setAttribute('data-testid', 'user-message-bubble');
      mockRect(bubbleInComposer, { top: 890, left: 500, width: 160, height: 32 });
      dom.composerCard.appendChild(bubbleInComposer);

      const origAttach = SoftGlassEngine.prototype.attachSurface;
      vi.spyOn(SoftGlassEngine.prototype, 'attachSurface').mockImplementation(function (this: SoftGlassEngine, el, opts) {
        if (el.id === REGION_A_GLASS_ID) {
          Object.defineProperty(el, 'getBoundingClientRect', {
            configurable: true,
            value: () => {
              const w = Number.parseFloat(el.style.width) || 0;
              const h = Number.parseFloat(el.style.height) || 0;
              return { top: 0, left: 0, width: w, height: h, right: w, bottom: h, x: 0, y: 0, toJSON: () => ({ top: 0, left: 0, width: w, height: h }) };
            },
          });
        }
        return origAttach.call(this, el, opts);
      });

      const cfg = makeDefaultConfig({
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg });
      const themeAc = trackAc();
      const wpAc = trackAc();

      // Reverse mount order: theme-optics mounts & renders BEFORE wallpaper mounts #apogee-bg-stage!
      themeOpticsPlugin.mount(h.ctx, themeAc.signal);
      raf!.flushAll();
      const engine = getSharedSoftGlassEngine(document);
      try {
        engine.setPointLightCursor(260, 46, true, true);

        // Now wallpaper mounts #apogee-bg-stage
        wallpaperPlugin.mount(h.ctx, wpAc.signal);
        raf!.flushAll();
        engine.setPointLightCursor(265, 48, true, true);

        const stage = document.getElementById(STAGE_ID)!;
        const regionA = document.getElementById(REGION_A_GLASS_ID)!;
        expect(document.querySelectorAll('.sg-point-light-root-dodge')).toHaveLength(0);
        const rootOverlay = document.querySelector<HTMLCanvasElement>('.sg-point-light-root-overlay')!;
        expect(stage).not.toBeNull();
        expect(regionA).not.toBeNull();
        expect(rootOverlay).not.toBeNull();
        expect(stage.nextElementSibling).toBe(regionA);
        expect(regionA.nextElementSibling).toBe(rootOverlay);
        expect(rootOverlay.nextElementSibling).toBe(rootEl);

        // Collapse sidebar -> Plane 1 switches to topbar rect while staying root-underlay strictly before #root
        dom.sheet.setAttribute('data-sidebar-closed', '');
        mockRect(dom.sheet, { top: 0, left: 0, width: 1911, height: 1002 });
        mockRect(dom.header, { top: 0, left: 0, width: 1911, height: 46 });
        window.dispatchEvent(new Event('resize'));
        raf!.flushAll();
        engine.setPointLightCursor(400, 30, true, true);

        expect(regionA.style.height).toBe('46px');
        expect(document.querySelectorAll('.sg-point-light-overlay, .sg-point-light-dodge, .sg-point-light-root-dodge')).toHaveLength(0);
        expect(regionA.nextElementSibling).toBe(rootOverlay);
        expect(rootOverlay.nextElementSibling).toBe(rootEl);

        // Position/z-index attribute precision
        expect(dom.composerCard.getAttribute('data-apogee-leaf-host-static')).toBeNull();
        expect(dom.composerCard.getAttribute('data-apogee-leaf-host-auto-z')).toBe('1');
        expect(dom.bubble.getAttribute('data-apogee-leaf-host-static')).toBeNull();
        expect(dom.bubble.getAttribute('data-apogee-leaf-host-auto-z')).toBeNull();

        // Nested bubble inside composerCard strictly refused
        expect(bubbleInComposer.getAttribute('data-apogee-glass-host')).toBeNull();
        expect(bubbleInComposer.querySelector('[data-apogee-glass-plate="1"]')).toBeNull();
      } finally {
        releaseSharedSoftGlassEngine(document);
      }

      themeAc.abort();
      wpAc.abort();
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
      expect(document.querySelectorAll('[data-apogee-leaf-host-auto-z], [data-apogee-glass-host], [data-apogee-glass-plate], .sg-point-light-local, .sg-point-light-root-dodge, .sg-point-light-root-overlay')).toHaveLength(0);
      expect(getImageDataCalls).toBe(0);
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      HTMLCanvasElement.prototype.toDataURL = origToDataURL;
    }
  });

  function installSvgCanvas2DMock() {
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
    let seq = 0;
    let getImageDataCalls = 0;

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
        putImageData: () => {},
        drawImage: () => {},
        clearRect: () => {},
        getImageData: () => {
          getImageDataCalls += 1;
          throw new Error('getImageData is strictly forbidden on renderer main thread');
        },
      } as unknown as CanvasRenderingContext2D;
    }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

    HTMLCanvasElement.prototype.toDataURL = vi.fn(() => {
      seq += 1;
      return `data:image/png;base64,${btoa(`popup-sdf-${seq}`)}`;
    }) as unknown as typeof HTMLCanvasElement.prototype.toDataURL;

    return {
      get getImageDataCalls() {
        return getImageDataCalls;
      },
      restore() {
        HTMLCanvasElement.prototype.getContext = origGetContext;
        HTMLCanvasElement.prototype.toDataURL = origToDataURL;
      },
    };
  }

  function dispatchTransitionEnd(target: EventTarget, propertyName: string, bubbles = true): void {
    const evt = new Event('transitionend', { bubbles });
    Object.defineProperty(evt, 'propertyName', { configurable: true, value: propertyName });
    target.dispatchEvent(evt);
  }

  async function flushMicrotasks(turns = 4): Promise<void> {
    for (let i = 0; i < turns; i += 1) {
      await Promise.resolve();
    }
  }

  function assertHasSvgBackdropFilter(plate: HTMLElement | null, label: string): void {
    expect(plate, `${label}: missing [data-apogee-glass-plate="1"]`).not.toBeNull();
    expect(plate!.getAttribute('data-apogee-glass-attached'), `${label}: glass-attached`).toBe('1');
    const bf = plate!.style.backdropFilter;
    const match = bf.match(/url\(["']?#([^"')]+)["']?\)/);
    expect(match, `${label}: expected SVG url(#...) backdropFilter, got "${bf}"`).not.toBeNull();
    expect(document.getElementById(match![1]), `${label}: missing <filter id="${match![1]}">`).not.toBeNull();
  }

  function assertZeroNestedSoftGlass(): void {
    const attached = Array.from(document.querySelectorAll<HTMLElement>('[data-apogee-glass-attached="1"]'));
    for (const el of attached) {
      let cur = el.parentElement;
      while (cur) {
        expect(
          cur.getAttribute('data-apogee-glass-attached'),
          `nested Soft Glass detected inside ${cur.tagName}`
        ).toBeNull();
        cur = cur.parentElement;
      }
    }
  }

  it('15. zero-frame synchronous microtask fast-path: attaches leaf-plate (SVG backdrop-filter) & popup fade host/starting phase BEFORE any rAF tick across Overview (single & cards), existing portal menu, newly mounted portal + submenu, and Context Viewer popover', async () => {
    const svgCanvasMock = installSvgCanvas2DMock();
    try {
      mountAntigravityWorkbenchDom();
      mockRect(document.body, { top: 0, left: 0, width: 1911, height: 1002 });

      // Existing portal mounted before theme-optics boots
      const existingPortal = document.createElement('div');
      existingPortal.setAttribute('data-base-ui-portal', '');
      document.body.appendChild(existingPortal);

      const cfg = makeDefaultConfig({
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(20);
      await flushMicrotasks();
      raf!.flushAll(20);
      expect(raf!.pendingCount()).toBe(0);

      // From this point on, NEVER flush requestAnimationFrame — verify 0-rAF synchronous microtask fast-path!

      // 1. Dynamically insert Overview Panel (`single`) with data-starting-style="" & opacity: 0
      const overviewSingleHost = document.createElement('div');
      overviewSingleHost.setAttribute('data-testid', 'overview-panel-host-sibling');
      overviewSingleHost.setAttribute('data-starting-style', '');
      overviewSingleHost.style.opacity = '0';
      overviewSingleHost.style.borderRadius = '12px';
      mockRect(overviewSingleHost, { top: 58, left: 1571, width: 320, height: 390 });
      const overviewSinglePanel = document.createElement('div');
      overviewSinglePanel.setAttribute('data-testid', 'overview-panel');
      overviewSinglePanel.setAttribute('data-layout', 'single');
      overviewSingleHost.appendChild(overviewSinglePanel);
      document.body.appendChild(overviewSingleHost);

      await flushMicrotasks();

      expect(overviewSingleHost.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      assertHasSvgBackdropFilter(
        overviewSingleHost.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]'),
        'overview-single'
      );
      expect(overviewSingleHost.getAttribute('data-apogee-popup-fade-host')).toBe('self');
      expect(overviewSingleHost.getAttribute('data-apogee-popup-timing')).toBe('overview');
      expect(overviewSingleHost.getAttribute('data-apogee-popup-phase')).toBe('starting');

      // 2. Dynamically insert Overview Panel (`cards`) with outer wrapper carrying data-starting-style="" & opacity: 0
      const overviewCardsHost = document.createElement('div');
      overviewCardsHost.setAttribute('data-testid', 'overview-panel-host-sibling');
      overviewCardsHost.setAttribute('data-starting-style', '');
      overviewCardsHost.style.opacity = '0';
      mockRect(overviewCardsHost, { top: 58, left: 1180, width: 340, height: 320 });
      const overviewCardsPanel = document.createElement('div');
      overviewCardsPanel.setAttribute('data-testid', 'overview-panel');
      overviewCardsPanel.setAttribute('data-layout', 'cards');
      const card1 = document.createElement('div');
      card1.setAttribute('data-testid', 'overview-panel-overview-card');
      card1.style.borderRadius = '16px';
      mockRect(card1, { top: 70, left: 1190, width: 300, height: 120 });
      const card2 = document.createElement('div');
      card2.setAttribute('data-testid', 'overview-panel-overview-card');
      card2.style.borderRadius = '16px';
      mockRect(card2, { top: 200, left: 1190, width: 300, height: 120 });
      overviewCardsPanel.append(card1, card2);
      overviewCardsHost.appendChild(overviewCardsPanel);
      document.body.appendChild(overviewCardsHost);

      await flushMicrotasks();

      expect(overviewCardsHost.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(overviewCardsHost.querySelector(':scope > [data-apogee-glass-plate="1"]')).toBeNull();
      expect(overviewCardsHost.getAttribute('data-apogee-popup-fade-host')).toBe('ancestor');
      expect(overviewCardsHost.getAttribute('data-apogee-popup-timing')).toBe('overview');
      expect(overviewCardsHost.getAttribute('data-apogee-popup-phase')).toBe('starting');
      for (const [label, c] of [
        ['overview-card-1', card1],
        ['overview-card-2', card2],
      ] as const) {
        expect(c.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        assertHasSvgBackdropFilter(
          c.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]'),
          label
        );
      }

      // 3. Model Picker menu inserted into an ALREADY-EXISTING [data-base-ui-portal]
      const existingPortalMenu = document.createElement('div');
      existingPortalMenu.setAttribute('role', 'menu');
      existingPortalMenu.setAttribute('data-open', '');
      existingPortalMenu.setAttribute('data-starting-style', '');
      existingPortalMenu.className = 'agy-overlay';
      existingPortalMenu.style.opacity = '0';
      existingPortalMenu.style.borderRadius = '10px';
      mockRect(existingPortalMenu, { top: 420, left: 450, width: 320, height: 280 });
      existingPortal.appendChild(existingPortalMenu);

      await flushMicrotasks();

      expect(existingPortalMenu.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      assertHasSvgBackdropFilter(
        existingPortalMenu.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]'),
        'existing-portal-menu'
      );
      expect(existingPortalMenu.getAttribute('data-apogee-popup-fade-host')).toBe('self');
      expect(existingPortalMenu.getAttribute('data-apogee-popup-timing')).toBe('overlay');
      expect(existingPortalMenu.getAttribute('data-apogee-popup-phase')).toBe('starting');

      // 4. Brand-new [data-base-ui-portal] inserted directly under document.body with Menu + DOM-child Submenu
      const newPortal = document.createElement('div');
      newPortal.setAttribute('data-base-ui-portal', '');
      const newPortalMenu = document.createElement('div');
      newPortalMenu.setAttribute('role', 'menu');
      newPortalMenu.setAttribute('data-open', '');
      newPortalMenu.setAttribute('data-starting-style', '');
      newPortalMenu.className = 'agy-overlay';
      newPortalMenu.style.opacity = '0';
      newPortalMenu.style.borderRadius = '10px';
      mockRect(newPortalMenu, { top: 320, left: 600, width: 280, height: 220 });

      const newPortalSubmenu = document.createElement('div');
      newPortalSubmenu.setAttribute('role', 'menu');
      newPortalSubmenu.setAttribute('data-open', '');
      newPortalSubmenu.setAttribute('data-starting-style', '');
      newPortalSubmenu.className = 'agy-overlay';
      newPortalSubmenu.style.opacity = '0';
      newPortalSubmenu.style.borderRadius = '10px';
      mockRect(newPortalSubmenu, { top: 340, left: 884, width: 180, height: 140 });
      newPortalMenu.appendChild(newPortalSubmenu);
      newPortal.appendChild(newPortalMenu);
      document.body.appendChild(newPortal);

      await flushMicrotasks();

      for (const [label, el] of [
        ['new-portal-menu', newPortalMenu],
        ['new-portal-submenu', newPortalSubmenu],
      ] as const) {
        expect(el.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        assertHasSvgBackdropFilter(
          el.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]'),
          label
        );
        expect(el.getAttribute('data-apogee-popup-fade-host')).toBe('self');
        expect(el.getAttribute('data-apogee-popup-timing')).toBe('overlay');
        expect(el.getAttribute('data-apogee-popup-phase')).toBe('starting');
      }

      // 5. Context Viewer popover dynamically inserted into DOM
      const contextPopover = document.createElement('div');
      contextPopover.setAttribute('data-popover-popup', '');
      contextPopover.setAttribute('data-open', '');
      contextPopover.setAttribute('data-starting-style', '');
      contextPopover.style.opacity = '0';
      contextPopover.style.borderRadius = '8px';
      mockRect(contextPopover, { top: 520, left: 980, width: 300, height: 180 });
      existingPortal.appendChild(contextPopover);

      await flushMicrotasks();

      expect(contextPopover.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      assertHasSvgBackdropFilter(
        contextPopover.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]'),
        'context-popover'
      );
      expect(contextPopover.getAttribute('data-apogee-popup-fade-host')).toBe('self');
      expect(contextPopover.getAttribute('data-apogee-popup-timing')).toBe('overlay');
      expect(contextPopover.getAttribute('data-apogee-popup-phase')).toBe('starting');

      assertZeroNestedSoftGlass();
      expect(svgCanvasMock.getImageDataCalls).toBe(0);
    } finally {
      svgCanvasMock.restore();
    }
  });

  it('16. Backdrop-Root-free fade CSS invariants (raw & LightningCSS minified): zero @keyframes/@property/raw host selectors, locks fade host opacity:1 & will-change:auto, and forwards 400ms/150ms transitions onto non-nested direct children only', () => {
    const css = stripCssComments(REAL_THEME_CSS);
    expect(css).not.toMatch(/@keyframes\b/i);
    expect(css).not.toMatch(/@property\b/i);
    expect(css).not.toMatch(/data-testid\s*=/i);
    expect(css).not.toMatch(/(?:^|[^\w-])\.agy-/);

    const minified = new TextDecoder().decode(
      lightningTransform({
        filename: 'theme.css',
        code: Buffer.from(REAL_THEME_CSS, 'utf8'),
        minify: true,
      }).code
    );

    // 1. Fade host locks opacity: 1 !important & will-change: auto !important (blocking Chromium Backdrop Root)
    const fadeHostRule = minified.match(/\[data-apogee-popup-fade-host\]\{[^}]+\}/)?.[0];
    expect(fadeHostRule, 'missing [data-apogee-popup-fade-host] lock rule').toBeDefined();
    expect(fadeHostRule!).toContain('opacity:1!important');
    expect(fadeHostRule!).toContain('will-change:auto!important');

    // 2. Verify all 10 fade forwarding rules across self & ancestor modes and overview (400ms/.4s) / overlay (150ms/.15s)
    // Starting (self & ancestor)
    expect(minified).toMatch(
      /\[data-apogee-popup-fade-host=self\]\[data-apogee-popup-phase=starting\]>:not\(\[data-apogee-glass-host=leaf-plate\]\)\{[^}]*opacity:0!important[^}]*transition:none!important|\[data-apogee-popup-fade-host=self\]\[data-apogee-popup-phase=starting\]>:not\(\[data-apogee-glass-host=leaf-plate\]\)\{[^}]*transition:none!important[^}]*opacity:0!important/
    );
    expect(minified).toMatch(
      /\[data-apogee-popup-fade-host=ancestor\]\[data-apogee-popup-phase=starting\] \[data-apogee-glass-host=leaf-plate\]>:not\(\[data-apogee-glass-host=leaf-plate\]\)\{[^}]*opacity:0!important[^}]*transition:none!important|\[data-apogee-popup-fade-host=ancestor\]\[data-apogee-popup-phase=starting\] \[data-apogee-glass-host=leaf-plate\]>:not\(\[data-apogee-glass-host=leaf-plate\]\)\{[^}]*transition:none!important[^}]*opacity:0!important/
    );

    // Entering & asymmetric fast Exiting durations (LightningCSS may normalize 190ms -> .19s, 150ms -> .15s)
    const durationChecks = [
      { mode: 'self', timing: 'overview', phase: 'entering', dur: '(?:190ms|\\.19s)', opacity: 'opacity:1' },
      { mode: 'self', timing: 'overlay', phase: 'entering', dur: '(?:150ms|\\.15s)', opacity: 'opacity:1' },
      { mode: 'self', timing: 'overview', phase: 'ending', dur: 'var\\(--ap-dur-exit-panel,(?:\\s*165ms|\\s*\\.165s)\\)', opacity: 'opacity:0!important' },
      { mode: 'self', timing: 'overlay', phase: 'ending', dur: 'var\\(--ap-dur-exit-fast,(?:\\s*115ms|\\s*\\.115s)\\)', opacity: 'opacity:0!important' },
      { mode: 'ancestor', timing: 'overview', phase: 'entering', dur: '(?:190ms|\\.19s)', opacity: 'opacity:1' },
      { mode: 'ancestor', timing: 'overlay', phase: 'entering', dur: '(?:150ms|\\.15s)', opacity: 'opacity:1' },
      { mode: 'ancestor', timing: 'overview', phase: 'ending', dur: 'var\\(--ap-dur-exit-panel,(?:\\s*165ms|\\s*\\.165s)\\)', opacity: 'opacity:0!important' },
      { mode: 'ancestor', timing: 'overlay', phase: 'ending', dur: 'var\\(--ap-dur-exit-fast,(?:\\s*115ms|\\s*\\.115s)\\)', opacity: 'opacity:0!important' },
    ];
    for (const c of durationChecks) {
      const scope =
        c.mode === 'self'
          ? `\\[data-apogee-popup-fade-host=self\\]\\[data-apogee-popup-timing=${c.timing}\\]\\[data-apogee-popup-phase=${c.phase}\\]>:not\\(\\[data-apogee-glass-host=leaf-plate\\]\\)`
          : `\\[data-apogee-popup-fade-host=ancestor\\]\\[data-apogee-popup-timing=${c.timing}\\]\\[data-apogee-popup-phase=${c.phase}\\] \\[data-apogee-glass-host=leaf-plate\\]>:not\\(\\[data-apogee-glass-host=leaf-plate\\]\\)`;
      const ruleRe = new RegExp(`${scope}\\{([^}]+)\\}`);
      const m = minified.match(ruleRe);
      expect(m, `missing minified rule for ${c.mode}/${c.timing}/${c.phase}`).not.toBeNull();
      expect(m![1]).toContain(c.opacity);
      expect(m![1]).toMatch(new RegExp(`transition:opacity ${c.dur}`));
    }

    // 3. Structural selector test: DOM-child submenu [data-apogee-glass-host="leaf-plate"] is EXCLUDED from parent opacity forwarding
    const parentMenu = document.createElement('div');
    parentMenu.setAttribute('data-apogee-glass-host', 'leaf-plate');
    parentMenu.setAttribute('data-apogee-popup-fade-host', 'self');
    parentMenu.setAttribute('data-apogee-popup-timing', 'overlay');
    parentMenu.setAttribute('data-apogee-popup-phase', 'starting');

    const parentPlate = document.createElement('div');
    parentPlate.setAttribute('data-apogee-glass-plate', '1');
    const parentLight = document.createElement('canvas');
    parentLight.className = 'sg-point-light-local';
    const parentContent = document.createElement('ul');
    const childSubmenu = document.createElement('div');
    childSubmenu.setAttribute('data-apogee-glass-host', 'leaf-plate');
    const childSubmenuPlate = document.createElement('div');
    childSubmenuPlate.setAttribute('data-apogee-glass-plate', '1');
    childSubmenu.appendChild(childSubmenuPlate);
    parentMenu.append(parentPlate, parentLight, parentContent, childSubmenu);
    document.body.appendChild(parentMenu);

    const selfSelector =
      "[data-apogee-popup-fade-host='self'][data-apogee-popup-phase='starting'] > :not([data-apogee-glass-host='leaf-plate'])";
    expect(parentPlate.matches(selfSelector)).toBe(true);
    expect(parentLight.matches(selfSelector)).toBe(true);
    expect(parentContent.matches(selfSelector)).toBe(true);
    expect(childSubmenu.matches(selfSelector)).toBe(false);
    expect(childSubmenuPlate.matches(selfSelector)).toBe(false);

    // Ancestor selector forwards to inner leaf-plate children without making the card host itself opacity:0
    const ancestorHost = document.createElement('div');
    ancestorHost.setAttribute('data-apogee-popup-fade-host', 'ancestor');
    ancestorHost.setAttribute('data-apogee-popup-timing', 'overview');
    ancestorHost.setAttribute('data-apogee-popup-phase', 'starting');
    const innerCard = document.createElement('div');
    innerCard.setAttribute('data-apogee-glass-host', 'leaf-plate');
    const cardPlate = document.createElement('div');
    cardPlate.setAttribute('data-apogee-glass-plate', '1');
    const cardContent = document.createElement('div');
    innerCard.append(cardPlate, cardContent);
    ancestorHost.appendChild(innerCard);
    document.body.appendChild(ancestorHost);

    const ancestorSelector =
      "[data-apogee-popup-fade-host='ancestor'][data-apogee-popup-phase='starting'] [data-apogee-glass-host='leaf-plate'] > :not([data-apogee-glass-host='leaf-plate'])";
    expect(cardPlate.matches(ancestorSelector)).toBe(true);
    expect(cardContent.matches(ancestorSelector)).toBe(true);
    expect(innerCard.matches(ancestorSelector)).toBe(false);
  });

  it('17. Backdrop-Root-free fade state machine lifecycle: starting -> synchronous entering (0 rAF) -> transitionend (host transform / plate opacity, ignoring unrelated child & property) & fallback timeout -> ending fade-out keeping glass -> clean detach on removing data-ending-style', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const svgCanvasMock = installSvgCanvas2DMock();
    try {
      const dom = mountAntigravityWorkbenchDom();
      mockRect(document.body, { top: 0, left: 0, width: 1911, height: 1002 });

      const portal = document.createElement('div');
      portal.setAttribute('data-base-ui-portal', '');
      document.body.appendChild(portal);

      const cfg = makeDefaultConfig({
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(20);
      await flushMicrotasks();
      raf!.flushAll(20);
      expect(raf!.pendingCount()).toBe(0);

      // --- A. Menu: starting -> entering (0 rAF!) -> ignore unrelated child & property transitionend -> clear via host transform ---
      const menuA = document.createElement('div');
      menuA.setAttribute('role', 'menu');
      menuA.setAttribute('data-open', '');
      menuA.setAttribute('data-starting-style', '');
      menuA.style.opacity = '0';
      menuA.style.borderRadius = '10px';
      mockRect(menuA, { top: 300, left: 400, width: 280, height: 220 });
      const unrelatedSpan = document.createElement('span');
      unrelatedSpan.textContent = 'item';
      menuA.appendChild(unrelatedSpan);
      portal.appendChild(menuA);

      await flushMicrotasks();
      expect(menuA.getAttribute('data-apogee-popup-phase')).toBe('starting');

      // Remove data-starting-style -> MUST enter `entering` synchronously on microtask BEFORE any rAF!
      menuA.removeAttribute('data-starting-style');
      menuA.style.opacity = '1';
      await flushMicrotasks();
      expect(menuA.getAttribute('data-apogee-popup-phase')).toBe('entering');

      // Adversarial: bubbling transitionend from unrelated child span MUST NOT clear menuA's entering phase!
      dispatchTransitionEnd(unrelatedSpan, 'opacity', true);
      dispatchTransitionEnd(unrelatedSpan, 'transform', true);
      expect(menuA.getAttribute('data-apogee-popup-phase')).toBe('entering');

      // Adversarial: transitionend with unrelated propertyName on host MUST NOT clear entering!
      dispatchTransitionEnd(menuA, 'background-color', true);
      dispatchTransitionEnd(menuA, 'width', true);
      expect(menuA.getAttribute('data-apogee-popup-phase')).toBe('entering');

      // Host transform transitionend clears menuA's entering phase cleanly while keeping glass & fade-host
      dispatchTransitionEnd(menuA, 'transform', true);
      expect(menuA.getAttribute('data-apogee-popup-phase')).toBeNull();
      expect(menuA.getAttribute('data-apogee-popup-fade-host')).toBe('self');
      assertHasSvgBackdropFilter(
        menuA.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]'),
        'menuA-steady'
      );

      // --- B. Popover clearing via direct plate `opacity` transitionend ---
      const popB = document.createElement('div');
      popB.setAttribute('data-popover-popup', '');
      popB.setAttribute('data-open', '');
      popB.setAttribute('data-starting-style', '');
      popB.style.opacity = '0';
      popB.style.borderRadius = '8px';
      mockRect(popB, { top: 420, left: 900, width: 260, height: 160 });
      portal.appendChild(popB);
      await flushMicrotasks();
      expect(popB.getAttribute('data-apogee-popup-phase')).toBe('starting');

      popB.removeAttribute('data-starting-style');
      await flushMicrotasks();
      expect(popB.getAttribute('data-apogee-popup-phase')).toBe('entering');

      const popBPlate = popB.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]')!;
      dispatchTransitionEnd(popBPlate, 'opacity', true);
      expect(popB.getAttribute('data-apogee-popup-phase')).toBeNull();
      expect(popB.getAttribute('data-apogee-popup-fade-host')).toBe('self');

      // --- C. Fallback timeout when no transitionend arrives (overlay 150ms vs overview 400ms inside sheet) ---
      const menuC = document.createElement('div');
      menuC.setAttribute('role', 'menu');
      menuC.setAttribute('data-open', '');
      menuC.setAttribute('data-starting-style', '');
      menuC.style.opacity = '0';
      mockRect(menuC, { top: 200, left: 200, width: 200, height: 140 });
      portal.appendChild(menuC);

      const overviewC = document.createElement('div');
      overviewC.setAttribute('data-testid', 'overview-panel-host-sibling');
      overviewC.setAttribute('data-starting-style', '');
      overviewC.style.opacity = '0';
      mockRect(overviewC, { top: 58, left: 1571, width: 320, height: 390 });
      const overviewCPanel = document.createElement('div');
      overviewCPanel.setAttribute('data-testid', 'overview-panel');
      overviewCPanel.setAttribute('data-layout', 'single');
      overviewC.appendChild(overviewCPanel);
      dom.mainBody.appendChild(overviewC);

      await flushMicrotasks();
      expect(menuC.getAttribute('data-apogee-popup-phase')).toBe('starting');
      expect(overviewC.getAttribute('data-apogee-popup-phase')).toBe('starting');

      menuC.removeAttribute('data-starting-style');
      menuC.style.opacity = '1';
      overviewC.removeAttribute('data-starting-style');
      overviewC.style.opacity = '1';
      await flushMicrotasks();
      expect(menuC.getAttribute('data-apogee-popup-phase')).toBe('entering');
      expect(overviewC.getAttribute('data-apogee-popup-phase')).toBe('entering');

      // Still entering at 100ms
      vi.advanceTimersByTime(100);
      expect(menuC.getAttribute('data-apogee-popup-phase')).toBe('entering');
      expect(overviewC.getAttribute('data-apogee-popup-phase')).toBe('entering');

      // Overlay (270ms snappy spring fallback) clears before Overview (360ms smooth spring fallback)
      vi.advanceTimersByTime(190);
      expect(menuC.getAttribute('data-apogee-popup-phase')).toBeNull();
      expect(overviewC.getAttribute('data-apogee-popup-phase')).toBe('entering');

      // After Overview fallback deadline, it clears cleanly without any transitionend
      vi.advanceTimersByTime(200);
      expect(overviewC.getAttribute('data-apogee-popup-phase')).toBeNull();

      // --- D. Exit fade-out: data-ending-style="" + data-closed="" keeps leaf-plate attached & stamps phase="ending" ---
      menuA.removeAttribute('data-open');
      menuA.setAttribute('data-ending-style', '');
      menuA.setAttribute('data-closed', '');
      menuA.style.opacity = '0';

      overviewC.setAttribute('data-ending-style', '');
      overviewC.setAttribute('data-closed', '');
      overviewC.style.opacity = '0';

      await flushMicrotasks();

      // MUST stay glass-attached during exit fade-out (zero flash back to opaque background!)
      expect(menuA.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      assertHasSvgBackdropFilter(
        menuA.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]'),
        'menuA-exiting'
      );
      expect(menuA.getAttribute('data-apogee-popup-fade-host')).toBe('self');
      expect(menuA.getAttribute('data-apogee-popup-phase')).toBe('ending');

      expect(overviewC.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      assertHasSvgBackdropFilter(
        overviewC.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]'),
        'overviewC-exiting'
      );
      expect(overviewC.getAttribute('data-apogee-popup-fade-host')).toBe('self');
      expect(overviewC.getAttribute('data-apogee-popup-phase')).toBe('ending');

      // Remove data-ending-style while data-closed remains -> detaches BOTH leaf-plate AND all data-apogee-popup-* attrs
      menuA.removeAttribute('data-ending-style');
      await flushMicrotasks();
      raf!.flushAll(10);

      expect(menuA.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(menuA.querySelector(':scope > [data-apogee-glass-plate="1"]')).toBeNull();
      expect(menuA.getAttribute('data-apogee-popup-fade-host')).toBeNull();
      expect(menuA.getAttribute('data-apogee-popup-timing')).toBeNull();
      expect(menuA.getAttribute('data-apogee-popup-phase')).toBeNull();
    } finally {
      svgCanvasMock.restore();
      vi.useRealTimers();
    }
  });

  it('18. handles [data-instant], motion="off", Overview single <-> cards flip without nesting, and zero-residue teardown on wallpaper.enabled=false & ac.abort() with zero post-abort timer callbacks', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const svgCanvasMock = installSvgCanvas2DMock();
    try {
      const dom = mountAntigravityWorkbenchDom();
      mockRect(document.body, { top: 0, left: 0, width: 1911, height: 1002 });

      const portal = document.createElement('div');
      portal.setAttribute('data-base-ui-portal', '');
      document.body.appendChild(portal);

      const cfg = makeDefaultConfig({
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(20);
      await flushMicrotasks();
      raf!.flushAll(20);

      // 1. [data-instant] stamps data-apogee-popup-fade-host (blocking Backdrop Root) while keeping phase unset
      const instantMenu = document.createElement('div');
      instantMenu.setAttribute('role', 'menu');
      instantMenu.setAttribute('data-open', '');
      instantMenu.setAttribute('data-starting-style', '');
      instantMenu.setAttribute('data-instant', 'click');
      instantMenu.style.opacity = '0';
      mockRect(instantMenu, { top: 200, left: 200, width: 220, height: 140 });

      const nonInstantMenu = document.createElement('div');
      nonInstantMenu.setAttribute('role', 'menu');
      nonInstantMenu.setAttribute('data-open', '');
      nonInstantMenu.setAttribute('data-starting-style', '');
      nonInstantMenu.setAttribute('data-instant', 'false');
      nonInstantMenu.style.opacity = '0';
      mockRect(nonInstantMenu, { top: 200, left: 460, width: 220, height: 140 });

      portal.append(instantMenu, nonInstantMenu);
      await flushMicrotasks();

      expect(instantMenu.getAttribute('data-apogee-popup-fade-host')).toBe('self');
      expect(instantMenu.getAttribute('data-apogee-popup-phase')).toBeNull();
      expect(nonInstantMenu.getAttribute('data-apogee-popup-fade-host')).toBe('self');
      expect(nonInstantMenu.getAttribute('data-apogee-popup-phase')).toBe('starting');

      // Removing starting-style on instantMenu still keeps phase unset; adding ending-style keeps phase unset
      instantMenu.removeAttribute('data-starting-style');
      await flushMicrotasks();
      expect(instantMenu.getAttribute('data-apogee-popup-fade-host')).toBe('self');
      expect(instantMenu.getAttribute('data-apogee-popup-phase')).toBeNull();

      instantMenu.setAttribute('data-ending-style', '');
      instantMenu.setAttribute('data-closed', '');
      await flushMicrotasks();
      expect(instantMenu.getAttribute('data-apogee-popup-fade-host')).toBe('self');
      expect(instantMenu.getAttribute('data-apogee-popup-phase')).toBeNull();
      instantMenu.remove();
      await flushMicrotasks();

      // 2. config.theme.motion === 'off': stamps fade-host while keeping phase unset & clearing active entering phase
      nonInstantMenu.removeAttribute('data-starting-style');
      await flushMicrotasks();
      expect(nonInstantMenu.getAttribute('data-apogee-popup-phase')).toBe('entering');

      const motionOffCfg = makeDefaultConfig({
        theme: { motion: 'off' },
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      h.setConfig(motionOffCfg);
      themeOpticsPlugin.onConfig?.(motionOffCfg);
      raf!.flushAll(10);

      expect(nonInstantMenu.getAttribute('data-apogee-popup-fade-host')).toBe('self');
      expect(nonInstantMenu.getAttribute('data-apogee-popup-phase')).toBeNull();

      const motionOffPopover = document.createElement('div');
      motionOffPopover.setAttribute('data-popover-popup', '');
      motionOffPopover.setAttribute('data-open', '');
      motionOffPopover.setAttribute('data-starting-style', '');
      motionOffPopover.style.opacity = '0';
      mockRect(motionOffPopover, { top: 400, left: 700, width: 260, height: 150 });
      portal.appendChild(motionOffPopover);
      await flushMicrotasks();
      expect(motionOffPopover.getAttribute('data-apogee-popup-fade-host')).toBe('self');
      expect(motionOffPopover.getAttribute('data-apogee-popup-phase')).toBeNull();

      // Restore motion='precision' for remaining checks
      h.setConfig(cfg);
      themeOpticsPlugin.onConfig?.(cfg);
      raf!.flushAll(10);

      // 3. Overview `single` <-> `cards` <-> `single` flip (inside sheet) updates data-apogee-popup-fade-host (`self` <-> `ancestor`) cleanly without nesting
      const overviewHost = document.createElement('div');
      overviewHost.setAttribute('data-testid', 'overview-panel-host-sibling');
      overviewHost.style.borderRadius = '12px';
      mockRect(overviewHost, { top: 58, left: 1571, width: 320, height: 390 });
      const overviewPanel = document.createElement('div');
      overviewPanel.setAttribute('data-testid', 'overview-panel');
      overviewPanel.setAttribute('data-layout', 'single');
      const overviewCard = document.createElement('div');
      overviewCard.setAttribute('data-testid', 'overview-panel-overview-card');
      overviewCard.style.borderRadius = '16px';
      mockRect(overviewCard, { top: 70, left: 1580, width: 300, height: 120 });
      overviewPanel.appendChild(overviewCard);
      overviewHost.appendChild(overviewPanel);
      dom.mainBody.appendChild(overviewHost);

      await flushMicrotasks();
      expect(overviewHost.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(overviewHost.getAttribute('data-apogee-popup-fade-host')).toBe('self');
      expect(overviewHost.getAttribute('data-apogee-popup-timing')).toBe('overview');
      expect(overviewCard.getAttribute('data-apogee-glass-host')).toBeNull();
      assertZeroNestedSoftGlass();

      // Flip to `cards`
      overviewPanel.setAttribute('data-layout', 'cards');
      await flushMicrotasks();
      expect(overviewHost.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(overviewHost.querySelector(':scope > [data-apogee-glass-plate="1"]')).toBeNull();
      expect(overviewHost.getAttribute('data-apogee-popup-fade-host')).toBe('ancestor');
      expect(overviewHost.getAttribute('data-apogee-popup-timing')).toBe('overview');
      expect(overviewCard.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      assertHasSvgBackdropFilter(
        overviewCard.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]'),
        'overview-card-after-flip'
      );
      assertZeroNestedSoftGlass();

      // Flip back to `single`
      overviewPanel.setAttribute('data-layout', 'single');
      await flushMicrotasks();
      expect(overviewCard.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(overviewCard.querySelector(':scope > [data-apogee-glass-plate="1"]')).toBeNull();
      expect(overviewHost.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(overviewHost.getAttribute('data-apogee-popup-fade-host')).toBe('self');
      assertZeroNestedSoftGlass();

      // 4. Put a menu into active `entering` (armed fallback timer + transitionend listener), then disable wallpaper.enabled -> 0 residue!
      const enteringMenu = document.createElement('div');
      enteringMenu.setAttribute('role', 'menu');
      enteringMenu.setAttribute('data-open', '');
      enteringMenu.setAttribute('data-starting-style', '');
      enteringMenu.style.opacity = '0';
      mockRect(enteringMenu, { top: 320, left: 320, width: 220, height: 150 });
      portal.appendChild(enteringMenu);
      await flushMicrotasks();
      enteringMenu.removeAttribute('data-starting-style');
      await flushMicrotasks();
      expect(enteringMenu.getAttribute('data-apogee-popup-phase')).toBe('entering');

      const disabledCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } });
      h.setConfig(disabledCfg);
      themeOpticsPlugin.onConfig?.(disabledCfg);
      raf!.flushAll(10);

      expect(
        document.querySelectorAll(
          '[data-apogee-popup-fade-host], [data-apogee-popup-timing], [data-apogee-popup-phase], [data-apogee-glass-host], [data-apogee-glass-plate]'
        )
      ).toHaveLength(0);

      const enteringAttrSpy = vi.spyOn(enteringMenu, 'removeAttribute');
      const enteringSetAttrSpy = vi.spyOn(enteringMenu, 'setAttribute');
      vi.advanceTimersByTime(5000);
      dispatchTransitionEnd(enteringMenu, 'transform', true);
      expect(enteringAttrSpy).not.toHaveBeenCalled();
      expect(enteringSetAttrSpy).not.toHaveBeenCalled();
      enteringAttrSpy.mockRestore();
      enteringSetAttrSpy.mockRestore();

      // 5. Re-enable wallpaper, arm entering timer + listeners, then ac.abort() -> 0 residue & 0 post-abort timer callbacks!
      h.setConfig(cfg);
      themeOpticsPlugin.onConfig?.(cfg);
      raf!.flushAll(10);

      const abortMenu = document.createElement('div');
      abortMenu.setAttribute('role', 'menu');
      abortMenu.setAttribute('data-open', '');
      abortMenu.setAttribute('data-starting-style', '');
      abortMenu.style.opacity = '0';
      mockRect(abortMenu, { top: 360, left: 360, width: 220, height: 150 });
      portal.appendChild(abortMenu);
      await flushMicrotasks();
      abortMenu.removeAttribute('data-starting-style');
      await flushMicrotasks();
      expect(abortMenu.getAttribute('data-apogee-popup-phase')).toBe('entering');

      ac.abort();

      expect(
        document.querySelectorAll(
          '[data-apogee-popup-fade-host], [data-apogee-popup-timing], [data-apogee-popup-phase], [data-apogee-glass-host], [data-apogee-glass-plate], [data-apogee-owned="1"]'
        )
      ).toHaveLength(0);

      const postAbortRemoveSpy = vi.spyOn(abortMenu, 'removeAttribute');
      const postAbortSetSpy = vi.spyOn(abortMenu, 'setAttribute');
      vi.advanceTimersByTime(5000);
      dispatchTransitionEnd(abortMenu, 'transform', true);
      expect(postAbortRemoveSpy).not.toHaveBeenCalled();
      expect(postAbortSetSpy).not.toHaveBeenCalled();
    } finally {
      svgCanvasMock.restore();
      vi.useRealTimers();
    }
  });

  it('19. adversarial popup vectors: data-starting-style="false"/data-ending-style="false", brand-new data-ending-style trap, rapid open->entering->ending->reopen flapping, and portal tooltip style spam', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const svgCanvasMock = installSvgCanvas2DMock();
    try {
      mountAntigravityWorkbenchDom();
      mockRect(document.body, { top: 0, left: 0, width: 1911, height: 1002 });

      const portal = document.createElement('div');
      portal.setAttribute('data-base-ui-portal', '');
      document.body.appendChild(portal);

      const cfg = makeDefaultConfig({
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(20);
      await flushMicrotasks();
      raf!.flushAll(20);

      // 1. data-starting-style="false" on open menu -> attaches glass & fade-host, does NOT stamp phase="starting"
      const falseStartMenu = document.createElement('div');
      falseStartMenu.setAttribute('role', 'menu');
      falseStartMenu.setAttribute('data-open', '');
      falseStartMenu.setAttribute('data-starting-style', 'false');
      mockRect(falseStartMenu, { top: 100, left: 100, width: 200, height: 140 });
      portal.appendChild(falseStartMenu);
      await flushMicrotasks();

      expect(falseStartMenu.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(falseStartMenu.getAttribute('data-apogee-popup-fade-host')).toBe('self');
      expect(falseStartMenu.getAttribute('data-apogee-popup-phase')).toBeNull();

      // Transition falseStartMenu to data-closed="" + data-ending-style="false" -> treated as closed (NOT ending!), cleanly detached
      falseStartMenu.removeAttribute('data-open');
      falseStartMenu.setAttribute('data-closed', '');
      falseStartMenu.setAttribute('data-ending-style', 'false');
      await flushMicrotasks();
      raf!.flushAll(10);

      expect(falseStartMenu.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(falseStartMenu.querySelector(':scope > [data-apogee-glass-plate="1"]')).toBeNull();
      expect(falseStartMenu.getAttribute('data-apogee-popup-fade-host')).toBeNull();
      expect(falseStartMenu.getAttribute('data-apogee-popup-phase')).toBeNull();

      // 2. Brand-new never-attached popup with data-ending-style="" -> MUST NOT attach glass or fade-host!
      const freshEnding = document.createElement('div');
      freshEnding.setAttribute('role', 'menu');
      freshEnding.setAttribute('data-ending-style', '');
      mockRect(freshEnding, { top: 100, left: 100, width: 200, height: 140 });
      portal.appendChild(freshEnding);
      await flushMicrotasks();

      expect(freshEnding.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(freshEnding.querySelector('[data-apogee-glass-plate="1"]')).toBeNull();
      expect(freshEnding.getAttribute('data-apogee-popup-fade-host')).toBeNull();
      expect(freshEnding.getAttribute('data-apogee-popup-phase')).toBeNull();

      // 3. Rapid open -> entering -> ending -> reopen flapping: zero duplicate plates, cancelled stale entering timer!
      const flapMenu = document.createElement('div');
      flapMenu.setAttribute('role', 'menu');
      flapMenu.setAttribute('data-open', '');
      flapMenu.setAttribute('data-starting-style', '');
      flapMenu.style.opacity = '0';
      mockRect(flapMenu, { top: 260, left: 420, width: 260, height: 180 });
      portal.appendChild(flapMenu);
      await flushMicrotasks();
      expect(flapMenu.getAttribute('data-apogee-popup-phase')).toBe('starting');

      // Start entering (arms fallback timer)
      flapMenu.removeAttribute('data-starting-style');
      flapMenu.style.opacity = '1';
      await flushMicrotasks();
      expect(flapMenu.getAttribute('data-apogee-popup-phase')).toBe('entering');

      // Immediately flip to ending before entering timer expires
      flapMenu.removeAttribute('data-open');
      flapMenu.setAttribute('data-ending-style', '');
      flapMenu.setAttribute('data-closed', '');
      flapMenu.style.opacity = '0';
      await flushMicrotasks();
      expect(flapMenu.getAttribute('data-apogee-popup-phase')).toBe('ending');
      expect(flapMenu.querySelectorAll(':scope > [data-apogee-glass-plate="1"]')).toHaveLength(1);

      // Advance past entering fallback timeout -> stale entering timer MUST have been cancelled so `ending` is NOT wiped!
      vi.advanceTimersByTime(1000);
      expect(flapMenu.getAttribute('data-apogee-popup-phase')).toBe('ending');
      expect(flapMenu.querySelectorAll(':scope > [data-apogee-glass-plate="1"]')).toHaveLength(1);

      // Immediately reopen before unmount
      flapMenu.removeAttribute('data-ending-style');
      flapMenu.removeAttribute('data-closed');
      flapMenu.setAttribute('data-open', '');
      flapMenu.setAttribute('data-starting-style', '');
      await flushMicrotasks();
      expect(flapMenu.getAttribute('data-apogee-popup-phase')).toBe('starting');
      expect(flapMenu.querySelectorAll(':scope > [data-apogee-glass-plate="1"]')).toHaveLength(1);

      // Complete second enter cleanly
      flapMenu.removeAttribute('data-starting-style');
      flapMenu.style.opacity = '1';
      await flushMicrotasks();
      expect(flapMenu.getAttribute('data-apogee-popup-phase')).toBe('entering');
      dispatchTransitionEnd(flapMenu, 'transform', true);
      expect(flapMenu.getAttribute('data-apogee-popup-phase')).toBeNull();
      expect(flapMenu.querySelectorAll(':scope > [data-apogee-glass-plate="1"]')).toHaveLength(1);

      // 4. Unrelated tooltip style spam inside [data-base-ui-portal]: zero crashes, zero leaks, zero popup fast-path resyncs
      const tooltip = document.createElement('div');
      tooltip.setAttribute('role', 'tooltip');
      mockRect(tooltip, { top: 600, left: 600, width: 140, height: 28 });
      portal.appendChild(tooltip);
      await flushMicrotasks();
      raf!.flushAll(10);

      const fadeCollectSpy = vi.spyOn(h.host, 'collectPopupFadeHosts');
      for (let i = 0; i < 40; i += 1) {
        tooltip.style.transform = `translate3d(${i}px, ${i * 2}px, 0)`;
        tooltip.style.opacity = i % 2 === 0 ? '0.5' : '1';
      }
      await flushMicrotasks();

      expect(fadeCollectSpy).not.toHaveBeenCalled();
      expect(tooltip.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(tooltip.getAttribute('data-apogee-popup-fade-host')).toBeNull();
      expect(tooltip.querySelector('[data-apogee-glass-plate="1"]')).toBeNull();
      fadeCollectSpy.mockRestore();
    } finally {
      svgCanvasMock.restore();
      vi.useRealTimers();
    }
  });

  it('20. adversarial regression: bubbling opacity transitionend from a DOM-child submenu leaf-plate MUST NOT prematurely clear the parent menu entering phase', async () => {
    const svgCanvasMock = installSvgCanvas2DMock();
    try {
      mountAntigravityWorkbenchDom();
      mockRect(document.body, { top: 0, left: 0, width: 1911, height: 1002 });

      const portal = document.createElement('div');
      portal.setAttribute('data-base-ui-portal', '');
      document.body.appendChild(portal);

      const cfg = makeDefaultConfig({
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(20);
      await flushMicrotasks();
      raf!.flushAll(20);

      const parentMenu = document.createElement('div');
      parentMenu.setAttribute('role', 'menu');
      parentMenu.setAttribute('data-open', '');
      parentMenu.setAttribute('data-starting-style', '');
      parentMenu.style.opacity = '0';
      mockRect(parentMenu, { top: 300, left: 400, width: 280, height: 220 });

      const childSubmenu = document.createElement('div');
      childSubmenu.setAttribute('role', 'menu');
      childSubmenu.setAttribute('data-open', '');
      childSubmenu.setAttribute('data-starting-style', '');
      childSubmenu.style.opacity = '0';
      mockRect(childSubmenu, { top: 320, left: 684, width: 180, height: 120 });

      parentMenu.appendChild(childSubmenu);
      portal.appendChild(parentMenu);
      await flushMicrotasks();

      parentMenu.removeAttribute('data-starting-style');
      parentMenu.style.opacity = '1';
      childSubmenu.removeAttribute('data-starting-style');
      childSubmenu.style.opacity = '1';
      await flushMicrotasks();
      expect(parentMenu.getAttribute('data-apogee-popup-phase')).toBe('entering');
      expect(childSubmenu.getAttribute('data-apogee-popup-phase')).toBe('entering');

      const childPlate = childSubmenu.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]')!;
      expect(childPlate).not.toBeNull();
      dispatchTransitionEnd(childPlate, 'opacity', true);

      // Child submenu settles, while parent menu MUST remain `entering` until its own plate or transform finishes!
      expect(childSubmenu.getAttribute('data-apogee-popup-phase')).toBeNull();
      expect(parentMenu.getAttribute('data-apogee-popup-phase')).toBe('entering');
    } finally {
      svgCanvasMock.restore();
    }
  });

  it('21. adversarial regression: removing a popup from DOM mid-entering or mid-ending cleanly strips leaf-plate, data-apogee-glass-* and data-apogee-popup-* attributes with zero post-removal timer callbacks', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const svgCanvasMock = installSvgCanvas2DMock();
    try {
      const dom = mountAntigravityWorkbenchDom();
      mockRect(document.body, { top: 0, left: 0, width: 1911, height: 1002 });

      const portal = document.createElement('div');
      portal.setAttribute('data-base-ui-portal', '');
      document.body.appendChild(portal);

      const cfg = makeDefaultConfig({
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(20);
      await flushMicrotasks();
      raf!.flushAll(20);

      // Case A: Menu removed abruptly mid-entering
      const rogueMenu = document.createElement('div');
      rogueMenu.setAttribute('role', 'menu');
      rogueMenu.setAttribute('data-open', '');
      rogueMenu.setAttribute('data-starting-style', '');
      rogueMenu.style.opacity = '0';
      mockRect(rogueMenu, { top: 150, left: 500, width: 200, height: 130 });
      portal.appendChild(rogueMenu);
      await flushMicrotasks();
      rogueMenu.removeAttribute('data-starting-style');
      await flushMicrotasks();
      expect(rogueMenu.getAttribute('data-apogee-popup-phase')).toBe('entering');

      // Case B: Overview panel removed from DOM during exit fade-out (`data-ending-style` + `data-closed`)
      const exitingOverview = document.createElement('div');
      exitingOverview.setAttribute('data-testid', 'overview-panel-host-sibling');
      exitingOverview.setAttribute('data-starting-style', '');
      exitingOverview.style.opacity = '0';
      mockRect(exitingOverview, { top: 58, left: 1571, width: 320, height: 390 });
      const exitingPanel = document.createElement('div');
      exitingPanel.setAttribute('data-testid', 'overview-panel');
      exitingPanel.setAttribute('data-layout', 'single');
      exitingOverview.appendChild(exitingPanel);
      dom.mainBody.appendChild(exitingOverview);
      await flushMicrotasks();
      exitingOverview.removeAttribute('data-starting-style');
      exitingOverview.setAttribute('data-ending-style', '');
      exitingOverview.setAttribute('data-closed', '');
      await flushMicrotasks();
      expect(exitingOverview.getAttribute('data-apogee-popup-phase')).toBe('ending');

      // Remove both from DOM
      rogueMenu.remove();
      exitingOverview.remove();
      await flushMicrotasks();
      raf!.flushAll(10);

      for (const [label, el] of [
        ['rogueMenu', rogueMenu],
        ['exitingOverview', exitingOverview],
      ] as const) {
        expect(el.querySelector('[data-apogee-glass-plate="1"]'), `${label} plate`).toBeNull();
        expect(el.getAttribute('data-apogee-glass-host'), `${label} glass-host`).toBeNull();
        expect(el.getAttribute('data-apogee-glass-role'), `${label} glass-role`).toBeNull();
        expect(el.getAttribute('data-apogee-popup-fade-host'), `${label} fade-host`).toBeNull();
        expect(el.getAttribute('data-apogee-popup-timing'), `${label} timing`).toBeNull();
        expect(el.getAttribute('data-apogee-popup-phase'), `${label} phase`).toBeNull();
      }

      const rogueRemoveSpy = vi.spyOn(rogueMenu, 'removeAttribute');
      const rogueSetSpy = vi.spyOn(rogueMenu, 'setAttribute');
      vi.advanceTimersByTime(5000);
      dispatchTransitionEnd(rogueMenu, 'transform', true);
      expect(rogueRemoveSpy).not.toHaveBeenCalled();
      expect(rogueSetSpy).not.toHaveBeenCalled();
    } finally {
      svgCanvasMock.restore();
      vi.useRealTimers();
    }
  });

  it('22. adversarial regression: portal animation wrapper carrying data-starting-style stays locked as data-apogee-popup-fade-host="ancestor" during starting -> entering when data-starting-style is removed', async () => {
    const svgCanvasMock = installSvgCanvas2DMock();
    try {
      mountAntigravityWorkbenchDom();
      mockRect(document.body, { top: 0, left: 0, width: 1911, height: 1002 });

      const portal = document.createElement('div');
      portal.setAttribute('data-base-ui-portal', '');
      document.body.appendChild(portal);

      const cfg = makeDefaultConfig({
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(20);
      await flushMicrotasks();
      raf!.flushAll(20);

      // Portal animation wrapper carrying data-starting-style="" (without .animate-slideIn)
      const animWrapper = document.createElement('div');
      animWrapper.setAttribute('data-starting-style', '');
      animWrapper.style.opacity = '0';
      mockRect(animWrapper, { top: 200, left: 300, width: 260, height: 180 });
      const wrappedMenu = document.createElement('div');
      wrappedMenu.setAttribute('role', 'menu');
      wrappedMenu.setAttribute('data-open', '');
      mockRect(wrappedMenu, { top: 200, left: 300, width: 260, height: 180 });
      animWrapper.appendChild(wrappedMenu);
      portal.appendChild(animWrapper);

      await flushMicrotasks();
      expect(animWrapper.getAttribute('data-apogee-popup-fade-host')).toBe('ancestor');
      expect(animWrapper.getAttribute('data-apogee-popup-phase')).toBe('starting');

      // Base UI removes data-starting-style on Frame 1 -> wrapper MUST transition to `entering` and KEEP `data-apogee-popup-fade-host="ancestor"`!
      animWrapper.removeAttribute('data-starting-style');
      animWrapper.style.opacity = '1';
      await flushMicrotasks();
      expect(animWrapper.getAttribute('data-apogee-popup-fade-host')).toBe('ancestor');
      expect(animWrapper.getAttribute('data-apogee-popup-phase')).toBe('entering');
    } finally {
      svgCanvasMock.restore();
    }
  });

  it('23. adversarial regression: body-mounted overview-panel-host-overlay and portal-mounted overview observe subsequent data-starting-style removal & data-layout single <-> cards flips without rAF', async () => {
    const svgCanvasMock = installSvgCanvas2DMock();
    try {
      mountAntigravityWorkbenchDom();
      mockRect(document.body, { top: 0, left: 0, width: 1911, height: 1002 });

      const portal = document.createElement('div');
      portal.setAttribute('data-base-ui-portal', '');
      document.body.appendChild(portal);

      const cfg = makeDefaultConfig({
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(20);
      await flushMicrotasks();
      raf!.flushAll(20);

      // Case A: overview-panel-host-overlay mounted directly under document.body
      const bodyOverview = document.createElement('div');
      bodyOverview.setAttribute('data-testid', 'overview-panel-host-overlay');
      bodyOverview.setAttribute('data-starting-style', '');
      bodyOverview.style.opacity = '0';
      mockRect(bodyOverview, { top: 58, left: 1571, width: 320, height: 390 });
      const bodyOverviewPanel = document.createElement('div');
      bodyOverviewPanel.setAttribute('data-testid', 'overview-panel');
      bodyOverviewPanel.setAttribute('data-layout', 'single');
      const bodyOverviewCard = document.createElement('div');
      bodyOverviewCard.setAttribute('data-testid', 'overview-panel-overview-card');
      mockRect(bodyOverviewCard, { top: 70, left: 1580, width: 300, height: 120 });
      bodyOverviewPanel.appendChild(bodyOverviewCard);
      bodyOverview.appendChild(bodyOverviewPanel);
      document.body.appendChild(bodyOverview);

      await flushMicrotasks();
      expect(bodyOverview.getAttribute('data-apogee-popup-phase')).toBe('starting');

      bodyOverview.removeAttribute('data-starting-style');
      bodyOverview.style.opacity = '1';
      await flushMicrotasks();
      expect(bodyOverview.getAttribute('data-apogee-popup-phase')).toBe('entering');

      bodyOverviewPanel.setAttribute('data-layout', 'cards');
      await flushMicrotasks();
      expect(bodyOverview.getAttribute('data-apogee-popup-fade-host')).toBe('ancestor');
      expect(bodyOverview.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(bodyOverviewCard.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');

      // Case B: overview-panel-host-overlay inside [data-base-ui-portal] flipping data-layout
      const portalOverview = document.createElement('div');
      portalOverview.setAttribute('data-testid', 'overview-panel-host-overlay');
      mockRect(portalOverview, { top: 58, left: 1180, width: 320, height: 390 });
      const portalOverviewPanel = document.createElement('div');
      portalOverviewPanel.setAttribute('data-testid', 'overview-panel');
      portalOverviewPanel.setAttribute('data-layout', 'single');
      const portalOverviewCard = document.createElement('div');
      portalOverviewCard.setAttribute('data-testid', 'overview-panel-overview-card');
      mockRect(portalOverviewCard, { top: 70, left: 1190, width: 300, height: 120 });
      portalOverviewPanel.appendChild(portalOverviewCard);
      portalOverview.appendChild(portalOverviewPanel);
      portal.appendChild(portalOverview);
      await flushMicrotasks();
      expect(portalOverview.getAttribute('data-apogee-popup-fade-host')).toBe('self');

      portalOverviewPanel.setAttribute('data-layout', 'cards');
      await flushMicrotasks();
      expect(portalOverview.getAttribute('data-apogee-popup-fade-host')).toBe('ancestor');
      expect(portalOverviewCard.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
    } finally {
      svgCanvasMock.restore();
    }
  });

  it('24. theme.css [data-apogee-popup-fade-host] enforces opacity: 1 !important, transition-property: transform !important, and will-change: auto !important (raw & LightningCSS-minified) with zero @keyframes and zero @property', () => {
    const rawCss = stripCssComments(REAL_THEME_CSS);
    expect(rawCss).not.toMatch(/@keyframes\b/i);
    expect(rawCss).not.toMatch(/@property\b/i);

    const rawLockRule = rawCss.match(/\[data-apogee-popup-fade-host\]\s*\{([^}]+)\}/)?.[1];
    expect(rawLockRule, 'missing raw [data-apogee-popup-fade-host] rule').toBeDefined();
    expect(rawLockRule!).toMatch(/\bopacity\s*:\s*1\s*!important\b/i);
    expect(rawLockRule!).toMatch(/\btransition-property\s*:\s*transform\s*!important\b/i);
    expect(rawLockRule!).toMatch(/\bwill-change\s*:\s*auto\s*!important\b/i);

    const minified = new TextDecoder().decode(
      lightningTransform({
        filename: 'theme.css',
        code: Buffer.from(REAL_THEME_CSS, 'utf8'),
        minify: true,
      }).code
    );
    expect(minified).not.toMatch(/@keyframes\b/i);
    expect(minified).not.toMatch(/@property\b/i);

    const minLockRule = minified.match(/\[data-apogee-popup-fade-host\]\{([^}]+)\}/)?.[1];
    expect(minLockRule, 'missing minified [data-apogee-popup-fade-host] rule').toBeDefined();
    expect(minLockRule!).toContain('opacity:1!important');
    expect(minLockRule!).toContain('transition-property:transform!important');
    expect(minLockRule!).toContain('will-change:auto!important');
  });

  it('25. starting -> entering transient opacity:0 resilience across Overview (single & cards), Menu, and Popover: removing data-starting-style while style.opacity stays "0" for multiple frames transitions phase to "entering" without detaching leaf-plate or stripping data-apogee-* attributes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const svgCanvasMock = installSvgCanvas2DMock();
    try {
      const dom = mountAntigravityWorkbenchDom();
      mockRect(document.body, { top: 0, left: 0, width: 1911, height: 1002 });

      const portal = document.createElement('div');
      portal.setAttribute('data-base-ui-portal', '');
      document.body.appendChild(portal);

      const cfg = makeDefaultConfig({
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(20);
      await flushMicrotasks();
      raf!.flushAll(20);
      expect(raf!.pendingCount()).toBe(0);

      // 1. Overview `single` (no data-open)
      const ovSingle = document.createElement('div');
      ovSingle.setAttribute('data-testid', 'overview-panel-host-sibling');
      ovSingle.setAttribute('data-starting-style', '');
      ovSingle.style.opacity = '0';
      ovSingle.style.borderRadius = '12px';
      mockRect(ovSingle, { top: 58, left: 1571, width: 320, height: 390 });
      const ovSinglePanel = document.createElement('div');
      ovSinglePanel.setAttribute('data-testid', 'overview-panel');
      ovSinglePanel.setAttribute('data-layout', 'single');
      ovSingle.appendChild(ovSinglePanel);
      dom.mainBody.appendChild(ovSingle);

      // 2. Overview `cards` (no data-open, outer wrapper stays opacity: '0')
      const ovCards = document.createElement('div');
      ovCards.setAttribute('data-testid', 'overview-panel-host-sibling');
      ovCards.setAttribute('data-starting-style', '');
      ovCards.style.opacity = '0';
      mockRect(ovCards, { top: 58, left: 1180, width: 340, height: 320 });
      const ovCardsPanel = document.createElement('div');
      ovCardsPanel.setAttribute('data-testid', 'overview-panel');
      ovCardsPanel.setAttribute('data-layout', 'cards');
      const ovCard1 = document.createElement('div');
      ovCard1.setAttribute('data-testid', 'overview-panel-overview-card');
      ovCard1.style.borderRadius = '16px';
      mockRect(ovCard1, { top: 70, left: 1190, width: 300, height: 120 });
      const ovCard2 = document.createElement('div');
      ovCard2.setAttribute('data-testid', 'overview-panel-overview-card');
      ovCard2.style.borderRadius = '16px';
      mockRect(ovCard2, { top: 200, left: 1190, width: 300, height: 120 });
      ovCardsPanel.append(ovCard1, ovCard2);
      ovCards.appendChild(ovCardsPanel);
      dom.mainBody.appendChild(ovCards);

      // 3. Menu (both with data-open="" and without data-open)
      const menuOpen = document.createElement('div');
      menuOpen.setAttribute('role', 'menu');
      menuOpen.setAttribute('data-open', '');
      menuOpen.setAttribute('data-starting-style', '');
      menuOpen.style.opacity = '0';
      menuOpen.style.borderRadius = '10px';
      mockRect(menuOpen, { top: 320, left: 420, width: 280, height: 220 });

      const menuNoOpen = document.createElement('div');
      menuNoOpen.setAttribute('role', 'menu');
      menuNoOpen.setAttribute('data-starting-style', '');
      menuNoOpen.style.opacity = '0';
      menuNoOpen.style.borderRadius = '10px';
      mockRect(menuNoOpen, { top: 320, left: 720, width: 240, height: 180 });

      // 4. Popover (both with data-open="" and without data-open)
      const popOpen = document.createElement('div');
      popOpen.setAttribute('data-popover-popup', '');
      popOpen.setAttribute('data-open', '');
      popOpen.setAttribute('data-starting-style', '');
      popOpen.style.opacity = '0';
      popOpen.style.borderRadius = '8px';
      mockRect(popOpen, { top: 560, left: 420, width: 280, height: 160 });

      const popNoOpen = document.createElement('div');
      popNoOpen.setAttribute('data-popover-popup', '');
      popNoOpen.setAttribute('data-starting-style', '');
      popNoOpen.style.opacity = '0';
      popNoOpen.style.borderRadius = '8px';
      mockRect(popNoOpen, { top: 560, left: 740, width: 260, height: 160 });

      portal.append(menuOpen, menuNoOpen, popOpen, popNoOpen);
      await flushMicrotasks();

      // Frame 0: verify initial attachment & capture exact leaf-plate DOM references
      const ovSinglePlate = ovSingle.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
      const ovCard1Plate = ovCard1.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
      const ovCard2Plate = ovCard2.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
      const menuOpenPlate = menuOpen.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
      const menuNoOpenPlate = menuNoOpen.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
      const popOpenPlate = popOpen.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
      const popNoOpenPlate = popNoOpen.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');

      for (const [label, plate] of [
        ['ovSingle', ovSinglePlate],
        ['ovCard1', ovCard1Plate],
        ['ovCard2', ovCard2Plate],
        ['menuOpen', menuOpenPlate],
        ['menuNoOpen', menuNoOpenPlate],
        ['popOpen', popOpenPlate],
        ['popNoOpen', popNoOpenPlate],
      ] as const) {
        expect(plate, `${label} Frame 0 plate`).not.toBeNull();
        assertHasSvgBackdropFilter(plate, `${label}-frame0`);
      }

      for (const host of [ovSingle, ovCards, menuOpen, menuNoOpen, popOpen, popNoOpen]) {
        expect(host.getAttribute('data-apogee-popup-phase')).toBe('starting');
      }

      // Frame 1: host removes data-starting-style while style.opacity REMAINS '0'!
      for (const host of [ovSingle, ovCards, menuOpen, menuNoOpen, popOpen, popNoOpen]) {
        host.removeAttribute('data-starting-style');
        expect(host.style.opacity).toBe('0');
      }
      await flushMicrotasks();

      const assertAllStillEnteringWithoutDetach = (stage: string) => {
        expect(ovSingle.getAttribute('data-apogee-popup-phase'), `${stage}: ovSingle phase`).toBe('entering');
        expect(ovSingle.getAttribute('data-apogee-popup-fade-host')).toBe('self');
        expect(ovSingle.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        expect(ovSingle.querySelector(':scope > [data-apogee-glass-plate="1"]'), `${stage}: ovSingle same plate`).toBe(ovSinglePlate);

        expect(ovCards.getAttribute('data-apogee-popup-phase'), `${stage}: ovCards phase`).toBe('entering');
        expect(ovCards.getAttribute('data-apogee-popup-fade-host')).toBe('ancestor');
        expect(ovCards.getAttribute('data-apogee-glass-host')).toBeNull();
        expect(ovCard1.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        expect(ovCard2.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        expect(ovCard1.querySelector(':scope > [data-apogee-glass-plate="1"]'), `${stage}: ovCard1 same plate`).toBe(ovCard1Plate);
        expect(ovCard2.querySelector(':scope > [data-apogee-glass-plate="1"]'), `${stage}: ovCard2 same plate`).toBe(ovCard2Plate);

        for (const [label, el, origPlate] of [
          ['menuOpen', menuOpen, menuOpenPlate],
          ['menuNoOpen', menuNoOpen, menuNoOpenPlate],
          ['popOpen', popOpen, popOpenPlate],
          ['popNoOpen', popNoOpen, popNoOpenPlate],
        ] as const) {
          expect(el.getAttribute('data-apogee-popup-phase'), `${stage}: ${label} phase`).toBe('entering');
          expect(el.getAttribute('data-apogee-popup-fade-host'), `${stage}: ${label} fade-host`).toBe('self');
          expect(el.getAttribute('data-apogee-glass-host'), `${stage}: ${label} glass-host`).toBe('leaf-plate');
          expect(el.querySelector(':scope > [data-apogee-glass-plate="1"]'), `${stage}: ${label} same plate`).toBe(origPlate);
        }
      };

      // Frame 1 (0 rAF microtask fast-path)
      assertAllStillEnteringWithoutDetach('frame1-microtask');

      // Frame 2 & Frame 3: flush rAF + trigger full primary sync via resize while style.opacity is STILL '0'!
      raf!.flushAll(10);
      assertAllStillEnteringWithoutDetach('frame2-raf');

      window.dispatchEvent(new Event('resize'));
      raf!.flushAll(10);
      assertAllStillEnteringWithoutDetach('frame3-resize-primary-sync');

      // Frame 4: settle via fallback timeout while still keeping exact same leaf-plates and fade-host locks
      vi.advanceTimersByTime(500);
      for (const host of [ovSingle, ovCards, menuOpen, menuNoOpen, popOpen, popNoOpen]) {
        expect(host.getAttribute('data-apogee-popup-phase')).toBeNull();
        expect(host.hasAttribute('data-apogee-popup-fade-host')).toBe(true);
      }
      expect(ovSingle.querySelector(':scope > [data-apogee-glass-plate="1"]')).toBe(ovSinglePlate);
      expect(ovCard1.querySelector(':scope > [data-apogee-glass-plate="1"]')).toBe(ovCard1Plate);
      expect(ovCard2.querySelector(':scope > [data-apogee-glass-plate="1"]')).toBe(ovCard2Plate);
      expect(menuOpen.querySelector(':scope > [data-apogee-glass-plate="1"]')).toBe(menuOpenPlate);
      expect(menuNoOpen.querySelector(':scope > [data-apogee-glass-plate="1"]')).toBe(menuNoOpenPlate);
      expect(popOpen.querySelector(':scope > [data-apogee-glass-plate="1"]')).toBe(popOpenPlate);
      expect(popNoOpen.querySelector(':scope > [data-apogee-glass-plate="1"]')).toBe(popNoOpenPlate);
      assertZeroNestedSoftGlass();
    } finally {
      svgCanvasMock.restore();
      vi.useRealTimers();
    }
  });

  it('26. adversarial counter-cases: theme-optics strictly detaches already-attached popups on hidden, display:none, visibility:hidden, data-closed, data-state="closed", or sub-8px rect, and never attaches un-attached plain opacity:0 popups', async () => {
    const svgCanvasMock = installSvgCanvas2DMock();
    try {
      const dom = mountAntigravityWorkbenchDom();
      mockRect(document.body, { top: 0, left: 0, width: 1911, height: 1002 });

      const portal = document.createElement('div');
      portal.setAttribute('data-base-ui-portal', '');
      document.body.appendChild(portal);

      const cfg = makeDefaultConfig({
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(20);
      await flushMicrotasks();
      raf!.flushAll(20);

      // A. Un-attached plain opacity: 0 Overview (single & cards), Menu, Popover WITHOUT data-starting-style/data-open
      const plainOvSingle = document.createElement('div');
      plainOvSingle.setAttribute('data-testid', 'overview-panel-host-sibling');
      plainOvSingle.style.opacity = '0';
      mockRect(plainOvSingle, { top: 58, left: 1571, width: 320, height: 300 });
      const plainOvSinglePanel = document.createElement('div');
      plainOvSinglePanel.setAttribute('data-testid', 'overview-panel');
      plainOvSinglePanel.setAttribute('data-layout', 'single');
      plainOvSingle.appendChild(plainOvSinglePanel);
      dom.mainBody.appendChild(plainOvSingle);

      const plainOvCards = document.createElement('div');
      plainOvCards.setAttribute('data-testid', 'overview-panel-host-sibling');
      plainOvCards.style.opacity = '0';
      mockRect(plainOvCards, { top: 58, left: 1180, width: 320, height: 300 });
      const plainOvCardsPanel = document.createElement('div');
      plainOvCardsPanel.setAttribute('data-testid', 'overview-panel');
      plainOvCardsPanel.setAttribute('data-layout', 'cards');
      const plainOvCard = document.createElement('div');
      plainOvCard.setAttribute('data-testid', 'overview-panel-overview-card');
      mockRect(plainOvCard, { top: 70, left: 1190, width: 300, height: 120 });
      plainOvCardsPanel.appendChild(plainOvCard);
      plainOvCards.appendChild(plainOvCardsPanel);
      dom.mainBody.appendChild(plainOvCards);

      const plainMenu = document.createElement('div');
      plainMenu.setAttribute('role', 'menu');
      plainMenu.style.opacity = '0';
      mockRect(plainMenu, { top: 200, left: 200, width: 220, height: 150 });

      const plainPop = document.createElement('div');
      plainPop.setAttribute('data-popover-popup', '');
      plainPop.style.opacity = '0';
      mockRect(plainPop, { top: 200, left: 460, width: 220, height: 150 });
      portal.append(plainMenu, plainPop);

      await flushMicrotasks();
      raf!.flushAll(10);

      for (const el of [plainOvSingle, plainOvCards, plainOvCard, plainMenu, plainPop]) {
        expect(el.getAttribute('data-apogee-glass-host')).toBeNull();
        expect(el.getAttribute('data-apogee-popup-fade-host')).toBeNull();
        expect(el.querySelector('[data-apogee-glass-plate="1"]')).toBeNull();
      }

      // B. Already-attached popups (in entering phase with opacity: 0) that then hit disqualifying counter-cases
      const attachEnteringMenu = async () => {
        const el = document.createElement('div');
        el.setAttribute('role', 'menu');
        el.setAttribute('data-open', '');
        el.setAttribute('data-starting-style', '');
        el.style.opacity = '0';
        mockRect(el, { top: 240, left: 240, width: 220, height: 150 });
        portal.appendChild(el);
        await flushMicrotasks();
        el.removeAttribute('data-starting-style');
        await flushMicrotasks();
        expect(el.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        expect(el.getAttribute('data-apogee-popup-phase')).toBe('entering');
        return el;
      };

      const attachEnteringPopover = async () => {
        const el = document.createElement('div');
        el.setAttribute('data-popover-popup', '');
        el.setAttribute('data-open', '');
        el.setAttribute('data-starting-style', '');
        el.style.opacity = '0';
        mockRect(el, { top: 420, left: 240, width: 240, height: 150 });
        portal.appendChild(el);
        await flushMicrotasks();
        el.removeAttribute('data-starting-style');
        await flushMicrotasks();
        expect(el.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        expect(el.getAttribute('data-apogee-popup-phase')).toBe('entering');
        return el;
      };

      const attachEnteringBodyOverview = async (layout: 'single' | 'cards') => {
        const host = document.createElement('div');
        host.setAttribute('data-testid', 'overview-panel-host-overlay');
        host.setAttribute('data-starting-style', '');
        host.style.opacity = '0';
        mockRect(host, { top: 58, left: 820, width: 320, height: 280 });
        const panel = document.createElement('div');
        panel.setAttribute('data-testid', 'overview-panel');
        panel.setAttribute('data-layout', layout);
        const card = document.createElement('div');
        card.setAttribute('data-testid', 'overview-panel-overview-card');
        mockRect(card, { top: 70, left: 830, width: 300, height: 120 });
        panel.appendChild(card);
        host.appendChild(panel);
        document.body.appendChild(host);
        await flushMicrotasks();
        host.removeAttribute('data-starting-style');
        await flushMicrotasks();
        expect(host.getAttribute('data-apogee-popup-phase')).toBe('entering');
        if (layout === 'single') {
          expect(host.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        } else {
          expect(card.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        }
        return { host, card };
      };

      const assertCleanlyDetached = (el: HTMLElement, label: string) => {
        expect(el.querySelector('[data-apogee-glass-plate="1"]'), `${label}: plate`).toBeNull();
        expect(el.getAttribute('data-apogee-glass-host'), `${label}: glass-host`).toBeNull();
        expect(el.getAttribute('data-apogee-glass-role'), `${label}: glass-role`).toBeNull();
        expect(el.getAttribute('data-apogee-popup-fade-host'), `${label}: fade-host`).toBeNull();
        expect(el.getAttribute('data-apogee-popup-timing'), `${label}: timing`).toBeNull();
        expect(el.getAttribute('data-apogee-popup-phase'), `${label}: phase`).toBeNull();
      };

      const mHidden = await attachEnteringMenu();
      const mDisplayNone = await attachEnteringMenu();
      const mVisHidden = await attachEnteringMenu();
      const mClosed = await attachEnteringMenu();
      const mStateClosed = await attachEnteringMenu();
      const mSub8 = await attachEnteringMenu();

      const pHidden = await attachEnteringPopover();
      const pDisplayNone = await attachEnteringPopover();
      const pClosed = await attachEnteringPopover();
      const pStateClosed = await attachEnteringPopover();

      const ovHidden = await attachEnteringBodyOverview('single');
      const ovDisplayNone = await attachEnteringBodyOverview('single');
      const ovVisHidden = await attachEnteringBodyOverview('cards');
      const ovClosed = await attachEnteringBodyOverview('cards');
      const ovStateClosed = await attachEnteringBodyOverview('single');
      const ovSub8 = await attachEnteringBodyOverview('single');

      mHidden.hidden = true;
      mDisplayNone.style.display = 'none';
      mVisHidden.style.visibility = 'hidden';
      mClosed.setAttribute('data-closed', '');
      mStateClosed.setAttribute('data-state', 'closed');
      mockRect(mSub8, { top: 240, left: 240, width: 7, height: 150 });

      pHidden.hidden = true;
      pDisplayNone.style.display = 'none';
      pClosed.setAttribute('data-closed', '');
      pStateClosed.setAttribute('data-state', 'closed');

      ovHidden.host.hidden = true;
      ovDisplayNone.host.style.display = 'none';
      ovVisHidden.host.style.visibility = 'hidden';
      ovClosed.host.setAttribute('data-closed', '');
      ovStateClosed.host.setAttribute('data-state', 'closed');
      mockRect(ovSub8.host, { top: 58, left: 820, width: 320, height: 7 });

      await flushMicrotasks();
      window.dispatchEvent(new Event('resize'));
      raf!.flushAll(10);

      for (const [label, el] of [
        ['mHidden', mHidden],
        ['mDisplayNone', mDisplayNone],
        ['mVisHidden', mVisHidden],
        ['mClosed', mClosed],
        ['mStateClosed', mStateClosed],
        ['mSub8', mSub8],
        ['pHidden', pHidden],
        ['pDisplayNone', pDisplayNone],
        ['pClosed', pClosed],
        ['pStateClosed', pStateClosed],
        ['ovHidden', ovHidden.host],
        ['ovDisplayNone', ovDisplayNone.host],
        ['ovVisHidden.host', ovVisHidden.host],
        ['ovVisHidden.card', ovVisHidden.card],
        ['ovClosed.host', ovClosed.host],
        ['ovClosed.card', ovClosed.card],
        ['ovStateClosed', ovStateClosed.host],
        ['ovSub8', ovSub8.host],
      ] as const) {
        assertCleanlyDetached(el, label);
      }
    } finally {
      svgCanvasMock.restore();
    }
  });

  it('27. starting -> entering transient opacity:0 on parent Menu + DOM-child Submenu keeps BOTH leaf-plates attached and transitions BOTH to phase="entering"', async () => {
    const svgCanvasMock = installSvgCanvas2DMock();
    try {
      mountAntigravityWorkbenchDom();
      mockRect(document.body, { top: 0, left: 0, width: 1911, height: 1002 });

      const portal = document.createElement('div');
      portal.setAttribute('data-base-ui-portal', '');
      document.body.appendChild(portal);

      const cfg = makeDefaultConfig({
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(20);
      await flushMicrotasks();
      raf!.flushAll(20);

      const parentMenu = document.createElement('div');
      parentMenu.setAttribute('role', 'menu');
      parentMenu.setAttribute('data-open', '');
      parentMenu.setAttribute('data-starting-style', '');
      parentMenu.style.opacity = '0';
      parentMenu.style.borderRadius = '10px';
      mockRect(parentMenu, { top: 300, left: 400, width: 280, height: 220 });

      const childSubmenu = document.createElement('div');
      childSubmenu.setAttribute('role', 'menu');
      childSubmenu.setAttribute('data-open', '');
      childSubmenu.setAttribute('data-starting-style', '');
      childSubmenu.style.opacity = '0';
      childSubmenu.style.borderRadius = '10px';
      mockRect(childSubmenu, { top: 320, left: 684, width: 180, height: 120 });

      parentMenu.appendChild(childSubmenu);
      portal.appendChild(parentMenu);
      await flushMicrotasks();

      const parentPlate = parentMenu.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
      const childPlate = childSubmenu.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
      expect(parentPlate).not.toBeNull();
      expect(childPlate).not.toBeNull();
      expect(parentMenu.getAttribute('data-apogee-popup-phase')).toBe('starting');
      expect(childSubmenu.getAttribute('data-apogee-popup-phase')).toBe('starting');

      // Host removes data-starting-style on BOTH while style.opacity is STILL '0'
      parentMenu.removeAttribute('data-starting-style');
      childSubmenu.removeAttribute('data-starting-style');
      await flushMicrotasks();

      expect(parentMenu.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(parentMenu.getAttribute('data-apogee-popup-phase')).toBe('entering');
      expect(parentMenu.querySelector(':scope > [data-apogee-glass-plate="1"]')).toBe(parentPlate);

      expect(childSubmenu.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(childSubmenu.getAttribute('data-apogee-popup-fade-host')).toBe('self');
      expect(childSubmenu.getAttribute('data-apogee-popup-phase')).toBe('entering');
      expect(childSubmenu.querySelector(':scope > [data-apogee-glass-plate="1"]')).toBe(childPlate);
    } finally {
      svgCanvasMock.restore();
    }
  });

  function installScopedResizeObserver() {
    const origRO = globalThis.ResizeObserver;
    const origWinRO = window.ResizeObserver;
    const instances = new Set<ScopedMockRO>();

    class ScopedMockRO implements ResizeObserver {
      readonly cb: ResizeObserverCallback;
      readonly observed = new Set<Element>();

      constructor(cb: ResizeObserverCallback) {
        this.cb = cb;
        instances.add(this);
      }

      observe(target: Element): void {
        this.observed.add(target);
      }

      unobserve(target: Element): void {
        this.observed.delete(target);
      }

      disconnect(): void {
        this.observed.clear();
        instances.delete(this);
      }
    }

    globalThis.ResizeObserver = ScopedMockRO as unknown as typeof ResizeObserver;
    (window as unknown as Record<string, unknown>).ResizeObserver = ScopedMockRO;

    const makeEntry = (el: Element, width?: number, height?: number): ResizeObserverEntry => {
      const rect = el.getBoundingClientRect();
      const w = width ?? rect.width;
      const h = height ?? rect.height;
      return {
        target: el,
        borderBoxSize: [{ inlineSize: w, blockSize: h }],
        contentBoxSize: [{ inlineSize: w, blockSize: h }],
        contentRect: {
          x: 0,
          y: 0,
          top: 0,
          left: 0,
          width: w,
          height: h,
          right: w,
          bottom: h,
          toJSON: () => ({}),
        },
      } as unknown as ResizeObserverEntry;
    };

    return {
      isObserved(el: Element): boolean {
        for (const inst of instances) {
          if (inst.observed.has(el)) return true;
        }
        return false;
      },
      trigger(el: Element, width?: number, height?: number): void {
        const entry = makeEntry(el, width, height);
        for (const inst of Array.from(instances)) {
          if (inst.observed.has(el)) {
            inst.cb([entry], inst as unknown as ResizeObserver);
          }
        }
      },
      triggerBatch(items: ReadonlyArray<{ el: Element; width?: number; height?: number }>): void {
        const built = items.map((item) => ({ el: item.el, entry: makeEntry(item.el, item.width, item.height) }));
        for (const inst of Array.from(instances)) {
          const matched: ResizeObserverEntry[] = [];
          for (const item of built) {
            if (inst.observed.has(item.el)) {
              matched.push(item.entry);
            }
          }
          if (matched.length > 0) {
            inst.cb(matched, inst as unknown as ResizeObserver);
          }
        }
      },
      restore(): void {
        instances.clear();
        globalThis.ResizeObserver = origRO;
        (window as unknown as Record<string, unknown>).ResizeObserver = origWinRO;
      },
    };
  }

  function installThemeWaapiMock(opts?: {
    onAnimate?: (
      el: HTMLElement,
      keyframes: Keyframe[],
      options?: number | KeyframeAnimationOptions
    ) => void;
  }) {
    const origDesc = Object.getOwnPropertyDescriptor(Element.prototype, 'animate');
    const calls: Array<{
      element: HTMLElement;
      keyframes: Keyframe[];
      options: KeyframeAnimationOptions | number | undefined;
      cancelled: boolean;
      finished: boolean;
      triggerFinish(): void;
      triggerCancel(): void;
    }> = [];

    const animateImpl = function (
      this: HTMLElement,
      keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
      options?: number | KeyframeAnimationOptions
    ): Animation {
      const kfArray = Array.isArray(keyframes) ? keyframes : [];
      opts?.onAnimate?.(this, kfArray, options);
      const animObj: {
        playState: string;
        onfinish: ((ev: AnimationPlaybackEvent) => void) | null;
        oncancel: ((ev: AnimationPlaybackEvent) => void) | null;
        cancel: () => void;
        finish: () => void;
      } = {
        playState: 'running',
        onfinish: null,
        oncancel: null,
        cancel() {
          if (rec.cancelled) return;
          rec.cancelled = true;
          animObj.playState = 'idle';
          animObj.oncancel?.({} as AnimationPlaybackEvent);
        },
        finish() {
          if (rec.finished || rec.cancelled) return;
          rec.finished = true;
          animObj.playState = 'finished';
          animObj.onfinish?.({} as AnimationPlaybackEvent);
        },
      };
      const rec = {
        element: this,
        keyframes: kfArray,
        options,
        cancelled: false,
        finished: false,
        triggerFinish: () => animObj.finish(),
        triggerCancel: () => animObj.cancel(),
      };
      calls.push(rec);
      return animObj as unknown as Animation;
    };

    Object.defineProperty(Element.prototype, 'animate', {
      configurable: true,
      value: animateImpl,
    });

    return {
      calls,
      restore() {
        if (origDesc) {
          Object.defineProperty(Element.prototype, 'animate', origDesc);
        } else {
          delete (Element.prototype as unknown as Record<string, unknown>).animate;
        }
      },
    };
  }

  function mockLayoutAndRect(
    el: HTMLElement,
    rect: { top: number; left: number; width: number; height: number }
  ): void {
    Object.defineProperty(el, 'offsetWidth', { configurable: true, get: () => rect.width });
    Object.defineProperty(el, 'offsetHeight', { configurable: true, get: () => rect.height });
    mockRect(el, rect);
  }

  it('28. decoupled aux-pane-split ResizeObserver fast-path avoids ALL full DOM collector scans and performs only coalesced point-light position invalidation', async () => {
    const ro = installScopedResizeObserver();
    const svgCanvasMock = installSvgCanvas2DMock();
    try {
      const dom = mountAntigravityWorkbenchDom();

      const sidebarSplit = document.createElement('div');
      sidebarSplit.setAttribute('data-testid', 'sidebar-split');
      const leftPane = document.createElement('div');
      leftPane.appendChild(dom.sidebarNav);
      mockRect(leftPane, { top: 0, left: 0, width: 315, height: 1002 });

      const auxSplit = document.createElement('div');
      auxSplit.setAttribute('data-testid', 'aux-pane-split');
      const auxMain = document.createElement('div');
      const auxPane = document.createElement('aside');
      mockRect(auxMain, { top: 46, left: 316, width: 1295, height: 956 });
      mockRect(auxPane, { top: 46, left: 1611, width: 300, height: 956 });
      auxMain.append(dom.convView, dom.composerOuter);
      auxSplit.append(auxMain, auxPane);
      dom.mainBody.replaceChildren(auxSplit);

      dom.insetShell.replaceChildren(sidebarSplit);
      sidebarSplit.append(leftPane, dom.sheet);

      const cfg = makeDefaultConfig({
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg });
      const ac = trackAc();

      // Mirror real Chromium CSS layout for dynamically created #apogee-region-a-glass in happy-dom
      const origAttachSurface = SoftGlassEngine.prototype.attachSurface;
      vi.spyOn(SoftGlassEngine.prototype, 'attachSurface').mockImplementation(function (
        this: SoftGlassEngine,
        el,
        opts
      ) {
        if (el.id === REGION_A_GLASS_ID) {
          Object.defineProperty(el, 'getBoundingClientRect', {
            configurable: true,
            value: () => {
              const w = Number.parseFloat(el.style.width) || 0;
              const hPx = Number.parseFloat(el.style.height) || 0;
              return {
                top: 0,
                left: 0,
                width: w,
                height: hPx,
                right: w,
                bottom: hPx,
                x: 0,
                y: 0,
                toJSON: () => ({ top: 0, left: 0, width: w, height: hPx }),
              };
            },
          });
        }
        return origAttachSurface.call(this, el, opts);
      });

      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(20);
      await flushMicrotasks();
      raf!.flushAll(20);
      expect(raf!.pendingCount()).toBe(0);
      expect(ro.isObserved(auxPane)).toBe(true);
      expect(ro.isObserved(auxMain)).toBe(true);

      const collectSoftGlassSpy = vi.spyOn(h.host, 'collectSoftGlassTargets');
      const collectScrimSpy = vi.spyOn(h.host, 'collectStageScrimOverlays');
      const collectClearSpy = vi.spyOn(h.host, 'collectCanvasBackdropClearTargets');
      const collectBorderSpy = vi.spyOn(h.host, 'collectRegionBBorderTargets');
      const collectSidebarSpy = vi.spyOn(h.host, 'collectSidebarAccentHighlights');
      const collectFadeSpy = vi.spyOn(h.host, 'collectPopupFadeHosts');
      const collectOccluderSpy = vi.spyOn(h.host, 'collectNonGlassModalOccluders');
      const measureRegionASpy = vi.spyOn(h.host, 'measureRegionAFrame');

      const engine = getSharedSoftGlassEngine(document);
      const notifyPosSpy = vi.spyOn(engine, 'notifySurfacePositionChanged');
      const regionA = document.getElementById(REGION_A_GLASS_ID)!;

      try {
        // Clear all spies after mount settle
        for (const spy of [
          collectSoftGlassSpy,
          collectScrimSpy,
          collectClearSpy,
          collectBorderSpy,
          collectSidebarSpy,
          collectFadeSpy,
          collectOccluderSpy,
          measureRegionASpy,
          notifyPosSpy,
        ]) {
          spy.mockClear();
        }

        // Fire a 5-event burst of aux-pane-split ResizeObserver notifications in the same frame
        for (let i = 1; i <= 5; i += 1) {
          const auxW = 300 + i * 20;
          mockRect(auxMain, { top: 46, left: 316, width: 1595 - auxW, height: 956 });
          mockRect(auxPane, { top: 46, left: 1911 - auxW, width: auxW, height: 956 });
          ro.trigger(auxPane, auxW, 956);
          ro.trigger(auxMain, 1595 - auxW, 956);
        }

        // Coalesced into a single deferred rAF flush
        const flushes = raf!.flushAll(20);
        await flushMicrotasks();
        expect(raf!.pendingCount()).toBe(0);
        expect(flushes).toBeLessThanOrEqual(2);

        // ZERO full DOM collector scans & ZERO Region A re-measurement during aux-pane-split sash drag!
        expect(collectSoftGlassSpy).not.toHaveBeenCalled();
        expect(collectScrimSpy).not.toHaveBeenCalled();
        expect(collectClearSpy).not.toHaveBeenCalled();
        expect(collectBorderSpy).not.toHaveBeenCalled();
        expect(collectSidebarSpy).not.toHaveBeenCalled();
        expect(collectFadeSpy).not.toHaveBeenCalled();
        expect(collectOccluderSpy).not.toHaveBeenCalled();
        expect(measureRegionASpy).not.toHaveBeenCalled();

        // Point-light position invalidation WAS called (and coalesced, not 10x per burst!)
        expect(notifyPosSpy).toHaveBeenCalledTimes(1);
        expect(regionA.getAttribute('data-apogee-glass-resizing')).toBeNull();
      } finally {
        releaseSharedSoftGlassEngine(document);
      }
    } finally {
      svgCanvasMock.restore();
      ro.restore();
    }
  });

  it('29. decoupled sidebar-split ResizeObserver fast-path skips full DOM collector scans and mutates Region A parametric l-panel <filter> in-place with 0 PNG encodes & 0 proxy elements', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const ro = installScopedResizeObserver();
    const svgCanvasMock = installSvgCanvas2DMock();
    try {
      const dom = mountAntigravityWorkbenchDom();

      const sidebarSplit = document.createElement('div');
      sidebarSplit.setAttribute('data-testid', 'sidebar-split');
      const leftPane = document.createElement('div');
      leftPane.appendChild(dom.sidebarNav);
      mockRect(leftPane, { top: 0, left: 0, width: 315, height: 1002 });

      const auxSplit = document.createElement('div');
      auxSplit.setAttribute('data-testid', 'aux-pane-split');
      const auxMain = document.createElement('div');
      const auxPane = document.createElement('aside');
      mockRect(auxMain, { top: 46, left: 316, width: 1295, height: 956 });
      mockRect(auxPane, { top: 46, left: 1611, width: 300, height: 956 });
      auxMain.append(dom.convView, dom.composerOuter);
      auxSplit.append(auxMain, auxPane);
      dom.mainBody.replaceChildren(auxSplit);

      dom.insetShell.replaceChildren(sidebarSplit);
      sidebarSplit.append(leftPane, dom.sheet);

      const cfg = makeDefaultConfig({
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg });
      const ac = trackAc();

      let regionAHandle: SurfaceHandle | null = null;
      const origAttachSurface = SoftGlassEngine.prototype.attachSurface;
      vi.spyOn(SoftGlassEngine.prototype, 'attachSurface').mockImplementation(function (
        this: SoftGlassEngine,
        el,
        opts
      ) {
        if (el.id === REGION_A_GLASS_ID) {
          Object.defineProperty(el, 'getBoundingClientRect', {
            configurable: true,
            value: () => {
              const w = Number.parseFloat(el.style.width) || 0;
              const hPx = Number.parseFloat(el.style.height) || 0;
              return {
                top: 0,
                left: 0,
                width: w,
                height: hPx,
                right: w,
                bottom: hPx,
                x: 0,
                y: 0,
                toJSON: () => ({ top: 0, left: 0, width: w, height: hPx }),
              };
            },
          });
        }
        const handle = origAttachSurface.call(this, el, opts);
        if (el.id === REGION_A_GLASS_ID) {
          regionAHandle = handle;
        }
        return handle;
      });

      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(20);
      await flushMicrotasks();
      raf!.flushAll(20);
      expect(raf!.pendingCount()).toBe(0);

      const regionA = document.getElementById(REGION_A_GLASS_ID)!;
      expect(regionAHandle).not.toBeNull();
      expect(regionAHandle!.getDiagnostics().parametricActive).toBe(true);
      const initialFilterId = regionAHandle!.getDiagnostics().filterId;
      const initialFilterNode = document.getElementById(initialFilterId)!;
      expect(initialFilterNode).not.toBeNull();
      expect(initialFilterNode.getAttribute('filterUnits')).toBe('userSpaceOnUse');

      const collectSoftGlassSpy = vi.spyOn(h.host, 'collectSoftGlassTargets');
      const collectScrimSpy = vi.spyOn(h.host, 'collectStageScrimOverlays');
      const collectClearSpy = vi.spyOn(h.host, 'collectCanvasBackdropClearTargets');
      const collectBorderSpy = vi.spyOn(h.host, 'collectRegionBBorderTargets');
      const collectSidebarSpy = vi.spyOn(h.host, 'collectSidebarAccentHighlights');
      const collectFadeSpy = vi.spyOn(h.host, 'collectPopupFadeHosts');
      const collectOccluderSpy = vi.spyOn(h.host, 'collectNonGlassModalOccluders');
      const collectUnlockSpy = vi.spyOn(h.host, 'collectBackdropUnlockScrollers');
      const measureRegionASpy = vi.spyOn(h.host, 'measureRegionAFrame');
      const toDataUrlSpy = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL');

      for (const spy of [
        collectSoftGlassSpy,
        collectScrimSpy,
        collectClearSpy,
        collectBorderSpy,
        collectSidebarSpy,
        collectFadeSpy,
        collectOccluderSpy,
        collectUnlockSpy,
        measureRegionASpy,
        toDataUrlSpy,
      ]) {
        spy.mockClear();
      }

      // Simulate 3 sidebar sash drag frames firing BOTH leftPane and dom.sheet each frame
      for (const nextSidebarW of [275, 245, 215]) {
        const sheetLeft = nextSidebarW + 1;
        const sheetW = 1911 - sheetLeft;
        mockRect(leftPane, { top: 0, left: 0, width: nextSidebarW, height: 1002 });
        mockRect(dom.sidebarNav, { top: 0, left: 0, width: nextSidebarW, height: 1002 });
        mockRect(dom.sheet, { top: 0, left: sheetLeft, width: sheetW, height: 1002 });
        mockRect(dom.header, { top: 0, left: sheetLeft, width: sheetW, height: 46 });

        measureRegionASpy.mockClear();
        ro.trigger(leftPane, nextSidebarW, 1002);
        ro.trigger(dom.sheet, sheetW, 1002);

        // Flush single rAF frame
        raf!.flushNext();

        // Single Region A pass per frame, full parametric filter mutated in-place with ZERO proxy attrs/elements!
        expect(measureRegionASpy).toHaveBeenCalledTimes(1);
        expect(regionAHandle!.getDiagnostics().parametricActive).toBe(true);
        expect(regionAHandle!.getDiagnostics().filterId).toBe(initialFilterId);
        expect(document.getElementById(initialFilterId)).toBe(initialFilterNode);
        expect(initialFilterNode.getAttribute('filterUnits')).toBe('userSpaceOnUse');
        expect(regionA.getAttribute('data-apogee-glass-resizing')).toBeNull();
        expect(regionA.getAttribute('data-apogee-glass-rim-proxy-active')).toBeNull();
        expect(
          document.querySelectorAll(
            '[data-apogee-glass-bevel-proxy], [data-apogee-glass-rim-proxy], [data-apogee-glass-spec-proxy]'
          )
        ).toHaveLength(0);
      }

      // ZERO full 12-collector scans and ZERO toDataURL PNG encodes across the entire sidebar drag!
      expect(collectSoftGlassSpy).not.toHaveBeenCalled();
      expect(collectScrimSpy).not.toHaveBeenCalled();
      expect(collectClearSpy).not.toHaveBeenCalled();
      expect(collectBorderSpy).not.toHaveBeenCalled();
      expect(collectSidebarSpy).not.toHaveBeenCalled();
      expect(collectFadeSpy).not.toHaveBeenCalled();
      expect(collectOccluderSpy).not.toHaveBeenCalled();
      expect(collectUnlockSpy).not.toHaveBeenCalled();
      expect(toDataUrlSpy).not.toHaveBeenCalled();

      // Full Soft Glass clipPath tracks immediately with 0ms lag
      expect(regionA.style.clipPath).toContain('216');

      // Sidebar animated transition + transitionend keeps full parametric optics with 0 encodes & sameFilterId
      mockRect(leftPane, { top: 0, left: 0, width: 260, height: 1002 });
      mockRect(dom.sidebarNav, { top: 0, left: 0, width: 260, height: 1002 });
      mockRect(dom.sheet, { top: 0, left: 261, width: 1650, height: 1002 });
      mockRect(dom.header, { top: 0, left: 261, width: 1650, height: 46 });
      ro.trigger(leftPane, 260, 1002);
      raf!.flushNext();
      leftPane.dispatchEvent(new Event('transitionend', { bubbles: true }));
      raf!.flushAll(20);
      await flushMicrotasks();

      expect(toDataUrlSpy).not.toHaveBeenCalled();
      expect(regionAHandle!.getDiagnostics().parametricActive).toBe(true);
      expect(regionAHandle!.getDiagnostics().filterId).toBe(initialFilterId);
      expect(regionA.style.clipPath).toContain('261');
      expect(raf!.pendingCount()).toBe(0);
    } finally {
      svgCanvasMock.restore();
      ro.restore();
      vi.useRealTimers();
    }
  });

  it('30. attaches SmoothHeight strictly to composer (composer-flex), menu/popover/overview (overflow-clip), excludes user-bubble & Region A, and keeps full parametric Soft Glass active throughout animation & settle', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const ro = installScopedResizeObserver();
    const waapi = installThemeWaapiMock();
    const svgCanvasMock = installSvgCanvas2DMock();
    try {
      const dom = mountAntigravityWorkbenchDom();
      mockLayoutAndRect(dom.composerCard, { top: 880, left: 480, width: 960, height: 132 });
      mockLayoutAndRect(dom.bubble, { top: 180, left: 520, width: 720, height: 64 });

      const portal = document.createElement('div');
      portal.setAttribute('data-base-ui-portal', '');

      const menu = document.createElement('div');
      menu.setAttribute('role', 'menu');
      menu.className = 'agy-overlay surface-glass';
      menu.style.borderRadius = '10px';
      menu.style.overflow = 'auto';
      mockLayoutAndRect(menu, { top: 420, left: 450, width: 320, height: 220 });

      const popover = document.createElement('div');
      popover.setAttribute('data-popover-popup', '');
      popover.className = 'agy-overlay surface-glass';
      popover.style.borderRadius = '8px';
      mockLayoutAndRect(popover, { top: 500, left: 900, width: 280, height: 180 });

      portal.append(menu, popover);

      const overviewHost = document.createElement('div');
      overviewHost.setAttribute('data-testid', 'overview-panel-host-sibling');
      overviewHost.style.borderRadius = '12px';
      mockLayoutAndRect(overviewHost, { top: 58, left: 1571, width: 320, height: 300 });
      const overviewPanel = document.createElement('div');
      overviewPanel.setAttribute('data-testid', 'overview-panel');
      overviewPanel.setAttribute('data-layout', 'single');
      const overviewCard = document.createElement('div');
      overviewCard.setAttribute('data-testid', 'overview-panel-overview-card');
      overviewCard.style.borderRadius = '16px';
      mockLayoutAndRect(overviewCard, { top: 70, left: 1580, width: 300, height: 190 });
      overviewPanel.appendChild(overviewCard);
      overviewHost.appendChild(overviewPanel);
      dom.mainBody.appendChild(overviewHost);
      document.body.appendChild(portal);

      const handlesByPlate = new WeakMap<HTMLElement, SurfaceHandle>();
      const origAttachSurface = SoftGlassEngine.prototype.attachSurface;
      vi.spyOn(SoftGlassEngine.prototype, 'attachSurface').mockImplementation(function (
        this: SoftGlassEngine,
        el,
        opts
      ) {
        const handle = origAttachSurface.call(this, el, opts);
        handlesByPlate.set(el, handle);
        return handle;
      });

      const cfg = makeDefaultConfig({
        theme: { motion: 'precision' },
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg });
      const ac = trackAc();

      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(20);
      await flushMicrotasks();
      raf!.flushAll(20);
      expect(waapi.calls).toHaveLength(0);

      const assertSmoothHeightRole = (
        el: HTMLElement,
        expectedMode: 'composer-flex' | 'overflow-clip',
        width: number,
        nextHeight: number,
        label: string
      ) => {
        const plate = el.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]')!;
        expect(plate, `${label}: leaf-plate`).not.toBeNull();
        const handle = handlesByPlate.get(plate)!;
        expect(handle, `${label}: captured SurfaceHandle`).toBeDefined();
        expect(handle.getDiagnostics().parametricActive, `${label}: initially parametric`).toBe(true);

        const beforeCalls = waapi.calls.length;
        const rect = el.getBoundingClientRect();
        mockLayoutAndRect(el, { top: rect.top, left: rect.left, width, height: nextHeight });
        mockLayoutAndRect(plate, { top: rect.top, left: rect.left, width, height: nextHeight });
        ro.trigger(el, width, nextHeight);

        expect(waapi.calls.length, `${label}: WAAPI started`).toBe(beforeCalls + 1);
        expect(waapi.calls[beforeCalls].element).toBe(el);
        expect(el.getAttribute('data-apogee-smooth-height'), `${label}: smooth-height attr`).toBe('1');
        expect(el.getAttribute('data-apogee-smooth-height-mode'), `${label}: clipMode`).toBe(expectedMode);
        if (expectedMode === 'overflow-clip') {
          expect(el.style.getPropertyValue('overflow'), `${label}: overflow clip`).toBe('clip');
        }

        // Full parametric Soft Glass stays active throughout WAAPI animation with ZERO legacy proxy markers!
        expect(handle.getDiagnostics().parametricActive, `${label}: parametric during glide`).toBe(true);
        expect(plate.getAttribute('data-apogee-glass-resizing'), `${label}: no resizing attr`).toBeNull();
        expect(
          el.querySelector(
            '[data-apogee-glass-bevel-proxy], [data-apogee-glass-rim-proxy], [data-apogee-glass-spec-proxy]'
          ),
          `${label}: zero proxy siblings`
        ).toBeNull();

        // Settle WAAPI animation -> attributes cleared, settled geometry synced cleanly on full parametric filter
        waapi.calls[beforeCalls].triggerFinish();
        raf!.flushAll(20);
        expect(el.getAttribute('data-apogee-smooth-height'), `${label}: cleared attr`).toBeNull();
        expect(el.style.height, `${label}: zero inline height residue`).toBe('');
        expect(handle.getDiagnostics().parametricActive, `${label}: parametric after settle`).toBe(true);
        expect(handle.getDiagnostics().height, `${label}: settled height synced`).toBe(nextHeight);
        assertHasSvgBackdropFilter(plate, `${label}-settled`);
      };

      // Opted-in roles: composer, menu, popover, overview (single)
      assertSmoothHeightRole(dom.composerCard, 'composer-flex', 960, 156, 'composer');
      assertSmoothHeightRole(menu, 'overflow-clip', 320, 290, 'menu');
      expect(menu.style.overflow).toBe('auto');
      assertSmoothHeightRole(popover, 'overflow-clip', 280, 230, 'popover');
      assertSmoothHeightRole(overviewHost, 'overflow-clip', 320, 410, 'overview-single');

      // Switch Overview to `cards` layout -> inner card gets SmoothHeight ('overflow-clip'), outer host does NOT!
      overviewPanel.setAttribute('data-layout', 'cards');
      await flushMicrotasks();
      raf!.flushAll(20);
      assertSmoothHeightRole(overviewCard, 'overflow-clip', 300, 250, 'overview-card');

      const callsAfterOptedIn = waapi.calls.length;
      // Outer overviewHost (no longer a glass surface in cards mode) MUST NOT trigger SmoothHeight
      mockLayoutAndRect(overviewHost, { top: 58, left: 1571, width: 320, height: 480 });
      ro.trigger(overviewHost, 320, 480);
      expect(waapi.calls.length).toBe(callsAfterOptedIn);

      // Non-opted-in surfaces: user-bubble and Region A MUST NEVER attach SmoothHeight!
      mockLayoutAndRect(dom.bubble, { top: 180, left: 520, width: 720, height: 140 });
      ro.trigger(dom.bubble, 720, 140);
      expect(dom.bubble.getAttribute('data-apogee-smooth-height')).toBeNull();

      const regionA = document.getElementById(REGION_A_GLASS_ID)!;
      mockLayoutAndRect(regionA, { top: 0, left: 0, width: 1911, height: 1080 });
      ro.trigger(regionA, 1911, 1080);
      expect(regionA.getAttribute('data-apogee-smooth-height')).toBeNull();

      expect(waapi.calls.length).toBe(callsAfterOptedIn);
      assertZeroNestedSoftGlass();
    } finally {
      svgCanvasMock.restore();
      waapi.restore();
      ro.restore();
      vi.useRealTimers();
    }
  });

  it('31. SmoothHeight honors cfg.theme.motion === "off" (cancels immediately & re-enables on restore) and leaves ZERO attributes/styles/listeners on element detach or plugin abort', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const ro = installScopedResizeObserver();
    const waapi = installThemeWaapiMock();
    const svgCanvasMock = installSvgCanvas2DMock();
    try {
      const dom = mountAntigravityWorkbenchDom();
      mockLayoutAndRect(dom.composerCard, { top: 880, left: 480, width: 960, height: 80 });

      const portal = document.createElement('div');
      portal.setAttribute('data-base-ui-portal', '');

      const menu = document.createElement('div');
      menu.setAttribute('role', 'menu');
      menu.className = 'agy-overlay surface-glass';
      menu.style.borderRadius = '10px';
      menu.style.overflow = 'auto';
      mockLayoutAndRect(menu, { top: 420, left: 450, width: 320, height: 220 });

      const popover = document.createElement('div');
      popover.setAttribute('data-popover-popup', '');
      popover.className = 'agy-overlay surface-glass';
      popover.style.borderRadius = '8px';
      popover.style.setProperty('overflow', 'scroll', 'important');
      mockLayoutAndRect(popover, { top: 500, left: 900, width: 280, height: 160 });

      portal.append(menu, popover);
      document.body.appendChild(portal);

      const motionOnCfg = makeDefaultConfig({
        theme: { motion: 'precision' },
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: motionOnCfg });
      const ac = trackAc();

      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(20);
      await flushMicrotasks();
      raf!.flushAll(20);

      // 1. Start mid-flight SmoothHeight animations on composer & menu
      mockLayoutAndRect(dom.composerCard, { top: 880, left: 480, width: 960, height: 140 });
      ro.trigger(dom.composerCard, 960, 140);
      mockLayoutAndRect(menu, { top: 420, left: 450, width: 320, height: 280 });
      ro.trigger(menu, 320, 280);

      expect(waapi.calls).toHaveLength(2);
      expect(dom.composerCard.getAttribute('data-apogee-smooth-height')).toBe('1');
      expect(menu.getAttribute('data-apogee-smooth-height')).toBe('1');
      expect(menu.style.getPropertyValue('overflow')).toBe('clip');

      // 2. Switch cfg.theme.motion -> 'off': immediately cancels both & restores inline styles/attrs
      const motionOffCfg = makeDefaultConfig({
        theme: { motion: 'off' },
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      h.setConfig(motionOffCfg);
      themeOpticsPlugin.onConfig?.(motionOffCfg);
      raf!.flushAll(20);

      expect(waapi.calls[0].cancelled).toBe(true);
      expect(waapi.calls[1].cancelled).toBe(true);
      expect(dom.composerCard.getAttribute('data-apogee-smooth-height')).toBeNull();
      expect(dom.composerCard.getAttribute('data-apogee-smooth-height-mode')).toBeNull();
      expect(menu.getAttribute('data-apogee-smooth-height')).toBeNull();
      expect(menu.getAttribute('data-apogee-smooth-height-mode')).toBeNull();
      expect(menu.style.getPropertyValue('overflow')).toBe('auto');

      // Height mutations while motion === 'off' MUST NOT trigger WAAPI animations
      mockLayoutAndRect(dom.composerCard, { top: 880, left: 480, width: 960, height: 200 });
      ro.trigger(dom.composerCard, 960, 200);
      mockLayoutAndRect(menu, { top: 420, left: 450, width: 320, height: 340 });
      ro.trigger(menu, 320, 340);
      expect(waapi.calls).toHaveLength(2);

      // 3. Switch cfg.theme.motion back to 'precision' -> SmoothHeight re-enables cleanly!
      h.setConfig(motionOnCfg);
      themeOpticsPlugin.onConfig?.(motionOnCfg);
      raf!.flushAll(20);

      mockLayoutAndRect(dom.composerCard, { top: 880, left: 480, width: 960, height: 260 });
      ro.trigger(dom.composerCard, 960, 260);
      expect(waapi.calls).toHaveLength(3);
      expect(dom.composerCard.getAttribute('data-apogee-smooth-height')).toBe('1');
      waapi.calls[2].triggerFinish();

      // 4. Element detach mid-animation -> zero attributes, restored overflow+priority, zero dangling listeners
      mockLayoutAndRect(popover, { top: 500, left: 900, width: 280, height: 240 });
      ro.trigger(popover, 280, 240);
      expect(waapi.calls).toHaveLength(4);
      expect(popover.getAttribute('data-apogee-smooth-height')).toBe('1');
      expect(popover.style.getPropertyValue('overflow')).toBe('clip');

      popover.remove();
      await flushMicrotasks();
      raf!.flushAll(20);

      expect(waapi.calls[3].cancelled).toBe(true);
      expect(popover.getAttribute('data-apogee-smooth-height')).toBeNull();
      expect(popover.getAttribute('data-apogee-smooth-height-mode')).toBeNull();
      expect(popover.style.getPropertyValue('overflow')).toBe('scroll');
      expect(popover.style.getPropertyPriority('overflow')).toBe('important');
      expect(popover.style.height).toBe('');

      // Post-detach events on popover trigger 0 animations
      const callsAfterDetach = waapi.calls.length;
      ro.trigger(popover, 280, 310);
      popover.dispatchEvent(new Event('input', { bubbles: true }));
      popover.dispatchEvent(new Event('click', { bubbles: true }));
      raf!.flushAll(10);
      expect(waapi.calls).toHaveLength(callsAfterDetach);

      // 5. Plugin abort mid-animation -> cancels active animations, restores overflow/height, removes all listeners
      mockLayoutAndRect(dom.composerCard, { top: 880, left: 480, width: 960, height: 320 });
      ro.trigger(dom.composerCard, 960, 320);
      mockLayoutAndRect(menu, { top: 420, left: 450, width: 320, height: 400 });
      ro.trigger(menu, 320, 400);
      expect(waapi.calls).toHaveLength(callsAfterDetach + 2);
      expect(dom.composerCard.getAttribute('data-apogee-smooth-height')).toBe('1');
      expect(menu.getAttribute('data-apogee-smooth-height')).toBe('1');

      ac.abort();

      expect(waapi.calls[callsAfterDetach].cancelled).toBe(true);
      expect(waapi.calls[callsAfterDetach + 1].cancelled).toBe(true);
      expect(document.querySelectorAll('[data-apogee-smooth-height], [data-apogee-smooth-height-mode]')).toHaveLength(0);
      expect(menu.style.getPropertyValue('overflow')).toBe('auto');
      expect(menu.style.height).toBe('');
      expect(dom.composerCard.style.height).toBe('');
      expect(getSharedSoftGlassRefCount(document)).toBe(0);

      // Drain any pre-abort DomEventHub frame before verifying post-abort events schedule zero work
      raf!.flushAll(10);
      expect(raf!.pendingCount()).toBe(0);

      // Post-abort RO / input / click events trigger zero animations & zero rAFs
      const callsAfterAbort = waapi.calls.length;
      mockLayoutAndRect(dom.composerCard, { top: 880, left: 480, width: 960, height: 380 });
      ro.trigger(dom.composerCard, 960, 380);
      dom.composerCard.dispatchEvent(new Event('input', { bubbles: true }));
      dom.composerCard.dispatchEvent(new Event('click', { bubbles: true }));
      mockLayoutAndRect(menu, { top: 420, left: 450, width: 320, height: 460 });
      ro.trigger(menu, 320, 460);
      expect(waapi.calls).toHaveLength(callsAfterAbort);
      expect(raf!.pendingCount()).toBe(0);
    } finally {
      svgCanvasMock.restore();
      waapi.restore();
      ro.restore();
      vi.useRealTimers();
    }
  });

  function installSvgAndWebGL2Mock() {
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
    const glByCanvas = new WeakMap<HTMLCanvasElement, WebGL2RenderingContext>();
    const ctx2dByCanvas = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();
    const draws: Array<{
      canvas: HTMLCanvasElement;
      renderRole: number;
      quadRect: [number, number, number, number];
      quadPad: number;
      lightPos: [number, number] | null;
      scissor: [number, number, number, number] | null;
    }> = [];
    let encodeCount = 0;
    let getImageDataCalls = 0;

    HTMLCanvasElement.prototype.getContext = vi.fn(function (
      this: HTMLCanvasElement,
      type: string
    ) {
      const canvas = this;
      if (type === 'webgl2') {
        if (ctx2dByCanvas.has(canvas)) return null;
        const existing = glByCanvas.get(canvas);
        if (existing) return existing;
        let currentRenderRole = 0;
        let currentQuadRect: [number, number, number, number] = [0, 0, 0, 0];
        let currentQuadPad = 0;
        let currentLightPos: [number, number] | null = null;
        let currentScissor: [number, number, number, number] | null = null;
        let nextUniformId = 1;
        const uniformNames = new Map<object, string>();
        const gl = {
          canvas,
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
          getUniformLocation: vi.fn((_prog: WebGLProgram, name: string) => {
            const tok = { id: nextUniformId++, name };
            uniformNames.set(tok, name);
            return tok as unknown as WebGLUniformLocation;
          }),
          useProgram: vi.fn(),
          enable: vi.fn(),
          disable: vi.fn(),
          viewport: vi.fn(),
          scissor: vi.fn((x: number, y: number, w: number, h: number) => {
            currentScissor = [x, y, w, h];
          }),
          clearColor: vi.fn(),
          clear: vi.fn(),
          blendFunc: vi.fn(),
          blendFuncSeparate: vi.fn(),
          getParameter: vi.fn((p: number) => (p === 0x0d33 ? 4096 : 16)),
          uniform1i: vi.fn((loc: WebGLUniformLocation | null, val: number) => {
            if (loc && uniformNames.get(loc) === 'uRenderRole') currentRenderRole = val;
          }),
          uniform1f: vi.fn((loc: WebGLUniformLocation | null, val: number) => {
            if (loc && uniformNames.get(loc) === 'uQuadPad') currentQuadPad = val;
          }),
          uniform2f: vi.fn((loc: WebGLUniformLocation | null, x: number, y: number) => {
            if (loc && uniformNames.get(loc) === 'uLightPos') currentLightPos = [x, y];
          }),
          uniform4f: vi.fn((loc: WebGLUniformLocation | null, x: number, y: number, z: number, w: number) => {
            if (loc && uniformNames.get(loc) === 'uQuadRect') currentQuadRect = [x, y, z, w];
          }),
          uniform4fv: vi.fn(),
          uniform1fv: vi.fn(),
          drawArrays: vi.fn(() => {
            draws.push({
              canvas,
              renderRole: currentRenderRole,
              quadRect: [...currentQuadRect],
              quadPad: currentQuadPad,
              lightPos: currentLightPos ? [...currentLightPos] : null,
              scissor: currentScissor ? [...currentScissor] : null,
            });
          }),
          getExtension: vi.fn(() => ({ loseContext: vi.fn() })),
        } as unknown as WebGL2RenderingContext;
        glByCanvas.set(canvas, gl);
        return gl;
      }
      if (type === '2d') {
        if (glByCanvas.has(canvas)) return null;
        const existing = ctx2dByCanvas.get(canvas);
        if (existing) return existing;
        const makeGrad = () => ({ addColorStop: vi.fn() });
        const ctx2d = {
          canvas,
          globalAlpha: 1,
          globalCompositeOperation: 'source-over',
          fillStyle: '',
          save: vi.fn(),
          restore: vi.fn(),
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
            getImageDataCalls += 1;
            throw new Error('getImageData is strictly forbidden on renderer main thread');
          }),
        } as unknown as CanvasRenderingContext2D;
        ctx2dByCanvas.set(canvas, ctx2d);
        return ctx2d;
      }
      return null;
    }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

    HTMLCanvasElement.prototype.toDataURL = vi.fn(() => {
      encodeCount += 1;
      return `data:image/png;base64,${btoa(`theme-rim-sdf-${encodeCount}`)}`;
    }) as unknown as typeof HTMLCanvasElement.prototype.toDataURL;

    return {
      draws,
      getEncodeCount: () => encodeCount,
      getImageDataCalls: () => getImageDataCalls,
      restore() {
        HTMLCanvasElement.prototype.getContext = origGetContext;
        HTMLCanvasElement.prototype.toDataURL = origToDataURL;
      },
    };
  }

  it('32. SmoothHeight runs full parametric Soft Glass throughout WAAPI animation & settle across Composer, Menu, Popover & Overview (single/cards) with 0 PNG encodes, 0 proxy siblings, plate->localCanvas->content DOM order, and clean finish/abort', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const ro = installScopedResizeObserver();
    const waapi = installThemeWaapiMock();
    const gfx = installSvgAndWebGL2Mock();
    try {
      const dom = mountAntigravityWorkbenchDom();
      const composerContent = document.createElement('textarea');
      composerContent.className = 'composer-input';
      dom.composerCard.appendChild(composerContent);
      // Within-bucket height (132 -> 156 -> 144 -> 156) proves 0 PNG encodes & sameFilterId throughout glide
      mockLayoutAndRect(dom.composerCard, { top: 820, left: 480, width: 960, height: 132 });
      mockLayoutAndRect(dom.bubble, { top: 180, left: 520, width: 720, height: 64 });

      const portal = document.createElement('div');
      portal.setAttribute('data-base-ui-portal', '');
      const menu = document.createElement('div');
      menu.setAttribute('role', 'menu');
      menu.className = 'agy-overlay surface-glass';
      menu.style.borderRadius = '10px';
      menu.style.overflow = 'auto';
      const menuContent = document.createElement('div');
      menuContent.className = 'menu-content';
      menu.appendChild(menuContent);
      mockLayoutAndRect(menu, { top: 420, left: 450, width: 320, height: 220 });

      const popover = document.createElement('div');
      popover.setAttribute('data-popover-popup', '');
      popover.className = 'agy-overlay surface-glass';
      popover.style.borderRadius = '10px';
      popover.style.overflow = 'auto';
      const popoverContent = document.createElement('div');
      popoverContent.className = 'popover-content';
      popover.appendChild(popoverContent);
      mockLayoutAndRect(popover, { top: 460, left: 860, width: 280, height: 180 });

      portal.append(menu, popover);

      const overviewHost = document.createElement('div');
      overviewHost.setAttribute('data-testid', 'overview-panel-host-sibling');
      overviewHost.style.borderRadius = '12px';
      mockLayoutAndRect(overviewHost, { top: 58, left: 1571, width: 320, height: 300 });
      const overviewPanel = document.createElement('div');
      overviewPanel.setAttribute('data-testid', 'overview-panel');
      overviewPanel.setAttribute('data-layout', 'single');
      const overviewCard = document.createElement('div');
      overviewCard.setAttribute('data-testid', 'overview-panel-overview-card');
      overviewCard.style.borderRadius = '16px';
      const overviewCardContent = document.createElement('div');
      overviewCardContent.className = 'overview-card-content';
      overviewCard.appendChild(overviewCardContent);
      mockLayoutAndRect(overviewCard, { top: 72, left: 1581, width: 300, height: 190 });
      overviewPanel.appendChild(overviewCard);
      overviewHost.appendChild(overviewPanel);
      dom.mainBody.appendChild(overviewHost);
      document.body.appendChild(portal);

      const handlesByPlate = new WeakMap<HTMLElement, SurfaceHandle>();
      const origAttachSurface = SoftGlassEngine.prototype.attachSurface;
      vi.spyOn(SoftGlassEngine.prototype, 'attachSurface').mockImplementation(function (
        this: SoftGlassEngine,
        el,
        opts
      ) {
        const handle = origAttachSurface.call(this, el, opts);
        handlesByPlate.set(el, handle);
        return handle;
      });

      const cfg = makeDefaultConfig({
        theme: { motion: 'precision' },
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg });
      const ac = trackAc();

      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(20);
      await flushMicrotasks();
      raf!.flushAll(20);

      const engine = getSharedSoftGlassEngine(document);
      try {
        const cases: Array<{
          label: string;
          container: HTMLElement;
          content: HTMLElement;
          width: number;
          midHeight: number;
          nextHeight: number;
          cursor: [number, number];
        }> = [
          {
            label: 'composer',
            container: dom.composerCard,
            content: composerContent,
            width: 960,
            midHeight: 144,
            nextHeight: 156,
            cursor: [640, 860],
          },
          {
            label: 'menu',
            container: menu,
            content: menuContent,
            width: 320,
            midHeight: 260,
            nextHeight: 296,
            cursor: [540, 500],
          },
          {
            label: 'popover',
            container: popover,
            content: popoverContent,
            width: 280,
            midHeight: 214,
            nextHeight: 248,
            cursor: [940, 520],
          },
          {
            label: 'overview-single',
            container: overviewHost,
            content: overviewPanel,
            width: 320,
            midHeight: 355,
            nextHeight: 410,
            cursor: [1650, 180],
          },
        ];

        for (const c of cases) {
          const plate = c.container.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]')!;
          expect(plate, `${c.label}: plate`).not.toBeNull();
          const handle = handlesByPlate.get(plate)!;
          expect(handle, `${c.label}: SurfaceHandle`).toBeDefined();
          expect(handle.getDiagnostics().parametricActive, `${c.label}: parametric at rest`).toBe(true);
          const origFilterId = handle.getDiagnostics().filterId;
          const origFilterNode = document.getElementById(origFilterId)!;
          expect(origFilterNode.getAttribute('filterUnits')).toBe('userSpaceOnUse');

          mockLayoutAndRect(plate, c.container.getBoundingClientRect());
          engine.setPointLightCursor(c.cursor[0], c.cursor[1], true, true);
          const localCanvas = c.container.querySelector<HTMLCanvasElement>(':scope > .sg-point-light-local')!;
          expect(localCanvas, `${c.label}: local-underlay canvas`).not.toBeNull();
          expect(localCanvas.previousSibling, `${c.label}: at-rest canvas directly after plate`).toBe(plate);

          const encodesBefore = gfx.getEncodeCount();
          const callIdx = waapi.calls.length;
          const rect = c.container.getBoundingClientRect();
          mockLayoutAndRect(c.container, { top: rect.top, left: rect.left, width: c.width, height: c.nextHeight });
          mockLayoutAndRect(plate, { top: rect.top, left: rect.left, width: c.width, height: c.midHeight });
          ro.trigger(c.container, c.width, c.nextHeight);

          expect(waapi.calls.length, `${c.label}: WAAPI started`).toBe(callIdx + 1);

          // Mid-glide plate RO tick + cursor move: 0 PNG encodes, full parametric filter mutated in-place,
          // 0 legacy proxy elements, exact DOM order plate -> .sg-point-light-local -> content!
          ro.trigger(plate, c.width, c.midHeight);
          engine.setPointLightCursor(c.cursor[0] + 10, c.cursor[1] + 8, true, true);
          raf!.flushNext();

          expect(gfx.getEncodeCount(), `${c.label}: 0 PNG encodes during height glide`).toBe(encodesBefore);
          expect(handle.getDiagnostics().parametricActive, `${c.label}: parametric active mid-glide`).toBe(true);
          expect(handle.getDiagnostics().filterId, `${c.label}: identical filterId mid-glide`).toBe(origFilterId);
          expect(document.getElementById(origFilterId)).toBe(origFilterNode);
          expect(origFilterNode.getAttribute('filterUnits')).toBe('userSpaceOnUse');
          expect(plate.getAttribute('data-apogee-glass-resizing')).toBeNull();
          expect(plate.getAttribute('data-apogee-glass-rim-proxy-active')).toBeNull();
          expect(
            c.container.querySelector(
              '[data-apogee-glass-bevel-proxy], [data-apogee-glass-rim-proxy], [data-apogee-glass-spec-proxy]'
            ),
            `${c.label}: 0 proxy sibling elements`
          ).toBeNull();

          const kids = Array.from(c.container.children);
          expect(kids.indexOf(plate), `${c.label}: plate first`).toBe(0);
          expect(localCanvas.previousSibling, `${c.label}: localCanvas directly after plate`).toBe(plate);
          expect(kids.indexOf(c.content), `${c.label}: content strictly after localCanvas`).toBeGreaterThan(
            kids.indexOf(localCanvas)
          );

          // Finish WAAPI animation -> 0 PNG encodes on settle, settled geometry synced cleanly
          mockLayoutAndRect(plate, { top: rect.top, left: rect.left, width: c.width, height: c.nextHeight });
          waapi.calls[callIdx].triggerFinish();
          raf!.flushNext();

          expect(gfx.getEncodeCount(), `${c.label}: 0 PNG encodes on settle`).toBe(encodesBefore);
          expect(c.container.getAttribute('data-apogee-smooth-height')).toBeNull();
          expect(c.container.style.height).toBe('');
          expect(handle.getDiagnostics().parametricActive).toBe(true);
          expect(handle.getDiagnostics().filterId).toBe(origFilterId);
          expect(handle.getDiagnostics().height).toBe(c.nextHeight);
          assertHasSvgBackdropFilter(plate, `${c.label}-settled`);
          expect(localCanvas.previousSibling).toBe(plate);
        }

        // Switch Overview to `cards` layout -> inner card runs full parametric SmoothHeight with 0 encodes & 0 proxies
        overviewPanel.setAttribute('data-layout', 'cards');
        await flushMicrotasks();
        raf!.flushAll(20);
        const cardPlate = overviewCard.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]')!;
        const cardHandle = handlesByPlate.get(cardPlate)!;
        expect(cardPlate, 'overview-card: leaf-plate').not.toBeNull();
        expect(cardHandle.getDiagnostics().parametricActive).toBe(true);
        expect(overviewHost.querySelector(':scope > [data-apogee-glass-plate="1"]')).toBeNull();
        const cardOrigId = cardHandle.getDiagnostics().filterId;
        mockLayoutAndRect(cardPlate, overviewCard.getBoundingClientRect());
        engine.setPointLightCursor(1650, 120, true, true);
        const cardCanvas = overviewCard.querySelector<HTMLCanvasElement>(':scope > .sg-point-light-local')!;
        expect(cardCanvas, 'overview-card: local-underlay canvas').not.toBeNull();

        const cardEncodesBefore = gfx.getEncodeCount();
        const cardCallIdx = waapi.calls.length;
        mockLayoutAndRect(overviewCard, { top: 72, left: 1581, width: 300, height: 250 });
        mockLayoutAndRect(cardPlate, { top: 72, left: 1581, width: 300, height: 220 });
        ro.trigger(overviewCard, 300, 250);
        ro.trigger(cardPlate, 300, 220);
        raf!.flushNext();

        expect(waapi.calls.length).toBe(cardCallIdx + 1);
        expect(gfx.getEncodeCount()).toBe(cardEncodesBefore);
        expect(cardHandle.getDiagnostics().parametricActive).toBe(true);
        expect(cardHandle.getDiagnostics().filterId).toBe(cardOrigId);
        expect(Array.from(overviewCard.children)).toEqual([cardPlate, cardCanvas, overviewCardContent]);

        mockLayoutAndRect(cardPlate, { top: 72, left: 1581, width: 300, height: 250 });
        waapi.calls[cardCallIdx].triggerFinish();
        raf!.flushNext();
        expect(gfx.getEncodeCount()).toBe(cardEncodesBefore);
        expect(cardHandle.getDiagnostics().height).toBe(250);
        expect(Array.from(overviewCard.children)).toEqual([cardPlate, cardCanvas, overviewCardContent]);

        // Mid-glide plugin abort leaves 0 residue
        const composerPlate = dom.composerCard.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]')!;
        const compRect = dom.composerCard.getBoundingClientRect();
        mockLayoutAndRect(dom.composerCard, { top: compRect.top, left: compRect.left, width: 960, height: 170 });
        mockLayoutAndRect(composerPlate, { top: compRect.top, left: compRect.left, width: 960, height: 162 });
        ro.trigger(dom.composerCard, 960, 170);
        expect(dom.composerCard.getAttribute('data-apogee-smooth-height')).toBe('1');
      } finally {
        releaseSharedSoftGlassEngine(document);
      }

      assertZeroNestedSoftGlass();
      expect(gfx.getImageDataCalls()).toBe(0);

      ac.abort();
      expect(
        document.querySelectorAll(
          '[data-apogee-glass-bevel-proxy], [data-apogee-glass-rim-proxy], [data-apogee-glass-spec-proxy], [data-apogee-glass-resizing], [data-apogee-glass-rim-proxy-active]'
        )
      ).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
      expect(dom.composerCard.getAttribute('data-apogee-smooth-height')).toBeNull();
    } finally {
      gfx.restore();
      waapi.restore();
      ro.restore();
      vi.useRealTimers();
    }
  });

  it('33. Region A l-panel mutates parametric <filter> in-place with 0 PNG encodes & identical filterId across sidebar-split slide, anchors root-underlay directly after regionA, transitions cleanly to rect-single-edge topbar on collapse & back on reopen, and leaves 0 residue on abort', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const ro = installScopedResizeObserver();
    const gfx = installSvgAndWebGL2Mock();
    try {
      const dom = mountAntigravityWorkbenchDom();

      const sidebarSplit = document.createElement('div');
      sidebarSplit.setAttribute('data-testid', 'sidebar-split');
      const leftPane = document.createElement('div');
      leftPane.appendChild(dom.sidebarNav);
      mockRect(leftPane, { top: 0, left: 0, width: 315, height: 1002 });

      dom.insetShell.replaceChildren(sidebarSplit);
      sidebarSplit.append(leftPane, dom.sheet);

      const rootEl = document.createElement('div');
      rootEl.id = 'root';
      dom.shell.remove();
      rootEl.appendChild(dom.shell);
      document.body.appendChild(rootEl);

      let regionAHandle: SurfaceHandle | null = null;
      const origAttachSurface = SoftGlassEngine.prototype.attachSurface;
      vi.spyOn(SoftGlassEngine.prototype, 'attachSurface').mockImplementation(function (
        this: SoftGlassEngine,
        el,
        opts
      ) {
        if (el.id === REGION_A_GLASS_ID) {
          Object.defineProperty(el, 'getBoundingClientRect', {
            configurable: true,
            value: () => {
              const w = Number.parseFloat(el.style.width) || 0;
              const hPx = Number.parseFloat(el.style.height) || 0;
              return {
                top: 0,
                left: 0,
                width: w,
                height: hPx,
                right: w,
                bottom: hPx,
                x: 0,
                y: 0,
                toJSON: () => ({ top: 0, left: 0, width: w, height: hPx }),
              };
            },
          });
        }
        const handle = origAttachSurface.call(this, el, opts);
        if (el.id === REGION_A_GLASS_ID) {
          regionAHandle = handle;
        }
        return handle;
      });

      const cfg = makeDefaultConfig({
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg });
      const wpAc = trackAc();
      const themeAc = trackAc();

      wallpaperPlugin.mount(h.ctx, wpAc.signal);
      themeOpticsPlugin.mount(h.ctx, themeAc.signal);
      raf!.flushAll(20);
      await flushMicrotasks();
      raf!.flushAll(20);

      const stage = document.getElementById(STAGE_ID)!;
      const regionA = document.getElementById(REGION_A_GLASS_ID)!;
      expect(stage).not.toBeNull();
      expect(regionA).not.toBeNull();
      expect(regionAHandle).not.toBeNull();
      expect(regionAHandle!.getDiagnostics().parametricActive).toBe(true);
      const lPanelFilterId = regionAHandle!.getDiagnostics().filterId;
      const lPanelFilterNode = document.getElementById(lPanelFilterId)!;
      expect(lPanelFilterNode).not.toBeNull();
      expect(lPanelFilterNode.getAttribute('filterUnits')).toBe('userSpaceOnUse');

      const engine = getSharedSoftGlassEngine(document);
      try {
        engine.setPointLightCursor(260, 46, true, true);
        const rootOverlay = document.querySelector<HTMLCanvasElement>('.sg-point-light-root-overlay')!;
        expect(rootOverlay).not.toBeNull();
        expect(stage.nextElementSibling).toBe(regionA);
        expect(rootOverlay.previousSibling).toBe(regionA);
        expect(rootOverlay.nextElementSibling).toBe(rootEl);

        const encodesBeforeSlide = gfx.getEncodeCount();
        const seenClips: string[] = [];

        // Continuous armWidth slide -> 0 PNG encodes, exact sameFilterId, direct anchoring, 0 proxy siblings!
        for (const nextSidebarW of [280, 240, 200, 140, 80]) {
          const sheetLeft = nextSidebarW + 1;
          const sheetW = 1911 - sheetLeft;
          mockRect(leftPane, { top: 0, left: 0, width: nextSidebarW, height: 1002 });
          mockRect(dom.sidebarNav, { top: 0, left: 0, width: nextSidebarW, height: 1002 });
          mockRect(dom.sheet, { top: 0, left: sheetLeft, width: sheetW, height: 1002 });
          mockRect(dom.header, { top: 0, left: sheetLeft, width: sheetW, height: 46 });

          ro.trigger(leftPane, nextSidebarW, 1002);
          ro.trigger(dom.sheet, sheetW, 1002);
          raf!.flushNext();
          engine.setPointLightCursor(sheetLeft, 46, true, true);

          expect(gfx.getEncodeCount(), `armW=${nextSidebarW}: 0 PNG encodes`).toBe(encodesBeforeSlide);
          expect(regionAHandle!.getDiagnostics().parametricActive).toBe(true);
          expect(regionAHandle!.getDiagnostics().filterId).toBe(lPanelFilterId);
          expect(document.getElementById(lPanelFilterId)).toBe(lPanelFilterNode);
          expect(regionA.getAttribute('data-apogee-glass-resizing')).toBeNull();
          expect(regionA.getAttribute('data-apogee-glass-rim-proxy-active')).toBeNull();
          expect(
            document.querySelectorAll(
              '[data-apogee-glass-bevel-proxy], [data-apogee-glass-rim-proxy], [data-apogee-glass-spec-proxy]'
            )
          ).toHaveLength(0);
          expect(stage.nextElementSibling).toBe(regionA);
          expect(rootOverlay.previousSibling).toBe(regionA);
          expect(rootOverlay.nextElementSibling).toBe(rootEl);
          seenClips.push(regionA.style.clipPath);
        }
        expect(new Set(seenClips).size).toBe(5);

        // Collapse sidebar to 0 -> transitions cleanly to rect-single-edge topbar (parametricActive === true)
        dom.sheet.setAttribute('data-sidebar-closed', '');
        mockRect(leftPane, { top: 0, left: 0, width: 0, height: 1002 });
        mockRect(dom.sidebarNav, { top: 0, left: 0, width: 0, height: 1002 });
        mockRect(dom.sheet, { top: 0, left: 0, width: 1911, height: 1002 });
        mockRect(dom.header, { top: 0, left: 0, width: 1911, height: 46 });
        ro.trigger(leftPane, 0, 1002);
        ro.trigger(dom.sheet, 1911, 1002);
        raf!.flushAll(20);

        expect(regionA.style.height).toBe('46px');
        expect(regionAHandle!.getDiagnostics().parametricActive).toBe(true);
        expect(regionAHandle!.getDiagnostics().shapeKind).toBe('rect');
        expect(rootOverlay.previousSibling).toBe(regionA);

        const encodesAfterCollapse = gfx.getEncodeCount();

        // Reopen sidebar -> restores l-panel-open with 0 new encodes!
        dom.sheet.removeAttribute('data-sidebar-closed');
        mockRect(leftPane, { top: 0, left: 0, width: 260, height: 1002 });
        mockRect(dom.sidebarNav, { top: 0, left: 0, width: 260, height: 1002 });
        mockRect(dom.sheet, { top: 0, left: 261, width: 1650, height: 1002 });
        mockRect(dom.header, { top: 0, left: 261, width: 1650, height: 46 });
        ro.trigger(leftPane, 260, 1002);
        ro.trigger(dom.sheet, 1650, 1002);
        raf!.flushAll(20);

        expect(regionA.style.height).toBe('1002px');
        expect(regionAHandle!.getDiagnostics().parametricActive).toBe(true);
        expect(regionAHandle!.getDiagnostics().shapeKind).toBe('l-panel');
        expect(regionA.style.clipPath).toContain('261');
        expect(gfx.getEncodeCount(), 'reopen l-panel-open hits cached packs with 0 encodes').toBe(encodesAfterCollapse);
        expect(rootOverlay.previousSibling).toBe(regionA);

        // Second collapse -> also 0 encodes!
        dom.sheet.setAttribute('data-sidebar-closed', '');
        mockRect(leftPane, { top: 0, left: 0, width: 0, height: 1002 });
        mockRect(dom.sidebarNav, { top: 0, left: 0, width: 0, height: 1002 });
        mockRect(dom.sheet, { top: 0, left: 0, width: 1911, height: 1002 });
        mockRect(dom.header, { top: 0, left: 0, width: 1911, height: 46 });
        ro.trigger(leftPane, 0, 1002);
        raf!.flushAll(20);
        expect(gfx.getEncodeCount(), 'second collapse to topbar hits cached packs with 0 encodes').toBe(
          encodesAfterCollapse
        );
      } finally {
        releaseSharedSoftGlassEngine(document);
      }

      themeAc.abort();
      wpAc.abort();
      expect(
        document.querySelectorAll(
          '[data-apogee-glass-bevel-proxy], [data-apogee-glass-rim-proxy], [data-apogee-glass-spec-proxy], [data-apogee-glass-resizing], [data-apogee-glass-rim-proxy-active]'
        )
      ).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
      expect(document.querySelectorAll('filter')).toHaveLength(0);
      expect(gfx.getImageDataCalls()).toBe(0);
    } finally {
      gfx.restore();
      ro.restore();
      vi.useRealTimers();
    }
  });

  it('34. Prompt Composer end-to-end Frame-0 zero-teleport: same-batch RO [plate, composerCard] keeps 80px on grow (80->124px) & 124px on shrink (124->80px) even after rAF, glides synchronously before rAF, and stays single-bucket across 80<->102<->114px', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const ro = installScopedResizeObserver();
    const waapi = installThemeWaapiMock();
    const gfx = installSvgAndWebGL2Mock();
    const getFilterBoxHeight = (filterEl: Element): number => {
      const y = Number(filterEl.getAttribute('y') ?? 0);
      const h = Number(filterEl.getAttribute('height') ?? 0);
      return Math.round((h + 2 * y) * 100) / 100;
    };
    try {
      const dom = mountAntigravityWorkbenchDom();
      mockLayoutAndRect(dom.composerCard, { top: 880, left: 480, width: 960, height: 80 });
      mockLayoutAndRect(dom.bubble, { top: 180, left: 520, width: 720, height: 64 });

      const handlesByPlate = new WeakMap<HTMLElement, SurfaceHandle>();
      const origAttachSurface = SoftGlassEngine.prototype.attachSurface;
      vi.spyOn(SoftGlassEngine.prototype, 'attachSurface').mockImplementation(function (
        this: SoftGlassEngine,
        el,
        opts
      ) {
        if (el.getAttribute('data-apogee-glass-plate') === '1' && el.parentElement === dom.composerCard) {
          mockLayoutAndRect(el, { top: 880, left: 480, width: 960, height: 80 });
        }
        const handle = origAttachSurface.call(this, el, opts);
        handlesByPlate.set(el, handle);
        return handle;
      });

      const cfg = makeDefaultConfig({
        theme: { motion: 'precision' },
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg });
      const ac = trackAc();

      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(20);
      await flushMicrotasks();
      raf!.flushAll(20);

      const plate = dom.composerCard.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]')!;
      expect(plate).not.toBeNull();
      const handle = handlesByPlate.get(plate)!;
      expect(handle).toBeDefined();
      expect(handle.getDiagnostics().parametricActive).toBe(true);
      expect(handle.getDiagnostics().height).toBe(80);
      const id80 = handle.getDiagnostics().filterId;
      const node80 = document.getElementById(id80)!;
      expect(getFilterBoxHeight(node80)).toBe(80);

      // 1. Grow jump 80 -> 124px with adversarial batch order [plate, composerCard]
      const enc0 = gfx.getEncodeCount();
      mockLayoutAndRect(dom.composerCard, { top: 836, left: 480, width: 960, height: 124 });
      mockLayoutAndRect(plate, { top: 836, left: 480, width: 960, height: 124 });
      ro.triggerBatch([
        { el: plate, width: 960, height: 124 },
        { el: dom.composerCard, width: 960, height: 124 },
      ]);

      expect(waapi.calls).toHaveLength(1);
      expect(waapi.calls[0].keyframes).toEqual([{ height: '80px' }, { height: '124px' }]);
      expect(gfx.getEncodeCount(), 'Frame-0 grow: 0 encodes').toBe(enc0);
      expect(handle.getDiagnostics().filterId).toBe(id80);
      expect(handle.getDiagnostics().height).toBe(80);
      expect(getFilterBoxHeight(node80)).toBe(80);

      // Post-rAF zero teleport
      raf!.flushAll(20);
      expect(gfx.getEncodeCount()).toBe(enc0);
      expect(handle.getDiagnostics().filterId).toBe(id80);
      expect(handle.getDiagnostics().height).toBe(80);
      expect(getFilterBoxHeight(node80)).toBe(80);

      // Synchronous animated frames before rAF: 94, 108, 114, 116, 124
      for (const hPx of [94, 108, 114, 116, 124]) {
        mockLayoutAndRect(dom.composerCard, { top: 960 - hPx, left: 480, width: 960, height: hPx });
        mockLayoutAndRect(plate, { top: 960 - hPx, left: 480, width: 960, height: hPx });
        ro.triggerBatch([
          { el: plate, width: 960, height: hPx },
          { el: dom.composerCard, width: 960, height: hPx },
        ]);
        expect(handle.getDiagnostics().height, `grow h=${hPx}: sync before rAF`).toBe(hPx);
        expect(
          getFilterBoxHeight(document.getElementById(handle.getDiagnostics().filterId)!),
          `grow h=${hPx}: <filter> height sync before rAF`
        ).toBe(hPx);
        if (hPx <= 114) {
          expect(handle.getDiagnostics().filterId, `grow h=${hPx}: stays in 80px 2-shell bucket`).toBe(id80);
          expect(gfx.getEncodeCount(), `grow h=${hPx}: 0 encodes`).toBe(enc0);
        }
      }
      waapi.calls[0].triggerFinish();
      raf!.flushAll(20);

      // 2. Shrink jump 124 -> 80px: Frame-0 keeps 124px (0 encodes, zero rAF teleport), glides synchronously with 0 encodes
      const id124 = handle.getDiagnostics().filterId;
      const node124 = document.getElementById(id124)!;
      const encWarm = gfx.getEncodeCount();
      mockLayoutAndRect(dom.composerCard, { top: 880, left: 480, width: 960, height: 80 });
      mockLayoutAndRect(plate, { top: 880, left: 480, width: 960, height: 80 });
      ro.triggerBatch([
        { el: plate, width: 960, height: 80 },
        { el: dom.composerCard, width: 960, height: 80 },
      ]);
      expect(waapi.calls).toHaveLength(2);
      expect(handle.getDiagnostics().height).toBe(124);
      expect(handle.getDiagnostics().filterId).toBe(id124);
      expect(getFilterBoxHeight(node124)).toBe(124);
      expect(gfx.getEncodeCount()).toBe(encWarm);

      raf!.flushAll(20);
      expect(handle.getDiagnostics().height).toBe(124);
      expect(getFilterBoxHeight(node124)).toBe(124);
      expect(gfx.getEncodeCount()).toBe(encWarm);

      for (const hPx of [110, 96, 84, 80]) {
        mockLayoutAndRect(dom.composerCard, { top: 960 - hPx, left: 480, width: 960, height: hPx });
        mockLayoutAndRect(plate, { top: 960 - hPx, left: 480, width: 960, height: hPx });
        ro.triggerBatch([
          { el: plate, width: 960, height: hPx },
          { el: dom.composerCard, width: 960, height: hPx },
        ]);
        expect(handle.getDiagnostics().height, `shrink h=${hPx}: sync before rAF`).toBe(hPx);
        expect(getFilterBoxHeight(document.getElementById(handle.getDiagnostics().filterId)!)).toBe(hPx);
        expect(gfx.getEncodeCount(), `shrink h=${hPx}: 0 encodes on warm repeat`).toBe(encWarm);
      }
      waapi.calls[1].triggerFinish();
      raf!.flushAll(20);

      // 3. Single-line Composer 80 <-> 102 <-> 114 stays inside ONE single filterId with 0 encodes
      const singleId = handle.getDiagnostics().filterId;
      for (const [targetH, frames] of [
        [102, [88, 96, 102]],
        [114, [106, 110, 114]],
        [80, [102, 90, 80]],
      ] as const) {
        const idx = waapi.calls.length;
        const startH = handle.getDiagnostics().height;
        mockLayoutAndRect(dom.composerCard, { top: 960 - targetH, left: 480, width: 960, height: targetH });
        mockLayoutAndRect(plate, { top: 960 - targetH, left: 480, width: 960, height: targetH });
        ro.triggerBatch([
          { el: plate, width: 960, height: targetH },
          { el: dom.composerCard, width: 960, height: targetH },
        ]);
        expect(handle.getDiagnostics().height).toBe(startH);
        raf!.flushAll(20);
        expect(handle.getDiagnostics().height).toBe(startH);

        for (const fH of frames) {
          mockLayoutAndRect(dom.composerCard, { top: 960 - fH, left: 480, width: 960, height: fH });
          mockLayoutAndRect(plate, { top: 960 - fH, left: 480, width: 960, height: fH });
          ro.triggerBatch([
            { el: plate, width: 960, height: fH },
            { el: dom.composerCard, width: 960, height: fH },
          ]);
          expect(handle.getDiagnostics().filterId, `single-bucket fH=${fH}: sameFilterId`).toBe(singleId);
          expect(handle.getDiagnostics().height).toBe(fH);
          expect(gfx.getEncodeCount()).toBe(encWarm);
        }
        waapi.calls[idx].triggerFinish();
        raf!.flushAll(20);
      }
      expect(gfx.getImageDataCalls()).toBe(0);
    } finally {
      gfx.restore();
      waapi.restore();
      ro.restore();
      vi.useRealTimers();
    }
  });

  it('35. Prompt Composer end-to-end 0-frame-lag point-light tracking across idle (0 FPS) and active-pointer (rafId !== null + pre-RO rAF race + HiDPI dpr=1.25) grow (80->124px) & shrink (124->80px) glides with shifted sibling uLightPos co-alignment', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const origDprDesc = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');
    const setDpr = (dpr: number) => {
      Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: dpr });
    };
    const restoreDpr = () => {
      if (origDprDesc) {
        Object.defineProperty(window, 'devicePixelRatio', origDprDesc);
      } else {
        delete (window as unknown as Record<string, unknown>).devicePixelRatio;
      }
    };
    const dispatchPointerMove = (clientX: number, clientY: number) => {
      const ev = new Event('pointermove', { bubbles: true }) as PointerEvent;
      Object.defineProperty(ev, 'clientX', { value: clientX });
      Object.defineProperty(ev, 'clientY', { value: clientY });
      document.dispatchEvent(ev);
    };

    setDpr(1);
    const ro = installScopedResizeObserver();
    const gfx = installSvgAndWebGL2Mock();
    let composerCardRef: HTMLElement | null = null;
    let setComposerLayoutRef: ((hPx: number) => void) | null = null;
    const waapi = installThemeWaapiMock({
      onAnimate: (el, keyframes) => {
        if (el === composerCardRef && setComposerLayoutRef) {
          const kf0H = Number.parseFloat(String(keyframes[0]?.height ?? ''));
          if (Number.isFinite(kf0H) && kf0H > 0) {
            setComposerLayoutRef(kf0H);
          }
        }
      },
    });

    try {
      const dom = mountAntigravityWorkbenchDom();
      composerCardRef = dom.composerCard;

      // Mount real New Conversation Device/Project pill directly above Prompt Composer (shifts with composer height!)
      const a3Wrapper = document.createElement('div');
      a3Wrapper.style.gridTemplateRows = '1fr';
      const a3Inner = document.createElement('div');
      const contextBar = document.createElement('div');
      contextBar.setAttribute('data-testid', 'input-box-bottom-toolbar');
      contextBar.style.borderRadius = '12px';
      a3Inner.appendChild(contextBar);
      a3Wrapper.appendChild(a3Inner);
      dom.composerOuter.insertBefore(a3Wrapper, dom.composerCard);

      const composerBottom = 960;
      let composerPlate: HTMLElement | null = null;
      let pillPlate: HTMLElement | null = null;

      const setComposerLayout = (hPx: number) => {
        const compTop = composerBottom - hPx;
        const pillTop = compTop - 50; // 18px gap above composer top (32px tall pill)
        mockLayoutAndRect(dom.composerCard, { top: compTop, left: 480, width: 960, height: hPx });
        if (composerPlate) {
          mockLayoutAndRect(composerPlate, { top: compTop, left: 480, width: 960, height: hPx });
        }
        mockLayoutAndRect(a3Wrapper, { top: pillTop, left: 480, width: 240, height: 32 });
        mockLayoutAndRect(contextBar, { top: pillTop, left: 480, width: 240, height: 32 });
        if (pillPlate) {
          mockLayoutAndRect(pillPlate, { top: pillTop, left: 480, width: 240, height: 32 });
        }
      };
      setComposerLayoutRef = setComposerLayout;
      setComposerLayout(80);
      mockLayoutAndRect(dom.bubble, { top: 180, left: 520, width: 720, height: 64 });

      const handlesByPlate = new WeakMap<HTMLElement, SurfaceHandle>();
      const origAttachSurface = SoftGlassEngine.prototype.attachSurface;
      vi.spyOn(SoftGlassEngine.prototype, 'attachSurface').mockImplementation(function (
        this: SoftGlassEngine,
        el,
        opts
      ) {
        if (el.getAttribute('data-apogee-glass-plate') === '1') {
          if (el.parentElement === dom.composerCard) {
            composerPlate = el;
            mockLayoutAndRect(el, dom.composerCard.getBoundingClientRect());
          } else if (el.parentElement === contextBar) {
            pillPlate = el;
            mockLayoutAndRect(el, contextBar.getBoundingClientRect());
          }
        }
        const handle = origAttachSurface.call(this, el, opts);
        handlesByPlate.set(el, handle);
        return handle;
      });

      const cfg = makeDefaultConfig({
        theme: { motion: 'precision' },
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg });
      const ac = trackAc();

      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(20);
      await flushMicrotasks();
      raf!.flushAll(20);

      expect(composerPlate, 'composer leaf-plate mounted').not.toBeNull();
      expect(pillPlate, 'sibling context-bar leaf-plate mounted').not.toBeNull();
      const compHandle = handlesByPlate.get(composerPlate!)!;
      expect(compHandle.getDiagnostics().parametricActive).toBe(true);
      expect(compHandle.getDiagnostics().height).toBe(80);

      const engine = getSharedSoftGlassEngine(document);
      try {
        // =====================================================================
        // Phase A: Idle 0 FPS (rafId === null) at dpr = 1
        // =====================================================================
        engine.setPointLightCursor(600, 910, true, true);
        expect(engine.getPointLightStats().active, 'idle 0 FPS baseline').toBe(false);
        expect(raf!.pendingCount()).toBe(0);

        const compCanvas = dom.composerCard.querySelector<HTMLCanvasElement>(':scope > .sg-point-light-local')!;
        const pillCanvas = contextBar.querySelector<HTMLCanvasElement>(':scope > .sg-point-light-local')!;
        expect(compCanvas, 'composer local-underlay canvas mounted').not.toBeNull();
        expect(pillCanvas, 'sibling pill local-underlay canvas mounted').not.toBeNull();
        expect(compCanvas.height).toBe(92);
        expect(compCanvas.style.height).toBe('92px');

        const assertIdleCycle = (label: string, fromH: number, targetH: number, frames: readonly number[]) => {
          const callIdx = waapi.calls.length;

          // Frame 0: natural jump -> SmoothHeight intercepts & snaps back to fromH (never flashes targetH!)
          setComposerLayout(targetH);
          gfx.draws.length = 0;
          ro.triggerBatch([
            { el: composerPlate!, width: 960, height: targetH },
            { el: dom.composerCard, width: 960, height: targetH },
          ]);

          expect(waapi.calls.length, `${label} Frame 0: WAAPI started`).toBe(callIdx + 1);
          expect(compHandle.getDiagnostics().height, `${label} Frame 0: glass stays ${fromH}`).toBe(fromH);
          expect(compCanvas.height, `${label} Frame 0: canvas backing stays ${fromH + 12}`).toBe(fromH + 12);
          expect(compCanvas.style.height, `${label} Frame 0: never flashes ${targetH + 12}px`).toBe(`${fromH + 12}px`);
          expect(
            gfx.draws.some((d) => d.renderRole === 3 && d.quadRect[2] === 960 && Math.abs(d.quadRect[3] - targetH) < 1),
            `${label} Frame 0: must never draw transient ${targetH}px`
          ).toBe(false);

          // Flush rAF on Frame 0 -> still locked at fromH (zero teleport!)
          raf!.flushAll(20);
          expect(compCanvas.style.height, `${label} post-rAF Frame 0: still ${fromH + 12}px`).toBe(`${fromH + 12}px`);

          // Frame 1 through final frame: strictly BEFORE rAF, canvas + uQuadRect + sibling uLightPos track with 0-frame lag!
          for (const hPx of frames) {
            setComposerLayout(hPx);
            gfx.draws.length = 0;
            ro.triggerBatch([
              { el: composerPlate!, width: 960, height: hPx },
              { el: dom.composerCard, width: 960, height: hPx },
            ]);

            expect(compCanvas.height, `${label} h=${hPx}: sync backing height before Paint`).toBe(hPx + 12);
            expect(compCanvas.style.height, `${label} h=${hPx}: sync CSS height before Paint (0-frame lag)`).toBe(
              `${hPx + 12}px`
            );
            expect(compCanvas.previousSibling, `${label} h=${hPx}: directly after plate`).toBe(composerPlate);

            const compDraws = gfx.draws.filter((d) => d.renderRole === 3 && d.quadRect[2] === 960);
            const pillDraws = gfx.draws.filter((d) => d.renderRole === 3 && d.quadRect[2] === 240);
            expect(compDraws, `${label} h=${hPx}: 1 coalesced sync draw for composer`).toHaveLength(1);
            expect(pillDraws, `${label} h=${hPx}: 1 coalesced sync draw for shifted pill`).toHaveLength(1);
            expect(compDraws[0].quadRect).toEqual([6, 6, 960, hPx]);
            const expectedPillTop = composerBottom - hPx - 50;
            expect(pillDraws[0].lightPos, `${label} h=${hPx}: shifted pill uLightPos co-aligned in same frame`).toEqual([
              600 - 480 + 6,
              910 - expectedPillTop + 6,
            ]);
          }

          waapi.calls[callIdx].triggerFinish();
          raf!.flushAll(20);
          expect(compCanvas.style.height, `${label} settle: locked at ${targetH + 12}px`).toBe(`${targetH + 12}px`);
          expect(engine.getPointLightStats().active, `${label} settle: back to 0 FPS`).toBe(false);
        };

        assertIdleCycle('idle grow 80->124', 80, 124, [94, 108, 114, 116, 124]);
        assertIdleCycle('idle shrink 124->80', 124, 80, [110, 96, 84, 80]);

        // =====================================================================
        // Phase B: Active moving pointer (rafId !== null) + Pre-RO rAF Race + HiDPI dpr = 1.25
        // =====================================================================
        const dpr = 1.25;
        const expBackingH = (hPx: number) => Math.ceil((hPx + 12) * dpr);
        const expCssH = (hPx: number) => `${Math.ceil((hPx + 12) * dpr) / dpr}px`;

        setDpr(dpr);
        window.dispatchEvent(new Event('resize'));
        raf!.flushAll(20);

        const assertActivePointerRaceCycle = (
          label: string,
          fromH: number,
          targetH: number,
          frames: readonly number[]
        ) => {
          const callIdx = waapi.calls.length;

          // Pointer actively moving -> rafId !== null & allGeometryDirty = true
          dispatchPointerMove(640, 902);
          expect(engine.getPointLightStats().active, `${label}: damping loop running (rafId !== null)`).toBe(true);

          // Natural layout jumps to targetH BEFORE rAF & ResizeObserver
          setComposerLayout(targetH);

          // Pre-RO rAF tick fires first in browser frame -> transiently renders composer at targetH!
          gfx.draws.length = 0;
          raf!.flushNext();
          expect(compCanvas.style.height, `${label} pre-RO rAF transiently observed ${targetH}px`).toBe(
            expCssH(targetH)
          );
          expect(gfx.draws.find((d) => d.renderRole === 3 && d.quadRect[2] === 960)!.quadRect).toEqual([
            6,
            6,
            960,
            targetH,
          ]);
          const raceStats = engine.getPointLightStats();
          expect(raceStats.active, `${label}: damping loop still running after pre-RO rAF`).toBe(true);

          // Same-frame ResizeObserver runs strictly BEFORE Paint:
          // SmoothHeight snaps DOM back to fromH; reconcileSurfaceBoxIfStale + endBatch(true) reconciles synchronously!
          gfx.draws.length = 0;
          ro.triggerBatch([
            { el: composerPlate!, width: 960, height: targetH },
            { el: dom.composerCard, width: 960, height: targetH },
          ]);

          expect(waapi.calls.length, `${label} Frame 0: WAAPI started`).toBe(callIdx + 1);
          expect(compCanvas.height, `${label} Frame 0 race: reconciled backing height before Paint`).toBe(
            expBackingH(fromH)
          );
          expect(compCanvas.style.height, `${label} Frame 0 race: reconciled CSS height before Paint`).toBe(
            expCssH(fromH)
          );
          const recComp = gfx.draws.filter((d) => d.renderRole === 3 && d.quadRect[2] === 960).at(-1)!;
          const recPill = gfx.draws.filter((d) => d.renderRole === 3 && d.quadRect[2] === 240).at(-1)!;
          expect(recComp.quadRect).toEqual([6, 6, 960, fromH]);
          expect(recPill.lightPos![0]).toBeCloseTo(raceStats.currentX - 480 + 6, 2);
          expect(recPill.lightPos![1]).toBeCloseTo(raceStats.currentY - (composerBottom - fromH - 50) + 6, 2);

          // Intermediate glide frames while pointer continues moving (rafId !== null): 0-frame lag BEFORE rAF!
          let step = 0;
          for (const hPx of frames) {
            step += 1;
            dispatchPointerMove(640 + (step % 2 === 0 ? 32 : -32), 902 - (step % 3) * 3);
            expect(engine.getPointLightStats().active, `${label} h=${hPx}: rafId !== null`).toBe(true);
            const curStats = engine.getPointLightStats();

            setComposerLayout(hPx);
            gfx.draws.length = 0;
            ro.triggerBatch([
              { el: composerPlate!, width: 960, height: hPx },
              { el: dom.composerCard, width: 960, height: hPx },
            ]);

            expect(compCanvas.height, `${label} h=${hPx}: HiDPI backing height before Paint`).toBe(expBackingH(hPx));
            expect(compCanvas.style.height, `${label} h=${hPx}: HiDPI CSS height before Paint`).toBe(expCssH(hPx));
            const frameComp = gfx.draws.filter((d) => d.renderRole === 3 && d.quadRect[2] === 960);
            const framePill = gfx.draws.filter((d) => d.renderRole === 3 && d.quadRect[2] === 240);
            expect(frameComp, `${label} h=${hPx}: 1 sync composer draw while rafId!==null`).toHaveLength(1);
            expect(framePill, `${label} h=${hPx}: 1 sync pill draw while rafId!==null`).toHaveLength(1);
            expect(frameComp[0].quadRect).toEqual([6, 6, 960, hPx]);
            expect(framePill[0].lightPos![0]).toBeCloseTo(curStats.currentX - 480 + 6, 2);
            expect(framePill[0].lightPos![1]).toBeCloseTo(curStats.currentY - (composerBottom - hPx - 50) + 6, 2);

            raf!.flushNext();
          }

          waapi.calls[callIdx].triggerFinish();
          raf!.flushAll(80, 40);
          expect(compCanvas.height, `${label} settle: locked HiDPI backing height`).toBe(expBackingH(targetH));
          expect(compCanvas.style.height, `${label} settle: locked HiDPI CSS height`).toBe(expCssH(targetH));
          expect(engine.getPointLightStats().active, `${label} settle: converged to 0 FPS`).toBe(false);
        };

        assertActivePointerRaceCycle('active-raf grow 80->124 @1.25x', 80, 124, [94, 108, 114, 116, 124]);
        assertActivePointerRaceCycle('active-raf shrink 124->80 @1.25x', 124, 80, [110, 96, 84, 80]);

        assertZeroNestedSoftGlass();
        expect(gfx.getImageDataCalls()).toBe(0);
      } finally {
        releaseSharedSoftGlassEngine(document);
      }

      ac.abort();
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
      expect(document.querySelectorAll('canvas')).toHaveLength(0);
      expect(document.querySelectorAll('filter')).toHaveLength(0);
    } finally {
      restoreDpr();
      gfx.restore();
      waapi.restore();
      ro.restore();
      vi.useRealTimers();
    }
  });

  it('36. contains zero horizon-aura, ambient-paused, or shell::after rules in theme.css (raw & LightningCSS minified)', () => {
    const minified = new TextDecoder().decode(
      lightningTransform({
        filename: 'theme.css',
        code: Buffer.from(REAL_THEME_CSS, 'utf8'),
        minify: true,
      }).code
    );

    for (const cssText of [REAL_THEME_CSS, stripCssComments(REAL_THEME_CSS), minified]) {
      expect(cssText).not.toMatch(/data-apogee-horizon-aura/i);
      expect(cssText).not.toMatch(/data-apogee-ambient-paused/i);
      expect(cssText).not.toMatch(/\[data-apogee-surface\s*=\s*['"]?shell['"]?\]\s*::?after/i);
    }
  });

  it('37. keeps onActivity fast-path zero-DOM-scan & zero-horizon/ambient-paused residue across all 7 states, honors immediate blur/hidden suspension + motion:off precedence, and treats post-abort calls as safe no-ops', () => {
    mountAntigravityWorkbenchDom();
    const subDoc1 = document.implementation.createHTMLDocument('sub-frame-1');
    const subDoc2 = document.implementation.createHTMLDocument('sub-frame-2');

    const cfg = makeDefaultConfig({
      theme: { colorScheme: { mode: 'preset', preset: 'prism' }, motion: 'precision' },
      wallpaper: { source: { kind: 'aurora-ripple' } },
    });
    const h = trackHarness({
      config: cfg,
      sameOriginFrames: [subDoc1, subDoc2],
    });
    const ac = trackAc();

    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    const assertNoForbiddenAttrs = (label: string) => {
      for (const targetDoc of [document, subDoc1, subDoc2]) {
        const root = targetDoc.documentElement;
        expect(root.hasAttribute('data-apogee-horizon-aura'), `${label}: horizon-aura`).toBe(false);
        expect(root.hasAttribute('data-apogee-ambient-paused'), `${label}: ambient-paused`).toBe(false);
      }
    };

    assertNoForbiddenAttrs('initial primary mount');

    const engine = getSharedSoftGlassEngine(document);
    try {
      expect(engine.isSuspended()).toBe(false);

      // Spy on all heavy DOM collectors, domHub scheduling, root token writes, and GlassPointLightEngine.setSuspended
      const collectorSpies = [
        vi.spyOn(h.host, 'collectSoftGlassTargets'),
        vi.spyOn(h.host, 'collectCanvasBackdropClearTargets'),
        vi.spyOn(h.host, 'collectStageScrimOverlays'),
        vi.spyOn(h.host, 'collectRegionBBorderTargets'),
        vi.spyOn(h.host, 'collectBackdropUnlockScrollers'),
        vi.spyOn(h.host, 'collectSidebarAccentHighlights'),
        vi.spyOn(h.host, 'collectPopupFadeHosts'),
        vi.spyOn(h.host, 'collectNonGlassModalOccluders'),
        vi.spyOn(h.host, 'measureRegionAFrame'),
        vi.spyOn(h.host, 'getComposerParts'),
        vi.spyOn(h.host, 'discoverSameOriginFrames'),
        vi.spyOn(h.host, 'detectHostColorScheme'),
      ];
      const scheduleReadSpy = vi.spyOn(h.domHub, 'scheduleRead');
      const scheduleWriteSpy = vi.spyOn(h.domHub, 'scheduleWrite');

      const rootMutationSpies = [
        vi.spyOn(document.documentElement, 'setAttribute'),
        vi.spyOn(document.documentElement, 'removeAttribute'),
        vi.spyOn(document.documentElement.style, 'setProperty'),
        vi.spyOn(document.documentElement.style, 'removeProperty'),
        vi.spyOn(subDoc1.documentElement, 'setAttribute'),
        vi.spyOn(subDoc1.documentElement, 'removeAttribute'),
        vi.spyOn(subDoc1.documentElement.style, 'setProperty'),
        vi.spyOn(subDoc1.documentElement.style, 'removeProperty'),
        vi.spyOn(subDoc2.documentElement, 'setAttribute'),
        vi.spyOn(subDoc2.documentElement, 'removeAttribute'),
      ];
      const pointLightSuspendSpy = vi.spyOn(GlassPointLightEngine.prototype, 'setSuspended');

      const assertZeroScanOrRootRewrite = (label: string) => {
        for (const spy of collectorSpies) {
          expect(spy, `${label}: collector should not run`).toHaveBeenCalledTimes(0);
        }
        expect(scheduleReadSpy, `${label}: scheduleRead`).toHaveBeenCalledTimes(0);
        expect(scheduleWriteSpy, `${label}: scheduleWrite`).toHaveBeenCalledTimes(0);
        for (const spy of rootMutationSpies) {
          expect(spy, `${label}: root token rewrite`).toHaveBeenCalledTimes(0);
        }
      };

      const clearAllSpies = () => {
        for (const spy of collectorSpies) spy.mockClear();
        scheduleReadSpy.mockClear();
        scheduleWriteSpy.mockClear();
        for (const spy of rootMutationSpies) spy.mockClear();
        pointLightSuspendSpy.mockClear();
      };

      // Clear any pre-existing mock call history (e.g. discoverSameOriginFrames spied inside createHarness)
      clearAllSpies();

      // 1. Non-blur activity flips must NOT scan DOM collectors, rewrite root tokens, or suspend point-light
      const nonBlurSequence: ActivityState[] = [
        'scrolling',
        'streaming',
        'typing',
        'idle',
        'active',
        'scrolling',
        'typing',
        'streaming',
        'idle',
        'active',
      ];
      for (const state of nonBlurSequence) {
        themeOpticsPlugin.onActivity?.(state);
        expect(engine.isSuspended(), `non-blur '${state}' must stay unsuspended`).toBe(false);
        expect(raf!.pendingCount(), `non-blur '${state}' must not queue rAF`).toBe(0);
        assertNoForbiddenAttrs(`non-blur ${state}`);
      }
      raf!.flushAll();
      assertZeroScanOrRootRewrite('non-blur activity flips');

      // 2. 'blurred' keeps GlassPointLightEngine unsuspended for unfocused hover; 'hidden' suspends immediately; 'active' resumes immediately
      themeOpticsPlugin.onActivity?.('blurred');
      expect(engine.isSuspended(), 'blurred stays unsuspended for unfocused hover').toBe(false);
      expect(pointLightSuspendSpy).toHaveBeenLastCalledWith(false);
      assertNoForbiddenAttrs('blurred');
      assertZeroScanOrRootRewrite('blurred');

      themeOpticsPlugin.onActivity?.('active');
      expect(engine.isSuspended(), 'active stays unsuspended without rAF').toBe(false);
      expect(pointLightSuspendSpy).toHaveBeenLastCalledWith(false);
      assertNoForbiddenAttrs('active after blurred');
      assertZeroScanOrRootRewrite('active after blurred');

      themeOpticsPlugin.onActivity?.('hidden');
      expect(engine.isSuspended(), 'hidden suspends immediately without rAF').toBe(true);
      expect(pointLightSuspendSpy).toHaveBeenLastCalledWith(true);
      assertNoForbiddenAttrs('hidden');

      themeOpticsPlugin.onActivity?.('blurred');
      expect(engine.isSuspended(), 'blurred after hidden resumes point light for unfocused hover').toBe(false);

      themeOpticsPlugin.onActivity?.('active');
      expect(engine.isSuspended(), 'active after hidden/blurred stays unsuspended').toBe(false);
      expect(pointLightSuspendSpy).toHaveBeenLastCalledWith(false);
      assertZeroScanOrRootRewrite('blur/hidden/active transitions');

      // 3. theme.motion === 'off' MUST keep GlassPointLightEngine suspended even across 'active' & all non-blur states
      const motionOffCfg = makeDefaultConfig({
        theme: { colorScheme: { mode: 'preset', preset: 'prism' }, motion: 'off' },
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      h.setConfig(motionOffCfg);
      themeOpticsPlugin.onConfig?.(motionOffCfg);
      raf!.flushAll();
      expect(engine.isSuspended(), 'motion:off suspends point light').toBe(true);
      assertNoForbiddenAttrs('motion:off');

      clearAllSpies();
      const allSevenStates: ActivityState[] = [
        'active',
        'typing',
        'scrolling',
        'streaming',
        'idle',
        'blurred',
        'hidden',
        'active',
      ];
      for (const state of allSevenStates) {
        themeOpticsPlugin.onActivity?.(state);
        expect(
          engine.isSuspended(),
          `motion:off must stay suspended on '${state}'`
        ).toBe(true);
        assertNoForbiddenAttrs(`motion:off ${state}`);
      }
      assertZeroScanOrRootRewrite('motion:off activity transitions');

      // Re-enabling motion while hidden must keep suspension until 'active' arrives; while blurred resumes immediately
      themeOpticsPlugin.onActivity?.('hidden');
      const motionOnCfg = makeDefaultConfig({
        theme: { colorScheme: { mode: 'preset', preset: 'prism' }, motion: 'precision' },
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      h.setConfig(motionOnCfg);
      themeOpticsPlugin.onConfig?.(motionOnCfg);
      raf!.flushAll();
      expect(engine.isSuspended(), 'hidden + motion:precision stays suspended').toBe(true);

      themeOpticsPlugin.onActivity?.('blurred');
      expect(engine.isSuspended(), 'blurred + motion:precision allows unfocused hover').toBe(false);

      themeOpticsPlugin.onActivity?.('active');
      expect(engine.isSuspended(), 'active + motion:precision stays unsuspended').toBe(false);

      // 4. Post-abort onActivity calls (both via plugin property and captured stale closure) are safe no-ops
      const capturedOnActivity = themeOpticsPlugin.onActivity!;
      expect(typeof capturedOnActivity).toBe('function');

      ac.abort();
      expect(themeOpticsPlugin.onActivity).toBeUndefined();

      clearAllSpies();
      // Engine is still alive because this test holds a shared ref — stale callback MUST NOT touch it
      expect(engine.isDisposed()).toBe(false);
      expect(engine.isSuspended()).toBe(false);

      for (const state of allSevenStates) {
        expect(() => capturedOnActivity(state)).not.toThrow();
        expect(() => themeOpticsPlugin.onActivity?.(state)).not.toThrow();
      }
      expect(engine.isSuspended(), 'stale post-abort onActivity must not mutate live shared engine').toBe(false);
      expect(pointLightSuspendSpy).not.toHaveBeenCalled();
      expect(raf!.pendingCount()).toBe(0);
      assertNoForbiddenAttrs('post-abort');
      assertZeroScanOrRootRewrite('post-abort onActivity');
    } finally {
      releaseSharedSoftGlassEngine(document);
    }

    // 5. Verify pre-flush hidden arrives cleanly before engine creation and stays suspended on first mount flush, while blurred stays unsuspended
    {
      const hPre = trackHarness({
        config: makeDefaultConfig({
          theme: { motion: 'precision' },
          wallpaper: { source: { kind: 'aurora-ripple' } },
        }),
      });
      const acPre = trackAc();
      themeOpticsPlugin.mount(hPre.ctx, acPre.signal);
      themeOpticsPlugin.onActivity?.('hidden');
      raf!.flushAll();
      const preEngine = getSharedSoftGlassEngine(document);
      try {
        expect(preEngine.isSuspended(), 'pre-flush hidden must suspend engine on mount flush').toBe(true);
        themeOpticsPlugin.onActivity?.('blurred');
        expect(preEngine.isSuspended(), 'blurred after pre-flush hidden allows unfocused hover').toBe(false);
        themeOpticsPlugin.onActivity?.('active');
        expect(preEngine.isSuspended(), 'active after pre-flush hidden stays unsuspended').toBe(false);
      } finally {
        releaseSharedSoftGlassEngine(document);
      }
      acPre.abort();
    }

    // 6. Verify sub-panel mode & wallpaper-disabled primary mode also never stamp forbidden attributes
    for (const role of ['primary', 'sub-panel'] as const) {
      const h2 = trackHarness({
        config: makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } }),
        surfaceRole: role,
        sameOriginFrames: [subDoc1],
      });
      const ac2 = trackAc();
      themeOpticsPlugin.mount(h2.ctx, ac2.signal);
      raf!.flushAll();
      for (const state of ['scrolling', 'streaming', 'typing', 'idle', 'blurred', 'hidden', 'active'] as const) {
        themeOpticsPlugin.onActivity?.(state);
        assertNoForbiddenAttrs(`${role} stage-off ${state}`);
      }
      ac2.abort();
    }
  });

  it('38. lights real-world Antigravity Model Picker parent + Level-2 + Level-3 DOM-child submenus through overflow:hidden/auto scroll containers and active SmoothHeight overflow:clip with exact WebGL2 rects, strict non-nesting, and zero-residue teardown', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const ro = installScopedResizeObserver();
    const gfx = installSvgAndWebGL2Mock();
    let parentMenuRef: HTMLElement | null = null;
    let parentPlateRef: HTMLElement | null = null;
    const setParentMenuHeight = (hPx: number) => {
      if (parentMenuRef) {
        mockLayoutAndRect(parentMenuRef, { top: 420, left: 450, width: 320, height: hPx });
      }
      if (parentPlateRef) {
        mockLayoutAndRect(parentPlateRef, { top: 420, left: 450, width: 320, height: hPx });
      }
    };
    const waapi = installThemeWaapiMock({
      onAnimate: (el, keyframes) => {
        if (el === parentMenuRef) {
          const kf0H = Number.parseFloat(String(keyframes[0]?.height ?? ''));
          if (Number.isFinite(kf0H) && kf0H > 0) {
            setParentMenuHeight(kf0H);
          }
        }
      },
    });

    const dispatchPointerMove = (clientX: number, clientY: number) => {
      const ev = new Event('pointermove', { bubbles: true }) as PointerEvent;
      Object.defineProperty(ev, 'clientX', { value: clientX });
      Object.defineProperty(ev, 'clientY', { value: clientY });
      document.dispatchEvent(ev);
    };

    try {
      mountAntigravityWorkbenchDom();

      // Exact real-world Antigravity Model Picker DOM hierarchy:
      // [data-base-ui-portal] -> outerPositioner(position:absolute; transform:matrix(...))
      //   -> parentMenu([role="menu"]) -> [data-testid="model-selector-panel"](overflow:hidden)
      //     -> [data-testid="model-selector-scroll-container"](overflow:auto)
      //       -> submenuPositioner(position:fixed; transform:matrix(...))
      //         -> level2Submenu([role="menu"]) (completely to the right of parentMenu, 0 horizontal overlap!)
      //           -> level3Positioner(position:fixed; transform:matrix(...))
      //             -> level3Submenu([role="menu"]) (completely to the right of level2Submenu!)
      const portal = document.createElement('div');
      portal.setAttribute('data-base-ui-portal', '');

      const outerPositioner = document.createElement('div');
      outerPositioner.style.position = 'absolute';
      outerPositioner.style.transform = 'matrix(1, 0, 0, 1, 450, 420)';
      outerPositioner.style.overflow = 'visible';
      mockLayoutAndRect(outerPositioner, { top: 420, left: 450, width: 320, height: 280 });

      const parentMenu = document.createElement('div');
      parentMenu.setAttribute('role', 'menu');
      parentMenu.className = 'agy-overlay surface-glass';
      parentMenu.style.borderRadius = '10px';
      mockLayoutAndRect(parentMenu, { top: 420, left: 450, width: 320, height: 280 });
      parentMenuRef = parentMenu;

      const panel = document.createElement('div');
      panel.setAttribute('data-testid', 'model-selector-panel');
      panel.style.overflow = 'hidden';
      mockLayoutAndRect(panel, { top: 420, left: 450, width: 320, height: 280 });

      const scrollContainer = document.createElement('div');
      scrollContainer.setAttribute('data-testid', 'model-selector-scroll-container');
      scrollContainer.style.overflow = 'auto';
      mockLayoutAndRect(scrollContainer, { top: 420, left: 450, width: 320, height: 280 });

      const submenuPositioner = document.createElement('div');
      submenuPositioner.style.position = 'fixed';
      submenuPositioner.style.transform = 'matrix(1, 0, 0, 1, 774, 440)';
      submenuPositioner.style.overflow = 'visible';
      mockLayoutAndRect(submenuPositioner, { top: 440, left: 774, width: 180, height: 140 });

      // Zero horizontal overlap with scrollContainer [450..770]: left=774 > 770!
      const level2Submenu = document.createElement('div');
      level2Submenu.setAttribute('role', 'menu');
      level2Submenu.className = 'agy-overlay surface-glass';
      level2Submenu.style.borderRadius = '10px';
      mockLayoutAndRect(level2Submenu, { top: 440, left: 774, width: 180, height: 140 });

      const level3Positioner = document.createElement('div');
      level3Positioner.style.position = 'fixed';
      level3Positioner.style.transform = 'matrix(1, 0, 0, 1, 958, 440)';
      level3Positioner.style.overflow = 'visible';
      mockLayoutAndRect(level3Positioner, { top: 440, left: 958, width: 160, height: 120 });

      // Zero horizontal overlap with parentMenu [450..770] OR level2Submenu [774..954]: left=958 > 954!
      const level3Submenu = document.createElement('div');
      level3Submenu.setAttribute('role', 'menu');
      level3Submenu.className = 'agy-overlay surface-glass';
      level3Submenu.style.borderRadius = '10px';
      mockLayoutAndRect(level3Submenu, { top: 440, left: 958, width: 160, height: 120 });

      level3Positioner.appendChild(level3Submenu);
      level2Submenu.appendChild(level3Positioner);
      submenuPositioner.appendChild(level2Submenu);
      scrollContainer.appendChild(submenuPositioner);
      panel.appendChild(scrollContainer);
      parentMenu.appendChild(panel);
      outerPositioner.appendChild(parentMenu);
      portal.appendChild(outerPositioner);
      document.body.appendChild(portal);

      // Keep each dynamically prepended leaf-plate's mocked layout box synchronized with its host menu
      const origAttachSurface = SoftGlassEngine.prototype.attachSurface;
      vi.spyOn(SoftGlassEngine.prototype, 'attachSurface').mockImplementation(function (
        this: SoftGlassEngine,
        el,
        opts
      ) {
        if (el.getAttribute('data-apogee-glass-plate') === '1' && el.parentElement) {
          const pr = el.parentElement.getBoundingClientRect();
          if (pr.width > 0 && pr.height > 0) {
            mockLayoutAndRect(el, {
              top: pr.top,
              left: pr.left,
              width: pr.width,
              height: pr.height,
            });
          }
          if (el.parentElement === parentMenu) {
            parentPlateRef = el;
          }
        }
        return origAttachSurface.call(this, el, opts);
      });

      const cfg = makeDefaultConfig({
        theme: { motion: 'precision' },
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg });
      const ac = trackAc();

      themeOpticsPlugin.mount(h.ctx, ac.signal);
      // Vitest stubs `?inline` CSS imports to ""; hydrate the injected <style> with the real theme.css
      // so happy-dom evaluates the actual leaf-plate (`position: absolute`) & host (`position: relative; overflow: visible !important`) rules.
      const injectedStyle = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
      if (injectedStyle && !injectedStyle.textContent?.trim()) {
        injectedStyle.textContent = REAL_THEME_CSS;
      }
      raf!.flushAll(20);
      await flushMicrotasks();
      raf!.flushAll(20);

      // 1. All 3 menu levels mount non-nested leaf-plates with SVG Soft Glass
      const parentPlate = parentMenu.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]')!;
      const level2Plate = level2Submenu.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]')!;
      const level3Plate = level3Submenu.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]')!;
      expect(parentPlate, 'parent menu leaf-plate').not.toBeNull();
      expect(level2Plate, 'level-2 submenu leaf-plate').not.toBeNull();
      expect(level3Plate, 'level-3 submenu leaf-plate').not.toBeNull();
      assertHasSvgBackdropFilter(parentPlate, 'parentModelMenu');
      assertHasSvgBackdropFilter(level2Plate, 'level2Submenu');
      assertHasSvgBackdropFilter(level3Plate, 'level3Submenu');
      assertZeroNestedSoftGlass();

      // Verify theme.css styles are live in computed style (leaf-plate position:absolute, menu host position:relative)
      expect(window.getComputedStyle(parentPlate).position).toBe('absolute');
      expect(window.getComputedStyle(level2Plate).position).toBe('absolute');
      expect(window.getComputedStyle(level3Plate).position).toBe('absolute');
      expect(window.getComputedStyle(parentMenu).position).toBe('relative');
      expect(window.getComputedStyle(level2Submenu).position).toBe('relative');
      expect(window.getComputedStyle(level3Submenu).position).toBe('relative');

      // 2. Dispatch real pointermove over Level-2 submenu (860, 510) -> ALL 3 menus mount .sg-point-light-local
      //    canvases and receive non-zero WebGL2 uRenderRole=3 draws at their exact screen rects!
      gfx.draws.length = 0;
      dispatchPointerMove(860, 510);
      raf!.flushAll(80, 40);

      const parentCanvas = parentMenu.querySelector<HTMLCanvasElement>(':scope > .sg-point-light-local')!;
      const level2Canvas = level2Submenu.querySelector<HTMLCanvasElement>(':scope > .sg-point-light-local')!;
      const level3Canvas = level3Submenu.querySelector<HTMLCanvasElement>(':scope > .sg-point-light-local')!;

      for (const [label, plate, canvas, expW, expH] of [
        ['parentMenu', parentPlate, parentCanvas, 320, 280],
        ['level2Submenu', level2Plate, level2Canvas, 180, 140],
        ['level3Submenu', level3Plate, level3Canvas, 160, 120],
      ] as const) {
        expect(canvas, `${label}: .sg-point-light-local mounted`).not.toBeNull();
        expect(canvas.getAttribute('data-apogee-owned'), `${label}: owned`).toBe('1');
        expect(canvas.previousSibling, `${label}: immediately after leaf-plate`).toBe(plate);
        expect(canvas.style.zIndex, `${label}: under-content z-index -1`).toBe('-1');
        expect(canvas.style.display, `${label}: visible (not culled by scroll/panel)`).not.toBe('none');
        expect(canvas.style.width, `${label}: exact CSS width (+12px halo)`).toBe(`${expW + 12}px`);
        expect(canvas.style.height, `${label}: exact CSS height (+12px halo)`).toBe(`${expH + 12}px`);
      }

      const lastDrawFor = (w: number, hPx: number) =>
        gfx.draws.filter((d) => d.renderRole === 3 && d.quadRect[2] === w && d.quadRect[3] === hPx).at(-1);

      const pDraw1 = lastDrawFor(320, 280);
      const l2Draw1 = lastDrawFor(180, 140);
      const l3Draw1 = lastDrawFor(160, 120);
      expect(pDraw1, 'parentMenu received WebGL2 draw').toBeDefined();
      expect(l2Draw1, 'level2Submenu received WebGL2 draw despite zero X overlap with scroll-container').toBeDefined();
      expect(l3Draw1, 'level3Submenu received WebGL2 draw despite zero X overlap with parent & level2').toBeDefined();
      expect(pDraw1!.quadRect).toEqual([6, 6, 320, 280]);
      expect(pDraw1!.lightPos![0]).toBeCloseTo(860 - 450 + 6, 1);
      expect(pDraw1!.lightPos![1]).toBeCloseTo(510 - 420 + 6, 1);
      expect(l2Draw1!.quadRect).toEqual([6, 6, 180, 140]);
      expect(l2Draw1!.lightPos![0]).toBeCloseTo(860 - 774 + 6, 1);
      expect(l2Draw1!.lightPos![1]).toBeCloseTo(510 - 440 + 6, 1);
      expect(l3Draw1!.quadRect).toEqual([6, 6, 160, 120]);
      expect(l3Draw1!.lightPos![0]).toBeCloseTo(860 - 958 + 6, 1);
      expect(l3Draw1!.lightPos![1]).toBeCloseTo(510 - 440 + 6, 1);

      // Also verify pointermove directly over Level-3 submenu (1038, 500)
      gfx.draws.length = 0;
      dispatchPointerMove(1038, 500);
      raf!.flushAll(80, 40);
      const l3DrawHover = lastDrawFor(160, 120);
      expect(l3DrawHover, 'level3Submenu lit under direct hover').toBeDefined();
      expect(l3DrawHover!.lightPos![0]).toBeCloseTo(1038 - 958 + 6, 1);
      expect(l3DrawHover!.lightPos![1]).toBeCloseTo(500 - 440 + 6, 1);

      // 3. Trigger SmoothHeight (`overflow: clip !important`) on parentMenu (280 -> 360px) while submenus are open!
      setParentMenuHeight(360);
      ro.triggerBatch([
        { el: parentPlate, width: 320, height: 360 },
        { el: parentMenu, width: 320, height: 360 },
      ]);
      expect(waapi.calls.length, 'SmoothHeight started WAAPI on parentMenu').toBeGreaterThanOrEqual(1);
      const smoothCallIdx = waapi.calls.length - 1;
      expect(parentMenu.getAttribute('data-apogee-smooth-height')).toBe('1');
      expect(parentMenu.getAttribute('data-apogee-smooth-height-mode')).toBe('overflow-clip');
      expect(window.getComputedStyle(parentMenu).overflow).toBe('clip');

      // Advance parentMenu mid-glide to 320px while SmoothHeight overflow:clip !important is STILL active
      setParentMenuHeight(320);
      ro.triggerBatch([
        { el: parentPlate, width: 320, height: 320 },
        { el: parentMenu, width: 320, height: 320 },
      ]);
      expect(window.getComputedStyle(parentMenu).overflow).toBe('clip');

      // Dispatch fresh pointermove from idle so GlassPointLightEngine forces markAllAncestorsDirty()
      // while parentMenu actively holds inline `overflow: clip !important`!
      gfx.draws.length = 0;
      dispatchPointerMove(845, 495);
      raf!.flushAll(80, 40);

      expect(parentCanvas.style.display, 'parentMenu lit during SmoothHeight').not.toBe('none');
      expect(level2Canvas.style.display, 'level2Submenu 100% lit during parent SmoothHeight overflow:clip').not.toBe('none');
      expect(level3Canvas.style.display, 'level3Submenu 100% lit during parent SmoothHeight overflow:clip').not.toBe('none');

      const pDrawSmooth = lastDrawFor(320, 320);
      const l2DrawSmooth = lastDrawFor(180, 140);
      const l3DrawSmooth = lastDrawFor(160, 120);
      expect(pDrawSmooth, 'parentMenu WebGL2 draw at mid-glide height 320').toBeDefined();
      expect(l2DrawSmooth, 'level2Submenu WebGL2 draw unclipped during parent SmoothHeight').toBeDefined();
      expect(l3DrawSmooth, 'level3Submenu WebGL2 draw unclipped during parent SmoothHeight').toBeDefined();
      expect(l2DrawSmooth!.lightPos![0]).toBeCloseTo(845 - 774 + 6, 1);
      expect(l2DrawSmooth!.lightPos![1]).toBeCloseTo(495 - 440 + 6, 1);
      expect(l3DrawSmooth!.lightPos![0]).toBeCloseTo(845 - 958 + 6, 1);
      expect(l3DrawSmooth!.lightPos![1]).toBeCloseTo(495 - 440 + 6, 1);

      // 4. Dynamically mount a fresh Level-2 submenu via portal MutationObserver WHILE parentMenu is STILL running SmoothHeight!
      const dynPos = document.createElement('div');
      dynPos.style.position = 'fixed';
      dynPos.style.transform = 'matrix(1, 0, 0, 1, 774, 590)';
      dynPos.style.overflow = 'visible';
      const dynSubmenu = document.createElement('div');
      dynSubmenu.setAttribute('role', 'menu');
      dynSubmenu.className = 'agy-overlay surface-glass';
      dynSubmenu.style.borderRadius = '10px';
      mockLayoutAndRect(dynSubmenu, { top: 590, left: 774, width: 190, height: 110 });
      dynPos.appendChild(dynSubmenu);
      scrollContainer.appendChild(dynPos);

      await flushMicrotasks();
      raf!.flushAll(20);

      const dynPlate = dynSubmenu.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]')!;
      expect(dynPlate, 'dynamic submenu mounted leaf-plate while parent SmoothHeight active').not.toBeNull();
      assertHasSvgBackdropFilter(dynPlate, 'dynamicSubmenuDuringSmoothHeight');
      assertZeroNestedSoftGlass();

      gfx.draws.length = 0;
      dispatchPointerMove(830, 620);
      raf!.flushAll(80, 40);

      const dynCanvas = dynSubmenu.querySelector<HTMLCanvasElement>(':scope > .sg-point-light-local')!;
      expect(dynCanvas, 'dynamic submenu mounted .sg-point-light-local').not.toBeNull();
      expect(dynCanvas.style.display, 'dynamic submenu visible while parent has overflow:clip !important').not.toBe('none');
      const dynDraw = lastDrawFor(190, 110);
      expect(dynDraw, 'dynamic submenu received exact WebGL2 draw').toBeDefined();
      expect(dynDraw!.quadRect).toEqual([6, 6, 190, 110]);
      expect(dynDraw!.lightPos![0]).toBeCloseTo(830 - 774 + 6, 1);
      expect(dynDraw!.lightPos![1]).toBeCloseTo(620 - 590 + 6, 1);

      // 5. Finish parent SmoothHeight, then trigger SmoothHeight on Level-2 submenu (140 -> 200px)
      //    and verify Level-3 submenu (position:fixed inside Level-2) ALSO remains 100% unclipped!
      setParentMenuHeight(360);
      waapi.calls[smoothCallIdx].triggerFinish();
      raf!.flushAll(40, 40);
      expect(parentMenu.getAttribute('data-apogee-smooth-height')).toBeNull();
      expect(parentMenu.style.getPropertyValue('overflow')).toBe('');

      mockLayoutAndRect(level2Submenu, { top: 440, left: 774, width: 180, height: 200 });
      mockLayoutAndRect(level2Plate, { top: 440, left: 774, width: 180, height: 200 });
      ro.triggerBatch([
        { el: level2Plate, width: 180, height: 200 },
        { el: level2Submenu, width: 180, height: 200 },
      ]);
      expect(level2Submenu.getAttribute('data-apogee-smooth-height')).toBe('1');
      expect(window.getComputedStyle(level2Submenu).overflow).toBe('clip');

      gfx.draws.length = 0;
      dispatchPointerMove(1020, 500);
      raf!.flushAll(80, 40);
      expect(level3Canvas.style.display, 'level3Submenu 100% lit during level2 SmoothHeight overflow:clip').not.toBe('none');
      const l3DuringL2Smooth = lastDrawFor(160, 120);
      expect(l3DuringL2Smooth, 'level3Submenu WebGL2 draw unclipped during level2 SmoothHeight').toBeDefined();
      expect(l3DuringL2Smooth!.lightPos![0]).toBeCloseTo(1020 - 958 + 6, 1);
      expect(l3DuringL2Smooth!.lightPos![1]).toBeCloseTo(500 - 440 + 6, 1);

      waapi.calls.at(-1)!.triggerFinish();
      raf!.flushAll(40, 40);
      expect(level2Submenu.getAttribute('data-apogee-smooth-height')).toBeNull();
      expect(level2Submenu.style.getPropertyValue('overflow')).toBe('');
      assertZeroNestedSoftGlass();
      expect(gfx.getImageDataCalls()).toBe(0);

      ac.abort();
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
      expect(document.querySelectorAll('canvas')).toHaveLength(0);
      expect(document.querySelectorAll('filter')).toHaveLength(0);
    } finally {
      gfx.restore();
      waapi.restore();
      ro.restore();
      vi.useRealTimers();
    }
  });

  it('39. handles Base UI rapid submenu/popover/overview re-open (data-open="" + data-ending-style="", no data-closed) both mid-exit and brand-new without glass unmount or false ending phase, while keeping genuine closing retention & ignoring never-attached closing popups', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const svgCanvasMock = installSvgCanvas2DMock();
    try {
      const dom = mountAntigravityWorkbenchDom();
      mockRect(document.body, { top: 0, left: 0, width: 1911, height: 1002 });

      const portal = document.createElement('div');
      portal.setAttribute('data-base-ui-portal', '');
      document.body.appendChild(portal);

      const cfg = makeDefaultConfig({
        theme: { motion: 'precision' },
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(20);
      await flushMicrotasks();
      raf!.flushAll(20);

      // Mount steady open Model Picker parent menu + DOM-child Level-2 submenu + Popover + Overview single + Overview cards
      const parentMenu = document.createElement('div');
      parentMenu.setAttribute('role', 'menu');
      parentMenu.setAttribute('data-open', '');
      parentMenu.className = 'agy-overlay surface-glass';
      parentMenu.style.borderRadius = '10px';
      mockRect(parentMenu, { top: 300, left: 400, width: 280, height: 240 });

      const submenu = document.createElement('div');
      submenu.setAttribute('role', 'menu');
      submenu.setAttribute('data-open', '');
      submenu.className = 'agy-overlay surface-glass';
      submenu.style.borderRadius = '10px';
      mockRect(submenu, { top: 320, left: 684, width: 180, height: 140 });
      parentMenu.appendChild(submenu);

      const popover = document.createElement('div');
      popover.setAttribute('data-popover-popup', '');
      popover.setAttribute('data-open', '');
      popover.style.borderRadius = '8px';
      mockRect(popover, { top: 500, left: 900, width: 260, height: 160 });

      portal.append(parentMenu, popover);

      const overviewSingle = document.createElement('div');
      overviewSingle.setAttribute('data-testid', 'overview-panel-host-sibling');
      overviewSingle.setAttribute('data-open', '');
      overviewSingle.style.borderRadius = '12px';
      mockRect(overviewSingle, { top: 58, left: 1520, width: 320, height: 320 });
      const ovSinglePanel = document.createElement('div');
      ovSinglePanel.setAttribute('data-testid', 'overview-panel');
      ovSinglePanel.setAttribute('data-layout', 'single');
      overviewSingle.appendChild(ovSinglePanel);

      const overviewCards = document.createElement('div');
      overviewCards.setAttribute('data-testid', 'overview-panel-host-sibling');
      overviewCards.setAttribute('data-open', '');
      mockRect(overviewCards, { top: 420, left: 1520, width: 320, height: 280 });
      const ovCardsPanel = document.createElement('div');
      ovCardsPanel.setAttribute('data-testid', 'overview-panel');
      ovCardsPanel.setAttribute('data-layout', 'cards');
      const ovCard = document.createElement('div');
      ovCard.setAttribute('data-testid', 'overview-panel-overview-card');
      ovCard.style.borderRadius = '16px';
      mockRect(ovCard, { top: 432, left: 1530, width: 300, height: 120 });
      ovCardsPanel.appendChild(ovCard);
      overviewCards.appendChild(ovCardsPanel);

      dom.mainBody.append(overviewSingle, overviewCards);

      await flushMicrotasks();
      raf!.flushAll(20);

      const submenuPlate0 = submenu.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]')!;
      const popoverPlate0 = popover.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]')!;
      const ovSinglePlate0 = overviewSingle.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]')!;
      const ovCardPlate0 = ovCard.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]')!;
      assertHasSvgBackdropFilter(submenuPlate0, 'submenu-initial');
      assertHasSvgBackdropFilter(popoverPlate0, 'popover-initial');
      assertHasSvgBackdropFilter(ovSinglePlate0, 'ovSingle-initial');
      assertHasSvgBackdropFilter(ovCardPlate0, 'ovCard-initial');
      expect(overviewCards.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(overviewCards.getAttribute('data-apogee-popup-fade-host')).toBe('ancestor');

      // --- A. Repeated mid-exit rapid re-open cycles (close -> rapid re-open -> enter -> settle) ---
      const actors: ReadonlyArray<{ label: string; host: HTMLElement; plate: HTMLElement; glassHost: HTMLElement }> = [
        { label: 'submenu', host: submenu, plate: submenuPlate0, glassHost: submenu },
        { label: 'popover', host: popover, plate: popoverPlate0, glassHost: popover },
        { label: 'overviewSingle', host: overviewSingle, plate: ovSinglePlate0, glassHost: overviewSingle },
        { label: 'overviewCards', host: overviewCards, plate: ovCardPlate0, glassHost: ovCard },
      ];

      for (let cycle = 0; cycle < 3; cycle += 1) {
        // 1) Genuine close: remove data-open, add data-closed + data-ending-style -> stays attached with phase="ending"
        for (const a of actors) {
          a.host.removeAttribute('data-open');
          a.host.setAttribute('data-closed', '');
          a.host.setAttribute('data-ending-style', '');
          a.host.style.opacity = '0';
        }
        await flushMicrotasks();

        expect(parentMenu.getAttribute('data-apogee-popup-phase'), `cycle ${cycle}: parent stays steady`).toBeNull();
        for (const a of actors) {
          expect(a.host.getAttribute('data-apogee-popup-phase'), `cycle ${cycle} ${a.label}: genuine close -> ending`).toBe(
            'ending'
          );
          expect(
            a.glassHost.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]'),
            `cycle ${cycle} ${a.label}: keeps same glass plate during close`
          ).toBe(a.plate);
        }

        // 2) Rapid Base UI re-open mid-exit: remove data-closed, add data-open while data-ending-style is STILL set!
        for (const a of actors) {
          a.host.removeAttribute('data-closed');
          a.host.setAttribute('data-open', '');
        }
        await flushMicrotasks();

        for (const a of actors) {
          expect(
            a.host.getAttribute('data-apogee-popup-phase'),
            `cycle ${cycle} ${a.label}: rapid re-open -> starting (NOT ending!)`
          ).toBe('starting');
          expect(
            a.glassHost.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]'),
            `cycle ${cycle} ${a.label}: zero glass unmount/remount churn on rapid re-open`
          ).toBe(a.plate);
          assertHasSvgBackdropFilter(a.plate, `cycle ${cycle} ${a.label} rapid-reopen`);
        }

        // 3) Next frame: Base UI removes data-ending-style -> smoothly transitions to phase="entering" (0 rAF!)
        for (const a of actors) {
          a.host.removeAttribute('data-ending-style');
          a.host.style.opacity = '1';
        }
        await flushMicrotasks();

        for (const a of actors) {
          expect(
            a.host.getAttribute('data-apogee-popup-phase'),
            `cycle ${cycle} ${a.label}: removing data-ending-style -> entering`
          ).toBe('entering');
          assertHasSvgBackdropFilter(a.plate, `cycle ${cycle} ${a.label} entering`);
        }

        // 4) Settle via transform transitionend -> phase clears to null
        for (const a of actors) {
          dispatchTransitionEnd(a.host, 'transform', true);
          expect(a.host.getAttribute('data-apogee-popup-phase'), `cycle ${cycle} ${a.label}: settled`).toBeNull();
        }
      }

      // --- B. Brand-new submenu/popover/overview mounted directly in re-open state (data-open="" + data-ending-style="", opacity:0) ---
      const freshReopenSubmenu = document.createElement('div');
      freshReopenSubmenu.setAttribute('role', 'menu');
      freshReopenSubmenu.setAttribute('data-open', '');
      freshReopenSubmenu.setAttribute('data-ending-style', '');
      freshReopenSubmenu.className = 'agy-overlay surface-glass';
      freshReopenSubmenu.style.borderRadius = '10px';
      freshReopenSubmenu.style.opacity = '0';
      mockRect(freshReopenSubmenu, { top: 340, left: 868, width: 170, height: 110 });
      submenu.appendChild(freshReopenSubmenu);

      const freshReopenPopover = document.createElement('div');
      freshReopenPopover.setAttribute('data-popover-popup', '');
      freshReopenPopover.setAttribute('data-open', '');
      freshReopenPopover.setAttribute('data-ending-style', '');
      freshReopenPopover.style.borderRadius = '8px';
      freshReopenPopover.style.opacity = '0';
      mockRect(freshReopenPopover, { top: 120, left: 900, width: 240, height: 150 });
      portal.appendChild(freshReopenPopover);

      await flushMicrotasks();

      for (const [label, el] of [
        ['freshReopenSubmenu', freshReopenSubmenu],
        ['freshReopenPopover', freshReopenPopover],
      ] as const) {
        expect(el.getAttribute('data-apogee-glass-host'), `${label}: mounted immediately`).toBe('leaf-plate');
        assertHasSvgBackdropFilter(el.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]'), label);
        expect(el.getAttribute('data-apogee-popup-fade-host'), `${label}: fade-host self`).toBe('self');
        expect(el.getAttribute('data-apogee-popup-phase'), `${label}: phase="starting"`).toBe('starting');
      }

      freshReopenSubmenu.removeAttribute('data-ending-style');
      freshReopenPopover.removeAttribute('data-ending-style');
      await flushMicrotasks();
      expect(freshReopenSubmenu.getAttribute('data-apogee-popup-phase')).toBe('entering');
      expect(freshReopenPopover.getAttribute('data-apogee-popup-phase')).toBe('entering');

      // --- C. Brand-new never-attached genuine closing popups (data-closed="" + data-ending-style="", no data-open) MUST be strictly ignored! ---
      const neverAttachedClosingMenu = document.createElement('div');
      neverAttachedClosingMenu.setAttribute('role', 'menu');
      neverAttachedClosingMenu.setAttribute('data-closed', '');
      neverAttachedClosingMenu.setAttribute('data-ending-style', '');
      mockRect(neverAttachedClosingMenu, { top: 100, left: 100, width: 220, height: 140 });

      const neverAttachedClosingPopover = document.createElement('div');
      neverAttachedClosingPopover.setAttribute('data-popover-popup', '');
      neverAttachedClosingPopover.setAttribute('data-closed', '');
      neverAttachedClosingPopover.setAttribute('data-ending-style', '');
      neverAttachedClosingPopover.style.opacity = '0';
      mockRect(neverAttachedClosingPopover, { top: 260, left: 100, width: 220, height: 140 });

      portal.append(neverAttachedClosingMenu, neverAttachedClosingPopover);
      await flushMicrotasks();
      raf!.flushAll(10);

      for (const [label, el] of [
        ['neverAttachedClosingMenu', neverAttachedClosingMenu],
        ['neverAttachedClosingPopover', neverAttachedClosingPopover],
      ] as const) {
        expect(el.getAttribute('data-apogee-glass-host'), `${label}: never attached`).toBeNull();
        expect(el.querySelector(':scope > [data-apogee-glass-plate="1"]'), `${label}: no plate`).toBeNull();
        expect(el.getAttribute('data-apogee-popup-fade-host'), `${label}: no fade-host`).toBeNull();
        expect(el.getAttribute('data-apogee-popup-phase'), `${label}: no phase`).toBeNull();
      }

      assertZeroNestedSoftGlass();
      ac.abort();
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-popup-phase]')).toHaveLength(0);
    } finally {
      svgCanvasMock.restore();
      vi.useRealTimers();
    }
  });

  it('40. portal & layout observers react synchronously to isolated data-instant attribute mutations (clearing data-apogee-popup-phase while keeping glass/fade-host), while data-instant="false" never cancels active transitions', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const svgCanvasMock = installSvgCanvas2DMock();
    try {
      const dom = mountAntigravityWorkbenchDom();
      mockRect(document.body, { top: 0, left: 0, width: 1911, height: 1002 });

      const portal = document.createElement('div');
      portal.setAttribute('data-base-ui-portal', '');
      document.body.appendChild(portal);

      const cfg = makeDefaultConfig({
        theme: { motion: 'precision' },
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(20);
      await flushMicrotasks();
      raf!.flushAll(20);

      // 1. Portal targets: enteringMenu (entering), startingSubmenu (starting), endingPopover (ending)
      const enteringMenu = document.createElement('div');
      enteringMenu.setAttribute('role', 'menu');
      enteringMenu.setAttribute('data-open', '');
      enteringMenu.setAttribute('data-starting-style', '');
      enteringMenu.style.opacity = '0';
      mockRect(enteringMenu, { top: 200, left: 200, width: 240, height: 180 });

      const startingSubmenu = document.createElement('div');
      startingSubmenu.setAttribute('role', 'menu');
      startingSubmenu.setAttribute('data-open', '');
      startingSubmenu.setAttribute('data-starting-style', '');
      startingSubmenu.style.opacity = '0';
      mockRect(startingSubmenu, { top: 220, left: 444, width: 180, height: 120 });
      enteringMenu.appendChild(startingSubmenu);

      const endingPopover = document.createElement('div');
      endingPopover.setAttribute('data-popover-popup', '');
      endingPopover.setAttribute('data-open', '');
      mockRect(endingPopover, { top: 440, left: 200, width: 240, height: 160 });

      portal.append(enteringMenu, endingPopover);

      // 2. Layout targets (inside dom.mainBody, outside [data-base-ui-portal]): Overview single + Overview cards
      const ovSingle = document.createElement('div');
      ovSingle.setAttribute('data-testid', 'overview-panel-host-sibling');
      ovSingle.setAttribute('data-starting-style', '');
      ovSingle.style.opacity = '0';
      mockRect(ovSingle, { top: 58, left: 1520, width: 320, height: 300 });
      const ovSinglePanel = document.createElement('div');
      ovSinglePanel.setAttribute('data-testid', 'overview-panel');
      ovSinglePanel.setAttribute('data-layout', 'single');
      ovSingle.appendChild(ovSinglePanel);

      const ovCards = document.createElement('div');
      ovCards.setAttribute('data-testid', 'overview-panel-host-sibling');
      ovCards.setAttribute('data-starting-style', '');
      ovCards.style.opacity = '0';
      mockRect(ovCards, { top: 400, left: 1520, width: 320, height: 260 });
      const ovCardsPanel = document.createElement('div');
      ovCardsPanel.setAttribute('data-testid', 'overview-panel');
      ovCardsPanel.setAttribute('data-layout', 'cards');
      const ovCard = document.createElement('div');
      ovCard.setAttribute('data-testid', 'overview-panel-overview-card');
      mockRect(ovCard, { top: 412, left: 1530, width: 300, height: 120 });
      ovCardsPanel.appendChild(ovCard);
      ovCards.appendChild(ovCardsPanel);

      dom.mainBody.append(ovSingle, ovCards);
      await flushMicrotasks();

      // Advance enteringMenu & ovSingle to "entering", endingPopover to "ending"; keep startingSubmenu & ovCards in "starting"
      enteringMenu.removeAttribute('data-starting-style');
      enteringMenu.style.opacity = '1';
      ovSingle.removeAttribute('data-starting-style');
      ovSingle.style.opacity = '1';
      endingPopover.removeAttribute('data-open');
      endingPopover.setAttribute('data-closed', '');
      endingPopover.setAttribute('data-ending-style', '');
      endingPopover.style.opacity = '0';
      await flushMicrotasks();

      expect(enteringMenu.getAttribute('data-apogee-popup-phase')).toBe('entering');
      expect(startingSubmenu.getAttribute('data-apogee-popup-phase')).toBe('starting');
      expect(endingPopover.getAttribute('data-apogee-popup-phase')).toBe('ending');
      expect(ovSingle.getAttribute('data-apogee-popup-phase')).toBe('entering');
      expect(ovCards.getAttribute('data-apogee-popup-phase')).toBe('starting');

      // Counter-case: mutating data-instant="false" MUST NOT clear active entering/starting/ending phases!
      enteringMenu.setAttribute('data-instant', 'false');
      startingSubmenu.setAttribute('data-instant', 'false');
      endingPopover.setAttribute('data-instant', 'false');
      ovSingle.setAttribute('data-instant', 'false');
      ovCards.setAttribute('data-instant', 'false');
      await flushMicrotasks();

      expect(enteringMenu.getAttribute('data-apogee-popup-phase'), 'data-instant="false" preserves entering').toBe('entering');
      expect(startingSubmenu.getAttribute('data-apogee-popup-phase'), 'data-instant="false" preserves starting').toBe('starting');
      expect(endingPopover.getAttribute('data-apogee-popup-phase'), 'data-instant="false" preserves ending').toBe('ending');
      expect(ovSingle.getAttribute('data-apogee-popup-phase'), 'layout data-instant="false" preserves entering').toBe('entering');
      expect(ovCards.getAttribute('data-apogee-popup-phase'), 'layout cards data-instant="false" preserves starting').toBe('starting');

      // Isolated data-instant mutation ONLY (no other attr or DOM changes, 0 rAF!): MUST immediately clear data-apogee-popup-phase!
      enteringMenu.setAttribute('data-instant', '');
      startingSubmenu.setAttribute('data-instant', 'click');
      endingPopover.setAttribute('data-instant', 'dismiss');
      ovSingle.setAttribute('data-instant', '');
      ovCards.setAttribute('data-instant', 'dismiss');
      await flushMicrotasks();

      expect(enteringMenu.getAttribute('data-apogee-popup-phase'), 'portal observer clears entering on data-instant=""').toBeNull();
      expect(startingSubmenu.getAttribute('data-apogee-popup-phase'), 'portal observer clears starting on data-instant="click"').toBeNull();
      expect(endingPopover.getAttribute('data-apogee-popup-phase'), 'portal observer clears ending on data-instant="dismiss"').toBeNull();
      expect(ovSingle.getAttribute('data-apogee-popup-phase'), 'layout observer clears entering on data-instant=""').toBeNull();
      expect(ovCards.getAttribute('data-apogee-popup-phase'), 'layout observer clears starting on data-instant="dismiss"').toBeNull();

      // Fade-host Backdrop-Root lock and Soft Glass plates remain intact!
      expect(enteringMenu.getAttribute('data-apogee-popup-fade-host')).toBe('self');
      expect(startingSubmenu.getAttribute('data-apogee-popup-fade-host')).toBe('self');
      expect(endingPopover.getAttribute('data-apogee-popup-fade-host')).toBe('self');
      expect(ovSingle.getAttribute('data-apogee-popup-fade-host')).toBe('self');
      expect(ovCards.getAttribute('data-apogee-popup-fade-host')).toBe('ancestor');
      assertHasSvgBackdropFilter(enteringMenu.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]'), 'instant-menu');
      assertHasSvgBackdropFilter(ovSingle.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]'), 'instant-ovSingle');
      assertHasSvgBackdropFilter(ovCard.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]'), 'instant-ovCard');

      ac.abort();
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
    } finally {
      svgCanvasMock.restore();
      vi.useRealTimers();
    }
  });

  it('41. theme.css (BOTH raw & LightningCSS-minified) matches [data-ending-style]:not([data-open]) exit duration/transform/pointer-events/child-opacity directly, matches [data-starting-style] & [data-open][data-ending-style] starting zero-transition pose directly, and enforces [data-instant]:not([data-instant="false"]) transition:none', async () => {
    const svgCanvasMock = installSvgCanvas2DMock();
    try {
      const minifiedCss = new TextDecoder().decode(
        lightningTransform({
          filename: 'theme.css',
          code: Buffer.from(REAL_THEME_CSS, 'utf8'),
          minify: true,
        }).code
      );

      // Static hygiene guard on both raw & minified CSS
      for (const cssText of [stripCssComments(REAL_THEME_CSS), minifiedCss]) {
        expect(cssText).not.toMatch(/@keyframes\b/i);
        expect(cssText).not.toMatch(/@property\b/i);
        expect(cssText).not.toMatch(/data-testid\s*=/i);
        expect(cssText).not.toMatch(/(?:^|[^\w-])\.agy-/);
      }

      /** Forces happy-dom to recompute ancestor-dependent CSS rules instead of returning a stale cached declaration. */
      const freshComputedStyle = (el: HTMLElement): CSSStyleDeclaration => {
        el.setAttribute('data-apogee-test-recalc', '1');
        el.removeAttribute('data-apogee-test-recalc');
        return window.getComputedStyle(el);
      };

      const isZeroTransition = (cs: CSSStyleDeclaration): boolean => {
        const prop = (cs.transitionProperty || '').trim().toLowerCase();
        const raw = (cs.transition || '').trim().toLowerCase();
        return prop === 'none' || raw === 'none' || raw.startsWith('none ');
      };

      const hasExitDuration = (cs: CSSStyleDeclaration, timing: 'overlay' | 'overview'): boolean => {
        const dur = `${cs.transition || ''} ${cs.transitionDuration || ''}`;
        return timing === 'overlay'
          ? /(?:115ms|0?\.115s|--ap-dur-exit-fast)/i.test(dur)
          : /(?:165ms|0?\.165s|--ap-dur-exit-panel)/i.test(dur);
      };

      for (const variant of [
        { name: 'raw', css: REAL_THEME_CSS },
        { name: 'minified', css: minifiedCss },
      ] as const) {
        document.head.replaceChildren();
        document.body.replaceChildren();
        const dom = mountAntigravityWorkbenchDom();
        mockRect(document.body, { top: 0, left: 0, width: 1911, height: 1002 });

        const portal = document.createElement('div');
        portal.setAttribute('data-base-ui-portal', '');

        // Live overlay menu (self mode, side="bottom") with direct plate, local canvas, content, AND nested DOM-child submenu
        const menu = document.createElement('div');
        menu.setAttribute('role', 'menu');
        menu.setAttribute('data-open', '');
        menu.setAttribute('data-side', 'bottom');
        menu.style.borderRadius = '10px';
        mockRect(menu, { top: 300, left: 400, width: 280, height: 220 });
        const menuContent = document.createElement('ul');
        const childSubmenu = document.createElement('div');
        childSubmenu.setAttribute('role', 'menu');
        childSubmenu.setAttribute('data-open', '');
        childSubmenu.style.borderRadius = '10px';
        mockRect(childSubmenu, { top: 320, left: 684, width: 180, height: 120 });
        menu.append(menuContent, childSubmenu);
        portal.appendChild(menu);

        // Live overview single (self mode) & overview cards (ancestor mode)
        const ovSingle = document.createElement('div');
        ovSingle.setAttribute('data-testid', 'overview-panel-host-sibling');
        ovSingle.setAttribute('data-open', '');
        mockRect(ovSingle, { top: 58, left: 1520, width: 320, height: 300 });
        const ovSinglePanel = document.createElement('div');
        ovSinglePanel.setAttribute('data-testid', 'overview-panel');
        ovSinglePanel.setAttribute('data-layout', 'single');
        ovSingle.appendChild(ovSinglePanel);

        const ovCards = document.createElement('div');
        ovCards.setAttribute('data-testid', 'overview-panel-host-sibling');
        ovCards.setAttribute('data-open', '');
        mockRect(ovCards, { top: 400, left: 1520, width: 320, height: 260 });
        const ovCardsPanel = document.createElement('div');
        ovCardsPanel.setAttribute('data-testid', 'overview-panel');
        ovCardsPanel.setAttribute('data-layout', 'cards');
        const ovCard = document.createElement('div');
        ovCard.setAttribute('data-testid', 'overview-panel-overview-card');
        mockRect(ovCard, { top: 412, left: 1530, width: 300, height: 120 });
        const ovCardBody = document.createElement('div');
        ovCard.appendChild(ovCardBody);
        ovCardsPanel.appendChild(ovCard);
        ovCards.appendChild(ovCardsPanel);

        dom.mainBody.append(ovSingle, ovCards);
        document.body.appendChild(portal);

        const h = trackHarness({
          config: makeDefaultConfig({
            theme: { motion: 'precision' },
            wallpaper: { source: { kind: 'aurora-ripple' } },
          }),
        });
        const ac = trackAc();
        themeOpticsPlugin.mount(h.ctx, ac.signal);
        // Hydrate #apogee-theme-optics-css with the exact CSS variant under test (raw vs LightningCSS-minified)
        const styleEl = document.getElementById(STYLE_ID) as HTMLStyleElement;
        expect(styleEl, `${variant.name}: style tag injected`).not.toBeNull();
        styleEl.textContent = variant.css;

        raf!.flushAll(20);
        await flushMicrotasks();
        raf!.flushAll(20);

        // Attach synthetic .sg-point-light-local sibling inside menu to verify direct-child forwarding on local canvas too
        const menuPlate = menu.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]')!;
        const menuLight = document.createElement('canvas');
        menuLight.className = 'sg-point-light-local';
        menuLight.setAttribute('data-apogee-owned', '1');
        menuPlate.after(menuLight);

        const ovSinglePlate = ovSingle.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]')!;
        const ovCardPlate = ovCard.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]')!;

        // Baseline: all hosts steady (no data-apogee-popup-phase), pointer-events NOT none
        expect(menu.getAttribute('data-apogee-popup-phase')).toBeNull();
        expect(ovSingle.getAttribute('data-apogee-popup-phase')).toBeNull();
        expect(ovCards.getAttribute('data-apogee-popup-phase')).toBeNull();

        const checkCases: ReadonlyArray<{
          label: string;
          timing: 'overlay' | 'overview';
          host: HTMLElement;
          forwardedChildren: HTMLElement[];
          excludedChildren: HTMLElement[];
        }> = [
          {
            label: 'overlay-menu-self',
            timing: 'overlay',
            host: menu,
            forwardedChildren: [menuPlate, menuLight, menuContent],
            excludedChildren: [childSubmenu],
          },
          {
            label: 'overview-single-self',
            timing: 'overview',
            host: ovSingle,
            forwardedChildren: [ovSinglePlate, ovSinglePanel],
            excludedChildren: [],
          },
          {
            label: 'overview-cards-ancestor',
            timing: 'overview',
            host: ovCards,
            forwardedChildren: [ovCardPlate, ovCardBody],
            excludedChildren: [ovCard],
          },
        ];

        for (const tc of checkCases) {
          const tag = `${variant.name}/${tc.label}`;

          // ------------------------------------------------------------------
          // A. Direct [data-ending-style] exit WITHOUT data-apogee-popup-phase="ending"
          //    (simulates delayed attribute update -> exit transition MUST NOT cancel!)
          // ------------------------------------------------------------------
          tc.host.removeAttribute('data-open');
          tc.host.removeAttribute('data-apogee-popup-phase');
          tc.host.setAttribute('data-ending-style', '');

          const hostExitCs = freshComputedStyle(tc.host);
          expect(hostExitCs.opacity, `${tag} direct [data-ending-style]: host locked at opacity 1`).toBe('1');
          expect(hostExitCs.pointerEvents, `${tag} direct [data-ending-style]: immediate pointer-events:none`).toBe('none');
          expect(hasExitDuration(hostExitCs, tc.timing), `${tag} direct [data-ending-style]: host exit duration`).toBe(true);
          expect(hostExitCs.transform, `${tag} direct [data-ending-style]: host exit transform active`).not.toBe('');
          expect(hostExitCs.transform, `${tag} direct [data-ending-style]: host exit transform !== none`).not.toBe('none');

          for (const child of tc.forwardedChildren) {
            const cCs = freshComputedStyle(child);
            expect(cCs.opacity, `${tag} direct [data-ending-style]: forwarded child opacity:0`).toBe('0');
            expect(hasExitDuration(cCs, tc.timing), `${tag} direct [data-ending-style]: forwarded child exit duration`).toBe(
              true
            );
          }
          for (const excl of tc.excludedChildren) {
            const eCs = freshComputedStyle(excl);
            expect(eCs.opacity, `${tag} direct [data-ending-style]: excluded nested glass host NOT opacity:0`).not.toBe('0');
          }

          // Also verify [data-ending-style][data-open="false"] matches exit directly
          tc.host.setAttribute('data-open', 'false');
          const hostOpenFalseExitCs = freshComputedStyle(tc.host);
          expect(hostOpenFalseExitCs.pointerEvents, `${tag} [data-open="false"][data-ending-style]: pointer-events:none`).toBe(
            'none'
          );
          expect(
            hasExitDuration(hostOpenFalseExitCs, tc.timing),
            `${tag} [data-open="false"][data-ending-style]: exit duration`
          ).toBe(true);
          for (const child of tc.forwardedChildren) {
            expect(
              freshComputedStyle(child).opacity,
              `${tag} [data-open="false"][data-ending-style]: child opacity:0`
            ).toBe('0');
          }
          tc.host.removeAttribute('data-open');

          // Negative control: [data-ending-style="false"] MUST NOT trigger exit!
          tc.host.setAttribute('data-ending-style', 'false');
          expect(
            freshComputedStyle(tc.host).pointerEvents,
            `${tag} [data-ending-style="false"]: NOT pointer-events:none`
          ).not.toBe('none');
          for (const child of tc.forwardedChildren) {
            expect(
              freshComputedStyle(child).opacity,
              `${tag} [data-ending-style="false"]: child NOT forced to opacity:0`
            ).not.toBe('0');
          }

          // Also verify [data-apogee-popup-phase="ending"] alone (without [data-ending-style]) matches identically
          tc.host.removeAttribute('data-ending-style');
          tc.host.setAttribute('data-apogee-popup-phase', 'ending');
          const hostPhaseExitCs = freshComputedStyle(tc.host);
          expect(hostPhaseExitCs.pointerEvents, `${tag} phase="ending": pointer-events:none`).toBe('none');
          expect(hasExitDuration(hostPhaseExitCs, tc.timing), `${tag} phase="ending": exit duration`).toBe(true);
          expect(hostPhaseExitCs.transform, `${tag} phase="ending": exit transform`).not.toBe('none');
          for (const child of tc.forwardedChildren) {
            expect(freshComputedStyle(child).opacity, `${tag} phase="ending": child opacity:0`).toBe('0');
          }
          tc.host.removeAttribute('data-apogee-popup-phase');

          // ------------------------------------------------------------------
          // B. Direct starting zero-transition pose via ALL 3 triggers:
          //    1) [data-starting-style] (no phase attr!)
          //    2) [data-open][data-ending-style] (rapid re-open, no phase attr!)
          //    3) [data-apogee-popup-phase="starting"]
          // ------------------------------------------------------------------
          const startingTriggers: ReadonlyArray<{ name: string; apply: () => void; clear: () => void }> = [
            {
              name: 'direct [data-starting-style]',
              apply: () => {
                tc.host.setAttribute('data-open', '');
                tc.host.setAttribute('data-starting-style', '');
              },
              clear: () => {
                tc.host.removeAttribute('data-starting-style');
              },
            },
            {
              name: 'direct rapid-reopen [data-open][data-ending-style]',
              apply: () => {
                tc.host.setAttribute('data-open', '');
                tc.host.setAttribute('data-ending-style', '');
              },
              clear: () => {
                tc.host.removeAttribute('data-ending-style');
              },
            },
            {
              name: 'phase="starting"',
              apply: () => {
                tc.host.setAttribute('data-open', '');
                tc.host.setAttribute('data-apogee-popup-phase', 'starting');
              },
              clear: () => {
                tc.host.removeAttribute('data-apogee-popup-phase');
              },
            },
          ];

          for (const trig of startingTriggers) {
            trig.apply();
            const hostStartCs = freshComputedStyle(tc.host);
            expect(hostStartCs.opacity, `${tag} ${trig.name}: host locked at opacity 1`).toBe('1');
            expect(isZeroTransition(hostStartCs), `${tag} ${trig.name}: host transition:none`).toBe(true);
            expect(hostStartCs.transform, `${tag} ${trig.name}: host starting transform active`).not.toBe('');
            expect(hostStartCs.transform, `${tag} ${trig.name}: host starting transform !== none`).not.toBe('none');
            expect(
              hostStartCs.pointerEvents,
              `${tag} ${trig.name}: MUST NOT match exit pointer-events:none`
            ).not.toBe('none');

            for (const child of tc.forwardedChildren) {
              const cCs = freshComputedStyle(child);
              expect(cCs.opacity, `${tag} ${trig.name}: forwarded child opacity:0`).toBe('0');
              expect(
                isZeroTransition(cCs),
                `${tag} ${trig.name}: forwarded child transition:none (got transition="${cCs.transition}", prop="${cCs.transitionProperty}", dur="${cCs.transitionDuration}")`
              ).toBe(true);
            }
            for (const excl of tc.excludedChildren) {
              expect(
                freshComputedStyle(excl).opacity,
                `${tag} ${trig.name}: excluded nested host NOT forced to opacity:0`
              ).not.toBe('0');
            }
            trig.clear();
          }

          // ------------------------------------------------------------------
          // C. [data-instant] (excluding data-instant="false") forces transition:none on host & forwarded children
          //    even during active [data-apogee-popup-phase="entering"] or [data-ending-style]
          // ------------------------------------------------------------------
          tc.host.setAttribute('data-open', '');
          tc.host.setAttribute('data-apogee-popup-phase', 'entering');

          for (const instantVal of ['', 'click', 'dismiss'] as const) {
            tc.host.setAttribute('data-instant', instantVal);
            expect(
              isZeroTransition(freshComputedStyle(tc.host)),
              `${tag} data-instant="${instantVal}" (entering): host transition:none`
            ).toBe(true);
            for (const child of tc.forwardedChildren) {
              expect(
                isZeroTransition(freshComputedStyle(child)),
                `${tag} data-instant="${instantVal}" (entering): child transition:none`
              ).toBe(true);
            }
          }

          // Also force transition:none when [data-ending-style] + [data-instant] coexist!
          tc.host.removeAttribute('data-open');
          tc.host.removeAttribute('data-apogee-popup-phase');
          tc.host.setAttribute('data-ending-style', '');
          tc.host.setAttribute('data-instant', 'dismiss');
          expect(
            isZeroTransition(freshComputedStyle(tc.host)),
            `${tag} data-instant + [data-ending-style]: host transition:none`
          ).toBe(true);
          for (const child of tc.forwardedChildren) {
            expect(
              isZeroTransition(freshComputedStyle(child)),
              `${tag} data-instant + [data-ending-style]: child transition:none`
            ).toBe(true);
          }

          // Counter-case: data-instant="false" MUST be excluded (exit & entering transitions remain intact!)
          tc.host.setAttribute('data-instant', 'false');
          expect(
            isZeroTransition(freshComputedStyle(tc.host)),
            `${tag} data-instant="false" + [data-ending-style]: host transition NOT killed`
          ).toBe(false);
          expect(
            hasExitDuration(freshComputedStyle(tc.host), tc.timing),
            `${tag} data-instant="false" + [data-ending-style]: exit duration preserved`
          ).toBe(true);
          for (const child of tc.forwardedChildren) {
            expect(
              isZeroTransition(freshComputedStyle(child)),
              `${tag} data-instant="false" + [data-ending-style]: child transition NOT killed`
            ).toBe(false);
            expect(
              hasExitDuration(freshComputedStyle(child), tc.timing),
              `${tag} data-instant="false" + [data-ending-style]: child exit duration preserved`
            ).toBe(true);
          }

          // Restore steady open state for next case
          tc.host.removeAttribute('data-instant');
          tc.host.removeAttribute('data-ending-style');
          tc.host.setAttribute('data-open', '');
        }

        // Verify all 5 directional sides produce distinct non-none transforms on direct [data-ending-style],
        // direct [data-starting-style], and rapid re-open [data-open][data-ending-style]
        // (LightningCSS legitimately normalizes translate3d(0, -5px, 0) scale(0.975) -> translateY(-5px)scale(.975))
        const sideExpectations: ReadonlyArray<[string, RegExp]> = [
          ['bottom', /(?:translate3d\(0,\s*-5px,\s*0\)|translateY\(-5px\))\s*scale\(0?\.975\)/],
          ['top', /(?:translate3d\(0,\s*5px,\s*0\)|translateY\(5px\))\s*scale\(0?\.975\)/],
          ['right', /(?:translate3d\(-5px,\s*0,\s*0\)|translateX?\(-5px\))\s*scale\(0?\.975\)/],
          ['left', /(?:translate3d\(5px,\s*0,\s*0\)|translateX?\(5px\))\s*scale\(0?\.975\)/],
          ['top-right', /(?:translate3d\(0,\s*-8px,\s*0\)|translateY\(-8px\))\s*scale\(0?\.98\)/],
        ];
        for (const [side, expectedRe] of sideExpectations) {
          menu.setAttribute('data-apogee-popup-side', side);
          menu.removeAttribute('data-open');
          menu.setAttribute('data-ending-style', '');
          expect(
            freshComputedStyle(menu).transform,
            `${variant.name} side=${side} direct [data-ending-style] transform`
          ).toMatch(expectedRe);

          menu.setAttribute('data-open', '');
          expect(
            freshComputedStyle(menu).transform,
            `${variant.name} side=${side} rapid-reopen [data-open][data-ending-style] transform`
          ).toMatch(expectedRe);

          menu.removeAttribute('data-ending-style');
          menu.setAttribute('data-starting-style', '');
          expect(
            freshComputedStyle(menu).transform,
            `${variant.name} side=${side} direct [data-starting-style] transform`
          ).toMatch(expectedRe);
          menu.removeAttribute('data-starting-style');
        }

        ac.abort();
      }
    } finally {
      svgCanvasMock.restore();
    }
  });

  it('42. theme.css (BOTH raw & LightningCSS-minified): [data-instant]:not([data-instant="false"]) MUST still force transition:none on forwarded children under motion="reduced" (both [data-ending-style] and phase="entering")', async () => {
    const svgCanvasMock = installSvgCanvas2DMock();
    try {
      const minifiedCss = new TextDecoder().decode(
        lightningTransform({
          filename: 'theme.css',
          code: Buffer.from(REAL_THEME_CSS, 'utf8'),
          minify: true,
        }).code
      );

      const freshComputedStyle = (el: HTMLElement): CSSStyleDeclaration => {
        el.setAttribute('data-apogee-test-recalc', '1');
        el.removeAttribute('data-apogee-test-recalc');
        return window.getComputedStyle(el);
      };

      const isZeroTransition = (cs: CSSStyleDeclaration): boolean => {
        const prop = (cs.transitionProperty || '').trim().toLowerCase();
        const raw = (cs.transition || '').trim().toLowerCase();
        return prop === 'none' || raw === 'none' || raw.startsWith('none ');
      };

      for (const variant of [
        { name: 'raw', css: REAL_THEME_CSS },
        { name: 'minified', css: minifiedCss },
      ] as const) {
        document.head.replaceChildren();
        document.body.replaceChildren();
        const dom = mountAntigravityWorkbenchDom();
        mockRect(document.body, { top: 0, left: 0, width: 1911, height: 1002 });

        const portal = document.createElement('div');
        portal.setAttribute('data-base-ui-portal', '');
        const menu = document.createElement('div');
        menu.setAttribute('role', 'menu');
        menu.setAttribute('data-open', '');
        mockRect(menu, { top: 300, left: 400, width: 280, height: 220 });
        const menuContent = document.createElement('ul');
        menu.appendChild(menuContent);
        portal.appendChild(menu);

        const ovCards = document.createElement('div');
        ovCards.setAttribute('data-testid', 'overview-panel-host-sibling');
        ovCards.setAttribute('data-open', '');
        mockRect(ovCards, { top: 400, left: 1520, width: 320, height: 260 });
        const ovCardsPanel = document.createElement('div');
        ovCardsPanel.setAttribute('data-testid', 'overview-panel');
        ovCardsPanel.setAttribute('data-layout', 'cards');
        const ovCard = document.createElement('div');
        ovCard.setAttribute('data-testid', 'overview-panel-overview-card');
        mockRect(ovCard, { top: 412, left: 1530, width: 300, height: 120 });
        const ovCardBody = document.createElement('div');
        ovCard.appendChild(ovCardBody);
        ovCardsPanel.appendChild(ovCard);
        ovCards.appendChild(ovCardsPanel);

        dom.mainBody.appendChild(ovCards);
        document.body.appendChild(portal);

        const h = trackHarness({
          config: makeDefaultConfig({
            theme: { motion: 'reduced' },
            wallpaper: { source: { kind: 'aurora-ripple' } },
          }),
        });
        const ac = trackAc();
        themeOpticsPlugin.mount(h.ctx, ac.signal);
        const styleEl = document.getElementById(STYLE_ID) as HTMLStyleElement;
        styleEl.textContent = variant.css;

        raf!.flushAll(20);
        await flushMicrotasks();
        raf!.flushAll(20);

        expect(document.documentElement.getAttribute('data-apogee-motion')).toBe('reduced');

        const menuPlate = menu.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]')!;
        const ovCardPlate = ovCard.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]')!;

        for (const tc of [
          { label: 'self', host: menu, children: [menuPlate, menuContent] },
          { label: 'ancestor', host: ovCards, children: [ovCardPlate, ovCardBody] },
        ] as const) {
          // 1. Direct [data-ending-style] + [data-instant="dismiss"] under motion="reduced" -> MUST force transition:none!
          tc.host.removeAttribute('data-open');
          tc.host.setAttribute('data-ending-style', '');
          tc.host.setAttribute('data-instant', 'dismiss');

          expect(
            isZeroTransition(freshComputedStyle(tc.host)),
            `${variant.name}/${tc.label} reduced + data-instant + [data-ending-style]: host transition:none`
          ).toBe(true);
          for (const child of tc.children) {
            const cCs = freshComputedStyle(child);
            expect(
              isZeroTransition(cCs),
              `${variant.name}/${tc.label} reduced + data-instant + [data-ending-style]: child transition:none (got transition="${cCs.transition}")`
            ).toBe(true);
          }

          // 2. [data-apogee-popup-phase="entering"] + [data-instant=""] under motion="reduced" -> MUST force transition:none!
          tc.host.removeAttribute('data-ending-style');
          tc.host.setAttribute('data-open', '');
          tc.host.setAttribute('data-apogee-popup-phase', 'entering');
          tc.host.setAttribute('data-instant', '');
          for (const child of tc.children) {
            const cCs = freshComputedStyle(child);
            expect(
              isZeroTransition(cCs),
              `${variant.name}/${tc.label} reduced + data-instant + entering: child transition:none (got transition="${cCs.transition}")`
            ).toBe(true);
          }

          tc.host.removeAttribute('data-instant');
          tc.host.removeAttribute('data-apogee-popup-phase');
        }

        ac.abort();
      }
    } finally {
      svgCanvasMock.restore();
    }
  });

  it('43. Floating UI / Base UI <Positioner role="presentation"> pre-position frame (opacity: 0, NO data-starting-style/data-ending-style): synchronously (0 rAF) mounts leaf-plate at Frame 0 with phase="starting", transitions to phase="entering" on style update with zero re-attach, and settles cleanly across menu, DOM-child [data-nested] submenu, and popover', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const svgCanvasMock = installSvgCanvas2DMock();
    try {
      mountAntigravityWorkbenchDom();
      mockRect(document.body, { top: 0, left: 0, width: 1911, height: 1002 });

      const basePortal = document.createElement('div');
      basePortal.setAttribute('data-base-ui-portal', '');
      document.body.appendChild(basePortal);

      const h = trackHarness({
        config: makeDefaultConfig({
          theme: { motion: 'precision' },
          wallpaper: { source: { kind: 'aurora-ripple' } },
        }),
      });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(20);
      await flushMicrotasks();
      raf!.flushAll(20);

      // Steady already-open parent menu (will later host a pre-positioned DOM-child [data-nested] submenu)
      const parentPos = document.createElement('div');
      parentPos.setAttribute('role', 'presentation');
      parentPos.setAttribute('data-open', '');
      parentPos.setAttribute('style', 'position: fixed; left: 0px; top: 0px; transform: translate(302px, 25px);');
      mockRect(parentPos, { top: 25, left: 302, width: 280, height: 240 });

      const parentMenu = document.createElement('div');
      parentMenu.setAttribute('role', 'menu');
      parentMenu.setAttribute('data-open', '');
      parentMenu.style.borderRadius = '10px';
      mockRect(parentMenu, { top: 25, left: 302, width: 280, height: 240 });
      parentPos.appendChild(parentMenu);
      basePortal.appendChild(parentPos);

      await flushMicrotasks();
      raf!.flushAll(20);

      const parentPlate0 = parentMenu.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]')!;
      assertHasSvgBackdropFilter(parentPlate0, 'parentMenu-steady');
      expect(parentMenu.getAttribute('data-apogee-popup-phase')).toBeNull();

      // ------------------------------------------------------------------
      // Frame 0: Mount 3 popups in Floating UI / Base UI pre-position frame
      //          (<div role="presentation" data-open="" style="position: fixed; left: 0px; top: 0px; opacity: 0; transform: translate(0px, 0px);">)
      //          WITHOUT data-starting-style and WITHOUT data-ending-style!
      // ------------------------------------------------------------------
      const topMenuPos = document.createElement('div');
      topMenuPos.setAttribute('role', 'presentation');
      topMenuPos.setAttribute('data-open', '');
      topMenuPos.setAttribute(
        'style',
        'position: fixed; left: 0px; top: 0px; opacity: 0; transform: translate(0px, 0px);'
      );
      mockRect(topMenuPos, { top: 0, left: 0, width: 260, height: 210 });
      const topMenu = document.createElement('div');
      topMenu.setAttribute('role', 'menu');
      topMenu.setAttribute('data-open', '');
      topMenu.setAttribute('data-side', 'bottom');
      topMenu.style.borderRadius = '10px';
      mockRect(topMenu, { top: 0, left: 0, width: 260, height: 210 });
      topMenuPos.appendChild(topMenu);
      basePortal.appendChild(topMenuPos);

      const nestedPos = document.createElement('div');
      nestedPos.setAttribute('role', 'presentation');
      nestedPos.setAttribute('data-open', '');
      nestedPos.setAttribute(
        'style',
        'position: fixed; left: 0px; top: 0px; opacity: 0; transform: translate(0px, 0px);'
      );
      mockRect(nestedPos, { top: 0, left: 0, width: 180, height: 130 });
      const nestedSubmenu = document.createElement('div');
      nestedSubmenu.setAttribute('role', 'menu');
      nestedSubmenu.setAttribute('data-nested', '');
      nestedSubmenu.setAttribute('data-open', '');
      nestedSubmenu.setAttribute('data-side', 'right');
      nestedSubmenu.style.borderRadius = '10px';
      mockRect(nestedSubmenu, { top: 0, left: 0, width: 180, height: 130 });
      nestedPos.appendChild(nestedSubmenu);
      parentMenu.appendChild(nestedPos);

      // Popover mounted in a brand-new Floating UI portal
      const floatingPortal = document.createElement('div');
      floatingPortal.setAttribute('data-floating-ui-portal', '');
      const popoverPos = document.createElement('div');
      popoverPos.setAttribute('role', 'presentation');
      popoverPos.setAttribute('data-open', '');
      popoverPos.setAttribute(
        'style',
        'position: fixed; left: 0px; top: 0px; opacity: 0; transform: translate(0px, 0px);'
      );
      mockRect(popoverPos, { top: 0, left: 0, width: 240, height: 150 });
      const popover = document.createElement('div');
      popover.setAttribute('data-popover-popup', '');
      popover.setAttribute('data-open', '');
      popover.setAttribute('data-side', 'top');
      popover.style.borderRadius = '8px';
      mockRect(popover, { top: 0, left: 0, width: 240, height: 150 });
      popoverPos.appendChild(popover);
      floatingPortal.appendChild(popoverPos);
      document.body.appendChild(floatingPortal);

      // Strictly 0 rAF — microtasks only!
      await flushMicrotasks();

      const actors = [
        { label: 'topMenu', pos: topMenuPos, popup: topMenu },
        { label: 'nestedSubmenu', pos: nestedPos, popup: nestedSubmenu },
        { label: 'popover', pos: popoverPos, popup: popover },
      ] as const;

      const frame0Plates = new Map<HTMLElement, HTMLElement>();
      for (const a of actors) {
        expect(a.popup.getAttribute('data-apogee-glass-host'), `${a.label} Frame 0: leaf-plate attached (0 rAF)`).toBe(
          'leaf-plate'
        );
        const plate0 = a.popup.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
        assertHasSvgBackdropFilter(plate0, `${a.label} Frame 0`);
        frame0Plates.set(a.popup, plate0!);

        expect(a.popup.getAttribute('data-apogee-popup-fade-host'), `${a.label} Frame 0: fade-host self`).toBe('self');
        expect(a.popup.getAttribute('data-apogee-popup-timing'), `${a.label} Frame 0: overlay timing`).toBe('overlay');
        expect(a.popup.getAttribute('data-apogee-popup-phase'), `${a.label} Frame 0: phase="starting" (0 rAF)`).toBe(
          'starting'
        );

        // Positioner wrapper MUST NOT be mutated into a glass or fade host
        expect(a.pos.getAttribute('data-apogee-glass-host'), `${a.label} positioner untouched`).toBeNull();
        expect(a.pos.getAttribute('data-apogee-popup-phase'), `${a.label} positioner no phase`).toBeNull();
      }
      expect(parentMenu.getAttribute('data-apogee-popup-phase'), 'steady parent stays steady').toBeNull();
      expect(parentMenu.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]')).toBe(parentPlate0);
      assertZeroNestedSoftGlass();

      // ------------------------------------------------------------------
      // Frame 1: Positioners remove opacity: 0 and commit final coordinates
      //          ONE AT A TIME in isolated microtasks (ONLY style attribute
      //          mutated; strictly 0 rAF!) so one popup cannot mask another.
      // ------------------------------------------------------------------
      const attachSpy = vi.spyOn(SoftGlassEngine.prototype, 'attachSurface');

      // 1) Isolated style mutation on topMenuPos ONLY
      topMenuPos.setAttribute('style', 'position: fixed; left: 0px; top: 0px; transform: translate(302px, 25px);');
      mockRect(topMenuPos, { top: 25, left: 302, width: 260, height: 210 });
      mockRect(topMenu, { top: 25, left: 302, width: 260, height: 210 });
      await flushMicrotasks();

      const frame1Failures: string[] = [];
      if (topMenu.getAttribute('data-apogee-popup-phase') !== 'entering') {
        frame1Failures.push(`topMenu isolated style mutation: expected entering, got ${topMenu.getAttribute('data-apogee-popup-phase')}`);
      }
      if (nestedSubmenu.getAttribute('data-apogee-popup-phase') !== 'starting') {
        frame1Failures.push(`nestedSubmenu should still be starting before its own style update, got ${nestedSubmenu.getAttribute('data-apogee-popup-phase')}`);
      }
      if (popover.getAttribute('data-apogee-popup-phase') !== 'starting') {
        frame1Failures.push(`popover should still be starting before its own style update, got ${popover.getAttribute('data-apogee-popup-phase')}`);
      }

      // 2) Isolated style mutation on nestedPos ONLY
      nestedPos.style.removeProperty('opacity');
      nestedPos.style.transform = 'translate(586px, 45px)';
      mockRect(nestedPos, { top: 45, left: 586, width: 180, height: 130 });
      mockRect(nestedSubmenu, { top: 45, left: 586, width: 180, height: 130 });
      await flushMicrotasks();

      if (nestedSubmenu.getAttribute('data-apogee-popup-phase') !== 'entering') {
        frame1Failures.push(`nestedSubmenu isolated style mutation: expected entering, got ${nestedSubmenu.getAttribute('data-apogee-popup-phase')}`);
      }
      if (popover.getAttribute('data-apogee-popup-phase') !== 'starting') {
        frame1Failures.push(`popover should still be starting before its own style update (2), got ${popover.getAttribute('data-apogee-popup-phase')}`);
      }

      // 3) Isolated style mutation on popoverPos ONLY
      popoverPos.setAttribute('style', 'position: fixed; left: 0px; top: 0px; transform: translate(420px, 180px);');
      mockRect(popoverPos, { top: 180, left: 420, width: 240, height: 150 });
      mockRect(popover, { top: 180, left: 420, width: 240, height: 150 });
      await flushMicrotasks();

      if (popover.getAttribute('data-apogee-popup-phase') !== 'entering') {
        frame1Failures.push(`popover isolated style mutation: expected entering, got ${popover.getAttribute('data-apogee-popup-phase')}`);
      }

      expect(attachSpy, 'Frame 1 must NOT re-attach any Soft Glass surface').not.toHaveBeenCalled();
      expect(frame1Failures).toEqual([]);

      for (const a of actors) {
        expect(
          a.popup.getAttribute('data-apogee-popup-phase'),
          `${a.label} Frame 1: synchronous 0-rAF transition starting -> entering`
        ).toBe('entering');
        const currentPlate = a.popup.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
        expect(currentPlate, `${a.label} Frame 1: exact same leaf-plate instance (zero re-attach)`).toBe(
          frame0Plates.get(a.popup)
        );
        assertHasSvgBackdropFilter(currentPlate, `${a.label} Frame 1`);
      }
      expect(parentMenu.getAttribute('data-apogee-popup-phase'), 'parentMenu stays steady during submenu enter').toBeNull();
      expect(parentMenu.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]')).toBe(parentPlate0);
      expect(topMenuPos.style.transform).toContain('302px');
      expect(nestedPos.style.transform).toContain('586px');
      expect(popoverPos.style.transform).toContain('420px');
      assertZeroNestedSoftGlass();

      // ------------------------------------------------------------------
      // Frame 2: Settle cleanly to steady (transform transitionend + fallback timer)
      // ------------------------------------------------------------------
      dispatchTransitionEnd(topMenu, 'transform', true);
      dispatchTransitionEnd(nestedSubmenu, 'transform', true);
      expect(topMenu.getAttribute('data-apogee-popup-phase'), 'topMenu settled via transitionend').toBeNull();
      expect(nestedSubmenu.getAttribute('data-apogee-popup-phase'), 'nestedSubmenu settled via transitionend').toBeNull();

      // Popover settles via fallback timer even if transitionend never fires
      expect(popover.getAttribute('data-apogee-popup-phase')).toBe('entering');
      vi.advanceTimersByTime(600);
      expect(popover.getAttribute('data-apogee-popup-phase'), 'popover settled via fallback timer').toBeNull();

      for (const a of actors) {
        expect(a.popup.getAttribute('data-apogee-popup-fade-host'), `${a.label} steady: fade-host retained`).toBe('self');
        const steadyPlate = a.popup.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
        expect(steadyPlate, `${a.label} steady: same Frame 0 plate retained`).toBe(frame0Plates.get(a.popup));
        assertHasSvgBackdropFilter(steadyPlate, `${a.label} steady`);
      }

      // Teardown on ac.abort() MUST leave zero residue
      ac.abort();
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-glass-host]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-glass-plate="1"]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-glass-attached]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-popup-fade-host]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-popup-phase]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-popup-timing]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-popup-side]')).toHaveLength(0);
      expect(document.getElementById(STYLE_ID)).toBeNull();
      expect(document.getElementById(REGION_A_GLASS_ID)).toBeNull();

      // Post-teardown mutation on positioner style must NOT revive observers or attach residue
      topMenuPos.setAttribute('style', 'position: fixed; left: 0px; top: 0px; opacity: 0; transform: translate(0px, 0px);');
      await flushMicrotasks();
      raf!.flushAll(10);
      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-popup-phase]')).toHaveLength(0);
    } finally {
      svgCanvasMock.restore();
      vi.useRealTimers();
    }
  });

  it('44. Floating UI / Base UI pre-position adversarial counter-cases: rejects closed/un-open role="presentation" & non-presentation plain opacity:0 wrappers', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const svgCanvasMock = installSvgCanvas2DMock();
    try {
      mountAntigravityWorkbenchDom();
      mockRect(document.body, { top: 0, left: 0, width: 1911, height: 1002 });

      const portal = document.createElement('div');
      portal.setAttribute('data-base-ui-portal', '');
      document.body.appendChild(portal);

      const h = trackHarness({
        config: makeDefaultConfig({
          theme: { motion: 'precision' },
          wallpaper: { source: { kind: 'aurora-ripple' } },
        }),
      });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(20);
      await flushMicrotasks();
      raf!.flushAll(20);

      // ------------------------------------------------------------------
      // A. Closed / un-open <div role="presentation" style="opacity: 0">
      //    and non-presentation plain <div style="opacity: 0"> MUST be rejected!
      // ------------------------------------------------------------------
      const rejectedCases: Array<{ label: string; popup: HTMLElement }> = [];
      const mountRejected = (
        label: string,
        setupWrapper: (w: HTMLDivElement) => void,
        popupKind: 'menu' | 'nested-menu' | 'popover',
        innerOpen = false
      ) => {
        const w = document.createElement('div');
        w.setAttribute('style', 'position: fixed; left: 0px; top: 0px; opacity: 0; transform: translate(0px, 0px);');
        setupWrapper(w);
        mockRect(w, { top: 0, left: 0, width: 220, height: 150 });

        const p = document.createElement('div');
        if (popupKind === 'popover') {
          p.setAttribute('data-popover-popup', '');
        } else {
          p.setAttribute('role', 'menu');
          if (popupKind === 'nested-menu') p.setAttribute('data-nested', '');
        }
        if (innerOpen) p.setAttribute('data-open', '');
        mockRect(p, { top: 0, left: 0, width: 220, height: 150 });
        w.appendChild(p);
        portal.appendChild(w);
        rejectedCases.push({ label, popup: p });
      };

      mountRejected('pres-no-data-open:menu', (w) => w.setAttribute('role', 'presentation'), 'menu', false);
      mountRejected('pres-no-data-open:menu-inner-open', (w) => w.setAttribute('role', 'presentation'), 'menu', true);
      mountRejected(
        'pres-data-open-false:nested',
        (w) => {
          w.setAttribute('role', 'presentation');
          w.setAttribute('data-open', 'false');
        },
        'nested-menu',
        true
      );
      mountRejected(
        'pres-data-closed:popover',
        (w) => {
          w.setAttribute('role', 'presentation');
          w.setAttribute('data-closed', '');
        },
        'popover',
        false
      );
      mountRejected(
        'pres-open-and-closed:menu',
        (w) => {
          w.setAttribute('role', 'presentation');
          w.setAttribute('data-open', '');
          w.setAttribute('data-closed', '');
        },
        'menu',
        true
      );
      mountRejected(
        'pres-state-closed:popover',
        (w) => {
          w.setAttribute('role', 'presentation');
          w.setAttribute('data-open', '');
          w.setAttribute('data-state', 'closed');
        },
        'popover',
        true
      );
      mountRejected('plain-div-no-role:menu', () => {}, 'menu', false);
      mountRejected('plain-div-with-open:popover', (w) => w.setAttribute('data-open', ''), 'popover', true);
      mountRejected(
        'wrong-role-group-with-open:nested',
        (w) => {
          w.setAttribute('role', 'group');
          w.setAttribute('data-open', '');
        },
        'nested-menu',
        true
      );

      await flushMicrotasks();
      raf!.flushAll(20);

      // All rejected counter-cases MUST have zero glass and zero fade attributes
      const rejectedFailures: string[] = [];
      for (const { label, popup } of rejectedCases) {
        if (popup.getAttribute('data-apogee-glass-host') !== null) {
          rejectedFailures.push(`${label}: glass-host=${popup.getAttribute('data-apogee-glass-host')}`);
        }
        if (popup.querySelector(':scope > [data-apogee-glass-plate="1"]') !== null) {
          rejectedFailures.push(`${label}: unexpected leaf-plate`);
        }
        if (popup.getAttribute('data-apogee-popup-fade-host') !== null) {
          rejectedFailures.push(`${label}: fade-host=${popup.getAttribute('data-apogee-popup-fade-host')}`);
        }
        if (popup.getAttribute('data-apogee-popup-phase') !== null) {
          rejectedFailures.push(`${label}: phase=${popup.getAttribute('data-apogee-popup-phase')}`);
        }
      }
      expect(rejectedFailures).toEqual([]);

      // Teardown on ac.abort() MUST leave zero residue
      ac.abort();
      vi.advanceTimersByTime(1000);
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-glass-host]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-popup-phase]')).toHaveLength(0);
    } finally {
      svgCanvasMock.restore();
      vi.useRealTimers();
    }
  });

  it('45. Floating UI / Base UI pre-position data-instant="" counter-case & mid-flight ac.abort() zero-residue teardown', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const svgCanvasMock = installSvgCanvas2DMock();
    try {
      mountAntigravityWorkbenchDom();
      mockRect(document.body, { top: 0, left: 0, width: 1911, height: 1002 });

      const portal = document.createElement('div');
      portal.setAttribute('data-base-ui-portal', '');
      document.body.appendChild(portal);

      const h = trackHarness({
        config: makeDefaultConfig({
          theme: { motion: 'precision' },
          wallpaper: { source: { kind: 'aurora-ripple' } },
        }),
      });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(20);
      await flushMicrotasks();
      raf!.flushAll(20);

      // Pre-position <div role="presentation" data-open="" style="opacity: 0">
      // wrapping data-instant="" popups MUST NOT enter "starting" or "entering"
      const instantPosMenu = document.createElement('div');
      instantPosMenu.setAttribute('role', 'presentation');
      instantPosMenu.setAttribute('data-open', '');
      instantPosMenu.setAttribute(
        'style',
        'position: fixed; left: 0px; top: 0px; opacity: 0; transform: translate(0px, 0px);'
      );
      mockRect(instantPosMenu, { top: 0, left: 0, width: 220, height: 150 });
      const instantMenu = document.createElement('div');
      instantMenu.setAttribute('role', 'menu');
      instantMenu.setAttribute('data-open', '');
      instantMenu.setAttribute('data-instant', '');
      mockRect(instantMenu, { top: 0, left: 0, width: 220, height: 150 });
      instantPosMenu.appendChild(instantMenu);

      const instantPosPopover = document.createElement('div');
      instantPosPopover.setAttribute('role', 'presentation');
      instantPosPopover.setAttribute('data-open', '');
      instantPosPopover.setAttribute(
        'style',
        'position: fixed; left: 0px; top: 0px; opacity: 0; transform: translate(0px, 0px);'
      );
      mockRect(instantPosPopover, { top: 0, left: 0, width: 220, height: 150 });
      const instantPopover = document.createElement('div');
      instantPopover.setAttribute('data-popover-popup', '');
      instantPopover.setAttribute('data-open', '');
      instantPopover.setAttribute('data-instant', 'click');
      mockRect(instantPopover, { top: 0, left: 0, width: 220, height: 150 });
      instantPosPopover.appendChild(instantPopover);

      // Control: data-instant="false" inside pre-position wrapper MUST still enter starting -> entering
      const nonInstantPos = document.createElement('div');
      nonInstantPos.setAttribute('role', 'presentation');
      nonInstantPos.setAttribute('data-open', '');
      nonInstantPos.setAttribute(
        'style',
        'position: fixed; left: 0px; top: 0px; opacity: 0; transform: translate(0px, 0px);'
      );
      mockRect(nonInstantPos, { top: 0, left: 0, width: 220, height: 150 });
      const nonInstantMenu = document.createElement('div');
      nonInstantMenu.setAttribute('role', 'menu');
      nonInstantMenu.setAttribute('data-open', '');
      nonInstantMenu.setAttribute('data-instant', 'false');
      mockRect(nonInstantMenu, { top: 0, left: 0, width: 220, height: 150 });
      nonInstantPos.appendChild(nonInstantMenu);

      // Mid-flight starting actor (kept in starting until abort to test mid-flight teardown residue)
      const midFlightPos = document.createElement('div');
      midFlightPos.setAttribute('role', 'presentation');
      midFlightPos.setAttribute('data-open', '');
      midFlightPos.setAttribute(
        'style',
        'position: fixed; left: 0px; top: 0px; opacity: 0; transform: translate(0px, 0px);'
      );
      mockRect(midFlightPos, { top: 0, left: 0, width: 220, height: 150 });
      const midFlightMenu = document.createElement('div');
      midFlightMenu.setAttribute('role', 'menu');
      midFlightMenu.setAttribute('data-open', '');
      mockRect(midFlightMenu, { top: 0, left: 0, width: 220, height: 150 });
      midFlightPos.appendChild(midFlightMenu);

      portal.append(instantPosMenu, instantPosPopover, nonInstantPos, midFlightPos);
      await flushMicrotasks();

      // data-instant="" / data-instant="click" MUST attach glass but NEVER enter "starting"
      const instantMenuPlate0 = instantMenu.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
      const instantPopoverPlate0 = instantPopover.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
      assertHasSvgBackdropFilter(instantMenuPlate0, 'instantMenu Frame 0');
      assertHasSvgBackdropFilter(instantPopoverPlate0, 'instantPopover Frame 0');
      expect(instantMenu.getAttribute('data-apogee-popup-phase'), 'instantMenu Frame 0 must NOT be starting').toBeNull();
      expect(instantPopover.getAttribute('data-apogee-popup-phase'), 'instantPopover Frame 0 must NOT be starting').toBeNull();

      // data-instant="false" and midFlightMenu ARE in "starting"
      expect(nonInstantMenu.getAttribute('data-apogee-popup-phase')).toBe('starting');
      expect(midFlightMenu.getAttribute('data-apogee-popup-phase')).toBe('starting');

      // Frame 1: remove opacity: 0 from instant & nonInstant positioners in isolated microtasks (0 rAF!)
      instantPosMenu.setAttribute('style', 'position: fixed; left: 0px; top: 0px; transform: translate(302px, 25px);');
      await flushMicrotasks();
      expect(instantMenu.getAttribute('data-apogee-popup-phase'), 'instantMenu Frame 1 must NOT be entering').toBeNull();
      expect(instantMenu.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]')).toBe(instantMenuPlate0);

      instantPosPopover.setAttribute('style', 'position: fixed; left: 0px; top: 0px; transform: translate(540px, 25px);');
      await flushMicrotasks();
      expect(instantPopover.getAttribute('data-apogee-popup-phase'), 'instantPopover Frame 1 must NOT be entering').toBeNull();
      expect(instantPopover.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]')).toBe(instantPopoverPlate0);

      nonInstantPos.setAttribute('style', 'position: fixed; left: 0px; top: 0px; transform: translate(780px, 25px);');
      await flushMicrotasks();
      expect(nonInstantMenu.getAttribute('data-apogee-popup-phase'), 'data-instant="false" transitions to entering').toBe(
        'entering'
      );
      expect(midFlightMenu.getAttribute('data-apogee-popup-phase'), 'midFlightMenu still starting').toBe('starting');

      // Mid-flight teardown (while nonInstantMenu is "entering" and midFlightMenu is "starting"): ZERO residue!
      ac.abort();
      vi.advanceTimersByTime(1000);
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-glass-host]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-glass-plate="1"]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-glass-attached]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-popup-fade-host]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-popup-phase]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-popup-timing]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-popup-side]')).toHaveLength(0);
      expect(document.getElementById(STYLE_ID)).toBeNull();
      expect(document.getElementById(REGION_A_GLASS_ID)).toBeNull();
    } finally {
      svgCanvasMock.restore();
      vi.useRealTimers();
    }
  });

  it('46. validates COLOR_THEME_PRESETS contract and enforces unified point-light stop precedence (pureWhiteLight > follow-background media adaptive > preset fallback)', () => {
    const allPresets: readonly ColorThemePreset[] = COLOR_THEME_PRESET_ORDER;

    // 1. Validate shared COLOR_THEME_PRESETS contract
    expect(Object.keys(COLOR_THEME_PRESETS).sort()).toEqual([...allPresets].sort());
    const stopSignatures = new Set<string>();
    for (const preset of allPresets) {
      const stops = COLOR_THEME_PRESETS[preset].dark.lightStops;
      expect(stops).toHaveLength(6);
      for (const color of stops) {
        expect(color).toMatch(/^#[0-9a-fA-F]{6}$/);
      }
      stopSignatures.add(stops.join(','));
    }
    expect(stopSignatures.size).toBe(allPresets.length);

    // 2. Mount theme-optics with unified preset + aurora-ripple
    mountAntigravityWorkbenchDom();
    const initialCfg = makeDefaultConfig({
      theme: { colorScheme: { mode: 'preset', preset: 'cobalt' } },
      softGlass: { masterIntensity: 1.3, pureWhiteLight: false },
      wallpaper: {
        source: { kind: 'aurora-ripple' },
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
      },
    });
    const h = trackHarness({ config: initialCfg, adaptivePalette: null });
    const ac = trackAc();
    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    const engine = getSharedSoftGlassEngine(document);
    try {
      // 2a. Every unified preset populates point-light with exact COLOR_THEME_PRESETS[preset].lightStops
      for (const preset of allPresets) {
        const next = makeDefaultConfig({
          theme: { colorScheme: { mode: 'preset', preset } },
          softGlass: { masterIntensity: 1.3, pureWhiteLight: false },
          wallpaper: {
            source: { kind: 'aurora-ripple' },
          },
        });
        h.setConfig(next);
        themeOpticsPlugin.onConfig?.(next);
        raf!.flushAll();

        const pl = engine.getPointLightConfig();
        expect(pl.colorMode).toBe('sectoral');
        expect(pl.intensity).toBeCloseTo(1.3, 2);
        expect(pl.sectorStops.map((s) => s.color)).toEqual(COLOR_THEME_PRESETS[preset].dark.lightStops);
        expect(pl.sectorStops.map((s) => s.angleDeg)).toEqual([0, 60, 120, 180, 240, 300]);
      }

      // 2b. Circular dependency guard: follow-background on non-media stage ('aurora-ripple' or 'none')
      //     MUST fall back to preset stops even if a stale adaptivePalette exists
      const adaptive = makeAdaptivePalette();
      h.setAdaptive(adaptive);
      themeOpticsPlugin.onAdaptivePalette?.(adaptive);
      const circularCfg = makeDefaultConfig({
        theme: { colorScheme: { mode: 'follow-background', preset: 'nebula' } },
        softGlass: { masterIntensity: 1.3, pureWhiteLight: false },
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      h.setConfig(circularCfg);
      themeOpticsPlugin.onConfig?.(circularCfg);
      raf!.flushAll();
      expect(engine.getPointLightConfig().sectorStops.map((s) => s.color)).toEqual(
        COLOR_THEME_PRESETS.nebula.dark.lightStops
      );

      // 2c. Media-backed Follow Background uses adaptive.lightStops
      const mediaFollowCfg = makeDefaultConfig({
        theme: { colorScheme: { mode: 'follow-background', preset: 'nebula' } },
        softGlass: { masterIntensity: 1.3, pureWhiteLight: false },
        wallpaper: { source: { kind: 'static-image', path: 'C:/wall.png' } },
      });
      h.setConfig(mediaFollowCfg);
      themeOpticsPlugin.onConfig?.(mediaFollowCfg);
      raf!.flushAll();
      expect(engine.getPointLightConfig().sectorStops.map((s) => s.color)).toEqual(
        adaptive.lightStops
      );

      // 2d. pureWhiteLight overrides both preset and adaptive stops into solid soft-white light
      const whiteCfg = makeDefaultConfig({
        theme: { colorScheme: { mode: 'follow-background', preset: 'nebula' } },
        softGlass: { masterIntensity: 1.3, pureWhiteLight: true },
        wallpaper: { source: { kind: 'static-image', path: 'C:/wall.png' } },
      });
      h.setConfig(whiteCfg);
      themeOpticsPlugin.onConfig?.(whiteCfg);
      raf!.flushAll();
      expect(engine.getPointLightConfig().colorMode).toBe('solid');

      // 2e. Malformed / empty adaptive.lightStops gracefully yields back to preset lightStops
      h.setConfig(mediaFollowCfg);
      themeOpticsPlugin.onConfig?.(mediaFollowCfg);
      const emptyStopsAdaptive: AdaptivePalette = {
        ...adaptive,
        lightStops: ['not-a-hex', 'rgb(1,2,3)'],
      };
      h.setAdaptive(emptyStopsAdaptive);
      themeOpticsPlugin.onAdaptivePalette?.(emptyStopsAdaptive);
      raf!.flushAll();
      expect(engine.getPointLightConfig().sectorStops.map((s) => s.color)).toEqual(
        COLOR_THEME_PRESETS.nebula.dark.lightStops
      );
    } finally {
      releaseSharedSoftGlassEngine(document);
    }
  });

  it('47. adapts multi-composer Soft Glass (main + subagent side-panel + collapsed floating pill) with independent offsets, local point-light, SmoothHeight exclusion on floating pill, selective unmount, and zero-residue teardown', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const ro = installScopedResizeObserver();
    const waapi = installThemeWaapiMock();
    const glMock = installSvgAndWebGL2Mock();
    try {
      const dom = mountAntigravityWorkbenchDom();
      mockLayoutAndRect(dom.composerOuter, { top: 866, left: 480, width: 640, height: 110 });
      mockLayoutAndRect(dom.composerCard, { top: 880, left: 480, width: 640, height: 96 });
      Object.defineProperty(dom.composerCard, 'offsetTop', { configurable: true, value: 14 });

      // Subagent side-panel composer inside [data-side-panel-body] with distinct offsetTop & radius
      const sidePanelBody = document.createElement('div');
      sidePanelBody.setAttribute('data-side-panel-body', 'true');
      mockRect(sidePanelBody, { top: 46, left: 1160, width: 460, height: 956 });

      const subOuter = document.createElement('div');
      subOuter.className = 'surface-composer';
      mockLayoutAndRect(subOuter, { top: 830, left: 1180, width: 420, height: 116 });
      const subSnow = document.createElement('div');
      subSnow.setAttribute('data-testid', 'holiday-snow-overlay');
      const subCard = document.createElement('div');
      subCard.className = 'surface-composer-card';
      subCard.style.borderRadius = '16px';
      mockLayoutAndRect(subCard, { top: 862, left: 1180, width: 420, height: 84 });
      Object.defineProperty(subCard, 'offsetTop', { configurable: true, value: 32 });
      const subFrost = document.createElement('div');
      subFrost.setAttribute('data-testid', 'holiday-frost-overlay');
      const subContent = document.createElement('div');
      subContent.textContent = 'Subagent prompt';
      subCard.append(subFrost, subContent);
      subOuter.append(subSnow, subCard);
      sidePanelBody.appendChild(subOuter);
      dom.sheet.appendChild(sidePanelBody);

      // Maximized-pane collapsed floating composer pill (.agy-floating-composer-pill)
      const pillOuter = document.createElement('div');
      pillOuter.className = 'surface-composer agy-floating-composer-pill';
      mockLayoutAndRect(pillOuter, { top: 930, left: 760, width: 240, height: 48 });
      const pillCard = document.createElement('div');
      pillCard.className = 'surface-composer-card';
      pillCard.style.borderRadius = '24px';
      mockLayoutAndRect(pillCard, { top: 930, left: 760, width: 240, height: 48 });
      Object.defineProperty(pillCard, 'offsetTop', { configurable: true, value: 0 });
      const pillLabel = document.createElement('span');
      pillLabel.textContent = 'Ask...';
      pillCard.appendChild(pillLabel);
      pillOuter.appendChild(pillCard);
      dom.mainBody.appendChild(pillOuter);

      const attachSpy = vi.spyOn(SoftGlassEngine.prototype, 'attachSurface');

      const cfg = makeDefaultConfig({
        theme: { motion: 'precision' },
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg });
      const ac = trackAc();

      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(20);
      await flushMicrotasks();
      raf!.flushAll(20);

      // 1. Main & subagent composers BOTH flattened, adapted independently, Soft Glass leaf-plate + local point-light
      expect(dom.composerOuter.getAttribute('data-apogee-composer-outer')).toBe('1');
      expect(subOuter.getAttribute('data-apogee-composer-outer')).toBe('1');
      expect(dom.snow.getAttribute('data-apogee-composer-snow')).toBe('1');
      expect(subSnow.getAttribute('data-apogee-composer-snow')).toBe('1');
      expect(dom.frost.getAttribute('data-apogee-composer-frost')).toBe('1');
      expect(subFrost.getAttribute('data-apogee-composer-frost')).toBe('1');
      expect(dom.composerOuter.style.getPropertyValue('--apogee-composer-card-offset-top')).toBe('14px');
      expect(subOuter.style.getPropertyValue('--apogee-composer-card-offset-top')).toBe('32px');

      const mainPlate = dom.composerCard.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
      const subPlate = subCard.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
      const pillPlate = pillCard.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');

      // Sweep cursor across ALL 3 composers so lazy local-underlay point-light canvases materialize
      const engine = getSharedSoftGlassEngine(document);
      try {
        engine.setPointLightCursor(800, 920, true, true);
        engine.setPointLightCursor(1380, 900, true, true);
        engine.setPointLightCursor(880, 954, true, true);
      } finally {
        releaseSharedSoftGlassEngine(document);
      }

      for (const [label, card, plate] of [
        ['main', dom.composerCard, mainPlate],
        ['subagent', subCard, subPlate],
        ['floating-pill', pillCard, pillPlate],
      ] as const) {
        expect(card.getAttribute('data-apogee-glass-role'), `${label} role`).toBe('composer');
        expect(card.getAttribute('data-apogee-glass-host'), `${label} host`).toBe('leaf-plate');
        expect(plate, `${label} leaf plate`).not.toBeNull();
        expect(plate!.getAttribute('data-apogee-glass-attached'), `${label} attached`).toBe('1');
        assertHasSvgBackdropFilter(plate, label);

        const attachCall = attachSpy.mock.calls.find(([el]) => el === plate);
        expect(attachCall, `${label} attachSurface call`).toBeDefined();
        expect(attachCall![1]?.pointLightLayer, `${label} local-underlay point light`).toBe('local-underlay');

        const localCanvas = plate!.nextElementSibling as HTMLCanvasElement | null;
        expect(localCanvas?.tagName, `${label} local point-light canvas`).toBe('CANVAS');
        expect(localCanvas?.classList.contains('sg-point-light-local'), `${label} local class`).toBe(true);
        expect(localCanvas?.getAttribute('data-apogee-owned'), `${label} owned local canvas`).toBe('1');
        expect(localCanvas?.style.zIndex, `${label} local canvas z-index`).toBe('-1');
      }

      // 2. SmoothHeight attached to BOTH main & subagent composers, strictly EXCLUDED on floating pill!
      const callsBefore = waapi.calls.length;
      mockLayoutAndRect(dom.composerCard, { top: 880, left: 480, width: 640, height: 148 });
      ro.trigger(dom.composerCard, 640, 148);
      expect(waapi.calls.length).toBe(callsBefore + 1);
      expect(waapi.calls[callsBefore].element).toBe(dom.composerCard);
      expect(dom.composerCard.getAttribute('data-apogee-smooth-height')).toBe('1');
      expect(dom.composerCard.getAttribute('data-apogee-smooth-height-mode')).toBe('composer-flex');
      waapi.calls[callsBefore].triggerFinish();
      raf!.flushAll(10);
      expect(dom.composerCard.getAttribute('data-apogee-smooth-height')).toBeNull();

      const callsBeforeSub = waapi.calls.length;
      mockLayoutAndRect(subCard, { top: 862, left: 1180, width: 420, height: 132 });
      ro.trigger(subCard, 420, 132);
      expect(waapi.calls.length).toBe(callsBeforeSub + 1);
      expect(waapi.calls[callsBeforeSub].element).toBe(subCard);
      expect(subCard.getAttribute('data-apogee-smooth-height')).toBe('1');
      expect(subCard.getAttribute('data-apogee-smooth-height-mode')).toBe('composer-flex');
      waapi.calls[callsBeforeSub].triggerFinish();
      raf!.flushAll(10);
      expect(subCard.getAttribute('data-apogee-smooth-height')).toBeNull();

      const callsBeforePill = waapi.calls.length;
      mockLayoutAndRect(pillCard, { top: 930, left: 760, width: 240, height: 92 });
      ro.trigger(pillCard, 240, 92);
      expect(waapi.calls.length, 'floating pill MUST NOT attach SmoothHeight').toBe(callsBeforePill);
      expect(pillCard.getAttribute('data-apogee-smooth-height')).toBeNull();

      assertZeroNestedSoftGlass();

      // 3. Unmounting subagent composer detaches ONLY subagent while keeping main composer intact
      subOuter.remove();
      await flushMicrotasks();
      raf!.flushAll(20);

      expect(subCard.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(subCard.querySelector('[data-apogee-glass-plate="1"]')).toBeNull();
      expect(subCard.querySelector('.sg-point-light-local')).toBeNull();

      const callsAfterSubUnmount = waapi.calls.length;
      ro.trigger(subCard, 420, 180);
      expect(waapi.calls.length, 'unmounted subagent SmoothHeight must be disposed').toBe(callsAfterSubUnmount);

      // Main composer stays completely intact (exact same plate node, offset, and live SmoothHeight)
      expect(dom.composerOuter.getAttribute('data-apogee-composer-outer')).toBe('1');
      expect(dom.composerOuter.style.getPropertyValue('--apogee-composer-card-offset-top')).toBe('14px');
      expect(dom.composerCard.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]')).toBe(mainPlate);
      expect(mainPlate!.getAttribute('data-apogee-glass-attached')).toBe('1');
      mockLayoutAndRect(dom.composerCard, { top: 880, left: 480, width: 640, height: 188 });
      ro.trigger(dom.composerCard, 640, 188);
      expect(waapi.calls.length).toBe(callsAfterSubUnmount + 1);
      waapi.calls[callsAfterSubUnmount].triggerFinish();
      raf!.flushAll(10);

      // 4. Full teardown leaves 0 residue across all composers & engines
      ac.abort();
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-glass-host]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-glass-plate="1"]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-glass-attached]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-composer-outer]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-composer-snow]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-composer-frost]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-smooth-height]')).toHaveLength(0);
      expect(dom.composerOuter.style.getPropertyValue('--apogee-composer-card-offset-top')).toBe('');
      expect(pillOuter.style.getPropertyValue('--apogee-composer-card-offset-top')).toBe('');
      expect(glMock.getImageDataCalls()).toBe(0);
    } finally {
      glMock.restore();
      waapi.restore();
      ro.restore();
      vi.useRealTimers();
    }
  });

  it('47b. cleans up composer adaptation attributes & --apogee-composer-card-offset-top on unmounted or hidden subagent composer during reconciliation without touching main composer', async () => {
    const dom = mountAntigravityWorkbenchDom();
    mockRect(dom.composerOuter, { top: 866, left: 480, width: 640, height: 110 });
    mockRect(dom.composerCard, { top: 880, left: 480, width: 640, height: 96 });
    Object.defineProperty(dom.composerCard, 'offsetTop', { configurable: true, value: 14 });

    const sidePanelBody = document.createElement('div');
    sidePanelBody.setAttribute('data-side-panel-body', 'true');
    const subOuter = document.createElement('div');
    subOuter.className = 'surface-composer';
    mockRect(subOuter, { top: 830, left: 1180, width: 420, height: 116 });
    const subSnow = document.createElement('div');
    subSnow.setAttribute('data-testid', 'holiday-snow-overlay');
    const subCard = document.createElement('div');
    subCard.className = 'surface-composer-card';
    mockRect(subCard, { top: 862, left: 1180, width: 420, height: 84 });
    Object.defineProperty(subCard, 'offsetTop', { configurable: true, value: 32 });
    const subFrost = document.createElement('div');
    subFrost.setAttribute('data-testid', 'holiday-frost-overlay');
    subCard.appendChild(subFrost);
    subOuter.append(subSnow, subCard);
    sidePanelBody.appendChild(subOuter);
    dom.sheet.appendChild(sidePanelBody);

    const cfg = makeDefaultConfig({
      wallpaper: { source: { kind: 'aurora-ripple' } },
    });
    const h = trackHarness({ config: cfg });
    const ac = trackAc();

    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll(20);

    expect(subOuter.getAttribute('data-apogee-composer-outer')).toBe('1');
    expect(subSnow.getAttribute('data-apogee-composer-snow')).toBe('1');
    expect(subFrost.getAttribute('data-apogee-composer-frost')).toBe('1');
    expect(subOuter.style.getPropertyValue('--apogee-composer-card-offset-top')).toBe('32px');
    expect(subCard.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');

    // Case A: Unmount subagent composer via childList removal -> triggers full reconciliation!
    // Soft Glass detaches subCard immediately, so composer adaptation MUST also prune & strip
    // subOuter/subSnow/subFrost/--apogee-composer-card-offset-top (preventing detached DOM leaks & stale attrs).
    subOuter.remove();
    await flushMicrotasks();
    raf!.flushAll(20);

    // Proof that reconciliation ran: subCard Soft Glass was cleanly detached
    expect(subCard.getAttribute('data-apogee-glass-host')).toBeNull();
    expect(subCard.querySelector('[data-apogee-glass-plate="1"]')).toBeNull();

    // Adaptation attributes & inline CSS custom property MUST also be cleaned up on the removed composer
    expect(subOuter.getAttribute('data-apogee-composer-outer'), 'detached subOuter attr').toBeNull();
    expect(subSnow.getAttribute('data-apogee-composer-snow'), 'detached subSnow attr').toBeNull();
    expect(subFrost.getAttribute('data-apogee-composer-frost'), 'detached subFrost attr').toBeNull();
    expect(
      subOuter.style.getPropertyValue('--apogee-composer-card-offset-top'),
      'detached subOuter offset var'
    ).toBe('');
    // Main composer stays adapted
    expect(dom.composerOuter.getAttribute('data-apogee-composer-outer')).toBe('1');
    expect(dom.composerOuter.style.getPropertyValue('--apogee-composer-card-offset-top')).toBe('14px');

    // Case B: Re-mount then hide subagent composer while still connected + trigger reconcile
    sidePanelBody.appendChild(subOuter);
    await flushMicrotasks();
    raf!.flushAll(20);
    expect(subOuter.getAttribute('data-apogee-composer-outer')).toBe('1');
    expect(subCard.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');

    subOuter.style.display = 'none';
    const poke = document.createElement('div');
    sidePanelBody.appendChild(poke);
    poke.remove();
    await flushMicrotasks();
    raf!.flushAll(20);

    expect(subCard.getAttribute('data-apogee-glass-host')).toBeNull();
    expect(subOuter.getAttribute('data-apogee-composer-outer'), 'hidden subOuter attr').toBeNull();
    expect(subSnow.getAttribute('data-apogee-composer-snow'), 'hidden subSnow attr').toBeNull();
    expect(subFrost.getAttribute('data-apogee-composer-frost'), 'hidden subFrost attr').toBeNull();
    expect(
      subOuter.style.getPropertyValue('--apogee-composer-card-offset-top'),
      'hidden subOuter offset var'
    ).toBe('');
    expect(dom.composerOuter.getAttribute('data-apogee-composer-outer')).toBe('1');
    expect(dom.composerOuter.style.getPropertyValue('--apogee-composer-card-offset-top')).toBe('14px');

    ac.abort();
  });

  it('48. stamps ALL multi-conversation sidecar-iframe-slots and [data-hoisted-slot-rim="side"], enforces box-shadow: none !important in theme.css, and cleans up with 0 residue', async () => {
    const dom = mountAntigravityWorkbenchDom();

    const sidecarSlots: HTMLDivElement[] = [];
    for (let i = 1; i <= 3; i += 1) {
      const slot = document.createElement('div');
      slot.setAttribute('data-testid', 'sidecar-iframe-slot');
      slot.dataset.conv = String(i);
      const frame = document.createElement('iframe');
      slot.appendChild(frame);
      dom.sheet.appendChild(slot);
      sidecarSlots.push(slot);
    }

    const hoistedRim = document.createElement('div');
    hoistedRim.setAttribute('data-hoisted-slot-rim', 'side');
    dom.sheet.appendChild(hoistedRim);

    // Owned trap MUST NOT be stamped
    const ownedTrap = document.createElement('div');
    ownedTrap.setAttribute('data-apogee-owned', '1');
    const ownedSidecar = document.createElement('div');
    ownedSidecar.setAttribute('data-testid', 'sidecar-iframe-slot');
    const ownedRim = document.createElement('div');
    ownedRim.setAttribute('data-hoisted-slot-rim', 'side');
    ownedTrap.append(ownedSidecar, ownedRim);
    document.body.appendChild(ownedTrap);

    const cfg = makeDefaultConfig({
      wallpaper: { source: { kind: 'aurora-ripple' } },
    });
    const h = trackHarness({ config: cfg });
    const ac = trackAc();

    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll(20);

    for (const slot of sidecarSlots) {
      expect(slot.getAttribute('data-apogee-surface')).toBe('auxiliarybar');
      expect(slot.getAttribute('data-apogee-stage-clear')).toBe('1');
    }
    expect(hoistedRim.getAttribute('data-apogee-region-b-body')).toBe('1');

    // Owned traps remain untouched
    expect(ownedSidecar.getAttribute('data-apogee-surface')).toBeNull();
    expect(ownedSidecar.getAttribute('data-apogee-stage-clear')).toBeNull();
    expect(ownedRim.getAttribute('data-apogee-region-b-body')).toBeNull();

    // Verify theme.css (both raw and LightningCSS-minified) clears box-shadow: none !important on [data-apogee-region-b-body='1']
    const minifiedCss = Buffer.from(
      lightningTransform({
        filename: 'theme.css',
        code: Buffer.from(REAL_THEME_CSS, 'utf8'),
        minify: true,
      }).code
    ).toString('utf8');

    const styleEl = document.getElementById(STYLE_ID) as HTMLStyleElement;
    expect(styleEl).not.toBeNull();
    for (const [label, css] of [
      ['raw', REAL_THEME_CSS],
      ['minified', minifiedCss],
    ] as const) {
      styleEl.textContent = css;
      expect(
        getComputedStyle(hoistedRim).boxShadow,
        `${label} theme.css must clear box-shadow on [data-apogee-region-b-body='1']`
      ).toBe('none');
      expect(
        css,
        `${label} theme.css must declare box-shadow: none !important on [data-apogee-region-b-body]`
      ).toMatch(/\[data-apogee-region-b-body=(['"]?)1\1\][^{]*\{[^}]*box-shadow:\s*none\s*!important/i);
    }

    // Dynamically adding a 4th sidecar-iframe-slot also gets stamped
    const sidecar4 = document.createElement('div');
    sidecar4.setAttribute('data-testid', 'sidecar-iframe-slot');
    dom.sheet.appendChild(sidecar4);
    await flushMicrotasks();
    raf!.flushAll(20);
    expect(sidecar4.getAttribute('data-apogee-surface')).toBe('auxiliarybar');
    expect(sidecar4.getAttribute('data-apogee-stage-clear')).toBe('1');

    // Disabling stage clears stage-clear and region-b-body across all slots/rims
    const disabledCfg = makeDefaultConfig({
      wallpaper: { source: { kind: 'none' } },
    });
    h.setConfig(disabledCfg);
    themeOpticsPlugin.onConfig?.(disabledCfg);
    raf!.flushAll(20);
    for (const slot of [...sidecarSlots, sidecar4]) {
      expect(slot.getAttribute('data-apogee-stage-clear')).toBeNull();
    }
    expect(hoistedRim.getAttribute('data-apogee-region-b-body')).toBeNull();

    // Re-enable then abort -> 0 residue everywhere
    h.setConfig(cfg);
    themeOpticsPlugin.onConfig?.(cfg);
    raf!.flushAll(20);
    expect(hoistedRim.getAttribute('data-apogee-region-b-body')).toBe('1');

    ac.abort();
    for (const slot of [...sidecarSlots, sidecar4]) {
      expect(slot.getAttribute('data-apogee-surface')).toBeNull();
      expect(slot.getAttribute('data-apogee-stage-clear')).toBeNull();
    }
    expect(hoistedRim.getAttribute('data-apogee-region-b-body')).toBeNull();
    expect(document.querySelectorAll('[data-apogee-stage-clear]')).toHaveLength(0);
    expect(document.querySelectorAll('[data-apogee-region-b-body]')).toHaveLength(0);
    expect(document.querySelectorAll('[data-apogee-surface]')).toHaveLength(0);
  });

  it('49. zero-flash microtask pre-stamp marks newly mounted Forked banner, sidecar-iframe-slot, hoisted rim, tiling pane, and composer synchronously BEFORE any rAF callback executes, with 0 residue on disable and abort', async () => {
    const dom = mountAntigravityWorkbenchDom();
    const cfg = makeDefaultConfig({
      wallpaper: { source: { kind: 'aurora-ripple' } },
    });
    const h = trackHarness({ config: cfg });
    const ac = trackAc();

    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll(20);
    await flushMicrotasks();
    raf!.flushAll(20);
    expect(raf!.pendingCount()).toBe(0);

    // Pause rAF completely (never invoke raf.flushNext/flushAll during insertion check!)
    const forkBanner = document.createElement('div');
    forkBanner.className = 'w-full bg-background transition-colors';
    forkBanner.textContent = 'Forked from previous conversation';

    const deletedParentBanner = document.createElement('div');
    deletedParentBanner.setAttribute('data-testid', 'fork-banner-deleted-parent');
    deletedParentBanner.className = 'bg-background';

    const opaqueModal = document.createElement('div');
    opaqueModal.className = 'surface-opaque bg-background';

    const actionBtn = document.createElement('button');
    actionBtn.className = 'bg-background';

    const streamingMd = document.createElement('div');
    streamingMd.className = 'rendered-markdown';
    const mdBg = document.createElement('div');
    mdBg.className = 'bg-background';
    streamingMd.appendChild(mdBg);

    const newSidecar = document.createElement('div');
    newSidecar.setAttribute('data-testid', 'sidecar-iframe-slot');

    const newHoistedRim = document.createElement('div');
    newHoistedRim.setAttribute('data-hoisted-slot-rim', 'side');

    const newTilingPane = document.createElement('div');
    newTilingPane.setAttribute('data-tiling-pane', '');

    const newSidePanelBody = document.createElement('div');
    newSidePanelBody.setAttribute('data-side-panel-body', 'true');
    const newSidePanelBg = document.createElement('div');
    newSidePanelBg.className = 'bg-background';
    newSidePanelBody.appendChild(newSidePanelBg);

    const switchedConvView = document.createElement('div');
    switchedConvView.setAttribute('data-testid', 'conversation-view');
    const switchedAutoScroll = document.createElement('div');
    switchedAutoScroll.setAttribute('data-testid', 'autoscroll-viewport');
    switchedConvView.appendChild(switchedAutoScroll);

    const newComposerOuter = document.createElement('div');
    newComposerOuter.className = 'surface-composer';
    const newComposerCard = document.createElement('div');
    newComposerCard.className = 'surface-composer-card';
    newComposerOuter.appendChild(newComposerCard);

    dom.convView.append(forkBanner, deletedParentBanner, opaqueModal, actionBtn, streamingMd);
    dom.sheet.append(newSidecar, newHoistedRim, newTilingPane, newSidePanelBody);
    dom.mainBody.append(switchedConvView, newComposerOuter);

    // Flush ONLY microtasks — ZERO requestAnimationFrame callbacks have executed!
    await flushMicrotasks();

    expect(forkBanner.getAttribute('data-apogee-stage-clear')).toBe('1');
    expect(forkBanner.getAttribute('data-apogee-no-bg-transition')).toBe('1');
    expect(deletedParentBanner.getAttribute('data-apogee-stage-clear')).toBe('1');
    expect(deletedParentBanner.getAttribute('data-apogee-no-bg-transition')).toBe('1');
    expect(newSidecar.getAttribute('data-apogee-stage-clear')).toBe('1');
    expect(newSidecar.getAttribute('data-apogee-no-bg-transition')).toBeNull();
    expect(dom.mainBody.getAttribute('data-apogee-no-bg-transition')).toBeNull();
    expect(newHoistedRim.getAttribute('data-apogee-region-b-body')).toBe('1');
    expect(newTilingPane.getAttribute('data-apogee-stage-clear')).toBe('1');
    expect(newTilingPane.getAttribute('data-apogee-region-b-body')).toBe('1');
    expect(newSidePanelBody.getAttribute('data-apogee-stage-clear')).toBe('1');
    expect(newSidePanelBody.getAttribute('data-apogee-region-b-body')).toBe('1');
    expect(newSidePanelBg.getAttribute('data-apogee-stage-clear')).toBe('1');
    expect(newSidePanelBg.getAttribute('data-apogee-no-bg-transition')).toBe('1');
    expect(switchedConvView.getAttribute('data-apogee-stage-clear')).toBe('1');
    expect(switchedConvView.getAttribute('data-apogee-backdrop-unlock')).toBe('1');
    expect(switchedAutoScroll.getAttribute('data-apogee-stage-clear')).toBe('1');
    expect(switchedAutoScroll.getAttribute('data-apogee-backdrop-unlock')).toBe('1');
    expect(newComposerOuter.getAttribute('data-apogee-composer-outer')).toBe('1');

    // Protected & streaming controls MUST NOT be stamped
    expect(opaqueModal.getAttribute('data-apogee-stage-clear')).toBeNull();
    expect(actionBtn.getAttribute('data-apogee-stage-clear')).toBeNull();
    expect(mdBg.getAttribute('data-apogee-stage-clear')).toBeNull();

    // Disable wallpaper BEFORE the queued rAF runs -> MUST clear ALL microtask-pre-stamped attributes with 0 residue!
    const disabledCfg = makeDefaultConfig({
      wallpaper: { source: { kind: 'none' } },
    });
    h.setConfig(disabledCfg);
    themeOpticsPlugin.onConfig?.(disabledCfg);
    raf!.flushAll(20);

    expect(forkBanner.getAttribute('data-apogee-stage-clear')).toBeNull();
    expect(forkBanner.getAttribute('data-apogee-no-bg-transition')).toBeNull();
    expect(deletedParentBanner.getAttribute('data-apogee-stage-clear')).toBeNull();
    expect(deletedParentBanner.getAttribute('data-apogee-no-bg-transition')).toBeNull();
    expect(document.querySelectorAll('[data-apogee-no-bg-transition]')).toHaveLength(0);
    expect(newSidecar.getAttribute('data-apogee-stage-clear')).toBeNull();
    expect(newHoistedRim.getAttribute('data-apogee-region-b-body')).toBeNull();
    expect(newTilingPane.getAttribute('data-apogee-stage-clear')).toBeNull();
    expect(newTilingPane.getAttribute('data-apogee-region-b-body')).toBeNull();
    expect(newComposerOuter.getAttribute('data-apogee-composer-outer')).toBeNull();
    expect(document.querySelectorAll('[data-apogee-stage-clear]')).toHaveLength(0);
    expect(document.querySelectorAll('[data-apogee-composer-outer]')).toHaveLength(0);

    // Re-enable, pre-stamp fresh nodes via microtask WITHOUT flushing rAF, then abort() immediately -> 0 residue!
    h.setConfig(cfg);
    themeOpticsPlugin.onConfig?.(cfg);
    raf!.flushAll(20);

    const forkBanner2 = document.createElement('div');
    forkBanner2.className = 'w-full bg-background transition-colors';
    const sidecar2 = document.createElement('div');
    sidecar2.setAttribute('data-testid', 'sidecar-iframe-slot');
    const composer2 = document.createElement('div');
    composer2.className = 'surface-composer';
    dom.convView.appendChild(forkBanner2);
    dom.sheet.appendChild(sidecar2);
    dom.mainBody.appendChild(composer2);

    await flushMicrotasks();
    expect(forkBanner2.getAttribute('data-apogee-stage-clear')).toBe('1');
    expect(sidecar2.getAttribute('data-apogee-stage-clear')).toBe('1');
    expect(composer2.getAttribute('data-apogee-composer-outer')).toBe('1');

    ac.abort();
    expect(getSharedSoftGlassRefCount(document)).toBe(0);
    expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
    expect(document.querySelectorAll('[data-apogee-stage-clear]')).toHaveLength(0);
    expect(document.querySelectorAll('[data-apogee-region-b-body]')).toHaveLength(0);
    expect(document.querySelectorAll('[data-apogee-composer-outer]')).toHaveLength(0);
    expect(document.querySelectorAll('[data-apogee-backdrop-unlock]')).toHaveLength(0);
    expect(document.getElementById(STYLE_ID)).toBeNull();
    expect(document.getElementById(REGION_A_GLASS_ID)).toBeNull();
  });

  it('50. sub-panel mode applies active, surface-role, stage-passthrough, and stage-clear on mount, onConfig, and microtask DOM child additions even when requestAnimationFrame NEVER fires, with 0 residue on abort', async () => {
    // Replace rAF with a permanently suspended mock (simulating Chromium display:none cross-origin Swarm iframe)
    let suspendedRafId = 1;
    let rafCallbacksExecuted = 0;
    const queuedRafIds = new Set<number>();
    const prevRaf = globalThis.requestAnimationFrame;
    const prevCaf = globalThis.cancelAnimationFrame;

    globalThis.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
      void cb;
      const id = suspendedRafId++;
      queuedRafIds.add(id);
      // Deliberately NEVER invoke cb!
      return id;
    }) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = vi.fn((id: number) => {
      queuedRafIds.delete(id);
    }) as typeof cancelAnimationFrame;

    try {
      const rootEl = document.createElement('div');
      rootEl.id = 'root';
      const shellEl = document.createElement('div');
      const swarmRoot = document.createElement('div');
      swarmRoot.setAttribute('data-testid', 'swarm-root');
      swarmRoot.id = 'swarm-root';

      const initialOpaqueChild = document.createElement('div');
      initialOpaqueChild.style.backgroundColor = 'rgb(18, 20, 26)';
      initialOpaqueChild.textContent = 'Swarm Overview';
      swarmRoot.appendChild(initialOpaqueChild);
      shellEl.appendChild(swarmRoot);
      rootEl.appendChild(shellEl);
      document.body.appendChild(rootEl);

      const enabledCfg = makeDefaultConfig({
        theme: { colorScheme: { mode: 'preset', preset: 'prism' } },
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: enabledCfg, surfaceRole: 'sub-panel' });
      const ac = trackAc();

      // 1. Mount with rAF completely suspended -> attributes & stage-clear MUST apply immediately!
      themeOpticsPlugin.mount(h.ctx, ac.signal);

      expect(document.documentElement.getAttribute('data-apogee-active')).toBe('1');
      expect(document.documentElement.getAttribute('data-apogee-surface-role')).toBe('sub-panel');
      expect(document.documentElement.getAttribute('data-apogee-stage-passthrough')).toBe('1');
      expect(document.documentElement.getAttribute('data-apogee-color-theme')).toBe('prism');
      expect(document.getElementById(STYLE_ID)).not.toBeNull();
      expect(swarmRoot.getAttribute('data-apogee-stage-clear')).toBe('1');
      expect(initialOpaqueChild.getAttribute('data-apogee-stage-clear')).toBe('1');
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
      expect(document.getElementById(REGION_A_GLASS_ID)).toBeNull();

      // 2. onConfig updates with rAF still suspended -> disable & re-enable passthrough + theme switch!
      const disabledLightCfg = makeDefaultConfig({
        theme: { colorScheme: { mode: 'preset', preset: 'aurora' } },
        wallpaper: { source: { kind: 'none' } },
      });
      h.setConfig(disabledLightCfg);
      themeOpticsPlugin.onConfig?.(disabledLightCfg);

      expect(document.documentElement.getAttribute('data-apogee-color-theme')).toBe('aurora');
      expect(document.documentElement.getAttribute('data-apogee-stage-passthrough')).toBeNull();
      expect(swarmRoot.getAttribute('data-apogee-stage-clear')).toBeNull();
      expect(initialOpaqueChild.getAttribute('data-apogee-stage-clear')).toBeNull();

      const reEnabledCfg = makeDefaultConfig({
        theme: { colorScheme: { mode: 'preset', preset: 'amber' } },
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      h.setConfig(reEnabledCfg);
      themeOpticsPlugin.onConfig?.(reEnabledCfg);

      expect(document.documentElement.getAttribute('data-apogee-color-theme')).toBe('amber');
      expect(document.documentElement.getAttribute('data-apogee-stage-passthrough')).toBe('1');
      expect(swarmRoot.getAttribute('data-apogee-stage-clear')).toBe('1');
      expect(initialOpaqueChild.getAttribute('data-apogee-stage-clear')).toBe('1');

      // 3. DOM child additions inside sub-panel with rAF still suspended -> stamped via microtask!
      const lateOpaqueChild = document.createElement('div');
      lateOpaqueChild.style.backgroundColor = 'rgb(22, 24, 30)';
      lateOpaqueChild.textContent = 'Late Swarm Pane';

      const lateSwarmBoard = document.createElement('div');
      lateSwarmBoard.setAttribute('data-testid', 'swarm-board');

      const protectedBtn = document.createElement('button');
      protectedBtn.style.backgroundColor = 'rgb(22, 24, 30)';
      protectedBtn.textContent = 'Click';

      swarmRoot.append(lateOpaqueChild, lateSwarmBoard, protectedBtn);
      await flushMicrotasks();

      expect(lateOpaqueChild.getAttribute('data-apogee-stage-clear')).toBe('1');
      expect(lateSwarmBoard.getAttribute('data-apogee-stage-clear')).toBe('1');
      expect(protectedBtn.getAttribute('data-apogee-stage-clear')).toBeNull();
      expect(rafCallbacksExecuted).toBe(0);

      // 4. Abort with rAF still suspended -> ZERO DOM/attribute/style residue!
      ac.abort();
      expect(document.documentElement.getAttribute('data-apogee-active')).toBeNull();
      expect(document.documentElement.getAttribute('data-apogee-surface-role')).toBeNull();
      expect(document.documentElement.getAttribute('data-apogee-stage-passthrough')).toBeNull();
      expect(document.documentElement.getAttribute('data-apogee-color-theme')).toBeNull();
      expect(document.documentElement.getAttribute('data-apogee-motion')).toBeNull();
      expect(document.getElementById(STYLE_ID)).toBeNull();
      expect(document.querySelectorAll('[data-apogee-stage-clear]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-surface]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
    } finally {
      globalThis.requestAnimationFrame = prevRaf;
      globalThis.cancelAnimationFrame = prevCaf;
    }
  });

  it('51. sub-panel mounted BEFORE React hydrates #swarm-root still stamps late-hydrated swarm containers via microtask when requestAnimationFrame NEVER fires, with 0 residue on abort', async () => {
    let suspendedRafId = 1;
    const prevRaf = globalThis.requestAnimationFrame;
    const prevCaf = globalThis.cancelAnimationFrame;

    globalThis.requestAnimationFrame = vi.fn(() => suspendedRafId++) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = vi.fn() as typeof cancelAnimationFrame;

    try {
      // Empty #root at mount time (before React renders Swarm UI inside hidden display:none iframe)
      const rootEl = document.createElement('div');
      rootEl.id = 'root';
      document.body.appendChild(rootEl);

      const cfg = makeDefaultConfig({
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg, surfaceRole: 'sub-panel' });
      const ac = trackAc();

      themeOpticsPlugin.mount(h.ctx, ac.signal);
      expect(document.documentElement.getAttribute('data-apogee-active')).toBe('1');
      expect(document.documentElement.getAttribute('data-apogee-surface-role')).toBe('sub-panel');
      expect(document.documentElement.getAttribute('data-apogee-stage-passthrough')).toBe('1');

      // React now hydrates Swarm UI while iframe is still display:none (ZERO rAF!)
      const shellDiv = document.createElement('div');
      const swarmRoot = document.createElement('div');
      swarmRoot.setAttribute('data-testid', 'swarm-root');
      const opaqueCard = document.createElement('div');
      opaqueCard.style.backgroundColor = 'rgb(16, 18, 24)';
      swarmRoot.appendChild(opaqueCard);
      shellDiv.appendChild(swarmRoot);
      rootEl.appendChild(shellDiv);

      await flushMicrotasks();

      expect(swarmRoot.getAttribute('data-apogee-stage-clear')).toBe('1');
      expect(opaqueCard.getAttribute('data-apogee-stage-clear')).toBe('1');
      expect(getSharedSoftGlassRefCount(document)).toBe(0);

      ac.abort();
      expect(document.documentElement.getAttribute('data-apogee-active')).toBeNull();
      expect(document.documentElement.getAttribute('data-apogee-surface-role')).toBeNull();
      expect(document.documentElement.getAttribute('data-apogee-stage-passthrough')).toBeNull();
      expect(document.querySelectorAll('[data-apogee-stage-clear]')).toHaveLength(0);
      expect(document.getElementById(STYLE_ID)).toBeNull();
    } finally {
      globalThis.requestAnimationFrame = prevRaf;
      globalThis.cancelAnimationFrame = prevCaf;
    }
  });

  function parseEvenOddCutoutSubpaths(clipPath: string): Array<Array<{ x: number; y: number }>> {
    const match = clipPath.match(/^path\(\s*evenodd\s*,\s*"([^"]+)"\s*\)$/);
    expect(match, `expected CSS path(evenodd, "..."), got: ${clipPath}`).not.toBeNull();
    const d = match![1];
    expect(d).not.toMatch(/NaN|Infinity/i);

    const tokens = d.match(/[a-zA-Z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/g) ?? [];
    expect(tokens.length).toBeGreaterThan(0);

    const polygons: Array<Array<{ x: number; y: number }>> = [];
    let current: Array<{ x: number; y: number }> | null = null;
    let cx = 0;
    let cy = 0;
    let sx = 0;
    let sy = 0;
    let idx = 0;
    let cmd = '';

    const readNum = (): number => {
      const raw = tokens[idx++];
      const n = Number(raw);
      expect(Number.isFinite(n), `invalid numeric token "${raw}" in "${d}"`).toBe(true);
      return n;
    };

    while (idx < tokens.length) {
      const tok = tokens[idx];
      if (/^[a-zA-Z]$/.test(tok)) {
        cmd = tok;
        idx += 1;
        if (cmd === 'Z' || cmd === 'z') {
          expect(current, `unexpected Z without open subpath in "${d}"`).not.toBeNull();
          expect(current!.length).toBeGreaterThanOrEqual(3);
          polygons.push(current!);
          current = null;
          cx = sx;
          cy = sy;
          continue;
        }
      }
      if (cmd === 'M' || cmd === 'm') {
        if (current !== null && current.length >= 3) {
          polygons.push(current);
        }
        const x = readNum();
        const y = readNum();
        cx = cmd === 'm' ? cx + x : x;
        cy = cmd === 'm' ? cy + y : y;
        sx = cx;
        sy = cy;
        current = [{ x: cx, y: cy }];
        cmd = cmd === 'm' ? 'l' : 'L';
      } else if (cmd === 'L' || cmd === 'l') {
        const x = readNum();
        const y = readNum();
        cx = cmd === 'l' ? cx + x : x;
        cy = cmd === 'l' ? cy + y : y;
        current!.push({ x: cx, y: cy });
      } else if (cmd === 'H' || cmd === 'h') {
        const x = readNum();
        cx = cmd === 'h' ? cx + x : x;
        current!.push({ x: cx, y: cy });
      } else if (cmd === 'V' || cmd === 'v') {
        const y = readNum();
        cy = cmd === 'v' ? cy + y : y;
        current!.push({ x: cx, y: cy });
      } else {
        throw new Error(`Unsupported SVG path command "${cmd}" in "${d}"`);
      }
    }

    expect(current, `unclosed subpath in "${d}"`).toBeNull();
    expect(polygons.length).toBeGreaterThanOrEqual(1);
    return polygons;
  }

  function isPointVisibleEvenOdd(
    polygons: ReadonlyArray<ReadonlyArray<{ x: number; y: number }>>,
    px: number,
    py: number
  ): boolean {
    let crossings = 0;
    for (const poly of polygons) {
      for (let i = 0; i < poly.length; i += 1) {
        const a = poly[i];
        const b = poly[(i + 1) % poly.length];
        if ((a.y > py) !== (b.y > py)) {
          const xIntersect = a.x + ((py - a.y) * (b.x - a.x)) / (b.y - a.y);
          if (px < xIntersect) {
            crossings += 1;
          }
        }
      }
    }
    return crossings % 2 === 1;
  }

  function assertExactEvenOddCutout(
    label: string,
    vw: number,
    vh: number,
    clipPath: string,
    clampedHoles: ReadonlyArray<BoxRect>
  ): void {
    const polygons = parseEvenOddCutoutSubpaths(clipPath);
    const xSet = new Set<number>([0, vw]);
    const ySet = new Set<number>([0, vh]);
    for (const h of clampedHoles) {
      xSet.add(h.left);
      xSet.add(h.left + h.width);
      ySet.add(h.top);
      ySet.add(h.top + h.height);
    }
    for (const poly of polygons) {
      for (const pt of poly) {
        xSet.add(pt.x);
        ySet.add(pt.y);
      }
    }
    const xs = Array.from(xSet).sort((a, b) => a - b);
    const ys = Array.from(ySet).sort((a, b) => a - b);

    let holeCellsChecked = 0;
    let visibleCellsChecked = 0;
    for (let i = 0; i < xs.length - 1; i += 1) {
      const dx = xs[i + 1] - xs[i];
      if (dx <= 1e-6) continue;
      const mx = (xs[i] + xs[i + 1]) / 2;
      for (let j = 0; j < ys.length - 1; j += 1) {
        const dy = ys[j + 1] - ys[j];
        if (dy <= 1e-6) continue;
        const my = (ys[j] + ys[j + 1]) / 2;
        const insideViewport = mx > 0 && mx < vw && my > 0 && my < vh;
        const insideAnyHole =
          insideViewport &&
          clampedHoles.some(
            (h) => mx > h.left && mx < h.left + h.width && my > h.top && my < h.top + h.height
          );
        const expectedVisible = insideViewport && !insideAnyHole;
        const actualVisible = isPointVisibleEvenOdd(polygons, mx, my);
        if (insideAnyHole) holeCellsChecked += 1;
        else if (insideViewport) visibleCellsChecked += 1;
        expect(
          actualVisible,
          `${label}: cell midpoint (${mx.toFixed(2)}, ${my.toFixed(2)}) expected evenodd visible=${expectedVisible} (insideAnyHole=${insideAnyHole}) in ${clipPath}`
        ).toBe(expectedVisible);
      }
    }
    expect(holeCellsChecked, `${label}: must cover at least one hole cell`).toBeGreaterThan(0);
    // Exterior points outside viewport must always be even parity (not visible)
    for (const [ox, oy] of [
      [-10, vh / 2],
      [vw + 10, vh / 2],
      [vw / 2, -10],
      [vw / 2, vh + 10],
    ]) {
      expect(
        isPointVisibleEvenOdd(polygons, ox, oy),
        `${label}: exterior point (${ox}, ${oy}) leaked outside viewport`
      ).toBe(false);
    }
    void visibleCellsChecked;
  }

  it('52. buildBrowserHoleCutoutClipPath() rejects invalid/degenerate inputs, clamps off-screen rects, and preserves exact evenodd parity under duplicate, nested, T-junction, cross, staggered, touching, and split-pane hole unions', () => {
    const validHole: BoxRect = { left: 400, top: 80, width: 600, height: 500 };

    // 1. Invalid viewports & empty holes -> ''
    expect(buildBrowserHoleCutoutClipPath(0, 900, [validHole])).toBe('');
    expect(buildBrowserHoleCutoutClipPath(1600, 0, [validHole])).toBe('');
    expect(buildBrowserHoleCutoutClipPath(-100, 900, [validHole])).toBe('');
    expect(buildBrowserHoleCutoutClipPath(Number.NaN, 900, [validHole])).toBe('');
    expect(buildBrowserHoleCutoutClipPath(Number.POSITIVE_INFINITY, 900, [validHole])).toBe('');
    expect(buildBrowserHoleCutoutClipPath(1600, Number.NEGATIVE_INFINITY, [validHole])).toBe('');
    expect(buildBrowserHoleCutoutClipPath(1600, 900, [])).toBe('');

    // 2. All invalid / off-screen / overflow / < 4x4 (raw & post-clamp) -> ''
    expect(
      buildBrowserHoleCutoutClipPath(1600, 900, [
        { left: Number.NaN, top: 100, width: 200, height: 200 },
        { left: 100, top: Number.POSITIVE_INFINITY, width: 200, height: 200 },
        { left: 100, top: 100, width: Number.NEGATIVE_INFINITY, height: 200 },
        { left: Number.MAX_VALUE, top: 100, width: Number.MAX_VALUE, height: 200 }, // left + width = Infinity
        { left: 100, top: 1e308, width: 200, height: 1e308 }, // top + height = Infinity
        { left: -500, top: 100, width: 400, height: 200 }, // fully off-screen left
        { left: 1600, top: 100, width: 300, height: 200 }, // fully off-screen right
        { left: 100, top: -300, width: 300, height: 300 }, // fully off-screen top
        { left: 100, top: 900, width: 300, height: 200 }, // fully off-screen bottom
        { left: 100, top: 100, width: 0, height: 200 },
        { left: 100, top: 100, width: 200, height: -20 },
        { left: 100, top: 100, width: 3.9, height: 200 }, // raw < 4px wide
        { left: 100, top: 100, width: 200, height: 3.9 }, // raw < 4px tall
        { left: -96.5, top: 100, width: 100, height: 200 }, // clamped width = 3.5 < 4
        { left: 1596.5, top: 100, width: 100, height: 200 }, // clamped width = 3.5 < 4
        { left: 100, top: 896.5, width: 200, height: 100 }, // clamped height = 3.5 < 4
      ])
    ).toBe('');

    // 3. Exact 4x4 boundary (both raw and post-clamp) -> valid exact cutout
    const exact4Raw = buildBrowserHoleCutoutClipPath(1600, 900, [
      { left: 100, top: 200, width: 4, height: 4 },
    ]);
    assertExactEvenOddCutout('exact-4x4-raw', 1600, 900, exact4Raw, [
      { left: 100, top: 200, width: 4, height: 4 },
    ]);

    const exact4Clamped = buildBrowserHoleCutoutClipPath(1600, 900, [
      { left: -6, top: -6, width: 10, height: 10 },
    ]);
    assertExactEvenOddCutout('exact-4x4-clamped', 1600, 900, exact4Clamped, [
      { left: 0, top: 0, width: 4, height: 4 },
    ]);

    // 4. Partially off-screen & negative-origin clamping mixed with invalid holes
    const clampedMix = buildBrowserHoleCutoutClipPath(1600, 900, [
      { left: -120, top: -40, width: 420, height: 340 }, // -> [0, 300] x [0, 300]
      { left: 1200, top: 700, width: 600, height: 400 }, // -> [1200, 1600] x [700, 900]
      { left: Number.NaN, top: 0, width: 500, height: 500 },
      { left: Number.MAX_VALUE, top: 0, width: Number.MAX_VALUE, height: 500 },
      { left: 500, top: 500, width: 2, height: 2 },
    ]);
    assertExactEvenOddCutout('clamped-offscreen-mix', 1600, 900, clampedMix, [
      { left: 0, top: 0, width: 300, height: 300 },
      { left: 1200, top: 700, width: 400, height: 200 },
    ]);

    // Full-viewport hole -> every interior point punched out (even parity)
    const fullViewportClip = buildBrowserHoleCutoutClipPath(1600, 900, [
      { left: -50, top: -50, width: 1800, height: 1100 },
    ]);
    assertExactEvenOddCutout('full-viewport-cover', 1600, 900, fullViewportClip, [
      { left: 0, top: 0, width: 1600, height: 900 },
    ]);

    // 5. Duplicate identical holes (2x and 3x — naive evenodd inverts 2x back to odd!)
    const dup2Clip = buildBrowserHoleCutoutClipPath(1600, 900, [validHole, { ...validHole }]);
    assertExactEvenOddCutout('duplicate-2x', 1600, 900, dup2Clip, [validHole]);

    const dup3Clip = buildBrowserHoleCutoutClipPath(1600, 900, [
      validHole,
      { ...validHole },
      { ...validHole },
    ]);
    assertExactEvenOddCutout('duplicate-3x', 1600, 900, dup3Clip, [validHole]);

    // 6. Nested holes (2-level & 3-level concentric — naive evenodd inverts inner hole back to odd!)
    const nestedHoles: BoxRect[] = [
      { left: 200, top: 100, width: 1000, height: 700 },
      { left: 350, top: 200, width: 700, height: 500 },
      { left: 500, top: 300, width: 400, height: 300 },
    ];
    assertExactEvenOddCutout(
      'nested-3-level',
      1600,
      900,
      buildBrowserHoleCutoutClipPath(1600, 900, nestedHoles),
      nestedHoles
    );

    // 7. T-junction overlapping holes (overlapping stem + flush T)
    const tOverlap: BoxRect[] = [
      { left: 200, top: 100, width: 800, height: 160 },
      { left: 500, top: 180, width: 200, height: 520 },
    ];
    assertExactEvenOddCutout(
      't-junction-overlap',
      1600,
      900,
      buildBrowserHoleCutoutClipPath(1600, 900, tOverlap),
      tOverlap
    );

    const tFlush: BoxRect[] = [
      { left: 200, top: 100, width: 800, height: 160 },
      { left: 500, top: 260, width: 200, height: 440 },
    ];
    assertExactEvenOddCutout(
      't-junction-flush',
      1600,
      900,
      buildBrowserHoleCutoutClipPath(1600, 900, tFlush),
      tFlush
    );

    // 8. Cross (+) overlapping holes (center overlap must stay even!)
    const crossHoles: BoxRect[] = [
      { left: 200, top: 350, width: 1000, height: 200 },
      { left: 600, top: 100, width: 200, height: 700 },
    ];
    assertExactEvenOddCutout(
      'cross-overlap',
      1600,
      900,
      buildBrowserHoleCutoutClipPath(1600, 900, crossHoles),
      crossHoles
    );

    // 9. Partially overlapping staggered holes (1x, 2x, and 3x overlap regions)
    const staggeredHoles: BoxRect[] = [
      { left: 200, top: 120, width: 420, height: 360 },
      { left: 420, top: 240, width: 420, height: 360 },
      { left: 520, top: 320, width: 420, height: 360 },
    ];
    assertExactEvenOddCutout(
      'staggered-3-overlap',
      1600,
      900,
      buildBrowserHoleCutoutClipPath(1600, 900, staggeredHoles),
      staggeredHoles
    );

    // 10. Multiple disjoint split-pane holes + adjacent edge-touching holes
    const splitPaneHoles: BoxRect[] = [
      { left: 320, top: 88, width: 520, height: 500 },
      { left: 860, top: 88, width: 520, height: 500 },
      { left: 320, top: 620, width: 1060, height: 240 },
    ];
    assertExactEvenOddCutout(
      'disjoint-split-panes',
      1600,
      900,
      buildBrowserHoleCutoutClipPath(1600, 900, splitPaneHoles),
      splitPaneHoles
    );

    const touchingHoles: BoxRect[] = [
      { left: 200, top: 100, width: 400, height: 400 },
      { left: 600, top: 100, width: 400, height: 400 },
    ];
    assertExactEvenOddCutout(
      'adjacent-touching',
      1600,
      900,
      buildBrowserHoleCutoutClipPath(1600, 900, touchingHoles),
      touchingHoles
    );

    // 11. Fractional sub-pixel hole coordinates -> safe interior points punched out, exterior points visible
    const fracClip = buildBrowserHoleCutoutClipPath(1600, 900, [
      { left: 315.4, top: 46.7, width: 640.8, height: 500.6 },
    ]);
    const fracPolys = parseEvenOddCutoutSubpaths(fracClip);
    expect(isPointVisibleEvenOdd(fracPolys, 600, 300)).toBe(false);
    expect(isPointVisibleEvenOdd(fracPolys, 318, 49)).toBe(false);
    expect(isPointVisibleEvenOdd(fracPolys, 954, 545)).toBe(false);
    expect(isPointVisibleEvenOdd(fracPolys, 150, 300)).toBe(true);
    expect(isPointVisibleEvenOdd(fracPolys, 1200, 300)).toBe(true);
    expect(isPointVisibleEvenOdd(fracPolys, 600, 20)).toBe(true);
    expect(isPointVisibleEvenOdd(fracPolys, 600, 700)).toBe(true);
  });

  it('53. theme.css enforces transparent :root under browser-hole-active & clip-path/box-shadow:none on region-b-body; opening browser pre-stamps chrome synchronously in microtask while protecting [data-browser-hole] and cuts out #apogee-bg-stage after flush', async () => {
    try {
      const dom = mountAntigravityWorkbenchDom();
      const stage = document.createElement('div');
      stage.id = STAGE_ID;
      stage.setAttribute('data-apogee-owned', '1');
      document.body.prepend(stage);

      const cfg = makeDefaultConfig({
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg });
      const ac = trackAc();

      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(20);
      await flushMicrotasks();
      raf!.flushAll(20);
      expect(raf!.pendingCount()).toBe(0);

      // Baseline: browser closed
      expect(document.documentElement.getAttribute('data-apogee-browser-hole-active')).toBeNull();
      expect(stage.style.clipPath).toBe('');

      // Verify theme.css rules in both raw and LightningCSS-minified output
      const minifiedCss = Buffer.from(
        lightningTransform({
          filename: 'theme.css',
          code: Buffer.from(REAL_THEME_CSS, 'utf8'),
          minify: true,
        }).code
      ).toString('utf8');

      for (const [label, css] of [
        ['raw', stripCssComments(REAL_THEME_CSS)],
        ['minified', minifiedCss],
      ] as const) {
        expect(
          css,
          `${label} theme.css must set transparent background on :root/html[data-apogee-browser-hole-active="1"]`
        ).toMatch(
          /(?::root|html)(?:\[[^\]]+\])*\[data-apogee-browser-hole-active=(['"]?)1\1\][^{]*\{[^}]*background(?:-color)?:\s*(?:transparent|#0000|rgba\(0,\s*0,\s*0,\s*0\))\s*!important/i
        );
        expect(
          css,
          `${label} theme.css must clear clip-path: none !important on [data-apogee-region-b-body="1"]`
        ).toMatch(
          /\[data-apogee-region-b-body=(['"]?)1\1\][^{]*\{[^}]*clip-path:\s*none\s*!important/i
        );
        expect(
          css,
          `${label} theme.css must clear box-shadow: none !important on [data-apogee-region-b-body="1"]`
        ).toMatch(
          /\[data-apogee-region-b-body=(['"]?)1\1\][^{]*\{[^}]*box-shadow:\s*none\s*!important/i
        );
      }

      // Open Antigravity's built-in Browser (do NOT flush rAF yet!)
      const holeAncestor = document.createElement('div');
      holeAncestor.className = 'browser-hole-ancestor';
      holeAncestor.setAttribute('data-has-browser-hole', 'true');

      const browserToolbar = document.createElement('div');
      browserToolbar.textContent = 'https://example.com';
      const opaqueChrome = document.createElement('div');
      opaqueChrome.className = 'browser-hole-opaque';
      const paneEl = document.createElement('div');
      paneEl.setAttribute('data-pane-id', 'browser-pane-1');
      const sideStrip = document.createElement('div');
      sideStrip.setAttribute('data-side-panel-strip', '');
      const protectedBtn = document.createElement('button');
      const protectedOpaque = document.createElement('div');
      protectedOpaque.className = 'surface-opaque';

      const holeWrapper = document.createElement('div');
      holeWrapper.setAttribute('data-has-browser-hole', 'true');
      const holeEl = document.createElement('div');
      holeEl.setAttribute('data-browser-hole', 'true');
      const holeRect: BoxRect = { top: 88, left: 1020, width: 880, height: 900 };
      mockRect(holeEl, holeRect);

      // Poison descendants inside [data-browser-hole="true"]
      const holeBaitBg = document.createElement('div');
      holeBaitBg.className = 'bg-background transition-colors';
      const holeBaitPane = document.createElement('div');
      holeBaitPane.setAttribute('data-pane-id', 'inner-bait');
      const holeBaitStrip = document.createElement('div');
      holeBaitStrip.setAttribute('data-side-panel-strip', '');
      const holeBaitSideBody = document.createElement('div');
      holeBaitSideBody.setAttribute('data-side-panel-body', 'true');
      holeEl.append(holeBaitBg, holeBaitPane, holeBaitStrip, holeBaitSideBody);
      holeWrapper.appendChild(holeEl);

      holeAncestor.append(
        browserToolbar,
        opaqueChrome,
        paneEl,
        sideStrip,
        protectedBtn,
        protectedOpaque,
        holeWrapper
      );
      document.body.setAttribute('data-has-browser-hole', 'true');
      dom.sheet.appendChild(holeAncestor);

      // Flush ONLY microtasks — ZERO requestAnimationFrame callbacks have executed!
      await flushMicrotasks();

      expect(document.documentElement.getAttribute('data-apogee-browser-hole-active')).toBe('1');
      expect(browserToolbar.getAttribute('data-apogee-stage-clear')).toBe('1');
      expect(opaqueChrome.getAttribute('data-apogee-stage-clear')).toBe('1');
      expect(paneEl.getAttribute('data-apogee-stage-clear')).toBe('1');
      expect(sideStrip.getAttribute('data-apogee-stage-clear')).toBe('1');
      expect(sideStrip.getAttribute('data-apogee-region-b-body')).toBe('1');
      expect(protectedBtn.getAttribute('data-apogee-stage-clear')).toBeNull();
      expect(protectedOpaque.getAttribute('data-apogee-stage-clear')).toBeNull();

      const sacredEntries: Array<[string, HTMLElement]> = [
        ['holeEl', holeEl],
        ['holeBaitBg', holeBaitBg],
        ['holeBaitPane', holeBaitPane],
        ['holeBaitStrip', holeBaitStrip],
        ['holeBaitSideBody', holeBaitSideBody],
      ];
      for (const [name, sacred] of sacredEntries) {
        expect(sacred.getAttribute('data-apogee-stage-clear'), `${name} stage-clear (microtask)`).toBeNull();
        expect(sacred.getAttribute('data-apogee-region-b-body'), `${name} region-b-body (microtask)`).toBeNull();
        expect(sacred.getAttribute('data-apogee-no-bg-transition'), `${name} no-bg-transition (microtask)`).toBeNull();
        expect(sacred.getAttribute('data-apogee-backdrop-unlock'), `${name} backdrop-unlock (microtask)`).toBeNull();
      }

      // Now flush rAF -> exact path(evenodd, ...) clip-path applied to #apogee-bg-stage
      raf!.flushAll(20);
      expect(stage.style.clipPath).toBe(
        buildBrowserHoleCutoutClipPath(1911, 1002, [holeRect])
      );
      assertExactEvenOddCutout('live-open-browser', 1911, 1002, stage.style.clipPath, [holeRect]);

      // Sacred browser-hole subtree stays 100% untouched even after full reconcile flush
      for (const sacred of [holeEl, holeBaitBg, holeBaitPane, holeBaitStrip, holeBaitSideBody]) {
        expect(sacred.getAttribute('data-apogee-stage-clear')).toBeNull();
        expect(sacred.getAttribute('data-apogee-region-b-body')).toBeNull();
        expect(sacred.getAttribute('data-apogee-no-bg-transition')).toBeNull();
      }

      // Computed style sanity for region-b-body & transparent :root
      const styleEl = document.getElementById(STYLE_ID) as HTMLStyleElement;
      expect(styleEl).not.toBeNull();
      styleEl.textContent = REAL_THEME_CSS;
      expect(getComputedStyle(sideStrip).clipPath).toBe('none');
      expect(getComputedStyle(sideStrip).boxShadow).toBe('none');

      ac.abort();
    } finally {
      document.body.removeAttribute('data-has-browser-hole');
    }
  });

  it('54. updates #apogee-bg-stage clip-path dynamically on browser-hole ResizeObserver, sidebar/aux-split resize, window resize, and #apogee-bg-stage removal/re-insertion', async () => {
    const ro = installScopedResizeObserver();
    try {
      const dom = mountAntigravityWorkbenchDom();

      // Wire realistic [data-testid="sidebar-split"] and [data-testid="aux-pane-split"]
      const sidebarSplit = document.createElement('div');
      sidebarSplit.setAttribute('data-testid', 'sidebar-split');
      const leftPane = document.createElement('div');
      leftPane.appendChild(dom.sidebarNav);
      mockRect(leftPane, { top: 0, left: 0, width: 315, height: 1002 });

      const auxSplit = document.createElement('div');
      auxSplit.setAttribute('data-testid', 'aux-pane-split');
      const auxMain = document.createElement('div');
      const auxPane = document.createElement('aside');
      mockRect(auxMain, { top: 46, left: 316, width: 684, height: 956 });
      mockRect(auxPane, { top: 46, left: 1000, width: 911, height: 956 });

      const holeEl = document.createElement('div');
      holeEl.setAttribute('data-browser-hole', 'true');
      const rect1: BoxRect = { top: 88, left: 1000, width: 900, height: 900 };
      mockRect(holeEl, rect1);
      auxPane.appendChild(holeEl);

      auxMain.append(dom.convView, dom.composerOuter);
      auxSplit.append(auxMain, auxPane);
      dom.mainBody.replaceChildren(auxSplit);
      dom.insetShell.replaceChildren(sidebarSplit);
      sidebarSplit.append(leftPane, dom.sheet);

      document.body.setAttribute('data-has-browser-hole', 'true');

      const stage1 = document.createElement('div');
      stage1.id = STAGE_ID;
      stage1.setAttribute('data-apogee-owned', '1');
      document.body.prepend(stage1);

      const cfg = makeDefaultConfig({
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg });
      const ac = trackAc();

      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(20);
      await flushMicrotasks();
      raf!.flushAll(20);

      expect(document.documentElement.getAttribute('data-apogee-browser-hole-active')).toBe('1');
      assertExactEvenOddCutout('initial-cutout', 1911, 1002, stage1.style.clipPath, [rect1]);
      expect(ro.isObserved(holeEl)).toBe(true);

      // 1. ResizeObserver on [data-browser-hole="true"] itself
      const rect2: BoxRect = { top: 88, left: 820, width: 1080, height: 860 };
      mockRect(holeEl, rect2);
      ro.trigger(holeEl, rect2.width, rect2.height);
      raf!.flushAll(20);
      assertExactEvenOddCutout('hole-ro-resize', 1911, 1002, stage1.style.clipPath, [rect2]);

      // 2. Aux-split resize shifts browser pane rect
      const rect3: BoxRect = { top: 88, left: 1120, width: 780, height: 860 };
      mockRect(auxPane, { top: 46, left: 1120, width: 791, height: 956 });
      mockRect(holeEl, rect3);
      ro.trigger(auxPane, 791, 956);
      raf!.flushAll(20);
      assertExactEvenOddCutout('aux-split-resize', 1911, 1002, stage1.style.clipPath, [rect3]);

      // 3. Sidebar-split resize shifts browser pane rect
      const rect4: BoxRect = { top: 88, left: 1060, width: 840, height: 860 };
      mockRect(leftPane, { top: 0, left: 0, width: 255, height: 1002 });
      mockRect(dom.sheet, { top: 0, left: 256, width: 1655, height: 1002 });
      mockRect(holeEl, rect4);
      ro.trigger(leftPane, 255, 1002);
      raf!.flushAll(20);
      assertExactEvenOddCutout('sidebar-split-resize', 1911, 1002, stage1.style.clipPath, [rect4]);

      // 4. Window resize updates viewport dimensions & hole cutout
      setViewportSize(1440, 820);
      const rect5: BoxRect = { top: 88, left: 720, width: 710, height: 720 };
      mockRect(holeEl, rect5);
      window.dispatchEvent(new Event('resize'));
      raf!.flushAll(20);
      assertExactEvenOddCutout('window-resize', 1440, 820, stage1.style.clipPath, [rect5]);

      // 5. Removing and re-inserting #apogee-bg-stage while browser hole is active reapplies exact clip-path
      stage1.remove();
      await flushMicrotasks();
      const stage2 = document.createElement('div');
      stage2.id = STAGE_ID;
      stage2.setAttribute('data-apogee-owned', '1');
      expect(stage2.style.clipPath).toBe('');
      document.body.prepend(stage2);
      await flushMicrotasks();
      raf!.flushAll(20);
      assertExactEvenOddCutout('stage-reinserted', 1440, 820, stage2.style.clipPath, [rect5]);

      ac.abort();
      expect(stage2.style.clipPath).toBe('');
      expect(document.documentElement.getAttribute('data-apogee-browser-hole-active')).toBeNull();
    } finally {
      document.body.removeAttribute('data-has-browser-hole');
      ro.restore();
    }
  });

  it('55. browser close (removal or data-browser-hole="false"), wallpaper.enabled=false, and AbortSignal teardown leave ZERO residue and zero post-abort re-stamping', async () => {
    const ro = installScopedResizeObserver();
    try {
      const dom = mountAntigravityWorkbenchDom();
      const stage = document.createElement('div');
      stage.id = STAGE_ID;
      stage.setAttribute('data-apogee-owned', '1');
      document.body.prepend(stage);

      const enabledCfg = makeDefaultConfig({
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const disabledCfg = makeDefaultConfig({
        wallpaper: { source: { kind: 'none' } },
      });
      const h = trackHarness({ config: enabledCfg });
      const ac = trackAc();

      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(20);
      await flushMicrotasks();
      raf!.flushAll(20);

      const holeAncestor = document.createElement('div');
      holeAncestor.className = 'browser-hole-ancestor';
      holeAncestor.setAttribute('data-has-browser-hole', 'true');
      const opaqueChrome = document.createElement('div');
      opaqueChrome.className = 'browser-hole-opaque';
      const sideStrip = document.createElement('div');
      sideStrip.setAttribute('data-side-panel-strip', '');
      const holeEl = document.createElement('div');
      holeEl.setAttribute('data-browser-hole', 'true');
      const rect: BoxRect = { top: 88, left: 1000, width: 880, height: 860 };
      mockRect(holeEl, rect);
      holeAncestor.append(opaqueChrome, sideStrip, holeEl);

      document.body.setAttribute('data-has-browser-hole', 'true');
      dom.sheet.appendChild(holeAncestor);
      await flushMicrotasks();
      raf!.flushAll(20);

      expect(document.documentElement.getAttribute('data-apogee-browser-hole-active')).toBe('1');
      assertExactEvenOddCutout('before-close', 1911, 1002, stage.style.clipPath, [rect]);

      // Case A: Close browser by removing data-has-browser-hole & [data-browser-hole]
      document.body.removeAttribute('data-has-browser-hole');
      holeEl.remove();
      await flushMicrotasks();
      expect(
        document.documentElement.getAttribute('data-apogee-browser-hole-active'),
        'close via removal must immediately clear data-apogee-browser-hole-active'
      ).toBeNull();
      expect(
        stage.style.clipPath,
        'close via removal must immediately clear #apogee-bg-stage clip-path'
      ).toBe('');
      raf!.flushAll(20);
      expect(document.documentElement.getAttribute('data-apogee-browser-hole-active')).toBeNull();
      expect(stage.style.clipPath).toBe('');

      // Case B: Re-open, then close by flipping data-browser-hole="false" & body attr="false"
      document.body.setAttribute('data-has-browser-hole', 'true');
      holeEl.setAttribute('data-browser-hole', 'true');
      holeAncestor.appendChild(holeEl);
      await flushMicrotasks();
      raf!.flushAll(20);
      expect(document.documentElement.getAttribute('data-apogee-browser-hole-active')).toBe('1');
      assertExactEvenOddCutout('reopened-before-false', 1911, 1002, stage.style.clipPath, [rect]);

      document.body.setAttribute('data-has-browser-hole', 'false');
      holeEl.setAttribute('data-browser-hole', 'false');
      await flushMicrotasks();
      expect(
        document.documentElement.getAttribute('data-apogee-browser-hole-active'),
        'close via data-browser-hole="false" must immediately clear data-apogee-browser-hole-active'
      ).toBeNull();
      expect(
        stage.style.clipPath,
        'close via data-browser-hole="false" must immediately clear #apogee-bg-stage clip-path'
      ).toBe('');
      raf!.flushAll(20);
      expect(document.documentElement.getAttribute('data-apogee-browser-hole-active')).toBeNull();
      expect(stage.style.clipPath).toBe('');

      // Case C: Switching wallpaper.enabled = false while browser is open clears active attr & clip-path
      document.body.setAttribute('data-has-browser-hole', 'true');
      holeEl.setAttribute('data-browser-hole', 'true');
      await flushMicrotasks();
      raf!.flushAll(20);
      expect(document.documentElement.getAttribute('data-apogee-browser-hole-active')).toBe('1');
      expect(stage.style.clipPath).not.toBe('');

      h.setConfig(disabledCfg);
      themeOpticsPlugin.onConfig?.(disabledCfg);
      raf!.flushAll(20);
      expect(document.documentElement.getAttribute('data-apogee-browser-hole-active')).toBeNull();
      expect(stage.style.clipPath).toBe('');
      expect(opaqueChrome.getAttribute('data-apogee-stage-clear')).toBeNull();
      expect(sideStrip.getAttribute('data-apogee-region-b-body')).toBeNull();

      // Re-enable wallpaper while browser is STILL open -> restores browser-hole state cleanly
      h.setConfig(enabledCfg);
      themeOpticsPlugin.onConfig?.(enabledCfg);
      raf!.flushAll(20);
      expect(document.documentElement.getAttribute('data-apogee-browser-hole-active')).toBe('1');
      assertExactEvenOddCutout('restored-after-reenable', 1911, 1002, stage.style.clipPath, [rect]);

      // Case D: Abort while browser is open -> ZERO residue & post-abort mutations/resizes do nothing
      ac.abort();
      expect(document.documentElement.getAttribute('data-apogee-browser-hole-active')).toBeNull();
      expect(stage.style.clipPath).toBe('');
      expect(document.querySelectorAll('[data-apogee-stage-clear]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-region-b-body]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-owned="1"]:not(#apogee-bg-stage)')).toHaveLength(0);
      expect(ro.isObserved(holeEl)).toBe(false);
      expect(getSharedSoftGlassRefCount(document)).toBe(0);

      // Post-abort storm must not re-stamp anything
      const lateOpaque = document.createElement('div');
      lateOpaque.className = 'browser-hole-opaque';
      const lateHole = document.createElement('div');
      lateHole.setAttribute('data-browser-hole', 'true');
      mockRect(lateHole, { top: 100, left: 500, width: 600, height: 600 });
      holeAncestor.append(lateOpaque, lateHole);
      document.body.setAttribute('data-has-browser-hole', 'true');
      ro.trigger(holeEl, 600, 600);
      window.dispatchEvent(new Event('resize'));
      stage.remove();
      document.body.prepend(stage);
      await flushMicrotasks();
      raf!.flushAll(20);

      expect(document.documentElement.getAttribute('data-apogee-browser-hole-active')).toBeNull();
      expect(stage.style.clipPath).toBe('');
      expect(document.querySelectorAll('[data-apogee-stage-clear]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-region-b-body]')).toHaveLength(0);
      expect(lateOpaque.getAttribute('data-apogee-stage-clear')).toBeNull();
    } finally {
      document.body.removeAttribute('data-has-browser-hole');
      ro.restore();
    }
  });

  it('56. sub-panel role NEVER sets data-apogee-browser-hole-active or touches #apogee-bg-stage clip-path', async () => {
    try {
      const stage = document.createElement('div');
      stage.id = STAGE_ID;
      stage.setAttribute('data-apogee-owned', '1');
      stage.style.clipPath = 'inset(1px)';
      document.body.prepend(stage);
      expect(stage.style.clipPath, 'pre-mount sentinel clipPath sanity check').toBe('inset(1px)');

      const holeEl = document.createElement('div');
      holeEl.setAttribute('data-browser-hole', 'true');
      mockRect(holeEl, { top: 50, left: 50, width: 700, height: 500 });
      document.body.setAttribute('data-has-browser-hole', 'true');
      document.body.appendChild(holeEl);

      const cfg = makeDefaultConfig({
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg, surfaceRole: 'sub-panel' });
      const ac = trackAc();

      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(20);
      await flushMicrotasks();
      raf!.flushAll(20);

      expect(document.documentElement.getAttribute('data-apogee-browser-hole-active')).toBeNull();
      expect(stage.style.clipPath).toBe('inset(1px)');

      // Dynamic browser-hole mutations, window resize, and config toggle in sub-panel still never touch active attr or stage clip-path
      const hole2 = document.createElement('div');
      hole2.setAttribute('data-browser-hole', 'true');
      mockRect(hole2, { top: 100, left: 200, width: 400, height: 400 });
      document.body.appendChild(hole2);
      document.body.setAttribute('data-has-browser-hole', 'false');
      document.body.setAttribute('data-has-browser-hole', 'true');
      window.dispatchEvent(new Event('resize'));
      await flushMicrotasks();
      raf!.flushAll(20);

      expect(document.documentElement.getAttribute('data-apogee-browser-hole-active')).toBeNull();
      expect(stage.style.clipPath).toBe('inset(1px)');

      const disabledCfg = makeDefaultConfig({
        wallpaper: { source: { kind: 'none' } },
      });
      h.setConfig(disabledCfg);
      themeOpticsPlugin.onConfig?.(disabledCfg);
      raf!.flushAll(20);

      expect(document.documentElement.getAttribute('data-apogee-browser-hole-active')).toBeNull();
      expect(stage.style.clipPath).toBe('inset(1px)');

      ac.abort();
      expect(document.documentElement.getAttribute('data-apogee-browser-hole-active')).toBeNull();
      expect(stage.style.clipPath).toBe('inset(1px)');
    } finally {
      document.body.removeAttribute('data-has-browser-hole');
    }
  });

  it('57. invalidates cached slots, rebinds observers, and re-attaches Soft Glass to remounted shell/composer when html[lang] mutates (React locale remount) with zero leaks on abort', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    try {
      const root = document.createElement('div');
      root.id = 'root';
      document.body.appendChild(root);
      document.documentElement.setAttribute('lang', 'en');

      const mountWorkbenchIntoRoot = () => {
        const dom = mountAntigravityWorkbenchDom();
        root.replaceChildren(dom.shell);
        return dom;
      };

      const dom1 = mountWorkbenchIntoRoot();
      const cfg = makeDefaultConfig({
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg });
      const ac = trackAc();

      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(20);
      await flushMicrotasks();
      raf!.flushAll(20);

      // 1. Initial mount attaches Region A + composer + user bubble
      expect(h.host.getSlot('shell')).toBe(dom1.shell);
      expect(h.host.getSlot('composer')).toBe(dom1.composerCard);
      expect(document.getElementById(REGION_A_GLASS_ID)?.getAttribute('data-apogee-glass-attached')).toBe('1');
      expect(dom1.composerCard.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      const plate1 = dom1.composerCard.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
      expect(plate1?.getAttribute('data-apogee-glass-attached')).toBe('1');
      expect(dom1.bubble.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');

      const engine = getSharedSoftGlassEngine(document);
      let initialSurfaceCount = 0;
      try {
        initialSurfaceCount = engine.getSurfaceCount();
        // Region A + composerCard + bubble = 3 surfaces
        expect(initialSurfaceCount).toBe(3);
      } finally {
        releaseSharedSoftGlassEngine(document);
      }

      // 2. Simulate React `<Fragment key={locale}>` remount:
      //    Replace entire `#root` subtree (document.body childList does NOT mutate!)
      //    and mutate `html[lang]` to `'zh-CN'`.
      const dom2 = mountWorkbenchIntoRoot();
      expect(dom1.shell.isConnected).toBe(false);
      expect(dom2.shell.isConnected).toBe(true);
      expect(dom2.composerCard).not.toBe(dom1.composerCard);

      document.documentElement.setAttribute('lang', 'zh-CN');
      await flushMicrotasks();
      raf!.flushAll(20);
      vi.advanceTimersByTime(100);
      await flushMicrotasks();
      raf!.flushAll(20);

      // Cached slots invalidated -> resolve to NEW remounted shell & composer
      expect(h.host.getSlot('shell')).toBe(dom2.shell);
      expect(h.host.getSlot('composer')).toBe(dom2.composerCard);
      expect(dom2.shell.getAttribute('data-apogee-surface')).toBe('shell');
      expect(dom2.composerCard.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      const plate2 = dom2.composerCard.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
      expect(plate2).not.toBeNull();
      expect(plate2!.getAttribute('data-apogee-glass-attached')).toBe('1');
      expect(dom2.bubble.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(document.getElementById(REGION_A_GLASS_ID)?.getAttribute('data-apogee-glass-attached')).toBe('1');

      // Stale detached Plane-2 surfaces MUST be disposed (surface count stays exact, zero leak!)
      const engineAfterRemount = getSharedSoftGlassEngine(document);
      try {
        expect(engineAfterRemount.getSurfaceCount()).toBe(initialSurfaceCount);
      } finally {
        releaseSharedSoftGlassEngine(document);
      }

      // 3. Prove observers rebound to NEW shell/sheet (not orphaned on detached dom1):
      //    Appending a new user bubble inside dom2 MUST automatically receive Soft Glass!
      const newBubble = document.createElement('div');
      newBubble.setAttribute('data-testid', 'user-message-bubble');
      newBubble.style.borderRadius = '20px';
      mockRect(newBubble, { top: 280, left: 520, width: 640, height: 56 });
      dom2.autoScroll.appendChild(newBubble);

      await flushMicrotasks();
      raf!.flushAll(20);

      expect(newBubble.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      const newBubblePlate = newBubble.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
      expect(newBubblePlate?.getAttribute('data-apogee-glass-attached')).toBe('1');

      // 4. Trigger another html[lang] mutation and abort BEFORE the 80ms localeRemountTimer fires ->
      //    ZERO leaked surfaces, ZERO DOM/attribute residue, ZERO post-abort re-attachment!
      document.documentElement.setAttribute('lang', 'zh-TW');
      await flushMicrotasks();
      ac.abort();

      vi.advanceTimersByTime(200);
      await flushMicrotasks();
      raf!.flushAll(20);

      expect(getSharedSoftGlassRefCount(document)).toBe(0);
      expect(document.getElementById(REGION_A_GLASS_ID)).toBeNull();
      expect(document.getElementById(STYLE_ID)).toBeNull();
      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-glass-attached="1"]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-glass-plate="1"]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-surface]')).toHaveLength(0);

      // Post-abort html[lang] mutation + DOM change must remain completely inert
      document.documentElement.setAttribute('lang', 'ja');
      await flushMicrotasks();
      vi.advanceTimersByTime(200);
      raf!.flushAll(20);
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
    } finally {
      vi.useRealTimers();
      document.documentElement.removeAttribute('lang');
    }
  });

  it('58. stamps data-apogee-side-panel-divider="1" strictly on docked [data-side-panel-body] (never outer Region B peers) and reacts live to .agy-sheet data-side-panel-maximized / data-side-panel-docked mutations without config toggle', async () => {
    const dom = mountAntigravityWorkbenchDom();
    dom.sheet.setAttribute('data-side-panel-docked', 'true');

    const sidePanelBody = document.createElement('div');
    sidePanelBody.setAttribute('data-side-panel-body', 'true');
    mockRect(sidePanelBody, { top: 46, left: 1216, width: 695, height: 956 });

    const sidePanelStrip = document.createElement('div');
    sidePanelStrip.setAttribute('data-side-panel-strip', '');
    const tilingPane = document.createElement('div');
    tilingPane.setAttribute('data-tiling-pane', '');
    const hoistedSlotRim = document.createElement('div');
    hoistedSlotRim.setAttribute('data-hoisted-slot-rim', 'side');

    dom.sheet.append(sidePanelBody, sidePanelStrip, tilingPane, hoistedSlotRim);

    const cfg = makeDefaultConfig({
      wallpaper: { source: { kind: 'aurora-ripple' } },
    });
    const h = trackHarness({ config: cfg });
    const ac = trackAc();

    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll(20);
    await flushMicrotasks();
    raf!.flushAll(20);

    // 1. Positive docked case: ONLY [data-side-panel-body] gets data-apogee-side-panel-divider="1"
    expect(dom.insetShell.getAttribute('data-apogee-region-b-shell')).toBe('1');
    expect(dom.sheet.getAttribute('data-apogee-region-b-shell')).toBe('1');
    for (const regionBEl of [dom.mainBody, sidePanelBody, sidePanelStrip, tilingPane, hoistedSlotRim]) {
      expect(regionBEl.getAttribute('data-apogee-region-b-body')).toBe('1');
    }
    expect(sidePanelBody.getAttribute('data-apogee-side-panel-divider')).toBe('1');
    expect(dom.mainBody.getAttribute('data-apogee-side-panel-divider')).toBeNull();
    expect(sidePanelStrip.getAttribute('data-apogee-side-panel-divider')).toBeNull();
    expect(tilingPane.getAttribute('data-apogee-side-panel-divider')).toBeNull();
    expect(hoistedSlotRim.getAttribute('data-apogee-side-panel-divider')).toBeNull();

    // 2. Live mutation: maximizing side panel ("true" while data-side-panel-docked="true" stays set)
    //    MUST remove data-apogee-side-panel-divider dynamically without any config toggle
    dom.sheet.setAttribute('data-side-panel-maximized', 'true');
    await flushMicrotasks();
    raf!.flushAll(20);
    expect(sidePanelBody.getAttribute('data-apogee-side-panel-divider')).toBeNull();
    expect(sidePanelBody.getAttribute('data-apogee-region-b-body')).toBe('1');

    // 3. Live mutation: boolean empty data-side-panel-maximized="" keeps divider suppressed
    dom.sheet.setAttribute('data-side-panel-maximized', '');
    await flushMicrotasks();
    raf!.flushAll(20);
    expect(sidePanelBody.getAttribute('data-apogee-side-panel-divider')).toBeNull();

    // 4. Live mutation: data-side-panel-maximized="false" restores divider dynamically
    dom.sheet.setAttribute('data-side-panel-maximized', 'false');
    await flushMicrotasks();
    raf!.flushAll(20);
    expect(sidePanelBody.getAttribute('data-apogee-side-panel-divider')).toBe('1');

    // 5. Live mutation: data-side-panel-docked="false" suppresses divider even with visible mainBody
    dom.sheet.setAttribute('data-side-panel-docked', 'false');
    await flushMicrotasks();
    raf!.flushAll(20);
    expect(sidePanelBody.getAttribute('data-apogee-side-panel-divider')).toBeNull();

    // 6. Live mutation: re-docking restores divider immediately
    dom.sheet.setAttribute('data-side-panel-docked', 'true');
    await flushMicrotasks();
    raf!.flushAll(20);
    expect(sidePanelBody.getAttribute('data-apogee-side-panel-divider')).toBe('1');

    // 7. Live mutation: removing data-side-panel-docked falls back to visible [data-main-content-body] in same sheet
    dom.sheet.removeAttribute('data-side-panel-docked');
    dom.mainBody.hidden = true;
    await flushMicrotasks();
    raf!.flushAll(20);
    expect(sidePanelBody.getAttribute('data-apogee-side-panel-divider')).toBeNull();

    dom.mainBody.hidden = false;
    await flushMicrotasks();
    raf!.flushAll(20);
    expect(sidePanelBody.getAttribute('data-apogee-side-panel-divider')).toBe('1');

    // 8. Replacing [data-side-panel-body] via childList removes stamp from detached node and stamps new panel
    const replacementSidePanel = document.createElement('div');
    replacementSidePanel.setAttribute('data-side-panel-body', 'true');
    mockRect(replacementSidePanel, { top: 46, left: 1216, width: 695, height: 956 });
    dom.sheet.replaceChild(replacementSidePanel, sidePanelBody);
    await flushMicrotasks();
    raf!.flushAll(20);
    expect(sidePanelBody.getAttribute('data-apogee-side-panel-divider')).toBeNull();
    expect(replacementSidePanel.getAttribute('data-apogee-region-b-body')).toBe('1');
    expect(replacementSidePanel.getAttribute('data-apogee-side-panel-divider')).toBe('1');

    ac.abort();
  });

  it('59. enforces multi-sheet isolation, false-string, visibility, collapsed (< 8x8), owned, and browser-hole exclusions while stamping docked [data-side-panel-body] containing a child [data-browser-hole="true"]', async () => {
    const dom = mountAntigravityWorkbenchDom();
    // Activate layout engine so collapsed (< 8x8) checks run
    mockRect(dom.shell, { top: 0, left: 0, width: 1911, height: 1002 });
    mockRect(dom.mainBody, { top: 46, left: 316, width: 900, height: 956 });
    dom.sheet.setAttribute('data-side-panel-docked', 'true');

    // Sibling sheet with NO data-side-panel-docked and NO [data-main-content-body]
    const soloSheet = document.createElement('div');
    soloSheet.className = 'agy-sheet';
    const soloSidePanel = document.createElement('div');
    soloSidePanel.setAttribute('data-side-panel-body', 'true');
    mockRect(soloSidePanel, { top: 46, left: 1216, width: 600, height: 956 });
    soloSheet.appendChild(soloSidePanel);

    // Sibling sheet explicitly undocked despite having visible mainBody
    const undockedSheet = document.createElement('div');
    undockedSheet.className = 'agy-sheet';
    undockedSheet.setAttribute('data-side-panel-docked', 'false');
    const undockedMain = document.createElement('div');
    undockedMain.setAttribute('data-main-content-body', 'true');
    mockRect(undockedMain, { top: 46, left: 316, width: 900, height: 956 });
    const undockedSidePanel = document.createElement('div');
    undockedSidePanel.setAttribute('data-side-panel-body', 'true');
    mockRect(undockedSidePanel, { top: 46, left: 1216, width: 600, height: 956 });
    undockedSheet.append(undockedMain, undockedSidePanel);

    // Sibling sheet whose only mainBody has data-main-content-body="false"
    const falseMainSheet = document.createElement('div');
    falseMainSheet.className = 'agy-sheet';
    const falseMain = document.createElement('div');
    falseMain.setAttribute('data-main-content-body', 'false');
    mockRect(falseMain, { top: 46, left: 316, width: 900, height: 956 });
    const sideWithFalseMain = document.createElement('div');
    sideWithFalseMain.setAttribute('data-side-panel-body', 'true');
    mockRect(sideWithFalseMain, { top: 46, left: 1216, width: 600, height: 956 });
    falseMainSheet.append(falseMain, sideWithFalseMain);

    dom.insetShell.append(soloSheet, undockedSheet, falseMainSheet);

    // Exclusions inside docked dom.sheet
    const falseSidePanel = document.createElement('div');
    falseSidePanel.setAttribute('data-side-panel-body', 'false');
    mockRect(falseSidePanel, { top: 46, left: 1216, width: 600, height: 956 });

    const displayNonePanel = document.createElement('div');
    displayNonePanel.setAttribute('data-side-panel-body', 'true');
    displayNonePanel.style.display = 'none';
    mockRect(displayNonePanel, { top: 46, left: 1216, width: 600, height: 956 });

    const visHiddenPanel = document.createElement('div');
    visHiddenPanel.setAttribute('data-side-panel-body', 'true');
    visHiddenPanel.style.visibility = 'hidden';
    mockRect(visHiddenPanel, { top: 46, left: 1216, width: 600, height: 956 });

    const hiddenAttrPanel = document.createElement('div');
    hiddenAttrPanel.setAttribute('data-side-panel-body', 'true');
    hiddenAttrPanel.hidden = true;
    mockRect(hiddenAttrPanel, { top: 46, left: 1216, width: 600, height: 956 });

    const collapsedPanel = document.createElement('div');
    collapsedPanel.setAttribute('data-side-panel-body', 'true');
    mockRect(collapsedPanel, { top: 46, left: 1905, width: 6, height: 956 });

    const ownedPanel = document.createElement('div');
    ownedPanel.setAttribute('data-side-panel-body', 'true');
    ownedPanel.setAttribute('data-apogee-owned', '1');
    mockRect(ownedPanel, { top: 46, left: 1216, width: 600, height: 956 });

    const holeEnclosedWrap = document.createElement('div');
    holeEnclosedWrap.setAttribute('data-browser-hole', 'true');
    mockRect(holeEnclosedWrap, { top: 88, left: 1216, width: 600, height: 860 });
    const holeEnclosedPanel = document.createElement('div');
    holeEnclosedPanel.setAttribute('data-side-panel-body', 'true');
    mockRect(holeEnclosedPanel, { top: 88, left: 1216, width: 600, height: 860 });
    holeEnclosedWrap.appendChild(holeEnclosedPanel);

    // Built-in browser docked inside the right side panel: outer panel CONTAINS child [data-browser-hole="true"]
    const browserHostSidePanel = document.createElement('div');
    browserHostSidePanel.setAttribute('data-side-panel-body', 'true');
    mockRect(browserHostSidePanel, { top: 46, left: 1216, width: 695, height: 956 });
    const childHole = document.createElement('div');
    childHole.setAttribute('data-browser-hole', 'true');
    mockRect(childHole, { top: 88, left: 1220, width: 685, height: 900 });
    const innerHolePoisonPanel = document.createElement('div');
    innerHolePoisonPanel.setAttribute('data-side-panel-body', 'true');
    mockRect(innerHolePoisonPanel, { top: 90, left: 1222, width: 680, height: 890 });
    childHole.appendChild(innerHolePoisonPanel);
    browserHostSidePanel.appendChild(childHole);

    dom.sheet.append(
      falseSidePanel,
      displayNonePanel,
      visHiddenPanel,
      hiddenAttrPanel,
      collapsedPanel,
      ownedPanel,
      holeEnclosedWrap,
      browserHostSidePanel
    );

    const cfg = makeDefaultConfig({
      wallpaper: { source: { kind: 'aurora-ripple' } },
    });
    const h = trackHarness({ config: cfg });
    const ac = trackAc();

    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll(20);
    await flushMicrotasks();
    raf!.flushAll(20);

    // Docked [data-side-panel-body] hosting a child [data-browser-hole="true"] MUST STILL receive divider!
    expect(browserHostSidePanel.getAttribute('data-apogee-region-b-body')).toBe('1');
    expect(browserHostSidePanel.getAttribute('data-apogee-side-panel-divider')).toBe('1');

    // Every excluded candidate MUST NOT receive data-apogee-side-panel-divider
    for (const [name, excluded] of [
      ['soloSidePanel', soloSidePanel],
      ['undockedSidePanel', undockedSidePanel],
      ['sideWithFalseMain', sideWithFalseMain],
      ['falseSidePanel', falseSidePanel],
      ['displayNonePanel', displayNonePanel],
      ['visHiddenPanel', visHiddenPanel],
      ['hiddenAttrPanel', hiddenAttrPanel],
      ['collapsedPanel', collapsedPanel],
      ['ownedPanel', ownedPanel],
      ['holeEnclosedPanel', holeEnclosedPanel],
      ['innerHolePoisonPanel', innerHolePoisonPanel],
    ] as const) {
      expect(
        excluded.getAttribute('data-apogee-side-panel-divider'),
        `${name} must NOT receive data-apogee-side-panel-divider`
      ).toBeNull();
    }

    // Owned and browser-hole-enclosed panels MUST also remain untouched for data-apogee-region-b-body
    expect(ownedPanel.getAttribute('data-apogee-region-b-body')).toBeNull();
    expect(holeEnclosedPanel.getAttribute('data-apogee-region-b-body')).toBeNull();
    expect(innerHolePoisonPanel.getAttribute('data-apogee-region-b-body')).toBeNull();

    // Exactly ONE element in the entire document holds data-apogee-side-panel-divider
    const stamped = Array.from(document.querySelectorAll('[data-apogee-side-panel-divider]'));
    expect(stamped).toEqual([browserHostSidePanel]);

    ac.abort();
  });

  it('60. theme.css restores vanilla 0.5px left-only inset --card-edge ::after hairline strictly on [data-apogee-region-b-body="1"][data-apogee-side-panel-divider="1"]::after (dark + light schemes), preserves native --card-edge, and keeps content:none suppression on all other Region B bodies', () => {
    const rawCss = stripCssComments(REAL_THEME_CSS);
    const minifiedCss = Buffer.from(
      lightningTransform({
        filename: 'theme.css',
        code: Buffer.from(REAL_THEME_CSS, 'utf8'),
        minify: true,
      }).code
    ).toString('utf8');

    const extractRuleBlock = (css: string, selectorPattern: RegExp, label: string): string => {
      const m = selectorPattern.exec(css);
      expect(m, `${label}: expected matching CSS rule`).not.toBeNull();
      const body = m?.groups?.body;
      expect(body, `${label}: expected rule declaration body`).toBeDefined();
      return body!;
    };

    for (const [label, css] of [
      ['raw', rawCss],
      ['minified', minifiedCss],
    ] as const) {
      // 1. Region B outer border suppression remains intact (::after content: none) while the native
      //    --card-edge token is preserved (never forced transparent) so structural hairlines survive.
      expect(css, `${label}: Region B shell/body must NOT override --card-edge`).not.toMatch(
        /--card-edge:\s*transparent/i
      );
      expect(css, `${label}: Region B shell/body must never redeclare --card-edge at all`).not.toMatch(
        /\[data-apogee-region-b-(?:body|shell)=(['"]?)1\1\][^{]*\{[^}]*--card-edge\s*:/i
      );
      expect(css, `${label}: Region B base ::after must stay content: none !important`).toMatch(
        /:root\[data-apogee-active=(['"]?)1\1\]\[data-apogee-stage-active=(['"]?)1\2\]\s+\[data-apogee-region-b-body=(['"]?)1\3\]::?after\s*\{[^}]*content:\s*none\s*!important[^}]*\}/i
      );

      // 2. Every occurrence of data-apogee-side-panel-divider in CSS MUST be scoped to
      //    [data-apogee-region-b-body='1'][data-apogee-side-panel-divider='1']::after (never bare element)
      const dividerRules = css.match(/[^{}]*data-apogee-side-panel-divider[^{}]*\{[^}]*\}/gi) ?? [];
      expect(dividerRules.length, `${label}: expected dark + light divider rules`).toBe(2);
      for (const rule of dividerRules) {
        expect(rule, `${label}: divider rule must target region-b-body + side-panel-divider ::after only`).toMatch(
          /^[\s\S]*:root\[data-apogee-active=(['"]?)1\1\]\[data-apogee-stage-active=(['"]?)1\2\](?:\[data-apogee-scheme=(['"]?)light\3\])?\s+\[data-apogee-region-b-body=(['"]?)1\4\]\[data-apogee-side-panel-divider=(['"]?)1\5\]::?after\s*\{/i
        );
      }

      // 3. Dark-scheme divider rule declarations
      const darkBody = extractRuleBlock(
        css,
        /:root\[data-apogee-active=(['"]?)1\1\]\[data-apogee-stage-active=(['"]?)1\2\]\s+\[data-apogee-region-b-body=(['"]?)1\3\]\[data-apogee-side-panel-divider=(['"]?)1\4\]::?after\s*\{(?<body>[^}]*)\}/i,
        `${label} dark divider rule`
      );
      expect(darkBody, `${label}: content: '' !important`).toMatch(/content:\s*(['"])\1\s*!important/i);
      expect(darkBody, `${label}: position: absolute !important`).toMatch(/position:\s*absolute\s*!important/i);
      expect(darkBody, `${label}: width: 1px !important`).toMatch(/width:\s*1px\s*!important/i);
      expect(darkBody, `${label}: pointer-events: none !important`).toMatch(
        /pointer-events:\s*none\s*!important/i
      );
      expect(darkBody, `${label}: vanilla 0.5px inset --card-edge box-shadow (dark fallback rgba(255, 255, 255, 0.1)) !important`).toMatch(
        /box-shadow:\s*inset\s+0?\.5px\s+0\s+0\s+var\(\s*--card-edge\s*,\s*(?:rgba\(\s*255\s*,\s*255\s*,\s*255\s*,\s*0?\.1\s*\)|#ffffff1a|#fff1)\s*\)\s*!important/i
      );
      expect(darkBody, `${label}: border: none !important`).toMatch(
        /border:\s*(?:none|0)\s*!important/i
      );
      expect(darkBody, `${label}: preserves native-geometry invariant (no border-radius override)`).not.toMatch(
        /border-radius\s*:/i
      );
      expect(darkBody, `${label}: dark background transparent !important`).toMatch(
        /background(?:-color)?:\s*(?:transparent|#0000|0 0)\s*!important/i
      );

      if (label === 'raw') {
        expect(darkBody, 'raw: left: 0 !important').toMatch(/(?:^|[;\s])left:\s*0(?:px)?\s*!important/i);
        expect(darkBody, 'raw: right: auto !important').toMatch(/(?:^|[;\s])right:\s*auto\s*!important/i);
        expect(darkBody, 'raw: top: 0 !important').toMatch(/(?:^|[;\s])top:\s*0(?:px)?\s*!important/i);
        expect(darkBody, 'raw: bottom: 0 !important').toMatch(/(?:^|[;\s])bottom:\s*0(?:px)?\s*!important/i);
      } else {
        // LightningCSS folds top:0;right:auto;bottom:0;left:0 into inset:0 auto 0 0!important
        const hasInsetFold = /inset:\s*0\s+auto\s+0\s+0\s*!important/i.test(darkBody);
        const hasIndividualEdges =
          /(?:^|[;\s])left:\s*0\s*!important/i.test(darkBody) &&
          /(?:^|[;\s])right:\s*auto\s*!important/i.test(darkBody) &&
          /(?:^|[;\s])top:\s*0\s*!important/i.test(darkBody) &&
          /(?:^|[;\s])bottom:\s*0\s*!important/i.test(darkBody);
        expect(hasInsetFold || hasIndividualEdges, 'minified: left-only vertical span (top:0 bottom:0 left:0 right:auto)').toBe(true);
      }

      // 4. Light-scheme divider rule override
      const lightBody = extractRuleBlock(
        css,
        /:root\[data-apogee-active=(['"]?)1\1\]\[data-apogee-stage-active=(['"]?)1\2\]\[data-apogee-scheme=(['"]?)light\3\]\s+\[data-apogee-region-b-body=(['"]?)1\4\]\[data-apogee-side-panel-divider=(['"]?)1\5\]::?after\s*\{(?<body>[^}]*)\}/i,
        `${label} light divider rule`
      );
      expect(lightBody, `${label}: light vanilla 0.5px inset --card-edge box-shadow (fallback rgba(0, 0, 0, 0.12)) !important`).toMatch(
        /box-shadow:\s*inset\s+0?\.5px\s+0\s+0\s+var\(\s*--card-edge\s*,\s*(?:rgba\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0?\.12\s*\)|#0000001f)\s*\)\s*!important/i
      );
      expect(lightBody, `${label}: light background transparent !important`).toMatch(
        /background(?:-color)?:\s*(?:transparent|#0000|0 0)\s*!important/i
      );
    }
  });

  it('61. removes all data-apogee-side-panel-divider attributes with zero residue on wallpaper.enabled=false, AbortController.abort(), post-abort mutations, and never stamps in sub-panel role', async () => {
    const dom = mountAntigravityWorkbenchDom();
    dom.sheet.setAttribute('data-side-panel-docked', 'true');
    const sidePanelBody = document.createElement('div');
    sidePanelBody.setAttribute('data-side-panel-body', 'true');
    mockRect(sidePanelBody, { top: 46, left: 1216, width: 695, height: 956 });
    dom.sheet.appendChild(sidePanelBody);

    // 1. sub-panel role MUST NEVER stamp data-apogee-side-panel-divider
    const enabledCfg = makeDefaultConfig({
      wallpaper: { source: { kind: 'aurora-ripple' } },
    });
    const disabledCfg = makeDefaultConfig({
      wallpaper: { source: { kind: 'none' } },
    });
    const hSub = trackHarness({ config: enabledCfg, surfaceRole: 'sub-panel' });
    const acSub = trackAc();
    themeOpticsPlugin.mount(hSub.ctx, acSub.signal);
    raf!.flushAll(20);
    await flushMicrotasks();
    raf!.flushAll(20);
    expect(sidePanelBody.getAttribute('data-apogee-side-panel-divider')).toBeNull();
    expect(sidePanelBody.getAttribute('data-apogee-region-b-body')).toBeNull();
    acSub.abort();

    // 2. Primary mounted with wallpaper.enabled = false MUST NOT stamp even on live .agy-sheet mutations
    const h = trackHarness({ config: disabledCfg });
    const ac = trackAc();
    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll(20);
    await flushMicrotasks();
    raf!.flushAll(20);
    expect(sidePanelBody.getAttribute('data-apogee-side-panel-divider')).toBeNull();

    dom.sheet.setAttribute('data-side-panel-docked', 'false');
    dom.sheet.setAttribute('data-side-panel-docked', 'true');
    await flushMicrotasks();
    raf!.flushAll(20);
    expect(sidePanelBody.getAttribute('data-apogee-side-panel-divider')).toBeNull();

    // 3. Enabling wallpaper stamps divider; disabling wallpaper clears it completely with zero residue
    h.setConfig(enabledCfg);
    themeOpticsPlugin.onConfig?.(enabledCfg);
    raf!.flushAll(20);
    expect(sidePanelBody.getAttribute('data-apogee-side-panel-divider')).toBe('1');
    expect(document.querySelectorAll('[data-apogee-side-panel-divider]')).toHaveLength(1);

    h.setConfig(disabledCfg);
    themeOpticsPlugin.onConfig?.(disabledCfg);
    raf!.flushAll(20);
    expect(sidePanelBody.getAttribute('data-apogee-side-panel-divider')).toBeNull();
    expect(document.querySelectorAll('[data-apogee-side-panel-divider]')).toHaveLength(0);

    // 4. Re-enabling wallpaper restores divider; AbortController.abort() immediately removes all residue
    h.setConfig(enabledCfg);
    themeOpticsPlugin.onConfig?.(enabledCfg);
    raf!.flushAll(20);
    expect(sidePanelBody.getAttribute('data-apogee-side-panel-divider')).toBe('1');

    ac.abort();
    expect(sidePanelBody.getAttribute('data-apogee-side-panel-divider')).toBeNull();
    expect(sidePanelBody.getAttribute('data-apogee-region-b-body')).toBeNull();
    expect(document.querySelectorAll('[data-apogee-side-panel-divider]')).toHaveLength(0);

    // 5. Post-abort mutations & newly appended panels MUST remain completely inert
    dom.sheet.setAttribute('data-side-panel-maximized', 'true');
    dom.sheet.setAttribute('data-side-panel-maximized', 'false');
    const lateSidePanel = document.createElement('div');
    lateSidePanel.setAttribute('data-side-panel-body', 'true');
    mockRect(lateSidePanel, { top: 46, left: 1216, width: 695, height: 956 });
    dom.sheet.appendChild(lateSidePanel);
    window.dispatchEvent(new Event('resize'));
    await flushMicrotasks();
    raf!.flushAll(20);

    expect(sidePanelBody.getAttribute('data-apogee-side-panel-divider')).toBeNull();
    expect(lateSidePanel.getAttribute('data-apogee-side-panel-divider')).toBeNull();
    expect(document.querySelectorAll('[data-apogee-side-panel-divider]')).toHaveLength(0);
  });

  it('62. wires ctx.pointer to SoftGlassEngine via setExternalPointerControlled(true), replays initial inside state, survives DOM blind-spot pointerleave/mouseout/blur, and exits cleanly on native inside:false', () => {
    setViewportSize(1440, 900);
    mountAntigravityWorkbenchDom();

    let fakeNow = 2000;
    vi.spyOn(performance, 'now').mockImplementation(() => fakeNow);

    const pointer = new HostPointerHub(document);
    try {
      // Pre-populate pointer BEFORE theme-optics mounts so initial replay is exercised!
      pointer.setNativePointer({
        inside: true,
        client_x_phys: 420,
        client_y_phys: 260,
        client_w_phys: 1440,
        client_h_phys: 900,
        window_title: document.title,
      });
      expect(pointer.state.inside).toBe(true);

      const cfg = makeDefaultConfig({
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg, pointer });
      const ac = trackAc();

      // Hold a peer reference so we can inspect the exact shared engine directly.
      const shared = getSharedSoftGlassEngine(document);
      const cursorSpy = vi.spyOn(shared, 'setPointLightCursor');
      try {
        themeOpticsPlugin.mount(h.ctx, ac.signal);
        raf!.flushAll(20, 16);

        expect(shared.isExternalPointerControlled()).toBe(true);
        // Initial pointer state replayed onto engine
        expect(cursorSpy).toHaveBeenCalledWith(420, 260, true, false);

        // Settle envelope to 1
        raf!.flushAll(60, 16);
        expect(shared.getPointLightStats().envelope).toBeCloseTo(1, 3);

        // Simulate DOM move followed immediately by blind-spot DOM pointerleave + mouseout(null) + window.blur
        fakeNow = 2010;
        document.dispatchEvent(new PointerEvent('pointermove', { clientX: 430, clientY: 265 }));
        raf!.flushAll(10, 16);

        fakeNow = 2014;
        document.documentElement.dispatchEvent(new PointerEvent('pointerleave'));
        window.dispatchEvent(new MouseEvent('mouseout', { relatedTarget: null }));
        window.dispatchEvent(new Event('blur'));
        raf!.flushAll(40, 16);

        // Light MUST remain lit (never extinguished by false DOM leave or blur!)
        expect(pointer.state.inside).toBe(true);
        expect(shared.getPointLightStats().envelope).toBeCloseTo(1, 3);

        // Native handoff inside blind spot updates cursor immediately
        fakeNow = 2016;
        pointer.setNativePointer({
          inside: true,
          client_x_phys: 610,
          client_y_phys: 22,
          client_w_phys: 1440,
          client_h_phys: 900,
          window_title: document.title,
        });
        expect(cursorSpy).toHaveBeenLastCalledWith(610, 22, true, false);
        raf!.flushAll(60, 16);
        expect(shared.getPointLightStats().currentX).toBeCloseTo(610, 1);
        expect(shared.getPointLightStats().currentY).toBeCloseTo(22, 1);
        expect(shared.getPointLightStats().envelope).toBeCloseTo(1, 3);

        // Real OS exit (`inside: false`) extinguishes light cleanly to 0 FPS
        pointer.setNativePointer({
          inside: false,
          client_x_phys: 0,
          client_y_phys: 0,
          client_w_phys: 0,
          client_h_phys: 0,
          window_title: null,
        });
        expect(cursorSpy).toHaveBeenLastCalledWith(610, 22, false, false);
        raf!.flushAll(100, 16);
        expect(shared.getPointLightStats().envelope).toBe(0);
        expect(shared.getPointLightStats().active).toBe(false);

        ac.abort();
      } finally {
        releaseSharedSoftGlassEngine(document);
      }
    } finally {
      pointer.dispose();
    }
  });

  it('63. keeps SoftGlass point light active during onActivity("blurred") for unfocused hover, while immediately suspending on onActivity("hidden") and theme.motion === "off"', () => {
    setViewportSize(1440, 900);
    mountAntigravityWorkbenchDom();

    const pointer = new HostPointerHub(document);
    try {
      const cfg = makeDefaultConfig({
        theme: { motion: 'precision' },
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg, pointer });
      const ac = trackAc();

      const shared = getSharedSoftGlassEngine(document);
      try {
        themeOpticsPlugin.mount(h.ctx, ac.signal);
        raf!.flushAll(20, 16);

        pointer.setNativePointer({
          inside: true,
          client_x_phys: 500,
          client_y_phys: 300,
          client_w_phys: 1440,
          client_h_phys: 900,
          window_title: document.title,
        });
        raf!.flushAll(60, 16);
        expect(shared.isSuspended()).toBe(false);
        expect(shared.getPointLightStats().envelope).toBeCloseTo(1, 3);

        // 1. onActivity('blurred') MUST keep point light UNSUSPENDED & responsive to native hover
        themeOpticsPlugin.onActivity?.('blurred');
        expect(shared.isSuspended(), 'blurred activity must NOT suspend point light').toBe(false);

        pointer.setNativePointer({
          inside: true,
          client_x_phys: 640,
          client_y_phys: 340,
          client_w_phys: 1440,
          client_h_phys: 900,
          window_title: document.title,
        });
        raf!.flushAll(60, 16);
        expect(shared.getPointLightStats().currentX).toBeCloseTo(640, 1);
        expect(shared.getPointLightStats().envelope).toBeCloseTo(1, 3);

        // Config update while blurred MUST STILL keep point light unsuspended
        const updatedWhileBlurred = makeDefaultConfig({
          theme: { motion: 'precision' },
          softGlass: { masterIntensity: 1.5 },
          wallpaper: { source: { kind: 'aurora-ripple' } },
        });
        h.setConfig(updatedWhileBlurred);
        themeOpticsPlugin.onConfig?.(updatedWhileBlurred);
        raf!.flushAll(20, 16);
        expect(shared.isSuspended()).toBe(false);

        // 2. onActivity('hidden') MUST immediately suspend point light
        themeOpticsPlugin.onActivity?.('hidden');
        expect(shared.isSuspended(), 'hidden activity must immediately suspend point light').toBe(true);
        expect(shared.getPointLightStats().active).toBe(false);

        // Returning to 'blurred' resumes point light cleanly
        themeOpticsPlugin.onActivity?.('blurred');
        expect(shared.isSuspended()).toBe(false);

        // 3. theme.motion === 'off' MUST immediately suspend point light even when active
        themeOpticsPlugin.onActivity?.('active');
        expect(shared.isSuspended()).toBe(false);
        const motionOffCfg = makeDefaultConfig({
          theme: { motion: 'off' },
          wallpaper: { source: { kind: 'aurora-ripple' } },
        });
        h.setConfig(motionOffCfg);
        themeOpticsPlugin.onConfig?.(motionOffCfg);
        raf!.flushAll(20, 16);
        expect(shared.isSuspended(), 'theme.motion === off must suspend point light').toBe(true);

        // Activity flip to 'active' while motion === 'off' must stay suspended
        themeOpticsPlugin.onActivity?.('active');
        expect(shared.isSuspended()).toBe(true);

        // Restoring motion to 'reduced' or 'precision' resumes point light
        const motionReducedCfg = makeDefaultConfig({
          theme: { motion: 'reduced' },
          wallpaper: { source: { kind: 'aurora-ripple' } },
        });
        h.setConfig(motionReducedCfg);
        themeOpticsPlugin.onConfig?.(motionReducedCfg);
        raf!.flushAll(20, 16);
        expect(shared.isSuspended()).toBe(false);

        ac.abort();
      } finally {
        releaseSharedSoftGlassEngine(document);
      }
    } finally {
      pointer.dispose();
    }
  });

  it('64. restores setExternalPointerControlled(false) and leaks ZERO post-disable / post-abort cursor calls across wallpaper.enabled toggle and AbortController.abort()', () => {
    setViewportSize(1440, 900);
    mountAntigravityWorkbenchDom();

    const pointer = new HostPointerHub(document);
    try {
      const enabledCfg = makeDefaultConfig({
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const disabledCfg = makeDefaultConfig({
        wallpaper: { source: { kind: 'none' } },
      });

      // Keep a peer ref alive (simulating Apogee Console) so the shared engine survives teardown
      const shared = getSharedSoftGlassEngine(document);
      const cursorSpy = vi.spyOn(shared, 'setPointLightCursor');
      try {
        const h = trackHarness({ config: enabledCfg, pointer });
        const ac = trackAc();

        themeOpticsPlugin.mount(h.ctx, ac.signal);
        raf!.flushAll(20, 16);
        expect(shared.isExternalPointerControlled()).toBe(true);
        expect(getSharedSoftGlassRefCount(document)).toBe(2);

        // 1. Disabling wallpaper MUST restore setExternalPointerControlled(false) & detach pointer sub
        h.setConfig(disabledCfg);
        themeOpticsPlugin.onConfig?.(disabledCfg);
        raf!.flushAll(20, 16);

        expect(shared.isExternalPointerControlled()).toBe(false);
        expect(getSharedSoftGlassRefCount(document)).toBe(1);

        cursorSpy.mockClear();
        pointer.setNativePointer({
          inside: true,
          client_x_phys: 300,
          client_y_phys: 200,
          client_w_phys: 1440,
          client_h_phys: 900,
          window_title: document.title,
        });
        expect(cursorSpy, 'zero cursor leaks after wallpaper.enabled = false').not.toHaveBeenCalled();

        // 2. Re-enabling wallpaper cleanly re-acquires external pointer ownership (single subscription, no duplicates)
        h.setConfig(enabledCfg);
        themeOpticsPlugin.onConfig?.(enabledCfg);
        raf!.flushAll(20, 16);
        expect(shared.isExternalPointerControlled()).toBe(true);
        expect(getSharedSoftGlassRefCount(document)).toBe(2);

        cursorSpy.mockClear();
        pointer.setNativePointer({
          inside: true,
          client_x_phys: 520,
          client_y_phys: 280,
          client_w_phys: 1440,
          client_h_phys: 900,
          window_title: document.title,
        });
        expect(cursorSpy).toHaveBeenCalledTimes(1);
        expect(cursorSpy).toHaveBeenCalledWith(520, 280, true, false);

        // 3. AbortController.abort() MUST restore setExternalPointerControlled(false) & leak ZERO post-abort updates
        ac.abort();
        expect(shared.isExternalPointerControlled()).toBe(false);
        expect(getSharedSoftGlassRefCount(document)).toBe(1);

        cursorSpy.mockClear();
        pointer.setNativePointer({
          inside: true,
          client_x_phys: 740,
          client_y_phys: 360,
          client_w_phys: 1440,
          client_h_phys: 900,
          window_title: document.title,
        });
        pointer.setNativePointer({
          inside: false,
          client_x_phys: 0,
          client_y_phys: 0,
          client_w_phys: 0,
          client_h_phys: 0,
          window_title: null,
        });
        expect(cursorSpy, 'zero post-abort cursor leaks').not.toHaveBeenCalled();
      } finally {
        releaseSharedSoftGlassEngine(document);
      }
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
    } finally {
      pointer.dispose();
    }
  });
});

describe('Schema v4 Unified Color System: theme-optics native accent overrides, live host scheme sync & lossless teardown', () => {
  const activeControllers: AbortController[] = [];
  const activeHarnesses: Array<ReturnType<typeof createHarness>> = [];
  let raf: RafController | null = null;
  let origMatchMedia: typeof window.matchMedia | null = null;

  beforeEach(() => {
    origMatchMedia = window.matchMedia;
    document.head.replaceChildren();
    document.body.replaceChildren();
    document.documentElement.removeAttribute('style');
    document.documentElement.className = '';
    delete document.documentElement.dataset.theme;
    document.body.className = '';
    document.body.removeAttribute('style');
    delete document.body.dataset.theme;
    for (const attr of Array.from(document.documentElement.attributes)) {
      if (attr.name.startsWith('data-apogee-')) {
        document.documentElement.removeAttribute(attr.name);
      }
    }
    setViewportSize(1440, 900);
    raf = installManualRaf();
  });

  afterEach(() => {
    for (const ac of activeControllers.splice(0)) ac.abort();
    for (const h of activeHarnesses.splice(0)) h.dispose();
    while (getSharedSoftGlassRefCount(document) > 0) {
      releaseSharedSoftGlassEngine(document);
    }
    clearSoftGlassModuleCaches();
    raf?.restore();
    raf = null;
    if (origMatchMedia) {
      window.matchMedia = origMatchMedia;
      origMatchMedia = null;
    }
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
    document.documentElement.removeAttribute('style');
    document.documentElement.className = '';
    delete document.documentElement.dataset.theme;
    document.body.className = '';
    document.body.removeAttribute('style');
    delete document.body.dataset.theme;
  });

  function installSchemeMatchMedia(initialLight = false) {
    let prefersLight = initialLight;
    const listeners = new Set<(ev: MediaQueryListEvent) => void>();

    window.matchMedia = vi.fn((query: string) => {
      const isLightQ = query.includes('prefers-color-scheme: light');
      return {
        get matches() {
          return isLightQ ? prefersLight : false;
        },
        media: query,
        onchange: null,
        addEventListener: vi.fn(
          (
            _t: string,
            cb: EventListenerOrEventListenerObject,
            opts?: boolean | AddEventListenerOptions
          ) => {
            if (typeof cb !== 'function') return;
            const fn = cb as (ev: MediaQueryListEvent) => void;
            const sig = typeof opts === 'object' && opts !== null ? opts.signal : undefined;
            if (sig?.aborted) return;
            listeners.add(fn);
            sig?.addEventListener('abort', () => listeners.delete(fn), { once: true });
          }
        ),
        removeEventListener: vi.fn((_t: string, cb: EventListenerOrEventListenerObject) => {
          if (typeof cb === 'function') listeners.delete(cb as (ev: MediaQueryListEvent) => void);
        }),
        addListener: vi.fn((cb: (ev: MediaQueryListEvent) => void) => listeners.add(cb)),
        removeListener: vi.fn((cb: (ev: MediaQueryListEvent) => void) => listeners.delete(cb)),
        dispatchEvent: vi.fn(() => true),
      } as unknown as MediaQueryList;
    });

    return {
      setPrefersLight(next: boolean) {
        prefersLight = next;
        const ev = { matches: next, media: '(prefers-color-scheme: light)' } as MediaQueryListEvent;
        for (const fn of Array.from(listeners)) fn(ev);
      },
      listenerCount: () => listeners.size,
    };
  }

  it('theme.css overrides all 10 native Antigravity accent tokens with !important, zero border-radius, and zero legacy v3 palette selectors', () => {
    const rawNoComments = stripCssComments(REAL_THEME_CSS);
    const minified = new TextDecoder().decode(
      lightningTransform({
        filename: 'theme.css',
        code: Buffer.from(REAL_THEME_CSS, 'utf8'),
        minify: true,
      }).code
    );

    const requiredNativeAccentTokens = [
      '--primary',
      '--primary-foreground',
      '--cta',
      '--cta-foreground',
      '--ring',
      '--link',
      '--vscode-focusBorder',
      '--vscode-button-background',
      '--vscode-button-foreground',
      '--editor-selection-background',
    ];

    for (const [label, css] of [
      ['raw', rawNoComments],
      ['minified', minified],
    ] as const) {
      expect(css, `${label} must have zero border-radius declarations`).not.toMatch(
        /border-radius\s*:/i
      );
      for (const legacy of [
        'zenith-dark',
        'graphite-warm',
        'alabaster-light',
        'porcelain-cool',
        'data-apogee-palette',
      ]) {
        expect(css, `${label} must not contain legacy selector/token ${legacy}`).not.toContain(
          legacy
        );
      }
      for (const tok of requiredNativeAccentTokens) {
        const escaped = tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const re = new RegExp(`${escaped}\\s*:[^;{}]+!important`, 'i');
        expect(css, `${label} must override ${tok} with !important`).toMatch(re);
      }
    }
  });

  it('writes --apogee-gradient, stop-0..5, light-stop-0..5, data-apogee-color-theme & data-apogee-scheme without mutating host inline --primary, and tears down with zero residue', () => {
    document.body.className = 'theme-standalone dark dark-theme theme-dark';
    document.documentElement.style.colorScheme = 'dark';
    document.documentElement.style.setProperty('--primary', '#2F71E3');
    document.documentElement.style.setProperty('--cta', '#1B64F2');

    const cfg = makeDefaultConfig({
      theme: { colorScheme: { mode: 'preset', preset: 'aurora' } },
      wallpaper: { source: { kind: 'aurora-ripple' } },
    });
    const h = createHarness({ config: cfg });
    activeHarnesses.push(h);
    const ac = new AbortController();
    activeControllers.push(ac);

    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    const html = document.documentElement;
    // Host inline native tokens MUST NOT be mutated inline
    expect(html.style.getPropertyValue('--primary').trim()).toBe('#2F71E3');
    expect(html.style.getPropertyValue('--cta').trim()).toBe('#1B64F2');

    // v4 attributes & custom properties populated cleanly
    expect(html.getAttribute('data-apogee-scheme')).toBe('dark');
    expect(html.getAttribute('data-apogee-color-theme')).toBe('aurora');
    expect(html.style.getPropertyValue('--apogee-gradient')).toMatch(/^linear-gradient\(/i);

    const auroraDark = COLOR_THEME_PRESETS.aurora.dark;
    for (let i = 0; i < 6; i += 1) {
      expect(html.style.getPropertyValue(`--apogee-gradient-stop-${i}`).trim()).toBe(
        auroraDark.uiGradientStops[i]
      );
      expect(html.style.getPropertyValue(`--apogee-light-stop-${i}`).trim()).toBe(
        auroraDark.lightStops[i]
      );
    }

    // Switch to follow-background on media stage with adaptive palette -> updates stops & attributes
    const adaptive = makeAdaptivePalette();
    const mediaCfg = makeDefaultConfig({
      theme: { colorScheme: { mode: 'follow-background', preset: 'cobalt' } },
      wallpaper: { source: { kind: 'static-image', path: 'C:/wall.png' } },
    });
    h.setConfig(mediaCfg);
    h.setAdaptive(adaptive);
    themeOpticsPlugin.onConfig?.(mediaCfg);
    themeOpticsPlugin.onAdaptivePalette?.(adaptive);
    raf!.flushAll();

    expect(html.style.getPropertyValue('--primary').trim()).toBe('#2F71E3');
    for (let i = 0; i < 6; i += 1) {
      expect(html.style.getPropertyValue(`--apogee-gradient-stop-${i}`).trim()).toBe(
        adaptive.dark.uiGradientStops[i]
      );
      expect(html.style.getPropertyValue(`--apogee-light-stop-${i}`).trim()).toBe(
        adaptive.lightStops[i]
      );
    }

    // Teardown via abort() MUST remove ALL v4 vars & attributes while preserving host inline styles
    ac.abort();
    raf!.flushAll();

    expect(html.getAttribute('data-apogee-color-theme')).toBeNull();
    expect(html.getAttribute('data-apogee-scheme')).toBeNull();
    expect(html.style.getPropertyValue('--apogee-gradient')).toBe('');
    for (let i = 0; i < 6; i += 1) {
      expect(html.style.getPropertyValue(`--apogee-gradient-stop-${i}`)).toBe('');
      expect(html.style.getPropertyValue(`--apogee-light-stop-${i}`)).toBe('');
    }
    expect(html.style.getPropertyValue('--apogee-accent')).toBe('');
    expect(html.style.getPropertyValue('--apogee-on-accent')).toBe('');

    // Pre-existing host inline styles preserved intact!
    expect(html.style.getPropertyValue('--primary').trim()).toBe('#2F71E3');
    expect(html.style.getPropertyValue('--cta').trim()).toBe('#1B64F2');
    expect(html.style.colorScheme).toBe('dark');
  });

  it('reacts in real time to host dark <-> light switches (body.className, html.style.colorScheme, matchMedia) with ZERO infinite MutationObserver feedback loop and ZERO post-abort re-writes', async () => {
    const mm = installSchemeMatchMedia(false);
    document.documentElement.className = 'overlay-scrollbars';
    document.documentElement.style.colorScheme = 'dark';
    document.body.className = 'theme-standalone dark dark-theme theme-dark';

    const cfg = makeDefaultConfig({
      theme: { colorScheme: { mode: 'preset', preset: 'cobalt' } },
      wallpaper: { source: { kind: 'none' } },
    });
    const h = createHarness({ config: cfg });
    activeHarnesses.push(h);
    const ac = new AbortController();
    activeControllers.push(ac);

    const setPropSpy = vi.spyOn(document.documentElement.style, 'setProperty');

    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();
    await Promise.resolve();
    raf!.flushAll();

    expect(document.documentElement.getAttribute('data-apogee-scheme')).toBe('dark');
    expect(document.documentElement.style.getPropertyValue('--apogee-accent').trim()).toBe(
      COLOR_THEME_PRESETS.cobalt.dark.accent
    );
    expect(document.documentElement.style.getPropertyValue('--apogee-gradient-stop-0').trim()).toBe(
      COLOR_THEME_PRESETS.cobalt.dark.uiGradientStops[0]
    );

    // Verify settling produces zero feedback loop when theme-optics itself mutated html.style
    const writesAfterMount = setPropSpy.mock.calls.length;
    for (let i = 0; i < 10; i += 1) {
      await Promise.resolve();
      raf!.flushAll();
    }
    expect(
      setPropSpy.mock.calls.length,
      'theme-optics writing --apogee-* onto html.style must not re-trigger an infinite MutationObserver loop'
    ).toBe(writesAfterMount);

    // 1. Live host switch to light via body class + html.style.colorScheme
    setPropSpy.mockClear();
    document.body.className = 'theme-standalone light light-theme theme-light';
    document.documentElement.style.colorScheme = 'light';
    await Promise.resolve();
    await Promise.resolve();
    raf!.flushAll();

    expect(document.documentElement.getAttribute('data-apogee-scheme')).toBe('light');
    expect(document.documentElement.style.getPropertyValue('--apogee-accent').trim()).toBe(
      COLOR_THEME_PRESETS.cobalt.light.accent
    );
    expect(document.documentElement.style.getPropertyValue('--apogee-gradient-stop-0').trim()).toBe(
      COLOR_THEME_PRESETS.cobalt.light.uiGradientStops[0]
    );

    // Ensure loop settles cleanly after flip (finite writes, 0 runaway)
    const writesAfterLightFlip = setPropSpy.mock.calls.length;
    expect(writesAfterLightFlip).toBeGreaterThan(0);
    expect(writesAfterLightFlip).toBeLessThan(120);
    for (let i = 0; i < 10; i += 1) {
      await Promise.resolve();
      raf!.flushAll();
    }
    expect(setPropSpy.mock.calls.length).toBe(writesAfterLightFlip);

    // 2. Live switch via html.style.colorScheme alone (after clearing body classes)
    document.body.className = '';
    document.documentElement.style.colorScheme = 'dark';
    await Promise.resolve();
    await Promise.resolve();
    raf!.flushAll();
    expect(document.documentElement.getAttribute('data-apogee-scheme')).toBe('dark');
    expect(document.documentElement.style.getPropertyValue('--apogee-accent').trim()).toBe(
      COLOR_THEME_PRESETS.cobalt.dark.accent
    );

    // 3. Live switch via matchMedia('(prefers-color-scheme: light)') when DOM attributes are cleared
    document.documentElement.style.removeProperty('color-scheme');
    mm.setPrefersLight(true);
    await Promise.resolve();
    raf!.flushAll();
    expect(document.documentElement.getAttribute('data-apogee-scheme')).toBe('light');
    expect(document.documentElement.style.getPropertyValue('--apogee-accent').trim()).toBe(
      COLOR_THEME_PRESETS.cobalt.light.accent
    );

    // 4. Abort -> post-abort mutations & matchMedia flips must NOT re-write anything!
    ac.abort();
    raf!.flushAll();
    expect(mm.listenerCount()).toBe(0);

    document.body.className = 'theme-standalone dark dark-theme';
    mm.setPrefersLight(false);
    await Promise.resolve();
    raf!.flushAll();
    expect(document.documentElement.getAttribute('data-apogee-scheme')).toBeNull();
    expect(document.documentElement.style.getPropertyValue('--apogee-accent')).toBe('');
  });

  it('reverts CSS accent/gradient/light stops and Point Light sectoral stops to preset immediately on onAdaptivePalette(null) and enforces circular-dependency immunity on aurora-ripple', () => {
    document.body.className = 'theme-standalone dark dark-theme';
    mountAntigravityWorkbenchDom();
    const adaptive = makeAdaptivePalette();

    const cfg = makeDefaultConfig({
      theme: { colorScheme: { mode: 'follow-background', preset: 'amber' } },
      softGlass: { masterIntensity: 1.25, pureWhiteLight: false },
      wallpaper: { source: { kind: 'static-image', path: 'C:/hero.avif' } },
    });
    const h = createHarness({ config: cfg, adaptivePalette: adaptive });
    activeHarnesses.push(h);
    const ac = new AbortController();
    activeControllers.push(ac);

    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    const html = document.documentElement;
    expect(html.style.getPropertyValue('--apogee-accent').trim()).toBe(adaptive.dark.accent);
    expect(html.style.getPropertyValue('--apogee-gradient-stop-0').trim()).toBe(
      adaptive.dark.uiGradientStops[0]
    );
    expect(html.style.getPropertyValue('--apogee-light-stop-0').trim()).toBe(adaptive.lightStops[0]);

    const engine = getSharedSoftGlassEngine(document);
    try {
      expect(engine.getPointLightConfig().sectorStops.map((s) => s.color)).toEqual(
        adaptive.lightStops
      );

      // Deliver adaptive_palette_cleared -> onAdaptivePalette(null) MUST immediately clear stale adaptive tokens back to amber preset!
      h.setAdaptive(null);
      themeOpticsPlugin.onAdaptivePalette?.(null);
      raf!.flushAll();

      const amberDark = COLOR_THEME_PRESETS.amber.dark;
      expect(html.style.getPropertyValue('--apogee-accent').trim()).toBe(amberDark.accent);
      expect(html.style.getPropertyValue('--apogee-gradient-stop-0').trim()).toBe(
        amberDark.uiGradientStops[0]
      );
      expect(html.style.getPropertyValue('--apogee-light-stop-0').trim()).toBe(
        amberDark.lightStops[0]
      );
      expect(engine.getPointLightConfig().sectorStops.map((s) => s.color)).toEqual(
        amberDark.lightStops
      );

      // Even if a stale adaptive object is still present in context, switching stage to aurora-ripple MUST stay locked to amber preset!
      h.setAdaptive(adaptive);
      const auroraCfg = makeDefaultConfig({
        theme: { colorScheme: { mode: 'follow-background', preset: 'amber' } },
        softGlass: { masterIntensity: 1.25, pureWhiteLight: false },
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      h.setConfig(auroraCfg);
      themeOpticsPlugin.onConfig?.(auroraCfg);
      themeOpticsPlugin.onAdaptivePalette?.(adaptive);
      raf!.flushAll();

      expect(html.style.getPropertyValue('--apogee-accent').trim()).toBe(amberDark.accent);
      expect(engine.getPointLightConfig().sectorStops.map((s) => s.color)).toEqual(
        amberDark.lightStops
      );
    } finally {
      releaseSharedSoftGlassEngine(document);
    }
  });

  function extractCssRuleBlocks(css: string): Array<{ selector: string; body: string }> {
    const blocks: Array<{ selector: string; body: string }> = [];
    let i = 0;
    const scan = (end: number): void => {
      while (i < end) {
        while (i < end && /[\s;]/.test(css[i])) i += 1;
        if (i >= end) break;
        const start = i;
        while (i < end && css[i] !== '{' && css[i] !== '}') i += 1;
        if (i >= end || css[i] === '}') break;
        const header = css.slice(start, i).trim();
        i += 1;
        const bodyStart = i;
        let depth = 1;
        while (i < end && depth > 0) {
          if (css[i] === '{') depth += 1;
          else if (css[i] === '}') depth -= 1;
          i += 1;
        }
        const bodyEnd = i - 1;
        const body = css.slice(bodyStart, bodyEnd);
        if (
          header.startsWith('@media') ||
          header.startsWith('@supports') ||
          header.startsWith('@layer')
        ) {
          const savedEnd = i;
          i = bodyStart;
          scan(bodyEnd);
          i = savedEnd;
        } else if (!header.startsWith('@')) {
          blocks.push({ selector: header, body });
        }
      }
    };
    scan(css.length);
    return blocks;
  }

  function splitTopLevelSelectors(selectorList: string): string[] {
    const parts: string[] = [];
    let depthParen = 0;
    let depthBracket = 0;
    let start = 0;
    for (let i = 0; i < selectorList.length; i += 1) {
      const ch = selectorList[i];
      if (ch === '(') depthParen += 1;
      else if (ch === ')') depthParen = Math.max(0, depthParen - 1);
      else if (ch === '[') depthBracket += 1;
      else if (ch === ']') depthBracket = Math.max(0, depthBracket - 1);
      else if (ch === ',' && depthParen === 0 && depthBracket === 0) {
        parts.push(selectorList.slice(start, i).trim());
        start = i + 1;
      }
    }
    const tail = selectorList.slice(start).trim();
    if (tail) parts.push(tail);
    return parts;
  }

  it('theme.css enforces Chromium iframe color-scheme parity for sub-panel root and primary stage-active auxiliarybar / stage-clear iframes (raw and LightningCSS-minified)', () => {
    const rawNoComments = stripCssComments(REAL_THEME_CSS);
    const minified = new TextDecoder().decode(
      lightningTransform({
        filename: 'theme.css',
        code: Buffer.from(REAL_THEME_CSS, 'utf8'),
        minify: true,
      }).code
    );

    for (const [label, css] of [
      ['raw', rawNoComments],
      ['minified', minified],
    ] as const) {
      const rules = extractCssRuleBlocks(css);

      for (const scheme of ['light', 'dark'] as const) {
        const opposite = scheme === 'light' ? 'dark' : 'light';
        const declRe = new RegExp(`(?:^|;)\\s*color-scheme\\s*:\\s*${scheme}\\s*!important\\b`, 'i');
        const oppositeDeclRe = new RegExp(`(?:^|;)\\s*color-scheme\\s*:\\s*${opposite}\\b`, 'i');
        const schemeAttrRe = new RegExp(`\\[data-apogee-scheme\\s*=\\s*['"]?${scheme}['"]?\\]`, 'i');
        const activeAttrRe = /\[data-apogee-active\s*=\s*['"]?1['"]?\]/i;
        const subPanelAttrRe = /\[data-apogee-surface-role\s*=\s*['"]?sub-panel['"]?\]/i;

        // 1. Sub-panel :root color-scheme parity rule
        const subPanelMatch = rules.find((rule) => {
          if (!declRe.test(rule.body) || oppositeDeclRe.test(rule.body)) return false;
          return splitTopLevelSelectors(rule.selector).some(
            (sel) =>
              sel.startsWith(':root') &&
              !/\s/.test(sel) &&
              activeAttrRe.test(sel) &&
              subPanelAttrRe.test(sel) &&
              schemeAttrRe.test(sel)
          );
        });
        expect(
          subPanelMatch,
          `${label} theme.css must enforce color-scheme: ${scheme} !important on :root[data-apogee-active=1][data-apogee-surface-role=sub-panel][data-apogee-scheme=${scheme}]`
        ).toBeDefined();

        // 2. Primary stage-active auxiliarybar iframe rule
        const auxIframeMatch = rules.find((rule) => {
          if (!declRe.test(rule.body) || oppositeDeclRe.test(rule.body)) return false;
          return splitTopLevelSelectors(rule.selector).some(
            (sel) =>
              schemeAttrRe.test(sel) && /auxiliarybar/i.test(sel) && /\biframe\b/i.test(sel)
          );
        });
        expect(
          auxIframeMatch,
          `${label} theme.css must enforce color-scheme: ${scheme} !important on primary stage-active auxiliarybar iframe when data-apogee-scheme=${scheme}`
        ).toBeDefined();

        // 3. Primary stage-active stage-clear iframe rule
        const stageClearIframeMatch = rules.find((rule) => {
          if (!declRe.test(rule.body) || oppositeDeclRe.test(rule.body)) return false;
          return splitTopLevelSelectors(rule.selector).some(
            (sel) =>
              schemeAttrRe.test(sel) && /stage-clear/i.test(sel) && /\biframe\b/i.test(sel)
          );
        });
        expect(
          stageClearIframeMatch,
          `${label} theme.css must enforce color-scheme: ${scheme} !important on primary stage-active stage-clear iframe when data-apogee-scheme=${scheme}`
        ).toBeDefined();
      }
    }
  });

  it('mounted sub-panel syncs synchronously against stale data-theme + Light host inline tokens, reacts live to Dark <-> Light flips across html.style / body.style / body.dataset.theme without mutation loops, handles static-image / aurora-ripple / none stages, and tears down cleanly', async () => {
    installSchemeMatchMedia(false);
    const html = document.documentElement;
    const adaptive = makeAdaptivePalette();

    // Swarm-like DOM: stale static data-theme="dark", host injects Light Mode inline surface tokens
    html.dataset.theme = 'dark';
    html.style.setProperty('--background', '#FFFFFF');
    html.style.setProperty('--foreground', '#0A0A0C');
    html.style.setProperty('--vscode-editor-background', '#FFFFFF');
    html.style.setProperty('--vscode-foreground', '#0A0A0C');

    const staticCfg = makeDefaultConfig({
      theme: { colorScheme: { mode: 'follow-background', preset: 'cobalt' } },
      wallpaper: { source: { kind: 'static-image', path: 'C:/light-wall.png' } },
    });
    const h = createHarness({
      config: staticCfg,
      surfaceRole: 'sub-panel',
      adaptivePalette: adaptive,
    });
    activeHarnesses.push(h);
    const ac = new AbortController();
    activeControllers.push(ac);

    const setPropSpy = vi.spyOn(html.style, 'setProperty');

    // Mount synchronously — assert BEFORE any rAF frame runs (0 rAF frames!)
    themeOpticsPlugin.mount(h.ctx, ac.signal);

    expect(html.getAttribute('data-apogee-active')).toBe('1');
    expect(html.getAttribute('data-apogee-scheme')).toBe('light');
    expect(html.getAttribute('data-apogee-surface-role')).toBe('sub-panel');
    expect(html.getAttribute('data-apogee-stage-passthrough')).toBe('1');
    expect(html.style.getPropertyValue('--apogee-bg-elevated').trim()).toBe(adaptive.light.elevated);
    expect(html.style.getPropertyValue('--apogee-accent').trim()).toBe(adaptive.light.accent);
    expect(getSharedSoftGlassRefCount(document)).toBe(0);
    expect(document.getElementById(REGION_A_GLASS_ID)).toBeNull();

    // Host attributes and inline tokens MUST NEVER be mutated
    expect(html.dataset.theme).toBe('dark');
    expect(html.style.getPropertyValue('--background').trim()).toBe('#FFFFFF');
    expect(html.style.getPropertyValue('--foreground').trim()).toBe('#0A0A0C');
    expect(html.style.getPropertyValue('--vscode-editor-background').trim()).toBe('#FFFFFF');
    expect(html.style.getPropertyValue('--vscode-foreground').trim()).toBe('#0A0A0C');

    // Settle microtasks & rAF -> ZERO infinite MutationObserver loop
    await Promise.resolve();
    await Promise.resolve();
    raf!.flushAll();
    const writesAfterInitialMount = setPropSpy.mock.calls.length;
    for (let i = 0; i < 10; i += 1) {
      await Promise.resolve();
      raf!.flushAll();
    }
    expect(
      setPropSpy.mock.calls.length,
      'initial sub-panel mount must settle with 0 runaway MutationObserver writes'
    ).toBe(writesAfterInitialMount);

    // 1. Dynamically flip host inline tokens on html.style to Dark Mode & flush microtasks
    setPropSpy.mockClear();
    html.style.setProperty('--background', '#12141a');
    html.style.setProperty('--foreground', '#FAFAFA');
    html.style.setProperty('--vscode-editor-background', '#12141a');
    html.style.setProperty('--vscode-foreground', '#FAFAFA');
    await Promise.resolve();
    await Promise.resolve();

    expect(html.getAttribute('data-apogee-scheme')).toBe('dark');
    expect(html.style.getPropertyValue('--apogee-bg-elevated').trim()).toBe(adaptive.dark.elevated);
    expect(html.style.getPropertyValue('--apogee-accent').trim()).toBe(adaptive.dark.accent);

    raf!.flushAll();
    const writesAfterDarkFlip = setPropSpy.mock.calls.length;
    expect(writesAfterDarkFlip).toBeGreaterThan(0);
    expect(writesAfterDarkFlip).toBeLessThan(120);
    for (let i = 0; i < 10; i += 1) {
      await Promise.resolve();
      raf!.flushAll();
    }
    expect(
      setPropSpy.mock.calls.length,
      'sub-panel flip to dark must settle with bounded writes and 0 infinite loop'
    ).toBe(writesAfterDarkFlip);

    // 2. Clear html.style tokens (stale html[data-theme="dark"] remains) and flip back to Light Mode via document.body.style
    setPropSpy.mockClear();
    html.style.removeProperty('--background');
    html.style.removeProperty('--foreground');
    html.style.removeProperty('--vscode-editor-background');
    html.style.removeProperty('--vscode-foreground');
    document.body.style.setProperty('--background', '#FFFFFF');
    document.body.style.setProperty('--foreground', '#0A0A0C');
    await Promise.resolve();
    await Promise.resolve();
    raf!.flushAll();

    expect(html.getAttribute('data-apogee-scheme')).toBe('light');
    expect(html.style.getPropertyValue('--apogee-bg-elevated').trim()).toBe(adaptive.light.elevated);
    expect(html.style.getPropertyValue('--apogee-accent').trim()).toBe(adaptive.light.accent);
    const writesAfterBodyStyleFlip = setPropSpy.mock.calls.length;
    expect(writesAfterBodyStyleFlip).toBeLessThan(120);
    for (let i = 0; i < 6; i += 1) {
      await Promise.resolve();
      raf!.flushAll();
    }
    expect(setPropSpy.mock.calls.length).toBe(writesAfterBodyStyleFlip);

    // 3. Clear body.style tokens and html.dataset.theme -> verify live reaction to document.body.dataset.theme dark <-> light
    document.body.style.removeProperty('--background');
    document.body.style.removeProperty('--foreground');
    delete html.dataset.theme;
    document.body.dataset.theme = 'dark';
    await Promise.resolve();
    await Promise.resolve();
    raf!.flushAll();

    expect(html.getAttribute('data-apogee-scheme')).toBe('dark');
    expect(html.style.getPropertyValue('--apogee-bg-elevated').trim()).toBe(adaptive.dark.elevated);

    document.body.dataset.theme = 'light';
    await Promise.resolve();
    await Promise.resolve();
    raf!.flushAll();

    expect(html.getAttribute('data-apogee-scheme')).toBe('light');
    expect(html.style.getPropertyValue('--apogee-bg-elevated').trim()).toBe(adaptive.light.elevated);

    // 4. Switch stage to aurora-ripple -> passthrough stays '1', scheme stays 'light', tokens follow cobalt.light
    const auroraCfg = makeDefaultConfig({
      theme: { colorScheme: { mode: 'follow-background', preset: 'cobalt' } },
      wallpaper: { source: { kind: 'aurora-ripple' } },
    });
    h.setConfig(auroraCfg);
    themeOpticsPlugin.onConfig?.(auroraCfg);
    raf!.flushAll();

    expect(html.getAttribute('data-apogee-stage-passthrough')).toBe('1');
    expect(html.getAttribute('data-apogee-scheme')).toBe('light');
    expect(html.getAttribute('data-apogee-surface-role')).toBe('sub-panel');
    expect(html.style.getPropertyValue('--apogee-accent').trim()).toBe(
      COLOR_THEME_PRESETS.cobalt.light.accent
    );

    // 5. Switch stage to solid { kind: 'none' } -> removes stage-passthrough while keeping scheme & surface-role synchronized
    const solidCfg = makeDefaultConfig({
      theme: { colorScheme: { mode: 'preset', preset: 'cobalt' } },
      wallpaper: { source: { kind: 'none' } },
    });
    h.setConfig(solidCfg);
    themeOpticsPlugin.onConfig?.(solidCfg);
    raf!.flushAll();

    expect(html.getAttribute('data-apogee-stage-passthrough')).toBeNull();
    expect(html.getAttribute('data-apogee-scheme')).toBe('light');
    expect(html.getAttribute('data-apogee-surface-role')).toBe('sub-panel');
    expect(html.style.getPropertyValue('--apogee-accent').trim()).toBe(
      COLOR_THEME_PRESETS.cobalt.light.accent
    );

    // Restore host Swarm tokens before abort to verify zero-residue teardown preserves host attributes & inline vars
    html.dataset.theme = 'dark';
    html.style.setProperty('--background', '#FFFFFF');
    html.style.setProperty('--foreground', '#0A0A0C');
    await Promise.resolve();

    ac.abort();
    raf!.flushAll();

    for (const attr of Array.from(html.attributes)) {
      expect(attr.name.startsWith('data-apogee-'), `leftover attr ${attr.name}`).toBe(false);
    }
    for (let i = 0; i < html.style.length; i += 1) {
      const propName = html.style.item(i);
      expect(propName.startsWith('--apogee-'), `leftover css var ${propName}`).toBe(false);
    }
    expect(document.getElementById(STYLE_ID)).toBeNull();
    expect(html.dataset.theme).toBe('dark');
    expect(html.style.getPropertyValue('--background').trim()).toBe('#FFFFFF');
    expect(html.style.getPropertyValue('--foreground').trim()).toBe('#0A0A0C');

    // Post-abort host token mutations must NOT re-write any Apogee attributes or vars
    html.style.setProperty('--background', '#12141a');
    document.body.dataset.theme = 'dark';
    await Promise.resolve();
    await Promise.resolve();
    raf!.flushAll();
    expect(html.getAttribute('data-apogee-scheme')).toBeNull();
    expect(html.style.getPropertyValue('--apogee-accent')).toBe('');
  });

  it('mounted sub-panel initializes synchronously in Light Mode on both aurora-ripple and solid none stages with stale data-theme="dark"', () => {
    installSchemeMatchMedia(false);
    const html = document.documentElement;

    const cases: Array<[ApogeeConfig['wallpaper']['source'], string | null]> = [
      [{ kind: 'aurora-ripple' }, '1'],
      [{ kind: 'none' }, null],
    ];
    for (const [source, expectPassthrough] of cases) {
      html.removeAttribute('style');
      html.dataset.theme = 'dark';
      html.style.setProperty('--background', '#FFFFFF');
      html.style.setProperty('--foreground', '#0A0A0C');

      const cfg = makeDefaultConfig({
        theme: { colorScheme: { mode: 'preset', preset: 'aurora' } },
        wallpaper: { source },
      });
      const h = createHarness({ config: cfg, surfaceRole: 'sub-panel' });
      activeHarnesses.push(h);
      const ac = new AbortController();
      activeControllers.push(ac);

      // Zero rAF frames — synchronous mount parity
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      expect(html.getAttribute('data-apogee-scheme')).toBe('light');
      expect(html.getAttribute('data-apogee-surface-role')).toBe('sub-panel');
      expect(html.getAttribute('data-apogee-stage-passthrough')).toBe(expectPassthrough);
      expect(html.style.getPropertyValue('--apogee-accent').trim()).toBe(
        COLOR_THEME_PRESETS.aurora.light.accent
      );

      ac.abort();
      raf!.flushAll();
      expect(html.getAttribute('data-apogee-scheme')).toBeNull();
      expect(html.dataset.theme).toBe('dark');
      expect(html.style.getPropertyValue('--background').trim()).toBe('#FFFFFF');
    }
  });

  it('mirrors data-apogee-surface-role="sub-panel" and live light <-> dark scheme onto discoverSameOriginFrames() documents and cleans up cleanly on abort()', async () => {
    installSchemeMatchMedia(false);
    document.body.className = 'theme-standalone light light-theme theme-light';
    document.documentElement.style.colorScheme = 'light';

    const subDoc = document.implementation.createHTMLDocument('swarm-mirrored-subpanel');
    subDoc.documentElement.dataset.theme = 'dark';
    subDoc.documentElement.style.setProperty('--background', '#FFFFFF');

    const adaptive = makeAdaptivePalette();
    const cfg = makeDefaultConfig({
      theme: { colorScheme: { mode: 'follow-background', preset: 'prism' } },
      wallpaper: { source: { kind: 'static-image', path: 'C:/wall.png' } },
    });
    const h = createHarness({
      config: cfg,
      surfaceRole: 'primary',
      adaptivePalette: adaptive,
      sameOriginFrames: [subDoc],
    });
    activeHarnesses.push(h);
    const ac = new AbortController();
    activeControllers.push(ac);

    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    const subHtml = subDoc.documentElement;
    expect(document.documentElement.getAttribute('data-apogee-scheme')).toBe('light');
    expect(subHtml.getAttribute('data-apogee-active')).toBe('1');
    expect(subHtml.getAttribute('data-apogee-surface-role')).toBe('sub-panel');
    expect(subHtml.getAttribute('data-apogee-scheme')).toBe('light');
    expect(subHtml.getAttribute('data-apogee-stage-passthrough')).toBe('1');
    expect(subDoc.getElementById(STYLE_ID)).not.toBeNull();
    expect(subHtml.style.getPropertyValue('--apogee-accent').trim()).toBe(adaptive.light.accent);
    // Original mirrored frame attributes/vars untouched
    expect(subHtml.dataset.theme).toBe('dark');
    expect(subHtml.style.getPropertyValue('--background').trim()).toBe('#FFFFFF');

    // Flip Primary host to Dark Mode -> mirrored frame follows live
    document.body.className = 'theme-standalone dark dark-theme theme-dark';
    document.documentElement.style.colorScheme = 'dark';
    await Promise.resolve();
    await Promise.resolve();
    raf!.flushAll();

    expect(document.documentElement.getAttribute('data-apogee-scheme')).toBe('dark');
    expect(subHtml.getAttribute('data-apogee-scheme')).toBe('dark');
    expect(subHtml.getAttribute('data-apogee-surface-role')).toBe('sub-panel');
    expect(subHtml.style.getPropertyValue('--apogee-accent').trim()).toBe(adaptive.dark.accent);

    // Flip Primary back to Light Mode -> mirrored frame follows live
    document.body.className = 'theme-standalone light light-theme theme-light';
    document.documentElement.style.colorScheme = 'light';
    await Promise.resolve();
    await Promise.resolve();
    raf!.flushAll();

    expect(subHtml.getAttribute('data-apogee-scheme')).toBe('light');
    expect(subHtml.style.getPropertyValue('--apogee-accent').trim()).toBe(adaptive.light.accent);

    // Abort Primary -> mirrored frame loses ALL Apogee attrs, vars, and <style>, preserving host state
    ac.abort();
    raf!.flushAll();

    for (const attr of Array.from(subHtml.attributes)) {
      expect(attr.name.startsWith('data-apogee-'), `mirrored leftover attr ${attr.name}`).toBe(
        false
      );
    }
    for (let i = 0; i < subHtml.style.length; i += 1) {
      const propName = subHtml.style.item(i);
      expect(propName.startsWith('--apogee-'), `mirrored leftover css var ${propName}`).toBe(false);
    }
    expect(subDoc.getElementById(STYLE_ID)).toBeNull();
    expect(subHtml.dataset.theme).toBe('dark');
    expect(subHtml.style.getPropertyValue('--background').trim()).toBe('#FFFFFF');
  });
});

describe('Issues #2, #3, #4, #5: Swarm/Sidebar Sticky Clip, Row Fades, Dividers & Continuous Region A Collapse (adversarial)', () => {
  const activeControllers: AbortController[] = [];
  const activeHarnesses: Array<ReturnType<typeof createHarness>> = [];
  let raf: RafController | null = null;

  async function flushMicrotasks(rounds = 6): Promise<void> {
    for (let i = 0; i < rounds; i += 1) {
      await Promise.resolve();
    }
  }

  function extractRuleBlocks(css: string): Array<{ selector: string; body: string }> {
    const out: Array<{ selector: string; body: string }> = [];
    let i = 0;
    while (i < css.length) {
      const open = css.indexOf('{', i);
      if (open < 0) break;
      const selector = css.slice(i, open).trim();
      let depth = 1;
      let j = open + 1;
      while (j < css.length && depth > 0) {
        if (css[j] === '{') depth += 1;
        else if (css[j] === '}') depth -= 1;
        j += 1;
      }
      const body = css.slice(open + 1, j - 1).trim();
      if (selector && !selector.startsWith('@')) {
        out.push({ selector, body });
      }
      i = j;
    }
    return out;
  }

  function splitSelectorList(selectorList: string): string[] {
    const parts: string[] = [];
    let depthParen = 0;
    let depthBracket = 0;
    let start = 0;
    for (let i = 0; i < selectorList.length; i += 1) {
      const ch = selectorList[i];
      if (ch === '(') depthParen += 1;
      else if (ch === ')') depthParen = Math.max(0, depthParen - 1);
      else if (ch === '[') depthBracket += 1;
      else if (ch === ']') depthBracket = Math.max(0, depthBracket - 1);
      else if (ch === ',' && depthParen === 0 && depthBracket === 0) {
        parts.push(selectorList.slice(start, i).trim());
        start = i + 1;
      }
    }
    const tail = selectorList.slice(start).trim();
    if (tail) parts.push(tail);
    return parts;
  }

  function installLocalResizeObserver() {
    const origRO = globalThis.ResizeObserver;
    const origWinRO = window.ResizeObserver;
    const instances = new Set<LocalMockRO>();

    class LocalMockRO implements ResizeObserver {
      readonly cb: ResizeObserverCallback;
      readonly observed = new Set<Element>();

      constructor(cb: ResizeObserverCallback) {
        this.cb = cb;
        instances.add(this);
      }
      observe(target: Element): void {
        this.observed.add(target);
      }
      unobserve(target: Element): void {
        this.observed.delete(target);
      }
      disconnect(): void {
        this.observed.clear();
        instances.delete(this);
      }
    }

    globalThis.ResizeObserver = LocalMockRO as unknown as typeof ResizeObserver;
    (window as unknown as Record<string, unknown>).ResizeObserver = LocalMockRO;

    return {
      trigger(el: Element, width?: number, height?: number): void {
        const rect = el.getBoundingClientRect();
        const w = width ?? rect.width;
        const h = height ?? rect.height;
        const entry = {
          target: el,
          borderBoxSize: [{ inlineSize: w, blockSize: h }],
          contentBoxSize: [{ inlineSize: w, blockSize: h }],
          contentRect: {
            x: 0,
            y: 0,
            top: 0,
            left: 0,
            width: w,
            height: h,
            right: w,
            bottom: h,
            toJSON: () => ({}),
          },
        } as unknown as ResizeObserverEntry;
        for (const inst of Array.from(instances)) {
          if (inst.observed.has(el)) {
            inst.cb([entry], inst as unknown as ResizeObserver);
          }
        }
      },
      restore(): void {
        instances.clear();
        globalThis.ResizeObserver = origRO;
        (window as unknown as Record<string, unknown>).ResizeObserver = origWinRO;
      },
    };
  }

  function installLocalSvgCanvasMock() {
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
    let encodeCount = 0;

    HTMLCanvasElement.prototype.getContext = vi.fn(function (
      this: HTMLCanvasElement,
      type: string
    ) {
      if (type === '2d') {
        const makeGrad = () => ({ addColorStop: vi.fn() });
        return {
          canvas: this,
          globalAlpha: 1,
          globalCompositeOperation: 'source-over',
          fillStyle: '',
          save: vi.fn(),
          restore: vi.fn(),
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
      }
      return null;
    }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

    HTMLCanvasElement.prototype.toDataURL = vi.fn(() => {
      encodeCount += 1;
      return `data:image/png;base64,${btoa(`region-a-collapse-${encodeCount}`)}`;
    }) as unknown as typeof HTMLCanvasElement.prototype.toDataURL;

    return {
      getEncodeCount: () => encodeCount,
      restore(): void {
        HTMLCanvasElement.prototype.getContext = origGetContext;
        HTMLCanvasElement.prototype.toDataURL = origToDataURL;
      },
    };
  }

  function setBoxMetrics(el: HTMLElement, height: number, width = 800): void {
    Object.defineProperty(el, 'offsetHeight', { configurable: true, get: () => height });
    Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => height });
    mockRect(el, { top: 0, left: 0, width, height });
  }

  function mountSwarmBoardDom(opts?: {
    mainPaddingTop?: string;
    mainPaddingBottom?: string;
    headerHeight?: number;
    toolbarHeight?: number;
    includeHeader?: boolean;
    includeToolbar?: boolean;
    headerTag?: 'header' | 'div';
    paneHeights?: Partial<Record<'overview' | 'members' | 'graph' | 'raw' | 'feed', number>>;
  }) {
    const board = document.createElement('div');
    board.id = 'board';

    let headerEl: HTMLElement | null = null;
    if (opts?.includeHeader !== false) {
      headerEl = document.createElement(opts?.headerTag ?? 'header');
      if (opts?.headerTag === 'div') headerEl.className = 'header';
      setBoxMetrics(headerEl, opts?.headerHeight ?? 56, 1200);
      board.appendChild(headerEl);
    }

    const main = document.createElement('main');
    main.className = 'main';
    main.style.paddingTop = opts?.mainPaddingTop ?? '14px';
    if (opts?.mainPaddingBottom !== undefined) {
      main.style.paddingBottom = opts.mainPaddingBottom;
    }

    const tabOverview = document.createElement('section');
    tabOverview.id = 'tab-overview';
    const tabMembers = document.createElement('section');
    tabMembers.id = 'tab-members';
    const tabGraph = document.createElement('section');
    tabGraph.id = 'tab-graph';
    const tabRaw = document.createElement('section');
    tabRaw.id = 'tab-raw';
    const tabFeed = document.createElement('section');
    tabFeed.id = 'tab-feed';

    let toolbar: HTMLDivElement | null = null;
    if (opts?.includeToolbar !== false) {
      toolbar = document.createElement('div');
      toolbar.className = 'toolbar';
      setBoxMetrics(toolbar, opts?.toolbarHeight ?? 44, 800);
      tabFeed.appendChild(toolbar);
    }

    const feed = document.createElement('div');
    feed.id = 'feed';
    const jumpLatest = document.createElement('button');
    jumpLatest.id = 'jump-latest';
    jumpLatest.textContent = 'Jump';

    setBoxMetrics(tabOverview, opts?.paneHeights?.overview ?? 1500);
    setBoxMetrics(tabMembers, opts?.paneHeights?.members ?? 1500);
    setBoxMetrics(tabGraph, opts?.paneHeights?.graph ?? 1500);
    setBoxMetrics(tabRaw, opts?.paneHeights?.raw ?? 200);
    setBoxMetrics(feed, opts?.paneHeights?.feed ?? 1400);

    tabFeed.append(feed, jumpLatest);
    main.append(tabOverview, tabMembers, tabGraph, tabRaw, tabFeed);
    board.appendChild(main);
    document.body.appendChild(board);

    return {
      board,
      headerEl,
      main,
      toolbar,
      tabOverview,
      tabMembers,
      tabGraph,
      tabRaw,
      tabFeed,
      feed,
      jumpLatest,
    };
  }

  interface MockWaapiAnimRecord {
    el: HTMLElement;
    keyframes: Keyframe[];
    options: unknown;
    setKeyframes: ReturnType<typeof vi.fn>;
    cancel: ReturnType<typeof vi.fn>;
    cancelled: boolean;
  }

  function installScrollTimelineMock() {
    const origAnimate = HTMLElement.prototype.animate;
    const origWinScrollTimeline = (window as unknown as Record<string, unknown>).ScrollTimeline;
    const timelineCtorCalls: Array<{ source: Element; axis?: string }> = [];

    class MockScrollTimeline {
      readonly source: Element;
      readonly axis?: string;
      constructor(opts: { source: Element; axis?: string }) {
        this.source = opts.source;
        this.axis = opts.axis;
        timelineCtorCalls.push(opts);
      }
    }

    vi.stubGlobal('ScrollTimeline', MockScrollTimeline);
    (window as unknown as Record<string, unknown>).ScrollTimeline = MockScrollTimeline;

    const createdAnims: MockWaapiAnimRecord[] = [];
    HTMLElement.prototype.animate = vi.fn(function (
      this: HTMLElement,
      keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
      options?: number | KeyframeAnimationOptions
    ) {
      const rec: MockWaapiAnimRecord = {
        el: this,
        keyframes: Array.isArray(keyframes) ? [...keyframes] : [],
        options,
        setKeyframes: vi.fn((next: Keyframe[]) => {
          rec.keyframes = [...next];
        }),
        cancel: vi.fn(() => {
          rec.cancelled = true;
        }),
        cancelled: false,
      };
      createdAnims.push(rec);
      return {
        effect: { setKeyframes: rec.setKeyframes },
        cancel: rec.cancel,
      } as unknown as Animation;
    }) as unknown as typeof HTMLElement.prototype.animate;

    return {
      MockScrollTimeline,
      timelineCtorCalls,
      createdAnims,
      latestAnimFor(el: HTMLElement): MockWaapiAnimRecord | undefined {
        for (let i = createdAnims.length - 1; i >= 0; i -= 1) {
          if (createdAnims[i]!.el === el) return createdAnims[i];
        }
        return undefined;
      },
      activeAnimsFor(el: HTMLElement): MockWaapiAnimRecord[] {
        return createdAnims.filter((a) => a.el === el && !a.cancelled);
      },
      restore(): void {
        HTMLElement.prototype.animate = origAnimate;
        if (origWinScrollTimeline === undefined) {
          delete (window as unknown as Record<string, unknown>).ScrollTimeline;
        } else {
          (window as unknown as Record<string, unknown>).ScrollTimeline = origWinScrollTimeline;
        }
      },
    };
  }

  function installScrollerMetrics(getScrollHeight: () => number, getClientHeight?: () => number) {
    const origScrollingElDesc = Object.getOwnPropertyDescriptor(document, 'scrollingElement');
    const origScrollHeightDesc = Object.getOwnPropertyDescriptor(
      document.documentElement,
      'scrollHeight'
    );
    const origClientHeightDesc = Object.getOwnPropertyDescriptor(
      document.documentElement,
      'clientHeight'
    );

    Object.defineProperty(document, 'scrollingElement', {
      configurable: true,
      get: () => document.documentElement,
    });
    Object.defineProperty(document.documentElement, 'scrollHeight', {
      configurable: true,
      get: getScrollHeight,
    });
    if (getClientHeight) {
      Object.defineProperty(document.documentElement, 'clientHeight', {
        configurable: true,
        get: getClientHeight,
      });
    }

    return {
      restore(): void {
        if (origScrollingElDesc) Object.defineProperty(document, 'scrollingElement', origScrollingElDesc);
        else delete (document as unknown as Record<string, unknown>).scrollingElement;
        if (origScrollHeightDesc) {
          Object.defineProperty(document.documentElement, 'scrollHeight', origScrollHeightDesc);
        } else {
          delete (document.documentElement as unknown as Record<string, unknown>).scrollHeight;
        }
        if (origClientHeightDesc) {
          Object.defineProperty(document.documentElement, 'clientHeight', origClientHeightDesc);
        } else {
          delete (document.documentElement as unknown as Record<string, unknown>).clientHeight;
        }
      },
    };
  }

  function getClipWrappers(el: HTMLElement): {
    viewport: HTMLElement | null;
    track: HTMLElement | null;
  } {
    const p = el.parentElement;
    if (!p || p.getAttribute('data-apogee-swarm-clip-viewport') !== '1') {
      return { viewport: null, track: null };
    }
    const gp = p.parentElement;
    if (!gp || gp.getAttribute('data-apogee-swarm-clip-track') !== '1') {
      return { viewport: p, track: null };
    }
    return { viewport: p, track: gp };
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

  it('Issues #2, #3, #4 CSS invariants (raw & LightningCSS-minified theme.css): zero forbidden host selectors/keyframes/@property, sticky clear, kbd:not(.font-sans), row fades, and 0.5px dividers without --card-edge: transparent', () => {
    const rawNoComments = stripCssComments(REAL_THEME_CSS);
    const minified = new TextDecoder().decode(
      lightningTransform({
        filename: 'theme.css',
        code: Buffer.from(REAL_THEME_CSS, 'utf8'),
        minify: true,
      }).code
    );

    for (const [label, css] of [
      ['raw', rawNoComments],
      ['minified', minified],
    ] as const) {
      // Global hard boundaries
      expect(css, `${label}: zero @keyframes`).not.toMatch(/@keyframes\b/i);
      expect(css, `${label}: zero @property`).not.toMatch(/@property\b/i);
      expect(css, `${label}: zero data-testid=`).not.toMatch(/data-testid\s*=/i);
      expect(css, `${label}: zero .agy-`).not.toMatch(/(?:^|[^\w-])\.agy-/);
      expect(css, `${label}: zero raw data-sidebar-modifier-held`).not.toContain(
        'data-sidebar-modifier-held'
      );

      const rules = extractRuleBlocks(css);

      // Issue #2: sticky sidebar header clear -> position: static !important when stage-active
      const stickyClearRule = rules.find(
        (r) =>
          /data-apogee-stage-active\s*=\s*['"]?1['"]?/i.test(r.selector) &&
          /data-apogee-sidebar-sticky-clear\s*=\s*['"]?1['"]?/i.test(r.selector) &&
          /(?:^|;)\s*position\s*:\s*static\s*!important\b/i.test(r.body)
      );
      expect(stickyClearRule, `${label}: sticky sidebar clear rule`).toBeDefined();

      // Issue #3: monospace font rule targets code/pre/kbd/samp with :not(.font-sans)
      const monoRule = rules.find(
        (r) =>
          /font-family\s*:\s*var\(\s*--apogee-font-mono\s*\)/i.test(r.body) &&
          /kbd:not\(\.font-sans\)/i.test(r.selector)
      );
      expect(monoRule, `${label}: monospace :not(.font-sans) rule`).toBeDefined();
      const monoSelectors = splitSelectorList(monoRule!.selector);
      for (const tag of ['code', 'pre', 'kbd', 'samp']) {
        expect(
          monoSelectors.some((s) => new RegExp(`\\b${tag}:not\\(\\.font-sans\\)`, 'i').test(s)),
          `${label}: mono rule must include ${tag}:not(.font-sans)`
        ).toBe(true);
      }

      // Live DOM selector check against the exact extracted monospace selector!
      document.documentElement.setAttribute('data-apogee-active', '1');
      const kbdSans = document.createElement('kbd');
      kbdSans.className = 'font-sans';
      const kbdPlain = document.createElement('kbd');
      const codePlain = document.createElement('code');
      const codeSans = document.createElement('code');
      codeSans.className = 'font-sans';
      const prePlain = document.createElement('pre');
      const sampPlain = document.createElement('samp');
      document.body.append(kbdSans, kbdPlain, codePlain, codeSans, prePlain, sampPlain);

      expect(kbdSans.matches(monoRule!.selector), `${label}: <kbd class="font-sans"> MUST NOT match`).toBe(false);
      expect(codeSans.matches(monoRule!.selector), `${label}: <code class="font-sans"> MUST NOT match`).toBe(false);
      expect(kbdPlain.matches(monoRule!.selector), `${label}: plain <kbd> MUST match`).toBe(true);
      expect(codePlain.matches(monoRule!.selector), `${label}: plain <code> MUST match`).toBe(true);
      expect(prePlain.matches(monoRule!.selector), `${label}: plain <pre> MUST match`).toBe(true);
      expect(sampPlain.matches(monoRule!.selector), `${label}: plain <samp> MUST match`).toBe(true);
      document.body.replaceChildren();
      document.documentElement.removeAttribute('data-apogee-active');

      // Issue #3: hover/focus fade, modifier-held shortcut fade, and rows #10+ guard
      const hoverFadeRule = rules.find(
        (r) =>
          /data-apogee-row-mask-host\s*=\s*['"]?1['"]?/i.test(r.selector) &&
          /data-apogee-row-has-hover-fade\s*=\s*['"]?1['"]?/i.test(r.selector) &&
          /data-apogee-row-title\s*=\s*['"]?1['"]?/i.test(r.selector) &&
          /:hover/i.test(r.selector) &&
          /mask-image\s*:/i.test(r.body) &&
          /--apogee-row-hover-fade-end/.test(r.body)
      );
      expect(hoverFadeRule, `${label}: hover fade mask rule`).toBeDefined();

      const shortcutFadeRule = rules.find(
        (r) =>
          /data-apogee-sidebar-modifier-held\s*=\s*['"]?1['"]?/i.test(r.selector) &&
          /data-apogee-row-mask-host\s*=\s*['"]?1['"]?/i.test(r.selector) &&
          /data-apogee-row-has-shortcut\s*=\s*['"]?1['"]?/i.test(r.selector) &&
          /data-apogee-row-title\s*=\s*['"]?1['"]?/i.test(r.selector) &&
          /mask-image\s*:/i.test(r.body) &&
          /--apogee-row-shortcut-fade-end/.test(r.body)
      );
      expect(shortcutFadeRule, `${label}: modifier-held shortcut fade rule`).toBeDefined();

      const rows10PlusGuardRule = rules.find(
        (r) =>
          /data-apogee-sidebar-modifier-held\s*=\s*['"]?1['"]?/i.test(r.selector) &&
          /\[data-apogee-row-mask-host\s*=\s*['"]?1['"]?\]:not\(\[data-apogee-row-has-shortcut\s*=\s*['"]?1['"]?\]\)/i.test(
            r.selector
          ) &&
          /data-apogee-row-title\s*=\s*['"]?1['"]?/i.test(r.selector) &&
          /(?:^|;)\s*mask-image\s*:\s*none\b/i.test(r.body)
      );
      expect(rows10PlusGuardRule, `${label}: rows #10+ no-shortcut mask-image: none guard`).toBeDefined();

      // Issue #4: Region B shell/body MUST NOT zero/transparentize --card-edge
      for (const r of rules) {
        if (/data-apogee-region-b-(?:shell|body)/i.test(r.selector)) {
          expect(
            r.body,
            `${label}: Region B rule must NOT set --card-edge: transparent (${r.selector})`
          ).not.toMatch(/--card-edge\s*:\s*transparent/i);
        }
      }

      // Issue #4: side-panel 0.5px divider (Dark & Light) uses background: transparent !important + inset 0.5px 0 0 var(--card-edge, ...)
      const sideDividerDark = rules.find(
        (r) =>
          /data-apogee-region-b-body\s*=\s*['"]?1['"]?\]\[data-apogee-side-panel-divider\s*=\s*['"]?1['"]?\]::?after/i.test(
            r.selector
          ) &&
          !/data-apogee-scheme\s*=\s*['"]?light['"]?/i.test(r.selector) &&
          /background\s*:\s*(?:transparent|none|0\s+0)\s*!important/i.test(r.body) &&
          /box-shadow\s*:\s*inset\s+(?:0?\.5px)\s+0\s+0\s+var\(\s*--card-edge\s*,/i.test(r.body)
      );
      expect(sideDividerDark, `${label}: dark side-panel 0.5px divider`).toBeDefined();

      const sideDividerLight = rules.find(
        (r) =>
          /data-apogee-scheme\s*=\s*['"]?light['"]?/i.test(r.selector) &&
          /data-apogee-region-b-body\s*=\s*['"]?1['"]?\]\[data-apogee-side-panel-divider\s*=\s*['"]?1['"]?\]::?after/i.test(
            r.selector
          ) &&
          /background\s*:\s*(?:transparent|none|0\s+0)\s*!important/i.test(r.body) &&
          /box-shadow\s*:\s*inset\s+(?:0?\.5px)\s+0\s+0\s+var\(\s*--card-edge\s*,/i.test(r.body)
      );
      expect(sideDividerLight, `${label}: light side-panel 0.5px divider`).toBeDefined();

      // Issue #4: split-panes bottom-terminal top-only 0.5px divider (Dark & Light)
      const termDividerDark = rules.find(
        (r) =>
          /data-apogee-region-b-body\s*=\s*['"]?1['"]?\]\[data-apogee-terminal-top-divider\s*=\s*['"]?1['"]?\]::?after/i.test(
            r.selector
          ) &&
          !/data-apogee-scheme\s*=\s*['"]?light['"]?/i.test(r.selector) &&
          /border\s*:\s*(?:none|0)\s*!important/i.test(r.body) &&
          /background\s*:\s*(?:transparent|none|0\s+0)\s*!important/i.test(r.body) &&
          /box-shadow\s*:\s*inset\s+0\s+(?:0?\.5px)\s+0\s+0\s+var\(\s*--card-edge\s*,/i.test(r.body)
      );
      expect(termDividerDark, `${label}: dark terminal top-only 0.5px divider`).toBeDefined();

      const termDividerLight = rules.find(
        (r) =>
          /data-apogee-scheme\s*=\s*['"]?light['"]?/i.test(r.selector) &&
          /data-apogee-region-b-body\s*=\s*['"]?1['"]?\]\[data-apogee-terminal-top-divider\s*=\s*['"]?1['"]?\]::?after/i.test(
            r.selector
          ) &&
          /box-shadow\s*:\s*inset\s+0\s+(?:0?\.5px)\s+0\s+0\s+var\(\s*--card-edge\s*,/i.test(r.body)
      );
      expect(termDividerLight, `${label}: light terminal top-only 0.5px divider`).toBeDefined();
    }
  });

  it('Issue #2 Swarm sub-panel CSS invariants (raw & LightningCSS-minified): overflow-x: clip !important on :root/body/swarm-board, sticky-viewport track & viewport rules, strict scoping, and zero forbidden selectors/at-rules', () => {
    const rawNoComments = stripCssComments(REAL_THEME_CSS);
    const minified = new TextDecoder().decode(
      lightningTransform({
        filename: 'theme.css',
        code: Buffer.from(REAL_THEME_CSS, 'utf8'),
        minify: true,
      }).code
    );

    const swarmBoard = document.createElement('div');
    swarmBoard.setAttribute('data-apogee-surface', 'swarm-board');
    const track = document.createElement('div');
    track.setAttribute('data-apogee-swarm-clip-track', '1');
    const viewport = document.createElement('div');
    viewport.setAttribute('data-apogee-swarm-clip-viewport', '1');
    track.appendChild(viewport);
    swarmBoard.appendChild(track);
    document.body.appendChild(swarmBoard);

    try {
      for (const [label, css] of [
        ['raw', rawNoComments],
        ['minified', minified],
      ] as const) {
        // Global hard boundaries
        expect(css, `${label}: zero @keyframes`).not.toMatch(/@keyframes\b/i);
        expect(css, `${label}: zero @property`).not.toMatch(/@property\b/i);
        expect(css, `${label}: zero data-testid=`).not.toMatch(/data-testid\s*=/i);
        expect(css, `${label}: zero .agy-`).not.toMatch(/(?:^|[^\w-])\.agy-/);
        expect(css, `${label}: zero raw #board selector`).not.toMatch(/#board\b/i);
        expect(css, `${label}: zero raw .toolbar selector`).not.toMatch(/(?:^|[^\w-])\.toolbar\b/i);

        const rules = extractRuleBlocks(css);
        const overflowClipRules = rules.filter((r) =>
          /(?:^|;)\s*overflow-x\s*:\s*clip\s*!important\b/i.test(r.body)
        );
        const trackRules = rules.filter(
          (r) =>
            /(?:^|;)\s*position\s*:\s*relative\s*!important\b/i.test(r.body) &&
            /(?:^|;)\s*box-sizing\s*:\s*content-box\s*!important\b/i.test(r.body)
        );
        const viewportRules = rules.filter(
          (r) =>
            /(?:^|;)\s*position\s*:\s*sticky\s*!important\b/i.test(r.body) &&
            /(?:^|;)\s*overflow\s*:\s*clip\s*!important\b/i.test(r.body) &&
            /(?:^|;)\s*margin-inline\s*:\s*-16px\s*!important\b/i.test(r.body) &&
            /(?:^|;)\s*padding-inline\s*:\s*16px\s*!important\b/i.test(r.body) &&
            /(?:^|;)\s*box-sizing\s*:\s*border-box\s*!important\b/i.test(r.body)
        );

        const ruleMatchesEl = (rule: { selector: string }, target: Element): boolean =>
          Array.from(document.querySelectorAll(rule.selector)).includes(target);

        // Positive live DOM matching ONLY when active + sub-panel + stage-passthrough
        document.documentElement.setAttribute('data-apogee-active', '1');
        document.documentElement.setAttribute('data-apogee-surface-role', 'sub-panel');
        document.documentElement.setAttribute('data-apogee-stage-passthrough', '1');

        for (const [elLabel, el] of [
          [':root', document.documentElement],
          ['body', document.body],
          ['[data-apogee-surface="swarm-board"]', swarmBoard],
        ] as const) {
          expect(
            overflowClipRules.some((r) => ruleMatchesEl(r, el)),
            `${label}: ${elLabel} must match overflow-x: clip !important`
          ).toBe(true);
          // Must NEVER use overflow-x: hidden (breaks position: sticky!)
          const hiddenRules = rules.filter(
            (r) =>
              ruleMatchesEl(r, el) &&
              /(?:^|;)\s*overflow(?:-x)?\s*:\s*hidden\b/i.test(r.body)
          );
          expect(hiddenRules, `${label}: ${elLabel} must NOT set overflow/overflow-x: hidden`).toHaveLength(0);
        }

        expect(
          trackRules.some((r) => ruleMatchesEl(r, track)),
          `${label}: [data-apogee-swarm-clip-track="1"] must match position: relative !important + box-sizing: content-box !important`
        ).toBe(true);
        expect(
          viewportRules.some((r) => ruleMatchesEl(r, viewport)),
          `${label}: [data-apogee-swarm-clip-viewport="1"] must match sticky/clip/margin-inline/padding-inline/border-box !important`
        ).toBe(true);

        // Negative scoping checks: missing stage-passthrough OR primary surface-role MUST NOT match!
        document.documentElement.removeAttribute('data-apogee-stage-passthrough');
        expect(overflowClipRules.some((r) => ruleMatchesEl(r, document.documentElement)), `${label}: no :root overflow-x clip without passthrough`).toBe(false);
        expect(overflowClipRules.some((r) => ruleMatchesEl(r, document.body)), `${label}: no body overflow-x clip without passthrough`).toBe(false);
        expect(overflowClipRules.some((r) => ruleMatchesEl(r, swarmBoard)), `${label}: no swarm-board overflow-x clip without passthrough`).toBe(false);
        expect(trackRules.some((r) => ruleMatchesEl(r, track)), `${label}: no track rule without passthrough`).toBe(false);
        expect(viewportRules.some((r) => ruleMatchesEl(r, viewport)), `${label}: no viewport rule without passthrough`).toBe(false);

        document.documentElement.setAttribute('data-apogee-stage-passthrough', '1');
        document.documentElement.setAttribute('data-apogee-surface-role', 'primary');
        expect(overflowClipRules.some((r) => ruleMatchesEl(r, swarmBoard)), `${label}: no overflow-x clip on primary`).toBe(false);
        expect(trackRules.some((r) => ruleMatchesEl(r, track)), `${label}: no track rule on primary`).toBe(false);
        expect(viewportRules.some((r) => ruleMatchesEl(r, viewport)), `${label}: no viewport rule on primary`).toBe(false);
      }
    } finally {
      document.documentElement.removeAttribute('data-apogee-active');
      document.documentElement.removeAttribute('data-apogee-surface-role');
      document.documentElement.removeAttribute('data-apogee-stage-passthrough');
    }
  });

  it('Issue #2 (sub-panel GPU sticky-viewport scissor + WAAPI ScrollTimeline transform path): wraps non-owned track/viewport, sizes accurately, attaches piecewise-linear transform keyframes, updates in-place on resize, handles maxScroll<=gap and maxScroll<=0, ignores #jump-latest, avoids MO loops, and tears down losslessly on stage none/abort', async () => {
    const ro = installLocalResizeObserver();
    const waapi = installScrollTimelineMock();
    let currentScrollHeight = 1600;
    const scroller = installScrollerMetrics(() => currentScrollHeight);

    try {
      const dom = mountSwarmBoardDom({
        mainPaddingTop: '14px',
        mainPaddingBottom: '32px',
        headerHeight: 56,
        toolbarHeight: 44,
        paneHeights: {
          overview: 1500,
          members: 1500,
          graph: 1500,
          raw: 200, // short pane: contentH + padBottom (232) < clientH - clipTop (544)
          feed: 1400,
        },
      });
      setViewportSize(1200, 600);

      const cfg = makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } });
      const h = trackHarness({ config: cfg, surfaceRole: 'sub-panel' });
      const collectSpy = vi.spyOn(h.host, 'collectSwarmStickyClipTargets');
      const ac = trackAc();

      themeOpticsPlugin.mount(h.ctx, ac.signal);
      await flushMicrotasks(10);

      expect(document.documentElement.getAttribute('data-apogee-stage-passthrough')).toBe('1');
      expect(waapi.timelineCtorCalls).toHaveLength(1);
      expect(waapi.timelineCtorCalls[0]).toEqual({ source: document.documentElement, axis: 'block' });

      // All 5 visible targets wrapped once in non-owned Track > Viewport
      const allClipTargets = [dom.tabOverview, dom.tabMembers, dom.tabGraph, dom.tabRaw, dom.feed];
      for (const target of allClipTargets) {
        const { track, viewport } = getClipWrappers(target);
        expect(track, `${target.id} track wrapper`).not.toBeNull();
        expect(viewport, `${target.id} viewport wrapper`).not.toBeNull();
        expect(track!.getAttribute('data-apogee-owned')).toBeNull();
        expect(viewport!.getAttribute('data-apogee-owned')).toBeNull();
      }
      // Wrapped targets MUST remain visible to HostAdapter on subsequent scans
      const rescanned = h.host.collectSwarmStickyClipTargets();
      expect(rescanned.headerClipTargets).toEqual([dom.tabOverview, dom.tabMembers, dom.tabGraph, dom.tabRaw]);
      expect(rescanned.toolbarClipTargets).toEqual([dom.feed]);
      expect(rescanned.headerEl).toBe(dom.headerEl);

      // Exact Track / Viewport geometry sizing (clientH=600, headerH=56, toolbarH=44, padBottom=32)
      for (const tallPane of [dom.tabOverview, dom.tabMembers, dom.tabGraph]) {
        const { track, viewport } = getClipWrappers(tallPane);
        expect(viewport!.style.top).toBe('56px');
        expect(track!.style.height).toBe('1532px');
        expect(track!.style.marginBottom).toBe('-32px');
        expect(viewport!.style.height).toBe('544px'); // min(1532, 600 - 56)
      }
      {
        const { track, viewport } = getClipWrappers(dom.tabRaw);
        expect(viewport!.style.top).toBe('56px');
        expect(track!.style.height).toBe('232px');
        expect(track!.style.marginBottom).toBe('-32px');
        expect(viewport!.style.height).toBe('232px'); // min(232, 544) = 232
      }
      {
        const { track, viewport } = getClipWrappers(dom.feed);
        expect(viewport!.style.top).toBe('100px'); // 56 + 44
        expect(track!.style.height).toBe('1432px');
        expect(track!.style.marginBottom).toBe('-32px');
        expect(viewport!.style.height).toBe('500px'); // min(1432, 600 - 100)
      }

      // 4 header panes + 1 #feed = 5 WAAPI ScrollTimeline transform animations (maxScroll = 1600 - 600 = 1000, gap = 14)
      expect(waapi.createdAnims).toHaveLength(5);
      const byEl = new Map(waapi.createdAnims.map((a) => [a.el, a]));
      for (const pane of [dom.tabOverview, dom.tabMembers, dom.tabGraph, dom.tabRaw]) {
        expect(pane.getAttribute('data-apogee-swarm-clip')).toBe('header');
        expect(pane.style.willChange).toBe('transform');
        expect(pane.style.transform).toBe('');
        expect(pane.style.clipPath).toBe('');
        const anim = byEl.get(pane)!;
        expect(anim).toBeDefined();
        expect(anim.keyframes).toEqual([
          { offset: 0, transform: 'translate3d(0, 0px, 0)' },
          { offset: 0.014, transform: 'translate3d(0, 0px, 0)' },
          { offset: 1, transform: 'translate3d(0, -986px, 0)' },
        ]);
        expect(anim.options).toEqual({ timeline: expect.any(waapi.MockScrollTimeline), fill: 'both' });
      }
      expect(dom.feed.getAttribute('data-apogee-swarm-clip')).toBe('toolbar');
      expect(dom.feed.style.willChange).toBe('transform');
      expect(dom.feed.style.transform).toBe('');
      expect(dom.feed.style.clipPath).toBe('');
      expect(byEl.get(dom.feed)!.keyframes).toEqual([
        { offset: 0, transform: 'translate3d(0, 0px, 0)' },
        { offset: 1, transform: 'translate3d(0, -1000px, 0)' },
      ]);

      // #tab-feed, main.main, and #jump-latest MUST NEVER be wrapped or animated
      for (const untouched of [dom.tabFeed, dom.main, dom.jumpLatest]) {
        expect(getClipWrappers(untouched).viewport).toBeNull();
        expect(byEl.has(untouched)).toBe(false);
        expect(untouched.getAttribute('data-apogee-swarm-clip')).toBeNull();
        expect(untouched.style.willChange).toBe('');
        expect(untouched.style.transform).toBe('');
        expect(untouched.style.clipPath).toBe('');
      }

      // Zero infinite sub-panel MutationObserver loop after initial mount
      const callsAfterMount = collectSpy.mock.calls.length;
      await flushMicrotasks(10);
      expect(collectSpy.mock.calls.length).toBe(callsAfterMount);

      // Resize / maxScroll growth (1600 -> 2000 => maxScroll = 1400) updates Track/Viewport + keyframes in-place!
      currentScrollHeight = 2000;
      setBoxMetrics(dom.feed, 1800);
      ro.trigger(dom.feed, 800, 1800);
      raf!.flushAll();
      await flushMicrotasks(6);

      expect(waapi.createdAnims).toHaveLength(5); // No redundant animate() re-creation
      expect(getClipWrappers(dom.feed).track!.style.height).toBe('1832px');
      expect(byEl.get(dom.tabOverview)!.setKeyframes).toHaveBeenCalledWith([
        { offset: 0, transform: 'translate3d(0, 0px, 0)' },
        { offset: 0.01, transform: 'translate3d(0, 0px, 0)' },
        { offset: 1, transform: 'translate3d(0, -1386px, 0)' },
      ]);
      expect(byEl.get(dom.feed)!.setKeyframes).toHaveBeenCalledWith([
        { offset: 0, transform: 'translate3d(0, 0px, 0)' },
        { offset: 1, transform: 'translate3d(0, -1400px, 0)' },
      ]);

      // Boundary 0 < maxScroll <= gap (scrollHeight = 614 => maxScroll = 14 === gap):
      // Header panes MUST cancel & clear willChange/transform while #feed (gap=0) STAYS animated!
      currentScrollHeight = 614;
      ro.trigger(document.body, 1200, 614);
      raf!.flushAll();
      await flushMicrotasks(6);
      for (const pane of [dom.tabOverview, dom.tabMembers, dom.tabGraph, dom.tabRaw]) {
        expect(byEl.get(pane)!.cancelled).toBe(true);
        expect(pane.style.willChange).toBe('');
        expect(pane.style.transform).toBe('');
      }
      expect(byEl.get(dom.feed)!.cancelled).toBe(false);
      expect(dom.feed.style.willChange).toBe('transform');
      expect(byEl.get(dom.feed)!.keyframes).toEqual([
        { offset: 0, transform: 'translate3d(0, 0px, 0)' },
        { offset: 1, transform: 'translate3d(0, -14px, 0)' },
      ]);

      // maxScroll <= 0 -> cancels remaining animations (#feed too) and clears will-change/transform
      currentScrollHeight = 500;
      ro.trigger(document.body, 1200, 500);
      raf!.flushAll();
      await flushMicrotasks(6);
      for (const rec of waapi.createdAnims) {
        expect(rec.cancel).toHaveBeenCalled();
        expect(rec.el.style.willChange).toBe('');
        expect(rec.el.style.transform).toBe('');
        expect(rec.el.style.clipPath).toBe('');
      }

      // Restore scrollable height -> re-creates animations cleanly WITHOUT double-wrapping
      currentScrollHeight = 1600;
      ro.trigger(document.body, 1200, 1600);
      raf!.flushAll();
      await flushMicrotasks(6);
      expect(waapi.createdAnims).toHaveLength(10);
      expect(document.querySelectorAll('[data-apogee-swarm-clip-track]')).toHaveLength(5);
      expect(document.querySelectorAll('[data-apogee-swarm-clip-viewport]')).toHaveLength(5);
      const activeBatch = waapi.createdAnims.slice(5);
      expect(activeBatch.every((r) => !r.cancelled)).toBe(true);

      // Stage -> none cancels all animations, unwraps all targets, removes all wrappers, & strips attrs/styles
      const noneCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } });
      h.setConfig(noneCfg);
      themeOpticsPlugin.onConfig?.(noneCfg);
      await flushMicrotasks(6);
      expect(activeBatch.every((r) => r.cancelled)).toBe(true);
      expect(document.querySelectorAll('[data-apogee-swarm-clip-track]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-swarm-clip-viewport]')).toHaveLength(0);
      for (const pane of [dom.tabOverview, dom.tabMembers, dom.tabGraph, dom.tabRaw]) {
        expect(pane.parentElement).toBe(dom.main);
        expect(pane.getAttribute('data-apogee-swarm-clip')).toBeNull();
        expect(pane.style.willChange).toBe('');
        expect(pane.style.transform).toBe('');
        expect(pane.style.clipPath).toBe('');
      }
      expect(dom.feed.parentElement).toBe(dom.tabFeed);
      expect(dom.feed.getAttribute('data-apogee-swarm-clip')).toBeNull();
      expect(dom.feed.style.willChange).toBe('');
      expect(dom.feed.style.transform).toBe('');
      expect(dom.feed.style.clipPath).toBe('');

      // Re-enable stage, then abort() -> cancels animations, unwraps cleanly, and leaves 0 residue
      h.setConfig(cfg);
      themeOpticsPlugin.onConfig?.(cfg);
      await flushMicrotasks(6);
      const finalBatch = waapi.createdAnims.slice(10);
      expect(finalBatch).toHaveLength(5);
      expect(finalBatch.every((r) => !r.cancelled)).toBe(true);
      expect(document.querySelectorAll('[data-apogee-swarm-clip-track]')).toHaveLength(5);

      ac.abort();
      await flushMicrotasks(6);
      expect(finalBatch.every((r) => r.cancelled)).toBe(true);
      expect(document.querySelectorAll('[data-apogee-swarm-clip-track]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-swarm-clip-viewport]')).toHaveLength(0);
      for (const el of allClipTargets) {
        expect(el.getAttribute('data-apogee-swarm-clip')).toBeNull();
        expect(el.style.willChange).toBe('');
        expect(el.style.transform).toBe('');
        expect(el.style.clipPath).toBe('');
      }
      expect(dom.tabOverview.parentElement).toBe(dom.main);
      expect(dom.feed.parentElement).toBe(dom.tabFeed);
    } finally {
      ro.restore();
      waapi.restore();
      scroller.restore();
    }
  });

  it('Issue #2 (sub-panel fallback path without ScrollTimeline): wraps Track/Viewport, updates style.transform on passive window scroll without MO loops, and unwraps + removes listener & inline transform on stage none/abort', async () => {
    const origScrollTimeline = (window as unknown as Record<string, unknown>).ScrollTimeline;
    const origScrollYDesc = Object.getOwnPropertyDescriptor(window, 'scrollY');
    let currentScrollY = 0;
    try {
      delete (window as unknown as Record<string, unknown>).ScrollTimeline;
      vi.stubGlobal('ScrollTimeline', undefined);
      Object.defineProperty(window, 'scrollY', {
        configurable: true,
        get: () => currentScrollY,
      });

      const dom = mountSwarmBoardDom({
        mainPaddingTop: '12px',
        mainPaddingBottom: '32px',
        headerHeight: 56,
        toolbarHeight: 44,
      });
      setViewportSize(1200, 600);

      const addEventSpy = vi.spyOn(window, 'addEventListener');
      const cfg = makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } });
      const h = trackHarness({ config: cfg, surfaceRole: 'sub-panel' });
      const collectSpy = vi.spyOn(h.host, 'collectSwarmStickyClipTargets');
      const ac = trackAc();

      themeOpticsPlugin.mount(h.ctx, ac.signal);
      await flushMicrotasks(6);

      // Passive window 'scroll' listener MUST be registered
      const scrollListenerCall = addEventSpy.mock.calls.find(
        ([type, , opts]) =>
          type === 'scroll' &&
          typeof opts === 'object' &&
          opts !== null &&
          (opts as AddEventListenerOptions).passive === true
      );
      expect(scrollListenerCall, 'fallback must register passive window scroll listener').toBeDefined();

      // Track & Viewport wrappers ARE mounted with proper geometry
      expect(getClipWrappers(dom.feed).viewport!.style.top).toBe('100px');
      expect(getClipWrappers(dom.tabOverview).viewport!.style.top).toBe('56px');

      // scrollY = 0 -> no inline transform (and no legacy clipPath)
      expect(dom.feed.style.transform).toBe('');
      expect(dom.tabOverview.style.transform).toBe('');
      expect(dom.feed.style.clipPath).toBe('');
      expect(dom.tabOverview.style.clipPath).toBe('');
      expect(dom.jumpLatest.style.transform).toBe('');

      // scrollY = 8 (<= gap 12) -> #feed translates -8px, header panes stay ''
      const callsBeforeScroll = collectSpy.mock.calls.length;
      currentScrollY = 8;
      window.dispatchEvent(new Event('scroll'));
      await flushMicrotasks(8);
      expect(dom.feed.style.transform).toBe('translate3d(0, -8px, 0)');
      expect(dom.tabOverview.style.transform).toBe('');
      // Style mutation on managed swarm clip target MUST NOT trigger sub-panel MutationObserver rescan loop!
      expect(collectSpy.mock.calls.length).toBe(callsBeforeScroll);

      // scrollY = 12 (=== gap 12) -> #feed translates -12px, header panes STILL ''
      currentScrollY = 12;
      window.dispatchEvent(new Event('scroll'));
      await flushMicrotasks(8);
      expect(dom.feed.style.transform).toBe('translate3d(0, -12px, 0)');
      expect(dom.tabOverview.style.transform).toBe('');

      // scrollY = 120 (> gap 12) -> #feed translates -120px, header panes translate -108px
      currentScrollY = 120;
      window.dispatchEvent(new Event('scroll'));
      await flushMicrotasks(8);
      expect(dom.feed.style.transform).toBe('translate3d(0, -120px, 0)');
      expect(dom.tabOverview.style.transform).toBe('translate3d(0, -108px, 0)');
      expect(dom.tabMembers.style.transform).toBe('translate3d(0, -108px, 0)');
      expect(dom.tabGraph.style.transform).toBe('translate3d(0, -108px, 0)');
      expect(dom.tabRaw.style.transform).toBe('translate3d(0, -108px, 0)');
      expect(dom.jumpLatest.style.transform).toBe('');
      expect(collectSpy.mock.calls.length).toBe(callsBeforeScroll);

      // Stage -> none unwraps, clears transform + removes listener (subsequent scroll MUST NOT re-apply)
      const noneCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } });
      h.setConfig(noneCfg);
      themeOpticsPlugin.onConfig?.(noneCfg);
      await flushMicrotasks(6);

      expect(document.querySelectorAll('[data-apogee-swarm-clip-track]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-swarm-clip-viewport]')).toHaveLength(0);
      expect(dom.feed.parentElement).toBe(dom.tabFeed);
      expect(dom.tabOverview.parentElement).toBe(dom.main);
      expect(dom.feed.style.transform).toBe('');
      expect(dom.tabOverview.style.transform).toBe('');
      expect(dom.feed.getAttribute('data-apogee-swarm-clip')).toBeNull();

      currentScrollY = 300;
      window.dispatchEvent(new Event('scroll'));
      expect(dom.feed.style.transform).toBe('');
      expect(dom.tabOverview.style.transform).toBe('');

      // Re-enable stage, verify scroll transform resumes for scrollY=300, then abort() -> zero residue & detached listener
      h.setConfig(cfg);
      themeOpticsPlugin.onConfig?.(cfg);
      await flushMicrotasks(6);
      expect(dom.feed.style.transform).toBe('translate3d(0, -300px, 0)');
      expect(dom.tabOverview.style.transform).toBe('translate3d(0, -288px, 0)');

      ac.abort();
      await flushMicrotasks(6);
      expect(document.querySelectorAll('[data-apogee-swarm-clip-track]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-swarm-clip-viewport]')).toHaveLength(0);
      expect(dom.feed.parentElement).toBe(dom.tabFeed);
      expect(dom.tabOverview.parentElement).toBe(dom.main);
      expect(dom.feed.style.transform).toBe('');
      expect(dom.tabOverview.style.transform).toBe('');
      expect(dom.feed.getAttribute('data-apogee-swarm-clip')).toBeNull();

      currentScrollY = 500;
      window.dispatchEvent(new Event('scroll'));
      expect(dom.feed.style.transform).toBe('');
      expect(dom.tabOverview.style.transform).toBe('');
    } finally {
      (window as unknown as Record<string, unknown>).ScrollTimeline = origScrollTimeline;
      if (origScrollYDesc) Object.defineProperty(window, 'scrollY', origScrollYDesc);
      else delete (window as unknown as Record<string, unknown>).scrollY;
    }
  });

  it('Issue #2 (sub-panel adversarial geometry & zero-drift): uses scroller.clientHeight over innerHeight, falls back when clientHeight===0, handles padBottom===0, contentH<=0, clientH<=clipTop, gap===0 header panes, and round6 precision', async () => {
    const ro = installLocalResizeObserver();
    const waapi = installScrollTimelineMock();
    let currentScrollHeight = 1600;
    let currentClientHeight = 580; // Deliberately != window.innerHeight (620) -> 40px mismatch!
    const scroller = installScrollerMetrics(
      () => currentScrollHeight,
      () => currentClientHeight
    );

    try {
      const dom = mountSwarmBoardDom({
        mainPaddingTop: '14px',
        mainPaddingBottom: '0px',
        headerHeight: 50,
        toolbarHeight: 40,
        headerTag: 'div', // #board > .header variant
        paneHeights: {
          overview: 1200,
          members: 0, // unmeasured contentH <= 0 MUST NOT collapse to 0px
          graph: 1200,
          raw: 300,
          feed: 1400,
        },
      });
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1200 });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 620 });

      const cfg = makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } });
      const h = trackHarness({ config: cfg, surfaceRole: 'sub-panel' });
      const ac = trackAc();

      themeOpticsPlugin.mount(h.ctx, ac.signal);
      await flushMicrotasks(10);

      // 1. Zero-drift: maxScroll MUST use clientHeight (580) -> 1600 - 580 = 1020 (NOT 1600 - 620 = 980!)
      const feedAnim = waapi.latestAnimFor(dom.feed)!;
      const overviewAnim = waapi.latestAnimFor(dom.tabOverview)!;
      expect(feedAnim.keyframes).toEqual([
        { offset: 0, transform: 'translate3d(0, 0px, 0)' },
        { offset: 1, transform: 'translate3d(0, -1020px, 0)' },
      ]);
      // round6(14 / 1020) = round6(0.013725490...) = 0.013725
      expect(overviewAnim.keyframes).toEqual([
        { offset: 0, transform: 'translate3d(0, 0px, 0)' },
        { offset: 0.013725, transform: 'translate3d(0, 0px, 0)' },
        { offset: 1, transform: 'translate3d(0, -1006px, 0)' },
      ]);

      // Viewport height ALSO uses clientHeight (580), NOT innerHeight (620)
      const ovWrap = getClipWrappers(dom.tabOverview);
      const feedWrap = getClipWrappers(dom.feed);
      expect(ovWrap.viewport!.style.top).toBe('50px');
      expect(ovWrap.viewport!.style.height).toBe('530px'); // 580 - 50
      expect(feedWrap.viewport!.style.top).toBe('90px'); // 50 + 40
      expect(feedWrap.viewport!.style.height).toBe('490px'); // 580 - 90

      // 2. padBottom === 0 -> track height = contentH, marginBottom === '' (NOT '-0px')
      expect(ovWrap.track!.style.height).toBe('1200px');
      expect(ovWrap.track!.style.marginBottom).toBe('');
      expect(feedWrap.track!.style.height).toBe('1400px');
      expect(feedWrap.track!.style.marginBottom).toBe('');

      // 3. contentH <= 0 -> leave track height/marginBottom and viewport height cleared (never '0px')
      const membersWrap = getClipWrappers(dom.tabMembers);
      expect(membersWrap.track).not.toBeNull();
      expect(membersWrap.track!.style.height).toBe('');
      expect(membersWrap.track!.style.marginBottom).toBe('');
      expect(membersWrap.viewport!.style.height).toBe('');

      // 4. clientH <= clipTop (70 <= 90 for #feed) -> viewport height falls back to contentH + padBottom
      currentClientHeight = 70;
      ro.trigger(document.documentElement, 1200, 70);
      raf!.flushAll();
      await flushMicrotasks(6);
      expect(feedWrap.viewport!.style.height).toBe('1400px'); // contentH + padBottom
      expect(ovWrap.viewport!.style.height).toBe('20px'); // 70 - 50 > 0

      // 5. clientHeight === 0 -> falls back to window.innerHeight (620); repeating decimal round6 check!
      currentClientHeight = 0;
      currentScrollHeight = 920; // maxScroll = 920 - 620 = 300; round6(14 / 300) = 0.046667
      ro.trigger(document.documentElement, 1200, 0);
      raf!.flushAll();
      await flushMicrotasks(6);
      expect(overviewAnim.keyframes).toEqual([
        { offset: 0, transform: 'translate3d(0, 0px, 0)' },
        { offset: 0.046667, transform: 'translate3d(0, 0px, 0)' },
        { offset: 1, transform: 'translate3d(0, -286px, 0)' },
      ]);
      expect(feedAnim.keyframes).toEqual([
        { offset: 0, transform: 'translate3d(0, 0px, 0)' },
        { offset: 1, transform: 'translate3d(0, -300px, 0)' },
      ]);

      // 6. gap === 0 on header panes (main paddingTop = 0px) -> 2 keyframes identical to toolbar shape
      dom.main.style.paddingTop = '0px';
      currentClientHeight = 580;
      currentScrollHeight = 1580; // maxScroll = 1000
      ro.trigger(document.body, 1200, 1580);
      raf!.flushAll();
      await flushMicrotasks(6);
      expect(overviewAnim.keyframes).toEqual([
        { offset: 0, transform: 'translate3d(0, 0px, 0)' },
        { offset: 1, transform: 'translate3d(0, -1000px, 0)' },
      ]);

      ac.abort();
      await flushMicrotasks(6);
      expect(document.querySelectorAll('[data-apogee-swarm-clip-track]')).toHaveLength(0);
    } finally {
      ro.restore();
      waapi.restore();
      scroller.restore();
    }
  });

  it('Issue #2 (sub-panel live iframe safety): never reparents and never applies counter-scroll transform (ScrollTimeline OR fallback scroll) to a clip target already containing an <iframe>', async () => {
    // Part 1: WAAPI ScrollTimeline path
    {
      const ro = installLocalResizeObserver();
      const waapi = installScrollTimelineMock();
      const scroller = installScrollerMetrics(() => 1600, () => 600);
      try {
        const dom = mountSwarmBoardDom({
          mainPaddingTop: '14px',
          mainPaddingBottom: '32px',
          headerHeight: 56,
          toolbarHeight: 44,
        });
        setViewportSize(1200, 600);

        // Pre-populate #tab-graph with a nested live <iframe> BEFORE mounting
        const iframeHolder = document.createElement('div');
        const iframe = document.createElement('iframe');
        iframeHolder.appendChild(iframe);
        dom.tabGraph.appendChild(iframeHolder);

        const cfg = makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } });
        const h = trackHarness({ config: cfg, surfaceRole: 'sub-panel' });
        const ac = trackAc();

        themeOpticsPlugin.mount(h.ctx, ac.signal);
        await flushMicrotasks(10);

        // #tab-graph MUST NOT be wrapped or animated (no iframe reload, no 2x counter-scroll!)
        expect(dom.tabGraph.parentElement).toBe(dom.main);
        expect(getClipWrappers(dom.tabGraph).viewport).toBeNull();
        expect(waapi.latestAnimFor(dom.tabGraph)).toBeUndefined();
        expect(dom.tabGraph.style.willChange).toBe('');
        expect(dom.tabGraph.style.transform).toBe('');
        expect(dom.tabGraph.contains(iframe)).toBe(true);

        // Sibling targets WITHOUT iframe ARE wrapped & animated normally
        for (const safeEl of [dom.tabOverview, dom.tabMembers, dom.tabRaw, dom.feed]) {
          expect(getClipWrappers(safeEl).track).not.toBeNull();
          expect(waapi.activeAnimsFor(safeEl)).toHaveLength(1);
        }

        // Resize must keep #tab-graph untouched
        ro.trigger(dom.tabGraph, 800, 1600);
        raf!.flushAll();
        await flushMicrotasks(6);
        expect(dom.tabGraph.parentElement).toBe(dom.main);
        expect(waapi.latestAnimFor(dom.tabGraph)).toBeUndefined();
        expect(dom.tabGraph.style.transform).toBe('');

        ac.abort();
        await flushMicrotasks(6);
        expect(dom.tabGraph.parentElement).toBe(dom.main);
        expect(document.querySelectorAll('[data-apogee-swarm-clip-track]')).toHaveLength(0);
      } finally {
        ro.restore();
        waapi.restore();
        scroller.restore();
      }
    }

    // Part 2: Fallback (no ScrollTimeline) scroll path — MUST NOT apply inline transform to iframe target
    {
      document.body.replaceChildren();
      const origScrollTimeline = (window as unknown as Record<string, unknown>).ScrollTimeline;
      const origScrollYDesc = Object.getOwnPropertyDescriptor(window, 'scrollY');
      let currentScrollY = 250;
      try {
        delete (window as unknown as Record<string, unknown>).ScrollTimeline;
        vi.stubGlobal('ScrollTimeline', undefined);
        Object.defineProperty(window, 'scrollY', {
          configurable: true,
          get: () => currentScrollY,
        });

        const dom = mountSwarmBoardDom({
          mainPaddingTop: '12px',
          mainPaddingBottom: '32px',
          headerHeight: 56,
          toolbarHeight: 44,
        });
        setViewportSize(1200, 600);

        const iframe = document.createElement('iframe');
        dom.tabGraph.appendChild(iframe);

        const cfg = makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } });
        const h = trackHarness({ config: cfg, surfaceRole: 'sub-panel' });
        const ac = trackAc();

        themeOpticsPlugin.mount(h.ctx, ac.signal);
        await flushMicrotasks(8);

        window.dispatchEvent(new Event('scroll'));
        await flushMicrotasks(6);

        expect(dom.tabGraph.parentElement).toBe(dom.main);
        expect(getClipWrappers(dom.tabGraph).viewport).toBeNull();
        expect(dom.tabGraph.style.transform).toBe('');
        expect(dom.tabGraph.style.willChange).toBe('');

        // Safe siblings DO counter-scroll
        expect(dom.tabOverview.style.transform).toBe('translate3d(0, -238px, 0)');
        expect(dom.feed.style.transform).toBe('translate3d(0, -250px, 0)');

        ac.abort();
        await flushMicrotasks(6);
      } finally {
        (window as unknown as Record<string, unknown>).ScrollTimeline = origScrollTimeline;
        if (origScrollYDesc) Object.defineProperty(window, 'scrollY', origScrollYDesc);
        else delete (window as unknown as Record<string, unknown>).scrollY;
      }
    }
  });

  it('Issue #2 (sub-panel Filter drawer & header/viewport resize): updates Track/Viewport & keyframes in-place with zero duplicate animate() calls and zero RO/MO loops', async () => {
    const ro = installLocalResizeObserver();
    const waapi = installScrollTimelineMock();
    let currentScrollHeight = 1600;
    let currentClientHeight = 600;
    const scroller = installScrollerMetrics(
      () => currentScrollHeight,
      () => currentClientHeight
    );

    try {
      const dom = mountSwarmBoardDom({
        mainPaddingTop: '12px',
        mainPaddingBottom: '32px',
        headerHeight: 52,
        toolbarHeight: 40,
        paneHeights: {
          overview: 1200,
          members: 1200,
          graph: 1200,
          raw: 1200,
          feed: 1400,
        },
      });
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1200 });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 600 });

      const cfg = makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } });
      const h = trackHarness({ config: cfg, surfaceRole: 'sub-panel' });
      const collectSpy = vi.spyOn(h.host, 'collectSwarmStickyClipTargets');
      const ac = trackAc();

      themeOpticsPlugin.mount(h.ctx, ac.signal);
      await flushMicrotasks(10);

      expect(waapi.createdAnims).toHaveLength(5);
      const ovWrap = getClipWrappers(dom.tabOverview);
      const feedWrap = getClipWrappers(dom.feed);
      expect(ovWrap.viewport!.style.top).toBe('52px');
      expect(ovWrap.viewport!.style.height).toBe('548px'); // 600 - 52
      expect(feedWrap.viewport!.style.top).toBe('92px'); // 52 + 40
      expect(feedWrap.viewport!.style.height).toBe('508px'); // 600 - 92

      // 1. Filter drawer expands .toolbar from 40px -> 148px (scrollHeight 1600 -> 1708)
      setBoxMetrics(dom.toolbar!, 148, 800);
      currentScrollHeight = 1708;
      ro.trigger(dom.toolbar!, 800, 148);
      raf!.flushAll();
      await flushMicrotasks(8);

      expect(waapi.createdAnims).toHaveLength(5); // Zero duplicate animate() calls!
      expect(feedWrap.viewport!.style.top).toBe('200px'); // 52 + 148
      expect(feedWrap.viewport!.style.height).toBe('400px'); // 600 - 200
      expect(ovWrap.viewport!.style.top).toBe('52px');
      expect(ovWrap.viewport!.style.height).toBe('548px');
      expect(waapi.latestAnimFor(dom.feed)!.keyframes).toEqual([
        { offset: 0, transform: 'translate3d(0, 0px, 0)' },
        { offset: 1, transform: 'translate3d(0, -1108px, 0)' },
      ]);

      // 2. Board header grows from 52px -> 76px (scrollHeight 1708 -> 1732)
      setBoxMetrics(dom.headerEl!, 76, 1200);
      currentScrollHeight = 1732;
      ro.trigger(dom.headerEl!, 1200, 76);
      raf!.flushAll();
      await flushMicrotasks(8);

      expect(waapi.createdAnims).toHaveLength(5);
      expect(ovWrap.viewport!.style.top).toBe('76px');
      expect(ovWrap.viewport!.style.height).toBe('524px'); // 600 - 76
      expect(feedWrap.viewport!.style.top).toBe('224px'); // 76 + 148
      expect(feedWrap.viewport!.style.height).toBe('376px'); // 600 - 224

      // 3. Viewport documentElement resizes from 600 -> 720 (maxScroll = 1732 - 720 = 1012)
      currentClientHeight = 720;
      ro.trigger(document.documentElement, 1200, 720);
      raf!.flushAll();
      await flushMicrotasks(8);

      expect(waapi.createdAnims).toHaveLength(5);
      expect(ovWrap.viewport!.style.height).toBe('644px'); // 720 - 76
      expect(feedWrap.viewport!.style.height).toBe('496px'); // 720 - 224
      expect(waapi.latestAnimFor(dom.feed)!.keyframes).toEqual([
        { offset: 0, transform: 'translate3d(0, 0px, 0)' },
        { offset: 1, transform: 'translate3d(0, -1012px, 0)' },
      ]);

      // Zero MO/RO feedback loops after all resizes settle
      const callsAfterResizes = collectSpy.mock.calls.length;
      raf!.flushAll(6);
      await flushMicrotasks(12);
      expect(collectSpy.mock.calls.length).toBe(callsAfterResizes);
      expect(waapi.createdAnims).toHaveLength(5);

      ac.abort();
      await flushMicrotasks(6);
    } finally {
      ro.restore();
      waapi.restore();
      scroller.restore();
    }
  });

  it('Issue #2 (sub-panel hidden/inactive tab switching): cancels animation and clears track/viewport sizing without unwrapping/reparenting DOM, handles hidden #tab-feed ancestor, and activates hidden tabs microtask-fast with zero MO loops', async () => {
    const ro = installLocalResizeObserver();
    const waapi = installScrollTimelineMock();
    const scroller = installScrollerMetrics(() => 1600, () => 600);

    try {
      const dom = mountSwarmBoardDom({
        mainPaddingTop: '14px',
        mainPaddingBottom: '32px',
        headerHeight: 56,
        toolbarHeight: 44,
        paneHeights: {
          overview: 1200,
          members: 0, // starts hidden
          graph: 0, // starts display: none
          raw: 900,
          feed: 1500,
        },
      });
      dom.tabMembers.hidden = true;
      dom.tabGraph.style.display = 'none';
      setViewportSize(1200, 600);

      const cfg = makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } });
      const h = trackHarness({ config: cfg, surfaceRole: 'sub-panel' });
      const collectSpy = vi.spyOn(h.host, 'collectSwarmStickyClipTargets');
      const ac = trackAc();

      themeOpticsPlugin.mount(h.ctx, ac.signal);
      await flushMicrotasks(10);

      // Initially visible tabs are wrapped, sized, and animated
      const ovInitial = getClipWrappers(dom.tabOverview);
      const rawInitial = getClipWrappers(dom.tabRaw);
      const feedInitial = getClipWrappers(dom.feed);
      expect(ovInitial.track).not.toBeNull();
      expect(rawInitial.track).not.toBeNull();
      expect(feedInitial.track).not.toBeNull();
      expect(waapi.activeAnimsFor(dom.tabOverview)).toHaveLength(1);
      expect(waapi.activeAnimsFor(dom.tabRaw)).toHaveLength(1);
      expect(waapi.activeAnimsFor(dom.feed)).toHaveLength(1);

      // Initially hidden tabs MUST NOT be animated or have stale sizing/willChange
      for (const hiddenPane of [dom.tabMembers, dom.tabGraph]) {
        expect(waapi.activeAnimsFor(hiddenPane)).toHaveLength(0);
        expect(hiddenPane.style.willChange).toBe('');
        expect(hiddenPane.style.transform).toBe('');
        const wrap = getClipWrappers(hiddenPane);
        if (wrap.track) {
          expect(wrap.track.style.height).toBe('');
          expect(wrap.track.style.marginBottom).toBe('');
          expect(wrap.viewport!.style.top).toBe('');
          expect(wrap.viewport!.style.height).toBe('');
        }
      }

      // Switch tabs: hide Overview (display: none), Raw (hidden=true), and #tab-feed ancestor (hidden=true),
      // while revealing Members (hidden=false) and Graph (display='') — microtask-fast (NO raf.flushAll needed!)
      dom.tabOverview.style.display = 'none';
      dom.tabRaw.hidden = true;
      dom.tabFeed.hidden = true;
      dom.tabMembers.hidden = false;
      setBoxMetrics(dom.tabMembers, 1100);
      dom.tabGraph.style.display = '';
      setBoxMetrics(dom.tabGraph, 1300);

      await flushMicrotasks(10);

      // Previously-visible tabs MUST keep their exact same wrapper DOM nodes (ZERO unwrapping/reparenting!)
      expect(dom.tabOverview.parentElement).toBe(ovInitial.viewport);
      expect(ovInitial.viewport!.parentElement).toBe(ovInitial.track);
      expect(dom.tabRaw.parentElement).toBe(rawInitial.viewport);
      expect(rawInitial.viewport!.parentElement).toBe(rawInitial.track);
      expect(dom.feed.parentElement).toBe(feedInitial.viewport);
      expect(feedInitial.viewport!.parentElement).toBe(feedInitial.track);

      // Hidden tabs have cancelled animations + cleared willChange/transform + cleared track/viewport styles
      for (const [pane, wrap] of [
        [dom.tabOverview, ovInitial],
        [dom.tabRaw, rawInitial],
        [dom.feed, feedInitial],
      ] as const) {
        expect(waapi.activeAnimsFor(pane)).toHaveLength(0);
        expect(pane.style.willChange).toBe('');
        expect(pane.style.transform).toBe('');
        expect(wrap.track!.style.height).toBe('');
        expect(wrap.track!.style.marginBottom).toBe('');
        expect(wrap.viewport!.style.top).toBe('');
        expect(wrap.viewport!.style.height).toBe('');
      }

      // Newly-activated tabs are wrapped, sized, and animated microtask-fast!
      const membersWrap = getClipWrappers(dom.tabMembers);
      const graphWrap = getClipWrappers(dom.tabGraph);
      expect(membersWrap.track).not.toBeNull();
      expect(membersWrap.viewport!.style.top).toBe('56px');
      expect(membersWrap.track!.style.height).toBe('1132px');
      expect(membersWrap.track!.style.marginBottom).toBe('-32px');
      expect(membersWrap.viewport!.style.height).toBe('544px');
      expect(dom.tabMembers.style.willChange).toBe('transform');
      expect(waapi.activeAnimsFor(dom.tabMembers)).toHaveLength(1);

      expect(graphWrap.track).not.toBeNull();
      expect(graphWrap.viewport!.style.top).toBe('56px');
      expect(graphWrap.track!.style.height).toBe('1332px');
      expect(graphWrap.viewport!.style.height).toBe('544px');
      expect(dom.tabGraph.style.willChange).toBe('transform');
      expect(waapi.activeAnimsFor(dom.tabGraph)).toHaveLength(1);

      // Zero MO loops after tab switch
      const callsAfterSwitch = collectSpy.mock.calls.length;
      await flushMicrotasks(12);
      expect(collectSpy.mock.calls.length).toBe(callsAfterSwitch);

      // Switch back to Overview & Feed -> reuses exact same wrapper nodes & re-animates microtask-fast!
      dom.tabOverview.style.display = '';
      dom.tabFeed.hidden = false;
      dom.tabMembers.hidden = true;
      await flushMicrotasks(10);

      expect(dom.tabOverview.parentElement).toBe(ovInitial.viewport);
      expect(dom.feed.parentElement).toBe(feedInitial.viewport);
      expect(ovInitial.viewport!.style.top).toBe('56px');
      expect(ovInitial.track!.style.height).toBe('1232px');
      expect(feedInitial.viewport!.style.top).toBe('100px');
      expect(feedInitial.track!.style.height).toBe('1532px');
      expect(waapi.activeAnimsFor(dom.tabOverview)).toHaveLength(1);
      expect(waapi.activeAnimsFor(dom.feed)).toHaveLength(1);

      // Members keeps its exact same wrapper node while hidden & cleared
      expect(dom.tabMembers.parentElement).toBe(membersWrap.viewport);
      expect(waapi.activeAnimsFor(dom.tabMembers)).toHaveLength(0);
      expect(membersWrap.track!.style.height).toBe('');
      expect(membersWrap.viewport!.style.top).toBe('');

      const callsAfterSecondSwitch = collectSpy.mock.calls.length;
      await flushMicrotasks(12);
      expect(collectSpy.mock.calls.length).toBe(callsAfterSecondSwitch);

      ac.abort();
      await flushMicrotasks(6);
      expect(document.querySelectorAll('[data-apogee-swarm-clip-track]')).toHaveLength(0);
    } finally {
      ro.restore();
      waapi.restore();
      scroller.restore();
    }
  });

  it('Issue #2 (sub-panel 100% lossless teardown): restores exact original parent and interleaved sibling order on both Stage -> none and abort(), with zero detached wrapper residue or zombie listeners', async () => {
    const ro = installLocalResizeObserver();
    const waapi = installScrollTimelineMock();
    const scroller = installScrollerMetrics(() => 1600, () => 600);

    try {
      const dom = mountSwarmBoardDom({
        mainPaddingTop: '14px',
        mainPaddingBottom: '32px',
        headerHeight: 56,
        toolbarHeight: 44,
      });
      setViewportSize(1200, 600);

      // Interleave non-clip siblings BEFORE, BETWEEN, and AFTER clip targets
      const bannerBefore = document.createElement('div');
      bannerBefore.id = 'banner-before';
      const sep1 = document.createElement('hr');
      const sep2 = document.createElement('hr');
      const footerAfter = document.createElement('footer');
      dom.main.replaceChildren(
        bannerBefore,
        dom.tabOverview,
        sep1,
        dom.tabMembers,
        dom.tabGraph,
        sep2,
        dom.tabRaw,
        dom.tabFeed,
        footerAfter
      );

      const alertBeforeFeed = document.createElement('div');
      alertBeforeFeed.id = 'alert-before-feed';
      const noteAfterJump = document.createElement('span');
      dom.tabFeed.replaceChildren(
        dom.toolbar!,
        alertBeforeFeed,
        dom.feed,
        dom.jumpLatest,
        noteAfterJump
      );

      const expectedMainOrder = Array.from(dom.main.children);
      const expectedTabFeedOrder = Array.from(dom.tabFeed.children);

      const cfg = makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } });
      const h = trackHarness({ config: cfg, surfaceRole: 'sub-panel' });
      const ac = trackAc();

      themeOpticsPlugin.mount(h.ctx, ac.signal);
      await flushMicrotasks(10);

      // While mounted, tracks occupy the exact original slots of their wrapped targets
      expect(Array.from(dom.main.children)).toEqual([
        bannerBefore,
        getClipWrappers(dom.tabOverview).track,
        sep1,
        getClipWrappers(dom.tabMembers).track,
        getClipWrappers(dom.tabGraph).track,
        sep2,
        getClipWrappers(dom.tabRaw).track,
        dom.tabFeed,
        footerAfter,
      ]);
      expect(Array.from(dom.tabFeed.children)).toEqual([
        dom.toolbar,
        alertBeforeFeed,
        getClipWrappers(dom.feed).track,
        dom.jumpLatest,
        noteAfterJump,
      ]);

      // 1. Stage -> none restores exact original sibling order & detaches listeners
      const noneCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } });
      h.setConfig(noneCfg);
      themeOpticsPlugin.onConfig?.(noneCfg);
      await flushMicrotasks(8);

      expect(Array.from(dom.main.children)).toEqual(expectedMainOrder);
      expect(Array.from(dom.tabFeed.children)).toEqual(expectedTabFeedOrder);
      expect(document.querySelectorAll('[data-apogee-swarm-clip-track]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-swarm-clip-viewport]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-swarm-clip]')).toHaveLength(0);
      expect(waapi.createdAnims.every((a) => a.cancelled)).toBe(true);

      // Post-teardown resize MUST NOT recreate wrappers or animations
      const animsAfterNone = waapi.createdAnims.length;
      ro.trigger(dom.feed, 800, 1800);
      window.dispatchEvent(new Event('resize'));
      raf!.flushAll();
      await flushMicrotasks(6);
      expect(waapi.createdAnims.length).toBe(animsAfterNone);
      expect(document.querySelectorAll('[data-apogee-swarm-clip-track]')).toHaveLength(0);

      // 2. Re-enable stage, then abort() restores exact sibling order & zero residue
      h.setConfig(cfg);
      themeOpticsPlugin.onConfig?.(cfg);
      await flushMicrotasks(8);
      expect(document.querySelectorAll('[data-apogee-swarm-clip-track]')).toHaveLength(5);

      ac.abort();
      await flushMicrotasks(8);

      expect(Array.from(dom.main.children)).toEqual(expectedMainOrder);
      expect(Array.from(dom.tabFeed.children)).toEqual(expectedTabFeedOrder);
      expect(document.querySelectorAll('[data-apogee-swarm-clip-track]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-swarm-clip-viewport]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-swarm-clip]')).toHaveLength(0);
      expect(waapi.createdAnims.every((a) => a.cancelled)).toBe(true);
      for (const el of [dom.tabOverview, dom.tabMembers, dom.tabGraph, dom.tabRaw, dom.feed]) {
        expect(el.style.willChange).toBe('');
        expect(el.style.transform).toBe('');
        expect(el.style.clipPath).toBe('');
      }

      const animsAfterAbort = waapi.createdAnims.length;
      ro.trigger(document.body, 1200, 2000);
      window.dispatchEvent(new Event('resize'));
      raf!.flushAll();
      await flushMicrotasks(6);
      expect(waapi.createdAnims.length).toBe(animsAfterAbort);
      expect(document.querySelectorAll('[data-apogee-swarm-clip-track]')).toHaveLength(0);
    } finally {
      ro.restore();
      waapi.restore();
      scroller.restore();
    }
  });

  it('Issue #2 (primary): stamps data-apogee-sidebar-sticky-clear="1" on sticky sidebar header without flip-flop and clears on stage none / abort', () => {
    const dom = mountAntigravityWorkbenchDom();
    const sidebarSplit = document.createElement('div');
    sidebarSplit.setAttribute('data-testid', 'sidebar-split');
    const leftPane = document.createElement('div');
    const stickyHeader = document.createElement('div');
    stickyHeader.className = 'bg-sidebar';
    stickyHeader.style.position = 'sticky';
    stickyHeader.textContent = 'Projects';
    dom.sidebarNav.appendChild(stickyHeader);
    leftPane.appendChild(dom.sidebarNav);
    dom.insetShell.replaceChildren(sidebarSplit);
    sidebarSplit.append(leftPane, dom.sheet);

    const cfg = makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } });
    const h = trackHarness({ config: cfg });
    const ac = trackAc();

    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();
    expect(stickyHeader.getAttribute('data-apogee-sidebar-sticky-clear')).toBe('1');

    // Simulate stylesheet switching header to position: static -> repeated resyncs MUST NOT flip-flop!
    stickyHeader.style.position = 'static';
    for (let i = 0; i < 3; i += 1) {
      window.dispatchEvent(new Event('resize'));
      raf!.flushAll();
      expect(stickyHeader.getAttribute('data-apogee-sidebar-sticky-clear')).toBe('1');
    }

    // Stage -> none removes stamp
    const noneCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } });
    h.setConfig(noneCfg);
    themeOpticsPlugin.onConfig?.(noneCfg);
    raf!.flushAll();
    expect(stickyHeader.getAttribute('data-apogee-sidebar-sticky-clear')).toBeNull();

    // Restore sticky + stage active -> re-stamps, then abort() removes cleanly
    stickyHeader.style.position = 'sticky';
    h.setConfig(cfg);
    themeOpticsPlugin.onConfig?.(cfg);
    raf!.flushAll();
    expect(stickyHeader.getAttribute('data-apogee-sidebar-sticky-clear')).toBe('1');

    ac.abort();
    raf!.flushAll();
    expect(stickyHeader.getAttribute('data-apogee-sidebar-sticky-clear')).toBeNull();
  });

  it('Issue #3 (primary): stamps sidebar & history row fade attributes/CSS vars, mirrors data-sidebar-modifier-held synchronously in microtask WITHOUT full rescan/MO loop, and leaves 0 residue on stage none/abort', async () => {
    const dom = mountAntigravityWorkbenchDom();
    const sidebarSplit = document.createElement('div');
    sidebarSplit.setAttribute('data-testid', 'sidebar-split');
    const leftPane = document.createElement('div');
    const modifierScope = document.createElement('div');
    modifierScope.setAttribute('data-sidebar-modifier-held', 'false');

    // Sidebar row #1 (actions + shortcut badge)
    const row1 = document.createElement('div');
    row1.setAttribute('data-testid', 'conversation-row-sidebar');
    const row1Title = document.createElement('div');
    row1Title.className = 'grow min-w-0';
    row1Title.textContent = 'Conversation 1';
    const row1Actions = document.createElement('div');
    row1Actions.className = 'agy-row-actions';
    const row1Btn = document.createElement('button');
    row1Actions.appendChild(row1Btn);
    const row1Badge = document.createElement('div');
    row1Badge.className = 'agy-row-shortcut-badge';
    const row1Kbd = document.createElement('kbd');
    row1Kbd.className = 'font-sans';
    row1Badge.appendChild(row1Kbd);
    row1.append(row1Title, row1Actions, row1Badge);
    mockRect(row1Title, { top: 20, left: 16, width: 200, height: 24 }); // right = 216
    mockRect(row1Btn, { top: 22, left: 186, width: 22, height: 20 }); // overlap 30 -> 32px
    mockRect(row1Kbd, { top: 22, left: 198, width: 20, height: 18 }); // overlap 18 -> 20px

    // Sidebar row #10 (actions only, NO shortcut badge)
    const row10 = document.createElement('div');
    row10.setAttribute('data-testid', 'conversation-row-sidebar');
    const row10Title = document.createElement('div');
    row10Title.className = 'grow min-w-0';
    const row10Actions = document.createElement('div');
    row10Actions.className = 'agy-row-actions';
    const row10Btn = document.createElement('button');
    row10Actions.appendChild(row10Btn);
    row10.append(row10Title, row10Actions);
    mockRect(row10Title, { top: 60, left: 16, width: 200, height: 24 }); // right = 216
    mockRect(row10Btn, { top: 62, left: 190, width: 22, height: 20 }); // overlap 26 -> 28px

    // History row (actions only)
    const histRow = document.createElement('div');
    histRow.setAttribute('data-testid', 'conversation-row-history');
    const histTitle = document.createElement('div');
    histTitle.className = 'grow min-w-0';
    const histActions = document.createElement('div');
    histActions.className = 'agy-row-actions';
    const histBtn = document.createElement('button');
    histActions.appendChild(histBtn);
    histRow.append(histTitle, histActions);
    mockRect(histTitle, { top: 100, left: 16, width: 180, height: 24 }); // right = 196
    mockRect(histBtn, { top: 102, left: 176, width: 20, height: 20 }); // overlap 20 -> 22px

    // Row with zero-overlap action button
    const clearRow = document.createElement('div');
    clearRow.setAttribute('data-testid', 'conversation-row-sidebar');
    const clearTitle = document.createElement('div');
    clearTitle.className = 'grow min-w-0';
    const clearActions = document.createElement('div');
    clearActions.className = 'agy-row-actions';
    const clearBtn = document.createElement('button');
    clearActions.appendChild(clearBtn);
    clearRow.append(clearTitle, clearActions);
    mockRect(clearTitle, { top: 140, left: 16, width: 100, height: 24 }); // right = 116
    mockRect(clearBtn, { top: 142, left: 150, width: 20, height: 20 }); // overlap -34 -> 0px

    modifierScope.append(row1, row10, histRow, clearRow);
    dom.sidebarNav.appendChild(modifierScope);
    leftPane.appendChild(dom.sidebarNav);
    dom.insetShell.replaceChildren(sidebarSplit);
    sidebarSplit.append(leftPane, dom.sheet);

    const cfg = makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } });
    const h = trackHarness({ config: cfg });
    const ac = trackAc();

    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();
    await flushMicrotasks();

    // Verify stamped attributes & CSS vars
    expect(row1.getAttribute('data-apogee-row-mask-host')).toBe('1');
    expect(row1.getAttribute('data-apogee-row-has-hover-fade')).toBe('1');
    expect(row1.getAttribute('data-apogee-row-has-shortcut')).toBe('1');
    expect(row1Title.getAttribute('data-apogee-row-title')).toBe('1');
    expect(row1Title.style.getPropertyValue('--apogee-row-hover-fade-end')).toBe('32px');
    expect(row1Title.style.getPropertyValue('--apogee-row-shortcut-fade-end')).toBe('20px');

    expect(row10.getAttribute('data-apogee-row-mask-host')).toBe('1');
    expect(row10.getAttribute('data-apogee-row-has-hover-fade')).toBe('1');
    expect(row10.getAttribute('data-apogee-row-has-shortcut')).toBeNull();
    expect(row10Title.style.getPropertyValue('--apogee-row-hover-fade-end')).toBe('28px');
    expect(row10Title.style.getPropertyValue('--apogee-row-shortcut-fade-end')).toBe('0px');

    expect(histRow.getAttribute('data-apogee-row-mask-host')).toBe('1');
    expect(histRow.getAttribute('data-apogee-row-has-hover-fade')).toBe('1');
    expect(histRow.getAttribute('data-apogee-row-has-shortcut')).toBeNull();
    expect(histTitle.getAttribute('data-apogee-row-title')).toBe('1');
    expect(histTitle.style.getPropertyValue('--apogee-row-hover-fade-end')).toBe('22px');

    expect(clearRow.getAttribute('data-apogee-row-mask-host')).toBe('1');
    expect(clearRow.getAttribute('data-apogee-row-has-hover-fade')).toBeNull();
    expect(clearTitle.style.getPropertyValue('--apogee-row-hover-fade-end')).toBe('0px');

    expect(modifierScope.getAttribute('data-apogee-sidebar-modifier-held')).toBeNull();

    // Toggle data-sidebar-modifier-held -> MUST mirror in microtask WITHOUT scheduling rAF or full collector rescan!
    const rowFadeSpy = vi.spyOn(h.host, 'collectSidebarRowFades');
    const glassSpy = vi.spyOn(h.host, 'collectSoftGlassTargets');
    const clearSpy = vi.spyOn(h.host, 'collectCanvasBackdropClearTargets');
    expect(raf!.pendingCount()).toBe(0);

    modifierScope.setAttribute('data-sidebar-modifier-held', 'true');
    await flushMicrotasks(4);
    expect(modifierScope.getAttribute('data-apogee-sidebar-modifier-held')).toBe('1');
    expect(raf!.pendingCount()).toBe(0);
    expect(rowFadeSpy).not.toHaveBeenCalled();
    expect(glassSpy).not.toHaveBeenCalled();
    expect(clearSpy).not.toHaveBeenCalled();

    modifierScope.setAttribute('data-sidebar-modifier-held', 'false');
    await flushMicrotasks(4);
    expect(modifierScope.getAttribute('data-apogee-sidebar-modifier-held')).toBeNull();
    expect(raf!.pendingCount()).toBe(0);
    expect(rowFadeSpy).not.toHaveBeenCalled();
    expect(glassSpy).not.toHaveBeenCalled();
    expect(clearSpy).not.toHaveBeenCalled();

    modifierScope.setAttribute('data-sidebar-modifier-held', 'true');
    await flushMicrotasks(4);
    expect(modifierScope.getAttribute('data-apogee-sidebar-modifier-held')).toBe('1');

    // Stage -> none removes EVERY stamped row attr, inline CSS var, and modifier mirror
    const noneCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } });
    h.setConfig(noneCfg);
    themeOpticsPlugin.onConfig?.(noneCfg);
    raf!.flushAll();
    for (const r of [row1, row10, histRow, clearRow]) {
      expect(r.getAttribute('data-apogee-row-mask-host')).toBeNull();
      expect(r.getAttribute('data-apogee-row-has-hover-fade')).toBeNull();
      expect(r.getAttribute('data-apogee-row-has-shortcut')).toBeNull();
    }
    for (const t of [row1Title, row10Title, histTitle, clearTitle]) {
      expect(t.getAttribute('data-apogee-row-title')).toBeNull();
      expect(t.style.getPropertyValue('--apogee-row-hover-fade-end')).toBe('');
      expect(t.style.getPropertyValue('--apogee-row-shortcut-fade-end')).toBe('');
    }
    expect(modifierScope.getAttribute('data-apogee-sidebar-modifier-held')).toBeNull();

    // Re-enable stage, then abort() -> zero residue AND post-abort mutations are ignored
    h.setConfig(cfg);
    themeOpticsPlugin.onConfig?.(cfg);
    raf!.flushAll();
    expect(row1.getAttribute('data-apogee-row-mask-host')).toBe('1');
    expect(modifierScope.getAttribute('data-apogee-sidebar-modifier-held')).toBe('1');

    ac.abort();
    raf!.flushAll();
    for (const r of [row1, row10, histRow, clearRow]) {
      expect(r.getAttribute('data-apogee-row-mask-host')).toBeNull();
      expect(r.getAttribute('data-apogee-row-has-hover-fade')).toBeNull();
      expect(r.getAttribute('data-apogee-row-has-shortcut')).toBeNull();
    }
    for (const t of [row1Title, row10Title, histTitle, clearTitle]) {
      expect(t.getAttribute('data-apogee-row-title')).toBeNull();
      expect(t.style.getPropertyValue('--apogee-row-hover-fade-end')).toBe('');
      expect(t.style.getPropertyValue('--apogee-row-shortcut-fade-end')).toBe('');
    }
    expect(modifierScope.getAttribute('data-apogee-sidebar-modifier-held')).toBeNull();

    modifierScope.setAttribute('data-sidebar-modifier-held', 'false');
    modifierScope.setAttribute('data-sidebar-modifier-held', 'true');
    await flushMicrotasks(4);
    expect(modifierScope.getAttribute('data-apogee-sidebar-modifier-held')).toBeNull();
  });

  it('Issue #4 (primary): stamps bottom-terminal-panel with data-apogee-region-b-body and data-apogee-terminal-top-divider in split-panes mode and cleans up cleanly on mode exit & abort', () => {
    const dom = mountAntigravityWorkbenchDom();
    dom.insetShell.setAttribute('data-split-panes', '');
    dom.sheet.setAttribute('data-sheet-inset', '');
    const terminalPanel = document.createElement('div');
    terminalPanel.setAttribute('data-testid', 'bottom-terminal-panel');
    dom.mainBody.appendChild(terminalPanel);

    const cfg = makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } });
    const h = trackHarness({ config: cfg });
    const ac = trackAc();

    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    expect(terminalPanel.getAttribute('data-apogee-region-b-body')).toBe('1');
    expect(terminalPanel.getAttribute('data-apogee-terminal-top-divider')).toBe('1');

    // Leaving split-panes mode drops top-divider stamp while keeping Region B body stamp
    dom.insetShell.removeAttribute('data-split-panes');
    window.dispatchEvent(new Event('resize'));
    raf!.flushAll();
    expect(terminalPanel.getAttribute('data-apogee-region-b-body')).toBe('1');
    expect(terminalPanel.getAttribute('data-apogee-terminal-top-divider')).toBeNull();

    // Re-enter split-panes -> restores top-divider, then abort() leaves zero residue
    dom.insetShell.setAttribute('data-split-panes', '');
    window.dispatchEvent(new Event('resize'));
    raf!.flushAll();
    expect(terminalPanel.getAttribute('data-apogee-terminal-top-divider')).toBe('1');

    ac.abort();
    raf!.flushAll();
    expect(terminalPanel.getAttribute('data-apogee-region-b-body')).toBeNull();
    expect(terminalPanel.getAttribute('data-apogee-terminal-top-divider')).toBeNull();
  });

  it('Issue #5: computeRegionASidebarArmX satisfies C1 knee continuity, strict monotonicity, exact endpoints, and edge-case safety', () => {
    for (const r of [8, 12, 20]) {
      const k = 2 * r;

      // Exact identity for W >= 2r
      for (const w of [k, k + 0.25, k + 10, 46, 257, 1024]) {
        expect(computeRegionASidebarArmX(w, r)).toBe(w);
      }

      // Exact endpoint at W = 0 -> -r, and midpoint W = r -> 0.75 * r
      expect(computeRegionASidebarArmX(0, r)).toBe(-r);
      expect(computeRegionASidebarArmX(r, r)).toBeCloseTo(0.75 * r, 10);

      // Strict monotonicity across [0, 2r]
      let prev = computeRegionASidebarArmX(0, r);
      for (let i = 1; i <= 200; i += 1) {
        const w = (k * i) / 200;
        const cur = computeRegionASidebarArmX(w, r);
        expect(cur, `r=${r}, w=${w}`).toBeGreaterThan(prev);
        prev = cur;
      }

      // C0 & C1 continuity at knee W = 2r (left derivative = 1, right derivative = 1)
      const h = 1e-6;
      const leftSlopeAtKnee =
        (computeRegionASidebarArmX(k, r) - computeRegionASidebarArmX(k - h, r)) / h;
      const rightSlopeAtKnee =
        (computeRegionASidebarArmX(k + h, r) - computeRegionASidebarArmX(k, r)) / h;
      expect(leftSlopeAtKnee).toBeCloseTo(1, 5);
      expect(rightSlopeAtKnee).toBeCloseTo(1, 5);

      // Exact derivative at W = 0 is 2
      const slopeAtZero =
        (computeRegionASidebarArmX(h, r) - computeRegionASidebarArmX(0, r)) / h;
      expect(slopeAtZero).toBeCloseTo(2, 5);

      // Negative W clamps to 0 -> -r
      expect(computeRegionASidebarArmX(-5, r)).toBe(-r);
      expect(computeRegionASidebarArmX(-100, r)).toBe(-r);
    }

    // r = 0, negative r, and non-finite inputs
    expect(computeRegionASidebarArmX(0, 0)).toBe(0);
    expect(computeRegionASidebarArmX(12, 0)).toBe(12);
    expect(computeRegionASidebarArmX(-5, 0)).toBe(0);
    expect(computeRegionASidebarArmX(15, -10)).toBe(15);
    expect(computeRegionASidebarArmX(Number.NaN, 12)).toBe(-12);
    expect(computeRegionASidebarArmX(Number.POSITIVE_INFINITY, 12)).toBe(-12);
    expect(computeRegionASidebarArmX(10, Number.NaN)).toBe(10);
  });

  it('Issue #5: Region A stays l-panel (same filterId, 0 PNG encodes) through full collapse 257->0 + mid-flight reversal, swaps to rect ONLY when sidebarSettledClosed===true, and immediately pre-warms l-panel at -r on expand start', async () => {
    const ro = installLocalResizeObserver();
    const gfx = installLocalSvgCanvasMock();
    try {
      Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 2 });
      const dom = mountAntigravityWorkbenchDom();

      const sidebarSplit = document.createElement('div');
      sidebarSplit.setAttribute('data-testid', 'sidebar-split');
      const leftPane = document.createElement('div');
      leftPane.style.transitionProperty = 'width';
      leftPane.style.transitionDuration = '500ms';
      let animations: Array<{ playState: AnimationPlayState }> = [];
      Object.defineProperty(leftPane, 'getAnimations', {
        configurable: true,
        value: () => animations as unknown as Animation[],
      });

      leftPane.appendChild(dom.sidebarNav);
      dom.insetShell.replaceChildren(sidebarSplit);
      sidebarSplit.append(leftPane, dom.sheet);

      const setSidebarEdge = (w: number) => {
        mockRect(leftPane, { top: 0, left: 0, width: w, height: 1002 });
        mockRect(dom.sidebarNav, { top: 0, left: 0, width: w, height: 1002 });
        mockRect(dom.sheet, { top: 0, left: w, width: 1911 - w, height: 1002 });
        mockRect(dom.header, { top: 0, left: w, width: 1911 - w, height: 46 });
      };
      setSidebarEdge(257);

      let regionAHandle: SurfaceHandle | null = null;
      const recordedShapes: Array<{ shape: SoftGlassShape; width?: number; height?: number }> = [];
      const origAttachSurface = SoftGlassEngine.prototype.attachSurface;
      vi.spyOn(SoftGlassEngine.prototype, 'attachSurface').mockImplementation(function (
        this: SoftGlassEngine,
        el,
        opts
      ) {
        if (el.id === REGION_A_GLASS_ID) {
          Object.defineProperty(el, 'getBoundingClientRect', {
            configurable: true,
            value: () => {
              const w = Number.parseFloat(el.style.width) || 0;
              const hPx = Number.parseFloat(el.style.height) || 0;
              return {
                top: 0,
                left: 0,
                width: w,
                height: hPx,
                right: w,
                bottom: hPx,
                x: 0,
                y: 0,
                toJSON: () => ({ top: 0, left: 0, width: w, height: hPx }),
              };
            },
          });
        }
        const handle = origAttachSurface.call(this, el, opts);
        if (el.id === REGION_A_GLASS_ID) {
          regionAHandle = handle;
          if (opts?.shape) recordedShapes.push({ shape: opts.shape });
          const origUpdate = handle.updateGeometry.bind(handle);
          vi.spyOn(handle, 'updateGeometry').mockImplementation((patch) => {
            if (patch.shape) {
              recordedShapes.push({
                shape: patch.shape,
                width: patch.width,
                height: patch.height,
              });
            }
            return origUpdate(patch);
          });
        }
        return handle;
      });

      const cfg = makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } });
      const h = trackHarness({ config: cfg });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(12);
      await flushMicrotasks();

      const regionA = document.getElementById(REGION_A_GLASS_ID)!;
      expect(regionA).not.toBeNull();
      expect(regionAHandle).not.toBeNull();
      expect(regionA.style.height).toBe('1002px');
      expect(regionAHandle!.getDiagnostics().parametricActive).toBe(true);

      const lPanelFilterId = regionAHandle!.getDiagnostics().filterId;
      const lPanelFilterNode = document.getElementById(lPanelFilterId)!;
      expect(lPanelFilterNode).not.toBeNull();
      const encodesAfterMount = gfx.getEncodeCount();

      // Begin collapse: 257 -> 46 -> 24 -> 12 -> mid-flight reversal to 40 -> collapse 12 -> 2 -> 1 -> 0.5 -> 0
      dom.sheet.setAttribute('data-sidebar-closed', 'true');
      animations = [{ playState: 'running' }];

      const firstSweep = [46, 24, 12];
      for (const w of firstSweep) {
        setSidebarEdge(w);
        ro.trigger(leftPane, w, 1002);
        ro.trigger(dom.sheet, 1911 - w, 1002);
        raf!.flushAll(6);

        expect(regionA.style.height, `collapse w=${w}`).toBe('1002px');
        expect(regionAHandle!.getDiagnostics().filterId, `same filterId w=${w}`).toBe(lPanelFilterId);
        expect(document.getElementById(lPanelFilterId)).toBe(lPanelFilterNode);
        expect(gfx.getEncodeCount(), `0 PNG encodes w=${w}`).toBe(encodesAfterMount);
        const last = recordedShapes.at(-1)!;
        expect(last.shape.kind).toBe('l-panel');
        if (last.shape.kind === 'l-panel') {
          expect(last.shape.armWidthPx).toBeCloseTo(computeRegionASidebarArmX(w, 12), 6);
        }
      }

      // Mid-flight reversal: 12 -> 40 (re-open before settling) stays l-panel with 0 PNG encodes!
      dom.sheet.removeAttribute('data-sidebar-closed');
      setSidebarEdge(40);
      ro.trigger(leftPane, 40, 1002);
      ro.trigger(dom.sheet, 1911 - 40, 1002);
      raf!.flushAll(6);
      expect(regionA.style.height).toBe('1002px');
      expect(regionAHandle!.getDiagnostics().filterId).toBe(lPanelFilterId);
      expect(gfx.getEncodeCount()).toBe(encodesAfterMount);
      const revShape = recordedShapes.at(-1)!.shape;
      expect(revShape.kind).toBe('l-panel');
      if (revShape.kind === 'l-panel') {
        expect(revShape.armWidthPx).toBe(40);
      }

      // Resume full collapse all the way through sub-2px to 0 while animation is still running
      dom.sheet.setAttribute('data-sidebar-closed', 'true');
      let prevArmX = 40;
      for (const w of [12, 2, 1, 0.5, 0]) {
        setSidebarEdge(w);
        ro.trigger(leftPane, w, 1002);
        ro.trigger(dom.sheet, 1911 - w, 1002);
        raf!.flushAll(6);

        expect(regionA.style.height, `sub-2px collapse w=${w}`).toBe('1002px');
        expect(regionAHandle!.getDiagnostics().filterId, `same filterId w=${w}`).toBe(lPanelFilterId);
        expect(document.getElementById(lPanelFilterId)).toBe(lPanelFilterNode);
        expect(gfx.getEncodeCount(), `0 PNG encodes w=${w}`).toBe(encodesAfterMount);

        const last = recordedShapes.at(-1)!;
        expect(last.shape.kind, `stays l-panel at w=${w}`).toBe('l-panel');
        if (last.shape.kind === 'l-panel') {
          const expectedArmX = computeRegionASidebarArmX(w, 12);
          expect(last.shape.armWidthPx).toBeCloseTo(expectedArmX, 6);
          expect(last.shape.armWidthPx!).toBeLessThan(prevArmX);
          prevArmX = last.shape.armWidthPx!;
        }
      }
      expect(prevArmX).toBe(-12);

      // Now animation settles -> transitionend fires -> swaps l-panel -> rect (46px tall) ONLY NOW!
      animations = [];
      leftPane.dispatchEvent(new Event('transitionend'));
      raf!.flushAll(8);

      expect(regionA.style.height).toBe('46px');
      const settledShape = recordedShapes.at(-1)!;
      expect(settledShape.shape.kind).toBe('rect');
      expect(settledShape.height).toBe(46);

      // Expand start: remove data-sidebar-closed while edge is STILL 0 (or 0.5 < 2px!) ->
      // MUST immediately re-enter l-panel with invisible -r (-12) pre-warm!
      animations = [{ playState: 'running' }];
      setSidebarEdge(0.5);
      dom.sheet.removeAttribute('data-sidebar-closed');
      await flushMicrotasks(4);
      raf!.flushAll(8);

      expect(regionA.style.height).toBe('1002px');
      const prewarmShape = recordedShapes.at(-1)!;
      expect(prewarmShape.shape.kind).toBe('l-panel');
      if (prewarmShape.shape.kind === 'l-panel') {
        expect(prewarmShape.shape.armWidthPx).toBe(-12);
      }

      const expandFilterId = regionAHandle!.getDiagnostics().filterId;
      const encodesAfterExpandReentry = gfx.getEncodeCount();

      // Expand sweep: 1 -> 24 -> 257 updates in-place with 0 PNG encodes & identical filterId
      for (const w of [1, 24, 257]) {
        setSidebarEdge(w);
        ro.trigger(leftPane, w, 1002);
        ro.trigger(dom.sheet, 1911 - w, 1002);
        raf!.flushAll(6);

        expect(regionA.style.height, `expand w=${w}`).toBe('1002px');
        expect(regionAHandle!.getDiagnostics().filterId, `expand filterId w=${w}`).toBe(
          expandFilterId
        );
        expect(gfx.getEncodeCount(), `0 PNG encodes on expand w=${w}`).toBe(
          encodesAfterExpandReentry
        );
        const last = recordedShapes.at(-1)!;
        expect(last.shape.kind).toBe('l-panel');
        if (last.shape.kind === 'l-panel') {
          expect(last.shape.armWidthPx).toBeCloseTo(computeRegionASidebarArmX(w, 12), 6);
        }
      }

      ac.abort();
      raf!.flushAll();
      expect(document.getElementById(REGION_A_GLASS_ID)).toBeNull();
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
    } finally {
      ro.restore();
      gfx.restore();
    }
  });
});

describe('Swarm sticky toolbar hairline & Backdrop-Root-free conversation top-edge fade (adversarial)', () => {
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
      return `data:image/png;base64,${btoa(`top-fade-mock-${dataUrlSeq}`)}`;
    }) as unknown as typeof HTMLCanvasElement.prototype.toDataURL;

    return {
      restore(): void {
        HTMLCanvasElement.prototype.getContext = origGetContext;
        HTMLCanvasElement.prototype.toDataURL = origToDataURL;
      },
    };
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

  it('CSS invariants (raw & LightningCSS-minified): zero forbidden selectors/at-rules, Swarm toolbar box-shadow suppression + 1px stuck bottom hairline, backdrop-unlock mask-image: none, and top-only fade mask', () => {
    const rawNoComments = stripCssComments(REAL_THEME_CSS);
    const minified = new TextDecoder().decode(
      lightningTransform({
        filename: 'theme.css',
        code: Buffer.from(REAL_THEME_CSS, 'utf8'),
        minify: true,
      }).code
    );

    for (const [label, css] of [
      ['raw', rawNoComments],
      ['minified', minified],
    ] as const) {
      // 1. Global hard boundaries: zero @keyframes, @property, data-testid=, .agy-, or raw host selectors
      expect(css, `${label}: zero @keyframes`).not.toMatch(/@keyframes\b/i);
      expect(css, `${label}: zero @property`).not.toMatch(/@property\b/i);
      expect(css, `${label}: zero data-testid=`).not.toMatch(/data-testid\s*=/i);
      expect(css, `${label}: zero .agy-`).not.toMatch(/(?:^|[^\w-])\.agy-/);
      expect(css, `${label}: zero raw .toolbar selector`).not.toMatch(/(?:^|[^\w-])\.toolbar\b/);
      expect(css, `${label}: zero raw .raw-toolbar selector`).not.toMatch(/(?:^|[^\w-])\.raw-toolbar\b/);
      expect(css, `${label}: zero raw #board selector`).not.toMatch(/#board\b/);
      expect(css, `${label}: zero raw data-browser-hole`).not.toContain('data-browser-hole');

      const rules = extractCssRuleBlocks(css);

      // 2. Swarm sticky toolbar box-shadow suppression rule
      const toolbarShadowRule = rules.find(
        (r) =>
          /data-apogee-active\s*=\s*['"]?1['"]?/i.test(r.selector) &&
          /data-apogee-surface-role\s*=\s*['"]?sub-panel['"]?/i.test(r.selector) &&
          /data-apogee-stage-passthrough\s*=\s*['"]?1['"]?/i.test(r.selector) &&
          /\[data-apogee-swarm-toolbar\s*=\s*['"]?1['"]?\]/i.test(r.selector) &&
          !/::?after/i.test(r.selector) &&
          /(?:^|;)\s*box-shadow\s*:\s*none\s*!important\b/i.test(r.body)
      );
      expect(toolbarShadowRule, `${label}: Swarm toolbar box-shadow: none !important rule`).toBeDefined();

      // Verify live DOM scoping of the exact extracted :root[...] selector via querySelector
      // (avoids happy-dom's Element.matches() stale ancestor-attribute cache).
      expect(toolbarShadowRule!.selector, `${label}: single :root-scoped selector`).not.toContain(',');
      expect(toolbarShadowRule!.selector, `${label}: starts with :root`).toMatch(/^:root\[/);
      const tb = document.createElement('div');
      tb.setAttribute('data-apogee-swarm-toolbar', '1');
      document.body.appendChild(tb);

      document.documentElement.setAttribute('data-apogee-active', '1');
      document.documentElement.setAttribute('data-apogee-surface-role', 'sub-panel');
      document.documentElement.setAttribute('data-apogee-stage-passthrough', '1');
      expect(
        document.querySelector(toolbarShadowRule!.selector),
        `${label}: matches active sub-panel passthrough`
      ).toBe(tb);

      document.documentElement.setAttribute('data-apogee-surface-role', 'primary');
      expect(
        document.querySelector(toolbarShadowRule!.selector),
        `${label}: MUST NOT match primary role`
      ).toBeNull();

      document.documentElement.setAttribute('data-apogee-surface-role', 'sub-panel');
      document.documentElement.removeAttribute('data-apogee-stage-passthrough');
      expect(
        document.querySelector(toolbarShadowRule!.selector),
        `${label}: MUST NOT match without passthrough`
      ).toBeNull();

      // 3. Swarm sticky toolbar stuck-state 1px bottom hairline ::after rule
      const toolbarStuckAfterRule = rules.find(
        (r) =>
          /data-apogee-active\s*=\s*['"]?1['"]?/i.test(r.selector) &&
          /data-apogee-surface-role\s*=\s*['"]?sub-panel['"]?/i.test(r.selector) &&
          /data-apogee-stage-passthrough\s*=\s*['"]?1['"]?/i.test(r.selector) &&
          /\[data-apogee-swarm-toolbar\s*=\s*['"]?1['"]?\]/i.test(r.selector) &&
          /\[data-apogee-swarm-toolbar-stuck\s*=\s*['"]?1['"]?\]/i.test(r.selector) &&
          /::?after\s*$/i.test(r.selector)
      );
      expect(toolbarStuckAfterRule, `${label}: Swarm toolbar stuck ::after rule`).toBeDefined();
      expect(toolbarStuckAfterRule!.selector, `${label}: single :root-scoped stuck selector`).not.toContain(',');
      expect(toolbarStuckAfterRule!.selector, `${label}: starts with :root`).toMatch(/^:root\[/);
      expect(toolbarStuckAfterRule!.body, `${label}: bottom: -1px !important`).toMatch(
        /(?:^|;)\s*bottom\s*:\s*-1px\s*!important/i
      );
      expect(toolbarStuckAfterRule!.body, `${label}: height: 1px !important`).toMatch(
        /(?:^|;)\s*height\s*:\s*1px\s*!important/i
      );
      expect(toolbarStuckAfterRule!.body, `${label}: left: -100vmax !important`).toMatch(
        /(?:^|;)\s*left\s*:\s*-100vmax\s*!important/i
      );
      expect(toolbarStuckAfterRule!.body, `${label}: right: -100vmax !important`).toMatch(
        /(?:^|;)\s*right\s*:\s*-100vmax\s*!important/i
      );
      expect(toolbarStuckAfterRule!.body, `${label}: background: var(--sw-line) !important`).toMatch(
        /(?:^|;)\s*background\s*:\s*var\(\s*--sw-line\s*\)\s*!important/i
      );
      expect(toolbarStuckAfterRule!.body, `${label}: pointer-events: none !important`).toMatch(
        /(?:^|;)\s*pointer-events\s*:\s*none\s*!important/i
      );

      // Verify unstuck toolbar does NOT match ::after base selector while stuck toolbar DOES
      const stuckBaseSel = toolbarStuckAfterRule!.selector.replace(/::?after\s*$/i, '').trim();
      document.documentElement.setAttribute('data-apogee-stage-passthrough', '1');
      expect(
        document.querySelector(stuckBaseSel),
        `${label}: unstuck toolbar MUST NOT match stuck rule`
      ).toBeNull();
      tb.setAttribute('data-apogee-swarm-toolbar-stuck', '1');
      expect(
        document.querySelector(stuckBaseSel),
        `${label}: stuck toolbar MUST match stuck rule`
      ).toBe(tb);
      document.documentElement.setAttribute('data-apogee-surface-role', 'primary');
      expect(
        document.querySelector(stuckBaseSel),
        `${label}: stuck toolbar MUST NOT match primary role`
      ).toBeNull();
      document.body.replaceChildren();
      document.documentElement.removeAttribute('data-apogee-active');
      document.documentElement.removeAttribute('data-apogee-surface-role');
      document.documentElement.removeAttribute('data-apogee-stage-passthrough');

      // 4. [data-apogee-backdrop-unlock='1'] keeps isolation: auto !important and mask-image: none !important
      const unlockRule = rules.find(
        (r) =>
          /\[data-apogee-backdrop-unlock\s*=\s*['"]?1['"]?\]/i.test(r.selector) &&
          /(?:^|;)\s*isolation\s*:\s*auto\s*!important/i.test(r.body) &&
          /(?:^|;)\s*mask-image\s*:\s*none\s*!important/i.test(r.body)
      );
      expect(unlockRule, `${label}: backdrop-unlock isolation: auto & mask-image: none`).toBeDefined();

      for (const r of rules) {
        if (/data-apogee-backdrop-unlock/i.test(r.selector)) {
          expect(
            r.body,
            `${label}: backdrop-unlock MUST NEVER apply a gradient mask (${r.selector})`
          ).not.toMatch(/linear-gradient/i);
        }
      }

      // 5. [data-apogee-top-fade='1'] applies top-only linear-gradient mask (zero bottom fade!)
      const topFadeRule = rules.find(
        (r) =>
          /\[data-apogee-top-fade\s*=\s*['"]?1['"]?\]/i.test(r.selector) &&
          /(?:^|;)\s*(?:-webkit-)?mask-image\s*:\s*linear-gradient\(/i.test(r.body)
      );
      expect(topFadeRule, `${label}: [data-apogee-top-fade='1'] mask-image rule`).toBeDefined();

      if (label === 'raw') {
        expect(topFadeRule!.body).toMatch(
          /(?:^|;)\s*mask-image\s*:\s*linear-gradient\(\s*to bottom\s*,\s*transparent\s+var\(\s*--apogee-top-fade-start\s*,\s*0px\s*\)\s*,\s*#000\s+var\(\s*--apogee-top-fade-end\s*,\s*28px\s*\)\s*\)\s*!important/i
        );
      } else {
        // LightningCSS may omit default `to bottom`, shorten `0px` -> `0`, and `transparent` -> `#0000`
        const maskMatch = topFadeRule!.body.match(/(?:^|;)\s*mask-image\s*:\s*([^;]+)\s*!important/i);
        expect(maskMatch, `${label}: minified mask-image !important declaration`).not.toBeNull();
        const maskVal = maskMatch![1];
        expect(maskVal).toMatch(/^linear-gradient\(/i);
        expect(maskVal).toContain('var(--apogee-top-fade-start');
        expect(maskVal).toContain('var(--apogee-top-fade-end');
        // Top fade ONLY: verify there is NO bottom transparent stop after the opaque #000 stop
        expect(maskVal).not.toMatch(/to top/i);
        const endIdx = maskVal.indexOf('--apogee-top-fade-end');
        const trailing = maskVal.slice(endIdx);
        expect(trailing, `${label}: zero bottom transparent stop after --apogee-top-fade-end`).not.toMatch(
          /transparent|#0000|rgba\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0\s*\)/i
        );
      }
    }
  });

  it('Swarm sticky toolbar (sub-panel): stamps toolbar attr, tracks live .stuck toggles microtask-fast without MO loops, ignores decoys, and leaves 0 residue on stage none & abort', async () => {
    const board = document.createElement('div');
    board.id = 'board';
    const main = document.createElement('main');
    main.className = 'main';
    const tabFeed = document.createElement('section');
    tabFeed.id = 'tab-feed';
    const toolbar = document.createElement('div');
    toolbar.className = 'toolbar';
    const feed = document.createElement('div');
    feed.id = 'feed';
    tabFeed.append(toolbar, feed);

    const rawToolbar = document.createElement('div');
    rawToolbar.className = 'raw-toolbar stuck';
    const ownedToolbar = document.createElement('div');
    ownedToolbar.className = 'toolbar stuck';
    ownedToolbar.setAttribute('data-apogee-owned', '1');
    main.append(tabFeed, rawToolbar, ownedToolbar);
    board.appendChild(main);

    const orphanToolbar = document.createElement('div');
    orphanToolbar.className = 'toolbar stuck';

    document.body.append(board, orphanToolbar);

    const cfg = makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } });
    const h = trackHarness({ config: cfg, surfaceRole: 'sub-panel' });
    const collectToolbarsSpy = vi.spyOn(h.host, 'collectSwarmToolbars');
    const ac = trackAc();

    themeOpticsPlugin.mount(h.ctx, ac.signal);
    await flushMicrotasks(8);

    // Initial unstuck state
    expect(document.documentElement.getAttribute('data-apogee-surface-role')).toBe('sub-panel');
    expect(document.documentElement.getAttribute('data-apogee-stage-passthrough')).toBe('1');
    expect(toolbar.getAttribute('data-apogee-swarm-toolbar')).toBe('1');
    expect(toolbar.getAttribute('data-apogee-swarm-toolbar-stuck')).toBeNull();

    // Decoys MUST remain untouched
    for (const decoy of [rawToolbar, ownedToolbar, orphanToolbar]) {
      expect(decoy.getAttribute('data-apogee-swarm-toolbar')).toBeNull();
      expect(decoy.getAttribute('data-apogee-swarm-toolbar-stuck')).toBeNull();
    }

    // Zero infinite MO loop after initial mount
    const callsAfterMount = collectToolbarsSpy.mock.calls.length;
    await flushMicrotasks(12);
    expect(collectToolbarsSpy.mock.calls.length).toBe(callsAfterMount);

    // Dynamically toggle .stuck ON -> stamped microtask-fast without needing rAF & without infinite MO loop!
    toolbar.classList.add('stuck');
    await flushMicrotasks(6);
    expect(toolbar.getAttribute('data-apogee-swarm-toolbar')).toBe('1');
    expect(toolbar.getAttribute('data-apogee-swarm-toolbar-stuck')).toBe('1');

    const callsAfterStuckOn = collectToolbarsSpy.mock.calls.length;
    await flushMicrotasks(12);
    expect(collectToolbarsSpy.mock.calls.length).toBe(callsAfterStuckOn);

    // Dynamically toggle .stuck OFF -> removes stuck attr while keeping data-apogee-swarm-toolbar="1"
    toolbar.classList.remove('stuck');
    await flushMicrotasks(6);
    expect(toolbar.getAttribute('data-apogee-swarm-toolbar')).toBe('1');
    expect(toolbar.getAttribute('data-apogee-swarm-toolbar-stuck')).toBeNull();

    const callsAfterStuckOff = collectToolbarsSpy.mock.calls.length;
    await flushMicrotasks(12);
    expect(collectToolbarsSpy.mock.calls.length).toBe(callsAfterStuckOff);

    // Re-add .stuck -> verify stage -> none strips BOTH attrs and ignores further toggles
    toolbar.classList.add('stuck');
    await flushMicrotasks(6);
    expect(toolbar.getAttribute('data-apogee-swarm-toolbar-stuck')).toBe('1');

    const noneCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } });
    h.setConfig(noneCfg);
    themeOpticsPlugin.onConfig?.(noneCfg);
    await flushMicrotasks(8);
    expect(toolbar.getAttribute('data-apogee-swarm-toolbar')).toBeNull();
    expect(toolbar.getAttribute('data-apogee-swarm-toolbar-stuck')).toBeNull();

    toolbar.classList.remove('stuck');
    toolbar.classList.add('stuck');
    await flushMicrotasks(6);
    expect(toolbar.getAttribute('data-apogee-swarm-toolbar')).toBeNull();
    expect(toolbar.getAttribute('data-apogee-swarm-toolbar-stuck')).toBeNull();

    // Re-enable stage -> restores both attrs, then ac.abort() leaves 0 residue & ignores post-abort toggles
    h.setConfig(cfg);
    themeOpticsPlugin.onConfig?.(cfg);
    await flushMicrotasks(8);
    expect(toolbar.getAttribute('data-apogee-swarm-toolbar')).toBe('1');
    expect(toolbar.getAttribute('data-apogee-swarm-toolbar-stuck')).toBe('1');

    ac.abort();
    await flushMicrotasks(8);
    expect(toolbar.getAttribute('data-apogee-swarm-toolbar')).toBeNull();
    expect(toolbar.getAttribute('data-apogee-swarm-toolbar-stuck')).toBeNull();

    toolbar.classList.remove('stuck');
    toolbar.classList.add('stuck');
    await flushMicrotasks(6);
    expect(toolbar.getAttribute('data-apogee-swarm-toolbar')).toBeNull();
    expect(toolbar.getAttribute('data-apogee-swarm-toolbar-stuck')).toBeNull();
  });

  it('Swarm sticky toolbar (sub-panel): STILL stamps data-apogee-swarm-toolbar and tracks .stuck even when zero clip panes exist yet', async () => {
    // Minimal Swarm DOM with NO #feed and NO #tab-overview/#tab-members/#tab-graph/#tab-raw
    const board = document.createElement('div');
    board.id = 'board';
    const main = document.createElement('main');
    main.className = 'main';
    const tabFeed = document.createElement('section');
    tabFeed.id = 'tab-feed';
    const toolbar = document.createElement('div');
    toolbar.className = 'toolbar';
    tabFeed.appendChild(toolbar);
    main.appendChild(tabFeed);
    board.appendChild(main);
    document.body.appendChild(board);

    const cfg = makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } });
    const h = trackHarness({ config: cfg, surfaceRole: 'sub-panel' });
    expect(h.host.collectSwarmStickyClipTargets().headerClipTargets).toEqual([]);
    expect(h.host.collectSwarmStickyClipTargets().toolbarClipTargets).toEqual([]);

    const ac = trackAc();
    themeOpticsPlugin.mount(h.ctx, ac.signal);
    await flushMicrotasks(8);

    expect(toolbar.getAttribute('data-apogee-swarm-toolbar')).toBe('1');
    expect(toolbar.getAttribute('data-apogee-swarm-toolbar-stuck')).toBeNull();

    toolbar.classList.add('stuck');
    await flushMicrotasks(6);
    expect(toolbar.getAttribute('data-apogee-swarm-toolbar')).toBe('1');
    expect(toolbar.getAttribute('data-apogee-swarm-toolbar-stuck')).toBe('1');

    ac.abort();
    await flushMicrotasks(6);
    expect(toolbar.getAttribute('data-apogee-swarm-toolbar')).toBeNull();
    expect(toolbar.getAttribute('data-apogee-swarm-toolbar-stuck')).toBeNull();
  });

  it('Conversation top-edge fade (primary): handles Cases A-E (scrollTop=0 crisp, <28px progressive ramp, scrolled top-only fade + [12,64] custom mask clamping, Backdrop-Root-free User Message Bubble child forwarding with negative startPx, zero MO/collector rescans, and 0-residue teardown)', async () => {
    const gfx = installWebgl2And2DMock();
    try {
      const dom = mountAntigravityWorkbenchDom();
      const vp = dom.autoScroll;
      vp.replaceChildren();
      mockRect(vp, { top: 75, left: 316, width: 1595, height: 900 });

      let currentScrollTop = 0;
      Object.defineProperty(vp, 'scrollTop', {
        configurable: true,
        get: () => currentScrollTop,
        set: (v: number) => {
          currentScrollTop = v;
        },
      });

      // Realistic nested wrapper inside autoscroll-viewport (MUST NEVER receive data-apogee-top-fade!)
      const scrollContent = document.createElement('div');
      scrollContent.className = 'flex flex-col';

      // Turn 1: Tall non-glass agent response
      const agentTurn1 = document.createElement('div');
      agentTurn1.setAttribute('data-testid', 'agent-response');
      agentTurn1.textContent = 'Long assistant turn';

      // Turn 2: User message containing uploaded-media sibling + Soft Glass user-message-bubble
      const userTurn = document.createElement('div');
      userTurn.setAttribute('data-testid', 'user-message');
      const mediaThumb = document.createElement('div');
      mediaThumb.setAttribute('data-testid', 'uploaded-media-thumbnail');
      const bubble = document.createElement('div');
      bubble.setAttribute('data-testid', 'user-message-bubble');
      bubble.style.borderRadius = '20px';
      const bubbleContent = document.createElement('div');
      bubbleContent.setAttribute('data-testid', 'user-message-content');
      bubbleContent.textContent = 'User prompt inside glass bubble';
      bubble.appendChild(bubbleContent);
      userTurn.append(mediaThumb, bubble);

      // Turn 3: Mid-viewport agent response (well below top 28px)
      const agentTurn2 = document.createElement('div');
      agentTurn2.setAttribute('data-testid', 'agent-response');
      agentTurn2.textContent = 'Mid viewport reply';

      // Turn 4: Bottom-edge agent response (near bottom of viewport y=860..970 — MUST NEVER fade!)
      const agentTurnBottom = document.createElement('div');
      agentTurnBottom.setAttribute('data-testid', 'agent-response');
      agentTurnBottom.textContent = 'Bottom edge reply';

      scrollContent.append(agentTurn1, userTurn, agentTurn2, agentTurnBottom);
      vp.appendChild(scrollContent);

      // Initial layout at scrollTop = 0
      mockRect(scrollContent, { top: 75, left: 480, width: 800, height: 1100 });
      mockRect(agentTurn1, { top: 75, left: 480, width: 800, height: 460 });
      mockRect(userTurn, { top: 550, left: 480, width: 800, height: 150 });
      mockRect(mediaThumb, { top: 550, left: 480, width: 120, height: 42 });
      mockRect(bubble, { top: 600, left: 520, width: 720, height: 100 });
      mockRect(bubbleContent, { top: 614, left: 536, width: 688, height: 72 });
      mockRect(agentTurn2, { top: 720, left: 480, width: 800, height: 120 });
      mockRect(agentTurnBottom, { top: 860, left: 480, width: 800, height: 110 });

      const cfg = makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } });
      const h = trackHarness({ config: cfg });
      const ac = trackAc();

      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(12);
      await flushMicrotasks(6);

      // Ensure Soft Glass leaf-plate + local point-light canvas are mounted on bubble
      expect(bubble.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      const bubblePlate = bubble.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]')!;
      expect(bubblePlate).not.toBeNull();

      const engine = getSharedSoftGlassEngine(document);
      try {
        engine.setPointLightCursor(600, 640, true, true);
        raf!.flushAll(6);
      } finally {
        releaseSharedSoftGlassEngine(document);
      }

      const bubbleLight = bubble.querySelector<HTMLCanvasElement>(':scope > .sg-point-light-local')!;
      expect(bubbleLight).not.toBeNull();

      mockRect(bubblePlate, { top: 600, left: 520, width: 720, height: 100 });
      mockRect(bubbleLight, { top: 594, left: 514, width: 732, height: 112 });

      const dispatchScroll = async () => {
        vp.dispatchEvent(new Event('scroll'));
        raf!.flushAll(6);
        await flushMicrotasks(6);
      };

      // =========================================================================
      // Case A: scrollTop = 0 -> ZERO elements receive data-apogee-top-fade
      // =========================================================================
      expect(document.querySelectorAll('[data-apogee-top-fade]')).toHaveLength(0);
      await dispatchScroll();
      expect(document.querySelectorAll('[data-apogee-top-fade]')).toHaveLength(0);

      // =========================================================================
      // Case B: scrollTop = 10 (< 28px progressive ramp)
      // =========================================================================
      currentScrollTop = 10;
      mockRect(scrollContent, { top: 65, left: 480, width: 800, height: 1100 });
      mockRect(agentTurn1, { top: 65, left: 480, width: 800, height: 460 });
      await dispatchScroll();

      expect(vp.getAttribute('data-apogee-top-fade')).toBeNull();
      expect(scrollContent.getAttribute('data-apogee-top-fade')).toBeNull();
      expect(agentTurn1.getAttribute('data-apogee-top-fade')).toBe('1');
      const bStart = Number.parseFloat(agentTurn1.style.getPropertyValue('--apogee-top-fade-start'));
      const bEnd = Number.parseFloat(agentTurn1.style.getPropertyValue('--apogee-top-fade-end'));
      expect(bStart).toBeCloseTo(10, 4);
      expect(bEnd).toBeCloseTo(20, 4);
      expect(bEnd - bStart).toBeCloseTo(10, 4);
      expect(agentTurn2.getAttribute('data-apogee-top-fade')).toBeNull();
      expect(agentTurnBottom.getAttribute('data-apogee-top-fade')).toBeNull();

      // =========================================================================
      // Case C: scrollTop = 275 (scrolled past top + custom inline mask clamping)
      // =========================================================================
      currentScrollTop = 275;
      mockRect(scrollContent, { top: -200, left: 480, width: 800, height: 1170 });
      mockRect(agentTurn1, { top: -200, left: 480, width: 800, height: 460 }); // bottom = 260
      mockRect(userTurn, { top: 270, left: 480, width: 800, height: 140 });
      mockRect(mediaThumb, { top: 270, left: 480, width: 120, height: 30 });
      mockRect(bubble, { top: 305, left: 520, width: 720, height: 100 });
      mockRect(bubblePlate, { top: 305, left: 520, width: 720, height: 100 });
      mockRect(bubbleLight, { top: 299, left: 514, width: 732, height: 112 });
      mockRect(bubbleContent, { top: 319, left: 536, width: 688, height: 72 });
      mockRect(agentTurn2, { top: 430, left: 480, width: 800, height: 420 }); // well below 103
      mockRect(agentTurnBottom, { top: 860, left: 480, width: 800, height: 110 }); // near bottom edge 860..970
      await dispatchScroll();

      expect(agentTurn1.getAttribute('data-apogee-top-fade')).toBe('1');
      expect(agentTurn1.style.getPropertyValue('--apogee-top-fade-start')).toBe('275px');
      expect(agentTurn1.style.getPropertyValue('--apogee-top-fade-end')).toBe('303px');

      // Non-straddling elements below vpTop+28 AND bottom-edge element MUST NOT receive top-fade
      for (const crispEl of [vp, scrollContent, userTurn, bubble, bubblePlate, bubbleLight, bubbleContent, agentTurn2, agentTurnBottom]) {
        expect(crispEl.getAttribute('data-apogee-top-fade')).toBeNull();
      }

      // Custom inline host mask span: 36px -> honored
      vp.style.maskImage = 'linear-gradient(transparent, black 36px)';
      await dispatchScroll();
      expect(agentTurn1.style.getPropertyValue('--apogee-top-fade-start')).toBe('275px');
      expect(agentTurn1.style.getPropertyValue('--apogee-top-fade-end')).toBe('311px');

      // Custom inline host mask span: 200px -> clamped to max 64px
      vp.style.maskImage = 'linear-gradient(transparent, black 200px)';
      await dispatchScroll();
      expect(agentTurn1.style.getPropertyValue('--apogee-top-fade-start')).toBe('275px');
      expect(agentTurn1.style.getPropertyValue('--apogee-top-fade-end')).toBe('339px');

      // Custom inline host mask span: 4px -> clamped to min 12px
      vp.style.maskImage = 'linear-gradient(transparent, black 4px)';
      await dispatchScroll();
      expect(agentTurn1.style.getPropertyValue('--apogee-top-fade-start')).toBe('275px');
      expect(agentTurn1.style.getPropertyValue('--apogee-top-fade-end')).toBe('287px');

      // Clear custom inline mask -> restores default 28px
      vp.style.maskImage = '';
      await dispatchScroll();
      expect(agentTurn1.style.getPropertyValue('--apogee-top-fade-start')).toBe('275px');
      expect(agentTurn1.style.getPropertyValue('--apogee-top-fade-end')).toBe('303px');

      // =========================================================================
      // Case D: User Message Bubble straddling [75, 103] — CRITICAL Backdrop-Root Anti-Regression!
      // =========================================================================
      currentScrollTop = 520;
      mockRect(scrollContent, { top: -445, left: 480, width: 800, height: 1400 });
      mockRect(agentTurn1, { top: -445, left: 480, width: 800, height: 460 }); // bottom = 15 (exited above 75)
      mockRect(userTurn, { top: 24, left: 480, width: 800, height: 144 }); // 24..168
      mockRect(mediaThumb, { top: 24, left: 480, width: 120, height: 38 }); // 24..62 (above 75)
      mockRect(bubble, { top: 68, left: 520, width: 720, height: 100 }); // 68..168 (straddles 75..103)
      mockRect(bubblePlate, { top: 68, left: 520, width: 720, height: 100 }); // start=7, end=35
      mockRect(bubbleLight, { top: 62, left: 514, width: 732, height: 112 }); // start=13, end=41
      mockRect(bubbleContent, { top: 82, left: 536, width: 688, height: 72 }); // starts inside [75,103]: start=-7, end=21!
      mockRect(agentTurn2, { top: 200, left: 480, width: 800, height: 420 });
      mockRect(agentTurnBottom, { top: 860, left: 480, width: 800, height: 110 });
      await dispatchScroll();

      // ZERO Backdrop Root above [data-apogee-glass-plate="1"]!
      let ancestor: HTMLElement | null = bubblePlate.parentElement;
      while (ancestor) {
        expect(
          ancestor.getAttribute('data-apogee-top-fade'),
          `ancestor ${ancestor.tagName}#${ancestor.id}[data-testid=${ancestor.getAttribute('data-testid')}] MUST NOT receive data-apogee-top-fade`
        ).toBeNull();
        ancestor = ancestor.parentElement;
      }
      expect(vp.getAttribute('data-apogee-top-fade')).toBeNull();
      expect(scrollContent.getAttribute('data-apogee-top-fade')).toBeNull();
      expect(userTurn.getAttribute('data-apogee-top-fade')).toBeNull();
      expect(bubble.getAttribute('data-apogee-top-fade')).toBeNull();

      // Previous exited turn and exited media thumbnail MUST NOT keep stale fades
      expect(agentTurn1.getAttribute('data-apogee-top-fade')).toBeNull();
      expect(agentTurn1.style.getPropertyValue('--apogee-top-fade-start')).toBe('');
      expect(mediaThumb.getAttribute('data-apogee-top-fade')).toBeNull();

      // Fade IS forwarded strictly onto straddling direct children of bubble host (including negative startPx!)
      expect(bubblePlate.getAttribute('data-apogee-top-fade')).toBe('1');
      expect(bubblePlate.style.getPropertyValue('--apogee-top-fade-start')).toBe('7px');
      expect(bubblePlate.style.getPropertyValue('--apogee-top-fade-end')).toBe('35px');

      expect(bubbleLight.getAttribute('data-apogee-top-fade')).toBe('1');
      expect(bubbleLight.style.getPropertyValue('--apogee-top-fade-start')).toBe('13px');
      expect(bubbleLight.style.getPropertyValue('--apogee-top-fade-end')).toBe('41px');

      expect(bubbleContent.getAttribute('data-apogee-top-fade')).toBe('1');
      expect(bubbleContent.style.getPropertyValue('--apogee-top-fade-start')).toBe('-7px');
      expect(bubbleContent.style.getPropertyValue('--apogee-top-fade-end')).toBe('21px');

      // Case D2: Both uploaded-media sibling AND bubble straddle [75, 103], while bubbleContent sits below 103
      currentScrollTop = 492;
      mockRect(userTurn, { top: 50, left: 480, width: 800, height: 146 });
      mockRect(mediaThumb, { top: 50, left: 480, width: 120, height: 42 }); // 50..92 -> start=25, end=53
      mockRect(bubble, { top: 96, left: 520, width: 720, height: 100 }); // 96..196
      mockRect(bubblePlate, { top: 96, left: 520, width: 720, height: 100 }); // start=-21, end=7
      mockRect(bubbleLight, { top: 90, left: 514, width: 732, height: 112 }); // start=-15, end=13
      mockRect(bubbleContent, { top: 110, left: 536, width: 688, height: 72 }); // 110..182 (below 103!)
      await dispatchScroll();

      expect(userTurn.getAttribute('data-apogee-top-fade')).toBeNull();
      expect(bubble.getAttribute('data-apogee-top-fade')).toBeNull();
      expect(mediaThumb.getAttribute('data-apogee-top-fade')).toBe('1');
      expect(mediaThumb.style.getPropertyValue('--apogee-top-fade-start')).toBe('25px');
      expect(mediaThumb.style.getPropertyValue('--apogee-top-fade-end')).toBe('53px');
      expect(bubblePlate.getAttribute('data-apogee-top-fade')).toBe('1');
      expect(bubblePlate.style.getPropertyValue('--apogee-top-fade-start')).toBe('-21px');
      expect(bubblePlate.style.getPropertyValue('--apogee-top-fade-end')).toBe('7px');
      expect(bubbleLight.getAttribute('data-apogee-top-fade')).toBe('1');
      expect(bubbleLight.style.getPropertyValue('--apogee-top-fade-start')).toBe('-15px');
      expect(bubbleLight.style.getPropertyValue('--apogee-top-fade-end')).toBe('13px');
      expect(bubbleContent.getAttribute('data-apogee-top-fade')).toBeNull();
      expect(bubbleContent.style.getPropertyValue('--apogee-top-fade-start')).toBe('');

      // Case D3: Scroll further so bubble exits completely above vpTop -> stripped immediately from ALL children
      currentScrollTop = 760;
      mockRect(userTurn, { top: -180, left: 480, width: 800, height: 144 });
      mockRect(mediaThumb, { top: -180, left: 480, width: 120, height: 42 });
      mockRect(bubble, { top: -120, left: 520, width: 720, height: 100 });
      mockRect(bubblePlate, { top: -120, left: 520, width: 720, height: 100 });
      mockRect(bubbleLight, { top: -126, left: 514, width: 732, height: 112 });
      mockRect(bubbleContent, { top: -106, left: 536, width: 688, height: 72 });
      mockRect(agentTurn2, { top: 20, left: 480, width: 800, height: 420 });
      await dispatchScroll();

      for (const el of [mediaThumb, bubble, bubblePlate, bubbleLight, bubbleContent]) {
        expect(el.getAttribute('data-apogee-top-fade')).toBeNull();
        expect(el.style.getPropertyValue('--apogee-top-fade-start')).toBe('');
        expect(el.style.getPropertyValue('--apogee-top-fade-end')).toBe('');
      }
      expect(agentTurn2.getAttribute('data-apogee-top-fade')).toBe('1');

      // Case D4: Scroll bubble back into [75, 103] and then drop it below vpTop+28 -> stripped immediately
      currentScrollTop = 520;
      mockRect(userTurn, { top: 24, left: 480, width: 800, height: 144 });
      mockRect(bubble, { top: 68, left: 520, width: 720, height: 100 });
      mockRect(bubblePlate, { top: 68, left: 520, width: 720, height: 100 });
      mockRect(bubbleLight, { top: 62, left: 514, width: 732, height: 112 });
      mockRect(bubbleContent, { top: 82, left: 536, width: 688, height: 72 });
      mockRect(agentTurn2, { top: 200, left: 480, width: 800, height: 420 });
      await dispatchScroll();
      expect(bubblePlate.getAttribute('data-apogee-top-fade')).toBe('1');
      expect(bubbleContent.getAttribute('data-apogee-top-fade')).toBe('1');

      currentScrollTop = 440;
      mockRect(userTurn, { top: 120, left: 480, width: 800, height: 144 });
      mockRect(bubble, { top: 120, left: 520, width: 720, height: 100 });
      mockRect(bubblePlate, { top: 120, left: 520, width: 720, height: 100 });
      mockRect(bubbleLight, { top: 114, left: 514, width: 732, height: 112 });
      mockRect(bubbleContent, { top: 134, left: 536, width: 688, height: 72 });
      await dispatchScroll();

      for (const el of [bubble, bubblePlate, bubbleLight, bubbleContent]) {
        expect(el.getAttribute('data-apogee-top-fade')).toBeNull();
        expect(el.style.getPropertyValue('--apogee-top-fade-start')).toBe('');
        expect(el.style.getPropertyValue('--apogee-top-fade-end')).toBe('');
      }

      // =========================================================================
      // Case E: Repeated scroll events -> ZERO full-collector rescans / MO loops,
      //         plus zero-residue teardown on stage -> none AND ac.abort()
      // =========================================================================
      currentScrollTop = 275;
      mockRect(scrollContent, { top: -200, left: 480, width: 800, height: 1170 });
      mockRect(agentTurn1, { top: -200, left: 480, width: 800, height: 460 });
      await dispatchScroll();
      expect(agentTurn1.getAttribute('data-apogee-top-fade')).toBe('1');

      const glassCollectSpy = vi.spyOn(h.host, 'collectSoftGlassTargets');
      const clearCollectSpy = vi.spyOn(h.host, 'collectCanvasBackdropClearTargets');
      const fadeVpCollectSpy = vi.spyOn(h.host, 'collectConversationTopFadeViewports');

      for (let step = 1; step <= 5; step += 1) {
        currentScrollTop = 275 + step;
        mockRect(agentTurn1, { top: -200 - step, left: 480, width: 800, height: 460 });
        await dispatchScroll();
      }
      await flushMicrotasks(12);

      expect(agentTurn1.style.getPropertyValue('--apogee-top-fade-start')).toBe('280px');
      expect(agentTurn1.style.getPropertyValue('--apogee-top-fade-end')).toBe('308px');
      expect(glassCollectSpy).not.toHaveBeenCalled();
      expect(clearCollectSpy).not.toHaveBeenCalled();
      expect(fadeVpCollectSpy).not.toHaveBeenCalled();

      // Switch stage to { kind: 'none' } -> removes EVERY top-fade attribute and CSS var
      const noneCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } });
      h.setConfig(noneCfg);
      themeOpticsPlugin.onConfig?.(noneCfg);
      raf!.flushAll(6);
      await flushMicrotasks(6);

      expect(document.querySelectorAll('[data-apogee-top-fade]')).toHaveLength(0);
      for (const el of [agentTurn1, mediaThumb, bubblePlate, bubbleLight, bubbleContent, agentTurn2]) {
        expect(el.style.getPropertyValue('--apogee-top-fade-start')).toBe('');
        expect(el.style.getPropertyValue('--apogee-top-fade-end')).toBe('');
      }

      // Scrolling while stage is 'none' MUST NOT re-apply fades
      await dispatchScroll();
      expect(document.querySelectorAll('[data-apogee-top-fade]')).toHaveLength(0);

      // Re-enable stage -> top-fade resumes; then ac.abort() -> zero residue & post-abort scroll does nothing
      h.setConfig(cfg);
      themeOpticsPlugin.onConfig?.(cfg);
      raf!.flushAll(8);
      await flushMicrotasks(6);
      await dispatchScroll();
      expect(agentTurn1.getAttribute('data-apogee-top-fade')).toBe('1');

      ac.abort();
      raf!.flushAll(8);
      await flushMicrotasks(6);

      expect(document.querySelectorAll('[data-apogee-top-fade]')).toHaveLength(0);
      for (const el of [agentTurn1, mediaThumb, bubblePlate, bubbleLight, bubbleContent, agentTurn2]) {
        expect(el.style.getPropertyValue('--apogee-top-fade-start')).toBe('');
        expect(el.style.getPropertyValue('--apogee-top-fade-end')).toBe('');
      }

      // Post-abort scroll events MUST do nothing
      currentScrollTop = 290;
      mockRect(agentTurn1, { top: -215, left: 480, width: 800, height: 460 });
      await dispatchScroll();
      expect(document.querySelectorAll('[data-apogee-top-fade]')).toHaveLength(0);
      expect(agentTurn1.style.getPropertyValue('--apogee-top-fade-start')).toBe('');
      expect(agentTurn1.style.getPropertyValue('--apogee-top-fade-end')).toBe('');
    } finally {
      gfx.restore();
    }
  });

  it('Conversation top-edge fade (primary): handles independent multiple viewports (main + subagent), strips fade when scrolling back to scrollTop=0, and ignores [data-browser-hole="true"] viewports', async () => {
    const dom = mountAntigravityWorkbenchDom();
    const mainVp = dom.autoScroll;
    mainVp.replaceChildren();
    mockRect(mainVp, { top: 75, left: 316, width: 780, height: 900 });
    let mainScrollTop = 180;
    Object.defineProperty(mainVp, 'scrollTop', {
      configurable: true,
      get: () => mainScrollTop,
      set: (v: number) => {
        mainScrollTop = v;
      },
    });
    const mainTurn = document.createElement('div');
    mainTurn.setAttribute('data-testid', 'agent-response');
    mockRect(mainTurn, { top: -105, left: 340, width: 700, height: 320 }); // straddles 75..103 -> 180..208
    mainVp.appendChild(mainTurn);

    // Subagent pane viewport (starts at scrollTop = 0)
    const subVp = document.createElement('div');
    subVp.setAttribute('data-testid', 'autoscroll-viewport');
    mockRect(subVp, { top: 120, left: 1120, width: 760, height: 850 });
    let subScrollTop = 0;
    Object.defineProperty(subVp, 'scrollTop', {
      configurable: true,
      get: () => subScrollTop,
      set: (v: number) => {
        subScrollTop = v;
      },
    });
    const subTurn = document.createElement('div');
    subTurn.setAttribute('data-testid', 'agent-response');
    mockRect(subTurn, { top: 120, left: 1140, width: 700, height: 320 });
    subVp.appendChild(subTurn);
    dom.mainBody.appendChild(subVp);

    // Active browser-hole viewport (scrolled, yet MUST be ignored!)
    const holeWrap = document.createElement('div');
    holeWrap.setAttribute('data-browser-hole', 'true');
    const holeVp = document.createElement('div');
    holeVp.setAttribute('data-testid', 'autoscroll-viewport');
    mockRect(holeVp, { top: 75, left: 1120, width: 760, height: 850 });
    Object.defineProperty(holeVp, 'scrollTop', { configurable: true, get: () => 200 });
    const holeTurn = document.createElement('div');
    holeTurn.setAttribute('data-testid', 'agent-response');
    mockRect(holeTurn, { top: -125, left: 1140, width: 700, height: 320 });
    holeVp.appendChild(holeTurn);
    holeWrap.appendChild(holeVp);
    dom.mainBody.appendChild(holeWrap);

    const cfg = makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } });
    const h = trackHarness({ config: cfg });
    const ac = trackAc();

    themeOpticsPlugin.mount(h.ctx, ac.signal);
    raf!.flushAll(10);
    await flushMicrotasks(6);

    // Main viewport is scrolled -> mainTurn faded; subVp is at scrollTop=0 -> crisp; holeVp -> ignored
    expect(mainTurn.getAttribute('data-apogee-top-fade')).toBe('1');
    expect(mainTurn.style.getPropertyValue('--apogee-top-fade-start')).toBe('180px');
    expect(mainTurn.style.getPropertyValue('--apogee-top-fade-end')).toBe('208px');
    expect(subTurn.getAttribute('data-apogee-top-fade')).toBeNull();
    expect(holeTurn.getAttribute('data-apogee-top-fade')).toBeNull();

    // Scroll subagent viewport to 90 -> subTurn fades independently; scroll holeVp -> still ignored!
    subScrollTop = 90;
    mockRect(subTurn, { top: 30, left: 1140, width: 700, height: 320 }); // vpTop=120 -> start=90, end=118
    subVp.dispatchEvent(new Event('scroll'));
    holeVp.dispatchEvent(new Event('scroll'));
    raf!.flushAll(6);
    await flushMicrotasks(6);

    expect(subTurn.getAttribute('data-apogee-top-fade')).toBe('1');
    expect(subTurn.style.getPropertyValue('--apogee-top-fade-start')).toBe('90px');
    expect(subTurn.style.getPropertyValue('--apogee-top-fade-end')).toBe('118px');
    expect(holeTurn.getAttribute('data-apogee-top-fade')).toBeNull();

    // Scroll main viewport back to scrollTop=0 -> mainTurn immediately clears while subTurn stays faded!
    mainScrollTop = 0;
    mockRect(mainTurn, { top: 75, left: 340, width: 700, height: 320 });
    mainVp.dispatchEvent(new Event('scroll'));
    raf!.flushAll(6);
    await flushMicrotasks(6);

    expect(mainTurn.getAttribute('data-apogee-top-fade')).toBeNull();
    expect(mainTurn.style.getPropertyValue('--apogee-top-fade-start')).toBe('');
    expect(mainTurn.style.getPropertyValue('--apogee-top-fade-end')).toBe('');
    expect(subTurn.getAttribute('data-apogee-top-fade')).toBe('1');

    ac.abort();
    raf!.flushAll(6);
    await flushMicrotasks(6);
    expect(document.querySelectorAll('[data-apogee-top-fade]')).toHaveLength(0);
    expect(subTurn.style.getPropertyValue('--apogee-top-fade-start')).toBe('');
    expect(subTurn.style.getPropertyValue('--apogee-top-fade-end')).toBe('');
  });
});

describe('Floating scroll buttons, Swarm bounded cards & cross-re-render SmoothHeight, Honeycomb Hive hex glass, and Cross-Divider Pointer Bridge (adversarial)', () => {
  const activeControllers: AbortController[] = [];
  const activeHarnesses: Array<ReturnType<typeof createHarness>> = [];
  const activePointers: HostPointerHub[] = [];
  let raf: RafController | null = null;

  async function flushMicrotasks(rounds = 8): Promise<void> {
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

  function trackPointer(doc: Document = document): HostPointerHub {
    const hub = new HostPointerHub(doc);
    activePointers.push(hub);
    return hub;
  }

  function mockLayoutAndRect(
    el: HTMLElement,
    rect: { top: number; left: number; width: number; height: number }
  ): void {
    Object.defineProperty(el, 'offsetWidth', { configurable: true, get: () => rect.width });
    Object.defineProperty(el, 'offsetHeight', { configurable: true, get: () => rect.height });
    mockRect(el, rect);
  }

  function installScopedResizeObserver() {
    const origRO = globalThis.ResizeObserver;
    const origWinRO = window.ResizeObserver;
    const instances = new Set<ScopedMockRO>();

    class ScopedMockRO implements ResizeObserver {
      readonly cb: ResizeObserverCallback;
      readonly observed = new Set<Element>();

      constructor(cb: ResizeObserverCallback) {
        this.cb = cb;
        instances.add(this);
      }

      observe(target: Element): void {
        this.observed.add(target);
      }

      unobserve(target: Element): void {
        this.observed.delete(target);
      }

      disconnect(): void {
        this.observed.clear();
        instances.delete(this);
      }
    }

    globalThis.ResizeObserver = ScopedMockRO as unknown as typeof ResizeObserver;
    (window as unknown as Record<string, unknown>).ResizeObserver = ScopedMockRO;

    const makeEntry = (el: Element, width?: number, height?: number): ResizeObserverEntry => {
      const rect = el.getBoundingClientRect();
      const w = width ?? rect.width;
      const h = height ?? rect.height;
      return {
        target: el,
        borderBoxSize: [{ inlineSize: w, blockSize: h }],
        contentBoxSize: [{ inlineSize: w, blockSize: h }],
        contentRect: {
          x: 0,
          y: 0,
          top: 0,
          left: 0,
          width: w,
          height: h,
          right: w,
          bottom: h,
          toJSON: () => ({}),
        },
      } as unknown as ResizeObserverEntry;
    };

    return {
      isObserved(el: Element): boolean {
        for (const inst of instances) {
          if (inst.observed.has(el)) return true;
        }
        return false;
      },
      trigger(el: Element, width?: number, height?: number): void {
        const entry = makeEntry(el, width, height);
        for (const inst of Array.from(instances)) {
          if (inst.observed.has(el)) {
            inst.cb([entry], inst as unknown as ResizeObserver);
          }
        }
      },
      restore(): void {
        instances.clear();
        globalThis.ResizeObserver = origRO;
        (window as unknown as Record<string, unknown>).ResizeObserver = origWinRO;
      },
    };
  }

  function installWaapiMock() {
    const origElDesc = Object.getOwnPropertyDescriptor(Element.prototype, 'animate');
    const origHtmlDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'animate');
    const calls: Array<{
      element: HTMLElement;
      keyframes: Keyframe[];
      options: KeyframeAnimationOptions | number | undefined;
      cancelled: boolean;
      finished: boolean;
      triggerFinish(): void;
      triggerCancel(): void;
    }> = [];

    const animateImpl = function (
      this: HTMLElement,
      keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
      options?: number | KeyframeAnimationOptions
    ): Animation {
      const kfArray = Array.isArray(keyframes) ? keyframes : [];
      const animObj: {
        playState: string;
        onfinish: ((ev: AnimationPlaybackEvent) => void) | null;
        oncancel: ((ev: AnimationPlaybackEvent) => void) | null;
        cancel: () => void;
        finish: () => void;
      } = {
        playState: 'running',
        onfinish: null,
        oncancel: null,
        cancel() {
          if (rec.cancelled) return;
          rec.cancelled = true;
          animObj.playState = 'idle';
          animObj.oncancel?.({} as AnimationPlaybackEvent);
        },
        finish() {
          if (rec.finished || rec.cancelled) return;
          rec.finished = true;
          animObj.playState = 'finished';
          animObj.onfinish?.({} as AnimationPlaybackEvent);
        },
      };
      const rec = {
        element: this,
        keyframes: kfArray,
        options,
        cancelled: false,
        finished: false,
        triggerFinish: () => animObj.finish(),
        triggerCancel: () => animObj.cancel(),
      };
      calls.push(rec);
      return animObj as unknown as Animation;
    };

    Object.defineProperty(Element.prototype, 'animate', {
      configurable: true,
      value: animateImpl,
    });
    Object.defineProperty(HTMLElement.prototype, 'animate', {
      configurable: true,
      value: animateImpl,
    });

    return {
      calls,
      restore() {
        if (origHtmlDesc) {
          Object.defineProperty(HTMLElement.prototype, 'animate', origHtmlDesc);
        } else {
          delete (HTMLElement.prototype as unknown as Record<string, unknown>).animate;
        }
        if (origElDesc) {
          Object.defineProperty(Element.prototype, 'animate', origElDesc);
        } else {
          delete (Element.prototype as unknown as Record<string, unknown>).animate;
        }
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
          getUniformLocation: vi.fn(
            (_p: unknown, name: string) => ({ name }) as unknown as WebGLUniformLocation
          ),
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
      return `data:image/png;base64,${btoa(`hive-adv-mock-${dataUrlSeq}`)}`;
    }) as unknown as typeof HTMLCanvasElement.prototype.toDataURL;

    return {
      restore(): void {
        HTMLCanvasElement.prototype.getContext = origGetContext;
        HTMLCanvasElement.prototype.toDataURL = origToDataURL;
      },
    };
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

  function assertZeroNestedSoftGlass(root: ParentNode = document): void {
    const allAttached = Array.from(
      root.querySelectorAll<HTMLElement>('[data-apogee-glass-attached="1"]')
    );
    for (const el of allAttached) {
      let cur = el.parentElement;
      while (cur) {
        expect(
          cur.getAttribute('data-apogee-glass-attached'),
          `Nested Soft Glass forbidden: ${el.tagName} inside ${cur.tagName}`
        ).toBeNull();
        cur = cur.parentElement;
      }
    }
  }

  function makeFlatTopHexPath(cx: number, cy: number, radius: number): string {
    const pts: string[] = [];
    for (let k = 0; k < 6; k += 1) {
      const angle = (k * Math.PI) / 3;
      const x = cx + radius * Math.cos(angle);
      const y = cy + radius * Math.sin(angle);
      pts.push(`${x.toFixed(2)} ${y.toFixed(2)}`);
    }
    return `M ${pts[0]} L ${pts.slice(1).join(' L ')} Z`;
  }

  function parseSvgElementWorldBounds(el: SVGElement): {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    cx: number;
    cy: number;
    width: number;
    height: number;
    count: number;
  } {
    const d = el.getAttribute('d') ?? '';
    const tokenRe = /([MLAQCHVZmlaqchvz])|(-?\d+(?:\.\d+)?)/g;
    const tokens: string[] = [];
    let m: RegExpExecArray | null;
    while ((m = tokenRe.exec(d)) !== null) {
      tokens.push(m[0]);
    }

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let count = 0;
    let curX = 0;
    let curY = 0;

    const record = (x: number, y: number) => {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      count += 1;
      curX = x;
      curY = y;
    };

    let idx = 0;
    let cmd = '';
    while (idx < tokens.length) {
      if (/^[A-Za-z]$/.test(tokens[idx])) {
        cmd = tokens[idx];
        idx += 1;
        if (cmd === 'Z' || cmd === 'z') continue;
      }
      if (cmd === 'M' || cmd === 'L') {
        const x = Number.parseFloat(tokens[idx]);
        const y = Number.parseFloat(tokens[idx + 1]);
        idx += 2;
        record(x, y);
        if (cmd === 'M') cmd = 'L';
      } else if (cmd === 'm' || cmd === 'l') {
        const dx = Number.parseFloat(tokens[idx]);
        const dy = Number.parseFloat(tokens[idx + 1]);
        idx += 2;
        record(curX + dx, curY + dy);
        if (cmd === 'm') cmd = 'l';
      } else if (cmd === 'A' || cmd === 'a') {
        // rx ry x-axis-rotation large-arc-flag sweep-flag x y
        const x = Number.parseFloat(tokens[idx + 5]);
        const y = Number.parseFloat(tokens[idx + 6]);
        idx += 7;
        record(cmd === 'A' ? x : curX + x, cmd === 'A' ? y : curY + y);
      } else if (cmd === 'Q' || cmd === 'q') {
        const x = Number.parseFloat(tokens[idx + 2]);
        const y = Number.parseFloat(tokens[idx + 3]);
        idx += 4;
        record(cmd === 'Q' ? x : curX + x, cmd === 'Q' ? y : curY + y);
      } else if (cmd === 'C' || cmd === 'c') {
        const x = Number.parseFloat(tokens[idx + 4]);
        const y = Number.parseFloat(tokens[idx + 5]);
        idx += 6;
        record(cmd === 'C' ? x : curX + x, cmd === 'C' ? y : curY + y);
      } else if (cmd === 'H' || cmd === 'h') {
        const x = Number.parseFloat(tokens[idx]);
        idx += 1;
        record(cmd === 'H' ? x : curX + x, curY);
      } else if (cmd === 'V' || cmd === 'v') {
        const y = Number.parseFloat(tokens[idx]);
        idx += 1;
        record(curX, cmd === 'V' ? y : curY + y);
      } else {
        idx += 1;
      }
    }

    // Sum translate(tx[, ty]) transforms from element up to the prog-overlay SVG root
    let offX = 0;
    let offY = 0;
    let cur: Element | null = el;
    while (cur && cur.getAttribute('data-apogee-hive-prog-overlay') !== '1') {
      const tr = cur.getAttribute('transform') ?? '';
      const trRe = /translate\(\s*(-?\d+(?:\.\d+)?)(?:[\s,]+(-?\d+(?:\.\d+)?))?\s*\)/g;
      let tm: RegExpExecArray | null;
      while ((tm = trRe.exec(tr)) !== null) {
        offX += Number.parseFloat(tm[1]) || 0;
        offY += Number.parseFloat(tm[2] ?? '0') || 0;
      }
      cur = cur.parentElement;
    }

    minX += offX;
    maxX += offX;
    minY += offY;
    maxY += offY;

    return {
      minX,
      maxX,
      minY,
      maxY,
      cx: (minX + maxX) * 0.5,
      cy: (minY + maxY) * 0.5,
      width: maxX - minX,
      height: maxY - minY,
      count,
    };
  }

  interface HiveCellSpec {
    key: string;
    cx: number;
    cy: number;
    radius: number;
    progress: number;
    status?: 'default' | 'full' | 'busy' | 'warn' | 'bad';
    selected?: boolean;
  }

  function populateHiveSvg(svgEl: SVGElement, specs: HiveCellSpec[]): {
    cellEls: SVGElement[];
    progEls: SVGElement[];
    selRingEl: SVGElement;
  } {
    const SVG_NS = 'http://www.w3.org/2000/svg';
    svgEl.replaceChildren();
    const cellEls: SVGElement[] = [];
    const progEls: SVGElement[] = [];

    for (const s of specs) {
      const d = makeFlatTopHexPath(s.cx, s.cy, s.radius);
      const cell = document.createElementNS(SVG_NS, 'path');
      const classes = ['hv-cell'];
      if (s.status && s.status !== 'default') classes.push(s.status);
      if (s.selected) classes.push('sel');
      cell.setAttribute('class', classes.join(' '));
      cell.setAttribute('data-c', s.key);
      cell.setAttribute('d', d);
      svgEl.appendChild(cell);
      cellEls.push(cell);

      const prog = document.createElementNS(SVG_NS, 'path');
      prog.setAttribute('class', 'hv-prog');
      prog.setAttribute('d', d);
      prog.setAttribute('pathLength', '1');
      prog.setAttribute('stroke-dasharray', `${s.progress} 10`);
      svgEl.appendChild(prog);
      progEls.push(prog);
    }

    const selTarget = specs.find((s) => s.selected) ?? specs[0];
    const selRingEl = document.createElementNS(SVG_NS, 'path');
    selRingEl.setAttribute('class', 'hv-selring');
    selRingEl.setAttribute(
      'd',
      selTarget
        ? makeFlatTopHexPath(selTarget.cx, selTarget.cy, selTarget.radius + 4)
        : 'M 0 0'
    );
    svgEl.appendChild(selRingEl);

    return { cellEls, progEls, selRingEl };
  }

  function hasAnyApogeeHiveAttrs(root: ParentNode): string[] {
    const found: string[] = [];
    const elements = root instanceof Element ? [root, ...Array.from(root.querySelectorAll('*'))] : Array.from(root.querySelectorAll('*'));
    for (const el of elements) {
      for (const attr of Array.from(el.attributes)) {
        if (attr.name.startsWith('data-apogee-hive-')) {
          found.push(`${el.tagName}[${attr.name}=${attr.value}]`);
        }
      }
    }
    return found;
  }

  function dispatchPointerDown(target: Element): void {
    const EvCtor = typeof PointerEvent === 'function' ? PointerEvent : Event;
    target.dispatchEvent(new EvCtor('pointerdown', { bubbles: true, cancelable: true }));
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

  it('1. CSS invariants (raw & LightningCSS-minified): zero raw host selectors/border-radius/@keyframes/@property, dual stage-active/passthrough leaf-plate rules, Backdrop-Root-free floating-button fade, and Hive Option A optical rules (dark & light)', () => {
    const rawNoComments = stripCssComments(REAL_THEME_CSS);
    const minified = new TextDecoder().decode(
      lightningTransform({
        filename: 'theme.css',
        code: Buffer.from(REAL_THEME_CSS, 'utf8'),
        minify: true,
      }).code
    );

    const setRootAttrs = (attrs: Record<string, string | null>): void => {
      for (const attr of Array.from(document.documentElement.attributes)) {
        if (attr.name.startsWith('data-apogee-')) {
          document.documentElement.removeAttribute(attr.name);
        }
      }
      for (const [k, v] of Object.entries(attrs)) {
        if (v !== null) document.documentElement.setAttribute(k, v);
      }
    };

    const matchesTarget = (selector: string, target: Element): boolean => {
      try {
        return Array.from(document.querySelectorAll(selector)).includes(target);
      } catch {
        return false;
      }
    };

    for (const [label, css] of [
      ['raw', rawNoComments],
      ['minified', minified],
    ] as const) {
      // 1a. Global hard boundaries
      expect(css, `${label}: zero data-testid=`).not.toMatch(/data-testid\s*=/i);
      expect(css, `${label}: zero .agy-`).not.toMatch(/(?:^|[^\w-])\.agy-/);
      expect(css, `${label}: zero .o2-`).not.toMatch(/(?:^|[^\w-])\.o2-/);
      expect(css, `${label}: zero .hv-`).not.toMatch(/(?:^|[^\w-])\.hv-/);
      expect(css, `${label}: zero #jump-latest`).not.toMatch(/#jump-latest\b/);
      expect(css, `${label}: zero border-radius:`).not.toMatch(/border-radius\s*:/i);
      expect(css, `${label}: zero @keyframes`).not.toMatch(/@keyframes\b/i);
      expect(css, `${label}: zero @property`).not.toMatch(/@property\b/i);

      const rules = extractCssRuleBlocks(css);

      // 1b. Plane 2 leaf-plate rules apply under BOTH stage-active='1' AND stage-passthrough='1'
      document.body.replaceChildren();
      const leafHost = document.createElement('div');
      leafHost.setAttribute('data-apogee-glass-host', 'leaf-plate');
      const leafPlate = document.createElement('div');
      leafPlate.setAttribute('data-apogee-glass-plate', '1');
      leafHost.appendChild(leafPlate);
      document.body.appendChild(leafHost);

      for (const modeAttr of ['data-apogee-stage-active', 'data-apogee-stage-passthrough'] as const) {
        setRootAttrs({ 'data-apogee-active': '1', [modeAttr]: '1' });

        const hostIsolationRule = rules.find(
          (r) =>
            matchesTarget(r.selector, leafHost) &&
            /isolation\s*:\s*auto\s*!important/i.test(r.body) &&
            /overflow\s*:\s*visible\s*!important/i.test(r.body)
        );
        expect(
          hostIsolationRule,
          `${label}: leaf-plate host isolation/overflow rule under ${modeAttr}='1'`
        ).toBeDefined();

        const plateLayerRule = rules.find(
          (r) =>
            matchesTarget(r.selector, leafPlate) &&
            /position\s*:\s*absolute(?:\s*!important)?/i.test(r.body) &&
            /z-index\s*:\s*-2(?:\s*!important)?/i.test(r.body) &&
            /pointer-events\s*:\s*none(?:\s*!important)?/i.test(r.body)
        );
        expect(
          plateLayerRule,
          `${label}: leaf-plate backing plate z-index:-2/pointer-events:none rule under ${modeAttr}='1'`
        ).toBeDefined();

        // Host rule MUST NOT match when neither stage-active nor stage-passthrough is set or when inactive
        setRootAttrs({ 'data-apogee-active': '1' });
        expect(
          matchesTarget(hostIsolationRule!.selector, leafHost),
          `${label}: leaf-plate host rule MUST NOT match without stage-active/passthrough`
        ).toBe(false);

        setRootAttrs({});
        expect(
          matchesTarget(hostIsolationRule!.selector, leafHost),
          `${label}: leaf-plate host rule MUST NOT match when inactive`
        ).toBe(false);
      }

      // 1c. Floating-button Backdrop-Root-free child fade rules
      document.body.replaceChildren();
      const floatBtn = document.createElement('button');
      floatBtn.setAttribute('data-apogee-glass-host', 'leaf-plate');
      floatBtn.setAttribute('data-apogee-glass-role', 'floating-button');
      const floatPlate = document.createElement('div');
      floatPlate.setAttribute('data-apogee-glass-plate', '1');
      const floatIcon = document.createElement('span');
      floatBtn.append(floatPlate, floatIcon);
      document.body.appendChild(floatBtn);

      for (const modeAttr of ['data-apogee-stage-active', 'data-apogee-stage-passthrough'] as const) {
        setRootAttrs({ 'data-apogee-active': '1', [modeAttr]: '1' });
        floatBtn.removeAttribute('data-apogee-floating-btn-hidden');

        const hostOpacityLockRule = rules.find(
          (r) =>
            matchesTarget(r.selector, floatBtn) &&
            /data-apogee-glass-role\s*=\s*['"]?floating-button['"]?/i.test(r.selector) &&
            /(?:^|;)\s*opacity\s*:\s*1\s*!important/i.test(r.body)
        );
        expect(
          hostOpacityLockRule,
          `${label}: floating-button host opacity: 1 !important under ${modeAttr}='1'`
        ).toBeDefined();

        const childTransitionRule = rules.find(
          (r) =>
            matchesTarget(r.selector, floatIcon) &&
            matchesTarget(r.selector, floatPlate) &&
            /data-apogee-glass-role\s*=\s*['"]?floating-button['"]?/i.test(r.selector) &&
            /transition(?:-property)?\s*:[^;]*opacity/i.test(r.body)
        );
        expect(
          childTransitionRule,
          `${label}: floating-button > * opacity transition rule under ${modeAttr}='1'`
        ).toBeDefined();

        // Hidden state: > * opacity: 0 !important under [data-apogee-floating-btn-hidden='1']
        const hiddenRuleWhileVisible = rules.find(
          (r) =>
            matchesTarget(r.selector, floatIcon) &&
            /data-apogee-floating-btn-hidden/i.test(r.selector) &&
            /(?:^|;)\s*opacity\s*:\s*0\s*!important/i.test(r.body)
        );
        expect(
          hiddenRuleWhileVisible,
          `${label}: hidden child rule MUST NOT match while floating button is visible`
        ).toBeUndefined();

        floatBtn.setAttribute('data-apogee-floating-btn-hidden', '1');
        const childHiddenRule = rules.find(
          (r) =>
            matchesTarget(r.selector, floatIcon) &&
            matchesTarget(r.selector, floatPlate) &&
            /data-apogee-floating-btn-hidden\s*=\s*['"]?1['"]?/i.test(r.selector) &&
            /(?:^|;)\s*opacity\s*:\s*0\s*!important/i.test(r.body)
        );
        expect(
          childHiddenRule,
          `${label}: floating-button[data-apogee-floating-btn-hidden='1'] > * opacity: 0 !important under ${modeAttr}='1'`
        ).toBeDefined();

        // Motion-off: transition: none !important under [data-apogee-motion='off']
        setRootAttrs({
          'data-apogee-active': '1',
          [modeAttr]: '1',
          'data-apogee-motion': 'off',
        });
        const motionOffRule = rules.find(
          (r) =>
            matchesTarget(r.selector, floatIcon) &&
            /data-apogee-motion\s*=\s*['"]?off['"]?/i.test(r.selector) &&
            /transition\s*:\s*none\s*!important/i.test(r.body)
        );
        expect(
          motionOffRule,
          `${label}: floating-button > * transition: none !important under [data-apogee-motion='off'] & ${modeAttr}='1'`
        ).toBeDefined();
      }

      // 1d. Hive hexagonal glass & Option A optical filament rules (dark & light)
      document.body.replaceChildren();
      const SVG_NS = 'http://www.w3.org/2000/svg';
      const hiveStage = document.createElement('div');
      hiveStage.setAttribute('data-apogee-hive-glass-active', '1');
      const hiveGlassLayer = document.createElement('div');
      hiveGlassLayer.setAttribute('data-apogee-hive-glass-layer', '1');
      const hiveProgOverlay = document.createElementNS(SVG_NS, 'svg');
      hiveProgOverlay.setAttribute('data-apogee-hive-prog-overlay', '1');
      const hiveTrack = document.createElementNS(SVG_NS, 'path');
      hiveTrack.setAttribute('data-apogee-hive-track', '1');
      const hiveFilament = document.createElementNS(SVG_NS, 'path');
      hiveFilament.setAttribute('data-apogee-hive-filament', '1');
      const hiveFilamentGlow = document.createElementNS(SVG_NS, 'path');
      hiveFilamentGlow.setAttribute('data-apogee-hive-filament-glow', '1');
      const hiveSelHalo = document.createElementNS(SVG_NS, 'path');
      hiveSelHalo.setAttribute('data-apogee-hive-sel-halo', '1');
      const hiveWashes = (['full', 'busy', 'warn', 'bad', 'sel'] as const).map((status) => {
        const w = document.createElementNS(SVG_NS, 'path');
        w.setAttribute('data-apogee-hive-wash', status);
        return { status, el: w };
      });
      hiveProgOverlay.append(
        hiveTrack,
        hiveFilament,
        hiveFilamentGlow,
        hiveSelHalo,
        ...hiveWashes.map((w) => w.el)
      );
      const hiveSvg = document.createElementNS(SVG_NS, 'svg');
      hiveSvg.setAttribute('data-apogee-hive-svg', '1');
      const hiveCellClear = document.createElementNS(SVG_NS, 'path');
      hiveCellClear.setAttribute('data-apogee-hive-cell-clear', '1');
      hiveSvg.appendChild(hiveCellClear);
      const hiveBees = document.createElement('div');
      hiveBees.setAttribute('data-apogee-hive-bees', '1');
      hiveStage.append(hiveGlassLayer, hiveProgOverlay, hiveSvg, hiveBees);
      document.body.appendChild(hiveStage);

      setRootAttrs({
        'data-apogee-active': '1',
        'data-apogee-surface-role': 'sub-panel',
        'data-apogee-stage-passthrough': '1',
        'data-apogee-scheme': 'dark',
      });

      const hiveActiveRule = rules.find(
        (r) =>
          matchesTarget(r.selector, hiveStage) &&
          /data-apogee-hive-glass-active/i.test(r.selector)
      );
      expect(hiveActiveRule, `${label}: [data-apogee-hive-glass-active='1'] rule`).toBeDefined();

      const hiveLayerRule = rules.find(
        (r) =>
          matchesTarget(r.selector, hiveGlassLayer) &&
          /data-apogee-hive-glass-layer/i.test(r.selector) &&
          /position\s*:\s*absolute/i.test(r.body) &&
          /pointer-events\s*:\s*none/i.test(r.body)
      );
      expect(hiveLayerRule, `${label}: [data-apogee-hive-glass-layer='1'] rule`).toBeDefined();

      const hiveProgOverlayRule = rules.find(
        (r) =>
          matchesTarget(r.selector, hiveProgOverlay) &&
          /data-apogee-hive-prog-overlay/i.test(r.selector) &&
          /position\s*:\s*absolute/i.test(r.body) &&
          /pointer-events\s*:\s*none/i.test(r.body)
      );
      expect(
        hiveProgOverlayRule,
        `${label}: [data-apogee-hive-prog-overlay='1'] rule`
      ).toBeDefined();

      const hiveSvgRule = rules.find(
        (r) =>
          matchesTarget(r.selector, hiveSvg) &&
          /data-apogee-hive-svg/i.test(r.selector) &&
          /position\s*:\s*absolute\s*!important/i.test(r.body) &&
          /z-index\s*:\s*2\s*!important/i.test(r.body)
      );
      expect(
        hiveSvgRule,
        `${label}: [data-apogee-hive-svg='1'] position: absolute !important; z-index: 2 !important`
      ).toBeDefined();

      const hiveBeesRule = rules.find(
        (r) =>
          matchesTarget(r.selector, hiveBees) &&
          /data-apogee-hive-bees/i.test(r.selector) &&
          /z-index\s*:\s*[3-9]\d*\s*!important/i.test(r.body)
      );
      expect(hiveBeesRule, `${label}: [data-apogee-hive-bees='1'] z-index >= 3 rule`).toBeDefined();

      // [data-apogee-hive-cell-clear='1'] MUST transparentize native cell while PRESERVING pointer-events
      const hiveCellClearRules = rules.filter(
        (r) =>
          matchesTarget(r.selector, hiveCellClear) &&
          /data-apogee-hive-cell-clear/i.test(r.selector)
      );
      expect(
        hiveCellClearRules.length,
        `${label}: [data-apogee-hive-cell-clear='1'] rule exists`
      ).toBeGreaterThanOrEqual(1);
      expect(
        hiveCellClearRules.some((r) =>
          /fill\s*:\s*(?:transparent|#0000|rgba\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0\s*\))\s*!important/i.test(
            r.body
          )
        ),
        `${label}: [data-apogee-hive-cell-clear='1'] transparentizes fill`
      ).toBe(true);
      expect(
        hiveCellClearRules.some((r) => /pointer-events\s*:\s*fill\s*!important/i.test(r.body)),
        `${label}: [data-apogee-hive-cell-clear='1'] preserves fill pointer-events`
      ).toBe(true);
      for (const r of hiveCellClearRules) {
        expect(
          r.body,
          `${label}: [data-apogee-hive-cell-clear='1'] MUST preserve pointer-events (never pointer-events: none)`
        ).not.toMatch(/pointer-events\s*:\s*none/i);
      }

      // Dark & Light variants for filament, track, and semantic washes
      for (const scheme of ['dark', 'light'] as const) {
        setRootAttrs({
          'data-apogee-active': '1',
          'data-apogee-surface-role': 'sub-panel',
          'data-apogee-stage-passthrough': '1',
          'data-apogee-scheme': scheme,
        });

        const filamentMatches = rules.filter(
          (r) =>
            matchesTarget(r.selector, hiveFilament) &&
            /data-apogee-hive-filament\s*=\s*['"]?1['"]?/i.test(r.selector)
        );
        expect(
          filamentMatches.length,
          `${label} (${scheme}): [data-apogee-hive-filament='1'] rule matches`
        ).toBeGreaterThanOrEqual(1);
        expect(
          filamentMatches.some((r) => /stroke\s*:/i.test(r.body)),
          `${label} (${scheme}): filament sets stroke`
        ).toBe(true);

        const trackMatches = rules.filter(
          (r) =>
            matchesTarget(r.selector, hiveTrack) &&
            /data-apogee-hive-track\s*=\s*['"]?1['"]?/i.test(r.selector)
        );
        expect(
          trackMatches.length,
          `${label} (${scheme}): [data-apogee-hive-track='1'] rule matches`
        ).toBeGreaterThanOrEqual(1);
        expect(
          trackMatches.some((r) => /stroke\s*:/i.test(r.body)),
          `${label} (${scheme}): track sets stroke`
        ).toBe(true);

        for (const { status, el } of hiveWashes) {
          const washMatches = rules.filter(
            (r) =>
              matchesTarget(r.selector, el) &&
              new RegExp(`data-apogee-hive-wash\\s*=\\s*['"]?${status}['"]?`, 'i').test(r.selector)
          );
          expect(
            washMatches.length,
            `${label} (${scheme}): [data-apogee-hive-wash='${status}'] rule matches`
          ).toBeGreaterThanOrEqual(1);
          expect(
            washMatches.some((r) => /fill\s*:/i.test(r.body)),
            `${label} (${scheme}): wash='${status}' sets fill`
          ).toBe(true);
        }
      }

      // Explicitly verify dedicated light-scheme overrides exist for Hive filament glow, track, and all washes
      setRootAttrs({
        'data-apogee-active': '1',
        'data-apogee-surface-role': 'sub-panel',
        'data-apogee-stage-passthrough': '1',
        'data-apogee-scheme': 'light',
      });
      expect(
        rules.some(
          (r) =>
            /data-apogee-scheme\s*=\s*['"]?light['"]?/i.test(r.selector) &&
            (matchesTarget(r.selector, hiveFilament) || matchesTarget(r.selector, hiveFilamentGlow))
        ),
        `${label}: explicit light-scheme override for Hive filament/glow`
      ).toBe(true);
      expect(
        rules.some(
          (r) =>
            /data-apogee-scheme\s*=\s*['"]?light['"]?/i.test(r.selector) &&
            matchesTarget(r.selector, hiveTrack)
        ),
        `${label}: explicit light-scheme override for [data-apogee-hive-track='1']`
      ).toBe(true);
      for (const { status, el } of hiveWashes) {
        expect(
          rules.some(
            (r) =>
              /data-apogee-scheme\s*=\s*['"]?light['"]?/i.test(r.selector) &&
              matchesTarget(r.selector, el)
          ),
          `${label}: explicit light-scheme override for [data-apogee-hive-wash='${status}']`
        ).toBe(true);
      }
    }
  });

  it('2. Primary floating scroll buttons (.agy-scroll-bottom): attaches circular leaf-plate Soft Glass without SmoothHeight, stamps hidden state on mount, flips via targeted attribute observer with 0 full scans, and leaves 0 residue on stage none or abort()', async () => {
    const ro = installScopedResizeObserver();
    const waapi = installWaapiMock();
    const gfx = installWebgl2And2DMock();
    try {
      const dom = mountAntigravityWorkbenchDom();

      // Initially hidden ↓ scroll-to-bottom button (circular 32x32)
      const btnHidden = document.createElement('button');
      btnHidden.className = 'agy-scroll-bottom opacity-0 pointer-events-none';
      btnHidden.style.borderRadius = '9999px';
      mockLayoutAndRect(btnHidden, { top: 820, left: 1180, width: 32, height: 32 });
      dom.convView.appendChild(btnHidden);

      // Initially visible ↑ scroll-to-top button (circular 36x36)
      const btnVisible = document.createElement('button');
      btnVisible.className = 'agy-scroll-bottom';
      btnVisible.style.borderRadius = '9999px';
      mockLayoutAndRect(btnVisible, { top: 96, left: 1180, width: 36, height: 36 });
      dom.convView.appendChild(btnVisible);

      // Decoy button inside active browser-hole -> MUST be ignored
      const holeWrap = document.createElement('div');
      holeWrap.setAttribute('data-browser-hole', 'true');
      const btnInHole = document.createElement('button');
      btnInHole.className = 'agy-scroll-bottom opacity-0 pointer-events-none';
      mockLayoutAndRect(btnInHole, { top: 700, left: 1400, width: 32, height: 32 });
      holeWrap.appendChild(btnInHole);
      dom.mainBody.appendChild(holeWrap);

      // Decoy nested button inside composerCard -> MUST NEVER nest Soft Glass
      const btnNested = document.createElement('button');
      btnNested.className = 'agy-scroll-bottom';
      mockLayoutAndRect(btnNested, { top: 890, left: 900, width: 32, height: 32 });
      dom.composerCard.appendChild(btnNested);

      const attachOptsByPlate = new WeakMap<HTMLElement, Parameters<SoftGlassEngine['attachSurface']>[1]>();
      const origAttach = SoftGlassEngine.prototype.attachSurface;
      vi.spyOn(SoftGlassEngine.prototype, 'attachSurface').mockImplementation(function (
        this: SoftGlassEngine,
        el,
        opts
      ) {
        attachOptsByPlate.set(el, opts);
        return origAttach.call(this, el, opts);
      });

      const cfg = makeDefaultConfig({
        theme: { motion: 'precision' },
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg });
      const ac = trackAc();

      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(12);
      await flushMicrotasks(8);

      // 1. Both valid floating scroll buttons receive leaf-plate Soft Glass with circular radiusPx
      expect(btnHidden.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(btnHidden.getAttribute('data-apogee-glass-role')).toBe('floating-button');
      const hiddenPlate = btnHidden.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]')!;
      expect(hiddenPlate).not.toBeNull();
      expect(hiddenPlate.getAttribute('data-apogee-glass-attached')).toBe('1');
      expect(hiddenPlate.style.borderRadius).toBe('16px');
      expect(attachOptsByPlate.get(hiddenPlate)?.params?.cornerRadius).toBe(16);

      expect(btnVisible.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(btnVisible.getAttribute('data-apogee-glass-role')).toBe('floating-button');
      const visiblePlate = btnVisible.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]')!;
      expect(visiblePlate).not.toBeNull();
      expect(visiblePlate.getAttribute('data-apogee-glass-attached')).toBe('1');
      expect(visiblePlate.style.borderRadius).toBe('18px');
      expect(attachOptsByPlate.get(visiblePlate)?.params?.cornerRadius).toBe(18);

      // 2. NO SmoothHeight attached to floating buttons
      const waapiCallsBefore = waapi.calls.length;
      mockLayoutAndRect(btnVisible, { top: 96, left: 1180, width: 36, height: 52 });
      ro.trigger(btnVisible, 36, 52);
      expect(waapi.calls.length).toBe(waapiCallsBefore);
      expect(btnVisible.getAttribute('data-apogee-smooth-height')).toBeNull();
      mockLayoutAndRect(btnVisible, { top: 96, left: 1180, width: 36, height: 36 });

      // 3. Stamped data-apogee-floating-btn-hidden="1" immediately on mount ONLY on initially hidden button
      expect(btnHidden.getAttribute('data-apogee-floating-btn-hidden')).toBe('1');
      expect(btnVisible.getAttribute('data-apogee-floating-btn-hidden')).toBeNull();

      // 4. Browser-hole & nested decoys excluded, zero nested Soft Glass globally
      for (const decoy of [btnInHole, btnNested]) {
        expect(decoy.getAttribute('data-apogee-glass-host')).toBeNull();
        expect(decoy.getAttribute('data-apogee-glass-role')).toBeNull();
        expect(decoy.getAttribute('data-apogee-floating-btn-hidden')).toBeNull();
        expect(decoy.querySelector(':scope > [data-apogee-glass-plate="1"]')).toBeNull();
      }
      assertZeroNestedSoftGlass(document);

      // 5. Targeted attribute observer flips data-apogee-floating-btn-hidden on class mutation
      //    WITHOUT config change or full layout scan
      const collectTargetsSpy = vi.spyOn(h.host, 'collectSoftGlassTargets');

      btnHidden.classList.remove('opacity-0', 'pointer-events-none');
      await flushMicrotasks(8);
      expect(btnHidden.getAttribute('data-apogee-floating-btn-hidden')).toBeNull();
      expect(collectTargetsSpy).not.toHaveBeenCalled();

      btnHidden.classList.add('opacity-0', 'pointer-events-none');
      await flushMicrotasks(8);
      expect(btnHidden.getAttribute('data-apogee-floating-btn-hidden')).toBe('1');
      expect(collectTargetsSpy).not.toHaveBeenCalled();

      btnVisible.classList.add('opacity-0', 'pointer-events-none');
      await flushMicrotasks(8);
      expect(btnVisible.getAttribute('data-apogee-floating-btn-hidden')).toBe('1');
      expect(collectTargetsSpy).not.toHaveBeenCalled();

      btnVisible.classList.remove('opacity-0', 'pointer-events-none');
      await flushMicrotasks(8);
      expect(btnVisible.getAttribute('data-apogee-floating-btn-hidden')).toBeNull();
      expect(collectTargetsSpy).not.toHaveBeenCalled();

      // Zero runaway MO loops
      await flushMicrotasks(12);
      raf!.flushAll(10);
      expect(collectTargetsSpy).not.toHaveBeenCalled();

      // 6. Stage -> none leaves zero residue & stops observing class mutations
      const noneCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } });
      h.setConfig(noneCfg);
      themeOpticsPlugin.onConfig?.(noneCfg);
      raf!.flushAll(10);
      await flushMicrotasks(8);

      for (const btn of [btnHidden, btnVisible]) {
        expect(btn.getAttribute('data-apogee-floating-btn-hidden')).toBeNull();
        expect(btn.getAttribute('data-apogee-glass-host')).toBeNull();
        expect(btn.getAttribute('data-apogee-glass-role')).toBeNull();
        expect(btn.getAttribute('data-apogee-glass-attached')).toBeNull();
        expect(btn.querySelector(':scope > [data-apogee-glass-plate="1"]')).toBeNull();
        expect(btn.querySelector(':scope > .sg-point-light-local')).toBeNull();
      }

      // Mutating classes while stage is none MUST NOT re-stamp hidden attr
      btnVisible.classList.add('opacity-0', 'pointer-events-none');
      await flushMicrotasks(8);
      expect(btnVisible.getAttribute('data-apogee-floating-btn-hidden')).toBeNull();
      btnVisible.classList.remove('opacity-0', 'pointer-events-none');

      // 7. Re-enable stage -> re-attaches, then abort() leaves zero residue & ignores post-abort mutations
      h.setConfig(cfg);
      themeOpticsPlugin.onConfig?.(cfg);
      raf!.flushAll(12);
      await flushMicrotasks(8);
      expect(btnHidden.getAttribute('data-apogee-floating-btn-hidden')).toBe('1');
      expect(btnHidden.querySelector(':scope > [data-apogee-glass-plate="1"]')).not.toBeNull();

      ac.abort();
      raf!.flushAll(10);
      await flushMicrotasks(8);

      for (const btn of [btnHidden, btnVisible]) {
        expect(btn.getAttribute('data-apogee-floating-btn-hidden')).toBeNull();
        expect(btn.getAttribute('data-apogee-glass-host')).toBeNull();
        expect(btn.getAttribute('data-apogee-glass-role')).toBeNull();
        expect(btn.getAttribute('data-apogee-glass-attached')).toBeNull();
        expect(btn.querySelector(':scope > [data-apogee-glass-plate="1"]')).toBeNull();
        expect(btn.querySelector(':scope > .sg-point-light-local')).toBeNull();
      }
      expect(getSharedSoftGlassRefCount(document)).toBe(0);

      // Post-abort class toggle MUST NOT stamp anything
      btnHidden.classList.remove('opacity-0', 'pointer-events-none');
      btnHidden.classList.add('opacity-0', 'pointer-events-none');
      await flushMicrotasks(8);
      expect(btnHidden.getAttribute('data-apogee-floating-btn-hidden')).toBeNull();
    } finally {
      gfx.restore();
      waapi.restore();
      ro.restore();
    }
  });

  it('3a. Swarm sub-panel: empty/non-Swarm keeps getSharedSoftGlassRefCount === 0, Swarm Overview attaches leaf-plate strictly to bounded cards & #jump-latest (excluding .feed .msg, .o2-mrow, nested .o2-ask/.o2-tile), releases engine back to 0 when cleared, and leaves 0 residue on stage none & abort()', async () => {
    const gfx = installWebgl2And2DMock();
    try {
      // Phase 1: Non-Swarm / empty sub-panel -> ZERO WebGL2 engine acquisition
      const plain = document.createElement('div');
      plain.className = 'artifact-preview';
      plain.textContent = 'Non-Swarm artifact webview';
      document.body.appendChild(plain);

      const cfg = makeDefaultConfig({
        theme: { motion: 'precision' },
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg, surfaceRole: 'sub-panel' });
      const ac = trackAc();

      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(12);
      await flushMicrotasks(8);

      expect(getSharedSoftGlassRefCount(document)).toBe(0);
      expect(document.getElementById(REGION_A_GLASS_ID)).toBeNull();
      expect(document.documentElement.getAttribute('data-apogee-stage-passthrough')).toBe('1');

      // Even a #board containing ONLY unbounded .feed .msg & .o2-mrow keeps refCount === 0
      const board = document.createElement('div');
      board.id = 'board';
      const main = document.createElement('main');
      main.className = 'main';
      const tabOverview = document.createElement('section');
      tabOverview.id = 'tab-overview';
      const mrow = document.createElement('div');
      mrow.className = 'o2-mrow';
      mockLayoutAndRect(mrow, { top: 420, left: 20, width: 520, height: 42 });
      tabOverview.appendChild(mrow);

      const feed = document.createElement('div');
      feed.className = 'feed';
      const msg1 = document.createElement('div');
      msg1.className = 'msg';
      mockLayoutAndRect(msg1, { top: 500, left: 20, width: 520, height: 64 });
      const nestedCardInFeed = document.createElement('div');
      nestedCardInFeed.className = 'o2-card';
      mockLayoutAndRect(nestedCardInFeed, { top: 510, left: 30, width: 480, height: 44 });
      msg1.appendChild(nestedCardInFeed);
      const msg2 = document.createElement('div');
      msg2.className = 'msg';
      mockLayoutAndRect(msg2, { top: 576, left: 20, width: 520, height: 64 });
      feed.append(msg1, msg2);

      main.append(tabOverview, feed);
      board.appendChild(main);
      document.body.replaceChildren(board);

      raf!.flushAll(12);
      await flushMicrotasks(8);
      expect(getSharedSoftGlassRefCount(document)).toBe(0);

      // Phase 2: Mount bounded Swarm Overview cards + nested decoys + #jump-latest
      const goal = document.createElement('div');
      goal.className = 'o2-goal';
      mockLayoutAndRect(goal, { top: 60, left: 20, width: 520, height: 72 });
      const nestedAsk = document.createElement('div');
      nestedAsk.className = 'o2-ask';
      mockLayoutAndRect(nestedAsk, { top: 70, left: 30, width: 220, height: 40 });
      const nestedTile = document.createElement('div');
      nestedTile.className = 'o2-tile';
      mockLayoutAndRect(nestedTile, { top: 70, left: 260, width: 220, height: 40 });
      goal.append(nestedAsk, nestedTile);

      const prog = document.createElement('div');
      prog.className = 'o2-prog';
      mockLayoutAndRect(prog, { top: 144, left: 20, width: 520, height: 56 });

      const thread = document.createElement('div');
      thread.className = 'o2-th';
      mockLayoutAndRect(thread, { top: 212, left: 20, width: 520, height: 84 });
      const threadHeader = document.createElement('div');
      threadHeader.setAttribute('data-o2t', 't1');
      const threadNestedTile = document.createElement('div');
      threadNestedTile.className = 'o2-tile';
      mockLayoutAndRect(threadNestedTile, { top: 240, left: 30, width: 160, height: 32 });
      thread.append(threadHeader, threadNestedTile);

      const lead = document.createElement('div');
      lead.className = 'o2-lead';
      mockLayoutAndRect(lead, { top: 308, left: 20, width: 520, height: 68 });
      const nestedCardInLead = document.createElement('div');
      nestedCardInLead.className = 'o2-card';
      mockLayoutAndRect(nestedCardInLead, { top: 316, left: 30, width: 200, height: 44 });
      lead.appendChild(nestedCardInLead);

      const jumpLatest = document.createElement('button');
      jumpLatest.id = 'jump-latest';
      jumpLatest.style.borderRadius = '9999px';
      mockLayoutAndRect(jumpLatest, { top: 860, left: 220, width: 112, height: 28 });

      tabOverview.prepend(goal, prog, thread, lead);
      board.appendChild(jumpLatest);

      await flushMicrotasks(8);
      raf!.flushAll(12);
      await flushMicrotasks(8);

      // Lazily acquired single shared engine
      expect(getSharedSoftGlassRefCount(document)).toBe(1);
      expect(document.getElementById(REGION_A_GLASS_ID)).toBeNull();

      // Bounded cards attached strictly as leaf-plate swarm-card
      for (const card of [goal, prog, thread, lead]) {
        expect(card.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        expect(card.getAttribute('data-apogee-glass-role')).toBe('swarm-card');
        const plate = card.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
        expect(plate).not.toBeNull();
        expect(plate!.getAttribute('data-apogee-glass-attached')).toBe('1');
      }

      // #jump-latest attached strictly as leaf-plate floating-button with pill radius
      expect(jumpLatest.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(jumpLatest.getAttribute('data-apogee-glass-role')).toBe('floating-button');
      const jumpPlate = jumpLatest.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
      expect(jumpPlate).not.toBeNull();
      expect(jumpPlate!.getAttribute('data-apogee-glass-attached')).toBe('1');
      expect(jumpPlate!.style.borderRadius).toBe('14px');

      // Excluded unbounded items & nested children MUST NEVER receive Soft Glass
      for (const excluded of [
        msg1,
        msg2,
        nestedCardInFeed,
        mrow,
        nestedAsk,
        nestedTile,
        threadNestedTile,
        nestedCardInLead,
      ]) {
        expect(excluded.getAttribute('data-apogee-glass-host')).toBeNull();
        expect(excluded.getAttribute('data-apogee-glass-role')).toBeNull();
        expect(excluded.getAttribute('data-apogee-glass-attached')).toBeNull();
        expect(excluded.querySelector(':scope > [data-apogee-glass-plate="1"]')).toBeNull();
      }
      assertZeroNestedSoftGlass(document);

      // Zero runaway MO loops under sustained microtask + rAF flushes
      const collectTargetsSpy = vi.spyOn(h.host, 'collectSoftGlassTargets');
      const collectHiveSpy = vi.spyOn(h.host, 'collectSwarmHiveStages');
      await flushMicrotasks(15);
      raf!.flushAll(15);
      await flushMicrotasks(15);
      expect(collectTargetsSpy).not.toHaveBeenCalled();
      expect(collectHiveSpy).not.toHaveBeenCalled();

      // Phase 3: Remove all bounded Swarm cards & #jump-latest -> refCount drops cleanly back to 0!
      for (const el of [goal, prog, thread, lead, jumpLatest]) {
        el.remove();
      }
      await flushMicrotasks(8);
      raf!.flushAll(12);
      await flushMicrotasks(8);
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
      expect(document.querySelectorAll('[data-apogee-glass-plate="1"]')).toHaveLength(0);

      // Phase 4: Re-attach cards -> stage none leaves 0 residue -> re-enable -> abort() leaves 0 residue
      tabOverview.prepend(goal, prog);
      board.appendChild(jumpLatest);
      await flushMicrotasks(8);
      raf!.flushAll(12);
      await flushMicrotasks(8);
      expect(getSharedSoftGlassRefCount(document)).toBe(1);

      const noneCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } });
      h.setConfig(noneCfg);
      themeOpticsPlugin.onConfig?.(noneCfg);
      raf!.flushAll(12);
      await flushMicrotasks(8);

      expect(getSharedSoftGlassRefCount(document)).toBe(0);
      expect(document.documentElement.getAttribute('data-apogee-stage-passthrough')).toBeNull();
      expect(document.querySelectorAll('[data-apogee-glass-plate="1"]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-glass-host]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-glass-attached]')).toHaveLength(0);
      expect(document.querySelectorAll('.sg-point-light-local')).toHaveLength(0);

      // Re-enable -> abort() leaves 100% zero residue
      h.setConfig(cfg);
      themeOpticsPlugin.onConfig?.(cfg);
      raf!.flushAll(12);
      await flushMicrotasks(8);
      expect(getSharedSoftGlassRefCount(document)).toBe(1);

      ac.abort();
      raf!.flushAll(12);
      await flushMicrotasks(8);

      expect(getSharedSoftGlassRefCount(document)).toBe(0);
      expect(document.getElementById(STYLE_ID)).toBeNull();
      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-glass-host]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-glass-plate="1"]')).toHaveLength(0);
      for (const attr of Array.from(document.documentElement.attributes)) {
        expect(attr.name.startsWith('data-apogee-')).toBe(false);
      }
    } finally {
      gfx.restore();
    }
  });

  it('3b. Swarm sub-panel cross-re-render SmoothHeight: replacing .o2-prog with a brand-new taller .o2-prog.open node after pointerdown attaches Soft Glass and glides via WAAPI from prior height (no snap), disables under reduced/off, with 0 MO loops and 0 residue', async () => {
    const ro = installScopedResizeObserver();
    const waapi = installWaapiMock();
    const gfx = installWebgl2And2DMock();
    try {
      const board = document.createElement('div');
      board.id = 'board';
      const tabOverview = document.createElement('section');
      tabOverview.id = 'tab-overview';

      const prog1 = document.createElement('div');
      prog1.className = 'o2-prog';
      mockLayoutAndRect(prog1, { top: 100, left: 20, width: 520, height: 56 });

      const thread1 = document.createElement('div');
      thread1.className = 'o2-th';
      const t1Marker = document.createElement('div');
      t1Marker.setAttribute('data-o2t', 't1');
      thread1.appendChild(t1Marker);
      mockLayoutAndRect(thread1, { top: 168, left: 20, width: 520, height: 84 });

      tabOverview.append(prog1, thread1);
      board.appendChild(tabOverview);
      document.body.appendChild(board);

      const cfg = makeDefaultConfig({
        theme: { motion: 'precision' },
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg, surfaceRole: 'sub-panel' });
      const ac = trackAc();

      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(12);
      await flushMicrotasks(8);
      raf!.flushAll(12);

      expect(prog1.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(thread1.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(waapi.calls).toHaveLength(0);

      // 1. Simulate pointerdown click + full subtree replacement of .o2-prog -> taller .o2-prog.open
      dispatchPointerDown(prog1);
      const prog2 = document.createElement('div');
      prog2.className = 'o2-prog open';
      mockLayoutAndRect(prog2, { top: 100, left: 20, width: 520, height: 220 });
      prog1.replaceWith(prog2);

      await flushMicrotasks(8);
      raf!.flushAll(12);
      await flushMicrotasks(8);

      // Immediately attached Soft Glass on brand-new node
      expect(prog2.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(prog2.getAttribute('data-apogee-glass-role')).toBe('swarm-card');
      const prog2Plate = prog2.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
      expect(prog2Plate).not.toBeNull();
      expect(prog2Plate!.getAttribute('data-apogee-glass-attached')).toBe('1');

      // WAAPI SmoothHeight triggered on prog2 starting from prior height 56px -> 220px (NO snap!)
      const prog2Anims = waapi.calls.filter((c) => c.element === prog2);
      expect(prog2Anims.length).toBe(1);
      expect(prog2Anims[0].keyframes.length).toBeGreaterThanOrEqual(2);
      expect(prog2Anims[0].keyframes[0].height).toBe('56px');
      expect(prog2Anims[0].keyframes[prog2Anims[0].keyframes.length - 1].height).toBe('220px');
      expect(prog2.getAttribute('data-apogee-smooth-height')).toBe('1');
      expect(prog2.getAttribute('data-apogee-smooth-height-mode')).toBe('overflow-clip');

      // Settle animation
      prog2Anims[0].triggerFinish();
      raf!.flushAll(6);
      await flushMicrotasks(6);
      expect(prog2.getAttribute('data-apogee-smooth-height')).toBeNull();

      // Also verify keyed .o2-th[data-o2t="t1"] cross-re-render glides from 84px -> 196px
      dispatchPointerDown(thread1);
      const thread2 = document.createElement('div');
      thread2.className = 'o2-th open';
      const t1Marker2 = document.createElement('div');
      t1Marker2.setAttribute('data-o2t', 't1');
      thread2.appendChild(t1Marker2);
      mockLayoutAndRect(thread2, { top: 332, left: 20, width: 520, height: 196 });
      thread1.replaceWith(thread2);

      await flushMicrotasks(8);
      raf!.flushAll(12);
      await flushMicrotasks(8);

      const thread2Anims = waapi.calls.filter((c) => c.element === thread2);
      expect(thread2Anims.length).toBe(1);
      expect(thread2Anims[0].keyframes[0].height).toBe('84px');
      expect(thread2Anims[0].keyframes[thread2Anims[0].keyframes.length - 1].height).toBe('196px');
      thread2Anims[0].triggerFinish();
      raf!.flushAll(8);
      await flushMicrotasks(8);
      raf!.flushAll(8);

      // Zero runaway MO loops after settle
      const collectSpy = vi.spyOn(h.host, 'collectSoftGlassTargets');
      await flushMicrotasks(15);
      raf!.flushAll(15);
      expect(collectSpy).not.toHaveBeenCalled();

      // 2. Under motion: 'reduced' -> Soft Glass still attaches on replacement, ZERO WAAPI SmoothHeight!
      const reducedCfg = makeDefaultConfig({
        theme: { motion: 'reduced' },
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      h.setConfig(reducedCfg);
      themeOpticsPlugin.onConfig?.(reducedCfg);
      raf!.flushAll(8);
      await flushMicrotasks(6);

      const callsBeforeReduced = waapi.calls.length;
      dispatchPointerDown(prog2);
      const prog3 = document.createElement('div');
      prog3.className = 'o2-prog';
      mockLayoutAndRect(prog3, { top: 100, left: 20, width: 520, height: 56 });
      prog2.replaceWith(prog3);

      await flushMicrotasks(8);
      raf!.flushAll(12);
      await flushMicrotasks(8);

      expect(prog3.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(prog3.querySelector(':scope > [data-apogee-glass-plate="1"][data-apogee-glass-attached="1"]')).not.toBeNull();
      expect(waapi.calls.length).toBe(callsBeforeReduced);
      expect(prog3.getAttribute('data-apogee-smooth-height')).toBeNull();

      // 3. Under motion: 'off' -> Soft Glass still attaches on replacement, ZERO WAAPI SmoothHeight!
      const offCfg = makeDefaultConfig({
        theme: { motion: 'off' },
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      h.setConfig(offCfg);
      themeOpticsPlugin.onConfig?.(offCfg);
      raf!.flushAll(8);
      await flushMicrotasks(6);

      const callsBeforeOff = waapi.calls.length;
      dispatchPointerDown(prog3);
      const prog4 = document.createElement('div');
      prog4.className = 'o2-prog open';
      mockLayoutAndRect(prog4, { top: 100, left: 20, width: 520, height: 240 });
      prog3.replaceWith(prog4);

      await flushMicrotasks(8);
      raf!.flushAll(12);
      await flushMicrotasks(8);

      expect(prog4.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(prog4.querySelector(':scope > [data-apogee-glass-plate="1"][data-apogee-glass-attached="1"]')).not.toBeNull();
      expect(waapi.calls.length).toBe(callsBeforeOff);
      expect(prog4.getAttribute('data-apogee-smooth-height')).toBeNull();

      // 4. Clean zero-residue teardown on abort()
      ac.abort();
      raf!.flushAll(10);
      await flushMicrotasks(8);

      expect(getSharedSoftGlassRefCount(document)).toBe(0);
      expect(prog4.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(prog4.getAttribute('data-apogee-smooth-height')).toBeNull();
      expect(prog4.querySelector(':scope > [data-apogee-glass-plate="1"]')).toBeNull();
      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
    } finally {
      gfx.restore();
      waapi.restore();
      ro.restore();
    }
  });

  it('4. Swarm Honeycomb Hive hexagonal Soft Glass & Option A progress filament: exact sibling order, pooled flat-top hexagon <filter>, native path transparentization/hiding, Option A inner-inset filament/track/wash/sel-halo rules, SVG child-replacement survival, ineligible fallback (tiny / 20 cells / R < 36px), and 0-residue teardown', async () => {
    const gfx = installWebgl2And2DMock();
    try {
      const SVG_NS = 'http://www.w3.org/2000/svg';
      const board = document.createElement('div');
      board.id = 'board';
      const hvRoot = document.createElement('div');
      hvRoot.className = 'hv';
      hvRoot.setAttribute('data-size', 'full');
      const hvView = document.createElement('div');
      hvView.className = 'hv-view';
      const hvStage = document.createElement('div');
      hvStage.className = 'hv-stage';
      hvStage.style.width = '640px';
      hvStage.style.height = '420px';
      mockLayoutAndRect(hvStage, { top: 80, left: 40, width: 640, height: 420 });

      const hvSvg = document.createElementNS(SVG_NS, 'svg');
      hvSvg.setAttribute('class', 'hv-svg');
      hvSvg.setAttribute('viewBox', '0 0 640 420');
      mockRect(hvSvg as unknown as HTMLElement, { top: 80, left: 40, width: 640, height: 420 });

      const hvBees = document.createElement('div');
      hvBees.className = 'hv-bees';
      mockLayoutAndRect(hvBees, { top: 80, left: 40, width: 640, height: 420 });

      const baseCells: HiveCellSpec[] = [
        { key: 'c0', cx: 120, cy: 120, radius: 54, progress: 1.0, status: 'full' },
        { key: 'c1', cx: 240, cy: 120, radius: 54, progress: 0.5, status: 'busy', selected: true },
        { key: 'c2', cx: 360, cy: 120, radius: 54, progress: 0.0, status: 'warn' },
        { key: 'c3', cx: 180, cy: 230, radius: 54, progress: 0.25, status: 'bad' },
        { key: 'c4', cx: 300, cy: 230, radius: 54, progress: 0.0, status: 'busy' },
        { key: 'c5', cx: 420, cy: 230, radius: 54, progress: 0.0, status: 'default' },
      ];
      const initialSvg = populateHiveSvg(hvSvg, baseCells);

      hvStage.append(hvSvg, hvBees);
      hvView.appendChild(hvStage);
      hvRoot.appendChild(hvView);
      board.appendChild(hvRoot);
      document.body.appendChild(board);

      const attachRecords: Array<{
        el: HTMLElement;
        opts: Parameters<SoftGlassEngine['attachSurface']>[1];
        handle: SurfaceHandle;
      }> = [];
      const origAttach = SoftGlassEngine.prototype.attachSurface;
      vi.spyOn(SoftGlassEngine.prototype, 'attachSurface').mockImplementation(function (
        this: SoftGlassEngine,
        el,
        opts
      ) {
        const handle = origAttach.call(this, el, opts);
        attachRecords.push({ el, opts, handle });
        return handle;
      });

      const cfg = makeDefaultConfig({
        theme: { motion: 'precision' },
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg, surfaceRole: 'sub-panel' });
      const ac = trackAc();

      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(12);
      await flushMicrotasks(8);

      // 1. Strict owned sibling order: glass-layer -> prog-overlay -> .hv-svg -> .hv-bees
      expect(hvStage.getAttribute('data-apogee-hive-glass-active')).toBe('1');
      const glassLayer = hvStage.querySelector<HTMLElement>(':scope > [data-apogee-hive-glass-layer="1"]');
      const progOverlay = hvStage.querySelector<SVGElement>(':scope > [data-apogee-hive-prog-overlay="1"]');
      expect(glassLayer).not.toBeNull();
      expect(progOverlay).not.toBeNull();
      expect(glassLayer!.getAttribute('data-apogee-owned')).toBe('1');
      expect(progOverlay!.getAttribute('data-apogee-owned')).toBe('1');
      expect(hvSvg.getAttribute('data-apogee-hive-svg')).toBe('1');
      expect(hvBees.getAttribute('data-apogee-hive-bees')).toBe('1');

      const stageChildren = Array.from(hvStage.children);
      expect(stageChildren).toEqual([glassLayer, progOverlay, hvSvg, hvBees]);

      // 2. Hexagon flat-top local-underlay Soft Glass per cell + single shared pooled <filter>
      expect(getSharedSoftGlassRefCount(document)).toBe(1);
      const hexRecords = attachRecords.filter((r) => glassLayer!.contains(r.el));
      expect(hexRecords).toHaveLength(6);

      const filterIds = new Set<string>();
      for (const rec of hexRecords) {
        expect(rec.opts?.shape).toEqual({ kind: 'hexagon', orientation: 'flat-top' });
        expect(rec.opts?.pointLightLayer).toBe('local-underlay');
        expect(rec.el.getAttribute('data-apogee-glass-attached')).toBe('1');
        const fid = rec.handle.getDiagnostics().filterId;
        expect(fid).toBeTruthy();
        filterIds.add(fid);
      }
      expect(filterIds.size, 'all 5 equal-radius hex cells share ONE pooled <filter>').toBe(1);

      const engine = getSharedSoftGlassEngine(document);
      try {
        expect(engine.getFilterPoolStats().uniqueFilters).toBe(1);
      } finally {
        releaseSharedSoftGlassEngine(document);
      }
      assertZeroNestedSoftGlass(document);

      // 3. Transparentizes native .hv-cell & hides native .hv-prog / .hv-selring
      const cssRules = extractCssRuleBlocks(stripCssComments(REAL_THEME_CSS));
      const isHiddenByThemeCss = (el: Element): boolean => {
        if (el instanceof HTMLElement || el instanceof SVGElement) {
          const styleDisp = el.style.display;
          const styleVis = el.style.visibility;
          const styleOp = el.style.opacity;
          if (styleDisp === 'none' || styleVis === 'hidden' || styleOp === '0') return true;
        }
        return cssRules.some((r) => {
          if (
            !/display\s*:\s*none|opacity\s*:\s*0\b|visibility\s*:\s*hidden/i.test(r.body)
          ) {
            return false;
          }
          try {
            return Array.from(document.querySelectorAll(r.selector)).includes(el);
          } catch {
            return false;
          }
        });
      };

      for (const cellEl of initialSvg.cellEls) {
        expect(cellEl.getAttribute('data-apogee-hive-cell-clear')).toBe('1');
        expect(cellEl.style.pointerEvents).not.toBe('none');
      }
      for (const progEl of initialSvg.progEls) {
        expect(isHiddenByThemeCss(progEl), 'native .hv-prog must be hidden').toBe(true);
      }
      expect(isHiddenByThemeCss(initialSvg.selRingEl), 'native .hv-selring must be hidden').toBe(true);

      // 4. Option A inner-inset filament + glow, recessed track ONLY for 0 < progress < 1, wash, & outer selection halo
      const filaments = Array.from(
        progOverlay!.querySelectorAll<SVGElement>('[data-apogee-hive-filament="1"]')
      );
      const filamentGlows = Array.from(
        progOverlay!.querySelectorAll<SVGElement>('[data-apogee-hive-filament-glow="1"]')
      );
      // Cells with progress > 0: c0 (1.0), c1 (0.5), c3 (0.25) -> 3 filaments & 3 glows
      expect(filaments).toHaveLength(3);
      expect(filamentGlows).toHaveLength(3);

      const expectedFilamentCenters = [
        { cx: 120, cy: 120 },
        { cx: 240, cy: 120 },
        { cx: 180, cy: 230 },
      ];
      for (const fil of filaments) {
        const d = fil.getAttribute('d') ?? '';
        // Conformal rounded-hex uses curved corners (Q/C/A)
        expect(d).toMatch(/[QCA]/i);
        const bounds = parseSvgElementWorldBounds(fil);
        expect(bounds.count).toBeGreaterThanOrEqual(6);
        // Strictly inner-inset inside cell width (2 * 54 = 108px)
        expect(bounds.width).toBeLessThan(108 - 4);
        expect(bounds.width).toBeGreaterThan(80);
        const matchedCenter = expectedFilamentCenters.some(
          (c) => Math.abs(bounds.cx - c.cx) < 2 && Math.abs(bounds.cy - c.cy) < 2
        );
        expect(matchedCenter, `filament centered on a progress>0 cell (${bounds.cx},${bounds.cy})`).toBe(true);
      }

      // Recessed track ONLY when 0 < progress < 1: c1 (0.5) and c3 (0.25) -> strictly 2 tracks (NOT c0=1.0, c2=0, c4=0!)
      const tracks = Array.from(
        progOverlay!.querySelectorAll<SVGElement>('[data-apogee-hive-track="1"]')
      );
      expect(tracks).toHaveLength(2);
      const expectedTrackCenters = [
        { cx: 240, cy: 120 },
        { cx: 180, cy: 230 },
      ];
      for (const tr of tracks) {
        const bounds = parseSvgElementWorldBounds(tr);
        expect(bounds.width).toBeLessThan(108 - 4);
        const matchedCenter = expectedTrackCenters.some(
          (c) => Math.abs(bounds.cx - c.cx) < 2 && Math.abs(bounds.cy - c.cy) < 2
        );
        expect(matchedCenter, `track centered strictly on 0<progress<1 cell (${bounds.cx},${bounds.cy})`).toBe(true);
      }

      // Subtle inner semantic washes (full, sel, warn, bad, busy; default cell c5 has none)
      const washes = Array.from(
        progOverlay!.querySelectorAll<SVGElement>('[data-apogee-hive-wash]')
      );
      const washStatuses = washes.map((w) => w.getAttribute('data-apogee-hive-wash')).sort();
      expect(washStatuses).toEqual(['bad', 'busy', 'full', 'sel', 'warn']);
      for (const w of washes) {
        const bounds = parseSvgElementWorldBounds(w);
        expect(bounds.width).toBeLessThan(108);
      }

      // Outer selection halo strictly on selected cell c1 (240, 120), strictly enclosing the rounded cell
      const selHalos = Array.from(
        progOverlay!.querySelectorAll<SVGElement>('[data-apogee-hive-sel-halo="1"]')
      );
      expect(selHalos).toHaveLength(1);
      const haloBounds = parseSvgElementWorldBounds(selHalos[0]);
      expect(haloBounds.cx).toBeCloseTo(240, 1);
      expect(haloBounds.cy).toBeCloseTo(120, 1);
      // Flat top/bottom edges sit strictly outside cell height (2 * 54 * sqrt(3)/2 = 93.53px)
      expect(haloBounds.height).toBeGreaterThan(54 * Math.sqrt(3) + 2);
      const selWash = washes.find((w) => w.getAttribute('data-apogee-hive-wash') === 'sel')!;
      expect(haloBounds.width).toBeGreaterThan(parseSvgElementWorldBounds(selWash).width + 4);

      // 5. Survives svg.hv-svg child replacement without leaking duplicate layers or MO loops
      const updatedCells: HiveCellSpec[] = [
        { key: 'c0', cx: 120, cy: 120, radius: 54, progress: 1.0, status: 'full' },
        { key: 'c1', cx: 240, cy: 120, radius: 54, progress: 1.0, status: 'full' },
        { key: 'c2', cx: 360, cy: 120, radius: 54, progress: 0.6, status: 'busy', selected: true },
        { key: 'c3', cx: 180, cy: 230, radius: 54, progress: 0.25, status: 'bad' },
        { key: 'c4', cx: 300, cy: 230, radius: 54, progress: 0.0, status: 'default' },
      ];
      const replacedSvg = populateHiveSvg(hvSvg, updatedCells);

      await flushMicrotasks(8);
      raf!.flushAll(12);
      await flushMicrotasks(8);

      expect(hvStage.querySelectorAll('[data-apogee-hive-glass-layer="1"]')).toHaveLength(1);
      expect(hvStage.querySelectorAll('[data-apogee-hive-prog-overlay="1"]')).toHaveLength(1);
      const liveGlassLayer = hvStage.querySelector<HTMLElement>(':scope > [data-apogee-hive-glass-layer="1"]')!;
      const liveProgOverlay = hvStage.querySelector<SVGElement>(':scope > [data-apogee-hive-prog-overlay="1"]')!;
      expect(Array.from(hvStage.children)).toEqual([liveGlassLayer, liveProgOverlay, hvSvg, hvBees]);

      // Newly created native paths are re-stamped & hidden
      for (const cellEl of replacedSvg.cellEls) {
        expect(cellEl.getAttribute('data-apogee-hive-cell-clear')).toBe('1');
      }
      for (const progEl of replacedSvg.progEls) {
        expect(isHiddenByThemeCss(progEl), 'replaced .hv-prog hidden').toBe(true);
      }
      expect(isHiddenByThemeCss(replacedSvg.selRingEl), 'replaced .hv-selring hidden').toBe(true);

      // Selection halo moved to c2 (360, 120), tracks are now strictly c2 (0.6) & c3 (0.25)
      const movedHalos = Array.from(
        liveProgOverlay.querySelectorAll<SVGElement>('[data-apogee-hive-sel-halo="1"]')
      );
      expect(movedHalos).toHaveLength(1);
      const movedHaloBounds = parseSvgElementWorldBounds(movedHalos[0]);
      expect(movedHaloBounds.cx).toBeCloseTo(360, 1);
      expect(movedHaloBounds.cy).toBeCloseTo(120, 1);

      const updatedTracks = Array.from(
        liveProgOverlay.querySelectorAll<SVGElement>('[data-apogee-hive-track="1"]')
      );
      expect(updatedTracks).toHaveLength(2);
      expect(
        updatedTracks.every((tr) => {
          const b = parseSvgElementWorldBounds(tr);
          return (
            (Math.abs(b.cx - 360) < 2 && Math.abs(b.cy - 120) < 2) ||
            (Math.abs(b.cx - 180) < 2 && Math.abs(b.cy - 230) < 2)
          );
        })
      ).toBe(true);

      // Zero MO loops after child replacement
      const collectHiveSpy = vi.spyOn(h.host, 'collectSwarmHiveStages');
      await flushMicrotasks(15);
      raf!.flushAll(15);
      await flushMicrotasks(15);
      expect(collectHiveSpy).not.toHaveBeenCalled();

      // 6. Ineligible fallback tests:
      //    (a) data-size="tiny"
      hvRoot.setAttribute('data-size', 'tiny');
      await flushMicrotasks(8);
      raf!.flushAll(12);
      await flushMicrotasks(8);

      expect(hvStage.querySelector('[data-apogee-hive-glass-layer="1"]')).toBeNull();
      expect(hvStage.querySelector('[data-apogee-hive-prog-overlay="1"]')).toBeNull();
      expect(hasAnyApogeeHiveAttrs(hvRoot)).toEqual([]);
      expect(getSharedSoftGlassRefCount(document)).toBe(0);

      //    (b) Boundary eligible check: data-size="mid", 19 cells, R = 36px -> MUST mount!
      hvRoot.setAttribute('data-size', 'mid');
      const cells19: HiveCellSpec[] = Array.from({ length: 19 }, (_, idx) => ({
        key: `m${idx}`,
        cx: 60 + (idx % 5) * 90,
        cy: 60 + Math.floor(idx / 5) * 80,
        radius: 36,
        progress: idx === 0 ? 0.5 : 0,
        status: idx === 0 ? 'busy' : 'default',
      }));
      populateHiveSvg(hvSvg, cells19);
      await flushMicrotasks(8);
      raf!.flushAll(12);
      await flushMicrotasks(8);

      expect(hvStage.getAttribute('data-apogee-hive-glass-active')).toBe('1');
      expect(hvStage.querySelectorAll('[data-apogee-hive-glass-layer="1"]')).toHaveLength(1);
      expect(getSharedSoftGlassRefCount(document)).toBe(1);

      //    (c) 20 cells (> 19 cap) -> ineligible! Tears down cleanly & strips all attrs
      const cells20: HiveCellSpec[] = [
        ...cells19,
        { key: 'm19', cx: 510, cy: 300, radius: 36, progress: 0.5, status: 'busy' },
      ];
      populateHiveSvg(hvSvg, cells20);
      await flushMicrotasks(8);
      raf!.flushAll(12);
      await flushMicrotasks(8);

      expect(hvStage.querySelector('[data-apogee-hive-glass-layer="1"]')).toBeNull();
      expect(hvStage.querySelector('[data-apogee-hive-prog-overlay="1"]')).toBeNull();
      expect(hasAnyApogeeHiveAttrs(hvRoot)).toEqual([]);
      expect(getSharedSoftGlassRefCount(document)).toBe(0);

      //    (d) Re-mount eligible 5 cells, then shrink radius to R = 35px (< 36px) -> ineligible!
      hvRoot.setAttribute('data-size', 'full');
      populateHiveSvg(hvSvg, baseCells);
      await flushMicrotasks(8);
      raf!.flushAll(12);
      await flushMicrotasks(8);
      expect(hvStage.getAttribute('data-apogee-hive-glass-active')).toBe('1');

      populateHiveSvg(
        hvSvg,
        baseCells.map((c) => ({ ...c, radius: 35 }))
      );
      await flushMicrotasks(8);
      raf!.flushAll(12);
      await flushMicrotasks(8);

      expect(hvStage.querySelector('[data-apogee-hive-glass-layer="1"]')).toBeNull();
      expect(hvStage.querySelector('[data-apogee-hive-prog-overlay="1"]')).toBeNull();
      expect(hasAnyApogeeHiveAttrs(hvRoot)).toEqual([]);
      expect(getSharedSoftGlassRefCount(document)).toBe(0);

      // 7. Restore eligible stage -> verify 100% zero-residue teardown on stage none AND abort()
      populateHiveSvg(hvSvg, baseCells);
      await flushMicrotasks(8);
      raf!.flushAll(12);
      await flushMicrotasks(8);
      expect(hvStage.getAttribute('data-apogee-hive-glass-active')).toBe('1');
      expect(getSharedSoftGlassRefCount(document)).toBe(1);

      const noneCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } });
      h.setConfig(noneCfg);
      themeOpticsPlugin.onConfig?.(noneCfg);
      raf!.flushAll(12);
      await flushMicrotasks(8);

      expect(hvStage.querySelector('[data-apogee-hive-glass-layer="1"]')).toBeNull();
      expect(hvStage.querySelector('[data-apogee-hive-prog-overlay="1"]')).toBeNull();
      expect(hasAnyApogeeHiveAttrs(hvRoot)).toEqual([]);
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
      expect(Array.from(hvStage.children)).toEqual([hvSvg, hvBees]);

      // Re-enable -> abort() leaves 0 residue & ignores post-abort SVG mutations
      h.setConfig(cfg);
      themeOpticsPlugin.onConfig?.(cfg);
      raf!.flushAll(12);
      await flushMicrotasks(8);
      expect(hvStage.getAttribute('data-apogee-hive-glass-active')).toBe('1');
      expect(getSharedSoftGlassRefCount(document)).toBe(1);

      ac.abort();
      raf!.flushAll(12);
      await flushMicrotasks(8);

      expect(hvStage.querySelector('[data-apogee-hive-glass-layer="1"]')).toBeNull();
      expect(hvStage.querySelector('[data-apogee-hive-prog-overlay="1"]')).toBeNull();
      expect(hasAnyApogeeHiveAttrs(hvRoot)).toEqual([]);
      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
      expect(Array.from(hvStage.children)).toEqual([hvSvg, hvBees]);

      // Post-abort SVG replacement MUST NOT re-mount Hive glass
      populateHiveSvg(hvSvg, updatedCells);
      await flushMicrotasks(8);
      raf!.flushAll(12);
      expect(hvStage.querySelector('[data-apogee-hive-glass-layer="1"]')).toBeNull();
      expect(hasAnyApogeeHiveAttrs(hvRoot)).toEqual([]);
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
    } finally {
      gfx.restore();
    }
  });

  it('5a. Primary -> Sub-Panel cross-divider pointer bridge: posts with exact targetOrigin ("plugin://swarm--swarm_board-54282") ONLY to visible local plugin:// iframe and never to https://evil.example/ or http://localhost', async () => {
    const gfx = installWebgl2And2DMock();
    try {
      const dom = mountAntigravityWorkbenchDom();
      const pointer = trackPointer(document);

      const makeMockIframe = (
        src: string,
        rect: { top: number; left: number; width: number; height: number },
        hidden = false
      ) => {
        const iframe = document.createElement('iframe');
        iframe.setAttribute('src', src);
        if (hidden) {
          iframe.style.display = 'none';
        }
        const postMessage = vi.fn();
        Object.defineProperty(iframe, 'contentWindow', {
          configurable: true,
          value: { postMessage },
        });
        mockRect(iframe, rect);
        dom.mainBody.appendChild(iframe);
        return { iframe, postMessage };
      };

      const local = makeMockIframe('plugin://swarm--swarm_board-54282/?tab=1', {
        top: 46,
        left: 1000,
        width: 900,
        height: 956,
      });
      const evil = makeMockIframe('https://evil.example/', {
        top: 46,
        left: 1000,
        width: 900,
        height: 956,
      });
      const localhost = makeMockIframe('http://localhost:3000/app', {
        top: 46,
        left: 1000,
        width: 900,
        height: 956,
      });
      const hiddenLocal = makeMockIframe(
        'plugin://swarm--hidden-panel/?tab=0',
        { top: 46, left: 1000, width: 900, height: 956 },
        true
      );

      const cfg = makeDefaultConfig({
        theme: { motion: 'precision' },
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg, surfaceRole: 'primary', pointer });
      const ac = trackAc();

      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(12);
      await flushMicrotasks(8);

      pointer.setNativePointer({
        inside: true,
        client_x_phys: 960,
        client_y_phys: 300,
        client_w_phys: 1911,
        client_h_phys: 1002,
      });
      raf!.flushAll(4);

      expect(local.postMessage).toHaveBeenCalledTimes(1);
      const [firstPayload, firstOrigin] = local.postMessage.mock.calls[0];
      expect(firstPayload.type).toBe('apogee:subpanel-pointer');
      expect(firstPayload.inside).toBe(true);
      expect(firstPayload.x).toBeCloseTo(-40, 3);
      expect(firstPayload.y).toBeCloseTo(254, 3);
      expect(firstOrigin).toBe('plugin://swarm--swarm_board-54282');

      expect(evil.postMessage).not.toHaveBeenCalled();
      expect(localhost.postMessage).not.toHaveBeenCalled();
      expect(hiddenLocal.postMessage).not.toHaveBeenCalled();
    } finally {
      gfx.restore();
    }
  });

  it('5b. Primary -> Sub-Panel cross-divider pointer bridge: 520px proximity projection, single non-spamming exit on >520px / window leave, clean exit on stage none and abort(), and zero post-abort calls', async () => {
    const gfx = installWebgl2And2DMock();
    try {
      const dom = mountAntigravityWorkbenchDom();
      const pointer = trackPointer(document);

      const makeMockIframe = (
        src: string,
        rect: { top: number; left: number; width: number; height: number },
        hidden = false
      ) => {
        const iframe = document.createElement('iframe');
        iframe.setAttribute('src', src);
        if (hidden) {
          iframe.style.display = 'none';
        }
        const postMessage = vi.fn();
        Object.defineProperty(iframe, 'contentWindow', {
          configurable: true,
          value: { postMessage },
        });
        mockRect(iframe, rect);
        dom.mainBody.appendChild(iframe);
        return { iframe, postMessage };
      };

      const local = makeMockIframe('plugin://swarm--swarm_board-54282/?tab=1', {
        top: 46,
        left: 1000,
        width: 900,
        height: 956,
      });
      const evil = makeMockIframe('https://evil.example/', {
        top: 46,
        left: 1000,
        width: 900,
        height: 956,
      });
      const localhost = makeMockIframe('http://localhost:3000/app', {
        top: 46,
        left: 1000,
        width: 900,
        height: 956,
      });
      const hiddenLocal = makeMockIframe(
        'plugin://swarm--hidden-panel/?tab=0',
        { top: 46, left: 1000, width: 900, height: 956 },
        true
      );

      const cfg = makeDefaultConfig({
        theme: { motion: 'precision' },
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg, surfaceRole: 'primary', pointer });
      const ac = trackAc();

      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(12);
      await flushMicrotasks(8);

      const moveNative = (x: number, y: number, inside = true) => {
        pointer.setNativePointer({
          inside,
          client_x_phys: x,
          client_y_phys: y,
          client_w_phys: 1911,
          client_h_phys: 1002,
        });
      };

      // 1. Move within 520px of local iframe left edge: x = 960 -> localX = -40, y = 300 -> localY = 254
      moveNative(960, 300, true);
      raf!.flushAll(4);

      expect(local.postMessage).toHaveBeenCalledTimes(1);
      const [firstPayload] = local.postMessage.mock.calls[0];
      expect(firstPayload.type).toBe('apogee:subpanel-pointer');
      expect(firstPayload.inside).toBe(true);
      expect(firstPayload.x).toBeCloseTo(-40, 3);
      expect(firstPayload.y).toBeCloseTo(254, 3);

      // 2. Move beyond 520px (x = 400 -> localX = -600): sends EXACTLY ONE { inside: false } exit message
      moveNative(400, 300, true);
      raf!.flushAll(4);

      expect(local.postMessage).toHaveBeenCalledTimes(2);
      expect(local.postMessage.mock.calls[1][0]).toMatchObject({
        type: 'apogee:subpanel-pointer',
        inside: false,
      });

      // Further pointer moves beyond 520px MUST NOT spam exit messages
      moveNative(350, 310, true);
      moveNative(200, 320, true);
      moveNative(100, 330, true);
      raf!.flushAll(6);
      expect(local.postMessage).toHaveBeenCalledTimes(2);

      // 3. Re-enter proximity (localX = -20) -> posts inside:true, then pointer leaves window -> single exit
      moveNative(980, 246, true);
      raf!.flushAll(4);
      expect(local.postMessage).toHaveBeenCalledTimes(3);
      expect(local.postMessage.mock.calls[2][0].type).toBe('apogee:subpanel-pointer');
      expect(local.postMessage.mock.calls[2][0].inside).toBe(true);
      expect(local.postMessage.mock.calls[2][0].x).toBeCloseTo(-20, 3);
      expect(local.postMessage.mock.calls[2][0].y).toBeCloseTo(200, 3);

      moveNative(0, 0, false);
      raf!.flushAll(4);
      expect(local.postMessage).toHaveBeenCalledTimes(4);
      expect(local.postMessage.mock.calls[3][0]).toMatchObject({
        type: 'apogee:subpanel-pointer',
        inside: false,
      });

      // Repeated leave calls MUST NOT spam
      moveNative(0, 0, false);
      raf!.flushAll(4);
      expect(local.postMessage).toHaveBeenCalledTimes(4);

      // 4. Stage disable (none) sends { inside: false } cleanly & halts further bridging
      moveNative(960, 300, true);
      raf!.flushAll(4);
      expect(local.postMessage).toHaveBeenCalledTimes(5);
      expect(local.postMessage.mock.calls[4][0].inside).toBe(true);

      const noneCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } });
      h.setConfig(noneCfg);
      themeOpticsPlugin.onConfig?.(noneCfg);
      raf!.flushAll(6);
      await flushMicrotasks(6);

      expect(local.postMessage).toHaveBeenCalledTimes(6);
      expect(local.postMessage.mock.calls[5][0]).toMatchObject({
        type: 'apogee:subpanel-pointer',
        inside: false,
      });

      // Pointer moves while stage is disabled MUST NOT bridge
      moveNative(970, 310, true);
      moveNative(1050, 320, true);
      raf!.flushAll(4);
      expect(local.postMessage).toHaveBeenCalledTimes(6);

      // 5. Re-enable stage -> bridge active -> abort() sends clean exit & zero post-abort calls
      h.setConfig(cfg);
      themeOpticsPlugin.onConfig?.(cfg);
      raf!.flushAll(10);
      await flushMicrotasks(6);

      moveNative(960, 300, true);
      raf!.flushAll(4);
      const countBeforeAbort = local.postMessage.mock.calls.length;
      expect(local.postMessage.mock.calls[countBeforeAbort - 1][0].inside).toBe(true);

      ac.abort();
      raf!.flushAll(6);
      await flushMicrotasks(6);

      const countAfterAbort = local.postMessage.mock.calls.length;
      expect(countAfterAbort).toBe(countBeforeAbort + 1);
      expect(local.postMessage.mock.calls[countAfterAbort - 1][0]).toMatchObject({
        type: 'apogee:subpanel-pointer',
        inside: false,
      });

      // Post-abort pointer traffic MUST produce ZERO postMessage calls
      moveNative(950, 290, true);
      moveNative(1020, 310, true);
      moveNative(0, 0, false);
      raf!.flushAll(6);
      expect(local.postMessage).toHaveBeenCalledTimes(countAfterAbort);

      // Disallowed and hidden iframes NEVER received a single postMessage across the entire run
      expect(evil.postMessage).not.toHaveBeenCalled();
      expect(localhost.postMessage).not.toHaveBeenCalled();
      expect(hiddenLocal.postMessage).not.toHaveBeenCalled();
    } finally {
      gfx.restore();
    }
  });

  it('6. Swarm sub-panel CSS (raw & LightningCSS-minified): neutralizes ancestor CSS animation on [data-apogee-swarm-clip="header"] under data-apogee-stage-passthrough="1", with 0 raw host selectors and 0 border-radius declarations', () => {
    const rawNoComments = stripCssComments(REAL_THEME_CSS);
    const minified = new TextDecoder().decode(
      lightningTransform({
        filename: 'theme.css',
        code: Buffer.from(REAL_THEME_CSS, 'utf8'),
        minify: true,
      }).code
    );

    const setRootAttrs = (attrs: Record<string, string | null>): void => {
      for (const attr of Array.from(document.documentElement.attributes)) {
        if (attr.name.startsWith('data-apogee-')) {
          document.documentElement.removeAttribute(attr.name);
        }
      }
      for (const [k, v] of Object.entries(attrs)) {
        if (v !== null) document.documentElement.setAttribute(k, v);
      }
    };

    const matchesTarget = (selector: string, target: Element): boolean => {
      try {
        return Array.from(document.querySelectorAll(selector)).includes(target);
      } catch {
        return false;
      }
    };

    const headerClipTab = document.createElement('section');
    headerClipTab.setAttribute('data-apogee-swarm-clip', 'header');
    const toolbarClipFeed = document.createElement('div');
    toolbarClipFeed.setAttribute('data-apogee-swarm-clip', 'toolbar');
    const unstampedTab = document.createElement('section');
    document.body.append(headerClipTab, toolbarClipFeed, unstampedTab);

    for (const [label, css] of [
      ['raw', rawNoComments],
      ['minified', minified],
    ] as const) {
      // Zero raw host selectors & zero border-radius declarations in theme.css
      expect(css, `${label}: zero data-testid=`).not.toMatch(/data-testid\s*=/i);
      expect(css, `${label}: zero .agy-`).not.toMatch(/(?:^|[^\w-])\.agy-/);
      expect(css, `${label}: zero .o2-`).not.toMatch(/(?:^|[^\w-])\.o2-/);
      expect(css, `${label}: zero .hv-`).not.toMatch(/(?:^|[^\w-])\.hv-/);
      expect(css, `${label}: zero #board`).not.toMatch(/#board\b/i);
      expect(css, `${label}: zero #tab-graph`).not.toMatch(/#tab-graph\b/i);
      expect(css, `${label}: zero #tab-overview`).not.toMatch(/#tab-overview\b/i);
      expect(css, `${label}: zero .tab-body`).not.toMatch(/(?:^|[^\w-])\.tab-body\b/i);
      expect(css, `${label}: zero #jump-latest`).not.toMatch(/#jump-latest\b/i);
      expect(css, `${label}: zero border-radius:`).not.toMatch(/border-radius\s*:/i);
      expect(css, `${label}: zero @keyframes`).not.toMatch(/@keyframes\b/i);
      expect(css, `${label}: zero @property`).not.toMatch(/@property\b/i);

      const rules = extractCssRuleBlocks(css);
      const animationNeutralizeRules = rules.filter(
        (r) =>
          /data-apogee-swarm-clip/i.test(r.selector) &&
          /(?:^|;)\s*animation(?:-name)?\s*:\s*none\s*!important\b/i.test(r.body)
      );

      // Active sub-panel with stage passthrough -> MUST neutralize CSS animation on [data-apogee-swarm-clip='header']
      setRootAttrs({
        'data-apogee-active': '1',
        'data-apogee-surface-role': 'sub-panel',
        'data-apogee-stage-passthrough': '1',
      });

      expect(
        animationNeutralizeRules.some((r) => matchesTarget(r.selector, headerClipTab)),
        `${label}: [data-apogee-swarm-clip='header'] must match animation: none !important under stage-passthrough='1'`
      ).toBe(true);

      // Must NOT leak onto unstamped sections
      expect(
        animationNeutralizeRules.some((r) => matchesTarget(r.selector, unstampedTab)),
        `${label}: unstamped <section> must NOT match swarm-clip animation override`
      ).toBe(false);

      // Negative scoping: inactive stage (no data-apogee-stage-passthrough) MUST NOT match
      setRootAttrs({
        'data-apogee-active': '1',
        'data-apogee-surface-role': 'sub-panel',
      });
      expect(
        animationNeutralizeRules.some((r) => matchesTarget(r.selector, headerClipTab)),
        `${label}: MUST NOT neutralize animation when data-apogee-stage-passthrough is absent`
      ).toBe(false);

      // Negative scoping: plugin inactive (no data-apogee-active) MUST NOT match
      setRootAttrs({
        'data-apogee-surface-role': 'sub-panel',
        'data-apogee-stage-passthrough': '1',
      });
      expect(
        animationNeutralizeRules.some((r) => matchesTarget(r.selector, headerClipTab)),
        `${label}: MUST NOT neutralize animation when data-apogee-active is absent`
      ).toBe(false);
    }
  });

  it('7. Swarm tab switch end-to-end: switching #tab-graph from inactive (display: none) to .tab-body.active (even with opacity: 0) immediately mounts hexagonal Soft Glass (data-apogee-hive-glass-active="1" and 1 plate per eligible cell) without a cell click, and cleanly tears down on switch away or plugin abort', async () => {
    const gfx = installWebgl2And2DMock();
    try {
      const SVG_NS = 'http://www.w3.org/2000/svg';

      // Real Swarm tab stylesheet: inactive .tab-body is display:none; active .tab-body.active starts Frame 0 at opacity:0
      const hostTabStyle = document.createElement('style');
      hostTabStyle.textContent = `
        .tab-body { display: none; }
        .tab-body.active { display: block; opacity: 0; }
      `;
      document.head.appendChild(hostTabStyle);

      const board = document.createElement('div');
      board.id = 'board';
      const header = document.createElement('header');
      header.className = 'header';
      mockLayoutAndRect(header, { top: 0, left: 0, width: 720, height: 48 });

      const main = document.createElement('main');
      main.className = 'main';

      // Tab 1: Overview (initially active, even at Frame 0 opacity:0)
      const tabOverview = document.createElement('section');
      tabOverview.id = 'tab-overview';
      tabOverview.className = 'tab-body active';
      const goalCard = document.createElement('div');
      goalCard.className = 'o2-goal';
      mockLayoutAndRect(goalCard, { top: 72, left: 20, width: 520, height: 76 });
      tabOverview.appendChild(goalCard);

      // Tab 2: Graph (initially INACTIVE -> display: none) with pre-rendered 5-cell Honeycomb Hive
      const tabGraph = document.createElement('section');
      tabGraph.id = 'tab-graph';
      tabGraph.className = 'tab-body';

      const hvRoot = document.createElement('div');
      hvRoot.className = 'hv';
      hvRoot.setAttribute('data-size', 'full');
      const hvView = document.createElement('div');
      hvView.className = 'hv-view';
      const hvStage = document.createElement('div');
      hvStage.className = 'hv-stage';
      hvStage.style.width = '640px';
      hvStage.style.height = '420px';

      const hvSvg = document.createElementNS(SVG_NS, 'svg');
      hvSvg.setAttribute('class', 'hv-svg');
      hvSvg.setAttribute('viewBox', '0 0 640 420');

      const hvBees = document.createElement('div');
      hvBees.className = 'hv-bees';

      // Dynamic geometry mirroring Chromium: 0x0 while #tab-graph is display:none, 640x420 when .active!
      const defineStageGeometry = (node: Element) => {
        Object.defineProperty(node, 'getBoundingClientRect', {
          configurable: true,
          value: () => {
            const visible = tabGraph.classList.contains('active') && tabGraph.style.display !== 'none';
            const r = visible
              ? { top: 80, left: 40, width: 640, height: 420 }
              : { top: 0, left: 0, width: 0, height: 0 };
            return {
              ...r,
              right: r.left + r.width,
              bottom: r.top + r.height,
              x: r.left,
              y: r.top,
              toJSON: () => r,
            };
          },
        });
      };
      defineStageGeometry(hvStage);
      defineStageGeometry(hvSvg);
      defineStageGeometry(hvBees);

      const hiveCells: HiveCellSpec[] = [
        { key: 'g0', cx: 120, cy: 120, radius: 54, progress: 1.0, status: 'full' },
        { key: 'g1', cx: 240, cy: 120, radius: 54, progress: 0.5, status: 'busy', selected: true },
        { key: 'g2', cx: 360, cy: 120, radius: 54, progress: 0.0, status: 'warn' },
        { key: 'g3', cx: 180, cy: 230, radius: 54, progress: 0.3, status: 'bad' },
        { key: 'g4', cx: 300, cy: 230, radius: 54, progress: 0.0, status: 'default' },
      ];
      populateHiveSvg(hvSvg, hiveCells);

      hvStage.append(hvSvg, hvBees);
      hvView.appendChild(hvStage);
      hvRoot.appendChild(hvView);
      tabGraph.appendChild(hvRoot);

      // Tab 3: Empty Raw tab (for verifying switch away drops engine refCount cleanly to 0)
      const tabRaw = document.createElement('section');
      tabRaw.id = 'tab-raw';
      tabRaw.className = 'tab-body';

      main.append(tabOverview, tabGraph, tabRaw);
      board.append(header, main);
      document.body.appendChild(board);

      // Sanity check initial tab computed styles
      expect(window.getComputedStyle(tabGraph).display).toBe('none');
      expect(window.getComputedStyle(tabOverview).display).toBe('block');
      expect(window.getComputedStyle(tabOverview).opacity).toBe('0');

      const attachRecords: Array<{
        el: HTMLElement;
        opts: Parameters<SoftGlassEngine['attachSurface']>[1];
        handle: SurfaceHandle;
      }> = [];
      const origAttach = SoftGlassEngine.prototype.attachSurface;
      vi.spyOn(SoftGlassEngine.prototype, 'attachSurface').mockImplementation(function (
        this: SoftGlassEngine,
        el,
        opts
      ) {
        const handle = origAttach.call(this, el, opts);
        attachRecords.push({ el, opts, handle });
        return handle;
      });

      const cfg = makeDefaultConfig({
        theme: { motion: 'precision' },
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg, surfaceRole: 'sub-panel' });
      const ac = trackAc();

      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(12);
      await flushMicrotasks(8);
      raf!.flushAll(12);

      // 1. Before tab switch: #tab-graph is inactive (display: none) -> ZERO Hive glass mounted;
      //    #tab-overview is active (even with opacity: 0) -> .o2-goal mounted!
      expect(document.documentElement.getAttribute('data-apogee-stage-passthrough')).toBe('1');
      expect(tabOverview.getAttribute('data-apogee-swarm-clip')).toBe('header');
      expect(tabGraph.getAttribute('data-apogee-swarm-clip')).toBe('header');
      expect(hvStage.getAttribute('data-apogee-hive-glass-active')).toBeNull();
      expect(hvStage.querySelector('[data-apogee-hive-glass-layer="1"]')).toBeNull();
      expect(hvStage.querySelector('[data-apogee-hive-prog-overlay="1"]')).toBeNull();
      expect(hasAnyApogeeHiveAttrs(hvRoot)).toEqual([]);
      expect(goalCard.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(goalCard.querySelector(':scope > [data-apogee-glass-plate="1"][data-apogee-glass-attached="1"]')).not.toBeNull();

      // 2. Switch tab: Overview -> Graph via pure class toggle ONLY (NO cell click, NO SVG child mutation!)
      //    #tab-graph becomes .tab-body.active with computed display:block & opacity:0 (Frame 0).
      attachRecords.length = 0;
      tabOverview.classList.remove('active');
      tabGraph.classList.add('active');
      expect(window.getComputedStyle(tabGraph).display).toBe('block');
      expect(window.getComputedStyle(tabGraph).opacity).toBe('0');

      await flushMicrotasks(8);
      raf!.flushAll(12);
      await flushMicrotasks(8);

      // Immediately mounts hexagonal Soft Glass (data-apogee-hive-glass-active="1" and 1 plate per eligible cell)!
      expect(hvStage.getAttribute('data-apogee-hive-glass-active')).toBe('1');
      const glassLayer = hvStage.querySelector<HTMLElement>(':scope > [data-apogee-hive-glass-layer="1"]');
      const progOverlay = hvStage.querySelector<SVGElement>(':scope > [data-apogee-hive-prog-overlay="1"]');
      expect(glassLayer).not.toBeNull();
      expect(progOverlay).not.toBeNull();
      expect(Array.from(hvStage.children)).toEqual([glassLayer, progOverlay, hvSvg, hvBees]);

      const attachedPlates = Array.from(
        glassLayer!.querySelectorAll<HTMLElement>('[data-apogee-glass-attached="1"]')
      );
      expect(attachedPlates).toHaveLength(hiveCells.length);

      const hexAttachRecs = attachRecords.filter((r) => glassLayer!.contains(r.el));
      expect(hexAttachRecs).toHaveLength(hiveCells.length);
      const uniqueFilterIds = new Set(hexAttachRecs.map((r) => r.handle.getDiagnostics().filterId));
      expect(uniqueFilterIds.size).toBe(1);
      for (const rec of hexAttachRecs) {
        expect(rec.opts?.shape).toEqual({ kind: 'hexagon', orientation: 'flat-top' });
        expect(rec.opts?.pointLightLayer).toBe('local-underlay');
      }

      // Previously active Overview card cleanly detached when Overview went inactive
      expect(goalCard.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(goalCard.querySelector(':scope > [data-apogee-glass-plate="1"]')).toBeNull();
      assertZeroNestedSoftGlass(document);

      // Zero runaway MO loops after mounting
      const collectHiveSpy = vi.spyOn(h.host, 'collectSwarmHiveStages');
      await flushMicrotasks(12);
      raf!.flushAll(12);
      await flushMicrotasks(12);
      expect(collectHiveSpy).not.toHaveBeenCalled();

      // 3. Switch away from #tab-graph -> empty #tab-raw: cleanly tears down Hive glass & releases engine to 0
      tabGraph.classList.remove('active');
      tabRaw.classList.add('active');
      expect(window.getComputedStyle(tabGraph).display).toBe('none');

      await flushMicrotasks(8);
      raf!.flushAll(12);
      await flushMicrotasks(8);

      expect(hvStage.getAttribute('data-apogee-hive-glass-active')).toBeNull();
      expect(hvStage.querySelector('[data-apogee-hive-glass-layer="1"]')).toBeNull();
      expect(hvStage.querySelector('[data-apogee-hive-prog-overlay="1"]')).toBeNull();
      expect(hasAnyApogeeHiveAttrs(hvRoot)).toEqual([]);
      expect(Array.from(hvStage.children)).toEqual([hvSvg, hvBees]);
      expect(getSharedSoftGlassRefCount(document)).toBe(0);

      // 4. Switch back to #tab-graph (with explicit inline opacity: 0 on #tab-graph, still NO cell click) ->
      //    re-mounts immediately, then plugin abort() leaves 0 residue and ignores post-abort switches
      tabRaw.classList.remove('active');
      tabGraph.classList.add('active');
      tabGraph.style.display = 'block';
      tabGraph.style.opacity = '0';

      await flushMicrotasks(8);
      raf!.flushAll(12);
      await flushMicrotasks(8);

      expect(hvStage.getAttribute('data-apogee-hive-glass-active')).toBe('1');
      const remountedLayer = hvStage.querySelector<HTMLElement>(':scope > [data-apogee-hive-glass-layer="1"]');
      expect(remountedLayer).not.toBeNull();
      expect(remountedLayer!.querySelectorAll('[data-apogee-glass-attached="1"]')).toHaveLength(
        hiveCells.length
      );
      expect(getSharedSoftGlassRefCount(document)).toBe(1);

      ac.abort();
      raf!.flushAll(12);
      await flushMicrotasks(8);

      expect(hvStage.getAttribute('data-apogee-hive-glass-active')).toBeNull();
      expect(hvStage.querySelector('[data-apogee-hive-glass-layer="1"]')).toBeNull();
      expect(hvStage.querySelector('[data-apogee-hive-prog-overlay="1"]')).toBeNull();
      expect(hasAnyApogeeHiveAttrs(hvRoot)).toEqual([]);
      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
      expect(Array.from(hvStage.children)).toEqual([hvSvg, hvBees]);

      // Post-abort tab toggle MUST NOT re-mount Hive glass
      tabGraph.classList.remove('active');
      tabGraph.classList.add('active');
      await flushMicrotasks(8);
      raf!.flushAll(12);
      expect(hvStage.getAttribute('data-apogee-hive-glass-active')).toBeNull();
      expect(hvStage.querySelector('[data-apogee-hive-glass-layer="1"]')).toBeNull();
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
    } finally {
      gfx.restore();
    }
  });

  it('8. theme.css (raw & LightningCSS-minified): neutralizes animation: none !important on [data-apogee-swarm-tab-pane="1"] (sub-panel passthrough) AND [data-apogee-glass-role="floating-button"][data-apogee-glass-host="leaf-plate"], with 0 raw host selectors and 0 border-radius declarations', () => {
    const rawNoComments = stripCssComments(REAL_THEME_CSS);
    const minified = new TextDecoder().decode(
      lightningTransform({
        filename: 'theme.css',
        code: Buffer.from(REAL_THEME_CSS, 'utf8'),
        minify: true,
      }).code
    );

    const setRootAttrs = (attrs: Record<string, string | null>): void => {
      for (const attr of Array.from(document.documentElement.attributes)) {
        if (attr.name.startsWith('data-apogee-')) {
          document.documentElement.removeAttribute(attr.name);
        }
      }
      for (const [k, v] of Object.entries(attrs)) {
        if (v !== null) document.documentElement.setAttribute(k, v);
      }
    };

    const matchesTarget = (selector: string, target: Element): boolean => {
      try {
        return Array.from(document.querySelectorAll(selector)).includes(target);
      } catch {
        return false;
      }
    };

    const tabPane = document.createElement('section');
    tabPane.setAttribute('data-apogee-swarm-tab-pane', '1');
    const plainSection = document.createElement('section');

    const floatBtn = document.createElement('button');
    floatBtn.setAttribute('data-apogee-glass-role', 'floating-button');
    floatBtn.setAttribute('data-apogee-glass-host', 'leaf-plate');
    const cardHost = document.createElement('div');
    cardHost.setAttribute('data-apogee-glass-role', 'swarm-card');
    cardHost.setAttribute('data-apogee-glass-host', 'leaf-plate');
    const plainBtn = document.createElement('button');

    document.body.append(tabPane, plainSection, floatBtn, cardHost, plainBtn);

    for (const [label, css] of [
      ['raw', rawNoComments],
      ['minified', minified],
    ] as const) {
      // Zero raw host selectors & zero border-radius declarations
      expect(css, `${label}: zero data-testid=`).not.toMatch(/data-testid\s*=/i);
      expect(css, `${label}: zero .agy-`).not.toMatch(/(?:^|[^\w-])\.agy-/);
      expect(css, `${label}: zero .o2-`).not.toMatch(/(?:^|[^\w-])\.o2-/);
      expect(css, `${label}: zero .hv-`).not.toMatch(/(?:^|[^\w-])\.hv-/);
      expect(css, `${label}: zero #board`).not.toMatch(/#board\b/i);
      expect(css, `${label}: zero #tab-graph`).not.toMatch(/#tab-graph\b/i);
      expect(css, `${label}: zero #tab-overview`).not.toMatch(/#tab-overview\b/i);
      expect(css, `${label}: zero #tab-feed`).not.toMatch(/#tab-feed\b/i);
      expect(css, `${label}: zero .tab-body`).not.toMatch(/(?:^|[^\w-])\.tab-body\b/i);
      expect(css, `${label}: zero #jump-latest`).not.toMatch(/#jump-latest\b/i);
      expect(css, `${label}: zero border-radius:`).not.toMatch(/border-radius\s*:/i);
      expect(css, `${label}: zero @keyframes`).not.toMatch(/@keyframes\b/i);
      expect(css, `${label}: zero @property`).not.toMatch(/@property\b/i);

      const rules = extractCssRuleBlocks(css);
      const animNoneRe = /(?:^|;)\s*animation(?:-name)?\s*:\s*none\s*!important\b/i;

      // 8a. [data-apogee-swarm-tab-pane='1'] under sub-panel passthrough -> animation: none !important
      const tabPaneAnimRules = rules.filter(
        (r) => /data-apogee-swarm-tab-pane/i.test(r.selector) && animNoneRe.test(r.body)
      );
      expect(
        tabPaneAnimRules.length,
        `${label}: must contain animation: none !important rule for [data-apogee-swarm-tab-pane='1']`
      ).toBeGreaterThanOrEqual(1);

      setRootAttrs({
        'data-apogee-active': '1',
        'data-apogee-surface-role': 'sub-panel',
        'data-apogee-stage-passthrough': '1',
      });
      expect(
        tabPaneAnimRules.some((r) => matchesTarget(r.selector, tabPane)),
        `${label}: [data-apogee-swarm-tab-pane='1'] must match animation: none !important under sub-panel passthrough`
      ).toBe(true);
      expect(
        tabPaneAnimRules.some((r) => matchesTarget(r.selector, plainSection)),
        `${label}: unstamped <section> must NOT match swarm-tab-pane animation rule`
      ).toBe(false);

      // Negative scoping for [data-apogee-swarm-tab-pane='1']
      setRootAttrs({
        'data-apogee-active': '1',
        'data-apogee-surface-role': 'sub-panel',
      });
      expect(
        tabPaneAnimRules.some((r) => matchesTarget(r.selector, tabPane)),
        `${label}: MUST NOT neutralize tab-pane animation when data-apogee-stage-passthrough is absent`
      ).toBe(false);

      setRootAttrs({
        'data-apogee-surface-role': 'sub-panel',
        'data-apogee-stage-passthrough': '1',
      });
      expect(
        tabPaneAnimRules.some((r) => matchesTarget(r.selector, tabPane)),
        `${label}: MUST NOT neutralize tab-pane animation when data-apogee-active is absent`
      ).toBe(false);

      setRootAttrs({
        'data-apogee-active': '1',
        'data-apogee-surface-role': 'primary',
        'data-apogee-stage-active': '1',
      });
      expect(
        tabPaneAnimRules.some((r) => matchesTarget(r.selector, tabPane)),
        `${label}: MUST NOT neutralize tab-pane animation on primary surface without stage-passthrough`
      ).toBe(false);

      // 8b. [data-apogee-glass-role='floating-button'][data-apogee-glass-host='leaf-plate'] -> animation: none !important
      const floatingBtnAnimRules = rules.filter(
        (r) =>
          /data-apogee-glass-role\s*=\s*['"]?floating-button['"]?/i.test(r.selector) &&
          animNoneRe.test(r.body)
      );
      expect(
        floatingBtnAnimRules.length,
        `${label}: must contain animation: none !important rule for floating-button leaf-plate`
      ).toBeGreaterThanOrEqual(1);

      for (const modeAttr of ['data-apogee-stage-active', 'data-apogee-stage-passthrough'] as const) {
        setRootAttrs({
          'data-apogee-active': '1',
          [modeAttr]: '1',
        });
        expect(
          floatingBtnAnimRules.some((r) => matchesTarget(r.selector, floatBtn)),
          `${label}: floating-button leaf-plate must match animation: none !important under ${modeAttr}='1'`
        ).toBe(true);
        expect(
          floatingBtnAnimRules.some((r) => matchesTarget(r.selector, plainBtn)),
          `${label}: unstamped <button> must NOT match floating-button animation rule`
        ).toBe(false);
        expect(
          floatingBtnAnimRules.some((r) => matchesTarget(r.selector, cardHost)),
          `${label}: swarm-card leaf-plate must NOT match floating-button animation rule`
        ).toBe(false);
      }

      // Negative scoping for floating-button animation neutralization
      setRootAttrs({ 'data-apogee-active': '1' });
      expect(
        floatingBtnAnimRules.some((r) => matchesTarget(r.selector, floatBtn)),
        `${label}: floating-button animation rule MUST NOT match without stage-active or stage-passthrough`
      ).toBe(false);

      setRootAttrs({ 'data-apogee-stage-passthrough': '1' });
      expect(
        floatingBtnAnimRules.some((r) => matchesTarget(r.selector, floatBtn)),
        `${label}: floating-button animation rule MUST NOT match when data-apogee-active is absent`
      ).toBe(false);
    }
  });

  it('9. Swarm sub-panel E2E: Overview -> Board (#tab-feed.tab-body.active) where #jump-latest removes .hidden with inline opacity: 0 mounts leaf-plate Soft Glass immediately and stamps data-apogee-swarm-tab-pane="1"; Overview -> Board -> Overview reuses cached SDF maps with 0 toDataURL re-encodes while releasing getSharedSoftGlassRefCount(document) to 0 when idle; ac.abort() removes all data-apogee-swarm-tab-pane attributes (0 residue)', async () => {
    const gfx = installWebgl2And2DMock();
    try {
      const getToDataUrlCount = (): number =>
        (HTMLCanvasElement.prototype.toDataURL as unknown as ReturnType<typeof vi.fn>).mock.calls
          .length;

      const hostStyle = document.createElement('style');
      hostStyle.textContent = `
        .tab-body { display: none; }
        .tab-body.active { display: block; opacity: 0; }
        #jump-latest.hidden { display: none; }
      `;
      document.head.appendChild(hostStyle);

      const board = document.createElement('div');
      board.id = 'board';
      const header = document.createElement('header');
      header.className = 'header';
      mockLayoutAndRect(header, { top: 0, left: 0, width: 720, height: 48 });

      const main = document.createElement('main');
      main.className = 'main';

      // Tab 1: Overview (initially active)
      const tabOverview = document.createElement('section');
      tabOverview.id = 'tab-overview';
      tabOverview.className = 'tab-body active';

      const goalCard = document.createElement('div');
      goalCard.className = 'o2-goal';
      const progCard = document.createElement('div');
      progCard.className = 'o2-prog';

      const bindDynamicRect = (
        node: HTMLElement,
        isVisible: () => boolean,
        rect: { top: number; left: number; width: number; height: number }
      ) => {
        Object.defineProperty(node, 'offsetWidth', {
          configurable: true,
          get: () => (isVisible() ? rect.width : 0),
        });
        Object.defineProperty(node, 'offsetHeight', {
          configurable: true,
          get: () => (isVisible() ? rect.height : 0),
        });
        Object.defineProperty(node, 'getBoundingClientRect', {
          configurable: true,
          value: () => {
            const r = isVisible() ? rect : { top: 0, left: 0, width: 0, height: 0 };
            return {
              ...r,
              right: r.left + r.width,
              bottom: r.top + r.height,
              x: r.left,
              y: r.top,
              toJSON: () => r,
            };
          },
        });
      };

      bindDynamicRect(
        goalCard,
        () => tabOverview.classList.contains('active'),
        { top: 72, left: 20, width: 520, height: 76 }
      );
      bindDynamicRect(
        progCard,
        () => tabOverview.classList.contains('active'),
        { top: 160, left: 20, width: 520, height: 56 }
      );
      tabOverview.append(goalCard, progCard);

      // Tab 2: Board / Feed (initially inactive, #jump-latest initially .hidden)
      const tabFeed = document.createElement('section');
      tabFeed.id = 'tab-feed';
      tabFeed.className = 'tab-body';

      const feedList = document.createElement('div');
      feedList.id = 'feed';
      feedList.className = 'feed';
      const feedMsg = document.createElement('article');
      feedMsg.className = 'msg';
      mockLayoutAndRect(feedMsg, { top: 100, left: 20, width: 520, height: 64 });
      feedList.appendChild(feedMsg);

      const jumpLatest = document.createElement('button');
      jumpLatest.id = 'jump-latest';
      jumpLatest.className = 'hidden';
      jumpLatest.textContent = '↓ Latest';
      jumpLatest.style.borderRadius = '9999px';
      bindDynamicRect(
        jumpLatest,
        () =>
          tabFeed.classList.contains('active') && !jumpLatest.classList.contains('hidden'),
        { top: 820, left: 300, width: 112, height: 28 }
      );
      tabFeed.append(feedList, jumpLatest);

      // Tab 3 & Tab 4: Graph & Empty Raw
      const tabGraph = document.createElement('section');
      tabGraph.id = 'tab-graph';
      tabGraph.className = 'tab-body';

      const tabRaw = document.createElement('section');
      tabRaw.id = 'tab-raw';
      tabRaw.className = 'tab-body';

      // Decoys: owned .tab-body inside #board & orphan .tab-body outside #board MUST NEVER be stamped
      const ownedTabDecoy = document.createElement('section');
      ownedTabDecoy.className = 'tab-body';
      ownedTabDecoy.setAttribute('data-apogee-owned', '1');
      const orphanTabDecoy = document.createElement('section');
      orphanTabDecoy.className = 'tab-body';

      main.append(tabOverview, tabFeed, tabGraph, tabRaw, ownedTabDecoy);
      board.append(header, main);
      document.body.append(board, orphanTabDecoy);

      const cfg = makeDefaultConfig({
        theme: { motion: 'precision' },
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg, surfaceRole: 'sub-panel' });
      const ac = trackAc();

      // Phase 1: Mount in sub-panel mode on Overview
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(12);
      await flushMicrotasks(8);
      raf!.flushAll(12);

      // All non-owned #board .tab-body panes are stamped with data-apogee-swarm-tab-pane="1"
      for (const pane of [tabOverview, tabFeed, tabGraph, tabRaw]) {
        expect(
          pane.getAttribute('data-apogee-swarm-tab-pane'),
          `expected ${pane.id} to be stamped with data-apogee-swarm-tab-pane="1"`
        ).toBe('1');
      }
      expect(ownedTabDecoy.getAttribute('data-apogee-swarm-tab-pane')).toBeNull();
      expect(orphanTabDecoy.getAttribute('data-apogee-swarm-tab-pane')).toBeNull();

      // Overview cards mounted leaf-plate Soft Glass; #jump-latest (hidden) is not mounted
      expect(goalCard.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(progCard.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(jumpLatest.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(feedMsg.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(getSharedSoftGlassRefCount(document)).toBe(1);
      expect(getToDataUrlCount()).toBeGreaterThan(0);

      // Phase 2: Switch Overview -> Board (#tab-feed.tab-body.active) while #jump-latest is STILL .hidden
      // -> Overview detaches and engine drops cleanly to refCount === 0 (idle)
      tabOverview.classList.remove('active');
      tabFeed.classList.add('active');
      await flushMicrotasks(8);
      raf!.flushAll(12);
      await flushMicrotasks(8);

      expect(getSharedSoftGlassRefCount(document)).toBe(0);
      expect(goalCard.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(progCard.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(jumpLatest.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(tabFeed.getAttribute('data-apogee-swarm-tab-pane')).toBe('1');

      // Phase 3: #jump-latest removes .hidden WITH inline opacity: 0 (Frame-0 rise inside opacity: 0 #tab-feed)
      // -> IMMEDIATELY mounts leaf-plate Soft Glass on #jump-latest!
      jumpLatest.classList.remove('hidden');
      jumpLatest.style.opacity = '0';
      expect(window.getComputedStyle(tabFeed).opacity).toBe('0');
      expect(window.getComputedStyle(jumpLatest).opacity).toBe('0');

      await flushMicrotasks(8);
      raf!.flushAll(12);
      await flushMicrotasks(8);

      expect(jumpLatest.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(jumpLatest.getAttribute('data-apogee-glass-role')).toBe('floating-button');
      expect(jumpLatest.getAttribute('data-apogee-floating-btn-hidden')).toBeNull();
      const jumpPlate = jumpLatest.querySelector<HTMLElement>(
        ':scope > [data-apogee-glass-plate="1"][data-apogee-glass-attached="1"]'
      );
      expect(jumpPlate).not.toBeNull();
      expect(jumpPlate!.style.borderRadius).toBe('14px');
      expect(getSharedSoftGlassRefCount(document)).toBe(1);
      assertZeroNestedSoftGlass(document);

      // Snapshot toDataURL encode count now that BOTH Overview & Board (#jump-latest) have warmed the shared cache
      const encodesAfterWarmup = getToDataUrlCount();
      expect(encodesAfterWarmup).toBeGreaterThan(0);

      // Phase 4: Hide #jump-latest -> idle releases engine back to refCount === 0
      jumpLatest.classList.add('hidden');
      await flushMicrotasks(8);
      raf!.flushAll(12);
      await flushMicrotasks(8);

      expect(getSharedSoftGlassRefCount(document)).toBe(0);
      expect(jumpLatest.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(document.querySelectorAll('[data-apogee-glass-plate="1"]')).toHaveLength(0);

      // Phase 5: Switch back Board -> Overview -> Board -> Overview (including idle transition)
      // MUST reuse cached SDF maps with 0 new toDataURL re-encodes!

      // 5a. Idle Board -> Overview
      tabFeed.classList.remove('active');
      tabOverview.classList.add('active');
      await flushMicrotasks(8);
      raf!.flushAll(12);
      await flushMicrotasks(8);

      expect(getSharedSoftGlassRefCount(document)).toBe(1);
      expect(goalCard.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(progCard.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(getToDataUrlCount()).toBe(encodesAfterWarmup);

      // 5b. Overview -> Board (with #jump-latest revealing at inline opacity: 0)
      tabOverview.classList.remove('active');
      tabFeed.classList.add('active');
      jumpLatest.classList.remove('hidden');
      jumpLatest.style.opacity = '0';
      await flushMicrotasks(8);
      raf!.flushAll(12);
      await flushMicrotasks(8);

      expect(getSharedSoftGlassRefCount(document)).toBe(1);
      expect(jumpLatest.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(
        jumpLatest.querySelector(':scope > [data-apogee-glass-plate="1"][data-apogee-glass-attached="1"]')
      ).not.toBeNull();
      expect(goalCard.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(getToDataUrlCount()).toBe(encodesAfterWarmup);

      // 5c. Board -> Empty Raw (idle refCount === 0) -> Overview -> 0 new toDataURL re-encodes!
      tabFeed.classList.remove('active');
      tabRaw.classList.add('active');
      await flushMicrotasks(8);
      raf!.flushAll(12);
      await flushMicrotasks(8);

      expect(getSharedSoftGlassRefCount(document)).toBe(0);
      expect(document.querySelectorAll('[data-apogee-glass-plate="1"]')).toHaveLength(0);

      tabRaw.classList.remove('active');
      tabOverview.classList.add('active');
      await flushMicrotasks(8);
      raf!.flushAll(12);
      await flushMicrotasks(8);

      expect(getSharedSoftGlassRefCount(document)).toBe(1);
      expect(goalCard.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(progCard.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(getToDataUrlCount()).toBe(encodesAfterWarmup);

      // 5d. Final Overview -> Board -> Overview cycle -> STILL 0 new toDataURL re-encodes
      tabOverview.classList.remove('active');
      tabFeed.classList.add('active');
      await flushMicrotasks(8);
      raf!.flushAll(12);
      await flushMicrotasks(8);
      expect(jumpLatest.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(getToDataUrlCount()).toBe(encodesAfterWarmup);

      tabFeed.classList.remove('active');
      tabOverview.classList.add('active');
      await flushMicrotasks(8);
      raf!.flushAll(12);
      await flushMicrotasks(8);
      expect(goalCard.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(getToDataUrlCount()).toBe(encodesAfterWarmup);

      // All non-owned .tab-body panes remained stamped throughout
      for (const pane of [tabOverview, tabFeed, tabGraph, tabRaw]) {
        expect(pane.getAttribute('data-apogee-swarm-tab-pane')).toBe('1');
      }

      // Phase 6: Stage none clears data-apogee-swarm-tab-pane & releases refCount -> 0; re-enable still incurs 0 re-encodes
      const noneCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } });
      h.setConfig(noneCfg);
      themeOpticsPlugin.onConfig?.(noneCfg);
      raf!.flushAll(12);
      await flushMicrotasks(8);

      expect(document.querySelectorAll('[data-apogee-swarm-tab-pane]')).toHaveLength(0);
      expect(getSharedSoftGlassRefCount(document)).toBe(0);

      h.setConfig(cfg);
      themeOpticsPlugin.onConfig?.(cfg);
      raf!.flushAll(12);
      await flushMicrotasks(8);
      for (const pane of [tabOverview, tabFeed, tabGraph, tabRaw]) {
        expect(pane.getAttribute('data-apogee-swarm-tab-pane')).toBe('1');
      }
      expect(getToDataUrlCount()).toBe(encodesAfterWarmup);

      // Phase 7: ac.abort() removes ALL data-apogee-swarm-tab-pane attributes and leaves 0 residue
      ac.abort();
      raf!.flushAll(12);
      await flushMicrotasks(8);

      expect(document.querySelectorAll('[data-apogee-swarm-tab-pane]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-swarm-clip]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-glass-host]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-glass-plate="1"]')).toHaveLength(0);
      expect(Array.from(document.querySelectorAll('[data-apogee-owned="1"]'))).toEqual([
        ownedTabDecoy,
      ]);
      expect(getSharedSoftGlassRefCount(document)).toBe(0);

      // Post-abort tab switch & #jump-latest toggle MUST NOT re-stamp or re-mount anything
      tabOverview.classList.remove('active');
      tabFeed.classList.add('active');
      jumpLatest.classList.remove('hidden');
      await flushMicrotasks(8);
      raf!.flushAll(12);

      expect(document.querySelectorAll('[data-apogee-swarm-tab-pane]')).toHaveLength(0);
      expect(jumpLatest.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
    } finally {
      gfx.restore();
    }
  });
});

describe('Tier-1 Unified WebGL2 GPU Glass, Authenticated Swarm Bridge & Floating Button Suspension — Adversarial Suite', () => {
  const GPU_GLASS_CANVAS_ID = 'apogee-gpu-glass-canvas';
  const activeControllers: AbortController[] = [];
  const activeHarnesses: Array<ReturnType<typeof createHarness>> = [];
  let raf: RafController | null = null;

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

  async function flushMicrotasks(rounds = 8): Promise<void> {
    for (let i = 0; i < rounds; i += 1) {
      await Promise.resolve();
    }
  }

  function mockLayoutAndRect(
    el: HTMLElement,
    rect: { top: number; left: number; width: number; height: number }
  ): void {
    mockRect(el, rect);
    Object.defineProperty(el, 'offsetWidth', { configurable: true, value: rect.width });
    Object.defineProperty(el, 'offsetHeight', { configurable: true, value: rect.height });
  }

  function dispatchMessageEvent(data: unknown, source: unknown, origin = ''): void {
    const ev = new MessageEvent('message', { data, origin });
    Object.defineProperty(ev, 'source', { configurable: true, value: source });
    window.dispatchEvent(ev);
  }

  interface RecordedGpuSurfaceDraw {
    frameId: number;
    quadRect: [number, number, number, number];
    shapeKind: number;
    scissorEnabled: boolean;
    scissorBox: [number, number, number, number] | null;
    browserHoleCount: number;
    browserHoles: number[];
    viewportSize: [number, number];
  }

  interface FullGpuWebgl2Mock {
    getGpuCanvas(): HTMLCanvasElement | null;
    getDraws(): readonly RecordedGpuSurfaceDraw[];
    getLatestFrameDraws(): RecordedGpuSurfaceDraw[];
    clearDraws(): void;
    setContextLost(canvas: HTMLCanvasElement, lost: boolean): void;
    restore(): void;
  }

  function installFullGpuWebgl2Mock(): FullGpuWebgl2Mock {
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
    let dataUrlSeq = 0;

    const glByCanvas = new WeakMap<HTMLCanvasElement, WebGL2RenderingContext>();
    const ctx2dByCanvas = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();
    const lostByCanvas = new WeakMap<HTMLCanvasElement, boolean>();
    const draws: RecordedGpuSurfaceDraw[] = [];
    let gpuCanvasRef: HTMLCanvasElement | null = null;
    let frameSeq = 0;

    const makeGrad = () => ({ addColorStop: vi.fn() });

    HTMLCanvasElement.prototype.getContext = vi.fn(function (
      this: HTMLCanvasElement,
      type: string
    ) {
      if (type === 'webgl2') {
        const existing = glByCanvas.get(this);
        if (existing) {
          if (this.id === GPU_GLASS_CANVAS_ID) gpuCanvasRef = this;
          return existing;
        }
        const canvas = this;
        if (canvas.id === GPU_GLASS_CANVAS_ID) gpuCanvasRef = canvas;

        let boundFbo: object | null = null;
        let scissorEnabled = false;
        let scissorBox: [number, number, number, number] | null = null;
        let uQuadRect: [number, number, number, number] = [0, 0, 0, 0];
        let uShapeKind = 0;
        let uBrowserHoleCount = 0;
        let uBrowserHoles: number[] = [];
        let uViewportSize: [number, number] = [0, 0];

        const gl = {
          canvas,
          VERTEX_SHADER: 0x8b31,
          FRAGMENT_SHADER: 0x8b30,
          COMPILE_STATUS: 0x8b81,
          LINK_STATUS: 0x8b82,
          ARRAY_BUFFER: 0x8892,
          STATIC_DRAW: 0x88e4,
          FLOAT: 0x1406,
          HALF_FLOAT: 0x140b,
          TRIANGLE_STRIP: 0x0005,
          TRIANGLES: 0x0004,
          POINTS: 0x0000,
          BLEND: 0x0be2,
          SCISSOR_TEST: 0x0c11,
          ONE: 1,
          ONE_MINUS_SRC_ALPHA: 0x0303,
          SRC_ALPHA: 0x0302,
          COLOR_BUFFER_BIT: 0x4000,
          TEXTURE_2D: 0x0de1,
          TEXTURE0: 0x84c0,
          TEXTURE1: 0x84c1,
          TEXTURE2: 0x84c2,
          TEXTURE3: 0x84c3,
          TEXTURE4: 0x84c4,
          RGBA: 0x1908,
          RGBA8: 0x8058,
          RGBA16F: 0x881a,
          UNSIGNED_BYTE: 0x1401,
          UNPACK_ALIGNMENT: 0x0cf5,
          UNPACK_FLIP_Y_WEBGL: 0x9240,
          ZERO: 0,
          MAX_TEXTURE_SIZE: 0x0d33,
          TEXTURE_MIN_FILTER: 0x2801,
          TEXTURE_MAG_FILTER: 0x2800,
          TEXTURE_WRAP_S: 0x2802,
          TEXTURE_WRAP_T: 0x2803,
          LINEAR: 0x2601,
          NEAREST: 0x2600,
          REPEAT: 0x2901,
          CLAMP_TO_EDGE: 0x812f,
          FRAMEBUFFER: 0x8d40,
          COLOR_ATTACHMENT0: 0x8ce0,
          FRAMEBUFFER_COMPLETE: 0x8cd5,

          isContextLost: vi.fn(() => lostByCanvas.get(canvas) === true),
          createShader: vi.fn(() => ({})),
          shaderSource: vi.fn(),
          compileShader: vi.fn(),
          getShaderParameter: vi.fn(() => true),
          getShaderInfoLog: vi.fn(() => ''),
          deleteShader: vi.fn(),
          createProgram: vi.fn(() => ({})),
          attachShader: vi.fn(),
          bindAttribLocation: vi.fn(),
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
          texSubImage2D: vi.fn(),
          deleteTexture: vi.fn(),
          pixelStorei: vi.fn(),
          createFramebuffer: vi.fn(() => ({ kind: 'fbo' })),
          bindFramebuffer: vi.fn((_target: number, fbo: object | null) => {
            boundFbo = fbo;
          }),
          framebufferTexture2D: vi.fn(),
          checkFramebufferStatus: vi.fn(() => 0x8cd5),
          deleteFramebuffer: vi.fn(),
          getUniformLocation: vi.fn(
            (_p: unknown, name: string) => ({ name }) as unknown as WebGLUniformLocation
          ),
          useProgram: vi.fn(),
          enable: vi.fn((cap: number) => {
            if (cap === 0x0c11) scissorEnabled = true;
          }),
          disable: vi.fn((cap: number) => {
            if (cap === 0x0c11) {
              scissorEnabled = false;
              scissorBox = null;
            }
          }),
          viewport: vi.fn(),
          scissor: vi.fn((x: number, y: number, w: number, h: number) => {
            scissorBox = [x, y, w, h];
          }),
          clearColor: vi.fn(),
          clear: vi.fn((mask: number) => {
            if (canvas.id === GPU_GLASS_CANVAS_ID && boundFbo === null && (mask & 0x4000) !== 0) {
              frameSeq += 1;
            }
          }),
          blendFunc: vi.fn(),
          blendFuncSeparate: vi.fn(),
          getParameter: vi.fn((p: number) => (p === 0x0d33 ? 4096 : 16)),
          uniform1i: vi.fn((loc: WebGLUniformLocation | null, v: number) => {
            const name = (loc as unknown as { name?: string } | null)?.name;
            if (name === 'uShapeKind') uShapeKind = v;
            else if (name === 'uBrowserHoleCount') uBrowserHoleCount = v;
          }),
          uniform1f: vi.fn(),
          uniform2f: vi.fn((loc: WebGLUniformLocation | null, a: number, b: number) => {
            const name = (loc as unknown as { name?: string } | null)?.name;
            if (name === 'uViewportSize') uViewportSize = [a, b];
          }),
          uniform3f: vi.fn(),
          uniform3fv: vi.fn(),
          uniform4f: vi.fn(
            (loc: WebGLUniformLocation | null, a: number, b: number, c: number, d: number) => {
              const name = (loc as unknown as { name?: string } | null)?.name;
              if (name === 'uQuadRect') uQuadRect = [a, b, c, d];
            }
          ),
          uniform4fv: vi.fn((loc: WebGLUniformLocation | null, data: Float32List) => {
            const name = (loc as unknown as { name?: string } | null)?.name;
            if (name === 'uBrowserHoles[0]' || name === 'uBrowserHoles') {
              uBrowserHoles = Array.from(data);
            }
          }),
          uniform1fv: vi.fn(),
          drawArrays: vi.fn(() => {
            if (canvas.id === GPU_GLASS_CANVAS_ID && boundFbo === null) {
              draws.push({
                frameId: frameSeq,
                quadRect: [...uQuadRect] as [number, number, number, number],
                shapeKind: uShapeKind,
                scissorEnabled,
                scissorBox: scissorBox
                  ? ([...scissorBox] as [number, number, number, number])
                  : null,
                browserHoleCount: uBrowserHoleCount,
                browserHoles: [...uBrowserHoles],
                viewportSize: [...uViewportSize] as [number, number],
              });
            }
          }),
          getExtension: vi.fn((name: string) => {
            if (name === 'EXT_color_buffer_float') return {};
            if (name === 'WEBGL_lose_context') {
              return {
                loseContext: vi.fn(() => {
                  lostByCanvas.set(canvas, true);
                }),
              };
            }
            return null;
          }),
        } as unknown as WebGL2RenderingContext;
        glByCanvas.set(canvas, gl);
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
      return `data:image/png;base64,${btoa(`gpu-tier1-mock-${dataUrlSeq}`)}`;
    }) as unknown as typeof HTMLCanvasElement.prototype.toDataURL;

    return {
      getGpuCanvas: () =>
        (document.getElementById(GPU_GLASS_CANVAS_ID) as HTMLCanvasElement | null) ?? gpuCanvasRef,
      getDraws: () => draws,
      getLatestFrameDraws: () => {
        if (draws.length === 0) return [];
        const latest = draws[draws.length - 1].frameId;
        return draws.filter((d) => d.frameId === latest);
      },
      clearDraws: () => {
        draws.length = 0;
      },
      setContextLost: (canvas: HTMLCanvasElement, lost: boolean) => {
        lostByCanvas.set(canvas, lost);
      },
      restore: () => {
        HTMLCanvasElement.prototype.getContext = origGetContext;
        HTMLCanvasElement.prototype.toDataURL = origToDataURL;
      },
    };
  }

  function installScopedResizeObserver() {
    const origRo = globalThis.ResizeObserver;
    const observers = new Set<{
      cb: ResizeObserverCallback;
      targets: Set<Element>;
    }>();

    class MockResizeObserver {
      private readonly rec: { cb: ResizeObserverCallback; targets: Set<Element> };
      constructor(cb: ResizeObserverCallback) {
        this.rec = { cb, targets: new Set() };
        observers.add(this.rec);
      }
      observe(target: Element) {
        this.rec.targets.add(target);
      }
      unobserve(target: Element) {
        this.rec.targets.delete(target);
      }
      disconnect() {
        this.rec.targets.clear();
        observers.delete(this.rec);
      }
    }

    vi.stubGlobal('ResizeObserver', MockResizeObserver as unknown as typeof ResizeObserver);

    return {
      trigger(target: Element) {
        const rect = target.getBoundingClientRect();
        const entry = {
          target,
          contentRect: rect,
          borderBoxSize: [{ inlineSize: rect.width, blockSize: rect.height }],
          contentBoxSize: [{ inlineSize: rect.width, blockSize: rect.height }],
          devicePixelContentBoxSize: [{ inlineSize: rect.width, blockSize: rect.height }],
        } as unknown as ResizeObserverEntry;
        for (const rec of Array.from(observers)) {
          if (rec.targets.has(target)) {
            rec.cb([entry], {} as ResizeObserver);
          }
        }
      },
      restore() {
        observers.clear();
        globalThis.ResizeObserver = origRo;
      },
    };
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

  function makeFlatTopHexPath(cx: number, cy: number, radius: number): string {
    const pts: string[] = [];
    for (let k = 0; k < 6; k += 1) {
      const angle = (k * Math.PI) / 3;
      const x = cx + radius * Math.cos(angle);
      const y = cy + radius * Math.sin(angle);
      pts.push(`${x.toFixed(2)} ${y.toFixed(2)}`);
    }
    return `M ${pts[0]} L ${pts.slice(1).join(' L ')} Z`;
  }

  function populateHiveSvg(
    svgEl: SVGElement,
    specs: Array<{
      key: string;
      cx: number;
      cy: number;
      radius: number;
      progress: number;
      status?: 'default' | 'full' | 'busy' | 'warn' | 'bad';
      selected?: boolean;
    }>
  ) {
    const SVG_NS = 'http://www.w3.org/2000/svg';
    svgEl.replaceChildren();
    for (const s of specs) {
      const d = makeFlatTopHexPath(s.cx, s.cy, s.radius);
      const cell = document.createElementNS(SVG_NS, 'path');
      const classes = ['hv-cell'];
      if (s.status && s.status !== 'default') classes.push(s.status);
      if (s.selected) classes.push('sel');
      cell.setAttribute('class', classes.join(' '));
      cell.setAttribute('data-c', s.key);
      cell.setAttribute('d', d);
      svgEl.appendChild(cell);

      const prog = document.createElementNS(SVG_NS, 'path');
      prog.setAttribute('class', 'hv-prog');
      prog.setAttribute('d', d);
      prog.setAttribute('pathLength', '1');
      prog.setAttribute('stroke-dasharray', `${s.progress} 10`);
      svgEl.appendChild(prog);
    }
    const selRingEl = document.createElementNS(SVG_NS, 'path');
    selRingEl.setAttribute('class', 'hv-selring');
    selRingEl.setAttribute('d', makeFlatTopHexPath(specs[0].cx, specs[0].cy, specs[0].radius + 4));
    svgEl.appendChild(selRingEl);
  }

  function assertStrictNonNesting(root: ParentNode = document): void {
    const plates = Array.from(root.querySelectorAll<HTMLElement>('[data-apogee-glass-attached="1"]'));
    for (const el of plates) {
      let cur = el.parentElement;
      while (cur) {
        expect(cur.getAttribute('data-apogee-glass-attached')).toBeNull();
        expect(cur.getAttribute('data-apogee-gpu-glass-host')).toBeNull();
        cur = cur.parentElement;
      }
    }
    const gpuHosts = Array.from(
      root.querySelectorAll<HTMLElement>('[data-apogee-gpu-glass-host="1"]')
    );
    for (const el of gpuHosts) {
      expect(el.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(el.querySelector(':scope > [data-apogee-glass-plate="1"]')).toBeNull();
      let cur = el.parentElement;
      while (cur) {
        expect(cur.getAttribute('data-apogee-glass-attached')).toBeNull();
        expect(cur.getAttribute('data-apogee-gpu-glass-host')).toBeNull();
        if (cur.getAttribute('data-apogee-glass-host') === 'leaf-plate') {
          const role = cur.getAttribute('data-apogee-glass-role');
          expect(role === 'menu' || role === 'popover').toBe(false);
        }
        cur = cur.parentElement;
      }
    }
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
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 1 });
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('1. Primary two-tier routing: Region A (l-panel + collapsed topbar) & composer-context-bar route to Tier-1 GPU Glass (#apogee-gpu-glass-canvas, 0 #apogee-region-a-glass), while Composer, User Bubbles, Overview, Menus, Popovers & Floating Scroll Buttons remain on Tier-2 leaf-plate SVG', () => {
    const gpu = installFullGpuWebgl2Mock();
    try {
      const dom = mountAntigravityWorkbenchDom();

      // Add New Conversation visible Device/Project context pill inside .surface-composer
      const contextWrapper = document.createElement('div');
      mockLayoutAndRect(contextWrapper, { top: 836, left: 480, width: 220, height: 32 });
      const contextPill = document.createElement('div');
      contextPill.setAttribute('data-testid', 'input-box-bottom-toolbar');
      contextPill.style.borderRadius = '16px';
      mockLayoutAndRect(contextPill, { top: 836, left: 480, width: 220, height: 32 });
      contextWrapper.appendChild(contextPill);
      dom.composerOuter.appendChild(contextWrapper);

      // Add Overview panel (single layout)
      const overviewHost = document.createElement('div');
      overviewHost.setAttribute('data-testid', 'overview-panel-host-overlay');
      overviewHost.style.borderRadius = '12px';
      mockLayoutAndRect(overviewHost, { top: 56, left: 1480, width: 410, height: 520 });
      const overviewPanel = document.createElement('div');
      overviewPanel.setAttribute('data-testid', 'overview-panel');
      overviewPanel.setAttribute('data-layout', 'single');
      overviewHost.appendChild(overviewPanel);
      dom.mainBody.appendChild(overviewHost);

      // Add Base UI Portal with Menu + Popover
      const portal = document.createElement('div');
      portal.setAttribute('data-base-ui-portal', '');
      const menu = document.createElement('div');
      menu.setAttribute('role', 'menu');
      menu.className = 'agy-overlay surface-glass';
      menu.style.borderRadius = '10px';
      mockLayoutAndRect(menu, { top: 420, left: 460, width: 280, height: 220 });
      const popover = document.createElement('div');
      popover.setAttribute('data-popover-popup', '');
      popover.className = 'agy-overlay surface-glass';
      popover.style.borderRadius = '8px';
      mockLayoutAndRect(popover, { top: 380, left: 820, width: 240, height: 160 });
      portal.append(menu, popover);
      document.body.appendChild(portal);

      // Add Floating Scroll Buttons (visible ↓ and hidden ↑)
      const scrollDownBtn = document.createElement('button');
      scrollDownBtn.className = 'agy-scroll-bottom';
      scrollDownBtn.style.borderRadius = '9999px';
      mockLayoutAndRect(scrollDownBtn, { top: 830, left: 1080, width: 32, height: 32 });
      const scrollUpBtn = document.createElement('button');
      scrollUpBtn.className = 'agy-scroll-bottom opacity-0 pointer-events-none';
      scrollUpBtn.style.borderRadius = '9999px';
      mockLayoutAndRect(scrollUpBtn, { top: 64, left: 1080, width: 32, height: 32 });
      dom.convView.append(scrollDownBtn, scrollUpBtn);

      const cfg = makeDefaultConfig({
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg, surfaceRole: 'primary' });

      // Verify HostAdapter gpuGlassEligible contract directly
      const descriptors = h.host.collectSoftGlassTargets('primary');
      const byEl = new Map(descriptors.map((d) => [d.element, d]));
      expect(byEl.get(contextPill)?.gpuGlassEligible).toBe(true);
      expect(byEl.get(dom.bubble)?.gpuGlassEligible).toBe(true);
      for (const tier2El of [
        dom.composerCard,
        overviewHost,
        menu,
        popover,
        scrollDownBtn,
        scrollUpBtn,
      ]) {
        expect(byEl.get(tier2El), 'target must be discovered').toBeDefined();
        expect(
          Boolean(byEl.get(tier2El)?.gpuGlassEligible),
          'DOM-overlapping surface must NOT be gpuGlassEligible'
        ).toBe(false);
      }

      const wpAc = trackAc();
      const themeAc = trackAc();
      wallpaperPlugin.mount(h.ctx, wpAc.signal);
      themeOpticsPlugin.mount(h.ctx, themeAc.signal);
      raf!.flushAll(12);

      // Tier-1 GPU canvas mounted right after #apogee-bg-stage; ZERO #apogee-region-a-glass SVG node!
      const stage = document.getElementById(STAGE_ID);
      const gpuCanvas = document.getElementById(GPU_GLASS_CANVAS_ID);
      expect(stage).not.toBeNull();
      expect(gpuCanvas).not.toBeNull();
      expect(stage!.nextElementSibling).toBe(gpuCanvas);
      expect(gpuCanvas!.getAttribute('data-apogee-owned')).toBe('1');
      expect(document.getElementById(REGION_A_GLASS_ID)).toBeNull();

      // Context pill & in-flow user bubble routed to Tier-1 GPU Glass (data-apogee-gpu-glass-host="1", 0 leaf-plate)
      expect(contextPill.getAttribute('data-apogee-gpu-glass-host')).toBe('1');
      expect(contextPill.getAttribute('data-apogee-glass-role')).toBe('composer-context-bar');
      expect(contextPill.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(contextPill.querySelector(':scope > [data-apogee-glass-plate="1"]')).toBeNull();

      expect(dom.bubble.getAttribute('data-apogee-gpu-glass-host')).toBe('1');
      expect(dom.bubble.getAttribute('data-apogee-gpu-glass-blitted')).toBe('1');
      expect(dom.bubble.getAttribute('data-apogee-glass-role')).toBe('user-bubble');
      expect(dom.bubble.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(dom.bubble.querySelector(':scope > [data-apogee-glass-plate="1"]')).toBeNull();
      expect(dom.bubble.querySelector(':scope > canvas[data-apogee-gpu-glass-plate="1"]')).not.toBeNull();

      // Latest Pass-2 viewport-fixed GPU frame draws Region A (shapeKind=2 l-panel) + Context Pill
      // (user-bubble renders in Pass 1 and blits into its own in-flow <canvas>, skipping double-draw).
      const initialFrame = gpu.getLatestFrameDraws();
      expect(initialFrame.length).toBe(2);
      const regionADraw = initialFrame.find((d) => d.shapeKind === 2);
      expect(regionADraw).toBeDefined();
      expect(regionADraw!.quadRect).toEqual([0, 0, 1911, 1002]);
      const pillDraw = initialFrame.find(
        (d) => d.shapeKind === 3 && d.quadRect[0] === 480 && d.quadRect[1] === 836
      );
      expect(pillDraw).toBeDefined();
      expect(pillDraw!.quadRect).toEqual([480, 836, 220, 32]);

      // ALL DOM-overlapping overlays MUST remain strictly on Tier-2 leaf-plate SVG
      for (const tier2El of [
        dom.composerCard,
        overviewHost,
        menu,
        popover,
        scrollDownBtn,
        scrollUpBtn,
      ]) {
        expect(tier2El.getAttribute('data-apogee-gpu-glass-host')).toBeNull();
        expect(tier2El.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        const plate = tier2El.querySelector<HTMLElement>(
          ':scope > [data-apogee-glass-plate="1"][data-apogee-glass-attached="1"]'
        );
        expect(plate).not.toBeNull();
      }
      assertStrictNonNesting(document);

      // Collapse sidebar -> Region A transitions to collapsed topbar rect (h=46) strictly on GPU, still 0 SVG Region A
      dom.sheet.setAttribute('data-sidebar-closed', '');
      mockRect(dom.sheet, { top: 0, left: 0, width: 1911, height: 1002 });
      mockRect(dom.header, { top: 0, left: 0, width: 1911, height: 46 });
      gpu.clearDraws();
      window.dispatchEvent(new Event('resize'));
      raf!.flushAll(12);

      expect(document.getElementById(REGION_A_GLASS_ID)).toBeNull();
      const collapsedFrame = gpu.getLatestFrameDraws();
      expect(
        collapsedFrame.some(
          (d) =>
            d.shapeKind === 3 &&
            d.quadRect[0] === 0 &&
            d.quadRect[1] === 0 &&
            d.quadRect[2] === 1911 &&
            d.quadRect[3] === 46
        )
      ).toBe(true);
      expect(collapsedFrame.some((d) => d.shapeKind === 2)).toBe(false);

      // Zero-residue teardown on abort
      themeAc.abort();
      wpAc.abort();
      raf!.flushAll(6);
      expect(document.getElementById(GPU_GLASS_CANVAS_ID)).toBeNull();
      expect(contextPill.getAttribute('data-apogee-gpu-glass-host')).toBeNull();
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
    } finally {
      gpu.restore();
    }
  });

  it('2. WebGL2 context loss on #apogee-gpu-glass-canvas seamlessly falls back Region A & context pill to Tier-2 SVG, and webglcontextrestored migrates them cleanly back to Tier-1 GPU Glass', () => {
    const gpu = installFullGpuWebgl2Mock();
    try {
      const dom = mountAntigravityWorkbenchDom();
      const contextWrapper = document.createElement('div');
      mockLayoutAndRect(contextWrapper, { top: 836, left: 480, width: 220, height: 32 });
      const contextPill = document.createElement('div');
      contextPill.setAttribute('data-testid', 'input-box-bottom-toolbar');
      contextPill.style.borderRadius = '16px';
      mockLayoutAndRect(contextPill, { top: 836, left: 480, width: 220, height: 32 });
      contextWrapper.appendChild(contextPill);
      dom.composerOuter.appendChild(contextWrapper);

      const cfg = makeDefaultConfig({
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg, surfaceRole: 'primary' });
      const wpAc = trackAc();
      const themeAc = trackAc();

      wallpaperPlugin.mount(h.ctx, wpAc.signal);
      themeOpticsPlugin.mount(h.ctx, themeAc.signal);
      raf!.flushAll(12);

      const gpuCanvas = gpu.getGpuCanvas()!;
      expect(gpuCanvas).not.toBeNull();
      expect(document.getElementById(REGION_A_GLASS_ID)).toBeNull();
      expect(contextPill.getAttribute('data-apogee-gpu-glass-host')).toBe('1');
      expect(contextPill.querySelector(':scope > [data-apogee-glass-plate="1"]')).toBeNull();

      // 1. Trigger WebGL2 context loss -> seamless fallback to Tier-2 SVG
      gpu.setContextLost(gpuCanvas, true);
      const lostEv = new Event('webglcontextlost', { cancelable: true });
      gpuCanvas.dispatchEvent(lostEv);
      expect(lostEv.defaultPrevented).toBe(true);
      raf!.flushAll(12);

      const regionASvg = document.getElementById(REGION_A_GLASS_ID);
      expect(regionASvg, 'Region A must fall back to Tier-2 SVG on context loss').not.toBeNull();
      expect(regionASvg!.getAttribute('data-apogee-glass-attached')).toBe('1');

      expect(contextPill.getAttribute('data-apogee-gpu-glass-host')).toBeNull();
      expect(contextPill.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(
        contextPill.querySelector(':scope > [data-apogee-glass-plate="1"][data-apogee-glass-attached="1"]')
      ).not.toBeNull();
      // Prompt composer stays intact on Tier-2 SVG
      expect(dom.composerCard.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      assertStrictNonNesting(document);

      // 2. Trigger webglcontextrestored -> seamless migration back to Tier-1 GPU Glass
      gpu.clearDraws();
      gpu.setContextLost(gpuCanvas, false);
      gpuCanvas.dispatchEvent(new Event('webglcontextrestored'));
      raf!.flushAll(12);

      expect(
        document.getElementById(REGION_A_GLASS_ID),
        'SVG Region A must be removed after webglcontextrestored'
      ).toBeNull();
      expect(contextPill.getAttribute('data-apogee-gpu-glass-host')).toBe('1');
      expect(contextPill.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(contextPill.querySelector(':scope > [data-apogee-glass-plate="1"]')).toBeNull();

      const restoredDraws = gpu.getLatestFrameDraws();
      expect(restoredDraws.some((d) => d.shapeKind === 2 && d.quadRect[2] === 1911)).toBe(true);
      expect(restoredDraws.some((d) => d.shapeKind === 3 && d.quadRect[0] === 480)).toBe(true);
      assertStrictNonNesting(document);
    } finally {
      gpu.restore();
    }
  });

  it('3. Browser Hole cutout propagates BOTH CSS clip-path and GPU hole rects to #apogee-gpu-glass-canvas and clears cleanly on hole close and abort', async () => {
    const gpu = installFullGpuWebgl2Mock();
    try {
      const dom = mountAntigravityWorkbenchDom();
      const holeEl = document.createElement('div');
      holeEl.setAttribute('data-browser-hole', 'true');
      mockLayoutAndRect(holeEl, { top: 46, left: 960, width: 951, height: 956 });
      dom.mainBody.appendChild(holeEl);
      document.body.setAttribute('data-has-browser-hole', 'true');

      const cfg = makeDefaultConfig({
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg, surfaceRole: 'primary' });
      const wpAc = trackAc();
      const themeAc = trackAc();

      wallpaperPlugin.mount(h.ctx, wpAc.signal);
      themeOpticsPlugin.mount(h.ctx, themeAc.signal);
      raf!.flushAll(12);

      const stage = document.getElementById(STAGE_ID)!;
      const gpuCanvas = document.getElementById(GPU_GLASS_CANVAS_ID)!;
      const expectedClip = buildBrowserHoleCutoutClipPath(1911, 1002, [
        { top: 46, left: 960, width: 951, height: 956 },
      ]);

      expect(expectedClip).not.toBe('');
      expect(document.documentElement.getAttribute('data-apogee-browser-hole-active')).toBe('1');
      expect(stage.style.clipPath).toBe(expectedClip);
      expect(gpuCanvas.style.clipPath).toBe(expectedClip);

      const activeDraws = gpu.getLatestFrameDraws();
      expect(activeDraws.length).toBeGreaterThanOrEqual(1);
      expect(activeDraws[0].browserHoleCount).toBe(1);
      expect(activeDraws[0].browserHoles.slice(0, 4)).toEqual([960, 46, 1911, 1002]);

      // Close Browser Hole -> clears BOTH CSS clip-path and GPU uBrowserHoleCount -> 0
      gpu.clearDraws();
      holeEl.removeAttribute('data-browser-hole');
      document.body.removeAttribute('data-has-browser-hole');
      await flushMicrotasks(8);
      raf!.flushAll(12);

      expect(document.documentElement.getAttribute('data-apogee-browser-hole-active')).toBeNull();
      expect(stage.style.clipPath).toBe('');
      expect(gpuCanvas.style.clipPath).toBe('');
      const clearedDraws = gpu.getLatestFrameDraws();
      expect(clearedDraws.length).toBeGreaterThanOrEqual(1);
      expect(clearedDraws[0].browserHoleCount).toBe(0);

      // Re-open Browser Hole -> abort() clears stage clip-path, root attr, and removes GPU canvas
      holeEl.setAttribute('data-browser-hole', 'true');
      document.body.setAttribute('data-has-browser-hole', 'true');
      await flushMicrotasks(8);
      raf!.flushAll(12);
      expect(stage.style.clipPath).toBe(expectedClip);
      expect(gpuCanvas.style.clipPath).toBe(expectedClip);

      themeAc.abort();
      raf!.flushAll(8);
      expect(stage.style.clipPath).toBe('');
      expect(document.getElementById(GPU_GLASS_CANVAS_ID)).toBeNull();
      expect(document.documentElement.getAttribute('data-apogee-browser-hole-active')).toBeNull();
    } finally {
      gpu.restore();
    }
  });

  it('4. Runtime anti-nesting guard strictly rejects attaching a leaf-plate inside [data-apogee-gpu-glass-host="1"] (including across ShadowRoot) AND attaching [data-apogee-gpu-glass-host="1"] inside a leaf-plate (both ancestor & descendant checks)', async () => {
    const gpu = installFullGpuWebgl2Mock();
    try {
      const dom = mountAntigravityWorkbenchDom();

      // (a) Pre-existing [data-apogee-gpu-glass-host="1"] wrapping leaf-plate candidates (user-bubble, menu, floating-button)
      const preGpuAncestor = document.createElement('div');
      preGpuAncestor.setAttribute('data-apogee-gpu-glass-host', '1');
      mockLayoutAndRect(preGpuAncestor, { top: 260, left: 400, width: 600, height: 220 });

      const nestedBubbleInGpu = document.createElement('div');
      nestedBubbleInGpu.setAttribute('data-testid', 'user-message-bubble');
      mockLayoutAndRect(nestedBubbleInGpu, { top: 270, left: 420, width: 320, height: 50 });

      const nestedMenuInGpu = document.createElement('div');
      nestedMenuInGpu.setAttribute('role', 'menu');
      nestedMenuInGpu.className = 'agy-overlay surface-glass';
      mockLayoutAndRect(nestedMenuInGpu, { top: 280, left: 430, width: 200, height: 120 });

      const nestedFloatBtnInGpu = document.createElement('button');
      nestedFloatBtnInGpu.className = 'agy-scroll-bottom';
      mockLayoutAndRect(nestedFloatBtnInGpu, { top: 340, left: 440, width: 32, height: 32 });

      preGpuAncestor.append(nestedBubbleInGpu, nestedMenuInGpu, nestedFloatBtnInGpu);
      dom.mainBody.appendChild(preGpuAncestor);

      // (b) ShadowRoot boundary inside [data-apogee-gpu-glass-host="1"]
      const shadowGpuHost = document.createElement('div');
      shadowGpuHost.setAttribute('data-apogee-gpu-glass-host', '1');
      mockLayoutAndRect(shadowGpuHost, { top: 500, left: 400, width: 300, height: 100 });
      const shadowRoot = shadowGpuHost.attachShadow({ mode: 'open' });
      const shadowInnerTarget = document.createElement('div');
      mockLayoutAndRect(shadowInnerTarget, { top: 510, left: 410, width: 200, height: 60 });
      shadowRoot.appendChild(shadowInnerTarget);
      dom.mainBody.appendChild(shadowGpuHost);

      // (c) Live GPU context pill to test dynamic child leaf-plate injection
      const contextWrapper = document.createElement('div');
      mockLayoutAndRect(contextWrapper, { top: 836, left: 480, width: 260, height: 36 });
      const liveGpuPill = document.createElement('div');
      liveGpuPill.setAttribute('data-testid', 'input-box-bottom-toolbar');
      mockLayoutAndRect(liveGpuPill, { top: 836, left: 480, width: 260, height: 36 });
      contextWrapper.appendChild(liveGpuPill);
      dom.composerOuter.appendChild(contextWrapper);

      // (d) Descendant guard targets: a leaf-plate candidate wrapping a gpu-glass-host, and a gpuGlassEligible candidate wrapping an existing leaf-plate
      const outerLeafWrappingGpu = document.createElement('div');
      mockLayoutAndRect(outerLeafWrappingGpu, { top: 620, left: 400, width: 300, height: 80 });
      const innerAlreadyGpu = document.createElement('div');
      innerAlreadyGpu.setAttribute('data-apogee-gpu-glass-host', '1');
      outerLeafWrappingGpu.appendChild(innerAlreadyGpu);
      dom.mainBody.appendChild(outerLeafWrappingGpu);

      const outerGpuWrappingLeaf = document.createElement('div');
      mockLayoutAndRect(outerGpuWrappingLeaf, { top: 710, left: 400, width: 300, height: 80 });
      const innerAlreadyLeaf = document.createElement('div');
      innerAlreadyLeaf.setAttribute('data-apogee-glass-host', 'leaf-plate');
      const innerAlreadyPlate = document.createElement('div');
      innerAlreadyPlate.setAttribute('data-apogee-glass-plate', '1');
      innerAlreadyPlate.setAttribute('data-apogee-glass-attached', '1');
      innerAlreadyLeaf.appendChild(innerAlreadyPlate);
      outerGpuWrappingLeaf.appendChild(innerAlreadyLeaf);
      dom.mainBody.appendChild(outerGpuWrappingLeaf);

      // (e) Vice-versa: a gpuGlassEligible candidate placed INSIDE an already-attached leaf-plate host (composerCard)
      const nestedGpuInsideComposer = document.createElement('div');
      mockLayoutAndRect(nestedGpuInsideComposer, { top: 890, left: 500, width: 180, height: 32 });
      let includeExtraTargets = false;

      const cfg = makeDefaultConfig({
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg, surfaceRole: 'primary' });

      const origCollect = h.host.collectSoftGlassTargets.bind(h.host);
      vi.spyOn(h.host, 'collectSoftGlassTargets').mockImplementation((role = 'primary') => {
        const base = origCollect(role);
        if (role !== 'primary') return base;
        base.push(
          {
            element: shadowInnerTarget,
            role: 'user-bubble',
            mountMode: 'leaf-plate',
            radiusPx: 12,
          },
          {
            element: outerLeafWrappingGpu,
            role: 'overview',
            mountMode: 'leaf-plate',
            radiusPx: 12,
          },
          {
            element: outerGpuWrappingLeaf,
            role: 'composer-context-bar',
            mountMode: 'leaf-plate',
            radiusPx: 14,
            gpuGlassEligible: true,
          }
        );
        if (includeExtraTargets) {
          base.push({
            element: nestedGpuInsideComposer,
            role: 'composer-context-bar',
            mountMode: 'leaf-plate',
            radiusPx: 14,
            gpuGlassEligible: true,
          });
        }
        return base;
      });

      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(12);

      // Verify pre-existing GPU ancestor strictly rejected all 3 nested leaf-plate roles (even menu!)
      for (const forbidden of [
        nestedBubbleInGpu,
        nestedMenuInGpu,
        nestedFloatBtnInGpu,
        shadowInnerTarget,
      ]) {
        expect(forbidden.getAttribute('data-apogee-glass-host')).toBeNull();
        expect(forbidden.getAttribute('data-apogee-glass-attached')).toBeNull();
        expect(forbidden.querySelector(':scope > [data-apogee-glass-plate="1"]')).toBeNull();
      }

      // Verify descendant guards strictly rejected both wrappers
      expect(outerLeafWrappingGpu.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(outerLeafWrappingGpu.querySelector(':scope > [data-apogee-glass-plate="1"]')).toBeNull();
      expect(outerGpuWrappingLeaf.getAttribute('data-apogee-gpu-glass-host')).toBeNull();

      // Verify live GPU pill and Tier-2 composerCard attached cleanly
      expect(liveGpuPill.getAttribute('data-apogee-gpu-glass-host')).toBe('1');
      expect(dom.composerCard.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');

      // Now inject dynamically:
      // 1) a user-bubble inside liveGpuPill -> MUST be rejected
      // 2) a gpuGlassEligible target inside already-attached dom.composerCard -> MUST be rejected
      const dynamicBubbleInLiveGpu = document.createElement('div');
      dynamicBubbleInLiveGpu.setAttribute('data-testid', 'user-message-bubble');
      mockLayoutAndRect(dynamicBubbleInLiveGpu, { top: 840, left: 490, width: 140, height: 24 });
      liveGpuPill.appendChild(dynamicBubbleInLiveGpu);

      dom.composerCard.appendChild(nestedGpuInsideComposer);
      includeExtraTargets = true;

      await flushMicrotasks(8);
      raf!.flushAll(12);

      expect(dynamicBubbleInLiveGpu.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(dynamicBubbleInLiveGpu.getAttribute('data-apogee-gpu-glass-host')).toBeNull();
      expect(
        dynamicBubbleInLiveGpu.querySelector(':scope > [data-apogee-glass-plate="1"]')
      ).toBeNull();
      expect(nestedGpuInsideComposer.getAttribute('data-apogee-gpu-glass-host')).toBeNull();

      // GPU compositor must ONLY contain Region A + liveGpuPill + dom.bubble (never nestedGpuInsideComposer, dynamicBubbleInLiveGpu, or outerGpuWrappingLeaf)
      const engine = getSharedSoftGlassEngine(document);
      try {
        expect(engine.getGpuGlassStats()?.surfaceCount).toBe(3);
      } finally {
        releaseSharedSoftGlassEngine(document);
      }
      assertStrictNonNesting(document);
    } finally {
      gpu.restore();
    }
  });

  it('5a. Authenticated Swarm Geometry Bridge (Primary receiver — Spoofing Attack): strictly ignores apogee:subpanel-glass-ready and apogee:subpanel-glass-surfaces from external https://evil.example, http://localhost, foreign window, and null ev.source (even when an unloaded null-contentWindow plugin:// iframe is mounted)', () => {
    const gpu = installFullGpuWebgl2Mock();
    try {
      const dom = mountAntigravityWorkbenchDom();

      const auxSplit = document.createElement('div');
      auxSplit.setAttribute('data-testid', 'aux-pane-split');
      const leftPane = document.createElement('div');
      const rightPane = document.createElement('div');
      mockLayoutAndRect(leftPane, { top: 46, left: 316, width: 684, height: 956 });
      mockLayoutAndRect(rightPane, { top: 46, left: 1000, width: 800, height: 956 });

      const makeIframe = (
        src: string,
        rect: { top: number; left: number; width: number; height: number },
        contentWindowVal: unknown
      ) => {
        const iframe = document.createElement('iframe');
        iframe.setAttribute('src', src);
        Object.defineProperty(iframe, 'contentWindow', {
          configurable: true,
          value: contentWindowVal,
        });
        mockLayoutAndRect(iframe, rect);
        rightPane.appendChild(iframe);
        return iframe;
      };

      const validPost = vi.fn();
      const validWin = { postMessage: validPost };
      const evilPost = vi.fn();
      const evilWin = { postMessage: evilPost };
      const localhostPost = vi.fn();
      const localhostWin = { postMessage: localhostPost };
      const foreignPost = vi.fn();
      const foreignWin = { postMessage: foreignPost };

      makeIframe(
        'plugin://swarm--swarm_board-54282/?tab=1',
        { top: 46, left: 1000, width: 800, height: 900 },
        validWin
      );
      makeIframe(
        'https://evil.example/exploit',
        { top: 46, left: 1000, width: 800, height: 900 },
        evilWin
      );
      makeIframe(
        'http://localhost:3000/app',
        { top: 46, left: 1000, width: 800, height: 900 },
        localhostWin
      );
      // Unloaded / loading plugin:// iframe whose contentWindow is null
      makeIframe(
        'plugin://swarm--loading-pane/?tab=0',
        { top: 46, left: 1000, width: 800, height: 900 },
        null
      );

      auxSplit.append(leftPane, rightPane);
      dom.mainBody.appendChild(auxSplit);

      const cfg = makeDefaultConfig({
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg, surfaceRole: 'primary' });
      const ac = trackAc();

      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(12);

      const engine = getSharedSoftGlassEngine(document);
      try {
        expect(engine.isGpuGlassActive()).toBe(true);
        expect(evilPost).not.toHaveBeenCalled();
        expect(localhostPost).not.toHaveBeenCalled();
        validPost.mockClear();

        const spoofSurfaces = [
          {
            id: 'spoof-card',
            left: 20,
            top: 80,
            width: 300,
            height: 90,
            cornerRadius: 12,
            squircleExponent: 2,
            shape: { kind: 'rect' },
          },
        ];
        for (const badSource of [evilWin, localhostWin, foreignWin, null]) {
          dispatchMessageEvent({ type: 'apogee:subpanel-glass-ready' }, badSource);
          dispatchMessageEvent(
            { type: 'apogee:subpanel-glass-surfaces', clipTopPx: 0, surfaces: spoofSurfaces },
            badSource
          );
        }
        raf!.flushAll(6);

        expect(evilPost).not.toHaveBeenCalled();
        expect(localhostPost).not.toHaveBeenCalled();
        expect(foreignPost).not.toHaveBeenCalled();
        expect(
          engine.getGpuGlassStats()?.surfaceCount,
          'unauthenticated ev.source (including null with unloaded plugin:// iframe) MUST inject 0 GPU surfaces'
        ).toBe(2); // Strictly Region A + dom.bubble only!
      } finally {
        releaseSharedSoftGlassEngine(document);
      }
    } finally {
      gpu.restore();
    }
  });

  it('5b. Authenticated Swarm Geometry Bridge (Primary receiver — Bounds/Payload Attack & Split-Drag Re-Projection): sanitizes malformed/disallowed/out-of-bounds/>64 payloads, strictly clamps to iframe ∩ clipTopPx, and immediately re-projects cached surfaces on split drag with 0 new postMessages', () => {
    const ro = installScopedResizeObserver();
    const gpu = installFullGpuWebgl2Mock();
    try {
      const dom = mountAntigravityWorkbenchDom();

      const auxSplit = document.createElement('div');
      auxSplit.setAttribute('data-testid', 'aux-pane-split');
      const leftPane = document.createElement('div');
      const rightPane = document.createElement('div');
      mockLayoutAndRect(leftPane, { top: 46, left: 316, width: 684, height: 956 });
      mockLayoutAndRect(rightPane, { top: 46, left: 1000, width: 800, height: 956 });

      const validPost = vi.fn();
      const validWin = { postMessage: validPost };
      const validIframe = document.createElement('iframe');
      validIframe.setAttribute('src', 'plugin://swarm--swarm_board-54282/?tab=1');
      Object.defineProperty(validIframe, 'contentWindow', {
        configurable: true,
        value: validWin,
      });
      mockLayoutAndRect(validIframe, { top: 46, left: 1000, width: 800, height: 900 });
      rightPane.appendChild(validIframe);
      auxSplit.append(leftPane, rightPane);
      dom.mainBody.appendChild(auxSplit);

      const cfg = makeDefaultConfig({
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg, surfaceRole: 'primary' });
      const ac = trackAc();

      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(12);

      const engine = getSharedSoftGlassEngine(document);
      try {
        expect(engine.isGpuGlassActive()).toBe(true);
        validPost.mockClear();

        // Valid ready handshake
        dispatchMessageEvent({ type: 'apogee:subpanel-glass-ready' }, validWin);
        expect(validPost).toHaveBeenCalledWith(
          { type: 'apogee:subpanel-gpu-glass-mode', enabled: true },
          'plugin://swarm--swarm_board-54282'
        );

        // Bounds & Payload Sanitization Attack
        gpu.clearDraws();
        dispatchMessageEvent(
          {
            type: 'apogee:subpanel-glass-surfaces',
            clipTopPx: 48,
            surfaces: [
              // Valid rect card
              {
                id: 'ok-card',
                left: 20,
                top: 72,
                width: 320,
                height: 80,
                cornerRadius: 12,
                squircleExponent: 2,
                shape: { kind: 'rect' },
              },
              // Valid flat-top hexagon with hostile oversized clipRect -> clamped to iframe ∩ clipTopPx
              {
                id: 'ok-hex',
                left: 100,
                top: 200,
                width: 108,
                height: 94,
                cornerRadius: 4,
                squircleExponent: 2,
                shape: { kind: 'hexagon', orientation: 'flat-top' },
                clipRect: { left: -500, top: -500, right: 9000, bottom: 9000 },
              },
              // Disallowed shape: l-panel -> shape MUST be stripped (rendered as rect kind=3, NEVER kind=2!)
              {
                id: 'disallowed-lpanel',
                left: 50,
                top: 320,
                width: 240,
                height: 70,
                cornerRadius: 10,
                squircleExponent: 2,
                shape: { kind: 'l-panel', orientation: 'top-left', armWidth: 200, armHeight: 40 },
              },
              // Disallowed shape: hollow-rect -> stripped (rendered as rect kind=3, NEVER kind=1!)
              {
                id: 'disallowed-hollow',
                left: 50,
                top: 410,
                width: 240,
                height: 70,
                shape: { kind: 'hollow-rect', inset: { top: 10, right: 10, bottom: 10, left: 10 } },
              },
              // Boundary-straddling card -> accepted but GPU scissor strictly clamped inside [1000, 94..946]
              {
                id: 'straddle',
                left: -40,
                top: 20,
                width: 200,
                height: 120,
                cornerRadius: 10,
                shape: { kind: 'rect' },
              },
              // Malformed items -> ALL rejected
              null,
              { id: '', left: 10, top: 80, width: 100, height: 60 },
              { id: 'nan-left', left: Number.NaN, top: 80, width: 100, height: 60 },
              { id: 'inf-top', left: 10, top: Number.POSITIVE_INFINITY, width: 100, height: 60 },
              { id: 'neg-width', left: 10, top: 80, width: -10, height: 60 },
              { id: 'tiny-height', left: 10, top: 80, width: 100, height: 1 },
              // Out-of-bounds items far outside iframe / completely above clipTopPx -> ALL rejected
              { id: 'oob-left', left: -5000, top: 100, width: 120, height: 80 },
              { id: 'oob-right', left: 5000, top: 100, width: 120, height: 80 },
              { id: 'oob-above-clip', left: 20, top: -120, width: 120, height: 80 },
              { id: 'oob-below', left: 20, top: 5000, width: 120, height: 80 },
            ],
          },
          validWin
        );
        raf!.flushAll(6);

        // Region A (1) + dom.bubble (1, Pass-1 blitted) + 5 valid/sanitized Swarm surfaces = 7 total;
        // Pass-2 viewport-fixed frame draws Region A (1) + 5 Swarm surfaces = 6.
        expect(engine.getGpuGlassStats()?.surfaceCount).toBe(7);

        const frameDraws = gpu.getLatestFrameDraws();
        expect(frameDraws).toHaveLength(6);
        const swarmDraws = frameDraws.filter(
          (d) =>
            !(d.shapeKind === 2 && d.quadRect[0] === 0 && d.quadRect[1] === 0) &&
            d.quadRect[0] >= 900
        );
        expect(swarmDraws).toHaveLength(5);
        expect(swarmDraws.some((d) => d.shapeKind === 1 || d.shapeKind === 2)).toBe(false);
        expect(swarmDraws.filter((d) => d.shapeKind === 4)).toHaveLength(1);
        expect(swarmDraws.filter((d) => d.shapeKind === 3)).toHaveLength(4);

        // Every accepted Swarm surface MUST be scissored strictly inside iframeBounds ∩ clipTopPx
        // iframe = [left:1000, top:46, right:1800, bottom:946], clipTopPx=48 -> clipTop=94
        // In WebGL bottom-up coords (vpH=1002): sy0 = 1002 - 946 = 56, sy1 = 1002 - 94 = 908
        for (const sd of swarmDraws) {
          expect(sd.scissorEnabled).toBe(true);
          expect(sd.scissorBox).not.toBeNull();
          const [sx, sy, sw, sh] = sd.scissorBox!;
          expect(sx).toBeGreaterThanOrEqual(1000);
          expect(sx + sw).toBeLessThanOrEqual(1800);
          expect(sy).toBeGreaterThanOrEqual(56);
          expect(sy + sh).toBeLessThanOrEqual(908);
        }

        // >64 items count cap attack (send 90 valid items -> strictly capped at 64 Swarm surfaces + Region A + dom.bubble = 66)
        const flood90 = Array.from({ length: 90 }, (_, idx) => ({
          id: `flood-${idx}`,
          left: 10 + (idx % 5) * 40,
          top: 60 + Math.floor(idx / 5) * 20,
          width: 30,
          height: 16,
          cornerRadius: 6,
          shape: { kind: 'rect' as const },
        }));
        dispatchMessageEvent(
          { type: 'apogee:subpanel-glass-surfaces', clipTopPx: 48, surfaces: flood90 },
          validWin
        );
        raf!.flushAll(6);
        expect(engine.getGpuGlassStats()?.surfaceCount).toBe(2 + 64);

        // Negative clipTopPx attack MUST NOT escape above iframe.top (46)
        gpu.clearDraws();
        dispatchMessageEvent(
          {
            type: 'apogee:subpanel-glass-surfaces',
            clipTopPx: -500,
            surfaces: [
              { id: 'neg-clip-test', left: 20, top: 72, width: 300, height: 80, shape: { kind: 'rect' } },
            ],
          },
          validWin
        );
        raf!.flushAll(6);
        const negClipDraw = gpu
          .getLatestFrameDraws()
          .find((d) => d.quadRect[2] === 300 && d.quadRect[3] === 80)!;
        expect(negClipDraw).toBeDefined();
        expect(negClipDraw.scissorEnabled).toBe(true);
        expect(negClipDraw.scissorBox![1] + negClipDraw.scissorBox![3]).toBeLessThanOrEqual(956);

        // Split-Drag Re-Projection (0 new postMessages!)
        gpu.clearDraws();
        dispatchMessageEvent(
          {
            type: 'apogee:subpanel-glass-surfaces',
            clipTopPx: 48,
            surfaces: [
              {
                id: 'card:o2-goal',
                left: 20,
                top: 72,
                width: 400,
                height: 80,
                cornerRadius: 12,
                squircleExponent: 2,
                shape: { kind: 'rect' },
              },
            ],
          },
          validWin
        );
        raf!.flushAll(6);
        const beforeDrag = gpu
          .getLatestFrameDraws()
          .find((d) => d.quadRect[2] === 400 && d.quadRect[3] === 80)!;
        expect(beforeDrag.quadRect).toEqual([1020, 118, 400, 80]);
        expect(beforeDrag.scissorBox![0]).toBe(1000);

        // Drag aux split horizontally to left=1240 WITHOUT sending any new postMessage
        mockLayoutAndRect(rightPane, { top: 46, left: 1240, width: 560, height: 956 });
        mockLayoutAndRect(validIframe, { top: 46, left: 1240, width: 560, height: 900 });
        gpu.clearDraws();
        ro.trigger(rightPane);
        raf!.flushAll(8);

        const afterAuxDrag = gpu
          .getLatestFrameDraws()
          .find((d) => d.quadRect[2] === 400 && d.quadRect[3] === 80)!;
        expect(afterAuxDrag).toBeDefined();
        expect(afterAuxDrag.quadRect).toEqual([1260, 118, 400, 80]);
        expect(afterAuxDrag.scissorBox![0]).toBe(1240);

        // Also re-projects on window resize WITHOUT any new postMessage
        mockLayoutAndRect(validIframe, { top: 46, left: 1120, width: 680, height: 900 });
        gpu.clearDraws();
        window.dispatchEvent(new Event('resize'));
        raf!.flushAll(8);

        const afterWinResize = gpu
          .getLatestFrameDraws()
          .find((d) => d.quadRect[2] === 400 && d.quadRect[3] === 80)!;
        expect(afterWinResize).toBeDefined();
        expect(afterWinResize.quadRect).toEqual([1140, 118, 400, 80]);
        expect(afterWinResize.scissorBox![0]).toBe(1120);
      } finally {
        releaseSharedSoftGlassEngine(document);
      }
    } finally {
      gpu.restore();
      ro.restore();
    }
  });

  it('6. Sub-Panel GPU delegation & zero-context economy: authenticates window.parent strictly, detaches SVG plates on Overview cards & Hive cells while retaining Hive z=1..3 layers, releases getSharedSoftGlassRefCount(document) to 0, keeps .hv-card/.gif-modal-card/.toast/#jump-latest on Tier-2 Lean SVG, and posts { surfaces: [] } on pagehide / stage none / abort()', async () => {
    const gpu = installFullGpuWebgl2Mock();
    const origParentDesc = Object.getOwnPropertyDescriptor(window, 'parent');
    const parentPostMessage = vi.fn();
    const mockParentWin = { postMessage: parentPostMessage } as unknown as Window;
    Object.defineProperty(window, 'parent', { configurable: true, value: mockParentWin });

    try {
      const SVG_NS = 'http://www.w3.org/2000/svg';
      const hostStyle = document.createElement('style');
      hostStyle.textContent = `
        .hidden { display: none; }
        [hidden] { display: none; }
      `;
      document.head.appendChild(hostStyle);

      const board = document.createElement('div');
      board.id = 'board';

      const header = document.createElement('header');
      header.className = 'header';
      mockLayoutAndRect(header, { top: 0, left: 0, width: 760, height: 48 });

      const main = document.createElement('main');
      main.className = 'main';

      // Overview cards (.o2-goal, .o2-prog, .o2-th)
      const tabOverview = document.createElement('section');
      tabOverview.id = 'tab-overview';
      tabOverview.className = 'tab-body active';

      const goalCard = document.createElement('div');
      goalCard.className = 'o2-goal';
      goalCard.style.borderRadius = '12px';
      mockLayoutAndRect(goalCard, { top: 64, left: 16, width: 700, height: 76 });

      const progCard = document.createElement('div');
      progCard.className = 'o2-prog';
      progCard.style.borderRadius = '10px';
      mockLayoutAndRect(progCard, { top: 152, left: 16, width: 700, height: 64 });

      const threadCard = document.createElement('div');
      threadCard.className = 'o2-th';
      threadCard.style.borderRadius = '10px';
      const tMarker = document.createElement('div');
      tMarker.setAttribute('data-o2t', 'th-1');
      threadCard.appendChild(tMarker);
      mockLayoutAndRect(threadCard, { top: 228, left: 16, width: 700, height: 88 });

      tabOverview.append(goalCard, progCard, threadCard);

      // Honeycomb Hive (.hv > .hv-view > .hv-stage > (.hv-svg, .hv-bees))
      const hvRoot = document.createElement('div');
      hvRoot.id = 'hive';
      hvRoot.className = 'hv';
      hvRoot.setAttribute('data-size', 'full');

      const hvView = document.createElement('div');
      hvView.className = 'hv-view';
      mockLayoutAndRect(hvView, { top: 330, left: 16, width: 640, height: 400 });

      const hvStage = document.createElement('div');
      hvStage.className = 'hv-stage';
      hvStage.style.width = '640px';
      hvStage.style.height = '400px';
      mockLayoutAndRect(hvStage, { top: 330, left: 16, width: 640, height: 400 });

      const hvSvg = document.createElementNS(SVG_NS, 'svg');
      hvSvg.setAttribute('class', 'hv-svg');
      hvSvg.setAttribute('viewBox', '0 0 640 400');
      mockRect(hvSvg as unknown as HTMLElement, { top: 330, left: 16, width: 640, height: 400 });

      const hvBees = document.createElement('div');
      hvBees.className = 'hv-bees';
      mockLayoutAndRect(hvBees, { top: 330, left: 16, width: 640, height: 400 });

      populateHiveSvg(hvSvg, [
        { key: 'h0', cx: 120, cy: 120, radius: 54, progress: 1.0, status: 'full' },
        { key: 'h1', cx: 240, cy: 120, radius: 54, progress: 0.5, status: 'busy', selected: true },
        { key: 'h2', cx: 360, cy: 120, radius: 54, progress: 0.25, status: 'warn' },
        { key: 'h3', cx: 180, cy: 230, radius: 54, progress: 0.0, status: 'bad' },
        { key: 'h4', cx: 300, cy: 230, radius: 54, progress: 0.0, status: 'default' },
      ]);

      hvStage.append(hvSvg, hvBees);
      hvView.appendChild(hvStage);
      hvRoot.appendChild(hvView);

      // Tier-2 floating overlays (initially hidden so we can test 0-context economy first!)
      const hvCard = document.createElement('div');
      hvCard.className = 'hv-card';
      hvCard.hidden = true;
      mockLayoutAndRect(hvCard, { top: 420, left: 260, width: 260, height: 140 });
      hvRoot.appendChild(hvCard);

      const jumpLatest = document.createElement('button');
      jumpLatest.id = 'jump-latest';
      jumpLatest.className = 'hidden';
      jumpLatest.style.borderRadius = '9999px';
      mockLayoutAndRect(jumpLatest, { top: 760, left: 320, width: 112, height: 28 });

      const toast = document.createElement('div');
      toast.className = 'toast hidden';
      toast.style.borderRadius = '10px';
      mockLayoutAndRect(toast, { top: 700, left: 240, width: 280, height: 44 });

      const gifModalCard = document.createElement('div');
      gifModalCard.className = 'gif-modal-card';
      gifModalCard.style.borderRadius = '12px';
      mockLayoutAndRect(gifModalCard, { top: 200, left: 160, width: 420, height: 300 });

      main.append(tabOverview, hvRoot, jumpLatest, toast);
      board.append(header, main);
      document.body.appendChild(board);

      const cfg = makeDefaultConfig({
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg, surfaceRole: 'sub-panel' });
      const ac = trackAc();

      themeOpticsPlugin.mount(h.ctx, ac.signal);
      await flushMicrotasks(8);
      raf!.flushAll(12);

      // 1. Swarm announced ready to window.parent, and starts in Tier-2 SVG fallback
      expect(parentPostMessage).toHaveBeenCalledWith({ type: 'apogee:subpanel-glass-ready' }, '*');
      expect(getSharedSoftGlassRefCount(document)).toBe(1);
      expect(goalCard.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(hvStage.querySelector(':scope > [data-apogee-hive-glass-layer="1"]')).not.toBeNull();
      parentPostMessage.mockClear();

      // 2. Forged non-parent sources MUST be strictly rejected
      const fakeSource = { postMessage: vi.fn() };
      for (const badSrc of [fakeSource, null, window]) {
        dispatchMessageEvent({ type: 'apogee:subpanel-gpu-glass-mode', enabled: true }, badSrc);
      }
      await flushMicrotasks(8);
      raf!.flushAll(8);

      expect(goalCard.getAttribute('data-apogee-gpu-glass-host')).toBeNull();
      expect(goalCard.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(hvStage.querySelector(':scope > [data-apogee-hive-glass-layer="1"]')).not.toBeNull();
      expect(getSharedSoftGlassRefCount(document)).toBe(1);
      expect(parentPostMessage).not.toHaveBeenCalled();

      // 3. Authenticated parent enables GPU delegation -> detaches local SVG plates, retains Hive z=1..3, releases engine refCount -> 0!
      dispatchMessageEvent(
        { type: 'apogee:subpanel-gpu-glass-mode', enabled: true },
        mockParentWin
      );
      await flushMicrotasks(10);
      raf!.flushAll(12);
      await flushMicrotasks(8);

      for (const card of [goalCard, progCard, threadCard]) {
        expect(card.getAttribute('data-apogee-gpu-glass-host')).toBe('1');
        expect(card.getAttribute('data-apogee-glass-role')).toBe('swarm-card');
        expect(card.getAttribute('data-apogee-glass-host')).toBeNull();
        expect(card.querySelector(':scope > [data-apogee-glass-plate="1"]')).toBeNull();
      }

      // Hive detaches z=0 glassLayerEl & local hex plates, retains exact [progOverlay (z=1), hvSvg (z=2), hvBees (z=3)]
      expect(hvStage.getAttribute('data-apogee-hive-glass-active')).toBe('1');
      expect(hvStage.querySelector('[data-apogee-hive-glass-layer="1"]')).toBeNull();
      expect(hvStage.querySelectorAll('[data-apogee-hive-hex-host="1"]')).toHaveLength(0);
      const progOverlay = hvStage.querySelector<SVGElement>(':scope > [data-apogee-hive-prog-overlay="1"]');
      expect(progOverlay).not.toBeNull();
      expect(hvSvg.getAttribute('data-apogee-hive-svg')).toBe('1');
      expect(hvBees.getAttribute('data-apogee-hive-bees')).toBe('1');
      expect(Array.from(hvStage.children)).toEqual([progOverlay, hvSvg, hvBees]);

      // Zero-Context Economy: 0 local SoftGlassEngine refs & 0 SVG <defs> filter hosts in Swarm!
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
      expect(document.querySelectorAll('[data-apogee-glass-plate="1"]')).toHaveLength(0);
      expect(document.querySelectorAll('svg[id$="-defs-host"]')).toHaveLength(0);

      // Verify published viewport-relative rects + clipTopPx
      const surfaceCalls = parentPostMessage.mock.calls.filter(
        (c) => c[0]?.type === 'apogee:subpanel-glass-surfaces'
      );
      expect(surfaceCalls.length).toBeGreaterThanOrEqual(1);
      const published = surfaceCalls[surfaceCalls.length - 1][0] as {
        type: string;
        clipTopPx: number;
        surfaces: Array<{
          id: string;
          left: number;
          top: number;
          width: number;
          height: number;
          shape?: SoftGlassShape;
          clipRect?: { left: number; top: number; right: number; bottom: number } | null;
        }>;
      };
      expect(published.clipTopPx).toBe(48);
      // 3 Overview cards + 5 Hive cells = 8 published surfaces
      expect(published.surfaces).toHaveLength(8);
      const rectSurfaces = published.surfaces.filter((s) => s.shape?.kind === 'rect');
      const hexSurfaces = published.surfaces.filter((s) => s.shape?.kind === 'hexagon');
      expect(rectSurfaces).toHaveLength(3);
      expect(hexSurfaces).toHaveLength(5);
      expect(rectSurfaces.some((s) => s.left === 16 && s.top === 64 && s.width === 700 && s.height === 76)).toBe(true);
      for (const hs of hexSurfaces) {
        expect(hs.clipRect).toEqual({ left: 16, top: 330, right: 656, bottom: 730 });
      }

      // 4. Reveal ALL 4 Tier-2 overlays (.hv-card, .gif-modal-card, .toast, #jump-latest)
      hvCard.hidden = false;
      toast.classList.remove('hidden');
      jumpLatest.classList.remove('hidden');
      document.body.appendChild(gifModalCard);

      const subDescriptors = h.host.collectSoftGlassTargets('sub-panel');
      const subByEl = new Map(subDescriptors.map((d) => [d.element, d]));
      expect(subByEl.get(goalCard)?.gpuGlassEligible).toBe(true);
      expect(subByEl.get(progCard)?.gpuGlassEligible).toBe(true);
      expect(subByEl.get(threadCard)?.gpuGlassEligible).toBe(true);
      expect(subByEl.get(hvCard)?.gpuGlassEligible).toBe(false);
      expect(subByEl.get(gifModalCard)?.gpuGlassEligible).toBe(false);
      expect(subByEl.get(toast)?.gpuGlassEligible).toBe(false);
      expect(Boolean(subByEl.get(jumpLatest)?.gpuGlassEligible)).toBe(false);

      await flushMicrotasks(10);
      raf!.flushAll(12);
      await flushMicrotasks(8);

      // All 4 overlays mount Tier-2 Lean SVG leaf-plate (NOT GPU host), bumping refCount -> 1
      for (const overlay of [hvCard, gifModalCard, toast, jumpLatest]) {
        expect(overlay.getAttribute('data-apogee-gpu-glass-host')).toBeNull();
        expect(overlay.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        expect(
          overlay.querySelector(':scope > [data-apogee-glass-plate="1"][data-apogee-glass-attached="1"]')
        ).not.toBeNull();
      }
      expect(getSharedSoftGlassRefCount(document)).toBe(1);
      // Overview cards remain GPU-delegated (still 8 published surfaces, never the 4 Tier-2 overlays!)
      const latestPub = parentPostMessage.mock.calls
        .filter((c) => c[0]?.type === 'apogee:subpanel-glass-surfaces')
        .at(-1)?.[0];
      expect(latestPub.surfaces).toHaveLength(8);

      // Hiding all 4 overlays releases refCount cleanly back to 0!
      hvCard.hidden = true;
      toast.classList.add('hidden');
      jumpLatest.classList.add('hidden');
      gifModalCard.remove();
      await flushMicrotasks(10);
      raf!.flushAll(12);
      await flushMicrotasks(8);
      expect(getSharedSoftGlassRefCount(document)).toBe(0);

      // 5a. pagehide posts { surfaces: [] }
      parentPostMessage.mockClear();
      window.dispatchEvent(new Event('pagehide'));
      expect(parentPostMessage).toHaveBeenCalledWith(
        { type: 'apogee:subpanel-glass-surfaces', clipTopPx: 0, surfaces: [] },
        '*'
      );

      // 5b. Re-publish via parent enabled:true -> switch stage to none -> posts { surfaces: [] }
      dispatchMessageEvent(
        { type: 'apogee:subpanel-gpu-glass-mode', enabled: true },
        mockParentWin
      );
      await flushMicrotasks(8);
      parentPostMessage.mockClear();

      const noneCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } });
      h.setConfig(noneCfg);
      themeOpticsPlugin.onConfig?.(noneCfg);
      await flushMicrotasks(8);
      raf!.flushAll(8);

      expect(parentPostMessage).toHaveBeenCalledWith(
        { type: 'apogee:subpanel-glass-surfaces', clipTopPx: 0, surfaces: [] },
        '*'
      );
      expect(goalCard.getAttribute('data-apogee-gpu-glass-host')).toBeNull();

      // 5c. Re-enable stage -> abort() posts { surfaces: [] } & leaves 0 residue
      h.setConfig(cfg);
      themeOpticsPlugin.onConfig?.(cfg);
      await flushMicrotasks(8);
      raf!.flushAll(8);
      parentPostMessage.mockClear();

      ac.abort();
      await flushMicrotasks(8);
      raf!.flushAll(8);

      expect(parentPostMessage).toHaveBeenCalledWith(
        { type: 'apogee:subpanel-glass-surfaces', clipTopPx: 0, surfaces: [] },
        '*'
      );
      expect(document.querySelectorAll('[data-apogee-gpu-glass-host]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
      expect(getSharedSoftGlassRefCount(document)).toBe(0);

      // Post-abort pagehide / parent messages must emit 0 postMessages
      parentPostMessage.mockClear();
      window.dispatchEvent(new Event('pagehide'));
      dispatchMessageEvent(
        { type: 'apogee:subpanel-gpu-glass-mode', enabled: true },
        mockParentWin
      );
      await flushMicrotasks(6);
      expect(parentPostMessage).not.toHaveBeenCalled();
    } finally {
      if (origParentDesc) {
        Object.defineProperty(window, 'parent', origParentDesc);
      } else {
        Object.defineProperty(window, 'parent', { configurable: true, value: window });
      }
      gpu.restore();
    }
  });

  it('7. Floating scroll button filter suspension race safety: hidden buttons start suspended (backdrop-filter: none), rapid show -> hide -> show within <130ms cancels pending suspend timer with 0 post-show drop, hide >=150ms suspends cleanly, and abort() clears pending timers error-free', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const gpu = installFullGpuWebgl2Mock();
    try {
      const dom = mountAntigravityWorkbenchDom();

      const hiddenBtn = document.createElement('button');
      hiddenBtn.className = 'agy-scroll-bottom opacity-0 pointer-events-none';
      hiddenBtn.style.borderRadius = '9999px';
      mockLayoutAndRect(hiddenBtn, { top: 64, left: 1080, width: 32, height: 32 });

      const visibleBtn = document.createElement('button');
      visibleBtn.className = 'agy-scroll-bottom';
      visibleBtn.style.borderRadius = '9999px';
      mockLayoutAndRect(visibleBtn, { top: 830, left: 1080, width: 32, height: 32 });

      dom.convView.append(hiddenBtn, visibleBtn);

      const cfg = makeDefaultConfig({
        theme: { motion: 'precision' },
        wallpaper: { source: { kind: 'aurora-ripple' } },
      });
      const h = trackHarness({ config: cfg, surfaceRole: 'primary' });
      const ac = trackAc();

      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll(12);
      await flushMicrotasks(8);

      const hiddenPlate = hiddenBtn.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]')!;
      const visiblePlate = visibleBtn.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]')!;
      expect(hiddenPlate).not.toBeNull();
      expect(visiblePlate).not.toBeNull();

      // 1. Hidden button starts strictly suspended (backdrop-filter: none); visible button is blurred (url(#...))
      expect(hiddenBtn.getAttribute('data-apogee-floating-btn-hidden')).toBe('1');
      expect(hiddenPlate.style.getPropertyValue('backdrop-filter')).toBe('none');

      expect(visibleBtn.getAttribute('data-apogee-floating-btn-hidden')).toBeNull();
      expect(visiblePlate.style.getPropertyValue('backdrop-filter')).toMatch(/^url\(#.+\)$/);

      // 2. Rapid show -> hide -> show within < 130ms cancels pending suspend timer -> zero post-show drop!
      hiddenBtn.classList.remove('opacity-0', 'pointer-events-none');
      await flushMicrotasks(8);
      expect(hiddenBtn.getAttribute('data-apogee-floating-btn-hidden')).toBeNull();
      expect(hiddenPlate.style.getPropertyValue('backdrop-filter')).toMatch(/^url\(#.+\)$/);

      // Hide -> arms 130ms timer while keeping blur active during fade-out
      hiddenBtn.classList.add('opacity-0', 'pointer-events-none');
      await flushMicrotasks(8);
      expect(hiddenBtn.getAttribute('data-apogee-floating-btn-hidden')).toBe('1');
      expect(hiddenPlate.style.getPropertyValue('backdrop-filter')).toMatch(/^url\(#.+\)$/);

      // Advance 90ms (< 130ms) -> still blurred
      vi.advanceTimersByTime(90);
      expect(hiddenPlate.style.getPropertyValue('backdrop-filter')).toMatch(/^url\(#.+\)$/);

      // Re-show before 130ms -> cancels pending suspend timer!
      hiddenBtn.classList.remove('opacity-0', 'pointer-events-none');
      await flushMicrotasks(8);
      expect(hiddenBtn.getAttribute('data-apogee-floating-btn-hidden')).toBeNull();
      expect(hiddenPlate.style.getPropertyValue('backdrop-filter')).toMatch(/^url\(#.+\)$/);

      // Advance well past original 130ms deadline (+300ms) -> MUST stay blurred with ZERO post-show drop!
      vi.advanceTimersByTime(300);
      expect(hiddenBtn.getAttribute('data-apogee-floating-btn-hidden')).toBeNull();
      expect(hiddenPlate.style.getPropertyValue('backdrop-filter')).toMatch(/^url\(#.+\)$/);

      // 3. Hiding for >= 150ms suspends backdrop-filter: none cleanly (and releases live SVG <filter> when both hidden)
      hiddenBtn.classList.add('opacity-0', 'pointer-events-none');
      await flushMicrotasks(8);
      vi.advanceTimersByTime(120);
      expect(hiddenPlate.style.getPropertyValue('backdrop-filter')).toMatch(/^url\(#.+\)$/);

      vi.advanceTimersByTime(30); // total 150ms >= 130ms
      expect(hiddenPlate.style.getPropertyValue('backdrop-filter')).toBe('none');

      // Hiding the second button too must drop the floating-button filter from live <defs> completely
      const visibleFilterId = visiblePlate.style
        .getPropertyValue('backdrop-filter')
        .replace(/^url\(#(.+)\)$/, '$1');
      expect(document.getElementById(visibleFilterId)).not.toBeNull();
      visibleBtn.classList.add('opacity-0', 'pointer-events-none');
      await flushMicrotasks(8);
      vi.advanceTimersByTime(150);
      expect(visiblePlate.style.getPropertyValue('backdrop-filter')).toBe('none');
      expect(document.getElementById(visibleFilterId)).toBeNull();

      // 4. Arm pending timer then abort() -> clears timers with zero post-abort errors or DOM residue
      hiddenBtn.classList.remove('opacity-0', 'pointer-events-none');
      await flushMicrotasks(8);
      expect(hiddenPlate.style.getPropertyValue('backdrop-filter')).toMatch(/^url\(#.+\)$/);

      hiddenBtn.classList.add('opacity-0', 'pointer-events-none');
      await flushMicrotasks(8);
      vi.advanceTimersByTime(60);

      ac.abort();
      expect(() => {
        vi.advanceTimersByTime(500);
      }).not.toThrow();
      expect(hiddenBtn.querySelector(':scope > [data-apogee-glass-plate="1"]')).toBeNull();
      expect(hiddenBtn.getAttribute('data-apogee-floating-btn-hidden')).toBeNull();
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
    } finally {
      gpu.restore();
      vi.useRealTimers();
    }
  });

  it('8. Swarm OOPIF scrollbar fix in theme.css (raw & LightningCSS-minified): applies scrollbar-width: none !important and ::-webkit-scrollbar { display: none !important } strictly scoped to sub-panel stage-passthrough with zero leakage, zero raw host selectors, and zero border-radius', () => {
    const rawNoComments = stripCssComments(REAL_THEME_CSS);
    const minified = new TextDecoder().decode(
      lightningTransform({
        filename: 'theme.css',
        code: Buffer.from(REAL_THEME_CSS, 'utf8'),
        minify: true,
      }).code
    );

    const setRootAttrs = (attrs: Record<string, string | null>): void => {
      for (const attr of Array.from(document.documentElement.attributes)) {
        if (attr.name.startsWith('data-apogee-')) {
          document.documentElement.removeAttribute(attr.name);
        }
      }
      for (const [k, v] of Object.entries(attrs)) {
        if (v !== null) document.documentElement.setAttribute(k, v);
      }
    };

    const matchesTarget = (selector: string, target: Element): boolean => {
      try {
        return Array.from(document.querySelectorAll(selector)).includes(target);
      } catch {
        return false;
      }
    };

    const swarmBoard = document.createElement('div');
    swarmBoard.setAttribute('data-apogee-surface', 'swarm-board');
    const plainDiv = document.createElement('div');
    document.body.append(swarmBoard, plainDiv);

    for (const [label, css] of [
      ['raw', rawNoComments],
      ['minified', minified],
    ] as const) {
      // Hard static boundary invariants
      expect(css, `${label}: zero data-testid=`).not.toMatch(/data-testid\s*=/i);
      expect(css, `${label}: zero .agy-`).not.toMatch(/(?:^|[^\w-])\.agy-/);
      expect(css, `${label}: zero .o2-`).not.toMatch(/(?:^|[^\w-])\.o2-/);
      expect(css, `${label}: zero .hv-`).not.toMatch(/(?:^|[^\w-])\.hv-/);
      expect(css, `${label}: zero #board`).not.toMatch(/#board\b/i);
      expect(css, `${label}: zero #jump-latest`).not.toMatch(/#jump-latest\b/i);
      expect(css, `${label}: zero border-radius:`).not.toMatch(/border-radius\s*:/i);

      const rules = extractCssRuleBlocks(css);

      // 8a. scrollbar-width: none !important
      const scrollbarWidthRules = rules.filter((r) =>
        /(?:^|;)\s*scrollbar-width\s*:\s*none\s*!important\b/i.test(r.body)
      );
      expect(
        scrollbarWidthRules.length,
        `${label}: must define scrollbar-width: none !important`
      ).toBeGreaterThanOrEqual(1);

      // 8b. ::-webkit-scrollbar { display: none !important }
      const webkitScrollbarRules = rules.filter(
        (r) =>
          /::-webkit-scrollbar\b/i.test(r.selector) &&
          /(?:^|;)\s*display\s*:\s*none\s*!important\b/i.test(r.body)
      );
      expect(
        webkitScrollbarRules.length,
        `${label}: must define ::-webkit-scrollbar { display: none !important }`
      ).toBeGreaterThanOrEqual(1);

      // Extract base selectors (stripping ::-webkit-scrollbar) and ensure EVERY selector in the rule carries the pseudo-element
      const webkitBaseSelectors: string[] = [];
      for (const r of webkitScrollbarRules) {
        const parts = r.selector.split(',').map((s) => s.trim()).filter(Boolean);
        for (const p of parts) {
          expect(p, `${label}: every selector in webkit-scrollbar rule must carry ::-webkit-scrollbar`).toMatch(
            /::-webkit-scrollbar$/i
          );
          webkitBaseSelectors.push(p.replace(/::-webkit-scrollbar$/i, '').trim());
        }
      }

      // Active sub-panel passthrough -> MUST match html, body, and [data-apogee-surface='swarm-board'], NOT plainDiv
      setRootAttrs({
        'data-apogee-active': '1',
        'data-apogee-surface-role': 'sub-panel',
        'data-apogee-stage-passthrough': '1',
      });
      for (const target of [document.documentElement, document.body, swarmBoard]) {
        expect(
          scrollbarWidthRules.some((r) => matchesTarget(r.selector, target)),
          `${label}: scrollbar-width: none !important must match ${target.tagName} under sub-panel passthrough`
        ).toBe(true);
        expect(
          webkitBaseSelectors.some((sel) => matchesTarget(sel, target)),
          `${label}: ::-webkit-scrollbar must match ${target.tagName} under sub-panel passthrough`
        ).toBe(true);
      }
      expect(
        scrollbarWidthRules.some((r) => matchesTarget(r.selector, plainDiv)),
        `${label}: scrollbar-width must NOT leak onto arbitrary unstamped <div>`
      ).toBe(false);
      expect(
        webkitBaseSelectors.some((sel) => matchesTarget(sel, plainDiv)),
        `${label}: ::-webkit-scrollbar must NOT leak onto arbitrary unstamped <div>`
      ).toBe(false);

      // Negative scoping matrix: MUST NOT match when inactive, missing any required attr, or on primary
      const negativeStates: Array<{ name: string; attrs: Record<string, string | null> }> = [
        { name: 'inactive (no attrs)', attrs: {} },
        {
          name: 'missing data-apogee-active',
          attrs: {
            'data-apogee-surface-role': 'sub-panel',
            'data-apogee-stage-passthrough': '1',
          },
        },
        {
          name: 'missing data-apogee-stage-passthrough',
          attrs: {
            'data-apogee-active': '1',
            'data-apogee-surface-role': 'sub-panel',
          },
        },
        {
          name: 'primary surface with stage-active',
          attrs: {
            'data-apogee-active': '1',
            'data-apogee-surface-role': 'primary',
            'data-apogee-stage-active': '1',
          },
        },
        {
          name: 'primary surface even with stray stage-passthrough',
          attrs: {
            'data-apogee-active': '1',
            'data-apogee-surface-role': 'primary',
            'data-apogee-stage-passthrough': '1',
          },
        },
      ];

      for (const neg of negativeStates) {
        setRootAttrs(neg.attrs);
        for (const target of [document.documentElement, document.body, swarmBoard]) {
          expect(
            scrollbarWidthRules.some((r) => matchesTarget(r.selector, target)),
            `${label}: scrollbar-width MUST NOT leak on ${target.tagName} when ${neg.name}`
          ).toBe(false);
          expect(
            webkitBaseSelectors.some((sel) => matchesTarget(sel, target)),
            `${label}: ::-webkit-scrollbar MUST NOT leak on ${target.tagName} when ${neg.name}`
          ).toBe(false);
        }
      }
    }
  });
});
