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
  type SidebarRowFadeDescriptor,
} from '@apogee/kernel';
import type { ApogeeConfig, SurfaceRole, WallpaperStatus } from '@apogee/protocol';
import {
  clearSoftGlassModuleCaches,
  getSharedSoftGlassRefCount,
  releaseSharedSoftGlassEngine,
} from '@apogee/soft-glass';
import themeOpticsPlugin from '../index';

const REAL_THEME_CSS = fs.readFileSync(path.resolve(import.meta.dirname, '../theme.css'), 'utf8');

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

interface ParsedCssRule {
  readonly selector: string;
  readonly body: string;
}

/**
 * Minimal brace-aware CSS leaf rule extractor that handles @media/@supports wrappers
 * without conflating declarations from unrelated rules.
 */
function extractCssLeafRules(css: string): ParsedCssRule[] {
  const clean = stripCssComments(css);
  const rules: ParsedCssRule[] = [];

  function walk(input: string): void {
    let i = 0;
    const len = input.length;
    while (i < len) {
      while (i < len && /\s/.test(input[i])) i += 1;
      if (i >= len) break;

      const start = i;
      let braceIdx = -1;
      let semiIdx = -1;
      let inStr: string | null = null;
      while (i < len) {
        const ch = input[i];
        if (inStr) {
          if (ch === '\\') {
            i += 2;
            continue;
          }
          if (ch === inStr) inStr = null;
        } else if (ch === '"' || ch === "'") {
          inStr = ch;
        } else if (ch === '{') {
          braceIdx = i;
          break;
        } else if (ch === ';') {
          semiIdx = i;
          break;
        }
        i += 1;
      }

      if (semiIdx !== -1 && (braceIdx === -1 || semiIdx < braceIdx)) {
        i = semiIdx + 1;
        continue;
      }
      if (braceIdx === -1) break;

      const prelude = input.slice(start, braceIdx).trim();
      let depth = 1;
      let j = braceIdx + 1;
      inStr = null;
      while (j < len && depth > 0) {
        const ch = input[j];
        if (inStr) {
          if (ch === '\\') {
            j += 2;
            continue;
          }
          if (ch === inStr) inStr = null;
        } else if (ch === '"' || ch === "'") {
          inStr = ch;
        } else if (ch === '{') {
          depth += 1;
        } else if (ch === '}') {
          depth -= 1;
        }
        j += 1;
      }

      const body = input.slice(braceIdx + 1, j - 1);
      if (prelude.startsWith('@')) {
        walk(body);
      } else {
        rules.push({ selector: prelude, body });
      }
      i = j;
    }
  }

  walk(clean);
  return rules;
}

interface RectLike {
  top: number;
  left: number;
  width: number;
  height: number;
}

function mockRect(el: HTMLElement, rect: RectLike): void {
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
  mockRect(sheet, { top: 0, left: 281, width: 960, height: 960 });

  const header = document.createElement('div');
  header.setAttribute('data-main-content-header', 'true');
  mockRect(header, { top: 0, left: 281, width: 960, height: 46 });

  const mainBody = document.createElement('div');
  mainBody.setAttribute('data-main-content-body', 'true');
  mockRect(mainBody, { top: 46, left: 281, width: 960, height: 914 });

  const auxPaneSplit = document.createElement('div');
  auxPaneSplit.setAttribute('data-testid', 'aux-pane-split');
  mockRect(auxPaneSplit, { top: 0, left: 1241, width: 359, height: 960 });

  sheet.append(header, mainBody);
  insetShell.append(sidebarNav, sheet, auxPaneSplit);
  shell.appendChild(insetShell);
  document.body.appendChild(shell);

  return { shell, insetShell, sidebarNav, sheet, header, mainBody, auxPaneSplit };
}

type OverlayStyleVariant =
  | 'inline-background'
  | 'inline-background-image'
  | 'tailwind-bg-gradient'
  | 'tailwind-structural';

interface ReviewRowSpec {
  fileName?: string;
  relPath?: string | null;
  includeBadge?: boolean;
  includeDiffStats?: boolean;
  overlay?: OverlayStyleVariant | 'none';
  buttons?: Array<{
    label?: string;
    rect?: RectLike;
    hidden?: boolean;
    displayNone?: boolean;
    owned?: boolean;
  }>;
  rects?: {
    row?: RectLike;
    icon?: RectLike;
    fileName?: RectLike;
    relPath?: RectLike;
    badge?: RectLike;
    diffStats?: RectLike;
    trailingActions?: RectLike;
    overlay?: RectLike;
    statusBadge?: RectLike;
  };
}

