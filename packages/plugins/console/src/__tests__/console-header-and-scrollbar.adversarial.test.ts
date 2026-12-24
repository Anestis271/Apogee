import fs from 'node:fs';
import path from 'node:path';
import { transform as lightningTransform } from 'lightningcss';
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
  ApogeeConfig,
  ApogeeConfigPatch,
  DaemonCapabilities,
  WallpaperStatus,
} from '@apogee/protocol';
import {
  clearSoftGlassModuleCaches,
  getSharedSoftGlassRefCount,
  releaseSharedSoftGlassEngine,
} from '@apogee/soft-glass';
import consolePlugin from '../index';
import { getConsoleMessages } from '../i18n';

const CONSOLE_HOST_ID = 'apogee-console-host';
const CONSOLE_CSS_PATH = path.resolve(import.meta.dirname, '../console.css');

interface CssDecl {
  readonly prop: string;
  readonly value: string;
}

interface ParsedCssRule {
  readonly selector: string;
  readonly normalizedSelector: string;
  readonly decls: readonly CssDecl[];
  readonly atRuleChain: readonly string[];
  readonly order: number;
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function normalizeSelector(raw: string): string {
  return raw
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/=(["'])([A-Za-z0-9_-]+)\1\]/g, '=$2]');
}

function parseDeclarations(body: string): CssDecl[] {
  const decls: CssDecl[] = [];
  let depthParen = 0;
  let quote: string | null = null;
  let start = 0;

  const pushChunk = (chunk: string) => {
    const trimmed = chunk.trim();
    if (!trimmed) return;
    const colonIdx = trimmed.indexOf(':');
    if (colonIdx === -1) return;
    const prop = trimmed.slice(0, colonIdx).trim().toLowerCase();
    const value = trimmed.slice(colonIdx + 1).trim();
    if (prop) decls.push({ prop, value });
  };

  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (quote) {
      if (ch === '\\') {
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '(') {
      depthParen += 1;
    } else if (ch === ')') {
      depthParen = Math.max(0, depthParen - 1);
    } else if (ch === ';' && depthParen === 0) {
      pushChunk(body.slice(start, i));
      start = i + 1;
    }
  }
  pushChunk(body.slice(start));
  return decls;
}

/**
 * Recursive balanced-brace CSS rule parser that tracks enclosing `@supports`/`@media`
 * conditions accurately on both raw and `lightningcss`-minified stylesheets.
 */
function parseCssRules(css: string): ParsedCssRule[] {
  const clean = stripCssComments(css);
  const rules: ParsedCssRule[] = [];
  let order = 0;

  const walk = (src: string, atRuleChain: readonly string[]) => {
    let i = 0;
    const n = src.length;
    while (i < n) {
      while (i < n && /\s/.test(src[i])) i += 1;
      if (i >= n) break;

      let quote: string | null = null;
      let headerEnd = i;
      let hitSemicolon = false;
      while (headerEnd < n) {
        const ch = src[headerEnd];
        if (quote) {
          if (ch === '\\') {
            headerEnd += 2;
            continue;
          }
          if (ch === quote) quote = null;
        } else if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === '{') {
          break;
        } else if (ch === ';') {
          hitSemicolon = true;
          break;
        }
        headerEnd += 1;
      }

      if (hitSemicolon) {
        i = headerEnd + 1;
        continue;
      }
      if (headerEnd >= n || src[headerEnd] !== '{') break;

      const header = src.slice(i, headerEnd).trim();
      let depth = 1;
      let j = headerEnd + 1;
      quote = null;
      while (j < n && depth > 0) {
        const ch = src[j];
        if (quote) {
          if (ch === '\\') {
            j += 2;
            continue;
          }
          if (ch === quote) quote = null;
        } else if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === '{') {
          depth += 1;
        } else if (ch === '}') {
          depth -= 1;
        }
        j += 1;
      }

      const inner = src.slice(headerEnd + 1, j - 1);
      if (header.startsWith('@')) {
        const normAt = header.replace(/\s+/g, ' ').trim();
        walk(inner, [...atRuleChain, normAt]);
      } else {
        rules.push({
          selector: header,
          normalizedSelector: normalizeSelector(header),
          decls: parseDeclarations(inner),
          atRuleChain,
          order: order++,
        });
      }
      i = j;
    }
  };

  walk(clean, []);
  return rules;
}

function getDecl(rule: ParsedCssRule, prop: string): string | undefined {
  const lower = prop.toLowerCase();
  for (let i = rule.decls.length - 1; i >= 0; i -= 1) {
    if (rule.decls[i].prop === lower) return rule.decls[i].value;
  }
  return undefined;
}

function isTransparentCssBg(value: string | undefined): boolean {
  if (!value) return false;
  const v = value.trim().toLowerCase();
  return (
    v === 'transparent' ||
    v === '0 0' ||
    v === '#0000' ||
    v === '#00000000' ||
    v === 'rgba(0, 0, 0, 0)' ||
    v === 'rgba(0,0,0,0)' ||
    v === 'none'
  );
}

function isZeroBorder(value: string | undefined): boolean {
  if (!value) return false;
  const v = value.trim().toLowerCase();
  return v === 'none' || v === '0' || v === '0px';
}

function isSupportsNotWebkitScrollbar(atRuleChain: readonly string[]): boolean {
  return atRuleChain.some((at) =>
    /^@supports\s+not\s+selector\(\s*::-webkit-scrollbar\s*\)$/i.test(at)
  );
}

function minifyCssWithLightning(rawCss: string): string {
  const res = lightningTransform({
    filename: 'console.css',
    code: Buffer.from(rawCss, 'utf8'),
    minify: true,
  });
  return new TextDecoder().decode(res.code);
}

function makeConfig(overrides?: { i18nLocale?: string }): ApogeeConfig {
  return {
    schemaVersion: 4,
    theme: {
      colorScheme: { mode: 'preset', preset: 'nebula' },
      motion: 'reduced',
      smoothCaret: false,
      streamingInkFade: false,
    },
    softGlass: {
      masterIntensity: 2.4,
      pureWhiteLight: true,
    },
    typography: {
      preferVfCjk: false,
      useLocalFonts: false,
      monoFamily: 'JetBrains Mono',
    },
    wallpaper: {
      source: { kind: 'static-image', path: 'C:\\Walls\\scene.avif' },
      readabilityVeil: 0.45,
      glassVeilRelief: 0.15,
      pixelated: true,
      maxFps: 60,
      pauseOnBlur: true,
      pauseOnStreaming: true,
      auroraRipple: {
        frameRate: '60',
        auroraIntensity: 0.9,
        dotWaveIntensity: 0.8,
        matrixOpacity: 0.7,
        motionSpeed: 1.5,
        edgeAurora: true,
        clickRipple: false,
        interactiveHover: false,
      },
      rememberedSources: {
        staticImagePath: 'C:\\Walls\\scene.avif',
        videoLoopPath: 'D:\\Clips\\loop.mp4',
        weWorkshopId: '123456',
        weBakedVideoPath: 'D:\\WE\\loop.mp4',
        weSceneTitle: 'Scene',
      },
    },
    mascot: {
      enabled: true,
      variant: 'deepy',
      stackable: false,
      pauseOnStreaming: false,
    },
    i18n: {
      enabled: true,
      locale: overrides?.i18nLocale ?? 'en',
      localizeSwarm: false,
    },
    telemetry: {
      enabled: false,
      showHomeDashboard: false,
      showQuotaBar: false,
    },
    workbench: {
      effortSlider: false,
      inlineDiff: false,
      omniViewer: false,
      chatMode: true,
      codeFolding: false,
      railOutline: false,
      contextMenuBtw: false,
      composerDraftGuard: false,
      projectPartitions: true,
    },
  };
}

function makeHostLocale(uiLocale: ApogeeUiLocale): HostLocaleState {
  return {
    effectiveLocale: uiLocale,
    uiLocale,
    officialEnabled: true,
    mode: 'official-bridge',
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

function createHarness(initialConfig: ApogeeConfig, uiLocale: ApogeeUiLocale = 'en') {
  let config = initialConfig;
  let localeState = makeHostLocale(uiLocale);
  const capabilities: DaemonCapabilities = {
    platform: 'windows',
    wallpaperWorkerAvailable: true,
    weWorkshopSupported: false,
    weLiveCaptureSupported: false,
    pureRustDiff: true,
    subpanelAttachSupported: true,
    recommendedFonts: [],
  };
  const wallpaperStatus: WallpaperStatus = {
    workerRunning: false,
    paused: true,
    activeFps: 0,
    mediaUrl: null,
    backend: 'off',
    lastError: null,
  };

  const stateListeners = new Set<() => void>();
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

  const patchConfig = vi.fn<(patch: ApogeeConfigPatch) => void>();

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
    getAdaptivePalette: () => null,
    getTelemetry: () => ({
      contextTokens: 1024,
      contextLimit: 200000,
      cacheHitPct: 50,
      activeModel: 'gemini-pro',
      quota5h: null,
      quotaWeekly: null,
      daemonRssKb: 10240,
    }),
    getHostLocale: () => localeState,
    getFontSyncState: () => null,
    onFontSyncStatus: () => () => {},
    syncFonts: vi.fn(),
    getActivePlugins: () => ['console'],
    getDiagnostics: () => host.inspectDiagnostics('primary'),
    onStateChange: (fn, signal) => {
      stateListeners.add(fn);
      signal.addEventListener('abort', () => stateListeners.delete(fn), { once: true });
    },
  };

  return {
    ctx,
    patchConfig,
    setHostLocale(next: ApogeeUiLocale) {
      localeState = makeHostLocale(next);
      for (const fn of Array.from(stateListeners)) fn();
    },
    dispose() {
      stateListeners.clear();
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

function collectVisibleTextOutsideSrOnly(el: Element): string {
  let out = '';
  for (const node of Array.from(el.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE) {
      out += node.textContent ?? '';
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const childEl = node as Element;
      if (childEl.classList.contains('ap-sr-only')) continue;
      if (childEl.getAttribute('aria-hidden') === 'true') continue;
      out += collectVisibleTextOutsideSrOnly(childEl);
    }
  }
  return out.trim();
}

function readSvgPathSignature(button: HTMLButtonElement): string[] {
  const svgs = Array.from(button.querySelectorAll('svg'));
  expect(svgs, 'button must render exactly 1 SVG icon').toHaveLength(1);
  const svg = svgs[0];
  expect(svg.getAttribute('aria-hidden')).toBe('true');
  const paths = Array.from(svg.querySelectorAll('path')).map((p) => p.getAttribute('d')?.trim() ?? '');
  expect(paths.length).toBeGreaterThan(0);
  for (const d of paths) {
    expect(d.length).toBeGreaterThan(0);
  }
  return paths;
}

describe('Adversarial Black-Box: Console Transparent-Idle Header Icon Buttons & AGY Arrowless Scrollbar', () => {
  const controllers: AbortController[] = [];
  const harnesses: Array<ReturnType<typeof createHarness>> = [];
  let raf: ReturnType<typeof installManualRaf> | null = null;

  const rawConsoleCss = fs.readFileSync(CONSOLE_CSS_PATH, 'utf8');
  const minifiedConsoleCss = minifyCssWithLightning(rawConsoleCss);

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    for (const el of Array.from(document.documentElement.children)) {
      if (el !== document.head && el !== document.body) el.remove();
    }
    raf = installManualRaf();
  });

  afterEach(() => {
    vi.useRealTimers();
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

  describe('1. CSS Contract: 28x28 Circular Transparent-Idle Header Icon Buttons (.ap-reset-btn & .ap-close)', () => {
    it.each([
      ['raw console.css', rawConsoleCss],
      ['lightningcss-minified console.css', minifiedConsoleCss],
    ])(
      '%s enforces 28x28 circular border-radius:9999px transparent-idle geometry, hover-only fill, and accent done state',
      (_label, cssText) => {
        const rules = parseCssRules(cssText);

        for (const baseClass of ['.ap-reset-btn', '.ap-close'] as const) {
          const baseRule = rules.find(
            (r) => r.normalizedSelector === baseClass && r.atRuleChain.length === 0
          );
          expect(baseRule, `${baseClass} top-level rule must exist`).toBeDefined();
          expect(getDecl(baseRule!, 'width')).toBe('28px');
          expect(getDecl(baseRule!, 'height')).toBe('28px');
          expect(getDecl(baseRule!, 'border-radius')).toBe('9999px');
          expect(isZeroBorder(getDecl(baseRule!, 'border'))).toBe(true);
          expect(getDecl(baseRule!, 'padding')).toBe('0');
          expect(getDecl(baseRule!, 'display')).toBe('inline-flex');
          expect(getDecl(baseRule!, 'align-items')).toBe('center');
          expect(getDecl(baseRule!, 'justify-content')).toBe('center');

          // Transparent at rest: background must be transparent / 0 0 and no non-transparent background-color
          expect(
            isTransparentCssBg(getDecl(baseRule!, 'background')),
            `${baseClass} must have transparent background at rest (got '${getDecl(baseRule!, 'background')}')`
          ).toBe(true);
          const restBgColor = getDecl(baseRule!, 'background-color');
          if (restBgColor !== undefined) {
            expect(isTransparentCssBg(restBgColor)).toBe(true);
          }

          // Hover rule supplies background fill strictly on :hover
          const hoverRule = rules.find(
            (r) => r.normalizedSelector === `${baseClass}:hover` && r.atRuleChain.length === 0
          );
          expect(hoverRule, `${baseClass}:hover rule must exist`).toBeDefined();
          const hoverBg = getDecl(hoverRule!, 'background') ?? getDecl(hoverRule!, 'background-color');
          expect(hoverBg).toBeDefined();
          expect(isTransparentCssBg(hoverBg)).toBe(false);
          expect(hoverBg).toContain('var(--ap-ctrl-fill)');
          expect(getDecl(hoverRule!, 'color')).toBe('var(--ap-ink-primary)');

          // Guard against ANY other non-hover, non-done rule assigning an opaque/translucent fill at rest
          for (const rule of rules) {
            const parts = rule.normalizedSelector.split(',').map((s) => s.trim());
            for (const part of parts) {
              if (!part.includes(baseClass)) continue;
              if (part.includes(':hover')) continue;
              if (baseClass === '.ap-reset-btn' && part.includes('[data-apogee-reset-done=1]')) {
                continue;
              }
              const bg = getDecl(rule, 'background') ?? getDecl(rule, 'background-color');
              if (bg !== undefined) {
                expect(
                  isTransparentCssBg(bg),
                  `Unexpected non-transparent resting background '${bg}' on selector '${part}'`
                ).toBe(true);
              }
            }
          }
        }

        // Accent feedback on `.ap-reset-btn[data-apogee-reset-done="1"]` must exist and override :hover order
        const resetHover = rules.find(
          (r) => r.normalizedSelector === '.ap-reset-btn:hover' && r.atRuleChain.length === 0
        )!;
        const resetDone = rules.find(
          (r) =>
            r.normalizedSelector === '.ap-reset-btn[data-apogee-reset-done=1]' &&
            r.atRuleChain.length === 0
        );
        expect(resetDone, '.ap-reset-btn[data-apogee-reset-done="1"] rule must exist').toBeDefined();
        expect(getDecl(resetDone!, 'background')).toBe('var(--ap-accent-muted)');
        expect(getDecl(resetDone!, 'color')).toBe('var(--ap-accent)');
        expect(
          resetDone!.order,
          'done-state accent feedback must follow :hover so hover does not overwrite accent state'
        ).toBeGreaterThan(resetHover.order);

        // Visually-hidden `.ap-sr-only` accessibility helper must remain intact
        const srOnly = rules.find(
          (r) => r.normalizedSelector === '.ap-sr-only' && r.atRuleChain.length === 0
        );
        expect(srOnly, '.ap-sr-only rule must exist').toBeDefined();
        expect(getDecl(srOnly!, 'position')).toBe('absolute');
        expect(getDecl(srOnly!, 'width')).toBe('1px');
        expect(getDecl(srOnly!, 'height')).toBe('1px');
        expect(getDecl(srOnly!, 'overflow')).toBe('hidden');
        expect(getDecl(srOnly!, 'white-space')).toBe('nowrap');
      }
    );
  });

  describe('2. Rendered DOM, Icon Geometry Swap, Accessible Copy & Title Lifecycle Across en / zh-CN / zh-TW', () => {
    it.each<readonly [ApogeeUiLocale, string, string, string]>([
      ['en', 'Reset', 'Restore default Apogee parameters', 'Restored'],
      ['zh-CN', '恢复默认', '恢复所有 Apogee 默认参数', '已恢复'],
      ['zh-TW', '恢復預設', '恢復所有 Apogee 預設參數', '已恢復'],
    ])(
      'locale %s: renders circular SVG icon buttons, swaps SVG geometry + .ap-sr-only + title on click, and restores after 1400ms',
      (locale, expectedIdleSr, expectedIdleTitle, expectedDoneText) => {
        vi.useFakeTimers();
        const harness = createHarness(makeConfig({ i18nLocale: locale }), locale);
        harnesses.push(harness);
        const ac = new AbortController();
        controllers.push(ac);
        consolePlugin.mount(harness.ctx, ac.signal);
        raf!.flushAll();

        const shadow = openConsole(raf!);
        const msg = getConsoleMessages(locale);
        expect(msg.resetDefaults).toBe(expectedIdleSr);
        expect(msg.resetDefaultsTitle).toBe(expectedIdleTitle);
        expect(msg.resetDefaultsDone).toBe(expectedDoneText);

        const headerActions = shadow.querySelector<HTMLElement>('.ap-header > .ap-header-actions');
        expect(headerActions).not.toBeNull();

        const resetBtn = headerActions!.querySelector<HTMLButtonElement>('button.ap-reset-btn');
        const closeBtn = headerActions!.querySelector<HTMLButtonElement>('button.ap-close');
        expect(resetBtn, 'button.ap-reset-btn must be rendered').not.toBeNull();
        expect(closeBtn, 'button.ap-close must be rendered').not.toBeNull();

        // No inline style overrides defeating transparent-idle circular CSS contract
        for (const btn of [resetBtn!, closeBtn!]) {
          expect(btn.type).toBe('button');
          expect(btn.style.background).toBe('');
          expect(btn.style.backgroundColor).toBe('');
          expect(btn.style.borderRadius).toBe('');
          expect(btn.style.width).toBe('');
          expect(btn.style.height).toBe('');
          expect(collectVisibleTextOutsideSrOnly(btn)).toBe('');
        }

        // Close button icon, custom AGY pill tooltip (zero native OS `title`), & accessible attributes
        const closePaths = readSvgPathSignature(closeBtn!);
        expect(closePaths.length).toBeGreaterThanOrEqual(1);
        expect(closeBtn!.getAttribute('aria-label')).toBe(msg.closeEsc);
        expect(closeBtn!.hasAttribute('title')).toBe(false);
        const closeTooltipHost = closeBtn!.closest('.ap-tooltip-host')!;
        expect(closeTooltipHost).not.toBeNull();
        closeTooltipHost.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
        expect(closeTooltipHost.querySelector('[role="tooltip"]')?.textContent?.trim()).toBe(msg.closeEsc);
        closeTooltipHost.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));

        // Idle state of reset button (zero native OS `title`, live AGY pill tooltip on hover/focus)
        expect(resetBtn!.getAttribute('data-apogee-reset-defaults')).toBe('1');
        expect(resetBtn!.getAttribute('data-apogee-reset-done')).toBeNull();
        expect(resetBtn!.hasAttribute('title')).toBe(false);
        expect(resetBtn!.getAttribute('aria-label')).toBe(expectedIdleTitle);
        const resetTooltipHost = resetBtn!.closest('.ap-tooltip-host')!;
        expect(resetTooltipHost).not.toBeNull();
        resetTooltipHost.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
        expect(resetTooltipHost.querySelector('[role="tooltip"]')?.textContent?.trim()).toBe(
          expectedIdleTitle
        );

        const srSpan = resetBtn!.querySelector<HTMLElement>('.ap-sr-only');
        expect(srSpan, '.ap-sr-only must exist inside button.ap-reset-btn').not.toBeNull();
        expect(srSpan!.textContent?.trim()).toBe(expectedIdleSr);

        const idleSvgPaths = readSvgPathSignature(resetBtn!);

        // Click reset -> enters done state (live pill tooltip switches to expectedDoneText)
        resetBtn!.click();
        expect(harness.patchConfig).toHaveBeenCalledTimes(1);
        expect(resetBtn!.getAttribute('data-apogee-reset-done')).toBe('1');
        expect(resetTooltipHost.querySelector('[role="tooltip"]')?.textContent?.trim()).toBe(
          expectedDoneText
        );
        expect(resetBtn!.getAttribute('aria-label')).toBe(expectedIdleTitle);
        expect(srSpan!.textContent?.trim()).toBe(expectedDoneText);
        expect(collectVisibleTextOutsideSrOnly(resetBtn!)).toBe('');

        const doneSvgPaths = readSvgPathSignature(resetBtn!);
        expect(
          doneSvgPaths,
          'SVG icon geometry must switch cleanly between idle and data-apogee-reset-done="1"'
        ).not.toEqual(idleSvgPaths);

        // Just before timeout (1350ms): still in done state
        vi.advanceTimersByTime(1350);
        expect(resetBtn!.getAttribute('data-apogee-reset-done')).toBe('1');
        expect(resetTooltipHost.querySelector('[role="tooltip"]')?.textContent?.trim()).toBe(
          expectedDoneText
        );
        expect(srSpan!.textContent?.trim()).toBe(expectedDoneText);

        // After 1400ms total: cleanly reverts to idle icon, custom tooltip, and .ap-sr-only text
        vi.advanceTimersByTime(100);
        expect(resetBtn!.getAttribute('data-apogee-reset-done')).toBeNull();
        expect(resetTooltipHost.querySelector('[role="tooltip"]')?.textContent?.trim()).toBe(
          expectedIdleTitle
        );
        expect(srSpan!.textContent?.trim()).toBe(expectedIdleSr);
        expect(readSvgPathSignature(resetBtn!)).toEqual(idleSvgPaths);
        resetTooltipHost.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
      }
    );

    it('updates .ap-sr-only and title reactively across live en -> zh-CN -> zh-TW switches (including mid-done-state) and resets debounce timer on rapid double-click', () => {
      vi.useFakeTimers();
      const harness = createHarness(makeConfig({ i18nLocale: 'en' }), 'en');
      harnesses.push(harness);
      const ac = new AbortController();
      controllers.push(ac);
      consolePlugin.mount(harness.ctx, ac.signal);
      raf!.flushAll();

      const shadow = openConsole(raf!);
      const resetBtn = shadow.querySelector<HTMLButtonElement>('button.ap-reset-btn')!;
      const resetTooltipHost = resetBtn.closest('.ap-tooltip-host')!;
      const srSpan = resetBtn.querySelector<HTMLElement>('.ap-sr-only')!;
      resetTooltipHost.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));

      // Live locale switch in idle state
      expect(srSpan.textContent?.trim()).toBe('Reset');
      expect(resetBtn.hasAttribute('title')).toBe(false);
      expect(resetTooltipHost.querySelector('[role="tooltip"]')?.textContent?.trim()).toBe(
        'Restore default Apogee parameters'
      );

      harness.setHostLocale('zh-CN');
      expect(srSpan.textContent?.trim()).toBe('恢复默认');
      expect(resetTooltipHost.querySelector('[role="tooltip"]')?.textContent?.trim()).toBe(
        '恢复所有 Apogee 默认参数'
      );

      // Enter done state, then switch locale live mid-done-state
      resetBtn.click();
      expect(resetBtn.getAttribute('data-apogee-reset-done')).toBe('1');
      expect(srSpan.textContent?.trim()).toBe('已恢复');
      expect(resetTooltipHost.querySelector('[role="tooltip"]')?.textContent?.trim()).toBe('已恢复');

      harness.setHostLocale('zh-TW');
      expect(resetBtn.getAttribute('data-apogee-reset-done')).toBe('1');
      expect(srSpan.textContent?.trim()).toBe('已恢復');
      expect(resetTooltipHost.querySelector('[role="tooltip"]')?.textContent?.trim()).toBe('已恢復');
      expect(resetBtn.getAttribute('aria-label')).toBe('恢復所有 Apogee 預設參數');

      // Rapid second click at t=1000ms must extend the 1400ms window rather than expiring at t=1400ms
      vi.advanceTimersByTime(1000);
      expect(resetBtn.getAttribute('data-apogee-reset-done')).toBe('1');
      resetBtn.click();
      vi.advanceTimersByTime(800);
      expect(resetBtn.getAttribute('data-apogee-reset-done')).toBe('1');
      expect(srSpan.textContent?.trim()).toBe('已恢復');

      vi.advanceTimersByTime(650);
      expect(resetBtn.getAttribute('data-apogee-reset-done')).toBeNull();
      expect(srSpan.textContent?.trim()).toBe('恢復預設');
      expect(resetTooltipHost.querySelector('[role="tooltip"]')?.textContent?.trim()).toBe(
        '恢復所有 Apogee 預設參數'
      );
      resetTooltipHost.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));

      // Clicking close button initiates console close cleanly
      const closeBtn = shadow.querySelector<HTMLButtonElement>('button.ap-close')!;
      closeBtn.click();
      raf!.flushAll();
      const rail = shadow.querySelector<HTMLElement>('.ap-rail');
      expect(rail === null || rail.getAttribute('data-apogee-presence') === 'exiting').toBe(true);
    });

    it('cleans up pending reset-done timer cleanly on unmount/abort without throwing', () => {
      vi.useFakeTimers();
      const harness = createHarness(makeConfig(), 'en');
      harnesses.push(harness);
      const ac = new AbortController();
      controllers.push(ac);
      consolePlugin.mount(harness.ctx, ac.signal);
      raf!.flushAll();

      const shadow = openConsole(raf!);
      const resetBtn = shadow.querySelector<HTMLButtonElement>('button.ap-reset-btn')!;
      resetBtn.click();
      expect(resetBtn.getAttribute('data-apogee-reset-done')).toBe('1');

      // Abort immediately while the 1400ms reset timer is still active
      ac.abort();
      expect(document.getElementById(CONSOLE_HOST_ID)).toBeNull();
      expect(() => vi.advanceTimersByTime(5000)).not.toThrow();
    });
  });

