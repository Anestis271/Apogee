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
import {
  SoftGlassEngine,
  clearSoftGlassModuleCaches,
  getSharedSoftGlassEngine,
  getSharedSoftGlassRefCount,
  releaseSharedSoftGlassEngine,
} from '@apogee/soft-glass';
import themeOpticsPlugin from '../index';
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
    schemaVersion: 3,
    theme: {
      palette: 'zenith-dark',
      followHostScheme: false,
      motion: 'precision',
      horizonAura: true,
      smoothCaret: true,
      streamingInkFade: true,
      ...overrides?.theme,
    },
    softGlass: {
      masterIntensity: 1.08,
      lightPalette: 'prism-sectoral',
      ...overrides?.softGlass,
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
      opacity: 1,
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
    lightStops: ['#ff9574', '#e3bc35', '#6ddb8e', '#00d4c2', '#00cce9', '#5ab7ff'],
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
      wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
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
      wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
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

  it('4. syncs masterIntensity, all 6 LightGradientPresets (incl. AutoStage lightStops & pure-white-soft-light), and PerfGovernor suspension', () => {
    mountAntigravityWorkbenchDom();
    const adaptive = makeAdaptivePalette();
    const cfg = makeDefaultConfig({
      theme: { palette: 'auto' },
      softGlass: { masterIntensity: 1.5, lightPalette: 'auto-stage' },
      wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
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

      // Switch to pure-white-soft-light (maps to pure-white-soft solid preset)
      const softLightCfg = makeDefaultConfig({
        softGlass: { masterIntensity: 0.75, lightPalette: 'pure-white-soft-light' },
        wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
      });
      h.setConfig(softLightCfg);
      themeOpticsPlugin.onConfig?.(softLightCfg);
      raf!.flushAll();

      const plSoft = engine.getPointLightConfig();
      expect(plSoft.intensity).toBeCloseTo(0.75, 2);
      expect(plSoft.colorMode).toBe('solid');

      // PerfGovernor blur/hidden suspends point light; active resumes
      themeOpticsPlugin.onActivity?.('blurred');
      raf!.flushAll();
      expect(engine.isSuspended()).toBe(true);

      themeOpticsPlugin.onActivity?.('active');
      raf!.flushAll();
      expect(engine.isSuspended()).toBe(false);

      // motion: 'off' suspends point light even when active
      const motionOff = makeDefaultConfig({
        theme: { motion: 'off' },
        wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
      });
      h.setConfig(motionOff);
      themeOpticsPlugin.onConfig?.(motionOff);
      raf!.flushAll();
      expect(engine.isSuspended()).toBe(true);
    } finally {
      releaseSharedSoftGlassEngine(document);
    }
  });

  it('5. never mounts Soft Glass on sub-panel, keeps curated/adaptive palettes + VF typography, and leaves 0 residue on disable/abort', () => {
    document.documentElement.dataset.theme = 'dark';
    restoreNav = setNavigatorPlatform('Win32', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
    const dom = mountAntigravityWorkbenchDom();
    const subDoc = document.implementation.createHTMLDocument('embedded-subpanel');
    const adaptive = makeAdaptivePalette();

    // Verify sub-panel never spawns SoftGlassEngine or Region A
    const subCfg = makeDefaultConfig({
      wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
    });
    const hSub = trackHarness({ config: subCfg, surfaceRole: 'sub-panel' });
    const acSub = trackAc();
    themeOpticsPlugin.mount(hSub.ctx, acSub.signal);
    raf!.flushAll();
    expect(getSharedSoftGlassRefCount(document)).toBe(0);
    expect(document.getElementById(REGION_A_GLASS_ID)).toBeNull();
    expect(document.documentElement.getAttribute('data-apogee-stage-passthrough')).toBe('1');
    acSub.abort();

    // Verify primary mount -> all 4 curated palettes + adaptive + zero-residue teardown
    const primaryCfg = makeDefaultConfig({
      theme: { palette: 'auto' },
      wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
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

    const curatedPalettes: Array<Exclude<PaletteId, 'auto'>> = [
      'zenith-dark',
      'graphite-warm',
      'alabaster-light',
      'porcelain-cool',
    ];
    for (const id of curatedPalettes) {
      const next = makeDefaultConfig({ theme: { palette: id }, wallpaper: { enabled: true } });
      h.setConfig(next);
      themeOpticsPlugin.onConfig?.(next);
      raf!.flushAll();
      expect(document.documentElement.getAttribute('data-apogee-palette')).toBe(id);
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

  it.each(['onboarding-ambient-glow', 'character-sea-ripple'] as const)(
    '6. wallpaper procedural stage "%s" hard-pauses to 0 FPS on scrolling/streaming/blurred/hidden with zero getImageData',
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
      wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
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
    expect(css).toContain('--card-edge: transparent');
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
        wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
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
      wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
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
        wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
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
        for (const maskName of ['b_rim_mask', 'b_spec_mask', 'gpm_1']) {
          const singleImg = filterEl!.querySelector(`feImage[result="${maskName}"]`);
          const tileImgs = singleImg
            ? [singleImg]
            : Array.from(filterEl!.querySelectorAll(`feImage[result^="${maskName}_t"]`));
          expect(tileImgs.length, `${spec.id} missing feImage/tiles for ${maskName}`).toBeGreaterThanOrEqual(1);
          if (!singleImg) {
            const mergeEl = filterEl!.querySelector(`feComposite[result="${maskName}"]`);
            expect(mergeEl, `${spec.id} missing arithmetic merge for ${maskName}`).not.toBeNull();
            expect(mergeEl!.getAttribute('operator')).toBe('arithmetic');
          }

          let minX = Infinity;
          let minY = Infinity;
          let maxX = -Infinity;
          let maxY = -Infinity;
          let area = 0;
          const urls: string[] = [];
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
          }
          expect(minX, `${spec.id} ${maskName} minX`).toBeCloseTo(0, 2);
          expect(minY, `${spec.id} ${maskName} minY`).toBeCloseTo(0, 2);
          expect(maxX, `${spec.id} ${maskName} maxX`).toBeCloseTo(spec.width, 2);
          expect(maxY, `${spec.id} ${maskName} maxY`).toBeCloseTo(spec.height, 2);
          expect(area, `${spec.id} ${maskName} disjoint union area`).toBeCloseTo(spec.width * spec.height, 0);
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
      expect(pairA.hrefs.gpm_1).toEqual(pairWidthOnly.hrefs.gpm_1);

      expect(pairA.filterId).not.toBe(pairB.filterId);
      expect(pairA.hrefs.b_rim_mask).toEqual(pairB.hrefs.b_rim_mask);
      expect(pairA.hrefs.b_spec_mask).toEqual(pairB.hrefs.b_spec_mask);
      expect(pairA.hrefs.gpm_1, 'sub-pixel height within 4px bucket must still reuse gpm_1').toEqual(
        pairB.hrefs.gpm_1
      );

      // Wide 766x60 bubble uses 3 disjoint 1:1 edge tiles retaining full 60px vertical resolution & strong bottom rim alpha
      const wideRimUrls = filterById.get('b-766x60')!.hrefs.b_rim_mask;
      expect(wideRimUrls).toHaveLength(3);
      const wideLeftCap = byUrl.get(wideRimUrls[0]);
      const wideMidStrip = byUrl.get(wideRimUrls[1]);
      const wideRightCap = byUrl.get(wideRimUrls[2]);
      expect(wideLeftCap).toBeDefined();
      expect(wideMidStrip).toBeDefined();
      expect(wideRightCap).toBeDefined();
      expect(wideLeftCap!.height).toBe(60);
      expect([wideMidStrip!.width, wideMidStrip!.height]).toEqual([2, 60]);
      expect(wideRightCap!.height).toBe(60);
      let topPeak = 0;
      let botPeak = 0;
      for (let dy = 0; dy < 3; dy += 1) {
        topPeak = Math.max(topPeak, wideMidStrip!.data[(dy * wideMidStrip!.width + 0) * 4 + 3]);
        botPeak = Math.max(
          botPeak,
          wideMidStrip!.data[((wideMidStrip!.height - 1 - dy) * wideMidStrip!.width + 0) * 4 + 3]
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

      let regionASetOptionsSpy: ReturnType<typeof vi.spyOn> | null = null;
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
            regionASetOptionsSpy = vi.spyOn(handle, 'setOptions');
          }
          return handle;
        });

      const cfg = makeDefaultConfig({
        wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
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
        armHeight: TB,
        innerCornerRadius: 12,
        openEdges: { top: true, right: true, bottom: true, left: true },
      });
      expect(regionAAttach![1]?.skipFilterSdfClip).toBe(true);

      const state1Defects: string[] = [];
      const lFilter = readFilterFor(regionA!);
      const lGpmNames = Array.from(lFilter.children)
        .map((n) => n.getAttribute('result') ?? '')
        .filter((r) => /^gpm_\d+$/.test(r));
      expect(lGpmNames.length).toBeGreaterThanOrEqual(2);

      // Verify 3-tile inner-boundary decomposition on b_rim_mask, b_spec_mask, gpm_*
      for (const maskName of ['b_rim_mask', 'b_spec_mask', ...lGpmNames]) {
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
        const merge = lFilter.querySelector(`feComposite[result="${maskName}"]`);
        expect(merge, `L-panel ${maskName} arithmetic merge`).not.toBeNull();
        expect(merge!.getAttribute('operator')).toBe('arithmetic');
        expect(merge!.getAttribute('k2')).toBe('1');
        expect(merge!.getAttribute('k3')).toBe('1');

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
      // Verify active interior edges have exact 1:1 analytical rim & refraction (under frozen Demo d91d455 145° angle:
      // sidebar right = 112 at x255.5 / 109 at x256.5; titlebar bottom = 155 at y44.5 / 151 at y45.5)
      const lRimImgs = getMaskFeImages(lFilter, 'b_rim_mask');
      const lSbRim255 = sampleFeImagesAlpha(lRimImgs, 255.5, 500.5);
      const lSbRim256 = sampleFeImagesAlpha(lRimImgs, 256.5, 500.5);
      const lSbRimPeak = Math.max(lSbRim255, lSbRim256);
      const lTbRim44 = sampleFeImagesAlpha(lRimImgs, 900.5, 44.5);
      const lTbRim45 = sampleFeImagesAlpha(lRimImgs, 900.5, 45.5);
      const lTbRimPeak = Math.max(lTbRim44, lTbRim45);
      const lSbGpm1 = sampleFeImagesAlpha(getMaskFeImages(lFilter, 'gpm_1'), 256.5, 500.5);
      const lTbGpm1 = sampleFeImagesAlpha(getMaskFeImages(lFilter, 'gpm_1'), 900.5, 45.5);
      if (lSbRimPeak < 110) state1Defects.push(`L-panel sidebar right peak=${lSbRimPeak} < 110`);
      if (lTbRimPeak < 152) state1Defects.push(`L-panel titlebar bottom peak=${lTbRimPeak} < 152`);
      if (lSbGpm1 !== 255) state1Defects.push(`L-panel sidebar right (256,500) gpm_1=${lSbGpm1} !== 255`);
      if (lTbGpm1 !== 255) state1Defects.push(`L-panel titlebar bottom (900,45) gpm_1=${lTbGpm1} !== 255`);

      // Tap <feImage> nodes (bm_rl_*, gm_s*) also have 0 alpha on outer borders
      const lTaps = Array.from(
        lFilter.querySelectorAll('feImage[result^="bm_rl_"], feImage[result^="gm_s"]')
      );
      expect(lTaps.length).toBeGreaterThan(0);
      for (const [bx, by] of [
        [0.5, 500],
        [900, 0.5],
        [100, H - 0.5],
        [W - 0.5, 5],
      ]) {
        expect(sampleFeImagesAlpha(lTaps, bx, by), `L-panel taps outer (${bx},${by}) === 0`).toBe(0);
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
      expect(regionASetOptionsSpy).not.toBeNull();
      const collapsedCall = regionASetOptionsSpy!.mock.calls.at(-1);
      expect(collapsedCall?.[0]?.shape).toEqual({
        kind: 'rect',
        openEdges: { top: true, right: true, left: true },
      });

      const topbarFilter = readFilterFor(regionA!);
      const tbRimImgs = getMaskFeImages(topbarFilter, 'b_rim_mask');
      const tbSpecImgs = getMaskFeImages(topbarFilter, 'b_spec_mask');
      const tbGpm1Imgs = getMaskFeImages(topbarFilter, 'gpm_1');
      // Only bottom edge active; top, left, right outer borders strictly 0
      for (const [bx, by] of [
        [900, 0.5],
        [0.5, 5],
        [W - 0.5, 5],
      ]) {
        expect(sampleFeImagesAlpha(tbRimImgs, bx, by), `topbar rim outer (${bx},${by})`).toBe(0);
        expect(sampleFeImagesAlpha(tbSpecImgs, bx, by), `topbar spec outer (${bx},${by})`).toBe(0);
        expect(sampleFeImagesAlpha(tbGpm1Imgs, bx, by), `topbar gpm_1 outer (${bx},${by})`).toBe(0);
      }
      const tbRimAt45 = sampleFeImagesAlpha(tbRimImgs, 900.5, 45.5);
      const tbRimAt44 = sampleFeImagesAlpha(tbRimImgs, 900.5, 44.5);
      const tbRimPeak = Math.max(tbRimAt44, tbRimAt45);
      if (tbRimPeak < 152) {
        state1Defects.push(`topbar bottom rim peak=${tbRimPeak} (y44.5=${tbRimAt44}, y45.5=${tbRimAt45}) < 152`);
      }
      // Bit-exact zero-jump parity between open L-panel titlebar bottom and collapsed topbar bottom
      expect(tbRimPeak, 'zero rim jump between open L-panel and collapsed topbar').toBe(lTbRimPeak);
      expect(sampleFeImagesAlpha(tbGpm1Imgs, 900.5, 45.5)).toBe(255);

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
      const sidebarOnlyCall = regionASetOptionsSpy!.mock.calls.at(-1);
      expect(sidebarOnlyCall?.[0]?.shape).toEqual({
        kind: 'rect',
        openEdges: { top: true, bottom: true, left: true },
      });

      const sbFilter = readFilterFor(regionA!);
      const sbRimImgs = getMaskFeImages(sbFilter, 'b_rim_mask');
      const sbSpecImgs = getMaskFeImages(sbFilter, 'b_spec_mask');
      const sbGpm1Imgs = getMaskFeImages(sbFilter, 'gpm_1');
      // Only right edge active; top, bottom, left outer borders strictly 0
      for (const [bx, by] of [
        [0.5, 500],
        [100, 0.5],
        [100, H - 0.5],
      ]) {
        expect(sampleFeImagesAlpha(sbRimImgs, bx, by), `sidebar-only rim outer (${bx},${by})`).toBe(0);
        expect(sampleFeImagesAlpha(sbSpecImgs, bx, by), `sidebar-only spec outer (${bx},${by})`).toBe(0);
        expect(sampleFeImagesAlpha(sbGpm1Imgs, bx, by), `sidebar-only gpm_1 outer (${bx},${by})`).toBe(0);
      }
      const sbRimAt256 = sampleFeImagesAlpha(sbRimImgs, 256.5, 500.5);
      const sbRimAt255 = sampleFeImagesAlpha(sbRimImgs, 255.5, 500.5);
      const sbRimPeak = Math.max(sbRimAt255, sbRimAt256);
      if (sbRimPeak < 110) {
        state1Defects.push(`sidebar-only right rim peak=${sbRimPeak} (x255.5=${sbRimAt255}, x256.5=${sbRimAt256}) < 110`);
      }
      // Bit-exact zero-jump parity between open L-panel sidebar right and sidebar-only right
      expect(sbRimPeak, 'zero rim jump between open L-panel and sidebar-only').toBe(lSbRimPeak);
      expect(sampleFeImagesAlpha(sbGpm1Imgs, 256.5, 500.5)).toBe(255);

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
        wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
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

        // Exactly 2 WebGL2 contexts total across entire workbench: 1 single-pass root-underlay + 1 shared detached offscreen local-underlay!
        expect(webgl2Canvases).toHaveLength(2);
        const offscreenLocalGl = webgl2Canvases.find((c) => !c.isConnected);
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
        const disabledCfg = makeDefaultConfig({ wallpaper: { enabled: false, source: { kind: 'none' } } });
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
        wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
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
        wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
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

    // Entering & Ending durations (LightningCSS may normalize 400ms -> .4s and 150ms -> .15s)
    const durationChecks = [
      { mode: 'self', timing: 'overview', phase: 'entering', dur: '(?:400ms|\\.4s)', opacity: 'opacity:1' },
      { mode: 'self', timing: 'overlay', phase: 'entering', dur: '(?:150ms|\\.15s)', opacity: 'opacity:1' },
      { mode: 'self', timing: 'overview', phase: 'ending', dur: '(?:400ms|\\.4s)', opacity: 'opacity:0!important' },
      { mode: 'self', timing: 'overlay', phase: 'ending', dur: '(?:150ms|\\.15s)', opacity: 'opacity:0!important' },
      { mode: 'ancestor', timing: 'overview', phase: 'entering', dur: '(?:400ms|\\.4s)', opacity: 'opacity:1' },
      { mode: 'ancestor', timing: 'overlay', phase: 'entering', dur: '(?:150ms|\\.15s)', opacity: 'opacity:1' },
      { mode: 'ancestor', timing: 'overview', phase: 'ending', dur: '(?:400ms|\\.4s)', opacity: 'opacity:0!important' },
      { mode: 'ancestor', timing: 'overlay', phase: 'ending', dur: '(?:150ms|\\.15s)', opacity: 'opacity:0!important' },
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
        wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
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

      // Overlay (180ms fallback) clears before Overview (430ms fallback)
      vi.advanceTimersByTime(100);
      expect(menuC.getAttribute('data-apogee-popup-phase')).toBeNull();
      expect(overviewC.getAttribute('data-apogee-popup-phase')).toBe('entering');

      // After Overview fallback deadline, it clears cleanly without any transitionend
      vi.advanceTimersByTime(400);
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
        wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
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
        wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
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

      const disabledCfg = makeDefaultConfig({ wallpaper: { enabled: false, source: { kind: 'none' } } });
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
        wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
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
        wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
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
        wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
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
        wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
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
        wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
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
        wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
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
        wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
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
        wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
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

    return {
      isObserved(el: Element): boolean {
        for (const inst of instances) {
          if (inst.observed.has(el)) return true;
        }
        return false;
      },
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

  function installThemeWaapiMock() {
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
        keyframes: Array.isArray(keyframes) ? keyframes : [],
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
        wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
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

  it('29. decoupled sidebar-split ResizeObserver fast-path skips full DOM collector scans, updates Region A in a single live-resize proxy pass per frame, and settles cleanly to full l-panel optics', async () => {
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
        wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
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

      const regionA = document.getElementById(REGION_A_GLASS_ID)!;
      expect(regionA.getAttribute('data-apogee-glass-resizing')).toBeNull();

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

        // Single Region A pass per frame (coalesced, NOT double rebuild!)
        expect(measureRegionASpy).toHaveBeenCalledTimes(1);
        expect(regionA.getAttribute('data-apogee-glass-resizing')).toBe('1');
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

      // Region A proxy filter is objectBoundingBox during drag
      const proxyMatch = regionA.style.backdropFilter.match(/url\(["']?#([^"')]+)["']?\)/);
      expect(proxyMatch).not.toBeNull();
      const proxyFilterEl = document.getElementById(proxyMatch![1]);
      expect(proxyFilterEl?.getAttribute('filterUnits')).toBe('objectBoundingBox');

      // Drag ends -> advance debounce (~110ms) + flush rAF -> settles cleanly back to full l-panel optics!
      vi.advanceTimersByTime(160);
      raf!.flushAll(20);
      await flushMicrotasks();

      expect(regionA.getAttribute('data-apogee-glass-resizing')).toBeNull();
      const settledMatch = regionA.style.backdropFilter.match(/url\(["']?#([^"')]+)["']?\)/);
      expect(settledMatch).not.toBeNull();
      const settledFilterEl = document.getElementById(settledMatch![1]);
      expect(settledFilterEl).not.toBeNull();
      expect(settledFilterEl!.getAttribute('filterUnits')).toBe('userSpaceOnUse');
      expect(regionA.style.clipPath).toContain('216');
      expect(raf!.pendingCount()).toBe(0);

      // Sidebar animated transition: RO enters live-resize proxy, then transitionend settles immediately to full optics
      mockRect(leftPane, { top: 0, left: 0, width: 260, height: 1002 });
      mockRect(dom.sidebarNav, { top: 0, left: 0, width: 260, height: 1002 });
      mockRect(dom.sheet, { top: 0, left: 261, width: 1650, height: 1002 });
      mockRect(dom.header, { top: 0, left: 261, width: 1650, height: 46 });
      ro.trigger(leftPane, 260, 1002);
      raf!.flushNext();
      expect(regionA.getAttribute('data-apogee-glass-resizing')).toBe('1');

      leftPane.dispatchEvent(new Event('transitionend', { bubbles: true }));
      vi.advanceTimersByTime(160);
      raf!.flushAll(20);
      await flushMicrotasks();
      expect(regionA.getAttribute('data-apogee-glass-resizing')).toBeNull();
      expect(regionA.style.clipPath).toContain('261');
      expect(raf!.pendingCount()).toBe(0);
    } finally {
      svgCanvasMock.restore();
      ro.restore();
      vi.useRealTimers();
    }
  });

  it('30. attaches SmoothHeight strictly to composer (composer-flex), menu/popover/overview (overflow-clip), excludes user-bubble & Region A, and coordinates liveResizeProxyActive across animation & settle', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const ro = installScopedResizeObserver();
    const waapi = installThemeWaapiMock();
    const svgCanvasMock = installSvgCanvas2DMock();
    try {
      const dom = mountAntigravityWorkbenchDom();
      mockLayoutAndRect(dom.composerCard, { top: 880, left: 480, width: 960, height: 80 });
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
      mockLayoutAndRect(popover, { top: 500, left: 900, width: 280, height: 160 });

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
      mockLayoutAndRect(overviewCard, { top: 70, left: 1580, width: 300, height: 120 });
      overviewPanel.appendChild(overviewCard);
      overviewHost.appendChild(overviewPanel);
      dom.mainBody.appendChild(overviewHost);
      document.body.appendChild(portal);

      const cfg = makeDefaultConfig({
        theme: { motion: 'precision' },
        wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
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
        const plate = el.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
        expect(plate, `${label}: leaf-plate`).not.toBeNull();
        expect(plate!.getAttribute('data-apogee-glass-resizing'), `${label}: initially not resizing`).toBeNull();

        const beforeCalls = waapi.calls.length;
        const rect = el.getBoundingClientRect();
        mockLayoutAndRect(el, { top: rect.top, left: rect.left, width, height: nextHeight });
        ro.trigger(el, width, nextHeight);

        expect(waapi.calls.length, `${label}: WAAPI started`).toBe(beforeCalls + 1);
        expect(waapi.calls[beforeCalls].element).toBe(el);
        expect(el.getAttribute('data-apogee-smooth-height'), `${label}: smooth-height attr`).toBe('1');
        expect(el.getAttribute('data-apogee-smooth-height-mode'), `${label}: clipMode`).toBe(expectedMode);
        if (expectedMode === 'overflow-clip') {
          expect(el.style.getPropertyValue('overflow'), `${label}: overflow clip`).toBe('clip');
        }
        // Coordinates liveResizeProxyActive on its Soft Glass leaf-plate while animating!
        expect(plate!.getAttribute('data-apogee-glass-resizing'), `${label}: plate live-resize proxy`).toBe('1');

        // Settle WAAPI animation -> attributes cleared, then plate upgrades back to full optics
        waapi.calls[beforeCalls].triggerFinish();
        expect(el.getAttribute('data-apogee-smooth-height'), `${label}: cleared attr`).toBeNull();
        expect(el.style.height, `${label}: zero inline height residue`).toBe('');

        vi.advanceTimersByTime(160);
        raf!.flushAll(20);
        expect(plate!.getAttribute('data-apogee-glass-resizing'), `${label}: plate settled`).toBeNull();
        assertHasSvgBackdropFilter(plate, `${label}-settled`);
      };

      // Opted-in roles: composer, menu, popover, overview (single)
      assertSmoothHeightRole(dom.composerCard, 'composer-flex', 960, 140, 'composer');
      assertSmoothHeightRole(menu, 'overflow-clip', 320, 290, 'menu');
      expect(menu.style.overflow).toBe('auto');
      assertSmoothHeightRole(popover, 'overflow-clip', 280, 230, 'popover');
      assertSmoothHeightRole(overviewHost, 'overflow-clip', 320, 410, 'overview-single');

      // Switch Overview to `cards` layout -> inner card gets SmoothHeight ('overflow-clip'), outer host does NOT!
      overviewPanel.setAttribute('data-layout', 'cards');
      await flushMicrotasks();
      raf!.flushAll(20);
      assertSmoothHeightRole(overviewCard, 'overflow-clip', 300, 190, 'overview-card');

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
        wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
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
        wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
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
      getEncodeCount: () => encodeCount,
      getImageDataCalls: () => getImageDataCalls,
      restore() {
        HTMLCanvasElement.prototype.getContext = origGetContext;
        HTMLCanvasElement.prototype.toDataURL = origToDataURL;
      },
    };
  }

  it('32. SmoothHeight live 9-slice rim continuity & instant settle (0ms + 1 rAF): mounts rim/spec proxies strictly before local-underlay canvas & host content with 0 PNG encodes during glide, and restores full optics immediately on WAAPI finish', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const ro = installScopedResizeObserver();
    const waapi = installThemeWaapiMock();
    const gfx = installSvgAndWebGL2Mock();
    try {
      const dom = mountAntigravityWorkbenchDom();
      const composerContent = document.createElement('textarea');
      composerContent.className = 'composer-input';
      dom.composerCard.appendChild(composerContent);
      mockLayoutAndRect(dom.composerCard, { top: 880, left: 480, width: 960, height: 80 });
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
      portal.appendChild(menu);

      const overviewHost = document.createElement('div');
      overviewHost.setAttribute('data-testid', 'overview-panel-host-sibling');
      overviewHost.style.borderRadius = '12px';
      mockLayoutAndRect(overviewHost, { top: 58, left: 1571, width: 320, height: 300 });
      const overviewPanel = document.createElement('div');
      overviewPanel.setAttribute('data-testid', 'overview-panel');
      overviewPanel.setAttribute('data-layout', 'single');
      overviewHost.appendChild(overviewPanel);
      dom.mainBody.appendChild(overviewHost);
      document.body.appendChild(portal);

      const cfg = makeDefaultConfig({
        theme: { motion: 'precision' },
        wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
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
          nextHeight: number;
          cursor: [number, number];
        }> = [
          {
            label: 'composer',
            container: dom.composerCard,
            content: composerContent,
            width: 960,
            nextHeight: 148,
            cursor: [640, 900],
          },
          {
            label: 'menu',
            container: menu,
            content: menuContent,
            width: 320,
            nextHeight: 296,
            cursor: [540, 500],
          },
          {
            label: 'overview-single',
            container: overviewHost,
            content: overviewPanel,
            width: 320,
            nextHeight: 410,
            cursor: [1650, 180],
          },
        ];

        for (const c of cases) {
          const plate = c.container.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]')!;
          expect(plate, `${c.label}: plate`).not.toBeNull();
          mockLayoutAndRect(plate, c.container.getBoundingClientRect());

          // Ensure local-underlay point-light canvas is mounted & lit prior to glide
          engine.setPointLightCursor(c.cursor[0], c.cursor[1], true, true);
          const localCanvas = c.container.querySelector<HTMLCanvasElement>(':scope > .sg-point-light-local')!;
          expect(localCanvas, `${c.label}: local-underlay canvas`).not.toBeNull();
          expect(plate.nextElementSibling, `${c.label}: at-rest canvas right after plate`).toBe(localCanvas);

          const encodesBefore = gfx.getEncodeCount();
          const callIdx = waapi.calls.length;
          const rect = c.container.getBoundingClientRect();
          mockLayoutAndRect(c.container, {
            top: rect.top,
            left: rect.left,
            width: c.width,
            height: c.nextHeight,
          });
          mockLayoutAndRect(plate, {
            top: rect.top,
            left: rect.left,
            width: c.width,
            height: c.nextHeight,
          });
          ro.trigger(c.container, c.width, c.nextHeight);

          expect(waapi.calls.length, `${c.label}: WAAPI started`).toBe(callIdx + 1);
          expect(plate.getAttribute('data-apogee-glass-resizing'), `${c.label}: resizing attr`).toBe('1');
          expect(
            plate.getAttribute('data-apogee-glass-rim-proxy-active'),
            `${c.label}: rim-proxy-active attr`
          ).toBe('1');

          const rimProxy = c.container.querySelector<HTMLElement>(':scope > [data-apogee-glass-rim-proxy="1"]');
          const specProxy = c.container.querySelector<HTMLElement>(':scope > [data-apogee-glass-spec-proxy="1"]');
          expect(rimProxy, `${c.label}: rim proxy mounted`).not.toBeNull();
          expect(specProxy, `${c.label}: spec proxy mounted`).not.toBeNull();
          expect(rimProxy!.getAttribute('data-apogee-owned')).toBe('1');
          expect(specProxy!.getAttribute('data-apogee-owned')).toBe('1');

          // Mid-glide cursor move & RO tick: 0 PNG encodes and strict sibling order preserved!
          ro.trigger(plate, c.width, c.nextHeight - 12);
          engine.setPointLightCursor(c.cursor[0] + 10, c.cursor[1] + 8, true, true);
          raf!.flushNext();

          expect(gfx.getEncodeCount(), `${c.label}: 0 PNG encodes during SmoothHeight glide`).toBe(encodesBefore);
          const kids = Array.from(c.container.children);
          const idxPlate = kids.indexOf(plate);
          const idxRim = kids.indexOf(rimProxy!);
          const idxSpec = kids.indexOf(specProxy!);
          const idxCanvas = kids.indexOf(localCanvas);
          const idxContent = kids.indexOf(c.content);
          expect(idxPlate, `${c.label}: plate first`).toBe(0);
          expect(idxRim, `${c.label}: rim after plate`).toBeGreaterThan(idxPlate);
          expect(idxSpec, `${c.label}: spec after plate`).toBeGreaterThan(idxPlate);
          expect(idxCanvas, `${c.label}: local canvas strictly after rim proxy`).toBeGreaterThan(idxRim);
          expect(idxCanvas, `${c.label}: local canvas strictly after spec proxy`).toBeGreaterThan(idxSpec);
          expect(idxContent, `${c.label}: host content strictly after local canvas`).toBeGreaterThan(idxCanvas);

          // Finish WAAPI animation -> 0ms timer advance + 1 rAF flush (NO 110ms wait!) immediately upgrades!
          waapi.calls[callIdx].triggerFinish();
          raf!.flushNext();

          expect(c.container.getAttribute('data-apogee-smooth-height'), `${c.label}: smooth-height cleared`).toBeNull();
          expect(c.container.style.height, `${c.label}: zero height residue`).toBe('');
          expect(plate.getAttribute('data-apogee-glass-resizing'), `${c.label}: resizing cleared at 0ms + 1 rAF`).toBeNull();
          expect(
            plate.getAttribute('data-apogee-glass-rim-proxy-active'),
            `${c.label}: rim-proxy-active cleared at 0ms + 1 rAF`
          ).toBeNull();
          expect(
            c.container.querySelector('[data-apogee-glass-rim-proxy="1"], [data-apogee-glass-spec-proxy="1"]'),
            `${c.label}: proxies removed`
          ).toBeNull();

          assertHasSvgBackdropFilter(plate, `${c.label}-instant-settled`);
          const settledFilterId = plate.style.backdropFilter.match(/url\(["']?#([^"')]+)["']?\)/)![1];
          expect(
            document.getElementById(settledFilterId)?.getAttribute('filterUnits'),
            `${c.label}: full userSpaceOnUse filter restored`
          ).toBe('userSpaceOnUse');
          expect(plate.nextElementSibling, `${c.label}: local canvas re-anchored directly after plate`).toBe(localCanvas);
        }

        // Mid-glide abort (when composer is actively animating with rim/spec proxies mounted) leaves 0 residue!
        const composerPlate = dom.composerCard.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]')!;
        const compRect = dom.composerCard.getBoundingClientRect();
        mockLayoutAndRect(dom.composerCard, {
          top: compRect.top,
          left: compRect.left,
          width: 960,
          height: 220,
        });
        mockLayoutAndRect(composerPlate, {
          top: compRect.top,
          left: compRect.left,
          width: 960,
          height: 220,
        });
        ro.trigger(dom.composerCard, 960, 220);
        expect(composerPlate.getAttribute('data-apogee-glass-rim-proxy-active')).toBe('1');
        expect(dom.composerCard.querySelector('[data-apogee-glass-rim-proxy="1"]')).not.toBeNull();
      } finally {
        releaseSharedSoftGlassEngine(document);
      }

      assertZeroNestedSoftGlass();
      expect(gfx.getImageDataCalls()).toBe(0);

      ac.abort();
      expect(document.querySelectorAll('[data-apogee-glass-rim-proxy="1"], [data-apogee-glass-spec-proxy="1"]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-glass-rim-proxy-active]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
    } finally {
      gfx.restore();
      waapi.restore();
      ro.restore();
      vi.useRealTimers();
    }
  });

  it('33. Region A l-panel mounts live inner-seam ribbon strictly before sg-point-light-root-overlay & #root with 0 PNG encodes during sidebar-split slide, and upgrades immediately on transitionend (0ms + 1 rAF) even when final frame matches last measured frame', async () => {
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

      const cfg = makeDefaultConfig({
        wallpaper: { enabled: true, source: { kind: 'onboarding-ambient-glow' } },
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

      const engine = getSharedSoftGlassEngine(document);
      try {
        engine.setPointLightCursor(260, 46, true, true);
        const rootOverlay = document.querySelector<HTMLCanvasElement>('.sg-point-light-root-overlay')!;
        expect(rootOverlay).not.toBeNull();
        expect(stage.nextElementSibling).toBe(regionA);
        expect(regionA.nextElementSibling).toBe(rootOverlay);
        expect(rootOverlay.nextElementSibling).toBe(rootEl);
        expect(document.querySelectorAll('[data-apogee-glass-rim-proxy="1"], [data-apogee-glass-spec-proxy="1"]')).toHaveLength(0);

        const encodesBeforeSlide = gfx.getEncodeCount();
        const seenClips: string[] = [];

        // Slide sidebar across 3 frames -> 0 PNG encodes, ribbon mounted strictly before rootOverlay & #root!
        for (const nextSidebarW of [280, 240, 200]) {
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

          expect(gfx.getEncodeCount()).toBe(encodesBeforeSlide);
          expect(regionA.getAttribute('data-apogee-glass-resizing')).toBe('1');
          expect(regionA.getAttribute('data-apogee-glass-rim-proxy-active')).toBe('1');

          const bodyKids = Array.from(document.body.children);
          const stageIdx = bodyKids.indexOf(stage);
          const regIdx = bodyKids.indexOf(regionA);
          const rootOverlayIdx = bodyKids.indexOf(rootOverlay);
          const rootIdx = bodyKids.indexOf(rootEl);
          const rimProxies = document.querySelectorAll<HTMLElement>('[data-apogee-glass-rim-proxy="1"]');
          const specProxies = document.querySelectorAll<HTMLElement>('[data-apogee-glass-spec-proxy="1"]');
          expect(rimProxies).toHaveLength(1);
          expect(specProxies).toHaveLength(1);

          const rimProxy = rimProxies[0];
          const specProxy = specProxies[0];
          const rimIdx = bodyKids.indexOf(rimProxy);
          const specIdx = bodyKids.indexOf(specProxy);

          expect(stageIdx).toBeLessThan(regIdx);
          expect(rimIdx).toBeGreaterThan(regIdx);
          expect(specIdx).toBeGreaterThan(regIdx);
          expect(rootOverlayIdx).toBeGreaterThan(rimIdx);
          expect(rootOverlayIdx).toBeGreaterThan(specIdx);
          expect(rootIdx).toBeGreaterThan(rootOverlayIdx);
          expect(rimProxy.getAttribute('data-apogee-owned')).toBe('1');
          expect(specProxy.getAttribute('data-apogee-owned')).toBe('1');
          expect(rimProxy.style.clipPath).toMatch(/^path\("M [\s\S]+Z"\)$/);
          seenClips.push(rimProxy.style.clipPath);
        }

        expect(new Set(seenClips).size).toBe(3);

        // Dispatch transitionend WITHOUT changing rects (final frame === last measured 200px frame!)
        // Must upgrade IMMEDIATELY on next rAF(s) at 0ms — NO 110ms wait!
        // (rAF #1 runs DomEventHub read/write -> calls setLiveResizeActive(false, { immediateSettle: true });
        //  rAF #2 executes the queued SvgGlassFilterEngine upgrade — 0ms timer advance!)
        dispatchTransitionEnd(leftPane, 'width', true);
        raf!.flushNext();
        raf!.flushNext();

        expect(regionA.getAttribute('data-apogee-glass-resizing')).toBeNull();
        expect(regionA.getAttribute('data-apogee-glass-rim-proxy-active')).toBeNull();
        expect(document.querySelectorAll('[data-apogee-glass-rim-proxy="1"], [data-apogee-glass-spec-proxy="1"]')).toHaveLength(0);

        const settledMatch = regionA.style.backdropFilter.match(/url\(["']?#([^"')]+)["']?\)/);
        expect(settledMatch).not.toBeNull();
        expect(document.getElementById(settledMatch![1])?.getAttribute('filterUnits')).toBe('userSpaceOnUse');
        expect(stage.nextElementSibling).toBe(regionA);
        expect(regionA.nextElementSibling).toBe(rootOverlay);
        expect(rootOverlay.nextElementSibling).toBe(rootEl);

        // Also verify transitionend instant settle when final frame DIFFERS from last measured frame
        // (e.g. sidebar settles at 230px right on transitionend without a prior RO tick at 230px):
        mockRect(leftPane, { top: 0, left: 0, width: 250, height: 1002 });
        mockRect(dom.sidebarNav, { top: 0, left: 0, width: 250, height: 1002 });
        mockRect(dom.sheet, { top: 0, left: 251, width: 1660, height: 1002 });
        mockRect(dom.header, { top: 0, left: 251, width: 1660, height: 46 });
        ro.trigger(leftPane, 250, 1002);
        raf!.flushNext();
        expect(regionA.getAttribute('data-apogee-glass-resizing')).toBe('1');
        expect(regionA.getAttribute('data-apogee-glass-rim-proxy-active')).toBe('1');

        // Final settled geometry moves to 230px right as transitionend fires (0ms elapsed!)
        mockRect(leftPane, { top: 0, left: 0, width: 230, height: 1002 });
        mockRect(dom.sidebarNav, { top: 0, left: 0, width: 230, height: 1002 });
        mockRect(dom.sheet, { top: 0, left: 231, width: 1680, height: 1002 });
        mockRect(dom.header, { top: 0, left: 231, width: 1680, height: 46 });
        dispatchTransitionEnd(leftPane, 'width', true);
        raf!.flushNext();
        raf!.flushNext();

        expect(regionA.getAttribute('data-apogee-glass-resizing')).toBeNull();
        expect(regionA.getAttribute('data-apogee-glass-rim-proxy-active')).toBeNull();
        expect(document.querySelectorAll('[data-apogee-glass-rim-proxy="1"], [data-apogee-glass-spec-proxy="1"]')).toHaveLength(0);
        expect(regionA.style.clipPath).toContain('231');

        // Same-frame race: RO resize + transitionend dispatched BEFORE rAF flushes MUST still settle at 0ms!
        mockRect(leftPane, { top: 0, left: 0, width: 210, height: 1002 });
        mockRect(dom.sidebarNav, { top: 0, left: 0, width: 210, height: 1002 });
        mockRect(dom.sheet, { top: 0, left: 211, width: 1700, height: 1002 });
        mockRect(dom.header, { top: 0, left: 211, width: 1700, height: 46 });
        ro.trigger(leftPane, 210, 1002);
        dispatchTransitionEnd(leftPane, 'width', true);
        raf!.flushNext();
        raf!.flushNext();

        expect(regionA.getAttribute('data-apogee-glass-resizing')).toBeNull();
        expect(regionA.getAttribute('data-apogee-glass-rim-proxy-active')).toBeNull();
        expect(document.querySelectorAll('[data-apogee-glass-rim-proxy="1"], [data-apogee-glass-spec-proxy="1"]')).toHaveLength(0);
        expect(regionA.style.clipPath).toContain('211');
      } finally {
        releaseSharedSoftGlassEngine(document);
      }

      themeAc.abort();
      wpAc.abort();
      expect(document.querySelectorAll('[data-apogee-glass-rim-proxy="1"], [data-apogee-glass-spec-proxy="1"]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
      expect(gfx.getImageDataCalls()).toBe(0);
    } finally {
      gfx.restore();
      ro.restore();
      vi.useRealTimers();
    }
  });
});