function buildReviewRow(spec: ReviewRowSpec = {}) {
  const row = document.createElement('div');
  row.setAttribute('data-testid', 'changed-file-row');
  row.setAttribute('data-file-uri', `file:///d:/Repositories/Apogee/${spec.fileName ?? 'theme.css'}`);
  row.setAttribute('role', 'button');
  row.tabIndex = 0;
  row.className =
    'flex w-full items-center justify-between gap-1.5 px-2 py-1 min-w-0 cursor-pointer group/file-title';

  const icon = document.createElement('span');
  icon.className = 'shrink-0';
  icon.appendChild(document.createElementNS('http://www.w3.org/2000/svg', 'svg'));
  row.appendChild(icon);

  const fileNameEl = document.createElement('span');
  fileNameEl.setAttribute('data-testid', 'file-title-name');
  fileNameEl.className = 'truncate min-w-0 text-secondary-foreground group-hover/file-title:text-foreground';
  fileNameEl.textContent = spec.fileName ?? 'theme.css';
  row.appendChild(fileNameEl);

  let relPathEl: HTMLDivElement | null = null;
  if (spec.relPath !== null) {
    relPathEl = document.createElement('div');
    relPathEl.className =
      'overflow-hidden whitespace-nowrap max-w-full min-w-0 text-sm text-muted-foreground flex-1';
    relPathEl.style.direction = 'rtl';
    relPathEl.style.textAlign = 'left';
    relPathEl.style.textOverflow = 'ellipsis';
    const inner = document.createElement('span');
    inner.style.direction = 'ltr';
    inner.style.unicodeBidi = 'embed';
    inner.textContent = spec.relPath ?? 'packages/plugins/theme-optics/src';
    relPathEl.appendChild(inner);
    row.appendChild(relPathEl);
  }

  let badgeEl: HTMLSpanElement | null = null;
  if (spec.includeBadge) {
    badgeEl = document.createElement('span');
    badgeEl.setAttribute('data-testid', 'file-title-badge');
    badgeEl.textContent = 'renamed';
    row.appendChild(badgeEl);
  }

  let diffStatsEl: HTMLDivElement | null = null;
  if (spec.includeDiffStats) {
    diffStatsEl = document.createElement('div');
    diffStatsEl.className = 'flex items-center gap-1 shrink-0 text-xs';
    diffStatsEl.textContent = '+10 -2';
    row.appendChild(diffStatsEl);
  }

  const trailingActionsEl = document.createElement('div');
  trailingActionsEl.className = 'flex items-center gap-0.5 shrink-0 z-10';
  const relWrap = document.createElement('div');
  relWrap.className = 'relative flex items-center';

  let overlayEl: HTMLDivElement | null = null;
  const buttons: HTMLButtonElement[] = [];
  const overlayKind = spec.overlay ?? 'inline-background';

  if (overlayKind !== 'none') {
    overlayEl = document.createElement('div');
    const baseClasses =
      'absolute top-0 bottom-0 right-full pl-3 flex items-center justify-end gap-0.5 can-hover:invisible group-hover/file-title:visible group-focus-within/file-title:visible';
    if (overlayKind === 'inline-background') {
      overlayEl.className = baseClasses;
      overlayEl.setAttribute(
        'style',
        'background: linear-gradient(to right, transparent 0%, var(--background) 25%)'
      );
    } else if (overlayKind === 'inline-background-image') {
      overlayEl.className = baseClasses;
      overlayEl.style.backgroundImage =
        'linear-gradient(to right, transparent 0%, var(--background) 25%)';
    } else if (overlayKind === 'tailwind-bg-gradient') {
      overlayEl.className =
        'absolute top-0 bottom-0 right-full pl-3 flex items-center justify-end gap-0.5 bg-gradient-to-r from-transparent to-background';
    } else {
      overlayEl.className =
        'absolute top-0 bottom-0 right-full pl-3 flex items-center justify-end gap-0.5 group-hover/file-title:visible';
    }

    for (const b of spec.buttons ?? []) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('data-testid', 'vcs-file-action');
      btn.textContent = b.label ?? 'Stage';
      if (b.hidden) btn.hidden = true;
      if (b.displayNone) btn.style.display = 'none';
      if (b.owned) btn.setAttribute('data-apogee-owned', '1');
      if (b.rect) mockRect(btn, b.rect);
      overlayEl.appendChild(btn);
      buttons.push(btn);
    }
    relWrap.appendChild(overlayEl);
  }

  const statusBadgeEl = document.createElement('div');
  statusBadgeEl.className =
    'flex items-center justify-center w-4 h-4 text-sm font-medium select-none shrink-0';
  const letter = document.createElement('span');
  letter.textContent = 'M';
  statusBadgeEl.appendChild(letter);

  relWrap.appendChild(statusBadgeEl);
  trailingActionsEl.appendChild(relWrap);
  row.appendChild(trailingActionsEl);

  if (spec.rects?.row) mockRect(row, spec.rects.row);
  if (spec.rects?.icon) mockRect(icon, spec.rects.icon);
  if (spec.rects?.fileName) mockRect(fileNameEl, spec.rects.fileName);
  if (spec.rects?.relPath && relPathEl) mockRect(relPathEl, spec.rects.relPath);
  if (spec.rects?.badge && badgeEl) mockRect(badgeEl, spec.rects.badge);
  if (spec.rects?.diffStats && diffStatsEl) mockRect(diffStatsEl, spec.rects.diffStats);
  if (spec.rects?.trailingActions) mockRect(trailingActionsEl, spec.rects.trailingActions);
  if (spec.rects?.overlay && overlayEl) mockRect(overlayEl, spec.rects.overlay);
  if (spec.rects?.statusBadge) mockRect(statusBadgeEl, spec.rects.statusBadge);

  return {
    row,
    icon,
    fileNameEl,
    relPathEl,
    badgeEl,
    diffStatsEl,
    trailingActionsEl,
    overlayEl,
    buttons,
    statusBadgeEl,
  };
}

function assertNoFadeAttrsOnHost(row: HTMLElement): void {
  expect(row.getAttribute('data-apogee-row-mask-host')).toBeNull();
  expect(row.getAttribute('data-apogee-row-has-hover-fade')).toBeNull();
  expect(row.getAttribute('data-apogee-row-has-shortcut')).toBeNull();
  expect(row.getAttribute('data-apogee-row-focus-within')).toBeNull();
}