  describe('3. CSS Contract: AGY Arrowless Scrollbar on .ap-body (Raw & LightningCSS-Minified)', () => {
    it.each([
      ['raw console.css', rawConsoleCss],
      ['lightningcss-minified console.css', minifiedConsoleCss],
    ])(
      '%s forbids unconditional scrollbar-width/scrollbar-color outside @supports not selector(::-webkit-scrollbar), suppresses ::-webkit-scrollbar-button, and styles inset rounded thumb',
      (_label, cssText) => {
        const rules = parseCssRules(cssText);

        // 1. Direct `.ap-body` top-level rule must NOT declare scrollbar-width or scrollbar-color
        const topLevelBodyRules = rules.filter(
          (r) => r.normalizedSelector === '.ap-body' && r.atRuleChain.length === 0
        );
        expect(topLevelBodyRules.length).toBeGreaterThanOrEqual(1);
        for (const r of topLevelBodyRules) {
          expect(
            getDecl(r, 'scrollbar-width'),
            'Direct .ap-body rule MUST NOT declare scrollbar-width (breaks Chromium ::-webkit-scrollbar suppression of arrow buttons)'
          ).toBeUndefined();
          expect(
            getDecl(r, 'scrollbar-color'),
            'Direct .ap-body rule MUST NOT declare scrollbar-color outside @supports guard'
          ).toBeUndefined();
        }

        // 2. Across the ENTIRE stylesheet, EVERY scrollbar-width / scrollbar-color declaration
        //    MUST sit strictly inside `@supports not selector(::-webkit-scrollbar)`
        const standardScrollbarRules = rules.filter(
          (r) =>
            getDecl(r, 'scrollbar-width') !== undefined ||
            getDecl(r, 'scrollbar-color') !== undefined
        );
        expect(
          standardScrollbarRules.length,
          'Firefox fallback @supports not selector(::-webkit-scrollbar) block should exist'
        ).toBeGreaterThanOrEqual(1);
        for (const r of standardScrollbarRules) {
          expect(
            isSupportsNotWebkitScrollbar(r.atRuleChain),
            `Rule '${r.selector}' declares scrollbar-width/color outside '@supports not selector(::-webkit-scrollbar)' (chain: ${JSON.stringify(r.atRuleChain)})`
          ).toBe(true);
        }

        const guardedBodyFallback = standardScrollbarRules.find(
          (r) => r.normalizedSelector === '.ap-body'
        );
        expect(guardedBodyFallback).toBeDefined();
        expect(getDecl(guardedBodyFallback!, 'scrollbar-width')).toBe('thin');

        // 3. `.ap-body::-webkit-scrollbar` must set compact 8px dimensions
        const scrollbarTrackBox = rules.find(
          (r) =>
            r.normalizedSelector === '.ap-body::-webkit-scrollbar' && r.atRuleChain.length === 0
        );
        expect(scrollbarTrackBox, '.ap-body::-webkit-scrollbar rule must exist').toBeDefined();
        expect(getDecl(scrollbarTrackBox!, 'width')).toBe('8px');
        expect(getDecl(scrollbarTrackBox!, 'height')).toBe('8px');

        // 4. `.ap-body::-webkit-scrollbar-button` MUST explicitly suppress native arrow buttons
        const scrollbarButton = rules.find(
          (r) =>
            r.normalizedSelector === '.ap-body::-webkit-scrollbar-button' &&
            r.atRuleChain.length === 0
        );
        expect(
          scrollbarButton,
          '.ap-body::-webkit-scrollbar-button suppression rule must exist'
        ).toBeDefined();
        expect(getDecl(scrollbarButton!, 'display')).toBe('none');
        expect(getDecl(scrollbarButton!, 'width')).toMatch(/^0(?:px)?$/);
        expect(getDecl(scrollbarButton!, 'height')).toMatch(/^0(?:px)?$/);

        // 5. `.ap-body::-webkit-scrollbar-track` must be transparent
        const scrollbarTrack = rules.find(
          (r) =>
            r.normalizedSelector === '.ap-body::-webkit-scrollbar-track' &&
            r.atRuleChain.length === 0
        );
        expect(scrollbarTrack).toBeDefined();
        expect(isTransparentCssBg(getDecl(scrollbarTrack!, 'background'))).toBe(true);

        // 6. `.ap-body::-webkit-scrollbar-thumb` MUST have background-clip: content-box & border-radius: 9999px
        const scrollbarThumb = rules.find(
          (r) =>
            r.normalizedSelector === '.ap-body::-webkit-scrollbar-thumb' &&
            r.atRuleChain.length === 0
        );
        expect(scrollbarThumb, '.ap-body::-webkit-scrollbar-thumb rule must exist').toBeDefined();
        expect(getDecl(scrollbarThumb!, 'background-clip')).toBe('content-box');
        expect(getDecl(scrollbarThumb!, 'border-radius')).toBe('9999px');
        const thumbBorder = getDecl(scrollbarThumb!, 'border') ?? '';
        expect(thumbBorder).toMatch(/^2px\s+solid\s+(?:transparent|#0000)$/i);
        expect(getDecl(scrollbarThumb!, 'background-color')).toBeDefined();

        // 7. `.ap-body::-webkit-scrollbar-thumb:hover` must exist with a visible hover background-color
        const scrollbarThumbHover = rules.find(
          (r) =>
            r.normalizedSelector === '.ap-body::-webkit-scrollbar-thumb:hover' &&
            r.atRuleChain.length === 0
        );
        expect(scrollbarThumbHover).toBeDefined();
        expect(getDecl(scrollbarThumbHover!, 'background-color')).toBeDefined();
      }
    );

    it('adversarial guard self-check: parser catches an unguarded scrollbar-width regression even when minified by lightningcss', () => {
      const regressedRaw = `.ap-body { flex: 1; overflow-y: auto; scrollbar-width: thin; }`;
      const regressedMin = minifyCssWithLightning(regressedRaw);
      for (const sample of [regressedRaw, regressedMin]) {
        const rules = parseCssRules(sample);
        const offending = rules.filter(
          (r) =>
            getDecl(r, 'scrollbar-width') !== undefined &&
            !isSupportsNotWebkitScrollbar(r.atRuleChain)
        );
        expect(offending).toHaveLength(1);
        expect(offending[0].normalizedSelector).toBe('.ap-body');
      }
    });
  });
});
