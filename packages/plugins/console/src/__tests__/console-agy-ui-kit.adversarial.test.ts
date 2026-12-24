import fs from 'node:fs';
import path from 'node:path';
import { transform as lightningTransform } from 'lightningcss';
import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SUPPORTED_HOST_LOCALES,
  DomEventHub,
  HOST_LOCALE_API,
  HostAdapter,
  HostLifecycleStream,
  LocalFontLoader,
  PerfGovernor,
  type ApogeeUiLocale,
  type HostLocaleState,
  type PluginContext,
  type RpcClient,
} from '@apogee/kernel';
import type {
  AdaptivePalette,
  ApogeeConfig,
  ApogeeConfigPatch,
  DaemonCapabilities,
  FontSyncState,
  MotionTier,
  WallpaperSource,
  WallpaperStatus,
} from '@apogee/protocol';
import {
  clearSoftGlassModuleCaches,
  getSharedSoftGlassRefCount,
  releaseSharedSoftGlassEngine,
} from '@apogee/soft-glass';
import { RangeRow, computeRangeFillPercent } from '@apogee/ui-kit';
import consolePlugin from '../index';
import { getConsoleMessages } from '../i18n';

const CONSOLE_HOST_ID = 'apogee-console-host';

const TOKENS_CSS_PATH = path.resolve(
  import.meta.dirname,
  '../../../../ui-kit/src/tokens.css'
);
const CONSOLE_CSS_PATH = path.resolve(import.meta.dirname, '../console.css');

function makeConfig(overrides?: {
  source?: WallpaperSource;
  readabilityVeil?: number;
  glassVeilRelief?: number;
  masterIntensity?: number;
  motion?: MotionTier;
  i18nEnabled?: boolean;
  i18nLocale?: string;
  localizeSwarm?: boolean;
  colorMode?: 'preset' | 'follow-host' | 'follow-background';
}): ApogeeConfig {
  return {
    schemaVersion: 4,
    theme: {
      colorScheme: {
        mode: overrides?.colorMode ?? 'preset',
        preset: 'prism',
      },
      motion: overrides?.motion ?? 'precision',
      smoothCaret: true,
      streamingInkFade: true,
    },
    softGlass: {
      masterIntensity: overrides?.masterIntensity ?? 1.65,
      pureWhiteLight: false,
    },
    typography: {
      preferVfCjk: true,
      useLocalFonts: false,
      monoFamily: 'Maple Mono',
    },
    wallpaper: {
      source: overrides?.source ?? { kind: 'static-image', path: 'C:\\Walls\\hero.avif' },
      readabilityVeil: overrides?.readabilityVeil ?? 0.65,
      glassVeilRelief: overrides?.glassVeilRelief ?? 0.25,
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
        staticImagePath: 'C:\\Walls\\hero.avif',
        videoLoopPath: 'D:\\Clips\\loop.mp4',
        weWorkshopId: '2918341201',
        weBakedVideoPath: 'D:\\WE\\baked.mp4',
        weSceneTitle: 'Alpine',
      },
    },
    mascot: {
      enabled: false,
      variant: 'deepy',
      stackable: true,
      pauseOnStreaming: true,
    },
    i18n: {
      enabled: overrides?.i18nEnabled ?? true,
      locale: overrides?.i18nLocale ?? 'auto',
      localizeSwarm: overrides?.localizeSwarm ?? true,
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

function makeHostLocale(
  uiLocale: ApogeeUiLocale = 'en',
  opts?: { officialEnabled?: boolean; effectiveLocale?: string }
): HostLocaleState {
  const effectiveLocale = opts?.effectiveLocale ?? uiLocale;
  const officialEnabled = opts?.officialEnabled ?? false;
  return {
    effectiveLocale,
    uiLocale,
    officialEnabled,
    mode: officialEnabled ? 'official-bridge' : 'official-bridge',
    supportedLocales: DEFAULT_SUPPORTED_HOST_LOCALES,
  };
}

function installManualRaf() {
  const origRaf = globalThis.requestAnimationFrame;
  const origCaf = globalThis.cancelAnimationFrame;
  let nextId = 1;
  const callbacks = new Map<number, FrameRequestCallback>();

  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    const id = nextId++;
    callbacks.set(id, cb);
    return id;
  }) as typeof requestAnimationFrame;

  globalThis.cancelAnimationFrame = ((id: number) => {
    callbacks.delete(id);
  }) as typeof cancelAnimationFrame;

  return {
    flushAll(maxSteps = 8) {
      for (let i = 0; i < maxSteps && callbacks.size > 0; i += 1) {
        const batch = Array.from(callbacks.entries());
        callbacks.clear();
        for (const [, cb] of batch) cb(performance.now());
      }
    },
    restore() {
      callbacks.clear();
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCaf;
    },
  };
}

function createHarness(
  initialConfig: ApogeeConfig,
  opts?: {
    hostLocale?: HostLocaleState;
    capabilities?: DaemonCapabilities;
    fontSyncState?: FontSyncState | null;
    wallpaperStatus?: WallpaperStatus;
    adaptivePalette?: AdaptivePalette | null;
    autoApplyPatch?: boolean;
  }
) {
  let config = initialConfig;
  let localeState = opts?.hostLocale ?? makeHostLocale('en', { officialEnabled: false });
  let capabilities: DaemonCapabilities = opts?.capabilities ?? {
    platform: 'windows',
    wallpaperWorkerAvailable: true,
    weWorkshopSupported: false,
    weLiveCaptureSupported: false,
    pureRustDiff: true,
    subpanelAttachSupported: true,
    recommendedFonts: [],
  };
  let fontSyncState: FontSyncState | null = opts?.fontSyncState ?? null;
  let wallpaperStatus: WallpaperStatus = opts?.wallpaperStatus ?? {
    workerRunning: false,
    paused: true,
    activeFps: 0,
    mediaUrl: null,
    backend: 'off',
    lastError: null,
  };
  let adaptivePalette: AdaptivePalette | null = opts?.adaptivePalette ?? null;

  const stateListeners = new Set<() => void>();
  const fontSyncListeners = new Set<(st: FontSyncState) => void>();
  const host = new HostAdapter(document);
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

  const emitStateChange = () => {
    for (const fn of Array.from(stateListeners)) fn();
  };

  const patchConfig = vi.fn<(patch: ApogeeConfigPatch) => void>((patch) => {
    if (!opts?.autoApplyPatch) return;
    config = {
      ...config,
      ...(patch.theme ? { theme: patch.theme } : {}),
      ...(patch.softGlass ? { softGlass: patch.softGlass } : {}),
      ...(patch.typography ? { typography: patch.typography } : {}),
      ...(patch.wallpaper ? { wallpaper: patch.wallpaper } : {}),
      ...(patch.mascot ? { mascot: patch.mascot } : {}),
      ...(patch.i18n ? { i18n: patch.i18n } : {}),
      ...(patch.telemetry ? { telemetry: patch.telemetry } : {}),
      ...(patch.workbench ? { workbench: patch.workbench } : {}),
    };
    emitStateChange();
  });

  const ctx: PluginContext = {
    host,
    domHub,
    lifecycle,
    fontLoader,
    perf,
    rpc,
    surfaceRole: 'primary',
    locale: HOST_LOCALE_API,
    getConfig: () => config,
    patchConfig,
    getCapabilities: () => capabilities,
    getWallpaperStatus: () => wallpaperStatus,
    getAdaptivePalette: () => adaptivePalette,
    getTelemetry: () => ({
      contextTokens: 4096,
      contextLimit: 200000,
      cacheHitPct: 72.5,
      activeModel: 'gemini-pro',
      quota5h: null,
      quotaWeekly: null,
      daemonRssKb: 12288,
    }),
    getHostLocale: () => localeState,
    getFontSyncState: () => fontSyncState,
    onFontSyncStatus: (fn, signal) => {
      fontSyncListeners.add(fn);
      const dispose = () => {
        fontSyncListeners.delete(fn);
      };
      signal?.addEventListener('abort', dispose, { once: true });
      return dispose;
    },
    syncFonts: vi.fn(),
    getActivePlugins: () => ['console', 'theme-optics', 'wallpaper'],
    getDiagnostics: () => host.inspectDiagnostics('primary'),
    onStateChange: (fn, signal) => {
      stateListeners.add(fn);
      signal.addEventListener('abort', () => stateListeners.delete(fn), { once: true });
    },
  };

  return {
    ctx,
    patchConfig,
    setConfig(next: ApogeeConfig) {
      config = next;
    },
    setHostLocale(next: HostLocaleState) {
      localeState = next;
    },
    setCapabilities(next: DaemonCapabilities) {
      capabilities = next;
    },
    setWallpaperStatus(next: WallpaperStatus) {
      wallpaperStatus = next;
    },
    setAdaptivePalette(next: AdaptivePalette | null) {
      adaptivePalette = next;
    },
    setFontSyncState(next: FontSyncState | null) {
      fontSyncState = next;
      if (next) {
        for (const fn of Array.from(fontSyncListeners)) fn(next);
      }
    },
    emitStateChange,
    dispose() {
      stateListeners.clear();
      fontSyncListeners.clear();
      lifecycle.dispose();
      domHub.dispose();
      perf.dispose();
      fontLoader.dispose();
    },
  };
}