function assertNoFadeAttrsOnTarget(el: HTMLElement): void {
  expect(el.getAttribute('data-apogee-row-title')).toBeNull();
  expect(el.style.getPropertyValue('--apogee-row-hover-fade-end')).toBe('');
  expect(el.style.getPropertyValue('--apogee-row-shortcut-fade-end')).toBe('');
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

function collectAllRowFadeCssProps(): Array<{ tag: string; prop: string; value: string }> {
  const found: Array<{ tag: string; prop: string; value: string }> = [];
  const all: Element[] = [document.documentElement, ...Array.from(document.querySelectorAll('*'))];
  for (const el of all) {
    if (!(el instanceof HTMLElement)) continue;
    for (const prop of ['--apogee-row-hover-fade-end', '--apogee-row-shortcut-fade-end']) {
      const value = el.style.getPropertyValue(prop);
      if (value) found.push({ tag: el.tagName, prop, value });
    }
  }
  return found;
}

async function flushMicrotasks(turns = 4): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

describe('theme-optics Review Changes hover mask & fade integration (adversarial black-box)', () => {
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

  describe('1. Empty vs populated Review Changes overlays & exact DOM attribute stamping', () => {
    it('stamps data-apogee-row-mask-clear="1" on empty agentEdits overlays (all variants & inert buttons) with ZERO fade attributes on row/filename/path', () => {
      const dom = mountBaseWorkbench();

      const emptyVariants = [
        buildReviewRow({ fileName: 'a.ts', overlay: 'inline-background', buttons: [] }),
        buildReviewRow({ fileName: 'b.ts', overlay: 'inline-background-image', buttons: [] }),
        buildReviewRow({ fileName: 'c.ts', overlay: 'tailwind-bg-gradient', buttons: [] }),
        buildReviewRow({ fileName: 'd.ts', overlay: 'tailwind-structural', buttons: [] }),
        buildReviewRow({
          fileName: 'inert.ts',
          overlay: 'inline-background',
          buttons: [
            { hidden: true, rect: { top: 4, left: 1300, width: 20, height: 20 } },
            { displayNone: true, rect: { top: 4, left: 1322, width: 20, height: 20 } },
            { owned: true, rect: { top: 4, left: 1344, width: 20, height: 20 } },
          ],
          rects: {
            fileName: { top: 4, left: 1260, width: 140, height: 20 },
            relPath: { top: 4, left: 1404, width: 120, height: 20 },
          },
        }),
      ];

      for (const r of emptyVariants) {
        dom.auxPaneSplit.appendChild(r.row);
      }

      const h = trackHarness();
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      for (const r of emptyVariants) {
        expect(r.overlayEl!.getAttribute('data-apogee-row-mask-clear')).toBe('1');
        expect(r.row.getAttribute('data-apogee-row-mask-clear')).toBeNull();
        expect(r.icon.getAttribute('data-apogee-row-mask-clear')).toBeNull();
        expect(r.fileNameEl.getAttribute('data-apogee-row-mask-clear')).toBeNull();
        expect(r.relPathEl!.getAttribute('data-apogee-row-mask-clear')).toBeNull();
        expect(r.statusBadgeEl.getAttribute('data-apogee-row-mask-clear')).toBeNull();
        for (const btn of r.buttons) {
          expect(btn.getAttribute('data-apogee-row-mask-clear')).toBeNull();
        }
        assertNoFadeAttrsOnHost(r.row);
        assertNoFadeAttrsOnTarget(r.fileNameEl);
        assertNoFadeAttrsOnTarget(r.relPathEl!);
      }
    });

    it('stamps exact fade widths for non-overlapping filename, narrow multi-overlap, root-level file, zero-overlap, and layoutless rows without marking buttons/icon/status as mask-clear', () => {
      const dom = mountBaseWorkbench();

      // 1. Standard workingDirectory row: filename does NOT overlap; flex-1 path DOES overlap
      const pathOnlyRow = buildReviewRow({
        fileName: 'theme.css',
        relPath: 'packages/plugins/theme-optics/src',
        buttons: [
          // Reversed DOM order: second button is further left (1440 < 1464)
          { label: 'Stage', rect: { top: 10, left: 1464, width: 20, height: 20 } },
          { label: 'Discard', rect: { top: 10, left: 1440, width: 20, height: 20 } },
        ],
        rects: {
          fileName: { top: 10, left: 1268, width: 80, height: 20 }, // right = 1348 <= 1440
          relPath: { top: 10, left: 1354, width: 136, height: 20 }, // right = 1490 -> ceil(50) + 2 = 52
          trailingActions: { top: 10, left: 1520, width: 16, height: 20 },
        },
      });

      // 2. Narrow panel multi-overlap: filename, path, badge, and diffStats ALL overlap
      const multiOverlapRow = buildReviewRow({
        fileName: 'long-component-name.tsx',
        relPath: 'packages/plugins/theme-optics/src',
        includeBadge: true,
        includeDiffStats: true,
        buttons: [{ label: 'Stage', rect: { top: 42, left: 1400, width: 20, height: 20 } }],
        rects: {
          fileName: { top: 42, left: 1268, width: 150, height: 20 }, // right = 1418 -> 20px
          relPath: { top: 42, left: 1420, width: 32, height: 20 }, // right = 1452 -> 54px
          badge: { top: 42, left: 1440, width: 24, height: 20 }, // right = 1464 -> 66px
          diffStats: { top: 42, left: 1460, width: 30, height: 20 }, // right = 1490 -> 92px
          trailingActions: { top: 42, left: 1520, width: 16, height: 20 },
        },
      });

      // 3. Root-level file: flex-1 collapsed 0x0, long filename overlaps
      const rootFileRow = buildReviewRow({
        fileName: 'package-lock-very-long-name.json',
        relPath: '',
        buttons: [{ label: 'Stage', rect: { top: 74, left: 1420, width: 20, height: 20 } }],
        rects: {
          fileName: { top: 74, left: 1268, width: 200, height: 20 }, // right = 1468 -> 50px
          relPath: { top: 74, left: 1468, width: 0, height: 0 },
          trailingActions: { top: 74, left: 1520, width: 16, height: 20 },
        },
      });

      // 4. Zero-overlap row: all measured text left of leftmost button
      const zeroOverlapRow = buildReviewRow({
        fileName: 'a.ts',
        relPath: 'src',
        buttons: [{ label: 'Stage', rect: { top: 106, left: 1460, width: 20, height: 20 } }],
        rects: {
          fileName: { top: 106, left: 1268, width: 40, height: 20 }, // right = 1308
          relPath: { top: 106, left: 1314, width: 40, height: 20 }, // right = 1354
          trailingActions: { top: 106, left: 1520, width: 16, height: 20 },
        },
      });

      // 5. Layoutless row (no mocked rects): 24px fallback on flex-1
      const layoutlessRow = buildReviewRow({
        fileName: 'layoutless.ts',
        relPath: 'packages/kernel/src',
        buttons: [{ label: 'Stage' }],
      });

      dom.auxPaneSplit.append(
        pathOnlyRow.row,
        multiOverlapRow.row,
        rootFileRow.row,
        zeroOverlapRow.row,
        layoutlessRow.row
      );

      const h = trackHarness();
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      // Verify overlay mask-clear isolation across all rows
      for (const r of [pathOnlyRow, multiOverlapRow, rootFileRow, zeroOverlapRow, layoutlessRow]) {
        expect(r.overlayEl!.getAttribute('data-apogee-row-mask-clear')).toBe('1');
        for (const btn of r.buttons) {
          expect(btn.getAttribute('data-apogee-row-mask-clear')).toBeNull();
        }
        expect(r.icon.getAttribute('data-apogee-row-mask-clear')).toBeNull();
        expect(r.fileNameEl.getAttribute('data-apogee-row-mask-clear')).toBeNull();
        expect(r.relPathEl!.getAttribute('data-apogee-row-mask-clear')).toBeNull();
        expect(r.statusBadgeEl.getAttribute('data-apogee-row-mask-clear')).toBeNull();
        expect(r.trailingActionsEl.getAttribute('data-apogee-row-title')).toBeNull();
        expect(r.statusBadgeEl.getAttribute('data-apogee-row-title')).toBeNull();
      }

      // 1. pathOnlyRow
      expect(pathOnlyRow.row.getAttribute('data-apogee-row-mask-host')).toBe('1');
      expect(pathOnlyRow.row.getAttribute('data-apogee-row-has-hover-fade')).toBe('1');
      expect(pathOnlyRow.row.getAttribute('data-apogee-row-focus-within')).toBe('1');
      expect(pathOnlyRow.row.getAttribute('data-apogee-row-has-shortcut')).toBeNull();
      assertNoFadeAttrsOnTarget(pathOnlyRow.fileNameEl);
      expect(pathOnlyRow.relPathEl!.getAttribute('data-apogee-row-title')).toBe('1');
      expect(pathOnlyRow.relPathEl!.style.getPropertyValue('--apogee-row-hover-fade-end')).toBe('52px');

      // 2. multiOverlapRow
      expect(multiOverlapRow.row.getAttribute('data-apogee-row-mask-host')).toBe('1');
      expect(multiOverlapRow.row.getAttribute('data-apogee-row-has-hover-fade')).toBe('1');
      expect(multiOverlapRow.row.getAttribute('data-apogee-row-focus-within')).toBe('1');
      expect(multiOverlapRow.fileNameEl.getAttribute('data-apogee-row-title')).toBe('1');
      expect(multiOverlapRow.fileNameEl.style.getPropertyValue('--apogee-row-hover-fade-end')).toBe('20px');
      expect(multiOverlapRow.relPathEl!.getAttribute('data-apogee-row-title')).toBe('1');
      expect(multiOverlapRow.relPathEl!.style.getPropertyValue('--apogee-row-hover-fade-end')).toBe('54px');
      expect(multiOverlapRow.badgeEl!.getAttribute('data-apogee-row-title')).toBe('1');
      expect(multiOverlapRow.badgeEl!.style.getPropertyValue('--apogee-row-hover-fade-end')).toBe('66px');
      expect(multiOverlapRow.diffStatsEl!.getAttribute('data-apogee-row-title')).toBe('1');
      expect(multiOverlapRow.diffStatsEl!.style.getPropertyValue('--apogee-row-hover-fade-end')).toBe('92px');

      // 3. rootFileRow
      expect(rootFileRow.row.getAttribute('data-apogee-row-mask-host')).toBe('1');
      expect(rootFileRow.row.getAttribute('data-apogee-row-has-hover-fade')).toBe('1');
      expect(rootFileRow.row.getAttribute('data-apogee-row-focus-within')).toBe('1');
      expect(rootFileRow.fileNameEl.getAttribute('data-apogee-row-title')).toBe('1');
      expect(rootFileRow.fileNameEl.style.getPropertyValue('--apogee-row-hover-fade-end')).toBe('50px');
      assertNoFadeAttrsOnTarget(rootFileRow.relPathEl!);

      // 4. zeroOverlapRow
      assertNoFadeAttrsOnHost(zeroOverlapRow.row);
      assertNoFadeAttrsOnTarget(zeroOverlapRow.fileNameEl);
      assertNoFadeAttrsOnTarget(zeroOverlapRow.relPathEl!);

      // 5. layoutlessRow
      expect(layoutlessRow.row.getAttribute('data-apogee-row-mask-host')).toBe('1');
      expect(layoutlessRow.row.getAttribute('data-apogee-row-has-hover-fade')).toBe('1');
      expect(layoutlessRow.row.getAttribute('data-apogee-row-focus-within')).toBe('1');
      assertNoFadeAttrsOnTarget(layoutlessRow.fileNameEl);
      expect(layoutlessRow.relPathEl!.getAttribute('data-apogee-row-title')).toBe('1');
      expect(layoutlessRow.relPathEl!.style.getPropertyValue('--apogee-row-hover-fade-end')).toBe('24px');
    });
  });

  describe('2. Isolation, sidebar/history non-regression & multi-descriptor monotonic OR', () => {
    it('excludes plain Overview rows, [data-apogee-owned="1"] decoys, and active [data-browser-hole] rows (while still working when document.body has data-has-browser-hole="true"), and NEVER sets data-apogee-row-focus-within on sidebar/history rows', () => {
      document.body.setAttribute('data-has-browser-hole', 'true');
      const dom = mountBaseWorkbench();

      // Plain Overview changed-file-row (no overlay)
      const plainOverview = buildReviewRow({
        fileName: 'overview.ts',
        overlay: 'none',
        rects: {
          fileName: { top: 20, left: 320, width: 120, height: 20 },
          relPath: { top: 20, left: 446, width: 140, height: 20 },
        },
      });
      dom.mainBody.appendChild(plainOverview.row);

      // Owned decoy row
      const ownedDecoy = buildReviewRow({
        fileName: 'owned.ts',
        buttons: [{ rect: { top: 60, left: 460, width: 20, height: 20 } }],
        rects: {
          fileName: { top: 60, left: 320, width: 180, height: 20 },
        },
      });
      ownedDecoy.row.setAttribute('data-apogee-owned', '1');
      dom.mainBody.appendChild(ownedDecoy.row);

      // Active browser-hole ancestor rows ([data-browser-hole="true"] and boolean [data-browser-hole=""])
      const activeHoleBox = document.createElement('div');
      activeHoleBox.setAttribute('data-browser-hole', 'true');
      const activeHoleRow = buildReviewRow({
        fileName: 'active-hole.ts',
        buttons: [{ rect: { top: 80, left: 460, width: 20, height: 20 } }],
        rects: {
          fileName: { top: 80, left: 320, width: 180, height: 20 },
        },
      });
      activeHoleBox.appendChild(activeHoleRow.row);
      dom.mainBody.appendChild(activeHoleBox);

      const bareHoleBox = document.createElement('div');
      bareHoleBox.setAttribute('data-browser-hole', '');
      const bareHoleRow = buildReviewRow({
        fileName: 'bare-hole.ts',
        buttons: [{ rect: { top: 100, left: 460, width: 20, height: 20 } }],
        rects: {
          fileName: { top: 100, left: 320, width: 180, height: 20 },
        },
      });
      bareHoleBox.appendChild(bareHoleRow.row);
      dom.mainBody.appendChild(bareHoleBox);

      // Existing sidebar conversation row
      const sidebarRow = document.createElement('div');
      sidebarRow.setAttribute('data-testid', 'conversation-row-sidebar');
      const sidebarTitle = document.createElement('div');
      sidebarTitle.className = 'grow min-w-0';
      sidebarTitle.textContent = 'Sidebar Chat';
      const sidebarActions = document.createElement('div');
      sidebarActions.className = 'agy-row-actions';
      const sidebarBtn = document.createElement('button');
      sidebarBtn.textContent = 'Archive';
      sidebarActions.appendChild(sidebarBtn);
      const shortcutBadge = document.createElement('div');
      shortcutBadge.className = 'agy-row-shortcut-badge';
      const kbd = document.createElement('kbd');
      kbd.textContent = 'Ctrl+1';
      shortcutBadge.appendChild(kbd);
      sidebarRow.append(sidebarTitle, sidebarActions, shortcutBadge);
      mockRect(sidebarTitle, { top: 20, left: 16, width: 220, height: 20 });
      mockRect(sidebarBtn, { top: 20, left: 200, width: 20, height: 20 });
      mockRect(kbd, { top: 20, left: 215, width: 16, height: 20 });
      dom.sidebarNav.appendChild(sidebarRow);

      // Existing history conversation row
      const historyRow = document.createElement('div');
      historyRow.setAttribute('data-testid', 'conversation-row-history');
      const historyTitle = document.createElement('div');
      historyTitle.className = 'truncate';
      historyTitle.textContent = 'History Chat';
      const historyActions = document.createElement('div');
      historyActions.className = 'agy-row-actions';
      const historyBtn = document.createElement('button');
      historyBtn.textContent = 'Delete';
      historyActions.appendChild(historyBtn);
      historyRow.append(historyTitle, historyActions);
      mockRect(historyTitle, { top: 52, left: 16, width: 220, height: 20 });
      mockRect(historyBtn, { top: 52, left: 200, width: 20, height: 20 });
      dom.sidebarNav.appendChild(historyRow);

      // Real Review Changes row alongside them
      const reviewRow = buildReviewRow({
        fileName: 'review.ts',
        buttons: [{ rect: { top: 20, left: 1440, width: 20, height: 20 } }],
        rects: {
          fileName: { top: 20, left: 1268, width: 80, height: 20 },
          relPath: { top: 20, left: 1354, width: 120, height: 20 }, // right = 1474 -> 36px
        },
      });
      dom.auxPaneSplit.appendChild(reviewRow.row);

      const h = trackHarness();
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      // Plain Overview, owned decoy, and browser-hole rows remain untouched
      assertNoFadeAttrsOnHost(plainOverview.row);
      assertNoFadeAttrsOnTarget(plainOverview.fileNameEl);
      assertNoFadeAttrsOnTarget(plainOverview.relPathEl!);

      expect(ownedDecoy.overlayEl!.getAttribute('data-apogee-row-mask-clear')).toBeNull();
      assertNoFadeAttrsOnHost(ownedDecoy.row);
      assertNoFadeAttrsOnTarget(ownedDecoy.fileNameEl);

      expect(activeHoleRow.overlayEl!.getAttribute('data-apogee-row-mask-clear')).toBeNull();
      assertNoFadeAttrsOnHost(activeHoleRow.row);
      assertNoFadeAttrsOnTarget(activeHoleRow.fileNameEl);

      expect(bareHoleRow.overlayEl!.getAttribute('data-apogee-row-mask-clear')).toBeNull();
      assertNoFadeAttrsOnHost(bareHoleRow.row);
      assertNoFadeAttrsOnTarget(bareHoleRow.fileNameEl);

      // Existing sidebar & history rows MUST NOT receive data-apogee-row-focus-within
      expect(sidebarRow.getAttribute('data-apogee-row-mask-host')).toBe('1');
      expect(sidebarRow.getAttribute('data-apogee-row-has-hover-fade')).toBe('1');
      expect(sidebarRow.getAttribute('data-apogee-row-has-shortcut')).toBe('1');
      expect(sidebarRow.getAttribute('data-apogee-row-focus-within')).toBeNull();

      expect(historyRow.getAttribute('data-apogee-row-mask-host')).toBe('1');
      expect(historyRow.getAttribute('data-apogee-row-has-hover-fade')).toBe('1');
      expect(historyRow.getAttribute('data-apogee-row-focus-within')).toBeNull();

      // Review Changes row DOES receive data-apogee-row-focus-within="1" even when body has data-has-browser-hole="true"
      expect(reviewRow.overlayEl!.getAttribute('data-apogee-row-mask-clear')).toBe('1');
      expect(reviewRow.row.getAttribute('data-apogee-row-mask-host')).toBe('1');
      expect(reviewRow.row.getAttribute('data-apogee-row-has-hover-fade')).toBe('1');
      expect(reviewRow.row.getAttribute('data-apogee-row-focus-within')).toBe('1');
      document.body.removeAttribute('data-has-browser-hole');
    });

    it('preserves monotonic OR on host flags when multiple descriptors target the same row (non-clobbering 30px + 0px and shortcut + hover)', () => {
      const dom = mountBaseWorkbench();

      const sharedRow1 = document.createElement('div');
      const targetA = document.createElement('span');
      const targetB = document.createElement('span');
      sharedRow1.append(targetA, targetB);

      const sharedRow2 = document.createElement('div');
      const targetC = document.createElement('span');
      const targetD = document.createElement('span');
      sharedRow2.append(targetC, targetD);

      dom.auxPaneSplit.append(sharedRow1, sharedRow2);

      const h = trackHarness();
      let currentDescriptors: SidebarRowFadeDescriptor[] = [
        // Row 1: first descriptor activates hover fade + focus-within; second has 0 / false -> MUST NOT clobber!
        {
          row: sharedRow1,
          titleEl: targetA,
          hoverFadeEndPx: 30,
          hasShortcut: false,
          shortcutFadeEndPx: 0,
          fadeOnFocusWithin: true,
        },
        {
          row: sharedRow1,
          titleEl: targetB,
          hoverFadeEndPx: 0,
          hasShortcut: false,
          shortcutFadeEndPx: 0,
          fadeOnFocusWithin: false,
        },
        // Row 2: first descriptor activates shortcut only; second activates hover only -> BOTH must remain active!
        {
          row: sharedRow2,
          titleEl: targetC,
          hoverFadeEndPx: 0,
          hasShortcut: true,
          shortcutFadeEndPx: 18,
          fadeOnFocusWithin: false,
        },
        {
          row: sharedRow2,
          titleEl: targetD,
          hoverFadeEndPx: 26,
          hasShortcut: false,
          shortcutFadeEndPx: 0,
          fadeOnFocusWithin: true,
        },
      ];
      vi.spyOn(h.host, 'collectSidebarRowFades').mockImplementation(() => currentDescriptors);

      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      // Row 1 monotonic OR assertions
      expect(sharedRow1.getAttribute('data-apogee-row-mask-host')).toBe('1');
      expect(sharedRow1.getAttribute('data-apogee-row-has-hover-fade')).toBe('1');
      expect(sharedRow1.getAttribute('data-apogee-row-focus-within')).toBe('1');
      expect(sharedRow1.getAttribute('data-apogee-row-has-shortcut')).toBeNull();
      expect(targetA.getAttribute('data-apogee-row-title')).toBe('1');
      expect(targetA.style.getPropertyValue('--apogee-row-hover-fade-end')).toBe('30px');
      expect(targetB.getAttribute('data-apogee-row-title')).toBe('1');
      expect(targetB.style.getPropertyValue('--apogee-row-hover-fade-end')).toBe('0px');

      // Row 2 monotonic OR assertions
      expect(sharedRow2.getAttribute('data-apogee-row-mask-host')).toBe('1');
      expect(sharedRow2.getAttribute('data-apogee-row-has-hover-fade')).toBe('1');
      expect(sharedRow2.getAttribute('data-apogee-row-has-shortcut')).toBe('1');
      expect(sharedRow2.getAttribute('data-apogee-row-focus-within')).toBe('1');
      expect(targetC.style.getPropertyValue('--apogee-row-shortcut-fade-end')).toBe('18px');
      expect(targetD.style.getPropertyValue('--apogee-row-hover-fade-end')).toBe('26px');

      // Next sync: drop targetA from row 1 -> targetA's stale attr/custom prop MUST be cleaned, and row 1 drops hover-fade & focus-within!
      currentDescriptors = [
        {
          row: sharedRow1,
          titleEl: targetB,
          hoverFadeEndPx: 0,
          hasShortcut: false,
          shortcutFadeEndPx: 0,
          fadeOnFocusWithin: false,
        },
      ];
      window.dispatchEvent(new Event('resize'));
      raf!.flushAll();

      expect(sharedRow1.getAttribute('data-apogee-row-has-hover-fade')).toBeNull();
      expect(sharedRow1.getAttribute('data-apogee-row-focus-within')).toBeNull();
      assertNoFadeAttrsOnTarget(targetA);
      assertNoFadeAttrsOnHost(sharedRow2);
      assertNoFadeAttrsOnTarget(targetC);
      assertNoFadeAttrsOnTarget(targetD);
    });
  });

  describe('3. Dynamic lifecycle, workingDirectory -> agentEdits transitions & zero-residue teardown', () => {
    it('dynamically syncs rows mounted into .agy-sheet and [data-testid="aux-pane-split"], strips fades on workingDirectory -> agentEdits while keeping mask-clear, and cleans up completely on stage disable and abort', async () => {
      const dom = mountBaseWorkbench();

      const activeCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } });
      const h = trackHarness({ config: activeCfg });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      // 1. Dynamically mount a populated row inside .agy-sheet
      const sheetRow = buildReviewRow({
        fileName: 'sheet-file.ts',
        relPath: 'packages/kernel/src',
        buttons: [
          { label: 'Discard', rect: { top: 100, left: 1120, width: 20, height: 20 } },
          { label: 'Stage', rect: { top: 100, left: 1144, width: 20, height: 20 } },
        ],
        rects: {
          fileName: { top: 100, left: 320, width: 90, height: 20 }, // right = 410 <= 1120
          relPath: { top: 100, left: 416, width: 740, height: 20 }, // right = 1156 -> 38px
          trailingActions: { top: 100, left: 1180, width: 16, height: 20 },
        },
      });
      dom.sheet.appendChild(sheetRow.row);

      // 2. Dynamically mount a populated workingDirectory row (2 buttons, both filename & path overlap) inside [data-testid="aux-pane-split"]
      const auxRow = buildReviewRow({
        fileName: 'aux-working-dir.ts',
        relPath: 'packages/plugins/theme-optics/src',
        buttons: [
          { label: 'Revert', rect: { top: 60, left: 1410, width: 20, height: 20 } },
          { label: 'Stage', rect: { top: 60, left: 1434, width: 20, height: 20 } },
        ],
        rects: {
          fileName: { top: 60, left: 1268, width: 162, height: 20 }, // right = 1430 -> 22px
          relPath: { top: 60, left: 1432, width: 58, height: 20 }, // right = 1490 -> 82px
          trailingActions: { top: 60, left: 1520, width: 16, height: 20 },
        },
      });
      dom.auxPaneSplit.appendChild(auxRow.row);

      await flushMicrotasks();
      raf!.flushAll();

      // Both dynamic mounts synced automatically
      expect(sheetRow.overlayEl!.getAttribute('data-apogee-row-mask-clear')).toBe('1');
      expect(sheetRow.row.getAttribute('data-apogee-row-mask-host')).toBe('1');
      expect(sheetRow.row.getAttribute('data-apogee-row-has-hover-fade')).toBe('1');
      expect(sheetRow.row.getAttribute('data-apogee-row-focus-within')).toBe('1');
      assertNoFadeAttrsOnTarget(sheetRow.fileNameEl);
      expect(sheetRow.relPathEl!.getAttribute('data-apogee-row-title')).toBe('1');
      expect(sheetRow.relPathEl!.style.getPropertyValue('--apogee-row-hover-fade-end')).toBe('38px');

      expect(auxRow.overlayEl!.getAttribute('data-apogee-row-mask-clear')).toBe('1');
      expect(auxRow.row.getAttribute('data-apogee-row-mask-host')).toBe('1');
      expect(auxRow.row.getAttribute('data-apogee-row-has-hover-fade')).toBe('1');
      expect(auxRow.row.getAttribute('data-apogee-row-focus-within')).toBe('1');
      expect(auxRow.fileNameEl.getAttribute('data-apogee-row-title')).toBe('1');
      expect(auxRow.fileNameEl.style.getPropertyValue('--apogee-row-hover-fade-end')).toBe('22px');
      expect(auxRow.relPathEl!.getAttribute('data-apogee-row-title')).toBe('1');
      expect(auxRow.relPathEl!.style.getPropertyValue('--apogee-row-hover-fade-end')).toBe('82px');

      // 3. Switch auxRow dynamically from workingDirectory (2 buttons) -> agentEdits (remove all buttons from overlay)
      for (const btn of auxRow.buttons) {
        btn.remove();
      }
      await flushMicrotasks();
      raf!.flushAll();

      // Empty overlay MUST KEEP data-apogee-row-mask-clear="1"
      expect(auxRow.overlayEl!.getAttribute('data-apogee-row-mask-clear')).toBe('1');
      // All fade attributes & custom properties MUST be stripped cleanly
      assertNoFadeAttrsOnHost(auxRow.row);
      assertNoFadeAttrsOnTarget(auxRow.fileNameEl);
      assertNoFadeAttrsOnTarget(auxRow.relPathEl!);

      // sheetRow remains unaffected
      expect(sheetRow.row.getAttribute('data-apogee-row-mask-host')).toBe('1');
      expect(sheetRow.relPathEl!.style.getPropertyValue('--apogee-row-hover-fade-end')).toBe('38px');

      // 4. Switch auxRow back to staged (re-insert 1 button) -> fades restore cleanly
      const stagedBtn = document.createElement('button');
      stagedBtn.setAttribute('data-testid', 'vcs-file-action');
      stagedBtn.textContent = 'Unstage';
      mockRect(stagedBtn, { top: 60, left: 1450, width: 20, height: 20 });
      auxRow.overlayEl!.appendChild(stagedBtn);
      await flushMicrotasks();
      raf!.flushAll();

      expect(auxRow.overlayEl!.getAttribute('data-apogee-row-mask-clear')).toBe('1');
      expect(auxRow.row.getAttribute('data-apogee-row-mask-host')).toBe('1');
      expect(auxRow.row.getAttribute('data-apogee-row-has-hover-fade')).toBe('1');
      expect(auxRow.row.getAttribute('data-apogee-row-focus-within')).toBe('1');
      // Filename right = 1430 <= 1450 -> stays untouched; relPath right = 1490 -> 42px
      assertNoFadeAttrsOnTarget(auxRow.fileNameEl);
      expect(auxRow.relPathEl!.getAttribute('data-apogee-row-title')).toBe('1');
      expect(auxRow.relPathEl!.style.getPropertyValue('--apogee-row-hover-fade-end')).toBe('42px');

      // 5. Disable stage (wallpaper.source = { kind: 'none' }) -> ZERO residual attrs/props
      const disabledCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } });
      h.setConfig(disabledCfg);
      themeOpticsPlugin.onConfig?.(disabledCfg);
      raf!.flushAll();

      for (const r of [sheetRow, auxRow]) {
        expect(r.overlayEl!.getAttribute('data-apogee-row-mask-clear')).toBeNull();
        assertNoFadeAttrsOnHost(r.row);
        assertNoFadeAttrsOnTarget(r.fileNameEl);
        assertNoFadeAttrsOnTarget(r.relPathEl!);
      }
      expect(collectAllRowFadeCssProps()).toEqual([]);

      // 6. Re-enable stage -> stamps restored cleanly
      h.setConfig(activeCfg);
      themeOpticsPlugin.onConfig?.(activeCfg);
      raf!.flushAll();

      expect(sheetRow.overlayEl!.getAttribute('data-apogee-row-mask-clear')).toBe('1');
      expect(sheetRow.row.getAttribute('data-apogee-row-focus-within')).toBe('1');
      expect(sheetRow.relPathEl!.style.getPropertyValue('--apogee-row-hover-fade-end')).toBe('38px');
      expect(auxRow.overlayEl!.getAttribute('data-apogee-row-mask-clear')).toBe('1');
      expect(auxRow.row.getAttribute('data-apogee-row-focus-within')).toBe('1');
      expect(auxRow.relPathEl!.style.getPropertyValue('--apogee-row-hover-fade-end')).toBe('42px');

      // 7. Abort plugin (ac.abort()) -> ZERO residual attributes or custom properties anywhere
      ac.abort();

      expect(collectAllApogeeAttributes()).toEqual([]);
      expect(collectAllRowFadeCssProps()).toEqual([]);
      for (const r of [sheetRow, auxRow]) {
        expect(r.overlayEl!.getAttribute('data-apogee-row-mask-clear')).toBeNull();
        assertNoFadeAttrsOnHost(r.row);
        assertNoFadeAttrsOnTarget(r.fileNameEl);
        assertNoFadeAttrsOnTarget(r.relPathEl!);
      }

      // Post-abort DOM mutations & rAF/resize MUST NOT write any attributes or CSS custom properties
      const postAbortRow = buildReviewRow({
        fileName: 'post-abort.ts',
        buttons: [{ rect: { top: 200, left: 1400, width: 20, height: 20 } }],
        rects: {
          fileName: { top: 200, left: 1268, width: 200, height: 20 },
        },
      });
      dom.auxPaneSplit.appendChild(postAbortRow.row);
      await flushMicrotasks();
      window.dispatchEvent(new Event('resize'));
      raf!.flushAll();

      expect(collectAllApogeeAttributes()).toEqual([]);
      expect(collectAllRowFadeCssProps()).toEqual([]);
    });

    it('stays silent when initially mounted with wallpaper.source="none", updates cleanly on resize widening (stripping stale filename fade), and remains idempotent across theme switches', () => {
      const dom = mountBaseWorkbench();

      const row = buildReviewRow({
        fileName: 'resize-test.ts',
        relPath: 'packages/plugins/theme-optics/src',
        buttons: [{ label: 'Stage', rect: { top: 20, left: 1380, width: 20, height: 20 } }],
        rects: {
          // Narrow panel: both filename (right = 1410) & path (right = 1460) overlap button (left = 1380)
          fileName: { top: 20, left: 1268, width: 142, height: 20 }, // 32px
          relPath: { top: 20, left: 1412, width: 48, height: 20 }, // 82px
          trailingActions: { top: 20, left: 1520, width: 16, height: 20 },
        },
      });
      dom.auxPaneSplit.appendChild(row.row);

      // 1. Mount initially with stage disabled -> ZERO review row stamps!
      const noneCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } });
      const h = trackHarness({ config: noneCfg });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      expect(row.overlayEl!.getAttribute('data-apogee-row-mask-clear')).toBeNull();
      assertNoFadeAttrsOnHost(row.row);
      assertNoFadeAttrsOnTarget(row.fileNameEl);
      assertNoFadeAttrsOnTarget(row.relPathEl!);

      // 2. Enable stage -> both targets receive exact fade widths
      const activeCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } });
      h.setConfig(activeCfg);
      themeOpticsPlugin.onConfig?.(activeCfg);
      raf!.flushAll();

      expect(row.overlayEl!.getAttribute('data-apogee-row-mask-clear')).toBe('1');
      expect(row.fileNameEl.getAttribute('data-apogee-row-title')).toBe('1');
      expect(row.fileNameEl.style.getPropertyValue('--apogee-row-hover-fade-end')).toBe('32px');
      expect(row.relPathEl!.getAttribute('data-apogee-row-title')).toBe('1');
      expect(row.relPathEl!.style.getPropertyValue('--apogee-row-hover-fade-end')).toBe('82px');

      // 3. Widen panel on resize so button moves right (left = 1440): filename no longer overlaps!
      mockRect(row.buttons[0], { top: 20, left: 1440, width: 20, height: 20 });
      mockRect(row.relPathEl!, { top: 20, left: 1412, width: 70, height: 20 }); // right = 1482 -> 44px
      window.dispatchEvent(new Event('resize'));
      raf!.flushAll();

      assertNoFadeAttrsOnTarget(row.fileNameEl);
      expect(row.relPathEl!.getAttribute('data-apogee-row-title')).toBe('1');
      expect(row.relPathEl!.style.getPropertyValue('--apogee-row-hover-fade-end')).toBe('44px');
      expect(row.row.getAttribute('data-apogee-row-focus-within')).toBe('1');

      // 4. Repeated config switches remain idempotent with zero drift
      for (const preset of ['aurora', 'cobalt', 'prism'] as const) {
        const next = makeDefaultConfig({
          theme: { colorScheme: { mode: 'preset', preset } },
          wallpaper: { source: { kind: 'aurora-ripple' } },
        });
        h.setConfig(next);
        themeOpticsPlugin.onConfig?.(next);
        raf!.flushAll();
        expect(row.overlayEl!.getAttribute('data-apogee-row-mask-clear')).toBe('1');
        expect(row.row.getAttribute('data-apogee-row-focus-within')).toBe('1');
        expect(row.relPathEl!.style.getPropertyValue('--apogee-row-hover-fade-end')).toBe('44px');
        assertNoFadeAttrsOnTarget(row.fileNameEl);
      }
    });
  });

  describe('4. CSS invariants in theme.css (both raw & LightningCSS-minified)', () => {
    it('enforces forbidden-pattern boundaries, [data-apogee-row-mask-clear="1"] inline-gradient overrides, and hover + focus-within mask-image fade rules', () => {
      const rawNoComments = stripCssComments(REAL_THEME_CSS);
      const { code } = lightningTransform({
        filename: 'theme.css',
        code: Buffer.from(REAL_THEME_CSS, 'utf8'),
        minify: true,
      });
      const minified = Buffer.from(code).toString('utf8');

      // 1. Hard boundaries on BOTH raw & LightningCSS-minified CSS
      for (const css of [rawNoComments, minified]) {
        expect(css.length).toBeGreaterThan(500);
        expect(css).not.toMatch(/data-testid\s*=/i);
        expect(css).not.toMatch(/(?:^|[^\w-])\.agy-/);
        expect(css).not.toMatch(/@keyframes\b/i);
        expect(css).not.toMatch(/@property\b/i);
        expect(css).not.toMatch(/border-radius\s*:/i);
        expect(css).not.toMatch(/backdrop-filter\s*:\s*blur\(/i);
      }

      // 2. [data-apogee-row-mask-clear='1'] rule in RAW CSS must declare all 3 !important background clears
      const rawRules = extractCssLeafRules(rawNoComments);
      const rawMaskClearRules = rawRules.filter((r) =>
        /\[data-apogee-row-mask-clear\s*=\s*['"]?1['"]?\]/.test(r.selector)
      );
      expect(rawMaskClearRules.length).toBeGreaterThanOrEqual(1);
      const rawMaskClearBodies = rawMaskClearRules.map((r) => r.body).join(';');
      expect(rawMaskClearBodies).toMatch(/(?:^|[;\s])background\s*:\s*transparent\s*!important/i);
      expect(rawMaskClearBodies).toMatch(
        /(?:^|[;\s])background-color\s*:\s*transparent\s*!important/i
      );
      expect(rawMaskClearBodies).toMatch(/(?:^|[;\s])background-image\s*:\s*none\s*!important/i);

      // Verify compiled LightningCSS preserves [data-apogee-row-mask-clear=1] with !important background override
      const minRules = extractCssLeafRules(minified);
      const minMaskClearRules = minRules.filter((r) =>
        /\[data-apogee-row-mask-clear\s*=\s*['"]?1['"]?\]/.test(r.selector)
      );
      expect(minMaskClearRules.length).toBeGreaterThanOrEqual(1);
      const minMaskClearBodies = minMaskClearRules.map((r) => r.body).join(';');
      expect(minMaskClearBodies).toMatch(
        /background\s*:\s*(?:transparent|none|0\s+0)\s*!important/i
      );

      // 3. Hover fade rule in BOTH raw and minified CSS must cover:
      //    - :is(:hover, :focus-visible, :has(:focus-visible))
      //    - [data-apogee-row-focus-within='1']:focus-within
      //    with mask-image referencing --apogee-row-hover-fade-end
      for (const rules of [rawRules, minRules]) {
        const hoverFadeRules = rules.filter(
          (r) =>
            /mask-image\s*:[^;]*var\(\s*--apogee-row-hover-fade-end/.test(r.body) &&
            /\[data-apogee-row-title\s*=\s*['"]?1['"]?\]/.test(r.selector)
        );
        expect(hoverFadeRules.length).toBeGreaterThanOrEqual(1);

        const combinedSelector = hoverFadeRules.map((r) => r.selector).join(', ');
        expect(combinedSelector).toMatch(
          /:is\(\s*:hover\s*,\s*:focus-visible\s*,\s*:has\(\s*:focus-visible\s*\)\s*\)/
        );
        expect(combinedSelector).toMatch(
          /\[data-apogee-row-focus-within\s*=\s*['"]?1['"]?\]:focus-within/
        );
        // Ensure :focus-within is gated by [data-apogee-row-focus-within='1'] so plain sidebar rows do not fade on focus-within
        expect(combinedSelector).not.toMatch(
          /\[data-apogee-row-has-hover-fade\s*=\s*['"]?1['"]?\]:focus-within(?!\[)/
        );
      }
    });
  });
});
