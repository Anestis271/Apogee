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
    expect(dom.composerCard.getAttribute('data-apogee-glass-attached')).toBe('1');
    expect(dom.composerCard.style.borderRadius).toBe('20px');
    expect(dom.composerCard.style.clipPath).toBe('');
    expect(dom.bubble.getAttribute('data-apogee-glass-role')).toBe('user-bubble');
    expect(dom.bubble.getAttribute('data-apogee-glass-attached')).toBe('1');
    expect(dom.bubble.style.borderRadius).toBe('20px');
    expect(dom.bubble.style.clipPath).toBe('');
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

    // Anti-nesting: outer bubble & composer attached; nested bubble & trapped menu REFUSED!
    expect(dom.bubble.getAttribute('data-apogee-glass-attached')).toBe('1');
    expect(nestedBubble.getAttribute('data-apogee-glass-attached')).toBeNull();
    expect(nestedBubble.getAttribute('data-apogee-glass-role')).toBeNull();
    expect(trappedMenu.getAttribute('data-apogee-glass-host')).toBeNull();
    expect(trappedMenu.querySelector('[data-apogee-glass-plate="1"]')).toBeNull();

    // New Conversation Device/Project bar floats as compact pill WITHOUT DOM reparenting
    expect(a3Wrapper.parentElement).toBe(dom.composerOuter);
    expect(contextBar.parentElement).toBe(a3Inner);
    expect(a3Wrapper.getAttribute('data-apogee-composer-context-wrapper')).toBe('1');
    expect(contextBar.getAttribute('data-apogee-glass-role')).toBe('composer-context-bar');
    expect(contextBar.getAttribute('data-apogee-glass-attached')).toBe('1');
    expect(dom.composerOuter.style.getPropertyValue('--apogee-composer-card-offset-top')).toBe('42px');

    // Overview `single` mode -> outer host attached, inner card NOT attached
    expect(overviewHost.getAttribute('data-apogee-glass-attached')).toBe('1');
    expect(overviewCard.getAttribute('data-apogee-glass-attached')).toBeNull();

    // Switch Overview to `cards` mode -> outer host detaches, inner card attaches
    overviewPanel.setAttribute('data-layout', 'cards');
    window.dispatchEvent(new Event('resize'));
    raf!.flushAll();
    expect(overviewHost.getAttribute('data-apogee-glass-attached')).toBeNull();
    expect(overviewCard.getAttribute('data-apogee-glass-attached')).toBe('1');

    // Verify CSS rules for Region A flush (--card-gap: 0px), hairline removal, isolation: auto + mask-image: none,
    // pure Demo rgba(255, 255, 255, 0.002) glass base (no veil), zero redundant -webkit-backdrop-filter pairs,
    // compact left-aligned pill (align-self: flex-start), and flat sidebar accents
    const css = stripCssComments(REAL_THEME_CSS);
    expect(css).toContain('--card-gap: 0px');
    expect(css).toContain('--card-edge: transparent');
    expect(css).toContain('isolation: auto');
    expect(css).toMatch(/\[data-apogee-backdrop-unlock='1'\][\s\S]*?mask-image:\s*none\s*!important/i);
    expect(css).toMatch(/\[data-apogee-glass-role\]\s*\{[\s\S]*?background-color:\s*rgba\(255,\s*255,\s*255,\s*0\.002\)\s*!important/i);
    expect(css).toMatch(/\[data-apogee-glass-plate='1'\]\s*\{[\s\S]*?background-color:\s*rgba\(255,\s*255,\s*255,\s*0\.002\)/i);
    expect(css).not.toContain('-webkit-backdrop-filter');
    expect(css).not.toContain('-webkit-mask-image');
    expect(css).toContain('align-self: flex-start');
    expect(css).toMatch(/\[data-apogee-sidebar-accent='1'\][\s\S]*backdrop-filter:\s*none/i);

    ac.abort();
    expect(dom.composerOuter.style.getPropertyValue('--apogee-composer-card-offset-top')).toBe('');
    expect(overviewCard.getAttribute('data-apogee-glass-attached')).toBeNull();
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

      const glassRoleRule = cssText.match(/\[data-apogee-glass-role\]\{[^}]+\}/)?.[0];
      expect(glassRoleRule).toBeDefined();
      expect(glassRoleRule!).toContain('background-color:#ffffff01!important');
      expect(glassRoleRule!).not.toContain('color-mix(');

      const glassPlateRule = cssText.match(/\[data-apogee-glass-plate="1"\]\{[^}]+\}/)?.[0];
      expect(glassPlateRule).toBeDefined();
      expect(glassPlateRule!).toContain('background-color:#ffffff01');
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
        expect(el.getAttribute('data-apogee-glass-attached')).toBe('1');
        expect(el.style.borderRadius).toBe(spec.radius);
        expect(el.style.clipPath).toBe('');

        const bf = el.style.backdropFilter;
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
});