function openConsole(raf: ReturnType<typeof installManualRaf>): ShadowRoot {
  window.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'a', altKey: true, shiftKey: true, bubbles: true })
  );
  raf.flushAll();
  const host = document.getElementById(CONSOLE_HOST_ID);
  expect(host, 'console host must be mounted').not.toBeNull();
  return host!.shadowRoot!;
}

function selectTab(shadow: ShadowRoot, tabIndex: 0 | 1 | 2 | 3): void {
  const tabs = Array.from(shadow.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  expect(tabs).toHaveLength(4);
  tabs[tabIndex].click();
  expect(tabs[tabIndex].getAttribute('aria-selected')).toBe('true');
}

function findRangeRowByTitle(
  root: ParentNode,
  title: string
): { row: HTMLElement; titleEl: HTMLElement; valueEl: HTMLElement; input: HTMLInputElement } | null {
  for (const row of Array.from(root.querySelectorAll<HTMLElement>('.ap-row'))) {
    const titleEl = row.querySelector<HTMLElement>('.ap-row-title');
    if (titleEl?.textContent?.trim() !== title) continue;
    const input = row.querySelector<HTMLInputElement>('input[type="range"].ap-range');
    const valueEl = row.querySelector<HTMLElement>('.ap-range-value');
    if (input && valueEl) {
      return { row, titleEl, valueEl, input };
    }
  }
  return null;
}

function dispatchExitTransformEnd(rail: HTMLElement): void {
  const ev = new Event('transitionend', { bubbles: true });
  Object.defineProperty(ev, 'propertyName', { value: 'transform' });
  rail.dispatchEvent(ev);
}

function minifyCss(filename: string, rawCss: string): string {
  return new TextDecoder().decode(
    lightningTransform({
      filename,
      code: Buffer.from(rawCss, 'utf8'),
      minify: true,
    }).code
  );
}

/**
 * Normalizes quotes around valid CSS-identifier attribute values so assertions remain
 * exact yet resilient to LightningCSS stripping optional quotes (`[attr="foo"]` -> `[attr=foo]`).
 */
function normalizeAttrQuotes(selector: string): string {
  return selector.replace(/=(["'])([A-Za-z_-][A-Za-z0-9_-]*)\1\]/g, '=$2]');
}

/**
 * Extracts balanced top-level CSS rules `(selector, body)` from minified single-line CSS.
 */
function parseMinifiedRules(minifiedCss: string): Array<{ selector: string; body: string }> {
  const rules: Array<{ selector: string; body: string }> = [];
  let i = 0;
  const n = minifiedCss.length;
  while (i < n) {
    const open = minifiedCss.indexOf('{', i);
    if (open === -1) break;
    const selector = normalizeAttrQuotes(minifiedCss.slice(i, open).trim());
    let depth = 1;
    let j = open + 1;
    while (j < n && depth > 0) {
      const ch = minifiedCss[j];
      if (ch === '{') depth += 1;
      else if (ch === '}') depth -= 1;
      j += 1;
    }
    const body = minifiedCss.slice(open + 1, j - 1);
    rules.push({ selector, body });
    i = j;
  }
  return rules;
}

function assertStrictCardGroupsAndZeroNestedGlass(shadow: ShadowRoot, contextLabel: string): void {
  const rail = shadow.querySelector<HTMLElement>('.ap-rail');
  expect(rail, `${contextLabel}: .ap-rail must exist`).not.toBeNull();
  expect(rail!.getAttribute('data-apogee-soft-glass')).toBe('1');
  expect(rail!.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');

  // Exactly one Soft Glass leaf plate inside the entire console ShadowRoot, strictly direct child of .ap-rail
  const allPlates = shadow.querySelectorAll('[data-apogee-glass-plate="1"]');
  expect(allPlates, `${contextLabel}: exactly 1 glass plate`).toHaveLength(1);
  expect(allPlates[0].parentElement, `${contextLabel}: plate must be direct child of .ap-rail`).toBe(
    rail
  );

  const allHosts = shadow.querySelectorAll('[data-apogee-glass-host]');
  expect(allHosts, `${contextLabel}: only .ap-rail may be a glass host`).toHaveLength(1);
  expect(allHosts[0]).toBe(rail);

  const railInner = rail!.querySelector<HTMLElement>(':scope > .ap-rail-inner');
  expect(railInner, `${contextLabel}: .ap-rail-inner must exist`).not.toBeNull();

  // Strictly zero nested Soft Glass attributes or inline backdrop-filter anywhere inside .ap-rail-inner
  const forbiddenSelector =
    '[data-apogee-glass-host], [data-apogee-gpu-glass-host], [data-apogee-glass-plate="1"], [data-apogee-glass-attached="1"], [data-apogee-soft-glass="1"]';
  expect(
    railInner!.querySelectorAll(forbiddenSelector),
    `${contextLabel}: zero nested Soft Glass inside .ap-rail-inner`
  ).toHaveLength(0);

  for (const containerSel of [
    '.ap-card-group',
    '.ap-color-chip',
    '.ap-source-chip',
    '.ap-font-sync-card',
  ]) {
    for (const el of Array.from(railInner!.querySelectorAll<HTMLElement>(containerSel))) {
      expect(el.matches(forbiddenSelector), `${contextLabel}: ${containerSel} itself non-glass`).toBe(
        false
      );
      expect(
        el.querySelectorAll(forbiddenSelector),
        `${contextLabel}: zero nested glass inside ${containerSel}`
      ).toHaveLength(0);
      expect(el.style.backdropFilter || '').toBe('');
      expect(el.style.getPropertyValue('-webkit-backdrop-filter')).toBe('');
    }
  }

  // Grouped card architecture: every direct child of .ap-body-content is section.ap-section > (h3.ap-eyebrow + div.ap-card-group)
  const bodyContent = railInner!.querySelector<HTMLElement>('.ap-body-content');
  expect(bodyContent, `${contextLabel}: .ap-body-content must exist`).not.toBeNull();
  const bodyChildren = Array.from(bodyContent!.children);
  expect(bodyChildren.length, `${contextLabel}: at least 1 section`).toBeGreaterThanOrEqual(2);

  for (const child of bodyChildren) {
    expect(child.tagName, `${contextLabel}: body child must be SECTION`).toBe('SECTION');
    expect(
      child.classList.contains('ap-section'),
      `${contextLabel}: section must have .ap-section`
    ).toBe(true);

    const sectionChildren = Array.from(child.children);
    expect(
      sectionChildren,
      `${contextLabel}: section.ap-section must have exactly [h3.ap-eyebrow, div.ap-card-group]`
    ).toHaveLength(2);

    const [heading, group] = sectionChildren;
    expect(heading.tagName).toBe('H3');
    expect(heading.classList.contains('ap-eyebrow')).toBe(true);
    expect(heading.textContent?.trim().length).toBeGreaterThan(0);

    expect(group.tagName).toBe('DIV');
    expect(group.classList.contains('ap-card-group')).toBe(true);
    expect(group.children.length, `${contextLabel}: .ap-card-group must wrap content`).toBeGreaterThan(
      0
    );
  }
}

describe('Adversarial Black-Box: AGY-Aligned Console UI Kit, RangeRow, Card Groups & CSS Contracts', () => {
  const controllers: AbortController[] = [];
  const harnesses: Array<ReturnType<typeof createHarness>> = [];
  const solidDisposers: Array<() => void> = [];
  let raf: ReturnType<typeof installManualRaf> | null = null;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    for (const el of Array.from(document.documentElement.children)) {
      if (el !== document.head && el !== document.body) el.remove();
    }
    raf = installManualRaf();
  });

  afterEach(() => {
    for (const dispose of solidDisposers.splice(0)) dispose();
    for (const ac of controllers.splice(0)) ac.abort();
    for (const h of harnesses.splice(0)) h.dispose();
    while (getSharedSoftGlassRefCount(document) > 0) {
      releaseSharedSoftGlassEngine(document);
    }
    clearSoftGlassModuleCaches();
    raf?.restore();
    raf = null;
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
    for (const el of Array.from(document.documentElement.children)) {
      if (el !== document.head && el !== document.body) el.remove();
    }
  });

  describe('1. computeRangeFillPercent & RangeRow (@apogee/ui-kit)', () => {
    it('computes exact normalized percentages across endpoints, midpoints, fractional Console bounds, and negative spans', () => {
      // Standard 0..100
      expect(computeRangeFillPercent(0, 0, 100)).toBe(0);
      expect(computeRangeFillPercent(50, 0, 100)).toBe(50);
      expect(computeRangeFillPercent(100, 0, 100)).toBe(100);

      // Readability Veil: 0..0.85
      expect(computeRangeFillPercent(0, 0, 0.85)).toBe(0);
      expect(computeRangeFillPercent(0.425, 0, 0.85)).toBeCloseTo(50, 10);
      expect(computeRangeFillPercent(0.65, 0, 0.85)).toBeCloseTo((0.65 / 0.85) * 100, 10);
      expect(computeRangeFillPercent(0.85, 0, 0.85)).toBe(100);

      // Glass Veil Relief: 0..0.5
      expect(computeRangeFillPercent(0, 0, 0.5)).toBe(0);
      expect(computeRangeFillPercent(0.25, 0, 0.5)).toBe(50);
      expect(computeRangeFillPercent(0.5, 0, 0.5)).toBe(100);

      // Master Intensity: 0..3
      expect(computeRangeFillPercent(0, 0, 3)).toBe(0);
      expect(computeRangeFillPercent(1.65, 0, 3)).toBeCloseTo(55, 10);
      expect(computeRangeFillPercent(3, 0, 3)).toBe(100);

      // Aurora Ripple: 0..1.5 and 0..2
      expect(computeRangeFillPercent(0.3, 0, 1.5)).toBeCloseTo(20, 10);
      expect(computeRangeFillPercent(0.75, 0, 1.5)).toBeCloseTo(50, 10);
      expect(computeRangeFillPercent(1.0, 0, 2.0)).toBe(50);

      // Negative symmetric & all-negative spans
      expect(computeRangeFillPercent(-50, -50, 50)).toBe(0);
      expect(computeRangeFillPercent(-25, -50, 50)).toBe(25);
      expect(computeRangeFillPercent(0, -50, 50)).toBe(50);
      expect(computeRangeFillPercent(25, -50, 50)).toBe(75);
      expect(computeRangeFillPercent(50, -50, 50)).toBe(100);

      expect(computeRangeFillPercent(-100, -100, -20)).toBe(0);
      expect(computeRangeFillPercent(-60, -100, -20)).toBe(50);
      expect(computeRangeFillPercent(-20, -100, -20)).toBe(100);

      // Tiny positive fractional span
      expect(computeRangeFillPercent(0.003, 0.001, 0.005)).toBeCloseTo(50, 10);
    });

    it('clamps out-of-range values and returns 0 on degenerate, inverted, non-finite, or overflowing parameters', () => {
      // Zero span (min === max)
      expect(computeRangeFillPercent(0, 0, 0)).toBe(0);
      expect(computeRangeFillPercent(5, 5, 5)).toBe(0);
      expect(computeRangeFillPercent(10, 5, 5)).toBe(0);
      expect(computeRangeFillPercent(-10, -5, -5)).toBe(0);

      // Inverted bounds (min > max)
      expect(computeRangeFillPercent(50, 100, 0)).toBe(0);
      expect(computeRangeFillPercent(0, 10, -10)).toBe(0);
      expect(computeRangeFillPercent(0.5, 0.85, 0)).toBe(0);

      // Clamping value < min and value > max
      expect(computeRangeFillPercent(-1, 0, 100)).toBe(0);
      expect(computeRangeFillPercent(-0.0001, 0, 0.85)).toBe(0);
      expect(computeRangeFillPercent(-100, -50, 50)).toBe(0);
      expect(computeRangeFillPercent(101, 0, 100)).toBe(100);
      expect(computeRangeFillPercent(3.5, 0, 3)).toBe(100);
      expect(computeRangeFillPercent(1.2, 0, 0.85)).toBe(100);
      expect(computeRangeFillPercent(75, -50, 50)).toBe(100);

      // Non-finite inputs in every argument position
      const badValues = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
      for (const bad of badValues) {
        expect(computeRangeFillPercent(bad, 0, 100)).toBe(0);
        expect(computeRangeFillPercent(50, bad, 100)).toBe(0);
        expect(computeRangeFillPercent(50, 0, bad)).toBe(0);
        expect(computeRangeFillPercent(bad, bad, bad)).toBe(0);
      }

      // Negative zero never leaks as -0
      const zeroRes = computeRangeFillPercent(-0, 0, 100);
      expect(Object.is(zeroRes, 0)).toBe(true);

      // Exhaustive adversarial matrix: result MUST ALWAYS be finite in [0, 100] and never -0
      const probe = [
        Number.NaN,
        Number.NEGATIVE_INFINITY,
        -1e308,
        -50,
        -0.5,
        -0,
        0,
        0.25,
        0.85,
        3,
        1e308,
        Number.POSITIVE_INFINITY,
      ];
      for (const v of probe) {
        for (const min of probe) {
          for (const max of probe) {
            const pct = computeRangeFillPercent(v, min, max);
            expect(Number.isFinite(pct), `(${v}, ${min}, ${max}) must be finite`).toBe(true);
            expect(pct, `(${v}, ${min}, ${max}) >= 0`).toBeGreaterThanOrEqual(0);
            expect(pct, `(${v}, ${min}, ${max}) <= 100`).toBeLessThanOrEqual(100);
            expect(Object.is(pct, -0), `(${v}, ${min}, ${max}) must not be -0`).toBe(false);
          }
        }
      }
    });

    it('updates RangeRow --ap-range-pct immediately on live input AND on reactive prop updates (including out-of-range & degenerate bounds)', () => {
      const mount = document.createElement('div');
      document.body.appendChild(mount);

      const [val, setVal] = createSignal(0.425);
      const [min, setMin] = createSignal(0);
      const [max, setMax] = createSignal(0.85);
      const [label, setLabel] = createSignal('50%');
      const onChange = vi.fn();

      const dispose = render(
        () =>
          RangeRow({
            title: 'Readability Veil',
            description: 'Blend background tone',
            get valueLabel() {
              return label();
            },
            get min() {
              return min();
            },
            get max() {
              return max();
            },
            step: 0.05,
            get value() {
              return val();
            },
            onChange,
          }),
        mount
      );
      solidDisposers.push(dispose);

      const found = findRangeRowByTitle(mount, 'Readability Veil');
      expect(found).not.toBeNull();
      const { row, titleEl, valueEl, input } = found!;
      expect(row.classList.contains('ap-range-row')).toBe(true);
      expect(titleEl.textContent).toBe('Readability Veil');
      expect(valueEl.textContent).toBe('50%');
      expect(row.querySelector('.ap-row-desc')?.textContent).toBe('Blend background tone');
      expect(input.style.getPropertyValue('--ap-range-pct')).toBe('50.00%');

      // 1. Live `input` event updates `--ap-range-pct` immediately BEFORE parent updates signal
      input.value = '0.68';
      input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      expect(onChange).toHaveBeenCalledWith(0.68);
      expect(input.style.getPropertyValue('--ap-range-pct')).toBe('80.00%');

      // 2. Reactive signal updates reflect endpoints, midpoints, and out-of-range/NaN safely
      setVal(0);
      setLabel('0%');
      expect(input.style.getPropertyValue('--ap-range-pct')).toBe('0.00%');
      expect(valueEl.textContent).toBe('0%');

      setVal(0.85);
      setLabel('85%');
      expect(input.style.getPropertyValue('--ap-range-pct')).toBe('100.00%');

      // Out-of-range high
      setVal(4.2);
      expect(input.style.getPropertyValue('--ap-range-pct')).toBe('100.00%');

      // Out-of-range low
      setVal(-1.5);
      expect(input.style.getPropertyValue('--ap-range-pct')).toBe('0.00%');

      // NaN / Infinity
      setVal(Number.NaN);
      expect(input.style.getPropertyValue('--ap-range-pct')).toBe('0.00%');
      expect(input.style.getPropertyValue('--ap-range-pct')).not.toContain('NaN');

      // Negative range reactive update
      setMin(-50);
      setMax(50);
      setVal(-25);
      expect(input.style.getPropertyValue('--ap-range-pct')).toBe('25.00%');

      // Degenerate bounds (min === max and min > max)
      setMin(50);
      setMax(50);
      expect(input.style.getPropertyValue('--ap-range-pct')).toBe('0.00%');

      setMin(100);
      setMax(0);
      expect(input.style.getPropertyValue('--ap-range-pct')).toBe('0.00%');
    });

    it('keeps live Console RangeRow --ap-range-pct synchronized across input events, out-of-range config updates, and Reset Defaults on Appearance & Stage tabs', () => {
      const h = createHarness(
        makeConfig({
          source: { kind: 'static-image', path: 'C:\\Walls\\hero.avif' },
          masterIntensity: 1.65,
          readabilityVeil: 0.65,
          glassVeilRelief: 0.25,
        }),
        { autoApplyPatch: true }
      );
      harnesses.push(h);
      const ac = new AbortController();
      controllers.push(ac);

      consolePlugin.mount(h.ctx, ac.signal);
      const shadow = openConsole(raf!);
      const msg = getConsoleMessages('en');

      // 1. Appearance tab: Master Intensity (0..3)
      const master = findRangeRowByTitle(shadow, msg.optics.masterIntensity)!;
      expect(master).not.toBeNull();
      expect(master.input.style.getPropertyValue('--ap-range-pct')).toBe('55.00%');
      expect(master.valueEl.textContent?.trim()).toBe('1.65');

      // Live input updates --ap-range-pct immediately
      master.input.value = '2.4';
      master.input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      expect(master.input.style.getPropertyValue('--ap-range-pct')).toBe('80.00%');
      expect(master.valueEl.textContent?.trim()).toBe('2.40');

      // Out-of-range external config clamps cleanly
      h.setConfig(makeConfig({ masterIntensity: 9.5 }));
      h.emitStateChange();
      expect(master.input.style.getPropertyValue('--ap-range-pct')).toBe('100.00%');

      h.setConfig(makeConfig({ masterIntensity: -2.0 }));
      h.emitStateChange();
      expect(master.input.style.getPropertyValue('--ap-range-pct')).toBe('0.00%');

      // Reset Defaults restores Master Intensity to 1.65 (55.00%)
      const resetBtn = shadow.querySelector<HTMLButtonElement>('[data-apogee-reset-defaults="1"]')!;
      expect(resetBtn).not.toBeNull();
      resetBtn.click();
      expect(master.input.style.getPropertyValue('--ap-range-pct')).toBe('55.00%');
      expect(master.valueEl.textContent?.trim()).toBe('1.65');

      // 2. Stage tab (media-backed): Readability Veil (0..0.85) & Glass Veil Relief (0..0.5)
      h.setConfig(
        makeConfig({
          source: { kind: 'static-image', path: 'C:\\Walls\\hero.avif' },
          readabilityVeil: 0.65,
          glassVeilRelief: 0.25,
        })
      );
      h.emitStateChange();
      selectTab(shadow, 1);

      const veil = findRangeRowByTitle(shadow, msg.stage.readabilityVeil)!;
      const relief = findRangeRowByTitle(shadow, msg.stage.glassVeilRelief)!;
      expect(veil).not.toBeNull();
      expect(relief).not.toBeNull();
      expect(veil.input.style.getPropertyValue('--ap-range-pct')).toBe('76.47%');
      expect(relief.input.style.getPropertyValue('--ap-range-pct')).toBe('50.00%');

      // Live drag on both sliders
      veil.input.value = '0.425';
      veil.input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      expect(veil.input.style.getPropertyValue('--ap-range-pct')).toBe('50.00%');

      relief.input.value = '0.4';
      relief.input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      expect(relief.input.style.getPropertyValue('--ap-range-pct')).toBe('80.00%');

      // Out-of-range / NaN config values clamp cleanly
      h.setConfig(
        makeConfig({
          source: { kind: 'static-image', path: 'C:\\Walls\\hero.avif' },
          readabilityVeil: 2.5,
          glassVeilRelief: Number.NaN,
        })
      );
      h.emitStateChange();
      expect(veil.input.style.getPropertyValue('--ap-range-pct')).toBe('100.00%');
      expect(relief.input.style.getPropertyValue('--ap-range-pct')).toBe('0.00%');

      // Reset Defaults returns both to 0.00% while keeping DOM structure intact
      resetBtn.click();
      expect(veil.input.style.getPropertyValue('--ap-range-pct')).toBe('0.00%');
      expect(relief.input.style.getPropertyValue('--ap-range-pct')).toBe('0.00%');
      expect(veil.row.querySelector('.ap-row-title')?.textContent?.trim()).toBe(
        msg.stage.readabilityVeil
      );
      expect(relief.row.querySelector('.ap-range-value')?.textContent?.trim()).toBe('0%');

      // 3. Stage tab (aurora-ripple): all 4 Aurora Ripple sliders update & reset accurately
      h.setConfig(makeConfig({ source: { kind: 'aurora-ripple' } }));
      h.emitStateChange();

      const glow = findRangeRowByTitle(shadow, msg.stage.auroraGlow)!;
      const lattice = findRangeRowByTitle(shadow, msg.stage.dotWave)!;
      const matrix = findRangeRowByTitle(shadow, msg.stage.matrixOpacity)!;
      const speed = findRangeRowByTitle(shadow, msg.stage.motionSpeed)!;
      expect(glow.input.style.getPropertyValue('--ap-range-pct')).toBe('20.00%');
      expect(lattice.input.style.getPropertyValue('--ap-range-pct')).toBe('23.33%');
      expect(matrix.input.style.getPropertyValue('--ap-range-pct')).toBe('40.00%');
      expect(speed.input.style.getPropertyValue('--ap-range-pct')).toBe('50.00%');

      speed.input.value = '1.8';
      speed.input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      expect(speed.input.style.getPropertyValue('--ap-range-pct')).toBe('90.00%');

      resetBtn.click();
      expect(speed.input.style.getPropertyValue('--ap-range-pct')).toBe('50.00%');
    });
  });

  describe('2. Grouped Card Architecture (.ap-card-group) & Strict Soft Glass Non-Nesting', () => {
    it('wraps every section across all 4 tabs and conditional sub-states inside section.ap-section > h3.ap-eyebrow + .ap-card-group with ZERO nested Soft Glass', () => {
      const missingFontState: FontSyncState = {
        phase: 'failed',
        activeFontId: 'noto-sans-sc',
        bytesDownloaded: 0,
        bytesTotal: 0,
        error: 'offline test failure',
        fonts: [
          {
            id: 'noto-sans-sc',
            family: 'Noto Sans SC',
            source: 'missing',
            downloadMb: 12,
          },
        ],
      };

      const h = createHarness(
        makeConfig({
          source: { kind: 'none' },
          i18nEnabled: true,
          i18nLocale: 'auto',
        }),
        {
          hostLocale: makeHostLocale('en', { officialEnabled: false }),
          fontSyncState: missingFontState,
          wallpaperStatus: {
            workerRunning: false,
            paused: true,
            activeFps: 0,
            mediaUrl: null,
            backend: 'off',
            lastError: 'Failed to decode wallpaper',
          },
        }
      );
      harnesses.push(h);
      const ac = new AbortController();
      controllers.push(ac);

      consolePlugin.mount(h.ctx, ac.signal);
      const shadow = openConsole(raf!);

      // --- Tab 0: Appearance (with Follow Background disabled tooltip + inline guide + Font Sync Card) ---
      const followBgBtn = shadow.querySelector<HTMLButtonElement>(
        '[data-apogee-color-option="follow-background"]'
      )!;
      expect(followBgBtn).not.toBeNull();
      followBgBtn.dispatchEvent(new Event('focus'));
      followBgBtn.click();
      expect(shadow.querySelector('.ap-tooltip')).not.toBeNull();
      expect(shadow.querySelector('.ap-inline-guide')).not.toBeNull();
      expect(shadow.querySelector('.ap-font-sync-card')).not.toBeNull();
      expect(shadow.querySelectorAll('.ap-body-content > section.ap-section')).toHaveLength(4);
      assertStrictCardGroupsAndZeroNestedGlass(shadow, 'AppearanceTab (guide + tooltip + fontSync)');

      // Appearance with Follow Host hint
      h.setConfig(makeConfig({ source: { kind: 'aurora-ripple' }, colorMode: 'follow-host' }));
      h.emitStateChange();
      expect(shadow.querySelector('.ap-hint-note')).not.toBeNull();
      assertStrictCardGroupsAndZeroNestedGlass(shadow, 'AppearanceTab (follow-host)');

      // --- Tab 1: Stage across EVERY stage source kind ---
      selectTab(shadow, 1);

      const stageVariants: Array<{ label: string; source: WallpaperSource; expectedSections: number; mac?: boolean }> = [
        { label: 'StageTab (none)', source: { kind: 'none' }, expectedSections: 2 },
        { label: 'StageTab (aurora-ripple)', source: { kind: 'aurora-ripple' }, expectedSections: 3 },
        {
          label: 'StageTab (static-image)',
          source: { kind: 'static-image', path: 'C:\\Walls\\hero.avif' },
          expectedSections: 2,
        },
        {
          label: 'StageTab (video-loop)',
          source: { kind: 'video-loop', path: 'D:\\Clips\\loop.mp4' },
          expectedSections: 2,
        },
        {
          label: 'StageTab (wallpaper-engine-baked)',
          source: {
            kind: 'wallpaper-engine-baked',
            workshop_id: '2918341201',
            baked_video_path: 'D:\\WE\\baked.mp4',
          },
          expectedSections: 2,
        },
        {
          label: 'StageTab (wallpaper-engine-live win)',
          source: {
            kind: 'wallpaper-engine-live',
            workshop_id: '2918341201',
            scene_title: 'Alpine',
          },
          expectedSections: 2,
        },
        {
          label: 'StageTab (wallpaper-engine-live macOS)',
          source: {
            kind: 'wallpaper-engine-live',
            workshop_id: '2918341201',
            scene_title: 'Alpine',
          },
          expectedSections: 2,
          mac: true,
        },
      ];

      for (const variant of stageVariants) {
        h.setCapabilities({
          platform: variant.mac ? 'macos' : 'windows',
          wallpaperWorkerAvailable: true,
          weWorkshopSupported: false,
          weLiveCaptureSupported: false,
          pureRustDiff: true,
          subpanelAttachSupported: true,
          recommendedFonts: [],
        });
        h.setConfig(makeConfig({ source: variant.source }));
        h.emitStateChange();
        expect(
          shadow.querySelectorAll('.ap-body-content > section.ap-section'),
          variant.label
        ).toHaveLength(variant.expectedSections);
        assertStrictCardGroupsAndZeroNestedGlass(shadow, variant.label);
      }

      // --- Tab 2: Workbench (both host-i18n shown & officialEnabled hidden) ---
      selectTab(shadow, 2);
      expect(shadow.querySelectorAll('.ap-body-content > section.ap-section')).toHaveLength(2);
      expect(shadow.querySelector('[data-apogee-i18n-controls="1"]')).not.toBeNull();
      assertStrictCardGroupsAndZeroNestedGlass(shadow, 'WorkbenchTab (host i18n visible)');

      h.setHostLocale(makeHostLocale('en', { officialEnabled: true }));
      h.emitStateChange();
      expect(shadow.querySelector('[data-apogee-i18n-controls="1"]')).toBeNull();
      expect(shadow.querySelectorAll('.ap-body-content > section.ap-section')).toHaveLength(2);
      assertStrictCardGroupsAndZeroNestedGlass(shadow, 'WorkbenchTab (officialEnabled=true)');

      // --- Tab 3: System ---
      selectTab(shadow, 3);
      expect(shadow.querySelectorAll('.ap-body-content > section.ap-section')).toHaveLength(2);
      assertStrictCardGroupsAndZeroNestedGlass(shadow, 'SystemTab');
    });
  });

  describe('3. AGY-Aligned Controls, Close Button, Workbench Select & LightningCSS Invariants', () => {
    it('renders accessible button.ap-close with aria-hidden SVG across locales, tears down .ap-rail on click, and preserves Escape teardown + mid-flight reopen', () => {
      const toolbar = document.createElement('div');
      toolbar.setAttribute('data-testid', 'pane-titlebar-toolbar');
      const moreBtn = document.createElement('button');
      moreBtn.setAttribute('data-testid', 'titlebar-more-actions');
      toolbar.appendChild(moreBtn);
      document.body.appendChild(toolbar);

      const h = createHarness(makeConfig({ motion: 'precision' }), {
        hostLocale: makeHostLocale('en'),
      });
      harnesses.push(h);
      const ac = new AbortController();
      controllers.push(ac);

      consolePlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      const triggerBtn = toolbar.querySelector<HTMLButtonElement>('[data-apogee-trigger="1"]')!;
      expect(triggerBtn).not.toBeNull();

      // Open via embedded trigger & advance rAF into entering
      triggerBtn.click();
      raf!.flushAll();

      const shadow = document.getElementById(CONSOLE_HOST_ID)!.shadowRoot!;
      const rail1 = shadow.querySelector<HTMLElement>('.ap-rail')!;
      expect(rail1).not.toBeNull();
      expect(triggerBtn.getAttribute('aria-expanded')).toBe('true');

      // Check close button accessibility contract across all 3 UI locales
      const closeBtn = shadow.querySelector<HTMLButtonElement>('button.ap-close')!;
      expect(closeBtn).not.toBeNull();
      expect(closeBtn.type).toBe('button');

      for (const locale of ['en', 'zh-CN', 'zh-TW'] as const) {
        h.setHostLocale(makeHostLocale(locale));
        h.emitStateChange();
        const expectedLabel = getConsoleMessages(locale).closeEsc;
        expect(expectedLabel.length).toBeGreaterThan(0);
        expect(closeBtn.getAttribute('aria-label')).toBe(expectedLabel);
        // Native OS `title` MUST be absent in favor of custom AGY pill tooltip
        expect(closeBtn.hasAttribute('title')).toBe(false);
        const host = closeBtn.closest('.ap-tooltip-host')!;
        expect(host).not.toBeNull();
        host.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
        expect(host.querySelector('[role="tooltip"]')?.textContent?.trim()).toBe(expectedLabel);
        host.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
      }

      const closeSvg = closeBtn.querySelector<SVGSVGElement>('svg');
      expect(closeSvg).not.toBeNull();
      expect(closeSvg!.getAttribute('aria-hidden')).toBe('true');
      expect(closeSvg!.querySelector('path')).not.toBeNull();
      expect(closeBtn.textContent?.trim()).toBe('');

      // 1. Click button.ap-close -> enters exiting, updates aria-expanded, and tears down cleanly on transitionend
      closeBtn.click();
      expect(triggerBtn.getAttribute('aria-expanded')).toBe('false');
      expect(rail1.getAttribute('data-apogee-presence')).toBe('exiting');

      // Interruptible mid-flight reopen before exit completes
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'a', altKey: true, shiftKey: true, bubbles: true })
      );
      expect(rail1.getAttribute('data-apogee-presence')).toBe('entering');
      expect(triggerBtn.getAttribute('aria-expanded')).toBe('true');

      // Click button.ap-close again and finish exit transition
      closeBtn.click();
      expect(rail1.getAttribute('data-apogee-presence')).toBe('exiting');
      dispatchExitTransformEnd(rail1);

      expect(shadow.querySelector('.ap-rail')).toBeNull();
      expect(shadow.querySelector('svg[data-apogee-owned="1"]')).toBeNull();
      expect(getSharedSoftGlassRefCount(document)).toBe(0);

      // 2. Reopen and verify Escape teardown is 100% intact after close button use
      triggerBtn.click();
      raf!.flushAll();
      const rail2 = shadow.querySelector<HTMLElement>('.ap-rail')!;
      expect(rail2).not.toBeNull();
      expect(getSharedSoftGlassRefCount(document)).toBe(1);

      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(triggerBtn.getAttribute('aria-expanded')).toBe('false');
      expect(rail2.getAttribute('data-apogee-presence')).toBe('exiting');
      dispatchExitTransformEnd(rail2);

      expect(shadow.querySelector('.ap-rail')).toBeNull();
      expect(getSharedSoftGlassRefCount(document)).toBe(0);

      // 3. In motion === 'off', clicking button.ap-close unmounts immediately (0ms)
      h.setConfig(makeConfig({ motion: 'off' }));
      h.emitStateChange();
      triggerBtn.click();
      expect(shadow.querySelector('.ap-rail')).not.toBeNull();

      shadow.querySelector<HTMLButtonElement>('button.ap-close')!.click();
      expect(shadow.querySelector('.ap-rail')).toBeNull();
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
    });

    it('renders WorkbenchTab custom AGY Select combobox inside .ap-select-wrap with chevron SVG & listbox overlay, syncs value across tab switches & locale changes, and dispatches i18n patches on selection', async () => {
      const h = createHarness(
        makeConfig({
          i18nEnabled: true,
          i18nLocale: 'ja',
          localizeSwarm: false,
        }),
        {
          hostLocale: makeHostLocale('en', { officialEnabled: false }),
          autoApplyPatch: false,
        }
      );
      harnesses.push(h);
      const ac = new AbortController();
      controllers.push(ac);

      consolePlugin.mount(h.ctx, ac.signal);
      const shadow = openConsole(raf!);
      selectTab(shadow, 2);
      await Promise.resolve();

      const selectWrap = shadow.querySelector<HTMLElement>('.ap-select-wrap');
      expect(selectWrap).not.toBeNull();

      const selectEl = selectWrap!.querySelector<HTMLButtonElement>('button.ap-select[role="combobox"]');
      expect(selectEl).not.toBeNull();
      expect(selectEl!.getAttribute('aria-label')).toBe(
        getConsoleMessages('en').tools.allLanguagesAria
      );
      expect(selectEl!.getAttribute('aria-haspopup')).toBe('listbox');
      expect(selectEl!.getAttribute('aria-expanded')).toBe('false');

      // Decorative chevron SVG inside trigger
      const chevronSvg = selectWrap!.querySelector<SVGSVGElement>('svg.ap-select-chevron');
      expect(chevronSvg).not.toBeNull();
      expect(chevronSvg!.getAttribute('aria-hidden')).toBe('true');
      expect(chevronSvg!.querySelector('path')).not.toBeNull();

      // Open listbox -> option set covers 'auto' + all supported locales & pre-configured non-default 'ja' is selected
      selectEl!.click();
      expect(selectEl!.getAttribute('aria-expanded')).toBe('true');
      const listbox = shadow.querySelector<HTMLElement>('[role="listbox"]');
      expect(listbox).not.toBeNull();
      const optionValues = Array.from(listbox!.querySelectorAll<HTMLButtonElement>('[role="option"]')).map(
        (o) => o.getAttribute('data-value')
      );
      expect(optionValues[0]).toBe('auto');
      for (const supported of DEFAULT_SUPPORTED_HOST_LOCALES) {
        expect(optionValues).toContain(supported);
      }
      expect(selectEl!.getAttribute('data-value')).toBe('ja');
      expect(
        listbox!.querySelector('[role="option"][data-value="ja"]')?.getAttribute('aria-selected')
      ).toBe('true');
      // Close before external sync loop
      selectEl!.click();
      expect(shadow.querySelector('[role="listbox"]')).toBeNull();

      // Reactive sync across external locale changes (including case normalization & malformed fallback)
      const localeCases: Array<[string, string]> = [
        ['auto', 'auto'],
        ['zh-TW', 'zh-TW'],
        ['zh-cn', 'zh-CN'],
        ['ko', 'ko'],
        ['invalid-locale-xyz', 'auto'],
        ['', 'auto'],
        ['en', 'en'],
      ];
      for (const [rawLocale, expectedSelected] of localeCases) {
        h.setConfig(
          makeConfig({
            i18nEnabled: true,
            i18nLocale: rawLocale,
            localizeSwarm: false,
          })
        );
        h.emitStateChange();
        expect(selectEl!.getAttribute('data-value'), `rawLocale=${rawLocale}`).toBe(expectedSelected);
      }

      // Switch away to Optics, change locale externally to 'ko', switch back -> synced on remount
      selectTab(shadow, 0);
      h.setConfig(
        makeConfig({
          i18nEnabled: true,
          i18nLocale: 'ko',
          localizeSwarm: false,
        })
      );
      h.emitStateChange();
      selectTab(shadow, 2);
      await Promise.resolve();
      const remountedSelect = shadow.querySelector<HTMLButtonElement>(
        '.ap-select-wrap > button.ap-select[role="combobox"]'
      )!;
      expect(remountedSelect).not.toBeNull();
      expect(remountedSelect.getAttribute('data-value')).toBe('ko');

      // Opening listbox and clicking option 'zh-TW' patches config.i18n while preserving localizeSwarm
      remountedSelect.click();
      const zhTwOption = shadow.querySelector<HTMLButtonElement>(
        '[role="listbox"] [role="option"][data-value="zh-TW"]'
      )!;
      expect(zhTwOption).not.toBeNull();
      zhTwOption.click();
      expect(shadow.querySelector('[role="listbox"]')).toBeNull();
      expect(h.patchConfig).toHaveBeenCalledTimes(1);
      expect(h.patchConfig).toHaveBeenCalledWith({
        i18n: {
          enabled: true,
          locale: 'zh-TW',
          localizeSwarm: false,
        },
      });

      // Keydown inside combobox stops propagation so host shortcuts are not hijacked
      const windowKeySpy = vi.fn();
      window.addEventListener('keydown', windowKeySpy);
      try {
        remountedSelect.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, composed: true })
        );
        expect(windowKeySpy).not.toHaveBeenCalled();
      } finally {
        window.removeEventListener('keydown', windowKeySpy);
      }

      // ArrowDown opened the listbox -> 1st Escape closes listbox without closing .ap-rail
      expect(shadow.querySelector('[role="listbox"]')).not.toBeNull();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(shadow.querySelector('[role="listbox"]')).toBeNull();
      const rail = shadow.querySelector<HTMLElement>('.ap-rail')!;
      expect(rail).not.toBeNull();
      expect(rail.getAttribute('data-apogee-presence')).not.toBe('exiting');

      // Focusing combobox and pressing Escape blurs combobox without closing .ap-rail, then next Escape closes
      remountedSelect.focus();
      expect(shadow.activeElement).toBe(remountedSelect);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(rail.getAttribute('data-apogee-presence')).not.toBe('exiting');
      expect(shadow.activeElement).not.toBe(remountedSelect);

      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(rail.getAttribute('data-apogee-presence')).toBe('exiting');
      dispatchExitTransformEnd(rail);
      expect(shadow.querySelector('.ap-rail')).toBeNull();
    });

    it('enforces tokens.css & console.css LightningCSS minification invariants (zero backdrop-filter, #ffffff01 leaf-plate, no-drag/text-select, reduced/off transform guards, dark+light semantic tokens)', () => {
      const rawTokensCss = fs.readFileSync(TOKENS_CSS_PATH, 'utf8');
      const rawConsoleCss = fs.readFileSync(CONSOLE_CSS_PATH, 'utf8');
      const minTokensCss = minifyCss('tokens.css', rawTokensCss);
      const minConsoleCss = minifyCss('console.css', rawConsoleCss);

      // 1. ZERO backdrop-filter / -webkit-backdrop-filter in BOTH raw and minified stylesheets
      for (const [name, css] of [
        ['raw tokens.css', rawTokensCss],
        ['minified tokens.css', minTokensCss],
        ['raw console.css', rawConsoleCss],
        ['minified console.css', minConsoleCss],
      ] as const) {
        expect(css, `${name} must contain zero -webkit-backdrop-filter`).not.toMatch(
          /-webkit-backdrop-filter/i
        );
        expect(css, `${name} must contain zero backdrop-filter`).not.toMatch(/backdrop-filter/i);
      }

      const tokenRules = parseMinifiedRules(minTokensCss);
      const consoleRules = parseMinifiedRules(minConsoleCss);

      const findRules = (
        rules: Array<{ selector: string; body: string }>,
        predicate: (r: { selector: string; body: string }) => boolean
      ) => rules.filter(predicate);

      // 2. Soft Glass rail & #ffffff01 leaf-plate invariants (zero color-mix, Backdrop-Root-free presence)
      const railGlassRule = findRules(
        consoleRules,
        (r) => r.selector === '.ap-rail[data-apogee-soft-glass="1"]'
      )[0];
      expect(railGlassRule).toBeDefined();
      expect(railGlassRule.body).toContain('isolation:auto');
      expect(railGlassRule.body).toContain('overflow:visible');
      expect(railGlassRule.body).toContain('box-shadow:none');
      expect(railGlassRule.body).not.toContain('color-mix(');

      const railPlateRule = findRules(
        consoleRules,
        (r) => r.selector === '.ap-rail-glass-plate'
      )[0];
      expect(railPlateRule).toBeDefined();
      expect(railPlateRule.body).toContain('background:#ffffff01');
      expect(railPlateRule.body).toContain('z-index:-2');
      expect(railPlateRule.body).toContain('pointer-events:none');
      expect(railPlateRule.body).not.toContain('color-mix(');

      const presenceRule = findRules(
        consoleRules,
        (r) => r.selector === '.ap-rail[data-apogee-presence]'
      )[0];
      expect(presenceRule).toBeDefined();
      expect(presenceRule.body).toContain('opacity:1!important');
      expect(presenceRule.body).toContain('will-change:auto!important');

      const reducedPresenceRule = findRules(
        consoleRules,
        (r) => r.selector === ':host([data-apogee-motion=reduced]) .ap-rail[data-apogee-presence]'
      )[0];
      expect(reducedPresenceRule).toBeDefined();
      expect(reducedPresenceRule.body).toContain('transform:none!important');

      // 3. No-drag & text selection preserved on .ap-input (plus no-drag on .ap-trigger, .ap-rail, .ap-select)
      const inputRule = findRules(consoleRules, (r) => r.selector === '.ap-input')[0];
      expect(inputRule).toBeDefined();
      expect(inputRule.body).toContain('-webkit-app-region:no-drag');
      expect(inputRule.body).toContain('app-region:no-drag');
      expect(inputRule.body).toContain('-webkit-user-select:text');
      expect(inputRule.body).toContain('user-select:text');
      expect(inputRule.body).toContain('pointer-events:auto');

      for (const sel of ['.ap-trigger', '.ap-rail', '.ap-select']) {
        const rule = findRules(consoleRules, (r) => r.selector === sel)[0];
        expect(rule, `${sel} rule must exist`).toBeDefined();
        expect(rule.body, `${sel} must preserve -webkit-app-region:no-drag`).toContain(
          '-webkit-app-region:no-drag'
        );
      }

      // Anchor trigger MUST NEVER apply press scale() (DESIGN_SYSTEM.md §6.3 #4)
      const triggerScaleRules = findRules(
        consoleRules,
        (r) => r.selector.includes('.ap-trigger') && /transform\s*:\s*scale\(/i.test(r.body)
      );
      expect(triggerScaleRules).toHaveLength(0);

      // 4. Range track uses --ap-range-pct variable & AGY control geometry preserved
      const rangeRule = findRules(tokenRules, (r) => r.selector === '.ap-range')[0];
      expect(rangeRule).toBeDefined();
      expect(rangeRule.body).toContain('var(--ap-range-pct,0%)');
      expect(rangeRule.body).toContain('height:6px');

      const cardGroupRule = findRules(tokenRules, (r) => r.selector === '.ap-card-group')[0];
      expect(cardGroupRule).toBeDefined();
      expect(cardGroupRule.body).toContain('border-radius:var(--ap-radius-group,16px)');

      const closeRule = findRules(consoleRules, (r) => r.selector === '.ap-close')[0];
      expect(closeRule).toBeDefined();
      expect(closeRule.body).toContain('width:28px');
      expect(closeRule.body).toContain('height:28px');

      // 5. Exhaustive MotionTier reduced & off spatial transform neutralization guards
      const collectNeutralizedSelectors = (
        rules: Array<{ selector: string; body: string }>,
        tier: 'reduced' | 'off'
      ): Set<string> => {
        const prefix = `:host([data-apogee-motion=${tier}]) `;
        const out = new Set<string>();
        for (const r of rules) {
          if (!/transform:none\b/.test(r.body)) continue;
          for (const part of r.selector.split(',')) {
            const trimmed = part.trim();
            if (trimmed.startsWith(prefix)) {
              out.add(trimmed.slice(prefix.length).trim());
            }
          }
        }
        return out;
      };

      const tokensReduced = collectNeutralizedSelectors(tokenRules, 'reduced');
      const tokensOff = collectNeutralizedSelectors(tokenRules, 'off');
      expect(tokensReduced.has('.ap-range:hover::-webkit-slider-thumb')).toBe(true);
      expect(tokensOff.has('.ap-range:hover::-webkit-slider-thumb')).toBe(true);

      const consoleReduced = collectNeutralizedSelectors(consoleRules, 'reduced');
      const consoleOff = collectNeutralizedSelectors(consoleRules, 'off');

      const expectedInteractiveControls = [
        '.ap-reset-btn:active',
        '.ap-close:active',
        '.ap-apply-btn:active',
        '.ap-light-chip:active',
        '.ap-color-chip:active',
        '.ap-inline-guide-btn:active',
        '.ap-font-sync-btn:active',
        '.ap-source-chip:active',
      ];
      for (const ctrl of expectedInteractiveControls) {
        expect(consoleReduced.has(ctrl), `reduced guard missing for ${ctrl}`).toBe(true);
        expect(consoleOff.has(ctrl), `off guard missing for ${ctrl}`).toBe(true);
      }

      // Programmatic regression trap: EVERY hover/active `transform:scale(` rule across tokens.css & console.css
      // MUST be covered by BOTH reduced and off `transform:none` guards!
      const stripNegationPseudos = (sel: string) => sel.replace(/:not\([^)]*\)/g, '');
      for (const [label, rules, reducedSet, offSet] of [
        ['tokens.css', tokenRules, tokensReduced, tokensOff],
        ['console.css', consoleRules, consoleReduced, consoleOff],
      ] as const) {
        for (const r of rules) {
          if (!/transform:scale\(/i.test(r.body)) continue;
          for (const part of r.selector.split(',')) {
            const base = stripNegationPseudos(part.trim());
            expect(
              reducedSet.has(base),
              `${label}: spatial scale selector "${part.trim()}" missing reduced transform:none guard`
            ).toBe(true);
            expect(
              offSet.has(base),
              `${label}: spatial scale selector "${part.trim()}" missing off transform:none guard`
            ).toBe(true);
          }
        }
      }

      // 6. Both dark :host and light :host([data-scheme=light]) define all required semantic control tokens
      const darkHostRule = findRules(tokenRules, (r) => r.selector === ':host')[0];
      const lightHostRule = findRules(
        tokenRules,
        (r) => r.selector === ':host([data-scheme=light])'
      )[0];
      expect(darkHostRule).toBeDefined();
      expect(lightHostRule).toBeDefined();
      expect(darkHostRule.body).toContain('color-scheme:dark');
      expect(lightHostRule.body).toContain('color-scheme:light');

      const requiredSemanticControlTokens = [
        '--ap-surface-0:',
        '--ap-surface-1:',
        '--ap-surface-hover:',
        '--ap-ink-primary:',
        '--ap-ink-muted:',
        '--ap-ink-faint:',
        '--ap-accent:',
        '--ap-on-accent:',
        '--ap-accent-muted:',
        '--ap-hairline:',
        '--ap-hairline-strong:',
        '--ap-border-card:',
        '--ap-top-sheen:',
        '--ap-ctrl-fill:',
        '--ap-ctrl-fill-hover:',
        '--ap-input-bg:',
        '--ap-tile-bg:',
        '--ap-tile-hover:',
        '--ap-seg-track-bg:',
        '--ap-seg-track-shadow:',
        '--ap-seg-pill-bg:',
        '--ap-seg-pill-shadow:',
        '--ap-range-track-bg:',
      ];

      for (const token of requiredSemanticControlTokens) {
        expect(darkHostRule.body, `dark :host missing ${token}`).toContain(token);
        expect(lightHostRule.body, `light :host([data-scheme="light"]) missing ${token}`).toContain(
          token
        );
      }

      // Geometry card-group & tile radii defined on :host
      expect(darkHostRule.body).toContain('--ap-radius-group:16px');
      expect(darkHostRule.body).toContain('--ap-radius-tile:12px');
    });

    it('contains zero leaked raw host selectors (.agy- / data-testid=) in raw tokens.css and console.css (static boundary gate)', () => {
      const rawTokensCss = fs.readFileSync(TOKENS_CSS_PATH, 'utf8');
      const rawConsoleCss = fs.readFileSync(CONSOLE_CSS_PATH, 'utf8');

      for (const [name, css] of [
        ['packages/ui-kit/src/tokens.css', rawTokensCss],
        ['packages/plugins/console/src/console.css', rawConsoleCss],
      ] as const) {
        const testIdMatches = css.match(/data-testid\s*=/g) ?? [];
        expect(testIdMatches, `${name} must not contain raw data-testid= selector`).toEqual([]);
        const agyMatches = css.match(/(?:^|[^\w-])\.agy-[\w-]*/g) ?? [];
        expect(agyMatches, `${name} must not contain raw .agy- host class selector`).toEqual([]);
      }
    });

    it('synchronizes Shadow DOM host data-scheme (dark/light) and data-apogee-motion (precision/reduced/off) live', () => {
      document.documentElement.classList.add('dark');
      const h = createHarness(makeConfig({ motion: 'precision' }));
      harnesses.push(h);
      const ac = new AbortController();
      controllers.push(ac);

      consolePlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      const host = document.getElementById(CONSOLE_HOST_ID)!;
      expect(host.getAttribute('data-scheme')).toBe('dark');
      expect(host.getAttribute('data-apogee-motion')).toBe('precision');

      // Switch host to light & motion to reduced
      document.documentElement.classList.remove('dark');
      document.documentElement.classList.add('light');
      h.setConfig(makeConfig({ motion: 'reduced' }));
      h.emitStateChange();
      expect(host.getAttribute('data-scheme')).toBe('light');
      expect(host.getAttribute('data-apogee-motion')).toBe('reduced');

      // Switch motion to off
      h.setConfig(makeConfig({ motion: 'off' }));
      h.emitStateChange();
      expect(host.getAttribute('data-apogee-motion')).toBe('off');
    });
  });
});
